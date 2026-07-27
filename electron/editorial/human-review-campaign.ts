import { createHash } from "node:crypto";
import {
  HUMAN_REVIEW_RESPONSE_SCHEMA,
  canonicalHumanReviewJson,
  deriveHumanReviewPresentation,
  digestHumanReviewResponse,
  inspectHumanReviewResponse,
  inspectSignedHumanReviewAssignment,
  inspectSignedHumanReviewResponse,
  signHumanReviewDetachedDigest,
  validateHumanReviewDetachedDigestSignature,
  type HumanReviewLabel,
  type HumanReviewLabelRatings,
  type HumanReviewMediaBinding,
  type HumanReviewPresentation,
  type HumanReviewPrivateKey,
  type HumanReviewResponse,
  type HumanReviewSignature,
  type HumanReviewVote,
  type SignedHumanReviewAssignment,
  type SignedHumanReviewResponse,
  type TrustedHumanReviewKey,
} from "./human-review-attestation";
import {
  digestHumanReviewBundle,
  validateHumanReviewBundle,
  type HumanReviewBundle,
} from "./human-review-bundle";

export const HUMAN_REVIEW_BATCH_COMMITMENT_SCHEMA =
  "clipiq.human-review-batch-commitment/v1" as const;
export const HUMAN_REVIEW_BATCH_RECEIPT_SCHEMA =
  "clipiq.human-review-batch-receipt/v1" as const;
export const HUMAN_REVIEW_PRESENTATION_TICKET_SCHEMA =
  "clipiq.human-review-presentation-ticket/v1" as const;
export const HUMAN_REVIEW_BATCH_REVEAL_SCHEMA =
  "clipiq.human-review-batch-reveal/v1" as const;
export const HUMAN_REVIEW_CAMPAIGN_LOG_ENTRY_SCHEMA =
  "clipiq.human-review-campaign-log-entry/v1" as const;
export const HUMAN_REVIEW_CAMPAIGN_EVIDENCE_SCHEMA =
  "clipiq.human-review-campaign-evidence/v1" as const;
export const HUMAN_REVIEW_CAMPAIGN_ENTROPY_POLICY =
  "coordinator_only" as const;
/**
 * Assignments are distributed so four-cell counts differ by at most one.
 * This is best-effort balancing, not a claim that batches with fewer than four
 * reviewers cover every cell.
 */
export const HUMAN_REVIEW_CAMPAIGN_ALLOCATION_ALGORITHM =
  "balanced-four-cell/v1" as const;

const COMMITMENT_DIGEST_DOMAIN =
  "clipiq/human-review/batch-commitment/v1";
const COMMITMENT_SIGNATURE_DOMAIN =
  "clipiq/human-review/batch-commitment-signature/v1";
const RECEIPT_DIGEST_DOMAIN =
  "clipiq/human-review/batch-receipt/v1";
const RECEIPT_SIGNATURE_DOMAIN =
  "clipiq/human-review/batch-receipt-signature/v1";
const ROSTER_DIGEST_DOMAIN = "clipiq/human-review/campaign-roster/v1";
const MEDIA_PAIR_DIGEST_DOMAIN =
  "clipiq/human-review/role-neutral-media-pair/v1";
const SEED_COMMITMENT_DOMAIN =
  "clipiq/human-review/batch-seed-commitment/v1";
const CELL_PERMUTATION_DOMAIN =
  "clipiq/human-review/balanced-cell-permutation/v1";
const SESSION_NONCE_CANDIDATE_DOMAIN =
  "clipiq/human-review/session-nonce-candidate/v1";
const SESSION_NONCE_COMMITMENT_DOMAIN =
  "clipiq/human-review/session-nonce-commitment/v1";
const TICKET_DIGEST_DOMAIN =
  "clipiq/human-review/presentation-ticket/v1";
const TICKET_SIGNATURE_DOMAIN =
  "clipiq/human-review/presentation-ticket-signature/v1";
const RESPONSE_SET_DIGEST_DOMAIN =
  "clipiq/human-review/campaign-response-set/v1";
const REVEAL_DIGEST_DOMAIN = "clipiq/human-review/batch-reveal/v1";
const REVEAL_SIGNATURE_DOMAIN =
  "clipiq/human-review/batch-reveal-signature/v1";
const LOG_ENTRY_DIGEST_DOMAIN =
  "clipiq/human-review/campaign-log-entry/v1";
const LOG_ENTRY_SIGNATURE_DOMAIN =
  "clipiq/human-review/campaign-log-signature/v1";
const EVIDENCE_DIGEST_DOMAIN =
  "clipiq/human-review/campaign-evidence/v1";
const ZERO_SHA256 = "0".repeat(64);
const SHA256_PATTERN = /^[a-f0-9]{64}$/;
const ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:@/-]{0,255}$/;
const MAX_NONCE_SEARCH = 4096;

export type HumanReviewCampaignRosterSlot = {
  allocationIndex: number;
  assignmentId: string;
  reviewerId: string;
};

export type ReviewerVisibleMediaIdentity = {
  sha256: string;
  bytes: number;
  ffprobeDocumentDigest: string;
};

export type HumanReviewBatchCommitmentPayload = {
  schemaVersion: typeof HUMAN_REVIEW_BATCH_COMMITMENT_SCHEMA;
  campaignId: string;
  batchId: string;
  runId: string;
  caseId: string;
  planId: string;
  trustStoreDigest: string;
  entropyPolicy: typeof HUMAN_REVIEW_CAMPAIGN_ENTROPY_POLICY;
  allocationAlgorithm:
    typeof HUMAN_REVIEW_CAMPAIGN_ALLOCATION_ALGORITHM;
  roster: HumanReviewCampaignRosterSlot[];
  rosterDigestSha256: string;
  mediaPairDigestSha256: string;
  coordinatorSeedCommitmentSha256: string;
  createdAt: string;
  closesAt: string;
};

export type HumanReviewBatchCommitment =
  HumanReviewBatchCommitmentPayload & {
    commitmentDigestSha256: string;
  };

export type SignedHumanReviewBatchCommitment = {
  commitment: HumanReviewBatchCommitment;
  signature: HumanReviewSignature<"trusted_coordinator">;
};

/**
 * Reviewer-facing projection of a signed batch commitment. It intentionally
 * omits the roster, media pair, seed commitment, run/case/plan identities, and
 * every field that could enumerate other assignments. Reviewers should receive
 * this receipt with their own ticket, never the full batch commitment.
 */
export type HumanReviewBatchReceiptPayload = {
  schemaVersion: typeof HUMAN_REVIEW_BATCH_RECEIPT_SCHEMA;
  campaignId: string;
  batchId: string;
  batchCommitmentDigestSha256: string;
  trustStoreDigest: string;
  createdAt: string;
  closesAt: string;
};

export type HumanReviewBatchReceipt = HumanReviewBatchReceiptPayload & {
  receiptDigestSha256: string;
};

export type SignedHumanReviewBatchReceipt = {
  receipt: HumanReviewBatchReceipt;
  signature: HumanReviewSignature<"trusted_coordinator">;
};

export type HumanReviewCampaignCellId =
  | "candidate-a/order-ab"
  | "candidate-a/order-ba"
  | "candidate-b/order-ab"
  | "candidate-b/order-ba";

/**
 * One deterministic allocation within the best-effort balanced four-cell
 * schedule. A valid batch may contain fewer than four allocations and therefore
 * need not cover every cell.
 */
export type HumanReviewBatchAllocation = {
  allocationIndex: number;
  assignmentId: string;
  reviewerId: string;
  cellId: HumanReviewCampaignCellId;
  sessionNonce: string;
  nonceCommitmentSha256: string;
  searchCounter: number;
  presentation: HumanReviewPresentation;
};

export type HumanReviewPresentationTicketPayload = {
  schemaVersion: typeof HUMAN_REVIEW_PRESENTATION_TICKET_SCHEMA;
  campaignId: string;
  batchId: string;
  batchCommitmentDigestSha256: string;
  allocationIndex: number;
  assignmentId: string;
  assignmentDigestSha256: string;
  reviewerId: string;
  nonceCommitmentSha256: string;
  mediaByLabel: {
    A: ReviewerVisibleMediaIdentity;
    B: ReviewerVisibleMediaIdentity;
  };
  presentedOrder: [HumanReviewLabel, HumanReviewLabel];
  issuedAt: string;
  expiresAt: string;
};

export type HumanReviewPresentationTicket =
  HumanReviewPresentationTicketPayload & {
    ticketDigestSha256: string;
  };

export type SignedHumanReviewPresentationTicket = {
  ticket: HumanReviewPresentationTicket;
  signature: HumanReviewSignature<"trusted_coordinator">;
};

export type HumanReviewBatchResponseReference = {
  allocationIndex: number;
  assignmentId: string;
  responseDigestSha256: string;
};

export type HumanReviewBatchRevealPayload = {
  schemaVersion: typeof HUMAN_REVIEW_BATCH_REVEAL_SCHEMA;
  campaignId: string;
  batchId: string;
  batchCommitmentDigestSha256: string;
  coordinatorSeed: string;
  responses: HumanReviewBatchResponseReference[];
  responseSetDigestSha256: string;
  reviewBundleDigestSha256: string;
  closedLogEntryDigestSha256: string;
  revealedAt: string;
};

export type HumanReviewBatchReveal = HumanReviewBatchRevealPayload & {
  revealDigestSha256: string;
};

export type SignedHumanReviewBatchReveal = {
  reveal: HumanReviewBatchReveal;
  signature: HumanReviewSignature<"trusted_coordinator">;
};

export type HumanReviewCampaignLogEvent =
  | {
    type: "batch_committed";
    batchId: string;
    commitmentDigestSha256: string;
  }
  | {
    type: "ticket_issued";
    batchId: string;
    allocationIndex: number;
    assignmentId: string;
    ticketDigestSha256: string;
  }
  | {
    type: "response_accepted";
    batchId: string;
    allocationIndex: number;
    assignmentId: string;
    responseDigestSha256: string;
  }
  | {
    type: "batch_closed";
    batchId: string;
    responseSetDigestSha256: string;
    reviewBundleDigestSha256: string;
  }
  | {
    type: "batch_revealed";
    batchId: string;
    revealDigestSha256: string;
  };

export type HumanReviewCampaignLogEntryPayload = {
  schemaVersion: typeof HUMAN_REVIEW_CAMPAIGN_LOG_ENTRY_SCHEMA;
  campaignId: string;
  sequence: number;
  previousEntryDigestSha256: string;
  event: HumanReviewCampaignLogEvent;
  occurredAt: string;
};

export type HumanReviewCampaignLogEntry =
  HumanReviewCampaignLogEntryPayload & {
    entryDigestSha256: string;
  };

export type SignedHumanReviewCampaignLogEntry = {
  entry: HumanReviewCampaignLogEntry;
  signature: HumanReviewSignature<"trusted_coordinator">;
};

export type HumanReviewCampaignEvidencePayload = {
  schemaVersion: typeof HUMAN_REVIEW_CAMPAIGN_EVIDENCE_SCHEMA;
  campaignId: string;
  batchId: string;
  signedCommitment: SignedHumanReviewBatchCommitment;
  signedTickets: SignedHumanReviewPresentationTicket[];
  signedReveal: SignedHumanReviewBatchReveal;
  logEntries: SignedHumanReviewCampaignLogEntry[];
  reviewBundleDigestSha256: string;
  finalLogHeadDigestSha256: string;
  recordedAt: string;
};

export type HumanReviewCampaignEvidence =
  HumanReviewCampaignEvidencePayload & {
    evidenceDigestSha256: string;
  };

export type HumanReviewCampaignIssue = {
  code: string;
  message: string;
  path: string;
};

export type HumanReviewCampaignValidationResult = {
  valid: boolean;
  errors: HumanReviewCampaignIssue[];
  measuredDigest?: string;
  metadata?: {
    campaignId: string;
    batchId: string;
    runId: string;
    caseId: string;
    planId: string;
    trustStoreDigest: string;
    reviewBundleDigestSha256: string;
    finalLogHeadDigestSha256: string;
    reviewCount: number;
    assignmentIds: string[];
    sessionNonces: string[];
    assignmentDigests: string[];
    responseDigests: string[];
    cellCounts: Record<HumanReviewCampaignCellId, number>;
  };
};

export type HumanReviewPresentationValidationResult = {
  valid: boolean;
  errors: HumanReviewCampaignIssue[];
  ticket?: HumanReviewPresentationTicket;
};

type PlainRecord = Record<string, unknown>;

const ALL_CELL_IDS: readonly HumanReviewCampaignCellId[] = [
  "candidate-a/order-ab",
  "candidate-a/order-ba",
  "candidate-b/order-ab",
  "candidate-b/order-ba",
];

function addIssue(
  errors: HumanReviewCampaignIssue[],
  code: string,
  message: string,
  path: string,
): void {
  errors.push({ code, message, path });
}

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

function rejectUnknownKeys(
  errors: HumanReviewCampaignIssue[],
  value: PlainRecord,
  allowed: readonly string[],
  path: string,
): void {
  const unknown = Object.keys(value).filter((key) => !allowed.includes(key));
  if (unknown.length > 0) {
    addIssue(
      errors,
      "UNKNOWN_FIELD",
      `unknown fields: ${unknown.join(", ")}`,
      path,
    );
  }
}

function safeIdentifier(value: unknown): value is string {
  return typeof value === "string" && ID_PATTERN.test(value);
}

function safeSha256(value: unknown): value is string {
  return typeof value === "string" && SHA256_PATTERN.test(value);
}

function canonicalCoordinatorSeed(value: unknown): value is string {
  if (typeof value !== "string" || !/^[A-Za-z0-9_-]+$/.test(value)) {
    return false;
  }
  try {
    const bytes = Buffer.from(value, "base64url");
    return bytes.length === 32 && bytes.toString("base64url") === value;
  } catch {
    return false;
  }
}

function canonicalTimestamp(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const milliseconds = Date.parse(value);
  return Number.isFinite(milliseconds)
    && new Date(milliseconds).toISOString() === value;
}

function positiveSafeInteger(value: unknown): value is number {
  return Number.isSafeInteger(value) && Number(value) > 0;
}

function nonNegativeSafeInteger(value: unknown): value is number {
  return Number.isSafeInteger(value) && Number(value) >= 0;
}

function domainDigest(domain: string, value: unknown): string {
  return createHash("sha256")
    .update(`${domain}\n`, "utf8")
    .update(canonicalHumanReviewJson(value), "utf8")
    .digest("hex");
}

function canonicalEqual(left: unknown, right: unknown): boolean {
  try {
    return canonicalHumanReviewJson(left) === canonicalHumanReviewJson(right);
  } catch {
    return false;
  }
}

function cloneSignature(
  signature: HumanReviewSignature,
): HumanReviewSignature {
  return { ...signature };
}

function coordinatorSignature(
  domain: string,
  digestSha256: string,
  keyId: string,
  privateKey: HumanReviewPrivateKey,
): HumanReviewSignature<"trusted_coordinator"> {
  const signature = signHumanReviewDetachedDigest({
    domain,
    digestSha256,
    keyId,
    signerRole: "trusted_coordinator",
    privateKey,
  });
  return { ...signature, signerRole: "trusted_coordinator" };
}

function signatureShape(
  value: unknown,
  errors: HumanReviewCampaignIssue[],
  path: string,
): HumanReviewSignature<"trusted_coordinator"> | undefined {
  if (!isPlainRecord(value)) {
    addIssue(errors, "SIGNATURE_INVALID", "signature must be an object", path);
    return undefined;
  }
  rejectUnknownKeys(
    errors,
    value,
    ["algorithm", "keyId", "signerRole", "valueBase64"],
    path,
  );
  if (
    value.algorithm !== "ed25519"
    || value.signerRole !== "trusted_coordinator"
    || !safeIdentifier(value.keyId)
    || typeof value.valueBase64 !== "string"
  ) {
    addIssue(
      errors,
      "SIGNATURE_INVALID",
      "signature must be a coordinator Ed25519 signature",
      path,
    );
    return undefined;
  }
  const bytes = Buffer.from(value.valueBase64, "base64");
  if (
    bytes.length !== 64
    || bytes.toString("base64") !== value.valueBase64
  ) {
    addIssue(
      errors,
      "SIGNATURE_INVALID",
      "signature value must be canonical 64-byte Base64",
      `${path}.valueBase64`,
    );
    return undefined;
  }
  return {
    algorithm: "ed25519",
    keyId: value.keyId,
    signerRole: "trusted_coordinator",
    valueBase64: value.valueBase64,
  };
}

