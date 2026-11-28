import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { StudioTierBar } from "../studio/StudioTierBar";
import { useTierRuntime } from "./useTierRuntime";
import {
  estimateCreditsLocalFallback,
  formatCreditEstimateBadge,
  formatHardwareLine,
  isLocalDevGateway,
} from "./tier-helpers";
import { useConfigStore } from "../../stores/config";
import type { AppConfig } from "../../types";

function TierRuntimeHarness() {
  const {
    tiers,
    hardwareMatch,
    gatewayConnected,
    creditBalance,
    topup,
    prepareLocalEngine,
    actionMessage,
  } = useTierRuntime();

  return (
    <div>
      <div data-testid="tier-count">{tiers.length}</div>
      <div data-testid="gateway-connected">{gatewayConnected ? "已连接" : "未连接"}</div>
      <div data-testid="balance">{creditBalance?.balance ?? "--"}</div>
      <div data-testid="matched-model">{hardwareMatch.llmModelName}</div>
      <div data-testid="action-msg">{actionMessage ?? ""}</div>
      <button type="button" onClick={() => void topup(100)}>
        +100 测试积分
      </button>
      <button type="button" onClick={() => void prepareLocalEngine()}>
        准备本地引擎
      </button>
    </div>
  );
}

beforeEach(() => {
  useConfigStore.getState().hydrate({} as AppConfig);
  delete (window as unknown as { videoAnalyzer?: unknown }).videoAnalyzer;
});

afterEach(() => {
  delete (window as unknown as { videoAnalyzer?: unknown }).videoAnalyzer;
});

describe("tier-helpers", () => {
  it("computes deterministic fallback credit estimates matching gateway pricing", () => {
    expect(
      estimateCreditsLocalFallback({
        tier: "local",
        totalDurationSec: 600,
        operation: "roughcut",
      }).estimatedCredits,
    ).toBe(0);

    const std = estimateCreditsLocalFallback({
      tier: "standard",
      totalDurationSec: 300,
      cachedDurationSec: 60,
      operation: "roughcut",
    });
    expect(std.estimatedCredits).toBe(4);
    expect(std.uncachedMinutes).toBe(4);
    expect(std.cachedMinutesSaved).toBe(1);

    const proReplan = estimateCreditsLocalFallback({
      tier: "pro",
      totalDurationSec: 600,
      operation: "replan",
    });
    expect(proReplan.estimatedCredits).toBe(5);
  });

  it("formats credit badges, hardware lines, and detects local dev gateway URLs", () => {
    expect(isLocalDevGateway("http://127.0.0.1:8787")).toBe(true);
    expect(isLocalDevGateway("http://localhost:8787")).toBe(true);
    expect(isLocalDevGateway("https://api.clipiq.app")).toBe(false);

    expect(formatCreditEstimateBadge(null, "local", "managed")).toEqual({
      primary: "本地免费 · 0 积分",
    });
    expect(formatCreditEstimateBadge(null, "standard", "byok")).toEqual({
      primary: "自带密钥 · 0 平台积分",
    });

    expect(
      formatHardwareLine({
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
        hardwareSummary: "已匹配 Qwen3.5 4B",
        hardwareBadge: "16 GB · Metal",
        machine: {
          platform: "darwin",
          arch: "arm64",
          totalMemoryGB: 16,
          availableMemoryGB: 12,
          isAppleSilicon: true,
          backend: "metal",
          cpuModel: "Apple M2",
        },
      }),
    ).toBe("Apple M2 · 16 GB · Metal");

    expect(
      formatHardwareLine({
        llmModelKey: "qwen3_5_35b_a3b_udq4xl",
        llmModelName: "Qwen3.5-35B",
        llmParams: "35B",
        llmQuantLabel: "UD-Q4_K_XL",
        llmSizeBytes: 20_000_000_000,
        llmContextSize: 16384,
        whisperModelKey: "whisper-large-v3-turbo",
        whisperShortName: "large-v3-turbo",
        whisperModelLabel: "Whisper Large v3 Turbo",
        localFeasibility: "optimal",
        recommendCloudAsr: false,
        hardwareSummary: "已匹配 Qwen3.5-35B",
        hardwareBadge: "48 GB · CUDA",
        machine: {
          platform: "win32",
          arch: "x64",
          totalMemoryGB: 48,
          availableMemoryGB: 40,
          isAppleSilicon: false,
          backend: "cuda",
          cpuModel: "Unknown CPU",
        },
      }),
    ).toBe("48 GB · CUDA");
  });
});

