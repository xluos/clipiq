import { createHash, generateKeyPairSync } from "node:crypto";
import type { VlogEvaluationDatasetManifest } from "../editing/vlog-evaluation-dataset";
import {
  canonicalEditorialCasesJson,
  digestEditorialCases,
  validateEditorialCases,
  type EditorialCase,
  type EditorialCasesManifest,
  type EditorialEvidenceRange,
  type EditorialStoryBeatAnnotation,
} from "./editorial-cases";
import {
  signHumanReviewDetachedDigest,
  validateHumanReviewDetachedDigestSignature,
  validateTrustedHumanReviewKeys,
  type HumanReviewPrivateKey,
  type HumanReviewSignature,
  type TrustedHumanReviewKey,
} from "./human-review-attestation";

export const EDITORIAL_CASE_AUTHORING_PACKET_VERSION = 1 as const;
export const EDITORIAL_CASE_HUMAN_REVIEW_VERSION = 1 as const;
export const EDITORIAL_CASE_HUMAN_REVIEW_SIGNATURE_DOMAIN =
  "clipiq/human-review/editorial-case-authoring-review-signature/v1" as const;
export const EDITORIAL_CASE_HUMAN_REVIEW_WORKSHEET_SCHEMA =
  "clipiq.editorial-case-human-review-worksheet/v1" as const;

export const EDITORIAL_CASE_AUTHORING_BEATS = [
  "setup",
  "action",
  "obstacle",
  "turn",
  "reaction",
  "result",
  "ending",
] as const;

export type EditorialCaseAuthoringBeat =
  typeof EDITORIAL_CASE_AUTHORING_BEATS[number];

export const EDITORIAL_CASE_AUTHORING_DECISIONS = [
  "accept",
  "change",
  "reject",
] as const;

export type EditorialCaseAuthoringDecision =
  typeof EDITORIAL_CASE_AUTHORING_DECISIONS[number];

export type EditorialCaseAuthoringIssue = {
  code: string;
  message: string;
  path: string;
};

export type EditorialCaseAuthoringValidation<T> =
  | { valid: true; value: T; errors: [] }
  | { valid: false; errors: EditorialCaseAuthoringIssue[] };

export type EditorialCaseAuthoringMachineRange = {
  id: string;
  startSec: number;
  endSec: number;
  description: string;
};

export type EditorialCaseAuthoringFfprobeIdentity = {
  documentDigestSha256: string;
  durationSec: number;
  width: number;
  height: number;
  fps: number;
  codec: string;
  bitDepth?: number;
  audioChannels?: number;
};

export type EditorialCaseAuthoringResolvedSource = {
  materialKey: string;
  file: string;
  sha256: string;
  sizeBytes: number;
  ffprobe: EditorialCaseAuthoringFfprobeIdentity;
};

export type EditorialCaseAuthoringSourceRequest = {
  materialKey: string;
  file: string;
  expectedSha256: string;
  expectedSizeBytes: number;
};

export type EditorialCaseAuthoringSourceResolver = (
  request: EditorialCaseAuthoringSourceRequest,
) =>
  | EditorialCaseAuthoringResolvedSource
  | Promise<EditorialCaseAuthoringResolvedSource>;

export type EditorialCaseAuthoringChecklistKind =
  | "event_boundary"
  | "material"
  | "story_beat"
  | "techniques"
  | "negative_examples"
  | "broll_pairs"
  | "cut_points"
  | "music_windows";

export type EditorialCaseAuthoringChecklistItem = {
  id: string;
  kind: EditorialCaseAuthoringChecklistKind;
  required: true;
  status: "unresolved";
  /**
   * The exact machine-authored final-value projection presented to a reviewer.
   * null means the machine output is incomplete for this checklist, so it
   * cannot be accepted verbatim.
   */
  machineSuggestionProjection: unknown | null;
  machineSuggestionProjectionDigestSha256: string;
  materialKey?: string;
  beat?: EditorialCaseAuthoringBeat;
};

export type EditorialCaseAuthoringPacketMaterial = {
  materialKey: string;
  file: string;
  durationSec: number;
  sizeBytes: number;
  sha256: string;
  ffprobe: EditorialCaseAuthoringFfprobeIdentity;
  sourceIdentityDigestSha256: string;
  machineSuggestions: {
    eventName: string;
    storyRoles: string[];
    ranges: EditorialCaseAuthoringMachineRange[];
  };
};

export type EditorialCaseAuthoringPacketPayload = {
  version: typeof EDITORIAL_CASE_AUTHORING_PACKET_VERSION;
  packetId: string;
  datasetId: string;
  group: string;
  reviewStatus: "machine_assisted_draft";
  frozenSelectionDigestSha256: string;
  candidatePoolSelectionDigestSha256: string;
  mediaDigestMapSha256: string;
  materialKeys: string[];
  materials: EditorialCaseAuthoringPacketMaterial[];
  machineSuggestions: {
    eventName: string;
    materialStoryRoles: Array<{
      materialKey: string;
      storyRoles: string[];
    }>;
    ranges: Array<
      EditorialCaseAuthoringMachineRange & { materialKey: string }
    >;
  };
  unresolvedChecklist: EditorialCaseAuthoringChecklistItem[];
  createdAt: string;
};

export type EditorialCaseAuthoringPacket =
  EditorialCaseAuthoringPacketPayload & {
    packetDigestSha256: string;
  };

type EditorialCaseHumanReviewDecisionBase = {
  checklistId: string;
  machineSuggestionProjectionDigestSha256: string;
  note: string;
};

export type EditorialCaseHumanReviewDecision =
  | EditorialCaseHumanReviewDecisionBase & {
    decision: "accept" | "change";
    /**
     * accept is valid only when this value exactly equals the packet's
     * projection. change is valid only when it does not.
     */
    value: unknown;
  }
  | EditorialCaseHumanReviewDecisionBase & {
    decision: "reject";
    /**
     * Reject never silently drops into a machine value: the reviewer must
     * provide the complete replacement that becomes the final value.
     */
    replacement: unknown;
  };

export type EditorialCaseHumanReviewPayload = {
  version: typeof EDITORIAL_CASE_HUMAN_REVIEW_VERSION;
  packetDigestSha256: string;
  manifestId: string;
  reviewer: {
    key: string;
    name: string;
  };
  confirmedAt: string;
  decisions: EditorialCaseHumanReviewDecision[];
};

export type EditorialCaseHumanReview =
  EditorialCaseHumanReviewPayload & {
    reviewDigestSha256: string;
    signature: HumanReviewSignature<"reviewer">;
  };

export type EditorialCaseHumanReviewWorksheetChecklistItem = {
  checklistId: string;
  kind: EditorialCaseAuthoringChecklistKind;
  required: true;
  machineProjectionDigestSha256: string;
  machineProjection: unknown | null;
  materialKey?: string;
  beat?: EditorialCaseAuthoringBeat;
  /**
   * Generated worksheets deliberately use null. A reviewer must replace it
   * with exactly one explicit decision before the worksheet can be signed.
   */
  decision: EditorialCaseAuthoringDecision | null;
  note: string;
  /**
   * Required only for change/reject. Accept always uses the exact packet-bound
   * machineProjection and therefore cannot smuggle in an alternate value.
   */
  finalValue?: unknown;
};

export type EditorialCaseHumanReviewWorksheet = {
  schemaVersion: typeof EDITORIAL_CASE_HUMAN_REVIEW_WORKSHEET_SCHEMA;
  reviewStatus: "incomplete" | "completed";
  packetId: string;
  packetDigestSha256: string;
  manifestId: string;
  reviewer: {
    key: string;
    name: string;
    signingKeyId: string;
  };
  confirmedAt: string;
  checklist: EditorialCaseHumanReviewWorksheetChecklistItem[];
};

export type SignEditorialCaseHumanReviewWorksheetInput = {
  packet: unknown;
  worksheet: unknown;
  privateKey: HumanReviewPrivateKey;
  trustedReviewerKeys: readonly TrustedHumanReviewKey[];
};

export type EditorialCaseAuthoringFinalized = {
  status: "dev_case_finalized_global_manifest_incomplete";
  case: EditorialCase;
  caseDigestSha256: string;
  manifest: EditorialCasesManifest;
  manifestDigestSha256: string;
  packetDigestSha256: string;
  reviewDigestSha256: string;
  reviewer: {
    key: string;
    name: string;
    confirmedAt: string;
  };
  /**
   * A single Dev case cannot satisfy the existing global manifest requirement
   * for dev/holdout/stress. These are the only validator errors intentionally
   * retained for the caller that later merges several finalized cases.
   */
  pendingGlobalValidation: EditorialCaseAuthoringIssue[];
  validationWarnings: EditorialCaseAuthoringIssue[];
};

export type BuildEditorialCaseAuthoringPacketInput = {
  candidatePool: unknown;
  selection: unknown;
  mediaDigestMap: unknown;
  /**
   * Out-of-band frozen authorization. Callers must load this independently
   * from candidatePool/selection/mediaDigestMap.
   */
  frozenSelection: unknown;
  /**
   * Out-of-band pin for the complete canonical frozenSelection document.
   * The frozenSelection document cannot select or recompute its own trust root.
   */
  expectedFrozenSelectionDigestSha256: string;
  datasetId: string;
  group: string;
  createdAt: string;
  resolveSource: EditorialCaseAuthoringSourceResolver;
};

export type EditorialCaseAuthoringFrozenSelection = {
  version: 1;
  trustedCandidatePoolSelectionDigestSha256: string;
  trustedMediaDigestMapDigestSha256: string;
  allowedDevGroups: Array<{
    group: string;
    allowedDevMaterialKeys: string[];
  }>;
};

type JsonRecord = Record<string, unknown>;

type CandidatePoolEntry = {
  split: "dev" | "holdout";
  group: string;
  materialKey: string;
  file: string;
  durationSec: number;
  sizeBytes: number;
  width: number;
  height: number;
  fps: number;
  codec: string;
  bitDepth: number;
  audioChannels: number;
  storageClass: string;
  frameReviewed: boolean;
  reviewStatus: "machine_assisted_draft" | "sealed_holdout";
  machineEventName: string | null;
  machineStoryRoles: string[];
  machineRanges: EditorialCaseAuthoringMachineRange[];
};

type MediaDigestEntry = {
  materialKey: string;
  file: string;
  sizeBytes: number;
  sha256: string;
};

type DevMachineEventDraft = {
  group: string;
  eventName: string;
  materials: string[];
};

type ParsedAuthoringSelection = {
  selectionDigestSha256: string;
  mediaDigestMapSha256: string;
  selectedGroup: DevMachineEventDraft;
  selectedCandidates: CandidatePoolEntry[];
  mediaByMaterialKey: Map<string, MediaDigestEntry>;
};

type ParsedFrozenSelection = EditorialCaseAuthoringFrozenSelection & {
  selectedGroup: {
    group: string;
    allowedDevMaterialKeys: string[];
  };
};

const SHA256_PATTERN = /^[a-f0-9]{64}$/;
const IDENTIFIER_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const HOLDOUT_PATTERN = /holdout/i;

const CANDIDATE_KEYS = [
  "split",
  "group",
  "materialKey",
  "file",
  "durationSec",
  "sizeBytes",
  "width",
  "height",
  "fps",
  "codec",
  "bitDepth",
  "audioChannels",
  "storageClass",
  "frameReviewed",
  "reviewStatus",
  "machineEventName",
  "machineStoryRoles",
  "machineRanges",
] as const;

const MEDIA_DIGEST_KEYS = [
  "materialKey",
  "file",
  "sizeBytes",
  "sha256",
] as const;

const SELECTION_KEYS = [
  "schemaVersion",
  "status",
  "createdAt",
  "selectionDigestSha256",
  "digestScope",
  "mediaDigestMapSha256",
  "mediaDigestScope",
  "roots",
  "counts",
  "workload",
  "devMachineEventDrafts",
  "holdoutPolicy",
  "reviewState",
  "limitations",
] as const;

const DEV_GROUP_KEYS = ["group", "eventName", "materials"] as const;
const FROZEN_SELECTION_KEYS = [
  "version",
  "trustedCandidatePoolSelectionDigestSha256",
  "trustedMediaDigestMapDigestSha256",
  "allowedDevGroups",
] as const;
const FROZEN_DEV_GROUP_KEYS = [
  "group",
  "allowedDevMaterialKeys",
] as const;
const SOURCE_KEYS = [
  "materialKey",
  "file",
  "sha256",
  "sizeBytes",
  "ffprobe",
] as const;
const FFPROBE_KEYS = [
  "documentDigestSha256",
  "durationSec",
  "width",
  "height",
  "fps",
  "codec",
  "bitDepth",
  "audioChannels",
] as const;
const MACHINE_RANGE_KEYS = [
  "id",
  "startSec",
  "endSec",
  "description",
] as const;

const PACKET_KEYS = [
  "version",
  "packetId",
  "datasetId",
  "group",
  "reviewStatus",
  "frozenSelectionDigestSha256",
  "candidatePoolSelectionDigestSha256",
  "mediaDigestMapSha256",
  "materialKeys",
  "materials",
  "machineSuggestions",
  "unresolvedChecklist",
  "createdAt",
  "packetDigestSha256",
] as const;
const PACKET_MATERIAL_KEYS = [
  "materialKey",
  "file",
  "durationSec",
  "sizeBytes",
  "sha256",
  "ffprobe",
  "sourceIdentityDigestSha256",
  "machineSuggestions",
] as const;
const PACKET_MACHINE_SUGGESTION_KEYS = [
  "eventName",
  "storyRoles",
  "ranges",
] as const;
const PACKET_ROOT_SUGGESTION_KEYS = [
  "eventName",
  "materialStoryRoles",
  "ranges",
] as const;
const PACKET_STORY_ROLE_KEYS = ["materialKey", "storyRoles"] as const;
const PACKET_RANGE_KEYS = [
  "materialKey",
  "id",
  "startSec",
  "endSec",
  "description",
] as const;
const CHECKLIST_KEYS = [
  "id",
  "kind",
  "required",
  "status",
  "machineSuggestionProjection",
  "machineSuggestionProjectionDigestSha256",
  "materialKey",
  "beat",
] as const;

const REVIEW_KEYS = [
  "version",
  "packetDigestSha256",
  "manifestId",
  "reviewer",
  "confirmedAt",
  "decisions",
  "reviewDigestSha256",
  "signature",
] as const;
const REVIEWER_KEYS = ["key", "name"] as const;
const DECISION_KEYS = [
  "checklistId",
  "decision",
  "machineSuggestionProjectionDigestSha256",
  "value",
  "replacement",
  "note",
] as const;
const WORKSHEET_KEYS = [
  "schemaVersion",
  "reviewStatus",
  "packetId",
  "packetDigestSha256",
  "manifestId",
  "reviewer",
  "confirmedAt",
  "checklist",
] as const;
const WORKSHEET_REVIEWER_KEYS = [
  "key",
  "name",
  "signingKeyId",
] as const;
const WORKSHEET_CHECKLIST_KEYS = [
  "checklistId",
  "kind",
  "required",
  "machineProjectionDigestSha256",
  "machineProjection",
  "materialKey",
  "beat",
  "decision",
  "note",
  "finalValue",
] as const;
const SIGNATURE_KEYS = [
  "algorithm",
  "keyId",
  "signerRole",
  "valueBase64",
] as const;

const EVENT_BOUNDARY_VALUE_KEYS = [
  "caseId",
  "title",
  "eventKey",
  "materialKeys",
  "stressors",
  "humanReference",
] as const;
const HUMAN_REFERENCE_KEYS = [
  "summary",
  "notes",
  "frameAccurateReplicationRequired",
] as const;
const MATERIAL_VALUE_KEYS = [
  "materialKey",
  "ranges",
  "mustKeepRangeIds",
  "suggestedDeleteRangeIds",
] as const;
const EVIDENCE_RANGE_KEYS = [
  "id",
  "materialKey",
  "startSec",
  "endSec",
  "description",
] as const;
const STORY_BEAT_VALUE_KEYS = ["id", "role", "rangeIds", "summary"] as const;
const TECHNIQUES_VALUE_KEYS = ["available", "unavailable"] as const;
const NEGATIVE_VALUE_KEYS = ["setupPayoffPairs", "reversals"] as const;

function issue(
  errors: EditorialCaseAuthoringIssue[],
  code: string,
  message: string,
  path: string,
): void {
  errors.push({ code, message, path });
}

