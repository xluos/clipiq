import type { ClipEmotion, EmotionTone } from "../../../src/types";
import type {
  DroppedMaterialDecision,
  FreeformClipSelection,
  FreeformRoughCutDraft,
  MaterialUnderstanding,
  ModelStageClient,
  NormalizedUsage,
  RoughCutSourceVideo,
  StoryChapterPlan,
  StoryStructure,
} from "./types";
import { addUsage, throwIfAborted, zeroUsage } from "./types";

const VALID_EMOTION_TONES = new Set<EmotionTone>([
  "neutral",
  "calm",
  "warm",
  "upbeat",
  "tense",
  "reflective",
]);

const VALID_TRANSITIONS = new Set(["cut", "dissolve", "fade"]);

export type StoryStructureInput = {
  materials: MaterialUnderstanding[];
  goal: string;
  stylePreset?: string;
  targetDurationSec?: number;
  extraInstructions?: string;
};

export type FreeformClipPlanInput = {
  storyStructure: StoryStructure;
  materials: MaterialUnderstanding[];
  sources: RoughCutSourceVideo[];
  goal: string;
  stylePreset?: string;
  targetDurationSec?: number;
  extraInstructions?: string;
};

export type PlannerCallOptions = {
  temperature?: number;
  maxTokens?: number;
  timeoutMs?: number;
  enableThinking?: boolean;
  seed?: number;
  signal?: AbortSignal;
};

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function extractJsonFallback(rawText: string): unknown {
  const trimmed = String(rawText || "").trim();
  if (!trimmed) return null;
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1].trim() : trimmed;
  try {
    return JSON.parse(candidate);
  } catch {
    const firstBrace = candidate.indexOf("{");
    const lastBrace = candidate.lastIndexOf("}");
    if (firstBrace >= 0 && lastBrace > firstBrace) {
      try {
        return JSON.parse(candidate.slice(firstBrace, lastBrace + 1));
      } catch {
        return null;
      }
    }
    return null;
  }
}

/**
 * Formats ALL source materials compactly for Stage 3a global selection.
 * Deliberately imposes ZERO 120/200 candidate hard cap so 50–150+ videos are
 * evaluated holistically in one pass.
 */
export function buildStoryStructurePrompt(input: StoryStructureInput): {
  systemText: string;
  userText: string;
} {
  const systemText = [
    "你是资深剪辑导演，正在执行多素材自动粗剪的「步骤 3a：全局选材与叙事结构规划」。",
    "你会看到全部素材的摘要与自然语义分段（无截断）。请严格围绕用户的剪辑目标与风格要求，筛选真正有价值的素材与片段，组织清晰的章节结构，并说明被舍弃素材的原因。",
    "原则：",
    "1. 风格与结构完全服从用户的 goal 与 stylePreset（教程、纪录、口播、旅行、产品演示、高光混剪、采访等各有最适合的结构，不要套用固定模板）。",
    "2. 只能引用输入中真实存在的 videoId 与 segmentId，禁止虚构 ID。",
    "3. 优先挑选信息密度高、画质/表达清晰、推进主线的素材；果断舍弃重复拍摄、无意义晃动或偏离主题的素材，并在 droppedMaterials 中记录原因。",
    "4. 目标时长（如有提供）仅作柔性参考，优先保证内容起承转合与收尾完整。",
    "5. 只输出一个合法 JSON 对象，字段：narrativeArc, theme?, pacingStyle?, chapters: [{ chapterId, title, purpose, selectedVideoIds, selectedSegmentIds }], selectedVideoIds, selectedSegmentIds, droppedMaterials: [{ videoId, reason }] 。",
  ].join("\n");

  const materialLines: string[] = [];
  for (const [index, mat] of input.materials.entries()) {
    const header = [
      `#${index + 1} [${mat.videoId}] "${mat.title}"`,
      `${mat.durationSec.toFixed(1)}s`,
      `scene=${mat.sceneType}`,
      `mood=${mat.overallMood}`,
      `usability=${mat.usabilityScore.toFixed(2)}`,
      mat.usable ? "usable=Y" : `usable=N(${mat.skipReason || "skip"})`,
    ].join(" | ");
    materialLines.push(`${header}\n  摘要: ${mat.summary}`);
    for (const seg of mat.segments) {
      const tags = seg.tags.length ? ` [${seg.tags.join(",")}]` : "";
      const keep = seg.keepRecommended ? "★" : "·";
      materialLines.push(
        `  ${keep} ${seg.segmentId} [${seg.startSec.toFixed(1)}-${seg.endSec.toFixed(1)}s] ${seg.kind} (${seg.highlightScore.toFixed(2)})${tags}: ${seg.summary}`,
      );
    }
  }

  const userLines = [
    `# 剪辑目标`,
    input.goal.trim(),
    ...(input.stylePreset ? [`# 风格预设\n${input.stylePreset}`] : []),
    ...(input.targetDurationSec && input.targetDurationSec > 0
      ? [`# 参考目标时长（柔性参考，不要为了凑时长砍掉重要结尾）\n约 ${input.targetDurationSec.toFixed(1)} 秒`]
      : [`# 参考目标时长\n不限（由内容自然节奏决定）`]),
    ...(input.extraInstructions ? [`# 补充要求\n${input.extraInstructions}`] : []),
    "",
    `# 全部素材清单（共 ${input.materials.length} 条素材）`,
    ...materialLines,
  ];

  return { systemText, userText: userLines.join("\n") };
}

