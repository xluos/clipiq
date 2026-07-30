const SECOND_US = 1_000_000;
const ROUNDING_STEP_US = 5 * SECOND_US;
const MINIMUM_AUTO_DURATION_US = 30 * SECOND_US;

export type AutomaticDurationRecommendationInput = {
  uniqueUsefulDurationUs: number;
};

/**
 * Auto mode grows with independent useful content, but it is not a retention
 * quota. Longer source sets produce longer edits while progressively stronger
 * compression keeps setup chatter and low-value tails from being used merely
 * to hit a percentage.
 */
export function recommendAutomaticTargetDurationUs(
  input: AutomaticDurationRecommendationInput,
): number {
  const uniqueUsefulDurationUs = Math.max(
    0,
    Math.round(Number(input.uniqueUsefulDurationUs) || 0),
  );
  const usefulSeconds = uniqueUsefulDurationUs / SECOND_US;
  const firstTwoMinutes = Math.min(usefulSeconds, 120);
  const nextEightMinutes = Math.min(Math.max(0, usefulSeconds - 120), 480);
  const longTail = Math.max(0, usefulSeconds - 600);
  const editorialTargetSeconds = usefulSeconds <= 0
    ? 0
    : 20
      + firstTwoMinutes * 0.45
      + nextEightMinutes * 0.3
      + longTail * 0.2;
  const unroundedTargetUs = Math.max(
    MINIMUM_AUTO_DURATION_US,
    Math.round(editorialTargetSeconds * SECOND_US),
  );
  return Math.ceil(unroundedTargetUs / ROUNDING_STEP_US) * ROUNDING_STEP_US;
}
