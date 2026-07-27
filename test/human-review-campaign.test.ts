import { createHash, generateKeyPairSync } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  buildHumanReviewAssignment,
  buildHumanReviewResponse,
  deriveHumanReviewPresentation,
  signHumanReviewAssignment,
  signHumanReviewResponse,
  type HumanReviewMediaBinding,
  type SignedHumanReviewAssignment,
  type SignedHumanReviewResponse,
  type TrustedHumanReviewKey,
} from "../electron/editorial/human-review-attestation";
import {
  buildHumanReviewBatchCommitment,
  buildHumanReviewBatchReceipt,
  buildHumanReviewBatchReveal,
  buildHumanReviewCampaignEvidence,
  buildHumanReviewCampaignLogEntry,
  buildHumanReviewPresentationTicket,
  buildHumanReviewResponseFromReviewerTicket,
  deriveHumanReviewBatchAllocations,
  digestHumanReviewBatchReveal,
  digestHumanReviewCampaignEvidence,
  digestHumanReviewCampaignResponseSet,
  digestHumanReviewPresentationTicket,
  reviewerVisibleMediaIdentity,
  signHumanReviewBatchCommitment,
  signHumanReviewBatchReceipt,
  signHumanReviewBatchReveal,
  signHumanReviewCampaignLogEntry,
  signHumanReviewPresentationTicket,
  validateHumanReviewCampaignEvidence,
  validateHumanReviewPresentationTicket,
  validateHumanReviewPresentationTicketForReviewer,
  type HumanReviewBatchResponseReference,
  type HumanReviewCampaignEvidence,
  type HumanReviewCampaignLogEvent,
  type SignedHumanReviewCampaignLogEntry,
} from "../electron/editorial/human-review-campaign";
import {
  buildHumanReviewBundle,
  type HumanReviewBundle,
} from "../electron/editorial/human-review-bundle";

const sha = (character: string): string => character.repeat(64);
const coordinatorSeed = Buffer.alloc(32, 7).toString("base64url");

const candidate: HumanReviewMediaBinding = {
  sourceRunId: "run-1",
  sourcePlanId: "plan-1",
  sha256: sha("a"),
  bytes: 10_001,
  ffprobeDocumentDigest: sha("b"),
  renderConfigurationSha256: sha("c"),
  renderReceiptDigest: sha("d"),
  renderTrustStoreDigest: sha("7"),
};

const baseline: HumanReviewMediaBinding = {
  sourceRunId: "baseline-run-1",
  sourcePlanId: "baseline-plan-1",
  sha256: sha("e"),
  bytes: 20_002,
  ffprobeDocumentDigest: sha("f"),
  renderConfigurationSha256: sha("1"),
  renderReceiptDigest: sha("2"),
  renderTrustStoreDigest: sha("8"),
};

const ratings = {
  A: {
    structure: 4,
    pacing: 4,
    authenticity: 4,
    broll: 4,
    sound: 4,
  },
  B: {
    structure: 3,
    pacing: 3,
    authenticity: 3,
    broll: 3,
    sound: 3,
  },
};

function keyFixture() {
  const keys = generateKeyPairSync("ed25519");
  return {
    privatePem: keys.privateKey.export({
      type: "pkcs8",
      format: "pem",
    }).toString(),
    publicPem: keys.publicKey.export({
      type: "spki",
      format: "pem",
    }).toString(),
  };
}

function externalTrustStoreDigest(
  trustedKeys: readonly TrustedHumanReviewKey[],
): string {
  const projection = trustedKeys.map((trustedKey) => ({
    keyId: trustedKey.keyId,
    role: trustedKey.role,
    ...(trustedKey.role === "reviewer"
      ? { reviewerId: trustedKey.reviewerId }
      : {}),
    publicKey: String(trustedKey.publicKey),
  })).sort((left, right) => left.keyId.localeCompare(right.keyId));
  return createHash("sha256")
    .update("test/out-of-band-human-review-trust-store/v1\n", "utf8")
    .update(JSON.stringify(projection), "utf8")
    .digest("hex");
}

