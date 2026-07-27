import {
  KeyObject,
  createHash,
  createPrivateKey,
  randomUUID,
} from "node:crypto";
import { constants as fsConstants } from "node:fs";
import { promises as fs } from "node:fs";
import path from "node:path";
import type { EditPlan } from "../../src/types";
import {
  canonicalRenderAttestationJson,
  inspectRenderAttestationRequest,
  signRenderAttestationReceipt,
  type RenderAttestationPrivateKey,
  type RenderAttestationRequest,
  type RenderAttestedOutput,
  type RenderExecutorIdentity,
  type SignedRenderAttestationReceipt,
} from "./render-attestation";
import {
  PROXY_RENDERER_ID,
  PROXY_RENDERER_VERSION,
  PROXY_RENDER_PREFLIGHT_SCHEMA,
  renderAttestationInputsFromProxyPreflight,
  type ProxyRenderManifest,
  type ProxyRenderPreflightIdentity,
} from "../editing/proxy-renderer";

const SAFE_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:@/-]{0,255}$/;
const SHA256_PATTERN = /^[a-f0-9]{64}$/;
const MANIFEST_KEYS = new Set([
  "version",
  "planId",
  "planVersion",
  "planDigest",
  "renderDigest",
  "rendererId",
  "renderConfigurationSha256",
  "renderSourceIdentities",
  "evidenceBundleDigest",
  "mediaContentBindings",
  "mediaContentDigest",
  "outputPath",
  "outputSha256",
  "outputBytes",
  "captionsPath",
  "durationUs",
  "width",
  "height",
  "fps",
  "subtitleMode",
  "quality",
  "rendererVersion",
  "cacheHits",
  "renderedSegments",
  "warnings",
  "createdAt",
]);

export type TrustedRenderReservation = {
  readonly requestId: string;
  readonly requestDigestSha256: string;
  readonly reservationId: string;
};

export type TrustedRenderCommit = {
  readonly receiptDigestSha256: string;
  readonly output: RenderAttestedOutput;
};

/**
 * Implementations must make reserve atomic. release must only remove the
 * caller's live reservation and must never turn a committed request back into
 * an available request.
 */
export type TrustedRenderRequestLedger = {
  reserve(input: {
    requestId: string;
    requestDigestSha256: string;
    signal?: AbortSignal;
  }): Promise<TrustedRenderReservation | null>;
  commit(
    reservation: TrustedRenderReservation,
    value: TrustedRenderCommit,
  ): Promise<void>;
  release(reservation: TrustedRenderReservation): Promise<void>;
};

export type TrustedRenderAdapter = {
  /**
   * This phase must be read-only. A production adapter should delegate to
   * preflightEditPlanProxy (or an independently isolated equivalent).
   */
  preflight(input: {
    plan: EditPlan;
    signal?: AbortSignal;
  }): Promise<ProxyRenderPreflightIdentity>;
  /**
   * The implementation must render in attested mode and re-check the supplied
   * preflight before invoking FFmpeg. This interface is a process-boundary
   * seam; this module itself does not claim sidecar isolation.
   */
  render(input: {
    plan: EditPlan;
    attestedPreflight: ProxyRenderPreflightIdentity;
    outputRoot: string;
    cacheRoot: string;
    signal?: AbortSignal;
  }): Promise<ProxyRenderManifest>;
};

export type TrustedRenderOutputMeasurer = (input: {
  outputPath: string;
  signal?: AbortSignal;
}) => Promise<RenderAttestedOutput>;

export type TrustedRenderExecutorInput = {
  request: unknown;
  plan: EditPlan;
  executorIdentity: RenderExecutorIdentity;
  signing: {
    keyId: string;
    privateKey: RenderAttestationPrivateKey;
  };
  /** Existing ordinary, disjoint directories whose identities stay pinned. */
  outputRoot: string;
  cacheRoot: string;
  renderer: TrustedRenderAdapter;
  measureOutput: TrustedRenderOutputMeasurer;
  ledger: TrustedRenderRequestLedger;
  signal?: AbortSignal;
  now?: () => number;
};

