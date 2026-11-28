import { createHash } from "node:crypto";
import {
  frameRateFromFfprobe,
  inferFfprobeBitDepth,
} from "./hardware-calibration";

export type RenderPlanIdentity = {
  planId: string;
  planVersion: number;
  planSha256: string;
};

export type RenderConfigurationIdentity = {
  rendererId: string;
  rendererVersion: number;
  renderDigestSha256: string;
  configurationSha256: string;
};

export type RenderSourceIdentity = {
  sourceId: string;
  mediaSha256: string;
  bytes: number;
  ffprobeDigestSha256: string;
};

export type RenderAttestationInputs = {
  plan: RenderPlanIdentity;
  render: RenderConfigurationIdentity;
  sources: RenderSourceIdentity[];
};

export type RenderAttestationRequestPayload = {
  inputs: RenderAttestationInputs;
};

export type MediaProbeIdentity = {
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

type PlainRecord = Record<string, unknown>;

function isPlainRecord(value: unknown): value is PlainRecord {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return false;
  }
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function canonicalValue(
  value: unknown,
  seen: Set<object>,
  location: string,
): unknown {
  if (
    value === null
    || typeof value === "string"
    || typeof value === "boolean"
  ) {
    return value;
  }
  if (typeof value === "number") {
    if (!Number.isFinite(value)) {
      throw new Error(`${location} 包含非有限数字。`);
    }
    return Object.is(value, -0) ? 0 : value;
  }
  if (Array.isArray(value)) {
    if (seen.has(value)) throw new Error(`${location} 包含循环引用。`);
    seen.add(value);
    try {
      if (Object.getOwnPropertySymbols(value).length > 0) {
        throw new Error(`${location} 包含 symbol 字段。`);
      }
      for (const key of Object.getOwnPropertyNames(value)) {
        if (key === "length") continue;
        if (!/^(0|[1-9]\d*)$/.test(key) || Number(key) >= value.length) {
          throw new Error(`${location} 包含非 JSON 数组字段 ${key}。`);
        }
      }
      const result: unknown[] = [];
      for (let index = 0; index < value.length; index += 1) {
        const descriptor = Object.getOwnPropertyDescriptor(
          value,
          String(index),
        );
        if (!descriptor) {
          throw new Error(`${location}[${index}] 是 sparse array hole。`);
        }
        if (!descriptor.enumerable || !("value" in descriptor)) {
          throw new Error(`${location}[${index}] 不是普通 JSON 数组项。`);
        }
        result.push(
          canonicalValue(
            descriptor.value,
            seen,
            `${location}[${index}]`,
          ),
        );
      }
      return result;
    } finally {
      seen.delete(value);
    }
  }
  if (!isPlainRecord(value)) {
    throw new Error(`${location} 包含不可 canonical 化的值。`);
  }
  if (seen.has(value)) throw new Error(`${location} 包含循环引用。`);
  seen.add(value);
  try {
    if (Object.getOwnPropertySymbols(value).length > 0) {
      throw new Error(`${location} 包含 symbol 字段。`);
    }
    const result: PlainRecord = Object.create(null) as PlainRecord;
    for (const key of Object.getOwnPropertyNames(value).sort()) {
      const descriptor = Object.getOwnPropertyDescriptor(value, key);
      if (!descriptor?.enumerable || !("value" in descriptor)) {
        throw new Error(`${location}.${key} 不是普通 JSON 字段。`);
      }
      if (descriptor.value === undefined) {
        throw new Error(`${location}.${key} 不能为 undefined。`);
      }
      result[key] = canonicalValue(
        descriptor.value,
        seen,
        `${location}.${key}`,
      );
    }
    return result;
  } finally {
    seen.delete(value);
  }
}

export function canonicalRenderAttestationJson(value: unknown): string {
  return JSON.stringify(canonicalValue(value, new Set(), "attestation"));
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

function streamIndex(value: PlainRecord): number {
  const index = Number(value.index);
  return Number.isSafeInteger(index) && index >= 0
    ? index
    : Number.MAX_SAFE_INTEGER;
}

function streamDisposition(
  value: PlainRecord,
  key: "attached_pic" | "default",
): boolean {
  return isPlainRecord(value.disposition)
    && Number(value.disposition[key]) === 1;
}

function stableVideoStreamKey(value: PlainRecord): string {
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

function compareVideoStreams(left: PlainRecord, right: PlainRecord): number {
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
): MediaProbeIdentity {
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
 * Parses a stable, path-free media probe projection for render-source identity
 * hashing. File names, paths, tags, and other volatile FFprobe fields are
 * excluded; file size comes from the caller's authoritative stat result.
 */
export function parseMediaProbeIdentity(
  payload: unknown,
  authoritativeSizeBytes: number,
): MediaProbeIdentity {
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

export function digestMediaProbeIdentity(
  identity: MediaProbeIdentity,
): string {
  const normalized = normalizeIdentity(identity);
  return createHash("sha256")
    .update(canonicalRenderAttestationJson(normalized), "utf8")
    .digest("hex");
}

export function digestFfprobeMediaIdentity(
  payload: unknown,
  authoritativeSizeBytes: number,
): string {
  return digestMediaProbeIdentity(
    parseMediaProbeIdentity(payload, authoritativeSizeBytes),
  );
}
