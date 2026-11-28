import { describe, expect, it } from "vitest";
import {
  candidateFrameCount,
  targetFrameCount,
} from "../electron/analysis-frame-budget.cjs";

describe("analysis frame budget", () => {
  it("keeps the final timeline density while avoiding one candidate per second", () => {
    expect(targetFrameCount(60, { density: "standard" })).toBe(6);
    expect(candidateFrameCount(60, { density: "standard" }, true, 8)).toBe(18);
    expect(targetFrameCount(240, { density: "standard" })).toBe(12);
    expect(candidateFrameCount(240, { density: "standard" }, true, 20)).toBe(36);
    expect(candidateFrameCount(309, { density: "standard" }, true, 24)).toBe(45);
  });

  it("keeps every detected scene represented", () => {
    expect(candidateFrameCount(60, { density: "sparse" }, true, 27)).toBe(27);
    expect(candidateFrameCount(600, { density: "standard" }, true, 250)).toBe(250);
  });

  it("uses only the final budget when local prefiltering is unavailable", () => {
    expect(candidateFrameCount(600, { density: "dense" }, false, 100)).toBe(
      targetFrameCount(600, { density: "dense" }),
    );
  });

  it("increases candidate coverage with density", () => {
    const sparse = candidateFrameCount(300, { density: "sparse" }, true, 10);
    const standard = candidateFrameCount(300, { density: "standard" }, true, 10);
    const dense = candidateFrameCount(300, { density: "dense" }, true, 10);
    expect(sparse).toBeLessThan(standard);
    expect(standard).toBeLessThan(dense);
  });

  it("preserves generous coverage for dense/detailed modes and longer videos without starving visual context", () => {
    const dense10Min = targetFrameCount(600, { density: "dense", mode: "standard" });
    const denseDetailed10Min = targetFrameCount(600, { density: "dense", mode: "detailed" });
    expect(dense10Min).toBeGreaterThan(50);
    expect(denseDetailed10Min).toBeGreaterThan(dense10Min);

    const denseDetailed20Min = targetFrameCount(1200, { density: "dense", mode: "detailed" });
    expect(denseDetailed20Min).toBeGreaterThan(100);

    // Very long videos remain bounded cleanly
    expect(targetFrameCount(7200, { density: "dense", mode: "detailed" })).toBeLessThanOrEqual(240);
  });
});
