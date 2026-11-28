import { createHash, randomUUID } from "node:crypto";
import fsSync from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import type {
  AnalysisEvidenceQualityReport,
  EditPlan,
  EditPlanCreativeBrief,
  MaterialAudit,
  PersonAppearance,
  Shot,
  ShotTranscriptSegment,
  SpeakerTrack,
  StudioSession,
  UsefulContentInventory,
  Video,
} from "../../src/types";
import {
  createCompleteJsonFn,
  listProviderPresets,
  resolveAdapter,
  type ProviderConfig,
} from "../providers";
import {
  runRoughCutV2,
  type ModelStageClient,
  type RoughCutSourceVideo,
  type RoughCutV2ProgressEvent,
  type RoughCutV2Result,
} from "../editing/v2";

type IpcRegistrar = {
  handle: (channel: string, listener: (...args: any[]) => unknown) => void;
};

type SlotAssignmentLike = {
  providerId?: string;
  modelId?: string;
  enableThinking?: boolean;
};

type ModelEntryLike = {
  id: string;
  contextSize?: number;
  maxOutputTokens?: number;
  temperature?: number;
  isThinking?: boolean;
};

type ProviderRecordLike = {
  id: string;
  name?: string;
  adapterId?: string;
  source?: string;
  baseUrl?: string;
  apiKeyRef?: string;
  apiKey?: string;
  endpointType?: string;
  inputMode?: string;
  contextSize?: number;
  maxOutputTokens?: number;
  temperature?: number;
  models?: ModelEntryLike[];
  model?: string;
};

export type AppConfigLike = {
  providers?: ProviderRecordLike[];
  taskSlots?: Record<string, SlotAssignmentLike | null | undefined>;
  audioSlot?: SlotAssignmentLike | null;
  preferLocalOffline?: boolean;
};

export type GenerateEditPlanV2Payload = {
  sessionId: string;
  goal?: string;
  stylePreset?: string;
  extraInstructions?: string;
  targetDurationSec?: number;
  durationMode?: "auto" | "manual";
  videoIds?: string[];
  methodologyIds?: string[];
  canvas?: EditPlan["canvas"];
  variantCount?: 1 | 2 | 3;
  engine?: "v2" | "legacy";
};

export type RoughCutV2HandlerDeps = {
  getStudioSessionRepository: () => {
    get: (id: string) => StudioSession | null;
    upsert: (patch: Partial<StudioSession> & { id: string }) => unknown;
  };
  getVideoRepository: () => {
    list: (filter?: Record<string, unknown>) => Video[];
  };
  getShotRepository: () => {
    list: () => Shot[];
  };
  getIdentityRepository: () => {
    listAppearances: () => PersonAppearance[];
    listSpeakerTracks: () => SpeakerTrack[];
  };
  getEditPlanRepository: () => {
    save: (plan: EditPlan) => unknown;
  };
  readConfig: () => AppConfigLike;
  commandPath: (bin: string) => Promise<string | null>;
  getVideoDir: (videoId: string) => string;
  getUserDataPath: () => string;
  ensureLightweightTranscript?: (input: {
    video: Video;
    signal?: AbortSignal;
  }) => Promise<ShotTranscriptSegment[]>;
  broadcastProgress?: (event: {
    sessionId: string;
    planId?: string;
    stage: string;
    progress: number;
    message: string;
    videoId?: string;
  }) => void;
  log?: {
    info: (scope: string, message: string) => void;
    warn: (scope: string, message: string) => void;
  };
  signal?: AbortSignal;
};

const VARIANT_DIRECTIONS: ReadonlyArray<{
  key: "balanced" | "pace" | "character";
  label: string;
  description: string;
  instruction: string;
}> = [
  {
    key: "balanced",
    label: "叙事均衡",
    description: "兼顾主线完整、信息密度与自然节奏",
    instruction: "",
  },
  {
    key: "pace",
    label: "节奏优先",
    description: "更紧凑明快，强化高光密度与画面推进",
    instruction: "请采用更紧凑明快的剪辑节奏，优先高光片段与画面推进，精简铺垫。",
  },
  {
    key: "character",
    label: "表达沉浸",
    description: "优先保留完整讲述与情绪呼吸感",
    instruction: "请优先保留完整的人物讲述、关键对白与情绪铺垫，节奏更舒展沉浸。",
  },
];