function appendLog(input: {
  logs: SignedHumanReviewCampaignLogEntry[];
  coordinatorPrivateKey: string;
  event: HumanReviewCampaignLogEvent;
  occurredAt: string;
}) {
  const entry = buildHumanReviewCampaignLogEntry({
    campaignId: "campaign-1",
    previousEntry: input.logs.at(-1),
    event: input.event,
    occurredAt: input.occurredAt,
  });
  input.logs.push(signHumanReviewCampaignLogEntry({
    entry,
    keyId: "coordinator-key",
    privateKey: input.coordinatorPrivateKey,
  }));
}

function campaignFixture() {
  const coordinator = keyFixture();
  const reviewerKeys = Array.from({ length: 4 }, () => keyFixture());
  const roster = reviewerKeys.map((_, index) => ({
    allocationIndex: index,
    assignmentId: `assignment-${index}`,
    reviewerId: `reviewer-${index}`,
  }));
  const coordinatorTrust: TrustedHumanReviewKey = {
    keyId: "coordinator-key",
    role: "trusted_coordinator",
    publicKey: coordinator.publicPem,
  };
  const reviewerTrust = reviewerKeys.map((keys, index) => ({
    keyId: `reviewer-key-${index}`,
    role: "reviewer" as const,
    reviewerId: `reviewer-${index}`,
    publicKey: keys.publicPem,
  }));
  const trustedKeys = [coordinatorTrust, ...reviewerTrust];
  const trustStoreDigest = externalTrustStoreDigest(trustedKeys);
  const commitment = buildHumanReviewBatchCommitment({
    campaignId: "campaign-1",
    batchId: "batch-1",
    runId: "run-1",
    caseId: "case-1",
    planId: "plan-1",
    trustStoreDigest,
    roster,
    candidateMedia: candidate,
    baselineMedia: baseline,
    coordinatorSeed,
    createdAt: "2026-07-26T00:00:00.000Z",
    closesAt: "2026-07-26T01:00:00.000Z",
  });
  const signedCommitment = signHumanReviewBatchCommitment({
    commitment,
    keyId: "coordinator-key",
    privateKey: coordinator.privatePem,
  });
  const receipt = buildHumanReviewBatchReceipt({ commitment });
  const signedReceipt = signHumanReviewBatchReceipt({
    receipt,
    keyId: "coordinator-key",
    privateKey: coordinator.privatePem,
  });
  const allocations = deriveHumanReviewBatchAllocations({
    commitment,
    coordinatorSeed,
  });
  const signedAssignments: SignedHumanReviewAssignment[] = [];
  const signedTickets = [];
  const signedResponses: SignedHumanReviewResponse[] = [];

  allocations.forEach((allocation, index) => {
    const assignment = buildHumanReviewAssignment({
      assignmentId: allocation.assignmentId,
      sessionNonce: allocation.sessionNonce,
      runId: "run-1",
      caseId: "case-1",
      planId: "plan-1",
      reviewerId: allocation.reviewerId,
      media: { candidate, baseline },
      labelMapping: allocation.presentation.labelMapping,
      presentedOrder: allocation.presentation.presentedOrder,
      createdAt: "2026-07-26T00:01:00.000Z",
      expiresAt: "2026-07-26T00:50:00.000Z",
    });
    const signedAssignment = signHumanReviewAssignment({
      assignment,
      keyId: "coordinator-key",
      privateKey: coordinator.privatePem,
    });
    signedAssignments.push(signedAssignment);
    const issuedAt =
      `2026-07-26T00:0${index + 2}:00.000Z`;
    const ticket = buildHumanReviewPresentationTicket({
      commitment,
      coordinatorSeed,
      signedAssignment,
      issuedAt,
    });
    const signedTicket = signHumanReviewPresentationTicket({
      ticket,
      keyId: "coordinator-key",
      privateKey: coordinator.privatePem,
    });
    signedTickets.push(signedTicket);
    const reviewedAt =
      `2026-07-26T00:1${index}:00.000Z`;
    const response = buildHumanReviewResponseFromReviewerTicket({
      signedBatchReceipt: signedReceipt,
      signedTicket,
      observedMediaByLabel: ticket.mediaByLabel,
      trustedKeys,
      expectedTrustStoreDigest: trustStoreDigest,
      vote: index < 3 ? "A" : "B",
      ratings,
      reviewedAt,
    });
    signedResponses.push(signHumanReviewResponse({
      response,
      keyId: `reviewer-key-${index}`,
      signerRole: "reviewer",
      privateKey: reviewerKeys[index].privatePem,
    }));
  });

  const reviews = signedAssignments.map((signedAssignment, index) => ({
    signedAssignment,
    signedResponse: signedResponses[index],
  }));
  const bundle = buildHumanReviewBundle({
    runId: "run-1",
    caseId: "case-1",
    planId: "plan-1",
    trustStoreDigest,
    reviews,
    recordedAt: "2026-07-26T00:30:00.000Z",
  });
  const responseReferences: HumanReviewBatchResponseReference[] =
    signedResponses.map((signedResponse, index) => ({
      allocationIndex: index,
      assignmentId: roster[index].assignmentId,
      responseDigestSha256:
        signedResponse.response.responseDigestSha256,
    }));
  const logs: SignedHumanReviewCampaignLogEntry[] = [];
  appendLog({
    logs,
    coordinatorPrivateKey: coordinator.privatePem,
    event: {
      type: "batch_committed",
      batchId: "batch-1",
      commitmentDigestSha256: commitment.commitmentDigestSha256,
    },
    occurredAt: commitment.createdAt,
  });
  signedTickets.forEach((signedTicket, index) => {
    appendLog({
      logs,
      coordinatorPrivateKey: coordinator.privatePem,
      event: {
        type: "ticket_issued",
        batchId: "batch-1",
        allocationIndex: index,
        assignmentId: roster[index].assignmentId,
        ticketDigestSha256:
          signedTicket.ticket.ticketDigestSha256,
      },
      occurredAt: signedTicket.ticket.issuedAt,
    });
  });
  signedResponses.forEach((signedResponse, index) => {
    appendLog({
      logs,
      coordinatorPrivateKey: coordinator.privatePem,
      event: {
        type: "response_accepted",
        batchId: "batch-1",
        allocationIndex: index,
        assignmentId: roster[index].assignmentId,
        responseDigestSha256:
          signedResponse.response.responseDigestSha256,
      },
      occurredAt: signedResponse.response.reviewedAt,
    });
  });
  appendLog({
    logs,
    coordinatorPrivateKey: coordinator.privatePem,
    event: {
      type: "batch_closed",
      batchId: "batch-1",
      responseSetDigestSha256:
        digestHumanReviewCampaignResponseSet(responseReferences),
      reviewBundleDigestSha256: bundle.bundleDigestSha256,
    },
    occurredAt: "2026-07-26T00:40:00.000Z",
  });
  const closeEntry = logs.at(-1)!;
  const reveal = buildHumanReviewBatchReveal({
    commitment,
    coordinatorSeed,
    responses: responseReferences,
    reviewBundleDigestSha256: bundle.bundleDigestSha256,
    closedLogEntryDigestSha256:
      closeEntry.entry.entryDigestSha256,
    revealedAt: "2026-07-26T00:41:00.000Z",
  });
  const signedReveal = signHumanReviewBatchReveal({
    reveal,
    keyId: "coordinator-key",
    privateKey: coordinator.privatePem,
  });
  appendLog({
    logs,
    coordinatorPrivateKey: coordinator.privatePem,
    event: {
      type: "batch_revealed",
      batchId: "batch-1",
      revealDigestSha256: reveal.revealDigestSha256,
    },
    occurredAt: reveal.revealedAt,
  });
  const evidence = buildHumanReviewCampaignEvidence({
    campaignId: "campaign-1",
    batchId: "batch-1",
    signedCommitment,
    signedTickets,
    signedReveal,
    logEntries: logs,
    reviewBundleDigestSha256: bundle.bundleDigestSha256,
    finalLogHeadDigestSha256:
      logs.at(-1)!.entry.entryDigestSha256,
    recordedAt: "2026-07-26T00:42:00.000Z",
  });
  return {
    coordinator,
    reviewerKeys,
    trustedKeys,
    trustStoreDigest,
    commitment,
    signedCommitment,
    receipt,
    signedReceipt,
    allocations,
    signedAssignments,
    signedTickets,
    signedResponses,
    responseReferences,
    bundle,
    logs,
    reveal,
    evidence,
  };
}

