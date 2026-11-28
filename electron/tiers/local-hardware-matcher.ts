import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";

const runtimeRequire = createRequire(
  typeof __filename === "string"
    ? __filename
    : path.resolve(process.cwd(), "electron/tiers/local-hardware-matcher.ts"),
);

type ManifestQuantization = {
  key: string;
  label: string;
  repo?: string;
  llmFile?: string;
  mmprojFile?: string;
  sizeBytes: number;
};

type ManifestPresetEntry = {
  key: string;
  family: string;
  params: string;
  name: string;
  description: string;
  primaryCapabilities: string[];
  secondaryTags?: string[];
  available: boolean;
  contextSize: number;
  nativeContextSize?: number;
  quantizations: ManifestQuantization[];
};

type LocalModelsManifestModule = {
  PRESETS: Record<string, ManifestPresetEntry>;
  DEFAULT_VISION_MODEL_KEY: string;
};

const { PRESETS, DEFAULT_VISION_MODEL_KEY } = runtimeRequire(
  "../local-models.manifest.cjs",
) as LocalModelsManifestModule;

export type HardwareBackend = "metal" | "cuda" | "rocm" | "cpu" | (string & {});

export type MachineSpecsInput = {
  platform?: NodeJS.Platform | string;
  arch?: string;
  totalMemoryBytes: number;
  availableMemoryBytes?: number;
  isAppleSilicon?: boolean;
  cpuModel?: string;
  backend?: HardwareBackend;
};

export type LocalFeasibility = "optimal" | "good" | "limited";

export type LocalEngineReadiness = {
  llmDownloaded: boolean;
  whisperDownloaded: boolean;
  llamaBinaryReady: boolean;
  whisperBinaryReady: boolean;
  allReady: boolean;
  daemonAvailable: boolean;
};

export type HardwareLocalMatch = {
  llmModelKey: string;
  llmModelName: string;
  llmParams: string;
  llmQuantLabel: string;
  llmSizeBytes: number;
  llmContextSize: number;
  whisperModelKey: string;
  whisperShortName: "large-v3-turbo" | "medium" | "small" | "base";
  whisperModelLabel: string;
  localFeasibility: LocalFeasibility;
  recommendCloudAsr: boolean;
  hardwareSummary: string;
  hardwareBadge: string;
  machine: {
    platform: string;
    arch: string;
    totalMemoryGB: number;
    availableMemoryGB: number;
    isAppleSilicon: boolean;
    backend: string;
    cpuModel: string;
  };
  readiness?: LocalEngineReadiness;
};

const WHISPER_META: Record<
  "large-v3-turbo" | "medium" | "small" | "base",
  { key: string; label: string }
> = {
  "large-v3-turbo": {
    key: "whisper-large-v3-turbo",
    label: "Whisper Large V3 Turbo",
  },
  medium: {
    key: "whisper-medium",
    label: "Whisper Medium",
  },
  small: {
    key: "whisper-small",
    label: "Whisper Small",
  },
  base: {
    key: "whisper-base",
    label: "Whisper Base",
  },
};

function formatBackendLabel(backend: string, isAppleSilicon: boolean): string {
  if (isAppleSilicon || backend === "metal") return "Metal";
  if (backend === "cuda") return "CUDA";
  if (backend === "rocm") return "ROCm";
  return "CPU";
}

function resolveManifestPreset(
  preferredKeys: readonly string[],
): ManifestPresetEntry {
  for (const key of preferredKeys) {
    const entry = PRESETS[key];
    if (entry && entry.available) return entry;
  }
  return PRESETS[DEFAULT_VISION_MODEL_KEY] || Object.values(PRESETS)[0];
}

function sanitizeCpuModel(rawCpuModel: unknown): string {
  const cleaned = String(rawCpuModel ?? "")
    .replace(/\s+/g, " ")
    .trim();
  if (cleaned && !/^unknown(\s+cpu)?$/i.test(cleaned)) {
    return cleaned;
  }
  const osModel = String(os.cpus()?.[0]?.model ?? "")
    .replace(/\s+/g, " ")
    .trim();
  if (osModel && !/^unknown(\s+cpu)?$/i.test(osModel)) {
    return osModel;
  }
  return "";
}

