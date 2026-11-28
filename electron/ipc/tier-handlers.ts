import fsSync from "node:fs";
import path from "node:path";
import type { Video } from "../../src/types";
import {
  ClipIQCloudClient,
  DEFAULT_CLOUD_AUTH_TOKEN,
  DEFAULT_CLOUD_GATEWAY_URL,
  type ClipIQCloudClientOptions,
} from "../providers/clipiq-cloud-adapter";
import {
  TIER_CATALOG,
  estimateCreditsLocal,
  normalizeBillingMode,
  normalizeExecutionTier,
  type BillingMode,
  type CreditEstimateResult,
  type CreditOperation,
  type ExecutionTier,
  type TierDefinition,
} from "../tiers/credit-estimator";
import {
  detectFallbackMachineSpecs,
  matchLocalHardwareModel,
  type HardwareLocalMatch,
  type LocalEngineReadiness,
  type MachineSpecsInput,
} from "../tiers/local-hardware-matcher";

type IpcRegistrar = {
  handle: (channel: string, listener: (...args: any[]) => unknown) => void;
};

export type TierConfigLike = {
  executionTier?: ExecutionTier;
  billingMode?: BillingMode;
  cloudGatewayUrl?: string;
  cloudAuthToken?: string;
  autoCloudAsrOnWeakHardware?: boolean;
  preferLocalOffline?: boolean;
  providers?: Array<{
    id?: string;
    source?: string;
    baseUrl?: string;
    apiKeyRef?: string;
    apiKey?: string;
    models?: Array<{ id?: string }>;
    model?: string;
  }>;
};

export type TierCatalogResponse = {
  tiers: TierDefinition[];
  hardwareMatch: HardwareLocalMatch;
  billingMode: BillingMode;
  executionTier: ExecutionTier;
  gatewayUrl: string;
  gatewayConnected: boolean;
  creditBalance: number;
  creditHeld: number;
  autoCloudAsrOnWeakHardware: boolean;
  hasByokProviders: boolean;
};

export type EstimateCreditsPayload = {
  tier?: ExecutionTier;
  totalDurationSec?: number;
  cachedDurationSec?: number;
  videoIds?: string[];
  operation?: CreditOperation;
  variantCount?: number;
};

export type CreditEstimateResponse = CreditEstimateResult;

export type CreditBalanceResponse = {
  balance: number;
  held: number;
  currency: "credits";
  connected: boolean;
  gatewayUrl: string;
  userId?: string;
  error?: string;
};

export type TopupCreditsPayload =
  | number
  | {
      amount: number;
      note?: string;
    };

export type TopupCreditsResponse = {
  ok: boolean;
  balance: number;
  held: number;
  addedAmount: number;
  error?: string;
};

export type AutoPrepareLocalPayload = {
  includeWhisper?: boolean;
  startServer?: boolean;
};

export type AutoPrepareLocalResponse = {
  ok: boolean;
  hardwareMatch: HardwareLocalMatch;
  llm: {
    modelKey: string;
    modelName: string;
    ready: boolean;
    downloadedNow: boolean;
  };
  whisper: {
    modelKey: string;
    modelLabel: string;
    ready: boolean;
    downloadedNow: boolean;
    skipped?: boolean;
  };
  binaries: {
    llamaReady: boolean;
    whisperReady: boolean;
  };
  error?: string;
};

export type DaemonAdapterLike = {
  getHardware: () => Promise<MachineSpecsInput>;
  getBinariesStatus: () => Promise<{
    llamaServer?: { available?: boolean };
    whisperServer?: { available?: boolean };
  }>;
  getModelStatus: (
    modelId: string,
  ) => Promise<{ ready?: boolean; files?: Array<{ ready?: boolean }> } | null>;
  downloadBinary: (
    kind: "llama-server" | "whisper-server",
    onProgress?: (progress: Record<string, unknown>) => void,
  ) => Promise<{ ok?: boolean; alreadyInstalled?: boolean; cancelled?: boolean }>;
  downloadModel: (
    modelId: string,
    onProgress?: (progress: Record<string, unknown>) => void,
  ) => Promise<{ ok?: boolean; alreadyReady?: boolean; cancelled?: boolean }>;
  startLLM?: (
    modelId: string,
    opts?: { contextSize?: number },
  ) => Promise<unknown>;
};

