import {
  createHash,
  randomUUID,
} from "node:crypto";
import {
  createReadStream,
  createWriteStream,
  promises as fs,
} from "node:fs";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import { Transform } from "node:stream";
import {
  executeEditorialDevMachineChain,
  type EditorialDevExecutorInput,
  type EditorialDevMachineChainResult,
} from "./editorial-dev-executor";
import {
  canonicalEditorialCasesJson,
  digestEditorialCases,
} from "./editorial-cases";
import {
  digestEditorialEvidenceBundle,
} from "./editorial-evidence-bundle";
import {
  digestEditorialDevMachineConfiguration,
  normalizeEditorialDevMachineConfiguration,
} from "./editorial-dev-machine-contract";
import {
  validateEditScriptCriticExecutionIdentity,
} from "../editing/edit-script-reviewer";
import {
  canonicalRenderAttestationJson,
  digestRenderAttestationReceipt,
  inspectRenderAttestationRequest,
  RENDER_ATTESTATION_RECEIPT_SCHEMA,
  RENDER_ATTESTATION_SIGNATURE_ALGORITHM,
  type RenderAttestationRequest,
  type RenderAttestedOutput,
} from "./render-attestation";
import {
  digestProxyFfprobeDocument,
} from "../editing/proxy-renderer";
import type {
  EditorialEvaluationArtifact,
  EditorialEvaluationCheckpoint,
  EditorialEvaluationRunPlan,
  EditorialEvaluationRunPlanEntry,
  EditorialEvaluationRunCheckpoint,
  EditorialEvaluationStageMeasurement,
} from "./editorial-evaluation-runner";
import {
  EDITORIAL_EVALUATION_CHECKPOINT_VERSION,
  EDITORIAL_EVALUATION_RUNNER_VERSION,
  EDITORIAL_EVALUATION_STAGES,
  editorialEvaluationRunId,
  EDITORIAL_EVALUATION_PLAN_VERSION,
  editorialMaterialSourceBindingDigest,
  inspectEditorialEvaluationRunPlan,
} from "./editorial-evaluation-runner";

export const EDITORIAL_DEV_MACHINE_ARTIFACT_KINDS = [
  "evidence_bundle",
  "useful_inventory",
  "edit_plan",
  "edit_script",
  "script_evaluation",
  "proxy",
  "proxy_manifest",
  "ffprobe",
  "render_attestation_request",
  "render_attestation_receipt",
] as const;

export type EditorialDevMachineArtifactKind =
  typeof EDITORIAL_DEV_MACHINE_ARTIFACT_KINDS[number];

export type EditorialDevArtifactRelativePaths = Record<
  EditorialDevMachineArtifactKind,
  string
>;

export type EditorialDevRunPublishProgress = {
  phase:
    | "staging_created"
    | "artifact_written"
    | "run_published"
    | "checkpoint_written";
  artifactKind?: EditorialDevMachineArtifactKind;
};

/**
 * Stable identity for the ordinary directory authorized as artifactRoot.
 *
 * Filesystem bigint values use canonical base-10 strings so this capability
 * remains lossless across JSON/IPC boundaries without relying on JS numbers.
 * Root contents are expected to change during publication, so size and
 * timestamps are deliberately excluded.
 */
export type EditorialDevArtifactRootIdentity = Readonly<{
  realPath: string;
  dev: string;
  ino: string;
  mode: string;
}>;

type EditorialDevRunPublisherInput = {
  result: EditorialDevMachineChainResult;
  plan: EditorialEvaluationRunPlan;
  artifactRoot: string;
  expectedArtifactRootIdentity: EditorialDevArtifactRootIdentity;
  attempt: number;
  startedAt: string;
  planDigest: string;
  updatedAt: string;
  checkpointTemplate: EditorialEvaluationCheckpoint;
  runRelativePath?: string;
  artifactRelativePaths?: EditorialDevArtifactRelativePaths;
  checkpointRelativePath?: string;
  signal?: AbortSignal;
  onProgress?: (progress: EditorialDevRunPublishProgress) => void;
};

export type EditorialDevExecuteAndPublishInput = {
  executorInput: EditorialDevExecutorInput;
  plan: EditorialEvaluationRunPlan;
  /**
   * Optional out-of-band authorization pin. Formal callers should always
   * provide it; embedded RunPlan hashing proves consistency, not authority.
   */
  expectedPlanDigest?: string;
  artifactRoot: string;
  /**
   * Optional only for compatibility with callers that have not yet moved
   * their root preflight into an out-of-band capability. When omitted, this
   * entry point captures the same strict identity before the executor starts
   * and still pins it across execution/publication.
   */
  expectedArtifactRootIdentity?: EditorialDevArtifactRootIdentity;
  attempt: number;
  startedAt: string;
  checkpointTemplate: EditorialEvaluationCheckpoint;
  runRelativePath?: string;
  artifactRelativePaths?: EditorialDevArtifactRelativePaths;
  checkpointRelativePath?: string;
  signal?: AbortSignal;
  onProgress?: (progress: EditorialDevRunPublishProgress) => void;
  now?: () => string;
};

export type EditorialDevRunPublisherResult = {
  runDirectory: string;
  checkpointPath: string;
  checkpointSha256: string;
  checkpointBytes: number;
  checkpoint: EditorialEvaluationCheckpoint;
  runCheckpoint: EditorialEvaluationRunCheckpoint;
  renderTrustStoreDigestSha256: string;
};

export type EditorialDevExecuteAndPublishResult = {
  machineResult: EditorialDevMachineChainResult;
  publication: EditorialDevRunPublisherResult;
};

export class EditorialDevRunPublisherError extends Error {
  readonly code: string;
  readonly runPublished: boolean;
  readonly runDirectory?: string;
  readonly checkpointPath?: string;

  constructor(input: {
    code: string;
    message: string;
    runPublished: boolean;
    runDirectory?: string;
    checkpointPath?: string;
    cause?: unknown;
  }) {
    super(input.message, { cause: input.cause });
    this.name = "EditorialDevRunPublisherError";
    this.code = input.code;
    this.runPublished = input.runPublished;
    this.runDirectory = input.runDirectory;
    this.checkpointPath = input.checkpointPath;
  }
}

const SHA256_PATTERN = /^[a-f0-9]{64}$/;
const CANONICAL_DECIMAL_PATTERN = /^(0|[1-9]\d*)$/;
const SAFE_RUN_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const WINDOWS_RESERVED_COMPONENT =
  /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\..*)?$/i;
const JSON_ARTIFACT_KINDS = [
  "evidence_bundle",
  "useful_inventory",
  "edit_plan",
  "edit_script",
  "script_evaluation",
  "proxy_manifest",
  "ffprobe",
  "render_attestation_request",
  "render_attestation_receipt",
] as const;

type JsonArtifactKind = typeof JSON_ARTIFACT_KINDS[number];

type FileIdentity = {
  sha256: string;
  bytes: number;
};

type StableFileStat = {
  dev: bigint;
  ino: bigint;
  mode: bigint;
  size: bigint;
  mtimeNs: bigint;
  ctimeNs: bigint;
};

type OwnedRunClaim = {
  claimDirectory: string;
  claimPath: string;
  identity: FileIdentity;
  runId: string;
  ownerToken: string;
};

const RUN_CLAIM_DIRECTORY_NAME = ".run-claims";
const RUN_CLAIM_SCHEMA = "clipiq.editorial-dev-run-claim/v1";

function abortError(): Error {
  const error = new Error("Editorial Dev run publication was aborted.");
  error.name = "AbortError";
  return error;
}

function ensureNotAborted(signal?: AbortSignal): void {
  if (signal?.aborted) throw abortError();
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return false;
  }
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function assertExactKeys(
  value: unknown,
  expected: readonly string[],
  label: string,
): asserts value is Record<string, unknown> {
  if (!isPlainRecord(value)) {
    throw new Error(`${label} must be a plain object.`);
  }
  const actual = Object.getOwnPropertyNames(value).sort();
  const sortedExpected = [...expected].sort();
  if (
    actual.length !== sortedExpected.length
    || actual.some((key, index) => key !== sortedExpected[index])
    || Object.getOwnPropertySymbols(value).length > 0
  ) {
    throw new Error(`${label} must contain exactly ${sortedExpected.join(", ")}.`);
  }
  for (const key of actual) {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (!descriptor?.enumerable || !("value" in descriptor)) {
      throw new Error(`${label}.${key} must be an enumerable data field.`);
    }
  }
}

function assertAllowedKeys(
  value: unknown,
  allowed: readonly string[],
  required: readonly string[],
  label: string,
): asserts value is Record<string, unknown> {
  if (!isPlainRecord(value)) {
    throw new Error(`${label} must be a plain object.`);
  }
  const allowedSet = new Set(allowed);
  const actual = Object.getOwnPropertyNames(value);
  const unexpected = actual.filter((key) => !allowedSet.has(key));
  const missing = required.filter((key) =>
    !Object.prototype.hasOwnProperty.call(value, key));
  if (
    unexpected.length > 0
    || missing.length > 0
    || Object.getOwnPropertySymbols(value).length > 0
  ) {
    throw new Error(
      `${label} has unexpected or missing fields${
        unexpected.length > 0 ? `; unexpected: ${unexpected.join(", ")}` : ""
      }${missing.length > 0 ? `; missing: ${missing.join(", ")}` : ""}.`,
    );
  }
  for (const key of actual) {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (!descriptor?.enumerable || !("value" in descriptor)) {
      throw new Error(`${label}.${key} must be an enumerable data field.`);
    }
  }
}

const OMIT_UNDEFINED = Symbol("omit-undefined");

function cloneStrictData(
  value: unknown,
  label: string,
  ancestors: Set<object>,
  arrayElement: boolean,
): unknown | typeof OMIT_UNDEFINED {
  if (value === undefined) {
    return arrayElement ? null : OMIT_UNDEFINED;
  }
  if (
    value === null
    || typeof value === "string"
    || typeof value === "boolean"
  ) {
    return value;
  }
  if (typeof value === "number") {
    if (!Number.isFinite(value)) {
      throw new Error(`${label} contains a non-finite number.`);
    }
    return Object.is(value, -0) ? 0 : value;
  }
  if (!value || typeof value !== "object") {
    throw new Error(`${label} contains a non-data JSON value.`);
  }
  if (ancestors.has(value)) {
    throw new Error(`${label} contains a cycle.`);
  }
  ancestors.add(value);
  try {
    if (Array.isArray(value)) {
      const ownKeys = Reflect.ownKeys(value);
      const items: unknown[] = [];
      for (let index = 0; index < value.length; index += 1) {
        const descriptor = Object.getOwnPropertyDescriptor(value, index);
        if (!descriptor) {
          throw new Error(`${label} contains a sparse array.`);
        }
        if (!descriptor.enumerable || !("value" in descriptor)) {
          throw new Error(
            `${label}[${index}] must be an enumerable data field.`,
          );
        }
        items.push(descriptor.value);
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
        throw new Error(`${label} contains a non-JSON array field.`);
      }
      return items.map((item, index) =>
        cloneStrictData(
          item,
          `${label}[${index}]`,
          ancestors,
          true,
        ));
    }
    if (!isPlainRecord(value)) {
      throw new Error(`${label} contains a non-plain object.`);
    }
    if (Object.getOwnPropertySymbols(value).length > 0) {
      throw new Error(`${label} contains a symbol field.`);
    }
    const result: Record<string, unknown> = {};
    for (const key of Object.getOwnPropertyNames(value)) {
      const descriptor = Object.getOwnPropertyDescriptor(value, key);
      if (!descriptor?.enumerable || !("value" in descriptor)) {
        throw new Error(`${label}.${key} must be an enumerable data field.`);
      }
      const cloned = cloneStrictData(
        descriptor.value,
        `${label}.${key}`,
        ancestors,
        false,
      );
      if (cloned === OMIT_UNDEFINED) continue;
      Object.defineProperty(result, key, {
        configurable: true,
        enumerable: true,
        writable: true,
        value: cloned,
      });
    }
    return result;
  } finally {
    ancestors.delete(value);
  }
}

function deepFreezeData<T>(value: T): T {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    for (const key of Reflect.ownKeys(value)) {
      deepFreezeData((value as Record<PropertyKey, unknown>)[key]);
    }
    Object.freeze(value);
  }
  return value;
}

function strictDataSnapshot<T>(value: T, label: string): T {
  const cloned = cloneStrictData(value, label, new Set(), false);
  if (cloned === OMIT_UNDEFINED) {
    throw new Error(`${label} cannot be undefined.`);
  }
  canonicalRenderAttestationJson(cloned);
  return deepFreezeData(cloned as T);
}

function strictSha256(value: unknown, label: string): string {
  if (typeof value !== "string" || !SHA256_PATTERN.test(value)) {
    throw new Error(`${label} must be a lowercase SHA-256 digest.`);
  }
  return value;
}

function strictPositiveSafeInteger(value: unknown, label: string): number {
  if (!Number.isSafeInteger(value) || Number(value) <= 0) {
    throw new Error(`${label} must be a positive safe integer.`);
  }
  return Number(value);
}

function strictNonNegativeSafeInteger(
  value: unknown,
  label: string,
): number {
  if (!Number.isSafeInteger(value) || Number(value) < 0) {
    throw new Error(`${label} must be a non-negative safe integer.`);
  }
  return Number(value);
}

function strictNonNegativeFiniteNumber(
  value: unknown,
  label: string,
): number {
  if (!Number.isFinite(value) || Number(value) < 0) {
    throw new Error(`${label} must be a non-negative finite number.`);
  }
  return Number(value);
}

function canonicalTimestamp(value: unknown, label: string): string {
  if (typeof value !== "string") {
    throw new Error(`${label} must be a canonical ISO timestamp.`);
  }
  const milliseconds = Date.parse(value);
  if (
    !Number.isFinite(milliseconds)
    || new Date(milliseconds).toISOString() !== value
  ) {
    throw new Error(`${label} must be a canonical ISO timestamp.`);
  }
  return value;
}

function latestCanonicalTimestamp(
  candidates: readonly {
    value: unknown;
    label: string;
  }[],
): string {
  if (candidates.length === 0) {
    throw new Error("at least one timestamp candidate is required.");
  }
  const canonicalCandidates = candidates.map(({ value, label }) =>
    canonicalTimestamp(value, label));
  return canonicalCandidates.reduce((latest, candidate) =>
    Date.parse(candidate) > Date.parse(latest) ? candidate : latest);
}

function sameCanonical(left: unknown, right: unknown): boolean {
  try {
    return canonicalRenderAttestationJson(left)
      === canonicalRenderAttestationJson(right);
  } catch {
    return false;
  }
}

function repeatableJson(value: unknown): string {
  const serialized = JSON.stringify(value);
  if (typeof serialized !== "string") {
    throw new Error("JSON artifact is not serializable.");
  }
  const parsed = JSON.parse(serialized) as unknown;
  canonicalRenderAttestationJson(parsed);
  if (JSON.stringify(parsed) !== serialized) {
    throw new Error("JSON artifact is not repeatably serializable.");
  }
  return serialized;
}

