export type VlogDatasetCandidateOrientation =
  | "landscape"
  | "portrait"
  | "square";

export type VlogDatasetDecodeComplexityTier = "D1" | "D2" | "D3" | "DX";
export type VlogDatasetIoComplexityTier = "I1" | "I2" | "I3" | "IX";

export type VlogDatasetCandidateProbe = {
  absolutePath: string;
  rootPath: string;
  relativePath: string;
  status: "ready" | "probe_failed";
  durationSec?: number;
  sizeBytes?: number;
  averageBitrateMbps?: number;
  width?: number;
  height?: number;
  fps?: number;
  codec?: string;
  bitDepth?: number;
  orientation?: VlogDatasetCandidateOrientation;
  hasAudio?: boolean;
  audioChannels?: number;
  error?: string;
};

export type VlogDatasetInventoryNameFilters = {
  includeName?: readonly string[];
  excludeName?: readonly string[];
  excludeDir?: readonly string[];
};

export type VlogDatasetTraversalFailure = {
  operation: "lstat" | "readdir" | "stat" | "realpath";
  path: string;
  error: string;
};

export type VlogDatasetInventoryGap = {
  code:
    | "MATERIAL_COUNT_LOW"
    | "MATERIAL_COUNT_HIGH"
    | "TOTAL_DURATION_LOW"
    | "TOTAL_DURATION_HIGH"
    | "ORIENTATION_MIX_MISSING";
  message: string;
};

export type VlogDatasetInventorySummary = {
  discoveredFileCount: number;
  duplicateFileCount: number;
  traversalFailureCount: number;
  readyFileCount: number;
  failedProbeCount: number;
  totalDurationSec: number;
  totalBytes: number;
  averageBitrateMbps: number;
  /**
   * Maximum of the observed per-file average bitrates. This is not an
   * instantaneous or GOP-level peak bitrate.
   */
  maxObservedAverageBitrateMbps?: number;
  maxWidth?: number;
  maxHeight?: number;
  maxFps?: number;
  codecCounts: Record<string, number>;
  decodeComplexityTier?: VlogDatasetDecodeComplexityTier;
  ioComplexityTier?: VlogDatasetIoComplexityTier;
  landscapeCount: number;
  portraitCount: number;
  squareCount: number;
  withAudioCount: number;
  withoutAudioCount: number;
  mechanicalGaps: VlogDatasetInventoryGap[];
  semanticGroundTruth: "not_inferred";
};

function rounded(value: number): number {
  return Math.round(value * 1_000) / 1_000;
}

/**
 * Build a lossless identity from bigint Stats. Callers must request
 * `statSync(path, { bigint: true })`; converting an inode to number first can
 * collapse distinct files above Number.MAX_SAFE_INTEGER.
 */
export function vlogDatasetFileIdentity(metadata: {
  dev: bigint;
  ino: bigint;
}): string {
  return `${metadata.dev.toString(10)}:${metadata.ino.toString(10)}`;
}

function finitePositive(value: unknown): number | undefined {
  const numeric = Number(value);
  return Number.isFinite(numeric) && numeric > 0 ? numeric : undefined;
}

function escapeRegexCharacter(value: string): string {
  return /[\\^$.*+?()[\]{}|]/.test(value) ? `\\${value}` : value;
}

function globCharacterClass(pattern: string, start: number): {
  expression: string;
  end: number;
} | undefined {
  const closingIndex = pattern.indexOf("]", start + 1);
  if (closingIndex < 0) return undefined;
  let body = pattern.slice(start + 1, closingIndex);
  if (!body) return undefined;
  let negated = false;
  if (body.startsWith("!") || body.startsWith("^")) {
    negated = true;
    body = body.slice(1);
  }
  if (!body) return undefined;
  const escapedBody = body
    .replaceAll("\\", "\\\\")
    .replaceAll("]", "\\]");
  return {
    expression: `[${negated ? "^" : ""}${escapedBody}]`,
    end: closingIndex,
  };
}

