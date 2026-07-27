import {
  createHash,
  createPublicKey,
  generateKeyPairSync,
  verify as verifySignature,
} from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  canonicalRenderAttestationJson,
  createRenderAttestationRequest,
  digestRenderAttestationRequest,
  digestRenderAttestationReceipt,
  inspectRenderAttestationRequest,
  signRenderAttestationReceipt,
  verifyRenderAttestationReceipt,
  type RenderAttestationRequest,
  type RenderAttestedOutput,
  type RenderExecutorIdentity,
  type SignedRenderAttestationReceipt,
  type TrustedRenderExecutorKey,
} from "../electron/editorial/render-attestation";

const sha = (character: string): string => character.repeat(64);

const executor: RenderExecutorIdentity = {
  executorId: "clipiq-controlled-renderer",
  executorVersion: "1.0.0+fixture",
  buildSha256: sha("a"),
  configurationSha256: sha("b"),
};

const output: RenderAttestedOutput = {
  mediaSha256: sha("c"),
  bytes: 12_345_678,
  ffprobeDigestSha256: sha("d"),
};

function requestFixture(
  overrides: Partial<RenderExecutorIdentity> = {},
): RenderAttestationRequest {
  return createRenderAttestationRequest({
    requestId: "render-request-001",
    requestedAt: "2026-07-26T01:00:00.000Z",
    executor: { ...executor, ...overrides },
    inputs: {
      plan: {
        planId: "plan-001",
        planVersion: 2,
        planSha256: sha("e"),
      },
      render: {
        rendererId: "proxy-renderer",
        rendererVersion: 10,
        renderDigestSha256: sha("f"),
        configurationSha256: sha("1"),
      },
      // createRenderAttestationRequest canonicalizes this set by sourceId.
      sources: [
        {
          sourceId: "source-b",
          mediaSha256: sha("2"),
          bytes: 2_000,
          ffprobeDigestSha256: sha("3"),
        },
        {
          sourceId: "source-a",
          mediaSha256: sha("4"),
          bytes: 1_000,
          ffprobeDigestSha256: sha("5"),
        },
      ],
    },
  });
}

function fixtureKeys() {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  return {
    privatePem: privateKey.export({
      type: "pkcs8",
      format: "pem",
    }).toString(),
    publicPem: publicKey.export({
      type: "spki",
      format: "pem",
    }).toString(),
  };
}

function signedFixture(
  privateKey: string,
  request = requestFixture(),
  keyId = "render-key-2026-01",
): SignedRenderAttestationReceipt {
  return signRenderAttestationReceipt({
    request,
    output,
    startedAt: "2026-07-26T01:00:01.000Z",
    completedAt: "2026-07-26T01:00:09.000Z",
    keyId,
    privateKey,
  });
}

function trustedFixture(
  publicKey: string,
  trustedExecutor: RenderExecutorIdentity = executor,
  keyId = "render-key-2026-01",
): TrustedRenderExecutorKey[] {
  return [{ keyId, executor: trustedExecutor, publicKey }];
}