export function reviewerVisibleMediaIdentity(
  media: HumanReviewMediaBinding,
): ReviewerVisibleMediaIdentity {
  return {
    sha256: media.sha256,
    bytes: media.bytes,
    ffprobeDocumentDigest: media.ffprobeDocumentDigest,
  };
}

function parseVisibleMedia(
  value: unknown,
  errors: HumanReviewCampaignIssue[],
  path: string,
): ReviewerVisibleMediaIdentity | undefined {
  if (!isPlainRecord(value)) {
    addIssue(errors, "MEDIA_INVALID", "media identity must be an object", path);
    return undefined;
  }
  rejectUnknownKeys(
    errors,
    value,
    ["sha256", "bytes", "ffprobeDocumentDigest"],
    path,
  );
  if (!safeSha256(value.sha256)) {
    addIssue(errors, "MEDIA_INVALID", "sha256 is invalid", `${path}.sha256`);
  }
  if (!positiveSafeInteger(value.bytes)) {
    addIssue(errors, "MEDIA_INVALID", "bytes is invalid", `${path}.bytes`);
  }
  if (!safeSha256(value.ffprobeDocumentDigest)) {
    addIssue(
      errors,
      "MEDIA_INVALID",
      "ffprobeDocumentDigest is invalid",
      `${path}.ffprobeDocumentDigest`,
    );
  }
  return safeSha256(value.sha256)
      && positiveSafeInteger(value.bytes)
      && safeSha256(value.ffprobeDocumentDigest)
    ? {
      sha256: value.sha256,
      bytes: value.bytes,
      ffprobeDocumentDigest: value.ffprobeDocumentDigest,
    }
    : undefined;
}

export function digestHumanReviewRoleNeutralMediaPair(input: {
  first: ReviewerVisibleMediaIdentity;
  second: ReviewerVisibleMediaIdentity;
}): string {
  const media = [
    { ...input.first },
    { ...input.second },
  ].sort((left, right) => {
    const leftCanonical = canonicalHumanReviewJson(left);
    const rightCanonical = canonicalHumanReviewJson(right);
    return leftCanonical < rightCanonical
      ? -1
      : leftCanonical > rightCanonical
      ? 1
      : 0;
  });
  return domainDigest(MEDIA_PAIR_DIGEST_DOMAIN, media);
}

export function digestHumanReviewBatchRoster(
  roster: readonly HumanReviewCampaignRosterSlot[],
): string {
  return domainDigest(ROSTER_DIGEST_DOMAIN, roster);
}

export function digestHumanReviewCoordinatorSeed(input: {
  campaignId: string;
  batchId: string;
  rosterDigestSha256: string;
  coordinatorSeed: string;
}): string {
  return domainDigest(SEED_COMMITMENT_DOMAIN, input);
}

function parseRoster(
  value: unknown,
  errors: HumanReviewCampaignIssue[],
  path: string,
): HumanReviewCampaignRosterSlot[] | undefined {
  if (!Array.isArray(value) || value.length === 0) {
    addIssue(errors, "ROSTER_INVALID", "roster must be non-empty", path);
    return undefined;
  }
  if (!isDenseArray(value)) {
    addIssue(errors, "ROSTER_INVALID", "roster must be a dense array", path);
    return undefined;
  }
  const slots: HumanReviewCampaignRosterSlot[] = [];
  const assignmentIds = new Set<string>();
  const reviewerIds = new Set<string>();
  value.forEach((rawSlot, index) => {
    const slotPath = `${path}[${index}]`;
    if (!isPlainRecord(rawSlot)) {
      addIssue(errors, "ROSTER_INVALID", "slot must be an object", slotPath);
      return;
    }
    rejectUnknownKeys(
      errors,
      rawSlot,
      ["allocationIndex", "assignmentId", "reviewerId"],
      slotPath,
    );
    if (
      !nonNegativeSafeInteger(rawSlot.allocationIndex)
      || rawSlot.allocationIndex !== index
    ) {
      addIssue(
        errors,
        "ROSTER_ORDER_INVALID",
        "allocationIndex must be contiguous and match roster order",
        `${slotPath}.allocationIndex`,
      );
    }
    if (!safeIdentifier(rawSlot.assignmentId)) {
      addIssue(
        errors,
        "ROSTER_ID_INVALID",
        "assignmentId is invalid",
        `${slotPath}.assignmentId`,
      );
    }
    if (!safeIdentifier(rawSlot.reviewerId)) {
      addIssue(
        errors,
        "ROSTER_ID_INVALID",
        "reviewerId is invalid",
        `${slotPath}.reviewerId`,
      );
    }
    if (
      nonNegativeSafeInteger(rawSlot.allocationIndex)
      && safeIdentifier(rawSlot.assignmentId)
      && safeIdentifier(rawSlot.reviewerId)
    ) {
      if (assignmentIds.has(rawSlot.assignmentId)) {
        addIssue(
          errors,
          "ROSTER_REPLAY",
          "assignmentId is duplicated",
          `${slotPath}.assignmentId`,
        );
      }
      if (reviewerIds.has(rawSlot.reviewerId)) {
        addIssue(
          errors,
          "ROSTER_REPLAY",
          "reviewerId is duplicated",
          `${slotPath}.reviewerId`,
        );
      }
      assignmentIds.add(rawSlot.assignmentId);
      reviewerIds.add(rawSlot.reviewerId);
      slots.push({
        allocationIndex: rawSlot.allocationIndex,
        assignmentId: rawSlot.assignmentId,
        reviewerId: rawSlot.reviewerId,
      });
    }
  });
  return slots.length === value.length ? slots : undefined;
}

function commitmentPayload(
  value: unknown,
  errors: HumanReviewCampaignIssue[],
  path: string,
): HumanReviewBatchCommitmentPayload | undefined {
  if (!isPlainRecord(value)) {
    addIssue(errors, "COMMITMENT_INVALID", "commitment must be an object", path);
    return undefined;
  }
  rejectUnknownKeys(
    errors,
    value,
    [
      "schemaVersion",
      "campaignId",
      "batchId",
      "runId",
      "caseId",
      "planId",
      "trustStoreDigest",
      "entropyPolicy",
      "allocationAlgorithm",
      "roster",
      "rosterDigestSha256",
      "mediaPairDigestSha256",
      "coordinatorSeedCommitmentSha256",
      "createdAt",
      "closesAt",
    ],
    path,
  );
  if (value.schemaVersion !== HUMAN_REVIEW_BATCH_COMMITMENT_SCHEMA) {
    addIssue(errors, "VERSION_INVALID", "commitment schema is invalid", path);
  }
  for (const key of [
    "campaignId",
    "batchId",
    "runId",
    "caseId",
    "planId",
  ] as const) {
    if (!safeIdentifier(value[key])) {
      addIssue(
        errors,
        "IDENTITY_INVALID",
        `${key} is invalid`,
        `${path}.${key}`,
      );
    }
  }
  for (const key of [
    "trustStoreDigest",
    "rosterDigestSha256",
    "mediaPairDigestSha256",
    "coordinatorSeedCommitmentSha256",
  ] as const) {
    if (!safeSha256(value[key])) {
      addIssue(errors, "DIGEST_INVALID", `${key} is invalid`, `${path}.${key}`);
    }
  }
  if (value.entropyPolicy !== HUMAN_REVIEW_CAMPAIGN_ENTROPY_POLICY) {
    addIssue(
      errors,
      "ENTROPY_POLICY_INVALID",
      "only coordinator_only is supported in v1",
      `${path}.entropyPolicy`,
    );
  }
  if (
    value.allocationAlgorithm
    !== HUMAN_REVIEW_CAMPAIGN_ALLOCATION_ALGORITHM
  ) {
    addIssue(
      errors,
      "ALLOCATION_ALGORITHM_INVALID",
      "allocation algorithm is invalid",
      `${path}.allocationAlgorithm`,
    );
  }
  const roster = parseRoster(value.roster, errors, `${path}.roster`);
  if (
    roster
    && safeSha256(value.rosterDigestSha256)
    && digestHumanReviewBatchRoster(roster) !== value.rosterDigestSha256
  ) {
    addIssue(
      errors,
      "ROSTER_DIGEST_MISMATCH",
      "roster digest does not match roster",
      `${path}.rosterDigestSha256`,
    );
  }
  if (!canonicalTimestamp(value.createdAt)) {
    addIssue(errors, "TIME_INVALID", "createdAt is invalid", `${path}.createdAt`);
  }
  if (!canonicalTimestamp(value.closesAt)) {
    addIssue(errors, "TIME_INVALID", "closesAt is invalid", `${path}.closesAt`);
  }
  if (
    canonicalTimestamp(value.createdAt)
    && canonicalTimestamp(value.closesAt)
    && Date.parse(value.closesAt) <= Date.parse(value.createdAt)
  ) {
    addIssue(
      errors,
      "TIME_INVALID",
      "closesAt must be later than createdAt",
      `${path}.closesAt`,
    );
  }
  return value.schemaVersion === HUMAN_REVIEW_BATCH_COMMITMENT_SCHEMA
      && safeIdentifier(value.campaignId)
      && safeIdentifier(value.batchId)
      && safeIdentifier(value.runId)
      && safeIdentifier(value.caseId)
      && safeIdentifier(value.planId)
      && safeSha256(value.trustStoreDigest)
      && value.entropyPolicy === HUMAN_REVIEW_CAMPAIGN_ENTROPY_POLICY
      && value.allocationAlgorithm
        === HUMAN_REVIEW_CAMPAIGN_ALLOCATION_ALGORITHM
      && roster
      && safeSha256(value.rosterDigestSha256)
      && safeSha256(value.mediaPairDigestSha256)
      && safeSha256(value.coordinatorSeedCommitmentSha256)
      && canonicalTimestamp(value.createdAt)
      && canonicalTimestamp(value.closesAt)
    ? {
      schemaVersion: HUMAN_REVIEW_BATCH_COMMITMENT_SCHEMA,
      campaignId: value.campaignId,
      batchId: value.batchId,
      runId: value.runId,
      caseId: value.caseId,
      planId: value.planId,
      trustStoreDigest: value.trustStoreDigest,
      entropyPolicy: HUMAN_REVIEW_CAMPAIGN_ENTROPY_POLICY,
      allocationAlgorithm: HUMAN_REVIEW_CAMPAIGN_ALLOCATION_ALGORITHM,
      roster,
      rosterDigestSha256: value.rosterDigestSha256,
      mediaPairDigestSha256: value.mediaPairDigestSha256,
      coordinatorSeedCommitmentSha256:
        value.coordinatorSeedCommitmentSha256,
      createdAt: value.createdAt,
      closesAt: value.closesAt,
    }
    : undefined;
}

export function digestHumanReviewBatchCommitment(
  value: HumanReviewBatchCommitmentPayload | HumanReviewBatchCommitment,
): string {
  return domainDigest(COMMITMENT_DIGEST_DOMAIN, {
    schemaVersion: value.schemaVersion,
    campaignId: value.campaignId,
    batchId: value.batchId,
    runId: value.runId,
    caseId: value.caseId,
    planId: value.planId,
    trustStoreDigest: value.trustStoreDigest,
    entropyPolicy: value.entropyPolicy,
    allocationAlgorithm: value.allocationAlgorithm,
    roster: value.roster,
    rosterDigestSha256: value.rosterDigestSha256,
    mediaPairDigestSha256: value.mediaPairDigestSha256,
    coordinatorSeedCommitmentSha256:
      value.coordinatorSeedCommitmentSha256,
    createdAt: value.createdAt,
    closesAt: value.closesAt,
  });
}

export function inspectHumanReviewBatchCommitment(
  value: unknown,
): {
  valid: boolean;
  errors: HumanReviewCampaignIssue[];
  value?: HumanReviewBatchCommitment;
} {
  const errors: HumanReviewCampaignIssue[] = [];
  try {
    if (!isPlainRecord(value)) {
      addIssue(errors, "COMMITMENT_INVALID", "commitment must be an object", "$");
      return { valid: false, errors };
    }
    rejectUnknownKeys(
      errors,
      value,
      [
        "schemaVersion",
        "campaignId",
        "batchId",
        "runId",
        "caseId",
        "planId",
        "trustStoreDigest",
        "entropyPolicy",
        "allocationAlgorithm",
        "roster",
        "rosterDigestSha256",
        "mediaPairDigestSha256",
        "coordinatorSeedCommitmentSha256",
        "createdAt",
        "closesAt",
        "commitmentDigestSha256",
      ],
      "$",
    );
    const payload = commitmentPayload({
      schemaVersion: value.schemaVersion,
      campaignId: value.campaignId,
      batchId: value.batchId,
      runId: value.runId,
      caseId: value.caseId,
      planId: value.planId,
      trustStoreDigest: value.trustStoreDigest,
      entropyPolicy: value.entropyPolicy,
      allocationAlgorithm: value.allocationAlgorithm,
      roster: value.roster,
      rosterDigestSha256: value.rosterDigestSha256,
      mediaPairDigestSha256: value.mediaPairDigestSha256,
      coordinatorSeedCommitmentSha256:
        value.coordinatorSeedCommitmentSha256,
      createdAt: value.createdAt,
      closesAt: value.closesAt,
    }, errors, "$");
    if (!safeSha256(value.commitmentDigestSha256)) {
      addIssue(
        errors,
        "DIGEST_INVALID",
        "commitmentDigestSha256 is invalid",
        "$.commitmentDigestSha256",
      );
    } else if (
      payload
      && digestHumanReviewBatchCommitment(payload)
        !== value.commitmentDigestSha256
    ) {
      addIssue(
        errors,
        "DIGEST_MISMATCH",
        "commitment digest does not match payload",
        "$.commitmentDigestSha256",
      );
    }
    return errors.length === 0 && payload
        && safeSha256(value.commitmentDigestSha256)
      ? {
        valid: true,
        errors: [],
        value: {
          ...payload,
          commitmentDigestSha256: value.commitmentDigestSha256,
        },
      }
      : { valid: false, errors };
  } catch (error) {
    addIssue(
      errors,
      "VALIDATION_EXCEPTION",
      error instanceof Error ? error.message : String(error),
      "$",
    );
    return { valid: false, errors };
  }
}

export function buildHumanReviewBatchCommitment(input: {
  campaignId: string;
  batchId: string;
  runId: string;
  caseId: string;
  planId: string;
  trustStoreDigest: string;
  roster: HumanReviewCampaignRosterSlot[];
  candidateMedia: HumanReviewMediaBinding;
  baselineMedia: HumanReviewMediaBinding;
  coordinatorSeed: string;
  createdAt: string;
  closesAt: string;
}): HumanReviewBatchCommitment {
  if (!canonicalCoordinatorSeed(input.coordinatorSeed)) {
    throw new Error(
      "coordinatorSeed must be canonical base64url encoding of exactly 32 bytes.",
    );
  }
  const roster = input.roster
    .map((slot) => ({ ...slot }))
    .sort((left, right) => left.allocationIndex - right.allocationIndex);
  const rosterDigestSha256 = digestHumanReviewBatchRoster(roster);
  const payload: HumanReviewBatchCommitmentPayload = {
    schemaVersion: HUMAN_REVIEW_BATCH_COMMITMENT_SCHEMA,
    campaignId: input.campaignId,
    batchId: input.batchId,
    runId: input.runId,
    caseId: input.caseId,
    planId: input.planId,
    trustStoreDigest: input.trustStoreDigest,
    entropyPolicy: HUMAN_REVIEW_CAMPAIGN_ENTROPY_POLICY,
    allocationAlgorithm: HUMAN_REVIEW_CAMPAIGN_ALLOCATION_ALGORITHM,
    roster,
    rosterDigestSha256,
    mediaPairDigestSha256: digestHumanReviewRoleNeutralMediaPair({
      first: reviewerVisibleMediaIdentity(input.candidateMedia),
      second: reviewerVisibleMediaIdentity(input.baselineMedia),
    }),
    coordinatorSeedCommitmentSha256:
      digestHumanReviewCoordinatorSeed({
        campaignId: input.campaignId,
        batchId: input.batchId,
        rosterDigestSha256,
        coordinatorSeed: input.coordinatorSeed,
      }),
    createdAt: input.createdAt,
    closesAt: input.closesAt,
  };
  const commitment: HumanReviewBatchCommitment = {
    ...payload,
    commitmentDigestSha256:
      digestHumanReviewBatchCommitment(payload),
  };
  const inspection = inspectHumanReviewBatchCommitment(commitment);
  if (!inspection.valid || !inspection.value) {
    throw new Error(inspection.errors.map((item) => item.message).join("; "));
  }
  return inspection.value;
}

