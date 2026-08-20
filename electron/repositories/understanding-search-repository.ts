import type { DatabaseSync } from "node:sqlite";
import type { UnderstandingSearchResult, VideoUnderstanding } from "../../src/types";

export function migrateUnderstandingSearchSchema(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS understanding_search_documents (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      natural_id TEXT NOT NULL UNIQUE,
      video_id TEXT NOT NULL,
      understanding_id TEXT NOT NULL,
      entity_type TEXT NOT NULL,
      entity_id TEXT NOT NULL,
      start_sec REAL NOT NULL,
      end_sec REAL NOT NULL,
      evidence_ids TEXT NOT NULL DEFAULT '[]',
      content TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_understanding_search_video
      ON understanding_search_documents(video_id, entity_type, start_sec);
    CREATE VIRTUAL TABLE IF NOT EXISTS understanding_search_fts USING fts5(
      natural_id UNINDEXED,
      title,
      description,
      transcript,
      onscreen_text,
      people,
      tokenize='unicode61'
    );
  `);
}

function safeQuery(query: string): string {
  return query.trim().split(/\s+/).filter(Boolean).map((term) => `"${term.replaceAll('"', '""')}"`).join(" AND ");
}

export function createUnderstandingSearchRepository(db: DatabaseSync) {
  migrateUnderstandingSearchSchema(db);
  return {
    replaceUnderstanding(understanding: VideoUnderstanding, videoTitle = "", personNames: Record<string, string> = {}): void {
      const documents: Array<Record<string, any>> = [];
      documents.push({
        naturalId: `${understanding.id}:video`, entityType: "video", entityId: understanding.videoId,
        startSec: 0, endSec: understanding.durationSec, title: videoTitle,
        description: understanding.summary || "", transcript: "", onscreenText: "", people: "",
        evidenceIds: [],
      });
      for (const chapter of understanding.chapters || []) {
        documents.push({
          naturalId: `${understanding.id}:chapter:${chapter.id}`, entityType: "chapter", entityId: chapter.id,
          startSec: chapter.startSec, endSec: chapter.endSec, title: chapter.title || "",
          description: chapter.summary, transcript: "", onscreenText: "", people: "",
          evidenceIds: chapter.evidenceIds,
        });
      }
      for (const shot of understanding.shots) {
        const transcript = shot.transcriptSegments.map((item) => item.text).join(" ");
        const onscreenText = (shot.onScreenTextSegments || []).map((item) => item.text).join(" ");
        const people = shot.personIds.map((id) => personNames[id] || id).join(" ");
        documents.push({
          naturalId: `${understanding.id}:shot:${shot.id}`, entityType: "shot", entityId: shot.id,
          startSec: shot.startSec, endSec: shot.endSec, title: videoTitle,
          description: shot.fusedText?.caption || shot.description || "", transcript, onscreenText, people,
          evidenceIds: [...new Set([...shot.evidence.map((item) => item.id), ...(shot.fusedText?.evidenceIds || [])])],
        });
        for (const [index, event] of (shot.eventSegments || []).entries()) {
          documents.push({
            naturalId: `${understanding.id}:event:${shot.id}:${index}`, entityType: "event",
            entityId: `${shot.id}:event:${index}`, startSec: event.startSec, endSec: event.endSec,
            title: videoTitle, description: event.summary, transcript, onscreenText, people,
            evidenceIds: shot.evidence.map((item) => item.id),
          });
        }
      }
      db.exec("BEGIN IMMEDIATE");
      try {
        const prior = db.prepare("SELECT natural_id FROM understanding_search_documents WHERE understanding_id = ?")
          .all(understanding.id) as Array<{ natural_id: string }>;
        const deleteFts = db.prepare("DELETE FROM understanding_search_fts WHERE natural_id = ?");
        for (const row of prior) deleteFts.run(row.natural_id);
        db.prepare("DELETE FROM understanding_search_documents WHERE understanding_id = ?").run(understanding.id);
        const insertDocument = db.prepare(`INSERT INTO understanding_search_documents
          (natural_id, video_id, understanding_id, entity_type, entity_id, start_sec, end_sec, evidence_ids, content)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`);
        const insertFts = db.prepare(`INSERT INTO understanding_search_fts
          (natural_id, title, description, transcript, onscreen_text, people) VALUES (?, ?, ?, ?, ?, ?)`);
        for (const document of documents) {
          const content = [document.title, document.description, document.transcript, document.onscreenText, document.people].filter(Boolean).join("\n");
          insertDocument.run(document.naturalId, understanding.videoId, understanding.id, document.entityType,
            document.entityId, document.startSec, document.endSec, JSON.stringify(document.evidenceIds), content);
          insertFts.run(document.naturalId, document.title, document.description, document.transcript, document.onscreenText, document.people);
        }
        db.exec("COMMIT");
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
    },

    search(query: string, options: { videoId?: string; limit?: number } = {}): UnderstandingSearchResult[] {
      const match = safeQuery(query);
      if (!match) return [];
      let rows = db.prepare(`
        SELECT d.*, bm25(understanding_search_fts, 0, 6, 4, 3, 2) AS rank,
          snippet(understanding_search_fts, 2, '[', ']', '…', 18) AS snippet
        FROM understanding_search_fts
        JOIN understanding_search_documents d USING(natural_id)
        WHERE understanding_search_fts MATCH ? AND (? IS NULL OR d.video_id = ?)
        ORDER BY rank
        LIMIT ?
      `).all(match, options.videoId || null, options.videoId || null, Math.max(1, Math.min(100, options.limit ?? 30))) as Array<Record<string, any>>;
      if (rows.length === 0) {
        rows = db.prepare(`
          SELECT *, content AS snippet, 0 AS rank
          FROM understanding_search_documents
          WHERE content LIKE ? AND (? IS NULL OR video_id = ?)
          ORDER BY entity_type = 'shot' DESC, start_sec
          LIMIT ?
        `).all(`%${query.trim()}%`, options.videoId || null, options.videoId || null,
          Math.max(1, Math.min(100, options.limit ?? 30))) as Array<Record<string, any>>;
      }
      return rows.map((row) => ({
        videoId: row.video_id, understandingId: row.understanding_id,
        entityType: row.entity_type, entityId: row.entity_id,
        startSec: row.start_sec, endSec: row.end_sec,
        evidenceIds: JSON.parse(row.evidence_ids || "[]"),
        snippet: row.snippet || row.content, score: -Number(row.rank || 0),
      }));
    },
  };
}
