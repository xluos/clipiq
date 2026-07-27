import type {
  Analysis,
  AnalysisReport,
  PersonAppearance,
  Shot,
  Video,
} from "../types";

const MEDIA_FILENAME_PATTERN =
  /\.(mp4|mov|m4v|avi|mkv|webm|mts|m2ts|3gp)$/i;

export function isMediaFilename(title: string): boolean {
  return MEDIA_FILENAME_PATTERN.test(title.trim());
}

export function videoDirectoryPath(video: Video): string {
  const localPath = String(video.localPath || "").replace(/[\\/]+$/, "");
  const separatorIndex = Math.max(
    localPath.lastIndexOf("\\"),
    localPath.lastIndexOf("/"),
  );
  return separatorIndex > 0 ? localPath.slice(0, separatorIndex) : "";
}

export function videoDirectoryName(video: Video): string {
  const directoryPath = videoDirectoryPath(video);
  return directoryPath.split(/[\\/]/).filter(Boolean).at(-1) || "未分目录";
}

export function assetContentTitle(asset: Video, shots: Shot[]): string {
  if (!isMediaFilename(asset.title)) return asset.title;
  const description = shots
    .map((shot) => shot.description?.trim())
    .find(Boolean);
  if (!description) return asset.title;

  const clause = description
    .replace(/^(这个|该)?镜头(主要)?(展示|呈现|记录|捕捉|描绘)(了|的是)?/u, "")
    .split(/[。！？；\n]/u)[0]
    .trim();
  if (!clause) return asset.title;
  return clause.length > 32 ? `${clause.slice(0, 32)}…` : clause;
}

export function latestAnalysisSummary(
  analyses: Analysis[] | undefined,
): string | undefined {
  const latest = [...(analyses || [])]
    .filter((analysis) => analysis.status === "completed")
    .sort((a, b) => {
      const aTime = Date.parse(a.completedAt || a.createdAt || a.startedAt);
      const bTime = Date.parse(b.completedAt || b.createdAt || b.startedAt);
      return bTime - aTime;
    })[0];
  if (!latest?.result || typeof latest.result !== "object") return undefined;

  const result = latest.result as {
    report?: Partial<AnalysisReport>;
    globalSummary?: string;
    summary?: string;
  };
  const summary = (
    result.report?.globalSummary
    || result.report?.summary
    || result.globalSummary
    || result.summary
    || ""
  ).trim();
  return summary || undefined;
}

export function appearancesInShot(
  shot: Shot,
  appearances: PersonAppearance[],
): PersonAppearance[] {
  const videoId = shot.videoId || shot.assetProjectId;
  return appearances.filter((appearance) =>
    appearance.videoId === videoId
    && appearance.endSec > shot.startSec
    && appearance.startSec < shot.endSec
  );
}

export function personIdsInVideo(
  videoId: string,
  appearances: PersonAppearance[],
): string[] {
  return [...new Set(
    appearances
      .filter((appearance) => appearance.videoId === videoId)
      .map((appearance) => appearance.personId)
      .filter((personId): personId is string => Boolean(personId)),
  )];
}
