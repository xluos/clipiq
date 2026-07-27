import {
  KeyObject,
  createHash,
  createPrivateKey,
  createPublicKey,
} from "node:crypto";
import path from "node:path";
import {
  lstat,
  realpath,
  stat,
} from "node:fs/promises";
import {
  canonicalEditorialCasesJson,
} from "./editorial-cases";
import {
  createEditorialLocalRenderAdapter,
  editorialLocalRenderAdapterConfigurationDigest,
  editorialLocalRenderFileLedgerIdentity,
  type EditorialLocalRenderAdapterConfiguration,
} from "./editorial-local-render-adapter";
import {
  FileTrustedRenderRequestLedger,
} from "./trusted-render-file-ledger";
import type {
  EditorialDevRendererAdapter,
} from "./editorial-dev-executor";
import type {
  ProxyProgress,
} from "../editing/proxy-renderer";
import type {
  RenderAttestationPrivateKey,
  RenderExecutorIdentity,
  TrustedRenderExecutorKey,
} from "./render-attestation";

export const EDITORIAL_LOCAL_RENDER_RUNTIME_VERSION = 1 as const;
export const EDITORIAL_LOCAL_RENDER_RUNTIME_SCHEMA =
  "clipiq.editorial-local-render-runtime/v1" as const;

export type EditorialLocalRenderRuntimeDescriptorPreimage = {
  version: typeof EDITORIAL_LOCAL_RENDER_RUNTIME_VERSION;
  ffmpegPath: string;
  ffprobePath: string;
  outputRoot: string;
  cacheRoot: string;
  ledgerRoot: string;
  signingKeyId: string;
  executorIdentity: RenderExecutorIdentity;
};

export type EditorialLocalRenderRuntimeDescriptor =
  EditorialLocalRenderRuntimeDescriptorPreimage & {
    digest: string;
  };

export type EditorialLocalRenderRuntimeOptions = {
  descriptor: unknown;
  signingPrivateKey: RenderAttestationPrivateKey;
  trustedPublicKeys: readonly TrustedRenderExecutorKey[];
  registerChild?: (child: { kill: (signal?: string) => void }) => void;
  onProgress?: (progress: ProxyProgress) => void;
  now?: () => number;
};

export type EditorialLocalRenderRuntime = Readonly<{
  descriptor: Readonly<EditorialLocalRenderRuntimeDescriptor>;
  adapter: EditorialDevRendererAdapter;
}>;

const SHA256_PATTERN = /^[a-f0-9]{64}$/;
const SAFE_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:@/-]{0,255}$/;

function assertPlainDataRecord(
  value: unknown,
  label: string,
  requiredKeys: readonly string[],
  optionalKeys: readonly string[] = [],
): asserts value is Record<string, unknown> {
  if (
    !value
    || typeof value !== "object"
    || Array.isArray(value)
    || Object.getPrototypeOf(value) !== Object.prototype
  ) {
    throw new TypeError(`${label} must be an ordinary plain object.`);
  }
  const allowed = new Set([...requiredKeys, ...optionalKeys]);
  const keys: string[] = [];
  for (const key of Reflect.ownKeys(value)) {
    if (typeof key !== "string") {
      throw new TypeError(`${label} cannot contain symbol fields.`);
    }
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (
      !descriptor
      || !descriptor.enumerable
      || !Object.prototype.hasOwnProperty.call(descriptor, "value")
    ) {
      throw new TypeError(`${label}.${key} must be an enumerable data field.`);
    }
    if (!allowed.has(key)) {
      throw new TypeError(`${label} contains an unknown field: ${key}.`);
    }
    keys.push(key);
  }
  for (const key of requiredKeys) {
    if (!keys.includes(key)) {
      throw new TypeError(`${label} is missing required field: ${key}.`);
    }
  }
}

function dataValue(
  value: Record<string, unknown>,
  key: string,
  label: string,
): unknown {
  const descriptor = Object.getOwnPropertyDescriptor(value, key);
  if (
    !descriptor
    || !descriptor.enumerable
    || !Object.prototype.hasOwnProperty.call(descriptor, "value")
  ) {
    throw new TypeError(`${label}.${key} must be an enumerable data field.`);
  }
  return descriptor.value;
}

function strictIdentifier(value: unknown, label: string): string {
  if (typeof value !== "string" || !SAFE_ID_PATTERN.test(value)) {
    throw new TypeError(`${label} must be a safe identifier.`);
  }
  return value;
}

