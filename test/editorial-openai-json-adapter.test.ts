import { describe, expect, it, vi } from "vitest";
import {
  createEditorialOpenAIJsonAdapter,
  type EditorialOpenAIJsonCompletion,
  type EditorialOpenAIJsonTelemetry,
  type EditorialOpenAIModelEchoPolicy,
  type EditorialOpenAIJsonStageConfig,
} from "../electron/editorial/editorial-openai-json-adapter";
import type {
  EditorialDevJsonGenerationRequest,
  EditorialDevJsonStage,
} from "../electron/editorial/editorial-dev-executor";

function stageConfig(
  stage: EditorialDevJsonStage,
  endpointType:
    | "openai_chat_completions"
    | "openai_responses" = "openai_chat_completions",
  modelEchoPolicy?: EditorialOpenAIModelEchoPolicy,
): EditorialOpenAIJsonStageConfig {
  return {
    identity: {
      provider: `${stage}-provider`,
      model: `${stage}-model`,
      revision: `${stage}-revision`,
    },
    provider: {
      baseUrl: `https://${stage}.invalid/v1`,
      apiKeyRef: `${stage}-secret`,
      model: `${stage}-model`,
      endpointType,
      contextSize: 8_192,
    },
    ...(modelEchoPolicy ? { modelEchoPolicy } : {}),
  };
}

function allStages(
  overrides: Partial<Record<
    EditorialDevJsonStage,
    EditorialOpenAIJsonStageConfig
  >> = {},
) {
  return {
    curator: overrides.curator ?? stageConfig("curator"),
    planner: overrides.planner ?? stageConfig("planner"),
    critic: overrides.critic ?? stageConfig("critic"),
  };
}

function request(
  stage: EditorialDevJsonStage = "curator",
  overrides: Partial<EditorialDevJsonGenerationRequest> = {},
): EditorialDevJsonGenerationRequest {
  const schema = {
    type: "object",
    properties: { ok: { type: "boolean" } },
    required: ["ok"],
    additionalProperties: false,
  };
  return {
    stage,
    seed: 0xffff_ffff,
    identity: {
      provider: `${stage}-provider`,
      model: `${stage}-model`,
      revision: `${stage}-revision`,
    },
    systemText: `system:${stage}`,
    userText: `user:${stage}`,
    responseSchema: schema,
    responseFormat: {
      type: "json_schema",
      name: `editorial_dev_${stage}`,
      strict: false,
      schema,
    },
    sampling: { temperature: 0.125 },
    promptDigestSha256: "a".repeat(64),
    inputDigestSha256: "b".repeat(64),
    ...overrides,
  };
}

