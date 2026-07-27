import { describe, expect, it } from "vitest";
import {
  HARDWARE_CALIBRATION_REPORT_SCHEMA,
  HARDWARE_PROFILE_SCHEMA,
  MEDIA_WORKLOAD_SCHEMA,
  buildHardwareCalibrationReport,
  buildMediaWorkloadFingerprint,
  canonicalHardwareCalibrationJson,
  decodedMegaPixels,
  digestHardwareCalibrationReport,
  effectiveCalibrationCacheState,
  evaluateHardwareCalibrationBaseline,
  frameRateFromFfprobe,
  inferFfprobeBitDepth,
  normalizeCalibrationStageMeasurement,
  parseFfmpegHardwareCapabilities,
  selectCompiledHardwareDecoder,
  validateHardwareCalibrationReport,
  type CalibrationEnvironment,
  type HardwareSnapshot,
} from "../electron/editing/hardware-calibration";

const environment: CalibrationEnvironment = {
  platform: "win32",
  arch: "x64",
  osRelease: "10.0.26100",
  nodeVersion: "v22.0.0",
  clipiqVersion: "0.2.1",
  gitCommit: "abc123",
  gitDirty: false,
  dependencies: {
    vitest: "2.1.9",
    ffmpeg: "7.0.2",
  },
  tools: {
    ffmpeg: "ffmpeg version 7.0.2",
    ffprobe: "ffprobe version 7.0.2",
  },
};

const hardware: HardwareSnapshot = {
  cpuModel: "Example CPU",
  logicalCores: 16,
  totalRamBytes: 32 * 1_024 ** 3,
  gpuModel: "Example GPU",
  vramBytes: 8 * 1_024 ** 3,
  verifiedHardwareDecode: ["CUDA", "d3d11va", "cuda"],
  verifiedHardwareEncode: ["h264_nvenc"],
};

describe("M0 媒体工作量指纹", () => {
  it("使用完整源素材元数据，并在缺失码率时按字节与时长推导", () => {
    const workload = buildMediaWorkloadFingerprint({
      durationSec: 10,
      sizeBytes: 25_000_000,
      width: 3840,
      height: 2160,
      fps: 59.94,
      codec: " HEVC ",
      bitDepth: 10,
      hasAudio: false,
      audioChannels: 2,
    }, {
      storageClass: "external",
      sampledFrameCount: 12,
      shotCount: 3,
      analysisMode: "detailed",
    });

    expect(workload).toEqual({
      schemaVersion: MEDIA_WORKLOAD_SCHEMA,
      sourceCount: 1,
      totalDurationSec: 10,
      totalBytes: 25_000_000,
      averageBitrateMbps: 20,
      peakSourceBitrateMbps: undefined,
      width: 3840,
      height: 2160,
      fps: 59.94,
      codec: "hevc",
      bitDepth: 10,
      hasAudio: false,
      audioChannels: undefined,
      storageClass: "external",
      sampledFrameCount: 12,
      shotCount: 3,
      analysisMode: "detailed",
    });
    expect(decodedMegaPixels(workload, 20)).toBe(9_943.327);
  });

  it("解析 FFprobe 帧率与常见 10-bit 表达", () => {
    expect(frameRateFromFfprobe("60000/1001")).toBeCloseTo(59.94, 2);
    expect(frameRateFromFfprobe("0/0")).toBeUndefined();
    expect(inferFfprobeBitDepth({ pix_fmt: "yuv420p10le" })).toBe(10);
    expect(inferFfprobeBitDepth({
      pix_fmt: "yuv420p",
      bits_per_raw_sample: "12",
    })).toBe(12);
  });
});

