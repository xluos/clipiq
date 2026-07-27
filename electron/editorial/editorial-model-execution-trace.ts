import { createHash } from "node:crypto";
import type {
  EditorialModelExecutionStage,
  EditorialModelExecutionTraceV1,
  EditorialOperatorDeclaredModelIdentity,
  EditorialServerReportedModel,
} from "../../src/types";

export const EDITORIAL_MODEL_EXECUTION_TRACE_SCHEMA =
  "clipiq.editorial-model-execution-trace/v1" as const;

const OUTPUT_DIGEST_DOMAIN =
  "clipiq/editorial-model-execution-output/v1";
const EXECUTION_DIGEST_DOMAIN =
  "clipiq/editorial-model-execution-trace/v1";
const MEDIA_CONTENT_BINDINGS_DIGEST_DOMAIN =
  "clipiq/editorial-dev/media-content-bindings/v1";
const UINT32_MAX = 0xffff_ffff;
const SHA256_PATTERN = /^[a-f0-9]{64}$/;
const STAGES = new Set<EditorialModelExecutionStage>([
  "curator",
  "planner",
  "critic",
]);
const UPSTREAM_KEYS: Record<
  EditorialModelExecutionStage,
  readonly string[]
> = {
  curator: [
    "evidenceBundleDigestSha256",
    "mediaContentBindingsDigestSha256",
  ],
  planner: [
    "evidenceBundleDigestSha256",
    "inventoryDigestSha256",
    "curatorOutputDigestSha256",
  ],
  critic: [
    "editScriptSha256",
    "inventoryDigestSha256",
    "plannerOutputDigestSha256",
  ],
};

export type CreateEditorialModelExecutionTraceInput = {
  stage: EditorialModelExecutionStage;
  seed: number;
  operatorDeclaredIdentity: EditorialOperatorDeclaredModelIdentity;
  serverReportedModel: EditorialServerReportedModel;
  upstreamBindings: Record<string, string>;
  promptDigestSha256: string;
  inputDigestSha256: string;
  parsedOutput: unknown;
};

export type ExpectedEditorialModelExecutionTrace = {
  stage?: EditorialModelExecutionStage;
  seed?: number;
  operatorDeclaredIdentity?: EditorialOperatorDeclaredModelIdentity;
  serverReportedModel?: EditorialServerReportedModel;
  upstreamBindings?: Record<string, string>;
  promptDigestSha256?: string;
  inputDigestSha256?: string;
  outputDigestSha256?: string;
  parsedOutput?: unknown;
  executionDigestSha256?: string;
};

function strictJsonSnapshot(
  value: unknown,
  label: string,
  ancestors = new WeakSet<object>(),
): unknown {
  if (
    value === null
    || typeof value === "string"
    || typeof value === "boolean"
  ) {
    return value;
  }
  if (typeof value === "number") {
    if (!Number.isFinite(value)) {
      throw new TypeError(`${label} contains a non-finite number.`);
    }
    return Object.is(value, -0) ? 0 : value;
  }
  if (!value || typeof value !== "object") {
    throw new TypeError(`${label} contains a non-JSON value.`);
  }
  if (ancestors.has(value)) {
    throw new TypeError(`${label} contains a cycle.`);
  }
  ancestors.add(value);
  try {
    if (Array.isArray(value)) {
      const ownKeys = Reflect.ownKeys(value);
      for (let index = 0; index < value.length; index += 1) {
        const descriptor = Object.getOwnPropertyDescriptor(
          value,
          String(index),
        );
        if (
          !descriptor
          || !descriptor.enumerable
          || !Object.prototype.hasOwnProperty.call(descriptor, "value")
        ) {
          throw new TypeError(
            `${label}[${index}] must be dense enumerable JSON data.`,
          );
        }
      }
      for (const key of ownKeys) {
        if (key === "length") continue;
        if (
          typeof key === "string"
          && /^(0|[1-9]\d*)$/.test(key)
          && Number(key) < value.length
        ) {
          continue;
        }
        throw new TypeError(
          `${label} contains an unsupported array property.`,
        );
      }
      const result: unknown[] = [];
      for (let index = 0; index < value.length; index += 1) {
        const descriptor = Object.getOwnPropertyDescriptor(
          value,
          String(index),
        )!;
        result.push(
          strictJsonSnapshot(
            descriptor.value,
            `${label}[${index}]`,
            ancestors,
          ),
        );
      }
      return result;
    }
    if (Object.getPrototypeOf(value) !== Object.prototype) {
      throw new TypeError(`${label} must contain plain JSON objects only.`);
    }
    const result: Record<string, unknown> = {};
    const stringKeys: string[] = [];
    for (const key of Reflect.ownKeys(value)) {
      if (typeof key !== "string") {
        throw new TypeError(`${label} contains a symbol property.`);
      }
      const descriptor = Object.getOwnPropertyDescriptor(value, key);
      if (
        !descriptor
        || !descriptor.enumerable
        || !Object.prototype.hasOwnProperty.call(descriptor, "value")
      ) {
        throw new TypeError(
          `${label}.${key} must be enumerable JSON data.`,
        );
      }
      stringKeys.push(key);
    }
    for (const key of stringKeys.sort()) {
      const descriptor = Object.getOwnPropertyDescriptor(value, key)!;
      Object.defineProperty(result, key, {
        value: strictJsonSnapshot(
        descriptor.value,
        `${label}.${key}`,
        ancestors,
        ),
        enumerable: true,
        writable: true,
        configurable: true,
      });
    }
    return result;
  } finally {
    ancestors.delete(value);
  }
}