function isPlainRecord(value: unknown): value is JsonRecord {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function validateJsonValue(
  value: unknown,
  path: string,
  errors: EditorialCaseAuthoringIssue[],
  ancestors = new Set<object>(),
): void {
  if (value === null || typeof value === "string" || typeof value === "boolean") {
    return;
  }
  if (typeof value === "number") {
    if (!Number.isFinite(value)) {
      issue(errors, "NON_FINITE_NUMBER", "JSON 数字必须是有限值。", path);
    }
    return;
  }
  if (Array.isArray(value)) {
    if (ancestors.has(value)) {
      issue(errors, "CYCLIC_VALUE", "输入不能包含循环引用。", path);
      return;
    }
    const next = new Set(ancestors);
    next.add(value);
    for (let index = 0; index < value.length; index += 1) {
      if (!Object.prototype.hasOwnProperty.call(value, index)) {
        issue(
          errors,
          "SPARSE_ARRAY_FORBIDDEN",
          "JSON 数组不能包含空洞。",
          `${path}[${index}]`,
        );
        continue;
      }
      validateJsonValue(value[index], `${path}[${index}]`, errors, next);
    }
    return;
  }
  if (isPlainRecord(value)) {
    if (ancestors.has(value)) {
      issue(errors, "CYCLIC_VALUE", "输入不能包含循环引用。", path);
      return;
    }
    const next = new Set(ancestors);
    next.add(value);
    for (const [key, item] of Object.entries(value)) {
      if (item === undefined) {
        issue(
          errors,
          "UNDEFINED_VALUE",
          "输入不能包含 undefined。",
          `${path}.${key}`,
        );
      } else {
        validateJsonValue(item, `${path}.${key}`, errors, next);
      }
    }
    return;
  }
  issue(
    errors,
    "NON_JSON_VALUE",
    "输入只能包含普通 JSON 值。",
    path,
  );
}

function rejectUnknownKeys(
  record: JsonRecord,
  allowed: readonly string[],
  path: string,
  errors: EditorialCaseAuthoringIssue[],
): void {
  for (const key of Object.keys(record)) {
    if (!allowed.includes(key)) {
      issue(
        errors,
        "UNKNOWN_FIELD",
        `包含未知字段 ${key}。`,
        `${path}.${key}`,
      );
    }
  }
}

function requiredString(
  value: unknown,
  path: string,
  errors: EditorialCaseAuthoringIssue[],
): string {
  if (typeof value !== "string" || value.trim() !== value || !value) {
    issue(errors, "STRING_INVALID", "必须是非空且无首尾空白的字符串。", path);
    return "";
  }
  return value;
}

function identifier(
  value: unknown,
  path: string,
  errors: EditorialCaseAuthoringIssue[],
): string {
  const parsed = requiredString(value, path, errors);
  if (parsed && !IDENTIFIER_PATTERN.test(parsed)) {
    issue(
      errors,
      "IDENTIFIER_INVALID",
      "必须是长度不超过 128 的稳定标识符。",
      path,
    );
  }
  return parsed;
}

function sha256(
  value: unknown,
  path: string,
  errors: EditorialCaseAuthoringIssue[],
): string {
  const parsed = requiredString(value, path, errors).toLowerCase();
  if (parsed && !SHA256_PATTERN.test(parsed)) {
    issue(errors, "SHA256_INVALID", "必须是小写 SHA-256。", path);
  }
  if (typeof value === "string" && value !== value.toLowerCase()) {
    issue(errors, "SHA256_INVALID", "必须是小写 SHA-256。", path);
  }
  return parsed;
}

function positiveFinite(
  value: unknown,
  path: string,
  errors: EditorialCaseAuthoringIssue[],
): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
    issue(errors, "POSITIVE_NUMBER_INVALID", "必须是正有限数。", path);
    return 0;
  }
  return value;
}

function positiveSafeInteger(
  value: unknown,
  path: string,
  errors: EditorialCaseAuthoringIssue[],
): number {
  if (!Number.isSafeInteger(value) || Number(value) <= 0) {
    issue(errors, "POSITIVE_INTEGER_INVALID", "必须是正安全整数。", path);
    return 0;
  }
  return Number(value);
}

function canonicalIsoTimestamp(
  value: unknown,
  path: string,
  errors: EditorialCaseAuthoringIssue[],
): string {
  const parsed = requiredString(value, path, errors);
  if (!parsed) return "";
  const milliseconds = Date.parse(parsed);
  if (
    !Number.isFinite(milliseconds)
    || new Date(milliseconds).toISOString() !== parsed
  ) {
    issue(
      errors,
      "TIMESTAMP_INVALID",
      "必须是 canonical ISO 时间戳。",
      path,
    );
  }
  return parsed;
}

function stringArray(
  value: unknown,
  path: string,
  errors: EditorialCaseAuthoringIssue[],
  options: { nonEmpty?: boolean; unique?: boolean } = {},
): string[] {
  if (!Array.isArray(value)) {
    issue(errors, "STRING_ARRAY_INVALID", "必须是字符串数组。", path);
    return [];
  }
  const parsed = value.map((item, index) =>
    requiredString(item, `${path}[${index}]`, errors));
  if (options.nonEmpty && parsed.length === 0) {
    issue(errors, "STRING_ARRAY_EMPTY", "数组不能为空。", path);
  }
  if (
    options.unique
    && new Set(parsed).size !== parsed.length
  ) {
    issue(errors, "DUPLICATE_VALUE", "数组不能包含重复值。", path);
  }
  return parsed;
}

function digestCanonical(value: unknown): string {
  return createHash("sha256")
    .update(canonicalEditorialCasesJson(value), "utf8")
    .digest("hex");
}

export function digestEditorialCaseAuthoringFrozenSelection(
  value: unknown,
): string {
  return digestCanonical(value);
}

function canonicalRoundTrip(
  value: unknown,
  path: string,
  errors: EditorialCaseAuthoringIssue[],
): string | undefined {
  const validationErrors: EditorialCaseAuthoringIssue[] = [];
  validateJsonValue(value, path, validationErrors);
  if (validationErrors.length > 0) {
    errors.push(...validationErrors);
    return undefined;
  }
  try {
    const canonical = canonicalEditorialCasesJson(value);
    const roundTripped = JSON.parse(canonical) as unknown;
    if (canonicalEditorialCasesJson(roundTripped) !== canonical) {
      issue(
        errors,
        "CANONICAL_ROUND_TRIP_MISMATCH",
        "值无法稳定完成 canonical JSON round-trip。",
        path,
      );
      return undefined;
    }
    return canonical;
  } catch (error) {
    issue(
      errors,
      "CANONICALIZATION_FAILED",
      error instanceof Error ? error.message : String(error),
      path,
    );
    return undefined;
  }
}

function canonicalEquals(left: unknown, right: unknown): boolean {
  return canonicalEditorialCasesJson(left)
    === canonicalEditorialCasesJson(right);
}

function packetPayload(
  packet: EditorialCaseAuthoringPacket,
): EditorialCaseAuthoringPacketPayload {
  const { packetDigestSha256: _digest, ...payload } = packet;
  return payload;
}

function reviewPayload(
  review: EditorialCaseHumanReview,
): EditorialCaseHumanReviewPayload {
  const {
    reviewDigestSha256: _digest,
    signature: _signature,
    ...payload
  } = review;
  return payload;
}

export function digestEditorialCaseAuthoringPacket(
  packet: EditorialCaseAuthoringPacket | EditorialCaseAuthoringPacketPayload,
): string {
  return digestCanonical(
    "packetDigestSha256" in packet
      ? packetPayload(packet as EditorialCaseAuthoringPacket)
      : packet,
  );
}

export function digestEditorialCaseHumanReview(
  review: EditorialCaseHumanReview | EditorialCaseHumanReviewPayload,
): string {
  return digestCanonical(
    "reviewDigestSha256" in review
      ? reviewPayload(review as EditorialCaseHumanReview)
      : review,
  );
}

function parseReviewerSignature(
  value: unknown,
  path: string,
  errors: EditorialCaseAuthoringIssue[],
): HumanReviewSignature<"reviewer"> | undefined {
  if (!isPlainRecord(value)) {
    issue(
      errors,
      "HUMAN_REVIEW_SIGNATURE_MISSING",
      "human review 必须包含 reviewer Ed25519 signature。",
      path,
    );
    return undefined;
  }
  rejectUnknownKeys(value, SIGNATURE_KEYS, path, errors);
  if (value.algorithm !== "ed25519") {
    issue(
      errors,
      "HUMAN_REVIEW_SIGNATURE_ALGORITHM_INVALID",
      "signature.algorithm 必须为 ed25519。",
      `${path}.algorithm`,
    );
  }
  const keyId = identifier(value.keyId, `${path}.keyId`, errors);
  if (value.signerRole !== "reviewer") {
    issue(
      errors,
      "HUMAN_REVIEW_SIGNATURE_ROLE_INVALID",
      "authoring review 必须由 reviewer role 签名。",
      `${path}.signerRole`,
    );
  }
  const valueBase64 = requiredString(
    value.valueBase64,
    `${path}.valueBase64`,
    errors,
  );
  if (valueBase64) {
    try {
      const bytes = Buffer.from(valueBase64, "base64");
      if (bytes.length !== 64 || bytes.toString("base64") !== valueBase64) {
        issue(
          errors,
          "HUMAN_REVIEW_SIGNATURE_ENCODING_INVALID",
          "signature.valueBase64 必须是 canonical 64-byte Ed25519 signature。",
          `${path}.valueBase64`,
        );
      }
    } catch {
      issue(
        errors,
        "HUMAN_REVIEW_SIGNATURE_ENCODING_INVALID",
        "signature.valueBase64 无效。",
        `${path}.valueBase64`,
      );
    }
  }
  return value.algorithm === "ed25519"
      && value.signerRole === "reviewer"
      && keyId
      && valueBase64
    ? {
      algorithm: "ed25519",
      keyId,
      signerRole: "reviewer",
      valueBase64,
    }
    : undefined;
}

function parseMachineRanges(
  value: unknown,
  path: string,
  durationSec: number,
  errors: EditorialCaseAuthoringIssue[],
): EditorialCaseAuthoringMachineRange[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) {
    issue(errors, "MACHINE_RANGES_INVALID", "machineRanges 必须是数组。", path);
    return [];
  }
  const ids = new Set<string>();
  return value.flatMap((raw, index) => {
    const rangePath = `${path}[${index}]`;
    if (!isPlainRecord(raw)) {
      issue(errors, "MACHINE_RANGE_INVALID", "机器 range 必须是对象。", rangePath);
      return [];
    }
    rejectUnknownKeys(raw, MACHINE_RANGE_KEYS, rangePath, errors);
    const id = identifier(raw.id, `${rangePath}.id`, errors);
    const startSec = typeof raw.startSec === "number" && Number.isFinite(raw.startSec)
      ? raw.startSec
      : Number.NaN;
    const endSec = typeof raw.endSec === "number" && Number.isFinite(raw.endSec)
      ? raw.endSec
      : Number.NaN;
    if (
      !Number.isFinite(startSec)
      || !Number.isFinite(endSec)
      || startSec < 0
      || endSec <= startSec
      || endSec > durationSec
    ) {
      issue(
        errors,
        "MACHINE_RANGE_OUT_OF_BOUNDS",
        "机器 range 必须位于素材时长内且非空。",
        rangePath,
      );
    }
    const description = requiredString(
      raw.description,
      `${rangePath}.description`,
      errors,
    );
    if (id && ids.has(id)) {
      issue(errors, "DUPLICATE_MACHINE_RANGE", "机器 range ID 重复。", rangePath);
    }
    ids.add(id);
    return [{
      id,
      startSec,
      endSec,
      description,
    }];
  });
}

function parseCandidatePool(
  value: unknown,
  errors: EditorialCaseAuthoringIssue[],
): CandidatePoolEntry[] {
  validateJsonValue(value, "$.candidatePool", errors);
  if (!Array.isArray(value) || value.length === 0) {
    issue(
      errors,
      "CANDIDATE_POOL_INVALID",
      "candidate pool 必须是非空数组。",
      "$.candidatePool",
    );
    return [];
  }
  const materialKeys = new Set<string>();
  const entries: CandidatePoolEntry[] = [];
  value.forEach((raw, index) => {
    const path = `$.candidatePool[${index}]`;
    if (!isPlainRecord(raw)) {
      issue(errors, "CANDIDATE_INVALID", "candidate 必须是对象。", path);
      return;
    }
    rejectUnknownKeys(raw, CANDIDATE_KEYS, path, errors);
    const split = raw.split === "dev" || raw.split === "holdout"
      ? raw.split
      : undefined;
    if (!split) {
      issue(errors, "CANDIDATE_SPLIT_INVALID", "split 只能是 dev/holdout。", `${path}.split`);
    }
    const group = identifier(raw.group, `${path}.group`, errors);
    const materialKey = identifier(raw.materialKey, `${path}.materialKey`, errors);
    const file = requiredString(raw.file, `${path}.file`, errors);
    const durationSec = positiveFinite(
      raw.durationSec,
      `${path}.durationSec`,
      errors,
    );
    const sizeBytes = positiveSafeInteger(
      raw.sizeBytes,
      `${path}.sizeBytes`,
      errors,
    );
    const width = positiveSafeInteger(raw.width, `${path}.width`, errors);
    const height = positiveSafeInteger(raw.height, `${path}.height`, errors);
    const fps = positiveFinite(raw.fps, `${path}.fps`, errors);
    const codec = requiredString(raw.codec, `${path}.codec`, errors);
    const bitDepth = positiveSafeInteger(
      raw.bitDepth,
      `${path}.bitDepth`,
      errors,
    );
    const audioChannels = positiveSafeInteger(
      raw.audioChannels,
      `${path}.audioChannels`,
      errors,
    );
    const storageClass = requiredString(
      raw.storageClass,
      `${path}.storageClass`,
      errors,
    );
    if (typeof raw.frameReviewed !== "boolean") {
      issue(
        errors,
        "FRAME_REVIEWED_INVALID",
        "frameReviewed 必须是布尔值。",
        `${path}.frameReviewed`,
      );
    }
    const expectedStatus = split === "holdout"
      ? "sealed_holdout"
      : "machine_assisted_draft";
    if (raw.reviewStatus !== expectedStatus) {
      issue(
        errors,
        "REVIEW_STATUS_INVALID",
        `reviewStatus 必须是 ${expectedStatus}。`,
        `${path}.reviewStatus`,
      );
    }
    const machineEventName = raw.machineEventName === null
      ? null
      : requiredString(
        raw.machineEventName,
        `${path}.machineEventName`,
        errors,
      );
    const machineStoryRoles = stringArray(
      raw.machineStoryRoles,
      `${path}.machineStoryRoles`,
      errors,
      { unique: true },
    );
    if (
      split === "dev"
      && (!machineEventName || machineStoryRoles.length === 0)
    ) {
      issue(
        errors,
        "DEV_MACHINE_SUGGESTION_MISSING",
        "Dev candidate 必须显式包含机器事件名和 story roles。",
        path,
      );
    }
    if (
      split === "holdout"
      && (
        machineEventName !== null
        || machineStoryRoles.length > 0
        || raw.frameReviewed !== false
      )
    ) {
      issue(
        errors,
        "HOLDOUT_METADATA_EXPOSED",
        "sealed Holdout 不能包含机器语义建议或 frame review。",
        path,
      );
    }
    const machineRanges = parseMachineRanges(
      raw.machineRanges,
      `${path}.machineRanges`,
      durationSec,
      errors,
    );
    if (split === "holdout" && machineRanges.length > 0) {
      issue(
        errors,
        "HOLDOUT_METADATA_EXPOSED",
        "sealed Holdout 不能包含机器 ranges。",
        `${path}.machineRanges`,
      );
    }
    if (materialKey && materialKeys.has(materialKey)) {
      issue(
        errors,
        "DUPLICATE_MATERIAL",
        `materialKey ${materialKey} 重复。`,
        `${path}.materialKey`,
      );
    }
    materialKeys.add(materialKey);
    if (split) {
      entries.push({
        split,
        group,
        materialKey,
        file,
        durationSec,
        sizeBytes,
        width,
        height,
        fps,
        codec,
        bitDepth,
        audioChannels,
        storageClass,
        frameReviewed: raw.frameReviewed === true,
        reviewStatus: expectedStatus,
        machineEventName,
        machineStoryRoles,
        machineRanges,
      });
    }
  });
  return entries;
}

function parseMediaDigestMap(
  value: unknown,
  errors: EditorialCaseAuthoringIssue[],
): MediaDigestEntry[] {
  validateJsonValue(value, "$.mediaDigestMap", errors);
  if (!Array.isArray(value) || value.length === 0) {
    issue(
      errors,
      "MEDIA_DIGEST_MAP_INVALID",
      "media digest map 必须是非空数组。",
      "$.mediaDigestMap",
    );
    return [];
  }
  const keys = new Set<string>();
  return value.flatMap((raw, index) => {
    const path = `$.mediaDigestMap[${index}]`;
    if (!isPlainRecord(raw)) {
      issue(errors, "MEDIA_DIGEST_INVALID", "media digest 必须是对象。", path);
      return [];
    }
    rejectUnknownKeys(raw, MEDIA_DIGEST_KEYS, path, errors);
    const materialKey = identifier(raw.materialKey, `${path}.materialKey`, errors);
    const file = requiredString(raw.file, `${path}.file`, errors);
    const sizeBytes = positiveSafeInteger(
      raw.sizeBytes,
      `${path}.sizeBytes`,
      errors,
    );
    const digest = sha256(raw.sha256, `${path}.sha256`, errors);
    if (materialKey && keys.has(materialKey)) {
      issue(
        errors,
        "DUPLICATE_MEDIA_DIGEST",
        `media digest materialKey ${materialKey} 重复。`,
        `${path}.materialKey`,
      );
    }
    keys.add(materialKey);
    return [{ materialKey, file, sizeBytes, sha256: digest }];
  });
}

