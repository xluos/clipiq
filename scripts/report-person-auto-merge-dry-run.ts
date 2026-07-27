#!/usr/bin/env node

import { existsSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { optimizePersonLibrary } from "../electron/identity/person-library-optimizer";
import type { PersonAppearanceEvidence } from "../electron/repositories/identity-repository";
import type { Person, SpeakerTrack } from "../src/types";

type Row = Record<string, any>;

function optionValue(args: string[], name: string): string | undefined {
  const index = args.indexOf(name);
  if (index < 0) return undefined;
  const value = args[index + 1];
  if (!value || value.startsWith("--")) throw new Error(`${name} 缺少参数`);
  return value;
}

function defaultDatabasePath(): string {
  if (process.platform === "win32" && process.env.APPDATA) {
    return path.join(process.env.APPDATA, "clipiq", "data.db");
  }
  return path.join(homedir(), "Library", "Application Support", "clipiq", "data.db");
}

function decodeEmbedding(value: unknown): number[] | undefined {
  if (!(value instanceof Uint8Array) || value.byteLength === 0 || value.byteLength % 4 !== 0) {
    return undefined;
  }
  const bytes = Uint8Array.from(value);
  return Array.from(new Float32Array(bytes.buffer));
}

function main(): void {
  const args = process.argv.slice(2);
  if (args.includes("--help") || args.includes("-h")) {
    console.log([
      "用法：npm run identity:merge-dry-run -- [--db <data.db>] [--json]",
      "",
      "只读人物、出镜向量和人工拆分约束，输出预计合并，不写数据库。",
    ].join("\n"));
    return;
  }
  const databasePath = path.resolve(optionValue(args, "--db") || defaultDatabasePath());
  if (!existsSync(databasePath)) throw new Error(`数据库不存在：${databasePath}`);
  const database = new DatabaseSync(databasePath, { readOnly: true });
  try {
    const people = database.prepare(`
      SELECT * FROM people ORDER BY id
    `).all().map((raw) => {
      const row = raw as Row;
      return {
        id: String(row.id),
        displayName: row.display_name || undefined,
        representativeThumbnailUrl: row.representative_thumbnail_url || undefined,
        status: row.status || "auto",
        mergedIntoPersonId: row.merged_into_person_id || undefined,
      } satisfies Person;
    });
    const appearances = database.prepare(`
      SELECT * FROM person_appearances
      ORDER BY video_id, start_sec, end_sec, id
    `).all().map((raw) => {
      const row = raw as Row;
      return {
        id: String(row.id),
        personId: row.person_id || undefined,
        videoId: String(row.video_id),
        trackId: String(row.track_id),
        startSec: Number(row.start_sec),
        endSec: Number(row.end_sec),
        confidence: Number(row.confidence),
        identityConfidence: row.identity_confidence == null
          ? undefined
          : Number(row.identity_confidence),
        thumbnailUrl: row.thumbnail_url || undefined,
        source: row.source || "face_track",
        manualLocked: Boolean(row.manual_locked),
        embeddingModel: row.embedding_model || undefined,
        embeddingQuality: row.embedding_quality == null
          ? undefined
          : Number(row.embedding_quality),
        embedding: decodeEmbedding(row.face_embedding),
      } satisfies PersonAppearanceEvidence;
    });
    const differentPersonPairs = database.prepare(`
      SELECT left_person_id, right_person_id
      FROM person_identity_constraints
      WHERE kind = 'different'
      ORDER BY left_person_id, right_person_id
    `).all().map((raw) => {
      const row = raw as Row;
      return {
        leftPersonId: String(row.left_person_id),
        rightPersonId: String(row.right_person_id),
      };
    });
    const speakerTracks = database.prepare(`
      SELECT *
      FROM speaker_tracks
      ORDER BY video_id, start_sec, end_sec, id
    `).all().map((raw) => {
      const row = raw as Row;
      return {
        id: String(row.id),
        videoId: String(row.video_id),
        speakerId: String(row.speaker_id),
        personId: row.person_id || undefined,
        startSec: Number(row.start_sec),
        endSec: Number(row.end_sec),
        confidence: Number(row.confidence),
        manualLocked: Boolean(row.manual_locked),
      } satisfies SpeakerTrack;
    });
    const report = optimizePersonLibrary({
      listPeople: () => people,
      listAppearanceEvidence: () => appearances,
      listDifferentPersonPairs: () => differentPersonPairs,
      listSpeakerTracks: () => speakerTracks,
      materializeAutomaticPersonClusters: () => {
        throw new Error("dry-run 不允许写入人物分组");
      },
      mergePeopleAutomatically: () => {
        throw new Error("dry-run 不允许合并人物");
      },
      demoteWeakAutomaticPeople: () => {
        throw new Error("dry-run 不允许降级人物");
      },
    });
    if (args.includes("--json")) {
      console.log(JSON.stringify({ databasePath, ...report }, null, 2));
      return;
    }
    console.log(
      `人物库整理预演：${report.activePersonCountBefore} → `
      + `${report.estimatedActivePersonCountAfter}；`
      + `新建 ${report.plannedClusterCount} 组，`
      + `合并 ${report.plannedMergeCount} 组，`
      + `隐藏 ${report.plannedDemotionCount} 个弱自动人物，`
      + `收纳 ${report.clusteredAppearanceCount} 段未归属出镜`,
    );
    for (const merge of report.mergeReport.merges) {
      console.log(
        `第 ${merge.round} 轮 · ${merge.sourcePersonId} → ${merge.targetPersonId} · `
        + `相似度 ${merge.similarity.toFixed(4)} · `
        + `runner-up ${merge.sourceRunnerUpSimilarity?.toFixed(4) || "无"} · `
        + `${merge.affectedVideoIds.length} 条素材`,
      );
    }
  } finally {
    database.close();
  }
}

try {
  main();
} catch (error) {
  console.error(
    `人物自动合并预演失败：${error instanceof Error ? error.message : String(error)}`,
  );
  process.exitCode = 1;
}
