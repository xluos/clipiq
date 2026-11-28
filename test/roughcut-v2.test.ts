import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Shot } from "../src/types";
import {
  buildCandidateWindows,
  candidateIdForShotWindow,
  DEFAULT_CANDIDATE_WINDOW_MAX_DURATION_US,
} from "../electron/editing/candidate-windows";
import { compileEditPlan } from "../electron/editing/edit-plan-compiler";
import { validateEditPlan } from "../electron/editing/edit-plan-validator";
import {
  applyBoundaryGuardAndCompile,
  buildContactSheetArgs,
  buildDirectVideoProxyArgs,
  buildStoryStructurePrompt,
  computeEvenContactSheetTimestamps,
  mergeAdjacentSameSourceClips,
  packageSourceMedia,
  parseSilenceDetectOutput,
  runRoughCutV2,
  snapRangeToSpeechBoundaries,
  type AdapterCapabilities,
  type AdapterRequest,
  type AdapterResponse,
  type ModelStageClient,
  type RoughCutSourceVideo,
  type RunFfmpegFn,
} from "../electron/editing/v2";
import type { CompleteJsonFn as ProviderCompleteJsonFn } from "../electron/providers/types";
import {
  canUseRoughCutV2,
  registerRoughCutV2ProviderHandlers,
  resolveRoughCutV2Clients,
} from "../electron/ipc/roughcut-v2-handlers";

const tempDirs: string[] = [];

function createTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function makeShot(patch: Partial<Shot>): Shot {
  return {
    id: "shot-1",
    videoId: "video-1",
    assetProjectId: "video-1",
    shotIndex: 1,
    startSec: 0,
    endSec: 4,
    description: "测试镜头",
    usageTags: [],
    ...patch,
  };
}

function makeFakeFfmpeg(options: {
  failDrawtextOnce?: boolean;
  failHwEncoder?: boolean;
  silenceStderr?: string;
} = {}): { fn: RunFfmpegFn; calls: string[][] } {
  const calls: string[][] = [];
  let drawtextFailed = false;
  const fn: RunFfmpegFn = async (args, execOpts) => {
    if (execOpts?.signal?.aborted) {
      const err = new Error("Aborted");
      err.name = "AbortError";
      throw err;
    }
    calls.push(args);

    // Silence detection call
    if (args.includes("null")) {
      return {
        stdout: "",
        stderr: options.silenceStderr
          ?? "[silencedetect @ 0x1] silence_start: 1.25\n[silencedetect @ 0x1] silence_end: 2.10 | silence_duration: 0.85\n",
        exitCode: 0,
      };
    }

    // Hardware encoder failure simulation
    if (options.failHwEncoder && args.includes("h264_nvenc")) {
      return { stdout: "", stderr: "Cannot load nvcuda.dll", exitCode: 1 };
    }

    // Contact sheet drawtext failure simulation
    const vfIdx = args.indexOf("-vf");
    const vf = vfIdx >= 0 ? args[vfIdx + 1] : "";
    if (options.failDrawtextOnce && !drawtextFailed && vf.includes("drawtext")) {
      drawtextFailed = true;
      return { stdout: "", stderr: "No such filter: 'drawtext'", exitCode: 1 };
    }

    // Create output files on disk so cache & file existence work cleanly
    const outArg = args[args.length - 1];
    fs.mkdirSync(path.dirname(outArg), { recursive: true });
    if (outArg.includes("%03d")) {
      const framesIdx = args.indexOf("-frames:v");
      const count = framesIdx >= 0 ? Number(args[framesIdx + 1]) : 1;
      for (let i = 1; i <= count; i += 1) {
        const filePath = outArg.replace("%03d", String(i).padStart(3, "0"));
        fs.writeFileSync(filePath, Buffer.from([0xff, 0xd8, 0xff, 0xd9]));
      }
    } else {
      fs.writeFileSync(outArg, Buffer.from("fake-mp4-bytes"));
    }

    return { stdout: "", stderr: "", exitCode: 0 };
  };
  return { fn, calls };
}

