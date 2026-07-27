import { describe, expect, it } from "vitest";
import {
  digestEditorialMediaProbeIdentity,
  digestFfprobeMediaIdentity,
  editorialMediaProbeIdentityFromEvaluationProbe,
  parseEditorialMediaProbeIdentity,
  parseRenderedFfprobeVideoIdentity,
} from "../electron/editorial/media-probe-identity";
import {
  editorialMediaProbeAttestationDigest,
} from "../electron/editorial/editorial-evaluation-runner";
import type {
  VlogEvaluationMediaProbe,
} from "../electron/editing/vlog-evaluation-dataset";

function ffprobePayload(): Record<string, unknown> {
  return {
    streams: [
      {
        index: 0,
        codec_type: "video",
        codec_name: "H264",
        profile: "High",
        width: 1920,
        height: 1080,
        pix_fmt: "yuv420p",
        avg_frame_rate: "30000/1001",
        r_frame_rate: "30000/1001",
        bits_per_raw_sample: "8",
        tags: {
          creation_time: "2026-07-26T01:02:03.000Z",
          handler_name: "VideoHandler",
        },
      },
      {
        index: 1,
        codec_type: "audio",
        codec_name: "aac",
        channels: 2,
        tags: { language: "chi" },
      },
    ],
    format: {
      filename: "C:\\fixtures\\original name.mp4",
      duration: "12.500000",
      size: "999999",
      bit_rate: "16000000",
      start_time: "0.000000",
      tags: { encoder: "fixture-a" },
    },
  };
}

function videoStream(payload: Record<string, unknown>): Record<string, unknown> {
  const streams = payload.streams as Array<Record<string, unknown>>;
  const video = streams.find((stream) => stream.codec_type === "video");
  if (!video) throw new Error("fixture video stream missing");
  return video;
}

describe("stable editorial media probe identity", () => {
  it("parses the exact VlogEvaluationMediaProbe workload projection", () => {
    expect(parseEditorialMediaProbeIdentity(
      ffprobePayload(),
      25_000_000,
    )).toEqual({
      durationSec: 12.5,
      sizeBytes: 25_000_000,
      averageBitrateMbps: 16,
      width: 1920,
      height: 1080,
      fps: 30000 / 1001,
      codec: "h264",
      bitDepth: 8,
      hasAudio: true,
      audioChannels: 2,
    });
  });

  it("ignores paths, filenames, volatile tags, object order and stream order", () => {
    const original = ffprobePayload();
    const reordered = {
      format: {
        tags: { encoder: "fixture-b", arbitrary: "ignored" },
        start_time: "9.000000",
        bit_rate: "16000000",
        size: "1",
        duration: "12.500000",
        filename: "D:\\moved\\renamed.mp4",
      },
      streams: [
        {
          tags: { language: "eng", unrelated: "changed" },
          channels: 2,
          codec_name: "aac",
          codec_type: "audio",
          index: 1,
        },
        {
          tags: {
            creation_time: "2030-01-01T00:00:00.000Z",
            handler_name: "DifferentHandler",
          },
          bits_per_raw_sample: "8",
          r_frame_rate: "30000/1001",
          avg_frame_rate: "30000/1001",
          pix_fmt: "yuv420p",
          height: 1080,
          width: 1920,
          profile: "High",
          codec_name: "h264",
          codec_type: "video",
          index: 0,
        },
      ],
    };

    expect(digestFfprobeMediaIdentity(original, 25_000_000))
      .toBe(digestFfprobeMediaIdentity(reordered, 25_000_000));
  });

  it("changes digest when measured media fields change", () => {
    const original = ffprobePayload();
    const changedWidth = structuredClone(original);
    videoStream(changedWidth).width = 1280;
    const changedFps = structuredClone(original);
    videoStream(changedFps).avg_frame_rate = "25/1";
    videoStream(changedFps).r_frame_rate = "25/1";
    const changedChannels = structuredClone(original);
    const audio = (
      changedChannels.streams as Array<Record<string, unknown>>
    ).find((stream) => stream.codec_type === "audio");
    if (!audio) throw new Error("fixture audio stream missing");
    audio.channels = 6;

    const digest = digestFfprobeMediaIdentity(original, 25_000_000);
    expect(digestFfprobeMediaIdentity(changedWidth, 25_000_000))
      .not.toBe(digest);
    expect(digestFfprobeMediaIdentity(changedFps, 25_000_000))
      .not.toBe(digest);
    expect(digestFfprobeMediaIdentity(changedChannels, 25_000_000))
      .not.toBe(digest);
    expect(digestFfprobeMediaIdentity(original, 25_000_001))
      .not.toBe(digest);
  });

  it("fails closed when critical video metadata is missing", () => {
    const noVideo = ffprobePayload();
    noVideo.streams = (
      noVideo.streams as Array<Record<string, unknown>>
    ).filter((stream) => stream.codec_type !== "video");
    expect(() =>
      parseEditorialMediaProbeIdentity(noVideo, 25_000_000))
      .toThrow(/video stream/);

    for (const key of [
      "codec_name",
      "width",
      "height",
      "avg_frame_rate",
      "r_frame_rate",
      "bits_per_raw_sample",
      "pix_fmt",
    ]) {
      const payload = ffprobePayload();
      const video = videoStream(payload);
      if (key === "avg_frame_rate" || key === "r_frame_rate") {
        video.avg_frame_rate = "0/0";
        video.r_frame_rate = "0/0";
      } else if (
        key === "bits_per_raw_sample"
        || key === "pix_fmt"
      ) {
        video.bits_per_raw_sample = "";
        video.bits_per_sample = "";
        video.pix_fmt = "";
        video.profile = "";
      } else {
        delete video[key];
      }
      expect(() =>
        parseEditorialMediaProbeIdentity(payload, 25_000_000),
      ).toThrow();
    }
  });

  it("keeps the Runner export compatible while delegating the shared digest", () => {
    const identity = parseEditorialMediaProbeIdentity(
      ffprobePayload(),
      25_000_000,
    );
    const probe: VlogEvaluationMediaProbe = {
      materialKey: "material-a",
      absolutePath: "C:\\fixtures\\material-a.mp4",
      exists: true,
      ...identity,
      sha256: "a".repeat(64),
    };

    expect(editorialMediaProbeAttestationDigest(probe)).toBe(
      digestEditorialMediaProbeIdentity(
        editorialMediaProbeIdentityFromEvaluationProbe(probe),
      ),
    );
    expect(editorialMediaProbeAttestationDigest(probe)).toBe(
      "c2d47e72cef78ad3113962e5f873c9bdf51a5c11c5a9f4610afa7d215dd88b7b",
    );
  });

  it("parses rendered proxy FFprobe identity and fails closed on missing playback fields", () => {
    expect(parseRenderedFfprobeVideoIdentity(ffprobePayload())).toEqual({
      durationSec: 12.5,
      sizeBytes: 999_999,
      width: 1920,
      height: 1080,
      fps: 30000 / 1001,
      videoCodec: "h264",
      hasAudio: true,
    });
    const missingWidth = ffprobePayload();
    delete videoStream(missingWidth).width;
    expect(() =>
      parseRenderedFfprobeVideoIdentity(missingWidth),
    ).toThrow(/width/);
  });
});
