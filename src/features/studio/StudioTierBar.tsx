import { useEffect, useState } from "react";
import { useConfigStore } from "../../stores/config";
import type { CreditEstimateResponse, ExecutionTier } from "../../types";
import {
  estimateCreditsLocalFallback,
  formatCreditEstimateBadge,
  TIER_LABELS,
} from "../settings/tier-helpers";

const TIER_OPTIONS: ExecutionTier[] = ["local", "standard", "pro"];

export function useLiveCreditEstimate(input: {
  tier: ExecutionTier;
  totalDurationSec: number;
  cachedDurationSec?: number;
  operation?: "roughcut" | "replan" | "analyze";
}): CreditEstimateResponse {
  const { tier, totalDurationSec, cachedDurationSec = 0, operation = "roughcut" } = input;
  const fallback = estimateCreditsLocalFallback({
    tier,
    totalDurationSec,
    cachedDurationSec,
    operation,
  });
  const [estimate, setEstimate] = useState<CreditEstimateResponse>(fallback);

  useEffect(() => {
    const nextFallback = estimateCreditsLocalFallback({
      tier,
      totalDurationSec,
      cachedDurationSec,
      operation,
    });
    setEstimate(nextFallback);

    const api = window.videoAnalyzer;
    if (!api?.estimateCredits) return;
    let cancelled = false;
    api
      .estimateCredits({
        tier,
        totalDurationSec,
        cachedDurationSec,
        operation,
      })
      .then((res) => {
        if (!cancelled && res && typeof res.estimatedCredits === "number") {
          setEstimate(res);
        }
      })
      .catch(() => {
        // Keep deterministic local fallback when gateway is offline
      });
    return () => {
      cancelled = true;
    };
  }, [tier, totalDurationSec, cachedDurationSec, operation]);

  return estimate;
}

type StudioTierBarProps = {
  tier: ExecutionTier;
  onTierChange: (tier: ExecutionTier) => void;
  totalDurationSec: number;
  cachedDurationSec?: number;
  operation?: "roughcut" | "replan" | "analyze";
  disabled?: boolean;
  compact?: boolean;
  centered?: boolean;
};

export function StudioTierBar({
  tier,
  onTierChange,
  totalDurationSec,
  cachedDurationSec = 0,
  operation = "roughcut",
  disabled = false,
  compact = false,
  centered = false,
}: StudioTierBarProps) {
  const billingMode = useConfigStore((state) => state.billingMode);
  const estimate = useLiveCreditEstimate({
    tier,
    totalDurationSec,
    cachedDurationSec,
    operation,
  });
  const badge = formatCreditEstimateBadge(estimate, tier, billingMode);
  const insufficient =
    tier !== "local" && billingMode === "managed" && estimate.affordable === false;

  const badgeTone =
    tier === "local"
      ? "bg-[#e6f4ec] text-[#0c6e3d] dark:bg-emerald-500/15 dark:text-emerald-300"
      : billingMode === "byok"
        ? "bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300"
        : insufficient
          ? "bg-[#fdf3e7] text-[#b45309] dark:bg-amber-500/15 dark:text-amber-300"
          : "bg-[#eef0ff] text-[#3730a3] dark:bg-indigo-500/15 dark:text-indigo-300";

  return (
    <div className={`flex flex-wrap items-center ${centered ? "justify-center" : ""} ${compact ? "gap-2" : "gap-2.5"}`}>
      <div
        role="radiogroup"
        aria-label="执行档位"
        className="inline-flex rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 p-0.5 shrink-0"
      >
        {TIER_OPTIONS.map((option) => {
          const active = tier === option;
          return (
            <button
              key={option}
              type="button"
              role="radio"
              aria-checked={active}
              disabled={disabled}
              onClick={() => onTierChange(option)}
              className={`rounded-md transition-colors whitespace-nowrap disabled:opacity-60 ${
                compact ? "px-2 py-1 text-[11.5px]" : "px-2.5 py-1 text-[12px]"
              } ${
                active
                  ? "bg-[#4f46e5] text-white font-medium"
                  : "text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-slate-100"
              }`}
            >
              {TIER_LABELS[option]}
            </button>
          );
        })}
      </div>

      {!(tier !== "local" && billingMode === "managed" && totalDurationSec <= 0 && operation !== "replan") ? (
        <span
          data-testid="studio-credit-estimate"
          title={
            insufficient && estimate.currentBalance != null
              ? `余额不足（当前 ${estimate.currentBalance} 积分）`
              : undefined
          }
          className={`inline-flex items-center gap-1 rounded px-2 font-mono text-[11px] whitespace-nowrap ${
            compact ? "h-6" : "h-7"
          } ${badgeTone}`}
        >
          <span>{badge.primary}</span>
          {badge.detail && <span className="opacity-80">· {badge.detail}</span>}
          {insufficient && <span className="opacity-90">· 余额不足</span>}
        </span>
      ) : (
        <span
          data-testid="studio-credit-estimate"
          className={`inline-flex items-center rounded px-2 font-mono text-[11px] whitespace-nowrap bg-slate-100 text-slate-500 dark:bg-slate-800 dark:text-slate-400 ${
            compact ? "h-6" : "h-7"
          }`}
        >
          {tier === "pro" ? "3 积分/分钟" : "1 积分/分钟"}
        </span>
      )}
    </div>
  );
}
