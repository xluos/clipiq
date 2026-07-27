import {
  KeyObject,
  createHash,
  createPrivateKey,
} from "node:crypto";
import {
  spawn,
  type ChildProcessWithoutNullStreams,
} from "node:child_process";
import { createReadStream, promises as fs } from "node:fs";
import path from "node:path";
import type {
  EditorialDevRendererAdapter,
  EditorialDevRendererResult,
} from "./editorial-dev-executor";
import {
  canonicalRenderAttestationJson,
  type RenderAttestationPrivateKey,
  type RenderAttestedOutput,
  type RenderExecutorIdentity,
} from "./render-attestation";
import {
  executeTrustedRender,
  type TrustedRenderRequestLedger,
} from "./trusted-render-executor";
import {
  FileTrustedRenderRequestLedger,
} from "./trusted-render-file-ledger";
import {
  parseRenderedFfprobeVideoIdentity,
} from "./media-probe-identity";
import {
  PROXY_RENDERER_ID,
  PROXY_RENDERER_VERSION,
  digestProxyFfprobeDocument,
  preflightEditPlanProxy,
  renderEditPlanProxy,
  type ProxyProgress,
  type ProxyRenderPreflightIdentity,
} from "../editing/proxy-renderer";

export const EDITORIAL_LOCAL_RENDER_ADAPTER_SCHEMA =
  "clipiq.editorial-local-render-adapter/v1" as const;

const SAFE_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:@/-]{0,255}$/;
const SHA256_PATTERN = /^[a-f0-9]{64}$/;
const MAX_FFPROBE_STDOUT_BYTES = 16 * 1024 * 1024;
const MAX_FFPROBE_STDERR_BYTES = 1024 * 1024;

type ChildRegistration = {
  kill: (signal?: string) => void;
};

type StablePathIdentity = {
  path: string;
  realPath: string;
  kind: "file" | "directory";
  dev: bigint;
  ino: bigint;
  mode: bigint;
  size?: bigint;
  mtimeNs?: bigint;
  ctimeNs?: bigint;
};

type StableOutputStat = {
  dev: bigint;
  ino: bigint;
  mode: bigint;
  size: bigint;
  mtimeNs: bigint;
  ctimeNs: bigint;
};

export type EditorialLocalRenderAdapterConfiguration = {
  ffmpegPath: string;
  ffprobePath: string;
  outputRoot: string;
  cacheRoot: string;
  signingKeyId: string;
  /**
   * Stable identity of the durable replay ledger. File ledgers are verified
   * against their root. A generic ledger must supply an immutable backend
   * identity; falsely reusing an identity defeats replay protection.
   */
  ledgerIdentity: EditorialLocalRenderLedgerIdentity;
};

export type EditorialLocalRenderLedgerIdentity = {
  kind: string;
  identitySha256: string;
};

export type EditorialLocalRenderAdapterOptions =
  EditorialLocalRenderAdapterConfiguration & {
    executorIdentity: RenderExecutorIdentity;
    signingPrivateKey: RenderAttestationPrivateKey;
    ledger: TrustedRenderRequestLedger;
    registerChild?: (child: ChildRegistration) => void;
    onProgress?: (progress: ProxyProgress) => void;
    now?: () => number;
  };

function abortError(): Error {
  const error = new Error("Editorial local render operation was aborted.");
  error.name = "AbortError";
  return error;
}

function ensureNotAborted(signal?: AbortSignal): void {
  if (signal?.aborted) throw abortError();
}

function plainDataRecord(
  value: unknown,
  label: string,
  requiredKeys: readonly string[],
  optionalKeys: readonly string[] = [],
): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error(`${label} must be a plain data object.`);
  }
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) {
    throw new Error(`${label} must be a plain data object.`);
  }
  if (Object.getOwnPropertySymbols(value).length > 0) {
    throw new Error(`${label} cannot contain symbol fields.`);
  }
  const record = value as Record<string, unknown>;
  const names = Object.getOwnPropertyNames(record);
  const allowed = new Set([...requiredKeys, ...optionalKeys]);
  if (
    requiredKeys.some((key) => !names.includes(key))
    || names.some((key) => !allowed.has(key))
  ) {
    throw new Error(`${label} contains unexpected or missing fields.`);
  }
  for (const name of names) {
    const descriptor = Object.getOwnPropertyDescriptor(record, name);
    if (
      !descriptor
      || !Object.hasOwn(descriptor, "value")
      || descriptor.enumerable !== true
    ) {
      throw new Error(`${label}.${name} must be an enumerable data field.`);
    }
  }
  return record;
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

