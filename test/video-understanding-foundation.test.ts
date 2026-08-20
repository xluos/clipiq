import { createRequire } from "node:module";
import type { DatabaseSync as Database } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import {
  createVideoUnderstandingRepository,
  migrateVideoUnderstandingSchema,
} from "../electron/repositories/video-understanding-repository";
import {
  createCapabilityCacheKey,
  createUnderstandingArtifactManifest,
  mergeCapabilityArtifact,
  validateUnderstandingArtifactManifest,
} from "../electron/understanding/contracts";
import { adaptLegacyAnalysisToUnderstanding } from "../electron/understanding/legacy-analysis-adapter";

const runtimeRequire = createRequire(import.meta.url);
const { DatabaseSync } = runtimeRequire("node:sqlite") as typeof import("node:sqlite");
const databases: Database[] = [];

function createDatabase(): Database {
  const db = new DatabaseSync(":memory:");
  databases.push(db);
  db.exec(`
    PRAGMA foreign_keys=ON;
    CREATE TABLE videos (id TEXT PRIMARY KEY);
    INSERT INTO videos (id) VALUES ('video-1');
  `);
  return db;
}

afterEach(() => {
  for (const db of databases.splice(0)) db.close();
});

describe("VideoUnderstanding repository", () => {
  it("migration 可重复，冷读不写回，partial capability 更新只做合并", () => {
    const db = createDatabase();
    migrateVideoUnderstandingSchema(db);
    migrateVideoUnderstandingSchema(db);
    const repository = createVideoUnderstandingRepository(db);
    repository.create({
      id: "understanding-1",
      videoId: "video-1",
      pipelineVersion: "understanding-v1",
      sourceFingerprint: { size: 1024, mtimeMs: 42 },
      requestedLevel: "semantic",
      manifestPath: "understandings/understanding-1/manifest.json",
      completedCapabilities: ["media"],
      createdAt: "2026-08-18T00:00:00.000Z",
      updatedAt: "2026-08-18T00:00:00.000Z",
    });

    const beforeRead = db.prepare("SELECT total_changes() AS value").get() as { value: number };
    expect(repository.get("understanding-1")?.completedCapabilities).toEqual(["media"]);
    expect(repository.getLatest("video-1")?.id).toBe("understanding-1");
    const afterRead = db.prepare("SELECT total_changes() AS value").get() as { value: number };
    expect(afterRead.value).toBe(beforeRead.value);

    repository.completeCapability("understanding-1", "shots", { status: "running" });
    repository.completeCapability("understanding-1", "transcript", {
      requestedLevel: "index",
      summary: "保留已有能力并增加字幕。",
    });
    repository.completeCapability("understanding-1", "shots");

    expect(repository.get("understanding-1")).toMatchObject({
      requestedLevel: "semantic",
      completedCapabilities: ["media", "shots", "transcript"],
      summary: "保留已有能力并增加字幕。",
    });
  });

  it("保留多个 pipeline 版本并把最新记录作为当前版本", () => {
    const db = createDatabase();
    const repository = createVideoUnderstandingRepository(db);
    const base = {
      videoId: "video-1",
      sourceFingerprint: { size: 1024, mtimeMs: 42 },
      requestedLevel: "semantic" as const,
      manifestPath: "manifest.json",
    };
    repository.create({
      ...base,
      id: "understanding-v1",
      pipelineVersion: "v1",
      createdAt: "2026-08-17T00:00:00.000Z",
      updatedAt: "2026-08-17T00:00:00.000Z",
    });
    repository.create({
      ...base,
      id: "understanding-v2",
      pipelineVersion: "v2",
      createdAt: "2026-08-18T00:00:00.000Z",
      updatedAt: "2026-08-18T00:00:00.000Z",
    });

    repository.markFailed("understanding-v2", "视觉模型不可用");
    expect(repository.getLatest("video-1")).toMatchObject({
      id: "understanding-v2",
      status: "failed",
      errorMessage: "视觉模型不可用",
    });
    expect(repository.listForVideo("video-1")).toHaveLength(2);
  });
});

