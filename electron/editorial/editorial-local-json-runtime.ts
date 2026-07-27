import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import type {
  EditorialDevJsonAdapter,
  EditorialDevJsonStage,
  EditorialDevModelIdentity,
} from "./editorial-dev-executor";
import {
  createEditorialOpenAIJsonAdapter,
  type EditorialOpenAIJsonCompletion,
  type EditorialOpenAIJsonCompletionResult,
  type EditorialOpenAIJsonStageConfig,
  type EditorialOpenAIJsonTelemetryHandler,
  type EditorialOpenAIProvider,
} from "./editorial-openai-json-adapter";

export const EDITORIAL_LOCAL_JSON_RUNTIME_SCHEMA =
  "clipiq.editorial-local-json-runtime/v1" as const;

const DESCRIPTOR_DIGEST_DOMAIN =
  "clipiq.editorial-local-json-runtime-descriptor/v1";
const RUNTIME_KIND = "llama-manager" as const;
const ENDPOINT_TYPE = "openai_chat_completions" as const;
const LOCAL_PROVIDER = "local_llama" as const;
const STAGES = ["curator", "planner", "critic"] as const;
const SHA256_PATTERN = /^[a-f0-9]{64}$/;
const MODEL_KEY_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const LOOPBACK_BASE_URL_PATTERN =
  /^http:\/\/(?:127\.0\.0\.1|\[::1\]):([1-9]\d{0,4})\/v1$/;

export type EditorialLocalJsonRuntimeStageDescriptor = {
  identity: EditorialDevModelIdentity;
  modelKey: string;
  contextSize: number;
};

export type EditorialLocalJsonRuntimeDescriptorPayload = {
  schemaVersion: typeof EDITORIAL_LOCAL_JSON_RUNTIME_SCHEMA;
  runtime: typeof RUNTIME_KIND;
  endpointType: typeof ENDPOINT_TYPE;
  stages: Record<
    EditorialDevJsonStage,
    EditorialLocalJsonRuntimeStageDescriptor
  >;
};

export type EditorialLocalJsonRuntimeDescriptor =
  EditorialLocalJsonRuntimeDescriptorPayload & {
    descriptorDigestSha256: string;
  };

type EditorialLocalJsonManagerSlot = {
  modelKey: string;
  model: string;
  baseUrl: string;
  apiKey: string;
  contextSize: number;
  release(): void | Promise<void>;
};

export type EditorialLocalJsonLlamaManager = {
  acquire(
    modelKey: string,
    options: { signal?: AbortSignal },
  ): Promise<unknown>;
};

export type EditorialLocalJsonRuntimeOptions = {
  /**
   * Optional out-of-band descriptor pin. Supplying this is strongly preferred
   * at a formal CLI boundary; the embedded digest proves consistency only.
   */
  expectedDescriptorDigestSha256?: string;
  manager?: EditorialLocalJsonLlamaManager;
  completion?: EditorialOpenAIJsonCompletion;
  /**
   * One trusted, adapter-local barrier invoked exactly once immediately
   * before the first llama-manager acquire. Formal callers use it to
   * revalidate source/root capabilities after outer publisher preflight.
   */
  beforeFirstAcquire?: (signal?: AbortSignal) => void | Promise<void>;
  onTelemetry?: EditorialOpenAIJsonTelemetryHandler;
  now?: () => number;
};

type PlainRecord = Record<string, unknown>;

type FrozenStageDescriptor = {
  identity: Readonly<EditorialDevModelIdentity>;
  modelKey: string;
  contextSize: number;
};

type FrozenDescriptor = Readonly<{
  schemaVersion: typeof EDITORIAL_LOCAL_JSON_RUNTIME_SCHEMA;
  runtime: typeof RUNTIME_KIND;
  endpointType: typeof ENDPOINT_TYPE;
  stages: Readonly<Record<EditorialDevJsonStage, FrozenStageDescriptor>>;
  descriptorDigestSha256: string;
}>;

function abortError(): Error {
  const error = new Error("Editorial local JSON request was aborted.");
  error.name = "AbortError";
  return error;
}

