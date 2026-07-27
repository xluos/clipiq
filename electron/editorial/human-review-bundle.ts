import { createHash } from "node:crypto";
import {
  canonicalHumanReviewJson,
  inspectSignedHumanReviewAssignment,
  inspectSignedHumanReviewResponse,
  validateHumanReviewResponse,
  type HumanReviewMediaBinding,
  type HumanReviewVariant,
  type SignedHumanReviewAssignment,
  type SignedHumanReviewResponse,
  type TrustedHumanReviewKey,
} from "./human-review-attestation";

export const HUMAN_REVIEW_BUNDLE_SCHEMA =
  "clipiq.human-review-bundle/v1" as const;

const BUNDLE_DIGEST_DOMAIN = "clipiq/human-review/bundle/v1";
const NORMALIZED_REVIEWS_DIGEST_DOMAIN =
  "clipiq/human-review/normalized-reviews/v1";
const NORMALIZED_DECISIONS_DIGEST_DOMAIN =
  "clipiq/human-review/normalized-decisions/v1";
const SHA256_PATTERN = /^[a-f0-9]{64}$/;
const ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:@/-]{0,255}$/;

export type HumanReviewBundleItem = {
  signedAssignment: SignedHumanReviewAssignment;
  signedResponse: SignedHumanReviewResponse;
};

export type HumanReviewBundlePayload = {
  schemaVersion: typeof HUMAN_REVIEW_BUNDLE_SCHEMA;
  runId: string;
  caseId: string;
  planId: string;
  trustStoreDigest: string;
  reviews: HumanReviewBundleItem[];
  recordedAt: string;
};

export type HumanReviewBundle = HumanReviewBundlePayload & {
  bundleDigestSha256: string;
};

export type NormalizedHumanReviewVote =
  | HumanReviewVariant
  | "tie"
  | "neither";

export type NormalizedHumanReview = {
  reviewerId: string;
  assignmentId: string;
  sessionNonce: string;
  assignmentDigestSha256: string;
  responseDigestSha256: string;
  assignmentSignerKeyId: string;
  responseSignerKeyId: string;
  responseSignerRole: "reviewer" | "trusted_coordinator";
  presentedOrder: [HumanReviewVariant, HumanReviewVariant];
  vote: NormalizedHumanReviewVote;
  ratings: {
    candidate: {
      structure: number;
      pacing: number;
      authenticity: number;
      broll: number;
      sound: number;
    };
    baseline: {
      structure: number;
      pacing: number;
      authenticity: number;
      broll: number;
      sound: number;
    };
  };
  reviewedAt: number;
};

export type NormalizedHumanReviewDecision = Pick<
  NormalizedHumanReview,
  "reviewerId" | "presentedOrder" | "vote" | "ratings" | "reviewedAt"
>;

export type HumanReviewBundleValidationOptions = {
  trustedKeys?: readonly TrustedHumanReviewKey[];
  expectedTrustStoreDigest?: string;
  expectedRunId?: string;
  expectedCaseId?: string;
  expectedPlanId?: string;
  expectedCandidateMedia?: HumanReviewMediaBinding;
  expectedBaselineMedia?: HumanReviewMediaBinding;
  minReviewCount?: number;
};

export type HumanReviewBundleIssue = {
  code: string;
  message: string;
  path: string;
};

export type HumanReviewBundleValidationResult = {
  valid: boolean;
  errors: HumanReviewBundleIssue[];
  measuredDigest?: string;
  metadata?: {
    runId: string;
    caseId: string;
    planId: string;
    trustStoreDigest: string;
    reviewCount: number;
    candidateMedia: HumanReviewMediaBinding;
    baselineMedia: HumanReviewMediaBinding;
    normalizedReviews: NormalizedHumanReview[];
    normalizedReviewsDigest: string;
    normalizedDecisionsDigest: string;
    assignmentIds: string[];
    sessionNonces: string[];
    assignmentDigests: string[];
    responseDigests: string[];
  };
};

type PlainRecord = Record<string, unknown>;

