import type {
  CaptionCue,
  EditPlan,
  Shot,
  VideoClip,
  VideoClipSubtitleEvidence,
} from "../../src/types";
import { candidateIdForShotWindow } from "./candidate-windows";
import {
  compileEditPlan,
  shotSubtitleEvidence,
  type EditPlanShotSource,
} from "./edit-plan-compiler";
import {
  classifySpeechBoundary,
} from "./speech-boundaries";
import { preservePostSpeechVisualTail } from "./visual-continuity";
import { validateEditPlan } from "./edit-plan-validator";

const US_PER_SECOND = 1_000_000;

export type SpeechPlanRepairReport = {
  sourcePlanId: string;
  repairedPlanId: string;
  changedClipCount: number;
  extendedDurationUs: number;
  captionCountBefore: number;
  captionCountAfter: number;
  changes: Array<{
    oldClipId: string;
    shotId: string;
    oldStartUs: number;
    oldEndUs: number;
    newStartUs: number;
    newEndUs: number;
    reason: string[];
  }>;
};

function normalizedSpeechText(value: string): string {
  return value
    .normalize("NFKC")
    .replace(/[\s\p{P}\p{S}]+/gu, "")
    .toLocaleLowerCase("zh-CN");
}

function shotRangeUs(shot: Shot): { startUs: number; endUs: number } {
  return {
    startUs: Math.max(0, Math.round(shot.startSec * US_PER_SECOND)),
    endUs: Math.max(0, Math.round(shot.endSec * US_PER_SECOND)),
  };
}

function wordsIn(segments: VideoClipSubtitleEvidence[]) {
  return segments
    .flatMap((segment) => segment.words || [])
    .sort((left, right) => left.startUs - right.startUs || left.endUs - right.endUs);
}

function captionRequiredRange(
  cues: CaptionCue[],
  segments: VideoClipSubtitleEvidence[],
): { startUs: number; endUs: number } | null {
  const words = wordsIn(segments);
  const pieces = words.map((word) => normalizedSpeechText(word.text));
  const combined = pieces.join("");
  let requiredStartUs = Number.POSITIVE_INFINITY;
  let requiredEndUs = 0;
  let matched = false;
  for (const cue of cues) {
    const needle = normalizedSpeechText(cue.text);
    if (!needle) continue;
    const startOffset = combined.indexOf(needle);
    if (startOffset >= 0) {
      const endOffset = startOffset + needle.length;
      let cursor = 0;
      for (const [index, piece] of pieces.entries()) {
        const pieceStart = cursor;
        const pieceEnd = cursor + piece.length;
        cursor = pieceEnd;
        if (pieceEnd <= startOffset || pieceStart >= endOffset) continue;
        requiredStartUs = Math.min(requiredStartUs, words[index].startUs);
        requiredEndUs = Math.max(requiredEndUs, words[index].endUs);
        matched = true;
      }
      continue;
    }
    for (const segment of segments) {
      if (normalizedSpeechText(segment.text) !== needle) continue;
      requiredStartUs = Math.min(requiredStartUs, segment.startUs);
      requiredEndUs = Math.max(requiredEndUs, segment.endUs);
      matched = true;
    }
  }
  return matched
    ? { startUs: requiredStartUs, endUs: requiredEndUs }
    : null;
}

