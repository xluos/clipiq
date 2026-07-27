import {
  canonicalEditorialCasesJson,
} from "./editorial-cases";
import { createHash } from "node:crypto";

export type EditorialEvaluationMachineChainConfiguration = {
  version: 1;
  planId: string;
  sessionId: string;
  generatedAt: number;
  curatorAssessedAt: number;
  criticCreatedAt: number;
  goal: string;
  targetDurationUs: number;
  canvas: {
    width: number;
    height: number;
    fps: number;
  };
  minimumUsefulContentRecall: number;
  methodologyIds: string[];
  sampling: Record<string, unknown>;
  render: {
    quality: "proxy" | "final";
    subtitleMode: "external" | "burn" | "none";
    requestId: string;
    requestedAt: string;
    executor: {
      executorId: string;
      executorVersion: string;
      buildSha256: string;
      configurationSha256: string;
    };
  };
};

export type EditorialEvaluationMachineChainConfigurationEntry = {
  caseId: string;
  seed: number;
  configuration: EditorialEvaluationMachineChainConfiguration;
};

const MACHINE_CHAIN_CONFIGURATION_KEYS = [
  "version",
  "planId",
  "sessionId",
  "generatedAt",
  "curatorAssessedAt",
  "criticCreatedAt",
  "goal",
  "targetDurationUs",
  "canvas",
  "minimumUsefulContentRecall",
  "methodologyIds",
  "sampling",
  "render",
] as const;
const SAFE_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:@/-]{0,255}$/;
const SHA256_PATTERN = /^[a-f0-9]{64}$/;

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value)
    && typeof value === "object"
    && !Array.isArray(value)
    && Object.getPrototypeOf(value) === Object.prototype;
}

function assertExactDataKeys(
  value: Record<string, unknown>,
  expected: readonly string[],
  label: string,
): void {
  const keys: string[] = [];
  for (const key of Reflect.ownKeys(value)) {
    if (typeof key !== "string") {
      throw new TypeError(`${label} contains a symbol field.`);
    }
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (
      !descriptor
      || !descriptor.enumerable
      || !Object.prototype.hasOwnProperty.call(descriptor, "value")
    ) {
      throw new TypeError(`${label} must contain data fields only.`);
    }
    keys.push(key);
  }
  if (
    JSON.stringify(keys.sort())
      !== JSON.stringify([...expected].sort())
  ) {
    throw new TypeError(`${label} contains unknown or missing fields.`);
  }
}

function assertStrictJsonDataTree(
  value: unknown,
  label: string,
  ancestors = new Set<object>(),
): void {
  if (
    value === null
    || typeof value === "string"
    || typeof value === "boolean"
    || (typeof value === "number" && Number.isFinite(value))
  ) {
    return;
  }
  if (typeof value !== "object") {
    throw new TypeError(`${label} must contain JSON data only.`);
  }
  if (ancestors.has(value)) {
    throw new TypeError(`${label} must not contain a cycle.`);
  }
  ancestors.add(value);
  try {
    if (Array.isArray(value)) {
      if (Object.getPrototypeOf(value) !== Array.prototype) {
        throw new TypeError(`${label} must contain plain JSON arrays.`);
      }
      const allowedKeys = new Set<PropertyKey>([
        "length",
        ...Array.from({ length: value.length }, (_, index) => String(index)),
      ]);
      for (const key of Reflect.ownKeys(value)) {
        if (!allowedKeys.has(key)) {
          throw new TypeError(`${label} contains a non-JSON array field.`);
        }
      }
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
            `${label}[${index}] must be an enumerable data field.`,
          );
        }
        assertStrictJsonDataTree(
          descriptor.value,
          `${label}[${index}]`,
          ancestors,
        );
      }
      return;
    }
    const prototype = Object.getPrototypeOf(value);
    if (prototype !== Object.prototype && prototype !== null) {
      throw new TypeError(`${label} must contain plain JSON objects.`);
    }
    for (const key of Reflect.ownKeys(value)) {
      if (typeof key !== "string") {
        throw new TypeError(`${label} contains a symbol field.`);
      }
      const descriptor = Object.getOwnPropertyDescriptor(value, key);
      if (
        !descriptor
        || !descriptor.enumerable
        || !Object.prototype.hasOwnProperty.call(descriptor, "value")
      ) {
        throw new TypeError(`${label}.${key} must be a data field.`);
      }
      assertStrictJsonDataTree(
        descriptor.value,
        `${label}.${key}`,
        ancestors,
      );
    }
  } finally {
    ancestors.delete(value);
  }
}

