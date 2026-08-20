import { describe, expect, it, vi } from "vitest";
import {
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
  const renderPlanIds: string[] = [];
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
      completedCapabilities: ["media", "shots", "transcript", "shot_descriptions", "persons", "events", "speakers"] as VideoUnderstanding["completedCapabilities"],
      durationSec: 18,
      shots: [], persons: [], limitations: [],
      generatedAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:01.000Z",
    };
  });
  const generateEditPlan = vi.fn(async ({ sessionId }: {
    sessionId: string;
  }) => ({
    ok: true as const,
    plan: { ...sourcePlans[0], sessionId },
    plans: sourcePlans.map((entry) => ({ ...entry, sessionId })),
  }));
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
      id: "understanding-existing-video", videoId, schemaVersion: 1,
      pipelineVersion: "video-understanding-v1", sourceFingerprint: { size: 1, mtimeMs: 1 },
      status: "completed", requestedLevel: "editing",
      completedCapabilities: ["media", "shots", "transcript", "shot_descriptions", "persons", "events", "speakers"],
      durationSec: 12, shots: [], persons: [], limitations: [],
      generatedAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:01.000Z",
    } : null,
    ensureVideoUnderstanding,
    upsertSession: async (session) => {
      sessions.push(session);
      return { ok: true };
    },
    generateEditPlan,
    iterateEditPlan: async ({ planId }) => {
      if (options.criticFails) throw new Error("Critic unavailable");
      const source = sourcePlans.find((entry) => entry.id === planId)!;
      const bestPlan = {
        ...source,
        id: `${planId}-r1`,
        parentPlanId: planId,
      };
      return {
        ok: true,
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
    },
    renderEditPlanPreview: async ({ planId }) => {
      renderPlanIds.push(planId);
      return {
        ok: true,
        preview: {
          version: 1,
          planId,
          planVersion: 1,
          renderDigest: `digest-${planId}`,
          outputPath: `C:\\previews\\${planId}.mp4`,
          mediaUrl: `media://preview/${planId}.mp4`,
          durationUs: 58_000_000,
          width: 1920,
          height: 1080,
          fps: 25,
          subtitleMode: "burn",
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
    renderPlanIds,
    activatePlanIds,
    ensureVideoUnderstanding,
    generateEditPlan,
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
  it("derives goal, canvas and variant count in auto mode", () => {
    const videos = [
      completedVideo(),
      {
        ...completedVideo(),
        id: "portrait-video",
        durationSec: 18,
        orientation: "portrait" as const,
      },
    ];
    const resolved = resolveAutoRoughCutSettings(selection, videos, {
      mode: "auto",
      goal: "这个手动目标不应生效",
      targetDurationSec: 60,
      canvas: { width: 1920, height: 1080, fps: 25 },
      variantCount: 3,
    });

    expect(resolved.goal).toBe("");
    expect(resolved.goal).not.toContain("这个手动目标不应生效");
    expect(resolved.targetDurationSec).toBeUndefined();
    expect(resolved.canvas).toEqual({ width: 1080, height: 1920, fps: 25 });
    expect(resolved.variantCount).toBe(2);
  });

  it("passes content-aware duration control to planning in auto mode", async () => {
    const fixture = fakeApi({ criticFails: true });
    const result = await runAutoRoughCutWorkflow(
      fixture.api,
      selection,
      {
        mode: "auto",
        goal: "这个手动目标不应生效",
        targetDurationSec: 60,
        canvas: { width: 1920, height: 1080, fps: 25 },
        variantCount: 3,
      },
      {
        createId: () => "auto-session",
        now: () => Date.parse("2026-07-27T00:00:00.000Z"),
      },
    );

    expect(fixture.generateEditPlan).toHaveBeenCalledWith(
      expect.objectContaining({
        durationMode: "auto",
        canvas: { width: 1080, height: 1920, fps: 25 },
        variantCount: 2,
      }),
    );
    expect(fixture.generateEditPlan.mock.calls[0][0]).not.toHaveProperty(
      "minimumUsefulContentRecall",
    );
    expect(fixture.generateEditPlan.mock.calls[0][0]).not.toHaveProperty(
      "targetDurationSec",
    );
    expect(result.summary.mode).toBe("auto");
    expect(result.session.goal).not.toContain("这个手动目标不应生效");
    expect(result.session.targetDurationSec).toBe(60);
  });

  it("reuses analyzed media, analyzes new media, revises and renders two variants", async () => {
    const fixture = fakeApi();
    const progress = vi.fn();
    let tick = Date.parse("2026-07-27T00:00:00.000Z");
    const result = await runAutoRoughCutWorkflow(
      fixture.api,
      selection,
      {
        goal: "  做一条有起承转合的旅行短片  ",
        targetDurationSec: 60,
        canvas: { width: 1920, height: 1080, fps: 25 },
        variantCount: 2,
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
    expect(fixture.upsertedVideos).toHaveLength(2);
    expect(fixture.upsertedVideos.some((video) =>
      video.id === "new-video" && video.status === "completed"
    )).toBe(false);
    expect(result.summary.reusedAnalysisCount).toBe(1);
    expect(result.summary.analyzedFileCount).toBe(1);
    expect(result.summary.excludedHoldoutFiles).toEqual(["holdout-0080.mp4"]);
    expect(result.summary.variants.map((entry) => entry.criticScore)).toEqual([
      91,
      91,
    ]);
    expect(fixture.renderPlanIds).toEqual([
      "plan-balanced-r1",
      "plan-pace-r1",
    ]);
    expect(fixture.activatePlanIds).toEqual(["plan-balanced-r1"]);
    expect(result.session.output?.autoRoughCutRun).toEqual(result.summary);
    expect(fixture.sessions).toHaveLength(2);
    expect(progress).toHaveBeenCalledWith(expect.objectContaining({
      stage: "analysis",
      current: 2,
      total: 2,
      itemProgress: 61,
      message: expect.stringContaining("shots · 正在打标"),
    }));
  });

  it("keeps and renders the initial machine plan when Critic is unavailable", async () => {
    const fixture = fakeApi({ criticFails: true });
    const result = await runAutoRoughCutWorkflow(
      fixture.api,
      selection,
      {
        goal: "旅行短片",
        targetDurationSec: 60,
        canvas: { width: 1920, height: 1080, fps: 25 },
        variantCount: 2,
      },
      {
        createId: () => "session-id",
        now: () => Date.parse("2026-07-27T00:00:00.000Z"),
      },
    );

    expect(fixture.renderPlanIds).toEqual(["plan-balanced", "plan-pace"]);
    expect(result.summary.variants.every((entry) =>
      entry.criticStatus === "failed"
      && entry.error === "Critic unavailable"
      && entry.preview
    )).toBe(true);
  });

  it("analyzes two independent source files concurrently", async () => {
    const fixture = fakeApi({ criticFails: true });
    const files = ["a.mp4", "b.mp4", "c.mp4"].map((filename) => ({
      videoId: `video-${filename[0]}`,
      filePath: `C:\\素材\\${filename}`,
      filename,
    }));
    const completedIds = new Set<string>();
    let listCallCount = 0;
    let inFlight = 0;
    let maximumInFlight = 0;
    fixture.api.listVideos = async () => {
      listCallCount += 1;
      if (listCallCount === 1) return [];
      return files.map((entry) => ({
        id: entry.videoId,
        title: entry.filename,
        sourceType: "local" as const,
        localPath: entry.filePath,
        durationSec: 10,
        width: 1920,
        height: 1080,
        orientation: "landscape" as const,
        videoRole: "asset" as const,
        status: completedIds.has(entry.videoId)
          ? "completed" as const
          : "ready" as const,
        tags: [],
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:01.000Z",
      }));
    };
    fixture.api.inspectVideoPath = async (filePath) => ({
      filePath,
      mediaUrl: filePath,
      filename: filePath.split("\\").at(-1) || filePath,
      durationSec: 10,
      width: 1920,
      height: 1080,
      orientation: "landscape",
      hasAudio: true,
    });
    fixture.api.listShots = async () => [];
    fixture.api.getVideoUnderstanding = async () => null;
    fixture.api.ensureVideoUnderstanding = async ({ videoId }) => {
      inFlight += 1;
      maximumInFlight = Math.max(maximumInFlight, inFlight);
      await new Promise((resolve) => setTimeout(resolve, 20));
      completedIds.add(videoId);
      inFlight -= 1;
      return {
        id: `understanding-${videoId}`, videoId, schemaVersion: 1,
        pipelineVersion: "video-understanding-v1", sourceFingerprint: { size: 1, mtimeMs: 1 },
        status: "completed",
        requestedLevel: "editing",
        completedCapabilities: ["media", "shots", "transcript", "shot_descriptions", "persons", "events", "speakers"],
        durationSec: 10, shots: [], persons: [], limitations: [],
        generatedAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:01.000Z",
      };
    };

    await runAutoRoughCutWorkflow(
      fixture.api,
      {
        directoryPath: "C:\\素材",
        files,
        excludedHoldoutFiles: [],
        skippedEntryCount: 0,
      },
      {
        goal: "旅行短片",
        targetDurationSec: 60,
        canvas: { width: 1920, height: 1080, fps: 25 },
        variantCount: 2,
      },
    );

    expect(maximumInFlight).toBe(2);
  });
});