describe("M0 校准阶段与硬件档案", () => {
  it("同时保留原始耗时和归一化吞吐，不混淆实时系数", () => {
    expect(normalizeCalibrationStageMeasurement({
      stage: "disk_read",
      status: "completed",
      cacheState: "cold",
      wallTimeMs: 2_000,
      bytesProcessed: 100_000_000,
    })).toMatchObject({
      wallTimeMs: 2_000,
      bytesProcessed: 100_000_000,
      throughputMBps: 50,
    });

    expect(normalizeCalibrationStageMeasurement({
      stage: "ffmpeg_decode_software",
      status: "completed",
      cacheState: "hot",
      metricKey: "hevc:10bit:software",
      wallTimeMs: 3_000,
      mediaDurationSec: 10,
      megaPixelsProcessed: 600,
    })).toMatchObject({
      megaPixelsPerSec: 200,
      realtimeFactor: 0.3,
    });
  });

  it("拒绝把没有原始 wall time 的阶段标成完成", () => {
    expect(() => normalizeCalibrationStageMeasurement({
      stage: "disk_write",
      status: "completed",
      cacheState: "unknown",
    })).toThrow(/wallTimeMs/);
  });

  it("拒绝在单份报告中混合冷、热缓存阶段", () => {
    expect(() => buildHardwareCalibrationReport({
      generatedAt: "2026-07-26T00:00:00.000Z",
      dryRun: false,
      cacheState: "cold",
      environment,
      hardware,
      stages: [{
        stage: "disk_read",
        status: "completed",
        cacheState: "hot",
        wallTimeMs: 1_000,
        bytesProcessed: 100_000_000,
      }],
    })).toThrow(/cacheState/);
  });

  it("从 FFmpeg 输出提取硬件路径并稳定去重", () => {
    const capabilities = parseFfmpegHardwareCapabilities({
      hwaccels: [
        "Hardware acceleration methods:",
        "cuda",
        "d3d11va",
        "cuda",
      ].join("\n"),
      decoders: " V..... hevc_cuvid NVIDIA CUVID HEVC decoder",
      encoders: [
        " V....D h264_nvenc NVIDIA NVENC H.264 encoder",
        " V..... hevc_qsv HEVC (Intel Quick Sync Video acceleration)",
        " V..... libx264 software encoder",
      ].join("\n"),
    });

    expect(capabilities).toEqual({
      compiledHardwareDecode: ["cuda", "d3d11va", "hevc_cuvid"],
      compiledHardwareEncode: ["h264_nvenc", "hevc_qsv"],
    });
  });

  it("把 FFmpeg 编译能力与本机实际验证能力分开记录", () => {
    const report = buildHardwareCalibrationReport({
      generatedAt: "2026-07-26T00:00:00.000Z",
      dryRun: false,
      cacheState: "unknown",
      environment,
      hardware: {
        ...hardware,
        compiledHardwareDecode: ["cuda", "d3d11va", "hevc_cuvid"],
        compiledHardwareEncode: ["h264_nvenc"],
        verifiedHardwareDecode: ["hevc_cuvid"],
        verifiedHardwareEncode: [],
      },
      stages: [],
    });

    expect(report.hardwareProfile).toMatchObject({
      compiledHardwareDecode: ["cuda", "d3d11va", "hevc_cuvid"],
      compiledHardwareEncode: ["h264_nvenc"],
      verifiedHardwareDecode: ["hevc_cuvid"],
      verifiedHardwareEncode: [],
    });
    expect(selectCompiledHardwareDecoder("HEVC", [
      "cuda",
      "d3d11va",
      "hevc_qsv",
      "hevc_cuvid",
    ])).toBe("hevc_cuvid");
    expect(selectCompiledHardwareDecoder("hevc", [
      "cuda",
      "d3d11va",
    ])).toBeUndefined();
  });

  it("以同阶段观测中位数生成版本化硬件档案", () => {
    const report = buildHardwareCalibrationReport({
      generatedAt: "2026-07-26T10:00:00+08:00",
      dryRun: false,
      cacheState: "hot",
      calibrationWindowSec: 20,
      sample: {
        basename: "DJI_0001.MP4",
        sourceSizeBytes: 1_000_000_000,
      },
      environment,
      hardware,
      mediaWorkload: buildMediaWorkloadFingerprint({
        durationSec: 60,
        sizeBytes: 1_000_000_000,
        averageBitrateMbps: 133.3,
        width: 3840,
        height: 2160,
        fps: 60,
        codec: "hevc",
        bitDepth: 10,
        hasAudio: true,
        audioChannels: 2,
      }, {
        storageClass: "local_ssd",
      }),
      stages: [
        {
          stage: "disk_read",
          status: "completed",
          cacheState: "hot",
          wallTimeMs: 1_000,
          bytesProcessed: 100_000_000,
        },
        {
          stage: "disk_read",
          status: "completed",
          cacheState: "hot",
          wallTimeMs: 2_000,
          bytesProcessed: 300_000_000,
        },
        {
          stage: "ffmpeg_decode_software",
          status: "completed",
          cacheState: "hot",
          metricKey: "hevc:10bit:software",
          wallTimeMs: 2_000,
          mediaDurationSec: 10,
          megaPixelsProcessed: 1_000,
        },
        {
          stage: "ffmpeg_encode_proxy",
          status: "completed",
          cacheState: "hot",
          metricKey: "h264:720p:software:veryfast",
          wallTimeMs: 1_000,
          mediaDurationSec: 10,
          megaPixelsProcessed: 400,
        },
      ],
    });

    expect(report.schemaVersion).toBe(HARDWARE_CALIBRATION_REPORT_SCHEMA);
    expect(report.generatedAt).toBe("2026-07-26T02:00:00.000Z");
    expect(report.hardwareProfile).toMatchObject({
      schemaVersion: HARDWARE_PROFILE_SCHEMA,
      verifiedHardwareDecode: ["cuda", "d3d11va"],
      diskReadMBps: 125,
      decodeMPixelsPerSec: {
        "hevc:10bit:software": 500,
      },
      encodeMPixelsPerSec: {
        "h264:720p:software:veryfast": 400,
      },
      calibrationCacheStates: ["hot"],
    });
    expect(validateHardwareCalibrationReport(report)).toEqual({
      valid: true,
      errors: [],
      warnings: [
        "未包含本地模型 prefill/decode 性能，不能冻结完整硬件档案",
      ],
    });

    const digested = {
      ...report,
      reportDigestSha256: digestHardwareCalibrationReport(report),
    };
    expect(validateHardwareCalibrationReport(digested).valid).toBe(true);
    expect(validateHardwareCalibrationReport({
      ...digested,
      calibrationWindowSec: 21,
    }).errors).toContain("reportDigestSha256 与报告内容不一致");
  });
});