export function parseStoryStructureResponse(
  raw: unknown,
  materials: MaterialUnderstanding[],
): StoryStructure {
  const obj = (raw && typeof raw === "object" && !Array.isArray(raw)
    ? raw
    : {}) as Record<string, unknown>;
  const materialById = new Map(materials.map((m) => [m.videoId, m]));
  const segmentToVideoId = new Map<string, string>();
  for (const mat of materials) {
    for (const seg of mat.segments) {
      segmentToVideoId.set(seg.segmentId, mat.videoId);
    }
  }

  const narrativeArc = String(obj.narrativeArc || obj.narrative_arc || "").trim()
    || "按素材内容自然推进，完成清晰起承转合。";
  const theme = String(obj.theme || "").trim() || undefined;
  const pacingStyle = String(obj.pacingStyle || obj.pacing_style || "").trim() || undefined;

  const selectedVideoSet = new Set<string>();
  const selectedSegmentSet = new Set<string>();
  const chapters: StoryChapterPlan[] = [];

  const rawChapters = Array.isArray(obj.chapters) ? obj.chapters : [];
  for (const [index, item] of rawChapters.entries()) {
    if (!item || typeof item !== "object") continue;
    const rec = item as Record<string, unknown>;
    const chapterId = String(rec.chapterId || rec.chapter_id || `chapter-${index + 1}`).trim();
    const title = String(rec.title || `章节 ${index + 1}`).trim();
    const purpose = String(rec.purpose || "").trim() || title;

    const rawSegIds = Array.isArray(rec.selectedSegmentIds ?? rec.selected_segment_ids)
      ? (rec.selectedSegmentIds ?? rec.selected_segment_ids) as unknown[]
      : [];
    const chapterSegIds: string[] = [];
    const chapterVidSet = new Set<string>();

    const rawVidIds = Array.isArray(rec.selectedVideoIds ?? rec.selected_video_ids)
      ? (rec.selectedVideoIds ?? rec.selected_video_ids) as unknown[]
      : [];
    for (const vid of rawVidIds) {
      const videoId = String(vid || "").trim();
      if (materialById.has(videoId)) {
        chapterVidSet.add(videoId);
        selectedVideoSet.add(videoId);
      }
    }
    for (const sid of rawSegIds) {
      const segmentId = String(sid || "").trim();
      const parentVideoId = segmentToVideoId.get(segmentId);
      if (parentVideoId) {
        if (!chapterSegIds.includes(segmentId)) chapterSegIds.push(segmentId);
        chapterVidSet.add(parentVideoId);
        selectedVideoSet.add(parentVideoId);
        selectedSegmentSet.add(segmentId);
      }
    }
    if (chapterVidSet.size > 0) {
      chapters.push({
        chapterId,
        title,
        purpose,
        selectedVideoIds: [...chapterVidSet],
        selectedSegmentIds: chapterSegIds,
      });
    }
  }

  // Merge top-level selectedVideoIds / selectedSegmentIds if provided
  const rawTopVideos = Array.isArray(obj.selectedVideoIds ?? obj.selected_video_ids)
    ? (obj.selectedVideoIds ?? obj.selected_video_ids) as unknown[]
    : [];
  for (const vid of rawTopVideos) {
    const videoId = String(vid || "").trim();
    if (materialById.has(videoId)) selectedVideoSet.add(videoId);
  }
  const rawTopSegments = Array.isArray(obj.selectedSegmentIds ?? obj.selected_segment_ids)
    ? (obj.selectedSegmentIds ?? obj.selected_segment_ids) as unknown[]
    : [];
  for (const sid of rawTopSegments) {
    const segmentId = String(sid || "").trim();
    const parentVideoId = segmentToVideoId.get(segmentId);
    if (parentVideoId) {
      selectedSegmentSet.add(segmentId);
      selectedVideoSet.add(parentVideoId);
    }
  }

  // Fallback if model returned no valid selections despite usable materials
  if (selectedVideoSet.size === 0 && materials.length > 0) {
    const usable = materials.filter((m) => m.usable);
    const fallbackPool = usable.length > 0 ? usable : materials;
    for (const mat of fallbackPool) {
      selectedVideoSet.add(mat.videoId);
      for (const seg of mat.segments.filter((s) => s.keepRecommended)) {
        selectedSegmentSet.add(seg.segmentId);
      }
    }
  }

  if (chapters.length === 0 && selectedVideoSet.size > 0) {
    chapters.push({
      chapterId: "chapter-1",
      title: "主线内容",
      purpose: narrativeArc,
      selectedVideoIds: [...selectedVideoSet],
      selectedSegmentIds: [...selectedSegmentSet],
    });
  }

  const modelDropReasonById = new Map<string, string>();
  const rawDropped = Array.isArray(obj.droppedMaterials ?? obj.dropped_materials)
    ? (obj.droppedMaterials ?? obj.dropped_materials) as unknown[]
    : [];
  for (const item of rawDropped) {
    if (!item || typeof item !== "object") continue;
    const rec = item as Record<string, unknown>;
    const videoId = String(rec.videoId || rec.video_id || "").trim();
    const reason = String(rec.reason || "").trim();
    if (videoId && reason) modelDropReasonById.set(videoId, reason);
  }

  const droppedMaterials: DroppedMaterialDecision[] = [];
  for (const mat of materials) {
    if (!selectedVideoSet.has(mat.videoId)) {
      droppedMaterials.push({
        videoId: mat.videoId,
        reason: modelDropReasonById.get(mat.videoId)
          || mat.skipReason
          || "未纳入本版主线叙事",
      });
    }
  }

  return {
    narrativeArc,
    ...(theme ? { theme } : {}),
    ...(pacingStyle ? { pacingStyle } : {}),
    chapters,
    selectedVideoIds: [...selectedVideoSet],
    selectedSegmentIds: [...selectedSegmentSet],
    droppedMaterials,
  };
}