describe("useTierRuntime", () => {
  it("loads live tier catalog, credit balance, supports dev +100 topup and prepareLocalEngine", async () => {
    const topupCredits = vi.fn(async () => ({
      ok: true,
      balance: 600,
      held: 0,
      addedAmount: 100,
    }));
    const autoPrepareLocalEngine = vi.fn(async () => ({
      ok: true,
      hardwareMatch: {
        llmModelKey: "qwen3_5_4b_q4km",
        llmModelName: "Qwen3.5-4B",
        llmParams: "4B",
        llmQuantLabel: "Q4_K_M",
        llmSizeBytes: 3_100_000_000,
        llmContextSize: 8192,
        whisperModelKey: "whisper-small",
        whisperShortName: "small" as const,
        whisperModelLabel: "Whisper Small",
        localFeasibility: "good" as const,
        recommendCloudAsr: false,
        hardwareSummary: "已匹配 Qwen3.5 4B · 本地 Whisper",
        hardwareBadge: "16 GB · Metal",
        machine: {
          platform: "darwin",
          arch: "arm64",
          totalMemoryGB: 16,
          availableMemoryGB: 12,
          isAppleSilicon: true,
          backend: "metal" as const,
          cpuModel: "Apple M2",
        },
        readiness: {
          llmDownloaded: true,
          whisperDownloaded: true,
          llamaBinaryReady: true,
          whisperBinaryReady: true,
          allReady: true,
          daemonAvailable: true,
        },
      },
      llm: { modelKey: "qwen3_5_4b_q4km", modelName: "Qwen3.5-4B", ready: true, downloadedNow: false },
      whisper: { modelKey: "whisper-small", modelLabel: "Whisper Small", ready: true, downloadedNow: false },
      binaries: { llamaReady: true, whisperReady: true },
    }));

    (window as unknown as { videoAnalyzer?: unknown }).videoAnalyzer = {
      getTierCatalog: vi.fn(async () => ({
        tiers: [
          {
            id: "local",
            name: "本地免费",
            tagline: "纯本地离线 · 硬件自动匹配单模型",
            description: "零积分消耗",
            creditsPerMinute: 0,
            minCredits: 0,
            replanCredits: 0,
            recommended: false,
            requiresCloud: false,
            speedLabel: "离线运行",
            highlights: [],
          },
          {
            id: "standard",
            name: "智能标准",
            tagline: "云边协同 · 1–2 分钟出片",
            description: "云边协同",
            creditsPerMinute: 1,
            minCredits: 1,
            replanCredits: 2,
            recommended: true,
            requiresCloud: true,
            speedLabel: "1–2 分钟",
            highlights: [],
          },
          {
            id: "pro",
            name: "专业精剪",
            tagline: "旗舰云端 · 复杂叙事精修",
            description: "旗舰云端",
            creditsPerMinute: 3,
            minCredits: 1,
            replanCredits: 5,
            recommended: false,
            requiresCloud: true,
            speedLabel: "旗舰精修",
            highlights: [],
          },
        ],
        hardwareMatch: {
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
          hardwareSummary: "已匹配 Qwen3.5 4B · 本地 Whisper",
          hardwareBadge: "16 GB · Metal",
          machine: {
            platform: "darwin",
            arch: "arm64",
            totalMemoryGB: 16,
            availableMemoryGB: 12,
            isAppleSilicon: true,
            backend: "metal",
            cpuModel: "Apple M2",
          },
          readiness: {
            llmDownloaded: true,
            whisperDownloaded: true,
            llamaBinaryReady: true,
            whisperBinaryReady: true,
            allReady: true,
            daemonAvailable: true,
          },
        },
        billingMode: "managed",
        executionTier: "standard",
        gatewayUrl: "http://127.0.0.1:8787",
        gatewayConnected: true,
        creditBalance: 500,
        creditHeld: 0,
        autoCloudAsrOnWeakHardware: true,
        hasByokProviders: false,
      })),
      getCreditBalance: vi.fn(async () => ({
        balance: 500,
        held: 0,
        currency: "credits",
        connected: true,
        gatewayUrl: "http://127.0.0.1:8787",
      })),
      topupCredits,
      autoPrepareLocalEngine,
    };

    render(<TierRuntimeHarness />);

    await waitFor(() => {
      expect(screen.getByTestId("balance").textContent).toBe("500");
    });
    expect(screen.getByTestId("gateway-connected").textContent).toBe("已连接");
    expect(screen.getByTestId("tier-count").textContent).toBe("3");
    expect(screen.getByTestId("matched-model").textContent).toBe("Qwen3.5-4B");

    fireEvent.click(screen.getByRole("button", { name: "+100 测试积分" }));
    await waitFor(() => {
      expect(topupCredits).toHaveBeenCalledTimes(1);
      expect(screen.getByTestId("balance").textContent).toBe("600");
    });

    fireEvent.click(screen.getByRole("button", { name: "准备本地引擎" }));
    await waitFor(() => {
      expect(autoPrepareLocalEngine).toHaveBeenCalledTimes(1);
      expect(screen.getByTestId("action-msg").textContent).toContain("Qwen3.5-4B 已就绪");
    });
  });
});

describe("StudioTierBar", () => {
  it("displays live credit estimate, cached savings, and switches tier cleanly", async () => {
    const estimateCredits = vi.fn(async () => ({
      estimatedCredits: 18,
      uncachedMinutes: 6,
      cachedMinutesSaved: 2,
      unitRate: 3,
      tier: "pro" as const,
      operation: "roughcut" as const,
      source: "gateway" as const,
      affordable: true,
      currentBalance: 500,
    }));
    (window as unknown as { videoAnalyzer?: unknown }).videoAnalyzer = {
      estimateCredits,
    };

    const onTierChange = vi.fn();
    const { rerender } = render(
      <StudioTierBar
        tier="pro"
        onTierChange={onTierChange}
        totalDurationSec={480}
        cachedDurationSec={120}
      />,
    );

    await waitFor(() => {
      expect(screen.getByTestId("studio-credit-estimate").textContent).toContain("预计消耗 18 积分");
      expect(screen.getByTestId("studio-credit-estimate").textContent).toContain("缓存省 2 分钟");
    });

    fireEvent.click(screen.getByRole("radio", { name: "本地免费" }));
    expect(onTierChange).toHaveBeenCalledWith("local");

    rerender(
      <StudioTierBar
        tier="local"
        onTierChange={onTierChange}
        totalDurationSec={480}
      />,
    );
    expect(screen.getByTestId("studio-credit-estimate").textContent).toContain("本地免费 · 0 积分");
  });
});
