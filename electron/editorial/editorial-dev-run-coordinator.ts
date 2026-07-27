import {
  digestEditorialCases,
} from "./editorial-cases";
import {
  digestEditorialDevMachineConfiguration,
  normalizeEditorialDevMachineConfiguration,
} from "./editorial-dev-machine-contract";
import {
  inspectEditorialEvaluationCheckpoint,
  inspectEditorialEvaluationRunPlan,
  type EditorialEvaluationCheckpoint,
  type EditorialEvaluationResumeInspection,
  type EditorialEvaluationRunCheckpoint,
  type EditorialEvaluationRunPlan,
  type EditorialEvaluationRunPlanEntry,
  type EditorialEvaluationRunState,
  type EditorialEvaluationVerifiedArtifact,
} from "./editorial-evaluation-runner";

export const EDITORIAL_DEV_RUN_COORDINATOR_VERSION = 1 as const;

export type EditorialDevRunSelector =
  | "next"
  | { runId: string };

export type EditorialDevVerifiedResumeInspection = {
  /**
   * SHA-256 of the exact checkpoint JSON inspected by the caller. This binds
   * an externally verified resume result to the checkpoint supplied here.
   */
  checkpointDigest: string;
  inspection: EditorialEvaluationResumeInspection;
};

export type EditorialDevMachineRunClassification = Readonly<
  Record<EditorialEvaluationRunState, readonly string[]>
>;

export type EditorialDevMachineExecutionEligibility = Readonly<{
  eligible: boolean;
  errors: readonly string[];
  cacheState?: "cold" | "hot" | "unknown";
}>;

export type EditorialDevMachineCoordinatorProbe = Readonly<{
  planDigest: string;
  runId: string;
  ordinal: number;
  caseId: string;
  seed: number;
}>;

export type EditorialDevMachineCoordinatorInput = {
  plan: unknown;
  /**
   * Authorization pin loaded from outside the RunPlan/artifact root. Internal
   * RunPlan hashes prove consistency only and are not a substitute for this.
   */
  expectedPlanDigest: unknown;
  checkpoint: unknown;
  selector: EditorialDevRunSelector;
  /**
   * Canonical timestamp supplied by the outer CLI boundary. Keeping time out
   * of this module makes the preflight deterministic and side-effect free.
   */
  startedAt: string;
  /**
   * Either verifiedArtifacts or a checkpoint-digest-bound resume inspection
   * is required when an awaiting_human_review sibling is present.
   */
  verifiedArtifacts?: Record<string, EditorialEvaluationVerifiedArtifact>;
  verifiedResumeInspection?: EditorialDevVerifiedResumeInspection;
  /**
   * A zero-side-effect ordering probe for integration tests. It is invoked
   * only after every plan, pin, split, checkpoint, state, and eligibility gate
   * succeeds. Production resolvers should run after this preflight returns.
   */
  resolverProbe?: (probe: EditorialDevMachineCoordinatorProbe) => void;
};

export type EditorialDevMachineCoordinatorPreflight = Readonly<{
  version: typeof EDITORIAL_DEV_RUN_COORDINATOR_VERSION;
  planDigest: string;
  target: Readonly<EditorialEvaluationRunPlanEntry>;
  targetCheckpoint: Readonly<EditorialEvaluationRunCheckpoint>;
  attempt: 1;
  startedAt: string;
  checkpointTemplate: Readonly<EditorialEvaluationCheckpoint>;
  classification: EditorialDevMachineRunClassification;
  eligibility: EditorialDevMachineExecutionEligibility;
  probe: EditorialDevMachineCoordinatorProbe;
}>;

