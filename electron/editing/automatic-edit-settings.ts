const SECOND_US = 1_000_000;
const ROUNDING_STEP_US = SECOND_US;

export type AutomaticDurationRecommendationInput = {
  uniqueUsefulDurationUs: number;
};

/**
 * Auto mode has no user-supplied duration ceiling. The editorial target is
 * derived from independently useful material, preserving most short stories
 * and applying only moderate compression to very large libraries.
 */
export function recommendAutomaticTargetDurationUs(
  input: AutomaticDurationRecommendationInput,
): number {
  const uniqueUsefulDurationUs = Math.max(
    0,
    Math.round(Number(input.uniqueUsefulDurationUs) || 0),
  );
  const usefulSeconds = uniqueUsefulDurationUs / SECOND_US;
  if (usefulSeconds <= 0) return 0;
  const firstTwoMinutes = Math.min(usefulSeconds, 120);
  const nextEightMinutes = Math.min(Math.max(0, usefulSeconds - 120), 480);
  const longTail = Math.max(0, usefulSeconds - 600);
  const editorialTargetSeconds = firstTwoMinutes * 0.9
    + nextEightMinutes * 0.82
    + longTail * 0.72;
  const unroundedTargetUs = Math.min(
    uniqueUsefulDurationUs,
    Math.max(SECOND_US, Math.round(editorialTargetSeconds * SECOND_US)),
  );
  return Math.ceil(unroundedTargetUs / ROUNDING_STEP_US) * ROUNDING_STEP_US;
}
