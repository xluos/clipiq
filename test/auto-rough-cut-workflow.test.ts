import { describe, expect, it, vi } from "vitest";
import {
  IMPORT_CONCURRENCY,
  resolveAutoRoughCutSettings,
  runAutoRoughCutWorkflow,
  type AutoRoughCutApi,
} from "../src/lib/auto-rough-cut-workflow";
import type { EditPlan, Shot, Video, VideoUnderstanding } from "../src/types";

function plan(id: string, variant: "balanced" | "pace"): EditPlan {
  return {
    id,
    version: 1,
    sessionId: "unused",
    status: "validated",
    canvas: { width: 1920, height: 1080, fps: 25 },
    targetDurationUs: 60_000_000,
    actualDurationUs: 58_000_000,
    tracks: [],
    transitions: [],
    provenance: {
      goal: "旅行短片",
      genre: "vlog",
      methodologyIds: [],
      generatedAt: 1,
      variant: {
        groupId: "group-1",
        key: variant,
        label: variant === "balanced" ? "均衡版" : "节奏版",
        description: "",
        index: variant === "balanced" ? 0 : 1,
        count: 2,
        selectionSignature: `${variant}-signature`,
      },
    },
    validation: { valid: true, warnings: [], errors: [] },
  };
}

function completedVideo(): Video {
  return {
    id: "existing-video",
    title: "old.mp4",
    sourceType: "local",
    localPath: "C:\\素材\\old.mp4",
    durationSec: 12,
    width: 1920,
    height: 1080,
    orientation: "landscape",
    videoRole: "asset",
    status: "completed",
    tags: [],
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  };
}

function analyzedVideo(): Video {
  return {
    id: "new-video",
    title: "山间溪流与人物漫步",
    sourceType: "local",
    localPath: "C:\\素材\\new.mp4",
    durationSec: 18,
    width: 1080,
    height: 1920,
    orientation: "portrait",
    videoRole: "asset",
    status: "completed",
    tags: [],
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:01.000Z",
    currentAnalysisId: "analysis-new-video",
  };
}

