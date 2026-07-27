import { describe, expect, it } from "vitest";
import type { PersonAppearance } from "../src/types";
import {
  buildIdentityGroundTruthFromDataset,
  validateVlogEvaluationDataset,
  type VlogEvaluationDatasetManifest,
  type VlogEvaluationMediaProbe,
  type VlogEvaluationMaterial,
} from "../electron/editing/vlog-evaluation-dataset";
import {
  parseVlogEvaluationDatasetArgs,
  probeVlogEvaluationMaterial,
} from "../scripts/validate-vlog-evaluation-dataset";

function material(
  index: number,
  patch: Partial<VlogEvaluationMaterial> = {},
): VlogEvaluationMaterial {
  return {
    key: `material-${index}`,
    file: index === 1
      ? "中文 素材/周末 01.mp4"
      : `素材/material-${index}.mp4`,
    durationSec: 60,
    orientation: index <= 5 ? "landscape" : "portrait",
    eventKey: index <= 5 ? "weekend-camp" : `event-${index}`,
    shotRoles: [
      ["wide", "person", "action", "detail", "reaction"][index - 1]
        || "action",
    ] as VlogEvaluationMaterial["shotRoles"],
    traits: ({
      1: ["blurry", "multi_person"],
      2: ["shaky", "back_view"],
      3: ["duplicate", "occlusion"],
      4: ["silent", "lookalike_negative"],
      5: ["noisy", "voice_over"],
    } as Record<number, VlogEvaluationMaterial["traits"]>)[index] || [],
    identities: index <= 3
      ? [{
        id: `owner-${index}`,
        personKey: "owner",
        startSec: 5,
        endSec: 20,
        ...(index === 1
          ? { focusBounds: { x: 0.1, y: 0.15, width: 0.2, height: 0.3 } }
          : {}),
        conditions: [(["outfit_change", "side_face", "lighting_change"] as const)[index - 1]],
      }]
      : index <= 5
        ? [{
          id: `friend-${index}`,
          personKey: "friend",
          startSec: 10,
          endSec: 25,
        }]
        : [],
    ...patch,
  };
}

function manifest(): VlogEvaluationDatasetManifest {
  return {
    version: 1,
    id: "weekend-vlog-real-v1",
    title: "周末生活记录固定集",
    materials: Array.from({ length: 10 }, (_, index) => material(index + 1)),
  };
}

function probes(
  value: VlogEvaluationDatasetManifest,
): VlogEvaluationMediaProbe[] {
  return value.materials.map((item) => ({
    materialKey: item.key,
    absolutePath: `/fixtures/${item.file}`,
    exists: true,
    durationSec: item.durationSec,
    width: item.orientation === "landscape" ? 1920 : 1080,
    height: item.orientation === "landscape" ? 1080 : 1920,
    hasAudio: !item.traits.includes("silent"),
  }));
}