function safeRelativePath(value: unknown, label: string): string {
  if (
    typeof value !== "string"
    || value.length === 0
    || value !== value.trim()
    || value.includes("\0")
    || value.includes("\\")
    || value.includes(":")
    || path.posix.isAbsolute(value)
    || path.win32.isAbsolute(value)
  ) {
    throw new Error(`${label} must be a safe canonical relative path.`);
  }
  const segments = value.split("/");
  for (const segment of segments) {
    if (
      segment.length === 0
      || segment === "."
      || segment === ".."
      || segment !== segment.trim()
      || segment.endsWith(".")
      || /[<>:"|?*]/.test(segment)
      || WINDOWS_RESERVED_COMPONENT.test(segment)
    ) {
      throw new Error(`${label} contains an unsafe path component.`);
    }
  }
  if (path.posix.normalize(value) !== value) {
    throw new Error(`${label} must already be normalized.`);
  }
  return value;
}

function relativePathWithin(parent: string, candidate: string): boolean {
  return candidate.startsWith(`${parent}/`) && candidate.length > parent.length + 1;
}

function absolutePathWithin(root: string, candidate: string): boolean {
  const relative = path.relative(root, candidate);
  return relative === ""
    || (
      relative !== ".."
      && !relative.startsWith(`..${path.sep}`)
      && !path.isAbsolute(relative)
    );
}

function absoluteFromRelative(root: string, relativePath: string): string {
  const resolved = path.resolve(root, ...relativePath.split("/"));
  if (!absolutePathWithin(root, resolved)) {
    throw new Error(`relative path escaped artifactRoot: ${relativePath}`);
  }
  return resolved;
}

async function assertOrdinaryContainedDirectoryChain(input: {
  root: string;
  directoryPath: string;
  label: string;
}): Promise<void> {
  if (!absolutePathWithin(input.root, input.directoryPath)) {
    throw new Error(`${input.label} escaped artifactRoot.`);
  }
  const relative = path.relative(input.root, input.directoryPath);
  let current = input.root;
  for (const segment of relative.split(path.sep).filter(Boolean)) {
    current = path.join(current, segment);
    const metadata = await fs.lstat(current);
    if (!metadata.isDirectory() || metadata.isSymbolicLink()) {
      throw new Error(
        `${input.label} must have an ordinary directory chain.`,
      );
    }
  }
  const realDirectory = await fs.realpath(input.directoryPath);
  if (!absolutePathWithin(input.root, realDirectory)) {
    throw new Error(`${input.label} realpath escaped artifactRoot.`);
  }
}

function defaultRelativePaths(
  runRelativePath: string,
): EditorialDevArtifactRelativePaths {
  return {
    evidence_bundle: `${runRelativePath}/evidence_bundle.json`,
    useful_inventory: `${runRelativePath}/useful_inventory.json`,
    edit_plan: `${runRelativePath}/edit_plan.json`,
    edit_script: `${runRelativePath}/edit_script.json`,
    script_evaluation: `${runRelativePath}/script_evaluation.json`,
    proxy: `${runRelativePath}/proxy.mp4`,
    proxy_manifest: `${runRelativePath}/proxy_manifest.json`,
    ffprobe: `${runRelativePath}/ffprobe.json`,
    render_attestation_request:
      `${runRelativePath}/render_attestation_request.json`,
    render_attestation_receipt:
      `${runRelativePath}/render_attestation_receipt.json`,
  };
}

function normalizeRelativePaths(input: {
  runRelativePath: string;
  paths?: EditorialDevArtifactRelativePaths;
}): EditorialDevArtifactRelativePaths {
  const paths = input.paths || defaultRelativePaths(input.runRelativePath);
  assertExactKeys(
    paths,
    EDITORIAL_DEV_MACHINE_ARTIFACT_KINDS,
    "artifactRelativePaths",
  );
  const normalized = Object.create(null) as EditorialDevArtifactRelativePaths;
  const seen = new Set<string>();
  for (const kind of EDITORIAL_DEV_MACHINE_ARTIFACT_KINDS) {
    const relativePath = safeRelativePath(
      paths[kind],
      `artifactRelativePaths.${kind}`,
    );
    if (!relativePathWithin(input.runRelativePath, relativePath)) {
      throw new Error(
        `artifactRelativePaths.${kind} must stay inside runRelativePath.`,
      );
    }
    if (seen.has(relativePath)) {
      throw new Error(`artifact relativePath is duplicated: ${relativePath}`);
    }
    seen.add(relativePath);
    normalized[kind] = relativePath;
  }
  return normalized;
}

function jsonArtifactValue(
  result: EditorialDevMachineChainResult,
  kind: JsonArtifactKind,
): unknown {
  return kind === "ffprobe"
    ? result.artifacts.ffprobe.document
    : result.artifacts[kind];
}

function assertSignedReceiptChain(
  result: EditorialDevMachineChainResult,
  request: RenderAttestationRequest,
): RenderAttestedOutput {
  const signed = result.artifacts.render_attestation_receipt;
  assertExactKeys(
    signed,
    ["receipt", "receiptDigestSha256", "signature"],
    "render_attestation_receipt",
  );
  assertExactKeys(
    signed.receipt,
    [
      "schemaVersion",
      "requestId",
      "requestDigestSha256",
      "executor",
      "output",
      "startedAt",
      "completedAt",
    ],
    "render_attestation_receipt.receipt",
  );
  assertExactKeys(
    signed.receipt.output,
    ["mediaSha256", "bytes", "ffprobeDigestSha256"],
    "render_attestation_receipt.receipt.output",
  );
  assertExactKeys(
    signed.signature,
    ["algorithm", "keyId", "valueBase64"],
    "render_attestation_receipt.signature",
  );
  canonicalRenderAttestationJson(signed);
  if (
    signed.receipt.schemaVersion !== RENDER_ATTESTATION_RECEIPT_SCHEMA
    || signed.signature.algorithm !== RENDER_ATTESTATION_SIGNATURE_ALGORITHM
    || signed.receipt.requestId !== request.requestId
    || signed.receipt.requestDigestSha256 !== request.requestDigestSha256
    || !sameCanonical(signed.receipt.executor, request.executor)
  ) {
    throw new Error("render receipt is not bound to the current request.");
  }
  const startedAt = canonicalTimestamp(
    signed.receipt.startedAt,
    "render receipt startedAt",
  );
  const completedAt = canonicalTimestamp(
    signed.receipt.completedAt,
    "render receipt completedAt",
  );
  if (
    Date.parse(startedAt) < Date.parse(request.requestedAt)
    || Date.parse(completedAt) < Date.parse(startedAt)
  ) {
    throw new Error("render receipt timestamps are inconsistent.");
  }
  const output = {
    mediaSha256: strictSha256(
      signed.receipt.output.mediaSha256,
      "render receipt output mediaSha256",
    ),
    bytes: strictPositiveSafeInteger(
      signed.receipt.output.bytes,
      "render receipt output bytes",
    ),
    ffprobeDigestSha256: strictSha256(
      signed.receipt.output.ffprobeDigestSha256,
      "render receipt output ffprobeDigestSha256",
    ),
  };
  const receiptDigestSha256 = strictSha256(
    signed.receiptDigestSha256,
    "render receipt digest",
  );
  if (
    digestRenderAttestationReceipt(signed.receipt) !== receiptDigestSha256
    || result.render.receiptDigestSha256 !== receiptDigestSha256
    || result.render.signerKeyId !== signed.signature.keyId
  ) {
    throw new Error("render receipt digest or signer identity drifted.");
  }
  if (
    typeof signed.signature.valueBase64 !== "string"
    || Buffer.from(signed.signature.valueBase64, "base64").length !== 64
    || Buffer.from(signed.signature.valueBase64, "base64").toString("base64")
      !== signed.signature.valueBase64
  ) {
    throw new Error("render receipt signature is not canonical Ed25519 bytes.");
  }
  return output;
}

function assertMachineResult(
  result: EditorialDevMachineChainResult,
): void {
  assertExactKeys(
    result,
    [
      "schemaVersion",
      "runId",
      "caseId",
      "split",
      "seed",
      "status",
      "completed",
      "humanReviewRequired",
      "planner",
      "critic",
      "render",
      "candidates",
      "artifacts",
    ],
    "result",
  );
  if (
    result.schemaVersion !== "clipiq.editorial-dev-machine-chain/v1"
    || result.split !== "dev"
    || result.status !== "awaiting_human_review"
    || result.completed !== false
    || result.humanReviewRequired !== true
  ) {
    throw new Error(
      "result must be an incomplete Dev machine chain awaiting human review.",
    );
  }
  if (
    typeof result.runId !== "string"
    || !SAFE_RUN_ID_PATTERN.test(result.runId)
  ) {
    throw new Error("result.runId is unsafe for publication.");
  }
  if (
    typeof result.caseId !== "string"
    || result.caseId.length === 0
    || !Number.isInteger(result.seed)
    || result.seed < 0
    || result.seed > 0xffff_ffff
  ) {
    throw new Error("result caseId or seed is invalid.");
  }
  assertExactKeys(
    result.render,
    [
      "requestDigestSha256",
      "receiptDigestSha256",
      "signerKeyId",
      "trustStoreDigestSha256",
    ],
    "result.render",
  );
  strictSha256(
    result.render.requestDigestSha256,
    "result.render.requestDigestSha256",
  );
  strictSha256(
    result.render.receiptDigestSha256,
    "result.render.receiptDigestSha256",
  );
  strictSha256(
    result.render.trustStoreDigestSha256,
    "result.render.trustStoreDigestSha256",
  );
  if (
    typeof result.render.signerKeyId !== "string"
    || result.render.signerKeyId.length === 0
  ) {
    throw new Error("result.render.signerKeyId is invalid.");
  }
  assertExactKeys(
    result.artifacts,
    EDITORIAL_DEV_MACHINE_ARTIFACT_KINDS,
    "result.artifacts",
  );
  assertExactKeys(
    result.artifacts.proxy,
    ["outputPath", "sha256", "bytes"],
    "result.artifacts.proxy",
  );
  const proxy = result.artifacts.proxy;
  if (
    typeof proxy.outputPath !== "string"
    || !path.isAbsolute(proxy.outputPath)
  ) {
    throw new Error("proxy.outputPath must be absolute.");
  }
  strictSha256(proxy.sha256, "proxy.sha256");
  strictPositiveSafeInteger(proxy.bytes, "proxy.bytes");

  const requestInspection = inspectRenderAttestationRequest(
    result.artifacts.render_attestation_request,
  );
  if (!requestInspection.valid) {
    throw new Error(
      `render attestation request is invalid: ${
        requestInspection.errors.join("; ")
      }`,
    );
  }
  const request = requestInspection.value;
  if (request.requestDigestSha256 !== result.render.requestDigestSha256) {
    throw new Error("render request digest drifted from machine result.");
  }
  const output = assertSignedReceiptChain(result, request);
  const ffprobeDigestSha256 = digestProxyFfprobeDocument(
    result.artifacts.ffprobe.document,
  );
  if (
    result.artifacts.ffprobe.documentDigestSha256 !== ffprobeDigestSha256
    || output.ffprobeDigestSha256 !== ffprobeDigestSha256
  ) {
    throw new Error("FFprobe document digest drifted from attested output.");
  }
  const manifest = result.artifacts.proxy_manifest;
  if (
    manifest.planId !== request.inputs.plan.planId
    || manifest.planVersion !== request.inputs.plan.planVersion
    || manifest.planDigest !== request.inputs.plan.planSha256
    || manifest.renderDigest !== request.inputs.render.renderDigestSha256
    || manifest.rendererId !== request.inputs.render.rendererId
    || manifest.rendererVersion !== request.inputs.render.rendererVersion
    || manifest.renderConfigurationSha256
      !== request.inputs.render.configurationSha256
    || !sameCanonical(
      manifest.renderSourceIdentities,
      request.inputs.sources,
    )
    || manifest.outputPath !== proxy.outputPath
    || manifest.outputSha256 !== proxy.sha256
    || manifest.outputBytes !== proxy.bytes
    || output.mediaSha256 !== proxy.sha256
    || output.bytes !== proxy.bytes
  ) {
    throw new Error(
      "proxy manifest/request/receipt/output identities are inconsistent.",
    );
  }
}

const EXECUTOR_INPUT_KEYS = [
  "runId",
  "seed",
  "case",
  "expectedCaseDigestSha256",
  "datasetId",
  "evidenceBundle",
  "expectedEvidenceBundleDigestSha256",
  "expectedMaterialContentBindings",
  "expectedMediaSourceBindings",
  "mediaSources",
  "goal",
  "targetDurationUs",
  "canvas",
  "planId",
  "sessionId",
  "generatedAt",
  "curatorAssessedAt",
  "criticCreatedAt",
  "minimumUsefulContentRecall",
  "methodologyIds",
  "curatorModel",
  "plannerModel",
  "criticIdentity",
  "sampling",
  "render",
  "jsonAdapter",
  "renderer",
  "signal",
] as const;

const REQUIRED_EXECUTOR_INPUT_KEYS = EXECUTOR_INPUT_KEYS.filter((key) =>
  ![
    "minimumUsefulContentRecall",
    "methodologyIds",
    "sampling",
    "signal",
  ].includes(key));

const RUN_PLAN_KEYS = [
  "version",
  "runnerVersion",
  "datasetId",
  "casesId",
  "planDigest",
  "datasetDigest",
  "casesDigest",
  "executionIdentityDigest",
  "splits",
  "seeds",
  "runCount",
  "expectedStages",
  "runs",
  "completionEligibility",
] as const;

const RUN_PLAN_ENTRY_KEYS = [
  "runId",
  "ordinal",
  "caseId",
  "split",
  "eventKey",
  "seed",
  "materialKeys",
  "caseDigest",
  "materialManifestDigest",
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
  "humanReviewTrustStoreDigest",
] as const;

function strictTrimmedString(value: unknown, label: string): string {
  if (
    typeof value !== "string"
    || value.length === 0
    || value !== value.trim()
  ) {
    throw new Error(`${label} must be a trimmed non-empty string.`);
  }
  return value;
}

function strictCanonicalDecimal(
  value: unknown,
  label: string,
): string {
  if (
    typeof value !== "string"
    || !CANONICAL_DECIMAL_PATTERN.test(value)
  ) {
    throw new Error(
      `${label} must be a canonical non-negative decimal string.`,
    );
  }
  return value;
}

/**
 * Validates an externally supplied artifact-root capability without invoking
 * accessors or accepting inherited/null-prototype data.
 */
export function createEditorialDevArtifactRootIdentity(
  value: unknown,
): EditorialDevArtifactRootIdentity {
  if (
    !value
    || typeof value !== "object"
    || Array.isArray(value)
    || Object.getPrototypeOf(value) !== Object.prototype
  ) {
    throw new Error(
      "expectedArtifactRootIdentity must use the ordinary Object prototype.",
    );
  }
  assertExactKeys(
    value,
    ["realPath", "dev", "ino", "mode"],
    "expectedArtifactRootIdentity",
  );
  const record = value as Record<string, unknown>;
  const realPath = strictTrimmedString(
    record.realPath,
    "expectedArtifactRootIdentity.realPath",
  );
  if (
    realPath.includes("\0")
    || !path.isAbsolute(realPath)
    || path.resolve(realPath) !== realPath
  ) {
    throw new Error(
      "expectedArtifactRootIdentity.realPath must be an absolute canonical path.",
    );
  }
  return Object.freeze({
    realPath,
    dev: strictCanonicalDecimal(
      record.dev,
      "expectedArtifactRootIdentity.dev",
    ),
    ino: strictCanonicalDecimal(
      record.ino,
      "expectedArtifactRootIdentity.ino",
    ),
    mode: strictCanonicalDecimal(
      record.mode,
      "expectedArtifactRootIdentity.mode",
    ),
  });
}

function sameArtifactRootIdentity(
  left: EditorialDevArtifactRootIdentity,
  right: EditorialDevArtifactRootIdentity,
): boolean {
  return left.realPath === right.realPath
    && left.dev === right.dev
    && left.ino === right.ino
    && left.mode === right.mode;
}

/**
 * Captures an existing ordinary, non-linked root twice and returns a
 * serialization-safe capability. Parent/leaf link drift and inode/mode
 * replacement during capture fail closed.
 */
export async function captureEditorialDevArtifactRootIdentity(
  artifactRootValue: unknown,
): Promise<EditorialDevArtifactRootIdentity> {
  const artifactRoot = strictTrimmedString(
    artifactRootValue,
    "artifactRoot",
  );
  if (!path.isAbsolute(artifactRoot) || artifactRoot.includes("\0")) {
    throw new Error("artifactRoot must be an absolute path.");
  }
  const requestedPath = path.resolve(artifactRoot);
  const inspect = async () => {
    const requested = await fs.lstat(requestedPath, { bigint: true });
    if (!requested.isDirectory() || requested.isSymbolicLink()) {
      throw new Error(
        "artifactRoot must be an existing ordinary non-symlink directory.",
      );
    }
    const realPath = await fs.realpath(requestedPath);
    if (path.resolve(realPath) !== requestedPath) {
      throw new Error(
        "artifactRoot must not resolve through a link or path alias.",
      );
    }
    const resolved = await fs.lstat(realPath, { bigint: true });
    if (
      !resolved.isDirectory()
      || resolved.isSymbolicLink()
      || requested.dev !== resolved.dev
      || requested.ino !== resolved.ino
      || requested.mode !== resolved.mode
    ) {
      throw new Error(
        "artifactRoot changed while its identity was inspected.",
      );
    }
    return createEditorialDevArtifactRootIdentity({
      realPath,
      dev: resolved.dev.toString(10),
      ino: resolved.ino.toString(10),
      mode: resolved.mode.toString(10),
    });
  };
  const first = await inspect();
  const second = await inspect();
  if (!sameArtifactRootIdentity(first, second)) {
    throw new Error(
      "artifactRoot identity changed during stable capture.",
    );
  }
  return first;
}

async function assertEditorialDevArtifactRootIdentity(
  artifactRoot: string,
  expected: EditorialDevArtifactRootIdentity,
): Promise<void> {
  const observed = await captureEditorialDevArtifactRootIdentity(
    artifactRoot,
  );
  if (!sameArtifactRootIdentity(observed, expected)) {
    throw new Error(
      "artifactRoot identity drifted from expectedArtifactRootIdentity.",
    );
  }
}

function assertCanonicalEqual(
  actual: unknown,
  expected: unknown,
  label: string,
): void {
  let equal = false;
  try {
    equal = canonicalEditorialCasesJson(actual)
      === canonicalEditorialCasesJson(expected);
  } catch (error) {
    throw new Error(`${label} is not canonical JSON data.`, {
      cause: error,
    });
  }
  if (!equal) throw new Error(`${label} drifted from the frozen RunPlan.`);
}

function availablePlanValue(
  value: unknown,
  label: string,
): unknown {
  if (!isPlainRecord(value)) {
    throw new Error(`${label} must be an availability object.`);
  }
  if (value.status !== "available") {
    if (value.status === "unavailable") {
      assertExactKeys(value, ["status", "reason"], label);
      throw new Error(`${label} is unavailable.`);
    }
    throw new Error(`${label}.status is invalid.`);
  }
  assertExactKeys(value, ["status", "value"], label);
  return value.value;
}

function assertAvailabilityShape(value: unknown, label: string): void {
  if (!isPlainRecord(value)) {
    throw new Error(`${label} must be an availability object.`);
  }
  if (value.status === "available") {
    assertExactKeys(value, ["status", "value"], label);
    return;
  }
  if (value.status === "unavailable") {
    assertExactKeys(value, ["status", "reason"], label);
    strictTrimmedString(value.reason, `${label}.reason`);
    return;
  }
  throw new Error(`${label}.status is invalid.`);
}

function dataFunction(
  value: unknown,
  key: string,
  label: string,
): (...args: unknown[]) => unknown {
  if (!value || typeof value !== "object") {
    throw new Error(`${label} must be an object.`);
  }
  const descriptor = Object.getOwnPropertyDescriptor(value, key);
  if (
    !descriptor
    || !descriptor.enumerable
    || !("value" in descriptor)
    || typeof descriptor.value !== "function"
  ) {
    throw new Error(`${label}.${key} must be an enumerable data function.`);
  }
  return descriptor.value as (...args: unknown[]) => unknown;
}

function snapshotTrustedPublicKeys(
  value: unknown,
): EditorialDevExecutorInput["render"]["trustedPublicKeys"] {
  if (!Array.isArray(value) || value.length === 0) {
    throw new Error("executorInput.render.trustedPublicKeys must be non-empty.");
  }
  const entries: unknown[] = [];
  for (let index = 0; index < value.length; index += 1) {
    const descriptor = Object.getOwnPropertyDescriptor(value, index);
    if (
      !descriptor
      || !descriptor.enumerable
      || !("value" in descriptor)
    ) {
      throw new Error(
        `executorInput.render.trustedPublicKeys[${index}] must be an enumerable data field.`,
      );
    }
    entries.push(descriptor.value);
  }
  const unexpectedKeys = Reflect.ownKeys(value).filter((key) =>
    key !== "length"
    && !(
      typeof key === "string"
      && /^(0|[1-9]\d*)$/.test(key)
      && Number(key) < value.length
    ));
  if (unexpectedKeys.length > 0) {
    throw new Error(
      "executorInput.render.trustedPublicKeys contains a non-array field.",
    );
  }
  return Object.freeze(entries.map((entry, index) => {
    assertExactKeys(
      entry,
      ["keyId", "executor", "publicKey"],
      `executorInput.render.trustedPublicKeys[${index}]`,
    );
    const publicKeyDescriptor = Object.getOwnPropertyDescriptor(
      entry,
      "publicKey",
    );
    if (
      !publicKeyDescriptor
      || !("value" in publicKeyDescriptor)
      || !publicKeyDescriptor.enumerable
    ) {
      throw new Error(
        `executorInput.render.trustedPublicKeys[${index}].publicKey must be data.`,
      );
    }
    const publicKey = publicKeyDescriptor.value;
    return Object.freeze({
      ...(strictDataSnapshot({
        keyId: entry.keyId,
        executor: entry.executor,
      }, `executorInput.render.trustedPublicKeys[${index}]`) as {
        keyId: string;
        executor: EditorialDevExecutorInput["render"]["executor"];
      }),
      publicKey: Buffer.isBuffer(publicKey)
        ? Buffer.from(publicKey)
        : publicKey,
    });
  }));
}

function snapshotExecutorInput(
  value: EditorialDevExecutorInput,
  publicationSignal?: AbortSignal,
): EditorialDevExecutorInput {
  assertAllowedKeys(
    value,
    EXECUTOR_INPUT_KEYS,
    REQUIRED_EXECUTOR_INPUT_KEYS,
    "executorInput",
  );
  assertAllowedKeys(
    value.render,
    [
      "quality",
      "subtitleMode",
      "requestId",
      "requestedAt",
      "executor",
      "trustedPublicKeys",
      "trustStoreDigestSha256",
    ],
    [
      "requestId",
      "requestedAt",
      "executor",
      "trustedPublicKeys",
      "trustStoreDigestSha256",
    ],
    "executorInput.render",
  );
  if (
    publicationSignal
    && value.signal
    && publicationSignal !== value.signal
  ) {
    throw new Error(
      "executorInput.signal and publication signal must be the same object.",
    );
  }
  const adapterGenerate = dataFunction(
    value.jsonAdapter,
    "generateJson",
    "executorInput.jsonAdapter",
  );
  const rendererPreflight = dataFunction(
    value.renderer,
    "preflight",
    "executorInput.renderer",
  );
  const rendererRender = dataFunction(
    value.renderer,
    "render",
    "executorInput.renderer",
  );
  const trustedPublicKeys = snapshotTrustedPublicKeys(
    value.render.trustedPublicKeys,
  );
  const data = strictDataSnapshot({
    runId: value.runId,
    seed: value.seed,
    case: value.case,
    expectedCaseDigestSha256: value.expectedCaseDigestSha256,
    datasetId: value.datasetId,
    evidenceBundle: value.evidenceBundle,
    expectedEvidenceBundleDigestSha256:
      value.expectedEvidenceBundleDigestSha256,
    expectedMaterialContentBindings:
      value.expectedMaterialContentBindings,
    expectedMediaSourceBindings: value.expectedMediaSourceBindings,
    mediaSources: value.mediaSources,
    goal: value.goal,
    targetDurationUs: value.targetDurationUs,
    canvas: value.canvas,
    planId: value.planId,
    sessionId: value.sessionId,
    generatedAt: value.generatedAt,
    curatorAssessedAt: value.curatorAssessedAt,
    criticCreatedAt: value.criticCreatedAt,
    ...(value.minimumUsefulContentRecall === undefined
      ? {}
      : { minimumUsefulContentRecall: value.minimumUsefulContentRecall }),
    ...(value.methodologyIds === undefined
      ? {}
      : { methodologyIds: value.methodologyIds }),
    curatorModel: value.curatorModel,
    plannerModel: value.plannerModel,
    criticIdentity: value.criticIdentity,
    ...(value.sampling === undefined ? {} : { sampling: value.sampling }),
    render: {
      ...(value.render.quality === undefined
        ? {}
        : { quality: value.render.quality }),
      ...(value.render.subtitleMode === undefined
        ? {}
        : { subtitleMode: value.render.subtitleMode }),
      requestId: value.render.requestId,
      requestedAt: value.render.requestedAt,
      executor: value.render.executor,
      trustStoreDigestSha256: value.render.trustStoreDigestSha256,
    },
  }, "executorInput data") as Omit<
    EditorialDevExecutorInput,
    "jsonAdapter" | "renderer" | "signal"
  >;
  const jsonAdapterReceiver = value.jsonAdapter;
  const rendererReceiver = value.renderer;
  return Object.freeze({
    ...data,
    render: Object.freeze({
      ...data.render,
      trustedPublicKeys,
    }),
    jsonAdapter: Object.freeze({
      generateJson: (request) =>
        Reflect.apply(adapterGenerate, jsonAdapterReceiver, [request]) as
          ReturnType<EditorialDevExecutorInput["jsonAdapter"]["generateJson"]>,
    }),
    renderer: Object.freeze({
      preflight: (request) =>
        Reflect.apply(rendererPreflight, rendererReceiver, [request]) as
          ReturnType<EditorialDevExecutorInput["renderer"]["preflight"]>,
      render: (request) =>
        Reflect.apply(rendererRender, rendererReceiver, [request]) as
          ReturnType<EditorialDevExecutorInput["renderer"]["render"]>,
    }),
    ...((publicationSignal || value.signal)
      ? { signal: publicationSignal || value.signal }
      : {}),
  });
}

function assertRunPlanEntryShape(
  run: EditorialEvaluationRunPlanEntry,
  index: number,
): void {
  assertExactKeys(run, RUN_PLAN_ENTRY_KEYS, `plan.runs[${index}]`);
  strictTrimmedString(run.runId, `plan.runs[${index}].runId`);
  strictTrimmedString(run.caseId, `plan.runs[${index}].caseId`);
  strictTrimmedString(run.eventKey, `plan.runs[${index}].eventKey`);
  if (!Number.isSafeInteger(run.ordinal) || run.ordinal < 0) {
    throw new Error(`plan.runs[${index}].ordinal must be non-negative.`);
  }
  if (
    !Number.isSafeInteger(run.seed)
    || run.seed < 0
    || run.seed > 0xffff_ffff
  ) {
    throw new Error(`plan.runs[${index}].seed must be uint32.`);
  }
  if (!["dev", "holdout", "stress"].includes(run.split)) {
    throw new Error(`plan.runs[${index}].split is invalid.`);
  }
  if (
    !Array.isArray(run.materialKeys)
    || run.materialKeys.length === 0
    || new Set(run.materialKeys).size !== run.materialKeys.length
    || run.materialKeys.some((key) =>
      typeof key !== "string" || !key || key !== key.trim())
  ) {
    throw new Error(
      `plan.runs[${index}].materialKeys must be unique trimmed strings.`,
    );
  }
  strictSha256(run.caseDigest, `plan.runs[${index}].caseDigest`);
  strictSha256(
    run.materialManifestDigest,
    `plan.runs[${index}].materialManifestDigest`,
  );
  for (const [key, value] of Object.entries(run)) {
    if (
      [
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
        "humanReviewTrustStoreDigest",
      ].includes(key)
    ) {
      assertAvailabilityShape(value, `plan.runs[${index}].${key}`);
    }
  }
  const cacheState = availablePlanValue(
    run.cacheState,
    `plan.runs[${index}].cacheState`,
  );
  if (!["cold", "hot", "mixed", "unknown"].includes(String(cacheState))) {
    throw new Error(`plan.runs[${index}].cacheState is invalid.`);
  }
  const configuration = normalizeEditorialDevMachineConfiguration(
    availablePlanValue(
      run.machineChainConfiguration,
      `plan.runs[${index}].machineChainConfiguration`,
    ),
  );
  const configurationDigest = strictSha256(
    availablePlanValue(
      run.machineChainConfigurationDigest,
      `plan.runs[${index}].machineChainConfigurationDigest`,
    ),
    `plan.runs[${index}].machineChainConfigurationDigest.value`,
  );
  if (
    digestEditorialDevMachineConfiguration(configuration)
      !== configurationDigest
  ) {
    throw new Error(
      `plan.runs[${index}] machine-chain configuration digest drifted.`,
    );
  }
}

function validateExecutorAgainstRunPlan(input: {
  executorInput: EditorialDevExecutorInput;
  plan: EditorialEvaluationRunPlan;
  checkpointTemplate: EditorialEvaluationCheckpoint;
  attempt: number;
  startedAt: string;
  runRelativePath?: string;
}): EditorialEvaluationRunPlanEntry {
  const { executorInput, plan } = input;
  assertExactKeys(plan, RUN_PLAN_KEYS, "plan");
  if (plan.version !== EDITORIAL_EVALUATION_PLAN_VERSION) {
    throw new Error("plan.version is not supported.");
  }
  if (plan.runnerVersion !== EDITORIAL_EVALUATION_RUNNER_VERSION) {
    throw new Error("plan.runnerVersion is not supported.");
  }
  strictTrimmedString(plan.datasetId, "plan.datasetId");
  strictTrimmedString(plan.casesId, "plan.casesId");
  const planDigest = strictSha256(plan.planDigest, "plan.planDigest");
  strictSha256(plan.datasetDigest, "plan.datasetDigest");
  strictSha256(plan.casesDigest, "plan.casesDigest");
  strictSha256(
    plan.executionIdentityDigest,
    "plan.executionIdentityDigest",
  );
  if (
    !Array.isArray(plan.runs)
    || !Number.isSafeInteger(plan.runCount)
    || plan.runCount !== plan.runs.length
  ) {
    throw new Error("plan.runCount must equal plan.runs.length.");
  }
  plan.runs.forEach((run, index) => {
    assertRunPlanEntryShape(run, index);
    if (run.ordinal !== index) {
      throw new Error("plan.runs ordinal must equal its array index.");
    }
    const expectedRunId = editorialEvaluationRunId({
      datasetId: plan.datasetId,
      casesId: plan.casesId,
      datasetDigest: plan.datasetDigest,
      casesDigest: plan.casesDigest,
      executionIdentityDigest: plan.executionIdentityDigest,
      run,
    });
    if (run.runId !== expectedRunId) {
      throw new Error("plan runId does not match its complete run identity.");
    }
  });
  const planIds = new Set<string>();
  const renderRequestIds = new Set<string>();
  for (const [index, run] of plan.runs.entries()) {
    const configuration = normalizeEditorialDevMachineConfiguration(
      availablePlanValue(
        run.machineChainConfiguration,
        `plan.runs[${index}].machineChainConfiguration`,
      ),
    );
    if (
      planIds.has(configuration.planId)
      || renderRequestIds.has(configuration.render.requestId)
    ) {
      throw new Error(
        "plan machine-chain planId/render requestId values must be unique.",
      );
    }
    planIds.add(configuration.planId);
    renderRequestIds.add(configuration.render.requestId);
  }
  const runIds = plan.runs.map((run) => run.runId);
  if (new Set(runIds).size !== runIds.length) {
    throw new Error("plan.runs must contain unique runId values.");
  }
  const ordinals = plan.runs.map((run) => run.ordinal);
  if (new Set(ordinals).size !== ordinals.length) {
    throw new Error("plan.runs must contain unique ordinal values.");
  }
  if (
    !Array.isArray(plan.splits)
    || new Set(plan.splits).size !== plan.splits.length
    || !plan.splits.includes("dev")
    || plan.splits.some((split) =>
      !["dev", "holdout", "stress"].includes(String(split)))
    || !Array.isArray(plan.seeds)
    || new Set(plan.seeds).size !== plan.seeds.length
    || plan.seeds.some((seed) =>
      !Number.isSafeInteger(seed)
      || seed < 0
      || seed > 0xffff_ffff)
  ) {
    throw new Error("plan splits/seeds are not a unique frozen selection.");
  }
  const runSplits = [...new Set(plan.runs.map((run) => run.split))].sort();
  const frozenSplits = [...plan.splits].sort();
  const runSeeds = [...new Set(plan.runs.map((run) => run.seed))]
    .sort((left, right) => left - right);
  const frozenSeeds = [...plan.seeds].sort((left, right) => left - right);
  if (
    JSON.stringify(frozenSplits) !== JSON.stringify(runSplits)
    || JSON.stringify(frozenSeeds) !== JSON.stringify(runSeeds)
  ) {
    throw new Error(
      "plan splits/seeds must exactly equal the selection represented by runs.",
    );
  }
  if (
    !Array.isArray(plan.expectedStages)
    || plan.expectedStages.length !== EDITORIAL_EVALUATION_STAGES.length
    || plan.expectedStages.some(
      (stage, index) => stage !== EDITORIAL_EVALUATION_STAGES[index],
    )
  ) {
    throw new Error("plan.expectedStages drifted from the runner contract.");
  }
  assertAvailabilityShape(
    plan.completionEligibility,
    "plan.completionEligibility",
  );
  if (plan.completionEligibility.status === "available") {
    if (!isPlainRecord(plan.completionEligibility.value)) {
      throw new Error(
        "plan.completionEligibility.value must be an object.",
      );
    }
    assertExactKeys(
      plan.completionEligibility.value,
      ["mediaContentVerified", "reproducibleProvenance"],
      "plan.completionEligibility.value",
    );
    if (
      plan.completionEligibility.value.mediaContentVerified !== true
      || plan.completionEligibility.value.reproducibleProvenance !== true
    ) {
      throw new Error(
        "available plan.completionEligibility must contain two true proofs.",
      );
    }
  }
  const stablePlan = {
    version: plan.version,
    runnerVersion: plan.runnerVersion,
    datasetId: plan.datasetId,
    casesId: plan.casesId,
    datasetDigest: plan.datasetDigest,
    casesDigest: plan.casesDigest,
    executionIdentityDigest: plan.executionIdentityDigest,
    splits: plan.splits,
    seeds: plan.seeds,
    expectedStages: plan.expectedStages,
    runs: plan.runs,
    completionEligibility:
      plan.completionEligibility.status === "available"
        ? {
          status: "available" as const,
          value: plan.completionEligibility.value,
        }
        : { status: "unavailable" as const },
  };
  if (digestEditorialCases(stablePlan) !== planDigest) {
    throw new Error(
      "plan.planDigest does not match the complete public RunPlan preimage.",
    );
  }
  const publicPlanInspection = inspectEditorialEvaluationRunPlan(plan);
  if (!publicPlanInspection.valid) {
    throw new Error(
      [
        "plan failed the shared public RunPlan integrity contract:",
        ...publicPlanInspection.errors,
      ].join(" "),
    );
  }
  if (input.checkpointTemplate.planDigest !== planDigest) {
    throw new Error(
      "plan.planDigest does not match checkpointTemplate.planDigest.",
    );
  }
  const targets = plan.runs.filter((run) =>
    run.runId === executorInput.runId);
  if (targets.length !== 1) {
    throw new Error("plan must contain exactly one executorInput.runId.");
  }
  const target = targets[0];
  if (target.split !== "dev" || executorInput.case.split !== "dev") {
    throw new Error("executeAndPublish only accepts split=dev.");
  }
  if (
    target.caseId !== executorInput.case.id
    || target.eventKey !== executorInput.case.eventKey
    || target.seed !== executorInput.seed
    || !plan.seeds.includes(target.seed)
    || !plan.splits.includes(target.split)
  ) {
    throw new Error("executor run/case/event/seed drifted from the RunPlan.");
  }
  assertCanonicalEqual(
    target.materialKeys,
    executorInput.case.materialKeys,
    "executor materialKeys",
  );
  const caseDigest = digestEditorialCases(executorInput.case);
  if (
    target.caseDigest !== caseDigest
    || executorInput.expectedCaseDigestSha256 !== caseDigest
  ) {
    throw new Error("executor case digest drifted from the RunPlan.");
  }
  strictSha256(
    target.materialManifestDigest,
    "plan target materialManifestDigest",
  );

  const evidenceDigest = digestEditorialEvidenceBundle(
    executorInput.evidenceBundle,
  );
  const plannedEvidenceDigest = availablePlanValue(
    target.evidenceBundleDigest,
    "plan target evidenceBundleDigest",
  );
  if (
    plannedEvidenceDigest !== evidenceDigest
    || executorInput.expectedEvidenceBundleDigestSha256 !== evidenceDigest
  ) {
    throw new Error("executor evidence digest drifted from the RunPlan.");
  }
  const contentBindings = availablePlanValue(
    target.mediaContentBindings,
    "plan target mediaContentBindings",
  );
  assertCanonicalEqual(
    contentBindings,
    executorInput.expectedMaterialContentBindings,
    "executor media content bindings",
  );
  const sourceBindings = availablePlanValue(
    target.mediaSourceBindings,
    "plan target mediaSourceBindings",
  );
  assertCanonicalEqual(
    sourceBindings,
    executorInput.expectedMediaSourceBindings,
    "executor media source bindings",
  );

  const materialKeys = executorInput.case.materialKeys;
  if (
    Object.keys(executorInput.mediaSources).length !== materialKeys.length
    || materialKeys.some((key) =>
      !Object.prototype.hasOwnProperty.call(executorInput.mediaSources, key))
  ) {
    throw new Error("executor mediaSources do not exactly cover materialKeys.");
  }
  const expectedContentBindings: Record<string, string> = {};
  const expectedSourceBindings: Record<string, string> = {};
  const expectedDurations: Record<string, number> = {};
  const expectedRenderSources: Record<string, {
    mediaSha256: string;
    bytes: number;
    ffprobeDigestSha256: string;
  }> = {};
  for (const materialKey of materialKeys) {
    const source = executorInput.mediaSources[materialKey];
    expectedContentBindings[materialKey] = strictSha256(
      source.mediaSha256,
      `executorInput.mediaSources.${materialKey}.mediaSha256`,
    );
    expectedSourceBindings[materialKey] =
      editorialMaterialSourceBindingDigest(materialKey, source.sourcePath);
    expectedDurations[materialKey] = strictPositiveSafeInteger(
      source.durationUs,
      `executorInput.mediaSources.${materialKey}.durationUs`,
    );
    expectedRenderSources[materialKey] = {
      mediaSha256: source.mediaSha256,
      bytes: strictPositiveSafeInteger(
        source.bytes,
        `executorInput.mediaSources.${materialKey}.bytes`,
      ),
      ffprobeDigestSha256: strictSha256(
        source.ffprobeDigestSha256,
        `executorInput.mediaSources.${materialKey}.ffprobeDigestSha256`,
      ),
    };
  }
  assertCanonicalEqual(
    contentBindings,
    expectedContentBindings,
    "plan target mediaContentBindings",
  );
  assertCanonicalEqual(
    sourceBindings,
    expectedSourceBindings,
    "plan target mediaSourceBindings",
  );
  assertCanonicalEqual(
    availablePlanValue(
      target.mediaDurationsUs,
      "plan target mediaDurationsUs",
    ),
    expectedDurations,
    "plan target mediaDurationsUs",
  );
  assertCanonicalEqual(
    availablePlanValue(
      target.renderSourceIdentities,
      "plan target renderSourceIdentities",
    ),
    expectedRenderSources,
    "plan target renderSourceIdentities",
  );
  const plannedContentDigest = availablePlanValue(
    target.mediaContentDigest,
    "plan target mediaContentDigest",
  );
  const expectedContentDigest = digestEditorialCases(
    materialKeys.map((materialKey) => ({
      materialKey,
      sha256: expectedContentBindings[materialKey],
    })),
  );
  if (plannedContentDigest !== expectedContentDigest) {
    throw new Error("plan target mediaContentDigest drifted.");
  }
  strictSha256(
    availablePlanValue(
      target.mediaProbeDigest,
      "plan target mediaProbeDigest",
    ),
    "plan target mediaProbeDigest.value",
  );
  const workload = availablePlanValue(
    target.mediaWorkload,
    "plan target mediaWorkload",
  );
  assertExactKeys(
    workload,
    ["totalBytes", "totalDurationSec", "estimatedSourceFrames"],
    "plan target mediaWorkload.value",
  );
  const expectedTotalBytes = Object.values(expectedRenderSources)
    .reduce((total, source) => total + source.bytes, 0);
  const expectedTotalDurationUs = Object.values(expectedDurations)
    .reduce((total, durationUs) => total + durationUs, 0);
  if (
    workload.totalBytes !== expectedTotalBytes
    || !Number.isFinite(workload.totalDurationSec)
    || Math.abs(
      Number(workload.totalDurationSec) * 1_000_000
        - expectedTotalDurationUs,
    ) > materialKeys.length
    || !Number.isSafeInteger(workload.estimatedSourceFrames)
    || Number(workload.estimatedSourceFrames) <= 0
  ) {
    throw new Error("plan target mediaWorkload drifted from mediaSources.");
  }

  const plannedMachineConfiguration =
    normalizeEditorialDevMachineConfiguration(
      availablePlanValue(
        target.machineChainConfiguration,
        "plan target machineChainConfiguration",
      ),
    );
  const plannedMachineConfigurationDigest = strictSha256(
    availablePlanValue(
      target.machineChainConfigurationDigest,
      "plan target machineChainConfigurationDigest",
    ),
    "plan target machineChainConfigurationDigest.value",
  );
  if (
    digestEditorialDevMachineConfiguration(plannedMachineConfiguration)
      !== plannedMachineConfigurationDigest
  ) {
    throw new Error(
      "plan target machineChainConfiguration digest drifted.",
    );
  }
  const actualMachineConfiguration =
    normalizeEditorialDevMachineConfiguration({
      version: 1,
      planId: executorInput.planId,
      sessionId: executorInput.sessionId,
      generatedAt: executorInput.generatedAt,
      curatorAssessedAt: executorInput.curatorAssessedAt,
      criticCreatedAt: executorInput.criticCreatedAt,
      goal: executorInput.goal,
      targetDurationUs: executorInput.targetDurationUs,
      canvas: executorInput.canvas,
      minimumUsefulContentRecall:
        executorInput.minimumUsefulContentRecall ?? 0.85,
      methodologyIds: executorInput.methodologyIds ?? [],
      sampling: executorInput.sampling ?? { temperature: 0 },
      render: {
        quality: executorInput.render.quality ?? "proxy",
        subtitleMode: executorInput.render.subtitleMode ?? "external",
        requestId: executorInput.render.requestId,
        requestedAt: executorInput.render.requestedAt,
        executor: executorInput.render.executor,
      },
    });
  if (
    digestEditorialDevMachineConfiguration(actualMachineConfiguration)
      !== plannedMachineConfigurationDigest
  ) {
    throw new Error(
      "executor machine-chain configuration drifted from the RunPlan.",
    );
  }
  assertCanonicalEqual(
    plannedMachineConfiguration,
    actualMachineConfiguration,
    "executor machine-chain configuration",
  );

  for (const [label, identity] of [
    ["executorInput.plannerModel", executorInput.plannerModel],
    ["executorInput.curatorModel", executorInput.curatorModel],
  ] as const) {
    assertExactKeys(
      identity,
      ["provider", "model", "revision"],
      label,
    );
    strictTrimmedString(identity.provider, `${label}.provider`);
    strictTrimmedString(identity.model, `${label}.model`);
    strictTrimmedString(identity.revision, `${label}.revision`);
  }
  const plannerDigest = digestEditorialCases(executorInput.plannerModel);
  const curatorDigest = digestEditorialCases(executorInput.curatorModel);
  const criticIdentity = validateEditScriptCriticExecutionIdentity(
    executorInput.criticIdentity,
  );
  if (
    availablePlanValue(
      target.plannerIdentityDigest,
      "plan target plannerIdentityDigest",
    ) !== plannerDigest
    || availablePlanValue(
      target.curatorIdentityDigest,
      "plan target curatorIdentityDigest",
    ) !== curatorDigest
    || availablePlanValue(
      target.criticIdentityDigest,
      "plan target criticIdentityDigest",
    ) !== criticIdentity.digest
  ) {
    throw new Error("executor model identity drifted from the RunPlan.");
  }
  const plannedRenderTrustDigest = availablePlanValue(
    target.renderTrustStoreDigest,
    "plan target renderTrustStoreDigest",
  );
  if (
    plannedRenderTrustDigest !== strictSha256(
      executorInput.render.trustStoreDigestSha256,
      "executorInput.render.trustStoreDigestSha256",
    )
  ) {
    throw new Error("executor render trust store drifted from the RunPlan.");
  }
  const cacheState = availablePlanValue(
    target.cacheState,
    "plan target cacheState",
  );
  if (!["cold", "hot", "unknown"].includes(String(cacheState))) {
    throw new Error(
      "plan target cacheState must be cold, hot, or unknown.",
    );
  }

  const runRelativePath = safeRelativePath(
    input.runRelativePath || `runs/${executorInput.runId}`,
    "runRelativePath",
  );
  if (path.posix.basename(runRelativePath) !== executorInput.runId) {
    throw new Error("runRelativePath must end with executorInput.runId.");
  }
  validateCheckpointTemplate({
    template: input.checkpointTemplate,
    plan,
    planDigest,
    runId: executorInput.runId,
    attempt: input.attempt,
    startedAt: input.startedAt,
    runRelativePath,
  });
  return target;
}

function assertMachineResultBindings(input: {
  result: EditorialDevMachineChainResult;
  executorInput: EditorialDevExecutorInput;
  target: EditorialEvaluationRunPlanEntry;
}): void {
  const { result, executorInput, target } = input;
  if (
    result.runId !== target.runId
    || result.caseId !== target.caseId
    || result.seed !== target.seed
  ) {
    throw new Error("executor result identity drifted from the RunPlan.");
  }
  assertExactKeys(
    result.planner,
    [
      "provider",
      "model",
      "revision",
      "promptDigestSha256",
      "inputDigestSha256",
    ],
    "result.planner",
  );
  assertCanonicalEqual(
    {
      provider: result.planner.provider,
      model: result.planner.model,
      revision: result.planner.revision,
    },
    executorInput.plannerModel,
    "executor result planner identity",
  );
  strictSha256(
    result.planner.promptDigestSha256,
    "result.planner.promptDigestSha256",
  );
  strictSha256(
    result.planner.inputDigestSha256,
    "result.planner.inputDigestSha256",
  );
  assertExactKeys(
    result.critic,
    ["identity", "inputDigestSha256", "independentFromPlanner"],
    "result.critic",
  );
  assertCanonicalEqual(
    validateEditScriptCriticExecutionIdentity(result.critic.identity),
    validateEditScriptCriticExecutionIdentity(executorInput.criticIdentity),
    "executor result critic identity",
  );
  strictSha256(
    result.critic.inputDigestSha256,
    "result.critic.inputDigestSha256",
  );
  if (typeof result.critic.independentFromPlanner !== "boolean") {
    throw new Error("result.critic.independentFromPlanner must be boolean.");
  }
  if (
    result.render.trustStoreDigestSha256
      !== executorInput.render.trustStoreDigestSha256
  ) {
    throw new Error("executor result render trust store drifted.");
  }
  assertCanonicalEqual(
    result.artifacts.evidence_bundle,
    executorInput.evidenceBundle,
    "executor result evidence bundle",
  );
}

async function bigintStat(filePath: string): Promise<StableFileStat> {
  const metadata = await fs.stat(filePath, { bigint: true });
  return {
    dev: metadata.dev,
    ino: metadata.ino,
    mode: metadata.mode,
    size: metadata.size,
    mtimeNs: metadata.mtimeNs,
    ctimeNs: metadata.ctimeNs,
  };
}

function sameStableStat(left: StableFileStat, right: StableFileStat): boolean {
  return left.dev === right.dev
    && left.ino === right.ino
    && left.mode === right.mode
    && left.size === right.size
    && left.mtimeNs === right.mtimeNs
    && left.ctimeNs === right.ctimeNs;
}

async function sha256File(
  filePath: string,
  signal?: AbortSignal,
): Promise<FileIdentity> {
  ensureNotAborted(signal);
  const hash = createHash("sha256");
  let bytes = 0;
  await new Promise<void>((resolve, reject) => {
    const input = createReadStream(filePath);
    const onAbort = () => input.destroy(abortError());
    signal?.addEventListener("abort", onAbort, { once: true });
    input.on("data", (chunk: Buffer) => {
      hash.update(chunk);
      bytes += chunk.length;
    });
    input.once("error", (error) => {
      signal?.removeEventListener("abort", onAbort);
      reject(error);
    });
    input.once("end", () => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    });
  });
  return { sha256: hash.digest("hex"), bytes };
}