function ensureNotAborted(signal?: AbortSignal): void {
  if (signal?.aborted) throw abortError();
}

function strictRecord(
  value: unknown,
  expectedKeys: readonly string[],
  label: string,
): PlainRecord {
  if (
    !value
    || typeof value !== "object"
    || Array.isArray(value)
    || Object.getPrototypeOf(value) !== Object.prototype
  ) {
    throw new TypeError(`${label} must be a plain object.`);
  }
  const record = value as PlainRecord;
  const keys: string[] = [];
  for (const key of Reflect.ownKeys(record)) {
    if (typeof key !== "string") {
      throw new TypeError(`${label} contains an unsupported symbol field.`);
    }
    const descriptor = Object.getOwnPropertyDescriptor(record, key);
    if (
      !descriptor
      || !descriptor.enumerable
      || !Object.prototype.hasOwnProperty.call(descriptor, "value")
    ) {
      throw new TypeError(`${label}.${key} must be enumerable data.`);
    }
    keys.push(key);
  }
  if (!isDeepStrictEqual(keys.sort(), [...expectedKeys].sort())) {
    throw new TypeError(`${label} contains unsupported or missing fields.`);
  }
  return record;
}

function optionalStrictRecord(
  value: unknown,
  allowedKeys: readonly string[],
  label: string,
): PlainRecord {
  if (
    !value
    || typeof value !== "object"
    || Array.isArray(value)
    || Object.getPrototypeOf(value) !== Object.prototype
  ) {
    throw new TypeError(`${label} must be a plain object.`);
  }
  const record = value as PlainRecord;
  const keys: string[] = [];
  for (const key of Reflect.ownKeys(record)) {
    if (typeof key !== "string") {
      throw new TypeError(`${label} contains an unsupported symbol field.`);
    }
    const descriptor = Object.getOwnPropertyDescriptor(record, key);
    if (
      !descriptor
      || !descriptor.enumerable
      || !Object.prototype.hasOwnProperty.call(descriptor, "value")
    ) {
      throw new TypeError(`${label}.${key} must be enumerable data.`);
    }
    if (!allowedKeys.includes(key)) {
      throw new TypeError(`${label} contains unsupported fields.`);
    }
    keys.push(key);
  }
  if (new Set(keys).size !== keys.length) {
    throw new TypeError(`${label} contains duplicate fields.`);
  }
  return record;
}

function strictTrimmedString(
  value: unknown,
  label: string,
  maximumLength = 512,
): string {
  if (
    typeof value !== "string"
    || !value
    || value !== value.trim()
    || value.length > maximumLength
    || /[\u0000-\u001f\u007f]/.test(value)
  ) {
    throw new TypeError(`${label} must be a safe trimmed non-empty string.`);
  }
  return value;
}

function strictModelKey(value: unknown, label: string): string {
  const modelKey = strictTrimmedString(value, label, 128);
  if (!MODEL_KEY_PATTERN.test(modelKey)) {
    throw new TypeError(`${label} is not a supported local model key.`);
  }
  return modelKey;
}

function strictSha256(value: unknown, label: string): string {
  if (typeof value !== "string" || !SHA256_PATTERN.test(value)) {
    throw new TypeError(`${label} must be a lowercase SHA-256 digest.`);
  }
  return value;
}

function strictContextSize(value: unknown, label: string): number {
  if (
    typeof value !== "number"
    || !Number.isSafeInteger(value)
    || value < 1
    || value > 0x7fff_ffff
  ) {
    throw new TypeError(`${label} must be a positive safe integer.`);
  }
  return value;
}

function normalizeIdentity(
  value: unknown,
  modelKey: string,
  label: string,
): EditorialDevModelIdentity {
  const record = strictRecord(
    value,
    ["provider", "model", "revision"],
    label,
  );
  if (record.provider !== LOCAL_PROVIDER) {
    throw new Error(`${label}.provider must be local_llama.`);
  }
  const model = strictModelKey(record.model, `${label}.model`);
  if (model !== modelKey) {
    throw new Error(`${label}.model must exactly match modelKey.`);
  }
  return {
    provider: LOCAL_PROVIDER,
    model,
    revision: strictTrimmedString(
      record.revision,
      `${label}.revision`,
    ),
  };
}