function isPlainRecord(value: unknown): value is PlainRecord {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return false;
  }
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function isDenseArray(value: unknown): value is unknown[] {
  if (!Array.isArray(value)) return false;
  for (let index = 0; index < value.length; index += 1) {
    if (!Object.prototype.hasOwnProperty.call(value, index)) return false;
  }
  return true;
}

function addIssue(
  errors: HumanReviewBundleIssue[],
  code: string,
  message: string,
  path: string,
): void {
  errors.push({ code, message, path });
}

function rejectUnknownKeys(
  errors: HumanReviewBundleIssue[],
  value: PlainRecord,
  allowed: readonly string[],
  path: string,
): void {
  const unknown = Object.keys(value).filter((key) => !allowed.includes(key));
  if (unknown.length > 0) {
    addIssue(
      errors,
      "UNKNOWN_FIELD",
      `包含未知字段：${unknown.join(", ")}。`,
      path,
    );
  }
}

function validIdentifier(value: unknown): value is string {
  return typeof value === "string" && ID_PATTERN.test(value);
}

function validSha256(value: unknown): value is string {
  return typeof value === "string" && SHA256_PATTERN.test(value);
}

function canonicalIsoTimestamp(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const milliseconds = Date.parse(value);
  return Number.isFinite(milliseconds)
    && new Date(milliseconds).toISOString() === value;
}

function domainDigest(domain: string, value: unknown): string {
  return createHash("sha256")
    .update(`${domain}\n`, "utf8")
    .update(canonicalHumanReviewJson(value), "utf8")
    .digest("hex");
}

export function digestHumanReviewBundle(
  value: HumanReviewBundlePayload | HumanReviewBundle,
): string {
  const payload = "bundleDigestSha256" in value
    ? Object.fromEntries(
      Object.entries(value).filter(
        ([key]) => key !== "bundleDigestSha256",
      ),
    )
    : value;
  return domainDigest(BUNDLE_DIGEST_DOMAIN, payload);
}

export function digestNormalizedHumanReviews(
  reviews: readonly NormalizedHumanReview[],
): string {
  return domainDigest(NORMALIZED_REVIEWS_DIGEST_DOMAIN, reviews);
}

export function digestNormalizedHumanReviewDecisions(
  reviews: readonly NormalizedHumanReviewDecision[],
): string {
  return domainDigest(NORMALIZED_DECISIONS_DIGEST_DOMAIN, reviews);
}

export function humanReviewDecisions(
  reviews: readonly NormalizedHumanReview[],
): NormalizedHumanReviewDecision[] {
  return reviews.map((review) => ({
    reviewerId: review.reviewerId,
    presentedOrder: [...review.presentedOrder],
    vote: review.vote,
    ratings: {
      candidate: { ...review.ratings.candidate },
      baseline: { ...review.ratings.baseline },
    },
    reviewedAt: review.reviewedAt,
  }));
}

export function buildHumanReviewBundle(
  input: Omit<HumanReviewBundlePayload, "schemaVersion">,
): HumanReviewBundle {
  const payload: HumanReviewBundlePayload = {
    schemaVersion: HUMAN_REVIEW_BUNDLE_SCHEMA,
    runId: input.runId,
    caseId: input.caseId,
    planId: input.planId,
    trustStoreDigest: input.trustStoreDigest,
    reviews: input.reviews.map((review) => ({
      signedAssignment: review.signedAssignment,
      signedResponse: review.signedResponse,
    })),
    recordedAt: input.recordedAt,
  };
  return {
    ...payload,
    bundleDigestSha256: digestHumanReviewBundle(payload),
  };
}

function mediaEqual(
  left: HumanReviewMediaBinding,
  right: HumanReviewMediaBinding,
): boolean {
  return canonicalHumanReviewJson(left) === canonicalHumanReviewJson(right);
}

