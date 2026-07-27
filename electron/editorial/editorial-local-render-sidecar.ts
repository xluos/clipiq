import {
  fork,
  type ChildProcess,
  type ForkOptions,
} from "node:child_process";
import path from "node:path";
import type { KeyObject } from "node:crypto";
import type { ProxyProgress } from "../editing/proxy-renderer";
import type {
  EditorialDevRendererAdapter,
} from "./editorial-dev-executor";
import {
  createEditorialLocalRenderRuntime,
  type EditorialLocalRenderRuntime,
  type EditorialLocalRenderRuntimeOptions,
} from "./editorial-local-render-runtime";
import type {
  TrustedRenderExecutorKey,
} from "./render-attestation";
import {
  readSecureRenderPrivateKey,
} from "./secure-render-private-key";

export const EDITORIAL_LOCAL_RENDER_SIDECAR_PROTOCOL =
  "clipiq.editorial-local-render-sidecar/v1" as const;
export const EDITORIAL_LOCAL_RENDER_SIDECAR_MAX_MESSAGE_BYTES =
  16 * 1024 * 1024;

const DEFAULT_INITIALIZATION_TIMEOUT_MS = 15_000;
const DEFAULT_REQUEST_TIMEOUT_MS = 10 * 60_000;
const SIDECAR_SHUTDOWN_GRACE_MS = 2_500;
const SAFE_REQUEST_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const FORBIDDEN_JSON_KEYS = new Set([
  "__proto__",
  "constructor",
  "prototype",
]);
const PRIVATE_KEY_FIELD = /(?:^|_)(?:private_?key|signing_?key|key_?bytes)(?:$|_)/i;
const PRIVATE_KEY_PEM = /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/;

type JsonPrimitive = null | boolean | number | string;
export type EditorialSidecarJson =
  | JsonPrimitive
  | readonly EditorialSidecarJson[]
  | { readonly [key: string]: EditorialSidecarJson };

type SidecarInitMessage = {
  schemaVersion: typeof EDITORIAL_LOCAL_RENDER_SIDECAR_PROTOCOL;
  type: "init";
  descriptor: EditorialSidecarJson;
  signingPrivateKeyPath: string;
  trustedPublicKeys: EditorialSidecarJson;
  forbiddenRoots: readonly string[];
};

type SidecarRequestMessage = {
  schemaVersion: typeof EDITORIAL_LOCAL_RENDER_SIDECAR_PROTOCOL;
  type: "request";
  requestId: string;
  method: "preflight" | "render";
  payload: EditorialSidecarJson;
};

type SidecarCancelMessage = {
  schemaVersion: typeof EDITORIAL_LOCAL_RENDER_SIDECAR_PROTOCOL;
  type: "cancel";
  requestId: string;
};

type SidecarCloseMessage = {
  schemaVersion: typeof EDITORIAL_LOCAL_RENDER_SIDECAR_PROTOCOL;
  type: "close";
};

type SidecarParentMessage =
  | SidecarInitMessage
  | SidecarRequestMessage
  | SidecarCancelMessage
  | SidecarCloseMessage;

type SidecarReadyMessage = {
  schemaVersion: typeof EDITORIAL_LOCAL_RENDER_SIDECAR_PROTOCOL;
  type: "ready";
};

type SidecarProgressMessage = {
  schemaVersion: typeof EDITORIAL_LOCAL_RENDER_SIDECAR_PROTOCOL;
  type: "progress";
  requestId: string;
  progress: EditorialSidecarJson;
};

type SidecarResponseMessage = {
  schemaVersion: typeof EDITORIAL_LOCAL_RENDER_SIDECAR_PROTOCOL;
  type: "response";
  requestId: string;
  ok: boolean;
  result?: EditorialSidecarJson;
  error?: {
    name: string;
    message: string;
    code?: string;
  };
};

type SidecarFatalMessage = {
  schemaVersion: typeof EDITORIAL_LOCAL_RENDER_SIDECAR_PROTOCOL;
  type: "fatal";
  error: {
    name: string;
    message: string;
    code?: string;
  };
};

type SidecarChildMessage =
  | SidecarReadyMessage
  | SidecarProgressMessage
  | SidecarResponseMessage
  | SidecarFatalMessage;

export type EditorialLocalRenderSidecarConnection = {
  send(message: EditorialSidecarJson): void | Promise<void>;
  onMessage(
    listener: (message: unknown) => void,
  ): () => void;
  onExit(
    listener: (error?: Error) => void,
  ): () => void;
  close(): void | Promise<void>;
  child?: { kill(signal?: string): void };
};

export type EditorialLocalRenderSidecarConnectionFactory =
  () =>
    | EditorialLocalRenderSidecarConnection
    | Promise<EditorialLocalRenderSidecarConnection>;

export type EditorialLocalRenderSidecarClientOptions = Readonly<{
  descriptor: unknown;
  signingPrivateKeyPath: string;
  trustedPublicKeys: readonly TrustedRenderExecutorKey[];
  forbiddenRoots?: readonly string[];
  initializationTimeoutMs?: number;
  requestTimeoutMs?: number;
  onProgress?: (progress: ProxyProgress) => void;
  registerChild?: (child: { kill(signal?: string): void }) => void;
  entryPath?: string;
  childFactory?: EditorialLocalRenderSidecarConnectionFactory;
  maxMessageBytes?: number;
}>;

export type EditorialLocalRenderSidecarClient = Readonly<{
  adapter: EditorialDevRendererAdapter;
  ready(): Promise<void>;
  close(): Promise<void>;
}>;

export type EditorialLocalRenderSidecarServerOptions = Readonly<{
  connection: EditorialLocalRenderSidecarConnection;
  readPrivateKey?: typeof readSecureRenderPrivateKey;
  runtimeFactory?: (
    options: EditorialLocalRenderRuntimeOptions,
  ) =>
    | EditorialLocalRenderRuntime
    | Promise<EditorialLocalRenderRuntime>;
  maxMessageBytes?: number;
}>;

type PendingRequest = {
  requestId: string;
  resolve(value: unknown): void;
  reject(error: Error): void;
  timer: ReturnType<typeof setTimeout>;
  abortCleanup?: () => void;
  settled: boolean;
};