function parseFrozenSelection(
  value: unknown,
  group: string,
  errors: EditorialCaseAuthoringIssue[],
): ParsedFrozenSelection | undefined {
  validateJsonValue(value, "$.frozenSelection", errors);
  if (!isPlainRecord(value)) {
    issue(
      errors,
      "FROZEN_SELECTION_INVALID",
      "frozenSelection 必须是独立加载的对象。",
      "$.frozenSelection",
    );
    return undefined;
  }
  rejectUnknownKeys(
    value,
    FROZEN_SELECTION_KEYS,
    "$.frozenSelection",
    errors,
  );
  if (value.version !== 1) {
    issue(
      errors,
      "FROZEN_SELECTION_VERSION_INVALID",
      "frozenSelection version 必须为 1。",
      "$.frozenSelection.version",
    );
  }
  const trustedCandidatePoolSelectionDigestSha256 = sha256(
    value.trustedCandidatePoolSelectionDigestSha256,
    "$.frozenSelection.trustedCandidatePoolSelectionDigestSha256",
    errors,
  );
  const trustedMediaDigestMapDigestSha256 = sha256(
    value.trustedMediaDigestMapDigestSha256,
    "$.frozenSelection.trustedMediaDigestMapDigestSha256",
    errors,
  );
  if (
    !Array.isArray(value.allowedDevGroups)
    || value.allowedDevGroups.length === 0
  ) {
    issue(
      errors,
      "DEV_ALLOWLIST_INVALID",
      "allowedDevGroups 必须是非空数组。",
      "$.frozenSelection.allowedDevGroups",
    );
    return undefined;
  }
  const allowedDevGroups: EditorialCaseAuthoringFrozenSelection[
    "allowedDevGroups"
  ] = [];
  const seenGroups = new Set<string>();
  for (let index = 0; index < value.allowedDevGroups.length; index += 1) {
    const path = `$.frozenSelection.allowedDevGroups[${index}]`;
    if (!Object.prototype.hasOwnProperty.call(value.allowedDevGroups, index)) {
      issue(
        errors,
        "SPARSE_ARRAY_FORBIDDEN",
        "allowedDevGroups 不能包含空洞。",
        path,
      );
      continue;
    }
    const raw = value.allowedDevGroups[index];
    if (!isPlainRecord(raw)) {
      issue(errors, "DEV_ALLOWLIST_GROUP_INVALID", "Dev allowlist group 必须是对象。", path);
      continue;
    }
    rejectUnknownKeys(raw, FROZEN_DEV_GROUP_KEYS, path, errors);
    const parsedGroup = identifier(raw.group, `${path}.group`, errors);
    const allowedDevMaterialKeys = stringArray(
      raw.allowedDevMaterialKeys,
      `${path}.allowedDevMaterialKeys`,
      errors,
      { nonEmpty: true, unique: true },
    );
    if (
      HOLDOUT_PATTERN.test(parsedGroup)
      || allowedDevMaterialKeys.some((materialKey) =>
        HOLDOUT_PATTERN.test(materialKey))
    ) {
      issue(
        errors,
        "HOLDOUT_ALLOWLIST_FORBIDDEN",
        "冻结 Dev allowlist 不能包含带 Holdout 标记的 group/materialKey。",
        path,
      );
    }
    if (seenGroups.has(parsedGroup)) {
      issue(
        errors,
        "DUPLICATE_DEV_ALLOWLIST_GROUP",
        `冻结 Dev allowlist group ${parsedGroup} 重复。`,
        `${path}.group`,
      );
    }
    seenGroups.add(parsedGroup);
    allowedDevGroups.push({ group: parsedGroup, allowedDevMaterialKeys });
  }
  const selectedGroup = allowedDevGroups.find((entry) =>
    entry.group === group);
  if (!selectedGroup) {
    issue(
      errors,
      "DEV_GROUP_NOT_ALLOWLISTED",
      `group ${group || "(empty)"} 不在外置冻结 Dev allowlist 中。`,
      "$.group",
    );
    return undefined;
  }
  return {
    version: 1,
    trustedCandidatePoolSelectionDigestSha256,
    trustedMediaDigestMapDigestSha256,
    allowedDevGroups,
    selectedGroup,
  };
}

function inspectSelectionObjectShape(
  record: JsonRecord,
  candidateEntries: CandidatePoolEntry[],
  errors: EditorialCaseAuthoringIssue[],
): void {
  const roots = record.roots;
  if (!isPlainRecord(roots)) {
    issue(errors, "ROOTS_INVALID", "selection.roots 必须是对象。", "$.selection.roots");
  } else {
    rejectUnknownKeys(
      roots,
      ["wuchaoshan", "guozhuang", "dali"],
      "$.selection.roots",
      errors,
    );
    for (const [key, value] of Object.entries(roots)) {
      requiredString(value, `$.selection.roots.${key}`, errors);
    }
  }

  const counts = record.counts;
  if (!isPlainRecord(counts)) {
    issue(errors, "COUNTS_INVALID", "selection.counts 必须是对象。", "$.selection.counts");
  } else {
    rejectUnknownKeys(counts, ["dev", "holdout", "total"], "$.selection.counts", errors);
    const expected = {
      dev: candidateEntries.filter((entry) => entry.split === "dev").length,
      holdout: candidateEntries.filter((entry) => entry.split === "holdout").length,
      total: candidateEntries.length,
    };
    for (const key of ["dev", "holdout", "total"] as const) {
      if (!Number.isSafeInteger(counts[key]) || counts[key] !== expected[key]) {
        issue(
          errors,
          "COUNT_MISMATCH",
          `selection.counts.${key} 与 candidate pool 不一致。`,
          `$.selection.counts.${key}`,
        );
      }
    }
  }

  const workload = record.workload;
  if (!isPlainRecord(workload)) {
    issue(
      errors,
      "WORKLOAD_INVALID",
      "selection.workload 必须是对象。",
      "$.selection.workload",
    );
  } else {
    rejectUnknownKeys(
      workload,
      [
        "durationSecFromRoundedEntries",
        "totalBytes",
        "landscapeCount",
        "portraitCount",
        "decodeTier",
        "ioTier",
        "storageClass",
        "storageEvidence",
      ],
      "$.selection.workload",
      errors,
    );
    const duration = Number(candidateEntries.reduce(
      (sum, entry) => sum + entry.durationSec,
      0,
    ).toFixed(3));
    const bytes = candidateEntries.reduce(
      (sum, entry) => sum + entry.sizeBytes,
      0,
    );
    const landscape = candidateEntries.filter(
      (entry) => entry.width > entry.height,
    ).length;
    const portrait = candidateEntries.filter(
      (entry) => entry.height > entry.width,
    ).length;
    if (workload.durationSecFromRoundedEntries !== duration) {
      issue(
        errors,
        "WORKLOAD_MISMATCH",
        "selection 总时长与 candidate pool 不一致。",
        "$.selection.workload.durationSecFromRoundedEntries",
      );
    }
    if (workload.totalBytes !== bytes) {
      issue(
        errors,
        "WORKLOAD_MISMATCH",
        "selection 总字节与 candidate pool 不一致。",
        "$.selection.workload.totalBytes",
      );
    }
    if (
      workload.landscapeCount !== landscape
      || workload.portraitCount !== portrait
    ) {
      issue(
        errors,
        "WORKLOAD_MISMATCH",
        "selection 横竖屏计数与 candidate pool 不一致。",
        "$.selection.workload",
      );
    }
    requiredString(workload.decodeTier, "$.selection.workload.decodeTier", errors);
    requiredString(workload.ioTier, "$.selection.workload.ioTier", errors);
    requiredString(workload.storageClass, "$.selection.workload.storageClass", errors);
    requiredString(
      workload.storageEvidence,
      "$.selection.workload.storageEvidence",
      errors,
    );
  }

  const holdoutPolicy = record.holdoutPolicy;
  if (!isPlainRecord(holdoutPolicy)) {
    issue(
      errors,
      "HOLDOUT_POLICY_INVALID",
      "selection.holdoutPolicy 必须是对象。",
      "$.selection.holdoutPolicy",
    );
  } else {
    rejectUnknownKeys(
      holdoutPolicy,
      [
        "groups",
        "preservedFromSelectionVersion",
        "contentReviewed",
        "metadataReusedWithoutSourceRead",
        "allowedBeforeMilestone",
        "forbiddenBeforeMilestone",
      ],
      "$.selection.holdoutPolicy",
      errors,
    );
    stringArray(
      holdoutPolicy.groups,
      "$.selection.holdoutPolicy.groups",
      errors,
      { unique: true },
    );
    requiredString(
      holdoutPolicy.preservedFromSelectionVersion,
      "$.selection.holdoutPolicy.preservedFromSelectionVersion",
      errors,
    );
    if (
      holdoutPolicy.contentReviewed !== false
      || holdoutPolicy.metadataReusedWithoutSourceRead !== true
    ) {
      issue(
        errors,
        "HOLDOUT_POLICY_UNSAFE",
        "v2 Holdout 必须保持未 review 且只复用元数据。",
        "$.selection.holdoutPolicy",
      );
    }
    stringArray(
      holdoutPolicy.allowedBeforeMilestone,
      "$.selection.holdoutPolicy.allowedBeforeMilestone",
      errors,
    );
    stringArray(
      holdoutPolicy.forbiddenBeforeMilestone,
      "$.selection.holdoutPolicy.forbiddenBeforeMilestone",
      errors,
    );
  }

  const reviewState = record.reviewState;
  if (!isPlainRecord(reviewState)) {
    issue(
      errors,
      "REVIEW_STATE_INVALID",
      "selection.reviewState 必须是对象。",
      "$.selection.reviewState",
    );
  } else {
    rejectUnknownKeys(
      reviewState,
      [
        "semanticGroundTruthComplete",
        "audioListeningComplete",
        "humanEditorialCasesComplete",
      ],
      "$.selection.reviewState",
      errors,
    );
    if (
      reviewState.semanticGroundTruthComplete !== false
      || reviewState.audioListeningComplete !== false
      || reviewState.humanEditorialCasesComplete !== false
    ) {
      issue(
        errors,
        "MACHINE_DRAFT_FALSELY_FINAL",
        "machine-assisted candidate pool 不能宣称语义、听声或人工 Case 已完成。",
        "$.selection.reviewState",
      );
    }
  }
  stringArray(record.limitations, "$.selection.limitations", errors, {
    nonEmpty: true,
  });
}

function parseSelection(
  value: unknown,
  rawCandidatePool: unknown,
  rawMediaDigestMap: unknown,
  candidateEntries: CandidatePoolEntry[],
  mediaEntries: MediaDigestEntry[],
  group: string,
  errors: EditorialCaseAuthoringIssue[],
): ParsedAuthoringSelection | undefined {
  validateJsonValue(value, "$.selection", errors);
  if (!isPlainRecord(value)) {
    issue(errors, "SELECTION_INVALID", "selection 必须是对象。", "$.selection");
    return undefined;
  }
  rejectUnknownKeys(value, SELECTION_KEYS, "$.selection", errors);
  if (value.schemaVersion !== "clipiq.editorial-candidate-selection/v2") {
    issue(
      errors,
      "SELECTION_VERSION_INVALID",
      "selection schemaVersion 必须是 v2。",
      "$.selection.schemaVersion",
    );
  }
  if (value.status !== "machine_assisted_draft") {
    issue(
      errors,
      "SELECTION_STATUS_INVALID",
      "selection 必须明确是 machine_assisted_draft。",
      "$.selection.status",
    );
  }
  requiredString(value.createdAt, "$.selection.createdAt", errors);
  requiredString(value.digestScope, "$.selection.digestScope", errors);
  requiredString(value.mediaDigestScope, "$.selection.mediaDigestScope", errors);
  const recordedSelectionDigest = sha256(
    value.selectionDigestSha256,
    "$.selection.selectionDigestSha256",
    errors,
  );
  const recordedMediaDigest = sha256(
    value.mediaDigestMapSha256,
    "$.selection.mediaDigestMapSha256",
    errors,
  );
  let measuredSelectionDigest = "";
  let measuredMediaDigest = "";
  try {
    measuredSelectionDigest = createHash("sha256")
      .update(JSON.stringify(rawCandidatePool), "utf8")
      .digest("hex");
    const sortedMedia = [...(rawMediaDigestMap as unknown[])].sort(
      (left, right) => {
        const leftKey = isPlainRecord(left) ? String(left.materialKey || "") : "";
        const rightKey = isPlainRecord(right) ? String(right.materialKey || "") : "";
        return leftKey.localeCompare(rightKey);
      },
    );
    measuredMediaDigest = createHash("sha256")
      .update(JSON.stringify(sortedMedia), "utf8")
      .digest("hex");
  } catch (error) {
    issue(
      errors,
      "SELECTION_DIGEST_UNAVAILABLE",
      `无法计算 candidate pool digest：${
        error instanceof Error ? error.message : String(error)
      }`,
      "$.selection",
    );
  }
  if (
    recordedSelectionDigest
    && measuredSelectionDigest
    && recordedSelectionDigest !== measuredSelectionDigest
  ) {
    issue(
      errors,
      "SELECTION_DIGEST_MISMATCH",
      "candidate pool selection digest 不匹配。",
      "$.selection.selectionDigestSha256",
    );
  }
  if (
    recordedMediaDigest
    && measuredMediaDigest
    && recordedMediaDigest !== measuredMediaDigest
  ) {
    issue(
      errors,
      "MEDIA_DIGEST_MAP_MISMATCH",
      "media digest map digest 不匹配。",
      "$.selection.mediaDigestMapSha256",
    );
  }

  inspectSelectionObjectShape(value, candidateEntries, errors);

  if (!Array.isArray(value.devMachineEventDrafts)) {
    issue(
      errors,
      "DEV_GROUPS_INVALID",
      "devMachineEventDrafts 必须是数组。",
      "$.selection.devMachineEventDrafts",
    );
    return undefined;
  }
  const devGroups: DevMachineEventDraft[] = [];
  const groupIds = new Set<string>();
  value.devMachineEventDrafts.forEach((raw, index) => {
    const path = `$.selection.devMachineEventDrafts[${index}]`;
    if (!isPlainRecord(raw)) {
      issue(errors, "DEV_GROUP_INVALID", "Dev group 必须是对象。", path);
      return;
    }
    rejectUnknownKeys(raw, DEV_GROUP_KEYS, path, errors);
    const parsedGroup = identifier(raw.group, `${path}.group`, errors);
    const eventName = requiredString(raw.eventName, `${path}.eventName`, errors);
    const materials = stringArray(
      raw.materials,
      `${path}.materials`,
      errors,
      { nonEmpty: true, unique: true },
    );
    if (HOLDOUT_PATTERN.test(parsedGroup)) {
      issue(
        errors,
        "HOLDOUT_GROUP_FORBIDDEN",
        "devMachineEventDrafts 不能包含 Holdout group。",
        `${path}.group`,
      );
    }
    if (groupIds.has(parsedGroup)) {
      issue(errors, "DUPLICATE_DEV_GROUP", "Dev group 重复。", `${path}.group`);
    }
    groupIds.add(parsedGroup);
    devGroups.push({ group: parsedGroup, eventName, materials });
  });

  if (HOLDOUT_PATTERN.test(group)) {
    issue(
      errors,
      "HOLDOUT_GROUP_FORBIDDEN",
      "人工 Case authoring 只允许显式 Dev group。",
      "$.group",
    );
  }
  const selectedGroup = devGroups.find((item) => item.group === group);
  if (!selectedGroup) {
    issue(
      errors,
      "DEV_GROUP_NOT_DECLARED",
      `group ${group || "(empty)"} 不在显式 devMachineEventDrafts 中。`,
      "$.group",
    );
    return undefined;
  }

  const candidateByKey = new Map(
    candidateEntries.map((entry) => [entry.materialKey, entry]),
  );
  const selectedCandidates: CandidatePoolEntry[] = [];
  for (const [index, materialKey] of selectedGroup.materials.entries()) {
    const path = `$.selection.devMachineEventDrafts[${
      devGroups.indexOf(selectedGroup)
    }].materials[${index}]`;
    const candidate = candidateByKey.get(materialKey);
    if (!candidate) {
      issue(
        errors,
        "DEV_GROUP_MATERIAL_UNKNOWN",
        `Dev group 引用了未知 materialKey ${materialKey}。`,
        path,
      );
      continue;
    }
    if (
      candidate.split !== "dev"
      || candidate.reviewStatus !== "machine_assisted_draft"
      || candidate.group !== selectedGroup.group
      || HOLDOUT_PATTERN.test(candidate.group)
    ) {
      issue(
        errors,
        "HOLDOUT_MATERIAL_FORBIDDEN",
        `materialKey ${materialKey} 不是当前显式 Dev group 的 machine draft。`,
        path,
      );
      continue;
    }
    if (candidate.machineEventName !== selectedGroup.eventName) {
      issue(
        errors,
        "EVENT_NAME_MISMATCH",
        `materialKey ${materialKey} 的机器事件名与 group 不一致。`,
        path,
      );
    }
    selectedCandidates.push(candidate);
  }

  const mediaByMaterialKey = new Map(
    mediaEntries.map((entry) => [entry.materialKey, entry]),
  );
  if (mediaEntries.length !== candidateEntries.length) {
    issue(
      errors,
      "MEDIA_DIGEST_COVERAGE_MISMATCH",
      "media digest map 必须一一覆盖 candidate pool。",
      "$.mediaDigestMap",
    );
  }
  for (const candidate of candidateEntries) {
    const media = mediaByMaterialKey.get(candidate.materialKey);
    if (
      !media
      || media.file !== candidate.file
      || media.sizeBytes !== candidate.sizeBytes
    ) {
      issue(
        errors,
        "MEDIA_DIGEST_BINDING_MISMATCH",
        `materialKey ${candidate.materialKey} 的 media digest 绑定不一致。`,
        "$.mediaDigestMap",
      );
    }
  }
  return {
    selectionDigestSha256: recordedSelectionDigest,
    mediaDigestMapSha256: recordedMediaDigest,
    selectedGroup,
    selectedCandidates,
    mediaByMaterialKey,
  };
}

