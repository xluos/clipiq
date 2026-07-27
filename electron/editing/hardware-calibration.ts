import { createHash } from "node:crypto";

export const HARDWARE_CALIBRATION_REPORT_SCHEMA =
  "clipiq.hardware-calibration-report/v1" as const;
export const HARDWARE_PROFILE_SCHEMA =
  "clipiq.hardware-performance-profile/v1" as const;
export const MEDIA_WORKLOAD_SCHEMA =
  "clipiq.media-workload-fingerprint/v1" as const;

export type CalibrationCacheState = "cold" | "hot" | "unknown";
export type CalibrationCacheControl =
  | "declared_only"
  | "os_cache_drop_verified"
  | "prewarmed_verified";
export type CalibrationStorageClass =
  | "local_ssd"
  | "local_hdd"
  | "external"
  | "network"
  | "unknown";
export type CalibrationAnalysisMode = "quick" | "standard" | "detailed";

export type MediaWorkloadFingerprintV1 = {
  schemaVersion: typeof MEDIA_WORKLOAD_SCHEMA;
  sourceCount: number;
  totalDurationSec: number;
  totalBytes: number;
  averageBitrateMbps: number;
  peakSourceBitrateMbps?: number;
  width: number;
  height: number;
  fps: number;
  codec: string;
  bitDepth?: number;
  hasAudio: boolean;
  audioChannels?: number;
  storageClass: CalibrationStorageClass;
  sampledFrameCount: number;
  shotCount: number;
  analysisMode: CalibrationAnalysisMode;
};

export type CalibrationMediaMetadata = {
  durationSec: number;
  sizeBytes: number;
  averageBitrateMbps?: number;
  peakSourceBitrateMbps?: number;
  width: number;
  height: number;
  fps: number;
  codec: string;
  bitDepth?: number;
  hasAudio: boolean;
  audioChannels?: number;
};

export type HardwareSnapshot = {
  cpuModel: string;
  logicalCores: number;
  totalRamBytes: number;
  gpuModel?: string;
  vramBytes?: number;
  compiledHardwareDecode?: readonly string[];
  compiledHardwareEncode?: readonly string[];
  /**
   * Runtime-verified capabilities only. A decoder or encoder being compiled
   * into FFmpeg is not evidence that it works on the current machine.
   */
  verifiedHardwareDecode: readonly string[];
  verifiedHardwareEncode: readonly string[];
};

export type CalibrationStageName =
  | "ffprobe"
  | "disk_read"
  | "disk_write"
  | "ffmpeg_decode_software"
  | "ffmpeg_decode_hardware"
  | "ffmpeg_encode_proxy";
export type CalibrationStageStatus =
  | "planned"
  | "completed"
  | "skipped"
  | "failed";

export type CalibrationStageMeasurementInput = {
  stage: CalibrationStageName;
  status: CalibrationStageStatus;
  cacheState: CalibrationCacheState;
  metricKey?: string;
  wallTimeMs?: number;
  bytesProcessed?: number;
  mediaDurationSec?: number;
  megaPixelsProcessed?: number;
  exitCode?: number | null;
  reason?: string;
};

export type CalibrationStageMeasurement =
  CalibrationStageMeasurementInput & {
    throughputMBps?: number;
    megaPixelsPerSec?: number;
    realtimeFactor?: number;
  };

export type CalibrationEnvironment = {
  platform: string;
  arch: string;
  osRelease: string;
  nodeVersion: string;
  clipiqVersion?: string;
  gitCommit?: string;
  gitDirty?: boolean;
  dependencies: Record<string, string>;
  tools: {
    ffmpeg?: string;
    ffprobe?: string;
  };
};

export type HardwarePerformanceProfileV1 = {
  schemaVersion: typeof HARDWARE_PROFILE_SCHEMA;
  cpuModel: string;
  logicalCores: number;
  totalRamBytes: number;
  gpuModel?: string;
  vramBytes?: number;
  compiledHardwareDecode: string[];
  compiledHardwareEncode: string[];
  verifiedHardwareDecode: string[];
  verifiedHardwareEncode: string[];
  diskReadMBps?: number;
  diskWriteMBps?: number;
  decodeMPixelsPerSec?: Record<string, number>;
  encodeMPixelsPerSec?: Record<string, number>;
  llmPrefillTokensPerSec?: number;
  llmDecodeTokensPerSec?: number;
  calibrationCacheStates: CalibrationCacheState[];
};