function sidecarError(
  message: string,
  name = "EditorialLocalRenderSidecarError",
  code?: string,
): Error {
  const error = new Error(message);
  error.name = name;
  if (code) {
    Object.defineProperty(error, "code", {
      value: code,
      enumerable: true,
      configurable: false,
      writable: false,
    });
  }
  return error;
}

function abortError(): Error {
  return sidecarError(
    "Editorial local render sidecar request was aborted.",
    "AbortError",
    "ABORTED",
  );
}

function timeoutError(label: string): Error {
  return sidecarError(
    `${label} timed out.`,
    "TimeoutError",
    "TIMEOUT",
  );
}

function positiveTimeout(value: unknown, fallback: number, label: string): number {
  if (value === undefined) return fallback;
  if (
    typeof value !== "number"
    || !Number.isSafeInteger(value)
    || value <= 0
    || value > 24 * 60 * 60_000
  ) {
    throw new TypeError(`${label} must be a positive safe integer.`);
  }
  return value;
}

function positiveMessageLimit(value: unknown): number {
  if (value === undefined) {
    return EDITORIAL_LOCAL_RENDER_SIDECAR_MAX_MESSAGE_BYTES;
  }
  if (
    typeof value !== "number"
    || !Number.isSafeInteger(value)
    || value < 1024
    || value > 256 * 1024 * 1024
  ) {
    throw new TypeError(
      "maxMessageBytes must be a safe integer between 1024 and 268435456.",
    );
  }
  return value;
}

function ownDataEntries(
  value: object,
  label: string,
): Array<[string, unknown]> {
  const result: Array<[string, unknown]> = [];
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
    result.push([key, descriptor.value]);
  }
  return result;
}

function snapshotJsonValue(
  value: unknown,
  label: string,
  ancestors: Set<object>,
): EditorialSidecarJson {
  if (
    value === null
    || typeof value === "string"
    || typeof value === "boolean"
  ) {
    return value as JsonPrimitive;
  }
  if (typeof value === "number") {
    if (!Number.isFinite(value)) {
      throw new TypeError(`${label} must contain only finite JSON numbers.`);
    }
    return Object.is(value, -0) ? 0 : value;
  }
  if (!value || typeof value !== "object") {
    throw new TypeError(`${label} is not JSON-only data.`);
  }
  if (ancestors.has(value)) {
    throw new TypeError(`${label} contains a cycle.`);
  }
  ancestors.add(value);
  try {
    if (Array.isArray(value)) {
      const expectedKeys = new Set(
        Array.from({ length: value.length }, (_, index) => String(index)),
      );
      const observedKeys = Reflect.ownKeys(value);
      for (const key of observedKeys) {
        if (
          typeof key !== "string"
          || (key !== "length" && !expectedKeys.has(key))
        ) {
          throw new TypeError(`${label} contains a sparse or custom array field.`);
        }
      }
      if (observedKeys.length !== value.length + 1) {
        throw new TypeError(`${label} cannot contain sparse array slots.`);
      }
      return Object.freeze(
        Array.from({ length: value.length }, (_, index) => {
          const descriptor = Object.getOwnPropertyDescriptor(
            value,
            String(index),
          );
          if (
            !descriptor
            || !Object.prototype.hasOwnProperty.call(descriptor, "value")
          ) {
            throw new TypeError(`${label}[${index}] is not a data field.`);
          }
          return snapshotJsonValue(
            descriptor.value,
            `${label}[${index}]`,
            ancestors,
          );
        }),
      );
    }
    const prototype = Object.getPrototypeOf(value);
    if (prototype !== Object.prototype && prototype !== null) {
      throw new TypeError(`${label} must contain only plain JSON objects.`);
    }
    const output: Record<string, EditorialSidecarJson> = {};
    for (
      const [key, item] of ownDataEntries(value, label)
        .sort(([left], [right]) => left.localeCompare(right))
    ) {
      if (FORBIDDEN_JSON_KEYS.has(key)) {
        throw new TypeError(`${label} contains a forbidden JSON key.`);
      }
      Object.defineProperty(output, key, {
        value: snapshotJsonValue(item, `${label}.${key}`, ancestors),
        enumerable: true,
        configurable: false,
        writable: false,
      });
    }
    return Object.freeze(output);
  } finally {
    ancestors.delete(value);
  }
}

export function snapshotEditorialSidecarJson(
  value: unknown,
  label = "sidecar message",
  maxMessageBytes = EDITORIAL_LOCAL_RENDER_SIDECAR_MAX_MESSAGE_BYTES,
): EditorialSidecarJson {
  const snapshot = snapshotJsonValue(value, label, new Set());
  const bytes = Buffer.byteLength(JSON.stringify(snapshot), "utf8");
  if (bytes > maxMessageBytes) {
    throw sidecarError(
      `${label} exceeds the ${maxMessageBytes}-byte IPC limit.`,
      "EditorialLocalRenderSidecarProtocolError",
      "MESSAGE_TOO_LARGE",
    );
  }
  return snapshot;
}

function plainRecord(
  value: unknown,
  required: readonly string[],
  optional: readonly string[],
  label: string,
): Record<string, unknown> {
  if (
    !value
    || typeof value !== "object"
    || Array.isArray(value)
    || (
      Object.getPrototypeOf(value) !== Object.prototype
      && Object.getPrototypeOf(value) !== null
    )
  ) {
    throw sidecarError(
      `${label} must be a plain JSON object.`,
      "EditorialLocalRenderSidecarProtocolError",
      "MALFORMED_MESSAGE",
    );
  }
  const entries = ownDataEntries(value, label);
  const allowed = new Set([...required, ...optional]);
  const observed = new Set(entries.map(([key]) => key));
  for (const key of required) {
    if (!observed.has(key)) {
      throw sidecarError(
        `${label}.${key} is required.`,
        "EditorialLocalRenderSidecarProtocolError",
        "MALFORMED_MESSAGE",
      );
    }
  }
  for (const key of observed) {
    if (!allowed.has(key)) {
      throw sidecarError(
        `${label}.${key} is not allowed.`,
        "EditorialLocalRenderSidecarProtocolError",
        "MALFORMED_MESSAGE",
      );
    }
  }
  return value as Record<string, unknown>;
}

function strictRequestId(value: unknown, label = "requestId"): string {
  if (typeof value !== "string" || !SAFE_REQUEST_ID.test(value)) {
    throw sidecarError(
      `${label} is invalid.`,
      "EditorialLocalRenderSidecarProtocolError",
      "MALFORMED_REQUEST_ID",
    );
  }
  return value;
}

