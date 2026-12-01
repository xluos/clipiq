// 视频理解、人物证据与剪辑计划领域类型。
// 通过 ../types.ts 兼容入口统一导出。

// Project.kind: v2 在共享底座上分类。旧数据默认 'analysis'。
/** @deprecated v3: videos 表不再区分 kind */
export type ProjectKind = "analysis" | "asset" | "account_video";

export type ShotTranscriptSegment = {
  startSec: number;
  endSec: number;
  text: string;
  speakerId?: string;
  words?: Array<{
    text: string;
    startSec: number;
    endSec: number;
    confidence?: number;
    speakerId?: string;
  }>;
};

export type ShotEventSegment = {
  startSec: number;
  endSec: number;
  summary: string;
  granularity: "shot" | "segment";
  source: "analysis_node" | "shot_description";
  sourceNodeId?: string;
  confidence?: number;
};

// 单个镜头(Shot)— 素材分镜后的最小单位
export type Shot = {
  id: string;
  videoId?: string;                 // v3: 关联到 videos.id
  assetProjectId: string;           // v2 兼容
  shotIndex: number;
  startSec: number;
  endSec: number;
  thumbnailUrl?: string;
  description: string;             // 自动镜头描述
  understandingId?: string;
  boundarySource?: UnderstoodShot["boundarySource"];
  descriptionConfidence?: number;
  evidence?: UnderstandingEvidence[];
  fusedText?: UnderstoodShot["fusedText"];
  shotType?: string;
  cameraMovement?: string;
  usageTags: string[];             // 用户/LLM 标的用途标签: ["开场","转场","B-roll"]
  isFavorite?: boolean;
  eventSegments?: ShotEventSegment[];
  subtitleText?: string;
  subtitleSegments?: ShotTranscriptSegment[];
  transcriptGranularity?: "segment" | "word";
  audioSummary?: string;
  createdAt?: string;
};

export type PersonStatus = "auto" | "confirmed" | "merged";

export type Person = {
  id: string;
  displayName?: string;
  representativeThumbnailUrl?: string;
  status: PersonStatus;
  mergedIntoPersonId?: string;
  appearanceCount?: number;
  videoCount?: number;
  totalScreenTimeSec?: number;
  speakingTimeSec?: number;
  firstSeenAt?: { videoId: string; timeSec: number };
  lastSeenAt?: { videoId: string; timeSec: number };
  createdAt?: string;
  updatedAt?: string;
};

export type PersonAppearance = {
  id: string;
  personId?: string;
  videoId: string;
  shotId?: string;
  trackId: string;
  startSec: number;
  endSec: number;
  confidence: number;
  identityConfidence?: number;
  thumbnailUrl?: string;
  focusBounds?: {
    x: number;
    y: number;
    width: number;
    height: number;
  };
  source: "face_track" | "manual";
  manualLocked?: boolean;
  speakingConfidence?: number;
  createdAt?: string;
  updatedAt?: string;
};

export type SpeakerTrack = {
  id: string;
  videoId: string;
  shotId?: string;
  speakerId: string;
  personId?: string;
  startSec: number;
  endSec: number;
  confidence: number;
  linkConfidence?: number;
  transcriptText?: string;
  manualLocked?: boolean;
  createdAt?: string;
  updatedAt?: string;
};

export type CropSpec = {
  x: number;
  y: number;
  width: number;
  height: number;
};

export type TransformSpec = {
  x: number;
  y: number;
  scaleX: number;
  scaleY: number;
  rotationDeg: number;
  opacity: number;
};

export type EditPlanIssue = {
  code: string;
  message: string;
  path?: string;
  meta?: Record<string, unknown>;
};

export type AnalysisEvidenceQualityIssue = {
  code: string;
  severity: "info" | "warning" | "error";
  message: string;
};