function validateFixture(
  fixture: ReturnType<typeof campaignFixture>,
  evidence: unknown = fixture.evidence,
  bundle: unknown = fixture.bundle,
) {
  return validateHumanReviewCampaignEvidence(evidence, {
    trustedKeys: fixture.trustedKeys,
    reviewBundle: bundle,
    expectedLogHeadDigest:
      fixture.evidence.finalLogHeadDigestSha256,
    expectedTrustStoreDigest: fixture.trustStoreDigest,
    expectedRunId: "run-1",
    expectedCaseId: "case-1",
    expectedPlanId: "plan-1",
  });
}

function refreshEvidenceDigest(
  evidence: HumanReviewCampaignEvidence,
): void {
  evidence.evidenceDigestSha256 =
    digestHumanReviewCampaignEvidence(evidence);
}

describe("human review campaign protocol", () => {
  it("validates a complete four-cell balanced campaign and existing bundle", () => {
    const fixture = campaignFixture();
    const result = validateFixture(fixture);
    expect(result.valid).toBe(true);
    expect(result.metadata).toMatchObject({
      campaignId: "campaign-1",
      batchId: "batch-1",
      reviewCount: 4,
      reviewBundleDigestSha256:
        fixture.bundle.bundleDigestSha256,
      assignmentIds: [
        "assignment-0",
        "assignment-1",
        "assignment-2",
        "assignment-3",
      ],
    });
    expect(Object.values(result.metadata!.cellCounts)).toEqual([
      1,
      1,
      1,
      1,
    ]);
    expect(new Set(result.metadata!.sessionNonces).size).toBe(4);

    const wrongTrust = validateHumanReviewCampaignEvidence(
      fixture.evidence,
      {
        trustedKeys: fixture.trustedKeys,
        reviewBundle: fixture.bundle,
        expectedLogHeadDigest:
          fixture.evidence.finalLogHeadDigestSha256,
        expectedTrustStoreDigest: sha("9"),
        expectedRunId: "run-1",
        expectedCaseId: "case-1",
        expectedPlanId: "plan-1",
      },
    );
    expect(wrongTrust.valid).toBe(false);
    expect(wrongTrust.errors).toEqual(expect.arrayContaining([
      expect.objectContaining({
        code: "EXPECTED_IDENTITY_MISMATCH",
        path: "$.signedCommitment.commitment.trustStoreDigest",
      }),
    ]));
  });

  it("reviewer receipt omits the roster while authenticating exact A/B media", () => {
    const fixture = campaignFixture();
    const signedTicket = fixture.signedTickets[0];
    const serializedReceipt = JSON.stringify(
      fixture.signedReceipt.receipt,
    );
    for (const leaked of [
      "roster",
      "assignmentId",
      "reviewerId",
      "mediaPair",
      "coordinatorSeed",
      "runId",
      "caseId",
      "planId",
    ]) {
      expect(serializedReceipt).not.toContain(leaked);
    }
    expect(fixture.signedReceipt.receipt).toEqual({
      schemaVersion: "clipiq.human-review-batch-receipt/v1",
      campaignId: fixture.commitment.campaignId,
      batchId: fixture.commitment.batchId,
      batchCommitmentDigestSha256:
        fixture.commitment.commitmentDigestSha256,
      trustStoreDigest: fixture.trustStoreDigest,
      createdAt: fixture.commitment.createdAt,
      closesAt: fixture.commitment.closesAt,
      receiptDigestSha256: expect.stringMatching(/^[a-f0-9]{64}$/),
    });
    const serialized = JSON.stringify(signedTicket.ticket);
    for (const leaked of [
      "candidate",
      "baseline",
      "sourceRunId",
      "sourcePlanId",
      "renderReceiptDigest",
      "renderTrustStoreDigest",
      "sessionNonce",
      "labelMapping",
    ]) {
      expect(serialized).not.toContain(leaked);
    }
    expect(validateHumanReviewPresentationTicketForReviewer({
      signedBatchReceipt: fixture.signedReceipt,
      signedTicket,
      observedMediaByLabel: signedTicket.ticket.mediaByLabel,
      trustedKeys: fixture.trustedKeys,
      expectedTrustStoreDigest: fixture.trustStoreDigest,
      observedAt: "2026-07-26T00:10:00.000Z",
    }).valid).toBe(true);
    expect(validateHumanReviewPresentationTicketForReviewer({
      signedBatchReceipt: fixture.signedReceipt,
      signedTicket,
      observedMediaByLabel: signedTicket.ticket.mediaByLabel,
      trustedKeys: fixture.trustedKeys,
      expectedTrustStoreDigest: sha("9"),
      observedAt: "2026-07-26T00:10:00.000Z",
    }).errors).toEqual(expect.arrayContaining([
      expect.objectContaining({ code: "TRUST_STORE_MISMATCH" }),
    ]));
    expect(validateHumanReviewPresentationTicket({
      signedCommitment: fixture.signedCommitment,
      signedTicket,
      observedMediaByLabel: signedTicket.ticket.mediaByLabel,
      trustedKeys: fixture.trustedKeys,
      observedAt: "2026-07-26T00:10:00.000Z",
    }).valid).toBe(true);

    const swapped = {
      A: signedTicket.ticket.mediaByLabel.B,
      B: signedTicket.ticket.mediaByLabel.A,
    };
    expect(validateHumanReviewPresentationTicketForReviewer({
      signedBatchReceipt: fixture.signedReceipt,
      signedTicket,
      observedMediaByLabel: swapped,
      trustedKeys: fixture.trustedKeys,
      expectedTrustStoreDigest: fixture.trustStoreDigest,
      observedAt: "2026-07-26T00:10:00.000Z",
    })).toMatchObject({
      valid: false,
      errors: expect.arrayContaining([
        expect.objectContaining({ code: "OBSERVED_MEDIA_MISMATCH" }),
      ]),
    });
  });

  it("rejects leaking fields and a re-signed ticket with exchanged media mapping", () => {
    const fixture = campaignFixture();
    const leaking = structuredClone(fixture.evidence) as
      HumanReviewCampaignEvidence & {
        signedTickets: Array<{
          ticket: Record<string, unknown>;
        }>;
      };
    leaking.signedTickets[0].ticket.candidate = candidate;
    refreshEvidenceDigest(leaking);
    expect(validateFixture(fixture, leaking).errors).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ code: "UNKNOWN_FIELD" }),
      ]),
    );

    const exchanged = structuredClone(fixture.evidence);
    const ticket = exchanged.signedTickets[0].ticket;
    [ticket.mediaByLabel.A, ticket.mediaByLabel.B] = [
      ticket.mediaByLabel.B,
      ticket.mediaByLabel.A,
    ];
    ticket.ticketDigestSha256 =
      digestHumanReviewPresentationTicket(ticket);
    exchanged.signedTickets[0] =
      signHumanReviewPresentationTicket({
        ticket,
        keyId: "coordinator-key",
        privateKey: fixture.coordinator.privatePem,
      });
    refreshEvidenceDigest(exchanged);
    const result = validateFixture(fixture, exchanged);
    expect(result.valid).toBe(false);
    expect(result.errors).toEqual(expect.arrayContaining([
      expect.objectContaining({
        code: "TICKET_MEDIA_MAPPING_MISMATCH",
      }),
    ]));
  });

  it("rejects wrong seed and an assignment using a later matching nonce", () => {
    const fixture = campaignFixture();
    expect(() => buildHumanReviewBatchCommitment({
      campaignId: "campaign-weak-seed",
      batchId: "batch-weak-seed",
      runId: "run-1",
      caseId: "case-1",
      planId: "plan-1",
      trustStoreDigest: fixture.trustStoreDigest,
      roster: fixture.commitment.roster,
      candidateMedia: candidate,
      baselineMedia: baseline,
      coordinatorSeed:
        "predictable_seed_00000000000000000000",
      createdAt: "2026-07-26T00:00:00.000Z",
      closesAt: "2026-07-26T01:00:00.000Z",
    })).toThrow(/canonical base64url encoding of exactly 32 bytes/);

    const wrongSeedEvidence = structuredClone(fixture.evidence);
    const wrongReveal = structuredClone(
      wrongSeedEvidence.signedReveal.reveal,
    );
    wrongReveal.coordinatorSeed =
      Buffer.alloc(32, 8).toString("base64url");
    wrongReveal.revealDigestSha256 =
      digestHumanReviewBatchReveal(wrongReveal);
    wrongSeedEvidence.signedReveal =
      signHumanReviewBatchReveal({
        reveal: wrongReveal,
        keyId: "coordinator-key",
        privateKey: fixture.coordinator.privatePem,
      });
    refreshEvidenceDigest(wrongSeedEvidence);
    expect(validateFixture(fixture, wrongSeedEvidence).errors).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          code: "SEED_OR_ALLOCATION_INVALID",
        }),
      ]),
    );

    const allocation = fixture.allocations[0];
    let alternativeNonce = "";
    for (let index = 0; index < 10_000; index += 1) {
      const nonce =
        `alternate_session_nonce_${index.toString().padStart(24, "0")}`;
      const presentation = deriveHumanReviewPresentation({
        sessionNonce: nonce,
        assignmentId: allocation.assignmentId,
        reviewerId: allocation.reviewerId,
      });
      if (
        nonce !== allocation.sessionNonce
        && JSON.stringify(presentation)
          === JSON.stringify(allocation.presentation)
      ) {
        alternativeNonce = nonce;
        break;
      }
    }
    expect(alternativeNonce).not.toBe("");
    const nonFirstAssignment = buildHumanReviewAssignment({
      ...fixture.signedAssignments[0].assignment,
      sessionNonce: alternativeNonce,
      assignmentDigestSha256: undefined,
    } as never);
    const nonFirstSigned = signHumanReviewAssignment({
      assignment: nonFirstAssignment,
      keyId: "coordinator-key",
      privateKey: fixture.coordinator.privatePem,
    });
    expect(() =>
      buildHumanReviewPresentationTicket({
        commitment: fixture.commitment,
        coordinatorSeed,
        signedAssignment: nonFirstSigned,
        issuedAt: "2026-07-26T00:02:00.000Z",
      })
    ).toThrow(/first derived allocation/);
  });

  it("rejects duplicate session nonce and a missing formal response", () => {
    const fixture = campaignFixture();
    const duplicateNonce = fixture.allocations[0].sessionNonce;
    const second = fixture.signedAssignments[1].assignment;
    const duplicatePresentation = deriveHumanReviewPresentation({
      sessionNonce: duplicateNonce,
      assignmentId: second.assignmentId,
      reviewerId: second.reviewerId,
    });
    const duplicateAssignment = buildHumanReviewAssignment({
      assignmentId: second.assignmentId,
      sessionNonce: duplicateNonce,
      runId: second.runId,
      caseId: second.caseId,
      planId: second.planId,
      reviewerId: second.reviewerId,
      media: second.media,
      labelMapping: duplicatePresentation.labelMapping,
      presentedOrder: duplicatePresentation.presentedOrder,
      createdAt: second.createdAt,
      expiresAt: second.expiresAt,
    });
    const signedDuplicateAssignment = signHumanReviewAssignment({
      assignment: duplicateAssignment,
      keyId: "coordinator-key",
      privateKey: fixture.coordinator.privatePem,
    });
    const duplicateResponse = buildHumanReviewResponse({
      assignment: duplicateAssignment,
      reviewerId: duplicateAssignment.reviewerId,
      vote: "A",
      ratings,
      reviewedAt: "2026-07-26T00:11:00.000Z",
    });
    const signedDuplicateResponse = signHumanReviewResponse({
      response: duplicateResponse,
      keyId: "reviewer-key-1",
      signerRole: "reviewer",
      privateKey: fixture.reviewerKeys[1].privatePem,
    });
    const duplicateBundle = buildHumanReviewBundle({
      ...fixture.bundle,
      reviews: fixture.bundle.reviews.map((review, index) =>
        index === 1
          ? {
            signedAssignment: signedDuplicateAssignment,
            signedResponse: signedDuplicateResponse,
          }
          : review
      ),
    });
    expect(validateFixture(
      fixture,
      fixture.evidence,
      duplicateBundle,
    ).errors).toEqual(expect.arrayContaining([
      expect.objectContaining({ code: "REVIEW_BUNDLE_INVALID" }),
    ]));

    const missingBundle = buildHumanReviewBundle({
      runId: fixture.bundle.runId,
      caseId: fixture.bundle.caseId,
      planId: fixture.bundle.planId,
      trustStoreDigest: fixture.bundle.trustStoreDigest,
      reviews: fixture.bundle.reviews.slice(0, -1),
      recordedAt: fixture.bundle.recordedAt,
    });
    expect(validateFixture(
      fixture,
      fixture.evidence,
      missingBundle,
    ).errors).toEqual(expect.arrayContaining([
      expect.objectContaining({ code: "REVIEW_BUNDLE_INVALID" }),
      expect.objectContaining({ code: "INCOMPLETE_RESPONSES" }),
    ]));
  });

  it("detects deleted, reordered, and truncated signed log chains", () => {
    const fixture = campaignFixture();

    const deleted = structuredClone(fixture.evidence);
    deleted.logEntries.splice(2, 1);
    refreshEvidenceDigest(deleted);
    expect(validateFixture(fixture, deleted).errors).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ code: "LOG_INCOMPLETE" }),
        expect.objectContaining({ code: "LOG_CHAIN_INVALID" }),
      ]),
    );

    const reordered = structuredClone(fixture.evidence);
    [reordered.logEntries[1], reordered.logEntries[2]] = [
      reordered.logEntries[2],
      reordered.logEntries[1],
    ];
    refreshEvidenceDigest(reordered);
    expect(validateFixture(fixture, reordered).errors).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ code: "LOG_CHAIN_INVALID" }),
      ]),
    );

    const truncated = structuredClone(fixture.evidence);
    truncated.logEntries.pop();
    truncated.finalLogHeadDigestSha256 =
      truncated.logEntries.at(-1)!.entry.entryDigestSha256;
    refreshEvidenceDigest(truncated);
    expect(validateFixture(fixture, truncated).errors).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ code: "LOG_INCOMPLETE" }),
        expect.objectContaining({ code: "LOG_HEAD_MISMATCH" }),
      ]),
    );

    const sparseTickets = structuredClone(fixture.evidence);
    const ticketArray = new Array(
      sparseTickets.signedTickets.length,
    ) as typeof sparseTickets.signedTickets;
    sparseTickets.signedTickets.forEach((ticket, index) => {
      if (index !== 1) ticketArray[index] = ticket;
    });
    sparseTickets.signedTickets = ticketArray;
    expect(validateFixture(fixture, sparseTickets).errors).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ code: "TICKETS_INVALID" }),
      ]),
    );

    const sparseLogs = structuredClone(fixture.evidence);
    const logArray = new Array(
      sparseLogs.logEntries.length,
    ) as typeof sparseLogs.logEntries;
    sparseLogs.logEntries.forEach((entry, index) => {
      if (index !== 1) logArray[index] = entry;
    });
    sparseLogs.logEntries = logArray;
    expect(validateFixture(fixture, sparseLogs).errors).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ code: "LOG_INVALID" }),
      ]),
    );
  });

  it("formal evidence rejects coordinator-signed responses", () => {
    const fixture = campaignFixture();
    const coordinatorResponse = signHumanReviewResponse({
      response: fixture.signedResponses[0].response,
      keyId: "coordinator-key",
      signerRole: "trusted_coordinator",
      privateKey: fixture.coordinator.privatePem,
    });
    const coordinatorBundle: HumanReviewBundle =
      buildHumanReviewBundle({
        runId: fixture.bundle.runId,
        caseId: fixture.bundle.caseId,
        planId: fixture.bundle.planId,
        trustStoreDigest: fixture.bundle.trustStoreDigest,
        reviews: fixture.bundle.reviews.map((review, index) =>
          index === 0
            ? { ...review, signedResponse: coordinatorResponse }
            : review
        ),
        recordedAt: fixture.bundle.recordedAt,
      });
    const result = validateFixture(
      fixture,
      fixture.evidence,
      coordinatorBundle,
    );
    expect(result.valid).toBe(false);
    expect(result.errors).toEqual(expect.arrayContaining([
      expect.objectContaining({ code: "REVIEW_BUNDLE_INVALID" }),
    ]));
  });

  it("fails safely on cycles and non-finite values", () => {
    const fixture = campaignFixture();
    const cyclic = structuredClone(fixture.evidence) as unknown as
      Record<string, unknown>;
    cyclic.extra = cyclic;
    expect(() => validateFixture(fixture, cyclic)).not.toThrow();
    expect(validateFixture(fixture, cyclic).valid).toBe(false);

    const nonFinite = structuredClone(fixture.evidence);
    nonFinite.logEntries[1].entry.sequence = Number.NaN;
    expect(() => validateFixture(fixture, nonFinite)).not.toThrow();
    expect(validateFixture(fixture, nonFinite).valid).toBe(false);
  });
});