/**
 * Normalizes the complete configuration that can affect the formal Dev
 * machine chain. The returned object is a detached canonical JSON snapshot.
 */
export function normalizeEditorialDevMachineConfiguration(
  value: unknown,
): EditorialEvaluationMachineChainConfiguration {
  if (!isPlainRecord(value)) {
    throw new TypeError("machineChainConfiguration must be a plain object.");
  }
  assertExactDataKeys(
    value,
    MACHINE_CHAIN_CONFIGURATION_KEYS,
    "machineChainConfiguration",
  );
  assertStrictJsonDataTree(value, "machineChainConfiguration");
  if (value.version !== 1) {
    throw new TypeError("machineChainConfiguration.version must be 1.");
  }
  const strictIdentifier = (field: "planId" | "sessionId"): string => {
    const result = typeof value[field] === "string" ? value[field] : "";
    if (
      !result
      || result !== result.trim()
      || !SAFE_ID_PATTERN.test(result)
      || (field === "planId" && !/^[A-Za-z0-9._-]+$/.test(result))
    ) {
      throw new TypeError(
        `machineChainConfiguration.${field} is invalid.`,
      );
    }
    return result;
  };
  strictIdentifier("planId");
  strictIdentifier("sessionId");
  for (const field of [
    "generatedAt",
    "curatorAssessedAt",
    "criticCreatedAt",
  ] as const) {
    if (!Number.isSafeInteger(value[field]) || Number(value[field]) <= 0) {
      throw new TypeError(
        `machineChainConfiguration.${field} must be positive.`,
      );
    }
  }
  const goal = typeof value.goal === "string" ? value.goal : "";
  if (!goal || goal !== goal.trim()) {
    throw new TypeError(
      "machineChainConfiguration.goal must be a trimmed non-empty string.",
    );
  }
  if (
    !Number.isSafeInteger(value.targetDurationUs)
    || Number(value.targetDurationUs) <= 0
  ) {
    throw new TypeError(
      "machineChainConfiguration.targetDurationUs must be positive.",
    );
  }
  if (!isPlainRecord(value.canvas)) {
    throw new TypeError(
      "machineChainConfiguration.canvas must be a plain object.",
    );
  }
  assertExactDataKeys(
    value.canvas,
    ["width", "height", "fps"],
    "machineChainConfiguration.canvas",
  );
  for (const key of ["width", "height", "fps"] as const) {
    if (!Number.isSafeInteger(value.canvas[key])
      || Number(value.canvas[key]) <= 0) {
      throw new TypeError(
        `machineChainConfiguration.canvas.${key} must be positive.`,
      );
    }
  }
  if (
    typeof value.minimumUsefulContentRecall !== "number"
    || !Number.isFinite(value.minimumUsefulContentRecall)
    || value.minimumUsefulContentRecall < 0.85
    || value.minimumUsefulContentRecall > 1
  ) {
    throw new TypeError(
      "machineChainConfiguration.minimumUsefulContentRecall must be in [0.85, 1].",
    );
  }
  if (
    !Array.isArray(value.methodologyIds)
    || value.methodologyIds.some((item) =>
      typeof item !== "string" || !item || item !== item.trim())
    || new Set(value.methodologyIds).size !== value.methodologyIds.length
  ) {
    throw new TypeError(
      "machineChainConfiguration.methodologyIds must be unique trimmed strings.",
    );
  }
  if (!isPlainRecord(value.sampling) || Object.keys(value.sampling).length === 0) {
    throw new TypeError(
      "machineChainConfiguration.sampling must be a non-empty plain object.",
    );
  }
  if (!isPlainRecord(value.render)) {
    throw new TypeError(
      "machineChainConfiguration.render must be a plain object.",
    );
  }
  assertExactDataKeys(
    value.render,
    [
      "quality",
      "subtitleMode",
      "requestId",
      "requestedAt",
      "executor",
    ],
    "machineChainConfiguration.render",
  );
  if (
    !["proxy", "final"].includes(String(value.render.quality))
    || !["external", "burn", "none"].includes(
      String(value.render.subtitleMode),
    )
  ) {
    throw new TypeError("machineChainConfiguration.render is invalid.");
  }
  const requestId = typeof value.render.requestId === "string"
    ? value.render.requestId
    : "";
  const requestedAt = typeof value.render.requestedAt === "string"
    ? value.render.requestedAt
    : "";
  if (
    !requestId
    || requestId !== requestId.trim()
    || !SAFE_ID_PATTERN.test(requestId)
    || !Number.isFinite(Date.parse(requestedAt))
    || new Date(Date.parse(requestedAt)).toISOString() !== requestedAt
  ) {
    throw new TypeError(
      "machineChainConfiguration.render request identity is invalid.",
    );
  }
  if (!isPlainRecord(value.render.executor)) {
    throw new TypeError(
      "machineChainConfiguration.render.executor must be a plain object.",
    );
  }
  assertExactDataKeys(
    value.render.executor,
    [
      "executorId",
      "executorVersion",
      "buildSha256",
      "configurationSha256",
    ],
    "machineChainConfiguration.render.executor",
  );
  for (const field of ["executorId", "executorVersion"] as const) {
    const fieldValue = value.render.executor[field];
    if (
      typeof fieldValue !== "string"
      || fieldValue !== fieldValue.trim()
      || !SAFE_ID_PATTERN.test(fieldValue)
    ) {
      throw new TypeError(
        `machineChainConfiguration.render.executor.${field} is invalid.`,
      );
    }
  }
  for (const field of ["buildSha256", "configurationSha256"] as const) {
    if (!SHA256_PATTERN.test(String(value.render.executor[field] || ""))) {
      throw new TypeError(
        `machineChainConfiguration.render.executor.${field} must be a SHA-256.`,
      );
    }
  }
  const canonical = canonicalEditorialCasesJson(value);
  return JSON.parse(canonical) as EditorialEvaluationMachineChainConfiguration;
}

