import path from "node:path";
import type { PersonAppearance } from "../../src/types";
import type { IdentityGroundTruthItem } from "./vlog-quality-evaluator";
import type { CalibrationStorageClass } from "./hardware-calibration";

export type VlogShotRole =
  | "wide"
  | "person"
  | "action"
  | "detail"
  | "reaction";

export type VlogMaterialTrait =
  | "blurry"
  | "shaky"
  | "duplicate"
  | "silent"
  | "noisy"
  | "multi_person"
  | "back_view"
  | "occlusion"
  | "voice_over"
  | "lookalike_negative";

export type VlogIdentityCondition =
  | "outfit_change"
  | "side_face"
  | "lighting_change";

export type VlogEvaluationDatasetProfile =
  | "full_vlog"
  | "identity_bootstrap";

export type VlogIdentityLabel = {
  id: string;
  personKey: string;
  startSec: number;
  endSec: number;
  focusBounds?: {
    x: number;
    y: number;
    width: number;
    height: number;
  };
  conditions?: VlogIdentityCondition[];
};

export type VlogEvaluationMaterialWorkload = {
  sizeBytes: number;
  averageBitrateMbps: number;
  width: number;
  height: number;
  fps: number;
  codec: string;
  bitDepth: number;
  audioChannels?: number;
  storageClass: CalibrationStorageClass;
};

export type VlogEvaluationMaterial = {
  key: string;
  file: string;
  durationSec: number;
  orientation: "landscape" | "portrait";
  eventKey?: string;
  shotRoles: VlogShotRole[];
  traits: VlogMaterialTrait[];
  identities: VlogIdentityLabel[];
  /**
   * Frozen M0 workload metadata. It is optional for legacy/identity manifests;
   * the editorial evaluation runner can require it for a formal baseline.
   */
  workload?: VlogEvaluationMaterialWorkload;
  /**
   * Full media content digest. Computing it is deliberately opt-in because
   * fixed datasets can contain tens of GiB.
   */
  sha256?: string;
};

export type VlogEvaluationDatasetManifest = {
  version: 1;
  id: string;
  title?: string;
  profile?: VlogEvaluationDatasetProfile;
  materials: VlogEvaluationMaterial[];
};

export type VlogEvaluationMediaProbe = {
  materialKey: string;
  absolutePath: string;
  exists: boolean;
  durationSec?: number;
  sizeBytes?: number;
  averageBitrateMbps?: number;
  width?: number;
  height?: number;
  fps?: number;
  codec?: string;
  bitDepth?: number;
  hasAudio?: boolean;
  audioChannels?: number;
  sha256?: string;
  error?: string;
};

export type VlogEvaluationDatasetIssue = {
  code: string;
  severity: "warning" | "error";
  message: string;
  materialKey?: string;
};

export type VlogEvaluationDatasetReport = {
  valid: boolean;
  datasetId: string;
  profile: VlogEvaluationDatasetProfile;
  stats: {
    materialCount: number;
    probedMaterialCount: number;
    workloadMaterialCount: number;
    digestedMaterialCount: number;
    totalDurationSec: number;
    declaredTotalBytes: number;
    storageClassCounts: Partial<Record<CalibrationStorageClass, number>>;
    landscapeCount: number;
    portraitCount: number;
    identityLabelCount: number;
    personCount: number;
    crossVideoPersonCount: number;
  };
  issues: VlogEvaluationDatasetIssue[];
};

export type ValidateVlogEvaluationDatasetOptions = {
  requireFileProbes?: boolean;
  /**
   * Limits mandatory file probes to the material keys selected for this run.
   * Manifest-level workload/SHA declarations are still validated for all
   * materials.
   */
  requiredProbeMaterialKeys?: readonly string[];
  requireMediaWorkload?: boolean;
  requireMaterialSha256?: boolean;
};

export type BuildDatasetIdentityGroundTruthInput = {
  manifest: VlogEvaluationDatasetManifest;
  appearances: PersonAppearance[];
  videoIdByMaterialKey: Record<string, string>;
};

export type DatasetIdentityGroundTruthResult = {
  items: IdentityGroundTruthItem[];
  unmappedMaterialKeys: string[];
  unmatchedLabelIds: string[];
};

const REQUIRED_SHOT_ROLES: VlogShotRole[] = [
  "wide",
  "person",
  "action",
  "detail",
  "reaction",
];

