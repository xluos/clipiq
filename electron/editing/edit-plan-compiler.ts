import { createHash } from "node:crypto";
import type {
  AnalysisEvidenceQualityReport,
  CaptionCue,
  EditPlan,
  EditPlanIssue,
  EditTransitionType,
  MotionKeyframe,
  PersonAppearance,
  Shot,
  SpeakerTrack,
  TransformSpec,
  VideoClip,
  VideoClipSubtitleEvidence,
} from "../../src/types";
import type { PlannerVoiceover } from "./vlog-planner";
import { buildAlignedEvidenceSegments } from "./aligned-evidence";
import {
  validateEditPlan,
  type EditPlanValidationOptions,
  type ShotValidationSource,
} from "./edit-plan-validator";
import { hasUsableWordTimings } from "./transcript-evidence";
import { personAwareCrop } from "./smart-reframe";
import { captionCueFromEvidenceSegment } from "./caption-highlights";
import { buildEmotionSegments } from "./emotion-segments";
import {
  snapSpeechBoundaryForward,
  speechBoundaryEvidence,
} from "./speech-boundaries";
import { preservePostSpeechVisualTail } from "./visual-continuity";

export type PlannerCandidateSelection = {
  candidateId: string;
  shotId: string;
  intent: string;
  confidence: number;
  emotion?: VideoClip["emotion"];
  transition?: EditTransitionType;
  jianyingTransitionName?: string;
  transitionDurationUs?: number;
  speed?: number;
  volume?: number;
  technique?: string;
  motionKeyframes?: MotionKeyframe[];
  entryAnimation?: string;
  transform?: TransformSpec;
};

export type EditPlanShotSource = {
  candidateId: string;
  shot: Shot;
  videoId: string;
  sourcePath: string;
  sourceInUs: number;
  sourceOutUs: number;
  sourceWidth?: number;
  sourceHeight?: number;
  appearances?: PersonAppearance[];
  speakerTracks?: SpeakerTrack[];
};

export type CompileEditPlanOptions = {
  planId: string;
  sessionId: string;
  targetDurationUs: number;
  canvas: EditPlan["canvas"];
  goal: string;
  methodologyIds?: string[];
  generatedAt: number;
  plannerProvider?: string;
  plannerModel?: string;
  /** Immutable model/weights revision supplied by the Planner caller. */
  plannerRevision?: string;
  /** Exact uint32 seed supplied to the Planner request. */
  plannerSeed?: number;
  /** Canonical digest over the exact prompt, seed, model, and sampling config. */
  plannerInputDigest?: string;
  storyOutline?: EditPlan["provenance"]["storyOutline"];
  creativeBrief?: EditPlan["provenance"]["creativeBrief"];
  variant?: EditPlan["provenance"]["variant"];
  evidenceQuality?: AnalysisEvidenceQualityReport;
  maxClipDurationUs?: number;
  minimumIdentityConfidence?: number;
  /**
   * "strict" (default): legacy behavior that trims/stops at targetDurationUs.
   * "soft": preserves all planned clips (including trailing/ending clips) and
   * emits a warning instead of dropping them if actualDurationUs > targetDurationUs.
   */
  targetDurationMode?: "strict" | "soft";
  voiceovers?: PlannerVoiceover[];
  sourceExists?: EditPlanValidationOptions["sourceExists"];
};

export type EditorialPlannerCompiledPlanProjection = {
  id: string;
  version: 1;
  revision?: number;
  parentPlanId?: string;
  sessionId: string;
  status: EditPlan["status"];
  canvas: EditPlan["canvas"];
  color?: EditPlan["color"];
  targetDurationUs: number;
  actualDurationUs: number;
  tracks: EditPlan["tracks"];
  transitions: EditPlan["transitions"];
  emotionSegments?: EditPlan["emotionSegments"];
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
    plannerOutput: {
      selections: unknown;
      voiceover: unknown;
    };
    storyOutline?: EditPlan["provenance"]["storyOutline"];
    creativeBrief?: EditPlan["provenance"]["creativeBrief"];
    evidenceQuality?: EditPlan["provenance"]["evidenceQuality"];
    variant?: EditPlan["provenance"]["variant"];
  };
  validation: EditPlan["validation"];
};

/**
 * Projection used to prove that normalized Planner output compiled into the
 * video and voiceover tracks that are actually rendered.
 */