export function signHumanReviewBatchCommitment(input: {
  commitment: HumanReviewBatchCommitment;
  keyId: string;
  privateKey: HumanReviewPrivateKey;
}): SignedHumanReviewBatchCommitment {
  const inspection = inspectHumanReviewBatchCommitment(input.commitment);
  if (!inspection.valid || !inspection.value) {
    throw new Error(inspection.errors.map((item) => item.message).join("; "));
  }
  return {
    commitment: inspection.value,
    signature: coordinatorSignature(
      COMMITMENT_SIGNATURE_DOMAIN,
      inspection.value.commitmentDigestSha256,
      input.keyId,
      input.privateKey,
    ),
  };
}

function inspectSignedCommitment(
  value: unknown,
  errors: HumanReviewCampaignIssue[],
  path: string,
): SignedHumanReviewBatchCommitment | undefined {
  if (!isPlainRecord(value)) {
    addIssue(errors, "COMMITMENT_INVALID", "signed commitment is invalid", path);
    return undefined;
  }
  rejectUnknownKeys(errors, value, ["commitment", "signature"], path);
  const inspection = inspectHumanReviewBatchCommitment(value.commitment);
  errors.push(...inspection.errors.map((issue) => ({
    ...issue,
    path: `${path}.commitment${issue.path === "$" ? "" : issue.path.slice(1)}`,
  })));
  const signature = signatureShape(
    value.signature,
    errors,
    `${path}.signature`,
  );
  return inspection.valid && inspection.value && signature
    ? { commitment: inspection.value, signature }
    : undefined;
}

function receiptPayload(
  value: unknown,
  errors: HumanReviewCampaignIssue[],
  path: string,
): HumanReviewBatchReceiptPayload | undefined {
  if (!isPlainRecord(value)) {
    addIssue(errors, "RECEIPT_INVALID", "receipt must be an object", path);
    return undefined;
  }
  rejectUnknownKeys(
    errors,
    value,
    [
      "schemaVersion",
      "campaignId",
      "batchId",
      "batchCommitmentDigestSha256",
      "trustStoreDigest",
      "createdAt",
      "closesAt",
    ],
    path,
  );
  if (value.schemaVersion !== HUMAN_REVIEW_BATCH_RECEIPT_SCHEMA) {
    addIssue(errors, "VERSION_INVALID", "receipt schema is invalid", path);
  }
  if (!safeIdentifier(value.campaignId) || !safeIdentifier(value.batchId)) {
    addIssue(
      errors,
      "IDENTITY_INVALID",
      "receipt campaign/batch identity is invalid",
      path,
    );
  }
  if (!safeSha256(value.batchCommitmentDigestSha256)) {
    addIssue(
      errors,
      "DIGEST_INVALID",
      "batchCommitmentDigestSha256 is invalid",
      `${path}.batchCommitmentDigestSha256`,
    );
  }
  if (!safeSha256(value.trustStoreDigest)) {
    addIssue(
      errors,
      "DIGEST_INVALID",
      "trustStoreDigest is invalid",
      `${path}.trustStoreDigest`,
    );
  }
  if (!canonicalTimestamp(value.createdAt)) {
    addIssue(errors, "TIME_INVALID", "createdAt is invalid", `${path}.createdAt`);
  }
  if (!canonicalTimestamp(value.closesAt)) {
    addIssue(errors, "TIME_INVALID", "closesAt is invalid", `${path}.closesAt`);
  }
  if (
    canonicalTimestamp(value.createdAt)
    && canonicalTimestamp(value.closesAt)
    && Date.parse(value.closesAt) <= Date.parse(value.createdAt)
  ) {
    addIssue(
      errors,
      "TIME_INVALID",
      "closesAt must be later than createdAt",
      `${path}.closesAt`,
    );
  }
  return value.schemaVersion === HUMAN_REVIEW_BATCH_RECEIPT_SCHEMA
      && safeIdentifier(value.campaignId)
      && safeIdentifier(value.batchId)
      && safeSha256(value.batchCommitmentDigestSha256)
      && safeSha256(value.trustStoreDigest)
      && canonicalTimestamp(value.createdAt)
      && canonicalTimestamp(value.closesAt)
      && Date.parse(value.closesAt) > Date.parse(value.createdAt)
    ? {
      schemaVersion: HUMAN_REVIEW_BATCH_RECEIPT_SCHEMA,
      campaignId: value.campaignId,
      batchId: value.batchId,
      batchCommitmentDigestSha256:
        value.batchCommitmentDigestSha256,
      trustStoreDigest: value.trustStoreDigest,
      createdAt: value.createdAt,
      closesAt: value.closesAt,
    }
    : undefined;
}

export function digestHumanReviewBatchReceipt(
  value: HumanReviewBatchReceiptPayload | HumanReviewBatchReceipt,
): string {
  return domainDigest(RECEIPT_DIGEST_DOMAIN, {
    schemaVersion: value.schemaVersion,
    campaignId: value.campaignId,
    batchId: value.batchId,
    batchCommitmentDigestSha256:
      value.batchCommitmentDigestSha256,
    trustStoreDigest: value.trustStoreDigest,
    createdAt: value.createdAt,
    closesAt: value.closesAt,
  });
}

export function inspectHumanReviewBatchReceipt(value: unknown): {
  valid: boolean;
  errors: HumanReviewCampaignIssue[];
  value?: HumanReviewBatchReceipt;
} {
  const errors: HumanReviewCampaignIssue[] = [];
  try {
    if (!isPlainRecord(value)) {
      addIssue(errors, "RECEIPT_INVALID", "receipt must be an object", "$");
      return { valid: false, errors };
    }
    rejectUnknownKeys(
      errors,
      value,
      [
        "schemaVersion",
        "campaignId",
        "batchId",
        "batchCommitmentDigestSha256",
        "trustStoreDigest",
        "createdAt",
        "closesAt",
        "receiptDigestSha256",
      ],
      "$",
    );
    const payload = receiptPayload({
      schemaVersion: value.schemaVersion,
      campaignId: value.campaignId,
      batchId: value.batchId,
      batchCommitmentDigestSha256:
        value.batchCommitmentDigestSha256,
      trustStoreDigest: value.trustStoreDigest,
      createdAt: value.createdAt,
      closesAt: value.closesAt,
    }, errors, "$");
    if (!safeSha256(value.receiptDigestSha256)) {
      addIssue(
        errors,
        "DIGEST_INVALID",
        "receiptDigestSha256 is invalid",
        "$.receiptDigestSha256",
      );
    } else if (
      payload
      && digestHumanReviewBatchReceipt(payload)
        !== value.receiptDigestSha256
    ) {
      addIssue(
        errors,
        "DIGEST_MISMATCH",
        "receipt digest does not match payload",
        "$.receiptDigestSha256",
      );
    }
    return errors.length === 0
        && payload
        && safeSha256(value.receiptDigestSha256)
      ? {
        valid: true,
        errors: [],
        value: {
          ...payload,
          receiptDigestSha256: value.receiptDigestSha256,
        },
      }
      : { valid: false, errors };
  } catch (error) {
    addIssue(
      errors,
      "VALIDATION_EXCEPTION",
      error instanceof Error ? error.message : String(error),
      "$",
    );
    return { valid: false, errors };
  }
}

export function buildHumanReviewBatchReceipt(input: {
  commitment: HumanReviewBatchCommitment;
}): HumanReviewBatchReceipt {
  const inspection = inspectHumanReviewBatchCommitment(input.commitment);
  if (!inspection.valid || !inspection.value) {
    throw new Error(inspection.errors.map((item) => item.message).join("; "));
  }
  const commitment = inspection.value;
  const payload: HumanReviewBatchReceiptPayload = {
    schemaVersion: HUMAN_REVIEW_BATCH_RECEIPT_SCHEMA,
    campaignId: commitment.campaignId,
    batchId: commitment.batchId,
    batchCommitmentDigestSha256:
      commitment.commitmentDigestSha256,
    trustStoreDigest: commitment.trustStoreDigest,
    createdAt: commitment.createdAt,
    closesAt: commitment.closesAt,
  };
  return {
    ...payload,
    receiptDigestSha256: digestHumanReviewBatchReceipt(payload),
  };
}

export function signHumanReviewBatchReceipt(input: {
  receipt: HumanReviewBatchReceipt;
  keyId: string;
  privateKey: HumanReviewPrivateKey;
}): SignedHumanReviewBatchReceipt {
  const inspection = inspectHumanReviewBatchReceipt(input.receipt);
  if (!inspection.valid || !inspection.value) {
    throw new Error(inspection.errors.map((item) => item.message).join("; "));
  }
  return {
    receipt: inspection.value,
    signature: coordinatorSignature(
      RECEIPT_SIGNATURE_DOMAIN,
      inspection.value.receiptDigestSha256,
      input.keyId,
      input.privateKey,
    ),
  };
}

function inspectSignedReceipt(
  value: unknown,
  errors: HumanReviewCampaignIssue[],
  path: string,
): SignedHumanReviewBatchReceipt | undefined {
  if (!isPlainRecord(value)) {
    addIssue(errors, "RECEIPT_INVALID", "signed receipt is invalid", path);
    return undefined;
  }
  rejectUnknownKeys(errors, value, ["receipt", "signature"], path);
  const inspection = inspectHumanReviewBatchReceipt(value.receipt);
  errors.push(...inspection.errors.map((issue) => ({
    ...issue,
    path: `${path}.receipt${issue.path === "$" ? "" : issue.path.slice(1)}`,
  })));
  const signature = signatureShape(
    value.signature,
    errors,
    `${path}.signature`,
  );
  return inspection.valid && inspection.value && signature
    ? { receipt: inspection.value, signature }
    : undefined;
}

function presentationCell(
  presentation: HumanReviewPresentation,
): HumanReviewCampaignCellId {
  const candidateLabel = presentation.labelMapping.A === "candidate"
    ? "a"
    : "b";
  const order = presentation.presentedOrder[0] === "A" ? "ab" : "ba";
  return `candidate-${candidateLabel}/order-${order}` as HumanReviewCampaignCellId;
}

function cellPermutation(
  commitment: HumanReviewBatchCommitment,
  coordinatorSeed: string,
): HumanReviewCampaignCellId[] {
  return [...ALL_CELL_IDS].sort((left, right) => {
    const leftRank = domainDigest(CELL_PERMUTATION_DOMAIN, {
      commitmentDigestSha256: commitment.commitmentDigestSha256,
      coordinatorSeed,
      cellId: left,
    });
    const rightRank = domainDigest(CELL_PERMUTATION_DOMAIN, {
      commitmentDigestSha256: commitment.commitmentDigestSha256,
      coordinatorSeed,
      cellId: right,
    });
    return leftRank < rightRank ? -1 : leftRank > rightRank ? 1 : 0;
  });
}

function sessionNonceCandidate(input: {
  commitment: HumanReviewBatchCommitment;
  coordinatorSeed: string;
  slot: HumanReviewCampaignRosterSlot;
  counter: number;
}): string {
  return createHash("sha256")
    .update(`${SESSION_NONCE_CANDIDATE_DOMAIN}\n`, "utf8")
    .update(canonicalHumanReviewJson({
      campaignId: input.commitment.campaignId,
      batchId: input.commitment.batchId,
      commitmentDigestSha256:
        input.commitment.commitmentDigestSha256,
      rosterDigestSha256: input.commitment.rosterDigestSha256,
      coordinatorSeed: input.coordinatorSeed,
      allocationIndex: input.slot.allocationIndex,
      assignmentId: input.slot.assignmentId,
      reviewerId: input.slot.reviewerId,
      counter: input.counter,
    }), "utf8")
    .digest("base64url");
}

export function digestHumanReviewSessionNonceCommitment(input: {
  campaignId: string;
  batchId: string;
  allocationIndex: number;
  assignmentId: string;
  reviewerId: string;
  sessionNonce: string;
}): string {
  return domainDigest(SESSION_NONCE_COMMITMENT_DOMAIN, input);
}

export function deriveHumanReviewBatchAllocations(input: {
  commitment: HumanReviewBatchCommitment;
  coordinatorSeed: string;
}): HumanReviewBatchAllocation[] {
  const inspection = inspectHumanReviewBatchCommitment(input.commitment);
  if (!inspection.valid || !inspection.value) {
    throw new Error(inspection.errors.map((item) => item.message).join("; "));
  }
  const commitment = inspection.value;
  if (!canonicalCoordinatorSeed(input.coordinatorSeed)) {
    throw new Error(
      "coordinatorSeed must be canonical base64url encoding of exactly 32 bytes.",
    );
  }
  const measuredSeedCommitment = digestHumanReviewCoordinatorSeed({
    campaignId: commitment.campaignId,
    batchId: commitment.batchId,
    rosterDigestSha256: commitment.rosterDigestSha256,
    coordinatorSeed: input.coordinatorSeed,
  });
  if (
    measuredSeedCommitment
    !== commitment.coordinatorSeedCommitmentSha256
  ) {
    throw new Error("coordinatorSeed does not match seed commitment.");
  }
  const permutation = cellPermutation(commitment, input.coordinatorSeed);
  const allocations: HumanReviewBatchAllocation[] = [];
  const nonces = new Set<string>();
  for (const slot of commitment.roster) {
    const targetCell = permutation[slot.allocationIndex % permutation.length];
    let allocation: HumanReviewBatchAllocation | undefined;
    for (let counter = 0; counter < MAX_NONCE_SEARCH; counter += 1) {
      const sessionNonce = sessionNonceCandidate({
        commitment,
        coordinatorSeed: input.coordinatorSeed,
        slot,
        counter,
      });
      const presentation = deriveHumanReviewPresentation({
        sessionNonce,
        assignmentId: slot.assignmentId,
        reviewerId: slot.reviewerId,
      });
      if (presentationCell(presentation) !== targetCell) continue;
      allocation = {
        ...slot,
        cellId: targetCell,
        sessionNonce,
        nonceCommitmentSha256:
          digestHumanReviewSessionNonceCommitment({
            campaignId: commitment.campaignId,
            batchId: commitment.batchId,
            allocationIndex: slot.allocationIndex,
            assignmentId: slot.assignmentId,
            reviewerId: slot.reviewerId,
            sessionNonce,
          }),
        searchCounter: counter,
        presentation,
      };
      break;
    }
    if (!allocation) {
      throw new Error(
        `no matching nonce found within ${MAX_NONCE_SEARCH} attempts.`,
      );
    }
    if (nonces.has(allocation.sessionNonce)) {
      throw new Error("derived sessionNonce collision.");
    }
    nonces.add(allocation.sessionNonce);
    allocations.push(allocation);
  }
  return allocations;
}

function cellCounts(
  allocations: readonly HumanReviewBatchAllocation[],
): Record<HumanReviewCampaignCellId, number> {
  const result = Object.fromEntries(
    ALL_CELL_IDS.map((cellId) => [cellId, 0]),
  ) as Record<HumanReviewCampaignCellId, number>;
  for (const allocation of allocations) result[allocation.cellId] += 1;
  return result;
}

function balancedCells(
  counts: Record<HumanReviewCampaignCellId, number>,
): boolean {
  // Best-effort balance only: this intentionally permits uncovered cells when
  // the committed roster contains fewer than four reviewers.
  const values = Object.values(counts);
  return Math.max(...values) - Math.min(...values) <= 1;
}