describe("核心结构修复：candidate-windows 与 edit-plan-compiler", () => {
  it("DEFAULT_CANDIDATE_WINDOW_MAX_DURATION_US 提升至 30s，长镜头不再被机械切碎为 6s", () => {
    expect(DEFAULT_CANDIDATE_WINDOW_MAX_DURATION_US).toBe(30_000_000);
    const windows = buildCandidateWindows(
      "shot-20s",
      0,
      20_000_000,
      [{ startUs: 0, endUs: 20_000_000, visiblePeople: [], activeSpeakers: [] }],
    );
    expect(windows).toEqual([{
      candidateId: "shot-20s::0-20000000",
      startUs: 0,
      endUs: 20_000_000,
      boundaryReason: "shot",
    }]);
  });

  it("edit-plan-compiler 正确叠加 dissolve/fade 转场偏移并通过 validateEditPlan 零错误校验", () => {
    const shot1 = makeShot({ id: "shot-1", startSec: 0, endSec: 5 });
    const shot2 = makeShot({ id: "shot-2", shotIndex: 2, startSec: 5, endSec: 9 });
    const shot3 = makeShot({ id: "shot-3", shotIndex: 3, startSec: 10, endSec: 10.4 }); // 0.4s short clip -> clamp fade 350ms to 200ms
    const sources = [
      {
        candidateId: candidateIdForShotWindow("shot-1", 0, 5_000_000),
        shot: shot1,
        videoId: "video-1",
        sourcePath: "/videos/v1.mp4",
        sourceInUs: 0,
        sourceOutUs: 5_000_000,
      },
      {
        candidateId: candidateIdForShotWindow("shot-2", 5_000_000, 9_000_000),
        shot: shot2,
        videoId: "video-1",
        sourcePath: "/videos/v1.mp4",
        sourceInUs: 5_000_000,
        sourceOutUs: 9_000_000,
      },
      {
        candidateId: candidateIdForShotWindow("shot-3", 10_000_000, 10_400_000),
        shot: shot3,
        videoId: "video-1",
        sourcePath: "/videos/v1.mp4",
        sourceInUs: 10_000_000,
        sourceOutUs: 10_400_000,
      },
    ];

    const plan = compileEditPlan([
      { candidateId: sources[0].candidateId, shotId: "shot-1", intent: "开场", confidence: 0.9 },
      { candidateId: sources[1].candidateId, shotId: "shot-2", intent: "中段", confidence: 0.9, transition: "dissolve" },
      { candidateId: sources[2].candidateId, shotId: "shot-3", intent: "收尾", confidence: 0.9, transition: "fade" },
    ], sources, {
      planId: "plan-transitions",
      sessionId: "session-1",
      targetDurationUs: 8_950_000,
      targetDurationMode: "soft",
      canvas: { width: 1920, height: 1080, fps: 30 },
      goal: "测试叠化与淡入淡出转场",
      generatedAt: 1000,
      sourceExists: () => true,
    });

    expect(plan.validation.errors).toEqual([]);
    expect(plan.validation.valid).toBe(true);
    expect(plan.status).toBe("validated");

    const videoTrack = plan.tracks.find((t) => t.kind === "video");
    if (videoTrack?.kind !== "video") throw new Error("Expected video track");
    expect(videoTrack.items[0].timelineInUs).toBe(0);
    // clip 1 (5s) + dissolve 250ms -> clip 2 starts at 4.75s
    expect(videoTrack.items[1].timelineInUs).toBe(4_750_000);
    // clip 2 (4s) ends at 8.75s; clip 3 is 0.4s so fade 350ms clamps to 200ms -> clip 3 starts at 8.55s
    expect(videoTrack.items[2].timelineInUs).toBe(8_550_000);
    expect(plan.transitions[0]).toMatchObject({ type: "dissolve", durationUs: 250_000 });
    expect(plan.transitions[1]).toMatchObject({ type: "fade", durationUs: 200_000 });
    // actualDurationUs = 8_550_000 + 400_000 = 8_950_000
    expect(plan.actualDurationUs).toBe(8_950_000);
    expect(validateEditPlan(plan, { sourceExists: () => true }).errors).toEqual([]);
  });

  it("edit-plan-compiler 极短片段转场自动降级为 cut，且 soft 模式不砍掉末尾收尾镜头", () => {
    const shot1 = makeShot({ id: "shot-1", startSec: 0, endSec: 5 });
    const shot2 = makeShot({ id: "shot-2", shotIndex: 2, startSec: 5, endSec: 10 });
    const shot3 = makeShot({ id: "shot-3", shotIndex: 3, startSec: 10, endSec: 10.06 }); // 60ms -> half is 30ms < 50ms -> fallback to cut
    const sources = [
      {
        candidateId: candidateIdForShotWindow("shot-1", 0, 5_000_000),
        shot: shot1,
        videoId: "video-1",
        sourcePath: "/videos/v1.mp4",
        sourceInUs: 0,
        sourceOutUs: 5_000_000,
      },
      {
        candidateId: candidateIdForShotWindow("shot-2", 5_000_000, 10_000_000),
        shot: shot2,
        videoId: "video-1",
        sourcePath: "/videos/v1.mp4",
        sourceInUs: 5_000_000,
        sourceOutUs: 10_000_000,
      },
      {
        candidateId: candidateIdForShotWindow("shot-3", 10_000_000, 10_060_000),
        shot: shot3,
        videoId: "video-1",
        sourcePath: "/videos/v1.mp4",
        sourceInUs: 10_000_000,
        sourceOutUs: 10_060_000,
      },
    ];

    // Target duration is only 4s, but soft mode must retain all 3 clips including the ending!
    const plan = compileEditPlan([
      { candidateId: sources[0].candidateId, shotId: "shot-1", intent: "开场", confidence: 0.9 },
      { candidateId: sources[1].candidateId, shotId: "shot-2", intent: "主体", confidence: 0.9 },
      { candidateId: sources[2].candidateId, shotId: "shot-3", intent: "结尾", confidence: 0.9, transition: "dissolve" },
    ], sources, {
      planId: "plan-soft-mode",
      sessionId: "session-1",
      targetDurationUs: 4_000_000,
      targetDurationMode: "soft",
      canvas: { width: 1920, height: 1080, fps: 30 },
      goal: "保留完整结尾",
      generatedAt: 1000,
    });

    const videoTrack = plan.tracks.find((t) => t.kind === "video");
    if (videoTrack?.kind !== "video") throw new Error("Expected video track");
    expect(videoTrack.items).toHaveLength(3);
    expect(plan.transitions[1]).toMatchObject({ type: "cut", durationUs: 0 });
    expect(plan.validation.valid).toBe(true);
    expect(plan.validation.errors).toEqual([]);
    expect(plan.validation.warnings.map((w) => w.code)).toEqual(expect.arrayContaining([
      "TRANSITION_FALLBACK_TO_CUT",
      "TARGET_DURATION_SOFT_EXCEEDED",
    ]));
  });
});

