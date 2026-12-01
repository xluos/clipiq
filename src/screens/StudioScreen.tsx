// 剪辑助手模块 — v2 Phase 3
// list: 剪辑会话卡片列表 (目标 / 应用方法论 / 引用素材 / 状态 badge)
// editor: 三栏布局 (输入设置 / 推荐输出 / 引用面板)

import { type FunctionComponent, type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import type {
  EditPackageExportResult,
  EditPlanPreview,
  EditReplacementCandidate,
  JianyingDraftExportResult,
} from "../electron-api";
import { useTaskQueueStore } from "../stores/tasks";
import { queryClient } from "../queries/client";
import { IDENTITY_QUERY_KEY } from "../queries/identity";
import { Switch } from "@/components/ui/switch";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { PlayableVideoPlayer } from "../components/PlayableVideoPlayer";
import { LibraryUploadScreen } from "./LibraryScreen";
import { useSidecarReadiness } from "../hooks/useSidecarReadiness";
import {
  deriveStudioWorkflow,
  type StudioWorkflowIssue,
  type StudioWorkflowStage,
} from "../features/studio/studio-workflow";
import { deriveStudioCapabilities } from "../features/studio/studio-capabilities";
import {
  AutoRoughCutRunPanel,
  CaptionEditor,
  collectMissingShots,
  describeClipCraftBadges,
  editPlanToStudioSteps,
  formatTimeShort,
  KVRow,
  MaterialAuditPanel,
  OverlayTemplateEditor,
  ScriptReviewPanel,
  VoiceoverEditor,
} from "../features/studio/StudioEditorPanels";
import {
  DynamicDurationSliderCard,
  RoughCutBgmSelector,
  RoughCutPackagingSelector,
} from "../features/studio/RoughCutControls";
import {
  derivePacingProfile,
  recommendTargetDuration,
} from "../lib/duration-recommender";
import {
  activeStudioSessionId,
  setActiveStudioSessionId,
} from "../product/active-studio-session";
import { createStudioSessionFromAssets } from "../features/studio/create-session";
import { useNavigationStore } from "../stores/navigation";
import { useConfigStore } from "../stores/config";
import { invalidateTierRuntimeSnapshot } from "../features/settings/useTierRuntime";
import { StudioTierBar } from "../features/studio/StudioTierBar";
import { SessionCard, STUDIO_OUTPUT_KIND_META } from "../features/studio/SessionCard";
import { StudioExportMenu } from "../features/studio/StudioExportMenu";
import { AssetPoolSelector } from "../features/studio/AssetPoolSelector";
import { ReplacementPickerDialog } from "../features/studio/ReplacementPickerDialog";
import { useAccounts } from "../queries/accounts";
import { useSessions, useUpsertSession } from "../queries/sessions";
import { useVideos } from "../queries/videos";
import type {
  AppLocation,
  AutoRoughCutRunSummary,
  EditFeedbackAction,
  EditPlan,
  EditScriptReviewReport,
  EmotionTone,
  ExecutionTier,
  MaterialAudit,
  OverlayItem,
  OverlayTemplateDefinition,
  PackagingDensity,
  RoughCutMusicSelection,
  StudioSession,
  StudioStep,
  Video,
} from "../types";
import {
  Wand2,
  Scissors,
  ArrowLeft,
  Plus,
  RefreshCw,
  Download,
  Search,
  AlertTriangle,
  FileText,
  Check,
  Play,
  Square,
  ArrowDown,
  ArrowUp,
  Captions,
  Trash2,
  Music2,
  Mic2,
  Palette,
  Sparkles,
  ClipboardCheck,
  FileDown,
  PackageOpen,
  Undo2,
  PanelRight,
  X,
  FolderOpen,
  ChevronDown,
  ChevronRight,
} from "lucide-react";

export function StudioScreen() {
  const currentLocation = useNavigationStore((state) => state.currentLocation);
  if (currentLocation.module !== "studio") return null;
  if (currentLocation.screen === "automatic") return <LibraryUploadScreen studioEntry />;
  if (currentLocation.screen === "editor") return <StudioEditorScreen />;
  return <StudioListScreen />;
}

// ─────────────────────────────────────────────────────────────
// 会话列表

const EMOTION_TONE_LABELS: Record<EmotionTone, string> = {
  neutral: "中性",
  calm: "平静",
  warm: "温暖",
  upbeat: "轻快",
  tense: "紧张",
  reflective: "回味",
};

function variantPlansForActivePlan(
  plans: EditPlan[],
  activePlan: EditPlan | null,
): EditPlan[] {
  const groupId = activePlan?.provenance.variant?.groupId;
  if (!groupId) return [];
  const latestByKey = new Map<string, EditPlan>();
  for (const plan of plans) {
    const variant = plan.provenance.variant;
    if (variant?.groupId !== groupId || latestByKey.has(variant.key)) continue;
    latestByKey.set(variant.key, plan);
  }
  if (activePlan?.provenance.variant) {
    latestByKey.set(activePlan.provenance.variant.key, activePlan);
  }
  return [...latestByKey.values()].sort((left, right) =>
    (left.provenance.variant?.index || 0)
    - (right.provenance.variant?.index || 0));
}

function editPlanComparisonFacts(plan: EditPlan): {
  clipCount: number;
  videoCount: number;
  emotionLabels: string;
} {
  const video = plan.tracks.find((track) => track.kind === "video" && track.role !== "broll");
  const clips = video?.kind === "video" ? video.items : [];
  return {
    clipCount: clips.length,
    videoCount: new Set(clips.map((clip) => clip.videoId)).size,
    emotionLabels: [...new Set(
      (plan.emotionSegments || []).map((segment) =>
        EMOTION_TONE_LABELS[segment.tone]),
    )].join(" / "),
  };
}

function replaceVariantBranch(
  plans: EditPlan[],
  nextPlan: EditPlan,
): EditPlan[] {
  const variant = nextPlan.provenance.variant;
  if (!variant) return [];
  const next = plans.filter((plan) =>
    plan.provenance.variant?.groupId === variant.groupId
    && plan.provenance.variant.key !== variant.key);
  next.push(nextPlan);
  return next.sort((left, right) =>
    (left.provenance.variant?.index || 0)
    - (right.provenance.variant?.index || 0));
}

function StudioListScreen() {
  const sessions = useSessions().data ?? [];
  const videos = useVideos().data ?? [];
  const setLocation = useNavigationStore((state) => state.setLocation);
  const upsertSessionMutation = useUpsertSession();
  const upsertSession = (session: StudioSession) => upsertSessionMutation.mutate(session);
  const editorLoc: AppLocation = { module: "studio", screen: "editor" };
  const automaticLoc: AppLocation = { module: "studio", screen: "automatic" };
  const videoById = useMemo(
    () => new Map(videos.map((video) => [video.id, video])),
    [videos],
  );

  const newSession = () => {
    const blank = createStudioSessionFromAssets([]);
    upsertSession(blank);
    setActiveStudioSessionId(blank.id);
    setLocation(editorLoc);
  };

  const openSession = (s: StudioSession) => {
    setActiveStudioSessionId(s.id);
    setLocation(editorLoc);
  };

  return (
    <div className="flex-1 flex flex-col bg-slate-50 dark:bg-[#0A0A0B] overflow-hidden">
      <header className="border-b border-slate-200 dark:border-slate-800 bg-white/70 dark:bg-slate-900/40 px-8 py-5 shrink-0">
        <div className="max-w-5xl mx-auto">
          <div className="text-[10.5px] font-mono tracking-[0.14em] uppercase text-slate-500 dark:text-slate-400">
            剪辑 · STUDIO
          </div>
          <div className="flex items-baseline gap-3 mt-1.5">
            <h1 className="text-[22px] font-semibold tracking-tight text-slate-900 dark:text-slate-100">剪辑会话</h1>
            <span className="text-[11.5px] font-mono text-slate-500 dark:text-slate-400">{sessions.length} 条</span>
            <div className="flex-1" />
            <button
              onClick={() => setLocation(automaticLoc)}
              className="inline-flex items-center gap-1.5 h-9 px-3 rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 text-[13px] font-medium hover:bg-slate-50 dark:hover:bg-slate-800"
            >
              <FolderOpen className="w-3.5 h-3.5" strokeWidth={1.5} />
              从目录新建
            </button>
            <button
              onClick={newSession}
              className="inline-flex items-center gap-1.5 h-9 px-3 rounded-md bg-indigo-600 hover:bg-indigo-700 text-white text-[13px] font-medium"
            >
              <Plus className="w-3.5 h-3.5" strokeWidth={2} />
              新建会话
            </button>
          </div>
        </div>
      </header>

      <main className="flex-1 overflow-y-auto">
        <div className="max-w-5xl mx-auto px-8 py-8">
          {sessions.length === 0 ? (
            <EmptySessions onCreate={newSession} onAutomatic={() => setLocation(automaticLoc)} />
          ) : (
            <div className="space-y-3">
              {sessions.map((s) => (
                <SessionCard key={s.id} session={s} videoById={videoById} onClick={() => openSession(s)} />
              ))}
            </div>
          )}
        </div>
      </main>
    </div>
  );
}
function EmptySessions({ onCreate, onAutomatic }: { onCreate: () => void; onAutomatic: () => void }) {
  return (
    <div className="border border-dashed border-slate-300 dark:border-slate-700 rounded-xl bg-white/50 dark:bg-slate-900/30 px-8 py-16 text-center">
      <div className="w-12 h-12 mx-auto rounded-xl bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 flex items-center justify-center mb-4">
        <Wand2 className="w-5 h-5 text-slate-500 dark:text-slate-400" strokeWidth={1.5} />
      </div>
      <h2 className="text-[16px] font-semibold tracking-tight text-slate-900 dark:text-slate-100">还没有剪辑会话</h2>
      <p className="mt-2 text-[13.5px] text-slate-600 dark:text-slate-400 max-w-md mx-auto leading-relaxed">
        输入剪辑目标，生成可复审的镜头脚本。
      </p>
      <div className="mt-6 flex items-center justify-center gap-2">
        <button
          onClick={onAutomatic}
          className="inline-flex items-center gap-1.5 h-9 px-4 rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 text-[13px] font-medium"
        >
          <FolderOpen className="w-3.5 h-3.5" strokeWidth={1.5} />
          从目录新建
        </button>
        <button
          onClick={onCreate}
          className="inline-flex items-center gap-1.5 h-9 px-4 rounded-md bg-indigo-600 hover:bg-indigo-700 text-white text-[13px] font-medium"
        >
          <Plus className="w-3.5 h-3.5" strokeWidth={2} />
          新建空白会话
        </button>
      </div>
    </div>
  );
}

// ─────────────────────────────────────────────────────────────
// 编辑器 — 三栏

const PLATFORM_OPTIONS = ["B 站知识区", "B 站测评区", "抖音科技", "小红书种草", "YouTube"];
const STYLE_PRESET_OPTIONS = [
  { value: "freeform", label: "自由发挥" },
  { value: "vlog", label: "叙事 Vlog" },
  { value: "talking_head", label: "干货口播" },
  { value: "highlight_reel", label: "快节奏集锦" },
];
const CANVAS_OPTIONS = ["横屏 16:9", "竖屏 9:16"];

function canvasForMode(mode: string): EditPlan["canvas"] {
  return mode === "竖屏 9:16"
    ? { width: 1080, height: 1920, fps: 30 }
    : { width: 1920, height: 1080, fps: 30 };
}

function HeaderIconButton({
  label,
  onClick,
  disabled,
  children,
}: {
  label: string;
  onClick: () => void;
  disabled?: boolean;
  children: ReactNode;
}) {
  return (
    <div className="group relative shrink-0">
      <button
        type="button"
        aria-label={label}
        onClick={onClick}
        disabled={disabled}
        className="flex size-7 items-center justify-center rounded-md text-slate-500 hover:bg-slate-100 hover:text-slate-800 disabled:opacity-50 dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-slate-100"
      >
        {children}
      </button>
      <span
        role="tooltip"
        className="pointer-events-none absolute left-1/2 top-full z-30 mt-2 -translate-x-1/2 whitespace-nowrap rounded-md border border-slate-200 bg-white px-2 py-1 text-[12px] text-slate-700 opacity-0 shadow-sm transition-opacity group-hover:opacity-100 group-focus-within:opacity-100 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
      >
        {label}
      </span>
    </div>
  );
}

function StudioWorkflowBar({
  stages,
  nextAction,
  tier,
  onTierChange,
  totalDurationSec,
  cachedDurationSec,
  operation,
  tierDisabled,
  hasSteps,
  onStage,
  onNext,
}: {
  stages: StudioWorkflowStage[];
  nextAction: string;
  tier: ExecutionTier;
  onTierChange: (tier: ExecutionTier) => void;
  totalDurationSec: number;
  cachedDurationSec: number;
  operation: "roughcut" | "replan";
  tierDisabled?: boolean;
  hasSteps?: boolean;
  onStage: (stage: StudioWorkflowStage) => void;
  onNext: () => void;
}) {
  const nextLabel: Record<string, string> = {
    complete_brief: "填写剪辑目标",
    select_assets: "选择素材",
    fix_model: "配置模型",
    generate_plan: "重新生成",
    render_preview: "生成预览",
    export: "导出成片",
    done: "已完成",
  };
  const showInlineGenerateInEmpty = !hasSteps && nextAction === "generate_plan";
  return (
    <div className="shrink-0 border-b border-slate-200 bg-white px-6 py-2.5 dark:border-slate-800 dark:bg-slate-900/50">
      <div className="flex flex-wrap items-center gap-3">
        <div className="grid min-w-[280px] flex-1 grid-cols-4 gap-1.5">
          {stages.map((stage) => (
            <button
              key={stage.id}
              type="button"
              onClick={() => onStage(stage)}
              className={`flex min-w-0 items-center gap-2 rounded-md border px-2.5 py-1.5 text-left ${
                stage.status === "complete"
                  ? "border-slate-200 bg-slate-50 text-slate-700 dark:border-slate-700 dark:bg-slate-800/60 dark:text-slate-200"
                  : stage.status === "current"
                    ? "border-indigo-200 bg-indigo-50 text-indigo-700 dark:border-indigo-800 dark:bg-indigo-950/40 dark:text-indigo-300"
                    : stage.status === "blocked"
                      ? "border-amber-200 bg-amber-50 text-amber-700 dark:border-amber-900/60 dark:bg-amber-950/30 dark:text-amber-300"
                      : "border-transparent bg-slate-50/60 text-slate-400 dark:bg-slate-900 dark:text-slate-500"
              }`}
            >
              <span className="grid size-5 shrink-0 place-items-center rounded-full border border-current font-mono text-[10px]">
                {stage.status === "complete" ? <Check className="size-3" strokeWidth={2} /> : stage.index}
              </span>
              <span className="truncate text-[11.5px] font-medium">{stage.label}</span>
            </button>
          ))}
        </div>
        {!showInlineGenerateInEmpty && (
          <div className="flex items-center gap-2 shrink-0">
            <StudioTierBar
              compact
              tier={tier}
              onTierChange={onTierChange}
              totalDurationSec={totalDurationSec}
              cachedDurationSec={cachedDurationSec}
              operation={operation}
              disabled={tierDisabled}
            />
            <button
              type="button"
              onClick={onNext}
              disabled={nextAction === "done"}
              className="h-8 shrink-0 rounded-md bg-[#4f46e5] px-3 text-[12px] font-medium text-white hover:bg-[#3730a3] disabled:bg-slate-200 disabled:text-slate-500 dark:disabled:bg-slate-800"
            >
              {nextLabel[nextAction] || "下一步"}
            </button>
          </div>
        )}
      </div>
    </div>
  );
}

function StudioPreflightPanel({
  issues,
  setupMessage,
  onResolve,
}: {
  issues: StudioWorkflowIssue[];
  setupMessage: string | null;
  onResolve: (issue: StudioWorkflowIssue) => void;
}) {
  if (issues.length === 0 && !setupMessage) return null;
  return (
    <section className="mb-4 rounded-lg border border-slate-200 bg-white p-3 dark:border-slate-800 dark:bg-slate-900/60">
      <div className="flex items-center gap-2 text-[11px] font-mono tracking-wider text-slate-500">
        <ClipboardCheck className="size-3.5" strokeWidth={1.5} />
        生成前检查
      </div>
      {issues.length > 0 && (
        <div className="mt-2 space-y-1.5">
          {issues.map((issue) => (
            <button
              key={issue.id}
              type="button"
              onClick={() => onResolve(issue)}
              className="flex w-full items-center gap-2 rounded-md bg-amber-50 px-2.5 py-2 text-left text-[12px] text-amber-800 hover:bg-amber-100 dark:bg-amber-950/30 dark:text-amber-200 dark:hover:bg-amber-950/50"
            >
              <AlertTriangle className="size-3.5 shrink-0" strokeWidth={1.5} />
              <span className="min-w-0 flex-1">{issue.message}</span>
              <span className="shrink-0 text-[11px]">处理</span>
            </button>
          ))}
        </div>
      )}
      {setupMessage && (
        <div className="mt-2 rounded-md bg-slate-50 px-2.5 py-2 text-[11.5px] text-slate-600 dark:bg-slate-800/60 dark:text-slate-300">
          {setupMessage}
        </div>
      )}
    </section>
  );
}

function modeForCanvas(canvas?: EditPlan["canvas"]): string {
  return canvas && canvas.height > canvas.width ? "竖屏 9:16" : "横屏 16:9";
}

function StudioEditorScreen() {
  const sessions = useSessions().data ?? [];
  const accounts = useAccounts().data ?? [];
  const projects = useVideos().data ?? [];
  const upsertSessionMutation = useUpsertSession();
  const upsertSession = (session: StudioSession) => upsertSessionMutation.mutate(session);
  const setLocation = useNavigationStore((state) => state.setLocation);
  const providers = useConfigStore((state) => state.providers);
  const getPipelineSlot = useConfigStore((state) => state.getPipelineSlot);
  const defaultExecutionTier = useConfigStore((state) => state.executionTier);
  const billingMode = useConfigStore((state) => state.billingMode);
  const [selectedTier, setSelectedTier] = useState<ExecutionTier>(defaultExecutionTier);
  const sid = activeStudioSessionId();
  const session = sessions.find((x) => x.id === sid);

  useEffect(() => {
    setSelectedTier(defaultExecutionTier);
  }, [defaultExecutionTier]);

  const [goalDraft, setGoalDraft] = useState(session?.goal || "");
  const [platform, setPlatform] = useState(session?.targetPlatform || PLATFORM_OPTIONS[0]);
  const [stylePreset, setStylePreset] = useState<string>(session?.stylePreset || "freeform");
  const [durationMode, setDurationMode] = useState<"auto" | "manual">(
    session?.durationMode === "manual" ? "manual" : "auto",
  );
  const [manualDurationSec, setManualDurationSec] = useState<number | undefined>(
    session?.durationMode === "manual" ? session?.targetDurationSec : undefined,
  );
  const [packagingDensity, setPackagingDensity] = useState<PackagingDensity>(
    session?.packagingDensity || "standard",
  );
  const [musicSelection, setMusicSelection] = useState<RoughCutMusicSelection>(
    session?.musicSelection || { mode: "none" },
  );
  const [canvasMode, setCanvasMode] = useState(modeForCanvas(session?.canvas));
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [multiVariantEnabled, setMultiVariantEnabled] = useState(false);
  const [autoCriticEnabled, setAutoCriticEnabled] = useState(false);
  const [burnPreviewSubtitles, setBurnPreviewSubtitles] = useState(false);
  const [appliedMethodologies, setAppliedMethodologies] = useState<string[]>(session?.appliedMethodologies || []);
  const [usedAssetIds, setUsedAssetIds] = useState<string[]>(session?.usedAssetIds || []);
  const [generating, setGenerating] = useState(false);
  const [genError, setGenError] = useState("");
  const [genProgress, setGenProgress] = useState("");
  const [preview, setPreview] = useState<EditPlanPreview | null>(null);
  const [currentPlan, setCurrentPlan] = useState<EditPlan | null>(null);
  const [variantPlans, setVariantPlans] = useState<EditPlan[]>([]);
  const [overlayTemplates, setOverlayTemplates] = useState<
    OverlayTemplateDefinition[]
  >([]);
  const [previewError, setPreviewError] = useState("");
  const [editError, setEditError] = useState("");
  const [editingAction, setEditingAction] = useState("");
  const [replacingClipId, setReplacingClipId] = useState("");
  const [replacementCandidates, setReplacementCandidates] = useState<
    Record<string, EditReplacementCandidate[]>
  >({});
  const [exportingPackage, setExportingPackage] = useState(false);
  const [exportResult, setExportResult] = useState<EditPackageExportResult | null>(null);
  const [exportError, setExportError] = useState("");
  const [exportingVideo, setExportingVideo] = useState(false);
  const [videoExportPath, setVideoExportPath] = useState("");
  const [videoExportError, setVideoExportError] = useState("");
  const [exportingJianying, setExportingJianying] = useState(false);
  const [jianyingExportResult, setJianyingExportResult] =
    useState<JianyingDraftExportResult | null>(null);
  const [jianyingExportError, setJianyingExportError] = useState("");
  const [renderingPreview, setRenderingPreview] = useState(false);
  const [subtitleMode, setSubtitleMode] = useState<"soft" | "burn" | "none">("soft");
  const [musicBusy, setMusicBusy] = useState(false);
  const [musicError, setMusicError] = useState("");
  const [lutBusy, setLutBusy] = useState(false);
  const [lutError, setLutError] = useState("");
  const [scriptReviewBusy, setScriptReviewBusy] = useState(false);
  const [scriptReviewError, setScriptReviewError] = useState("");
  const [inspectorOpen, setInspectorOpen] = useState(false);
  const [diagnosticsOpen, setDiagnosticsOpen] = useState(false);
  const tasksById = useTaskQueueStore((state) => state.tasksById);
  const goalInputRef = useRef<HTMLTextAreaElement>(null);
  const assetSectionRef = useRef<HTMLDivElement>(null);
  const { readyLocalIds } = useSidecarReadiness();

  const assetProjects = useMemo(() => projects.filter((p) => p.videoRole === "asset"), [projects]);
  const videoById = useMemo(
    () => new Map(assetProjects.map((video) => [video.id, video])),
    [assetProjects],
  );
  const { selectedTotalDurationSec, selectedCachedDurationSec } = useMemo(() => {
    let total = 0;
    let cached = 0;
    for (const id of usedAssetIds) {
      const asset = assetProjects.find((item) => item.id === id);
      if (!asset) continue;
      const dur = Math.max(0, Number(asset.durationSec) || 0);
      total += dur;
      if (asset.status === "completed") cached += dur;
    }
    return { selectedTotalDurationSec: total, selectedCachedDurationSec: cached };
  }, [assetProjects, usedAssetIds]);
  const planningAssignment = getPipelineSlot("pipeline", "complex_text")
    || getPipelineSlot("pipeline", "medium_text");
  const planningProvider = planningAssignment
    ? providers.find((provider) => provider.id === planningAssignment.providerId)
    : undefined;
  const planningModel = planningAssignment
    ? planningProvider?.models.find((model) => model.id === planningAssignment.modelId)
    : undefined;
  const byokModelReady = Boolean(
    planningProvider
    && planningModel
    && (
      planningProvider.source === "local_llama"
      || (planningProvider.baseUrl && planningProvider.apiKeyRef)
    ),
  );
  const planningModelReady =
    selectedTier === "local" || billingMode === "managed" || byokModelReady;
  const planningModelMessage = !planningProvider || !planningModel
    ? "配置可用的自带密钥模型"
    : planningProvider.source === "remote" && !planningProvider.apiKeyRef
      ? `${planningProvider.name} 需要 API Key`
      : "当前自带密钥模型不可用";
  const planningSetupMessage = selectedTier === "local"
    && planningProvider?.source === "local_llama"
    && planningAssignment
    && !readyLocalIds.has(planningAssignment.modelId)
      ? `首次本地运行将自动准备匹配模型`
      : null;
  const previewTask = useMemo(() => {
    if (!session?.currentEditPlanId) return undefined;
    return Object.values(tasksById)
      .filter((task) =>
        task.kind === "edit-preview" && task.refId === session.currentEditPlanId)
      .sort((a, b) => b.createdAt - a.createdAt)[0];
  }, [session?.currentEditPlanId, tasksById]);

  const backToList: AppLocation = { module: "studio", screen: "list" };

  useEffect(() => {
    if (!inspectorOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setInspectorOpen(false);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [inspectorOpen]);

  useEffect(() => {
    if (!session) return;
    setGoalDraft(session.goal || "");
    setPlatform(session.targetPlatform || PLATFORM_OPTIONS[0]);
    setStylePreset(session.stylePreset || "freeform");
    setDurationMode(session.durationMode === "manual" ? "manual" : "auto");
    setManualDurationSec(
      session.durationMode === "manual" ? session.targetDurationSec : undefined,
    );
    setPackagingDensity(session.packagingDensity || "standard");
    setMusicSelection(session.musicSelection || { mode: "none" });
    setCanvasMode(modeForCanvas(session.canvas));
    setAppliedMethodologies(session.appliedMethodologies || []);
    setUsedAssetIds(session.usedAssetIds || []);
  }, [session?.id]);

  useEffect(() => {
    let disposed = false;
    setPreview(null);
    setCurrentPlan(null);
    setPreviewError("");
    const planId = session?.currentEditPlanId;
    const api = window.videoAnalyzer;
    if (!planId || !api) return () => { disposed = true; };
    Promise.all([
      api.getEditPlan?.(planId) || Promise.resolve(null),
      api.getEditPlanPreview?.(planId) || Promise.resolve(null),
      api.listEditPlans?.(session.id) || Promise.resolve([]),
      api.listOverlayTemplates?.() || Promise.resolve([]),
    ])
      .then(([plan, previewValue, plans, templates]) => {
        if (disposed) return;
        setCurrentPlan(plan);
        setPreview(previewValue);
        setVariantPlans(variantPlansForActivePlan(plans, plan));
        setOverlayTemplates(templates);
      })
      .catch(() => {});
    return () => { disposed = true; };
  }, [session?.currentEditPlanId, session?.id]);

  const autoDurationRecommendation = useMemo(
    () =>
      recommendTargetDuration({
        totalRawDurationSec: selectedTotalDurationSec,
        clipCount: usedAssetIds.length,
        stylePreset: stylePreset !== "freeform" ? stylePreset : undefined,
        targetPlatform: platform,
      }),
    [selectedTotalDurationSec, usedAssetIds.length, stylePreset, platform],
  );
  const effectiveTargetDurationSec =
    durationMode === "manual" && manualDurationSec && manualDurationSec > 0
      ? manualDurationSec
      : autoDurationRecommendation.recommendedSec;
  const pacingProfile = useMemo(
    () =>
      derivePacingProfile(
        effectiveTargetDurationSec,
        autoDurationRecommendation.recommendedSec,
      ),
    [effectiveTargetDurationSec, autoDurationRecommendation.recommendedSec],
  );

  const save = (patch: Partial<StudioSession> = {}) => {
    if (!session) return;
    upsertSession({
      ...session,
      goal: goalDraft,
      targetPlatform: platform,
      stylePreset,
      durationMode,
      targetDurationSec: effectiveTargetDurationSec,
      packagingDensity,
      musicSelection,
      canvas: canvasForMode(canvasMode),
      appliedMethodologies,
      usedAssetIds,
      ...patch,
      updatedAt: new Date().toISOString(),
    });
  };

  const studioWorkflow = useMemo(() => deriveStudioWorkflow({
    goal: goalDraft,
    targetDurationSec: durationMode === "manual" ? manualDurationSec : undefined,
    selectedAssets: usedAssetIds.map((id) => {
      const asset = assetProjects.find((item) => item.id === id);
      return {
        id,
        title: asset?.title || id,
        available: Boolean(asset && (asset.localPath || asset.localVideoPath)),
      };
    }),
    planningModelReady,
    planningModelMessage,
    hasPlan: Boolean(currentPlan || session?.currentEditPlanId),
    hasPreview: Boolean(preview),
    hasExport: session?.output?.kind === "cut-list"
      || Boolean(videoExportPath || jianyingExportResult || exportResult),
  }), [
    assetProjects,
    currentPlan,
    durationMode,
    exportResult,
    goalDraft,
    jianyingExportResult,
    manualDurationSec,
    planningModelMessage,
    planningModelReady,
    preview,
    session?.currentEditPlanId,
    session?.output?.kind,
    usedAssetIds,
    videoExportPath,
  ]);
  const studioCapabilities = useMemo(() => {
    const api = window.videoAnalyzer;
    return deriveStudioCapabilities({
      hasPlan: Boolean(currentPlan),
      planValid: currentPlan?.validation.valid === true,
      previewSupported: Boolean(api?.renderEditPlanPreview),
      videoExportSupported: Boolean(api?.exportEditPlanVideo),
      packageExportSupported: Boolean(api?.exportEditPlanPackage),
      jianyingExportSupported: Boolean(api?.exportEditPlanJianyingDraft),
    });
  }, [currentPlan]);

  const regenerateSteps = async (variantCountOverride?: 1 | 3) => {
    if (!session) return;
    if (!studioWorkflow.canGenerate) {
      setGenError(`生成前还需：${studioWorkflow.issues.map((issue) => issue.message).join("；")}`);
      const firstIssue = studioWorkflow.issues[0];
      if (firstIssue?.id === "brief") {
        goalInputRef.current?.scrollIntoView({ block: "center", behavior: "smooth" });
        goalInputRef.current?.focus();
      } else if (firstIssue?.id === "assets") {
        assetSectionRef.current?.scrollIntoView({ block: "start", behavior: "smooth" });
      } else if (firstIssue?.id === "model") {
        setLocation({ module: "settings" });
      }
      return;
    }
    setGenError("");
    setGenProgress("");
    setGenerating(true);
    try {
      if (!window.videoAnalyzer?.generateEditPlan) {
        throw new Error("浏览器预览环境不能生成真实粗剪");
      }
      const effectiveVariantCount: 1 | 3 =
        variantCountOverride ?? (multiVariantEnabled ? 3 : 1);
      setGenProgress("理解素材并生成粗剪方案");
      const result = await window.videoAnalyzer.generateEditPlan({
        sessionId: session.id,
        engine: "v2",
        executionTier: selectedTier,
        goal: goalDraft,
        targetPlatform: platform,
        ...(stylePreset !== "freeform" ? { stylePreset } : {}),
        durationMode,
        targetDurationSec: effectiveTargetDurationSec,
        packagingDensity,
        pacingDensity: pacingProfile.density,
        musicSelection,
        videoIds: usedAssetIds,
        methodologyIds: appliedMethodologies,
        canvas: canvasForMode(canvasMode),
        variantCount: effectiveVariantCount,
      });
      let activePlan = result.plan;
      let activePlans = result.plans;
      if (autoCriticEnabled && window.videoAnalyzer.iterateEditPlan) {
        setGenProgress("审片并自动修订方案");
        try {
          const iteration = await window.videoAnalyzer.iterateEditPlan({
            planId: activePlan.id,
            maxRounds: 3,
            targetScore: 85,
          });
          activePlan = iteration.bestPlan;
          activePlans = replaceVariantBranch(activePlans, activePlan);
        } catch {
          // 审片不可用时保留已生成方案
        }
      }
      void Promise.all([
        queryClient.invalidateQueries({ queryKey: ["videos"] }),
        queryClient.invalidateQueries({ queryKey: ["shots"] }),
        queryClient.invalidateQueries({ queryKey: ["analyses"] }),
        queryClient.invalidateQueries({ queryKey: IDENTITY_QUERY_KEY }),
      ]);
      invalidateTierRuntimeSnapshot();
      const steps = editPlanToStudioSteps(activePlan, assetProjects);
      setCurrentPlan(activePlan);
      setVariantPlans(variantPlansForActivePlan(activePlans, activePlan));
      setPreview(null);
      setPreviewError("");
      upsertSession({
        ...session,
        goal: activePlan.provenance.goal,
        targetPlatform: platform,
        stylePreset,
        durationMode,
        targetDurationSec: activePlan.targetDurationUs / 1_000_000,
        packagingDensity,
        musicSelection,
        canvas: canvasForMode(canvasMode),
        appliedMethodologies,
        usedAssetIds,
        steps,
        missingShots: collectMissingShots(steps),
        currentEditPlanId: activePlan.id,
        output: { ...session.output, kind: "draft" },
        updatedAt: new Date().toISOString(),
      });
      // 生成方案后自动触发快速预览渲染，减少一次手动点击
      if (window.videoAnalyzer?.renderEditPlanPreview) {
        const effectiveSubtitleMode = burnPreviewSubtitles ? "burn" : subtitleMode;
        setRenderingPreview(true);
        void window.videoAnalyzer
          .renderEditPlanPreview({
            planId: activePlan.id,
            subtitleMode: effectiveSubtitleMode,
            fastPreview: effectiveSubtitleMode !== "burn",
          })
          .then((previewRes) => {
            setPreview(previewRes.preview);
          })
          .catch((err) => {
            setPreviewError(err instanceof Error ? err.message : String(err));
          })
          .finally(() => {
            setRenderingPreview(false);
          });
      }
    } catch (e) {
      setGenError(e instanceof Error ? e.message : String(e));
    } finally {
      setGenerating(false);
      setGenProgress("");
    }
  };

  const activateVariant = async (plan: EditPlan) => {
    if (
      !session
      || plan.id === currentPlan?.id
      || !window.videoAnalyzer?.activateEditPlan
    ) {
      return;
    }
    setEditError("");
    setEditingAction("activate_variant");
    try {
      const result = await window.videoAnalyzer.activateEditPlan({
        sessionId: session.id,
        planId: plan.id,
      });
      const [previewValue] = await Promise.all([
        window.videoAnalyzer.getEditPlanPreview?.(plan.id) || Promise.resolve(null),
      ]);
      const steps = editPlanToStudioSteps(result.plan, assetProjects);
      setCurrentPlan(result.plan);
      setPreview(previewValue);
      setReplacingClipId("");
      setReplacementCandidates({});
      upsertSession({
        ...session,
        steps,
        missingShots: collectMissingShots(steps),
        currentEditPlanId: result.plan.id,
        output: { ...session.output, kind: "draft" },
        updatedAt: new Date().toISOString(),
      });
    } catch (error) {
      setEditError(error instanceof Error ? error.message : String(error));
    } finally {
      setEditingAction("");
    }
  };

  const renderPreview = async () => {
    const planId = session?.currentEditPlanId;
    const api = window.videoAnalyzer;
    if (studioCapabilities.preview.state !== "ready" || !planId || !api?.renderEditPlanPreview) {
      setPreviewError(studioCapabilities.preview.message);
      return;
    }
    setPreviewError("");
    setRenderingPreview(true);
    try {
      const effectiveSubtitleMode = burnPreviewSubtitles ? "burn" : subtitleMode;
      const result = await api.renderEditPlanPreview({
        planId,
        subtitleMode: effectiveSubtitleMode,
        fastPreview: effectiveSubtitleMode !== "burn",
      });
      setPreview(result.preview);
    } catch (error) {
      setPreviewError(error instanceof Error ? error.message : String(error));
    } finally {
      setRenderingPreview(false);
    }
  };

  const cancelPreview = async () => {
    if (!previewTask || !window.videoAnalyzer?.cancelQueueTask) return;
    await window.videoAnalyzer.cancelQueueTask(previewTask.id);
  };

  const reviewScript = async (autoIterate: boolean) => {
    const planId = currentPlan?.id || session?.currentEditPlanId;
    if (
      !planId
      || !session
      || !window.videoAnalyzer?.evaluateEditPlan
      || !window.videoAnalyzer?.iterateEditPlan
    ) {
      setScriptReviewError("当前环境不能复审剪辑脚本");
      return;
    }
    setScriptReviewError("");
    setScriptReviewBusy(true);
    try {
      const minimumUsefulContentRecall =
        currentPlan?.provenance.usefulContent?.retention.minimumRecall;
      const result = autoIterate
        ? await window.videoAnalyzer.iterateEditPlan({
          planId,
          maxRounds: 3,
          targetScore: 85,
          ...(minimumUsefulContentRecall == null
            ? {}
            : { minimumUsefulContentRecall }),
        })
        : await window.videoAnalyzer.evaluateEditPlan({
          planId,
          round: 1,
          maxRounds: 1,
          targetScore: 85,
          ...(minimumUsefulContentRecall == null
            ? {}
            : { minimumUsefulContentRecall }),
        });
      const nextPlan = "bestPlan" in result ? result.bestPlan : result.plan;
      const steps = editPlanToStudioSteps(nextPlan, assetProjects);
      setCurrentPlan(nextPlan);
      setVariantPlans((current) => replaceVariantBranch(current, nextPlan));
      setPreview(null);
      setPreviewError("");
      setReplacingClipId("");
      setReplacementCandidates({});
      const latestReview = nextPlan.provenance.scriptReview?.review;
      const latestVariant = nextPlan.provenance.variant;
      const autoRoughCutRun = session.output?.autoRoughCutRun;
      const updatedAutoRoughCutRun = autoRoughCutRun && latestReview
        ? {
          ...autoRoughCutRun,
          variants: autoRoughCutRun.variants.map((entry) => {
            const matches = entry.finalPlanId === planId
              || entry.finalPlanId === nextPlan.id
              || (
                latestVariant?.key
                && entry.variantKey === latestVariant.key
              );
            if (!matches) return entry;
            const updated = {
              ...entry,
              finalPlanId: nextPlan.id,
              criticScore: latestReview.overallScore,
              rounds: Math.max(
                entry.rounds,
                nextPlan.provenance.scriptReview?.round || 1,
              ),
            };
            if (entry.finalPlanId !== nextPlan.id) {
              delete updated.preview;
            }
            return updated;
          }),
        }
        : autoRoughCutRun;
      upsertSession({
        ...session,
        steps,
        missingShots: collectMissingShots(steps),
        currentEditPlanId: nextPlan.id,
        output: {
          ...session.output,
          kind: "draft",
          ...(updatedAutoRoughCutRun
            ? { autoRoughCutRun: updatedAutoRoughCutRun }
            : {}),
        },
        updatedAt: new Date().toISOString(),
      });
    } catch (error) {
      setScriptReviewError(error instanceof Error ? error.message : String(error));
    } finally {
      setScriptReviewBusy(false);
    }
  };

  const applyFeedback = async (action: EditFeedbackAction) => {
    const planId = currentPlan?.id || session?.currentEditPlanId;
    if (!planId || !window.videoAnalyzer?.applyEditPlanFeedback || !session) {
      setEditError("当前环境不能保存粗剪调整");
      return false;
    }
    setEditError("");
    setEditingAction(action.type);
    try {
      const result = await window.videoAnalyzer.applyEditPlanFeedback({
        planId,
        action,
      });
      const steps = editPlanToStudioSteps(result.plan, assetProjects);
      setCurrentPlan(result.plan);
      setVariantPlans((current) => replaceVariantBranch(current, result.plan));
      setPreview(null);
      setReplacingClipId("");
      setReplacementCandidates({});
      upsertSession({
        ...session,
        steps,
        missingShots: collectMissingShots(steps),
        currentEditPlanId: result.plan.id,
        output: { ...session.output, kind: "draft" },
        updatedAt: new Date().toISOString(),
      });
      return true;
    } catch (error) {
      setEditError(error instanceof Error ? error.message : String(error));
      return false;
    } finally {
      setEditingAction("");
    }
  };

  const showReplacementCandidates = async (clipId: string) => {
    if (!currentPlan || !window.videoAnalyzer?.listEditReplacementCandidates) {
      setEditError("当前环境不能加载替换镜头");
      return;
    }
    setEditError("");
    setReplacingClipId(clipId);
    if (replacementCandidates[clipId]) return;
    setEditingAction("load_replacements");
    try {
      const candidates = await window.videoAnalyzer.listEditReplacementCandidates({
        planId: currentPlan.id,
        clipId,
      });
      setReplacementCandidates((current) => ({
        ...current,
        [clipId]: candidates,
      }));
    } catch (error) {
      setEditError(error instanceof Error ? error.message : String(error));
      setReplacingClipId("");
    } finally {
      setEditingAction("");
    }
  };

  const exportPackage = async () => {
    const planId = currentPlan?.id || session?.currentEditPlanId;
    const api = window.videoAnalyzer;
    if (studioCapabilities.packageExport.state !== "ready" || !planId || !api?.exportEditPlanPackage) {
      setExportError(studioCapabilities.packageExport.message);
      return;
    }
    setExportError("");
    setExportResult(null);
    setExportingPackage(true);
    try {
      const result = await api.exportEditPlanPackage({ planId });
      if (!result.cancelled) {
        setExportResult(result);
        if (session) save({ output: { ...session.output, kind: "cut-list" } });
      }
    } catch (error) {
      setExportError(error instanceof Error ? error.message : String(error));
    } finally {
      setExportingPackage(false);
    }
  };

  const exportVideo = async () => {
    const planId = currentPlan?.id || session?.currentEditPlanId;
    const api = window.videoAnalyzer;
    if (studioCapabilities.videoExport.state !== "ready" || !planId || !api?.exportEditPlanVideo) {
      setVideoExportError(studioCapabilities.videoExport.message);
      return;
    }
    setVideoExportError("");
    setVideoExportPath("");
    setExportingVideo(true);
    try {
      const result = await api.exportEditPlanVideo({ planId });
      if ("outputPath" in result) {
        setVideoExportPath(result.outputPath);
        if (session) save({ output: { ...session.output, kind: "cut-list" } });
      }
    } catch (error) {
      setVideoExportError(error instanceof Error ? error.message : String(error));
    } finally {
      setExportingVideo(false);
    }
  };

  const exportJianyingDraft = async () => {
    const planId = currentPlan?.id || session?.currentEditPlanId;
    const api = window.videoAnalyzer;
    if (studioCapabilities.jianyingExport.state !== "ready" || !planId || !api?.exportEditPlanJianyingDraft) {
      setJianyingExportError(studioCapabilities.jianyingExport.message);
      return;
    }
    setJianyingExportError("");
    setJianyingExportResult(null);
    setExportingJianying(true);
    try {
      const result = await api.exportEditPlanJianyingDraft({
        planId,
      });
      setJianyingExportResult(result);
      if (session) save({ output: { ...session.output, kind: "cut-list" } });
    } catch (error) {
      setJianyingExportError(
        error instanceof Error ? error.message : String(error),
      );
    } finally {
      setExportingJianying(false);
    }
  };

  const selectMusic = async () => {
    const planId = currentPlan?.id || session?.currentEditPlanId;
    if (!planId || !window.videoAnalyzer?.selectEditPlanMusic || !session) {
      setMusicError("当前环境不能添加 BGM");
      return;
    }
    setMusicError("");
    setMusicBusy(true);
    try {
      const result = await window.videoAnalyzer.selectEditPlanMusic({ planId });
      if (!("plan" in result)) return;
      const steps = editPlanToStudioSteps(result.plan, assetProjects);
      setCurrentPlan(result.plan);
      setVariantPlans((current) => replaceVariantBranch(current, result.plan));
      setPreview(null);
      upsertSession({
        ...session,
        steps,
        missingShots: collectMissingShots(steps),
        currentEditPlanId: result.plan.id,
        output: { ...session.output, kind: "draft" },
        updatedAt: new Date().toISOString(),
      });
    } catch (error) {
      setMusicError(error instanceof Error ? error.message : String(error));
    } finally {
      setMusicBusy(false);
    }
  };

  const selectLut = async () => {
    const planId = currentPlan?.id || session?.currentEditPlanId;
    if (!planId || !window.videoAnalyzer?.selectEditPlanLut || !session) {
      setLutError("当前环境不能加载 LUT");
      return;
    }
    setLutError("");
    setLutBusy(true);
    try {
      const result = await window.videoAnalyzer.selectEditPlanLut({ planId });
      if (!("plan" in result)) return;
      const nextSteps = editPlanToStudioSteps(result.plan, assetProjects);
      setCurrentPlan(result.plan);
      setVariantPlans((current) => replaceVariantBranch(current, result.plan));
      setPreview(null);
      upsertSession({
        ...session,
        steps: nextSteps,
        missingShots: collectMissingShots(nextSteps),
        currentEditPlanId: result.plan.id,
        output: { ...session.output, kind: "draft" },
        updatedAt: new Date().toISOString(),
      });
    } catch (error) {
      setLutError(error instanceof Error ? error.message : String(error));
    } finally {
      setLutBusy(false);
    }
  };

  const synthesizeVoiceover = async (
    anchorClipId: string,
    audioClipId: string | undefined,
    text: string,
  ) => {
    const planId = currentPlan?.id || session?.currentEditPlanId;
    if (!planId || !window.videoAnalyzer?.synthesizeEditPlanVoiceover || !session) {
      setEditError("当前环境不能合成旁白");
      return false;
    }
    setEditError("");
    setEditingAction("synthesize_voiceover");
    try {
      const result = await window.videoAnalyzer.synthesizeEditPlanVoiceover({
        planId,
        anchorClipId,
        ...(audioClipId ? { audioClipId } : {}),
        text,
      });
      const steps = editPlanToStudioSteps(result.plan, assetProjects);
      setCurrentPlan(result.plan);
      setVariantPlans((current) => replaceVariantBranch(current, result.plan));
      setPreview(null);
      upsertSession({
        ...session,
        steps,
        missingShots: collectMissingShots(steps),
        currentEditPlanId: result.plan.id,
        output: { ...session.output, kind: "draft" },
        updatedAt: new Date().toISOString(),
      });
      return true;
    } catch (error) {
      setEditError(error instanceof Error ? error.message : String(error));
      return false;
    } finally {
      setEditingAction("");
    }
  };

  if (!session) {
    return (
      <div className="flex-1 flex flex-col items-center justify-center bg-slate-50 dark:bg-[#0A0A0B] gap-4">
        <p className="text-[13px] text-slate-500">未找到会话</p>
        <button
          onClick={() => setLocation(backToList)}
          className="h-9 px-4 rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-[13px] text-slate-700 dark:text-slate-300"
        >
          返回会话列表
        </button>
      </div>
    );
  }

  const steps = session.steps || [];
  const currentVideoTrack = currentPlan?.tracks.find(
    (track) => track.kind === "video" && track.role !== "broll",
  );
  const currentCaptionTrack = currentPlan?.tracks.find((track) => track.kind === "caption");
  const currentAudioTrack = currentPlan?.tracks.find((track) => track.kind === "audio");
  const currentOverlayTrack = currentPlan?.tracks.find((track) => track.kind === "overlay");
  const currentMusics = currentAudioTrack?.kind === "audio"
    ? currentAudioTrack.items
      .filter((clip) => clip.kind === "music")
      .sort((left, right) => left.timelineInUs - right.timelineInUs)
    : [];
  const currentVoiceovers = currentAudioTrack?.kind === "audio"
    ? currentAudioTrack.items.filter((clip) => clip.kind === "voiceover")
    : [];
  const currentBeatSuggestions = currentMusics.flatMap((music) =>
    (music.beatSyncSuggestions || []).map((suggestion) => ({
      music,
      suggestion,
    })));
  const pendingBeatSuggestions = currentBeatSuggestions.filter(({ suggestion }) =>
    Math.abs(suggestion.offsetUs) > 1_000);
  const alignedBeatSuggestionCount = currentBeatSuggestions.length
    - pendingBeatSuggestions.length;
  const evidenceQuality = currentPlan?.provenance.evidenceQuality;

  const resolveWorkflowIssue = (issue: StudioWorkflowIssue) => {
    if (issue.id === "brief") {
      goalInputRef.current?.scrollIntoView({ block: "center", behavior: "smooth" });
      goalInputRef.current?.focus();
      return;
    }
    if (issue.id === "assets") {
      if (assetProjects.length === 0) {
        setLocation({ module: "library", screen: "list" });
      } else {
        assetSectionRef.current?.scrollIntoView({ block: "start", behavior: "smooth" });
      }
      return;
    }
    setLocation({ module: "settings" });
  };

  const runWorkflowNext = () => {
    switch (studioWorkflow.nextAction) {
      case "complete_brief":
        resolveWorkflowIssue({ id: "brief", message: "填写剪辑目标" });
        break;
      case "select_assets":
        resolveWorkflowIssue({ id: "assets", message: "选择素材" });
        break;
      case "fix_model":
        resolveWorkflowIssue({ id: "model", message: planningModelMessage });
        break;
      case "generate_plan":
        regenerateSteps();
        break;
      case "render_preview":
        renderPreview();
        break;
      case "export":
        exportVideo();
        break;
    }
  };

  const openWorkflowStage = (stage: StudioWorkflowStage) => {
    if (stage.id === "brief") return resolveWorkflowIssue({ id: "brief", message: "填写剪辑目标" });
    if (stage.id === "assets") return resolveWorkflowIssue({ id: "assets", message: "选择素材" });
    if (stage.id === "plan" && !currentPlan) return regenerateSteps();
    if (stage.id === "finish") {
      if (!preview) return renderPreview();
      setInspectorOpen(true);
    }
  };

  return (
    <div className="flex-1 flex flex-col bg-slate-50 dark:bg-[#0A0A0B] overflow-hidden">
      <header className="flex shrink-0 items-center gap-3 border-b border-slate-200 bg-white/70 px-6 py-3 dark:border-slate-800 dark:bg-slate-900/40">
        <button
          onClick={() => { save(); setLocation(backToList); }}
          className="inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md px-2 text-[13px] text-slate-600 hover:bg-slate-200/60 dark:text-slate-300 dark:hover:bg-slate-800/60"
        >
          <ArrowLeft className="w-3.5 h-3.5" strokeWidth={1.5} />
          会话列表
        </button>
        <div className="h-4 w-px shrink-0 bg-slate-200 dark:bg-slate-800" />
        <div className="flex min-w-0 flex-1 items-center gap-3">
          <h2
            className="min-w-0 truncate text-[14px] font-semibold text-slate-900 dark:text-slate-100"
            title={goalDraft.split("\n")[0] || "未命名会话"}
          >
            {goalDraft.split("\n")[0] || "未命名会话"}
          </h2>
          <span className="shrink-0 rounded bg-indigo-50 px-1.5 py-0.5 font-mono text-[10.5px] text-indigo-700 dark:bg-indigo-950/40 dark:text-indigo-300">
            {STUDIO_OUTPUT_KIND_META[session.output?.kind ?? "idea"].label}
          </span>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          {currentPlan?.parentPlanId && (
            <button
              type="button"
              onClick={() => applyFeedback({
                type: "restore_plan",
                targetPlanId: currentPlan.parentPlanId as string,
              })}
              disabled={Boolean(editingAction)}
              className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 text-[12px] font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-45"
            >
              <Undo2 className="size-3.5" strokeWidth={1.5} />
              撤销
            </button>
          )}
          {steps.length > 0 && (
            <button
              type="button"
              onClick={() => regenerateSteps()}
              disabled={generating}
              className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 text-[12px] font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-45"
            >
              <RefreshCw className={`size-3.5 ${generating ? "animate-spin" : ""}`} strokeWidth={1.5} />
              {generating ? "生成中…" : "重新生成"}
            </button>
          )}
          {(currentPlan || steps.length > 0) && (
            <div className="xl:hidden">
              <button
                type="button"
                onClick={() => setInspectorOpen(true)}
                className="inline-flex h-8 shrink-0 items-center gap-1 rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 text-[12px] text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800"
              >
                <PanelRight className="size-3.5" strokeWidth={1.5} />
                精修
              </button>
            </div>
          )}
          <StudioExportMenu
            videoExport={studioCapabilities.videoExport}
            jianyingExport={studioCapabilities.jianyingExport}
            packageExport={studioCapabilities.packageExport}
            exportingVideo={exportingVideo}
            exportingJianying={exportingJianying}
            exportingPackage={exportingPackage}
            onExportVideo={exportVideo}
            onExportJianying={exportJianyingDraft}
            onExportPackage={exportPackage}
          />
        </div>
      </header>

      <StudioWorkflowBar
        stages={studioWorkflow.stages}
        nextAction={studioWorkflow.nextAction}
        tier={selectedTier}
        onTierChange={setSelectedTier}
        totalDurationSec={selectedTotalDurationSec}
        cachedDurationSec={selectedCachedDurationSec}
        operation={currentPlan ? "replan" : "roughcut"}
        tierDisabled={generating}
        hasSteps={steps.length > 0}
        onStage={openWorkflowStage}
        onNext={runWorkflowNext}
      />

      <div
        className={`relative flex-1 grid min-h-0 ${
          currentPlan || steps.length > 0
            ? "grid-cols-[280px_minmax(0,1fr)] xl:grid-cols-[320px_minmax(0,1fr)_280px]"
            : "grid-cols-[280px_minmax(0,1fr)] xl:grid-cols-[320px_minmax(0,1fr)]"
        }`}
      >
        {inspectorOpen && (
          <button
            type="button"
            aria-label="关闭精修面板"
            onClick={() => setInspectorOpen(false)}
            className="absolute inset-0 z-30 bg-black/10 xl:hidden"
          />
        )}
        {/* 左栏 输入设置 */}
        <aside className="overflow-y-auto p-5 border-r border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900/30">
          <div className="text-[10.5px] font-mono tracking-[0.14em] uppercase text-slate-500 mb-2">输入设置</div>

          <div className="p-3.5 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/60 mb-3">
            <div className="flex items-center justify-between mb-1.5">
              <label className="block text-[10.5px] font-mono tracking-wider uppercase text-slate-500">剪辑想法</label>
              <span className="text-[10.5px] text-slate-400">可选</span>
            </div>
            <textarea
              ref={goalInputRef}
              value={goalDraft}
              onChange={(e) => setGoalDraft(e.target.value)}
              onBlur={() => save()}
              placeholder="留空由 AI 按素材自动组合故事线与高光钩子；也可补充主题或侧重点"
              rows={3}
              className="w-full min-h-[84px] p-2.5 text-[13px] leading-relaxed resize-none rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-indigo-200 dark:focus:ring-indigo-900/40"
            />
          </div>

          <DynamicDurationSliderCard
            totalRawDurationSec={selectedTotalDurationSec}
            clipCount={usedAssetIds.length}
            stylePreset={stylePreset !== "freeform" ? stylePreset : undefined}
            targetPlatform={platform}
            durationMode={durationMode}
            manualDurationSec={manualDurationSec}
            disabled={generating}
            onChange={({ durationMode: nextMode, targetDurationSec: nextSec }) => {
              setDurationMode(nextMode);
              setManualDurationSec(nextMode === "manual" ? nextSec : undefined);
              save({
                durationMode: nextMode,
                targetDurationSec: nextSec,
              });
            }}
          />

          <RoughCutBgmSelector
            value={musicSelection}
            disabled={generating}
            onChange={(nextMusic) => {
              setMusicSelection(nextMusic);
              save({ musicSelection: nextMusic });
            }}
          />

          <RoughCutPackagingSelector
            value={packagingDensity}
            disabled={generating}
            onChange={(nextDensity) => {
              setPackagingDensity(nextDensity);
              save({ packagingDensity: nextDensity });
            }}
          />

          <KVRow
            label="风格预设"
            value={stylePreset}
            options={STYLE_PRESET_OPTIONS}
            onChange={(v) => {
              setStylePreset(v);
              save({ stylePreset: v });
            }}
          />
          <KVRow
            label="成片画幅"
            value={canvasMode}
            options={CANVAS_OPTIONS}
            onChange={(value) => {
              setCanvasMode(value);
              save({ canvas: canvasForMode(value) });
            }}
          />
          <KVRow
            label="目标平台"
            value={platform}
            options={PLATFORM_OPTIONS}
            onChange={(v) => {
              setPlatform(v);
              save({ targetPlatform: v });
            }}
          />

          <div className="mt-2 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/60 overflow-hidden">
            <button
              type="button"
              onClick={() => setAdvancedOpen((open) => !open)}
              aria-expanded={advancedOpen}
              className="w-full flex items-center justify-between gap-2 px-3 py-2.5 text-left hover:bg-slate-50 dark:hover:bg-slate-800/40"
            >
              <span className="inline-flex items-center gap-1.5 text-[10.5px] font-mono tracking-wider uppercase text-slate-500 dark:text-slate-400">
                {advancedOpen
                  ? <ChevronDown className="size-3.5" strokeWidth={1.5} />
                  : <ChevronRight className="size-3.5" strokeWidth={1.5} />}
                高级选项
              </span>
              {(() => {
                const activeCount = [
                  multiVariantEnabled,
                  autoCriticEnabled,
                  burnPreviewSubtitles,
                ].filter(Boolean).length;
                return activeCount > 0 ? (
                  <span className="rounded-sm bg-indigo-50 dark:bg-indigo-950/40 px-1.5 py-0.5 text-[10px] font-mono text-indigo-700 dark:text-indigo-300">
                    {activeCount} 项开启
                  </span>
                ) : (
                  <span className="text-[10.5px] font-mono text-slate-400">默认关闭</span>
                );
              })()}
            </button>
            {advancedOpen && (
              <div className="border-t border-slate-200 dark:border-slate-800 divide-y divide-slate-200 dark:divide-slate-800">
                <label className="flex items-center justify-between gap-2 px-3 py-2 cursor-pointer">
                  <div>
                    <div className="text-[12.5px] text-slate-800 dark:text-slate-200">多方案对比</div>
                    <div className="text-[10.5px] font-mono text-slate-500 dark:text-slate-400">
                      {multiVariantEnabled ? "3 方案" : "单方案"}
                    </div>
                  </div>
                  <Switch
                    size="sm"
                    checked={multiVariantEnabled}
                    onCheckedChange={setMultiVariantEnabled}
                  />
                </label>
                <label className="flex items-center justify-between gap-2 px-3 py-2 cursor-pointer">
                  <div>
                    <div className="text-[12.5px] text-slate-800 dark:text-slate-200">审片自动修订</div>
                    <div className="text-[10.5px] font-mono text-slate-500 dark:text-slate-400">
                      {autoCriticEnabled ? "最多 3 轮" : "关闭"}
                    </div>
                  </div>
                  <Switch
                    size="sm"
                    checked={autoCriticEnabled}
                    onCheckedChange={setAutoCriticEnabled}
                  />
                </label>
                <label className="flex items-center justify-between gap-2 px-3 py-2 cursor-pointer">
                  <div>
                    <div className="text-[12.5px] text-slate-800 dark:text-slate-200">预览烧录字幕</div>
                    <div className="text-[10.5px] font-mono text-slate-500 dark:text-slate-400">
                      {burnPreviewSubtitles ? "硬烧录" : "软字幕"}
                    </div>
                  </div>
                  <Switch
                    size="sm"
                    checked={burnPreviewSubtitles}
                    onCheckedChange={(checked) => {
                      setBurnPreviewSubtitles(checked);
                      setSubtitleMode(checked ? "burn" : "soft");
                    }}
                  />
                </label>
              </div>
            )}
          </div>

          <div className="text-[10.5px] font-mono tracking-[0.14em] uppercase text-slate-500 mt-5 mb-2">应用的方法论</div>
          {accounts.length === 0 && (
            <div className="text-[12px] text-slate-500 px-2 py-2.5 border border-dashed border-slate-300 dark:border-slate-700 rounded-md">
              在「研究库」添加并分析对标账号后，可在此引用方法论
            </div>
          )}
          {accounts.map((a) => {
            const active = appliedMethodologies.includes(a.id);
            return (
              <button
                key={a.id}
                onClick={() => {
                  const next = active ? appliedMethodologies.filter((x) => x !== a.id) : [...appliedMethodologies, a.id];
                  setAppliedMethodologies(next);
                  save({ appliedMethodologies: next });
                }}
                className={`w-full flex items-center gap-2 p-3 mb-1.5 rounded-md border text-left transition-colors ${
                  active
                    ? "bg-indigo-50 dark:bg-indigo-950/40 border-indigo-200 dark:border-indigo-800/50 ring-2 ring-indigo-100 dark:ring-indigo-900/30"
                    : "bg-white dark:bg-slate-900/60 border-slate-200 dark:border-slate-800 hover:bg-slate-50 dark:hover:bg-slate-800/40"
                }`}
              >
                <div className="w-6 h-6 rounded-full bg-slate-900 dark:bg-slate-200 text-white dark:text-slate-900 text-[9px] flex items-center justify-center font-medium">
                  {(a.avatarHint || a.name).slice(0, 2)}
                </div>
                <span className={`text-[12.5px] flex-1 ${active ? "font-medium text-slate-900 dark:text-slate-100" : "text-slate-700 dark:text-slate-300"}`}>
                  {a.name}
                </span>
                {active && <Check className="w-3.5 h-3.5 text-indigo-600 dark:text-indigo-400" strokeWidth={2} />}
              </button>
            );
          })}

          <div ref={assetSectionRef} className="text-[10.5px] font-mono tracking-[0.14em] uppercase text-slate-500 mt-5 mb-2">
            引用素材池 · {usedAssetIds.length}
          </div>
          <AssetPoolSelector
            assets={assetProjects}
            selectedIds={usedAssetIds}
            onChange={(next) => {
              setUsedAssetIds(next);
              save({ usedAssetIds: next });
            }}
          />
        </aside>

        {/* 中栏 推荐输出 */}
        <main className="overflow-y-auto px-7 py-6">
          <div className="text-[10.5px] font-mono tracking-[0.14em] uppercase text-slate-500 mb-2">粗剪方案</div>
          <h2 className="text-[18px] font-semibold tracking-tight text-slate-900 dark:text-slate-100 mb-2">
            {(() => {
              const clipTotal = steps.length > 0
                ? steps.length
                : (currentVideoTrack?.kind === "video" ? currentVideoTrack.items.length : 0);
              return clipTotal > 0 ? `粗剪成片 · ${clipTotal} 个镜头` : "剪辑脚本 · 尚未生成";
            })()}
          </h2>
          <StudioPreflightPanel
            issues={studioWorkflow.issues}
            setupMessage={planningSetupMessage}
            onResolve={resolveWorkflowIssue}
          />
          {genError && (
            <div className="mb-3 rounded-md border border-amber-200 dark:border-amber-900/50 bg-amber-50 dark:bg-amber-950/30 px-3 py-2 text-[12px] text-amber-700 dark:text-amber-300">
              {genError}
            </div>
          )}
          {genProgress && (
            <div className="mb-3 rounded-md border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 px-3 py-2 text-[12px] text-slate-600 dark:text-slate-300">
              {genProgress}
            </div>
          )}
          {session.output?.autoRoughCutRun && (
            <AutoRoughCutRunPanel summary={session.output.autoRoughCutRun} />
          )}
          {variantPlans.length > 1 && (
            <section className="mb-4 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/60 p-3">
              <div className="flex items-center justify-between gap-3">
                <div>
                  <div className="text-[10.5px] font-mono tracking-[0.14em] uppercase text-slate-500">
                    方案对比
                  </div>
                  <div className="mt-1 text-[12px] text-slate-600 dark:text-slate-400">
                    独立预览与调整
                  </div>
                </div>
                <span className="text-[10.5px] font-mono text-slate-500">
                  {variantPlans.length} 个版本
                </span>
              </div>
              <div className="mt-2 grid grid-cols-3 gap-2">
                {variantPlans.map((plan) => {
                  const variant = plan.provenance.variant;
                  const facts = editPlanComparisonFacts(plan);
                  const active = currentPlan?.id === plan.id;
                  const runVariant = session.output?.autoRoughCutRun?.variants
                    .find((entry) =>
                      entry.finalPlanId === plan.id
                      || entry.variantKey === variant?.key
                    );
                  const criticScore =
                    plan.provenance.scriptReview?.review?.overallScore
                    ?? runVariant?.criticScore;
                  return (
                    <button
                      key={plan.id}
                      onClick={() => activateVariant(plan)}
                      disabled={active || Boolean(editingAction)}
                      className={`min-w-0 rounded-md border p-2 text-left disabled:opacity-100 ${
                        active
                          ? "border-indigo-300 dark:border-indigo-700 bg-indigo-50 dark:bg-indigo-950/40"
                          : "border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950/50 hover:border-slate-300 dark:hover:border-slate-600"
                      }`}
                    >
                      <div className="flex items-center gap-1.5">
                        <span className={`min-w-0 flex-1 truncate text-[12px] font-medium ${
                          active
                            ? "text-indigo-700 dark:text-indigo-300"
                            : "text-slate-900 dark:text-slate-100"
                        }`}>
                          {variant?.label || "粗剪版本"}
                        </span>
                        {active && (
                          <Check className="w-3 h-3 text-indigo-600 dark:text-indigo-400" strokeWidth={2} />
                        )}
                      </div>
                      <div className="mt-1 line-clamp-2 text-[10.5px] leading-relaxed text-slate-500 dark:text-slate-400">
                        {variant?.description}
                      </div>
                      <div className="mt-1.5 text-[10px] font-mono text-slate-500 dark:text-slate-400">
                        {facts.clipCount} 镜头 · {facts.videoCount} 素材 · {formatTimeShort(plan.actualDurationUs / 1_000_000)}
                      </div>
                      {runVariant && (
                        <div className="mt-1 text-[10px] font-mono text-slate-500 dark:text-slate-400">
                          {runVariant.preview ? "可播放" : "渲染失败"}
                          {criticScore != null
                            ? ` · 评分 ${criticScore.toFixed(0)}`
                            : ""}
                          {runVariant.rounds > 0
                            ? ` · ${runVariant.rounds} 轮`
                            : ""}
                        </div>
                      )}
                      {facts.emotionLabels && (
                        <div className="mt-0.5 truncate text-[10px] text-slate-500 dark:text-slate-400">
                          {facts.emotionLabels}
                        </div>
                      )}
                    </button>
                  );
                })}
              </div>
            </section>
          )}
          {session.currentEditPlanId && (
            <section className="mb-5 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/40 overflow-hidden">
              {preview ? (
                <PlayableVideoPlayer
                  key={preview.mediaUrl}
                  preload="metadata"
                  sourceUrl={preview.mediaUrl}
                  title="成片预览"
                  controllerClassName="h-[360px] w-full"
                />
              ) : (
                <div className="h-[300px] flex flex-col items-center justify-center gap-2 bg-slate-100 dark:bg-slate-950 text-slate-500 dark:text-slate-400">
                  <Play className="w-7 h-7 text-slate-400" strokeWidth={1.5} />
                  <span className="text-[12.5px]">
                    {renderingPreview ? "正在快速渲染成片预览…" : "点击右侧按钮生成可播放预览"}
                  </span>
                </div>
              )}
              <div className="px-3.5 py-3 border-t border-slate-200 dark:border-slate-800">
                <div className="flex items-center gap-2">
                  <div className="min-w-0 flex-1">
                    <div className="text-[12.5px] font-medium text-slate-900 dark:text-slate-100">
                      {preview ? "成片预览" : renderingPreview ? "正在生成成片预览…" : "成片预览未生成"}
                    </div>
                    <div className="mt-0.5 text-[10.5px] font-mono text-slate-500 dark:text-slate-400">
                      {preview
                        ? `${preview.width}×${preview.height} · ${preview.fps} fps`
                        : "生成后可直接播放核对画面与节奏"}
                    </div>
                  </div>
                  <Select
                    value={subtitleMode}
                    onValueChange={(value) => {
                      const next = value as "soft" | "burn" | "none";
                      setSubtitleMode(next);
                      setBurnPreviewSubtitles(next === "burn");
                    }}
                    disabled={renderingPreview}
                  >
                    <SelectTrigger
                      size="sm"
                      className="h-8 w-[108px] rounded-md border-slate-300 bg-white text-[11.5px] text-slate-700 shadow-none dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300"
                    >
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent align="end">
                      <SelectItem value="soft">显示字幕</SelectItem>
                      <SelectItem value="burn">烧录字幕</SelectItem>
                      <SelectItem value="none">隐藏字幕</SelectItem>
                    </SelectContent>
                  </Select>
                  {previewTask?.status === "running" || previewTask?.status === "queued" ? (
                    <button
                      onClick={cancelPreview}
                      className="inline-flex items-center gap-1.5 h-8 px-3 rounded-md border border-slate-300 dark:border-slate-700 text-[12px] text-slate-700 dark:text-slate-300"
                    >
                      <Square className="w-3 h-3" strokeWidth={1.5} />
                      取消
                    </button>
                  ) : (
                    <button
                      onClick={renderPreview}
                      disabled={studioCapabilities.preview.state !== "ready" || renderingPreview}
                      className="inline-flex items-center gap-1.5 h-8 px-3 rounded-md bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 text-white text-[12px]"
                    >
                      <Play className="w-3 h-3" strokeWidth={1.5} />
                      {preview ? "刷新预览" : "生成预览"}
                    </button>
                  )}
                </div>
                {(previewTask?.status === "running" || previewTask?.status === "queued") && (
                  <div className="mt-2.5">
                    <div className="h-1.5 rounded-full bg-slate-200 dark:bg-slate-800 overflow-hidden">
                      <div
                        className="h-full bg-indigo-600 transition-[width]"
                        style={{ width: `${Math.max(2, previewTask.progress)}%` }}
                      />
                    </div>
                    <div className="mt-1 text-[10.5px] font-mono text-slate-500 dark:text-slate-400">
                      {previewTask.stage}{previewTask.message ? ` · ${previewTask.message}` : ""}
                    </div>
                  </div>
                )}
                {previewError && (
                  <div className="mt-2 text-[11.5px] text-amber-700 dark:text-amber-300">
                    {previewError}
                  </div>
                )}
                {preview?.warnings?.map((warning) => (
                  <div key={warning} className="mt-2 text-[11.5px] text-amber-700 dark:text-amber-300">
                    {warning}
                  </div>
                ))}
              </div>
            </section>
          )}
          {(currentPlan || evidenceQuality) && (
            <div className="mb-4 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/50 overflow-hidden">
              <button
                type="button"
                onClick={() => setDiagnosticsOpen((v) => !v)}
                className="w-full flex items-center justify-between px-3.5 py-2.5 text-left hover:bg-slate-50 dark:hover:bg-slate-800/40 transition-colors"
              >
                <span className="inline-flex items-center gap-1.5 text-[11.5px] font-mono text-slate-600 dark:text-slate-300">
                  {diagnosticsOpen ? <ChevronDown className="size-3.5" strokeWidth={1.5} /> : <ChevronRight className="size-3.5" strokeWidth={1.5} />}
                  复审报告与素材分析详情
                  {currentPlan?.provenance.scriptReview?.review?.overallScore != null && (
                    <span className="ml-1 rounded bg-slate-100 dark:bg-slate-800 px-1.5 py-0.5 text-[10.5px] text-slate-600 dark:text-slate-300">
                      评分 {currentPlan.provenance.scriptReview.review.overallScore.toFixed(1)}
                    </span>
                  )}
                </span>
                <span className="text-[11px] font-mono text-slate-400">
                  {diagnosticsOpen ? "收起" : "展开查看"}
                </span>
              </button>
              {diagnosticsOpen && (
                <div className="border-t border-slate-200 dark:border-slate-800 p-3 space-y-3">
                  {currentPlan && (
                    <ScriptReviewPanel
                      state={currentPlan.provenance.scriptReview}
                      busy={scriptReviewBusy}
                      error={scriptReviewError}
                      onReview={() => reviewScript(false)}
                      onFinalize={() => reviewScript(true)}
                    />
                  )}
                  {currentPlan?.provenance.materialAudit && (
                    <MaterialAuditPanel
                      audit={currentPlan.provenance.materialAudit}
                      assetTitle={(videoId) =>
                        assetProjects.find((asset) => asset.id === videoId)?.title || videoId}
                    />
                  )}
                  {evidenceQuality && (
                    <section className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-900/60 p-3">
                      <div className="flex items-center justify-between gap-3">
                        <div className="text-[10.5px] font-mono tracking-[0.14em] uppercase text-slate-500">
                          素材理解覆盖
                        </div>
                        <span className={`text-[10.5px] font-mono ${
                          evidenceQuality.planning.readiness === "ready"
                            ? "text-emerald-700 dark:text-emerald-300"
                            : evidenceQuality.planning.readiness === "blocked"
                              ? "text-rose-700 dark:text-rose-300"
                              : "text-amber-700 dark:text-amber-300"
                        }`}>
                          {evidenceQuality.planning.readiness === "ready"
                            ? "完整"
                            : evidenceQuality.planning.readiness === "blocked"
                              ? "不完整"
                              : "部分可用"}
                        </span>
                      </div>
                      <div className="mt-2 grid grid-cols-4 gap-2">
                        {[
                          ["画面理解", evidenceQuality.semantic.capability === "segment"
                            ? `分段 ${Math.round(evidenceQuality.semantic.segmentCoverageRatio * 100)}%`
                            : evidenceQuality.semantic.capability === "none"
                              ? "无"
                              : `镜头 ${Math.round(evidenceQuality.semantic.coverageRatio * 100)}%`],
                          ["字幕识别", evidenceQuality.transcript.capability === "word"
                            ? "逐字"
                            : evidenceQuality.transcript.capability === "segment"
                              ? "分段"
                              : "无"],
                          ["人物识别", evidenceQuality.identity.capability === "cross_video"
                            ? `跨素材 ${evidenceQuality.identity.crossVideoPersonCount}`
                            : evidenceQuality.identity.capability === "tracking"
                              ? "单素材"
                              : "未开启"],
                          ["说话人", evidenceQuality.speakers.capability === "linked"
                            ? "已关联"
                            : evidenceQuality.speakers.capability === "diarized"
                              ? "已分离"
                              : "未开启"],
                        ].map(([label, value]) => (
                          <div key={label} className="rounded-md bg-white dark:bg-slate-800/60 border border-slate-200/70 dark:border-slate-700/60 px-2 py-1.5">
                            <div className="text-[10px] text-slate-500">{label}</div>
                            <div className="mt-0.5 text-[11.5px] font-mono text-slate-800 dark:text-slate-200">
                              {value}
                            </div>
                          </div>
                        ))}
                      </div>
                    </section>
                  )}
                </div>
              )}
            </div>
          )}
          {editError && (
            <div className="mb-3 rounded-md border border-amber-200 dark:border-amber-900/50 bg-amber-50 dark:bg-amber-950/30 px-3 py-2 text-[12px] text-amber-700 dark:text-amber-300">
              {editError}
            </div>
          )}
          {videoExportPath && (
            <div className="mb-3 rounded-md border border-emerald-200 dark:border-emerald-900/50 bg-emerald-50 dark:bg-emerald-950/30 px-3 py-2">
              <div className="text-[12px] text-emerald-800 dark:text-emerald-200">
                最终成片已导出
              </div>
              <div className="mt-1 break-all text-[10.5px] font-mono text-emerald-700 dark:text-emerald-300">
                {videoExportPath}
              </div>
            </div>
          )}
          {videoExportError && (
            <div className="mb-3 rounded-md border border-amber-200 dark:border-amber-900/50 bg-amber-50 dark:bg-amber-950/30 px-3 py-2 text-[12px] text-amber-700 dark:text-amber-300">
              {videoExportError}
            </div>
          )}
          {jianyingExportResult && (
            <div className="mb-3 rounded-md border border-emerald-200 dark:border-emerald-900/50 bg-emerald-50 dark:bg-emerald-950/30 px-3 py-2">
              <div className="text-[12px] text-emerald-800 dark:text-emerald-200">
                剪映草稿已导出 · {jianyingExportResult.videoClipCount} 个镜头
              </div>
              <div className="mt-1 break-all text-[10.5px] font-mono text-emerald-700 dark:text-emerald-300">
                {jianyingExportResult.draftPath}
              </div>
              {jianyingExportResult.warnings.map((warning) => (
                <div key={warning} className="mt-1 text-[11px] text-amber-700 dark:text-amber-300">
                  {warning}
                </div>
              ))}
            </div>
          )}
          {jianyingExportError && (
            <div className="mb-3 rounded-md border border-amber-200 dark:border-amber-900/50 bg-amber-50 dark:bg-amber-950/30 px-3 py-2 text-[12px] text-amber-700 dark:text-amber-300">
              {jianyingExportError}
            </div>
          )}
          {exportResult && (
            <div className="mb-3 rounded-md border border-emerald-200 dark:border-emerald-900/50 bg-emerald-50 dark:bg-emerald-950/30 px-3 py-2">
              <div className="text-[12px] text-emerald-800 dark:text-emerald-200">
                素材包已导出 · {exportResult.fileCount} 个文件
              </div>
              <div className="mt-1 text-[10.5px] font-mono text-emerald-700 dark:text-emerald-300 break-all">
                {exportResult.packagePath}
              </div>
              {exportResult.warnings.map((warning) => (
                <div key={`${warning.code}-${warning.itemId || ""}`} className="mt-1 text-[11px] text-amber-700 dark:text-amber-300">
                  {warning.message}
                </div>
              ))}
            </div>
          )}
          {exportError && (
            <div className="mb-3 rounded-md border border-amber-200 dark:border-amber-900/50 bg-amber-50 dark:bg-amber-950/30 px-3 py-2 text-[12px] text-amber-700 dark:text-amber-300">
              {exportError}
            </div>
          )}

          {steps.length === 0 ? (
            <div className="border border-dashed border-slate-300 dark:border-slate-700 rounded-xl bg-white dark:bg-slate-900/30 px-8 py-12 text-center">
              <Wand2 className="w-5 h-5 mx-auto text-slate-400 dark:text-slate-500 mb-3" strokeWidth={1.5} />
              <p className="text-[14px] text-slate-800 dark:text-slate-200 font-medium">准备就绪，开始生成粗剪方案</p>
              <p className="text-[12.5px] text-slate-500 dark:text-slate-400 mt-1.5 max-w-md mx-auto">
                已选 {usedAssetIds.length} 条素材，选择执行档位后自动生成镜头顺序与字幕
              </p>
              <div className="mt-5 flex justify-center">
                <StudioTierBar
                  compact
                  centered
                  tier={selectedTier}
                  onTierChange={setSelectedTier}
                  totalDurationSec={selectedTotalDurationSec}
                  cachedDurationSec={selectedCachedDurationSec}
                  operation={currentPlan ? "replan" : "roughcut"}
                  disabled={generating}
                />
              </div>
              <button
                onClick={() => regenerateSteps()}
                disabled={generating}
                className="mt-4 inline-flex items-center gap-1.5 h-9 px-5 rounded-md bg-indigo-600 hover:bg-indigo-700 disabled:bg-slate-200 dark:disabled:bg-slate-800 disabled:text-slate-400 text-white text-[13px] font-medium"
              >
                <RefreshCw className="w-3.5 h-3.5" strokeWidth={2} />
                {generating ? "正在生成" : "生成粗剪方案"}
              </button>
            </div>
          ) : (
            <>
              {/* 时间线 */}
              <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/40 mb-6 overflow-hidden">
                <div className="flex h-14">
                  {steps.map((s, i) => {
                    const w = Math.max(((s.endSec ?? 0) - (s.startSec ?? 0)) || 60, 30);
                    const isHook = i === 0 || /钩|hook|开场/i.test(s.label);
                    return (
                      <div
                        key={i}
                        className={`px-3 py-2 ${isHook ? "bg-indigo-50 dark:bg-indigo-950/40 text-indigo-700 dark:text-indigo-300" : "bg-slate-50 dark:bg-slate-800/40 text-slate-700 dark:text-slate-300"} ${i < steps.length - 1 ? "border-r border-slate-200 dark:border-slate-700" : ""} min-w-0`}
                        style={{ flex: w }}
                      >
                        <div className="text-[10.5px] font-mono tracking-wider">#{String(i + 1).padStart(2, "0")}</div>
                        <div className="text-[12px] truncate">{s.label.split(" · ")[0]}</div>
                      </div>
                    );
                  })}
                </div>
                <div className="flex justify-between px-3 py-1.5 text-[10.5px] font-mono text-slate-500 dark:text-slate-400">
                  <span>00:00</span>
                  <span>{formatTimeShort(session.targetDurationSec)}</span>
                </div>
              </div>

              {/* 步骤列表 */}
              <ol className="space-y-0">
                {steps.map((s, i) => (
                  <li key={i} className="py-4 border-b border-slate-200 dark:border-slate-800 last:border-b-0">
                    <div className="flex flex-wrap items-baseline gap-2 mb-2">
                      <span className="text-[10.5px] font-mono tracking-wider text-indigo-600 dark:text-indigo-400">
                        {String(s.index).padStart(2, "0")}
                      </span>
                      <h3 className="text-[14px] font-semibold tracking-tight text-slate-900 dark:text-slate-100">{s.label}</h3>
                      {describeClipCraftBadges(currentPlan, i).map((badge) => (
                        <span
                          key={badge}
                          className="rounded bg-slate-100 dark:bg-slate-800 px-1.5 py-0.5 text-[10px] font-mono text-slate-600 dark:text-slate-300"
                        >
                          {badge}
                        </span>
                      ))}
                    </div>
                    <p className="text-[13.5px] leading-relaxed text-slate-700 dark:text-slate-300 mb-2.5">{s.body}</p>
                    <div className="space-y-1">
                      {s.shotRefs.map((ref, j) => (
                        <div key={j} className="flex items-center gap-2 text-[11.5px] font-mono text-slate-600 dark:text-slate-400">
                          <FileText className="w-3 h-3 text-slate-400" strokeWidth={1.5} />
                          <span>{ref.note || "镜头引用"}</span>
                        </div>
                      ))}
                      {s.missing && (
                        <div className="flex items-center gap-2 text-[11.5px] font-mono text-amber-700 dark:text-amber-300 mt-1.5">
                          <AlertTriangle className="w-3 h-3" strokeWidth={1.5} />
                          <span>缺失镜头 · {s.missing}</span>
                        </div>
                      )}
                      {currentVideoTrack?.kind === "video"
                        && currentVideoTrack.items[i]
                        && currentVoiceovers
                          .filter((voiceover) =>
                            voiceover.anchorClipId === currentVideoTrack.items[i].id)
                          .map((voiceover) => (
                            <div
                              key={voiceover.id}
                              className="flex items-center gap-2 text-[11.5px] text-slate-600 dark:text-slate-400"
                            >
                              <Mic2 className="w-3 h-3 text-slate-400" strokeWidth={1.5} />
                              <span className="truncate">旁白：{voiceover.ttsText}</span>
                              <span className="font-mono text-[10.5px]">
                                {voiceover.sourcePath ? "已合成" : "待合成"}
                              </span>
                            </div>
                          ))}
                    </div>
                    {currentVideoTrack?.kind === "video" && currentVideoTrack.items[i] && (
                      <div className="mt-3 flex flex-wrap items-center gap-1.5">
                        <button
                          onClick={() => applyFeedback({
                            type: "keep_clip",
                            clipId: currentVideoTrack.items[i].id,
                          })}
                          disabled={Boolean(editingAction)}
                          className="h-7 px-2 rounded-md border border-slate-300 dark:border-slate-700 text-[11.5px] text-slate-600 dark:text-slate-300 disabled:opacity-50"
                        >
                          保留
                        </button>
                        <button
                          onClick={() => applyFeedback({
                            type: "move_clip",
                            clipId: currentVideoTrack.items[i].id,
                            toIndex: i - 1,
                          })}
                          disabled={Boolean(editingAction) || i === 0}
                          aria-label="镜头上移"
                          className="h-7 w-7 inline-flex items-center justify-center rounded-md border border-slate-300 dark:border-slate-700 text-slate-600 dark:text-slate-300 disabled:opacity-30"
                        >
                          <ArrowUp className="w-3 h-3" strokeWidth={1.5} />
                        </button>
                        <button
                          onClick={() => applyFeedback({
                            type: "move_clip",
                            clipId: currentVideoTrack.items[i].id,
                            toIndex: i + 1,
                          })}
                          disabled={Boolean(editingAction) || i === currentVideoTrack.items.length - 1}
                          aria-label="镜头下移"
                          className="h-7 w-7 inline-flex items-center justify-center rounded-md border border-slate-300 dark:border-slate-700 text-slate-600 dark:text-slate-300 disabled:opacity-30"
                        >
                          <ArrowDown className="w-3 h-3" strokeWidth={1.5} />
                        </button>
                        <button
                          onClick={() => {
                            const clip = currentVideoTrack.items[i];
                            applyFeedback({
                              type: "trim_clip",
                              clipId: clip.id,
                              sourceInUs: clip.sourceInUs,
                              sourceOutUs: clip.sourceOutUs - 500_000,
                            });
                          }}
                          disabled={
                            Boolean(editingAction)
                            || currentVideoTrack.items[i].sourceOutUs
                              - currentVideoTrack.items[i].sourceInUs <= 700_000
                          }
                          className="h-7 px-2 rounded-md border border-slate-300 dark:border-slate-700 text-[11.5px] text-slate-600 dark:text-slate-300 disabled:opacity-30"
                        >
                          缩短 0.5s
                        </button>
                        <button
                          onClick={() => showReplacementCandidates(currentVideoTrack.items[i].id)}
                          disabled={Boolean(editingAction)}
                          className="h-7 px-2 rounded-md border border-slate-300 dark:border-slate-700 text-[11.5px] text-slate-600 dark:text-slate-300 disabled:opacity-50"
                        >
                          替换
                        </button>
                        {i > 0 && (
                          <button
                            onClick={() => {
                              const left = currentVideoTrack.items[i - 1];
                              const right = currentVideoTrack.items[i];
                              const transition = currentPlan?.transitions.find((item) =>
                                item.fromClipId === left.id && item.toClipId === right.id);
                              const enable = !transition || transition.type === "cut";
                              applyFeedback({
                                type: "set_transition",
                                fromClipId: left.id,
                                toClipId: right.id,
                                transitionType: enable ? "dissolve" : "cut",
                                durationUs: enable ? 300_000 : 0,
                              });
                            }}
                            disabled={Boolean(editingAction)}
                            className="h-7 px-2 rounded-md border border-slate-300 dark:border-slate-700 text-[11.5px] text-slate-600 dark:text-slate-300 disabled:opacity-50"
                          >
                            {currentPlan?.transitions.some((item) =>
                              item.toClipId === currentVideoTrack.items[i].id && item.type !== "cut")
                              ? "改为硬切"
                              : "启用叠化"}
                          </button>
                        )}
                        <button
                          onClick={() => applyFeedback({
                            type: "delete_clip",
                            clipId: currentVideoTrack.items[i].id,
                          })}
                          disabled={Boolean(editingAction) || currentVideoTrack.items.length <= 1}
                          className="h-7 px-2 inline-flex items-center gap-1 rounded-md border border-red-200 dark:border-red-900/60 text-[11.5px] text-red-600 dark:text-red-300 disabled:opacity-30"
                        >
                          <Trash2 className="w-3 h-3" strokeWidth={1.5} />
                          删除
                        </button>
                        {currentCaptionTrack?.kind === "caption" && (
                          currentCaptionTrack.items
                            .filter((cue) => cue.sourceClipId === currentVideoTrack.items[i].id)
                            .slice(0, 1)
                            .map((cue) => (
                              <CaptionEditor
                                key={`${currentPlan?.id}-${cue.id}`}
                                initialText={cue.text}
                                disabled={Boolean(editingAction)}
                                onSave={(text) => applyFeedback({
                                  type: "update_caption",
                                  cueId: cue.id,
                                  text,
                                })}
                              />
                            ))
                        )}
                        {(() => {
                          const clip = currentVideoTrack.items[i];
                          const voiceover = currentVoiceovers.find((item) =>
                            item.anchorClipId === clip.id);
                          return (
                            <VoiceoverEditor
                              key={`${currentPlan?.id}-${voiceover?.id || clip.id}`}
                              initialText={voiceover?.ttsText || ""}
                              synthesized={Boolean(voiceover?.sourcePath)}
                              disabled={Boolean(editingAction)}
                              busy={editingAction === "synthesize_voiceover"}
                              onSave={(text) => synthesizeVoiceover(
                                clip.id,
                                voiceover?.id,
                                text,
                              )}
                              onRemove={voiceover
                                ? () => applyFeedback({
                                  type: "remove_voiceover",
                                  audioClipId: voiceover.id,
                                })
                                : undefined}
                            />
                          );
                        })()}
                        {overlayTemplates.length > 0 && (
                          <OverlayTemplateEditor
                            key={`${currentPlan?.id}-overlay-${currentVideoTrack.items[i].id}`}
                            anchorClipId={currentVideoTrack.items[i].id}
                            templates={overlayTemplates}
                            overlays={currentOverlayTrack?.kind === "overlay"
                              ? currentOverlayTrack.items.filter((overlay) =>
                                overlay.anchorClipId === currentVideoTrack.items[i].id)
                              : []}
                            disabled={Boolean(editingAction)}
                            onApply={(templateKey, text) => applyFeedback({
                              type: "set_overlay_template",
                              anchorClipId: currentVideoTrack.items[i].id,
                              templateKey,
                              ...(text.trim() ? { text: text.trim() } : {}),
                            })}
                            onRemove={(overlayId) => applyFeedback({
                              type: "remove_overlay",
                              overlayId,
                            })}
                          />
                        )}
                      </div>
                    )}
                  </li>
                ))}
              </ol>

              <ReplacementPickerDialog
                open={Boolean(replacingClipId)}
                loading={editingAction === "load_replacements"}
                disabled={Boolean(editingAction)}
                candidates={replacingClipId ? (replacementCandidates[replacingClipId] || []) : []}
                videoById={videoById}
                onClose={() => setReplacingClipId("")}
                onSelect={(candidateId) => {
                  const targetClipId = replacingClipId;
                  setReplacingClipId("");
                  applyFeedback({
                    type: "replace_clip",
                    clipId: targetClipId,
                    replacementCandidateId: candidateId,
                    intent: "用户替换镜头",
                  });
                }}
              />

              <div className="flex gap-2.5 mt-5">
                <button
                  onClick={() => regenerateSteps()}
                  className="inline-flex items-center gap-1.5 h-9 px-3 rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-[12.5px] text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800"
                >
                  <RefreshCw className="w-3.5 h-3.5" strokeWidth={1.5} />
                  重排
                </button>
              </div>
            </>
          )}
        </main>

        {/* 右栏 精修面板：生成方案后才展示，避免未生成前白占空间。 */}
        {(currentPlan || steps.length > 0) && (
        <aside className={`${inspectorOpen ? "absolute inset-y-0 right-0 z-40 block w-[300px]" : "hidden"} overflow-y-auto border-l border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900 xl:static xl:block xl:w-auto xl:bg-white xl:dark:bg-slate-900/30`}>
          <div className="mb-2 flex items-center gap-2">
            <div className="min-w-0 flex-1 text-[10.5px] font-mono tracking-[0.14em] uppercase text-slate-500">精修面板</div>
            <button
              type="button"
              aria-label="关闭精修面板"
              onClick={() => setInspectorOpen(false)}
              className="grid size-7 place-items-center rounded-md text-slate-500 hover:bg-slate-100 xl:hidden dark:hover:bg-slate-800"
            >
              <X className="size-3.5" strokeWidth={1.5} />
            </button>
          </div>

          {appliedMethodologies.length > 0 && (
            <div className="rounded-md border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/60 p-3 mb-3">
              <div className="text-[10.5px] font-mono tracking-wider uppercase text-indigo-600 dark:text-indigo-400 mb-1.5">
                方法论 · {accounts.find((a) => a.id === appliedMethodologies[0])?.name || "未知"}
              </div>
              <p className="text-[12.5px] leading-relaxed text-slate-700 dark:text-slate-300">
                {accounts.find((a) => a.id === appliedMethodologies[0])?.methodology?.hooks?.summary ||
                  "该账号还未生成方法论 — 先在研究库里跑完视频"}
              </p>
            </div>
          )}

          {usedAssetIds.length > 0 && (
            <div className="rounded-md border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/60 p-3 mb-3">
              <div className="aspect-video rounded bg-slate-300 dark:bg-slate-700 mb-2 overflow-hidden">
                {(() => {
                  const a = assetProjects.find((p) => p.id === usedAssetIds[0]);
                  return a?.thumbnailUrl ? (
                    <img src={a.thumbnailUrl} alt={a.videoName} className="w-full h-full object-cover" />
                  ) : null;
                })()}
              </div>
              <div className="text-[12.5px] font-medium text-slate-900 dark:text-slate-100 truncate">
                {assetProjects.find((p) => p.id === usedAssetIds[0])?.videoName || "—"}
              </div>
              <div className="text-[10.5px] font-mono text-slate-500 dark:text-slate-400 mt-1">已选 {usedAssetIds.length} 条素材</div>
            </div>
          )}

          {currentPlan && (
            <div className="rounded-md border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/60 p-3 mb-3">
              <div className="flex items-center gap-1.5 text-[10.5px] font-mono tracking-wider uppercase text-slate-500 dark:text-slate-400">
                <Palette className="w-3 h-3" strokeWidth={1.5} />
                色彩 LUT
              </div>
              {currentPlan.color?.lut ? (
                <>
                  <div className="mt-2 rounded-md bg-slate-50 dark:bg-slate-950/70 px-2 py-1.5">
                    <div className="truncate text-[12px] font-mono text-slate-900 dark:text-slate-100">
                      {currentPlan.color.lut.name}
                    </div>
                  </div>
                  <div className="mt-2 flex items-center gap-1.5">
                    <button
                      onClick={selectLut}
                      disabled={lutBusy || Boolean(editingAction)}
                      className="h-7 px-2 rounded-md border border-slate-300 dark:border-slate-700 text-[11.5px] text-slate-600 dark:text-slate-300 disabled:opacity-50"
                    >
                      {lutBusy ? "加载中…" : "更换"}
                    </button>
                    <button
                      onClick={() => applyFeedback({ type: "set_lut", lut: null })}
                      disabled={lutBusy || Boolean(editingAction)}
                      className="h-7 px-2 rounded-md text-[11.5px] text-red-600 dark:text-red-300 hover:bg-red-50 dark:hover:bg-red-950/30 disabled:opacity-50"
                    >
                      移除
                    </button>
                  </div>
                </>
              ) : (
                <button
                  onClick={selectLut}
                  disabled={lutBusy || Boolean(editingAction)}
                  className="mt-2 h-8 w-full rounded-md border border-slate-300 dark:border-slate-700 text-[12px] text-slate-700 dark:text-slate-300 disabled:opacity-50"
                >
                  {lutBusy ? "加载中…" : "加载 .cube"}
                </button>
              )}
              {lutError && (
                <div className="mt-2 text-[11px] text-amber-700 dark:text-amber-300">
                  {lutError}
                </div>
              )}
            </div>
          )}

          {currentPlan && (
            <div className="rounded-md border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/60 p-3 mb-3">
              <div className="flex items-center gap-1.5 text-[10.5px] font-mono tracking-wider uppercase text-slate-500 dark:text-slate-400">
                <Music2 className="w-3 h-3" strokeWidth={1.5} />
                {currentPlan.emotionSegments?.length
                  ? `情绪 BGM · ${currentPlan.emotionSegments.length} 段`
                  : "BGM"}
              </div>
              {currentMusics.length > 0 ? (
                <>
                  <div className="mt-2 space-y-1.5">
                    {currentMusics.map((music) => {
                      const durationUs = music.sourceOutUs - music.sourceInUs;
                      const endUs = music.timelineInUs + durationUs;
                      return (
                        <div
                          key={music.id}
                          className="rounded-md bg-slate-50 dark:bg-slate-950/70 px-2 py-1.5"
                        >
                          <div className="flex items-center gap-2">
                            <span className="min-w-0 flex-1 truncate text-[12px] text-slate-900 dark:text-slate-100">
                              {music.sourcePath?.split(/[\\/]/).pop() || "本地音频"}
                            </span>
                            <button
                              onClick={() => applyFeedback({
                                type: "remove_music",
                                audioClipId: music.id,
                              })}
                              disabled={musicBusy || Boolean(editingAction)}
                              aria-label={`移除 ${music.sourcePath?.split(/[\\/]/).pop() || "BGM"}`}
                              className="h-6 px-1.5 rounded-sm text-[10.5px] text-red-600 dark:text-red-300 hover:bg-red-50 dark:hover:bg-red-950/30 disabled:opacity-50"
                            >
                              移除
                            </button>
                          </div>
                          <div className="mt-0.5 text-[10.5px] font-mono text-slate-500 dark:text-slate-400">
                            {music.mood ? `${EMOTION_TONE_LABELS[music.mood]} · ` : ""}
                            {formatTimeShort(music.timelineInUs / 1_000_000)}
                            {"–"}{formatTimeShort(endUs / 1_000_000)}
                            {music.beatAnalysis?.status === "usable"
                              ? ` · ${music.beatAnalysis.bpm?.toFixed(1)} BPM`
                              : music.beatAnalysis?.status === "low_confidence"
                                ? ` · 置信度 ${Math.round(music.beatAnalysis.confidence * 100)}%`
                                : " · 无稳定节拍"}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                  <div className="mt-1.5 text-[10.5px] font-mono text-slate-500 dark:text-slate-400">
                    {pendingBeatSuggestions.length > 0
                      ? `${pendingBeatSuggestions.length} 个待对齐`
                      : alignedBeatSuggestionCount > 0
                        ? "切点已对齐"
                        : "暂无近邻切点"}
                  </div>
                  {pendingBeatSuggestions.length > 0 && (
                    <div className="mt-2 space-y-1.5">
                      {pendingBeatSuggestions.slice(0, 3).map(({ music, suggestion }) => {
                        const toIndex = currentVideoTrack?.kind === "video"
                          ? currentVideoTrack.items.findIndex((clip) =>
                            clip.id === suggestion.toClipId)
                          : -1;
                        const direction = suggestion.offsetUs > 0 ? "延后" : "提前";
                        const offsetMs = Math.round(Math.abs(suggestion.offsetUs) / 1_000);
                        return (
                          <div
                            key={`${music.id}-${suggestion.fromClipId}-${suggestion.toClipId}`}
                            className="flex items-center gap-2 rounded-md bg-slate-50 dark:bg-slate-950/70 px-2 py-1.5"
                          >
                            <span className="min-w-0 flex-1 truncate text-[10.5px] font-mono text-slate-600 dark:text-slate-400">
                              切到 #{String(Math.max(0, toIndex) + 1).padStart(2, "0")}
                              {" · "}{direction} {offsetMs} ms
                            </span>
                            <button
                              onClick={() => applyFeedback({
                                type: "apply_beat_sync",
                                audioClipId: music.id,
                                fromClipId: suggestion.fromClipId,
                                toClipId: suggestion.toClipId,
                                beatTimeUs: suggestion.beatTimeUs,
                              })}
                              disabled={Boolean(editingAction)}
                              aria-label={`对齐镜头 ${Math.max(0, toIndex) + 1} 卡点`}
                              className="h-7 px-2 rounded-md border border-slate-300 dark:border-slate-700 text-[11.5px] text-slate-700 dark:text-slate-300 disabled:opacity-50"
                            >
                              {editingAction === "apply_beat_sync" ? "对齐中…" : "对齐"}
                            </button>
                          </div>
                        );
                      })}
                    </div>
                  )}
                  <div className="mt-2 flex items-center gap-1.5">
                    <button
                      onClick={selectMusic}
                      disabled={musicBusy || Boolean(editingAction)}
                      className="h-7 px-2 rounded-md border border-slate-300 dark:border-slate-700 text-[11.5px] text-slate-600 dark:text-slate-300 disabled:opacity-50"
                    >
                      {musicBusy ? "分析中…" : "替换编排"}
                    </button>
                  </div>
                </>
              ) : (
                <button
                  onClick={selectMusic}
                  disabled={musicBusy}
                  className="mt-2 h-8 w-full rounded-md border border-slate-300 dark:border-slate-700 text-[12px] text-slate-700 dark:text-slate-300 disabled:opacity-50"
                >
                  {musicBusy ? "分析中…" : "添加 BGM"}
                </button>
              )}
              {musicError && (
                <div className="mt-2 text-[11px] text-amber-700 dark:text-amber-300">
                  {musicError}
                </div>
              )}
            </div>
          )}

          {steps.some((s) => s.missing) && (
            <div className="rounded-md border border-amber-200 dark:border-amber-900/50 bg-amber-50 dark:bg-amber-950/30 p-3">
              <div className="flex items-center gap-1.5 text-[10.5px] font-mono tracking-wider uppercase text-amber-700 dark:text-amber-300 mb-1.5">
                <AlertTriangle className="w-3 h-3" strokeWidth={1.5} />
                缺失镜头 · {steps.filter((s) => s.missing).length} 项
              </div>
              <ul className="text-[12.5px] leading-relaxed text-slate-700 dark:text-slate-200 space-y-0.5">
                {steps.filter((s) => s.missing).map((s, i) => (
                  <li key={i}>· {s.missing}</li>
                ))}
              </ul>
              <button className="mt-2 inline-flex items-center gap-1.5 h-7 px-2 rounded text-[11.5px] text-slate-700 dark:text-slate-200 bg-white/70 dark:bg-slate-900/60 hover:bg-white dark:hover:bg-slate-900">
                <Search className="w-3 h-3" strokeWidth={1.5} />
                在素材库搜
              </button>
            </div>
          )}

          {appliedMethodologies.length === 0 && usedAssetIds.length === 0 && !steps.some((s) => s.missing) && (
            <div className="text-[12px] text-slate-500 px-2 py-3 border border-dashed border-slate-300 dark:border-slate-700 rounded-md">
              选中左栏的方法论 / 素材后,这里会显示引用细节
            </div>
          )}
        </aside>
        )}
      </div>
    </div>
  );
}