function deepFreeze<T>(value: T): Readonly<T> {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const key of Reflect.ownKeys(value)) {
      deepFreeze((value as Record<PropertyKey, unknown>)[key]);
    }
  }
  return value;
}

function assertExactKeys(
  value: Record<string, unknown>,
  expected: readonly string[],
  label: string,
): void {
  const actual = Object.keys(value).sort();
  if (
    actual.length !== expected.length
    || actual.some((key, index) => key !== [...expected].sort()[index])
  ) {
    throw new TypeError(
      `${label} must contain exactly ${[...expected].sort().join(", ")}.`,
    );
  }
}

function strictString(value: unknown, label: string): string {
  if (typeof value !== "string" || !value.trim() || value !== value.trim()) {
    throw new TypeError(`${label} must be a trimmed non-empty string.`);
  }
  return value;
}

function strictSha256(value: unknown, label: string): string {
  const digest = strictString(value, label);
  if (!SHA256_PATTERN.test(digest)) {
    throw new TypeError(`${label} must be a lowercase SHA-256 digest.`);
  }
  return digest;
}

function strictStage(
  value: unknown,
  label: string,
): EditorialModelExecutionStage {
  if (!STAGES.has(value as EditorialModelExecutionStage)) {
    throw new TypeError(`${label} is not a supported execution stage.`);
  }
  return value as EditorialModelExecutionStage;
}

function strictSeed(value: unknown, label: string): number {
  if (
    typeof value !== "number"
    || !Number.isSafeInteger(value)
    || value < 0
    || value > UINT32_MAX
  ) {
    throw new TypeError(`${label} must be a uint32 integer.`);
  }
  return value;
}

function normalizeOperatorIdentity(
  value: unknown,
  label: string,
): EditorialOperatorDeclaredModelIdentity {
  const snapshot = strictJsonSnapshot(value, label);
  if (!snapshot || typeof snapshot !== "object" || Array.isArray(snapshot)) {
    throw new TypeError(`${label} must be a plain object.`);
  }
  const record = snapshot as Record<string, unknown>;
  assertExactKeys(
    record,
    ["provider", "model", "revision"],
    label,
  );
  return {
    provider: strictString(record.provider, `${label}.provider`),
    model: strictString(record.model, `${label}.model`),
    revision: strictString(record.revision, `${label}.revision`),
  };
}

function normalizeServerReportedModel(
  value: unknown,
  label: string,
): EditorialServerReportedModel {
  const snapshot = strictJsonSnapshot(value, label);
  if (!snapshot || typeof snapshot !== "object" || Array.isArray(snapshot)) {
    throw new TypeError(`${label} must be a plain object.`);
  }
  const record = snapshot as Record<string, unknown>;
  if (record.status === "available") {
    assertExactKeys(record, ["status", "source", "model"], label);
    if (record.source !== "response.model") {
      throw new TypeError(`${label}.source must be response.model.`);
    }
    return {
      status: "available",
      source: "response.model",
      model: strictString(record.model, `${label}.model`),
    };
  }
  if (record.status === "unavailable") {
    assertExactKeys(record, ["status", "source", "reason"], label);
    if (record.source !== "response.model") {
      throw new TypeError(`${label}.source must be response.model.`);
    }
    if (record.reason !== "response_model_missing") {
      throw new TypeError(
        `${label}.reason must be response_model_missing.`,
      );
    }
    return {
      status: "unavailable",
      source: "response.model",
      reason: "response_model_missing",
    };
  }
  throw new TypeError(`${label}.status is not supported.`);
}

