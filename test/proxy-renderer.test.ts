import { execFile } from "node:child_process";
import * as fs from "node:fs/promises";
import { createRequire } from "node:module";
import * as os from "node:os";
import * as path from "node:path";
import { promisify } from "node:util";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { EditPlan, VideoClip } from "../src/types";
import {
  buildProxyAssemblyArgs,
  buildAudioMixArgs,
  buildProxyFinalizeArgs,
  buildProxySegmentArgs,
  collectProxyCaptions,
  collectProxyWarnings,
  finalVideoSpecForCanvas,
  preflightEditPlanProxy,
  PROXY_RENDERER_ID,
  PROXY_RENDERER_VERSION,
  proxyVideoSpecForCanvas,
  renderAttestationInputsFromProxyPreflight,
  renderEditPlanProxy,
  serializeAss,
  serializeSrt,
} from "../electron/editing/proxy-renderer";
import { validateEditPlan } from "../electron/editing/edit-plan-validator";
import { createRenderAttestationRequest } from "../electron/editorial/render-attestation";
import {
  editorialMediaProbeAttestationDigest,
} from "../electron/editorial/editorial-evaluation-runner";
import {
  parseEditorialMediaProbeIdentity,
} from "../electron/editorial/media-probe-identity";

const execFileAsync = promisify(execFile);
const moduleRequire = createRequire(import.meta.url);
const ffmpegPath = (
  moduleRequire("@ffmpeg-installer/ffmpeg") as { path: string }
).path;
const ffprobePath = (
  moduleRequire("ffprobe-static") as { path: string }
).path;

function clip(patch: Partial<VideoClip> = {}): VideoClip {
  return {
    id: "clip-1",
    shotId: "shot-1",
    videoId: "video-1",
    sourcePath: "/素材/周末 01.mp4",
    sourceInUs: 1_000_000,
    sourceOutUs: 5_000_000,
    timelineInUs: 0,
    speed: 1,
    volume: 0.8,
    selectionReason: "开场",
    confidence: 0.9,
    ...patch,
  };
}

function plan(patch: Partial<EditPlan> = {}): EditPlan {
  return {
    id: "plan-1",
    version: 1,
    sessionId: "session-1",
    status: "validated",
    canvas: { width: 1080, height: 1920, fps: 30 },
    targetDurationUs: 8_000_000,
    actualDurationUs: 8_000_000,
    tracks: [{
      id: "video-track",
      kind: "video",
      items: [
        clip({
          evidence: {
            subtitleSegments: [
              { startUs: 1_500_000, endUs: 2_500_000, text: "第一句" },
              { startUs: 4_500_000, endUs: 6_000_000, text: "越界会裁掉" },
            ],
          },
        }),
        clip({
          id: "clip-2",
          shotId: "shot-2",
          sourceInUs: 10_000_000,
          sourceOutUs: 14_000_000,
          timelineInUs: 4_000_000,
          evidence: {
            subtitleSegments: [
              { startUs: 10_200_000, endUs: 11_200_000, text: "第二句" },
            ],
          },
        }),
      ],
    }],
    transitions: [{
      id: "transition-1",
      fromClipId: "clip-1",
      toClipId: "clip-2",
      type: "cut",
      durationUs: 0,
    }],
    provenance: {
      goal: "周末 Vlog",
      genre: "vlog",
      methodologyIds: [],
      generatedAt: 1,
    },
    validation: { valid: true, warnings: [], errors: [] },
    ...patch,
  };
}

function attestedPlan(sourcePath: string): EditPlan {
  const current = plan({
    id: "attested-plan",
    canvas: { width: 64, height: 64, fps: 25 },
    targetDurationUs: 500_000,
    actualDurationUs: 500_000,
    transitions: [],
  });
  const video = current.tracks[0];
  if (video.kind !== "video") throw new Error("fixture");
  video.items = [clip({
    id: "attested-clip",
    shotId: "attested-shot",
    videoId: "source-a",
    sourcePath,
    sourceInUs: 0,
    sourceOutUs: 500_000,
    timelineInUs: 0,
    volume: 1,
    evidence: undefined,
  })];
  return current;
}

