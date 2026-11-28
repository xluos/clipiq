import {
  getLowerBaseModelName,
  inferCapabilitiesFromRemoteId,
} from "../model-detection-rules";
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
  type ProviderModelPreset,
  type ProviderPreset,
  type ResponseFormat,
} from "./types";

export const DASHSCOPE_DEFAULT_BASE_URL =
  "https://dashscope.aliyuncs.com/compatible-mode/v1";
export const DASHSCOPE_INTL_BASE_URL =
  "https://dashscope-intl.aliyuncs.com/compatible-mode/v1";

const DASHSCOPE_HOST_PATTERNS = [
  /(^|\.)dashscope\.aliyuncs\.com$/i,
  /(^|\.)dashscope-intl\.aliyuncs\.com$/i,
  /(^|\.)dashscope-us\.aliyuncs\.com$/i,
];

export const DASHSCOPE_MODEL_PRESETS: ProviderModelPreset[] = [
  {
    id: "qwen3-vl-flash",
    label: "Qwen3-VL-Flash",
    family: "Qwen3-VL",
    recommendedRoles: ["flash_vision"],
    notes: "高并发低延迟视频/视觉理解，支持原生视频输入",
    capabilities: {
      supportsDirectVideo: true,
      supportsVision: true,
      supportsJsonSchema: true,
      supportsThinkingControl: true,
      defaultContextSize: 262_144,
      recommendedConcurrency: 12,
    },
  },
  {
    id: "qwen3-vl-plus",
    label: "Qwen3-VL-Plus",
    family: "Qwen3-VL",
    recommendedRoles: ["strong_vision", "flash_vision"],
    notes: "主力多模态视觉/视频分析模型，256K 上下文",
    capabilities: {
      supportsDirectVideo: true,
      supportsVision: true,
      supportsJsonSchema: true,
      supportsThinkingControl: true,
      defaultContextSize: 262_144,
      recommendedConcurrency: 10,
    },
  },
  {
    id: "qwen-vl-max",
    label: "Qwen-VL-Max",
    family: "Qwen-VL",
    recommendedRoles: ["strong_vision"],
    notes: "旗舰多模态视觉/视频模型",
    capabilities: {
      supportsDirectVideo: true,
      supportsVision: true,
      supportsJsonSchema: true,
      supportsThinkingControl: true,
      defaultContextSize: 131_072,
      recommendedConcurrency: 8,
    },
  },
  {
    id: "qwen-vl-plus",
    label: "Qwen-VL-Plus",
    family: "Qwen-VL",
    recommendedRoles: ["flash_vision"],
    notes: "均衡多模态视觉/视频模型",
    capabilities: {
      supportsDirectVideo: true,
      supportsVision: true,
      supportsJsonSchema: true,
      supportsThinkingControl: true,
      defaultContextSize: 131_072,
      recommendedConcurrency: 10,
    },
  },
  {
    id: "qwen2.5-vl-72b-instruct",
    label: "Qwen2.5-VL-72B-Instruct",
    family: "Qwen2.5-VL",
    recommendedRoles: ["strong_vision"],
    capabilities: {
      supportsDirectVideo: true,
      supportsVision: true,
      supportsJsonSchema: true,
      supportsThinkingControl: false,
      defaultContextSize: 131_072,
      recommendedConcurrency: 8,
    },
  },
  {
    id: "qwen2.5-vl-7b-instruct",
    label: "Qwen2.5-VL-7B-Instruct",
    family: "Qwen2.5-VL",
    recommendedRoles: ["flash_vision"],
    capabilities: {
      supportsDirectVideo: true,
      supportsVision: true,
      supportsJsonSchema: true,
      supportsThinkingControl: false,
      defaultContextSize: 131_072,
      recommendedConcurrency: 12,
    },
  },
  {
    id: "qwen3-omni-flash",
    label: "Qwen3-Omni-Flash",
    family: "Qwen3-Omni",
    recommendedRoles: ["flash_vision"],
    notes: "音视频全模态模型",
    capabilities: {
      supportsDirectVideo: true,
      supportsVision: true,
      supportsJsonSchema: true,
      supportsThinkingControl: true,
      defaultContextSize: 131_072,
      recommendedConcurrency: 10,
    },
  },
  {
    id: "qwen3-max",
    label: "Qwen3-Max",
    family: "Qwen3",
    recommendedRoles: ["strong_text"],
    notes: "强推理/长上下文叙事规划与粗剪编排",
    capabilities: {
      supportsDirectVideo: false,
      supportsVision: false,
      supportsJsonSchema: true,
      supportsThinkingControl: true,
      defaultContextSize: 262_144,
      recommendedConcurrency: 8,
    },
  },
  {
    id: "qwen-max",
    label: "Qwen-Max",
    family: "Qwen",
    recommendedRoles: ["strong_text"],
    capabilities: {
      supportsDirectVideo: false,
      supportsVision: false,
      supportsJsonSchema: true,
      supportsThinkingControl: true,
      defaultContextSize: 131_072,
      recommendedConcurrency: 8,
    },
  },
  {
    id: "qwen-plus",
    label: "Qwen-Plus",
    family: "Qwen",
    recommendedRoles: ["strong_text", "fast_text"],
    notes: "1M 上下文主力文本模型",
    capabilities: {
      supportsDirectVideo: false,
      supportsVision: false,
      supportsJsonSchema: true,
      supportsThinkingControl: true,
      defaultContextSize: 1_000_000,
      recommendedConcurrency: 10,
    },
  },
  {
    id: "qwen-flash",
    label: "Qwen-Flash",
    family: "Qwen",
    recommendedRoles: ["fast_text"],
    notes: "1M 上下文极速文本模型",
    capabilities: {
      supportsDirectVideo: false,
      supportsVision: false,
      supportsJsonSchema: true,
      supportsThinkingControl: true,
      defaultContextSize: 1_000_000,
      recommendedConcurrency: 12,
    },
  },
  {
    id: "qwen-turbo",
    label: "Qwen-Turbo",
    family: "Qwen",
    recommendedRoles: ["fast_text"],
    notes: "1M 上下文高性价比文本模型",
    capabilities: {
      supportsDirectVideo: false,
      supportsVision: false,
      supportsJsonSchema: true,
      supportsThinkingControl: true,
      defaultContextSize: 1_000_000,
      recommendedConcurrency: 12,
    },
  },
];

