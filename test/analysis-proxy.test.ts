import { describe, expect, it } from "vitest";
import {
  analysisProxyManifestMatches,
  analysisProxyReasons,
  buildAnalysisProxyArgs,
  createAnalysisProxyDescriptor,
} from "../electron/editing/analysis-proxy";

describe("分析代理", () => {
  it("4K 或 10-bit 素材需要代理，普通 1080p 8-bit 不需要", () => {
    expect(analysisProxyReasons({
      width: 3840,
      height: 2160,
      durationSec: 60,
      pixelFormat: "yuv420p10le",
    })).toEqual(["high_resolution", "high_bit_depth"]);
    expect(analysisProxyReasons({
      width: 1920,
      height: 1080,
      durationSec: 60,
      pixelFormat: "yuv420p",
    })).toEqual([]);
  });

  it("生成低分辨率、低帧率、8-bit 且无音轨的可复用代理", () => {
    const descriptor = createAnalysisProxyDescriptor({
      sourcePath: "C:\\素材\\十位 4K.mov",
      source: {
        width: 3840,
        height: 2160,
        durationSec: 120,
        pixelFormat: "yuv420p10le",
        bitsPerRawSample: 10,
      },
      fingerprint: { size: 123_456, mtimeMs: 789 },
      cacheRoot: "C:\\cache\\analysis-proxy",
    });
    const args = buildAnalysisProxyArgs(descriptor, "C:\\cache\\temp.mp4");
    const filters = args[args.indexOf("-vf") + 1];

    expect(descriptor.required).toBe(true);
    expect(filters).toContain("960/max(iw\\,ih)");
    expect(filters).toContain("fps=12");
    expect(filters).toContain("format=yuv420p");
    expect(args).toEqual(expect.arrayContaining([
      "-an",
      "-preset", "veryfast",
      "-crf", "28",
      "-map_metadata", "-1",
    ]));
  });

  it("优先使用 NVENC 时保留相同的分析代理画面规格", () => {
    const descriptor = createAnalysisProxyDescriptor({
      sourcePath: "C:\\素材\\a.mp4",
      source: { width: 3840, height: 2160, durationSec: 60 },
      fingerprint: { size: 100, mtimeMs: 200 },
      cacheRoot: "C:\\cache",
    });
    const args = buildAnalysisProxyArgs(
      descriptor,
      "C:\\cache\\temp.mp4",
      "h264_nvenc",
    );
    expect(args).toEqual(expect.arrayContaining([
      "-hwaccel", "cuda",
      "-hwaccel_output_format", "cuda",
      "-c:v", "h264_nvenc",
      "-cq", "28",
      "-b:v", "0",
    ]));
    expect(args[args.indexOf("-vf") + 1]).toContain(
      "scale_cuda=960:540:format=yuv420p,fps=12",
    );
    expect(args).not.toContain("-crf");
  });

  it("源文件大小或修改时间变化会使 manifest 失效", () => {
    const descriptor = createAnalysisProxyDescriptor({
      sourcePath: "C:\\素材\\a.mp4",
      source: { width: 3840, height: 2160, durationSec: 10 },
      fingerprint: { size: 100, mtimeMs: 200 },
      cacheRoot: "C:\\cache",
    });
    const manifest = {
      version: descriptor.version,
      cacheKey: descriptor.cacheKey,
      sourcePath: descriptor.sourcePath,
      sourceFingerprint: descriptor.sourceFingerprint,
      outputPath: descriptor.outputPath,
      spec: descriptor.spec,
      createdAt: "2026-07-25T00:00:00.000Z",
    };
    expect(analysisProxyManifestMatches(manifest, descriptor)).toBe(true);
    expect(analysisProxyManifestMatches({
      ...manifest,
      sourceFingerprint: { ...manifest.sourceFingerprint, size: 101 },
    }, descriptor)).toBe(false);
  });
});