export const DEFAULT_HARDWARE_BASELINE_REQUIRED_STAGES = [
  "disk_read",
  "disk_write",
  "ffmpeg_decode_software",
  "ffmpeg_encode_proxy",
] as const satisfies readonly CalibrationStageName[];

export type HardwareCalibrationBaselineOptions = {
  minimumRepetitions?: number;
  requiredStages?: readonly CalibrationStageName[];
  requireLocalLlmMetrics?: boolean;
};

export type HardwareCalibrationBaselineEvaluation = {
  eligible: boolean;
  reasons: string[];
  minimumRepetitions: number;
  requiredStages: CalibrationStageName[];
  completedRepetitions: Partial<Record<CalibrationStageName, number>>;
};

export type HardwareCalibrationReportV1 = {
  schemaVersion: typeof HARDWARE_CALIBRATION_REPORT_SCHEMA;
  generatedAt: string;
  dryRun: boolean;
  cacheState: CalibrationCacheState;
  cacheControl: CalibrationCacheControl;
  calibrationWindowSec?: number;
  sample: {
    basename?: string;
    sourceSizeBytes?: number;
  };
  environment: CalibrationEnvironment;
  mediaWorkload?: MediaWorkloadFingerprintV1;
  hardwareProfile: HardwarePerformanceProfileV1;
  stages: CalibrationStageMeasurement[];
  warnings: string[];
  baselineEligibility?: HardwareCalibrationBaselineEvaluation;
  reportDigestSha256?: string;
};

export type HardwareCalibrationValidation = {
  valid: boolean;
  errors: string[];
  warnings: string[];
};

export type HardwareCalibrationValidationOptions = {
  requireBaselineEligible?: boolean;
  baseline?: HardwareCalibrationBaselineOptions;
};

function finitePositive(value: unknown): number | undefined {
  const numeric = Number(value);
  return Number.isFinite(numeric) && numeric > 0 ? numeric : undefined;
}

function finiteNonNegative(value: unknown): number | undefined {
  const numeric = Number(value);
  return Number.isFinite(numeric) && numeric >= 0 ? numeric : undefined;
}

function rounded(value: number): number {
  return Math.round(value * 1_000) / 1_000;
}

function sortedUnique(values: readonly string[]): string[] {
  return [...new Set(
    values
      .map((value) => value.trim().toLocaleLowerCase())
      .filter(Boolean),
  )].sort();
}

function median(values: number[]): number | undefined {
  const sorted = values
    .filter((value) => Number.isFinite(value) && value > 0)
    .sort((left, right) => left - right);
  if (sorted.length === 0) return undefined;
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0
    ? (sorted[middle - 1] + sorted[middle]) / 2
    : sorted[middle];
}

export function effectiveCalibrationCacheState(
  requestedState: CalibrationCacheState,
  cacheControl: CalibrationCacheControl,
): CalibrationCacheState {
  if (
    requestedState === "cold"
    && cacheControl !== "os_cache_drop_verified"
  ) {
    return "unknown";
  }
  return requestedState;
}

export function frameRateFromFfprobe(value: unknown): number | undefined {
  if (typeof value === "number") return finitePositive(value);
  if (typeof value !== "string" || !value || value === "N/A") return undefined;
  const [numeratorText, denominatorText] = value.split("/");
  const numerator = finitePositive(numeratorText);
  const denominator = denominatorText === undefined
    ? 1
    : finitePositive(denominatorText);
  return numerator && denominator ? numerator / denominator : undefined;
}