export type AnalysisEvidenceQualityReport = {
  generatedAt: number;
  videoCount: number;
  shotCount: number;
  semantic: {
    capability: "none" | "shot" | "segment";
    describedShotCount: number;
    coverageRatio: number;
    eventSegmentCount: number;
    segmentEventCount: number;
    invalidEventSegmentCount: number;
    segmentCoverageRatio: number;
  };
  transcript: {
    capability: "none" | "segment" | "word";
    segmentCount: number;
    wordTimedSegmentCount: number;
    wordTimingCoverageRatio: number;
    invalidSegmentCount: number;
    videosWithTranscript: number;
    shotCoverageRatio: number;
  };
  identity: {
    capability: "none" | "tracking" | "cross_video";
    appearanceCount: number;
    trustedAppearanceCount: number;
    unassignedAppearanceCount: number;
    untrustedAppearanceCount: number;
    invalidAppearanceCount: number;
    videosWithTracks: number;
    crossVideoPersonCount: number;
  };
  speakers: {
    capability: "none" | "diarized" | "linked";
    trackCount: number;
    invalidTrackCount: number;
    linkedTrackCount: number;
    speakingEvidenceAppearanceCount: number;
    videosWithTracks: number;
  };
  planning: {
    readiness: "ready" | "partial" | "blocked";
    eligibleCandidateCount: number;
    rejectedCandidateCount: number;
    issues: AnalysisEvidenceQualityIssue[];
  };
};

export type TimedWordEvidence = {
  text: string;
  startUs: number;
  endUs: number;
  confidence?: number;
  speakerId?: string;
};

export type VideoClipEventEvidence = {
  startUs: number;
  endUs: number;
  summary: string;
  granularity: "shot" | "segment";
  source: "analysis_node" | "shot_description";
  sourceNodeId?: string;
  confidence?: number;
};

export type VideoClipSubtitleEvidence = {
  startUs: number;
  endUs: number;
  text: string;
  speakerId?: string;
  words?: TimedWordEvidence[];
};

export type VideoClipPersonEvidence = {
  appearanceId: string;
  trackId: string;
  personId?: string;
  startUs: number;
  endUs: number;
  detectionConfidence: number;
  identityConfidence?: number;
  manualConfirmed?: boolean;
  focusBounds?: {
    x: number;
    y: number;
    width: number;
    height: number;
  };
};

export type VideoClipSpeakerEvidence = {
  trackId: string;
  speakerId: string;
  personId?: string;
  startUs: number;
  endUs: number;
  confidence: number;
  linkConfidence?: number;
  manualConfirmed?: boolean;
};

export type VideoClipEvidenceSegment = {
  startUs: number;
  endUs: number;
  eventSummary?: string;
  eventGranularity?: "shot" | "segment";
  subtitleText?: string;
  transcriptGranularity?: "segment" | "word";
  visiblePeople: Array<{
    appearanceId: string;
    trackId: string;
    personId?: string;
  }>;
  activeSpeakers: Array<{
    trackId: string;
    speakerId: string;
    personId?: string;
  }>;
};

export type VideoClipEvidence = {
  eventSummary?: string;
  eventSegments?: VideoClipEventEvidence[];
  transcriptGranularity?: "segment" | "word";
  subtitleSegments?: VideoClipSubtitleEvidence[];
  personAppearances?: VideoClipPersonEvidence[];
  speakerTracks?: VideoClipSpeakerEvidence[];
  personIds?: string[];
  speakerIds?: string[];
  alignedSegments?: VideoClipEvidenceSegment[];
  speechBoundary?: SpeechBoundaryEvidence;
};

export type SpeechBoundaryPoint = {
  status: "safe" | "inside_word" | "inside_utterance";
  boundaryUs: number;
  reason?: "silence" | "utterance_edge" | "punctuation" | "pause"
    | "segment_only" | "continuous_speech";
  word?: string;
  wordStartUs?: number;
  wordEndUs?: number;
};

export type SpeechBoundaryEvidence = {
  start: SpeechBoundaryPoint;
  end: SpeechBoundaryPoint;
};

export type EmotionTone =
  | "neutral"
  | "calm"
  | "warm"
  | "upbeat"
  | "tense"
  | "reflective";

export type ClipEmotion = {
  tone: EmotionTone;
  intensity: number;
  confidence: number;
  reason: string;
  source: "planner";
};