function normalizeStage(
  value: unknown,
  label: string,
): EditorialLocalJsonRuntimeStageDescriptor {
  const record = strictRecord(
    value,
    ["identity", "modelKey", "contextSize"],
    label,
  );
  const modelKey = strictModelKey(record.modelKey, `${label}.modelKey`);
  return {
    identity: normalizeIdentity(record.identity, modelKey, `${label}.identity`),
    modelKey,
    contextSize: strictContextSize(
      record.contextSize,
      `${label}.contextSize`,
    ),
  };
}

function normalizePayload(
  value: unknown,
  label: string,
): EditorialLocalJsonRuntimeDescriptorPayload {
  const record = strictRecord(
    value,
    ["schemaVersion", "runtime", "endpointType", "stages"],
    label,
  );
  if (record.schemaVersion !== EDITORIAL_LOCAL_JSON_RUNTIME_SCHEMA) {
    throw new Error(`${label}.schemaVersion is not supported.`);
  }
  if (record.runtime !== RUNTIME_KIND) {
    throw new Error(`${label}.runtime must be llama-manager.`);
  }
  if (record.endpointType !== ENDPOINT_TYPE) {
    throw new Error(
      `${label}.endpointType must be openai_chat_completions.`,
    );
  }
  const stages = strictRecord(record.stages, STAGES, `${label}.stages`);
  return {
    schemaVersion: EDITORIAL_LOCAL_JSON_RUNTIME_SCHEMA,
    runtime: RUNTIME_KIND,
    endpointType: ENDPOINT_TYPE,
    stages: {
      curator: normalizeStage(
        stages.curator,
        `${label}.stages.curator`,
      ),
      planner: normalizeStage(
        stages.planner,
        `${label}.stages.planner`,
      ),
      critic: normalizeStage(
        stages.critic,
        `${label}.stages.critic`,
      ),
    },
  };
}

function canonicalPayloadJson(
  payload: EditorialLocalJsonRuntimeDescriptorPayload,
): string {
  return JSON.stringify({
    schemaVersion: payload.schemaVersion,
    runtime: payload.runtime,
    endpointType: payload.endpointType,
    stages: Object.fromEntries(STAGES.map((stage) => [
      stage,
      {
        identity: {
          provider: payload.stages[stage].identity.provider,
          model: payload.stages[stage].identity.model,
          revision: payload.stages[stage].identity.revision,
        },
        modelKey: payload.stages[stage].modelKey,
        contextSize: payload.stages[stage].contextSize,
      },
    ])),
  });
}

function digestNormalizedPayload(
  payload: EditorialLocalJsonRuntimeDescriptorPayload,
): string {
  return createHash("sha256")
    .update(`${DESCRIPTOR_DIGEST_DOMAIN}\n`, "utf8")
    .update(canonicalPayloadJson(payload), "utf8")
    .digest("hex");
}

function deepFreeze<T>(value: T): Readonly<T> {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const key of Reflect.ownKeys(value)) {
      const descriptor = Object.getOwnPropertyDescriptor(value, key);
      if (
        descriptor
        && Object.prototype.hasOwnProperty.call(descriptor, "value")
      ) {
        deepFreeze(descriptor.value);
      }
    }
  }
  return value;
}

export function editorialLocalJsonRuntimeDescriptorDigest(
  value: unknown,
): string {
  return digestNormalizedPayload(
    normalizePayload(value, "local JSON runtime descriptor payload"),
  );
}

export function createEditorialLocalJsonRuntimeDescriptor(
  value: unknown,
): Readonly<EditorialLocalJsonRuntimeDescriptor> {
  const payload = normalizePayload(
    value,
    "local JSON runtime descriptor payload",
  );
  return deepFreeze({
    ...payload,
    descriptorDigestSha256: digestNormalizedPayload(payload),
  }) as Readonly<EditorialLocalJsonRuntimeDescriptor>;
}

