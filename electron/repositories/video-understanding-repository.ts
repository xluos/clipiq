import type { DatabaseSync } from "node:sqlite";
import type {
  UnderstandingCapability,
  UnderstandingLevel,
  VideoUnderstandingRecord,
} from "../../src/types";

type UnderstandingRow = Record<string, unknown>;

const LEVEL_RANK: Record<UnderstandingLevel, number> = {
  index: 0,
  semantic: 1,
  editing: 2,
};

function parseJson<T>(value: unknown, fallback: T): T {
  if (typeof value !== "string" || !value) return fallback;
  try {
    return JSON.parse(value) as T;
  } catch {
    return fallback;
  }
}

function toIso(value: unknown): string {
  return new Date(Number(value) || 0).toISOString();
}

function higherLevel(a: UnderstandingLevel, b: UnderstandingLevel): UnderstandingLevel {
  return LEVEL_RANK[a] >= LEVEL_RANK[b] ? a : b;
}

function mergeCapabilities(
  current: UnderstandingCapability[],
  incoming: UnderstandingCapability[] | undefined,
): UnderstandingCapability[] {
  return [...new Set([...current, ...(incoming || [])])];
}

export function migrateVideoUnderstandingSchema(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS video_understandings (
      id TEXT PRIMARY KEY,
      video_id TEXT NOT NULL,
      schema_version INTEGER NOT NULL,
      pipeline_version TEXT NOT NULL,
      source_fingerprint TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending',
      requested_level TEXT NOT NULL,
      completed_capabilities TEXT NOT NULL DEFAULT '[]',
      summary TEXT,
      language TEXT,
      manifest_path TEXT NOT NULL,
      duration_ms INTEGER,
      error_message TEXT,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      FOREIGN KEY (video_id) REFERENCES videos(id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_video_understandings_video
      ON video_understandings(video_id, updated_at DESC);
    CREATE INDEX IF NOT EXISTS idx_video_understandings_reuse
      ON video_understandings(video_id, schema_version, pipeline_version);
  `);
}

export function rowToVideoUnderstandingRecord(row: UnderstandingRow): VideoUnderstandingRecord {
  return {
    id: String(row.id),
    videoId: String(row.video_id),
    schemaVersion: 1,
    pipelineVersion: String(row.pipeline_version),
    sourceFingerprint: parseJson(row.source_fingerprint, { size: 0, mtimeMs: 0 }),
    status: row.status as VideoUnderstandingRecord["status"],
    requestedLevel: row.requested_level as UnderstandingLevel,
    completedCapabilities: parseJson(row.completed_capabilities, []),
    summary: typeof row.summary === "string" ? row.summary : undefined,
    language: typeof row.language === "string" ? row.language : undefined,
    manifestPath: String(row.manifest_path),
    durationMs: typeof row.duration_ms === "number" ? row.duration_ms : undefined,
    errorMessage: typeof row.error_message === "string" ? row.error_message : undefined,
    createdAt: toIso(row.created_at),
    updatedAt: toIso(row.updated_at),
  };
}

export type CreateVideoUnderstandingInput = Omit<
  VideoUnderstandingRecord,
  "schemaVersion" | "status" | "completedCapabilities" | "createdAt" | "updatedAt"
> & Partial<
  Pick<
    VideoUnderstandingRecord,
    "schemaVersion" | "status" | "completedCapabilities" | "createdAt" | "updatedAt"
  >
>;

export function createVideoUnderstandingRepository(db: DatabaseSync) {
  migrateVideoUnderstandingSchema(db);

  const getStatement = db.prepare("SELECT * FROM video_understandings WHERE id = ?");
  const latestStatement = db.prepare(`
    SELECT * FROM video_understandings
    WHERE video_id = ?
    ORDER BY updated_at DESC, created_at DESC
    LIMIT 1
  `);
  const listForVideoStatement = db.prepare(`
    SELECT * FROM video_understandings
    WHERE video_id = ?
    ORDER BY updated_at DESC, created_at DESC
  `);
  const listLatestStatement = db.prepare(`
    SELECT * FROM (
      SELECT video_understandings.*,
        ROW_NUMBER() OVER (
          PARTITION BY video_id
          ORDER BY updated_at DESC, created_at DESC
        ) AS row_number
      FROM video_understandings
    )
    WHERE row_number = 1
    ORDER BY updated_at DESC
  `);
  const upsertStatement = db.prepare(`
    INSERT INTO video_understandings (
      id, video_id, schema_version, pipeline_version, source_fingerprint,
      status, requested_level, completed_capabilities, summary, language,
      manifest_path, duration_ms, error_message, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      video_id=excluded.video_id,
      schema_version=excluded.schema_version,
      pipeline_version=excluded.pipeline_version,
      source_fingerprint=excluded.source_fingerprint,
      status=excluded.status,
      requested_level=excluded.requested_level,
      completed_capabilities=excluded.completed_capabilities,
      summary=excluded.summary,
      language=excluded.language,
      manifest_path=excluded.manifest_path,
      duration_ms=excluded.duration_ms,
      error_message=excluded.error_message,
      updated_at=excluded.updated_at
  `);

  const get = (id: string): VideoUnderstandingRecord | null => {
    const row = getStatement.get(id) as UnderstandingRow | undefined;
    return row ? rowToVideoUnderstandingRecord(row) : null;
  };

  const write = (record: VideoUnderstandingRecord): VideoUnderstandingRecord => {
    upsertStatement.run(
      record.id,
      record.videoId,
      record.schemaVersion,
      record.pipelineVersion,
      JSON.stringify(record.sourceFingerprint),
      record.status,
      record.requestedLevel,
      JSON.stringify(record.completedCapabilities),
      record.summary ?? null,
      record.language ?? null,
      record.manifestPath,
      record.durationMs ?? null,
      record.errorMessage ?? null,
      Date.parse(record.createdAt),
      Date.parse(record.updatedAt),
    );
    return get(record.id)!;
  };

  const patchRecord = (
    id: string,
    patch: Partial<Omit<VideoUnderstandingRecord, "id" | "videoId" | "createdAt">>,
  ): VideoUnderstandingRecord => {
    const current = get(id);
    if (!current) throw new Error(`VideoUnderstanding 不存在: ${id}`);
    const nextLevel = patch.requestedLevel
      ? higherLevel(current.requestedLevel, patch.requestedLevel)
      : current.requestedLevel;
    return write({
      ...current,
      ...patch,
      id: current.id,
      videoId: current.videoId,
      createdAt: current.createdAt,
      requestedLevel: nextLevel,
      completedCapabilities: mergeCapabilities(
        current.completedCapabilities,
        patch.completedCapabilities,
      ),
      updatedAt: new Date().toISOString(),
    });
  };

  return {
    get,

    getLatest(videoId: string): VideoUnderstandingRecord | null {
      const row = latestStatement.get(videoId) as UnderstandingRow | undefined;
      return row ? rowToVideoUnderstandingRecord(row) : null;
    },

    listForVideo(videoId: string): VideoUnderstandingRecord[] {
      return listForVideoStatement
        .all(videoId)
        .map((row) => rowToVideoUnderstandingRecord(row as UnderstandingRow));
    },

    listLatest(): VideoUnderstandingRecord[] {
      return listLatestStatement
        .all()
        .map((row) => rowToVideoUnderstandingRecord(row as UnderstandingRow));
    },

    create(input: CreateVideoUnderstandingInput): VideoUnderstandingRecord {
      if (get(input.id)) throw new Error(`VideoUnderstanding 已存在: ${input.id}`);
      const now = new Date().toISOString();
      return write({
        ...input,
        schemaVersion: input.schemaVersion ?? 1,
        status: input.status ?? "pending",
        completedCapabilities: input.completedCapabilities ?? [],
        createdAt: input.createdAt ?? now,
        updatedAt: input.updatedAt ?? now,
      });
    },

    patch: patchRecord,

    completeCapability(
      id: string,
      capability: UnderstandingCapability,
      patch: Partial<Omit<VideoUnderstandingRecord, "id" | "videoId" | "createdAt">> = {},
    ): VideoUnderstandingRecord {
      return patchRecord(id, {
        ...patch,
        completedCapabilities: [capability, ...(patch.completedCapabilities || [])],
      });
    },

    markFailed(id: string, errorMessage: string): VideoUnderstandingRecord {
      return patchRecord(id, { status: "failed", errorMessage });
    },
  };
}