export function detectFallbackMachineSpecs(): MachineSpecsInput {
  const totalMemoryBytes = os.totalmem();
  const isAppleSilicon =
    process.platform === "darwin" && process.arch === "arm64";
  const backend: HardwareBackend = isAppleSilicon ? "metal" : "cpu";
  const availableMemoryBytes = Math.max(
    0,
    Math.min(os.freemem() || totalMemoryBytes * 0.65, totalMemoryBytes),
  );
  return {
    platform: process.platform,
    arch: process.arch,
    totalMemoryBytes,
    availableMemoryBytes,
    isAppleSilicon,
    cpuModel: sanitizeCpuModel(""),
    backend,
  };
}

/**
 * Selects ONE single optimal local multimodal model + ONE optimal Whisper model
 * for the current machine so local execution never suffers multi-model cold-start
 * switching between 2B / 4B / 9B stages.
 */
export function matchLocalHardwareModel(
  specs: MachineSpecsInput,
): HardwareLocalMatch {
  const totalBytes = Math.max(0, Number(specs.totalMemoryBytes) || 0);
  const availableBytes = Math.max(
    0,
    Number(specs.availableMemoryBytes ?? totalBytes * 0.7) || 0,
  );
  const totalMemoryGB = Math.round((totalBytes / 1024 ** 3) * 10) / 10;
  const availableMemoryGB = Math.round((availableBytes / 1024 ** 3) * 10) / 10;
  const platform = String(specs.platform || process.platform);
  const arch = String(specs.arch || process.arch);
  const isAppleSilicon =
    specs.isAppleSilicon === true ||
    (platform === "darwin" && arch === "arm64");
  const rawBackend = String(
    specs.backend || (isAppleSilicon ? "metal" : "cpu"),
  ).toLowerCase();
  const hasGpuAcceleration =
    isAppleSilicon ||
    rawBackend === "metal" ||
    rawBackend === "cuda" ||
    rawBackend === "rocm";

  let llmPreset: ManifestPresetEntry;
  let whisperShortName: "large-v3-turbo" | "medium" | "small" | "base";
  let localFeasibility: LocalFeasibility;
  let recommendCloudAsr: boolean;

  // Thresholds allow slight OS-reserved RAM variance (e.g. 31.6 GB for a 32 GB box, 15.6 GB for 16 GB)
  if (!hasGpuAcceleration || totalMemoryGB < 15.5) {
    llmPreset = resolveManifestPreset(["qwen3_5_2b_q4km"]);
    whisperShortName = "base";
    localFeasibility = "limited";
    recommendCloudAsr = true;
  } else if (totalMemoryGB >= 31) {
    llmPreset = resolveManifestPreset([
      "qwen3_5_35b_a3b_udq4xl",
      "qwen3_6_27b_q4km",
      "qwen3_5_27b_q4km",
    ]);
    whisperShortName = "large-v3-turbo";
    localFeasibility = "optimal";
    recommendCloudAsr = false;
  } else if (totalMemoryGB >= 23) {
    llmPreset = resolveManifestPreset(["qwen3_5_9b_q4km", "qwen3_5_4b_q4km"]);
    whisperShortName = "medium";
    localFeasibility = "optimal";
    recommendCloudAsr = false;
  } else {
    // 16 GB - 22.9 GB with GPU / Metal
    llmPreset = resolveManifestPreset(["qwen3_5_4b_q4km", "qwen3_5_2b_q4km"]);
    whisperShortName = "small";
    localFeasibility = "good";
    recommendCloudAsr = false;
  }

  const quant = llmPreset.quantizations[0];
  const whisper = WHISPER_META[whisperShortName];
  const backendLabel = formatBackendLabel(rawBackend, isAppleSilicon);
  const roundedMemGB = Math.round(totalMemoryGB);
  const hardwareBadge = `${roundedMemGB} GB · ${backendLabel}`;
  const hardwareSummary = recommendCloudAsr
    ? `已匹配 ${llmPreset.name} · 建议云端转写`
    : `已匹配 ${llmPreset.name} · 本地 Whisper`;

  return {
    llmModelKey: llmPreset.key,
    llmModelName: llmPreset.name,
    llmParams: llmPreset.params,
    llmQuantLabel: quant?.label || "Q4_K_M",
    llmSizeBytes: quant?.sizeBytes || 0,
    llmContextSize: llmPreset.contextSize || 8192,
    whisperModelKey: whisper.key,
    whisperShortName,
    whisperModelLabel: whisper.label,
    localFeasibility,
    recommendCloudAsr,
    hardwareSummary,
    hardwareBadge,
    machine: {
      platform,
      arch,
      totalMemoryGB,
      availableMemoryGB,
      isAppleSilicon,
      backend: rawBackend,
      cpuModel: sanitizeCpuModel(specs.cpuModel),
    },
  };
}
