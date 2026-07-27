import {
  type KeyObject,
  generateKeyPairSync,
} from "node:crypto";
import os from "node:os";
import path from "node:path";
import { promises as fs } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  assertEditorialLocalRenderRuntimeEnvironment,
  createEditorialLocalRenderRuntime,
  digestEditorialLocalRenderRuntimeDescriptor,
  loadEditorialLocalRenderRuntimeDescriptor,
  type EditorialLocalRenderRuntimeDescriptorPreimage,
} from "../electron/editorial/editorial-local-render-runtime";
import {
  editorialLocalRenderAdapterConfigurationDigest,
  editorialLocalRenderFileLedgerIdentity,
} from "../electron/editorial/editorial-local-render-adapter";

function fixturePreimage(
  suffix = "primary",
): EditorialLocalRenderRuntimeDescriptorPreimage {
  const root = path.normalize(path.join(
    os.tmpdir(),
    `clipiq-render-runtime-${suffix}`,
  ));
  const ffmpegPath = path.normalize(path.join(root, "bin", "ffmpeg.exe"));
  const ffprobePath = path.normalize(path.join(root, "bin", "ffprobe.exe"));
  const outputRoot = path.normalize(path.join(root, "output"));
  const cacheRoot = path.normalize(path.join(root, "cache"));
  const ledgerRoot = path.normalize(path.join(root, "ledger"));
  const signingKeyId = "render-key-1";
  const configurationSha256 =
    editorialLocalRenderAdapterConfigurationDigest({
      ffmpegPath,
      ffprobePath,
      outputRoot,
      cacheRoot,
      signingKeyId,
      ledgerIdentity: editorialLocalRenderFileLedgerIdentity(ledgerRoot),
    });
  return {
    version: 1,
    ffmpegPath,
    ffprobePath,
    outputRoot,
    cacheRoot,
    ledgerRoot,
    signingKeyId,
    executorIdentity: {
      executorId: "clipiq-local-renderer",
      executorVersion: "1.0.0",
      buildSha256: "a".repeat(64),
      configurationSha256,
    },
  };
}

function descriptor(
  preimage = fixturePreimage(),
) {
  return {
    ...preimage,
    digest: digestEditorialLocalRenderRuntimeDescriptor(preimage),
  };
}

function publicPem(
  key: KeyObject,
): string {
  return key.export({
    type: "spki",
    format: "pem",
  }).toString();
}

