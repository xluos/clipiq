import type { PacingDensity } from "../types";

export type DurationRecommendationInput = {
  totalRawDurationSec: number;
  clipCount: number;
  usableDurationSec?: number;
  stylePreset?: string;
  targetPlatform?: string;
};

export type DurationRecommendation = {
  recommendedSec: number;
  minSec: number;
  maxSec: number;
  compressionRatio: number;
};

export type PacingProfile = {
  density: PacingDensity;
  label: string;
  targetAslSec: number;
  summary: string;
  ratioToRecommended: number;
};

export const SLIDER_RESOLUTION = 1000;
const KNEE_SLIDER_POS = 650;
const KNEE_DURATION_SEC = 180;

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function snapDurationStep(sec: number, minSec: number, maxSec: number): number {
  const clamped = clamp(sec, minSec, maxSec);
  if (maxSec - minSec <= 25) return Math.round(clamped);
  const step = clamped <= 90 ? 5 : clamped <= 240 ? 5 : 15;
  const snapped = Math.round(clamped / step) * step;
  return clamp(snapped, minSec, maxSec);
}

function resolveStyleFactor(stylePreset?: string): number {
  switch (stylePreset) {
    case "highlight_reel":
      return 0.68;
    case "slow_vlog":
    case "documentary":
      return 1.4;
    case "talking_head":
      return 1.65;
    case "vlog":
    case "freeform":
    default:
      return 1.0;
  }
}

function resolvePlatformFactor(targetPlatform?: string): number {
  const text = String(targetPlatform || "").toLowerCase();
  if (!text) return 1.0;
  if (text.includes("抖音") || text.includes("小红书") || text.includes("tiktok")) {
    return 0.88;
  }
  if (text.includes("youtube") || text.includes("知识") || text.includes("测评")) {
    return 1.08;
  }
  return 1.0;
}

/**
 * Computes recommended final duration and slider bounds from raw footage volume.
 * Calibrated for unscripted multi-clip Vlog footage:
 *   ~2 min raw  -> ~40s
 *   ~10 min raw -> ~1m50s (110s)
 *   ~30 min raw -> ~3m30s (210s)
 *   ~60 min raw -> ~5m00s (300s)
 */
export function recommendTargetDuration(
  input: DurationRecommendationInput,
): DurationRecommendation {
  const rawTotal = Math.max(0, Number(input.totalRawDurationSec) || 0);
  const clipCount = Math.max(0, Math.floor(Number(input.clipCount) || 0));

  if (rawTotal <= 0) {
    return {
      recommendedSec: 60,
      minSec: 15,
      maxSec: 180,
      compressionRatio: 0.2,
    };
  }

  // If Stage 2 usable duration is already known, blend it with raw saturation curve
  const effectiveSourceSec =
    input.usableDurationSec != null && input.usableDurationSec > 0
      ? Math.min(rawTotal, input.usableDurationSec * 1.25)
      : rawTotal;

  let baseSec: number;
  if (input.stylePreset === "talking_head") {
    const t1 = Math.min(effectiveSourceSec, 180);
    const t2 = Math.min(Math.max(0, effectiveSourceSec - 180), 420);
    const t3 = Math.max(0, effectiveSourceSec - 600);
    baseSec = t1 * 0.6 + t2 * 0.48 + t3 * 0.35;
  } else {
    const t1 = Math.min(effectiveSourceSec, 180);
    const t2 = Math.min(Math.max(0, effectiveSourceSec - 180), 420);
    const t3 = Math.min(Math.max(0, effectiveSourceSec - 600), 1200);
    const t4 = Math.max(0, effectiveSourceSec - 1800);
    baseSec = t1 * 0.33 + t2 * 0.12 + t3 * 0.085 + t4 * 0.05;
  }

  const avgClipSec = clipCount > 0 ? rawTotal / clipCount : rawTotal;
  const diversityFactor =
    clipCount >= 12 && avgClipSec <= 10
      ? 1.06
      : clipCount <= 2 && avgClipSec >= 120
        ? 0.9
        : 1.0;

  const styleFactor =
    input.stylePreset === "talking_head" ? 1.0 : resolveStyleFactor(input.stylePreset);
  const platformFactor = resolvePlatformFactor(input.targetPlatform);
  const unroundedRec = baseSec * styleFactor * platformFactor * diversityFactor;

  if (rawTotal <= 20) {
    const minSec = Math.max(3, Math.floor(rawTotal * 0.35));
    const maxSec = Math.max(minSec + 2, Math.ceil(rawTotal * 0.95));
    const recommendedSec = clamp(Math.round(rawTotal * 0.65), minSec, maxSec);
    return {
      recommendedSec,
      minSec,
      maxSec,
      compressionRatio: Number((recommendedSec / rawTotal).toFixed(3)),
    };
  }

  const hardCeiling = Math.max(20, Math.floor(rawTotal * 0.88));
  const minSec = Math.min(
    Math.max(10, hardCeiling - 10),
    Math.max(15, Math.round((unroundedRec * 0.35) / 5) * 5),
  );
  const desiredMax = Math.max(unroundedRec * 2.35, unroundedRec + 60, 45);
  const maxSec = Math.max(
    minSec + 10,
    Math.min(hardCeiling, Math.round(desiredMax / 5) * 5),
  );
  const recommendedSec = snapDurationStep(unroundedRec, minSec, maxSec);

  return {
    recommendedSec,
    minSec,
    maxSec,
    compressionRatio: Number((recommendedSec / rawTotal).toFixed(3)),
  };
}