function normalizeAbsolutePath(value: unknown, label: string): string {
  if (
    typeof value !== "string"
    || !value
    || value !== value.trim()
    || value.includes("\0")
    || !path.isAbsolute(value)
  ) {
    throw new Error(`${label} must be a non-empty absolute path.`);
  }
  const normalized = path.resolve(value);
  if (samePath(normalized, path.parse(normalized).root)) {
    throw new Error(`${label} cannot be a filesystem root.`);
  }
  return normalized;
}

function samePath(left: string, right: string): boolean {
  const normalizedLeft = path.resolve(left);
  const normalizedRight = path.resolve(right);
  return process.platform === "win32"
    ? normalizedLeft.toLowerCase() === normalizedRight.toLowerCase()
    : normalizedLeft === normalizedRight;
}

function pathWithin(root: string, candidate: string): boolean {
  const relative = path.relative(root, candidate);
  return relative === ""
    || (
      relative !== ".."
      && !relative.startsWith(`..${path.sep}`)
      && !path.isAbsolute(relative)
    );
}

function canonicalDigest(value: unknown): string {
  return createHash("sha256")
    .update(canonicalRenderAttestationJson(value), "utf8")
    .digest("hex");
}

function sameCanonical(left: unknown, right: unknown): boolean {
  try {
    return canonicalRenderAttestationJson(left)
      === canonicalRenderAttestationJson(right);
  } catch {
    return false;
  }
}

function canonicalClone<T>(value: T, label: string): T {
  try {
    canonicalRenderAttestationJson(value);
    return structuredClone(value);
  } catch {
    throw new Error(`${label} must be canonical structured-cloneable data.`);
  }
}

function normalizeExecutorIdentity(
  value: RenderExecutorIdentity,
): RenderExecutorIdentity {
  const record = plainDataRecord(
    value,
    "executorIdentity",
    [
      "executorId",
      "executorVersion",
      "buildSha256",
      "configurationSha256",
    ],
  );
  const executorVersion = String(record.executorVersion || "");
  if (!executorVersion || executorVersion !== executorVersion.trim()) {
    throw new Error("executorIdentity.executorVersion is invalid.");
  }
  return {
    executorId: strictIdentifier(
      record.executorId,
      "executorIdentity.executorId",
    ),
    executorVersion,
    buildSha256: strictSha256(
      record.buildSha256,
      "executorIdentity.buildSha256",
    ),
    configurationSha256: strictSha256(
      record.configurationSha256,
      "executorIdentity.configurationSha256",
    ),
  };
}

function normalizeLedgerIdentity(
  value: EditorialLocalRenderLedgerIdentity,
): EditorialLocalRenderLedgerIdentity {
  const record = plainDataRecord(
    value,
    "ledgerIdentity",
    ["kind", "identitySha256"],
  );
  return {
    kind: strictIdentifier(record.kind, "ledgerIdentity.kind"),
    identitySha256: strictSha256(
      record.identitySha256,
      "ledgerIdentity.identitySha256",
    ),
  };
}

