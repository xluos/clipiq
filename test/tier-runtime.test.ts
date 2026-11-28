import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { StudioSession, Video } from "../src/types";
import { createGatewayApp, type GatewayApp } from "../server/cloud-gateway/app";
import {
  ClipIQCloudClient,
  ProviderAdapterError,
  clipiqCloudAdapter,
  createDefaultProviderRegistry,
  type AdapterRequest,
  type AdapterResponse,
  type ProviderConfig,
} from "../electron/providers";
import {
  TIER_CATALOG,
  estimateCreditsLocal,
  matchLocalHardwareModel,
  type MachineSpecsInput,
} from "../electron/tiers";
import {
  registerTierHandlers,
  type AutoPrepareLocalResponse,
  type CreditBalanceResponse,
  type CreditEstimateResponse,
  type DaemonAdapterLike,
  type TierCatalogResponse,
  type TopupCreditsResponse,
} from "../electron/ipc/tier-handlers";
import {
  buildSingleLocalStageClients,
  canExecuteRoughCutV2,
  executeGenerateEditPlanV2,
} from "../electron/ipc/roughcut-v2-handlers";

const activeGateways: GatewayApp[] = [];
const tempDirs: string[] = [];

function createTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  for (const gw of activeGateways.splice(0)) {
    await gw.close();
  }
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("Hardware-Adaptive Single-Model Local Matcher", () => {
  it("selects 35B-A3B + large-v3-turbo on >= 32 GB Apple Silicon / GPU", () => {
    const match = matchLocalHardwareModel({
      platform: "darwin",
      arch: "arm64",
      totalMemoryBytes: 32 * 1024 ** 3,
      availableMemoryBytes: 26 * 1024 ** 3,
      isAppleSilicon: true,
      backend: "metal",
      cpuModel: "Apple M3 Max",
    });

    expect(match.llmModelKey).toBe("qwen3_5_35b_a3b_udq4xl");
    expect(match.whisperModelKey).toBe("whisper-large-v3-turbo");
    expect(match.whisperShortName).toBe("large-v3-turbo");
    expect(match.localFeasibility).toBe("optimal");
    expect(match.recommendCloudAsr).toBe(false);
    expect(match.hardwareSummary).toContain("Qwen3.5 35B-A3B");
    expect(match.hardwareSummary).toContain("本地 Whisper");
  });

  it("selects 9B + medium on 24 GB GPU and 4B + small on 16 GB GPU", () => {
    const match24 = matchLocalHardwareModel({
      platform: "win32",
      arch: "x64",
      totalMemoryBytes: 24 * 1024 ** 3,
      availableMemoryBytes: 18 * 1024 ** 3,
      isAppleSilicon: false,
      backend: "cuda",
      cpuModel: "Intel Core i7",
    });
    expect(match24.llmModelKey).toBe("qwen3_5_9b_q4km");
    expect(match24.whisperModelKey).toBe("whisper-medium");
    expect(match24.localFeasibility).toBe("optimal");
    expect(match24.recommendCloudAsr).toBe(false);

    const match16 = matchLocalHardwareModel({
      platform: "darwin",
      arch: "arm64",
      totalMemoryBytes: 16 * 1024 ** 3,
      availableMemoryBytes: 11 * 1024 ** 3,
      isAppleSilicon: true,
      backend: "metal",
      cpuModel: "Apple M2",
    });
    expect(match16.llmModelKey).toBe("qwen3_5_4b_q4km");
    expect(match16.whisperModelKey).toBe("whisper-small");
    expect(match16.localFeasibility).toBe("good");
    expect(match16.recommendCloudAsr).toBe(false);
    expect(match16.hardwareSummary).toBe("已匹配 Qwen3.5 4B · 本地 Whisper");
  });

  it("selects 2B + base with recommendCloudAsr=true and localFeasibility='limited' on < 16 GB or CPU-only", () => {
    const lowMem = matchLocalHardwareModel({
      platform: "darwin",
      arch: "arm64",
      totalMemoryBytes: 8 * 1024 ** 3,
      availableMemoryBytes: 5 * 1024 ** 3,
      isAppleSilicon: true,
      backend: "metal",
    });
    expect(lowMem.llmModelKey).toBe("qwen3_5_2b_q4km");
    expect(lowMem.whisperModelKey).toBe("whisper-base");
    expect(lowMem.localFeasibility).toBe("limited");
    expect(lowMem.recommendCloudAsr).toBe(true);

    const cpuOnly = matchLocalHardwareModel({
      platform: "win32",
      arch: "x64",
      totalMemoryBytes: 32 * 1024 ** 3,
      availableMemoryBytes: 24 * 1024 ** 3,
      isAppleSilicon: false,
      backend: "cpu",
      cpuModel: "Unknown CPU",
    });
    expect(cpuOnly.llmModelKey).toBe("qwen3_5_2b_q4km");
    expect(cpuOnly.whisperModelKey).toBe("whisper-base");
    expect(cpuOnly.localFeasibility).toBe("limited");
    expect(cpuOnly.recommendCloudAsr).toBe(true);
    expect(cpuOnly.machine.cpuModel).not.toMatch(/^unknown(\s+cpu)?$/i);
  });

  it("routes BOTH rough-cut stages to ONE single hardware-matched local model (zero model switching)", () => {
    const specs: MachineSpecsInput = {
      platform: "darwin",
      arch: "arm64",
      totalMemoryBytes: 16 * 1024 ** 3,
      isAppleSilicon: true,
      backend: "metal",
    };
    const resolved = buildSingleLocalStageClients(specs);
    expect(resolved.matchedModelKey).toBe("qwen3_5_4b_q4km");
    expect(resolved.flashClient.providerId).toBe("local_llama");
    expect(resolved.strongClient.providerId).toBe("local_llama");
    expect(resolved.flashClient.model).toBe("qwen3_5_4b_q4km");
    expect(resolved.strongClient.model).toBe("qwen3_5_4b_q4km");
  });
});