export type TierHandlersDeps = {
  ipcMain: IpcRegistrar;
  readConfig: () => TierConfigLike;
  getVideoRepository?: () => {
    list: (filter?: Record<string, unknown>) => Video[];
  };
  getUserDataPath?: () => string;
  getDaemonClient?: () => DaemonAdapterLike | null;
  getMachineSpecs?: () => Promise<MachineSpecsInput>;
  createCloudClient?: (options: ClipIQCloudClientOptions) => ClipIQCloudClient;
  broadcastLlamaProgress?: (payload: Record<string, unknown>) => void;
  broadcastWhisperProgress?: (payload: Record<string, unknown>) => void;
  log?: {
    info: (scope: string, message: string) => void;
    warn: (scope: string, message: string) => void;
  };
};

function hasConfiguredByokProviders(config: TierConfigLike): boolean {
  return Boolean(
    (config.providers || []).some((provider) => {
      if (
        provider.source === "local_llama" ||
        provider.source === "local_whisper" ||
        provider.source === "clipiq_cloud"
      ) {
        return false;
      }
      const hasKey = Boolean(String(provider.apiKey || provider.apiKeyRef || "").trim());
      const hasUrl = Boolean(String(provider.baseUrl || "").trim());
      const hasModel = Boolean(provider.model || provider.models?.[0]?.id);
      return hasKey && hasUrl && hasModel;
    }),
  );
}

function isModelStatusReady(
  status: { ready?: boolean; files?: Array<{ ready?: boolean }> } | null | undefined,
): boolean {
  if (!status) return false;
  if (status.ready === true) return true;
  if (Array.isArray(status.files) && status.files.length > 0) {
    return status.files.every((file) => file.ready === true);
  }
  return false;
}

export function resolveTierRuntimeConfig(config: TierConfigLike): {
  executionTier: ExecutionTier;
  billingMode: BillingMode;
  gatewayUrl: string;
  authToken: string;
  autoCloudAsrOnWeakHardware: boolean;
} {
  const executionTier = normalizeExecutionTier(
    config.executionTier ?? (config.preferLocalOffline ? "local" : "standard"),
    "standard",
  );
  const billingMode = normalizeBillingMode(config.billingMode, "managed");
  const gatewayUrl =
    String(config.cloudGatewayUrl || DEFAULT_CLOUD_GATEWAY_URL).trim() ||
    DEFAULT_CLOUD_GATEWAY_URL;
  const authToken =
    String(config.cloudAuthToken || DEFAULT_CLOUD_AUTH_TOKEN).trim() ||
    DEFAULT_CLOUD_AUTH_TOKEN;
  const autoCloudAsrOnWeakHardware = config.autoCloudAsrOnWeakHardware !== false;
  return {
    executionTier,
    billingMode,
    gatewayUrl,
    authToken,
    autoCloudAsrOnWeakHardware,
  };
}

function computeDurationsFromVideoIds(
  videoIds: string[],
  deps: Pick<TierHandlersDeps, "getVideoRepository" | "getUserDataPath">,
): { totalDurationSec: number; cachedDurationSec: number } {
  if (!videoIds.length || !deps.getVideoRepository) {
    return { totalDurationSec: 0, cachedDurationSec: 0 };
  }
  const idSet = new Set(videoIds.map(String));
  const videos = deps
    .getVideoRepository()
    .list({})
    .filter((v) => idSet.has(v.id));

  let totalDurationSec = 0;
  let cachedDurationSec = 0;

  const userDataPath = deps.getUserDataPath?.();
  const understandingCacheDir = userDataPath
    ? path.join(userDataPath, "cache", "roughcut-v2", "materials")
    : null;
  let cachedFiles: string[] = [];
  if (understandingCacheDir && fsSync.existsSync(understandingCacheDir)) {
    try {
      cachedFiles = fsSync.readdirSync(understandingCacheDir);
    } catch {
      cachedFiles = [];
    }
  }

  for (const video of videos) {
    const dur = Math.max(0, Number(video.durationSec) || 0);
    totalDurationSec += dur;
    if (
      cachedFiles.length > 0 &&
      cachedFiles.some((name) => name.includes(video.id))
    ) {
      cachedDurationSec += dur;
    }
  }

  return { totalDurationSec, cachedDurationSec };
}

