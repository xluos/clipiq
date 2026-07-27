import { createHash } from "node:crypto";
import { canonicalEditorialCasesJson } from "./editorial-cases";
import {
  digestNormalizedHumanReviewDecisions,
  type NormalizedHumanReviewDecision,
} from "./human-review-bundle";

export const EDITORIAL_HUMAN_OPERATIONS_VERSION = 1 as const;
export const EDITORIAL_FINAL_CHOICE_VERSION = 1 as const;

export const EDITORIAL_HUMAN_OPERATION_CATEGORIES = [
  "delete",
  "replace",
  "reorder",
  "trim",
  "subtitle",
  "music",
] as const;

export const EDITORIAL_BLIND_REVIEW_DIMENSIONS = [
  "structure",
  "pacing",
  "authenticity",
  "broll",
  "sound",
] as const;

export type EditorialHumanOperationCategory =
  typeof EDITORIAL_HUMAN_OPERATION_CATEGORIES[number];
export type EditorialBlindReviewDimension =
  typeof EDITORIAL_BLIND_REVIEW_DIMENSIONS[number];

export type EditorialHumanOperationCounts = Record<
  EditorialHumanOperationCategory,
  number
>;

export type EditorialHumanOperationEvent = {
  operationId: string;
  sequence: number;
  category: EditorialHumanOperationCategory;
  targetRef: string;
  beforeStateSha256: string;
  afterStateSha256: string;
  occurredAt: number;
};

export type EditorialHumanFinalOutput = {
  editStateSha256: string;
  mediaSha256: string;
  bytes: number;
  ffprobeDocumentDigest: string;
};

export type EditorialHumanOperationsPayload = {
  version: typeof EDITORIAL_HUMAN_OPERATIONS_VERSION;
  runId: string;
  caseId: string;
  planId: string;
  proxySha256: string;
  reviewerId: string;
  evidenceStatus: "unattested_self_report";
  startingEditStateSha256: string;
  operations: EditorialHumanOperationEvent[];
  counts: EditorialHumanOperationCounts;
  totalCount: number;
  editingTimeSec: number;
  publishable: boolean;
  finalOutput?: EditorialHumanFinalOutput;
  recordedAt: number;
};

export type EditorialHumanOperationsArtifact =
  EditorialHumanOperationsPayload & {
    digest: string;
  };

export type EditorialBlindMediaLabel = "a" | "b";
export type EditorialBlindMediaRole = "baseline" | "candidate";
export type EditorialBlindReviewVote =
  | EditorialBlindMediaLabel
  | "tie"
  | "neither";
export type EditorialFinalWinner =
  | EditorialBlindMediaRole
  | "inconclusive";

export type EditorialBlindMediaBinding = {
  role: EditorialBlindMediaRole;
  sha256: string;
};

export type EditorialBlindReviewRatings = Record<
  EditorialBlindReviewDimension,
  number
>;

export type EditorialBlindReview = {
  reviewerId: string;
  presentedOrder: [
    EditorialBlindMediaLabel,
    EditorialBlindMediaLabel,
  ];
  vote: EditorialBlindReviewVote;
  ratings: Record<
    EditorialBlindMediaLabel,
    EditorialBlindReviewRatings
  >;
  reviewedAt: number;
};

export type EditorialFinalChoiceAggregate = {
  reviewCount: number;
  decisiveReviewCount: number;
  baselineVotes: number;
  candidateVotes: number;
  tieVotes: number;
  neitherVotes: number;
  voteAgreementRate: number;
  winner: EditorialFinalWinner;
};

export type EditorialFinalChoicePayload = {
  version: typeof EDITORIAL_FINAL_CHOICE_VERSION;
  runId: string;
  caseId: string;
  planId: string;
  blind: boolean;
  reviewBundleDigest: string;
  reviewTrustStoreDigest: string;
  bindings: Record<
    EditorialBlindMediaLabel,
    EditorialBlindMediaBinding
  >;
  reviews: EditorialBlindReview[];
  aggregate: EditorialFinalChoiceAggregate;
  frozenVideoSha256?: string;
  recordedAt: number;
};

export type EditorialFinalChoiceArtifact =
  EditorialFinalChoicePayload & {
    digest: string;
  };

export type EditorialHumanArtifactIssue = {
  code: string;
  message: string;
  path: string;
};

export type EditorialHumanOperationsValidationResult = {
  valid: boolean;
  measuredDigest?: string;
  metadata?: {
    runId: string;
    caseId: string;
    planId: string;
    proxySha256: string;
    reviewerId: string;
    evidenceStatus: "unattested_self_report";
    operationEventCount: number;
    startingEditStateSha256: string;
    finalEditStateSha256: string;
    finalMediaSha256?: string;
    totalCount: number;
    editingTimeSec: number;
    publishable: boolean;
  };
  errors: EditorialHumanArtifactIssue[];
};

