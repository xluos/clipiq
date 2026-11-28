import {
  DEFAULT_TIMEOUT_MS,
  createTimeoutSignal,
  fetchWithTransientRetry,
  finalizeJsonResponse,
  hasVideoInputPart,
  normalizeBaseUrl,
  normalizeUsage,
  resolveApiKey,
} from "./http-utils";
import {
  ProviderAdapterError,
  type AdapterCapabilities,
  type AdapterRequest,
  type AdapterResponse,
  type CloudExecutionTier,
  type CloudGatewayTaskType,
  type ModelProviderAdapter,
  type ProviderConfig,
} from "./types";

export const DEFAULT_CLOUD_GATEWAY_URL = "http://127.0.0.1:8787";
export const DEFAULT_CLOUD_AUTH_TOKEN = "dev-local-token";

export type GatewayHealthResult = {
  ok: boolean;
  status?: string;
  version?: string;
  latencyMs: number;
  gatewayUrl: string;
  error?: string;
};

export type GatewayBalanceResult = {
  userId?: string;
  balance: number;
  held: number;
  currency: "credits";
  updatedAt?: string;
};

export type GatewayTopupResult = {
  ok: boolean;
  balance: number;
  held: number;
  addedAmount: number;
  transaction?: Record<string, unknown>;
};

export type GatewayQuoteInput = {
  tier: CloudExecutionTier;
  totalDurationSec: number;
  cachedDurationSec?: number;
  operation?: "roughcut" | "replan" | "analyze";
  variantCount?: number;
};

export type GatewayQuoteResult = {
  estimatedCredits: number;
  uncachedMinutes: number;
  cachedMinutesSaved: number;
  unitRate: number;
  affordable: boolean;
  currentBalance: number;
  tier: CloudExecutionTier;
};

export type GatewayStartJobInput = {
  tier: CloudExecutionTier;
  estimatedCredits: number;
  totalDurationSec?: number;
  cachedDurationSec?: number;
  operation?: "roughcut" | "replan" | "analyze";
  metadata?: Record<string, unknown>;
};

export type GatewayStartJobResult = {
  jobId: string;
  status: string;
  heldCredits: number;
  remainingBalance: number;
};

export type GatewayCompleteJobInput = {
  actualCredits?: number;
  usageSummary?: Record<string, unknown>;
  metadata?: Record<string, unknown>;
};

export type GatewayCompleteJobResult = {
  ok: boolean;
  jobId: string;
  chargedCredits: number;
  refundedCredits: number;
  remainingBalance: number;
};

export type GatewayCancelJobResult = {
  ok: boolean;
  jobId: string;
  refundedCredits: number;
  remainingBalance: number;
};

export type GatewayCompleteJsonInput = {
  tier: CloudExecutionTier;
  taskType: CloudGatewayTaskType;
  jobId?: string;
  request: AdapterRequest;
};

export type GatewayCompleteJsonResponse<T = unknown> = AdapterResponse<T> & {
  routeUsed?: {
    tier?: CloudExecutionTier;
    taskType?: CloudGatewayTaskType;
    targetId?: string;
    provider?: string;
    adapterId?: string;
    model?: string;
    attemptIndex?: number;
    fallbackUsed?: boolean;
    fallback?: boolean;
    failedTargets?: Array<{
      targetId: string;
      adapterId: string;
      model: string;
      error: string;
      status?: number;
      code?: string;
    }>;
  };
  remainingCredits?: number;
  jobId?: string;
};

export type ClipIQCloudClientOptions = {
  gatewayUrl?: string;
  authToken?: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  retryBaseDelayMs?: number;
  maxRetryAttempts?: number;
};

function readNumber(value: unknown, fallback = 0): number {
  const num = Number(value);
  return Number.isFinite(num) ? num : fallback;
}

