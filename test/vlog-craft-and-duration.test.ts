import { execFile } from "node:child_process";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, it } from "vitest";
import * as frontendRecommender from "../src/lib/duration-recommender";
import * as backendRecommender from "../electron/editing/v2/duration-recommender";
import {
  buildBuiltinMusicBeatAnalysis,
  ensureBuiltinMusicFile,
  listBuiltinMusicTracks,
} from "../electron/editing/builtin-bgm";
import { compileEditingPlaybook } from "../electron/editing/v2/playbook-compiler";
import { applyBoundaryGuardAndCompile } from "../electron/editing/v2/boundary-guard";
import type {
  MaterialUnderstanding,
  RoughCutSourceVideo,
} from "../electron/editing/v2/types";
import {
  buildAudioMixArgs,
  buildBrollCompositeArgs,
  buildProxyAssemblyArgs,
  buildProxySegmentArgs,
} from "../electron/editing/proxy-renderer";
import type { Methodology } from "../src/types";

const execFileAsync = promisify(execFile);
const cleanupDirs: string[] = [];

afterEach(async () => {
  await Promise.all(
    cleanupDirs
      .splice(0)
      .map((dir) => fs.rm(dir, { recursive: true, force: true })),
  );
});

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  cleanupDirs.push(dir);
  return dir;
}

describe("动态时长推荐与非线性滑杆 (Renderer / Main 对偶一致性)", () => {
  it("前后端推荐器在多组素材体量与平台预设下完全一致", () => {
    const cases = [
      { totalRawDurationSec: 0, clipCount: 0 },
      { totalRawDurationSec: 18, clipCount: 2 },
      { totalRawDurationSec: 120, clipCount: 8, stylePreset: "vlog" },
      { totalRawDurationSec: 600, clipCount: 28, stylePreset: "vlog" },
      { totalRawDurationSec: 1800, clipCount: 65, stylePreset: "vlog" },
      {
        totalRawDurationSec: 600,
        clipCount: 30,
        stylePreset: "highlight_reel",
        targetPlatform: "抖音科技",
      },
      {
        totalRawDurationSec: 900,
        clipCount: 12,
        stylePreset: "talking_head",
        targetPlatform: "B 站知识区",
      },
    ];
    for (const input of cases) {
      expect(frontendRecommender.recommendTargetDuration(input)).toEqual(
        backendRecommender.recommendTargetDuration(input),
      );
    }
  });

  it("符合碎片化 Vlog 非线性饱和曲线 (2m->~40s, 10m->~110s, 30m->~210s)", () => {
    const twoMin = frontendRecommender.recommendTargetDuration({
      totalRawDurationSec: 120,
      clipCount: 8,
      stylePreset: "vlog",
    });
    expect(twoMin.recommendedSec).toBeGreaterThanOrEqual(32);
    expect(twoMin.recommendedSec).toBeLessThanOrEqual(52);

    const tenMin = frontendRecommender.recommendTargetDuration({
      totalRawDurationSec: 600,
      clipCount: 28,
      stylePreset: "vlog",
    });
    expect(tenMin.recommendedSec).toBeGreaterThanOrEqual(90);
    expect(tenMin.recommendedSec).toBeLessThanOrEqual(130);

    const thirtyMin = frontendRecommender.recommendTargetDuration({
      totalRawDurationSec: 1800,
      clipCount: 64,
      stylePreset: "vlog",
    });
    expect(thirtyMin.recommendedSec).toBeGreaterThanOrEqual(180);
    expect(thirtyMin.recommendedSec).toBeLessThanOrEqual(245);
    expect(thirtyMin.recommendedSec).toBeGreaterThan(tenMin.recommendedSec);
  });

  it("0..1000 非线性滑杆前 65% 行程聚焦 <=180s 黄金短片区且可逆映射", () => {
    const minSec = 15;
    const maxSec = 420;
    const posAt180 = frontendRecommender.durationSecToSliderPos(180, minSec, maxSec);
    expect(posAt180).toBe(650);

    for (const sec of [15, 35, 60, 95, 140, 180, 255, 420]) {
      const pos = frontendRecommender.durationSecToSliderPos(sec, minSec, maxSec);
      const back = frontendRecommender.sliderPosToDurationSec(pos, minSec, maxSec);
      expect(Math.abs(back - sec)).toBeLessThanOrEqual(1);
    }

    expect(frontendRecommender.derivePacingProfile(65, 110).density).toBe("compact");
    expect(frontendRecommender.derivePacingProfile(110, 110).density).toBe("balanced");
    expect(frontendRecommender.derivePacingProfile(165, 110).density).toBe("relaxed");
  });
});

