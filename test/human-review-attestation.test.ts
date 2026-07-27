import {
  generateKeyPairSync,
  sign as cryptoSign,
} from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  buildHumanReviewAssignment,
  buildHumanReviewResponse,
  canonicalHumanReviewJson,
  deriveHumanReviewPresentation,
  digestHumanReviewAssignment,
  digestHumanReviewResponse,
  inspectHumanReviewAssignment,
  inspectHumanReviewResponse,
  inspectSignedHumanReviewAssignment,
  inspectSignedHumanReviewResponse,
  signHumanReviewAssignment,
  signHumanReviewDetachedDigest,
  signHumanReviewResponse,
  validateHumanReviewAssignment,
  validateHumanReviewDetachedDigestSignature,
  validateHumanReviewResponse,
  validateTrustedHumanReviewKeys,
  type HumanReviewAssignment,
  type HumanReviewMediaBinding,
  type SignedHumanReviewAssignment,
  type SignedHumanReviewResponse,
  type TrustedHumanReviewKey,
} from "../electron/editorial/human-review-attestation";

const sha = (character: string): string => character.repeat(64);

const candidate: HumanReviewMediaBinding = {
  sourceRunId: "run-001",
  sourcePlanId: "plan-candidate-001",
  sha256: sha("a"),
  bytes: 12_345_678,
  ffprobeDocumentDigest: sha("b"),
  renderConfigurationSha256: sha("c"),
  renderReceiptDigest: sha("d"),
  renderTrustStoreDigest: sha("3"),
};

const baseline: HumanReviewMediaBinding = {
  sourceRunId: "run-baseline-v1",
  sourcePlanId: "plan-baseline-v1",
  sha256: sha("e"),
  bytes: 23_456_789,
  ffprobeDocumentDigest: sha("f"),
  renderConfigurationSha256: sha("1"),
  renderReceiptDigest: sha("2"),
  renderTrustStoreDigest: sha("4"),
};

const ratings = {
  A: {
    structure: 3,
    pacing: 3,
    authenticity: 4,
    broll: 3,
    sound: 3,
  },
  B: {
    structure: 5,
    pacing: 4,
    authenticity: 5,
    broll: 3,
    sound: 4,
  },
};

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

function assignmentFixture(input: {
  assignmentId?: string;
  sessionNonce?: string;
  reviewerId?: string;
  presentedOrder?: ["A" | "B", "A" | "B"];
  labelMapping?: {
    A: "candidate" | "baseline";
    B: "candidate" | "baseline";
  };
  media?: {
    candidate: HumanReviewMediaBinding;
    baseline: HumanReviewMediaBinding;
  };
  createdAt?: string;
  expiresAt?: string;
} = {}): HumanReviewAssignment {
  const assignmentId = input.assignmentId ?? "review-assignment-001";
  const sessionNonce =
    input.sessionNonce ?? "session_nonce_0000000000000001";
  const reviewerId = input.reviewerId ?? "reviewer-001";
  const derivedPresentation = deriveHumanReviewPresentation({
    assignmentId,
    sessionNonce,
    reviewerId,
  });
  return buildHumanReviewAssignment({
    assignmentId,
    sessionNonce,
    runId: "run-001",
    caseId: "case-dali-001",
    planId: "plan-candidate-001",
    reviewerId,
    media: input.media ?? { candidate, baseline },
    labelMapping: input.labelMapping ?? derivedPresentation.labelMapping,
    presentedOrder:
      input.presentedOrder ?? derivedPresentation.presentedOrder,
    createdAt: input.createdAt ?? "2026-07-26T02:00:00.000Z",
    expiresAt: input.expiresAt ?? "2026-07-26T03:00:00.000Z",
  });
}

function signedAssignmentFixture(
  privateKey: string,
  assignment = assignmentFixture(),
  keyId = "coordinator-key-001",
): SignedHumanReviewAssignment {
  return signHumanReviewAssignment({
    assignment,
    keyId,
    privateKey,
  });
}

function responseFixture(
  assignment = assignmentFixture(),
  reviewerId = assignment.reviewerId,
) {
  return buildHumanReviewResponse({
    assignment,
    reviewerId,
    vote: "B",
    ratings,
    reviewedAt: "2026-07-26T02:15:00.000Z",
  });
}

function signedResponseFixture(
  privateKey: string,
  assignment = assignmentFixture(),
  keyId = "reviewer-key-001",
  signerRole: "reviewer" | "trusted_coordinator" = "reviewer",
): SignedHumanReviewResponse {
  return signHumanReviewResponse({
    response: responseFixture(assignment),
    keyId,
    signerRole,
    privateKey,
  });
}

