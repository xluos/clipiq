import { describe, expect, it } from "vitest";
import {
  assignPersonIdentities,
  SFACE_AUTO_IDENTITY_POLICY,
} from "../electron/identity/person-identity-assignment";
import type { PersonAppearanceEvidence } from "../electron/repositories/identity-repository";

function appearance(
  id: string,
  videoId: string,
  trackId: string,
  embedding: number[],
  overrides: Partial<PersonAppearanceEvidence> = {},
): PersonAppearanceEvidence {
  return {
    id,
    videoId,
    trackId,
    startSec: 0,
    endSec: 1,
    confidence: 0.95,
    source: "face_track",
    embeddingModel: "opencv-zoo-sface-2021dec",
    embeddingQuality: 0.9,
    embedding,
    ...overrides,
  };
}

describe("跨素材人物身份分配", () => {
  it("SFace 默认阈值使用真人固定集标定值", () => {
    expect(SFACE_AUTO_IDENTITY_POLICY).toEqual({
      minimumQuality: 0.5,
      autoMergeThreshold: 0.6,
      minimumMargin: 0.08,
    });
  });

  it("同一人物跨视频复用 personId，不同人物进入未归属候选池", () => {
    const existing = appearance(
      "appearance-a",
      "video-a",
      "track-a",
      [1, 0, 0, 0],
      { personId: "person-a" },
    );
    const result = assignPersonIdentities({
      videoId: "video-b",
      appearances: [
        appearance("same", "video-b", "same-track", [0.99, 0.03, 0, 0]),
        appearance("different", "video-b", "different-track", [0, 1, 0, 0]),
      ],
      existingEvidence: [existing],
      people: [{ id: "person-a", status: "auto" }],
      differentPersonPairs: [],
    });

    expect(result.appearances[0]).toMatchObject({
      id: "same",
      personId: "person-a",
      identityConfidence: expect.any(Number),
    });
    expect(result.appearances[1].personId).toBeUndefined();
    expect(result.people).toEqual([]);
    expect(result.decisions).toEqual([
      expect.objectContaining({ trackId: "same-track", reason: "matched" }),
      expect.objectContaining({ trackId: "different-track", reason: "deferred" }),
    ]);
  });

  it("同一视频中断开的未知同人轨迹等待密度聚类", () => {
    const result = assignPersonIdentities({
      videoId: "video-a",
      appearances: [
        appearance("a1", "video-a", "track-1", [1, 0, 0]),
        appearance("a2", "video-a", "track-2", [0.99, 0.02, 0]),
      ],
      existingEvidence: [],
      people: [],
      differentPersonPairs: [],
    });

    expect(result.appearances.every((item) => !item.personId)).toBe(true);
    expect(result.people).toHaveLength(0);
    expect(result.decisions.map((decision) => decision.reason)).toEqual([
      "deferred",
      "deferred",
    ]);
  });

  it("人工合并人物保留多个脸原型，任一原型命中即可复用 personId", () => {
    const result = assignPersonIdentities({
      videoId: "video-new",
      appearances: [
        appearance("query", "video-new", "track-query", [0, 1, 0]),
      ],
      existingEvidence: [
        appearance("front", "video-front", "track-front", [1, 0, 0], {
          personId: "person-confirmed",
          manualLocked: true,
        }),
        appearance("side", "video-side", "track-side", [0, 1, 0], {
          personId: "person-confirmed",
          manualLocked: true,
        }),
      ],
      people: [{ id: "person-confirmed", status: "confirmed" }],
      differentPersonPairs: [],
      policy: {
        minimumQuality: 0.5,
        autoMergeThreshold: 0.9,
        minimumMargin: 0.08,
      },
    });

    expect(result.appearances[0]).toMatchObject({
      personId: "person-confirmed",
      identityConfidence: 1,
    });
    expect(result.people).toEqual([]);
  });

  it("模型不一致、质量不足和人工排除都不会误归并", () => {
    const existing = appearance(
      "existing",
      "video-a",
      "track-a",
      [1, 0],
      { personId: "person-a" },
    );
    const result = assignPersonIdentities({
      videoId: "video-b",
      appearances: [
        appearance("wrong-model", "video-b", "track-1", [1, 0], {
          embeddingModel: "another-model",
        }),
        appearance("low-quality", "video-b", "track-2", [1, 0], {
          embeddingQuality: SFACE_AUTO_IDENTITY_POLICY.minimumQuality - 0.01,
        }),
        appearance("blocked", "video-b", "track-3", [1, 0]),
      ],
      existingEvidence: [
        existing,
        appearance("old-track-3", "video-b", "track-3", [1, 0], {
          personId: "person-b",
        }),
      ],
      people: [
        { id: "person-a", status: "confirmed" },
        { id: "person-b", status: "confirmed" },
      ],
      differentPersonPairs: [{
        leftPersonId: "person-a",
        rightPersonId: "person-b",
      }],
    });

    expect(result.appearances[0].personId).not.toBe("person-a");
    expect(result.appearances[1]).not.toHaveProperty("personId");
    expect(result.appearances[2].personId).toBe("person-b");
    expect(result.decisions.map((decision) => decision.reason)).toEqual([
      "deferred",
      "low_quality",
      "matched",
    ]);
  });
});