function normalizedReview(
  signedAssignment: SignedHumanReviewAssignment,
  signedResponse: SignedHumanReviewResponse,
): NormalizedHumanReview {
  const { assignment, signature: assignmentSignature } = signedAssignment;
  const { response, signature: responseSignature } = signedResponse;
  const labelForVariant = (
    variant: HumanReviewVariant,
  ): "A" | "B" => assignment.labelMapping.A === variant ? "A" : "B";
  const candidateLabel = labelForVariant("candidate");
  const baselineLabel = labelForVariant("baseline");
  const vote = response.vote === "A" || response.vote === "B"
    ? assignment.labelMapping[response.vote]
    : response.vote;
  return {
    reviewerId: assignment.reviewerId,
    assignmentId: assignment.assignmentId,
    sessionNonce: assignment.sessionNonce,
    assignmentDigestSha256: assignment.assignmentDigestSha256,
    responseDigestSha256: response.responseDigestSha256,
    assignmentSignerKeyId: assignmentSignature.keyId,
    responseSignerKeyId: responseSignature.keyId,
    responseSignerRole: responseSignature.signerRole,
    presentedOrder: assignment.presentedOrder.map(
      (label) => assignment.labelMapping[label],
    ) as [HumanReviewVariant, HumanReviewVariant],
    vote,
    ratings: {
      candidate: { ...response.ratings[candidateLabel] },
      baseline: { ...response.ratings[baselineLabel] },
    },
    reviewedAt: Date.parse(response.reviewedAt),
  };
}

