import type {
  AudioClip,
  EditPlan,
  EditTransitionType,
  OverlayItem,
  PackagingDensity,
  SceneEffectItem,
  VideoClip,
  VideoClipSubtitleEvidence,
  VolumeKeyframe,
} from "../../../src/types";
import { createTemplateOverlay, OVERLAY_TEMPLATE_KEYS } from "../overlay-templates";
import { classifySpeechBoundary } from "../speech-boundaries";
import type {
  BoundaryGuardAdjustment,
  EditingPlaybook,
  GuardedClip,
  MaterialUnderstanding,
  NaturalSegment,
  PreparedBgmContext,
  RoughCutSourceVideo,
  StoryStructure,
} from "./types";

const US_PER_SECOND = 1_000_000;

export const JIANYING_TRANSITION_MAP: Record<EditTransitionType, string | undefined> = {
  cut: undefined,
  dissolve: "叠化",
  fade: "闪黑",
  slide: "横向滑动",
  flash_white: "闪白",
  zoom_in: "溶解推进",
  whip_pan: "横向模糊",
  film_burn: "胶片闪光",
  glitch: "信号故障",
};

function clipDurationUs(clip: Pick<GuardedClip, "sourceInUs" | "sourceOutUs" | "speed">): number {
  return Math.max(0, Math.round((clip.sourceOutUs - clip.sourceInUs) / Math.max(0.1, clip.speed)));
}

function findBestMatchingSegment(
  clip: GuardedClip,
  material: MaterialUnderstanding | undefined,
): NaturalSegment | undefined {
  if (!material) return undefined;
  if (clip.segmentId) {
    const exact = material.segments.find((s) => s.segmentId === clip.segmentId);
    if (exact) return exact;
  }
  const startSec = clip.sourceInUs / US_PER_SECOND;
  const endSec = clip.sourceOutUs / US_PER_SECOND;
  let best: NaturalSegment | undefined;
  let bestOverlap = 0;
  for (const seg of material.segments) {
    const overlap = Math.min(endSec, seg.endSec) - Math.max(startSec, seg.startSec);
    if (overlap > bestOverlap) {
      bestOverlap = overlap;
      best = seg;
    }
  }
  return best;
}

function clipHasLiveSpeech(
  clip: GuardedClip,
  subtitles: VideoClipSubtitleEvidence[],
  segment: NaturalSegment | undefined,
): boolean {
  if (segment?.audioRole === "highlight_speech" || Boolean(segment?.speechText)) {
    return true;
  }
  return subtitles.some(
    (s) => s.startUs < clip.sourceOutUs - 100_000 && s.endUs > clip.sourceInUs + 100_000,
  );
}

/**
 * 1. Converges total timeline duration toward explicit user slider targetDurationSec
 *    when the model over-selected clips (> 1.18x target), trimming silent B-roll tails first.
 */
