import type {
  AudioBeatAnalysis,
  ClipEmotion,
  ClipTechnique,
  EditPlan,
  EditTransition,
  EditTransitionType,
  MotionKeyframe,
  PackagingDensity,
  PacingDensity,
  PersonAppearance,
  ShotTranscriptSegment,
  SpeakerTrack,
} from "../../../src/types";

export type MultimodalInputPart =
  | { type: "text"; text: string }
  | { type: "image_url"; url: string; detail?: "low" | "high" | "auto" }
  | { type: "video_url"; url: string; fps?: number };

export type JsonSchemaSpec = {
  name: string;
  strict?: boolean;
  schema: Record<string, unknown>;
  description?: string;
};

export type ResponseFormat =
  | { type: "text" }
  | { type: "json_object" }
  | {
      type: "json_schema";
      name?: string;
      strict?: boolean;
      schema?: Record<string, unknown>;
      description?: string;
      json_schema?: JsonSchemaSpec;
    };

export type NormalizedUsage = {
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  cacheReadTokens?: number;
  cacheCreationTokens?: number;
};

export type AdapterRequest = {
  model: string;
  systemText: string;
  parts: MultimodalInputPart[];
  temperature?: number;
  maxTokens?: number;
  responseFormat?: ResponseFormat;
  enableThinking?: boolean;
  timeoutMs?: number;
  seed?: number;
  signal?: AbortSignal;
};

export type AdapterResponse<T = unknown> = {
  parsed: T | null;
  rawText: string;
  reasoningText: string;
  parsedSource: "content" | "reasoning" | "none";
  usage: NormalizedUsage | null;
  model: string | null;
  latencyMs: number;
};

export type AdapterCapabilities = {
  supportsDirectVideo: boolean;
  supportsVision: boolean;
  supportsJsonSchema: boolean;
  supportsThinkingControl: boolean;
  defaultContextSize: number;
  recommendedConcurrency: number;
};

export type CompleteJsonFn = <T = unknown>(
  request: AdapterRequest,
) => Promise<AdapterResponse<T>>;

export type ModelStageClient = {
  model: string;
  capabilities: AdapterCapabilities;
  completeJson: CompleteJsonFn;
  providerId?: string;
  providerLabel?: string;
};

export type MediaFingerprint = {
  size: number;
  mtimeMs: number;
};

export type RoughCutSourceVideo = {
  videoId: string;
  title: string;
  sourcePath: string;
  durationSec: number;
  width?: number;
  height?: number;
  fps?: number;
  recordedAt?: string;
  fingerprint?: MediaFingerprint;
  transcriptSegments?: ShotTranscriptSegment[];
  appearances?: PersonAppearance[];
  speakerTracks?: SpeakerTrack[];
};

export type PackagingMode = "direct_video" | "contact_sheet";

export type PackagingVideoEncoder =
  | "libx264"
  | "h264_nvenc"
  | "h264_qsv"
  | "h264_amf"
  | "h264_videotoolbox";

export type SilenceInterval = {
  startSec: number;
  endSec: number;
  durationSec: number;
};

export type ContactSheetTile = {
  sheetIndex: number;
  imagePath: string;
  dataUrl?: string;
  frameTimestampsSec: number[];
  gridCols: number;
  gridRows: number;
};

export type PackagedMedia = {
  videoId: string;
  mode: PackagingMode;
  cacheKey: string;
  fromCache: boolean;
  proxyVideoPath?: string;
  proxyVideoDataUrl?: string;
  proxyFps?: number;
  contactSheets?: ContactSheetTile[];
  silenceIntervals: SilenceInterval[];
  durationSec: number;
  sizeBytes: number;
  durationMs: number;
};

export type NaturalSegmentKind =
  | "dialogue"
  | "action"
  | "broll"
  | "hook"
  | "ending"
  | "filler";

export type ShotScaleKind = "wide" | "medium" | "close" | "detail";

export type CameraMotionKind =
  | "static"
  | "pan"
  | "push"
  | "walk_pov"
  | "action"
  | "shaky";

export type SegmentAudioRole =
  | "highlight_speech"
  | "clean_ambient"
  | "noisy_mute";

export type NaturalSegment = {
  segmentId: string;
  videoId: string;
  startSec: number;
  endSec: number;
  kind: NaturalSegmentKind;
  summary: string;
  highlightScore: number;
  keepRecommended: boolean;
  tags: string[];
  speechText?: string;
  sceneCluster?: string;
  shotScale?: ShotScaleKind;
  cameraMotion?: CameraMotionKind;
  audioRole?: SegmentAudioRole;
  hookScore?: number;
  suggestedTagText?: string;
};

export type MaterialUnderstanding = {
  schemaVersion: 1;
  videoId: string;
  title: string;
  durationSec: number;
  summary: string;
  sceneType: string;
  usabilityScore: number;
  overallMood: string;
  usable: boolean;
  skipReason?: string;
  segments: NaturalSegment[];
  silenceIntervals: SilenceInterval[];
  model?: string;
  cacheKey?: string;
  fromCache?: boolean;
  analyzedAt: number;
};

export type NarrativeSkeleton =
  | "cold_open_flashback"
  | "climax_first"
  | "mood_montage"
  | "chaptered_daylog";