export function registerRoughCutV2ProviderHandlers({
  ipcMain,
}: {
  ipcMain: IpcRegistrar;
}): void {
  ipcMain.handle("providers:listPresets", async () => listProviderPresets());
}

function shapeProviderFromSlot(
  config: AppConfigLike,
  slotKey: string,
): ProviderConfig | null {
  const slot = config?.taskSlots?.[slotKey];
  if (!slot?.providerId || !slot?.modelId) return null;
  const provider = config.providers?.find((item) => item.id === slot.providerId);
  if (!provider) return null;
  const model = provider.models?.find((item) => item.id === slot.modelId);
  const modelId = model?.id || slot.modelId;
  if (!modelId) return null;

  const isLocal = provider.source === "local_llama" || provider.adapterId === "local_llama";
  return {
    id: provider.id,
    name: provider.name,
    adapterId: provider.adapterId,
    source: provider.source,
    baseUrl: isLocal ? "http://127.0.0.1:0/v1" : provider.baseUrl,
    apiKeyRef: isLocal ? "local" : provider.apiKeyRef,
    apiKey: isLocal ? "local" : (provider.apiKey || provider.apiKeyRef),
    endpointType: provider.endpointType,
    inputMode: provider.inputMode,
    model: modelId,
    contextSize: model?.contextSize ?? provider.contextSize,
    maxOutputTokens: model?.maxOutputTokens ?? provider.maxOutputTokens,
    temperature: model?.temperature ?? provider.temperature,
    enableThinking: slot.enableThinking === true,
  };
}

function isLocalProviderConfig(provider: ProviderConfig | null | undefined): boolean {
  return Boolean(
    provider
    && (provider.source === "local_llama"
      || provider.adapterId === "local_llama"
      || provider.endpointType === "local_llama_server"),
  );
}

function isUsableProviderConfig(provider: ProviderConfig | null | undefined): provider is ProviderConfig & { model: string } {
  if (!provider || !provider.model) return false;
  if (isLocalProviderConfig(provider)) return true;
  return Boolean(provider.baseUrl && (provider.apiKey || provider.apiKeyRef));
}

function firstFallbackRemoteProvider(config: AppConfigLike): ProviderConfig | null {
  for (const provider of config.providers || []) {
    if (provider.source === "local_llama" || provider.source === "local_whisper") continue;
    if (!provider.baseUrl || !(provider.apiKey || provider.apiKeyRef)) continue;
    const modelId = provider.model || provider.models?.[0]?.id;
    if (!modelId) continue;
    return {
      id: provider.id,
      name: provider.name,
      adapterId: provider.adapterId,
      source: provider.source || "remote",
      baseUrl: provider.baseUrl,
      apiKeyRef: provider.apiKeyRef,
      apiKey: provider.apiKey || provider.apiKeyRef,
      endpointType: provider.endpointType,
      inputMode: provider.inputMode,
      model: modelId,
      contextSize: provider.models?.[0]?.contextSize ?? provider.contextSize,
      maxOutputTokens: provider.models?.[0]?.maxOutputTokens ?? provider.maxOutputTokens,
      temperature: provider.models?.[0]?.temperature ?? provider.temperature,
    };
  }
  return null;
}

function buildStageClient(providerConfig: ProviderConfig & { model: string }): ModelStageClient {
  const adapter = resolveAdapter(providerConfig);
  const capabilities = adapter.getCapabilities(providerConfig.model, providerConfig);
  const completeJson = createCompleteJsonFn(providerConfig);
  return {
    providerId: String(adapter.id),
    providerLabel: providerConfig.name || adapter.label,
    model: providerConfig.model,
    capabilities,
    completeJson,
  };
}