export function convergeClipsToDurationBudget(input: {
  clips: GuardedClip[];
  targetDurationSec?: number;
  materialsById: Map<string, MaterialUnderstanding>;
  subtitlesByVideoId: Map<string, VideoClipSubtitleEvidence[]>;
}): {
  clips: GuardedClip[];
  adjustments: BoundaryGuardAdjustment[];
} {
  const { targetDurationSec, materialsById, subtitlesByVideoId } = input;
  const adjustments: BoundaryGuardAdjustment[] = [];
  if (!targetDurationSec || targetDurationSec <= 0 || input.clips.length <= 1) {
    return { clips: input.clips, adjustments };
  }

  const targetUs = Math.round(targetDurationSec * US_PER_SECOND);
  const ceilingUs = Math.round(targetUs * 1.16);
  const clips = input.clips.map((c) => ({ ...c }));

  const totalUs = () => clips.reduce((sum, c) => sum + clipDurationUs(c), 0);
  let currentTotalUs = totalUs();
  if (currentTotalUs <= ceilingUs) {
    return { clips, adjustments };
  }

  // Pass 1: Trim silent/ambient non-speech B-roll clips longer than 2.6s
  for (let i = 0; i < clips.length && currentTotalUs > ceilingUs; i++) {
    const clip = clips[i];
    const mat = materialsById.get(clip.videoId);
    const seg = findBestMatchingSegment(clip, mat);
    const subs = subtitlesByVideoId.get(clip.videoId) || [];
    if (clipHasLiveSpeech(clip, subs, seg)) continue;

    const durUs = clipDurationUs(clip);
    const minTargetDurUs = i === clips.length - 1 ? 2_800_000 : 2_000_000;
    if (durUs <= minTargetDurUs) continue;

    const excessUs = currentTotalUs - targetUs;
    const trimRenderUs = Math.min(durUs - minTargetDurUs, excessUs);
    const trimSourceUs = Math.round(trimRenderUs * clip.speed);
    if (trimSourceUs >= 250_000) {
      const oldOut = clip.sourceOutUs;
      clip.sourceOutUs -= trimSourceUs;
      currentTotalUs = totalUs();
      adjustments.push({
        clipIndex: i,
        videoId: clip.videoId,
        kind: "duration_budget_trimmed",
        detail: `贴合目标时长预算，精简空镜尾部 ${((oldOut - clip.sourceOutUs) / US_PER_SECOND).toFixed(2)}s`,
      });
    }
  }

  // Pass 2: If still > 1.25x target and > 4 clips, drop lowest-confidence middle non-speech clips
  const hardCeilingUs = Math.round(targetUs * 1.25);
  while (currentTotalUs > hardCeilingUs && clips.length > 4) {
    let dropIdx = -1;
    let lowestScore = Infinity;
    for (let i = 1; i < clips.length - 1; i++) {
      const clip = clips[i];
      const mat = materialsById.get(clip.videoId);
      const seg = findBestMatchingSegment(clip, mat);
      const subs = subtitlesByVideoId.get(clip.videoId) || [];
      if (clipHasLiveSpeech(clip, subs, seg)) continue;
      if (clip.technique === "cold_open") continue;
      const score = clip.confidence + (seg?.highlightScore ?? 0.5);
      if (score < lowestScore) {
        lowestScore = score;
        dropIdx = i;
      }
    }
    if (dropIdx < 0) break;
    const removed = clips.splice(dropIdx, 1)[0];
    currentTotalUs = totalUs();
    adjustments.push({
      clipIndex: dropIdx,
      videoId: removed.videoId,
      kind: "duration_budget_trimmed",
      detail: "总时长超出预算上限，移除低优先级过渡片段。",
    });
  }

  return { clips, adjustments };
}

/**
 * 2. Applies Vlog smart audio mixing, music beat snapping, jump-cut punch-in,
 *    subtle Ken Burns breathing motion, and rich transition mapping on GuardedClips.
 */
