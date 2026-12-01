// 素材库模块 — v2 Phase 1
// list 网格 + filter chips + 标签 + 搜索
// ShotList 双栏: 视频预览 + 镜头索引

import { type FunctionComponent, type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import type {
  AppLocation,
  ExecutionTier,
  PackagingDensity,
  Person,
  RoughCutMusicSelection,
  Shot,
  Video,
} from "../types";
import { useConfigStore } from "../stores/config";
import { StudioTierBar } from "../features/studio/StudioTierBar";
import {
  DynamicDurationSliderCard,
  RoughCutBgmSelector,
  RoughCutPackagingSelector,
} from "../features/studio/RoughCutControls";
import {
  derivePacingProfile,
  recommendTargetDuration,
} from "../lib/duration-recommender";
import { invalidateTierRuntimeSnapshot } from "../features/settings/useTierRuntime";
import {
  Folder,
  Upload as UploadIcon,
  ArrowLeft,
  Star,
  Film,
  Search,
  Plus,
  Play,
  Sparkles,
  UserRound,
  Check,
  Tags,
  X,
  Scissors,
  ChevronDown,
  ChevronRight,
} from "lucide-react";
import { PeopleManager } from "../components/PeopleManager";
import {
  runAutoRoughCutWorkflow,
  type AutoRoughCutApi,
  type AutoRoughCutProgress,
} from "../lib/auto-rough-cut-workflow";
import type { SelectedVideoDirectory } from "../electron-api";
import { queryClient } from "../queries/client";
import { IDENTITY_QUERY_KEY, useIdentityEvidence } from "../queries/identity";
import {
  appearancesInShot,
  assetContentTitle,
  latestAnalysisSummary,
  personIdsInVideo,
  videoDirectoryName,
  videoDirectoryPath,
} from "../lib/library-analysis-view";
import { ensureVideoUnderstood, needsVideoUnderstanding } from "../lib/video-understanding-service";
import { PlayableVideoPlayer } from "../components/PlayableVideoPlayer";
import { setActiveStudioSessionId } from "../product/active-studio-session";
import { createStudioSessionFromAssets } from "../features/studio/create-session";
import { useNavigationStore } from "../stores/navigation";
import { useSelectionStore } from "../stores/selection";
import { useVideos, useUpsertVideo } from "../queries/videos";
import { useUpsertSession } from "../queries/sessions";
import { useAnalysesByVideo, useShotsByVideo } from "../queries/indexes";

export function LibraryScreen() {
  const currentLocation = useNavigationStore((state) => state.currentLocation);
  if (currentLocation.module !== "library") return null;
  const screen = currentLocation.screen;
  if (screen === "shot-list") return <ShotListScreen />;
  // 旧位置仍可能从持久化导航状态恢复；详情完成前安全回退到可用的镜头列表。
  if (screen === "shot-detail") return <ShotListScreen />;
  if (screen === "upload") return <LibraryUploadScreen />;
  return <LibraryListScreen />;
}

function activeAssetId(): string | null {
  try { return window.sessionStorage.getItem("clipiq-active-asset-id"); } catch { return null; }
}
function setActiveAssetId(id: string | null) {
  try {
    if (id) window.sessionStorage.setItem("clipiq-active-asset-id", id);
    else window.sessionStorage.removeItem("clipiq-active-asset-id");
  } catch { /* noop */ }
}

function videoPlaybackUrl(video: Video): string | undefined {
  if (video.localVideoPath) return video.localVideoPath;
  if (!video.localPath) return undefined;
  if (video.localPath.startsWith("media://")) return video.localPath;
  return `media://external/${encodeURIComponent(video.localPath)}`;
}

async function refreshLibraryAnalysisData() {
  await Promise.all([
    queryClient.invalidateQueries({ queryKey: ["videos"] }),
    queryClient.invalidateQueries({ queryKey: ["shots"] }),
    queryClient.invalidateQueries({ queryKey: ["analyses"] }),
    queryClient.invalidateQueries({ queryKey: IDENTITY_QUERY_KEY }),
  ]);
}

function automaticCutErrorMessage(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  if (
    message.includes("Vlog Planner 输出无效")
    || message.includes("Planner 没有返回任何有效候选窗口")
    || message.includes("sourceDecisions")
  ) {
    return "粗剪方案生成失败，素材分析结果已保留。请重试。";
  }
  return message.replace(
    /^Error invoking remote method '[^']+': Error:\s*/,
    "",
  );
}

// ─────────────────────────────────────────────────────────────
// list

type LibraryAnalysisFilter =
  | "all"
  | "needs-analysis"
  | "completed"
  | "analyzing"
  | "interrupted";

