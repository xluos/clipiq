import type {
  AnalysisEvidenceQualityReport,
  ClipEmotion,
  EditPlanCreativeBrief,
  EmotionTone,
} from "../../src/types";
import type { PersonStoryProfile } from "./story-development";
import type { VlogCandidate } from "./candidate-builder";
import type { PlannerCandidateSelection } from "./edit-plan-compiler";

export const VLOG_PLANNER_CONSTRAINTS = [
  {
    ruleId: "R-VLOG-006",
    priority: "must",
    instruction: "开头 0-5 秒直接使用最有反差、最有趣或信息密度最高的真实镜头，不用自我介绍铺垫。",
  },
  {
    ruleId: "R-VLOG-001",
    priority: "must",
    instruction: "前中后安排清晰情绪锚点，不能让全片情绪强度保持不变。",
  },
  {
    ruleId: "R-VLOG-002",
    priority: "must",
    instruction: "优先保持主角 personId 和第一人称视角一致；人物未知时不得猜身份。",
  },
  {
    ruleId: "R-VLOG-003",
    priority: "should",
    instruction: "节奏采用两短一长或多短一长，短动作/细节镜头与较长环境/全景镜头交替。",
  },
  {
    ruleId: "R-VLOG-004",
    priority: "should",
    instruction: "避免单一事件或场景占据超过约 40% 片长，素材不足时明确暴露而不是重复镜头。",
  },
  {
    ruleId: "R-VLOG-007",
    priority: "must",
    instruction: "最后安排明确情绪收束，优先 ending、远景、金句或安静动作镜头。",
  },
] as const;

export const VLOG_PLANNER_OUTPUT_SCHEMA = {
  type: "object",
  properties: {
    selections: {
      type: "array",
      items: {
        type: "object",
        properties: {
          candidateId: { type: "string" },
          intent: { type: "string" },
          confidence: { type: "number" },
          transition: { type: "string", enum: ["cut", "dissolve", "fade"] },
          technique: { type: "string" },
          emotion: {
            type: "object",
            properties: {
              tone: {
                type: "string",
                enum: ["neutral", "calm", "warm", "upbeat", "tense", "reflective"],
              },
              intensity: { type: "number" },
              confidence: { type: "number" },
              reason: { type: "string" },
            },
            required: ["tone", "intensity", "confidence", "reason"],
          },
        },
        required: ["candidateId", "intent", "confidence", "emotion"],
      },
    },
    voiceover: {
      type: "array",
      items: {
        type: "object",
        properties: {
          afterCandidateId: { type: "string" },
          text: { type: "string" },
        },
        required: ["afterCandidateId", "text"],
      },
    },
    sourceDecisions: {
      type: "array",
      items: {
        type: "object",
        properties: {
          videoId: { type: "string" },
          decision: {
            type: "string",
            enum: ["included", "excluded"],
          },
          reason: { type: "string" },
        },
        required: ["videoId", "decision", "reason"],
      },
    },
  },
  required: ["selections", "voiceover"],
};

export const VLOG_OUTLINE_OUTPUT_SCHEMA = {
  type: "object",
  properties: {
    narrativeArc: { type: "string" },
    chapters: {
      type: "array",
      items: {
        type: "object",
        properties: {
          title: { type: "string" },
          purpose: { type: "string" },
          candidateIds: {
            type: "array",
            items: { type: "string" },
          },
        },
        required: ["title", "purpose", "candidateIds"],
      },
    },
  },
  required: ["narrativeArc", "chapters"],
};

export type VlogStoryChapter = {
  title: string;
  purpose: string;
  candidateIds: string[];
};

export type VlogStoryOutline = {
  narrativeArc: string;
  chapters: VlogStoryChapter[];
};

export type PlannerVoiceover = {
  afterCandidateId: string;
  text: string;
};

export type PlannerSourceDecision = {
  videoId: string;
  decision: "included" | "excluded";
  reason: string;
};

const EMOTION_TONES = new Set<EmotionTone>([
  "neutral",
  "calm",
  "warm",
  "upbeat",
  "tense",
  "reflective",
]);