export function parseEditorialLocalJsonRuntimeDescriptor(
  value: unknown,
): Readonly<EditorialLocalJsonRuntimeDescriptor> {
  const record = strictRecord(
    value,
    [
      "schemaVersion",
      "runtime",
      "endpointType",
      "stages",
      "descriptorDigestSha256",
    ],
    "local JSON runtime descriptor",
  );
  const payload = normalizePayload({
    schemaVersion: record.schemaVersion,
    runtime: record.runtime,
    endpointType: record.endpointType,
    stages: record.stages,
  }, "local JSON runtime descriptor");
  const descriptorDigestSha256 = strictSha256(
    record.descriptorDigestSha256,
    "local JSON runtime descriptor.descriptorDigestSha256",
  );
  const expectedDigest = digestNormalizedPayload(payload);
  if (descriptorDigestSha256 !== expectedDigest) {
    throw new Error(
      "local JSON runtime descriptor digest does not match its canonical payload.",
    );
  }
  return deepFreeze({
    ...payload,
    descriptorDigestSha256,
  }) as Readonly<EditorialLocalJsonRuntimeDescriptor>;
}

function strictManager(value: unknown): EditorialLocalJsonLlamaManager {
  const record = strictRecord(value, ["acquire"], "options.manager");
  if (typeof record.acquire !== "function") {
    throw new TypeError("options.manager.acquire must be a function.");
  }
  return record as EditorialLocalJsonLlamaManager;
}

function defaultManagerAcquire(
  modelKey: string,
  options: { signal?: AbortSignal },
): Promise<unknown> {
  let manager: unknown;
  try {
    manager = require("../llama-manager.cjs");
  } catch {
    return Promise.reject(
      new Error("Editorial local llama-manager could not be loaded."),
    );
  }
  if (!manager || typeof manager !== "object") {
    return Promise.reject(
      new Error("Editorial local llama-manager is unavailable."),
    );
  }
  const descriptor = Object.getOwnPropertyDescriptor(manager, "acquire");
  if (
    !descriptor
    || !Object.prototype.hasOwnProperty.call(descriptor, "value")
    || typeof descriptor.value !== "function"
  ) {
    return Promise.reject(
      new Error("Editorial local llama-manager is unavailable."),
    );
  }
  try {
    return Promise.resolve(
      descriptor.value.call(manager, modelKey, options),
    );
  } catch {
    return Promise.reject(
      new Error("Editorial local llama-manager acquisition failed."),
    );
  }
}

function defaultCompletion(
  provider: Readonly<EditorialOpenAIProvider>,
  options: Parameters<EditorialOpenAIJsonCompletion>[1],
): Promise<EditorialOpenAIJsonCompletionResult> {
  let client: unknown;
  try {
    client = require("../openai-client.cjs");
  } catch {
    return Promise.reject(
      new Error("Editorial local JSON completion client could not be loaded."),
    );
  }
  if (!client || typeof client !== "object") {
    return Promise.reject(
      new Error("Editorial local JSON completion client is unavailable."),
    );
  }
  const descriptor = Object.getOwnPropertyDescriptor(
    client,
    "callJsonCompletion",
  );
  if (
    !descriptor
    || !Object.prototype.hasOwnProperty.call(descriptor, "value")
    || typeof descriptor.value !== "function"
  ) {
    return Promise.reject(
      new Error("Editorial local JSON completion client is unavailable."),
    );
  }
  try {
    return Promise.resolve(
      descriptor.value.call(client, provider, options),
    );
  } catch {
    return Promise.reject(
      new Error("Editorial local JSON completion failed."),
    );
  }
}

function managerReleaseCandidate(value: unknown): (() => unknown) | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return null;
  }
  const descriptor = Object.getOwnPropertyDescriptor(value, "release");
  return descriptor
    && Object.prototype.hasOwnProperty.call(descriptor, "value")
    && typeof descriptor.value === "function"
    ? descriptor.value as () => unknown
    : null;
}

function normalizeLoopbackBaseUrl(value: unknown): string {
  const baseUrl = strictTrimmedString(
    value,
    "llama-manager slot.baseUrl",
    128,
  );
  const match = LOOPBACK_BASE_URL_PATTERN.exec(baseUrl);
  if (!match) {
    throw new Error(
      "llama-manager slot.baseUrl must be a canonical HTTP loopback /v1 endpoint.",
    );
  }
  const port = Number(match[1]);
  if (!Number.isSafeInteger(port) || port < 1 || port > 65_535) {
    throw new Error("llama-manager slot.baseUrl contains an invalid port.");
  }
  return baseUrl;
}