describe("内置免版权配乐库合成与节拍网格", () => {
  it("列出 5 首内置 Vlog 配乐，按需生成立体声 WAV 并产出精确节拍网格", async () => {
    const cacheRoot = await makeTempDir("clipiq-bgm-test-");
    const tracks = listBuiltinMusicTracks(cacheRoot);
    expect(tracks).toHaveLength(5);
    expect(tracks.map((t) => t.id)).toEqual([
      "lofi_afternoon",
      "sunny_acoustic",
      "city_groove",
      "sunset_cinematic",
      "upbeat_montage",
    ]);

    const ensured = await ensureBuiltinMusicFile({
      trackId: "lofi_afternoon",
      cacheRoot,
      ffmpegPath: null,
    });
    const stat = await fs.stat(ensured.filePath);
    expect(stat.size).toBeGreaterThan(44_100 * 4 * 5);
    expect(ensured.mediaUrl).toContain("media://external/");

    const header = await fs.readFile(ensured.filePath);
    expect(header.subarray(0, 4).toString("ascii")).toBe("RIFF");
    expect(header.subarray(8, 12).toString("ascii")).toBe("WAVE");

    const beats = buildBuiltinMusicBeatAnalysis("upbeat_montage", 10_000_000);
    expect(beats?.status).toBe("usable");
    expect(beats?.bpm).toBe(124);
    expect(beats!.beatTimesUs.length).toBeGreaterThanOrEqual(20);
  });
});

