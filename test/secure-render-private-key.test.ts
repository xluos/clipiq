import {
  createPublicKey,
  generateKeyPairSync,
  type KeyObject,
} from "node:crypto";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import {
  readSecureReviewerPrivateKey,
  readSecureRenderPrivateKey,
  SECURE_RENDER_PRIVATE_KEY_MAX_BYTES,
  type SecureRenderPrivateKeyReadOptions,
} from "../electron/editorial/secure-render-private-key";

type Ed25519Pair = {
  publicKey: KeyObject;
  privateKey: KeyObject;
};

function publicDer(key: KeyObject): Buffer {
  return createPublicKey(key).export({
    type: "spki",
    format: "der",
  });
}

function privatePem(pair: Ed25519Pair): Buffer {
  return Buffer.from(pair.privateKey.export({
    type: "pkcs8",
    format: "pem",
  }));
}

function privateDer(pair: Ed25519Pair): Buffer {
  return Buffer.from(pair.privateKey.export({
    type: "pkcs8",
    format: "der",
  }));
}

function symlinkUnavailable(error: unknown): boolean {
  return Boolean(
    error
    && typeof error === "object"
    && "code" in error
    && ["EPERM", "EACCES", "ENOSYS", "UNKNOWN"].includes(
      String(error.code),
    ),
  );
}

function hardLinkUnavailable(error: unknown): boolean {
  return Boolean(
    error
    && typeof error === "object"
    && "code" in error
    && [
      "EPERM",
      "EACCES",
      "EINVAL",
      "ENOSYS",
      "ENOTSUP",
      "EOPNOTSUPP",
      "EXDEV",
      "UNKNOWN",
    ].includes(String(error.code)),
  );
}