export function applyPreCompileCraftRules(input: {
  clips: GuardedClip[];
  materials: MaterialUnderstanding[];
  sourcesById: Map<string, RoughCutSourceVideo>;
  subtitlesByVideoId: Map<string, VideoClipSubtitleEvidence[]>;
  targetDurationSec?: number;
  playbook?: EditingPlaybook;
  bgm?: PreparedBgmContext;
  minClipDurationUs: number;
}): {
  clips: GuardedClip[];
  adjustments: BoundaryGuardAdjustment[];
} {
  const materialsById = new Map(input.materials.map((m) => [m.videoId, m]));
  const converged = convergeClipsToDurationBudget({
    clips: input.clips,
    targetDurationSec: input.targetDurationSec,
    materialsById,
    subtitlesByVideoId: input.subtitlesByVideoId,
  });
  const clips = converged.clips;
  const adjustments: BoundaryGuardAdjustment[] = [...converged.adjustments];
  const packaging: PackagingDensity = input.playbook?.packagingDensity || "standard";
  const hasBgm = Boolean(input.bgm?.sourcePath);
  const beatTimesUs =
    input.bgm?.beatAnalysis?.status === "usable"
      ? input.bgm.beatAnalysis.beatTimesUs
      : [];

  let cumulativeUs = 0;
  let kenBurnsToggle = 0;
  let punchInToggle = false;

  for (let i = 0; i < clips.length; i++) {
    const clip = clips[i];
    const prev = i > 0 ? clips[i - 1] : undefined;
    const mat = materialsById.get(clip.videoId);
    const src = input.sourcesById.get(clip.videoId);
    const subs = input.subtitlesByVideoId.get(clip.videoId) || [];
    const seg = findBestMatchingSegment(clip, mat);
    const hasSpeech = clipHasLiveSpeech(clip, subs, seg);

    // 2a. Smart original audio balancing when BGM is active
    if (hasBgm && mat) {
      if (!hasSpeech && seg?.audioRole === "noisy_mute" && clip.volume === 1) {
        clip.volume = 0;
        adjustments.push({
          clipIndex: i,
          videoId: clip.videoId,
          kind: "audio_mix_balanced",
          detail: "检测到环境底噪片段，已静音以凸显配乐。",
        });
      } else if (!hasSpeech && seg?.audioRole === "clean_ambient" && clip.volume === 1) {
        clip.volume = 0.24;
        adjustments.push({
          clipIndex: i,
          videoId: clip.videoId,
          kind: "audio_mix_balanced",
          detail: "保留 24% 自然环境声铺底，与 BGM 融合。",
        });
      }
    }

    // 2b. Auto speed-up on pure walking/POV transition clips if model left speed=1
    if (
      !hasSpeech &&
      clip.speed === 1 &&
      seg?.cameraMotion === "walk_pov" &&
      clipDurationUs(clip) >= 3_800_000
    ) {
      clip.speed = 1.35;
      if (!clip.technique) clip.technique = "speed_montage";
    }

    // 2c. Beat-first cut snapping (±180ms window on non-speech cuts)
    if (beatTimesUs.length >= 2 && !hasSpeech && src && i < clips.length - 1) {
      const videoMaxUs = Math.round(Math.max(0.1, src.durationSec) * US_PER_SECOND);
      const rawDurUs = clipDurationUs(clip);
      const nominalEndTimelineUs = cumulativeUs + rawDurUs;
      let nearestBeat: number | null = null;
      let minDiff = 180_000;
      for (const beatUs of beatTimesUs) {
        const diff = Math.abs(beatUs - nominalEndTimelineUs);
        if (diff <= minDiff) {
          minDiff = diff;
          nearestBeat = beatUs;
        }
        if (beatUs > nominalEndTimelineUs + 200_000) break;
      }
      if (nearestBeat != null && minDiff >= 25_000) {
        const desiredRenderDurUs = nearestBeat - cumulativeUs;
        const desiredSourceOutUs =
          clip.sourceInUs + Math.round(desiredRenderDurUs * clip.speed);
        if (
          desiredSourceOutUs <= videoMaxUs &&
          desiredSourceOutUs - clip.sourceInUs >= Math.max(input.minClipDurationUs, 700_000) &&
          classifySpeechBoundary(subs, desiredSourceOutUs).status === "safe"
        ) {
          clip.sourceOutUs = desiredSourceOutUs;
          if (!clip.technique) clip.technique = "beat_cut";
          adjustments.push({
            clipIndex: i,
            videoId: clip.videoId,
            kind: "beat_snapped",
            detail: `切点吸附至配乐鼓点 (${(nearestBeat / US_PER_SECOND).toFixed(2)}s，偏移 ${Math.round(minDiff / 1000)}ms)`,
          });
        }
      }
    }

    // 2d. Same-source jump-cut auto punch-in (1.14x scale alternation)
    if (prev && prev.videoId === clip.videoId && clip.transition === "cut") {
      punchInToggle = !punchInToggle;
      if (punchInToggle) {
        clip.technique = clip.technique || "punch_in";
        adjustments.push({
          clipIndex: i,
          videoId: clip.videoId,
          kind: "punch_in_applied",
          detail: "同机位删减硬切自动放大 1.14x 切换景别，消除跳帧感。",
        });
      }
    } else {
      punchInToggle = false;
    }

    // 2e. Static shot subtle Ken Burns breathing motion
    const durUs = clipDurationUs(clip);
    if (
      packaging !== "minimal" &&
      clip.technique !== "punch_in" &&
      durUs >= 2_000_000 &&
      (seg?.cameraMotion === "static" || (!hasSpeech && seg?.kind === "broll"))
    ) {
      const zoomIn = kenBurnsToggle % 2 === 0;
      kenBurnsToggle += 1;
      clip.motionKeyframes = zoomIn
        ? [
            { offsetRatio: 0, scale: 1.0 },
            { offsetRatio: 1, scale: 1.065 },
          ]
        : [
            { offsetRatio: 0, scale: 1.065 },
            { offsetRatio: 1, scale: 1.0 },
          ];
      if (!clip.technique) {
        clip.technique = zoomIn ? "ken_burns_in" : "ken_burns_out";
      }
      adjustments.push({
        clipIndex: i,
        videoId: clip.videoId,
        kind: "ken_burns_applied",
        detail: zoomIn ? "静态画面添加缓慢推镜 (1.0→1.065x)" : "静态画面添加缓慢拉镜 (1.065→1.0x)",
      });
    }

    if (i === 0 && packaging !== "minimal" && clip.technique === "cold_open") {
      clip.entryAnimation = "轻微放大";
    }

    // 2f. Transition enrichment & Jianying transition name binding
    if (
      i > 0 &&
      clip.transition === "cut" &&
      packaging !== "minimal" &&
      prev &&
      prev.videoId !== clip.videoId &&
      durUs >= 1_500_000 &&
      clipDurationUs(prev) >= 1_500_000
    ) {
      // Auto-upgrade chapter boundaries or cold-open exit if model left plain cuts
      if (prev.technique === "cold_open" && clip.technique !== "cold_open") {
        clip.transition = "flash_white";
        clip.transitionDurationUs = 220_000;
      } else if (prev.chapterId && clip.chapterId && prev.chapterId !== clip.chapterId) {
        clip.transition = packaging === "rich" ? "zoom_in" : "dissolve";
        clip.transitionDurationUs = 280_000;
      } else if (i === clips.length - 1 && clip.emotion?.tone === "reflective") {
        clip.transition = "dissolve";
        clip.transitionDurationUs = 350_000;
      }
    }

    if (clip.transition !== "cut") {
      clip.jianyingTransitionName = JIANYING_TRANSITION_MAP[clip.transition] || "叠化";
      if (!clip.transitionDurationUs) {
        clip.transitionDurationUs =
          clip.transition === "flash_white"
            ? 200_000
            : clip.transition === "fade"
              ? 350_000
              : 260_000;
      }
    }

    cumulativeUs += clipDurationUs(clip);
  }

  return { clips, adjustments };
}