/**
 * Match a single file or directory basename against a shell-style glob.
 * Matching is intentionally case-insensitive so the same inventory command
 * behaves consistently for Windows media copied onto a case-sensitive volume.
 */
export function matchesVlogDatasetBasenameGlob(
  basename: string,
  pattern: string,
): boolean {
  let expression = "^";
  for (let index = 0; index < pattern.length; index += 1) {
    const character = pattern[index];
    if (character === "*") {
      expression += ".*";
    } else if (character === "?") {
      expression += ".";
    } else if (character === "[") {
      const characterClass = globCharacterClass(pattern, index);
      if (characterClass) {
        expression += characterClass.expression;
        index = characterClass.end;
      } else {
        expression += "\\[";
      }
    } else {
      expression += escapeRegexCharacter(character);
    }
  }
  expression += "$";
  return new RegExp(expression, "iu").test(basename);
}

function matchesAnyGlob(
  basename: string,
  patterns: readonly string[] | undefined,
): boolean {
  return Boolean(
    patterns?.some((pattern) =>
      matchesVlogDatasetBasenameGlob(basename, pattern)),
  );
}

export function shouldIncludeVlogDatasetFileBasename(
  basename: string,
  filters: VlogDatasetInventoryNameFilters,
): boolean {
  const includes = filters.includeName || [];
  if (includes.length > 0 && !matchesAnyGlob(basename, includes)) return false;
  return !matchesAnyGlob(basename, filters.excludeName);
}

export function shouldExcludeVlogDatasetDirectoryBasename(
  basename: string,
  filters: VlogDatasetInventoryNameFilters,
): boolean {
  return matchesAnyGlob(basename, filters.excludeDir);
}

function normalizedCodec(codec: string | undefined): string | undefined {
  const normalized = codec?.trim().toLocaleLowerCase();
  return normalized || undefined;
}

function sourceDecodeComplexity(
  candidate: VlogDatasetCandidateProbe,
): VlogDatasetDecodeComplexityTier | undefined {
  const width = finitePositive(candidate.width);
  const height = finitePositive(candidate.height);
  const fps = finitePositive(candidate.fps);
  const bitDepth = finitePositive(candidate.bitDepth);
  const codec = normalizedCodec(candidate.codec);
  if (!width || !height || !fps || !bitDepth || !codec) return undefined;

  const longEdge = Math.max(width, height);
  const shortEdge = Math.min(width, height);
  const pixels = width * height;
  const bitrate = finitePositive(candidate.averageBitrateMbps);
  const isAvc = ["h264", "avc", "avc1"].includes(codec);
  const isHevc = ["hevc", "h265", "hev1", "hvc1"].includes(codec);
  const isAv1 = ["av1", "av01"].includes(codec);
  const isRaw = Boolean(
    codec.includes("raw")
    || ["r3d", "braw", "arri", "cineform"].some((name) => codec.includes(name))
  );

  if (
    longEdge >= 7_680
    || pixels >= 7_680 * 4_320
    || bitDepth > 10
    || fps > 120
    || isRaw
    || (isAv1 && bitrate !== undefined && bitrate > 80)
    || (!isAvc && !isHevc && !isAv1)
  ) {
    return "DX";
  }

  const atMost1080p = longEdge <= 1_920 && shortEdge <= 1_080;
  const atMost4k = longEdge <= 3_840 && shortEdge <= 2_160;
  if ((isAvc || isHevc) && bitDepth <= 8 && atMost1080p && fps <= 30) {
    return "D1";
  }
  if (
    (isAvc || isHevc)
    && bitDepth <= 8
    && ((atMost1080p && fps <= 60) || (atMost4k && fps <= 30))
  ) {
    return "D2";
  }
  return "D3";
}

