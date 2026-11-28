import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  AsyncConcurrencyPool,
  DASHSCOPE_DEFAULT_BASE_URL,
  ProviderAdapterError,
  ProviderAdapterRegistry,
  completeJsonWithAdapter,
  createDashScopeAdapter,
  createDefaultProviderRegistry,
  createLocalLlamaAdapter,
  createOpenAICompatAdapter,
  dashscopeAdapter,
  fetchWithTransientRetry,
  localLlamaAdapter,
  normalizeUsage,
  openaiCompatAdapter,
  runConcurrentBatch,
  setLocalLlamaSlotAcquirer,
  streamSSE,
  tryParseJsonFromText,
  tryRescueJsonFromReasoning,
  type AdapterRequest,
  type LocalLlamaSlot,
  type ModelProviderAdapter,
  type ProviderConfig,
} from "../electron/providers";

type RecordedRequest = {
  path: string;
  headers: IncomingMessage["headers"];
  body: Record<string, unknown>;
};

async function startMockServer(
  handler: (
    req: IncomingMessage,
    res: ServerResponse,
    parsedBody: Record<string, unknown>,
    index: number,
  ) => void | Promise<void>,
) {
  const requests: RecordedRequest[] = [];
  const server = createServer(async (req, res) => {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    const parsedBody = raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
    const index = requests.length;
    requests.push({
      path: req.url || "",
      headers: req.headers,
      body: parsedBody,
    });
    await handler(req, res, parsedBody, index);
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") {
    throw new Error("Mock server failed to bind TCP port");
  }

  return {
    baseUrl: `http://127.0.0.1:${address.port}`,
    requests,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      }),
  };
}

function sendChatSse(
  res: ServerResponse,
  options: {
    content?: string;
    reasoning?: string;
    model?: string;
    usage?: Record<string, unknown>;
    keepOpenAfterDone?: boolean;
  },
) {
  res.writeHead(200, { "content-type": "text/event-stream" });
  const chunks: string[] = [];
  if (options.reasoning) {
    chunks.push(
      `data: ${JSON.stringify({
        model: options.model || "mock-model",
        choices: [{ delta: { reasoning_content: options.reasoning } }],
      })}`,
    );
  }
  if (options.content !== undefined) {
    chunks.push(
      `data: ${JSON.stringify({
        model: options.model || "mock-model",
        choices: [{ delta: { content: options.content } }],
      })}`,
    );
  }
  if (options.usage) {
    chunks.push(
      `data: ${JSON.stringify({
        model: options.model || "mock-model",
        choices: [],
        usage: options.usage,
      })}`,
    );
  }
  chunks.push("data: [DONE]");
  const payload = `${chunks.join("\n\n")}\n\n`;
  if (options.keepOpenAfterDone) {
    res.write(payload);
  } else {
    res.end(payload);
  }
}

const SAMPLE_SCHEMA = {
  type: "json_schema" as const,
  name: "roughcut_segment",
  strict: true,
  schema: {
    type: "object",
    properties: {
      ok: { type: "boolean" },
    },
    required: ["ok"],
    additionalProperties: false,
  },
};

afterEach(() => {
  setLocalLlamaSlotAcquirer(null);
});