describe("Rough-Cut v2 Media Packager", () => {
  it("direct_video 模式生成 360p/1.5fps/CRF32 代理，支持硬件编码失败回退 libx264 并命中缓存", async () => {
    const cacheDir = createTempDir("clipiq-v2-direct-");
    const { fn, calls } = makeFakeFfmpeg({ failHwEncoder: true });
    const video: RoughCutSourceVideo = {
      videoId: "v-direct",
      title: "山地骑行",
      sourcePath: "/mock/ride.mp4",
      durationSec: 45,
      fingerprint: { size: 123456, mtimeMs: 1000 },
    };

    const argsSample = buildDirectVideoProxyArgs({
      sourcePath: video.sourcePath,
      outputPath: "/tmp/out.mp4",
      encoder: "libx264",
    });
    expect(argsSample).toContain("-crf");
    expect(argsSample).toContain("32");
    expect(argsSample).toContain("-preset");
    expect(argsSample).toContain("ultrafast");
    expect(argsSample.join(" ")).toContain("fps=1.5");

    const first = await packageSourceMedia(video, {
      capabilities: { supportsDirectVideo: true },
      cacheDir,
      preferredEncoder: "h264_nvenc",
      runFfmpeg: fn,
    });
    expect(first.mode).toBe("direct_video");
    expect(first.fromCache).toBe(false);
    expect(first.proxyVideoPath).toBeTruthy();
    expect(first.silenceIntervals).toEqual([{ startSec: 1.25, endSec: 2.1, durationSec: 0.85 }]);
    // Called silencedetect + h264_nvenc (failed) + libx264 (succeeded) = 3 calls
    expect(calls).toHaveLength(3);

    const second = await packageSourceMedia(video, {
      capabilities: { supportsDirectVideo: true },
      cacheDir,
      preferredEncoder: "h264_nvenc",
      runFfmpeg: fn,
    });
    expect(second.fromCache).toBe(true);
    expect(calls).toHaveLength(3); // Zero additional FFmpeg calls on cache hit
  });

  it("contact_sheet 回退模式均匀覆盖整条视频头中尾（无前缀截断），并支持 drawtext 降级", async () => {
    const cacheDir = createTempDir("clipiq-v2-sheet-");
    const { fn } = makeFakeFfmpeg({ failDrawtextOnce: true });
    const video: RoughCutSourceVideo = {
      videoId: "v-sheet",
      title: "长访谈",
      sourcePath: "/mock/interview.mp4",
      durationSec: 120,
      fingerprint: { size: 999999, mtimeMs: 2000 },
    };

    const tsPlan = computeEvenContactSheetTimestamps(120);
    expect(tsPlan.sheetCount).toBe(3); // 120s -> 3 sheets * 6 frames = 18 frames
    expect(tsPlan.timestampsSec).toHaveLength(18);
    expect(tsPlan.timestampsSec[0]).toBeLessThan(10);
    expect(tsPlan.timestampsSec[tsPlan.timestampsSec.length - 1]).toBeGreaterThan(110);

    const built = buildContactSheetArgs({
      sourcePath: video.sourcePath,
      outputPattern: "/tmp/sheet-%03d.jpg",
      durationSec: 120,
    });
    expect(built.args.join(" ")).toContain("tile=3x2");
    expect(built.args.join(" ")).toContain("drawtext=");

    const packaged = await packageSourceMedia(video, {
      capabilities: { supportsDirectVideo: false },
      cacheDir,
      runFfmpeg: fn,
    });
    expect(packaged.mode).toBe("contact_sheet");
    expect(packaged.contactSheets).toHaveLength(3);
    expect(packaged.contactSheets![2].frameTimestampsSec.at(-1)).toBeGreaterThan(110);
  });

  it("parseSilenceDetectOutput 解析完整与末尾未闭合静音区间", () => {
    const stderr = [
      "[silencedetect @ 0x1] silence_start: 0.50",
      "[silencedetect @ 0x1] silence_end: 1.75 | silence_duration: 1.25",
      "[silencedetect @ 0x1] silence_start: 18.2",
    ].join("\n");
    expect(parseSilenceDetectOutput(stderr, 20)).toEqual([
      { startSec: 0.5, endSec: 1.75, durationSec: 1.25 },
      { startSec: 18.2, endSec: 20, durationSec: 1.8 },
    ]);
  });
});

