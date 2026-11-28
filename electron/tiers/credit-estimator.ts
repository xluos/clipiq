import type { CloudExecutionTier } from "../providers/types";

export type ExecutionTier = CloudExecutionTier;
export type BillingMode = "managed" | "byok";
export type CreditOperation = "roughcut" | "replan" | "analyze";

export type TierDefinition = {
  id: ExecutionTier;
  name: string;
  tagline: string;
  description: string;
  creditsPerMinute: number;
  minCredits: number;
  replanCredits: number;
  recommended: boolean;
  requiresCloud: boolean;
  speedLabel: string;
  highlights: string[];
};

export const TIER_CATALOG: readonly TierDefinition[] = [
  {
    id: "local",
    name: "本地免费",
    tagline: "纯本地离线 · 硬件自动匹配单模型",
    description: "全程使用本机单一多模态模型与本地 Whisper，零模型切换冷启动，数据不出设备。",
    creditsPerMinute: 0,
    minCredits: 0,
    replanCredits: 0,
    recommended: false,
    requiresCloud: false,
    speedLabel: "取决于本机硬件",
    highlights: [
      "0 积分消耗",
      "硬件自动匹配最佳单模型",
      "离线可用 · 本地 Whisper 转写",
    ],
  },
  {
    id: "standard",
    name: "智能标准",
    tagline: "云边协同 · 1–2 分钟出片",
    description: "本地 FFmpeg 抽帧与语音预处理 + 云端高并发 Flash 视觉理解与主力规划模型。",
    creditsPerMinute: 1,
    minCredits: 1,
    replanCredits: 2,
    recommended: true,
    requiresCloud: true,
    speedLabel: "1–2 分钟出片",
    highlights: [
      "1 积分 / 分钟新素材",
      "重剪仅 2 积分 / 次",
      "素材理解结果自动复用省积分",
    ],
  },
  {
    id: "pro",
    name: "专业精剪",
    tagline: "旗舰云端 · 复杂叙事精修",
    description: "旗舰级云端视觉理解 + 深度推理叙事规划，适合复杂结构与高完成度精剪。",
    creditsPerMinute: 3,
    minCredits: 1,
    replanCredits: 5,
    recommended: false,
    requiresCloud: true,
    speedLabel: "旗舰精度",
    highlights: [
      "3 积分 / 分钟新素材",
      "重剪 5 积分 / 次",
      "旗舰视觉理解 + 深度叙事推理",
    ],
  },
] as const;

export const TIER_BY_ID: Record<ExecutionTier, TierDefinition> = {
  local: TIER_CATALOG[0],
  standard: TIER_CATALOG[1],
  pro: TIER_CATALOG[2],
};

export function normalizeExecutionTier(
  value: unknown,
  fallback: ExecutionTier = "standard",
): ExecutionTier {
  if (value === "local" || value === "standard" || value === "pro") {
    return value;
  }
  return fallback;
}

export function normalizeBillingMode(
  value: unknown,
  fallback: BillingMode = "managed",
): BillingMode {
  if (value === "managed" || value === "byok") {
    return value;
  }
  return fallback;
}

export type CreditEstimateLocalInput = {
  tier: ExecutionTier;
  totalDurationSec: number;
  cachedDurationSec?: number;
  operation?: CreditOperation;
  variantCount?: number;
};

export type CreditEstimateResult = {
  estimatedCredits: number;
  uncachedMinutes: number;
  cachedMinutesSaved: number;
  unitRate: number;
  tier: ExecutionTier;
  operation: CreditOperation;
  source: "gateway" | "local_estimate";
  affordable?: boolean;
  currentBalance?: number;
};

/**
 * Deterministic client-side credit estimation aligned with ClipIQ Cloud Gateway pricing:
 * - local: 0 credits
 * - standard: 1 credit / uncached source minute (min 1; replan = 2 credits)
 * - pro: 3 credits / uncached source minute (min 1; replan = 5 credits)
 * - cachedMinutesSaved = max(0, ceil(totalDurationSec/60) - ceil(uncachedDurationSec/60))
 * - Multi-variant roughcut adds one replan fixed fee per extra variant beyond the first.
 */
export function estimateCreditsLocal(
  input: CreditEstimateLocalInput,
): CreditEstimateResult {
  const tier = normalizeExecutionTier(input.tier);
  const spec = TIER_BY_ID[tier];
  const operation: CreditOperation = input.operation ?? "roughcut";
  const totalSec = Math.max(0, Number(input.totalDurationSec) || 0);
  const rawCachedSec = Math.max(0, Number(input.cachedDurationSec) || 0);
  const cachedSec = Math.min(totalSec, rawCachedSec);
  const uncachedSec = Math.max(0, totalSec - cachedSec);
  const variantCount = Math.max(
    1,
    Math.min(3, Math.round(Number(input.variantCount) || 1)),
  );

  const totalMinutes = totalSec > 0 ? Math.ceil(totalSec / 60) : 0;
  const uncachedMinutes = uncachedSec > 0 ? Math.ceil(uncachedSec / 60) : 0;
  const cachedMinutesSaved =
    operation === "replan"
      ? totalMinutes
      : Math.max(0, totalMinutes - uncachedMinutes);

  if (tier === "local") {
    return {
      estimatedCredits: 0,
      uncachedMinutes: operation === "replan" ? 0 : uncachedMinutes,
      cachedMinutesSaved,
      unitRate: 0,
      tier,
      operation,
      source: "local_estimate",
    };
  }

  if (operation === "replan") {
    return {
      estimatedCredits: spec.replanCredits * variantCount,
      uncachedMinutes: 0,
      cachedMinutesSaved: totalMinutes,
      unitRate: spec.replanCredits,
      tier,
      operation,
      source: "local_estimate",
    };
  }

  const extraVariantCredits =
    operation === "roughcut" && variantCount > 1
      ? (variantCount - 1) * spec.replanCredits
      : 0;

  let baseCredits = 0;
  if (totalSec === 0) {
    baseCredits = 0;
  } else {
    const rawCredits = Math.ceil(uncachedMinutes * spec.creditsPerMinute);
    baseCredits = Math.max(spec.minCredits, rawCredits);
  }

  return {
    estimatedCredits: baseCredits + extraVariantCredits,
    uncachedMinutes,
    cachedMinutesSaved,
    unitRate: spec.creditsPerMinute,
    tier,
    operation,
    source: "local_estimate",
  };
}
