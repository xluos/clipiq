import { createHash } from "node:crypto";
import path from "node:path";

export const ANALYSIS_PROXY_VERSION = 2;

export type AnalysisVideoEncoder =
  | "libx264"
  | "h264_nvenc"
  | "h264_qsv"
  | "h264_videotoolbox";

export type AnalysisSourceInfo = {
  width: number;
  height: number;
  durationSec: number;
  videoCodec?: string;
  pixelFormat?: string;
  bitsPerRawSample?: number;
};

export type AnalysisSourceFingerprint = {
  size: number;
  mtimeMs: number;
};

export type AnalysisProxySpec = {
  longEdge: number;
  fps: number;
  crf: number;
  preset: "veryfast";
  pixelFormat: "yuv420p";
  videoCodec: "libx264";
};

export type AnalysisProxyDescriptor = {
  version: number;
  required: boolean;
  reasons: string[];
  source: AnalysisSourceInfo;
  cacheKey: string;
  sourcePath: string;
  sourceFingerprint: AnalysisSourceFingerprint;
  outputPath: string;
  manifestPath: string;
  spec: AnalysisProxySpec;
};

export type AnalysisProxyManifest = {
  version: number;
  cacheKey: string;
  sourcePath: string;
  sourceFingerprint: AnalysisSourceFingerprint;
  outputPath: string;
  spec: AnalysisProxySpec;
  encoder?: AnalysisVideoEncoder;
  createdAt: string;
};

export const DEFAULT_ANALYSIS_PROXY_SPEC: AnalysisProxySpec = Object.freeze({
  longEdge: 960,
  fps: 12,
  crf: 28,
  preset: "veryfast",
  pixelFormat: "yuv420p",
  videoCodec: "libx264",
});

function detectedBitDepth(source: AnalysisSourceInfo): number {
  const explicit = Number(source.bitsPerRawSample);
  if (Number.isFinite(explicit) && explicit > 0) return explicit;
  const pixelFormat = String(source.pixelFormat || "").toLowerCase();
  const match = pixelFormat.match(/(?:p|le|be)(10|12|16)(?:le|be)?$/)
    || pixelFormat.match(/(10|12|16)/);
  return match ? Number(match[1]) : 8;
}
export function analysisProxyReasons(source: AnalysisSourceInfo): string[] {
  const reasons: string[] = [];
  if (Math.max(source.width, source.height) > 1920) reasons.push("high_resolution");
  if (detectedBitDepth(source) > 8) reasons.push("high_bit_depth");
  return reasons;
}

export function createAnalysisProxyDescriptor(input: {
  sourcePath: string;
  source: AnalysisSourceInfo;
  fingerprint: AnalysisSourceFingerprint;
  cacheRoot: string;
  spec?: AnalysisProxySpec;
}): AnalysisProxyDescriptor {
  const spec = input.spec || DEFAULT_ANALYSIS_PROXY_SPEC;
  const reasons = analysisProxyReasons(input.source);
  const cacheKey = createHash("sha256")
    .update(JSON.stringify({
      version: ANALYSIS_PROXY_VERSION,
      sourcePath: path.resolve(input.sourcePath),
      sourceFingerprint: input.fingerprint,
      source: {
        width: input.source.width,
        height: input.source.height,
        durationSec: input.source.durationSec,
        videoCodec: input.source.videoCodec || "",
        pixelFormat: input.source.pixelFormat || "",
        bitsPerRawSample: input.source.bitsPerRawSample || 0,
      },
      spec,
    }))
    .digest("hex");
  return {
    version: ANALYSIS_PROXY_VERSION,
    required: reasons.length > 0,
    reasons,
    source: input.source,
    cacheKey,
    sourcePath: path.resolve(input.sourcePath),
    sourceFingerprint: input.fingerprint,
    outputPath: path.join(input.cacheRoot, `analysis-${cacheKey.slice(0, 20)}.mp4`),
    manifestPath: path.join(input.cacheRoot, "manifest.json"),
    spec,
  };
}

export function buildAnalysisProxyArgs(
  descriptor: AnalysisProxyDescriptor,
  outputPath: string,
  encoder: AnalysisVideoEncoder = descriptor.spec.videoCodec,
): string[] {
  const { spec } = descriptor;
  const fit = `min(1\\,${spec.longEdge}/max(iw\\,ih))`;
  const keyframeInterval = Math.max(1, Math.round(spec.fps * 2));
  const useCudaPipeline = encoder === "h264_nvenc";
  const sourceLongEdge = Math.max(descriptor.source.width, descriptor.source.height);
  const scale = sourceLongEdge > 0
    ? Math.min(1, spec.longEdge / sourceLongEdge)
    : 1;
  const cudaWidth = Math.max(2, Math.floor((descriptor.source.width * scale) / 2) * 2);
  const cudaHeight = Math.max(2, Math.floor((descriptor.source.height * scale) / 2) * 2);
  const encoderArgs = encoder === "h264_nvenc"
    ? ["-c:v", encoder, "-preset", "fast", "-cq", String(spec.crf), "-b:v", "0"]
    : encoder === "h264_qsv"
      ? ["-c:v", encoder, "-global_quality", String(spec.crf)]
      : encoder === "h264_videotoolbox"
        ? ["-c:v", encoder, "-q:v", "65"]
        : [
            "-c:v", spec.videoCodec,
            "-preset", spec.preset,
            "-crf", String(spec.crf),
          ];
  return [
    "-y",
    ...(useCudaPipeline
      ? ["-hwaccel", "cuda", "-hwaccel_output_format", "cuda"]
      : []),
    "-i", descriptor.sourcePath,
    "-map", "0:v:0",
    "-an",
    "-vf", useCudaPipeline
      ? [
          `scale_cuda=${cudaWidth}:${cudaHeight}:format=${spec.pixelFormat}`,
          `fps=${spec.fps}`,
        ].join(",")
      : [
          `scale=trunc(iw*${fit}/2)*2:trunc(ih*${fit}/2)*2`,
          `fps=${spec.fps}`,
          `format=${spec.pixelFormat}`,
        ].join(","),
    ...encoderArgs,
    "-g", String(keyframeInterval),
    "-keyint_min", String(keyframeInterval),
    "-sc_threshold", "0",
    "-map_metadata", "-1",
    "-movflags", "+faststart",
    "-progress", "pipe:2",
    "-nostats",
    outputPath,
  ];
}

export function analysisProxyManifestMatches(
  manifest: AnalysisProxyManifest | null | undefined,
  descriptor: AnalysisProxyDescriptor,
): boolean {
  return Boolean(
    manifest
    && manifest.version === descriptor.version
    && manifest.cacheKey === descriptor.cacheKey
    && path.resolve(manifest.sourcePath) === descriptor.sourcePath
    && path.resolve(manifest.outputPath) === descriptor.outputPath
    && manifest.sourceFingerprint.size === descriptor.sourceFingerprint.size
    && manifest.sourceFingerprint.mtimeMs === descriptor.sourceFingerprint.mtimeMs
    && JSON.stringify(manifest.spec) === JSON.stringify(descriptor.spec),
  );
}