function inspectResolvedSource(
  value: unknown,
  candidate: CandidatePoolEntry,
  media: MediaDigestEntry,
  path: string,
  errors: EditorialCaseAuthoringIssue[],
): EditorialCaseAuthoringResolvedSource | undefined {
  validateJsonValue(value, path, errors);
  if (!isPlainRecord(value)) {
    issue(errors, "SOURCE_IDENTITY_INVALID", "source resolver 必须返回对象。", path);
    return undefined;
  }
  rejectUnknownKeys(value, SOURCE_KEYS, path, errors);
  const materialKey = identifier(value.materialKey, `${path}.materialKey`, errors);
  const file = requiredString(value.file, `${path}.file`, errors);
  const digest = sha256(value.sha256, `${path}.sha256`, errors);
  const sizeBytes = positiveSafeInteger(value.sizeBytes, `${path}.sizeBytes`, errors);
  if (
    materialKey !== candidate.materialKey
    || file !== candidate.file
    || digest !== media.sha256
    || sizeBytes !== media.sizeBytes
  ) {
    issue(
      errors,
      "SOURCE_IDENTITY_MISMATCH",
      "resolver 返回的 material/file/SHA/bytes 与冻结清单不一致。",
      path,
    );
  }
  if (!isPlainRecord(value.ffprobe)) {
    issue(errors, "FFPROBE_IDENTITY_INVALID", "ffprobe identity 必须是对象。", `${path}.ffprobe`);
    return undefined;
  }
  const ffprobe = value.ffprobe;
  rejectUnknownKeys(ffprobe, FFPROBE_KEYS, `${path}.ffprobe`, errors);
  const documentDigestSha256 = sha256(
    ffprobe.documentDigestSha256,
    `${path}.ffprobe.documentDigestSha256`,
    errors,
  );
  const durationSec = positiveFinite(
    ffprobe.durationSec,
    `${path}.ffprobe.durationSec`,
    errors,
  );
  const width = positiveSafeInteger(ffprobe.width, `${path}.ffprobe.width`, errors);
  const height = positiveSafeInteger(ffprobe.height, `${path}.ffprobe.height`, errors);
  const fps = positiveFinite(ffprobe.fps, `${path}.ffprobe.fps`, errors);
  const codec = requiredString(ffprobe.codec, `${path}.ffprobe.codec`, errors);
  const bitDepth = ffprobe.bitDepth === undefined
    ? undefined
    : positiveSafeInteger(ffprobe.bitDepth, `${path}.ffprobe.bitDepth`, errors);
  const audioChannels = ffprobe.audioChannels === undefined
    ? undefined
    : positiveSafeInteger(
      ffprobe.audioChannels,
      `${path}.ffprobe.audioChannels`,
      errors,
    );
  if (
    Math.abs(durationSec - candidate.durationSec) > 0.002
    || width !== candidate.width
    || height !== candidate.height
    || Math.abs(fps - candidate.fps) > 0.01
    || codec.toLowerCase() !== candidate.codec.toLowerCase()
    || bitDepth !== candidate.bitDepth
    || audioChannels !== candidate.audioChannels
  ) {
    issue(
      errors,
      "FFPROBE_IDENTITY_MISMATCH",
      "resolver FFprobe identity 与 candidate metadata 不一致。",
      `${path}.ffprobe`,
    );
  }
  return {
    materialKey,
    file,
    sha256: digest,
    sizeBytes,
    ffprobe: {
      documentDigestSha256,
      durationSec,
      width,
      height,
      fps,
      codec,
      ...(bitDepth === undefined ? {} : { bitDepth }),
      ...(audioChannels === undefined ? {} : { audioChannels }),
    },
  };
}

function checklistProjectionDigest(
  checklistId: string,
  machineSuggestionProjection: unknown | null,
): string {
  return digestCanonical({
    checklistId,
    machineSuggestionProjection,
  });
}

function checklistItem(
  input: Omit<
    EditorialCaseAuthoringChecklistItem,
    | "required"
    | "status"
    | "machineSuggestionProjectionDigestSha256"
  >,
): EditorialCaseAuthoringChecklistItem {
  return {
    ...input,
    required: true,
    status: "unresolved",
    machineSuggestionProjectionDigestSha256: checklistProjectionDigest(
      input.id,
      input.machineSuggestionProjection,
    ),
  };
}

function checklistFor(input: {
  materialKeys: readonly string[];
  materials: readonly EditorialCaseAuthoringPacketMaterial[];
  group: string;
  eventName: string;
}): EditorialCaseAuthoringChecklistItem[] {
  const eventProjection = {
    caseId: `machine-draft-${
      digestCanonical({
        group: input.group,
        materialKeys: input.materialKeys,
      }).slice(0, 16)
    }`,
    title: input.eventName,
    eventKey: input.group,
    materialKeys: [...input.materialKeys],
    stressors: [],
    humanReference: {
      summary: input.eventName,
      notes: ["机器辅助草稿，仅供具名人工确认。"],
      frameAccurateReplicationRequired: false,
    },
  };
  return [
    checklistItem({
      id: "event-boundary",
      kind: "event_boundary",
      machineSuggestionProjection: eventProjection,
    }),
    ...input.materials.map((material) =>
      checklistItem({
        id: `material:${material.materialKey}`,
        kind: "material" as const,
        materialKey: material.materialKey,
        // Machine ranges do not decide the mutually exclusive must-keep and
        // suggested-delete sets, so they are not a complete final-value
        // projection and cannot be accepted verbatim.
        machineSuggestionProjection: null,
      })),
    ...EDITORIAL_CASE_AUTHORING_BEATS.map((beat) =>
      checklistItem({
        id: `beat:${beat}`,
        kind: "story_beat" as const,
        beat,
        machineSuggestionProjection: null,
      })),
    checklistItem({
      id: "techniques",
      kind: "techniques",
      machineSuggestionProjection: null,
    }),
    checklistItem({
      id: "negative-examples",
      kind: "negative_examples",
      machineSuggestionProjection: null,
    }),
    checklistItem({
      id: "broll-pairs",
      kind: "broll_pairs",
      machineSuggestionProjection: null,
    }),
    checklistItem({
      id: "cut-points",
      kind: "cut_points",
      machineSuggestionProjection: null,
    }),
    checklistItem({
      id: "music-windows",
      kind: "music_windows",
      machineSuggestionProjection: null,
    }),
  ];
}

export async function buildEditorialCaseAuthoringPacket(
  input: BuildEditorialCaseAuthoringPacketInput,
): Promise<EditorialCaseAuthoringValidation<EditorialCaseAuthoringPacket>> {
  const errors: EditorialCaseAuthoringIssue[] = [];
  try {
    if (!isPlainRecord(input)) {
      return {
        valid: false,
        errors: [{
          code: "BUILD_INPUT_INVALID",
          message: "build input 必须是对象。",
          path: "$",
        }],
      };
    }
    rejectUnknownKeys(
      input,
      [
        "candidatePool",
        "selection",
        "mediaDigestMap",
        "frozenSelection",
        "expectedFrozenSelectionDigestSha256",
        "datasetId",
        "group",
        "createdAt",
        "resolveSource",
      ],
      "$",
      errors,
    );
    const datasetId = identifier(input.datasetId, "$.datasetId", errors);
    const group = identifier(input.group, "$.group", errors);
    const createdAt = canonicalIsoTimestamp(input.createdAt, "$.createdAt", errors);
    const expectedFrozenSelectionDigestSha256 = sha256(
      input.expectedFrozenSelectionDigestSha256,
      "$.expectedFrozenSelectionDigestSha256",
      errors,
    );
    if (typeof input.resolveSource !== "function") {
      issue(
        errors,
        "SOURCE_RESOLVER_INVALID",
        "resolveSource 必须是函数。",
        "$.resolveSource",
      );
    }
    const candidateEntries = parseCandidatePool(input.candidatePool, errors);
    const mediaEntries = parseMediaDigestMap(input.mediaDigestMap, errors);
    const frozenSelection = parseFrozenSelection(
      input.frozenSelection,
      group,
      errors,
    );
    let frozenSelectionDigestSha256 = "";
    try {
      frozenSelectionDigestSha256 =
        digestEditorialCaseAuthoringFrozenSelection(input.frozenSelection);
    } catch (error) {
      issue(
        errors,
        "FROZEN_SELECTION_NOT_CANONICAL",
        error instanceof Error ? error.message : String(error),
        "$.frozenSelection",
      );
    }
    if (
      expectedFrozenSelectionDigestSha256
      && frozenSelectionDigestSha256
      && expectedFrozenSelectionDigestSha256 !== frozenSelectionDigestSha256
    ) {
      issue(
        errors,
        "FROZEN_SELECTION_DIGEST_MISMATCH",
        "frozenSelection canonical digest 与外置冻结 digest 不一致。",
        "$.expectedFrozenSelectionDigestSha256",
      );
    }
    const selection = parseSelection(
      input.selection,
      input.candidatePool,
      input.mediaDigestMap,
      candidateEntries,
      mediaEntries,
      group,
      errors,
    );
    if (selection && frozenSelection) {
      if (
        selection.selectionDigestSha256
        !== frozenSelection.trustedCandidatePoolSelectionDigestSha256
      ) {
        issue(
          errors,
          "TRUSTED_SELECTION_DIGEST_MISMATCH",
          "candidate pool digest 与外置冻结选择证据不一致。",
          "$.frozenSelection.trustedCandidatePoolSelectionDigestSha256",
        );
      }
      if (
        selection.mediaDigestMapSha256
        !== frozenSelection.trustedMediaDigestMapDigestSha256
      ) {
        issue(
          errors,
          "TRUSTED_MEDIA_DIGEST_MISMATCH",
          "media digest map 与外置冻结选择证据不一致。",
          "$.frozenSelection.trustedMediaDigestMapDigestSha256",
        );
      }
      if (
        !canonicalEquals(
          selection.selectedGroup.materials,
          frozenSelection.selectedGroup.allowedDevMaterialKeys,
        )
      ) {
        issue(
          errors,
          "DEV_ALLOWLIST_MATERIALS_MISMATCH",
          "选择中的 Dev materialKeys 必须与外置冻结 group mapping 完全一致。",
          "$.frozenSelection.allowedDevGroups",
        );
      }
    }

    // This is the security boundary: no resolver, FFprobe, or source read can
    // happen before the complete group/material/split preflight succeeds.
    if (
      errors.length > 0
      || !selection
      || !frozenSelection
      || typeof input.resolveSource !== "function"
    ) {
      return { valid: false, errors };
    }

    const resolvedMaterials: EditorialCaseAuthoringPacketMaterial[] = [];
    for (const [index, candidate] of selection.selectedCandidates.entries()) {
      const media = selection.mediaByMaterialKey.get(candidate.materialKey);
      if (!media) {
        issue(
          errors,
          "MEDIA_DIGEST_MISSING",
          `materialKey ${candidate.materialKey} 缺少 media digest。`,
          "$.mediaDigestMap",
        );
        continue;
      }
      let rawResolved: unknown;
      try {
        rawResolved = await input.resolveSource({
          materialKey: candidate.materialKey,
          file: candidate.file,
          expectedSha256: media.sha256,
          expectedSizeBytes: media.sizeBytes,
        });
      } catch (error) {
        issue(
          errors,
          "SOURCE_RESOLUTION_FAILED",
          `source resolver 失败：${
            error instanceof Error ? error.message : String(error)
          }`,
          `$.resolvedSources[${index}]`,
        );
        continue;
      }
      const resolved = inspectResolvedSource(
        rawResolved,
        candidate,
        media,
        `$.resolvedSources[${index}]`,
        errors,
      );
      if (!resolved) continue;
      const sourceIdentityDigestSha256 = digestCanonical({
        materialKey: resolved.materialKey,
        file: resolved.file,
        sha256: resolved.sha256,
        sizeBytes: resolved.sizeBytes,
        ffprobe: resolved.ffprobe,
      });
      resolvedMaterials.push({
        materialKey: candidate.materialKey,
        file: candidate.file,
        durationSec: candidate.durationSec,
        sizeBytes: candidate.sizeBytes,
        sha256: media.sha256,
        ffprobe: resolved.ffprobe,
        sourceIdentityDigestSha256,
        machineSuggestions: {
          eventName: selection.selectedGroup.eventName,
          storyRoles: [...candidate.machineStoryRoles],
          ranges: candidate.machineRanges.map((range) => ({ ...range })),
        },
      });
    }
    if (errors.length > 0) return { valid: false, errors };

    const materialKeys = selection.selectedGroup.materials;
    const packetIdentity = digestCanonical({
      datasetId,
      group,
      selectionDigestSha256: selection.selectionDigestSha256,
      mediaDigestMapSha256: selection.mediaDigestMapSha256,
      frozenSelectionDigestSha256,
      materialKeys,
    });
    const payload: EditorialCaseAuthoringPacketPayload = {
      version: EDITORIAL_CASE_AUTHORING_PACKET_VERSION,
      packetId: `authoring-${packetIdentity.slice(0, 24)}`,
      datasetId,
      group,
      reviewStatus: "machine_assisted_draft",
      frozenSelectionDigestSha256,
      candidatePoolSelectionDigestSha256: selection.selectionDigestSha256,
      mediaDigestMapSha256: selection.mediaDigestMapSha256,
      materialKeys: [...materialKeys],
      materials: resolvedMaterials,
      machineSuggestions: {
        eventName: selection.selectedGroup.eventName,
        materialStoryRoles: resolvedMaterials.map((material) => ({
          materialKey: material.materialKey,
          storyRoles: [...material.machineSuggestions.storyRoles],
        })),
        ranges: resolvedMaterials.flatMap((material) =>
          material.machineSuggestions.ranges.map((range) => ({
            materialKey: material.materialKey,
            ...range,
          }))),
      },
      unresolvedChecklist: checklistFor({
        materialKeys,
        materials: resolvedMaterials,
        group,
        eventName: selection.selectedGroup.eventName,
      }),
      createdAt,
    };
    const packet: EditorialCaseAuthoringPacket = {
      ...payload,
      packetDigestSha256: digestEditorialCaseAuthoringPacket(payload),
    };
    const inspection = inspectEditorialCaseAuthoringPacket(packet);
    return inspection.valid
      ? { valid: true, value: inspection.value, errors: [] }
      : inspection;
  } catch (error) {
    issue(
      errors,
      "BUILD_FAILED_SAFELY",
      error instanceof Error ? error.message : String(error),
      "$",
    );
    return { valid: false, errors };
  }
}

function parsePacketFfprobe(
  value: unknown,
  path: string,
  errors: EditorialCaseAuthoringIssue[],
): EditorialCaseAuthoringFfprobeIdentity | undefined {
  if (!isPlainRecord(value)) {
    issue(errors, "FFPROBE_IDENTITY_INVALID", "ffprobe identity 必须是对象。", path);
    return undefined;
  }
  rejectUnknownKeys(value, FFPROBE_KEYS, path, errors);
  const documentDigestSha256 = sha256(
    value.documentDigestSha256,
    `${path}.documentDigestSha256`,
    errors,
  );
  const durationSec = positiveFinite(value.durationSec, `${path}.durationSec`, errors);
  const width = positiveSafeInteger(value.width, `${path}.width`, errors);
  const height = positiveSafeInteger(value.height, `${path}.height`, errors);
  const fps = positiveFinite(value.fps, `${path}.fps`, errors);
  const codec = requiredString(value.codec, `${path}.codec`, errors);
  const bitDepth = value.bitDepth === undefined
    ? undefined
    : positiveSafeInteger(value.bitDepth, `${path}.bitDepth`, errors);
  const audioChannels = value.audioChannels === undefined
    ? undefined
    : positiveSafeInteger(value.audioChannels, `${path}.audioChannels`, errors);
  return {
    documentDigestSha256,
    durationSec,
    width,
    height,
    fps,
    codec,
    ...(bitDepth === undefined ? {} : { bitDepth }),
    ...(audioChannels === undefined ? {} : { audioChannels }),
  };
}

