import type {
  UnderstoodShot,
  VideoUnderstanding,
  VideoUnderstandingText,
} from "../../src/types";

function uniqueText(values: unknown[]): string[] {
  return [...new Set(values.map((value) => String(value || "").trim()).filter(Boolean))];
}

export function buildVideoUnderstandingText(
  understanding: VideoUnderstanding,
): VideoUnderstandingText {
  const shots = understanding.shots.map((shot: UnderstoodShot) => {
    const transcript = uniqueText(shot.transcriptSegments.map((segment) => segment.text)).join(" ");
    const onScreenText = uniqueText(
      (shot.onScreenTextSegments || []).map((segment) => segment.text),
    ).join(" ");
    const eventSummaries = uniqueText(
      (shot.eventSegments || []).map((segment) => segment.summary),
    );
    const visualDescription = String(shot.description || "").trim();
    const text = String(shot.fusedText?.caption || "").trim()
      || uniqueText([visualDescription, transcript, onScreenText, ...eventSummaries]).join("；");
    return {
      shotId: shot.id,
      startSec: shot.startSec,
      endSec: shot.endSec,
      text,
      ...(visualDescription ? { visualDescription } : {}),
      ...(transcript ? { transcript } : {}),
      ...(onScreenText ? { onScreenText } : {}),
      eventSummaries,
      personIds: [...new Set(shot.personIds || [])],
      evidenceIds: [...new Set([
        ...(shot.fusedText?.evidenceIds || []),
        ...shot.evidence.map((evidence) => evidence.id),
      ])],
    };
  });
  const summary = String(understanding.summary || "").trim()
    || (understanding.chapters || []).map((chapter) => chapter.summary).filter(Boolean).join("\n")
    || shots.map((shot) => shot.text).filter(Boolean).join("\n");
  return {
    schemaVersion: 1,
    understandingId: understanding.id,
    videoId: understanding.videoId,
    summary,
    chapters: understanding.chapters || [],
    shots,
    generatedAt: understanding.updatedAt,
  };
}

export function formatVideoUnderstandingText(
  document: VideoUnderstandingText,
  options: { maximumCharacters?: number } = {},
): string {
  const maximumCharacters = Math.max(1_000, options.maximumCharacters || 24_000);
  const lines = [
    document.summary ? `视频总览：${document.summary}` : "",
    ...document.chapters.map((chapter) =>
      `[${chapter.startSec.toFixed(1)}-${chapter.endSec.toFixed(1)}s] 章节${chapter.title ? `「${chapter.title}」` : ""}：${chapter.summary}`),
    ...document.shots.map((shot) =>
      `[${shot.startSec.toFixed(1)}-${shot.endSec.toFixed(1)}s][${shot.shotId}] ${shot.text}`),
  ].filter(Boolean);
  const output = lines.join("\n");
  return output.length <= maximumCharacters
    ? output
    : `${output.slice(0, maximumCharacters)}\n（文本投影已按上下文预算截断）`;
}