describe("方法论编译与多碎片 Vlog 剪辑技法引擎", () => {
  it("将账号方法论、目标平台与包装档位编译为结构化 EditingPlaybook", () => {
    const methodology: Methodology = {
      hooks: { summary: "前 2 秒直接抛最具反差感的结果画面" },
      pacing: { summary: "连续三镜短空镜后接一段人物实况反应" },
      commonalities: [
        { title: "章节时间胶囊", detail: "换地点时左上角打简短时间地点标" },
      ],
      playbook: [
        { title: "避免流水账", detail: "同场景只保留表现力最好的一条" },
      ],
    } as unknown as Methodology;

    const playbook = compileEditingPlaybook({
      methodologies: [{ id: "meth-account-1", label: "探店账号", data: methodology }],
      targetPlatform: "小红书种草",
      stylePreset: "vlog",
      packagingDensity: "rich",
      pacingDensity: "compact",
      targetAslSec: 2.1,
    });

    expect(playbook.packagingDensity).toBe("rich");
    expect(playbook.pacingDensity).toBe("compact");
    expect(playbook.hookRule).toContain("反差感");
    expect(playbook.methodologyIds).toEqual(["meth-account-1"]);
    expect(playbook.methodologyItems.length).toBeGreaterThanOrEqual(2);
  });

  it("编译同机位 1.14x 跳切放大、静态推拉微运镜、B-roll V2 覆盖、鼓点吸附与人声闪避且零校验错误", async () => {
    const cacheRoot = await makeTempDir("clipiq-craft-bgm-");
    const bgmEnsured = await ensureBuiltinMusicFile({
      trackId: "sunny_acoustic",
      cacheRoot,
      ffmpegPath: null,
    });
    const beatAnalysis = buildBuiltinMusicBeatAnalysis(
      "sunny_acoustic",
      60_000_000,
    )!;

    const sources: RoughCutSourceVideo[] = [
      {
        videoId: "v-talk",
        title: "咖啡馆讲述",
        sourcePath: "/videos/talk.mp4",
        durationSec: 24,
        width: 1920,
        height: 1080,
        transcriptSegments: [
          {
            startSec: 1.0,
            endSec: 4.0,
            text: "今天带大家逛一家藏在巷子里的烘焙店。",
          },
          {
            startSec: 7.0,
            endSec: 12.0,
            text: "他们家刚出炉的可颂外皮特别酥脆，香气扑鼻。",
          },
        ],
      },
      {
        videoId: "v-broll",
        title: "可颂特写与街景",
        sourcePath: "/videos/broll.mp4",
        durationSec: 16,
        width: 1920,
        height: 1080,
      },
    ];

    const materials: MaterialUnderstanding[] = [
      {
        schemaVersion: 1,
        videoId: "v-talk",
        title: "咖啡馆讲述",
        durationSec: 24,
        summary: "人物在店门口与店内探店讲述",
        sceneType: "talking_head",
        usabilityScore: 0.9,
        overallMood: "warm",
        usable: true,
        analyzedAt: 1,
        silenceIntervals: [],
        segments: [
          {
            segmentId: "v-talk#seg-1",
            videoId: "v-talk",
            startSec: 1.0,
            endSec: 4.2,
            kind: "dialogue",
            summary: "店门口开场介绍",
            highlightScore: 0.88,
            keepRecommended: true,
            tags: ["intro"],
            shotScale: "medium",
            cameraMotion: "pan",
            audioRole: "highlight_speech",
          },
          {
            segmentId: "v-talk#seg-2",
            videoId: "v-talk",
            startSec: 7.0,
            endSec: 12.2,
            kind: "dialogue",
            summary: "品尝可颂评价口感",
            highlightScore: 0.92,
            keepRecommended: true,
            tags: ["food"],
            shotScale: "medium",
            cameraMotion: "static",
            audioRole: "highlight_speech",
          },
        ],
      },
      {
        schemaVersion: 1,
        videoId: "v-broll",
        title: "可颂特写与街景",
        durationSec: 16,
        summary: "烘焙特写与街道空镜",
        sceneType: "broll",
        usabilityScore: 0.88,
        overallMood: "upbeat",
        usable: true,
        analyzedAt: 1,
        silenceIntervals: [],
        segments: [
          {
            segmentId: "v-broll#seg-1",
            videoId: "v-broll",
            startSec: 0.5,
            endSec: 4.5,
            kind: "broll",
            summary: "金黄可颂出炉特写",
            highlightScore: 0.95,
            hookScore: 0.94,
            keepRecommended: true,
            tags: ["hook", "closeup"],
            shotScale: "detail",
            cameraMotion: "static",
            audioRole: "clean_ambient",
          },
          {
            segmentId: "v-broll#seg-2",
            videoId: "v-broll",
            startSec: 6.0,
            endSec: 11.0,
            kind: "broll",
            summary: "午后街角光影空镜",
            highlightScore: 0.82,
            keepRecommended: true,
            tags: ["scenery"],
            shotScale: "wide",
            cameraMotion: "static",
            audioRole: "noisy_mute",
          },
        ],
      },
    ];

    const playbook = compileEditingPlaybook({
      methodologies: [],
      targetPlatform: "小红书种草",
      stylePreset: "vlog",
      packagingDensity: "rich",
      pacingDensity: "balanced",
      targetAslSec: 3.0,
    });

    const compiled = applyBoundaryGuardAndCompile(
      {
        title: "巷弄烘焙探店",
        selections: [
          {
            videoId: "v-broll",
            startSec: 0.5,
            endSec: 3.1,
            intent: "高光冷开场：可颂出炉瞬间",
            technique: "cold_open",
            overlayTitle: "巷弄可颂探店",
            transition: "cut",
          },
          {
            videoId: "v-talk",
            startSec: 1.0,
            endSec: 4.0,
            intent: "人物引入探店背景",
            transition: "flash_white",
            overlayCapsule: "14:30 · 街角烘焙坊",
          },
          {
            videoId: "v-talk",
            startSec: 7.0,
            endSec: 12.0,
            intent: "同机位跳切继续讲口感并叠特写空镜",
            transition: "cut",
            overlayPunch: "外皮酥脆",
            brollOverlays: [
              {
                videoId: "v-broll",
                startSec: 1.0,
                endSec: 3.0,
                offsetSec: 1.2,
                intent: "讲述可颂时切入特写画面不断声",
              },
            ],
          },
          {
            videoId: "v-broll",
            startSec: 6.0,
            endSec: 9.2,
            intent: "午后街景收尾余韵",
            overlayPunch: "出炉太香了",
            transition: "film_burn",
          },
        ],
      },
      sources,
      {
        planId: "craft-plan-1",
        sessionId: "sess-craft",
        goal: "探店 Vlog",
        targetDurationSec: 15,
        materials,
        playbook,
        bgm: {
          sourcePath: bgmEnsured.filePath,
          label: bgmEnsured.track.title,
          builtinTrackId: bgmEnsured.track.id,
          durationSec: bgmEnsured.track.durationSec,
          beatAnalysis,
        },
        sourceExists: () => true,
      },
    );

    const { plan } = compiled;
    expect(plan.validation.errors).toEqual([]);
    expect(plan.validation.valid).toBe(true);

    const primaryVideo = plan.tracks.find(
      (t) => t.kind === "video" && t.role !== "broll",
    );
    const brollVideo = plan.tracks.find(
      (t) => t.kind === "video" && t.role === "broll",
    );
    const audioTrack = plan.tracks.find((t) => t.kind === "audio");
    const overlayTrack = plan.tracks.find((t) => t.kind === "overlay");

    if (primaryVideo?.kind !== "video") throw new Error("Missing primary video track");
    if (brollVideo?.kind !== "video") throw new Error("Missing B-roll video track");
    if (audioTrack?.kind !== "audio") throw new Error("Missing audio track");
    if (overlayTrack?.kind !== "overlay") throw new Error("Missing overlay track");

    // Same-source jump cut clip[2] (v-talk -> v-talk) got punch_in
    expect(primaryVideo.items[2].technique).toBe("punch_in");

    // Static B-roll shot got subtle Ken Burns motion keyframes
    expect(
      primaryVideo.items.some((c) => (c.motionKeyframes?.length ?? 0) >= 2),
    ).toBe(true);

    // Noisy B-roll clip[3] muted automatically when BGM is active
    expect(primaryVideo.items[3].volume).toBe(0);

    // V2 B-roll cutaway track compiled with muted visual clip
    expect(brollVideo.items).toHaveLength(1);
    expect(brollVideo.items[0].role).toBe("broll");
    expect(brollVideo.items[0].volume).toBe(0);

    // Rich transitions preserved
    expect(plan.transitions.filter((t) => t.type !== "cut").map((t) => t.type)).toEqual([
      "flash_white",
      "film_burn",
    ]);

    // Music track has speech ducking windows & volume keyframes
    const musicClips = audioTrack.items.filter((a) => a.kind === "music");
    expect(musicClips.length).toBeGreaterThanOrEqual(1);
    expect((musicClips[0].ducking?.duckWindowsUs?.length ?? 0)).toBeGreaterThanOrEqual(1);
    expect((musicClips[0].volumeKeyframes?.length ?? 0)).toBeGreaterThanOrEqual(2);

    // Capsule + diversified Punch overlays compiled (and no poetic hero_title!)
    expect(overlayTrack.items.length).toBeGreaterThanOrEqual(2);
    expect(overlayTrack.items.every((o) => o.textStylePreset !== "hero_title")).toBe(true);

    // Verify FFmpeg proxy args reflect punch_in crop, rich xfade, B-roll overlay, and speech ducking
    const spec = {
      width: 960,
      height: 540,
      fps: 30,
      videoCodec: "libx264" as const,
      audioCodec: "aac" as const,
      audioSampleRate: 48_000 as const,
    };
    const punchArgs = buildProxySegmentArgs(
      primaryVideo.items[2],
      "/tmp/out.mp4",
      spec,
      true,
    );
    expect(punchArgs.join(" ")).toContain("crop=trunc(iw/1.1400/2)*2:trunc(ih/1.1400/2)*2");

    const assemblyArgs = buildProxyAssemblyArgs(
      primaryVideo.items.map((_, idx) => `/tmp/seg-${idx}.mp4`),
      primaryVideo.items,
      plan.transitions,
      "/tmp/assembled.mp4",
      spec,
    );
    expect(assemblyArgs).not.toBeNull();
    expect(assemblyArgs!.join(" ")).toContain("transition=fadewhite");

    const brollArgs = buildBrollCompositeArgs(
      "/tmp/assembled.mp4",
      ["/tmp/broll-0.mp4"],
      brollVideo.items,
      "/tmp/broll-out.mp4",
      spec,
    );
    expect(brollArgs.join(" ")).toContain("overlay=0:0:eof_action=pass:enable='between(t,");

    const mixArgs = buildAudioMixArgs(
      "/tmp/broll-out.mp4",
      musicClips,
      "/tmp/mixed.mp4",
    );
    expect(mixArgs.join(" ")).toContain("between(t,");
  });

  it("真实调用 export-jianying-draft.py 导出含多轨 B-roll、转场、推拉关键帧、胶囊花字与闪避包络的剪映草稿", async () => {
    // Check if py -3.11 + pyJianYingDraft + ffmpeg are available in current environment
    let pythonCmd = "python";
    let pythonPrefixArgs: string[] = [];
    let envReady = false;
    for (const candidate of [
      { cmd: "py", args: ["-3.11"] },
      { cmd: "python3", args: [] },
      { cmd: "python", args: [] },
    ]) {
      try {
        await execFileAsync(candidate.cmd, [
          ...candidate.args,
          "-c",
          "import pyJianYingDraft",
        ]);
        await execFileAsync("ffmpeg", ["-version"]);
        pythonCmd = candidate.cmd;
        pythonPrefixArgs = candidate.args;
        envReady = true;
        break;
      } catch {
        // try next
      }
    }
    if (!envReady) return;

    const root = await makeTempDir("clipiq-jy-real-");
    const mediaPath = path.join(root, "sample.mp4");
    await execFileAsync("ffmpeg", [
      "-y",
      "-f",
      "lavfi",
      "-i",
      "color=c=darkslateblue:s=640x360:r=25:d=8",
      "-f",
      "lavfi",
      "-i",
      "sine=frequency=440:sample_rate=44100:duration=8",
      "-c:v",
      "libx264",
      "-pix_fmt",
      "yuv420p",
      "-c:a",
      "aac",
      mediaPath,
    ]);

    const bgm = await ensureBuiltinMusicFile({
      trackId: "lofi_afternoon",
      cacheRoot: path.join(root, "bgm"),
      ffmpegPath: null,
    });
    const beats = buildBuiltinMusicBeatAnalysis("lofi_afternoon", 20_000_000)!;
    const playbook = compileEditingPlaybook({
      methodologies: [],
      stylePreset: "vlog",
      packagingDensity: "rich",
      pacingDensity: "balanced",
      targetAslSec: 2.5,
    });

    const compiled = applyBoundaryGuardAndCompile(
      {
        title: "剪映多轨导出实测",
        selections: [
          {
            videoId: "v1",
            startSec: 0.2,
            endSec: 2.7,
            intent: "开场镜头",
            technique: "cold_open",
            overlayPunch: "出发逛湖",
            transition: "cut",
          },
          {
            videoId: "v1",
            startSec: 3.0,
            endSec: 6.5,
            intent: "主叙事与空镜覆盖",
            transition: "flash_white",
            overlayCapsule: "15:00 · 湖畔步道",
            captionText: "微风吹过湖面格外惬意",
            brollOverlays: [
              {
                videoId: "v1",
                startSec: 6.6,
                endSec: 7.8,
                offsetSec: 0.8,
                intent: "切空镜特写",
              },
            ],
          },
        ],
      },
      [
        {
          videoId: "v1",
          title: "sample.mp4",
          sourcePath: mediaPath,
          durationSec: 8,
          width: 640,
          height: 360,
          transcriptSegments: [
            { startSec: 3.1, endSec: 6.2, text: "微风吹过湖面格外惬意" },
          ],
        },
      ],
      {
        planId: "jy-e2e-plan",
        sessionId: "jy-sess",
        goal: "周末漫游",
        playbook,
        bgm: {
          sourcePath: bgm.filePath,
          label: bgm.track.title,
          builtinTrackId: bgm.track.id,
          durationSec: bgm.track.durationSec,
          beatAnalysis: beats,
        },
        sourceExists: () => true,
      },
    );

    const planJsonPath = path.join(root, "plan.json");
    const draftRoot = path.join(root, "drafts");
    await fs.mkdir(draftRoot, { recursive: true });
    await fs.writeFile(planJsonPath, JSON.stringify(compiled.plan), "utf8");

    const scriptPath = path.resolve(process.cwd(), "electron/export-jianying-draft.py");
    const { stdout } = await execFileAsync(pythonCmd, [
      ...pythonPrefixArgs,
      scriptPath,
      "--plan",
      planJsonPath,
      "--draft-root",
      draftRoot,
      "--project-name",
      "ClipIQ-Vlog-Craft",
    ]);

    const summary = JSON.parse(stdout.trim()) as {
      draftContentPath: string;
      videoClipCount: number;
      audioClipCount: number;
      overlayCount: number;
      trackCount: number;
    };
    expect(summary.videoClipCount).toBe(3); // 2 primary + 1 B-roll
    expect(summary.audioClipCount).toBeGreaterThanOrEqual(1);
    expect(summary.overlayCount).toBeGreaterThanOrEqual(2);

    const draftContent = JSON.parse(
      await fs.readFile(summary.draftContentPath, "utf8"),
    ) as {
      tracks: Array<{ type: string; segments: Array<{ common_keyframes?: unknown[] }> }>;
      materials: { transitions?: unknown[]; video_effects?: unknown[] };
    };
    const videoTracks = draftContent.tracks.filter((t) => t.type === "video");
    expect(videoTracks.length).toBeGreaterThanOrEqual(2);
    expect((draftContent.materials.transitions?.length ?? 0)).toBeGreaterThanOrEqual(1);
  }, 30_000);
});