export function resolveRoughCutV2Clients(config: AppConfigLike): {
  flashClient: ModelStageClient;
  strongClient: ModelStageClient;
} | null {
  const preferLocalOffline = config.preferLocalOffline === true;
  const slotSimpleVision = shapeProviderFromSlot(config, "simple_vision");
  const slotComplexVision = shapeProviderFromSlot(config, "complex_vision");
  const slotMediumVision = shapeProviderFromSlot(config, "medium_vision");
  const slotComplexText = shapeProviderFromSlot(config, "complex_text");
  const slotMediumText = shapeProviderFromSlot(config, "medium_text");
  const fallbackRemote = firstFallbackRemoteProvider(config);

  const pickFirst = (
    candidates: Array<ProviderConfig | null>,
    predicate: (p: ProviderConfig) => boolean,
  ): (ProviderConfig & { model: string }) | null => {
    for (const item of candidates) {
      if (isUsableProviderConfig(item) && predicate(item)) return item;
    }
    return null;
  };

  const visionPool = [slotSimpleVision, slotComplexVision, slotMediumVision, fallbackRemote];
  const textPool = [slotComplexText, slotComplexVision, slotMediumText, slotSimpleVision, fallbackRemote];

  const flashConfig = preferLocalOffline
    ? (pickFirst(visionPool, isLocalProviderConfig) || pickFirst(visionPool, () => true))
    : (pickFirst(visionPool, (p) => !isLocalProviderConfig(p)) || pickFirst(visionPool, () => true));

  const strongConfig = preferLocalOffline
    ? (pickFirst(textPool, isLocalProviderConfig) || pickFirst(textPool, () => true))
    : (pickFirst(textPool, (p) => !isLocalProviderConfig(p)) || pickFirst(textPool, () => true));

  if (!flashConfig || !strongConfig) return null;
  return {
    flashClient: buildStageClient(flashConfig),
    strongClient: buildStageClient(strongConfig),
  };
}

export function canUseRoughCutV2(config: AppConfigLike): boolean {
  return resolveRoughCutV2Clients(config) !== null;
}

async function readCachedTranscriptSegments(
  videoDir: string,
  shots: Shot[],
): Promise<ShotTranscriptSegment[]> {
  const transcriptPath = path.join(videoDir, "artifacts", "transcript.json");
  try {
    if (fsSync.existsSync(transcriptPath)) {
      const raw = JSON.parse(await fs.readFile(transcriptPath, "utf8")) as {
        segments?: Array<{
          startSec?: number;
          endSec?: number;
          start?: number;
          end?: number;
          text?: string;
          speakerId?: string;
          words?: Array<{
            text?: string;
            startSec?: number;
            endSec?: number;
            start?: number;
            end?: number;
            confidence?: number;
            speakerId?: string;
          }>;
        }>;
      };
      if (Array.isArray(raw?.segments) && raw.segments.length > 0) {
        return raw.segments
          .map((seg) => {
            const startSec = Number(seg.startSec ?? seg.start);
            const endSec = Number(seg.endSec ?? seg.end);
            const text = String(seg.text || "").trim();
            if (!Number.isFinite(startSec) || !Number.isFinite(endSec) || endSec <= startSec || !text) {
              return null;
            }
            const words = Array.isArray(seg.words)
              ? seg.words
                  .map((w) => {
                    const ws = Number(w.startSec ?? w.start);
                    const we = Number(w.endSec ?? w.end);
                    const wt = String(w.text || "").trim();
                    if (!Number.isFinite(ws) || !Number.isFinite(we) || we <= ws || !wt) return null;
                    return {
                      text: wt,
                      startSec: ws,
                      endSec: we,
                      ...(Number.isFinite(w.confidence) ? { confidence: Number(w.confidence) } : {}),
                      ...(w.speakerId ? { speakerId: w.speakerId } : {}),
                    };
                  })
                  .filter((w): w is NonNullable<typeof w> => w !== null)
              : undefined;
            return {
              startSec,
              endSec,
              text,
              ...(seg.speakerId ? { speakerId: seg.speakerId } : {}),
              ...(words && words.length > 0 ? { words } : {}),
            };
          })
          .filter((seg): seg is ShotTranscriptSegment => seg !== null);
      }
    }
  } catch {
    // Fall back to existing shot subtitles
  }

  const fromShots: ShotTranscriptSegment[] = [];
  for (const shot of shots) {
    for (const seg of shot.subtitleSegments || []) {
      if (seg.text?.trim() && seg.endSec > seg.startSec) {
        fromShots.push(seg);
      }
    }
  }
  return fromShots.sort((a, b) => a.startSec - b.startSec || a.endSec - b.endSec);
}

