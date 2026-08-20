import { createHash } from "node:crypto";

export type CanonicalShotBoundary = {
  id: string;
  index: number;
  startSec: number;
  endSec: number;
  boundarySource: "scene_cut" | "fallback_partition";
};

export type BuildShotBoundariesOptions = {
  minimumShotSec?: number;
  fallbackSegmentSec?: number;
  maximumFallbackShots?: number;
};

function roundMillis(value: number): number {
  return Math.round(value * 1000) / 1000;
}

function stableShotId(videoId: string, startSec: number, endSec: number): string {
  const digest = createHash("sha256")
    .update(`${videoId}:${Math.round(startSec * 1000)}:${Math.round(endSec * 1000)}`)
    .digest("hex")
    .slice(0, 12);
  return `${videoId}-shot-${digest}`;
}

function validCuts(candidates: number[], durationSec: number): number[] {
  return [...new Set(candidates.map(Number).map(roundMillis))]
    .filter((cut) => Number.isFinite(cut) && cut > 0 && cut < durationSec)
    .sort((a, b) => a - b);
}

function mergeShortIntervals(cuts: number[], durationSec: number, minimumShotSec: number): number[] {
  const accepted = [0];
  for (const cut of cuts) {
    if (cut - accepted[accepted.length - 1] >= minimumShotSec) accepted.push(cut);
  }
  if (durationSec - accepted[accepted.length - 1] < minimumShotSec && accepted.length > 1) {
    accepted.pop();
  }
  return accepted;
}

export function buildCanonicalShotBoundaries(
  videoId: string,
  durationSec: number,
  sceneCandidates: number[],
  options: BuildShotBoundariesOptions = {},
): CanonicalShotBoundary[] {
  const duration = roundMillis(Math.max(0, Number(durationSec) || 0));
  if (!videoId || duration <= 0) return [];
  const minimumShotSec = Math.max(0.2, options.minimumShotSec ?? 0.6);
  const sceneCuts = mergeShortIntervals(
    validCuts(sceneCandidates || [], duration),
    duration,
    minimumShotSec,
  );

  let starts = sceneCuts;
  let boundarySource: CanonicalShotBoundary["boundarySource"] = "scene_cut";
  if (sceneCuts.length <= 1) {
    boundarySource = "fallback_partition";
    const targetSegmentSec = Math.max(minimumShotSec, options.fallbackSegmentSec ?? 8);
    const maximumShots = Math.max(1, options.maximumFallbackShots ?? 120);
    const count = Math.max(1, Math.min(maximumShots, Math.ceil(duration / targetSegmentSec)));
    starts = Array.from({ length: count }, (_, index) => roundMillis(index * duration / count));
  }

  return starts.map((startSec, index) => {
    const endSec = roundMillis(starts[index + 1] ?? duration);
    return {
      id: stableShotId(videoId, startSec, endSec),
      index,
      startSec,
      endSec,
      boundarySource,
    };
  });
}

export function representativeFrameTimes(
  shot: Pick<CanonicalShotBoundary, "startSec" | "endSec">,
  maximumFrames = 3,
): Array<{ timeSec: number; role: "start" | "middle" | "end" }> {
  const duration = Math.max(0, shot.endSec - shot.startSec);
  const inset = Math.min(0.25, duration * 0.1);
  if (maximumFrames <= 1 || duration < 4) {
    return [{ timeSec: roundMillis(shot.startSec + duration / 2), role: "middle" }];
  }
  if (maximumFrames === 2 || duration < 12) {
    return [
      { timeSec: roundMillis(shot.startSec + Math.max(inset, duration * 0.25)), role: "start" },
      { timeSec: roundMillis(shot.startSec + Math.min(duration - inset, duration * 0.75)), role: "end" },
    ];
  }
  return [
    { timeSec: roundMillis(shot.startSec + Math.max(inset, duration * 0.15)), role: "start" },
    { timeSec: roundMillis(shot.startSec + duration * 0.5), role: "middle" },
    { timeSec: roundMillis(shot.startSec + Math.min(duration - inset, duration * 0.85)), role: "end" },
  ];
}

export function validateCanonicalShotTimeline(
  shots: CanonicalShotBoundary[],
  durationSec: number,
): string[] {
  const issues: string[] = [];
  if (!shots.length) return ["EMPTY_TIMELINE"];
  if (shots[0].startSec !== 0) issues.push("TIMELINE_NOT_ZERO_BASED");
  for (let index = 0; index < shots.length; index += 1) {
    const shot = shots[index];
    if (!(shot.endSec > shot.startSec)) issues.push(`INVALID_RANGE:${shot.id}`);
    if (index > 0 && shots[index - 1].endSec !== shot.startSec) {
      issues.push(`DISCONTINUITY:${shots[index - 1].id}:${shot.id}`);
    }
  }
  if (Math.abs(shots[shots.length - 1].endSec - durationSec) > 0.001) {
    issues.push("TIMELINE_END_MISMATCH");
  }
  return issues;
}