describe("Tier Catalog & Deterministic Credit Estimator", () => {
  it("defines local (0), standard (1/min, recommended), and pro (3/min) tiers", () => {
    expect(TIER_CATALOG.map((t) => t.id)).toEqual(["local", "standard", "pro"]);
    const [local, standard, pro] = TIER_CATALOG;
    expect(local.creditsPerMinute).toBe(0);
    expect(local.replanCredits).toBe(0);
    expect(standard.creditsPerMinute).toBe(1);
    expect(standard.replanCredits).toBe(2);
    expect(standard.recommended).toBe(true);
    expect(pro.creditsPerMinute).toBe(3);
    expect(pro.replanCredits).toBe(5);
  });

  it("computes local deterministic credit estimates with cached savings and replan fixed pricing", () => {
    expect(
      estimateCreditsLocal({
        tier: "local",
        totalDurationSec: 900,
      }),
    ).toMatchObject({
      estimatedCredits: 0,
      unitRate: 0,
      source: "local_estimate",
    });

    expect(
      estimateCreditsLocal({
        tier: "standard",
        totalDurationSec: 600,
        cachedDurationSec: 240,
        operation: "roughcut",
      }),
    ).toMatchObject({
      estimatedCredits: 6,
      uncachedMinutes: 6,
      cachedMinutesSaved: 4,
      unitRate: 1,
      source: "local_estimate",
    });

    expect(
      estimateCreditsLocal({
        tier: "pro",
        totalDurationSec: 600,
        cachedDurationSec: 240,
        operation: "roughcut",
      }),
    ).toMatchObject({
      estimatedCredits: 18,
      uncachedMinutes: 6,
      cachedMinutesSaved: 4,
      unitRate: 3,
      source: "local_estimate",
    });

    expect(
      estimateCreditsLocal({
        tier: "standard",
        totalDurationSec: 600,
        operation: "replan",
      }),
    ).toMatchObject({
      estimatedCredits: 2,
      uncachedMinutes: 0,
      cachedMinutesSaved: 10,
      unitRate: 2,
    });

    expect(
      estimateCreditsLocal({
        tier: "pro",
        totalDurationSec: 600,
        operation: "replan",
      }),
    ).toMatchObject({
      estimatedCredits: 5,
      uncachedMinutes: 0,
      cachedMinutesSaved: 10,
      unitRate: 5,
    });
  });
});

