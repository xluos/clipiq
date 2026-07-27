import {
  KeyObject,
  createHash,
  createPrivateKey,
  createPublicKey,
  sign as cryptoSign,
  verify as cryptoVerify,
} from "node:crypto";

export const HUMAN_REVIEW_ASSIGNMENT_SCHEMA =
  "clipiq.human-review-assignment/v1" as const;
export const HUMAN_REVIEW_RESPONSE_SCHEMA =
  "clipiq.human-review-response/v1" as const;
export const HUMAN_REVIEW_SIGNATURE_ALGORITHM = "ed25519" as const;

const ASSIGNMENT_DIGEST_DOMAIN = "clipiq/human-review/assignment/v1";
const ASSIGNMENT_SIGNATURE_DOMAIN =
  "clipiq/human-review/assignment-signature/v1";
const RESPONSE_DIGEST_DOMAIN = "clipiq/human-review/response/v1";
const RESPONSE_SIGNATURE_DOMAIN =
  "clipiq/human-review/response-signature/v1";
const PRESENTATION_LABEL_MAPPING_DOMAIN =
  "clipiq/human-review/presentation-label-mapping/v1";
const PRESENTATION_ORDER_DOMAIN =
  "clipiq/human-review/presentation-order/v1";
const ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:@/-]{0,255}$/;
const NONCE_PATTERN = /^[A-Za-z0-9_-]{16,128}$/;
const SHA256_PATTERN = /^[a-f0-9]{64}$/;
const DETACHED_SIGNATURE_DOMAIN_PATTERN =
  /^clipiq\/human-review\/[a-z0-9][a-z0-9/-]*\/v[1-9][0-9]*$/;

export type HumanReviewLabel = "A" | "B";
export type HumanReviewVariant = "candidate" | "baseline";
export type HumanReviewVote = HumanReviewLabel | "tie" | "neither";
export type HumanReviewResolvedVote =
  | HumanReviewVariant
  | "tie"
  | "neither";
export type HumanReviewSignerRole = "reviewer" | "trusted_coordinator";
export type HumanReviewPresentation = {
  labelMapping: {
    A: HumanReviewVariant;
    B: HumanReviewVariant;
  };
  presentedOrder: [HumanReviewLabel, HumanReviewLabel];
};

export type HumanReviewMediaBinding = {
  sourceRunId: string;
  sourcePlanId: string;
  sha256: string;
  bytes: number;
  ffprobeDocumentDigest: string;
  renderConfigurationSha256: string;
  renderReceiptDigest: string;
  renderTrustStoreDigest: string;
};

/**
 * Coordinator-sealed protocol payload. Because it contains labelMapping and
 * variant-tagged media identities, it must never be sent directly to the
 * reviewer; only a redacted reviewer-facing projection may leave the
 * coordinator boundary.
 */
export type HumanReviewAssignmentPayload = {
  schemaVersion: typeof HUMAN_REVIEW_ASSIGNMENT_SCHEMA;
  assignmentId: string;
  sessionNonce: string;
  runId: string;
  caseId: string;
  planId: string;
  reviewerId: string;
  media: {
    candidate: HumanReviewMediaBinding;
    baseline: HumanReviewMediaBinding;
  };
  labelMapping: {
    A: HumanReviewVariant;
    B: HumanReviewVariant;
  };
  presentedOrder: [HumanReviewLabel, HumanReviewLabel];
  createdAt: string;
  expiresAt: string;
};

export type HumanReviewAssignment = HumanReviewAssignmentPayload & {
  assignmentDigestSha256: string;
};

export type HumanReviewRatings = {
  structure: number;
  pacing: number;
  authenticity: number;
  broll: number;
  sound: number;
};

export type HumanReviewLabelRatings = {
  A: HumanReviewRatings;
  B: HumanReviewRatings;
};

export type HumanReviewResponsePayload = {
  schemaVersion: typeof HUMAN_REVIEW_RESPONSE_SCHEMA;
  assignmentId: string;
  assignmentDigestSha256: string;
  reviewerId: string;
  vote: HumanReviewVote;
  ratings: HumanReviewLabelRatings;
  reviewedAt: string;
};

export type HumanReviewResponse = HumanReviewResponsePayload & {
  responseDigestSha256: string;
};

export type HumanReviewSignature<
  Role extends HumanReviewSignerRole = HumanReviewSignerRole,
> = {
  algorithm: typeof HUMAN_REVIEW_SIGNATURE_ALGORITHM;
  keyId: string;
  signerRole: Role;
  valueBase64: string;
};

export type SignedHumanReviewAssignment = {
  /**
   * Coordinator-sealed artifact. It contains the secret label mapping and
   * MUST NOT be exposed directly to a reviewer. A reviewer-facing projection
   * must omit media roles and every field that reveals that mapping.
   */
  assignment: HumanReviewAssignment;
  signature: HumanReviewSignature<"trusted_coordinator">;
};

export type SignedHumanReviewResponse = {
  response: HumanReviewResponse;
  signature: HumanReviewSignature;
};

export type HumanReviewPrivateKey = KeyObject | string | Buffer;
export type HumanReviewPublicKey = KeyObject | string | Buffer;

/**
 * Trust roots are supplied separately from review artifacts. In particular,
 * neither a signed assignment nor a signed response may select its own key.
 */
export type TrustedHumanReviewKey =
  | {
    keyId: string;
    role: "trusted_coordinator";
    publicKey: HumanReviewPublicKey;
  }
  | {
    keyId: string;
    role: "reviewer";
    reviewerId: string;
    publicKey: HumanReviewPublicKey;
  };

export type HumanReviewValidation<T> =
  | { valid: true; value: T; errors: [] }
  | { valid: false; errors: string[] };

export type HumanReviewAssignmentVerification = {
  valid: boolean;
  errors: string[];
  assignmentId?: string;
  assignmentDigestSha256?: string;
  reviewerId?: string;
  signerKeyId?: string;
  expiresAt?: string;
  candidateMedia?: HumanReviewMediaBinding;
  baselineMedia?: HumanReviewMediaBinding;
};

export type HumanReviewResponseVerification =
  HumanReviewAssignmentVerification & {
    responseDigestSha256?: string;
    responseSignerKeyId?: string;
    responseSignerRole?: HumanReviewSignerRole;
    vote?: HumanReviewVote;
    ratings?: HumanReviewLabelRatings;
    resolvedVote?: HumanReviewResolvedVote;
    ratingsByVariant?: {
      candidate: HumanReviewRatings;
      baseline: HumanReviewRatings;
    };
  };

export type HumanReviewDetachedSignatureVerification = {
  valid: boolean;
  errors: string[];
  signerKeyId?: string;
  signerRole?: HumanReviewSignerRole;
};

type PlainRecord = Record<string, unknown>;

type ParsedTrustedHumanReviewKey = {
  keyId: string;
  role: HumanReviewSignerRole;
  reviewerId?: string;
  publicKey: KeyObject;
  publicKeyFingerprintSha256: string;
};

function invalidFromException(error: unknown): { valid: false; errors: string[] } {
  return {
    valid: false,
    errors: [
      `validation failed safely: ${
        error instanceof Error ? error.message : String(error)
      }`,
    ],
  };
}

