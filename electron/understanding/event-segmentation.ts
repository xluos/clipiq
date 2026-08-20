import type { ShotEventSegment, UnderstoodShot, UnderstandingLimitation } from "../../src/types";

export function deriveEventSegments(
  shots: UnderstoodShot[],
  options: { minimumShotDurationSec?: number; pauseThresholdSec?: number } = {},
): { shots: UnderstoodShot[]; eventCount: number; limitations: UnderstandingLimitation[] } {
  const minimumDuration = options.minimumShotDurationSec ?? 12;
  const pauseThreshold = options.pauseThresholdSec ?? 0.8;
  let eventCount = 0;
  let eligibleWithoutEvidence = 0;
  const result = shots.map((shot) => {
    if (shot.endSec - shot.startSec < minimumDuration) return shot;
    const segments = [...shot.transcriptSegments]
      .filter((segment) => segment.endSec > shot.startSec && segment.startSec < shot.endSec)
      .sort((left, right) => left.startSec - right.startSec);
    if (segments.length < 2) {
      eligibleWithoutEvidence += 1;
      return shot;
    }
    const groups: typeof segments[] = [[segments[0]]];
    for (const segment of segments.slice(1)) {
      const current = groups.at(-1)!;
      if (segment.startSec - current.at(-1)!.endSec >= pauseThreshold) groups.push([segment]);
      else current.push(segment);
    }
    if (groups.length < 2) {
      eligibleWithoutEvidence += 1;
      return shot;
    }
    const events: ShotEventSegment[] = groups.map((group, index) => {
      const previousEnd = index === 0 ? shot.startSec : groups[index - 1].at(-1)!.endSec;
      const nextStart = index === groups.length - 1 ? shot.endSec : groups[index + 1][0].startSec;
      const startSec = index === 0
        ? shot.startSec
        : Math.max(shot.startSec, (previousEnd + group[0].startSec) / 2);
      const endSec = index === groups.length - 1
        ? shot.endSec
        : Math.min(shot.endSec, (group.at(-1)!.endSec + nextStart) / 2);
      return {
        startSec,
        endSec,
        summary: group.map((segment) => segment.text).join(" ").trim() || shot.description || "",
        granularity: "segment",
        source: "shot_description",
        confidence: 0.75,
      };
    });
    eventCount += events.length;
    return { ...shot, eventSegments: events };
  });
  return {
    shots: result,
    eventCount,
    limitations: eligibleWithoutEvidence ? [{
      capability: "events",
      code: "EVENT_BOUNDARY_EVIDENCE_INSUFFICIENT",
      message: `${eligibleWithoutEvidence} 个长镜头没有足够候选边界，未生成自由时间码。`,
    }] : [],
  };
}
