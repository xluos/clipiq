import type { UnderstandingCapability, UnderstandingLevel } from "../../src/types";

export type UnderstandingPerformanceBudget = {
  level: UnderstandingLevel;
  durationSec: number;
  targetRtf: number;
  hardRtf: number;
  targetDurationMs: number;
  hardDeadlineMs: number;
  capabilityDeadlineMs: Partial<Record<UnderstandingCapability, number>>;
  maximumVisualFrames: number;
};

const TARGET_RTF: Record<UnderstandingLevel, number> = {
  index: 0.15,
  semantic: 0.5,
  editing: 0.35,
};

const HARD_RTF: Record<UnderstandingLevel, number> = {
  index: 0.35,
  semantic: 1,
  editing: 0.75,
};

export function createUnderstandingPerformanceBudget(
  durationSec: number,
  level: UnderstandingLevel,
): UnderstandingPerformanceBudget {
  const duration = Math.max(1, Number(durationSec) || 1);
  const targetRtf = TARGET_RTF[level];
  const hardRtf = HARD_RTF[level];
  const hardDeadlineMs = Math.max(15_000, Math.round(duration * hardRtf * 1000));
  const indexMs = Math.max(8_000, Math.round(duration * 0.2 * 1000));
  const semanticRemainder = Math.max(7_000, hardDeadlineMs - indexMs);
  return {
    level,
    durationSec: duration,
    targetRtf,
    hardRtf,
    targetDurationMs: Math.max(8_000, Math.round(duration * targetRtf * 1000)),
    hardDeadlineMs,
    capabilityDeadlineMs: {
      media: Math.min(10_000, indexMs),
      shots: indexMs,
      transcript: level === "index" ? 0 : Math.round(semanticRemainder * 0.45),
      shot_descriptions: level === "index" ? 0 : Math.round(semanticRemainder * 0.45),
      persons: level === "index" ? 0 : Math.round(semanticRemainder * 0.1),
    },
    // 默认每个物理 Shot 只取 1 张；上限随时长缓慢增长，避免长视频按帧率线性爆炸。
    maximumVisualFrames: Math.max(12, Math.min(180, Math.ceil(duration / 2))),
  };
}

export function remainingBudgetMs(budget: UnderstandingPerformanceBudget, startedAt: number): number {
  return Math.max(0, budget.hardDeadlineMs - (Date.now() - startedAt));
}
