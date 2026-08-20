import type {
  EditPlanPreview,
  InspectedVideo,
  SelectedVideoDirectory,
} from "../electron-api";
import type {
  AutoRoughCutRunSummary,
  AutoRoughCutVariantRun,
  EditPlan,
  Shot,
  StudioSession,
  Video,
} from "../types";
import type { UnderstandingProgressEvent } from "../electron-api";
import { ensureVideoUnderstood } from "./video-understanding-service";

export type AutoRoughCutSettings = {
  mode?: "auto" | "advanced";
  goal?: string;
  targetDurationSec?: number;
  canvas?: EditPlan["canvas"];
  variantCount?: 2 | 3;
  pipelineId?: string;
  targetScore?: number;
  maxRounds?: number;
};

export type AutoRoughCutProgress = {
  stage: "import" | "analysis" | "planning" | "critic" | "render" | "done";
  current: number;
  total: number;
  message: string;
  itemProgress?: number;
};

type GenerateEditPlanResult = {
  ok: true;
  plan: EditPlan;
  plans: EditPlan[];
  durationMode?: "auto" | "manual";
  recommendedTargetDurationSec?: number;
};

type IterateEditPlanResult = {
  ok: true;
  run: {
    id: string;
    initialPlanId: string;
    bestPlanId: string;
    status: "passed" | "converged" | "limit_reached";
    iterations: Array<{ round: number }>;
  };
  bestPlan: EditPlan;
  bestReview: {
    overallScore: number;
  } | null;
};

export type AutoRoughCutApi = {
  listVideos(filter?: Record<string, unknown>): Promise<Video[]>;
  inspectVideoPath(filePath: string): Promise<InspectedVideo>;
  upsertVideo(video: Video): Promise<{ ok: true }>;
  listShots(videoId?: string): Promise<Shot[]>;
  getVideoUnderstanding: import("./video-understanding-service").SharedVideoUnderstandingApi["getVideoUnderstanding"];
  ensureVideoUnderstanding: import("./video-understanding-service").SharedVideoUnderstandingApi["ensureVideoUnderstanding"];
  upsertSession(session: StudioSession): Promise<{ ok: true }>;
  generateEditPlan(payload: {
    sessionId: string;
    goal: string;
    targetDurationSec?: number;
    durationMode?: "auto" | "manual";
    minimumUsefulContentRecall?: number;
    maximumCandidates?: number;
    videoIds: string[];
    canvas: EditPlan["canvas"];
    variantCount: 2 | 3;
  }): Promise<GenerateEditPlanResult>;
  iterateEditPlan(payload: {
    planId: string;
    maxRounds: number;
    targetScore: number;
    minimumUsefulContentRecall?: number;
  }): Promise<IterateEditPlanResult>;
  renderEditPlanPreview(payload: {
    planId: string;
    subtitleMode: "burn";
  }): Promise<{ ok: true; preview: EditPlanPreview }>;
  activateEditPlan(payload: {
    sessionId: string;
    planId: string;
  }): Promise<{ ok: true; plan: EditPlan }>;
  onUnderstandingProgress?(
    callback: (event: UnderstandingProgressEvent) => void,
  ): () => void;
};

export type AutoRoughCutResult = {
  session: StudioSession;
  videos: Video[];
  plans: EditPlan[];
  summary: AutoRoughCutRunSummary;
};

type RunOptions = {
  onProgress?: (progress: AutoRoughCutProgress) => void;
  now?: () => number;
  createId?: () => string;
};

const ANALYSIS_CONCURRENCY = 2;
const VARIANT_CONCURRENCY = 2;

