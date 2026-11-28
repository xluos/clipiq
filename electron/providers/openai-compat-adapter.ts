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
  formatResponsesTextFormat,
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

export const OPENAI_DEFAULT_BASE_URL = "https://api.openai.com/v1";

export const OPENAI_COMPAT_MODEL_PRESETS: ProviderModelPreset[] = [
  {
    id: "gpt-4.1-mini",
    label: "GPT-4.1 Mini",
    family: "GPT-4.1",
    recommendedRoles: ["flash_vision", "fast_text"],
    capabilities: {
      supportsDirectVideo: false,
      supportsVision: true,
      supportsJsonSchema: true,
      supportsThinkingControl: false,
      defaultContextSize: 1_047_576,
      recommendedConcurrency: 8,
    },
  },
  {
    id: "gpt-4.1",
    label: "GPT-4.1",
    family: "GPT-4.1",
    recommendedRoles: ["strong_vision", "strong_text"],
    capabilities: {
      supportsDirectVideo: false,
      supportsVision: true,
      supportsJsonSchema: true,
      supportsThinkingControl: false,
      defaultContextSize: 1_047_576,
      recommendedConcurrency: 6,
    },
  },
  {
    id: "gpt-4o",
    label: "GPT-4o",
    family: "GPT-4o",
    recommendedRoles: ["strong_vision", "strong_text"],
    capabilities: {
      supportsDirectVideo: false,
      supportsVision: true,
      supportsJsonSchema: true,
      supportsThinkingControl: false,
      defaultContextSize: 128_000,
      recommendedConcurrency: 6,
    },
  },
  {
    id: "gemini-2.5-flash",
    label: "Gemini 2.5 Flash (中转)",
    family: "Gemini 2.5",
    recommendedRoles: ["flash_vision", "fast_text"],
    capabilities: {
      supportsDirectVideo: false,
      supportsVision: true,
      supportsJsonSchema: true,
      supportsThinkingControl: false,
      defaultContextSize: 1_048_576,
      recommendedConcurrency: 10,
    },
  },
  {
    id: "gemini-2.5-pro",
    label: "Gemini 2.5 Pro (中转)",
    family: "Gemini 2.5",
    recommendedRoles: ["strong_vision", "strong_text"],
    capabilities: {
      supportsDirectVideo: false,
      supportsVision: true,
      supportsJsonSchema: true,
      supportsThinkingControl: false,
      defaultContextSize: 1_048_576,
      recommendedConcurrency: 6,
    },
  },
  {
    id: "claude-sonnet-4-5",
    label: "Claude Sonnet 4.5 (中转)",
    family: "Claude 4",
    recommendedRoles: ["strong_vision", "strong_text"],
    capabilities: {
      supportsDirectVideo: false,
      supportsVision: true,
      supportsJsonSchema: true,
      supportsThinkingControl: false,
      defaultContextSize: 200_000,
      recommendedConcurrency: 6,
    },
  },
  {
    id: "deepseek-chat",
    label: "DeepSeek Chat",
    family: "DeepSeek",
    recommendedRoles: ["strong_text", "fast_text"],
    capabilities: {
      supportsDirectVideo: false,
      supportsVision: false,
      supportsJsonSchema: false,
      supportsThinkingControl: false,
      defaultContextSize: 128_000,
      recommendedConcurrency: 8,
    },
  },
];

export function inferOpenAICompatContextSize(modelId: string): number {
  const id = getLowerBaseModelName(modelId);
  if (!id) return 128_000;

  // Gemini family: 1M context
  if (/^gemini-(?:1\.5|2\.0|2\.5|3(?:\.\d)?|flash|pro|exp)/i.test(id)) {
    return 1_048_576;
  }

  // GPT-4.1 family: ~1M context
  if (/^gpt-4\.1(?:\b|[-_])/i.test(id)) {
    return 1_047_576;
  }

  // GPT-5 family: 400K context
  if (/^gpt-5(?:\b|[-_.])/i.test(id)) {
    return 400_000;
  }

  // OpenAI o-series reasoning models: 200K context
  if (/^o[134](?:\b|[-_])/i.test(id)) {
    return 200_000;
  }

  // Claude 3 / 4 family: 200K context
  if (/^claude-(?:3|4|sonnet-4|opus-4|haiku-4)/i.test(id)) {
    return 200_000;
  }

  // GPT-4o / GPT-4-turbo: 128K context
  if (/^(?:gpt-4o|chatgpt-4o|gpt-4-turbo)/i.test(id)) {
    return 128_000;
  }

  // Qwen family via relays
  if (/^qwen-(?:plus|turbo|flash|long)/i.test(id)) {
    return 1_000_000;
  }
  if (/^qwen3(?:\b|[-.])/i.test(id)) {
    return 262_144;
  }
  if (/^qwen/i.test(id)) {
    return 131_072;
  }

  // DeepSeek family
  if (/^deepseek-(?:chat|reasoner|v3|r1)/i.test(id)) {
    return 128_000;
  }
  if (/^deepseek/i.test(id)) {
    return 65_536;
  }

  // Doubao / GLM / Kimi / Moonshot
  if (/^doubao-seed-2/i.test(id)) return 256_000;
  if (/^doubao/i.test(id)) return 128_000;
  if (/^glm-[45]/i.test(id)) return 128_000;
  if (/^kimi-k2/i.test(id)) return 256_000;
  if (/^(?:kimi|moonshot)/i.test(id)) return 128_000;

  return 128_000;
}