export type EditingPlaybook = {
  methodologyIds: string[];
  methodologySourceLabels: string[];
  targetPlatform?: string;
  stylePreset: string;
  packagingDensity: PackagingDensity;
  pacingDensity: PacingDensity;
  targetAslSec: number;
  preferredSkeleton: NarrativeSkeleton | "auto";
  hookRule: string;
  structureRule: string;
  pacingRule: string;
  visualRule: string;
  methodologyItems: string[];
};

export type StoryChapterPlan = {
  chapterId: string;
  title: string;
  purpose: string;
  selectedVideoIds: string[];
  selectedSegmentIds: string[];
  targetDurationSec?: number;
  pacing?: "fast" | "medium" | "slow";
  capsuleLabel?: string;
};

export type DroppedMaterialDecision = {
  videoId: string;
  reason: string;
};

export type StoryStructure = {
  narrativeArc: string;
  narrativeSkeleton?: NarrativeSkeleton;
  openingTitle?: string;
  theme?: string;
  pacingStyle?: string;
  chapters: StoryChapterPlan[];
  selectedVideoIds: string[];
  selectedSegmentIds: string[];
  droppedMaterials: DroppedMaterialDecision[];
};

export type BrollOverlaySpec = {
  videoId: string;
  startSec: number;
  endSec: number;
  offsetSec: number;
  intent?: string;
};

export type FreeformClipSelection = {
  videoId: string;
  startSec: number;
  endSec: number;
  intent: string;
  chapterId?: string;
  segmentId?: string;
  transition?: EditTransitionType;
  transitionDurationSec?: number;
  technique?: ClipTechnique | string;
  speed?: number;
  volume?: number;
  confidence?: number;
  emotion?: ClipEmotion;
  captionText?: string;
  voiceover?: string;
  overlayTitle?: string;
  overlayCapsule?: string;
  overlayPunch?: string;
  brollOverlays?: BrollOverlaySpec[];
};

export type FreeformRoughCutDraft = {
  title?: string;
  narrativeNotes?: string;
  selections: FreeformClipSelection[];
  voiceovers?: Array<{
    afterClipIndex: number;
    text: string;
  }>;
};

export type BoundaryGuardAdjustmentKind =
  | "clamped"
  | "word_snapped_start"
  | "word_snapped_end"
  | "merged_adjacent"
  | "dropped_invalid"
  | "transition_clamped"
  | "transition_fallback_cut"
  | "beat_snapped"
  | "punch_in_applied"
  | "ken_burns_applied"
  | "duration_budget_trimmed"
  | "audio_mix_balanced"
  | "broll_overlay_compiled";

export type BoundaryGuardAdjustment = {
  clipIndex: number;
  videoId: string;
  kind: BoundaryGuardAdjustmentKind;
  detail: string;
};

export type GuardedClip = {
  videoId: string;
  sourceInUs: number;
  sourceOutUs: number;
  intent: string;
  chapterId?: string;
  segmentId?: string;
  transition: EditTransitionType;
  jianyingTransitionName?: string;
  transitionDurationUs?: number;
  technique?: ClipTechnique | string;
  motionKeyframes?: MotionKeyframe[];
  entryAnimation?: string;
  speed: number;
  volume: number;
  confidence: number;
  emotion?: ClipEmotion;
  captionText?: string;
  voiceover?: string;
  overlayTitle?: string;
  overlayCapsule?: string;
  overlayPunch?: string;
  brollOverlays?: BrollOverlaySpec[];
};

export type PreparedBgmContext = {
  sourcePath: string;
  label: string;
  builtinTrackId?: string;
  durationSec?: number;
  beatAnalysis?: AudioBeatAnalysis;
};

export type BoundaryGuardResult = {
  clips: GuardedClip[];
  transitions: EditTransition[];
  adjustments: BoundaryGuardAdjustment[];
  plan: EditPlan;
};

export type RoughCutV2Stage =
  | "packaging"
  | "understanding"
  | "structure_planning"
  | "clip_planning"
  | "boundary_guard";

export type RoughCutV2ProgressEvent = {
  stage: RoughCutV2Stage;
  completed: number;
  total: number;
  message: string;
  videoId?: string;
  elapsedMs?: number;
};

export type RoughCutV2StageMetrics = {
  durationMs: number;
  itemCount: number;
  cacheHits: number;
  usage: NormalizedUsage;
};

export type RoughCutV2Result = {
  plan: EditPlan;
  materials: MaterialUnderstanding[];
  storyStructure: StoryStructure;
  draft: FreeformRoughCutDraft;
  adjustments: BoundaryGuardAdjustment[];
  metrics: {
    totalDurationMs: number;
    stages: Record<RoughCutV2Stage, RoughCutV2StageMetrics>;
    totalUsage: NormalizedUsage;
  };
};

export function zeroUsage(): NormalizedUsage {
  return { promptTokens: 0, completionTokens: 0, totalTokens: 0 };
}

export function addUsage(
  target: NormalizedUsage,
  delta: NormalizedUsage | null | undefined,
): NormalizedUsage {
  if (!delta) return target;
  target.promptTokens += Math.max(0, Math.round(delta.promptTokens || 0));
  target.completionTokens += Math.max(0, Math.round(delta.completionTokens || 0));
  target.totalTokens += Math.max(0, Math.round(delta.totalTokens || 0));
  return target;
}

export function throwIfAborted(signal?: AbortSignal): void {
  if (!signal?.aborted) return;
  const reason = signal.reason;
  if (reason instanceof Error) throw reason;
  const error = new Error(typeof reason === "string" && reason ? reason : "Rough-cut operation aborted");
  error.name = "AbortError";
  throw error;
}
