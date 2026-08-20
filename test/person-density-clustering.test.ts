import { describe, expect, it } from "vitest";
import {
  planUnassignedPersonClusters,
  SFACE_DENSITY_CLUSTER_POLICY,
} from "../electron/identity/person-density-clustering";
import type { PersonAppearanceEvidence } from "../electron/repositories/identity-repository";

function appearance(
  id: string,
  videoId: string,
  trackId: string,
  embedding: number[],
  startSec = 0,
  endSec = 1,
  overrides: Partial<PersonAppearanceEvidence> = {},
): PersonAppearanceEvidence {
  return {
    id,
    videoId,
    trackId,
    startSec,
    endSec,
    confidence: 0.95,
    source: "face_track",
    embeddingModel: "face-v1",
    embeddingQuality: 0.9,
    embedding,
    ...overrides,
  };
}

describe("未归属人物密度聚类", () => {
  it("优先聚合三个相近 Track，并保留其他高质量单次人物", () => {
    expect(SFACE_DENSITY_CLUSTER_POLICY.minimumCoreObservations).toBe(3);
    const singletonClusters = planUnassignedPersonClusters({
      appearances: [
        appearance("a", "video-a", "track-a", [1, 0]),
        appearance("b", "video-b", "track-b", [0.99, 0.02]),
      ],
      people: [],
    });
    expect(singletonClusters).toHaveLength(2);
    expect(singletonClusters.every((cluster) => cluster.observationCount === 1)).toBe(true);

    const [cluster] = planUnassignedPersonClusters({
      appearances: [
        appearance("a", "video-a", "track-a", [1, 0]),
        appearance("b", "video-b", "track-b", [0.99, 0.02]),
        appearance("c", "video-c", "track-c", [0.98, 0.04]),
      ],
      people: [],
    });
    expect(cluster).toMatchObject({
      person: { id: expect.stringMatching(/^person-auto-/), status: "auto" },
      appearanceIds: ["a", "b", "c"],
      observationCount: 3,
    });
  });

  it("同一画面同时出现的脸构成硬排斥，不会被密度链合并", () => {
    expect(planUnassignedPersonClusters({
      appearances: [
        appearance("a", "video-a", "track-a", [1, 0], 0, 3),
        appearance("b", "video-a", "track-b", [0.99, 0.02], 1, 2),
        appearance("c", "video-b", "track-c", [0.98, 0.04]),
        appearance("d", "video-c", "track-d", [0.97, 0.05]),
      ],
      people: [],
    }).every((cluster) => cluster.observationCount === 1)).toBe(true);
  });

  it("拒绝端点距离过大的 DBSCAN 链式簇", () => {
    const degrees = (value: number) => value * Math.PI / 180;
    const vector = (angle: number) => [
      Math.cos(degrees(angle)),
      Math.sin(degrees(angle)),
    ];
    expect(planUnassignedPersonClusters({
      appearances: [
        appearance("a", "video-a", "track-a", vector(0)),
        appearance("b", "video-b", "track-b", vector(36)),
        appearance("c", "video-c", "track-c", vector(72)),
      ],
      people: [],
    }).every((cluster) => cluster.observationCount === 1)).toBe(true);
  });

  it("已归属、人工锁定和低质量脸只保留证据，不进入自动核心", () => {
    const clusters = planUnassignedPersonClusters({
      appearances: [
        appearance("assigned", "video-a", "track-a", [1, 0], 0, 1, {
          personId: "person-a",
        }),
        appearance("manual", "video-b", "track-b", [1, 0], 0, 1, {
          manualLocked: true,
        }),
        appearance("low", "video-c", "track-c", [1, 0], 0, 1, {
          embeddingQuality: 0.2,
        }),
        appearance("only", "video-d", "track-d", [1, 0]),
      ],
      people: [{ id: "person-a", status: "confirmed" }],
    });
    expect(clusters).toHaveLength(1);
    expect(clusters[0].appearanceIds).toEqual(["only"]);
  });
});