export function inferFfprobeBitDepth(stream: {
  bits_per_raw_sample?: unknown;
  bits_per_sample?: unknown;
  pix_fmt?: unknown;
  profile?: unknown;
}): number | undefined {
  const explicit = finitePositive(stream.bits_per_raw_sample)
    || finitePositive(stream.bits_per_sample);
  if (explicit) return explicit;
  const pixelFormat = String(stream.pix_fmt || "").toLocaleLowerCase();
  const pixelDepth = pixelFormat.match(
    /(?:p|gbrp|gray)(9|10|12|14|16)(?:le|be)?$/,
  );
  if (pixelDepth) return Number(pixelDepth[1]);
  const profileDepth = String(stream.profile || "").match(
    /\b(?:main|profile)\s*(10|12)\b/i,
  );
  if (profileDepth) return Number(profileDepth[1]);
  return pixelFormat && pixelFormat !== "unknown" ? 8 : undefined;
}

export function buildMediaWorkloadFingerprint(
  metadata: CalibrationMediaMetadata,
  options: {
    storageClass?: CalibrationStorageClass;
    sampledFrameCount?: number;
    shotCount?: number;
    analysisMode?: CalibrationAnalysisMode;
  } = {},
): MediaWorkloadFingerprintV1 {
  const durationSec = finitePositive(metadata.durationSec);
  const totalBytes = finitePositive(metadata.sizeBytes);
  const width = finitePositive(metadata.width);
  const height = finitePositive(metadata.height);
  const fps = finitePositive(metadata.fps);
  const codec = metadata.codec.trim().toLocaleLowerCase();
  if (!durationSec || !totalBytes || !width || !height || !fps || !codec) {
    throw new Error("素材工作量缺少有效的时长、大小、尺寸、帧率或 codec");
  }
  const reportedBitrate = finitePositive(metadata.averageBitrateMbps);
  const calculatedBitrate = (totalBytes * 8) / durationSec / 1_000_000;
  const audioChannels = finitePositive(metadata.audioChannels);
  const bitDepth = finitePositive(metadata.bitDepth);
  return {
    schemaVersion: MEDIA_WORKLOAD_SCHEMA,
    sourceCount: 1,
    totalDurationSec: rounded(durationSec),
    totalBytes: Math.round(totalBytes),
    averageBitrateMbps: rounded(reportedBitrate || calculatedBitrate),
    peakSourceBitrateMbps: finitePositive(metadata.peakSourceBitrateMbps) ===
        undefined
      ? undefined
      : rounded(Number(metadata.peakSourceBitrateMbps)),
    width: Math.round(width),
    height: Math.round(height),
    fps: rounded(fps),
    codec,
    bitDepth: bitDepth ? Math.round(bitDepth) : undefined,
    hasAudio: metadata.hasAudio,
    audioChannels: metadata.hasAudio && audioChannels
      ? Math.round(audioChannels)
      : undefined,
    storageClass: options.storageClass || "unknown",
    sampledFrameCount: Math.round(
      finiteNonNegative(options.sampledFrameCount) || 0,
    ),
    shotCount: Math.round(finiteNonNegative(options.shotCount) || 0),
    analysisMode: options.analysisMode || "standard",
  };
}

export function decodedMegaPixels(
  workload: Pick<
    MediaWorkloadFingerprintV1,
    "width" | "height" | "fps"
  >,
  durationSec: number,
): number {
  const duration = finitePositive(durationSec);
  if (!duration) return 0;
  return rounded(
    workload.width * workload.height * workload.fps * duration / 1_000_000,
  );
}

export function normalizeCalibrationStageMeasurement(
  input: CalibrationStageMeasurementInput,
): CalibrationStageMeasurement {
  const wallTimeMs = finitePositive(input.wallTimeMs);
  if (input.status === "completed" && !wallTimeMs) {
    throw new Error(`${input.stage} 完成状态必须包含正数 wallTimeMs`);
  }
  const seconds = wallTimeMs ? wallTimeMs / 1_000 : undefined;
  const bytesProcessed = finitePositive(input.bytesProcessed);
  const megaPixelsProcessed = finitePositive(input.megaPixelsProcessed);
  const mediaDurationSec = finitePositive(input.mediaDurationSec);
  return {
    ...input,
    wallTimeMs: wallTimeMs === undefined ? undefined : rounded(wallTimeMs),
    bytesProcessed: bytesProcessed === undefined
      ? undefined
      : Math.round(bytesProcessed),
    mediaDurationSec: mediaDurationSec === undefined
      ? undefined
      : rounded(mediaDurationSec),
    megaPixelsProcessed: megaPixelsProcessed === undefined
      ? undefined
      : rounded(megaPixelsProcessed),
    throughputMBps: seconds && bytesProcessed
      ? rounded(bytesProcessed / 1_000_000 / seconds)
      : undefined,
    megaPixelsPerSec: seconds && megaPixelsProcessed
      ? rounded(megaPixelsProcessed / seconds)
      : undefined,
    realtimeFactor: seconds && mediaDurationSec
      ? rounded(seconds / mediaDurationSec)
      : undefined,
  };
}