describe("ClipIQCloudAdapter & ClipIQCloudClient against live Cloud Gateway", () => {
  it("registers clipiq_cloud in default registry and executes health, balance, topup, quote, job lifecycle & completeJson", async () => {
    const upstreamCalls: Array<{ config: ProviderConfig; request: AdapterRequest }> = [];
    const gw = createGatewayApp({
      dataPath: ":memory:",
      starterCredits: 500,
      completeJson: async <T = unknown>(
        config: ProviderConfig,
        request: AdapterRequest,
      ): Promise<AdapterResponse<T>> => {
        upstreamCalls.push({ config, request });
        return {
          parsed: { ok: true, model: config.model } as T,
          rawText: JSON.stringify({ ok: true, model: config.model }),
          reasoningText: "",
          parsedSource: "content",
          usage: { promptTokens: 120, completionTokens: 40, totalTokens: 160 },
          model: config.model || null,
          latencyMs: 12,
        };
      },
    });
    activeGateways.push(gw);
    const { url } = await gw.listen(0, "127.0.0.1");

    const registry = createDefaultProviderRegistry();
    expect(
      registry.resolveAdapter({
        adapterId: "clipiq_cloud",
        gatewayUrl: url,
      }).id,
    ).toBe("clipiq_cloud");
    expect(clipiqCloudAdapter.getCapabilities("clipiq-standard-vision").supportsDirectVideo).toBe(true);
    expect(
      clipiqCloudAdapter.getCapabilities("clipiq-standard-planner", {
        taskType: "roughcut_plan",
      }).supportsDirectVideo,
    ).toBe(false);

    const client = new ClipIQCloudClient({
      gatewayUrl: url,
      authToken: "dev-local-token",
    });

    const health = await client.checkHealth();
    expect(health.ok).toBe(true);

    const bal0 = await client.getBalance();
    expect(bal0.balance).toBe(500);
    expect(bal0.held).toBe(0);

    const topup = await client.topupCredits(100, "unit-test");
    expect(topup.ok).toBe(true);
    expect(topup.balance).toBe(600);

    const quote = await client.quoteCredits({
      tier: "standard",
      totalDurationSec: 600,
      cachedDurationSec: 180,
      operation: "roughcut",
    });
    const localMirror = estimateCreditsLocal({
      tier: "standard",
      totalDurationSec: 600,
      cachedDurationSec: 180,
      operation: "roughcut",
    });
    expect(quote.estimatedCredits).toBe(localMirror.estimatedCredits);
    expect(quote.uncachedMinutes).toBe(localMirror.uncachedMinutes);
    expect(quote.cachedMinutesSaved).toBe(localMirror.cachedMinutesSaved);

    const job = await client.startJob({
      tier: "standard",
      estimatedCredits: 10,
      metadata: { test: true },
    });
    expect(job.jobId).toBeTruthy();
    expect(job.heldCredits).toBe(10);
    expect(job.remainingBalance).toBe(590);

    const llmRes = await registry.completeJson<{ ok: boolean; model: string }>(
      {
        adapterId: "clipiq_cloud",
        gatewayUrl: url,
        authToken: "dev-local-token",
        executionTier: "standard",
        taskType: "material_analyze",
        jobId: job.jobId,
        model: "clipiq-standard-vision",
      },
      {
        model: "clipiq-standard-vision",
        systemText: "Return JSON",
        parts: [{ type: "text", text: "Analyze" }],
      },
    );
    expect(llmRes.parsed?.ok).toBe(true);
    expect(upstreamCalls).toHaveLength(1);

    const settled = await client.completeJob(job.jobId, { actualCredits: 6 });
    expect(settled.ok).toBe(true);
    expect(settled.chargedCredits).toBe(6);
    expect(settled.refundedCredits).toBe(4);
    expect(settled.remainingBalance).toBe(594);

    // Verify 402 INSUFFICIENT_CREDITS handling
    await expect(
      client.startJob({ tier: "pro", estimatedCredits: 9999 }),
    ).rejects.toMatchObject({
      name: "ProviderAdapterError",
      code: "INSUFFICIENT_CREDITS",
      status: 402,
    });
  });
});