export type TrustedRenderExecutorResult = {
  manifest: ProxyRenderManifest;
  observedOutput: RenderAttestedOutput;
  signedReceipt: SignedRenderAttestationReceipt;
};

type InMemoryLedgerEntry =
  | {
    state: "reserved";
    requestDigestSha256: string;
    reservationId: string;
  }
  | {
    state: "committed";
    requestDigestSha256: string;
    receiptDigestSha256: string;
    output: RenderAttestedOutput;
  };

function abortError(): Error {
  const error = new Error("Trusted render execution was aborted.");
  error.name = "AbortError";
  return error;
}

function ensureNotAborted(signal?: AbortSignal): void {
  if (signal?.aborted) throw abortError();
}

function strictIdentifier(value: unknown, label: string): string {
  if (typeof value !== "string" || !SAFE_ID_PATTERN.test(value)) {
    throw new Error(`${label} must be a safe stable identifier.`);
  }
  return value;
}

function strictSha256(value: unknown, label: string): string {
  if (typeof value !== "string" || !SHA256_PATTERN.test(value)) {
    throw new Error(`${label} must be a lowercase SHA-256 digest.`);
  }
  return value;
}

function normalizePrivateKey(value: RenderAttestationPrivateKey): KeyObject {
  const key = value instanceof KeyObject ? value : createPrivateKey(value);
  if (key.type !== "private" || key.asymmetricKeyType !== "ed25519") {
    throw new Error("signing.privateKey must be an Ed25519 private key.");
  }
  return key;
}

function sameCanonical(left: unknown, right: unknown): boolean {
  try {
    return canonicalRenderAttestationJson(left)
      === canonicalRenderAttestationJson(right);
  } catch {
    return false;
  }
}

function canonicalSha256(value: unknown): string {
  return createHash("sha256")
    .update(canonicalRenderAttestationJson(value), "utf8")
    .digest("hex");
}

function normalizeControlledRoot(value: unknown, label: string): string {
  if (
    typeof value !== "string"
    || value.length === 0
    || value !== value.trim()
    || !path.isAbsolute(value)
  ) {
    throw new Error(`${label} must be a non-empty absolute path.`);
  }
  const normalized = path.resolve(value);
  if (normalized === path.parse(normalized).root) {
    throw new Error(`${label} cannot be a filesystem root.`);
  }
  return normalized;
}

function pathIsWithin(root: string, candidate: string): boolean {
  const relative = path.relative(root, candidate);
  return relative === ""
    || (
      relative !== ".."
      && !relative.startsWith(`..${path.sep}`)
      && !path.isAbsolute(relative)
    );
}

function normalizeRoots(outputRoot: string, cacheRoot: string): {
  outputRoot: string;
  cacheRoot: string;
} {
  const normalizedOutput = normalizeControlledRoot(outputRoot, "outputRoot");
  const normalizedCache = normalizeControlledRoot(cacheRoot, "cacheRoot");
  if (
    pathIsWithin(normalizedOutput, normalizedCache)
    || pathIsWithin(normalizedCache, normalizedOutput)
  ) {
    throw new Error("outputRoot and cacheRoot must be disjoint controlled roots.");
  }
  return {
    outputRoot: normalizedOutput,
    cacheRoot: normalizedCache,
  };
}

function clonePlan(plan: EditPlan): EditPlan {
  try {
    return structuredClone(plan);
  } catch {
    throw new Error("plan must be structured-cloneable plain data.");
  }
}

function snapshotPreflight(
  value: ProxyRenderPreflightIdentity,
): ProxyRenderPreflightIdentity {
  try {
    canonicalRenderAttestationJson(value);
    return structuredClone(value);
  } catch {
    throw new Error("renderer preflight must be canonical plain JSON data.");
  }
}

