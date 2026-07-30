import { describe, expect, it } from "vitest";
import {
  buildPlaybackProxyArgs,
  buildPlaybackProxyKey,
  classifyPlaybackCompatibility,
  createPlaybackProxyDescriptor,
  estimatePlaybackProxyBytes,
  playbackProxyManifestMatches,
  playbackHardwareEncoderCandidates,
  type PlaybackProbe,
} from "../electron/editing/playback-proxy";

function probe(overrides: Partial<PlaybackProbe["streams"][number]> = {}): PlaybackProbe {
  return {
    streams: [
      {
        index: 0,
        codec_type: "video",
        codec_name: "h264",
        profile: "High",
        pix_fmt: "yuv420p",
        width: 1920,
        height: 1080,
        avg_frame_rate: "30000/1001",
        disposition: { default: 1 },
        ...overrides,
      },
      { index: 1, codec_type: "audio", codec_name: "aac" },
    ],
    format: { duration: "12.5" },
  };
}

describe("播放代理", () => {
  it("H.264 8-bit 可直放，HEVC Main 10 需要代理", () => {
    expect(classifyPlaybackCompatibility(probe()).compatible).toBe(true);
    expect(classifyPlaybackCompatibility(probe({
      codec_name: "hevc",
      profile: "Main 10",
      pix_fmt: "yuv420p10le",
      bits_per_raw_sample: "10",
    }))).toMatchObject({
      compatible: false,
      reasons: ["hevc", "high_bit_depth", "unsupported_pixel_format"],
    });
  });

  it("无音轨允许生成，并只映射主视频和可选音轨", () => {
    const source = probe();
    source.streams = source.streams?.slice(0, 1);
    const descriptor = createPlaybackProxyDescriptor({
      sourcePath: "C:\\素材 库\\无声 10-bit.mov",
      sourceFingerprint: { size: 100, mtimeMs: 200 },
      probe: source,
      cacheRoot: "C:\\cache\\playback-proxy",
    });
    const args = buildPlaybackProxyArgs(descriptor, "C:\\cache\\output.partial.mp4");
    expect(descriptor.sourcePath).toContain("素材 库");
    expect(args).toEqual(expect.arrayContaining([
      "-map", "0:v:0",
      "-map", "0:a:0?",
      "-c:v", "libx264",
      "-pix_fmt", "yuv420p",
      "-fps_mode", "vfr",
      "-c:a", "aac",
      "-map_metadata", "-1",
      "-movflags", "+faststart",
    ]));
    expect(args).not.toContain("-an");
  });

  it("保留普通帧率，超过 60fps 时封顶", () => {
    const regular = createPlaybackProxyDescriptor({
      sourcePath: "C:\\video.mp4",
      sourceFingerprint: { size: 1, mtimeMs: 2 },
      probe: probe({ codec_name: "hevc", avg_frame_rate: "30/1" }),
      cacheRoot: "C:\\cache",
    });
    const highFps = createPlaybackProxyDescriptor({
      sourcePath: "C:\\video.mp4",
      sourceFingerprint: { size: 1, mtimeMs: 2 },
      probe: probe({ codec_name: "hevc", avg_frame_rate: "120/1" }),
      cacheRoot: "C:\\cache",
    });
    expect(buildPlaybackProxyArgs(regular, "out.mp4").join(" ")).not.toContain("fps=60");
    expect(buildPlaybackProxyArgs(highFps, "out.mp4").join(" ")).toContain("fps=60");
  });

  it("旋转和可变帧率进入缓存身份，源文件变化会失效", () => {
    const source = probe({
      avg_frame_rate: "24000/1001",
      r_frame_rate: "30/1",
      side_data_list: [{ rotation: 90 }],
    });
    const key = buildPlaybackProxyKey(
      "C:\\中文\\手机视频.mp4",
      { size: 100, mtimeMs: 200 },
      source,
    );
    expect(key).toHaveLength(64);

    const descriptor = createPlaybackProxyDescriptor({
      sourcePath: "C:\\中文\\手机视频.mp4",
      sourceFingerprint: { size: 100, mtimeMs: 200 },
      probe: source,
      cacheRoot: "C:\\cache",
    });
    const manifest = {
      version: descriptor.version,
      cacheKey: descriptor.cacheKey,
      sourcePath: descriptor.sourcePath,
      sourceFingerprint: descriptor.sourceFingerprint,
      outputPath: descriptor.outputPath,
      spec: descriptor.spec,
      createdAt: new Date().toISOString(),
    };
    expect(descriptor.compatibility.rotation).toBe(90);
    expect(playbackProxyManifestMatches(manifest, descriptor)).toBe(true);
    expect(playbackProxyManifestMatches({
      ...manifest,
      sourceFingerprint: { size: 101, mtimeMs: 200 },
    }, descriptor)).toBe(false);
  });

  it("生成前预留代理空间和安全余量", () => {
    expect(estimatePlaybackProxyBytes(100 * 1024 * 1024)).toBe(256 * 1024 * 1024);
    expect(estimatePlaybackProxyBytes(2 * 1024 * 1024 * 1024)).toBe(
      1024 * 1024 * 1024,
    );
  });

  it("HDR 素材转到 BT.709，避免 10-bit HDR 直接压成发灰画面", () => {
    const descriptor = createPlaybackProxyDescriptor({
      sourcePath: "C:\\HDR\\phone.mov",
      sourceFingerprint: { size: 100, mtimeMs: 200 },
      probe: probe({
        codec_name: "hevc",
        profile: "Main 10",
        pix_fmt: "yuv420p10le",
        color_primaries: "bt2020",
        color_transfer: "smpte2084",
        color_space: "bt2020nc",
      }),
      cacheRoot: "C:\\cache",
    });
    const args = buildPlaybackProxyArgs(descriptor, "out.mp4");
    const filters = args[args.indexOf("-vf") + 1];
    expect(descriptor.compatibility.isHdr).toBe(true);
    expect(filters).toContain("tonemap=tonemap=hable");
    expect(args).toEqual(expect.arrayContaining([
      "-color_primaries", "bt709",
      "-color_trc", "bt709",
      "-colorspace", "bt709",
    ]));
  });

  it("按平台选择可用硬件编码器，生成失败时由运行时回退软件编码", () => {
    const encoders = `
      V..... h264_qsv Intel Quick Sync
      V..... h264_nvenc NVIDIA NVENC
      V..... h264_videotoolbox VideoToolbox
    `;
    expect(playbackHardwareEncoderCandidates("win32", encoders)).toEqual([
      "h264_nvenc",
      "h264_qsv",
    ]);
    expect(playbackHardwareEncoderCandidates("darwin", encoders)).toEqual([
      "h264_videotoolbox",
    ]);

    const descriptor = createPlaybackProxyDescriptor({
      sourcePath: "C:\\video.hevc",
      sourceFingerprint: { size: 1, mtimeMs: 2 },
      probe: probe({ codec_name: "hevc" }),
      cacheRoot: "C:\\cache",
    });
    expect(buildPlaybackProxyArgs(descriptor, "out.mp4", "h264_nvenc"))
      .toEqual(expect.arrayContaining(["-c:v", "h264_nvenc", "-cq", "21"]));
    expect(buildPlaybackProxyArgs(descriptor, "out.mp4", "h264_qsv"))
      .toEqual(expect.arrayContaining(["-c:v", "h264_qsv", "-global_quality", "21"]));
  });
});