function LibraryListScreen() {
  const projects = useVideos().data ?? [];
  const setLocation = useNavigationStore((state) => state.setLocation);
  const shotsByAsset = useShotsByVideo();
  const analysesByVideo = useAnalysesByVideo();
  const upsertSessionMutation = useUpsertSession();
  const identityEvidence = useIdentityEvidence();
  const [view, setView] = useState<"assets" | "people">("assets");
  const [analysisFilter, setAnalysisFilter] = useState<LibraryAnalysisFilter>("all");
  const [directoryFilter, setDirectoryFilter] = useState("");
  const [tagFilter, setTagFilter] = useState("");
  const [personFilter, setPersonFilter] = useState("");
  const [favoriteOnly, setFavoriteOnly] = useState(false);
  const [query, setQuery] = useState("");
  const [searchMatchIds, setSearchMatchIds] = useState<Set<string> | null>(null);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [tagDraft, setTagDraft] = useState("");
  const [analyzingIds, setAnalyzingIds] = useState<Set<string>>(new Set());
  const [batchProgress, setBatchProgress] = useState("");
  const [actionError, setActionError] = useState("");
  const thumbnailRequests = useRef(new Set<string>());

  const assets = useMemo(() => projects.filter((p) => p.videoRole === "asset"), [projects]);
  const totalDurationSec = useMemo(() => assets.reduce((sum, a) => sum + (a.durationSec || 0), 0), [assets]);
  const appearances = identityEvidence.data?.appearances || [];
  const people = identityEvidence.data?.people || [];
  const directoryOptions = useMemo(() => {
    const labels = new Map<string, string>();
    for (const asset of assets) {
      const path = videoDirectoryPath(asset);
      if (path) labels.set(path, videoDirectoryName(asset));
    }
    return [...labels.entries()].sort((left, right) =>
      left[1].localeCompare(right[1], "zh-CN")
    );
  }, [assets]);
  const tagOptions = useMemo(() => [...new Set<string>(
    assets.flatMap((asset) => (asset.tags || []).map(String)),
  )].sort((left, right) => left.localeCompare(right, "zh-CN")), [assets]);
  const personOptions = useMemo(() => {
    const assetIds = new Set(assets.map((asset) => asset.id));
    const visiblePersonIds = new Set(
      appearances
        .filter((appearance) => assetIds.has(appearance.videoId))
        .map((appearance) => appearance.personId)
        .filter((personId): personId is string => Boolean(personId)),
    );
    return people
      .filter((person) =>
        visiblePersonIds.has(person.id)
        && person.status !== "merged"
      )
      .sort((left, right) =>
        (left.displayName || left.id).localeCompare(
          right.displayName || right.id,
          "zh-CN",
        )
      );
  }, [appearances, assets, people]);

  useEffect(() => {
    const normalized = query.trim();
    if (!normalized || !window.videoAnalyzer?.searchUnderstanding) {
      setSearchMatchIds(null);
      return;
    }
    let cancelled = false;
    const timer = window.setTimeout(() => {
      window.videoAnalyzer!.searchUnderstanding({ query: normalized, limit: 100 })
        .then((results) => {
          if (!cancelled) setSearchMatchIds(new Set(results.map((result) => result.videoId)));
        })
        .catch(() => {
          if (!cancelled) setSearchMatchIds(null);
        });
    }, 200);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [query]);

  const filtered = useMemo(() => {
    return assets.filter((a) => {
      const shots = shotsByAsset[a.id] || a.shots || [];
      const needsAnalysis = needsVideoUnderstanding(shots);
      if (analysisFilter === "needs-analysis" && !needsAnalysis) return false;
      if (analysisFilter === "completed" && needsAnalysis) return false;
      if (analysisFilter === "analyzing" && a.status !== "analyzing") return false;
      if (analysisFilter === "interrupted" && a.status !== "interrupted") return false;
      if (directoryFilter && videoDirectoryPath(a) !== directoryFilter) return false;
      if (tagFilter && !(a.tags || []).includes(tagFilter)) return false;
      if (
        personFilter
        && !appearances.some((appearance) =>
          appearance.videoId === a.id && appearance.personId === personFilter)
      ) return false;
      if (favoriteOnly) {
        const shots = shotsByAsset[a.id] || a.shots || [];
        if (!shots.some((s) => s.isFavorite)) return false;
      }
      if (query) {
        if (searchMatchIds) return searchMatchIds.has(a.id);
        const q = query.toLowerCase();
        const searchable = [
          a.title,
          videoDirectoryName(a),
          assetContentTitle(a, shots),
          latestAnalysisSummary(analysesByVideo[a.id]),
          ...shots.map((shot) => shot.description),
          ...(a.tags || []),
        ].filter(Boolean).join(" ").toLowerCase();
        if (!searchable.includes(q)) {
          return false;
        }
      }
      return true;
    });
  }, [
    analysisFilter,
    analysesByVideo,
    appearances,
    assets,
    directoryFilter,
    favoriteOnly,
    personFilter,
    query,
    searchMatchIds,
    shotsByAsset,
    tagFilter,
  ]);

  const pendingFiltered = filtered.filter((asset) =>
    needsVideoUnderstanding(shotsByAsset[asset.id] || asset.shots || [])
  );
  const selectedAssets = assets.filter((asset) => selectedIds.has(asset.id));

  useEffect(() => {
    const api = window.videoAnalyzer;
    if (!api?.ensureVideoThumbnail) return;
    let cancelled = false;
    const fillMissingThumbnails = async () => {
      for (const asset of assets) {
        if (
          cancelled
          || asset.thumbnailUrl
          || !asset.localPath
          || thumbnailRequests.current.has(asset.id)
        ) continue;
        thumbnailRequests.current.add(asset.id);
        try {
          const thumbnailUrl = await api.ensureVideoThumbnail(asset.id);
          if (cancelled || !thumbnailUrl) continue;
          queryClient.setQueryData<Video[]>(["videos", {}], (current = []) =>
            current.map((video) =>
              video.id === asset.id ? { ...video, thumbnailUrl } : video
            )
          );
        } catch {
          thumbnailRequests.current.delete(asset.id);
        }
      }
    };
    void fillMissingThumbnails();
    return () => {
      cancelled = true;
    };
  }, [assets]);

  const analyzeAssets = async (targets: Video[]) => {
    if (!window.videoAnalyzer || targets.length === 0) return;
    setActionError("");
    const failures: string[] = [];
    for (let index = 0; index < targets.length; index += 1) {
      const asset = targets[index];
      setAnalyzingIds((current) => new Set(current).add(asset.id));
      setBatchProgress(`理解 ${index + 1}/${targets.length} · ${asset.title}`);
      try {
        await ensureVideoUnderstood(window.videoAnalyzer, asset.id, {
          level: "semantic",
          onProgress: (event) => {
            const detail = [event.capability, event.message]
              .map((value) => String(value || "").trim())
              .filter(Boolean)
              .join(" · ");
            setBatchProgress(
              `理解 ${index + 1}/${targets.length} · ${asset.title}`
              + (detail ? ` · ${detail}` : ""),
            );
          },
        });
        await refreshLibraryAnalysisData();
      } catch (error) {
        failures.push(`${asset.title}：${error instanceof Error ? error.message : String(error)}`);
      } finally {
        setAnalyzingIds((current) => {
          const next = new Set(current);
          next.delete(asset.id);
          return next;
        });
      }
    }
    setBatchProgress("");
    if (failures.length > 0) {
      setActionError(failures.slice(0, 3).join("\n"));
    }
  };

  const toggleSelected = (videoId: string) => {
    setSelectedIds((current) => {
      const next = new Set(current);
      if (next.has(videoId)) next.delete(videoId);
      else next.add(videoId);
      return next;
    });
  };

  const toggleSelectFiltered = () => {
    const allSelected = filtered.length > 0
      && filtered.every((asset) => selectedIds.has(asset.id));
    setSelectedIds((current) => {
      const next = new Set(current);
      for (const asset of filtered) {
        if (allSelected) next.delete(asset.id);
        else next.add(asset.id);
      }
      return next;
    });
  };

  const applyTagsToSelection = async () => {
    const tags: string[] = [...new Set<string>(
      tagDraft
        .split(/[,，]/)
        .map((tag) => tag.trim())
        .filter(Boolean),
    )].slice(0, 12);
    if (!window.videoAnalyzer || selectedAssets.length === 0 || tags.length === 0) return;
    setActionError("");
    const updated: Video[] = selectedAssets.map((asset) => ({
      ...asset,
      tags: [...new Set([...(asset.tags || []), ...tags])].slice(0, 24),
      updatedAt: new Date().toISOString(),
    }));
    queryClient.setQueryData<Video[]>(["videos", {}], (current = []) => {
      const updates = new Map<string, Video>(
        updated.map((asset) => [asset.id, asset]),
      );
      return current.map((asset) => updates.get(asset.id) || asset);
    });
    try {
      await Promise.all(updated.map((asset) => window.videoAnalyzer.upsertVideo(asset)));
      await queryClient.invalidateQueries({ queryKey: ["videos"] });
      setTagDraft("");
    } catch (error) {
      setActionError(error instanceof Error ? error.message : String(error));
      await queryClient.invalidateQueries({ queryKey: ["videos"] });
    }
  };

  const createRoughCutFromSelection = () => {
    if (selectedAssets.length === 0) return;
    const session = createStudioSessionFromAssets(selectedAssets.map((asset) => asset.id));
    upsertSessionMutation.mutate(session);
    setActiveStudioSessionId(session.id);
    setLocation({ module: "studio", screen: "editor" });
  };

  const uploadLoc: AppLocation = { module: "library", screen: "upload" };
  const shotListLoc: AppLocation = { module: "library", screen: "shot-list" };

  return (
    <div className="flex-1 flex flex-col bg-slate-50 dark:bg-[#0A0A0B] overflow-hidden">
      <header className="border-b border-slate-200 dark:border-slate-800 bg-white/70 dark:bg-slate-900/40 px-8 py-5 shrink-0">
        <div className="max-w-6xl mx-auto">
          <div className="text-[10.5px] font-mono tracking-[0.14em] uppercase text-slate-500 dark:text-slate-400">
            素材库 · LIBRARY
          </div>
          <div className="flex items-baseline gap-3 mt-1.5">
            <h1 className="text-[22px] font-semibold tracking-tight text-slate-900 dark:text-slate-100">
              {view === "assets" ? "所有素材" : "人物"}
            </h1>
            <span className="text-[11.5px] font-mono text-slate-500 dark:text-slate-400">
              {view === "assets"
                ? `${filtered.length}/${assets.length} 条 · ${formatTotalDuration(totalDurationSec)} 总时长`
                : "跨素材人物档案"}
            </span>
            <div className="flex-1" />
            {view === "assets" && (
              <div className="flex items-center gap-2">
                {pendingFiltered.length > 0 ? (
                  <>
                    <button
                      onClick={() => setLocation(uploadLoc)}
                      className="inline-flex items-center gap-1.5 h-9 px-3 rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-[13px] font-medium text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800"
                    >
                      <UploadIcon className="w-3.5 h-3.5" strokeWidth={1.5} />
                      导入素材
                    </button>
                    <button
                      onClick={() => analyzeAssets(pendingFiltered)}
                      disabled={analyzingIds.size > 0}
                      className="inline-flex items-center gap-1.5 h-9 px-3 rounded-md bg-indigo-600 hover:bg-indigo-700 text-white text-[13px] font-medium disabled:opacity-50"
                    >
                      <Sparkles className="w-3.5 h-3.5" strokeWidth={1.5} />
                      理解待处理 · {pendingFiltered.length}
                    </button>
                  </>
                ) : (
                  <button
                    onClick={() => setLocation(uploadLoc)}
                    className="inline-flex items-center gap-1.5 h-9 px-3 rounded-md bg-indigo-600 hover:bg-indigo-700 text-white text-[13px] font-medium"
                  >
                    <UploadIcon className="w-3.5 h-3.5" strokeWidth={1.5} />
                    导入素材
                  </button>
                )}
              </div>
            )}
          </div>
          <div className="flex items-center gap-1.5 mt-4 flex-wrap">
            <FilterChip active={view === "assets"} onClick={() => setView("assets")}>素材</FilterChip>
            <FilterChip active={view === "people"} onClick={() => setView("people")}>人物</FilterChip>
            {view === "assets" && (
              <>
                <div className="w-px h-4 bg-slate-200 dark:bg-slate-800 mx-1" />
                <LibrarySelect
                  ariaLabel="分析状态"
                  value={analysisFilter}
                  onChange={(value) => setAnalysisFilter(value as LibraryAnalysisFilter)}
                  options={[
                    ["all", "全部状态"],
                    ["needs-analysis", "待理解"],
                    ["completed", "可搜索"],
                    ["analyzing", "分析中"],
                    ["interrupted", "已中断"],
                  ]}
                />
                <LibrarySelect
                  ariaLabel="素材目录"
                  value={directoryFilter}
                  onChange={setDirectoryFilter}
                  options={[
                    ["", "全部目录"],
                    ...directoryOptions.map(([path, name]) => [path, name] as [string, string]),
                  ]}
                />
                <LibrarySelect
                  ariaLabel="素材标签"
                  value={tagFilter}
                  onChange={setTagFilter}
                  options={[
                    ["", "全部标签"],
                    ...tagOptions.map((tag) => [tag, tag] as [string, string]),
                  ]}
                />
                <LibrarySelect
                  ariaLabel="出场人物"
                  value={personFilter}
                  onChange={setPersonFilter}
                  options={[
                    ["", "全部人物"],
                    ...personOptions.map((person) => [
                      person.id,
                      person.displayName || `人物 ${person.id.slice(-4)}`,
                    ] as [string, string]),
                  ]}
                />
                <FilterChip active={favoriteOnly} onClick={() => setFavoriteOnly((value) => !value)}>
                  收藏
                </FilterChip>
                <button
                  onClick={toggleSelectFiltered}
                  disabled={filtered.length === 0}
                  className="h-7 px-2.5 rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-[11.5px] text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-40"
                >
                  {filtered.length > 0 && filtered.every((asset) => selectedIds.has(asset.id))
                    ? "取消当前筛选"
                    : `选择当前筛选 · ${filtered.length}`}
                </button>
                <div className="flex-1 min-w-4" />
                <div className="relative">
                  <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 w-3 h-3 text-slate-400" strokeWidth={1.5} />
                  <input
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                    placeholder="搜索素材名 / 标签"
                    className="h-7 pl-7 pr-3 text-[12px] w-52 rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-indigo-200 dark:focus:ring-indigo-900/40"
                  />
                </div>
              </>
            )}
          </div>
          {view === "assets" && selectedAssets.length > 0 && (
            <div className="mt-3 flex items-center gap-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 px-3 py-2">
              <span className="text-[11.5px] font-mono text-slate-600 dark:text-slate-300">
                已选 {selectedAssets.length} 条
              </span>
              <Tags className="w-3.5 h-3.5 text-slate-400" strokeWidth={1.5} />
              <input
                value={tagDraft}
                onChange={(event) => setTagDraft(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter") applyTagsToSelection();
                }}
                placeholder="输入标签，多个用逗号分隔"
                className="h-7 flex-1 min-w-44 bg-transparent text-[12px] text-slate-800 dark:text-slate-200 placeholder:text-slate-400 focus:outline-none"
              />
              <button
                onClick={applyTagsToSelection}
                disabled={!tagDraft.trim()}
                className="h-7 px-3 rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-[11.5px] text-slate-700 dark:text-slate-200 disabled:opacity-40"
              >
                添加标签
              </button>
              <button
                onClick={createRoughCutFromSelection}
                className="inline-flex h-7 items-center gap-1.5 rounded-md bg-indigo-600 px-3 text-[11.5px] text-white hover:bg-indigo-700"
              >
                <Scissors className="h-3.5 w-3.5" strokeWidth={1.5} />
                用已选素材新建粗剪
              </button>
              <button
                onClick={() => setSelectedIds(new Set())}
                aria-label="清除选择"
                className="w-7 h-7 rounded-md grid place-items-center text-slate-500 hover:bg-slate-200 dark:hover:bg-slate-700"
              >
                <X className="w-3.5 h-3.5" strokeWidth={1.5} />
              </button>
            </div>
          )}
          {(batchProgress || actionError) && (
            <div className={`mt-3 text-[11.5px] whitespace-pre-line ${
              actionError
                ? "text-red-600 dark:text-red-400"
                : "text-slate-600 dark:text-slate-300"
            }`}>
              {actionError || batchProgress}
            </div>
          )}
        </div>
      </header>

      <main className="flex-1 overflow-y-auto">
        <div className="max-w-6xl mx-auto px-8 py-8">
          {view === "people" ? (
            <PeopleManager videos={projects} />
          ) : assets.length === 0 ? (
            <EmptyLibrary onUpload={() => setLocation(uploadLoc)} />
          ) : filtered.length === 0 ? (
            <div className="text-center py-12 text-[13px] text-slate-500">没有匹配的素材</div>
          ) : (
            <div className="grid gap-[18px]" style={{ gridTemplateColumns: "repeat(auto-fill, minmax(220px, 1fr))" }}>
              {filtered.map((a) => (
                <AssetCard
                  key={a.id}
                  asset={a}
                  shots={shotsByAsset[a.id] || a.shots || []}
                  summary={latestAnalysisSummary(analysesByVideo[a.id])}
                  personCount={personIdsInVideo(
                    a.id,
                    appearances,
                  ).length}
                  selected={selectedIds.has(a.id)}
                  analyzing={analyzingIds.has(a.id)}
                  onToggleSelected={() => toggleSelected(a.id)}
                  onAnalyze={() => analyzeAssets([a])}
                  onClick={() => {
                    setActiveAssetId(a.id);
                    setLocation(shotListLoc);
                  }}
                />
              ))}
            </div>
          )}
        </div>
      </main>
    </div>
  );
}

const FilterChip: FunctionComponent<{ active?: boolean; onClick: () => void; children: ReactNode }> = ({ active, onClick, children }) => (
  <button
    onClick={onClick}
    className={`inline-flex items-center h-7 px-3 rounded-full border text-[12px] transition-colors ${
      active
        ? "bg-indigo-50 dark:bg-indigo-950/40 border-indigo-200 dark:border-indigo-800/50 text-indigo-700 dark:text-indigo-300"
        : "bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800"
    }`}
  >
    {children}
  </button>
);

const LibrarySelect: FunctionComponent<{
  ariaLabel: string;
  value: string;
  options: Array<[string, string]>;
  onChange: (value: string) => void;
}> = ({ ariaLabel, value, options, onChange }) => {
  const allValue = "__all__";

  return (
    <Select
      value={value || allValue}
      onValueChange={(nextValue) => onChange(nextValue === allValue ? "" : nextValue)}
    >
      <SelectTrigger
        aria-label={ariaLabel}
        size="sm"
        className="w-auto min-w-28 max-w-44 border-slate-200 bg-white px-2.5 text-[11.5px] text-slate-700 shadow-none hover:bg-slate-50 data-[state=open]:border-indigo-200 data-[state=open]:bg-indigo-50 data-[state=open]:text-indigo-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300 dark:hover:bg-slate-800 dark:data-[state=open]:border-indigo-800/50 dark:data-[state=open]:bg-indigo-950/40 dark:data-[state=open]:text-indigo-300"
      >
        <SelectValue />
      </SelectTrigger>
      <SelectContent
        position="item-aligned"
        className="min-w-40 border-slate-200 bg-white text-slate-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
      >
        {options.map(([optionValue, label]) => (
          <SelectItem
            key={optionValue || allValue}
            value={optionValue || allValue}
            className="text-[12px] focus:bg-slate-100 focus:text-slate-900 data-[state=checked]:bg-indigo-50 data-[state=checked]:text-indigo-700 dark:focus:bg-slate-800 dark:focus:text-slate-100 dark:data-[state=checked]:bg-indigo-950/40 dark:data-[state=checked]:text-indigo-300"
          >
            {label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
};

function EmptyLibrary({ onUpload }: { onUpload: () => void }) {
  return (
    <div className="border border-dashed border-slate-300 dark:border-slate-700 rounded-xl bg-white/50 dark:bg-slate-900/30 px-8 py-16 text-center">
      <div className="w-12 h-12 mx-auto rounded-xl bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 flex items-center justify-center mb-4">
        <Film className="w-5 h-5 text-slate-500 dark:text-slate-400" strokeWidth={1.5} />
      </div>
      <h2 className="text-[16px] font-semibold tracking-tight text-slate-900 dark:text-slate-100">素材库还是空的</h2>
      <p className="mt-2 text-[13.5px] text-slate-600 dark:text-slate-400 max-w-md mx-auto leading-relaxed">
        把拍摄素材上传到素材库,会自动分镜并描述每个镜头,后续在剪辑中可以直接用。
      </p>
      <button
        onClick={onUpload}
        className="mt-6 inline-flex items-center gap-1.5 h-9 px-4 rounded-md bg-indigo-600 hover:bg-indigo-700 text-white text-[13px] font-medium"
      >
        <UploadIcon className="w-3.5 h-3.5" strokeWidth={2} />
        上传第一条素材
      </button>
    </div>
  );
}

const AssetCard: FunctionComponent<{
  asset: Video;
  shots: Shot[];
  summary?: string;
  personCount: number;
  selected: boolean;
  analyzing: boolean;
  onToggleSelected: () => void;
  onAnalyze: () => void;
  onClick: () => void;
}> = ({
  asset,
  shots,
  summary,
  personCount,
  selected,
  analyzing,
  onToggleSelected,
  onAnalyze,
  onClick,
}) => {
  const shotCount = shots.length;
  const displayTitle = assetContentTitle(asset, shots);
  const contentSummary = summary || shots[0]?.description;
  const analyzed = !needsVideoUnderstanding(shots);
  const statusLabel = analyzed
    ? "可搜索"
    : analyzing || asset.status === "analyzing"
      ? "分析中"
      : asset.status === "interrupted"
        ? "已中断"
        : "待理解";
  return (
    <article
      className="flex flex-col text-left bg-white dark:bg-slate-900/40 border border-slate-200 dark:border-slate-800 rounded-lg overflow-hidden hover:border-slate-300 dark:hover:border-slate-700 transition-colors"
    >
      <button onClick={onClick} className="flex-1 flex flex-col w-full text-left">
        <div className="aspect-video bg-gradient-to-br from-slate-700 to-slate-900 relative">
          {(asset.thumbnailUrl || shots[0]?.thumbnailUrl) && (
            <img
              src={asset.thumbnailUrl || shots[0]?.thumbnailUrl}
              alt={asset.title}
              className="absolute inset-0 w-full h-full object-cover"
            />
          )}
          {videoPlaybackUrl(asset) && (
            <span className="absolute inset-0 grid place-items-center bg-black/10 opacity-0 hover:opacity-100 transition-opacity">
              <span className="grid h-10 w-10 place-items-center rounded-full bg-black/60 text-white">
                <Play className="h-4 w-4" strokeWidth={1.5} fill="currentColor" />
              </span>
            </span>
          )}
          <span className="absolute bottom-1.5 right-1.5 px-1.5 py-0.5 rounded bg-black/70 text-white font-mono text-[10px]">
            {formatDuration(asset.durationSec)}
          </span>
          <span className={`absolute left-1.5 top-1.5 px-1.5 py-0.5 rounded text-[10px] font-medium ${
            analyzed
              ? "bg-emerald-50 text-emerald-700"
              : analyzing || asset.status === "analyzing"
                ? "bg-indigo-50 text-indigo-700"
                : "bg-amber-50 text-amber-700"
          }`}>
            {statusLabel}
          </span>
        </div>
        <div className="flex-1 flex flex-col px-3 py-2.5">
          <div className="text-[13px] font-medium text-slate-900 dark:text-slate-100 truncate leading-snug" title={displayTitle}>
            {displayTitle}
          </div>
          {contentSummary && (
            <p className="mt-1.5 text-[11.5px] leading-relaxed text-slate-600 dark:text-slate-400 line-clamp-2" title={contentSummary}>
              {contentSummary}
            </p>
          )}
          <div className="mt-1 flex items-center gap-1.5 text-[10.5px] font-mono tracking-wider text-slate-500 dark:text-slate-400">
            <span>{shotCount} 镜头</span>
            <span>· {personCount} 人</span>
            {asset.updatedAt && <span>· {formatDate(asset.updatedAt)}</span>}
          </div>
          {(asset.tags?.length ?? 0) > 0 && (
            <div className="flex flex-wrap gap-1 mt-1.5">
              {asset.tags!.slice(0, 4).map((t) => (
                <span key={t} className="text-[10px] font-mono px-1 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-400">
                  {t}
                </span>
              ))}
            </div>
          )}
        </div>
      </button>
      <div className="mt-auto h-9 border-t border-slate-200 dark:border-slate-800 px-2.5 flex items-center gap-2">
        <button
          onClick={onToggleSelected}
          aria-label={selected ? "取消选择素材" : "选择素材"}
          className={`w-6 h-6 rounded-md border grid place-items-center ${
            selected
              ? "bg-indigo-50 border-indigo-300 text-indigo-700"
              : "border-slate-300 dark:border-slate-700 text-transparent"
          }`}
        >
          {selected && <Check className="w-3.5 h-3.5" strokeWidth={2} />}
        </button>
        <span className="text-[10px] font-mono text-slate-400 truncate" title={videoDirectoryPath(asset)}>
          {videoDirectoryName(asset)}
        </span>
        <div className="flex-1" />
        {!analyzed && (
          <button
            onClick={onAnalyze}
            disabled={analyzing}
            className="h-7 px-2 rounded-md text-[11.5px] text-indigo-700 dark:text-indigo-300 hover:bg-indigo-50 dark:hover:bg-indigo-950/40 disabled:opacity-50"
          >
            {analyzing ? "分析中" : "分析"}
          </button>
        )}
      </div>
    </article>
  );
};

// ─────────────────────────────────────────────────────────────
// upload (composer 简化版,接入主进程后会复用 HomeScreen 的 inspectVideoPath / openVideoFile)

export function LibraryUploadScreen({ studioEntry = false }: { studioEntry?: boolean }) {
  const setLocation = useNavigationStore((state) => state.setLocation);
  const setActiveProjectId = useSelectionStore((state) => state.setActiveVideoId);
  const defaultExecutionTier = useConfigStore((state) => state.executionTier);
  const upsertSessionMutation = useUpsertSession();
  const upsertVideoMutation = useUpsertVideo();
  const backToList: AppLocation = studioEntry
    ? { module: "studio", screen: "list" }
    : { module: "library", screen: "list" };
  const allVideos = useVideos().data ?? [];
  const [selectedTier, setSelectedTier] = useState<ExecutionTier>(defaultExecutionTier);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState<string>("");
  const [goal, setGoal] = useState("");
  const [directoryPath, setDirectoryPath] = useState("");
  const [directoryFileCount, setDirectoryFileCount] = useState(0);
  const [directoryEstimatedSec, setDirectoryEstimatedSec] = useState(0);
  const [directoryDurationMeasured, setDirectoryDurationMeasured] = useState(false);
  const [stylePreset, setStylePreset] = useState<"freeform" | "vlog" | "talking_head" | "highlight_reel">("freeform");
  const [durationMode, setDurationMode] = useState<"auto" | "manual">("auto");
  const [manualDurationSec, setManualDurationSec] = useState<number | undefined>(undefined);
  const [packagingDensity, setPackagingDensity] = useState<PackagingDensity>("standard");
  const [musicSelection, setMusicSelection] = useState<RoughCutMusicSelection>({ mode: "none" });
  const [canvasMode, setCanvasMode] = useState<"auto" | "landscape" | "portrait">("auto");
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [variantCount, setVariantCount] = useState<1 | 2 | 3>(1);
  const [enableCriticLoop, setEnableCriticLoop] = useState(false);
  const [burnSubtitles, setBurnSubtitles] = useState(false);
  const [autoProgress, setAutoProgress] = useState<AutoRoughCutProgress | null>(null);

  useEffect(() => {
    setSelectedTier(defaultExecutionTier);
  }, [defaultExecutionTier]);

  const estimateSelectionDuration = (selection: SelectedVideoDirectory) => {
    const byPath = new Map(
      allVideos
        .filter((v) => v.localPath && v.durationSec > 0)
        .map((v) => [String(v.localPath).replace(/\\/g, "/").toLowerCase(), v.durationSec]),
    );
    let knownSec = 0;
    let unknownCount = 0;
    for (const file of selection.files) {
      const hit = byPath.get(String(file.filePath).replace(/\\/g, "/").toLowerCase());
      if (hit) knownSec += hit;
      else unknownCount += 1;
    }
    setDirectoryFileCount(selection.files.length);
    setDirectoryEstimatedSec(Math.round(knownSec + unknownCount * 30));
    setDirectoryDurationMeasured(unknownCount === 0 && knownSec > 0);
  };

  const runAutomaticCut = async (selection: SelectedVideoDirectory) => {
      setBusy("正在生成粗剪方案…");
      const trimmedGoal = goal.trim();
      const autoRec = recommendTargetDuration({
        totalRawDurationSec: directoryEstimatedSec,
        clipCount: selection.files.length,
        stylePreset: stylePreset !== "freeform" ? stylePreset : undefined,
      });
      const parsedDuration =
        durationMode === "manual" && manualDurationSec && manualDurationSec > 0
          ? manualDurationSec
          : undefined;
      const pacing = derivePacingProfile(
        parsedDuration ?? autoRec.recommendedSec,
        autoRec.recommendedSec,
      );
      const explicitCanvas =
        canvasMode === "portrait"
          ? { width: 1080, height: 1920, fps: 25 }
          : canvasMode === "landscape"
            ? { width: 1920, height: 1080, fps: 25 }
            : undefined;
      const useAdvanced = Boolean(
        trimmedGoal ||
        parsedDuration ||
        explicitCanvas ||
        variantCount > 1 ||
        packagingDensity !== "standard" ||
        musicSelection.mode !== "none",
      );
      const result = await runAutoRoughCutWorkflow(
        window.videoAnalyzer as unknown as AutoRoughCutApi,
        selection,
        {
          mode: useAdvanced ? "advanced" : "auto",
          engine: "v2",
          executionTier: selectedTier,
          ...(trimmedGoal ? { goal: trimmedGoal } : {}),
          ...(stylePreset !== "freeform" ? { stylePreset } : {}),
          ...(parsedDuration ? { targetDurationSec: parsedDuration } : {}),
          packagingDensity,
          pacingDensity: pacing.density,
          musicSelection,
          ...(explicitCanvas ? { canvas: explicitCanvas } : {}),
          variantCount,
          enableCriticLoop,
          subtitleMode: burnSubtitles ? "burn" : "soft",
          maxRounds: 3,
          targetScore: 85,
        },
        { onProgress: setAutoProgress },
      );
      queryClient.setQueryData<Video[]>(["videos", {}], (current = []) => {
        return [...result.videos, ...current.filter((video) =>
          !result.videos.some((next) => next.id === video.id)
        )];
      });
      await refreshLibraryAnalysisData();
      invalidateTierRuntimeSnapshot();
      upsertSessionMutation.mutate(result.session);
      try {
        window.sessionStorage.setItem(
          "clipiq-active-session-id",
          result.session.id,
        );
      } catch { /* noop */ }
      setBusy("");
      setLocation({ module: "studio", screen: "editor" });
  };

  const handlePickDirectory = async () => {
    setError("");
    setAutoProgress(null);
    if (!window.videoAnalyzer) {
      setError("当前为浏览器预览模式，主进程不可用");
      return;
    }
    try {
      setBusy("选择素材目录");
      const selection = await window.videoAnalyzer.openVideoDirectory();
      if (selection) {
        setDirectoryPath(selection.directoryPath);
        estimateSelectionDuration(selection);
      }
      setBusy("");
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setBusy("");
    }
  };

  const handleStartAutomaticCut = async () => {
    setError("");
    setAutoProgress(null);
    if (!window.videoAnalyzer?.inspectVideoDirectory) {
      setError("当前环境不能读取素材目录");
      return;
    }
    if (!directoryPath.trim()) {
      setError("请选择素材目录");
      return;
    }
    try {
      setBusy("读取素材目录");
      const selection = await window.videoAnalyzer.inspectVideoDirectory(
        directoryPath,
      );
      setDirectoryPath(selection.directoryPath);
      estimateSelectionDuration(selection);
      await runAutomaticCut(selection);
    } catch (e) {
      setError(automaticCutErrorMessage(e));
      setBusy("");
    }
  };

  const handlePickFile = async () => {
    setError("");
    if (!window.videoAnalyzer) {
      setError("当前为浏览器预览模式,主进程不可用");
      return;
    }
    try {
      setBusy("打开视频文件...");
      const video = await window.videoAnalyzer.openVideoFile();
      if (!video) { setBusy(""); return; }
      const id = `asset-${Date.now()}`;
      const now = new Date().toISOString();
      const newVideo: import("../types").Video = {
        id,
        title: video.filename,
        sourceType: "local",
        localPath: video.filePath,
        durationSec: video.durationSec,
        width: video.width,
        height: video.height,
        orientation: video.orientation,
        videoRole: "asset",
        status: "ready",
        tags: [],
        createdAt: now,
        updatedAt: now,
      };
      await upsertVideoMutation.mutateAsync(newVideo);
      setActiveProjectId(id);
      setActiveAssetId(id);

      setBusy("理解素材内容...");
      await ensureVideoUnderstood(window.videoAnalyzer, newVideo.id, {
        level: "semantic",
      });
      await refreshLibraryAnalysisData();
      setBusy("");
      setLocation({ module: "library", screen: "shot-list" });
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setBusy("");
    }
  };

  return (
    <div className="flex-1 flex flex-col bg-slate-50 dark:bg-[#0A0A0B] overflow-hidden">
      <header className="border-b border-slate-200 dark:border-slate-800 bg-white/70 dark:bg-slate-900/40 px-8 py-3 shrink-0 flex items-center gap-3">
        <button
          onClick={() => setLocation(backToList)}
          className="inline-flex items-center gap-1.5 h-8 px-2 rounded-md text-[13px] text-slate-600 dark:text-slate-300 hover:bg-slate-200/60 dark:hover:bg-slate-800/60"
        >
          <ArrowLeft className="w-3.5 h-3.5" strokeWidth={1.5} />
          {studioEntry ? "剪辑" : "素材库"}
        </button>
        <h1 className="text-[14px] font-semibold tracking-tight text-slate-900 dark:text-slate-100">
          {studioEntry ? "从目录新建粗剪" : "导入素材"}
        </h1>
      </header>
      <main className="flex-1 overflow-y-auto">
        <div className="max-w-4xl mx-auto px-8 py-10 space-y-6">
          {studioEntry && <section className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/40 p-6">
            <div className="flex items-start gap-3">
              <div className="w-10 h-10 rounded-lg bg-indigo-600 text-white flex items-center justify-center shrink-0">
                <Sparkles className="w-4 h-4" strokeWidth={1.75} />
              </div>
              <div>
                <h2 className="text-[17px] font-semibold tracking-tight text-slate-900 dark:text-slate-100">从目录自动粗剪</h2>
                <p className="mt-1 text-[12.5px] text-slate-500 dark:text-slate-400">选择拍摄文件夹，自动理解画面与台词，快速生成可预览、可导出的粗剪成片。</p>
              </div>
            </div>

            <label className="block mt-6">
              <span className="block mb-2 text-[11.5px] font-mono tracking-wider text-slate-500 dark:text-slate-400">素材目录</span>
              <div className="flex gap-2">
                <input
                  value={directoryPath}
                  onChange={(event) => setDirectoryPath(event.target.value)}
                  disabled={!!busy}
                  placeholder="输入或选择包含视频素材的文件夹"
                  className="min-w-0 flex-1 h-10 rounded-lg border border-slate-300 dark:border-slate-700 bg-transparent px-3 font-mono text-[12px] text-slate-900 dark:text-slate-100 outline-none focus:border-indigo-500 disabled:opacity-60"
                />
                <button
                  type="button"
                  onClick={handlePickDirectory}
                  disabled={!!busy}
                  className="h-10 px-4 rounded-lg border border-slate-300 dark:border-slate-700 text-[13px] font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-60"
                >
                  选择文件夹
                </button>
              </div>
              {directoryFileCount > 0 && (
                <div className="mt-2 flex items-center gap-2 text-[11.5px] font-mono text-slate-500 dark:text-slate-400">
                  <span>已识别 {directoryFileCount} 条素材</span>
                  {directoryEstimatedSec > 0 && (
                    <span>· {directoryDurationMeasured ? "总时长" : "约"} {formatTotalDuration(directoryEstimatedSec)}</span>
                  )}
                </div>
              )}
            </label>

            <label className="block mt-5">
              <div className="flex items-center justify-between mb-2">
                <span className="text-[11.5px] font-mono tracking-wider text-slate-500 dark:text-slate-400">剪辑想法</span>
                <span className="text-[11px] text-slate-400 dark:text-slate-500">可选，留空由 AI 自动提炼主题</span>
              </div>
              <textarea
                value={goal}
                onChange={(event) => setGoal(event.target.value)}
                disabled={!!busy}
                rows={2}
                placeholder="例如：按时间顺序剪一条 2 分钟的轻松旅行 Vlog，保留人物互动和风景转场"
                className="w-full resize-none rounded-lg border border-slate-300 dark:border-slate-700 bg-transparent px-3 py-2.5 text-[13.5px] leading-relaxed text-slate-900 dark:text-slate-100 placeholder:text-slate-400 outline-none focus:border-indigo-500 disabled:opacity-60"
              />
            </label>

            <div className="mt-4 grid grid-cols-1 sm:grid-cols-2 gap-3">
              <DynamicDurationSliderCard
                totalRawDurationSec={directoryEstimatedSec}
                clipCount={directoryFileCount}
                stylePreset={stylePreset !== "freeform" ? stylePreset : undefined}
                durationMode={durationMode}
                manualDurationSec={manualDurationSec}
                disabled={!!busy}
                onChange={({ durationMode: nextMode, targetDurationSec: nextSec }) => {
                  setDurationMode(nextMode);
                  setManualDurationSec(nextMode === "manual" ? nextSec : undefined);
                }}
              />
              <RoughCutBgmSelector
                value={musicSelection}
                disabled={!!busy}
                onChange={setMusicSelection}
              />
            </div>

            <div className="mt-2 grid grid-cols-1 sm:grid-cols-3 gap-3 items-start">
              <RoughCutPackagingSelector
                value={packagingDensity}
                disabled={!!busy}
                onChange={setPackagingDensity}
              />
              <div>
                <span className="block mb-1.5 text-[11px] font-mono tracking-wider text-slate-500 dark:text-slate-400">风格预设</span>
                <Select value={stylePreset} onValueChange={(v) => setStylePreset(v as typeof stylePreset)} disabled={!!busy}>
                  <SelectTrigger className="w-full h-9 rounded-lg border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-[13px] shadow-none">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="freeform">自由发挥</SelectItem>
                    <SelectItem value="vlog">叙事 Vlog</SelectItem>
                    <SelectItem value="talking_head">干货口播</SelectItem>
                    <SelectItem value="highlight_reel">快节奏集锦</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div>
                <span className="block mb-1.5 text-[11px] font-mono tracking-wider text-slate-500 dark:text-slate-400">成片画幅</span>
                <Select value={canvasMode} onValueChange={(v) => setCanvasMode(v as typeof canvasMode)} disabled={!!busy}>
                  <SelectTrigger className="w-full h-9 rounded-lg border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-[13px] shadow-none">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="auto">自动匹配素材</SelectItem>
                    <SelectItem value="landscape">横屏 16:9</SelectItem>
                    <SelectItem value="portrait">竖屏 9:16</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </div>

            <div className="mt-4 rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-900/40 overflow-hidden">
              <button
                type="button"
                onClick={() => setAdvancedOpen((v) => !v)}
                className="w-full flex items-center justify-between px-3.5 py-2.5 text-left hover:bg-slate-100/70 dark:hover:bg-slate-800/40 transition-colors"
              >
                <span className="inline-flex items-center gap-1.5 text-[11.5px] font-mono text-slate-600 dark:text-slate-300">
                  {advancedOpen ? <ChevronDown className="w-3.5 h-3.5" strokeWidth={1.5} /> : <ChevronRight className="w-3.5 h-3.5" strokeWidth={1.5} />}
                  高级选项
                </span>
                <span className="text-[11px] font-mono text-slate-400">
                  {variantCount > 1 || enableCriticLoop || burnSubtitles
                    ? [
                        variantCount > 1 ? `${variantCount} 方案` : null,
                        enableCriticLoop ? "自动审片" : null,
                        burnSubtitles ? "烧录字幕" : null,
                      ].filter(Boolean).join(" · ")
                    : "单方案极速直出"}
                </span>
              </button>
              {advancedOpen && (
                <div className="border-t border-slate-200 dark:border-slate-800 px-3.5 py-3 grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div className="flex items-center justify-between gap-2 rounded-md border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 px-3 py-2">
                    <span className="text-[12px] text-slate-700 dark:text-slate-300">生成方案数</span>
                    <Select value={String(variantCount)} onValueChange={(v) => setVariantCount(Number(v) as 1 | 2 | 3)} disabled={!!busy}>
                      <SelectTrigger size="sm" className="h-7 w-[88px] rounded border-slate-200 dark:border-slate-700 text-[12px] shadow-none">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="1">1 个</SelectItem>
                        <SelectItem value="2">2 个</SelectItem>
                        <SelectItem value="3">3 个</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                  <label className="flex items-center justify-between gap-2 rounded-md border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 px-3 py-2 cursor-pointer">
                    <span className="text-[12px] text-slate-700 dark:text-slate-300">审片自动修订</span>
                    <Switch size="sm" checked={enableCriticLoop} onCheckedChange={setEnableCriticLoop} disabled={!!busy} />
                  </label>
                  <label className="flex items-center justify-between gap-2 rounded-md border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 px-3 py-2 cursor-pointer">
                    <span className="text-[12px] text-slate-700 dark:text-slate-300">预览烧录字幕</span>
                    <Switch size="sm" checked={burnSubtitles} onCheckedChange={setBurnSubtitles} disabled={!!busy} />
                  </label>
                </div>
              )}
            </div>

            <div className="mt-4 rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/60 px-4 py-3 flex flex-wrap items-center justify-between gap-3">
              <span className="text-[12.5px] font-medium text-slate-700 dark:text-slate-300">执行档位</span>
              <StudioTierBar
                tier={selectedTier}
                onTierChange={setSelectedTier}
                totalDurationSec={directoryEstimatedSec}
                disabled={!!busy}
              />
            </div>

            <button
              onClick={handleStartAutomaticCut}
              disabled={!!busy}
              className="mt-4 w-full h-10 rounded-lg bg-[#4f46e5] hover:bg-[#3730a3] text-white text-[14px] font-medium inline-flex items-center justify-center gap-2 disabled:opacity-60"
            >
              <Folder className="w-4 h-4" strokeWidth={1.5} />
              {busy || "开始自动粗剪"}
            </button>

            {autoProgress && (
              <div className="mt-4 rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900 px-4 py-3">
                <div className="flex items-center justify-between gap-4">
                  <span className="text-[12.5px] text-slate-700 dark:text-slate-300 truncate">{autoProgress.message}</span>
                  <span className="font-mono text-[11.5px] text-slate-500 dark:text-slate-400 shrink-0">
                    {autoProgress.total > 0
                      ? `${autoProgress.current}/${autoProgress.total}`
                        + (autoProgress.itemProgress == null
                          ? ""
                          : ` · ${Math.round(autoProgress.itemProgress)}%`)
                      : autoProgress.stage}
                  </span>
                </div>
                <div className="mt-2 h-1 rounded-full bg-slate-200 dark:bg-slate-700 overflow-hidden">
                  <div
                    className="h-full bg-indigo-600 transition-[width]"
                    style={{
                      width: `${autoProgress.total > 0
                        ? Math.max(
                            4,
                            (
                              autoProgress.current
                              - (autoProgress.itemProgress == null ? 0 : 1)
                              + (autoProgress.itemProgress || 0) / 100
                            )
                              / autoProgress.total
                              * 100,
                          )
                        : 4}%`,
                    }}
                  />
                </div>
              </div>
            )}
          </section>}

          {!studioEntry && <section className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/40 p-5 flex items-center gap-4">
            <UploadIcon className="w-4 h-4 text-slate-500 dark:text-slate-400 shrink-0" strokeWidth={1.5} />
            <div className="min-w-0">
              <h2 className="text-[14px] font-medium text-slate-900 dark:text-slate-100">只导入一条素材</h2>
              <p className="mt-1 text-[12.5px] text-slate-500 dark:text-slate-400">MP4 · MOV · MKV · WEBM · AVI · M4V</p>
            </div>
            <div className="flex-1" />
            <button
              onClick={handlePickFile}
              disabled={!!busy}
              className="h-8 px-3 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-[13px] text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-60 shrink-0"
            >
              选择文件
            </button>
          </section>}
          {error && (
            <div className="rounded-md border border-rose-200 dark:border-rose-900/50 bg-rose-50 dark:bg-rose-950/30 px-3 py-2.5 text-[13px] text-rose-700 dark:text-rose-300">
              {error}
            </div>
          )}
        </div>
      </main>
    </div>
  );
}

// ─────────────────────────────────────────────────────────────
// shot-list 双栏

const SHOT_KIND_LABEL: Record<string, string> = {
  wide: "WIDE",
  medium: "MEDIUM",
  close: "CLOSE",
  "extreme-close": "ECU",
  establishing: "ESTABLISH",
};

function ShotListScreen() {
  const projects = useVideos().data ?? [];
  const shotsByAsset = useShotsByVideo();
  const setLocation = useNavigationStore((state) => state.setLocation);
  const identityEvidence = useIdentityEvidence();
  const id = activeAssetId();
  const asset = projects.find((p) => p.id === id && p.videoRole === "asset");
  const shots = (id && shotsByAsset[id]) || asset?.shots || [];
  const [selectedIdx, setSelectedIdx] = useState(0);
  const [analyzing, setAnalyzing] = useState(false);
  const [analysisError, setAnalysisError] = useState("");

  const backToList: AppLocation = { module: "library", screen: "list" };

  if (!asset) {
    return (
      <div className="flex-1 flex flex-col items-center justify-center bg-slate-50 dark:bg-[#0A0A0B] gap-4">
        <p className="text-[13px] text-slate-500">未找到素材</p>
        <button
          onClick={() => setLocation(backToList)}
          className="h-9 px-4 rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-[13px] text-slate-700 dark:text-slate-300"
        >
          返回素材库
        </button>
      </div>
    );
  }

  const analyzeAsset = async () => {
    if (!window.videoAnalyzer?.analyzeVideo) return;
    setAnalyzing(true);
    setAnalysisError("");
    try {
      await ensureVideoUnderstood(window.videoAnalyzer, asset.id, {
        level: "semantic",
      });
      await refreshLibraryAnalysisData();
      setSelectedIdx(0);
    } catch (e) {
      setAnalysisError(e instanceof Error ? e.message : String(e));
    } finally {
      setAnalyzing(false);
    }
  };

  const sel = shots[selectedIdx];
  const videoAppearances = (identityEvidence.data?.appearances || [])
    .filter((appearance) => appearance.videoId === asset.id);
  const peopleById = new Map(
    (identityEvidence.data?.people || []).map((person) => [person.id, person]),
  );
  const peopleForShot = (shot: Shot | undefined): Person[] => {
    if (!shot) return [];
    const personIds = new Set(
      appearancesInShot(shot, videoAppearances)
        .map((appearance) => appearance.personId)
        .filter((personId): personId is string => Boolean(personId)),
    );
    return [...personIds].map((personId) =>
      peopleById.get(personId) || {
        id: personId,
        status: "auto",
      }
    );
  };
  const selectedPeople = peopleForShot(sel);
  const displayTitle = assetContentTitle(asset, shots);

  return (
    <div className="flex-1 flex flex-col bg-slate-50 dark:bg-[#0A0A0B] overflow-hidden">
      <header className="border-b border-slate-200 dark:border-slate-800 bg-white/70 dark:bg-slate-900/40 px-6 py-3 shrink-0 flex items-center gap-3">
        <button
          onClick={() => setLocation(backToList)}
          className="inline-flex items-center gap-1.5 h-8 px-2 rounded-md text-[13px] text-slate-600 dark:text-slate-300 hover:bg-slate-200/60 dark:hover:bg-slate-800/60"
        >
          <ArrowLeft className="w-3.5 h-3.5" strokeWidth={1.5} />
          素材库
        </button>
        <div className="w-px h-4 bg-slate-200 dark:bg-slate-800" />
        <div className="min-w-0">
          <h1 className="text-[14px] font-semibold tracking-tight text-slate-900 dark:text-slate-100 truncate max-w-xl">
            {displayTitle}
          </h1>
          {displayTitle !== asset.title && (
            <div className="text-[9.5px] font-mono text-slate-400 dark:text-slate-500 truncate max-w-xl">
              {asset.title}
            </div>
          )}
        </div>
        <span className="text-[11px] font-mono text-slate-500 dark:text-slate-400">
          {formatDuration(asset.durationSec)} · {shots.length} 镜头 · {personIdsInVideo(asset.id, videoAppearances).length} 人
        </span>
        <div className="flex-1" />
        <button className="inline-flex items-center gap-1.5 h-8 px-3 rounded-md text-[12.5px] text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800">
          <Sparkles className="w-3 h-3" strokeWidth={1.5} />
          用这条做剪辑
        </button>
      </header>

      <div className="flex-1 grid grid-cols-[1fr_440px] min-h-0">
        {/* 左:视频预览 + 镜头边界 timeline */}
        <div className="min-w-0 overflow-y-auto border-r border-slate-200 p-5 dark:border-slate-800">
          <div className="flex w-full items-start justify-center">
            <div className="relative flex aspect-video w-full items-center justify-center overflow-hidden rounded-xl border border-slate-200/50 bg-black dark:border-slate-800/50">
              {videoPlaybackUrl(asset) ? (
                <PlayableVideoPlayer
                  key={asset.id}
                  videoId={asset.id}
                  sourceUrl={videoPlaybackUrl(asset)}
                  playUrl={asset.playUrl}
                  preload="metadata"
                  poster={asset.thumbnailUrl || shots[0]?.thumbnailUrl}
                  title={displayTitle}
                  controllerClassName="h-full w-full"
                />
              ) : (
                <div className="text-center text-slate-300">
                  <div className="mb-2 text-[10.5px] font-mono tracking-wider uppercase text-slate-400">
                    SHOT #{String(selectedIdx + 1).padStart(2, "0")} / {shots.length}
                  </div>
                  <div className="text-[18px] font-medium">{sel?.description || "无镜头数据"}</div>
                </div>
              )}
            </div>
          </div>
          <div className="mt-3.5">
            <div className="text-[10.5px] font-mono tracking-wider uppercase text-slate-500 dark:text-slate-400 mb-1.5">
              镜头边界 · {shots.length} 段
            </div>
            <div className="flex gap-0.5 h-3">
              {shots.length === 0 ? (
                <div className="flex-1 bg-slate-200 dark:bg-slate-800 rounded" />
              ) : shots.map((_, i) => (
                <button
                  key={i}
                  onClick={() => setSelectedIdx(i)}
                  className={`flex-1 rounded-sm cursor-pointer ${
                    selectedIdx === i ? "bg-indigo-600 dark:bg-indigo-500" : "bg-slate-300 dark:bg-slate-700 hover:bg-slate-400 dark:hover:bg-slate-600"
                  }`}
                />
              ))}
            </div>
          </div>
        </div>

        {/* 右:镜头索引 */}
        <aside className="overflow-y-auto bg-white dark:bg-slate-900/40 p-4">
          <div className="text-[10.5px] font-mono tracking-[0.14em] uppercase text-slate-500 dark:text-slate-400 mb-2.5 px-1">
            镜头索引
          </div>
          {shots.length === 0 ? (
            <div className="rounded-md border border-dashed border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-900/40 p-5 text-center">
              <p className="text-[12.5px] text-slate-600 dark:text-slate-400 leading-relaxed">
                这条素材还未完成内容分析。
              </p>
              <button
                onClick={analyzeAsset}
                disabled={analyzing || !window.videoAnalyzer?.analyzeVideo}
                className="mt-3 inline-flex items-center gap-1.5 h-8 px-3 rounded-md bg-indigo-600 hover:bg-indigo-700 text-white text-[12.5px] disabled:opacity-50"
              >
                <Sparkles className="w-3 h-3" strokeWidth={1.5} />
                {analyzing ? "理解中..." : "理解素材"}
              </button>
              {analysisError && (
                <p className="mt-3 text-[11.5px] text-red-600 dark:text-red-400">
                  {analysisError}
                </p>
              )}
            </div>
          ) : (
            <>
              {sel && (
                <section className="mb-4 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 p-3">
                  <div className="flex items-center gap-2">
                    <span className="text-[10.5px] font-mono text-slate-500 dark:text-slate-400">
                      镜头 #{String(sel.shotIndex).padStart(2, "0")} · {formatTimeRange(sel.startSec, sel.endSec)}
                    </span>
                    {selectedPeople.length > 0 && (
                      <span className="ml-auto inline-flex items-center gap-1 text-[10.5px] text-slate-500 dark:text-slate-400">
                        <UserRound className="w-3 h-3" strokeWidth={1.5} />
                        {selectedPeople.length} 人
                      </span>
                    )}
                  </div>
                  <p className="mt-2 text-[12.5px] leading-relaxed text-slate-800 dark:text-slate-200">
                    {sel.description}
                  </p>
                  {sel.subtitleText && (
                    <div className="mt-3">
                      <div className="text-[10px] font-mono tracking-wider text-slate-400">字幕</div>
                      <p className="mt-1 text-[11.5px] leading-relaxed text-slate-600 dark:text-slate-400">
                        {sel.subtitleText}
                      </p>
                    </div>
                  )}
                  {sel.audioSummary && (
                    <div className="mt-3">
                      <div className="text-[10px] font-mono tracking-wider text-slate-400">声音</div>
                      <p className="mt-1 text-[11.5px] leading-relaxed text-slate-600 dark:text-slate-400">
                        {sel.audioSummary}
                      </p>
                    </div>
                  )}
                  {selectedPeople.length > 0 && (
                    <div className="flex flex-wrap gap-1.5 mt-3">
                      {selectedPeople.map((person) => (
                        <span
                          key={person.id}
                          className="inline-flex items-center gap-1 px-2 py-1 rounded-full bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-[10.5px] text-slate-600 dark:text-slate-300"
                        >
                          <UserRound className="w-3 h-3" strokeWidth={1.5} />
                          {person.displayName || `人物 ${person.id.slice(-4)}`}
                        </span>
                      ))}
                    </div>
                  )}
                </section>
              )}
              <ul className="space-y-1.5">
                {shots.map((s, i) => {
                  const active = selectedIdx === i;
                  const shotPeople = peopleForShot(s);
                  return (
                    <li key={s.id}>
                      <button
                        onClick={() => setSelectedIdx(i)}
                        className={`w-full text-left rounded-lg p-2.5 border ${
                          active
                            ? "bg-white dark:bg-slate-900 border-indigo-500 ring-2 ring-indigo-100 dark:ring-indigo-900/30"
                            : "border-transparent hover:bg-slate-100 dark:hover:bg-slate-800/40"
                        }`}
                      >
                        <div className="flex gap-2.5">
                          <div className="w-[66px] h-[38px] rounded bg-slate-300 dark:bg-slate-700 shrink-0 grid place-items-center text-slate-500 text-[10px]">
                            {s.thumbnailUrl ? (
                              <img src={s.thumbnailUrl} alt={`s${s.shotIndex}`} className="w-full h-full object-cover rounded" />
                            ) : (
                              <Play className="w-3 h-3" strokeWidth={1.5} />
                            )}
                          </div>
                          <div className="flex-1 min-w-0">
                            <div className="flex items-center gap-1.5">
                              <span className="text-[10.5px] font-mono text-slate-500 dark:text-slate-400">
                                #{String(s.shotIndex).padStart(2, "0")}
                              </span>
                              {s.shotType && (
                                <span className="text-[10px] font-mono tracking-wider uppercase px-1 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-400">
                                  {SHOT_KIND_LABEL[s.shotType] || s.shotType.toUpperCase()}
                                </span>
                              )}
                              {shotPeople.length > 0 && (
                                <span className="inline-flex items-center gap-0.5 text-[10px] text-slate-500 dark:text-slate-400">
                                  <UserRound className="w-2.5 h-2.5" strokeWidth={1.5} />
                                  {shotPeople.length}
                                </span>
                              )}
                              <span className="text-[10.5px] font-mono text-slate-500 dark:text-slate-400 ml-auto">
                                {formatTimeRange(s.startSec, s.endSec)}
                              </span>
                              {s.isFavorite && <Star className="w-3 h-3 text-amber-500" strokeWidth={1.5} fill="currentColor" />}
                            </div>
                            <p className="mt-1 text-[12.5px] leading-relaxed text-slate-700 dark:text-slate-300 line-clamp-2">{s.description}</p>
                            {s.usageTags.length > 0 && (
                              <div className="mt-1 text-[10.5px] font-mono tracking-wider text-indigo-600 dark:text-indigo-400">
                                用途 · {s.usageTags.join(" / ")}
                              </div>
                            )}
                          </div>
                        </div>
                      </button>
                    </li>
                  );
                })}
              </ul>
            </>
          )}
        </aside>
      </div>
    </div>
  );
}

// ─────────────────────────────────────────────────────────────
// utils

function pad2(n: number) { return n < 10 ? `0${n}` : `${n}`; }

function formatDuration(sec: number): string {
  const s = Math.max(0, Math.round(sec));
  const m = Math.floor(s / 60);
  const r = s % 60;
  return `${m}:${pad2(r)}`;
}

function formatTimeRange(start: number, end: number): string {
  return `${formatDuration(start)}–${formatDuration(end)}`;
}

function formatTotalDuration(totalSec: number): string {
  const s = Math.max(0, Math.round(totalSec));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  if (h > 0) return `${h}:${pad2(m)}:${pad2(r)}`;
  return `${m}:${pad2(r)}`;
}

function formatDate(iso: string): string {
  const dt = new Date(iso);
  const now = Date.now();
  const diffH = (now - dt.getTime()) / 3600_000;
  if (diffH < 24) return "今天";
  if (diffH < 48) return "昨天";
  return dt.toLocaleDateString("zh-CN", { month: "numeric", day: "numeric" });
}
