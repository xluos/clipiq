import { describe, expect, it } from "vitest";
import {
  aggregateEditorialFinalChoice,
  buildEditorialFinalChoiceArtifact,
  buildEditorialHumanOperationsArtifact,
  validateEditorialFinalChoiceArtifact,
  validateEditorialHumanOperationsArtifact,
  type EditorialBlindReview,
  type EditorialFinalChoicePayload,
  type EditorialHumanOperationCategory,
  type EditorialHumanOperationEvent,
  type EditorialHumanOperationsPayload,
} from "../electron/editorial/human-evaluation-artifacts";

const RUN_ID = "run-case-1-seed-1";
const CASE_ID = "case-1";
const PLAN_ID = "plan-1";
const CANDIDATE_SHA = "a".repeat(64);
const BASELINE_SHA = "b".repeat(64);
const REVIEW_BUNDLE_SHA = "7".repeat(64);
const REVIEW_TRUST_SHA = "8".repeat(64);

function operationEvents(): EditorialHumanOperationEvent[] {
  const categories: EditorialHumanOperationCategory[] = [
    "delete",
    "delete",
    "replace",
    "trim",
    "trim",
    "trim",
    "subtitle",
    "music",
  ];
  const stateDigests = ["c", "d", "e", "f", "0", "1", "2", "3", "4"]
    .map((character) => character.repeat(64));
  return categories.map((category, index) => ({
    operationId: `operation-${index + 1}`,
    sequence: index + 1,
    category,
    targetRef: `timeline:${category}:${index + 1}`,
    beforeStateSha256: stateDigests[index],
    afterStateSha256: stateDigests[index + 1],
    occurredAt: 1_785_000_000_000 + index,
  }));
}

function humanOperationsPayload(): EditorialHumanOperationsPayload {
  const operations = operationEvents();
  return {
    version: 1,
    runId: RUN_ID,
    caseId: CASE_ID,
    planId: PLAN_ID,
    proxySha256: CANDIDATE_SHA,
    reviewerId: "reviewer-1",
    evidenceStatus: "unattested_self_report",
    startingEditStateSha256: operations[0].beforeStateSha256,
    operations,
    counts: {
      delete: 2,
      replace: 1,
      reorder: 0,
      trim: 3,
      subtitle: 1,
      music: 1,
    },
    totalCount: 8,
    editingTimeSec: 420,
    publishable: true,
    finalOutput: {
      editStateSha256: operations.at(-1)!.afterStateSha256,
      mediaSha256: "5".repeat(64),
      bytes: 456_789,
      ffprobeDocumentDigest: "6".repeat(64),
    },
    recordedAt: 1_785_000_000_100,
  };
}

function ratings(value: number) {
  return {
    structure: value,
    pacing: value,
    authenticity: value,
    broll: value,
    sound: value,
  };
}

function review(
  reviewerId: string,
  vote: EditorialBlindReview["vote"],
  presentedOrder: EditorialBlindReview["presentedOrder"],
): EditorialBlindReview {
  return {
    reviewerId,
    presentedOrder,
    vote,
    ratings: {
      a: ratings(4),
      b: ratings(3),
    },
    reviewedAt: 1_785_000_000_000,
  };
}

function finalChoicePayload(): EditorialFinalChoicePayload {
  const bindings = {
    a: { role: "candidate" as const, sha256: CANDIDATE_SHA },
    b: { role: "baseline" as const, sha256: BASELINE_SHA },
  };
  const reviews = [
    review("reviewer-1", "a", ["a", "b"]),
    review("reviewer-2", "a", ["b", "a"]),
    review("reviewer-3", "b", ["a", "b"]),
  ];
  return {
    version: 1,
    runId: RUN_ID,
    caseId: CASE_ID,
    planId: PLAN_ID,
    blind: true,
    reviewBundleDigest: REVIEW_BUNDLE_SHA,
    reviewTrustStoreDigest: REVIEW_TRUST_SHA,
    bindings,
    reviews,
    aggregate: aggregateEditorialFinalChoice(bindings, reviews),
    frozenVideoSha256: CANDIDATE_SHA,
    recordedAt: 1_785_000_000_001,
  };
}

