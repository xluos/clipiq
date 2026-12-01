import type {
  ClipEmotion,
  EditTransitionType,
  EmotionTone,
} from "../../../src/types";
import { formatPlaybookForPrompt } from "./playbook-compiler";
import type {
  BrollOverlaySpec,
  DroppedMaterialDecision,
  EditingPlaybook,
  FreeformClipSelection,
  FreeformRoughCutDraft,
  MaterialUnderstanding,
  ModelStageClient,
  NarrativeSkeleton,
  NaturalSegment,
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

const VALID_TRANSITIONS = new Set<EditTransitionType>([
  "cut",
  "dissolve",
  "fade",
  "slide",
  "flash_white",
  "zoom_in",
  "whip_pan",
  "film_burn",
  "glitch",
]);

const VALID_SKELETONS = new Set<NarrativeSkeleton>([
  "cold_open_flashback",
  "climax_first",
  "mood_montage",
  "chaptered_daylog",
]);

export type StoryStructureInput = {
  materials: MaterialUnderstanding[];
  goal: string;
  stylePreset?: string;
  targetDurationSec?: number;
  extraInstructions?: string;
  playbook?: EditingPlaybook;
  bgmBpm?: number;
};

export type FreeformClipPlanInput = {
  storyStructure: StoryStructure;
  materials: MaterialUnderstanding[];
  sources: RoughCutSourceVideo[];
  goal: string;
  stylePreset?: string;
  targetDurationSec?: number;
  extraInstructions?: string;
  playbook?: EditingPlaybook;
  bgmBpm?: number;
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

function buildCrossMaterialIndexBlock(materials: MaterialUnderstanding[]): string[] {
  const usableSegs: Array<NaturalSegment & { videoTitle: string }> = [];
  for (const mat of materials) {
    if (!mat.usable) continue;
    for (const seg of mat.segments) {
      if (seg.kind === "filler") continue;
      usableSegs.push({ ...seg, videoTitle: mat.title });
    }
  }
  if (usableSegs.length === 0) return [];

  const lines: string[] = ["# 跨素材非线性组片索引（打破文件名顺序，优先按叙事功能选材）"];

  // 1. Scene cluster deduplication hints
  const byCluster = new Map<string, Array<NaturalSegment & { videoTitle: string }>>();
  for (const seg of usableSegs) {
    const key = String(seg.sceneCluster || "").trim();
    if (!key) continue;
    const list = byCluster.get(key) || [];
    list.push(seg);
    byCluster.set(key, list);
  }
  const multiTakeClusters = [...byCluster.entries()].filter(([, list]) => list.length >= 2);
  if (multiTakeClusters.length > 0) {
    lines.push("同场景多条拍摄簇（同动作/同机位重拍只挑最高分 1 条，或选不同景别如 wide+detail 互补，禁止同质连播）：");
    for (const [cluster, list] of multiTakeClusters.slice(0, 16)) {
      const sorted = [...list].sort((a, b) => b.highlightScore - a.highlightScore);
      const items = sorted
        .map((s) => `${s.segmentId}(${s.shotScale || s.kind}, score=${s.highlightScore.toFixed(2)})`)
        .join(", ");
      lines.push(`  - 簇「${cluster}」: ${items}`);
    }
  }

  // 2. Top Cold-Open Hook candidates
  const topHooks = [...usableSegs]
    .sort((a, b) => (b.hookScore ?? b.highlightScore) - (a.hookScore ?? a.highlightScore))
    .slice(0, 6);
  if (topHooks.length > 0) {
    lines.push(
      "Top 开场钩子候选（适合抽 1-2.5s 做 Cold Open 高光前置）: " +
        topHooks
          .map(
            (s) =>
              `${s.segmentId}[${s.startSec.toFixed(1)}-${s.endSec.toFixed(1)}s, hook=${(s.hookScore ?? s.highlightScore).toFixed(2)}, ${s.shotScale || s.kind}]`,
          )
          .join(" | "),
    );
  }

  // 3. Highlight live speech moments
  const liveSpeech = usableSegs
    .filter((s) => s.audioRole === "highlight_speech" || Boolean(s.speechText))
    .sort((a, b) => b.highlightScore - a.highlightScore)
    .slice(0, 8);
  if (liveSpeech.length > 0) {
    lines.push(
      "高价值现场原声/对话候选: " +
        liveSpeech
          .map((s) => `${s.segmentId}("${(s.speechText || s.summary).slice(0, 18)}")`)
          .join(" | "),
    );
  }

  // 4. Detail / B-roll pool
  const brollPool = usableSegs
    .filter((s) => s.kind === "broll" || s.shotScale === "detail" || s.shotScale === "wide")
    .sort((a, b) => b.highlightScore - a.highlightScore)
    .slice(0, 10);
  if (brollPool.length > 0) {
    lines.push(
      "高分空镜/特写细节池（用于建立场景、节奏蒙太奇或垫在口播画面上）: " +
        brollPool
          .map((s) => `${s.segmentId}(${s.shotScale || s.kind}: ${s.summary.slice(0, 14)})`)
          .join(" | "),
    );
  }

  return lines;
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
    "你是资深剪辑导演，正在执行多素材自动粗剪的「步骤 3a：全局选材与非线性叙事结构规划」。",
    "你会看到全部素材的摘要、镜头景别/运镜属性与跨素材功能索引（无截断）。请围绕用户的剪辑目标、套剪策略与目标时长，打破机械的文件编号流水账，设计有吸引力的叙事结构。",
    "原则：",
    "1. 风格与结构完全服从用户的 goal、stylePreset 与套剪策略：无脚本多碎片 Vlog 优先采用高光快切前置（cold_open_flashback）、结果前置（climax_first）、情绪蒙太奇（mood_montage）或景别递进章节（chaptered_daylog），绝不机械按文件名排队记流水账。",
    "2. 只能引用输入中真实存在的 videoId 与 segmentId，禁止虚构 ID。",
    "3. 同场景多次重拍（相同 sceneCluster）严禁重复入选同质镜头；优先挑选画质清晰、景别互补（wide 建立 + medium 人物 + close/detail 特写）的片段，并在 droppedMaterials 中记录淘汰原因。",
    "4. 如果提供了目标时长，请为每个章节分配合理的 targetDurationSec，使各章节预算之和贴近总目标时长，同时保证开头抓人、结尾收束完整。",
    "5. 标题与角标一律用日常白话纪实口吻：章节 title 和 capsuleLabel 只写客观地点/时间/事件（如“抵达郭庄”“竹林陡坡”“傍晚返程”），严禁文艺腔、散文抒情、古风造词或对仗押韵；capsuleLabel 只在跨大场景切换时填写（全片最多 3~5 个），冷开场章节不要加“高光预告”之类冗余角标。",
    "6. 只输出一个合法 JSON 对象，字段：narrativeArc, narrativeSkeleton? (cold_open_flashback|climax_first|mood_montage|chaptered_daylog), theme?, pacingStyle?, chapters: [{ chapterId, title, capsuleLabel? (≤8字客观地点/时间角标), purpose, targetDurationSec?, pacing? (fast|medium|slow), selectedVideoIds, selectedSegmentIds }], selectedVideoIds, selectedSegmentIds, droppedMaterials: [{ videoId, reason }] 。",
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
      const attrs = [
        seg.shotScale,
        seg.cameraMotion,
        seg.audioRole === "highlight_speech"
          ? "原声★"
          : seg.audioRole === "noisy_mute"
            ? "静音"
            : undefined,
        seg.sceneCluster ? `簇:${seg.sceneCluster}` : undefined,
      ].filter(Boolean);
      const attrText = attrs.length ? ` {${attrs.join("/")}}` : "";
      const tags = seg.tags.length ? ` [${seg.tags.join(",")}]` : "";
      const keep = seg.keepRecommended ? "★" : "·";
      materialLines.push(
        `  ${keep} ${seg.segmentId} [${seg.startSec.toFixed(1)}-${seg.endSec.toFixed(1)}s] ${seg.kind} (${seg.highlightScore.toFixed(2)})${attrText}${tags}: ${seg.summary}`,
      );
    }
  }

  const crossIndexLines =
    input.materials.length >= 2 ? buildCrossMaterialIndexBlock(input.materials) : [];

  const userLines = [
    `# 剪辑目标`,
    input.goal.trim() || "从碎片素材中提炼高吸引力主题，完成有层次、有节奏起伏的成片",
    ...(input.stylePreset ? [`# 风格预设\n${input.stylePreset}`] : []),
    ...(input.targetDurationSec && input.targetDurationSec > 0
      ? [`# 目标成片时长预算（各章节 targetDurationSec 之和请贴近此预算 ±12%）\n约 ${input.targetDurationSec.toFixed(1)} 秒`]
      : [`# 参考目标时长\n不限（由内容自然节奏决定）`]),
    ...(input.bgmBpm && input.bgmBpm > 0
      ? [`# 配乐节拍参考\nBGM 速度 ${input.bgmBpm} BPM（单拍 ${(60 / input.bgmBpm).toFixed(2)}s，4拍小节 ${(240 / input.bgmBpm).toFixed(2)}s）`]
      : []),
    ...(input.playbook ? [formatPlaybookForPrompt(input.playbook)] : []),
    ...(input.extraInstructions ? [`# 补充要求\n${input.extraInstructions}`] : []),
    ...(crossIndexLines.length > 0 ? ["", ...crossIndexLines] : []),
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
    || "高光悬念切入，景别交替推进场景，情绪自然收束。";
  const rawSkeleton = String(obj.narrativeSkeleton || obj.narrative_skeleton || "").trim() as NarrativeSkeleton;
  const narrativeSkeleton = VALID_SKELETONS.has(rawSkeleton) ? rawSkeleton : undefined;
  const openingTitle = String(obj.openingTitle || obj.opening_title || "").trim().slice(0, 16) || undefined;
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
    const capsuleLabel = String(rec.capsuleLabel || rec.capsule_label || "").trim().slice(0, 14) || undefined;
    const rawTargetSec = Number(rec.targetDurationSec ?? rec.target_duration_sec);
    const targetDurationSec = Number.isFinite(rawTargetSec) && rawTargetSec > 0
      ? Number(rawTargetSec.toFixed(1))
      : undefined;
    const rawPacing = String(rec.pacing || "").trim().toLowerCase();
    const pacing = rawPacing === "fast" || rawPacing === "medium" || rawPacing === "slow"
      ? rawPacing
      : undefined;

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
        ...(targetDurationSec != null ? { targetDurationSec } : {}),
        ...(pacing ? { pacing } : {}),
        ...(capsuleLabel ? { capsuleLabel } : {}),
      });
    }
  }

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
    ...(narrativeSkeleton ? { narrativeSkeleton } : {}),
    ...(openingTitle ? { openingTitle } : {}),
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
    temperature: options.temperature ?? 0.35,
    maxTokens: options.maxTokens ?? 4096,
    responseFormat: { type: "json_object" },
    ...(client.capabilities.supportsThinkingControl
      ? { enableThinking: options.enableThinking ?? true }
      : {}),
    timeoutMs: options.timeoutMs ?? 240_000,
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
  const packaging = input.playbook?.packagingDensity || "standard";
  const beatUnitSec = input.bgmBpm && input.bgmBpm > 0 ? 60 / input.bgmBpm : null;

  const systemText = [
    "你是专业视频精剪师，正在执行「步骤 3b：自由入出点精剪、剪辑技巧运用与时间线编排」。",
    "你拿到了步骤 3a 选中的素材及其分段景别/运镜、逐句/逐词字幕与静音点。请运用真实剪辑手法，直接输出有节奏起伏与视觉层次的片段序列 selections。",
    "关键剪辑技法与规则：",
    "1. 自由精准裁剪 [startSec, endSec]：严禁每个镜头都机械切 4-5 秒！请刻意营造「多短一长」呼吸感——例如 2-3 个 1.1-2.2s 的特写/动作快切蒙太奇，接 1 个 3.8-7s 的现场原声或情绪留白；完整连贯的重要讲述（如 12-20s）应保持完整不断句。",
    "2. 打破顺序与高光前置：若结构为 cold_open_flashback 或 climax_first，前 1-3 个镜头可用 0.9-1.8s 的高冲击瞬间（technique='cold_open'）快速抓人，再通过 flash_white / zoom_in / dissolve 进入主线。",
    "3. 景别递进与跳切规避：相邻镜头尽量切换景别（wide 远景建立 → medium 人物 → close/detail 特写细节）；对白片段对齐完整语句边界。",
    "4. 丰富转场语义（transition）：",
    "   - 连续动作/同场景景别切换用 cut（占 65%-80%，干脆利落）；",
    "   - 高光开场切正片或强卡点可用 flash_white（闪白）或 zoom_in（推进缩放）；",
    "   - 空间转移/打卡切换可用 whip_pan（甩镜模糊）或 slide（横向滑动）；",
    "   - 情绪沉淀/章节跨越可用 dissolve（叠化）、film_burn（胶片闪光）或 fade（黑场过渡）。",
    "5. A-roll 垫 B-roll 声画叠化（brollOverlays，可选）：如果某段主镜头是有声讲述（>5s），可在其中段挂载 1 段相关特写/空镜画面 [{ videoId, startSec, endSec, offsetSec, intent }]，实现人声不断、画面切特写的专业效果。",
    `6. 标题与花字克制点缀（当前包装密度=${packaging}）：`,
    "   - 方案 title 用直白日常口语命名（只写地点+做什么，如“周四去郭庄拍照”“午潮山徒步小环线”），严禁文艺造词、抒情散文腔、双关对仗或微电影式片名；画面不叠片头大标题（不要输出 overlayTitle）。",
    "   - 仅在切换大地点或时间段时可加 overlayCapsule（全片最多 3~5 处，≤8字客观地点/时间，如“14:30 · 郭庄”“进山竹林”）。",
    "   - 仅在无对白字幕的纯表情/动作反应镜头上，可极少量点缀口语吐槽或感叹 overlayPunch（全片最多 2~4 处，2~6字自然大白话，绝不在有对白字幕的镜头上重复叠花字；minimal 时一律不加）。",
    "7. 可标记 technique（cold_open | punch_in | ken_burns_in | speed_montage | beat_cut | establishing | reaction | closing_hold）及 speed（纯走路/准备过程可用 1.35-1.6 倍速，高光慢动作可用 0.8）。",
    "8. 只输出一个合法 JSON 对象，字段：title? (白话纪实命名), narrativeNotes?, selections: [{ videoId, startSec, endSec, intent, chapterId?, segmentId?, transition?, transitionDurationSec?, technique?, speed?, volume?, confidence?, emotion?: { tone, intensity, confidence, reason }, captionText?, voiceover?, overlayCapsule?, overlayPunch?, brollOverlays?: [{ videoId, startSec, endSec, offsetSec, intent? }] }], voiceovers?: [{ afterClipIndex, text }] 。",
  ].join("\n");

  const materialById = new Map(input.materials.map((m) => [m.videoId, m]));
  const sourceById = new Map(input.sources.map((s) => [s.videoId, s]));
  const selectedSegmentSet = new Set(input.storyStructure.selectedSegmentIds);

  const chapterLines = input.storyStructure.chapters.map((ch, idx) => {
    const budget = ch.targetDurationSec ? ` | 预算 ~${ch.targetDurationSec}s` : "";
    const pace = ch.pacing ? ` | 节奏:${ch.pacing}` : "";
    const cap = ch.capsuleLabel ? ` | 建议角标:"${ch.capsuleLabel}"` : "";
    return `${idx + 1}. [${ch.chapterId}] ${ch.title}${budget}${pace}${cap} — ${ch.purpose} (videos: ${ch.selectedVideoIds.join(", ")})`;
  });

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
      const meta = [
        seg.shotScale ? `scale=${seg.shotScale}` : "",
        seg.cameraMotion ? `motion=${seg.cameraMotion}` : "",
        seg.audioRole ? `audio=${seg.audioRole}` : "",
        seg.hookScore != null ? `hook=${seg.hookScore.toFixed(2)}` : "",
        seg.suggestedTagText ? `花字建议="${seg.suggestedTagText}"` : "",
      ].filter(Boolean).join(" ");
      lines.push(
        `  - ${mark} ${seg.segmentId} [${seg.startSec.toFixed(2)}s-${seg.endSec.toFixed(2)}s] ${seg.kind} (score=${seg.highlightScore.toFixed(2)}${meta ? ` | ${meta}` : ""}): ${seg.summary}${speech}`,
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

  // Also surface top B-roll cutaway candidates from non-selected usable videos if any exist
  const extraBrollPool = input.materials
    .filter((m) => m.usable && !input.storyStructure.selectedVideoIds.includes(m.videoId))
    .flatMap((m) =>
      m.segments
        .filter((s) => (s.kind === "broll" || s.shotScale === "detail") && s.highlightScore >= 0.6)
        .map((s) => `[${m.videoId} ${s.startSec.toFixed(1)}-${s.endSec.toFixed(1)}s] ${s.summary}`),
    )
    .slice(0, 8);

  const userLines = [
    `# 剪辑目标\n${input.goal.trim() || "提炼精彩瞬间，编排层次丰富、不平淡的高质量成片"}`,
    ...(input.stylePreset ? [`# 风格预设\n${input.stylePreset}`] : []),
    ...(input.targetDurationSec && input.targetDurationSec > 0
      ? [`# 目标总时长约束（所有片段实际播放时长之和请尽量落在 ${(input.targetDurationSec * 0.88).toFixed(0)}s ~ ${(input.targetDurationSec * 1.12).toFixed(0)}s 区间）\n目标 ${input.targetDurationSec.toFixed(1)} 秒`]
      : [`# 参考目标时长\n不限`]),
    ...(beatUnitSec
      ? [
          `# 音乐卡点节拍尺（BGM ${input.bgmBpm} BPM）\n2拍=${(beatUnitSec * 2).toFixed(2)}s | 4拍=${(beatUnitSec * 4).toFixed(2)}s | 8拍=${(beatUnitSec * 8).toFixed(2)}s（纯画面蒙太奇镜头时长优先贴近拍数倍，后续编译器会自动微秒级强拍吸附）`,
        ]
      : []),
    ...(input.playbook ? [formatPlaybookForPrompt(input.playbook)] : []),
    ...(input.extraInstructions ? [`# 补充要求\n${input.extraInstructions}`] : []),
    "",
    `# 叙事结构（步骤 3a 结论）`,
    `主线: ${input.storyStructure.narrativeArc}`,
    ...(input.storyStructure.narrativeSkeleton
      ? [`叙事骨架: ${input.storyStructure.narrativeSkeleton}`]
      : []),
    ...(input.storyStructure.openingTitle
      ? [`建议开场主标题: ${input.storyStructure.openingTitle}`]
      : []),
    ...chapterLines,
    "",
    `# 已选素材完整证据（共 ${expandedBlocks.length} 条）`,
    ...expandedBlocks,
    ...(extraBrollPool.length > 0
      ? ["", "# 额外可用 B-roll 特写备选池（可用于 brollOverlays）", ...extraBrollPool]
      : []),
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

function parseTransitionType(raw: unknown): EditTransitionType {
  const normalized = String(raw || "cut").trim().toLowerCase().replace(/[\s-]+/g, "_");
  if (VALID_TRANSITIONS.has(normalized as EditTransitionType)) {
    return normalized as EditTransitionType;
  }
  if (normalized === "white_flash" || normalized === "flash") return "flash_white";
  if (normalized === "zoom" || normalized === "push") return "zoom_in";
  if (normalized === "whip" || normalized === "blur_pan") return "whip_pan";
  if (normalized === "film" || normalized === "light_leak") return "film_burn";
  if (normalized === "crossfade") return "dissolve";
  return "cut";
}

function parseBrollOverlays(
  raw: unknown,
  sourceByVideoId: Map<string, RoughCutSourceVideo>,
): BrollOverlaySpec[] | undefined {
  if (!Array.isArray(raw) || raw.length === 0) return undefined;
  const out: BrollOverlaySpec[] = [];
  for (const item of raw.slice(0, 3)) {
    if (!item || typeof item !== "object") continue;
    const rec = item as Record<string, unknown>;
    const videoId = String(rec.videoId || rec.video_id || "").trim();
    if (!videoId || !sourceByVideoId.has(videoId)) continue;
    const startSec = Number(rec.startSec ?? rec.start_sec ?? rec.start);
    const endSec = Number(rec.endSec ?? rec.end_sec ?? rec.end);
    const offsetSec = Number(rec.offsetSec ?? rec.offset_sec ?? 1.0);
    if (!Number.isFinite(startSec) || !Number.isFinite(endSec) || endSec - startSec < 0.4) continue;
    const intent = String(rec.intent || "").trim().slice(0, 60) || undefined;
    out.push({
      videoId,
      startSec: Number(Math.max(0, startSec).toFixed(3)),
      endSec: Number(Math.max(startSec + 0.4, endSec).toFixed(3)),
      offsetSec: Number(Math.max(0, Number.isFinite(offsetSec) ? offsetSec : 1.0).toFixed(3)),
      ...(intent ? { intent } : {}),
    });
  }
  return out.length > 0 ? out : undefined;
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
    const transition = parseTransitionType(rec.transition);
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
    const technique = String(rec.technique || "").trim().slice(0, 40) || undefined;
    const captionText = String(rec.captionText || rec.caption_text || "").trim() || undefined;
    const voiceover = String(rec.voiceover || "").trim() || undefined;
    const overlayTitle = String(rec.overlayTitle || rec.overlay_title || "").trim().slice(0, 18) || undefined;
    const overlayCapsule = String(rec.overlayCapsule || rec.overlay_capsule || "").trim().slice(0, 20) || undefined;
    const overlayPunch = String(rec.overlayPunch || rec.overlay_punch || "").trim().slice(0, 16) || undefined;
    const emotion = parseOptionalEmotion(rec.emotion);
    const brollOverlays = parseBrollOverlays(rec.brollOverlays ?? rec.broll_overlays, sourceByVideoId);

    selections.push({
      videoId,
      startSec,
      endSec,
      intent,
      ...(chapterId ? { chapterId } : {}),
      ...(segmentId ? { segmentId } : {}),
      transition,
      ...(transitionDurationSec != null ? { transitionDurationSec } : {}),
      ...(technique ? { technique } : {}),
      speed,
      volume,
      confidence,
      ...(emotion ? { emotion } : {}),
      ...(captionText ? { captionText } : {}),
      ...(voiceover ? { voiceover } : {}),
      ...(overlayTitle ? { overlayTitle } : {}),
      ...(overlayCapsule ? { overlayCapsule } : {}),
      ...(overlayPunch ? { overlayPunch } : {}),
      ...(brollOverlays ? { brollOverlays } : {}),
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
    temperature: options.temperature ?? 0.35,
    maxTokens: options.maxTokens ?? 4096,
    responseFormat: { type: "json_object" },
    ...(client.capabilities.supportsThinkingControl
      ? { enableThinking: options.enableThinking ?? true }
      : {}),
    timeoutMs: options.timeoutMs ?? 240_000,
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
