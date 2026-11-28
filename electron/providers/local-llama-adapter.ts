import {
  DEFAULT_TIMEOUT_MS,
  createTimeoutSignal,
  deriveDefaultMaxTokens,
  fetchWithTransientRetry,
  finalizeJsonResponse,
  formatChatResponseFormat,
  hasVideoInputPart,
  normalizeBaseUrl,
  normalizeUsage,
  resolveApiKey,
  streamSSE,
  validateDeterministicSeed,
} from "./http-utils";
import {
  ProviderAdapterError,
  type AdapterCapabilities,
  type AdapterRequest,
  type AdapterResponse,
  type ModelProviderAdapter,
  type MultimodalInputPart,
  type ProviderConfig,
  type ProviderPreset,
} from "./types";

export type LocalLlamaSlot = {
  modelKey?: string;
  model: string;
  baseUrl: string;
  apiKey: string;
  contextSize?: number;
  release: () => void;
};

export type LocalLlamaSlotAcquirer = (
  modelKey: string,
  options?: { signal?: AbortSignal },
) => Promise<LocalLlamaSlot>;

let localLlamaSlotAcquirer: LocalLlamaSlotAcquirer | null = null;

/**
 * Injects the llama-manager slot acquirer (typically wired by main.cjs at boot).
 */
export function setLocalLlamaSlotAcquirer(
  fn: LocalLlamaSlotAcquirer | null,
): void {
  localLlamaSlotAcquirer = typeof fn === "function" ? fn : null;
}

export function getLocalLlamaSlotAcquirer(): LocalLlamaSlotAcquirer | null {
  return localLlamaSlotAcquirer;
}

function inferLocalVisionSupport(modelId: string): boolean {
  const lower = String(modelId || "").toLowerCase();
  return /(?:^|[_-])(vl|vision|qwen3[_.]5|qwen2[_.]5[_-]vl|minicpm|internvl|llava|gemma[_-]?3)/i.test(
    lower,
  );
}

function buildLocalUserContent(
  parts: readonly MultimodalInputPart[],
): string | Array<Record<string, unknown>> {
  if (parts.length === 1 && parts[0].type === "text") {
    return parts[0].text;
  }
  return parts.map((part) => {
    if (part.type === "text") {
      return { type: "text", text: part.text };
    }
    if (part.type === "image_url") {
      return {
        type: "image_url",
        image_url: {
          url: part.url,
          ...(part.detail ? { detail: part.detail } : {}),
        },
      };
    }
    // Unreachable when guarded by hasVideoInputPart check, kept for exhaustiveness
    return { type: "text", text: "" };
  });
}

export type LocalLlamaAdapterOptions = {
  fetchImpl?: typeof fetch;
  slotAcquirer?: LocalLlamaSlotAcquirer;
  retryBaseDelayMs?: number;
  maxRetryAttempts?: number;
};

