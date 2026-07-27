import { createHash } from "node:crypto";
import {
  isPortableVlogMaterialPath,
  type VlogEvaluationDatasetManifest,
} from "../editing/vlog-evaluation-dataset";

export const EDITORIAL_CASES_VERSION = 1 as const;

export const EDITORIAL_CASE_SPLITS = [
  "dev",
  "holdout",
  "stress",
] as const;

export const EDITORIAL_STORY_BEAT_ROLES = [
  "setup",
  "goal",
  "obstacle",
  "attempt",
  "reveal",
  "turn",
  "result",
  "reaction",
  "reflection",
  "ending",
] as const;

export const EDITORIAL_NARRATIVE_TECHNIQUES = [
  "cold_open",
  "open_loop",
  "re_hook",
  "reversal",
  "escalation",
  "callback",
  "contrast",
  "montage",
  "foreshadowing",
  "reaction_hold",
  "breathing_room",
  "emotional_landing",
] as const;

export const EDITORIAL_STRESS_CONDITIONS = [
  "no_dialogue",
  "single_long_take",
  "broll_missing",
  "multi_person_overlap",
  "mixed_orientation",
  "strong_noise",
] as const;

export type EditorialCaseSplit = typeof EDITORIAL_CASE_SPLITS[number];
export type EditorialStoryBeatRole =
  typeof EDITORIAL_STORY_BEAT_ROLES[number];
export type EditorialNarrativeTechnique =
  typeof EDITORIAL_NARRATIVE_TECHNIQUES[number];
export type EditorialStressCondition =
  typeof EDITORIAL_STRESS_CONDITIONS[number];
export type EditorialMaterialKey =
  VlogEvaluationDatasetManifest["materials"][number]["key"];

/**
 * A case stores only a stable material key and source time. Media paths and
 * media metadata stay in the external VlogEvaluationDatasetManifest.
 */
export type EditorialEvidenceRange = {
  id: string;
  materialKey: EditorialMaterialKey;
  startSec: number;
  endSec: number;
  description: string;
};

export type EditorialStoryBeatAnnotation = {
  id: string;
  role: EditorialStoryBeatRole;
  rangeIds: string[];
  summary: string;
};

export type EditorialTechniqueAnnotation = {
  id: string;
  technique: EditorialNarrativeTechnique;
  rationale: string;
  evidenceRangeIds: string[];
};

export type EditorialTechniqueAvailability = {
  available: EditorialTechniqueAnnotation[];
  unavailable: EditorialTechniqueAnnotation[];
};

export type EditorialSetupPayoffPair = {
  id: string;
  technique: EditorialNarrativeTechnique;
  setupRangeIds: string[];
  payoffRangeIds: string[];
  rationale: string;
};

export type EditorialReversalAnnotation = {
  id: string;
  kind: "authentic" | "false_positive";
  expectationRangeIds: string[];
  outcomeRangeIds: string[];
  audienceExpectation: string;
  actualOutcome: string;
  rationale: string;
};

export type EditorialBrollPair = {
  id: string;
  relation: "relevant" | "unrelated";
  dialogueRangeId: string;
  visualRangeId: string;
  rationale: string;
};

export type EditorialCutPoint = {
  id: string;
  kind: "allowed" | "forbidden";
  materialKey: EditorialMaterialKey;
  atSec: number;
  rationale: string;
};

export type EditorialMusicWindow = {
  id: string;
  kind: "entry" | "exit" | "emotion_change";
  materialKey: EditorialMaterialKey;
  startSec: number;
  endSec: number;
  emotion?: string;
  rationale: string;
};

export type EditorialHumanReference = {
  summary: string;
  notes: string[];
  /**
   * Human references describe intent and acceptable structure. Version 1
   * deliberately forbids making a frame-exact reference the expected answer.
   */
  frameAccurateReplicationRequired: false;
};

export type EditorialCase = {
  id: string;
  title?: string;
  split: EditorialCaseSplit;
  eventKey: string;
  /**
   * Source chronology for comparisons that span more than one material.
   */
  materialKeys: EditorialMaterialKey[];
  stressors?: EditorialStressCondition[];
  ranges: EditorialEvidenceRange[];
  mustKeepRangeIds: string[];
  suggestedDeleteRangeIds: string[];
  storyBeats: EditorialStoryBeatAnnotation[];
  techniques: EditorialTechniqueAvailability;
  setupPayoffPairs: EditorialSetupPayoffPair[];
  reversals: EditorialReversalAnnotation[];
  brollPairs: EditorialBrollPair[];
  cutPoints: EditorialCutPoint[];
  musicWindows: EditorialMusicWindow[];
  humanReference: EditorialHumanReference;
};

export type EditorialCasesManifest = {
  version: typeof EDITORIAL_CASES_VERSION;
  id: string;
  datasetId: string;
  cases: EditorialCase[];
};

export type EditorialCasesValidationIssue = {
  code: string;
  message: string;
  path: string;
  caseId?: string;
  materialKey?: string;
};

export type EditorialCasesValidationResult = {
  valid: boolean;
  manifestId: string;
  datasetId: string;
  /**
   * Present whenever the input is JSON-canonicalizable, including a
   * schema-invalid JSON document. This lets callers identify bad fixtures in
   * diagnostics without treating their digest as a valid dataset revision.
   */
  digest?: string;
  errors: EditorialCasesValidationIssue[];
  warnings: EditorialCasesValidationIssue[];
};

export type ValidateEditorialCasesOptions = {
  requireM0Targets?: boolean;
};

type IssueTarget = Pick<
  EditorialCasesValidationResult,
  "errors" | "warnings"
>;

type JsonRecord = Record<string, unknown>;

type ResolvedRange = {
  id: string;
  materialKey: string;
  startSec: number;
  endSec: number;
  materialOrder: number;
  path: string;
};

type DatasetMaterialReference = {
  durationSec: number;
  eventKey?: string;
  canonicalFile?: string;
  declaredSha256?: string;
};

type DatasetMaterialIdentityUsage = {
  splits: Set<EditorialCaseSplit>;
  caseIds: Set<string>;
  materialKeys: Set<string>;
};

const REQUIRED_STORY_BEATS: EditorialStoryBeatRole[] = [
  "setup",
  "obstacle",
  "turn",
  "result",
  "reaction",
  "ending",
];

const ROOT_KEYS = ["version", "id", "datasetId", "cases"];
const CASE_KEYS = [
  "id",
  "title",
  "split",
  "eventKey",
  "materialKeys",
  "stressors",
  "ranges",
  "mustKeepRangeIds",
  "suggestedDeleteRangeIds",
  "storyBeats",
  "techniques",
  "setupPayoffPairs",
  "reversals",
  "brollPairs",
  "cutPoints",
  "musicWindows",
  "humanReference",
];

function isRecord(value: unknown): value is JsonRecord {
  return Boolean(value)
    && typeof value === "object"
    && !Array.isArray(value);
}