describe("ProviderAdapterRegistry & Extensibility", () => {
  it("resolves built-in adapters accurately by provider config", () => {
    const registry = createDefaultProviderRegistry();

    expect(
      registry.resolveAdapter({
        baseUrl: DASHSCOPE_DEFAULT_BASE_URL,
        apiKeyRef: "sk-ds",
      }).id,
    ).toBe("dashscope");

    expect(
      registry.resolveAdapter({
        baseUrl: "https://dashscope-intl.aliyuncs.com/compatible-mode/v1",
        apiKeyRef: "sk-ds-intl",
      }).id,
    ).toBe("dashscope");

    expect(
      registry.resolveAdapter({
        baseUrl: "https://relay.example.com/v1",
        apiKeyRef: "sk-relay",
      }).id,
    ).toBe("openai_compatible");

    expect(
      registry.resolveAdapter({
        source: "local_llama",
        model: "qwen3_5_9b_q4km",
      }).id,
    ).toBe("local_llama");
  });

  it("supports plugging in a new custom adapter with a single registerAdapter call", async () => {
    const registry = createDefaultProviderRegistry();

    const doubaoAdapter: ModelProviderAdapter = {
      id: "volcengine_doubao",
      label: "火山方舟 (Doubao)",
      priority: 25,
      matchProvider: (cfg) =>
        Boolean(cfg.baseUrl?.includes("ark.cn-beijing.volces.com")),
      getCapabilities: () => ({
        supportsDirectVideo: true,
        supportsVision: true,
        supportsJsonSchema: true,
        supportsThinkingControl: true,
        defaultContextSize: 256_000,
        recommendedConcurrency: 10,
      }),
      async completeJson<T>(_cfg: ProviderConfig, req: AdapterRequest) {
        return {
          parsed: { custom: true, model: req.model } as unknown as T,
          rawText: JSON.stringify({ custom: true, model: req.model }),
          reasoningText: "",
          parsedSource: "content",
          usage: { promptTokens: 10, completionTokens: 5, totalTokens: 15 },
          model: req.model,
          latencyMs: 1,
        };
      },
      getPreset: () => ({
        adapterId: "volcengine_doubao",
        label: "火山方舟 (Doubao)",
        description: "字节跳动豆包多模态接口",
        defaultBaseUrl: "https://ark.cn-beijing.volces.com/api/v3",
        defaultEndpointType: "openai_chat_completions",
        models: [],
      }),
    };

    registry.registerAdapter(doubaoAdapter);

    const cfg: ProviderConfig = {
      baseUrl: "https://ark.cn-beijing.volces.com/api/v3",
      apiKeyRef: "ark-key",
      model: "doubao-seed-2-0",
    };

    expect(registry.resolveAdapter(cfg).id).toBe("volcengine_doubao");
    expect(
      registry.listProviderPresets().some((p) => p.adapterId === "volcengine_doubao"),
    ).toBe(true);

    const res = await registry.completeJson<{ custom: boolean; model: string }>(
      cfg,
      {
        model: "doubao-seed-2-0",
        systemText: "Return JSON",
        parts: [{ type: "text", text: "hi" }],
      },
    );
    expect(res.parsed).toEqual({ custom: true, model: "doubao-seed-2-0" });
  });

  it("throws ADAPTER_NOT_FOUND when an explicit unknown adapterId is requested", () => {
    const registry = new ProviderAdapterRegistry([dashscopeAdapter]);
    expect(() =>
      registry.resolveAdapter({ adapterId: "nonexistent_adapter" }),
    ).toThrowError(ProviderAdapterError);

    try {
      registry.resolveAdapter({ adapterId: "nonexistent_adapter" });
    } catch (err) {
      expect((err as ProviderAdapterError).code).toBe("ADAPTER_NOT_FOUND");
    }
  });
});

