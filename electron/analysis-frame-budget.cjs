/**
 * Frames that survive local prefiltering and are available to the timeline and
 * main analysis. The floor preserves useful coverage for very short clips,
 * while the upper cap scales generously for dense/detailed modes and longer
 * videos without starving visual context.
 */
function targetFrameCount(durationSec, options) {
  const density = options?.density || "standard";
  const mode = options?.mode || "standard";
  const base = density === "dense" ? 6 : density === "sparse" ? 2 : 3;
  const detailBoost = mode === "detailed" ? 2 : mode === "quick" ? -1 : 0;
  const durationMin = Math.max(0.5, Math.max(0, durationSec) / 60);
  const ratePerMin = Math.max(1, base + detailBoost);
  const target = Math.round(durationMin * ratePerMin);
  const upper = Math.min(240, Math.max(60, Math.round(durationMin * 10)));
  return Math.max(6, Math.min(upper, target));
}

/**
 * Candidate frames shown to the local prefilter.
 *
 * Oversamples the desired output and adds a coarse temporal coverage floor.
 * Scene count remains a hard floor, so every detected shot still gets an
 * anchor frame.
 */
function candidateFrameCount(
  durationSec,
  options,
  hasLocalPrefilter,
  scenesCount = 0,
) {
  const finalCount = targetFrameCount(durationSec, options);
  if (!hasLocalPrefilter) return finalCount;

  const density = options?.density || "standard";
  const oversample = density === "dense" ? 4 : density === "sparse" ? 2 : 3;
  const coverageIntervalSec = density === "dense" ? 5 : density === "sparse" ? 12 : 8;
  const durationCoverage = Math.ceil(Math.max(0, durationSec) / coverageIntervalSec);

  return Math.max(
    finalCount,
    Math.max(0, Math.floor(scenesCount)),
    finalCount * oversample,
    durationCoverage,
  );
}

module.exports = {
  targetFrameCount,
  candidateFrameCount,
};
