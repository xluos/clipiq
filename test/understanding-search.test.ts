import { createRequire } from "node:module";
import { afterEach, describe, expect, it } from "vitest";
import type { DatabaseSync as Database } from "node:sqlite";
import type { UnderstoodShot, VideoUnderstanding } from "../src/types";
import { buildDeterministicChapters } from "../electron/understanding/chapters";
import { createUnderstandingSearchRepository } from "../electron/repositories/understanding-search-repository";

const runtimeRequire = createRequire(import.meta.url);
const { DatabaseSync } = runtimeRequire("node:sqlite") as typeof import("node:sqlite");
const databases: Database[] = [];

function shot(index: number, description: string, transcript = ""): UnderstoodShot {
  return {
    id: `shot-${index}`, videoId: "video-1", understandingId: "u-1", index,
    startSec: index * 10, endSec: index * 10 + 10, boundarySource: "scene_cut",
    description, descriptionConfidence: 0.9,
    keyframes: [], personIds: [],
    transcriptSegments: transcript ? [{ startSec: index * 10, endSec: index * 10 + 5, text: transcript }] : [],
    evidence: [{ id: `e-${index}`, source: "vision_model", startSec: index * 10, endSec: index * 10 + 10 }],
  };
}

afterEach(() => {
  for (const db of databases.splice(0)) db.close();
});

describe("understanding chapters", () => {
  it("章节只由连续 Shot 构成且范围完整", () => {
    const chapters = buildDeterministicChapters("video-1", [
      shot(0, "进入机场"), shot(1, "通过安检"), shot(2, "抵达登机口"),
    ], { maximumShots: 2 });
    expect(chapters).toHaveLength(2);
    expect(chapters[0]).toMatchObject({ startSec: 0, endSec: 20, shotIds: ["shot-0", "shot-1"] });
    expect(chapters[1]).toMatchObject({ startSec: 20, endSec: 30, shotIds: ["shot-2"] });
    expect(chapters[0].evidenceIds).toEqual(["e-0", "e-1"]);
  });
});

describe("SQLite FTS understanding index", () => {
  it("检索 Shot 字幕并返回证据时间范围", () => {
    const db = new DatabaseSync(":memory:");
    databases.push(db);
    const repository = createUnderstandingSearchRepository(db);
    const shots = [shot(0, "进入机场大厅"), shot(1, "走向登机口", "准备登机")];
    const understanding: VideoUnderstanding = {
      id: "u-1", videoId: "video-1", schemaVersion: 1, pipelineVersion: "v1",
      sourceFingerprint: { size: 1, mtimeMs: 1 }, status: "completed", requestedLevel: "semantic",
      completedCapabilities: ["media", "shots", "shot_descriptions", "transcript"],
      durationSec: 20, shots, chapters: buildDeterministicChapters("video-1", shots), persons: [], limitations: [],
      generatedAt: "2026-08-19T00:00:00.000Z", updatedAt: "2026-08-19T00:00:00.000Z",
    };
    repository.replaceUnderstanding(understanding, "机场旅行");
    const results = repository.search("登机");
    expect(results[0]).toMatchObject({
      videoId: "video-1", entityType: "shot", entityId: "shot-1", startSec: 10, endSec: 20,
      evidenceIds: ["e-1"],
    });
    repository.replaceUnderstanding({ ...understanding, shots: [shot(0, "离开机场")] }, "返程");
    expect(repository.search("准备登机")).toEqual([]);
  });
});