export type PackagingDensity = "minimal" | "standard" | "rich";

export type PacingDensity = "compact" | "balanced" | "relaxed";

export type BuiltinMusicTrack = {
  id: string;
  title: string;
  subtitle: string;
  genre: string;
  mood: EmotionTone;
  bpm: number;
  durationSec: number;
  tags: string[];
  previewUrl?: string;
};

export type RoughCutMusicSelection =
  | { mode: "none" }
  | { mode: "builtin"; trackId: string }
  | {
    mode: "custom";
    filePath: string;
    label?: string;
    mediaUrl?: string;
    bpm?: number;
    durationSec?: number;
  };

export type ClipTechnique =
  | "cold_open"
  | "punch_in"
  | "ken_burns_in"
  | "ken_burns_out"
  | "speed_montage"
  | "beat_cut"
  | "broll_cutaway"
  | "establishing"
  | "reaction"
  | "closing_hold";

export type MotionKeyframe = {
  /** Normalized clip offset in [0, 1]. */
  offsetRatio: number;
  scale: number;
  x?: number;
  y?: number;
};

export type VolumeKeyframe = {
  /** Offset relative to audio clip start in microseconds. */
  offsetUs: number;
  volume: number;
};

export type VideoClip = {
  id: string;
  candidateId?: string;
  shotId: string;
  videoId: string;
  sourcePath: string;
  sourceInUs: number;
  sourceOutUs: number;
  timelineInUs: number;
  speed: number;
  volume: number;
  role?: "primary" | "broll";
  anchorClipId?: string;
  technique?: ClipTechnique | (string & {});
  motionKeyframes?: MotionKeyframe[];
  entryAnimation?: string;
  crop?: CropSpec;
  transform?: TransformSpec;
  selectionReason: string;
  confidence: number;
  emotion?: ClipEmotion;
  evidence?: VideoClipEvidence;
};

export type CaptionCue = {
  id: string;
  startUs: number;
  endUs: number;
  text: string;
  styleId: string;
  sourceClipId?: string;
  sourceStartUs?: number;
  sourceEndUs?: number;
  wordTimings?: Array<{
    text: string;
    startUs: number;
    endUs: number;
    confidence?: number;
    speakerId?: string;
  }>;
  highlights?: Array<{
    text: string;
    startOffset: number;
    endOffset: number;
    startUs: number;
    endUs: number;
    reason: "event_keyword" | "number";
    confidence: number;
  }>;
};

export type AudioClip = {
  id: string;
  kind: "original" | "voiceover" | "music";
  sourcePath?: string;
  label?: string;
  builtinTrackId?: string;
  ttsText?: string;
  anchorClipId?: string;
  timelineInUs: number;
  sourceInUs: number;
  sourceOutUs: number;
  volume: number;
  volumeKeyframes?: VolumeKeyframe[];
  emotionSegmentId?: string;
  mood?: EmotionTone;
  fadeInUs?: number;
  fadeOutUs?: number;
  ducking?: {
    enabled: boolean;
    targetVolume: number;
    duckWindowsUs?: Array<{ startUs: number; endUs: number }>;
  };
  synthesis?: {
    engine: "macos-say";
    voice?: string;
    rateWpm: number;
    textDigest: string;
    synthesizedAt: number;
  };
  beatAnalysis?: AudioBeatAnalysis;
  beatSyncSuggestions?: BeatSyncSuggestion[];
};

export type AudioBeatAnalysis = {
  algorithmVersion: "energy-onset-v1";
  status: "usable" | "low_confidence" | "insufficient_audio";
  sampleRate: number;
  analyzedStartUs: number;
  analyzedEndUs: number;
  bpm?: number;
  confidence: number;
  beatTimesUs: number[];
  reason?: string;
};

export type BeatSyncSuggestion = {
  fromClipId: string;
  toClipId: string;
  boundaryTimeUs: number;
  beatTimeUs: number;
  offsetUs: number;
  confidence: number;
};