function repairRange(
  clip: VideoClip,
  shot: Shot,
  cues: CaptionCue[],
): {
  startUs: number;
  endUs: number;
  reasons: string[];
} {
  const { startUs: shotStartUs, endUs: shotEndUs } = shotRangeUs(shot);
  const subtitles = shotSubtitleEvidence(shot);
  const eventSegments = (shot.eventSegments || []).map((segment) => ({
    startUs: Math.max(shotStartUs, Math.round(segment.startSec * US_PER_SECOND)),
    endUs: Math.min(shotEndUs, Math.round(segment.endSec * US_PER_SECOND)),
    summary: segment.summary,
    granularity: segment.granularity,
    source: segment.source,
    ...(segment.sourceNodeId ? { sourceNodeId: segment.sourceNodeId } : {}),
    ...(segment.confidence == null ? {} : { confidence: segment.confidence }),
  })).filter((segment) => segment.endUs > segment.startUs);
  const reasons: string[] = [];
  let desiredStartUs = clip.sourceInUs;
  let desiredEndUs = clip.sourceOutUs;
  if (cues.length > 0) {
    const captionRange = captionRequiredRange(cues, subtitles);
    if (captionRange) {
      desiredStartUs = Math.min(
        clip.sourceInUs,
        Math.max(shotStartUs, captionRange.startUs - 120_000),
      );
      desiredEndUs = Math.max(
        clip.sourceOutUs,
        Math.min(shotEndUs, captionRange.endUs + 220_000),
      );
      reasons.push("align_exact_caption");
    } else {
      const containedWords = wordsIn(subtitles).filter((word) =>
        word.startUs >= clip.sourceInUs && word.endUs <= clip.sourceOutUs);
      if (containedWords.length > 0) {
        desiredStartUs = Math.min(
          clip.sourceInUs,
          Math.max(shotStartUs, containedWords[0].startUs - 120_000),
        );
        desiredEndUs = Math.max(
          clip.sourceOutUs,
          Math.min(shotEndUs, containedWords.at(-1)!.endUs + 220_000),
        );
        reasons.push("rewrite_caption_to_contained_words");
      }
    }
  }

  const continuityEndUs = preservePostSpeechVisualTail(
    desiredEndUs,
    shotEndUs,
    subtitles,
    eventSegments,
  );
  if (continuityEndUs > desiredEndUs) {
    desiredEndUs = continuityEndUs;
    reasons.push("preserve_post_speech_visual_tail");
  }

  for (let attempt = 0; attempt < 8; attempt += 1) {
    const startBoundary = classifySpeechBoundary(subtitles, desiredStartUs);
    if (startBoundary.status !== "inside_word") break;
    desiredStartUs = Math.max(shotStartUs, startBoundary.wordStartUs);
    reasons.push(startBoundary.status);
  }
  for (let attempt = 0; attempt < 8; attempt += 1) {
    const endBoundary = classifySpeechBoundary(subtitles, desiredEndUs);
    if (endBoundary.status !== "inside_word") break;
    desiredEndUs = Math.min(shotEndUs, endBoundary.wordEndUs);
    reasons.push(endBoundary.status);
  }
  if (desiredEndUs <= desiredStartUs) {
    throw new Error(`镜头 ${clip.id} 无法修复为有效的语音范围`);
  }
  return {
    startUs: Math.max(shotStartUs, desiredStartUs),
    endUs: Math.min(shotEndUs, desiredEndUs),
    reasons,
  };
}