function sanitizeOverlayText(value: string | undefined, maxLen: number): string {
  return String(value || "")
    .replace(/\r?\n/g, " ")
    .trim()
    .slice(0, maxLen);
}

function buildLoopedBgmClips(input: {
  planId: string;
  actualDurationUs: number;
  bgm: PreparedBgmContext;
  speechWindowsUs: Array<{ startUs: number; endUs: number }>;
}): AudioClip[] {
  const { planId, actualDurationUs, bgm, speechWindowsUs } = input;
  if (actualDurationUs <= 0 || !bgm.sourcePath) return [];

  const trackDurUs = Math.max(
    5_000_000,
    Math.round((bgm.durationSec || 36) * US_PER_SECOND),
  );
  const baseVol = 0.52;
  const duckVol = 0.15;

  const musicClips: AudioClip[] = [];
  let cursorUs = 0;
  let loopIdx = 0;

  while (cursorUs < actualDurationUs) {
    const segDurUs = Math.min(trackDurUs, actualDurationUs - cursorUs);
    if (segDurUs < 300_000) break;
    const isFirst = loopIdx === 0;
    const isLast = cursorUs + segDurUs >= actualDurationUs;
    const segEndUs = cursorUs + segDurUs;

    const overlappingSpeech = speechWindowsUs
      .filter((w) => w.endUs > cursorUs && w.startUs < segEndUs)
      .map((w) => ({
        startUs: Math.max(cursorUs, w.startUs),
        endUs: Math.min(segEndUs, w.endUs),
      }));

    // Build smooth volume keyframes relative to this segment's start [0, segDurUs]
    const kfPoints = new Map<number, number>();
    kfPoints.set(0, baseVol);
    for (const win of overlappingSpeech) {
      const relStart = win.startUs - cursorUs;
      const relEnd = win.endUs - cursorUs;
      const rampDownStart = Math.max(0, relStart - 200_000);
      const rampUpEnd = Math.min(segDurUs, relEnd + 320_000);
      kfPoints.set(rampDownStart, baseVol);
      kfPoints.set(relStart, duckVol);
      kfPoints.set(relEnd, duckVol);
      kfPoints.set(rampUpEnd, baseVol);
    }
    kfPoints.set(segDurUs, baseVol);

    const volumeKeyframes: VolumeKeyframe[] = [...kfPoints.entries()]
      .sort((a, b) => a[0] - b[0])
      .map(([offsetUs, volume]) => ({ offsetUs: Math.round(offsetUs), volume }));

    // Beat analysis slice only on first segment (with valid analyzedEndUs covering beats)
    let beatAnalysis = undefined;
    if (isFirst && bgm.beatAnalysis && bgm.beatAnalysis.beatTimesUs.length >= 2) {
      const beatsInTimeline = bgm.beatAnalysis.beatTimesUs.filter(
        (b) => b >= 0 && b <= actualDurationUs,
      );
      if (beatsInTimeline.length >= 2) {
        beatAnalysis = {
          ...bgm.beatAnalysis,
          analyzedStartUs: 0,
          analyzedEndUs: Math.max(actualDurationUs, beatsInTimeline.at(-1)!),
          beatTimesUs: beatsInTimeline,
        };
      }
    }

    musicClips.push({
      id: `${planId}-bgm-${loopIdx + 1}`,
      kind: "music",
      sourcePath: bgm.sourcePath,
      label: bgm.label,
      ...(bgm.builtinTrackId ? { builtinTrackId: bgm.builtinTrackId } : {}),
      timelineInUs: cursorUs,
      sourceInUs: 0,
      sourceOutUs: segDurUs,
      volume: baseVol,
      ...(overlappingSpeech.length > 0 ? { volumeKeyframes } : {}),
      fadeInUs: isFirst ? Math.min(400_000, Math.floor(segDurUs / 4)) : 120_000,
      fadeOutUs: isLast ? Math.min(1_800_000, Math.floor(segDurUs / 3)) : 120_000,
      ducking: {
        enabled: overlappingSpeech.length > 0,
        targetVolume: duckVol,
        ...(overlappingSpeech.length > 0 ? { duckWindowsUs: overlappingSpeech } : {}),
      },
      ...(beatAnalysis ? { beatAnalysis } : {}),
    });

    cursorUs += segDurUs;
    loopIdx += 1;
  }

  return musicClips;
}

