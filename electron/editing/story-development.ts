import type {
  EditPlanCreativeBrief,
  Person,
  PersonAppearance,
  PersonContinuityAudit,
  VideoClip,
} from "../../src/types";
import type { VlogCandidate } from "./candidate-builder";

export const CREATIVE_BRIEF_SCHEMA = {
  type: "object",
  properties: {
    title: { type: "string" },
    theme: { type: "string" },
    logline: { type: "string" },
    audiencePromise: { type: "string" },
    hookStrategy: { type: "string" },
    endingStrategy: { type: "string" },
    styleKeywords: { type: "array", items: { type: "string" } },
    primaryPersonIds: { type: "array", items: { type: "string" } },
    editingGoal: { type: "string" },
  },
  required: [
    "title",
    "theme",
    "logline",
    "audiencePromise",
    "hookStrategy",
    "endingStrategy",
    "styleKeywords",
    "primaryPersonIds",
    "editingGoal",
  ],
} as const;

export type PersonStoryProfile = {
  personId: string;
  label: string;
  videoCount: number;
  appearanceCount: number;
  totalScreenTimeSec: number;
  speakingTimeSec: number;
};

export function buildPersonStoryProfiles(
  people: Person[],
  appearances: PersonAppearance[],
): PersonStoryProfile[] {
  return people
    .filter((person) => person.status !== "merged")
    .map((person) => {
      const owned = appearances.filter((appearance) => appearance.personId === person.id);
      return {
        personId: person.id,
        label: person.displayName || `人物 ${person.id.slice(-6)}`,
        videoCount: new Set(owned.map((appearance) => appearance.videoId)).size,
        appearanceCount: owned.length,
        totalScreenTimeSec: owned.reduce(
          (sum, appearance) => sum + Math.max(0, appearance.endSec - appearance.startSec),
          0,
        ),
        speakingTimeSec: Number(person.speakingTimeSec) || 0,
      };
    })
    .filter((profile) => profile.appearanceCount > 0)
    .sort((left, right) =>
      right.videoCount - left.videoCount
      || right.totalScreenTimeSec - left.totalScreenTimeSec
      || left.personId.localeCompare(right.personId));
}

function candidateLine(candidate: VlogCandidate): string {
  const dialogue = candidate.subtitleSegments.map((segment) => segment.text).join(" ");
  return [
    `candidateId=${candidate.candidateId}`,
    `videoId=${candidate.videoId}`,
    `duration=${(candidate.durationUs / 1_000_000).toFixed(1)}s`,
    `people=${candidate.personIds.join(",") || "unknown"}`,
    `event=${candidate.description || "(无描述)"}`,
    `dialogue=${dialogue || "(无对白)"}`,
  ].join(" | ");
}

export function buildCreativeBriefPrompt(input: {
  candidates: VlogCandidate[];
  people: PersonStoryProfile[];
  userDirection?: string;
}): { systemText: string; userText: string } {
  return {
    systemText: [
      "你是纪录片与 Vlog 的故事开发编辑。素材有效部分已经独立筛选完成；现在先定主题和创作简报，不直接排时间线。",
      "主题必须由真实事件、对白和人物证据支持，不能反过来要求素材配合预设主题。",
      "优先寻找人物目标、行动、阻碍、变化和结果；如果没有完整事件，就选择最诚实且可成立的观察性主题。",
      "primaryPersonIds 只能引用人物资料库给出的 personId。人物未知时留空，禁止猜测身份。",
      "editingGoal 要明确成片讲什么、如何推进、用什么方式吸引观众，但不能规定固定片长。",
      "只返回合法 JSON。",
    ].join("\n"),
    userText: [
      input.userDirection ? `# 用户方向\n${input.userDirection}` : "# 用户方向\n由素材自动发现主题",
      "",
      "# 跨素材人物资料",
      ...(input.people.length
        ? input.people.slice(0, 24).map((person) =>
          `${person.personId} | ${person.label} | ${person.videoCount} 条素材 | 出镜 ${person.totalScreenTimeSec.toFixed(1)}s | 说话 ${person.speakingTimeSec.toFixed(1)}s`)
        : ["没有达到可信阈值的跨素材人物身份"]),
      "",
      "# 已筛选有效内容",
      ...input.candidates.slice(0, 160).map(candidateLine),
      "",
      "# 输出",
      '{"title":"工作标题","theme":"核心主题","logline":"一句话故事","audiencePromise":"观众看完获得什么","hookStrategy":"开头如何立刻建立问题或反差","endingStrategy":"如何回应开头并收束","styleKeywords":["风格词"],"primaryPersonIds":["真实 personId"],"editingGoal":"无固定时长的具体剪辑目标"}',
    ].join("\n"),
  };
}