export function digestEditorialDevMachineConfiguration(
  value: unknown,
): string {
  return createHash("sha256")
    .update(
      canonicalEditorialCasesJson(
        normalizeEditorialDevMachineConfiguration(value),
      ),
      "utf8",
    )
    .digest("hex");
}

export function editorialDevMachineConfigurationKey(
  caseId: string,
  seed: number,
): string {
  if (
    !caseId
    || caseId !== caseId.trim()
    || !SAFE_ID_PATTERN.test(caseId)
  ) {
    throw new TypeError("machine chain caseId is invalid.");
  }
  if (
    !Number.isSafeInteger(seed)
    || seed < 0
    || seed > 0xffff_ffff
  ) {
    throw new TypeError("machine chain seed must be uint32.");
  }
  return `${caseId}\u0000${seed}`;
}

export function normalizeEditorialDevMachineConfigurationEntries(
  value: unknown,
): EditorialEvaluationMachineChainConfigurationEntry[] {
  if (!Array.isArray(value) || value.length === 0) {
    throw new TypeError(
      "execution profile machineChains must be a non-empty array.",
    );
  }
  const seen = new Set<string>();
  const seenPlanIds = new Set<string>();
  const seenRenderRequestIds = new Set<string>();
  const result = value.map((raw, index) => {
    if (!isPlainRecord(raw)) {
      throw new TypeError(
        `execution profile machineChains[${index}] must be a plain object.`,
      );
    }
    assertExactDataKeys(
      raw,
      ["caseId", "seed", "configuration"],
      `execution profile machineChains[${index}]`,
    );
    const caseId = typeof raw.caseId === "string" ? raw.caseId : "";
    const seed = Number(raw.seed);
    const key = editorialDevMachineConfigurationKey(caseId, seed);
    if (seen.has(key)) {
      throw new TypeError(
        `execution profile machineChains has duplicate caseId/seed: ${caseId}/${seed}.`,
      );
    }
    seen.add(key);
    const configuration =
      normalizeEditorialDevMachineConfiguration(raw.configuration);
    if (seenPlanIds.has(configuration.planId)) {
      throw new TypeError(
        `execution profile machineChains has duplicate planId: ${configuration.planId}.`,
      );
    }
    if (seenRenderRequestIds.has(configuration.render.requestId)) {
      throw new TypeError(
        `execution profile machineChains has duplicate render.requestId: ${configuration.render.requestId}.`,
      );
    }
    seenPlanIds.add(configuration.planId);
    seenRenderRequestIds.add(configuration.render.requestId);
    return {
      caseId,
      seed,
      configuration,
    };
  });
  return result.sort((left, right) =>
    (left.caseId < right.caseId
      ? -1
      : left.caseId > right.caseId
        ? 1
        : 0)
    || left.seed - right.seed);
}

export function digestEditorialDevMachineConfigurationEntries(
  value: unknown,
): string {
  return createHash("sha256")
    .update(
      canonicalEditorialCasesJson(
        normalizeEditorialDevMachineConfigurationEntries(value),
      ),
      "utf8",
    )
    .digest("hex");
}