function normalizeConfiguration(
  value: EditorialLocalRenderAdapterConfiguration,
): EditorialLocalRenderAdapterConfiguration {
  const record = plainDataRecord(
    value,
    "local render configuration",
    [
      "ffmpegPath",
      "ffprobePath",
      "outputRoot",
      "cacheRoot",
      "signingKeyId",
      "ledgerIdentity",
    ],
  );
  const ffmpegPath = normalizeAbsolutePath(record.ffmpegPath, "ffmpegPath");
  const ffprobePath = normalizeAbsolutePath(record.ffprobePath, "ffprobePath");
  const outputRoot = normalizeAbsolutePath(record.outputRoot, "outputRoot");
  const cacheRoot = normalizeAbsolutePath(record.cacheRoot, "cacheRoot");
  if (
    pathWithin(outputRoot, cacheRoot)
    || pathWithin(cacheRoot, outputRoot)
  ) {
    throw new Error("outputRoot and cacheRoot must be disjoint controlled roots.");
  }
  return {
    ffmpegPath,
    ffprobePath,
    outputRoot,
    cacheRoot,
    signingKeyId: strictIdentifier(record.signingKeyId, "signingKeyId"),
    ledgerIdentity: normalizeLedgerIdentity(
      record.ledgerIdentity as EditorialLocalRenderLedgerIdentity,
    ),
  };
}

export function editorialLocalRenderFileLedgerIdentity(
  rootDirectory: string,
): EditorialLocalRenderLedgerIdentity {
  const normalizedRoot = normalizeAbsolutePath(
    rootDirectory,
    "ledger rootDirectory",
  );
  return {
    kind: "file-ledger-v1",
    identitySha256: canonicalDigest({
      schemaVersion: "clipiq.trusted-render-file-ledger/identity-v1",
      kind: "file-ledger-v1",
      rootDirectory: normalizedRoot,
    }),
  };
}

export function editorialLocalRenderAdapterConfigurationDigest(
  value: EditorialLocalRenderAdapterConfiguration,
): string {
  const configuration = normalizeConfiguration(value);
  return canonicalDigest({
    schemaVersion: EDITORIAL_LOCAL_RENDER_ADAPTER_SCHEMA,
    executionMode: "same_process_local",
    rendererId: PROXY_RENDERER_ID,
    rendererVersion: PROXY_RENDERER_VERSION,
    ...configuration,
  });
}

function normalizePrivateKey(value: RenderAttestationPrivateKey): KeyObject {
  let key: KeyObject;
  try {
    key = value instanceof KeyObject ? value : createPrivateKey(value);
  } catch {
    throw new Error("signingPrivateKey must be a valid Ed25519 private key.");
  }
  if (key.type !== "private" || key.asymmetricKeyType !== "ed25519") {
    throw new Error("signingPrivateKey must be a valid Ed25519 private key.");
  }
  return key;
}

async function inspectStablePath(
  targetPath: string,
  kind: "file" | "directory",
  label: string,
): Promise<StablePathIdentity> {
  const link = await fs.lstat(targetPath, { bigint: true });
  if (
    link.isSymbolicLink()
    || (kind === "file" ? !link.isFile() : !link.isDirectory())
  ) {
    throw new Error(`${label} must be an ordinary ${kind}.`);
  }
  const realPath = await fs.realpath(targetPath);
  const metadata = await fs.stat(realPath, { bigint: true });
  if (kind === "file" ? !metadata.isFile() : !metadata.isDirectory()) {
    throw new Error(`${label} must resolve to an ordinary ${kind}.`);
  }
  return {
    path: targetPath,
    realPath,
    kind,
    dev: metadata.dev,
    ino: metadata.ino,
    mode: metadata.mode,
    ...(kind === "file"
      ? {
        size: metadata.size,
        mtimeNs: metadata.mtimeNs,
        ctimeNs: metadata.ctimeNs,
      }
      : {}),
  };
}

function sameStablePath(
  left: StablePathIdentity,
  right: StablePathIdentity,
): boolean {
  return left.kind === right.kind
    && samePath(left.path, right.path)
    && samePath(left.realPath, right.realPath)
    && left.dev === right.dev
    && left.ino === right.ino
    && left.mode === right.mode
    && (
      left.kind === "directory"
      || (
        left.size === right.size
        && left.mtimeNs === right.mtimeNs
        && left.ctimeNs === right.ctimeNs
      )
    );
}

class FixedLocalRenderEnvironment {
  readonly #configuration: EditorialLocalRenderAdapterConfiguration;
  #identities?: StablePathIdentity[];

