import { afterEach, describe, expect, it } from "vitest";
import { createRequire } from "node:module";
import type { DatabaseSync as Database } from "node:sqlite";
import {
  cosineSimilarity,
  matchPersonObservations,
} from "../electron/identity/person-clusterer";
import {
  createIdentityRepository,
  migrateIdentitySchema,
} from "../electron/repositories/identity-repository";

const runtimeRequire = createRequire(import.meta.url);
const { DatabaseSync } = runtimeRequire("node:sqlite") as typeof import("node:sqlite");
const databases: Database[] = [];

function createDatabase(): Database {
  const db = new DatabaseSync(":memory:");
  databases.push(db);
  return db;
}

afterEach(() => {
  for (const db of databases.splice(0)) db.close();
});

describe("人物身份 repository", () => {
  it("迁移可重复，证据重跑时保留人工拆分与说话人关联", () => {
    const db = createDatabase();
    migrateIdentitySchema(db);
    migrateIdentitySchema(db);
    const repository = createIdentityRepository(db);

    repository.upsertPeople([
      { id: "person-a", displayName: "人物 A", status: "auto" },
    ]);
    repository.replaceEvidenceForVideo("video-1", {
      appearances: [{
        id: "appearance-1",
        videoId: "video-1",
        shotId: "video-1-shot-1",
        trackId: "track-1",
        personId: "person-a",
        startSec: 1,
        endSec: 4,
        confidence: 0.94,
        identityConfidence: 0.78,
        source: "face_track",
        embeddingModel: "test-face-v1",
        embeddingQuality: 0.88,
        embedding: [0.1, 0.2, 0.3],
        focusBounds: { x: 0.2, y: 0.1, width: 0.3, height: 0.4 },
      }],
      speakerTracks: [{
        id: "speaker-track-1",
        videoId: "video-1",
        shotId: "video-1-shot-1",
        speakerId: "speaker-1",
        startSec: 1.2,
        endSec: 3.8,
        confidence: 0.91,
        transcriptText: "我们先出发",
      }],
    });

    repository.splitAppearance("appearance-1", {
      id: "person-b",
      displayName: "人物 B",
      status: "confirmed",
    });
    repository.linkSpeakerTrack("speaker-track-1", "person-b");

    repository.replaceEvidenceForVideo("video-1", {
      appearances: [{
        id: "appearance-1",
        videoId: "video-1",
        trackId: "track-1",
        personId: "person-a",
        startSec: 1,
        endSec: 4,
        confidence: 0.99,
        source: "face_track",
        embeddingModel: "test-face-v1",
        embedding: [0.3, 0.2, 0.1],
      }],
      speakerTracks: [{
        id: "speaker-track-1",
        videoId: "video-1",
        speakerId: "speaker-1",
        startSec: 1.2,
        endSec: 3.8,
        confidence: 0.99,
      }],
    });

    expect(repository.listAppearances("video-1")).toEqual([
      expect.objectContaining({
        id: "appearance-1",
        personId: "person-b",
        manualLocked: true,
        focusBounds: { x: 0.2, y: 0.1, width: 0.3, height: 0.4 },
      }),
    ]);
    expect(repository.listSpeakerTracks("video-1")).toEqual([
      expect.objectContaining({
        id: "speaker-track-1",
        personId: "person-b",
        linkConfidence: 1,
        manualLocked: true,
      }),
    ]);
    expect(repository.listAppearanceEvidence("video-1")[0]).toMatchObject({
      embeddingModel: "test-face-v1",
      embeddingQuality: 0.88,
      embedding: expect.any(Array),
    });
    expect(repository.listAppearances("video-1")[0]).not.toHaveProperty("embedding");
    expect(repository.listDifferentPersonPairs()).toEqual([{
      leftPersonId: "person-a",
      rightPersonId: "person-b",
    }]);
  });

  it("合并人物会迁移全部出镜和说话人证据，并保留被合并实体", () => {
    const repository = createIdentityRepository(createDatabase());
    repository.upsertPeople([
      { id: "person-a", status: "auto" },
      { id: "person-b", displayName: "小林", status: "confirmed" },
    ]);
    repository.replaceEvidenceForVideo("video-1", {
      appearances: [{
        id: "appearance-1",
        videoId: "video-1",
        trackId: "track-1",
        personId: "person-a",
        startSec: 0,
        endSec: 2,
        confidence: 0.9,
        source: "face_track",
      }],
      speakerTracks: [{
        id: "speaker-track-1",
        videoId: "video-1",
        speakerId: "speaker-1",
        personId: "person-a",
        startSec: 0,
        endSec: 2,
        confidence: 0.8,
      }],
    });

    repository.mergePeople("person-a", "person-b");

    expect(repository.listAppearances("video-1")[0]).toMatchObject({
      personId: "person-b",
      manualLocked: true,
    });
    expect(repository.listSpeakerTracks("video-1")[0]).toMatchObject({
      personId: "person-b",
      manualLocked: true,
    });
    expect(repository.listPeople()).toEqual(expect.arrayContaining([
      expect.objectContaining({
        id: "person-a",
        status: "merged",
        mergedIntoPersonId: "person-b",
      }),
      expect.objectContaining({
        id: "person-b",
        status: "confirmed",
        appearanceCount: 1,
      }),
    ]));
    expect(repository.listDifferentPersonPairs()).toEqual([]);
  });

  it("把密度聚类结果原子写成人物，冲突时不留下半个分组", () => {
    const repository = createIdentityRepository(createDatabase());
    repository.replaceEvidenceForVideo("video-1", {
      appearances: [
        {
          id: "appearance-1",
          videoId: "video-1",
          trackId: "track-1",
          startSec: 0,
          endSec: 1,
          confidence: 0.9,
          source: "face_track",
          embeddingModel: "face-v1",
          embeddingQuality: 0.9,
          embedding: [1, 0],
        },
        {
          id: "appearance-2",
          videoId: "video-1",
          trackId: "track-2",
          startSec: 2,
          endSec: 3,
          confidence: 0.9,
          source: "face_track",
          embeddingModel: "face-v1",
          embeddingQuality: 0.9,
          embedding: [0.99, 0.01],
        },
      ],
    });

    expect(repository.materializeAutomaticPersonClusters([{
      person: { id: "person-auto-density", status: "auto" },
      appearanceIds: ["appearance-1", "appearance-2"],
      observationCount: 2,
      minimumSimilarity: 0.91,
    }])).toEqual({ personCount: 1, appearanceCount: 2 });
    expect(repository.listAppearanceEvidence("video-1")).toEqual([
      expect.objectContaining({
        id: "appearance-1",
        personId: "person-auto-density",
        identityConfidence: 0.91,
      }),
      expect.objectContaining({
        id: "appearance-2",
        personId: "person-auto-density",
        identityConfidence: 0.91,
      }),
    ]);

    repository.replaceEvidenceForVideo("video-2", {
      appearances: [
        {
          id: "appearance-3",
          videoId: "video-2",
          trackId: "track-3",
          startSec: 0,
          endSec: 1,
          confidence: 0.9,
          source: "face_track",
        },
        {
          id: "appearance-4",
          videoId: "video-2",
          trackId: "track-4",
          startSec: 2,
          endSec: 3,
          confidence: 0.9,
          source: "face_track",
        },
      ],
    });
    repository.splitAppearance("appearance-4", {
      id: "person-confirmed",
      status: "confirmed",
    });
    expect(() => repository.materializeAutomaticPersonClusters([{
      person: { id: "person-auto-conflict", status: "auto" },
      appearanceIds: ["appearance-3", "appearance-4"],
      observationCount: 2,
      minimumSimilarity: 0.9,
    }])).toThrow();
    expect(repository.listAppearanceEvidence("video-2").find(
      (appearance) => appearance.id === "appearance-3",
    )?.personId).toBeUndefined();
    expect(repository.listPeople().some(
      (person) => person.id === "person-auto-conflict",
    )).toBe(false);
  });

  it("不在人物页显示仅剩审计记录但已无出镜或说话证据的自动人物", () => {
    const repository = createIdentityRepository(createDatabase());
    repository.replaceEvidenceForVideo("video-1", {
      appearances: [{
        id: "appearance-1",
        videoId: "video-1",
        trackId: "track-1",
        startSec: 0,
        endSec: 1,
        confidence: 0.9,
        source: "face_track",
      }],
    });
    repository.materializeAutomaticPersonClusters([{
      person: { id: "person-auto-stale", status: "auto" },
      appearanceIds: ["appearance-1"],
      observationCount: 1,
      minimumSimilarity: 1,
    }]);
    repository.replaceEvidenceForVideo("video-1", { appearances: [] });

    expect(repository.listPeople().some(
      (person) => person.id === "person-auto-stale",
    )).toBe(false);
  });

  it("原子地把无保护证据的历史弱自动人物降回未归属候选", () => {
    const repository = createIdentityRepository(createDatabase());
    repository.upsertPeople([
      { id: "person-auto-weak", status: "auto" },
      { id: "person-auto-protected", status: "auto" },
    ]);
    repository.replaceEvidenceForVideo("video-1", {
      appearances: [
        {
          id: "appearance-weak",
          personId: "person-auto-weak",
          videoId: "video-1",
          trackId: "track-weak",
          startSec: 0,
          endSec: 1,
          confidence: 0.9,
          source: "face_track",
        },
        {
          id: "appearance-protected",
          personId: "person-auto-protected",
          videoId: "video-1",
          trackId: "track-protected",
          startSec: 2,
          endSec: 3,
          confidence: 0.9,
          source: "face_track",
        },
      ],
      speakerTracks: [{
        id: "speaker-protected",
        videoId: "video-1",
        speakerId: "speaker-1",
        personId: "person-auto-protected",
        startSec: 2,
        endSec: 3,
        confidence: 0.8,
      }],
    });

    expect(repository.demoteWeakAutomaticPeople([{
      personId: "person-auto-weak",
      appearanceIds: ["appearance-weak"],
      observationCount: 1,
    }])).toEqual({ personCount: 1, appearanceCount: 1 });
    expect(repository.listAppearanceEvidence("video-1").find(
      (appearance) => appearance.id === "appearance-weak",
    )?.personId).toBeUndefined();
    expect(() => repository.demoteWeakAutomaticPeople([{
      personId: "person-auto-protected",
      appearanceIds: ["appearance-protected"],
      observationCount: 1,
    }])).toThrow("受保护证据");
    expect(repository.listAppearanceEvidence("video-1").find(
      (appearance) => appearance.id === "appearance-protected",
    )?.personId).toBe("person-auto-protected");
  });

  it("自动合并迁移全部脸样本但不伪造人工锁，并保留拆分约束", () => {
    const repository = createIdentityRepository(createDatabase());
    repository.upsertPeople([
      { id: "person-auto", status: "auto" },
      { id: "person-target", displayName: "小林", status: "confirmed" },
      { id: "person-different", status: "confirmed" },
    ]);
    repository.replaceEvidenceForVideo("video-1", {
      appearances: [
        {
          id: "appearance-1",
          videoId: "video-1",
          trackId: "track-1",
          personId: "person-auto",
          startSec: 0,
          endSec: 2,
          confidence: 0.9,
          source: "face_track",
        },
        {
          id: "appearance-2",
          videoId: "video-1",
          trackId: "track-2",
          personId: "person-auto",
          startSec: 3,
          endSec: 5,
          confidence: 0.9,
          source: "face_track",
        },
      ],
    });
    repository.splitAppearance("appearance-2", {
      id: "person-different",
      status: "confirmed",
    });
    repository.mergePeopleAutomatically([{
      sourcePersonId: "person-auto",
      targetPersonId: "person-target",
      similarity: 0.96,
    }]);

    expect(repository.listAppearances("video-1").find(
      (appearance) => appearance.id === "appearance-1",
    )).toMatchObject({
      personId: "person-target",
      manualLocked: false,
    });
    expect(repository.listDifferentPersonPairs()).toEqual([{
      leftPersonId: "person-different",
      rightPersonId: "person-target",
    }]);
    expect(repository.listPeople()).toEqual(expect.arrayContaining([
      expect.objectContaining({
        id: "person-auto",
        status: "merged",
        mergedIntoPersonId: "person-target",
      }),
      expect.objectContaining({
        id: "person-target",
        status: "confirmed",
        appearanceCount: 1,
      }),
    ]));
  });

  it("只重跑人物分析时不删除独立的说话人证据", () => {
    const repository = createIdentityRepository(createDatabase());
    repository.replaceEvidenceForVideo("video-1", {
      appearances: [],
      speakerTracks: [{
        id: "speaker-track-1",
        videoId: "video-1",
        speakerId: "speaker-1",
        startSec: 0,
        endSec: 2,
        confidence: 0.8,
      }],
    });

    repository.replaceEvidenceForVideo("video-1", {
      appearances: [{
        id: "appearance-1",
        videoId: "video-1",
        trackId: "track-1",
        startSec: 0,
        endSec: 1,
        confidence: 0.9,
        source: "face_track",
      }],
    });

    expect(repository.listSpeakerTracks("video-1")).toEqual([
      expect.objectContaining({ id: "speaker-track-1" }),
    ]);
  });

  it("只重跑说话人分析时不删除独立的人物出镜证据", () => {
    const repository = createIdentityRepository(createDatabase());
    repository.replaceEvidenceForVideo("video-1", {
      appearances: [{
        id: "appearance-1",
        videoId: "video-1",
        trackId: "track-1",
        startSec: 0,
        endSec: 2,
        confidence: 0.9,
        source: "face_track",
      }],
    });

    repository.replaceEvidenceForVideo("video-1", {
      speakerTracks: [{
        id: "speaker-track-1",
        videoId: "video-1",
        speakerId: "speaker-1",
        startSec: 0,
        endSec: 2,
        confidence: 0.5,
      }],
    });

    expect(repository.listAppearances("video-1")).toEqual([
      expect.objectContaining({ id: "appearance-1" }),
    ]);
  });

  it("自动人物与 embedding 质量在同一事务中落库", () => {
    const repository = createIdentityRepository(createDatabase());
    repository.replaceEvidenceForVideo("video-1", {
      people: [{
        id: "person-auto-a",
        representativeThumbnailUrl: "media://frame/a",
        status: "auto",
      }],
      appearances: [{
        id: "appearance-1",
        videoId: "video-1",
        trackId: "track-1",
        personId: "person-auto-a",
        startSec: 0,
        endSec: 1,
        confidence: 0.93,
        identityConfidence: 1,
        source: "face_track",
        embeddingModel: "opencv-zoo-sface-2021dec",
        embeddingQuality: 0.81,
        embedding: [1, 0, 0],
      }],
    });

    expect(repository.listPeople()).toEqual([
      expect.objectContaining({
        id: "person-auto-a",
        appearanceCount: 1,
      }),
    ]);
    expect(repository.listAppearanceEvidence("video-1")).toEqual([
      expect.objectContaining({
        personId: "person-auto-a",
        embeddingModel: "opencv-zoo-sface-2021dec",
        embeddingQuality: 0.81,
      }),
    ]);
  });
});