export function parseCreativeBrief(
  value: unknown,
  allowedPersonIds: string[],
): { brief: EditPlanCreativeBrief | null; errors: string[] } {
  const raw = value as Record<string, unknown> | null;
  const errors: string[] = [];
  const read = (key: string, maximum = 500) =>
    String(raw?.[key] || "").trim().slice(0, maximum);
  const title = read("title", 80);
  const theme = read("theme", 160);
  const logline = read("logline", 240);
  const audiencePromise = read("audiencePromise", 240);
  const hookStrategy = read("hookStrategy", 240);
  const endingStrategy = read("endingStrategy", 240);
  const editingGoal = read("editingGoal", 600);
  for (const [key, field] of Object.entries({
    title,
    theme,
    logline,
    audiencePromise,
    hookStrategy,
    endingStrategy,
    editingGoal,
  })) {
    if (!field) errors.push(`${key} 不能为空`);
  }
  const allowed = new Set(allowedPersonIds);
  const primaryPersonIds = [...new Set(
    (Array.isArray(raw?.primaryPersonIds) ? raw.primaryPersonIds : [])
      .map(String)
      .filter((personId) => allowed.has(personId)),
  )].slice(0, 4);
  const styleKeywords = [...new Set(
    (Array.isArray(raw?.styleKeywords) ? raw.styleKeywords : [])
      .map(String)
      .map((item) => item.trim())
      .filter(Boolean),
  )].slice(0, 8);
  if (styleKeywords.length === 0) errors.push("styleKeywords 不能为空");
  return {
    brief: errors.length ? null : {
      title,
      theme,
      logline,
      audiencePromise,
      hookStrategy,
      endingStrategy,
      styleKeywords,
      primaryPersonIds,
      editingGoal,
    },
    errors,
  };
}

export function auditPersonContinuity(
  clips: VideoClip[],
  primaryPersonIds: string[],
): PersonContinuityAudit {
  const primary = new Set(primaryPersonIds);
  const represented = new Set<string>();
  let unknownIdentityClipCount = 0;
  let protagonistClipCount = 0;
  let longestProtagonistGap = 0;
  let currentGap = 0;
  for (const clip of clips) {
    const ids = clip.evidence?.personIds || [];
    ids.forEach((personId) => represented.add(personId));
    if (ids.length === 0) unknownIdentityClipCount += 1;
    if (ids.some((personId) => primary.has(personId))) {
      protagonistClipCount += 1;
      currentGap = 0;
    } else if (primary.size > 0) {
      currentGap += 1;
      longestProtagonistGap = Math.max(longestProtagonistGap, currentGap);
    }
  }
  const knownRatio = clips.length ? 1 - unknownIdentityClipCount / clips.length : 0;
  const protagonistRatio = primary.size > 0 && clips.length
    ? protagonistClipCount / clips.length
    : 1;
  const gapPenalty = clips.length ? longestProtagonistGap / clips.length : 0;
  const continuityScore = Math.max(
    0,
    Math.min(1, knownRatio * 0.35 + protagonistRatio * 0.5 + (1 - gapPenalty) * 0.15),
  );
  return {
    primaryPersonIds: [...primary],
    representedPersonIds: [...represented].sort(),
    unknownIdentityClipCount,
    protagonistClipCount,
    longestProtagonistGap,
    continuityScore,
  };
}