const REQUIRED_TRAITS: VlogMaterialTrait[] = [
  "blurry",
  "shaky",
  "duplicate",
  "silent",
  "noisy",
  "multi_person",
  "back_view",
  "occlusion",
  "voice_over",
  "lookalike_negative",
];

const REQUIRED_IDENTITY_CONDITIONS: VlogIdentityCondition[] = [
  "outfit_change",
  "side_face",
  "lighting_change",
];

const CALIBRATION_STORAGE_CLASSES: CalibrationStorageClass[] = [
  "local_ssd",
  "local_hdd",
  "external",
  "network",
  "unknown",
];

function finitePositive(value: unknown): value is number {
  return Number.isFinite(value) && Number(value) > 0;
}

function finitePositiveInteger(value: unknown): value is number {
  return finitePositive(value) && Number.isInteger(value);
}

function normalizedCodec(value: unknown): string {
  return String(value || "").trim().toLocaleLowerCase();
}

function valuesDiffer(
  declared: number | undefined,
  observed: number | undefined,
  absoluteTolerance = 0,
  relativeTolerance = 0,
): boolean {
  if (!finitePositive(declared) || !finitePositive(observed)) return false;
  const difference = Math.abs(declared - observed);
  return difference > Math.max(
    absoluteTolerance,
    Math.abs(declared) * relativeTolerance,
  );
}

function uniqueStrings(values: unknown): string[] {
  return [...new Set(
    (Array.isArray(values) ? values : [])
      .map((value) => String(value || "").trim())
      .filter(Boolean),
  )];
}

export function isPortableVlogMaterialPath(
  value: unknown,
): value is string {
  if (
    typeof value !== "string"
    || !value
    || value !== value.trim()
    || /[\u0000-\u001f<>:"|?*]/.test(value)
    || path.posix.isAbsolute(value)
    || path.win32.isAbsolute(value)
  ) {
    return false;
  }
  const parts = value.split(/[\\/]/);
  return !parts.some((part) => {
    if (
      part === ""
      || part === "."
      || part === ".."
      || /[ .]$/.test(part)
    ) {
      return true;
    }
    const basename = part.normalize("NFC").toLowerCase().split(".", 1)[0];
    return /^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])$/.test(
      basename,
    );
  });
}

function validFocusBounds(
  value: VlogIdentityLabel["focusBounds"] | PersonAppearance["focusBounds"],
): value is NonNullable<VlogIdentityLabel["focusBounds"]> {
  return Boolean(
    value
    && Number.isFinite(value.x)
    && Number.isFinite(value.y)
    && finitePositive(value.width)
    && finitePositive(value.height)
    && value.x >= 0
    && value.y >= 0
    && value.x + value.width <= 1.001
    && value.y + value.height <= 1.001,
  );
}

function probedOrientation(
  probe: VlogEvaluationMediaProbe | undefined,
): "landscape" | "portrait" | undefined {
  if (
    !probe
    || !finitePositive(probe.width)
    || !finitePositive(probe.height)
    || probe.width === probe.height
  ) {
    return undefined;
  }
  return probe.width > probe.height ? "landscape" : "portrait";
}

function addIssue(
  issues: VlogEvaluationDatasetIssue[],
  code: string,
  severity: VlogEvaluationDatasetIssue["severity"],
  message: string,
  materialKey?: string,
): void {
  issues.push({
    code,
    severity,
    message,
    ...(materialKey ? { materialKey } : {}),
  });
}