describe("跨素材人物匹配策略", () => {
  const policy = {
    minimumQuality: 0.7,
    autoMergeThreshold: 0.9,
    minimumMargin: 0.05,
  };

  it("只在高质量、高相似度且候选间隔足够时自动匹配", () => {
    const decisions = matchPersonObservations([
      {
        appearanceId: "clear",
        embedding: [1, 0, 0, 0],
        quality: 0.95,
      },
      {
        appearanceId: "blurred",
        embedding: [1, 0, 0, 0],
        quality: 0.4,
      },
      {
        appearanceId: "ambiguous",
        embedding: [0, 0, 1, 0],
        quality: 0.95,
      },
    ], [
      { personId: "person-a", embedding: [1, 0, 0, 0], sampleCount: 3 },
      { personId: "person-b", embedding: [0, 1, 0, 0], sampleCount: 2 },
      { personId: "person-c", embedding: [0, 0, 1, 0], sampleCount: 4 },
      { personId: "person-d", embedding: [0, 0, 0.99, 0.1], sampleCount: 3 },
    ], policy);

    expect(decisions).toEqual([
      expect.objectContaining({
        appearanceId: "clear",
        personId: "person-a",
        reason: "matched",
      }),
      { appearanceId: "blurred", reason: "low_quality" },
      expect.objectContaining({
        appearanceId: "ambiguous",
        reason: "ambiguous",
      }),
    ]);
  });

  it("人工排除候选后不会重新误归并", () => {
    const [decision] = matchPersonObservations([{
      appearanceId: "appearance-1",
      embedding: [1, 0],
      quality: 1,
      blockedPersonIds: ["person-a"],
    }], [{
      personId: "person-a",
      embedding: [1, 0],
      sampleCount: 4,
    }], policy);

    expect(decision).toEqual({
      appearanceId: "appearance-1",
      reason: "no_candidate",
    });
    expect(cosineSimilarity([1, 0], [1, 0])).toBeCloseTo(1);
    expect(cosineSimilarity([1, 0], [1])).toBeNull();
  });
});