function isPlainRecord(value: unknown): value is PlainRecord {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return false;
  }
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function canonicalValue(
  value: unknown,
  seen: Set<object>,
  location: string,
): unknown {
  if (
    value === null
    || typeof value === "string"
    || typeof value === "boolean"
  ) {
    return value;
  }
  if (typeof value === "number") {
    if (!Number.isFinite(value)) {
      throw new Error(`${location} contains a non-finite number.`);
    }
    return Object.is(value, -0) ? 0 : value;
  }
  if (Array.isArray(value)) {
    if (seen.has(value)) {
      throw new Error(`${location} contains a circular reference.`);
    }
    seen.add(value);
    try {
      const result: unknown[] = [];
      for (let index = 0; index < value.length; index += 1) {
        if (!Object.prototype.hasOwnProperty.call(value, index)) {
          throw new Error(`${location}[${index}] is a sparse array hole.`);
        }
        result.push(canonicalValue(value[index], seen, `${location}[${index}]`));
      }
      return result;
    } finally {
      seen.delete(value);
    }
  }
  if (!isPlainRecord(value)) {
    throw new Error(`${location} contains a non-JSON value.`);
  }
  if (seen.has(value)) {
    throw new Error(`${location} contains a circular reference.`);
  }
  seen.add(value);
  try {
    const result: PlainRecord = {};
    for (const key of Object.keys(value).sort()) {
      const item = value[key];
      if (item === undefined) {
        throw new Error(`${location}.${key} cannot be undefined.`);
      }
      result[key] = canonicalValue(item, seen, `${location}.${key}`);
    }
    return result;
  } finally {
    seen.delete(value);
  }
}

export function canonicalHumanReviewJson(value: unknown): string {
  return JSON.stringify(canonicalValue(value, new Set(), "humanReview"));
}

function domainDigest(domain: string, value: unknown): string {
  return createHash("sha256")
    .update(`${domain}\n`, "utf8")
    .update(canonicalHumanReviewJson(value), "utf8")
    .digest("hex");
}

export function digestHumanReviewAssignment(
  payload: HumanReviewAssignmentPayload,
): string {
  return domainDigest(ASSIGNMENT_DIGEST_DOMAIN, {
    schemaVersion: payload.schemaVersion,
    assignmentId: payload.assignmentId,
    sessionNonce: payload.sessionNonce,
    runId: payload.runId,
    caseId: payload.caseId,
    planId: payload.planId,
    reviewerId: payload.reviewerId,
    media: payload.media,
    labelMapping: payload.labelMapping,
    presentedOrder: payload.presentedOrder,
    createdAt: payload.createdAt,
    expiresAt: payload.expiresAt,
  });
}

export function digestHumanReviewResponse(
  payload: HumanReviewResponsePayload,
): string {
  return domainDigest(RESPONSE_DIGEST_DOMAIN, {
    schemaVersion: payload.schemaVersion,
    assignmentId: payload.assignmentId,
    assignmentDigestSha256: payload.assignmentDigestSha256,
    reviewerId: payload.reviewerId,
    vote: payload.vote,
    ratings: payload.ratings,
    reviewedAt: payload.reviewedAt,
  });
}

function assignmentSignatureMessage(
  assignmentDigestSha256: string,
  keyId: string,
): Buffer {
  return Buffer.from(
    `${ASSIGNMENT_SIGNATURE_DOMAIN}\n${
      canonicalHumanReviewJson({
        algorithm: HUMAN_REVIEW_SIGNATURE_ALGORITHM,
        assignmentDigestSha256,
        keyId,
        signerRole: "trusted_coordinator",
      })
    }`,
    "utf8",
  );
}

function responseSignatureMessage(
  responseDigestSha256: string,
  keyId: string,
  signerRole: HumanReviewSignerRole,
): Buffer {
  return Buffer.from(
    `${RESPONSE_SIGNATURE_DOMAIN}\n${
      canonicalHumanReviewJson({
        algorithm: HUMAN_REVIEW_SIGNATURE_ALGORITHM,
        keyId,
        responseDigestSha256,
        signerRole,
      })
    }`,
    "utf8",
  );
}

function addUnknownKeyErrors(
  record: PlainRecord,
  knownKeys: readonly string[],
  label: string,
  errors: string[],
): void {
  for (const key of Object.keys(record)) {
    if (!knownKeys.includes(key)) {
      errors.push(`${label} contains unknown field ${key}.`);
    }
  }
}

function parseRecord(
  value: unknown,
  label: string,
  errors: string[],
): PlainRecord | undefined {
  if (!isPlainRecord(value)) {
    errors.push(`${label} must be a plain JSON object.`);
    return undefined;
  }
  return value;
}

function parseIdentifier(
  value: unknown,
  label: string,
  errors: string[],
): string | undefined {
  if (typeof value !== "string" || !ID_PATTERN.test(value)) {
    errors.push(`${label} must be a safe stable identifier.`);
    return undefined;
  }
  return value;
}

function parseSessionNonce(
  value: unknown,
  label: string,
  errors: string[],
): string | undefined {
  if (typeof value !== "string" || !NONCE_PATTERN.test(value)) {
    errors.push(
      `${label} must be 16-128 base64url-compatible characters.`,
    );
    return undefined;
  }
  return value;
}

function parseSha256(
  value: unknown,
  label: string,
  errors: string[],
): string | undefined {
  if (typeof value !== "string" || !SHA256_PATTERN.test(value)) {
    errors.push(`${label} must be a lowercase SHA-256 digest.`);
    return undefined;
  }
  return value;
}

function parsePositiveSafeInteger(
  value: unknown,
  label: string,
  errors: string[],
): number | undefined {
  if (!Number.isSafeInteger(value) || Number(value) <= 0) {
    errors.push(`${label} must be a positive safe integer.`);
    return undefined;
  }
  return Number(value);
}

function parseRating(
  value: unknown,
  label: string,
  errors: string[],
): number | undefined {
  if (
    !Number.isSafeInteger(value)
    || Number(value) < 1
    || Number(value) > 5
  ) {
    errors.push(`${label} must be an integer from 1 through 5.`);
    return undefined;
  }
  return Number(value);
}

function parseIsoTimestamp(
  value: unknown,
  label: string,
  errors: string[],
): string | undefined {
  if (typeof value !== "string") {
    errors.push(`${label} must be a canonical ISO timestamp.`);
    return undefined;
  }
  const milliseconds = Date.parse(value);
  if (
    !Number.isFinite(milliseconds)
    || new Date(milliseconds).toISOString() !== value
  ) {
    errors.push(`${label} must be a canonical ISO timestamp.`);
    return undefined;
  }
  return value;
}

function parseLabel(
  value: unknown,
  label: string,
  errors: string[],
): HumanReviewLabel | undefined {
  if (value !== "A" && value !== "B") {
    errors.push(`${label} must be A or B.`);
    return undefined;
  }
  return value;
}

function parseVote(
  value: unknown,
  label: string,
  errors: string[],
): HumanReviewVote | undefined {
  if (
    value !== "A"
    && value !== "B"
    && value !== "tie"
    && value !== "neither"
  ) {
    errors.push(`${label} must be A, B, tie, or neither.`);
    return undefined;
  }
  return value;
}

function parseVariant(
  value: unknown,
  label: string,
  errors: string[],
): HumanReviewVariant | undefined {
  if (value !== "candidate" && value !== "baseline") {
    errors.push(`${label} must be candidate or baseline.`);
    return undefined;
  }
  return value;
}

function parseSignerRole(
  value: unknown,
  label: string,
  errors: string[],
): HumanReviewSignerRole | undefined {
  if (value !== "reviewer" && value !== "trusted_coordinator") {
    errors.push(`${label} must be reviewer or trusted_coordinator.`);
    return undefined;
  }
  return value;
}

function parseAllowedResponseSignerRoles(
  value: unknown,
  errors: string[],
): HumanReviewSignerRole[] | undefined {
  if (value === undefined) return ["reviewer"];
  if (!Array.isArray(value) || value.length === 0) {
    errors.push(
      "allowedResponseSignerRoles must be a non-empty role array.",
    );
    return undefined;
  }
  const roles = value.map((item, index) =>
    parseSignerRole(
      item,
      `allowedResponseSignerRoles[${index}]`,
      errors,
    )
  );
  const parsed = roles.filter(
    (role): role is HumanReviewSignerRole => role !== undefined,
  );
  if (new Set(parsed).size !== parsed.length) {
    errors.push("allowedResponseSignerRoles contains duplicate roles.");
  }
  return parsed.length === value.length ? parsed : undefined;
}

