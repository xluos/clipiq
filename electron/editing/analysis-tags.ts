import type { AnalysisReport, Shot, Video } from "../../src/types";

const GENRE_TAGS: Record<string, string> = {
  vlog: "Vlog",
  review: "测评",
  travel: "旅行",
  tutorial: "教程",
  knowledge: "知识",
  documentary: "纪实",
  "short-drama": "短剧",
};

const USAGE_TAGS: Record<string, string> = {
  hook: "开场",
  establishing: "环境",
  detail: "细节",
  reaction: "反应",
  transition: "转场",
  emotion_anchor: "情绪",
  ending: "收束",
  action: "动作",
  highlight: "精彩",
};

export function buildAutomaticVideoTags(input: {
  existingTags?: string[];
  detectedGenre?: string;
  orientation?: Video["orientation"];
  shots: Shot[];
  report?: Partial<AnalysisReport>;
}): string[] {
  const tags = new Set(
    (input.existingTags || [])
      .map((tag) => String(tag).trim())
      .filter(Boolean),
  );
  const genre = GENRE_TAGS[String(input.detectedGenre || "").trim()];
  if (genre) tags.add(genre);
  if (input.orientation === "portrait") tags.add("竖屏");
  if (input.orientation === "landscape") tags.add("横屏");
  if ((input.report?.personAnalysis?.appearanceCount || 0) > 0) {
    tags.add("有人物");
  }
  if (input.shots.some((shot) => Boolean(shot.subtitleText?.trim()))) {
    tags.add("有对白");
  }

  const usageCounts = new Map<string, number>();
  for (const shot of input.shots) {
    for (const usageTag of shot.usageTags || []) {
      const mapped = USAGE_TAGS[usageTag];
      if (mapped) usageCounts.set(mapped, (usageCounts.get(mapped) || 0) + 1);
    }
  }
  const rankedUsageTags = [...usageCounts.entries()]
    .sort((left, right) => right[1] - left[1] || left[0].localeCompare(right[0]))
    .slice(0, 3)
    .map(([tag]) => tag);
  for (const tag of rankedUsageTags) tags.add(tag);

  return [...tags].slice(0, 12);
}
