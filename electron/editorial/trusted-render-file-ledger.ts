import {
  createHash,
  randomUUID,
} from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import type {
  TrustedRenderCommit,
  TrustedRenderRequestLedger,
  TrustedRenderReservation,
} from "./trusted-render-executor";

const SAFE_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:@/-]{0,255}$/;
const SHA256_PATTERN = /^[a-f0-9]{64}$/;
const RESERVATION_SCHEMA =
  "clipiq.trusted-render-file-ledger/reservation-v1";
const COMMIT_SCHEMA = "clipiq.trusted-render-file-ledger/commit-v1";
const RESERVATION_FILE_NAME = "reservation.json";
const COMMIT_INTENT_FILE_NAME = "commit-intent.json";
const COMMITTED_FILE_NAME = "committed.json";
const MAX_DOCUMENT_BYTES = 64 * 1024;
const REQUEST_LOCK_SUFFIX = ".operation-lock";
const REQUEST_LOCK_RETRY_MS = 5;
const REQUEST_LOCK_TIMEOUT_MS = 10_000;

type RootIdentity = {
  realPath: string;
  dev: bigint;
  ino: bigint;
};

type DirectoryIdentity = RootIdentity & {
  path: string;
};

class DirectoryObservationRaceError extends Error {
  constructor(label: string) {
    super(`${label} changed generation while it was being inspected.`);
    this.name = "DirectoryObservationRaceError";
  }
}

type ReservationDocument = {
  schemaVersion: typeof RESERVATION_SCHEMA;
  state: "reserved";
  requestId: string;
  requestDigestSha256: string;
  reservationId: string;
};

type CommitDocument = {
  schemaVersion: typeof COMMIT_SCHEMA;
  state: "committed";
  requestId: string;
  requestDigestSha256: string;
  reservationId: string;
  receiptDigestSha256: string;
  output: {
    mediaSha256: string;
    bytes: number;
    ffprobeDigestSha256: string;
  };
};

export type FileTrustedRenderRequestLedgerOptions = {
  rootDirectory: string;
};

function abortError(): Error {
  const error = new Error("Trusted render file ledger operation was aborted.");
  error.name = "AbortError";
  return error;
}

function ensureNotAborted(signal?: AbortSignal): void {
  if (signal?.aborted) throw abortError();
}

function isErrno(
  error: unknown,
  codes: readonly string[],
): error is NodeJS.ErrnoException {
  return Boolean(
    error
      && typeof error === "object"
      && "code" in error
      && codes.includes(String(error.code)),
  );
}

function plainRecord(
  value: unknown,
  label: string,
): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error(`${label} must be a plain object.`);
  }
  const prototype = Object.getPrototypeOf(value);
  if (
    prototype !== Object.prototype
    && prototype !== null
  ) {
    throw new Error(`${label} must be a plain object.`);
  }
  if (Object.getOwnPropertySymbols(value).length > 0) {
    throw new Error(`${label} cannot contain symbol fields.`);
  }
  return value as Record<string, unknown>;
}