function alignedSegmentText(
  candidate: VlogCandidate,
): string {
  return candidate.alignedSegments
    .map((segment) => {
      const visiblePeople = segment.visiblePeople
        .map((person) => person.personId || `track:${person.trackId}`)
        .join(",");
      const activeSpeakers = segment.activeSpeakers
        .map((speaker) =>
          speaker.personId
            ? `${speaker.speakerId}->${speaker.personId}`
            : speaker.speakerId)
        .join(",");
      return [
        `[${(segment.startUs / 1_000_000).toFixed(2)}-${(segment.endUs / 1_000_000).toFixed(2)}]`,
        `event=${segment.eventSummary || "(无描述)"}${segment.eventGranularity ? `@${segment.eventGranularity}` : ""}`,
        `subtitle=${segment.subtitleText || "(无字幕)"}`,
        `visible=${visiblePeople || "unknown"}`,
        `speaking=${activeSpeakers || "unknown"}`,
      ].join(" ");
    })
    .join(" / ");
}

function candidateText(candidate: VlogCandidate): string {
  const subtitles = candidate.subtitleSegments
    .map((segment) =>
      `[${(segment.startUs / 1_000_000).toFixed(2)}-${(segment.endUs / 1_000_000).toFixed(2)}] ${segment.text}`)
    .join(" / ");
  const people = candidate.personAppearances
    .slice(0, 12)
    .map((appearance) => {
      const identity = appearance.personId || `track:${appearance.trackId}`;
      return `${identity}@${(appearance.startUs / 1_000_000).toFixed(2)}-${(appearance.endUs / 1_000_000).toFixed(2)}`;
    })
    .join(",");
  const speakers = candidate.speakerTracks
    .slice(0, 12)
    .map((track) => {
      const linkedPerson = track.personId ? `->${track.personId}` : "";
      return `${track.speakerId}${linkedPerson}@${(track.startUs / 1_000_000).toFixed(2)}-${(track.endUs / 1_000_000).toFixed(2)}`;
    })
    .join(",");
  const alignedTimeline = alignedSegmentText(candidate);
  return [
    `candidateId=${candidate.candidateId}`,
    `shotId=${candidate.shotId}`,
    `videoId=${candidate.videoId}`,
    `range=${(candidate.startUs / 1_000_000).toFixed(2)}-${(candidate.endUs / 1_000_000).toFixed(2)}s`,
    `duration=${(candidate.durationUs / 1_000_000).toFixed(2)}s`,
    `boundary=${candidate.boundaryReason}`,
    `quality=${candidate.qualityScore.toFixed(2)}`,
    `roles=${candidate.usageTags.join(",") || "unknown"}`,
    `transcript=${candidate.transcriptGranularity || "none"}`,
    `people=${people || "unknown"}`,
    `speakers=${speakers || "unknown"}`,
    `event=${candidate.description || "(无描述)"}`,
    `subtitles=${subtitles || "(无字幕)"}`,
    `alignedTimeline=${alignedTimeline}`,
  ].join(" | ");
}

function evidenceQualityText(
  evidenceQuality?: AnalysisEvidenceQualityReport,
): string {
  if (!evidenceQuality) return "";
  return [
    `语义能力：${evidenceQuality.semantic.capability}，镜头描述覆盖 ${Math.round(evidenceQuality.semantic.coverageRatio * 100)}%，分段覆盖 ${Math.round(evidenceQuality.semantic.segmentCoverageRatio * 100)}%`,
    `字幕能力：${evidenceQuality.transcript.capability}，${evidenceQuality.transcript.segmentCount} 段`,
    `人物能力：${evidenceQuality.identity.capability}，可信出镜 ${evidenceQuality.identity.trustedAppearanceCount} 条，跨素材人物 ${evidenceQuality.identity.crossVideoPersonCount} 个`,
    `说话人能力：${evidenceQuality.speakers.capability}，${evidenceQuality.speakers.trackCount} 条轨迹`,
    ...evidenceQuality.planning.issues.map((issue) =>
      `${issue.severity.toUpperCase()} ${issue.code}: ${issue.message}`),
  ].map((line) => `- ${line}`).join("\n");
}

