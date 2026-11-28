import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createDashScopeAdapter } from "../electron/providers/dashscope-adapter";
import { createOpenAICompatAdapter } from "../electron/providers/openai-compat-adapter";
import { ProviderAdapterRegistry } from "../electron/providers/registry";
import {
  ProviderAdapterError,
  type AdapterRequest,
  type AdapterResponse,
  type ProviderConfig,
} from "../electron/providers/types";
import { createGatewayApp, type GatewayApp } from "../server/cloud-gateway/app";
import {
  CreditLedger,
  CreditLedgerError,
  calculateCreditQuote,
} from "../server/cloud-gateway/credit-ledger";
import {
  RoutingConfigStore,
  createDefaultTierPricing,
} from "../server/cloud-gateway/routing-config";
import type {
  BalanceResponse,
  CancelJobResponse,
  CompleteJobResponse,
  CreditQuoteResponse,
  HealthResponse,
  LlmCompleteJsonResponse,
  SanitizedTierRoutingConfig,
  StartJobResponse,
  TopupResponse,
} from "../server/cloud-gateway/types";

const tempDirs: string[] = [];
const activeApps: GatewayApp[] = [];

function makeTempFile(name: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "clipiq-gateway-test-"));
  tempDirs.push(dir);
  return path.join(dir, name);
}

