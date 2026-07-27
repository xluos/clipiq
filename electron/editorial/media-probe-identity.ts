import { createHash } from "node:crypto";
import {
  frameRateFromFfprobe,
  inferFfprobeBitDepth,
} from "../editing/hardware-calibration";
import type {
  VlogEvaluationMediaProbe,
} from "../editing/vlog-evaluation-dataset";
import { canonicalEditorialCasesJson } from "./editorial-cases";

export type EditorialMediaProbeIdentity = {
  durationSec: number;
  sizeBytes: number;
  averageBitrateMbps: number;
  width: number;
  height: number;
  fps: number;
  codec: string;
  bitDepth: number;
  hasAudio: boolean;
  audioChannels?: number;
};

export type EditorialRenderedFfprobeVideoIdentity = {
  durationSec: number;
  sizeBytes: number;
  width: number;
  height: number;
  fps: number;
  videoCodec: string;
  hasAudio: boolean;
};

type JsonRecord = Record<string, unknown>;

function isPlainRecord(value: unknown): value is JsonRecord {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return false;
  }
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function positiveFinite(value: unknown, label: string): number {
  const numeric = Number(value);
  if (!Number.isFinite(numeric) || numeric <= 0) {
    throw new Error(`${label} 必须是有限正数。`);
  }
  return numeric;
}

function positiveSafeInteger(value: unknown, label: string): number {
  const numeric = Number(value);
  if (!Number.isSafeInteger(numeric) || numeric <= 0) {
    throw new Error(`${label} 必须是安全正整数。`);
  }
  return numeric;
}

function optionalPositiveSafeInteger(
  value: unknown,
  label: string,
): number | undefined {
  if (value === undefined) return undefined;
  return positiveSafeInteger(value, label);
}

function normalizedCodec(value: unknown): string {
  return String(value || "").trim().toLowerCase();
}

function streamIndex(value: JsonRecord): number {
  const index = Number(value.index);
  return Number.isSafeInteger(index) && index >= 0
    ? index
    : Number.MAX_SAFE_INTEGER;
}

function streamDisposition(
  value: JsonRecord,
  key: "attached_pic" | "default",
): boolean {
  return isPlainRecord(value.disposition)
    && Number(value.disposition[key]) === 1;
}

function stableVideoStreamKey(value: JsonRecord): string {
  return JSON.stringify([
    normalizedCodec(value.codec_name),
    Number(value.width),
    Number(value.height),
    String(value.avg_frame_rate || ""),
    String(value.r_frame_rate || ""),
    String(value.pix_fmt || ""),
    String(value.profile || ""),
    String(value.bits_per_raw_sample || ""),
    String(value.bits_per_sample || ""),
  ]);
}

function compareVideoStreams(left: JsonRecord, right: JsonRecord): number {
  const leftAttached = streamDisposition(left, "attached_pic");
  const rightAttached = streamDisposition(right, "attached_pic");
  if (leftAttached !== rightAttached) return leftAttached ? 1 : -1;

  const leftDefault = streamDisposition(left, "default");
  const rightDefault = streamDisposition(right, "default");
  if (leftDefault !== rightDefault) return leftDefault ? -1 : 1;

  const indexDifference = streamIndex(left) - streamIndex(right);
  if (indexDifference !== 0) return indexDifference;

  const leftKey = stableVideoStreamKey(left);
  const rightKey = stableVideoStreamKey(right);
  return leftKey < rightKey ? -1 : leftKey > rightKey ? 1 : 0;
}

function normalizeIdentity(
  value: {
    durationSec: unknown;
    sizeBytes: unknown;
    averageBitrateMbps: unknown;
    width: unknown;
    height: unknown;
    fps: unknown;
    codec: unknown;
    bitDepth: unknown;
    hasAudio: unknown;
    audioChannels?: unknown;
  },
): EditorialMediaProbeIdentity {
  const codec = normalizedCodec(value.codec);
  if (!codec) throw new Error("FFprobe video codec 不能为空。");

  const bitDepth = positiveSafeInteger(
    value.bitDepth,
    "FFprobe video bitDepth",
  );
  if (bitDepth < 8 || bitDepth > 32) {
    throw new Error("FFprobe video bitDepth 必须在 8 到 32 之间。");
  }
  if (typeof value.hasAudio !== "boolean") {
    throw new Error("FFprobe hasAudio 必须是布尔值。");
  }
  const audioChannels = optionalPositiveSafeInteger(
    value.audioChannels,
    "FFprobe audioChannels",
  );

  return {
    durationSec: positiveFinite(value.durationSec, "FFprobe durationSec"),
    sizeBytes: positiveSafeInteger(value.sizeBytes, "媒体 stat sizeBytes"),
    averageBitrateMbps: positiveFinite(
      value.averageBitrateMbps,
      "FFprobe averageBitrateMbps",
    ),
    width: positiveSafeInteger(value.width, "FFprobe video width"),
    height: positiveSafeInteger(value.height, "FFprobe video height"),
    fps: positiveFinite(value.fps, "FFprobe video fps"),
    codec,
    bitDepth,
    hasAudio: value.hasAudio,
    ...(audioChannels === undefined ? {} : { audioChannels }),
  };
}

/**
 * Parses the stable media workload projection used by both the evaluation
 * runner and render-source attestation. File names, paths, tags and other
 * volatile FFprobe fields are deliberately excluded. File size comes only
 * from the caller's authoritative stat result.
 */