describe("DashScope (阿里百炼) Adapter", () => {
  it("reports accurate capabilities, large context sizes (128K-1M), and high concurrency", () => {
    const vlFlash = dashscopeAdapter.getCapabilities("qwen3-vl-flash");
    expect(vlFlash).toMatchObject({
      supportsDirectVideo: true,
      supportsVision: true,
      supportsThinkingControl: true,
      defaultContextSize: 262_144,
    });
    expect(vlFlash.recommendedConcurrency).toBeGreaterThanOrEqual(8);

    const vlMaxDated = dashscopeAdapter.getCapabilities("qwen-vl-max-2025-04-08");
    expect(vlMaxDated.supportsDirectVideo).toBe(true);
    expect(vlMaxDated.defaultContextSize).toBe(131_072);

    const qwenPlus = dashscopeAdapter.getCapabilities("qwen-plus");
    expect(qwenPlus.supportsDirectVideo).toBe(false);
    expect(qwenPlus.defaultContextSize).toBe(1_000_000);
    expect(qwenPlus.recommendedConcurrency).toBeGreaterThanOrEqual(8);

    const qwen3Max = dashscopeAdapter.getCapabilities("qwen3-max");
    expect(qwen3Max.defaultContextSize).toBe(262_144);
    expect(qwen3Max.supportsThinkingControl).toBe(true);

    const preset = dashscopeAdapter.getPreset!();
    expect(preset.defaultBaseUrl).toBe(DASHSCOPE_DEFAULT_BASE_URL);
    expect(preset.models.length).toBeGreaterThanOrEqual(10);
  });

  it("formats native video_url + image_url parts and sends top-level enable_thinking=false by default", async () => {
    const server = await startMockServer((_req, res) => {
      sendChatSse(res, {
        content: '{"segments":[{"startSec":0,"endSec":12}]}',
        model: "qwen3-vl-flash-2025-10-15",
        usage: {
          prompt_tokens: 1200,
          completion_tokens: 80,
          total_tokens: 1280,
          prompt_tokens_details: { cached_tokens: 400 },
        },
      });
    });

    try {
      const adapter = createDashScopeAdapter({ retryBaseDelayMs: 1 });
      const response = await adapter.completeJson<{
        segments: Array<{ startSec: number; endSec: number }>;
      }>(
        {
          adapterId: "dashscope",
          baseUrl: server.baseUrl,
          apiKeyRef: "sk-dashscope-test",
          model: "qwen3-vl-flash",
        },
        {
          model: "qwen3-vl-flash",
          systemText: "Return JSON segments.",
          parts: [
            { type: "text", text: "Analyze this clip" },
            {
              type: "video_url",
              url: "data:video/mp4;base64,AAAA",
              fps: 1.5,
            },
            {
              type: "image_url",
              url: "data:image/jpeg;base64,BBBB",
              detail: "low",
            },
          ],
          seed: 42,
        },
      );

      expect(response.parsed).toEqual({
        segments: [{ startSec: 0, endSec: 12 }],
      });
      expect(response.parsedSource).toBe("content");
      expect(response.model).toBe("qwen3-vl-flash-2025-10-15");
      expect(response.usage).toEqual({
        promptTokens: 1200,
        completionTokens: 80,
        totalTokens: 1280,
        cacheReadTokens: 400,
      });

      expect(server.requests).toHaveLength(1);
      const sent = server.requests[0];
      expect(sent.path).toBe("/chat/completions");
      expect(sent.body.enable_thinking).toBe(false);
      expect(sent.body.seed).toBe(42);
      expect(sent.body).not.toHaveProperty("chat_template_kwargs");

      const messages = sent.body.messages as Array<{
        role: string;
        content: unknown;
      }>;
      expect(messages[1].content).toEqual([
        { type: "text", text: "Analyze this clip" },
        {
          type: "video_url",
          video_url: { url: "data:video/mp4;base64,AAAA" },
          fps: 1.5,
        },
        {
          type: "image_url",
          image_url: { url: "data:image/jpeg;base64,BBBB", detail: "low" },
        },
      ]);
    } finally {
      await server.close();
    }
  });

  it("sends top-level enable_thinking=true when explicitly requested and rescues JSON from reasoning_content", async () => {
    const server = await startMockServer((_req, res) => {
      sendChatSse(res, {
        content: "",
        reasoning:
          'Let me think... first draft {"bad": 1}. Final answer: {"ok": true, "note": "brace } inside string"}',
        model: "qwen3-max",
      });
    });

    try {
      const adapter = createDashScopeAdapter({ retryBaseDelayMs: 1 });
      const res = await adapter.completeJson<{ ok: boolean; note: string }>(
        {
          adapterId: "dashscope",
          baseUrl: server.baseUrl,
          apiKeyRef: "sk-ds",
        },
        {
          model: "qwen3-max",
          systemText: "Return JSON.",
          parts: [{ type: "text", text: "Plan" }],
          enableThinking: true,
        },
      );

      expect(server.requests[0].body.enable_thinking).toBe(true);
      expect(res.parsedSource).toBe("reasoning");
      expect(res.parsed).toEqual({ ok: true, note: "brace } inside string" });
    } finally {
      await server.close();
    }
  });

  it("rejects video_url on text-only DashScope models with UNSUPPORTED_VIDEO_INPUT", async () => {
    await expect(
      dashscopeAdapter.completeJson(
        {
          adapterId: "dashscope",
          baseUrl: "http://127.0.0.1:1",
          apiKeyRef: "sk-ds",
        },
        {
          model: "qwen-plus",
          systemText: "Return JSON",
          parts: [{ type: "video_url", url: "https://example.com/a.mp4" }],
        },
      ),
    ).rejects.toMatchObject({
      name: "ProviderAdapterError",
      code: "UNSUPPORTED_VIDEO_INPUT",
    });
  });
});

