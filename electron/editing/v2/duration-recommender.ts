import type { PacingDensity } from "../../../src/types";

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

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function snapDurationStep(sec: number, minSec: number, maxSec: number): number {
  const clamped = clamp(sec, minSec, maxSec);
  if (maxSec - minSec <= 25) return Math.round(clamped);
  const step = clamped <= 240 ? 5 : 15;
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
