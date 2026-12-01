import { createHash, randomUUID } from "node:crypto";
import fsSync from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import type {
  AnalysisEvidenceQualityReport,
  EditPlan,
  EditPlanCreativeBrief,
  MaterialAudit,
  Methodology,
  PackagingDensity,
  PacingDensity,
  PersonAppearance,
  RoughCutMusicSelection,
  Shot,
  ShotTranscriptSegment,
  SpeakerTrack,
  StudioSession,
  UsefulContentInventory,
  Video,
} from "../../src/types";
import { analyzeAudioBeatSource } from "../editing/audio-beat-runtime";
import {
  buildBuiltinMusicBeatAnalysis,
  ensureBuiltinMusicFile,
  getBuiltinMusicSpec,
  listBuiltinMusicTracks,
} from "../editing/builtin-bgm";
import {
  ClipIQCloudClient,
  DEFAULT_CLOUD_AUTH_TOKEN,
  DEFAULT_CLOUD_GATEWAY_URL,
  createCompleteJsonFn,
  listProviderPresets,
  resolveAdapter,
  type ClipIQCloudClientOptions,
  type ProviderConfig,
} from "../providers";
import {
  detectFallbackMachineSpecs,
  estimateCreditsLocal,
  matchLocalHardwareModel,
  normalizeBillingMode,
  normalizeExecutionTier,
  type BillingMode,
  type ExecutionTier,
  type MachineSpecsInput,
} from "../tiers";
import {
  compileEditingPlaybook,
  derivePacingProfile,
  recommendTargetDuration,
  runRoughCutV2,
  type ModelStageClient,
  type PreparedBgmContext,
  type RawMethodologyRecord,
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
  executionTier?: ExecutionTier;
  billingMode?: BillingMode;
  cloudGatewayUrl?: string;
  cloudAuthToken?: string;
  autoCloudAsrOnWeakHardware?: boolean;
};