/**
 * 3. Injects overlays (Hero Title, Chapter Capsules, Punch Words), B-roll V2 track,
 *    looped BGM with speech ducking, and Jianying scene effects onto the compiled EditPlan.
 */
export function enrichCompiledPlanWithCraft(input: {
  plan: EditPlan;
  guardedClips: GuardedClip[];
  sourcesById: Map<string, RoughCutSourceVideo>;
  shotIdByVideoId: Map<string, string>;
  storyStructure?: StoryStructure;
  playbook?: EditingPlaybook;
  bgm?: PreparedBgmContext;
}): {
  plan: EditPlan;
  adjustments: BoundaryGuardAdjustment[];
} {
  const adjustments: BoundaryGuardAdjustment[] = [];
  const plan = structuredClone(input.plan);
  const packaging: PackagingDensity = input.playbook?.packagingDensity || "standard";
  const primaryTrack = plan.tracks.find((t) => t.kind === "video" && t.role !== "broll");
  if (!primaryTrack || primaryTrack.kind !== "video" || primaryTrack.items.length === 0) {
    return { plan, adjustments };
  }
  const compiledClips = primaryTrack.items;

  // Apply punch-in scale transform where guardedClip has technique === "punch_in"
  for (let i = 0; i < compiledClips.length; i++) {
    const guarded = input.guardedClips[i];
    const clip = compiledClips[i];
    if (guarded?.technique === "punch_in" && !clip.transform) {
      clip.transform = {
        x: 0,
        y: 0,
        scaleX: 1.14,
        scaleY: 1.14,
        rotationDeg: 0,
        opacity: 1,
      };
    }
  }

  // 3a. Compile Overlays (Sparse Location/Time Capsules + Diversified Reaction Flower Texts — NO poetic Hero Title)
  const overlays: OverlayItem[] = [];
  const seenChapters = new Set<string>();
  const chapterById = new Map(
    (input.storyStructure?.chapters || []).map((ch, idx) => [ch.chapterId, { ch, idx }]),
  );
  const captionTrack = plan.tracks.find((t) => t.kind === "caption");
  const existingCues = captionTrack?.kind === "caption" ? captionTrack.items : [];

  const maxCapsules = packaging === "minimal" ? 0 : packaging === "rich" ? 5 : 4;
  const maxPunches = packaging === "minimal" ? 0 : packaging === "rich" ? 4 : 2;
  const minCapsuleGapUs = packaging === "rich" ? 12_000_000 : 15_000_000;
  const minPunchGapUs = packaging === "rich" ? 14_000_000 : 18_000_000;

  let capsuleCount = 0;
  let punchCount = 0;
  let lastCapsuleEndUs = -30_000_000;
  let lastPunchEndUs = -30_000_000;

  const PUNCH_STYLE_VARIANTS: ReadonlyArray<{
    preset: string;
    x: number;
    y: number;
    rotationDeg: number;
    intro: string;
    outro: string;
  }> = [
    { preset: "punch_handwriting", x: 0.73, y: 0.22, rotationDeg: -3.5, intro: "弹入", outro: "弹出" },
    { preset: "punch_bold_pop", x: 0.28, y: 0.24, rotationDeg: 2.5, intro: "弹性伸缩", outro: "向上溶解" },
    { preset: "punch_editorial", x: 0.50, y: 0.17, rotationDeg: 0, intro: "向上露出", outro: "向下擦除" },
    { preset: "punch_mint", x: 0.71, y: 0.28, rotationDeg: -2.0, intro: "右上弹入", outro: "右上弹出" },
  ];

  for (let i = 0; i < compiledClips.length; i++) {
    const clip = compiledClips[i];
    const guarded = input.guardedClips[i];
    if (!guarded) continue;
    const clipRenderDurUs = Math.round((clip.sourceOutUs - clip.sourceInUs) / clip.speed);
    if (clipRenderDurUs < 900_000) continue;

    // Chapter location/time corner note on explicit overlayCapsule or first clip of a new chapter
    const chInfo = guarded.chapterId ? chapterById.get(guarded.chapterId) : undefined;
    const isNewChapter = Boolean(guarded.chapterId && !seenChapters.has(guarded.chapterId));
    if (guarded.chapterId) seenChapters.add(guarded.chapterId);
    const rawCapsule =
      guarded.overlayCapsule ||
      (isNewChapter ? chInfo?.ch.capsuleLabel || "" : "");
    const capsuleText = sanitizeOverlayText(rawCapsule, 16);
    const isTeaserSlogan = /预告|开场|先看|悬念/.test(capsuleText);
    if (
      capsuleCount < maxCapsules &&
      capsuleText &&
      !isTeaserSlogan &&
      i > 0 &&
      clip.timelineInUs - lastCapsuleEndUs >= minCapsuleGapUs
    ) {
      try {
        const item = createTemplateOverlay({
          id: `${plan.id}-ov-cap-${i + 1}`,
          templateKey: OVERLAY_TEMPLATE_KEYS.note,
          anchorClip: clip,
          text: capsuleText,
        });
        item.textStylePreset = "chapter_capsule";
        item.jianyingIntro = "向右缓入";
        item.jianyingOutro = "向左缓出";
        item.transform.x = 0.08;
        item.transform.y = 0.09;
        item.transform.rotationDeg = 0;
        overlays.push(item);
        capsuleCount += 1;
        lastCapsuleEndUs = item.endUs;
        continue;
      } catch {
        // Ignore
      }
    }

    // Sparse reaction flower text — only when no dialogue subtitle overlaps this window
    const punchText = sanitizeOverlayText(guarded.overlayPunch, 12);
    if (
      punchText &&
      punchCount < maxPunches &&
      clip.timelineInUs - lastPunchEndUs >= minPunchGapUs
    ) {
      const checkStartUs = clip.timelineInUs + Math.min(450_000, Math.floor(clipRenderDurUs / 3));
      const windowEndUs = Math.min(
        clip.timelineInUs + clipRenderDurUs,
        clip.timelineInUs + 1_800_000,
      );
      const overlapsCaption = existingCues.some(
        (cue) => cue.startUs < windowEndUs && cue.endUs > checkStartUs,
      );
      if (!overlapsCaption) {
        try {
          const variant = PUNCH_STYLE_VARIANTS[punchCount % PUNCH_STYLE_VARIANTS.length];
          const item = createTemplateOverlay({
            id: `${plan.id}-ov-punch-${i + 1}`,
            templateKey: OVERLAY_TEMPLATE_KEYS.punch,
            anchorClip: clip,
            text: punchText,
          });
          item.textStylePreset = variant.preset;
          item.jianyingIntro = variant.intro;
          item.jianyingOutro = variant.outro;
          item.transform.x = variant.x;
          item.transform.y = variant.y;
          item.transform.rotationDeg = variant.rotationDeg;
          overlays.push(item);
          punchCount += 1;
          lastPunchEndUs = item.endUs;
        } catch {
          // Ignore
        }
      }
    }
  }

  if (overlays.length > 0) {
    const existingOv = plan.tracks.find((t) => t.kind === "overlay");
    if (existingOv?.kind === "overlay") {
      existingOv.items.push(...overlays);
    } else {
      plan.tracks.push({
        id: `${plan.id}-overlay-track-1`,
        kind: "overlay",
        items: overlays,
      });
    }
  }

  // 3b. Compile B-roll Cutaway Secondary Video Track (role: "broll")
  const brollItems: VideoClip[] = [];
  let lastBrollEndUs = 0;

  for (let i = 0; i < compiledClips.length; i++) {
    const anchor = compiledClips[i];
    const guarded = input.guardedClips[i];
    if (!guarded?.brollOverlays?.length) continue;
    const anchorDurUs = Math.round((anchor.sourceOutUs - anchor.sourceInUs) / anchor.speed);
    if (anchorDurUs < 3_200_000) continue;

    for (const spec of guarded.brollOverlays) {
      const brollSrc = input.sourcesById.get(spec.videoId);
      const brollShotId = input.shotIdByVideoId.get(spec.videoId);
      if (!brollSrc || !brollShotId) continue;

      const maxSrcUs = Math.round(Math.max(0.1, brollSrc.durationSec) * US_PER_SECOND);
      const sourceInUs = Math.max(0, Math.min(maxSrcUs, Math.round(spec.startSec * US_PER_SECOND)));
      const maxOverlayDurUs = Math.min(
        Math.round((spec.endSec - spec.startSec) * US_PER_SECOND),
        anchorDurUs - 1_200_000,
      );
      const sourceOutUs = Math.min(maxSrcUs, sourceInUs + maxOverlayDurUs);
      const brollDurUs = sourceOutUs - sourceInUs;
      if (brollDurUs < 800_000) continue;

      const requestedTimelineInUs =
        anchor.timelineInUs +
        Math.max(600_000, Math.min(Math.round(spec.offsetSec * US_PER_SECOND), anchorDurUs - brollDurUs - 400_000));
      if (
        requestedTimelineInUs < lastBrollEndUs + 200_000 ||
        requestedTimelineInUs + brollDurUs > plan.actualDurationUs
      ) {
        continue;
      }

      brollItems.push({
        id: `${plan.id}-broll-${brollItems.length + 1}`,
        candidateId: `${brollShotId}::broll-${sourceInUs}-${sourceOutUs}#${brollItems.length + 1}`,
        shotId: brollShotId,
        videoId: spec.videoId,
        sourcePath: brollSrc.sourcePath,
        sourceInUs,
        sourceOutUs,
        timelineInUs: requestedTimelineInUs,
        speed: 1,
        volume: 0,
        role: "broll",
        anchorClipId: anchor.id,
        technique: "broll_cutaway",
        selectionReason: spec.intent || "口播原声不断，切入特写空镜丰富画面",
        confidence: 0.88,
      });
      lastBrollEndUs = requestedTimelineInUs + brollDurUs;
      adjustments.push({
        clipIndex: i,
        videoId: spec.videoId,
        kind: "broll_overlay_compiled",
        detail: `挂载 ${(brollDurUs / US_PER_SECOND).toFixed(1)}s B-roll 画面覆盖层（底层人声不断）`,
      });
    }
  }

  if (brollItems.length > 0) {
    plan.tracks.push({
      id: `${plan.id}-video-broll-track`,
      kind: "video",
      role: "broll",
      items: brollItems,
    });
  }

  // 3c. Compile Looped BGM Audio Track with Speech-Ducking Keyframes
  if (input.bgm?.sourcePath) {
    const speechWindowsUs: Array<{ startUs: number; endUs: number }> = [];
    for (const clip of compiledClips) {
      if (clip.volume <= 0.4) continue;
      const subSegs = clip.evidence?.subtitleSegments || [];
      if (subSegs.length > 0) {
        for (const seg of subSegs) {
          const startUs =
            clip.timelineInUs + Math.round((seg.startUs - clip.sourceInUs) / clip.speed);
          const endUs =
            clip.timelineInUs + Math.round((seg.endUs - clip.sourceInUs) / clip.speed);
          if (endUs > startUs) speechWindowsUs.push({ startUs, endUs });
        }
      }
    }

    const bgmClips = buildLoopedBgmClips({
      planId: plan.id,
      actualDurationUs: plan.actualDurationUs,
      bgm: input.bgm,
      speechWindowsUs,
    });
    if (bgmClips.length > 0) {
      const existingAudio = plan.tracks.find((t) => t.kind === "audio");
      if (existingAudio?.kind === "audio") {
        existingAudio.items.push(...bgmClips);
      } else {
        plan.tracks.push({
          id: `${plan.id}-audio-track-1`,
          kind: "audio",
          items: bgmClips,
        });
      }
    }
  }

  // 3d. Jianying Atmospheric Scene Effects (for standard / rich packaging)
  if (packaging !== "minimal" && plan.actualDurationUs >= 3_000_000) {
    const effects: SceneEffectItem[] = [
      {
        id: `${plan.id}-fx-open`,
        effectKey: "film_glow",
        jianyingEffectName: "胶片漏光",
        startUs: 0,
        endUs: Math.min(2_400_000, plan.actualDurationUs),
      },
    ];
    if (packaging === "rich" && plan.actualDurationUs >= 8_000_000) {
      effects.push({
        id: `${plan.id}-fx-close`,
        effectKey: "vignette",
        jianyingEffectName: "暗角",
        startUs: Math.max(2_500_000, plan.actualDurationUs - 3_000_000),
        endUs: plan.actualDurationUs,
      });
    }
    plan.sceneEffects = effects;
  }

  // Provenance metadata enrichment
  plan.provenance = {
    ...plan.provenance,
    ...(input.playbook?.packagingDensity ? { packagingDensity: input.playbook.packagingDensity } : {}),
    ...(input.playbook?.pacingDensity ? { pacingDensity: input.playbook.pacingDensity } : {}),
    ...(input.playbook?.targetPlatform ? { targetPlatform: input.playbook.targetPlatform } : {}),
    ...(input.storyStructure?.narrativeSkeleton
      ? { narrativeSkeleton: input.storyStructure.narrativeSkeleton }
      : {}),
  };

  return { plan, adjustments };
}