function presentationBit(
  domain: string,
  identity: {
    sessionNonce: string;
    assignmentId: string;
    reviewerId: string;
  },
): 0 | 1 {
  const digest = createHash("sha256")
    .update(`${domain}\n`, "utf8")
    .update(canonicalHumanReviewJson(identity), "utf8")
    .digest();
  return (digest[0] & 1) as 0 | 1;
}

/**
 * Deterministically derives the blind label assignment and playback order.
 * The two decisions use independent digest domains so neither is copied from
 * caller-controlled presentation fields.
 */
export function deriveHumanReviewPresentation(input: {
  sessionNonce: string;
  assignmentId: string;
  reviewerId: string;
}): HumanReviewPresentation {
  const errors: string[] = [];
  const sessionNonce = parseSessionNonce(
    input.sessionNonce,
    "sessionNonce",
    errors,
  );
  const assignmentId = parseIdentifier(
    input.assignmentId,
    "assignmentId",
    errors,
  );
  const reviewerId = parseIdentifier(
    input.reviewerId,
    "reviewerId",
    errors,
  );
  if (!sessionNonce || !assignmentId || !reviewerId) {
    throw new Error(errors.join("; "));
  }
  const identity = { sessionNonce, assignmentId, reviewerId };
  const candidateUsesA = presentationBit(
    PRESENTATION_LABEL_MAPPING_DOMAIN,
    identity,
  ) === 0;
  const aPresentedFirst = presentationBit(
    PRESENTATION_ORDER_DOMAIN,
    identity,
  ) === 0;
  return {
    labelMapping: candidateUsesA
      ? { A: "candidate", B: "baseline" }
      : { A: "baseline", B: "candidate" },
    presentedOrder: aPresentedFirst ? ["A", "B"] : ["B", "A"],
  };
}

function parseMediaBinding(
  value: unknown,
  label: string,
  errors: string[],
): HumanReviewMediaBinding | undefined {
  const record = parseRecord(value, label, errors);
  if (!record) return undefined;
  addUnknownKeyErrors(
    record,
    [
      "sourceRunId",
      "sourcePlanId",
      "sha256",
      "bytes",
      "ffprobeDocumentDigest",
      "renderConfigurationSha256",
      "renderReceiptDigest",
      "renderTrustStoreDigest",
    ],
    label,
    errors,
  );
  const sourceRunId = parseIdentifier(
    record.sourceRunId,
    `${label}.sourceRunId`,
    errors,
  );
  const sourcePlanId = parseIdentifier(
    record.sourcePlanId,
    `${label}.sourcePlanId`,
    errors,
  );
  const sha256 = parseSha256(record.sha256, `${label}.sha256`, errors);
  const bytes = parsePositiveSafeInteger(
    record.bytes,
    `${label}.bytes`,
    errors,
  );
  const ffprobeDocumentDigest = parseSha256(
    record.ffprobeDocumentDigest,
    `${label}.ffprobeDocumentDigest`,
    errors,
  );
  const renderConfigurationSha256 = parseSha256(
    record.renderConfigurationSha256,
    `${label}.renderConfigurationSha256`,
    errors,
  );
  const renderReceiptDigest = parseSha256(
    record.renderReceiptDigest,
    `${label}.renderReceiptDigest`,
    errors,
  );
  const renderTrustStoreDigest = parseSha256(
    record.renderTrustStoreDigest,
    `${label}.renderTrustStoreDigest`,
    errors,
  );
  return sourceRunId
      && sourcePlanId
      && sha256
      && bytes
      && ffprobeDocumentDigest
      && renderConfigurationSha256
      && renderReceiptDigest
      && renderTrustStoreDigest
    ? {
      sourceRunId,
      sourcePlanId,
      sha256,
      bytes,
      ffprobeDocumentDigest,
      renderConfigurationSha256,
      renderReceiptDigest,
      renderTrustStoreDigest,
    }
    : undefined;
}

function parseMediaPair(
  value: unknown,
  label: string,
  errors: string[],
): HumanReviewAssignmentPayload["media"] | undefined {
  const record = parseRecord(value, label, errors);
  if (!record) return undefined;
  addUnknownKeyErrors(record, ["candidate", "baseline"], label, errors);
  const candidate = parseMediaBinding(
    record.candidate,
    `${label}.candidate`,
    errors,
  );
  const baseline = parseMediaBinding(
    record.baseline,
    `${label}.baseline`,
    errors,
  );
  if (candidate && baseline && candidate.sha256 === baseline.sha256) {
    errors.push(`${label} candidate and baseline must be distinct media.`);
  }
  return candidate && baseline ? { candidate, baseline } : undefined;
}

function parseLabelMapping(
  value: unknown,
  label: string,
  errors: string[],
): HumanReviewAssignmentPayload["labelMapping"] | undefined {
  const record = parseRecord(value, label, errors);
  if (!record) return undefined;
  addUnknownKeyErrors(record, ["A", "B"], label, errors);
  const A = parseVariant(record.A, `${label}.A`, errors);
  const B = parseVariant(record.B, `${label}.B`, errors);
  if (A && B && A === B) {
    errors.push(`${label} must map A and B to distinct variants.`);
  }
  return A && B ? { A, B } : undefined;
}

function parsePresentedOrder(
  value: unknown,
  label: string,
  errors: string[],
): [HumanReviewLabel, HumanReviewLabel] | undefined {
  if (!Array.isArray(value) || value.length !== 2) {
    errors.push(`${label} must contain exactly two labels.`);
    return undefined;
  }
  const first = parseLabel(value[0], `${label}[0]`, errors);
  const second = parseLabel(value[1], `${label}[1]`, errors);
  if (first && second && first === second) {
    errors.push(`${label} must contain A and B exactly once.`);
  }
  return first && second ? [first, second] : undefined;
}

function parseRatings(
  value: unknown,
  label: string,
  errors: string[],
): HumanReviewRatings | undefined {
  const record = parseRecord(value, label, errors);
  if (!record) return undefined;
  addUnknownKeyErrors(
    record,
    ["structure", "pacing", "authenticity", "broll", "sound"],
    label,
    errors,
  );
  const structure = parseRating(
    record.structure,
    `${label}.structure`,
    errors,
  );
  const pacing = parseRating(record.pacing, `${label}.pacing`, errors);
  const authenticity = parseRating(
    record.authenticity,
    `${label}.authenticity`,
    errors,
  );
  const broll = parseRating(record.broll, `${label}.broll`, errors);
  const sound = parseRating(record.sound, `${label}.sound`, errors);
  return structure && pacing && authenticity && broll && sound
    ? { structure, pacing, authenticity, broll, sound }
    : undefined;
}

function parseLabelRatings(
  value: unknown,
  label: string,
  errors: string[],
): HumanReviewLabelRatings | undefined {
  const record = parseRecord(value, label, errors);
  if (!record) return undefined;
  addUnknownKeyErrors(record, ["A", "B"], label, errors);
  const A = parseRatings(record.A, `${label}.A`, errors);
  const B = parseRatings(record.B, `${label}.B`, errors);
  return A && B ? { A, B } : undefined;
}

function resolveHumanReviewVote(
  vote: HumanReviewVote,
  labelMapping: HumanReviewAssignmentPayload["labelMapping"],
): HumanReviewResolvedVote {
  return vote === "A" || vote === "B" ? labelMapping[vote] : vote;
}

function ratingsByVariant(
  ratings: HumanReviewLabelRatings,
  labelMapping: HumanReviewAssignmentPayload["labelMapping"],
): {
  candidate: HumanReviewRatings;
  baseline: HumanReviewRatings;
} {
  const candidateLabel = labelMapping.A === "candidate" ? "A" : "B";
  const baselineLabel = candidateLabel === "A" ? "B" : "A";
  return {
    candidate: ratings[candidateLabel],
    baseline: ratings[baselineLabel],
  };
}

