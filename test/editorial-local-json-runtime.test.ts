import { createRequire } from "node:module";
import { describe, expect, it, vi } from "vitest";
import {
  EDITORIAL_LOCAL_JSON_RUNTIME_SCHEMA,
  createEditorialLocalJsonRuntimeAdapter,
  createEditorialLocalJsonRuntimeDescriptor,
  editorialLocalJsonRuntimeDescriptorDigest,
  parseEditorialLocalJsonRuntimeDescriptor,
  type EditorialLocalJsonLlamaManager,
  type EditorialLocalJsonRuntimeDescriptorPayload,
} from "../electron/editorial/editorial-local-json-runtime";
import type {
  EditorialDevJsonGenerationRequest,
  EditorialDevJsonStage,
} from "../electron/editorial/editorial-dev-executor";
import type {
  EditorialOpenAIJsonCompletion,
  EditorialOpenAIJsonTelemetry,
} from "../electron/editorial/editorial-openai-json-adapter";

const STAGES = ["curator", "planner", "critic"] as const;
const MODEL_KEYS: Record<EditorialDevJsonStage, string> = {
  curator: "local-curator",
  planner: "local-planner",
  critic: "local-critic",
};
const CONTEXT_SIZES: Record<EditorialDevJsonStage, number> = {
  curator: 8_192,
  planner: 16_384,
  critic: 32_768,
};

function payload(): EditorialLocalJsonRuntimeDescriptorPayload {
  return {
    schemaVersion: EDITORIAL_LOCAL_JSON_RUNTIME_SCHEMA,
    runtime: "llama-manager",
    endpointType: "openai_chat_completions",
    stages: {
      curator: {
        identity: {
          provider: "local_llama",
          model: MODEL_KEYS.curator,
          revision: "manifest-sha-curator",
        },
        modelKey: MODEL_KEYS.curator,
        contextSize: CONTEXT_SIZES.curator,
      },
      planner: {
        identity: {
          provider: "local_llama",
          model: MODEL_KEYS.planner,
          revision: "manifest-sha-planner",
        },
        modelKey: MODEL_KEYS.planner,
        contextSize: CONTEXT_SIZES.planner,
      },
      critic: {
        identity: {
          provider: "local_llama",
          model: MODEL_KEYS.critic,
          revision: "manifest-sha-critic",
        },
        modelKey: MODEL_KEYS.critic,
        contextSize: CONTEXT_SIZES.critic,
      },
    },
  };
}

function request(
  stage: EditorialDevJsonStage,
  overrides: Partial<EditorialDevJsonGenerationRequest> = {},
): EditorialDevJsonGenerationRequest {
  const schema = {
    type: "object",
    properties: { stage: { type: "string" } },
    required: ["stage"],
    additionalProperties: false,
  };
  return {
    stage,
    seed: 17,
    identity: { ...payload().stages[stage].identity },
    systemText: `system:${stage}`,
    userText: `user:${stage}`,
    responseSchema: schema,
    responseFormat: {
      type: "json_schema",
      name: `editorial_${stage}`,
      strict: false,
      schema,
    },
    sampling: { temperature: 0 },
    promptDigestSha256: "a".repeat(64),
    inputDigestSha256: "b".repeat(64),
    ...overrides,
  };
}

function slot(
  stage: EditorialDevJsonStage,
  release: () => void | Promise<void>,
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    modelKey: MODEL_KEYS[stage],
    model: MODEL_KEYS[stage],
    baseUrl: `http://127.0.0.1:${9_000 + STAGES.indexOf(stage)}/v1`,
    apiKey: `ephemeral-${stage}-secret`,
    contextSize: CONTEXT_SIZES[stage],
    release,
    ...overrides,
  };
}