  constructor(configuration: EditorialLocalRenderAdapterConfiguration) {
    this.#configuration = configuration;
  }

  async assertStable(signal?: AbortSignal): Promise<void> {
    ensureNotAborted(signal);
    const observed = await Promise.all([
      inspectStablePath(
        this.#configuration.ffmpegPath,
        "file",
        "ffmpegPath",
      ),
      inspectStablePath(
        this.#configuration.ffprobePath,
        "file",
        "ffprobePath",
      ),
      inspectStablePath(
        this.#configuration.outputRoot,
        "directory",
        "outputRoot",
      ),
      inspectStablePath(
        this.#configuration.cacheRoot,
        "directory",
        "cacheRoot",
      ),
    ]);
    const outputRoot = observed[2].realPath;
    const cacheRoot = observed[3].realPath;
    if (
      pathWithin(outputRoot, cacheRoot)
      || pathWithin(cacheRoot, outputRoot)
    ) {
      throw new Error(
        "outputRoot and cacheRoot real paths must be disjoint.",
      );
    }
    if (!this.#identities) {
      this.#identities = observed;
    } else if (
      this.#identities.some(
        (identity, index) => !sameStablePath(identity, observed[index]),
      )
    ) {
      throw new Error(
        "fixed renderer binary or controlled root identity drifted.",
      );
    }
    ensureNotAborted(signal);
  }
}

function stableOutputStat(metadata: {
  dev: bigint;
  ino: bigint;
  mode: bigint;
  size: bigint;
  mtimeNs: bigint;
  ctimeNs: bigint;
}): StableOutputStat {
  return {
    dev: metadata.dev,
    ino: metadata.ino,
    mode: metadata.mode,
    size: metadata.size,
    mtimeNs: metadata.mtimeNs,
    ctimeNs: metadata.ctimeNs,
  };
}

function sameStableOutputStat(
  left: StableOutputStat,
  right: StableOutputStat,
): boolean {
  return left.dev === right.dev
    && left.ino === right.ino
    && left.mode === right.mode
    && left.size === right.size
    && left.mtimeNs === right.mtimeNs
    && left.ctimeNs === right.ctimeNs;
}

async function ordinaryOutputStat(
  outputPath: string,
): Promise<StableOutputStat> {
  const metadata = await fs.lstat(outputPath, { bigint: true });
  if (
    !metadata.isFile()
    || metadata.isSymbolicLink()
    || metadata.size <= 0n
  ) {
    throw new Error("rendered output must be a non-empty ordinary file.");
  }
  return stableOutputStat(metadata);
}

async function streamedSha256(
  filePath: string,
  signal?: AbortSignal,
): Promise<string> {
  ensureNotAborted(signal);
  const hash = createHash("sha256");
  await new Promise<void>((resolve, reject) => {
    const input = createReadStream(filePath);
    const onAbort = () => input.destroy(abortError());
    signal?.addEventListener("abort", onAbort, { once: true });
    input.on("data", (chunk) => hash.update(chunk));
    input.once("error", (error) => {
      signal?.removeEventListener("abort", onAbort);
      reject(error);
    });
    input.once("end", () => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    });
  });
  ensureNotAborted(signal);
  return hash.digest("hex");
}