function withMediaContentBindings(
  currentPlan: EditPlan,
  mediaContentBindings: Record<string, string>,
): EditPlan {
  const current = structuredClone(currentPlan);
  const inventoryDigest = "c".repeat(64);
  current.provenance.usefulContent = {
    inventoryDigest,
    retention: {
      inventoryDigest,
      minimumRecall: 0.8,
      uniqueUsefulDurationUs: 500_000,
      retainedUsefulDurationUs: 500_000,
      usefulContentRecall: 1,
      usefulUnitCount: 1,
      coveredUsefulUnitCount: 1,
      usefulCountRecall: 1,
      planVideoDurationUs: 500_000,
      wasteRatio: 0,
      duplicateWasteRatio: 0,
      requiredUsefulDurationUs: 500_000,
      feasibleAtTargetDuration: true,
      passed: true,
    },
    mediaContentBindings,
  };
  return current;
}

describe("受证明代理渲染 preflight", () => {
  let root = "";
  let sourcePath = "";
  let excludedSourcePath = "";
  let currentPlan: EditPlan;
  let preflight: Awaited<ReturnType<typeof preflightEditPlanProxy>>;

  beforeAll(async () => {
    root = await fs.mkdtemp(
      path.join(os.tmpdir(), "clipiq-proxy-preflight-"),
    );
    sourcePath = path.join(root, "source.mp4");
    await execFileAsync(ffmpegPath, [
      "-y",
      "-f", "lavfi",
      "-i", "color=c=blue:s=64x64:r=25",
      "-f", "lavfi",
      "-i", "sine=frequency=1000:sample_rate=48000",
      "-t", "0.6",
      "-c:v", "libx264",
      "-pix_fmt", "yuv420p",
      "-c:a", "aac",
      sourcePath,
    ], { windowsHide: true });
    excludedSourcePath = path.join(root, "excluded-source.mp4");
    await execFileAsync(ffmpegPath, [
      "-y",
      "-f", "lavfi",
      "-i", "color=c=red:s=64x64:r=25",
      "-f", "lavfi",
      "-i", "sine=frequency=800:sample_rate=48000",
      "-t", "0.7",
      "-c:v", "libx264",
      "-pix_fmt", "yuv420p",
      "-c:a", "aac",
      excludedSourcePath,
    ], { windowsHide: true });
    currentPlan = attestedPlan(sourcePath);
    preflight = await preflightEditPlanProxy(currentPlan, {
      ffprobePath,
      quality: "final",
      subtitleMode: "none",
    });
  }, 30_000);

  afterAll(async () => {
    if (root) await fs.rm(root, { recursive: true, force: true });
  });

  it("在 FFmpeg 渲染前即可构造完整 render attestation request", () => {
    const request = createRenderAttestationRequest({
      requestId: "proxy-preflight-request",
      requestedAt: "2026-07-26T01:00:00.000Z",
      executor: {
        executorId: "fixture-render-executor",
        executorVersion: "fixture",
        buildSha256: "a".repeat(64),
        configurationSha256: "b".repeat(64),
      },
      inputs: renderAttestationInputsFromProxyPreflight(preflight),
    });

    expect(request.inputs).toEqual({
      plan: preflight.plan,
      render: preflight.render,
      sources: preflight.sources,
    });
    expect(preflight.sources).toEqual([
      expect.objectContaining({
        sourceId: "source-a",
        mediaSha256: expect.stringMatching(/^[a-f0-9]{64}$/),
        bytes: expect.any(Number),
        ffprobeDigestSha256: expect.stringMatching(/^[a-f0-9]{64}$/),
      }),
    ]);
    expect(Object.isFrozen(preflight)).toBe(true);
  });

  it("Runner probe 与 renderer preflight 使用同一稳定 FFprobe 身份", async () => {
    const { stdout } = await execFileAsync(ffprobePath, [
      "-v", "error",
      "-show_streams",
      "-show_format",
      "-of", "json",
      sourcePath,
    ], { windowsHide: true });
    const stat = await fs.stat(sourcePath);
    const probeIdentity = parseEditorialMediaProbeIdentity(
      JSON.parse(stdout),
      stat.size,
    );
    const runnerDigest = editorialMediaProbeAttestationDigest({
      materialKey: "source-a",
      absolutePath: sourcePath,
      exists: true,
      ...probeIdentity,
      sha256: preflight.sources[0].mediaSha256,
    });

    expect(runnerDigest).toBe(preflight.sources[0].ffprobeDigestSha256);
  });

  it("将 Planner 排除的冻结 source 纳入 request 并在 render 前重测", async () => {
    const measuredSources = await preflightEditPlanProxy(currentPlan, {
      ffprobePath,
      quality: "final",
      subtitleMode: "none",
      requiredSourceBindings: {
        "source-a": sourcePath,
        "source-excluded": excludedSourcePath,
      },
    });
    const boundPlan = withMediaContentBindings(
      currentPlan,
      Object.fromEntries(measuredSources.sources.map((source) => [
        source.sourceId,
        source.mediaSha256,
      ])),
    );
    const completePreflight = await preflightEditPlanProxy(boundPlan, {
      ffprobePath,
      quality: "final",
      subtitleMode: "none",
      requiredSourceBindings: {
        "source-a": sourcePath,
        "source-excluded": excludedSourcePath,
      },
    });
    const request = createRenderAttestationRequest({
      requestId: "proxy-complete-source-request",
      requestedAt: "2026-07-26T01:00:00.000Z",
      executor: {
        executorId: "fixture-render-executor",
        executorVersion: "fixture",
        buildSha256: "a".repeat(64),
        configurationSha256: "b".repeat(64),
      },
      inputs: renderAttestationInputsFromProxyPreflight(completePreflight),
    });

    expect(completePreflight.sourceBindings).toEqual({
      "source-a": sourcePath,
      "source-excluded": excludedSourcePath,
    });
    expect(request.inputs.sources.map((source) => source.sourceId)).toEqual([
      "source-a",
      "source-excluded",
    ]);

    const original = await fs.readFile(excludedSourcePath);
    await fs.appendFile(excludedSourcePath, Buffer.from([0]));
    try {
      await expect(renderEditPlanProxy(boundPlan, {
        ffmpegPath,
        ffprobePath,
        outputRoot: path.join(root, "excluded-drift-output"),
        cacheRoot: path.join(root, "excluded-drift-cache"),
        quality: "final",
        subtitleMode: "none",
        attestedPreflight: completePreflight,
      })).rejects.toThrow(
        /source-excluded.*SHA-256|preflight.*source SHA\/bytes\/FFprobe/,
      );
    } finally {
      await fs.writeFile(excludedSourcePath, original);
    }
  }, 30_000);

  it("required sourceId 与 EditPlan 指向不同路径时 fail-closed", async () => {
    await expect(preflightEditPlanProxy(currentPlan, {
      ffprobePath,
      quality: "final",
      subtitleMode: "none",
      requiredSourceBindings: {
        "source-a": excludedSourcePath,
      },
    })).rejects.toThrow(/requiredSourceBindings\.source-a.*路径冲突/);
  });

  it("已声明的 mediaContentBindings 必须精确匹配实测 video SHA", async () => {
    const measuredSha256 = preflight.sources[0].mediaSha256;
    await expect(preflightEditPlanProxy(
      withMediaContentBindings(currentPlan, {
        "source-a": measuredSha256 === "d".repeat(64)
          ? "e".repeat(64)
          : "d".repeat(64),
      }),
      {
        ffprobePath,
        quality: "final",
        subtitleMode: "none",
      },
    )).rejects.toThrow(/mediaContentBindings\.source-a.*SHA-256/);

    await expect(preflightEditPlanProxy(
      withMediaContentBindings(currentPlan, {}),
      {
        ffprobePath,
        quality: "final",
        subtitleMode: "none",
      },
    )).rejects.toThrow(/mediaContentBindings.*精确覆盖/);

    await expect(preflightEditPlanProxy(
      withMediaContentBindings(currentPlan, {
        "source-a": measuredSha256,
      }),
      {
        ffprobePath,
        quality: "final",
        subtitleMode: "none",
      },
    )).resolves.toMatchObject({
      sources: [{ sourceId: "source-a", mediaSha256: measuredSha256 }],
    });
  }, 30_000);

  it("final manifest 精确复用 request-time plan/render/source 身份", async () => {
    const manifest = await renderEditPlanProxy(currentPlan, {
      ffmpegPath,
      ffprobePath,
      outputRoot: path.join(root, "output"),
      cacheRoot: path.join(root, "cache"),
      quality: "final",
      subtitleMode: "none",
      attestedPreflight: preflight,
    });

    expect(manifest).toMatchObject({
      planDigest: preflight.plan.planSha256,
      renderDigest: preflight.render.renderDigestSha256,
      rendererId: PROXY_RENDERER_ID,
      rendererVersion: PROXY_RENDERER_VERSION,
      renderConfigurationSha256:
        preflight.render.configurationSha256,
      renderSourceIdentities: preflight.sources,
      subtitleMode: preflight.configuration.subtitleMode,
      quality: preflight.configuration.quality,
      width: preflight.configuration.width,
      height: preflight.configuration.height,
      fps: preflight.configuration.fps,
    });
  }, 30_000);

  it("plan 或 renderer configuration 漂移时 fail-closed", async () => {
    const changedPlan = structuredClone(currentPlan);
    const video = changedPlan.tracks[0];
    if (video.kind !== "video") throw new Error("fixture");
    video.items[0].selectionReason = "changed after request";

    await expect(renderEditPlanProxy(changedPlan, {
      ffmpegPath,
      ffprobePath,
      outputRoot: path.join(root, "plan-drift-output"),
      cacheRoot: path.join(root, "plan-drift-cache"),
      quality: "final",
      subtitleMode: "none",
      attestedPreflight: preflight,
    })).rejects.toThrow(/preflight.*EditPlan/);

    await expect(renderEditPlanProxy(currentPlan, {
      ffmpegPath,
      ffprobePath,
      outputRoot: path.join(root, "config-drift-output"),
      cacheRoot: path.join(root, "config-drift-cache"),
      quality: "final",
      subtitleMode: "external",
      attestedPreflight: preflight,
    })).rejects.toThrow(/preflight.*renderer\/configuration/);
  });

  it("源文件在 request 后发生字节漂移时 fail-closed", async () => {
    const original = await fs.readFile(sourcePath);
    const originalMetadata = await fs.stat(sourcePath);
    const changed = Buffer.from(original);
    changed[changed.length - 1] ^= 1;
    await fs.writeFile(sourcePath, changed);
    await fs.utimes(
      sourcePath,
      originalMetadata.atime,
      originalMetadata.mtime,
    );
    const changedMetadata = await fs.stat(sourcePath);
    expect(changedMetadata.size).toBe(originalMetadata.size);
    expect(Math.round(changedMetadata.mtimeMs))
      .toBe(Math.round(originalMetadata.mtimeMs));
    try {
      await expect(renderEditPlanProxy(currentPlan, {
        ffmpegPath,
        ffprobePath,
        outputRoot: path.join(root, "source-drift-output"),
        cacheRoot: path.join(root, "source-drift-cache"),
        quality: "final",
        subtitleMode: "none",
        attestedPreflight: preflight,
      })).rejects.toThrow(/preflight.*source SHA\/bytes\/FFprobe/);
    } finally {
      await fs.writeFile(sourcePath, original);
      await fs.utimes(
        sourcePath,
        originalMetadata.atime,
        originalMetadata.mtime,
      );
    }
  }, 30_000);
});