function fakeApi(options: { criticFails?: boolean } = {}) {
  const sourcePlans = [plan("plan-balanced", "balanced"), plan("plan-pace", "pace")];
  const sessions: unknown[] = [];
  const upsertedVideos: Video[] = [];
  const renderCalls: Array<{
    planId: string;
    subtitleMode: string;
    fastPreview?: boolean;
  }> = [];
  const activatePlanIds: string[] = [];
  let understandingProgressListener:
    | Parameters<NonNullable<AutoRoughCutApi["onUnderstandingProgress"]>>[0]
    | null = null;
  let listVideosCallCount = 0;

  const ensureVideoUnderstanding = vi.fn(async ({ videoId }: { videoId: string }) => {
    understandingProgressListener?.({
      videoId,
      understandingId: `understanding-${videoId}`,
      progress: 0.61,
      capability: "shots",
      message: "正在打标",
    });
    return {
      id: `understanding-${videoId}`,
      videoId,
      schemaVersion: 1 as const,
      pipelineVersion: "video-understanding-v1",
      sourceFingerprint: { size: 1, mtimeMs: 1 },
      status: "completed" as const,
      requestedLevel: "editing" as const,
      completedCapabilities: [
        "media",
        "shots",
        "transcript",
        "shot_descriptions",
        "persons",
        "events",
        "speakers",
      ] as VideoUnderstanding["completedCapabilities"],
      durationSec: 18,
      shots: [],
      persons: [],
      limitations: [],
      generatedAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:01.000Z",
    };
  });

  const generateEditPlan = vi.fn(async ({ sessionId, variantCount }: {
    sessionId: string;
    variantCount: 1 | 2 | 3;
  }) => {
    const sliced = sourcePlans.slice(0, variantCount).map((entry) => ({
      ...entry,
      sessionId,
    }));
    return {
      ok: true as const,
      plan: sliced[0],
      plans: sliced,
    };
  });

  const iterateEditPlan = vi.fn(async ({ planId }: { planId: string }) => {
    if (options.criticFails) throw new Error("Critic unavailable");
    const source = sourcePlans.find((entry) => entry.id === planId)!;
    const bestPlan = {
      ...source,
      id: `${planId}-r1`,
      parentPlanId: planId,
    };
    return {
      ok: true as const,
      run: {
        id: `run-${planId}`,
        initialPlanId: planId,
        bestPlanId: bestPlan.id,
        status: "passed" as const,
        iterations: [{ round: 1 }],
      },
      bestPlan,
      bestReview: { overallScore: 91 },
    };
  });

  const api: AutoRoughCutApi = {
    listVideos: async () => {
      listVideosCallCount += 1;
      return listVideosCallCount === 1
        ? [completedVideo()]
        : [completedVideo(), analyzedVideo()];
    },
    inspectVideoPath: async (filePath) => ({
      filePath,
      mediaUrl: filePath,
      filename: "new.mp4",
      durationSec: 18,
      width: 1080,
      height: 1920,
      orientation: "portrait",
      hasAudio: true,
    }),
    upsertVideo: async (video) => {
      upsertedVideos.push(video);
      return { ok: true };
    },
    listShots: async (videoId) =>
      videoId === "existing-video"
        ? [{ id: "shot-existing", videoId } as Shot]
        : [],
    getVideoUnderstanding: async (videoId) => videoId === "existing-video" ? {
      id: "understanding-existing-video",
      videoId,
      schemaVersion: 1,
      pipelineVersion: "video-understanding-v1",
      sourceFingerprint: { size: 1, mtimeMs: 1 },
      status: "completed",
      requestedLevel: "editing",
      completedCapabilities: [
        "media",
        "shots",
        "transcript",
        "shot_descriptions",
        "persons",
        "events",
        "speakers",
      ],
      durationSec: 12,
      shots: [],
      persons: [],
      limitations: [],
      generatedAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:01.000Z",
    } : null,
    ensureVideoUnderstanding,
    upsertSession: async (session) => {
      sessions.push(session);
      return { ok: true };
    },
    generateEditPlan,
    iterateEditPlan,
    renderEditPlanPreview: async (payload) => {
      renderCalls.push(payload);
      return {
        ok: true,
        preview: {
          version: 1,
          planId: payload.planId,
          planVersion: 1,
          renderDigest: `digest-${payload.planId}`,
          outputPath: `C:\\previews\\${payload.planId}.mp4`,
          mediaUrl: `media://preview/${payload.planId}.mp4`,
          durationUs: 58_000_000,
          width: 1920,
          height: 1080,
          fps: 25,
          subtitleMode: payload.subtitleMode === "burn" ? "burn" : "external",
          cacheHits: 0,
          renderedSegments: 4,
          createdAt: 1,
        },
      };
    },
    activateEditPlan: async ({ planId }) => {
      activatePlanIds.push(planId);
      return {
        ok: true,
        plan: sourcePlans[0],
      };
    },
    onUnderstandingProgress: (callback) => {
      understandingProgressListener = callback;
      return () => {
        understandingProgressListener = null;
      };
    },
  };
  return {
    api,
    sessions,
    upsertedVideos,
    renderCalls,
    renderPlanIds: () => renderCalls.map((call) => call.planId),
    activatePlanIds,
    ensureVideoUnderstanding,
    generateEditPlan,
    iterateEditPlan,
  };
}

const selection = {
  directoryPath: "C:\\素材",
  files: [
    {
      videoId: "ignored-stable-id",
      filePath: "C:\\素材\\old.mp4",
      filename: "old.mp4",
    },
    {
      videoId: "new-video",
      filePath: "C:\\素材\\new.mp4",
      filename: "new.mp4",
    },
  ],
  excludedHoldoutFiles: [
    { filename: "holdout-0080.mp4", reason: "frozen_holdout" as const },
  ],
  skippedEntryCount: 0,
};