export function repairEditPlanSpeechBoundaries(
  sourcePlan: EditPlan,
  shots: Shot[],
  options: {
    newPlanId: string;
    generatedAt: number;
    sourceExists?: (sourcePath: string) => boolean;
  },
): { plan: EditPlan; report: SpeechPlanRepairReport } {
  const video = sourcePlan.tracks.find((track) => track.kind === "video");
  if (video?.kind !== "video") throw new Error("EditPlan 没有视频轨道");
  const captions = sourcePlan.tracks.find((track) => track.kind === "caption");
  const captionItems = captions?.kind === "caption" ? captions.items : [];
  const shotById = new Map(shots.map((shot) => [shot.id, shot]));
  const changes: SpeechPlanRepairReport["changes"] = [];
  const selections: Array<{
    candidateId: string;
    shotId: string;
    intent: string;
    confidence: number;
    emotion?: VideoClip["emotion"];
  }> = [];
  const sources: EditPlanShotSource[] = [];
  const oldClipByIndex: VideoClip[] = [];

  for (const clip of video.items) {
    const shot = shotById.get(clip.shotId);
    if (!shot) throw new Error(`找不到镜头对应的 Shot：${clip.shotId}`);
    const cues = captionItems.filter((cue) => cue.sourceClipId === clip.id);
    const range = repairRange(clip, shot, cues);
    const candidateId = candidateIdForShotWindow(
      clip.shotId,
      range.startUs,
      range.endUs,
    );
    selections.push({
      candidateId,
      shotId: clip.shotId,
      intent: clip.selectionReason,
      confidence: clip.confidence,
      ...(clip.emotion ? { emotion: structuredClone(clip.emotion) } : {}),
    });
    sources.push({
      candidateId,
      shot,
      videoId: clip.videoId,
      sourcePath: clip.sourcePath,
      sourceInUs: range.startUs,
      sourceOutUs: range.endUs,
    });
    oldClipByIndex.push(clip);
    if (range.startUs !== clip.sourceInUs || range.endUs !== clip.sourceOutUs) {
      changes.push({
        oldClipId: clip.id,
        shotId: clip.shotId,
        oldStartUs: clip.sourceInUs,
        oldEndUs: clip.sourceOutUs,
        newStartUs: range.startUs,
        newEndUs: range.endUs,
        reason: [...new Set(range.reasons)],
      });
    }
  }

  for (let index = sources.length - 1; index > 0; index -= 1) {
    const previous = sources[index - 1];
    const current = sources[index];
    if (
      previous.shot.id !== current.shot.id
      || current.sourceInUs > previous.sourceOutUs + 250_000
    ) continue;
    previous.sourceInUs = Math.min(previous.sourceInUs, current.sourceInUs);
    previous.sourceOutUs = Math.max(previous.sourceOutUs, current.sourceOutUs);
    previous.candidateId = candidateIdForShotWindow(
      previous.shot.id,
      previous.sourceInUs,
      previous.sourceOutUs,
    );
    selections[index - 1] = {
      ...selections[index - 1],
      candidateId: previous.candidateId,
      intent: `${selections[index - 1].intent}；${selections[index].intent}`,
      confidence: Math.max(
        selections[index - 1].confidence,
        selections[index].confidence,
      ),
    };
    sources.splice(index, 1);
    selections.splice(index, 1);
    oldClipByIndex.splice(index, 1);
  }

  const repairedDurationUs = sources.reduce(
    (total, source) => total + source.sourceOutUs - source.sourceInUs,
    0,
  );
  const compiled = compileEditPlan(selections, sources, {
    planId: options.newPlanId,
    sessionId: sourcePlan.sessionId,
    targetDurationUs: Math.max(1, repairedDurationUs),
    canvas: sourcePlan.canvas,
    goal: sourcePlan.provenance.goal,
    methodologyIds: sourcePlan.provenance.methodologyIds,
    generatedAt: options.generatedAt,
    plannerProvider: sourcePlan.provenance.plannerProvider,
    plannerModel: sourcePlan.provenance.plannerModel,
    storyOutline: sourcePlan.provenance.storyOutline,
    variant: sourcePlan.provenance.variant,
    evidenceQuality: sourcePlan.provenance.evidenceQuality,
    sourceExists: options.sourceExists,
  });
  if (!compiled.validation.valid) {
    throw new Error(
      `语音边界修复后校验失败：${compiled.validation.errors.map((item) => item.message).join("；")}`,
    );
  }
  const repairedVideo = compiled.tracks.find((track) => track.kind === "video");
  if (repairedVideo?.kind !== "video") throw new Error("修复结果缺少视频轨道");
  repairedVideo.items.forEach((clip, index) => {
    const oldClip = oldClipByIndex[index];
    if (!oldClip) return;
    if (oldClip.crop) clip.crop = structuredClone(oldClip.crop);
    if (oldClip.transform) clip.transform = structuredClone(oldClip.transform);
  });

  const plan: EditPlan = {
    ...compiled,
    revision: (sourcePlan.revision || 1) + 1,
    parentPlanId: sourcePlan.id,
    targetDurationUs: sourcePlan.targetDurationUs,
    ...(sourcePlan.color ? { color: structuredClone(sourcePlan.color) } : {}),
    provenance: {
      ...sourcePlan.provenance,
      generatedAt: options.generatedAt,
      plannerInputDigest: compiled.provenance.plannerInputDigest,
      plannerOutput: compiled.provenance.plannerOutput,
    },
  };
  plan.validation = validateEditPlan(plan, {
    shots: new Map(sources.map((source) => {
      const range = shotRangeUs(source.shot);
      return [source.shot.id, {
        shotId: source.shot.id,
        videoId: source.videoId,
        sourcePath: source.sourcePath,
        ...range,
        subtitleSegments: shotSubtitleEvidence(source.shot),
      }];
    })),
    sourceExists: options.sourceExists,
  });
  plan.status = plan.validation.valid ? "validated" : "draft";
  if (!plan.validation.valid) {
    throw new Error(
      `语音边界修复后复核失败：${plan.validation.errors.map((item) => item.message).join("；")}`,
    );
  }
  const repairedCaptions = plan.tracks.find((track) => track.kind === "caption");
  return {
    plan,
    report: {
      sourcePlanId: sourcePlan.id,
      repairedPlanId: plan.id,
      changedClipCount: changes.length,
      extendedDurationUs: plan.actualDurationUs - sourcePlan.actualDurationUs,
      captionCountBefore: captionItems.length,
      captionCountAfter: repairedCaptions?.kind === "caption"
        ? repairedCaptions.items.length
        : 0,
      changes,
    },
  };
}
