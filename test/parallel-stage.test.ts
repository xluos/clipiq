import { describe, expect, it } from "vitest";

import { startParallelStage } from "../electron/parallel-stage.cjs";

describe("startParallelStage", () => {
  it("records an overlapping stage without rejecting the pipeline", async () => {
    const timings: Array<Record<string, unknown>> = [];
    let clock = 100;
    const state = startParallelStage({
      stage: "人物分析",
      timings,
      meta: { parallelWith: "main-analysis" },
      now: () => clock,
      task: async () => {
        clock = 175;
        return { trackCount: 2 };
      },
    });

    expect(state.settled).toBe(false);
    const outcome = await state.promise;

    expect(outcome).toEqual({ ok: true, value: { trackCount: 2 } });
    expect(state.settled).toBe(true);
    expect(timings).toEqual([{
      stage: "人物分析",
      durationMs: 75,
      meta: {
        parallelWith: "main-analysis",
        parallel: true,
      },
    }]);
  });

  it("isolates a background failure for the caller to downgrade", async () => {
    const error = new Error("YuNet unavailable");
    const state = startParallelStage({
      stage: "人物分析",
      timings: [],
      task: () => {
        throw error;
      },
    });

    await expect(state.promise).resolves.toEqual({ ok: false, error });
    expect(state.settled).toBe(true);
  });
});
