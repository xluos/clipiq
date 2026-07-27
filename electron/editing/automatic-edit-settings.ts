const SECOND_US = 1_000_000;
const ROUNDING_STEP_US = 5 * SECOND_US;
const MINIMUM_AUTO_DURATION_US = 30 * SECOND_US;

export type AutomaticDurationRecommendationInput = {
  uniqueUsefulDurationUs: number;
  minimumUsefulContentRecall?: number;
};

/**
 * Auto mode follows the amount of independent useful content rather than raw
 * footage duration. Duplicate and rejected ranges have already been removed by
 * the useful-content inventory before this function runs.
 */
export function recommendAutomaticTargetDurationUs(
  input: AutomaticDurationRecommendationInput,
): number {
  const uniqueUsefulDurationUs = Math.max(
    0,
    Math.round(Number(input.uniqueUsefulDurationUs) || 0),
  );
  const minimumUsefulContentRecall = input.minimumUsefulContentRecall == null
    ? 0.8
    : Math.max(0, Math.min(1, Number(input.minimumUsefulContentRecall) || 0));
  const requiredUsefulDurationUs = Math.ceil(
    uniqueUsefulDurationUs * minimumUsefulContentRecall,
  );
  const unroundedTargetUs = Math.max(
    MINIMUM_AUTO_DURATION_US,
    requiredUsefulDurationUs,
  );
  return Math.ceil(unroundedTargetUs / ROUNDING_STEP_US) * ROUNDING_STEP_US;
}