function ticketPayload(
  value: unknown,
  errors: HumanReviewCampaignIssue[],
  path: string,
): HumanReviewPresentationTicketPayload | undefined {
  if (!isPlainRecord(value)) {
    addIssue(errors, "TICKET_INVALID", "ticket must be an object", path);
    return undefined;
  }
  rejectUnknownKeys(
    errors,
    value,
    [
      "schemaVersion",
      "campaignId",
      "batchId",
      "batchCommitmentDigestSha256",
      "allocationIndex",
      "assignmentId",
      "assignmentDigestSha256",
      "reviewerId",
      "nonceCommitmentSha256",
      "mediaByLabel",
      "presentedOrder",
      "issuedAt",
      "expiresAt",
    ],
    path,
  );
  if (value.schemaVersion !== HUMAN_REVIEW_PRESENTATION_TICKET_SCHEMA) {
    addIssue(errors, "VERSION_INVALID", "ticket schema is invalid", path);
  }
  for (const key of [
    "campaignId",
    "batchId",
    "assignmentId",
    "reviewerId",
  ] as const) {
    if (!safeIdentifier(value[key])) {
      addIssue(
        errors,
        "IDENTITY_INVALID",
        `${key} is invalid`,
        `${path}.${key}`,
      );
    }
  }
  for (const key of [
    "batchCommitmentDigestSha256",
    "assignmentDigestSha256",
    "nonceCommitmentSha256",
  ] as const) {
    if (!safeSha256(value[key])) {
      addIssue(errors, "DIGEST_INVALID", `${key} is invalid`, `${path}.${key}`);
    }
  }
  if (!nonNegativeSafeInteger(value.allocationIndex)) {
    addIssue(
      errors,
      "ALLOCATION_INDEX_INVALID",
      "allocationIndex is invalid",
      `${path}.allocationIndex`,
    );
  }
  let A: ReviewerVisibleMediaIdentity | undefined;
  let B: ReviewerVisibleMediaIdentity | undefined;
  if (!isPlainRecord(value.mediaByLabel)) {
    addIssue(
      errors,
      "MEDIA_INVALID",
      "mediaByLabel must be an object",
      `${path}.mediaByLabel`,
    );
  } else {
    rejectUnknownKeys(
      errors,
      value.mediaByLabel,
      ["A", "B"],
      `${path}.mediaByLabel`,
    );
    A = parseVisibleMedia(value.mediaByLabel.A, errors, `${path}.mediaByLabel.A`);
    B = parseVisibleMedia(value.mediaByLabel.B, errors, `${path}.mediaByLabel.B`);
    if (A && B && A.sha256 === B.sha256) {
      addIssue(
        errors,
        "MEDIA_INVALID",
        "A and B must be distinct media",
        `${path}.mediaByLabel`,
      );
    }
  }
  let presentedOrder:
    [HumanReviewLabel, HumanReviewLabel] | undefined;
  if (
    !isDenseArray(value.presentedOrder)
    || value.presentedOrder.length !== 2
    || !value.presentedOrder.every((item) => item === "A" || item === "B")
    || value.presentedOrder[0] === value.presentedOrder[1]
  ) {
    addIssue(
      errors,
      "PRESENTED_ORDER_INVALID",
      "presentedOrder must contain A and B once",
      `${path}.presentedOrder`,
    );
  } else {
    presentedOrder = [
      value.presentedOrder[0] as HumanReviewLabel,
      value.presentedOrder[1] as HumanReviewLabel,
    ];
  }
  if (!canonicalTimestamp(value.issuedAt)) {
    addIssue(errors, "TIME_INVALID", "issuedAt is invalid", `${path}.issuedAt`);
  }
  if (!canonicalTimestamp(value.expiresAt)) {
    addIssue(errors, "TIME_INVALID", "expiresAt is invalid", `${path}.expiresAt`);
  }
  if (
    canonicalTimestamp(value.issuedAt)
    && canonicalTimestamp(value.expiresAt)
    && Date.parse(value.expiresAt) <= Date.parse(value.issuedAt)
  ) {
    addIssue(
      errors,
      "TIME_INVALID",
      "expiresAt must be later than issuedAt",
      `${path}.expiresAt`,
    );
  }
  return value.schemaVersion === HUMAN_REVIEW_PRESENTATION_TICKET_SCHEMA
      && safeIdentifier(value.campaignId)
      && safeIdentifier(value.batchId)
      && safeSha256(value.batchCommitmentDigestSha256)
      && nonNegativeSafeInteger(value.allocationIndex)
      && safeIdentifier(value.assignmentId)
      && safeSha256(value.assignmentDigestSha256)
      && safeIdentifier(value.reviewerId)
      && safeSha256(value.nonceCommitmentSha256)
      && A
      && B
      && presentedOrder
      && canonicalTimestamp(value.issuedAt)
      && canonicalTimestamp(value.expiresAt)
    ? {
      schemaVersion: HUMAN_REVIEW_PRESENTATION_TICKET_SCHEMA,
      campaignId: value.campaignId,
      batchId: value.batchId,
      batchCommitmentDigestSha256:
        value.batchCommitmentDigestSha256,
      allocationIndex: value.allocationIndex,
      assignmentId: value.assignmentId,
      assignmentDigestSha256: value.assignmentDigestSha256,
      reviewerId: value.reviewerId,
      nonceCommitmentSha256: value.nonceCommitmentSha256,
      mediaByLabel: { A, B },
      presentedOrder,
      issuedAt: value.issuedAt,
      expiresAt: value.expiresAt,
    }
    : undefined;
}

export function digestHumanReviewPresentationTicket(
  value:
    | HumanReviewPresentationTicketPayload
    | HumanReviewPresentationTicket,
): string {
  return domainDigest(TICKET_DIGEST_DOMAIN, {
    schemaVersion: value.schemaVersion,
    campaignId: value.campaignId,
    batchId: value.batchId,
    batchCommitmentDigestSha256:
      value.batchCommitmentDigestSha256,
    allocationIndex: value.allocationIndex,
    assignmentId: value.assignmentId,
    assignmentDigestSha256: value.assignmentDigestSha256,
    reviewerId: value.reviewerId,
    nonceCommitmentSha256: value.nonceCommitmentSha256,
    mediaByLabel: value.mediaByLabel,
    presentedOrder: value.presentedOrder,
    issuedAt: value.issuedAt,
    expiresAt: value.expiresAt,
  });
}

export function inspectHumanReviewPresentationTicket(
  value: unknown,
): {
  valid: boolean;
  errors: HumanReviewCampaignIssue[];
  value?: HumanReviewPresentationTicket;
} {
  const errors: HumanReviewCampaignIssue[] = [];
  try {
    if (!isPlainRecord(value)) {
      addIssue(errors, "TICKET_INVALID", "ticket must be an object", "$");
      return { valid: false, errors };
    }
    rejectUnknownKeys(
      errors,
      value,
      [
        "schemaVersion",
        "campaignId",
        "batchId",
        "batchCommitmentDigestSha256",
        "allocationIndex",
        "assignmentId",
        "assignmentDigestSha256",
        "reviewerId",
        "nonceCommitmentSha256",
        "mediaByLabel",
        "presentedOrder",
        "issuedAt",
        "expiresAt",
        "ticketDigestSha256",
      ],
      "$",
    );
    const payload = ticketPayload({
      schemaVersion: value.schemaVersion,
      campaignId: value.campaignId,
      batchId: value.batchId,
      batchCommitmentDigestSha256:
        value.batchCommitmentDigestSha256,
      allocationIndex: value.allocationIndex,
      assignmentId: value.assignmentId,
      assignmentDigestSha256: value.assignmentDigestSha256,
      reviewerId: value.reviewerId,
      nonceCommitmentSha256: value.nonceCommitmentSha256,
      mediaByLabel: value.mediaByLabel,
      presentedOrder: value.presentedOrder,
      issuedAt: value.issuedAt,
      expiresAt: value.expiresAt,
    }, errors, "$");
    if (!safeSha256(value.ticketDigestSha256)) {
      addIssue(
        errors,
        "DIGEST_INVALID",
        "ticketDigestSha256 is invalid",
        "$.ticketDigestSha256",
      );
    } else if (
      payload
      && digestHumanReviewPresentationTicket(payload)
        !== value.ticketDigestSha256
    ) {
      addIssue(
        errors,
        "DIGEST_MISMATCH",
        "ticket digest does not match payload",
        "$.ticketDigestSha256",
      );
    }
    return errors.length === 0 && payload
        && safeSha256(value.ticketDigestSha256)
      ? {
        valid: true,
        errors: [],
        value: {
          ...payload,
          ticketDigestSha256: value.ticketDigestSha256,
        },
      }
      : { valid: false, errors };
  } catch (error) {
    addIssue(
      errors,
      "VALIDATION_EXCEPTION",
      error instanceof Error ? error.message : String(error),
      "$",
    );
    return { valid: false, errors };
  }
}

function inspectSignedTicket(
  value: unknown,
  errors: HumanReviewCampaignIssue[],
  path: string,
): SignedHumanReviewPresentationTicket | undefined {
  if (!isPlainRecord(value)) {
    addIssue(errors, "TICKET_INVALID", "signed ticket is invalid", path);
    return undefined;
  }
  rejectUnknownKeys(errors, value, ["ticket", "signature"], path);
  const inspection = inspectHumanReviewPresentationTicket(value.ticket);
  errors.push(...inspection.errors.map((issue) => ({
    ...issue,
    path: `${path}.ticket${issue.path === "$" ? "" : issue.path.slice(1)}`,
  })));
  const signature = signatureShape(
    value.signature,
    errors,
    `${path}.signature`,
  );
  return inspection.valid && inspection.value && signature
    ? { ticket: inspection.value, signature }
    : undefined;
}

export function buildHumanReviewPresentationTicket(input: {
  commitment: HumanReviewBatchCommitment;
  coordinatorSeed: string;
  signedAssignment: SignedHumanReviewAssignment;
  issuedAt: string;
}): HumanReviewPresentationTicket {
  const commitmentInspection =
    inspectHumanReviewBatchCommitment(input.commitment);
  if (!commitmentInspection.valid || !commitmentInspection.value) {
    throw new Error(
      commitmentInspection.errors.map((item) => item.message).join("; "),
    );
  }
  const assignmentInspection = inspectSignedHumanReviewAssignment(
    input.signedAssignment,
  );
  if (!assignmentInspection.valid) {
    throw new Error(assignmentInspection.errors.join("; "));
  }
  const commitment = commitmentInspection.value;
  const assignment = assignmentInspection.value.assignment;
  const allocation = deriveHumanReviewBatchAllocations({
    commitment,
    coordinatorSeed: input.coordinatorSeed,
  }).find((item) => item.assignmentId === assignment.assignmentId);
  if (!allocation) throw new Error("assignment is not in committed roster.");
  if (
    assignment.reviewerId !== allocation.reviewerId
    || assignment.sessionNonce !== allocation.sessionNonce
  ) {
    throw new Error(
      "assignment reviewer/sessionNonce does not match first derived allocation.",
    );
  }
  if (
    assignment.runId !== commitment.runId
    || assignment.caseId !== commitment.caseId
    || assignment.planId !== commitment.planId
  ) {
    throw new Error("assignment run/case/plan does not match commitment.");
  }
  if (
    digestHumanReviewRoleNeutralMediaPair({
      first: reviewerVisibleMediaIdentity(assignment.media.candidate),
      second: reviewerVisibleMediaIdentity(assignment.media.baseline),
    }) !== commitment.mediaPairDigestSha256
  ) {
    throw new Error("assignment media does not match committed media pair.");
  }
  if (
    !canonicalTimestamp(input.issuedAt)
    || Date.parse(input.issuedAt) < Date.parse(commitment.createdAt)
    || Date.parse(input.issuedAt) > Date.parse(assignment.expiresAt)
    || Date.parse(assignment.expiresAt) > Date.parse(commitment.closesAt)
  ) {
    throw new Error("ticket timing is outside commitment/assignment window.");
  }
  const mediaForLabel = (label: HumanReviewLabel) =>
    reviewerVisibleMediaIdentity(
      assignment.media[assignment.labelMapping[label]],
    );
  const payload: HumanReviewPresentationTicketPayload = {
    schemaVersion: HUMAN_REVIEW_PRESENTATION_TICKET_SCHEMA,
    campaignId: commitment.campaignId,
    batchId: commitment.batchId,
    batchCommitmentDigestSha256:
      commitment.commitmentDigestSha256,
    allocationIndex: allocation.allocationIndex,
    assignmentId: assignment.assignmentId,
    assignmentDigestSha256:
      assignment.assignmentDigestSha256,
    reviewerId: assignment.reviewerId,
    nonceCommitmentSha256: allocation.nonceCommitmentSha256,
    mediaByLabel: {
      A: mediaForLabel("A"),
      B: mediaForLabel("B"),
    },
    presentedOrder: [...assignment.presentedOrder],
    issuedAt: input.issuedAt,
    expiresAt: assignment.expiresAt,
  };
  const ticket: HumanReviewPresentationTicket = {
    ...payload,
    ticketDigestSha256:
      digestHumanReviewPresentationTicket(payload),
  };
  const inspection = inspectHumanReviewPresentationTicket(ticket);
  if (!inspection.valid || !inspection.value) {
    throw new Error(inspection.errors.map((item) => item.message).join("; "));
  }
  return inspection.value;
}

export function signHumanReviewPresentationTicket(input: {
  ticket: HumanReviewPresentationTicket;
  keyId: string;
  privateKey: HumanReviewPrivateKey;
}): SignedHumanReviewPresentationTicket {
  const inspection = inspectHumanReviewPresentationTicket(input.ticket);
  if (!inspection.valid || !inspection.value) {
    throw new Error(inspection.errors.map((item) => item.message).join("; "));
  }
  return {
    ticket: inspection.value,
    signature: coordinatorSignature(
      TICKET_SIGNATURE_DOMAIN,
      inspection.value.ticketDigestSha256,
      input.keyId,
      input.privateKey,
    ),
  };
}

/**
 * Coordinator/auditor validation path. The signed commitment contains the
 * complete reviewer roster and must not be delivered to a reviewer. Reviewer
 * clients must use validateHumanReviewPresentationTicketForReviewer instead.
 */