describe("FFmpeg 代理规格", () => {
  it("按画布方向生成 720p 固定偶数尺寸", () => {
    expect(proxyVideoSpecForCanvas({ width: 1080, height: 1920, fps: 29.97 })).toEqual(
      expect.objectContaining({ width: 720, height: 1280, fps: 30 }),
    );
    expect(proxyVideoSpecForCanvas({ width: 1920, height: 1080, fps: 60 })).toEqual(
      expect.objectContaining({ width: 1280, height: 720, fps: 60 }),
    );
    expect(proxyVideoSpecForCanvas({ width: 1000, height: 1000, fps: 120 })).toEqual(
      expect.objectContaining({ width: 720, height: 720, fps: 60 }),
    );
  });

  it("片段命令使用真实入出点、裁切、统一画布和恒定音轨", () => {
    const spec = proxyVideoSpecForCanvas({ width: 1080, height: 1920, fps: 30 });
    const args = buildProxySegmentArgs(
      clip({ crop: { x: 20, y: 30, width: 900, height: 1600 } }),
      "/cache/segment.mp4",
      spec,
      false,
    );
    expect(args).toEqual(expect.arrayContaining([
      "-ss", "1.000000",
      "-t", "4.000000",
      "-i", "/素材/周末 01.mp4",
      "-i", "anullsrc=channel_layout=stereo:sample_rate=48000",
      "-map_metadata", "-1",
      "-c:v", "libx264",
      "-c:a", "aac",
      "/cache/segment.mp4",
    ]));
    expect(args.filter((item) => item === "-t")).toHaveLength(3);
    expect(args[args.lastIndexOf("-t") + 1]).toBe("4.000000");
    const filters = args[args.indexOf("-filter_complex") + 1];
    expect(filters).toContain("crop=900:1600:20:30");
    expect(filters).toContain("split=2[bgsrc][fgsrc]");
    expect(filters).toContain(
      "[bgsrc]scale=720:1280:force_original_aspect_ratio=increase,crop=720:1280,gblur=sigma=28:steps=2",
    );
    expect(filters).toContain(
      "scale=trunc(iw*min(720/iw\\,1280/ih)/2)*2:trunc(ih*min(720/iw\\,1280/ih)/2)*2",
    );
    expect(filters).not.toContain("force_divisible_by");
    expect(filters).not.toContain("pad=720:1280");
    expect(filters).toContain("overlay=(W-w)/2:(H-h)/2");
    expect(filters).toContain("[1:a:0]");
  });

  it("正式导出保留画布分辨率并限制到 4K", () => {
    expect(finalVideoSpecForCanvas({ width: 1920, height: 1080, fps: 29.97 })).toEqual(
      expect.objectContaining({ width: 1920, height: 1080, fps: 30 }),
    );
    expect(finalVideoSpecForCanvas({ width: 1080, height: 1920, fps: 30 })).toEqual(
      expect.objectContaining({ width: 1080, height: 1920, fps: 30 }),
    );
    expect(finalVideoSpecForCanvas({ width: 7680, height: 4320, fps: 120 })).toEqual(
      expect.objectContaining({ width: 3840, height: 2160, fps: 60 }),
    );
  });

  it("最终输出统一响度且不重复编码画面", () => {
    const args = buildProxyFinalizeArgs(
      "/cache/input.mp4",
      "/cache/output.mp4",
      proxyVideoSpecForCanvas({ width: 1920, height: 1080, fps: 30 }),
    );
    expect(args).toEqual(expect.arrayContaining([
      "-c:v", "copy",
      "-af", "loudnorm=I=-16:TP=-1.5:LRA=11",
      "-c:a", "aac",
      "-ar", "48000",
      "-ac", "2",
    ]));
  });

  it("卡点轻微变速同时作用于画面和原声", () => {
    const spec = proxyVideoSpecForCanvas({ width: 1080, height: 1920, fps: 30 });
    const args = buildProxySegmentArgs(
      clip({ speed: 2_900_000 / 3_000_000 }),
      "/cache/beat-aligned.mp4",
      spec,
      true,
    );
    const filters = args[args.indexOf("-filter_complex") + 1];
    expect(filters).toContain("setpts=(PTS-STARTPTS)/0.966667");
    expect(filters).toContain("atempo=0.966667");
  });

  it("在拆分背景与前景前应用 3D LUT，并转义 Windows 路径", () => {
    const spec = proxyVideoSpecForCanvas({ width: 1920, height: 1080, fps: 30 });
    const args = buildProxySegmentArgs(
      clip(),
      "/cache/lut.mp4",
      spec,
      true,
      {
        kind: "cube_3d",
        sourcePath: "C:\\LUTs\\Log to Rec709.cube",
        name: "Log to Rec709.cube",
        size: 33,
        fileSize: 1024,
        mtimeMs: 1,
        sha256: "a".repeat(64),
      },
    );
    const filters = args[args.indexOf("-filter_complex") + 1];
    expect(filters).toContain(
      "lut3d=file='C\\:\\\\LUTs\\\\Log to Rec709.cube',split=2[bgsrc][fgsrc]",
    );
  });
});

