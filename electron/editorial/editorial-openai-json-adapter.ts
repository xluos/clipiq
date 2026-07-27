import { isDeepStrictEqual } from "node:util";
import { performance } from "node:perf_hooks";
import type {
  EditorialDevJsonAdapter,
  EditorialDevJsonGenerationResult,
  EditorialDevJsonGenerationRequest,
  EditorialDevJsonStage,
  EditorialDevModelIdentity,
} from "./editorial-dev-executor";
import type { EditorialServerReportedModel } from "../../src/types";

const UINT32_MAX = 0xffff_ffff;
const STAGES = ["curator", "planner", "critic"] as const;
const SUPPORTED_SAMPLING_KEYS = new Set(["temperature"]);

export type EditorialOpenAIEndpointType =
  | "openai_chat_completions"
  | "openai_responses";

export type EditorialOpenAIProvider = {
  baseUrl: string;
  apiKeyRef: string;
  model: string;
  endpointType: EditorialOpenAIEndpointType;
  [key: string]: unknown;
};

export type EditorialOpenAIModelEchoPolicy =
  | "require_exact_model"
  | "require_exact_model_or_operator_revision"
  | "allow_missing_model_echo_for_non_formal_compatibility";

export type EditorialOpenAIJsonStageConfig = {
  identity: EditorialDevModelIdentity;
  provider: EditorialOpenAIProvider;
  /**
   * Server model echoes are exact identifiers, never fuzzy aliases.
   * The default accepts only the frozen requested model.
   *
   * `require_exact_model_or_operator_revision` is a compatibility policy.
   * The revision is operator-supplied configuration metadata; accepting that
   * string does not cryptographically attest which server revision executed.
   */
  modelEchoPolicy?: EditorialOpenAIModelEchoPolicy;
};

export type EditorialOpenAIJsonCompletionResult = {
  parsed: unknown;
  model?: unknown;
  usage?: unknown;
  raw?: unknown;
  reasoning?: unknown;
  parsedSource?: unknown;
};

export type EditorialOpenAIJsonCompletion = (
  provider: Readonly<EditorialOpenAIProvider>,
  options: {
    systemText: string;
    userText: string;
    temperature: number;
    seed: number;
    responseFormat:
      EditorialDevJsonGenerationRequest["responseFormat"];
    signal?: AbortSignal;
  },
) => Promise<EditorialOpenAIJsonCompletionResult>;

export type EditorialOpenAIUsageTelemetry =
  | {
    status: "available";
    promptTokens: number;
    completionTokens: number;
    totalTokens: number;
    cacheReadTokens?: number;
    cacheCreationTokens?: number;
  }
  | {
    status: "unavailable";
    reason: "completion_did_not_report_usage";
  };

export type EditorialOpenAIJsonTelemetry = {
  stage: EditorialDevJsonStage;
  identity: Readonly<EditorialDevModelIdentity>;
  elapsedMs: number;
  usage: EditorialOpenAIUsageTelemetry;
};

export type EditorialOpenAIJsonTelemetryHandler = (
  telemetry: Readonly<EditorialOpenAIJsonTelemetry>,
) => void | Promise<void>;

export type EditorialOpenAIJsonAdapterOptions = {
  stages: Record<EditorialDevJsonStage, EditorialOpenAIJsonStageConfig>;
  completion?: EditorialOpenAIJsonCompletion;
  onTelemetry?: EditorialOpenAIJsonTelemetryHandler;
  now?: () => number;
};

type FrozenStageConfig = {
  identity: Readonly<EditorialDevModelIdentity>;
  provider: Readonly<EditorialOpenAIProvider>;
  modelEchoPolicy: EditorialOpenAIModelEchoPolicy;
};

function abortError(): Error {
  const error = new Error("Editorial OpenAI JSON request was aborted.");
  error.name = "AbortError";
  return error;
}

function ensureNotAborted(signal?: AbortSignal): void {
  if (signal?.aborted) throw abortError();
}

function strictNonEmptyString(value: unknown, label: string): string {
  if (typeof value !== "string" || !value.trim() || value !== value.trim()) {
    throw new TypeError(`${label} must be a trimmed non-empty string.`);
  }
  return value;
}

function assertPlainRecord(
  value: unknown,
  label: string,
): asserts value is Record<string, unknown> {
  if (
    !value
    || typeof value !== "object"
    || Array.isArray(value)
    || Object.getPrototypeOf(value) !== Object.prototype
  ) {
    throw new TypeError(`${label} must be a plain object.`);
  }
}

