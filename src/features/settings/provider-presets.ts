import type {
  ModelCapability,
  ModelProvider,
  ProviderAdapterId,
  ProviderEndpointType,
  ProviderModel,
  ProviderPresetInfo,
  ProviderPresetModel,
} from "../../types";

export const DASHSCOPE_BASE_URL = "https://dashscope.aliyuncs.com/compatible-mode/v1";
export const OPENAI_COMPAT_BASE_URL = "https://api.openai.com/v1";

export type QuickProviderPreset = {
  id: string;
  adapterId: ProviderAdapterId;
  label: string;
  description: string;
  baseUrl: string;
  endpointType: ProviderEndpointType;
  inputMode: ModelProvider["inputMode"];
  models: ProviderModel[];
};

const DASHSCOPE_RECOMMENDED_MODELS: ProviderModel[] = [
  {
    id: "qwen3-vl-flash",
    label: "Qwen3-VL-Flash",
    family: "Qwen3-VL",
    capabilities: ["vision", "fast", "long_context"],
    capabilitiesSource: "manifest",
    contextSize: 262_144,
    isThinking: true,
  },
  {
    id: "qwen-vl-plus",
    label: "Qwen-VL-Plus",
    family: "Qwen-VL",
    capabilities: ["vision", "long_context"],
    capabilitiesSource: "manifest",
    contextSize: 131_072,
    isThinking: true,
  },
  {
    id: "qwen3-max",
    label: "Qwen3-Max",
    family: "Qwen3",
    capabilities: ["text", "reasoning", "long_context"],
    capabilitiesSource: "manifest",
    contextSize: 262_144,
    isThinking: true,
  },
  {
    id: "qwen-plus",
    label: "Qwen-Plus",
    family: "Qwen",
    capabilities: ["text", "long_context"],
    capabilitiesSource: "manifest",
    contextSize: 1_000_000,
    isThinking: true,
  },
];

const OPENAI_COMPAT_STARTER_MODELS: ProviderModel[] = [
  {
    id: "gpt-4.1-mini",
    label: "GPT-4.1 Mini",
    family: "GPT-4.1",
    capabilities: ["vision", "fast", "long_context"],
    capabilitiesSource: "inferred",
    contextSize: 1_047_576,
  },
  {
    id: "gpt-4.1",
    label: "GPT-4.1",
    family: "GPT-4.1",
    capabilities: ["vision", "reasoning", "long_context"],
    capabilitiesSource: "inferred",
    contextSize: 1_047_576,
  },
];

export const BUILTIN_QUICK_PROVIDER_PRESETS: QuickProviderPreset[] = [
  {
    id: "dashscope",
    adapterId: "dashscope",
    label: "阿里百炼 (DashScope)",
    description: "原生视频输入 · Qwen3-VL / Qwen3-Max",
    baseUrl: DASHSCOPE_BASE_URL,
    endpointType: "openai_chat_completions",
    inputMode: "direct_video",
    models: DASHSCOPE_RECOMMENDED_MODELS,
  },
  {
    id: "openai_compatible",
    adapterId: "openai_compatible",
    label: "OpenAI 兼容中转",
    description: "New-API / OpenRouter / 自建代理",
    baseUrl: OPENAI_COMPAT_BASE_URL,
    endpointType: "openai_chat_completions",
    inputMode: "auto",
    models: OPENAI_COMPAT_STARTER_MODELS,
  },
];

function presetModelToProviderModel(model: ProviderPresetModel): ProviderModel {
  const caps: ModelCapability[] = [];
  if (model.capabilities.supportsVision) caps.push("vision");
  else caps.push("text");
  if (model.recommendedRoles?.includes("flash_vision") || model.recommendedRoles?.includes("fast_text")) {
    caps.push("fast");
  }
  if (model.recommendedRoles?.includes("strong_text") || model.capabilities.supportsThinkingControl) {
    caps.push("reasoning");
  }
  if (model.capabilities.defaultContextSize >= 128_000) {
    caps.push("long_context");
  }
  return {
    id: model.id,
    label: model.label || model.id,
    family: model.family,
    capabilities: Array.from(new Set(caps)),
    capabilitiesSource: "manifest",
    contextSize: model.capabilities.defaultContextSize,
    isThinking: model.capabilities.supportsThinkingControl,
  };
}

/**
 * Merges dynamically registered remote adapter presets from Electron main
 * with the built-in quick presets so future adapters (Gemini, Doubao, etc.)
 * show up automatically without hardcoding.
 */
export function mergeQuickProviderPresets(
  remotePresets?: ProviderPresetInfo[] | null,
): QuickProviderPreset[] {
  const result = BUILTIN_QUICK_PROVIDER_PRESETS.map((p) => ({
    ...p,
    models: p.models.map((m) => ({ ...m, capabilities: [...m.capabilities] })),
  }));
  if (!Array.isArray(remotePresets) || remotePresets.length === 0) {
    return result;
  }

  const knownIds = new Set(result.map((p) => p.adapterId));
  for (const preset of remotePresets) {
    if (!preset || preset.adapterId === "local_llama") continue;
    if (knownIds.has(preset.adapterId)) continue;
    knownIds.add(preset.adapterId);
    const hasDirectVideo = preset.models.some((m) => m.capabilities.supportsDirectVideo);
    const endpointType: ProviderEndpointType =
      preset.defaultEndpointType === "openai_responses"
        ? "openai_responses"
        : "openai_chat_completions";
    result.push({
      id: preset.adapterId,
      adapterId: preset.adapterId,
      label: preset.label,
      description: preset.description,
      baseUrl: preset.defaultBaseUrl,
      endpointType,
      inputMode: hasDirectVideo ? "direct_video" : "auto",
      models:
        preset.models.length > 0
          ? preset.models.slice(0, 6).map(presetModelToProviderModel)
          : [],
    });
  }
  return result;
}

export function buildProviderFromPreset(
  preset: QuickProviderPreset,
  idSuffix: string | number = Date.now(),
): ModelProvider {
  const models = preset.models.map((m) => ({
    ...m,
    capabilities: [...m.capabilities],
  }));
  return {
    id: `${preset.adapterId}-${idSuffix}`,
    name: preset.label,
    source: "remote",
    adapterId: preset.adapterId,
    baseUrl: preset.baseUrl,
    apiKeyRef: "",
    endpointType: preset.endpointType,
    inputMode: preset.inputMode,
    models,
    model: models[0]?.id ?? "",
    kind: "video",
  };
}

export function resolveAdapterLabel(provider: Pick<ModelProvider, "adapterId" | "source" | "baseUrl" | "endpointType">): string {
  if (provider.source === "local_llama" || provider.adapterId === "local_llama") {
    return "本地 llama.cpp";
  }
  if (provider.source === "local_whisper" || provider.endpointType === "local_whisper_cpp") {
    return "本地 Whisper";
  }
  if (
    provider.adapterId === "dashscope" ||
    /dashscope(?:-intl|-us)?\.aliyuncs\.com/i.test(provider.baseUrl || "")
  ) {
    return "阿里百炼";
  }
  if (!provider.adapterId || provider.adapterId === "openai_compatible") {
    return "OpenAI 兼容";
  }
  return provider.adapterId;
}