describe("editorial local JSON runtime", () => {
  it("binds all three stages to exact llama-manager slots and releases each call", async () => {
    const released: EditorialDevJsonStage[] = [];
    const manager: EditorialLocalJsonLlamaManager = {
      acquire: vi.fn(async (modelKey, options) => {
        const stage = STAGES.find(
          (candidate) => MODEL_KEYS[candidate] === modelKey,
        );
        if (!stage) throw new Error("unexpected model");
        expect(options).toEqual({ signal: undefined });
        return slot(stage, () => {
          released.push(stage);
        });
      }),
    };
    const completion = vi.fn<EditorialOpenAIJsonCompletion>(
      async (provider, options) => {
        expect(provider).not.toHaveProperty("source");
        expect(provider).not.toHaveProperty("_preacquired");
        expect(options.signal).toBeUndefined();
        return {
          parsed: { stage: provider.model.replace("local-", "") },
          model: provider.model,
          usage: {
            promptTokens: 2,
            completionTokens: 1,
            totalTokens: 3,
          },
        };
      },
    );
    const telemetry: EditorialOpenAIJsonTelemetry[] = [];
    let now = 0;
    const descriptor = createEditorialLocalJsonRuntimeDescriptor(payload());
    const beforeFirstAcquire = vi.fn(async (signal?: AbortSignal) => {
      expect(signal).toBeUndefined();
      expect(manager.acquire).not.toHaveBeenCalled();
    });
    const adapter = createEditorialLocalJsonRuntimeAdapter(descriptor, {
      expectedDescriptorDigestSha256:
        descriptor.descriptorDigestSha256,
      manager,
      completion,
      beforeFirstAcquire,
      onTelemetry(value) {
        telemetry.push(value);
      },
      now: () => ++now,
    });

    for (const stage of STAGES) {
      await expect(adapter.generateJson(request(stage))).resolves.toEqual({
        parsed: { stage },
        serverReportedModel: {
          status: "available",
          source: "response.model",
          model: MODEL_KEYS[stage],
        },
      });
    }

    expect(manager.acquire).toHaveBeenCalledTimes(3);
    expect(beforeFirstAcquire).toHaveBeenCalledOnce();
    expect(
      vi.mocked(manager.acquire).mock.calls.map(([modelKey]) => modelKey),
    ).toEqual(STAGES.map((stage) => MODEL_KEYS[stage]));
    expect(completion).toHaveBeenCalledTimes(3);
    expect(completion.mock.calls.map(([provider]) => ({
      baseUrl: provider.baseUrl,
      model: provider.model,
      contextSize: provider.contextSize,
      endpointType: provider.endpointType,
    }))).toEqual(STAGES.map((stage, index) => ({
      baseUrl: `http://127.0.0.1:${9_000 + index}/v1`,
      model: MODEL_KEYS[stage],
      contextSize: CONTEXT_SIZES[stage],
      endpointType: "openai_chat_completions",
    })));
    expect(released).toEqual(STAGES);
    expect(telemetry.map((item) => item.stage)).toEqual(STAGES);
    expect(JSON.stringify(telemetry)).not.toMatch(
      /ephemeral-|apiKey|baseUrl/,
    );
    expect(JSON.stringify(descriptor)).not.toMatch(
      /ephemeral-|apiKey|baseUrl|https?:\/\//,
    );
  });

  it("does not acquire a manager slot while creating an adapter", () => {
    const manager: EditorialLocalJsonLlamaManager = {
      acquire: vi.fn(async () => {
        throw new Error("must not run");
      }),
    };

    const adapter = createEditorialLocalJsonRuntimeAdapter(
      createEditorialLocalJsonRuntimeDescriptor(payload()),
      {
        manager,
        completion: vi.fn(),
      },
    );

    expect(adapter).toHaveProperty("generateJson");
    expect(manager.acquire).not.toHaveBeenCalled();
  });

  it("memoizes a failed first-acquire barrier and never acquires a slot", async () => {
    const manager: EditorialLocalJsonLlamaManager = {
      acquire: vi.fn(),
    };
    const beforeFirstAcquire = vi.fn(async () => {
      throw new Error("source identity drifted");
    });
    const adapter = createEditorialLocalJsonRuntimeAdapter(
      createEditorialLocalJsonRuntimeDescriptor(payload()),
      {
        manager,
        completion: vi.fn(),
        beforeFirstAcquire,
      },
    );

    await expect(adapter.generateJson(request("curator"))).rejects.toThrow(
      /pre-acquire barrier failed/,
    );
    await expect(adapter.generateJson(request("planner"))).rejects.toThrow(
      /pre-acquire barrier failed/,
    );
    expect(beforeFirstAcquire).toHaveBeenCalledOnce();
    expect(manager.acquire).not.toHaveBeenCalled();
  });

  it("keeps the default manager and completion client lazy at construction", () => {
    const runtimeRequire = createRequire(import.meta.url);
    const managerPath = runtimeRequire.resolve(
      "../electron/llama-manager.cjs",
    );
    const clientPath = runtimeRequire.resolve(
      "../electron/openai-client.cjs",
    );
    delete runtimeRequire.cache[managerPath];
    delete runtimeRequire.cache[clientPath];

    const adapter = createEditorialLocalJsonRuntimeAdapter(
      createEditorialLocalJsonRuntimeDescriptor(payload()),
    );

    expect(adapter).toHaveProperty("generateJson");
    expect(runtimeRequire.cache[managerPath]).toBeUndefined();
    expect(runtimeRequire.cache[clientPath]).toBeUndefined();
  });

  it("propagates the AbortSignal and releases after an in-flight abort", async () => {
    const controller = new AbortController();
    const release = vi.fn();
    const manager: EditorialLocalJsonLlamaManager = {
      acquire: vi.fn(async (_modelKey, options) => {
        expect(options.signal).toBe(controller.signal);
        return slot("curator", release);
      }),
    };
    const completion = vi.fn<EditorialOpenAIJsonCompletion>(
      async (_provider, options) => {
        expect(options.signal).toBe(controller.signal);
        controller.abort();
        throw new Error("ephemeral-curator-secret");
      },
    );
    const adapter = createEditorialLocalJsonRuntimeAdapter(
      createEditorialLocalJsonRuntimeDescriptor(payload()),
      { manager, completion },
    );

    const error = await adapter.generateJson(request("curator", {
      signal: controller.signal,
    })).catch((cause: unknown) => cause);

    expect(error).toBeInstanceOf(Error);
    expect((error as Error).name).toBe("AbortError");
    expect((error as Error).message).not.toContain(
      "ephemeral-curator-secret",
    );
    expect(release).toHaveBeenCalledOnce();
  });

  it("always releases on completion errors and sanitizes secret-bearing failures", async () => {
    const release = vi.fn();
    const manager: EditorialLocalJsonLlamaManager = {
      acquire: vi.fn(async () => slot("planner", release)),
    };
    const adapter = createEditorialLocalJsonRuntimeAdapter(
      createEditorialLocalJsonRuntimeDescriptor(payload()),
      {
        manager,
        completion: vi.fn(async () => {
          throw new Error("ephemeral-planner-secret");
        }),
      },
    );

    const error = await adapter.generateJson(request("planner"))
      .catch((cause: unknown) => cause);

    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toBe(
      "Editorial local JSON completion failed.",
    );
    expect((error as Error).message).not.toContain(
      "ephemeral-planner-secret",
    );
    expect(release).toHaveBeenCalledOnce();
  });

  it("releases invalid slots and rejects remote, drifting, or augmented slot data", async () => {
    const descriptor = createEditorialLocalJsonRuntimeDescriptor(payload());
    const invalidOverrides: Record<string, unknown>[] = [
      { baseUrl: "https://127.0.0.1:9000/v1" },
      { baseUrl: "http://example.com:9000/v1" },
      { baseUrl: "http://127.0.0.1:9000/v1?remote=1" },
      { model: MODEL_KEYS.planner },
      { modelKey: MODEL_KEYS.planner },
      { contextSize: String(CONTEXT_SIZES.curator) },
      { contextSize: CONTEXT_SIZES.curator + 1 },
      { remoteEndpoint: "https://example.com/v1" },
    ];

    for (const overrides of invalidOverrides) {
      const release = vi.fn();
      const manager: EditorialLocalJsonLlamaManager = {
        acquire: vi.fn(async () => slot("curator", release, overrides)),
      };
      const adapter = createEditorialLocalJsonRuntimeAdapter(descriptor, {
        manager,
        completion: vi.fn(),
      });

      await expect(adapter.generateJson(request("curator"))).rejects.toThrow();
      expect(release).toHaveBeenCalledOnce();
    }
  });

  it("rejects accessor, symbol, and non-plain slots without invoking accessors", async () => {
    const descriptor = createEditorialLocalJsonRuntimeDescriptor(payload());
    let accessorCalled = false;
    const accessorRelease = vi.fn();
    const accessorSlot = slot("critic", accessorRelease);
    Object.defineProperty(accessorSlot, "baseUrl", {
      configurable: true,
      enumerable: true,
      get() {
        accessorCalled = true;
        return "http://127.0.0.1:9000/v1";
      },
    });
    const symbolRelease = vi.fn();
    const symbolSlot = slot("critic", symbolRelease);
    Object.defineProperty(symbolSlot, Symbol("secret"), {
      enumerable: true,
      value: "not-json",
    });
    const prototypeRelease = vi.fn();
    const prototypeSlot = Object.assign(
      Object.create({ inherited: true }),
      slot("critic", prototypeRelease),
    );

    for (const [invalidSlot, release] of [
      [accessorSlot, accessorRelease],
      [symbolSlot, symbolRelease],
      [prototypeSlot, prototypeRelease],
    ] as const) {
      const adapter = createEditorialLocalJsonRuntimeAdapter(descriptor, {
        manager: {
          acquire: vi.fn(async () => invalidSlot),
        },
        completion: vi.fn(),
      });
      await expect(adapter.generateJson(request("critic"))).rejects.toThrow();
      expect(release).toHaveBeenCalledOnce();
    }
    expect(accessorCalled).toBe(false);
  });

  it("does not let a release failure replace a primary validation failure", async () => {
    const manager: EditorialLocalJsonLlamaManager = {
      acquire: vi.fn(async () => slot("curator", () => {
        throw new Error("ephemeral-curator-secret");
      }, {
        baseUrl: "https://remote.invalid/v1",
      })),
    };
    const adapter = createEditorialLocalJsonRuntimeAdapter(
      createEditorialLocalJsonRuntimeDescriptor(payload()),
      { manager, completion: vi.fn() },
    );

    const error = await adapter.generateJson(request("curator"))
      .catch((cause: unknown) => cause);

    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toMatch(/loopback/);
    expect((error as Error).message).not.toContain(
      "ephemeral-curator-secret",
    );
  });

  it("computes a canonical descriptor digest and enforces embedded and external pins", () => {
    const original = payload();
    const reordered = {
      stages: {
        critic: {
          contextSize: original.stages.critic.contextSize,
          modelKey: original.stages.critic.modelKey,
          identity: {
            revision: original.stages.critic.identity.revision,
            model: original.stages.critic.identity.model,
            provider: original.stages.critic.identity.provider,
          },
        },
        planner: original.stages.planner,
        curator: original.stages.curator,
      },
      endpointType: original.endpointType,
      runtime: original.runtime,
      schemaVersion: original.schemaVersion,
    };
    const descriptor = createEditorialLocalJsonRuntimeDescriptor(original);

    expect(editorialLocalJsonRuntimeDescriptorDigest(reordered)).toBe(
      descriptor.descriptorDigestSha256,
    );
    expect(parseEditorialLocalJsonRuntimeDescriptor(descriptor)).toEqual(
      descriptor,
    );
    expect(Object.isFrozen(descriptor)).toBe(true);
    expect(Object.isFrozen(descriptor.stages.curator.identity)).toBe(true);

    expect(() => parseEditorialLocalJsonRuntimeDescriptor({
      ...descriptor,
      descriptorDigestSha256: "f".repeat(64),
    })).toThrow(/digest/);
    expect(() => createEditorialLocalJsonRuntimeAdapter(descriptor, {
      expectedDescriptorDigestSha256: "e".repeat(64),
    })).toThrow(/expected digest/);
  });

  it("fails closed on descriptor secrets, unknown keys, accessors, prototypes, symbols, and numeric strings", () => {
    const cases: unknown[] = [
      { ...payload(), apiKey: "forbidden" },
      { ...payload(), baseUrl: "http://127.0.0.1:9000/v1" },
      {
        ...payload(),
        stages: {
          ...payload().stages,
          curator: {
            ...payload().stages.curator,
            endpoint: "https://example.com/v1",
          },
        },
      },
      {
        ...payload(),
        stages: {
          ...payload().stages,
          curator: {
            ...payload().stages.curator,
            contextSize: "8192",
          },
        },
      },
      {
        ...payload(),
        stages: {
          ...payload().stages,
          curator: {
            ...payload().stages.curator,
            modelKey: 7,
          },
        },
      },
      Object.assign(Object.create({ inherited: true }), payload()),
    ];

    const accessorPayload = payload() as unknown as Record<string, unknown>;
    let accessorCalled = false;
    Object.defineProperty(accessorPayload, "runtime", {
      configurable: true,
      enumerable: true,
      get() {
        accessorCalled = true;
        return "llama-manager";
      },
    });
    cases.push(accessorPayload);

    const symbolPayload = payload() as unknown as Record<PropertyKey, unknown>;
    symbolPayload[Symbol("secret")] = "forbidden";
    cases.push(symbolPayload);

    for (const invalid of cases) {
      expect(() => createEditorialLocalJsonRuntimeDescriptor(invalid))
        .toThrow();
    }
    expect(accessorCalled).toBe(false);

    const descriptor = createEditorialLocalJsonRuntimeDescriptor(payload());
    expect(() => parseEditorialLocalJsonRuntimeDescriptor({
      ...descriptor,
      descriptorDigestSha256:
        descriptor.descriptorDigestSha256.toUpperCase(),
    })).toThrow(/lowercase SHA-256/);
  });

  it("rejects identity drift before manager acquisition", async () => {
    const manager: EditorialLocalJsonLlamaManager = {
      acquire: vi.fn(),
    };
    const adapter = createEditorialLocalJsonRuntimeAdapter(
      createEditorialLocalJsonRuntimeDescriptor(payload()),
      { manager, completion: vi.fn() },
    );

    await expect(adapter.generateJson(request("planner", {
      identity: {
        ...payload().stages.planner.identity,
        revision: "different-revision",
      },
    }))).rejects.toThrow(/frozen provider binding/);
    expect(manager.acquire).not.toHaveBeenCalled();
  });
});