describe("Vlog 真人固定素材集", () => {
  it("数据集 CLI 拒绝拼错选项和额外 positional", () => {
    expect(() => parseVlogEvaluationDatasetArgs([
      "manifest.json",
      "--verfiy-sha256",
    ])).toThrow("未知选项");
    expect(() => parseVlogEvaluationDatasetArgs([
      "one.json",
      "two.json",
    ])).toThrow("只能提供一个");
  });

  it("校验素材数量、总时长、路径、横竖屏、负样本和跨素材人物覆盖", () => {
    const value = manifest();
    const report = validateVlogEvaluationDataset(
      value,
      probes(value),
      { requireFileProbes: true },
    );

    expect(report).toMatchObject({
      valid: true,
      datasetId: "weekend-vlog-real-v1",
      profile: "full_vlog",
      stats: {
        materialCount: 10,
        probedMaterialCount: 10,
        totalDurationSec: 600,
        landscapeCount: 5,
        portraitCount: 5,
        identityLabelCount: 5,
        personCount: 2,
        crossVideoPersonCount: 1,
      },
      issues: [],
    });
  });

  it("identity_bootstrap 只放宽叙事覆盖，不放宽人物真值门槛", () => {
    const value = manifest();
    value.id = "identity-real-v1";
    value.profile = "identity_bootstrap";
    value.materials = value.materials.map((item) => ({
      ...item,
      orientation: "portrait",
      eventKey: undefined,
      shotRoles: ["person"],
      traits: [],
    }));
    const report = validateVlogEvaluationDataset(
      value,
      probes(value),
      { requireFileProbes: true },
    );

    expect(report).toMatchObject({
      valid: true,
      datasetId: "identity-real-v1",
      profile: "identity_bootstrap",
      stats: {
        portraitCount: 10,
        landscapeCount: 0,
        personCount: 2,
        crossVideoPersonCount: 1,
      },
      issues: [],
    });

    value.materials.forEach((item) => {
      item.identities = item.identities.filter((label) =>
        label.personKey !== "friend");
    });
    const missingNegative = validateVlogEvaluationDataset(
      value,
      probes(value),
      { requireFileProbes: true },
    );
    expect(missingNegative.valid).toBe(false);
    expect(missingNegative.issues).toContainEqual(expect.objectContaining({
      code: "IDENTITY_NEGATIVE_PERSON_MISSING",
    }));
  });

  it("正式基线可强制冻结工作量、存储类型和媒体 digest", () => {
    const value = manifest();
    value.materials = value.materials.map((item, index) => ({
      ...item,
      workload: {
        sizeBytes: 125_000_000,
        averageBitrateMbps: 16.667,
        width: item.orientation === "landscape" ? 1920 : 1080,
        height: item.orientation === "landscape" ? 1080 : 1920,
        fps: 30,
        codec: "h264",
        bitDepth: 8,
        audioChannels: 2,
        storageClass: "local_ssd",
      },
      sha256: (index + 1).toString(16).padStart(64, "0"),
    }));
    const measured = probes(value).map((probe, index) => ({
      ...probe,
      sizeBytes: value.materials[index].workload?.sizeBytes,
      averageBitrateMbps:
        value.materials[index].workload?.averageBitrateMbps,
      fps: value.materials[index].workload?.fps,
      codec: value.materials[index].workload?.codec,
      bitDepth: value.materials[index].workload?.bitDepth,
      audioChannels: value.materials[index].workload?.audioChannels,
      sha256: value.materials[index].sha256,
    }));

    const report = validateVlogEvaluationDataset(value, measured, {
      requireFileProbes: true,
      requireMediaWorkload: true,
      requireMaterialSha256: true,
    });

    expect(report.valid).toBe(true);
    expect(report.stats).toMatchObject({
      workloadMaterialCount: 10,
      digestedMaterialCount: 10,
      declaredTotalBytes: 1_250_000_000,
      storageClassCounts: { local_ssd: 10 },
    });

    value.materials[0].workload = {
      ...value.materials[0].workload!,
      codec: "hevc",
      storageClass: "network",
    };
    value.materials[0].sha256 = "f".repeat(64);
    const changed = validateVlogEvaluationDataset(value, measured, {
      requireFileProbes: true,
      requireMediaWorkload: true,
      requireMaterialSha256: true,
    });
    const codes = new Set(changed.issues.map((issue) => issue.code));

    expect(changed.valid).toBe(false);
    expect(codes.has("MATERIAL_WORKLOAD_CODEC_MISMATCH")).toBe(true);
    expect(codes.has("MATERIAL_SHA256_MISMATCH")).toBe(true);
  });

  it("正式探测即使进程成功，也拒绝无视频流或缺少关键解码字段", () => {
    const value = manifest();
    value.materials = value.materials.map((item) => ({
      ...item,
      workload: {
        sizeBytes: 125_000_000,
        averageBitrateMbps: 16.667,
        width: item.orientation === "landscape" ? 1920 : 1080,
        height: item.orientation === "landscape" ? 1080 : 1920,
        fps: 30,
        codec: "h264",
        bitDepth: 8,
        storageClass: "local_ssd",
      },
    }));
    const measured = probes(value);
    measured[0] = {
      ...measured[0],
      width: undefined,
      height: undefined,
    };

    const report = validateVlogEvaluationDataset(value, measured, {
      requireFileProbes: true,
      requireMediaWorkload: true,
    });
    const codes = new Set(report.issues.map((issue) => issue.code));

    expect(report.valid).toBe(false);
    expect(codes.has("MEDIA_VIDEO_STREAM_MISSING")).toBe(true);
    expect(codes.has("MEDIA_PROBE_FPS_MISSING")).toBe(true);
    expect(codes.has("MEDIA_PROBE_CODEC_MISSING")).toBe(true);
    expect(codes.has("MEDIA_PROBE_BIT_DEPTH_MISSING")).toBe(true);
  });

  it("拒绝 Windows UNC、根路径、盘符相对路径和 ADS 路径", () => {
    const unsafePaths = [
      String.raw`\\server\share\clip.mp4`,
      String.raw`\rooted\clip.mp4`,
      String.raw`C:relative\clip.mp4`,
      String.raw`素材\clip.mp4:preview`,
      "//server/share/clip.mp4",
      "素材/./clip.mp4",
      "素材//clip.mp4",
      "素材/clip.mp4.",
      "素材/clip.mp4 ",
      "素材./clip.mp4",
      "素材/NUL.mp4",
      "素材/clip?.mp4",
    ];

    for (const unsafePath of unsafePaths) {
      const value = manifest();
      value.materials[0].file = unsafePath;
      const report = validateVlogEvaluationDataset(
        value,
        probes(value),
        { requireFileProbes: true },
      );

      expect(
        report.issues.some((issue) =>
          issue.code === "MATERIAL_PATH_UNSAFE"
          && issue.materialKey === "material-1"),
        unsafePath,
      ).toBe(true);
    }
  });

  it("probe 在文件系统访问前拒绝 Windows 非便携别名", async () => {
    const probe = await probeVlogEvaluationMaterial(
      material(1, { file: "素材/clip.mp4." }),
      process.cwd(),
      true,
    );

    expect(probe).toMatchObject({
      materialKey: "material-1",
      exists: false,
      error: "路径不安全，未执行 ffprobe",
    });
  });

  it("缺少真实文件、必要负样本和跨素材人物时明确失败", () => {
    const value: VlogEvaluationDatasetManifest = {
      version: 1,
      id: "incomplete",
      materials: [material(1, {
        file: "../outside.mp4",
        traits: [],
        identities: [],
      })],
    };
    const report = validateVlogEvaluationDataset(
      value,
      [{
        materialKey: "material-1",
        absolutePath: "/outside.mp4",
        exists: false,
      }],
      { requireFileProbes: true },
    );
    const codes = new Set(report.issues.map((issue) => issue.code));

    expect(report.valid).toBe(false);
    expect(codes.has("MATERIAL_COUNT_OUT_OF_RANGE")).toBe(true);
    expect(codes.has("MATERIAL_PATH_UNSAFE")).toBe(true);
    expect(codes.has("MEDIA_FILE_MISSING")).toBe(true);
    expect(codes.has("REQUIRED_TRAIT_MISSING")).toBe(true);
    expect(codes.has("CROSS_VIDEO_PERSON_MISSING")).toBe(true);
  });

  it("按素材映射和时间重叠生成身份真值，缺失检测保持可计入召回", () => {
    const value = manifest();
    value.materials = value.materials.slice(0, 3);
    const appearances: PersonAppearance[] = [
      {
        id: "appearance-decoy",
        videoId: "video-1",
        trackId: "track-decoy",
        personId: "predicted-friend",
        startSec: 3,
        endSec: 22,
        confidence: 0.99,
        identityConfidence: 0.99,
        focusBounds: { x: 0.7, y: 0.15, width: 0.2, height: 0.3 },
        source: "face_track",
      },
      {
        id: "appearance-1",
        videoId: "video-1",
        trackId: "track-1",
        personId: "predicted-owner",
        startSec: 4,
        endSec: 21,
        confidence: 0.98,
        identityConfidence: 0.94,
        focusBounds: { x: 0.1, y: 0.15, width: 0.2, height: 0.3 },
        source: "face_track",
      },
      {
        id: "appearance-2",
        videoId: "video-2",
        trackId: "track-2",
        personId: "predicted-owner",
        startSec: 7,
        endSec: 18,
        confidence: 0.96,
        identityConfidence: 0.92,
        source: "face_track",
      },
    ];

    const result = buildIdentityGroundTruthFromDataset({
      manifest: value,
      appearances,
      videoIdByMaterialKey: {
        "material-1": "video-1",
        "material-2": "video-2",
        "material-3": "video-3",
      },
    });

    expect(result.items).toEqual([
      {
        appearanceId: "appearance-1",
        videoId: "video-1",
        expectedPersonKey: "owner",
        predictedPersonId: "predicted-owner",
      },
      {
        appearanceId: "appearance-2",
        videoId: "video-2",
        expectedPersonKey: "owner",
        predictedPersonId: "predicted-owner",
      },
      {
        appearanceId: "missing:material-3:owner-3",
        videoId: "video-3",
        expectedPersonKey: "owner",
      },
    ]);
    expect(result.unmappedMaterialKeys).toEqual([]);
    expect(result.unmatchedLabelIds).toEqual(["material-3:owner-3"]);
  });
});