export function buildVlogOutlinePrompt(input: {
  goal: string;
  targetDurationUs: number;
  candidates: VlogCandidate[];
  evidenceQuality?: AnalysisEvidenceQualityReport;
}): { systemText: string; userText: string } {
  const candidates = input.candidates.map(candidateText).join("\n");
  const evidenceQuality = evidenceQualityText(input.evidenceQuality);
  return {
    systemText: [
      "你是长篇 Vlog 的故事编辑，先做章节大纲，不直接生成时间码。",
      "只能引用候选集中真实存在的 candidateId；禁止虚构人物、事件、对白和镜头。",
      "章节必须形成可解释的推进关系，例如引子 → 到达/准备 → 主要行动 → 变化/问题 → 结果/回味。",
      "按真实事件和对白关系分章，不要按文件名机械分章，也不要把拍摄顺序本身当成故事逻辑。",
      "同一候选只能出现在一个章节。优先保留能交代因果、人物行动、环境变化和结果的候选。",
      "每章 purpose 写清该章让观众理解什么；narrativeArc 用一句话概括整片推进。",
      "只返回合法 JSON，不要 Markdown，不要解释。",
    ].join("\n"),
    userText: [
      "# 剪辑目标",
      input.goal,
      `目标时长：${(input.targetDurationUs / 1_000_000).toFixed(1)} 秒`,
      ...(evidenceQuality ? ["", "# 分析证据质量", evidenceQuality] : []),
      "",
      "# 真实候选",
      candidates,
      "",
      "# 输出",
      '{"narrativeArc":"整片如何推进","chapters":[{"title":"章节标题","purpose":"该章叙事作用","candidateIds":["真实 candidateId"]}]}',
      "建议 3-8 章；素材确实不足时可以更少。候选按章节内建议播放顺序排列。",
    ].join("\n"),
  };
}

export function parseVlogOutlineOutput(
  parsed: unknown,
  candidates: VlogCandidate[],
): { outline: VlogStoryOutline | null; errors: string[] } {
  const candidateIds = new Set(candidates.map((candidate) => candidate.candidateId));
  const narrativeArc = String((parsed as any)?.narrativeArc || "").trim();
  const rawChapters = Array.isArray((parsed as any)?.chapters)
    ? (parsed as any).chapters.slice(0, 12)
    : [];
  const errors: string[] = [];
  const seen = new Set<string>();
  const chapters: VlogStoryChapter[] = [];
  for (const [index, raw] of rawChapters.entries()) {
    const title = String(raw?.title || "").trim();
    const purpose = String(raw?.purpose || "").trim();
    const ids = Array.isArray(raw?.candidateIds) ? raw.candidateIds : [];
    if (!title || !purpose) {
      errors.push(`chapters[${index}] 缺少 title 或 purpose。`);
      continue;
    }
    const validIds: string[] = [];
    for (const value of ids.slice(0, 80)) {
      const candidateId = String(value || "").trim();
      if (!candidateIds.has(candidateId)) {
        errors.push(`chapters[${index}] 引用了候选集之外的 candidateId: ${candidateId || "(空)"}`);
        continue;
      }
      if (seen.has(candidateId)) {
        errors.push(`chapters[${index}] 重复引用 candidateId: ${candidateId}`);
        continue;
      }
      seen.add(candidateId);
      validIds.push(candidateId);
    }
    if (validIds.length === 0) {
      errors.push(`chapters[${index}] 没有有效候选。`);
      continue;
    }
    chapters.push({ title, purpose, candidateIds: validIds });
  }
  if (!narrativeArc) errors.push("缺少 narrativeArc。");
  if (chapters.length === 0) errors.push("没有有效章节。");
  return {
    outline: narrativeArc && chapters.length > 0
      ? { narrativeArc, chapters }
      : null,
    errors,
  };
}

