import crypto from "node:crypto";
import http, {
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from "node:http";
import type { AddressInfo } from "node:net";
import {
  ProviderAdapterRegistry,
  completeJsonWithAdapter,
  defaultProviderRegistry,
} from "../../electron/providers/registry";
import {
  ProviderAdapterError,
  type AdapterRequest,
  type AdapterResponse,
  type ProviderConfig,
} from "../../electron/providers/types";
import { CreditLedger, CreditLedgerError } from "./credit-ledger";
import {
  CLOUD_EXECUTION_TIERS,
  EXECUTION_TIERS,
  GATEWAY_TASK_TYPES,
  RoutingConfigStore,
  type ResolvedRouteTarget,
} from "./routing-config";
import type {
  BalanceResponse,
  CancelJobRequest,
  CancelJobResponse,
  CloudExecutionTier,
  CompleteJobRequest,
  CompleteJobResponse,
  CreditOperation,
  CreditQuoteRequest,
  ExecutionTier,
  GatewayErrorResponse,
  GatewayTaskType,
  HealthResponse,
  LlmCompleteJsonRequest,
  LlmCompleteJsonResponse,
  RouteAttemptFailure,
  StartJobRequest,
  StartJobResponse,
  TierRoutingPatch,
  TopupRequest,
  TopupResponse,
} from "./types";

const GATEWAY_VERSION = "0.1.0";
const MAX_JSON_BODY_BYTES = 50 * 1024 * 1024; // 50 MB for multimodal keyframe payloads

const DEV_ALIAS_TOKENS = new Set([
  "dev",
  "dev-token",
  "dev-local-token",
  "clipiq-dev-token",
]);

export type GatewayCompleteJsonExecutor = <T = unknown>(
  config: ProviderConfig,
  request: AdapterRequest,
) => Promise<AdapterResponse<T>>;

export type GatewayAppOptions = {
  ledger?: CreditLedger;
  dataPath?: string | null;
  routingStore?: RoutingConfigStore;
  configPath?: string | null;
  initialRoutingConfig?: TierRoutingPatch;
  registry?: ProviderAdapterRegistry;
  /** Optional override for upstream adapter execution (primarily for unit tests). */
  completeJson?: GatewayCompleteJsonExecutor;
  devMode?: boolean;
  starterCredits?: number;
  adminToken?: string;
  env?: NodeJS.ProcessEnv;
  maxBodyBytes?: number;
};

export type GatewayApp = {
  server: Server;
  ledger: CreditLedger;
  routingStore: RoutingConfigStore;
  registry: ProviderAdapterRegistry;
  listen: (port?: number, host?: string) => Promise<{ host: string; port: number; url: string }>;
  close: () => Promise<void>;
};

class HttpRequestError extends Error {
  readonly statusCode: number;
  readonly code: string;
  readonly details?: unknown;

  constructor(
    statusCode: number,
    code: string,
    message: string,
    details?: unknown,
  ) {
    super(message);
    this.statusCode = statusCode;
    this.code = code;
    this.details = details;
  }
}

function setCorsHeaders(res: ServerResponse): void {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader(
    "Access-Control-Allow-Methods",
    "GET, POST, PUT, DELETE, OPTIONS",
  );
  res.setHeader(
    "Access-Control-Allow-Headers",
    "Content-Type, Authorization, X-Admin-Token",
  );
  res.setHeader("Access-Control-Max-Age", "86400");
}

function sendJson(
  res: ServerResponse,
  statusCode: number,
  payload: unknown,
): void {
  if (res.writableEnded) return;
  setCorsHeaders(res);
  const body = JSON.stringify(payload);
  res.statusCode = statusCode;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Content-Length", Buffer.byteLength(body));
  res.end(body);
}

function sendError(
  res: ServerResponse,
  statusCode: number,
  code: string,
  message: string,
  details?: unknown,
): void {
  const body: GatewayErrorResponse = {
    ok: false,
    error: {
      code,
      message,
      ...(details !== undefined ? { details } : {}),
    },
  };
  sendJson(res, statusCode, body);
}

async function readJsonBody<T = Record<string, unknown>>(
  req: IncomingMessage,
  maxBytes: number,
): Promise<T> {
  const chunks: Buffer[] = [];
  let totalBytes = 0;

  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    totalBytes += buf.length;
    if (totalBytes > maxBytes) {
      throw new HttpRequestError(
        413,
        "PAYLOAD_TOO_LARGE",
        `Request payload exceeds limit (${maxBytes} bytes)`,
      );
    }
    chunks.push(buf);
  }

  if (chunks.length === 0) {
    return {} as T;
  }
  const rawText = Buffer.concat(chunks).toString("utf8").trim();
  if (!rawText) {
    return {} as T;
  }
  try {
    const parsed = JSON.parse(rawText);
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new HttpRequestError(
        400,
        "INVALID_JSON",
        "Request body must be a JSON object",
      );
    }
    return parsed as T;
  } catch (err) {
    if (err instanceof HttpRequestError) throw err;
    throw new HttpRequestError(400, "INVALID_JSON", "Malformed JSON body");
  }
}