function assertExactKeys(
  value: Record<string, unknown>,
  expected: readonly string[],
  label: string,
): void {
  const actualKeys = Object.keys(value).sort();
  const expectedKeys = [...expected].sort();
  if (JSON.stringify(actualKeys) !== JSON.stringify(expectedKeys)) {
    throw new Error(`${label} contains unexpected or missing fields.`);
  }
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

function strictPositiveSafeInteger(value: unknown, label: string): number {
  if (!Number.isSafeInteger(value) || Number(value) <= 0) {
    throw new Error(`${label} must be a positive safe integer.`);
  }
  return Number(value);
}

function normalizeReservation(
  value: TrustedRenderReservation,
): TrustedRenderReservation {
  const record = plainRecord(value, "reservation");
  assertExactKeys(
    record,
    ["requestId", "requestDigestSha256", "reservationId"],
    "reservation",
  );
  return {
    requestId: strictIdentifier(record.requestId, "reservation.requestId"),
    requestDigestSha256: strictSha256(
      record.requestDigestSha256,
      "reservation.requestDigestSha256",
    ),
    reservationId: strictIdentifier(
      record.reservationId,
      "reservation.reservationId",
    ),
  };
}

function normalizeCommit(value: TrustedRenderCommit): TrustedRenderCommit {
  const record = plainRecord(value, "commit");
  assertExactKeys(
    record,
    ["receiptDigestSha256", "output"],
    "commit",
  );
  const output = plainRecord(record.output, "commit.output");
  assertExactKeys(
    output,
    ["mediaSha256", "bytes", "ffprobeDigestSha256"],
    "commit.output",
  );
  return {
    receiptDigestSha256: strictSha256(
      record.receiptDigestSha256,
      "commit.receiptDigestSha256",
    ),
    output: {
      mediaSha256: strictSha256(
        output.mediaSha256,
        "commit.output.mediaSha256",
      ),
      bytes: strictPositiveSafeInteger(
        output.bytes,
        "commit.output.bytes",
      ),
      ffprobeDigestSha256: strictSha256(
        output.ffprobeDigestSha256,
        "commit.output.ffprobeDigestSha256",
      ),
    },
  };
}

function reservationDocument(
  reservation: TrustedRenderReservation,
): ReservationDocument {
  return {
    schemaVersion: RESERVATION_SCHEMA,
    state: "reserved",
    requestId: reservation.requestId,
    requestDigestSha256: reservation.requestDigestSha256,
    reservationId: reservation.reservationId,
  };
}

function commitDocument(
  reservation: TrustedRenderReservation,
  value: TrustedRenderCommit,
): CommitDocument {
  return {
    schemaVersion: COMMIT_SCHEMA,
    state: "committed",
    requestId: reservation.requestId,
    requestDigestSha256: reservation.requestDigestSha256,
    reservationId: reservation.reservationId,
    receiptDigestSha256: value.receiptDigestSha256,
    output: {
      mediaSha256: value.output.mediaSha256,
      bytes: value.output.bytes,
      ffprobeDigestSha256: value.output.ffprobeDigestSha256,
    },
  };
}

function parseReservationDocument(
  value: unknown,
  label: string,
): ReservationDocument {
  const record = plainRecord(value, label);
  assertExactKeys(
    record,
    [
      "schemaVersion",
      "state",
      "requestId",
      "requestDigestSha256",
      "reservationId",
    ],
    label,
  );
  if (
    record.schemaVersion !== RESERVATION_SCHEMA
    || record.state !== "reserved"
  ) {
    throw new Error(`${label} has an unsupported state or schema.`);
  }
  const reservation = normalizeReservation({
    requestId: record.requestId as string,
    requestDigestSha256: record.requestDigestSha256 as string,
    reservationId: record.reservationId as string,
  });
  return reservationDocument(reservation);
}

function parseCommitDocument(
  value: unknown,
  label: string,
): CommitDocument {
  const record = plainRecord(value, label);
  assertExactKeys(
    record,
    [
      "schemaVersion",
      "state",
      "requestId",
      "requestDigestSha256",
      "reservationId",
      "receiptDigestSha256",
      "output",
    ],
    label,
  );
  if (
    record.schemaVersion !== COMMIT_SCHEMA
    || record.state !== "committed"
  ) {
    throw new Error(`${label} has an unsupported state or schema.`);
  }
  const reservation = normalizeReservation({
    requestId: record.requestId as string,
    requestDigestSha256: record.requestDigestSha256 as string,
    reservationId: record.reservationId as string,
  });
  const normalizedCommit = normalizeCommit({
    receiptDigestSha256: record.receiptDigestSha256 as string,
    output: record.output as TrustedRenderCommit["output"],
  });
  return commitDocument(reservation, normalizedCommit);
}

function sameDocument(left: unknown, right: unknown): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

function samePath(left: string, right: string): boolean {
  const normalizedLeft = path.resolve(left);
  const normalizedRight = path.resolve(right);
  return process.platform === "win32"
    ? normalizedLeft.toLowerCase() === normalizedRight.toLowerCase()
    : normalizedLeft === normalizedRight;
}

function isFilesystemRoot(value: string): boolean {
  const resolved = path.resolve(value);
  return samePath(resolved, path.parse(resolved).root);
}

export function trustedRenderRequestDirectoryName(requestId: string): string {
  const normalizedRequestId = strictIdentifier(requestId, "requestId");
  return createHash("sha256")
    .update(normalizedRequestId, "utf8")
    .digest("hex");
}

async function syncDirectory(directoryPath: string): Promise<void> {
  const handle = await fs.open(directoryPath, "r");
  try {
    await handle.sync();
  } catch (error) {
    if (
      process.platform === "win32"
      && isErrno(error, ["EPERM", "EINVAL", "ENOTSUP"])
    ) {
      return;
    }
    throw error;
  } finally {
    await handle.close();
  }
}

async function waitForRequestLock(
  signal?: AbortSignal,
): Promise<void> {
  ensureNotAborted(signal);
  await new Promise<void>((resolve, reject) => {
    let timer: NodeJS.Timeout;
    const cleanup = () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
    };
    const onAbort = () => {
      cleanup();
      reject(abortError());
    };
    timer = setTimeout(() => {
      cleanup();
      resolve();
    }, REQUEST_LOCK_RETRY_MS);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

async function rejectDirectoryObservationFailure(
  directoryPath: string,
  label: string,
  before: {
    dev: bigint;
    ino: bigint;
  },
  originalError: unknown,
): Promise<never> {
  try {
    const current = await fs.lstat(directoryPath, { bigint: true });
    if (!current.isDirectory() || current.isSymbolicLink()) {
      throw new Error(`${label} must be an ordinary directory.`);
    }
    if (
      current.dev !== before.dev
      || current.ino !== before.ino
      || isErrno(originalError, ["ENOENT", "ENOTDIR"])
    ) {
      throw new DirectoryObservationRaceError(label);
    }
  } catch (error) {
    if (!isErrno(error, ["ENOENT", "ENOTDIR"])) throw error;
    throw new DirectoryObservationRaceError(label);
  }
  throw originalError;
}

function isDirectoryObservationTransitionError(
  error: unknown,
): boolean {
  return (
    isErrno(error, ["ENOENT", "ENOTDIR"])
    || (
      process.platform === "win32"
      && isErrno(error, ["EBADF", "EPERM"])
    )
  );
}

async function inspectOrdinaryDirectory(
  directoryPath: string,
  label: string,
): Promise<DirectoryIdentity> {
  const before = await fs.lstat(directoryPath, { bigint: true });
  if (!before.isDirectory() || before.isSymbolicLink()) {
    throw new Error(`${label} must be an ordinary directory.`);
  }

  let realPath: string;
  try {
    realPath = await fs.realpath(directoryPath);
  } catch (error) {
    if (!isDirectoryObservationTransitionError(error)) throw error;
    return rejectDirectoryObservationFailure(
      directoryPath,
      label,
      before,
      error,
    );
  }

  let resolved;
  try {
    resolved = await fs.stat(realPath, { bigint: true });
  } catch (error) {
    if (!isDirectoryObservationTransitionError(error)) throw error;
    return rejectDirectoryObservationFailure(
      directoryPath,
      label,
      before,
      error,
    );
  }

  let after;
  try {
    after = await fs.lstat(directoryPath, { bigint: true });
  } catch (error) {
    if (!isDirectoryObservationTransitionError(error)) throw error;
    return rejectDirectoryObservationFailure(
      directoryPath,
      label,
      before,
      error,
    );
  }
  if (!after.isDirectory() || after.isSymbolicLink()) {
    throw new Error(`${label} must be an ordinary directory.`);
  }
  if (
    before.dev !== after.dev
    || before.ino !== after.ino
    || resolved.dev !== before.dev
    || resolved.ino !== before.ino
  ) {
    throw new DirectoryObservationRaceError(label);
  }
  if (!resolved.isDirectory()) {
    throw new Error(`${label} must resolve to a directory.`);
  }
  if (!samePath(realPath, directoryPath)) {
    throw new Error(`${label} resolved through a link.`);
  }
  return {
    path: directoryPath,
    realPath,
    dev: resolved.dev,
    ino: resolved.ino,
  };
}

async function assertDirectoryIdentity(
  expected: DirectoryIdentity,
  label: string,
): Promise<void> {
  let observed: DirectoryIdentity;
  try {
    observed = await inspectOrdinaryDirectory(expected.path, label);
  } catch (error) {
    if (
      error instanceof DirectoryObservationRaceError
      || isErrno(error, ["ENOENT"])
    ) {
      throw new Error(`${label} identity changed or disappeared.`);
    }
    throw error;
  }
  if (
    !samePath(observed.realPath, expected.realPath)
    || observed.dev !== expected.dev
    || observed.ino !== expected.ino
  ) {
    throw new Error(`${label} identity changed or disappeared.`);
  }
}

async function acquireRequestLock(
  rootDirectory: string,
  requestId: string,
  signal?: AbortSignal,
): Promise<DirectoryIdentity> {
  const lockPath = path.join(
    rootDirectory,
    `${trustedRenderRequestDirectoryName(requestId)}${REQUEST_LOCK_SUFFIX}`,
  );
  const deadline = Date.now() + REQUEST_LOCK_TIMEOUT_MS;
  let sawExistingLockPath = false;
  while (true) {
    ensureNotAborted(signal);
    let createError: unknown;
    try {
      await fs.mkdir(lockPath, { mode: 0o700 });
    } catch (error) {
      createError = error;
    }

    if (createError === undefined) {
      let identity: DirectoryIdentity;
      try {
        identity = await inspectOrdinaryDirectory(
          lockPath,
          "Trusted render ledger request operation lock",
        );
      } catch (error) {
        if (
          error instanceof DirectoryObservationRaceError
          || isErrno(error, ["ENOENT"])
        ) {
          throw new Error(
            "Trusted render ledger request operation lock changed immediately after creation; refusing to claim another generation.",
          );
        }
        throw error;
      }
      await syncDirectory(rootDirectory);
      ensureNotAborted(signal);
      return identity;
    }

    const isExistingCollision = isErrno(createError, ["EEXIST"]);
    const isWindowsDeletePendingCollision = (
      process.platform === "win32"
      && isErrno(createError, ["EPERM"])
    );
    if (!isExistingCollision && !isWindowsDeletePendingCollision) {
      throw createError;
    }

    const hadExistingLockEvidence = sawExistingLockPath;
    if (isExistingCollision) {
      sawExistingLockPath = true;
    }
    try {
      await inspectOrdinaryDirectory(
        lockPath,
        "Trusted render ledger request operation lock",
      );
      sawExistingLockPath = true;
    } catch (inspectionError) {
      if (
        !(inspectionError instanceof DirectoryObservationRaceError)
        && !isErrno(inspectionError, ["ENOENT"])
      ) {
        throw inspectionError;
      }
      if (
        isWindowsDeletePendingCollision
        && !hadExistingLockEvidence
      ) {
        // EPERM is also a genuine permission failure on Windows. It is only a
        // retryable delete-pending collision after this contender has already
        // observed an operation-lock generation.
        throw createError;
      }
    }
    if (Date.now() >= deadline) {
      throw new Error(
        "Trusted render ledger request operation lock is busy or abandoned; refusing unsafe recovery.",
      );
    }
    await waitForRequestLock(signal);
  }
}

async function releaseRequestLock(
  rootDirectory: string,
  lock: DirectoryIdentity,
): Promise<void> {
  await assertDirectoryIdentity(
    lock,
    "Trusted render ledger request operation lock",
  );
  const entries = await fs.readdir(lock.path);
  if (entries.length !== 0) {
    throw new Error(
      "Trusted render ledger request operation lock contains unexpected state.",
    );
  }
  await assertDirectoryIdentity(
    lock,
    "Trusted render ledger request operation lock",
  );
  try {
    await fs.rmdir(lock.path);
  } catch (error) {
    if (isErrno(error, ["ENOENT"])) {
      throw new Error(
        "Trusted render ledger request operation lock identity changed or disappeared.",
      );
    }
    throw error;
  }
  await syncDirectory(rootDirectory);
}

async function writeExclusiveDocument(
  filePath: string,
  value: unknown,
  signal?: AbortSignal,
): Promise<boolean> {
  ensureNotAborted(signal);
  let handle: Awaited<ReturnType<typeof fs.open>>;
  try {
    handle = await fs.open(filePath, "wx", 0o600);
  } catch (error) {
    if (isErrno(error, ["EEXIST"])) return false;
    throw error;
  }
  try {
    ensureNotAborted(signal);
    await handle.writeFile(JSON.stringify(value), "utf8");
    ensureNotAborted(signal);
    await handle.sync();
  } finally {
    await handle.close();
  }
  return true;
}

async function publishCommitIntent(
  directoryPath: string,
  intentPath: string,
  value: CommitDocument,
  signal?: AbortSignal,
): Promise<boolean> {
  const candidatePath = path.join(
    directoryPath,
    `.commit-candidate-${randomUUID()}.json`,
  );
  let candidateCreated = false;
  try {
    candidateCreated = await writeExclusiveDocument(
      candidatePath,
      value,
      signal,
    );
    if (!candidateCreated) {
      throw new Error("commit candidate path unexpectedly already exists.");
    }
    await syncDirectory(directoryPath);
    ensureNotAborted(signal);
    try {
      // A hard link makes the complete, already-fsynced document visible under
      // the shared intent name in one no-overwrite operation.
      await fs.link(candidatePath, intentPath);
      await syncDirectory(directoryPath);
      return true;
    } catch (error) {
      if (isErrno(error, ["EEXIST"])) return false;
      throw error;
    }
  } finally {
    if (candidateCreated) {
      await fs.unlink(candidatePath).catch((error) => {
        if (!isErrno(error, ["ENOENT"])) throw error;
      });
    }
  }
}

async function publishCommittedNoReplace(
  directoryIdentity: DirectoryIdentity,
  intentPath: string,
  committedPath: string,
  expectedDocument: CommitDocument,
  signal?: AbortSignal,
): Promise<void> {
  await assertDirectoryIdentity(
    directoryIdentity,
    "Trusted render ledger request entry",
  );
  ensureNotAborted(signal);
  let linked = false;
  try {
    // Hard-link publication is atomic and no-replace on both POSIX and
    // Windows. Unlike rename(), it can never overwrite a concurrently
    // published committed document.
    await fs.link(intentPath, committedPath);
    linked = true;
  } catch (error) {
    if (!isErrno(error, ["EEXIST"])) throw error;
    const existingCommitted = await readRegularJson(
      committedPath,
      "committed ledger document",
    );
    if (
      existingCommitted === undefined
      || !sameDocument(
        parseCommitDocument(
          existingCommitted,
          "committed ledger document",
        ),
        expectedDocument,
      )
    ) {
      throw new Error(
        "request is already committed with a different reservation or value.",
      );
    }
  }
  await syncDirectory(directoryIdentity.path);
  ensureNotAborted(signal);
  await assertDirectoryIdentity(
    directoryIdentity,
    "Trusted render ledger request entry",
  );
  const observedCommitted = await readRegularJson(
    committedPath,
    "committed ledger document",
  );
  if (
    observedCommitted === undefined
    || !sameDocument(
      parseCommitDocument(
        observedCommitted,
        "committed ledger document",
      ),
      expectedDocument,
    )
  ) {
    throw new Error(
      "published committed ledger document changed unexpectedly.",
    );
  }
  if (!linked) return;

  const [intentMetadata, committedMetadata] = await Promise.all([
    fs.lstat(intentPath),
    fs.lstat(committedPath),
  ]);
  if (
    !intentMetadata.isFile()
    || intentMetadata.isSymbolicLink()
    || !committedMetadata.isFile()
    || committedMetadata.isSymbolicLink()
    || intentMetadata.dev !== committedMetadata.dev
    || intentMetadata.ino !== committedMetadata.ino
  ) {
    throw new Error(
      "committed ledger publication did not preserve the durable intent identity.",
    );
  }
  await fs.unlink(intentPath);
  await syncDirectory(directoryIdentity.path);
  await assertDirectoryIdentity(
    directoryIdentity,
    "Trusted render ledger request entry",
  );
}

async function readRegularJson(
  filePath: string,
  label: string,
): Promise<unknown | undefined> {
  let before: Awaited<ReturnType<typeof fs.lstat>>;
  try {
    before = await fs.lstat(filePath);
  } catch (error) {
    if (isErrno(error, ["ENOENT"])) return undefined;
    throw error;
  }
  if (
    !before.isFile()
    || before.isSymbolicLink()
    || before.size <= 0
    || before.size > MAX_DOCUMENT_BYTES
  ) {
    throw new Error(`${label} must be a bounded ordinary file.`);
  }
  let handle: Awaited<ReturnType<typeof fs.open>>;
  try {
    handle = await fs.open(filePath, "r");
  } catch (error) {
    if (isErrno(error, ["ENOENT"])) return undefined;
    throw error;
  }
  try {
    const opened = await handle.stat();
    if (
      !opened.isFile()
      || opened.dev !== before.dev
      || opened.ino !== before.ino
      || opened.size !== before.size
    ) {
      throw new Error(`${label} changed while it was being opened.`);
    }
    const bytes = await handle.readFile();
    if (
      bytes.length !== opened.size
      || bytes.length <= 0
      || bytes.length > MAX_DOCUMENT_BYTES
    ) {
      throw new Error(`${label} changed while it was being read.`);
    }
    let after: Awaited<ReturnType<typeof fs.lstat>>;
    try {
      after = await fs.lstat(filePath);
    } catch (error) {
      if (isErrno(error, ["ENOENT"])) {
        throw new Error(`${label} changed while it was being read.`);
      }
      throw error;
    }
    if (
      !after.isFile()
      || after.isSymbolicLink()
      || after.dev !== opened.dev
      || after.ino !== opened.ino
      || after.size !== opened.size
    ) {
      throw new Error(`${label} changed while it was being read.`);
    }
    try {
      return JSON.parse(bytes.toString("utf8"));
    } catch {
      throw new Error(`${label} is not valid JSON.`);
    }
  } finally {
    await handle.close();
  }
}

async function pathExists(filePath: string): Promise<boolean> {
  try {
    await fs.lstat(filePath);
    return true;
  } catch (error) {
    if (isErrno(error, ["ENOENT"])) return false;
    throw error;
  }
}

/**
 * Durable fail-closed request ledger for a controlled renderer process.
 *
 * The SHA-256 request directory is the atomic reservation primitive. Any
 * incomplete directory or document remains occupied until explicitly inspected
 * and repaired out of band; this class never guesses that a crashed request is
 * safe to replay. A crashed per-request operation lock is likewise never
 * auto-stolen: recovery must be an explicit, audited out-of-band action.
 */
export class FileTrustedRenderRequestLedger
implements TrustedRenderRequestLedger {
  readonly rootDirectory: string;
  #rootIdentity?: RootIdentity;

  constructor(options: FileTrustedRenderRequestLedgerOptions) {
    const rootDirectory = options?.rootDirectory;
    if (
      typeof rootDirectory !== "string"
      || !rootDirectory
      || rootDirectory.includes("\0")
      || !path.isAbsolute(rootDirectory)
    ) {
      throw new Error(
        "Trusted render ledger rootDirectory must be an absolute path.",
      );
    }
    const resolved = path.resolve(rootDirectory);
    if (isFilesystemRoot(resolved)) {
      throw new Error(
        "Trusted render ledger rootDirectory cannot be a filesystem root.",
      );
    }
    this.rootDirectory = resolved;
  }

  async #controlledRoot(signal?: AbortSignal): Promise<string> {
    ensureNotAborted(signal);
    const linkMetadata = await fs.lstat(this.rootDirectory, { bigint: true });
    if (!linkMetadata.isDirectory() || linkMetadata.isSymbolicLink()) {
      throw new Error(
        "Trusted render ledger rootDirectory must be an ordinary directory.",
      );
    }
    const realPath = await fs.realpath(this.rootDirectory);
    if (isFilesystemRoot(realPath)) {
      throw new Error(
        "Trusted render ledger rootDirectory cannot resolve to a filesystem root.",
      );
    }
    const metadata = await fs.stat(realPath, { bigint: true });
    if (!metadata.isDirectory()) {
      throw new Error(
        "Trusted render ledger rootDirectory must resolve to a directory.",
      );
    }
    const observed: RootIdentity = {
      realPath,
      dev: metadata.dev,
      ino: metadata.ino,
    };
    if (!this.#rootIdentity) {
      this.#rootIdentity = observed;
    } else if (
      !samePath(this.#rootIdentity.realPath, observed.realPath)
      || this.#rootIdentity.dev !== observed.dev
      || this.#rootIdentity.ino !== observed.ino
    ) {
      throw new Error(
        "Trusted render ledger rootDirectory identity changed.",
      );
    }
    ensureNotAborted(signal);
    return this.#rootIdentity.realPath;
  }

  async #ordinaryRequestDirectory(
    rootDirectory: string,
    requestId: string,
  ): Promise<DirectoryIdentity | undefined> {
    const directoryPath = path.join(
      rootDirectory,
      trustedRenderRequestDirectoryName(requestId),
    );
    try {
      return await inspectOrdinaryDirectory(
        directoryPath,
        "Trusted render ledger request entry",
      );
    } catch (error) {
      if (isErrno(error, ["ENOENT"])) return undefined;
      throw error;
    }
  }

  async reserve(input: {
    requestId: string;
    requestDigestSha256: string;
    signal?: AbortSignal;
  }): Promise<TrustedRenderReservation | null> {
    ensureNotAborted(input?.signal);
    const requestId = strictIdentifier(input?.requestId, "requestId");
    const requestDigestSha256 = strictSha256(
      input?.requestDigestSha256,
      "requestDigestSha256",
    );
    const rootDirectory = await this.#controlledRoot(input.signal);
    const operationLock = await acquireRequestLock(
      rootDirectory,
      requestId,
      input.signal,
    );
    try {
      const directoryPath = path.join(
        rootDirectory,
        trustedRenderRequestDirectoryName(requestId),
      );
      try {
        await fs.mkdir(directoryPath, { mode: 0o700 });
      } catch (error) {
        if (isErrno(error, ["EEXIST"])) return null;
        throw error;
      }

      // Persist the occupied slot first. If any later step fails, the directory
      // intentionally remains as a fail-closed partial reservation.
      const directoryIdentity = await inspectOrdinaryDirectory(
        directoryPath,
        "Trusted render ledger request entry",
      );
      await syncDirectory(rootDirectory);
      ensureNotAborted(input.signal);
      const reservation: TrustedRenderReservation = {
        requestId,
        requestDigestSha256,
        reservationId: randomUUID(),
      };
      const created = await writeExclusiveDocument(
        path.join(directoryPath, RESERVATION_FILE_NAME),
        reservationDocument(reservation),
        input.signal,
      );
      if (!created) {
        throw new Error(
          "Trusted render ledger reservation file already existed in a new slot.",
        );
      }
      await syncDirectory(directoryPath);
      ensureNotAborted(input.signal);
      await assertDirectoryIdentity(
        directoryIdentity,
        "Trusted render ledger request entry",
      );
      await this.#controlledRoot(input.signal);
      return reservation;
    } finally {
      await releaseRequestLock(rootDirectory, operationLock);
    }
  }

  async commit(
    rawReservation: TrustedRenderReservation,
    rawValue: TrustedRenderCommit,
    signal?: AbortSignal,
  ): Promise<void> {
    ensureNotAborted(signal);
    const reservation = normalizeReservation(rawReservation);
    const value = normalizeCommit(rawValue);
    const expectedDocument = commitDocument(reservation, value);
    const rootDirectory = await this.#controlledRoot(signal);
    const operationLock = await acquireRequestLock(
      rootDirectory,
      reservation.requestId,
      signal,
    );
    try {
      const directoryIdentity = await this.#ordinaryRequestDirectory(
        rootDirectory,
        reservation.requestId,
      );
      if (!directoryIdentity) {
        throw new Error("request reservation is no longer active.");
      }
      const directoryPath = directoryIdentity.path;
      const committedPath = path.join(
        directoryPath,
        COMMITTED_FILE_NAME,
      );
      const existingCommitted = await readRegularJson(
        committedPath,
        "committed ledger document",
      );
      if (existingCommitted !== undefined) {
        const normalized = parseCommitDocument(
          existingCommitted,
          "committed ledger document",
        );
        if (!sameDocument(normalized, expectedDocument)) {
          throw new Error(
            "request is already committed with a different reservation or value.",
          );
        }
        await assertDirectoryIdentity(
          directoryIdentity,
          "Trusted render ledger request entry",
        );
        return;
      }

      const reservationPath = path.join(
        directoryPath,
        RESERVATION_FILE_NAME,
      );
      const existingReservation = await readRegularJson(
        reservationPath,
        "reservation ledger document",
      );
      if (existingReservation === undefined) {
        throw new Error(
          "request reservation is incomplete or no longer active.",
        );
      }
      const normalizedReservation = parseReservationDocument(
        existingReservation,
        "reservation ledger document",
      );
      if (
        !sameDocument(
          normalizedReservation,
          reservationDocument(reservation),
        )
      ) {
        throw new Error("request reservation is no longer active.");
      }

      ensureNotAborted(signal);
      await assertDirectoryIdentity(
        directoryIdentity,
        "Trusted render ledger request entry",
      );
      const intentPath = path.join(
        directoryPath,
        COMMIT_INTENT_FILE_NAME,
      );
      const createdIntent = await publishCommitIntent(
        directoryPath,
        intentPath,
        expectedDocument,
        signal,
      );
      if (!createdIntent) {
        const existingIntent = await readRegularJson(
          intentPath,
          "commit intent ledger document",
        );
        if (existingIntent === undefined) {
          const concurrentlyCommitted = await readRegularJson(
            committedPath,
            "committed ledger document",
          );
          if (
            concurrentlyCommitted !== undefined
            && sameDocument(
              parseCommitDocument(
                concurrentlyCommitted,
                "committed ledger document",
              ),
              expectedDocument,
            )
          ) {
            return;
          }
          throw new Error(
            "commit intent disappeared without a committed value.",
          );
        }
        const normalizedIntent = parseCommitDocument(
          existingIntent,
          "commit intent ledger document",
        );
        if (!sameDocument(normalizedIntent, expectedDocument)) {
          throw new Error(
            "request has a different durable commit intent.",
          );
        }
      }
      await syncDirectory(directoryPath);
      ensureNotAborted(signal);
      await publishCommittedNoReplace(
        directoryIdentity,
        intentPath,
        committedPath,
        expectedDocument,
        signal,
      );
      ensureNotAborted(signal);
      await this.#controlledRoot(signal);
    } finally {
      await releaseRequestLock(rootDirectory, operationLock);
    }
  }

  async release(
    rawReservation: TrustedRenderReservation,
    signal?: AbortSignal,
  ): Promise<void> {
    ensureNotAborted(signal);
    const reservation = normalizeReservation(rawReservation);
    const rootDirectory = await this.#controlledRoot(signal);
    const operationLock = await acquireRequestLock(
      rootDirectory,
      reservation.requestId,
      signal,
    );
    try {
      const directoryIdentity = await this.#ordinaryRequestDirectory(
        rootDirectory,
        reservation.requestId,
      );
      if (!directoryIdentity) return;
      const directoryPath = directoryIdentity.path;

      const entries = await fs.readdir(directoryPath);
      if (
        entries.includes(COMMITTED_FILE_NAME)
        || entries.includes(COMMIT_INTENT_FILE_NAME)
      ) {
        // A committed or possibly committing request is never made available
        // by release, even when its document is incomplete or the caller token
        // is wrong.
        return;
      }
      if (
        entries.length !== 1
        || entries[0] !== RESERVATION_FILE_NAME
      ) {
        throw new Error(
          "request reservation contains unknown or incomplete state; refusing cleanup.",
        );
      }

      const reservationPath = path.join(
        directoryPath,
        RESERVATION_FILE_NAME,
      );
      const existingReservation = await readRegularJson(
        reservationPath,
        "reservation ledger document",
      );
      if (existingReservation === undefined) {
        throw new Error(
          "request reservation is incomplete; refusing cleanup.",
        );
      }
      const normalizedReservation = parseReservationDocument(
        existingReservation,
        "reservation ledger document",
      );
      if (
        !sameDocument(
          normalizedReservation,
          reservationDocument(reservation),
        )
      ) {
        throw new Error("cannot release another caller's reservation.");
      }

      ensureNotAborted(signal);
      await assertDirectoryIdentity(
        directoryIdentity,
        "Trusted render ledger request entry",
      );
      try {
        await fs.unlink(reservationPath);
      } catch (error) {
        if (isErrno(error, ["ENOENT"])) {
          throw new Error(
            "request reservation changed during release; it remains fail-closed.",
          );
        }
        throw error;
      }
      ensureNotAborted(signal);
      await assertDirectoryIdentity(
        directoryIdentity,
        "Trusted render ledger request entry",
      );
      try {
        await fs.rmdir(directoryPath);
      } catch (error) {
        if (isErrno(error, ["ENOENT"])) {
          throw new Error(
            "request reservation directory changed during release.",
          );
        }
        if (isErrno(error, ["ENOTEMPTY", "EEXIST"])) {
          if (
            await pathExists(path.join(directoryPath, COMMITTED_FILE_NAME))
            || await pathExists(
              path.join(directoryPath, COMMIT_INTENT_FILE_NAME),
            )
          ) {
            return;
          }
          throw new Error(
            "request reservation changed during release; it remains fail-closed.",
          );
        }
        throw error;
      }
      await syncDirectory(rootDirectory);
      ensureNotAborted(signal);
      await this.#controlledRoot(signal);
    } finally {
      await releaseRequestLock(rootDirectory, operationLock);
    }
  }
}
