import { describe, expect, it } from "vitest";
import {
  buildCanonicalShotBoundaries,
  representativeFrameTimes,
  validateCanonicalShotTimeline,
} from "../electron/understanding/shot-boundaries";
import { createUnderstandingPerformanceBudget } from "../electron/understanding/performance-budget";

describe("canonical shot boundaries", () => {
  it("rounds scene cuts before building adjacent ranges", () => {
    const shots = buildCanonicalShotBoundaries(
      "video-precise",
      12.34567,
      [3.333333, 8.888888],
    );
    expect(validateCanonicalShotTimeline(shots, 12.346)).toEqual([]);
    expect(shots[0].endSec).toBe(shots[1].startSec);
    expect(shots[1].endSec).toBe(shots[2].startSec);
  });

  it("清理非法切点、合并过短区间，并保持连续覆盖", () => {
    const shots = buildCanonicalShotBoundaries(
      "video-1",
      10,
      [-1, 0, 0.1, 2, 2.2, 7, 11, Number.NaN],
    );
    expect(shots.map((shot) => [shot.startSec, shot.endSec])).toEqual([
      [0, 2],
      [2, 7],
      [7, 10],
    ]);
    expect(shots.every((shot) => shot.boundarySource === "scene_cut")).toBe(true);
    expect(validateCanonicalShotTimeline(shots, 10)).toEqual([]);
  });

  it("没有真实切点时明确标记 fallback_partition", () => {
    const shots = buildCanonicalShotBoundaries("video-2", 25, [], {
      fallbackSegmentSec: 8,
    });
    expect(shots).toHaveLength(4);
    expect(shots[0]).toMatchObject({ startSec: 0, endSec: 6.25 });
    expect(shots.every((shot) => shot.boundarySource === "fallback_partition")).toBe(true);
    expect(validateCanonicalShotTimeline(shots, 25)).toEqual([]);
  });

  it("稳定 ID 只由视频与真实时间范围决定", () => {
    const first = buildCanonicalShotBoundaries("video-3", 8, [3]);
    const second = buildCanonicalShotBoundaries("video-3", 8, [3]);
    expect(second.map((shot) => shot.id)).toEqual(first.map((shot) => shot.id));
  });

  it("按镜头长度选择 1–3 张代表帧且不越界", () => {
    expect(representativeFrameTimes({ startSec: 2, endSec: 4 })).toEqual([
      { timeSec: 3, role: "middle" },
    ]);
    expect(representativeFrameTimes({ startSec: 10, endSec: 25 })).toEqual([
      { timeSec: 12.25, role: "start" },
      { timeSec: 17.5, role: "middle" },
      { timeSec: 22.75, role: "end" },
    ]);
  });
});

describe("understanding performance budget", () => {
  it("5 分钟 semantic 的硬截止时间不超过视频时长", () => {
    const budget = createUnderstandingPerformanceBudget(300, "semantic");
    expect(budget.targetDurationMs).toBe(150_000);
    expect(budget.hardDeadlineMs).toBe(300_000);
    expect(budget.maximumVisualFrames).toBeLessThanOrEqual(180);
  });

  it("index 保持更严格的 RTF", () => {
    const budget = createUnderstandingPerformanceBudget(300, "index");
    expect(budget.targetDurationMs).toBe(45_000);
    expect(budget.hardDeadlineMs).toBe(105_000);
  });
});