export type OverlayTemplateDefinition = {
  key: string;
  version: 1;
  label: string;
  description: string;
  kind: "text" | "sticker";
  textRequired: boolean;
  maxTextLength?: number;
  defaultDurationUs: number;
};

export type OverlayItem = {
  id: string;
  kind: "text" | "image" | "sticker";
  assetPath?: string;
  resourceKey?: string;
  text?: string;
  textStylePreset?:
    | "hero_title"
    | "chapter_capsule"
    | "vlog_note"
    | "punch_word"
    | "punch_handwriting"
    | "punch_bold_pop"
    | "punch_editorial"
    | "punch_mint"
    | (string & {});
  jianyingIntro?: string;
  jianyingOutro?: string;
  anchorClipId?: string;
  anchorOffsetUs?: number;
  startUs: number;
  endUs: number;
  transform: TransformSpec;
  animation?: {
    in?: string;
    out?: string;
  };
};

export type EditTrack =
  | { id: string; kind: "video"; role?: "primary" | "broll"; items: VideoClip[] }
  | { id: string; kind: "audio"; items: AudioClip[] }
  | { id: string; kind: "caption"; items: CaptionCue[] }
  | { id: string; kind: "overlay"; items: OverlayItem[] };

export type EditTransitionType =
  | "cut"
  | "dissolve"
  | "fade"
  | "slide"
  | "flash_white"
  | "zoom_in"
  | "whip_pan"
  | "film_burn"
  | "glitch";

export type EditTransition = {
  id: string;
  fromClipId: string;
  toClipId: string;
  type: EditTransitionType;
  jianyingTransitionName?: string;
  durationUs: number;
};

export type SceneEffectItem = {
  id: string;
  effectKey: "film_glow" | "vignette" | "ccd_flash" | "retro_dv";
  jianyingEffectName: string;
  startUs: number;
  endUs: number;
};

export type EditPlanVariant = {
  groupId: string;
  key: "balanced" | "pace" | "character";
  label: string;
  description: string;
  index: number;
  count: number;
  selectionSignature: string;
};

export type EditPlanStoryOutline = {
  narrativeArc: string;
  chapters: Array<{
    title: string;
    purpose: string;
    candidateIds: string[];
  }>;
};

export type EditPlanCreativeBrief = {
  title: string;
  theme: string;
  logline: string;
  audiencePromise: string;
  hookStrategy: string;
  endingStrategy: string;
  styleKeywords: string[];
  primaryPersonIds: string[];
  editingGoal: string;
};

export type PersonContinuityAudit = {
  primaryPersonIds: string[];
  representedPersonIds: string[];
  unknownIdentityClipCount: number;
  protagonistClipCount: number;
  longestProtagonistGap: number;
  continuityScore: number;
};

export type UnderstandingLevel = "index" | "semantic" | "editing";

export type UnderstandingCapability =
  | "media"
  | "shots"
  | "transcript"
  | "onscreen_text"
  | "shot_descriptions"
  | "persons"
  | "events"
  | "speakers"
  | "word_timing"
  | "chapters"
  | "search_index";

export type EvidenceSource =
  | "ffprobe"
  | "ffmpeg_scene"
  | "whisper"
  | "ocr"
  | "vision_model"
  | "yunet"
  | "sface"
  | "sherpa"
  | "manual"
  | "legacy_analysis";

export type UnderstandingSourceFingerprint = {
  size: number;
  mtimeMs: number;
  sha256?: string;
};

export type UnderstandingEvidence = {
  id: string;
  source: EvidenceSource;
  modelId?: string;
  artifactRef?: string;
  startSec?: number;
  endSec?: number;
  confidence?: number;
};

export type UnderstandingLimitation = {
  capability: UnderstandingCapability;
  code: string;
  message: string;
};

export type OnScreenTextSegment = {
  id: string;
  startSec: number;
  endSec: number;
  text: string;
  normalizedText?: string;
  box?: [number, number, number, number];
  confidence?: number;
  evidenceId: string;
};

export type UnderstandingChapter = {
  id: string;
  startSec: number;
  endSec: number;
  shotIds: string[];
  title?: string;
  summary: string;
  evidenceIds: string[];
};