describe("代理字幕", () => {
  it("把素材绝对时间精确换算为时间线时间，并裁在片段边界内", () => {
    const cues = collectProxyCaptions(plan());
    expect(cues).toEqual([
      expect.objectContaining({
        startUs: 500_000,
        endUs: 1_500_000,
        text: "第一句",
      }),
      expect.objectContaining({
        startUs: 3_500_000,
        endUs: 4_000_000,
        text: "越界会裁掉",
      }),
      expect.objectContaining({
        startUs: 4_200_000,
        endUs: 5_200_000,
        text: "第二句",
      }),
    ]);
    expect(serializeSrt(cues)).toContain("00:00:00,500 --> 00:00:01,500");
    expect(serializeSrt(cues)).toContain("第二句");
  });

  it("ASS 烧录字幕只给已标注关键词着色，外挂 SRT 保持纯文本", () => {
    const cues = [{
      id: "caption-highlight",
      startUs: 500_000,
      endUs: 1_500_000,
      text: "整理装备",
      styleId: "proxy-default",
      highlights: [{
        text: "装备",
        startOffset: 2,
        endOffset: 4,
        startUs: 900_000,
        endUs: 1_400_000,
        reason: "event_keyword" as const,
        confidence: 0.9,
      }],
    }];
    const ass = serializeAss(cues, { width: 720, height: 1280 });

    expect(ass).toContain(
      "Dialogue: 0,0:00:00.50,0:00:01.50,Default,,0,0,0,,整理{\\c&H00E5464F&\\b1}装备{\\r}",
    );
    expect(serializeSrt(cues)).toContain("整理装备");
    expect(serializeSrt(cues)).not.toContain("\\c&");
  });

  it("旧计划有词级时间但没有 highlights 时按镜头事件补齐", () => {
    const currentPlan = plan();
    const video = currentPlan.tracks[0];
    if (video.kind !== "video") throw new Error("fixture");
    video.items[0].evidence = {
      eventSummary: "人物整理露营装备",
    };
    currentPlan.tracks.push({
      id: "caption-track",
      kind: "caption",
      items: [{
        id: "caption-old",
        startUs: 200_000,
        endUs: 1_200_000,
        text: "先整理装备",
        styleId: "proxy-default",
        sourceClipId: video.items[0].id,
        wordTimings: [
          { text: "先", startUs: 200_000, endUs: 400_000 },
          { text: "整理装备", startUs: 400_000, endUs: 1_200_000 },
        ],
      }],
    });

    expect(collectProxyCaptions(currentPlan)[0].highlights).toEqual([
      expect.objectContaining({
        text: "整理装备",
        startOffset: 1,
        endOffset: 5,
        startUs: 400_000,
        endUs: 1_200_000,
      }),
    ]);
  });
});