describe("understanding artifact 与 cache 契约", () => {
  it("cache key 不受对象键顺序影响，manifest capability 更新不覆盖其他产物", () => {
    const common = {
      sourceFingerprint: { size: 10, mtimeMs: 20 },
      capability: "shot_descriptions" as const,
      capabilityVersion: "1",
    };
    expect(createCapabilityCacheKey({ ...common, options: { b: 2, a: 1 } }))
      .toBe(createCapabilityCacheKey({ ...common, options: { a: 1, b: 2 } }));

    const manifest = createUnderstandingArtifactManifest({
      understandingId: "u1",
      videoId: "video-1",
      pipelineVersion: "v1",
      sourceFingerprint: common.sourceFingerprint,
      generatedAt: "2026-08-18T00:00:00.000Z",
    });
    const withShots = mergeCapabilityArtifact(manifest, {
      capability: "shots",
      version: "1",
      cacheKey: "shots-key",
      path: "shot-boundaries.json",
      status: "completed",
      generatedAt: "2026-08-18T00:00:01.000Z",
    });
    const withTranscript = mergeCapabilityArtifact(withShots, {
      capability: "transcript",
      version: "1",
      cacheKey: "transcript-key",
      path: "transcript.json",
      status: "completed",
      generatedAt: "2026-08-18T00:00:02.000Z",
    });

    expect(Object.keys(withTranscript.artifacts)).toEqual(["shots", "transcript"]);
    expect(validateUnderstandingArtifactManifest(withTranscript)).toBe(true);
  });
});

describe("legacy analysis adapter", () => {
  it("只读生成带 evidence 的 canonical understanding", () => {
    const understanding = adaptLegacyAnalysisToUnderstanding({
      analysisId: "analysis-1",
      videoId: "video-1",
      durationSec: 6,
      sourceFingerprint: { size: 2048, mtimeMs: 100 },
      generatedAt: "2026-08-18T00:00:00.000Z",
      report: {
        summary: "小林搭建帐篷。",
        transcript: { language: "zh", segmentCount: 1 },
        personAnalysis: {
          status: "completed",
          videoId: "video-1",
          analyzedFrameCount: 1,
          trackCount: 1,
          appearanceCount: 1,
          embeddingTrackCount: 1,
          sampledFrameCount: 1,
          sampleIntervalSec: 1,
          downsampled: false,
        },
        shotContexts: [{
          shotIndex: 0,
          startSec: 0,
          endSec: 6,
          shotDescription: "小林在营地展开帐篷。",
          representativeFrames: [{
            midSec: 3,
            thumbnailUrl: "media://project/video-1/keyframe.jpg",
            framePath: "/tmp/keyframe.jpg",
          }],
          subtitleSegments: [{
            start: 1,
            end: 2,
            text: "先把帐篷铺开",
            words: [{ text: "先把帐篷铺开", start: 1, end: 2 }],
          }],
        }],
      },
      nodes: [{
        id: "node-1",
        startSec: 0,
        endSec: 6,
        title: "搭帐篷",
        nodeTypes: ["shot_change"],
        shotDescription: "小林在营地展开帐篷。",
        visualElements: [],
        audioElements: [],
        editIntent: "",
        emotionLabel: "",
        emotionIntensity: 0,
        narrativeFunction: "",
        confidence: 0.93,
        isHighlight: false,
      }],
      personAppearances: [{
        id: "appearance-1",
        personId: "person-1",
        videoId: "video-1",
        trackId: "track-1",
        startSec: 0,
        endSec: 6,
        confidence: 0.9,
        source: "face_track",
      }],
      persons: [{ personId: "person-1", appearanceCount: 1 }],
    });

    expect(understanding).toMatchObject({
      id: "legacy:analysis-1",
      status: "completed",
      requestedLevel: "semantic",
      completedCapabilities: [
        "media",
        "shots",
        "shot_descriptions",
        "transcript",
        "word_timing",
        "persons",
      ],
      language: "zh",
    });
    expect(understanding.shots[0]).toMatchObject({
      boundarySource: "fallback_partition",
      descriptionConfidence: 0.93,
      personIds: ["person-1"],
      fusedText: {
        caption: "小林在营地展开帐篷。\n对白：“先把帐篷铺开”",
      },
    });
    expect(understanding.shots[0].fusedText?.evidenceIds.length).toBe(2);
    expect(understanding.limitations).toContainEqual(expect.objectContaining({
      code: "LEGACY_BOUNDARY_PROVENANCE",
    }));
  });
});