function strictDataKeys(
  value: Record<string, unknown>,
  label: string,
): string[] {
  const keys: string[] = [];
  for (const key of Reflect.ownKeys(value)) {
    if (typeof key !== "string") {
      throw new TypeError(`${label} contains an unsupported symbol field.`);
    }
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (
      !descriptor
      || !descriptor.enumerable
      || !Object.prototype.hasOwnProperty.call(descriptor, "value")
    ) {
      throw new TypeError(`${label}.${key} must be enumerable data.`);
    }
    keys.push(key);
  }
  return keys.sort();
}

function assertExactDataKeys(
  value: Record<string, unknown>,
  expected: readonly string[],
  label: string,
  message: string,
): void {
  if (!isDeepStrictEqual(strictDataKeys(value, label), [...expected].sort())) {
    throw new TypeError(message);
  }
}

function ownDataValue(
  value: Record<string, unknown>,
  key: string,
  label: string,
  required = false,
): { present: boolean; value: unknown } {
  const descriptor = Object.getOwnPropertyDescriptor(value, key);
  if (!descriptor) {
    if (required) {
      throw new Error(`${label} omitted ${key}.`);
    }
    return { present: false, value: undefined };
  }
  if (
    !descriptor.enumerable
    || !Object.prototype.hasOwnProperty.call(descriptor, "value")
  ) {
    throw new TypeError(`${label}.${key} must be enumerable data.`);
  }
  return { present: true, value: descriptor.value };
}

