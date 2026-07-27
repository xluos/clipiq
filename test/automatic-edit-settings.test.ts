import { describe, expect, it } from "vitest";
import {
  recommendAutomaticTargetDurationUs,
} from "../electron/editing/automatic-edit-settings";

describe("automatic edit settings", () => {
  it("scales target duration with independent useful content", () => {
    expect(recommendAutomaticTargetDurationUs({
      uniqueUsefulDurationUs: 140_000_000,
      minimumUsefulContentRecall: 0.8,
    })).toBe(115_000_000);

    expect(recommendAutomaticTargetDurationUs({
      uniqueUsefulDurationUs: 600_000_000,
      minimumUsefulContentRecall: 0.8,
    })).toBe(480_000_000);
  });

  it("keeps very small cases usable and rounds to five seconds", () => {
    expect(recommendAutomaticTargetDurationUs({
      uniqueUsefulDurationUs: 12_000_000,
    })).toBe(30_000_000);

    expect(recommendAutomaticTargetDurationUs({
      uniqueUsefulDurationUs: 101_000_000,
    })).toBe(85_000_000);
  });
});