export async function planStoryStructure(
  input: StoryStructureInput,
  client: ModelStageClient,
  options: PlannerCallOptions = {},
): Promise<{ structure: StoryStructure; usage: NormalizedUsage }> {
  throwIfAborted(options.signal);
  const prompt = buildStoryStructurePrompt(input);
  const response = await client.completeJson<Record<string, unknown>>({
    model: client.model,
    systemText: prompt.systemText,
    parts: [{ type: "text", text: prompt.userText }],
    temperature: options.temperature ?? 0.3,
    maxTokens: options.maxTokens ?? 4096,
    responseFormat: { type: "json_object" },
    ...(client.capabilities.supportsThinkingControl
      ? { enableThinking: options.enableThinking ?? true }
      : {}),
    ...(options.timeoutMs != null ? { timeoutMs: options.timeoutMs } : {}),
    ...(options.seed != null ? { seed: options.seed } : {}),
    ...(options.signal ? { signal: options.signal } : {}),
  });

  const payload = response.parsed ?? extractJsonFallback(response.rawText);
  const structure = parseStoryStructureResponse(payload, input.materials);
  const usage = zeroUsage();
  addUsage(usage, response.usage);
  return { structure, usage };
}

export function buildFreeformClipPlanPrompt(input: FreeformClipPlanInput): {
  systemText: string;
  userText: string;
} {
  const systemText = [
    "你是专业视频粗剪师，正在执行「步骤 3b：自由入出点精剪与时间线编排」。",
    "你拿到了步骤 3a 选中的素材及其完整分段、逐句/逐词时间轴字幕和静音点。请直接输出有序的成片片段序列 selections。",
    "关键原则：",
    "1. 你拥有完全自由的入出点裁剪权：直接为每个片段指定精确的 startSec 与 endSec（必须在 [0, durationSec] 内且 endSec > startSec）。",
    "2. 不要机械切碎长镜头：一段连贯的 15-25 秒讲解或完整动作可以直接保留完整区间；快节奏空镜或高光动作也可以利落裁成 1.5-3 秒。节奏由用户目标与风格决定。",
    "3. 对白类片段尽量对齐完整语句的起止时间，避免把一句话拦腰切断。",
    "4. transition 可选 cut | dissolve | fade（默认 cut，场景切换或情绪过渡时可用 dissolve/fade）；可选 speed（如 1.0/1.25/1.5）、captionText、voiceover。",
    "5. 只能引用下方已展开素材的 videoId。",
    "6. 只输出一个合法 JSON 对象，字段：title?, narrativeNotes?, selections: [{ videoId, startSec, endSec, intent, chapterId?, segmentId?, transition?, transitionDurationSec?, speed?, volume?, confidence?, emotion?: { tone, intensity, confidence, reason }, captionText?, voiceover? }], voiceovers?: [{ afterClipIndex, text }] 。",
  ].join("\n");

  const materialById = new Map(input.materials.map((m) => [m.videoId, m]));
  const sourceById = new Map(input.sources.map((s) => [s.videoId, s]));
  const selectedSegmentSet = new Set(input.storyStructure.selectedSegmentIds);

  const chapterLines = input.storyStructure.chapters.map((ch, idx) =>
    `${idx + 1}. [${ch.chapterId}] ${ch.title} — ${ch.purpose} (videos: ${ch.selectedVideoIds.join(", ")})`,
  );

  const expandedBlocks: string[] = [];
  for (const videoId of input.storyStructure.selectedVideoIds) {
    const mat = materialById.get(videoId);
    const src = sourceById.get(videoId);
    if (!mat || !src) continue;

    const lines: string[] = [
      `## [${videoId}] ${mat.title} (总时长 ${mat.durationSec.toFixed(2)}s | scene=${mat.sceneType} | mood=${mat.overallMood})`,
      `摘要: ${mat.summary}`,
      "自然分段:",
    ];
    for (const seg of mat.segments) {
      const mark = selectedSegmentSet.has(seg.segmentId) ? "[已选]" : "[备选]";
      const speech = seg.speechText ? ` | 语音: ${seg.speechText}` : "";
      lines.push(
        `  - ${mark} ${seg.segmentId} [${seg.startSec.toFixed(2)}s-${seg.endSec.toFixed(2)}s] ${seg.kind} (score=${seg.highlightScore.toFixed(2)}): ${seg.summary}${speech}`,
      );
    }
    const transcript = src.transcriptSegments || [];
    if (transcript.length > 0) {
      lines.push("完整字幕时间轴:");
      for (const seg of transcript) {
        const wordHint = seg.words?.length
          ? ` (词级时间: ${seg.words[0].startSec.toFixed(2)}s..${seg.words[seg.words.length - 1].endSec.toFixed(2)}s, ${seg.words.length}词)`
          : "";
        lines.push(
          `  [${seg.startSec.toFixed(2)}s-${seg.endSec.toFixed(2)}s] ${String(seg.text || "").trim()}${wordHint}`,
        );
      }
    }
    if (mat.silenceIntervals.length > 0) {
      lines.push(
        `静音区间: ${mat.silenceIntervals.map((s) => `[${s.startSec.toFixed(2)}-${s.endSec.toFixed(2)}s]`).join(", ")}`,
      );
    }
    expandedBlocks.push(lines.join("\n"));
  }

  const userLines = [
    `# 剪辑目标\n${input.goal.trim()}`,
    ...(input.stylePreset ? [`# 风格预设\n${input.stylePreset}`] : []),
    ...(input.targetDurationSec && input.targetDurationSec > 0
      ? [`# 参考目标时长（柔性）\n约 ${input.targetDurationSec.toFixed(1)} 秒`]
      : [`# 参考目标时长\n不限`]),
    ...(input.extraInstructions ? [`# 补充要求\n${input.extraInstructions}`] : []),
    "",
    `# 叙事结构（步骤 3a 结论）`,
    `主线: ${input.storyStructure.narrativeArc}`,
    ...chapterLines,
    "",
    `# 已选素材完整证据（共 ${expandedBlocks.length} 条）`,
    ...expandedBlocks,
  ];

  return { systemText, userText: userLines.join("\n") };
}