function parseAssignmentPayload(
  value: unknown,
  errors: string[],
): HumanReviewAssignmentPayload | undefined {
  const record = parseRecord(value, "assignment", errors);
  if (!record) return undefined;
  addUnknownKeyErrors(
    record,
    [
      "schemaVersion",
      "assignmentId",
      "sessionNonce",
      "runId",
      "caseId",
      "planId",
      "reviewerId",
      "media",
      "labelMapping",
      "presentedOrder",
      "createdAt",
      "expiresAt",
    ],
    "assignment",
    errors,
  );
  if (record.schemaVersion !== HUMAN_REVIEW_ASSIGNMENT_SCHEMA) {
    errors.push(
      `assignment.schemaVersion must be ${HUMAN_REVIEW_ASSIGNMENT_SCHEMA}.`,
    );
  }
  const assignmentId = parseIdentifier(
    record.assignmentId,
    "assignment.assignmentId",
    errors,
  );
  const sessionNonce = parseSessionNonce(
    record.sessionNonce,
    "assignment.sessionNonce",
    errors,
  );
  const runId = parseIdentifier(record.runId, "assignment.runId", errors);
  const caseId = parseIdentifier(record.caseId, "assignment.caseId", errors);
  const planId = parseIdentifier(record.planId, "assignment.planId", errors);
  const reviewerId = parseIdentifier(
    record.reviewerId,
    "assignment.reviewerId",
    errors,
  );
  const media = parseMediaPair(record.media, "assignment.media", errors);
  const labelMapping = parseLabelMapping(
    record.labelMapping,
    "assignment.labelMapping",
    errors,
  );
  const presentedOrder = parsePresentedOrder(
    record.presentedOrder,
    "assignment.presentedOrder",
    errors,
  );
  const createdAt = parseIsoTimestamp(
    record.createdAt,
    "assignment.createdAt",
    errors,
  );
  const expiresAt = parseIsoTimestamp(
    record.expiresAt,
    "assignment.expiresAt",
    errors,
  );
  if (
    createdAt
    && expiresAt
    && Date.parse(expiresAt) <= Date.parse(createdAt)
  ) {
    errors.push("assignment.expiresAt must be later than createdAt.");
  }
  if (
    runId
    && planId
    && media
    && (
      media.candidate.sourceRunId !== runId
      || media.candidate.sourcePlanId !== planId
    )
  ) {
    errors.push(
      "assignment.media.candidate sourceRunId/sourcePlanId must match assignment runId/planId.",
    );
  }
  if (
    assignmentId
    && sessionNonce
    && reviewerId
    && labelMapping
    && presentedOrder
  ) {
    const derivedPresentation = deriveHumanReviewPresentation({
      assignmentId,
      sessionNonce,
      reviewerId,
    });
    if (
      labelMapping.A !== derivedPresentation.labelMapping.A
      || labelMapping.B !== derivedPresentation.labelMapping.B
    ) {
      errors.push(
        "assignment.labelMapping does not match deterministic presentation derivation.",
      );
    }
    if (
      presentedOrder[0] !== derivedPresentation.presentedOrder[0]
      || presentedOrder[1] !== derivedPresentation.presentedOrder[1]
    ) {
      errors.push(
        "assignment.presentedOrder does not match deterministic presentation derivation.",
      );
    }
  }
  return record.schemaVersion === HUMAN_REVIEW_ASSIGNMENT_SCHEMA
      && assignmentId
      && sessionNonce
      && runId
      && caseId
      && planId
      && reviewerId
      && media
      && labelMapping
      && presentedOrder
      && createdAt
      && expiresAt
    ? {
      schemaVersion: HUMAN_REVIEW_ASSIGNMENT_SCHEMA,
      assignmentId,
      sessionNonce,
      runId,
      caseId,
      planId,
      reviewerId,
      media,
      labelMapping,
      presentedOrder,
      createdAt,
      expiresAt,
    }
    : undefined;
}

function inspectHumanReviewAssignmentInternal(
  value: unknown,
): HumanReviewValidation<HumanReviewAssignment> {
  const errors: string[] = [];
  const record = parseRecord(value, "assignment envelope", errors);
  if (!record) return { valid: false, errors };
  addUnknownKeyErrors(
    record,
    [
      "schemaVersion",
      "assignmentId",
      "sessionNonce",
      "runId",
      "caseId",
      "planId",
      "reviewerId",
      "media",
      "labelMapping",
      "presentedOrder",
      "createdAt",
      "expiresAt",
      "assignmentDigestSha256",
    ],
    "assignment envelope",
    errors,
  );
  const payload = parseAssignmentPayload({
    schemaVersion: record.schemaVersion,
    assignmentId: record.assignmentId,
    sessionNonce: record.sessionNonce,
    runId: record.runId,
    caseId: record.caseId,
    planId: record.planId,
    reviewerId: record.reviewerId,
    media: record.media,
    labelMapping: record.labelMapping,
    presentedOrder: record.presentedOrder,
    createdAt: record.createdAt,
    expiresAt: record.expiresAt,
  }, errors);
  const assignmentDigestSha256 = parseSha256(
    record.assignmentDigestSha256,
    "assignment.assignmentDigestSha256",
    errors,
  );
  if (
    payload
    && assignmentDigestSha256
    && digestHumanReviewAssignment(payload) !== assignmentDigestSha256
  ) {
    errors.push(
      "assignmentDigestSha256 does not match the canonical assignment.",
    );
  }
  return errors.length === 0 && payload && assignmentDigestSha256
    ? {
      valid: true,
      value: { ...payload, assignmentDigestSha256 },
      errors: [],
    }
    : { valid: false, errors };
}

export function inspectHumanReviewAssignment(
  value: unknown,
): HumanReviewValidation<HumanReviewAssignment> {
  try {
    return inspectHumanReviewAssignmentInternal(value);
  } catch (error) {
    return invalidFromException(error);
  }
}

export function buildHumanReviewAssignment(
  input: Omit<HumanReviewAssignmentPayload, "schemaVersion">,
): HumanReviewAssignment {
  const payload: HumanReviewAssignmentPayload = {
    schemaVersion: HUMAN_REVIEW_ASSIGNMENT_SCHEMA,
    assignmentId: input.assignmentId,
    sessionNonce: input.sessionNonce,
    runId: input.runId,
    caseId: input.caseId,
    planId: input.planId,
    reviewerId: input.reviewerId,
    media: {
      candidate: { ...input.media.candidate },
      baseline: { ...input.media.baseline },
    },
    labelMapping: { ...input.labelMapping },
    presentedOrder: [...input.presentedOrder],
    createdAt: input.createdAt,
    expiresAt: input.expiresAt,
  };
  const assignment: HumanReviewAssignment = {
    ...payload,
    assignmentDigestSha256: digestHumanReviewAssignment(payload),
  };
  const inspection = inspectHumanReviewAssignment(assignment);
  if (!inspection.valid) {
    throw new Error(inspection.errors.join("; "));
  }
  return inspection.value;
}

function parseResponsePayload(
  value: unknown,
  errors: string[],
): HumanReviewResponsePayload | undefined {
  const record = parseRecord(value, "response", errors);
  if (!record) return undefined;
  addUnknownKeyErrors(
    record,
    [
      "schemaVersion",
      "assignmentId",
      "assignmentDigestSha256",
      "reviewerId",
      "vote",
      "ratings",
      "reviewedAt",
    ],
    "response",
    errors,
  );
  if (record.schemaVersion !== HUMAN_REVIEW_RESPONSE_SCHEMA) {
    errors.push(
      `response.schemaVersion must be ${HUMAN_REVIEW_RESPONSE_SCHEMA}.`,
    );
  }
  const assignmentId = parseIdentifier(
    record.assignmentId,
    "response.assignmentId",
    errors,
  );
  const assignmentDigestSha256 = parseSha256(
    record.assignmentDigestSha256,
    "response.assignmentDigestSha256",
    errors,
  );
  const reviewerId = parseIdentifier(
    record.reviewerId,
    "response.reviewerId",
    errors,
  );
  const vote = parseVote(record.vote, "response.vote", errors);
  const ratings = parseLabelRatings(
    record.ratings,
    "response.ratings",
    errors,
  );
  const reviewedAt = parseIsoTimestamp(
    record.reviewedAt,
    "response.reviewedAt",
    errors,
  );
  return record.schemaVersion === HUMAN_REVIEW_RESPONSE_SCHEMA
      && assignmentId
      && assignmentDigestSha256
      && reviewerId
      && vote
      && ratings
      && reviewedAt
    ? {
      schemaVersion: HUMAN_REVIEW_RESPONSE_SCHEMA,
      assignmentId,
      assignmentDigestSha256,
      reviewerId,
      vote,
      ratings,
      reviewedAt,
    }
    : undefined;
}