function normalizeManagerSlot(
  value: unknown,
  stage: FrozenStageDescriptor,
): EditorialLocalJsonManagerSlot {
  const record = strictRecord(
    value,
    [
      "modelKey",
      "model",
      "baseUrl",
      "apiKey",
      "contextSize",
      "release",
    ],
    "llama-manager slot",
  );
  const modelKey = strictModelKey(
    record.modelKey,
    "llama-manager slot.modelKey",
  );
  const model = strictModelKey(record.model, "llama-manager slot.model");
  if (modelKey !== stage.modelKey || model !== stage.identity.model) {
    throw new Error(
      "llama-manager slot model identity does not match the frozen stage.",
    );
  }
  const contextSize = strictContextSize(
    record.contextSize,
    "llama-manager slot.contextSize",
  );
  if (contextSize !== stage.contextSize) {
    throw new Error(
      "llama-manager slot contextSize does not match the frozen stage.",
    );
  }
  if (typeof record.release !== "function") {
    throw new TypeError("llama-manager slot.release must be a function.");
  }
  return {
    modelKey,
    model,
    baseUrl: normalizeLoopbackBaseUrl(record.baseUrl),
    apiKey: strictTrimmedString(
      record.apiKey,
      "llama-manager slot.apiKey",
      4096,
    ),
    contextSize,
    release: record.release as () => void | Promise<void>,
  };
}

async function releaseSlot(
  release: (() => unknown) | null,
  receiver: unknown,
): Promise<void> {
  if (!release) return;
  await Promise.resolve(release.call(receiver));
}

function stageFromInternalProvider(
  provider: Readonly<EditorialOpenAIProvider>,
  descriptor: FrozenDescriptor,
): EditorialDevJsonStage {
  const stage = provider.runtimeStage;
  if (
    typeof stage !== "string"
    || !STAGES.includes(stage as EditorialDevJsonStage)
    || provider.runtimeDescriptorDigestSha256
      !== descriptor.descriptorDigestSha256
  ) {
    throw new Error(
      "Editorial local JSON provider lost its frozen runtime binding.",
    );
  }
  return stage as EditorialDevJsonStage;
}

/**
 * Builds one independent formal JSON adapter. The descriptor never contains a
 * URL or credential. A llama-manager slot is acquired for each model call and
 * released before control returns to the executor.
 */