export function parseFfmpegHardwareCapabilities(input: {
  hwaccels?: string;
  decoders?: string;
  encoders?: string;
}): {
  compiledHardwareDecode: string[];
  compiledHardwareEncode: string[];
} {
  const hardwareDecode: string[] = [];
  const hardwareEncode: string[] = [];
  const hwaccelNames = new Set([
    "cuda",
    "d3d11va",
    "d3d12va",
    "dxva2",
    "qsv",
    "vaapi",
    "vdpau",
    "videotoolbox",
    "vulkan",
  ]);
  for (const line of String(input.hwaccels || "").split(/\r?\n/)) {
    const name = line.trim().toLocaleLowerCase();
    if (hwaccelNames.has(name)) hardwareDecode.push(name);
  }
  const decoderPattern =
    /\b([a-z0-9]+_(?:cuvid|qsv|v4l2m2m|videotoolbox))\b/giu;
  for (const match of String(input.decoders || "").matchAll(decoderPattern)) {
    hardwareDecode.push(match[1]);
  }
  const encoderPattern =
    /\b([a-z0-9]+_(?:nvenc|qsv|amf|videotoolbox|vaapi|v4l2m2m))\b/giu;
  for (const match of String(input.encoders || "").matchAll(encoderPattern)) {
    hardwareEncode.push(match[1]);
  }
  return {
    compiledHardwareDecode: sortedUnique(hardwareDecode),
    compiledHardwareEncode: sortedUnique(hardwareEncode),
  };
}

export function selectCompiledHardwareDecoder(
  codec: string,
  compiledHardwareDecode: readonly string[],
): string | undefined {
  const normalizedCodec = codec.trim().toLocaleLowerCase();
  const decoderCodec = normalizedCodec === "h265"
    ? "hevc"
    : normalizedCodec === "avc" || normalizedCodec === "avc1"
      ? "h264"
      : normalizedCodec;
  const suffixPreference = [
    "cuvid",
    "qsv",
    "v4l2m2m",
    "videotoolbox",
  ];
  const candidates = sortedUnique(compiledHardwareDecode)
    .filter((name) => name.startsWith(`${decoderCodec}_`));
  return candidates.sort((left, right) => {
    const leftSuffix = suffixPreference.indexOf(
      left.slice(decoderCodec.length + 1),
    );
    const rightSuffix = suffixPreference.indexOf(
      right.slice(decoderCodec.length + 1),
    );
    const leftRank = leftSuffix < 0 ? suffixPreference.length : leftSuffix;
    const rightRank = rightSuffix < 0 ? suffixPreference.length : rightSuffix;
    return leftRank - rightRank || left.localeCompare(right);
  })[0];
}

function medianStageMetric(
  stages: readonly CalibrationStageMeasurement[],
  stageName: CalibrationStageName,
  property: "throughputMBps" | "megaPixelsPerSec",
): number | undefined {
  return median(
    stages
      .filter((stage) =>
        stage.status === "completed" && stage.stage === stageName)
      .map((stage) => Number(stage[property] || 0)),
  );
}

function groupedStageMetrics(
  stages: readonly CalibrationStageMeasurement[],
  stageNames: readonly CalibrationStageName[],
): Record<string, number> | undefined {
  const groups = new Map<string, number[]>();
  for (const stage of stages) {
    if (
      stage.status !== "completed"
      || !stageNames.includes(stage.stage)
      || !stage.metricKey
      || !stage.megaPixelsPerSec
    ) {
      continue;
    }
    const values = groups.get(stage.metricKey) || [];
    values.push(stage.megaPixelsPerSec);
    groups.set(stage.metricKey, values);
  }
  const entries = [...groups.entries()]
    .map(([key, values]) => [key, median(values)] as const)
    .filter((entry): entry is readonly [string, number] =>
      entry[1] !== undefined)
    .sort(([left], [right]) => left.localeCompare(right));
  return entries.length > 0 ? Object.fromEntries(entries) : undefined;
}