export function validateHumanReviewPresentationTicket(input: {
  signedCommitment: unknown;
  signedTicket: unknown;
  observedMediaByLabel: unknown;
  trustedKeys: readonly TrustedHumanReviewKey[];
  observedAt?: string;
}): HumanReviewPresentationValidationResult {
  const errors: HumanReviewCampaignIssue[] = [];
  try {
    const signedCommitment = inspectSignedCommitment(
      input.signedCommitment,
      errors,
      "$.signedCommitment",
    );
    const signedTicket = inspectSignedTicket(
      input.signedTicket,
      errors,
      "$.signedTicket",
    );
    if (signedCommitment) {
      const verification = validateHumanReviewDetachedDigestSignature({
        domain: COMMITMENT_SIGNATURE_DOMAIN,
        digestSha256:
          signedCommitment.commitment.commitmentDigestSha256,
        signature: signedCommitment.signature,
        trustedKeys: input.trustedKeys,
        requiredSignerRole: "trusted_coordinator",
      });
      if (!verification.valid) {
        addIssue(
          errors,
          "COMMITMENT_SIGNATURE_INVALID",
          verification.errors.join("; "),
          "$.signedCommitment.signature",
        );
      }
    }
    if (signedTicket) {
      const verification = validateHumanReviewDetachedDigestSignature({
        domain: TICKET_SIGNATURE_DOMAIN,
        digestSha256: signedTicket.ticket.ticketDigestSha256,
        signature: signedTicket.signature,
        trustedKeys: input.trustedKeys,
        requiredSignerRole: "trusted_coordinator",
      });
      if (!verification.valid) {
        addIssue(
          errors,
          "TICKET_SIGNATURE_INVALID",
          verification.errors.join("; "),
          "$.signedTicket.signature",
        );
      }
    }
    let observedA: ReviewerVisibleMediaIdentity | undefined;
    let observedB: ReviewerVisibleMediaIdentity | undefined;
    if (!isPlainRecord(input.observedMediaByLabel)) {
      addIssue(
        errors,
        "OBSERVED_MEDIA_INVALID",
        "observedMediaByLabel must be an object",
        "$.observedMediaByLabel",
      );
    } else {
      rejectUnknownKeys(
        errors,
        input.observedMediaByLabel,
        ["A", "B"],
        "$.observedMediaByLabel",
      );
      observedA = parseVisibleMedia(
        input.observedMediaByLabel.A,
        errors,
        "$.observedMediaByLabel.A",
      );
      observedB = parseVisibleMedia(
        input.observedMediaByLabel.B,
        errors,
        "$.observedMediaByLabel.B",
      );
    }
    if (signedCommitment && signedTicket) {
      const commitment = signedCommitment.commitment;
      const ticket = signedTicket.ticket;
      const slot = commitment.roster[ticket.allocationIndex];
      if (
        ticket.campaignId !== commitment.campaignId
        || ticket.batchId !== commitment.batchId
        || ticket.batchCommitmentDigestSha256
          !== commitment.commitmentDigestSha256
        || !slot
        || slot.assignmentId !== ticket.assignmentId
        || slot.reviewerId !== ticket.reviewerId
      ) {
        addIssue(
          errors,
          "TICKET_COMMITMENT_MISMATCH",
          "ticket does not match committed roster",
          "$.signedTicket.ticket",
        );
      }
      if (
        digestHumanReviewRoleNeutralMediaPair({
          first: ticket.mediaByLabel.A,
          second: ticket.mediaByLabel.B,
        }) !== commitment.mediaPairDigestSha256
      ) {
        addIssue(
          errors,
          "MEDIA_PAIR_MISMATCH",
          "ticket media pair does not match commitment",
          "$.signedTicket.ticket.mediaByLabel",
        );
      }
      if (
        Date.parse(ticket.issuedAt) < Date.parse(commitment.createdAt)
        || Date.parse(ticket.expiresAt) > Date.parse(commitment.closesAt)
      ) {
        addIssue(
          errors,
          "TICKET_TIME_INVALID",
          "ticket is outside commitment window",
          "$.signedTicket.ticket",
        );
      }
      if (
        observedA
        && observedB
        && (
          !canonicalEqual(observedA, ticket.mediaByLabel.A)
          || !canonicalEqual(observedB, ticket.mediaByLabel.B)
        )
      ) {
        addIssue(
          errors,
          "OBSERVED_MEDIA_MISMATCH",
          "observed A/B media do not match signed ticket",
          "$.observedMediaByLabel",
        );
      }
      if (input.observedAt !== undefined) {
        if (!canonicalTimestamp(input.observedAt)) {
          addIssue(
            errors,
            "TIME_INVALID",
            "observedAt is invalid",
            "$.observedAt",
          );
        } else if (
          Date.parse(input.observedAt) < Date.parse(ticket.issuedAt)
          || Date.parse(input.observedAt) > Date.parse(ticket.expiresAt)
        ) {
          addIssue(
            errors,
            "TICKET_EXPIRED",
            "ticket is not valid at observedAt",
            "$.observedAt",
          );
        }
      }
    }
    return errors.length === 0 && signedTicket
      ? { valid: true, errors: [], ticket: signedTicket.ticket }
      : { valid: false, errors };
  } catch (error) {
    addIssue(
      errors,
      "VALIDATION_EXCEPTION",
      error instanceof Error ? error.message : String(error),
      "$",
    );
    return { valid: false, errors };
  }
}

/**
 * Reviewer-facing validation path. It authenticates a redacted batch receipt
 * and the reviewer's own ticket without exposing the committed roster, media
 * pair, seed commitment, or other assignment identities.
 */
export function validateHumanReviewPresentationTicketForReviewer(input: {
  signedBatchReceipt: unknown;
  signedTicket: unknown;
  observedMediaByLabel: unknown;
  trustedKeys: readonly TrustedHumanReviewKey[];
  expectedTrustStoreDigest: string;
  observedAt?: string;
}): HumanReviewPresentationValidationResult {
  const errors: HumanReviewCampaignIssue[] = [];
  try {
    const signedReceipt = inspectSignedReceipt(
      input.signedBatchReceipt,
      errors,
      "$.signedBatchReceipt",
    );
    const signedTicket = inspectSignedTicket(
      input.signedTicket,
      errors,
      "$.signedTicket",
    );
    if (!safeSha256(input.expectedTrustStoreDigest)) {
      addIssue(
        errors,
        "EXPECTED_TRUST_STORE_INVALID",
        "expectedTrustStoreDigest must be a lowercase SHA-256",
        "$.expectedTrustStoreDigest",
      );
    }
    if (signedReceipt) {
      const verification = validateHumanReviewDetachedDigestSignature({
        domain: RECEIPT_SIGNATURE_DOMAIN,
        digestSha256: signedReceipt.receipt.receiptDigestSha256,
        signature: signedReceipt.signature,
        trustedKeys: input.trustedKeys,
        requiredSignerRole: "trusted_coordinator",
      });
      if (!verification.valid) {
        addIssue(
          errors,
          "RECEIPT_SIGNATURE_INVALID",
          verification.errors.join("; "),
          "$.signedBatchReceipt.signature",
        );
      }
      if (
        safeSha256(input.expectedTrustStoreDigest)
        && signedReceipt.receipt.trustStoreDigest
          !== input.expectedTrustStoreDigest
      ) {
        addIssue(
          errors,
          "TRUST_STORE_MISMATCH",
          "receipt does not bind the expected out-of-band trust store",
          "$.signedBatchReceipt.receipt.trustStoreDigest",
        );
      }
    }
    if (signedTicket) {
      const verification = validateHumanReviewDetachedDigestSignature({
        domain: TICKET_SIGNATURE_DOMAIN,
        digestSha256: signedTicket.ticket.ticketDigestSha256,
        signature: signedTicket.signature,
        trustedKeys: input.trustedKeys,
        requiredSignerRole: "trusted_coordinator",
      });
      if (!verification.valid) {
        addIssue(
          errors,
          "TICKET_SIGNATURE_INVALID",
          verification.errors.join("; "),
          "$.signedTicket.signature",
        );
      }
    }
    let observedA: ReviewerVisibleMediaIdentity | undefined;
    let observedB: ReviewerVisibleMediaIdentity | undefined;
    if (!isPlainRecord(input.observedMediaByLabel)) {
      addIssue(
        errors,
        "OBSERVED_MEDIA_INVALID",
        "observedMediaByLabel must be an object",
        "$.observedMediaByLabel",
      );
    } else {
      rejectUnknownKeys(
        errors,
        input.observedMediaByLabel,
        ["A", "B"],
        "$.observedMediaByLabel",
      );
      observedA = parseVisibleMedia(
        input.observedMediaByLabel.A,
        errors,
        "$.observedMediaByLabel.A",
      );
      observedB = parseVisibleMedia(
        input.observedMediaByLabel.B,
        errors,
        "$.observedMediaByLabel.B",
      );
    }
    if (signedReceipt && signedTicket) {
      const receipt = signedReceipt.receipt;
      const ticket = signedTicket.ticket;
      if (
        ticket.campaignId !== receipt.campaignId
        || ticket.batchId !== receipt.batchId
        || ticket.batchCommitmentDigestSha256
          !== receipt.batchCommitmentDigestSha256
      ) {
        addIssue(
          errors,
          "TICKET_RECEIPT_MISMATCH",
          "ticket does not match the signed batch receipt",
          "$.signedTicket.ticket",
        );
      }
      if (
        Date.parse(ticket.issuedAt) < Date.parse(receipt.createdAt)
        || Date.parse(ticket.expiresAt) > Date.parse(receipt.closesAt)
      ) {
        addIssue(
          errors,
          "TICKET_TIME_INVALID",
          "ticket is outside the signed receipt window",
          "$.signedTicket.ticket",
        );
      }
      if (
        observedA
        && observedB
        && (
          !canonicalEqual(observedA, ticket.mediaByLabel.A)
          || !canonicalEqual(observedB, ticket.mediaByLabel.B)
        )
      ) {
        addIssue(
          errors,
          "OBSERVED_MEDIA_MISMATCH",
          "observed A/B media do not match signed ticket",
          "$.observedMediaByLabel",
        );
      }
      if (input.observedAt !== undefined) {
        if (!canonicalTimestamp(input.observedAt)) {
          addIssue(
            errors,
            "TIME_INVALID",
            "observedAt is invalid",
            "$.observedAt",
          );
        } else if (
          Date.parse(input.observedAt) < Date.parse(ticket.issuedAt)
          || Date.parse(input.observedAt) > Date.parse(ticket.expiresAt)
        ) {
          addIssue(
            errors,
            "TICKET_EXPIRED",
            "ticket is not valid at observedAt",
            "$.observedAt",
          );
        }
      }
    }
    return errors.length === 0 && signedTicket
      ? { valid: true, errors: [], ticket: signedTicket.ticket }
      : { valid: false, errors };
  } catch (error) {
    addIssue(
      errors,
      "VALIDATION_EXCEPTION",
      error instanceof Error ? error.message : String(error),
      "$",
    );
    return { valid: false, errors };
  }
}

/**
 * Coordinator/auditor compatibility path. Reviewers must use
 * buildHumanReviewResponseFromReviewerTicket so the full roster-bearing
 * commitment is never placed in their process.
 */
export function buildHumanReviewResponseFromTicket(input: {
  signedCommitment: unknown;
  signedTicket: unknown;
  observedMediaByLabel: unknown;
  trustedKeys: readonly TrustedHumanReviewKey[];
  vote: HumanReviewVote;
  ratings: HumanReviewLabelRatings;
  reviewedAt: string;
}): HumanReviewResponse {
  const validation = validateHumanReviewPresentationTicket({
    signedCommitment: input.signedCommitment,
    signedTicket: input.signedTicket,
    observedMediaByLabel: input.observedMediaByLabel,
    trustedKeys: input.trustedKeys,
    observedAt: input.reviewedAt,
  });
  if (!validation.valid || !validation.ticket) {
    throw new Error(validation.errors.map((item) => item.message).join("; "));
  }
  const ticket = validation.ticket;
  const payload = {
    schemaVersion: HUMAN_REVIEW_RESPONSE_SCHEMA,
    assignmentId: ticket.assignmentId,
    assignmentDigestSha256: ticket.assignmentDigestSha256,
    reviewerId: ticket.reviewerId,
    vote: input.vote,
    ratings: {
      A: { ...input.ratings.A },
      B: { ...input.ratings.B },
    },
    reviewedAt: input.reviewedAt,
  } as const;
  const response: HumanReviewResponse = {
    ...payload,
    responseDigestSha256: digestHumanReviewResponse(payload),
  };
  const inspection = inspectHumanReviewResponse(response);
  if (!inspection.valid) throw new Error(inspection.errors.join("; "));
  return inspection.value;
}

export function buildHumanReviewResponseFromReviewerTicket(input: {
  signedBatchReceipt: unknown;
  signedTicket: unknown;
  observedMediaByLabel: unknown;
  trustedKeys: readonly TrustedHumanReviewKey[];
  expectedTrustStoreDigest: string;
  vote: HumanReviewVote;
  ratings: HumanReviewLabelRatings;
  reviewedAt: string;
}): HumanReviewResponse {
  const validation = validateHumanReviewPresentationTicketForReviewer({
    signedBatchReceipt: input.signedBatchReceipt,
    signedTicket: input.signedTicket,
    observedMediaByLabel: input.observedMediaByLabel,
    trustedKeys: input.trustedKeys,
    expectedTrustStoreDigest: input.expectedTrustStoreDigest,
    observedAt: input.reviewedAt,
  });
  if (!validation.valid || !validation.ticket) {
    throw new Error(validation.errors.map((item) => item.message).join("; "));
  }
  const ticket = validation.ticket;
  const payload = {
    schemaVersion: HUMAN_REVIEW_RESPONSE_SCHEMA,
    assignmentId: ticket.assignmentId,
    assignmentDigestSha256: ticket.assignmentDigestSha256,
    reviewerId: ticket.reviewerId,
    vote: input.vote,
    ratings: {
      A: { ...input.ratings.A },
      B: { ...input.ratings.B },
    },
    reviewedAt: input.reviewedAt,
  } as const;
  const response: HumanReviewResponse = {
    ...payload,
    responseDigestSha256: digestHumanReviewResponse(payload),
  };
  const inspection = inspectHumanReviewResponse(response);
  if (!inspection.valid) throw new Error(inspection.errors.join("; "));
  return inspection.value;
}

function parseResponseReferences(
  value: unknown,
  errors: HumanReviewCampaignIssue[],
  path: string,
): HumanReviewBatchResponseReference[] | undefined {
  if (!Array.isArray(value) || value.length === 0) {
    addIssue(errors, "RESPONSE_SET_INVALID", "responses must be non-empty", path);
    return undefined;
  }
  if (!isDenseArray(value)) {
    addIssue(
      errors,
      "RESPONSE_SET_INVALID",
      "responses must be a dense array",
      path,
    );
    return undefined;
  }
  const responses: HumanReviewBatchResponseReference[] = [];
  const assignmentIds = new Set<string>();
  const digests = new Set<string>();
  value.forEach((raw, index) => {
    const itemPath = `${path}[${index}]`;
    if (!isPlainRecord(raw)) {
      addIssue(errors, "RESPONSE_SET_INVALID", "response ref is invalid", itemPath);
      return;
    }
    rejectUnknownKeys(
      errors,
      raw,
      ["allocationIndex", "assignmentId", "responseDigestSha256"],
      itemPath,
    );
    if (
      !nonNegativeSafeInteger(raw.allocationIndex)
      || raw.allocationIndex !== index
    ) {
      addIssue(
        errors,
        "RESPONSE_ORDER_INVALID",
        "response refs must be in contiguous allocation order",
        `${itemPath}.allocationIndex`,
      );
    }
    if (!safeIdentifier(raw.assignmentId)) {
      addIssue(
        errors,
        "IDENTITY_INVALID",
        "assignmentId is invalid",
        `${itemPath}.assignmentId`,
      );
    }
    if (!safeSha256(raw.responseDigestSha256)) {
      addIssue(
        errors,
        "DIGEST_INVALID",
        "response digest is invalid",
        `${itemPath}.responseDigestSha256`,
      );
    }
    if (
      nonNegativeSafeInteger(raw.allocationIndex)
      && safeIdentifier(raw.assignmentId)
      && safeSha256(raw.responseDigestSha256)
    ) {
      if (
        assignmentIds.has(raw.assignmentId)
        || digests.has(raw.responseDigestSha256)
      ) {
        addIssue(
          errors,
          "RESPONSE_REPLAY",
          "response reference is duplicated",
          itemPath,
        );
      }
      assignmentIds.add(raw.assignmentId);
      digests.add(raw.responseDigestSha256);
      responses.push({
        allocationIndex: raw.allocationIndex,
        assignmentId: raw.assignmentId,
        responseDigestSha256: raw.responseDigestSha256,
      });
    }
  });
  return responses.length === value.length ? responses : undefined;
}

export function digestHumanReviewCampaignResponseSet(
  responses: readonly HumanReviewBatchResponseReference[],
): string {
  return domainDigest(RESPONSE_SET_DIGEST_DOMAIN, responses);
}

