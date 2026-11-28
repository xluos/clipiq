import type { FunctionComponent } from "react";
import { FolderOpen, Scissors } from "lucide-react";
import { formatStudioDuration } from "../../screens/studio-duration";
import type { EditPlan, StudioSession, Video } from "../../types";

export const STUDIO_OUTPUT_KIND_META = {
  draft: { label: "草稿", cls: "bg-indigo-50 dark:bg-indigo-950/40 text-indigo-700 dark:text-indigo-300" },
  "cut-list": { label: "剪辑清单", cls: "bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300" },
  idea: { label: "构思", cls: "bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300" },
} as const;

function folderNameFromPath(filePath: string | undefined): string {
  const normalized = String(filePath || "").replace(/\\/g, "/").replace(/\/+$/, "");
  if (!normalized) return "";
  const parts = normalized.split("/").filter(Boolean);
  return parts[parts.length - 1] || "";
}

function parentFolderNameFromFile(filePath: string | undefined): string {
  const normalized = String(filePath || "").replace(/\\/g, "/").replace(/\/+$/, "");
  if (!normalized) return "";
  const parts = normalized.split("/").filter(Boolean);
  return parts.length >= 2 ? parts[parts.length - 2] : "";
}

function formatTotalDurationCompact(totalSec: number): string {
  const safe = Math.max(0, Math.floor(totalSec));
  if (safe <= 0) return "";
  const hours = Math.floor(safe / 3600);
  const mins = Math.floor((safe % 3600) / 60);
  const secs = safe % 60;
  if (hours > 0) {
    return `${hours}:${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
  }
  return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
}

function formatSessionTimestamp(iso: string | undefined): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  const dd = String(d.getDate()).padStart(2, "0");
  const hh = String(d.getHours()).padStart(2, "0");
  const min = String(d.getMinutes()).padStart(2, "0");
  return `${mm}-${dd} ${hh}:${min}`;
}

function formatCanvasLabel(canvas: EditPlan["canvas"] | undefined): string {
  if (!canvas) return "";
  if (canvas.height > canvas.width) return "竖屏 9:16";
  if (canvas.width === canvas.height) return "方形 1:1";
  return "横屏 16:9";
}

export const SessionCard: FunctionComponent<{
  session: StudioSession;
  videoById: Map<string, Video>;
  onClick: () => void;
}> = ({ session, videoById, onClick }) => {
  const outputKind = session.output?.kind ?? "idea";
  const badge = STUDIO_OUTPUT_KIND_META[outputKind];
  const assetIds = session.usedAssetIds ?? [];
  const assets = assetIds
    .map((id) => videoById.get(id))
    .filter((video): video is Video => Boolean(video));

  // 优先用首段分镜引用的素材封面，其次取素材池首张封面，便于区分不同会话
  const leadStepAssetId = session.steps?.[0]?.shotRefs?.[0]?.assetProjectId;
  const leadStepVideo = leadStepAssetId ? videoById.get(leadStepAssetId) : undefined;
  const coverVideo =
    (leadStepVideo?.thumbnailUrl ? leadStepVideo : undefined) ??
    assets.find((video) => Boolean(video.thumbnailUrl));
  const extraThumbs = assets
    .filter((video) => video.thumbnailUrl && video.id !== coverVideo?.id)
    .slice(0, 2);

  const totalAssetDurationSec = assets.reduce(
    (sum, video) => sum + Math.max(0, Number(video.durationSec) || 0),
    0,
  );
  const totalDurationLabel = formatTotalDurationCompact(totalAssetDurationSec);
  const sourceFolder =
    folderNameFromPath(session.output?.autoRoughCutRun?.directoryPath) ||
    parentFolderNameFromFile(assets[0]?.localPath || assets[0]?.localFilePath);
  const sampleTitles = assets
    .map((video) => video.title || video.videoName || "")
    .filter(Boolean)
    .slice(0, 2);
  const canvasLabel = formatCanvasLabel(session.canvas);
  const targetDurationLabel = session.targetDurationSec
    ? `目标 ${formatStudioDuration(session.targetDurationSec)}`
    : "";
  const variantCount = session.output?.autoRoughCutRun?.variants?.length ?? 0;
  const stepCount = session.steps?.length ?? 0;
  const methodologyCount = session.appliedMethodologies?.length ?? 0;

  return (
    <button
      type="button"
      onClick={onClick}
      className="w-full text-left p-3.5 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/40 hover:border-slate-300 dark:hover:border-slate-700 transition-colors"
    >
      <div className="flex items-start gap-4">
        <div className="relative w-36 h-[82px] rounded-lg overflow-hidden border border-slate-200/80 dark:border-slate-800 bg-slate-100 dark:bg-slate-800/70 shrink-0">
          {coverVideo?.thumbnailUrl ? (
            extraThumbs.length >= 2 ? (
              <div className="grid grid-cols-3 h-full w-full gap-px bg-slate-200/80 dark:bg-slate-800">
                <img
                  src={coverVideo.thumbnailUrl}
                  alt={coverVideo.title}
                  className="col-span-2 h-full w-full object-cover"
                />
                <div className="grid grid-rows-2 h-full gap-px">
                  <img
                    src={extraThumbs[0].thumbnailUrl}
                    alt={extraThumbs[0].title}
                    className="h-full w-full object-cover"
                  />
                  <img
                    src={extraThumbs[1].thumbnailUrl}
                    alt={extraThumbs[1].title}
                    className="h-full w-full object-cover"
                  />
                </div>
              </div>
            ) : (
              <img
                src={coverVideo.thumbnailUrl}
                alt={coverVideo.title}
                className="h-full w-full object-cover"
              />
            )
          ) : (
            <div className="h-full w-full flex flex-col items-center justify-center gap-1 text-slate-400 dark:text-slate-500">
              <Scissors className="w-4 h-4" strokeWidth={1.5} />
              <span className="text-[10px] font-mono">暂无封面</span>
            </div>
          )}
          {totalDurationLabel && (
            <span className="absolute bottom-1 right-1 px-1.5 py-0.5 rounded bg-slate-950/75 text-white text-[10px] font-mono leading-none">
              {totalDurationLabel}
            </span>
          )}
        </div>

        <div className="flex-1 min-w-0">
          <div className="flex items-start justify-between gap-3">
            <div className="text-[14.5px] font-semibold tracking-tight text-slate-900 dark:text-slate-100 truncate">
              {session.goal || "未命名会话"}
            </div>
            <div className="flex items-center gap-1.5 shrink-0">
              {variantCount > 0 ? (
                <span className="text-[10.5px] font-mono px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300">
                  {variantCount} 版方案
                </span>
              ) : session.currentEditPlanId ? (
                <span className="text-[10.5px] font-mono px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300">
                  已出方案
                </span>
              ) : null}
              <span className={`text-[10.5px] font-mono px-1.5 py-0.5 rounded ${badge.cls}`}>
                {badge.label}
              </span>
            </div>
          </div>

          {(sourceFolder || sampleTitles.length > 0) && (
            <div className="flex items-center gap-2 mt-1.5 text-[12px] text-slate-600 dark:text-slate-400 min-w-0">
              {sourceFolder && (
                <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800/80 text-slate-700 dark:text-slate-300 text-[11px] font-medium shrink-0">
                  <FolderOpen className="w-3 h-3 text-slate-500 dark:text-slate-400" strokeWidth={1.5} />
                  {sourceFolder}
                </span>
              )}
              {sampleTitles.length > 0 && (
                <span className="truncate">
                  {sampleTitles.join("、")}
                  {assetIds.length > sampleTitles.length ? ` 等 ${assetIds.length} 条素材` : ""}
                </span>
              )}
            </div>
          )}

          <div className="flex flex-wrap items-center gap-x-3.5 gap-y-1 mt-2 text-[11px] font-mono text-slate-500 dark:text-slate-400">
            <span>{assetIds.length} 条素材</span>
            {canvasLabel && <span>{canvasLabel}</span>}
            {targetDurationLabel && <span>{targetDurationLabel}</span>}
            {stepCount > 0 && <span>{stepCount} 段镜头</span>}
            {session.targetPlatform && <span>{session.targetPlatform}</span>}
            {methodologyCount > 0 && <span>方法论 · {methodologyCount}</span>}
            <span className="ml-auto text-slate-400 dark:text-slate-500">
              更新 {formatSessionTimestamp(session.updatedAt || session.createdAt)}
            </span>
          </div>
        </div>
      </div>
    </button>
  );
};
