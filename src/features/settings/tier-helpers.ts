import type {
  BillingMode,
  CreditEstimateResponse,
  EstimateCreditsPayload,
  ExecutionTier,
  HardwareLocalMatch,
  TierDefinition,
} from "../../types";

export const TIER_LABELS: Record<ExecutionTier, string> = {
  local: "本地免费",
  standard: "智能标准",
  pro: "专业精剪",
};

export const DEFAULT_TIER_CATALOG: TierDefinition[] = [
  {
    id: "local",
    name: "本地免费",
    tagline: "纯本地离线 · 硬件自动匹配单模型",
    description: "本机单模型视觉理解与规划 + 本地 Whisper，零积分消耗。",
    creditsPerMinute: 0,
    minCredits: 0,
    replanCredits: 0,
    recommended: false,
    requiresCloud: false,
    speedLabel: "离线运行",
    highlights: ["0 积分", "单模型无切换", "本地 Whisper"],
  },
  {
    id: "standard",
    name: "智能标准",
    tagline: "云边协同 · 1–2 分钟出片",
    description: "本地抽帧与转写，云端高速多模态理解与规划。",
    creditsPerMinute: 1,
    minCredits: 1,
    replanCredits: 2,
    recommended: true,
    requiresCloud: true,
    speedLabel: "1–2 分钟",
    highlights: ["1 积分/分钟", "云边协同", "重剪 2 积分/次"],
  },
  {
    id: "pro",
    name: "专业精剪",
    tagline: "旗舰云端 · 复杂叙事精修",
    description: "旗舰视觉理解与长上下文推理规划，适合多素材复杂叙事。",
    creditsPerMinute: 3,
    minCredits: 1,
    replanCredits: 5,
    recommended: false,
    requiresCloud: true,
    speedLabel: "旗舰精修",
    highlights: ["3 积分/分钟", "旗舰视觉", "重剪 5 积分/次"],
  },
];

export const DEFAULT_HARDWARE_MATCH: HardwareLocalMatch = {
  llmModelKey: "qwen3_5_4b_q4km",
  llmModelName: "Qwen3.5-4B",
  llmParams: "4B",
  llmQuantLabel: "Q4_K_M",
  llmSizeBytes: 3_100_000_000,
  llmContextSize: 8192,
  whisperModelKey: "whisper-small",
  whisperShortName: "small",
  whisperModelLabel: "Whisper Small",
  localFeasibility: "good",
  recommendCloudAsr: false,
  hardwareSummary: "等待本机硬件检测",
  hardwareBadge: "本机硬件",
  machine: {
    platform: "win32",
    arch: "x64",
    totalMemoryGB: 16,
    availableMemoryGB: 12,
    isAppleSilicon: false,
    backend: "cpu",
    cpuModel: "本机处理器",
  },
  readiness: {
    llmDownloaded: false,
    whisperDownloaded: false,
    llamaBinaryReady: false,
    whisperBinaryReady: false,
    allReady: false,
    daemonAvailable: false,
  },
};

export function isLocalDevGateway(url?: string | null): boolean {
  if (!url) return false;
  try {
    const parsed = new URL(url);
    return parsed.hostname === "127.0.0.1" || parsed.hostname === "localhost";
  } catch {
    return /^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?/i.test(url.trim());
  }
}

export function formatTierRate(item: Pick<TierDefinition, "id" | "creditsPerMinute">): string {
  if (item.id === "local" || item.creditsPerMinute <= 0) return "0 积分";
  return `${item.creditsPerMinute} 积分/分钟`;
}

export function formatTierReplanRate(item: Pick<TierDefinition, "id" | "replanCredits">): string {
  if (item.id === "local" || item.replanCredits <= 0) return "重剪 0 积分";
  return `重剪 ${item.replanCredits} 积分/次`;
}

export function estimateCreditsLocalFallback(
  req: EstimateCreditsPayload,
): CreditEstimateResponse {
  const tier: ExecutionTier = req.tier ?? "standard";
  const operation = req.operation ?? "roughcut";
  const totalSec = Math.max(0, Number(req.totalDurationSec) || 0);
  const cachedSec = Math.min(totalSec, Math.max(0, Number(req.cachedDurationSec) || 0));
  const uncachedSec = Math.max(0, totalSec - cachedSec);
  const uncachedMinutes = uncachedSec > 0 ? Math.max(1, Math.ceil(uncachedSec / 60)) : 0;
  const cachedMinutesSaved = cachedSec > 0 ? Math.floor(cachedSec / 60) : 0;

  if (tier === "local") {
    return {
      estimatedCredits: 0,
      uncachedMinutes,
      cachedMinutesSaved,
      unitRate: 0,
      tier,
      operation,
      source: "local_estimate",
    };
  }

  const unitRate = tier === "pro" ? 3 : 1;
  const replanRate = tier === "pro" ? 5 : 2;
  const estimatedCredits =
    operation === "replan"
      ? replanRate
      : Math.max(1, uncachedMinutes * unitRate);

  return {
    estimatedCredits,
    uncachedMinutes,
    cachedMinutesSaved,
    unitRate,
    tier,
    operation,
    source: "local_estimate",
  };
}

export function formatCreditEstimateBadge(
  estimate: CreditEstimateResponse | null,
  tier: ExecutionTier,
  billingMode: BillingMode,
): { primary: string; detail?: string } {
  if (tier === "local") {
    return { primary: "本地免费 · 0 积分" };
  }
  if (billingMode === "byok") {
    return { primary: "自带密钥 · 0 平台积分" };
  }
  if (!estimate) {
    return {
      primary: tier === "pro" ? "3 积分/分钟" : "1 积分/分钟",
    };
  }
  const detail =
    estimate.cachedMinutesSaved > 0
      ? `缓存省 ${estimate.cachedMinutesSaved} 分钟`
      : undefined;
  return {
    primary: `预计消耗 ${estimate.estimatedCredits} 积分`,
    detail,
  };
}

export function formatHardwareLine(match: HardwareLocalMatch | null | undefined): string {
  if (!match) return DEFAULT_HARDWARE_MATCH.hardwareSummary;
  if (match.hardwareBadge && match.machine) {
    const rawCpu = (match.machine.cpuModel || "").trim();
    const validCpu = rawCpu && !/^unknown(\s+cpu)?$/i.test(rawCpu) ? rawCpu : "";
    return validCpu ? `${validCpu} · ${match.hardwareBadge}` : match.hardwareBadge;
  }
  return match.hardwareSummary;
}
