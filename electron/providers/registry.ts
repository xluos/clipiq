import { clipiqCloudAdapter } from "./clipiq-cloud-adapter";
import { dashscopeAdapter } from "./dashscope-adapter";
import { AsyncConcurrencyPool } from "./http-utils";
import { localLlamaAdapter } from "./local-llama-adapter";
import { openaiCompatAdapter } from "./openai-compat-adapter";
import {
  ProviderAdapterError,
  type AdapterRequest,
  type AdapterResponse,
  type CompleteJsonFn,
  type ModelProviderAdapter,
  type ProviderAdapterId,
  type ProviderConfig,
  type ProviderPreset,
} from "./types";

export class ProviderAdapterRegistry {
  private readonly adapters = new Map<ProviderAdapterId, ModelProviderAdapter>();

  constructor(initialAdapters: readonly ModelProviderAdapter[] = []) {
    for (const adapter of initialAdapters) {
      this.registerAdapter(adapter);
    }
  }

  registerAdapter(adapter: ModelProviderAdapter): void {
    this.adapters.set(adapter.id, adapter);
  }

  unregisterAdapter(id: ProviderAdapterId): boolean {
    return this.adapters.delete(id);
  }

  getAdapter(id: ProviderAdapterId): ModelProviderAdapter | undefined {
    return this.adapters.get(id);
  }

  listAdapters(): ModelProviderAdapter[] {
    return Array.from(this.adapters.values()).sort(
      (a, b) => (b.priority ?? 0) - (a.priority ?? 0),
    );
  }

  resolveAdapter(config: ProviderConfig): ModelProviderAdapter {
    if (config.adapterId) {
      const explicit = this.adapters.get(config.adapterId);
      if (!explicit) {
        throw new ProviderAdapterError(
          "ADAPTER_NOT_FOUND",
          `未找到已注册的模型适配器: ${config.adapterId}`,
          { adapterId: config.adapterId },
        );
      }
      return explicit;
    }

    for (const adapter of this.listAdapters()) {
      if (adapter.matchProvider(config)) {
        return adapter;
      }
    }

    throw new ProviderAdapterError(
      "ADAPTER_NOT_FOUND",
      `没有匹配当前供应商配置的模型适配器 (baseUrl=${config.baseUrl || ""}, source=${config.source || ""})`,
    );
  }

  listProviderPresets(): ProviderPreset[] {
    const presets: ProviderPreset[] = [];
    for (const adapter of this.listAdapters()) {
      if (typeof adapter.getPreset === "function") {
        presets.push(adapter.getPreset());
      }
    }
    return presets;
  }

  completeJson<T = unknown>(
    config: ProviderConfig,
    request: AdapterRequest,
  ): Promise<AdapterResponse<T>> {
    const adapter = this.resolveAdapter(config);
    return adapter.completeJson<T>(config, request);
  }

  createCompleteJsonFn(config: ProviderConfig): CompleteJsonFn {
    const adapter = this.resolveAdapter(config);
    return <T = unknown>(request: AdapterRequest) =>
      adapter.completeJson<T>(config, request);
  }
}

export function createDefaultProviderRegistry(): ProviderAdapterRegistry {
  return new ProviderAdapterRegistry([
    clipiqCloudAdapter,
    localLlamaAdapter,
    dashscopeAdapter,
    openaiCompatAdapter,
  ]);
}

export const defaultProviderRegistry = createDefaultProviderRegistry();

export function registerAdapter(adapter: ModelProviderAdapter): void {
  defaultProviderRegistry.registerAdapter(adapter);
}

export function unregisterAdapter(id: ProviderAdapterId): boolean {
  return defaultProviderRegistry.unregisterAdapter(id);
}

export function getAdapter(
  id: ProviderAdapterId,
): ModelProviderAdapter | undefined {
  return defaultProviderRegistry.getAdapter(id);
}

export function listAdapters(): ModelProviderAdapter[] {
  return defaultProviderRegistry.listAdapters();
}

export function resolveAdapter(config: ProviderConfig): ModelProviderAdapter {
  return defaultProviderRegistry.resolveAdapter(config);
}

export function listProviderPresets(): ProviderPreset[] {
  return defaultProviderRegistry.listProviderPresets();
}

export function completeJsonWithAdapter<T = unknown>(
  config: ProviderConfig,
  request: AdapterRequest,
): Promise<AdapterResponse<T>> {
  return defaultProviderRegistry.completeJson<T>(config, request);
}

export function createCompleteJsonFn(config: ProviderConfig): CompleteJsonFn {
  return defaultProviderRegistry.createCompleteJsonFn(config);
}

export type ConcurrentBatchOptions = {
  concurrency?: number;
  minIntervalMs?: number;
  signal?: AbortSignal;
  config?: ProviderConfig;
  modelId?: string;
  registry?: ProviderAdapterRegistry;
};

/**
 * Executes a batch of async tasks with bounded concurrency.
 * If `concurrency` is omitted and `config` is supplied, automatically derives
 * `recommendedConcurrency` from the resolved provider adapter's capabilities.
 */
export async function runConcurrentBatch<T, R>(
  items: readonly T[],
  taskFn: (item: T, index: number) => Promise<R>,
  options: ConcurrentBatchOptions = {},
): Promise<R[]> {
  if (items.length === 0) return [];

  let concurrency = options.concurrency;
  if (concurrency === undefined && options.config) {
    const reg = options.registry ?? defaultProviderRegistry;
    const adapter = reg.resolveAdapter(options.config);
    const modelId = options.modelId ?? options.config.model ?? "";
    concurrency = adapter.getCapabilities(modelId, options.config).recommendedConcurrency;
  }

  const pool = new AsyncConcurrencyPool({
    concurrency: Math.max(1, concurrency ?? 4),
    minIntervalMs: options.minIntervalMs ?? 0,
  });

  return pool.map(items, taskFn, { signal: options.signal });
}