function coordinatorTrust(
  publicKey: string,
  keyId = "coordinator-key-001",
): TrustedHumanReviewKey {
  return {
    keyId,
    role: "trusted_coordinator",
    publicKey,
  };
}

function reviewerTrust(
  publicKey: string,
  reviewerId = "reviewer-001",
  keyId = "reviewer-key-001",
): TrustedHumanReviewKey {
  return {
    keyId,
    role: "reviewer",
    reviewerId,
    publicKey,
  };
}

function resignTamperedAssignment(
  signed: SignedHumanReviewAssignment,
  privateKey: string,
): SignedHumanReviewAssignment {
  const resigned = structuredClone(signed);
  resigned.assignment.assignmentDigestSha256 =
    digestHumanReviewAssignment(resigned.assignment);
  const signatureMessage = Buffer.from(
    `clipiq/human-review/assignment-signature/v1\n${
      canonicalHumanReviewJson({
        algorithm: "ed25519",
        assignmentDigestSha256:
          resigned.assignment.assignmentDigestSha256,
        keyId: resigned.signature.keyId,
        signerRole: "trusted_coordinator",
      })
    }`,
    "utf8",
  );
  resigned.signature.valueBase64 = cryptoSign(
    null,
    signatureMessage,
    privateKey,
  ).toString("base64");
  return resigned;
}

