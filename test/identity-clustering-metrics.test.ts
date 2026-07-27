import { describe, expect, it } from "vitest";
import { evaluateIdentityClustering } from "../electron/identity/identity-clustering-metrics";

describe("人物聚类指标", () => {
  it("计算 B-Cubed、singleton 和人物碎片率", () => {
    const metrics = evaluateIdentityClustering([
      {
        appearanceId: "a1",
        videoId: "v1",
        expectedPersonKey: "alice",
        predictedPersonId: "p1",
      },
      {
        appearanceId: "a2",
        videoId: "v2",
        expectedPersonKey: "alice",
        predictedPersonId: "p2",
      },
      {
        appearanceId: "b1",
        videoId: "v3",
        expectedPersonKey: "bob",
        predictedPersonId: "p2",
      },
    ]);

    expect(metrics).toMatchObject({
      itemCount: 3,
      expectedPersonCount: 2,
      predictedPersonCount: 2,
      singletonPredictedPersonCount: 1,
      fragmentedExpectedPersonCount: 1,
      fragmentationRate: 0.5,
      meanPredictedFragmentsPerExpectedPerson: 1.5,
    });
    expect(metrics.bCubedPrecision).toBeCloseTo(2 / 3);
    expect(metrics.bCubedRecall).toBeCloseTo(2 / 3);
    expect(metrics.bCubedF1).toBeCloseTo(2 / 3);
  });

  it("把未分配脸作为独立 singleton，不虚构同一人物", () => {
    const metrics = evaluateIdentityClustering([
      { appearanceId: "a1", videoId: "v1", expectedPersonKey: "alice" },
      { appearanceId: "a2", videoId: "v2", expectedPersonKey: "alice" },
    ]);
    expect(metrics.predictedPersonCount).toBe(2);
    expect(metrics.singletonPredictedPersonCount).toBe(2);
    expect(metrics.bCubedPrecision).toBe(1);
    expect(metrics.bCubedRecall).toBe(0.5);
  });
});