function messageType(record: Record<string, unknown>, label: string): string {
  if (record.schemaVersion !== EDITORIAL_LOCAL_RENDER_SIDECAR_PROTOCOL) {
    throw sidecarError(
      `${label} uses an unsupported schemaVersion.`,
      "EditorialLocalRenderSidecarProtocolError",
      "UNSUPPORTED_PROTOCOL",
    );
  }
  if (typeof record.type !== "string") {
    throw sidecarError(
      `${label}.type is invalid.`,
      "EditorialLocalRenderSidecarProtocolError",
      "MALFORMED_MESSAGE",
    );
  }
  return record.type;
}

function serializedTrustedPublicKeys(
  keys: readonly TrustedRenderExecutorKey[],
): EditorialSidecarJson {
  if (!Array.isArray(keys) || keys.length === 0) {
    throw new TypeError("trustedPublicKeys must be a non-empty array.");
  }
  return snapshotEditorialSidecarJson(
    keys.map((key, index) => {
      if (
        !key
        || typeof key !== "object"
        || typeof key.publicKey !== "string"
        || /PRIVATE KEY/.test(key.publicKey)
      ) {
        throw new TypeError(
          `trustedPublicKeys[${index}] must contain a serialized public key.`,
        );
      }
      return {
        keyId: key.keyId,
        executor: key.executor,
        publicKey: key.publicKey,
      };
    }),
    "trustedPublicKeys",
  );
}

function assertNoPrivateKeyMaterial(
  value: EditorialSidecarJson,
  label: string,
): void {
  const visit = (item: EditorialSidecarJson, pathLabel: string): void => {
    if (typeof item === "string") {
      if (PRIVATE_KEY_PEM.test(item)) {
        throw sidecarError(
          `${pathLabel} contains private key material.`,
          "EditorialLocalRenderSidecarProtocolError",
          "PRIVATE_KEY_EGRESS",
        );
      }
      return;
    }
    if (item === null || typeof item !== "object") return;
    if (Array.isArray(item)) {
      item.forEach((entry, index) => visit(entry, `${pathLabel}[${index}]`));
      return;
    }
    for (const [key, entry] of Object.entries(item)) {
      if (PRIVATE_KEY_FIELD.test(key)) {
        throw sidecarError(
          `${pathLabel}.${key} is a forbidden private-key field.`,
          "EditorialLocalRenderSidecarProtocolError",
          "PRIVATE_KEY_EGRESS",
        );
      }
      visit(entry, `${pathLabel}.${key}`);
    }
  };
  visit(value, label);
}

function errorDocument(error: unknown): {
  name: string;
  message: string;
  code?: string;
} {
  const name = error instanceof Error && error.name
    ? error.name
    : "Error";
  const message = error instanceof Error
    ? error.message
    : "Editorial local render sidecar operation failed.";
  let code: string | undefined;
  if (error && typeof error === "object") {
    const descriptor = Object.getOwnPropertyDescriptor(error, "code");
    if (
      descriptor
      && Object.prototype.hasOwnProperty.call(descriptor, "value")
      && typeof descriptor.value === "string"
    ) {
      code = descriptor.value;
    }
  }
  return {
    name: String(name).slice(0, 128),
    message: String(message).slice(0, 4096),
    ...(code ? { code: code.slice(0, 128) } : {}),
  };
}

/**
 * Produces the requested child environment rather than mutating a copy of the
 * parent environment. Credentials, NODE_OPTIONS/NODE_PATH, preload hooks, and
 * unrelated application configuration therefore cannot cross the boundary.
 * Windows may synthesize its standard account/profile identity variables when
 * it creates the process; none of those values are copied here.
 */
export function sanitizeEditorialRenderSidecarEnvironment(
  source: NodeJS.ProcessEnv,
  platform: NodeJS.Platform = process.platform,
): NodeJS.ProcessEnv {
  if (
    !source
    || typeof source !== "object"
    || Array.isArray(source)
  ) {
    throw new TypeError("sidecar environment source must be an object.");
  }
  const windowsKeys = new Set([
    "SystemRoot",
    "SYSTEMROOT",
    "WINDIR",
    "TEMP",
    "TMP",
    "PATH",
    "Path",
    "PATHEXT",
    "COMSPEC",
  ]);
  const unixKeys = new Set([
    "PATH",
    "TMPDIR",
    "TMP",
    "TEMP",
    "LANG",
  ]);
  const sensitiveKey =
    /(?:NODE_OPTIONS|NODE_PATH|API_?KEY|TOKEN|SECRET|PASSWORD|CREDENTIAL|AUTH)/i;
  const allowed = platform === "win32" ? windowsKeys : unixKeys;
  const result: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(source)) {
    if (
      typeof value === "string"
      && !sensitiveKey.test(key)
      && (
        allowed.has(key)
        || (platform !== "win32" && key.startsWith("LC_"))
      )
    ) {
      result[key] = value;
    }
  }
  result.ELECTRON_RUN_AS_NODE = "1";
  return Object.freeze(result);
}

