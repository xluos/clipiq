import type {
  VideoClipEventEvidence,
  VideoClipEvidenceSegment,
  VideoClipSubtitleEvidence,
} from "../../src/types";
import {
  classifySpeechBoundary,
  speechSafeCutBoundaries,
} from "./speech-boundaries";
import {
  preservePostSpeechVisualTail,
  type PreservePostSpeechVisualTailOptions,
} from "./visual-continuity";

export const DEFAULT_CANDIDATE_WINDOW_MAX_DURATION_US = 30_000_000;
export const DEFAULT_CANDIDATE_WINDOW_MIN_DURATION_US = 800_000;

export type CandidateWindow = {
  candidateId: string;
  startUs: number;
  endUs: number;
  boundaryReason: "shot" | "evidence" | "speech" | "continuity" | "duration";
};

export type BuildCandidateWindowsOptions = PreservePostSpeechVisualTailOptions & {
  maximumDurationUs?: number;
  minimumDurationUs?: number;
  subtitleSegments?: VideoClipSubtitleEvidence[];
  eventSegments?: VideoClipEventEvidence[];
};

function validIntegerTime(value: number): boolean {
  return Number.isSafeInteger(value) && value >= 0;
}

export function candidateIdForShotWindow(
  shotId: string,
  startUs: number,
  endUs: number,
): string {
  if (!shotId || !validIntegerTime(startUs) || !validIntegerTime(endUs) || endUs <= startUs) {
    throw new Error("候选窗口标识参数无效");
  }
  return `${shotId}::${startUs}-${endUs}`;
}

export function buildCandidateWindows(
  shotId: string,
  shotStartUs: number,
  shotEndUs: number,
  alignedSegments: VideoClipEvidenceSegment[],
  options: BuildCandidateWindowsOptions = {},
): CandidateWindow[] {
  if (
    !shotId
    || !validIntegerTime(shotStartUs)
    || !validIntegerTime(shotEndUs)
    || shotEndUs <= shotStartUs
  ) {
    throw new Error("Shot 候选窗口时间范围无效");
  }
  const maximumDurationUs = Math.max(
    1,
    Math.round(options.maximumDurationUs ?? DEFAULT_CANDIDATE_WINDOW_MAX_DURATION_US),
  );
  const minimumDurationUs = Math.min(
    maximumDurationUs,
    Math.max(
      1,
      Math.round(options.minimumDurationUs ?? DEFAULT_CANDIDATE_WINDOW_MIN_DURATION_US),
    ),
  );
  if (!validIntegerTime(maximumDurationUs) || !validIntegerTime(minimumDurationUs)) {
    throw new Error("候选窗口时长参数无效");
  }
  const evidenceBoundaries = [...new Set(
    alignedSegments.flatMap((segment) => [segment.startUs, segment.endUs])
      .filter((value) =>
        validIntegerTime(value)
        && value > shotStartUs
        && value < shotEndUs),
  )].sort((left, right) => left - right);
  const subtitleSegments = options.subtitleSegments || [];
  const speechBoundaries = speechSafeCutBoundaries(
    subtitleSegments,
    shotStartUs,
    shotEndUs,
  );
  const safeEvidenceBoundaries = evidenceBoundaries.filter((boundaryUs) =>
    classifySpeechBoundary(subtitleSegments, boundaryUs).status === "safe");

  const windows: CandidateWindow[] = [];
  let startUs = shotStartUs;
  while (startUs < shotEndUs) {
    const remainingUs = shotEndUs - startUs;
    if (remainingUs <= maximumDurationUs) {
      windows.push({
        candidateId: candidateIdForShotWindow(shotId, startUs, shotEndUs),
        startUs,
        endUs: shotEndUs,
        boundaryReason: windows.length === 0 ? "shot" : "duration",
      });
      break;
    }

    const hardEndUs = startUs + maximumDurationUs;
    const usableEvidenceBoundaries = safeEvidenceBoundaries.filter((boundaryUs) =>
      boundaryUs >= startUs + minimumDurationUs
      && boundaryUs <= hardEndUs
      && shotEndUs - boundaryUs >= minimumDurationUs);
    const usableSpeechBoundaries = speechBoundaries.filter((boundaryUs) =>
      boundaryUs >= startUs + minimumDurationUs
      && boundaryUs <= hardEndUs
      && shotEndUs - boundaryUs >= minimumDurationUs);
    const safeBoundaries = [...new Set([
      ...usableEvidenceBoundaries,
      ...usableSpeechBoundaries,
    ])].sort((left, right) => left - right);
    let endUs = safeBoundaries.at(-1) ?? hardEndUs;
    let boundaryReason: CandidateWindow["boundaryReason"] =
      usableEvidenceBoundaries.includes(endUs)
        ? "evidence"
        : usableSpeechBoundaries.includes(endUs)
          ? "speech"
          : "duration";

    if (
      safeBoundaries.length === 0
      && classifySpeechBoundary(subtitleSegments, hardEndUs).status !== "safe"
    ) {
      const nextSafeBoundary = speechBoundaries.find((boundaryUs) =>
        boundaryUs > hardEndUs
        && boundaryUs < shotEndUs);
      if (nextSafeBoundary) {
        endUs = nextSafeBoundary;
        boundaryReason = "speech";
      }
    }

    const continuityEndUs = preservePostSpeechVisualTail(
      endUs,
      shotEndUs,
      subtitleSegments,
      options.eventSegments,
      options,
    );
    if (continuityEndUs > endUs) {
      endUs = continuityEndUs;
      boundaryReason = "continuity";
    }

    if (shotEndUs - endUs < minimumDurationUs) {
      if (boundaryReason === "continuity") {
        endUs = shotEndUs;
      } else {
        endUs = shotEndUs - minimumDurationUs;
        boundaryReason = classifySpeechBoundary(subtitleSegments, shotEndUs).status === "safe"
          ? "speech"
          : "duration";
      }
    }
    if (endUs <= startUs) {
      throw new Error("候选窗口无法取得有效进展");
    }
    windows.push({
      candidateId: candidateIdForShotWindow(shotId, startUs, endUs),
      startUs,
      endUs,
      boundaryReason,
    });
    startUs = endUs;
  }
  return windows;
}