async function measureStableOrdinaryFile(
  filePath: string,
  signal?: AbortSignal,
): Promise<FileIdentity> {
  ensureNotAborted(signal);
  const initialLink = await fs.lstat(filePath);
  if (!initialLink.isFile() || initialLink.isSymbolicLink()) {
    throw new Error("published artifact must be an ordinary non-symlink file.");
  }
  const handle = await fs.open(filePath, "r");
  try {
    const before = await handle.stat({ bigint: true });
    const beforeIdentity: StableFileStat = {
      dev: before.dev,
      ino: before.ino,
      mode: before.mode,
      size: before.size,
      mtimeNs: before.mtimeNs,
      ctimeNs: before.ctimeNs,
    };
    const hash = createHash("sha256");
    let bytes = 0;
    await new Promise<void>((resolve, reject) => {
      const stream = handle.createReadStream({ autoClose: false });
      const onAbort = () => stream.destroy(abortError());
      signal?.addEventListener("abort", onAbort, { once: true });
      stream.on("data", (chunk: Buffer) => {
        hash.update(chunk);
        bytes += chunk.length;
      });
      stream.once("error", (error) => {
        signal?.removeEventListener("abort", onAbort);
        reject(error);
      });
      stream.once("end", () => {
        signal?.removeEventListener("abort", onAbort);
        resolve();
      });
    });
    const after = await handle.stat({ bigint: true });
    const afterIdentity: StableFileStat = {
      dev: after.dev,
      ino: after.ino,
      mode: after.mode,
      size: after.size,
      mtimeNs: after.mtimeNs,
      ctimeNs: after.ctimeNs,
    };
    const currentLink = await fs.lstat(filePath);
    const currentPathIdentity = await bigintStat(filePath);
    if (
      !currentLink.isFile()
      || currentLink.isSymbolicLink()
      || !sameStableStat(beforeIdentity, afterIdentity)
      || !sameStableStat(afterIdentity, currentPathIdentity)
    ) {
      throw new Error("published artifact changed while it was measured.");
    }
    return { sha256: hash.digest("hex"), bytes };
  } finally {
    await handle.close();
  }
}