function parseBalancePayload(raw: Record<string, unknown>): GatewayBalanceResult {
  const account = (raw.account && typeof raw.account === "object"
    ? raw.account
    : raw) as Record<string, unknown>;
  const balance = readNumber(
    account.balance ?? account.availableCredits ?? account.credits,
    0,
  );
  const held = readNumber(account.held ?? account.heldCredits, 0);
  return {
    ...(typeof account.userId === "string" ? { userId: account.userId } : {}),
    balance,
    held,
    currency: "credits",
    ...(typeof account.updatedAt === "string" ? { updatedAt: account.updatedAt } : {}),
  };
}

function serializeAdapterRequest(request: AdapterRequest): Record<string, unknown> {
  return {
    model: request.model,
    systemText: request.systemText,
    parts: request.parts,
    ...(request.temperature !== undefined ? { temperature: request.temperature } : {}),
    ...(request.maxTokens !== undefined ? { maxTokens: request.maxTokens } : {}),
    ...(request.responseFormat !== undefined ? { responseFormat: request.responseFormat } : {}),
    ...(request.enableThinking !== undefined ? { enableThinking: request.enableThinking } : {}),
    ...(request.timeoutMs !== undefined ? { timeoutMs: request.timeoutMs } : {}),
    ...(request.seed !== undefined ? { seed: request.seed } : {}),
  };
}

export class ClipIQCloudClient {
  readonly gatewayUrl: string;
  readonly authToken: string;
  private readonly fetchImpl?: typeof fetch;
  private readonly defaultTimeoutMs: number;
  private readonly retryBaseDelayMs: number;
  private readonly maxRetryAttempts: number;

  constructor(options: ClipIQCloudClientOptions = {}) {
    this.gatewayUrl = normalizeBaseUrl(
      options.gatewayUrl || DEFAULT_CLOUD_GATEWAY_URL,
    );
    this.authToken = String(
      options.authToken ?? DEFAULT_CLOUD_AUTH_TOKEN,
    ).trim();
    this.fetchImpl = options.fetchImpl;
    this.defaultTimeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.retryBaseDelayMs = options.retryBaseDelayMs ?? 300;
    this.maxRetryAttempts = options.maxRetryAttempts ?? 2;
  }

  private buildHeaders(extra?: Record<string, string>): Record<string, string> {
    const headers: Record<string, string> = {
      "content-type": "application/json",
      accept: "application/json",
      ...(extra || {}),
    };
    if (this.authToken) {
      headers.authorization = `Bearer ${this.authToken}`;
    }
    return headers;
  }

  private async requestJson<T = Record<string, unknown>>(
    method: "GET" | "POST" | "PUT",
    urlPath: string,
    body?: unknown,
    options?: {
      timeoutMs?: number;
      signal?: AbortSignal;
      maxAttempts?: number;
      extraHeaders?: Record<string, string>;
    },
  ): Promise<T> {
    const endpoint = `${this.gatewayUrl}${urlPath}`;
    const timeoutMs = options?.timeoutMs ?? this.defaultTimeoutMs;
    const timeoutHandle = createTimeoutSignal({
      signal: options?.signal,
      timeoutMs,
      adapterId: "clipiq_cloud",
    });

    try {
      const response = await fetchWithTransientRetry(
        endpoint,
        {
          method,
          headers: this.buildHeaders(options?.extraHeaders),
          ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
        },
        {
          signal: timeoutHandle.signal,
          adapterId: "clipiq_cloud",
          fetchImpl: this.fetchImpl,
          baseDelayMs: this.retryBaseDelayMs,
          maxAttempts: options?.maxAttempts ?? this.maxRetryAttempts,
        },
      );

      const text = await response.text();
      if (!text.trim()) return {} as T;
      try {
        return JSON.parse(text) as T;
      } catch (err) {
        throw new ProviderAdapterError(
          "HTTP_ERROR",
          `ClipIQ 云网关响应不是有效 JSON: ${text.slice(0, 200)}`,
          { adapterId: "clipiq_cloud", cause: err },
        );
      }
    } catch (err) {
      if (err instanceof ProviderAdapterError) {
        if (err.status === 402) {
          let detailMessage = "积分余额不足，请先充值或切换至本地免费档位";
          if (typeof err.details === "string") {
            try {
              const parsed = JSON.parse(err.details) as {
                message?: string;
                error?: string | { code?: string; message?: string };
              };
              const nestedMsg =
                typeof parsed.error === "object" && parsed.error !== null
                  ? parsed.error.message
                  : parsed.error;
              if (nestedMsg || parsed.message) {
                detailMessage = String(nestedMsg || parsed.message);
              }
            } catch {
              // keep default message
            }
          }
          throw new ProviderAdapterError("INSUFFICIENT_CREDITS", detailMessage, {
            status: 402,
            adapterId: "clipiq_cloud",
            details: err.details,
            cause: err,
          });
        }
        throw err;
      }
      throw new ProviderAdapterError(
        "GATEWAY_UNAVAILABLE",
        `无法连接 ClipIQ 云网关 (${this.gatewayUrl}): ${err instanceof Error ? err.message : String(err)}`,
        { adapterId: "clipiq_cloud", cause: err },
      );
    } finally {
      timeoutHandle.cleanup();
    }
  }