function revealPayload(
  value: unknown,
  errors: HumanReviewCampaignIssue[],
  path: string,
): HumanReviewBatchRevealPayload | undefined {
  if (!isPlainRecord(value)) {
    addIssue(errors, "REVEAL_INVALID", "reveal must be an object", path);
    return undefined;
  }
  rejectUnknownKeys(
    errors,
    value,
    [
      "schemaVersion",
      "campaignId",
      "batchId",
      "batchCommitmentDigestSha256",
      "coordinatorSeed",
      "responses",
      "responseSetDigestSha256",
      "reviewBundleDigestSha256",
      "closedLogEntryDigestSha256",
      "revealedAt",
    ],
    path,
  );
  if (value.schemaVersion !== HUMAN_REVIEW_BATCH_REVEAL_SCHEMA) {
    addIssue(errors, "VERSION_INVALID", "reveal schema is invalid", path);
  }
  if (!safeIdentifier(value.campaignId) || !safeIdentifier(value.batchId)) {
    addIssue(errors, "IDENTITY_INVALID", "reveal identity is invalid", path);
  }
  for (const key of [
    "batchCommitmentDigestSha256",
    "responseSetDigestSha256",
    "reviewBundleDigestSha256",
    "closedLogEntryDigestSha256",
  ] as const) {
    if (!safeSha256(value[key])) {
      addIssue(errors, "DIGEST_INVALID", `${key} is invalid`, `${path}.${key}`);
    }
  }
  if (
    !canonicalCoordinatorSeed(value.coordinatorSeed)
  ) {
    addIssue(
      errors,
      "SEED_INVALID",
      "coordinatorSeed is invalid",
      `${path}.coordinatorSeed`,
    );
  }
  const responses = parseResponseReferences(
    value.responses,
    errors,
    `${path}.responses`,
  );
  if (
    responses
    && safeSha256(value.responseSetDigestSha256)
    && digestHumanReviewCampaignResponseSet(responses)
      !== value.responseSetDigestSha256
  ) {
    addIssue(
      errors,
      "RESPONSE_SET_DIGEST_MISMATCH",
      "response set digest does not match responses",
      `${path}.responseSetDigestSha256`,
    );
  }
  if (!canonicalTimestamp(value.revealedAt)) {
    addIssue(
      errors,
      "TIME_INVALID",
      "revealedAt is invalid",
      `${path}.revealedAt`,
    );
  }
  return value.schemaVersion === HUMAN_REVIEW_BATCH_REVEAL_SCHEMA
      && safeIdentifier(value.campaignId)
      && safeIdentifier(value.batchId)
      && safeSha256(value.batchCommitmentDigestSha256)
      && canonicalCoordinatorSeed(value.coordinatorSeed)
      && responses
      && safeSha256(value.responseSetDigestSha256)
      && safeSha256(value.reviewBundleDigestSha256)
      && safeSha256(value.closedLogEntryDigestSha256)
      && canonicalTimestamp(value.revealedAt)
    ? {
      schemaVersion: HUMAN_REVIEW_BATCH_REVEAL_SCHEMA,
      campaignId: value.campaignId,
      batchId: value.batchId,
      batchCommitmentDigestSha256:
        value.batchCommitmentDigestSha256,
      coordinatorSeed: value.coordinatorSeed,
      responses,
      responseSetDigestSha256: value.responseSetDigestSha256,
      reviewBundleDigestSha256: value.reviewBundleDigestSha256,
      closedLogEntryDigestSha256:
        value.closedLogEntryDigestSha256,
      revealedAt: value.revealedAt,
    }
    : undefined;
}

export function digestHumanReviewBatchReveal(
  value: HumanReviewBatchRevealPayload | HumanReviewBatchReveal,
): string {
  return domainDigest(REVEAL_DIGEST_DOMAIN, {
    schemaVersion: value.schemaVersion,
    campaignId: value.campaignId,
    batchId: value.batchId,
    batchCommitmentDigestSha256:
      value.batchCommitmentDigestSha256,
    coordinatorSeed: value.coordinatorSeed,
    responses: value.responses,
    responseSetDigestSha256: value.responseSetDigestSha256,
    reviewBundleDigestSha256: value.reviewBundleDigestSha256,
    closedLogEntryDigestSha256:
      value.closedLogEntryDigestSha256,
    revealedAt: value.revealedAt,
  });
}

export function inspectHumanReviewBatchReveal(value: unknown): {
  valid: boolean;
  errors: HumanReviewCampaignIssue[];
  value?: HumanReviewBatchReveal;
} {
  const errors: HumanReviewCampaignIssue[] = [];
  try {
    if (!isPlainRecord(value)) {
      addIssue(errors, "REVEAL_INVALID", "reveal must be an object", "$");
      return { valid: false, errors };
    }
    rejectUnknownKeys(
      errors,
      value,
      [
        "schemaVersion",
        "campaignId",
        "batchId",
        "batchCommitmentDigestSha256",
        "coordinatorSeed",
        "responses",
        "responseSetDigestSha256",
        "reviewBundleDigestSha256",
        "closedLogEntryDigestSha256",
        "revealedAt",
        "revealDigestSha256",
      ],
      "$",
    );
    const payload = revealPayload({
      schemaVersion: value.schemaVersion,
      campaignId: value.campaignId,
      batchId: value.batchId,
      batchCommitmentDigestSha256:
        value.batchCommitmentDigestSha256,
      coordinatorSeed: value.coordinatorSeed,
      responses: value.responses,
      responseSetDigestSha256: value.responseSetDigestSha256,
      reviewBundleDigestSha256: value.reviewBundleDigestSha256,
      closedLogEntryDigestSha256:
        value.closedLogEntryDigestSha256,
      revealedAt: value.revealedAt,
    }, errors, "$");
    if (!safeSha256(value.revealDigestSha256)) {
      addIssue(
        errors,
        "DIGEST_INVALID",
        "revealDigestSha256 is invalid",
        "$.revealDigestSha256",
      );
    } else if (
      payload
      && digestHumanReviewBatchReveal(payload)
        !== value.revealDigestSha256
    ) {
      addIssue(
        errors,
        "DIGEST_MISMATCH",
        "reveal digest does not match payload",
        "$.revealDigestSha256",
      );
    }
    return errors.length === 0 && payload
        && safeSha256(value.revealDigestSha256)
      ? {
        valid: true,
        errors: [],
        value: {
          ...payload,
          revealDigestSha256: value.revealDigestSha256,
        },
      }
      : { valid: false, errors };
  } catch (error) {
    addIssue(
      errors,
      "VALIDATION_EXCEPTION",
      error instanceof Error ? error.message : String(error),
      "$",
    );
    return { valid: false, errors };
  }
}

function inspectSignedReveal(
  value: unknown,
  errors: HumanReviewCampaignIssue[],
  path: string,
): SignedHumanReviewBatchReveal | undefined {
  if (!isPlainRecord(value)) {
    addIssue(errors, "REVEAL_INVALID", "signed reveal is invalid", path);
    return undefined;
  }
  rejectUnknownKeys(errors, value, ["reveal", "signature"], path);
  const inspection = inspectHumanReviewBatchReveal(value.reveal);
  errors.push(...inspection.errors.map((issue) => ({
    ...issue,
    path: `${path}.reveal${issue.path === "$" ? "" : issue.path.slice(1)}`,
  })));
  const signature = signatureShape(
    value.signature,
    errors,
    `${path}.signature`,
  );
  return inspection.valid && inspection.value && signature
    ? { reveal: inspection.value, signature }
    : undefined;
}

export function buildHumanReviewBatchReveal(input: {
  commitment: HumanReviewBatchCommitment;
  coordinatorSeed: string;
  responses: HumanReviewBatchResponseReference[];
  reviewBundleDigestSha256: string;
  closedLogEntryDigestSha256: string;
  revealedAt: string;
}): HumanReviewBatchReveal {
  const inspection = inspectHumanReviewBatchCommitment(input.commitment);
  if (!inspection.valid || !inspection.value) {
    throw new Error(inspection.errors.map((item) => item.message).join("; "));
  }
  deriveHumanReviewBatchAllocations({
    commitment: inspection.value,
    coordinatorSeed: input.coordinatorSeed,
  });
  const responses = input.responses
    .map((item) => ({ ...item }))
    .sort((left, right) => left.allocationIndex - right.allocationIndex);
  const payload: HumanReviewBatchRevealPayload = {
    schemaVersion: HUMAN_REVIEW_BATCH_REVEAL_SCHEMA,
    campaignId: inspection.value.campaignId,
    batchId: inspection.value.batchId,
    batchCommitmentDigestSha256:
      inspection.value.commitmentDigestSha256,
    coordinatorSeed: input.coordinatorSeed,
    responses,
    responseSetDigestSha256:
      digestHumanReviewCampaignResponseSet(responses),
    reviewBundleDigestSha256: input.reviewBundleDigestSha256,
    closedLogEntryDigestSha256:
      input.closedLogEntryDigestSha256,
    revealedAt: input.revealedAt,
  };
  const reveal: HumanReviewBatchReveal = {
    ...payload,
    revealDigestSha256: digestHumanReviewBatchReveal(payload),
  };
  const result = inspectHumanReviewBatchReveal(reveal);
  if (!result.valid || !result.value) {
    throw new Error(result.errors.map((item) => item.message).join("; "));
  }
  return result.value;
}

export function signHumanReviewBatchReveal(input: {
  reveal: HumanReviewBatchReveal;
  keyId: string;
  privateKey: HumanReviewPrivateKey;
}): SignedHumanReviewBatchReveal {
  const inspection = inspectHumanReviewBatchReveal(input.reveal);
  if (!inspection.valid || !inspection.value) {
    throw new Error(inspection.errors.map((item) => item.message).join("; "));
  }
  return {
    reveal: inspection.value,
    signature: coordinatorSignature(
      REVEAL_SIGNATURE_DOMAIN,
      inspection.value.revealDigestSha256,
      input.keyId,
      input.privateKey,
    ),
  };
}

function parseLogEvent(
  value: unknown,
  errors: HumanReviewCampaignIssue[],
  path: string,
): HumanReviewCampaignLogEvent | undefined {
  if (!isPlainRecord(value) || typeof value.type !== "string") {
    addIssue(errors, "LOG_EVENT_INVALID", "event is invalid", path);
    return undefined;
  }
  const batchId = safeIdentifier(value.batchId) ? value.batchId : undefined;
  if (!batchId) {
    addIssue(
      errors,
      "IDENTITY_INVALID",
      "event batchId is invalid",
      `${path}.batchId`,
    );
  }
  if (value.type === "batch_committed") {
    rejectUnknownKeys(
      errors,
      value,
      ["type", "batchId", "commitmentDigestSha256"],
      path,
    );
    if (!safeSha256(value.commitmentDigestSha256)) {
      addIssue(errors, "DIGEST_INVALID", "commitment digest is invalid", path);
      return undefined;
    }
    return batchId
      ? {
        type: "batch_committed",
        batchId,
        commitmentDigestSha256: value.commitmentDigestSha256,
      }
      : undefined;
  }
  if (value.type === "ticket_issued") {
    rejectUnknownKeys(
      errors,
      value,
      [
        "type",
        "batchId",
        "allocationIndex",
        "assignmentId",
        "ticketDigestSha256",
      ],
      path,
    );
    if (
      !nonNegativeSafeInteger(value.allocationIndex)
      || !safeIdentifier(value.assignmentId)
      || !safeSha256(value.ticketDigestSha256)
    ) {
      addIssue(errors, "LOG_EVENT_INVALID", "ticket event is invalid", path);
      return undefined;
    }
    return batchId
      ? {
        type: "ticket_issued",
        batchId,
        allocationIndex: value.allocationIndex,
        assignmentId: value.assignmentId,
        ticketDigestSha256: value.ticketDigestSha256,
      }
      : undefined;
  }
  if (value.type === "response_accepted") {
    rejectUnknownKeys(
      errors,
      value,
      [
        "type",
        "batchId",
        "allocationIndex",
        "assignmentId",
        "responseDigestSha256",
      ],
      path,
    );
    if (
      !nonNegativeSafeInteger(value.allocationIndex)
      || !safeIdentifier(value.assignmentId)
      || !safeSha256(value.responseDigestSha256)
    ) {
      addIssue(errors, "LOG_EVENT_INVALID", "response event is invalid", path);
      return undefined;
    }
    return batchId
      ? {
        type: "response_accepted",
        batchId,
        allocationIndex: value.allocationIndex,
        assignmentId: value.assignmentId,
        responseDigestSha256: value.responseDigestSha256,
      }
      : undefined;
  }
  if (value.type === "batch_closed") {
    rejectUnknownKeys(
      errors,
      value,
      [
        "type",
        "batchId",
        "responseSetDigestSha256",
        "reviewBundleDigestSha256",
      ],
      path,
    );
    if (
      !safeSha256(value.responseSetDigestSha256)
      || !safeSha256(value.reviewBundleDigestSha256)
    ) {
      addIssue(errors, "LOG_EVENT_INVALID", "close event is invalid", path);
      return undefined;
    }
    return batchId
      ? {
        type: "batch_closed",
        batchId,
        responseSetDigestSha256: value.responseSetDigestSha256,
        reviewBundleDigestSha256: value.reviewBundleDigestSha256,
      }
      : undefined;
  }
  if (value.type === "batch_revealed") {
    rejectUnknownKeys(
      errors,
      value,
      ["type", "batchId", "revealDigestSha256"],
      path,
    );
    if (!safeSha256(value.revealDigestSha256)) {
      addIssue(errors, "LOG_EVENT_INVALID", "reveal event is invalid", path);
      return undefined;
    }
    return batchId
      ? {
        type: "batch_revealed",
        batchId,
        revealDigestSha256: value.revealDigestSha256,
      }
      : undefined;
  }
  addIssue(errors, "LOG_EVENT_INVALID", "event type is unsupported", `${path}.type`);
  return undefined;
}

function logEntryPayload(
  value: unknown,
  errors: HumanReviewCampaignIssue[],
  path: string,
): HumanReviewCampaignLogEntryPayload | undefined {
  if (!isPlainRecord(value)) {
    addIssue(errors, "LOG_ENTRY_INVALID", "log entry must be an object", path);
    return undefined;
  }
  rejectUnknownKeys(
    errors,
    value,
    [
      "schemaVersion",
      "campaignId",
      "sequence",
      "previousEntryDigestSha256",
      "event",
      "occurredAt",
    ],
    path,
  );
  if (value.schemaVersion !== HUMAN_REVIEW_CAMPAIGN_LOG_ENTRY_SCHEMA) {
    addIssue(errors, "VERSION_INVALID", "log schema is invalid", path);
  }
  if (!safeIdentifier(value.campaignId)) {
    addIssue(errors, "IDENTITY_INVALID", "campaignId is invalid", path);
  }
  if (!nonNegativeSafeInteger(value.sequence)) {
    addIssue(errors, "LOG_SEQUENCE_INVALID", "sequence is invalid", path);
  }
  if (!safeSha256(value.previousEntryDigestSha256)) {
    addIssue(errors, "DIGEST_INVALID", "previous digest is invalid", path);
  }
  const event = parseLogEvent(value.event, errors, `${path}.event`);
  if (!canonicalTimestamp(value.occurredAt)) {
    addIssue(errors, "TIME_INVALID", "occurredAt is invalid", path);
  }
  return value.schemaVersion === HUMAN_REVIEW_CAMPAIGN_LOG_ENTRY_SCHEMA
      && safeIdentifier(value.campaignId)
      && nonNegativeSafeInteger(value.sequence)
      && safeSha256(value.previousEntryDigestSha256)
      && event
      && canonicalTimestamp(value.occurredAt)
    ? {
      schemaVersion: HUMAN_REVIEW_CAMPAIGN_LOG_ENTRY_SCHEMA,
      campaignId: value.campaignId,
      sequence: value.sequence,
      previousEntryDigestSha256: value.previousEntryDigestSha256,
      event,
      occurredAt: value.occurredAt,
    }
    : undefined;
}

export function digestHumanReviewCampaignLogEntry(
  value:
    | HumanReviewCampaignLogEntryPayload
    | HumanReviewCampaignLogEntry,
): string {
  return domainDigest(LOG_ENTRY_DIGEST_DOMAIN, {
    schemaVersion: value.schemaVersion,
    campaignId: value.campaignId,
    sequence: value.sequence,
    previousEntryDigestSha256: value.previousEntryDigestSha256,
    event: value.event,
    occurredAt: value.occurredAt,
  });
}

export function inspectHumanReviewCampaignLogEntry(value: unknown): {
  valid: boolean;
  errors: HumanReviewCampaignIssue[];
  value?: HumanReviewCampaignLogEntry;
} {
  const errors: HumanReviewCampaignIssue[] = [];
  try {
    if (!isPlainRecord(value)) {
      addIssue(errors, "LOG_ENTRY_INVALID", "entry must be an object", "$");
      return { valid: false, errors };
    }
    rejectUnknownKeys(
      errors,
      value,
      [
        "schemaVersion",
        "campaignId",
        "sequence",
        "previousEntryDigestSha256",
        "event",
        "occurredAt",
        "entryDigestSha256",
      ],
      "$",
    );
    const payload = logEntryPayload({
      schemaVersion: value.schemaVersion,
      campaignId: value.campaignId,
      sequence: value.sequence,
      previousEntryDigestSha256: value.previousEntryDigestSha256,
      event: value.event,
      occurredAt: value.occurredAt,
    }, errors, "$");
    if (!safeSha256(value.entryDigestSha256)) {
      addIssue(errors, "DIGEST_INVALID", "entry digest is invalid", "$");
    } else if (
      payload
      && digestHumanReviewCampaignLogEntry(payload)
        !== value.entryDigestSha256
    ) {
      addIssue(errors, "DIGEST_MISMATCH", "entry digest mismatch", "$");
    }
    return errors.length === 0 && payload
        && safeSha256(value.entryDigestSha256)
      ? {
        valid: true,
        errors: [],
        value: {
          ...payload,
          entryDigestSha256: value.entryDigestSha256,
        },
      }
      : { valid: false, errors };
  } catch (error) {
    addIssue(
      errors,
      "VALIDATION_EXCEPTION",
      error instanceof Error ? error.message : String(error),
      "$",
    );
    return { valid: false, errors };
  }
}