describe("OpenAI-Compatible Relay Adapter", () => {
  it("infers accurate context sizes for common relayed model families", () => {
    expect(
      openaiCompatAdapter.getCapabilities("gemini-2.5-flash").defaultContextSize,
    ).toBe(1_048_576);
    expect(
      openaiCompatAdapter.getCapabilities("anthropic/claude-sonnet-4-5")
        .defaultContextSize,
    ).toBe(200_000);
    expect(
      openaiCompatAdapter.getCapabilities("gpt-4.1-mini").defaultContextSize,
    ).toBe(1_047_576);
    expect(
      openaiCompatAdapter.getCapabilities("gpt-5").defaultContextSize,
    ).toBe(400_000);
    expect(
      openaiCompatAdapter.getCapabilities("gpt-4o").defaultContextSize,
    ).toBe(128_000);
    expect(
      openaiCompatAdapter.getCapabilities("qwen3-vl-plus").defaultContextSize,
    ).toBe(262_144);
    expect(
      openaiCompatAdapter.getCapabilities("deepseek-chat").defaultContextSize,
    ).toBe(128_000);
    expect(
      openaiCompatAdapter.getCapabilities("deepseek-coder").defaultContextSize,
    ).toBe(65_536);

    // Default relay does not claim direct video support
    expect(
      openaiCompatAdapter.getCapabilities("gpt-4o").supportsDirectVideo,
    ).toBe(false);
    expect(
      openaiCompatAdapter.getCapabilities("gemini-2.5-flash", {
        inputMode: "direct_video",
      }).supportsDirectVideo,
    ).toBe(true);
  });

  it("raises UNSUPPORTED_VIDEO_INPUT when video_url is sent to a relay without direct_video enabled", async () => {
    await expect(
      openaiCompatAdapter.completeJson(
        {
          baseUrl: "https://relay.example.com/v1",
          apiKeyRef: "sk-test",
        },
        {
          model: "gpt-4o",
          systemText: "Return JSON",
          parts: [{ type: "video_url", url: "data:video/mp4;base64,AAAA" }],
        },
      ),
    ).rejects.toMatchObject({
      name: "ProviderAdapterError",
      code: "UNSUPPORTED_VIDEO_INPUT",
    });
  });

  it("supports both /chat/completions and /responses endpoints", async () => {
    const server = await startMockServer((req, res) => {
      if (req.url === "/responses") {
        res.writeHead(200, { "content-type": "text/event-stream" });
        res.end(
          [
            'data: {"type":"response.output_text.delta","delta":"{\\"via\\":\\"responses\\"}"}',
            'data: {"type":"response.completed","response":{"model":"gpt-5-echo","usage":{"input_tokens":50,"output_tokens":12,"total_tokens":62,"cache_read_input_tokens":20}}}',
            "",
          ].join("\n\n"),
        );
        return;
      }
      sendChatSse(res, {
        content: '{"via":"chat"}',
        model: "gpt-4o-echo",
        usage: { prompt_tokens: 30, completion_tokens: 10, total_tokens: 40 },
      });
    });

    try {
      const adapter = createOpenAICompatAdapter({ retryBaseDelayMs: 1 });
      const chatRes = await adapter.completeJson<{ via: string }>(
        {
          baseUrl: server.baseUrl,
          apiKeyRef: "sk-test",
          endpointType: "openai_chat_completions",
        },
        {
          model: "gpt-4o",
          systemText: "Return JSON.",
          parts: [
            { type: "text", text: "Frame sheet" },
            { type: "image_url", url: "data:image/jpeg;base64,IMG1", detail: "high" },
          ],
          responseFormat: SAMPLE_SCHEMA,
        },
      );
      expect(chatRes.parsed).toEqual({ via: "chat" });
      expect(chatRes.model).toBe("gpt-4o-echo");
      expect(server.requests[0].path).toBe("/chat/completions");
      expect(server.requests[0].body.response_format).toEqual({
        type: "json_schema",
        json_schema: {
          name: "roughcut_segment",
          strict: true,
          schema: SAMPLE_SCHEMA.schema,
        },
      });

      const respRes = await adapter.completeJson<{ via: string }>(
        {
          baseUrl: server.baseUrl,
          apiKeyRef: "sk-test",
          endpointType: "openai_responses",
        },
        {
          model: "gpt-5",
          systemText: "Return JSON.",
          parts: [
            { type: "text", text: "Plan" },
            { type: "image_url", url: "data:image/jpeg;base64,IMG2" },
          ],
          responseFormat: SAMPLE_SCHEMA,
          seed: 7,
        },
      );
      expect(respRes.parsed).toEqual({ via: "responses" });
      expect(respRes.model).toBe("gpt-5-echo");
      expect(respRes.usage).toEqual({
        promptTokens: 50,
        completionTokens: 12,
        totalTokens: 62,
        cacheReadTokens: 20,
      });
      expect(server.requests[1].path).toBe("/responses");
      expect(server.requests[1].body.text).toEqual({
        format: SAMPLE_SCHEMA,
      });
      expect(server.requests[1].body.seed).toBe(7);
    } finally {
      await server.close();
    }
  });

  it("gracefully falls back from json_schema -> json_object -> plain JSON on HTTP 400", async () => {
    const server = await startMockServer((_req, res, body) => {
      const rf = body.response_format as { type?: string } | undefined;
      if (rf?.type === "json_schema") {
        res.writeHead(400, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: "json_schema not supported" }));
        return;
      }
      if (rf?.type === "json_object") {
        res.writeHead(400, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: "json_object not supported" }));
        return;
      }
      sendChatSse(res, { content: '```json\n{"ok": true}\n```' });
    });

    try {
      const adapter = createOpenAICompatAdapter({ retryBaseDelayMs: 1 });
      const res = await adapter.completeJson<{ ok: boolean }>(
        { baseUrl: server.baseUrl, apiKeyRef: "sk-relay" },
        {
          model: "claude-sonnet-4-5",
          systemText: "Return JSON.",
          parts: [{ type: "text", text: "Go" }],
          responseFormat: SAMPLE_SCHEMA,
        },
      );

      expect(res.parsed).toEqual({ ok: true });
      expect(server.requests).toHaveLength(3);
      expect(
        (server.requests[0].body.response_format as { type: string }).type,
      ).toBe("json_schema");
      expect(
        (server.requests[1].body.response_format as { type: string }).type,
      ).toBe("json_object");
      expect(server.requests[2].body).not.toHaveProperty("response_format");
    } finally {
      await server.close();
    }
  });
});