const PRESET_MAP = new Map<string, ProviderModelPreset>(
  DASHSCOPE_MODEL_PRESETS.map((preset) => [preset.id.toLowerCase(), preset]),
);

function isDashScopeHost(baseUrl?: string): boolean {
  if (!baseUrl) return false;
  try {
    const parsed = new URL(baseUrl);
    return DASHSCOPE_HOST_PATTERNS.some((re) => re.test(parsed.hostname));
  } catch {
    return /dashscope(?:-intl|-us)?\.aliyuncs\.com/i.test(baseUrl);
  }
}

export function inferDashScopeCapabilities(
  modelId: string,
  config?: ProviderConfig,
): AdapterCapabilities {
  const normalized = getLowerBaseModelName(modelId);
  const exact = PRESET_MAP.get(normalized);
  if (exact) {
    return {
      ...exact.capabilities,
      ...(config?.contextSize && config.contextSize > 0
        ? { defaultContextSize: config.contextSize }
        : {}),
    };
  }

  // Match versioned / dated variants like "qwen3-vl-plus-2025-09-23" or "qwen-vl-max-latest"
  for (const preset of DASHSCOPE_MODEL_PRESETS) {
    const key = preset.id.toLowerCase();
    if (
      normalized === key ||
      normalized.startsWith(`${key}-`) ||
      normalized.startsWith(`${key}@`)
    ) {
      return {
        ...preset.capabilities,
        ...(config?.contextSize && config.contextSize > 0
          ? { defaultContextSize: config.contextSize }
          : {}),
      };
    }
  }

  const remoteCaps = inferCapabilitiesFromRemoteId(normalized);
  const isOmni = /qwen[\d.]*-omni/i.test(normalized);
  const isVl = /qwen[\d.]*-vl|qvq/i.test(normalized);
  const isQwen35 = /^qwen3\.[5-9]/i.test(normalized);
  const supportsVision = isVl || isOmni || isQwen35 || remoteCaps.includes("vision");
  const supportsDirectVideo = isVl || isOmni || isQwen35;
  const isFlashOrTurbo = /(flash|turbo|7b|3b|2b|1\.5b|mini)/i.test(normalized);
  const isQwen3 = /^qwen3(?:\b|[-.])/i.test(normalized);

  let defaultContextSize = 131_072;
  if (/qwen-(plus|turbo|flash|long)/i.test(normalized)) {
    defaultContextSize = 1_000_000;
  } else if (isQwen3) {
    defaultContextSize = 262_144;
  }
  if (config?.contextSize && config.contextSize > 0) {
    defaultContextSize = config.contextSize;
  }

  return {
    supportsDirectVideo,
    supportsVision,
    supportsJsonSchema: true,
    supportsThinkingControl:
      isQwen3 ||
      /qwen-(plus|max|turbo|flash|vl-max|vl-plus)/i.test(normalized) ||
      /qwq|deepseek-r1/i.test(normalized),
    defaultContextSize,
    recommendedConcurrency: isFlashOrTurbo ? 12 : 8,
  };
}