function resolveUserIdFromRequest(
  req: IncomingMessage,
  devMode: boolean,
): string {
  const rawAuth = req.headers.authorization;
  const auth = Array.isArray(rawAuth) ? rawAuth[0] : rawAuth;

  if (!auth || !auth.trim()) {
    if (devMode) return "dev-user";
    throw new HttpRequestError(
      401,
      "UNAUTHORIZED",
      "Missing Authorization Bearer token",
    );
  }

  const match = /^Bearer\s+(.+)$/i.exec(auth.trim());
  if (!match) {
    throw new HttpRequestError(
      401,
      "UNAUTHORIZED",
      "Invalid Authorization header format (expected Bearer <token>)",
    );
  }

  const token = match[1].trim();
  if (!token) {
    if (devMode) return "dev-user";
    throw new HttpRequestError(401, "UNAUTHORIZED", "Empty Bearer token");
  }

  if (DEV_ALIAS_TOKENS.has(token)) {
    return "dev-user";
  }
  if (token.startsWith("dev:")) {
    const suffix = token.slice(4).trim();
    return suffix || "dev-user";
  }
  if (token.startsWith("user:")) {
    const suffix = token.slice(5).trim();
    if (suffix) return suffix;
  }
  if (/^[a-zA-Z0-9._-]{1,64}$/.test(token)) {
    return token;
  }
  const digest = crypto
    .createHash("sha256")
    .update(token)
    .digest("hex")
    .slice(0, 16);
  return `tok_${digest}`;
}

function assertAdminAuthorized(
  req: IncomingMessage,
  adminToken: string | undefined,
): void {
  if (!adminToken) return;
  const headerToken = req.headers["x-admin-token"];
  const rawHeader = Array.isArray(headerToken) ? headerToken[0] : headerToken;
  const authHeader = Array.isArray(req.headers.authorization)
    ? req.headers.authorization[0]
    : req.headers.authorization;
  const bearerToken = authHeader?.replace(/^Bearer\s+/i, "").trim();
  if (rawHeader === adminToken || bearerToken === adminToken) {
    return;
  }
  throw new HttpRequestError(
    403,
    "ADMIN_UNAUTHORIZED",
    "Valid admin token required",
  );
}

function isExecutionTier(value: unknown): value is ExecutionTier {
  return (
    typeof value === "string" &&
    (EXECUTION_TIERS as readonly string[]).includes(value)
  );
}

function isCloudExecutionTier(value: unknown): value is CloudExecutionTier {
  return (
    typeof value === "string" &&
    (CLOUD_EXECUTION_TIERS as readonly string[]).includes(value)
  );
}

function isGatewayTaskType(value: unknown): value is GatewayTaskType {
  return (
    typeof value === "string" &&
    (GATEWAY_TASK_TYPES as readonly string[]).includes(value)
  );
}

function isCreditOperation(value: unknown): value is CreditOperation {
  return value === "roughcut" || value === "replan" || value === "analyze";
}

function buildProviderConfigForTarget(
  target: ResolvedRouteTarget,
): ProviderConfig {
  return {
    id: target.id,
    name: target.id,
    adapterId: target.adapterId,
    source: "remote",
    baseUrl: target.resolvedBaseUrl,
    apiKey: target.resolvedApiKey,
    model: target.model,
    endpointType: target.endpointType,
    enableThinking: target.enableThinking,
    temperature: target.temperature,
    maxOutputTokens: target.maxOutputTokens,
    timeoutMs: target.timeoutMs,
    extraHeaders: target.extraHeaders,
  };
}