describe("Local llama.cpp Adapter", () => {
  it("acquires & releases slot, enforces concurrency=1, and sends chat_template_kwargs.enable_thinking", async () => {
    const server = await startMockServer((_req, res) => {
      sendChatSse(res, {
        content: '{"local": true}',
        model: "qwen3_5_9b_q4km",
      });
    });

    const releaseSpy = vi.fn();
    const acquireSpy = vi.fn(
      async (modelKey: string): Promise<LocalLlamaSlot> => ({
        modelKey,
        model: modelKey,
        baseUrl: server.baseUrl,
        apiKey: "local-secret",
        contextSize: 32_768,
        release: releaseSpy,
      }),
    );

    try {
      setLocalLlamaSlotAcquirer(acquireSpy);
      expect(
        localLlamaAdapter.getCapabilities("qwen3_5_9b_q4km")
          .recommendedConcurrency,
      ).toBe(1);

      const res = await completeJsonWithAdapter<{ local: boolean }>(
        {
          source: "local_llama",
          model: "qwen3_5_9b_q4km",
        },
        {
          model: "qwen3_5_9b_q4km",
          systemText: "Return JSON.",
          parts: [{ type: "text", text: "Hello local" }],
        },
      );

      expect(res.parsed).toEqual({ local: true });
      expect(acquireSpy).toHaveBeenCalledTimes(1);
      expect(releaseSpy).toHaveBeenCalledTimes(1);
      expect(server.requests[0].body.chat_template_kwargs).toEqual({
        enable_thinking: false,
      });
    } finally {
      await server.close();
    }
  });

  it("releases acquired slot even when the HTTP request fails", async () => {
    const server = await startMockServer((_req, res) => {
      res.writeHead(500);
      res.end("boom");
    });

    const releaseSpy = vi.fn();
    const adapter = createLocalLlamaAdapter({
      retryBaseDelayMs: 1,
      maxRetryAttempts: 1,
      slotAcquirer: async (modelKey) => ({
        model: modelKey,
        baseUrl: server.baseUrl,
        apiKey: "local",
        release: releaseSpy,
      }),
    });

    try {
      await expect(
        adapter.completeJson(
          { source: "local_llama", model: "qwen3_5_9b_q4km" },
          {
            model: "qwen3_5_9b_q4km",
            systemText: "Return JSON.",
            parts: [{ type: "text", text: "Fail" }],
          },
        ),
      ).rejects.toMatchObject({ code: "HTTP_ERROR", status: 500 });
      expect(releaseSpy).toHaveBeenCalledTimes(1);
    } finally {
      await server.close();
    }
  });
});

