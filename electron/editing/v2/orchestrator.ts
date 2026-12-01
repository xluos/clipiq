import type { EditPlan } from "../../../src/types";
import {
  applyBoundaryGuardAndCompile,
  type BoundaryGuardOptions,
} from "./boundary-guard";
import {
  planFreeformClips,
  planStoryStructure,
  type PlannerCallOptions,
} from "./freeform-planner";
import {
  analyzeMaterialsBatch,
  type AnalyzeMaterialsBatchOptions,
} from "./material-analyzer";
import {
  packageSourceMedia,
  type PackageMediaOptions,
} from "./media-packager";
import type {
  EditingPlaybook,
  ModelStageClient,
  PackagedMedia,
  PreparedBgmContext,
  RoughCutSourceVideo,
  RoughCutV2ProgressEvent,
  RoughCutV2Result,
  RoughCutV2Stage,
  RoughCutV2StageMetrics,
} from "./types";
import { addUsage, throwIfAborted, zeroUsage } from "./types";

export type RunRoughCutV2Input = {
  planId: string;
  sessionId: string;
  goal: string;
  videos: RoughCutSourceVideo[];
  stylePreset?: string;
  targetDurationSec?: number;
  extraInstructions?: string;
  canvas?: EditPlan["canvas"];
  playbook?: EditingPlaybook;
  bgm?: PreparedBgmContext;
};

export type RunRoughCutV2Options = {
  /** Fast multimodal model client for Stage 2 per-video understanding. */
  flashClient: ModelStageClient;
  /** Strong reasoning/planning model client for Stage 3a + 3b. Defaults to flashClient if omitted. */
  strongClient?: ModelStageClient;
  cacheDir?: string;
  packagingConcurrency?: number;
  understandingConcurrency?: number;
  packagingOptions?: Omit<PackageMediaOptions, "capabilities" | "cacheDir" | "signal">;
  understandingOptions?: Omit<AnalyzeMaterialsBatchOptions, "cacheDir" | "signal" | "onProgress" | "concurrency">;
  structurePlanningOptions?: Omit<PlannerCallOptions, "signal">;
  clipPlanningOptions?: Omit<PlannerCallOptions, "signal">;
  boundaryGuardOptions?: Omit<
    BoundaryGuardOptions,
    | "planId"
    | "sessionId"
    | "canvas"
    | "goal"
    | "targetDurationSec"
    | "plannerProvider"
    | "plannerModel"
    | "storyStructure"
    | "materials"
    | "playbook"
    | "bgm"
  >;
  signal?: AbortSignal;
  onProgress?: (event: RoughCutV2ProgressEvent) => void;
};

function emptyStageMetrics(): RoughCutV2StageMetrics {
  return {
    durationMs: 0,
    itemCount: 0,
    cacheHits: 0,
    usage: zeroUsage(),
  };
}

async function runPackagingStage(
  videos: RoughCutSourceVideo[],
  flashClient: ModelStageClient,
  options: RunRoughCutV2Options,
): Promise<{
  packagedByVideoId: Map<string, PackagedMedia>;
  metrics: RoughCutV2StageMetrics;
}> {
  throwIfAborted(options.signal);
  const startedAt = Date.now();
  const total = videos.length;
  const packagedByVideoId = new Map<string, PackagedMedia>();
  let cacheHits = 0;
  let completed = 0;
  let nextIndex = 0;

  if (total === 0) {
    return { packagedByVideoId, metrics: emptyStageMetrics() };
  }

  const concurrency = Math.max(1, Math.min(total, options.packagingConcurrency ?? 4));
  const cacheDir = options.cacheDir ? `${options.cacheDir}/media-packages` : undefined;

  async function worker(): Promise<void> {
    while (true) {
      throwIfAborted(options.signal);
      const index = nextIndex;
      if (index >= total) return;
      nextIndex += 1;

      const video = videos[index];
      const packaged = await packageSourceMedia(video, {
        ...options.packagingOptions,
        capabilities: flashClient.capabilities,
        ...(cacheDir ? { cacheDir } : {}),
        ...(options.signal ? { signal: options.signal } : {}),
      });
      packagedByVideoId.set(video.videoId, packaged);
      if (packaged.fromCache) cacheHits += 1;
      completed += 1;
      options.onProgress?.({
        stage: "packaging",
        completed,
        total,
        videoId: video.videoId,
        elapsedMs: Date.now() - startedAt,
        message: packaged.fromCache
          ? `命中缓存：${video.title}`
          : `已打包素材：${video.title} (${packaged.mode})`,
      });
    }
  }

  await Promise.all(Array.from({ length: concurrency }, () => worker()));

  return {
    packagedByVideoId,
    metrics: {
      durationMs: Date.now() - startedAt,
      itemCount: total,
      cacheHits,
      usage: zeroUsage(),
    },
  };
}

