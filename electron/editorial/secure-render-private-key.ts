import {
  createPrivateKey,
  type KeyObject,
} from "node:crypto";
import {
  constants as fsConstants,
  promises as fs,
  type BigIntStats,
} from "node:fs";
import type { FileHandle } from "node:fs/promises";
import path from "node:path";

export const SECURE_RENDER_PRIVATE_KEY_MAX_BYTES = 64 * 1024;

export type SecureRenderPrivateKeyTestHooks = Readonly<{
  /**
   * Test-only race seam. Hooks are captured, without invoking accessors,
   * before the first filesystem await.
   */
  afterInitialInspection?: () => void | Promise<void>;
  afterOpen?: () => void | Promise<void>;
  afterRead?: () => void | Promise<void>;
}>;

export type SecureRenderPrivateKeyReadOptions = Readonly<{
  forbiddenRoots?: readonly string[];
  testHooks?: SecureRenderPrivateKeyTestHooks;
}>;

type CapturedOptions = Readonly<{
  forbiddenRoots: readonly string[];
  hooks: Readonly<{
    afterInitialInspection?: () => void | Promise<void>;
    afterOpen?: () => void | Promise<void>;
    afterRead?: () => void | Promise<void>;
  }>;
}>;

type StableIdentity = Readonly<{
  dev: bigint;
  ino: bigint;
  nlink: bigint;
  size: bigint;
  mode: bigint;
  mtimeNs: bigint;
  ctimeNs: bigint;
}>;

type SecurePrivateKeyReadPolicy = Readonly<{
  requiredExactUnixMode?: bigint;
  requireSingleHardLink?: boolean;
}>;

type PinnedPath = Readonly<{
  path: string;
  realPath: string;
  kind: "file" | "directory";
  identity: StableIdentity;
}>;

const PEM_BEGIN = Buffer.from(
  "-----BEGIN PRIVATE KEY-----",
  "ascii",
);
const PEM_END = Buffer.from(
  "-----END PRIVATE KEY-----",
  "ascii",
);
const MAX_PATH_CHARACTERS = 32_768;

function strictDataRecord(
  value: unknown,
  allowedKeys: readonly string[],
  label: string,
): Record<string, unknown> {
  if (
    !value
    || typeof value !== "object"
    || Array.isArray(value)
    || Object.getPrototypeOf(value) !== Object.prototype
  ) {
    throw new TypeError(`${label} must be an ordinary plain object.`);
  }
  const record = value as Record<string, unknown>;
  const allowed = new Set(allowedKeys);
  for (const key of Reflect.ownKeys(record)) {
    if (typeof key !== "string") {
      throw new TypeError(`${label} cannot contain symbol fields.`);
    }
    const descriptor = Object.getOwnPropertyDescriptor(record, key);
    if (
      !descriptor
      || !descriptor.enumerable
      || !Object.prototype.hasOwnProperty.call(descriptor, "value")
    ) {
      throw new TypeError(
        `${label}.${key} must be an enumerable data field.`,
      );
    }
    if (!allowed.has(key)) {
      throw new TypeError(`${label} contains an unknown field.`);
    }
  }
  return record;
}

function dataValue(
  record: Record<string, unknown>,
  key: string,
): unknown {
  const descriptor = Object.getOwnPropertyDescriptor(record, key);
  return descriptor
    && Object.prototype.hasOwnProperty.call(descriptor, "value")
    ? descriptor.value
    : undefined;
}

function normalizeAbsolutePath(
  value: unknown,
  label: string,
): string {
  if (
    typeof value !== "string"
    || !value
    || value !== value.trim()
    || value.length > MAX_PATH_CHARACTERS
    || /[\u0000-\u001f\u007f]/.test(value)
    || !path.isAbsolute(value)
  ) {
    throw new TypeError(
      `${label} must be a safe, trimmed absolute path.`,
    );
  }
  const normalized = path.normalize(value);
  if (normalized !== value || path.resolve(value) !== value) {
    throw new TypeError(`${label} must already be normalized.`);
  }
  if (normalized === path.parse(normalized).root) {
    throw new TypeError(`${label} cannot be a filesystem root.`);
  }
  return normalized;
}