describe("受信人工 A/B 评测分配与回执", () => {
  it("canonical JSON 拒绝 sparse arrays，避免 hole 与 null 摘要碰撞", () => {
    const sparse = new Array<unknown>(2);
    sparse[1] = "value";
    expect(() => canonicalHumanReviewJson(sparse)).toThrow(
      /sparse array hole/,
    );
    expect(canonicalHumanReviewJson([null, "value"])).toBe(
      '[null,"value"]',
    );
  });

  it("生成稳定 canonical assignment digest，并绑定全部媒体与盲测字段", () => {
    expect(canonicalHumanReviewJson({
      z: 1,
      a: { y: true, x: "value" },
    })).toBe(canonicalHumanReviewJson({
      a: { x: "value", y: true },
      z: 1,
    }));

    const assignment = assignmentFixture();
    const presentation = deriveHumanReviewPresentation({
      assignmentId: assignment.assignmentId,
      sessionNonce: assignment.sessionNonce,
      reviewerId: assignment.reviewerId,
    });
    expect(assignment).toMatchObject({
      assignmentId: "review-assignment-001",
      sessionNonce: "session_nonce_0000000000000001",
      runId: "run-001",
      caseId: "case-dali-001",
      planId: "plan-candidate-001",
      reviewerId: "reviewer-001",
      media: { candidate, baseline },
      labelMapping: presentation.labelMapping,
      presentedOrder: presentation.presentedOrder,
      createdAt: "2026-07-26T02:00:00.000Z",
      expiresAt: "2026-07-26T03:00:00.000Z",
    });
    expect(digestHumanReviewAssignment(assignment)).toBe(
      assignment.assignmentDigestSha256,
    );

    const changedReceipt = assignmentFixture({
      media: {
        candidate: {
          ...candidate,
          renderReceiptDigest: sha("3"),
        },
        baseline,
      },
    });
    const changedOrder = structuredClone(assignment);
    changedOrder.presentedOrder = [
      assignment.presentedOrder[1],
      assignment.presentedOrder[0],
    ];
    expect(changedReceipt.assignmentDigestSha256).not.toBe(
      assignment.assignmentDigestSha256,
    );
    expect(digestHumanReviewAssignment(changedOrder)).not.toBe(
      assignment.assignmentDigestSha256,
    );
  });

  it("从 nonce 与 assignment/reviewer 身份独立派生映射和播放顺序", () => {
    const identity = {
      sessionNonce: "session_nonce_0000000000000001",
      assignmentId: "review-assignment-001",
      reviewerId: "reviewer-001",
    };
    const first = deriveHumanReviewPresentation(identity);
    expect(deriveHumanReviewPresentation({ ...identity })).toEqual(first);
    expect(new Set([first.labelMapping.A, first.labelMapping.B])).toEqual(
      new Set(["candidate", "baseline"]),
    );
    expect(new Set(first.presentedOrder)).toEqual(new Set(["A", "B"]));

    const presentations = Array.from({ length: 64 }, (_, index) =>
      deriveHumanReviewPresentation({
        ...identity,
        sessionNonce: `session_nonce_${index.toString().padStart(20, "0")}`,
      })
    );
    expect(new Set(
      presentations.map((item) => item.labelMapping.A),
    )).toEqual(new Set(["candidate", "baseline"]));
    expect(new Set(
      presentations.map((item) => item.presentedOrder[0]),
    )).toEqual(new Set(["A", "B"]));
  });

  it("仅用外置 coordinator 公钥验证 assignment 签名", () => {
    const coordinator = fixtureKeys();
    const assignment = assignmentFixture();
    const signed = signedAssignmentFixture(
      coordinator.privatePem,
      assignment,
    );
    const result = validateHumanReviewAssignment({
      signedAssignment: signed,
      trustedKeys: [coordinatorTrust(coordinator.publicPem)],
    });

    expect(result).toEqual({
      valid: true,
      errors: [],
      assignmentId: assignment.assignmentId,
      assignmentDigestSha256: assignment.assignmentDigestSha256,
      reviewerId: assignment.reviewerId,
      signerKeyId: "coordinator-key-001",
      expiresAt: assignment.expiresAt,
      candidateMedia: candidate,
      baselineMedia: baseline,
    });
    expect(JSON.stringify(signed)).not.toContain("PUBLIC KEY");
    expect(JSON.stringify(signed)).not.toContain("publicKey");
  });

  it("mapping/order 即使重算 digest 并由受信 coordinator 重签仍必须匹配派生值", () => {
    const coordinator = fixtureKeys();
    const signed = signedAssignmentFixture(coordinator.privatePem);
    const trust = [coordinatorTrust(coordinator.publicPem)];

    const changedMapping = structuredClone(signed);
    changedMapping.assignment.labelMapping = {
      A: signed.assignment.labelMapping.B,
      B: signed.assignment.labelMapping.A,
    };
    const resignedMapping = resignTamperedAssignment(
      changedMapping,
      coordinator.privatePem,
    );
    expect(validateHumanReviewAssignment({
      signedAssignment: resignedMapping,
      trustedKeys: trust,
    })).toMatchObject({
      valid: false,
      errors: expect.arrayContaining([
        expect.stringContaining(
          "labelMapping does not match deterministic presentation",
        ),
      ]),
    });

    const changedOrder = structuredClone(signed);
    changedOrder.assignment.presentedOrder = [
      signed.assignment.presentedOrder[1],
      signed.assignment.presentedOrder[0],
    ];
    const resignedOrder = resignTamperedAssignment(
      changedOrder,
      coordinator.privatePem,
    );
    expect(validateHumanReviewAssignment({
      signedAssignment: resignedOrder,
      trustedKeys: trust,
    })).toMatchObject({
      valid: false,
      errors: expect.arrayContaining([
        expect.stringContaining(
          "presentedOrder does not match deterministic presentation",
        ),
      ]),
    });

    const changedCandidateSource = structuredClone(signed);
    changedCandidateSource.assignment.media.candidate.sourcePlanId =
      "plan-from-another-run";
    const resignedCandidateSource = resignTamperedAssignment(
      changedCandidateSource,
      coordinator.privatePem,
    );
    expect(validateHumanReviewAssignment({
      signedAssignment: resignedCandidateSource,
      trustedKeys: trust,
    })).toMatchObject({
      valid: false,
      errors: expect.arrayContaining([
        expect.stringContaining(
          "sourceRunId/sourcePlanId must match assignment runId/planId",
        ),
      ]),
    });
  });

  it("reviewer 签名 response 后校验 assignment 身份、评分和回执摘要", () => {
    const coordinator = fixtureKeys();
    const reviewer = fixtureKeys();
    const assignment = assignmentFixture();
    const signedAssignment = signedAssignmentFixture(
      coordinator.privatePem,
      assignment,
    );
    const response = responseFixture(assignment);
    const signedResponse = signHumanReviewResponse({
      response,
      keyId: "reviewer-key-001",
      signerRole: "reviewer",
      privateKey: reviewer.privatePem,
    });

    expect(digestHumanReviewResponse(response)).toBe(
      response.responseDigestSha256,
    );
    const candidateLabel =
      assignment.labelMapping.A === "candidate" ? "A" : "B";
    const baselineLabel = candidateLabel === "A" ? "B" : "A";
    expect(validateHumanReviewResponse({
      signedAssignment,
      signedResponse,
      trustedKeys: [
        coordinatorTrust(coordinator.publicPem),
        reviewerTrust(reviewer.publicPem),
      ],
    })).toEqual({
      valid: true,
      errors: [],
      assignmentId: assignment.assignmentId,
      assignmentDigestSha256: assignment.assignmentDigestSha256,
      reviewerId: assignment.reviewerId,
      signerKeyId: "coordinator-key-001",
      expiresAt: assignment.expiresAt,
      candidateMedia: candidate,
      baselineMedia: baseline,
      responseDigestSha256: response.responseDigestSha256,
      responseSignerKeyId: "reviewer-key-001",
      responseSignerRole: "reviewer",
      vote: "B",
      ratings,
      resolvedVote: assignment.labelMapping.B,
      ratingsByVariant: {
        candidate: ratings[candidateLabel],
        baseline: ratings[baselineLabel],
      },
    });
  });

  it("默认拒绝 coordinator response，只有显式非正式策略才接受代签", () => {
    const assignmentCoordinator = fixtureKeys();
    const responseCoordinator = fixtureKeys();
    const assignment = assignmentFixture();
    const signedAssignment = signedAssignmentFixture(
      assignmentCoordinator.privatePem,
      assignment,
    );
    const signedResponse = signedResponseFixture(
      responseCoordinator.privatePem,
      assignment,
      "response-coordinator-key",
      "trusted_coordinator",
    );

    const trust = [
      coordinatorTrust(assignmentCoordinator.publicPem),
      coordinatorTrust(
        responseCoordinator.publicPem,
        "response-coordinator-key",
      ),
    ];
    expect(validateHumanReviewResponse({
      signedAssignment,
      signedResponse,
      trustedKeys: trust,
    })).toMatchObject({
      valid: false,
      errors: expect.arrayContaining([
        expect.stringContaining(
          "trusted_coordinator is not allowed by response verification policy",
        ),
      ]),
    });
    expect(validateHumanReviewResponse({
      signedAssignment,
      signedResponse,
      trustedKeys: trust,
      allowedResponseSignerRoles: ["trusted_coordinator"],
    })).toMatchObject({
      valid: true,
      errors: [],
      reviewerId: "reviewer-001",
      responseSignerRole: "trusted_coordinator",
    });
  });

  it("拒绝无效 A/B 映射、重复媒体、弱 nonce、非法 SHA 与非安全 bytes", () => {
    expect(() =>
      assignmentFixture({
        labelMapping: { A: "candidate", B: "candidate" },
      })
    ).toThrow(/distinct variants/);
    expect(() =>
      assignmentFixture({ presentedOrder: ["A", "A"] })
    ).toThrow(/A and B exactly once/);
    expect(() =>
      assignmentFixture({
        media: { candidate, baseline: { ...candidate } },
      })
    ).toThrow(/distinct media/);
    expect(() =>
      assignmentFixture({ sessionNonce: "short" })
    ).toThrow(/16-128/);
    expect(() =>
      assignmentFixture({
        media: {
          candidate: { ...candidate, sha256: sha("A") },
          baseline,
        },
      })
    ).toThrow(/lowercase SHA-256/);
    expect(() =>
      assignmentFixture({
        media: {
          candidate: {
            ...candidate,
            bytes: Number.MAX_SAFE_INTEGER + 1,
          },
          baseline,
        },
      })
    ).toThrow(/positive safe integer/);
    expect(() =>
      assignmentFixture({
        media: {
          candidate: {
            ...candidate,
            sourceRunId: "run-other",
          },
          baseline,
        },
      })
    ).toThrow(/sourceRunId\/sourcePlanId must match/);
    expect(() =>
      assignmentFixture({
        media: {
          candidate: {
            ...candidate,
            sourcePlanId: "plan-other",
          },
          baseline,
        },
      })
    ).toThrow(/sourceRunId\/sourcePlanId must match/);
    expect(() =>
      assignmentFixture({
        media: {
          candidate: {
            ...candidate,
            renderTrustStoreDigest: sha("A"),
          },
          baseline,
        },
      })
    ).toThrow(/lowercase SHA-256/);
  });

  it("严格拒绝 assignment 未知字段、自选公钥、未受信与角色错误的 signer", () => {
    const coordinator = fixtureKeys();
    const attacker = fixtureKeys();
    const signed = signedAssignmentFixture(
      coordinator.privatePem,
    );
    const injected = structuredClone(signed) as SignedHumanReviewAssignment & {
      publicKey?: string;
    };
    injected.publicKey = coordinator.publicPem;

    expect(inspectSignedHumanReviewAssignment(injected)).toMatchObject({
      valid: false,
      errors: expect.arrayContaining([
        expect.stringContaining("unknown field publicKey"),
      ]),
    });
    expect(validateHumanReviewAssignment({
      signedAssignment: signed,
      trustedKeys: [
        coordinatorTrust(attacker.publicPem, "unrelated-key"),
      ],
    })).toMatchObject({
      valid: false,
      errors: expect.arrayContaining([
        expect.stringContaining("not uniquely trusted"),
      ]),
    });
    expect(validateHumanReviewAssignment({
      signedAssignment: signed,
      trustedKeys: [
        reviewerTrust(
          coordinator.publicPem,
          "reviewer-001",
          "coordinator-key-001",
        ),
      ],
    })).toMatchObject({
      valid: false,
      errors: expect.arrayContaining([
        expect.stringContaining("role is not authorized"),
      ]),
    });

    const tamperedKeyId = structuredClone(signed);
    tamperedKeyId.signature.keyId = "renamed-coordinator-key";
    expect(validateHumanReviewAssignment({
      signedAssignment: tamperedKeyId,
      trustedKeys: [
        coordinatorTrust(
          coordinator.publicPem,
          "renamed-coordinator-key",
        ),
      ],
    })).toMatchObject({
      valid: false,
      errors: expect.arrayContaining([
        expect.stringContaining("signature verification failed"),
      ]),
    });
  });

  it("拒绝重复 trust keyId、私钥充当信任根和非 Ed25519 密钥", () => {
    const coordinator = fixtureKeys();
    const assignment = assignmentFixture();
    const signed = signedAssignmentFixture(
      coordinator.privatePem,
      assignment,
    );
    const trust = coordinatorTrust(coordinator.publicPem);

    expect(validateHumanReviewAssignment({
      signedAssignment: signed,
      trustedKeys: [trust, { ...trust }],
    })).toMatchObject({
      valid: false,
      errors: expect.arrayContaining([
        expect.stringContaining("duplicate keyId"),
      ]),
    });
    expect(validateHumanReviewAssignment({
      signedAssignment: signed,
      trustedKeys: [coordinatorTrust(coordinator.privatePem)],
    })).toMatchObject({
      valid: false,
      errors: expect.arrayContaining([
        expect.stringContaining("not a private key"),
      ]),
    });

    const rsa = generateKeyPairSync("rsa", { modulusLength: 2048 });
    expect(() =>
      signHumanReviewAssignment({
        assignment,
        keyId: "rsa-key",
        privateKey: rsa.privateKey,
      })
    ).toThrow(/Ed25519 private key/);
  });

  it("trust preflight 拒绝 accessor/稀疏/符号属性并返回冻结规范化快照", () => {
    const reviewer = fixtureKeys();
    let getterCalls = 0;
    const accessorRecord: Record<string, unknown> = {
      keyId: "reviewer-accessor-key",
      reviewerId: "reviewer-accessor",
      publicKey: reviewer.publicPem,
    };
    Object.defineProperty(accessorRecord, "role", {
      enumerable: true,
      get() {
        getterCalls += 1;
        return "reviewer";
      },
    });
    const accessorResult = validateTrustedHumanReviewKeys([accessorRecord]);
    expect(accessorResult.valid).toBe(false);
    expect(getterCalls).toBe(0);
    if (!accessorResult.valid) {
      expect(accessorResult.errors.join("; ")).toMatch(/data property/);
    }

    const sparse = new Array(2);
    sparse[0] = reviewerTrust(
      reviewer.publicPem,
      "reviewer-sparse",
      "reviewer-sparse-key",
    );
    expect(validateTrustedHumanReviewKeys(sparse)).toMatchObject({
      valid: false,
      errors: expect.arrayContaining([
        expect.stringMatching(/sparse|extra properties/),
      ]),
    });

    const symbolRecord = reviewerTrust(
      reviewer.publicPem,
      "reviewer-symbol",
      "reviewer-symbol-key",
    ) as TrustedHumanReviewKey & Record<symbol, unknown>;
    symbolRecord[Symbol("hidden")] = "not-data";
    expect(validateTrustedHumanReviewKeys([symbolRecord])).toMatchObject({
      valid: false,
      errors: expect.arrayContaining([
        expect.stringContaining("symbol properties"),
      ]),
    });

    const original = reviewerTrust(
      reviewer.publicPem,
      "reviewer-snapshot",
      "reviewer-snapshot-key",
    );
    const input = [original];
    const snapshot = validateTrustedHumanReviewKeys(input);
    expect(snapshot.valid).toBe(true);
    if (!snapshot.valid) return;
    expect(snapshot.value).not.toBe(input);
    expect(snapshot.value[0]).not.toBe(original);
    expect(Object.isFrozen(snapshot.value)).toBe(true);
    expect(Object.isFrozen(snapshot.value[0])).toBe(true);
    if (original.role !== "reviewer") {
      throw new Error("reviewerTrust must return a reviewer trust record.");
    }
    original.reviewerId = "reviewer-mutated";
    expect(snapshot.value[0]).toMatchObject({
      role: "reviewer",
      reviewerId: "reviewer-snapshot",
      keyId: "reviewer-snapshot-key",
    });
  });

  it("按 canonical SPKI 指纹拒绝同一公钥的跨角色或别名重复授权", () => {
    const coordinator = fixtureKeys();
    const signed = signedAssignmentFixture(coordinator.privatePem);
    expect(validateHumanReviewAssignment({
      signedAssignment: signed,
      trustedKeys: [
        coordinatorTrust(coordinator.publicPem),
        reviewerTrust(
          coordinator.publicPem,
          "reviewer-001",
          "same-key-reviewer-alias",
        ),
      ],
    })).toMatchObject({
      valid: false,
      errors: expect.arrayContaining([
        expect.stringContaining(
          "duplicates canonical SPKI fingerprint",
        ),
        expect.stringContaining(
          "cannot have multiple aliases or roles",
        ),
      ]),
    });
  });

  it("拒绝 response 与 assignment 的 ID、digest 或 reviewer 身份错配", () => {
    const coordinator = fixtureKeys();
    const reviewer = fixtureKeys();
    const otherReviewer = fixtureKeys();
    const assignment = assignmentFixture();
    const signedAssignment = signedAssignmentFixture(
      coordinator.privatePem,
      assignment,
    );
    const anotherAssignment = assignmentFixture({
      assignmentId: "review-assignment-002",
    });
    const responseForAnotherAssignment = signedResponseFixture(
      reviewer.privatePem,
      anotherAssignment,
    );

    expect(validateHumanReviewResponse({
      signedAssignment,
      signedResponse: responseForAnotherAssignment,
      trustedKeys: [
        coordinatorTrust(coordinator.publicPem),
        reviewerTrust(reviewer.publicPem),
      ],
    })).toMatchObject({
      valid: false,
      errors: expect.arrayContaining([
        expect.stringContaining("assignmentId does not match"),
        expect.stringContaining("assignment digest does not match"),
      ]),
    });

    const otherAssignment = assignmentFixture({
      assignmentId: assignment.assignmentId,
      reviewerId: "reviewer-002",
    });
    const otherResponse = signedResponseFixture(
      otherReviewer.privatePem,
      otherAssignment,
      "reviewer-key-002",
    );
    expect(validateHumanReviewResponse({
      signedAssignment,
      signedResponse: otherResponse,
      trustedKeys: [
        coordinatorTrust(coordinator.publicPem),
        reviewerTrust(
          otherReviewer.publicPem,
          "reviewer-002",
          "reviewer-key-002",
        ),
      ],
    })).toMatchObject({
      valid: false,
      errors: expect.arrayContaining([
        expect.stringContaining("reviewerId does not match"),
      ]),
    });
    expect(() =>
      responseFixture(assignment, "reviewer-002")
    ).toThrow(/reviewerId does not match/);
  });

  it("拒绝 response 篡改、越权 reviewer key、未知字段与签名角色篡改", () => {
    const coordinator = fixtureKeys();
    const reviewer = fixtureKeys();
    const assignment = assignmentFixture();
    const signedAssignment = signedAssignmentFixture(
      coordinator.privatePem,
      assignment,
    );
    const signedResponse = signedResponseFixture(
      reviewer.privatePem,
      assignment,
    );
    const trust = [
      coordinatorTrust(coordinator.publicPem),
      reviewerTrust(reviewer.publicPem),
    ];

    const changedRating = structuredClone(signedResponse);
    changedRating.response.ratings.B.pacing = 1;
    expect(validateHumanReviewResponse({
      signedAssignment,
      signedResponse: changedRating,
      trustedKeys: trust,
    })).toMatchObject({
      valid: false,
      errors: expect.arrayContaining([
        expect.stringContaining("canonical response"),
      ]),
    });

    const unknownRating = structuredClone(signedResponse) as
      SignedHumanReviewResponse & {
        response: {
          ratings: typeof ratings & {
            B: typeof ratings.B & { confidence?: number };
          };
        };
      };
    unknownRating.response.ratings.B.confidence = 5;
    expect(inspectSignedHumanReviewResponse(unknownRating)).toMatchObject({
      valid: false,
      errors: expect.arrayContaining([
        expect.stringContaining("unknown field confidence"),
      ]),
    });

    expect(validateHumanReviewResponse({
      signedAssignment,
      signedResponse,
      trustedKeys: [
        coordinatorTrust(coordinator.publicPem),
        reviewerTrust(
          reviewer.publicPem,
          "reviewer-999",
        ),
      ],
    })).toMatchObject({
      valid: false,
      errors: expect.arrayContaining([
        expect.stringContaining("not authorized"),
      ]),
    });

    const changedRole = structuredClone(signedResponse);
    changedRole.signature.signerRole = "trusted_coordinator";
    expect(validateHumanReviewResponse({
      signedAssignment,
      signedResponse: changedRole,
      trustedKeys: [
        coordinatorTrust(coordinator.publicPem),
        coordinatorTrust(
          reviewer.publicPem,
          "reviewer-key-001",
        ),
      ],
      allowedResponseSignerRoles: [
        "reviewer",
        "trusted_coordinator",
      ],
    })).toMatchObject({
      valid: false,
      errors: expect.arrayContaining([
        expect.stringContaining("signature verification failed"),
      ]),
    });
  });

  it("严格校验评分、时间和 canonical Base64 signature", () => {
    const assignment = assignmentFixture();
    expect(() =>
      buildHumanReviewResponse({
        assignment,
        reviewerId: assignment.reviewerId,
        vote: "B",
        ratings: {
          A: { ...ratings.A },
          B: { ...ratings.B, sound: 6 },
        },
        reviewedAt: "2026-07-26T02:15:00.000Z",
      })
    ).toThrow(/1 through 5/);
    expect(() =>
      buildHumanReviewResponse({
        assignment,
        reviewerId: assignment.reviewerId,
        vote: "B",
        ratings,
        reviewedAt: "2026-07-26T01:59:59.000Z",
      })
    ).toThrow(/earlier than assignment/);

    const coordinator = fixtureKeys();
    const signed = signedAssignmentFixture(coordinator.privatePem);
    const malformed = structuredClone(signed);
    malformed.signature.valueBase64 =
      malformed.signature.valueBase64.replace(/=+$/, "");
    expect(inspectSignedHumanReviewAssignment(malformed)).toMatchObject({
      valid: false,
      errors: expect.arrayContaining([
        expect.stringContaining("Ed25519 signature"),
      ]),
    });
  });

  it("要求 assignment 有严格有效期，并拒绝过期后签署的 response", () => {
    expect(() =>
      assignmentFixture({
        expiresAt: "2026-07-26T02:00:00.000Z",
      })
    ).toThrow(/expiresAt must be later than createdAt/);
    expect(() =>
      assignmentFixture({
        expiresAt: "2026-07-26T02:00:00Z",
      })
    ).toThrow(/canonical ISO timestamp/);

    const coordinator = fixtureKeys();
    const reviewer = fixtureKeys();
    const assignment = assignmentFixture();
    expect(() =>
      buildHumanReviewResponse({
        assignment,
        reviewerId: assignment.reviewerId,
        vote: "B",
        ratings,
        reviewedAt: "2026-07-26T03:00:00.001Z",
      })
    ).toThrow(/later than assignment expiresAt/);

    const lateResponse = responseFixture(assignment);
    lateResponse.reviewedAt = "2026-07-26T03:00:00.001Z";
    lateResponse.responseDigestSha256 =
      digestHumanReviewResponse(lateResponse);
    const signedLateResponse = signHumanReviewResponse({
      response: lateResponse,
      keyId: "reviewer-key-001",
      signerRole: "reviewer",
      privateKey: reviewer.privatePem,
    });
    expect(validateHumanReviewResponse({
      signedAssignment: signedAssignmentFixture(
        coordinator.privatePem,
        assignment,
      ),
      signedResponse: signedLateResponse,
      trustedKeys: [
        coordinatorTrust(coordinator.publicPem),
        reviewerTrust(reviewer.publicPem),
      ],
    })).toMatchObject({
      valid: false,
      errors: expect.arrayContaining([
        expect.stringContaining(
          "reviewedAt is later than assignment expiresAt",
        ),
      ]),
    });
  });

  it("所有 inspect/validate API 对任意 unknown、循环与非 JSON 输入结构化失败而不抛出", () => {
    const circular: Record<string, unknown> = {};
    circular.self = circular;
    const invalidValues: unknown[] = [
      undefined,
      null,
      1n,
      Number.NaN,
      new Date(),
      () => "not JSON",
      circular,
    ];

    for (const value of invalidValues) {
      expect(() => inspectHumanReviewAssignment(value)).not.toThrow();
      expect(inspectHumanReviewAssignment(value).valid).toBe(false);
      expect(() => inspectHumanReviewResponse(value)).not.toThrow();
      expect(inspectHumanReviewResponse(value).valid).toBe(false);
      expect(() => inspectSignedHumanReviewAssignment(value)).not.toThrow();
      expect(inspectSignedHumanReviewAssignment(value).valid).toBe(false);
      expect(() => inspectSignedHumanReviewResponse(value)).not.toThrow();
      expect(inspectSignedHumanReviewResponse(value).valid).toBe(false);
    }

    expect(() =>
      validateHumanReviewAssignment({
        signedAssignment: circular,
        trustedKeys: circular,
      })
    ).not.toThrow();
    expect(validateHumanReviewAssignment({
      signedAssignment: circular,
      trustedKeys: circular,
    }).valid).toBe(false);
    expect(() =>
      validateHumanReviewResponse({
        signedAssignment: circular,
        signedResponse: circular,
        trustedKeys: circular,
      })
    ).not.toThrow();
    expect(validateHumanReviewResponse({
      signedAssignment: circular,
      signedResponse: circular,
      trustedKeys: circular,
    }).valid).toBe(false);
  });

  it("未知字段与非法 digest 均在签名前被结构化拒绝", () => {
    const assignment = assignmentFixture();
    const unknown = structuredClone(assignment) as HumanReviewAssignment & {
      coordinatorPublicKey?: string;
    };
    unknown.coordinatorPublicKey = "self-selected";
    expect(inspectHumanReviewAssignment(unknown)).toMatchObject({
      valid: false,
      errors: expect.arrayContaining([
        expect.stringContaining("unknown field coordinatorPublicKey"),
      ]),
    });

    const changed = structuredClone(assignment);
    changed.media.candidate.ffprobeDocumentDigest = sha("3");
    expect(inspectHumanReviewAssignment(changed)).toMatchObject({
      valid: false,
      errors: expect.arrayContaining([
        expect.stringContaining("canonical assignment"),
      ]),
    });

    const response = responseFixture(assignment);
    const uppercaseDigest = structuredClone(response);
    uppercaseDigest.assignmentDigestSha256 =
      uppercaseDigest.assignmentDigestSha256.toUpperCase();
    expect(inspectHumanReviewResponse(uppercaseDigest)).toMatchObject({
      valid: false,
      errors: expect.arrayContaining([
        expect.stringContaining("lowercase SHA-256"),
      ]),
    });
  });

  it("通用协议摘要签名保持 domain separation 与外置信任根", () => {
    const coordinator = fixtureKeys();
    const signature = signHumanReviewDetachedDigest({
      domain: "clipiq/human-review/campaign-test/v1",
      digestSha256: sha("a"),
      keyId: "coordinator-1",
      signerRole: "trusted_coordinator",
      privateKey: coordinator.privatePem,
    });
    const trustedKeys: TrustedHumanReviewKey[] = [{
      keyId: "coordinator-1",
      role: "trusted_coordinator",
      publicKey: coordinator.publicPem,
    }];

    expect(validateHumanReviewDetachedDigestSignature({
      domain: "clipiq/human-review/campaign-test/v1",
      digestSha256: sha("a"),
      signature,
      trustedKeys,
      requiredSignerRole: "trusted_coordinator",
    })).toMatchObject({
      valid: true,
      signerKeyId: "coordinator-1",
      signerRole: "trusted_coordinator",
    });
    expect(validateHumanReviewDetachedDigestSignature({
      domain: "clipiq/human-review/other-test/v1",
      digestSha256: sha("a"),
      signature,
      trustedKeys,
      requiredSignerRole: "trusted_coordinator",
    }).valid).toBe(false);
    expect(validateHumanReviewDetachedDigestSignature({
      domain: "clipiq/human-review/campaign-test/v1",
      digestSha256: sha("b"),
      signature,
      trustedKeys,
      requiredSignerRole: "trusted_coordinator",
    }).valid).toBe(false);
    expect(validateHumanReviewDetachedDigestSignature({
      domain: "clipiq/human-review/campaign-test/v1",
      digestSha256: sha("a"),
      signature,
      trustedKeys,
      requiredSignerRole: "reviewer",
    }).valid).toBe(false);
  });
});