export type PersonClusterRef = {
  personId: string;
  representativeThumbnailUrl?: string;
  appearanceCount: number;
  confidence?: number;
};

export type UnderstoodShot = {
  id: string;
  videoId: string;
  understandingId: string;
  index: number;
  startSec: number;
  endSec: number;
  boundarySource: "scene_cut" | "fallback_partition" | "manual";
  description?: string;
  descriptionConfidence?: number;
  keyframes: Array<{
    timeSec: number;
    thumbnailUrl: string;
    role: "start" | "middle" | "end" | "salient";
  }>;
  transcriptSegments: ShotTranscriptSegment[];
  onScreenTextSegments?: OnScreenTextSegment[];
  fusedText?: {
    caption: string;
    keywords: string[];
    evidenceIds: string[];
  };
  personIds: string[];
  eventSegments?: ShotEventSegment[];
  evidence: UnderstandingEvidence[];
};

export type VideoUnderstanding = {
  id: string;
  videoId: string;
  schemaVersion: 1;
  pipelineVersion: string;
  sourceFingerprint: UnderstandingSourceFingerprint;
  status: "pending" | "running" | "completed" | "partial" | "failed";
  requestedLevel: UnderstandingLevel;
  completedCapabilities: UnderstandingCapability[];
  durationSec: number;
  language?: string;
  summary?: string;
  shots: UnderstoodShot[];
  chapters?: UnderstandingChapter[];
  persons: PersonClusterRef[];
  limitations: UnderstandingLimitation[];
  generatedAt: string;
  updatedAt: string;
};

/** 下游分析与剪辑共用的、可追溯到时间轴证据的文本投影。 */
export type VideoUnderstandingText = {
  schemaVersion: 1;
  understandingId: string;
  videoId: string;
  summary: string;
  chapters: Array<UnderstandingChapter>;
  shots: Array<{
    shotId: string;
    startSec: number;
    endSec: number;
    text: string;
    visualDescription?: string;
    transcript?: string;
    onScreenText?: string;
    eventSummaries: string[];
    personIds: string[];
    evidenceIds: string[];
  }>;
  generatedAt: string;
};

/** SQLite 中的轻量 canonical 记录；大型证据与完整对象通过 manifest/artifact 装配。 */
export type VideoUnderstandingRecord = Pick<
  VideoUnderstanding,
  | "id"
  | "videoId"
  | "schemaVersion"
  | "pipelineVersion"
  | "sourceFingerprint"
  | "status"
  | "requestedLevel"
  | "completedCapabilities"
  | "language"
  | "summary"
> & {
  manifestPath: string;
  durationMs?: number;
  errorMessage?: string;
  createdAt: string;
  updatedAt: string;
};

export type UnderstandingSearchResult = {
  videoId: string;
  understandingId: string;
  entityType: "video" | "chapter" | "shot" | "event";
  entityId: string;
  startSec: number;
  endSec: number;
  evidenceIds: string[];
  snippet: string;
  score: number;
};

export type UsefulCandidateAssessment = {
  candidateId: string;
  videoId: string;
  verdict: "essential" | "useful" | "filler" | "reject";
  confidence: number;
  usefulRangesUs: Array<{ startUs: number; endUs: number }>;
  duplicateOfCandidateId?: string;
  narrativeRole: string;
  reasonCodes: string[];
};

export type EditorialModelExecutionStage =
  | "curator"
  | "planner"
  | "critic";

/**
 * Configuration asserted by the operator before an editorial model call.
 *
 * `revision` is operator-declared metadata. It is not cryptographic proof of
 * the weights or server revision that executed the request.
 */
export type EditorialOperatorDeclaredModelIdentity = {
  provider: string;
  model: string;
  revision: string;
};

/**
 * The model string copied from `response.model`, when the server supplies it.
 *
 * This is an unsigned server report, not a cryptographic attestation.
 */
export type EditorialServerReportedModel =
  | {
    status: "available";
    source: "response.model";
    model: string;
  }
  | {
    status: "unavailable";
    source: "response.model";
    reason: "response_model_missing";
  };

