import { type ReactNode, useState } from "react";
import {
  Check,
  ChevronDown,
  ChevronRight,
  Cpu,
  KeyRound,
  Loader2,
  Plus,
  RefreshCw,
  Sparkles,
  Wrench,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { useConfigStore } from "../../stores/config";
import type { ExecutionTier } from "../../types";
import {
  formatHardwareLine,
  formatTierRate,
  formatTierReplanRate,
  isLocalDevGateway,
} from "./tier-helpers";
import { useTierRuntime } from "./useTierRuntime";

type ComputeTierSectionProps = {
  byokContent: ReactNode;
  advancedLocalContent?: ReactNode;
};

export function ComputeTierSection({
  byokContent,
  advancedLocalContent,
}: ComputeTierSectionProps) {
  const executionTier = useConfigStore((state) => state.executionTier);
  const setExecutionTier = useConfigStore((state) => state.setExecutionTier);
  const billingMode = useConfigStore((state) => state.billingMode);
  const setBillingMode = useConfigStore((state) => state.setBillingMode);
  const cloudGatewayUrl = useConfigStore((state) => state.cloudGatewayUrl);
  const setCloudGatewayUrl = useConfigStore((state) => state.setCloudGatewayUrl);
  const cloudAuthToken = useConfigStore((state) => state.cloudAuthToken);
  const setCloudAuthToken = useConfigStore((state) => state.setCloudAuthToken);
  const autoCloudAsrOnWeakHardware = useConfigStore((state) => state.autoCloudAsrOnWeakHardware);
  const setAutoCloudAsrOnWeakHardware = useConfigStore(
    (state) => state.setAutoCloudAsrOnWeakHardware,
  );

  const {
    tiers,
    hardwareMatch,
    gatewayConnected,
    creditBalance,
    loading,
    topupBusy,
    prepareBusy,
    actionMessage,
    actionError,
    refresh,
    topup,
    prepareLocalEngine,
  } = useTierRuntime();

  const [byokOpen, setByokOpen] = useState(false);
  const [advancedLocalOpen, setAdvancedLocalOpen] = useState(false);

  const llmReady = Boolean(hardwareMatch.readiness?.llmDownloaded);
  const whisperReady = Boolean(hardwareMatch.readiness?.whisperDownloaded);
  const isLocalReady = Boolean(
    hardwareMatch.readiness?.allReady ?? (llmReady && whisperReady),
  );
  const canDevTopup = gatewayConnected && isLocalDevGateway(cloudGatewayUrl);
  const balanceText =
    creditBalance && gatewayConnected ? String(creditBalance.balance) : "--";

  const handleSelectTier = (tier: ExecutionTier) => {
    setExecutionTier(tier);
  };

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-[22px] font-semibold tracking-tight text-slate-900 dark:text-slate-100">
          算力与档位
        </h2>
        <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
          选择执行档位，查看积分余额与本机引擎状态。
        </p>
      </div>

      {/* 1. Credit & Account Card */}
      <section className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#14151a] p-4">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-center gap-5 min-w-0">
            <div>
              <div className="text-[11px] font-mono uppercase tracking-wider text-slate-500 dark:text-slate-400">
                可用积分
              </div>
              <div className="mt-1 flex items-baseline gap-1.5">
                <span
                  data-testid="credit-balance-value"
                  className="font-mono text-[22px] font-medium leading-none text-slate-900 dark:text-slate-100"
                >
                  {balanceText}
                </span>
                <span className="text-xs text-slate-500 dark:text-slate-400">积分</span>
                {creditBalance && creditBalance.held > 0 && (
                  <span className="ml-1 font-mono text-[11px] text-slate-500 dark:text-slate-400">
                    冻结 {creditBalance.held}
                  </span>
                )}
              </div>
            </div>

            <div className="h-8 w-px bg-slate-200 dark:bg-slate-800 hidden sm:block" />

            <div className="flex flex-wrap items-center gap-2">
              <span
                className={`inline-flex h-5 items-center rounded px-2 font-mono text-[10.5px] font-medium ${
                  gatewayConnected
                    ? "bg-[#e6f4ec] text-[#0c6e3d] dark:bg-emerald-500/15 dark:text-emerald-300"
                    : "bg-[#fdf3e7] text-[#b45309] dark:bg-amber-500/15 dark:text-amber-300"
                }`}
              >
                {gatewayConnected ? "已连接" : "未连接"}
              </span>
              <span
                className={`inline-flex h-5 items-center rounded px-2 font-mono text-[10.5px] font-medium ${
                  billingMode === "managed"
                    ? "bg-[#eef0ff] text-[#3730a3] dark:bg-indigo-500/15 dark:text-indigo-300"
                    : "bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300"
                }`}
              >
                {billingMode === "managed" ? "平台积分" : "自带密钥"}
              </span>
              <span className="font-mono text-[11px] text-slate-400 dark:text-slate-500 truncate max-w-[220px]">
                {cloudGatewayUrl}
              </span>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {canDevTopup && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={topupBusy}
                onClick={() => void topup(100)}
                className="h-8 rounded-lg border-slate-200 dark:border-slate-700 bg-white dark:bg-[#0E0E10] text-xs shadow-none"
              >
                {topupBusy ? (
                  <Loader2 className="w-3.5 h-3.5 mr-1 animate-spin" />
                ) : (
                  <Plus className="w-3.5 h-3.5 mr-1" />
                )}
                100 测试积分
              </Button>
            )}
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={loading}
              onClick={() => void refresh()}
              className="h-8 px-2.5 rounded-lg text-xs text-slate-600 dark:text-slate-300"
            >
              <RefreshCw className={`w-3.5 h-3.5 mr-1 ${loading ? "animate-spin" : ""}`} />
              刷新
            </Button>
          </div>
        </div>
      </section>

      {/* 2. 3-Tier Selector Cards */}
      <section className="space-y-3">
        <div className="flex items-center justify-between gap-2">
          <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">默认执行档位</h3>
          <span className="font-mono text-[11px] text-slate-500 dark:text-slate-400">
            {billingMode === "byok" ? "BYOK 模式 · 走自有 API Key" : "按未缓存素材时长计费"}
          </span>
        </div>

        <div
          role="radiogroup"
          aria-label="默认执行档位"
          className="grid grid-cols-1 md:grid-cols-3 gap-3"
        >
          {tiers.map((tier) => {
            const active = executionTier === tier.id;
            return (
              <button
                key={tier.id}
                type="button"
                role="radio"
                aria-checked={active}
                data-tier={tier.id}
                onClick={() => handleSelectTier(tier.id)}
                className={`rounded-xl border p-4 text-left transition-colors flex flex-col justify-between gap-3 ${
                  active
                    ? "border-[#4f46e5] bg-[#eef0ff]/70 dark:border-indigo-500 dark:bg-indigo-950/30"
                    : "border-slate-200 dark:border-slate-800 bg-white dark:bg-[#14151a] hover:border-slate-300 dark:hover:border-slate-700"
                }`}
              >
                <div className="space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2 min-w-0">
                      <span
                        className={`text-[14px] font-semibold truncate ${
                          active
                            ? "text-[#3730a3] dark:text-indigo-200"
                            : "text-slate-900 dark:text-slate-100"
                        }`}
                      >
                        {tier.name}
                      </span>
                      {tier.recommended && (
                        <span className="inline-flex h-5 items-center rounded px-1.5 font-mono text-[10.5px] font-medium bg-[#eef0ff] text-[#3730a3] dark:bg-indigo-500/20 dark:text-indigo-300 shrink-0">
                          推荐
                        </span>
                      )}
                    </div>
                    <span
                      className={`size-4 rounded-full border flex items-center justify-center shrink-0 ${
                        active
                          ? "border-[#4f46e5] bg-[#4f46e5] text-white"
                          : "border-slate-300 dark:border-slate-600"
                      }`}
                    >
                      {active && <Check className="w-2.5 h-2.5" strokeWidth={2.5} />}
                    </span>
                  </div>

                  <div className="font-mono text-[15px] font-medium text-slate-900 dark:text-slate-100">
                    {formatTierRate(tier)}
                  </div>

                  <p className="text-[12.5px] leading-relaxed text-slate-600 dark:text-slate-400">
                    {tier.tagline}
                  </p>
                </div>

                <div className="pt-2 border-t border-slate-200/70 dark:border-slate-800 flex items-center justify-between gap-2">
                  <span className="font-mono text-[11px] text-slate-500 dark:text-slate-400">
                    {formatTierReplanRate(tier)}
                  </span>
                  {tier.id === "standard" ? (
                    <Sparkles className="w-3.5 h-3.5 text-[#4f46e5] dark:text-indigo-400" strokeWidth={1.5} />
                  ) : (
                    <span className="font-mono text-[10.5px] text-slate-400 dark:text-slate-500">
                      {tier.speedLabel}
                    </span>
                  )}
                </div>
              </button>
            );
          })}
        </div>
      </section>

      {/* 3. Auto-Matched Local Engine Card */}
      <section className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#14151a] p-4 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex items-start gap-3 min-w-0">
            <div className="size-9 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 flex items-center justify-center shrink-0">
              <Cpu className="w-4 h-4 text-slate-600 dark:text-slate-300" strokeWidth={1.5} />
            </div>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                  本地引擎自动匹配
                </h3>
                <span
                  className={`inline-flex h-5 items-center rounded px-2 font-mono text-[10.5px] font-medium ${
                    isLocalReady
                      ? "bg-[#e6f4ec] text-[#0c6e3d] dark:bg-emerald-500/15 dark:text-emerald-300"
                      : "bg-[#fdf3e7] text-[#b45309] dark:bg-amber-500/15 dark:text-amber-300"
                  }`}
                >
                  {isLocalReady ? "已就绪" : "需准备"}
                </span>
              </div>
              <div className="mt-1 font-mono text-[11.5px] text-slate-500 dark:text-slate-400 truncate">
                {formatHardwareLine(hardwareMatch)}
              </div>
              {hardwareMatch.hardwareSummary && (
                <div className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
                  {hardwareMatch.hardwareSummary}
                </div>
              )}
            </div>
          </div>

          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={prepareBusy}
            onClick={() => void prepareLocalEngine()}
            className="h-8 rounded-lg border-slate-200 dark:border-slate-700 bg-white dark:bg-[#0E0E10] text-xs shadow-none shrink-0"
          >
            {prepareBusy && <Loader2 className="w-3.5 h-3.5 mr-1 animate-spin" />}
            {prepareBusy ? "准备中…" : isLocalReady ? "检查本地引擎" : "准备本地引擎"}
          </Button>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
          <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-[#0E0E10] px-3 py-2.5 flex items-center justify-between gap-2">
            <div className="min-w-0">
              <div className="text-xs text-slate-500 dark:text-slate-400">多模态主模型</div>
              <div className="mt-0.5 font-mono text-[12px] font-medium text-slate-900 dark:text-slate-100 truncate">
                {hardwareMatch.llmModelName || hardwareMatch.llmModelKey}
                {hardwareMatch.llmQuantLabel ? ` · ${hardwareMatch.llmQuantLabel}` : ""}
              </div>
            </div>
            <span
              className={`inline-flex h-5 items-center rounded px-1.5 font-mono text-[10.5px] shrink-0 ${
                llmReady
                  ? "bg-[#e6f4ec] text-[#0c6e3d] dark:bg-emerald-500/15 dark:text-emerald-300"
                  : "bg-slate-200/70 text-slate-600 dark:bg-slate-800 dark:text-slate-400"
              }`}
            >
              {llmReady ? "已就绪" : "待下载"}
            </span>
          </div>

          <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-[#0E0E10] px-3 py-2.5 flex items-center justify-between gap-2">
            <div className="min-w-0">
              <div className="text-xs text-slate-500 dark:text-slate-400">语音转写模型</div>
              <div className="mt-0.5 font-mono text-[12px] font-medium text-slate-900 dark:text-slate-100 truncate">
                {hardwareMatch.whisperModelLabel || `whisper-${hardwareMatch.whisperShortName}`}
              </div>
            </div>
            <span
              className={`inline-flex h-5 items-center rounded px-1.5 font-mono text-[10.5px] shrink-0 ${
                whisperReady
                  ? "bg-[#e6f4ec] text-[#0c6e3d] dark:bg-emerald-500/15 dark:text-emerald-300"
                  : "bg-slate-200/70 text-slate-600 dark:bg-slate-800 dark:text-slate-400"
              }`}
            >
              {whisperReady ? "已就绪" : "待下载"}
            </span>
          </div>
        </div>

        <div className="pt-3 border-t border-slate-100 dark:border-slate-800 flex items-center justify-between gap-4">
          <div className="min-w-0">
            <div className="text-[13px] font-medium text-slate-900 dark:text-slate-100">
              低配设备自动云端转写
            </div>
            <div className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
              {hardwareMatch.recommendCloudAsr
                ? "当前设备本地转写较慢，建议保持开启。"
                : "本机资源不足时自动切换云端语音识别。"}
            </div>
          </div>
          <Switch
            aria-label="低配设备自动云端转写"
            checked={autoCloudAsrOnWeakHardware}
            onCheckedChange={setAutoCloudAsrOnWeakHardware}
          />
        </div>

        {actionMessage && (
          <div className="rounded-lg bg-[#e6f4ec] dark:bg-emerald-500/10 px-3 py-2 text-xs text-[#0c6e3d] dark:text-emerald-300">
            {actionMessage}
          </div>
        )}
        {actionError && (
          <div className="rounded-lg bg-[#fbeaea] dark:bg-red-500/10 px-3 py-2 text-xs text-[#b91c1c] dark:text-red-300">
            {actionError}
          </div>
        )}
      </section>

      {/* 4. Collapsible Advanced · BYOK / Developer Mode */}
      <section className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#14151a] overflow-hidden">
        <button
          type="button"
          onClick={() => setByokOpen((open) => !open)}
          aria-expanded={byokOpen}
          data-testid="byok-collapse-trigger"
          className="w-full px-4 py-3.5 flex items-center justify-between gap-3 text-left hover:bg-slate-50 dark:hover:bg-slate-800/40 transition-colors"
        >
          <div className="flex items-center gap-2.5 min-w-0">
            {byokOpen ? (
              <ChevronDown className="w-4 h-4 text-slate-500 shrink-0" strokeWidth={1.5} />
            ) : (
              <ChevronRight className="w-4 h-4 text-slate-500 shrink-0" strokeWidth={1.5} />
            )}
            <KeyRound className="w-4 h-4 text-slate-500 shrink-0" strokeWidth={1.5} />
            <span className="text-sm font-semibold text-slate-900 dark:text-slate-100 truncate">
              高级 · 自带密钥 / 开发者模式（BYOK）
            </span>
          </div>
          <span
            className={`inline-flex h-5 items-center rounded px-2 font-mono text-[10.5px] shrink-0 ${
              billingMode === "byok"
                ? "bg-[#eef0ff] text-[#3730a3] dark:bg-indigo-500/20 dark:text-indigo-300"
                : "bg-slate-100 text-slate-500 dark:bg-slate-800 dark:text-slate-400"
            }`}
          >
            {billingMode === "byok" ? "BYOK 已启用" : "平台托管"}
          </span>
        </button>

        {byokOpen && (
          <div className="border-t border-slate-200 dark:border-slate-800 p-4 space-y-6 bg-slate-50/40 dark:bg-[#0E0E10]">
            {/* BYOK Switch */}
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#14151a] p-4 flex items-center justify-between gap-4">
              <div className="min-w-0">
                <div className="text-sm font-medium text-slate-900 dark:text-slate-100">
                  使用自带 API Key（跳过平台积分）
                </div>
                <div className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
                  开启后直连下方配置的阿里百炼或 OpenAI 兼容接口。
                </div>
              </div>
              <Switch
                aria-label="使用自带 API Key"
                checked={billingMode === "byok"}
                onCheckedChange={(checked) => setBillingMode(checked ? "byok" : "managed")}
              />
            </div>

            {/* Cloud Gateway Developer Settings */}
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#14151a] p-4 space-y-3">
              <div className="text-xs font-mono uppercase tracking-wider text-slate-500 dark:text-slate-400">
                云端网关连接
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <label className="block space-y-1">
                  <span className="text-xs text-slate-600 dark:text-slate-300">Gateway URL</span>
                  <Input
                    value={cloudGatewayUrl}
                    onChange={(e) => setCloudGatewayUrl(e.target.value)}
                    placeholder="http://127.0.0.1:8787"
                    className="font-mono text-xs h-9 shadow-none"
                  />
                </label>
                <label className="block space-y-1">
                  <span className="text-xs text-slate-600 dark:text-slate-300">Auth Token</span>
                  <Input
                    type="password"
                    value={cloudAuthToken}
                    onChange={(e) => setCloudAuthToken(e.target.value)}
                    placeholder="dev-local-token"
                    className="font-mono text-xs h-9 shadow-none"
                  />
                </label>
              </div>
            </div>

            {/* Existing BYOK Presets + Providers + RoughCut Slots */}
            <div className="space-y-5">{byokContent}</div>

            {/* Advanced Local Model Overrides (secondary collapsible) */}
            {advancedLocalContent && (
              <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#14151a] overflow-hidden">
                <button
                  type="button"
                  onClick={() => setAdvancedLocalOpen((open) => !open)}
                  aria-expanded={advancedLocalOpen}
                  className="w-full px-4 py-3 flex items-center justify-between gap-2 text-left hover:bg-slate-50 dark:hover:bg-slate-800/40"
                >
                  <span className="inline-flex items-center gap-2 text-xs font-medium text-slate-700 dark:text-slate-200">
                    {advancedLocalOpen ? (
                      <ChevronDown className="w-3.5 h-3.5 text-slate-500" />
                    ) : (
                      <ChevronRight className="w-3.5 h-3.5 text-slate-500" />
                    )}
                    <Wrench className="w-3.5 h-3.5 text-slate-500" />
                    高级本地模型管理（手动权重与上下文覆盖）
                  </span>
                  <span className="font-mono text-[10.5px] text-slate-400">llama.cpp / whisper</span>
                </button>
                {advancedLocalOpen && (
                  <div className="border-t border-slate-200 dark:border-slate-800 p-4 space-y-6">
                    {advancedLocalContent}
                  </div>
                )}
              </div>
            )}
          </div>
        )}
      </section>
    </div>
  );
}