export function createLocalLlamaAdapter(
  options: LocalLlamaAdapterOptions = {},
): ModelProviderAdapter {
  const adapterId = "local_llama" as const;

  return {
    id: adapterId,
    label: "本地推理 (llama.cpp)",
    priority: 30,

    matchProvider(config: ProviderConfig): boolean {
      return (
        config.adapterId === adapterId ||
        config.source === "local_llama" ||
        config.endpointType === "local_llama_server"
      );
    },

    getCapabilities(
      modelId: string,
      config?: ProviderConfig,
    ): AdapterCapabilities {
      return {
        supportsDirectVideo: false,
        supportsVision: inferLocalVisionSupport(modelId),
        supportsJsonSchema: true,
        supportsThinkingControl: true,
        defaultContextSize:
          config?.contextSize && config.contextSize > 0
            ? config.contextSize
            : 16_384,
        recommendedConcurrency: 1,
      };
    },

    async completeJson<T = unknown>(
      config: ProviderConfig,
      request: AdapterRequest,
    ): Promise<AdapterResponse<T>> {
      const startedAt = Date.now();
      const modelKey = request.model || config.model || "";
      if (!modelKey) {
        throw new ProviderAdapterError("INVALID_REQUEST", "缺少本地模型 key", {
          adapterId,
        });
      }

      if (hasVideoInputPart(request.parts)) {
        throw new ProviderAdapterError(
          "UNSUPPORTED_VIDEO_INPUT",
          "本地 llama.cpp 推理不支持直接 video_url 输入，请使用抽帧拼图模式",
          { adapterId },
        );
      }

      const deterministicSeed = validateDeterministicSeed(request.seed);
      const timeoutMs =
        request.timeoutMs ?? config.timeoutMs ?? DEFAULT_TIMEOUT_MS;
      const timeoutHandle = createTimeoutSignal({
        signal: request.signal,
        timeoutMs,
        adapterId,
      });

      const acquirer = options.slotAcquirer ?? localLlamaSlotAcquirer;
      let slot: LocalLlamaSlot | null = null;

      try {
        if (!config._preacquired) {
          if (acquirer) {
            slot = await acquirer(modelKey, { signal: timeoutHandle.signal });
          } else if (!config.baseUrl) {
            throw new ProviderAdapterError(
              "LOCAL_SLOT_UNAVAILABLE",
              "本地 llama-manager slot acquirer 尚未注册且未提供 baseUrl",
              { adapterId },
            );
          }
        }

        const baseUrl = normalizeBaseUrl(slot?.baseUrl ?? config.baseUrl ?? "");
        if (!baseUrl) {
          throw new ProviderAdapterError(
            "LOCAL_SLOT_UNAVAILABLE",
            "无法解析本地 llama.cpp 服务地址",
            { adapterId },
          );
        }

        const apiKey = slot?.apiKey ?? (resolveApiKey(config) || "local");
        const effectiveModel = slot?.model ?? modelKey;
        const effectiveCtx = slot?.contextSize ?? config.contextSize ?? 16_384;
        const enableThinking =
          (request.enableThinking ?? config.enableThinking) === true;
        const chatResponseFormat = formatChatResponseFormat(
          request.responseFormat,
        );

        const body: Record<string, unknown> = {
          model: effectiveModel,
          stream: true,
          stream_options: { include_usage: true },
          temperature: request.temperature ?? config.temperature ?? 0.2,
          max_tokens:
            request.maxTokens ??
            config.maxOutputTokens ??
            deriveDefaultMaxTokens(effectiveCtx, { maxTokensCap: 8192 }),
          messages: [
            { role: "system", content: request.systemText },
            { role: "user", content: buildLocalUserContent(request.parts) },
          ],
          // llama.cpp native Jinja template extension for Qwen3 / thinking models
          chat_template_kwargs: { enable_thinking: enableThinking },
          ...(deterministicSeed === undefined ? {} : { seed: deterministicSeed }),
          ...(chatResponseFormat ? { response_format: chatResponseFormat } : {}),
        };

        const endpoint = `${baseUrl}/chat/completions`;
        const response = await fetchWithTransientRetry(
          endpoint,
          {
            method: "POST",
            headers: {
              "content-type": "application/json",
              authorization: `Bearer ${apiKey}`,
              accept: "text/event-stream",
              ...(config.extraHeaders || {}),
            },
            body: JSON.stringify(body),
          },
          {
            signal: timeoutHandle.signal,
            adapterId,
            fetchImpl: options.fetchImpl,
            baseDelayMs: options.retryBaseDelayMs,
            maxAttempts: options.maxRetryAttempts ?? 2,
          },
        );

        let rawText = "";
        let reasoningText = "";
        let usageRaw: unknown = null;
        let modelEcho: string | null = null;

        await streamSSE(
          response,
          (event) => {
            const choices = Array.isArray(event.choices) ? event.choices : [];
            const first = choices[0] as Record<string, unknown> | undefined;
            const delta = first?.delta as Record<string, unknown> | undefined;
            if (typeof delta?.content === "string") {
              rawText += delta.content;
            }
            if (typeof delta?.reasoning_content === "string") {
              reasoningText += delta.reasoning_content;
            }
            if (typeof event.model === "string" && event.model) {
              modelEcho = event.model;
            }
            if (event.usage && typeof event.usage === "object") {
              usageRaw = event.usage;
            }
          },
          { signal: timeoutHandle.signal },
        );

        return finalizeJsonResponse<T>({
          rawText,
          reasoningText,
          usage: normalizeUsage(usageRaw),
          model: modelEcho ?? effectiveModel,
          latencyMs: Math.max(0, Date.now() - startedAt),
        });
      } finally {
        slot?.release();
        timeoutHandle.cleanup();
      }
    },

    getPreset(): ProviderPreset {
      return {
        adapterId,
        label: "本地推理 (llama.cpp)",
        description: "完全离线的本地 llama.cpp 推理兜底（单实例串行调度）。",
        defaultBaseUrl: "http://127.0.0.1:8080/v1",
        defaultEndpointType: "local_llama_server",
        models: [],
      };
    },
  };
}

export const localLlamaAdapter = createLocalLlamaAdapter();