function inspectHumanReviewResponseInternal(
  value: unknown,
): HumanReviewValidation<HumanReviewResponse> {
  const errors: string[] = [];
  const record = parseRecord(value, "response envelope", errors);
  if (!record) return { valid: false, errors };
  addUnknownKeyErrors(
    record,
    [
      "schemaVersion",
      "assignmentId",
      "assignmentDigestSha256",
      "reviewerId",
      "vote",
      "ratings",
      "reviewedAt",
      "responseDigestSha256",
    ],
    "response envelope",
    errors,
  );
  const payload = parseResponsePayload({
    schemaVersion: record.schemaVersion,
    assignmentId: record.assignmentId,
    assignmentDigestSha256: record.assignmentDigestSha256,
    reviewerId: record.reviewerId,
    vote: record.vote,
    ratings: record.ratings,
    reviewedAt: record.reviewedAt,
  }, errors);
  const responseDigestSha256 = parseSha256(
    record.responseDigestSha256,
    "response.responseDigestSha256",
    errors,
  );
  if (
    payload
    && responseDigestSha256
    && digestHumanReviewResponse(payload) !== responseDigestSha256
  ) {
    errors.push("responseDigestSha256 does not match the canonical response.");
  }
  return errors.length === 0 && payload && responseDigestSha256
    ? {
      valid: true,
      value: { ...payload, responseDigestSha256 },
      errors: [],
    }
    : { valid: false, errors };
}

export function inspectHumanReviewResponse(
  value: unknown,
): HumanReviewValidation<HumanReviewResponse> {
  try {
    return inspectHumanReviewResponseInternal(value);
  } catch (error) {
    return invalidFromException(error);
  }
}

export function buildHumanReviewResponse(input: {
  assignment: unknown;
  reviewerId: string;
  vote: HumanReviewVote;
  ratings: HumanReviewLabelRatings;
  reviewedAt: string;
}): HumanReviewResponse {
  const assignmentInspection = inspectHumanReviewAssignment(input.assignment);
  if (!assignmentInspection.valid) {
    throw new Error(assignmentInspection.errors.join("; "));
  }
  const assignment = assignmentInspection.value;
  if (input.reviewerId !== assignment.reviewerId) {
    throw new Error("response reviewerId does not match assignment reviewerId.");
  }
  if (
    Date.parse(input.reviewedAt) < Date.parse(assignment.createdAt)
  ) {
    throw new Error("response reviewedAt is earlier than assignment createdAt.");
  }
  if (
    Date.parse(input.reviewedAt) > Date.parse(assignment.expiresAt)
  ) {
    throw new Error("response reviewedAt is later than assignment expiresAt.");
  }
  const payload: HumanReviewResponsePayload = {
    schemaVersion: HUMAN_REVIEW_RESPONSE_SCHEMA,
    assignmentId: assignment.assignmentId,
    assignmentDigestSha256: assignment.assignmentDigestSha256,
    reviewerId: input.reviewerId,
    vote: input.vote,
    ratings: {
      A: { ...input.ratings.A },
      B: { ...input.ratings.B },
    },
    reviewedAt: input.reviewedAt,
  };
  const response: HumanReviewResponse = {
    ...payload,
    responseDigestSha256: digestHumanReviewResponse(payload),
  };
  const inspection = inspectHumanReviewResponse(response);
  if (!inspection.valid) {
    throw new Error(inspection.errors.join("; "));
  }
  return inspection.value;
}

function parseCanonicalBase64Signature(
  value: unknown,
  label: string,
  errors: string[],
): string | undefined {
  if (
    typeof value !== "string"
    || !/^[A-Za-z0-9+/]+={0,2}$/.test(value)
  ) {
    errors.push(`${label} must be canonical Base64.`);
    return undefined;
  }
  const bytes = Buffer.from(value, "base64");
  if (bytes.length !== 64 || bytes.toString("base64") !== value) {
    errors.push(`${label} must be a 64-byte Ed25519 signature.`);
    return undefined;
  }
  return value;
}

function parseSignature(
  value: unknown,
  label: string,
  errors: string[],
  allowedRoles: readonly HumanReviewSignerRole[],
): HumanReviewSignature | undefined {
  const record = parseRecord(value, label, errors);
  if (!record) return undefined;
  addUnknownKeyErrors(
    record,
    ["algorithm", "keyId", "signerRole", "valueBase64"],
    label,
    errors,
  );
  if (record.algorithm !== HUMAN_REVIEW_SIGNATURE_ALGORITHM) {
    errors.push(
      `${label}.algorithm must be ${HUMAN_REVIEW_SIGNATURE_ALGORITHM}.`,
    );
  }
  const keyId = parseIdentifier(record.keyId, `${label}.keyId`, errors);
  const signerRole = parseSignerRole(
    record.signerRole,
    `${label}.signerRole`,
    errors,
  );
  if (signerRole && !allowedRoles.includes(signerRole)) {
    errors.push(`${label}.signerRole is not permitted for this artifact.`);
  }
  const valueBase64 = parseCanonicalBase64Signature(
    record.valueBase64,
    `${label}.valueBase64`,
    errors,
  );
  return record.algorithm === HUMAN_REVIEW_SIGNATURE_ALGORITHM
      && keyId
      && signerRole
      && allowedRoles.includes(signerRole)
      && valueBase64
    ? {
      algorithm: HUMAN_REVIEW_SIGNATURE_ALGORITHM,
      keyId,
      signerRole,
      valueBase64,
    }
    : undefined;
}

function inspectSignedHumanReviewAssignmentInternal(
  value: unknown,
): HumanReviewValidation<SignedHumanReviewAssignment> {
  const errors: string[] = [];
  const record = parseRecord(value, "signed assignment", errors);
  if (!record) return { valid: false, errors };
  addUnknownKeyErrors(
    record,
    ["assignment", "signature"],
    "signed assignment",
    errors,
  );
  const assignmentInspection = inspectHumanReviewAssignmentInternal(
    record.assignment,
  );
  if (!assignmentInspection.valid) {
    errors.push(...assignmentInspection.errors);
  }
  const signature = parseSignature(
    record.signature,
    "assignment signature",
    errors,
    ["trusted_coordinator"],
  );
  return errors.length === 0
      && assignmentInspection.valid
      && signature?.signerRole === "trusted_coordinator"
    ? {
      valid: true,
      value: {
        assignment: assignmentInspection.value,
        signature: {
          ...signature,
          signerRole: "trusted_coordinator",
        },
      },
      errors: [],
    }
    : { valid: false, errors };
}

export function inspectSignedHumanReviewAssignment(
  value: unknown,
): HumanReviewValidation<SignedHumanReviewAssignment> {
  try {
    return inspectSignedHumanReviewAssignmentInternal(value);
  } catch (error) {
    return invalidFromException(error);
  }
}

function inspectSignedHumanReviewResponseInternal(
  value: unknown,
): HumanReviewValidation<SignedHumanReviewResponse> {
  const errors: string[] = [];
  const record = parseRecord(value, "signed response", errors);
  if (!record) return { valid: false, errors };
  addUnknownKeyErrors(
    record,
    ["response", "signature"],
    "signed response",
    errors,
  );
  const responseInspection = inspectHumanReviewResponseInternal(
    record.response,
  );
  if (!responseInspection.valid) {
    errors.push(...responseInspection.errors);
  }
  const signature = parseSignature(
    record.signature,
    "response signature",
    errors,
    ["reviewer", "trusted_coordinator"],
  );
  return errors.length === 0 && responseInspection.valid && signature
    ? {
      valid: true,
      value: {
        response: responseInspection.value,
        signature,
      },
      errors: [],
    }
    : { valid: false, errors };
}

