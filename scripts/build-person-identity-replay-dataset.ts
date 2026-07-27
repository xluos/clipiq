#!/usr/bin/env node

import { existsSync } from "node:fs";
import { link, mkdir, stat, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import type {
  VlogEvaluationDatasetManifest,
  VlogEvaluationMaterial,
} from "../electron/editing/vlog-evaluation-dataset";

type Row = Record<string, unknown>;

function defaultUserDataDir(): string {
  if (process.platform === "win32") {
    return path.join(process.env.APPDATA || homedir(), "clipiq");
  }
  if (process.platform === "darwin") {
    return path.join(homedir(), "Library", "Application Support", "clipiq");
  }
  return path.join(process.env.XDG_CONFIG_HOME || path.join(homedir(), ".config"), "clipiq");
}

function canonicalPersonId(
  personId: string,
  mergedIntoByPersonId: Map<string, string>,
): string {
  let current = personId;
  const visited = new Set<string>();
  while (mergedIntoByPersonId.has(current) && !visited.has(current)) {
    visited.add(current);
    current = mergedIntoByPersonId.get(current) || current;
  }
  return current;
}

function finiteFocusBounds(row: Row) {
  const values = [
    row.focus_x,
    row.focus_y,
    row.focus_width,
    row.focus_height,
  ].map(Number);
  if (
    !values.every(Number.isFinite)
    || values[0] < 0
    || values[1] < 0
    || values[2] <= 0
    || values[3] <= 0
  ) {
    return undefined;
  }
  return {
    x: values[0],
    y: values[1],
    width: values[2],
    height: values[3],
  };
}

async function ensureHardLink(source: string, target: string): Promise<void> {
  if (existsSync(target)) {
    const [sourceStat, targetStat] = await Promise.all([stat(source), stat(target)]);
    if (sourceStat.size !== targetStat.size) {
      throw new Error(`已有回放素材与源文件大小不一致：${target}`);
    }
    return;
  }
  await link(source, target);
}

async function main(): Promise<void> {
  const userDataDir = defaultUserDataDir();
  const outputDir = path.resolve(
    process.argv[2]
      || path.join(
        userDataDir,
        "evaluation-datasets",
        "人物 身份 historical replay 20260727",
      ),
  );
  const databasePath = path.join(userDataDir, "data.db");
  if (!existsSync(databasePath)) {
    throw new Error(`人物库不存在：${databasePath}`);
  }
  await mkdir(path.join(outputDir, "media"), { recursive: true });

  const database = new DatabaseSync(databasePath, { readOnly: true });
  try {
    const people = database.prepare(`
      SELECT id, merged_into_person_id FROM people
    `).all() as Row[];
    const mergedIntoByPersonId = new Map(
      people
        .filter((row) => row.merged_into_person_id)
        .map((row) => [String(row.id), String(row.merged_into_person_id)]),
    );
    const rows = database.prepare(`
      SELECT
        a.id AS appearance_id,
        a.person_id,
        a.start_sec,
        a.end_sec,
        a.focus_x,
        a.focus_y,
        a.focus_width,
        a.focus_height,
        v.id AS video_id,
        v.local_path,
        v.duration_sec,
        v.orientation
      FROM person_appearances a
      JOIN videos v ON v.id = a.video_id
      WHERE a.person_id IS NOT NULL
        AND v.local_path IS NOT NULL
      ORDER BY v.id, a.start_sec, a.end_sec, a.id
    `).all() as Row[];

    const rowsByVideo = new Map<string, Row[]>();
    for (const row of rows) {
      const localPath = String(row.local_path || "");
      if (!localPath || !existsSync(localPath)) continue;
      const videoId = String(row.video_id);
      const list = rowsByVideo.get(videoId) || [];
      list.push(row);
      rowsByVideo.set(videoId, list);
    }

    const materials: VlogEvaluationMaterial[] = [];
    let materialIndex = 0;
    for (const [videoId, appearances] of rowsByVideo) {
      materialIndex += 1;
      const first = appearances[0];
      const sourcePath = String(first.local_path);
      const extension = path.extname(sourcePath) || ".mp4";
      const relativeFile = `media/${String(materialIndex).padStart(3, "0")}${extension.toLowerCase()}`;
      await ensureHardLink(sourcePath, path.join(outputDir, relativeFile));
      materials.push({
        key: videoId,
        file: relativeFile,
        durationSec: Number(first.duration_sec),
        orientation: first.orientation === "portrait" ? "portrait" : "landscape",
        shotRoles: [],
        traits: [],
        identities: appearances.map((row, index) => ({
          id: `${videoId}:historical:${index + 1}`,
          personKey: canonicalPersonId(
            String(row.person_id),
            mergedIntoByPersonId,
          ),
          startSec: Number(row.start_sec),
          endSec: Number(row.end_sec),
          focusBounds: finiteFocusBounds(row),
        })),
      });
    }

    const manifest: VlogEvaluationDatasetManifest = {
      version: 1,
      id: "clipiq-person-identity-historical-replay-20260727",
      title: "ClipIQ 历史人物标签回放（非人工真值）",
      profile: "identity_bootstrap",
      materials,
    };
    const manifestPath = path.join(outputDir, "manifest.json");
    await writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
    console.log(manifestPath);
    console.log(
      `${materials.length} 条素材 · ${
        materials.reduce((sum, material) => sum + material.identities.length, 0)
      } 个人物区间 · 标签来自现有人物库，不可替代人工固定集门禁`,
    );
  } finally {
    database.close();
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.stack || error.message : String(error));
  process.exitCode = 1;
});