async function syncFile(filePath: string): Promise<void> {
  const handle = await fs.open(filePath, "r+");
  try {
    await handle.sync();
  } finally {
    await handle.close();
  }
}

async function syncDirectory(directoryPath: string): Promise<void> {
  const handle = await fs.open(directoryPath, "r");
  try {
    await handle.sync();
  } catch (error) {
    if (
      process.platform === "win32"
      && error
      && typeof error === "object"
      && "code" in error
      && ["EPERM", "EINVAL", "ENOTSUP"].includes(String(error.code))
    ) {
      return;
    }
    throw error;
  } finally {
    await handle.close();
  }
}

async function writeCanonicalJson(input: {
  filePath: string;
  value: unknown;
  mode?: number;
  signal?: AbortSignal;
}): Promise<FileIdentity> {
  ensureNotAborted(input.signal);
  // Preserve schema-defined insertion order and the normal JSON omission of
  // explicit optional undefined fields. Strict plain-data validation applies
  // to the round-tripped value that is actually written.
  const serialized = repeatableJson(input.value);
  const bytes = Buffer.from(serialized, "utf8");
  if (bytes.length === 0) {
    throw new Error("canonical JSON artifact cannot be empty.");
  }
  const expected = {
    sha256: createHash("sha256").update(bytes).digest("hex"),
    bytes: bytes.length,
  };
  const handle = await fs.open(input.filePath, "wx", input.mode);
  let complete = false;
  try {
    ensureNotAborted(input.signal);
    await handle.writeFile(bytes);
    ensureNotAborted(input.signal);
    await handle.sync();
    complete = true;
  } finally {
    await handle.close();
    if (!complete) {
      await fs.rm(input.filePath, { force: true }).catch(() => undefined);
    }
  }
  const measured = await sha256File(input.filePath, input.signal);
  if (
    measured.sha256 !== expected.sha256
    || measured.bytes !== expected.bytes
  ) {
    throw new Error("canonical JSON artifact changed after write.");
  }
  return measured;
}

