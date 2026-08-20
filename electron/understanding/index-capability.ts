import { execFile } from "node:child_process";
import { promises as fs } from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import type {
  UnderstoodShot,
  UnderstandingLimitation,
  UnderstandingSourceFingerprint,
} from "../../src/types";
import {
  buildCanonicalShotBoundaries,
  validateCanonicalShotTimeline,
} from "./shot-boundaries";
import { createUnderstandingPerformanceBudget, remainingBudgetMs } from "./performance-budget";
import {
  createCapabilityCacheKey,
  createUnderstandingArtifactManifest,
  mergeCapabilityArtifact,
} from "./contracts";

const execFileAsync = promisify(execFile);

export type IndexMediaInspection = {
  durationSec: number;
  width: number;
  height: number;
  rotation: number;
  orientation: "landscape" | "portrait" | "square";
  hasAudio: boolean;
  videoCodec?: string;
  pixelFormat?: string;
  bitsPerRawSample?: number;
  bitRate?: number;
};

export type IndexCapabilityTiming = {
  stage: "media" | "shots" | "keyframes" | "persist";
  durationMs: number;
  fromCache?: boolean;
  detail?: string;
};

export type RunIndexCapabilityInput = {
  videoId: string;
  understandingId: string;
  pipelineVersion: string;
  sourcePath: string;
  artifactDir: string;
  ffprobePath: string;
  ffmpegPath: string;
  analysisInputPath?: string;
  sceneThreshold?: number;
  keyframeWidth?: number;
  keyframeConcurrency?: number;
  toMediaUrl?: (absolutePath: string) => string;
  onProgress?: (event: { capability: "media" | "shots"; progress: number; message: string }) => void;
};

export type IndexCapabilityResult = {
  sourceFingerprint: UnderstandingSourceFingerprint;
  media: IndexMediaInspection;
  shots: UnderstoodShot[];
  limitations: UnderstandingLimitation[];
  manifestPath: string;
  durationMs: number;
  timings: IndexCapabilityTiming[];
};

function rotationOf(videoStream: Record<string, any> | undefined): number {
  const tagRotation = Number(videoStream?.tags?.rotate);
  if (Number.isFinite(tagRotation)) return tagRotation;
  const matrix = videoStream?.side_data_list?.find((item: any) => Number.isFinite(item?.rotation));
  return Number(matrix?.rotation) || 0;
}

async function probeMedia(
  ffprobePath: string,
  sourcePath: string,
  timeoutMs: number,
): Promise<IndexMediaInspection> {
  const { stdout } = await execFileAsync(ffprobePath, [
    "-v", "error",
    "-show_streams",
    "-show_format",
    "-of", "json",
    sourcePath,
  ], { timeout: Math.max(1_000, timeoutMs), maxBuffer: 16 * 1024 * 1024, windowsHide: true });
  const payload = JSON.parse(stdout);
  const videoStream = payload.streams?.find((stream: any) => stream.codec_type === "video");
  if (!videoStream) throw new Error("素材没有视频流");
  const rotation = Math.abs(rotationOf(videoStream)) % 180;
  const rawWidth = Number(videoStream.width) || 0;
  const rawHeight = Number(videoStream.height) || 0;
  const width = rotation === 90 ? rawHeight : rawWidth;
  const height = rotation === 90 ? rawWidth : rawHeight;
  const durationSec = Number(payload.format?.duration) || Number(videoStream.duration) || 0;
  if (!(durationSec > 0)) throw new Error("无法读取视频时长");
  return {
    durationSec,
    width,
    height,
    rotation,
    orientation: width > height ? "landscape" : width < height ? "portrait" : "square",
    hasAudio: Boolean(payload.streams?.some((stream: any) => stream.codec_type === "audio")),
    videoCodec: String(videoStream.codec_name || "").trim() || undefined,
    pixelFormat: String(videoStream.pix_fmt || "").trim() || undefined,
    bitsPerRawSample: Number(videoStream.bits_per_raw_sample)
      || Number(videoStream.bits_per_sample)
      || undefined,
    bitRate: Number(videoStream.bit_rate) || Number(payload.format?.bit_rate) || undefined,
  };
}