function inspectSignedLogEntry(
  value: unknown,
  errors: HumanReviewCampaignIssue[],
  path: string,
): SignedHumanReviewCampaignLogEntry | undefined {
  if (!isPlainRecord(value)) {
    addIssue(errors, "LOG_ENTRY_INVALID", "signed log entry is invalid", path);
    return undefined;
  }
  rejectUnknownKeys(errors, value, ["entry", "signature"], path);
  const inspection = inspectHumanReviewCampaignLogEntry(value.entry);
  errors.push(...inspection.errors.map((issue) => ({
    ...issue,
    path: `${path}.entry${issue.path === "$" ? "" : issue.path.slice(1)}`,
  })));
  const signature = signatureShape(
    value.signature,
    errors,
    `${path}.signature`,
  );
  return inspection.valid && inspection.value && signature
    ? { entry: inspection.value, signature }
    : undefined;
}

export function buildHumanReviewCampaignLogEntry(input: {
  campaignId: string;
  previousEntry?: SignedHumanReviewCampaignLogEntry;
  event: HumanReviewCampaignLogEvent;
  occurredAt: string;
}): HumanReviewCampaignLogEntry {
  let previousDigest = ZERO_SHA256;
  let sequence = 0;
  if (input.previousEntry) {
    const errors: HumanReviewCampaignIssue[] = [];
    const previous = inspectSignedLogEntry(
      input.previousEntry,
      errors,
      "$.previousEntry",
    );
    if (!previous) {
      throw new Error(errors.map((item) => item.message).join("; "));
    }
    if (previous.entry.campaignId !== input.campaignId) {
      throw new Error("previous log entry belongs to another campaign.");
    }
    previousDigest = previous.entry.entryDigestSha256;
    sequence = previous.entry.sequence + 1;
  }
  const payload: HumanReviewCampaignLogEntryPayload = {
    schemaVersion: HUMAN_REVIEW_CAMPAIGN_LOG_ENTRY_SCHEMA,
    campaignId: input.campaignId,
    sequence,
    previousEntryDigestSha256: previousDigest,
    event: input.event,
    occurredAt: input.occurredAt,
  };
  const entry: HumanReviewCampaignLogEntry = {
    ...payload,
    entryDigestSha256:
      digestHumanReviewCampaignLogEntry(payload),
  };
  const inspection = inspectHumanReviewCampaignLogEntry(entry);
  if (!inspection.valid || !inspection.value) {
    throw new Error(inspection.errors.map((item) => item.message).join("; "));
  }
  return inspection.value;
}

export function signHumanReviewCampaignLogEntry(input: {
  entry: HumanReviewCampaignLogEntry;
  keyId: string;
  privateKey: HumanReviewPrivateKey;
}): SignedHumanReviewCampaignLogEntry {
  const inspection = inspectHumanReviewCampaignLogEntry(input.entry);
  if (!inspection.valid || !inspection.value) {
    throw new Error(inspection.errors.map((item) => item.message).join("; "));
  }
  return {
    entry: inspection.value,
    signature: coordinatorSignature(
      LOG_ENTRY_SIGNATURE_DOMAIN,
      inspection.value.entryDigestSha256,
      input.keyId,
      input.privateKey,
    ),
  };
}

export function digestHumanReviewCampaignEvidence(
  value:
    | HumanReviewCampaignEvidencePayload
    | HumanReviewCampaignEvidence,
): string {
  return domainDigest(EVIDENCE_DIGEST_DOMAIN, {
    schemaVersion: value.schemaVersion,
    campaignId: value.campaignId,
    batchId: value.batchId,
    signedCommitment: value.signedCommitment,
    signedTickets: value.signedTickets,
    signedReveal: value.signedReveal,
    logEntries: value.logEntries,
    reviewBundleDigestSha256: value.reviewBundleDigestSha256,
    finalLogHeadDigestSha256: value.finalLogHeadDigestSha256,
    recordedAt: value.recordedAt,
  });
}

export function buildHumanReviewCampaignEvidence(
  input: Omit<
    HumanReviewCampaignEvidencePayload,
    "schemaVersion"
  >,
): HumanReviewCampaignEvidence {
  const payload: HumanReviewCampaignEvidencePayload = {
    schemaVersion: HUMAN_REVIEW_CAMPAIGN_EVIDENCE_SCHEMA,
    campaignId: input.campaignId,
    batchId: input.batchId,
    signedCommitment: input.signedCommitment,
    signedTickets: [...input.signedTickets],
    signedReveal: input.signedReveal,
    logEntries: [...input.logEntries],
    reviewBundleDigestSha256: input.reviewBundleDigestSha256,
    finalLogHeadDigestSha256: input.finalLogHeadDigestSha256,
    recordedAt: input.recordedAt,
  };
  return {
    ...payload,
    evidenceDigestSha256:
      digestHumanReviewCampaignEvidence(payload),
  };
}

type ParsedEvidence = {
  evidence: HumanReviewCampaignEvidence;
  signedCommitment: SignedHumanReviewBatchCommitment;
  signedTickets: SignedHumanReviewPresentationTicket[];
  signedReveal: SignedHumanReviewBatchReveal;
  logEntries: SignedHumanReviewCampaignLogEntry[];
};

function parseEvidence(
  value: unknown,
  errors: HumanReviewCampaignIssue[],
): ParsedEvidence | undefined {
  if (!isPlainRecord(value)) {
    addIssue(errors, "ROOT_INVALID", "evidence must be an object", "$");
    return undefined;
  }
  rejectUnknownKeys(
    errors,
    value,
    [
      "schemaVersion",
      "campaignId",
      "batchId",
      "signedCommitment",
      "signedTickets",
      "signedReveal",
      "logEntries",
      "reviewBundleDigestSha256",
      "finalLogHeadDigestSha256",
      "recordedAt",
      "evidenceDigestSha256",
    ],
    "$",
  );
  if (value.schemaVersion !== HUMAN_REVIEW_CAMPAIGN_EVIDENCE_SCHEMA) {
    addIssue(errors, "VERSION_INVALID", "evidence schema is invalid", "$");
  }
  if (!safeIdentifier(value.campaignId) || !safeIdentifier(value.batchId)) {
    addIssue(errors, "IDENTITY_INVALID", "campaign/batch ID is invalid", "$");
  }
  for (const key of [
    "reviewBundleDigestSha256",
    "finalLogHeadDigestSha256",
    "evidenceDigestSha256",
  ] as const) {
    if (!safeSha256(value[key])) {
      addIssue(errors, "DIGEST_INVALID", `${key} is invalid`, `$.${key}`);
    }
  }
  if (!canonicalTimestamp(value.recordedAt)) {
    addIssue(errors, "TIME_INVALID", "recordedAt is invalid", "$.recordedAt");
  }
  const signedCommitment = inspectSignedCommitment(
    value.signedCommitment,
    errors,
    "$.signedCommitment",
  );
  const signedTickets: SignedHumanReviewPresentationTicket[] = [];
  if (!Array.isArray(value.signedTickets) || value.signedTickets.length === 0) {
    addIssue(errors, "TICKETS_INVALID", "signedTickets must be non-empty", "$");
  } else if (!isDenseArray(value.signedTickets)) {
    addIssue(
      errors,
      "TICKETS_INVALID",
      "signedTickets must be a dense array",
      "$.signedTickets",
    );
  } else {
    value.signedTickets.forEach((ticket, index) => {
      const parsed = inspectSignedTicket(
        ticket,
        errors,
        `$.signedTickets[${index}]`,
      );
      if (parsed) signedTickets.push(parsed);
    });
  }
  const signedReveal = inspectSignedReveal(
    value.signedReveal,
    errors,
    "$.signedReveal",
  );
  const logEntries: SignedHumanReviewCampaignLogEntry[] = [];
  if (!Array.isArray(value.logEntries) || value.logEntries.length === 0) {
    addIssue(errors, "LOG_INVALID", "logEntries must be non-empty", "$");
  } else if (!isDenseArray(value.logEntries)) {
    addIssue(
      errors,
      "LOG_INVALID",
      "logEntries must be a dense array",
      "$.logEntries",
    );
  } else {
    value.logEntries.forEach((entry, index) => {
      const parsed = inspectSignedLogEntry(
        entry,
        errors,
        `$.logEntries[${index}]`,
      );
      if (parsed) logEntries.push(parsed);
    });
  }
  if (
    safeSha256(value.evidenceDigestSha256)
    && value.schemaVersion === HUMAN_REVIEW_CAMPAIGN_EVIDENCE_SCHEMA
  ) {
    const measured = digestHumanReviewCampaignEvidence({
      schemaVersion: HUMAN_REVIEW_CAMPAIGN_EVIDENCE_SCHEMA,
      campaignId: String(value.campaignId),
      batchId: String(value.batchId),
      signedCommitment: value.signedCommitment as
        SignedHumanReviewBatchCommitment,
      signedTickets: value.signedTickets as
        SignedHumanReviewPresentationTicket[],
      signedReveal: value.signedReveal as SignedHumanReviewBatchReveal,
      logEntries: value.logEntries as SignedHumanReviewCampaignLogEntry[],
      reviewBundleDigestSha256:
        String(value.reviewBundleDigestSha256),
      finalLogHeadDigestSha256:
        String(value.finalLogHeadDigestSha256),
      recordedAt: String(value.recordedAt),
    });
    if (measured !== value.evidenceDigestSha256) {
      addIssue(
        errors,
        "DIGEST_MISMATCH",
        "evidence digest does not match payload",
        "$.evidenceDigestSha256",
      );
    }
  }
  if (
    errors.length === 0
    && signedCommitment
    && signedReveal
    && signedTickets.length === (value.signedTickets as unknown[]).length
    && logEntries.length === (value.logEntries as unknown[]).length
    && safeIdentifier(value.campaignId)
    && safeIdentifier(value.batchId)
    && safeSha256(value.reviewBundleDigestSha256)
    && safeSha256(value.finalLogHeadDigestSha256)
    && canonicalTimestamp(value.recordedAt)
    && safeSha256(value.evidenceDigestSha256)
  ) {
    return {
      evidence: {
        schemaVersion: HUMAN_REVIEW_CAMPAIGN_EVIDENCE_SCHEMA,
        campaignId: value.campaignId,
        batchId: value.batchId,
        signedCommitment,
        signedTickets,
        signedReveal,
        logEntries,
        reviewBundleDigestSha256:
          value.reviewBundleDigestSha256,
        finalLogHeadDigestSha256:
          value.finalLogHeadDigestSha256,
        recordedAt: value.recordedAt,
        evidenceDigestSha256: value.evidenceDigestSha256,
      },
      signedCommitment,
      signedTickets,
      signedReveal,
      logEntries,
    };
  }
  return undefined;
}

export type HumanReviewCampaignValidationOptions = {
  trustedKeys: readonly TrustedHumanReviewKey[];
  reviewBundle: unknown;
  expectedLogHeadDigest: string;
  /**
   * Out-of-band digest of the exact active trust-store projection. This module
   * cannot derive validity/revocation scope from bare public keys, so callers
   * must supply the digest and validation always binds the commitment to it.
   */
  expectedTrustStoreDigest: string;
  expectedRunId?: string;
  expectedCaseId?: string;
  expectedPlanId?: string;
};

function verifyDetachedCoordinator(input: {
  domain: string;
  digestSha256: string;
  signature: HumanReviewSignature;
  trustedKeys: readonly TrustedHumanReviewKey[];
  errors: HumanReviewCampaignIssue[];
  code: string;
  path: string;
}): void {
  const verification = validateHumanReviewDetachedDigestSignature({
    domain: input.domain,
    digestSha256: input.digestSha256,
    signature: input.signature,
    trustedKeys: input.trustedKeys,
    requiredSignerRole: "trusted_coordinator",
  });
  if (!verification.valid) {
    addIssue(
      input.errors,
      input.code,
      verification.errors.join("; "),
      input.path,
    );
  }
}