export function buildVlogPlannerPrompt(input: {
  goal: string;
  targetDurationUs: number;
  candidates: VlogCandidate[];
  sourceVideoIds?: string[];
  sourceAssessmentSummaries?: string[];
  preferredSourceCoverage?: number;
  minimumUsefulContentRecall?: number;
  uniqueUsefulDurationUs?: number;
  reviewFeedback?: string[];
  methodologySummaries?: string[];
  evidenceQuality?: AnalysisEvidenceQualityReport;
  storyOutline?: VlogStoryOutline;
  creativeBrief?: EditPlanCreativeBrief;
  personProfiles?: PersonStoryProfile[];
  variant?: {
    label: string;
    description: string;
    instruction: string;
    avoidCandidateSequences?: string[][];
  };
}): { systemText: string; userText: string } {
  const constraints = VLOG_PLANNER_CONSTRAINTS
    .map((rule) => `- ${rule.ruleId} [${rule.priority}]: ${rule.instruction}`)
    .join("\n");
  const methodology = (input.methodologySummaries || [])
    .map((summary) => `- ${summary}`)
    .join("\n");
  const candidates = input.candidates.map(candidateText).join("\n");
  const evidenceQuality = evidenceQualityText(input.evidenceQuality);
  const longForm = input.targetDurationUs >= 90_000_000;
  const storyOutline = input.storyOutline
    ? [
      `叙事弧：${input.storyOutline.narrativeArc}`,
      ...input.storyOutline.chapters.map((chapter, index) =>
        `${index + 1}. ${chapter.title}｜${chapter.purpose}｜${chapter.candidateIds.join(" -> ")}`),
    ].join("\n")
    : "";

  return {
    systemText: [
      "你是 Vlog 粗剪规划器。",
      "你只能从候选集中选择 candidateId，并为选择写剪辑意图和 0-1 置信度。",
      "严禁生成 startSec/endSec、文件路径、虚构镜头或虚构人物身份。",
      "每个 candidateId 已绑定真实 shotId 和固定素材时间；程序负责解析，你不能修改范围。",
      "personId 只代表达到可信阈值或人工确认的跨素材身份；track: 前缀只在单素材内保持连续，不能当成同一人。",
      "speakerId 与 personId 是不同证据；没有显式关联时不得推断说话人就是出镜人物。",
      "alignedTimeline 是程序按时间边界对齐后的证据；event@segment 可用于具体时间段，event@shot 只代表整 Shot 降级描述，不得伪装为更细粒度语义。",
      "旁白只补充画面和对白没有表达的信息，不复述现有字幕；最多 3 段，每段不超过 80 个字符。",
      "旁白 afterCandidateId 必须引用已选择且不是最后一个的 candidateId，旁白会从它的下一个镜头开始播放。",
      "每个选择必须根据该候选真实事件、字幕和剪辑作用标注 emotion：tone 只能是 neutral/calm/warm/upbeat/tense/reflective，intensity 与 confidence 均为 0-1，reason 不超过 40 个字符。",
      "emotion 表示成片这一镜头需要承载的情绪，不得把素材中没有证据的具体情感或人物心理当成事实。",
      "transition 表示进入该镜头的转场：叙事连续动作和对白用 cut；明确的时间/地点跨越可用 dissolve；章节开始或结尾才可用 fade。禁止为了炫技滥用转场。",
      "technique 写明该镜头承担的剪辑手法，例如动作匹配、反应镜头、建立镜头、细节插入、节奏蒙太奇、呼吸镜头、伏笔或回扣。手法必须由素材支持。",
      "围绕 primaryPersonIds 保持人物目标、行动和反应的连续性；连续环境镜头不能让主角从叙事中无故消失，切换人物时必须先交代关系或场景。",
      ...((input.sourceVideoIds || []).length > 0 ? [
        "必须审阅给出的全部连续源文件，但只选择对当前叙事真正有用的候选；程序会根据 selections 自动生成逐文件去留审计。",
        "源文件按拍摄时间排列，默认保持一天出行的时间推进；只有明确的叙事理由才能打乱顺序。",
        ...((input.preferredSourceCoverage || 0) > 0
          ? [`在不加入 filler/reject 的前提下，期望覆盖约 ${Math.round((input.preferredSourceCoverage || 0) * 100)}% 的源文件。`]
          : ["没有源文件覆盖率配额；不得为了使用更多文件而加入准备话语、收尾废话、重复内容或无信息过场。"]),
      ] : []),
      ...(longForm ? [
        "这是长篇粗剪：必须覆盖叙事大纲的主要章节，保留事件起因、行动过程、变化和结果，不能只是精彩镜头集锦。",
        "优先保留对后文有解释作用的对白和动作上下文；不得为了节奏删除理解事件所必需的镜头。",
        "避免连续使用语义重复的候选。选择片段总时长应接近目标时长，素材不足时宁可短于目标也不要重复。",
      ] : []),
      ...((input.minimumUsefulContentRecall || 0) > 0 ? [
        `程序将按真实源时间区间验证：最终成片至少覆盖独立内容裁判冻结的 ${Math.round(input.minimumUsefulContentRecall * 100)}% 去重有用内容时长。不要用 filler、重复镜头或增加源文件数量凑数。`,
      ] : []),
      ...((input.reviewFeedback || []).length > 0 ? [
        "这是重剪轮次。逐条解决独立成片评价 Agent 的反馈，但不得牺牲真实性或有用内容召回。",
      ] : []),
      ...(input.variant ? [
        `本次只生成「${input.variant.label}」版本，必须遵守该版本方向，同时继续满足全部事实证据和 Vlog 约束。`,
      ] : []),
      "只返回合法 JSON，不要 Markdown，不要解释。",
    ].join("\n"),
    userText: [
      "# 剪辑目标",
      input.goal,
      `目标时长：${(input.targetDurationUs / 1_000_000).toFixed(1)} 秒`,
      ...(input.uniqueUsefulDurationUs != null ? [
        `冻结的去重有用内容时长：${(input.uniqueUsefulDurationUs / 1_000_000).toFixed(1)} 秒`,
      ] : []),
      ...((input.reviewFeedback || []).length > 0 ? [
        "",
        "# 上一轮实际成片反馈",
        ...(input.reviewFeedback || []).map((item) => `- ${item}`),
      ] : []),
      ...(input.variant ? [
        "",
        "# 本版本方向",
        `${input.variant.label}：${input.variant.description}`,
        input.variant.instruction,
        ...((input.variant.avoidCandidateSequences || []).length > 0
          ? [
            "以下 candidateId 顺序已被其他版本使用，本版本必须给出不同的选择或排序：",
            ...(input.variant.avoidCandidateSequences || [])
              .map((sequence) => `- ${sequence.join(" -> ")}`),
          ]
          : []),
      ] : []),
      "",
      "# Vlog 约束",
      constraints,
      ...(methodology ? ["", "# 已选方法论摘要", methodology] : []),
      ...(evidenceQuality ? ["", "# 分析证据质量", evidenceQuality] : []),
      ...(storyOutline ? ["", "# 已验证候选组成的长片叙事大纲", storyOutline] : []),
      ...(input.creativeBrief ? [
        "",
        "# 素材驱动创作简报",
        `标题：${input.creativeBrief.title}`,
        `主题：${input.creativeBrief.theme}`,
        `故事：${input.creativeBrief.logline}`,
        `观众承诺：${input.creativeBrief.audiencePromise}`,
        `开头：${input.creativeBrief.hookStrategy}`,
        `结尾：${input.creativeBrief.endingStrategy}`,
        `风格：${input.creativeBrief.styleKeywords.join("、")}`,
        `主角：${input.creativeBrief.primaryPersonIds.join(",") || "未识别"}`,
      ] : []),
      ...((input.personProfiles || []).length ? [
        "",
        "# 跨素材人物连续性",
        ...(input.personProfiles || []).slice(0, 24).map((person) =>
          `${person.personId} | ${person.label} | ${person.videoCount} 条素材 | 出镜 ${person.totalScreenTimeSec.toFixed(1)}s`),
      ] : []),
      ...((input.sourceVideoIds || []).length > 0 ? [
        "",
        "# 当天连续源文件（拍摄顺序）",
        ...(input.sourceVideoIds || []).map((videoId, index) => `${index + 1}. ${videoId}`),
      ] : []),
      ...((input.sourceAssessmentSummaries || []).length > 0 ? [
        "",
        "# 全素材独立裁判摘要",
        "这些摘要覆盖全部源文件；只从其中判定为 essential/useful 的真实时间窗口选择。",
        ...(input.sourceAssessmentSummaries || []),
      ] : []),
      "",
      "# 真实候选时间窗口",
      candidates,
      "",
      "# 输出",
      '{"selections":[{"candidateId":"真实候选 candidateId","intent":"该时间窗口在叙事中的作用","confidence":0.9,"transition":"cut","technique":"动作匹配","emotion":{"tone":"upbeat","intensity":0.7,"confidence":0.8,"reason":"动作推进，节奏轻快"}}],"voiceover":[{"afterCandidateId":"已选择且非末尾的 candidateId","text":"下一镜头开始播放的必要补充旁白"}]}',
      "按最终播放顺序排列。不得返回候选集之外的 candidateId，不得重复 candidateId。",
    ].join("\n"),
  };
}