async function copyAttestedProxy(input: {
  sourcePath: string;
  targetPath: string;
  expected: FileIdentity;
  signal?: AbortSignal;
}): Promise<FileIdentity> {
  ensureNotAborted(input.signal);
  const sourceLink = await fs.lstat(input.sourcePath);
  if (!sourceLink.isFile() || sourceLink.isSymbolicLink()) {
    throw new Error("proxy source must be an ordinary file.");
  }
  const sourceHandle = await fs.open(input.sourcePath, "r");
  try {
    const before = await sourceHandle.stat({ bigint: true });
    const beforeIdentity: StableFileStat = {
      dev: before.dev,
      ino: before.ino,
      mode: before.mode,
      size: before.size,
      mtimeNs: before.mtimeNs,
      ctimeNs: before.ctimeNs,
    };
    const hash = createHash("sha256");
    let bytes = 0;
    const hashing = new Transform({
      transform(chunk: Buffer, _encoding, callback) {
        hash.update(chunk);
        bytes += chunk.length;
        callback(null, chunk);
      },
    });
    await pipeline(
      sourceHandle.createReadStream({ autoClose: false }),
      hashing,
      createWriteStream(input.targetPath, { flags: "wx" }),
      { signal: input.signal },
    );
    const after = await sourceHandle.stat({ bigint: true });
    const afterIdentity: StableFileStat = {
      dev: after.dev,
      ino: after.ino,
      mode: after.mode,
      size: after.size,
      mtimeNs: after.mtimeNs,
      ctimeNs: after.ctimeNs,
    };
    const currentLink = await fs.lstat(input.sourcePath);
    const currentPathIdentity = await bigintStat(input.sourcePath);
    const copied = { sha256: hash.digest("hex"), bytes };
    if (
      !currentLink.isFile()
      || currentLink.isSymbolicLink()
      || !sameStableStat(beforeIdentity, afterIdentity)
      || !sameStableStat(afterIdentity, currentPathIdentity)
      || copied.sha256 !== input.expected.sha256
      || copied.bytes !== input.expected.bytes
    ) {
      throw new Error(
        "proxy source drifted or does not match the attested SHA/bytes.",
      );
    }
  } finally {
    await sourceHandle.close();
  }
  await syncFile(input.targetPath);
  const measured = await sha256File(input.targetPath, input.signal);
  if (
    measured.sha256 !== input.expected.sha256
    || measured.bytes !== input.expected.bytes
  ) {
    throw new Error("published proxy does not match the attested identity.");
  }
  return measured;
}

async function pathExists(filePath: string): Promise<boolean> {
  try {
    await fs.lstat(filePath);
    return true;
  } catch (error) {
    if (
      error
      && typeof error === "object"
      && "code" in error
      && ["ENOENT", "ENOTDIR"].includes(String(error.code))
    ) {
      return false;
    }
    throw error;
  }
}

async function acquireRunClaim(input: {
  artifactRoot: string;
  expectedArtifactRootIdentity: EditorialDevArtifactRootIdentity;
  runId: string;
  signal?: AbortSignal;
}): Promise<OwnedRunClaim> {
  ensureNotAborted(input.signal);
  await assertEditorialDevArtifactRootIdentity(
    input.artifactRoot,
    input.expectedArtifactRootIdentity,
  );
  const claimDirectory = path.join(
    input.artifactRoot,
    RUN_CLAIM_DIRECTORY_NAME,
  );
  await fs.mkdir(claimDirectory, { recursive: true, mode: 0o700 });
  await assertEditorialDevArtifactRootIdentity(
    input.artifactRoot,
    input.expectedArtifactRootIdentity,
  );
  await assertOrdinaryContainedDirectoryChain({
    root: input.artifactRoot,
    directoryPath: claimDirectory,
    label: "run claim directory",
  });
  if (process.platform !== "win32") {
    await assertEditorialDevArtifactRootIdentity(
      input.artifactRoot,
      input.expectedArtifactRootIdentity,
    );
    await fs.chmod(claimDirectory, 0o700);
  }
  const ownerToken = randomUUID();
  const claimPath = path.join(claimDirectory, `${input.runId}.claim.json`);
  let identity: FileIdentity | undefined;
  try {
    await assertEditorialDevArtifactRootIdentity(
      input.artifactRoot,
      input.expectedArtifactRootIdentity,
    );
    identity = await writeCanonicalJson({
      filePath: claimPath,
      value: {
        schemaVersion: RUN_CLAIM_SCHEMA,
        runId: input.runId,
        ownerToken,
      },
      mode: 0o600,
    });
    await assertEditorialDevArtifactRootIdentity(
      input.artifactRoot,
      input.expectedArtifactRootIdentity,
    );
    await syncDirectory(claimDirectory);
    await assertEditorialDevArtifactRootIdentity(
      input.artifactRoot,
      input.expectedArtifactRootIdentity,
    );
    ensureNotAborted(input.signal);
    return {
      claimDirectory,
      claimPath,
      identity,
      runId: input.runId,
      ownerToken,
    };
  } catch (error) {
    if (identity) {
      const claim = {
        claimDirectory,
        claimPath,
        identity,
        runId: input.runId,
        ownerToken,
      };
      try {
        await releaseOwnedRunClaim(
          claim,
          input.expectedArtifactRootIdentity,
        );
      } catch (cleanupError) {
        throw new AggregateError(
          [error, cleanupError],
          "run claim acquisition failed and owned-claim cleanup also failed.",
        );
      }
    }
    throw error;
  }
}

async function verifyOwnedRunClaim(
  claim: OwnedRunClaim,
  signal?: AbortSignal,
): Promise<void> {
  ensureNotAborted(signal);
  const before = await measureStableOrdinaryFile(claim.claimPath, signal);
  const claimBytes = await fs.readFile(claim.claimPath);
  const after = await measureStableOrdinaryFile(claim.claimPath, signal);
  const observedSha256 = createHash("sha256")
    .update(claimBytes)
    .digest("hex");
  if (
    before.sha256 !== claim.identity.sha256
    || before.bytes !== claim.identity.bytes
    || after.sha256 !== claim.identity.sha256
    || after.bytes !== claim.identity.bytes
    || claimBytes.length !== claim.identity.bytes
    || observedSha256 !== claim.identity.sha256
  ) {
    throw new Error(
      "owned run claim changed during stable ownership verification.",
    );
  }
  const value = JSON.parse(claimBytes.toString("utf8")) as unknown;
  assertExactKeys(
    value,
    ["schemaVersion", "runId", "ownerToken"],
    "owned run claim",
  );
  if (
    value.schemaVersion !== RUN_CLAIM_SCHEMA
    || value.runId !== claim.runId
    || value.ownerToken !== claim.ownerToken
  ) {
    throw new Error("owned run claim schema or ownership token drifted.");
  }
}

async function releaseOwnedRunClaim(
  claim: OwnedRunClaim,
  expectedArtifactRootIdentity: EditorialDevArtifactRootIdentity,
  signal?: AbortSignal,
): Promise<void> {
  await assertEditorialDevArtifactRootIdentity(
    expectedArtifactRootIdentity.realPath,
    expectedArtifactRootIdentity,
  );
  await verifyOwnedRunClaim(claim, signal);
  await assertEditorialDevArtifactRootIdentity(
    expectedArtifactRootIdentity.realPath,
    expectedArtifactRootIdentity,
  );
  await fs.unlink(claim.claimPath);
  await assertEditorialDevArtifactRootIdentity(
    expectedArtifactRootIdentity.realPath,
    expectedArtifactRootIdentity,
  );
  await syncDirectory(claim.claimDirectory);
  await assertEditorialDevArtifactRootIdentity(
    expectedArtifactRootIdentity.realPath,
    expectedArtifactRootIdentity,
  );
}

async function publishFileNoReplace(
  temporaryPath: string,
  targetPath: string,
  expectedArtifactRootIdentity: EditorialDevArtifactRootIdentity,
): Promise<void> {
  await assertEditorialDevArtifactRootIdentity(
    expectedArtifactRootIdentity.realPath,
    expectedArtifactRootIdentity,
  );
  const temporaryMetadata = await fs.lstat(temporaryPath);
  if (
    !temporaryMetadata.isFile()
    || temporaryMetadata.isSymbolicLink()
  ) {
    throw new Error(
      "checkpoint temporary path must be an ordinary non-symlink file.",
    );
  }
  await assertEditorialDevArtifactRootIdentity(
    expectedArtifactRootIdentity.realPath,
    expectedArtifactRootIdentity,
  );
  await fs.link(temporaryPath, targetPath);
  await assertEditorialDevArtifactRootIdentity(
    expectedArtifactRootIdentity.realPath,
    expectedArtifactRootIdentity,
  );
  const targetMetadata = await fs.lstat(targetPath);
  if (!targetMetadata.isFile() || targetMetadata.isSymbolicLink()) {
    throw new Error(
      "atomically published checkpoint is not an ordinary file.",
    );
  }
  await assertEditorialDevArtifactRootIdentity(
    expectedArtifactRootIdentity.realPath,
    expectedArtifactRootIdentity,
  );
  await fs.unlink(temporaryPath);
}

