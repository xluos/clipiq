import { describe, expect, it } from "vitest";
import {
  classifyVlogDatasetDecodeComplexity,
  classifyVlogDatasetIoComplexity,
  matchesVlogDatasetBasenameGlob,
  shouldExcludeVlogDatasetDirectoryBasename,
  shouldIncludeVlogDatasetFileBasename,
  summarizeVlogDatasetCandidates,
  vlogDatasetFileIdentity,
  type VlogDatasetCandidateProbe,
} from "../electron/editing/vlog-dataset-inventory";

function candidate(
  index: number,
  patch: Partial<VlogDatasetCandidateProbe> = {},
): VlogDatasetCandidateProbe {
  return {
    absolutePath: `/素材/video-${index}.mp4`,
    rootPath: "/素材",
    relativePath: `video-${index}.mp4`,
    status: "ready",
    durationSec: 60,
    sizeBytes: 150_000_000,
    averageBitrateMbps: 20,
    width: index <= 5 ? 1920 : 1080,
    height: index <= 5 ? 1080 : 1920,
    fps: 30,
    codec: "h264",
    bitDepth: 8,
    orientation: index <= 5 ? "landscape" : "portrait",
    hasAudio: index !== 10,
    audioChannels: index !== 10 ? 2 : undefined,
    ...patch,
  };
}

describe("Vlog 固定集候选盘点", () => {
  it("只汇总机械条件，不伪装已经具备语义真值", () => {
    const report = summarizeVlogDatasetCandidates(
      Array.from({ length: 10 }, (_, index) => candidate(index + 1)),
      2,
    );

    expect(report).toEqual({
      discoveredFileCount: 12,
      duplicateFileCount: 2,
      traversalFailureCount: 0,
      readyFileCount: 10,
      failedProbeCount: 0,
      totalDurationSec: 600,
      totalBytes: 1_500_000_000,
      averageBitrateMbps: 20,
      maxObservedAverageBitrateMbps: 20,
      maxWidth: 1920,
      maxHeight: 1080,
      maxFps: 30,
      codecCounts: {
        h264: 10,
      },
      decodeComplexityTier: "D1",
      ioComplexityTier: "I1",
      landscapeCount: 5,
      portraitCount: 5,
      squareCount: 0,
      withAudioCount: 9,
      withoutAudioCount: 1,
      mechanicalGaps: [],
      semanticGroundTruth: "not_inferred",
    });
  });

  it("明确报告数量、时长和横竖屏缺口", () => {
    const report = summarizeVlogDatasetCandidates([
      candidate(1, {
        durationSec: 120,
        orientation: "portrait",
        width: 1080,
        height: 1920,
      }),
      candidate(2, {
        status: "probe_failed",
        error: "broken",
        durationSec: undefined,
      }),
    ]);

    expect(report.readyFileCount).toBe(1);
    expect(report.failedProbeCount).toBe(1);
    expect(report.mechanicalGaps.map((gap) => gap.code)).toEqual([
      "MATERIAL_COUNT_LOW",
      "TOTAL_DURATION_LOW",
      "ORIENTATION_MIX_MISSING",
    ]);
  });

  it("候选过量时要求人工选择固定子集", () => {
    const report = summarizeVlogDatasetCandidates(
      Array.from({ length: 21 }, (_, index) =>
        candidate(index + 1, { durationSec: 100 })),
    );

    expect(report.mechanicalGaps.map((gap) => gap.code)).toEqual([
      "MATERIAL_COUNT_HIGH",
      "TOTAL_DURATION_HIGH",
    ]);
  });

  it("汇总工作量并按最复杂源和最高 I/O 维度保守分档", () => {
    const gibibyte = 1_024 ** 3;
    const report = summarizeVlogDatasetCandidates([
      candidate(1, {
        durationSec: 120,
        sizeBytes: 2 * gibibyte,
        averageBitrateMbps: 40,
        width: 3840,
        height: 2160,
        fps: 30,
        codec: "h264",
      }),
      candidate(2, {
        durationSec: 60,
        sizeBytes: 3 * gibibyte,
        averageBitrateMbps: 100,
        width: 3840,
        height: 2160,
        fps: 60,
        codec: "hevc",
        bitDepth: 10,
        audioChannels: 6,
      }),
    ]);

    expect(report).toMatchObject({
      totalBytes: 5 * gibibyte,
      averageBitrateMbps: 60,
      maxObservedAverageBitrateMbps: 100,
      maxWidth: 3840,
      maxHeight: 2160,
      maxFps: 60,
      codecCounts: {
        h264: 1,
        hevc: 1,
      },
      decodeComplexityTier: "D3",
      ioComplexityTier: "I3",
    });
  });

  it("平均码率按源时长加权，并在缺少显式码率时按大小推导", () => {
    const report = summarizeVlogDatasetCandidates([
      candidate(1, {
        durationSec: 10,
        sizeBytes: 25_000_000,
        averageBitrateMbps: undefined,
      }),
      candidate(2, {
        durationSec: 30,
        sizeBytes: 300_000_000,
        averageBitrateMbps: 80,
      }),
    ]);

    expect(report.averageBitrateMbps).toBe(65);
    expect(report.maxObservedAverageBitrateMbps).toBe(80);
  });

  it("把遍历访问失败保留在汇总中，避免部分盘点看起来完整", () => {
    const report = summarizeVlogDatasetCandidates([candidate(1)], 0, 2);

    expect(report.traversalFailureCount).toBe(2);
  });
});