/**
 * Maps a slider position in [0, 1000] to seconds using a piecewise non-linear scale
 * when maxSec > 210s so short/mid durations (15s..3m) get 65% of slider travel.
 */
export function sliderPosToDurationSec(
  pos: number,
  minSec: number,
  maxSec: number,
): number {
  if (maxSec <= minSec) return minSec;
  const t = clamp(pos, 0, SLIDER_RESOLUTION) / SLIDER_RESOLUTION;
  const useKnee = minSec < KNEE_DURATION_SEC && maxSec > 240;

  let rawSec: number;
  if (!useKnee) {
    rawSec = minSec + t * (maxSec - minSec);
  } else {
    const kneeRatio = KNEE_SLIDER_POS / SLIDER_RESOLUTION;
    if (t <= kneeRatio) {
      rawSec = minSec + (t / kneeRatio) * (KNEE_DURATION_SEC - minSec);
    } else {
      rawSec =
        KNEE_DURATION_SEC +
        ((t - kneeRatio) / (1 - kneeRatio)) * (maxSec - KNEE_DURATION_SEC);
    }
  }
  return snapDurationStep(rawSec, minSec, maxSec);
}

export function durationSecToSliderPos(
  sec: number,
  minSec: number,
  maxSec: number,
): number {
  if (maxSec <= minSec) return 0;
  const clamped = clamp(sec, minSec, maxSec);
  const useKnee = minSec < KNEE_DURATION_SEC && maxSec > 240;

  if (!useKnee) {
    return Math.round(((clamped - minSec) / (maxSec - minSec)) * SLIDER_RESOLUTION);
  }
  if (clamped <= KNEE_DURATION_SEC) {
    return Math.round(
      ((clamped - minSec) / (KNEE_DURATION_SEC - minSec)) * KNEE_SLIDER_POS,
    );
  }
  return Math.round(
    KNEE_SLIDER_POS +
      ((clamped - KNEE_DURATION_SEC) / (maxSec - KNEE_DURATION_SEC)) *
        (SLIDER_RESOLUTION - KNEE_SLIDER_POS),
  );
}

export function derivePacingProfile(
  targetSec: number,
  recommendedSec: number,
): PacingProfile {
  const safeRec = Math.max(5, recommendedSec);
  const ratio = targetSec / safeRec;
  if (ratio < 0.78) {
    return {
      density: "compact",
      label: "高密快切",
      targetAslSec: 1.8,
      summary: "高密快切 · 镜长 ~1.8s",
      ratioToRecommended: Number(ratio.toFixed(2)),
    };
  }
  if (ratio > 1.25) {
    return {
      density: "relaxed",
      label: "舒展留白",
      targetAslSec: 4.2,
      summary: "舒展留白 · 镜长 ~4.2s",
      ratioToRecommended: Number(ratio.toFixed(2)),
    };
  }
  return {
    density: "balanced",
    label: "均衡叙事",
    targetAslSec: 2.8,
    summary: "均衡叙事 · 镜长 ~2.8s",
    ratioToRecommended: Number(ratio.toFixed(2)),
  };
}

export function formatDurationClock(sec: number): string {
  const rounded = Math.max(0, Math.round(sec));
  const m = Math.floor(rounded / 60);
  const s = rounded % 60;
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}