function strictDensePathArray(
  value: unknown,
  label: string,
): readonly string[] {
  if (
    !Array.isArray(value)
    || Object.getPrototypeOf(value) !== Array.prototype
  ) {
    throw new TypeError(`${label} must be a dense ordinary array.`);
  }
  const lengthDescriptor = Object.getOwnPropertyDescriptor(value, "length");
  if (
    !lengthDescriptor
    || !Object.prototype.hasOwnProperty.call(lengthDescriptor, "value")
    || !Number.isSafeInteger(lengthDescriptor.value)
    || Number(lengthDescriptor.value) < 0
    || Number(lengthDescriptor.value) > 64
  ) {
    throw new TypeError(`${label} must be a dense ordinary array.`);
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
    throw new TypeError(`${label} must be a dense ordinary array.`);
  }
  const paths: string[] = [];
  const seen = new Set<string>();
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
    const normalized = normalizeAbsolutePath(
      descriptor.value,
      `${label}[${index}]`,
    );
    const key = pathKey(normalized);
    if (seen.has(key)) {
      throw new TypeError(`${label} cannot contain duplicate roots.`);
    }
    seen.add(key);
    paths.push(normalized);
  }
  return Object.freeze(paths);
}

function strictHooks(value: unknown): CapturedOptions["hooks"] {
  const record = strictDataRecord(
    value,
    ["afterInitialInspection", "afterOpen", "afterRead"],
    "options.testHooks",
  );
  const hooks: {
    afterInitialInspection?: () => void | Promise<void>;
    afterOpen?: () => void | Promise<void>;
    afterRead?: () => void | Promise<void>;
  } = {};
  for (
    const key of [
      "afterInitialInspection",
      "afterOpen",
      "afterRead",
    ] as const
  ) {
    const descriptor = Object.getOwnPropertyDescriptor(record, key);
    if (!descriptor) continue;
    if (
      !Object.prototype.hasOwnProperty.call(descriptor, "value")
      || typeof descriptor.value !== "function"
    ) {
      throw new TypeError(`options.testHooks.${key} must be a function.`);
    }
    hooks[key] = descriptor.value as () => void | Promise<void>;
  }
  return Object.freeze(hooks);
}

function captureOptions(value: unknown): CapturedOptions {
  if (value === undefined) {
    return Object.freeze({
      forbiddenRoots: Object.freeze([] as string[]),
      hooks: Object.freeze({}),
    });
  }
  const record = strictDataRecord(
    value,
    ["forbiddenRoots", "testHooks"],
    "options",
  );
  const forbiddenValue = dataValue(record, "forbiddenRoots");
  const hooksValue = dataValue(record, "testHooks");
  return Object.freeze({
    forbiddenRoots: forbiddenValue === undefined
      ? Object.freeze([] as string[])
      : strictDensePathArray(
        forbiddenValue,
        "options.forbiddenRoots",
      ),
    hooks: hooksValue === undefined
      ? Object.freeze({})
      : strictHooks(hooksValue),
  });
}

function pathKey(value: string): string {
  const resolved = path.resolve(value);
  return process.platform === "win32"
    ? resolved.toLocaleLowerCase("en-US")
    : resolved;
}

function samePath(left: string, right: string): boolean {
  return pathKey(left) === pathKey(right);
}

function pathIsWithin(root: string, candidate: string): boolean {
  const rootKey = pathKey(root);
  const candidateKey = pathKey(candidate);
  if (rootKey === candidateKey) return true;
  const relative = path.relative(rootKey, candidateKey);
  return relative !== ""
    && relative !== ".."
    && !relative.startsWith(`..${path.sep}`)
    && !path.isAbsolute(relative);
}

function stableIdentity(metadata: BigIntStats): StableIdentity {
  return Object.freeze({
    dev: metadata.dev,
    ino: metadata.ino,
    nlink: metadata.nlink,
    size: metadata.size,
    mode: metadata.mode,
    mtimeNs: metadata.mtimeNs,
    ctimeNs: metadata.ctimeNs,
  });
}

function sameIdentity(
  left: StableIdentity,
  right: StableIdentity,
  compareHardLinkCount = false,
): boolean {
  return left.dev === right.dev
    && left.ino === right.ino
    && (!compareHardLinkCount || left.nlink === right.nlink)
    && left.size === right.size
    && left.mode === right.mode
    && left.mtimeNs === right.mtimeNs
    && left.ctimeNs === right.ctimeNs;
}