class ProcessSidecarConnection
implements EditorialLocalRenderSidecarConnection {
  readonly child: { kill(signal?: string): void };
  readonly #process: ChildProcess;
  readonly #exitPromise: Promise<void>;
  #exited = false;
  #closed = false;

  constructor(entryPath: string) {
    const child = fork(entryPath, [], {
      windowsHide: true,
      stdio: ["ignore", "ignore", "pipe", "ipc"],
      serialization: "json",
      env: sanitizeEditorialRenderSidecarEnvironment(process.env),
      // The entry point installs only the loader it needs. Inheriting
      // --require/--import/--loader from the CLI would let parent-side hooks
      // execute inside the process that owns the render signing key.
      execArgv: [],
    } as ForkOptions & { windowsHide: boolean });
    child.stderr?.resume();
    this.#process = child;
    this.#exitPromise = new Promise((resolve) => {
      child.once("exit", () => {
        this.#exited = true;
        resolve();
      });
    });
    this.child = Object.freeze({
      kill: (signal?: string) => {
        child.kill(signal as NodeJS.Signals | undefined);
      },
    });
  }

  send(message: EditorialSidecarJson): Promise<void> {
    if (this.#closed || !this.#process.connected) {
      return Promise.reject(
        sidecarError(
          "Editorial local render sidecar connection is closed.",
          "EditorialLocalRenderSidecarConnectionError",
          "CONNECTION_CLOSED",
        ),
      );
    }
    return new Promise((resolve, reject) => {
      try {
        this.#process.send(message, (error) => {
          if (error) reject(error);
          else resolve();
        });
      } catch (error) {
        reject(error);
      }
    });
  }

  onMessage(listener: (message: unknown) => void): () => void {
    this.#process.on("message", listener);
    return () => this.#process.off("message", listener);
  }

  onExit(listener: (error?: Error) => void): () => void {
    const onError = (error: Error) => listener(error);
    const onExit = (code: number | null, signal: NodeJS.Signals | null) => {
      listener(sidecarError(
        `Editorial local render sidecar exited (code=${
          code ?? "null"
        }, signal=${signal ?? "null"}).`,
        "EditorialLocalRenderSidecarConnectionError",
        "CHILD_EXIT",
      ));
    };
    this.#process.once("error", onError);
    this.#process.once("exit", onExit);
    return () => {
      this.#process.off("error", onError);
      this.#process.off("exit", onExit);
    };
  }

  async close(): Promise<void> {
    if (this.#closed) return;
    this.#closed = true;
    if (!this.#exited && this.#process.connected) {
      try {
        this.#process.disconnect();
      } catch {
        // The bounded hard-kill fallback below remains authoritative.
      }
    }
    if (await this.#waitForExit(SIDECAR_SHUTDOWN_GRACE_MS)) return;
    if (!this.#exited) {
      this.#process.kill();
    }
    await this.#waitForExit(SIDECAR_SHUTDOWN_GRACE_MS);
  }

  #waitForExit(timeoutMs: number): Promise<boolean> {
    if (this.#exited) return Promise.resolve(true);
    return new Promise((resolve) => {
      const timer = setTimeout(() => resolve(false), timeoutMs);
      timer.unref?.();
      void this.#exitPromise.then(() => {
        clearTimeout(timer);
        resolve(true);
      });
    });
  }
}

function defaultConnectionFactory(
  entryPath: string,
): EditorialLocalRenderSidecarConnectionFactory {
  return () => new ProcessSidecarConnection(entryPath);
}

function adapterPayload(
  input: unknown,
  requiredKeys: readonly string[],
  label: string,
  maxMessageBytes: number,
): {
  payload: EditorialSidecarJson;
  signal?: AbortSignal;
} {
  const record = plainRecord(input, requiredKeys, ["signal"], label);
  const signal = record.signal;
  if (signal !== undefined && !(signal instanceof AbortSignal)) {
    throw new TypeError(`${label}.signal must be an AbortSignal.`);
  }
  const payload: Record<string, unknown> = {};
  for (const key of requiredKeys) payload[key] = record[key];
  return {
    payload: snapshotEditorialSidecarJson(
      payload,
      `${label} payload`,
      maxMessageBytes,
    ),
    ...(signal ? { signal: signal as AbortSignal } : {}),
  };
}