function strictSha256(value: unknown, label: string): string {
  if (typeof value !== "string" || !SHA256_PATTERN.test(value)) {
    throw new TypeError(`${label} must be a lowercase SHA-256 digest.`);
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
    throw new TypeError(`${label} must be a trimmed absolute path.`);
  }
  const normalized = path.normalize(value);
  if (normalized !== value) {
    throw new TypeError(`${label} must already be a normalized path.`);
  }
  if (normalized === path.parse(normalized).root) {
    throw new TypeError(`${label} cannot be a filesystem root.`);
  }
  return normalized;
}

function pathKey(value: string): string {
  const resolved = path.resolve(value);
  return process.platform === "win32"
    ? resolved.toLocaleLowerCase("en-US")
    : resolved;
}

function pathWithin(parent: string, child: string): boolean {
  const parentKey = pathKey(parent);
  const childKey = pathKey(child);
  if (parentKey === childKey) return true;
  const relative = path.relative(parentKey, childKey);
  return relative !== ""
    && relative !== ".."
    && !relative.startsWith(`..${path.sep}`)
    && !path.isAbsolute(relative);
}

function assertDisjointRoots(
  entries: readonly { label: string; value: string }[],
): void {
  for (let left = 0; left < entries.length; left += 1) {
    for (let right = left + 1; right < entries.length; right += 1) {
      if (
        pathWithin(entries[left].value, entries[right].value)
        || pathWithin(entries[right].value, entries[left].value)
      ) {
        throw new Error(
          `${entries[left].label} and ${entries[right].label} must be disjoint controlled roots.`,
        );
      }
    }
  }
}

function normalizeExecutorIdentity(
  value: unknown,
  label = "executorIdentity",
): RenderExecutorIdentity {
  assertPlainDataRecord(
    value,
    label,
    [
      "executorId",
      "executorVersion",
      "buildSha256",
      "configurationSha256",
    ],
  );
  const executorVersion = dataValue(value, "executorVersion", label);
  if (
    typeof executorVersion !== "string"
    || !executorVersion
    || executorVersion !== executorVersion.trim()
    || executorVersion.length > 256
  ) {
    throw new TypeError(`${label}.executorVersion must be a trimmed version.`);
  }
  return {
    executorId: strictIdentifier(
      dataValue(value, "executorId", label),
      `${label}.executorId`,
    ),
    executorVersion,
    buildSha256: strictSha256(
      dataValue(value, "buildSha256", label),
      `${label}.buildSha256`,
    ),
    configurationSha256: strictSha256(
      dataValue(value, "configurationSha256", label),
      `${label}.configurationSha256`,
    ),
  };
}