export type EditorialModelExecutionTraceV1 = {
  schemaVersion: "clipiq.editorial-model-execution-trace/v1";
  stage: EditorialModelExecutionStage;
  seed: number;
  operatorDeclaredIdentity: EditorialOperatorDeclaredModelIdentity;
  serverReportedModel: EditorialServerReportedModel;
  upstreamBindings: Record<string, string>;
  promptDigestSha256: string;
  inputDigestSha256: string;
  outputDigestSha256: string;
  /**
   * Canonical, independent JSON snapshot of the parsed model response.
   * This snapshot intentionally excludes the trace itself.
   */
  parsedOutput: unknown;
  /**
   * Domain-separated digest over every trace field except this digest itself.
   */
  executionDigestSha256: string;
};

export type UsefulContentInventory = {
  version: 1;
  digest: string;
  goal: string;
  assessedAt: number;
  /**
   * Formal editorial runs bind the curator output to a candidate/shot/analysis
   * bundle frozen before Planner execution. Legacy interactive runs may omit
   * this until they are regenerated.
   */
  evidenceBundleDigest?: string;
  /**
   * Current media byte identities keyed by video/material id. A path or mtime
   * alone cannot prove that the rendered source bytes stayed unchanged.
   */
  mediaContentBindings?: Record<string, string>;
  /**
   * Present on formal Curator runs. Optional only for legacy artifacts.
   */
  curatorExecution?: EditorialModelExecutionTraceV1;
  assessments: UsefulCandidateAssessment[];
};

export type MaterialSourceDecision = {
  videoId: string;
  chronologyIndex: number;
  decision: "included" | "excluded";
  reason: string;
  candidateCount: number;
  usefulCandidateCount: number;
  selectedCandidateIds: string[];
  selectedDurationUs: number;
};

export type MaterialAudit = {
  version: 1;
  sourceCount: number;
  analyzedSourceCount: number;
  assessedSourceCount: number;
  includedSourceCount: number;
  excludedSourceCount: number;
  completeness: number;
  complete: boolean;
  decisions: MaterialSourceDecision[];
  createdAt: number;
};

export type UsefulRetentionMetrics = {
  inventoryDigest: string;
  minimumRecall: number;
  uniqueUsefulDurationUs: number;
  retainedUsefulDurationUs: number;
  usefulContentRecall: number;
  usefulUnitCount: number;
  coveredUsefulUnitCount: number;
  usefulCountRecall: number;
  planVideoDurationUs: number;
  wasteRatio: number;
  duplicateWasteRatio: number;
  requiredUsefulDurationUs: number;
  feasibleAtTargetDuration: boolean;
  passed: boolean;
};

export type RenderedPreviewArtifact = {
  planId: string;
  outputPath: string;
  sha256: string;
  durationUs: number;
  frameCount: number;
  audioPresent: boolean;
  createdAt: number;
};

export type RenderedPreviewAnalysis = {
  version: 1;
  artifact: RenderedPreviewArtifact;
  overview: string;
  transcript: string;
  timeline: Array<{
    id: string;
    startUs: number;
    endUs: number;
    visual: string;
    audio: string;
    dialogue: string;
    narrativeRole: string;
    confidence: number;
  }>;
  repetition: Array<{
    startUs: number;
    endUs: number;
    claim: string;
  }>;
  captionObservations: string[];
  endingObservation: string;
  generatedBy: {
    provider: string;
    model: string;
    promptVersion: string;
  };
};