export function classifyVlogDatasetDecodeComplexity(
  candidates: readonly VlogDatasetCandidateProbe[],
): VlogDatasetDecodeComplexityTier | undefined {
  const rank: Record<VlogDatasetDecodeComplexityTier, number> = {
    D1: 1,
    D2: 2,
    D3: 3,
    DX: 4,
  };
  const ready = candidates.filter((candidate) => candidate.status === "ready");
  if (ready.length === 0) return undefined;
  const tiers = ready.map(sourceDecodeComplexity);
  if (tiers.some((tier) => tier === undefined)) return undefined;
  return (tiers as VlogDatasetDecodeComplexityTier[]).reduce<
    VlogDatasetDecodeComplexityTier | undefined
  >(
    (mostComplex, tier) =>
      !mostComplex || rank[tier] > rank[mostComplex] ? tier : mostComplex,
    undefined,
  );
}

const GIBIBYTE = 1_024 ** 3;

export function classifyVlogDatasetIoComplexity(input: {
  totalBytes: number;
  maxObservedAverageBitrateMbps?: number;
  storageClass?: "local_ssd" | "local_hdd" | "external" | "network" | "unknown";
}): VlogDatasetIoComplexityTier {
  if (input.storageClass === "network") return "IX";
  const totalBytes = Math.max(0, Number(input.totalBytes) || 0);
  const maxObservedAverageBitrate = Math.max(
    0,
    Number(input.maxObservedAverageBitrateMbps) || 0,
  );
  const byteTier = totalBytes > 60 * GIBIBYTE
    ? 4
    : totalBytes > 20 * GIBIBYTE
      ? 3
      : totalBytes > 4 * GIBIBYTE
        ? 2
        : 1;
  const bitrateTier = maxObservedAverageBitrate > 200
    ? 4
    : maxObservedAverageBitrate > 80
      ? 3
      : maxObservedAverageBitrate > 20
        ? 2
        : 1;
  return (["I1", "I2", "I3", "IX"] as const)[
    Math.max(byteTier, bitrateTier) - 1
  ];
}

function candidateAverageBitrateMbps(
  candidate: VlogDatasetCandidateProbe,
): number | undefined {
  const reported = finitePositive(candidate.averageBitrateMbps);
  if (reported) return reported;
  const sizeBytes = finitePositive(candidate.sizeBytes);
  const durationSec = finitePositive(candidate.durationSec);
  return sizeBytes && durationSec
    ? (sizeBytes * 8) / durationSec / 1_000_000
    : undefined;
}