describe("editorial local render runtime", () => {
  it("binds a secret-free descriptor to the trusted signing key before creating the adapter", () => {
    const keys = generateKeyPairSync("ed25519");
    const value = descriptor();

    const runtime = createEditorialLocalRenderRuntime({
      descriptor: value,
      signingPrivateKey: keys.privateKey,
      trustedPublicKeys: [{
        keyId: value.signingKeyId,
        executor: value.executorIdentity,
        publicKey: publicPem(keys.publicKey),
      }],
    });

    expect(runtime.descriptor).toEqual(value);
    expect(Object.isFrozen(runtime)).toBe(true);
    expect(Object.isFrozen(runtime.descriptor)).toBe(true);
    expect(Object.isFrozen(runtime.descriptor.executorIdentity)).toBe(true);
    expect(typeof runtime.adapter.preflight).toBe("function");
    expect(typeof runtime.adapter.render).toBe("function");
    expect(JSON.stringify(runtime)).not.toMatch(
      /PRIVATE KEY|apiKey|privateKey/,
    );
  });

  it("rejects a private key mismatch and exact executor drift before any render request", () => {
    const trusted = generateKeyPairSync("ed25519");
    const untrusted = generateKeyPairSync("ed25519");
    const value = descriptor(fixturePreimage("mismatch"));

    expect(() => createEditorialLocalRenderRuntime({
      descriptor: value,
      signingPrivateKey: untrusted.privateKey,
      trustedPublicKeys: [{
        keyId: value.signingKeyId,
        executor: value.executorIdentity,
        publicKey: publicPem(trusted.publicKey),
      }],
    })).toThrow(/does not match the out-of-band trusted public key/);

    expect(() => createEditorialLocalRenderRuntime({
      descriptor: value,
      signingPrivateKey: trusted.privateKey,
      trustedPublicKeys: [{
        keyId: value.signingKeyId,
        executor: {
          ...value.executorIdentity,
          buildSha256: "b".repeat(64),
        },
        publicKey: publicPem(trusted.publicKey),
      }],
    })).toThrow(/does not bind the runtime executor identity/);
  });

  it("does not delegate active crypto option objects or private PEM buffers to public-key parsing", () => {
    const keys = generateKeyPairSync("ed25519");
    const value = descriptor(fixturePreimage("crypto-shapes"));
    let keyGetterCalls = 0;
    const activeKey = {
      get key() {
        keyGetterCalls += 1;
        return keys.privateKey;
      },
    };
    expect(() => createEditorialLocalRenderRuntime({
      descriptor: value,
      signingPrivateKey: activeKey as never,
      trustedPublicKeys: [{
        keyId: value.signingKeyId,
        executor: value.executorIdentity,
        publicKey: publicPem(keys.publicKey),
      }],
    })).toThrow(/signingPrivateKey must be an Ed25519 private key/);
    expect(keyGetterCalls).toBe(0);

    const privatePem = keys.privateKey.export({
      type: "pkcs8",
      format: "pem",
    });
    expect(() => createEditorialLocalRenderRuntime({
      descriptor: value,
      signingPrivateKey: keys.privateKey,
      trustedPublicKeys: [{
        keyId: value.signingKeyId,
        executor: value.executorIdentity,
        publicKey: Buffer.from(privatePem),
      }],
    })).toThrow(/must be an Ed25519 public key/);
  });

  it("requires the signing keyId to exist uniquely in the trust store", () => {
    const keys = generateKeyPairSync("ed25519");
    const value = descriptor(fixturePreimage("key-id"));

    expect(() => createEditorialLocalRenderRuntime({
      descriptor: value,
      signingPrivateKey: keys.privateKey,
      trustedPublicKeys: [{
        keyId: "other-key",
        executor: value.executorIdentity,
        publicKey: publicPem(keys.publicKey),
      }],
    })).toThrow(/keyId is not present/);

    expect(() => createEditorialLocalRenderRuntime({
      descriptor: value,
      signingPrivateKey: keys.privateKey,
      trustedPublicKeys: [
        {
          keyId: value.signingKeyId,
          executor: value.executorIdentity,
          publicKey: publicPem(keys.publicKey),
        },
        {
          keyId: value.signingKeyId,
          executor: value.executorIdentity,
          publicKey: publicPem(keys.publicKey),
        },
      ],
    })).toThrow(/duplicate keyId/);
  });

  it("rejects active trust-store array elements without invoking them", () => {
    const keys = generateKeyPairSync("ed25519");
    const value = descriptor(fixturePreimage("trust-accessor"));
    let getterCalls = 0;
    const trustedPublicKeys: unknown[] = [];
    Object.defineProperty(trustedPublicKeys, "0", {
      enumerable: true,
      get() {
        getterCalls += 1;
        return {
          keyId: value.signingKeyId,
          executor: value.executorIdentity,
          publicKey: publicPem(keys.publicKey),
        };
      },
    });
    Object.defineProperty(trustedPublicKeys, "length", {
      value: 1,
    });

    expect(() => createEditorialLocalRenderRuntime({
      descriptor: value,
      signingPrivateKey: keys.privateKey,
      trustedPublicKeys:
        trustedPublicKeys as never,
    })).toThrow(/non-empty dense array/);
    expect(getterCalls).toBe(0);
  });

  it("rejects descriptor digest, renderer configuration, root, and secret-field drift", () => {
    const value = descriptor(fixturePreimage("descriptor-attacks"));

    expect(() => loadEditorialLocalRenderRuntimeDescriptor({
      ...value,
      digest: "0".repeat(64),
    })).toThrow(/digest does not match/);
    expect(() => loadEditorialLocalRenderRuntimeDescriptor({
      ...value,
      apiKey: "must-not-be-accepted",
    })).toThrow(/unknown field: apiKey/);
    expect(() => loadEditorialLocalRenderRuntimeDescriptor({
      ...value,
      endpoint: "https://remote.invalid/v1",
    })).toThrow(/unknown field: endpoint/);
    expect(() => loadEditorialLocalRenderRuntimeDescriptor({
      ...value,
      executorIdentity: {
        ...value.executorIdentity,
        configurationSha256: "f".repeat(64),
      },
    })).toThrow(/does not bind the local renderer configuration/);
    expect(() => loadEditorialLocalRenderRuntimeDescriptor({
      ...value,
      ledgerRoot: value.outputRoot,
    })).toThrow(/must be disjoint controlled roots/);
  });

  it("preflights ordinary binaries and distinct writable roots before model execution", async () => {
    const root = await fs.mkdtemp(path.join(
      await fs.realpath(os.tmpdir()),
      "clipiq-render-runtime-preflight-",
    ));
    try {
      const binaryRoot = path.join(root, "bin");
      const outputRoot = path.join(root, "output");
      const cacheRoot = path.join(root, "cache");
      const ledgerRoot = path.join(root, "ledger");
      await Promise.all([
        fs.mkdir(binaryRoot),
        fs.mkdir(outputRoot),
        fs.mkdir(cacheRoot),
        fs.mkdir(ledgerRoot),
      ]);
      const ffmpegPath = path.join(binaryRoot, "ffmpeg.exe");
      const ffprobePath = path.join(binaryRoot, "ffprobe.exe");
      await Promise.all([
        fs.writeFile(ffmpegPath, "ffmpeg"),
        fs.writeFile(ffprobePath, "ffprobe"),
      ]);
      const preimage = fixturePreimage("preflight");
      preimage.ffmpegPath = ffmpegPath;
      preimage.ffprobePath = ffprobePath;
      preimage.outputRoot = outputRoot;
      preimage.cacheRoot = cacheRoot;
      preimage.ledgerRoot = ledgerRoot;
      preimage.executorIdentity.configurationSha256 =
        editorialLocalRenderAdapterConfigurationDigest({
          ffmpegPath,
          ffprobePath,
          outputRoot,
          cacheRoot,
          signingKeyId: preimage.signingKeyId,
          ledgerIdentity:
            editorialLocalRenderFileLedgerIdentity(ledgerRoot),
        });
      const value = descriptor(preimage);

      await expect(
        assertEditorialLocalRenderRuntimeEnvironment(value),
      ).resolves.toBeUndefined();

      const nestedBinary = path.join(outputRoot, "ffmpeg.exe");
      const nested = {
        ...preimage,
        ffmpegPath: nestedBinary,
        executorIdentity: {
          ...preimage.executorIdentity,
          configurationSha256:
            editorialLocalRenderAdapterConfigurationDigest({
              ffmpegPath: nestedBinary,
              ffprobePath,
              outputRoot,
              cacheRoot,
              signingKeyId: preimage.signingKeyId,
              ledgerIdentity:
                editorialLocalRenderFileLedgerIdentity(ledgerRoot),
            }),
        },
      };
      expect(() =>
        digestEditorialLocalRenderRuntimeDescriptor(nested)
      ).toThrow(/ffmpegPath must remain outside writable outputRoot/);
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  });

  it("rejects accessors, symbols, non-ordinary prototypes, and unnormalized paths without invoking getters", () => {
    const value = descriptor(fixturePreimage("data-shapes"));
    let getterCalls = 0;
    const accessor = { ...value };
    Object.defineProperty(accessor, "digest", {
      enumerable: true,
      get() {
        getterCalls += 1;
        return value.digest;
      },
    });
    expect(() => loadEditorialLocalRenderRuntimeDescriptor(accessor))
      .toThrow(/digest must be an enumerable data field/);
    expect(getterCalls).toBe(0);

    const symbol = { ...value };
    Object.defineProperty(symbol, Symbol("secret"), {
      enumerable: true,
      value: "secret",
    });
    expect(() => loadEditorialLocalRenderRuntimeDescriptor(symbol))
      .toThrow(/symbol fields/);

    expect(() => loadEditorialLocalRenderRuntimeDescriptor(
      Object.assign(Object.create(null), value),
    )).toThrow(/ordinary plain object/);

    expect(() => loadEditorialLocalRenderRuntimeDescriptor({
      ...value,
      outputRoot:
        `${value.outputRoot}${path.sep}..${path.sep}output`,
    })).toThrow(/already be a normalized path/);
  });
});