async function removeOwnedStaging(
  stagingDirectory: string,
  runParentDirectory: string,
  prefix: string,
  expectedArtifactRootIdentity: EditorialDevArtifactRootIdentity,
): Promise<void> {
  if (
    path.dirname(stagingDirectory) !== runParentDirectory
    || !path.basename(stagingDirectory).startsWith(prefix)
  ) {
    throw new Error("refusing to clean an unowned staging directory.");
  }
  await assertEditorialDevArtifactRootIdentity(
    expectedArtifactRootIdentity.realPath,
    expectedArtifactRootIdentity,
  );
  await fs.rm(stagingDirectory, { recursive: true, force: true });
}

function artifactTargetInStaging(input: {
  stagingDirectory: string;
  runRelativePath: string;
  artifactRelativePath: string;
}): string {
  const suffix = input.artifactRelativePath
    .slice(input.runRelativePath.length + 1);
  const result = path.resolve(
    input.stagingDirectory,
    ...suffix.split("/"),
  );
  if (!absolutePathWithin(input.stagingDirectory, result)) {
    throw new Error("artifact target escaped staging directory.");
  }
  return result;
}

async function verifyExactArtifactDirectory(input: {
  directoryPath: string;
  runRelativePath: string;
  relativePaths: EditorialDevArtifactRelativePaths;
  artifacts: EditorialEvaluationArtifact[];
  signal?: AbortSignal;
}): Promise<void> {
  ensureNotAborted(input.signal);
  const rootLink = await fs.lstat(input.directoryPath);
  if (!rootLink.isDirectory() || rootLink.isSymbolicLink()) {
    throw new Error(
      "published artifact root must be an ordinary non-symlink directory.",
    );
  }
  if (
    input.artifacts.length !== EDITORIAL_DEV_MACHINE_ARTIFACT_KINDS.length
  ) {
    throw new Error("published artifact identity set is not exact.");
  }
  const expected = new Map<string, FileIdentity>();
  const expectedDirectories = new Set<string>();
  for (
    let index = 0;
    index < EDITORIAL_DEV_MACHINE_ARTIFACT_KINDS.length;
    index += 1
  ) {
    const kind = EDITORIAL_DEV_MACHINE_ARTIFACT_KINDS[index];
    const artifact = input.artifacts[index];
    if (
      artifact.kind !== kind
      || artifact.relativePath !== input.relativePaths[kind]
      || artifact.bytes === undefined
    ) {
      throw new Error("published artifact identity order or path drifted.");
    }
    const suffix = input.relativePaths[kind]
      .slice(input.runRelativePath.length + 1);
    const identity = {
      sha256: strictSha256(
        artifact.sha256,
        `artifact ${kind} sha256`,
      ),
      bytes: strictPositiveSafeInteger(
        artifact.bytes,
        `artifact ${kind} bytes`,
      ),
    };
    if (expected.has(suffix)) {
      throw new Error("published artifact relative path is duplicated.");
    }
    expected.set(suffix, identity);
    const segments = suffix.split("/");
    for (let depth = 1; depth < segments.length; depth += 1) {
      expectedDirectories.add(segments.slice(0, depth).join("/"));
    }
  }
  const observed = new Set<string>();
  const walk = async (
    directoryPath: string,
    relativeDirectory: string,
  ): Promise<void> => {
    ensureNotAborted(input.signal);
    const entries = await fs.readdir(directoryPath, { withFileTypes: true });
    for (const entry of entries) {
      ensureNotAborted(input.signal);
      const relativeEntry = relativeDirectory
        ? `${relativeDirectory}/${entry.name}`
        : entry.name;
      const entryPath = path.join(directoryPath, entry.name);
      const metadata = await fs.lstat(entryPath);
      if (metadata.isSymbolicLink()) {
        throw new Error(
          `published artifact tree contains a symlink: ${relativeEntry}`,
        );
      }
      if (metadata.isDirectory()) {
        if (!expectedDirectories.has(relativeEntry)) {
          throw new Error(
            `published artifact tree contains an unexpected directory: ${relativeEntry}`,
          );
        }
        await walk(entryPath, relativeEntry);
        continue;
      }
      if (!metadata.isFile()) {
        throw new Error(
          `published artifact tree contains a non-file entry: ${relativeEntry}`,
        );
      }
      const expectedIdentity = expected.get(relativeEntry);
      if (!expectedIdentity || observed.has(relativeEntry)) {
        throw new Error(
          `published artifact tree contains an unexpected file: ${relativeEntry}`,
        );
      }
      const measured = await measureStableOrdinaryFile(
        entryPath,
        input.signal,
      );
      if (
        measured.sha256 !== expectedIdentity.sha256
        || measured.bytes !== expectedIdentity.bytes
      ) {
        throw new Error(
          `published artifact identity changed: ${relativeEntry}`,
        );
      }
      observed.add(relativeEntry);
    }
  };
  await walk(input.directoryPath, "");
  if (
    observed.size !== expected.size
    || [...expected.keys()].some((relativePath) => !observed.has(relativePath))
  ) {
    throw new Error(
      "published artifact tree does not contain exactly the 10 expected files.",
    );
  }
}

function validateCompletedStageMeasurement(
  measurement: EditorialEvaluationStageMeasurement,
  index: number,
  observedStages: Set<string>,
): void {
  const label = `checkpointTemplate target stageMeasurements[${index}]`;
  assertAllowedKeys(
    measurement,
    [
      "stage",
      "status",
      "elapsedMs",
      "inputBytes",
      "outputBytes",
      "mediaDurationSec",
      "processedFrames",
      "inputTokens",
      "outputTokens",
      "process",
      "resources",
      "cache",
      "error",
    ],
    ["stage", "status", "elapsedMs"],
    label,
  );
  if (
    !EDITORIAL_EVALUATION_STAGES.includes(
      measurement.stage as typeof EDITORIAL_EVALUATION_STAGES[number],
    )
    || observedStages.has(measurement.stage)
  ) {
    throw new Error(`${label}.stage must be known and unique.`);
  }
  observedStages.add(measurement.stage);
  if (measurement.status !== "completed") {
    throw new Error(
      `${label}.status must be completed; failed, cancelled, and unavailable measurements cannot be published.`,
    );
  }
  if (
    !Number.isFinite(measurement.elapsedMs)
    || Number(measurement.elapsedMs) <= 0
  ) {
    throw new Error(`${label}.elapsedMs must be a positive finite number.`);
  }
  for (const field of [
    "inputBytes",
    "outputBytes",
    "processedFrames",
    "inputTokens",
    "outputTokens",
  ] as const) {
    if (measurement[field] !== undefined) {
      strictNonNegativeSafeInteger(
        measurement[field],
        `${label}.${field}`,
      );
    }
  }
  if (measurement.mediaDurationSec !== undefined) {
    strictNonNegativeFiniteNumber(
      measurement.mediaDurationSec,
      `${label}.mediaDurationSec`,
    );
  }
  if (measurement.error !== undefined) {
    throw new Error(`${label} completed state cannot contain error.`);
  }
  if (measurement.process !== undefined) {
    assertAllowedKeys(
      measurement.process,
      ["exitCode", "signal", "peakCpuPercent"],
      [],
      `${label}.process`,
    );
    if (
      measurement.process.exitCode !== undefined
      && (
        !Number.isSafeInteger(measurement.process.exitCode)
        || measurement.process.exitCode !== 0
      )
    ) {
      throw new Error(`${label}.process.exitCode must be zero when present.`);
    }
    if (
      measurement.process.signal !== undefined
      && (
        typeof measurement.process.signal !== "string"
        || measurement.process.signal.trim().length > 0
      )
    ) {
      throw new Error(`${label}.process.signal cannot report a failure.`);
    }
    if (measurement.process.peakCpuPercent !== undefined) {
      strictNonNegativeFiniteNumber(
        measurement.process.peakCpuPercent,
        `${label}.process.peakCpuPercent`,
      );
    }
  }
  if (measurement.resources !== undefined) {
    assertAllowedKeys(
      measurement.resources,
      ["peakRssBytes", "peakVramBytes", "peakTemporaryBytes"],
      [],
      `${label}.resources`,
    );
    for (const field of [
      "peakRssBytes",
      "peakVramBytes",
      "peakTemporaryBytes",
    ] as const) {
      if (measurement.resources[field] !== undefined) {
        strictNonNegativeSafeInteger(
          measurement.resources[field],
          `${label}.resources.${field}`,
        );
      }
    }
  }
  if (measurement.cache !== undefined) {
    assertAllowedKeys(
      measurement.cache,
      ["state", "hitCount", "missCount"],
      ["state"],
      `${label}.cache`,
    );
    if (
      !["cold", "hot", "mixed", "unknown"].includes(
        measurement.cache.state,
      )
    ) {
      throw new Error(`${label}.cache.state is invalid.`);
    }
    for (const field of ["hitCount", "missCount"] as const) {
      if (measurement.cache[field] !== undefined) {
        strictNonNegativeSafeInteger(
          measurement.cache[field],
          `${label}.cache.${field}`,
        );
      }
    }
  }
}

function validateTargetRunState(
  run: EditorialEvaluationRunCheckpoint,
  input: {
    attempt: number;
    startedAt: string;
  },
): void {
  if (run.status !== "planned" && run.status !== "running") {
    throw new Error(
      "checkpointTemplate target run must still be planned or running.",
    );
  }
  assertExactKeys(
    run,
    run.status === "planned"
      ? [
        "runId",
        "status",
        "attempt",
        "stageMeasurements",
        "artifacts",
      ]
      : [
        "runId",
        "status",
        "attempt",
        "startedAt",
        "stageMeasurements",
        "artifacts",
      ],
    "checkpointTemplate target run",
  );
  if (
    run.status === "planned"
    && (run.attempt !== 0 || input.attempt !== 1)
  ) {
    throw new Error(
      "publishing a planned run must advance attempt from 0 to 1.",
    );
  }
  if (
    run.status === "running"
    && (
      run.attempt !== input.attempt
      || run.startedAt !== input.startedAt
    )
  ) {
    throw new Error(
      "running checkpoint attempt/startedAt must match the machine result publication.",
    );
  }
  if (!Array.isArray(run.stageMeasurements)) {
    throw new Error(
      "checkpointTemplate target stageMeasurements must be an array.",
    );
  }
  if (run.status === "planned" && run.stageMeasurements.length > 0) {
    throw new Error(
      "checkpointTemplate planned target cannot contain stage measurements.",
    );
  }
  const observedStages = new Set<string>();
  run.stageMeasurements.forEach((measurement, index) =>
    validateCompletedStageMeasurement(
      measurement,
      index,
      observedStages,
    ));
  if (!Array.isArray(run.artifacts) || run.artifacts.length > 0) {
    throw new Error(
      "checkpointTemplate target artifacts must be empty before publication.",
    );
  }
}

function createCheckpoint(input: {
  template: EditorialEvaluationCheckpoint;
  planDigest: string;
  updatedAt: string;
  runId: string;
  attempt: number;
  startedAt: string;
  artifacts: EditorialEvaluationArtifact[];
}): {
  checkpoint: EditorialEvaluationCheckpoint;
  runCheckpoint: EditorialEvaluationRunCheckpoint;
} {
  const targetRun = input.template.runs.find(
    (run) => run.runId === input.runId,
  );
  if (!targetRun) {
    throw new Error("checkpointTemplate target run disappeared.");
  }
  const runCheckpoint: EditorialEvaluationRunCheckpoint = {
    runId: input.runId,
    status: "awaiting_human_review",
    attempt: input.attempt,
    startedAt: input.startedAt,
    stageMeasurements: targetRun.stageMeasurements.map((measurement) =>
      structuredClone(measurement)),
    artifacts: input.artifacts.map((artifact) => ({ ...artifact })),
  };
  return {
    runCheckpoint,
    checkpoint: {
      version: EDITORIAL_EVALUATION_CHECKPOINT_VERSION,
      planDigest: input.planDigest,
      updatedAt: input.updatedAt,
      runs: input.template.runs.map((run) =>
        run.runId === input.runId
          ? runCheckpoint
          : structuredClone(run)),
    },
  };
}

function validateNonTargetRunState(
  run: EditorialEvaluationRunCheckpoint,
  index: number,
): void {
  const label = `checkpointTemplate.runs[${index}]`;
  if (
    !["planned", "running", "awaiting_human_review"].includes(run.status)
  ) {
    throw new Error(
      `${label}.status must be planned, running, or awaiting_human_review.`,
    );
  }
  assertExactKeys(
    run,
    run.status === "planned"
      ? [
        "runId",
        "status",
        "attempt",
        "stageMeasurements",
        "artifacts",
      ]
      : [
        "runId",
        "status",
        "attempt",
        "startedAt",
        "stageMeasurements",
        "artifacts",
      ],
    label,
  );
  if (run.status === "planned") {
    if (run.attempt !== 0) {
      throw new Error(`${label}.attempt must be zero while planned.`);
    }
  } else {
    strictPositiveSafeInteger(run.attempt, `${label}.attempt`);
    canonicalTimestamp(run.startedAt, `${label}.startedAt`);
  }
  if (!Array.isArray(run.stageMeasurements)) {
    throw new Error(`${label}.stageMeasurements must be an array.`);
  }
  const observedStages = new Set<string>();
  run.stageMeasurements.forEach((measurement, measurementIndex) =>
    validateCompletedStageMeasurement(
      measurement,
      measurementIndex,
      observedStages,
    ));
  if (run.status === "planned" && run.stageMeasurements.length > 0) {
    throw new Error(`${label} cannot contain stage measurements.`);
  }
  if (!Array.isArray(run.artifacts)) {
    throw new Error(`${label}.artifacts must be an array.`);
  }
  if (run.status !== "awaiting_human_review") {
    if (run.artifacts.length > 0) {
      throw new Error(
        `${label} cannot contain artifacts before awaiting_human_review.`,
      );
    }
    return;
  }
  const kinds = new Set<string>();
  const relativePaths = new Set<string>();
  for (const [artifactIndex, artifact] of run.artifacts.entries()) {
    const artifactLabel = `${label}.artifacts[${artifactIndex}]`;
    assertExactKeys(
      artifact,
      ["kind", "sha256", "bytes", "relativePath"],
      artifactLabel,
    );
    if (
      !EDITORIAL_DEV_MACHINE_ARTIFACT_KINDS.includes(
        artifact.kind as EditorialDevMachineArtifactKind,
      )
      || kinds.has(artifact.kind)
    ) {
      throw new Error(`${artifactLabel}.kind is invalid or duplicated.`);
    }
    kinds.add(artifact.kind);
    strictSha256(artifact.sha256, `${artifactLabel}.sha256`);
    strictPositiveSafeInteger(artifact.bytes, `${artifactLabel}.bytes`);
    const relativePath = safeRelativePath(
      artifact.relativePath,
      `${artifactLabel}.relativePath`,
    );
    if (relativePaths.has(relativePath)) {
      throw new Error(`${artifactLabel}.relativePath is duplicated.`);
    }
    relativePaths.add(relativePath);
  }
  if (
    kinds.size !== EDITORIAL_DEV_MACHINE_ARTIFACT_KINDS.length
    || EDITORIAL_DEV_MACHINE_ARTIFACT_KINDS.some((kind) => !kinds.has(kind))
  ) {
    throw new Error(
      `${label} must contain exactly the formal machine artifact set.`,
    );
  }
}