export function buildEditorialPlannerCompiledPlanProjection(
  plan: EditPlan,
): EditorialPlannerCompiledPlanProjection {
  const plannerOutput = (
    plan.provenance.plannerOutput
    && typeof plan.provenance.plannerOutput === "object"
    && !Array.isArray(plan.provenance.plannerOutput)
      ? plan.provenance.plannerOutput
      : {}
  ) as Record<string, unknown>;
  return {
    id: plan.id,
    version: plan.version,
    ...(plan.revision === undefined ? {} : { revision: plan.revision }),
    ...(plan.parentPlanId === undefined
      ? {}
      : { parentPlanId: plan.parentPlanId }),
    sessionId: plan.sessionId,
    status: plan.status,
    canvas: structuredClone(plan.canvas),
    ...(plan.color === undefined
      ? {}
      : { color: structuredClone(plan.color) }),
    targetDurationUs: plan.targetDurationUs,
    actualDurationUs: plan.actualDurationUs,
    tracks: structuredClone(plan.tracks),
    transitions: structuredClone(plan.transitions),
    ...(plan.emotionSegments === undefined
      ? {}
      : { emotionSegments: structuredClone(plan.emotionSegments) }),
    provenance: {
      goal: plan.provenance.goal,
      genre: plan.provenance.genre,
      methodologyIds: structuredClone(plan.provenance.methodologyIds),
      generatedAt: plan.provenance.generatedAt,
      ...(plan.provenance.plannerProvider === undefined
        ? {}
        : { plannerProvider: plan.provenance.plannerProvider }),
      ...(plan.provenance.plannerModel === undefined
        ? {}
        : { plannerModel: plan.provenance.plannerModel }),
      ...(plan.provenance.plannerRevision === undefined
        ? {}
        : { plannerRevision: plan.provenance.plannerRevision }),
      ...(plan.provenance.plannerSeed === undefined
        ? {}
        : { plannerSeed: plan.provenance.plannerSeed }),
      ...(plan.provenance.plannerInputDigest === undefined
        ? {}
        : { plannerInputDigest: plan.provenance.plannerInputDigest }),
      plannerOutput: {
        selections: structuredClone(plannerOutput.selections),
        voiceover: structuredClone(plannerOutput.voiceover),
      },
      ...(plan.provenance.storyOutline === undefined
        ? {}
        : { storyOutline: structuredClone(plan.provenance.storyOutline) }),
      ...(plan.provenance.creativeBrief === undefined
        ? {}
        : { creativeBrief: structuredClone(plan.provenance.creativeBrief) }),
      ...(plan.provenance.evidenceQuality === undefined
        ? {}
        : { evidenceQuality: structuredClone(plan.provenance.evidenceQuality) }),
      ...(plan.provenance.variant === undefined
        ? {}
        : { variant: structuredClone(plan.provenance.variant) }),
    },
    validation: structuredClone(plan.validation),
  };
}

const US_PER_SECOND = 1_000_000;
const MIN_NON_CUT_TRANSITION_US = 50_000;

function secondsToUs(value: number): number | null {
  if (!Number.isFinite(value) || value < 0) return null;
  const result = Math.round(value * US_PER_SECOND);
  return Number.isSafeInteger(result) ? result : null;
}