export function summarizeVlogDatasetCandidates(
  candidates: VlogDatasetCandidateProbe[],
  duplicateFileCount = 0,
  traversalFailureCount = 0,
): VlogDatasetInventorySummary {
  const ready = candidates.filter((candidate) => candidate.status === "ready");
  const totalDurationSec = ready.reduce(
    (sum, candidate) => sum + Number(candidate.durationSec || 0),
    0,
  );
  const totalBytes = ready.reduce(
    (sum, candidate) => sum + Number(candidate.sizeBytes || 0),
    0,
  );
  const bitrateSamples = ready.flatMap((candidate) => {
    const bitrate = candidateAverageBitrateMbps(candidate);
    const durationSec = finitePositive(candidate.durationSec);
    return bitrate && durationSec ? [{ bitrate, durationSec }] : [];
  });
  const bitrateDurationSec = bitrateSamples.reduce(
    (sum, sample) => sum + sample.durationSec,
    0,
  );
  const averageBitrateMbps = bitrateDurationSec > 0
    ? bitrateSamples.reduce(
      (sum, sample) => sum + sample.bitrate * sample.durationSec,
      0,
    ) / bitrateDurationSec
    : 0;
  const maxObservedAverageBitrateMbps = ready
    .map(candidateAverageBitrateMbps)
    .filter((value): value is number => value !== undefined)
    .reduce<number | undefined>(
      (peak, value) => peak === undefined ? value : Math.max(peak, value),
      undefined,
    );
  const maxResolutionSource = ready
    .filter((candidate) =>
      finitePositive(candidate.width) && finitePositive(candidate.height))
    .reduce<VlogDatasetCandidateProbe | undefined>((largest, candidate) => {
      if (!largest) return candidate;
      const candidatePixels = Number(candidate.width) * Number(candidate.height);
      const largestPixels = Number(largest.width) * Number(largest.height);
      if (candidatePixels !== largestPixels) {
        return candidatePixels > largestPixels ? candidate : largest;
      }
      const candidateEdge = Math.max(
        Number(candidate.width),
        Number(candidate.height),
      );
      const largestEdge = Math.max(Number(largest.width), Number(largest.height));
      return candidateEdge > largestEdge ? candidate : largest;
    }, undefined);
  const maxFps = ready
    .map((candidate) => finitePositive(candidate.fps))
    .filter((value): value is number => value !== undefined)
    .reduce<number | undefined>(
      (maximum, value) =>
        maximum === undefined ? value : Math.max(maximum, value),
      undefined,
    );
  const codecCountMap = new Map<string, number>();
  for (const candidate of ready) {
    const codec = normalizedCodec(candidate.codec) || "unknown";
    codecCountMap.set(codec, (codecCountMap.get(codec) || 0) + 1);
  }
  const codecCounts = Object.fromEntries(
    [...codecCountMap.entries()].sort(([left], [right]) =>
      left < right ? -1 : left > right ? 1 : 0),
  );
  const landscapeCount = ready.filter(
    (candidate) => candidate.orientation === "landscape",
  ).length;
  const portraitCount = ready.filter(
    (candidate) => candidate.orientation === "portrait",
  ).length;
  const squareCount = ready.filter(
    (candidate) => candidate.orientation === "square",
  ).length;
  const mechanicalGaps: VlogDatasetInventoryGap[] = [];

  if (ready.length < 10) {
    mechanicalGaps.push({
      code: "MATERIAL_COUNT_LOW",
      message: `可用候选少于 10 条，当前为 ${ready.length} 条。`,
    });
  } else if (ready.length > 20) {
    mechanicalGaps.push({
      code: "MATERIAL_COUNT_HIGH",
      message: `候选多于 20 条，需要人工选出固定子集，当前为 ${ready.length} 条。`,
    });
  }
  if (totalDurationSec < 600) {
    mechanicalGaps.push({
      code: "TOTAL_DURATION_LOW",
      message: `候选总时长不足 10 分钟，当前为 ${(totalDurationSec / 60).toFixed(1)} 分钟。`,
    });
  } else if (totalDurationSec > 1_800) {
    mechanicalGaps.push({
      code: "TOTAL_DURATION_HIGH",
      message: `候选总时长超过 30 分钟，需要人工选出固定子集，当前为 ${(totalDurationSec / 60).toFixed(1)} 分钟。`,
    });
  }
  if (landscapeCount === 0 || portraitCount === 0) {
    mechanicalGaps.push({
      code: "ORIENTATION_MIX_MISSING",
      message: "候选必须同时包含横屏和竖屏素材。",
    });
  }

  return {
    discoveredFileCount: candidates.length + duplicateFileCount,
    duplicateFileCount,
    traversalFailureCount,
    readyFileCount: ready.length,
    failedProbeCount: candidates.length - ready.length,
    totalDurationSec: rounded(totalDurationSec),
    totalBytes: Math.round(totalBytes),
    averageBitrateMbps: rounded(averageBitrateMbps),
    maxObservedAverageBitrateMbps:
      maxObservedAverageBitrateMbps === undefined
        ? undefined
        : rounded(maxObservedAverageBitrateMbps),
    maxWidth: finitePositive(maxResolutionSource?.width),
    maxHeight: finitePositive(maxResolutionSource?.height),
    maxFps: maxFps === undefined ? undefined : rounded(maxFps),
    codecCounts,
    decodeComplexityTier: classifyVlogDatasetDecodeComplexity(ready),
    ioComplexityTier: ready.length > 0
      ? classifyVlogDatasetIoComplexity({
        totalBytes,
        maxObservedAverageBitrateMbps,
      })
      : undefined,
    landscapeCount,
    portraitCount,
    squareCount,
    withAudioCount: ready.filter((candidate) => candidate.hasAudio === true).length,
    withoutAudioCount: ready.filter((candidate) => candidate.hasAudio === false).length,
    mechanicalGaps,
    semanticGroundTruth: "not_inferred",
  };
}
