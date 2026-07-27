import { describe, expect, it } from "vitest";
import { buildAutomaticVideoTags } from "../electron/editing/analysis-tags";
import type { Shot } from "../src/types";

describe("analysis tags", () => {
  it("merges manual tags with reusable content tags", () => {
    const shots = [{
      id: "shot-1",
      videoId: "video-1",
      assetProjectId: "video-1",
      shotIndex: 1,
      startSec: 0,
      endSec: 10,
      description: "人物在湖边说话",
      subtitleText: "今天天气很好",
      usageTags: ["hook", "highlight"],
    }] satisfies Shot[];

    expect(buildAutomaticVideoTags({
      existingTags: ["客户项目"],
      detectedGenre: "travel",
      orientation: "landscape",
      shots,
      report: {
        personAnalysis: {
          status: "completed",
          videoId: "video-1",
          analyzedFrameCount: 5,
          trackCount: 1,
          appearanceCount: 1,
          embeddingTrackCount: 1,
          sampledFrameCount: 5,
          sampleIntervalSec: 1,
          downsampled: false,
        },
      },
    })).toEqual([
      "客户项目",
      "旅行",
      "横屏",
      "有人物",
      "有对白",
      "精彩",
      "开场",
    ]);
  });
});
