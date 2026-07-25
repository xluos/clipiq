import { createHash } from "node:crypto";
import path from "node:path";

export const ANALYSIS_PROXY_VERSION = 1;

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
): string[] {
  const { spec } = descriptor;
  const fit = `min(1\\,${spec.longEdge}/max(iw\\,ih))`;
  const keyframeInterval = Math.max(1, Math.round(spec.fps * 2));
  return [
    "-y",
    "-i", descriptor.sourcePath,
    "-map", "0:v:0",
    "-an",
    "-vf", [
      `scale=trunc(iw*${fit}/2)*2:trunc(ih*${fit}/2)*2`,
      `fps=${spec.fps}`,
      `format=${spec.pixelFormat}`,
    ].join(","),
    "-c:v", spec.videoCodec,
    "-preset", spec.preset,
    "-crf", String(spec.crf),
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