export type VlogReviewReport = {
  version: 1;
  planId: string;
  artifactSha256: string;
  inventoryDigest: string;
  overallScore: number;
  dimensions: {
    narrativeArc: number;
    pacing: number;
    visualContinuity: number;
    audioDialogue: number;
    captionVoiceover: number;
    authenticity: number;
    usefulMaterialUse: number;
    openingEnding: number;
  };
  verdict: "pass" | "revise" | "reject";
  strengths: string[];
  issues: Array<{
    id: string;
    dimension: string;
    severity: "critical" | "major" | "minor";
    claim: string;
    startUs: number;
    endUs: number;
    relatedClipIds: string[];
    relatedCandidateIds: string[];
    confidence: number;
  }>;
  directives: Array<{
    id: string;
    kind: "remove" | "trim" | "move" | "replace" | "insert" | "caption" | "transition" | "voiceover";
    issueIds: string[];
    instruction: string;
    candidateId?: string;
    clipId?: string;
  }>;
  deterministicMetrics: UsefulRetentionMetrics;
  generatedBy: {
    provider: string;
    model: string;
    promptVersion: string;
    independence: "strong" | "medium" | "weak";
  };
  createdAt: number;
};

export type EditScriptArtifact = {
  version: 1;
  planId: string;
  sha256: string;
  goal: string;
  evidenceBundleDigest?: string;
  mediaContentBindings?: Record<string, string>;
  targetDurationUs: number;
  actualDurationUs: number;
  canvas: EditPlan["canvas"];
  color?: {
    lut: Omit<ColorLutConfig, "sourcePath">;
  };
  storyOutline?: EditPlanStoryOutline;
  clips: Array<{
    index: number;
    clipId: string;
    candidateId?: string;
    shotId: string;
    videoId: string;
    sourceInUs: number;
    sourceOutUs: number;
    timelineInUs: number;
    durationUs: number;
    speed: number;
    volume: number;
    crop?: CropSpec;
    transform?: TransformSpec;
    selectionReason: string;
    event: string;
    dialogue: string;
    captions: string[];
    emotion?: ClipEmotion;
  }>;
  voiceovers: Array<{
    id: string;
    anchorClipId?: string;
    timelineInUs: number;
    text: string;
  }>;
  audio: Array<
    Omit<AudioClip, "sourcePath">
    & { sourceBindingDigest?: string }
  >;
  captionCues: CaptionCue[];
  overlays: Array<
    Omit<OverlayItem, "assetPath">
    & { assetBindingDigest?: string }
  >;
  transitions: EditTransition[];
  materialAudit?: MaterialAudit;
  usefulCandidates: Array<{
    candidateId: string;
    videoId: string;
    verdict: UsefulCandidateAssessment["verdict"];
    narrativeRole: string;
    reasonCodes: string[];
    retained: boolean;
  }>;
  deterministicMetrics: UsefulRetentionMetrics;
};

export type EditScriptCriticPromptIdentity = {
  version: string;
  digest: string;
};

export type EditScriptCriticExecutionIdentity = {
  provider: string;
  model: string;
  revision: string;
  prompt: EditScriptCriticPromptIdentity;
  digest: string;
};

export type EditScriptReviewReport = {
  version: 1;
  planId: string;
  scriptSha256: string;
  inventoryDigest: string;
  overallScore: number;
  dimensions: {
    narrativeStructure: number;
    chronology: number;
    sourceCoverage: number;
    clipSelection: number;
    pacingPlan: number;
    dialogueCaption: number;
    openingEnding: number;
    executability: number;
  };
  verdict: "pass" | "revise" | "reject";
  strengths: string[];
  issues: Array<{
    id: string;
    dimension: string;
    severity: "critical" | "major" | "minor";
    claim: string;
    relatedClipIds: string[];
    relatedCandidateIds: string[];
    relatedVideoIds: string[];
    confidence: number;
  }>;
  directives: Array<{
    id: string;
    kind: "remove" | "trim" | "move" | "replace" | "insert" | "caption" | "transition" | "voiceover";
    issueIds: string[];
    instruction: string;
    candidateId?: string;
    clipId?: string;
    videoId?: string;
  }>;
  deterministicMetrics: UsefulRetentionMetrics;
  generatedBy: EditScriptCriticExecutionIdentity;
  /**
   * Present on formal Critic runs. Optional only for legacy artifacts.
   */
  criticExecution?: EditorialModelExecutionTraceV1;
  createdAt: number;
};

export type EditScriptReviewState = {
  status: "pending" | "passed" | "converged" | "limit_reached";
  round: number;
  maxRounds: number;
  targetScore: number;
  review?: EditScriptReviewReport;
  runId?: string;
  completedAt?: number;
};