function samePathNodeIdentity(
  kind: "file" | "directory",
  left: StableIdentity,
  right: StableIdentity,
  compareFileHardLinkCount = false,
): boolean {
  return kind === "directory"
    ? left.dev === right.dev
      && left.ino === right.ino
      && left.mode === right.mode
    : sameIdentity(left, right, compareFileHardLinkCount);
}

function samePinnedPath(
  left: PinnedPath,
  right: PinnedPath,
  compareFileHardLinkCount = false,
): boolean {
  return samePath(left.path, right.path)
    && samePath(left.realPath, right.realPath)
    && left.kind === right.kind
    && (
      samePathNodeIdentity(
        left.kind,
        left.identity,
        right.identity,
        compareFileHardLinkCount,
      )
    );
}

async function inspectOrdinaryPath(
  targetPath: string,
  kind: "file" | "directory",
  label: string,
  compareFileHardLinkCount = false,
): Promise<PinnedPath> {
  let firstLink: BigIntStats;
  let firstRealPath: string;
  let realMetadata: BigIntStats;
  let secondLink: BigIntStats;
  let secondRealPath: string;
  try {
    firstLink = await fs.lstat(targetPath, { bigint: true });
    const correctKind = kind === "file"
      ? firstLink.isFile()
      : firstLink.isDirectory();
    if (!correctKind || firstLink.isSymbolicLink()) {
      throw new Error("not ordinary");
    }
    firstRealPath = await fs.realpath(targetPath);
    realMetadata = await fs.stat(firstRealPath, { bigint: true });
    secondLink = await fs.lstat(targetPath, { bigint: true });
    secondRealPath = await fs.realpath(targetPath);
  } catch {
    throw new Error(`${label} must be an existing ordinary ${kind}.`);
  }
  const realCorrectKind = kind === "file"
    ? realMetadata.isFile()
    : realMetadata.isDirectory();
  const firstIdentity = stableIdentity(firstLink);
  const realIdentity = stableIdentity(realMetadata);
  const secondIdentity = stableIdentity(secondLink);
  if (
    !realCorrectKind
    || secondLink.isSymbolicLink()
    || !samePath(firstRealPath, secondRealPath)
    || !samePathNodeIdentity(
      kind,
      firstIdentity,
      realIdentity,
      compareFileHardLinkCount,
    )
    || !samePathNodeIdentity(
      kind,
      firstIdentity,
      secondIdentity,
      compareFileHardLinkCount,
    )
  ) {
    throw new Error(`${label} identity changed while it was inspected.`);
  }
  return Object.freeze({
    path: targetPath,
    realPath: firstRealPath,
    kind,
    identity: firstIdentity,
  });
}

function parentDirectories(filePath: string): readonly string[] {
  const directory = path.dirname(filePath);
  const root = path.parse(directory).root;
  const relative = path.relative(root, directory);
  const parts = relative
    ? relative.split(path.sep).filter(Boolean)
    : [];
  const parents = [root];
  let current = root;
  for (const part of parts) {
    current = path.join(current, part);
    parents.push(current);
  }
  return parents;
}

async function pinParentChain(
  filePath: string,
): Promise<readonly PinnedPath[]> {
  const pinned: PinnedPath[] = [];
  for (const parentPath of parentDirectories(filePath)) {
    pinned.push(await inspectOrdinaryPath(
      parentPath,
      "directory",
      "private key parent",
    ));
  }
  return Object.freeze(pinned);
}

async function assertParentChainStillPinned(
  parents: readonly PinnedPath[],
): Promise<void> {
  for (const expected of parents) {
    const current = await inspectOrdinaryPath(
      expected.path,
      "directory",
      "private key parent",
    );
    if (!samePinnedPath(expected, current)) {
      throw new Error(
        "private key parent identity changed during secure read.",
      );
    }
  }
}

async function pinForbiddenRoots(
  roots: readonly string[],
): Promise<readonly PinnedPath[]> {
  const pinned: PinnedPath[] = [];
  for (const root of roots) {
    pinned.push(await inspectOrdinaryPath(
      root,
      "directory",
      "forbidden root",
    ));
  }
  return Object.freeze(pinned);
}