function assertProxyPreflightIntegrity(
  preflight: ProxyRenderPreflightIdentity,
): void {
  if (
    preflight.schemaVersion !== PROXY_RENDER_PREFLIGHT_SCHEMA
    || preflight.render?.rendererId !== PROXY_RENDERER_ID
    || preflight.render?.rendererVersion !== PROXY_RENDERER_VERSION
    || preflight.configuration?.rendererVersion !== PROXY_RENDERER_VERSION
  ) {
    throw new Error("renderer preflight does not identify the fixed proxy renderer.");
  }
  if (
    !Array.isArray(preflight.sources)
    || preflight.sources.length === 0
    || !Array.isArray(preflight.assets)
  ) {
    throw new Error("renderer preflight has invalid source or asset identities.");
  }
  const sourceIds = preflight.sources.map((source) => source.sourceId);
  const bindingIds = Object.keys(preflight.sourceBindings || {});
  if (
    new Set(sourceIds).size !== sourceIds.length
    || !sameCanonical(
      [...sourceIds].sort(),
      [...bindingIds].sort(),
    )
  ) {
    throw new Error("renderer preflight source bindings are not exact.");
  }
  const configurationSha256 = canonicalSha256(preflight.configuration);
  if (
    preflight.render.configurationSha256 !== configurationSha256
  ) {
    throw new Error("renderer preflight configuration digest drifted.");
  }
  const renderDigestSha256 = canonicalSha256({
    plan: preflight.plan,
    rendererId: preflight.render.rendererId,
    configuration: preflight.configuration,
    configurationSha256,
    sources: preflight.sources,
    assets: preflight.assets,
  });
  if (preflight.render.renderDigestSha256 !== renderDigestSha256) {
    throw new Error("renderer preflight render digest drifted.");
  }
}

function assertRequestMatchesPreflight(
  request: RenderAttestationRequest,
  preflight: ProxyRenderPreflightIdentity,
): void {
  const measuredInputs =
    renderAttestationInputsFromProxyPreflight(preflight);
  if (!sameCanonical(request.inputs, measuredInputs)) {
    throw new Error(
      "render request plan/render/source identities do not match fresh preflight.",
    );
  }
}

function canonicalTimestamp(now: () => number, label: string): string {
  const value = now();
  if (!Number.isFinite(value)) {
    throw new Error(`${label} clock returned a non-finite value.`);
  }
  return new Date(value).toISOString();
}

function assertReservation(
  reservation: TrustedRenderReservation,
  request: RenderAttestationRequest,
): void {
  if (
    reservation.requestId !== request.requestId
    || reservation.requestDigestSha256 !== request.requestDigestSha256
    || typeof reservation.reservationId !== "string"
    || reservation.reservationId.length === 0
  ) {
    throw new Error("request ledger returned an invalid reservation.");
  }
}

function assertManifestShape(manifest: ProxyRenderManifest): void {
  if (
    !manifest
    || typeof manifest !== "object"
    || Array.isArray(manifest)
    || Object.getPrototypeOf(manifest) !== Object.prototype
  ) {
    throw new Error("renderer manifest must be a plain object.");
  }
  for (const key of Object.keys(manifest)) {
    if (!MANIFEST_KEYS.has(key)) {
      throw new Error(`renderer manifest contains unknown field ${key}.`);
    }
  }
  try {
    canonicalRenderAttestationJson(manifest);
  } catch {
    throw new Error("renderer manifest must contain canonical plain JSON data.");
  }
}

function assertManifestInputChain(
  manifest: ProxyRenderManifest,
  request: RenderAttestationRequest,
  preflight: ProxyRenderPreflightIdentity,
): void {
  if (
    manifest.version !== 1
    || manifest.planId !== request.inputs.plan.planId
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
    || manifest.quality !== preflight.configuration.quality
    || manifest.subtitleMode !== preflight.configuration.subtitleMode
    || manifest.width !== preflight.configuration.width
    || manifest.height !== preflight.configuration.height
    || manifest.fps !== preflight.configuration.fps
  ) {
    throw new Error(
      "renderer manifest does not exactly bind request plan/render/source identities.",
    );
  }
}

type StableStat = {
  dev: bigint;
  ino: bigint;
  mode: bigint;
  size: bigint;
  mtimeNs: bigint;
  ctimeNs: bigint;
};

type ControlledRootIdentity = {
  path: string;
  realPath: string;
  dev: bigint;
  ino: bigint;
  mode: bigint;
};

type PinnedOutput = {
  handle: Awaited<ReturnType<typeof fs.open>>;
  stat: StableStat;
  realPath: string;
};