export function buildDashScopeUserContent(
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
    return {
      type: "video_url",
      video_url: { url: part.url },
      ...(part.fps !== undefined ? { fps: part.fps } : {}),
    };
  });
}

export type DashScopeAdapterOptions = {
  fetchImpl?: typeof fetch;
  retryBaseDelayMs?: number;
  maxRetryAttempts?: number;
};

export function createDashScopeAdapter(
  options: DashScopeAdapterOptions = {},
): ModelProviderAdapter {
  const adapterId = "dashscope" as const;

  const executeRequest = async (
    config: ProviderConfig,
    request: AdapterRequest,
    responseFormatOverride: ResponseFormat | undefined,
    activeSignal: AbortSignal,
  ): Promise<{
    rawText: string;
    reasoningText: string;
    usage: ReturnType<typeof normalizeUsage>;
    model: string | null;
  }> => {
    const baseUrl = normalizeBaseUrl(
      config.baseUrl || DASHSCOPE_DEFAULT_BASE_URL,
    );
    const endpoint = `${baseUrl}/chat/completions`;
    const apiKey = resolveApiKey(config);
    const model = request.model || config.model || "";
    const capabilities = inferDashScopeCapabilities(model, config);
    const deterministicSeed = validateDeterministicSeed(request.seed);

    const enableThinking =
      (request.enableThinking ?? config.enableThinking) === true;

    const chatResponseFormat = formatChatResponseFormat(responseFormatOverride);
    const body: Record<string, unknown> = {
      model,
      stream: true,
      stream_options: { include_usage: true },
      temperature: request.temperature ?? config.temperature ?? 0.2,
      max_tokens:
        request.maxTokens ??
        config.maxOutputTokens ??
        deriveDefaultMaxTokens(capabilities.defaultContextSize, {
          maxTokensCap: 16_384,
        }),
      messages: [
        { role: "system", content: request.systemText },
        {
          role: "user",
          content: buildDashScopeUserContent(request.parts),
        },
      ],
      // DashScope OpenAI-compatible spec uses top-level `enable_thinking`
      // to prevent Qwen3 / reasoning models from routing output into reasoning_content.
      enable_thinking: enableThinking,
      ...(deterministicSeed === undefined ? {} : { seed: deterministicSeed }),
      ...(chatResponseFormat ? { response_format: chatResponseFormat } : {}),
    };

    const headers: Record<string, string> = {
      "content-type": "application/json",
      authorization: `Bearer ${apiKey}`,
      accept: "text/event-stream",
      ...(config.extraHeaders || {}),
    };

    const response = await fetchWithTransientRetry(
      endpoint,
      {
        method: "POST",
        headers,
        body: JSON.stringify(body),
      },
      {
        signal: activeSignal,
        adapterId,
        fetchImpl: options.fetchImpl,
        baseDelayMs: options.retryBaseDelayMs,
        maxAttempts: options.maxRetryAttempts,
      },
    );

    const contentType = response.headers?.get?.("content-type") || "";
    if (contentType.includes("application/json")) {
      const data = (await response.json()) as Record<string, unknown>;
      const choices = Array.isArray(data.choices) ? data.choices : [];
      const firstChoice = choices[0] as Record<string, unknown> | undefined;
      const message = firstChoice?.message as Record<string, unknown> | undefined;
      return {
        rawText: typeof message?.content === "string" ? message.content : "",
        reasoningText:
          typeof message?.reasoning_content === "string"
            ? message.reasoning_content
            : "",
        usage: normalizeUsage(data.usage),
        model: typeof data.model === "string" && data.model ? data.model : null,
      };
    }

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
      { signal: activeSignal },
    );

    return {
      rawText,
      reasoningText,
      usage: normalizeUsage(usageRaw),
      model: modelEcho,
    };
  };

  return {
    id: adapterId,
    label: "阿里百炼 (DashScope)",
    priority: 20,

    matchProvider(config: ProviderConfig): boolean {
      if (config.source === "local_llama" || config.source === "local_whisper") {
        return false;
      }
      if (config.adapterId === adapterId) return true;
      return isDashScopeHost(config.baseUrl);
    },

    getCapabilities(
      modelId: string,
      config?: ProviderConfig,
    ): AdapterCapabilities {
      return inferDashScopeCapabilities(modelId, config);
    },

    async completeJson<T = unknown>(
      config: ProviderConfig,
      request: AdapterRequest,
    ): Promise<AdapterResponse<T>> {
      const startedAt = Date.now();
      const model = request.model || config.model || "";
      if (!model) {
        throw new ProviderAdapterError("INVALID_REQUEST", "缺少模型名称", {
          adapterId,
        });
      }

      const capabilities = inferDashScopeCapabilities(model, config);
      if (hasVideoInputPart(request.parts) && !capabilities.supportsDirectVideo) {
        throw new ProviderAdapterError(
          "UNSUPPORTED_VIDEO_INPUT",
          `DashScope 模型 ${model} 不支持直接 video_url 输入，请改用视觉/全模态模型或抽帧模式`,
          { adapterId },
        );
      }

      const timeoutMs =
        request.timeoutMs ?? config.timeoutMs ?? DEFAULT_TIMEOUT_MS;
      const timeoutHandle = createTimeoutSignal({
        signal: request.signal,
        timeoutMs,
        adapterId,
      });

      try {
        let result;
        try {
          result = await executeRequest(
            config,
            request,
            request.responseFormat,
            timeoutHandle.signal,
          );
        } catch (err) {
          // Graceful fallback if a specific DashScope VL/older model rejects json_schema with 400
          if (
            err instanceof ProviderAdapterError &&
            err.code === "HTTP_ERROR" &&
            err.status === 400 &&
            request.responseFormat?.type === "json_schema"
          ) {
            try {
              result = await executeRequest(
                config,
                request,
                { type: "json_object" },
                timeoutHandle.signal,
              );
            } catch (fallbackErr) {
              if (
                fallbackErr instanceof ProviderAdapterError &&
                fallbackErr.code === "HTTP_ERROR" &&
                fallbackErr.status === 400
              ) {
                result = await executeRequest(
                  config,
                  request,
                  undefined,
                  timeoutHandle.signal,
                );
              } else {
                throw fallbackErr;
              }
            }
          } else {
            throw err;
          }
        }

        return finalizeJsonResponse<T>({
          ...result,
          latencyMs: Math.max(0, Date.now() - startedAt),
        });
      } finally {
        timeoutHandle.cleanup();
      }
    },

    getPreset(): ProviderPreset {
      return {
        adapterId,
        label: "阿里百炼 (DashScope)",
        description:
          "阿里云百炼 OpenAI 兼容接口，原生支持 Qwen-VL / Qwen3-VL 直接视频输入与高并发分析。",
        defaultBaseUrl: DASHSCOPE_DEFAULT_BASE_URL,
        defaultEndpointType: "openai_chat_completions",
        apiKeyPlaceholder: "sk-...",
        models: DASHSCOPE_MODEL_PRESETS.map((m) => ({
          ...m,
          capabilities: { ...m.capabilities },
        })),
      };
    },
  };
}

export const dashscopeAdapter = createDashScopeAdapter();