describe("HTTP Utils: Timeout, Retry, SSE [DONE] Cancel, JSON & Concurrency Pool", () => {
  it("enforces per-request timeout so hung gateways never block forever", async () => {
    const openResponses: ServerResponse[] = [];
    const server = await startMockServer((_req, res) => {
      // Never reply — simulate hung gateway
      openResponses.push(res);
    });

    try {
      const adapter = createOpenAICompatAdapter({
        retryBaseDelayMs: 1,
        maxRetryAttempts: 3,
      });
      await expect(
        adapter.completeJson(
          { baseUrl: server.baseUrl, apiKeyRef: "sk-test" },
          {
            model: "gpt-4o",
            systemText: "Return JSON",
            parts: [{ type: "text", text: "Hang" }],
            timeoutMs: 80,
          },
        ),
      ).rejects.toMatchObject({
        name: "ProviderAdapterError",
        code: "TIMEOUT",
      });
      // Timeout must NOT trigger additional retry attempts
      expect(server.requests).toHaveLength(1);
    } finally {
      for (const r of openResponses) {
        r.destroy();
      }
      await server.close();
    }
  });

  it("retries transient 429 and 502 responses up to maxAttempts with exponential backoff", async () => {
    const server = await startMockServer((_req, res, _body, index) => {
      if (index === 0) {
        res.writeHead(429);
        res.end("rate limited");
        return;
      }
      if (index === 1) {
        res.writeHead(502);
        res.end("bad gateway");
        return;
      }
      sendChatSse(res, { content: '{"attempt": 3}' });
    });

    try {
      const response = await fetchWithTransientRetry(
        `${server.baseUrl}/chat/completions`,
        { method: "POST", body: "{}" },
        { maxAttempts: 3, baseDelayMs: 5 },
      );
      expect(response.ok).toBe(true);
      expect(server.requests).toHaveLength(3);
    } finally {
      await server.close();
    }
  });

  it("does not retry non-transient 401 errors", async () => {
    const server = await startMockServer((_req, res) => {
      res.writeHead(401);
      res.end("invalid api key");
    });

    try {
      await expect(
        fetchWithTransientRetry(
          `${server.baseUrl}/chat/completions`,
          { method: "POST", body: "{}" },
          { maxAttempts: 3, baseDelayMs: 5 },
        ),
      ).rejects.toMatchObject({
        code: "HTTP_ERROR",
        status: 401,
      });
      expect(server.requests).toHaveLength(1);
    } finally {
      await server.close();
    }
  });

  it("cancels SSE stream reader immediately on [DONE] even when gateway keeps connection alive", async () => {
    const encoder = new TextEncoder();
    let cancelled = false;
    const mockResponse = {
      body: new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(
            encoder.encode(
              [
                'data: {"choices":[{"delta":{"content":"{\\"done\\":true}"}}]}',
                "data: [DONE]",
                "",
              ].join("\n"),
            ),
          );
          // Intentionally never call controller.close()
        },
        cancel() {
          cancelled = true;
        },
      }),
    };

    const events: Array<Record<string, unknown>> = [];
    await streamSSE(mockResponse, (ev) => events.push(ev));

    expect(events).toHaveLength(1);
    expect(cancelled).toBe(true);
  });

  it("enforces AsyncConcurrencyPool concurrency limits, preserves map order, and honors AbortSignal", async () => {
    const pool = new AsyncConcurrencyPool({ concurrency: 3 });
    let active = 0;
    let maxActive = 0;

    const inputs = [0, 1, 2, 3, 4, 5, 6, 7];
    const results = await pool.map(inputs, async (n) => {
      active += 1;
      maxActive = Math.max(maxActive, active);
      await new Promise((r) => setTimeout(r, 15 - (n % 3) * 3));
      active -= 1;
      return n * 10;
    });

    expect(maxActive).toBeLessThanOrEqual(3);
    expect(maxActive).toBe(3);
    expect(results).toEqual([0, 10, 20, 30, 40, 50, 60, 70]);

    // AbortSignal cancels queued tasks cleanly
    const abortController = new AbortController();
    const serialPool = new AsyncConcurrencyPool(1);
    const first = serialPool.run(async () => {
      await new Promise((r) => setTimeout(r, 30));
      return "first";
    });
    const queued = serialPool.run(
      async () => "should-not-run",
      abortController.signal,
    );
    abortController.abort();

    await expect(queued).rejects.toMatchObject({ code: "ABORTED" });
    expect(await first).toBe("first");
  });

  it("derives batch concurrency from resolved adapter in runConcurrentBatch", async () => {
    let active = 0;
    let maxActive = 0;
    const output = await runConcurrentBatch(
      [1, 2, 3, 4],
      async (n) => {
        active += 1;
        maxActive = Math.max(maxActive, active);
        await new Promise((r) => setTimeout(r, 10));
        active -= 1;
        return n * 2;
      },
      {
        config: { source: "local_llama", model: "qwen3_5_9b_q4km" },
      },
    );
    // local_llama has recommendedConcurrency = 1
    expect(maxActive).toBe(1);
    expect(output).toEqual([2, 4, 6, 8]);
  });

  it("parses fenced JSON, rescues reasoning JSON, and normalizes usage", () => {
    expect(tryParseJsonFromText('```json\n{"a":1}\n```')).toEqual({ a: 1 });
    expect(
      tryRescueJsonFromReasoning('thinking... {"draft":1} final: {"answer":"ok"}'),
    ).toEqual({ answer: "ok" });
    expect(
      normalizeUsage({
        input_tokens: 100,
        output_tokens: 25,
        cache_read_input_tokens: 40,
        cache_creation_input_tokens: 10,
      }),
    ).toEqual({
      promptTokens: 100,
      completionTokens: 25,
      totalTokens: 125,
      cacheReadTokens: 40,
      cacheCreationTokens: 10,
    });
  });
});