export function validateHumanReviewCampaignEvidence(
  value: unknown,
  options: HumanReviewCampaignValidationOptions,
): HumanReviewCampaignValidationResult {
  const errors: HumanReviewCampaignIssue[] = [];
  try {
    const parsed = parseEvidence(value, errors);
    if (!parsed) return { valid: false, errors };
    const {
      evidence,
      signedCommitment,
      signedTickets,
      signedReveal,
      logEntries,
    } = parsed;
    const commitment = signedCommitment.commitment;
    const reveal = signedReveal.reveal;

    verifyDetachedCoordinator({
      domain: COMMITMENT_SIGNATURE_DOMAIN,
      digestSha256: commitment.commitmentDigestSha256,
      signature: signedCommitment.signature,
      trustedKeys: options.trustedKeys,
      errors,
      code: "COMMITMENT_SIGNATURE_INVALID",
      path: "$.signedCommitment.signature",
    });
    signedTickets.forEach((signedTicket, index) => {
      verifyDetachedCoordinator({
        domain: TICKET_SIGNATURE_DOMAIN,
        digestSha256: signedTicket.ticket.ticketDigestSha256,
        signature: signedTicket.signature,
        trustedKeys: options.trustedKeys,
        errors,
        code: "TICKET_SIGNATURE_INVALID",
        path: `$.signedTickets[${index}].signature`,
      });
    });
    verifyDetachedCoordinator({
      domain: REVEAL_SIGNATURE_DOMAIN,
      digestSha256: reveal.revealDigestSha256,
      signature: signedReveal.signature,
      trustedKeys: options.trustedKeys,
      errors,
      code: "REVEAL_SIGNATURE_INVALID",
      path: "$.signedReveal.signature",
    });
    logEntries.forEach((signedEntry, index) => {
      verifyDetachedCoordinator({
        domain: LOG_ENTRY_SIGNATURE_DOMAIN,
        digestSha256: signedEntry.entry.entryDigestSha256,
        signature: signedEntry.signature,
        trustedKeys: options.trustedKeys,
        errors,
        code: "LOG_SIGNATURE_INVALID",
        path: `$.logEntries[${index}].signature`,
      });
    });

    if (
      evidence.campaignId !== commitment.campaignId
      || evidence.batchId !== commitment.batchId
      || reveal.campaignId !== commitment.campaignId
      || reveal.batchId !== commitment.batchId
      || reveal.batchCommitmentDigestSha256
        !== commitment.commitmentDigestSha256
    ) {
      addIssue(
        errors,
        "CAMPAIGN_IDENTITY_MISMATCH",
        "campaign/batch identity is inconsistent",
        "$",
      );
    }
    for (const [actual, expected, label] of [
      [commitment.runId, options.expectedRunId, "runId"],
      [commitment.caseId, options.expectedCaseId, "caseId"],
      [commitment.planId, options.expectedPlanId, "planId"],
    ] as const) {
      if (expected !== undefined && actual !== expected) {
        addIssue(
          errors,
          "EXPECTED_IDENTITY_MISMATCH",
          `${label} does not match expected value`,
          `$.signedCommitment.commitment.${label}`,
        );
      }
    }
    if (!safeSha256(options.expectedTrustStoreDigest)) {
      addIssue(
        errors,
        "EXPECTED_TRUST_STORE_INVALID",
        "expectedTrustStoreDigest must be a lowercase SHA-256",
        "$.expectedTrustStoreDigest",
      );
    } else if (
      commitment.trustStoreDigest !== options.expectedTrustStoreDigest
    ) {
      addIssue(
        errors,
        "EXPECTED_IDENTITY_MISMATCH",
        "trustStoreDigest does not match expected value",
        "$.signedCommitment.commitment.trustStoreDigest",
      );
    }

    let allocations: HumanReviewBatchAllocation[] = [];
    try {
      allocations = deriveHumanReviewBatchAllocations({
        commitment,
        coordinatorSeed: reveal.coordinatorSeed,
      });
    } catch (error) {
      addIssue(
        errors,
        "SEED_OR_ALLOCATION_INVALID",
        error instanceof Error ? error.message : String(error),
        "$.signedReveal.reveal.coordinatorSeed",
      );
    }
    const measuredCellCounts = cellCounts(allocations);
    if (
      allocations.length !== commitment.roster.length
      || !balancedCells(measuredCellCounts)
    ) {
      addIssue(
        errors,
        "ALLOCATION_BALANCE_INVALID",
        "allocation is missing or four-cell counts differ by more than one; best-effort balance does not require every cell to be covered",
        "$.signedCommitment.commitment.roster",
      );
    }
    const uniqueDerivedNonces = new Set(
      allocations.map((item) => item.sessionNonce),
    );
    if (uniqueDerivedNonces.size !== allocations.length) {
      addIssue(
        errors,
        "SESSION_NONCE_REPLAY",
        "derived sessionNonce is duplicated",
        "$.signedReveal",
      );
    }

    const bundleValidation = validateHumanReviewBundle(
      options.reviewBundle,
      {
        trustedKeys: options.trustedKeys,
        expectedTrustStoreDigest: commitment.trustStoreDigest,
        expectedRunId: commitment.runId,
        expectedCaseId: commitment.caseId,
        expectedPlanId: commitment.planId,
        minReviewCount: commitment.roster.length,
      },
    );
    if (!bundleValidation.valid || !bundleValidation.metadata) {
      addIssue(
        errors,
        "REVIEW_BUNDLE_INVALID",
        bundleValidation.errors
          .map((item) => `${item.code}:${item.message}`)
          .join("; "),
        "$.reviewBundle",
      );
    }

    let measuredBundleDigest: string | undefined;
    try {
      measuredBundleDigest = digestHumanReviewBundle(
        options.reviewBundle as HumanReviewBundle,
      );
    } catch (error) {
      addIssue(
        errors,
        "REVIEW_BUNDLE_DIGEST_INVALID",
        error instanceof Error ? error.message : String(error),
        "$.reviewBundle",
      );
    }
    if (
      !measuredBundleDigest
      || evidence.reviewBundleDigestSha256 !== measuredBundleDigest
      || reveal.reviewBundleDigestSha256 !== measuredBundleDigest
    ) {
      addIssue(
        errors,
        "REVIEW_BUNDLE_DIGEST_MISMATCH",
        "campaign evidence/reveal do not bind the supplied bundle",
        "$.reviewBundleDigestSha256",
      );
    }

    const rawBundle = bundleValidation.valid
        && isPlainRecord(options.reviewBundle)
        && Array.isArray(options.reviewBundle.reviews)
      ? options.reviewBundle as unknown as HumanReviewBundle
      : undefined;
    const reviewByAssignment = new Map<string, {
      assignment: SignedHumanReviewAssignment;
      response: SignedHumanReviewResponse;
    }>();
    if (rawBundle) {
      rawBundle.reviews.forEach((review, index) => {
        const assignmentInspection = inspectSignedHumanReviewAssignment(
          review.signedAssignment,
        );
        const responseInspection = inspectSignedHumanReviewResponse(
          review.signedResponse,
        );
        if (!assignmentInspection.valid || !responseInspection.valid) {
          addIssue(
            errors,
            "REVIEW_PAIR_INVALID",
            "bundle review pair is structurally invalid",
            `$.reviewBundle.reviews[${index}]`,
          );
          return;
        }
        const assignmentId =
          assignmentInspection.value.assignment.assignmentId;
        if (reviewByAssignment.has(assignmentId)) {
          addIssue(
            errors,
            "ASSIGNMENT_REPLAY",
            "assignment is duplicated in bundle",
            `$.reviewBundle.reviews[${index}]`,
          );
        }
        reviewByAssignment.set(assignmentId, {
          assignment: assignmentInspection.value,
          response: responseInspection.value,
        });
      });
    }

    const ticketByAssignment = new Map<
      string,
      SignedHumanReviewPresentationTicket
    >();
    signedTickets.forEach((ticket, index) => {
      if (ticketByAssignment.has(ticket.ticket.assignmentId)) {
        addIssue(
          errors,
          "TICKET_REPLAY",
          "multiple tickets exist for one assignment",
          `$.signedTickets[${index}]`,
        );
      }
      ticketByAssignment.set(ticket.ticket.assignmentId, ticket);
    });
    if (
      signedTickets.length !== commitment.roster.length
      || reviewByAssignment.size !== commitment.roster.length
      || reveal.responses.length !== commitment.roster.length
    ) {
      addIssue(
        errors,
        "INCOMPLETE_RESPONSES",
        "every committed roster slot must have one ticket and response",
        "$",
      );
    }

    const responseReferences: HumanReviewBatchResponseReference[] = [];
    const actualNonces = new Set<string>();
    const assignmentDigests: string[] = [];
    const responseDigests: string[] = [];
    commitment.roster.forEach((slot) => {
      const path = `$.roster[${slot.allocationIndex}]`;
      const allocation = allocations[slot.allocationIndex];
      const ticket = ticketByAssignment.get(slot.assignmentId);
      const pair = reviewByAssignment.get(slot.assignmentId);
      if (!allocation || !ticket || !pair) {
        addIssue(
          errors,
          "ROSTER_SLOT_INCOMPLETE",
          "roster slot is missing allocation, ticket, or response",
          path,
        );
        return;
      }
      const assignment = pair.assignment.assignment;
      const response = pair.response.response;
      if (
        assignment.reviewerId !== slot.reviewerId
        || assignment.assignmentId !== slot.assignmentId
        || assignment.sessionNonce !== allocation.sessionNonce
        || assignment.labelMapping.A
          !== allocation.presentation.labelMapping.A
        || assignment.labelMapping.B
          !== allocation.presentation.labelMapping.B
        || !canonicalEqual(
          assignment.presentedOrder,
          allocation.presentation.presentedOrder,
        )
      ) {
        addIssue(
          errors,
          "ALLOCATION_MISMATCH",
          "sealed assignment does not match first derived allocation",
          path,
        );
      }
      if (actualNonces.has(assignment.sessionNonce)) {
        addIssue(
          errors,
          "SESSION_NONCE_REPLAY",
          "sessionNonce is duplicated",
          path,
        );
      }
      actualNonces.add(assignment.sessionNonce);
      const ticketValue = ticket.ticket;
      if (
        ticketValue.allocationIndex !== slot.allocationIndex
        || ticketValue.reviewerId !== slot.reviewerId
        || ticketValue.assignmentDigestSha256
          !== assignment.assignmentDigestSha256
        || ticketValue.batchCommitmentDigestSha256
          !== commitment.commitmentDigestSha256
        || ticketValue.nonceCommitmentSha256
          !== allocation.nonceCommitmentSha256
        || !canonicalEqual(
          ticketValue.presentedOrder,
          assignment.presentedOrder,
        )
      ) {
        addIssue(
          errors,
          "TICKET_ASSIGNMENT_MISMATCH",
          "redacted ticket does not bind sealed assignment",
          path,
        );
      }
      const expectedMediaByLabel = {
        A: reviewerVisibleMediaIdentity(
          assignment.media[assignment.labelMapping.A],
        ),
        B: reviewerVisibleMediaIdentity(
          assignment.media[assignment.labelMapping.B],
        ),
      };
      if (!canonicalEqual(ticketValue.mediaByLabel, expectedMediaByLabel)) {
        addIssue(
          errors,
          "TICKET_MEDIA_MAPPING_MISMATCH",
          "ticket A/B media do not match sealed mapping",
          path,
        );
      }
      if (
        digestHumanReviewRoleNeutralMediaPair({
          first: ticketValue.mediaByLabel.A,
          second: ticketValue.mediaByLabel.B,
        }) !== commitment.mediaPairDigestSha256
      ) {
        addIssue(
          errors,
          "MEDIA_PAIR_MISMATCH",
          "ticket media pair differs from commitment",
          path,
        );
      }
      if (
        response.assignmentId !== assignment.assignmentId
        || response.assignmentDigestSha256
          !== assignment.assignmentDigestSha256
        || response.reviewerId !== assignment.reviewerId
        || pair.response.signature.signerRole !== "reviewer"
      ) {
        addIssue(
          errors,
          "FORMAL_RESPONSE_INVALID",
          "formal campaign requires matching reviewer-signed response",
          path,
        );
      }
      if (
        Date.parse(response.reviewedAt) < Date.parse(ticketValue.issuedAt)
        || Date.parse(response.reviewedAt) > Date.parse(ticketValue.expiresAt)
      ) {
        addIssue(
          errors,
          "RESPONSE_TIME_INVALID",
          "response is outside ticket window",
          path,
        );
      }
      assignmentDigests.push(assignment.assignmentDigestSha256);
      responseDigests.push(response.responseDigestSha256);
      responseReferences.push({
        allocationIndex: slot.allocationIndex,
        assignmentId: slot.assignmentId,
        responseDigestSha256: response.responseDigestSha256,
      });
    });

    if (
      !canonicalEqual(reveal.responses, responseReferences)
      || reveal.responseSetDigestSha256
        !== digestHumanReviewCampaignResponseSet(responseReferences)
    ) {
      addIssue(
        errors,
        "REVEAL_RESPONSE_SET_MISMATCH",
        "reveal does not contain the exact roster response set",
        "$.signedReveal.reveal.responses",
      );
    }

    const expectedLogLength = commitment.roster.length * 2 + 3;
    if (logEntries.length !== expectedLogLength) {
      addIssue(
        errors,
        "LOG_INCOMPLETE",
        `single-batch log must contain ${expectedLogLength} entries`,
        "$.logEntries",
      );
    }
    logEntries.forEach((signedEntry, index) => {
      const entry = signedEntry.entry;
      const previous = index === 0
        ? ZERO_SHA256
        : logEntries[index - 1].entry.entryDigestSha256;
      if (
        entry.campaignId !== commitment.campaignId
        || entry.sequence !== index
        || entry.previousEntryDigestSha256 !== previous
      ) {
        addIssue(
          errors,
          "LOG_CHAIN_INVALID",
          "log sequence or previous digest is invalid",
          `$.logEntries[${index}]`,
        );
      }
      if (
        index > 0
        && Date.parse(entry.occurredAt)
          < Date.parse(logEntries[index - 1].entry.occurredAt)
      ) {
        addIssue(
          errors,
          "LOG_TIME_INVALID",
          "log timestamps must be non-decreasing",
          `$.logEntries[${index}].entry.occurredAt`,
        );
      }
    });

    const commitEvent = logEntries[0]?.entry.event;
    if (
      commitEvent?.type !== "batch_committed"
      || commitEvent.batchId !== commitment.batchId
      || commitEvent.commitmentDigestSha256
        !== commitment.commitmentDigestSha256
      || logEntries[0]?.entry.occurredAt !== commitment.createdAt
    ) {
      addIssue(
        errors,
        "LOG_STATE_INVALID",
        "first log event must commit the exact batch",
        "$.logEntries[0]",
      );
    }
    commitment.roster.forEach((slot) => {
      const ticket = ticketByAssignment.get(slot.assignmentId);
      const ticketEntry = logEntries[1 + slot.allocationIndex];
      const ticketEvent = ticketEntry?.entry.event;
      if (
        !ticket
        || ticketEvent?.type !== "ticket_issued"
        || ticketEvent.batchId !== commitment.batchId
        || ticketEvent.allocationIndex !== slot.allocationIndex
        || ticketEvent.assignmentId !== slot.assignmentId
        || ticketEvent.ticketDigestSha256
          !== ticket.ticket.ticketDigestSha256
        || ticketEntry.entry.occurredAt !== ticket.ticket.issuedAt
      ) {
        addIssue(
          errors,
          "LOG_TICKET_INVALID",
          "ticket_issued event is missing, reordered, or mismatched",
          `$.logEntries[${1 + slot.allocationIndex}]`,
        );
      }
      const responseEntry =
        logEntries[1 + commitment.roster.length + slot.allocationIndex];
      const responseEvent = responseEntry?.entry.event;
      const pair = reviewByAssignment.get(slot.assignmentId);
      if (
        !pair
        || responseEvent?.type !== "response_accepted"
        || responseEvent.batchId !== commitment.batchId
        || responseEvent.allocationIndex !== slot.allocationIndex
        || responseEvent.assignmentId !== slot.assignmentId
        || responseEvent.responseDigestSha256
          !== pair.response.response.responseDigestSha256
        || Date.parse(responseEntry.entry.occurredAt)
          < Date.parse(pair.response.response.reviewedAt)
      ) {
        addIssue(
          errors,
          "LOG_RESPONSE_INVALID",
          "response_accepted event is missing, reordered, or mismatched",
          `$.logEntries[${
            1 + commitment.roster.length + slot.allocationIndex
          }]`,
        );
      }
    });
    const closeIndex = commitment.roster.length * 2 + 1;
    const revealIndex = closeIndex + 1;
    const closeEntry = logEntries[closeIndex];
    const closeEvent = closeEntry?.entry.event;
    if (
      closeEvent?.type !== "batch_closed"
      || closeEvent.batchId !== commitment.batchId
      || closeEvent.responseSetDigestSha256
        !== reveal.responseSetDigestSha256
      || closeEvent.reviewBundleDigestSha256
        !== evidence.reviewBundleDigestSha256
      || reveal.closedLogEntryDigestSha256
        !== closeEntry?.entry.entryDigestSha256
      || Date.parse(closeEntry?.entry.occurredAt || "")
        > Date.parse(commitment.closesAt)
    ) {
      addIssue(
        errors,
        "LOG_CLOSE_INVALID",
        "batch_closed event does not freeze exact responses and bundle",
        `$.logEntries[${closeIndex}]`,
      );
    }
    const revealEntry = logEntries[revealIndex];
    const revealEvent = revealEntry?.entry.event;
    if (
      revealEvent?.type !== "batch_revealed"
      || revealEvent.batchId !== commitment.batchId
      || revealEvent.revealDigestSha256 !== reveal.revealDigestSha256
      || revealEntry?.entry.occurredAt !== reveal.revealedAt
      || (
        closeEntry
        && Date.parse(reveal.revealedAt)
          < Date.parse(closeEntry.entry.occurredAt)
      )
    ) {
      addIssue(
        errors,
        "LOG_REVEAL_INVALID",
        "reveal must be the final event after close",
        `$.logEntries[${revealIndex}]`,
      );
    }
    const actualHead =
      logEntries.at(-1)?.entry.entryDigestSha256;
    if (
      !actualHead
      || evidence.finalLogHeadDigestSha256 !== actualHead
      || options.expectedLogHeadDigest !== actualHead
    ) {
      addIssue(
        errors,
        "LOG_HEAD_MISMATCH",
        "log is truncated or does not match expected out-of-band head",
        "$.finalLogHeadDigestSha256",
      );
    }
    if (
      !safeSha256(options.expectedLogHeadDigest)
      || Date.parse(evidence.recordedAt) < Date.parse(reveal.revealedAt)
    ) {
      addIssue(
        errors,
        "EVIDENCE_FINALIZATION_INVALID",
        "expected log head or evidence recordedAt is invalid",
        "$",
      );
    }

    const valid = errors.length === 0
      && bundleValidation.valid
      && measuredBundleDigest !== undefined
      && allocations.length === commitment.roster.length;
    return {
      valid,
      errors,
      measuredDigest: evidence.evidenceDigestSha256,
      ...(valid
        ? {
          metadata: {
            campaignId: commitment.campaignId,
            batchId: commitment.batchId,
            runId: commitment.runId,
            caseId: commitment.caseId,
            planId: commitment.planId,
            trustStoreDigest: commitment.trustStoreDigest,
            reviewBundleDigestSha256: measuredBundleDigest,
            finalLogHeadDigestSha256: actualHead!,
            reviewCount: commitment.roster.length,
            assignmentIds: commitment.roster.map(
              (slot) => slot.assignmentId,
            ),
            sessionNonces: allocations.map(
              (allocation) => allocation.sessionNonce,
            ),
            assignmentDigests,
            responseDigests,
            cellCounts: measuredCellCounts,
          },
        }
        : {}),
    };
  } catch (error) {
    addIssue(
      errors,
      "VALIDATION_EXCEPTION",
      error instanceof Error ? error.message : String(error),
      "$",
    );
    return { valid: false, errors };
  }
}