export function createGatewayApp(options: GatewayAppOptions = {}): GatewayApp {
  const env = options.env ?? process.env;
  const devMode =
    options.devMode ??
    (env.CLIPIQ_GATEWAY_DEV_MODE !== undefined
      ? env.CLIPIQ_GATEWAY_DEV_MODE !== "false"
      : env.NODE_ENV !== "production");
  const starterCredits =
    options.starterCredits ??
    (Number(env.CLIPIQ_GATEWAY_STARTER_CREDITS) || 500);
  const adminToken =
    options.adminToken ?? ((env.CLIPIQ_GATEWAY_ADMIN_TOKEN || "").trim() || undefined);
  const maxBodyBytes = options.maxBodyBytes ?? MAX_JSON_BODY_BYTES;

  const ledger =
    options.ledger ??
    new CreditLedger({
      dataPath: options.dataPath,
      devMode,
      starterCredits,
    });

  const routingStore =
    options.routingStore ??
    new RoutingConfigStore({
      configPath: options.configPath,
      initialConfig: options.initialRoutingConfig,
      env,
    });

  const registry = options.registry ?? defaultProviderRegistry;
  const executeCompleteJson: GatewayCompleteJsonExecutor =
    options.completeJson ??
    (<T = unknown>(config: ProviderConfig, request: AdapterRequest) =>
      options.registry
        ? options.registry.completeJson<T>(config, request)
        : completeJsonWithAdapter<T>(config, request));

  const startedAtMs = Date.now();

  const handleRequest = async (
    req: IncomingMessage,
    res: ServerResponse,
  ): Promise<void> => {
    const method = (req.method || "GET").toUpperCase();
    setCorsHeaders(res);

    if (method === "OPTIONS") {
      res.statusCode = 204;
      res.end();
      return;
    }

    const parsedUrl = new URL(req.url || "/", "http://127.0.0.1");
    const pathname = parsedUrl.pathname.replace(/\/+$/, "") || "/";

    // 1. GET /health
    if (method === "GET" && pathname === "/health") {
      const cfg = routingStore.getConfig();
      const payload: HealthResponse = {
        ok: true,
        service: "clipiq-cloud-gateway",
        version: GATEWAY_VERSION,
        uptimeSec: Math.max(0, Math.floor((Date.now() - startedAtMs) / 1000)),
        devMode,
        configuredProviders: routingStore.getConfiguredProviderSummary(),
        routingVersion: cfg.version,
      };
      sendJson(res, 200, payload);
      return;
    }

    // 2. GET /v1/credits/balance
    if (method === "GET" && pathname === "/v1/credits/balance") {
      const userId = resolveUserIdFromRequest(req, devMode);
      const account = ledger.getBalance(userId);
      const includeTxns =
        parsedUrl.searchParams.get("includeTransactions") === "1" ||
        parsedUrl.searchParams.get("includeTransactions") === "true";
      const limit = Number(parsedUrl.searchParams.get("limit")) || 20;

      const payload: BalanceResponse = {
        userId: account.userId,
        balance: account.balance,
        held: account.heldCredits,
        heldCredits: account.heldCredits,
        currency: "credits",
        ...(includeTxns
          ? { transactions: ledger.listTransactions(userId, limit) }
          : {}),
      };
      sendJson(res, 200, payload);
      return;
    }

    // 2b. GET /v1/credits/transactions
    if (method === "GET" && pathname === "/v1/credits/transactions") {
      const userId = resolveUserIdFromRequest(req, devMode);
      const limit = Number(parsedUrl.searchParams.get("limit")) || 50;
      const transactions = ledger.listTransactions(userId, limit);
      sendJson(res, 200, { userId, transactions });
      return;
    }

    // 3. POST /v1/credits/topup
    if (method === "POST" && pathname === "/v1/credits/topup") {
      const userId = resolveUserIdFromRequest(req, devMode);
      const body = await readJsonBody<TopupRequest>(req, maxBodyBytes);
      const { account, transaction } = ledger.topup(
        userId,
        body.amount,
        body.note,
      );
      const payload: TopupResponse = {
        ok: true,
        userId: account.userId,
        amount: transaction.amount,
        balance: account.balance,
        held: account.heldCredits,
        heldCredits: account.heldCredits,
        currency: "credits",
        transaction,
      };
      sendJson(res, 200, payload);
      return;
    }

    // 4. POST /v1/credits/quote
    if (method === "POST" && pathname === "/v1/credits/quote") {
      const userId = resolveUserIdFromRequest(req, devMode);
      const body = await readJsonBody<CreditQuoteRequest>(req, maxBodyBytes);
      if (!isExecutionTier(body.tier)) {
        throw new HttpRequestError(
          400,
          "INVALID_TIER",
          `tier must be one of: ${EXECUTION_TIERS.join(", ")}`,
        );
      }
      if (
        body.operation !== undefined &&
        !isCreditOperation(body.operation)
      ) {
        throw new HttpRequestError(
          400,
          "INVALID_OPERATION",
          "operation must be one of: roughcut, replan, analyze",
        );
      }
      const pricing = routingStore.getConfig().pricing;
      const quote = ledger.quote(
        {
          userId,
          tier: body.tier,
          totalDurationSec: Number(body.totalDurationSec) || 0,
          cachedDurationSec:
            body.cachedDurationSec !== undefined
              ? Number(body.cachedDurationSec) || 0
              : 0,
          operation: body.operation ?? "roughcut",
        },
        pricing,
      );
      sendJson(res, 200, quote);
      return;
    }

    // 5. POST /v1/jobs/start
    if (method === "POST" && pathname === "/v1/jobs/start") {
      const userId = resolveUserIdFromRequest(req, devMode);
      const body = await readJsonBody<StartJobRequest>(req, maxBodyBytes);
      if (!isExecutionTier(body.tier)) {
        throw new HttpRequestError(
          400,
          "INVALID_TIER",
          `tier must be one of: ${EXECUTION_TIERS.join(", ")}`,
        );
      }

      let estimatedCredits = body.estimatedCredits;
      if (estimatedCredits === undefined) {
        const pricing = routingStore.getConfig().pricing;
        const quote = ledger.quote(
          {
            userId,
            tier: body.tier,
            totalDurationSec: Number(body.totalDurationSec) || 0,
            cachedDurationSec:
              body.cachedDurationSec !== undefined
                ? Number(body.cachedDurationSec) || 0
                : 0,
            operation:
              body.operation && isCreditOperation(body.operation)
                ? body.operation
                : "roughcut",
          },
          pricing,
        );
        estimatedCredits = quote.estimatedCredits;
      }

      const { job, account } = ledger.hold({
        userId,
        tier: body.tier,
        estimatedCredits,
        metadata: body.metadata,
      });

      const payload: StartJobResponse = {
        ok: true,
        jobId: job.jobId,
        job,
        estimatedCredits: job.estimatedCredits,
        balance: account.balance,
        held: account.heldCredits,
        heldCredits: account.heldCredits,
        currency: "credits",
      };
      sendJson(res, 200, payload);
      return;
    }

    // 6. POST /v1/jobs/:jobId/complete
    const completeMatch = /^\/v1\/jobs\/([^/]+)\/complete$/.exec(pathname);
    if (method === "POST" && completeMatch) {
      const userId = resolveUserIdFromRequest(req, devMode);
      const jobId = decodeURIComponent(completeMatch[1]);
      const existing = ledger.getJob(jobId);
      if (!existing) {
        throw new CreditLedgerError(
          "JOB_NOT_FOUND",
          404,
          `Job not found: ${jobId}`,
        );
      }
      if (existing.userId !== userId) {
        throw new HttpRequestError(
          403,
          "FORBIDDEN",
          "Cannot settle a job owned by another user",
        );
      }
      const body = await readJsonBody<CompleteJobRequest>(req, maxBodyBytes);
      const result = ledger.settle(jobId, {
        actualCredits: body.actualCredits,
        usageSummary: body.usageSummary,
      });
      const payload: CompleteJobResponse = {
        ok: true,
        jobId: result.job.jobId,
        job: result.job,
        chargedCredits: result.chargedCredits,
        refundedCredits: result.refundedCredits,
        balance: result.account.balance,
        held: result.account.heldCredits,
        heldCredits: result.account.heldCredits,
        currency: "credits",
        idempotent: result.idempotent,
      };
      sendJson(res, 200, payload);
      return;
    }

    // 7. POST /v1/jobs/:jobId/cancel
    const cancelMatch = /^\/v1\/jobs\/([^/]+)\/cancel$/.exec(pathname);
    if (method === "POST" && cancelMatch) {
      const userId = resolveUserIdFromRequest(req, devMode);
      const jobId = decodeURIComponent(cancelMatch[1]);
      const existing = ledger.getJob(jobId);
      if (!existing) {
        throw new CreditLedgerError(
          "JOB_NOT_FOUND",
          404,
          `Job not found: ${jobId}`,
        );
      }
      if (existing.userId !== userId) {
        throw new HttpRequestError(
          403,
          "FORBIDDEN",
          "Cannot cancel a job owned by another user",
        );
      }
      const body = await readJsonBody<CancelJobRequest>(req, maxBodyBytes);
      const result = ledger.refund(jobId, body.reason);
      const payload: CancelJobResponse = {
        ok: true,
        jobId: result.job.jobId,
        job: result.job,
        refundedCredits: result.refundedCredits,
        balance: result.account.balance,
        held: result.account.heldCredits,
        heldCredits: result.account.heldCredits,
        currency: "credits",
        idempotent: result.idempotent,
      };
      sendJson(res, 200, payload);
      return;
    }

    // 8. POST /v1/llm/complete-json
    if (method === "POST" && pathname === "/v1/llm/complete-json") {
      const userId = resolveUserIdFromRequest(req, devMode);
      const body = await readJsonBody<LlmCompleteJsonRequest>(
        req,
        maxBodyBytes,
      );

      if (!isCloudExecutionTier(body.tier)) {
        throw new HttpRequestError(
          400,
          "INVALID_TIER",
          `Cloud LLM gateway requires tier "standard" or "pro" (received "${String(
            body.tier,
          )}")`,
        );
      }
      if (!isGatewayTaskType(body.taskType)) {
        throw new HttpRequestError(
          400,
          "INVALID_TASK_TYPE",
          `taskType must be one of: ${GATEWAY_TASK_TYPES.join(", ")}`,
        );
      }
      if (
        !body.request ||
        typeof body.request !== "object" ||
        !Array.isArray(body.request.parts)
      ) {
        throw new HttpRequestError(
          400,
          "INVALID_REQUEST",
          "request with parts[] is required",
        );
      }

      if (body.jobId) {
        const job = ledger.getJob(body.jobId);
        if (!job) {
          throw new CreditLedgerError(
            "JOB_NOT_FOUND",
            404,
            `Job not found: ${body.jobId}`,
          );
        }
        if (job.userId !== userId) {
          throw new HttpRequestError(
            403,
            "FORBIDDEN",
            "Job does not belong to current user",
          );
        }
        if (job.status !== "held") {
          throw new HttpRequestError(
            409,
            "JOB_NOT_ACTIVE",
            `Job ${body.jobId} is ${job.status} and cannot accept LLM calls`,
          );
        }
      }

      // Resolve configured targets; if caller supplied a custom completeJson executor
      // in tests with no env API keys, allow unconfigured targets if none have keys.
      let targets = routingStore.resolveTargets(body.tier, body.taskType);
      if (targets.length === 0 && options.completeJson) {
        targets = routingStore.resolveTargets(body.tier, body.taskType, {
          includeUnconfigured: true,
        });
      }

      if (targets.length === 0) {
        throw new HttpRequestError(
          503,
          "UPSTREAM_NOT_CONFIGURED",
          `No upstream provider API key configured for ${body.tier}/${body.taskType}. Set DASHSCOPE_API_KEY or OPENAI_RELAY_API_KEY on the gateway server.`,
          { tier: body.tier, taskType: body.taskType },
        );
      }

      const abortController = new AbortController();
      const onClose = () => {
        if (!res.writableEnded) {
          abortController.abort();
        }
      };
      req.on("close", onClose);

      const failedTargets: RouteAttemptFailure[] = [];

      try {
        for (let idx = 0; idx < targets.length; idx += 1) {
          const target = targets[idx];
          const providerConfig = buildProviderConfigForTarget(target);
          const adapterRequest: AdapterRequest = {
            ...body.request,
            systemText:
              typeof body.request.systemText === "string"
                ? body.request.systemText
                : "",
            model: target.model,
            enableThinking:
              body.request.enableThinking ?? target.enableThinking,
            temperature: body.request.temperature ?? target.temperature,
            maxTokens: body.request.maxTokens ?? target.maxOutputTokens,
            timeoutMs: body.request.timeoutMs ?? target.timeoutMs,
            signal: abortController.signal,
          };

          try {
            const response = await executeCompleteJson(
              providerConfig,
              adapterRequest,
            );

            if (body.jobId) {
              ledger.recordJobUsage(body.jobId, {
                taskType: body.taskType,
                targetId: target.id,
                adapterId: target.adapterId,
                model: response.model || target.model,
                latencyMs: response.latencyMs,
                fallbackUsed: idx > 0,
                promptTokens: response.usage?.promptTokens ?? 0,
                completionTokens: response.usage?.completionTokens ?? 0,
                totalTokens: response.usage?.totalTokens ?? 0,
                recordedAt: new Date().toISOString(),
              });
            }

            const account = ledger.getBalance(userId);
            const payload: LlmCompleteJsonResponse = {
              ...response,
              model: response.model || target.model,
              routeUsed: {
                tier: body.tier,
                taskType: body.taskType,
                targetId: target.id,
                adapterId: target.adapterId,
                model: response.model || target.model,
                attemptIndex: idx,
                fallbackUsed: idx > 0,
                failedTargets,
              },
              remainingCredits: account.balance,
              ...(body.jobId ? { jobId: body.jobId } : {}),
            };
            sendJson(res, 200, payload);
            return;
          } catch (err) {
            if (abortController.signal.aborted) {
              throw new HttpRequestError(499, "CLIENT_ABORTED", "Client aborted request");
            }
            const failure: RouteAttemptFailure = {
              targetId: target.id,
              adapterId: target.adapterId,
              model: target.model,
              error: err instanceof Error ? err.message : String(err),
              ...(err instanceof ProviderAdapterError
                ? { status: err.status, code: err.code }
                : {}),
            };
            failedTargets.push(failure);
          }
        }
      } finally {
        req.off("close", onClose);
      }

      throw new HttpRequestError(
        502,
        "UPSTREAM_FAILED",
        `All ${targets.length} upstream targets failed for ${body.tier}/${body.taskType}`,
        {
          tier: body.tier,
          taskType: body.taskType,
          attempts: failedTargets,
        },
      );
    }

    // 9. GET /v1/admin/routing
    if (method === "GET" && pathname === "/v1/admin/routing") {
      assertAdminAuthorized(req, adminToken);
      sendJson(res, 200, {
        ok: true,
        config: routingStore.getSanitizedConfig(),
      });
      return;
    }

    // 10. PUT /v1/admin/routing
    if (method === "PUT" && pathname === "/v1/admin/routing") {
      assertAdminAuthorized(req, adminToken);
      const body = await readJsonBody<TierRoutingPatch>(req, maxBodyBytes);
      try {
        const updated = routingStore.updateConfig(body);
        sendJson(res, 200, {
          ok: true,
          config: updated,
        });
      } catch (err) {
        throw new HttpRequestError(
          400,
          "INVALID_ROUTING_CONFIG",
          err instanceof Error ? err.message : String(err),
        );
      }
      return;
    }

    sendError(
      res,
      404,
      "NOT_FOUND",
      `Route not found: ${method} ${pathname}`,
    );
  };

  const server = http.createServer((req, res) => {
    void handleRequest(req, res).catch((err) => {
      if (err instanceof CreditLedgerError) {
        sendError(res, err.statusCode, err.code, err.message, err.details);
        return;
      }
      if (err instanceof HttpRequestError) {
        sendError(res, err.statusCode, err.code, err.message, err.details);
        return;
      }
      const message = err instanceof Error ? err.message : String(err);
      sendError(res, 500, "INTERNAL_ERROR", message);
    });
  });

  const listen = (
    port = Number(env.CLIPIQ_GATEWAY_PORT) || 8787,
    host = (env.CLIPIQ_GATEWAY_HOST || "").trim() || "127.0.0.1",
  ): Promise<{ host: string; port: number; url: string }> =>
    new Promise((resolve, reject) => {
      const onError = (err: Error) => {
        server.off("listening", onListening);
        reject(err);
      };
      const onListening = () => {
        server.off("error", onError);
        const addr = server.address() as AddressInfo | null;
        const boundPort = addr?.port ?? port;
        resolve({
          host,
          port: boundPort,
          url: `http://${host}:${boundPort}`,
        });
      };
      server.once("error", onError);
      server.once("listening", onListening);
      server.listen(port, host);
    });

  const close = (): Promise<void> =>
    new Promise((resolve, reject) => {
      if (!server.listening) {
        resolve();
        return;
      }
      server.close((err) => {
        if (err) reject(err);
        else resolve();
      });
    });

  return {
    server,
    ledger,
    routingStore,
    registry,
    listen,
    close,
  };
}