describe("secure render private key reader", () => {
  let root = "";
  let keyDirectory = "";

  beforeEach(async () => {
    const realTemporaryRoot = await fs.realpath(os.tmpdir());
    root = await fs.mkdtemp(path.join(
      realTemporaryRoot,
      "clipiq-secure-render-key-",
    ));
    keyDirectory = path.join(root, "keys");
    await fs.mkdir(keyDirectory);
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    if (root) await fs.rm(root, { recursive: true, force: true });
  });

  async function writeKey(
    name: string,
    bytes: Uint8Array,
  ): Promise<string> {
    const keyPath = path.join(keyDirectory, name);
    await fs.writeFile(keyPath, bytes, { mode: 0o600 });
    if (process.platform !== "win32") await fs.chmod(keyPath, 0o600);
    return keyPath;
  }

  it("imports exact Ed25519 PKCS#8 PEM and DER files", async () => {
    const pair = generateKeyPairSync("ed25519");
    const pemPath = await writeKey("render.pem", privatePem(pair));
    const derPath = await writeKey("render.der", privateDer(pair));

    const [pemKey, derKey] = await Promise.all([
      readSecureRenderPrivateKey(pemPath),
      readSecureRenderPrivateKey(derPath),
    ]);

    expect(pemKey.type).toBe("private");
    expect(pemKey.asymmetricKeyType).toBe("ed25519");
    expect(derKey.type).toBe("private");
    expect(derKey.asymmetricKeyType).toBe("ed25519");
    expect(publicDer(pemKey)).toEqual(publicDer(pair.privateKey));
    expect(publicDer(derKey)).toEqual(publicDer(pair.privateKey));
  });

  it("rejects empty, oversized, public, non-Ed25519, and malformed key material without echoing it", async () => {
    const ed25519 = generateKeyPairSync("ed25519");
    const rsa = generateKeyPairSync("rsa", { modulusLength: 2048 });
    const malformedMarker = "TOP-SECRET-INVALID-KEY-MATERIAL";
    const fixtures = [
      {
        path: await writeKey("empty.pem", Buffer.alloc(0)),
        pattern: /non-empty/,
      },
      {
        path: await writeKey(
          "oversized.pem",
          Buffer.alloc(SECURE_RENDER_PRIVATE_KEY_MAX_BYTES + 1, 0x41),
        ),
        pattern: /64 KiB/,
      },
      {
        path: await writeKey(
          "public.pem",
          Buffer.from(ed25519.publicKey.export({
            type: "spki",
            format: "pem",
          })),
        ),
        pattern: /Ed25519 PKCS#8/,
      },
      {
        path: await writeKey(
          "rsa.pem",
          Buffer.from(rsa.privateKey.export({
            type: "pkcs8",
            format: "pem",
          })),
        ),
        pattern: /Ed25519 PKCS#8/,
      },
      {
        path: await writeKey(
          "malformed.pem",
          Buffer.from(malformedMarker, "utf8"),
        ),
        pattern: /Ed25519 PKCS#8/,
      },
    ];

    for (const fixture of fixtures) {
      let caught: unknown;
      try {
        await readSecureRenderPrivateKey(fixture.path);
      } catch (error) {
        caught = error;
      }
      expect(caught).toBeInstanceOf(Error);
      expect((caught as Error).message).toMatch(fixture.pattern);
      expect((caught as Error).message).not.toContain(malformedMarker);
      expect((caught as Error).message).not.toContain("PRIVATE KEY-----");
    }
  });

  it("requires normalized absolute non-root paths and ordinary final files", async () => {
    const pair = generateKeyPairSync("ed25519");
    const keyPath = await writeKey("path.pem", privatePem(pair));
    const nonNormalized = [
      keyDirectory,
      "nested",
      "..",
      path.basename(keyPath),
    ].join(path.sep);

    await expect(readSecureRenderPrivateKey(
      "relative-render-key.pem",
    )).rejects.toThrow(/absolute path/);
    await expect(readSecureRenderPrivateKey(
      nonNormalized,
    )).rejects.toThrow(/normalized/);
    await expect(readSecureRenderPrivateKey(
      path.parse(keyPath).root,
    )).rejects.toThrow(/filesystem root/);
    await expect(readSecureRenderPrivateKey(
      keyDirectory,
    )).rejects.toThrow(/ordinary file/);
  });

  it("rejects final-component and parent symlinks when the platform can create them", async () => {
    const pair = generateKeyPairSync("ed25519");
    const targetDirectory = path.join(root, "targets");
    await fs.mkdir(targetDirectory);
    const targetPath = path.join(targetDirectory, "target.pem");
    await fs.writeFile(targetPath, privatePem(pair), { mode: 0o600 });
    if (process.platform !== "win32") await fs.chmod(targetPath, 0o600);

    const finalLink = path.join(keyDirectory, "final-link.pem");
    try {
      await fs.symlink(targetPath, finalLink, "file");
    } catch (error) {
      if (symlinkUnavailable(error)) return;
      throw error;
    }
    await expect(readSecureRenderPrivateKey(finalLink))
      .rejects.toThrow(/ordinary file/);

    const parentLink = path.join(root, "linked-parent");
    try {
      await fs.symlink(
        targetDirectory,
        parentLink,
        process.platform === "win32" ? "junction" : "dir",
      );
    } catch (error) {
      if (symlinkUnavailable(error)) return;
      throw error;
    }
    await expect(readSecureRenderPrivateKey(
      path.join(parentLink, "target.pem"),
    )).rejects.toThrow(/parent.*ordinary directory/);
  });

  it("validates forbidden roots as pinned ordinary directories and rejects lexical or real containment", async () => {
    const pair = generateKeyPairSync("ed25519");
    const controlledRoot = path.join(root, "controlled-output");
    await fs.mkdir(controlledRoot);
    const controlledKey = path.join(controlledRoot, "render.pem");
    await fs.writeFile(controlledKey, privatePem(pair), { mode: 0o600 });
    if (process.platform !== "win32") {
      await fs.chmod(controlledKey, 0o600);
    }

    await expect(readSecureRenderPrivateKey(controlledKey, {
      forbiddenRoots: [controlledRoot],
    })).rejects.toThrow(/outside every controlled writable root/);

    const missingRoot = path.join(root, "missing-root");
    const ordinaryKey = await writeKey("outside.pem", privatePem(pair));
    await expect(readSecureRenderPrivateKey(ordinaryKey, {
      forbiddenRoots: [missingRoot],
    })).rejects.toThrow(/forbidden root.*ordinary directory/);

    const rootFile = path.join(root, "not-a-root.txt");
    await fs.writeFile(rootFile, "not a directory");
    await expect(readSecureRenderPrivateKey(ordinaryKey, {
      forbiddenRoots: [rootFile],
    })).rejects.toThrow(/forbidden root.*ordinary directory/);
  });

  it("rejects realpath containment when a forbidden root has an aliased parent", async () => {
    const pair = generateKeyPairSync("ed25519");
    const actualParent = path.join(root, "actual-controlled-parent");
    const controlledRoot = path.join(actualParent, "controlled");
    await fs.mkdir(controlledRoot, { recursive: true });
    const keyPath = path.join(controlledRoot, "render.pem");
    await fs.writeFile(keyPath, privatePem(pair), { mode: 0o600 });
    if (process.platform !== "win32") await fs.chmod(keyPath, 0o600);

    const aliasedParent = path.join(root, "aliased-controlled-parent");
    try {
      await fs.symlink(
        actualParent,
        aliasedParent,
        process.platform === "win32" ? "junction" : "dir",
      );
    } catch (error) {
      if (symlinkUnavailable(error)) return;
      throw error;
    }
    const aliasedRoot = path.join(aliasedParent, "controlled");

    await expect(readSecureRenderPrivateKey(keyPath, {
      forbiddenRoots: [aliasedRoot],
    })).rejects.toThrow(/outside every controlled writable root/);
  });

  it("fails closed when the final file or a parent is swapped after initial inspection", async () => {
    const original = generateKeyPairSync("ed25519");
    const replacement = generateKeyPairSync("ed25519");
    const fileSwapPath = await writeKey(
      "file-swap.pem",
      privatePem(original),
    );
    const originalPath = path.join(keyDirectory, "file-swap-original.pem");

    await expect(readSecureRenderPrivateKey(fileSwapPath, {
      testHooks: {
        afterInitialInspection: async () => {
          await fs.rename(fileSwapPath, originalPath);
          await fs.writeFile(fileSwapPath, privatePem(replacement), {
            mode: 0o600,
          });
          if (process.platform !== "win32") {
            await fs.chmod(fileSwapPath, 0o600);
          }
        },
      },
    })).rejects.toThrow(/changed|identity/);

    const parentToSwap = path.join(root, "parent-to-swap");
    await fs.mkdir(parentToSwap);
    const parentKey = path.join(parentToSwap, "render.pem");
    await fs.writeFile(parentKey, privatePem(original), { mode: 0o600 });
    if (process.platform !== "win32") await fs.chmod(parentKey, 0o600);
    const movedParent = path.join(root, "parent-before-swap");

    await expect(readSecureRenderPrivateKey(parentKey, {
      testHooks: {
        afterInitialInspection: async () => {
          await fs.rename(parentToSwap, movedParent);
          await fs.mkdir(parentToSwap);
          await fs.writeFile(parentKey, privatePem(original), {
            mode: 0o600,
          });
          if (process.platform !== "win32") {
            await fs.chmod(parentKey, 0o600);
          }
        },
      },
    })).rejects.toThrow(/changed|identity/);
  });

  it("detects in-place mutation after open and before positional read completes", async () => {
    const original = generateKeyPairSync("ed25519");
    const replacement = generateKeyPairSync("ed25519");
    const keyPath = await writeKey(
      "open-mutation.pem",
      privateDer(original),
    );
    const replacementBytes = privateDer(replacement);

    await expect(readSecureRenderPrivateKey(keyPath, {
      testHooks: {
        afterOpen: async () => {
          await fs.writeFile(keyPath, replacementBytes, { mode: 0o600 });
          if (process.platform !== "win32") {
            await fs.chmod(keyPath, 0o600);
          }
        },
      },
    })).rejects.toThrow(/changed|identity/);
  });

  it("rejects option, array, and hook accessors, prototypes, symbols, sparse fields, and unknown fields without invoking getters", async () => {
    const pair = generateKeyPairSync("ed25519");
    const keyPath = await writeKey("strict-options.pem", privatePem(pair));
    let getterCalls = 0;

    const accessorOptions: Record<string, unknown> = {};
    Object.defineProperty(accessorOptions, "forbiddenRoots", {
      enumerable: true,
      get() {
        getterCalls += 1;
        return [];
      },
    });

    const accessorArray = [keyDirectory];
    Object.defineProperty(accessorArray, "0", {
      enumerable: true,
      get() {
        getterCalls += 1;
        return keyDirectory;
      },
    });

    const accessorHooks: Record<string, unknown> = {};
    Object.defineProperty(accessorHooks, "afterOpen", {
      enumerable: true,
      get() {
        getterCalls += 1;
        return () => undefined;
      },
    });

    const symbolOptions = {
      [Symbol("secret")]: true,
    };
    const sparseRoots = new Array<string>(1);
    const inherited = Object.assign(
      Object.create({ inherited: true }),
      { forbiddenRoots: [] },
    );

    const invalidOptions: unknown[] = [
      accessorOptions,
      { forbiddenRoots: accessorArray },
      { testHooks: accessorHooks },
      symbolOptions,
      { forbiddenRoots: sparseRoots },
      inherited,
      { forbiddenRoots: [], unknown: true },
      { forbiddenRoots: Object.assign([], { extra: true }) },
    ];
    for (const invalid of invalidOptions) {
      await expect(readSecureRenderPrivateKey(
        keyPath,
        invalid as SecureRenderPrivateKeyReadOptions,
      )).rejects.toThrow();
    }
    expect(getterCalls).toBe(0);
  });

  it("captures hooks and root arrays before the first filesystem await", async () => {
    const pair = generateKeyPairSync("ed25519");
    const keyPath = await writeKey("capture.pem", privatePem(pair));
    const firstHook = vi.fn();
    const lateHook = vi.fn();
    const roots: string[] = [];
    const options: {
      forbiddenRoots: string[];
      testHooks: { afterInitialInspection: () => void };
    } = {
      forbiddenRoots: roots,
      testHooks: { afterInitialInspection: firstHook },
    };

    const pending = readSecureRenderPrivateKey(keyPath, options);
    roots.push(keyDirectory);
    options.testHooks.afterInitialInspection = lateHook;
    const key = await pending;

    expect(key.asymmetricKeyType).toBe("ed25519");
    expect(firstHook).toHaveBeenCalledOnce();
    expect(lateHook).not.toHaveBeenCalled();
  });

  it.runIf(process.platform !== "win32")(
    "rejects Unix group/other-readable private key modes",
    async () => {
      const pair = generateKeyPairSync("ed25519");
      const keyPath = await writeKey(
        "permissive.pem",
        privatePem(pair),
      );
      await fs.chmod(keyPath, 0o644);

      await expect(readSecureRenderPrivateKey(keyPath))
        .rejects.toThrow(/permissions/);
    },
  );

  it.runIf(process.platform !== "win32")(
    "requires exact 0600 for reviewer keys without weakening render-key compatibility",
    async () => {
      const pair = generateKeyPairSync("ed25519");
      const reviewerPath = await writeKey(
        "reviewer.pem",
        privatePem(pair),
      );

      await expect(readSecureReviewerPrivateKey(reviewerPath))
        .resolves.toMatchObject({
          type: "private",
          asymmetricKeyType: "ed25519",
        });

      await fs.chmod(reviewerPath, 0o400);
      await expect(readSecureReviewerPrivateKey(reviewerPath))
        .rejects.toThrow(/exactly 0600/);
      await expect(readSecureRenderPrivateKey(reviewerPath))
        .resolves.toMatchObject({
          asymmetricKeyType: "ed25519",
        });

      await fs.chmod(reviewerPath, 0o640);
      await expect(readSecureReviewerPrivateKey(reviewerPath))
        .rejects.toThrow(/exactly 0600/);
      await expect(readSecureRenderPrivateKey(reviewerPath))
        .rejects.toThrow(/permissions/);
    },
  );

  it("requires reviewer keys to have one hard link without changing render-key compatibility", async () => {
    const pair = generateKeyPairSync("ed25519");
    const reviewerPath = await writeKey(
      "reviewer-hard-linked.pem",
      privatePem(pair),
    );
    const aliasPath = path.join(
      keyDirectory,
      "reviewer-hard-linked-alias.pem",
    );
    try {
      await fs.link(reviewerPath, aliasPath);
    } catch (error) {
      if (hardLinkUnavailable(error)) return;
      throw error;
    }

    await expect(readSecureReviewerPrivateKey(reviewerPath))
      .rejects.toThrow(/exactly one hard link/);
    await expect(readSecureRenderPrivateKey(reviewerPath))
      .resolves.toMatchObject({
        type: "private",
        asymmetricKeyType: "ed25519",
      });
  });

  it("rejects reviewer hard links created after initial inspection or open", async () => {
    const pair = generateKeyPairSync("ed25519");
    const probePath = await writeKey(
      "hard-link-probe.pem",
      privatePem(pair),
    );
    const probeAliasPath = path.join(
      keyDirectory,
      "hard-link-probe-alias.pem",
    );
    try {
      await fs.link(probePath, probeAliasPath);
      await fs.unlink(probeAliasPath);
    } catch (error) {
      if (hardLinkUnavailable(error)) return;
      throw error;
    }

    for (const phase of ["afterInitialInspection", "afterOpen"] as const) {
      const reviewerPath = await writeKey(
        `reviewer-hard-link-race-${phase}.pem`,
        privatePem(pair),
      );
      const aliasPath = path.join(
        keyDirectory,
        `reviewer-hard-link-race-${phase}-alias.pem`,
      );
      const createAlias = async (): Promise<void> => {
        await fs.link(reviewerPath, aliasPath);
      };
      const testHooks = phase === "afterInitialInspection"
        ? { afterInitialInspection: createAlias }
        : { afterOpen: createAlias };

      await expect(readSecureReviewerPrivateKey(reviewerPath, {
        testHooks,
      })).rejects.toThrow(/hard link|changed|identity/);
    }
  });

  it("applies forbidden-root and ordinary-file checks to reviewer keys", async () => {
    const pair = generateKeyPairSync("ed25519");
    const reviewerPath = await writeKey(
      "reviewer-forbidden.pem",
      privatePem(pair),
    );

    await expect(readSecureReviewerPrivateKey(reviewerPath, {
      forbiddenRoots: [keyDirectory],
    })).rejects.toThrow(/outside every controlled writable root/);
    await expect(readSecureReviewerPrivateKey(keyDirectory))
      .rejects.toThrow(/ordinary file/);
  });
});