function stableStatFromMetadata(metadata: {
  dev: bigint;
  ino: bigint;
  mode: bigint;
  size: bigint;
  mtimeNs: bigint;
  ctimeNs: bigint;
}): StableStat {
  return {
    dev: metadata.dev,
    ino: metadata.ino,
    mode: metadata.mode,
    size: metadata.size,
    mtimeNs: metadata.mtimeNs,
    ctimeNs: metadata.ctimeNs,
  };
}

function sameStableStat(left: StableStat, right: StableStat): boolean {
  return left.dev === right.dev
    && left.ino === right.ino
    && left.mode === right.mode
    && left.size === right.size
    && left.mtimeNs === right.mtimeNs
    && left.ctimeNs === right.ctimeNs;
}

async function sha256Handle(
  handle: Awaited<ReturnType<typeof fs.open>>,
  signal?: AbortSignal,
): Promise<string> {
  ensureNotAborted(signal);
  const hash = createHash("sha256");
  const buffer = Buffer.allocUnsafe(1024 * 1024);
  let position = 0;
  while (true) {
    ensureNotAborted(signal);
    const { bytesRead } = await handle.read(
      buffer,
      0,
      buffer.length,
      position,
    );
    if (bytesRead === 0) break;
    hash.update(buffer.subarray(0, bytesRead));
    position += bytesRead;
  }
  ensureNotAborted(signal);
  return hash.digest("hex");
}

function normalizeMeasuredOutput(value: unknown): RenderAttestedOutput {
  if (
    !value
    || typeof value !== "object"
    || Array.isArray(value)
    || Object.getPrototypeOf(value) !== Object.prototype
  ) {
    throw new Error("measureOutput must return a plain output identity.");
  }
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record).sort();
  if (
    !sameCanonical(
      keys,
      ["bytes", "ffprobeDigestSha256", "mediaSha256"],
    )
  ) {
    throw new Error("measureOutput returned unknown or missing fields.");
  }
  const mediaSha256 = strictSha256(
    record.mediaSha256,
    "measureOutput.mediaSha256",
  );
  if (!Number.isSafeInteger(record.bytes) || Number(record.bytes) <= 0) {
    throw new Error("measureOutput.bytes must be a positive safe integer.");
  }
  const ffprobeDigestSha256 = strictSha256(
    record.ffprobeDigestSha256,
    "measureOutput.ffprobeDigestSha256",
  );
  return {
    mediaSha256,
    bytes: Number(record.bytes),
    ffprobeDigestSha256,
  };
}

function sameControlledRoot(
  left: ControlledRootIdentity,
  right: ControlledRootIdentity,
): boolean {
  return left.path === right.path
    && left.realPath === right.realPath
    && left.dev === right.dev
    && left.ino === right.ino
    && left.mode === right.mode;
}

async function pinControlledRoot(
  root: string,
  label: string,
): Promise<ControlledRootIdentity> {
  let link: Awaited<ReturnType<typeof fs.lstat>>;
  try {
    link = await fs.lstat(root, { bigint: true });
  } catch (error) {
    if (
      error
      && typeof error === "object"
      && "code" in error
      && error.code === "ENOENT"
    ) {
      throw new Error(`${label} must be an existing ordinary directory.`);
    }
    throw error;
  }
  if (!link.isDirectory() || link.isSymbolicLink()) {
    throw new Error(`${label} must be an existing ordinary directory.`);
  }
  const realPath = await fs.realpath(root);
  const metadata = await fs.stat(realPath, { bigint: true });
  if (
    !metadata.isDirectory()
    || metadata.dev !== link.dev
    || metadata.ino !== link.ino
  ) {
    throw new Error(`${label} identity changed while it was inspected.`);
  }
  return {
    path: root,
    realPath,
    dev: metadata.dev,
    ino: metadata.ino,
    mode: metadata.mode,
  };
}

