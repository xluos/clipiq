import { describe, expect, it } from "vitest";
import { preservePostSpeechVisualTail } from "../electron/editing/visual-continuity";
import type {
  VideoClipEventEvidence,
  VideoClipSubtitleEvidence,
} from "../src/types";

const subtitles: VideoClipSubtitleEvidence[] = [{
  startUs: 1_000_000,
  endUs: 5_000_000,
  text: "镜头还没有结束",
  words: [
    { text: "镜头", startUs: 3_800_000, endUs: 4_300_000 },
    { text: "还没有结束", startUs: 4_300_000, endUs: 5_000_000 },
  ],
}];

const events: VideoClipEventEvidence[] = [{
  startUs: 3_000_000,
  endUs: 6_600_000,
  summary: "人物说完后继续完成动作",
  granularity: "segment",
  source: "analysis_node",
}];

describe("对白后的视觉收尾", () => {
  it("优先保留到仍在延续的视觉事件结束", () => {
    expect(preservePostSpeechVisualTail(
      5_220_000,
      9_000_000,
      subtitles,
      events,
    )).toBe(6_600_000);
  });

  it("没有事件证据时至少保留一秒无声画面", () => {
    expect(preservePostSpeechVisualTail(
      5_220_000,
      9_000_000,
      subtitles,
    )).toBe(6_000_000);
  });

  it("不会为了视觉尾帧跨过紧邻的下一句对白", () => {
    expect(preservePostSpeechVisualTail(
      5_220_000,
      9_000_000,
      [...subtitles, {
        startUs: 5_600_000,
        endUs: 7_000_000,
        text: "下一句",
        words: [{ text: "下一句", startUs: 5_600_000, endUs: 7_000_000 }],
      }],
      events,
    )).toBe(5_220_000);
  });

  it("已经有足够收尾时保持原裁切点", () => {
    expect(preservePostSpeechVisualTail(
      6_200_000,
      9_000_000,
      subtitles,
      events,
    )).toBe(6_200_000);
  });
});