export function buildHardwarePerformanceProfile(
  hardware: HardwareSnapshot,
  stages: readonly CalibrationStageMeasurement[],
): HardwarePerformanceProfileV1 {
  const cpuModel = hardware.cpuModel.trim() || "unknown";
  const logicalCores = finitePositive(hardware.logicalCores);
  const totalRamBytes = finitePositive(hardware.totalRamBytes);
  if (!logicalCores || !totalRamBytes) {
    throw new Error("硬件档案缺少有效的逻辑核心数或内存大小");
  }
  const cacheStates = [
    ...new Set(stages.map((stage) => stage.cacheState)),
  ].sort();
  return {
    schemaVersion: HARDWARE_PROFILE_SCHEMA,
    cpuModel,
    logicalCores: Math.round(logicalCores),
    totalRamBytes: Math.round(totalRamBytes),
    gpuModel: hardware.gpuModel?.trim() || undefined,
    vramBytes: finitePositive(hardware.vramBytes) === undefined
      ? undefined
      : Math.round(Number(hardware.vramBytes)),
    compiledHardwareDecode: sortedUnique(
      hardware.compiledHardwareDecode || [],
    ),
    compiledHardwareEncode: sortedUnique(
      hardware.compiledHardwareEncode || [],
    ),
    verifiedHardwareDecode: sortedUnique(hardware.verifiedHardwareDecode),
    verifiedHardwareEncode: sortedUnique(hardware.verifiedHardwareEncode),
    diskReadMBps: medianStageMetric(stages, "disk_read", "throughputMBps"),
    diskWriteMBps: medianStageMetric(stages, "disk_write", "throughputMBps"),
    decodeMPixelsPerSec: groupedStageMetrics(stages, [
      "ffmpeg_decode_software",
      "ffmpeg_decode_hardware",
    ]),
    encodeMPixelsPerSec: groupedStageMetrics(stages, [
      "ffmpeg_encode_proxy",
    ]),
    calibrationCacheStates: cacheStates,
  };
}

function completedStageRepetitionCount(
  stages: readonly CalibrationStageMeasurement[],
  stageName: CalibrationStageName,
): number {
  const counts = new Map<string, number>();
  for (const stage of stages) {
    if (
      stage.stage !== stageName
      || stage.status !== "completed"
      || !finitePositive(stage.wallTimeMs)
    ) {
      continue;
    }
    if (
      ["disk_read", "disk_write"].includes(stageName)
      && !finitePositive(stage.bytesProcessed)
    ) {
      continue;
    }
    if (
      [
        "ffmpeg_decode_software",
        "ffmpeg_decode_hardware",
        "ffmpeg_encode_proxy",
      ].includes(stageName)
      && (
        !finitePositive(stage.mediaDurationSec)
        || !finitePositive(stage.megaPixelsProcessed)
      )
    ) {
      continue;
    }
    const metricKey = stage.metricKey?.trim() || "__default__";
    counts.set(metricKey, (counts.get(metricKey) || 0) + 1);
  }
  return Math.max(0, ...counts.values());
}

/**
 * Evaluates whether a structurally valid report is strong enough to freeze as
 * a formal performance baseline. This is intentionally separate from schema
 * validation: incomplete smoke reports remain inspectable, but cannot be
 * mistaken for controlled baseline evidence.
 */