async function resolveHardwareMatchWithReadiness(
  deps: Pick<TierHandlersDeps, "getMachineSpecs" | "getDaemonClient">,
): Promise<HardwareLocalMatch> {
  const daemon = deps.getDaemonClient?.() ?? null;
  let specs: MachineSpecsInput;
  try {
    if (deps.getMachineSpecs) {
      specs = await deps.getMachineSpecs();
    } else if (daemon) {
      specs = await daemon.getHardware();
    } else {
      specs = detectFallbackMachineSpecs();
    }
  } catch {
    specs = detectFallbackMachineSpecs();
  }

  const match = matchLocalHardwareModel(specs);
  if (!daemon) {
    return {
      ...match,
      readiness: {
        llmDownloaded: false,
        whisperDownloaded: false,
        llamaBinaryReady: false,
        whisperBinaryReady: false,
        allReady: false,
        daemonAvailable: false,
      },
    };
  }

  try {
    const [bins, llmStatus, whisperStatus] = await Promise.all([
      daemon.getBinariesStatus().catch(() => null),
      daemon.getModelStatus(match.llmModelKey).catch(() => null),
      daemon.getModelStatus(match.whisperModelKey).catch(() => null),
    ]);
    const llamaBinaryReady = Boolean(bins?.llamaServer?.available);
    const whisperBinaryReady = Boolean(bins?.whisperServer?.available);
    const llmDownloaded = isModelStatusReady(llmStatus);
    const whisperDownloaded = isModelStatusReady(whisperStatus);
    const readiness: LocalEngineReadiness = {
      llmDownloaded,
      whisperDownloaded,
      llamaBinaryReady,
      whisperBinaryReady,
      allReady:
        llamaBinaryReady &&
        llmDownloaded &&
        (match.recommendCloudAsr || (whisperBinaryReady && whisperDownloaded)),
      daemonAvailable: bins !== null,
    };
    return { ...match, readiness };
  } catch {
    return {
      ...match,
      readiness: {
        llmDownloaded: false,
        whisperDownloaded: false,
        llamaBinaryReady: false,
        whisperBinaryReady: false,
        allReady: false,
        daemonAvailable: false,
      },
    };
  }
}

