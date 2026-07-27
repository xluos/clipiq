import { describe, expect, it } from "vitest";
import { buildAutomaticPersonMergeDryRun } from "../electron/identity/person-auto-merge-dry-run";
import type { PersonAppearanceEvidence } from "../electron/repositories/identity-repository";

function appearance(
  id: string,
  personId: string,
  videoId: string,
  embedding: number[],
): PersonAppearanceEvidence {
  return {
    id,
    personId,
    videoId,
    trackId: `track-${id}`,
    startSec: 0,
    endSec: 1,
    confidence: 0.9,
    source: "face_track",
    embeddingModel: "face-v1",
    embeddingQuality: 0.9,
    embedding,
  };
}

describe("人物自动合并 dry-run", () => {
  it("报告合并轮次、runner-up 和受影响素材，但不修改输入", () => {
    const people = [
      { id: "person-a", status: "auto" as const },
      { id: "person-b", status: "auto" as const },
      { id: "person-c", status: "auto" as const },
    ];
    const appearances = [
      appearance("a", "person-a", "video-a", [1, 0, 0]),
      appearance("b", "person-b", "video-b", [0.99, 0.02, 0]),
      appearance("c", "person-c", "video-c", [0, 0, 1]),
    ];
    const report = buildAutomaticPersonMergeDryRun({
      people,
      appearances,
      differentPersonPairs: [],
      policy: {
        minimumQuality: 0.5,
        autoMergeThreshold: 0.9,
        minimumMargin: 0,
      },
    });

    expect(report).toMatchObject({
      activePersonCountBefore: 3,
      estimatedActivePersonCountAfter: 2,
      plannedMergeCount: 1,
      merges: [expect.objectContaining({
        round: 1,
        sourceAppearanceCount: 1,
        targetAppearanceCountBeforeMerge: 1,
        affectedVideoIds: ["video-a", "video-b"],
      })],
    });
    expect(people.every((person) => person.status === "auto")).toBe(true);
    expect(appearances.map((item) => item.personId)).toEqual([
      "person-a",
      "person-b",
      "person-c",
    ]);
  });
});
