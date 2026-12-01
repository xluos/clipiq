import type {
  CaptionCue,
  EditPlan,
  Shot,
  VideoClipSubtitleEvidence,
} from "../../../src/types";
import {
  compileEditPlan,
  shotSubtitleEvidence,
  type EditPlanShotSource,
  type PlannerCandidateSelection,
} from "../edit-plan-compiler";
import { validateEditPlan, type ShotValidationSource } from "../edit-plan-validator";
import {
  classifySpeechBoundary,
  speechSafeCutBoundaries,
} from "../speech-boundaries";
import type { PlannerVoiceover } from "../vlog-planner";
import {
  applyPreCompileCraftRules,
  enrichCompiledPlanWithCraft,
} from "./craft-engine";
import type {
  BoundaryGuardAdjustment,
  BoundaryGuardResult,
  EditingPlaybook,
  FreeformRoughCutDraft,
  GuardedClip,
  MaterialUnderstanding,
  PreparedBgmContext,
  RoughCutSourceVideo,
  StoryStructure,
} from "./types";

const US_PER_SECOND = 1_000_000;
const DEFAULT_MAX_SNAP_WINDOW_US = 600_000; // ±0.6s
const DEFAULT_MAX_MERGE_GAP_US = 350_000;   // 0.35s
const DEFAULT_MIN_CLIP_DURATION_US = 250_000; // 0.25s

export type BoundaryGuardOptions = {
  planId: string;
  sessionId: string;
  canvas?: EditPlan["canvas"];
  goal: string;
  targetDurationSec?: number;
  generatedAt?: number;
  plannerProvider?: string;
  plannerModel?: string;
  storyStructure?: StoryStructure;
  materials?: MaterialUnderstanding[];
  playbook?: EditingPlaybook;
  bgm?: PreparedBgmContext;
  maxSnapWindowSec?: number;
  maxMergeGapSec?: number;
  minClipDurationSec?: number;
  sourceExists?: (sourcePath: string) => boolean;
};

function secToUs(sec: number): number {
  return Math.max(0, Math.round(sec * US_PER_SECOND));
}

function buildSyntheticShot(video: RoughCutSourceVideo): Shot {
  return {
    id: `v2-shot-${video.videoId}`,
    videoId: video.videoId,
    assetProjectId: video.videoId,
    shotIndex: 1,
    startSec: 0,
    endSec: Math.max(0.1, video.durationSec),
    description: video.title,
    usageTags: [],
    ...(video.transcriptSegments?.length
      ? {
          subtitleSegments: video.transcriptSegments,
          transcriptGranularity: video.transcriptSegments.every((seg) => seg.words?.length)
            ? "word" as const
            : "segment" as const,
        }
      : {}),
  };
}

function collectSafeStartBoundaries(
  subtitles: VideoClipSubtitleEvidence[],
  videoDurationUs: number,
): number[] {
  const candidates = new Set<number>([0, videoDurationUs]);
  for (const safe of speechSafeCutBoundaries(subtitles, 0, videoDurationUs)) {
    candidates.add(safe);
  }
  for (const seg of subtitles) {
    candidates.add(Math.max(0, Math.min(videoDurationUs, seg.startUs)));
    candidates.add(Math.max(0, Math.min(videoDurationUs, seg.endUs)));
    for (const word of seg.words || []) {
      candidates.add(Math.max(0, Math.min(videoDurationUs, word.startUs)));
      candidates.add(Math.max(0, Math.min(videoDurationUs, word.endUs)));
    }
  }
  return [...candidates]
    .filter((value) =>
      Number.isSafeInteger(value)
      && value >= 0
      && value <= videoDurationUs
      && classifySpeechBoundary(subtitles, value).status === "safe")
    .sort((a, b) => a - b);
}