function normalizePreimage(
  value: unknown,
  label: string,
): EditorialLocalRenderRuntimeDescriptorPreimage {
  assertPlainDataRecord(
    value,
    label,
    [
      "version",
      "ffmpegPath",
      "ffprobePath",
      "outputRoot",
      "cacheRoot",
      "ledgerRoot",
      "signingKeyId",
      "executorIdentity",
    ],
  );
  if (dataValue(value, "version", label) !== 1) {
    throw new TypeError(`${label}.version must be 1.`);
  }
  const normalized: EditorialLocalRenderRuntimeDescriptorPreimage = {
    version: EDITORIAL_LOCAL_RENDER_RUNTIME_VERSION,
    ffmpegPath: normalizeAbsolutePath(
      dataValue(value, "ffmpegPath", label),
      `${label}.ffmpegPath`,
    ),
    ffprobePath: normalizeAbsolutePath(
      dataValue(value, "ffprobePath", label),
      `${label}.ffprobePath`,
    ),
    outputRoot: normalizeAbsolutePath(
      dataValue(value, "outputRoot", label),
      `${label}.outputRoot`,
    ),
    cacheRoot: normalizeAbsolutePath(
      dataValue(value, "cacheRoot", label),
      `${label}.cacheRoot`,
    ),
    ledgerRoot: normalizeAbsolutePath(
      dataValue(value, "ledgerRoot", label),
      `${label}.ledgerRoot`,
    ),
    signingKeyId: strictIdentifier(
      dataValue(value, "signingKeyId", label),
      `${label}.signingKeyId`,
    ),
    executorIdentity: normalizeExecutorIdentity(
      dataValue(value, "executorIdentity", label),
      `${label}.executorIdentity`,
    ),
  };
  assertDisjointRoots([
    { label: "outputRoot", value: normalized.outputRoot },
    { label: "cacheRoot", value: normalized.cacheRoot },
    { label: "ledgerRoot", value: normalized.ledgerRoot },
  ]);
  for (const binary of [
    { label: "ffmpegPath", value: normalized.ffmpegPath },
    { label: "ffprobePath", value: normalized.ffprobePath },
  ]) {
    for (const root of [
      { label: "outputRoot", value: normalized.outputRoot },
      { label: "cacheRoot", value: normalized.cacheRoot },
      { label: "ledgerRoot", value: normalized.ledgerRoot },
    ]) {
      if (pathWithin(root.value, binary.value)) {
        throw new Error(
          `${binary.label} must remain outside writable ${root.label}.`,
        );
      }
    }
  }
  const configuration: EditorialLocalRenderAdapterConfiguration = {
    ffmpegPath: normalized.ffmpegPath,
    ffprobePath: normalized.ffprobePath,
    outputRoot: normalized.outputRoot,
    cacheRoot: normalized.cacheRoot,
    signingKeyId: normalized.signingKeyId,
    ledgerIdentity: editorialLocalRenderFileLedgerIdentity(
      normalized.ledgerRoot,
    ),
  };
  const configurationDigest =
    editorialLocalRenderAdapterConfigurationDigest(configuration);
  if (
    normalized.executorIdentity.configurationSha256
      !== configurationDigest
  ) {
    throw new Error(
      `${label}.executorIdentity.configurationSha256 does not bind the local renderer configuration.`,
    );
  }
  return normalized;
}

export function digestEditorialLocalRenderRuntimeDescriptor(
  value: unknown,
): string {
  const preimage = normalizePreimage(
    value,
    "local render runtime descriptor preimage",
  );
  return createHash("sha256")
    .update(canonicalEditorialCasesJson({
      schemaVersion: EDITORIAL_LOCAL_RENDER_RUNTIME_SCHEMA,
      ...preimage,
    }), "utf8")
    .digest("hex");
}

export function loadEditorialLocalRenderRuntimeDescriptor(
  value: unknown,
): Readonly<EditorialLocalRenderRuntimeDescriptor> {
  assertPlainDataRecord(
    value,
    "local render runtime descriptor",
    [
      "version",
      "digest",
      "ffmpegPath",
      "ffprobePath",
      "outputRoot",
      "cacheRoot",
      "ledgerRoot",
      "signingKeyId",
      "executorIdentity",
    ],
  );
  const preimage = normalizePreimage({
    version: dataValue(value, "version", "local render runtime descriptor"),
    ffmpegPath:
      dataValue(value, "ffmpegPath", "local render runtime descriptor"),
    ffprobePath:
      dataValue(value, "ffprobePath", "local render runtime descriptor"),
    outputRoot:
      dataValue(value, "outputRoot", "local render runtime descriptor"),
    cacheRoot:
      dataValue(value, "cacheRoot", "local render runtime descriptor"),
    ledgerRoot:
      dataValue(value, "ledgerRoot", "local render runtime descriptor"),
    signingKeyId:
      dataValue(value, "signingKeyId", "local render runtime descriptor"),
    executorIdentity:
      dataValue(value, "executorIdentity", "local render runtime descriptor"),
  }, "local render runtime descriptor");
  const digest = strictSha256(
    dataValue(value, "digest", "local render runtime descriptor"),
    "local render runtime descriptor.digest",
  );
  const measured = digestEditorialLocalRenderRuntimeDescriptor(preimage);
  if (digest !== measured) {
    throw new Error(
      "local render runtime descriptor digest does not match its canonical preimage.",
    );
  }
  return Object.freeze({
    ...preimage,
    executorIdentity: Object.freeze({ ...preimage.executorIdentity }),
    digest,
  });
}

type RenderRuntimePathIdentity = {
  requestedPath: string;
  realPath: string;
  kind: "file" | "directory";
  dev: bigint;
  ino: bigint;
  size: bigint;
  mode: bigint;
  mtimeNs: bigint;
  ctimeNs: bigint;
};