async function detectSceneCandidates(
  ffmpegPath: string,
  sourcePath: string,
  threshold: number,
  timeoutMs: number,
): Promise<number[]> {
  const filter = `scale=640:-2:force_original_aspect_ratio=decrease,select='gt(scene,${threshold})',showinfo`;
  let stderr = "";
  try {
    const result = await execFileAsync(ffmpegPath, [
      "-hide_banner", "-nostats",
      "-i", sourcePath,
      "-an", "-sn", "-dn",
      "-vf", filter,
      "-vsync", "vfr",
      "-f", "null", "-",
    ], { timeout: Math.max(1_000, timeoutMs), maxBuffer: 32 * 1024 * 1024, windowsHide: true });
    stderr = result.stderr || "";
  } catch (error: any) {
    stderr = error?.stderr || "";
    if (error?.killed || error?.code === "ETIMEDOUT") throw error;
  }
  return [...stderr.matchAll(/pts_time:([0-9.]+)/g)]
    .map((match) => Number(match[1]))
    .filter((value) => Number.isFinite(value) && value > 0);
}

async function writeJson(filePath: string, value: unknown): Promise<void> {
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  const temporaryPath = `${filePath}.tmp-${process.pid}-${Date.now()}`;
  await fs.writeFile(temporaryPath, JSON.stringify(value, null, 2), "utf8");
  await fs.rename(temporaryPath, filePath);
}

async function mapConcurrent<T, R>(
  values: T[],
  concurrency: number,
  worker: (value: T, index: number) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(values.length);
  let cursor = 0;
  const runners = Array.from({ length: Math.min(concurrency, values.length) }, async () => {
    while (cursor < values.length) {
      const index = cursor;
      cursor += 1;
      results[index] = await worker(values[index], index);
    }
  });
  await Promise.all(runners);
  return results;
}

