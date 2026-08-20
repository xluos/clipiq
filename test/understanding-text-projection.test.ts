import { describe, expect, it } from "vitest";
import type { VideoUnderstanding } from "../src/types";
import {
  buildVideoUnderstandingText,
  formatVideoUnderstandingText,
} from "../electron/understanding/text-projection";

function fixture(): VideoUnderstanding {
  return {
    id: "understanding-1",
    videoId: "video-1",
    schemaVersion: 1,
    pipelineVersion: "test",
    sourceFingerprint: { size: 10, mtimeMs: 20 },
    status: "completed",
    requestedLevel: "editing",
    completedCapabilities: ["media", "shots", "transcript", "shot_descriptions", "chapters", "events"],
    durationSec: 8,
    shots: [{
      id: "shot-1",
      videoId: "video-1",
      understandingId: "understanding-1",
      index: 0,
      startSec: 0,
      endSec: 8,
      boundarySource: "scene_cut",
      description: "人物走进机场大厅",
      keyframes: [],
      transcriptSegments: [{ startSec: 1, endSec: 3, text: "准备出发" }],
      onScreenTextSegments: [{
        id: "ocr-1",
        startSec: 0,
        endSec: 2,
        text: "上海",
        evidenceId: "e-ocr",
      }],
      fusedText: {
        caption: "人物走进机场大厅；对白：准备出发；画面文字：上海",
        keywords: ["机场"],
        evidenceIds: ["e-frame", "e-transcript", "e-ocr"],
      },
      personIds: ["person-1"],
      eventSegments: [{
        startSec: 0,
        endSec: 8,
        summary: "进入机场",
        granularity: "shot",
        source: "shot_description",
      }],
      evidence: [{
        id: "e-frame",
        source: "vision_model",
        startSec: 0,
        endSec: 8,
      }],
    }],
    chapters: [{
      id: "chapter-1",
      startSec: 0,
      endSec: 8,
      shotIds: ["shot-1"],
      summary: "出发前往目的地",
      evidenceIds: ["e-frame"],
    }],
    persons: [],
    limitations: [],
    generatedAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:01.000Z",
  };
}

describe("video understanding text projection", () => {
  it("projects timed multimodal evidence into one downstream document", () => {
    const document = buildVideoUnderstandingText(fixture());
    expect(document.understandingId).toBe("understanding-1");
    expect(document.summary).toContain("出发");
    expect(document.shots[0]).toMatchObject({
      shotId: "shot-1",
      transcript: "准备出发",
      onScreenText: "上海",
      text: expect.stringContaining("机场大厅"),
    });
    expect(document.shots[0].evidenceIds).toEqual([
      "e-frame",
      "e-transcript",
      "e-ocr",
    ]);
  });

  it("formats timecoded prompt text under a context budget", () => {
    const text = formatVideoUnderstandingText(buildVideoUnderstandingText(fixture()), {
      maximumCharacters: 1_000,
    });
    expect(text).toContain("[0.0-8.0s][shot-1]");
    expect(text).toContain("章节");
  });
});