function validateCheckpointTemplate(input: {
  template: EditorialEvaluationCheckpoint;
  plan: EditorialEvaluationRunPlan;
  planDigest: string;
  runId: string;
  attempt: number;
  startedAt: string;
  updatedAt?: string;
  runRelativePath: string;
}): void {
  assertExactKeys(
    input.template,
    ["version", "planDigest", "updatedAt", "runs"],
    "checkpointTemplate",
  );
  repeatableJson(input.template);
  if (
    input.template.version !== EDITORIAL_EVALUATION_CHECKPOINT_VERSION
    || input.template.planDigest !== input.planDigest
  ) {
    throw new Error(
      "checkpointTemplate version/planDigest does not match the frozen plan.",
    );
  }
  const templateUpdatedAt = canonicalTimestamp(
    input.template.updatedAt,
    "checkpointTemplate.updatedAt",
  );
  if (
    input.updatedAt !== undefined
    && Date.parse(canonicalTimestamp(input.updatedAt, "updatedAt"))
      < Date.parse(templateUpdatedAt)
  ) {
    throw new Error("updatedAt cannot move checkpoint time backwards.");
  }
  if (!Array.isArray(input.template.runs)) {
    throw new Error("checkpointTemplate.runs must be an array.");
  }
  const runIds = input.template.runs.map((run) => run?.runId);
  if (
    runIds.some((runId) =>
      typeof runId !== "string" || !SAFE_RUN_ID_PATTERN.test(runId))
    || new Set(runIds).size !== runIds.length
  ) {
    throw new Error("checkpointTemplate runId values must be safe and unique.");
  }
  const plannedRunIds = input.plan.runs.map((run) => run.runId);
  if (
    runIds.length !== plannedRunIds.length
    || runIds.some((runId, index) => runId !== plannedRunIds[index])
  ) {
    throw new Error(
      "checkpointTemplate runId order must exactly match plan.runs.",
    );
  }
  const target = input.template.runs.filter(
    (run) => run.runId === input.runId,
  );
  if (target.length !== 1) {
    throw new Error(
      "checkpointTemplate must contain exactly one target runId.",
    );
  }
  validateTargetRunState(target[0], {
    attempt: input.attempt,
    startedAt: input.startedAt,
  });
  for (const [index, run] of input.template.runs.entries()) {
    if (run.status === "completed") {
      throw new Error(
        "Dev machine checkpointTemplate cannot contain completed runs.",
      );
    }
    if (run.runId === input.runId) continue;
    validateNonTargetRunState(run, index);
    for (const artifact of run.artifacts) {
      if (
        [
          "run_manifest",
          "human_operations",
          "human_review_bundle",
          "human_review_campaign",
          "final_choice",
        ].includes(artifact.kind)
      ) {
        throw new Error(
          "Dev machine checkpointTemplate cannot contain human/completion artifacts.",
        );
      }
      if (
        typeof artifact.relativePath === "string"
        && (
          artifact.relativePath === input.runRelativePath
          || relativePathWithin(
            input.runRelativePath,
            artifact.relativePath,
          )
        )
      ) {
        throw new Error(
          "another checkpoint run already owns the target run directory.",
        );
      }
    }
  }
}

async function verifyExistingAwaitingCheckpointRuns(input: {
  artifactRoot: string;
  expectedArtifactRootIdentity: EditorialDevArtifactRootIdentity;
  checkpointTemplate: EditorialEvaluationCheckpoint;
  targetRunId: string;
  signal?: AbortSignal;
}): Promise<void> {
  ensureNotAborted(input.signal);
  if (input.artifactRoot !== input.expectedArtifactRootIdentity.realPath) {
    throw new Error(
      "artifactRoot must equal expectedArtifactRootIdentity.realPath.",
    );
  }
  await assertEditorialDevArtifactRootIdentity(
    input.artifactRoot,
    input.expectedArtifactRootIdentity,
  );
  for (const run of input.checkpointTemplate.runs) {
    if (
      run.runId === input.targetRunId
      || run.status !== "awaiting_human_review"
    ) {
      continue;
    }
    ensureNotAborted(input.signal);
    await assertEditorialDevArtifactRootIdentity(
      input.artifactRoot,
      input.expectedArtifactRootIdentity,
    );
    const claimPath = path.join(
      input.artifactRoot,
      RUN_CLAIM_DIRECTORY_NAME,
      `${run.runId}.claim.json`,
    );
    const beforeClaim = await measureStableOrdinaryFile(
      claimPath,
      input.signal,
    );
    const claimBytes = await fs.readFile(claimPath);
    const afterClaim = await measureStableOrdinaryFile(
      claimPath,
      input.signal,
    );
    await assertEditorialDevArtifactRootIdentity(
      input.artifactRoot,
      input.expectedArtifactRootIdentity,
    );
    if (
      beforeClaim.sha256 !== afterClaim.sha256
      || beforeClaim.bytes !== afterClaim.bytes
      || claimBytes.length !== beforeClaim.bytes
      || createHash("sha256").update(claimBytes).digest("hex")
        !== beforeClaim.sha256
    ) {
      throw new Error(
        `checkpoint sibling ${run.runId} claim changed during verification.`,
      );
    }
    const claim = JSON.parse(claimBytes.toString("utf8")) as unknown;
    assertExactKeys(
      claim,
      ["schemaVersion", "runId", "ownerToken"],
      `checkpoint sibling ${run.runId} claim`,
    );
    if (
      claim.schemaVersion !== RUN_CLAIM_SCHEMA
      || claim.runId !== run.runId
    ) {
      throw new Error(
        `checkpoint sibling ${run.runId} lacks an owned publisher claim.`,
      );
    }
    strictTrimmedString(
      claim.ownerToken,
      `checkpoint sibling ${run.runId} claim.ownerToken`,
    );
    const relativePaths = {} as EditorialDevArtifactRelativePaths;
    let commonRunRoots: Set<string> | undefined;
    for (const artifact of run.artifacts) {
      const relativePath = safeRelativePath(
        artifact.relativePath,
        `checkpoint sibling ${run.runId} artifact path`,
      );
      const segments = relativePath.split("/");
      const artifactRunRoots = new Set<string>();
      for (let index = 0; index < segments.length - 1; index += 1) {
        if (segments[index] !== run.runId) continue;
        const candidate = segments.slice(0, index + 1).join("/");
        if (relativePathWithin(candidate, relativePath)) {
          artifactRunRoots.add(candidate);
        }
      }
      commonRunRoots = commonRunRoots === undefined
        ? artifactRunRoots
        : new Set(
          [...commonRunRoots].filter((candidate) =>
            artifactRunRoots.has(candidate)),
        );
      relativePaths[
        artifact.kind as EditorialDevMachineArtifactKind
      ] = relativePath;
    }
    if (commonRunRoots?.size !== 1) {
      throw new Error(
        `checkpoint sibling ${run.runId} artifacts must identify exactly one common run root ending with its runId.`,
      );
    }
    const [runRelativePath] = commonRunRoots;
    if (
      path.posix.basename(runRelativePath) !== run.runId
      || run.artifacts.some((artifact) =>
        !relativePathWithin(runRelativePath, artifact.relativePath))
    ) {
      throw new Error(
        `checkpoint sibling ${run.runId} artifact escaped its derived run directory.`,
      );
    }
    const normalizedRelativePaths = normalizeRelativePaths({
      runRelativePath,
      paths: relativePaths,
    });
    const runDirectory = absoluteFromRelative(
      input.artifactRoot,
      runRelativePath,
    );
    await assertOrdinaryContainedDirectoryChain({
      root: input.artifactRoot,
      directoryPath: runDirectory,
      label: `checkpoint sibling ${run.runId} directory`,
    });
    await verifyExactArtifactDirectory({
      directoryPath: runDirectory,
      runRelativePath,
      relativePaths: normalizedRelativePaths,
      artifacts: run.artifacts,
      signal: input.signal,
    });
    await assertEditorialDevArtifactRootIdentity(
      input.artifactRoot,
      input.expectedArtifactRootIdentity,
    );
  }
  await assertEditorialDevArtifactRootIdentity(
    input.artifactRoot,
    input.expectedArtifactRootIdentity,
  );
}

