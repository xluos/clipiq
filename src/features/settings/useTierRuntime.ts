import { useCallback, useEffect, useState } from "react";
import { useConfigStore } from "../../stores/config";
import type {
  AutoPrepareLocalResponse,
  CreditBalanceResponse,
  HardwareLocalMatch,
  TierCatalogResponse,
  TierDefinition,
} from "../../types";
import { DEFAULT_HARDWARE_MATCH, DEFAULT_TIER_CATALOG } from "./tier-helpers";

type SharedSnapshot = {
  catalog: TierCatalogResponse | null;
  balance: CreditBalanceResponse | null;
  loading: boolean;
  lastUpdatedAt: number;
};

let sharedState: SharedSnapshot = {
  catalog: null,
  balance: null,
  loading: false,
  lastUpdatedAt: 0,
};

const listeners = new Set<() => void>();

function emitSharedState(patch: Partial<SharedSnapshot>) {
  sharedState = { ...sharedState, ...patch };
  for (const listener of listeners) listener();
}

async function fetchTierSnapshot(): Promise<TierCatalogResponse | null> {
  const api = window.videoAnalyzer;
  if (!api?.getTierCatalog && !api?.getCreditBalance) {
    return null;
  }
  emitSharedState({ loading: true });
  try {
    const [catalogResult, balanceResult] = await Promise.all([
      api.getTierCatalog ? api.getTierCatalog().catch(() => null) : Promise.resolve(null),
      api.getCreditBalance ? api.getCreditBalance().catch(() => null) : Promise.resolve(null),
    ]);
    const derivedBalance: CreditBalanceResponse | null =
      balanceResult
      ?? (catalogResult
        ? {
            balance: catalogResult.creditBalance,
            held: catalogResult.creditHeld,
            currency: "credits",
            connected: catalogResult.gatewayConnected,
            gatewayUrl: catalogResult.gatewayUrl,
          }
        : null);

    emitSharedState({
      catalog: catalogResult,
      balance: derivedBalance,
      loading: false,
      lastUpdatedAt: Date.now(),
    });
    return catalogResult;
  } catch {
    emitSharedState({ loading: false });
    return null;
  }
}

export function invalidateTierRuntimeSnapshot() {
  void fetchTierSnapshot();
}

export function useTierRuntime(options?: { autoLoad?: boolean }) {
  const autoLoad = options?.autoLoad !== false;
  const executionTier = useConfigStore((state) => state.executionTier);
  const billingMode = useConfigStore((state) => state.billingMode);
  const cloudGatewayUrl = useConfigStore((state) => state.cloudGatewayUrl);
  const cloudAuthToken = useConfigStore((state) => state.cloudAuthToken);

  const [snapshot, setSnapshot] = useState<SharedSnapshot>(sharedState);
  const [topupBusy, setTopupBusy] = useState(false);
  const [prepareBusy, setPrepareBusy] = useState(false);
  const [actionMessage, setActionMessage] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  useEffect(() => {
    const onUpdate = () => setSnapshot(sharedState);
    listeners.add(onUpdate);
    return () => {
      listeners.delete(onUpdate);
    };
  }, []);

  const refresh = useCallback(async () => {
    setActionError(null);
    return fetchTierSnapshot();
  }, []);

  useEffect(() => {
    if (!autoLoad) return;
    void fetchTierSnapshot();
  }, [autoLoad, cloudGatewayUrl, cloudAuthToken, billingMode]);

  const topup = useCallback(async (amount = 100) => {
    const api = window.videoAnalyzer;
    if (!api?.topupCredits) {
      setActionError("当前为浏览器预览环境，无法充值测试积分");
      return null;
    }
    setTopupBusy(true);
    setActionError(null);
    setActionMessage(null);
    try {
      const res = await api.topupCredits({ amount, note: "settings-dev-topup" });
      if (res?.ok) {
        const nextBalance: CreditBalanceResponse = {
          balance: res.balance,
          held: res.held ?? sharedState.balance?.held ?? 0,
          currency: "credits",
          connected: true,
          gatewayUrl: sharedState.balance?.gatewayUrl || cloudGatewayUrl,
        };
        emitSharedState({
          balance: nextBalance,
          catalog: sharedState.catalog
            ? {
                ...sharedState.catalog,
                gatewayConnected: true,
                creditBalance: res.balance,
                creditHeld: res.held ?? sharedState.catalog.creditHeld,
              }
            : sharedState.catalog,
          lastUpdatedAt: Date.now(),
        });
        setActionMessage(`已增加 +${res.addedAmount || amount} 测试积分`);
      } else {
        setActionError(res?.error || "测试积分充值失败");
      }
      return res;
    } catch (error) {
      setActionError(error instanceof Error ? error.message : String(error));
      return null;
    } finally {
      setTopupBusy(false);
    }
  }, [cloudGatewayUrl]);

  const prepareLocalEngine = useCallback(async (): Promise<AutoPrepareLocalResponse | null> => {
    const api = window.videoAnalyzer;
    if (!api?.autoPrepareLocalEngine) {
      setActionError("当前为浏览器预览环境，无法准备本地引擎");
      return null;
    }
    setPrepareBusy(true);
    setActionError(null);
    setActionMessage(null);
    try {
      const res = await api.autoPrepareLocalEngine({ includeWhisper: true });
      if (res?.ok) {
        const summary = [
          res.llm?.modelName ? `${res.llm.modelName} ${res.llm.ready ? "已就绪" : "待下载"}` : "",
          res.whisper?.modelLabel ? `${res.whisper.modelLabel} ${res.whisper.ready ? "已就绪" : "待下载"}` : "",
        ]
          .filter(Boolean)
          .join(" · ");
        setActionMessage(summary || "本地引擎检查完成");
      } else {
        setActionError(res?.error || "本地引擎准备失败");
      }
      await fetchTierSnapshot();
      return res;
    } catch (error) {
      setActionError(error instanceof Error ? error.message : String(error));
      return null;
    } finally {
      setPrepareBusy(false);
    }
  }, []);

  const tiers: TierDefinition[] =
    snapshot.catalog?.tiers?.length ? snapshot.catalog.tiers : DEFAULT_TIER_CATALOG;
  const hardwareMatch: HardwareLocalMatch =
    snapshot.catalog?.hardwareMatch ?? DEFAULT_HARDWARE_MATCH;
  const gatewayConnected = Boolean(
    snapshot.balance?.connected ?? snapshot.catalog?.gatewayConnected ?? false,
  );
  const creditBalance: CreditBalanceResponse | null =
    snapshot.balance
    ?? (snapshot.catalog
      ? {
          balance: snapshot.catalog.creditBalance,
          held: snapshot.catalog.creditHeld,
          currency: "credits",
          connected: snapshot.catalog.gatewayConnected,
          gatewayUrl: snapshot.catalog.gatewayUrl,
        }
      : null);

  return {
    tiers,
    hardwareMatch,
    executionTier,
    billingMode,
    cloudGatewayUrl,
    gatewayConnected,
    creditBalance,
    loading: snapshot.loading,
    topupBusy,
    prepareBusy,
    actionMessage,
    actionError,
    refresh,
    topup,
    prepareLocalEngine,
  };
}