function cloneStrictJson(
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
    return value;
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
        if (!Object.prototype.hasOwnProperty.call(value, index)) {
          throw new TypeError(`${label} contains a sparse array.`);
        }
      }
      for (const key of ownKeys) {
        if (
          key === "length"
          || (
            typeof key === "string"
            && /^(0|[1-9]\d*)$/.test(key)
            && Number(key) < value.length
          )
        ) {
          continue;
        }
        throw new TypeError(`${label} contains a non-JSON array property.`);
      }
      return value.map((item, index) =>
        cloneStrictJson(item, `${label}[${index}]`, ancestors));
    }
    if (Object.getPrototypeOf(value) !== Object.prototype) {
      throw new TypeError(`${label} contains a non-plain JSON object.`);
    }
    const result: Record<string, unknown> = {};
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
        throw new TypeError(`${label}.${key} is not JSON data.`);
      }
      Object.defineProperty(result, key, {
        configurable: true,
        enumerable: true,
        writable: true,
        value: cloneStrictJson(
          descriptor.value,
          `${label}.${key}`,
          ancestors,
        ),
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

function freezeIdentity(
  identity: EditorialDevModelIdentity,
  label: string,
): Readonly<EditorialDevModelIdentity> {
  assertPlainRecord(identity, label);
  assertExactDataKeys(
    identity,
    ["model", "provider", "revision"],
    label,
    `${label} must contain exactly provider, model, and revision.`,
  );
  return Object.freeze({
    provider: strictNonEmptyString(identity.provider, `${label}.provider`),
    model: strictNonEmptyString(identity.model, `${label}.model`),
    revision: strictNonEmptyString(identity.revision, `${label}.revision`),
  });
}

function freezeProvider(
  provider: EditorialOpenAIProvider,
  identity: Readonly<EditorialDevModelIdentity>,
  label: string,
): Readonly<EditorialOpenAIProvider> {
  assertPlainRecord(provider, label);
  strictNonEmptyString(provider.baseUrl, `${label}.baseUrl`);
  strictNonEmptyString(provider.apiKeyRef, `${label}.apiKeyRef`);
  strictNonEmptyString(provider.model, `${label}.model`);
  if (
    provider.endpointType !== "openai_chat_completions"
    && provider.endpointType !== "openai_responses"
  ) {
    throw new TypeError(`${label}.endpointType is not supported.`);
  }
  if (provider.model !== identity.model) {
    throw new Error(`${label}.model does not match the frozen identity.`);
  }
  const cloned = cloneStrictJson(provider, label);
  return deepFreeze(cloned as EditorialOpenAIProvider);
}

function freezeStages(
  stages: Record<EditorialDevJsonStage, EditorialOpenAIJsonStageConfig>,
): Record<EditorialDevJsonStage, FrozenStageConfig> {
  assertPlainRecord(stages, "stages");
  assertExactDataKeys(
    stages,
    STAGES,
    "stages",
    "stages must contain exactly curator, planner, and critic.",
  );
  return Object.fromEntries(STAGES.map((stage) => {
    const config = stages[stage];
    assertPlainRecord(config, `stages.${stage}`);
    const allowedKeys = config.modelEchoPolicy === undefined
      ? ["identity", "provider"]
      : ["identity", "modelEchoPolicy", "provider"];
    assertExactDataKeys(
      config,
      allowedKeys,
      `stages.${stage}`,
      `stages.${stage} contains unsupported configuration fields.`,
    );
    const identity = freezeIdentity(
      config.identity,
      `stages.${stage}.identity`,
    );
    const policy = config.modelEchoPolicy ?? "require_exact_model";
    if (
      policy !== "require_exact_model"
      && policy !== "require_exact_model_or_operator_revision"
      && policy !== "allow_missing_model_echo_for_non_formal_compatibility"
    ) {
      throw new TypeError(
        `stages.${stage}.modelEchoPolicy is not supported.`,
      );
    }
    return [stage, Object.freeze({
      identity,
      provider: freezeProvider(
        config.provider,
        identity,
        `stages.${stage}.provider`,
      ),
      modelEchoPolicy: policy,
    })];
  })) as Record<EditorialDevJsonStage, FrozenStageConfig>;
}

function assertRequestIdentity(
  request: EditorialDevJsonGenerationRequest,
  frozen: FrozenStageConfig,
): void {
  const actual = request.identity;
  if (
    actual.provider !== frozen.identity.provider
    || actual.model !== frozen.identity.model
    || actual.revision !== frozen.identity.revision
  ) {
    throw new Error(
      `Editorial ${request.stage} request identity does not match its frozen provider binding.`,
    );
  }
}

function temperatureFromSampling(
  sampling: Record<string, unknown>,
): number {
  assertPlainRecord(sampling, "request.sampling");
  const ownKeys = Reflect.ownKeys(sampling);
  for (const key of ownKeys) {
    if (
      typeof key !== "string"
      || !SUPPORTED_SAMPLING_KEYS.has(key)
    ) {
      throw new TypeError(
        "request.sampling contains an unsupported field.",
      );
    }
    const descriptor = Object.getOwnPropertyDescriptor(sampling, key);
    if (
      !descriptor
      || !descriptor.enumerable
      || !Object.prototype.hasOwnProperty.call(descriptor, "value")
    ) {
      throw new TypeError("request.sampling must contain JSON data only.");
    }
  }
  if (
    ownKeys.length !== 1
    || !Object.prototype.hasOwnProperty.call(sampling, "temperature")
  ) {
    throw new TypeError(
      "request.sampling must explicitly contain only temperature.",
    );
  }
  const temperature = sampling.temperature;
  if (
    typeof temperature !== "number"
    || !Number.isFinite(temperature)
    || temperature < 0
    || temperature > 2
  ) {
    throw new TypeError(
      "request.sampling.temperature must be between 0 and 2.",
    );
  }
  return temperature;
}

function assertSeed(seed: number): void {
  if (
    !Number.isSafeInteger(seed)
    || seed < 0
    || seed > UINT32_MAX
  ) {
    throw new TypeError(
      "request.seed must be an integer between 0 and 4294967295.",
    );
  }
}

function cloneAndValidateResponseFormat(
  request: EditorialDevJsonGenerationRequest,
): EditorialDevJsonGenerationRequest["responseFormat"] {
  const responseSchema = cloneStrictJson(
    request.responseSchema,
    "request.responseSchema",
  );
  const responseFormat = cloneStrictJson(
    request.responseFormat,
    "request.responseFormat",
  ) as EditorialDevJsonGenerationRequest["responseFormat"];
  if (
    responseFormat.type !== "json_schema"
    || responseFormat.strict !== false
    || typeof responseFormat.name !== "string"
    || !responseFormat.name
    || !isDeepStrictEqual(responseFormat.schema, responseSchema)
  ) {
    throw new TypeError(
      "request.responseFormat must exactly bind the supplied JSON schema.",
    );
  }
  return responseFormat;
}

function assertServerModel(
  model: unknown,
  frozen: FrozenStageConfig,
): Readonly<EditorialServerReportedModel> {
  if (model === null || model === undefined) {
    if (
      frozen.modelEchoPolicy
      === "allow_missing_model_echo_for_non_formal_compatibility"
    ) {
      return Object.freeze({
        status: "unavailable",
        source: "response.model",
        reason: "response_model_missing",
      });
    }
    throw new Error(
      "OpenAI server model identity echo is required for formal editorial calls.",
    );
  }
  if (
    typeof model !== "string"
    || !model.trim()
    || model !== model.trim()
  ) {
    throw new Error("OpenAI server returned an invalid model identity.");
  }
  const allowed = frozen.modelEchoPolicy
    === "require_exact_model_or_operator_revision"
    // This revision is operator-supplied metadata, not server-attested proof.
    ? new Set([frozen.identity.model, frozen.identity.revision])
    : new Set([frozen.identity.model]);
  if (!allowed.has(model)) {
    throw new Error(
      "OpenAI server model identity drifted from the frozen binding.",
    );
  }
  return Object.freeze({
    status: "available",
    source: "response.model",
    model,
  });
}

function strictUsageTokenCount(value: unknown, label: string): number {
  if (
    typeof value !== "number"
    || !Number.isSafeInteger(value)
    || value < 0
  ) {
    throw new TypeError(`${label} must be a non-negative safe integer.`);
  }
  return value;
}

function normalizeUsageTelemetry(
  usage: unknown,
): Readonly<EditorialOpenAIUsageTelemetry> {
  if (usage === null || usage === undefined) {
    return Object.freeze({
      status: "unavailable",
      reason: "completion_did_not_report_usage",
    });
  }
  assertPlainRecord(usage, "OpenAI completion usage");
  const usageKeys = strictDataKeys(usage, "OpenAI completion usage");
  const allowedKeys = [
    "cacheCreationTokens",
    "cacheReadTokens",
    "completionTokens",
    "promptTokens",
    "totalTokens",
  ];
  if (
    !usageKeys.includes("promptTokens")
    || !usageKeys.includes("completionTokens")
    || !usageKeys.includes("totalTokens")
    || usageKeys.some((key) => !allowedKeys.includes(key))
  ) {
    throw new TypeError(
      "OpenAI completion usage must contain normalized token counts only.",
    );
  }
  const promptTokens = strictUsageTokenCount(
    usage.promptTokens,
    "OpenAI completion usage.promptTokens",
  );
  const completionTokens = strictUsageTokenCount(
    usage.completionTokens,
    "OpenAI completion usage.completionTokens",
  );
  const totalTokens = strictUsageTokenCount(
    usage.totalTokens,
    "OpenAI completion usage.totalTokens",
  );
  if (totalTokens !== promptTokens + completionTokens) {
    throw new Error(
      "OpenAI completion usage.totalTokens is inconsistent with its components.",
    );
  }
  const normalized: Extract<
    EditorialOpenAIUsageTelemetry,
    { status: "available" }
  > = {
    status: "available",
    promptTokens,
    completionTokens,
    totalTokens,
  };
  if (usageKeys.includes("cacheReadTokens")) {
    normalized.cacheReadTokens = strictUsageTokenCount(
      usage.cacheReadTokens,
      "OpenAI completion usage.cacheReadTokens",
    );
    if (normalized.cacheReadTokens > promptTokens) {
      throw new Error(
        "OpenAI completion usage.cacheReadTokens exceeds promptTokens.",
      );
    }
  }
  if (usageKeys.includes("cacheCreationTokens")) {
    normalized.cacheCreationTokens = strictUsageTokenCount(
      usage.cacheCreationTokens,
      "OpenAI completion usage.cacheCreationTokens",
    );
    if (normalized.cacheCreationTokens > promptTokens) {
      throw new Error(
        "OpenAI completion usage.cacheCreationTokens exceeds promptTokens.",
      );
    }
  }
  return Object.freeze(normalized);
}

function monotonicReading(now: () => number, label: string): number {
  const reading = now();
  if (
    typeof reading !== "number"
    || !Number.isFinite(reading)
    || reading < 0
  ) {
    throw new TypeError(`${label} must return a finite non-negative number.`);
  }
  return reading;
}

function parsedJsonObject(parsed: unknown): Record<string, unknown> {
  const cloned = cloneStrictJson(
    parsed,
    "OpenAI completion parsed output",
  );
  if (!cloned || typeof cloned !== "object" || Array.isArray(cloned)) {
    throw new Error(
      "OpenAI completion did not return a parsed JSON object.",
    );
  }
  return cloned as Record<string, unknown>;
}

async function defaultCompletion(
  provider: Readonly<EditorialOpenAIProvider>,
  options: Parameters<EditorialOpenAIJsonCompletion>[1],
): Promise<EditorialOpenAIJsonCompletionResult> {
  const { callJsonCompletion } = require("../openai-client.cjs") as {
    callJsonCompletion: EditorialOpenAIJsonCompletion;
  };
  return callJsonCompletion(provider, options);
}

/**
 * Adapts the shared OpenAI-compatible client to the frozen Dev JSON boundary.
 *
 * The public executor interface carries only the parsed JSON document and the
 * unsigned `response.model` report needed by the formal execution trace. Raw
 * content, reasoning text, credentials, and usage accounting are never copied
 * into the returned value.
 */
export function createEditorialOpenAIJsonAdapter(
  options: EditorialOpenAIJsonAdapterOptions,
): EditorialDevJsonAdapter {
  assertPlainRecord(options, "options");
  const allowedOptionKeys = ["stages"];
  if (options.completion !== undefined) allowedOptionKeys.push("completion");
  if (options.onTelemetry !== undefined) allowedOptionKeys.push("onTelemetry");
  if (options.now !== undefined) allowedOptionKeys.push("now");
  assertExactDataKeys(
    options,
    allowedOptionKeys,
    "options",
    "options contains unsupported fields.",
  );
  if (
    options.completion !== undefined
    && typeof options.completion !== "function"
  ) {
    throw new TypeError("options.completion must be a function.");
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
  const stages = freezeStages(options.stages);
  const completion = options.completion ?? defaultCompletion;
  const onTelemetry = options.onTelemetry;
  const now = options.now ?? (() => performance.now());

  return Object.freeze({
    async generateJson(
      request: EditorialDevJsonGenerationRequest,
    ): Promise<EditorialDevJsonGenerationResult> {
      assertPlainRecord(request, "request");
      if (!STAGES.includes(request.stage)) {
        throw new Error("Editorial JSON stage is not configured.");
      }
      const frozen = stages[request.stage];
      assertRequestIdentity(request, frozen);
      assertSeed(request.seed);
      const temperature = temperatureFromSampling(request.sampling);
      const responseFormat = cloneAndValidateResponseFormat(request);
      strictNonEmptyString(request.systemText, "request.systemText");
      strictNonEmptyString(request.userText, "request.userText");
      ensureNotAborted(request.signal);

      const startedAt = monotonicReading(now, "options.now");
      const result = await completion(frozen.provider, {
        systemText: request.systemText,
        userText: request.userText,
        temperature,
        seed: request.seed,
        responseFormat,
        signal: request.signal,
      });
      const finishedAt = monotonicReading(now, "options.now");
      if (finishedAt < startedAt) {
        throw new Error("options.now returned a non-monotonic reading.");
      }
      ensureNotAborted(request.signal);
      assertPlainRecord(result, "OpenAI completion result");
      const parsed = ownDataValue(
        result,
        "parsed",
        "OpenAI completion result",
        true,
      ).value;
      if (
        "model" in result
        && !Object.prototype.hasOwnProperty.call(result, "model")
      ) {
        throw new Error("OpenAI completion returned inherited identity data.");
      }
      const model = ownDataValue(
        result,
        "model",
        "OpenAI completion result",
      ).value;
      const serverReportedModel = assertServerModel(model, frozen);
      if (
        "usage" in result
        && !Object.prototype.hasOwnProperty.call(result, "usage")
      ) {
        throw new Error("OpenAI completion returned inherited usage data.");
      }
      const usage = normalizeUsageTelemetry(ownDataValue(
        result,
        "usage",
        "OpenAI completion result",
      ).value);
      const output = parsedJsonObject(parsed);
      if (onTelemetry) {
        const telemetry = deepFreeze({
          stage: request.stage,
          identity: frozen.identity,
          elapsedMs: finishedAt - startedAt,
          usage,
        });
        await onTelemetry(telemetry);
        ensureNotAborted(request.signal);
      }
      return deepFreeze({
        parsed: output,
        serverReportedModel,
      }) as EditorialDevJsonGenerationResult;
    },
  });
}