export function evaluateHardwareCalibrationBaseline(
  report: HardwareCalibrationReportV1,
  options: HardwareCalibrationBaselineOptions = {},
): HardwareCalibrationBaselineEvaluation {
  const minimumRepetitions = Math.max(
    1,
    Math.round(finitePositive(options.minimumRepetitions) || 3),
  );
  const requiredStages = [
    ...new Set(
      options.requiredStages || DEFAULT_HARDWARE_BASELINE_REQUIRED_STAGES,
    ),
  ];
  const requireLocalLlmMetrics = options.requireLocalLlmMetrics !== false;
  const reasons: string[] = [];
  const completedRepetitions:
    Partial<Record<CalibrationStageName, number>> = {};

  if (report.dryRun) {
    reasons.push("dry-run 报告没有实际测量，不能作为正式基线");
  }
  if (report.cacheState === "unknown") {
    reasons.push("cacheState 未受控");
  } else if (report.cacheState === "cold") {
    if (report.cacheControl !== "os_cache_drop_verified") {
      reasons.push("cold 基线必须验证每次测量前已清理操作系统页缓存");
    }
  } else if (report.cacheControl !== "prewarmed_verified") {
    reasons.push("hot 基线必须验证预热过程");
  }
  if (report.cacheControl === "declared_only") {
    reasons.push("cacheControl 仅为操作者声明");
  }
  if (!report.mediaWorkload) {
    reasons.push("缺少 mediaWorkload");
  } else if (report.mediaWorkload.storageClass === "unknown") {
    reasons.push("mediaWorkload.storageClass 未知");
  }

  for (const stageName of requiredStages) {
    const completed = completedStageRepetitionCount(
      report.stages,
      stageName,
    );
    completedRepetitions[stageName] = completed;
    if (completed < minimumRepetitions) {
      reasons.push(
        `${stageName} 同一指标仅完成 ${completed} 次，至少需要 ${minimumRepetitions} 次`,
      );
    }
  }

  if (
    requireLocalLlmMetrics
    && (
      !finitePositive(report.hardwareProfile.llmPrefillTokensPerSec)
      || !finitePositive(report.hardwareProfile.llmDecodeTokensPerSec)
    )
  ) {
    reasons.push("缺少本地模型 prefill/decode 重复测量");
  }

  return {
    eligible: reasons.length === 0,
    reasons,
    minimumRepetitions,
    requiredStages,
    completedRepetitions,
  };
}