function sameRuntimePathIdentity(
  left: RenderRuntimePathIdentity,
  right: RenderRuntimePathIdentity,
): boolean {
  return left.requestedPath === right.requestedPath
    && left.realPath === right.realPath
    && left.kind === right.kind
    && left.dev === right.dev
    && left.ino === right.ino
    && left.size === right.size
    && left.mode === right.mode
    && left.mtimeNs === right.mtimeNs
    && left.ctimeNs === right.ctimeNs;
}

async function inspectRuntimePath(
  requestedPath: string,
  kind: "file" | "directory",
  label: string,
): Promise<RenderRuntimePathIdentity> {
  const before = await lstat(requestedPath, { bigint: true });
  if (
    before.isSymbolicLink()
    || (kind === "file" ? !before.isFile() : !before.isDirectory())
    || (kind === "file" && before.size <= 0n)
  ) {
    throw new Error(`${label} must be an ordinary ${kind}.`);
  }
  const resolvedPath = await realpath(requestedPath);
  const resolved = await stat(resolvedPath, { bigint: true });
  if (
    (kind === "file" ? !resolved.isFile() : !resolved.isDirectory())
    || before.dev !== resolved.dev
    || before.ino !== resolved.ino
  ) {
    throw new Error(`${label} changed while its identity was inspected.`);
  }
  return {
    requestedPath,
    realPath: resolvedPath,
    kind,
    dev: resolved.dev,
    ino: resolved.ino,
    size: resolved.size,
    mode: resolved.mode,
    mtimeNs: resolved.mtimeNs,
    ctimeNs: resolved.ctimeNs,
  };
}

/**
 * Performs all renderer filesystem checks that are possible before model
 * initialization. The render adapter repeats and pins these identities during
 * preflight/render; this check prevents an already-invalid runtime from
 * consuming a model call first.
 */
export async function assertEditorialLocalRenderRuntimeEnvironment(
  rawDescriptor: unknown,
): Promise<void> {
  const descriptor = loadEditorialLocalRenderRuntimeDescriptor(
    rawDescriptor,
  );
  const inspectAll = () => Promise.all([
    inspectRuntimePath(descriptor.ffmpegPath, "file", "ffmpegPath"),
    inspectRuntimePath(descriptor.ffprobePath, "file", "ffprobePath"),
    inspectRuntimePath(descriptor.outputRoot, "directory", "outputRoot"),
    inspectRuntimePath(descriptor.cacheRoot, "directory", "cacheRoot"),
    inspectRuntimePath(descriptor.ledgerRoot, "directory", "ledgerRoot"),
  ]);
  const first = await inspectAll();
  assertDisjointRoots([
    { label: "outputRoot", value: first[2].realPath },
    { label: "cacheRoot", value: first[3].realPath },
    { label: "ledgerRoot", value: first[4].realPath },
  ]);
  for (let left = 2; left <= 4; left += 1) {
    for (let right = left + 1; right <= 4; right += 1) {
      if (
        first[left].dev === first[right].dev
        && first[left].ino === first[right].ino
      ) {
        throw new Error(
          "outputRoot, cacheRoot, and ledgerRoot cannot share a directory identity.",
        );
      }
    }
  }
  for (let binary = 0; binary <= 1; binary += 1) {
    for (let root = 2; root <= 4; root += 1) {
      if (pathWithin(first[root].realPath, first[binary].realPath)) {
        throw new Error(
          "renderer binaries must remain outside every writable renderer root.",
        );
      }
    }
  }
  const second = await inspectAll();
  if (
    first.some((identity, index) =>
      !sameRuntimePathIdentity(identity, second[index]))
  ) {
    throw new Error(
      "local render runtime path identity changed during preflight.",
    );
  }
}

function normalizePrivateKey(value: RenderAttestationPrivateKey): KeyObject {
  if (
    !(value instanceof KeyObject)
    && typeof value !== "string"
    && !Buffer.isBuffer(value)
  ) {
    throw new Error("signingPrivateKey must be an Ed25519 private key.");
  }
  try {
    const key = value instanceof KeyObject
      ? value
      : createPrivateKey(
        Buffer.isBuffer(value) ? Buffer.from(value) : value,
      );
    if (key.type !== "private" || key.asymmetricKeyType !== "ed25519") {
      throw new Error("not Ed25519");
    }
    return key;
  } catch {
    throw new Error("signingPrivateKey must be an Ed25519 private key.");
  }
}