export function inspectSignedHumanReviewResponse(
  value: unknown,
): HumanReviewValidation<SignedHumanReviewResponse> {
  try {
    return inspectSignedHumanReviewResponseInternal(value);
  } catch (error) {
    return invalidFromException(error);
  }
}

function privateEd25519Key(value: HumanReviewPrivateKey): KeyObject {
  const key = value instanceof KeyObject ? value : createPrivateKey(value);
  if (key.type !== "private" || key.asymmetricKeyType !== "ed25519") {
    throw new Error("signing key must be an Ed25519 private key.");
  }
  return key;
}

function publicEd25519Key(value: HumanReviewPublicKey): KeyObject {
  if (
    !(value instanceof KeyObject)
    && Buffer.from(value).toString("utf8").includes("PRIVATE KEY")
  ) {
    throw new Error("trusted key must be a public key, not a private key.");
  }
  const key = value instanceof KeyObject ? value : createPublicKey(value);
  if (key.type !== "public" || key.asymmetricKeyType !== "ed25519") {
    throw new Error("trusted key must be an Ed25519 public key.");
  }
  return key;
}

function publicKeyFingerprintSha256(publicKey: KeyObject): string {
  const canonicalSpki = publicKey.export({
    type: "spki",
    format: "der",
  });
  if (!Buffer.isBuffer(canonicalSpki)) {
    throw new Error("canonical SPKI export did not produce DER bytes.");
  }
  return createHash("sha256").update(canonicalSpki).digest("hex");
}

function snapshotTrustedKeyRecords(
  value: unknown,
  errors: string[],
): PlainRecord[] | undefined {
  if (!Array.isArray(value) || value.length === 0) {
    errors.push("trustedKeys must be a non-empty array.");
    return undefined;
  }
  if (
    Object.getPrototypeOf(value) !== Array.prototype
    || Object.getOwnPropertySymbols(value).length > 0
  ) {
    errors.push("trustedKeys must be a plain dense data array.");
    return undefined;
  }
  const arrayKeys = Object.getOwnPropertyNames(value);
  const expectedArrayKeys = new Set([
    "length",
    ...Array.from({ length: value.length }, (_item, index) => String(index)),
  ]);
  if (
    arrayKeys.some((key) => !expectedArrayKeys.has(key))
    || expectedArrayKeys.size !== arrayKeys.length
  ) {
    errors.push(
      "trustedKeys must not contain sparse entries or extra properties.",
    );
    return undefined;
  }
  const records: PlainRecord[] = [];
  for (let index = 0; index < value.length; index += 1) {
    const itemDescriptor = Object.getOwnPropertyDescriptor(
      value,
      String(index),
    );
    if (!itemDescriptor || !("value" in itemDescriptor)) {
      errors.push(`trustedKeys[${index}] must be a data property.`);
      continue;
    }
    const item = itemDescriptor.value;
    if (!isPlainRecord(item)) {
      errors.push(`trustedKeys[${index}] must be a plain JSON object.`);
      continue;
    }
    if (Object.getOwnPropertySymbols(item).length > 0) {
      errors.push(`trustedKeys[${index}] must not contain symbol properties.`);
      continue;
    }
    const snapshot: PlainRecord = {};
    let valid = true;
    for (const key of Object.getOwnPropertyNames(item)) {
      const descriptor = Object.getOwnPropertyDescriptor(item, key);
      if (
        !descriptor
        || !("value" in descriptor)
        || descriptor.enumerable !== true
      ) {
        errors.push(
          `trustedKeys[${index}].${key} must be an enumerable data property.`,
        );
        valid = false;
        continue;
      }
      snapshot[key] = descriptor.value;
    }
    if (valid) records.push(snapshot);
  }
  return records;
}

export function signHumanReviewAssignment(input: {
  assignment: unknown;
  keyId: string;
  privateKey: HumanReviewPrivateKey;
}): SignedHumanReviewAssignment {
  const inspection = inspectHumanReviewAssignment(input.assignment);
  if (!inspection.valid) {
    throw new Error(inspection.errors.join("; "));
  }
  const errors: string[] = [];
  const keyId = parseIdentifier(input.keyId, "keyId", errors);
  if (!keyId) {
    throw new Error(errors.join("; "));
  }
  const signature = cryptoSign(
    null,
    assignmentSignatureMessage(
      inspection.value.assignmentDigestSha256,
      keyId,
    ),
    privateEd25519Key(input.privateKey),
  );
  return {
    assignment: inspection.value,
    signature: {
      algorithm: HUMAN_REVIEW_SIGNATURE_ALGORITHM,
      keyId,
      signerRole: "trusted_coordinator",
      valueBase64: signature.toString("base64"),
    },
  };
}

export function signHumanReviewResponse(input: {
  response: unknown;
  keyId: string;
  signerRole: HumanReviewSignerRole;
  privateKey: HumanReviewPrivateKey;
}): SignedHumanReviewResponse {
  const inspection = inspectHumanReviewResponse(input.response);
  if (!inspection.valid) {
    throw new Error(inspection.errors.join("; "));
  }
  const errors: string[] = [];
  const keyId = parseIdentifier(input.keyId, "keyId", errors);
  const signerRole = parseSignerRole(
    input.signerRole,
    "signerRole",
    errors,
  );
  if (!keyId || !signerRole) {
    throw new Error(errors.join("; "));
  }
  const signature = cryptoSign(
    null,
    responseSignatureMessage(
      inspection.value.responseDigestSha256,
      keyId,
      signerRole,
    ),
    privateEd25519Key(input.privateKey),
  );
  return {
    response: inspection.value,
    signature: {
      algorithm: HUMAN_REVIEW_SIGNATURE_ALGORITHM,
      keyId,
      signerRole,
      valueBase64: signature.toString("base64"),
    },
  };
}

function detachedSignatureMessage(input: {
  domain: string;
  digestSha256: string;
  keyId: string;
  signerRole: HumanReviewSignerRole;
}): Buffer {
  return Buffer.from(
    `${input.domain}\n${
      canonicalHumanReviewJson({
        algorithm: HUMAN_REVIEW_SIGNATURE_ALGORITHM,
        digestSha256: input.digestSha256,
        keyId: input.keyId,
        signerRole: input.signerRole,
      })
    }`,
    "utf8",
  );
}

/**
 * Signs a domain-separated human-review protocol digest without allowing the
 * signed artifact to select a public key. Campaign manifests, redacted
 * reviewer tickets and close/reveal records use this helper; assignment and
 * response signatures retain their narrower schemas above.
 */
export function signHumanReviewDetachedDigest(input: {
  domain: string;
  digestSha256: string;
  keyId: string;
  signerRole: HumanReviewSignerRole;
  privateKey: HumanReviewPrivateKey;
}): HumanReviewSignature {
  const errors: string[] = [];
  if (
    typeof input.domain !== "string"
    || !DETACHED_SIGNATURE_DOMAIN_PATTERN.test(input.domain)
  ) {
    errors.push("domain must be a versioned clipiq/human-review domain.");
  }
  const digestSha256 = parseSha256(
    input.digestSha256,
    "digestSha256",
    errors,
  );
  const keyId = parseIdentifier(input.keyId, "keyId", errors);
  const signerRole = parseSignerRole(
    input.signerRole,
    "signerRole",
    errors,
  );
  if (!digestSha256 || !keyId || !signerRole || errors.length > 0) {
    throw new Error(errors.join("; "));
  }
  const signature = cryptoSign(
    null,
    detachedSignatureMessage({
      domain: input.domain,
      digestSha256,
      keyId,
      signerRole,
    }),
    privateEd25519Key(input.privateKey),
  );
  return {
    algorithm: HUMAN_REVIEW_SIGNATURE_ALGORITHM,
    keyId,
    signerRole,
    valueBase64: signature.toString("base64"),
  };
}