function stablePlannerDigest(
  selections: PlannerCandidateSelection[],
  sources: EditPlanShotSource[],
  options: CompileEditPlanOptions,
): string {
  const evidenceQuality = options.evidenceQuality
    ? { ...options.evidenceQuality, generatedAt: 0 }
    : null;
  const canonical = {
    goal: options.goal,
    targetDurationUs: options.targetDurationUs,
    canvas: options.canvas,
    plannerProvider: options.plannerProvider,
    plannerModel: options.plannerModel,
    plannerRevision: options.plannerRevision,
    plannerSeed: options.plannerSeed,
    methodologyIds: [...new Set(options.methodologyIds || [])].sort(),
    minimumIdentityConfidence: options.minimumIdentityConfidence,
    ...(options.targetDurationMode ? { targetDurationMode: options.targetDurationMode } : {}),
    variant: options.variant,
    storyOutline: options.storyOutline,
    creativeBrief: options.creativeBrief,
    evidenceQuality,
    selections,
    voiceovers: options.voiceovers || [],
    sources: sources
      .map((source) => ({
        candidateId: source.candidateId,
        shotId: source.shot.id,
        videoId: source.videoId,
        sourcePath: source.sourcePath,
        startSec: source.shot.startSec,
        endSec: source.shot.endSec,
        sourceInUs: source.sourceInUs,
        sourceOutUs: source.sourceOutUs,
        description: source.shot.description,
        usageTags: [...new Set(source.shot.usageTags || [])].sort(),
        eventSegments: (source.shot.eventSegments || [])
          .map((segment) => ({
            startSec: segment.startSec,
            endSec: segment.endSec,
            summary: segment.summary,
            granularity: segment.granularity,
            source: segment.source,
            sourceNodeId: segment.sourceNodeId,
            confidence: segment.confidence,
          }))
          .sort((left, right) =>
            left.startSec - right.startSec
            || left.endSec - right.endSec
            || left.summary.localeCompare(right.summary)),
        subtitleSegments: (source.shot.subtitleSegments || [])
          .map((segment) => ({
            startSec: segment.startSec,
            endSec: segment.endSec,
            text: segment.text,
            speakerId: segment.speakerId,
            words: (segment.words || []).map((word) => ({
              text: word.text,
              startSec: word.startSec,
              endSec: word.endSec,
              confidence: word.confidence,
              speakerId: word.speakerId,
            })),
          }))
          .sort((left, right) =>
            left.startSec - right.startSec
            || left.endSec - right.endSec
            || left.text.localeCompare(right.text)),
        sourceWidth: source.sourceWidth,
        sourceHeight: source.sourceHeight,
        appearances: (source.appearances || [])
          .filter((appearance) => appearance.videoId === source.videoId)
          .map((appearance) => ({
            id: appearance.id,
            videoId: appearance.videoId,
            trackId: appearance.trackId,
            personId: appearance.personId,
            startSec: appearance.startSec,
            endSec: appearance.endSec,
            confidence: appearance.confidence,
            identityConfidence: appearance.identityConfidence,
            manualLocked: appearance.manualLocked,
            focusBounds: appearance.focusBounds,
          }))
          .sort((a, b) => a.id.localeCompare(b.id)),
        speakerTracks: (source.speakerTracks || [])
          .filter((track) => track.videoId === source.videoId)
          .map((track) => ({
            id: track.id,
            videoId: track.videoId,
            speakerId: track.speakerId,
            personId: track.personId,
            startSec: track.startSec,
            endSec: track.endSec,
            confidence: track.confidence,
            linkConfidence: track.linkConfidence,
            manualLocked: track.manualLocked,
          }))
          .sort((a, b) => a.id.localeCompare(b.id)),
      }))
      .sort((a, b) => a.candidateId.localeCompare(b.candidateId)),
  };
  return createHash("sha256").update(JSON.stringify(canonical)).digest("hex");
}

function overlaps(
  startUs: number,
  endUs: number,
  itemStartSec: number,
  itemEndSec: number,
): boolean {
  const itemStartUs = secondsToUs(itemStartSec);
  const itemEndUs = secondsToUs(itemEndSec);
  return itemStartUs != null
    && itemEndUs != null
    && itemStartUs < endUs
    && itemEndUs > startUs;
}

export function shotSubtitleEvidence(shot: Shot): VideoClipSubtitleEvidence[] {
  return (shot.subtitleSegments || []).flatMap((segment) => {
    const startUs = secondsToUs(segment.startSec);
    const endUs = secondsToUs(segment.endSec);
    const text = String(segment.text || "").trim();
    if (startUs == null || endUs == null || endUs <= startUs || !text) return [];
    const words = hasUsableWordTimings(segment)
      ? (segment.words || []).flatMap((word) => {
        const wordStartUs = secondsToUs(word.startSec);
        const wordEndUs = secondsToUs(word.endSec);
        const wordText = String(word.text || "").trim();
        if (
          wordStartUs == null
          || wordEndUs == null
          || wordEndUs <= wordStartUs
          || !wordText
        ) return [];
        return [{
          text: wordText,
          startUs: wordStartUs,
          endUs: wordEndUs,
          ...(word.speakerId ? { speakerId: word.speakerId } : {}),
          ...(Number.isFinite(word.confidence)
            ? { confidence: Number(word.confidence) }
            : {}),
        }];
      })
      : [];
    return [{
      startUs,
      endUs,
      text,
      ...(segment.speakerId ? { speakerId: segment.speakerId } : {}),
      ...(words.length ? { words } : {}),
    }];
  });
}

