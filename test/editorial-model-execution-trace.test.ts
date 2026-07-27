import { describe, expect, it } from "vitest";
import {
  createEditorialModelExecutionTrace,
  digestEditorialMediaContentBindingsForExecution,
  recomputeEditorialModelExecutionDigest,
  recomputeEditorialModelExecutionOutputDigest,
  validateEditorialModelExecutionTrace,
} from "../electron/editorial/editorial-model-execution-trace";
import type {
  EditorialModelExecutionStage,
} from "../src/types";

const SHA_A = "a".repeat(64);
const SHA_B = "b".repeat(64);
const SHA_C = "c".repeat(64);

function upstreamBindings(
  stage: EditorialModelExecutionStage,
): Record<string, string> {
  if (stage === "curator") {
    return {
      evidenceBundleDigestSha256: SHA_A,
      mediaContentBindingsDigestSha256: SHA_B,
    };
  }
  if (stage === "planner") {
    return {
      evidenceBundleDigestSha256: SHA_A,
      inventoryDigestSha256: SHA_B,
      curatorOutputDigestSha256: SHA_C,
    };
  }
  return {
    editScriptSha256: SHA_A,
    inventoryDigestSha256: SHA_B,
    plannerOutputDigestSha256: SHA_C,
  };
}

function create(
  stage: EditorialModelExecutionStage = "curator",
  parsedOutput: unknown = {
    nested: { z: true, a: -0 },
    items: [1, "two"],
  },
) {
  return createEditorialModelExecutionTrace({
    stage,
    seed: 0xffff_ffff,
    operatorDeclaredIdentity: {
      provider: `${stage}-provider`,
      model: `${stage}-model`,
      revision: `${stage}-operator-revision`,
    },
    serverReportedModel: {
      status: "available",
      source: "response.model",
      model: `${stage}-model`,
    },
    upstreamBindings: upstreamBindings(stage),
    promptDigestSha256: SHA_A,
    inputDigestSha256: SHA_B,
    parsedOutput,
  });
}