async function openPinnedContainedOutput(
  outputRoot: ControlledRootIdentity,
  outputPath: string,
): Promise<PinnedOutput> {
  if (
    typeof outputPath !== "string"
    || !path.isAbsolute(outputPath)
    || path.resolve(outputPath) !== outputPath
    || !pathIsWithin(outputRoot.path, outputPath)
  ) {
    throw new Error("renderer outputPath is outside the controlled outputRoot.");
  }
  const currentRoot = await pinControlledRoot(
    outputRoot.path,
    "outputRoot",
  );
  if (!sameControlledRoot(outputRoot, currentRoot)) {
    throw new Error("outputRoot identity changed during render.");
  }
  const outputLink = await fs.lstat(outputPath, { bigint: true });
  if (!outputLink.isFile() || outputLink.isSymbolicLink()) {
    throw new Error("renderer output must be an ordinary file.");
  }
  const noFollow = typeof fsConstants.O_NOFOLLOW === "number"
    ? fsConstants.O_NOFOLLOW
    : 0;
  const handle = await fs.open(
    outputPath,
    fsConstants.O_RDONLY | noFollow,
  );
  try {
    const opened = await handle.stat({ bigint: true });
    if (
      !opened.isFile()
      || opened.dev !== outputLink.dev
      || opened.ino !== outputLink.ino
    ) {
      throw new Error("renderer output changed while it was opened.");
    }
    const realPath = await fs.realpath(outputPath);
    const realMetadata = await fs.stat(realPath, { bigint: true });
    if (
      !pathIsWithin(outputRoot.realPath, realPath)
      || !realMetadata.isFile()
      || realMetadata.dev !== opened.dev
      || realMetadata.ino !== opened.ino
    ) {
      throw new Error("renderer output realpath escaped outputRoot.");
    }
    return {
      handle,
      stat: stableStatFromMetadata(opened),
      realPath,
    };
  } catch (error) {
    await handle.close().catch(() => undefined);
    throw error;
  }
}

async function assertPinnedOutputStillCurrent(input: {
  outputRoot: ControlledRootIdentity;
  outputPath: string;
  pinned: PinnedOutput;
}): Promise<StableStat> {
  const [currentRoot, link, realPath, opened] = await Promise.all([
    pinControlledRoot(input.outputRoot.path, "outputRoot"),
    fs.lstat(input.outputPath, { bigint: true }),
    fs.realpath(input.outputPath),
    input.pinned.handle.stat({ bigint: true }),
  ]);
  if (
    !sameControlledRoot(input.outputRoot, currentRoot)
    || !link.isFile()
    || link.isSymbolicLink()
    || link.dev !== opened.dev
    || link.ino !== opened.ino
    || realPath !== input.pinned.realPath
    || !pathIsWithin(input.outputRoot.realPath, realPath)
  ) {
    throw new Error(
      "renderer output path or controlled root changed during measurement.",
    );
  }
  return stableStatFromMetadata(opened);
}

async function measureStableOutput(input: {
  manifest: ProxyRenderManifest;
  outputRoot: ControlledRootIdentity;
  measureOutput: TrustedRenderOutputMeasurer;
  signal?: AbortSignal;
}): Promise<RenderAttestedOutput> {
  const pinned = await openPinnedContainedOutput(
    input.outputRoot,
    input.manifest.outputPath,
  );
  try {
    ensureNotAborted(input.signal);
    const firstSha256 = await sha256Handle(
      pinned.handle,
      input.signal,
    );
    const adapterMeasurement = normalizeMeasuredOutput(
      await input.measureOutput({
        outputPath: input.manifest.outputPath,
        signal: input.signal,
      }),
    );
    ensureNotAborted(input.signal);
    const secondSha256 = await sha256Handle(
      pinned.handle,
      input.signal,
    );
    const after = await assertPinnedOutputStillCurrent({
      outputRoot: input.outputRoot,
      outputPath: input.manifest.outputPath,
      pinned,
    });
    const bytes = Number(after.size);
    if (
      !sameStableStat(pinned.stat, after)
      || !Number.isSafeInteger(bytes)
      || bytes <= 0
      || firstSha256 !== secondSha256
      || adapterMeasurement.mediaSha256 !== secondSha256
      || adapterMeasurement.bytes !== bytes
    ) {
      throw new Error(
        "renderer output bytes changed or do not match the independent measurement.",
      );
    }
    return {
      mediaSha256: secondSha256,
      bytes,
      ffprobeDigestSha256: adapterMeasurement.ffprobeDigestSha256,
    };
  } finally {
    await pinned.handle.close();
  }
}