export function snapRangeToSpeechBoundaries(input: {
  startUs: number;
  endUs: number;
  videoDurationUs: number;
  subtitles: VideoClipSubtitleEvidence[];
  maxSnapWindowUs: number;
  minClipDurationUs: number;
}): {
  startUs: number;
  endUs: number;
  snappedStart: boolean;
  snappedEnd: boolean;
} {
  let { startUs, endUs } = input;
  let snappedStart = false;
  let snappedEnd = false;
  const { videoDurationUs, subtitles, maxSnapWindowUs, minClipDurationUs } = input;
  if (subtitles.length === 0 || maxSnapWindowUs <= 0) {
    return { startUs, endUs, snappedStart, snappedEnd };
  }

  const safePoints = collectSafeStartBoundaries(subtitles, videoDurationUs);

  const startBoundary = classifySpeechBoundary(subtitles, startUs);
  if (startBoundary.status !== "safe") {
    const backwardCandidates = safePoints.filter(
      (pt) => pt < startUs && startUs - pt <= maxSnapWindowUs && endUs - pt >= minClipDurationUs,
    );
    const backward = backwardCandidates.at(-1);
    if (backward != null) {
      startUs = backward;
      snappedStart = true;
    } else {
      const forward = safePoints.find(
        (pt) => pt > startUs && pt - startUs <= maxSnapWindowUs && endUs - pt >= minClipDurationUs,
      );
      if (forward != null) {
        startUs = forward;
        snappedStart = true;
      }
    }
  }

  const endBoundary = classifySpeechBoundary(subtitles, endUs);
  if (endBoundary.status !== "safe") {
    const forward = safePoints.find(
      (pt) => pt > endUs && pt - endUs <= maxSnapWindowUs && pt - startUs >= minClipDurationUs,
    );
    if (forward != null) {
      endUs = forward;
      snappedEnd = true;
    } else {
      const backwardCandidates = safePoints.filter(
        (pt) => pt < endUs && endUs - pt <= maxSnapWindowUs && pt - startUs >= minClipDurationUs,
      );
      const backward = backwardCandidates.at(-1);
      if (backward != null) {
        endUs = backward;
        snappedEnd = true;
      }
    }
  }

  return { startUs, endUs, snappedStart, snappedEnd };
}

export function mergeAdjacentSameSourceClips(
  clips: GuardedClip[],
  maxMergeGapUs: number,
): {
  merged: GuardedClip[];
  adjustments: BoundaryGuardAdjustment[];
} {
  const merged: GuardedClip[] = [];
  const adjustments: BoundaryGuardAdjustment[] = [];

  for (const [index, clip] of clips.entries()) {
    const prev = merged.at(-1);
    const sameSource = prev != null
      && prev.videoId === clip.videoId
      && prev.speed === clip.speed
      && prev.volume === clip.volume
      && clip.transition === "cut";

    if (prev && sameSource) {
      const gapUs = clip.sourceInUs - prev.sourceOutUs;
      const isSmallForwardGap = gapUs >= 0 && gapUs <= maxMergeGapUs;
      const isMonotonicOverlap =
        clip.sourceInUs >= prev.sourceInUs
        && clip.sourceInUs <= prev.sourceOutUs
        && clip.sourceOutUs >= prev.sourceOutUs;

      if (isSmallForwardGap || isMonotonicOverlap) {
        const previousEndUs = prev.sourceOutUs;
        prev.sourceOutUs = Math.max(prev.sourceOutUs, clip.sourceOutUs);
        if (clip.intent && clip.intent !== prev.intent) {
          prev.intent = `${prev.intent}；${clip.intent}`;
        }
        prev.confidence = Math.max(prev.confidence, clip.confidence);
        if (clip.captionText) {
          prev.captionText = prev.captionText
            ? `${prev.captionText} ${clip.captionText}`
            : clip.captionText;
        }
        if (clip.voiceover && !prev.voiceover) {
          prev.voiceover = clip.voiceover;
        }
        adjustments.push({
          clipIndex: index,
          videoId: clip.videoId,
          kind: "merged_adjacent",
          detail: `与前一片段合并（原间隔 ${(gapUs / US_PER_SECOND).toFixed(3)}s，${(previousEndUs / US_PER_SECOND).toFixed(2)}s → ${(prev.sourceOutUs / US_PER_SECOND).toFixed(2)}s）`,
        });
        continue;
      }
    }
    merged.push({ ...clip });
  }

  return { merged, adjustments };
}