export function validateVlogEvaluationDataset(
  manifest: VlogEvaluationDatasetManifest,
  probes: VlogEvaluationMediaProbe[] = [],
  options: ValidateVlogEvaluationDatasetOptions = {},
): VlogEvaluationDatasetReport {
  const issues: VlogEvaluationDatasetIssue[] = [];
  const materials = Array.isArray(manifest?.materials) ? manifest.materials : [];
  const datasetId = String(manifest?.id || "").trim();
  const profile = manifest?.profile || "full_vlog";
  const fullVlogProfile = profile === "full_vlog";
  if (manifest?.version !== 1) {
    addIssue(issues, "VERSION_UNSUPPORTED", "error", "测试集 manifest.version 必须为 1。");
  }
  if (!datasetId) {
    addIssue(issues, "DATASET_ID_MISSING", "error", "测试集缺少稳定 id。");
  }
  if (profile !== "full_vlog" && profile !== "identity_bootstrap") {
    addIssue(issues, "PROFILE_UNSUPPORTED", "error", "测试集 profile 不受支持。");
  }
  if (materials.length < 10 || materials.length > 20) {
    addIssue(
      issues,
      "MATERIAL_COUNT_OUT_OF_RANGE",
      "error",
      `固定测试集需要 10～20 条素材，当前为 ${materials.length} 条。`,
    );
  }

  const probesByKey = new Map(probes.map((probe) => [probe.materialKey, probe]));
  const requiredProbeMaterialKeys = options.requiredProbeMaterialKeys
    ? new Set(options.requiredProbeMaterialKeys)
    : undefined;
  const materialKeys = new Set<string>();
  const traitSet = new Set<string>();
  const personMaterialKeys = new Map<string, Set<string>>();
  const personConditions = new Map<string, Set<string>>();
  const eventRoles = new Map<string, Set<string>>();
  let totalDurationSec = 0;
  let landscapeCount = 0;
  let portraitCount = 0;
  let identityLabelCount = 0;
  let hasChinesePath = false;
  let hasSpacePath = false;
  let probedMaterialCount = 0;
  let workloadMaterialCount = 0;
  let digestedMaterialCount = 0;
  let declaredTotalBytes = 0;
  const storageClassCounts: Partial<
    Record<CalibrationStorageClass, number>
  > = {};

  for (const material of materials) {
    const key = String(material?.key || "").trim();
    const file = String(material?.file || "");
    if (!key) {
      addIssue(issues, "MATERIAL_KEY_MISSING", "error", "素材缺少稳定 key。");
      continue;
    }
    if (materialKeys.has(key)) {
      addIssue(issues, "MATERIAL_KEY_DUPLICATE", "error", `素材 key 重复：${key}。`, key);
    }
    materialKeys.add(key);
    if (!isPortableVlogMaterialPath(file)) {
      addIssue(
        issues,
        "MATERIAL_PATH_UNSAFE",
        "error",
        "素材路径必须是跨平台安全相对路径，且不能使用 Windows 非便携名称。",
        key,
      );
    }
    hasChinesePath ||= /[\u3400-\u9fff]/.test(file);
    hasSpacePath ||= /\s/.test(file);

    const probe = probesByKey.get(key);
    if (probe) probedMaterialCount += 1;
    if (
      options.requireFileProbes
      && (!requiredProbeMaterialKeys || requiredProbeMaterialKeys.has(key))
      && !probe
    ) {
      addIssue(issues, "MEDIA_NOT_PROBED", "error", "素材没有文件探测结果。", key);
    } else if (probe && !probe.exists) {
      addIssue(issues, "MEDIA_FILE_MISSING", "error", "素材文件不存在。", key);
    } else if (probe?.error) {
      addIssue(issues, "MEDIA_PROBE_FAILED", "error", `媒体探测失败：${probe.error}`, key);
    }
    if (
      options.requireMediaWorkload
      && probe
      && probe.exists
      && !probe.error
    ) {
      if (!finitePositive(probe.width) || !finitePositive(probe.height)) {
        addIssue(
          issues,
          "MEDIA_VIDEO_STREAM_MISSING",
          "error",
          "正式基线探测结果缺少有效视频流或视频尺寸。",
          key,
        );
      }
      if (!finitePositive(probe.fps)) {
        addIssue(
          issues,
          "MEDIA_PROBE_FPS_MISSING",
          "error",
          "正式基线探测结果缺少有效 fps。",
          key,
        );
      }
      if (!normalizedCodec(probe.codec)) {
        addIssue(
          issues,
          "MEDIA_PROBE_CODEC_MISSING",
          "error",
          "正式基线探测结果缺少 codec。",
          key,
        );
      }
      if (!finitePositiveInteger(probe.bitDepth)) {
        addIssue(
          issues,
          "MEDIA_PROBE_BIT_DEPTH_MISSING",
          "error",
          "正式基线探测结果缺少有效位深。",
          key,
        );
      }
    }

    const durationSec = finitePositive(probe?.durationSec)
      ? probe.durationSec
      : finitePositive(material?.durationSec)
        ? material.durationSec
        : 0;
    if (durationSec <= 0) {
      addIssue(issues, "MATERIAL_DURATION_INVALID", "error", "素材时长无效。", key);
    }
    totalDurationSec += durationSec;
    if (
      finitePositive(probe?.durationSec)
      && finitePositive(material?.durationSec)
      && Math.abs(probe.durationSec - material.durationSec) > 1
    ) {
      addIssue(
        issues,
        "MATERIAL_DURATION_DRIFT",
        "warning",
        `声明时长与实测相差 ${Math.abs(probe.durationSec - material.durationSec).toFixed(2)} 秒。`,
        key,
      );
    }

    const actualOrientation = probedOrientation(probe);
    const orientation = actualOrientation || material?.orientation;
    if (orientation === "landscape") landscapeCount += 1;
    else if (orientation === "portrait") portraitCount += 1;
    else {
      addIssue(issues, "MATERIAL_ORIENTATION_INVALID", "error", "素材方向必须为横屏或竖屏。", key);
    }
    if (actualOrientation && material?.orientation !== actualOrientation) {
      addIssue(
        issues,
        "MATERIAL_ORIENTATION_MISMATCH",
        "error",
        `声明方向 ${material?.orientation || "(缺失)"} 与实测 ${actualOrientation} 不一致。`,
        key,
      );
    }

    const workload = material?.workload;
    if (!workload) {
      if (options.requireMediaWorkload) {
        addIssue(
          issues,
          "MATERIAL_WORKLOAD_MISSING",
          "error",
          "正式基线素材必须冻结文件大小、码率、尺寸、fps、codec、位深和存储类型。",
          key,
        );
      }
    } else {
      workloadMaterialCount += 1;
      if (!finitePositiveInteger(workload.sizeBytes)) {
        addIssue(
          issues,
          "MATERIAL_WORKLOAD_SIZE_INVALID",
          "error",
          "workload.sizeBytes 必须是正整数。",
          key,
        );
      } else {
        declaredTotalBytes += workload.sizeBytes;
      }
      if (!finitePositive(workload.averageBitrateMbps)) {
        addIssue(
          issues,
          "MATERIAL_WORKLOAD_BITRATE_INVALID",
          "error",
          "workload.averageBitrateMbps 必须是正数。",
          key,
        );
      }
      if (
        !finitePositiveInteger(workload.width)
        || !finitePositiveInteger(workload.height)
      ) {
        addIssue(
          issues,
          "MATERIAL_WORKLOAD_DIMENSIONS_INVALID",
          "error",
          "workload.width / height 必须是正整数。",
          key,
        );
      }
      if (!finitePositive(workload.fps)) {
        addIssue(
          issues,
          "MATERIAL_WORKLOAD_FPS_INVALID",
          "error",
          "workload.fps 必须是正数。",
          key,
        );
      }
      if (!normalizedCodec(workload.codec)) {
        addIssue(
          issues,
          "MATERIAL_WORKLOAD_CODEC_INVALID",
          "error",
          "workload.codec 不能为空。",
          key,
        );
      }
      if (
        !finitePositiveInteger(workload.bitDepth)
        || workload.bitDepth < 8
        || workload.bitDepth > 32
      ) {
        addIssue(
          issues,
          "MATERIAL_WORKLOAD_BIT_DEPTH_INVALID",
          "error",
          "workload.bitDepth 必须是 8～32 的整数。",
          key,
        );
      }
      if (
        workload.audioChannels !== undefined
        && !finitePositiveInteger(workload.audioChannels)
      ) {
        addIssue(
          issues,
          "MATERIAL_WORKLOAD_AUDIO_CHANNELS_INVALID",
          "error",
          "workload.audioChannels 必须是正整数。",
          key,
        );
      }
      if (!CALIBRATION_STORAGE_CLASSES.includes(workload.storageClass)) {
        addIssue(
          issues,
          "MATERIAL_WORKLOAD_STORAGE_CLASS_INVALID",
          "error",
          "workload.storageClass 不受支持。",
          key,
        );
      } else {
        storageClassCounts[workload.storageClass] =
          (storageClassCounts[workload.storageClass] || 0) + 1;
        if (
          options.requireMediaWorkload
          && workload.storageClass === "unknown"
        ) {
          addIssue(
            issues,
            "MATERIAL_WORKLOAD_STORAGE_CLASS_UNRESOLVED",
            "error",
            "正式基线不能使用 unknown storageClass。",
            key,
          );
        }
      }

      if (
        finitePositive(probe?.sizeBytes)
        && finitePositive(workload.sizeBytes)
        && probe.sizeBytes !== workload.sizeBytes
      ) {
        addIssue(
          issues,
          "MATERIAL_WORKLOAD_SIZE_MISMATCH",
          "error",
          `声明大小 ${workload.sizeBytes} 与实测 ${probe.sizeBytes} 不一致。`,
          key,
        );
      }
      if (
        valuesDiffer(
          workload.averageBitrateMbps,
          probe?.averageBitrateMbps,
          0.1,
          0.01,
        )
      ) {
        addIssue(
          issues,
          "MATERIAL_WORKLOAD_BITRATE_MISMATCH",
          "error",
          "声明平均码率与实测结果不一致。",
          key,
        );
      }
      if (
        finitePositive(probe?.width)
        && finitePositive(probe?.height)
        && (
          workload.width !== probe.width
          || workload.height !== probe.height
        )
      ) {
        addIssue(
          issues,
          "MATERIAL_WORKLOAD_DIMENSIONS_MISMATCH",
          "error",
          `声明尺寸 ${workload.width}×${workload.height} 与实测 `
            + `${probe.width}×${probe.height} 不一致。`,
          key,
        );
      }
      if (valuesDiffer(workload.fps, probe?.fps, 0.01, 0.001)) {
        addIssue(
          issues,
          "MATERIAL_WORKLOAD_FPS_MISMATCH",
          "error",
          `声明 fps ${workload.fps} 与实测 ${probe?.fps} 不一致。`,
          key,
        );
      }
      if (
        normalizedCodec(probe?.codec)
        && normalizedCodec(workload.codec) !== normalizedCodec(probe?.codec)
      ) {
        addIssue(
          issues,
          "MATERIAL_WORKLOAD_CODEC_MISMATCH",
          "error",
          `声明 codec ${workload.codec} 与实测 ${probe?.codec} 不一致。`,
          key,
        );
      }
      if (
        finitePositiveInteger(probe?.bitDepth)
        && workload.bitDepth !== probe.bitDepth
      ) {
        addIssue(
          issues,
          "MATERIAL_WORKLOAD_BIT_DEPTH_MISMATCH",
          "error",
          `声明位深 ${workload.bitDepth} 与实测 ${probe?.bitDepth} 不一致。`,
          key,
        );
      }
      if (
        finitePositiveInteger(probe?.audioChannels)
        && workload.audioChannels !== probe.audioChannels
      ) {
        addIssue(
          issues,
          "MATERIAL_WORKLOAD_AUDIO_CHANNELS_MISMATCH",
          "error",
          `声明声道 ${workload.audioChannels ?? "(缺失)"} 与实测 `
            + `${probe.audioChannels} 不一致。`,
          key,
        );
      }
    }

    const materialSha256 = String(material?.sha256 || "").trim();
    if (!materialSha256) {
      if (options.requireMaterialSha256) {
        addIssue(
          issues,
          "MATERIAL_SHA256_MISSING",
          "error",
          "正式基线素材必须保存完整媒体 SHA-256。",
          key,
        );
      }
    } else if (!/^[a-f0-9]{64}$/i.test(materialSha256)) {
      addIssue(
        issues,
        "MATERIAL_SHA256_INVALID",
        "error",
        "素材 sha256 必须是 64 位十六进制。",
        key,
      );
    } else {
      digestedMaterialCount += 1;
      if (
        probe?.sha256
        && materialSha256.toLocaleLowerCase()
          !== probe.sha256.toLocaleLowerCase()
      ) {
        addIssue(
          issues,
          "MATERIAL_SHA256_MISMATCH",
          "error",
          "声明 SHA-256 与实测媒体内容不一致。",
          key,
        );
      }
    }

    const roles = uniqueStrings(material?.shotRoles);
    if (roles.length === 0) {
      addIssue(issues, "SHOT_ROLE_MISSING", "error", "素材至少需要一个镜头角色。", key);
    }
    for (const role of roles) {
      if (!REQUIRED_SHOT_ROLES.includes(role as VlogShotRole)) {
        addIssue(issues, "SHOT_ROLE_INVALID", "error", `未知镜头角色：${role}。`, key);
      }
    }
    const eventKey = String(material?.eventKey || "").trim();
    if (eventKey) {
      const roleSet = eventRoles.get(eventKey) || new Set<string>();
      roles.forEach((role) => roleSet.add(role));
      eventRoles.set(eventKey, roleSet);
    }
    const materialTraits = uniqueStrings(material?.traits);
    for (const trait of materialTraits) {
      if (!REQUIRED_TRAITS.includes(trait as VlogMaterialTrait)) {
        addIssue(issues, "MATERIAL_TRAIT_INVALID", "error", `未知素材特征：${trait}。`, key);
      }
      traitSet.add(trait);
    }

    const labelIds = new Set<string>();
    for (const label of Array.isArray(material?.identities) ? material.identities : []) {
      const labelId = String(label?.id || "").trim();
      const personKey = String(label?.personKey || "").trim();
      identityLabelCount += 1;
      if (!labelId || labelIds.has(labelId)) {
        addIssue(
          issues,
          "IDENTITY_LABEL_ID_INVALID",
          "error",
          "同一素材内人物标注 id 缺失或重复。",
          key,
        );
      }
      labelIds.add(labelId);
      if (!personKey) {
        addIssue(issues, "IDENTITY_PERSON_KEY_MISSING", "error", "人物标注缺少 personKey。", key);
        continue;
      }
      if (
        !finitePositive(label?.endSec)
        || !Number.isFinite(label?.startSec)
        || label.startSec < 0
        || label.endSec <= label.startSec
        || (durationSec > 0 && label.endSec > durationSec + 0.001)
      ) {
        addIssue(issues, "IDENTITY_RANGE_INVALID", "error", "人物真值时间范围无效或越过素材。", key);
      }
      if (label?.focusBounds && !validFocusBounds(label.focusBounds)) {
        addIssue(
          issues,
          "IDENTITY_FOCUS_INVALID",
          "error",
          "人物真值区域必须是 0～1 内的有效归一化矩形。",
          key,
        );
      }
      if (
        materialTraits.includes("multi_person")
        && !validFocusBounds(label?.focusBounds)
      ) {
        addIssue(
          issues,
          "IDENTITY_FOCUS_MISSING",
          "error",
          "多人同框素材的人物真值必须提供 focusBounds。",
          key,
        );
      }
      const materialSet = personMaterialKeys.get(personKey) || new Set<string>();
      materialSet.add(key);
      personMaterialKeys.set(personKey, materialSet);
      const conditionSet = personConditions.get(personKey) || new Set<string>();
      for (const condition of uniqueStrings(label?.conditions)) {
        if (!REQUIRED_IDENTITY_CONDITIONS.includes(condition as VlogIdentityCondition)) {
          addIssue(
            issues,
            "IDENTITY_CONDITION_INVALID",
            "error",
            `未知人物条件：${condition}。`,
            key,
          );
        }
        conditionSet.add(condition);
      }
      personConditions.set(personKey, conditionSet);
    }
  }

  if (totalDurationSec < 600 || totalDurationSec > 1_800) {
    addIssue(
      issues,
      "TOTAL_DURATION_OUT_OF_RANGE",
      "error",
      `素材总时长需要 10～30 分钟，当前为 ${(totalDurationSec / 60).toFixed(1)} 分钟。`,
    );
  }
  if (fullVlogProfile && (landscapeCount === 0 || portraitCount === 0)) {
    addIssue(issues, "ORIENTATION_MIX_MISSING", "error", "固定集必须同时包含横屏和竖屏素材。");
  }
  if (!hasChinesePath) {
    addIssue(issues, "CHINESE_PATH_MISSING", "error", "固定集必须包含中文路径。");
  }
  if (!hasSpacePath) {
    addIssue(issues, "SPACE_PATH_MISSING", "error", "固定集必须包含带空格路径。");
  }
  if (fullVlogProfile) {
    for (const trait of REQUIRED_TRAITS) {
      if (!traitSet.has(trait)) {
        addIssue(issues, "REQUIRED_TRAIT_MISSING", "error", `固定集缺少负样本特征：${trait}。`);
      }
    }
    const hasCompleteEvent = [...eventRoles.values()].some((roles) =>
      REQUIRED_SHOT_ROLES.every((role) => roles.has(role)));
    if (!hasCompleteEvent) {
      addIssue(
        issues,
        "EVENT_ROLE_COVERAGE_MISSING",
        "error",
        "至少一个 eventKey 必须覆盖全景、人物、动作、细节和反应镜头。",
      );
    }
  }
  const crossVideoPeople = [...personMaterialKeys.entries()]
    .filter(([, keys]) => keys.size >= 3);
  if (crossVideoPeople.length === 0) {
    addIssue(
      issues,
      "CROSS_VIDEO_PERSON_MISSING",
      "error",
      "至少一个人物必须出现在 3 条不同素材中。",
    );
  } else {
    const hasRequiredVariations = crossVideoPeople.some(([personKey]) => {
      const conditions = personConditions.get(personKey) || new Set<string>();
      return REQUIRED_IDENTITY_CONDITIONS.every((condition) => conditions.has(condition));
    });
    if (!hasRequiredVariations) {
      addIssue(
        issues,
        "IDENTITY_VARIATION_MISSING",
        "error",
        "跨素材主人物必须覆盖换衣、侧脸和光照变化。",
      );
    }
  }
  if (personMaterialKeys.size < 2) {
    addIssue(issues, "IDENTITY_NEGATIVE_PERSON_MISSING", "error", "固定集至少需要两个不同人物用于误合并负例。");
  }

  return {
    valid: !issues.some((issue) => issue.severity === "error"),
    datasetId,
    profile,
    stats: {
      materialCount: materials.length,
      probedMaterialCount,
      workloadMaterialCount,
      digestedMaterialCount,
      totalDurationSec: Math.round(totalDurationSec * 1_000) / 1_000,
      declaredTotalBytes,
      storageClassCounts,
      landscapeCount,
      portraitCount,
      identityLabelCount,
      personCount: personMaterialKeys.size,
      crossVideoPersonCount: crossVideoPeople.length,
    },
    issues,
  };
}

