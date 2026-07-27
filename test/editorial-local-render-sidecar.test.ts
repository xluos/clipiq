import {
  generateKeyPairSync,
  type KeyObject,
} from "node:crypto";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  createEditorialLocalRenderSidecarClient,
  createEditorialLocalRenderSidecarServer,
  EDITORIAL_LOCAL_RENDER_SIDECAR_PROTOCOL,
  sanitizeEditorialRenderSidecarEnvironment,
  snapshotEditorialSidecarJson,
  type EditorialLocalRenderSidecarConnection,
  type EditorialSidecarJson,
} from "../electron/editorial/editorial-local-render-sidecar";
import type {
  EditorialLocalRenderRuntime,
  EditorialLocalRenderRuntimeOptions,
} from "../electron/editorial/editorial-local-render-runtime";
import type {
  EditorialDevRendererAdapter,
} from "../electron/editorial/editorial-dev-executor";
import {
  digestEditorialLocalRenderRuntimeDescriptor,
  type EditorialLocalRenderRuntimeDescriptorPreimage,
} from "../electron/editorial/editorial-local-render-runtime";
import {
  editorialLocalRenderAdapterConfigurationDigest,
  editorialLocalRenderFileLedgerIdentity,
} from "../electron/editorial/editorial-local-render-adapter";

type ExitListener = (error?: Error) => void;

class MemoryConnection implements EditorialLocalRenderSidecarConnection {
  readonly sent: EditorialSidecarJson[] = [];
  peer?: MemoryConnection;
  closed = false;
  readonly #messageListeners = new Set<(message: unknown) => void>();
  readonly #exitListeners = new Set<ExitListener>();

  send(message: EditorialSidecarJson): void {
    if (this.closed) throw new Error("memory connection is closed");
    const snapshot = snapshotEditorialSidecarJson(message);
    this.sent.push(snapshot);
    queueMicrotask(() => {
      const peer = this.peer;
      if (this.closed || !peer || peer.closed) return;
      for (const listener of peer.#messageListeners) {
        listener(snapshot);
      }
    });
  }

  onMessage(listener: (message: unknown) => void): () => void {
    this.#messageListeners.add(listener);
    return () => this.#messageListeners.delete(listener);
  }

  onExit(listener: ExitListener): () => void {
    this.#exitListeners.add(listener);
    return () => this.#exitListeners.delete(listener);
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.emitExit(new Error("memory connection closed"));
    this.peer?.emitExit(new Error("memory peer closed"));
  }