async function runFfprobeJson(input: {
  ffprobePath: string;
  outputPath: string;
  signal?: AbortSignal;
  registerChild?: (child: ChildRegistration) => void;
}): Promise<unknown> {
  ensureNotAborted(input.signal);
  const result = await new Promise<Buffer>((resolve, reject) => {
    const child = spawn(input.ffprobePath, [
      "-v", "error",
      "-show_streams",
      "-show_format",
      "-of", "json",
      input.outputPath,
    ], {
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    }) as ChildProcessWithoutNullStreams;
    let settled = false;
    let stdoutBytes = 0;
    let stderrBytes = 0;
    const stdout: Buffer[] = [];
    const stderr: Buffer[] = [];
    let streamFailure: Error | undefined;

    const finishReject = (error: unknown) => {
      if (settled) return;
      settled = true;
      input.signal?.removeEventListener("abort", onAbort);
      reject(error);
    };
    const finishResolve = (value: Buffer) => {
      if (settled) return;
      settled = true;
      input.signal?.removeEventListener("abort", onAbort);
      resolve(value);
    };
    const kill = (signal?: string) => {
      try {
        child.kill(signal as NodeJS.Signals | number | undefined);
      } catch {
        // The process may already have exited.
      }
    };
    const onAbort = () => kill("SIGTERM");
    input.signal?.addEventListener("abort", onAbort, { once: true });
    try {
      input.registerChild?.({ kill });
    } catch (error) {
      kill("SIGTERM");
      finishReject(error);
      return;
    }

    child.stdout.on("data", (chunk: Buffer) => {
      if (streamFailure) return;
      stdoutBytes += chunk.length;
      if (stdoutBytes > MAX_FFPROBE_STDOUT_BYTES) {
        streamFailure = new Error("FFprobe JSON output exceeded the size limit.");
        kill("SIGTERM");
        return;
      }
      stdout.push(Buffer.from(chunk));
    });
    child.stderr.on("data", (chunk: Buffer) => {
      if (stderrBytes >= MAX_FFPROBE_STDERR_BYTES) return;
      const remaining = MAX_FFPROBE_STDERR_BYTES - stderrBytes;
      const bounded = chunk.subarray(0, remaining);
      stderrBytes += bounded.length;
      stderr.push(Buffer.from(bounded));
    });
    child.once("error", finishReject);
    child.once("close", (code) => {
      if (input.signal?.aborted) {
        finishReject(abortError());
        return;
      }
      if (streamFailure) {
        finishReject(streamFailure);
        return;
      }
      if (code !== 0) {
        const detail = Buffer.concat(stderr)
          .toString("utf8")
          .trim()
          .split(/\r?\n/)
          .slice(-8)
          .join("\n");
        finishReject(new Error(
          `FFprobe failed (${code ?? "signal"}): ${detail}`,
        ));
        return;
      }
      finishResolve(Buffer.concat(stdout));
    });
  });
  ensureNotAborted(input.signal);
  try {
    const parsed = JSON.parse(result.toString("utf8")) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new Error("not an object");
    }
    return parsed;
  } catch {
    throw new Error("FFprobe did not return a valid JSON object.");
  }
}

async function measureOutput(input: {
  ffprobePath: string;
  outputPath: string;
  signal?: AbortSignal;
  registerChild?: (child: ChildRegistration) => void;
}): Promise<{
  output: RenderAttestedOutput;
  ffprobeDocument: unknown;
}> {
  ensureNotAborted(input.signal);
  const before = await ordinaryOutputStat(input.outputPath);
  const mediaSha256 = await streamedSha256(input.outputPath, input.signal);
  const ffprobeDocument = await runFfprobeJson(input);
  const after = await ordinaryOutputStat(input.outputPath);
  if (!sameStableOutputStat(before, after)) {
    throw new Error("rendered output changed during independent measurement.");
  }
  const bytes = Number(after.size);
  if (!Number.isSafeInteger(bytes) || bytes <= 0) {
    throw new Error("rendered output size is not a positive safe integer.");
  }
  const probe = parseRenderedFfprobeVideoIdentity(
    ffprobeDocument,
    "rendered output FFprobe document",
  );
  if (probe.sizeBytes !== bytes) {
    throw new Error(
      "rendered output FFprobe size does not match the measured file.",
    );
  }
  return {
    output: {
      mediaSha256,
      bytes,
      ffprobeDigestSha256:
        digestProxyFfprobeDocument(ffprobeDocument),
    },
    ffprobeDocument,
  };
}

/**
 * Builds a same-process composition of the Dev renderer boundary and the
 * trusted render executor. This keeps the signing key inside the returned
 * closures, but it deliberately does not claim sidecar or OS-process isolation.
 */