function overlapDuration(
  left: { startSec: number; endSec: number },
  right: { startSec: number; endSec: number },
): number {
  return Math.max(0, Math.min(left.endSec, right.endSec) - Math.max(left.startSec, right.startSec));
}

function spatialIou(
  left: NonNullable<VlogIdentityLabel["focusBounds"]>,
  right: NonNullable<PersonAppearance["focusBounds"]>,
): number {
  const intersectionWidth = Math.max(
    0,
    Math.min(left.x + left.width, right.x + right.width)
      - Math.max(left.x, right.x),
  );
  const intersectionHeight = Math.max(
    0,
    Math.min(left.y + left.height, right.y + right.height)
      - Math.max(left.y, right.y),
  );
  const intersection = intersectionWidth * intersectionHeight;
  const union = left.width * left.height + right.width * right.height - intersection;
  return union > 0 ? intersection / union : 0;
}

export function buildIdentityGroundTruthFromDataset(
  input: BuildDatasetIdentityGroundTruthInput,
): DatasetIdentityGroundTruthResult {
  const appearancesByVideo = new Map<string, PersonAppearance[]>();
  for (const appearance of input.appearances) {
    const values = appearancesByVideo.get(appearance.videoId) || [];
    values.push(appearance);
    appearancesByVideo.set(appearance.videoId, values);
  }
  const items: IdentityGroundTruthItem[] = [];
  const unmappedMaterialKeys: string[] = [];
  const unmatchedLabelIds: string[] = [];

  for (const material of input.manifest.materials) {
    const videoId = input.videoIdByMaterialKey[material.key];
    if (!videoId) {
      unmappedMaterialKeys.push(material.key);
      continue;
    }
    const appearances = appearancesByVideo.get(videoId) || [];
    for (const label of material.identities) {
      const matched = appearances
        .map((appearance) => ({
          appearance,
          overlap: overlapDuration(label, appearance),
          focusIou: validFocusBounds(label.focusBounds)
            && validFocusBounds(appearance.focusBounds)
            ? spatialIou(label.focusBounds, appearance.focusBounds)
            : label.focusBounds
              ? 0
              : 1,
        }))
        .filter((item) => item.overlap > 0 && item.focusIou > 0)
        .sort((left, right) =>
          right.focusIou - left.focusIou
          || right.overlap - left.overlap
          || (right.appearance.identityConfidence ?? 0)
            - (left.appearance.identityConfidence ?? 0)
          || left.appearance.id.localeCompare(right.appearance.id))[0]?.appearance;
      const labelKey = `${material.key}:${label.id}`;
      if (!matched) unmatchedLabelIds.push(labelKey);
      items.push({
        appearanceId: matched?.id || `missing:${labelKey}`,
        videoId,
        expectedPersonKey: label.personKey,
        ...(matched?.personId ? { predictedPersonId: matched.personId } : {}),
      });
    }
  }

  return {
    items,
    unmappedMaterialKeys: [...new Set(unmappedMaterialKeys)].sort(),
    unmatchedLabelIds: [...new Set(unmatchedLabelIds)].sort(),
  };
}