function assertManifestOutputChain(
  manifest: ProxyRenderManifest,
  output: RenderAttestedOutput,
): void {
  if (
    manifest.outputSha256 !== output.mediaSha256
    || manifest.outputBytes !== output.bytes
  ) {
    throw new Error(
      "renderer manifest output identity does not match the observed file.",
    );
  }
}

/**
 * Process-local reference ledger. Production sidecars should use a durable,
 * independently controlled atomic ledger instead.
 */
export class InMemoryTrustedRenderRequestLedger
implements TrustedRenderRequestLedger {
  readonly #entries = new Map<string, InMemoryLedgerEntry>();

  async reserve(input: {
    requestId: string;
    requestDigestSha256: string;
    signal?: AbortSignal;
  }): Promise<TrustedRenderReservation | null> {
    ensureNotAborted(input.signal);
    const requestId = strictIdentifier(input.requestId, "requestId");
    const requestDigestSha256 = strictSha256(
      input.requestDigestSha256,
      "requestDigestSha256",
    );
    if (this.#entries.has(requestId)) return null;
    const reservationId = randomUUID();
    this.#entries.set(requestId, {
      state: "reserved",
      requestDigestSha256,
      reservationId,
    });
    return { requestId, requestDigestSha256, reservationId };
  }

  async commit(
    reservation: TrustedRenderReservation,
    value: TrustedRenderCommit,
  ): Promise<void> {
    const entry = this.#entries.get(reservation.requestId);
    if (
      !entry
      || entry.state !== "reserved"
      || entry.requestDigestSha256 !== reservation.requestDigestSha256
      || entry.reservationId !== reservation.reservationId
    ) {
      throw new Error("request reservation is no longer active.");
    }
    const receiptDigestSha256 = strictSha256(
      value.receiptDigestSha256,
      "receiptDigestSha256",
    );
    const output = normalizeMeasuredOutput(value.output);
    this.#entries.set(reservation.requestId, {
      state: "committed",
      requestDigestSha256: reservation.requestDigestSha256,
      receiptDigestSha256,
      output,
    });
  }

  async release(reservation: TrustedRenderReservation): Promise<void> {
    const entry = this.#entries.get(reservation.requestId);
    if (!entry || entry.state === "committed") return;
    if (
      entry.requestDigestSha256 !== reservation.requestDigestSha256
      || entry.reservationId !== reservation.reservationId
    ) {
      throw new Error("cannot release another caller's reservation.");
    }
    this.#entries.delete(reservation.requestId);
  }
}

/**
 * Executes one externally requested attested render. It validates the request
 * and fresh read-only preflight before reserving requestId or allowing render
 * writes. Signing stays internal and happens only after manifest, file bytes,
 * and FFprobe identity have all been reconciled.
 */