function clipSubtitleEvidence(
  segments: VideoClipSubtitleEvidence[],
  sourceInUs: number,
  sourceOutUs: number,
): VideoClipSubtitleEvidence[] {
  return segments.flatMap((segment) => {
    if (segment.startUs >= sourceOutUs || segment.endUs <= sourceInUs) return [];
    const fullyContained = segment.startUs >= sourceInUs
      && segment.endUs <= sourceOutUs;
    const words = (segment.words || []).filter((word) =>
      word.startUs >= sourceInUs && word.endUs <= sourceOutUs);
    if ((segment.words?.length && words.length === 0) || (!segment.words?.length && !fullyContained)) {
      return [];
    }
    return [{
      ...segment,
      startUs: words.length ? words[0].startUs : segment.startUs,
      endUs: words.length ? words.at(-1)!.endUs : segment.endUs,
      text: words.length
        ? words.map((word) => word.text).join("").trim()
        : segment.text,
      ...(words.length ? { words } : { words: undefined }),
    }];
  });
}

function buildEvidence(
  source: EditPlanShotSource,
  sourceInUs: number,
  sourceOutUs: number,
  minimumIdentityConfidence?: number,
): VideoClip["evidence"] {
  const fullSubtitleSegments = shotSubtitleEvidence(source.shot);
  const eventSegments = (source.shot.eventSegments || []).flatMap((segment) => {
    const startUs = secondsToUs(segment.startSec);
    const endUs = secondsToUs(segment.endSec);
    const summary = String(segment.summary || "").trim();
    if (
      startUs == null
      || endUs == null
      || endUs <= sourceInUs
      || startUs >= sourceOutUs
      || endUs <= startUs
      || !summary
    ) {
      return [];
    }
    return [{
      startUs: Math.max(startUs, sourceInUs),
      endUs: Math.min(endUs, sourceOutUs),
      summary,
      granularity: segment.granularity,
      source: segment.source,
      ...(segment.sourceNodeId ? { sourceNodeId: segment.sourceNodeId } : {}),
      ...(Number.isFinite(segment.confidence)
        ? { confidence: Number(segment.confidence) }
        : {}),
    }];
  });
  const subtitleSegments = clipSubtitleEvidence(
    fullSubtitleSegments,
    sourceInUs,
    sourceOutUs,
  );

  const personAppearances = (source.appearances || []).flatMap((appearance) => {
    if (
      appearance.videoId !== source.videoId
      || !overlaps(sourceInUs, sourceOutUs, appearance.startSec, appearance.endSec)
    ) return [];
    const appearanceStartUs = secondsToUs(appearance.startSec);
    const appearanceEndUs = secondsToUs(appearance.endSec);
    if (appearanceStartUs == null || appearanceEndUs == null) return [];
    const personId = appearance.personId && (
      appearance.manualLocked
      || (
        minimumIdentityConfidence != null
        && appearance.identityConfidence != null
        && appearance.identityConfidence >= minimumIdentityConfidence
      )
    )
      ? appearance.personId
      : undefined;
    return [{
      appearanceId: appearance.id,
      trackId: appearance.trackId,
      ...(personId ? { personId } : {}),
      startUs: Math.max(sourceInUs, appearanceStartUs),
      endUs: Math.min(sourceOutUs, appearanceEndUs),
      detectionConfidence: appearance.confidence,
      ...(appearance.identityConfidence == null
        ? {}
        : { identityConfidence: appearance.identityConfidence }),
      ...(appearance.manualLocked ? { manualConfirmed: true } : {}),
      ...(appearance.focusBounds ? { focusBounds: appearance.focusBounds } : {}),
    }];
  });
  const timedSpeakerTracks = (source.speakerTracks || []).flatMap((track) => {
    if (
      track.videoId !== source.videoId
      || !overlaps(sourceInUs, sourceOutUs, track.startSec, track.endSec)
    ) return [];
    const trackStartUs = secondsToUs(track.startSec);
    const trackEndUs = secondsToUs(track.endSec);
    if (trackStartUs == null || trackEndUs == null) return [];
    const linkedPersonId = track.personId && (
      track.manualLocked
      || (
        minimumIdentityConfidence != null
        && track.linkConfidence != null
        && track.linkConfidence >= minimumIdentityConfidence
      )
    )
      ? track.personId
      : undefined;
    return [{
      trackId: track.id,
      speakerId: track.speakerId,
      ...(linkedPersonId ? { personId: linkedPersonId } : {}),
      startUs: Math.max(sourceInUs, trackStartUs),
      endUs: Math.min(sourceOutUs, trackEndUs),
      confidence: track.confidence,
      ...(track.linkConfidence == null ? {} : { linkConfidence: track.linkConfidence }),
      ...(track.manualLocked ? { manualConfirmed: true } : {}),
    }];
  });
  const personIds = [...new Set(personAppearances
    .map((appearance) => appearance.personId)
    .filter((personId): personId is string => Boolean(personId)))].sort();
  const speakerIds = [...new Set(timedSpeakerTracks
    .map((track) => track.speakerId)
    .filter(Boolean))].sort();
  const transcriptGranularity = subtitleSegments.length
    ? subtitleSegments.every((segment) => segment.words?.length)
      ? "word" as const
      : "segment" as const
    : undefined;
  const eventSummary = [...new Set(
    (
      eventSegments.some((segment) => segment.granularity === "segment")
        ? eventSegments.filter((segment) => segment.granularity === "segment")
        : eventSegments
    )
      .map((segment) => segment.summary)
      .filter(Boolean),
  )].join(" → ") || source.shot.description;
  const shotStartUs = secondsToUs(source.shot.startSec);
  const shotEndUs = secondsToUs(source.shot.endSec);
  const boundaries = speechBoundaryEvidence(
    fullSubtitleSegments,
    sourceInUs,
    sourceOutUs,
  );
  if (sourceInUs === shotStartUs) {
    boundaries.start = {
      status: "safe",
      boundaryUs: sourceInUs,
      reason: "utterance_edge",
    };
  }
  if (sourceOutUs === shotEndUs) {
    boundaries.end = {
      status: "safe",
      boundaryUs: sourceOutUs,
      reason: "utterance_edge",
    };
  }
  const alignedSegments = buildAlignedEvidenceSegments({
    startUs: sourceInUs,
    endUs: sourceOutUs,
    eventSummary,
    eventSegments,
    transcriptGranularity,
    subtitleSegments,
    personAppearances,
    speakerTracks: timedSpeakerTracks,
  });

  const evidence: NonNullable<VideoClip["evidence"]> = {
    ...(eventSummary ? { eventSummary } : {}),
    ...(eventSegments.length ? { eventSegments } : {}),
    ...(transcriptGranularity ? { transcriptGranularity } : {}),
    ...(subtitleSegments.length ? { subtitleSegments } : {}),
    ...(personAppearances.length ? { personAppearances } : {}),
    ...(timedSpeakerTracks.length ? { speakerTracks: timedSpeakerTracks } : {}),
    ...(personIds.length ? { personIds } : {}),
    ...(speakerIds.length ? { speakerIds } : {}),
    speechBoundary: boundaries,
    alignedSegments,
  };
  return Object.keys(evidence).length ? evidence : undefined;
}