describe("代理旁白降级", () => {
  it("文本旁白未合成时保留明确 warning，不阻断无旁白预览", () => {
    const currentPlan = plan();
    currentPlan.tracks.push({
      id: "audio-track",
      kind: "audio",
      items: [{
        id: "voiceover-1",
        kind: "voiceover",
        ttsText: "先把装备整理好",
        anchorClipId: "clip-1",
        timelineInUs: 0,
        sourceInUs: 0,
        sourceOutUs: 2_000_000,
        volume: 1,
      }],
    });

    expect(collectProxyWarnings(currentPlan)).toEqual([
      "有 1 段旁白尚未合成，代理预览已跳过。",
    ]);
  });
});

describe("多段 BGM 混音", () => {
  it("为每段音乐应用独立裁切、淡入淡出和时间线延迟", () => {
    const args = buildAudioMixArgs("/cache/base.mp4", [
      {
        id: "music-1",
        kind: "music",
        sourcePath: "/music/calm.wav",
        timelineInUs: 0,
        sourceInUs: 1_000_000,
        sourceOutUs: 5_000_000,
        volume: 0.18,
        fadeInUs: 400_000,
        fadeOutUs: 400_000,
      },
      {
        id: "music-2",
        kind: "music",
        sourcePath: "/music/upbeat.wav",
        timelineInUs: 4_000_000,
        sourceInUs: 0,
        sourceOutUs: 4_000_000,
        volume: 0.2,
        fadeInUs: 400_000,
        fadeOutUs: 400_000,
      },
    ], "/cache/mixed.mp4");
    const filters = args[args.indexOf("-filter_complex") + 1];

    expect(args).toEqual(expect.arrayContaining([
      "-i", "/music/calm.wav",
      "-i", "/music/upbeat.wav",
    ]));
    expect(filters).toContain(
      "[1:a]atrim=start=1.000000:duration=4.000000,asetpts=PTS-STARTPTS,volume=0.180000,afade=t=in:st=0:d=0.400000,afade=t=out:st=3.600000:d=0.400000,adelay=0|0[extra0]",
    );
    expect(filters).toContain("adelay=4000|4000[extra1]");
    expect(filters).toContain(
      "[basea][extra0][extra1]amix=inputs=3:duration=first:dropout_transition=0[mix]",
    );
  });
});