describe("Rough-Cut v2 Boundary Guard：词级边界吸附与相邻片段合并", () => {
  it("将词中入出点在 ±0.6s 窗口内吸附到词边界，并合并间隔 <= 0.35s 的同源硬切片段", () => {
    const subtitles = [{
      startUs: 1_000_000,
      endUs: 4_200_000,
      text: "欢迎来到杭州。",
      words: [
        { text: "欢迎", startUs: 1_000_000, endUs: 1_800_000 },
        { text: "来到", startUs: 1_800_000, endUs: 2_600_000 },
        { text: "杭州。", startUs: 2_600_000, endUs: 3_600_000 },
      ],
    }];

    // Cut starts at 1.3s (inside "欢迎" 1.0..1.8) and ends at 3.2s (inside "杭州。" 2.6..3.6)
    const snapped = snapRangeToSpeechBoundaries({
      startUs: 1_300_000,
      endUs: 3_200_000,
      videoDurationUs: 10_000_000,
      subtitles,
      maxSnapWindowUs: 600_000,
      minClipDurationUs: 250_000,
    });
    expect(snapped.snappedStart).toBe(true);
    expect(snapped.snappedEnd).toBe(true);
    expect(snapped.startUs).toBe(1_000_000);
    expect(snapped.endUs).toBeGreaterThanOrEqual(3_600_000);
    expect(snapped.endUs).toBeLessThanOrEqual(3_820_000);

    // Adjacent same-source merge (gap = 0.25s <= 0.35s) vs dissolve (must NOT merge)
    const merged = mergeAdjacentSameSourceClips([
      {
        videoId: "v1",
        sourceInUs: 1_000_000,
        sourceOutUs: 4_000_000,
        intent: "前半段讲解",
        transition: "cut",
        speed: 1,
        volume: 1,
        confidence: 0.9,
      },
      {
        videoId: "v1",
        sourceInUs: 4_250_000,
        sourceOutUs: 9_000_000,
        intent: "后半段讲解",
        transition: "cut",
        speed: 1,
        volume: 1,
        confidence: 0.92,
      },
      {
        videoId: "v1",
        sourceInUs: 9_100_000,
        sourceOutUs: 12_000_000,
        intent: "情绪转折镜头",
        transition: "dissolve",
        speed: 1,
        volume: 1,
        confidence: 0.88,
      },
    ], 350_000);

    expect(merged.merged).toHaveLength(2);
    expect(merged.merged[0].sourceInUs).toBe(1_000_000);
    expect(merged.merged[0].sourceOutUs).toBe(9_000_000);
    expect(merged.merged[1].transition).toBe("dissolve");
    expect(merged.adjustments.some((a) => a.kind === "merged_adjacent")).toBe(true);
  });

  it("端到端 boundary-guard 保留 18s 长连续片段与自由入出点，dissolve/fade 校验零错误", () => {
    const sources: RoughCutSourceVideo[] = [
      {
        videoId: "v-explain",
        title: "深度讲解",
        sourcePath: "/videos/explain.mp4",
        durationSec: 25,
        width: 1920,
        height: 1080,
        transcriptSegments: [{
          startSec: 1.0,
          endSec: 19.5,
          text: "这段原理需要一口气讲完整，千万不要在六秒的地方切碎。",
          words: [
            { text: "这段原理", startSec: 1.0, endSec: 3.0 },
            { text: "需要一口气讲完整，", startSec: 3.0, endSec: 11.0 },
            { text: "千万不要在六秒的地方切碎。", startSec: 11.0, endSec: 19.5 },
          ],
        }],
      },
      {
        videoId: "v-broll",
        title: "日落收尾",
        sourcePath: "/videos/sunset.mp4",
        durationSec: 12,
        width: 1920,
        height: 1080,
      },
    ];

    const result = applyBoundaryGuardAndCompile({
      selections: [
        {
          videoId: "v-explain",
          startSec: 1.0,
          endSec: 19.5,
          intent: "完整保留 18.5s 核心讲解",
          transition: "cut",
          emotion: { tone: "warm", intensity: 0.6, confidence: 0.9, reason: "娓娓道来", source: "planner" },
        },
        {
          videoId: "v-broll",
          startSec: 4.2,
          endSec: 7.4,
          intent: "自由裁剪日落黄金三秒收尾",
          transition: "fade",
          captionText: "愿你也有属于自己的慢时光",
          emotion: { tone: "reflective", intensity: 0.7, confidence: 0.9, reason: "余韵收束", source: "planner" },
        },
      ],
    }, sources, {
      planId: "v2-plan-1",
      sessionId: "sess-1",
      goal: "做一个自然流畅的纪录短片",
      sourceExists: () => true,
    });

    expect(result.plan.validation.valid).toBe(true);
    expect(result.plan.validation.errors).toEqual([]);
    const videoTrack = result.plan.tracks.find((t) => t.kind === "video");
    if (videoTrack?.kind !== "video") throw new Error("Expected video track");
    expect(videoTrack.items).toHaveLength(2);
    // 18.5s continuous clip preserved intact!
    expect(videoTrack.items[0].sourceOutUs - videoTrack.items[0].sourceInUs).toBe(18_500_000);
    // Freeform [4.2, 7.4] trimmed accurately!
    expect(videoTrack.items[1].sourceInUs).toBe(4_200_000);
    expect(videoTrack.items[1].sourceOutUs).toBe(7_400_000);
    // Fade transition (350ms) shifts clip 2 timelineInUs to 18.5s - 0.35s = 18.15s
    expect(videoTrack.items[1].timelineInUs).toBe(18_150_000);
    expect(result.plan.transitions[0]).toMatchObject({ type: "fade", durationUs: 350_000 });
    expect(result.plan.actualDurationUs).toBe(18_150_000 + 3_200_000);
  });
});