class LocalRenderSidecarClient implements EditorialLocalRenderSidecarClient {
  readonly adapter: EditorialDevRendererAdapter;
  readonly #descriptor: EditorialSidecarJson;
  readonly #signingPrivateKeyPath: string;
  readonly #trustedPublicKeys: EditorialSidecarJson;
  readonly #forbiddenRoots: readonly string[];
  readonly #initializationTimeoutMs: number;
  readonly #requestTimeoutMs: number;
  readonly #maxMessageBytes: number;
  readonly #onProgress?: (progress: ProxyProgress) => void;
  readonly #registerChild?: (
    child: { kill(signal?: string): void },
  ) => void;
  readonly #connectionFactory: EditorialLocalRenderSidecarConnectionFactory;
  #connection?: EditorialLocalRenderSidecarConnection;
  #messageCleanup?: () => void;
  #exitCleanup?: () => void;
  #starting?: Promise<void>;
  #ready = false;
  #closed = false;
  #pending?: PendingRequest;
  #requestOrdinal = 0;
  readonly #initialReady: Promise<void>;

  constructor(options: EditorialLocalRenderSidecarClientOptions) {
    if (
      !options
      || typeof options !== "object"
      || Array.isArray(options)
      || Object.getPrototypeOf(options) !== Object.prototype
    ) {
      throw new TypeError("sidecar client options must be a plain object.");
    }
    this.#maxMessageBytes = positiveMessageLimit(options.maxMessageBytes);
    this.#descriptor = snapshotEditorialSidecarJson(
      options.descriptor,
      "sidecar descriptor",
      this.#maxMessageBytes,
    );
    if (
      typeof options.signingPrivateKeyPath !== "string"
      || !path.isAbsolute(options.signingPrivateKeyPath)
      || options.signingPrivateKeyPath.includes("\0")
    ) {
      throw new TypeError(
        "signingPrivateKeyPath must be an absolute path.",
      );
    }
    this.#signingPrivateKeyPath = path.resolve(
      options.signingPrivateKeyPath,
    );
    this.#trustedPublicKeys = serializedTrustedPublicKeys(
      options.trustedPublicKeys,
    );
    const forbiddenRoots = options.forbiddenRoots ?? [];
    if (
      !Array.isArray(forbiddenRoots)
      || forbiddenRoots.some((root) =>
        typeof root !== "string"
        || !path.isAbsolute(root)
        || root.includes("\0"))
    ) {
      throw new TypeError("forbiddenRoots must contain only absolute paths.");
    }
    this.#forbiddenRoots = Object.freeze(
      forbiddenRoots.map((root) => path.resolve(root)),
    );
    this.#initializationTimeoutMs = positiveTimeout(
      options.initializationTimeoutMs,
      DEFAULT_INITIALIZATION_TIMEOUT_MS,
      "initializationTimeoutMs",
    );
    this.#requestTimeoutMs = positiveTimeout(
      options.requestTimeoutMs,
      DEFAULT_REQUEST_TIMEOUT_MS,
      "requestTimeoutMs",
    );
    if (
      options.onProgress !== undefined
      && typeof options.onProgress !== "function"
    ) {
      throw new TypeError("onProgress must be a function.");
    }
    if (
      options.registerChild !== undefined
      && typeof options.registerChild !== "function"
    ) {
      throw new TypeError("registerChild must be a function.");
    }
    this.#onProgress = options.onProgress;
    this.#registerChild = options.registerChild;
    const entryPath = options.entryPath
      ? path.resolve(options.entryPath)
      : path.join(
        __dirname,
        "editorial-local-render-sidecar-entry.cjs",
      );
    this.#connectionFactory = options.childFactory
      ?? defaultConnectionFactory(entryPath);
    this.adapter = Object.freeze({
      preflight: async (input) => {
        const captured = adapterPayload(
          input,
          [
            "plan",
            "expectedPlan",
            "requiredSources",
            "sourceBindings",
            "quality",
            "subtitleMode",
          ],
          "renderer.preflight input",
          this.#maxMessageBytes,
        );
        return this.#invoke(
          "preflight",
          captured.payload,
          captured.signal,
        ) as ReturnType<EditorialDevRendererAdapter["preflight"]>;
      },
      render: async (input) => {
        const captured = adapterPayload(
          input,
          ["plan", "preflight", "request"],
          "renderer.render input",
          this.#maxMessageBytes,
        );
        return this.#invoke(
          "render",
          captured.payload,
          captured.signal,
        ) as ReturnType<EditorialDevRendererAdapter["render"]>;
      },
    });
    // Initialization is eager so key/trust/runtime failures happen before a
    // caller can start model acquisition. The retained catch prevents an
    // unhandled-rejection race while preserving the original promise for
    // ready() callers.
    this.#initialReady = this.#ensureStarted();
    void this.#initialReady.catch(() => undefined);
  }

  async #ensureStarted(): Promise<void> {
    if (this.#closed) {
      throw sidecarError(
        "Editorial local render sidecar client is closed.",
        "EditorialLocalRenderSidecarConnectionError",
        "CLIENT_CLOSED",
      );
    }
    if (this.#ready && this.#connection) return;
    if (this.#starting) return this.#starting;
    this.#starting = this.#startConnection();
    try {
      await this.#starting;
    } finally {
      this.#starting = undefined;
    }
  }

  async #startConnection(): Promise<void> {
    const connection = await this.#connectionFactory();
    if (
      !connection
      || typeof connection.send !== "function"
      || typeof connection.onMessage !== "function"
      || typeof connection.onExit !== "function"
      || typeof connection.close !== "function"
    ) {
      throw new TypeError("childFactory returned an invalid connection.");
    }
    this.#connection = connection;
    this.#ready = false;
    this.#messageCleanup = connection.onMessage(
      (message) => this.#handleMessage(message),
    );
    this.#exitCleanup = connection.onExit(
      (error) => this.#invalidateConnection(
        error ?? sidecarError(
          "Editorial local render sidecar exited.",
          "EditorialLocalRenderSidecarConnectionError",
          "CHILD_EXIT",
        ),
        true,
      ),
    );
    if (connection.child) this.#registerChild?.(connection.child);

    const ready = new Promise<void>((resolve, reject) => {
      const requestId = "__init__";
      const timer = setTimeout(() => {
        reject(timeoutError("Editorial local render sidecar initialization"));
      }, this.#initializationTimeoutMs);
      this.#pending = {
        requestId,
        resolve: () => {
          clearTimeout(timer);
          resolve();
        },
        reject: (error) => {
          clearTimeout(timer);
          reject(error);
        },
        timer,
        settled: false,
      };
    });
    const init: SidecarInitMessage = {
      schemaVersion: EDITORIAL_LOCAL_RENDER_SIDECAR_PROTOCOL,
      type: "init",
      descriptor: this.#descriptor,
      signingPrivateKeyPath: this.#signingPrivateKeyPath,
      trustedPublicKeys: this.#trustedPublicKeys,
      forbiddenRoots: this.#forbiddenRoots,
    };
    try {
      await connection.send(snapshotEditorialSidecarJson(
        init,
        "sidecar init message",
        this.#maxMessageBytes,
      ));
      await ready;
      if (this.#connection !== connection) {
        throw sidecarError(
          "Editorial local render sidecar exited during initialization.",
          "EditorialLocalRenderSidecarConnectionError",
          "CHILD_EXIT",
        );
      }
      this.#ready = true;
    } catch (error) {
      const normalized = error instanceof Error ? error : sidecarError(
        "Editorial local render sidecar initialization failed.",
      );
      await this.#invalidateConnection(normalized, true);
      throw normalized;
    }
  }

  async #invoke(
    method: "preflight" | "render",
    payload: EditorialSidecarJson,
    signal?: AbortSignal,
  ): Promise<any> {
    if (signal?.aborted) throw abortError();
    // An initial key/trust/runtime failure permanently gates this client.
    // Restarts are allowed only after the first initialization succeeded.
    await this.#initialReady;
    if (signal?.aborted) throw abortError();
    await this.#ensureStarted();
    if (signal?.aborted) throw abortError();
    if (!this.#connection || !this.#ready) {
      throw sidecarError(
        "Editorial local render sidecar is not ready.",
        "EditorialLocalRenderSidecarConnectionError",
        "NOT_READY",
      );
    }
    if (this.#pending) {
      throw sidecarError(
        "Editorial local render sidecar permits only one active request.",
        "EditorialLocalRenderSidecarBusyError",
        "BUSY",
      );
    }
    const requestId =
      `render-${process.pid}-${Date.now().toString(36)}-${
        (++this.#requestOrdinal).toString(36)
      }`;
    const request: SidecarRequestMessage = {
      schemaVersion: EDITORIAL_LOCAL_RENDER_SIDECAR_PROTOCOL,
      type: "request",
      requestId,
      method,
      payload,
    };
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        const error = timeoutError(
          `Editorial local render sidecar ${method} request`,
        );
        if (this.#pending?.requestId === requestId) {
          this.#pending.settled = true;
          this.#pending.reject(error);
          void this.#invalidateConnection(error, true);
        }
      }, this.#requestTimeoutMs);
      const pending: PendingRequest = {
        requestId,
        resolve,
        reject,
        timer,
        settled: false,
      };
      if (signal) {
        const onAbort = () => {
          if (this.#pending?.requestId !== requestId || pending.settled) return;
          pending.settled = true;
          reject(abortError());
          void Promise.resolve(this.#connection?.send(
            snapshotEditorialSidecarJson({
              schemaVersion: EDITORIAL_LOCAL_RENDER_SIDECAR_PROTOCOL,
              type: "cancel",
              requestId,
            } satisfies SidecarCancelMessage),
          )).catch((error) => {
            if (this.#pending?.requestId !== requestId) return;
            void this.#invalidateConnection(
              error instanceof Error
                ? error
                : sidecarError("Failed to cancel sidecar request."),
              true,
            );
          });
        };
        signal.addEventListener("abort", onAbort, { once: true });
        pending.abortCleanup = () =>
          signal.removeEventListener("abort", onAbort);
      }
      this.#pending = pending;
      void Promise.resolve(this.#connection!.send(snapshotEditorialSidecarJson(
        request,
        "sidecar request message",
        this.#maxMessageBytes,
      ))).catch((error) => {
        if (this.#pending?.requestId !== requestId) return;
        pending.settled = true;
        reject(error instanceof Error ? error : sidecarError(
          "Failed to send sidecar request.",
        ));
        void this.#invalidateConnection(
          error instanceof Error ? error : sidecarError(
            "Failed to send sidecar request.",
          ),
          true,
        );
      });
    });
  }

  #handleMessage(raw: unknown): void {
    let message: Record<string, unknown>;
    try {
      const snapshot = snapshotEditorialSidecarJson(
        raw,
        "sidecar child message",
        this.#maxMessageBytes,
      );
      message = plainRecord(
        snapshot,
        ["schemaVersion", "type"],
        ["requestId", "progress", "ok", "result", "error"],
        "sidecar child message",
      );
      const type = messageType(message, "sidecar child message");
      if (type === "ready") {
        plainRecord(
          message,
          ["schemaVersion", "type"],
          [],
          "sidecar ready message",
        );
        if (this.#pending?.requestId !== "__init__" || this.#ready) {
          throw sidecarError(
            "Received an unexpected or duplicate sidecar ready message.",
            "EditorialLocalRenderSidecarProtocolError",
            "UNEXPECTED_RESPONSE",
          );
        }
        const pending = this.#pending;
        this.#pending = undefined;
        pending.settled = true;
        clearTimeout(pending.timer);
        pending.resolve(undefined);
        return;
      }
      if (type === "progress") {
        plainRecord(
          message,
          ["schemaVersion", "type", "requestId", "progress"],
          [],
          "sidecar progress message",
        );
        const requestId = strictRequestId(message.requestId);
        if (this.#pending?.requestId !== requestId) {
          throw sidecarError(
            "Received progress for an unknown sidecar request.",
            "EditorialLocalRenderSidecarProtocolError",
            "UNEXPECTED_RESPONSE",
          );
        }
        this.#onProgress?.(message.progress as unknown as ProxyProgress);
        return;
      }
      if (type === "fatal") {
        plainRecord(
          message,
          ["schemaVersion", "type", "error"],
          [],
          "sidecar fatal message",
        );
        throw this.#remoteError(message.error);
      }
      if (type !== "response") {
        throw sidecarError(
          `Unknown sidecar child message type: ${type}.`,
          "EditorialLocalRenderSidecarProtocolError",
          "MALFORMED_MESSAGE",
        );
      }
      plainRecord(
        message,
        ["schemaVersion", "type", "requestId", "ok"],
        ["result", "error"],
        "sidecar response message",
      );
      const requestId = strictRequestId(message.requestId);
      const pending = this.#pending;
      if (!pending || pending.requestId !== requestId) {
        throw sidecarError(
          "Received an unknown or duplicate sidecar response.",
          "EditorialLocalRenderSidecarProtocolError",
          "UNEXPECTED_RESPONSE",
        );
      }
      if (typeof message.ok !== "boolean") {
        throw sidecarError(
          "sidecar response ok must be boolean.",
          "EditorialLocalRenderSidecarProtocolError",
          "MALFORMED_MESSAGE",
        );
      }
      if (
        (message.ok && (!Object.prototype.hasOwnProperty.call(message, "result")
          || Object.prototype.hasOwnProperty.call(message, "error")))
        || (!message.ok
          && (!Object.prototype.hasOwnProperty.call(message, "error")
            || Object.prototype.hasOwnProperty.call(message, "result")))
      ) {
        throw sidecarError(
          "sidecar response result/error shape is invalid.",
          "EditorialLocalRenderSidecarProtocolError",
          "MALFORMED_MESSAGE",
        );
      }
      this.#pending = undefined;
      pending.abortCleanup?.();
      clearTimeout(pending.timer);
      if (pending.settled) return;
      pending.settled = true;
      if (message.ok) pending.resolve(message.result);
      else pending.reject(this.#remoteError(message.error));
    } catch (error) {
      void this.#invalidateConnection(
        error instanceof Error ? error : sidecarError(
          "Malformed sidecar child message.",
          "EditorialLocalRenderSidecarProtocolError",
          "MALFORMED_MESSAGE",
        ),
        true,
      );
    }
  }

  #remoteError(value: unknown): Error {
    const record = plainRecord(
      value,
      ["name", "message"],
      ["code"],
      "sidecar error",
    );
    if (
      typeof record.name !== "string"
      || typeof record.message !== "string"
      || (
        record.code !== undefined
        && typeof record.code !== "string"
      )
    ) {
      throw sidecarError(
        "sidecar error document is malformed.",
        "EditorialLocalRenderSidecarProtocolError",
        "MALFORMED_MESSAGE",
      );
    }
    return sidecarError(
      record.message,
      record.name,
      record.code as string | undefined,
    );
  }

  async #invalidateConnection(error: Error, close: boolean): Promise<void> {
    const connection = this.#connection;
    this.#connection = undefined;
    this.#ready = false;
    this.#messageCleanup?.();
    this.#exitCleanup?.();
    this.#messageCleanup = undefined;
    this.#exitCleanup = undefined;
    const pending = this.#pending;
    this.#pending = undefined;
    if (pending) {
      pending.abortCleanup?.();
      clearTimeout(pending.timer);
      if (!pending.settled) {
        pending.settled = true;
        pending.reject(error);
      }
    }
    if (close && connection) {
      await Promise.resolve(connection.close()).catch(() => undefined);
    }
  }

  async close(): Promise<void> {
    if (this.#closed) return;
    this.#closed = true;
    const connection = this.#connection;
    if (connection) {
      await Promise.resolve(connection.send(snapshotEditorialSidecarJson({
        schemaVersion: EDITORIAL_LOCAL_RENDER_SIDECAR_PROTOCOL,
        type: "close",
      } satisfies SidecarCloseMessage))).catch(() => undefined);
    }
    await this.#invalidateConnection(
      sidecarError(
        "Editorial local render sidecar client closed.",
        "EditorialLocalRenderSidecarConnectionError",
        "CLIENT_CLOSED",
      ),
      true,
    );
  }

  async ready(): Promise<void> {
    await this.#initialReady;
    await this.#ensureStarted();
  }
}