export function inspectEditorialCaseAuthoringPacket(
  value: unknown,
): EditorialCaseAuthoringValidation<EditorialCaseAuthoringPacket> {
  const errors: EditorialCaseAuthoringIssue[] = [];
  try {
    validateJsonValue(value, "$", errors);
    if (!isPlainRecord(value)) {
      issue(errors, "PACKET_INVALID", "authoring packet 必须是对象。", "$");
      return { valid: false, errors };
    }
    rejectUnknownKeys(value, PACKET_KEYS, "$", errors);
    if (value.version !== EDITORIAL_CASE_AUTHORING_PACKET_VERSION) {
      issue(errors, "PACKET_VERSION_INVALID", "packet version 必须为 1。", "$.version");
    }
    const packetId = identifier(value.packetId, "$.packetId", errors);
    const datasetId = identifier(value.datasetId, "$.datasetId", errors);
    const group = identifier(value.group, "$.group", errors);
    if (HOLDOUT_PATTERN.test(group)) {
      issue(errors, "HOLDOUT_GROUP_FORBIDDEN", "packet 不能绑定 Holdout group。", "$.group");
    }
    if (value.reviewStatus !== "machine_assisted_draft") {
      issue(
        errors,
        "PACKET_STATUS_INVALID",
        "packet 只能是 machine_assisted_draft。",
        "$.reviewStatus",
      );
    }
    const frozenSelectionDigestSha256 = sha256(
      value.frozenSelectionDigestSha256,
      "$.frozenSelectionDigestSha256",
      errors,
    );
    const selectionDigest = sha256(
      value.candidatePoolSelectionDigestSha256,
      "$.candidatePoolSelectionDigestSha256",
      errors,
    );
    const mediaDigest = sha256(
      value.mediaDigestMapSha256,
      "$.mediaDigestMapSha256",
      errors,
    );
    const materialKeys = stringArray(value.materialKeys, "$.materialKeys", errors, {
      nonEmpty: true,
      unique: true,
    });
    const materials: EditorialCaseAuthoringPacketMaterial[] = [];
    if (!Array.isArray(value.materials)) {
      issue(errors, "PACKET_MATERIALS_INVALID", "materials 必须是数组。", "$.materials");
    } else {
      value.materials.forEach((raw, index) => {
        const path = `$.materials[${index}]`;
        if (!isPlainRecord(raw)) {
          issue(errors, "PACKET_MATERIAL_INVALID", "packet material 必须是对象。", path);
          return;
        }
        rejectUnknownKeys(raw, PACKET_MATERIAL_KEYS, path, errors);
        const materialKey = identifier(raw.materialKey, `${path}.materialKey`, errors);
        const file = requiredString(raw.file, `${path}.file`, errors);
        const durationSec = positiveFinite(raw.durationSec, `${path}.durationSec`, errors);
        const sizeBytes = positiveSafeInteger(raw.sizeBytes, `${path}.sizeBytes`, errors);
        const digest = sha256(raw.sha256, `${path}.sha256`, errors);
        const ffprobe = parsePacketFfprobe(raw.ffprobe, `${path}.ffprobe`, errors);
        const sourceIdentityDigestSha256 = sha256(
          raw.sourceIdentityDigestSha256,
          `${path}.sourceIdentityDigestSha256`,
          errors,
        );
        if (!isPlainRecord(raw.machineSuggestions)) {
          issue(
            errors,
            "MACHINE_SUGGESTIONS_INVALID",
            "machineSuggestions 必须是对象。",
            `${path}.machineSuggestions`,
          );
          return;
        }
        rejectUnknownKeys(
          raw.machineSuggestions,
          PACKET_MACHINE_SUGGESTION_KEYS,
          `${path}.machineSuggestions`,
          errors,
        );
        const eventName = requiredString(
          raw.machineSuggestions.eventName,
          `${path}.machineSuggestions.eventName`,
          errors,
        );
        const storyRoles = stringArray(
          raw.machineSuggestions.storyRoles,
          `${path}.machineSuggestions.storyRoles`,
          errors,
          { nonEmpty: true, unique: true },
        );
        const ranges = parseMachineRanges(
          raw.machineSuggestions.ranges,
          `${path}.machineSuggestions.ranges`,
          durationSec,
          errors,
        );
        if (ffprobe) {
          const measuredSourceDigest = digestCanonical({
            materialKey,
            file,
            sha256: digest,
            sizeBytes,
            ffprobe,
          });
          if (measuredSourceDigest !== sourceIdentityDigestSha256) {
            issue(
              errors,
              "SOURCE_IDENTITY_DIGEST_MISMATCH",
              "source identity digest 不匹配。",
              `${path}.sourceIdentityDigestSha256`,
            );
          }
          materials.push({
            materialKey,
            file,
            durationSec,
            sizeBytes,
            sha256: digest,
            ffprobe,
            sourceIdentityDigestSha256,
            machineSuggestions: { eventName, storyRoles, ranges },
          });
        }
      });
    }
    if (
      JSON.stringify(materials.map((material) => material.materialKey))
      !== JSON.stringify(materialKeys)
    ) {
      issue(
        errors,
        "PACKET_MATERIAL_ORDER_MISMATCH",
        "packet materials 必须按 materialKeys 完整排序。",
        "$.materials",
      );
    }

    let rootMachineSuggestions:
      | EditorialCaseAuthoringPacketPayload["machineSuggestions"]
      | undefined;
    if (!isPlainRecord(value.machineSuggestions)) {
      issue(
        errors,
        "MACHINE_SUGGESTIONS_INVALID",
        "packet machineSuggestions 必须是对象。",
        "$.machineSuggestions",
      );
    } else {
      rejectUnknownKeys(
        value.machineSuggestions,
        PACKET_ROOT_SUGGESTION_KEYS,
        "$.machineSuggestions",
        errors,
      );
      const eventName = requiredString(
        value.machineSuggestions.eventName,
        "$.machineSuggestions.eventName",
        errors,
      );
      if (
        materials.some((material) =>
          material.machineSuggestions.eventName !== eventName)
      ) {
        issue(
          errors,
          "MACHINE_EVENT_MISMATCH",
          "packet 内机器事件名不一致。",
          "$.machineSuggestions.eventName",
        );
      }
      const materialStoryRoles: EditorialCaseAuthoringPacketPayload[
        "machineSuggestions"
      ]["materialStoryRoles"] = [];
      if (!Array.isArray(value.machineSuggestions.materialStoryRoles)) {
        issue(
          errors,
          "MACHINE_STORY_ROLES_INVALID",
          "materialStoryRoles 必须是数组。",
          "$.machineSuggestions.materialStoryRoles",
        );
      } else {
        for (
          let index = 0;
          index < value.machineSuggestions.materialStoryRoles.length;
          index += 1
        ) {
          const path = `$.machineSuggestions.materialStoryRoles[${index}]`;
          if (
            !Object.prototype.hasOwnProperty.call(
              value.machineSuggestions.materialStoryRoles,
              index,
            )
          ) {
            issue(errors, "SPARSE_ARRAY_FORBIDDEN", "数组不能包含空洞。", path);
            continue;
          }
          const raw = value.machineSuggestions.materialStoryRoles[index];
          if (!isPlainRecord(raw)) {
            issue(errors, "MACHINE_STORY_ROLE_INVALID", "必须是对象。", path);
            continue;
          }
          rejectUnknownKeys(raw, PACKET_STORY_ROLE_KEYS, path, errors);
          const materialKey = identifier(
            raw.materialKey,
            `${path}.materialKey`,
            errors,
          );
          const storyRoles = stringArray(raw.storyRoles, `${path}.storyRoles`, errors, {
            nonEmpty: true,
            unique: true,
          });
          materialStoryRoles.push({ materialKey, storyRoles });
        }
      }
      const rootRanges: EditorialCaseAuthoringPacketPayload[
        "machineSuggestions"
      ]["ranges"] = [];
      if (!Array.isArray(value.machineSuggestions.ranges)) {
        issue(
          errors,
          "MACHINE_RANGES_INVALID",
          "packet machine ranges 必须是数组。",
          "$.machineSuggestions.ranges",
        );
      } else {
        for (
          let index = 0;
          index < value.machineSuggestions.ranges.length;
          index += 1
        ) {
          const path = `$.machineSuggestions.ranges[${index}]`;
          if (
            !Object.prototype.hasOwnProperty.call(
              value.machineSuggestions.ranges,
              index,
            )
          ) {
            issue(errors, "SPARSE_ARRAY_FORBIDDEN", "数组不能包含空洞。", path);
            continue;
          }
          const raw = value.machineSuggestions.ranges[index];
          if (!isPlainRecord(raw)) {
            issue(errors, "MACHINE_RANGE_INVALID", "必须是对象。", path);
            continue;
          }
          rejectUnknownKeys(raw, PACKET_RANGE_KEYS, path, errors);
          const materialKey = identifier(raw.materialKey, `${path}.materialKey`, errors);
          const material = materials.find((item) => item.materialKey === materialKey);
          const parsedRanges = parseMachineRanges(
            [{
              id: raw.id,
              startSec: raw.startSec,
              endSec: raw.endSec,
              description: raw.description,
            }],
            path,
            material?.durationSec || 0,
            errors,
          );
          rootRanges.push(...parsedRanges.map((range) => ({
            materialKey,
            ...range,
          })));
        }
      }
      rootMachineSuggestions = {
        eventName,
        materialStoryRoles,
        ranges: rootRanges,
      };
      const expectedRootMachineSuggestions: EditorialCaseAuthoringPacketPayload[
        "machineSuggestions"
      ] = {
        eventName: materials[0]?.machineSuggestions.eventName || eventName,
        materialStoryRoles: materials.map((material) => ({
          materialKey: material.materialKey,
          storyRoles: [...material.machineSuggestions.storyRoles],
        })),
        ranges: materials.flatMap((material) =>
          material.machineSuggestions.ranges.map((range) => ({
            materialKey: material.materialKey,
            ...range,
          }))),
      };
      if (
        !canonicalEquals(
          rootMachineSuggestions,
          expectedRootMachineSuggestions,
        )
      ) {
        issue(
          errors,
          "ROOT_MACHINE_SUGGESTIONS_MISMATCH",
          "根 machineSuggestions 必须与 materials 的机器建议投影完全一致。",
          "$.machineSuggestions",
        );
      }
    }

    const checklist: EditorialCaseAuthoringChecklistItem[] = [];
    if (!Array.isArray(value.unresolvedChecklist)) {
      issue(errors, "CHECKLIST_INVALID", "unresolvedChecklist 必须是数组。", "$.unresolvedChecklist");
    } else {
      const ids = new Set<string>();
      for (
        let index = 0;
        index < value.unresolvedChecklist.length;
        index += 1
      ) {
        const path = `$.unresolvedChecklist[${index}]`;
        if (!Object.prototype.hasOwnProperty.call(value.unresolvedChecklist, index)) {
          issue(errors, "SPARSE_ARRAY_FORBIDDEN", "数组不能包含空洞。", path);
          continue;
        }
        const raw = value.unresolvedChecklist[index];
        if (!isPlainRecord(raw)) {
          issue(errors, "CHECKLIST_ITEM_INVALID", "checklist item 必须是对象。", path);
          continue;
        }
        rejectUnknownKeys(raw, CHECKLIST_KEYS, path, errors);
        const id = identifier(raw.id, `${path}.id`, errors);
        if (ids.has(id)) {
          issue(errors, "DUPLICATE_CHECKLIST_ID", "checklist ID 重复。", `${path}.id`);
        }
        ids.add(id);
        const kinds: EditorialCaseAuthoringChecklistKind[] = [
          "event_boundary",
          "material",
          "story_beat",
          "techniques",
          "negative_examples",
          "broll_pairs",
          "cut_points",
          "music_windows",
        ];
        const kind = kinds.includes(
          raw.kind as EditorialCaseAuthoringChecklistKind,
        )
          ? raw.kind as EditorialCaseAuthoringChecklistKind
          : undefined;
        if (!kind) {
          issue(errors, "CHECKLIST_KIND_INVALID", "未知 checklist kind。", `${path}.kind`);
        }
        if (raw.required !== true || raw.status !== "unresolved") {
          issue(
            errors,
            "CHECKLIST_STATE_INVALID",
            "packet 正式字段必须保持 required/unresolved。",
            path,
          );
        }
        const materialKey = raw.materialKey === undefined
          ? undefined
          : identifier(raw.materialKey, `${path}.materialKey`, errors);
        const beat = raw.beat === undefined
          ? undefined
          : EDITORIAL_CASE_AUTHORING_BEATS.includes(
            raw.beat as EditorialCaseAuthoringBeat,
          )
            ? raw.beat as EditorialCaseAuthoringBeat
            : undefined;
        if (raw.beat !== undefined && !beat) {
          issue(errors, "CHECKLIST_BEAT_INVALID", "未知 beat。", `${path}.beat`);
        }
        if (!Object.prototype.hasOwnProperty.call(raw, "machineSuggestionProjection")) {
          issue(
            errors,
            "MACHINE_SUGGESTION_PROJECTION_MISSING",
            "每个 checklist 必须显式绑定 machineSuggestionProjection；无建议时为 null。",
            `${path}.machineSuggestionProjection`,
          );
        }
        const machineSuggestionProjection =
          Object.prototype.hasOwnProperty.call(raw, "machineSuggestionProjection")
            ? raw.machineSuggestionProjection
            : null;
        canonicalRoundTrip(
          machineSuggestionProjection,
          `${path}.machineSuggestionProjection`,
          errors,
        );
        const projectionDigest = sha256(
          raw.machineSuggestionProjectionDigestSha256,
          `${path}.machineSuggestionProjectionDigestSha256`,
          errors,
        );
        if (
          id
          && projectionDigest
          && projectionDigest
            !== checklistProjectionDigest(id, machineSuggestionProjection)
        ) {
          issue(
            errors,
            "MACHINE_SUGGESTION_PROJECTION_DIGEST_MISMATCH",
            "checklist 的机器建议投影 digest 不匹配。",
            `${path}.machineSuggestionProjectionDigestSha256`,
          );
        }
        if (kind) {
          checklist.push({
            id,
            kind,
            required: true,
            status: "unresolved",
            machineSuggestionProjection,
            machineSuggestionProjectionDigestSha256: projectionDigest,
            ...(materialKey ? { materialKey } : {}),
            ...(beat ? { beat } : {}),
          });
        }
      }
    }
    const expectedChecklist = checklistFor({
      materialKeys,
      materials,
      group,
      eventName: rootMachineSuggestions?.eventName || "",
    });
    if (canonicalEditorialCasesJson(checklist) !== canonicalEditorialCasesJson(expectedChecklist)) {
      issue(
        errors,
        "CHECKLIST_PROJECTION_MISMATCH",
        "packet checklist、顺序和机器建议投影必须与材料投影完全一致。",
        "$.unresolvedChecklist",
      );
    }
    const createdAt = canonicalIsoTimestamp(value.createdAt, "$.createdAt", errors);
    const recordedDigest = sha256(
      value.packetDigestSha256,
      "$.packetDigestSha256",
      errors,
    );
    if (errors.length === 0) {
      const measured = digestEditorialCaseAuthoringPacket(
        value as unknown as EditorialCaseAuthoringPacket,
      );
      if (measured !== recordedDigest) {
        issue(
          errors,
          "PACKET_DIGEST_MISMATCH",
          "packet digest 不匹配。",
          "$.packetDigestSha256",
        );
      }
    }
    return errors.length === 0
      ? {
        valid: true,
        value: {
          ...(value as unknown as EditorialCaseAuthoringPacket),
          packetId,
          datasetId,
          group,
          frozenSelectionDigestSha256,
          candidatePoolSelectionDigestSha256: selectionDigest,
          mediaDigestMapSha256: mediaDigest,
          materialKeys,
          materials,
          machineSuggestions: rootMachineSuggestions!,
          unresolvedChecklist: checklist,
          createdAt,
          packetDigestSha256: recordedDigest,
        },
        errors: [],
      }
      : { valid: false, errors };
  } catch (error) {
    issue(
      errors,
      "PACKET_INSPECTION_FAILED_SAFELY",
      error instanceof Error ? error.message : String(error),
      "$",
    );
    return { valid: false, errors };
  }
}

function cloneCanonicalJson(value: unknown): unknown {
  return JSON.parse(canonicalEditorialCasesJson(value)) as unknown;
}

/**
 * Builds a deliberately incomplete, reviewer-facing worksheet from one
 * already-frozen authoring packet. This function only inspects packet JSON; it
 * never resolves, enumerates, hashes, probes, or opens source media.
 */
export function buildEditorialCaseHumanReviewWorksheet(
  packetValue: unknown,
): EditorialCaseAuthoringValidation<EditorialCaseHumanReviewWorksheet> {
  const packetInspection = inspectEditorialCaseAuthoringPacket(packetValue);
  if (!packetInspection.valid) {
    return { valid: false, errors: packetInspection.errors };
  }
  const packet = packetInspection.value;
  return {
    valid: true,
    value: {
      schemaVersion: EDITORIAL_CASE_HUMAN_REVIEW_WORKSHEET_SCHEMA,
      reviewStatus: "incomplete",
      packetId: packet.packetId,
      packetDigestSha256: packet.packetDigestSha256,
      manifestId: "",
      reviewer: {
        key: "",
        name: "",
        signingKeyId: "",
      },
      confirmedAt: "",
      checklist: packet.unresolvedChecklist.map((item) => ({
        checklistId: item.id,
        kind: item.kind,
        required: true,
        machineProjectionDigestSha256:
          item.machineSuggestionProjectionDigestSha256,
        machineProjection: cloneCanonicalJson(
          item.machineSuggestionProjection,
        ),
        ...(item.materialKey ? { materialKey: item.materialKey } : {}),
        ...(item.beat ? { beat: item.beat } : {}),
        decision: null,
        note: "",
      })),
    },
    errors: [],
  };
}

export type EditorialCaseCompletedWorksheetReview = {
  payload: EditorialCaseHumanReviewPayload;
  signingKeyId: string;
};