describe("editorial model execution trace v1", () => {
  it("canonicalizes media binding order and changes the digest on byte-identity drift", () => {
    const first = digestEditorialMediaContentBindingsForExecution({
      materialB: SHA_B,
      materialA: SHA_A,
    });
    const reordered =
      digestEditorialMediaContentBindingsForExecution({
        materialA: SHA_A,
        materialB: SHA_B,
      });
    const drifted = digestEditorialMediaContentBindingsForExecution({
      materialA: SHA_A,
      materialB: SHA_C,
    });

    expect(first).toMatch(/^[a-f0-9]{64}$/);
    expect(reordered).toBe(first);
    expect(drifted).not.toBe(first);
    expect(() =>
      digestEditorialMediaContentBindingsForExecution({})
    ).toThrow("must not be empty");
    expect(() =>
      digestEditorialMediaContentBindingsForExecution({
        materialA: SHA_A.toUpperCase(),
      })
    ).toThrow("lowercase SHA-256");
  });

  it.each(["curator", "planner", "critic"] as const)(
    "creates and validates a fully bound %s trace",
    (stage) => {
      const trace = create(stage);

      expect(trace).toMatchObject({
        schemaVersion: "clipiq.editorial-model-execution-trace/v1",
        stage,
        seed: 0xffff_ffff,
        upstreamBindings: upstreamBindings(stage),
        serverReportedModel: {
          status: "available",
          source: "response.model",
          model: `${stage}-model`,
        },
      });
      expect(trace.outputDigestSha256).toBe(
        recomputeEditorialModelExecutionOutputDigest(
          stage,
          trace.parsedOutput,
        ),
      );
      const { executionDigestSha256: _digest, ...execution } = trace;
      expect(trace.executionDigestSha256).toBe(
        recomputeEditorialModelExecutionDigest(execution),
      );
      expect(validateEditorialModelExecutionTrace(trace, {
        stage,
        seed: 0xffff_ffff,
        operatorDeclaredIdentity: {
          provider: `${stage}-provider`,
          model: `${stage}-model`,
          revision: `${stage}-operator-revision`,
        },
        upstreamBindings: upstreamBindings(stage),
        parsedOutput: {
          items: [1, "two"],
          nested: { a: 0, z: true },
        },
      })).toEqual(trace);
    },
  );

  it("returns a canonical, independent, deeply frozen output snapshot", () => {
    const source = {
      z: [{ b: 2, a: 1 }],
      a: -0,
    };
    const trace = create("curator", source);
    source.z[0].a = 99;

    expect(trace.parsedOutput).toEqual({
      a: 0,
      z: [{ a: 1, b: 2 }],
    });
    expect(Object.isFrozen(trace)).toBe(true);
    expect(Object.isFrozen(trace.operatorDeclaredIdentity)).toBe(true);
    expect(Object.isFrozen(trace.serverReportedModel)).toBe(true);
    expect(Object.isFrozen(trace.upstreamBindings)).toBe(true);
    expect(Object.isFrozen(trace.parsedOutput)).toBe(true);
    expect(Object.isFrozen(
      (trace.parsedOutput as { z: unknown[] }).z,
    )).toBe(true);
    expect(Object.isFrozen(
      (trace.parsedOutput as { z: Array<Record<string, unknown>> }).z[0],
    )).toBe(true);
  });

  it("preserves reserved JSON keys as own data instead of invoking prototype setters", () => {
    const parsed = JSON.parse(
      "{\"ok\":true,\"__proto__\":\"hidden\"}",
    ) as Record<string, unknown>;
    const trace = create("curator", parsed);
    const output = trace.parsedOutput as Record<string, unknown>;

    expect(Object.getPrototypeOf(output)).toBe(Object.prototype);
    expect(Object.prototype.hasOwnProperty.call(output, "__proto__"))
      .toBe(true);
    expect(output.__proto__).toBe("hidden");
    expect(
      recomputeEditorialModelExecutionOutputDigest(
        "curator",
        output,
      ),
    ).toBe(trace.outputDigestSha256);
  });

  it("fails closed on output and execution digest tampering", () => {
    const trace = create();
    const outputTamper = {
      ...structuredClone(trace),
      outputDigestSha256: "d".repeat(64),
    };
    expect(() =>
      validateEditorialModelExecutionTrace(outputTamper)
    ).toThrow("outputDigestSha256");

    const executionTamper = {
      ...structuredClone(trace),
      executionDigestSha256: "e".repeat(64),
    };
    expect(() =>
      validateEditorialModelExecutionTrace(executionTamper)
    ).toThrow("executionDigestSha256");

    const bindingTamper = structuredClone(trace);
    bindingTamper.upstreamBindings.evidenceBundleDigestSha256 =
      "f".repeat(64);
    expect(() =>
      validateEditorialModelExecutionTrace(bindingTamper)
    ).toThrow("executionDigestSha256");
  });

  it("rejects unknown or missing stage-specific bindings and trace fields", () => {
    expect(() => createEditorialModelExecutionTrace({
      stage: "curator",
      seed: 1,
      operatorDeclaredIdentity: {
        provider: "provider",
        model: "model",
        revision: "revision",
      },
      serverReportedModel: {
        status: "available",
        source: "response.model",
        model: "model",
      },
      upstreamBindings: {
        evidenceBundleDigestSha256: SHA_A,
        unexpectedDigestSha256: SHA_B,
      },
      promptDigestSha256: SHA_A,
      inputDigestSha256: SHA_B,
      parsedOutput: { ok: true },
    })).toThrow("upstreamBindings");

    const unknown = {
      ...structuredClone(create()),
      rawResponse: "must-not-enter-trace",
    };
    expect(() =>
      validateEditorialModelExecutionTrace(unknown)
    ).toThrow("must contain exactly");
  });

  it.each([
    ["accessor", () => {
      const value: Record<string, unknown> = {};
      Object.defineProperty(value, "secret", {
        enumerable: true,
        get: () => "invoked",
      });
      return value;
    }],
    ["symbol", () => {
      const value: Record<PropertyKey, unknown> = { ok: true };
      value[Symbol("secret")] = true;
      return value;
    }],
    ["sparse array", () => {
      const value = new Array(2);
      value[1] = "present";
      return value;
    }],
    ["cycle", () => {
      const value: Record<string, unknown> = {};
      value.self = value;
      return value;
    }],
    ["non-finite", () => ({ value: Number.POSITIVE_INFINITY })],
  ])("rejects non-canonical parsed output: %s", (_label, value) => {
    expect(() => create("curator", value())).toThrow(
      /enumerable JSON data|symbol|dense|cycle|non-finite/,
    );
  });

  it("supports an explicit unsigned unavailable report for non-formal traces", () => {
    const available = create();
    const trace = createEditorialModelExecutionTrace({
      stage: "curator",
      seed: available.seed,
      operatorDeclaredIdentity: available.operatorDeclaredIdentity,
      serverReportedModel: {
        status: "unavailable",
        source: "response.model",
        reason: "response_model_missing",
      },
      upstreamBindings: available.upstreamBindings,
      promptDigestSha256: available.promptDigestSha256,
      inputDigestSha256: available.inputDigestSha256,
      parsedOutput: available.parsedOutput,
    });

    expect(trace.serverReportedModel.status).toBe("unavailable");
  });

  it("rejects expected identity, digest, and parsed-output drift", () => {
    const trace = create();
    expect(() => validateEditorialModelExecutionTrace(trace, {
      seed: 7,
    })).toThrow("seed does not match");
    expect(() => validateEditorialModelExecutionTrace(trace, {
      outputDigestSha256: "f".repeat(64),
    })).toThrow("outputDigestSha256 does not match expected");
    expect(() => validateEditorialModelExecutionTrace(trace, {
      parsedOutput: { different: true },
    })).toThrow("parsedOutput does not match expected");
  });
});