export function inferOpenAICompatCapabilities(
  modelId: string,
  config?: ProviderConfig,
): AdapterCapabilities {
  const id = getLowerBaseModelName(modelId);
  const inferred = inferCapabilitiesFromRemoteId(id);
  const supportsVision = inferred.includes("vision");
  const isFast = inferred.includes("fast");
  const isReasoning = inferred.includes("reasoning");

  // Relays generally do NOT support direct video_url unless explicitly opted in
  // via provider inputMode === "direct_video".
  const supportsDirectVideo = config?.inputMode === "direct_video";

  const defaultContextSize =
    config?.contextSize && config.contextSize > 0
      ? config.contextSize
      : inferOpenAICompatContextSize(id);

  const recommendedConcurrency = isFast ? 8 : isReasoning ? 4 : 6;

  return {
    supportsDirectVideo,
    supportsVision,
    supportsJsonSchema: !/^deepseek/i.test(id),
    supportsThinkingControl: /^qwen3|^deepseek-r1/i.test(id),
    defaultContextSize,
    recommendedConcurrency,
  };
}

function buildChatUserContent(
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

function buildResponsesUserContent(
  parts: readonly MultimodalInputPart[],
): Array<Record<string, unknown>> {
  return parts.map((part) => {
    if (part.type === "text") {
      return { type: "input_text", text: part.text };
    }
    if (part.type === "image_url") {
      return {
        type: "input_image",
        image_url: part.url,
        ...(part.detail ? { detail: part.detail } : {}),
      };
    }
    return {
      type: "input_video",
      video_url: part.url,
      ...(part.fps !== undefined ? { fps: part.fps } : {}),
    };
  });
}

export type OpenAICompatAdapterOptions = {
  fetchImpl?: typeof fetch;
  retryBaseDelayMs?: number;
  maxRetryAttempts?: number;
};

export function createOpenAICompatAdapter(
  options: OpenAICompatAdapterOptions = {},
): ModelProviderAdapter {
  const adapterId = "openai_compatible" as const;

  const executeChatCompletions = async (
    config: ProviderConfig,
    request: AdapterRequest,
    responseFormatOverride: ResponseFormat | undefined,
    activeSignal: AbortSignal,
  ) => {
    const baseUrl = normalizeBaseUrl(config.baseUrl || OPENAI_DEFAULT_BASE_URL);
    const endpoint = `${baseUrl}/chat/completions`;
    const apiKey = resolveApiKey(config);
    const model = request.model || config.model || "";
    const capabilities = inferOpenAICompatCapabilities(model, config);
    const deterministicSeed = validateDeterministicSeed(request.seed);
    const chatResponseFormat = formatChatResponseFormat(responseFormatOverride);

    const body: Record<string, unknown> = {
      model,
      stream: true,
      stream_options: { include_usage: true },
      temperature: request.temperature ?? config.temperature ?? 0.2,
      max_tokens:
        request.maxTokens ??
        config.maxOutputTokens ??
        deriveDefaultMaxTokens(capabilities.defaultContextSize),
      messages: [
        { role: "system", content: request.systemText },
        { role: "user", content: buildChatUserContent(request.parts) },
      ],
      ...(deterministicSeed === undefined ? {} : { seed: deterministicSeed }),
      ...(chatResponseFormat ? { response_format: chatResponseFormat } : {}),
    };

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

  const executeResponses = async (
    config: ProviderConfig,
    request: AdapterRequest,
    responseFormatOverride: ResponseFormat | undefined,
    activeSignal: AbortSignal,
  ) => {
    const baseUrl = normalizeBaseUrl(config.baseUrl || OPENAI_DEFAULT_BASE_URL);
    const endpoint = `${baseUrl}/responses`;
    const apiKey = resolveApiKey(config);
    const model = request.model || config.model || "";
    const capabilities = inferOpenAICompatCapabilities(model, config);
    const deterministicSeed = validateDeterministicSeed(request.seed);
    const textFormat = formatResponsesTextFormat(responseFormatOverride);

    const body: Record<string, unknown> = {
      model,
      stream: true,
      temperature: request.temperature ?? config.temperature ?? 0.2,
      max_output_tokens:
        request.maxTokens ??
        config.maxOutputTokens ??
        deriveDefaultMaxTokens(capabilities.defaultContextSize),
      input: [
        {
          role: "system",
          content: [{ type: "input_text", text: request.systemText }],
        },
        {
          role: "user",
          content: buildResponsesUserContent(request.parts),
        },
      ],
      ...(deterministicSeed === undefined ? {} : { seed: deterministicSeed }),
      ...(textFormat ? { text: { format: textFormat } } : {}),
    };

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
        signal: activeSignal,
        adapterId,
        fetchImpl: options.fetchImpl,
        baseDelayMs: options.retryBaseDelayMs,
        maxAttempts: options.maxRetryAttempts,
      },
    );

    let rawText = "";
    let reasoningText = "";
    let usageRaw: unknown = null;
    let modelEcho: string | null = null;

    await streamSSE(
      response,
      (event) => {
        if (
          event.type === "response.output_text.delta" &&
          typeof event.delta === "string"
        ) {
          rawText += event.delta;
        }
        if (
          (event.type === "response.reasoning_summary_text.delta" ||
            event.type === "response.reasoning.delta") &&
          typeof event.delta === "string"
        ) {
          reasoningText += event.delta;
        }
        if (
          event.type === "response.completed" &&
          event.response &&
          typeof event.response === "object"
        ) {
          const completed = event.response as Record<string, unknown>;
          if (typeof completed.model === "string" && completed.model) {
            modelEcho = completed.model;
          }
          if (completed.usage) {
            usageRaw = completed.usage;
          }
          if (!rawText && Array.isArray(completed.output)) {
            for (const item of completed.output) {
              const msg = item as Record<string, unknown>;
              if (msg?.type === "message" && Array.isArray(msg.content)) {
                for (const block of msg.content) {
                  const contentBlock = block as Record<string, unknown>;
                  if (
                    (contentBlock?.type === "output_text" ||
                      contentBlock?.type === "text") &&
                    typeof contentBlock.text === "string"
                  ) {
                    rawText += contentBlock.text;
                  }
                }
              }
            }
          }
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
    label: "OpenAI 兼容接口 (通用/中转)",
    priority: 0,

    matchProvider(config: ProviderConfig): boolean {
      if (config.source === "local_llama" || config.source === "local_whisper") {
        return false;
      }
      if (config.adapterId === adapterId) return true;
      return Boolean(config.baseUrl);
    },

    getCapabilities(
      modelId: string,
      config?: ProviderConfig,
    ): AdapterCapabilities {
      return inferOpenAICompatCapabilities(modelId, config);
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

      const capabilities = inferOpenAICompatCapabilities(model, config);
      if (hasVideoInputPart(request.parts) && !capabilities.supportsDirectVideo) {
        throw new ProviderAdapterError(
          "UNSUPPORTED_VIDEO_INPUT",
          `当前 OpenAI 兼容供应商或模型 (${model}) 未启用直接 video_url 输入，请改用抽帧拼图模式`,
          { adapterId },
        );
      }

      const useResponses = config.endpointType === "openai_responses";
      const executor = useResponses ? executeResponses : executeChatCompletions;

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
          result = await executor(
            config,
            request,
            request.responseFormat,
            timeoutHandle.signal,
          );
        } catch (err) {
          // Graceful degradation when relay/model rejects strict json_schema with HTTP 400:
          // retry with json_object, and if that also returns 400, retry with plain JSON prompt.
          if (
            err instanceof ProviderAdapterError &&
            err.code === "HTTP_ERROR" &&
            err.status === 400 &&
            request.responseFormat?.type === "json_schema"
          ) {
            try {
              result = await executor(
                config,
                request,
                { type: "json_object" },
                timeoutHandle.signal,
              );
            } catch (secondErr) {
              if (
                secondErr instanceof ProviderAdapterError &&
                secondErr.code === "HTTP_ERROR" &&
                secondErr.status === 400
              ) {
                result = await executor(
                  config,
                  request,
                  undefined,
                  timeoutHandle.signal,
                );
              } else {
                throw secondErr;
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
        label: "OpenAI 兼容接口 (通用/中转)",
        description:
          "支持 OpenAI / New-API / One-API / OpenRouter 等任意 OpenAI 兼容中转，自动支持 /chat/completions 与 /responses。",
        defaultBaseUrl: OPENAI_DEFAULT_BASE_URL,
        defaultEndpointType: "openai_chat_completions",
        apiKeyPlaceholder: "sk-...",
        models: OPENAI_COMPAT_MODEL_PRESETS.map((m) => ({
          ...m,
          capabilities: { ...m.capabilities },
        })),
      };
    },
  };
}

export const openaiCompatAdapter = createOpenAICompatAdapter();