function completedWorksheetReview(
  value: unknown,
  packet: EditorialCaseAuthoringPacket,
): EditorialCaseAuthoringValidation<EditorialCaseCompletedWorksheetReview> {
  const errors: EditorialCaseAuthoringIssue[] = [];
  validateJsonValue(value, "$.worksheet", errors);
  if (!isPlainRecord(value)) {
    issue(
      errors,
      "WORKSHEET_INVALID",
      "worksheet 必须是普通 JSON 对象。",
      "$.worksheet",
    );
    return { valid: false, errors };
  }
  rejectUnknownKeys(value, WORKSHEET_KEYS, "$.worksheet", errors);
  if (value.schemaVersion !== EDITORIAL_CASE_HUMAN_REVIEW_WORKSHEET_SCHEMA) {
    issue(
      errors,
      "WORKSHEET_VERSION_INVALID",
      `worksheet.schemaVersion 必须为 ${EDITORIAL_CASE_HUMAN_REVIEW_WORKSHEET_SCHEMA}。`,
      "$.worksheet.schemaVersion",
    );
  }
  if (value.reviewStatus !== "completed") {
    issue(
      errors,
      "WORKSHEET_INCOMPLETE",
      "worksheet.reviewStatus 必须由 reviewer 显式改为 completed。",
      "$.worksheet.reviewStatus",
    );
  }
  const packetId = identifier(
    value.packetId,
    "$.worksheet.packetId",
    errors,
  );
  if (packetId && packetId !== packet.packetId) {
    issue(
      errors,
      "WORKSHEET_PACKET_ID_MISMATCH",
      "worksheet.packetId 与 packet 不一致。",
      "$.worksheet.packetId",
    );
  }
  const packetDigestSha256 = sha256(
    value.packetDigestSha256,
    "$.worksheet.packetDigestSha256",
    errors,
  );
  if (
    packetDigestSha256
    && packetDigestSha256 !== packet.packetDigestSha256
  ) {
    issue(
      errors,
      "WORKSHEET_PACKET_DIGEST_MISMATCH",
      "worksheet 未绑定当前 packet digest。",
      "$.worksheet.packetDigestSha256",
    );
  }
  const manifestId = identifier(
    value.manifestId,
    "$.worksheet.manifestId",
    errors,
  );
  let reviewerKey = "";
  let reviewerName = "";
  let signingKeyId = "";
  if (!isPlainRecord(value.reviewer)) {
    issue(
      errors,
      "WORKSHEET_REVIEWER_INVALID",
      "worksheet.reviewer 必须是具名 reviewer 对象。",
      "$.worksheet.reviewer",
    );
  } else {
    rejectUnknownKeys(
      value.reviewer,
      WORKSHEET_REVIEWER_KEYS,
      "$.worksheet.reviewer",
      errors,
    );
    reviewerKey = identifier(
      value.reviewer.key,
      "$.worksheet.reviewer.key",
      errors,
    );
    reviewerName = requiredString(
      value.reviewer.name,
      "$.worksheet.reviewer.name",
      errors,
    );
    signingKeyId = identifier(
      value.reviewer.signingKeyId,
      "$.worksheet.reviewer.signingKeyId",
      errors,
    );
  }
  const confirmedAt = canonicalIsoTimestamp(
    value.confirmedAt,
    "$.worksheet.confirmedAt",
    errors,
  );
  if (
    confirmedAt
    && Date.parse(confirmedAt) < Date.parse(packet.createdAt)
  ) {
    issue(
      errors,
      "REVIEW_BEFORE_PACKET",
      "confirmedAt 不能早于 packet.createdAt。",
      "$.worksheet.confirmedAt",
    );
  }

  const packetChecklistById = new Map(
    packet.unresolvedChecklist.map((item) => [item.id, item]),
  );
  const worksheetById = new Map<string, JsonRecord>();
  if (!Array.isArray(value.checklist)) {
    issue(
      errors,
      "WORKSHEET_CHECKLIST_INVALID",
      "worksheet.checklist 必须是数组。",
      "$.worksheet.checklist",
    );
  } else {
    for (let index = 0; index < value.checklist.length; index += 1) {
      const itemPath = `$.worksheet.checklist[${index}]`;
      if (!Object.prototype.hasOwnProperty.call(value.checklist, index)) {
        issue(
          errors,
          "SPARSE_ARRAY_FORBIDDEN",
          "worksheet.checklist 不能包含空洞。",
          itemPath,
        );
        continue;
      }
      const raw = value.checklist[index];
      if (!isPlainRecord(raw)) {
        issue(
          errors,
          "WORKSHEET_CHECKLIST_ITEM_INVALID",
          "worksheet checklist item 必须是对象。",
          itemPath,
        );
        continue;
      }
      rejectUnknownKeys(raw, WORKSHEET_CHECKLIST_KEYS, itemPath, errors);
      const checklistId = identifier(
        raw.checklistId,
        `${itemPath}.checklistId`,
        errors,
      );
      const expected = packetChecklistById.get(checklistId);
      if (!expected) {
        issue(
          errors,
          "WORKSHEET_UNKNOWN_CHECKLIST",
          `worksheet 引用了未知 checklist ${checklistId}。`,
          `${itemPath}.checklistId`,
        );
      }
      if (worksheetById.has(checklistId)) {
        issue(
          errors,
          "WORKSHEET_DUPLICATE_CHECKLIST",
          `checklist ${checklistId} 在 worksheet 中重复。`,
          `${itemPath}.checklistId`,
        );
      } else if (checklistId) {
        worksheetById.set(checklistId, raw);
      }
      if (expected && raw.kind !== expected.kind) {
        issue(
          errors,
          "WORKSHEET_CHECKLIST_KIND_MISMATCH",
          "worksheet checklist kind 与 packet 不一致。",
          `${itemPath}.kind`,
        );
      }
      if (raw.required !== true) {
        issue(
          errors,
          "WORKSHEET_CHECKLIST_REQUIRED_MISMATCH",
          "packet 中的每个 checklist 都必须保留 required=true。",
          `${itemPath}.required`,
        );
      }
      const projectionDigest = sha256(
        raw.machineProjectionDigestSha256,
        `${itemPath}.machineProjectionDigestSha256`,
        errors,
      );
      if (
        expected
        && projectionDigest
        && projectionDigest
          !== expected.machineSuggestionProjectionDigestSha256
      ) {
        issue(
          errors,
          "WORKSHEET_PROJECTION_DIGEST_MISMATCH",
          "worksheet projection digest 与 packet 不一致。",
          `${itemPath}.machineProjectionDigestSha256`,
        );
      }
      const hasMachineProjection = Object.prototype.hasOwnProperty.call(
        raw,
        "machineProjection",
      );
      const machineProjectionCanonical = hasMachineProjection
        ? canonicalRoundTrip(
          raw.machineProjection,
          `${itemPath}.machineProjection`,
          errors,
        )
        : undefined;
      if (!hasMachineProjection) {
        issue(
          errors,
          "WORKSHEET_MACHINE_PROJECTION_MISSING",
          "worksheet 必须逐项保留 packet machineProjection。",
          `${itemPath}.machineProjection`,
        );
      } else if (
        expected
        && machineProjectionCanonical
          !== canonicalEditorialCasesJson(
            expected.machineSuggestionProjection,
          )
      ) {
        issue(
          errors,
          "WORKSHEET_MACHINE_PROJECTION_MISMATCH",
          "worksheet machineProjection 与 packet 不一致。",
          `${itemPath}.machineProjection`,
        );
      }
      const hasMaterialKey = Object.prototype.hasOwnProperty.call(
        raw,
        "materialKey",
      );
      if (
        expected
        && (
          hasMaterialKey !== (expected.materialKey !== undefined)
          || (
            hasMaterialKey
            && raw.materialKey !== expected.materialKey
          )
        )
      ) {
        issue(
          errors,
          "WORKSHEET_MATERIAL_BINDING_MISMATCH",
          "worksheet materialKey 与 packet checklist 不一致。",
          `${itemPath}.materialKey`,
        );
      }
      const hasBeat = Object.prototype.hasOwnProperty.call(raw, "beat");
      if (
        expected
        && (
          hasBeat !== (expected.beat !== undefined)
          || (hasBeat && raw.beat !== expected.beat)
        )
      ) {
        issue(
          errors,
          "WORKSHEET_BEAT_BINDING_MISMATCH",
          "worksheet beat 与 packet checklist 不一致。",
          `${itemPath}.beat`,
        );
      }
      const decision = EDITORIAL_CASE_AUTHORING_DECISIONS.includes(
        raw.decision as EditorialCaseAuthoringDecision,
      )
        ? raw.decision as EditorialCaseAuthoringDecision
        : undefined;
      if (!decision) {
        issue(
          errors,
          "WORKSHEET_DECISION_REQUIRED",
          "每个 checklist 必须恰好选择 accept、change 或 reject。",
          `${itemPath}.decision`,
        );
      }
      requiredString(raw.note, `${itemPath}.note`, errors);
      const hasFinalValue = Object.prototype.hasOwnProperty.call(
        raw,
        "finalValue",
      );
      if (decision === "accept" && hasFinalValue) {
        issue(
          errors,
          "WORKSHEET_ACCEPT_FINAL_VALUE_FORBIDDEN",
          "accept 直接使用 packet machineProjection，不能另带 finalValue。",
          `${itemPath}.finalValue`,
        );
      } else if (
        (decision === "change" || decision === "reject")
        && !hasFinalValue
      ) {
        issue(
          errors,
          "WORKSHEET_FINAL_VALUE_REQUIRED",
          "change/reject 必须显式填写完整 finalValue。",
          `${itemPath}.finalValue`,
        );
      }
    }
  }
  for (const checklistId of packetChecklistById.keys()) {
    if (!worksheetById.has(checklistId)) {
      issue(
        errors,
        "WORKSHEET_CHECKLIST_MISSING",
        `worksheet 缺少 checklist ${checklistId}。`,
        "$.worksheet.checklist",
      );
    }
  }
  if (errors.length > 0) return { valid: false, errors };

  const decisions: EditorialCaseHumanReviewDecision[] =
    packet.unresolvedChecklist.map((checklist) => {
      const raw = worksheetById.get(checklist.id)!;
      const decision = raw.decision as EditorialCaseAuthoringDecision;
      const note = raw.note as string;
      if (decision === "reject") {
        return {
          checklistId: checklist.id,
          decision,
          machineSuggestionProjectionDigestSha256:
            checklist.machineSuggestionProjectionDigestSha256,
          replacement: cloneCanonicalJson(raw.finalValue),
          note,
        };
      }
      return {
        checklistId: checklist.id,
        decision,
        machineSuggestionProjectionDigestSha256:
          checklist.machineSuggestionProjectionDigestSha256,
        value: cloneCanonicalJson(
          decision === "accept"
            ? checklist.machineSuggestionProjection
            : raw.finalValue,
        ),
        note,
      };
    });
  const payload: EditorialCaseHumanReviewPayload = {
    version: EDITORIAL_CASE_HUMAN_REVIEW_VERSION,
    packetDigestSha256: packet.packetDigestSha256,
    manifestId,
    reviewer: {
      key: reviewerKey,
      name: reviewerName,
    },
    confirmedAt,
    decisions,
  };
  /*
   * Reuse the complete existing review semantic validator before any caller
   * touches a real private key. inspectEditorialCaseHumanReview validates the
   * signature envelope structurally but does not perform trust verification,
   * so a fixed non-secret 64-byte placeholder is sufficient for this
   * inspection-only envelope and is never returned or written.
   */
  const reviewDigestSha256 = digestEditorialCaseHumanReview(payload);
  const semanticInspection = inspectEditorialCaseHumanReview({
    ...payload,
    reviewDigestSha256,
    signature: {
      algorithm: "ed25519",
      keyId: signingKeyId,
      signerRole: "reviewer",
      valueBase64: Buffer.alloc(64).toString("base64"),
    },
  }, packet);
  if (!semanticInspection.valid) {
    return { valid: false, errors: semanticInspection.errors };
  }
  return {
    valid: true,
    value: {
      payload,
      signingKeyId,
    },
    errors: [],
  };
}

export function inspectCompletedEditorialCaseHumanReviewWorksheet(
  packetValue: unknown,
  worksheetValue: unknown,
): EditorialCaseAuthoringValidation<EditorialCaseCompletedWorksheetReview> {
  const packetInspection = inspectEditorialCaseAuthoringPacket(packetValue);
  if (!packetInspection.valid) {
    return { valid: false, errors: packetInspection.errors };
  }
  return completedWorksheetReview(
    worksheetValue,
    packetInspection.value,
  );
}

export type EditorialCaseHumanReviewWorksheetPreflight = {
  case: EditorialCase;
  manifest: EditorialCasesManifest;
  pendingGlobalValidation: EditorialCaseAuthoringIssue[];
  validationWarnings: EditorialCaseAuthoringIssue[];
};

/**
 * Runs the same Case-level semantic compiler used by finalize before a real
 * reviewer key is touched. The temporary packet/allowlist/signature below are
 * private validation scaffolding only: every source identity, duration,
 * checklist projection and human value comes from the already-inspected
 * packet/worksheet, while external dataset event identity and final trust
 * authorization remain the responsibility of finalize.
 */
export function preflightEditorialCaseHumanReviewWorksheet(
  packetValue: unknown,
  worksheetValue: unknown,
): EditorialCaseAuthoringValidation<
  EditorialCaseHumanReviewWorksheetPreflight
> {
  const packetInspection = inspectEditorialCaseAuthoringPacket(packetValue);
  if (!packetInspection.valid) {
    return { valid: false, errors: packetInspection.errors };
  }
  const packet = packetInspection.value;
  const completed = inspectCompletedEditorialCaseHumanReviewWorksheet(
    packet,
    worksheetValue,
  );
  if (!completed.valid) {
    return { valid: false, errors: completed.errors };
  }
  try {
    const syntheticFrozenSelection = {
      version: 1,
      trustedCandidatePoolSelectionDigestSha256:
        packet.candidatePoolSelectionDigestSha256,
      trustedMediaDigestMapDigestSha256: packet.mediaDigestMapSha256,
      allowedDevGroups: [{
        group: packet.group,
        allowedDevMaterialKeys: [...packet.materialKeys],
      }],
    };
    const syntheticFrozenSelectionDigestSha256 =
      digestEditorialCaseAuthoringFrozenSelection(syntheticFrozenSelection);
    const {
      packetDigestSha256: _ignoredPacketDigest,
      ...packetPayload
    } = packet;
    const canonicalPacketPayload = cloneCanonicalJson(
      packetPayload,
    ) as EditorialCaseAuthoringPacketPayload;
    const syntheticPacketPayload = {
      ...canonicalPacketPayload,
      frozenSelectionDigestSha256:
        syntheticFrozenSelectionDigestSha256,
    } as EditorialCaseAuthoringPacketPayload;
    const syntheticPacket: EditorialCaseAuthoringPacket = {
      ...syntheticPacketPayload,
      packetDigestSha256:
        digestEditorialCaseAuthoringPacket(syntheticPacketPayload),
    };
    const decisionByChecklistId = new Map(
      completed.value.payload.decisions.map((decision) => [
        decision.checklistId,
        decision,
      ]),
    );
    const syntheticWorksheet: EditorialCaseHumanReviewWorksheet = {
      schemaVersion: EDITORIAL_CASE_HUMAN_REVIEW_WORKSHEET_SCHEMA,
      reviewStatus: "completed",
      packetId: syntheticPacket.packetId,
      packetDigestSha256: syntheticPacket.packetDigestSha256,
      manifestId: completed.value.payload.manifestId,
      reviewer: {
        key: completed.value.payload.reviewer.key,
        name: completed.value.payload.reviewer.name,
        signingKeyId: completed.value.signingKeyId,
      },
      confirmedAt: completed.value.payload.confirmedAt,
      checklist: syntheticPacket.unresolvedChecklist.map((item) => {
        const decision = decisionByChecklistId.get(item.id)!;
        const worksheetItem: EditorialCaseHumanReviewWorksheetChecklistItem = {
          checklistId: item.id,
          kind: item.kind,
          required: true,
          machineProjectionDigestSha256:
            item.machineSuggestionProjectionDigestSha256,
          machineProjection: cloneCanonicalJson(
            item.machineSuggestionProjection,
          ),
          ...(item.materialKey ? { materialKey: item.materialKey } : {}),
          ...(item.beat ? { beat: item.beat } : {}),
          decision: decision.decision,
          note: decision.note,
        };
        if (decision.decision === "change") {
          worksheetItem.finalValue = cloneCanonicalJson(decision.value);
        } else if (decision.decision === "reject") {
          worksheetItem.finalValue = cloneCanonicalJson(
            decision.replacement,
          );
        }
        return worksheetItem;
      }),
    };
    const syntheticCompleted =
      inspectCompletedEditorialCaseHumanReviewWorksheet(
        syntheticPacket,
        syntheticWorksheet,
      );
    if (!syntheticCompleted.valid) {
      return { valid: false, errors: syntheticCompleted.errors };
    }

    const keyPair = generateKeyPairSync("ed25519");
    const syntheticKeyId = "clipiq-review-preflight-ephemeral-v1";
    const payload = syntheticCompleted.value.payload;
    const reviewDigestSha256 = digestEditorialCaseHumanReview(payload);
    const signature = signHumanReviewDetachedDigest({
      domain: EDITORIAL_CASE_HUMAN_REVIEW_SIGNATURE_DOMAIN,
      digestSha256: reviewDigestSha256,
      keyId: syntheticKeyId,
      signerRole: "reviewer",
      privateKey: keyPair.privateKey,
    }) as HumanReviewSignature<"reviewer">;
    const syntheticReview: EditorialCaseHumanReview = {
      ...payload,
      reviewDigestSha256,
      signature,
    };
    const eventDecision = payload.decisions.find(
      (decision) => decision.checklistId === "event-boundary",
    );
    const eventValue = decisionFinalValue(eventDecision);
    const eventKey = isPlainRecord(eventValue)
      && typeof eventValue.eventKey === "string"
      ? eventValue.eventKey
      : packet.group;
    const syntheticDataset: VlogEvaluationDatasetManifest = {
      version: 1,
      id: packet.datasetId,
      materials: packet.materials.map((material) => ({
        key: material.materialKey,
        file: material.file,
        durationSec: material.ffprobe.durationSec,
        orientation: material.ffprobe.width >= material.ffprobe.height
          ? "landscape"
          : "portrait",
        eventKey,
        shotRoles: [],
        traits: [],
        identities: [],
        sha256: material.sha256,
      })),
    };
    const finalized = finalizeEditorialCaseAuthoring({
      packet: syntheticPacket,
      frozenSelection: syntheticFrozenSelection,
      expectedFrozenSelectionDigestSha256:
        syntheticFrozenSelectionDigestSha256,
      humanReview: syntheticReview,
      dataset: syntheticDataset,
      trustedReviewerKeys: [{
        keyId: syntheticKeyId,
        role: "reviewer",
        reviewerId: payload.reviewer.key,
        publicKey: keyPair.publicKey,
      }],
    });
    if (!finalized.valid) {
      return { valid: false, errors: finalized.errors };
    }
    return {
      valid: true,
      value: {
        case: finalized.value.case,
        manifest: finalized.value.manifest,
        pendingGlobalValidation:
          finalized.value.pendingGlobalValidation,
        validationWarnings: finalized.value.validationWarnings,
      },
      errors: [],
    };
  } catch (error) {
    return {
      valid: false,
      errors: [{
        code: "WORKSHEET_CASE_PREFLIGHT_FAILED_SAFELY",
        message: error instanceof Error ? error.message : String(error),
        path: "$.worksheet",
      }],
    };
  }
}

