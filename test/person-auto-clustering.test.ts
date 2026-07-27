import { describe, expect, it } from "vitest";
import {
  planAutomaticPersonMerges,
  SFACE_AUTO_CLUSTER_POLICY,
} from "../electron/identity/person-auto-clustering";
import { matchPersonObservations } from "../electron/identity/person-clusterer";
import type { PersonAppearanceEvidence } from "../electron/repositories/identity-repository";

function appearance(
  id: string,
  personId: string,
  trackId: string,
  embedding: number[],
  overrides: Partial<PersonAppearanceEvidence> = {},
): PersonAppearanceEvidence {
  return {
    id,
    personId,
    videoId: `video-${id}`,
    trackId,
    startSec: 0,
    endSec: 1,
    confidence: 0.95,
    source: "face_track",
    embeddingModel: "face-v1",
    embeddingQuality: 0.9,
    embedding,
    ...overrides,
  };
}

const policy = {
  minimumQuality: 0.5,
  autoMergeThreshold: 0.9,
  minimumMargin: 0.08,
};

describe("人物多原型匹配", () => {
  it("同一人物的多个脸样本按最佳样本命中，且不把同人物样本当第二候选", () => {
    expect(matchPersonObservations([{
      appearanceId: "query",
      embedding: [0, 1, 0],
      quality: 0.9,
    }], [
      { personId: "person-a", embedding: [1, 0, 0], sampleCount: 1 },
      { personId: "person-a", embedding: [0, 1, 0], sampleCount: 1 },
      { personId: "person-b", embedding: [0, 0, 1], sampleCount: 1 },
    ], policy)).toEqual([expect.objectContaining({
      personId: "person-a",
      reason: "matched",
      similarity: 1,
      runnerUpSimilarity: 0,
    })]);
  });
});

describe("人物库自动聚类", () => {
  it("使用比前向分配更严格的互为最近邻聚类阈值", () => {
    expect(SFACE_AUTO_CLUSTER_POLICY).toEqual({
      minimumQuality: 0.5,
      autoMergeThreshold: 0.7,
      minimumMargin: 0,
    });
  });

  it("人工人物中的任意脸样本命中时，把自动人物合并进该人工人物", () => {
    const merges = planAutomaticPersonMerges({
      people: [
        { id: "person-auto", status: "auto" },
        { id: "person-confirmed", displayName: "小林", status: "confirmed" },
        { id: "person-other", status: "auto" },
      ],
      appearances: [
        appearance("auto", "person-auto", "track-auto", [0, 1, 0]),
        appearance("confirmed-front", "person-confirmed", "track-front", [1, 0, 0]),
        appearance("confirmed-side", "person-confirmed", "track-side", [0, 1, 0]),
        appearance("other", "person-other", "track-other", [0, 0, 1]),
      ],
      differentPersonPairs: [],
      policy,
    });

    expect(merges).toEqual([expect.objectContaining({
      sourcePersonId: "person-auto",
      targetPersonId: "person-confirmed",
      similarity: 1,
    })]);
  });

  it("不自动合并两个已确认人物，也遵守人工拆分产生的不同人物约束", () => {
    const commonAppearances = [
      appearance("a", "person-a", "track-a", [1, 0]),
      appearance("b", "person-b", "track-b", [1, 0]),
    ];
    expect(planAutomaticPersonMerges({
      people: [
        { id: "person-a", status: "confirmed" },
        { id: "person-b", status: "confirmed" },
      ],
      appearances: commonAppearances,
      differentPersonPairs: [],
      policy,
    })).toEqual([]);
    expect(planAutomaticPersonMerges({
      people: [
        { id: "person-a", status: "auto" },
        { id: "person-b", status: "auto" },
      ],
      appearances: commonAppearances,
      differentPersonPairs: [{
        leftPersonId: "person-a",
        rightPersonId: "person-b",
      }],
      policy,
    })).toEqual([]);
  });

  it("可把写入范围限制为本次新建人物，存量人物之间只做 dry-run", () => {
    const input = {
      people: [
        { id: "person-existing", status: "auto" as const },
        { id: "person-new", status: "auto" as const },
      ],
      appearances: [
        appearance("existing", "person-existing", "track-existing", [1, 0]),
        appearance("new", "person-new", "track-new", [1, 0]),
      ],
      differentPersonPairs: [],
      policy,
    };
    expect(planAutomaticPersonMerges({
      ...input,
      mergeableSourcePersonIds: [],
    })).toEqual([]);
    expect(planAutomaticPersonMerges({
      ...input,
      mergeableSourcePersonIds: ["person-new"],
    })).toEqual([expect.objectContaining({
      sourcePersonId: "person-new",
      targetPersonId: "person-existing",
    })]);
  });

  it("同一素材中同时出现的两张脸永不自动合并", () => {
    expect(planAutomaticPersonMerges({
      people: [
        { id: "person-a", status: "auto" },
        { id: "person-b", status: "auto" },
      ],
      appearances: [
        appearance("a", "person-a", "track-a", [1, 0], {
          videoId: "video-together",
          startSec: 0,
          endSec: 3,
        }),
        appearance("b", "person-b", "track-b", [1, 0], {
          videoId: "video-together",
          startSec: 1,
          endSec: 2,
        }),
      ],
      differentPersonPairs: [],
      policy,
    })).toEqual([]);
  });

  it("两个多原型自动人物不会因单个偶然命中而合并", () => {
    expect(planAutomaticPersonMerges({
      people: [
        { id: "person-a", status: "auto" },
        { id: "person-b", status: "auto" },
      ],
      appearances: [
        appearance("a-1", "person-a", "track-a-1", [1, 0, 0]),
        appearance("a-2", "person-a", "track-a-2", [0, 1, 0]),
        appearance("b-1", "person-b", "track-b-1", [1, 0, 0]),
        appearance("b-2", "person-b", "track-b-2", [0, 0, 1]),
      ],
      differentPersonPairs: [],
      policy,
    })).toEqual([]);
  });

  it("多原型自动人物有双向证据时仍可消除碎片", () => {
    expect(planAutomaticPersonMerges({
      people: [
        { id: "person-a", status: "auto" },
        { id: "person-b", status: "auto" },
      ],
      appearances: [
        appearance("a-1", "person-a", "track-a-1", [1, 0, 0]),
        appearance("a-2", "person-a", "track-a-2", [0, 1, 0]),
        appearance("b-1", "person-b", "track-b-1", [0.999, 0.01, 0]),
        appearance("b-2", "person-b", "track-b-2", [0.01, 0.999, 0]),
      ],
      differentPersonPairs: [],
      policy,
    })).toEqual([expect.objectContaining({
      similarity: expect.any(Number),
    })]);
  });
});