export async function runRoughCutV2(
  input: RunRoughCutV2Input,
  options: RunRoughCutV2Options,
): Promise<RoughCutV2Result> {
  throwIfAborted(options.signal);
  const pipelineStartedAt = Date.now();
  const flashClient = options.flashClient;
  const strongClient = options.strongClient || flashClient;
  const bgmBpm = input.bgm?.beatAnalysis?.bpm;

  const stages: Record<RoughCutV2Stage, RoughCutV2StageMetrics> = {
    packaging: emptyStageMetrics(),
    understanding: emptyStageMetrics(),
    structure_planning: emptyStageMetrics(),
    clip_planning: emptyStageMetrics(),
    boundary_guard: emptyStageMetrics(),
  };

  // Stage 1: Lightweight media packaging
  options.onProgress?.({
    stage: "packaging",
    completed: 0,
    total: input.videos.length,
    message: `正在准备 ${input.videos.length} 条素材的视觉输入...`,
  });
  const packagingResult = await runPackagingStage(input.videos, flashClient, options);
  stages.packaging = packagingResult.metrics;

  // Stage 2: High-concurrency multimodal understanding (with cinematography + audio roles)
  throwIfAborted(options.signal);
  const understandingStartedAt = Date.now();
  options.onProgress?.({
    stage: "understanding",
    completed: 0,
    total: input.videos.length,
    message: `正在并发理解 ${input.videos.length} 条素材与镜头景别...`,
  });
  const understandingResult = await analyzeMaterialsBatch(
    input.videos,
    packagingResult.packagedByVideoId,
    flashClient,
    {
      ...options.understandingOptions,
      goalHint: input.goal,
      ...(options.cacheDir ? { cacheDir: `${options.cacheDir}/material-understanding` } : {}),
      ...(options.understandingConcurrency != null
        ? { concurrency: options.understandingConcurrency }
        : {}),
      ...(options.signal ? { signal: options.signal } : {}),
      onProgress: (ev) => {
        options.onProgress?.({
          stage: "understanding",
          completed: ev.completed,
          total: ev.total,
          videoId: ev.videoId,
          elapsedMs: Date.now() - understandingStartedAt,
          message: ev.fromCache
            ? `已复用素材理解缓存 (${ev.completed}/${ev.total})`
            : `已完成素材理解 (${ev.completed}/${ev.total})`,
        });
      },
    },
  );
  stages.understanding = {
    durationMs: understandingResult.durationMs,
    itemCount: understandingResult.materials.length,
    cacheHits: understandingResult.cacheHits,
    usage: understandingResult.usage,
  };

  // Stage 3a: Global material selection, scene-cluster dedup & non-linear story structure
  throwIfAborted(options.signal);
  const structureStartedAt = Date.now();
  options.onProgress?.({
    stage: "structure_planning",
    completed: 0,
    total: 1,
    message: `正在基于全部 ${understandingResult.materials.length} 条素材规划非线性结构...`,
  });
  const structureResult = await planStoryStructure(
    {
      materials: understandingResult.materials,
      goal: input.goal,
      stylePreset: input.stylePreset,
      targetDurationSec: input.targetDurationSec,
      extraInstructions: input.extraInstructions,
      playbook: input.playbook,
      ...(bgmBpm ? { bgmBpm } : {}),
    },
    strongClient,
    {
      ...options.structurePlanningOptions,
      ...(options.signal ? { signal: options.signal } : {}),
    },
  );
  stages.structure_planning = {
    durationMs: Date.now() - structureStartedAt,
    itemCount: structureResult.structure.selectedVideoIds.length,
    cacheHits: 0,
    usage: structureResult.usage,
  };
  options.onProgress?.({
    stage: "structure_planning",
    completed: 1,
    total: 1,
    elapsedMs: stages.structure_planning.durationMs,
    message: `已选定 ${structureResult.structure.selectedVideoIds.length} 条素材，共 ${structureResult.structure.chapters.length} 个章节`,
  });

  // Stage 3b: Freeform clip selection, rhythm & B-roll / transition authoring
  throwIfAborted(options.signal);
  const clipStartedAt = Date.now();
  options.onProgress?.({
    stage: "clip_planning",
    completed: 0,
    total: 1,
    message: "正在编排自由入出点、景别节奏、B-roll 与包装转场...",
  });
  const clipPlanResult = await planFreeformClips(
    {
      storyStructure: structureResult.structure,
      materials: understandingResult.materials,
      sources: input.videos,
      goal: input.goal,
      stylePreset: input.stylePreset,
      targetDurationSec: input.targetDurationSec,
      extraInstructions: input.extraInstructions,
      playbook: input.playbook,
      ...(bgmBpm ? { bgmBpm } : {}),
    },
    strongClient,
    {
      ...options.clipPlanningOptions,
      ...(options.signal ? { signal: options.signal } : {}),
    },
  );
  stages.clip_planning = {
    durationMs: Date.now() - clipStartedAt,
    itemCount: clipPlanResult.draft.selections.length,
    cacheHits: 0,
    usage: clipPlanResult.usage,
  };
  options.onProgress?.({
    stage: "clip_planning",
    completed: 1,
    total: 1,
    elapsedMs: stages.clip_planning.durationMs,
    message: `已生成 ${clipPlanResult.draft.selections.length} 个粗剪片段方案`,
  });

  // Stage 3c: Deterministic boundary guard + Craft Engine + EditPlan compilation
  throwIfAborted(options.signal);
  const guardStartedAt = Date.now();
  options.onProgress?.({
    stage: "boundary_guard",
    completed: 0,
    total: 1,
    message: "正在执行语音保护、剪辑技法注入、鼓点吸附与多轨编译...",
  });
  const guardResult = applyBoundaryGuardAndCompile(clipPlanResult.draft, input.videos, {
    ...options.boundaryGuardOptions,
    planId: input.planId,
    sessionId: input.sessionId,
    canvas: input.canvas,
    goal: input.goal,
    targetDurationSec: input.targetDurationSec,
    plannerProvider: strongClient.providerId,
    plannerModel: strongClient.model,
    storyStructure: structureResult.structure,
    materials: understandingResult.materials,
    playbook: input.playbook,
    bgm: input.bgm,
  });
  stages.boundary_guard = {
    durationMs: Date.now() - guardStartedAt,
    itemCount: guardResult.clips.length,
    cacheHits: 0,
    usage: zeroUsage(),
  };
  options.onProgress?.({
    stage: "boundary_guard",
    completed: 1,
    total: 1,
    elapsedMs: stages.boundary_guard.durationMs,
    message: `粗剪时间线已生成（${guardResult.clips.length} 段，总时长 ${(guardResult.plan.actualDurationUs / 1_000_000).toFixed(1)}s）`,
  });

  const totalUsage = zeroUsage();
  for (const stageMetrics of Object.values(stages)) {
    addUsage(totalUsage, stageMetrics.usage);
  }

  return {
    plan: guardResult.plan,
    materials: understandingResult.materials,
    storyStructure: structureResult.structure,
    draft: clipPlanResult.draft,
    adjustments: guardResult.adjustments,
    metrics: {
      totalDurationMs: Date.now() - pipelineStartedAt,
      stages,
      totalUsage,
    },
  };
}