export function applyBoundaryGuardAndCompile(
  draft: FreeformRoughCutDraft,
  sources: RoughCutSourceVideo[],
  options: BoundaryGuardOptions,
): BoundaryGuardResult {
  const sourceByVideoId = new Map(sources.map((s) => [s.videoId, s]));
  const shotByVideoId = new Map<string, Shot>();
  const shotIdByVideoId = new Map<string, string>();
  const subtitlesByVideoId = new Map<string, VideoClipSubtitleEvidence[]>();
  const validationShots = new Map<string, ShotValidationSource>();

  for (const video of sources) {
    const syntheticShot = buildSyntheticShot(video);
    const subtitles = shotSubtitleEvidence(syntheticShot);
    shotByVideoId.set(video.videoId, syntheticShot);
    shotIdByVideoId.set(video.videoId, syntheticShot.id);
    subtitlesByVideoId.set(video.videoId, subtitles);
    validationShots.set(syntheticShot.id, {
      shotId: syntheticShot.id,
      videoId: video.videoId,
      sourcePath: video.sourcePath,
      startUs: 0,
      endUs: secToUs(syntheticShot.endSec),
      subtitleSegments: subtitles,
    });
  }

  const maxSnapWindowUs = Math.max(
    0,
    Math.round((options.maxSnapWindowSec ?? DEFAULT_MAX_SNAP_WINDOW_US / US_PER_SECOND) * US_PER_SECOND),
  );
  const maxMergeGapUs = Math.max(
    0,
    Math.round((options.maxMergeGapSec ?? DEFAULT_MAX_MERGE_GAP_US / US_PER_SECOND) * US_PER_SECOND),
  );
  const minClipDurationUs = Math.max(
    50_000,
    Math.round((options.minClipDurationSec ?? DEFAULT_MIN_CLIP_DURATION_US / US_PER_SECOND) * US_PER_SECOND),
  );

  const adjustments: BoundaryGuardAdjustment[] = [];
  const preMergeClips: GuardedClip[] = [];
  const draftToPreMergeIndex = new Map<number, number>();

  for (const [index, sel] of draft.selections.entries()) {
    const source = sourceByVideoId.get(sel.videoId);
    const syntheticShot = shotByVideoId.get(sel.videoId);
    if (!source || !syntheticShot) {
      adjustments.push({
        clipIndex: index,
        videoId: sel.videoId,
        kind: "dropped_invalid",
        detail: "引用了不存在的素材 videoId。",
      });
      continue;
    }

    const videoDurationUs = secToUs(syntheticShot.endSec);
    const rawStartUs = Math.round(sel.startSec * US_PER_SECOND);
    const rawEndUs = Math.round(sel.endSec * US_PER_SECOND);
    let sourceInUs = Math.max(0, Math.min(videoDurationUs, rawStartUs));
    let sourceOutUs = Math.max(0, Math.min(videoDurationUs, rawEndUs));

    if (sourceInUs !== rawStartUs || sourceOutUs !== rawEndUs) {
      adjustments.push({
        clipIndex: index,
        videoId: sel.videoId,
        kind: "clamped",
        detail: `入出点越界已钳制到素材范围 [0, ${(videoDurationUs / US_PER_SECOND).toFixed(2)}s]。`,
      });
    }

    if (sourceOutUs - sourceInUs < minClipDurationUs) {
      adjustments.push({
        clipIndex: index,
        videoId: sel.videoId,
        kind: "dropped_invalid",
        detail: `片段时长不足 ${minClipDurationUs / US_PER_SECOND}s，已丢弃。`,
      });
      continue;
    }

    const subtitles = subtitlesByVideoId.get(sel.videoId) || [];
    const snapped = snapRangeToSpeechBoundaries({
      startUs: sourceInUs,
      endUs: sourceOutUs,
      videoDurationUs,
      subtitles,
      maxSnapWindowUs,
      minClipDurationUs,
    });
    if (snapped.snappedStart) {
      adjustments.push({
        clipIndex: index,
        videoId: sel.videoId,
        kind: "word_snapped_start",
        detail: `起点吸附到语音安全边界: ${(sourceInUs / US_PER_SECOND).toFixed(3)}s → ${(snapped.startUs / US_PER_SECOND).toFixed(3)}s`,
      });
      sourceInUs = snapped.startUs;
    }
    if (snapped.snappedEnd) {
      adjustments.push({
        clipIndex: index,
        videoId: sel.videoId,
        kind: "word_snapped_end",
        detail: `终点吸附到语音安全边界: ${(sourceOutUs / US_PER_SECOND).toFixed(3)}s → ${(snapped.endUs / US_PER_SECOND).toFixed(3)}s`,
      });
      sourceOutUs = snapped.endUs;
    }

    if (sourceOutUs - sourceInUs < minClipDurationUs) {
      adjustments.push({
        clipIndex: index,
        videoId: sel.videoId,
        kind: "dropped_invalid",
        detail: "语音边界吸附后时长过短，已丢弃。",
      });
      continue;
    }

    const transition = sel.transition || "cut";
    const transitionDurationUs = transition !== "cut" && sel.transitionDurationSec != null
      ? Math.max(50_000, Math.round(sel.transitionDurationSec * US_PER_SECOND))
      : undefined;

    draftToPreMergeIndex.set(index, preMergeClips.length);
    preMergeClips.push({
      videoId: sel.videoId,
      sourceInUs,
      sourceOutUs,
      intent: sel.intent || "保留有效镜头",
      ...(sel.chapterId ? { chapterId: sel.chapterId } : {}),
      ...(sel.segmentId ? { segmentId: sel.segmentId } : {}),
      transition,
      ...(transitionDurationUs != null ? { transitionDurationUs } : {}),
      ...(sel.technique ? { technique: sel.technique } : {}),
      speed: sel.speed != null && Number.isFinite(sel.speed) && sel.speed > 0 ? sel.speed : 1,
      volume: sel.volume != null && Number.isFinite(sel.volume) && sel.volume >= 0 ? sel.volume : 1,
      confidence: sel.confidence != null && Number.isFinite(sel.confidence)
        ? Math.max(0, Math.min(1, sel.confidence))
        : 0.85,
      ...(sel.emotion ? { emotion: sel.emotion } : {}),
      ...(sel.captionText ? { captionText: sel.captionText } : {}),
      ...(sel.voiceover ? { voiceover: sel.voiceover } : {}),
      ...(sel.overlayTitle ? { overlayTitle: sel.overlayTitle } : {}),
      ...(sel.overlayCapsule ? { overlayCapsule: sel.overlayCapsule } : {}),
      ...(sel.overlayPunch ? { overlayPunch: sel.overlayPunch } : {}),
      ...(sel.brollOverlays ? { brollOverlays: sel.brollOverlays } : {}),
    });
  }

  const mergeResult = mergeAdjacentSameSourceClips(preMergeClips, maxMergeGapUs);
  adjustments.push(...mergeResult.adjustments);

  // Apply deterministic Vlog craft rules (duration convergence, beat snap, punch-in, Ken Burns, audio mix)
  const craftPreResult = applyPreCompileCraftRules({
    clips: mergeResult.merged,
    materials: options.materials || [],
    sourcesById: sourceByVideoId,
    subtitlesByVideoId,
    targetDurationSec: options.targetDurationSec,
    playbook: options.playbook,
    bgm: options.bgm,
    minClipDurationUs,
  });
  adjustments.push(...craftPreResult.adjustments);
  const guardedClips = craftPreResult.clips;

  const usedCandidateIds = new Set<string>();
  const shotSources: EditPlanShotSource[] = [];
  const plannerSelections: PlannerCandidateSelection[] = [];
  const candidateIdByGuardedIndex: string[] = [];

  for (const [index, clip] of guardedClips.entries()) {
    const source = sourceByVideoId.get(clip.videoId)!;
    const shot = shotByVideoId.get(clip.videoId)!;
    const baseCandidateId = `${shot.id}::${clip.sourceInUs}-${clip.sourceOutUs}`;
    const candidateId = usedCandidateIds.has(baseCandidateId)
      ? `${baseCandidateId}#${index + 1}`
      : baseCandidateId;
    usedCandidateIds.add(candidateId);
    candidateIdByGuardedIndex.push(candidateId);

    shotSources.push({
      candidateId,
      shot,
      videoId: source.videoId,
      sourcePath: source.sourcePath,
      sourceInUs: clip.sourceInUs,
      sourceOutUs: clip.sourceOutUs,
      ...(source.width ? { sourceWidth: source.width } : {}),
      ...(source.height ? { sourceHeight: source.height } : {}),
      ...(source.appearances ? { appearances: source.appearances } : {}),
      ...(source.speakerTracks ? { speakerTracks: source.speakerTracks } : {}),
    });

    plannerSelections.push({
      candidateId,
      shotId: shot.id,
      intent: clip.intent,
      confidence: clip.confidence,
      transition: clip.transition,
      ...(clip.jianyingTransitionName
        ? { jianyingTransitionName: clip.jianyingTransitionName }
        : {}),
      ...(clip.transitionDurationUs != null ? { transitionDurationUs: clip.transitionDurationUs } : {}),
      ...(clip.technique ? { technique: String(clip.technique) } : {}),
      ...(clip.motionKeyframes?.length ? { motionKeyframes: clip.motionKeyframes } : {}),
      ...(clip.entryAnimation ? { entryAnimation: clip.entryAnimation } : {}),
      speed: clip.speed,
      volume: clip.volume,
      ...(clip.emotion ? { emotion: clip.emotion } : {}),
    });
  }

  const voiceovers: PlannerVoiceover[] = [];
  if (guardedClips.length >= 2) {
    const maxAnchorIdx = guardedClips.length - 2;
    for (const [idx, clip] of guardedClips.entries()) {
      if (clip.voiceover && idx <= maxAnchorIdx) {
        voiceovers.push({
          afterCandidateId: candidateIdByGuardedIndex[idx],
          text: clip.voiceover,
        });
      }
    }
    for (const vo of draft.voiceovers || []) {
      const mapped = draftToPreMergeIndex.get(vo.afterClipIndex);
      if (mapped == null) continue;
      const clampedIdx = Math.min(mapped, maxAnchorIdx);
      const afterCandidateId = candidateIdByGuardedIndex[clampedIdx];
      if (afterCandidateId && !voiceovers.some((v) => v.afterCandidateId === afterCandidateId && v.text === vo.text)) {
        voiceovers.push({ afterCandidateId, text: vo.text });
      }
    }
  }

  const canvas = options.canvas || { width: 1920, height: 1080, fps: 30 };
  const estimatedDurationUs = Math.max(
    1_000_000,
    guardedClips.reduce(
      (sum, clip) => sum + Math.round((clip.sourceOutUs - clip.sourceInUs) / clip.speed),
      0,
    ),
  );
  const explicitTargetUs = options.targetDurationSec && options.targetDurationSec > 0
    ? secToUs(options.targetDurationSec)
    : null;

  const storyOutline = options.storyStructure
    ? {
        narrativeArc: options.storyStructure.narrativeArc,
        chapters: options.storyStructure.chapters.map((ch) => ({
          title: ch.title,
          purpose: ch.purpose,
          candidateIds: guardedClips
            .map((clip, idx) => ({ clip, cid: candidateIdByGuardedIndex[idx] }))
            .filter(({ clip }) =>
              clip.chapterId === ch.chapterId
              || ch.selectedVideoIds.includes(clip.videoId))
            .map(({ cid }) => cid),
        })),
      }
    : undefined;

  let plan = compileEditPlan(plannerSelections, shotSources, {
    planId: options.planId,
    sessionId: options.sessionId,
    targetDurationUs: explicitTargetUs ?? estimatedDurationUs,
    targetDurationMode: "soft",
    canvas,
    goal: options.goal,
    generatedAt: options.generatedAt ?? Date.now(),
    ...(options.playbook?.methodologyIds?.length
      ? { methodologyIds: options.playbook.methodologyIds }
      : {}),
    ...(options.plannerProvider ? { plannerProvider: options.plannerProvider } : {}),
    ...(options.plannerModel ? { plannerModel: options.plannerModel } : {}),
    ...(storyOutline ? { storyOutline } : {}),
    ...(voiceovers.length > 0 ? { voiceovers } : {}),
    ...(options.sourceExists ? { sourceExists: options.sourceExists } : {}),
  });

  for (const warning of plan.validation.warnings) {
    if (warning.code === "TRANSITION_FALLBACK_TO_CUT") {
      adjustments.push({
        clipIndex: Number(warning.path?.match(/\[(\d+)\]/)?.[1] ?? 0) + 1,
        videoId: guardedClips[Number(warning.path?.match(/\[(\d+)\]/)?.[1] ?? 0) + 1]?.videoId || "",
        kind: "transition_fallback_cut",
        detail: warning.message,
      });
    }
  }

  const videoTrack = plan.tracks.find((t) => t.kind === "video" && t.role !== "broll");
  let needsRevalidation = false;

  if (videoTrack?.kind === "video") {
    const extraCues: CaptionCue[] = [];
    for (const [idx, compiledClip] of videoTrack.items.entries()) {
      const guarded = guardedClips[idx];
      if (!guarded?.captionText) continue;
      if (compiledClip.evidence?.subtitleSegments?.length) continue;
      const durUs = Math.round((compiledClip.sourceOutUs - compiledClip.sourceInUs) / compiledClip.speed);
      if (durUs <= 0) continue;
      extraCues.push({
        id: `${compiledClip.id}-custom-caption`,
        startUs: compiledClip.timelineInUs,
        endUs: compiledClip.timelineInUs + durUs,
        text: guarded.captionText,
        styleId: "proxy-default",
        sourceClipId: compiledClip.id,
        sourceStartUs: compiledClip.sourceInUs,
        sourceEndUs: compiledClip.sourceOutUs,
      });
    }
    if (extraCues.length > 0) {
      const existingCaptionTrack = plan.tracks.find((t) => t.kind === "caption");
      if (existingCaptionTrack?.kind === "caption") {
        existingCaptionTrack.items.push(...extraCues);
        existingCaptionTrack.items.sort((a, b) => a.startUs - b.startUs);
      } else {
        plan.tracks.push({
          id: `${options.planId}-caption-track-1`,
          kind: "caption",
          items: extraCues,
        });
      }
      needsRevalidation = true;
    }
  }

  // Post-compile multi-track craft enrichment (Overlays, B-roll V2 track, BGM + speech ducking, Scene Effects)
  const postCraft = enrichCompiledPlanWithCraft({
    plan,
    guardedClips,
    sourcesById: sourceByVideoId,
    shotIdByVideoId,
    storyStructure: options.storyStructure,
    playbook: options.playbook,
    bgm: options.bgm,
  });
  plan = postCraft.plan;
  if (
    postCraft.adjustments.length > 0 ||
    options.playbook ||
    options.bgm ||
    options.storyStructure
  ) {
    adjustments.push(...postCraft.adjustments);
    needsRevalidation = true;
  }

  if (explicitTargetUs == null && plan.actualDurationUs > 0 && plan.targetDurationUs !== plan.actualDurationUs) {
    plan.targetDurationUs = plan.actualDurationUs;
    needsRevalidation = true;
  }

  if (needsRevalidation) {
    const validation = validateEditPlan(plan, {
      shots: validationShots,
      sourceExists: options.sourceExists,
    });
    plan = {
      ...plan,
      status: validation.errors.length === 0 ? "validated" : "draft",
      validation,
    };
  }

  return {
    clips: guardedClips,
    transitions: plan.transitions,
    adjustments,
    plan,
  };
}