describe("auto rough cut workflow", () => {
  it("defaults to fast v2 single-pass, optional duration, soft subtitles, and no critic loop", () => {
    const videos = [
      completedVideo(),
      {
        ...completedVideo(),
        id: "portrait-video",
        durationSec: 18,
        orientation: "portrait" as const,
      },
    ];
    const autoResolved = resolveAutoRoughCutSettings(selection, videos, {
      mode: "auto",
      goal: "这个手动目标不应生效",
      targetDurationSec: 60,
      canvas: { width: 1920, height: 1080, fps: 25 },
      variantCount: 3,
    });

    expect(autoResolved.engine).toBe("v2");
    expect(autoResolved.goal).toBe("");
    expect(autoResolved.targetDurationSec).toBeUndefined();
    expect(autoResolved.canvas).toEqual({ width: 1080, height: 1920, fps: 25 });
    expect(autoResolved.variantCount).toBe(1);
    expect(autoResolved.enableCriticLoop).toBe(false);
    expect(autoResolved.subtitleMode).toBe("soft");
    expect(autoResolved.fastPreview).toBe(true);

    // Advanced mode allows omitting targetDurationSec and setting optional stylePreset
    const advResolved = resolveAutoRoughCutSettings(selection, videos, {
      mode: "advanced",
      goal: "节奏轻快的城市探索短片",
      stylePreset: "vlog",
    });
    expect(advResolved.engine).toBe("v2");
    expect(advResolved.stylePreset).toBe("vlog");
    expect(advResolved.targetDurationSec).toBeUndefined();
    expect(advResolved.variantCount).toBe(1);
    expect(advResolved.enableCriticLoop).toBe(false);
    expect(advResolved.subtitleMode).toBe("soft");
    expect(advResolved.fastPreview).toBe(true);
  });

  it("runs fast v2 default flow without blocking on legacy ensureVideoUnderstood or critic loop", async () => {
    const fixture = fakeApi();
    const result = await runAutoRoughCutWorkflow(
      fixture.api,
      selection,
      {
        mode: "advanced",
        goal: "做一条有呼吸感的旅行短片",
        stylePreset: "vlog",
      },
      {
        createId: () => "v2-session",
        now: () => Date.parse("2026-07-27T00:00:00.000Z"),
      },
    );

    // V2 skips heavy legacy editing-level pre-analysis & critic loop by default
    expect(fixture.ensureVideoUnderstanding).not.toHaveBeenCalled();
    expect(fixture.iterateEditPlan).not.toHaveBeenCalled();
    expect(fixture.generateEditPlan).toHaveBeenCalledWith(
      expect.objectContaining({
        engine: "v2",
        goal: "做一条有呼吸感的旅行短片",
        stylePreset: "vlog",
        durationMode: "auto",
        variantCount: 1,
      }),
    );
    expect(fixture.generateEditPlan.mock.calls[0][0]).not.toHaveProperty("targetDurationSec");
    expect(fixture.generateEditPlan.mock.calls[0][0]).not.toHaveProperty("maximumCandidates");
    expect(fixture.renderCalls).toEqual([{
      planId: "plan-balanced",
      subtitleMode: "soft",
      fastPreview: true,
    }]);
    expect(fixture.activatePlanIds).toEqual(["plan-balanced"]);
    expect(result.plans).toHaveLength(1);
    expect(result.summary.variants[0].rounds).toBe(0);
    expect(result.summary.stageDurationMs.analysis).toBe(0);
    expect(result.summary.stageDurationMs.critic).toBe(0);
  });

  it("supports opt-in multi-variant, critic loop, and subtitle burn-in on v2", async () => {
    const fixture = fakeApi();
    const result = await runAutoRoughCutWorkflow(
      fixture.api,
      selection,
      {
        mode: "advanced",
        goal: "干货口播精剪",
        stylePreset: "talking_head",
        targetDurationSec: 90,
        variantCount: 2,
        enableCriticLoop: true,
        subtitleMode: "burn",
      },
      {
        createId: () => "opt-in-session",
        now: () => Date.parse("2026-07-27T00:00:00.000Z"),
      },
    );

    expect(fixture.ensureVideoUnderstanding).not.toHaveBeenCalled();
    expect(fixture.generateEditPlan).toHaveBeenCalledWith(
      expect.objectContaining({
        engine: "v2",
        stylePreset: "talking_head",
        durationMode: "manual",
        targetDurationSec: 90,
        variantCount: 2,
      }),
    );
    expect(fixture.iterateEditPlan).toHaveBeenCalledTimes(2);
    expect(fixture.renderCalls).toEqual([
      { planId: "plan-balanced-r1", subtitleMode: "burn", fastPreview: false },
      { planId: "plan-pace-r1", subtitleMode: "burn", fastPreview: false },
    ]);
    expect(result.summary.variants.map((entry) => entry.criticScore)).toEqual([91, 91]);
  });

  it("parallelizes folder video import up to IMPORT_CONCURRENCY (6)", async () => {
    const fixture = fakeApi();
    const files = Array.from({ length: 10 }, (_, idx) => ({
      videoId: `video-${idx}`,
      filePath: `C:\\素材\\clip-${idx}.mp4`,
      filename: `clip-${idx}.mp4`,
    }));
    let inFlight = 0;
    let peakInFlight = 0;
    fixture.api.listVideos = async () => [];
    fixture.api.inspectVideoPath = async (filePath) => {
      inFlight += 1;
      peakInFlight = Math.max(peakInFlight, inFlight);
      await new Promise((resolve) => setTimeout(resolve, 15));
      inFlight -= 1;
      return {
        filePath,
        mediaUrl: filePath,
        filename: filePath.split("\\").at(-1) || filePath,
        durationSec: 10,
        width: 1920,
        height: 1080,
        orientation: "landscape",
        hasAudio: true,
      };
    };

    const result = await runAutoRoughCutWorkflow(
      fixture.api,
      {
        directoryPath: "C:\\素材",
        files,
        excludedHoldoutFiles: [],
        skippedEntryCount: 0,
      },
      { mode: "auto" },
    );

    expect(IMPORT_CONCURRENCY).toBe(6);
    expect(peakInFlight).toBe(6);
    expect(result.videos.map((video) => video.id)).toEqual(
      files.map((file) => file.videoId),
    );
  });

  it("preserves legacy pre-analysis and critic compatibility when engine is 'legacy'", async () => {
    const fixture = fakeApi();
    const progress = vi.fn();
    let tick = Date.parse("2026-07-27T00:00:00.000Z");
    const result = await runAutoRoughCutWorkflow(
      fixture.api,
      selection,
      {
        engine: "legacy",
        goal: "  做一条有起承转合的旅行短片  ",
        targetDurationSec: 60,
        canvas: { width: 1920, height: 1080, fps: 25 },
        variantCount: 2,
        enableCriticLoop: true,
        subtitleMode: "burn",
      },
      {
        createId: () => "session-id",
        now: () => (tick += 10),
        onProgress: progress,
      },
    );

    expect(fixture.ensureVideoUnderstanding).toHaveBeenCalledTimes(1);
    expect(fixture.ensureVideoUnderstanding).toHaveBeenCalledWith({
      videoId: "new-video",
      level: "editing",
      forceCapabilities: undefined,
    });
    expect(result.videos.find((video) => video.id === "new-video")?.title)
      .toBe("山间溪流与人物漫步");
    expect(result.summary.reusedAnalysisCount).toBe(1);
    expect(result.summary.analyzedFileCount).toBe(1);
    expect(result.summary.excludedHoldoutFiles).toEqual(["holdout-0080.mp4"]);
    expect(fixture.renderPlanIds()).toEqual([
      "plan-balanced-r1",
      "plan-pace-r1",
    ]);
    expect(fixture.activatePlanIds).toEqual(["plan-balanced-r1"]);
    expect(progress).toHaveBeenCalledWith(expect.objectContaining({
      stage: "analysis",
      current: 2,
      total: 2,
      itemProgress: 61,
      message: expect.stringContaining("shots · 正在打标"),
    }));
  });

  it("keeps and renders the initial plan when opt-in Critic is unavailable", async () => {
    const fixture = fakeApi({ criticFails: true });
    const result = await runAutoRoughCutWorkflow(
      fixture.api,
      selection,
      {
        goal: "旅行短片",
        targetDurationSec: 60,
        canvas: { width: 1920, height: 1080, fps: 25 },
        variantCount: 2,
        enableCriticLoop: true,
      },
      {
        createId: () => "session-id",
        now: () => Date.parse("2026-07-27T00:00:00.000Z"),
      },
    );

    expect(fixture.renderPlanIds()).toEqual(["plan-balanced", "plan-pace"]);
    expect(result.summary.variants.every((entry) =>
      entry.criticStatus === "failed"
      && entry.error === "Critic unavailable"
      && entry.preview
    )).toBe(true);
  });

  it("forwards executionTier through resolveAutoRoughCutSettings and generateEditPlan", async () => {
    const fixture = fakeApi();
    const resolved = resolveAutoRoughCutSettings(selection, [completedVideo()], {
      mode: "auto",
      executionTier: "pro",
    });
    expect(resolved.executionTier).toBe("pro");

    await runAutoRoughCutWorkflow(
      fixture.api,
      selection,
      {
        mode: "advanced",
        goal: "高质感叙事成片",
        executionTier: "local",
      },
      {
        createId: () => "tier-session",
        now: () => Date.parse("2026-07-27T00:00:00.000Z"),
      },
    );

    expect(fixture.generateEditPlan).toHaveBeenCalledWith(
      expect.objectContaining({
        engine: "v2",
        executionTier: "local",
      }),
    );
  });
});
