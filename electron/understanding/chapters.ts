import { createHash } from "node:crypto";
import type { UnderstoodShot, UnderstandingChapter } from "../../src/types";

function chapterId(videoId: string, firstShotId: string, lastShotId: string): string {
  return `${videoId}-chapter-${createHash("sha1").update(`${firstShotId}:${lastShotId}`).digest("hex").slice(0, 12)}`;
}

export function buildDeterministicChapters(
  videoId: string,
  shots: UnderstoodShot[],
  options: { maximumDurationSec?: number; maximumShots?: number } = {},
): UnderstandingChapter[] {
  const maximumDuration = options.maximumDurationSec ?? 60;
  const maximumShots = options.maximumShots ?? 8;
  const ordered = [...shots].sort((left, right) => left.startSec - right.startSec);
  const groups: UnderstoodShot[][] = [];
  for (const shot of ordered) {
    const current = groups.at(-1);
    if (!current || current.length >= maximumShots || shot.endSec - current[0].startSec > maximumDuration) {
      groups.push([shot]);
    } else {
      current.push(shot);
    }
  }
  return groups.map((group, index) => {
    const evidenceIds = [...new Set(group.flatMap((shot) => [
      ...shot.evidence.map((item) => item.id),
      ...(shot.fusedText?.evidenceIds || []),
    ]))];
    const descriptions = group
      .map((shot) => shot.fusedText?.caption || shot.description)
      .filter(Boolean) as string[];
    return {
      id: chapterId(videoId, group[0].id, group.at(-1)!.id),
      startSec: group[0].startSec,
      endSec: group.at(-1)!.endSec,
      shotIds: group.map((shot) => shot.id),
      title: `章节 ${index + 1}`,
      summary: descriptions.join(" ").slice(0, 500),
      evidenceIds,
    };
  });
}