export function createEditorialLocalRenderAdapter(
  rawOptions: EditorialLocalRenderAdapterOptions,
): EditorialDevRendererAdapter {
  const optionRecord = plainDataRecord(
    rawOptions,
    "local render adapter options",
    [
      "ffmpegPath",
      "ffprobePath",
      "outputRoot",
      "cacheRoot",
      "signingKeyId",
      "ledgerIdentity",
      "executorIdentity",
      "signingPrivateKey",
      "ledger",
    ],
    ["registerChild", "onProgress", "now"],
  );
  const configuration = normalizeConfiguration({
    ffmpegPath: optionRecord.ffmpegPath as string,
    ffprobePath: optionRecord.ffprobePath as string,
    outputRoot: optionRecord.outputRoot as string,
    cacheRoot: optionRecord.cacheRoot as string,
    signingKeyId: optionRecord.signingKeyId as string,
    ledgerIdentity:
      optionRecord.ledgerIdentity as EditorialLocalRenderLedgerIdentity,
  });
  const executorIdentity = normalizeExecutorIdentity(
    optionRecord.executorIdentity as RenderExecutorIdentity,
  );
  const expectedConfigurationDigest =
    editorialLocalRenderAdapterConfigurationDigest(configuration);
  if (
    executorIdentity.configurationSha256
      !== expectedConfigurationDigest
  ) {
    throw new Error(
      "executorIdentity.configurationSha256 does not bind the fixed local renderer configuration.",
    );
  }
  const privateKey = normalizePrivateKey(
    optionRecord.signingPrivateKey as RenderAttestationPrivateKey,
  );
  const ledger =
    optionRecord.ledger as TrustedRenderRequestLedger;
  if (
    !ledger
    || typeof ledger.reserve !== "function"
    || typeof ledger.commit !== "function"
    || typeof ledger.release !== "function"
  ) {
    throw new Error("ledger must implement TrustedRenderRequestLedger.");
  }
  if (ledger instanceof FileTrustedRenderRequestLedger) {
    const derivedIdentity = editorialLocalRenderFileLedgerIdentity(
      ledger.rootDirectory,
    );
    if (!sameCanonical(configuration.ledgerIdentity, derivedIdentity)) {
      throw new Error(
        "ledgerIdentity does not bind the injected file ledger root.",
      );
    }
  }
  if (
    optionRecord.registerChild !== undefined
    && typeof optionRecord.registerChild !== "function"
  ) {
    throw new Error("registerChild must be a function.");
  }
  if (
    optionRecord.onProgress !== undefined
    && typeof optionRecord.onProgress !== "function"
  ) {
    throw new Error("onProgress must be a function.");
  }
  if (
    optionRecord.now !== undefined
    && typeof optionRecord.now !== "function"
  ) {
    throw new Error("now must be a function.");
  }
  const registerChild = optionRecord.registerChild as
    | EditorialLocalRenderAdapterOptions["registerChild"]
    | undefined;
  const onProgress = optionRecord.onProgress as
    | EditorialLocalRenderAdapterOptions["onProgress"]
    | undefined;
  const now = optionRecord.now as (() => number) | undefined;
  const environment = new FixedLocalRenderEnvironment(configuration);

  const adapter: EditorialDevRendererAdapter = {
    async preflight(input) {
      ensureNotAborted(input.signal);
      await environment.assertStable(input.signal);
      const plan = structuredClone(input.plan);
      const expectedPlan = canonicalClone(
        input.expectedPlan,
        "expectedPlan",
      );
      const requiredSources = canonicalClone(
        input.requiredSources,
        "requiredSources",
      );
      const sourceBindings = canonicalClone(
        input.sourceBindings,
        "sourceBindings",
      );
      const preflight = await preflightEditPlanProxy(plan, {
        ffprobePath: configuration.ffprobePath,
        quality: input.quality,
        subtitleMode: input.subtitleMode,
        requiredSourceBindings: sourceBindings,
        signal: input.signal,
        registerChild,
      });
      ensureNotAborted(input.signal);
      await environment.assertStable(input.signal);
      if (
        !sameCanonical(preflight.plan, expectedPlan)
        || !sameCanonical(preflight.sources, requiredSources)
        || !sameCanonical(preflight.sourceBindings, sourceBindings)
        || preflight.configuration.quality !== input.quality
        || preflight.configuration.subtitleMode !== input.subtitleMode
      ) {
        throw new Error(
          "local renderer preflight drifted from the expected plan, all-source identity, or configuration.",
        );
      }
      return structuredClone(preflight);
    },

    async render(input): Promise<EditorialDevRendererResult> {
      ensureNotAborted(input.signal);
      await environment.assertStable(input.signal);
      const plan = structuredClone(input.plan);
      const boundPreflight = canonicalClone(
        input.preflight,
        "render preflight",
      ) as ProxyRenderPreflightIdentity;
      const request = canonicalClone(input.request, "render request");
      let measuredFfprobeDocument: unknown;
      let measurementCount = 0;
      const trusted = await executeTrustedRender({
        request,
        plan,
        executorIdentity: { ...executorIdentity },
        signing: {
          keyId: configuration.signingKeyId,
          privateKey,
        },
        outputRoot: configuration.outputRoot,
        cacheRoot: configuration.cacheRoot,
        ledger,
        renderer: {
          async preflight({ plan: freshPlan, signal }) {
            ensureNotAborted(signal);
            await environment.assertStable(signal);
            const fresh = await preflightEditPlanProxy(freshPlan, {
              ffprobePath: configuration.ffprobePath,
              quality: boundPreflight.configuration.quality,
              subtitleMode:
                boundPreflight.configuration.subtitleMode,
              requiredSourceBindings:
                boundPreflight.sourceBindings,
              signal,
              registerChild,
            });
            if (!sameCanonical(fresh, boundPreflight)) {
              throw new Error(
                "fresh all-source preflight drifted from the requested render identity.",
              );
            }
            return fresh;
          },
          async render({
            plan: trustedPlan,
            attestedPreflight,
            outputRoot,
            cacheRoot,
            signal,
          }) {
            if (
              !samePath(outputRoot, configuration.outputRoot)
              || !samePath(cacheRoot, configuration.cacheRoot)
              || !sameCanonical(attestedPreflight, boundPreflight)
            ) {
              throw new Error(
                "trusted renderer roots or attested configuration drifted.",
              );
            }
            await environment.assertStable(signal);
            return renderEditPlanProxy(trustedPlan, {
              ffmpegPath: configuration.ffmpegPath,
              ffprobePath: configuration.ffprobePath,
              outputRoot: configuration.outputRoot,
              cacheRoot: configuration.cacheRoot,
              quality: attestedPreflight.configuration.quality,
              subtitleMode:
                attestedPreflight.configuration.subtitleMode,
              attestedPreflight,
              signal,
              registerChild,
              onProgress,
              now,
            });
          },
        },
        measureOutput: async ({ outputPath, signal }) => {
          measurementCount += 1;
          if (measurementCount !== 1) {
            throw new Error(
              "trusted executor requested output measurement more than once.",
            );
          }
          const measured = await measureOutput({
            ffprobePath: configuration.ffprobePath,
            outputPath,
            signal,
            registerChild,
          });
          measuredFfprobeDocument = structuredClone(
            measured.ffprobeDocument,
          );
          return measured.output;
        },
        signal: input.signal,
        now,
      });
      ensureNotAborted(input.signal);
      await environment.assertStable(input.signal);
      if (
        measuredFfprobeDocument === undefined
        || measurementCount !== 1
        || trusted.observedOutput.ffprobeDigestSha256
          !== digestProxyFfprobeDocument(measuredFfprobeDocument)
      ) {
        throw new Error(
          "trusted render did not return one bound raw FFprobe document.",
        );
      }
      return {
        manifest: structuredClone(trusted.manifest),
        ffprobeDocument: structuredClone(measuredFfprobeDocument),
        observedOutput: { ...trusted.observedOutput },
        signedReceipt: structuredClone(trusted.signedReceipt),
      };
    },
  };
  return Object.freeze(adapter);
}