function normalizeUpstreamBindings(
  stage: EditorialModelExecutionStage,
  value: unknown,
  label: string,
): Record<string, string> {
  const snapshot = strictJsonSnapshot(value, label);
  if (!snapshot || typeof snapshot !== "object" || Array.isArray(snapshot)) {
    throw new TypeError(`${label} must be a plain object.`);
  }
  const record = snapshot as Record<string, unknown>;
  assertExactKeys(record, UPSTREAM_KEYS[stage], label);
  return Object.fromEntries(
    UPSTREAM_KEYS[stage]
      .map((key) => [
        key,
        strictSha256(record[key], `${label}.${key}`),
      ])
      .sort(([left], [right]) => left.localeCompare(right)),
  );
}

function canonicalSnapshotJson(value: unknown, label: string): string {
  return JSON.stringify(strictJsonSnapshot(value, label));
}

export function canonicalizeEditorialModelParsedOutput(
  value: unknown,
): Readonly<unknown> {
  return deepFreeze(
    strictJsonSnapshot(value, "parsed model output"),
  );
}

export function recomputeEditorialModelExecutionOutputDigest(
  stage: EditorialModelExecutionStage,
  parsedOutput: unknown,
): string {
  const normalizedStage = strictStage(stage, "stage");
  const canonicalOutput = canonicalSnapshotJson(
    parsedOutput,
    "parsed model output",
  );
  return createHash("sha256")
    .update(`${OUTPUT_DIGEST_DOMAIN}\n`, "utf8")
    .update(`${normalizedStage}\n`, "utf8")
    .update(canonicalOutput, "utf8")
    .digest("hex");
}

export function digestEditorialMediaContentBindingsForExecution(
  bindings: Record<string, string>,
): string {
  const snapshot = strictJsonSnapshot(
    bindings,
    "media content bindings",
  );
  if (!snapshot || typeof snapshot !== "object" || Array.isArray(snapshot)) {
    throw new TypeError("media content bindings must be a plain object.");
  }
  const record = snapshot as Record<string, unknown>;
  const keys = Object.keys(record).sort();
  if (keys.length === 0) {
    throw new TypeError("media content bindings must not be empty.");
  }
  const normalized: Record<string, string> = {};
  for (const key of keys) {
    strictString(key, "media content bindings material key");
    normalized[key] = strictSha256(
      record[key],
      `media content bindings.${key}`,
    );
  }
  return createHash("sha256")
    .update(`${MEDIA_CONTENT_BINDINGS_DIGEST_DOMAIN}\n`, "utf8")
    .update(JSON.stringify(normalized), "utf8")
    .digest("hex");
}

export function recomputeEditorialModelExecutionDigest(
  value: Omit<EditorialModelExecutionTraceV1, "executionDigestSha256">,
): string {
  const snapshot = strictJsonSnapshot(
    value,
    "execution digest input",
  );
  if (!snapshot || typeof snapshot !== "object" || Array.isArray(snapshot)) {
    throw new TypeError("execution digest input must be a plain object.");
  }
  const record = snapshot as Record<string, unknown>;
  assertExactKeys(record, [
    "schemaVersion",
    "stage",
    "seed",
    "operatorDeclaredIdentity",
    "serverReportedModel",
    "upstreamBindings",
    "promptDigestSha256",
    "inputDigestSha256",
    "outputDigestSha256",
    "parsedOutput",
  ], "execution digest input");
  return createHash("sha256")
    .update(`${EXECUTION_DIGEST_DOMAIN}\n`, "utf8")
    .update(JSON.stringify(snapshot), "utf8")
    .digest("hex");
}