function normalizePublicKey(value: unknown, label: string): KeyObject {
  if (
    !(value instanceof KeyObject)
    && typeof value !== "string"
    && !Buffer.isBuffer(value)
  ) {
    throw new Error(`${label} must be an Ed25519 public key.`);
  }
  try {
    const serialized = Buffer.isBuffer(value)
      ? Buffer.from(value)
      : value;
    if (
      !(serialized instanceof KeyObject)
      && Buffer.from(serialized).toString("utf8").includes("PRIVATE KEY")
    ) {
      throw new Error("private material is not a public key");
    }
    const key = serialized instanceof KeyObject
      ? serialized
      : createPublicKey(serialized);
    if (key.type !== "public" || key.asymmetricKeyType !== "ed25519") {
      throw new Error("not Ed25519");
    }
    return key;
  } catch {
    throw new Error(`${label} must be an Ed25519 public key.`);
  }
}

function publicKeyDigest(value: KeyObject): string {
  return createHash("sha256")
    .update(value.export({ type: "spki", format: "der" }))
    .digest("hex");
}

function sameExecutorIdentity(
  left: RenderExecutorIdentity,
  right: RenderExecutorIdentity,
): boolean {
  return left.executorId === right.executorId
    && left.executorVersion === right.executorVersion
    && left.buildSha256 === right.buildSha256
    && left.configurationSha256 === right.configurationSha256;
}

function trustedSigningKey(
  values: readonly TrustedRenderExecutorKey[],
  descriptor: EditorialLocalRenderRuntimeDescriptor,
  privateKey: KeyObject,
): TrustedRenderExecutorKey {
  if (
    !Array.isArray(values)
    || Object.getPrototypeOf(values) !== Array.prototype
  ) {
    throw new Error("trustedPublicKeys must be a non-empty dense array.");
  }
  const lengthDescriptor = Object.getOwnPropertyDescriptor(values, "length");
  if (
    !lengthDescriptor
    || !Object.prototype.hasOwnProperty.call(lengthDescriptor, "value")
    || !Number.isSafeInteger(lengthDescriptor.value)
    || Number(lengthDescriptor.value) <= 0
  ) {
    throw new Error("trustedPublicKeys must be a non-empty dense array.");
  }
  const length = Number(lengthDescriptor.value);
  const expectedKeys = new Set<PropertyKey>([
    "length",
    ...Array.from({ length }, (_, index) => String(index)),
  ]);
  if (
    Reflect.ownKeys(values).length !== expectedKeys.size
    || Reflect.ownKeys(values).some((key) => !expectedKeys.has(key))
  ) {
    throw new Error("trustedPublicKeys must be a non-empty dense array.");
  }
  const expectedPublicKeyDigest = publicKeyDigest(
    createPublicKey(privateKey),
  );
  let match: TrustedRenderExecutorKey | undefined;
  const seenKeyIds = new Set<string>();
  for (let index = 0; index < length; index += 1) {
    const entryDescriptor = Object.getOwnPropertyDescriptor(
      values,
      String(index),
    );
    if (
      !entryDescriptor
      || !entryDescriptor.enumerable
      || !Object.prototype.hasOwnProperty.call(entryDescriptor, "value")
    ) {
      throw new Error("trustedPublicKeys must be a non-empty dense array.");
    }
    const raw = entryDescriptor.value;
    assertPlainDataRecord(
      raw,
      `trustedPublicKeys[${index}]`,
      ["keyId", "executor", "publicKey"],
    );
    const keyId = strictIdentifier(
      dataValue(raw, "keyId", `trustedPublicKeys[${index}]`),
      `trustedPublicKeys[${index}].keyId`,
    );
    if (seenKeyIds.has(keyId)) {
      throw new Error("trustedPublicKeys cannot contain duplicate keyId.");
    }
    seenKeyIds.add(keyId);
    const executor = normalizeExecutorIdentity(
      dataValue(raw, "executor", `trustedPublicKeys[${index}]`),
      `trustedPublicKeys[${index}].executor`,
    );
    const publicKey = normalizePublicKey(
      dataValue(raw, "publicKey", `trustedPublicKeys[${index}]`),
      `trustedPublicKeys[${index}].publicKey`,
    );
    if (keyId !== descriptor.signingKeyId) continue;
    if (match) {
      throw new Error("trustedPublicKeys contains an ambiguous signing key.");
    }
    if (!sameExecutorIdentity(executor, descriptor.executorIdentity)) {
      throw new Error(
        "render signing key trust entry does not bind the runtime executor identity.",
      );
    }
    if (publicKeyDigest(publicKey) !== expectedPublicKeyDigest) {
      throw new Error(
        "render signing private key does not match the out-of-band trusted public key.",
      );
    }
    match = {
      keyId,
      executor,
      publicKey,
    };
  }
  if (!match) {
    throw new Error(
      "render signing keyId is not present in the out-of-band trust store.",
    );
  }
  return match;
}