export type EditorialFinalChoiceValidationResult = {
  valid: boolean;
  measuredDigest?: string;
  metadata?: {
    runId: string;
    caseId: string;
    planId: string;
    candidateProxySha256: string;
    baselineProxySha256: string;
    reviewCount: number;
    decisiveReviewCount: number;
    voteAgreementRate: number;
    reviewBundleDigest: string;
    reviewTrustStoreDigest: string;
    normalizedDecisionsDigest: string;
    blind: boolean;
    winner: EditorialFinalWinner;
    frozenVideoSha256?: string;
  };
  errors: EditorialHumanArtifactIssue[];
};

export type ValidateEditorialHumanArtifactOptions = {
  expectedRunId?: string;
  expectedCaseId?: string;
  expectedPlanId?: string;
  expectedCandidateProxySha256?: string;
  expectedBaselineProxySha256?: string;
  expectedReviewBundleDigest?: string;
  expectedReviewTrustStoreDigest?: string;
};

type JsonRecord = Record<string, unknown>;

const SHA256_PATTERN = /^[a-f0-9]{64}$/;
const HUMAN_OPERATIONS_ROOT_KEYS = [
  "version",
  "runId",
  "caseId",
  "planId",
  "proxySha256",
  "reviewerId",
  "evidenceStatus",
  "startingEditStateSha256",
  "operations",
  "counts",
  "totalCount",
  "editingTimeSec",
  "publishable",
  "finalOutput",
  "recordedAt",
  "digest",
] as const;
const OPERATION_EVENT_KEYS = [
  "operationId",
  "sequence",
  "category",
  "targetRef",
  "beforeStateSha256",
  "afterStateSha256",
  "occurredAt",
] as const;
const HUMAN_FINAL_OUTPUT_KEYS = [
  "editStateSha256",
  "mediaSha256",
  "bytes",
  "ffprobeDocumentDigest",
] as const;
const FINAL_CHOICE_ROOT_KEYS = [
  "version",
  "runId",
  "caseId",
  "planId",
  "blind",
  "reviewBundleDigest",
  "reviewTrustStoreDigest",
  "bindings",
  "reviews",
  "aggregate",
  "frozenVideoSha256",
  "recordedAt",
  "digest",
] as const;
const MEDIA_BINDING_KEYS = ["role", "sha256"] as const;
const REVIEW_KEYS = [
  "reviewerId",
  "presentedOrder",
  "vote",
  "ratings",
  "reviewedAt",
] as const;
const AGGREGATE_KEYS = [
  "reviewCount",
  "decisiveReviewCount",
  "baselineVotes",
  "candidateVotes",
  "tieVotes",
  "neitherVotes",
  "voteAgreementRate",
  "winner",
] as const;

function isRecord(value: unknown): value is JsonRecord {
  return Boolean(value)
    && typeof value === "object"
    && !Array.isArray(value);
}