export async function executeTrustedRender(
  input: TrustedRenderExecutorInput,
): Promise<TrustedRenderExecutorResult> {
  const requestInspection = inspectRenderAttestationRequest(input.request);
  if (!requestInspection.valid) {
    throw new Error(
      `invalid render attestation request: ${
        requestInspection.errors.join("; ")
      }`,
    );
  }
  const request = requestInspection.value;
  if (!sameCanonical(request.executor, input.executorIdentity)) {
    throw new Error(
      "request.executor does not match the executor's fixed identity.",
    );
  }
  const roots = normalizeRoots(input.outputRoot, input.cacheRoot);
  const keyId = strictIdentifier(input.signing?.keyId, "signing.keyId");
  const privateKey = normalizePrivateKey(input.signing?.privateKey);
  if (
    typeof input.renderer?.preflight !== "function"
    || typeof input.renderer?.render !== "function"
    || typeof input.measureOutput !== "function"
    || typeof input.ledger?.reserve !== "function"
    || typeof input.ledger?.commit !== "function"
    || typeof input.ledger?.release !== "function"
  ) {
    throw new Error("trusted render adapters are incomplete.");
  }
  ensureNotAborted(input.signal);

  const plan = clonePlan(input.plan);
  const preflight = snapshotPreflight(
    await input.renderer.preflight({
      plan: clonePlan(plan),
      signal: input.signal,
    }),
  );
  ensureNotAborted(input.signal);
  assertProxyPreflightIntegrity(preflight);
  assertRequestMatchesPreflight(request, preflight);
  const [outputRootIdentity, cacheRootIdentity] = await Promise.all([
    pinControlledRoot(roots.outputRoot, "outputRoot"),
    pinControlledRoot(roots.cacheRoot, "cacheRoot"),
  ]);
  if (
    pathIsWithin(outputRootIdentity.realPath, cacheRootIdentity.realPath)
    || pathIsWithin(cacheRootIdentity.realPath, outputRootIdentity.realPath)
  ) {
    throw new Error(
      "outputRoot and cacheRoot real paths must be disjoint controlled roots.",
    );
  }

  const now = input.now || Date.now;
  const startedAt = canonicalTimestamp(now, "startedAt");
  if (Date.parse(startedAt) < Date.parse(request.requestedAt)) {
    throw new Error("request.requestedAt is later than the executor clock.");
  }
  const reservation = await input.ledger.reserve({
    requestId: request.requestId,
    requestDigestSha256: request.requestDigestSha256,
    signal: input.signal,
  });
  if (!reservation) {
    throw new Error(
      `render requestId ${request.requestId} is already reserved or committed.`,
    );
  }

  let committed = false;
  try {
    assertReservation(reservation, request);
    ensureNotAborted(input.signal);
    const [currentOutputRoot, currentCacheRoot] = await Promise.all([
      pinControlledRoot(roots.outputRoot, "outputRoot"),
      pinControlledRoot(roots.cacheRoot, "cacheRoot"),
    ]);
    if (
      !sameControlledRoot(outputRootIdentity, currentOutputRoot)
      || !sameControlledRoot(cacheRootIdentity, currentCacheRoot)
    ) {
      throw new Error("controlled render root identity changed before render.");
    }
    const rawManifest = await input.renderer.render({
      plan: clonePlan(plan),
      attestedPreflight: structuredClone(preflight),
      outputRoot: roots.outputRoot,
      cacheRoot: roots.cacheRoot,
      signal: input.signal,
    });
    ensureNotAborted(input.signal);
    assertManifestShape(rawManifest);
    const manifest = structuredClone(rawManifest);
    assertManifestInputChain(manifest, request, preflight);
    const observedOutput = await measureStableOutput({
      manifest,
      outputRoot: outputRootIdentity,
      measureOutput: input.measureOutput,
      signal: input.signal,
    });
    assertManifestOutputChain(manifest, observedOutput);
    ensureNotAborted(input.signal);
    const [finalOutputRoot, finalCacheRoot] = await Promise.all([
      pinControlledRoot(roots.outputRoot, "outputRoot"),
      pinControlledRoot(roots.cacheRoot, "cacheRoot"),
    ]);
    if (
      !sameControlledRoot(outputRootIdentity, finalOutputRoot)
      || !sameControlledRoot(cacheRootIdentity, finalCacheRoot)
    ) {
      throw new Error("controlled render root identity changed during render.");
    }
    const completedAt = canonicalTimestamp(now, "completedAt");
    if (Date.parse(completedAt) < Date.parse(startedAt)) {
      throw new Error("executor clock moved backwards during render.");
    }
    const signedReceipt = signRenderAttestationReceipt({
      request,
      output: observedOutput,
      startedAt,
      completedAt,
      keyId,
      privateKey,
    });
    await input.ledger.commit(reservation, {
      receiptDigestSha256: signedReceipt.receiptDigestSha256,
      output: observedOutput,
    });
    committed = true;
    return {
      manifest: structuredClone(manifest),
      observedOutput: { ...observedOutput },
      signedReceipt: structuredClone(signedReceipt),
    };
  } catch (error) {
    if (!committed) {
      try {
        await input.ledger.release(reservation);
      } catch (releaseError) {
        throw new AggregateError(
          [error, releaseError],
          "trusted render failed and reservation release also failed.",
        );
      }
    }
    throw error;
  }
}