async function assertForbiddenRootsStillPinned(
  roots: readonly PinnedPath[],
): Promise<void> {
  for (const expected of roots) {
    const current = await inspectOrdinaryPath(
      expected.path,
      "directory",
      "forbidden root",
    );
    if (!samePinnedPath(expected, current)) {
      throw new Error(
        "forbidden root identity changed during secure read.",
      );
    }
  }
}

function assertOutsideForbiddenRoots(
  filePath: string,
  fileRealPath: string,
  roots: readonly PinnedPath[],
): void {
  for (const root of roots) {
    const rootPaths = [root.path, root.realPath];
    const keyPaths = [filePath, fileRealPath];
    if (rootPaths.some((rootPath) => (
      keyPaths.some((keyPath) => pathIsWithin(rootPath, keyPath))
    ))) {
      throw new Error(
        "private key must be outside every controlled writable root.",
      );
    }
  }
}

function assertAcceptableFileIdentity(
  identity: StableIdentity,
  requiredExactUnixMode?: bigint,
  requireSingleHardLink = false,
): void {
  if (
    identity.size <= 0n
    || identity.size > BigInt(SECURE_RENDER_PRIVATE_KEY_MAX_BYTES)
  ) {
    throw new Error(
      "private key file must be non-empty and at most 64 KiB.",
    );
  }
  if (
    process.platform !== "win32"
    && requiredExactUnixMode !== undefined
    && (identity.mode & 0o7777n) !== requiredExactUnixMode
  ) {
    throw new Error(
      `private key file permissions must be exactly 0${
        requiredExactUnixMode.toString(8)
      }.`,
    );
  }
  if (requireSingleHardLink && identity.nlink !== 1n) {
    throw new Error(
      "reviewer private key file must have exactly one hard link.",
    );
  }
  if (
    process.platform !== "win32"
    && requiredExactUnixMode === undefined
    && (identity.mode & 0o077n) !== 0n
  ) {
    throw new Error(
      "private key file permissions must deny group and other access.",
    );
  }
}

async function openPinnedFile(
  filePath: string,
  expected: PinnedPath,
  compareHardLinkCount = false,
): Promise<FileHandle> {
  const noFollow = typeof fsConstants.O_NOFOLLOW === "number"
    ? fsConstants.O_NOFOLLOW
    : 0;
  let handle: FileHandle;
  try {
    handle = await fs.open(
      filePath,
      fsConstants.O_RDONLY | noFollow,
    );
  } catch {
    throw new Error(
      "private key path changed or could not be opened securely.",
    );
  }
  try {
    const opened = await handle.stat({ bigint: true });
    if (
      !opened.isFile()
      || !sameIdentity(
        expected.identity,
        stableIdentity(opened),
        compareHardLinkCount,
      )
    ) {
      throw new Error(
        "private key identity changed while it was opened.",
      );
    }
    const current = await inspectOrdinaryPath(
      filePath,
      "file",
      "private key file",
      compareHardLinkCount,
    );
    if (!samePinnedPath(expected, current, compareHardLinkCount)) {
      throw new Error(
        "private key path changed while it was opened.",
      );
    }
    return handle;
  } catch (error) {
    await handle.close().catch(() => undefined);
    throw error;
  }
}

async function readEntirePinnedHandle(
  handle: FileHandle,
  expected: PinnedPath,
): Promise<Buffer> {
  const size = Number(expected.identity.size);
  if (!Number.isSafeInteger(size) || size <= 0) {
    throw new Error("private key file size is not safely readable.");
  }
  const bytes = Buffer.alloc(size);
  let offset = 0;
  try {
    while (offset < size) {
      const result = await handle.read(
        bytes,
        offset,
        size - offset,
        offset,
      );
      if (result.bytesRead <= 0) {
        throw new Error(
          "private key file changed during positional read.",
        );
      }
      offset += result.bytesRead;
    }
    return bytes;
  } catch (error) {
    bytes.fill(0);
    throw error;
  }
}

function byteIsBase64(value: number): boolean {
  return (value >= 0x41 && value <= 0x5a)
    || (value >= 0x61 && value <= 0x7a)
    || (value >= 0x30 && value <= 0x39)
    || value === 0x2b
    || value === 0x2f;
}

