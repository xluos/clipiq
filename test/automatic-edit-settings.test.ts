import { describe, expect, it } from "vitest";
import {
  recommendAutomaticTargetDurationUs,
} from "../electron/editing/automatic-edit-settings";

describe("automatic edit settings", () => {
  it("scales target duration with independent useful content", () => {
    expect(recommendAutomaticTargetDurationUs({
      uniqueUsefulDurationUs: 140_000_000,
    })).toBe(125_000_000);

    expect(recommendAutomaticTargetDurationUs({
      uniqueUsefulDurationUs: 600_000_000,
    })).toBe(502_000_000);
  });

  it("does not pad small stories and rounds to one second", () => {
    expect(recommendAutomaticTargetDurationUs({
      uniqueUsefulDurationUs: 12_000_000,
    })).toBe(11_000_000);

    expect(recommendAutomaticTargetDurationUs({
      uniqueUsefulDurationUs: 101_000_000,
    })).toBe(91_000_000);
  });

  it("keeps growing for large libraries without turning growth into a retention quota", () => {
    const tenMinutes = recommendAutomaticTargetDurationUs({
      uniqueUsefulDurationUs: 600_000_000,
    });
    const oneHour = recommendAutomaticTargetDurationUs({
      uniqueUsefulDurationUs: 3_600_000_000,
    });

    expect(oneHour).toBeGreaterThan(tenMinutes);
    expect(oneHour).toBeGreaterThan(3_600_000_000 * 0.7);
  });
});