function parseTrustedKeys(
  value: unknown,
  errors: string[],
): ParsedTrustedHumanReviewKey[] | undefined {
  const records = snapshotTrustedKeyRecords(value, errors);
  if (!records) return undefined;
  const parsed: ParsedTrustedHumanReviewKey[] = [];
  const seenKeyIds = new Set<string>();
  const seenPublicKeyFingerprints = new Map<string, string>();
  records.forEach((item, index) => {
    const label = `trustedKeys[${index}]`;
    const record = parseRecord(item, label, errors);
    if (!record) return;
    const role = parseSignerRole(record.role, `${label}.role`, errors);
    addUnknownKeyErrors(
      record,
      role === "reviewer"
        ? ["keyId", "role", "reviewerId", "publicKey"]
        : ["keyId", "role", "publicKey"],
      label,
      errors,
    );
    const keyId = parseIdentifier(record.keyId, `${label}.keyId`, errors);
    let reviewerId: string | undefined;
    if (role === "reviewer") {
      reviewerId = parseIdentifier(
        record.reviewerId,
        `${label}.reviewerId`,
        errors,
      );
    }
    let publicKey: KeyObject | undefined;
    let publicKeyFingerprint: string | undefined;
    try {
      publicKey = publicEd25519Key(
        record.publicKey as HumanReviewPublicKey,
      );
      publicKeyFingerprint = publicKeyFingerprintSha256(publicKey);
    } catch (error) {
      errors.push(
        `${label}.publicKey is invalid: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
    if (keyId) {
      if (seenKeyIds.has(keyId)) {
        errors.push(`trustedKeys contains duplicate keyId ${keyId}.`);
      }
      seenKeyIds.add(keyId);
    }
    if (publicKeyFingerprint) {
      const firstAuthorization = seenPublicKeyFingerprints.get(
        publicKeyFingerprint,
      );
      if (firstAuthorization) {
        errors.push(
          `${label}.publicKey duplicates canonical SPKI fingerprint already authorized as ${firstAuthorization}; one public key cannot have multiple aliases or roles.`,
        );
      } else {
        seenPublicKeyFingerprints.set(
          publicKeyFingerprint,
          `${String(record.keyId)}/${String(record.role)}`,
        );
      }
    }
    if (
      keyId
      && role
      && publicKey
      && publicKeyFingerprint
      && (role === "trusted_coordinator" || reviewerId)
    ) {
      parsed.push({
        keyId,
        role,
        ...(reviewerId ? { reviewerId } : {}),
        publicKey,
        publicKeyFingerprintSha256: publicKeyFingerprint,
      });
    }
  });
  return parsed;
}

/**
 * Validates an independently supplied human-review trust store without
 * requiring or creating a signature. Signing workflows use this preflight so
 * malformed trust data never causes a private key to be touched.
 */
export function validateTrustedHumanReviewKeys(
  value: unknown,
): HumanReviewValidation<readonly TrustedHumanReviewKey[]> {
  const errors: string[] = [];
  try {
    const parsed = parseTrustedKeys(value, errors);
    if (!parsed || errors.length > 0) return { valid: false, errors };
    const normalized = parsed.map((item): TrustedHumanReviewKey =>
      Object.freeze(
        item.role === "reviewer"
          ? {
            keyId: item.keyId,
            role: "reviewer",
            reviewerId: item.reviewerId!,
            publicKey: item.publicKey,
          }
          : {
            keyId: item.keyId,
            role: "trusted_coordinator",
            publicKey: item.publicKey,
          },
      ));
    return {
      valid: true,
      value: Object.freeze(normalized),
      errors: [],
    };
  } catch (error) {
    return {
      valid: false,
      errors: [
        error instanceof Error
          ? error.message
          : "trusted human-review keys are invalid.",
      ],
    };
  }
}

function validateHumanReviewDetachedDigestSignatureInternal(input: {
  domain: unknown;
  digestSha256: unknown;
  signature: unknown;
  trustedKeys: unknown;
  requiredSignerRole?: unknown;
  expectedReviewerId?: unknown;
}): HumanReviewDetachedSignatureVerification {
  const errors: string[] = [];
  const domain = typeof input.domain === "string"
      && DETACHED_SIGNATURE_DOMAIN_PATTERN.test(input.domain)
    ? input.domain
    : undefined;
  if (!domain) {
    errors.push("domain must be a versioned clipiq/human-review domain.");
  }
  const digestSha256 = parseSha256(
    input.digestSha256,
    "digestSha256",
    errors,
  );
  const signature = parseSignature(
    input.signature,
    "detached signature",
    errors,
    ["reviewer", "trusted_coordinator"],
  );
  const trustedKeys = parseTrustedKeys(input.trustedKeys, errors);
  const requiredSignerRole = input.requiredSignerRole === undefined
    ? undefined
    : parseSignerRole(
      input.requiredSignerRole,
      "requiredSignerRole",
      errors,
    );
  const expectedReviewerId = input.expectedReviewerId === undefined
    ? undefined
    : parseIdentifier(
      input.expectedReviewerId,
      "expectedReviewerId",
      errors,
    );

  if (
    signature
    && requiredSignerRole
    && signature.signerRole !== requiredSignerRole
  ) {
    errors.push(
      `detached signature signer role must be ${requiredSignerRole}.`,
    );
  }

  if (
    domain
    && digestSha256
    && signature
    && trustedKeys
    && errors.length === 0
  ) {
    const matches = trustedKeys.filter(
      (trusted) => trusted.keyId === signature.keyId,
    );
    if (matches.length !== 1) {
      errors.push(
        `detached signature signer keyId ${signature.keyId} is not uniquely trusted.`,
      );
    } else {
      const trusted = matches[0];
      if (trusted.role !== signature.signerRole) {
        errors.push(
          "detached signature signer role is not authorized by the trust store.",
        );
      } else if (
        trusted.role === "reviewer"
        && expectedReviewerId
        && trusted.reviewerId !== expectedReviewerId
      ) {
        errors.push(
          "reviewer signing key is not authorized for expectedReviewerId.",
        );
      } else {
        try {
          const signatureBytes = Buffer.from(
            signature.valueBase64,
            "base64",
          );
          if (
            !cryptoVerify(
              null,
              detachedSignatureMessage({
                domain,
                digestSha256,
                keyId: signature.keyId,
                signerRole: signature.signerRole,
              }),
              trusted.publicKey,
              signatureBytes,
            )
          ) {
            errors.push(
              "detached Ed25519 signature verification failed.",
            );
          }
        } catch (error) {
          errors.push(
            `detached signature verification failed safely: ${
              error instanceof Error ? error.message : String(error)
            }`,
          );
        }
      }
    }
  }

  return errors.length === 0 && signature
    ? {
      valid: true,
      errors: [],
      signerKeyId: signature.keyId,
      signerRole: signature.signerRole,
    }
    : { valid: false, errors };
}

export function validateHumanReviewDetachedDigestSignature(input: {
  domain: string;
  digestSha256: string;
  signature: unknown;
  trustedKeys: readonly TrustedHumanReviewKey[];
  requiredSignerRole?: HumanReviewSignerRole;
  expectedReviewerId?: string;
}): HumanReviewDetachedSignatureVerification {
  try {
    return validateHumanReviewDetachedDigestSignatureInternal(input);
  } catch (error) {
    return {
      valid: false,
      errors: invalidFromException(error).errors,
    };
  }
}

function verifySignatureWithTrust(input: {
  artifact: "assignment" | "response";
  digestSha256: string;
  signature: HumanReviewSignature;
  reviewerId: string;
  trustedKeys: readonly ParsedTrustedHumanReviewKey[];
  errors: string[];
}): void {
  const matches = input.trustedKeys.filter(
    (trusted) => trusted.keyId === input.signature.keyId,
  );
  if (matches.length !== 1) {
    input.errors.push(
      `${input.artifact} signer keyId ${input.signature.keyId} is not uniquely trusted.`,
    );
    return;
  }
  const trusted = matches[0];
  if (trusted.role !== input.signature.signerRole) {
    input.errors.push(
      `${input.artifact} signer role is not authorized by the trust store.`,
    );
    return;
  }
  if (
    input.artifact === "assignment"
    && trusted.role !== "trusted_coordinator"
  ) {
    input.errors.push("assignment must be signed by a trusted coordinator.");
    return;
  }
  if (
    trusted.role === "reviewer"
    && trusted.reviewerId !== input.reviewerId
  ) {
    input.errors.push(
      "reviewer signing key is not authorized for the assigned reviewerId.",
    );
    return;
  }
  const message = input.artifact === "assignment"
    ? assignmentSignatureMessage(
      input.digestSha256,
      input.signature.keyId,
    )
    : responseSignatureMessage(
      input.digestSha256,
      input.signature.keyId,
      input.signature.signerRole,
    );
  try {
    const signature = Buffer.from(input.signature.valueBase64, "base64");
    if (!cryptoVerify(null, message, trusted.publicKey, signature)) {
      input.errors.push(`${input.artifact} Ed25519 signature verification failed.`);
    }
  } catch (error) {
    input.errors.push(
      `${input.artifact} signature verification failed safely: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
  }
}

function validateHumanReviewAssignmentInternal(input: {
  signedAssignment: unknown;
  trustedKeys: unknown;
}): HumanReviewAssignmentVerification {
  const errors: string[] = [];
  const inspection = inspectSignedHumanReviewAssignmentInternal(
    input.signedAssignment,
  );
  if (!inspection.valid) {
    errors.push(...inspection.errors);
  }
  const trustedKeys = parseTrustedKeys(input.trustedKeys, errors);
  if (inspection.valid && trustedKeys) {
    verifySignatureWithTrust({
      artifact: "assignment",
      digestSha256: inspection.value.assignment.assignmentDigestSha256,
      signature: inspection.value.signature,
      reviewerId: inspection.value.assignment.reviewerId,
      trustedKeys,
      errors,
    });
  }
  return {
    valid: errors.length === 0 && inspection.valid,
    errors,
    ...(inspection.valid
      ? {
        assignmentId: inspection.value.assignment.assignmentId,
        assignmentDigestSha256:
          inspection.value.assignment.assignmentDigestSha256,
        reviewerId: inspection.value.assignment.reviewerId,
        signerKeyId: inspection.value.signature.keyId,
        expiresAt: inspection.value.assignment.expiresAt,
        candidateMedia: inspection.value.assignment.media.candidate,
        baselineMedia: inspection.value.assignment.media.baseline,
      }
      : {}),
  };
}

export function validateHumanReviewAssignment(input: {
  signedAssignment: unknown;
  trustedKeys: unknown;
}): HumanReviewAssignmentVerification {
  try {
    return validateHumanReviewAssignmentInternal(input);
  } catch (error) {
    return invalidFromException(error);
  }
}

function validateHumanReviewResponseInternal(input: {
  signedAssignment: unknown;
  signedResponse: unknown;
  trustedKeys: unknown;
  allowedResponseSignerRoles?: unknown;
}): HumanReviewResponseVerification {
  const errors: string[] = [];
  const allowedResponseSignerRoles = parseAllowedResponseSignerRoles(
    input.allowedResponseSignerRoles,
    errors,
  );
  const assignmentInspection = inspectSignedHumanReviewAssignmentInternal(
    input.signedAssignment,
  );
  if (!assignmentInspection.valid) {
    errors.push(...assignmentInspection.errors);
  }
  const responseInspection = inspectSignedHumanReviewResponseInternal(
    input.signedResponse,
  );
  if (!responseInspection.valid) {
    errors.push(...responseInspection.errors);
  }
  const trustedKeys = parseTrustedKeys(input.trustedKeys, errors);

  if (assignmentInspection.valid && trustedKeys) {
    verifySignatureWithTrust({
      artifact: "assignment",
      digestSha256:
        assignmentInspection.value.assignment.assignmentDigestSha256,
      signature: assignmentInspection.value.signature,
      reviewerId: assignmentInspection.value.assignment.reviewerId,
      trustedKeys,
      errors,
    });
  }

  if (
    responseInspection.valid
    && allowedResponseSignerRoles
    && !allowedResponseSignerRoles.includes(
      responseInspection.value.signature.signerRole,
    )
  ) {
    errors.push(
      `response signer role ${responseInspection.value.signature.signerRole} is not allowed by response verification policy.`,
    );
  }

  if (
    responseInspection.valid
    && trustedKeys
    && allowedResponseSignerRoles?.includes(
      responseInspection.value.signature.signerRole,
    )
  ) {
    verifySignatureWithTrust({
      artifact: "response",
      digestSha256: responseInspection.value.response.responseDigestSha256,
      signature: responseInspection.value.signature,
      reviewerId: responseInspection.value.response.reviewerId,
      trustedKeys,
      errors,
    });
  }

  if (assignmentInspection.valid && responseInspection.valid) {
    const assignment = assignmentInspection.value.assignment;
    const response = responseInspection.value.response;
    if (response.assignmentId !== assignment.assignmentId) {
      errors.push("response assignmentId does not match assignment.");
    }
    if (
      response.assignmentDigestSha256 !== assignment.assignmentDigestSha256
    ) {
      errors.push("response assignment digest does not match assignment.");
    }
    if (response.reviewerId !== assignment.reviewerId) {
      errors.push("response reviewerId does not match assignment.");
    }
    if (Date.parse(response.reviewedAt) < Date.parse(assignment.createdAt)) {
      errors.push("response reviewedAt is earlier than assignment createdAt.");
    }
    if (Date.parse(response.reviewedAt) > Date.parse(assignment.expiresAt)) {
      errors.push("response reviewedAt is later than assignment expiresAt.");
    }
  }

  const valid = errors.length === 0
    && assignmentInspection.valid
    && responseInspection.valid;
  return {
    valid,
    errors,
    ...(assignmentInspection.valid
      ? {
        assignmentId:
          assignmentInspection.value.assignment.assignmentId,
        assignmentDigestSha256:
          assignmentInspection.value.assignment.assignmentDigestSha256,
        reviewerId:
          assignmentInspection.value.assignment.reviewerId,
        signerKeyId: assignmentInspection.value.signature.keyId,
        expiresAt: assignmentInspection.value.assignment.expiresAt,
        candidateMedia:
          assignmentInspection.value.assignment.media.candidate,
        baselineMedia:
          assignmentInspection.value.assignment.media.baseline,
      }
      : {}),
    ...(responseInspection.valid
      ? {
        responseDigestSha256:
          responseInspection.value.response.responseDigestSha256,
        responseSignerKeyId: responseInspection.value.signature.keyId,
        responseSignerRole: responseInspection.value.signature.signerRole,
        vote: responseInspection.value.response.vote,
        ratings: responseInspection.value.response.ratings,
      }
      : {}),
    ...(assignmentInspection.valid && responseInspection.valid
      ? {
        resolvedVote: resolveHumanReviewVote(
          responseInspection.value.response.vote,
          assignmentInspection.value.assignment.labelMapping,
        ),
        ratingsByVariant: ratingsByVariant(
          responseInspection.value.response.ratings,
          assignmentInspection.value.assignment.labelMapping,
        ),
      }
      : {}),
  };
}

export function validateHumanReviewResponse(input: {
  signedAssignment: unknown;
  signedResponse: unknown;
  trustedKeys: unknown;
  /**
   * Defaults to reviewer-only. Enabling trusted_coordinator is an explicit
   * non-formal fallback policy for reviewers who do not hold signing keys.
   */
  allowedResponseSignerRoles?: readonly HumanReviewSignerRole[];
}): HumanReviewResponseVerification {
  try {
    return validateHumanReviewResponseInternal(input);
  } catch (error) {
    return invalidFromException(error);
  }
}