function inferCanvas(videos: Video[], requested?: EditPlan["canvas"]): EditPlan["canvas"] {
  if (requested?.width && requested?.height && requested?.fps) return requested;
  const first = videos[0];
  if (first?.orientation === "portrait" || (first?.height && first?.width && first.height > first.width)) {
    return { width: 1080, height: 1920, fps: 30 };
  }
  if (first?.orientation === "square") {
    return { width: 1080, height: 1080, fps: 30 };
  }
  return { width: 1920, height: 1080, fps: 30 };
}

function stageProgressToPercent(event: RoughCutV2ProgressEvent): number {
  const ratio = event.total > 0 ? Math.min(1, Math.max(0, event.completed / event.total)) : 0;
  switch (event.stage) {
    case "packaging":
      return Math.round(5 + ratio * 25);
    case "understanding":
      return Math.round(30 + ratio * 35);
    case "structure_planning":
      return Math.round(65 + ratio * 15);
    case "clip_planning":
      return Math.round(80 + ratio * 15);
    case "boundary_guard":
      return Math.round(95 + ratio * 5);
    default:
      return 50;
  }
}

function buildCompatibilityArtifacts(
  result: RoughCutV2Result,
  videos: Video[],
  goal: string,
  generatedAt: number,
): {
  creativeBrief: EditPlanCreativeBrief;
  usefulContentInventory: UsefulContentInventory;
  materialAudit: MaterialAudit;
  evidenceQuality: AnalysisEvidenceQualityReport;
} {
  const selectedSet = new Set(result.storyStructure.selectedVideoIds);
  const droppedReasonById = new Map(
    result.storyStructure.droppedMaterials.map((item) => [item.videoId, item.reason]),
  );
  const videoTrack = result.plan.tracks.find((track) => track.kind === "video");
  const clips = videoTrack?.kind === "video" ? videoTrack.items : [];

  const decisions = videos.map((video, chronologyIndex) => {
    const mat = result.materials.find((item) => item.videoId === video.id);
    const matchingClips = clips.filter((clip) => clip.videoId === video.id);
    const included = selectedSet.has(video.id) || matchingClips.length > 0;
    const selectedDurationUs = matchingClips.reduce(
      (sum, clip) => sum + Math.round((clip.sourceOutUs - clip.sourceInUs) / clip.speed),
      0,
    );
    return {
      videoId: video.id,
      chronologyIndex,
      decision: included ? ("included" as const) : ("excluded" as const),
      reason: included
        ? (mat?.summary || "已纳入粗剪主线")
        : (droppedReasonById.get(video.id) || mat?.skipReason || "未纳入本版主线"),
      candidateCount: mat?.segments.length ?? 0,
      usefulCandidateCount: mat?.segments.filter((s) => s.keepRecommended).length ?? 0,
      selectedCandidateIds: matchingClips.map((c) => c.candidateId || c.id),
      selectedDurationUs,
    };
  });

  const includedCount = decisions.filter((d) => d.decision === "included").length;
  const materialAudit: MaterialAudit = {
    version: 1,
    sourceCount: videos.length,
    analyzedSourceCount: result.materials.length,
    assessedSourceCount: result.materials.length,
    includedSourceCount: includedCount,
    excludedSourceCount: videos.length - includedCount,
    completeness: videos.length > 0 ? result.materials.length / videos.length : 1,
    complete: result.materials.length === videos.length,
    decisions,
    createdAt: generatedAt,
  };

  const assessments = result.materials.flatMap((mat) =>
    mat.segments.map((seg) => ({
      candidateId: seg.segmentId,
      videoId: mat.videoId,
      verdict: !mat.usable || seg.kind === "filler"
        ? ("reject" as const)
        : seg.keepRecommended && seg.highlightScore >= 0.75
          ? ("essential" as const)
          : seg.keepRecommended
            ? ("useful" as const)
            : ("filler" as const),
      confidence: seg.highlightScore,
      usefulRangesUs: [{
        startUs: Math.round(seg.startSec * 1_000_000),
        endUs: Math.round(seg.endSec * 1_000_000),
      }],
      narrativeRole: seg.kind,
      reasonCodes: seg.tags,
    })),
  );

  const usefulContentInventory: UsefulContentInventory = {
    version: 1,
    digest: createHash("sha256").update(JSON.stringify(assessments)).digest("hex"),
    goal,
    assessedAt: generatedAt,
    assessments,
  };

  const creativeBrief: EditPlanCreativeBrief = {
    title: result.draft.title || result.storyStructure.theme || goal.slice(0, 40),
    theme: result.storyStructure.theme || goal,
    logline: result.storyStructure.narrativeArc,
    audiencePromise: result.storyStructure.narrativeArc,
    hookStrategy: result.storyStructure.chapters[0]?.purpose || "快速切入主题",
    endingStrategy: result.storyStructure.chapters.at(-1)?.purpose || "自然收束落幕",
    styleKeywords: result.storyStructure.pacingStyle ? [result.storyStructure.pacingStyle] : ["cloud-v2"],
    primaryPersonIds: [],
    editingGoal: goal,
  };

  const totalSegments = result.materials.reduce((sum, m) => sum + m.segments.length, 0);
  const videosWithSpeech = result.materials.filter((m) =>
    m.segments.some((s) => Boolean(s.speechText)),
  ).length;

  const evidenceQuality: AnalysisEvidenceQualityReport = {
    generatedAt,
    videoCount: videos.length,
    shotCount: totalSegments,
    semantic: {
      capability: "segment",
      describedShotCount: totalSegments,
      coverageRatio: 1,
      eventSegmentCount: totalSegments,
      segmentEventCount: totalSegments,
      invalidEventSegmentCount: 0,
      segmentCoverageRatio: 1,
    },
    transcript: {
      capability: videosWithSpeech > 0 ? "segment" : "none",
      segmentCount: videosWithSpeech,
      wordTimedSegmentCount: 0,
      wordTimingCoverageRatio: 0,
      invalidSegmentCount: 0,
      videosWithTranscript: videosWithSpeech,
      shotCoverageRatio: videos.length > 0 ? videosWithSpeech / videos.length : 0,
    },
    identity: {
      capability: "none",
      appearanceCount: 0,
      trustedAppearanceCount: 0,
      unassignedAppearanceCount: 0,
      untrustedAppearanceCount: 0,
      invalidAppearanceCount: 0,
      videosWithTracks: 0,
      crossVideoPersonCount: 0,
    },
    speakers: {
      capability: "none",
      trackCount: 0,
      invalidTrackCount: 0,
      linkedTrackCount: 0,
      speakingEvidenceAppearanceCount: 0,
      videosWithTracks: 0,
    },
    planning: {
      readiness: "ready",
      eligibleCandidateCount: totalSegments,
      rejectedCandidateCount: 0,
      issues: [],
    },
  };

  return { creativeBrief, usefulContentInventory, materialAudit, evidenceQuality };
}