export function buildHardwareCalibrationReport(input: {
  generatedAt: string;
  dryRun: boolean;
  cacheState: CalibrationCacheState;
  cacheControl?: CalibrationCacheControl;
  calibrationWindowSec?: number;
  sample?: HardwareCalibrationReportV1["sample"];
  environment: CalibrationEnvironment;
  mediaWorkload?: MediaWorkloadFingerprintV1;
  hardware: HardwareSnapshot;
  stages: CalibrationStageMeasurementInput[];
  warnings?: string[];
}): HardwareCalibrationReportV1 {
  const generatedAtMs = Date.parse(input.generatedAt);
  if (!Number.isFinite(generatedAtMs)) {
    throw new Error("generatedAt 必须是有效的 ISO 日期");
  }
  const stages = input.stages.map(normalizeCalibrationStageMeasurement);
  if (stages.some((stage) => stage.cacheState !== input.cacheState)) {
    throw new Error("单份校准报告不能混合不同 cacheState 的阶段结果");
  }
  const report: HardwareCalibrationReportV1 = {
    schemaVersion: HARDWARE_CALIBRATION_REPORT_SCHEMA,
    generatedAt: new Date(generatedAtMs).toISOString(),
    dryRun: input.dryRun,
    cacheState: input.cacheState,
    cacheControl: input.cacheControl || "declared_only",
    calibrationWindowSec: finitePositive(input.calibrationWindowSec),
    sample: input.sample || {},
    environment: {
      ...input.environment,
      dependencies: Object.fromEntries(
        Object.entries(input.environment.dependencies)
          .sort(([left], [right]) => left.localeCompare(right)),
      ),
    },
    mediaWorkload: input.mediaWorkload,
    hardwareProfile: buildHardwarePerformanceProfile(
      input.hardware,
      stages,
    ),
    stages,
    warnings: [...new Set(input.warnings || [])],
  };
  report.baselineEligibility = evaluateHardwareCalibrationBaseline(report);
  return report;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

export function validateHardwareCalibrationReport(
  value: unknown,
  options: HardwareCalibrationValidationOptions = {},
): HardwareCalibrationValidation {
  const errors: string[] = [];
  const warnings: string[] = [];
  if (!isRecord(value)) {
    return {
      valid: false,
      errors: ["报告必须是 JSON 对象"],
      warnings,
    };
  }
  if (value.schemaVersion !== HARDWARE_CALIBRATION_REPORT_SCHEMA) {
    errors.push(`schemaVersion 必须为 ${HARDWARE_CALIBRATION_REPORT_SCHEMA}`);
  }
  if (typeof value.generatedAt !== "string" || !Number.isFinite(
    Date.parse(value.generatedAt),
  )) {
    errors.push("generatedAt 必须是有效日期");
  }
  if (typeof value.dryRun !== "boolean") {
    errors.push("dryRun 必须为布尔值");
  }
  if (!["cold", "hot", "unknown"].includes(String(value.cacheState))) {
    errors.push("cacheState 必须为 cold、hot 或 unknown");
  } else if (value.cacheState === "unknown") {
    warnings.push("cacheState 未声明，不能进入正式冷/热性能基线");
  }
  if (
    ![
      "declared_only",
      "os_cache_drop_verified",
      "prewarmed_verified",
    ].includes(
      String(value.cacheControl),
    )
  ) {
    errors.push("cacheControl 非法");
  }
  if (!isRecord(value.environment)) {
    errors.push("缺少 environment");
  } else {
    for (const field of ["platform", "arch", "osRelease", "nodeVersion"]) {
      if (
        typeof value.environment[field] !== "string"
        || !String(value.environment[field]).trim()
      ) {
        errors.push(`environment.${field} 必须为非空字符串`);
      }
    }
    if (!isRecord(value.environment.dependencies)) {
      errors.push("environment.dependencies 必须为对象");
    }
  }
  if (!isRecord(value.hardwareProfile)) {
    errors.push("缺少 hardwareProfile");
  } else {
    if (value.hardwareProfile.schemaVersion !== HARDWARE_PROFILE_SCHEMA) {
      errors.push(
        `hardwareProfile.schemaVersion 必须为 ${HARDWARE_PROFILE_SCHEMA}`,
      );
    }
    if (!finitePositive(value.hardwareProfile.logicalCores)) {
      errors.push("hardwareProfile.logicalCores 必须为正数");
    }
    if (!finitePositive(value.hardwareProfile.totalRamBytes)) {
      errors.push("hardwareProfile.totalRamBytes 必须为正数");
    }
    for (const field of [
      "compiledHardwareDecode",
      "compiledHardwareEncode",
      "verifiedHardwareDecode",
      "verifiedHardwareEncode",
    ]) {
      const capabilities = value.hardwareProfile[field];
      if (
        capabilities !== undefined
        && (
          !Array.isArray(capabilities)
          || capabilities.some((entry) =>
            typeof entry !== "string" || !entry.trim()
          )
        )
      ) {
        errors.push(`hardwareProfile.${field} 必须为非空字符串数组`);
      }
    }
    if (
      !finitePositive(value.hardwareProfile.llmPrefillTokensPerSec)
      || !finitePositive(value.hardwareProfile.llmDecodeTokensPerSec)
    ) {
      warnings.push("未包含本地模型 prefill/decode 性能，不能冻结完整硬件档案");
    }
  }
  if (value.mediaWorkload !== undefined) {
    if (!isRecord(value.mediaWorkload)) {
      errors.push("mediaWorkload 必须是对象");
    } else {
      if (value.mediaWorkload.schemaVersion !== MEDIA_WORKLOAD_SCHEMA) {
        errors.push(
          `mediaWorkload.schemaVersion 必须为 ${MEDIA_WORKLOAD_SCHEMA}`,
        );
      }
      for (const field of [
        "sourceCount",
        "totalDurationSec",
        "totalBytes",
        "averageBitrateMbps",
        "width",
        "height",
        "fps",
      ]) {
        if (!finitePositive(value.mediaWorkload[field])) {
          errors.push(`mediaWorkload.${field} 必须为正数`);
        }
      }
    }
  } else if (value.dryRun !== true) {
    warnings.push("未生成 mediaWorkload，结果不能用于媒体性能比较");
  }
  if (!Array.isArray(value.stages)) {
    errors.push("stages 必须是数组");
  } else {
    const stageNames: CalibrationStageName[] = [
      "ffprobe",
      "disk_read",
      "disk_write",
      "ffmpeg_decode_software",
      "ffmpeg_decode_hardware",
      "ffmpeg_encode_proxy",
    ];
    for (const [index, stage] of value.stages.entries()) {
      if (!isRecord(stage)) {
        errors.push(`stages[${index}] 必须是对象`);
        continue;
      }
      if (!stageNames.includes(stage.stage as CalibrationStageName)) {
        errors.push(`stages[${index}].stage 非法`);
      }
      if (
        !["planned", "completed", "skipped", "failed"].includes(
          String(stage.status),
        )
      ) {
        errors.push(`stages[${index}].status 非法`);
      }
      if (
        stage.status === "completed"
        && !finitePositive(stage.wallTimeMs)
      ) {
        errors.push(`stages[${index}] 完成但缺少 wallTimeMs`);
      }
      if (stage.cacheState !== value.cacheState) {
        errors.push(`stages[${index}].cacheState 与报告不一致`);
      }
      if (
        stage.status === "completed"
        && ["disk_read", "disk_write"].includes(String(stage.stage))
        && !finitePositive(stage.bytesProcessed)
      ) {
        errors.push(`stages[${index}] 缺少 bytesProcessed`);
      }
      if (
        stage.status === "completed"
        && [
          "ffmpeg_decode_software",
          "ffmpeg_decode_hardware",
          "ffmpeg_encode_proxy",
        ].includes(String(stage.stage))
        && (
          !finitePositive(stage.mediaDurationSec)
          || !finitePositive(stage.megaPixelsProcessed)
        )
      ) {
        errors.push(`stages[${index}] 缺少媒体时长或像素工作量`);
      }
    }
  }
  if (
    value.reportDigestSha256 !== undefined
    && (
      typeof value.reportDigestSha256 !== "string"
      || !/^[a-f0-9]{64}$/i.test(value.reportDigestSha256)
    )
  ) {
    errors.push("reportDigestSha256 必须为 64 位十六进制 SHA-256");
  } else if (
    typeof value.reportDigestSha256 === "string"
    && value.reportDigestSha256.toLocaleLowerCase()
      !== digestHardwareCalibrationReport(value)
  ) {
    errors.push("reportDigestSha256 与报告内容不一致");
  }
  if (errors.length === 0) {
    const report = value as unknown as HardwareCalibrationReportV1;
    const storedBaseline = evaluateHardwareCalibrationBaseline(report);
    if (value.baselineEligibility !== undefined) {
      if (
        !isRecord(value.baselineEligibility)
        || JSON.stringify(canonicalValue(value.baselineEligibility))
          !== JSON.stringify(canonicalValue(storedBaseline))
      ) {
        errors.push("baselineEligibility 与报告测量内容不一致");
      }
    }
    const requiredBaseline = options.baseline
      ? evaluateHardwareCalibrationBaseline(report, options.baseline)
      : storedBaseline;
    if (options.requireBaselineEligible && !requiredBaseline.eligible) {
      errors.push(
        ...requiredBaseline.reasons.map(
          (reason) => `正式基线不合格：${reason}`,
        ),
      );
    }
  }
  return {
    valid: errors.length === 0,
    errors,
    warnings,
  };
}

function canonicalValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalValue);
  if (!isRecord(value)) return value;
  return Object.fromEntries(
    Object.keys(value)
      .filter((key) => value[key] !== undefined)
      .sort()
      .map((key) => [key, canonicalValue(value[key])]),
  );
}

export function canonicalHardwareCalibrationJson(value: unknown): string {
  if (
    isRecord(value)
    && value.schemaVersion === HARDWARE_CALIBRATION_REPORT_SCHEMA
  ) {
    const { reportDigestSha256: _digest, ...digestPayload } = value;
    return JSON.stringify(canonicalValue(digestPayload));
  }
  return JSON.stringify(canonicalValue(value));
}

export function digestHardwareCalibrationReport(value: unknown): string {
  return createHash("sha256")
    .update(canonicalHardwareCalibrationJson(value), "utf8")
    .digest("hex");
}
