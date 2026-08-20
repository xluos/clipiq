import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";
import { createAnalysisRepository } from "./analysis-repository";

const require = createRequire(import.meta.url);
const { DatabaseSync } = require("node:sqlite") as typeof import("node:sqlite");
type Database = import("node:sqlite").DatabaseSync;

function database() {
  const db = new DatabaseSync(":memory:");
  db.exec(`
    CREATE TABLE analyses (
      id TEXT PRIMARY KEY, video_id TEXT, pipeline_id TEXT, status TEXT,
      options TEXT, provider_snapshot TEXT, result TEXT, token_usage TEXT,
      duration_ms INTEGER, error_message TEXT, progress INTEGER, stage TEXT,
      stage_index INTEGER, message TEXT, heartbeat_at INTEGER, started_at INTEGER,
      completed_at INTEGER, created_at INTEGER
    );
  `);
  return db;
}

function insert(db: Database, result: unknown, pipelineId = "builtin-pipeline") {
  db.prepare(`
    INSERT INTO analyses (
      id, video_id, pipeline_id, status, result, started_at, completed_at, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `).run("analysis-1", "video-1", pipelineId, "completed", JSON.stringify(result), 1, 2, 1);
}

describe("analysis repository", () => {
  it("returns a compact list projection without nodes, transcript or frames", () => {
    const db = database();
    insert(db, {
      nodes: Array.from({ length: 50 }, (_, index) => ({ id: `node-${index}` })),
      report: { summary: "列表摘要", transcript: { text: "大量字幕" } },
      frames: Array.from({ length: 20 }, (_, index) => ({ index })),
    });
    const repo = createAnalysisRepository(db);

    const [summary] = repo.list();

    expect(summary.result).toEqual({ nodeCount: 50, report: { summary: "列表摘要", globalSummary: undefined } });
    expect(JSON.stringify(summary)).not.toContain("大量字幕");
    expect(JSON.stringify(summary)).not.toContain("node-49");
  });

  it("loads the complete result only from the detail query", () => {
    const db = database();
    insert(db, { nodes: [{ id: "node-full" }], report: { summary: "完整报告" } });
    const repo = createAnalysisRepository(db);

    expect(repo.get("analysis-1")?.result).toEqual({
      nodes: [{ id: "node-full" }],
      report: { summary: "完整报告" },
    });
  });

  it("merges partial result writes instead of replacing the JSON column", () => {
    const db = database();
    insert(db, { nodes: [{ id: "node-kept" }] });
    const repo = createAnalysisRepository(db);

    repo.mergeResult("analysis-1", { report: { summary: "新增报告" } });

    expect(repo.get("analysis-1")?.result).toEqual({
      nodes: [{ id: "node-kept" }],
      report: { summary: "新增报告" },
    });
  });
});