describe("M0 校准报告验证与 digest 输入", () => {
  it("unknown 缓存状态不会伪装成正式基线", () => {
    const report = buildHardwareCalibrationReport({
      generatedAt: "2026-07-26T00:00:00.000Z",
      dryRun: true,
      cacheState: "unknown",
      environment,
      hardware,
      stages: [{
        stage: "disk_read",
        status: "planned",
        cacheState: "unknown",
        reason: "dry-run",
      }],
    });

    expect(validateHardwareCalibrationReport(report)).toMatchObject({
      valid: true,
      warnings: [
        "cacheState 未声明，不能进入正式冷/热性能基线",
        "未包含本地模型 prefill/decode 性能，不能冻结完整硬件档案",
      ],
    });
  });

  it("canonical JSON 不受对象字段插入顺序影响，并拒绝损坏的报告", () => {
    expect(canonicalHardwareCalibrationJson({
      z: 1,
      nested: { b: 2, a: 1 },
      ignored: undefined,
    })).toBe('{"nested":{"a":1,"b":2},"z":1}');
    expect(canonicalHardwareCalibrationJson({
      nested: { a: 1, b: 2 },
      z: 1,
    })).toBe('{"nested":{"a":1,"b":2},"z":1}');
    expect(canonicalHardwareCalibrationJson({
      schemaVersion: HARDWARE_CALIBRATION_REPORT_SCHEMA,
      reportDigestSha256: "f".repeat(64),
      generatedAt: "2026-07-26T00:00:00.000Z",
    })).not.toContain("reportDigestSha256");

    const validation = validateHardwareCalibrationReport({
      schemaVersion: "future",
      generatedAt: "not-a-date",
      cacheState: "lukewarm",
      stages: [{
        status: "completed",
      }],
    });
    expect(validation.valid).toBe(false);
    expect(validation.errors).toEqual(expect.arrayContaining([
      expect.stringContaining("schemaVersion"),
      expect.stringContaining("generatedAt"),
      expect.stringContaining("cacheState"),
      expect.stringContaining("hardwareProfile"),
      expect.stringContaining("wallTimeMs"),
    ]));
  });
});