afterEach(async () => {
  while (activeApps.length > 0) {
    const app = activeApps.pop();
    if (app) await app.close();
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe("Credit quote pricing", () => {
  const pricing = createDefaultTierPricing();

  it("computes local tier as 0 credits and always affordable", () => {
    const quote = calculateCreditQuote(
      { tier: "local", totalDurationSec: 600, cachedDurationSec: 0, operation: "roughcut" },
      pricing,
      0,
    );
    expect(quote.estimatedCredits).toBe(0);
    expect(quote.unitRate).toBe(0);
    expect(quote.affordable).toBe(true);
    expect(quote.uncachedMinutes).toBe(10);
    expect(quote.cachedMinutesSaved).toBe(0);
  });

  it("computes standard & pro rates with cached minutes savings and minimum charge", () => {
    const stdPartial = calculateCreditQuote(
      { tier: "standard", totalDurationSec: 600, cachedDurationSec: 360, operation: "roughcut" },
      pricing,
      100,
    );
    expect(stdPartial.uncachedMinutes).toBe(4);
    expect(stdPartial.cachedMinutesSaved).toBe(6);
    expect(stdPartial.unitRate).toBe(1);
    expect(stdPartial.estimatedCredits).toBe(4);
    expect(stdPartial.affordable).toBe(true);

    const proPartial = calculateCreditQuote(
      { tier: "pro", totalDurationSec: 600, cachedDurationSec: 360, operation: "roughcut" },
      pricing,
      10,
    );
    expect(proPartial.uncachedMinutes).toBe(4);
    expect(proPartial.cachedMinutesSaved).toBe(6);
    expect(proPartial.unitRate).toBe(3);
    expect(proPartial.estimatedCredits).toBe(12);
    expect(proPartial.affordable).toBe(false);

    // Minimum 1 credit even when fully cached or short clip
    const stdMin = calculateCreditQuote(
      { tier: "standard", totalDurationSec: 120, cachedDurationSec: 120, operation: "analyze" },
      pricing,
      100,
    );
    expect(stdMin.uncachedMinutes).toBe(0);
    expect(stdMin.cachedMinutesSaved).toBe(2);
    expect(stdMin.estimatedCredits).toBe(1);
  });

  it("computes replan-only fixed pricing (0 / 2 / 5)", () => {
    const localReplan = calculateCreditQuote(
      { tier: "local", totalDurationSec: 900, operation: "replan" },
      pricing,
      0,
    );
    expect(localReplan.estimatedCredits).toBe(0);

    const stdReplan = calculateCreditQuote(
      { tier: "standard", totalDurationSec: 900, operation: "replan" },
      pricing,
      100,
    );
    expect(stdReplan.estimatedCredits).toBe(2);
    expect(stdReplan.uncachedMinutes).toBe(0);
    expect(stdReplan.cachedMinutesSaved).toBe(15);

    const proReplan = calculateCreditQuote(
      { tier: "pro", totalDurationSec: 900, operation: "replan" },
      pricing,
      4,
    );
    expect(proReplan.estimatedCredits).toBe(5);
    expect(proReplan.affordable).toBe(false);
  });
});

describe("CreditLedger hold / settle / refund / persistence", () => {
  it("persists balances, holds, partial-settle refunds, and idempotency to disk", () => {
    const ledgerPath = makeTempFile("ledger.json");
    const ledger = new CreditLedger({
      dataPath: ledgerPath,
      devMode: true,
      starterCredits: 100,
    });

    const initial = ledger.getBalance("alice");
    expect(initial.balance).toBe(100);
    expect(initial.heldCredits).toBe(0);

    ledger.topup("alice", 50, "bonus");
    expect(ledger.getBalance("alice").balance).toBe(150);

    // Hold 40 credits
    const holdRes = ledger.hold({
      userId: "alice",
      tier: "standard",
      estimatedCredits: 40,
      metadata: { project: "vlog-1" },
    });
    expect(holdRes.account.balance).toBe(110);
    expect(holdRes.account.heldCredits).toBe(40);

    // Settle for actual 25 -> charges 25, refunds 15 automatically
    const settleRes = ledger.settle(holdRes.job.jobId, { actualCredits: 25 });
    expect(settleRes.idempotent).toBe(false);
    expect(settleRes.chargedCredits).toBe(25);
    expect(settleRes.refundedCredits).toBe(15);
    expect(settleRes.account.balance).toBe(125);
    expect(settleRes.account.heldCredits).toBe(0);

    // Idempotent second settle does not double charge/refund
    const settleAgain = ledger.settle(holdRes.job.jobId, { actualCredits: 10 });
    expect(settleAgain.idempotent).toBe(true);
    expect(settleAgain.chargedCredits).toBe(25);
    expect(settleAgain.account.balance).toBe(125);

    // Hold and cancel -> full refund, idempotent
    const hold2 = ledger.hold({
      userId: "alice",
      tier: "pro",
      estimatedCredits: 30,
    });
    expect(hold2.account.balance).toBe(95);
    expect(hold2.account.heldCredits).toBe(30);

    const refundRes = ledger.refund(hold2.job.jobId, "user cancelled");
    expect(refundRes.idempotent).toBe(false);
    expect(refundRes.refundedCredits).toBe(30);
    expect(refundRes.account.balance).toBe(125);
    expect(refundRes.account.heldCredits).toBe(0);

    const refundAgain = ledger.refund(hold2.job.jobId, "duplicate cancel");
    expect(refundAgain.idempotent).toBe(true);
    expect(refundAgain.account.balance).toBe(125);

    // Reload from JSON file and verify state survived
    const reloaded = new CreditLedger({ dataPath: ledgerPath });
    expect(reloaded.getBalance("alice").balance).toBe(125);
    expect(reloaded.getBalance("alice").heldCredits).toBe(0);
    expect(reloaded.listTransactions("alice", 20).length).toBeGreaterThanOrEqual(5);
  });

  it("caps settlement at heldCredits and throws 402 INSUFFICIENT_CREDITS when over budget", () => {
    const ledger = new CreditLedger({
      dataPath: null,
      devMode: true,
      starterCredits: 20,
    });

    // Attempting to hold 25 fails with 402 INSUFFICIENT_CREDITS
    try {
      ledger.hold({ userId: "bob", tier: "pro", estimatedCredits: 25 });
      expect.unreachable("Expected INSUFFICIENT_CREDITS error");
    } catch (err) {
      expect(err).toBeInstanceOf(CreditLedgerError);
      const ledgerErr = err as CreditLedgerError;
      expect(ledgerErr.code).toBe("INSUFFICIENT_CREDITS");
      expect(ledgerErr.statusCode).toBe(402);
    }

    // Hold 15 and settle with actual 50 -> charges min(15, 50) = 15
    const held = ledger.hold({ userId: "bob", tier: "standard", estimatedCredits: 15 });
    const settled = ledger.settle(held.job.jobId, { actualCredits: 50 });
    expect(settled.chargedCredits).toBe(15);
    expect(settled.refundedCredits).toBe(0);
    expect(settled.account.balance).toBe(5);
    expect(settled.account.heldCredits).toBe(0);
  });
});

describe("Cloud Gateway HTTP endpoints, failover, and hot routing", () => {
  async function startTestApp(
    options: Parameters<typeof createGatewayApp>[0] = {},
  ): Promise<{ app: GatewayApp; baseUrl: string }> {
    const app = createGatewayApp({
      dataPath: null,
      devMode: true,
      starterCredits: 500,
      ...options,
    });
    activeApps.push(app);
    const bound = await app.listen(0, "127.0.0.1");
    return { app, baseUrl: bound.url };
  }

  it("serves /health, balance, topup, quote, and full job lifecycle over HTTP", async () => {
    const { baseUrl } = await startTestApp({
      env: {
        DASHSCOPE_API_KEY: "ds-secret-key",
        OPENAI_RELAY_API_KEY: "relay-secret-key",
      },
    });

    // GET /health
    const healthRes = await fetch(`${baseUrl}/health`);
    expect(healthRes.status).toBe(200);
    const health = (await healthRes.json()) as HealthResponse;
    expect(health.ok).toBe(true);
    expect(health.service).toBe("clipiq-cloud-gateway");
    expect(health.configuredProviders).toEqual({
      dashscope: true,
      openaiRelay: true,
    });

    // GET /v1/credits/balance (dev token -> dev-user with 500 starter credits)
    const balRes = await fetch(`${baseUrl}/v1/credits/balance`, {
      headers: { Authorization: "Bearer dev-local-token" },
    });
    expect(balRes.status).toBe(200);
    const bal = (await balRes.json()) as BalanceResponse;
    expect(bal.userId).toBe("dev-user");
    expect(bal.balance).toBe(500);
    expect(bal.held).toBe(0);

    // POST /v1/credits/topup
    const topupRes = await fetch(`${baseUrl}/v1/credits/topup`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer dev-local-token",
      },
      body: JSON.stringify({ amount: 100, note: "QA topup" }),
    });
    expect(topupRes.status).toBe(200);
    const topup = (await topupRes.json()) as TopupResponse;
    expect(topup.balance).toBe(600);

    // POST /v1/credits/quote
    const quoteRes = await fetch(`${baseUrl}/v1/credits/quote`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer dev-local-token",
      },
      body: JSON.stringify({
        tier: "pro",
        totalDurationSec: 480,
        cachedDurationSec: 180,
        operation: "roughcut",
      }),
    });
    expect(quoteRes.status).toBe(200);
    const quote = (await quoteRes.json()) as CreditQuoteResponse;
    expect(quote.uncachedMinutes).toBe(5);
    expect(quote.cachedMinutesSaved).toBe(3);
    expect(quote.estimatedCredits).toBe(15);
    expect(quote.affordable).toBe(true);

    // POST /v1/jobs/start -> holds 15 credits
    const startRes = await fetch(`${baseUrl}/v1/jobs/start`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer dev-local-token",
      },
      body: JSON.stringify({
        tier: "pro",
        estimatedCredits: 15,
        metadata: { sessionId: "s-1" },
      }),
    });
    expect(startRes.status).toBe(200);
    const started = (await startRes.json()) as StartJobResponse;
    expect(started.jobId).toMatch(/^job_/);
    expect(started.balance).toBe(585);
    expect(started.held).toBe(15);

    // POST /v1/jobs/:jobId/complete -> actual 9 -> refunds 6
    const completeRes = await fetch(
      `${baseUrl}/v1/jobs/${started.jobId}/complete`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: "Bearer dev-local-token",
        },
        body: JSON.stringify({ actualCredits: 9 }),
      },
    );
    expect(completeRes.status).toBe(200);
    const completed = (await completeRes.json()) as CompleteJobResponse;
    expect(completed.chargedCredits).toBe(9);
    expect(completed.refundedCredits).toBe(6);
    expect(completed.balance).toBe(591);
    expect(completed.held).toBe(0);

    // Start + cancel another job
    const start2Res = await fetch(`${baseUrl}/v1/jobs/start`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer dev-local-token",
      },
      body: JSON.stringify({ tier: "standard", estimatedCredits: 20 }),
    });
    const start2 = (await start2Res.json()) as StartJobResponse;
    expect(start2.balance).toBe(571);

    const cancelRes = await fetch(
      `${baseUrl}/v1/jobs/${start2.jobId}/cancel`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: "Bearer dev-local-token",
        },
        body: JSON.stringify({ reason: "aborted" }),
      },
    );
    expect(cancelRes.status).toBe(200);
    const cancelled = (await cancelRes.json()) as CancelJobResponse;
    expect(cancelled.refundedCredits).toBe(20);
    expect(cancelled.balance).toBe(591);

    // Insufficient credits returns 402
    const overRes = await fetch(`${baseUrl}/v1/jobs/start`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer dev-local-token",
      },
      body: JSON.stringify({ tier: "pro", estimatedCredits: 9999 }),
    });
    expect(overRes.status).toBe(402);
    const overBody = (await overRes.json()) as {
      ok: false;
      error: { code: string };
    };
    expect(overBody.error.code).toBe("INSUFFICIENT_CREDITS");
  });

  it("automatically fails over from primary DashScope 500 to fallback OpenAI-compatible target using real adapters", async () => {
    const attemptedUrls: string[] = [];
    const attemptedModels: string[] = [];

    const mockFetch: typeof fetch = async (input, init) => {
      const url = typeof input === "string" ? input : input.toString();
      const parsedBody = JSON.parse(String(init?.body || "{}")) as {
        model?: string;
      };
      attemptedUrls.push(url);
      attemptedModels.push(parsedBody.model || "");

      // Primary DashScope returns HTTP 500
      if (url.includes("dashscope.aliyuncs.com")) {
        return new Response(
          JSON.stringify({ error: { message: "DashScope upstream 500" } }),
          { status: 500, headers: { "Content-Type": "application/json" } },
        );
      }

      // Fallback OpenAI-compatible relay succeeds
      return new Response(
        JSON.stringify({
          id: "chatcmpl-fallback",
          model: parsedBody.model || "gpt-4.1-mini",
          choices: [
            {
              index: 0,
              message: {
                role: "assistant",
                content: JSON.stringify({ summary: "fallback-ok", score: 9 }),
              },
              finish_reason: "stop",
            },
          ],
          usage: {
            prompt_tokens: 120,
            completion_tokens: 30,
            total_tokens: 150,
          },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    };

    // Real ProviderAdapterRegistry wired with mock fetch & 0 retry delay for fast test
    const registry = new ProviderAdapterRegistry([
      createDashScopeAdapter({
        fetchImpl: mockFetch,
        maxRetryAttempts: 1,
        retryBaseDelayMs: 1,
      }),
      createOpenAICompatAdapter({
        fetchImpl: mockFetch,
        maxRetryAttempts: 1,
        retryBaseDelayMs: 1,
      }),
    ]);

    const { app, baseUrl } = await startTestApp({
      registry,
      env: {
        DASHSCOPE_API_KEY: "ds-live-secret",
        OPENAI_RELAY_API_KEY: "relay-live-secret",
        OPENAI_RELAY_BASE_URL: "https://relay.example.test/v1",
      },
    });

    // Start a job so usage gets tracked on it
    const startRes = await fetch(`${baseUrl}/v1/jobs/start`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer dev-local-token",
      },
      body: JSON.stringify({ tier: "standard", estimatedCredits: 5 }),
    });
    const started = (await startRes.json()) as StartJobResponse;

    const llmRes = await fetch(`${baseUrl}/v1/llm/complete-json`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer dev-local-token",
      },
      body: JSON.stringify({
        tier: "standard",
        taskType: "roughcut_plan",
        jobId: started.jobId,
        request: {
          systemText: "Return JSON",
          parts: [{ type: "text", text: "Plan rough cut" }],
          responseFormat: { type: "json_object" },
        },
      }),
    });

    expect(llmRes.status).toBe(200);
    const data = (await llmRes.json()) as LlmCompleteJsonResponse<{
      summary: string;
      score: number;
    }>;

    expect(data.parsed).toEqual({ summary: "fallback-ok", score: 9 });
    expect(data.routeUsed.fallbackUsed).toBe(true);
    expect(data.routeUsed.adapterId).toBe("openai_compatible");
    expect(data.routeUsed.model).toBe("gpt-4.1-mini");
    expect(data.routeUsed.failedTargets).toHaveLength(1);
    expect(data.routeUsed.failedTargets[0].model).toBe("qwen-plus");
    expect(data.remainingCredits).toBe(495);
    expect(attemptedModels).toEqual(["qwen-plus", "gpt-4.1-mini"]);
    expect(attemptedUrls[0]).toContain("dashscope.aliyuncs.com");
    expect(attemptedUrls[1]).toContain("relay.example.test");

    // Verify usage was recorded on the job
    const job = app.ledger.getJob(started.jobId);
    expect(job?.usage.callCount).toBe(1);
    expect(job?.usage.totalTokens).toBe(150);
    expect(job?.usage.routesUsed[0].fallbackUsed).toBe(true);
  });

  it("supports hot-updating routing & pricing via /v1/admin/routing without restart and redacts API keys", async () => {
    const configPath = makeTempFile("routing.json");
    const calls: Array<{ model: string; adapterId?: string }> = [];

    const mockCompleteJson = async <T = unknown>(
      config: ProviderConfig,
      request: AdapterRequest,
    ): Promise<AdapterResponse<T>> => {
      calls.push({ model: request.model, adapterId: config.adapterId });
      if (request.model === "failing-model") {
        throw new ProviderAdapterError("HTTP_ERROR", "Upstream 500", {
          status: 500,
        });
      }
      return {
        parsed: { routedModel: request.model } as T,
        rawText: JSON.stringify({ routedModel: request.model }),
        reasoningText: "",
        parsedSource: "content",
        usage: { promptTokens: 10, completionTokens: 5, totalTokens: 15 },
        model: request.model,
        latencyMs: 12,
      };
    };

    const routingStore = new RoutingConfigStore({
      configPath,
      env: { DASHSCOPE_API_KEY: "super-secret-ds-key" },
    });

    const { baseUrl } = await startTestApp({
      routingStore,
      completeJson: mockCompleteJson,
    });

    // GET /v1/admin/routing must redact secrets
    const getRes = await fetch(`${baseUrl}/v1/admin/routing`);
    expect(getRes.status).toBe(200);
    const initialBody = (await getRes.json()) as {
      ok: true;
      config: SanitizedTierRoutingConfig;
    };
    expect(initialBody.config.version).toBe(1);
    expect(JSON.stringify(initialBody)).not.toContain("super-secret-ds-key");
    expect(initialBody.config.routes.standard.material_analyze[0].model).toBe(
      "qwen3-vl-flash",
    );

    // PUT /v1/admin/routing: hot-swap standard pricing + material_analyze model
    const putRes = await fetch(`${baseUrl}/v1/admin/routing`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        pricing: {
          standard: { creditsPerMinute: 2, replanCredits: 3 },
        },
        routes: {
          standard: {
            material_analyze: [
              {
                id: "hot-primary",
                adapterId: "dashscope",
                model: "qwen3.5-vl-next",
                apiKey: "inline-secret-should-be-redacted",
              },
            ],
          },
        },
      }),
    });
    expect(putRes.status).toBe(200);
    const updatedBody = (await putRes.json()) as {
      ok: true;
      config: SanitizedTierRoutingConfig;
    };
    expect(updatedBody.config.version).toBe(2);
    expect(updatedBody.config.pricing.standard.creditsPerMinute).toBe(2);
    expect(updatedBody.config.pricing.standard.replanCredits).toBe(3);
    expect(updatedBody.config.routes.standard.material_analyze[0].model).toBe(
      "qwen3.5-vl-next",
    );
    expect(JSON.stringify(updatedBody)).not.toContain(
      "inline-secret-should-be-redacted",
    );

    // Verify new pricing takes effect immediately on /v1/credits/quote
    const quoteRes = await fetch(`${baseUrl}/v1/credits/quote`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        tier: "standard",
        totalDurationSec: 180,
        operation: "roughcut",
      }),
    });
    const quote = (await quoteRes.json()) as CreditQuoteResponse;
    expect(quote.estimatedCredits).toBe(6); // 3 min * 2 credits/min

    // Verify new model route takes effect immediately on /v1/llm/complete-json
    const llmRes = await fetch(`${baseUrl}/v1/llm/complete-json`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        tier: "standard",
        taskType: "material_analyze",
        request: {
          systemText: "Analyze frames",
          parts: [{ type: "text", text: "frame 1" }],
        },
      }),
    });
    expect(llmRes.status).toBe(200);
    const llm = (await llmRes.json()) as LlmCompleteJsonResponse<{
      routedModel: string;
    }>;
    expect(llm.parsed?.routedModel).toBe("qwen3.5-vl-next");
    expect(llm.routeUsed.model).toBe("qwen3.5-vl-next");
    expect(calls[0].model).toBe("qwen3.5-vl-next");

    // Verify persisted config file exists
    expect(fs.existsSync(configPath)).toBe(true);
  });
});