describe("editorial OpenAI JSON adapter", () => {
  it("forwards the exact supported request fields and returns parsed JSON only", async () => {
    const controller = new AbortController();
    const completion = vi.fn<EditorialOpenAIJsonCompletion>(
      async () => ({
        parsed: { ok: true },
        model: "curator-model",
        usage: {
          promptTokens: 65,
          completionTokens: 34,
          totalTokens: 99,
        },
        raw: "{\"ok\":true}",
        reasoning: "private chain of thought",
      }),
    );
    const adapter = createEditorialOpenAIJsonAdapter({
      stages: allStages(),
      completion,
    });
    const input = request("curator", { signal: controller.signal });

    const output = await adapter.generateJson(input);

    expect(output).toEqual({
      parsed: { ok: true },
      serverReportedModel: {
        status: "available",
        source: "response.model",
        model: "curator-model",
      },
    });
    expect(output).not.toHaveProperty("usage");
    expect(output).not.toHaveProperty("raw");
    expect(output).not.toHaveProperty("reasoning");
    expect(Object.isFrozen(output)).toBe(true);
    expect(Object.isFrozen(output.parsed)).toBe(true);
    expect(Object.isFrozen(output.serverReportedModel)).toBe(true);
    expect(JSON.stringify(output)).not.toMatch(
      /raw|reasoning|curator-secret/,
    );
    expect(completion).toHaveBeenCalledOnce();
    expect(completion.mock.calls[0]).toEqual([
      expect.objectContaining({
        baseUrl: "https://curator.invalid/v1",
        apiKeyRef: "curator-secret",
        model: "curator-model",
        endpointType: "openai_chat_completions",
        contextSize: 8_192,
      }),
      {
        systemText: "system:curator",
        userText: "user:curator",
        temperature: 0.125,
        seed: 0xffff_ffff,
        responseFormat: input.responseFormat,
        signal: controller.signal,
      },
    ]);
  });

  it("preserves chat/responses endpoint routing while forwarding identical JSON parameters", async () => {
    const completion = vi.fn<EditorialOpenAIJsonCompletion>(
      async (provider) => ({
        parsed: { ok: true },
        model: provider.model,
      }),
    );
    const adapter = createEditorialOpenAIJsonAdapter({
      stages: allStages({
        planner: stageConfig("planner", "openai_responses"),
      }),
      completion,
    });

    await adapter.generateJson(request("curator"));
    const plannerRequest = request("planner", {
      seed: 17,
      sampling: { temperature: 0 },
    });
    await adapter.generateJson(plannerRequest);

    expect(completion.mock.calls.map(([provider, options]) => ({
      endpointType: provider.endpointType,
      options,
    }))).toEqual([
      {
        endpointType: "openai_chat_completions",
        options: expect.objectContaining({
          seed: 0xffff_ffff,
          temperature: 0.125,
          responseFormat: expect.objectContaining({
            name: "editorial_dev_curator",
          }),
        }),
      },
      {
        endpointType: "openai_responses",
        options: {
          systemText: "system:planner",
          userText: "user:planner",
          temperature: 0,
          seed: 17,
          responseFormat: plannerRequest.responseFormat,
          signal: undefined,
        },
      },
    ]);
  });

  it("freezes a stage provider and identity at construction", async () => {
    const curator = stageConfig("curator");
    const completion = vi.fn<EditorialOpenAIJsonCompletion>(
      async (provider) => ({
        parsed: { baseUrl: provider.baseUrl },
        model: provider.model,
      }),
    );
    const adapter = createEditorialOpenAIJsonAdapter({
      stages: allStages({ curator }),
      completion,
    });

    curator.provider.baseUrl = "https://drift.invalid/v1";
    curator.provider.model = "drift-model";
    curator.identity.model = "drift-model";

    await expect(adapter.generateJson(request("curator"))).resolves.toEqual({
      parsed: { baseUrl: "https://curator.invalid/v1" },
      serverReportedModel: {
        status: "available",
        source: "response.model",
        model: "curator-model",
      },
    });
    expect(completion.mock.calls[0][0]).toMatchObject({
      baseUrl: "https://curator.invalid/v1",
      model: "curator-model",
    });
    expect(Object.isFrozen(completion.mock.calls[0][0])).toBe(true);
  });

  it.each([
    ["provider", { provider: "other-provider" }],
    ["model", { model: "other-model" }],
    ["revision", { revision: "other-revision" }],
  ])("rejects request %s drift before completion", async (_field, drift) => {
    const completion = vi.fn<EditorialOpenAIJsonCompletion>();
    const adapter = createEditorialOpenAIJsonAdapter({
      stages: allStages(),
      completion,
    });
    const input = request("curator");
    input.identity = { ...input.identity, ...drift };

    await expect(adapter.generateJson(input)).rejects.toThrow(
      "identity does not match",
    );
    expect(completion).not.toHaveBeenCalled();
  });

  it("rejects server model drift and permits only an explicit frozen revision policy", async () => {
    const drifting = vi.fn<EditorialOpenAIJsonCompletion>(
      async () => ({ parsed: { ok: true }, model: "curator-revision" }),
    );
    const modelOnly = createEditorialOpenAIJsonAdapter({
      stages: allStages(),
      completion: drifting,
    });
    await expect(modelOnly.generateJson(request())).rejects.toThrow(
      "model identity drifted",
    );

    const modelOrRevision = createEditorialOpenAIJsonAdapter({
      stages: allStages({
        curator: stageConfig(
          "curator",
          "openai_chat_completions",
          "require_exact_model_or_operator_revision",
        ),
      }),
      completion: drifting,
    });
    await expect(modelOrRevision.generateJson(request())).resolves.toEqual({
      parsed: { ok: true },
      serverReportedModel: {
        status: "available",
        source: "response.model",
        model: "curator-revision",
      },
    });
  });

  it.each([
    ["omitted", {}],
    ["null", { model: null }],
    ["undefined", { model: undefined }],
  ])("rejects a %s server model echo by default", async (
    _label,
    modelResult,
  ) => {
    const withoutEcho = createEditorialOpenAIJsonAdapter({
      stages: allStages(),
      completion: async () => ({ parsed: { ok: true }, ...modelResult }),
    });
    await expect(withoutEcho.generateJson(request())).rejects.toThrow(
      "model identity echo is required",
    );
  });

  it.each([42, "", " curator-model ", "curator-MODEL"])(
    "rejects a malformed or non-exact server model echo: %s",
    async (model) => {
      const malformedEcho = createEditorialOpenAIJsonAdapter({
        stages: allStages(),
        completion: async () => ({ parsed: { ok: true }, model }),
      });
      await expect(malformedEcho.generateJson(request())).rejects.toThrow(
        /invalid model identity|identity drifted/,
      );
    },
  );

  it("allows missing echo only under the explicit non-formal compatibility policy", async () => {
    const compatibilityStages = allStages({
      curator: stageConfig(
        "curator",
        "openai_chat_completions",
        "allow_missing_model_echo_for_non_formal_compatibility",
      ),
    });
    const withoutEcho = createEditorialOpenAIJsonAdapter({
      stages: compatibilityStages,
      completion: async () => ({ parsed: { ok: true } }),
    });
    await expect(withoutEcho.generateJson(request())).resolves.toEqual({
      parsed: { ok: true },
      serverReportedModel: {
        status: "unavailable",
        source: "response.model",
        reason: "response_model_missing",
      },
    });

    const driftingEcho = createEditorialOpenAIJsonAdapter({
      stages: compatibilityStages,
      completion: async () => ({
        parsed: { ok: true },
        model: "other-model",
      }),
    });
    await expect(driftingEcho.generateJson(request())).rejects.toThrow(
      "identity drifted",
    );
  });

  it("emits frozen, sanitized telemetry with normalized usage and elapsed time", async () => {
    const readings = [10, 22.5];
    const now = vi.fn(() => readings.shift() as number);
    const onTelemetry = vi.fn((
      _telemetry: Readonly<EditorialOpenAIJsonTelemetry>,
    ) => undefined);
    const adapter = createEditorialOpenAIJsonAdapter({
      stages: allStages(),
      completion: async () => ({
        parsed: { ok: true },
        model: "curator-model",
        usage: {
          promptTokens: 10,
          completionTokens: 5,
          totalTokens: 15,
          cacheReadTokens: 3,
          cacheCreationTokens: 2,
        },
        raw: "raw-secret",
        reasoning: "reasoning-secret",
        parsedSource: "reasoning",
      }),
      onTelemetry,
      now,
    });

    await expect(adapter.generateJson(request())).resolves.toEqual({
      parsed: { ok: true },
      serverReportedModel: {
        status: "available",
        source: "response.model",
        model: "curator-model",
      },
    });

    expect(now).toHaveBeenCalledTimes(2);
    expect(onTelemetry).toHaveBeenCalledOnce();
    const telemetry = onTelemetry.mock.calls[0][0];
    expect(telemetry).toEqual({
      stage: "curator",
      identity: {
        provider: "curator-provider",
        model: "curator-model",
        revision: "curator-revision",
      },
      elapsedMs: 12.5,
      usage: {
        status: "available",
        promptTokens: 10,
        completionTokens: 5,
        totalTokens: 15,
        cacheReadTokens: 3,
        cacheCreationTokens: 2,
      },
    });
    expect(Reflect.ownKeys(telemetry).sort()).toEqual([
      "elapsedMs",
      "identity",
      "stage",
      "usage",
    ]);
    expect(Object.isFrozen(telemetry)).toBe(true);
    expect(Object.isFrozen(telemetry.identity)).toBe(true);
    expect(Object.isFrozen(telemetry.usage)).toBe(true);
    expect(JSON.stringify(telemetry)).not.toMatch(
      /curator-secret|raw-secret|reasoning-secret|apiKeyRef|raw|reasoning/,
    );
  });

  it.each([
    ["omitted", {}],
    ["null", { usage: null }],
  ])("emits explicit unavailable usage when completion usage is %s", async (
    _label,
    usageResult,
  ) => {
    const onTelemetry = vi.fn((
      _telemetry: Readonly<EditorialOpenAIJsonTelemetry>,
    ) => undefined);
    const adapter = createEditorialOpenAIJsonAdapter({
      stages: allStages(),
      completion: async () => ({
        parsed: { ok: true },
        model: "curator-model",
        ...usageResult,
      }),
      onTelemetry,
      now: (() => {
        const readings = [1, 2];
        return () => readings.shift() as number;
      })(),
    });

    await adapter.generateJson(request());

    expect(onTelemetry.mock.calls[0][0].usage).toEqual({
      status: "unavailable",
      reason: "completion_did_not_report_usage",
    });
  });

  it.each([
    [
      "negative count",
      { promptTokens: -1, completionTokens: 1, totalTokens: 0 },
    ],
    [
      "fractional count",
      { promptTokens: 1.5, completionTokens: 1, totalTokens: 2.5 },
    ],
    [
      "unsafe count",
      {
        promptTokens: Number.MAX_SAFE_INTEGER + 1,
        completionTokens: 0,
        totalTokens: Number.MAX_SAFE_INTEGER + 1,
      },
    ],
    [
      "inconsistent total",
      { promptTokens: 2, completionTokens: 3, totalTokens: 6 },
    ],
    [
      "cache read beyond prompt",
      {
        promptTokens: 2,
        completionTokens: 3,
        totalTokens: 5,
        cacheReadTokens: 3,
      },
    ],
    [
      "cache creation beyond prompt",
      {
        promptTokens: 2,
        completionTokens: 3,
        totalTokens: 5,
        cacheCreationTokens: 3,
      },
    ],
    [
      "raw provider keys",
      { prompt_tokens: 2, completion_tokens: 3, total_tokens: 5 },
    ],
    [
      "unknown key",
      {
        promptTokens: 2,
        completionTokens: 3,
        totalTokens: 5,
        billedTokens: 5,
      },
    ],
    ["non-object", "five tokens"],
  ])("fails closed on malformed usage: %s", async (_label, usage) => {
    const onTelemetry = vi.fn();
    const adapter = createEditorialOpenAIJsonAdapter({
      stages: allStages(),
      completion: async () => ({
        parsed: { ok: true },
        model: "curator-model",
        usage,
      }),
      onTelemetry,
    });

    await expect(adapter.generateJson(request())).rejects.toThrow(/usage/i);
    expect(onTelemetry).not.toHaveBeenCalled();
  });

  it.each([Number.NaN, Number.POSITIVE_INFINITY, -1])(
    "fails before completion when the initial clock reading is %s",
    async (reading) => {
      const completion = vi.fn<EditorialOpenAIJsonCompletion>();
      const adapter = createEditorialOpenAIJsonAdapter({
        stages: allStages(),
        completion,
        now: () => reading,
      });

      await expect(adapter.generateJson(request())).rejects.toThrow(
        "finite non-negative",
      );
      expect(completion).not.toHaveBeenCalled();
    },
  );

  it("fails when the injected clock moves backward", async () => {
    const readings = [5, 4];
    const onTelemetry = vi.fn();
    const adapter = createEditorialOpenAIJsonAdapter({
      stages: allStages(),
      completion: async () => ({
        parsed: { ok: true },
        model: "curator-model",
      }),
      onTelemetry,
      now: () => readings.shift() as number,
    });

    await expect(adapter.generateJson(request())).rejects.toThrow(
      "non-monotonic",
    );
    expect(onTelemetry).not.toHaveBeenCalled();
  });

  it("fails the call when the telemetry callback fails", async () => {
    const adapter = createEditorialOpenAIJsonAdapter({
      stages: allStages(),
      completion: async () => ({
        parsed: { ok: true },
        model: "curator-model",
      }),
      onTelemetry: async () => {
        throw new Error("telemetry sink failed");
      },
    });

    await expect(adapter.generateJson(request())).rejects.toThrow(
      "telemetry sink failed",
    );
  });

  it.each([
    { temperature: 0, top_p: 1 },
    { top_p: 1 },
    { seed: 7 },
    {},
  ])("rejects unsupported or implicit sampling %#", async (sampling) => {
    const completion = vi.fn<EditorialOpenAIJsonCompletion>();
    const adapter = createEditorialOpenAIJsonAdapter({
      stages: allStages(),
      completion,
    });
    await expect(adapter.generateJson(request("curator", {
      sampling,
    }))).rejects.toThrow(/sampling/);
    expect(completion).not.toHaveBeenCalled();
  });

  it.each([-0.1, 2.1, Number.NaN, Number.POSITIVE_INFINITY, "0"])(
    "rejects invalid temperature %s",
    async (temperature) => {
      const adapter = createEditorialOpenAIJsonAdapter({
        stages: allStages(),
        completion: vi.fn<EditorialOpenAIJsonCompletion>(),
      });
      await expect(adapter.generateJson(request("curator", {
        sampling: { temperature },
      }))).rejects.toThrow("temperature must be between 0 and 2");
    },
  );

  it.each([-1, 1.5, 0x1_0000_0000, Number.NaN])(
    "rejects non-uint32 seed %s before completion",
    async (seed) => {
      const completion = vi.fn<EditorialOpenAIJsonCompletion>();
      const adapter = createEditorialOpenAIJsonAdapter({
        stages: allStages(),
        completion,
      });
      await expect(adapter.generateJson(request("curator", {
        seed,
      }))).rejects.toThrow("integer between 0 and 4294967295");
      expect(completion).not.toHaveBeenCalled();
    },
  );

  it("rejects mismatched response schema bindings before completion", async () => {
    const completion = vi.fn<EditorialOpenAIJsonCompletion>();
    const adapter = createEditorialOpenAIJsonAdapter({
      stages: allStages(),
      completion,
    });
    await expect(adapter.generateJson(request("curator", {
      responseSchema: { type: "array" },
    }))).rejects.toThrow("exactly bind");
    expect(completion).not.toHaveBeenCalled();
  });

  it.each([
    ["null", null],
    ["array", [{ ok: true }]],
    ["undefined field", { ok: undefined }],
    ["non-finite number", { ok: Number.NaN }],
    ["non-plain object", Object.create({ inherited: true })],
  ])("rejects parsed output that is not a strict JSON object: %s", async (
    _label,
    parsed,
  ) => {
    const adapter = createEditorialOpenAIJsonAdapter({
      stages: allStages(),
      completion: async () => ({ parsed, model: "curator-model" }),
    });
    await expect(adapter.generateJson(request())).rejects.toThrow(
      /parsed JSON object|non-JSON|non-finite|non-plain/,
    );
  });

  it("rejects cyclic parsed output without exposing completion content", async () => {
    const parsed: Record<string, unknown> = {};
    parsed.self = parsed;
    const adapter = createEditorialOpenAIJsonAdapter({
      stages: allStages(),
      completion: async () => ({ parsed, model: "curator-model" }),
    });
    await expect(adapter.generateJson(request())).rejects.toThrow("cycle");
  });

  it("forwards AbortSignal and fails before or after an ignored abort", async () => {
    const alreadyAborted = new AbortController();
    alreadyAborted.abort();
    const neverCalled = vi.fn<EditorialOpenAIJsonCompletion>();
    const first = createEditorialOpenAIJsonAdapter({
      stages: allStages(),
      completion: neverCalled,
    });
    await expect(first.generateJson(request("curator", {
      signal: alreadyAborted.signal,
    }))).rejects.toMatchObject({ name: "AbortError" });
    expect(neverCalled).not.toHaveBeenCalled();

    const during = new AbortController();
    const completion = vi.fn<EditorialOpenAIJsonCompletion>(
      async (_provider, options) => {
        expect(options.signal).toBe(during.signal);
        during.abort();
        return { parsed: { ok: true }, model: "curator-model" };
      },
    );
    const second = createEditorialOpenAIJsonAdapter({
      stages: allStages(),
      completion,
    });
    await expect(second.generateJson(request("curator", {
      signal: during.signal,
    }))).rejects.toMatchObject({ name: "AbortError" });
  });

  it("fails construction on provider/model mismatch or incomplete stage maps", () => {
    const mismatched = stageConfig("curator");
    mismatched.provider.model = "not-the-frozen-model";
    expect(() => createEditorialOpenAIJsonAdapter({
      stages: allStages({ curator: mismatched }),
    })).toThrow("does not match");

    expect(() => createEditorialOpenAIJsonAdapter({
      stages: {
        curator: stageConfig("curator"),
        planner: stageConfig("planner"),
      } as ReturnType<typeof allStages>,
    })).toThrow("exactly curator, planner, and critic");
  });

  it("keeps adapter options and stage policy configuration exact", () => {
    expect(() => createEditorialOpenAIJsonAdapter({
      stages: allStages(),
      unknown: true,
    } as Parameters<typeof createEditorialOpenAIJsonAdapter>[0])).toThrow(
      "unsupported fields",
    );
    expect(() => createEditorialOpenAIJsonAdapter({
      stages: allStages(),
      onTelemetry: undefined,
    })).toThrow("unsupported fields");
    expect(() => createEditorialOpenAIJsonAdapter({
      stages: allStages(),
      now: undefined,
    })).toThrow("unsupported fields");
    expect(() => createEditorialOpenAIJsonAdapter({
      stages: allStages(),
      onTelemetry: "callback",
    } as unknown as Parameters<
      typeof createEditorialOpenAIJsonAdapter
    >[0])).toThrow("onTelemetry must be a function");
    expect(() => createEditorialOpenAIJsonAdapter({
      stages: allStages(),
      now: 0,
    } as unknown as Parameters<
      typeof createEditorialOpenAIJsonAdapter
    >[0])).toThrow("now must be a function");

    const explicitUndefinedPolicy = stageConfig("curator");
    Object.defineProperty(explicitUndefinedPolicy, "modelEchoPolicy", {
      configurable: true,
      enumerable: true,
      value: undefined,
      writable: true,
    });
    expect(() => createEditorialOpenAIJsonAdapter({
      stages: allStages({ curator: explicitUndefinedPolicy }),
    })).toThrow("unsupported configuration fields");

    expect(() => createEditorialOpenAIJsonAdapter({
      stages: allStages({
        curator: stageConfig(
          "curator",
          "openai_chat_completions",
          "model_or_revision" as EditorialOpenAIModelEchoPolicy,
        ),
      }),
    })).toThrow("modelEchoPolicy is not supported");
  });
});