export async function runIndexCapability(
  input: RunIndexCapabilityInput,
): Promise<IndexCapabilityResult> {
  const startedAt = Date.now();
  const timings: IndexCapabilityTiming[] = [];
  const limitations: UnderstandingLimitation[] = [];
  const sourceStat = await fs.stat(input.sourcePath);
  const sourceFingerprint = { size: sourceStat.size, mtimeMs: sourceStat.mtimeMs };

  input.onProgress?.({ capability: "media", progress: 0.05, message: "正在读取媒体信息" });
  const mediaStartedAt = Date.now();
  const initialBudget = createUnderstandingPerformanceBudget(60, "index");
  const media = await probeMedia(
    input.ffprobePath,
    input.sourcePath,
    initialBudget.capabilityDeadlineMs.media || 10_000,
  );
  timings.push({ stage: "media", durationMs: Date.now() - mediaStartedAt });

  const budget = createUnderstandingPerformanceBudget(media.durationSec, "index");
  input.onProgress?.({ capability: "shots", progress: 0.2, message: "正在检测镜头边界" });
  const shotsStartedAt = Date.now();
  let sceneCandidates: number[] = [];
  try {
    sceneCandidates = await detectSceneCandidates(
      input.ffmpegPath,
      input.analysisInputPath || input.sourcePath,
      input.sceneThreshold ?? 0.3,
      Math.max(1_000, remainingBudgetMs(budget, startedAt) - 5_000),
    );
  } catch (error: any) {
    limitations.push({
      capability: "shots",
      code: "SCENE_DETECTION_DEGRADED",
      message: `镜头检测超时或失败，已使用等距 fallback：${error?.message || String(error)}`,
    });
  }
  const boundaries = buildCanonicalShotBoundaries(
    input.videoId,
    media.durationSec,
    sceneCandidates,
  );
  if (sceneCandidates.length === 0) {
    limitations.push({
      capability: "shots",
      code: "NO_SCENE_CUTS_FALLBACK",
      message: "未检测到可靠转场，镜头时间轴已使用等距分段。",
    });
  }
  const timelineIssues = validateCanonicalShotTimeline(boundaries, media.durationSec);
  if (timelineIssues.length) {
    throw new Error(`镜头时间轴不合法: ${timelineIssues.join(", ")}`);
  }
  timings.push({
    stage: "shots",
    durationMs: Date.now() - shotsStartedAt,
    detail: `${boundaries.length} shots / ${sceneCandidates.length} scene candidates`,
  });

  const keyframesStartedAt = Date.now();
  const keyframeDir = path.join(input.artifactDir, "keyframes");
  await fs.mkdir(keyframeDir, { recursive: true });
  const width = Math.max(160, input.keyframeWidth ?? 480);
  const keyframePaths = await mapConcurrent(
    boundaries,
    Math.max(1, Math.min(8, input.keyframeConcurrency ?? 4)),
    async (boundary, index) => {
      if (remainingBudgetMs(budget, startedAt) < 1_000) return null;
      const timeSec = Math.round((boundary.startSec + boundary.endSec) * 500) / 1000;
      const outputPath = path.join(keyframeDir, `shot-${String(index + 1).padStart(4, "0")}.jpg`);
      try {
        await execFileAsync(input.ffmpegPath, [
          "-hide_banner", "-loglevel", "error",
          "-ss", timeSec.toFixed(3),
          "-i", input.analysisInputPath || input.sourcePath,
          "-frames:v", "1",
          "-vf", `scale=${width}:-2:force_original_aspect_ratio=decrease`,
          "-q:v", "4",
          "-y", outputPath,
        ], {
          timeout: Math.max(1_000, Math.min(15_000, remainingBudgetMs(budget, startedAt))),
          maxBuffer: 2 * 1024 * 1024,
          windowsHide: true,
        });
        return { outputPath, timeSec };
      } catch {
        return null;
      }
    },
  );

  const shots: UnderstoodShot[] = boundaries.map((boundary, index) => {
    const keyframe = keyframePaths[index];
    const evidenceId = keyframe ? `${input.understandingId}:shot:${index}:keyframe:0` : undefined;
    return {
      ...boundary,
      videoId: input.videoId,
      understandingId: input.understandingId,
      keyframes: keyframe ? [{
        timeSec: keyframe.timeSec,
        thumbnailUrl: input.toMediaUrl?.(keyframe.outputPath) || keyframe.outputPath,
        role: "middle",
      }] : [],
      transcriptSegments: [],
      personIds: [],
      evidence: evidenceId ? [{
        id: evidenceId,
        source: "ffmpeg_scene",
        artifactRef: keyframe.outputPath,
        startSec: boundary.startSec,
        endSec: boundary.endSec,
      }] : [],
    };
  });
  const missingKeyframes = shots.filter((shot) => shot.keyframes.length === 0).length;
  if (missingKeyframes) {
    limitations.push({
      capability: "shots",
      code: "KEYFRAME_BUDGET_EXHAUSTED",
      message: `${missingKeyframes} 个镜头未在 index 时间预算内生成缩略图。`,
    });
  }
  timings.push({
    stage: "keyframes",
    durationMs: Date.now() - keyframesStartedAt,
    detail: `${shots.length - missingKeyframes}/${shots.length} keyframes`,
  });

  input.onProgress?.({ capability: "shots", progress: 0.9, message: "正在保存镜头索引" });
  const persistStartedAt = Date.now();
  const generatedAt = new Date().toISOString();
  const mediaPath = path.join(input.artifactDir, "media-inspection.json");
  const boundariesPath = path.join(input.artifactDir, "shot-boundaries.json");
  const timingsPath = path.join(input.artifactDir, "timings.json");
  const manifestPath = path.join(input.artifactDir, "manifest.json");
  await Promise.all([
    writeJson(mediaPath, media),
    writeJson(boundariesPath, { shots, limitations }),
    writeJson(timingsPath, timings),
  ]);
  let manifest = createUnderstandingArtifactManifest({
    understandingId: input.understandingId,
    videoId: input.videoId,
    pipelineVersion: input.pipelineVersion,
    sourceFingerprint,
    generatedAt,
  });
  manifest = mergeCapabilityArtifact(manifest, {
    capability: "media",
    version: "1",
    cacheKey: createCapabilityCacheKey({
      sourceFingerprint,
      capability: "media",
      capabilityVersion: "1",
    }),
    path: mediaPath,
    status: "completed",
    generatedAt,
  });
  manifest = mergeCapabilityArtifact(manifest, {
    capability: "shots",
    version: "1",
    cacheKey: createCapabilityCacheKey({
      sourceFingerprint,
      proxyVersion: input.analysisInputPath ? "provided" : "source",
      capability: "shots",
      capabilityVersion: "1",
      options: { sceneThreshold: input.sceneThreshold ?? 0.3, keyframeWidth: width },
    }),
    path: boundariesPath,
    status: "completed",
    generatedAt,
  });
  await writeJson(manifestPath, manifest);
  timings.push({ stage: "persist", durationMs: Date.now() - persistStartedAt });
  await writeJson(timingsPath, timings);
  input.onProgress?.({ capability: "shots", progress: 1, message: "镜头索引已完成" });

  return {
    sourceFingerprint,
    media,
    shots,
    limitations,
    manifestPath,
    durationMs: Date.now() - startedAt,
    timings,
  };
}