describe("Rough-Cut v2 End-to-End Orchestrator", () => {
  it("支持 60 条素材全量进入 Step 3a（无 120/200 截断），Step 3b 只展开选中子集，并统计阶段耗时与 Token", async () => {
    const cacheDir = createTempDir("clipiq-v2-e2e-");
    const { fn: fakeFfmpeg } = makeFakeFfmpeg();

    const videos: RoughCutSourceVideo[] = Array.from({ length: 60 }, (_, idx) => ({
      videoId: `vid-${String(idx + 1).padStart(3, "0")}`,
      title: `素材 ${idx + 1}`,
      sourcePath: `/videos/vid-${idx + 1}.mp4`,
      durationSec: idx === 10 ? 22 : 12,
      width: 1920,
      height: 1080,
      fingerprint: { size: 1000 + idx, mtimeMs: 5000 + idx },
      transcriptSegments: idx === 10
        ? [{ startSec: 1, endSec: 18, text: "这是一个完整的十七秒连续讲述。" }]
        : undefined,
    }));

    const flashCapabilities: AdapterCapabilities = {
      supportsDirectVideo: true,
      supportsVision: true,
      supportsJsonSchema: true,
      supportsThinkingControl: true,
      defaultContextSize: 128_000,
      recommendedConcurrency: 8,
    };

    // Compile-time check: provider CompleteJsonFn is directly assignable to v2 CompleteJsonFn
    const providerCompatibleFlashFn: ProviderCompleteJsonFn = async <T = unknown>(
      req: AdapterRequest,
    ): Promise<AdapterResponse<T>> => {
      expect(req.parts.some((p) => p.type === "video_url")).toBe(true);
      const textPart = req.parts.find((p) => p.type === "text");
      const idMatch = textPart && textPart.type === "text"
        ? textPart.text.match(/素材 ID:\s*(\S+)/)
        : null;
      const vid = idMatch?.[1] || "vid-001";
      const isLong = vid === "vid-011";
      return {
        parsed: {
          summary: `${vid} 的自然画面与讲述`,
          sceneType: isLong ? "talking_head" : "scenery",
          usabilityScore: vid === "vid-059" ? 0.1 : 0.85,
          overallMood: "warm",
          usable: vid !== "vid-059",
          ...(vid === "vid-059" ? { skipReason: "画面剧烈抖动" } : {}),
          segments: isLong
            ? [{
                startSec: 1,
                endSec: 18,
                kind: "dialogue",
                summary: "完整 17 秒核心讲述",
                highlightScore: 0.95,
                keepRecommended: true,
                tags: ["core"],
              }]
            : [{
                startSec: 0,
                endSec: 10,
                kind: "broll",
                summary: "连贯空镜推进",
                highlightScore: 0.75,
                keepRecommended: true,
                tags: ["broll"],
              }],
        } as T,
        rawText: "{}",
        reasoningText: "",
        parsedSource: "content",
        usage: { promptTokens: 200, completionTokens: 80, totalTokens: 280 },
        model: "qwen-vl-flash",
        latencyMs: 5,
      };
    };

    const strongRequests: AdapterRequest[] = [];
    const strongClient: ModelStageClient = {
      providerId: "dashscope",
      model: "qwen3-max",
      capabilities: {
        supportsDirectVideo: false,
        supportsVision: false,
        supportsJsonSchema: true,
        supportsThinkingControl: true,
        defaultContextSize: 256_000,
        recommendedConcurrency: 2,
      },
      completeJson: async <T = unknown>(req: AdapterRequest): Promise<AdapterResponse<T>> => {
        strongRequests.push(req);
        const isStep3a = req.systemText.includes("步骤 3a：") && !req.systemText.includes("步骤 3b");
        if (isStep3a) {
          return {
            parsed: {
              narrativeArc: "从开场画面切入核心讲述，再以末条素材收尾。",
              chapters: [
                {
                  chapterId: "ch-1",
                  title: "开场与讲述",
                  purpose: "交代核心观点",
                  selectedVideoIds: ["vid-001", "vid-011"],
                  selectedSegmentIds: ["vid-001#seg-1", "vid-011#seg-1"],
                },
                {
                  chapterId: "ch-2",
                  title: "收尾",
                  purpose: "完整落幕",
                  selectedVideoIds: ["vid-060"],
                  selectedSegmentIds: ["vid-060#seg-1"],
                },
              ],
              selectedVideoIds: ["vid-001", "vid-011", "vid-060"],
              selectedSegmentIds: ["vid-001#seg-1", "vid-011#seg-1", "vid-060#seg-1"],
              droppedMaterials: [{ videoId: "vid-059", reason: "画面剧烈抖动" }],
            } as T,
            rawText: "{}",
            reasoningText: "",
            parsedSource: "content",
            usage: { promptTokens: 12000, completionTokens: 400, totalTokens: 12400 },
            model: "qwen3-max",
            latencyMs: 10,
          };
        }

        // Step 3b: freeform [startSec, endSec]
        return {
          parsed: {
            title: "六十素材精选粗剪",
            selections: [
              { videoId: "vid-001", startSec: 1.5, endSec: 4.5, intent: "开场引入", transition: "cut" },
              { videoId: "vid-011", startSec: 1.0, endSec: 18.0, intent: "保留 17s 完整讲述", transition: "dissolve" },
              { videoId: "vid-060", startSec: 2.0, endSec: 8.0, intent: "第 60 号素材结尾落幕", transition: "fade" },
            ],
          } as T,
          rawText: "{}",
          reasoningText: "",
          parsedSource: "content",
          usage: { promptTokens: 1800, completionTokens: 300, totalTokens: 2100 },
          model: "qwen3-max",
          latencyMs: 8,
        };
      },
    };

    const flashClient: ModelStageClient = {
      providerId: "dashscope",
      model: "qwen-vl-flash",
      capabilities: flashCapabilities,
      completeJson: providerCompatibleFlashFn,
    };

    const progressStages = new Set<string>();
    const result = await runRoughCutV2({
      planId: "e2e-60",
      sessionId: "session-60",
      goal: "把 60 条素材剪成有节奏的产品纪录片",
      stylePreset: "documentary",
      videos,
    }, {
      flashClient,
      strongClient,
      cacheDir,
      packagingOptions: { runFfmpeg: fakeFfmpeg },
      boundaryGuardOptions: { sourceExists: () => true },
      onProgress: (ev) => { progressStages.add(ev.stage); },
    });

    // All 5 stages executed & reported
    expect([...progressStages]).toEqual(expect.arrayContaining([
      "packaging",
      "understanding",
      "structure_planning",
      "clip_planning",
      "boundary_guard",
    ]));

    // Step 3a saw ALL 60 videos (zero truncation!)
    expect(strongRequests).toHaveLength(2);
    const step3aText = strongRequests[0].parts[0].type === "text" ? strongRequests[0].parts[0].text : "";
    expect(step3aText).toContain("共 60 条素材");
    expect(step3aText).toContain("[vid-001]");
    expect(step3aText).toContain("[vid-030]");
    expect(step3aText).toContain("[vid-060]");
    expect(result.storyStructure.selectedVideoIds).toEqual(["vid-001", "vid-011", "vid-060"]);
    expect(result.storyStructure.droppedMaterials).toHaveLength(57);

    // Step 3b ONLY expanded the 3 selected videos!
    const step3bText = strongRequests[1].parts[0].type === "text" ? strongRequests[1].parts[0].text : "";
    expect(step3bText).toContain("共 3 条");
    expect(step3bText).toContain("## [vid-001]");
    expect(step3bText).toContain("## [vid-011]");
    expect(step3bText).toContain("## [vid-060]");
    expect(step3bText).not.toContain("## [vid-002]");

    // Compiled EditPlan passes validation with 0 errors and preserves the 17s clip + dissolve/fade transitions
    expect(result.plan.validation.errors).toEqual([]);
    expect(result.plan.validation.valid).toBe(true);
    const videoTrack = result.plan.tracks.find((t) => t.kind === "video");
    if (videoTrack?.kind !== "video") throw new Error("Expected video track");
    expect(videoTrack.items).toHaveLength(3);
    expect(videoTrack.items[1].sourceOutUs - videoTrack.items[1].sourceInUs).toBe(17_000_000);
    expect(result.plan.transitions.map((t) => t.type)).toEqual(["dissolve", "fade"]);

    // Token usage accounting sums Stage 2 (60 * 280) + Stage 3a (12400) + Stage 3b (2100)
    expect(result.metrics.totalUsage.totalTokens).toBe(60 * 280 + 12400 + 2100);
  });

  it("AbortSignal 取消时立即中止流水线并抛出 AbortError", async () => {
    const controller = new AbortController();
    const { fn: fakeFfmpeg } = makeFakeFfmpeg();
    const completeJsonSpy = vi.fn();
    const completeJson: ModelStageClient["completeJson"] = async <T = unknown>(
      req: AdapterRequest,
    ): Promise<AdapterResponse<T>> => {
      completeJsonSpy(req);
      return {
        parsed: null,
        rawText: "{}",
        reasoningText: "",
        parsedSource: "content",
        usage: null,
        model: "mock",
        latencyMs: 1,
      };
    };

    const client: ModelStageClient = {
      model: "mock",
      capabilities: {
        supportsDirectVideo: false,
        supportsVision: true,
        supportsJsonSchema: false,
        supportsThinkingControl: false,
        defaultContextSize: 32_000,
        recommendedConcurrency: 4,
      },
      completeJson,
    };

    controller.abort();
    await expect(runRoughCutV2({
      planId: "cancel-plan",
      sessionId: "sess-cancel",
      goal: "测试取消",
      videos: [{
        videoId: "v1",
        title: "测试",
        sourcePath: "/videos/v1.mp4",
        durationSec: 10,
      }],
    }, {
      flashClient: client,
      packagingOptions: { runFfmpeg: fakeFfmpeg },
      signal: controller.signal,
    })).rejects.toMatchObject({ name: "AbortError" });
    expect(completeJsonSpy).not.toHaveBeenCalled();
  });

  it("buildStoryStructurePrompt 不硬编码 Vlog 六条戒律，忠实反映任意风格目标", () => {
    const prompt = buildStoryStructurePrompt({
      materials: [],
      goal: "制作一段节奏明快的 SaaS 产品功能演示视频",
      stylePreset: "product_demo",
    });
    expect(prompt.systemText).not.toContain("R-VLOG-");
    expect(prompt.userText).toContain("SaaS 产品功能演示视频");
    expect(prompt.userText).toContain("product_demo");
  });
});