function consumeLineBreak(
  bytes: Buffer,
  offset: number,
): number {
  if (bytes[offset] === 0x0a) return offset + 1;
  if (bytes[offset] === 0x0d && bytes[offset + 1] === 0x0a) {
    return offset + 2;
  }
  return -1;
}

function isStrictPkcs8Pem(bytes: Buffer): boolean {
  if (
    bytes.length <= PEM_BEGIN.length + PEM_END.length
    || !bytes.subarray(0, PEM_BEGIN.length).equals(PEM_BEGIN)
  ) {
    return false;
  }
  const payloadStart = consumeLineBreak(bytes, PEM_BEGIN.length);
  if (payloadStart < 0) return false;
  const endMarkerOffset = bytes.indexOf(PEM_END, payloadStart);
  if (endMarkerOffset < 0) return false;

  let payloadEnd = endMarkerOffset;
  if (payloadEnd > payloadStart && bytes[payloadEnd - 1] === 0x0a) {
    payloadEnd -= 1;
    if (payloadEnd > payloadStart && bytes[payloadEnd - 1] === 0x0d) {
      payloadEnd -= 1;
    }
  } else {
    return false;
  }
  if (payloadEnd <= payloadStart) return false;

  const afterMarker = endMarkerOffset + PEM_END.length;
  if (afterMarker < bytes.length) {
    const afterLineBreak = consumeLineBreak(bytes, afterMarker);
    if (afterLineBreak !== bytes.length) return false;
  }

  let base64Characters = 0;
  let paddingCharacters = 0;
  let lineCharacters = 0;
  let sawPadding = false;
  for (let index = payloadStart; index < payloadEnd; index += 1) {
    const value = bytes[index];
    if (value === 0x0a || value === 0x0d) {
      const next = consumeLineBreak(bytes, index);
      if (next < 0 || lineCharacters <= 0 || lineCharacters > 64) {
        return false;
      }
      index = next - 1;
      lineCharacters = 0;
      continue;
    }
    if (value === 0x3d) {
      sawPadding = true;
      paddingCharacters += 1;
      if (paddingCharacters > 2) return false;
    } else if (byteIsBase64(value)) {
      if (sawPadding) return false;
    } else {
      return false;
    }
    lineCharacters += 1;
    base64Characters += 1;
  }
  return lineCharacters > 0
    && lineCharacters <= 64
    && base64Characters > 0
    && base64Characters % 4 === 0;
}

function isExactDerSequence(bytes: Buffer): boolean {
  if (bytes.length < 2 || bytes[0] !== 0x30) return false;
  const firstLength = bytes[1];
  if (firstLength < 0x80) {
    return 2 + firstLength === bytes.length;
  }
  const lengthBytes = firstLength & 0x7f;
  if (
    lengthBytes < 1
    || lengthBytes > 4
    || 2 + lengthBytes > bytes.length
    || bytes[2] === 0
  ) {
    return false;
  }
  let contentLength = 0;
  for (let index = 0; index < lengthBytes; index += 1) {
    contentLength = (contentLength * 256) + bytes[2 + index];
  }
  return contentLength >= 0x80
    && 2 + lengthBytes + contentLength === bytes.length;
}

function parseEd25519Pkcs8PrivateKey(bytes: Buffer): KeyObject {
  try {
    let key: KeyObject;
    if (isStrictPkcs8Pem(bytes)) {
      key = createPrivateKey(bytes);
    } else if (isExactDerSequence(bytes)) {
      key = createPrivateKey({
        key: bytes,
        format: "der",
        type: "pkcs8",
      });
    } else {
      throw new Error("unsupported encoding");
    }
    if (key.type !== "private" || key.asymmetricKeyType !== "ed25519") {
      throw new Error("unsupported key type");
    }
    return key;
  } catch {
    throw new Error(
      "private key file is not a valid Ed25519 PKCS#8 private key.",
    );
  }
}

/**
 * Reads an Ed25519 signing key through a pinned, positional file
 * handle. The path and every parent/root identity are checked before and
 * after the read. Key bytes are never included in errors and are zeroed once
 * imported into a KeyObject.
 */