export function createEditorialModelExecutionTrace(
  input: CreateEditorialModelExecutionTraceInput,
): Readonly<EditorialModelExecutionTraceV1> {
  const snapshot = strictJsonSnapshot(
    input,
    "execution trace input",
  );
  if (!snapshot || typeof snapshot !== "object" || Array.isArray(snapshot)) {
    throw new TypeError("execution trace input must be a plain object.");
  }
  const record = snapshot as Record<string, unknown>;
  assertExactKeys(record, [
    "stage",
    "seed",
    "operatorDeclaredIdentity",
    "serverReportedModel",
    "upstreamBindings",
    "promptDigestSha256",
    "inputDigestSha256",
    "parsedOutput",
  ], "execution trace input");
  const stage = strictStage(record.stage, "execution trace input.stage");
  const parsedOutput = strictJsonSnapshot(
    record.parsedOutput,
    "execution trace input.parsedOutput",
  );
  const execution: Omit<
    EditorialModelExecutionTraceV1,
    "executionDigestSha256"
  > = {
    schemaVersion: EDITORIAL_MODEL_EXECUTION_TRACE_SCHEMA,
    stage,
    seed: strictSeed(record.seed, "execution trace input.seed"),
    operatorDeclaredIdentity: normalizeOperatorIdentity(
      record.operatorDeclaredIdentity,
      "execution trace input.operatorDeclaredIdentity",
    ),
    serverReportedModel: normalizeServerReportedModel(
      record.serverReportedModel,
      "execution trace input.serverReportedModel",
    ),
    upstreamBindings: normalizeUpstreamBindings(
      stage,
      record.upstreamBindings,
      "execution trace input.upstreamBindings",
    ),
    promptDigestSha256: strictSha256(
      record.promptDigestSha256,
      "execution trace input.promptDigestSha256",
    ),
    inputDigestSha256: strictSha256(
      record.inputDigestSha256,
      "execution trace input.inputDigestSha256",
    ),
    outputDigestSha256:
      recomputeEditorialModelExecutionOutputDigest(stage, parsedOutput),
    parsedOutput,
  };
  const result: EditorialModelExecutionTraceV1 = {
    ...execution,
    executionDigestSha256:
      recomputeEditorialModelExecutionDigest(execution),
  };
  return deepFreeze(result);
}

function sameCanonical(left: unknown, right: unknown): boolean {
  try {
    return canonicalSnapshotJson(left, "expected value")
      === canonicalSnapshotJson(right, "actual value");
  } catch {
    return false;
  }
}

function assertExpected(
  trace: EditorialModelExecutionTraceV1,
  expected: ExpectedEditorialModelExecutionTrace,
): void {
  const snapshot = strictJsonSnapshot(expected, "expected trace");
  if (!snapshot || typeof snapshot !== "object" || Array.isArray(snapshot)) {
    throw new TypeError("expected trace must be a plain object.");
  }
  const record = snapshot as Record<string, unknown>;
  const allowedKeys = new Set([
    "stage",
    "seed",
    "operatorDeclaredIdentity",
    "serverReportedModel",
    "upstreamBindings",
    "promptDigestSha256",
    "inputDigestSha256",
    "outputDigestSha256",
    "parsedOutput",
    "executionDigestSha256",
  ]);
  if (Object.keys(record).some((key) => !allowedKeys.has(key))) {
    throw new TypeError("expected trace contains an unknown field.");
  }
  const mismatch = (label: string): never => {
    throw new Error(`execution trace ${label} does not match expected.`);
  };
  if (
    Object.prototype.hasOwnProperty.call(record, "stage")
    && trace.stage !== strictStage(record.stage, "expected trace.stage")
  ) mismatch("stage");
  if (
    Object.prototype.hasOwnProperty.call(record, "seed")
    && trace.seed !== strictSeed(record.seed, "expected trace.seed")
  ) mismatch("seed");
  if (
    Object.prototype.hasOwnProperty.call(
      record,
      "operatorDeclaredIdentity",
    )
    && !sameCanonical(
      trace.operatorDeclaredIdentity,
      normalizeOperatorIdentity(
        record.operatorDeclaredIdentity,
        "expected trace.operatorDeclaredIdentity",
      ),
    )
  ) mismatch("operatorDeclaredIdentity");
  if (
    Object.prototype.hasOwnProperty.call(record, "serverReportedModel")
    && !sameCanonical(
      trace.serverReportedModel,
      normalizeServerReportedModel(
        record.serverReportedModel,
        "expected trace.serverReportedModel",
      ),
    )
  ) mismatch("serverReportedModel");
  if (
    Object.prototype.hasOwnProperty.call(record, "upstreamBindings")
    && !sameCanonical(
      trace.upstreamBindings,
      normalizeUpstreamBindings(
        trace.stage,
        record.upstreamBindings,
        "expected trace.upstreamBindings",
      ),
    )
  ) mismatch("upstreamBindings");
  for (const key of [
    "promptDigestSha256",
    "inputDigestSha256",
    "outputDigestSha256",
    "executionDigestSha256",
  ] as const) {
    if (
      Object.prototype.hasOwnProperty.call(record, key)
      && trace[key] !== strictSha256(record[key], `expected trace.${key}`)
    ) mismatch(key);
  }
  if (
    Object.prototype.hasOwnProperty.call(record, "parsedOutput")
    && !sameCanonical(trace.parsedOutput, record.parsedOutput)
  ) mismatch("parsedOutput");
}