function normalizedLocalPath(value: string | undefined): string {
  return String(value || "")
    .normalize("NFKC")
    .replaceAll("\\", "/")
    .toLocaleLowerCase("en-US");
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function automaticCanvas(videos: Video[]): EditPlan["canvas"] {
  const durationByOrientation = videos.reduce(
    (totals, video) => {
      const durationSec = Math.max(0, Number(video.durationSec) || 0);
      if (video.orientation === "portrait") totals.portrait += durationSec;
      else totals.landscape += durationSec;
      return totals;
    },
    { landscape: 0, portrait: 0 },
  );
  return durationByOrientation.portrait > durationByOrientation.landscape
    ? { width: 1080, height: 1920, fps: 25 }
    : { width: 1920, height: 1080, fps: 25 };
}

export function resolveAutoRoughCutSettings(
  selection: SelectedVideoDirectory,
  videos: Video[],
  settings: AutoRoughCutSettings,
): {
  mode: "auto" | "advanced";
  goal: string;
  targetDurationSec?: number;
  canvas: EditPlan["canvas"];
  variantCount: 2 | 3;
} {
  const mode = settings.mode || "advanced";
  if (mode === "auto") {
    return {
      mode,
      goal: "",
      canvas: automaticCanvas(videos),
      variantCount: selection.files.length >= 40 ? 3 : 2,
    };
  }
  const goal = String(settings.goal || "").trim();
  const targetDurationSec = Number(settings.targetDurationSec);
  if (!goal) throw new Error("请先填写剪辑目标");
  if (!(Number.isFinite(targetDurationSec) && targetDurationSec > 0)) {
    throw new Error("请设置有效的目标时长");
  }
  return {
    mode,
    goal,
    targetDurationSec,
    canvas: settings.canvas || { width: 1920, height: 1080, fps: 25 },
    variantCount: settings.variantCount || 2,
  };
}

function createImportedVideo(
  entry: SelectedVideoDirectory["files"][number],
  inspected: InspectedVideo,
  existing: Video | undefined,
  nowIso: string,
): Video {
  return {
    ...(existing || {}),
    id: existing?.id || entry.videoId,
    title: inspected.filename || entry.filename,
    sourceType: "local",
    localPath: entry.filePath,
    durationSec: inspected.durationSec,
    width: inspected.width,
    height: inspected.height,
    orientation: inspected.orientation,
    videoRole: "asset",
    status: existing?.status === "completed" ? "completed" : "ready",
    tags: existing?.tags || [],
    createdAt: existing?.createdAt || nowIso,
    updatedAt: nowIso,
  };
}

export async function runAutoRoughCutWorkflow(
  api: AutoRoughCutApi,
  selection: SelectedVideoDirectory,
  settings: AutoRoughCutSettings,
  options: RunOptions = {},
): Promise<AutoRoughCutResult> {
  const now = options.now || Date.now;
  const createId = options.createId || (() => crypto.randomUUID());
  const startedAtMs = now();
  const startedAt = new Date(startedAtMs).toISOString();
  const stageDurationMs: AutoRoughCutRunSummary["stageDurationMs"] = {
    import: 0,
    analysis: 0,
    planning: 0,
    critic: 0,
    render: 0,
  };
  const progress = (
    stage: AutoRoughCutProgress["stage"],
    current: number,
    total: number,
    message: string,
  ) => options.onProgress?.({ stage, current, total, message });

  if (selection.files.length === 0) {
    throw new Error("所选目录没有可用视频素材");
  }

  let stageStartedAt = now();
  const existingVideos = await api.listVideos({});
  const existingByPath = new Map(
    existingVideos
      .filter((video) => video.localPath)
      .map((video) => [normalizedLocalPath(video.localPath), video]),
  );
  const importedVideos: Video[] = [];

  for (let index = 0; index < selection.files.length; index += 1) {
    const entry = selection.files[index];
    progress(
      "import",
      index + 1,
      selection.files.length,
      `读取素材 ${index + 1}/${selection.files.length} · ${entry.filename}`,
    );
    const existing = existingByPath.get(normalizedLocalPath(entry.filePath));
    let inspected: InspectedVideo;
    if (
      existing
      && existing.durationSec > 0
      && existing.width > 0
      && existing.height > 0
    ) {
      inspected = {
        filePath: entry.filePath,
        mediaUrl: existing.playUrl || entry.filePath,
        filename: existing.title || entry.filename,
        durationSec: existing.durationSec,
        width: existing.width,
        height: existing.height,
        orientation: existing.orientation,
        hasAudio: true,
      };
    } else {
      inspected = await api.inspectVideoPath(entry.filePath);
    }
    const video = createImportedVideo(
      entry,
      inspected,
      existing,
      new Date(now()).toISOString(),
    );
    await api.upsertVideo(video);
    importedVideos.push(video);
  }
  stageDurationMs.import = now() - stageStartedAt;

  stageStartedAt = now();
  let analyzedFileCount = 0;
  let reusedAnalysisCount = 0;
  let nextAnalysisIndex = 0;
  const analyzeNext = async (): Promise<void> => {
    while (nextAnalysisIndex < importedVideos.length) {
      const index = nextAnalysisIndex;
      nextAnalysisIndex += 1;
      let video = importedVideos[index];
      const ensured = await ensureVideoUnderstood(api, video.id, {
        level: "editing",
        onProgress: (event) => {
          const detail = [event.capability, event.message]
            .map((value) => String(value || "").trim())
            .filter(Boolean)
            .join(" · ");
          options.onProgress?.({
            stage: "analysis",
            current: index + 1,
            total: importedVideos.length,
            message: `准备剪辑证据 ${index + 1}/${importedVideos.length} · ${video.title}`
              + (detail ? ` · ${detail}` : ""),
            itemProgress: Math.max(0, Math.min(100, (Number(event.progress) || 0) * 100)),
          });
        },
      });
      if (ensured.reused) {
        reusedAnalysisCount += 1;
        progress(
          "analysis",
          analyzedFileCount + reusedAnalysisCount,
          importedVideos.length,
          `复用理解结果 · ${video.title}`,
        );
        continue;
      }
      analyzedFileCount += 1;
      progress(
        "analysis",
        analyzedFileCount + reusedAnalysisCount,
        importedVideos.length,
        `剪辑证据就绪 · ${video.title}`,
      );
      video = {
        ...video,
        updatedAt: new Date(now()).toISOString(),
      };
      importedVideos[index] = video;
    }
  };
  await Promise.all(
    Array.from(
      { length: Math.min(ANALYSIS_CONCURRENCY, importedVideos.length) },
      () => analyzeNext(),
    ),
  );
  // analyzeVideo persists the canonical video row, including the semantic title,
  // thumbnail and analysis status produced by the main process. Re-read that row
  // instead of writing the pre-analysis import object back over it.
  const persistedVideos = await api.listVideos({});
  const persistedById = new Map(
    persistedVideos.map((video) => [video.id, video]),
  );
  for (let index = 0; index < importedVideos.length; index += 1) {
    const persisted = persistedById.get(importedVideos[index].id);
    if (persisted) importedVideos[index] = persisted;
  }
  stageDurationMs.analysis = now() - stageStartedAt;

  const resolved = resolveAutoRoughCutSettings(
    selection,
    importedVideos,
    settings,
  );
  const goal = resolved.goal;
  const sessionId = `studio-auto-${createId()}`;
  const session: StudioSession = {
    id: sessionId,
    goal,
    ...(resolved.targetDurationSec == null
      ? {}
      : { targetDurationSec: resolved.targetDurationSec }),
    canvas: resolved.canvas,
    usedAssetIds: importedVideos.map((video) => video.id),
    output: { kind: "draft" },
    createdAt: new Date(now()).toISOString(),
    updatedAt: new Date(now()).toISOString(),
  };
  await api.upsertSession(session);

  stageStartedAt = now();
  progress("planning", 0, resolved.variantCount, "筛选素材并生成粗剪方案");
  const generated = await api.generateEditPlan({
    sessionId,
    goal,
    ...(resolved.targetDurationSec == null
      ? {}
      : { targetDurationSec: resolved.targetDurationSec }),
    durationMode: resolved.mode === "auto" ? "auto" : "manual",
    ...(resolved.mode === "auto"
      ? {
        maximumCandidates: selection.files.length >= 40 ? 400 : 200,
      }
      : {}),
    videoIds: importedVideos.map((video) => video.id),
    canvas: resolved.canvas,
    variantCount: resolved.variantCount,
  });
  const sourcePlans = (generated.plans?.length
    ? generated.plans
    : [generated.plan]
  ).slice(0, resolved.variantCount);
  if (sourcePlans.length < resolved.variantCount) {
    throw new Error(
      `只生成了 ${sourcePlans.length} 个方案，目标为 ${resolved.variantCount} 个`,
    );
  }
  stageDurationMs.planning = now() - stageStartedAt;

  const variantRuns: AutoRoughCutVariantRun[] = new Array(sourcePlans.length);
  const finalPlans: EditPlan[] = new Array(sourcePlans.length);
  let nextVariantIndex = 0;
  const processNextVariant = async (): Promise<void> => {
    while (nextVariantIndex < sourcePlans.length) {
      const index = nextVariantIndex;
      nextVariantIndex += 1;
    const sourcePlan = sourcePlans[index];
    let finalPlan = sourcePlan;
    let criticStatus: AutoRoughCutVariantRun["criticStatus"] = "failed";
    let criticScore: number | undefined;
    let rounds = 0;
    let criticError: string | undefined;

    const criticStartedAt = now();
    progress(
      "critic",
      index + 1,
      sourcePlans.length,
      `审片并修订 ${index + 1}/${sourcePlans.length}`,
    );
    try {
      const iteration = await api.iterateEditPlan({
        planId: sourcePlan.id,
        maxRounds: settings.maxRounds || 3,
        targetScore: settings.targetScore || 85,
      });
      finalPlan = iteration.bestPlan;
      criticStatus = iteration.run.status;
      criticScore = iteration.bestReview?.overallScore;
      rounds = iteration.run.iterations.length;
    } catch (error) {
      criticError = errorMessage(error);
    }
    stageDurationMs.critic += now() - criticStartedAt;

    const renderStartedAt = now();
    progress(
      "render",
      index + 1,
      sourcePlans.length,
      `渲染预览 ${index + 1}/${sourcePlans.length}`,
    );
    let preview: EditPlanPreview | undefined;
    let renderError: string | undefined;
    try {
      preview = (
        await api.renderEditPlanPreview({
          planId: finalPlan.id,
          subtitleMode: "burn",
        })
      ).preview;
    } catch (error) {
      renderError = errorMessage(error);
    }
    stageDurationMs.render += now() - renderStartedAt;
    finalPlans[index] = finalPlan;
    variantRuns[index] = {
      sourcePlanId: sourcePlan.id,
      finalPlanId: finalPlan.id,
      variantKey:
        finalPlan.provenance.variant?.key
        || sourcePlan.provenance.variant?.key,
      variantLabel:
        finalPlan.provenance.variant?.label
        || sourcePlan.provenance.variant?.label,
      criticStatus,
      criticScore,
      rounds,
      preview,
      error: [criticError, renderError].filter(Boolean).join("；") || undefined,
    };
    }
  };
  await Promise.all(Array.from(
    { length: Math.min(VARIANT_CONCURRENCY, sourcePlans.length) },
    () => processNextVariant(),
  ));

  const playableCount = variantRuns.filter((variant) => variant.preview).length;
  if (playableCount < resolved.variantCount) {
    throw new Error(
      `只完成了 ${playableCount}/${resolved.variantCount} 个可播放预览`,
    );
  }

  await api.activateEditPlan({
    sessionId,
    planId: finalPlans[0].id,
  });
  const completedAtMs = now();
  const summary: AutoRoughCutRunSummary = {
    version: 1,
    directoryPath: selection.directoryPath,
    goal: finalPlans[0].provenance.goal,
    mode: resolved.mode,
    targetDurationSec: finalPlans[0].targetDurationUs / 1_000_000,
    canvas: resolved.canvas,
    selectedFileCount: selection.files.length,
    analyzedFileCount,
    reusedAnalysisCount,
    excludedHoldoutFiles: selection.excludedHoldoutFiles.map(
      (entry) => entry.filename,
    ),
    startedAt,
    completedAt: new Date(completedAtMs).toISOString(),
    totalDurationMs: completedAtMs - startedAtMs,
    stageDurationMs,
    variants: variantRuns,
  };
  const completedSession: StudioSession = {
    ...session,
    goal: summary.goal,
    targetDurationSec: summary.targetDurationSec,
    canvas: summary.canvas,
    currentEditPlanId: finalPlans[0].id,
    output: {
      kind: "draft",
      autoRoughCutRun: summary,
    },
    updatedAt: summary.completedAt,
  };
  await api.upsertSession(completedSession);
  progress("done", finalPlans.length, finalPlans.length, "自动粗剪完成");
  return {
    session: completedSession,
    videos: importedVideos,
    plans: finalPlans,
    summary,
  };
}