const SHA256_PATTERN = /^[a-f0-9]{64}$/;
const RESERVED_JSON_KEYS = new Set([
  "__proto__",
  "constructor",
  "prototype",
]);
const RUN_STATES = [
  "planned",
  "running",
  "awaiting_human_review",
  "completed",
  "failed",
  "cancelled",
] as const satisfies readonly EditorialEvaluationRunState[];
const REQUIRED_MACHINE_AVAILABILITY_FIELDS = [
  "mediaContentDigest",
  "mediaContentBindings",
  "renderSourceIdentities",
  "mediaProbeDigest",
  "mediaSourceBindings",
  "mediaDurationsUs",
  "mediaWorkload",
  "cacheState",
  "machineChainConfiguration",
  "machineChainConfigurationDigest",
  "evidenceBundleDigest",
  "plannerIdentityDigest",
  "curatorIdentityDigest",
  "criticIdentityDigest",
  "renderTrustStoreDigest",
] as const satisfies readonly (keyof EditorialEvaluationRunPlanEntry)[];
const COORDINATOR_INPUT_FIELDS = [
  "plan",
  "expectedPlanDigest",
  "checkpoint",
  "selector",
  "startedAt",
  "verifiedArtifacts",
  "verifiedResumeInspection",
  "resolverProbe",
] as const;
const REQUIRED_COORDINATOR_INPUT_FIELDS = [
  "plan",
  "expectedPlanDigest",
  "checkpoint",
  "selector",
  "startedAt",
] as const;

type JsonSnapshot =
  | null
  | boolean
  | number
  | string
  | JsonSnapshot[]
  | { [key: string]: JsonSnapshot };