export type ColorLutConfig = {
  kind: "cube_3d";
  sourcePath: string;
  name: string;
  size: number;
  fileSize: number;
  mtimeMs: number;
  sha256: string;
};

export type EditPlan = {
  id: string;
  version: 1;
  revision?: number;
  parentPlanId?: string;
  sessionId: string;
  status: "draft" | "validated" | "rendered" | "exported";
  canvas: {
    width: number;
    height: number;
    fps: number;
  };
  color?: {
    lut?: ColorLutConfig;
  };
  targetDurationUs: number;
  actualDurationUs: number;
  tracks: EditTrack[];
  transitions: EditTransition[];
  sceneEffects?: SceneEffectItem[];
  emotionSegments?: Array<{
    id: string;
    startUs: number;
    endUs: number;
    tone: EmotionTone;
    intensity: number;
    confidence: number;
    clipIds: string[];
    reason: string;
  }>;
  provenance: {
    goal: string;
    genre: "vlog";
    methodologyIds: string[];
    generatedAt: number;
    plannerProvider?: string;
    plannerModel?: string;
    plannerRevision?: string;
    plannerSeed?: number;
    plannerInputDigest?: string;
    plannerOutput?: unknown;
    /**
     * Present on formal Planner runs. Optional only for legacy artifacts.
     */
    plannerExecution?: EditorialModelExecutionTraceV1;
    storyOutline?: EditPlanStoryOutline;
    creativeBrief?: EditPlanCreativeBrief;
    personContinuity?: PersonContinuityAudit;
    usefulContent?: {
      inventoryDigest: string;
      retention: UsefulRetentionMetrics;
      evidenceBundleDigest?: string;
      mediaContentBindings?: Record<string, string>;
      evaluationRound?: number;
      reviewArtifactSha256?: string;
      reviewScriptSha256?: string;
    };
    materialAudit?: MaterialAudit;
    scriptReview?: EditScriptReviewState;
    evidenceQuality?: AnalysisEvidenceQualityReport;
    variant?: EditPlanVariant;
    packagingDensity?: PackagingDensity;
    pacingDensity?: PacingDensity;
    targetPlatform?: string;
    narrativeSkeleton?: string;
  };
  validation: {
    valid: boolean;
    warnings: EditPlanIssue[];
    errors: EditPlanIssue[];
  };
};

export type EditFeedbackAction =
  | { type: "restore_plan"; targetPlanId: string }
  | { type: "keep_clip"; clipId: string }
  | { type: "delete_clip"; clipId: string }
  | { type: "move_clip"; clipId: string; toIndex: number }
  | { type: "trim_clip"; clipId: string; sourceInUs: number; sourceOutUs: number }
  | {
    type: "replace_clip";
    clipId: string;
    replacementCandidateId: string;
    intent?: string;
  }
  | { type: "update_caption"; cueId: string; text: string }
  | { type: "set_music"; music: AudioClip }
  | { type: "set_music_sequence"; music: AudioClip[] }
  | { type: "remove_music"; audioClipId: string }
  | {
    type: "apply_beat_sync";
    audioClipId: string;
    fromClipId: string;
    toClipId: string;
    beatTimeUs: number;
  }
  | { type: "set_voiceover"; voiceover: AudioClip }
  | { type: "remove_voiceover"; audioClipId: string }
  | { type: "set_lut"; lut: ColorLutConfig | null }
  | {
    type: "set_transition";
    fromClipId: string;
    toClipId: string;
    transitionType: EditTransition["type"];
    durationUs: number;
  }
  | {
    type: "set_overlay_template";
    anchorClipId: string;
    templateKey: string;
    text?: string;
  }
  | { type: "remove_overlay"; overlayId: string };

export type EditFeedbackEvent = {
  id: string;
  sessionId: string;
  planId: string;
  resultingPlanId: string;
  action: EditFeedbackAction;
  beforeRevision: number;
  afterRevision: number;
  createdAt: number;
};