describe("Tier IPC Handlers (tiers:*)", () => {
  it("serves getTierCatalog, estimateCredits, getCreditBalance, topupCredits, and autoPrepareLocalEngine", async () => {
    const gw = createGatewayApp({ dataPath: ":memory:", starterCredits: 500 });
    activeGateways.push(gw);
    const { url } = await gw.listen(0, "127.0.0.1");

    const handlers = new Map<string, (...args: any[]) => unknown>();
    const llamaEvents: Array<Record<string, unknown>> = [];
    const whisperEvents: Array<Record<string, unknown>> = [];
    const downloadedModels: string[] = [];

    const mockDaemon: DaemonAdapterLike = {
      getHardware: async () => ({
        platform: "darwin",
        arch: "arm64",
        totalMemoryBytes: 16 * 1024 ** 3,
        availableMemoryBytes: 12 * 1024 ** 3,
        isAppleSilicon: true,
        backend: "metal",
        cpuModel: "Apple M3",
      }),
      getBinariesStatus: async () => ({
        llamaServer: { available: true },
        whisperServer: { available: false },
      }),
      getModelStatus: async (modelId) => ({
        ready: downloadedModels.includes(modelId),
      }),
      downloadBinary: async (kind, onProgress) => {
        onProgress?.({ percent: 100, kind });
        return { ok: true };
      },
      downloadModel: async (modelId, onProgress) => {
        downloadedModels.push(modelId);
        onProgress?.({ percent: 100 });
        return { ok: true };
      },
    };

    registerTierHandlers({
      ipcMain: {
        handle: (channel, listener) => {
          handlers.set(channel, listener);
        },
      },
      readConfig: () => ({
        executionTier: "standard",
        billingMode: "managed",
        cloudGatewayUrl: url,
        cloudAuthToken: "dev-local-token",
      }),
      getDaemonClient: () => mockDaemon,
      broadcastLlamaProgress: (ev) => llamaEvents.push(ev),
      broadcastWhisperProgress: (ev) => whisperEvents.push(ev),
    });

    const catalog = (await handlers.get("tiers:getCatalog")!({})) as TierCatalogResponse;
    expect(catalog.tiers).toHaveLength(3);
    expect(catalog.gatewayConnected).toBe(true);
    expect(catalog.creditBalance).toBe(500);
    expect(catalog.hardwareMatch.llmModelKey).toBe("qwen3_5_4b_q4km");
    expect(catalog.hardwareMatch.whisperModelKey).toBe("whisper-small");
    expect(catalog.hardwareMatch.readiness?.allReady).toBe(false);

    const estGateway = (await handlers.get("tiers:estimateCredits")!({}, {
      tier: "standard",
      totalDurationSec: 300,
    })) as CreditEstimateResponse;
    expect(estGateway.source).toBe("gateway");
    expect(estGateway.estimatedCredits).toBe(5);
    expect(estGateway.affordable).toBe(true);

    const estLocal = (await handlers.get("tiers:estimateCredits")!({}, {
      tier: "local",
      totalDurationSec: 300,
    })) as CreditEstimateResponse;
    expect(estLocal.source).toBe("local_estimate");
    expect(estLocal.estimatedCredits).toBe(0);

    const topup = (await handlers.get("tiers:topupCredits")!({}, 150)) as TopupCreditsResponse;
    expect(topup.ok).toBe(true);
    expect(topup.balance).toBe(650);

    const bal = (await handlers.get("tiers:getCreditBalance")!({})) as CreditBalanceResponse;
    expect(bal.connected).toBe(true);
    expect(bal.balance).toBe(650);

    const prep = (await handlers.get("tiers:autoPrepareLocal")!({}, {})) as AutoPrepareLocalResponse;
    expect(prep.ok).toBe(true);
    expect(prep.llm.modelKey).toBe("qwen3_5_4b_q4km");
    expect(prep.llm.ready).toBe(true);
    expect(prep.whisper.modelKey).toBe("whisper-small");
    expect(prep.whisper.ready).toBe(true);
    expect(downloadedModels).toEqual(["qwen3_5_4b_q4km", "whisper-small"]);
    expect(llamaEvents.length).toBeGreaterThan(0);
    expect(whisperEvents.length).toBeGreaterThan(0);
  });
});