export function validateHumanReviewBundle(
  value: unknown,
  options: HumanReviewBundleValidationOptions = {},
): HumanReviewBundleValidationResult {
  const errors: HumanReviewBundleIssue[] = [];
  if (!isPlainRecord(value)) {
    return {
      valid: false,
      errors: [{
        code: "ROOT_INVALID",
        message: "human review bundle 必须是普通 JSON 对象。",
        path: "$",
      }],
    };
  }
  rejectUnknownKeys(
    errors,
    value,
    [
      "schemaVersion",
      "runId",
      "caseId",
      "planId",
      "trustStoreDigest",
      "reviews",
      "recordedAt",
      "bundleDigestSha256",
    ],
    "$",
  );
  if (value.schemaVersion !== HUMAN_REVIEW_BUNDLE_SCHEMA) {
    addIssue(
      errors,
      "VERSION_INVALID",
      `schemaVersion 必须为 ${HUMAN_REVIEW_BUNDLE_SCHEMA}。`,
      "$.schemaVersion",
    );
  }
  const runId = value.runId;
  const caseId = value.caseId;
  const planId = value.planId;
  for (const [key, actual, expected] of [
    ["runId", runId, options.expectedRunId],
    ["caseId", caseId, options.expectedCaseId],
    ["planId", planId, options.expectedPlanId],
  ] as const) {
    if (!validIdentifier(actual)) {
      addIssue(
        errors,
        "IDENTITY_INVALID",
        `${key} 不是安全稳定标识。`,
        `$.${key}`,
      );
    } else if (expected && actual !== expected) {
      addIssue(
        errors,
        "IDENTITY_MISMATCH",
        `${key} 与当前评测运行不一致。`,
        `$.${key}`,
      );
    }
  }
  const trustStoreDigest = value.trustStoreDigest;
  if (!validSha256(trustStoreDigest)) {
    addIssue(
      errors,
      "TRUST_STORE_DIGEST_INVALID",
      "trustStoreDigest 必须是小写 SHA-256。",
      "$.trustStoreDigest",
    );
  } else if (
    options.expectedTrustStoreDigest
    && trustStoreDigest !== options.expectedTrustStoreDigest
  ) {
    addIssue(
      errors,
      "TRUST_STORE_MISMATCH",
      "trustStoreDigest 与 out-of-band 信任库不一致。",
      "$.trustStoreDigest",
    );
  }
  if (!canonicalIsoTimestamp(value.recordedAt)) {
    addIssue(
      errors,
      "RECORDED_AT_INVALID",
      "recordedAt 必须是规范 ISO 时间戳。",
      "$.recordedAt",
    );
  }
  const rawReviews = isDenseArray(value.reviews) ? value.reviews : [];
  if (!Array.isArray(value.reviews) || value.reviews.length === 0) {
    addIssue(
      errors,
      "REVIEWS_INVALID",
      "reviews 必须是非空数组。",
      "$.reviews",
    );
  }
  if (Array.isArray(value.reviews) && !isDenseArray(value.reviews)) {
    addIssue(
      errors,
      "REVIEWS_SPARSE",
      "reviews 必须是无空洞的稠密数组。",
      "$.reviews",
    );
  }
  if (
    options.minReviewCount !== undefined
    && (
      !Number.isSafeInteger(options.minReviewCount)
      || options.minReviewCount < 1
    )
  ) {
    addIssue(
      errors,
      "REVIEW_COUNT_INVALID",
      "minReviewCount 必须是正安全整数。",
      "$.reviews",
    );
  }
  if (!options.trustedKeys || options.trustedKeys.length === 0) {
    addIssue(
      errors,
      "TRUST_KEYS_MISSING",
      "缺少 out-of-band 人工评测信任公钥。",
      "$.reviews",
    );
  }

  const reviewerIds = new Set<string>();
  const assignmentIds = new Set<string>();
  const sessionNonces = new Set<string>();
  const assignmentDigests = new Set<string>();
  const responseDigests = new Set<string>();
  const normalizedReviews: NormalizedHumanReview[] = [];
  let candidateMedia: HumanReviewMediaBinding | undefined;
  let baselineMedia: HumanReviewMediaBinding | undefined;

  rawReviews.forEach((rawReview, index) => {
    const reviewPath = `$.reviews[${index}]`;
    if (!isPlainRecord(rawReview)) {
      addIssue(
        errors,
        "REVIEW_INVALID",
        "review 必须是普通 JSON 对象。",
        reviewPath,
      );
      return;
    }
    rejectUnknownKeys(
      errors,
      rawReview,
      ["signedAssignment", "signedResponse"],
      reviewPath,
    );
    const assignmentInspection = inspectSignedHumanReviewAssignment(
      rawReview.signedAssignment,
    );
    const responseInspection = inspectSignedHumanReviewResponse(
      rawReview.signedResponse,
    );
    const verification = validateHumanReviewResponse({
      signedAssignment: rawReview.signedAssignment,
      signedResponse: rawReview.signedResponse,
      trustedKeys: options.trustedKeys || [],
    });
    if (
      !assignmentInspection.valid
      || !responseInspection.valid
      || !verification.valid
    ) {
      addIssue(
        errors,
        "REVIEW_ATTESTATION_INVALID",
        [
          ...(!assignmentInspection.valid
            ? assignmentInspection.errors
            : []),
          ...(!responseInspection.valid ? responseInspection.errors : []),
          ...verification.errors,
        ].join("; "),
        reviewPath,
      );
      return;
    }
    const signedAssignment = assignmentInspection.value;
    const signedResponse = responseInspection.value;
    const { assignment } = signedAssignment;
    const { response } = signedResponse;
    if (
      assignment.runId !== runId
      || assignment.caseId !== caseId
      || assignment.planId !== planId
    ) {
      addIssue(
        errors,
        "REVIEW_IDENTITY_MISMATCH",
        "assignment 未绑定 bundle 的 run/case/plan。",
        `${reviewPath}.signedAssignment`,
      );
    }
    for (const [set, item, code, label] of [
      [reviewerIds, assignment.reviewerId, "REVIEWER_REPLAY", "reviewerId"],
      [assignmentIds, assignment.assignmentId, "ASSIGNMENT_REPLAY", "assignmentId"],
      [sessionNonces, assignment.sessionNonce, "SESSION_REPLAY", "sessionNonce"],
      [
        assignmentDigests,
        assignment.assignmentDigestSha256,
        "ASSIGNMENT_REPLAY",
        "assignment digest",
      ],
      [
        responseDigests,
        response.responseDigestSha256,
        "RESPONSE_REPLAY",
        "response digest",
      ],
    ] as const) {
      if (set.has(item)) {
        addIssue(
          errors,
          code,
          `${label} 在同一 bundle 内重复。`,
          reviewPath,
        );
      }
      set.add(item);
    }
    if (!candidateMedia) candidateMedia = assignment.media.candidate;
    if (!baselineMedia) baselineMedia = assignment.media.baseline;
    if (
      !mediaEqual(candidateMedia, assignment.media.candidate)
      || !mediaEqual(baselineMedia, assignment.media.baseline)
    ) {
      addIssue(
        errors,
        "MEDIA_IDENTITY_MISMATCH",
        "所有评价者必须观看同一 candidate 与 baseline 实物。",
        `${reviewPath}.signedAssignment.assignment.media`,
      );
    }
    if (
      canonicalIsoTimestamp(value.recordedAt)
      && Date.parse(response.reviewedAt) > Date.parse(value.recordedAt)
    ) {
      addIssue(
        errors,
        "RESPONSE_AFTER_BUNDLE",
        "response.reviewedAt 不能晚于 bundle.recordedAt。",
        `${reviewPath}.signedResponse.response.reviewedAt`,
      );
    }
    normalizedReviews.push(
      normalizedReview(signedAssignment, signedResponse),
    );
  });

  if (
    options.minReviewCount !== undefined
    && Number.isSafeInteger(options.minReviewCount)
    && options.minReviewCount >= 1
    && normalizedReviews.length < options.minReviewCount
  ) {
    addIssue(
      errors,
      "REVIEW_COUNT_INSUFFICIENT",
      `实际通过解析与验签的 reviews 未达到要求的 ${
        String(options.minReviewCount)
      } 人。`,
      "$.reviews",
    );
  }
  if (normalizedReviews.length !== rawReviews.length) {
    addIssue(
      errors,
      "REVIEW_COUNT_MISMATCH",
      "每个 reviews 元素都必须完整解析并通过验签。",
      "$.reviews",
    );
  }

  if (
    candidateMedia
    && options.expectedCandidateMedia
    && !mediaEqual(candidateMedia, options.expectedCandidateMedia)
  ) {
    addIssue(
      errors,
      "CANDIDATE_MEDIA_MISMATCH",
      "candidate 媒体身份与当前受信代理不一致。",
      "$.reviews",
    );
  }
  if (
    baselineMedia
    && options.expectedBaselineMedia
    && !mediaEqual(baselineMedia, options.expectedBaselineMedia)
  ) {
    addIssue(
      errors,
      "BASELINE_MEDIA_MISMATCH",
      "baseline 媒体身份与冻结基线不一致。",
      "$.reviews",
    );
  }

  let measuredDigest: string | undefined;
  try {
    measuredDigest = digestHumanReviewBundle(value as HumanReviewBundle);
  } catch (error) {
    addIssue(
      errors,
      "DIGEST_PAYLOAD_INVALID",
      error instanceof Error ? error.message : String(error),
      "$",
    );
  }
  if (
    measuredDigest
    && (
      !validSha256(value.bundleDigestSha256)
      || value.bundleDigestSha256 !== measuredDigest
    )
  ) {
    addIssue(
      errors,
      "DIGEST_MISMATCH",
      "bundleDigestSha256 无法从当前内容重算。",
      "$.bundleDigestSha256",
    );
  }

  const valid = errors.length === 0
    && validIdentifier(runId)
    && validIdentifier(caseId)
    && validIdentifier(planId)
    && validSha256(trustStoreDigest)
    && candidateMedia !== undefined
    && baselineMedia !== undefined;
  return {
    valid,
    errors,
    ...(measuredDigest ? { measuredDigest } : {}),
    ...(valid
      ? {
        metadata: {
          runId,
          caseId,
          planId,
          trustStoreDigest,
          reviewCount: normalizedReviews.length,
          candidateMedia,
          baselineMedia,
          normalizedReviews,
          normalizedReviewsDigest:
            digestNormalizedHumanReviews(normalizedReviews),
          normalizedDecisionsDigest:
            digestNormalizedHumanReviewDecisions(
              humanReviewDecisions(normalizedReviews),
            ),
          assignmentIds: [...assignmentIds],
          sessionNonces: [...sessionNonces],
          assignmentDigests: [...assignmentDigests],
          responseDigests: [...responseDigests],
        },
      }
      : {}),
  };
}