export function validateEditorialModelExecutionTrace(
  value: unknown,
  expected?: ExpectedEditorialModelExecutionTrace,
): Readonly<EditorialModelExecutionTraceV1> {
  const snapshot = strictJsonSnapshot(value, "execution trace");
  if (!snapshot || typeof snapshot !== "object" || Array.isArray(snapshot)) {
    throw new TypeError("execution trace must be a plain object.");
  }
  const record = snapshot as Record<string, unknown>;
  assertExactKeys(record, [
    "schemaVersion",
    "stage",
    "seed",
    "operatorDeclaredIdentity",
    "serverReportedModel",
    "upstreamBindings",
    "promptDigestSha256",
    "inputDigestSha256",
    "outputDigestSha256",
    "parsedOutput",
    "executionDigestSha256",
  ], "execution trace");
  if (record.schemaVersion !== EDITORIAL_MODEL_EXECUTION_TRACE_SCHEMA) {
    throw new Error("execution trace schemaVersion is not supported.");
  }
  const stage = strictStage(record.stage, "execution trace.stage");
  const parsedOutput = strictJsonSnapshot(
    record.parsedOutput,
    "execution trace.parsedOutput",
  );
  const outputDigestSha256 = strictSha256(
    record.outputDigestSha256,
    "execution trace.outputDigestSha256",
  );
  const recomputed = recomputeEditorialModelExecutionOutputDigest(
    stage,
    parsedOutput,
  );
  if (outputDigestSha256 !== recomputed) {
    throw new Error(
      "execution trace outputDigestSha256 does not match parsedOutput.",
    );
  }
  const execution: Omit<
    EditorialModelExecutionTraceV1,
    "executionDigestSha256"
  > = {
    schemaVersion: EDITORIAL_MODEL_EXECUTION_TRACE_SCHEMA,
    stage,
    seed: strictSeed(record.seed, "execution trace.seed"),
    operatorDeclaredIdentity: normalizeOperatorIdentity(
      record.operatorDeclaredIdentity,
      "execution trace.operatorDeclaredIdentity",
    ),
    serverReportedModel: normalizeServerReportedModel(
      record.serverReportedModel,
      "execution trace.serverReportedModel",
    ),
    upstreamBindings: normalizeUpstreamBindings(
      stage,
      record.upstreamBindings,
      "execution trace.upstreamBindings",
    ),
    promptDigestSha256: strictSha256(
      record.promptDigestSha256,
      "execution trace.promptDigestSha256",
    ),
    inputDigestSha256: strictSha256(
      record.inputDigestSha256,
      "execution trace.inputDigestSha256",
    ),
    outputDigestSha256,
    parsedOutput,
  };
  const executionDigestSha256 = strictSha256(
    record.executionDigestSha256,
    "execution trace.executionDigestSha256",
  );
  if (
    executionDigestSha256
      !== recomputeEditorialModelExecutionDigest(execution)
  ) {
    throw new Error(
      "execution trace executionDigestSha256 does not match its fields.",
    );
  }
  const trace: EditorialModelExecutionTraceV1 = {
    ...execution,
    executionDigestSha256,
  };
  if (expected !== undefined) assertExpected(trace, expected);
  return deepFreeze(trace);
}