export function createEditorialLocalRenderSidecarClient(
  options: EditorialLocalRenderSidecarClientOptions,
): EditorialLocalRenderSidecarClient {
  return new LocalRenderSidecarClient(options);
}

export function createEditorialLocalRenderSidecarServer(
  options: EditorialLocalRenderSidecarServerOptions,
): { close(): Promise<void> } {
  if (
    !options
    || typeof options !== "object"
    || Array.isArray(options)
    || Object.getPrototypeOf(options) !== Object.prototype
  ) {
    throw new TypeError("sidecar server options must be a plain object.");
  }
  const connection = options.connection;
  if (
    !connection
    || typeof connection.send !== "function"
    || typeof connection.onMessage !== "function"
    || typeof connection.onExit !== "function"
    || typeof connection.close !== "function"
  ) {
    throw new TypeError("sidecar server connection is invalid.");
  }
  const maxMessageBytes = positiveMessageLimit(options.maxMessageBytes);
  const privateKeyReader = options.readPrivateKey ?? readSecureRenderPrivateKey;
  const runtimeFactory =
    options.runtimeFactory ?? createEditorialLocalRenderRuntime;
  let runtime: EditorialLocalRenderRuntime | undefined;
  let initializing = false;
  let closed = false;
  let active:
    | {
      requestId: string;
      controller: AbortController;
      responding: boolean;
    }
    | undefined;
  const seenRequestIds = new Set<string>();
  const registeredChildren = new Set<{ kill(signal?: string): void }>();

  const send = async (value: SidecarChildMessage): Promise<void> => {
    const snapshot = snapshotEditorialSidecarJson(
      value,
      "sidecar server message",
      maxMessageBytes,
    );
    assertNoPrivateKeyMaterial(snapshot, "sidecar server message");
    await connection.send(snapshot);
  };

  const respondError = async (
    requestId: string,
    error: unknown,
  ): Promise<void> => {
    await send({
      schemaVersion: EDITORIAL_LOCAL_RENDER_SIDECAR_PROTOCOL,
      type: "response",
      requestId,
      ok: false,
      error: errorDocument(error),
    });
  };

  const fatalAndShutdown = (error: unknown): void => {
    void send({
      schemaVersion: EDITORIAL_LOCAL_RENDER_SIDECAR_PROTOCOL,
      type: "fatal",
      error: errorDocument(error),
    })
      .catch(() => undefined)
      .then(shutdown)
      .catch(() => undefined);
  };

  const shutdown = async (): Promise<void> => {
    if (closed) return;
    closed = true;
    active?.controller.abort();
    for (const child of registeredChildren) {
      try {
        child.kill();
      } catch {
        // AbortSignal remains authoritative for the active request.
      }
    }
    messageCleanup();
    exitCleanup();
    await connection.close();
  };

  const handleInit = async (message: Record<string, unknown>) => {
    plainRecord(
      message,
      [
        "schemaVersion",
        "type",
        "descriptor",
        "signingPrivateKeyPath",
        "trustedPublicKeys",
        "forbiddenRoots",
      ],
      [],
      "sidecar init message",
    );
    if (runtime || initializing) {
      throw sidecarError(
        "Sidecar init may be sent exactly once.",
        "EditorialLocalRenderSidecarProtocolError",
        "DUPLICATE_INIT",
      );
    }
    if (
      typeof message.signingPrivateKeyPath !== "string"
      || !path.isAbsolute(message.signingPrivateKeyPath)
      || !Array.isArray(message.forbiddenRoots)
      || message.forbiddenRoots.some((root) =>
        typeof root !== "string" || !path.isAbsolute(root))
    ) {
      throw sidecarError(
        "Sidecar init paths are invalid.",
        "EditorialLocalRenderSidecarProtocolError",
        "MALFORMED_INIT",
      );
    }
    if (!Array.isArray(message.trustedPublicKeys)) {
      throw sidecarError(
        "Sidecar init trustedPublicKeys must be an array.",
        "EditorialLocalRenderSidecarProtocolError",
        "MALFORMED_INIT",
      );
    }
    initializing = true;
    try {
      const signingPrivateKey = await privateKeyReader(
        message.signingPrivateKeyPath,
        {
          forbiddenRoots: message.forbiddenRoots as string[],
        },
      );
      runtime = await runtimeFactory({
        descriptor: message.descriptor,
        signingPrivateKey,
        trustedPublicKeys:
          message.trustedPublicKeys as unknown as TrustedRenderExecutorKey[],
        registerChild(child) {
          registeredChildren.add(child);
          if (closed) child.kill();
        },
        onProgress(progress) {
          const current = active;
          if (!current || current.responding || closed) return;
          void send({
            schemaVersion: EDITORIAL_LOCAL_RENDER_SIDECAR_PROTOCOL,
            type: "progress",
            requestId: current.requestId,
            progress: snapshotEditorialSidecarJson(
              progress,
              "sidecar render progress",
              maxMessageBytes,
            ),
          }).catch(() => undefined);
        },
      });
      await send({
        schemaVersion: EDITORIAL_LOCAL_RENDER_SIDECAR_PROTOCOL,
        type: "ready",
      });
    } finally {
      initializing = false;
    }
  };

  const handleRequest = async (message: Record<string, unknown>) => {
    plainRecord(
      message,
      ["schemaVersion", "type", "requestId", "method", "payload"],
      [],
      "sidecar request message",
    );
    const requestId = strictRequestId(message.requestId);
    if (seenRequestIds.has(requestId)) {
      await respondError(requestId, sidecarError(
        "Duplicate sidecar requestId.",
        "EditorialLocalRenderSidecarProtocolError",
        "DUPLICATE_REQUEST_ID",
      ));
      return;
    }
    seenRequestIds.add(requestId);
    if (!runtime) {
      await respondError(requestId, sidecarError(
        "Sidecar runtime is not initialized.",
        "EditorialLocalRenderSidecarProtocolError",
        "NOT_READY",
      ));
      return;
    }
    if (active) {
      await respondError(requestId, sidecarError(
        "Sidecar permits only one active request.",
        "EditorialLocalRenderSidecarBusyError",
        "BUSY",
      ));
      return;
    }
    if (message.method !== "preflight" && message.method !== "render") {
      await respondError(requestId, sidecarError(
        "Unknown sidecar request method.",
        "EditorialLocalRenderSidecarProtocolError",
        "UNKNOWN_METHOD",
      ));
      return;
    }
    const payload = plainRecord(
      message.payload,
      message.method === "preflight"
        ? [
          "plan",
          "expectedPlan",
          "requiredSources",
          "sourceBindings",
          "quality",
          "subtitleMode",
        ]
        : ["plan", "preflight", "request"],
      [],
      `sidecar ${message.method} payload`,
    );
    const controller = new AbortController();
    active = { requestId, controller, responding: false };
    try {
      const result = message.method === "preflight"
        ? await runtime.adapter.preflight({
          plan: payload.plan as Parameters<
            EditorialDevRendererAdapter["preflight"]
          >[0]["plan"],
          expectedPlan: payload.expectedPlan as Parameters<
            EditorialDevRendererAdapter["preflight"]
          >[0]["expectedPlan"],
          requiredSources: payload.requiredSources as Parameters<
            EditorialDevRendererAdapter["preflight"]
          >[0]["requiredSources"],
          sourceBindings: payload.sourceBindings as Parameters<
            EditorialDevRendererAdapter["preflight"]
          >[0]["sourceBindings"],
          quality: payload.quality as Parameters<
            EditorialDevRendererAdapter["preflight"]
          >[0]["quality"],
          subtitleMode: payload.subtitleMode as Parameters<
            EditorialDevRendererAdapter["preflight"]
          >[0]["subtitleMode"],
          signal: controller.signal,
        })
        : await runtime.adapter.render({
          plan: payload.plan as Parameters<
            EditorialDevRendererAdapter["render"]
          >[0]["plan"],
          preflight: payload.preflight as Parameters<
            EditorialDevRendererAdapter["render"]
          >[0]["preflight"],
          request: payload.request as Parameters<
            EditorialDevRendererAdapter["render"]
          >[0]["request"],
          signal: controller.signal,
        });
      if (active?.requestId === requestId) active.responding = true;
      await send({
        schemaVersion: EDITORIAL_LOCAL_RENDER_SIDECAR_PROTOCOL,
        type: "response",
        requestId,
        ok: true,
        result: snapshotEditorialSidecarJson(
          result,
          `sidecar ${message.method} result`,
          maxMessageBytes,
        ),
      });
    } catch (error) {
      if (active?.requestId === requestId) active.responding = true;
      await respondError(requestId, error);
    } finally {
      if (active?.requestId === requestId) active = undefined;
    }
  };

  const onMessage = (raw: unknown): void => {
    if (closed) return;
    let message: Record<string, unknown>;
    let type: string;
    try {
      const snapshot = snapshotEditorialSidecarJson(
        raw,
        "sidecar parent message",
        maxMessageBytes,
      );
      message = plainRecord(
        snapshot,
        ["schemaVersion", "type"],
        [
          "descriptor",
          "signingPrivateKeyPath",
          "trustedPublicKeys",
          "forbiddenRoots",
          "requestId",
          "method",
          "payload",
        ],
        "sidecar parent message",
      );
      type = messageType(message, "sidecar parent message");
    } catch (error) {
      fatalAndShutdown(error);
      return;
    }
    if (type === "cancel") {
      try {
        plainRecord(
          message,
          ["schemaVersion", "type", "requestId"],
          [],
          "sidecar cancel message",
        );
        const requestId = strictRequestId(message.requestId);
        if (active?.requestId === requestId) active.controller.abort();
      } catch (error) {
        fatalAndShutdown(error);
      }
      return;
    }
    if (type === "close") {
      try {
        plainRecord(
          message,
          ["schemaVersion", "type"],
          [],
          "sidecar close message",
        );
      } catch {
        // Close is fail-safe even when the envelope had extra fields.
      }
      void shutdown();
      return;
    }
    if (type === "init") {
      void handleInit(message).catch(fatalAndShutdown);
      return;
    }
    if (type === "request") {
      void handleRequest(message).catch(fatalAndShutdown);
      return;
    }
    fatalAndShutdown(sidecarError(
      `Unknown sidecar parent message type: ${type}.`,
      "EditorialLocalRenderSidecarProtocolError",
      "MALFORMED_MESSAGE",
    ));
  };

  const messageCleanup = connection.onMessage(onMessage);
  const exitCleanup = connection.onExit(() => {
    void shutdown();
  });
  return Object.freeze({ close: shutdown });
}