/**
 * Converts one completed worksheet into the existing signed human-review
 * artifact. The resulting signature is verified against an independently
 * supplied reviewer trust store before it is returned for publication.
 */
export function signEditorialCaseHumanReviewWorksheet(
  input: SignEditorialCaseHumanReviewWorksheetInput,
): EditorialCaseAuthoringValidation<EditorialCaseHumanReview> {
  const packetInspection = inspectEditorialCaseAuthoringPacket(
    input.packet,
  );
  if (!packetInspection.valid) {
    return { valid: false, errors: packetInspection.errors };
  }
  const completed = inspectCompletedEditorialCaseHumanReviewWorksheet(
    packetInspection.value,
    input.worksheet,
  );
  if (!completed.valid) {
    return { valid: false, errors: completed.errors };
  }
  const casePreflight = preflightEditorialCaseHumanReviewWorksheet(
    packetInspection.value,
    input.worksheet,
  );
  if (!casePreflight.valid) {
    return { valid: false, errors: casePreflight.errors };
  }
  const trustInspection = validateTrustedHumanReviewKeys(
    input.trustedReviewerKeys,
  );
  if (!trustInspection.valid) {
    return {
      valid: false,
      errors: trustInspection.errors.map((message, index) => ({
        code: "HUMAN_REVIEW_TRUST_INVALID",
        message,
        path: `$.trustedReviewerKeys[${index}]`,
      })),
    };
  }
  const payload = completed.value.payload;
  const reviewDigestSha256 = digestEditorialCaseHumanReview(payload);
  let signature: HumanReviewSignature<"reviewer">;
  try {
    signature = signHumanReviewDetachedDigest({
      domain: EDITORIAL_CASE_HUMAN_REVIEW_SIGNATURE_DOMAIN,
      digestSha256: reviewDigestSha256,
      keyId: completed.value.signingKeyId,
      signerRole: "reviewer",
      privateKey: input.privateKey,
    }) as HumanReviewSignature<"reviewer">;
  } catch {
    return {
      valid: false,
      errors: [{
        code: "HUMAN_REVIEW_SIGNING_FAILED",
        message: "无法使用指定 reviewer Ed25519 私钥签署 review。",
        path: "$.privateKey",
      }],
    };
  }
  const review: EditorialCaseHumanReview = {
    ...payload,
    reviewDigestSha256,
    signature,
  };
  const inspection = inspectEditorialCaseHumanReview(
    review,
    packetInspection.value,
  );
  if (!inspection.valid) return inspection;
  const verification = validateHumanReviewDetachedDigestSignature({
    domain: EDITORIAL_CASE_HUMAN_REVIEW_SIGNATURE_DOMAIN,
    digestSha256: reviewDigestSha256,
    signature,
    trustedKeys: trustInspection.value,
    requiredSignerRole: "reviewer",
    expectedReviewerId: payload.reviewer.key,
  });
  if (!verification.valid) {
    return {
      valid: false,
      errors: verification.errors.map((message, index) => ({
        code: "HUMAN_REVIEW_SIGNATURE_UNTRUSTED",
        message,
        path: index === 0
          ? "$.worksheet.reviewer"
          : `$.trustedReviewerKeys[${index - 1}]`,
      })),
    };
  }
  return { valid: true, value: inspection.value, errors: [] };
}

export function inspectEditorialCaseHumanReview(
  value: unknown,
  packetValue: unknown,
): EditorialCaseAuthoringValidation<EditorialCaseHumanReview> {
  const errors: EditorialCaseAuthoringIssue[] = [];
  try {
    const packetInspection = inspectEditorialCaseAuthoringPacket(packetValue);
    if (!packetInspection.valid) {
      return {
        valid: false,
        errors: packetInspection.errors.map((item) => ({
          ...item,
          path: `$.packet${item.path === "$" ? "" : item.path.slice(1)}`,
        })),
      };
    }
    const packet = packetInspection.value;
    validateJsonValue(value, "$.humanReview", errors);
    if (!isPlainRecord(value)) {
      issue(errors, "HUMAN_REVIEW_INVALID", "human review 必须是对象。", "$.humanReview");
      return { valid: false, errors };
    }
    rejectUnknownKeys(value, REVIEW_KEYS, "$.humanReview", errors);
    if (value.version !== EDITORIAL_CASE_HUMAN_REVIEW_VERSION) {
      issue(
        errors,
        "HUMAN_REVIEW_VERSION_INVALID",
        "human review version 必须为 1。",
        "$.humanReview.version",
      );
    }
    const packetDigest = sha256(
      value.packetDigestSha256,
      "$.humanReview.packetDigestSha256",
      errors,
    );
    if (packetDigest !== packet.packetDigestSha256) {
      issue(
        errors,
        "HUMAN_REVIEW_PACKET_MISMATCH",
        "human review 未绑定当前 packet。",
        "$.humanReview.packetDigestSha256",
      );
    }
    const manifestId = identifier(
      value.manifestId,
      "$.humanReview.manifestId",
      errors,
    );
    let reviewerKey = "";
    let reviewerName = "";
    if (!isPlainRecord(value.reviewer)) {
      issue(
        errors,
        "REVIEWER_INVALID",
        "reviewer 必须是具名对象。",
        "$.humanReview.reviewer",
      );
    } else {
      rejectUnknownKeys(value.reviewer, REVIEWER_KEYS, "$.humanReview.reviewer", errors);
      reviewerKey = identifier(
        value.reviewer.key,
        "$.humanReview.reviewer.key",
        errors,
      );
      reviewerName = requiredString(
        value.reviewer.name,
        "$.humanReview.reviewer.name",
        errors,
      );
    }
    const confirmedAt = canonicalIsoTimestamp(
      value.confirmedAt,
      "$.humanReview.confirmedAt",
      errors,
    );
    if (
      confirmedAt
      && Date.parse(confirmedAt) < Date.parse(packet.createdAt)
    ) {
      issue(
        errors,
        "REVIEW_BEFORE_PACKET",
        "confirmedAt 不能早于 packet.createdAt。",
        "$.humanReview.confirmedAt",
      );
    }
    const checklistById = new Map(
      packet.unresolvedChecklist.map((item) => [item.id, item]),
    );
    const checklistIds = new Set(checklistById.keys());
    const decisionIds = new Set<string>();
    const decisions: EditorialCaseHumanReviewDecision[] = [];
    if (!Array.isArray(value.decisions)) {
      issue(errors, "DECISIONS_INVALID", "decisions 必须是数组。", "$.humanReview.decisions");
    } else {
      for (let index = 0; index < value.decisions.length; index += 1) {
        const path = `$.humanReview.decisions[${index}]`;
        if (!Object.prototype.hasOwnProperty.call(value.decisions, index)) {
          issue(errors, "SPARSE_ARRAY_FORBIDDEN", "decisions 不能包含空洞。", path);
          continue;
        }
        const raw = value.decisions[index];
        if (!isPlainRecord(raw)) {
          issue(errors, "DECISION_INVALID", "decision 必须是对象。", path);
          continue;
        }
        rejectUnknownKeys(raw, DECISION_KEYS, path, errors);
        const checklistId = identifier(raw.checklistId, `${path}.checklistId`, errors);
        const checklist = checklistById.get(checklistId);
        if (!checklist) {
          issue(
            errors,
            "DECISION_UNKNOWN_CHECKLIST",
            `decision 引用了未知 checklist ${checklistId}。`,
            `${path}.checklistId`,
          );
        }
        if (decisionIds.has(checklistId)) {
          issue(
            errors,
            "DUPLICATE_DECISION",
            `checklist ${checklistId} 有重复决定。`,
            `${path}.checklistId`,
          );
        }
        decisionIds.add(checklistId);
        const decision = EDITORIAL_CASE_AUTHORING_DECISIONS.includes(
          raw.decision as EditorialCaseAuthoringDecision,
        )
          ? raw.decision as EditorialCaseAuthoringDecision
          : undefined;
        if (!decision) {
          issue(errors, "DECISION_TYPE_INVALID", "decision 类型无效。", `${path}.decision`);
        }
        const projectionDigest = sha256(
          raw.machineSuggestionProjectionDigestSha256,
          `${path}.machineSuggestionProjectionDigestSha256`,
          errors,
        );
        if (
          checklist
          && projectionDigest !== checklist.machineSuggestionProjectionDigestSha256
        ) {
          issue(
            errors,
            "DECISION_PROJECTION_BINDING_MISMATCH",
            "decision 必须绑定对应 checklist 的机器建议投影 digest。",
            `${path}.machineSuggestionProjectionDigestSha256`,
          );
        }
        const note = requiredString(raw.note, `${path}.note`, errors);
        const hasValue = Object.prototype.hasOwnProperty.call(raw, "value");
        const hasReplacement = Object.prototype.hasOwnProperty.call(
          raw,
          "replacement",
        );
        if (decision === "reject") {
          if (!hasReplacement || hasValue) {
            issue(
              errors,
              "REJECT_REPLACEMENT_REQUIRED",
              "reject 必须只提供显式 replacement，不能保留 value。",
              path,
            );
          }
        } else if (decision) {
          if (!hasValue || hasReplacement) {
            issue(
              errors,
              "EXPLICIT_DECISION_VALUE_MISSING",
              "accept/change 必须只提供显式 final value。",
              path,
            );
          }
        }
        const finalValue = decision === "reject"
          ? raw.replacement
          : raw.value;
        const finalCanonical = (
            (decision === "reject" && hasReplacement)
            || (decision !== "reject" && hasValue)
          )
          ? canonicalRoundTrip(finalValue, `${path}.${
            decision === "reject" ? "replacement" : "value"
          }`, errors)
          : undefined;
        const projectionCanonical = checklist
          ? canonicalEditorialCasesJson(
            checklist.machineSuggestionProjection,
          )
          : undefined;
        if (
          decision === "accept"
          && checklist?.machineSuggestionProjection === null
        ) {
          issue(
            errors,
            "ACCEPT_WITHOUT_MACHINE_SUGGESTION",
            "无完整机器建议的 checklist 不能 accept；只能 change 或 reject。",
            `${path}.decision`,
          );
        } else if (
          decision === "accept"
          && finalCanonical
          && projectionCanonical
          && finalCanonical !== projectionCanonical
        ) {
          issue(
            errors,
            "ACCEPT_VALUE_MISMATCH",
            "accept 的 final value 必须 canonical 等于机器建议投影。",
            `${path}.value`,
          );
        } else if (
          (decision === "change" || decision === "reject")
          && checklist?.machineSuggestionProjection !== null
          && finalCanonical
          && projectionCanonical
          && finalCanonical === projectionCanonical
        ) {
          issue(
            errors,
            decision === "change"
              ? "CHANGE_VALUE_UNCHANGED"
              : "REJECT_REPLACEMENT_REUSES_MACHINE_SUGGESTION",
            decision === "change"
              ? "change 的 final value 必须不同于机器建议投影。"
              : "reject 的 replacement 不得让机器建议进入 final。",
            decision === "reject" ? `${path}.replacement` : `${path}.value`,
          );
        }
        if (
          decision
          && projectionDigest
          && (
            (decision === "reject" && hasReplacement && !hasValue)
            || (decision !== "reject" && hasValue && !hasReplacement)
          )
        ) {
          decisions.push(decision === "reject"
            ? {
              checklistId,
              decision,
              machineSuggestionProjectionDigestSha256: projectionDigest,
              replacement: raw.replacement,
              note,
            }
            : {
              checklistId,
              decision,
              machineSuggestionProjectionDigestSha256: projectionDigest,
              value: raw.value,
              note,
            });
        }
      }
    }
    for (const checklistId of checklistIds) {
      if (!decisionIds.has(checklistId)) {
        issue(
          errors,
          "DECISION_MISSING",
          `缺少 checklist ${checklistId} 的人工决定。`,
          "$.humanReview.decisions",
        );
      }
    }
    const signature = parseReviewerSignature(
      value.signature,
      "$.humanReview.signature",
      errors,
    );
    const recordedReviewDigest = sha256(
      value.reviewDigestSha256,
      "$.humanReview.reviewDigestSha256",
      errors,
    );
    if (errors.length === 0) {
      const measured = digestEditorialCaseHumanReview(
        value as unknown as EditorialCaseHumanReview,
      );
      if (measured !== recordedReviewDigest) {
        issue(
          errors,
          "HUMAN_REVIEW_DIGEST_MISMATCH",
          "human review digest 不匹配。",
          "$.humanReview.reviewDigestSha256",
        );
      }
    }
    return errors.length === 0
      ? {
        valid: true,
        value: {
          ...(value as unknown as EditorialCaseHumanReview),
          manifestId,
          reviewer: {
            key: reviewerKey,
            name: reviewerName,
          },
          confirmedAt,
          decisions,
          reviewDigestSha256: recordedReviewDigest,
          signature: signature!,
        },
        errors: [],
      }
      : { valid: false, errors };
  } catch (error) {
    issue(
      errors,
      "HUMAN_REVIEW_INSPECTION_FAILED_SAFELY",
      error instanceof Error ? error.message : String(error),
      "$.humanReview",
    );
    return { valid: false, errors };
  }
}

function decisionFinalValue(
  decision: EditorialCaseHumanReviewDecision | undefined,
): unknown {
  return decision?.decision === "reject"
    ? decision.replacement
    : decision?.value;
}

function decisionValueRecord(
  decision: EditorialCaseHumanReviewDecision | undefined,
  allowedKeys: readonly string[],
  path: string,
  errors: EditorialCaseAuthoringIssue[],
): JsonRecord | undefined {
  const value = decisionFinalValue(decision);
  if (!decision || !isPlainRecord(value)) {
    issue(errors, "DECISION_VALUE_INVALID", "decision value 必须是对象。", path);
    return undefined;
  }
  rejectUnknownKeys(value, allowedKeys, path, errors);
  return value;
}

function expectedBeatRole(
  beat: EditorialCaseAuthoringBeat,
): EditorialStoryBeatAnnotation["role"] {
  return beat === "action" ? "attempt" : beat;
}

function parseExplicitRanges(
  raw: unknown,
  materialKey: string,
  durationSec: number,
  path: string,
  errors: EditorialCaseAuthoringIssue[],
): EditorialEvidenceRange[] {
  if (!Array.isArray(raw)) {
    issue(errors, "RANGES_INVALID", "ranges 必须是数组。", path);
    return [];
  }
  return raw.flatMap((value, index) => {
    const rangePath = `${path}[${index}]`;
    if (!isPlainRecord(value)) {
      issue(errors, "RANGE_INVALID", "range 必须是对象。", rangePath);
      return [];
    }
    rejectUnknownKeys(value, EVIDENCE_RANGE_KEYS, rangePath, errors);
    const id = identifier(value.id, `${rangePath}.id`, errors);
    const rangeMaterialKey = identifier(
      value.materialKey,
      `${rangePath}.materialKey`,
      errors,
    );
    const startSec = typeof value.startSec === "number" && Number.isFinite(value.startSec)
      ? value.startSec
      : Number.NaN;
    const endSec = typeof value.endSec === "number" && Number.isFinite(value.endSec)
      ? value.endSec
      : Number.NaN;
    if (
      rangeMaterialKey !== materialKey
      || !Number.isFinite(startSec)
      || !Number.isFinite(endSec)
      || startSec < 0
      || endSec <= startSec
      || endSec > durationSec
    ) {
      issue(
        errors,
        "SOURCE_RANGE_OUT_OF_BOUNDS",
        "人工 range 必须绑定当前素材且位于 FFprobe 时长内。",
        rangePath,
      );
    }
    const description = requiredString(
      value.description,
      `${rangePath}.description`,
      errors,
    );
    return [{
      id,
      materialKey: rangeMaterialKey,
      startSec,
      endSec,
      description,
    }];
  });
}

export type FinalizeEditorialCaseAuthoringInput = {
  packet: unknown;
  /**
   * The same independently loaded frozen authorization used during packet
   * construction. A packet cannot nominate its own Dev boundary.
   */
  frozenSelection: unknown;
  expectedFrozenSelectionDigestSha256: string;
  humanReview: unknown;
  dataset: unknown;
  /**
   * Supplied out-of-band. Human review artifacts never select their own trust
   * root.
   */
  trustedReviewerKeys: readonly TrustedHumanReviewKey[];
};

