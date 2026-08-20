import { describe, expect, it } from "vitest";
import type { UnderstoodShot } from "../src/types";
import { deriveEventSegments } from "../electron/understanding/event-segmentation";

function baseShot(): UnderstoodShot {
  return {
    id: "shot-1", videoId: "v", understandingId: "u", index: 0,
    startSec: 10, endSec: 30, boundarySource: "scene_cut",
    keyframes: [], personIds: [], evidence: [], transcriptSegments: [],
  };
}

describe("editing event segmentation", () => {
  it("只在真实字幕停顿候选间建立连续事件", () => {
    const shot = baseShot();
    shot.transcriptSegments = [
      { startSec: 11, endSec: 14, text: "走进大厅" },
      { startSec: 17, endSec: 20, text: "寻找登机口" },
      { startSec: 20.2, endSec: 24, text: "准备登机" },
    ];
    const result = deriveEventSegments([shot]);
    expect(result.eventCount).toBe(2);
    expect(result.shots[0].eventSegments).toEqual([
      expect.objectContaining({ startSec: 10, endSec: 15.5, summary: "走进大厅" }),
      expect.objectContaining({ startSec: 15.5, endSec: 30, summary: "寻找登机口 准备登机" }),
    ]);
  });

  it("证据不足时不按等距伪造事件", () => {
    const result = deriveEventSegments([baseShot()]);
    expect(result.eventCount).toBe(0);
    expect(result.shots[0].eventSegments).toBeUndefined();
    expect(result.limitations[0].code).toBe("EVENT_BOUNDARY_EVIDENCE_INSUFFICIENT");
  });
});