function nonEmptyString(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function canonicalRelativeMaterialFile(value: unknown): string | undefined {
  if (!isPortableVlogMaterialPath(value)) return undefined;
  const file = value;
  const parts = file.split(/[\\/]/);
  // Dataset manifests are expected to remain portable across Windows and the
  // commonly case-insensitive macOS default. Treat case/Unicode spelling
  // variants as one declared source identity so split isolation cannot depend
  // on the host filesystem's lookup semantics.
  return parts
    .map((part) => part.normalize("NFC").toLowerCase())
    .join("/");
}

function canonicalDeclaredSha256(value: unknown): string | undefined {
  const sha256 = nonEmptyString(value);
  return /^[a-f0-9]{64}$/i.test(sha256)
    ? sha256.toLowerCase()
    : undefined;
}

function recordDevHoldoutMaterialIdentity(
  usages: Map<string, DatasetMaterialIdentityUsage>,
  identity: string | undefined,
  split: EditorialCaseSplit,
  caseId: string,
  materialKey: string,
): void {
  if (!identity || (split !== "dev" && split !== "holdout")) return;
  const usage = usages.get(identity) || {
    splits: new Set<EditorialCaseSplit>(),
    caseIds: new Set<string>(),
    materialKeys: new Set<string>(),
  };
  usage.splits.add(split);
  if (caseId) usage.caseIds.add(caseId);
  usage.materialKeys.add(materialKey);
  usages.set(identity, usage);
}

function reportDevHoldoutMaterialIdentityOverlaps(
  target: IssueTarget,
  usages: Map<string, DatasetMaterialIdentityUsage>,
  code: string,
  identityLabel: string,
): void {
  const orderedUsages = [...usages.entries()]
    .sort(([left], [right]) => left.localeCompare(right));
  for (const [identity, usage] of orderedUsages) {
    if (!usage.splits.has("dev") || !usage.splits.has("holdout")) continue;
    const caseIds = [...usage.caseIds].sort().join("、");
    const materialKeys = [...usage.materialKeys].sort().join("、");
    addIssue(
      target,
      "error",
      code,
      `素材${identityLabel} ${identity} 同时被 dev 和 holdout 引用，存在评测泄漏`
        + `（case：${caseIds || "未知"}；materialKey：${materialKeys}）。`,
      "$.cases",
    );
  }
}

function addIssue(
  target: IssueTarget,
  severity: "error" | "warning",
  code: string,
  message: string,
  path: string,
  extra: Pick<
    EditorialCasesValidationIssue,
    "caseId" | "materialKey"
  > = {},
): void {
  target[severity === "error" ? "errors" : "warnings"].push({
    code,
    message,
    path,
    ...extra,
  });
}

function checkObject(
  target: IssueTarget,
  value: unknown,
  path: string,
  code: string,
): value is JsonRecord {
  if (isRecord(value)) return true;
  addIssue(target, "error", code, "必须是对象。", path);
  return false;
}

function checkUnknownKeys(
  target: IssueTarget,
  value: JsonRecord,
  allowedKeys: readonly string[],
  path: string,
  caseId?: string,
): void {
  const allowed = new Set(allowedKeys);
  for (const key of Object.keys(value)) {
    if (!allowed.has(key)) {
      addIssue(
        target,
        "error",
        "UNKNOWN_FIELD",
        `v1 schema 不支持字段 ${key}。`,
        `${path}.${key}`,
        { caseId },
      );
    }
  }
}

function checkNonEmptyText(
  target: IssueTarget,
  value: unknown,
  path: string,
  code: string,
  caseId?: string,
): string {
  const text = nonEmptyString(value);
  if (!text) {
    addIssue(target, "error", code, "必须是非空字符串。", path, { caseId });
  }
  return text;
}

function checkArray(
  target: IssueTarget,
  value: unknown,
  path: string,
  code: string,
  caseId?: string,
): unknown[] {
  if (Array.isArray(value)) return value;
  addIssue(target, "error", code, "必须是数组。", path, { caseId });
  return [];
}

function validateStringList(
  target: IssueTarget,
  value: unknown,
  path: string,
  options: {
    caseId?: string;
    allowEmpty?: boolean;
    allowedValues?: readonly string[];
    missingCode?: string;
    invalidCode?: string;
  } = {},
): string[] {
  const values = checkArray(
    target,
    value,
    path,
    options.missingCode || "STRING_LIST_INVALID",
    options.caseId,
  );
  if (!options.allowEmpty && values.length === 0) {
    addIssue(
      target,
      "error",
      options.missingCode || "STRING_LIST_EMPTY",
      "至少需要一项。",
      path,
      { caseId: options.caseId },
    );
  }
  const result: string[] = [];
  const seen = new Set<string>();
  values.forEach((raw, index) => {
    const itemPath = `${path}[${index}]`;
    const text = nonEmptyString(raw);
    if (!text) {
      addIssue(
        target,
        "error",
        options.invalidCode || "STRING_LIST_ITEM_INVALID",
        "必须是非空字符串。",
        itemPath,
        { caseId: options.caseId },
      );
      return;
    }
    if (seen.has(text)) {
      addIssue(
        target,
        "error",
        "DUPLICATE_LIST_ITEM",
        `重复引用 ${text}。`,
        itemPath,
        { caseId: options.caseId },
      );
      return;
    }
    seen.add(text);
    if (options.allowedValues && !options.allowedValues.includes(text)) {
      addIssue(
        target,
        "error",
        options.invalidCode || "STRING_LIST_ITEM_INVALID",
        `不支持的值 ${text}。`,
        itemPath,
        { caseId: options.caseId },
      );
      return;
    }
    result.push(text);
  });
  return result;
}

function registerId(
  target: IssueTarget,
  ids: Map<string, string>,
  rawId: unknown,
  path: string,
  caseId?: string,
): string {
  const id = checkNonEmptyText(
    target,
    rawId,
    path,
    "ID_MISSING",
    caseId,
  );
  if (!id) return "";
  const firstPath = ids.get(id);
  if (firstPath) {
    addIssue(
      target,
      "error",
      "ID_DUPLICATE",
      `ID ${id} 已在 ${firstPath} 使用。`,
      path,
      { caseId },
    );
  } else {
    ids.set(id, path);
  }
  return id;
}

function checkMaterialReference(
  target: IssueTarget,
  rawKey: unknown,
  path: string,
  datasetMaterials: Map<string, DatasetMaterialReference>,
  caseMaterials: Set<string> | undefined,
  caseId?: string,
): string {
  const key = checkNonEmptyText(
    target,
    rawKey,
    path,
    "MATERIAL_KEY_MISSING",
    caseId,
  );
  if (!key) return "";
  if (!datasetMaterials.has(key)) {
    addIssue(
      target,
      "error",
      "MATERIAL_REFERENCE_MISSING",
      `外部 VlogEvaluationDatasetManifest 中不存在素材 ${key}。`,
      path,
      { caseId, materialKey: key },
    );
  }
  if (caseMaterials && !caseMaterials.has(key)) {
    addIssue(
      target,
      "error",
      "MATERIAL_NOT_IN_CASE",
      `素材 ${key} 未列入 case.materialKeys。`,
      path,
      { caseId, materialKey: key },
    );
  }
  return key;
}

function validateTimeRange(
  target: IssueTarget,
  value: JsonRecord,
  path: string,
  materialKey: string,
  datasetMaterials: Map<string, DatasetMaterialReference>,
  caseId?: string,
): { startSec: number; endSec: number } | undefined {
  const startSec = value.startSec;
  const endSec = value.endSec;
  if (
    !Number.isFinite(startSec)
    || !Number.isFinite(endSec)
    || Number(startSec) < 0
    || Number(endSec) <= Number(startSec)
  ) {
    addIssue(
      target,
      "error",
      "TIME_RANGE_INVALID",
      "时间范围必须有限、非负，且 endSec 必须晚于 startSec。",
      path,
      { caseId, materialKey: materialKey || undefined },
    );
    return undefined;
  }
  const durationSec = datasetMaterials.get(materialKey)?.durationSec;
  if (
    Number.isFinite(durationSec)
    && Number(endSec) > Number(durationSec) + 0.000_001
  ) {
    addIssue(
      target,
      "error",
      "TIME_RANGE_OUT_OF_BOUNDS",
      `时间范围结束于 ${endSec} 秒，超过素材声明时长 ${durationSec} 秒。`,
      path,
      { caseId, materialKey },
    );
  }
  return {
    startSec: Number(startSec),
    endSec: Number(endSec),
  };
}

function validateTimePoint(
  target: IssueTarget,
  rawTime: unknown,
  path: string,
  materialKey: string,
  datasetMaterials: Map<string, DatasetMaterialReference>,
  caseId?: string,
): number | undefined {
  if (!Number.isFinite(rawTime) || Number(rawTime) < 0) {
    addIssue(
      target,
      "error",
      "TIME_POINT_INVALID",
      "切点必须是有限的非负秒数。",
      path,
      { caseId, materialKey: materialKey || undefined },
    );
    return undefined;
  }
  const atSec = Number(rawTime);
  const durationSec = datasetMaterials.get(materialKey)?.durationSec;
  if (Number.isFinite(durationSec) && atSec > Number(durationSec) + 0.000_001) {
    addIssue(
      target,
      "error",
      "TIME_POINT_OUT_OF_BOUNDS",
      `切点 ${atSec} 秒超过素材声明时长 ${durationSec} 秒。`,
      path,
      { caseId, materialKey },
    );
  }
  return atSec;
}

function resolveRangeReferences(
  target: IssueTarget,
  rawIds: unknown,
  path: string,
  ranges: Map<string, ResolvedRange>,
  referencedRangeIds: Set<string>,
  caseId: string,
  allowEmpty = false,
): ResolvedRange[] {
  const ids = validateStringList(target, rawIds, path, {
    caseId,
    allowEmpty,
    missingCode: "RANGE_REFERENCES_MISSING",
    invalidCode: "RANGE_REFERENCE_INVALID",
  });
  const result: ResolvedRange[] = [];
  ids.forEach((id, index) => {
    const range = ranges.get(id);
    if (!range) {
      addIssue(
        target,
        "error",
        "RANGE_REFERENCE_MISSING",
        `case.ranges 中不存在 ${id}。`,
        `${path}[${index}]`,
        { caseId },
      );
      return;
    }
    referencedRangeIds.add(id);
    result.push(range);
  });
  return result;
}

function rangesAreOrdered(
  setups: ResolvedRange[],
  payoffs: ResolvedRange[],
): boolean {
  return setups.every((setup) =>
    payoffs.every((payoff) =>
      setup.materialOrder < payoff.materialOrder
      || (
        setup.materialOrder === payoff.materialOrder
        && setup.endSec <= payoff.startSec
      )));
}

function rangesOverlap(
  left: ResolvedRange,
  right: ResolvedRange,
): boolean {
  return left.materialKey === right.materialKey
    && Math.max(left.startSec, right.startSec)
      < Math.min(left.endSec, right.endSec);
}

function validateDatasetMaterials(
  target: IssueTarget,
  dataset: VlogEvaluationDatasetManifest,
): Map<string, DatasetMaterialReference> {
  const result = new Map<string, DatasetMaterialReference>();
  const materials = Array.isArray(dataset?.materials) ? dataset.materials : [];
  materials.forEach((material, index) => {
    const path = `dataset.materials[${index}]`;
    const key = nonEmptyString(material?.key);
    if (!key) {
      addIssue(
        target,
        "error",
        "DATASET_MATERIAL_KEY_MISSING",
        "外部 dataset 素材缺少 key。",
        `${path}.key`,
      );
      return;
    }
    if (result.has(key)) {
      addIssue(
        target,
        "error",
        "DATASET_MATERIAL_KEY_DUPLICATE",
        `外部 dataset 素材 key ${key} 重复。`,
        `${path}.key`,
        { materialKey: key },
      );
      return;
    }
    const durationSec = Number(material?.durationSec);
    if (!Number.isFinite(durationSec) || durationSec <= 0) {
      addIssue(
        target,
        "error",
        "DATASET_MATERIAL_DURATION_INVALID",
        "外部 dataset 素材声明时长必须是有限正数。",
        `${path}.durationSec`,
        { materialKey: key },
      );
    }
    const eventKey = nonEmptyString(material?.eventKey);
    const canonicalFile = canonicalRelativeMaterialFile(material?.file);
    const declaredSha256 = canonicalDeclaredSha256(material?.sha256);
    if (!canonicalFile) {
      addIssue(
        target,
        "error",
        "DATASET_MATERIAL_FILE_NON_CANONICAL",
        "外部 dataset 素材 file 必须是跨平台安全相对路径；"
          + "路径段不得以点或空格结尾，也不得使用 Windows 保留设备名。",
        `${path}.file`,
        { materialKey: key },
      );
    }
    result.set(key, {
      durationSec,
      ...(eventKey ? { eventKey } : {}),
      ...(canonicalFile ? { canonicalFile } : {}),
      ...(declaredSha256 ? { declaredSha256 } : {}),
    });
  });
  return result;
}

/**
 * JSON canonicalization for a checked-in/editor-authored manifest.
 *
 * Object keys are lexically sorted. Array order is retained because
 * materialKeys defines source chronology and annotation order can be useful in
 * human review. Unsupported JSON values and cycles are rejected.
 */
export function canonicalEditorialCasesJson(value: unknown): string {
  const ancestors = new Set<object>();

  const visit = (item: unknown, path: string): string => {
    if (item === null) return "null";
    if (typeof item === "string" || typeof item === "boolean") {
      return JSON.stringify(item);
    }
    if (typeof item === "number") {
      if (!Number.isFinite(item)) {
        throw new TypeError(`${path} contains a non-finite number.`);
      }
      return JSON.stringify(Object.is(item, -0) ? 0 : item);
    }
    if (typeof item !== "object") {
      throw new TypeError(`${path} contains a non-JSON value.`);
    }
    if (ancestors.has(item)) {
      throw new TypeError(`${path} contains a cycle.`);
    }
    ancestors.add(item);
    let result: string;
    if (Array.isArray(item)) {
      const entries: string[] = [];
      for (let index = 0; index < item.length; index += 1) {
        if (!Object.prototype.hasOwnProperty.call(item, index)) {
          ancestors.delete(item);
          throw new TypeError(`${path}[${index}] is a sparse array hole.`);
        }
        entries.push(visit(item[index], `${path}[${index}]`));
      }
      result = `[${entries.join(",")}]`;
    } else {
      const prototype = Object.getPrototypeOf(item);
      if (prototype !== Object.prototype && prototype !== null) {
        ancestors.delete(item);
        throw new TypeError(`${path} must contain plain JSON objects.`);
      }
      const record = item as JsonRecord;
      result = `{${Object.keys(record)
        .sort()
        .map((key) =>
          `${JSON.stringify(key)}:${visit(record[key], `${path}.${key}`)}`)
        .join(",")}}`;
    }
    ancestors.delete(item);
    return result;
  };

  return visit(value, "$");
}

export function digestEditorialCases(value: unknown): string {
  return createHash("sha256")
    .update(canonicalEditorialCasesJson(value), "utf8")
    .digest("hex");
}

/**
 * Runtime validator for editorial-cases.json v1.
 *
 * The external dataset is authoritative for material existence and source
 * duration. No path, byte size, or copied media object is accepted in this
 * schema.
 */
export function validateEditorialCases(
  value: unknown,
  dataset: VlogEvaluationDatasetManifest,
  options: ValidateEditorialCasesOptions = {},
): EditorialCasesValidationResult {
  const target: IssueTarget = { errors: [], warnings: [] };
  let digest: string | undefined;
  try {
    digest = digestEditorialCases(value);
  } catch (error) {
    addIssue(
      target,
      "error",
      "MANIFEST_NOT_CANONICALIZABLE",
      error instanceof Error ? error.message : "manifest 不是有效 JSON 值。",
      "$",
    );
  }

  if (!checkObject(target, value, "$", "MANIFEST_INVALID")) {
    return {
      valid: false,
      manifestId: "",
      datasetId: "",
      ...(digest ? { digest } : {}),
      ...target,
    };
  }
  checkUnknownKeys(target, value, ROOT_KEYS, "$");

  if (value.version !== EDITORIAL_CASES_VERSION) {
    addIssue(
      target,
      "error",
      "VERSION_UNSUPPORTED",
      "editorial-cases.json version 必须为 1。",
      "$.version",
    );
  }
  const manifestId = checkNonEmptyText(
    target,
    value.id,
    "$.id",
    "MANIFEST_ID_MISSING",
  );
  const datasetId = checkNonEmptyText(
    target,
    value.datasetId,
    "$.datasetId",
    "DATASET_ID_MISSING",
  );
  const externalDatasetId = nonEmptyString(dataset?.id);
  if (!externalDatasetId) {
    addIssue(
      target,
      "error",
      "EXTERNAL_DATASET_ID_MISSING",
      "外部 VlogEvaluationDatasetManifest 缺少 id。",
      "dataset.id",
    );
  } else if (datasetId && datasetId !== externalDatasetId) {
    addIssue(
      target,
      "error",
      "DATASET_ID_MISMATCH",
      `manifest 引用 ${datasetId}，传入的外部 dataset 为 ${externalDatasetId}。`,
      "$.datasetId",
    );
  }

  const datasetMaterials = validateDatasetMaterials(target, dataset);
  const rawCases = checkArray(
    target,
    value.cases,
    "$.cases",
    "CASES_INVALID",
  );
  if (rawCases.length === 0) {
    addIssue(
      target,
      "error",
      "CASES_EMPTY",
      "至少需要一个 editorial case。",
      "$.cases",
    );
  }

  const allIds = new Map<string, string>();
  const splitCounts = new Map<EditorialCaseSplit, number>();
  const splitEvents = new Map<EditorialCaseSplit, Set<string>>();
  const splitMaterials = new Map<EditorialCaseSplit, Set<string>>();
  const materialFileUsages = new Map<
    string,
    DatasetMaterialIdentityUsage
  >();
  const materialSha256Usages = new Map<
    string,
    DatasetMaterialIdentityUsage
  >();
  const globalCoverage = {
    setupPayoff: 0,
    authenticReversal: 0,
    falseReversal: 0,
    relevantBroll: 0,
    unrelatedBroll: 0,
    allowedCut: 0,
    forbiddenCut: 0,
    musicEntry: 0,
    musicExit: 0,
    musicEmotionChange: 0,
  };

  rawCases.forEach((rawCase, caseIndex) => {
    const casePath = `$.cases[${caseIndex}]`;
    if (!checkObject(target, rawCase, casePath, "CASE_INVALID")) return;
    const tentativeCaseId = nonEmptyString(rawCase.id);
    const caseId = registerId(
      target,
      allIds,
      rawCase.id,
      `${casePath}.id`,
      tentativeCaseId || undefined,
    );
    checkUnknownKeys(target, rawCase, CASE_KEYS, casePath, caseId);
    if (
      rawCase.title !== undefined
      && !nonEmptyString(rawCase.title)
    ) {
      addIssue(
        target,
        "error",
        "CASE_TITLE_INVALID",
        "title 存在时必须是非空字符串。",
        `${casePath}.title`,
        { caseId },
      );
    }
    const split = nonEmptyString(rawCase.split) as EditorialCaseSplit;
    if (!EDITORIAL_CASE_SPLITS.includes(split)) {
      addIssue(
        target,
        "error",
        "CASE_SPLIT_INVALID",
        "split 必须为 dev、holdout 或 stress。",
        `${casePath}.split`,
        { caseId },
      );
    } else {
      splitCounts.set(split, (splitCounts.get(split) || 0) + 1);
    }
    const eventKey = checkNonEmptyText(
      target,
      rawCase.eventKey,
      `${casePath}.eventKey`,
      "EVENT_KEY_MISSING",
      caseId,
    );
    if (EDITORIAL_CASE_SPLITS.includes(split) && eventKey) {
      const events = splitEvents.get(split) || new Set<string>();
      events.add(eventKey);
      splitEvents.set(split, events);
    }

    const rawMaterialKeys = validateStringList(
      target,
      rawCase.materialKeys,
      `${casePath}.materialKeys`,
      {
        caseId,
        missingCode: "CASE_MATERIALS_MISSING",
        invalidCode: "CASE_MATERIAL_KEY_INVALID",
      },
    );
    const caseMaterials = new Set<string>();
    const materialOrder = new Map<string, number>();
    rawMaterialKeys.forEach((key, index) => {
      checkMaterialReference(
        target,
        key,
        `${casePath}.materialKeys[${index}]`,
        datasetMaterials,
        undefined,
        caseId,
      );
      caseMaterials.add(key);
      materialOrder.set(key, index);
      const datasetMaterial = datasetMaterials.get(key);
      const datasetEventKey = datasetMaterial?.eventKey;
      if (!datasetEventKey) {
        addIssue(
          target,
          "error",
          "CASE_MATERIAL_EVENT_KEY_MISSING",
          `素材 ${key} 缺少 dataset eventKey，不能证明 Dev/Holdout 事件隔离。`,
          `${casePath}.materialKeys[${index}]`,
          { caseId, materialKey: key },
        );
      } else if (eventKey && datasetEventKey !== eventKey) {
        addIssue(
          target,
          "error",
          "CASE_EVENT_KEY_MISMATCH",
          `case 事件 ${eventKey} 与素材 ${key} 声明的事件 ${datasetEventKey} 不一致。`,
          `${casePath}.materialKeys[${index}]`,
          { caseId, materialKey: key },
        );
      }
      if (EDITORIAL_CASE_SPLITS.includes(split)) {
        const materials = splitMaterials.get(split) || new Set<string>();
        materials.add(key);
        splitMaterials.set(split, materials);
      }
      recordDevHoldoutMaterialIdentity(
        materialFileUsages,
        datasetMaterial?.canonicalFile,
        split,
        caseId,
        key,
      );
      recordDevHoldoutMaterialIdentity(
        materialSha256Usages,
        datasetMaterial?.declaredSha256,
        split,
        caseId,
        key,
      );
    });

    const stressors = rawCase.stressors === undefined
      ? []
      : validateStringList(
        target,
        rawCase.stressors,
        `${casePath}.stressors`,
        {
          caseId,
          allowEmpty: true,
          allowedValues: EDITORIAL_STRESS_CONDITIONS,
          invalidCode: "STRESS_CONDITION_INVALID",
        },
      );
    if (split === "stress" && stressors.length === 0) {
      addIssue(
        target,
        "error",
        "STRESS_CONDITION_MISSING",
        "stress case 至少需要一个 stressor。",
        `${casePath}.stressors`,
        { caseId },
      );
    } else if (split !== "stress" && stressors.length > 0) {
      addIssue(
        target,
        "warning",
        "STRESS_CONDITION_ON_REGULAR_CASE",
        "非 stress case 声明了 stressor，请确认 split。",
        `${casePath}.stressors`,
        { caseId },
      );
    }

    const ranges = new Map<string, ResolvedRange>();
    const rawRanges = checkArray(
      target,
      rawCase.ranges,
      `${casePath}.ranges`,
      "RANGES_INVALID",
      caseId,
    );
    if (rawRanges.length === 0) {
      addIssue(
        target,
        "error",
        "RANGES_EMPTY",
        "case 至少需要一个证据范围。",
        `${casePath}.ranges`,
        { caseId },
      );
    }
    rawRanges.forEach((rawRange, rangeIndex) => {
      const rangePath = `${casePath}.ranges[${rangeIndex}]`;
      if (!checkObject(target, rawRange, rangePath, "RANGE_INVALID")) return;
      checkUnknownKeys(
        target,
        rawRange,
        ["id", "materialKey", "startSec", "endSec", "description"],
        rangePath,
        caseId,
      );
      const id = registerId(
        target,
        allIds,
        rawRange.id,
        `${rangePath}.id`,
        caseId,
      );
      const materialKey = checkMaterialReference(
        target,
        rawRange.materialKey,
        `${rangePath}.materialKey`,
        datasetMaterials,
        caseMaterials,
        caseId,
      );
      checkNonEmptyText(
        target,
        rawRange.description,
        `${rangePath}.description`,
        "RANGE_DESCRIPTION_MISSING",
        caseId,
      );
      const time = validateTimeRange(
        target,
        rawRange,
        rangePath,
        materialKey,
        datasetMaterials,
        caseId,
      );
      if (id && materialKey && time && !ranges.has(id)) {
        ranges.set(id, {
          id,
          materialKey,
          ...time,
          materialOrder: materialOrder.get(materialKey) ?? Number.MAX_SAFE_INTEGER,
          path: rangePath,
        });
      }
    });

    const referencedRangeIds = new Set<string>();
    const mustKeepRanges = resolveRangeReferences(
      target,
      rawCase.mustKeepRangeIds,
      `${casePath}.mustKeepRangeIds`,
      ranges,
      referencedRangeIds,
      caseId,
    );
    const suggestedDeleteRanges = resolveRangeReferences(
      target,
      rawCase.suggestedDeleteRangeIds,
      `${casePath}.suggestedDeleteRangeIds`,
      ranges,
      referencedRangeIds,
      caseId,
    );
    const mustKeepIds = new Set(mustKeepRanges.map((range) => range.id));
    for (const range of suggestedDeleteRanges) {
      if (mustKeepIds.has(range.id)) {
        addIssue(
          target,
          "error",
          "RANGE_SELECTION_CONFLICT",
          `范围 ${range.id} 不能同时必须保留和建议删除。`,
          `${casePath}.suggestedDeleteRangeIds`,
          { caseId },
        );
      }
      const conflict = mustKeepRanges.find((kept) =>
        kept.id !== range.id && rangesOverlap(kept, range));
      if (conflict) {
        addIssue(
          target,
          "error",
          "RANGE_SELECTION_OVERLAP",
          `建议删除范围 ${range.id} 与必须保留范围 ${conflict.id} 重叠。`,
          `${casePath}.suggestedDeleteRangeIds`,
          { caseId, materialKey: range.materialKey },
        );
      }
    }

    const beatRoles = new Set<EditorialStoryBeatRole>();
    const rawStoryBeats = checkArray(
      target,
      rawCase.storyBeats,
      `${casePath}.storyBeats`,
      "STORY_BEATS_INVALID",
      caseId,
    );
    rawStoryBeats.forEach((rawBeat, beatIndex) => {
      const beatPath = `${casePath}.storyBeats[${beatIndex}]`;
      if (!checkObject(target, rawBeat, beatPath, "STORY_BEAT_INVALID")) return;
      checkUnknownKeys(
        target,
        rawBeat,
        ["id", "role", "rangeIds", "summary"],
        beatPath,
        caseId,
      );
      registerId(target, allIds, rawBeat.id, `${beatPath}.id`, caseId);
      const role = nonEmptyString(rawBeat.role) as EditorialStoryBeatRole;
      if (!EDITORIAL_STORY_BEAT_ROLES.includes(role)) {
        addIssue(
          target,
          "error",
          "STORY_BEAT_ROLE_INVALID",
          `不支持的 story beat role ${role || "(empty)"}。`,
          `${beatPath}.role`,
          { caseId },
        );
      } else {
        beatRoles.add(role);
      }
      resolveRangeReferences(
        target,
        rawBeat.rangeIds,
        `${beatPath}.rangeIds`,
        ranges,
        referencedRangeIds,
        caseId,
      );
      checkNonEmptyText(
        target,
        rawBeat.summary,
        `${beatPath}.summary`,
        "STORY_BEAT_SUMMARY_MISSING",
        caseId,
      );
    });
    for (const role of REQUIRED_STORY_BEATS) {
      if (!beatRoles.has(role)) {
        addIssue(
          target,
          "error",
          "REQUIRED_STORY_BEAT_MISSING",
          `case 缺少 ${role} story beat。`,
          `${casePath}.storyBeats`,
          { caseId },
        );
      }
    }

    const availableTechniques = new Set<EditorialNarrativeTechnique>();
    const unavailableTechniques = new Set<EditorialNarrativeTechnique>();
    const techniques = rawCase.techniques;
    if (
      checkObject(
        target,
        techniques,
        `${casePath}.techniques`,
        "TECHNIQUES_INVALID",
      )
    ) {
      checkUnknownKeys(
        target,
        techniques,
        ["available", "unavailable"],
        `${casePath}.techniques`,
        caseId,
      );
      const validateTechniqueList = (
        key: "available" | "unavailable",
        destination: Set<EditorialNarrativeTechnique>,
      ): void => {
        const listPath = `${casePath}.techniques.${key}`;
        const values = checkArray(
          target,
          techniques[key],
          listPath,
          "TECHNIQUE_LIST_INVALID",
          caseId,
        );
        if (values.length === 0) {
          addIssue(
            target,
            "error",
            "TECHNIQUE_LIST_EMPTY",
            `${key} 至少需要一项明确标注。`,
            listPath,
            { caseId },
          );
        }
        values.forEach((rawTechnique, techniqueIndex) => {
          const techniquePath = `${listPath}[${techniqueIndex}]`;
          if (
            !checkObject(
              target,
              rawTechnique,
              techniquePath,
              "TECHNIQUE_INVALID",
            )
          ) return;
          checkUnknownKeys(
            target,
            rawTechnique,
            ["id", "technique", "rationale", "evidenceRangeIds"],
            techniquePath,
            caseId,
          );
          registerId(
            target,
            allIds,
            rawTechnique.id,
            `${techniquePath}.id`,
            caseId,
          );
          const technique = nonEmptyString(
            rawTechnique.technique,
          ) as EditorialNarrativeTechnique;
          if (!EDITORIAL_NARRATIVE_TECHNIQUES.includes(technique)) {
            addIssue(
              target,
              "error",
              "TECHNIQUE_TYPE_INVALID",
              `不支持的叙事技法 ${technique || "(empty)"}。`,
              `${techniquePath}.technique`,
              { caseId },
            );
          } else if (destination.has(technique)) {
            addIssue(
              target,
              "error",
              "TECHNIQUE_DUPLICATE",
              `技法 ${technique} 在 ${key} 中重复。`,
              `${techniquePath}.technique`,
              { caseId },
            );
          } else {
            destination.add(technique);
          }
          checkNonEmptyText(
            target,
            rawTechnique.rationale,
            `${techniquePath}.rationale`,
            "TECHNIQUE_RATIONALE_MISSING",
            caseId,
          );
          resolveRangeReferences(
            target,
            rawTechnique.evidenceRangeIds,
            `${techniquePath}.evidenceRangeIds`,
            ranges,
            referencedRangeIds,
            caseId,
            key === "unavailable",
          );
        });
      };
      validateTechniqueList("available", availableTechniques);
      validateTechniqueList("unavailable", unavailableTechniques);
    }
    for (const technique of availableTechniques) {
      if (unavailableTechniques.has(technique)) {
        addIssue(
          target,
          "error",
          "TECHNIQUE_AVAILABILITY_CONFLICT",
          `技法 ${technique} 不能同时标记为可用和不可用。`,
          `${casePath}.techniques`,
          { caseId },
        );
      }
    }

    const rawSetupPayoffPairs = checkArray(
      target,
      rawCase.setupPayoffPairs,
      `${casePath}.setupPayoffPairs`,
      "SETUP_PAYOFF_PAIRS_INVALID",
      caseId,
    );
    const pairedTechniques = new Set<EditorialNarrativeTechnique>();
    rawSetupPayoffPairs.forEach((rawPair, pairIndex) => {
      const pairPath = `${casePath}.setupPayoffPairs[${pairIndex}]`;
      if (!checkObject(target, rawPair, pairPath, "SETUP_PAYOFF_PAIR_INVALID")) {
        return;
      }
      checkUnknownKeys(
        target,
        rawPair,
        ["id", "technique", "setupRangeIds", "payoffRangeIds", "rationale"],
        pairPath,
        caseId,
      );
      registerId(target, allIds, rawPair.id, `${pairPath}.id`, caseId);
      const technique = nonEmptyString(
        rawPair.technique,
      ) as EditorialNarrativeTechnique;
      if (!EDITORIAL_NARRATIVE_TECHNIQUES.includes(technique)) {
        addIssue(
          target,
          "error",
          "SETUP_PAYOFF_TECHNIQUE_INVALID",
          `不支持的叙事技法 ${technique || "(empty)"}。`,
          `${pairPath}.technique`,
          { caseId },
        );
      } else {
        pairedTechniques.add(technique);
        if (!availableTechniques.has(technique)) {
          addIssue(
            target,
            "error",
            "SETUP_PAYOFF_TECHNIQUE_UNAVAILABLE",
            `setup/payoff 使用的 ${technique} 未标记为可用。`,
            `${pairPath}.technique`,
            { caseId },
          );
        }
      }
      const setups = resolveRangeReferences(
        target,
        rawPair.setupRangeIds,
        `${pairPath}.setupRangeIds`,
        ranges,
        referencedRangeIds,
        caseId,
      );
      const payoffs = resolveRangeReferences(
        target,
        rawPair.payoffRangeIds,
        `${pairPath}.payoffRangeIds`,
        ranges,
        referencedRangeIds,
        caseId,
      );
      if (
        setups.length > 0
        && payoffs.length > 0
        && !rangesAreOrdered(setups, payoffs)
      ) {
        addIssue(
          target,
          "error",
          "SETUP_NOT_BEFORE_PAYOFF",
          "所有 setup 范围必须早于所有 payoff 范围。",
          pairPath,
          { caseId },
        );
      }
      checkNonEmptyText(
        target,
        rawPair.rationale,
        `${pairPath}.rationale`,
        "SETUP_PAYOFF_RATIONALE_MISSING",
        caseId,
      );
      globalCoverage.setupPayoff += 1;
    });
    if (
      availableTechniques.has("open_loop")
      && !pairedTechniques.has("open_loop")
    ) {
      addIssue(
        target,
        "error",
        "OPEN_LOOP_PAIR_MISSING",
        "标记为可用的 open_loop 必须提供 setup/payoff 配对。",
        `${casePath}.setupPayoffPairs`,
        { caseId },
      );
    }

    const rawReversals = checkArray(
      target,
      rawCase.reversals,
      `${casePath}.reversals`,
      "REVERSALS_INVALID",
      caseId,
    );
    let authenticReversalCount = 0;
    let falseReversalCount = 0;
    rawReversals.forEach((rawReversal, reversalIndex) => {
      const reversalPath = `${casePath}.reversals[${reversalIndex}]`;
      if (
        !checkObject(
          target,
          rawReversal,
          reversalPath,
          "REVERSAL_INVALID",
        )
      ) return;
      checkUnknownKeys(
        target,
        rawReversal,
        [
          "id",
          "kind",
          "expectationRangeIds",
          "outcomeRangeIds",
          "audienceExpectation",
          "actualOutcome",
          "rationale",
        ],
        reversalPath,
        caseId,
      );
      registerId(
        target,
        allIds,
        rawReversal.id,
        `${reversalPath}.id`,
        caseId,
      );
      const kind = nonEmptyString(rawReversal.kind);
      if (kind === "authentic") {
        authenticReversalCount += 1;
        globalCoverage.authenticReversal += 1;
      } else if (kind === "false_positive") {
        falseReversalCount += 1;
        globalCoverage.falseReversal += 1;
      } else {
        addIssue(
          target,
          "error",
          "REVERSAL_KIND_INVALID",
          "kind 必须为 authentic 或 false_positive。",
          `${reversalPath}.kind`,
          { caseId },
        );
      }
      const expectations = resolveRangeReferences(
        target,
        rawReversal.expectationRangeIds,
        `${reversalPath}.expectationRangeIds`,
        ranges,
        referencedRangeIds,
        caseId,
      );
      const outcomes = resolveRangeReferences(
        target,
        rawReversal.outcomeRangeIds,
        `${reversalPath}.outcomeRangeIds`,
        ranges,
        referencedRangeIds,
        caseId,
      );
      if (
        expectations.length > 0
        && outcomes.length > 0
        && !rangesAreOrdered(expectations, outcomes)
      ) {
        addIssue(
          target,
          "error",
          "REVERSAL_EXPECTATION_NOT_BEFORE_OUTCOME",
          "反转的预期证据必须早于结果证据。",
          reversalPath,
          { caseId },
        );
      }
      checkNonEmptyText(
        target,
        rawReversal.audienceExpectation,
        `${reversalPath}.audienceExpectation`,
        "REVERSAL_EXPECTATION_MISSING",
        caseId,
      );
      checkNonEmptyText(
        target,
        rawReversal.actualOutcome,
        `${reversalPath}.actualOutcome`,
        "REVERSAL_OUTCOME_MISSING",
        caseId,
      );
      checkNonEmptyText(
        target,
        rawReversal.rationale,
        `${reversalPath}.rationale`,
        "REVERSAL_RATIONALE_MISSING",
        caseId,
      );
    });
    if (availableTechniques.has("reversal") && authenticReversalCount === 0) {
      addIssue(
        target,
        "error",
        "AUTHENTIC_REVERSAL_MISSING",
        "标记为可用的 reversal 必须有 authentic 标注。",
        `${casePath}.reversals`,
        { caseId },
      );
    }
    if (unavailableTechniques.has("reversal") && falseReversalCount === 0) {
      addIssue(
        target,
        "error",
        "FALSE_REVERSAL_NEGATIVE_MISSING",
        "标记为不可用的 reversal 必须有 false_positive 负例。",
        `${casePath}.reversals`,
        { caseId },
      );
    }
    if (unavailableTechniques.has("reversal") && authenticReversalCount > 0) {
      addIssue(
        target,
        "error",
        "REVERSAL_AVAILABILITY_CONFLICT",
        "存在 authentic 反转时不能把 reversal 标记为不可用。",
        `${casePath}.techniques`,
        { caseId },
      );
    }

    const rawBrollPairs = checkArray(
      target,
      rawCase.brollPairs,
      `${casePath}.brollPairs`,
      "BROLL_PAIRS_INVALID",
      caseId,
    );
    rawBrollPairs.forEach((rawPair, pairIndex) => {
      const pairPath = `${casePath}.brollPairs[${pairIndex}]`;
      if (!checkObject(target, rawPair, pairPath, "BROLL_PAIR_INVALID")) return;
      checkUnknownKeys(
        target,
        rawPair,
        ["id", "relation", "dialogueRangeId", "visualRangeId", "rationale"],
        pairPath,
        caseId,
      );
      registerId(target, allIds, rawPair.id, `${pairPath}.id`, caseId);
      const relation = nonEmptyString(rawPair.relation);
      if (relation === "relevant") globalCoverage.relevantBroll += 1;
      else if (relation === "unrelated") globalCoverage.unrelatedBroll += 1;
      else {
        addIssue(
          target,
          "error",
          "BROLL_RELATION_INVALID",
          "relation 必须为 relevant 或 unrelated。",
          `${pairPath}.relation`,
          { caseId },
        );
      }
      const dialogue = resolveRangeReferences(
        target,
        [rawPair.dialogueRangeId],
        `${pairPath}.dialogueRangeId`,
        ranges,
        referencedRangeIds,
        caseId,
      )[0];
      const visual = resolveRangeReferences(
        target,
        [rawPair.visualRangeId],
        `${pairPath}.visualRangeId`,
        ranges,
        referencedRangeIds,
        caseId,
      )[0];
      if (dialogue && visual && dialogue.id === visual.id) {
        addIssue(
          target,
          "error",
          "BROLL_SELF_PAIR",
          "对白范围与 B-roll 视觉范围不能是同一个 range。",
          pairPath,
          { caseId },
        );
      }
      checkNonEmptyText(
        target,
        rawPair.rationale,
        `${pairPath}.rationale`,
        "BROLL_RATIONALE_MISSING",
        caseId,
      );
    });

    const caseCutKinds = new Set<string>();
    const rawCutPoints = checkArray(
      target,
      rawCase.cutPoints,
      `${casePath}.cutPoints`,
      "CUT_POINTS_INVALID",
      caseId,
    );
    rawCutPoints.forEach((rawCut, cutIndex) => {
      const cutPath = `${casePath}.cutPoints[${cutIndex}]`;
      if (!checkObject(target, rawCut, cutPath, "CUT_POINT_INVALID")) return;
      checkUnknownKeys(
        target,
        rawCut,
        ["id", "kind", "materialKey", "atSec", "rationale"],
        cutPath,
        caseId,
      );
      registerId(target, allIds, rawCut.id, `${cutPath}.id`, caseId);
      const kind = nonEmptyString(rawCut.kind);
      if (kind === "allowed") {
        globalCoverage.allowedCut += 1;
        caseCutKinds.add(kind);
      } else if (kind === "forbidden") {
        globalCoverage.forbiddenCut += 1;
        caseCutKinds.add(kind);
      } else {
        addIssue(
          target,
          "error",
          "CUT_POINT_KIND_INVALID",
          "kind 必须为 allowed 或 forbidden。",
          `${cutPath}.kind`,
          { caseId },
        );
      }
      const materialKey = checkMaterialReference(
        target,
        rawCut.materialKey,
        `${cutPath}.materialKey`,
        datasetMaterials,
        caseMaterials,
        caseId,
      );
      validateTimePoint(
        target,
        rawCut.atSec,
        `${cutPath}.atSec`,
        materialKey,
        datasetMaterials,
        caseId,
      );
      checkNonEmptyText(
        target,
        rawCut.rationale,
        `${cutPath}.rationale`,
        "CUT_POINT_RATIONALE_MISSING",
        caseId,
      );
    });
    for (const kind of ["allowed", "forbidden"]) {
      if (!caseCutKinds.has(kind)) {
        addIssue(
          target,
          "error",
          "CUT_POINT_KIND_MISSING",
          `case 缺少 ${kind} 切点。`,
          `${casePath}.cutPoints`,
          { caseId },
        );
      }
    }

    const caseMusicKinds = new Set<string>();
    const rawMusicWindows = checkArray(
      target,
      rawCase.musicWindows,
      `${casePath}.musicWindows`,
      "MUSIC_WINDOWS_INVALID",
      caseId,
    );
    rawMusicWindows.forEach((rawWindow, windowIndex) => {
      const windowPath = `${casePath}.musicWindows[${windowIndex}]`;
      if (
        !checkObject(
          target,
          rawWindow,
          windowPath,
          "MUSIC_WINDOW_INVALID",
        )
      ) return;
      checkUnknownKeys(
        target,
        rawWindow,
        [
          "id",
          "kind",
          "materialKey",
          "startSec",
          "endSec",
          "emotion",
          "rationale",
        ],
        windowPath,
        caseId,
      );
      registerId(target, allIds, rawWindow.id, `${windowPath}.id`, caseId);
      const kind = nonEmptyString(rawWindow.kind);
      if (kind === "entry") {
        globalCoverage.musicEntry += 1;
        caseMusicKinds.add(kind);
      } else if (kind === "exit") {
        globalCoverage.musicExit += 1;
        caseMusicKinds.add(kind);
      } else if (kind === "emotion_change") {
        globalCoverage.musicEmotionChange += 1;
        caseMusicKinds.add(kind);
        checkNonEmptyText(
          target,
          rawWindow.emotion,
          `${windowPath}.emotion`,
          "MUSIC_EMOTION_MISSING",
          caseId,
        );
      } else {
        addIssue(
          target,
          "error",
          "MUSIC_WINDOW_KIND_INVALID",
          "kind 必须为 entry、exit 或 emotion_change。",
          `${windowPath}.kind`,
          { caseId },
        );
      }
      if (
        rawWindow.emotion !== undefined
        && !nonEmptyString(rawWindow.emotion)
      ) {
        addIssue(
          target,
          "error",
          "MUSIC_EMOTION_INVALID",
          "emotion 存在时必须是非空字符串。",
          `${windowPath}.emotion`,
          { caseId },
        );
      }
      const materialKey = checkMaterialReference(
        target,
        rawWindow.materialKey,
        `${windowPath}.materialKey`,
        datasetMaterials,
        caseMaterials,
        caseId,
      );
      validateTimeRange(
        target,
        rawWindow,
        windowPath,
        materialKey,
        datasetMaterials,
        caseId,
      );
      checkNonEmptyText(
        target,
        rawWindow.rationale,
        `${windowPath}.rationale`,
        "MUSIC_RATIONALE_MISSING",
        caseId,
      );
    });
    for (const kind of ["entry", "exit", "emotion_change"]) {
      if (!caseMusicKinds.has(kind)) {
        addIssue(
          target,
          "error",
          "MUSIC_WINDOW_KIND_MISSING",
          `case 缺少 ${kind} 音乐窗口。`,
          `${casePath}.musicWindows`,
          { caseId },
        );
      }
    }

    const humanReference = rawCase.humanReference;
    if (
      checkObject(
        target,
        humanReference,
        `${casePath}.humanReference`,
        "HUMAN_REFERENCE_INVALID",
      )
    ) {
      checkUnknownKeys(
        target,
        humanReference,
        ["summary", "notes", "frameAccurateReplicationRequired"],
        `${casePath}.humanReference`,
        caseId,
      );
      checkNonEmptyText(
        target,
        humanReference.summary,
        `${casePath}.humanReference.summary`,
        "HUMAN_REFERENCE_SUMMARY_MISSING",
        caseId,
      );
      validateStringList(
        target,
        humanReference.notes,
        `${casePath}.humanReference.notes`,
        {
          caseId,
          missingCode: "HUMAN_REFERENCE_NOTES_MISSING",
          invalidCode: "HUMAN_REFERENCE_NOTE_INVALID",
        },
      );
      if (humanReference.frameAccurateReplicationRequired !== false) {
        addIssue(
          target,
          "error",
          "FRAME_EXACT_REFERENCE_FORBIDDEN",
          "人工参考只描述意图，不得要求系统逐帧复刻。",
          `${casePath}.humanReference.frameAccurateReplicationRequired`,
          { caseId },
        );
      }
    }

    for (const range of ranges.values()) {
      if (!referencedRangeIds.has(range.id)) {
        addIssue(
          target,
          "warning",
          "UNUSED_RANGE",
          `范围 ${range.id} 没有被任何标注引用。`,
          range.path,
          { caseId, materialKey: range.materialKey },
        );
      }
    }
  });

  for (const split of EDITORIAL_CASE_SPLITS) {
    if ((splitCounts.get(split) || 0) === 0) {
      addIssue(
        target,
        "error",
        "CASE_SPLIT_MISSING",
        `至少需要一个 ${split} case。`,
        "$.cases",
      );
    }
  }
  const devEvents = splitEvents.get("dev") || new Set<string>();
  const holdoutEvents = splitEvents.get("holdout") || new Set<string>();
  for (const eventKey of devEvents) {
    if (holdoutEvents.has(eventKey)) {
      addIssue(
        target,
        "error",
        "DEV_HOLDOUT_EVENT_OVERLAP",
        `事件 ${eventKey} 同时出现在 dev 和 holdout，存在评测泄漏。`,
        "$.cases",
      );
    }
  }
  const devMaterials = splitMaterials.get("dev") || new Set<string>();
  const holdoutMaterials = splitMaterials.get("holdout") || new Set<string>();
  for (const materialKey of devMaterials) {
    if (holdoutMaterials.has(materialKey)) {
      addIssue(
        target,
        "error",
        "DEV_HOLDOUT_MATERIAL_OVERLAP",
        `素材 ${materialKey} 同时出现在 dev 和 holdout，存在评测泄漏。`,
        "$.cases",
        { materialKey },
      );
    }
  }
  reportDevHoldoutMaterialIdentityOverlaps(
    target,
    materialFileUsages,
    "DEV_HOLDOUT_MATERIAL_FILE_OVERLAP",
    "文件",
  );
  reportDevHoldoutMaterialIdentityOverlaps(
    target,
    materialSha256Usages,
    "DEV_HOLDOUT_MATERIAL_SHA256_OVERLAP",
    " SHA-256",
  );

  const coverageChecks: Array<[number, string, string]> = [
    [
      globalCoverage.setupPayoff,
      "SETUP_PAYOFF_COVERAGE_MISSING",
      "固定集至少需要一个 setup/payoff 配对。",
    ],
    [
      globalCoverage.authenticReversal,
      "AUTHENTIC_REVERSAL_COVERAGE_MISSING",
      "固定集至少需要一个真实反转。",
    ],
    [
      globalCoverage.falseReversal,
      "FALSE_REVERSAL_COVERAGE_MISSING",
      "固定集至少需要一个伪反转负例。",
    ],
    [
      globalCoverage.relevantBroll,
      "RELEVANT_BROLL_COVERAGE_MISSING",
      "固定集至少需要一个相关 B-roll 配对。",
    ],
    [
      globalCoverage.unrelatedBroll,
      "UNRELATED_BROLL_COVERAGE_MISSING",
      "固定集至少需要一个不相关 B-roll 配对。",
    ],
    [
      globalCoverage.allowedCut,
      "ALLOWED_CUT_COVERAGE_MISSING",
      "固定集至少需要一个允许切点。",
    ],
    [
      globalCoverage.forbiddenCut,
      "FORBIDDEN_CUT_COVERAGE_MISSING",
      "固定集至少需要一个禁止切点。",
    ],
    [
      globalCoverage.musicEntry,
      "MUSIC_ENTRY_COVERAGE_MISSING",
      "固定集至少需要一个音乐进入窗口。",
    ],
    [
      globalCoverage.musicExit,
      "MUSIC_EXIT_COVERAGE_MISSING",
      "固定集至少需要一个音乐退出窗口。",
    ],
    [
      globalCoverage.musicEmotionChange,
      "MUSIC_EMOTION_COVERAGE_MISSING",
      "固定集至少需要一个音乐情绪变化窗口。",
    ],
  ];
  for (const [count, code, message] of coverageChecks) {
    if (count === 0) {
      addIssue(target, "error", code, message, "$.cases");
    }
  }

  if (rawCases.length < 5) {
    addIssue(
      target,
      options.requireM0Targets ? "error" : "warning",
      "CASE_COUNT_BELOW_M0_TARGET",
      `当前 ${rawCases.length} 个 case，M0 退出目标至少为 5 个事件 case。`,
      "$.cases",
    );
  }
  if (devEvents.size < 3) {
    addIssue(
      target,
      options.requireM0Targets ? "error" : "warning",
      "DEV_EVENT_COUNT_BELOW_TARGET",
      `当前 ${devEvents.size} 个 Dev 事件，固定集目标为 3 个。`,
      "$.cases",
    );
  }
  if (holdoutEvents.size < 2) {
    addIssue(
      target,
      options.requireM0Targets ? "error" : "warning",
      "HOLDOUT_EVENT_COUNT_BELOW_TARGET",
      `当前 ${holdoutEvents.size} 个 Holdout 事件，固定集目标至少为 2 个。`,
      "$.cases",
    );
  }

  return {
    valid: target.errors.length === 0,
    manifestId,
    datasetId,
    ...(digest ? { digest } : {}),
    ...target,
  };
}

export const validateEditorialCasesManifest = validateEditorialCases;