export function parseEditorialMediaProbeIdentity(
  payload: unknown,
  authoritativeSizeBytes: number,
): EditorialMediaProbeIdentity {
  if (!isPlainRecord(payload)) {
    throw new Error("FFprobe payload 必须是 JSON 对象。");
  }
  if (!isPlainRecord(payload.format)) {
    throw new Error("FFprobe payload 缺少 format 对象。");
  }
  if (!Array.isArray(payload.streams)) {
    throw new Error("FFprobe payload 缺少 streams 数组。");
  }

  const streams = payload.streams.map((stream, index) => {
    if (!isPlainRecord(stream)) {
      throw new Error(`FFprobe streams[${index}] 必须是 JSON 对象。`);
    }
    return stream;
  });
  const videoStreams = streams
    .filter((stream) =>
      String(stream.codec_type || "").trim().toLowerCase() === "video")
    .sort(compareVideoStreams);
  if (videoStreams.length === 0) {
    throw new Error("FFprobe payload 缺少 video stream。");
  }
  const video = videoStreams[0];
  const audioStreams = streams.filter((stream) =>
    String(stream.codec_type || "").trim().toLowerCase() === "audio");
  const durationSec = positiveFinite(
    payload.format.duration,
    "FFprobe format.duration",
  );
  const sizeBytes = positiveSafeInteger(
    authoritativeSizeBytes,
    "媒体 stat sizeBytes",
  );
  const reportedBitrate = Number(payload.format.bit_rate);
  const averageBitrateMbps =
    Number.isFinite(reportedBitrate) && reportedBitrate > 0
      ? reportedBitrate / 1_000_000
      : (sizeBytes * 8) / durationSec / 1_000_000;
  const fps = frameRateFromFfprobe(video.avg_frame_rate)
    || frameRateFromFfprobe(video.r_frame_rate);
  const bitDepth = inferFfprobeBitDepth(video);
  const audioChannels = audioStreams
    .map((stream) => {
      const channels = Number(stream.channels);
      return Number.isSafeInteger(channels) && channels > 0
        ? channels
        : undefined;
    })
    .filter((channels): channels is number => channels !== undefined)
    .reduce<number | undefined>(
      (maximum, channels) =>
        maximum === undefined ? channels : Math.max(maximum, channels),
      undefined,
    );

  return normalizeIdentity({
    durationSec,
    sizeBytes,
    averageBitrateMbps,
    width: video.width,
    height: video.height,
    fps,
    codec: video.codec_name,
    bitDepth,
    hasAudio: audioStreams.length > 0,
    audioChannels,
  });
}

/**
 * Parses the minimum playable-video projection used for rendered proxy
 * artifacts. Unlike source workload identity, the container-reported size is
 * part of this document and must later be reconciled with the measured file.
 */
export function parseRenderedFfprobeVideoIdentity(
  payload: unknown,
  label = "FFprobe artifact",
): EditorialRenderedFfprobeVideoIdentity {
  if (!isPlainRecord(payload)) {
    throw new Error(`${label} 必须是 JSON 对象。`);
  }
  if (!isPlainRecord(payload.format)) {
    throw new Error(`${label} 缺少 format 对象。`);
  }
  if (!Array.isArray(payload.streams)) {
    throw new Error(`${label} 缺少 streams 数组。`);
  }
  const streams = payload.streams.map((stream, index) => {
    if (!isPlainRecord(stream)) {
      throw new Error(`${label}.streams[${index}] 必须是 JSON 对象。`);
    }
    return stream;
  });
  const video = streams
    .filter((stream) =>
      String(stream.codec_type || "").trim().toLowerCase() === "video")
    .sort(compareVideoStreams)[0];
  if (!video) {
    throw new Error(`${label} 缺少可播放 video stream。`);
  }
  const frameRate = frameRateFromFfprobe(video.avg_frame_rate)
    || frameRateFromFfprobe(video.r_frame_rate);
  const videoCodec = normalizedCodec(video.codec_name);
  if (!videoCodec) {
    throw new Error(`${label} video codec 不能为空。`);
  }
  return {
    durationSec: positiveFinite(
      payload.format.duration,
      `${label}.format.duration`,
    ),
    sizeBytes: positiveSafeInteger(
      payload.format.size,
      `${label}.format.size`,
    ),
    width: positiveSafeInteger(video.width, `${label}.video.width`),
    height: positiveSafeInteger(video.height, `${label}.video.height`),
    fps: positiveFinite(frameRate, `${label}.video.fps`),
    videoCodec,
    hasAudio: streams.some((stream) =>
      String(stream.codec_type || "").trim().toLowerCase() === "audio"),
  };
}

export function editorialMediaProbeIdentityFromEvaluationProbe(
  probe: VlogEvaluationMediaProbe,
): EditorialMediaProbeIdentity {
  return normalizeIdentity({
    durationSec: probe.durationSec,
    sizeBytes: probe.sizeBytes,
    averageBitrateMbps: probe.averageBitrateMbps,
    width: probe.width,
    height: probe.height,
    fps: probe.fps,
    codec: probe.codec,
    bitDepth: probe.bitDepth,
    hasAudio: probe.hasAudio,
    audioChannels: probe.audioChannels,
  });
}

export function digestEditorialMediaProbeIdentity(
  identity: EditorialMediaProbeIdentity,
): string {
  const normalized = normalizeIdentity(identity);
  return createHash("sha256")
    .update(canonicalEditorialCasesJson(normalized), "utf8")
    .digest("hex");
}

export function digestFfprobeMediaIdentity(
  payload: unknown,
  authoritativeSizeBytes: number,
): string {
  return digestEditorialMediaProbeIdentity(
    parseEditorialMediaProbeIdentity(payload, authoritativeSizeBytes),
  );
}

export function digestVlogEvaluationMediaProbeIdentity(
  probe: VlogEvaluationMediaProbe,
): string {
  return digestEditorialMediaProbeIdentity(
    editorialMediaProbeIdentityFromEvaluationProbe(probe),
  );
}
