import { describe, expect, it, vi } from "vitest";
import {
  ensureVideoAnalyzed,
  needsVideoAnalysis,
} from "../src/lib/video-analysis-service";
import type { Analysis, Shot, Video } from "../src/types";

const video = {
  id: "video-1",
  title: "素材一",
  sourceType: "local",
  durationSec: 10,
  width: 1920,
  height: 1080,
  orientation: "landscape",
  videoRole: "asset",
  status: "completed",
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
} satisfies Video;

const shot = {
  id: "shot-1",
  videoId: video.id,
  assetProjectId: video.id,
  shotIndex: 1,
  startSec: 0,
  endSec: 10,
  description: "人物走入园林",
  usageTags: ["action"],
} satisfies Shot;

const analysis = {
  id: "analysis-1",
  videoId: video.id,
  pipelineId: "builtin-pipeline",
  status: "completed",
  startedAt: "2026-01-01T00:00:00.000Z",
  completedAt: "2026-01-01T00:00:01.000Z",
  createdAt: "2026-01-01T00:00:00.000Z",
} satisfies Analysis;

describe("shared video analysis service", () => {
  it("reuses the canonical shots for an analyzed video", async () => {
    const analyzeVideo = vi.fn();
    const result = await ensureVideoAnalyzed({
      listShots: vi.fn(async () => [shot]),
      analyzeVideo,
    }, video);

    expect(result).toEqual({ reused: true, shots: [shot] });
    expect(analyzeVideo).not.toHaveBeenCalled();
  });

  it("runs the same analysis pipeline when evidence is missing", async () => {
    const listShots = vi.fn(async () => [shot]);
    const analyzeVideo = vi.fn(async () => analysis);
    const result = await ensureVideoAnalyzed({
      listShots,
      analyzeVideo,
    }, { ...video, status: "ready" });

    expect(analyzeVideo).toHaveBeenCalledWith({
      videoId: video.id,
      pipelineId: "builtin-pipeline",
    });
    expect(result).toEqual({
      reused: false,
      analysis,
      shots: [shot],
    });
  });

  it("treats completed rows without reusable shots as incomplete", () => {
    expect(needsVideoAnalysis(video, [])).toBe(true);
    expect(needsVideoAnalysis(video, [shot])).toBe(false);
  });
});
