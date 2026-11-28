export type BuiltinProviderAdapterId =
  | "dashscope"
  | "openai_compatible"
  | "local_llama"
  | "clipiq_cloud";

/**
 * Extensible provider adapter identifier.
 * Built-in IDs get autocomplete while custom adapters (e.g. "gemini", "volcengine_doubao")
 * can register freely without modifying core types.
 */
export type ProviderAdapterId = BuiltinProviderAdapterId | (string & {});

export type MultimodalInputPart =
  | { type: "text"; text: string }
  | { type: "image_url"; url: string; detail?: "low" | "high" | "auto" }
  | { type: "video_url"; url: string; fps?: number };

export type JsonSchemaSpec = {
  name: string;
  strict?: boolean;
  schema: Record<string, unknown>;
  description?: string;
};

export type ResponseFormat =
  | { type: "text" }
  | { type: "json_object" }
  | {
      type: "json_schema";
      name?: string;
      strict?: boolean;
      schema?: Record<string, unknown>;
      description?: string;
      json_schema?: JsonSchemaSpec;
    };

export type NormalizedUsage = {
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  cacheReadTokens?: number;
  cacheCreationTokens?: number;
};

export type AdapterRequest = {
  model: string;
  systemText: string;
  parts: MultimodalInputPart[];
  temperature?: number;
  maxTokens?: number;
  responseFormat?: ResponseFormat;
  enableThinking?: boolean;
  timeoutMs?: number;
  seed?: number;
  signal?: AbortSignal;
};

export type ParsedSource = "content" | "reasoning" | "none";

export type AdapterResponse<T = unknown> = {
  parsed: T | null;
  rawText: string;
  reasoningText: string;
  parsedSource: ParsedSource;
  usage: NormalizedUsage | null;
  model: string | null;
  latencyMs: number;
};

export type AdapterCapabilities = {
  supportsDirectVideo: boolean;
  supportsVision: boolean;
  supportsJsonSchema: boolean;
  supportsThinkingControl: boolean;
  defaultContextSize: number;
  recommendedConcurrency: number;
};

export type ProviderEndpointKind =
  | "openai_chat_completions"
  | "openai_responses"
  | "local_llama_server"
  | "clipiq_cloud_gateway"
  | (string & {});

export type CloudExecutionTier = "local" | "standard" | "pro";
export type CloudGatewayTaskType =
  | "material_analyze"
  | "roughcut_plan"
  | "video_analyze"
  | "asr";

export type ProviderConfig = {
  id?: string;
  name?: string;
  adapterId?: ProviderAdapterId;
  source?: "remote" | "local_llama" | "local_whisper" | "clipiq_cloud" | (string & {});
  baseUrl?: string;
  apiKeyRef?: string;
  apiKey?: string;
  model?: string;
  endpointType?: ProviderEndpointKind;
  inputMode?: "auto" | "direct_video" | "keyframe_sequence" | (string & {});
  contextSize?: number;
  maxOutputTokens?: number;
  temperature?: number;
  enableThinking?: boolean;
  timeoutMs?: number;
  extraHeaders?: Record<string, string>;
  /** ClipIQ Cloud Gateway options (when adapterId === "clipiq_cloud"). */
  executionTier?: CloudExecutionTier;
  taskType?: CloudGatewayTaskType;
  jobId?: string;
  gatewayUrl?: string;
  authToken?: string;
  /** True when the caller has already acquired a local llama.cpp slot. */
  _preacquired?: boolean;
};

export type ModelPresetRole =
  | "flash_vision"
  | "strong_vision"
  | "strong_text"
  | "fast_text";

export type ProviderModelPreset = {
  id: string;
  label: string;
  family?: string;
  capabilities: AdapterCapabilities;
  recommendedRoles?: ModelPresetRole[];
  notes?: string;
};

export type ProviderPreset = {
  adapterId: ProviderAdapterId;
  label: string;
  description: string;
  defaultBaseUrl: string;
  defaultEndpointType: ProviderEndpointKind;
  apiKeyPlaceholder?: string;
  models: ProviderModelPreset[];
};

export type AdapterErrorCode =
  | "UNSUPPORTED_VIDEO_INPUT"
  | "TIMEOUT"
  | "ABORTED"
  | "HTTP_ERROR"
  | "INVALID_REQUEST"
  | "LOCAL_SLOT_UNAVAILABLE"
  | "ADAPTER_NOT_FOUND"
  | "INSUFFICIENT_CREDITS"
  | "GATEWAY_UNAVAILABLE";

export class ProviderAdapterError extends Error {
  readonly code: AdapterErrorCode;
  readonly status?: number;
  readonly adapterId?: ProviderAdapterId;
  readonly details?: unknown;

  constructor(
    code: AdapterErrorCode,
    message: string,
    options?: {
      status?: number;
      adapterId?: ProviderAdapterId;
      details?: unknown;
      cause?: unknown;
    },
  ) {
    super(message);
    this.name = "ProviderAdapterError";
    this.code = code;
    this.status = options?.status;
    this.adapterId = options?.adapterId;
    this.details = options?.details;
    if (options?.cause !== undefined) {
      (this as Error & { cause?: unknown }).cause = options.cause;
    }
  }
}

export interface ModelProviderAdapter {
  readonly id: ProviderAdapterId;
  readonly label: string;
  /** Higher priority matches first during auto-resolution; default is 0. */
  readonly priority?: number;
  matchProvider(config: ProviderConfig): boolean;
  getCapabilities(modelId: string, config?: ProviderConfig): AdapterCapabilities;
  completeJson<T = unknown>(
    config: ProviderConfig,
    request: AdapterRequest,
  ): Promise<AdapterResponse<T>>;
  getPreset?(): ProviderPreset;
}

/**
 * Bound JSON-completion callback for decoupled downstream engines (e.g. roughcut v2).
 */
export type CompleteJsonFn = <T = unknown>(
  request: AdapterRequest,
) => Promise<AdapterResponse<T>>;