export async function executeGenerateEditPlanV2(
  payload: GenerateEditPlanV2Payload,
  deps: RoughCutV2HandlerDeps,
) {
  const sessionId = String(payload.sessionId || "").trim();
  if (!sessionId) throw new Error("生成粗剪需要 sessionId");
  const session = deps.getStudioSessionRepository().get(sessionId);
  if (!session) throw new Error(`Studio 会话不存在: ${sessionId}`);

  const videoIds = [...new Set(
    (Array.isArray(payload.videoIds) && payload.videoIds.length > 0
      ? payload.videoIds
      : session.usedAssetIds || [])
      .map(String)
      .filter(Boolean),
  )];
  if (videoIds.length === 0) throw new Error("Studio 会话没有选择素材");

  const config = deps.readConfig();
  const clients = resolveRoughCutV2Clients(config);
  if (!clients) {
    throw new Error("未配置可用的云端或本地视觉/推理模型，请先在设置中配置供应商");
  }

  const allVideos = deps.getVideoRepository().list({});
  const videos = allVideos
    .filter((video) => videoIds.includes(video.id))
    .sort((left, right) =>
      String(left.localPath || left.title || left.id)
        .localeCompare(String(right.localPath || right.title || right.id)));

  if (videos.length === 0) throw new Error("所选素材在素材库中不存在");

  const missingPathVideos = videos.filter((video) => {
    const p = video.localPath || video.localFilePath;
    return !p || !fsSync.existsSync(p);
  });
  if (missingPathVideos.length === videos.length) {
    throw new Error("所选素材本地文件均不存在，无法执行粗剪");
  }
  const availableVideos = videos.filter((video) => {
    const p = video.localPath || video.localFilePath;
    return Boolean(p && fsSync.existsSync(p));
  });

  const allShots = deps.getShotRepository().list();
  const allAppearances = deps.getIdentityRepository().listAppearances();
  const allSpeakerTracks = deps.getIdentityRepository().listSpeakerTracks();

  const sourceVideos: RoughCutSourceVideo[] = [];
  for (const video of availableVideos) {
    const sourcePath = (video.localPath || video.localFilePath)!;
    const videoShots = allShots.filter((s) => (s.videoId || s.assetProjectId) === video.id);
    let transcriptSegments = await readCachedTranscriptSegments(
      deps.getVideoDir(video.id),
      videoShots,
    );
    if (transcriptSegments.length === 0 && deps.ensureLightweightTranscript) {
      try {
        transcriptSegments = await deps.ensureLightweightTranscript({
          video,
          signal: deps.signal,
        });
      } catch (error) {
        deps.log?.warn(
          "roughcut-v2:asr",
          `跳过 ${video.id} 轻量转写: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }
    let fingerprint: { size: number; mtimeMs: number } | undefined;
    try {
      const stat = await fs.stat(sourcePath);
      fingerprint = { size: stat.size, mtimeMs: Math.round(stat.mtimeMs) };
    } catch {
      fingerprint = undefined;
    }

    sourceVideos.push({
      videoId: video.id,
      title: video.title || path.basename(sourcePath),
      sourcePath,
      durationSec: Math.max(0.5, Number(video.durationSec) || 1),
      ...(video.width ? { width: video.width } : {}),
      ...(video.height ? { height: video.height } : {}),
      ...(fingerprint ? { fingerprint } : {}),
      ...(transcriptSegments.length > 0 ? { transcriptSegments } : {}),
      appearances: allAppearances.filter((a) => a.videoId === video.id),
      speakerTracks: allSpeakerTracks.filter((t) => t.videoId === video.id),
    });
  }

  const goal = String(payload.goal || session.goal || "").trim()
    || "根据全部素材的内容与节奏，提炼有吸引力的完整粗剪成片";
  const durationMode = payload.durationMode === "manual" ? "manual" : "auto";
  const rawTargetDurationSec = payload.targetDurationSec ?? (
    durationMode === "manual" ? session.targetDurationSec : undefined
  );
  const targetDurationSec = Number.isFinite(Number(rawTargetDurationSec)) && Number(rawTargetDurationSec) > 0
    ? Number(rawTargetDurationSec)
    : undefined;
  const variantCount: 1 | 2 | 3 = payload.variantCount === 3
    ? 3
    : payload.variantCount === 2
      ? 2
      : 1;
  const variantGroupId = variantCount > 1 ? `v2-group-${randomUUID().slice(0, 8)}` : undefined;
  const canvas = inferCanvas(availableVideos, payload.canvas);
  const ffmpegPath = (await deps.commandPath("ffmpeg")) || "ffmpeg";
  const cacheDir = path.join(deps.getUserDataPath(), "cache", "roughcut-v2");
  const generatedAt = Date.now();

  const plans: EditPlan[] = [];
  let primaryResult: RoughCutV2Result | null = null;

  for (let variantIndex = 0; variantIndex < variantCount; variantIndex += 1) {
    const variantSpec = VARIANT_DIRECTIONS[variantIndex];
    const planId = `plan-v2-${randomUUID().slice(0, 12)}`;
    const extraInstructions = [
      payload.extraInstructions?.trim(),
      variantCount > 1 ? variantSpec.instruction : "",
    ].filter(Boolean).join("\n") || undefined;

    const result = await runRoughCutV2(
      {
        planId,
        sessionId,
        goal,
        videos: sourceVideos,
        ...(payload.stylePreset ? { stylePreset: payload.stylePreset } : {}),
        ...(targetDurationSec ? { targetDurationSec } : {}),
        ...(extraInstructions ? { extraInstructions } : {}),
        canvas,
      },
      {
        flashClient: clients.flashClient,
        strongClient: clients.strongClient,
        cacheDir,
        packagingOptions: {
          ffmpegPath,
          inlineBase64: true,
        },
        boundaryGuardOptions: {
          generatedAt,
          sourceExists: (p) => fsSync.existsSync(p),
        },
        signal: deps.signal,
        onProgress: (ev) => {
          const basePct = stageProgressToPercent(ev);
          const pct = variantCount > 1
            ? Math.round(((variantIndex + basePct / 100) / variantCount) * 100)
            : basePct;
          deps.broadcastProgress?.({
            sessionId,
            planId,
            stage: `roughcut-v2:${ev.stage}`,
            progress: pct,
            message: variantCount > 1
              ? `[方案 ${variantIndex + 1}/${variantCount}] ${ev.message}`
              : ev.message,
            videoId: ev.videoId,
          });
        },
      },
    );

    const compat = buildCompatibilityArtifacts(result, availableVideos, goal, generatedAt);
    const selectionSignature = createHash("sha256")
      .update(JSON.stringify(result.draft.selections))
      .digest("hex");

    const enrichedPlan: EditPlan = {
      ...result.plan,
      provenance: {
        ...result.plan.provenance,
        methodologyIds: [...new Set(payload.methodologyIds || session.appliedMethodologies || [])],
        creativeBrief: compat.creativeBrief,
        materialAudit: compat.materialAudit,
        evidenceQuality: compat.evidenceQuality,
        ...(variantGroupId
          ? {
              variant: {
                groupId: variantGroupId,
                key: variantSpec.key,
                label: variantSpec.label,
                description: variantSpec.description,
                index: variantIndex,
                count: variantCount,
                selectionSignature,
              },
            }
          : {}),
      },
    };

    deps.getEditPlanRepository().save(enrichedPlan);
    plans.push(enrichedPlan);
    if (!primaryResult) primaryResult = result;
  }

  const primaryPlan = plans[0];
  deps.getStudioSessionRepository().upsert({
    ...session,
    id: sessionId,
    goal,
    ...(targetDurationSec ? { targetDurationSec } : {}),
    currentEditPlanId: primaryPlan.id,
    updatedAt: new Date().toISOString(),
  });

  const compat = buildCompatibilityArtifacts(primaryResult!, availableVideos, goal, generatedAt);
  const totalSegments = primaryResult!.materials.reduce((sum, m) => sum + m.segments.length, 0);

  return {
    ok: true as const,
    engine: "v2" as const,
    plan: primaryPlan,
    plans,
    ...(variantGroupId ? { variantGroupId } : {}),
    candidateCount: totalSegments,
    rejectedCount: primaryResult!.storyStructure.droppedMaterials.length,
    plannerCandidateCount: primaryResult!.draft.selections.length,
    ...(primaryPlan.provenance.storyOutline ? { storyOutline: primaryPlan.provenance.storyOutline } : {}),
    creativeBrief: compat.creativeBrief,
    usefulContentInventory: compat.usefulContentInventory,
    materialAudit: compat.materialAudit,
    targetDurationAdjusted: targetDurationSec == null,
    durationMode,
    recommendedTargetDurationSec: Number((primaryPlan.actualDurationUs / 1_000_000).toFixed(2)),
    evidenceQuality: compat.evidenceQuality,
    v2Metrics: {
      totalDurationMs: primaryResult!.metrics.totalDurationMs,
      totalUsage: primaryResult!.metrics.totalUsage,
      materialCount: primaryResult!.materials.length,
      selectedMaterialCount: primaryResult!.storyStructure.selectedVideoIds.length,
      adjustmentCount: primaryResult!.adjustments.length,
    },
  };
}