function parseOptionalEmotion(raw: unknown): ClipEmotion | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const rec = raw as Record<string, unknown>;
  const tone = String(rec.tone || "").trim() as EmotionTone;
  const intensity = Number(rec.intensity);
  const confidence = Number(rec.confidence);
  const reason = String(rec.reason || "").trim();
  if (
    !VALID_EMOTION_TONES.has(tone)
    || !Number.isFinite(intensity)
    || !Number.isFinite(confidence)
    || !reason
  ) {
    return undefined;
  }
  return {
    tone,
    intensity: Number(clamp(intensity, 0, 1).toFixed(4)),
    confidence: Number(clamp(confidence, 0, 1).toFixed(4)),
    reason,
    source: "planner",
  };
}

export function parseFreeformDraftResponse(
  raw: unknown,
  sourceByVideoId: Map<string, RoughCutSourceVideo>,
): FreeformRoughCutDraft {
  const obj = (raw && typeof raw === "object" && !Array.isArray(raw)
    ? raw
    : {}) as Record<string, unknown>;
  const title = String(obj.title || "").trim() || undefined;
  const narrativeNotes = String(obj.narrativeNotes || obj.narrative_notes || "").trim() || undefined;
  const rawSelections = Array.isArray(obj.selections) ? obj.selections : [];

  const selections: FreeformClipSelection[] = [];
  for (const item of rawSelections) {
    if (!item || typeof item !== "object") continue;
    const rec = item as Record<string, unknown>;
    const videoId = String(rec.videoId || rec.video_id || "").trim();
    if (!videoId || !sourceByVideoId.has(videoId)) continue;

    const startSec = Number(rec.startSec ?? rec.start_sec ?? rec.start);
    const endSec = Number(rec.endSec ?? rec.end_sec ?? rec.end);
    if (!Number.isFinite(startSec) || !Number.isFinite(endSec)) continue;

    const intent = String(rec.intent || rec.reason || rec.selectionReason || "").trim() || "推进主线内容";
    const rawTransition = String(rec.transition || "cut").trim().toLowerCase();
    const transition = VALID_TRANSITIONS.has(rawTransition)
      ? (rawTransition as "cut" | "dissolve" | "fade")
      : "cut";
    const rawTransDur = Number(rec.transitionDurationSec ?? rec.transition_duration_sec);
    const transitionDurationSec = Number.isFinite(rawTransDur) && rawTransDur > 0
      ? Number(clamp(rawTransDur, 0.05, 2.0).toFixed(3))
      : undefined;

    const rawSpeed = Number(rec.speed);
    const speed = Number.isFinite(rawSpeed) && rawSpeed > 0
      ? Number(clamp(rawSpeed, 0.25, 4.0).toFixed(3))
      : 1;
    const rawVolume = Number(rec.volume);
    const volume = Number.isFinite(rawVolume) && rawVolume >= 0
      ? Number(clamp(rawVolume, 0, 4).toFixed(3))
      : 1;
    const rawConfidence = Number(rec.confidence);
    const confidence = Number.isFinite(rawConfidence)
      ? Number(clamp(rawConfidence, 0, 1).toFixed(4))
      : 0.85;

    const chapterId = String(rec.chapterId || rec.chapter_id || "").trim() || undefined;
    const segmentId = String(rec.segmentId || rec.segment_id || "").trim() || undefined;
    const captionText = String(rec.captionText || rec.caption_text || "").trim() || undefined;
    const voiceover = String(rec.voiceover || "").trim() || undefined;
    const emotion = parseOptionalEmotion(rec.emotion);

    selections.push({
      videoId,
      startSec,
      endSec,
      intent,
      ...(chapterId ? { chapterId } : {}),
      ...(segmentId ? { segmentId } : {}),
      transition,
      ...(transitionDurationSec != null ? { transitionDurationSec } : {}),
      speed,
      volume,
      confidence,
      ...(emotion ? { emotion } : {}),
      ...(captionText ? { captionText } : {}),
      ...(voiceover ? { voiceover } : {}),
    });
  }

  const rawVoiceovers = Array.isArray(obj.voiceovers) ? obj.voiceovers : [];
  const voiceovers: Array<{ afterClipIndex: number; text: string }> = [];
  for (const item of rawVoiceovers) {
    if (!item || typeof item !== "object") continue;
    const rec = item as Record<string, unknown>;
    const afterClipIndex = Number(rec.afterClipIndex ?? rec.after_clip_index);
    const text = String(rec.text || "").trim();
    if (Number.isInteger(afterClipIndex) && afterClipIndex >= 0 && text) {
      voiceovers.push({ afterClipIndex, text });
    }
  }

  return {
    ...(title ? { title } : {}),
    ...(narrativeNotes ? { narrativeNotes } : {}),
    selections,
    ...(voiceovers.length > 0 ? { voiceovers } : {}),
  };
}

