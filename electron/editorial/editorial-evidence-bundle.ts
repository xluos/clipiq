import { createHash } from "node:crypto";
import {
  canonicalEditorialCasesJson,
  digestEditorialCases,
  type EditorialCase,
} from "./editorial-cases";
import { candidateIdForShotWindow } from "../editing/candidate-windows";

export const EDITORIAL_EVIDENCE_BUNDLE_VERSION = 1 as const;

export const EDITORIAL_EVIDENCE_KINDS = [
  "analysis_node",
  "shot_description",
  "subtitle",
] as const;

export const EDITORIAL_EVIDENCE_SOURCE_KINDS = [
  "analysis_result",
  "shot_manifest",
  "transcript",
] as const;

export type EditorialEvidenceKind =
  typeof EDITORIAL_EVIDENCE_KINDS[number];
export type EditorialEvidenceSourceKind =
  typeof EDITORIAL_EVIDENCE_SOURCE_KINDS[number];

export type EditorialEvidenceSourceArtifact = {
  id: string;
  kind: EditorialEvidenceSourceKind;
  sha256: string;
};

export type EditorialAnalysisEvidenceRecord = {
  id: string;
  kind: EditorialEvidenceKind;
  videoId: string;
  startUs: number;
  endUs: number;
  text: string;
  confidence?: number;
  sourceArtifactId: string;
};

export type EditorialEvidenceShot = {
  shotId: string;
  videoId: string;
  startUs: number;
  endUs: number;
  description: string;
  evidenceIds: string[];
};

export type EditorialEvidenceCandidate = {
  candidateId: string;
  shotId: string;
  videoId: string;
  startUs: number;
  endUs: number;
  description: string;
  boundaryReason:
    | "shot"
    | "evidence"
    | "speech"
    | "continuity"
    | "duration";
  evidenceIds: string[];
};

export type EditorialEvidenceGeneratorIdentity = {
  pipelineVersion: string;
  provider: string;
  model: string;
  revision: string;
  promptVersion: string;
  analysisInputDigest: string;
  analysisOutputDigest: string;
};

export type EditorialEvidenceBundlePayload = {
  version: typeof EDITORIAL_EVIDENCE_BUNDLE_VERSION;
  id: string;
  datasetId: string;
  caseId: string;
  caseDigest: string;
  materialContentBindings: Record<string, string>;
  generatedBy: EditorialEvidenceGeneratorIdentity;
  sourceArtifacts: EditorialEvidenceSourceArtifact[];
  evidence: EditorialAnalysisEvidenceRecord[];
  shots: EditorialEvidenceShot[];
  candidates: EditorialEvidenceCandidate[];
  frozenAt: number;
};

export type EditorialEvidenceBundle = EditorialEvidenceBundlePayload & {
  digest: string;
};

export type EditorialEvidenceBundleIssue = {
  code: string;
  message: string;
  path: string;
};

export type EditorialEvidenceBundleValidationResult = {
  valid: boolean;
  measuredDigest?: string;
  errors: EditorialEvidenceBundleIssue[];
};

export type ValidateEditorialEvidenceBundleOptions = {
  expectedDatasetId?: string;
  expectedCase?: EditorialCase;
  expectedMaterialContentBindings?: Record<string, string>;
  mediaDurationsUs?: Record<string, number>;
};

type JsonRecord = Record<string, unknown>;

const SHA256_PATTERN = /^[a-f0-9]{64}$/;
const ROOT_KEYS = [
  "version",
  "id",
  "datasetId",
  "caseId",
  "caseDigest",
  "materialContentBindings",
  "generatedBy",
  "sourceArtifacts",
  "evidence",
  "shots",
  "candidates",
  "frozenAt",
  "digest",
] as const;
const GENERATOR_KEYS = [
  "pipelineVersion",
  "provider",
  "model",
  "revision",
  "promptVersion",
  "analysisInputDigest",
  "analysisOutputDigest",
] as const;
const SOURCE_ARTIFACT_KEYS = ["id", "kind", "sha256"] as const;
const EVIDENCE_KEYS = [
  "id",
  "kind",
  "videoId",
  "startUs",
  "endUs",
  "text",
  "confidence",
  "sourceArtifactId",
] as const;
const SHOT_KEYS = [
  "shotId",
  "videoId",
  "startUs",
  "endUs",
  "description",
  "evidenceIds",
] as const;
const CANDIDATE_KEYS = [
  "candidateId",
  "shotId",
  "videoId",
  "startUs",
  "endUs",
  "description",
  "boundaryReason",
  "evidenceIds",
] as const;

