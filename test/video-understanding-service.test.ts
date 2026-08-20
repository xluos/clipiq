import { describe, expect, it, vi } from "vitest";
import type { VideoUnderstanding } from "../src/types";
import { ensureVideoUnderstood } from "../src/lib/video-understanding-service";

function understanding(capabilities: VideoUnderstanding["completedCapabilities"]): VideoUnderstanding {
  return {
    id: "u", videoId: "v", schemaVersion: 1, pipelineVersion: "v1",
    sourceFingerprint: { size: 1, mtimeMs: 1 }, status: "completed", requestedLevel: "semantic",
    completedCapabilities: capabilities, durationSec: 10, shots: [], persons: [], limitations: [],
    generatedAt: "2026-08-19T00:00:00.000Z", updatedAt: "2026-08-19T00:00:00.000Z",
  };
}

describe("video understanding renderer service", () => {
  it("semantic 完整时冷读复用，不发起写请求", async () => {
    const existing = understanding(["media", "shots", "transcript", "shot_descriptions", "persons"]);
    const api = {
      getVideoUnderstanding: vi.fn(async () => existing),
      ensureVideoUnderstanding: vi.fn(),
      listShots: vi.fn(async () => []),
    };
    const result = await ensureVideoUnderstood(api, "v", { level: "semantic" });
    expect(result.reused).toBe(true);
    expect(api.ensureVideoUnderstanding).not.toHaveBeenCalled();
  });

  it("editing 缺能力时只请求等级升级", async () => {
    const existing = understanding(["media", "shots", "transcript", "shot_descriptions", "persons"]);
    const upgraded = { ...existing, requestedLevel: "editing" as const, completedCapabilities: [...existing.completedCapabilities, "events", "speakers"] as VideoUnderstanding["completedCapabilities"] };
    const api = {
      getVideoUnderstanding: vi.fn(async () => existing),
      ensureVideoUnderstanding: vi.fn(async () => upgraded),
      listShots: vi.fn(async () => []),
    };
    await ensureVideoUnderstood(api, "v", { level: "editing" });
    expect(api.ensureVideoUnderstanding).toHaveBeenCalledWith({ videoId: "v", level: "editing", forceCapabilities: undefined });
  });
});
