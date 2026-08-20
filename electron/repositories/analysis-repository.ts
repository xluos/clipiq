import type { DatabaseSync } from "node:sqlite";
import type { Analysis } from "../../src/types";

type AnalysisRow = Record<string, any>;

const BASE_COLUMNS = `
  id, video_id, pipeline_id, status, options, provider_snapshot, token_usage,
  duration_ms, error_message, progress, stage, stage_index, message, heartbeat_at,
  started_at, completed_at, created_at
`;

const SUMMARY_COLUMNS = `
  json_extract(result, '$.topic') AS preview_topic,
  json_extract(result, '$.target') AS preview_target,
  json_extract(result, '$.summary') AS preview_summary,
  json_extract(result, '$.globalSummary') AS preview_global_summary,
  json_extract(result, '$.report.summary') AS preview_report_summary,
  json_extract(result, '$.report.globalSummary') AS preview_report_global_summary,
  json_extract(result, '$.tags') AS preview_tags,
  json_array_length(json_extract(result, '$.nodes')) AS preview_node_count
`;

function parseJson<T>(value: unknown): T | undefined {
  if (typeof value !== "string" || !value) return undefined;
  try {
    return JSON.parse(value) as T;
  } catch {
    return undefined;
  }
}

function toIso(value: unknown): string {
  return new Date(Number(value) || Date.now()).toISOString();
}

function commonAnalysis(row: AnalysisRow): Omit<Analysis, "result"> {
  return {
    id: row.id,
    videoId: row.video_id,
    pipelineId: row.pipeline_id,
    status: row.status || "analyzing",
    options: parseJson(row.options),
    providerSnapshot: parseJson(row.provider_snapshot),
    tokenUsage: parseJson(row.token_usage),
    durationMs: row.duration_ms || undefined,
    errorMessage: row.error_message || undefined,
    progress: row.progress ?? undefined,
    stage: row.stage || undefined,
    stageIndex: row.stage_index ?? undefined,
    message: row.message || undefined,
    heartbeatAt: row.heartbeat_at || undefined,
    startedAt: toIso(row.started_at),
    completedAt: row.completed_at ? toIso(row.completed_at) : undefined,
    createdAt: toIso(row.created_at),
  };
}

export function rowToAnalysisDetail(row: AnalysisRow): Analysis {
  return {
    ...commonAnalysis(row),
    result: parseJson(row.result),
  };
}

export function rowToAnalysisSummary(row: AnalysisRow): Analysis {
  const summary = row.preview_summary || row.preview_report_summary || undefined;
  const globalSummary = row.preview_global_summary || row.preview_report_global_summary || undefined;
  const tags = parseJson<string[]>(row.preview_tags);
  const result = row.pipeline_id === "builtin-content"
    ? {
      topic: row.preview_topic || undefined,
      target: row.preview_target || undefined,
      summary,
      globalSummary,
      tags,
    }
    : {
      nodeCount: Number(row.preview_node_count) || 0,
      report: { summary, globalSummary },
    };
  const hasPreview = Object.values(result).some((value) => {
    if (value && typeof value === "object" && !Array.isArray(value)) {
      return Object.values(value).some(Boolean);
    }
    return Array.isArray(value) ? value.length > 0 : Boolean(value);
  });
  return {
    ...commonAnalysis(row),
    ...(hasPreview ? { result } : {}),
  };
}

export function createAnalysisRepository(db: DatabaseSync) {
  return {
    list(videoId?: string): Analysis[] {
      const where = videoId ? " WHERE video_id = ?" : "";
      const rows = db.prepare(`
        SELECT ${BASE_COLUMNS}, ${SUMMARY_COLUMNS}
        FROM analyses${where}
        ORDER BY created_at DESC
      `).all(...(videoId ? [videoId] : []));
      return rows.map((row) => rowToAnalysisSummary(row as AnalysisRow));
    },

    get(analysisId: string): Analysis | null {
      const row = db.prepare("SELECT * FROM analyses WHERE id = ?").get(analysisId) as AnalysisRow | undefined;
      return row ? rowToAnalysisDetail(row) : null;
    },

    delete(analysisId: string): { deleted: boolean; videoId?: string } {
      const row = db.prepare("SELECT video_id FROM analyses WHERE id = ?").get(analysisId) as AnalysisRow | undefined;
      if (!row) return { deleted: false };
      db.prepare("DELETE FROM analyses WHERE id = ?").run(analysisId);
      return { deleted: true, videoId: row.video_id };
    },

    mergeResult(analysisId: string, patch: unknown): void {
      if (patch == null) {
        db.prepare("UPDATE analyses SET result = NULL WHERE id = ?").run(analysisId);
        return;
      }
      if (typeof patch !== "object" || Array.isArray(patch)) {
        throw new Error("analysis result patch 必须是对象或 null");
      }
      const row = db.prepare("SELECT result FROM analyses WHERE id = ?").get(analysisId) as AnalysisRow | undefined;
      const existing = parseJson<Record<string, unknown>>(row?.result) || {};
      db.prepare("UPDATE analyses SET result = ? WHERE id = ?")
        .run(JSON.stringify({ ...existing, ...(patch as Record<string, unknown>) }), analysisId);
    },
  };
}