describe("M0 正式硬件基线资格", () => {
  function buildRepeatedBaselineReport(repetitions: number) {
    const repeatedStages = Array.from(
      { length: repetitions },
      () => [
        {
          stage: "disk_read" as const,
          status: "completed" as const,
          cacheState: "hot" as const,
          wallTimeMs: 100,
          bytesProcessed: 100_000_000,
        },
        {
          stage: "disk_write" as const,
          status: "completed" as const,
          cacheState: "hot" as const,
          wallTimeMs: 200,
          bytesProcessed: 100_000_000,
        },
        {
          stage: "ffmpeg_decode_software" as const,
          status: "completed" as const,
          cacheState: "hot" as const,
          metricKey: "hevc:10bit:software",
          wallTimeMs: 1_000,
          mediaDurationSec: 10,
          megaPixelsProcessed: 1_000,
        },
        {
          stage: "ffmpeg_encode_proxy" as const,
          status: "completed" as const,
          cacheState: "hot" as const,
          metricKey: "h264:720p:software:veryfast",
          wallTimeMs: 2_000,
          mediaDurationSec: 10,
          megaPixelsProcessed: 400,
        },
      ],
    ).flat();
    const report = buildHardwareCalibrationReport({
      generatedAt: "2026-07-26T00:00:00.000Z",
      dryRun: false,
      cacheState: "hot",
      cacheControl: "prewarmed_verified",
      environment,
      hardware,
      mediaWorkload: buildMediaWorkloadFingerprint({
        durationSec: 60,
        sizeBytes: 1_000_000_000,
        width: 3840,
        height: 2160,
        fps: 60,
        codec: "hevc",
        bitDepth: 10,
        hasAudio: true,
        audioChannels: 2,
      }, {
        storageClass: "local_ssd",
      }),
      stages: repeatedStages,
    });
    report.hardwareProfile.llmPrefillTokensPerSec = 120;
    report.hardwareProfile.llmDecodeTokensPerSec = 40;
    report.baselineEligibility = evaluateHardwareCalibrationBaseline(report);
    return report;
  }

  it("结构合法的零测量或 declared-only 报告不会被当成正式基线", () => {
    expect(effectiveCalibrationCacheState("cold", "declared_only")).toBe(
      "unknown",
    );
    expect(effectiveCalibrationCacheState(
      "cold",
      "os_cache_drop_verified",
    )).toBe("cold");

    const report = buildHardwareCalibrationReport({
      generatedAt: "2026-07-26T00:00:00.000Z",
      dryRun: false,
      cacheState: "cold",
      cacheControl: "declared_only",
      environment,
      hardware,
      stages: [],
    });

    expect(validateHardwareCalibrationReport(report).valid).toBe(true);
    expect(report.baselineEligibility).toMatchObject({
      eligible: false,
      completedRepetitions: {
        disk_read: 0,
        disk_write: 0,
        ffmpeg_decode_software: 0,
        ffmpeg_encode_proxy: 0,
      },
    });
    expect(report.baselineEligibility?.reasons).toEqual(
      expect.arrayContaining([
        expect.stringContaining("cold 基线"),
        expect.stringContaining("仅为操作者声明"),
        expect.stringContaining("disk_read"),
      ]),
    );
    expect(validateHardwareCalibrationReport(report, {
      requireBaselineEligible: true,
    })).toMatchObject({
      valid: false,
      errors: expect.arrayContaining([
        expect.stringContaining("正式基线不合格"),
      ]),
    });
  });

  it("正式基线要求每个关键指标至少三次同配置实测", () => {
    const twice = buildRepeatedBaselineReport(2);
    expect(evaluateHardwareCalibrationBaseline(twice)).toMatchObject({
      eligible: false,
      minimumRepetitions: 3,
      completedRepetitions: {
        disk_read: 2,
        disk_write: 2,
        ffmpeg_decode_software: 2,
        ffmpeg_encode_proxy: 2,
      },
    });

    const threeTimes = buildRepeatedBaselineReport(3);
    expect(evaluateHardwareCalibrationBaseline(threeTimes)).toMatchObject({
      eligible: true,
      minimumRepetitions: 3,
    });
    expect(validateHardwareCalibrationReport(threeTimes, {
      requireBaselineEligible: true,
    })).toMatchObject({
      valid: true,
      errors: [],
    });
  });
});