export type GenerateEditPlanV2Payload = {
  sessionId: string;
  goal?: string;
  stylePreset?: string;
  targetPlatform?: StudioSession["targetPlatform"];
  extraInstructions?: string;
  targetDurationSec?: number;
  durationMode?: "auto" | "manual";
  packagingDensity?: PackagingDensity;
  pacingDensity?: PacingDensity;
  musicSelection?: RoughCutMusicSelection;
  videoIds?: string[];
  methodologyIds?: string[];
  canvas?: EditPlan["canvas"];
  variantCount?: 1 | 2 | 3;
  engine?: "v2" | "legacy";
  executionTier?: ExecutionTier;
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
  getDb?: () => {
    prepare: (sql: string) => {
      get: (...args: unknown[]) => any;
    };
  };
  readConfig: () => AppConfigLike;
  commandPath: (bin: string) => Promise<string | null>;
  getVideoDir: (videoId: string) => string;
  getUserDataPath: () => string;
  getMachineSpecs?: () => Promise<MachineSpecsInput>;
  createCloudClient?: (options: ClipIQCloudClientOptions) => ClipIQCloudClient;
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
  getUserDataPath,
  dialog,
  commandPath,
}: {
  ipcMain: IpcRegistrar;
  getUserDataPath?: () => string;
  dialog?: {
    showOpenDialog: (options: Record<string, unknown>) => Promise<{
      canceled: boolean;
      filePaths: string[];
    }>;
  };
  commandPath?: (bin: string) => Promise<string | null>;
}): void {
  ipcMain.handle("providers:listPresets", async () => listProviderPresets());

  ipcMain.handle("music:listBuiltin", async () => {
    const userDataDir = getUserDataPath
      ? getUserDataPath()
      : path.join(process.cwd(), ".cache-bgm");
    return listBuiltinMusicTracks(path.join(userDataDir, "builtin-bgm"));
  });

  ipcMain.handle("music:ensureBuiltin", async (_event, trackId: unknown) => {
    const userDataDir = getUserDataPath
      ? getUserDataPath()
      : path.join(process.cwd(), ".cache-bgm");
    const ffmpegPath = commandPath ? await commandPath("ffmpeg") : null;
    const ensured = await ensureBuiltinMusicFile({
      trackId: String(trackId || ""),
      cacheRoot: path.join(userDataDir, "builtin-bgm"),
      ffmpegPath,
    });
    return {
      ok: true as const,
      ...ensured,
    };
  });

  ipcMain.handle("music:openFile", async () => {
    if (!dialog?.showOpenDialog) return { cancelled: true as const };
    const picked = await dialog.showOpenDialog({
      title: "选择本地配乐",
      properties: ["openFile"],
      filters: [
        { name: "音频文件", extensions: ["mp3", "m4a", "wav", "aac", "flac", "ogg"] },
      ],
    });
    if (picked.canceled || !picked.filePaths?.[0]) {
      return { cancelled: true as const };
    }
    const filePath = picked.filePaths[0];
    const label = path.basename(filePath);
    const mediaUrl = `media://external/${encodeURIComponent(filePath)}`;
    let bpm: number | undefined;
    let durationSec: number | undefined;
    try {
      const ffmpegPath = commandPath ? await commandPath("ffmpeg") : null;
      if (ffmpegPath && fsSync.existsSync(filePath)) {
        const analysis = await analyzeAudioBeatSource({
          ffmpegPath,
          sourcePath: filePath,
          maximumDurationUs: 180_000_000,
        });
        if (analysis.bpm && Number.isFinite(analysis.bpm)) {
          bpm = Math.round(analysis.bpm);
        }
        const spanUs = analysis.analyzedEndUs - analysis.analyzedStartUs;
        if (spanUs > 0) {
          durationSec = Math.round(spanUs / 1_000_000);
        }
      }
    } catch {
      // 节拍预探测失败不阻塞用户选择本地音频。
    }
    return {
      cancelled: false as const,
      filePath,
      label,
      mediaUrl,
      ...(bpm ? { bpm } : {}),
      ...(durationSec ? { durationSec } : {}),
    };
  });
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

export function canExecuteRoughCutV2(
  config: AppConfigLike,
  payload?: Pick<GenerateEditPlanV2Payload, "executionTier">,
): boolean {
  const effectiveTier = normalizeExecutionTier(
    payload?.executionTier ??
      config.executionTier ??
      (config.preferLocalOffline ? "local" : "standard"),
    "standard",
  );
  if (effectiveTier === "local") return true;
  const billingMode = normalizeBillingMode(config.billingMode, "managed");
  if (billingMode === "managed") return true;
  return canUseRoughCutV2(config);
}

export function buildSingleLocalStageClients(
  specs: MachineSpecsInput,
): {
  flashClient: ModelStageClient;
  strongClient: ModelStageClient;
  matchedModelKey: string;
  matchedModelName: string;
} {
  const match = matchLocalHardwareModel(specs);
  // Both Stage 2 (understanding) and Stage 3 (planning) share ONE hardware-matched
  // local multimodal model so llama.cpp never unloads/reloads between stages.
  const singleLocalConfig: ProviderConfig & { model: string } = {
    id: "builtin-local-llama",
    name: `本地推理 (${match.llmModelName})`,
    adapterId: "local_llama",
    source: "local_llama",
    endpointType: "local_llama_server",
    baseUrl: "http://127.0.0.1:0/v1",
    apiKeyRef: "local",
    apiKey: "local",
    model: match.llmModelKey,
    contextSize: match.llmContextSize,
  };
  const sharedClient = buildStageClient(singleLocalConfig);
  return {
    flashClient: sharedClient,
    strongClient: sharedClient,
    matchedModelKey: match.llmModelKey,
    matchedModelName: match.llmModelName,
  };
}

export function buildManagedCloudStageClients(options: {
  tier: Exclude<ExecutionTier, "local">;
  gatewayUrl: string;
  authToken: string;
  jobId?: string;
}): {
  flashClient: ModelStageClient;
  strongClient: ModelStageClient;
} {
  const label = options.tier === "pro" ? "ClipIQ 专业精剪" : "ClipIQ 智能标准";
  const flashConfig: ProviderConfig & { model: string } = {
    id: `clipiq-cloud-${options.tier}-vision`,
    name: label,
    adapterId: "clipiq_cloud",
    source: "clipiq_cloud",
    endpointType: "clipiq_cloud_gateway",
    gatewayUrl: options.gatewayUrl,
    baseUrl: options.gatewayUrl,
    authToken: options.authToken,
    executionTier: options.tier,
    taskType: "material_analyze",
    ...(options.jobId ? { jobId: options.jobId } : {}),
    model: `clipiq-${options.tier}-vision`,
  };
  const strongConfig: ProviderConfig & { model: string } = {
    id: `clipiq-cloud-${options.tier}-planner`,
    name: label,
    adapterId: "clipiq_cloud",
    source: "clipiq_cloud",
    endpointType: "clipiq_cloud_gateway",
    gatewayUrl: options.gatewayUrl,
    baseUrl: options.gatewayUrl,
    authToken: options.authToken,
    executionTier: options.tier,
    taskType: "roughcut_plan",
    ...(options.jobId ? { jobId: options.jobId } : {}),
    model: `clipiq-${options.tier}-planner`,
  };
  return {
    flashClient: buildStageClient(flashConfig),
    strongClient: buildStageClient(strongConfig),
  };
}

function estimateCachedDurationForVideos(
  videos: Video[],
  cacheDir: string,
): { totalDurationSec: number; cachedDurationSec: number } {
  let totalDurationSec = 0;
  let cachedDurationSec = 0;
  const materialsCacheDir = path.join(cacheDir, "materials");
  let cachedFiles: string[] = [];
  if (fsSync.existsSync(materialsCacheDir)) {
    try {
      cachedFiles = fsSync.readdirSync(materialsCacheDir);
    } catch {
      cachedFiles = [];
    }
  }
  for (const video of videos) {
    const dur = Math.max(0.5, Number(video.durationSec) || 1);
    totalDurationSec += dur;
    if (cachedFiles.some((name) => name.includes(video.id))) {
      cachedDurationSec += dur;
    }
  }
  return { totalDurationSec, cachedDurationSec };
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
  const effectiveTier = normalizeExecutionTier(
    payload.executionTier ??
      config.executionTier ??
      (config.preferLocalOffline ? "local" : "standard"),
    "standard",
  );
  const billingMode = normalizeBillingMode(config.billingMode, "managed");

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

  const variantCount: 1 | 2 | 3 = payload.variantCount === 3
    ? 3
    : payload.variantCount === 2
      ? 2
      : 1;
  const cacheDir = path.join(deps.getUserDataPath(), "cache", "roughcut-v2");

  // Resolve execution clients by tier & billingMode:
  // - local: single hardware-matched local multimodal model (zero model switching!)
  // - managed cloud (standard/pro): startJob(hold) -> ClipIQCloudAdapter -> completeJob / cancelJob
  // - byok (or managed fallback when gateway unreachable & BYOK configured): user's DashScope / OpenAI-compat providers
  let clients: { flashClient: ModelStageClient; strongClient: ModelStageClient } | null = null;
  let activeBillingMode: "local" | "managed" | "byok" = "byok";
  let activeCloudClient: ClipIQCloudClient | null = null;
  let activeCloudJobId: string | null = null;
  let heldEstimatedCredits = 0;

  if (effectiveTier === "local") {
    let specs: MachineSpecsInput;
    try {
      specs = deps.getMachineSpecs
        ? await deps.getMachineSpecs()
        : detectFallbackMachineSpecs();
    } catch {
      specs = detectFallbackMachineSpecs();
    }
    const localResolved = buildSingleLocalStageClients(specs);
    clients = {
      flashClient: localResolved.flashClient,
      strongClient: localResolved.strongClient,
    };
    activeBillingMode = "local";
    deps.log?.info(
      "roughcut-v2:tier",
      `本地免费档位：双阶段共享单一硬件匹配模型 ${localResolved.matchedModelKey} (${localResolved.matchedModelName})`,
    );
  } else if (billingMode === "managed") {
    const gatewayUrl =
      String(config.cloudGatewayUrl || DEFAULT_CLOUD_GATEWAY_URL).trim() ||
      DEFAULT_CLOUD_GATEWAY_URL;
    const authToken =
      String(config.cloudAuthToken || DEFAULT_CLOUD_AUTH_TOKEN).trim() ||
      DEFAULT_CLOUD_AUTH_TOKEN;
    const cloudClient = deps.createCloudClient
      ? deps.createCloudClient({ gatewayUrl, authToken })
      : new ClipIQCloudClient({ gatewayUrl, authToken });

    const health = await cloudClient.checkHealth({ timeoutMs: 2500, signal: deps.signal });
    if (health.ok) {
      const durations = estimateCachedDurationForVideos(availableVideos, cacheDir);
      const localEstimate = estimateCreditsLocal({
        tier: effectiveTier,
        totalDurationSec: durations.totalDurationSec,
        cachedDurationSec: durations.cachedDurationSec,
        operation: "roughcut",
        variantCount,
      });
      const started = await cloudClient.startJob(
        {
          tier: effectiveTier,
          estimatedCredits: localEstimate.estimatedCredits,
          totalDurationSec: durations.totalDurationSec,
          cachedDurationSec: durations.cachedDurationSec,
          operation: "roughcut",
          metadata: {
            sessionId,
            videoCount: availableVideos.length,
            variantCount,
          },
        },
        { signal: deps.signal },
      );
      activeCloudClient = cloudClient;
      activeCloudJobId = started.jobId;
      heldEstimatedCredits = started.heldCredits;
      activeBillingMode = "managed";
      clients = buildManagedCloudStageClients({
        tier: effectiveTier,
        gatewayUrl,
        authToken,
        jobId: started.jobId,
      });
      deps.log?.info(
        "roughcut-v2:tier",
        `托管云端档位 (${effectiveTier})：已冻结 ${started.heldCredits} 积分，jobId=${started.jobId}`,
      );
    } else {
      const byokFallback = resolveRoughCutV2Clients({
        ...config,
        preferLocalOffline: false,
      });
      if (byokFallback && byokFallback.flashClient.providerId !== "local_llama") {
        clients = byokFallback;
        activeBillingMode = "byok";
        deps.log?.warn(
          "roughcut-v2:tier",
          `ClipIQ 云网关不可达 (${gatewayUrl})，已自动降级使用用户自带密钥 (BYOK) 供应商`,
        );
      } else {
        throw new Error(
          `ClipIQ 云端算力网关暂不可用 (${gatewayUrl})，请启动云网关、配置自带 API Key 或切换至「本地免费」档位`,
        );
      }
    }
  } else {
    clients = resolveRoughCutV2Clients({ ...config, preferLocalOffline: false });
    activeBillingMode = "byok";
  }

  if (!clients) {
    throw new Error("未配置可用的云端或本地视觉/推理模型，请先在设置中配置供应商");
  }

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
    || "根据全部素材的内容与节奏，自由组合画面与叙事弧线，剪出有呼吸感与高光钩子的成片";
  const effectiveStylePreset = String(payload.stylePreset || session.stylePreset || "").trim() || undefined;
  const effectiveTargetPlatform = payload.targetPlatform || session.targetPlatform || undefined;
  const effectivePackagingDensity: PackagingDensity =
    payload.packagingDensity || session.packagingDensity || "standard";
  const effectiveMusicSelection: RoughCutMusicSelection | undefined =
    payload.musicSelection ?? session.musicSelection;

  const totalRawDurationSec = sourceVideos.reduce((sum, item) => sum + item.durationSec, 0);
  const autoRecommendation = recommendTargetDuration({
    totalRawDurationSec,
    clipCount: sourceVideos.length,
    stylePreset: effectiveStylePreset,
    targetPlatform: effectiveTargetPlatform,
  });

  const durationMode = payload.durationMode === "manual" ? "manual" : "auto";
  const rawManualDurationSec = payload.targetDurationSec ?? (
    durationMode === "manual" ? session.targetDurationSec : undefined
  );
  const manualTargetDurationSec = Number.isFinite(Number(rawManualDurationSec)) && Number(rawManualDurationSec) > 0
    ? Number(rawManualDurationSec)
    : undefined;
  const effectiveTargetDurationSec = manualTargetDurationSec ?? autoRecommendation.recommendedSec;
  const derivedPacing = derivePacingProfile(
    effectiveTargetDurationSec,
    autoRecommendation.recommendedSec,
  );
  const effectivePacingDensity: PacingDensity =
    payload.pacingDensity || derivedPacing.density;

  const requestedMethodologyRefs = [...new Set(
    (Array.isArray(payload.methodologyIds) && payload.methodologyIds.length > 0
      ? payload.methodologyIds
      : session.appliedMethodologies || [])
      .map(String)
      .filter(Boolean),
  )];
  const resolvedMethodologyIds: string[] = [];
  const loadedMethodologies: RawMethodologyRecord[] = [];
  if (requestedMethodologyRefs.length > 0 && deps.getDb) {
    try {
      const db = deps.getDb();
      const stmt = db.prepare(`
        SELECT id, data FROM methodologies
        WHERE id = ? OR account_id = ? OR collection_id = ?
        ORDER BY version DESC
        LIMIT 1
      `);
      for (const ref of requestedMethodologyRefs) {
        const row = stmt.get(ref, ref, ref) as { id?: string; data?: string } | undefined;
        if (!row?.data) continue;
        try {
          const parsed = JSON.parse(row.data) as Methodology;
          const recordId = row.id || ref;
          loadedMethodologies.push({ id: recordId, data: parsed });
          resolvedMethodologyIds.push(recordId);
        } catch {
          // 跳过损坏的方法论记录。
        }
      }
    } catch (error) {
      deps.log?.warn(
        "roughcut-v2:playbook",
        `加载方法论失败: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  } else {
    resolvedMethodologyIds.push(...requestedMethodologyRefs);
  }

  const playbook = compileEditingPlaybook({
    methodologies: loadedMethodologies,
    targetPlatform: effectiveTargetPlatform,
    stylePreset: effectiveStylePreset,
    packagingDensity: effectivePackagingDensity,
    pacingDensity: effectivePacingDensity,
    targetAslSec: derivedPacing.targetAslSec,
  });

  const variantGroupId = variantCount > 1 ? `v2-group-${randomUUID().slice(0, 8)}` : undefined;
  const canvas = inferCanvas(availableVideos, payload.canvas);
  const ffmpegCmd = await deps.commandPath("ffmpeg");
  const ffmpegPath = ffmpegCmd || "ffmpeg";
  const generatedAt = Date.now();

  let bgmContext: PreparedBgmContext | undefined;
  if (effectiveMusicSelection && effectiveMusicSelection.mode !== "none") {
    try {
      if (effectiveMusicSelection.mode === "builtin" && effectiveMusicSelection.trackId) {
        const spec = getBuiltinMusicSpec(effectiveMusicSelection.trackId);
        if (spec) {
          const ensured = await ensureBuiltinMusicFile({
            trackId: spec.id,
            cacheRoot: path.join(deps.getUserDataPath(), "builtin-bgm"),
            ffmpegPath: ffmpegCmd,
          });
          const beatAnalysis = buildBuiltinMusicBeatAnalysis(
            spec.id,
            Math.round(Math.max(120, effectiveTargetDurationSec * 1.4) * 1_000_000),
          );
          bgmContext = {
            sourcePath: ensured.filePath,
            label: spec.title,
            builtinTrackId: spec.id,
            durationSec: ensured.track.durationSec,
            ...(beatAnalysis ? { beatAnalysis } : {}),
          };
        }
      } else if (effectiveMusicSelection.mode === "custom" && effectiveMusicSelection.filePath) {
        const customPath = effectiveMusicSelection.filePath;
        if (fsSync.existsSync(customPath)) {
          let beatAnalysis;
          try {
            beatAnalysis = await analyzeAudioBeatSource({
              ffmpegPath,
              sourcePath: customPath,
              maximumDurationUs: Math.round(Math.max(120, effectiveTargetDurationSec * 1.5) * 1_000_000),
              signal: deps.signal,
            });
          } catch (beatErr) {
            deps.log?.warn(
              "roughcut-v2:bgm",
              `自定义配乐节拍检测降级: ${beatErr instanceof Error ? beatErr.message : String(beatErr)}`,
            );
          }
          const spanUs = beatAnalysis
            ? beatAnalysis.analyzedEndUs - beatAnalysis.analyzedStartUs
            : 0;
          const durationSec = spanUs > 0
            ? spanUs / 1_000_000
            : (effectiveMusicSelection.durationSec || 120);
          bgmContext = {
            sourcePath: customPath,
            label: effectiveMusicSelection.label || path.basename(customPath),
            durationSec,
            ...(beatAnalysis ? { beatAnalysis } : {}),
          };
        }
      }
    } catch (bgmErr) {
      deps.log?.warn(
        "roughcut-v2:bgm",
        `配乐准备降级跳过: ${bgmErr instanceof Error ? bgmErr.message : String(bgmErr)}`,
      );
    }
  }

  const plans: EditPlan[] = [];
  let primaryResult: RoughCutV2Result | null = null;
  let billingSettlement: {
    mode: "local" | "managed" | "byok";
    tier: ExecutionTier;
    jobId?: string;
    chargedCredits: number;
    refundedCredits: number;
    remainingBalance?: number;
  } = {
    mode: activeBillingMode,
    tier: effectiveTier,
    chargedCredits: 0,
    refundedCredits: 0,
  };

  try {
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
          ...(effectiveStylePreset ? { stylePreset: effectiveStylePreset } : {}),
          targetDurationSec: effectiveTargetDurationSec,
          ...(extraInstructions ? { extraInstructions } : {}),
          canvas,
          playbook,
          ...(bgmContext ? { bgm: bgmContext } : {}),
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
          methodologyIds: resolvedMethodologyIds,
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

    if (activeCloudClient && activeCloudJobId) {
      const settled = await activeCloudClient.completeJob(activeCloudJobId, {
        actualCredits: heldEstimatedCredits,
        usageSummary: primaryResult?.metrics?.totalUsage as unknown as Record<string, unknown>,
      });
      billingSettlement = {
        mode: "managed",
        tier: effectiveTier,
        jobId: activeCloudJobId,
        chargedCredits: settled.chargedCredits,
        refundedCredits: settled.refundedCredits,
        remainingBalance: settled.remainingBalance,
      };
    }
  } catch (err) {
    if (activeCloudClient && activeCloudJobId) {
      const reason = deps.signal?.aborted
        ? "client_aborted"
        : err instanceof Error
          ? err.message.slice(0, 200)
          : "execution_failed";
      await activeCloudClient.cancelJob(activeCloudJobId, reason).catch((cancelErr) => {
        deps.log?.warn(
          "roughcut-v2:billing",
          `退款取消云端任务 ${activeCloudJobId} 失败: ${cancelErr instanceof Error ? cancelErr.message : String(cancelErr)}`,
        );
      });
    }
    throw err;
  }

  const primaryPlan = plans[0];
  deps.getStudioSessionRepository().upsert({
    ...session,
    id: sessionId,
    goal,
    targetDurationSec: effectiveTargetDurationSec,
    durationMode,
    ...(effectiveStylePreset ? { stylePreset: effectiveStylePreset } : {}),
    ...(effectiveTargetPlatform ? { targetPlatform: effectiveTargetPlatform } : {}),
    packagingDensity: effectivePackagingDensity,
    ...(effectiveMusicSelection ? { musicSelection: effectiveMusicSelection } : {}),
    ...(resolvedMethodologyIds.length > 0 ? { appliedMethodologies: resolvedMethodologyIds } : {}),
    currentEditPlanId: primaryPlan.id,
    updatedAt: new Date().toISOString(),
  });

  const compat = buildCompatibilityArtifacts(primaryResult!, availableVideos, goal, generatedAt);
  const totalSegments = primaryResult!.materials.reduce((sum, m) => sum + m.segments.length, 0);

  return {
    ok: true as const,
    engine: "v2" as const,
    executionTier: effectiveTier,
    billing: billingSettlement,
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
    targetDurationAdjusted: manualTargetDurationSec == null,
    durationMode,
    recommendedTargetDurationSec: autoRecommendation.recommendedSec,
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