export function registerTierHandlers(deps: TierHandlersDeps): void {
  const makeClient = (config: TierConfigLike) => {
    const resolved = resolveTierRuntimeConfig(config);
    const factory =
      deps.createCloudClient ??
      ((opts: ClipIQCloudClientOptions) => new ClipIQCloudClient(opts));
    return {
      resolved,
      client: factory({
        gatewayUrl: resolved.gatewayUrl,
        authToken: resolved.authToken,
      }),
    };
  };

  deps.ipcMain.handle("tiers:getCatalog", async (): Promise<TierCatalogResponse> => {
    const config = deps.readConfig();
    const { resolved, client } = makeClient(config);

    const [hardwareMatch, balanceResult] = await Promise.all([
      resolveHardwareMatchWithReadiness(deps),
      (async () => {
        try {
          const health = await client.checkHealth({ timeoutMs: 2000 });
          if (!health.ok) {
            return { connected: false, balance: 0, held: 0 };
          }
          const bal = await client.getBalance({ timeoutMs: 2500 });
          return { connected: true, balance: bal.balance, held: bal.held };
        } catch {
          return { connected: false, balance: 0, held: 0 };
        }
      })(),
    ]);

    return {
      tiers: TIER_CATALOG.map((tier) => ({
        ...tier,
        highlights: [...tier.highlights],
      })),
      hardwareMatch,
      billingMode: resolved.billingMode,
      executionTier: resolved.executionTier,
      gatewayUrl: resolved.gatewayUrl,
      gatewayConnected: balanceResult.connected,
      creditBalance: balanceResult.balance,
      creditHeld: balanceResult.held,
      autoCloudAsrOnWeakHardware: resolved.autoCloudAsrOnWeakHardware,
      hasByokProviders: hasConfiguredByokProviders(config),
    };
  });

  deps.ipcMain.handle(
    "tiers:estimateCredits",
    async (
      _event: unknown,
      payload: EstimateCreditsPayload = {},
    ): Promise<CreditEstimateResponse> => {
      const config = deps.readConfig();
      const { resolved, client } = makeClient(config);
      const tier = normalizeExecutionTier(payload.tier ?? resolved.executionTier);
      const operation: CreditOperation = payload.operation ?? "roughcut";
      const variantCount = Math.max(
        1,
        Math.min(3, Math.round(Number(payload.variantCount) || 1)),
      );

      let totalDurationSec = Number(payload.totalDurationSec);
      let cachedDurationSec = Number(payload.cachedDurationSec);
      if (
        (!Number.isFinite(totalDurationSec) || totalDurationSec < 0) &&
        Array.isArray(payload.videoIds) &&
        payload.videoIds.length > 0
      ) {
        const computed = computeDurationsFromVideoIds(payload.videoIds, deps);
        totalDurationSec = computed.totalDurationSec;
        if (!Number.isFinite(cachedDurationSec) || cachedDurationSec < 0) {
          cachedDurationSec = computed.cachedDurationSec;
        }
      }
      totalDurationSec = Number.isFinite(totalDurationSec)
        ? Math.max(0, totalDurationSec)
        : 0;
      cachedDurationSec = Number.isFinite(cachedDurationSec)
        ? Math.max(0, cachedDurationSec)
        : 0;

      const localFallback = estimateCreditsLocal({
        tier,
        totalDurationSec,
        cachedDurationSec,
        operation,
        variantCount,
      });

      if (tier === "local" || resolved.billingMode === "byok" || totalDurationSec === 0) {
        return localFallback;
      }

      try {
        const quote = await client.quoteCredits(
          {
            tier,
            totalDurationSec,
            cachedDurationSec,
            operation,
            variantCount,
          },
          { timeoutMs: 2000 },
        );
        // Apply multi-variant surcharge on top of single-run gateway quote if needed
        const extraVariants =
          operation === "roughcut" && variantCount > 1
            ? (variantCount - 1) * (tier === "pro" ? 5 : 2)
            : 0;
        const estimatedCredits = quote.estimatedCredits + extraVariants;
        return {
          estimatedCredits,
          uncachedMinutes: quote.uncachedMinutes,
          cachedMinutesSaved: quote.cachedMinutesSaved,
          unitRate: quote.unitRate,
          tier,
          operation,
          source: "gateway",
          affordable: quote.currentBalance >= estimatedCredits,
          currentBalance: quote.currentBalance,
        };
      } catch {
        return localFallback;
      }
    },
  );

  deps.ipcMain.handle(
    "tiers:getCreditBalance",
    async (): Promise<CreditBalanceResponse> => {
      const config = deps.readConfig();
      const { resolved, client } = makeClient(config);
      try {
        const bal = await client.getBalance({ timeoutMs: 2500 });
        return {
          balance: bal.balance,
          held: bal.held,
          currency: "credits",
          connected: true,
          gatewayUrl: resolved.gatewayUrl,
          ...(bal.userId ? { userId: bal.userId } : {}),
        };
      } catch (err) {
        return {
          balance: 0,
          held: 0,
          currency: "credits",
          connected: false,
          gatewayUrl: resolved.gatewayUrl,
          error: err instanceof Error ? err.message : String(err),
        };
      }
    },
  );

  deps.ipcMain.handle(
    "tiers:topupCredits",
    async (
      _event: unknown,
      payload: TopupCreditsPayload = 100,
    ): Promise<TopupCreditsResponse> => {
      const config = deps.readConfig();
      const { client } = makeClient(config);
      const amount =
        typeof payload === "number"
          ? payload
          : Number(payload?.amount ?? 100);
      const note =
        typeof payload === "object" && payload !== null
          ? payload.note
          : undefined;
      try {
        const res = await client.topupCredits(amount, note, { timeoutMs: 4000 });
        return {
          ok: res.ok,
          balance: res.balance,
          held: res.held,
          addedAmount: res.addedAmount,
        };
      } catch (err) {
        return {
          ok: false,
          balance: 0,
          held: 0,
          addedAmount: 0,
          error: err instanceof Error ? err.message : String(err),
        };
      }
    },
  );

  deps.ipcMain.handle(
    "tiers:autoPrepareLocal",
    async (
      _event: unknown,
      payload: AutoPrepareLocalPayload = {},
    ): Promise<AutoPrepareLocalResponse> => {
      const hardwareMatch = await resolveHardwareMatchWithReadiness(deps);
      const daemon = deps.getDaemonClient?.() ?? null;
      const includeWhisper = payload.includeWhisper !== false;

      if (!daemon) {
        return {
          ok: false,
          hardwareMatch,
          llm: {
            modelKey: hardwareMatch.llmModelKey,
            modelName: hardwareMatch.llmModelName,
            ready: false,
            downloadedNow: false,
          },
          whisper: {
            modelKey: hardwareMatch.whisperModelKey,
            modelLabel: hardwareMatch.whisperModelLabel,
            ready: false,
            downloadedNow: false,
            skipped: !includeWhisper,
          },
          binaries: { llamaReady: false, whisperReady: false },
          error: "本地模型守护进程 (ai-model-daemon) 不可用",
        };
      }

      try {
        const bins = await daemon.getBinariesStatus();
        let llamaReady = Boolean(bins?.llamaServer?.available);
        let whisperReady = Boolean(bins?.whisperServer?.available);

        if (!llamaReady) {
          const binRes = await daemon.downloadBinary("llama-server", (progress) => {
            deps.broadcastLlamaProgress?.({ scope: "binary", ...progress });
          });
          llamaReady = binRes?.ok !== false && !binRes?.cancelled;
        }

        if (includeWhisper && !whisperReady) {
          const binRes = await daemon.downloadBinary("whisper-server", (progress) => {
            deps.broadcastWhisperProgress?.({ scope: "binary", ...progress });
          });
          whisperReady = binRes?.ok !== false && !binRes?.cancelled;
        }

        const llmStatus = await daemon.getModelStatus(hardwareMatch.llmModelKey);
        let llmReady = isModelStatusReady(llmStatus);
        let llmDownloadedNow = false;
        if (!llmReady) {
          const dl = await daemon.downloadModel(
            hardwareMatch.llmModelKey,
            (progress) => {
              deps.broadcastLlamaProgress?.({
                scope: "model",
                modelKey: hardwareMatch.llmModelKey,
                ...progress,
              });
            },
          );
          llmReady = dl?.ok !== false && !dl?.cancelled;
          llmDownloadedNow = llmReady && !dl?.alreadyReady;
        }

        let whisperModelReady = false;
        let whisperDownloadedNow = false;
        if (includeWhisper) {
          const whisperStatus = await daemon.getModelStatus(
            hardwareMatch.whisperModelKey,
          );
          whisperModelReady = isModelStatusReady(whisperStatus);
          if (!whisperModelReady) {
            const dl = await daemon.downloadModel(
              hardwareMatch.whisperModelKey,
              (progress) => {
                deps.broadcastWhisperProgress?.({
                  scope: "model",
                  modelKey: hardwareMatch.whisperModelKey,
                  ...progress,
                });
              },
            );
            whisperModelReady = dl?.ok !== false && !dl?.cancelled;
            whisperDownloadedNow = whisperModelReady && !dl?.alreadyReady;
          }
        }

        if (payload.startServer && llamaReady && llmReady && daemon.startLLM) {
          await daemon.startLLM(hardwareMatch.llmModelKey, {
            contextSize: hardwareMatch.llmContextSize,
          });
        }

        const refreshedMatch: HardwareLocalMatch = {
          ...hardwareMatch,
          readiness: {
            llmDownloaded: llmReady,
            whisperDownloaded: whisperModelReady,
            llamaBinaryReady: llamaReady,
            whisperBinaryReady: whisperReady,
            allReady:
              llamaReady &&
              llmReady &&
              (!includeWhisper || (whisperReady && whisperModelReady)),
            daemonAvailable: true,
          },
        };

        return {
          ok: llamaReady && llmReady && (!includeWhisper || (whisperReady && whisperModelReady)),
          hardwareMatch: refreshedMatch,
          llm: {
            modelKey: hardwareMatch.llmModelKey,
            modelName: hardwareMatch.llmModelName,
            ready: llmReady,
            downloadedNow: llmDownloadedNow,
          },
          whisper: {
            modelKey: hardwareMatch.whisperModelKey,
            modelLabel: hardwareMatch.whisperModelLabel,
            ready: whisperModelReady,
            downloadedNow: whisperDownloadedNow,
            skipped: !includeWhisper,
          },
          binaries: { llamaReady, whisperReady },
        };
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        deps.log?.warn("tiers:autoPrepareLocal", `准备本地引擎失败: ${message}`);
        return {
          ok: false,
          hardwareMatch,
          llm: {
            modelKey: hardwareMatch.llmModelKey,
            modelName: hardwareMatch.llmModelName,
            ready: false,
            downloadedNow: false,
          },
          whisper: {
            modelKey: hardwareMatch.whisperModelKey,
            modelLabel: hardwareMatch.whisperModelLabel,
            ready: false,
            downloadedNow: false,
            skipped: !includeWhisper,
          },
          binaries: { llamaReady: false, whisperReady: false },
          error: message,
        };
      }
    },
  );
}