export function finalizeEditorialCaseAuthoring(
  input: FinalizeEditorialCaseAuthoringInput,
): EditorialCaseAuthoringValidation<EditorialCaseAuthoringFinalized> {
  const errors: EditorialCaseAuthoringIssue[] = [];
  try {
    if (!isPlainRecord(input)) {
      return {
        valid: false,
        errors: [{
          code: "FINALIZE_INPUT_INVALID",
          message: "finalize input 必须是对象。",
          path: "$",
        }],
      };
    }
    rejectUnknownKeys(
      input,
      [
        "packet",
        "frozenSelection",
        "expectedFrozenSelectionDigestSha256",
        "humanReview",
        "dataset",
        "trustedReviewerKeys",
      ],
      "$",
      errors,
    );
    const packetInspection = inspectEditorialCaseAuthoringPacket(input.packet);
    if (!packetInspection.valid) {
      errors.push(...packetInspection.errors.map((item) => ({
        ...item,
        path: `$.packet${item.path === "$" ? "" : item.path.slice(1)}`,
      })));
      return { valid: false, errors };
    }
    const packet = packetInspection.value;
    const expectedFrozenSelectionDigestSha256 = sha256(
      input.expectedFrozenSelectionDigestSha256,
      "$.expectedFrozenSelectionDigestSha256",
      errors,
    );
    const frozenSelection = parseFrozenSelection(
      input.frozenSelection,
      packet.group,
      errors,
    );
    let frozenSelectionDigestSha256 = "";
    try {
      frozenSelectionDigestSha256 =
        digestEditorialCaseAuthoringFrozenSelection(input.frozenSelection);
    } catch (error) {
      issue(
        errors,
        "FROZEN_SELECTION_NOT_CANONICAL",
        error instanceof Error ? error.message : String(error),
        "$.frozenSelection",
      );
    }
    if (
      expectedFrozenSelectionDigestSha256
      && frozenSelectionDigestSha256
      && expectedFrozenSelectionDigestSha256 !== frozenSelectionDigestSha256
    ) {
      issue(
        errors,
        "FROZEN_SELECTION_DIGEST_MISMATCH",
        "frozenSelection canonical digest 与外置冻结 digest 不一致。",
        "$.expectedFrozenSelectionDigestSha256",
      );
    }
    if (
      expectedFrozenSelectionDigestSha256
      && packet.frozenSelectionDigestSha256
        !== expectedFrozenSelectionDigestSha256
    ) {
      issue(
        errors,
        "PACKET_FROZEN_SELECTION_DIGEST_MISMATCH",
        "packet 未绑定当前外置冻结 Dev allowlist。",
        "$.packet.frozenSelectionDigestSha256",
      );
    }
    if (frozenSelection) {
      if (
        packet.candidatePoolSelectionDigestSha256
        !== frozenSelection.trustedCandidatePoolSelectionDigestSha256
      ) {
        issue(
          errors,
          "PACKET_TRUSTED_SELECTION_DIGEST_MISMATCH",
          "packet candidate selection digest 与冻结 Dev allowlist 不一致。",
          "$.packet.candidatePoolSelectionDigestSha256",
        );
      }
      if (
        packet.mediaDigestMapSha256
        !== frozenSelection.trustedMediaDigestMapDigestSha256
      ) {
        issue(
          errors,
          "PACKET_TRUSTED_MEDIA_DIGEST_MISMATCH",
          "packet media digest map 与冻结 Dev allowlist 不一致。",
          "$.packet.mediaDigestMapSha256",
        );
      }
      if (
        !canonicalEquals(
          packet.materialKeys,
          frozenSelection.selectedGroup.allowedDevMaterialKeys,
        )
      ) {
        issue(
          errors,
          "PACKET_DEV_ALLOWLIST_MATERIALS_MISMATCH",
          "packet materialKeys 必须与冻结 Dev group mapping 完全一致。",
          "$.packet.materialKeys",
        );
      }
    }
    // Frozen split authorization is checked before review signature parsing or
    // any dataset traversal. A valid reviewer signature cannot upgrade a
    // self-authored packet into an authorized Dev packet.
    if (errors.length > 0 || !frozenSelection) {
      return { valid: false, errors };
    }
    const reviewInspection = inspectEditorialCaseHumanReview(
      input.humanReview,
      packet,
    );
    if (!reviewInspection.valid) {
      return { valid: false, errors: reviewInspection.errors };
    }
    const review = reviewInspection.value;
    const signatureVerification =
      validateHumanReviewDetachedDigestSignature({
        domain: EDITORIAL_CASE_HUMAN_REVIEW_SIGNATURE_DOMAIN,
        digestSha256: review.reviewDigestSha256,
        signature: review.signature,
        trustedKeys: input.trustedReviewerKeys,
        requiredSignerRole: "reviewer",
        expectedReviewerId: review.reviewer.key,
      });
    if (!signatureVerification.valid) {
      signatureVerification.errors.forEach((message, index) => {
        issue(
          errors,
          "HUMAN_REVIEW_SIGNATURE_UNTRUSTED",
          message,
          index === 0
            ? "$.humanReview.signature"
            : `$.trustedReviewerKeys[${index - 1}]`,
        );
      });
      return { valid: false, errors };
    }
    validateJsonValue(input.dataset, "$.dataset", errors);
    if (!isPlainRecord(input.dataset)) {
      issue(errors, "DATASET_INVALID", "dataset 必须是对象。", "$.dataset");
      return { valid: false, errors };
    }
    if (input.dataset.id !== packet.datasetId) {
      issue(
        errors,
        "DATASET_ID_MISMATCH",
        "dataset.id 与 packet.datasetId 不一致。",
        "$.dataset.id",
      );
    }
    if (!Array.isArray(input.dataset.materials)) {
      issue(
        errors,
        "DATASET_MATERIALS_INVALID",
        "dataset.materials 必须是数组。",
        "$.dataset.materials",
      );
      return { valid: false, errors };
    }
    const datasetMaterials = new Map<string, JsonRecord>();
    input.dataset.materials.forEach((raw, index) => {
      if (!isPlainRecord(raw)) return;
      const key = typeof raw.key === "string" ? raw.key : "";
      if (datasetMaterials.has(key)) {
        issue(
          errors,
          "DUPLICATE_DATASET_MATERIAL",
          `dataset material ${key} 重复。`,
          `$.dataset.materials[${index}].key`,
        );
      }
      datasetMaterials.set(key, raw);
    });
    for (const packetMaterial of packet.materials) {
      const datasetMaterial = datasetMaterials.get(packetMaterial.materialKey);
      if (!datasetMaterial) {
        issue(
          errors,
          "DATASET_MATERIAL_MISSING",
          `dataset 缺少 ${packetMaterial.materialKey}。`,
          "$.dataset.materials",
        );
        continue;
      }
      if (
        typeof datasetMaterial.durationSec !== "number"
        || !Number.isFinite(datasetMaterial.durationSec)
        || Math.abs(datasetMaterial.durationSec - packetMaterial.ffprobe.durationSec)
          > 0.002
      ) {
        issue(
          errors,
          "DATASET_DURATION_MISMATCH",
          `dataset 素材 ${packetMaterial.materialKey} 时长与 packet FFprobe 不一致。`,
          "$.dataset.materials",
        );
      }
      if (
        datasetMaterial.sha256 !== undefined
        && datasetMaterial.sha256 !== packetMaterial.sha256
      ) {
        issue(
          errors,
          "DATASET_SHA_MISMATCH",
          `dataset 素材 ${packetMaterial.materialKey} SHA 与 packet 不一致。`,
          "$.dataset.materials",
        );
      }
    }
    if (errors.length > 0) return { valid: false, errors };

    const decisions = new Map(
      review.decisions.map((decision) => [decision.checklistId, decision]),
    );
    const eventValue = decisionValueRecord(
      decisions.get("event-boundary"),
      EVENT_BOUNDARY_VALUE_KEYS,
      "$.humanReview.decisions[event-boundary].value",
      errors,
    );
    let caseId = "";
    let title = "";
    let eventKey = "";
    let materialKeys: string[] = [];
    let stressors: EditorialCase["stressors"];
    let humanReference: EditorialCase["humanReference"] | undefined;
    if (eventValue) {
      caseId = identifier(
        eventValue.caseId,
        "$.humanReview.decisions[event-boundary].value.caseId",
        errors,
      );
      title = requiredString(
        eventValue.title,
        "$.humanReview.decisions[event-boundary].value.title",
        errors,
      );
      eventKey = identifier(
        eventValue.eventKey,
        "$.humanReview.decisions[event-boundary].value.eventKey",
        errors,
      );
      materialKeys = stringArray(
        eventValue.materialKeys,
        "$.humanReview.decisions[event-boundary].value.materialKeys",
        errors,
        { nonEmpty: true, unique: true },
      );
      if (JSON.stringify(materialKeys) !== JSON.stringify(packet.materialKeys)) {
        issue(
          errors,
          "EVENT_MATERIALS_MISMATCH",
          "人工事件边界必须显式覆盖 packet 的全部 Dev 素材并保持顺序。",
          "$.humanReview.decisions[event-boundary].value.materialKeys",
        );
      }
      if (eventValue.stressors !== undefined) {
        stressors = stringArray(
          eventValue.stressors,
          "$.humanReview.decisions[event-boundary].value.stressors",
          errors,
          { unique: true },
        ) as EditorialCase["stressors"];
      }
      if (!isPlainRecord(eventValue.humanReference)) {
        issue(
          errors,
          "HUMAN_REFERENCE_INVALID",
          "humanReference 必须是对象。",
          "$.humanReview.decisions[event-boundary].value.humanReference",
        );
      } else {
        rejectUnknownKeys(
          eventValue.humanReference,
          HUMAN_REFERENCE_KEYS,
          "$.humanReview.decisions[event-boundary].value.humanReference",
          errors,
        );
        const summary = requiredString(
          eventValue.humanReference.summary,
          "$.humanReview.decisions[event-boundary].value.humanReference.summary",
          errors,
        );
        const notes = stringArray(
          eventValue.humanReference.notes,
          "$.humanReview.decisions[event-boundary].value.humanReference.notes",
          errors,
          { nonEmpty: true },
        );
        if (eventValue.humanReference.frameAccurateReplicationRequired !== false) {
          issue(
            errors,
            "FRAME_ACCURATE_REFERENCE_FORBIDDEN",
            "humanReference 不能要求逐帧复刻。",
            "$.humanReview.decisions[event-boundary].value.humanReference.frameAccurateReplicationRequired",
          );
        }
        humanReference = {
          summary,
          notes,
          frameAccurateReplicationRequired: false,
        };
      }
    }

    const ranges: EditorialEvidenceRange[] = [];
    const mustKeepRangeIds: string[] = [];
    const suggestedDeleteRangeIds: string[] = [];
    for (const packetMaterial of packet.materials) {
      const checklistId = `material:${packetMaterial.materialKey}`;
      const value = decisionValueRecord(
        decisions.get(checklistId),
        MATERIAL_VALUE_KEYS,
        `$.humanReview.decisions[${checklistId}].value`,
        errors,
      );
      if (!value) continue;
      const materialKey = identifier(
        value.materialKey,
        `$.humanReview.decisions[${checklistId}].value.materialKey`,
        errors,
      );
      if (materialKey !== packetMaterial.materialKey) {
        issue(
          errors,
          "MATERIAL_DECISION_MISMATCH",
          "material decision 必须绑定对应 checklist 素材。",
          `$.humanReview.decisions[${checklistId}].value.materialKey`,
        );
      }
      ranges.push(...parseExplicitRanges(
        value.ranges,
        packetMaterial.materialKey,
        packetMaterial.ffprobe.durationSec,
        `$.humanReview.decisions[${checklistId}].value.ranges`,
        errors,
      ));
      mustKeepRangeIds.push(...stringArray(
        value.mustKeepRangeIds,
        `$.humanReview.decisions[${checklistId}].value.mustKeepRangeIds`,
        errors,
        { nonEmpty: true, unique: true },
      ));
      suggestedDeleteRangeIds.push(...stringArray(
        value.suggestedDeleteRangeIds,
        `$.humanReview.decisions[${checklistId}].value.suggestedDeleteRangeIds`,
        errors,
        { nonEmpty: true, unique: true },
      ));
    }
    const rangeIds = ranges.map((range) => range.id);
    if (new Set(rangeIds).size !== rangeIds.length) {
      issue(errors, "DUPLICATE_RANGE", "人工 range ID 不能重复。", "$.humanReview.decisions");
    }

    const storyBeats: EditorialStoryBeatAnnotation[] = [];
    for (const beat of EDITORIAL_CASE_AUTHORING_BEATS) {
      const checklistId = `beat:${beat}`;
      const value = decisionValueRecord(
        decisions.get(checklistId),
        STORY_BEAT_VALUE_KEYS,
        `$.humanReview.decisions[${checklistId}].value`,
        errors,
      );
      if (!value) continue;
      const role = requiredString(
        value.role,
        `$.humanReview.decisions[${checklistId}].value.role`,
        errors,
      );
      const expectedRole = expectedBeatRole(beat);
      if (role !== expectedRole) {
        issue(
          errors,
          "STORY_BEAT_ROLE_MISMATCH",
          `authoring beat ${beat} 必须显式输出现有 schema role ${expectedRole}。`,
          `$.humanReview.decisions[${checklistId}].value.role`,
        );
      }
      storyBeats.push({
        id: identifier(
          value.id,
          `$.humanReview.decisions[${checklistId}].value.id`,
          errors,
        ),
        role: expectedRole,
        rangeIds: stringArray(
          value.rangeIds,
          `$.humanReview.decisions[${checklistId}].value.rangeIds`,
          errors,
          { nonEmpty: true, unique: true },
        ),
        summary: requiredString(
          value.summary,
          `$.humanReview.decisions[${checklistId}].value.summary`,
          errors,
        ),
      });
    }

    const techniquesValue = decisionValueRecord(
      decisions.get("techniques"),
      TECHNIQUES_VALUE_KEYS,
      "$.humanReview.decisions[techniques].value",
      errors,
    );
    const negativeValue = decisionValueRecord(
      decisions.get("negative-examples"),
      NEGATIVE_VALUE_KEYS,
      "$.humanReview.decisions[negative-examples].value",
      errors,
    );
    const brollDecision = decisions.get("broll-pairs");
    const cutDecision = decisions.get("cut-points");
    const musicDecision = decisions.get("music-windows");
    const brollValue = decisionFinalValue(brollDecision);
    const cutValue = decisionFinalValue(cutDecision);
    const musicValue = decisionFinalValue(musicDecision);
    if (!Array.isArray(brollValue)) {
      issue(
        errors,
        "BROLL_DECISION_INVALID",
        "broll-pairs final value 必须是数组。",
        "$.humanReview.decisions[broll-pairs].value",
      );
    }
    if (!Array.isArray(cutValue)) {
      issue(
        errors,
        "CUT_POINT_DECISION_INVALID",
        "cut-points final value 必须是数组。",
        "$.humanReview.decisions[cut-points].value",
      );
    }
    if (!Array.isArray(musicValue)) {
      issue(
        errors,
        "MUSIC_WINDOW_DECISION_INVALID",
        "music-windows final value 必须是数组。",
        "$.humanReview.decisions[music-windows].value",
      );
    }
    if (
      !techniquesValue
      || !Array.isArray(techniquesValue.available)
      || !Array.isArray(techniquesValue.unavailable)
    ) {
      issue(
        errors,
        "TECHNIQUE_DECISION_INVALID",
        "techniques 必须显式包含 available/unavailable 数组。",
        "$.humanReview.decisions[techniques].value",
      );
    }
    if (
      !negativeValue
      || !Array.isArray(negativeValue.setupPayoffPairs)
      || !Array.isArray(negativeValue.reversals)
    ) {
      issue(
        errors,
        "NEGATIVE_DECISION_INVALID",
        "negative-examples 必须显式包含 setupPayoffPairs/reversals 数组。",
        "$.humanReview.decisions[negative-examples].value",
      );
    }
    if (errors.length > 0 || !humanReference) {
      return { valid: false, errors };
    }

    const editorialCase: EditorialCase = {
      id: caseId,
      title,
      split: "dev",
      eventKey,
      materialKeys,
      ...(stressors && stressors.length > 0 ? { stressors } : {}),
      ranges,
      mustKeepRangeIds,
      suggestedDeleteRangeIds,
      storyBeats,
      techniques: techniquesValue as unknown as EditorialCase["techniques"],
      setupPayoffPairs:
        negativeValue.setupPayoffPairs as EditorialCase["setupPayoffPairs"],
      reversals: negativeValue.reversals as EditorialCase["reversals"],
      brollPairs: brollValue as EditorialCase["brollPairs"],
      cutPoints: cutValue as EditorialCase["cutPoints"],
      musicWindows: musicValue as EditorialCase["musicWindows"],
      humanReference,
    };
    const manifest: EditorialCasesManifest = {
      version: 1,
      id: review.manifestId,
      datasetId: packet.datasetId,
      cases: [editorialCase],
    };
    const validation = validateEditorialCases(
      manifest,
      input.dataset as VlogEvaluationDatasetManifest,
    );
    const pendingGlobalValidation = validation.errors
      .filter((item) => item.code === "CASE_SPLIT_MISSING")
      .map((item) => ({
        code: item.code,
        message: item.message,
        path: item.path,
      }));
    const caseErrors = validation.errors.filter(
      (item) => item.code !== "CASE_SPLIT_MISSING",
    );
    if (caseErrors.length > 0) {
      return {
        valid: false,
        errors: caseErrors.map((item) => ({
          code: item.code,
          message: item.message,
          path: item.path,
        })),
      };
    }
    return {
      valid: true,
      value: {
        status: "dev_case_finalized_global_manifest_incomplete",
        case: editorialCase,
        caseDigestSha256: digestCanonical(editorialCase),
        manifest,
        manifestDigestSha256:
          validation.digest || digestEditorialCases(manifest),
        packetDigestSha256: packet.packetDigestSha256,
        reviewDigestSha256: review.reviewDigestSha256,
        reviewer: {
          key: review.reviewer.key,
          name: review.reviewer.name,
          confirmedAt: review.confirmedAt,
        },
        pendingGlobalValidation,
        validationWarnings: validation.warnings.map((item) => ({
          code: item.code,
          message: item.message,
          path: item.path,
        })),
      },
      errors: [],
    };
  } catch (error) {
    issue(
      errors,
      "FINALIZE_FAILED_SAFELY",
      error instanceof Error ? error.message : String(error),
      "$",
    );
    return { valid: false, errors };
  }
}