async function readSecureEd25519PrivateKey(
  filePath: string,
  options?: SecureRenderPrivateKeyReadOptions,
  policy: SecurePrivateKeyReadPolicy = {},
): Promise<KeyObject> {
  // Capture all caller-controlled descriptors before the first await. This is
  // also what makes the test-only race hooks deterministic and non-accessor.
  const normalizedPath = normalizeAbsolutePath(
    filePath,
    "private key path",
  );
  const captured = captureOptions(options);

  const parents = await pinParentChain(normalizedPath);
  const forbiddenRoots = await pinForbiddenRoots(
    captured.forbiddenRoots,
  );
  const initialFile = await inspectOrdinaryPath(
    normalizedPath,
    "file",
    "private key file",
    policy.requireSingleHardLink === true,
  );
  assertAcceptableFileIdentity(
    initialFile.identity,
    policy.requiredExactUnixMode,
    policy.requireSingleHardLink,
  );
  assertOutsideForbiddenRoots(
    normalizedPath,
    initialFile.realPath,
    forbiddenRoots,
  );
  await assertParentChainStillPinned(parents);
  await assertForbiddenRootsStillPinned(forbiddenRoots);

  await captured.hooks.afterInitialInspection?.();

  let handle: FileHandle | undefined;
  let bytes: Buffer | undefined;
  try {
    handle = await openPinnedFile(
      normalizedPath,
      initialFile,
      policy.requireSingleHardLink === true,
    );
    await assertParentChainStillPinned(parents);
    await assertForbiddenRootsStillPinned(forbiddenRoots);
    const openedFile = await inspectOrdinaryPath(
      normalizedPath,
      "file",
      "private key file",
      policy.requireSingleHardLink === true,
    );
    if (!samePinnedPath(
      initialFile,
      openedFile,
      policy.requireSingleHardLink === true,
    )) {
      throw new Error(
        "private key path changed before secure positional read.",
      );
    }
    assertAcceptableFileIdentity(
      openedFile.identity,
      policy.requiredExactUnixMode,
      policy.requireSingleHardLink,
    );
    assertOutsideForbiddenRoots(
      normalizedPath,
      openedFile.realPath,
      forbiddenRoots,
    );

    await captured.hooks.afterOpen?.();

    bytes = await readEntirePinnedHandle(handle, initialFile);

    await captured.hooks.afterRead?.();

    const openedAfter = await handle.stat({ bigint: true });
    const openedAfterIdentity = stableIdentity(openedAfter);
    if (
      !openedAfter.isFile()
      || !sameIdentity(
        initialFile.identity,
        openedAfterIdentity,
        policy.requireSingleHardLink === true,
      )
    ) {
      throw new Error(
        "private key file identity changed during positional read.",
      );
    }
    const finalFile = await inspectOrdinaryPath(
      normalizedPath,
      "file",
      "private key file",
      policy.requireSingleHardLink === true,
    );
    if (!samePinnedPath(
      initialFile,
      finalFile,
      policy.requireSingleHardLink === true,
    )) {
      throw new Error(
        "private key path changed during positional read.",
      );
    }
    assertAcceptableFileIdentity(
      finalFile.identity,
      policy.requiredExactUnixMode,
      policy.requireSingleHardLink,
    );
    await assertParentChainStillPinned(parents);
    await assertForbiddenRootsStillPinned(forbiddenRoots);
    assertOutsideForbiddenRoots(
      normalizedPath,
      finalFile.realPath,
      forbiddenRoots,
    );
    return parseEd25519Pkcs8PrivateKey(bytes);
  } finally {
    bytes?.fill(0);
    if (handle) await handle.close();
  }
}

/**
 * Reads the renderer signing key with the existing least-permission policy.
 * This wrapper intentionally preserves the historical render-key constraints.
 */
export function readSecureRenderPrivateKey(
  filePath: string,
  options?: SecureRenderPrivateKeyReadOptions,
): Promise<KeyObject> {
  return readSecureEd25519PrivateKey(filePath, options);
}

/**
 * Reads a local human-review signing key. Review keys require exactly one
 * hard link on every platform and exact 0600 mode on Unix; Windows retains
 * the same ordinary-file, pinned-path and Ed25519 PKCS#8 validation where
 * POSIX mode bits are not authoritative.
 */
export function readSecureReviewerPrivateKey(
  filePath: string,
  options?: SecureRenderPrivateKeyReadOptions,
): Promise<KeyObject> {
  return readSecureEd25519PrivateKey(filePath, options, {
    requiredExactUnixMode: 0o600n,
    requireSingleHardLink: true,
  });
}