describe("受信渲染证明", () => {
  it("canonical JSON 拒绝 sparse/undefined/cycle/prototype 碰撞并保留显式 null", () => {
    const sparse = new Array<unknown>(2);
    sparse[1] = "value";
    expect(() => canonicalRenderAttestationJson(sparse)).toThrow(
      /sparse array hole/,
    );
    expect(canonicalRenderAttestationJson([null, "value"])).toBe(
      '[null,"value"]',
    );
    expect(() => canonicalRenderAttestationJson([undefined])).toThrow(
      /不可 canonical|undefined/,
    );
    expect(() =>
      canonicalRenderAttestationJson({ value: undefined })
    ).toThrow(/undefined/);

    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    expect(() => canonicalRenderAttestationJson(cyclic)).toThrow(/循环引用/);

    const inherited = Object.create({ inherited: true }) as
      Record<string, unknown>;
    inherited.value = 1;
    expect(() => canonicalRenderAttestationJson(inherited)).toThrow(
      /不可 canonical/,
    );

    const ownProto = JSON.parse(
      '{"__proto__":{"polluted":true},"safe":1}',
    ) as Record<string, unknown>;
    expect(canonicalRenderAttestationJson(ownProto)).toBe(
      '{"__proto__":{"polluted":true},"safe":1}',
    );
    expect(canonicalRenderAttestationJson(ownProto)).not.toBe(
      canonicalRenderAttestationJson({ safe: 1 }),
    );
    expect(
      ({} as Record<string, unknown>).polluted,
    ).toBeUndefined();

    const accessor: Record<string, unknown> = {};
    Object.defineProperty(accessor, "value", {
      enumerable: true,
      get: () => {
        throw new Error("getter must not run");
      },
    });
    expect(() => canonicalRenderAttestationJson(accessor)).toThrow(
      /普通 JSON 字段/,
    );
  });

  it("对对象键和 source 输入顺序生成稳定 canonical request digest", () => {
    expect(canonicalRenderAttestationJson({
      z: 1,
      a: { y: true, x: "value" },
    })).toBe(canonicalRenderAttestationJson({
      a: { x: "value", y: true },
      z: 1,
    }));

    const left = requestFixture();
    const right = createRenderAttestationRequest({
      requestId: left.requestId,
      requestedAt: left.requestedAt,
      executor: left.executor,
      inputs: {
        plan: left.inputs.plan,
        render: left.inputs.render,
        sources: [...left.inputs.sources].reverse(),
      },
    });
    expect(left.inputs.sources.map((source) => source.sourceId)).toEqual([
      "source-a",
      "source-b",
    ]);
    expect(right.requestDigestSha256).toBe(left.requestDigestSha256);
    expect(digestRenderAttestationRequest(left)).toBe(
      left.requestDigestSha256,
    );

    const changed = structuredClone(left);
    changed.inputs.render.renderDigestSha256 = sha("6");
    expect(inspectRenderAttestationRequest(changed)).toMatchObject({
      valid: false,
      errors: expect.arrayContaining([
        expect.stringContaining("canonical request"),
      ]),
    });

    const changedSource = createRenderAttestationRequest({
      requestId: left.requestId,
      requestedAt: left.requestedAt,
      executor: left.executor,
      inputs: {
        ...left.inputs,
        sources: left.inputs.sources.map((source, index) =>
          index === 0 ? { ...source, mediaSha256: sha("7") } : source
        ),
      },
    });
    expect(changedSource.requestDigestSha256).not.toBe(
      left.requestDigestSha256,
    );
  });

  it("为 request/receipt 摘要使用不同且固定的 domain separation", () => {
    const keys = fixtureKeys();
    const request = requestFixture();
    const { requestDigestSha256: _requestDigest, ...requestPayload } =
      request;
    const requestCanonical = canonicalRenderAttestationJson(requestPayload);
    const expectedRequestDigest = createHash("sha256")
      .update("clipiq/render-attestation/request/v1\n", "utf8")
      .update(requestCanonical, "utf8")
      .digest("hex");
    const wrongDomainDigest = createHash("sha256")
      .update("clipiq/render-attestation/receipt/v1\n", "utf8")
      .update(requestCanonical, "utf8")
      .digest("hex");
    const rawDigest = createHash("sha256")
      .update(requestCanonical, "utf8")
      .digest("hex");
    expect(request.requestDigestSha256).toBe(expectedRequestDigest);
    expect(request.requestDigestSha256).not.toBe(wrongDomainDigest);
    expect(request.requestDigestSha256).not.toBe(rawDigest);

    const signed = signedFixture(keys.privatePem, request);
    const receiptCanonical = canonicalRenderAttestationJson(signed.receipt);
    expect(signed.receiptDigestSha256).toBe(
      createHash("sha256")
        .update("clipiq/render-attestation/receipt/v1\n", "utf8")
        .update(receiptCanonical, "utf8")
        .digest("hex"),
    );
    const signaturePayload = canonicalRenderAttestationJson({
      algorithm: "ed25519",
      keyId: signed.signature.keyId,
      receiptDigestSha256: signed.receiptDigestSha256,
    });
    const signatureBytes = Buffer.from(
      signed.signature.valueBase64,
      "base64",
    );
    expect(verifySignature(
      null,
      Buffer.from(
        `clipiq/render-attestation/receipt-signature/v1\n${signaturePayload}`,
        "utf8",
      ),
      createPublicKey(keys.publicPem),
      signatureBytes,
    )).toBe(true);
    expect(verifySignature(
      null,
      Buffer.from(
        `clipiq/render-attestation/request/v1\n${signaturePayload}`,
        "utf8",
      ),
      createPublicKey(keys.publicPem),
      signatureBytes,
    )).toBe(false);
  });

  it("使用加载的 Ed25519 PEM 签名，并仅通过显式受信公钥验证", () => {
    const keys = fixtureKeys();
    const request = requestFixture();
    const signed = signedFixture(keys.privatePem, request);
    const verification = verifyRenderAttestationReceipt({
      request,
      signedReceipt: signed,
      observedOutput: output,
      trustedPublicKeys: trustedFixture(keys.publicPem),
    });

    expect(verification).toMatchObject({
      valid: true,
      errors: [],
      requestDigestSha256: request.requestDigestSha256,
      receiptDigestSha256: signed.receiptDigestSha256,
      signerKeyId: "render-key-2026-01",
      executorId: executor.executorId,
      output,
    });
    expect(JSON.stringify(signed)).not.toContain("PUBLIC KEY");
    expect(JSON.stringify(signed)).not.toContain("publicKey");
  });

  it("canonical receipt 不受字段插入顺序影响", () => {
    const keys = fixtureKeys();
    const request = requestFixture();
    const signed = signedFixture(keys.privatePem, request);
    const reordered = {
      receipt: {
        completedAt: signed.receipt.completedAt,
        output: signed.receipt.output,
        executor: signed.receipt.executor,
        requestDigestSha256: signed.receipt.requestDigestSha256,
        requestId: signed.receipt.requestId,
        startedAt: signed.receipt.startedAt,
        schemaVersion: signed.receipt.schemaVersion,
      },
      signature: signed.signature,
      receiptDigestSha256: signed.receiptDigestSha256,
    };

    expect(digestRenderAttestationReceipt(reordered.receipt)).toBe(
      signed.receiptDigestSha256,
    );
    expect(verifyRenderAttestationReceipt({
      request,
      signedReceipt: reordered,
      observedOutput: output,
      trustedPublicKeys: trustedFixture(keys.publicPem),
    })).toMatchObject({ valid: true, errors: [] });
  });

  it("拒绝自签公钥注入和未受信 signer", () => {
    const trustedKeys = fixtureKeys();
    const attackerKeys = fixtureKeys();
    const request = requestFixture();
    const attackerSigned = signedFixture(
      attackerKeys.privatePem,
      request,
      "attacker-key",
    );
    const injected = structuredClone(attackerSigned) as
      SignedRenderAttestationReceipt & {
        publicKey?: string;
      };
    injected.publicKey = attackerKeys.publicPem;

    const verification = verifyRenderAttestationReceipt({
      request,
      signedReceipt: injected,
      observedOutput: output,
      trustedPublicKeys: trustedFixture(trustedKeys.publicPem),
    });
    expect(verification.valid).toBe(false);
    expect(verification.errors).toEqual(expect.arrayContaining([
      expect.stringContaining("未知字段 publicKey"),
    ]));

    expect(verifyRenderAttestationReceipt({
      request,
      signedReceipt: attackerSigned,
      observedOutput: output,
      trustedPublicKeys: trustedFixture(trustedKeys.publicPem),
    })).toMatchObject({
      valid: false,
      errors: expect.arrayContaining([
        expect.stringContaining("不在唯一受信集合"),
      ]),
    });

    const collidingKeyId = signedFixture(
      attackerKeys.privatePem,
      request,
    );
    expect(verifyRenderAttestationReceipt({
      request,
      signedReceipt: collidingKeyId,
      observedOutput: output,
      trustedPublicKeys: trustedFixture(trustedKeys.publicPem),
    })).toMatchObject({
      valid: false,
      errors: expect.arrayContaining([
        expect.stringContaining("signature 校验失败"),
      ]),
    });

    const trustedSigned = signedFixture(trustedKeys.privatePem, request);
    const renamedSigner = structuredClone(trustedSigned);
    renamedSigner.signature.keyId = "renamed-trusted-key";
    expect(verifyRenderAttestationReceipt({
      request,
      signedReceipt: renamedSigner,
      observedOutput: output,
      trustedPublicKeys: trustedFixture(
        trustedKeys.publicPem,
        executor,
        "renamed-trusted-key",
      ),
    })).toMatchObject({
      valid: false,
      errors: expect.arrayContaining([
        expect.stringContaining("signature 校验失败"),
      ]),
    });
  });

  it("拒绝被修改的 receipt、request 和实际输出身份", () => {
    const keys = fixtureKeys();
    const request = requestFixture();
    const signed = signedFixture(keys.privatePem, request);
    const trust = trustedFixture(keys.publicPem);

    const changedReceipt = structuredClone(signed);
    changedReceipt.receipt.output.mediaSha256 = sha("7");
    expect(verifyRenderAttestationReceipt({
      request,
      signedReceipt: changedReceipt,
      observedOutput: output,
      trustedPublicKeys: trust,
    })).toMatchObject({
      valid: false,
      errors: expect.arrayContaining([
        expect.stringContaining("canonical receipt"),
      ]),
    });

    const anotherRequest = createRenderAttestationRequest({
      requestId: request.requestId,
      requestedAt: request.requestedAt,
      executor: request.executor,
      inputs: {
        ...request.inputs,
        plan: { ...request.inputs.plan, planSha256: sha("8") },
      },
    });
    expect(verifyRenderAttestationReceipt({
      request: anotherRequest,
      signedReceipt: signed,
      observedOutput: output,
      trustedPublicKeys: trust,
    })).toMatchObject({
      valid: false,
      errors: expect.arrayContaining([
        expect.stringContaining("未绑定当前 request"),
      ]),
    });

    const anotherRequestId = createRenderAttestationRequest({
      requestId: "render-request-002",
      requestedAt: request.requestedAt,
      executor: request.executor,
      inputs: request.inputs,
    });
    expect(verifyRenderAttestationReceipt({
      request: anotherRequestId,
      signedReceipt: signed,
      observedOutput: output,
      trustedPublicKeys: trust,
    })).toMatchObject({
      valid: false,
      errors: expect.arrayContaining([
        expect.stringContaining("未绑定当前 request"),
      ]),
    });

    expect(verifyRenderAttestationReceipt({
      request,
      signedReceipt: signed,
      observedOutput: { ...output, bytes: output.bytes + 1 },
      trustedPublicKeys: trust,
    })).toMatchObject({
      valid: false,
      errors: expect.arrayContaining([
        expect.stringContaining("实测媒体/FFprobe"),
      ]),
    });
    expect(verifyRenderAttestationReceipt({
      request,
      signedReceipt: signed,
      observedOutput: {
        ...output,
        ffprobeDigestSha256: sha("9"),
      },
      trustedPublicKeys: trust,
    })).toMatchObject({
      valid: false,
      errors: expect.arrayContaining([
        expect.stringContaining("实测媒体/FFprobe"),
      ]),
    });
  });

  it("受信 key 必须精确授权 executor build/config 身份", () => {
    const keys = fixtureKeys();
    const request = requestFixture();
    const signed = signedFixture(keys.privatePem, request);
    const otherExecutor = {
      ...executor,
      buildSha256: sha("9"),
    };

    expect(verifyRenderAttestationReceipt({
      request,
      signedReceipt: signed,
      observedOutput: output,
      trustedPublicKeys: trustedFixture(keys.publicPem, otherExecutor),
    })).toMatchObject({
      valid: false,
      errors: expect.arrayContaining([
        expect.stringContaining("未授权当前 executor"),
      ]),
    });
  });

  it("拒绝重复 source、非 Ed25519 密钥和私钥充当信任根", () => {
    const request = requestFixture();
    expect(() =>
      createRenderAttestationRequest({
        requestId: request.requestId,
        requestedAt: request.requestedAt,
        executor: request.executor,
        inputs: {
          ...request.inputs,
          sources: [
            request.inputs.sources[0],
            request.inputs.sources[0],
          ],
        },
      })
    ).toThrow(/重复 sourceId/);

    expect(() =>
      createRenderAttestationRequest({
        requestId: request.requestId,
        requestedAt: request.requestedAt,
        executor: request.executor,
        inputs: {
          ...request.inputs,
          sources: [
            request.inputs.sources[0],
            {
              ...request.inputs.sources[0],
              sourceId: "source-alias",
            },
          ],
        },
      })
    ).toThrow(/重复声明的媒体身份/);

    expect(() =>
      createRenderAttestationRequest({
        requestId: request.requestId,
        requestedAt: request.requestedAt,
        executor: request.executor,
        inputs: {
          ...request.inputs,
          sources: [
            request.inputs.sources[0],
            {
              ...request.inputs.sources[0],
              sourceId: "source-conflict",
              bytes: request.inputs.sources[0].bytes + 1,
            },
          ],
        },
      })
    ).toThrow(/同一 mediaSha256 声明了冲突身份/);

    const rsa = generateKeyPairSync("rsa", { modulusLength: 2048 });
    expect(() =>
      signRenderAttestationReceipt({
        request,
        output,
        startedAt: "2026-07-26T01:00:01.000Z",
        completedAt: "2026-07-26T01:00:09.000Z",
        keyId: "rsa-key",
        privateKey: rsa.privateKey,
      })
    ).toThrow(/Ed25519 private key/);

    const keys = fixtureKeys();
    const signed = signedFixture(keys.privatePem, request);
    expect(verifyRenderAttestationReceipt({
      request,
      signedReceipt: signed,
      observedOutput: output,
      trustedPublicKeys: trustedFixture(keys.privatePem),
    })).toMatchObject({
      valid: false,
      errors: expect.arrayContaining([
        expect.stringContaining("不能加载 private key"),
      ]),
    });
  });

  it("拒绝时间倒序、非 canonical digest 和重复 trust keyId", () => {
    const keys = fixtureKeys();
    const request = requestFixture();
    expect(() =>
      signRenderAttestationReceipt({
        request,
        output,
        startedAt: "2026-07-26T00:59:59.000Z",
        completedAt: "2026-07-26T01:00:09.000Z",
        keyId: "render-key-2026-01",
        privateKey: keys.privatePem,
      })
    ).toThrow(/早于 request/);

    const signed = signedFixture(keys.privatePem, request);
    const duplicateTrust = trustedFixture(keys.publicPem);
    duplicateTrust.push({ ...duplicateTrust[0] });
    expect(verifyRenderAttestationReceipt({
      request,
      signedReceipt: signed,
      observedOutput: output,
      trustedPublicKeys: duplicateTrust,
    })).toMatchObject({
      valid: false,
      errors: expect.arrayContaining([
        expect.stringContaining("受信 keyId 重复"),
      ]),
    });

    const malformedRequest = structuredClone(request);
    malformedRequest.requestDigestSha256 =
      malformedRequest.requestDigestSha256.toUpperCase();
    expect(inspectRenderAttestationRequest(malformedRequest)).toMatchObject({
      valid: false,
      errors: expect.arrayContaining([
        expect.stringContaining("小写 SHA-256"),
      ]),
    });

    const sparseSources = new Array<unknown>(2);
    sparseSources[1] = request.inputs.sources[1];
    const requestWithSparseSources = {
      ...request,
      inputs: {
        ...request.inputs,
        sources: sparseSources,
      },
    };
    expect(() =>
      inspectRenderAttestationRequest(requestWithSparseSources)
    ).not.toThrow();
    expect(
      inspectRenderAttestationRequest(requestWithSparseSources),
    ).toMatchObject({
      valid: false,
      errors: expect.arrayContaining([
        expect.stringContaining("sparse array hole"),
      ]),
    });

    const inheritedTrust = Object.create({
      ...trustedFixture(keys.publicPem)[0],
    }) as TrustedRenderExecutorKey;
    expect(verifyRenderAttestationReceipt({
      request,
      signedReceipt: signed,
      observedOutput: output,
      trustedPublicKeys: [inheritedTrust],
    })).toMatchObject({
      valid: false,
      errors: expect.arrayContaining([
        expect.stringContaining("必须是普通对象"),
      ]),
    });

    const sparseTrust = new Array<TrustedRenderExecutorKey>(1);
    expect(() =>
      verifyRenderAttestationReceipt({
        request,
        signedReceipt: signed,
        observedOutput: output,
        trustedPublicKeys: sparseTrust,
      })
    ).not.toThrow();
    expect(verifyRenderAttestationReceipt({
      request,
      signedReceipt: signed,
      observedOutput: output,
      trustedPublicKeys: sparseTrust,
    })).toMatchObject({
      valid: false,
      errors: expect.arrayContaining([
        expect.stringContaining("sparse array hole"),
      ]),
    });
  });
});