function isRecord(value: unknown): value is JsonRecord {
  return Boolean(value)
    && typeof value === "object"
    && !Array.isArray(value);
}

function text(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function validTime(value: unknown): value is number {
  return Number.isSafeInteger(value) && Number(value) >= 0;
}

function issue(
  errors: EditorialEvidenceBundleIssue[],
  code: string,
  message: string,
  path: string,
): void {
  errors.push({ code, message, path });
}

function rejectUnknownKeys(
  errors: EditorialEvidenceBundleIssue[],
  value: JsonRecord,
  allowed: readonly string[],
  path: string,
): void {
  const unknown = Object.keys(value).filter((key) => !allowed.includes(key));
  if (unknown.length > 0) {
    issue(
      errors,
      "UNKNOWN_FIELD",
      `包含未知字段：${unknown.join(", ")}。`,
      path,
    );
  }
}

function validateStringIds(
  errors: EditorialEvidenceBundleIssue[],
  value: unknown,
  path: string,
): string[] {
  if (
    !Array.isArray(value)
    || value.length === 0
    || value.some((item) => !text(item))
  ) {
    issue(errors, "ID_LIST_INVALID", "必须是非空且不含空值的 ID 数组。", path);
    return [];
  }
  const ids = value.map((item) => text(item));
  if (new Set(ids).size !== ids.length) {
    issue(errors, "ID_LIST_DUPLICATE", "ID 数组不能包含重复项。", path);
  }
  if (JSON.stringify(ids) !== JSON.stringify([...ids].sort())) {
    issue(errors, "ID_LIST_NOT_SORTED", "ID 数组必须按字典序冻结。", path);
  }
  return ids;
}

function validateRange(
  errors: EditorialEvidenceBundleIssue[],
  record: JsonRecord,
  path: string,
): { startUs: number; endUs: number } | undefined {
  if (!validTime(record.startUs) || !validTime(record.endUs)) {
    issue(
      errors,
      "TIME_RANGE_INVALID",
      "startUs/endUs 必须是非负安全整数微秒。",
      path,
    );
    return undefined;
  }
  if (record.endUs <= record.startUs) {
    issue(
      errors,
      "TIME_RANGE_EMPTY",
      "endUs 必须晚于 startUs。",
      path,
    );
    return undefined;
  }
  return {
    startUs: Number(record.startUs),
    endUs: Number(record.endUs),
  };
}

function payloadFromBundle(
  value: EditorialEvidenceBundle,
): EditorialEvidenceBundlePayload {
  const { digest: _digest, ...payload } = value;
  return payload;
}

export function digestEditorialEvidenceSourceArtifacts(
  sourceArtifacts: readonly EditorialEvidenceSourceArtifact[],
): string {
  return createHash("sha256")
    .update(canonicalEditorialCasesJson(sourceArtifacts), "utf8")
    .digest("hex");
}

export function digestEditorialEvidenceBundle(
  value: EditorialEvidenceBundle | EditorialEvidenceBundlePayload,
): string {
  const payload = "digest" in value
    ? payloadFromBundle(value as EditorialEvidenceBundle)
    : value;
  return createHash("sha256")
    .update(canonicalEditorialCasesJson(payload), "utf8")
    .digest("hex");
}

export function buildEditorialEvidenceBundle(
  payload: EditorialEvidenceBundlePayload,
): EditorialEvidenceBundle {
  return {
    ...payload,
    digest: digestEditorialEvidenceBundle(payload),
  };
}

export function validateEditorialEvidenceBundle(
  value: unknown,
  options: ValidateEditorialEvidenceBundleOptions = {},
): EditorialEvidenceBundleValidationResult {
  const errors: EditorialEvidenceBundleIssue[] = [];
  if (!isRecord(value)) {
    return {
      valid: false,
      errors: [{
        code: "ROOT_INVALID",
        message: "冻结证据 Bundle 必须是 JSON 对象。",
        path: "$",
      }],
    };
  }
  rejectUnknownKeys(errors, value, ROOT_KEYS, "$");
  if (value.version !== EDITORIAL_EVIDENCE_BUNDLE_VERSION) {
    issue(errors, "VERSION_INVALID", "证据 Bundle 版本必须为 1。", "$.version");
  }
  const id = text(value.id);
  const datasetId = text(value.datasetId);
  const caseId = text(value.caseId);
  const caseDigest = text(value.caseDigest).toLowerCase();
  if (!id) issue(errors, "ID_MISSING", "Bundle id 不能为空。", "$.id");
  if (!datasetId) {
    issue(errors, "DATASET_ID_MISSING", "datasetId 不能为空。", "$.datasetId");
  }
  if (!caseId) {
    issue(errors, "CASE_ID_MISSING", "caseId 不能为空。", "$.caseId");
  }
  if (!SHA256_PATTERN.test(caseDigest)) {
    issue(errors, "CASE_DIGEST_INVALID", "caseDigest 必须是小写 SHA-256。", "$.caseDigest");
  }
  if (
    !Number.isSafeInteger(value.frozenAt)
    || Number(value.frozenAt) <= 0
  ) {
    issue(errors, "FROZEN_AT_INVALID", "frozenAt 必须是正整数时间戳。", "$.frozenAt");
  }

  const expectedCase = options.expectedCase;
  const expectedMaterialKeys = expectedCase?.materialKeys || [];
  if (options.expectedDatasetId && datasetId !== options.expectedDatasetId) {
    issue(
      errors,
      "DATASET_ID_MISMATCH",
      "Bundle datasetId 与当前 dataset 不一致。",
      "$.datasetId",
    );
  }
  if (expectedCase) {
    if (caseId !== expectedCase.id) {
      issue(
        errors,
        "CASE_ID_MISMATCH",
        "Bundle caseId 与当前 case 不一致。",
        "$.caseId",
      );
    }
    if (caseDigest !== digestEditorialCases(expectedCase)) {
      issue(
        errors,
        "CASE_DIGEST_MISMATCH",
        "Bundle caseDigest 与当前 case 内容不一致。",
        "$.caseDigest",
      );
    }
  }

  const bindings = isRecord(value.materialContentBindings)
    ? value.materialContentBindings
    : {};
  if (!isRecord(value.materialContentBindings)) {
    issue(
      errors,
      "MEDIA_BINDINGS_INVALID",
      "materialContentBindings 必须是对象。",
      "$.materialContentBindings",
    );
  }
  const bindingKeys = Object.keys(bindings).sort();
  if (
    expectedCase
    && JSON.stringify(bindingKeys)
      !== JSON.stringify([...expectedMaterialKeys].sort())
  ) {
    issue(
      errors,
      "MEDIA_BINDINGS_INCOMPLETE",
      "materialContentBindings 必须精确覆盖当前 case 素材。",
      "$.materialContentBindings",
    );
  }
  for (const [materialKey, rawDigest] of Object.entries(bindings)) {
    const digest = text(rawDigest).toLowerCase();
    if (!SHA256_PATTERN.test(digest)) {
      issue(
        errors,
        "MEDIA_DIGEST_INVALID",
        `素材 ${materialKey} 缺少小写 SHA-256。`,
        `$.materialContentBindings.${materialKey}`,
      );
    }
    const expectedDigest = text(
      options.expectedMaterialContentBindings?.[materialKey],
    ).toLowerCase();
    if (expectedDigest && digest !== expectedDigest) {
      issue(
        errors,
        "MEDIA_DIGEST_MISMATCH",
        `素材 ${materialKey} 的内容 SHA-256 与当前实物不一致。`,
        `$.materialContentBindings.${materialKey}`,
      );
    }
  }

  const generatedBy = isRecord(value.generatedBy) ? value.generatedBy : {};
  if (!isRecord(value.generatedBy)) {
    issue(
      errors,
      "GENERATOR_INVALID",
      "generatedBy 必须是对象。",
      "$.generatedBy",
    );
  }
  rejectUnknownKeys(errors, generatedBy, GENERATOR_KEYS, "$.generatedBy");
  for (const key of [
    "pipelineVersion",
    "provider",
    "model",
    "revision",
    "promptVersion",
  ] as const) {
    if (!text(generatedBy[key])) {
      issue(
        errors,
        "GENERATOR_IDENTITY_INCOMPLETE",
        `${key} 不能为空。`,
        `$.generatedBy.${key}`,
      );
    }
  }
  for (const key of [
    "analysisInputDigest",
    "analysisOutputDigest",
  ] as const) {
    if (!SHA256_PATTERN.test(text(generatedBy[key]).toLowerCase())) {
      issue(
        errors,
        "GENERATOR_DIGEST_INVALID",
        `${key} 必须是小写 SHA-256。`,
        `$.generatedBy.${key}`,
      );
    }
  }

  const rawSourceArtifacts = Array.isArray(value.sourceArtifacts)
    ? value.sourceArtifacts
    : [];
  if (rawSourceArtifacts.length === 0) {
    issue(
      errors,
      "SOURCE_ARTIFACTS_EMPTY",
      "至少需要一个受冻结的分析来源制品。",
      "$.sourceArtifacts",
    );
  }
  const sourceArtifactIds = new Set<string>();
  const sourceArtifacts: EditorialEvidenceSourceArtifact[] = [];
  rawSourceArtifacts.forEach((raw, index) => {
    const path = `$.sourceArtifacts[${index}]`;
    if (!isRecord(raw)) {
      issue(errors, "SOURCE_ARTIFACT_INVALID", "来源制品必须是对象。", path);
      return;
    }
    rejectUnknownKeys(errors, raw, SOURCE_ARTIFACT_KEYS, path);
    const sourceId = text(raw.id);
    const kind = text(raw.kind) as EditorialEvidenceSourceKind;
    const sha256 = text(raw.sha256).toLowerCase();
    if (!sourceId || sourceArtifactIds.has(sourceId)) {
      issue(
        errors,
        "SOURCE_ARTIFACT_ID_INVALID",
        "来源制品 id 不能为空或重复。",
        `${path}.id`,
      );
    }
    if (!EDITORIAL_EVIDENCE_SOURCE_KINDS.includes(kind)) {
      issue(
        errors,
        "SOURCE_ARTIFACT_KIND_INVALID",
        "来源制品 kind 无效。",
        `${path}.kind`,
      );
    }
    if (!SHA256_PATTERN.test(sha256)) {
      issue(
        errors,
        "SOURCE_ARTIFACT_DIGEST_INVALID",
        "来源制品 sha256 无效。",
        `${path}.sha256`,
      );
    }
    if (sourceId) sourceArtifactIds.add(sourceId);
    sourceArtifacts.push({ id: sourceId, kind, sha256 });
  });
  if (
    sourceArtifacts.length > 0
    && text(generatedBy.analysisOutputDigest).toLowerCase()
      !== digestEditorialEvidenceSourceArtifacts(sourceArtifacts)
  ) {
    issue(
      errors,
      "ANALYSIS_OUTPUT_DIGEST_MISMATCH",
      "analysisOutputDigest 与冻结来源制品列表不一致。",
      "$.generatedBy.analysisOutputDigest",
    );
  }

  const allowedVideos = new Set(
    expectedCase ? expectedMaterialKeys : bindingKeys,
  );
  const evidenceById = new Map<
    string,
    EditorialAnalysisEvidenceRecord & { path: string }
  >();
  const rawEvidence = Array.isArray(value.evidence) ? value.evidence : [];
  if (rawEvidence.length === 0) {
    issue(
      errors,
      "ANALYSIS_EVIDENCE_EMPTY",
      "至少需要一条分析证据前像。",
      "$.evidence",
    );
  }
  rawEvidence.forEach((raw, index) => {
    const path = `$.evidence[${index}]`;
    if (!isRecord(raw)) {
      issue(errors, "ANALYSIS_EVIDENCE_INVALID", "分析证据必须是对象。", path);
      return;
    }
    rejectUnknownKeys(errors, raw, EVIDENCE_KEYS, path);
    const evidenceId = text(raw.id);
    const kind = text(raw.kind) as EditorialEvidenceKind;
    const videoId = text(raw.videoId);
    const range = validateRange(errors, raw, path);
    const content = text(raw.text);
    const sourceArtifactId = text(raw.sourceArtifactId);
    if (!evidenceId || evidenceById.has(evidenceId)) {
      issue(
        errors,
        "ANALYSIS_EVIDENCE_ID_INVALID",
        "分析证据 id 不能为空或重复。",
        `${path}.id`,
      );
    }
    if (!EDITORIAL_EVIDENCE_KINDS.includes(kind)) {
      issue(
        errors,
        "ANALYSIS_EVIDENCE_KIND_INVALID",
        "分析证据 kind 无效。",
        `${path}.kind`,
      );
    }
    if (!allowedVideos.has(videoId)) {
      issue(
        errors,
        "ANALYSIS_EVIDENCE_VIDEO_INVALID",
        "分析证据引用了当前 case 外的素材。",
        `${path}.videoId`,
      );
    }
    if (!content) {
      issue(
        errors,
        "ANALYSIS_EVIDENCE_TEXT_MISSING",
        "分析证据必须保留文本前像。",
        `${path}.text`,
      );
    }
    if (!sourceArtifactIds.has(sourceArtifactId)) {
      issue(
        errors,
        "ANALYSIS_EVIDENCE_SOURCE_INVALID",
        "分析证据未绑定冻结的来源制品。",
        `${path}.sourceArtifactId`,
      );
    }
    if (
      raw.confidence !== undefined
      && (
        typeof raw.confidence !== "number"
        || !Number.isFinite(raw.confidence)
        || raw.confidence < 0
        || raw.confidence > 1
      )
    ) {
      issue(
        errors,
        "ANALYSIS_EVIDENCE_CONFIDENCE_INVALID",
        "confidence 必须在 0 到 1 之间。",
        `${path}.confidence`,
      );
    }
    const durationUs = options.mediaDurationsUs?.[videoId];
    if (
      range
      && durationUs !== undefined
      && (
        !Number.isSafeInteger(durationUs)
        || durationUs <= 0
        || range.endUs > durationUs
      )
    ) {
      issue(
        errors,
        "ANALYSIS_EVIDENCE_OUT_OF_MEDIA",
        "分析证据超出当前媒体实测时长。",
        path,
      );
    }
    if (evidenceId && range) {
      evidenceById.set(evidenceId, {
        id: evidenceId,
        kind,
        videoId,
        ...range,
        text: content,
        ...(raw.confidence === undefined
          ? {}
          : { confidence: Number(raw.confidence) }),
        sourceArtifactId,
        path,
      });
    }
  });

  const shotsById = new Map<
    string,
    EditorialEvidenceShot & { path: string }
  >();
  const shotCoverage = new Set<string>();
  const rawShots = Array.isArray(value.shots) ? value.shots : [];
  if (rawShots.length === 0) {
    issue(errors, "SHOTS_EMPTY", "至少需要一个冻结 Shot。", "$.shots");
  }
  rawShots.forEach((raw, index) => {
    const path = `$.shots[${index}]`;
    if (!isRecord(raw)) {
      issue(errors, "SHOT_INVALID", "Shot 必须是对象。", path);
      return;
    }
    rejectUnknownKeys(errors, raw, SHOT_KEYS, path);
    const shotId = text(raw.shotId);
    const videoId = text(raw.videoId);
    const range = validateRange(errors, raw, path);
    const description = text(raw.description);
    const evidenceIds = validateStringIds(
      errors,
      raw.evidenceIds,
      `${path}.evidenceIds`,
    );
    if (!shotId || shotsById.has(shotId)) {
      issue(
        errors,
        "SHOT_ID_INVALID",
        "shotId 不能为空或重复。",
        `${path}.shotId`,
      );
    }
    if (!allowedVideos.has(videoId)) {
      issue(
        errors,
        "SHOT_VIDEO_INVALID",
        "Shot 引用了当前 case 外的素材。",
        `${path}.videoId`,
      );
    }
    if (!description) {
      issue(errors, "SHOT_DESCRIPTION_MISSING", "Shot 描述不能为空。", `${path}.description`);
    }
    for (const evidenceId of evidenceIds) {
      const evidence = evidenceById.get(evidenceId);
      if (
        !evidence
        || evidence.videoId !== videoId
        || !range
        || evidence.startUs < range.startUs
        || evidence.endUs > range.endUs
      ) {
        issue(
          errors,
          "SHOT_EVIDENCE_INVALID",
          `Shot 证据 ${evidenceId} 不存在或不在 Shot 范围内。`,
          `${path}.evidenceIds`,
        );
      }
    }
    const durationUs = options.mediaDurationsUs?.[videoId];
    if (
      range
      && durationUs !== undefined
      && (
        !Number.isSafeInteger(durationUs)
        || durationUs <= 0
        || range.endUs > durationUs
      )
    ) {
      issue(errors, "SHOT_OUT_OF_MEDIA", "Shot 超出媒体实测时长。", path);
    }
    if (shotId && range) {
      shotsById.set(shotId, {
        shotId,
        videoId,
        ...range,
        description,
        evidenceIds,
        path,
      });
      shotCoverage.add(videoId);
    }
  });
  for (const materialKey of allowedVideos) {
    if (!shotCoverage.has(materialKey)) {
      issue(
        errors,
        "MATERIAL_SHOT_COVERAGE_MISSING",
        `素材 ${materialKey} 没有冻结 Shot。`,
        "$.shots",
      );
    }
  }

  const candidateIds = new Set<string>();
  const rawCandidates = Array.isArray(value.candidates)
    ? value.candidates
    : [];
  if (rawCandidates.length === 0) {
    issue(
      errors,
      "CANDIDATES_EMPTY",
      "至少需要一个冻结 Candidate。",
      "$.candidates",
    );
  }
  rawCandidates.forEach((raw, index) => {
    const path = `$.candidates[${index}]`;
    if (!isRecord(raw)) {
      issue(errors, "CANDIDATE_INVALID", "Candidate 必须是对象。", path);
      return;
    }
    rejectUnknownKeys(errors, raw, CANDIDATE_KEYS, path);
    const candidateId = text(raw.candidateId);
    const shotId = text(raw.shotId);
    const videoId = text(raw.videoId);
    const description = text(raw.description);
    const boundaryReason = text(
      raw.boundaryReason,
    ) as EditorialEvidenceCandidate["boundaryReason"];
    const range = validateRange(errors, raw, path);
    const evidenceIds = validateStringIds(
      errors,
      raw.evidenceIds,
      `${path}.evidenceIds`,
    );
    const shot = shotsById.get(shotId);
    if (!candidateId || candidateIds.has(candidateId)) {
      issue(
        errors,
        "CANDIDATE_ID_INVALID",
        "candidateId 不能为空或重复。",
        `${path}.candidateId`,
      );
    }
    if (
      range
      && candidateId
      && shotId
      && candidateId
        !== candidateIdForShotWindow(shotId, range.startUs, range.endUs)
    ) {
      issue(
        errors,
        "CANDIDATE_ID_NONCANONICAL",
        "candidateId 必须由 shotId 与冻结时间窗确定。",
        `${path}.candidateId`,
      );
    }
    if (
      !shot
      || shot.videoId !== videoId
      || !range
      || range.startUs < shot.startUs
      || range.endUs > shot.endUs
    ) {
      issue(
        errors,
        "CANDIDATE_SHOT_INVALID",
        "Candidate 未绑定真实 Shot 或超出 Shot 范围。",
        path,
      );
    }
    if (!description) {
      issue(
        errors,
        "CANDIDATE_DESCRIPTION_MISSING",
        "Candidate 描述不能为空。",
        `${path}.description`,
      );
    }
    if (
      ![
        "shot",
        "evidence",
        "speech",
        "continuity",
        "duration",
      ].includes(boundaryReason)
    ) {
      issue(
        errors,
        "CANDIDATE_BOUNDARY_REASON_INVALID",
        "Candidate boundaryReason 无效。",
        `${path}.boundaryReason`,
      );
    }
    for (const evidenceId of evidenceIds) {
      const evidence = evidenceById.get(evidenceId);
      if (
        !evidence
        || evidence.videoId !== videoId
        || !range
        || evidence.startUs < range.startUs
        || evidence.endUs > range.endUs
        || !shot?.evidenceIds.includes(evidenceId)
      ) {
        issue(
          errors,
          "CANDIDATE_EVIDENCE_INVALID",
          `Candidate 证据 ${evidenceId} 不存在、越界或未被 Shot 引用。`,
          `${path}.evidenceIds`,
        );
      }
    }
    if (candidateId) candidateIds.add(candidateId);
  });

  let measuredDigest: string | undefined;
  try {
    const bundle = value as unknown as EditorialEvidenceBundle;
    measuredDigest = digestEditorialEvidenceBundle(bundle);
    if (!SHA256_PATTERN.test(text(value.digest).toLowerCase())) {
      issue(
        errors,
        "DIGEST_INVALID",
        "Bundle digest 必须是小写 SHA-256。",
        "$.digest",
      );
    } else if (text(value.digest).toLowerCase() !== measuredDigest) {
      issue(
        errors,
        "DIGEST_MISMATCH",
        "Bundle digest 与 canonical 内容不一致。",
        "$.digest",
      );
    }
  } catch (error) {
    issue(
      errors,
      "CANONICALIZATION_FAILED",
      error instanceof Error ? error.message : String(error),
      "$",
    );
  }
  return {
    valid: errors.length === 0,
    ...(measuredDigest ? { measuredDigest } : {}),
    errors,
  };
}