describe("代理时间线转场", () => {
  it("全硬切使用无重编码 concat 路径", () => {
    const currentPlan = plan();
    const clips = currentPlan.tracks[0];
    if (clips.kind !== "video") throw new Error("fixture");
    expect(buildProxyAssemblyArgs(
      ["/cache/a.mp4", "/cache/b.mp4"],
      clips.items,
      currentPlan.transitions,
      "/output.mp4",
      proxyVideoSpecForCanvas(currentPlan.canvas),
    )).toBeNull();
  });

  it("叠化生成 xfade 和 acrossfade，且不依赖 shell 转义", () => {
    const currentPlan = plan({
      transitions: [{
        id: "transition-1",
        fromClipId: "clip-1",
        toClipId: "clip-2",
        type: "dissolve",
        durationUs: 500_000,
      }],
    });
    const track = currentPlan.tracks[0];
    if (track.kind !== "video") throw new Error("fixture");
    track.items[1].timelineInUs = 3_500_000;
    track.items[0].evidence = undefined;
    track.items[1].evidence = undefined;
    currentPlan.actualDurationUs = 7_500_000;
    const args = buildProxyAssemblyArgs(
      ["/cache/a.mp4", "/cache/b.mp4"],
      track.items,
      currentPlan.transitions,
      "/output.mp4",
      proxyVideoSpecForCanvas(currentPlan.canvas),
    );
    expect(args).not.toBeNull();
    const filters = args?.[args.indexOf("-filter_complex") + 1] || "";
    expect(filters).toContain("xfade=transition=fade:duration=0.500000:offset=3.500000");
    expect(filters).toContain("acrossfade=d=0.500000");
    expect(args).toEqual(expect.arrayContaining(["-t", "7.500000"]));
    expect(validateEditPlan(currentPlan).valid).toBe(true);
  });

  it("拒绝没有对应转场的轨道空白和重叠", () => {
    const gapPlan = plan();
    const gapTrack = gapPlan.tracks[0];
    if (gapTrack.kind !== "video") throw new Error("fixture");
    gapTrack.items[1].timelineInUs = 4_500_000;
    gapPlan.actualDurationUs = 8_500_000;
    expect(validateEditPlan(gapPlan).errors.map((issue) => issue.code))
      .toContain("VIDEO_TRACK_GAP");

    const overlapPlan = plan();
    const overlapTrack = overlapPlan.tracks[0];
    if (overlapTrack.kind !== "video") throw new Error("fixture");
    overlapTrack.items[1].timelineInUs = 3_500_000;
    overlapPlan.actualDurationUs = 7_500_000;
    expect(validateEditPlan(overlapPlan).errors.map((issue) => issue.code))
      .toContain("VIDEO_TRACK_OVERLAP");
  });
});