async function publishEditorialDevRun(
  input: EditorialDevRunPublisherInput,
): Promise<EditorialDevRunPublisherResult> {
  const result = strictDataSnapshot(
    input.result,
    "result",
  ) as EditorialDevMachineChainResult;
  const checkpointTemplate = strictDataSnapshot(
    input.checkpointTemplate,
    "checkpointTemplate",
  ) as EditorialEvaluationCheckpoint;
  assertMachineResult(result);
  ensureNotAborted(input.signal);
  const attempt = strictPositiveSafeInteger(input.attempt, "attempt");
  const startedAt = canonicalTimestamp(input.startedAt, "startedAt");
  const planDigest = strictSha256(input.planDigest, "planDigest");
  const updatedAt = canonicalTimestamp(input.updatedAt, "updatedAt");
  const receiptStartedAt = canonicalTimestamp(
    result.artifacts.render_attestation_receipt.receipt.startedAt,
    "render receipt startedAt",
  );
  if (Date.parse(startedAt) > Date.parse(receiptStartedAt)) {
    throw new Error("startedAt cannot be later than the attested render start.");
  }
  const receiptCompletedAt = canonicalTimestamp(
    result.artifacts.render_attestation_receipt.receipt.completedAt,
    "render receipt completedAt",
  );
  if (Date.parse(updatedAt) < Date.parse(receiptCompletedAt)) {
    throw new Error("updatedAt cannot be earlier than the attested render completion.");
  }
  const runRelativePath = safeRelativePath(
    input.runRelativePath || `runs/${result.runId}`,
    "runRelativePath",
  );
  if (path.posix.basename(runRelativePath) !== result.runId) {
    throw new Error("runRelativePath must end with the current result.runId.");
  }
  validateCheckpointTemplate({
    template: checkpointTemplate,
    plan: input.plan,
    planDigest,
    runId: result.runId,
    attempt,
    startedAt,
    updatedAt,
    runRelativePath,
  });
  const relativePaths = normalizeRelativePaths({
    runRelativePath,
    paths: input.artifactRelativePaths,
  });
  const checkpointRelativePath = safeRelativePath(
    input.checkpointRelativePath
      || `.checkpoints/${result.runId}.awaiting-human-review.json`,
    "checkpointRelativePath",
  );
  if (
    !path.posix.basename(checkpointRelativePath)
      .startsWith(`${result.runId}.`)
  ) {
    throw new Error(
      "checkpointRelativePath filename must be bound to result.runId.",
    );
  }
  if (
    checkpointRelativePath === runRelativePath
    || relativePathWithin(runRelativePath, checkpointRelativePath)
  ) {
    throw new Error("checkpoint must remain outside the 10-artifact run directory.");
  }
  if (
    typeof input.artifactRoot !== "string"
    || !path.isAbsolute(input.artifactRoot)
  ) {
    throw new Error("artifactRoot must be an absolute path.");
  }
  const expectedArtifactRootIdentity =
    createEditorialDevArtifactRootIdentity(
      input.expectedArtifactRootIdentity,
    );
  if (input.artifactRoot !== expectedArtifactRootIdentity.realPath) {
    throw new Error(
      "artifactRoot must equal expectedArtifactRootIdentity.realPath.",
    );
  }
  const artifactRoot = expectedArtifactRootIdentity.realPath;
  const assertArtifactRoot = () =>
    assertEditorialDevArtifactRootIdentity(
      artifactRoot,
      expectedArtifactRootIdentity,
    );
  await assertArtifactRoot();
  let runClaim: OwnedRunClaim;
  try {
    await assertArtifactRoot();
    runClaim = await acquireRunClaim({
      artifactRoot,
      expectedArtifactRootIdentity,
      runId: result.runId,
      signal: input.signal,
    });
    await assertArtifactRoot();
  } catch (error) {
    const code = error
      && typeof error === "object"
      && "code" in error
      ? String(error.code)
      : "";
    throw new EditorialDevRunPublisherError({
      code: code === "EEXIST"
        ? "RUN_ALREADY_CLAIMED"
        : "RUN_CLAIM_UNAVAILABLE",
      message: code === "EEXIST"
        ? `run ${result.runId} already has a persistent claim; target run directory already exists or publication is already in progress.`
        : `run ${result.runId} could not acquire its persistent claim.`,
      runPublished: false,
      cause: error,
    });
  }
  const runDirectory = absoluteFromRelative(artifactRoot, runRelativePath);
  const runParentDirectory = path.dirname(runDirectory);
  const checkpointPath = absoluteFromRelative(
    artifactRoot,
    checkpointRelativePath,
  );
  try {
    await assertArtifactRoot();
    await fs.mkdir(runParentDirectory, { recursive: true });
    await assertArtifactRoot();
    await assertOrdinaryContainedDirectoryChain({
      root: artifactRoot,
      directoryPath: runParentDirectory,
      label: "run parent directory",
    });
  } catch (error) {
    try {
      await releaseOwnedRunClaim(
        runClaim,
        expectedArtifactRootIdentity,
      );
    } catch (cleanupError) {
      throw new AggregateError(
        [error, cleanupError],
        "run parent preparation failed and owned-claim cleanup also failed.",
      );
    }
    throw error;
  }
  const lockPath = path.join(
    runParentDirectory,
    `.${path.basename(runDirectory)}.publish.lock`,
  );
  let lockHandle: Awaited<ReturnType<typeof fs.open>> | undefined;
  try {
    await assertArtifactRoot();
    lockHandle = await fs.open(lockPath, "wx");
    await assertArtifactRoot();
    await lockHandle.writeFile(result.runId, "utf8");
    await lockHandle.sync();
    await assertArtifactRoot();
  } catch (error) {
    if (lockHandle) {
      await lockHandle.close().catch(() => undefined);
      lockHandle = undefined;
      try {
        await assertArtifactRoot();
        await fs.rm(lockPath, { force: true });
      } catch {
        // Never clean through a path whose root identity has drifted.
      }
    }
    try {
      await releaseOwnedRunClaim(
        runClaim,
        expectedArtifactRootIdentity,
      );
    } catch (cleanupError) {
      throw new AggregateError(
        [error, cleanupError],
        "path lock acquisition failed and owned-claim cleanup also failed.",
      );
    }
    throw new EditorialDevRunPublisherError({
      code: "RUN_ALREADY_PUBLISHING",
      message: `run ${result.runId} is already being published.`,
      runPublished: false,
      runDirectory,
      checkpointPath,
      cause: error,
    });
  }

  const stagingPrefix = `.${path.basename(runDirectory)}.staging-`;
  const stagingDirectory = path.join(
    runParentDirectory,
    `${stagingPrefix}${randomUUID()}`,
  );
  let stagingCreated = false;
  let runPublished = false;
  let checkpointTemporaryPath: string | undefined;
  let checkpoint: EditorialEvaluationCheckpoint | undefined;
  let runCheckpoint: EditorialEvaluationRunCheckpoint | undefined;
  let checkpointIdentity: FileIdentity | undefined;
  try {
    await assertArtifactRoot();
    if (await pathExists(runDirectory)) {
      throw new Error(`target run directory already exists: ${runRelativePath}`);
    }
    await assertArtifactRoot();
    if (await pathExists(checkpointPath)) {
      throw new Error(
        `target run checkpoint already exists: ${checkpointRelativePath}`,
      );
    }
    ensureNotAborted(input.signal);
    await assertArtifactRoot();
    await fs.mkdir(stagingDirectory, { mode: 0o700 });
    await assertArtifactRoot();
    if (process.platform !== "win32") {
      await fs.chmod(stagingDirectory, 0o700);
    }
    stagingCreated = true;
    input.onProgress?.({ phase: "staging_created" });
    ensureNotAborted(input.signal);

    const artifacts: EditorialEvaluationArtifact[] = [];
    const stagedDirectories = new Set<string>([stagingDirectory]);
    for (const kind of EDITORIAL_DEV_MACHINE_ARTIFACT_KINDS) {
      ensureNotAborted(input.signal);
      await assertArtifactRoot();
      const targetPath = artifactTargetInStaging({
        stagingDirectory,
        runRelativePath,
        artifactRelativePath: relativePaths[kind],
      });
      const targetParent = path.dirname(targetPath);
      await fs.mkdir(targetParent, { recursive: true });
      await assertArtifactRoot();
      stagedDirectories.add(targetParent);
      let identity: FileIdentity;
      if (kind === "proxy") {
        identity = await copyAttestedProxy({
          sourcePath: result.artifacts.proxy.outputPath,
          targetPath,
          expected: {
            sha256: result.artifacts.proxy.sha256,
            bytes: result.artifacts.proxy.bytes,
          },
          signal: input.signal,
        });
      } else {
        identity = await writeCanonicalJson({
          filePath: targetPath,
          value: jsonArtifactValue(result, kind as JsonArtifactKind),
          signal: input.signal,
        });
      }
      await assertArtifactRoot();
      artifacts.push({
        kind,
        sha256: identity.sha256,
        bytes: identity.bytes,
        relativePath: relativePaths[kind],
      });
      input.onProgress?.({ phase: "artifact_written", artifactKind: kind });
      ensureNotAborted(input.signal);
    }
    if (
      artifacts.length !== EDITORIAL_DEV_MACHINE_ARTIFACT_KINDS.length
      || artifacts.some((artifact, index) =>
        artifact.kind !== EDITORIAL_DEV_MACHINE_ARTIFACT_KINDS[index])
    ) {
      throw new Error("staged machine artifact set is not exact.");
    }
    for (
      const directoryPath of [...stagedDirectories]
        .sort((left, right) => right.length - left.length)
    ) {
      await assertArtifactRoot();
      await syncDirectory(directoryPath);
    }
    await assertArtifactRoot();
    await verifyExactArtifactDirectory({
      directoryPath: stagingDirectory,
      runRelativePath,
      relativePaths,
      artifacts,
      signal: input.signal,
    });
    ensureNotAborted(input.signal);
    await assertArtifactRoot();
    if (await pathExists(runDirectory)) {
      throw new Error(`target run directory appeared during publication.`);
    }
    await assertOrdinaryContainedDirectoryChain({
      root: artifactRoot,
      directoryPath: runParentDirectory,
      label: "run parent directory",
    });
    await assertArtifactRoot();
    // Node does not expose a portable renameat2(RENAME_NOREPLACE) equivalent
    // for directories. The persistent runId claim excludes cooperating
    // publishers; the immediate post-rename exact-tree verification below is
    // the fail-closed backstop for filesystem replacement in this window.
    await fs.rename(stagingDirectory, runDirectory);
    stagingCreated = false;
    runPublished = true;
    await assertArtifactRoot();
    input.onProgress?.({ phase: "run_published" });
    await assertArtifactRoot();
    await verifyExactArtifactDirectory({
      directoryPath: runDirectory,
      runRelativePath,
      relativePaths,
      artifacts,
      signal: input.signal,
    });
    await assertArtifactRoot();
    await syncDirectory(runParentDirectory);
    ensureNotAborted(input.signal);

    const createdCheckpoint = createCheckpoint({
      template: checkpointTemplate,
      planDigest,
      updatedAt,
      runId: result.runId,
      attempt,
      startedAt,
      artifacts,
    });
    checkpoint = createdCheckpoint.checkpoint;
    runCheckpoint = createdCheckpoint.runCheckpoint;
    const checkpointParent = path.dirname(checkpointPath);
    await assertArtifactRoot();
    await fs.mkdir(checkpointParent, { recursive: true });
    await assertArtifactRoot();
    await assertOrdinaryContainedDirectoryChain({
      root: artifactRoot,
      directoryPath: checkpointParent,
      label: "checkpoint parent directory",
    });
    checkpointTemporaryPath = path.join(
      checkpointParent,
      `.${path.basename(checkpointPath)}.tmp-${randomUUID()}`,
    );
    await assertArtifactRoot();
    checkpointIdentity = await writeCanonicalJson({
      filePath: checkpointTemporaryPath,
      value: checkpoint,
      signal: input.signal,
    });
    await assertArtifactRoot();
    ensureNotAborted(input.signal);
    await assertOrdinaryContainedDirectoryChain({
      root: artifactRoot,
      directoryPath: checkpointParent,
      label: "checkpoint parent directory",
    });
    await publishFileNoReplace(
      checkpointTemporaryPath,
      checkpointPath,
      expectedArtifactRootIdentity,
    );
    checkpointTemporaryPath = undefined;
    await assertArtifactRoot();
    const publishedCheckpointIdentity = await measureStableOrdinaryFile(
      checkpointPath,
      input.signal,
    );
    if (
      publishedCheckpointIdentity.sha256 !== checkpointIdentity.sha256
      || publishedCheckpointIdentity.bytes !== checkpointIdentity.bytes
    ) {
      throw new Error(
        "published checkpoint changed after atomic no-replace publication.",
      );
    }
    checkpointIdentity = publishedCheckpointIdentity;
    await assertArtifactRoot();
    await syncDirectory(checkpointParent);
    input.onProgress?.({ phase: "checkpoint_written" });
    await assertArtifactRoot();
    await verifyExactArtifactDirectory({
      directoryPath: runDirectory,
      runRelativePath,
      relativePaths,
      artifacts,
      signal: input.signal,
    });
    await verifyExistingAwaitingCheckpointRuns({
      artifactRoot,
      expectedArtifactRootIdentity,
      checkpointTemplate,
      targetRunId: result.runId,
      signal: input.signal,
    });
    const finalCheckpointIdentity = await measureStableOrdinaryFile(
      checkpointPath,
      input.signal,
    );
    if (
      finalCheckpointIdentity.sha256 !== checkpointIdentity.sha256
      || finalCheckpointIdentity.bytes !== checkpointIdentity.bytes
    ) {
      throw new Error(
        "published checkpoint changed after checkpoint_written progress.",
      );
    }
    checkpointIdentity = finalCheckpointIdentity;
    await assertArtifactRoot();
    try {
      await verifyOwnedRunClaim(runClaim, input.signal);
    } catch (error) {
      throw new Error(
        "published run claim changed or disappeared after checkpoint_written progress.",
        { cause: error },
      );
    }
    await assertArtifactRoot();
  } catch (error) {
    let publicationError = error;
    if (stagingCreated) {
      try {
        await removeOwnedStaging(
          stagingDirectory,
          runParentDirectory,
          stagingPrefix,
          expectedArtifactRootIdentity,
        );
      } catch (cleanupError) {
        publicationError = new AggregateError(
          [error, cleanupError],
          "Dev run publication failed and staging cleanup also failed.",
        );
      }
    }
    if (checkpointTemporaryPath) {
      try {
        await assertArtifactRoot();
        await fs.rm(checkpointTemporaryPath, { force: true });
      } catch {
        // Never clean through a path whose root identity has drifted.
      }
    }
    if (runPublished) {
      throw new EditorialDevRunPublisherError({
        code: "RUN_PUBLISHED_CHECKPOINT_UNCONFIRMED",
        message:
          `run ${result.runId} was published, but checkpoint persistence failed.`,
        runPublished: true,
        runDirectory,
        checkpointPath,
        cause: publicationError,
      });
    }
    try {
      await releaseOwnedRunClaim(
        runClaim,
        expectedArtifactRootIdentity,
      );
    } catch (cleanupError) {
      throw new AggregateError(
        [publicationError, cleanupError],
        "Dev run publication failed and owned-claim cleanup also failed.",
      );
    }
    throw publicationError;
  } finally {
    if (lockHandle) {
      await lockHandle.close().catch(() => undefined);
      try {
        await assertArtifactRoot();
        await fs.rm(lockPath, { force: true });
        await assertArtifactRoot();
      } catch {
        // Preserve the original error and never clean a replacement root.
      }
    }
  }

  try {
    await assertArtifactRoot();
  } catch (error) {
    throw new EditorialDevRunPublisherError({
      code: "ARTIFACT_ROOT_IDENTITY_DRIFT",
      message:
        `run ${result.runId} artifactRoot identity drifted during publication.`,
      runPublished,
      runDirectory,
      checkpointPath,
      cause: error,
    });
  }
  if (!checkpoint || !runCheckpoint || !checkpointIdentity) {
    throw new EditorialDevRunPublisherError({
      code: "PUBLISH_RESULT_INCOMPLETE",
      message: "run publication finished without a confirmed checkpoint.",
      runPublished,
      runDirectory,
      checkpointPath,
    });
  }
  return {
    runDirectory,
    checkpointPath,
    checkpointSha256: checkpointIdentity.sha256,
    checkpointBytes: checkpointIdentity.bytes,
    checkpoint,
    runCheckpoint,
    renderTrustStoreDigestSha256:
      result.render.trustStoreDigestSha256,
  };
}

/**
 * The only production entry point for a Dev machine-chain publication.
 *
 * The imported executor is intentionally not injectable. Its result is
 * synchronously snapshotted and bound to the frozen RunPlan before any
 * publication await exposes an opportunity for shared-object mutation.
 */
export async function executeAndPublishEditorialDevRun(
  input: EditorialDevExecuteAndPublishInput,
): Promise<EditorialDevExecuteAndPublishResult> {
  assertAllowedKeys(
    input,
    [
      "executorInput",
      "plan",
      "expectedPlanDigest",
      "artifactRoot",
      "expectedArtifactRootIdentity",
      "attempt",
      "startedAt",
      "checkpointTemplate",
      "runRelativePath",
      "artifactRelativePaths",
      "checkpointRelativePath",
      "signal",
      "onProgress",
      "now",
    ],
    [
      "executorInput",
      "plan",
      "artifactRoot",
      "attempt",
      "startedAt",
      "checkpointTemplate",
    ],
    "executeAndPublish input",
  );
  const signal = input.signal;
  if (signal !== undefined && !(signal instanceof AbortSignal)) {
    throw new Error("signal must be an AbortSignal.");
  }
  if (
    input.onProgress !== undefined
    && typeof input.onProgress !== "function"
  ) {
    throw new Error("onProgress must be a function.");
  }
  const onProgress = input.onProgress;
  const now = input.now === undefined
    ? () => new Date().toISOString()
    : input.now;
  if (typeof now !== "function") {
    throw new Error("now must be a function.");
  }
  const executorInput = snapshotExecutorInput(input.executorInput, signal);
  const plan = strictDataSnapshot(
    input.plan,
    "plan",
  ) as EditorialEvaluationRunPlan;
  const expectedPlanDigest = input.expectedPlanDigest === undefined
    ? undefined
    : strictSha256(
      input.expectedPlanDigest,
      "expectedPlanDigest",
    );
  if (
    expectedPlanDigest !== undefined
    && plan.planDigest !== expectedPlanDigest
  ) {
    throw new Error(
      "plan.planDigest does not match the out-of-band expectedPlanDigest.",
    );
  }
  const checkpointTemplate = strictDataSnapshot(
    input.checkpointTemplate,
    "checkpointTemplate",
  ) as EditorialEvaluationCheckpoint;
  const attempt = strictPositiveSafeInteger(input.attempt, "attempt");
  const startedAt = canonicalTimestamp(input.startedAt, "startedAt");
  const artifactRoot = strictTrimmedString(
    input.artifactRoot,
    "artifactRoot",
  );
  if (!path.isAbsolute(artifactRoot)) {
    throw new Error("artifactRoot must be an absolute path.");
  }
  const callerArtifactRootIdentity =
    input.expectedArtifactRootIdentity === undefined
      ? undefined
      : createEditorialDevArtifactRootIdentity(
        input.expectedArtifactRootIdentity,
      );
  const observedArtifactRootIdentity =
    await captureEditorialDevArtifactRootIdentity(artifactRoot);
  if (
    callerArtifactRootIdentity
    && !sameArtifactRootIdentity(
      observedArtifactRootIdentity,
      callerArtifactRootIdentity,
    )
  ) {
    throw new Error(
      "artifactRoot identity does not match expectedArtifactRootIdentity.",
    );
  }
  const expectedArtifactRootIdentity =
    callerArtifactRootIdentity ?? observedArtifactRootIdentity;
  const pinnedArtifactRoot =
    expectedArtifactRootIdentity.realPath;
  const assertArtifactRoot = () =>
    assertEditorialDevArtifactRootIdentity(
      pinnedArtifactRoot,
      expectedArtifactRootIdentity,
    );
  const runRelativePath = safeRelativePath(
    input.runRelativePath || `runs/${executorInput.runId}`,
    "runRelativePath",
  );
  const artifactRelativePaths = input.artifactRelativePaths === undefined
    ? undefined
    : strictDataSnapshot(
      input.artifactRelativePaths,
      "artifactRelativePaths",
    ) as EditorialDevArtifactRelativePaths;
  normalizeRelativePaths({
    runRelativePath,
    paths: artifactRelativePaths,
  });
  const checkpointRelativePath = safeRelativePath(
    input.checkpointRelativePath
      || `.checkpoints/${executorInput.runId}.awaiting-human-review.json`,
    "checkpointRelativePath",
  );
  if (
    !path.posix.basename(checkpointRelativePath)
      .startsWith(`${executorInput.runId}.`)
  ) {
    throw new Error(
      "checkpointRelativePath filename must be bound to executorInput.runId.",
    );
  }
  if (
    checkpointRelativePath === runRelativePath
    || relativePathWithin(runRelativePath, checkpointRelativePath)
  ) {
    throw new Error(
      "checkpoint must remain outside the 10-artifact run directory.",
    );
  }
  ensureNotAborted(signal);
  const target = validateExecutorAgainstRunPlan({
    executorInput,
    plan,
    checkpointTemplate,
    attempt,
    startedAt,
    runRelativePath,
  });
  await assertArtifactRoot();
  await verifyExistingAwaitingCheckpointRuns({
    artifactRoot: pinnedArtifactRoot,
    expectedArtifactRootIdentity,
    checkpointTemplate,
    targetRunId: executorInput.runId,
    signal,
  });
  await assertArtifactRoot();
  ensureNotAborted(signal);

  const machineResult = await executeEditorialDevMachineChain(executorInput);
  await assertArtifactRoot();
  const resultSnapshot = strictDataSnapshot(
    machineResult,
    "executor result",
  ) as EditorialDevMachineChainResult;
  assertMachineResult(resultSnapshot);
  assertMachineResultBindings({
    result: resultSnapshot,
    executorInput,
    target,
  });
  const updatedAt = latestCanonicalTimestamp([
    {
      value: now(),
      label: "now()",
    },
    {
      value:
        resultSnapshot.artifacts.render_attestation_receipt.receipt.completedAt,
      label: "render receipt completedAt",
    },
    {
      value: checkpointTemplate.updatedAt,
      label: "checkpointTemplate.updatedAt",
    },
  ]);
  await assertArtifactRoot();
  await verifyExistingAwaitingCheckpointRuns({
    artifactRoot: pinnedArtifactRoot,
    expectedArtifactRootIdentity,
    checkpointTemplate,
    targetRunId: executorInput.runId,
    signal,
  });
  await assertArtifactRoot();
  ensureNotAborted(signal);
  const publication = await publishEditorialDevRun({
    result: resultSnapshot,
    plan,
    artifactRoot: pinnedArtifactRoot,
    expectedArtifactRootIdentity,
    attempt,
    startedAt,
    planDigest: plan.planDigest,
    updatedAt,
    checkpointTemplate,
    runRelativePath,
    artifactRelativePaths,
    checkpointRelativePath,
    signal,
    onProgress,
  });
  return {
    machineResult: resultSnapshot,
    publication,
  };
}