  async checkHealth(options?: {
    timeoutMs?: number;
    signal?: AbortSignal;
  }): Promise<GatewayHealthResult> {
    const startedAt = Date.now();
    try {
      const data = await this.requestJson<Record<string, unknown>>(
        "GET",
        "/health",
        undefined,
        {
          timeoutMs: options?.timeoutMs ?? 2500,
          signal: options?.signal,
          maxAttempts: 1,
        },
      );
      const ok = data.ok !== false && data.status !== "error";
      return {
        ok,
        status: typeof data.status === "string" ? data.status : ok ? "ok" : "error",
        ...(typeof data.version === "string" ? { version: data.version } : {}),
        latencyMs: Math.max(0, Date.now() - startedAt),
        gatewayUrl: this.gatewayUrl,
      };
    } catch (err) {
      return {
        ok: false,
        status: "unreachable",
        latencyMs: Math.max(0, Date.now() - startedAt),
        gatewayUrl: this.gatewayUrl,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }

  async getBalance(options?: {
    timeoutMs?: number;
    signal?: AbortSignal;
  }): Promise<GatewayBalanceResult> {
    const raw = await this.requestJson<Record<string, unknown>>(
      "GET",
      "/v1/credits/balance",
      undefined,
      {
        timeoutMs: options?.timeoutMs ?? 5000,
        signal: options?.signal,
        maxAttempts: 1,
      },
    );
    return parseBalancePayload(raw);
  }

  async topupCredits(
    amount: number,
    note?: string,
    options?: { timeoutMs?: number; signal?: AbortSignal },
  ): Promise<GatewayTopupResult> {
    const numericAmount = Math.max(1, Math.round(Number(amount) || 0));
    const raw = await this.requestJson<Record<string, unknown>>(
      "POST",
      "/v1/credits/topup",
      {
        amount: numericAmount,
        ...(note ? { note } : { note: "dev-client-topup" }),
      },
      {
        timeoutMs: options?.timeoutMs ?? 5000,
        signal: options?.signal,
        maxAttempts: 1,
      },
    );
    const parsed = parseBalancePayload(raw);
    return {
      ok: raw.ok !== false,
      balance: parsed.balance,
      held: parsed.held,
      addedAmount: numericAmount,
      ...(raw.transaction && typeof raw.transaction === "object"
        ? { transaction: raw.transaction as Record<string, unknown> }
        : {}),
    };
  }

  async quoteCredits(
    input: GatewayQuoteInput,
    options?: { timeoutMs?: number; signal?: AbortSignal },
  ): Promise<GatewayQuoteResult> {
    const raw = await this.requestJson<Record<string, unknown>>(
      "POST",
      "/v1/credits/quote",
      {
        tier: input.tier,
        totalDurationSec: Math.max(0, Number(input.totalDurationSec) || 0),
        cachedDurationSec: Math.max(0, Number(input.cachedDurationSec) || 0),
        operation: input.operation ?? "roughcut",
        ...(input.variantCount !== undefined ? { variantCount: input.variantCount } : {}),
      },
      {
        timeoutMs: options?.timeoutMs ?? 5000,
        signal: options?.signal,
        maxAttempts: 1,
      },
    );

    const quoteObj = (raw.quote && typeof raw.quote === "object"
      ? raw.quote
      : raw) as Record<string, unknown>;

    return {
      estimatedCredits: readNumber(quoteObj.estimatedCredits, 0),
      uncachedMinutes: readNumber(quoteObj.uncachedMinutes, 0),
      cachedMinutesSaved: readNumber(quoteObj.cachedMinutesSaved, 0),
      unitRate: readNumber(quoteObj.unitRate, 0),
      affordable: quoteObj.affordable !== false,
      currentBalance: readNumber(quoteObj.currentBalance ?? quoteObj.balance, 0),
      tier: (quoteObj.tier as CloudExecutionTier) || input.tier,
    };
  }

  async startJob(
    input: GatewayStartJobInput,
    options?: { timeoutMs?: number; signal?: AbortSignal },
  ): Promise<GatewayStartJobResult> {
    const raw = await this.requestJson<Record<string, unknown>>(
      "POST",
      "/v1/jobs/start",
      {
        tier: input.tier,
        estimatedCredits: Math.max(0, Math.round(Number(input.estimatedCredits) || 0)),
        ...(input.totalDurationSec !== undefined
          ? { totalDurationSec: input.totalDurationSec }
          : {}),
        ...(input.cachedDurationSec !== undefined
          ? { cachedDurationSec: input.cachedDurationSec }
          : {}),
        ...(input.operation ? { operation: input.operation } : {}),
        ...(input.metadata ? { metadata: input.metadata } : {}),
      },
      {
        timeoutMs: options?.timeoutMs ?? 8000,
        signal: options?.signal,
        maxAttempts: 1,
      },
    );
    const jobObj = (raw.job && typeof raw.job === "object"
      ? raw.job
      : raw) as Record<string, unknown>;
    const jobId = String(raw.jobId ?? jobObj.id ?? jobObj.jobId ?? "").trim();
    if (!jobId) {
      throw new ProviderAdapterError(
        "HTTP_ERROR",
        "ClipIQ 云网关未返回有效 jobId",
        { adapterId: "clipiq_cloud", details: raw },
      );
    }
    return {
      jobId,
      status: String(jobObj.status ?? "running"),
      heldCredits: readNumber(
        raw.heldCredits ?? jobObj.heldCredits ?? input.estimatedCredits,
        input.estimatedCredits,
      ),
      remainingBalance: readNumber(
        raw.remainingBalance ?? raw.remainingCredits ?? raw.balance,
        0,
      ),
    };
  }

  async completeJob(
    jobId: string,
    input: GatewayCompleteJobInput = {},
    options?: { timeoutMs?: number; signal?: AbortSignal },
  ): Promise<GatewayCompleteJobResult> {
    const raw = await this.requestJson<Record<string, unknown>>(
      "POST",
      `/v1/jobs/${encodeURIComponent(jobId)}/complete`,
      {
        ...(input.actualCredits !== undefined
          ? { actualCredits: Math.max(0, Math.round(Number(input.actualCredits) || 0)) }
          : {}),
        ...(input.usageSummary ? { usageSummary: input.usageSummary } : {}),
        ...(input.metadata ? { metadata: input.metadata } : {}),
      },
      {
        timeoutMs: options?.timeoutMs ?? 8000,
        signal: options?.signal,
        maxAttempts: 2,
      },
    );
    return {
      ok: raw.ok !== false,
      jobId: String(raw.jobId ?? jobId),
      chargedCredits: readNumber(raw.chargedCredits ?? raw.actualCredits, 0),
      refundedCredits: readNumber(raw.refundedCredits, 0),
      remainingBalance: readNumber(
        raw.remainingBalance ?? raw.remainingCredits ?? raw.balance,
        0,
      ),
    };
  }

  async cancelJob(
    jobId: string,
    reason?: string,
    options?: { timeoutMs?: number; signal?: AbortSignal },
  ): Promise<GatewayCancelJobResult> {
    const raw = await this.requestJson<Record<string, unknown>>(
      "POST",
      `/v1/jobs/${encodeURIComponent(jobId)}/cancel`,
      { reason: reason || "client_cancelled" },
      {
        timeoutMs: options?.timeoutMs ?? 8000,
        signal: options?.signal,
        maxAttempts: 2,
      },
    );
    return {
      ok: raw.ok !== false,
      jobId: String(raw.jobId ?? jobId),
      refundedCredits: readNumber(raw.refundedCredits, 0),
      remainingBalance: readNumber(
        raw.remainingBalance ?? raw.remainingCredits ?? raw.balance,
        0,
      ),
    };
  }

  async completeJson<T = unknown>(
    input: GatewayCompleteJsonInput,
    options?: {
      timeoutMs?: number;
      signal?: AbortSignal;
      extraHeaders?: Record<string, string>;
    },
  ): Promise<GatewayCompleteJsonResponse<T>> {
    const startedAt = Date.now();
    const raw = await this.requestJson<Record<string, unknown>>(
      "POST",
      "/v1/llm/complete-json",
      {
        tier: input.tier,
        taskType: input.taskType,
        ...(input.jobId ? { jobId: input.jobId } : {}),
        request: serializeAdapterRequest(input.request),
      },
      {
        timeoutMs: options?.timeoutMs ?? input.request.timeoutMs ?? this.defaultTimeoutMs,
        signal: options?.signal ?? input.request.signal,
        extraHeaders: options?.extraHeaders,
      },
    );

    const payload = (raw.response && typeof raw.response === "object"
      ? raw.response
      : raw) as Record<string, unknown>;

    const rawText = typeof payload.rawText === "string" ? payload.rawText : "";
    const reasoningText =
      typeof payload.reasoningText === "string" ? payload.reasoningText : "";
    const usage =
      payload.usage && typeof payload.usage === "object" && "totalTokens" in payload.usage
        ? (payload.usage as AdapterResponse["usage"])
        : normalizeUsage(payload.usage);
    const model =
      typeof payload.model === "string" && payload.model ? payload.model : null;
    const latencyMs =
      typeof payload.latencyMs === "number" && Number.isFinite(payload.latencyMs)
        ? payload.latencyMs
        : Math.max(0, Date.now() - startedAt);

    let normalized: AdapterResponse<T>;
    if ("parsed" in payload && payload.parsed !== undefined && payload.parsed !== null) {
      normalized = {
        parsed: payload.parsed as T,
        rawText: rawText || JSON.stringify(payload.parsed),
        reasoningText,
        parsedSource:
          payload.parsedSource === "reasoning" || payload.parsedSource === "none"
            ? payload.parsedSource
            : "content",
        usage,
        model,
        latencyMs,
      };
    } else {
      normalized = finalizeJsonResponse<T>({
        rawText,
        reasoningText,
        usage,
        model,
        latencyMs,
      });
    }

    const routeUsed =
      raw.routeUsed && typeof raw.routeUsed === "object"
        ? (raw.routeUsed as GatewayCompleteJsonResponse<T>["routeUsed"])
        : undefined;
    const remainingCredits =
      raw.remainingCredits !== undefined
        ? readNumber(raw.remainingCredits, 0)
        : undefined;
    const responseJobId =
      typeof raw.jobId === "string" && raw.jobId ? raw.jobId : undefined;

    return {
      ...normalized,
      ...(routeUsed ? { routeUsed } : {}),
      ...(remainingCredits !== undefined ? { remainingCredits } : {}),
      ...(responseJobId ? { jobId: responseJobId } : {}),
    };
  }
}

export function createClipIQCloudClient(
  options: ClipIQCloudClientOptions = {},
): ClipIQCloudClient {
  return new ClipIQCloudClient(options);
}

export type ClipIQCloudAdapterOptions = {
  fetchImpl?: typeof fetch;
  retryBaseDelayMs?: number;
  maxRetryAttempts?: number;
};

function inferCloudTaskType(
  config: ProviderConfig,
  request: AdapterRequest,
): CloudGatewayTaskType {
  if (config.taskType) return config.taskType;
  if (
    hasVideoInputPart(request.parts) ||
    request.parts.some((part) => part.type === "image_url")
  ) {
    return "material_analyze";
  }
  return "roughcut_plan";
}

function inferCloudTier(
  config: ProviderConfig,
  modelId: string,
): CloudExecutionTier {
  if (config.executionTier) return config.executionTier;
  if (/pro/i.test(modelId)) return "pro";
  return "standard";
}

export function createClipIQCloudAdapter(
  options: ClipIQCloudAdapterOptions = {},
): ModelProviderAdapter {
  const adapterId = "clipiq_cloud" as const;

  return {
    id: adapterId,
    label: "ClipIQ 云端算力",
    priority: 40,

    matchProvider(config: ProviderConfig): boolean {
      return (
        config.adapterId === adapterId ||
        config.source === "clipiq_cloud" ||
        config.endpointType === "clipiq_cloud_gateway"
      );
    },

    getCapabilities(
      modelId: string,
      config?: ProviderConfig,
    ): AdapterCapabilities {
      const tier = inferCloudTier(config || {}, modelId);
      const isPlanning =
        config?.taskType === "roughcut_plan" ||
        /planner|plan|text/i.test(modelId);
      const isVision = !isPlanning;
      return {
        supportsDirectVideo: isVision,
        supportsVision: isVision,
        supportsJsonSchema: true,
        supportsThinkingControl: true,
        defaultContextSize: isPlanning
          ? tier === "pro"
            ? 262_144
            : 1_000_000
          : 262_144,
        recommendedConcurrency: isPlanning ? 6 : tier === "pro" ? 8 : 12,
      };
    },

    async completeJson<T = unknown>(
      config: ProviderConfig,
      request: AdapterRequest,
    ): Promise<AdapterResponse<T>> {
      const gatewayUrl = normalizeBaseUrl(
        config.gatewayUrl || config.baseUrl || DEFAULT_CLOUD_GATEWAY_URL,
      );
      const authToken =
        String(config.authToken || resolveApiKey(config) || DEFAULT_CLOUD_AUTH_TOKEN).trim();
      const model = request.model || config.model || "clipiq-auto";
      const tier = inferCloudTier(config, model);
      const taskType = inferCloudTaskType(config, request);

      const client = new ClipIQCloudClient({
        gatewayUrl,
        authToken,
        fetchImpl: options.fetchImpl,
        timeoutMs: request.timeoutMs ?? config.timeoutMs ?? DEFAULT_TIMEOUT_MS,
        retryBaseDelayMs: options.retryBaseDelayMs,
        maxRetryAttempts: options.maxRetryAttempts,
      });

      return client.completeJson<T>(
        {
          tier,
          taskType,
          ...(config.jobId ? { jobId: config.jobId } : {}),
          request: {
            ...request,
            model,
          },
        },
        {
          timeoutMs: request.timeoutMs ?? config.timeoutMs ?? DEFAULT_TIMEOUT_MS,
          signal: request.signal,
          extraHeaders: config.extraHeaders,
        },
      );
    },
  };
}

export const clipiqCloudAdapter = createClipIQCloudAdapter();