function processConnection(): EditorialLocalRenderSidecarConnection {
  if (typeof process.send !== "function") {
    throw new Error(
      "Editorial local render sidecar requires a Node IPC channel.",
    );
  }
  let closed = false;
  return {
    send(message) {
      if (closed || typeof process.send !== "function") {
        throw new Error("Editorial local render sidecar IPC is closed.");
      }
      return new Promise<void>((resolve, reject) => {
        process.send!(message, (error) => {
          if (error) reject(error);
          else resolve();
        });
      });
    },
    onMessage(listener) {
      process.on("message", listener);
      return () => process.off("message", listener);
    },
    onExit(listener) {
      const onDisconnect = () => listener(
        sidecarError(
          "Editorial local render sidecar parent disconnected.",
          "EditorialLocalRenderSidecarConnectionError",
          "PARENT_DISCONNECT",
        ),
      );
      process.once("disconnect", onDisconnect);
      return () => process.off("disconnect", onDisconnect);
    },
    async close() {
      if (closed) return;
      closed = true;
      if (process.connected) process.disconnect();
      setImmediate(() => {
        process.exitCode = 0;
      });
    },
  };
}

export function runEditorialLocalRenderSidecarProcess(): {
  close(): Promise<void>;
} {
  return createEditorialLocalRenderSidecarServer({
    connection: processConnection(),
  });
}