function strictJsonSnapshot(
  value: unknown,
  label: string,
  ancestors = new Set<object>(),
): JsonSnapshot {
  if (
    value === null
    || typeof value === "string"
    || typeof value === "boolean"
    || (typeof value === "number" && Number.isFinite(value))
  ) {
    return value as JsonSnapshot;
  }
  if (!value || typeof value !== "object") {
    throw new TypeError(`${label} must contain JSON data only.`);
  }
  if (ancestors.has(value)) {
    throw new TypeError(`${label} must not contain a cycle.`);
  }
  ancestors.add(value);
  try {
    if (Array.isArray(value)) {
      if (Object.getPrototypeOf(value) !== Array.prototype) {
        throw new TypeError(`${label} must use the ordinary Array prototype.`);
      }
      const lengthDescriptor = Object.getOwnPropertyDescriptor(value, "length");
      if (
        !lengthDescriptor
        || !Object.prototype.hasOwnProperty.call(lengthDescriptor, "value")
        || !Number.isSafeInteger(lengthDescriptor.value)
        || Number(lengthDescriptor.value) < 0
      ) {
        throw new TypeError(`${label} has an invalid array length.`);
      }
      const length = Number(lengthDescriptor.value);
      const expectedKeys = new Set<PropertyKey>([
        "length",
        ...Array.from({ length }, (_, index) => String(index)),
      ]);
      const ownKeys = Reflect.ownKeys(value);
      if (
        ownKeys.length !== expectedKeys.size
        || ownKeys.some((key) => !expectedKeys.has(key))
      ) {
        throw new TypeError(`${label} must be a dense JSON array.`);
      }
      const result: JsonSnapshot[] = [];
      for (let index = 0; index < length; index += 1) {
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
      throw new TypeError(`${label} must use the ordinary Object prototype.`);
    }
    const result: { [key: string]: JsonSnapshot } = {};
    for (const key of Reflect.ownKeys(value)) {
      if (typeof key !== "string") {
        throw new TypeError(`${label} cannot contain symbol fields.`);
      }
      if (RESERVED_JSON_KEYS.has(key)) {
        throw new TypeError(`${label}.${key} is a reserved JSON field.`);
      }
      const descriptor = Object.getOwnPropertyDescriptor(value, key);
      if (
        !descriptor
        || !descriptor.enumerable
        || !Object.prototype.hasOwnProperty.call(descriptor, "value")
      ) {
        throw new TypeError(`${label}.${key} must be an enumerable data field.`);
      }
      Object.defineProperty(result, key, {
        enumerable: true,
        configurable: true,
        writable: true,
        value: strictJsonSnapshot(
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

function deepFreeze<T>(value: T, seen = new Set<object>()): Readonly<T> {
  if (!value || typeof value !== "object" || seen.has(value)) {
    return value as Readonly<T>;
  }
  seen.add(value);
  for (const key of Reflect.ownKeys(value)) {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (
      descriptor
      && Object.prototype.hasOwnProperty.call(descriptor, "value")
    ) {
      deepFreeze(descriptor.value, seen);
    }
  }
  return Object.freeze(value);
}

/**
 * Captures the internal coordinator envelope before inspecting any public
 * artifact. In particular, a late resolverProbe accessor must never become an
 * execution gadget after the plan/checkpoint gates have passed.
 */
function captureCoordinatorInput(
  value: EditorialDevMachineCoordinatorInput,
): EditorialDevMachineCoordinatorInput {
  if (
    !value
    || typeof value !== "object"
    || Array.isArray(value)
    || Object.getPrototypeOf(value) !== Object.prototype
  ) {
    throw new TypeError(
      "coordinator input must use the ordinary Object prototype.",
    );
  }
  const ownKeys = Reflect.ownKeys(value);
  if (
    ownKeys.some((key) =>
      typeof key !== "string"
      || !COORDINATOR_INPUT_FIELDS.includes(
        key as typeof COORDINATOR_INPUT_FIELDS[number],
      ))
  ) {
    throw new TypeError("coordinator input contains unknown fields.");
  }
  const captured: Partial<EditorialDevMachineCoordinatorInput> = {};
  for (const key of ownKeys) {
    if (typeof key !== "string") {
      throw new TypeError("coordinator input cannot contain symbol fields.");
    }
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (
      !descriptor
      || !descriptor.enumerable
      || !Object.prototype.hasOwnProperty.call(descriptor, "value")
    ) {
      throw new TypeError(
        `coordinator input.${key} must be an enumerable data field.`,
      );
    }
    Object.defineProperty(captured, key, {
      enumerable: true,
      configurable: true,
      writable: true,
      value: descriptor.value,
    });
  }
  for (const key of REQUIRED_COORDINATOR_INPUT_FIELDS) {
    if (!Object.prototype.hasOwnProperty.call(captured, key)) {
      throw new TypeError(`coordinator input.${key} is required.`);
    }
  }
  if (
    Object.prototype.hasOwnProperty.call(captured, "resolverProbe")
    && typeof captured.resolverProbe !== "function"
  ) {
    throw new TypeError(
      "coordinator input.resolverProbe must be an own data function.",
    );
  }
  return captured as EditorialDevMachineCoordinatorInput;
}

function exactKeys(
  value: Record<string, unknown>,
  expected: readonly string[],
  label: string,
): void {
  const keys = Object.keys(value).sort();
  if (JSON.stringify(keys) !== JSON.stringify([...expected].sort())) {
    throw new TypeError(`${label} contains unknown or missing fields.`);
  }
}

function strictSha256(value: unknown, label: string): string {
  if (typeof value !== "string" || !SHA256_PATTERN.test(value)) {
    throw new TypeError(`${label} must be an explicit SHA-256 digest.`);
  }
  return value;
}

function canonicalTimestamp(value: unknown, label: string): string {
  if (typeof value !== "string" || !value.trim()) {
    throw new TypeError(`${label} must be a canonical timestamp.`);
  }
  const milliseconds = Date.parse(value);
  if (
    !Number.isFinite(milliseconds)
    || new Date(milliseconds).toISOString() !== value
  ) {
    throw new TypeError(`${label} must be a canonical timestamp.`);
  }
  return value;
}

function strictAvailability(
  value: unknown,
  label: string,
): { status: "available"; value: unknown }
  | { status: "unavailable"; reason: string } {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new TypeError(`${label} must be an availability object.`);
  }
  const record = value as Record<string, unknown>;
  if (record.status === "available") {
    exactKeys(record, ["status", "value"], label);
    return { status: "available", value: record.value };
  }
  if (
    record.status === "unavailable"
    && typeof record.reason === "string"
    && Boolean(record.reason.trim())
  ) {
    exactKeys(record, ["reason", "status"], label);
    return { status: "unavailable", reason: record.reason };
  }
  throw new TypeError(`${label} is malformed.`);
}

function snapshotPlan(value: unknown): EditorialEvaluationRunPlan {
  const snapshot = strictJsonSnapshot(value, "plan");
  const inspection = inspectEditorialEvaluationRunPlan(snapshot);
  if (!inspection.valid) {
    throw new Error(
      `RunPlan integrity inspection failed: ${inspection.errors.join(" ")}`,
    );
  }
  return snapshot as EditorialEvaluationRunPlan;
}

function classifyCheckpointRuns(
  runs: readonly EditorialEvaluationRunCheckpoint[],
): Record<EditorialEvaluationRunState, string[]> {
  const classification: Record<EditorialEvaluationRunState, string[]> = {
    planned: [],
    running: [],
    awaiting_human_review: [],
    completed: [],
    failed: [],
    cancelled: [],
  };
  for (const run of runs) classification[run.status].push(run.runId);
  return classification;
}

function exactRunStateKeys(
  run: EditorialEvaluationRunCheckpoint,
  index: number,
): void {
  const common = [
    "runId",
    "status",
    "attempt",
    "stageMeasurements",
    "artifacts",
  ];
  const expected = run.status === "planned"
    ? common
    : run.status === "running" || run.status === "awaiting_human_review"
      ? [...common, "startedAt"]
      : run.status === "completed"
        ? [...common, "startedAt", "finishedAt"]
        : [...common, "startedAt", "finishedAt", "failure"];
  exactKeys(
    run as unknown as Record<string, unknown>,
    expected,
    `checkpoint.runs[${index}]`,
  );
}

function validateCheckpointIdentityAndState(
  plan: EditorialEvaluationRunPlan,
  value: unknown,
): {
  checkpoint: EditorialEvaluationCheckpoint;
  classification: Record<EditorialEvaluationRunState, string[]>;
} {
  const rawSnapshot = strictJsonSnapshot(value, "checkpoint");
  if (
    !rawSnapshot
    || typeof rawSnapshot !== "object"
    || Array.isArray(rawSnapshot)
  ) {
    throw new TypeError("checkpoint must be a plain JSON object.");
  }
  const snapshot = rawSnapshot as EditorialEvaluationCheckpoint;
  exactKeys(
    snapshot as unknown as Record<string, unknown>,
    ["version", "planDigest", "updatedAt", "runs"],
    "checkpoint",
  );
  if (snapshot.version !== 1 || snapshot.planDigest !== plan.planDigest) {
    throw new Error(
      "checkpoint version/planDigest does not match the pinned RunPlan.",
    );
  }
  canonicalTimestamp(snapshot.updatedAt, "checkpoint.updatedAt");
  if (!Array.isArray(snapshot.runs)) {
    throw new TypeError("checkpoint.runs must be an array.");
  }
  if (snapshot.runs.length !== plan.runs.length) {
    throw new Error("checkpoint must exactly cover every RunPlan run.");
  }
  for (const [index, run] of snapshot.runs.entries()) {
    if (
      !run
      || typeof run !== "object"
      || Array.isArray(run)
      || !RUN_STATES.includes(run.status)
    ) {
      throw new Error(`checkpoint.runs[${index}] has an invalid state.`);
    }
    if (run.runId !== plan.runs[index].runId) {
      throw new Error(
        "checkpoint runId order must exactly match RunPlan.runs.",
      );
    }
    exactRunStateKeys(run, index);
  }
  return {
    checkpoint: snapshot,
    classification: classifyCheckpointRuns(snapshot.runs),
  };
}

function sortedUniqueRunIds(
  value: unknown,
  label: string,
): string[] {
  if (
    !Array.isArray(value)
    || value.some((runId) => typeof runId !== "string" || !runId.trim())
    || new Set(value).size !== value.length
  ) {
    throw new TypeError(`${label} must contain unique runId strings.`);
  }
  const result = [...value] as string[];
  if (JSON.stringify(result) !== JSON.stringify([...result].sort())) {
    throw new TypeError(`${label} must use runner-sorted order.`);
  }
  return result;
}

function assertVerifiedResumeInspection(
  plan: EditorialEvaluationRunPlan,
  checkpoint: EditorialEvaluationCheckpoint,
  value: unknown,
): void {
  const rawSnapshot = strictJsonSnapshot(
    value,
    "verifiedResumeInspection",
  );
  if (
    !rawSnapshot
    || typeof rawSnapshot !== "object"
    || Array.isArray(rawSnapshot)
  ) {
    throw new TypeError("verifiedResumeInspection must be a JSON object.");
  }
  const snapshot = rawSnapshot as EditorialDevVerifiedResumeInspection;
  exactKeys(
    snapshot as unknown as Record<string, unknown>,
    ["checkpointDigest", "inspection"],
    "verifiedResumeInspection",
  );
  const expectedCheckpointDigest = digestEditorialCases(checkpoint);
  if (
    strictSha256(
      snapshot.checkpointDigest,
      "verifiedResumeInspection.checkpointDigest",
    ) !== expectedCheckpointDigest
  ) {
    throw new Error(
      "verifiedResumeInspection is not bound to the exact checkpoint.",
    );
  }
  const inspection = snapshot.inspection;
  if (!inspection || typeof inspection !== "object") {
    throw new TypeError(
      "verifiedResumeInspection.inspection must be an object.",
    );
  }
  exactKeys(
    inspection as unknown as Record<string, unknown>,
    ["compatible", "errors", "completedRunIds", "pendingRunIds"],
    "verifiedResumeInspection.inspection",
  );
  if (
    inspection.compatible !== true
    || !Array.isArray(inspection.errors)
    || inspection.errors.length !== 0
  ) {
    throw new Error(
      "verifiedResumeInspection must be a compatible, error-free result.",
    );
  }
  const completedRunIds = sortedUniqueRunIds(
    inspection.completedRunIds,
    "verifiedResumeInspection.inspection.completedRunIds",
  );
  const pendingRunIds = sortedUniqueRunIds(
    inspection.pendingRunIds,
    "verifiedResumeInspection.inspection.pendingRunIds",
  );
  const expectedCompleted = checkpoint.runs
    .filter((run) => run.status === "completed")
    .map((run) => run.runId)
    .sort();
  const expectedPending = plan.runs
    .filter((run) =>
      checkpoint.runs.find((item) => item.runId === run.runId)?.status
        !== "completed")
    .map((run) => run.runId)
    .sort();
  if (
    JSON.stringify(completedRunIds) !== JSON.stringify(expectedCompleted)
    || JSON.stringify(pendingRunIds) !== JSON.stringify(expectedPending)
  ) {
    throw new Error(
      "verifiedResumeInspection run classification does not match checkpoint.",
    );
  }
}

function validateCheckpointSemantics(
  plan: EditorialEvaluationRunPlan,
  checkpoint: EditorialEvaluationCheckpoint,
  input: Pick<
    EditorialDevMachineCoordinatorInput,
    "verifiedArtifacts" | "verifiedResumeInspection"
  >,
): void {
  const hasAwaiting = checkpoint.runs.some(
    (run) => run.status === "awaiting_human_review",
  );
  if (input.verifiedArtifacts !== undefined) {
    const verifiedArtifacts = strictJsonSnapshot(
      input.verifiedArtifacts,
      "verifiedArtifacts",
    ) as Record<string, EditorialEvaluationVerifiedArtifact>;
    const inspection = inspectEditorialEvaluationCheckpoint(
      plan,
      checkpoint,
      { verifiedArtifacts },
    );
    if (!inspection.compatible) {
      throw new Error(
        `checkpoint inspection failed: ${inspection.errors.join(" ")}`,
      );
    }
    return;
  }
  if (hasAwaiting) {
    if (input.verifiedResumeInspection === undefined) {
      throw new Error(
        "awaiting_human_review siblings require verifiedArtifacts or a checkpoint-bound verifiedResumeInspection.",
      );
    }
    assertVerifiedResumeInspection(
      plan,
      checkpoint,
      input.verifiedResumeInspection,
    );
    return;
  }
  const inspection = inspectEditorialEvaluationCheckpoint(plan, checkpoint);
  if (!inspection.compatible) {
    throw new Error(
      `checkpoint inspection failed: ${inspection.errors.join(" ")}`,
    );
  }
}

function normalizeSelector(value: unknown): EditorialDevRunSelector {
  if (value === "next") return value;
  const snapshot = strictJsonSnapshot(value, "selector");
  if (!snapshot || typeof snapshot !== "object" || Array.isArray(snapshot)) {
    throw new TypeError("selector must be next or an exact runId selector.");
  }
  exactKeys(snapshot, ["runId"], "selector");
  if (typeof snapshot.runId !== "string" || !snapshot.runId.trim()) {
    throw new TypeError("selector.runId must be a non-empty string.");
  }
  return { runId: snapshot.runId };
}

/**
 * Checks whether a target copied from an already-inspected public RunPlan has
 * every machine-side prerequisite needed before constructing publisher input.
 * Human-review/completion/hardware trust deliberately remains outside this
 * gate; it is allowed to be unavailable at the machine-only stage.
 */
export function inspectEditorialDevMachineExecutionEligibility(
  value: unknown,
): EditorialDevMachineExecutionEligibility {
  const errors: string[] = [];
  let target: Record<string, unknown>;
  try {
    const snapshot = strictJsonSnapshot(value, "target");
    if (!snapshot || typeof snapshot !== "object" || Array.isArray(snapshot)) {
      throw new TypeError("target must be a plain JSON object.");
    }
    target = snapshot;
  } catch (error) {
    return deepFreeze({
      eligible: false,
      errors: [
        error instanceof Error ? error.message : "target is invalid.",
      ],
    });
  }
  const availableValues = new Map<string, unknown>();
  for (const field of REQUIRED_MACHINE_AVAILABILITY_FIELDS) {
    try {
      const availability = strictAvailability(
        target[field],
        `target.${field}`,
      );
      if (availability.status !== "available") {
        errors.push(`target.${field} must be available for machine execution.`);
      } else {
        availableValues.set(field, availability.value);
      }
    } catch (error) {
      errors.push(error instanceof Error ? error.message : `${field} invalid.`);
    }
  }
  const cacheState = availableValues.get("cacheState");
  if (
    cacheState !== undefined
    && !["cold", "hot", "unknown"].includes(String(cacheState))
  ) {
    errors.push(
      "target.cacheState must honestly declare cold, hot, or unknown; mixed is not executable.",
    );
  }
  if (
    cacheState !== undefined
    && typeof cacheState !== "string"
  ) {
    errors.push("target.cacheState must be a string.");
  }
  const configuration = availableValues.get("machineChainConfiguration");
  const configurationDigest =
    availableValues.get("machineChainConfigurationDigest");
  if (configuration !== undefined && configurationDigest !== undefined) {
    try {
      const normalized = normalizeEditorialDevMachineConfiguration(
        configuration,
      );
      if (
        strictSha256(
          configurationDigest,
          "target.machineChainConfigurationDigest.value",
        ) !== digestEditorialDevMachineConfiguration(normalized)
      ) {
        errors.push(
          "target machine-chain configuration digest does not match its preimage.",
        );
      }
    } catch (error) {
      errors.push(
        error instanceof Error
          ? error.message
          : "target machine-chain configuration is invalid.",
      );
    }
  }
  return deepFreeze({
    eligible: errors.length === 0,
    errors,
    ...(
      ["cold", "hot", "unknown"].includes(String(cacheState))
      && typeof cacheState === "string"
        ? { cacheState: cacheState as "cold" | "hot" | "unknown" }
        : {}
    ),
  });
}

/**
 * Pure Dev machine-run coordinator preflight.
 *
 * It performs no media reads, resolver calls, model requests, rendering, or
 * checkpoint writes. A successful result is a detached, deeply frozen
 * publisher-input template for one still-planned Dev run.
 */
export function prepareEditorialDevMachineExecution(
  input: EditorialDevMachineCoordinatorInput,
): EditorialDevMachineCoordinatorPreflight {
  const captured = captureCoordinatorInput(input);
  const plan = snapshotPlan(captured.plan);
  const expectedPlanDigest = strictSha256(
    captured.expectedPlanDigest,
    "expectedPlanDigest",
  );
  if (plan.planDigest !== expectedPlanDigest) {
    throw new Error(
      "RunPlan.planDigest does not match the out-of-band expectedPlanDigest.",
    );
  }
  if (
    plan.splits.length !== 1
    || plan.splits[0] !== "dev"
    || plan.runs.some((run) => run.split !== "dev")
  ) {
    throw new Error(
      "Dev machine coordinator accepts an exclusively split=dev RunPlan.",
    );
  }

  const { checkpoint, classification } =
    validateCheckpointIdentityAndState(plan, captured.checkpoint);
  const selector = normalizeSelector(captured.selector);
  const selectedRunId = selector === "next"
    ? classification.planned[0]
    : selector.runId;
  if (!selectedRunId) {
    throw new Error(
      "No planned Dev run is available; awaiting/running/terminal runs are not machine-pending.",
    );
  }
  const targetIndex = plan.runs.findIndex(
    (run) => run.runId === selectedRunId,
  );
  if (targetIndex < 0) {
    throw new Error("selector.runId is not present in the pinned RunPlan.");
  }
  const targetCheckpoint = checkpoint.runs[targetIndex];
  if (targetCheckpoint.status !== "planned") {
    throw new Error(
      `Run ${selectedRunId} is ${targetCheckpoint.status}; coordinator v1 never retries or resumes a non-planned target.`,
    );
  }
  const unsupportedSibling = checkpoint.runs.find(
    (run, index) =>
      index !== targetIndex
      && ["completed", "failed", "cancelled"].includes(run.status),
  );
  if (unsupportedSibling) {
    throw new Error(
      `Publisher v1 does not support ${unsupportedSibling.status} sibling ${unsupportedSibling.runId}.`,
    );
  }

  validateCheckpointSemantics(plan, checkpoint, captured);
  const startedAt = canonicalTimestamp(captured.startedAt, "startedAt");
  if (Date.parse(startedAt) < Date.parse(checkpoint.updatedAt)) {
    throw new Error("startedAt cannot move checkpoint time backwards.");
  }
  const target = plan.runs[targetIndex];
  const eligibility = inspectEditorialDevMachineExecutionEligibility(target);
  if (!eligibility.eligible) {
    throw new Error(
      `Run ${target.runId} is not machine-executable: ${eligibility.errors.join(" ")}`,
    );
  }
  const probe = deepFreeze({
    planDigest: plan.planDigest,
    runId: target.runId,
    ordinal: target.ordinal,
    caseId: target.caseId,
    seed: target.seed,
  });
  const result = deepFreeze({
    version: EDITORIAL_DEV_RUN_COORDINATOR_VERSION,
    planDigest: plan.planDigest,
    target,
    targetCheckpoint,
    attempt: 1 as const,
    startedAt,
    checkpointTemplate: checkpoint,
    classification,
    eligibility,
    probe,
  }) as EditorialDevMachineCoordinatorPreflight;
  captured.resolverProbe?.(probe);
  return result;
}
