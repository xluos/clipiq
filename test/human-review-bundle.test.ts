import { generateKeyPairSync } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  buildHumanReviewAssignment,
  buildHumanReviewResponse,
  deriveHumanReviewPresentation,
  signHumanReviewAssignment,
  signHumanReviewResponse,
  type HumanReviewMediaBinding,
  type HumanReviewVariant,
  type TrustedHumanReviewKey,
} from "../electron/editorial/human-review-attestation";
import {
  buildHumanReviewBundle,
  humanReviewDecisions,
  type HumanReviewBundle,
  type HumanReviewBundleItem,
  validateHumanReviewBundle,
} from "../electron/editorial/human-review-bundle";
import {
  aggregateEditorialFinalChoice,
  buildEditorialFinalChoiceArtifact,
  editorialBlindReviewsFromNormalizedDecisions,
  validateEditorialFinalChoiceArtifact,
} from "../electron/editorial/human-evaluation-artifacts";

const sha = (character: string): string => character.repeat(64);
const candidate: HumanReviewMediaBinding = {
  sourceRunId: "run-1",
  sourcePlanId: "plan-1",
  sha256: sha("a"),
  bytes: 12_345,
  ffprobeDocumentDigest: sha("b"),
  renderConfigurationSha256: sha("c"),
  renderReceiptDigest: sha("d"),
  renderTrustStoreDigest: sha("7"),
};
const baseline: HumanReviewMediaBinding = {
  sourceRunId: "baseline-run-1",
  sourcePlanId: "baseline-plan-1",
  sha256: sha("e"),
  bytes: 23_456,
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

function coordinatorFixture() {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const privatePem = privateKey.export({
    type: "pkcs8",
    format: "pem",
  }).toString();
  const publicPem = publicKey.export({
    type: "spki",
    format: "pem",
  }).toString();
  const trustedKey: TrustedHumanReviewKey = {
    keyId: "coordinator-key",
    role: "trusted_coordinator",
    publicKey: publicPem,
  };
  return { privatePem, trustedKey };
}

function signedReview(input: {
  index: number;
  privateKey: string;
  preferred: HumanReviewVariant;
  baselineMedia?: HumanReviewMediaBinding;
}) {
  const reviewerKeys = generateKeyPairSync("ed25519");
  const reviewerPrivatePem = reviewerKeys.privateKey.export({
    type: "pkcs8",
    format: "pem",
  }).toString();
  const reviewerPublicPem = reviewerKeys.publicKey.export({
    type: "spki",
    format: "pem",
  }).toString();
  const reviewerId = `reviewer-${input.index}`;
  const assignmentId = `assignment-${input.index}`;
  const sessionNonce = `review_session_nonce_${input.index
    .toString()
    .padStart(20, "0")}`;
  const presentation = deriveHumanReviewPresentation({
    assignmentId,
    sessionNonce,
    reviewerId,
  });
  const assignment = buildHumanReviewAssignment({
    assignmentId,
    sessionNonce,
    runId: "run-1",
    caseId: "case-1",
    planId: "plan-1",
    reviewerId,
    media: {
      candidate,
      baseline: input.baselineMedia || baseline,
    },
    labelMapping: presentation.labelMapping,
    presentedOrder: presentation.presentedOrder,
    createdAt: `2026-07-26T02:0${input.index}:00.000Z`,
    expiresAt: "2026-07-26T02:30:00.000Z",
  });
  const vote = assignment.labelMapping.A === input.preferred ? "A" : "B";
  const response = buildHumanReviewResponse({
    assignment,
    reviewerId,
    vote,
    ratings,
    reviewedAt: `2026-07-26T02:1${input.index}:00.000Z`,
  });
  return {
    review: {
      signedAssignment: signHumanReviewAssignment({
        assignment,
        keyId: "coordinator-key",
        privateKey: input.privateKey,
      }),
      signedResponse: signHumanReviewResponse({
        response,
        keyId: `reviewer-key-${input.index}`,
        signerRole: "reviewer",
        privateKey: reviewerPrivatePem,
      }),
    },
    trustedReviewerKey: {
      keyId: `reviewer-key-${input.index}`,
      role: "reviewer",
      reviewerId,
      publicKey: reviewerPublicPem,
    } satisfies TrustedHumanReviewKey,
  };
}

describe("human review bundle", () => {
  it("verifies signed assignments and normalizes label votes by media role", () => {
    const coordinator = coordinatorFixture();
    const signedReviews = [
      signedReview({
        index: 1,
        privateKey: coordinator.privatePem,
        preferred: "candidate",
      }),
      signedReview({
        index: 2,
        privateKey: coordinator.privatePem,
        preferred: "candidate",
      }),
      signedReview({
        index: 3,
        privateKey: coordinator.privatePem,
        preferred: "baseline",
      }),
    ];
    const reviews = signedReviews.map((item) => item.review);
    const bundle = buildHumanReviewBundle({
      runId: "run-1",
      caseId: "case-1",
      planId: "plan-1",
      trustStoreDigest: sha("9"),
      reviews,
      recordedAt: "2026-07-26T03:00:00.000Z",
    });
    const result = validateHumanReviewBundle(bundle, {
      trustedKeys: [
        coordinator.trustedKey,
        ...signedReviews.map((item) => item.trustedReviewerKey),
      ],
      expectedTrustStoreDigest: sha("9"),
      expectedRunId: "run-1",
      expectedCaseId: "case-1",
      expectedPlanId: "plan-1",
      expectedCandidateMedia: candidate,
      expectedBaselineMedia: baseline,
      minReviewCount: 3,
    });
    expect(result.valid).toBe(true);
    expect(result.metadata).toMatchObject({
      reviewCount: 3,
      candidateMedia: candidate,
      baselineMedia: baseline,
    });
    expect(
      result.metadata?.normalizedReviews.map((review) => review.vote),
    ).toEqual(["candidate", "candidate", "baseline"]);
    expect(result.metadata?.assignmentIds).toHaveLength(3);
    expect(result.metadata?.sessionNonces).toHaveLength(3);

    const bindings = {
      a: { role: "candidate" as const, sha256: candidate.sha256 },
      b: { role: "baseline" as const, sha256: baseline.sha256 },
    };
    const finalReviews = editorialBlindReviewsFromNormalizedDecisions(
      humanReviewDecisions(result.metadata!.normalizedReviews),
      bindings,
    );
    const finalChoice = buildEditorialFinalChoiceArtifact({
      version: 1,
      runId: "run-1",
      caseId: "case-1",
      planId: "plan-1",
      blind: true,
      reviewBundleDigest: bundle.bundleDigestSha256,
      reviewTrustStoreDigest: sha("9"),
      bindings,
      reviews: finalReviews,
      aggregate: aggregateEditorialFinalChoice(bindings, finalReviews),
      frozenVideoSha256: candidate.sha256,
      recordedAt: Date.parse(bundle.recordedAt),
    });
    const finalValidation = validateEditorialFinalChoiceArtifact(
      finalChoice,
      {
        expectedReviewBundleDigest: bundle.bundleDigestSha256,
        expectedReviewTrustStoreDigest: sha("9"),
        expectedCandidateProxySha256: candidate.sha256,
        expectedBaselineProxySha256: baseline.sha256,
      },
    );
    expect(finalValidation.valid).toBe(true);
    expect(finalValidation.metadata?.normalizedDecisionsDigest).toBe(
      result.metadata?.normalizedDecisionsDigest,
    );
  });

  it("rejects reviewer/session replay and inconsistent baseline media", () => {
    const coordinator = coordinatorFixture();
    const first = signedReview({
      index: 1,
      privateKey: coordinator.privatePem,
      preferred: "candidate",
    });
    const changedBaseline = {
      ...baseline,
      sha256: sha("3"),
    };
    const inconsistent = signedReview({
      index: 2,
      privateKey: coordinator.privatePem,
      preferred: "candidate",
      baselineMedia: changedBaseline,
    });
    const bundle = buildHumanReviewBundle({
      runId: "run-1",
      caseId: "case-1",
      planId: "plan-1",
      trustStoreDigest: sha("9"),
      reviews: [first.review, first.review, inconsistent.review],
      recordedAt: "2026-07-26T03:00:00.000Z",
    });
    const result = validateHumanReviewBundle(bundle, {
      trustedKeys: [
        coordinator.trustedKey,
        first.trustedReviewerKey,
        inconsistent.trustedReviewerKey,
      ],
      expectedTrustStoreDigest: sha("9"),
    });
    expect(result.valid).toBe(false);
    expect(result.errors.map((issue) => issue.code)).toEqual(
      expect.arrayContaining([
        "REVIEWER_REPLAY",
        "ASSIGNMENT_REPLAY",
        "SESSION_REPLAY",
        "RESPONSE_REPLAY",
        "MEDIA_IDENTITY_MISMATCH",
      ]),
    );
  });

  it("rejects sparse review arrays and counts only parsed reviews", () => {
    const coordinator = coordinatorFixture();
    const review = signedReview({
      index: 1,
      privateKey: coordinator.privatePem,
      preferred: "candidate",
    });
    const bundle = buildHumanReviewBundle({
      runId: "run-1",
      caseId: "case-1",
      planId: "plan-1",
      trustStoreDigest: sha("9"),
      reviews: [review.review],
      recordedAt: "2026-07-26T03:00:00.000Z",
    });
    const sparseReviews = new Array<HumanReviewBundleItem>(4);
    sparseReviews[0] = bundle.reviews[0];
    const sparseBundle: HumanReviewBundle = {
      ...bundle,
      reviews: sparseReviews,
    };

    const result = validateHumanReviewBundle(sparseBundle, {
      trustedKeys: [
        coordinator.trustedKey,
        review.trustedReviewerKey,
      ],
      expectedTrustStoreDigest: sha("9"),
      minReviewCount: 4,
    });
    expect(result.valid).toBe(false);
    expect(result.metadata).toBeUndefined();
    expect(result.errors).toEqual(expect.arrayContaining([
      expect.objectContaining({ code: "REVIEWS_SPARSE" }),
      expect.objectContaining({ code: "REVIEW_COUNT_INSUFFICIENT" }),
    ]));
  });

  it("fails safely without external trust and on cyclic input", () => {
    const coordinator = coordinatorFixture();
    const review = signedReview({
      index: 1,
      privateKey: coordinator.privatePem,
      preferred: "candidate",
    });
    const bundle = buildHumanReviewBundle({
      runId: "run-1",
      caseId: "case-1",
      planId: "plan-1",
      trustStoreDigest: sha("9"),
      reviews: [review.review],
      recordedAt: "2026-07-26T03:00:00.000Z",
    });
    const noTrust = validateHumanReviewBundle(bundle);
    expect(noTrust.valid).toBe(false);
    expect(noTrust.errors.map((issue) => issue.code)).toContain(
      "TRUST_KEYS_MISSING",
    );

    const cyclic = structuredClone(bundle) as unknown as Record<
      string,
      unknown
    >;
    cyclic.extra = cyclic;
    const cyclicResult = validateHumanReviewBundle(cyclic, {
      trustedKeys: [
        coordinator.trustedKey,
        review.trustedReviewerKey,
      ],
    });
    expect(cyclicResult.valid).toBe(false);
    expect(cyclicResult.errors.map((issue) => issue.code)).toEqual(
      expect.arrayContaining(["UNKNOWN_FIELD", "DIGEST_PAYLOAD_INVALID"]),
    );
  });
});