describe("human evaluation artifacts", () => {
  it("freezes and validates recomputed human operation counts", () => {
    const artifact = buildEditorialHumanOperationsArtifact(
      humanOperationsPayload(),
    );
    const result = validateEditorialHumanOperationsArtifact(artifact, {
      expectedRunId: RUN_ID,
      expectedCaseId: CASE_ID,
      expectedPlanId: PLAN_ID,
      expectedCandidateProxySha256: CANDIDATE_SHA,
    });
    expect(result.valid).toBe(true);
    expect(result.metadata).toMatchObject({
      totalCount: 8,
      operationEventCount: 8,
      evidenceStatus: "unattested_self_report",
      finalMediaSha256: "5".repeat(64),
      editingTimeSec: 420,
      proxySha256: CANDIDATE_SHA,
    });
  });

  it("rejects self-reported operation totals and stale digests", () => {
    const artifact = buildEditorialHumanOperationsArtifact(
      humanOperationsPayload(),
    );
    const result = validateEditorialHumanOperationsArtifact({
      ...artifact,
      totalCount: 99,
    });
    expect(result.valid).toBe(false);
    expect(result.errors.map((item) => item.code)).toEqual(
      expect.arrayContaining(["TOTAL_COUNT_MISMATCH", "DIGEST_MISMATCH"]),
    );
  });

  it("binds human operations to the exact candidate proxy", () => {
    const artifact = buildEditorialHumanOperationsArtifact(
      humanOperationsPayload(),
    );
    const result = validateEditorialHumanOperationsArtifact(artifact, {
      expectedCandidateProxySha256: "c".repeat(64),
    });
    expect(result.valid).toBe(false);
    expect(result.errors.map((item) => item.code)).toContain(
      "PROXY_DIGEST_MISMATCH",
    );
  });

  it("recomputes counts from a contiguous edit-state event chain", () => {
    const payload = humanOperationsPayload();
    payload.operations[1] = {
      ...payload.operations[1],
      beforeStateSha256: "9".repeat(64),
    };
    payload.counts.delete = 1;
    const artifact = buildEditorialHumanOperationsArtifact(payload);
    const result = validateEditorialHumanOperationsArtifact(artifact);
    expect(result.valid).toBe(false);
    expect(result.errors.map((item) => item.code)).toEqual(
      expect.arrayContaining([
        "OPERATION_CHAIN_INVALID",
        "OPERATION_COUNT_MISMATCH",
      ]),
    );
  });

  it("recomputes a blind majority and freezes the winning media digest", () => {
    const artifact = buildEditorialFinalChoiceArtifact(
      finalChoicePayload(),
    );
    const result = validateEditorialFinalChoiceArtifact(artifact, {
      expectedRunId: RUN_ID,
      expectedCaseId: CASE_ID,
      expectedPlanId: PLAN_ID,
      expectedCandidateProxySha256: CANDIDATE_SHA,
      expectedReviewBundleDigest: REVIEW_BUNDLE_SHA,
      expectedReviewTrustStoreDigest: REVIEW_TRUST_SHA,
    });
    expect(result.valid).toBe(true);
    expect(result.metadata).toMatchObject({
      reviewCount: 3,
      blind: true,
      winner: "candidate",
      frozenVideoSha256: CANDIDATE_SHA,
      reviewBundleDigest: REVIEW_BUNDLE_SHA,
      reviewTrustStoreDigest: REVIEW_TRUST_SHA,
    });
    expect(artifact.aggregate).toMatchObject({
      reviewCount: 3,
      decisiveReviewCount: 3,
      voteAgreementRate: 2 / 3,
    });
  });

  it("rejects duplicate reviewers and forged aggregate results", () => {
    const payload = finalChoicePayload();
    payload.reviews[1] = {
      ...payload.reviews[1],
      reviewerId: payload.reviews[0].reviewerId,
    };
    const artifact = buildEditorialFinalChoiceArtifact({
      ...payload,
      aggregate: {
        reviewCount: 3,
        decisiveReviewCount: 3,
        baselineVotes: 3,
        candidateVotes: 0,
        tieVotes: 0,
        neitherVotes: 0,
        voteAgreementRate: 1,
        winner: "baseline",
      },
      frozenVideoSha256: BASELINE_SHA,
    });
    const result = validateEditorialFinalChoiceArtifact(artifact);
    expect(result.valid).toBe(false);
    expect(result.errors.map((item) => item.code)).toEqual(
      expect.arrayContaining(["REVIEWER_ID_INVALID", "AGGREGATE_MISMATCH"]),
    );
  });

  it("does not freeze either video without a strict majority", () => {
    const payload = finalChoicePayload();
    payload.reviews = [
      review("reviewer-1", "a", ["a", "b"]),
      review("reviewer-2", "b", ["b", "a"]),
      review("reviewer-3", "tie", ["a", "b"]),
    ];
    payload.aggregate = aggregateEditorialFinalChoice(
      payload.bindings,
      payload.reviews,
    );
    delete payload.frozenVideoSha256;
    const artifact = buildEditorialFinalChoiceArtifact(payload);
    const result = validateEditorialFinalChoiceArtifact(artifact);
    expect(result.valid).toBe(true);
    expect(result.metadata?.winner).toBe("inconclusive");

    const forged = {
      ...artifact,
      frozenVideoSha256: CANDIDATE_SHA,
    };
    const forgedResult = validateEditorialFinalChoiceArtifact(forged);
    expect(forgedResult.valid).toBe(false);
    expect(forgedResult.errors.map((item) => item.code)).toEqual(
      expect.arrayContaining(["FROZEN_VIDEO_MISMATCH", "DIGEST_MISMATCH"]),
    );
  });

  it("requires the A/B baseline to match the independently frozen identity", () => {
    const artifact = buildEditorialFinalChoiceArtifact(
      finalChoicePayload(),
    );
    const result = validateEditorialFinalChoiceArtifact(artifact, {
      expectedCandidateProxySha256: CANDIDATE_SHA,
      expectedBaselineProxySha256: "c".repeat(64),
    });
    expect(result.valid).toBe(false);
    expect(result.errors.map((item) => item.code)).toContain(
      "BASELINE_DIGEST_MISMATCH",
    );
  });

  it("returns structured invalid results for non-canonical payloads", () => {
    const artifact = buildEditorialFinalChoiceArtifact(
      finalChoicePayload(),
    ) as unknown as Record<string, unknown>;
    artifact.loop = artifact;
    const result = validateEditorialFinalChoiceArtifact(artifact);
    expect(result.valid).toBe(false);
    expect(result.errors.map((item) => item.code)).toEqual(
      expect.arrayContaining(["UNKNOWN_FIELD", "DIGEST_PAYLOAD_INVALID"]),
    );

    const human = buildEditorialHumanOperationsArtifact(
      humanOperationsPayload(),
    ) as unknown as Record<string, unknown>;
    human.recordedAt = Number.NaN;
    const humanResult = validateEditorialHumanOperationsArtifact(human);
    expect(humanResult.valid).toBe(false);
    expect(humanResult.errors.map((item) => item.code)).toEqual(
      expect.arrayContaining([
        "RECORDED_AT_INVALID",
        "DIGEST_PAYLOAD_INVALID",
      ]),
    );
  });
});