export function createEditorialLocalJsonRuntimeAdapter(
  value: unknown,
  optionsValue: EditorialLocalJsonRuntimeOptions = {},
): EditorialDevJsonAdapter {
  const descriptor = parseEditorialLocalJsonRuntimeDescriptor(
    value,
  ) as FrozenDescriptor;
  const options = optionalStrictRecord(
    optionsValue,
    [
      "expectedDescriptorDigestSha256",
      "manager",
      "completion",
      "beforeFirstAcquire",
      "onTelemetry",
      "now",
    ],
    "options",
  );
  if (options.expectedDescriptorDigestSha256 !== undefined) {
    const expectedDigest = strictSha256(
      options.expectedDescriptorDigestSha256,
      "options.expectedDescriptorDigestSha256",
    );
    if (expectedDigest !== descriptor.descriptorDigestSha256) {
      throw new Error(
        "local JSON runtime descriptor does not match the expected digest.",
      );
    }
  }
  const manager = options.manager === undefined
    ? null
    : strictManager(options.manager);
  if (
    options.completion !== undefined
    && typeof options.completion !== "function"
  ) {
    throw new TypeError("options.completion must be a function.");
  }
  if (
    options.beforeFirstAcquire !== undefined
    && typeof options.beforeFirstAcquire !== "function"
  ) {
    throw new TypeError("options.beforeFirstAcquire must be a function.");
  }
  if (
    options.onTelemetry !== undefined
    && typeof options.onTelemetry !== "function"
  ) {
    throw new TypeError("options.onTelemetry must be a function.");
  }
  if (options.now !== undefined && typeof options.now !== "function") {
    throw new TypeError("options.now must be a function.");
  }
  const completion = (options.completion
    ?? defaultCompletion) as EditorialOpenAIJsonCompletion;
  const beforeFirstAcquire = options.beforeFirstAcquire as
    | ((signal?: AbortSignal) => void | Promise<void>)
    | undefined;
  let firstAcquireBarrier: Promise<void> | undefined;

  const runFirstAcquireBarrier = async (
    signal?: AbortSignal,
  ): Promise<void> => {
    if (!beforeFirstAcquire) return;
    ensureNotAborted(signal);
    firstAcquireBarrier ??= (async () => {
      await beforeFirstAcquire(signal);
    })();
    try {
      await firstAcquireBarrier;
    } catch (error) {
      if (signal?.aborted) throw abortError();
      throw new Error(
        "Editorial local JSON pre-acquire barrier failed.",
        { cause: error },
      );
    }
    ensureNotAborted(signal);
  };

  const runtimeCompletion: EditorialOpenAIJsonCompletion = async (
    internalProvider,
    completionOptions,
  ) => {
    const stageName = stageFromInternalProvider(
      internalProvider,
      descriptor,
    );
    const stage = descriptor.stages[stageName];
    ensureNotAborted(completionOptions.signal);
    await runFirstAcquireBarrier(completionOptions.signal);
    ensureNotAborted(completionOptions.signal);

    let rawSlot: unknown;
    try {
      rawSlot = manager
        ? await manager.acquire(stage.modelKey, {
          signal: completionOptions.signal,
        })
        : await defaultManagerAcquire(stage.modelKey, {
          signal: completionOptions.signal,
        });
    } catch {
      if (completionOptions.signal?.aborted) throw abortError();
      throw new Error("Editorial local llama-manager acquisition failed.");
    }

    const release = managerReleaseCandidate(rawSlot);
    let primaryError: unknown;
    try {
      const slot = normalizeManagerSlot(rawSlot, stage);
      ensureNotAborted(completionOptions.signal);
      const effectiveProvider: EditorialOpenAIProvider = Object.freeze({
        baseUrl: slot.baseUrl,
        apiKeyRef: slot.apiKey,
        model: slot.model,
        endpointType: ENDPOINT_TYPE,
        contextSize: slot.contextSize,
      });
      try {
        return await completion(effectiveProvider, completionOptions);
      } catch {
        if (completionOptions.signal?.aborted) throw abortError();
        throw new Error("Editorial local JSON completion failed.");
      }
    } catch (error) {
      primaryError = error;
      throw error;
    } finally {
      try {
        await releaseSlot(release, rawSlot);
      } catch {
        if (primaryError === undefined) {
          throw new Error(
            "Editorial local llama-manager slot release failed.",
          );
        }
      }
    }
  };

  const openAIStage = (
    stage: EditorialDevJsonStage,
  ): EditorialOpenAIJsonStageConfig => ({
    identity: descriptor.stages[stage].identity,
    provider: {
      // Sentinels are never called: runtimeCompletion replaces both with the
      // freshly acquired, validated local slot.
      baseUrl: "http://127.0.0.1:1/v1",
      apiKeyRef: "managed-by-llama-manager",
      model: descriptor.stages[stage].identity.model,
      endpointType: ENDPOINT_TYPE,
      contextSize: descriptor.stages[stage].contextSize,
      runtimeStage: stage,
      runtimeDescriptorDigestSha256:
        descriptor.descriptorDigestSha256,
    },
    modelEchoPolicy: "require_exact_model",
  });

  return createEditorialOpenAIJsonAdapter({
    stages: {
      curator: openAIStage("curator"),
      planner: openAIStage("planner"),
      critic: openAIStage("critic"),
    },
    completion: runtimeCompletion,
    ...(options.onTelemetry === undefined
      ? {}
      : {
        onTelemetry:
          options.onTelemetry as EditorialOpenAIJsonTelemetryHandler,
      }),
    ...(options.now === undefined
      ? {}
      : { now: options.now as () => number }),
  });
}