describe("Wave-2 IPC Handlers & Provider Routing", () => {
  it("registerRoughCutV2ProviderHandlers 注册 providers:listPresets 并返回 DashScope / OpenAI 兼容 / 本地预设", async () => {
    const handlers = new Map<string, (...args: unknown[]) => unknown>();
    registerRoughCutV2ProviderHandlers({
      ipcMain: {
        handle: (channel, listener) => {
          handlers.set(channel, listener);
        },
      },
    });
    expect(handlers.has("providers:listPresets")).toBe(true);
    const presets = await handlers.get("providers:listPresets")!() as Array<{ adapterId: string }>;
    expect(presets.map((p) => p.adapterId)).toEqual(expect.arrayContaining([
      "dashscope",
      "openai_compatible",
      "local_llama",
    ]));
  });

  it("resolveRoughCutV2Clients 默认云优先（DashScope/OpenAI-compat），preferLocalOffline=true 时切到本地模型", () => {
    const config = {
      providers: [
        {
          id: "p-dashscope",
          name: "阿里百炼",
          adapterId: "dashscope",
          source: "remote",
          baseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1",
          apiKeyRef: "sk-test",
          models: [
            { id: "qwen3-vl-flash" },
            { id: "qwen3-max" },
          ],
        },
        {
          id: "builtin-local-llama",
          name: "本地推理",
          adapterId: "local_llama",
          source: "local_llama",
          models: [{ id: "qwen3_5_9b_q4km" }],
        },
      ],
      taskSlots: {
        simple_vision: { providerId: "p-dashscope", modelId: "qwen3-vl-flash" },
        complex_text: { providerId: "p-dashscope", modelId: "qwen3-max" },
        complex_vision: { providerId: "builtin-local-llama", modelId: "qwen3_5_9b_q4km" },
      },
      preferLocalOffline: false,
    };

    expect(canUseRoughCutV2(config)).toBe(true);
    const cloudFirst = resolveRoughCutV2Clients(config)!;
    expect(cloudFirst.flashClient.providerId).toBe("dashscope");
    expect(cloudFirst.flashClient.model).toBe("qwen3-vl-flash");
    expect(cloudFirst.flashClient.capabilities.supportsDirectVideo).toBe(true);
    expect(cloudFirst.strongClient.providerId).toBe("dashscope");
    expect(cloudFirst.strongClient.model).toBe("qwen3-max");

    const localFirst = resolveRoughCutV2Clients({ ...config, preferLocalOffline: true })!;
    expect(localFirst.flashClient.providerId).toBe("local_llama");
    expect(localFirst.strongClient.providerId).toBe("local_llama");

    expect(canUseRoughCutV2({ providers: [], taskSlots: {} })).toBe(false);
  });
});