export function compileEditPlan(
  selections: PlannerCandidateSelection[],
  sources: EditPlanShotSource[],
  options: CompileEditPlanOptions,
): EditPlan {
  if (
    options.plannerSeed !== undefined
    && (
      !Number.isSafeInteger(options.plannerSeed)
      || options.plannerSeed < 0
      || options.plannerSeed > 0xffff_ffff
    )
  ) {
    throw new Error("plannerSeed 必须是 0～4294967295 的安全整数。");
  }
  const compileErrors: EditPlanIssue[] = [];
  const compileWarnings: EditPlanIssue[] = [];
  const isSoftTarget = options.targetDurationMode === "soft";
  const sourceByCandidateId = new Map<string, EditPlanShotSource>();
  const validationSources = new Map<string, ShotValidationSource>();

  for (const source of sources) {
    const shotId = source.shot.id;
    const shotStartUs = secondsToUs(source.shot.startSec);
    const shotEndUs = secondsToUs(source.shot.endSec);
    if (
      !source.candidateId
      || !shotId
      || shotStartUs == null
      || shotEndUs == null
      || shotEndUs <= shotStartUs
      || !Number.isSafeInteger(source.sourceInUs)
      || !Number.isSafeInteger(source.sourceOutUs)
      || source.sourceInUs < shotStartUs
      || source.sourceOutUs > shotEndUs
      || source.sourceOutUs <= source.sourceInUs
    ) {
      compileErrors.push({
        code: "INVALID_CANDIDATE_SOURCE",
        message: "候选窗口没有可解析的真实 Shot 时间范围。",
        path: `sources.${source.candidateId || shotId || "(missing)"}`,
      });
      continue;
    }
    if (sourceByCandidateId.has(source.candidateId)) {
      compileErrors.push({
        code: "DUPLICATE_SOURCE_CANDIDATE",
        message: "候选素材中出现重复 candidateId。",
        path: `sources.${source.candidateId}`,
      });
      continue;
    }
    sourceByCandidateId.set(source.candidateId, source);
    validationSources.set(shotId, {
      shotId,
      videoId: source.videoId,
      sourcePath: source.sourcePath,
      startUs: shotStartUs,
      endUs: shotEndUs,
      subtitleSegments: shotSubtitleEvidence(source.shot),
    });
  }

  const clips: VideoClip[] = [];
  const clipSelections: PlannerCandidateSelection[] = [];
  const seenCandidateIds = new Set<string>();
  let timelineUs = 0;

  for (const [index, selection] of selections.entries()) {
    if (!selection.candidateId) {
      compileErrors.push({
        code: "MISSING_SELECTION_CANDIDATE",
        message: "Planner 返回了缺少 candidateId 的选择。",
        path: `selections[${index}].candidateId`,
      });
      continue;
    }
    if (seenCandidateIds.has(selection.candidateId)) {
      compileErrors.push({
        code: "DUPLICATE_SELECTION_CANDIDATE",
        message: "Planner 重复选择了同一个候选窗口。",
        path: `selections[${index}].candidateId`,
        meta: { candidateId: selection.candidateId },
      });
      continue;
    }
    seenCandidateIds.add(selection.candidateId);

    const source = sourceByCandidateId.get(selection.candidateId);
    if (!source) {
      compileErrors.push({
        code: "UNKNOWN_SELECTION_CANDIDATE",
        message: "Planner 引用了候选集之外的候选窗口。",
        path: `selections[${index}].candidateId`,
        meta: { candidateId: selection.candidateId },
      });
      continue;
    }
    if (selection.shotId !== source.shot.id) {
      compileErrors.push({
        code: "CANDIDATE_SHOT_MISMATCH",
        message: "Planner 候选窗口与解析后的 Shot 不一致。",
        path: `selections[${index}]`,
      });
      continue;
    }
    if (!isSoftTarget && timelineUs >= options.targetDurationUs) continue;

    const speed = selection.speed != null && Number.isFinite(selection.speed) && selection.speed > 0
      ? selection.speed
      : 1;
    const volume = selection.volume != null && Number.isFinite(selection.volume) && selection.volume >= 0
      ? selection.volume
      : 1;
    const fullDurationUs = source.sourceOutUs - source.sourceInUs;
    const maxClipDurationUs = options.maxClipDurationUs && options.maxClipDurationUs > 0
      ? Math.min(fullDurationUs, options.maxClipDurationUs)
      : fullDurationUs;
    const remainingUs = Math.max(0, options.targetDurationUs - timelineUs);
    const remainingSourceUs = Math.round(remainingUs * speed);
    const desiredDurationUs = isSoftTarget
      ? maxClipDurationUs
      : Math.min(maxClipDurationUs, remainingSourceUs);
    const fullSubtitles = shotSubtitleEvidence(source.shot);
    const desiredSourceOutUs = source.sourceInUs + desiredDurationUs;
    const speechSafeSourceOutUs = snapSpeechBoundaryForward(
      fullSubtitles,
      desiredSourceOutUs,
      source.sourceOutUs,
    );
    const fullEvents = (source.shot.eventSegments || []).flatMap((segment) => {
      const startUs = secondsToUs(segment.startSec);
      const endUs = secondsToUs(segment.endSec);
      if (startUs == null || endUs == null || endUs <= startUs) return [];
      return [{
        startUs,
        endUs,
        summary: segment.summary,
        granularity: segment.granularity,
        source: segment.source,
        ...(segment.sourceNodeId ? { sourceNodeId: segment.sourceNodeId } : {}),
        ...(segment.confidence == null ? {} : { confidence: segment.confidence }),
      }];
    });
    const sourceOutUs = preservePostSpeechVisualTail(
      speechSafeSourceOutUs,
      source.sourceOutUs,
      fullSubtitles,
      fullEvents,
    );
    const durationUs = sourceOutUs - source.sourceInUs;
    const renderedDurationUs = Math.round(durationUs / speed);
    if (durationUs <= 0 || renderedDurationUs <= 0) continue;

    const clipAppearances = (source.appearances || []).filter((appearance) => (
      appearance.videoId === source.videoId
      && overlaps(source.sourceInUs, sourceOutUs, appearance.startSec, appearance.endSec)
    ));
    const crop = personAwareCrop({
      sourceWidth: source.sourceWidth,
      sourceHeight: source.sourceHeight,
      canvas: options.canvas,
      appearances: clipAppearances,
    });
    clips.push({
      id: `${options.planId}-video-${clips.length + 1}`,
      candidateId: selection.candidateId,
      shotId: source.shot.id,
      videoId: source.videoId,
      sourcePath: source.sourcePath,
      sourceInUs: source.sourceInUs,
      sourceOutUs,
      timelineInUs: timelineUs,
      speed,
      volume,
      ...(selection.technique ? { technique: selection.technique } : {}),
      ...(selection.motionKeyframes?.length ? { motionKeyframes: structuredClone(selection.motionKeyframes) } : {}),
      ...(selection.entryAnimation ? { entryAnimation: selection.entryAnimation } : {}),
      ...(selection.transform ? { transform: structuredClone(selection.transform) } : {}),
      ...(crop ? { crop } : {}),
      selectionReason: selection.intent,
      confidence: selection.confidence,
      ...(selection.emotion ? { emotion: structuredClone(selection.emotion) } : {}),
      evidence: buildEvidence(
        source,
        source.sourceInUs,
        sourceOutUs,
        options.minimumIdentityConfidence,
      ),
    });
    clipSelections.push(selection);
    timelineUs += renderedDurationUs;
  }

  const clipRenderedDurationUs = (clip: VideoClip): number =>
    Math.max(0, Math.round((clip.sourceOutUs - clip.sourceInUs) / clip.speed));

  const transitions: EditPlan["transitions"] = [];
  let cursorTimelineUs = 0;
  for (let i = 0; i < clips.length; i += 1) {
    const clip = clips[i];
    const clipDurUs = clipRenderedDurationUs(clip);
    if (i === 0) {
      clip.timelineInUs = 0;
      cursorTimelineUs = clipDurUs;
      continue;
    }
    const prevClip = clips[i - 1];
    const prevDurUs = clipRenderedDurationUs(prevClip);
    const selection = clipSelections[i];
    const requested = selection?.transition || "cut";
    let type: EditPlan["transitions"][number]["type"] = requested;
    let durationUs = 0;
    if (requested !== "cut") {
      const nominalUs =
        selection?.transitionDurationUs != null
        && Number.isSafeInteger(selection.transitionDurationUs)
        && selection.transitionDurationUs > 0
          ? selection.transitionDurationUs
          : requested === "fade"
            ? 350_000
            : 250_000;
      const maxAllowedUs = Math.floor(Math.min(prevDurUs, clipDurUs) / 2);
      const clampedUs = Math.min(nominalUs, maxAllowedUs);
      if (clampedUs < MIN_NON_CUT_TRANSITION_US) {
        type = "cut";
        durationUs = 0;
        compileWarnings.push({
          code: "TRANSITION_FALLBACK_TO_CUT",
          message: "相邻片段过短，非硬切转场已降级为硬切。",
          path: `transitions[${i - 1}]`,
          meta: {
            fromClipId: prevClip.id,
            toClipId: clip.id,
            requestedType: requested,
            maxAllowedUs,
          },
        });
      } else {
        durationUs = clampedUs;
      }
    }
    const timelineInUs = prevClip.timelineInUs + prevDurUs - durationUs;
    clip.timelineInUs = timelineInUs;
    cursorTimelineUs = Math.max(cursorTimelineUs, timelineInUs + clipDurUs);
    transitions.push({
      id: `${options.planId}-transition-${i}`,
      fromClipId: prevClip.id,
      toClipId: clip.id,
      type,
      ...(type !== "cut" && selection?.jianyingTransitionName
        ? { jianyingTransitionName: selection.jianyingTransitionName }
        : {}),
      durationUs,
    });
  }
  timelineUs = cursorTimelineUs;

  if (isSoftTarget && timelineUs > options.targetDurationUs) {
    compileWarnings.push({
      code: "TARGET_DURATION_SOFT_EXCEEDED",
      message: "软目标时长模式下保留了全部规划片段，实际时长超出目标时长。",
      path: "actualDurationUs",
      meta: {
        targetDurationUs: options.targetDurationUs,
        actualDurationUs: timelineUs,
        overflowUs: timelineUs - options.targetDurationUs,
      },
    });
  }

  const captions: CaptionCue[] = clips.flatMap((clip) =>
    (clip.evidence?.subtitleSegments || []).flatMap((segment, index) => {
      const cue = captionCueFromEvidenceSegment(clip, segment, index);
      return cue ? [cue] : [];
    }));
  const voiceovers = (options.voiceovers || []).flatMap((voiceover, index) => {
    const anchorIndex = clips.findIndex((clip) =>
      clip.candidateId === voiceover.afterCandidateId);
    const anchorClip = anchorIndex >= 0 ? clips[anchorIndex + 1] : undefined;
    if (!anchorClip) {
      compileErrors.push({
        code: "VOICEOVER_ANCHOR_MISSING",
        message: "旁白锚点没有对应的后续镜头。",
        path: `voiceovers[${index}].afterCandidateId`,
        meta: { afterCandidateId: voiceover.afterCandidateId },
      });
      return [];
    }
    const durationUs = Math.min(
      Math.max(600_000, Math.round(voiceover.text.length / 4.5 * US_PER_SECOND)),
      Math.round((anchorClip.sourceOutUs - anchorClip.sourceInUs) / anchorClip.speed),
    );
    return [{
      id: `${options.planId}-voiceover-${index + 1}`,
      kind: "voiceover" as const,
      ttsText: voiceover.text,
      anchorClipId: anchorClip.id,
      timelineInUs: anchorClip.timelineInUs,
      sourceInUs: 0,
      sourceOutUs: durationUs,
      volume: 1,
      fadeInUs: Math.min(80_000, Math.floor(durationUs / 4)),
      fadeOutUs: Math.min(120_000, Math.floor(durationUs / 4)),
    }];
  });
  const emotionSegments = buildEmotionSegments(clips, timelineUs);
  const basePlan: EditPlan = {
    id: options.planId,
    version: 1,
    revision: 1,
    sessionId: options.sessionId,
    status: "draft",
    canvas: options.canvas,
    targetDurationUs: options.targetDurationUs,
    actualDurationUs: timelineUs,
    tracks: [
      {
        id: `${options.planId}-video-track-1`,
        kind: "video",
        items: clips,
      },
      ...(captions.length > 0 ? [{
        id: `${options.planId}-caption-track-1`,
        kind: "caption" as const,
        items: captions,
      }] : []),
      ...(voiceovers.length > 0 ? [{
        id: `${options.planId}-audio-track-1`,
        kind: "audio" as const,
        items: voiceovers,
      }] : []),
    ],
    transitions,
    ...(emotionSegments.length > 0 ? { emotionSegments } : {}),
    provenance: {
      goal: options.goal,
      genre: "vlog",
      methodologyIds: [...new Set(options.methodologyIds || [])],
      generatedAt: options.generatedAt,
      ...(options.plannerProvider ? { plannerProvider: options.plannerProvider } : {}),
      ...(options.plannerModel ? { plannerModel: options.plannerModel } : {}),
      ...(options.plannerRevision === undefined
        ? {}
        : { plannerRevision: options.plannerRevision }),
      ...(options.plannerSeed === undefined
        ? {}
        : { plannerSeed: options.plannerSeed }),
      plannerInputDigest: options.plannerInputDigest
        ?? stablePlannerDigest(selections, sources, options),
      plannerOutput: {
        selections,
        voiceover: options.voiceovers || [],
      },
      ...(options.storyOutline
        ? { storyOutline: structuredClone(options.storyOutline) }
        : {}),
      ...(options.creativeBrief
        ? { creativeBrief: structuredClone(options.creativeBrief) }
        : {}),
      ...(options.variant ? { variant: structuredClone(options.variant) } : {}),
      ...(options.evidenceQuality ? { evidenceQuality: options.evidenceQuality } : {}),
    },
    validation: {
      valid: false,
      warnings: [],
      errors: [],
    },
  };

  const validation = validateEditPlan(basePlan, {
    shots: validationSources,
    sourceExists: options.sourceExists,
  });
  const errors = [...compileErrors, ...validation.errors];
  const warnings = [...compileWarnings, ...validation.warnings];
  return {
    ...basePlan,
    status: errors.length === 0 ? "validated" : "draft",
    validation: {
      valid: errors.length === 0,
      warnings,
      errors,
    },
  };
}
