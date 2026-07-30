import { describe, expect, it } from "vitest";
import {
  recommendAutomaticTargetDurationUs,
} from "../electron/editing/automatic-edit-settings";

describe("automatic edit settings", () => {
  it("scales target duration with independent useful content", () => {
    expect(recommendAutomaticTargetDurationUs({
      uniqueUsefulDurationUs: 140_000_000,
    })).toBe(80_000_000);

    expect(recommendAutomaticTargetDurationUs({
      uniqueUsefulDurationUs: 600_000_000,
    })).toBe(220_000_000);
  });

  it("keeps very small cases usable and rounds to five seconds", () => {
    expect(recommendAutomaticTargetDurationUs({
      uniqueUsefulDurationUs: 12_000_000,
    })).toBe(30_000_000);

    expect(recommendAutomaticTargetDurationUs({
      uniqueUsefulDurationUs: 101_000_000,
    })).toBe(70_000_000);
  });

  it("keeps growing for large libraries without turning growth into a retention quota", () => {
    const tenMinutes = recommendAutomaticTargetDurationUs({
      uniqueUsefulDurationUs: 600_000_000,
    });
    const oneHour = recommendAutomaticTargetDurationUs({
      uniqueUsefulDurationUs: 3_600_000_000,
    });

    expect(oneHour).toBeGreaterThan(tenMinutes);
    expect(oneHour).toBeLessThan(3_600_000_000 * 0.4);
  });
});