export function parseVlogPlannerOutput(
  parsed: unknown,
  candidates: VlogCandidate[],
  sourceVideoIds: string[] = [],
): {
  selections: PlannerCandidateSelection[];
  voiceovers: PlannerVoiceover[];
  sourceDecisions: PlannerSourceDecision[];
  errors: string[];
} {
  const candidateById = new Map(
    candidates.map((candidate) => [candidate.candidateId, candidate]),
  );
  const rawSelections = Array.isArray((parsed as any)?.selections)
    ? (parsed as any).selections
    : [];
  const errors: string[] = [];
  const selections: PlannerCandidateSelection[] = [];
  const voiceovers: PlannerVoiceover[] = [];
  const sourceDecisions: PlannerSourceDecision[] = [];
  const seen = new Set<string>();

  for (const [index, raw] of rawSelections.entries()) {
    const candidateId = String(raw?.candidateId || "").trim();
    const intent = String(raw?.intent || "").trim();
    const confidence = Number(raw?.confidence);
    const emotionTone = String(raw?.emotion?.tone || "").trim() as EmotionTone;
    const emotionIntensity = Number(raw?.emotion?.intensity);
    const emotionConfidence = Number(raw?.emotion?.confidence);
    const emotionReason = String(raw?.emotion?.reason || "").trim();
    const requestedTransition = String(raw?.transition || "cut").trim();
    const transition = (["cut", "dissolve", "fade"] as const).find(
      (value) => value === requestedTransition,
    ) || "cut";
    const technique = String(raw?.technique || "").trim().slice(0, 80);
    const candidate = candidateById.get(candidateId);
    if (!candidate) {
      errors.push(`selections[${index}] 引用了候选集之外的 candidateId: ${candidateId || "(空)"}`);
      continue;
    }
    if (seen.has(candidateId)) {
      errors.push(`selections[${index}] 重复引用 candidateId: ${candidateId}`);
      continue;
    }
    if (!intent) {
      errors.push(`selections[${index}] 缺少剪辑意图: ${candidateId}`);
      continue;
    }
    if (!(Number.isFinite(confidence) && confidence >= 0 && confidence <= 1)) {
      errors.push(`selections[${index}] confidence 不在 0-1: ${candidateId}`);
      continue;
    }
    if (
      !EMOTION_TONES.has(emotionTone)
      || !(Number.isFinite(emotionIntensity)
        && emotionIntensity >= 0
        && emotionIntensity <= 1)
      || !(Number.isFinite(emotionConfidence)
        && emotionConfidence >= 0
        && emotionConfidence <= 1)
      || !emotionReason
      || emotionReason.length > 40
    ) {
      errors.push(`selections[${index}] emotion 无效: ${candidateId}`);
      continue;
    }
    const emotion: ClipEmotion = {
      tone: emotionTone,
      intensity: emotionIntensity,
      confidence: emotionConfidence,
      reason: emotionReason,
      source: "planner",
    };
    seen.add(candidateId);
    selections.push({
      candidateId,
      shotId: candidate.shotId,
      intent,
      confidence,
      emotion,
      transition,
      ...(technique ? { technique } : {}),
    });
  }
  if (selections.length === 0) errors.push("Planner 没有返回任何有效候选窗口。");
  const selectedIds = selections.map((selection) => selection.candidateId);
  const selectedIndex = new Map(
    selectedIds.map((candidateId, index) => [candidateId, index]),
  );
  const seenVoiceoverAnchors = new Set<string>();
  const rawVoiceovers = Array.isArray((parsed as any)?.voiceover)
    ? (parsed as any).voiceover
    : [];
  if (rawVoiceovers.length > 3) {
    errors.push("voiceover 最多允许 3 段。");
  }
  for (const [index, raw] of rawVoiceovers.slice(0, 3).entries()) {
    const afterCandidateId = String(raw?.afterCandidateId || "").trim();
    const text = String(raw?.text || "").trim();
    const anchorIndex = selectedIndex.get(afterCandidateId);
    if (anchorIndex == null) {
      errors.push(`voiceover[${index}] 引用了未选择的 candidateId: ${afterCandidateId || "(空)"}`);
      continue;
    }
    if (anchorIndex >= selectedIds.length - 1) {
      errors.push(`voiceover[${index}] 不能锚定最后一个候选窗口: ${afterCandidateId}`);
      continue;
    }
    if (seenVoiceoverAnchors.has(afterCandidateId)) {
      errors.push(`voiceover[${index}] 重复锚定候选窗口: ${afterCandidateId}`);
      continue;
    }
    if (!text) {
      errors.push(`voiceover[${index}] 文本为空: ${afterCandidateId}`);
      continue;
    }
    if (text.length > 80) {
      errors.push(`voiceover[${index}] 超过 80 个字符: ${afterCandidateId}`);
      continue;
    }
    seenVoiceoverAnchors.add(afterCandidateId);
    voiceovers.push({ afterCandidateId, text });
  }
  if (sourceVideoIds.length > 0) {
    const requiredVideoIds = new Set(sourceVideoIds);
    const selectedVideoIds = new Set(
      selections.flatMap((selection) => {
        const videoId = candidateById.get(selection.candidateId)?.videoId;
        return videoId ? [videoId] : [];
      }),
    );
    const seenVideoIds = new Set<string>();
    const rawDecisions = Array.isArray((parsed as any)?.sourceDecisions)
      ? (parsed as any).sourceDecisions
      : [];
    for (const [index, raw] of rawDecisions.entries()) {
      const videoId = String(raw?.videoId || "").trim();
      const decision = String(raw?.decision || "") as PlannerSourceDecision["decision"];
      const reason = String(raw?.reason || "").trim();
      if (!requiredVideoIds.has(videoId) || seenVideoIds.has(videoId)) {
        errors.push(`sourceDecisions[${index}] videoId 无效或重复: ${videoId || "(空)"}`);
        continue;
      }
      if (!["included", "excluded"].includes(decision) || !reason) {
        errors.push(`sourceDecisions[${index}] decision/reason 无效: ${videoId}`);
        continue;
      }
      const actuallyIncluded = selectedVideoIds.has(videoId);
      if ((decision === "included") !== actuallyIncluded) {
        errors.push(
          `sourceDecisions[${index}] 与 selections 不一致: ${videoId} `
          + `实际${actuallyIncluded ? "已入选" : "未入选"}`,
        );
        continue;
      }
      seenVideoIds.add(videoId);
      sourceDecisions.push({ videoId, decision, reason: reason.slice(0, 240) });
    }
  }
  return { selections, voiceovers, sourceDecisions, errors };
}