function text(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function isNonNegativeInteger(value: unknown): value is number {
  return Number.isSafeInteger(value) && Number(value) >= 0;
}

function isPositiveTimestamp(value: unknown): value is number {
  return Number.isSafeInteger(value) && Number(value) > 0;
}

function addIssue(
  errors: EditorialHumanArtifactIssue[],
  code: string,
  message: string,
  path: string,
): void {
  errors.push({ code, message, path });
}

function rejectUnknownKeys(
  errors: EditorialHumanArtifactIssue[],
  value: JsonRecord,
  allowed: readonly string[],
  path: string,
): void {
  const unknown = Object.keys(value)
    .filter((key) => !allowed.includes(key));
  if (unknown.length > 0) {
    addIssue(
      errors,
      "UNKNOWN_FIELD",
      `包含未知字段：${unknown.join(", ")}。`,
      path,
    );
  }
}

function payloadWithoutDigest<T extends { digest: string }>(
  value: T,
): Omit<T, "digest"> {
  const { digest: _digest, ...payload } = value;
  return payload;
}

function digestPayload(value: unknown): string {
  return createHash("sha256")
    .update(canonicalEditorialCasesJson(value), "utf8")
    .digest("hex");
}

function tryDigestPayload(
  value: unknown,
  errors: EditorialHumanArtifactIssue[],
  path: string,
): string | undefined {
  try {
    return digestPayload(value);
  } catch (error) {
    addIssue(
      errors,
      "DIGEST_PAYLOAD_INVALID",
      `内容无法 canonical 化：${
        error instanceof Error ? error.message : String(error)
      }`,
      path,
    );
    return undefined;
  }
}

function validateBindingIdentity(
  errors: EditorialHumanArtifactIssue[],
  record: JsonRecord,
  options: ValidateEditorialHumanArtifactOptions,
): {
  runId: string;
  caseId: string;
  planId: string;
} {
  const runId = text(record.runId);
  const caseId = text(record.caseId);
  const planId = text(record.planId);
  for (const [key, value] of [
    ["runId", runId],
    ["caseId", caseId],
    ["planId", planId],
  ] as const) {
    if (!value) {
      addIssue(
        errors,
        "IDENTITY_MISSING",
        `${key} 不能为空。`,
        `$.${key}`,
      );
    }
  }
  for (const [key, actual, expected] of [
    ["runId", runId, options.expectedRunId],
    ["caseId", caseId, options.expectedCaseId],
    ["planId", planId, options.expectedPlanId],
  ] as const) {
    if (expected && actual !== expected) {
      addIssue(
        errors,
        "IDENTITY_MISMATCH",
        `${key} 与当前评测运行不一致。`,
        `$.${key}`,
      );
    }
  }
  return { runId, caseId, planId };
}

export function digestEditorialHumanOperations(
  value:
    | EditorialHumanOperationsArtifact
    | EditorialHumanOperationsPayload,
): string {
  const payload = "digest" in value
    ? payloadWithoutDigest(value as EditorialHumanOperationsArtifact)
    : value;
  return digestPayload(payload);
}

export function buildEditorialHumanOperationsArtifact(
  payload: EditorialHumanOperationsPayload,
): EditorialHumanOperationsArtifact {
  return {
    ...payload,
    digest: digestEditorialHumanOperations(payload),
  };
}

export function validateEditorialHumanOperationsArtifact(
  value: unknown,
  options: ValidateEditorialHumanArtifactOptions = {},
): EditorialHumanOperationsValidationResult {
  const errors: EditorialHumanArtifactIssue[] = [];
  if (!isRecord(value)) {
    return {
      valid: false,
      errors: [{
        code: "ROOT_INVALID",
        message: "human_operations 必须是 JSON 对象。",
        path: "$",
      }],
    };
  }
  rejectUnknownKeys(errors, value, HUMAN_OPERATIONS_ROOT_KEYS, "$");
  if (value.version !== EDITORIAL_HUMAN_OPERATIONS_VERSION) {
    addIssue(
      errors,
      "VERSION_INVALID",
      "human_operations.version 必须为 1。",
      "$.version",
    );
  }
  const identity = validateBindingIdentity(errors, value, options);
  const proxySha256 = text(value.proxySha256);
  if (!SHA256_PATTERN.test(proxySha256)) {
    addIssue(
      errors,
      "PROXY_DIGEST_INVALID",
      "proxySha256 必须是小写 SHA-256。",
      "$.proxySha256",
    );
  }
  if (
    options.expectedCandidateProxySha256
    && proxySha256 !== options.expectedCandidateProxySha256
  ) {
    addIssue(
      errors,
      "PROXY_DIGEST_MISMATCH",
      "proxySha256 与当前候选代理不一致。",
      "$.proxySha256",
    );
  }
  const reviewerId = text(value.reviewerId);
  if (!reviewerId) {
    addIssue(
      errors,
      "REVIEWER_ID_MISSING",
      "reviewerId 不能为空。",
      "$.reviewerId",
    );
  }
  if (value.evidenceStatus !== "unattested_self_report") {
    addIssue(
      errors,
      "EVIDENCE_STATUS_INVALID",
      "v1 人工操作记录必须明确标为 unattested_self_report。",
      "$.evidenceStatus",
    );
  }
  const startingEditStateSha256 = text(value.startingEditStateSha256);
  if (!SHA256_PATTERN.test(startingEditStateSha256)) {
    addIssue(
      errors,
      "STARTING_EDIT_STATE_INVALID",
      "startingEditStateSha256 必须是小写 SHA-256。",
      "$.startingEditStateSha256",
    );
  }
  const rawOperations = Array.isArray(value.operations)
    ? value.operations
    : [];
  if (!Array.isArray(value.operations)) {
    addIssue(
      errors,
      "OPERATIONS_INVALID",
      "operations 必须是数组。",
      "$.operations",
    );
  }
  const derivedCounts = Object.fromEntries(
    EDITORIAL_HUMAN_OPERATION_CATEGORIES.map((category) => [category, 0]),
  ) as EditorialHumanOperationCounts;
  const operationIds = new Set<string>();
  let finalEditStateSha256 = startingEditStateSha256;
  rawOperations.forEach((rawOperation, index) => {
    const operationPath = `$.operations[${index}]`;
    if (!isRecord(rawOperation)) {
      addIssue(
        errors,
        "OPERATION_EVENT_INVALID",
        "人工操作事件必须是对象。",
        operationPath,
      );
      return;
    }
    rejectUnknownKeys(
      errors,
      rawOperation,
      OPERATION_EVENT_KEYS,
      operationPath,
    );
    const operationId = text(rawOperation.operationId);
    if (
      !operationId
      || operationId.length > 256
      || operationIds.has(operationId)
    ) {
      addIssue(
        errors,
        "OPERATION_ID_INVALID",
        "operationId 必须非空、不超过 256 字符且不能重复。",
        `${operationPath}.operationId`,
      );
    }
    operationIds.add(operationId);
    if (
      !Number.isSafeInteger(rawOperation.sequence)
      || Number(rawOperation.sequence) !== index + 1
    ) {
      addIssue(
        errors,
        "OPERATION_SEQUENCE_INVALID",
        "sequence 必须按数组顺序从 1 连续递增。",
        `${operationPath}.sequence`,
      );
    }
    const category = text(
      rawOperation.category,
    ) as EditorialHumanOperationCategory;
    if (!EDITORIAL_HUMAN_OPERATION_CATEGORIES.includes(category)) {
      addIssue(
        errors,
        "OPERATION_CATEGORY_INVALID",
        "category 不是受支持的人工操作类别。",
        `${operationPath}.category`,
      );
    } else {
      derivedCounts[category] += 1;
    }
    const targetRef = text(rawOperation.targetRef);
    if (!targetRef || targetRef.length > 512) {
      addIssue(
        errors,
        "OPERATION_TARGET_INVALID",
        "targetRef 必须非空且不超过 512 字符。",
        `${operationPath}.targetRef`,
      );
    }
    const beforeStateSha256 = text(rawOperation.beforeStateSha256);
    const afterStateSha256 = text(rawOperation.afterStateSha256);
    if (
      !SHA256_PATTERN.test(beforeStateSha256)
      || beforeStateSha256 !== finalEditStateSha256
    ) {
      addIssue(
        errors,
        "OPERATION_CHAIN_INVALID",
        "beforeStateSha256 必须衔接上一状态。",
        `${operationPath}.beforeStateSha256`,
      );
    }
    if (
      !SHA256_PATTERN.test(afterStateSha256)
      || afterStateSha256 === beforeStateSha256
    ) {
      addIssue(
        errors,
        "OPERATION_RESULT_INVALID",
        "afterStateSha256 必须是不同于输入状态的小写 SHA-256。",
        `${operationPath}.afterStateSha256`,
      );
    }
    finalEditStateSha256 = afterStateSha256;
    if (
      !isPositiveTimestamp(rawOperation.occurredAt)
      || (
        isPositiveTimestamp(value.recordedAt)
        && Number(rawOperation.occurredAt) > Number(value.recordedAt)
      )
    ) {
      addIssue(
        errors,
        "OPERATION_TIMESTAMP_INVALID",
        "occurredAt 必须是正整数且不晚于记录冻结时间。",
        `${operationPath}.occurredAt`,
      );
    }
  });
  const counts = isRecord(value.counts) ? value.counts : {};
  if (!isRecord(value.counts)) {
    addIssue(
      errors,
      "COUNTS_INVALID",
      "counts 必须是对象。",
      "$.counts",
    );
  }
  rejectUnknownKeys(
    errors,
    counts,
    EDITORIAL_HUMAN_OPERATION_CATEGORIES,
    "$.counts",
  );
  const measuredTotal = EDITORIAL_HUMAN_OPERATION_CATEGORIES.reduce(
    (sum, category) => {
      const count = counts[category];
      if (!isNonNegativeInteger(count)) {
        addIssue(
          errors,
          "OPERATION_COUNT_INVALID",
          `${category} 必须是非负安全整数。`,
          `$.counts.${category}`,
        );
        return sum;
      }
      if (Number(count) !== derivedCounts[category]) {
        addIssue(
          errors,
          "OPERATION_COUNT_MISMATCH",
          `${category} 必须从逐条人工操作事件重算。`,
          `$.counts.${category}`,
        );
      }
      return sum + Number(count);
    },
    0,
  );
  if (
    !isNonNegativeInteger(value.totalCount)
    || Number(value.totalCount) !== measuredTotal
    || Number(value.totalCount) !== rawOperations.length
  ) {
    addIssue(
      errors,
      "TOTAL_COUNT_MISMATCH",
      "totalCount 必须等于六类人工操作数之和。",
      "$.totalCount",
    );
  }
  if (!isNonNegativeInteger(value.editingTimeSec)) {
    addIssue(
      errors,
      "EDITING_TIME_INVALID",
      "editingTimeSec 必须是非负安全整数秒。",
      "$.editingTimeSec",
    );
  }
  if (typeof value.publishable !== "boolean") {
    addIssue(
      errors,
      "PUBLISHABLE_INVALID",
      "publishable 必须是布尔值。",
      "$.publishable",
    );
  }
  const finalOutput = isRecord(value.finalOutput)
    ? value.finalOutput
    : undefined;
  if (value.finalOutput !== undefined && !finalOutput) {
    addIssue(
      errors,
      "FINAL_OUTPUT_INVALID",
      "finalOutput 必须是对象。",
      "$.finalOutput",
    );
  }
  if (value.publishable === true && !finalOutput) {
    addIssue(
      errors,
      "PUBLISHABLE_OUTPUT_MISSING",
      "publishable=true 时必须绑定人工定稿实物。",
      "$.finalOutput",
    );
  }
  let finalMediaSha256: string | undefined;
  if (finalOutput) {
    rejectUnknownKeys(
      errors,
      finalOutput,
      HUMAN_FINAL_OUTPUT_KEYS,
      "$.finalOutput",
    );
    const outputEditStateSha256 = text(finalOutput.editStateSha256);
    finalMediaSha256 = text(finalOutput.mediaSha256);
    if (
      !SHA256_PATTERN.test(outputEditStateSha256)
      || outputEditStateSha256 !== finalEditStateSha256
    ) {
      addIssue(
        errors,
        "FINAL_EDIT_STATE_MISMATCH",
        "finalOutput.editStateSha256 必须等于操作链最终状态。",
        "$.finalOutput.editStateSha256",
      );
    }
    if (!SHA256_PATTERN.test(finalMediaSha256)) {
      addIssue(
        errors,
        "FINAL_MEDIA_DIGEST_INVALID",
        "finalOutput.mediaSha256 必须是小写 SHA-256。",
        "$.finalOutput.mediaSha256",
      );
    }
    if (!Number.isSafeInteger(finalOutput.bytes) || Number(finalOutput.bytes) <= 0) {
      addIssue(
        errors,
        "FINAL_MEDIA_BYTES_INVALID",
        "finalOutput.bytes 必须是正安全整数。",
        "$.finalOutput.bytes",
      );
    }
    if (!SHA256_PATTERN.test(text(finalOutput.ffprobeDocumentDigest))) {
      addIssue(
        errors,
        "FINAL_FFPROBE_DIGEST_INVALID",
        "finalOutput.ffprobeDocumentDigest 必须是小写 SHA-256。",
        "$.finalOutput.ffprobeDocumentDigest",
      );
    }
  }
  if (!isPositiveTimestamp(value.recordedAt)) {
    addIssue(
      errors,
      "RECORDED_AT_INVALID",
      "recordedAt 必须是正整数时间戳。",
      "$.recordedAt",
    );
  }
  const measuredDigest = tryDigestPayload(
    Object.fromEntries(
      Object.entries(value).filter(([key]) => key !== "digest"),
    ),
    errors,
    "$",
  );
  const declaredDigest = text(value.digest);
  if (
    measuredDigest !== undefined
    && (
      !SHA256_PATTERN.test(declaredDigest)
      || declaredDigest !== measuredDigest
    )
  ) {
    addIssue(
      errors,
      "DIGEST_MISMATCH",
      "human_operations digest 无法从当前内容重算。",
      "$.digest",
    );
  }
  return {
    valid: errors.length === 0,
    measuredDigest,
    ...(errors.length === 0
      ? {
        metadata: {
          ...identity,
          proxySha256,
          reviewerId,
          evidenceStatus: "unattested_self_report" as const,
          operationEventCount: rawOperations.length,
          startingEditStateSha256,
          finalEditStateSha256,
          ...(finalMediaSha256 ? { finalMediaSha256 } : {}),
          totalCount: measuredTotal,
          editingTimeSec: Number(value.editingTimeSec),
          publishable: Boolean(value.publishable),
        },
      }
      : {}),
    errors,
  };
}

function voteRole(
  vote: EditorialBlindReviewVote,
  bindings: Record<
    EditorialBlindMediaLabel,
    EditorialBlindMediaBinding
  >,
): EditorialBlindMediaRole | "tie" | "neither" {
  if (vote === "a" || vote === "b") return bindings[vote].role;
  return vote;
}

export function editorialBlindReviewsFromNormalizedDecisions(
  decisions: readonly NormalizedHumanReviewDecision[],
  bindings: Record<
    EditorialBlindMediaLabel,
    EditorialBlindMediaBinding
  >,
): EditorialBlindReview[] {
  const labelForRole = (
    role: EditorialBlindMediaRole,
  ): EditorialBlindMediaLabel => {
    const label = (["a", "b"] as const).find(
      (candidate) => bindings[candidate].role === role,
    );
    if (!label) {
      throw new Error(
        "bindings 必须分别包含 candidate 与 baseline。",
      );
    }
    return label;
  };
  if (
    bindings.a.role === bindings.b.role
    || bindings.a.sha256 === bindings.b.sha256
  ) {
    throw new Error(
      "bindings 必须分别绑定不同的 candidate 与 baseline。",
    );
  }
  const candidateLabel = labelForRole("candidate");
  const baselineLabel = labelForRole("baseline");
  return decisions.map((decision) => ({
    reviewerId: decision.reviewerId,
    presentedOrder: decision.presentedOrder.map(
      (role) => labelForRole(role),
    ) as [EditorialBlindMediaLabel, EditorialBlindMediaLabel],
    vote: decision.vote === "candidate"
      ? candidateLabel
      : decision.vote === "baseline"
        ? baselineLabel
        : decision.vote,
    ratings: {
      [candidateLabel]: { ...decision.ratings.candidate },
      [baselineLabel]: { ...decision.ratings.baseline },
    } as Record<
      EditorialBlindMediaLabel,
      EditorialBlindReviewRatings
    >,
    reviewedAt: decision.reviewedAt,
  }));
}

export function aggregateEditorialFinalChoice(
  bindings: Record<
    EditorialBlindMediaLabel,
    EditorialBlindMediaBinding
  >,
  reviews: readonly EditorialBlindReview[],
): EditorialFinalChoiceAggregate {
  let baselineVotes = 0;
  let candidateVotes = 0;
  let tieVotes = 0;
  let neitherVotes = 0;
  for (const review of reviews) {
    const role = voteRole(review.vote, bindings);
    if (role === "baseline") baselineVotes += 1;
    else if (role === "candidate") candidateVotes += 1;
    else if (role === "tie") tieVotes += 1;
    else neitherVotes += 1;
  }
  const reviewCount = reviews.length;
  const decisiveReviewCount = baselineVotes + candidateVotes;
  const voteAgreementRate = reviewCount === 0
    ? 0
    : Math.max(
      baselineVotes,
      candidateVotes,
      tieVotes,
      neitherVotes,
    ) / reviewCount;
  const strictMajority = reviews.length / 2;
  const winner: EditorialFinalWinner =
    candidateVotes > strictMajority
      ? "candidate"
      : baselineVotes > strictMajority
        ? "baseline"
        : "inconclusive";
  return {
    reviewCount,
    decisiveReviewCount,
    baselineVotes,
    candidateVotes,
    tieVotes,
    neitherVotes,
    voteAgreementRate,
    winner,
  };
}

export function digestEditorialFinalChoice(
  value: EditorialFinalChoiceArtifact | EditorialFinalChoicePayload,
): string {
  const payload = "digest" in value
    ? payloadWithoutDigest(value as EditorialFinalChoiceArtifact)
    : value;
  return digestPayload(payload);
}

export function buildEditorialFinalChoiceArtifact(
  payload: EditorialFinalChoicePayload,
): EditorialFinalChoiceArtifact {
  return {
    ...payload,
    digest: digestEditorialFinalChoice(payload),
  };
}

export function validateEditorialFinalChoiceArtifact(
  value: unknown,
  options: ValidateEditorialHumanArtifactOptions = {},
): EditorialFinalChoiceValidationResult {
  const errors: EditorialHumanArtifactIssue[] = [];
  if (!isRecord(value)) {
    return {
      valid: false,
      errors: [{
        code: "ROOT_INVALID",
        message: "final_choice 必须是 JSON 对象。",
        path: "$",
      }],
    };
  }
  rejectUnknownKeys(errors, value, FINAL_CHOICE_ROOT_KEYS, "$");
  if (value.version !== EDITORIAL_FINAL_CHOICE_VERSION) {
    addIssue(
      errors,
      "VERSION_INVALID",
      "final_choice.version 必须为 1。",
      "$.version",
    );
  }
  const identity = validateBindingIdentity(errors, value, options);
  if (value.blind !== true) {
    addIssue(
      errors,
      "BLIND_FLAG_INVALID",
      "受信 A/B 最终选择必须明确 blind=true。",
      "$.blind",
    );
  }
  const reviewBundleDigest = text(value.reviewBundleDigest);
  const reviewTrustStoreDigest = text(value.reviewTrustStoreDigest);
  if (!SHA256_PATTERN.test(reviewBundleDigest)) {
    addIssue(
      errors,
      "REVIEW_BUNDLE_DIGEST_INVALID",
      "reviewBundleDigest 必须是小写 SHA-256。",
      "$.reviewBundleDigest",
    );
  } else if (
    options.expectedReviewBundleDigest
    && reviewBundleDigest !== options.expectedReviewBundleDigest
  ) {
    addIssue(
      errors,
      "REVIEW_BUNDLE_DIGEST_MISMATCH",
      "reviewBundleDigest 与受信人工评测 bundle 不一致。",
      "$.reviewBundleDigest",
    );
  }
  if (!SHA256_PATTERN.test(reviewTrustStoreDigest)) {
    addIssue(
      errors,
      "REVIEW_TRUST_DIGEST_INVALID",
      "reviewTrustStoreDigest 必须是小写 SHA-256。",
      "$.reviewTrustStoreDigest",
    );
  } else if (
    options.expectedReviewTrustStoreDigest
    && reviewTrustStoreDigest !== options.expectedReviewTrustStoreDigest
  ) {
    addIssue(
      errors,
      "REVIEW_TRUST_DIGEST_MISMATCH",
      "reviewTrustStoreDigest 与 out-of-band 人工评测信任库不一致。",
      "$.reviewTrustStoreDigest",
    );
  }
  const rawBindings = isRecord(value.bindings) ? value.bindings : {};
  if (!isRecord(value.bindings)) {
    addIssue(
      errors,
      "BINDINGS_INVALID",
      "bindings 必须是对象。",
      "$.bindings",
    );
  }
  rejectUnknownKeys(errors, rawBindings, ["a", "b"], "$.bindings");
  const bindings = {} as Record<
    EditorialBlindMediaLabel,
    EditorialBlindMediaBinding
  >;
  for (const label of ["a", "b"] as const) {
    const raw = isRecord(rawBindings[label]) ? rawBindings[label] : {};
    if (!isRecord(rawBindings[label])) {
      addIssue(
        errors,
        "MEDIA_BINDING_INVALID",
        `${label} binding 必须是对象。`,
        `$.bindings.${label}`,
      );
    }
    rejectUnknownKeys(
      errors,
      raw,
      MEDIA_BINDING_KEYS,
      `$.bindings.${label}`,
    );
    const role = text(raw.role) as EditorialBlindMediaRole;
    const sha256 = text(raw.sha256);
    if (!["baseline", "candidate"].includes(role)) {
      addIssue(
        errors,
        "MEDIA_ROLE_INVALID",
        `${label}.role 必须是 baseline 或 candidate。`,
        `$.bindings.${label}.role`,
      );
    }
    if (!SHA256_PATTERN.test(sha256)) {
      addIssue(
        errors,
        "MEDIA_DIGEST_INVALID",
        `${label}.sha256 必须是小写 SHA-256。`,
        `$.bindings.${label}.sha256`,
      );
    }
    bindings[label] = { role, sha256 };
  }
  if (
    bindings.a?.role === bindings.b?.role
    || new Set([bindings.a?.sha256, bindings.b?.sha256]).size !== 2
  ) {
    addIssue(
      errors,
      "MEDIA_BINDINGS_NOT_DISTINCT",
      "A/B 必须分别绑定不同的 baseline 与 candidate 媒体。",
      "$.bindings",
    );
  }
  const candidateBinding = (["a", "b"] as const)
    .map((label) => bindings[label])
    .find((binding) => binding?.role === "candidate");
  const baselineBinding = (["a", "b"] as const)
    .map((label) => bindings[label])
    .find((binding) => binding?.role === "baseline");
  if (
    options.expectedCandidateProxySha256
    && candidateBinding?.sha256
      !== options.expectedCandidateProxySha256
  ) {
    addIssue(
      errors,
      "CANDIDATE_DIGEST_MISMATCH",
      "candidate 媒体与当前代理实物不一致。",
      "$.bindings",
    );
  }
  if (
    options.expectedBaselineProxySha256
    && baselineBinding?.sha256
      !== options.expectedBaselineProxySha256
  ) {
    addIssue(
      errors,
      "BASELINE_DIGEST_MISMATCH",
      "baseline 媒体与当前冻结基线实物不一致。",
      "$.bindings",
    );
  }

  const rawReviews = Array.isArray(value.reviews) ? value.reviews : [];
  if (rawReviews.length === 0) {
    addIssue(
      errors,
      "REVIEWS_EMPTY",
      "final_choice 至少需要一份人工评价。",
      "$.reviews",
    );
  }
  const reviewerIds = new Set<string>();
  const reviews: EditorialBlindReview[] = [];
  rawReviews.forEach((rawReview, index) => {
    const reviewPath = `$.reviews[${index}]`;
    if (!isRecord(rawReview)) {
      addIssue(
        errors,
        "REVIEW_INVALID",
        "评价必须是对象。",
        reviewPath,
      );
      return;
    }
    rejectUnknownKeys(errors, rawReview, REVIEW_KEYS, reviewPath);
    const reviewerId = text(rawReview.reviewerId);
    if (!reviewerId || reviewerIds.has(reviewerId)) {
      addIssue(
        errors,
        "REVIEWER_ID_INVALID",
        "reviewerId 不能为空，且同一制品内不能重复。",
        `${reviewPath}.reviewerId`,
      );
    }
    reviewerIds.add(reviewerId);
    const presentedOrder = Array.isArray(rawReview.presentedOrder)
      ? rawReview.presentedOrder.map((item) => text(item))
      : [];
    if (
      presentedOrder.length !== 2
      || new Set(presentedOrder).size !== 2
      || presentedOrder.some((label) => !["a", "b"].includes(label))
    ) {
      addIssue(
        errors,
        "PRESENTED_ORDER_INVALID",
        "presentedOrder 必须恰好包含 a、b 各一次。",
        `${reviewPath}.presentedOrder`,
      );
    }
    const vote = text(rawReview.vote) as EditorialBlindReviewVote;
    if (!["a", "b", "tie", "neither"].includes(vote)) {
      addIssue(
        errors,
        "VOTE_INVALID",
        "vote 必须是 a、b、tie 或 neither。",
        `${reviewPath}.vote`,
      );
    }
    const rawRatings = isRecord(rawReview.ratings)
      ? rawReview.ratings
      : {};
    if (!isRecord(rawReview.ratings)) {
      addIssue(
        errors,
        "RATINGS_INVALID",
        "ratings 必须是对象。",
        `${reviewPath}.ratings`,
      );
    }
    rejectUnknownKeys(
      errors,
      rawRatings,
      ["a", "b"],
      `${reviewPath}.ratings`,
    );
    const ratings = {} as Record<
      EditorialBlindMediaLabel,
      EditorialBlindReviewRatings
    >;
    for (const label of ["a", "b"] as const) {
      const rawLabelRatings = isRecord(rawRatings[label])
        ? rawRatings[label]
        : {};
      if (!isRecord(rawRatings[label])) {
        addIssue(
          errors,
          "RATING_SET_INVALID",
          `${label} ratings 必须是对象。`,
          `${reviewPath}.ratings.${label}`,
        );
      }
      rejectUnknownKeys(
        errors,
        rawLabelRatings,
        EDITORIAL_BLIND_REVIEW_DIMENSIONS,
        `${reviewPath}.ratings.${label}`,
      );
      const normalized = {} as EditorialBlindReviewRatings;
      for (const dimension of EDITORIAL_BLIND_REVIEW_DIMENSIONS) {
        const score = rawLabelRatings[dimension];
        if (
          !Number.isSafeInteger(score)
          || Number(score) < 1
          || Number(score) > 5
        ) {
          addIssue(
            errors,
            "RATING_INVALID",
            `${dimension} 必须是 1～5 的整数。`,
            `${reviewPath}.ratings.${label}.${dimension}`,
          );
        }
        normalized[dimension] = Number(score);
      }
      ratings[label] = normalized;
    }
    if (!isPositiveTimestamp(rawReview.reviewedAt)) {
      addIssue(
        errors,
        "REVIEWED_AT_INVALID",
        "reviewedAt 必须是正整数时间戳。",
        `${reviewPath}.reviewedAt`,
      );
    }
    reviews.push({
      reviewerId,
      presentedOrder: presentedOrder as [
        EditorialBlindMediaLabel,
        EditorialBlindMediaLabel,
      ],
      vote,
      ratings,
      reviewedAt: Number(rawReview.reviewedAt),
    });
  });

  const rawAggregate = isRecord(value.aggregate) ? value.aggregate : {};
  if (!isRecord(value.aggregate)) {
    addIssue(
      errors,
      "AGGREGATE_INVALID",
      "aggregate 必须是对象。",
      "$.aggregate",
    );
  }
  rejectUnknownKeys(errors, rawAggregate, AGGREGATE_KEYS, "$.aggregate");
  const measuredAggregate = aggregateEditorialFinalChoice(
    bindings,
    reviews,
  );
  if (
    AGGREGATE_KEYS.some((key) =>
      rawAggregate[key] !== measuredAggregate[key])
  ) {
    addIssue(
      errors,
      "AGGREGATE_MISMATCH",
      "aggregate 必须从逐人 vote 重算。",
      "$.aggregate",
    );
  }
  let normalizedDecisionsDigest: string | undefined;
  if (errors.length === 0) {
    const candidateLabel = (["a", "b"] as const).find(
      (label) => bindings[label].role === "candidate",
    )!;
    const baselineLabel = (["a", "b"] as const).find(
      (label) => bindings[label].role === "baseline",
    )!;
    const normalizedDecisions: NormalizedHumanReviewDecision[] = reviews.map(
      (review) => ({
        reviewerId: review.reviewerId,
        presentedOrder: review.presentedOrder.map(
          (label) => bindings[label].role,
        ) as ["candidate" | "baseline", "candidate" | "baseline"],
        vote: review.vote === "a" || review.vote === "b"
          ? bindings[review.vote].role
          : review.vote,
        ratings: {
          candidate: { ...review.ratings[candidateLabel] },
          baseline: { ...review.ratings[baselineLabel] },
        },
        reviewedAt: review.reviewedAt,
      }),
    );
    try {
      normalizedDecisionsDigest =
        digestNormalizedHumanReviewDecisions(normalizedDecisions);
    } catch (error) {
      addIssue(
        errors,
        "NORMALIZED_DECISIONS_INVALID",
        error instanceof Error ? error.message : String(error),
        "$.reviews",
      );
    }
  }
  const frozenVideoSha256 = value.frozenVideoSha256 === undefined
    ? undefined
    : text(value.frozenVideoSha256);
  if (
    measuredAggregate.winner === "inconclusive"
      ? frozenVideoSha256 !== undefined
      : !SHA256_PATTERN.test(String(frozenVideoSha256 || ""))
        || frozenVideoSha256 !== (
          measuredAggregate.winner === "candidate"
            ? candidateBinding?.sha256
            : baselineBinding?.sha256
        )
  ) {
    addIssue(
      errors,
      "FROZEN_VIDEO_MISMATCH",
      "冻结视频必须精确对应多数票胜者；无多数票时不得冻结。",
      "$.frozenVideoSha256",
    );
  }
  if (
    !isPositiveTimestamp(value.recordedAt)
    || reviews.some((review) =>
      review.reviewedAt > Number(value.recordedAt))
  ) {
    addIssue(
      errors,
      "RECORDED_AT_INVALID",
      "recordedAt 必须是正整数且不早于任何人工评价。",
      "$.recordedAt",
    );
  }
  const measuredDigest = tryDigestPayload(
    Object.fromEntries(
      Object.entries(value).filter(([key]) => key !== "digest"),
    ),
    errors,
    "$",
  );
  const declaredDigest = text(value.digest);
  if (
    measuredDigest !== undefined
    && (
      !SHA256_PATTERN.test(declaredDigest)
      || declaredDigest !== measuredDigest
    )
  ) {
    addIssue(
      errors,
      "DIGEST_MISMATCH",
      "final_choice digest 无法从当前内容重算。",
      "$.digest",
    );
  }
  return {
    valid: errors.length === 0,
    measuredDigest,
    ...(errors.length === 0
      ? {
        metadata: {
          ...identity,
          candidateProxySha256: candidateBinding!.sha256,
          baselineProxySha256: baselineBinding!.sha256,
          reviewCount: reviews.length,
          decisiveReviewCount: measuredAggregate.decisiveReviewCount,
          voteAgreementRate: measuredAggregate.voteAgreementRate,
          reviewBundleDigest,
          reviewTrustStoreDigest,
          normalizedDecisionsDigest: normalizedDecisionsDigest!,
          blind: Boolean(value.blind),
          winner: measuredAggregate.winner,
          ...(frozenVideoSha256 ? { frozenVideoSha256 } : {}),
        },
      }
      : {}),
    errors,
  };
}