describe("Vlog 素材工作量分档", () => {
  it("覆盖 D1/D2/D3/DX 的代表性边界", () => {
    expect(classifyVlogDatasetDecodeComplexity([
      candidate(1),
    ])).toBe("D1");
    expect(classifyVlogDatasetDecodeComplexity([
      candidate(1, { fps: 60 }),
    ])).toBe("D2");
    expect(classifyVlogDatasetDecodeComplexity([
      candidate(1, {
        width: 3840,
        height: 2160,
        fps: 60,
        codec: "hevc",
        bitDepth: 10,
      }),
    ])).toBe("D3");
    expect(classifyVlogDatasetDecodeComplexity([
      candidate(1, {
        width: 7680,
        height: 4320,
      }),
    ])).toBe("DX");
  });

  it("关键探测字段缺失时返回未知，而不是默认成轻量素材", () => {
    for (const missingField of ["codec", "fps", "bitDepth"] as const) {
      expect(classifyVlogDatasetDecodeComplexity([
        candidate(1),
        candidate(2, { [missingField]: undefined }),
      ])).toBeUndefined();
    }
  });

  it("总字节和最高文件平均码率分别计算 I/O 档位后取更高者", () => {
    const gibibyte = 1_024 ** 3;
    expect(classifyVlogDatasetIoComplexity({
      totalBytes: 4 * gibibyte,
      maxObservedAverageBitrateMbps: 20,
    })).toBe("I1");
    expect(classifyVlogDatasetIoComplexity({
      totalBytes: 5 * gibibyte,
      maxObservedAverageBitrateMbps: 10,
    })).toBe("I2");
    expect(classifyVlogDatasetIoComplexity({
      totalBytes: 1 * gibibyte,
      maxObservedAverageBitrateMbps: 100,
    })).toBe("I3");
    expect(classifyVlogDatasetIoComplexity({
      totalBytes: 61 * gibibyte,
      maxObservedAverageBitrateMbps: 5,
    })).toBe("IX");
    expect(classifyVlogDatasetIoComplexity({
      totalBytes: 1,
      maxObservedAverageBitrateMbps: 1,
      storageClass: "network",
    })).toBe("IX");
  });

  it("使用 bigint 设备号和 inode 构造无精度损失的去重键", () => {
    const first = vlogDatasetFileIdentity({
      dev: 9_007_199_254_740_993n,
      ino: 18_014_398_509_481_985n,
    });
    const second = vlogDatasetFileIdentity({
      dev: 9_007_199_254_740_994n,
      ino: 18_014_398_509_481_986n,
    });

    expect(first).toBe("9007199254740993:18014398509481985");
    expect(second).toBe("9007199254740994:18014398509481986");
    expect(first).not.toBe(second);
  });
});

describe("Vlog 素材 basename glob", () => {
  it("支持不区分大小写的星号、问号和字符组", () => {
    expect(matchesVlogDatasetBasenameGlob("DJI_0042.MP4", "DJI_*.mp4"))
      .toBe(true);
    expect(matchesVlogDatasetBasenameGlob("clip-07.mov", "clip-??.MOV"))
      .toBe(true);
    expect(matchesVlogDatasetBasenameGlob("take-a.mp4", "take-[ab].mp4"))
      .toBe(true);
    expect(matchesVlogDatasetBasenameGlob("derived.mp4", "DJI_*.MP4"))
      .toBe(false);
  });

  it("include 需要任一命中，exclude 优先排除，并单独匹配目录 basename", () => {
    const filters = {
      includeName: ["DJI_*.MP4", "VID_*.MOV"],
      excludeName: ["*_proxy.*"],
      excludeDir: ["成片", "*-cache"],
    };

    expect(shouldIncludeVlogDatasetFileBasename("DJI_001.MP4", filters))
      .toBe(true);
    expect(shouldIncludeVlogDatasetFileBasename("DJI_proxy.MP4", filters))
      .toBe(false);
    expect(shouldIncludeVlogDatasetFileBasename("rendered.mp4", filters))
      .toBe(false);
    expect(shouldExcludeVlogDatasetDirectoryBasename("成片", filters))
      .toBe(true);
    expect(shouldExcludeVlogDatasetDirectoryBasename("proxy-cache", filters))
      .toBe(true);
    expect(shouldExcludeVlogDatasetDirectoryBasename("原片", filters))
      .toBe(false);
  });
});