  emitExit(error?: Error): void {
    for (const listener of [...this.#exitListeners]) listener(error);
  }

  deliver(message: unknown): void {
    for (const listener of [...this.#messageListeners]) listener(message);
  }
}

function connectionPair(): {
  parent: MemoryConnection;
  child: MemoryConnection;
} {
  const parent = new MemoryConnection();
  const child = new MemoryConnection();
  parent.peer = child;
  child.peer = parent;
  return { parent, child };
}

const { privateKey, publicKey } = generateKeyPairSync("ed25519");
const PRIVATE_PATH = path.resolve("test", "fixture-render-sidecar-key.pem");
const TRUSTED_PUBLIC_KEYS = [{
  keyId: "fixture-render-key",
  executor: {
    executorId: "fixture-renderer",
    executorVersion: "1.0.0",
    buildSha256: "a".repeat(64),
    configurationSha256: "b".repeat(64),
  },
  publicKey: publicKey.export({
    type: "spki",
    format: "pem",
  }).toString(),
}];

function runtime(
  adapter: EditorialDevRendererAdapter,
): EditorialLocalRenderRuntime {
  return {
    descriptor: {
      version: 1,
      digest: "c".repeat(64),
      ffmpegPath: path.resolve("bin", "fixture-ffmpeg"),
      ffprobePath: path.resolve("bin", "fixture-ffprobe"),
      outputRoot: path.resolve("tmp", "fixture-output"),
      cacheRoot: path.resolve("tmp", "fixture-cache"),
      ledgerRoot: path.resolve("tmp", "fixture-ledger"),
      signingKeyId: "fixture-render-key",
      executorIdentity: { ...TRUSTED_PUBLIC_KEYS[0].executor },
    },
    adapter,
  };
}

function clientOptions(
  childFactory: () => EditorialLocalRenderSidecarConnection,
  overrides: Record<string, unknown> = {},
) {
  return {
    descriptor: {
      version: 1,
      digest: "c".repeat(64),
      runtime: "fixture",
    },
    signingPrivateKeyPath: PRIVATE_PATH,
    trustedPublicKeys: TRUSTED_PUBLIC_KEYS,
    forbiddenRoots: [path.resolve("tmp", "forbidden")],
    initializationTimeoutMs: 250,
    requestTimeoutMs: 250,
    childFactory,
    ...overrides,
  };
}

function startFakeServer(input: {
  pair: ReturnType<typeof connectionPair>;
  adapter: EditorialDevRendererAdapter;
  readPrivateKey?: (
    filePath: string,
    options?: unknown,
  ) => Promise<KeyObject>;
  captureRuntimeOptions?: (options: EditorialLocalRenderRuntimeOptions) => void;
}) {
  return createEditorialLocalRenderSidecarServer({
    connection: input.pair.child,
    readPrivateKey: (input.readPrivateKey
      ?? (async () => privateKey)) as any,
    runtimeFactory: async (options) => {
      input.captureRuntimeOptions?.(options);
      return runtime(input.adapter);
    },
  });
}

describe("editorial local render sidecar", () => {
  it("eagerly initializes in the child and never returns private-key material", async () => {
    const pair = connectionPair();
    const readPrivateKey = vi.fn(async () => privateKey);
    let runtimeOptions: EditorialLocalRenderRuntimeOptions | undefined;
    startFakeServer({
      pair,
      adapter: {
        preflight: vi.fn(),
        render: vi.fn(),
      },
      readPrivateKey,
      captureRuntimeOptions(value) {
        runtimeOptions = value;
      },
    });

    const client = createEditorialLocalRenderSidecarClient(
      clientOptions(() => pair.parent),
    );
    await client.ready();

    expect(readPrivateKey).toHaveBeenCalledWith(
      PRIVATE_PATH,
      { forbiddenRoots: [path.resolve("tmp", "forbidden")] },
    );
    expect(runtimeOptions?.signingPrivateKey).toBe(privateKey);
    expect(JSON.stringify(pair.child.sent)).not.toMatch(
      /PRIVATE KEY|signingPrivateKey|privateKey|keyBytes/,
    );
    expect(pair.child.sent).toContainEqual({
      schemaVersion: EDITORIAL_LOCAL_RENDER_SIDECAR_PROTOCOL,
      type: "ready",
    });

    await client.close();
  });

  it("fails ready before exposing the renderer when key initialization fails", async () => {
    const pair = connectionPair();
    const runtimeFactory = vi.fn();
    createEditorialLocalRenderSidecarServer({
      connection: pair.child,
      readPrivateKey: async () => {
        throw new Error("render key rejected");
      },
      runtimeFactory,
    });
    const childFactory = vi.fn(() => pair.parent);
    const client = createEditorialLocalRenderSidecarClient(
      clientOptions(childFactory),
    );

    await expect(client.ready()).rejects.toThrow(/render key rejected/);
    await expect(client.adapter.preflight({
      plan: {} as any,
      expectedPlan: {} as any,
      requiredSources: [],
      sourceBindings: {},
      quality: "proxy",
      subtitleMode: "external",
    })).rejects.toThrow(/render key rejected/);
    expect(childFactory).toHaveBeenCalledTimes(1);
    expect(runtimeFactory).not.toHaveBeenCalled();
    expect(JSON.stringify(pair.child.sent)).not.toMatch(/PRIVATE KEY/);
    await client.close();
  });

  it("does not report ready when the acknowledged child exits in the same turn", async () => {
    const pair = connectionPair();
    pair.child.onMessage((message: any) => {
      if (message.type !== "init") return;
      pair.child.send({
        schemaVersion: EDITORIAL_LOCAL_RENDER_SIDECAR_PROTOCOL,
        type: "ready",
      });
      queueMicrotask(() => {
        pair.parent.emitExit(new Error("sidecar exited after ready"));
      });
    });
    const client = createEditorialLocalRenderSidecarClient(
      clientOptions(() => pair.parent),
    );

    await expect(client.ready()).rejects.toThrow(
      /exited during initialization/,
    );
    await client.close();
  });

  it("round-trips preflight/render JSON and correlates progress", async () => {
    const pair = connectionPair();
    const progress: unknown[] = [];
    let runtimeOptions: EditorialLocalRenderRuntimeOptions | undefined;
    const preflightResult = {
      plan: { digest: "preflight-plan" },
      marker: "preflight-result",
    };
    const renderResult = {
      manifest: { outputPath: "fixture.mp4" },
      ffprobeDocument: { streams: [] },
      observedOutput: { sha256: "d".repeat(64), bytes: 12 },
      signedReceipt: { signature: "fixture-signature" },
    };
    startFakeServer({
      pair,
      captureRuntimeOptions(value) {
        runtimeOptions = value;
      },
      adapter: {
        async preflight(input) {
          runtimeOptions?.onProgress?.({
            phase: "rendering",
            progress: 0.25,
          } as any);
          expect(input.signal).toBeInstanceOf(AbortSignal);
          expect(input.plan).toEqual({ id: "plan-1" });
          return preflightResult as any;
        },
        async render(input) {
          expect(input.preflight).toEqual(preflightResult);
          expect(input.request).toEqual({ requestId: "request-1" });
          return renderResult as any;
        },
      },
    });
    const client = createEditorialLocalRenderSidecarClient(
      clientOptions(
        () => pair.parent,
        { onProgress: (value: unknown) => progress.push(value) },
      ) as any,
    );
    await client.ready();

    const measuredPreflight = await client.adapter.preflight({
      plan: { id: "plan-1" } as any,
      expectedPlan: { digest: "preflight-plan" } as any,
      requiredSources: [],
      sourceBindings: {},
      quality: "proxy",
      subtitleMode: "external",
    });
    const measuredRender = await client.adapter.render({
      plan: { id: "plan-1" } as any,
      preflight: measuredPreflight,
      request: { requestId: "request-1" } as any,
    });

    expect(measuredPreflight).toEqual(preflightResult);
    expect(measuredRender).toEqual(renderResult);
    expect(progress).toEqual([{
      phase: "rendering",
      progress: 0.25,
    }]);
    await client.close();
  });

  it("propagates AbortSignal cancellation to the active child request", async () => {
    const pair = connectionPair();
    let started!: () => void;
    const didStart = new Promise<void>((resolve) => {
      started = resolve;
    });
    startFakeServer({
      pair,
      adapter: {
        preflight: async ({ signal }) => {
          started();
          return new Promise((_, reject) => {
            signal?.addEventListener("abort", () => {
              const error = new Error("child request aborted");
              error.name = "AbortError";
              reject(error);
            }, { once: true });
          });
        },
        render: vi.fn(),
      },
    });
    const client = createEditorialLocalRenderSidecarClient(
      clientOptions(() => pair.parent),
    );
    await client.ready();
    const controller = new AbortController();
    const outcome = client.adapter.preflight({
      plan: {} as any,
      expectedPlan: {} as any,
      requiredSources: [],
      sourceBindings: {},
      quality: "proxy",
      subtitleMode: "external",
      signal: controller.signal,
    });
    await didStart;
    controller.abort();

    await expect(outcome).rejects.toMatchObject({ name: "AbortError" });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(pair.parent.sent).toContainEqual(expect.objectContaining({
      type: "cancel",
    }));
    await client.close();
  });

  it("does not send a request when cancellation happens during initialization", async () => {
    const pair = connectionPair();
    let releaseKey!: (key: KeyObject) => void;
    let markKeyRead!: () => void;
    const keyReadStarted = new Promise<void>((resolve) => {
      markKeyRead = resolve;
    });
    const keyGate = new Promise<KeyObject>((resolve) => {
      releaseKey = resolve;
    });
    const preflight = vi.fn();
    startFakeServer({
      pair,
      adapter: {
        preflight,
        render: vi.fn(),
      },
      readPrivateKey: async () => {
        markKeyRead();
        return keyGate;
      },
    });
    const client = createEditorialLocalRenderSidecarClient(
      clientOptions(() => pair.parent),
    );
    const controller = new AbortController();
    const outcome = client.adapter.preflight({
      plan: {} as any,
      expectedPlan: {} as any,
      requiredSources: [],
      sourceBindings: {},
      quality: "proxy",
      subtitleMode: "external",
      signal: controller.signal,
    });
    await keyReadStarted;
    controller.abort();
    releaseKey(privateKey);

    await expect(outcome).rejects.toMatchObject({ name: "AbortError" });
    await client.ready();
    expect(preflight).not.toHaveBeenCalled();
    expect(pair.parent.sent.filter((message: any) =>
      message.type === "request")).toHaveLength(0);
    await client.close();
  });

  it("times out a stuck child and restarts for the next request", async () => {
    const pairs: ReturnType<typeof connectionPair>[] = [];
    let generation = 0;
    const factory = () => {
      const pair = connectionPair();
      pairs.push(pair);
      const current = generation++;
      startFakeServer({
        pair,
        adapter: {
          preflight: current === 0
            ? async () => new Promise(() => undefined)
            : async () => ({ generation: current }) as any,
          render: vi.fn(),
        },
      });
      return pair.parent;
    };
    const client = createEditorialLocalRenderSidecarClient(
      clientOptions(factory, { requestTimeoutMs: 25 }),
    );
    await client.ready();

    await expect(client.adapter.preflight({
      plan: {} as any,
      expectedPlan: {} as any,
      requiredSources: [],
      sourceBindings: {},
      quality: "proxy",
      subtitleMode: "external",
    })).rejects.toMatchObject({ name: "TimeoutError" });
    await expect(client.adapter.preflight({
      plan: {} as any,
      expectedPlan: {} as any,
      requiredSources: [],
      sourceBindings: {},
      quality: "proxy",
      subtitleMode: "external",
    })).resolves.toEqual({ generation: 1 });
    expect(pairs).toHaveLength(2);
    await client.close();
  });

  it("rejects pending work on crash and lazily restarts the next request", async () => {
    const pairs: ReturnType<typeof connectionPair>[] = [];
    let generation = 0;
    let firstStarted!: () => void;
    const didStart = new Promise<void>((resolve) => {
      firstStarted = resolve;
    });
    const factory = () => {
      const pair = connectionPair();
      pairs.push(pair);
      const current = generation++;
      startFakeServer({
        pair,
        adapter: {
          preflight: current === 0
            ? async () => {
              firstStarted();
              return new Promise(() => undefined);
            }
            : async () => ({ generation: current }) as any,
          render: vi.fn(),
        },
      });
      return pair.parent;
    };
    const client = createEditorialLocalRenderSidecarClient(
      clientOptions(factory),
    );
    await client.ready();
    const first = client.adapter.preflight({
      plan: {} as any,
      expectedPlan: {} as any,
      requiredSources: [],
      sourceBindings: {},
      quality: "proxy",
      subtitleMode: "external",
    });
    await didStart;
    pairs[0].parent.emitExit(new Error("simulated sidecar crash"));
    await expect(first).rejects.toThrow(/simulated sidecar crash/);

    await expect(client.adapter.preflight({
      plan: {} as any,
      expectedPlan: {} as any,
      requiredSources: [],
      sourceBindings: {},
      quality: "proxy",
      subtitleMode: "external",
    })).resolves.toEqual({ generation: 1 });
    expect(pairs).toHaveLength(2);
    await client.close();
  });

  it("fails closed on malformed and duplicate child responses", async () => {
    const pair = connectionPair();
    pair.child.onMessage((message: any) => {
      if (message.type === "init") {
        pair.child.send({
          schemaVersion: EDITORIAL_LOCAL_RENDER_SIDECAR_PROTOCOL,
          type: "ready",
        });
      } else if (message.type === "request") {
        pair.child.send({
          schemaVersion: EDITORIAL_LOCAL_RENDER_SIDECAR_PROTOCOL,
          type: "response",
          requestId: message.requestId,
          ok: true,
          result: { accepted: true },
        });
        pair.child.send({
          schemaVersion: EDITORIAL_LOCAL_RENDER_SIDECAR_PROTOCOL,
          type: "response",
          requestId: message.requestId,
          ok: true,
          result: { duplicate: true },
        });
      }
    });
    const client = createEditorialLocalRenderSidecarClient(
      clientOptions(() => pair.parent),
    );
    await client.ready();
    await expect(client.adapter.preflight({
      plan: {} as any,
      expectedPlan: {} as any,
      requiredSources: [],
      sourceBindings: {},
      quality: "proxy",
      subtitleMode: "external",
    })).resolves.toEqual({ accepted: true });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(pair.parent.closed).toBe(true);
    await client.close();

    const malformedPair = connectionPair();
    malformedPair.child.onMessage((message: any) => {
      if (message.type === "init") {
        malformedPair.child.send({
          schemaVersion: EDITORIAL_LOCAL_RENDER_SIDECAR_PROTOCOL,
          type: "ready",
        });
      } else if (message.type === "request") {
        malformedPair.child.send({
          schemaVersion: EDITORIAL_LOCAL_RENDER_SIDECAR_PROTOCOL,
          type: "response",
          requestId: message.requestId,
          ok: "yes",
        } as any);
      }
    });
    const malformedClient = createEditorialLocalRenderSidecarClient(
      clientOptions(() => malformedPair.parent),
    );
    await malformedClient.ready();
    const malformed = malformedClient.adapter.preflight({
      plan: {} as any,
      expectedPlan: {} as any,
      requiredSources: [],
      sourceBindings: {},
      quality: "proxy",
      subtitleMode: "external",
    });
    await expect(malformed).rejects.toMatchObject({
      name: "EditorialLocalRenderSidecarProtocolError",
    });
    await malformedClient.close();
  });

  it("uses a minimal child environment and drops credentials and Node hooks", () => {
    const source = {
      SystemRoot: "C:\\Windows",
      PATH: "C:\\Windows\\System32",
      TEMP: "C:\\Temp",
      NODE_OPTIONS: "--require attacker.js",
      NODE_PATH: "C:\\attacker",
      OPENAI_API_KEY: "secret-openai",
      SERVICE_TOKEN: "secret-token",
      DATABASE_SECRET: "secret-database",
      LC_OPENAI_API_KEY: "secret-locale-key",
      UNRELATED_SETTING: "not-needed",
    };
    const sanitized = sanitizeEditorialRenderSidecarEnvironment(
      source,
      "win32",
    );

    expect(sanitized).toEqual({
      SystemRoot: "C:\\Windows",
      PATH: "C:\\Windows\\System32",
      TEMP: "C:\\Temp",
      ELECTRON_RUN_AS_NODE: "1",
    });
    expect(JSON.stringify(sanitized)).not.toMatch(
      /secret|NODE_OPTIONS|NODE_PATH|API_KEY|TOKEN/,
    );
    expect(sanitizeEditorialRenderSidecarEnvironment({
      PATH: "/usr/bin",
      LANG: "en_US.UTF-8",
      LC_ALL: "C",
      LC_SERVICE_TOKEN: "secret-token",
      OPENAI_API_KEY: "secret-openai",
      NODE_OPTIONS: "--import attacker.mjs",
    }, "linux")).toEqual({
      PATH: "/usr/bin",
      LANG: "en_US.UTF-8",
      LC_ALL: "C",
      ELECTRON_RUN_AS_NODE: "1",
    });
  });

  it("forks without inherited execArgv hooks and with only the sanitized environment", async () => {
    const root = await fs.mkdtemp(path.join(
      os.tmpdir(),
      "clipiq-render-sidecar-fork-",
    ));
    const entryPath = path.join(root, "inspect-child.cjs");
    const cleanupPath = path.join(root, "child-cleanup.txt");
    await fs.writeFile(entryPath, [
      '"use strict";',
      'const fs = require("node:fs");',
      'process.on("message", (message) => {',
      '  if (message.type === "init") {',
      "    process.send({",
      `      schemaVersion: ${JSON.stringify(
        EDITORIAL_LOCAL_RENDER_SIDECAR_PROTOCOL,
      )},`,
      '      type: "ready",',
      "    });",
      '  } else if (message.type === "request") {',
      "    process.send({",
      `      schemaVersion: ${JSON.stringify(
        EDITORIAL_LOCAL_RENDER_SIDECAR_PROTOCOL,
      )},`,
      '      type: "response",',
      "      requestId: message.requestId,",
      "      ok: true,",
      "      result: {",
      "        execArgv: process.execArgv,",
      "        environmentKeys: Object.keys(process.env).sort(),",
      "      },",
      "    });",
      '  } else if (message.type === "close") {',
      `    fs.writeFileSync(${JSON.stringify(cleanupPath)}, "closed");`,
      "    setTimeout(() => {",
      "      if (process.connected) process.disconnect();",
      "    }, 50);",
      "  }",
      "});",
      "",
    ].join("\n"), "utf8");
    const originalExecArgv = [...process.execArgv];
    process.execArgv.push("--trace-warnings");
    let client: ReturnType<typeof createEditorialLocalRenderSidecarClient>
      | undefined;
    try {
      client = createEditorialLocalRenderSidecarClient({
        ...clientOptions(() => {
          throw new Error("default child factory should be used");
        }),
        childFactory: undefined,
        entryPath,
        initializationTimeoutMs: 5_000,
      });
      await client.ready();
      const result = await client.adapter.preflight({
        plan: {} as any,
        expectedPlan: {} as any,
        requiredSources: [],
        sourceBindings: {},
        quality: "proxy",
        subtitleMode: "external",
      }) as unknown as {
        execArgv: string[];
        environmentKeys: string[];
      };
      expect(result.execArgv).toEqual([]);
      const allowed = process.platform === "win32"
        ? new Set([
          "COMSPEC",
          "ELECTRON_RUN_AS_NODE",
          "HOMEDRIVE",
          "HOMEPATH",
          "LOGONSERVER",
          "PATH",
          "PATHEXT",
          "Path",
          "SYSTEMDRIVE",
          "SYSTEMROOT",
          "SystemRoot",
          "TEMP",
          "TMP",
          "USERDOMAIN",
          "USERNAME",
          "USERPROFILE",
          "WINDIR",
        ])
        : new Set([
          "ELECTRON_RUN_AS_NODE",
          "LANG",
          "PATH",
          "TEMP",
          "TMP",
          "TMPDIR",
        ]);
      expect(result.environmentKeys.filter((key) =>
        !allowed.has(key) && !(
          process.platform !== "win32"
          && key.startsWith("LC_")
        ))).toEqual([]);
      await client.close();
      client = undefined;
      expect(await fs.readFile(cleanupPath, "utf8")).toBe("closed");
    } finally {
      process.execArgv.splice(
        0,
        process.execArgv.length,
        ...originalExecArgv,
      );
      await client?.close();
      await fs.rm(root, { recursive: true, force: true });
    }
  });

  it("starts the production sidecar entry and reads a real Ed25519 key in the child", async () => {
    const root = await fs.mkdtemp(path.join(
      os.tmpdir(),
      "clipiq-render-sidecar-entry-",
    ));
    const keys = generateKeyPairSync("ed25519");
    const keyPath = path.join(root, "render-private-key.pem");
    const outputRoot = path.join(root, "output");
    const cacheRoot = path.join(root, "cache");
    const ledgerRoot = path.join(root, "ledger");
    const ffmpegPath = path.join(root, "bin", "ffmpeg");
    const ffprobePath = path.join(root, "bin", "ffprobe");
    const signingKeyId = "sidecar-entry-key";
    const configurationSha256 =
      editorialLocalRenderAdapterConfigurationDigest({
        ffmpegPath,
        ffprobePath,
        outputRoot,
        cacheRoot,
        signingKeyId,
        ledgerIdentity: editorialLocalRenderFileLedgerIdentity(ledgerRoot),
      });
    const preimage: EditorialLocalRenderRuntimeDescriptorPreimage = {
      version: 1,
      ffmpegPath,
      ffprobePath,
      outputRoot,
      cacheRoot,
      ledgerRoot,
      signingKeyId,
      executorIdentity: {
        executorId: "clipiq-sidecar-entry-smoke",
        executorVersion: "1.0.0",
        buildSha256: "a".repeat(64),
        configurationSha256,
      },
    };
    const descriptor = {
      ...preimage,
      digest: digestEditorialLocalRenderRuntimeDescriptor(preimage),
    };
    await fs.writeFile(
      keyPath,
      keys.privateKey.export({
        type: "pkcs8",
        format: "pem",
      }),
      { mode: 0o600 },
    );
    await fs.chmod(keyPath, 0o600);
    let client: ReturnType<typeof createEditorialLocalRenderSidecarClient>
      | undefined;
    try {
      client = createEditorialLocalRenderSidecarClient({
        descriptor,
        signingPrivateKeyPath: keyPath,
        trustedPublicKeys: [{
          keyId: signingKeyId,
          executor: descriptor.executorIdentity,
          publicKey: keys.publicKey.export({
            type: "spki",
            format: "pem",
          }).toString(),
        }],
        initializationTimeoutMs: 15_000,
      });
      await expect(client.ready()).resolves.toBeUndefined();
    } finally {
      await client?.close();
      await fs.rm(root, { recursive: true, force: true });
    }
  });
});