export async function planFreeformClips(
  input: FreeformClipPlanInput,
  client: ModelStageClient,
  options: PlannerCallOptions = {},
): Promise<{ draft: FreeformRoughCutDraft; usage: NormalizedUsage }> {
  throwIfAborted(options.signal);
  const prompt = buildFreeformClipPlanPrompt(input);
  const response = await client.completeJson<Record<string, unknown>>({
    model: client.model,
    systemText: prompt.systemText,
    parts: [{ type: "text", text: prompt.userText }],
    temperature: options.temperature ?? 0.3,
    maxTokens: options.maxTokens ?? 4096,
    responseFormat: { type: "json_object" },
    ...(client.capabilities.supportsThinkingControl
      ? { enableThinking: options.enableThinking ?? true }
      : {}),
    ...(options.timeoutMs != null ? { timeoutMs: options.timeoutMs } : {}),
    ...(options.seed != null ? { seed: options.seed } : {}),
    ...(options.signal ? { signal: options.signal } : {}),
  });

  const payload = response.parsed ?? extractJsonFallback(response.rawText);
  const sourceByVideoId = new Map(input.sources.map((s) => [s.videoId, s]));
  const draft = parseFreeformDraftResponse(payload, sourceByVideoId);
  const usage = zeroUsage();
  addUsage(usage, response.usage);
  return { draft, usage };
}