class EnvironmentBoundFileTrustedRenderRequestLedger
extends FileTrustedRenderRequestLedger {
  readonly #descriptor: EditorialLocalRenderRuntimeDescriptor;

  constructor(descriptor: EditorialLocalRenderRuntimeDescriptor) {
    super({ rootDirectory: descriptor.ledgerRoot });
    this.#descriptor = descriptor;
  }

  override async reserve(
    input: Parameters<FileTrustedRenderRequestLedger["reserve"]>[0],
  ) {
    await assertEditorialLocalRenderRuntimeEnvironment(this.#descriptor);
    return super.reserve(input);
  }
}

/**
 * Creates the same-process local renderer only after the signing key is
 * matched to the exact out-of-band keyId, public key, and executor identity.
 * No filesystem path is created and no ledger reservation occurs here.
 */
export function createEditorialLocalRenderRuntime(
  options: EditorialLocalRenderRuntimeOptions,
): EditorialLocalRenderRuntime {
  assertPlainDataRecord(
    options,
    "local render runtime options",
    ["descriptor", "signingPrivateKey", "trustedPublicKeys"],
    ["registerChild", "onProgress", "now"],
  );
  const descriptor = loadEditorialLocalRenderRuntimeDescriptor(
    dataValue(options, "descriptor", "local render runtime options"),
  );
  const privateKey = normalizePrivateKey(
    dataValue(
      options,
      "signingPrivateKey",
      "local render runtime options",
    ) as RenderAttestationPrivateKey,
  );
  trustedSigningKey(
    dataValue(
      options,
      "trustedPublicKeys",
      "local render runtime options",
    ) as readonly TrustedRenderExecutorKey[],
    descriptor,
    privateKey,
  );
  const registerChild = Object.prototype.hasOwnProperty.call(
    options,
    "registerChild",
  )
    ? dataValue(options, "registerChild", "local render runtime options")
    : undefined;
  const onProgress = Object.prototype.hasOwnProperty.call(
    options,
    "onProgress",
  )
    ? dataValue(options, "onProgress", "local render runtime options")
    : undefined;
  const now = Object.prototype.hasOwnProperty.call(options, "now")
    ? dataValue(options, "now", "local render runtime options")
    : undefined;
  if (registerChild !== undefined && typeof registerChild !== "function") {
    throw new TypeError("registerChild must be a function.");
  }
  if (onProgress !== undefined && typeof onProgress !== "function") {
    throw new TypeError("onProgress must be a function.");
  }
  if (now !== undefined && typeof now !== "function") {
    throw new TypeError("now must be a function.");
  }
  const ledger = new EnvironmentBoundFileTrustedRenderRequestLedger(
    descriptor,
  );
  const configuration: EditorialLocalRenderAdapterConfiguration = {
    ffmpegPath: descriptor.ffmpegPath,
    ffprobePath: descriptor.ffprobePath,
    outputRoot: descriptor.outputRoot,
    cacheRoot: descriptor.cacheRoot,
    signingKeyId: descriptor.signingKeyId,
    ledgerIdentity: editorialLocalRenderFileLedgerIdentity(
      descriptor.ledgerRoot,
    ),
  };
  const adapter = createEditorialLocalRenderAdapter({
    ...configuration,
    executorIdentity: descriptor.executorIdentity,
    signingPrivateKey: privateKey,
    ledger,
    ...(registerChild === undefined
      ? {}
      : {
        registerChild: registerChild as
          EditorialLocalRenderRuntimeOptions["registerChild"],
      }),
    ...(onProgress === undefined
      ? {}
      : {
        onProgress: onProgress as
          EditorialLocalRenderRuntimeOptions["onProgress"],
      }),
    ...(now === undefined ? {} : { now: now as () => number }),
  });
  return Object.freeze({
    descriptor,
    adapter,
  });
}