describe("Rough-Cut v2 Tier Execution & Credit Hold/Settle/Refund", () => {
  it("canExecuteRoughCutV2 allows managed & local tiers even with zero BYOK providers", () => {
    expect(canExecuteRoughCutV2({ providers: [], taskSlots: {}, billingMode: "managed" })).toBe(true);
    expect(
      canExecuteRoughCutV2(
        { providers: [], taskSlots: {}, billingMode: "byok" },
        { executionTier: "local" },
      ),
    ).toBe(true);
    expect(
      canExecuteRoughCutV2(
        { providers: [], taskSlots: {}, billingMode: "byok" },
        { executionTier: "standard" },
      ),
    ).toBe(false);
  });

  it("holds credits on startJob and refunds 100% via cancelJob if execution fails mid-run", async () => {
    const tmpDir = createTempDir("clipiq-tier-refund-");
    const fakeVideoPath = path.join(tmpDir, "clip.mp4");
    fs.writeFileSync(fakeVideoPath, Buffer.from("mock-video"));

    const gw = createGatewayApp({
      dataPath: ":memory:",
      starterCredits: 500,
      completeJson: async () => {
        throw new ProviderAdapterError("HTTP_ERROR", "Simulated upstream crash", {
          status: 500,
        });
      },
    });
    activeGateways.push(gw);
    const { url } = await gw.listen(0, "127.0.0.1");

    const session: StudioSession = {
      id: "sess-refund",
      goal: "测试异常自动退款",
      usedAssetIds: ["vid-1"],
      appliedMethodologies: [],
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    const video: Video = {
      id: "vid-1",
      title: "测试素材",
      sourceType: "local",
      localPath: fakeVideoPath,
      durationSec: 120,
      width: 1920,
      height: 1080,
      orientation: "landscape",
      videoRole: "asset",
      status: "ready",
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };

    await expect(
      executeGenerateEditPlanV2(
        {
          sessionId: "sess-refund",
          videoIds: ["vid-1"],
          executionTier: "standard",
        },
        {
          getStudioSessionRepository: () => ({
            get: () => session,
            upsert: vi.fn(),
          }),
          getVideoRepository: () => ({ list: () => [video] }),
          getShotRepository: () => ({ list: () => [] }),
          getIdentityRepository: () => ({
            listAppearances: () => [],
            listSpeakerTracks: () => [],
          }),
          getEditPlanRepository: () => ({ save: vi.fn() }),
          readConfig: () => ({
            billingMode: "managed",
            executionTier: "standard",
            cloudGatewayUrl: url,
            cloudAuthToken: "dev-local-token",
          }),
          commandPath: async () => "nonexistent-ffmpeg-binary-for-error-test",
          getVideoDir: () => tmpDir,
          getUserDataPath: () => tmpDir,
        },
      ),
    ).rejects.toThrow();

    // Verify credit balance was completely refunded (held=0, balance=500)!
    const client = new ClipIQCloudClient({
      gatewayUrl: url,
      authToken: "dev-local-token",
    });
    const balanceAfter = await client.getBalance();
    expect(balanceAfter.balance).toBe(500);
    expect(balanceAfter.held).toBe(0);
  });
});
