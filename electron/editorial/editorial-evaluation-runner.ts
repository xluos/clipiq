import { createHash } from "node:crypto";
import * as path from "node:path";
import {
  arch,
  cpus,
  platform,
  release,
  totalmem,
} from "node:os";
import {
  canonicalEditorialCasesJson,
  validateEditorialCases,
  type EditorialCase,
  type EditorialCasesManifest,
  type EditorialCasesValidationResult,
  type EditorialCaseSplit,
} from "./editorial-cases";
import {
  validateEditorialEvidenceBundle,
  type EditorialEvidenceBundle,
} from "./editorial-evidence-bundle";
import {
  validateVlogEvaluationDataset,
  type VlogEvaluationDatasetManifest,
  type VlogEvaluationMediaProbe,
  type VlogEvaluationDatasetReport,
} from "../editing/vlog-evaluation-dataset";
import type {
  CalibrationCacheState,
  CalibrationStorageClass,
} from "../editing/hardware-calibration";
import type {
  EditScriptCriticExecutionIdentity,
  EditorialOperatorDeclaredModelIdentity,
  EditorialServerReportedModel,
} from "../../src/types";
import {
  validateEditScriptCriticExecutionIdentity,
} from "../editing/edit-script-reviewer";
import {
  digestVlogEvaluationMediaProbeIdentity,
} from "./media-probe-identity";
import {
  digestEditorialMediaContentBindingsForExecution,
} from "./editorial-model-execution-trace";
import {
  digestEditorialDevMachineConfiguration,
  digestEditorialDevMachineConfigurationEntries,
  editorialDevMachineConfigurationKey,
  normalizeEditorialDevMachineConfiguration,
  normalizeEditorialDevMachineConfigurationEntries,
  type EditorialEvaluationMachineChainConfiguration,
  type EditorialEvaluationMachineChainConfigurationEntry,
} from "./editorial-dev-machine-contract";

export type {
  EditorialEvaluationMachineChainConfiguration,
  EditorialEvaluationMachineChainConfigurationEntry,
} from "./editorial-dev-machine-contract";

export const EDITORIAL_EVALUATION_ENVELOPE_VERSION = 1 as const;
export const EDITORIAL_EVALUATION_PLAN_VERSION = 2 as const;
export const EDITORIAL_EVALUATION_CHECKPOINT_VERSION = 1 as const;
export const EDITORIAL_EVALUATION_RUNNER_VERSION = "m0-foundation-v8";
export const DEFAULT_EDITORIAL_EVALUATION_SEEDS = [1, 2, 3] as const;

export const EDITORIAL_EVALUATION_STAGES = [
  "read",
  "decode",
  "frame_extract",
  "model",
  "compile",
  "render",
  "export",
] as const;

export const EDITORIAL_EVALUATION_ARTIFACT_KINDS = [
  "run_manifest",
  "evidence_bundle",
  "useful_inventory",
  "edit_plan",
  "edit_script",
  "script_evaluation",
  "proxy",
  "proxy_manifest",
  "ffprobe",
  "render_attestation_request",
  "render_attestation_receipt",
  "human_operations",
  "human_review_bundle",
  "human_review_campaign",
  "final_choice",
  "other",
] as const;

const REQUIRED_COMPLETED_RUN_ARTIFACT_KINDS = [
  "run_manifest",
  "evidence_bundle",
  "useful_inventory",
  "edit_plan",
  "edit_script",
  "script_evaluation",
  "proxy",
  "proxy_manifest",
  "ffprobe",
  "render_attestation_request",
  "render_attestation_receipt",
  "human_operations",
  "human_review_bundle",
  "human_review_campaign",
  "final_choice",
] as const;

/**
 * A bounded machine-chain checkpoint, not a completed run. These artifacts
 * prove the case/evidence/media plus Curator → Planner → Critic execution
 * trace and trusted render cross-chain available in the current schemas.
 * Operator-declared revisions and the unsigned response.model echo are
 * reproducibility records, not cryptographic provider attestations. This state
 * still lacks the human-review chain and therefore always remains pending.
 */
const REQUIRED_AWAITING_HUMAN_REVIEW_ARTIFACT_KINDS = [
  "evidence_bundle",
  "useful_inventory",
  "edit_plan",
  "edit_script",
  "script_evaluation",
  "proxy",
  "proxy_manifest",
  "ffprobe",
  "render_attestation_request",
  "render_attestation_receipt",
] as const;

const HUMAN_REVIEW_CAMPAIGN_CELL_IDS = [
  "candidate-a/order-ab",
  "candidate-a/order-ba",
  "candidate-b/order-ab",
  "candidate-b/order-ba",
] as const;

const REQUIRED_COMPLETED_STAGE_METRICS = {
  read: ["inputBytes"],
  decode: ["inputBytes", "mediaDurationSec", "processedFrames"],
  frame_extract: ["inputBytes", "outputBytes", "processedFrames"],
  model: ["inputTokens", "outputTokens"],
  compile: ["inputBytes", "outputBytes"],
  render: ["outputBytes", "mediaDurationSec", "processedFrames"],
  export: ["inputBytes", "outputBytes", "mediaDurationSec"],
} as const satisfies Record<
  EditorialEvaluationStage,
  readonly (
    | "inputBytes"
    | "outputBytes"
    | "mediaDurationSec"
    | "processedFrames"
    | "inputTokens"
    | "outputTokens"
  )[]
>;

export type EditorialEvaluationStage =
  typeof EDITORIAL_EVALUATION_STAGES[number];
export type EditorialEvaluationArtifactKind =
  typeof EDITORIAL_EVALUATION_ARTIFACT_KINDS[number];
export type EditorialEvaluationCacheState =
  | CalibrationCacheState
  | "mixed";

export type EditorialEvaluationAvailability<T> =
  | { status: "available"; value: T }
  | { status: "unavailable"; reason: string };

export type EditorialEvaluationMode = "validate_only" | "plan_only";

export type EditorialEvaluationDependency = {
  version: string;
  source: "runtime" | "lockfile" | "package";
};

export type EditorialEvaluationEnvironment = {
  platform: NodeJS.Platform;
  arch: string;
  osRelease: string;
  nodeVersion: string;
  runtimeVersions: Record<string, string>;
  cpu: {
    model: string;
    logicalCoreCount: number;
    totalMemoryBytes: number;
  };
  dependencies: EditorialEvaluationAvailability<
    Record<string, EditorialEvaluationDependency>
  >;
  calibratedHardwareProfile: EditorialEvaluationAvailability<{
    profileId: string;
    digest: string;
    baselineEligible: boolean;
  }>;
  gpuProfile: EditorialEvaluationAvailability<{
    name: string;
    vramBytes?: number;
  }>;
  storageProfile: EditorialEvaluationAvailability<{
    storageClass: CalibrationStorageClass;
    profileId?: string;
  }>;
};

export type EditorialEvaluationCodeCommit = {
  sha: string;
  dirty: boolean;
  /**
   * Required for reproducible identity when the worktree is dirty. The CLI
   * hashes tracked diffs plus non-ignored untracked file contents.
   */
  workingTreeDigest?: string;
};

export type EditorialEvaluationRulePack = {
  version: string;
  digest: string;
};

export type EditorialEvaluationPlannerModel = {
  provider: string;
  model: string;
  revision?: string;
};

export type EditorialEvaluationExecutionProfile = {
  version: string;
  digest: string;
  cacheState: EditorialEvaluationCacheState;
  /**
   * Canonical settings that can change prompts, compilation, or rendering.
   * The profile digest covers this value and the RunPlan copies both its
   * preimage and digest so the production coordinator can compare every field
   * before invoking a model or renderer.
   */
  machineChainConfigurations?:
    EditorialEvaluationMachineChainConfigurationEntry[];
  machineChainConfigurationsDigest?: string;
};

export type EditorialEvaluationRenderAttestationTrust = {
  digest: string;
  trustedKeyCount: number;
};

export type EditorialEvaluationHumanReviewTrust = {
  digest: string;
  trustedCoordinatorKeyCount: number;
  trustedReviewerKeyCount: number;
};

export type EditorialEvaluationRenderSourceIdentity = {
  mediaSha256: string;
  bytes: number;
  ffprobeDigestSha256: string;
};

export type EditorialEvaluationProvenance = {
  codeCommit: EditorialEvaluationAvailability<EditorialEvaluationCodeCommit>;
  dataset: {
    id: string;
    digest: EditorialEvaluationAvailability<string>;
  };
  editorialCases: {
    id: string;
    digest: EditorialEvaluationAvailability<string>;
  };
  rulePack: EditorialEvaluationAvailability<EditorialEvaluationRulePack>;
  plannerModel: EditorialEvaluationAvailability<EditorialEvaluationPlannerModel>;
  curatorModel: EditorialEvaluationAvailability<EditorialEvaluationPlannerModel>;
  criticIdentity: EditorialEvaluationAvailability<
    EditScriptCriticExecutionIdentity
  >;
  renderAttestationTrust: EditorialEvaluationAvailability<
    EditorialEvaluationRenderAttestationTrust
  >;
  humanReviewTrust: EditorialEvaluationAvailability<
    EditorialEvaluationHumanReviewTrust
  >;
  executionProfile: EditorialEvaluationAvailability<
    EditorialEvaluationExecutionProfile
  >;
  environment: EditorialEvaluationEnvironment;
};

export type EditorialEvaluationValidation = {
  valid: boolean;
  frozenInputsRequired: boolean;
  dataset: VlogEvaluationDatasetReport;
  editorialCases: EditorialEvaluationAvailability<
    EditorialCasesValidationResult
  >;
  mediaFiles: EditorialEvaluationAvailability<{
    verifiedMaterialCount: number;
    requiredMaterialCount: number;
  }>;
  selectionErrors: string[];
};

export type EditorialEvaluationStageMeasurement = {
  stage: EditorialEvaluationStage;
  status: "completed" | "failed" | "cancelled" | "unavailable";
  elapsedMs?: number;
  inputBytes?: number;
  outputBytes?: number;
  mediaDurationSec?: number;
  processedFrames?: number;
  inputTokens?: number;
  outputTokens?: number;
  process?: {
    exitCode?: number;
    signal?: string;
    peakCpuPercent?: number;
  };
  resources?: {
    peakRssBytes?: number;
    peakVramBytes?: number;
    peakTemporaryBytes?: number;
  };
  cache?: {
    state: EditorialEvaluationCacheState;
    hitCount?: number;
    missCount?: number;
  };
  error?: {
    code: string;
    message: string;
  };
};

export type EditorialEvaluationArtifact = {
  kind: EditorialEvaluationArtifactKind;
  sha256: string;
  bytes?: number;
  relativePath?: string;
};

export type EditorialEvaluationRunPlanEntry = {
  runId: string;
  ordinal: number;
  caseId: string;
  split: EditorialCaseSplit;
  eventKey: string;
  seed: number;
  materialKeys: string[];
  caseDigest: string;
  materialManifestDigest: string;
  mediaContentDigest: EditorialEvaluationAvailability<string>;
  mediaContentBindings: EditorialEvaluationAvailability<
    Record<string, string>
  >;
  renderSourceIdentities: EditorialEvaluationAvailability<
    Record<string, EditorialEvaluationRenderSourceIdentity>
  >;
  mediaProbeDigest: EditorialEvaluationAvailability<string>;
  mediaSourceBindings: EditorialEvaluationAvailability<Record<string, string>>;
  mediaDurationsUs: EditorialEvaluationAvailability<Record<string, number>>;
  mediaWorkload: EditorialEvaluationAvailability<{
    totalBytes: number;
    totalDurationSec: number;
    estimatedSourceFrames: number;
  }>;
  cacheState: EditorialEvaluationAvailability<
    EditorialEvaluationCacheState
  >;
  machineChainConfiguration: EditorialEvaluationAvailability<
    EditorialEvaluationMachineChainConfiguration
  >;
  machineChainConfigurationDigest: EditorialEvaluationAvailability<string>;
  evidenceBundleDigest: EditorialEvaluationAvailability<string>;
  plannerIdentityDigest: EditorialEvaluationAvailability<string>;
  curatorIdentityDigest: EditorialEvaluationAvailability<string>;
  criticIdentityDigest: EditorialEvaluationAvailability<string>;
  renderTrustStoreDigest: EditorialEvaluationAvailability<string>;
  humanReviewTrustStoreDigest: EditorialEvaluationAvailability<string>;
};

export type EditorialEvaluationRunPlan = {
  version: typeof EDITORIAL_EVALUATION_PLAN_VERSION;
  runnerVersion: typeof EDITORIAL_EVALUATION_RUNNER_VERSION;
  datasetId: string;
  casesId: string;
  planDigest: string;
  datasetDigest: string;
  casesDigest: string;
  executionIdentityDigest: string;
  splits: EditorialCaseSplit[];
  seeds: number[];
  runCount: number;
  expectedStages: EditorialEvaluationStage[];
  runs: EditorialEvaluationRunPlanEntry[];
  completionEligibility: EditorialEvaluationAvailability<{
    mediaContentVerified: true;
    reproducibleProvenance: true;
  }>;
};

export type EditorialEvaluationRunState =
  | "planned"
  | "running"
  | "awaiting_human_review"
  | "completed"
  | "failed"
  | "cancelled";

export type EditorialEvaluationRunCheckpoint = {
  runId: string;
  status: EditorialEvaluationRunState;
  attempt: number;
  startedAt?: string;
  finishedAt?: string;
  stageMeasurements: EditorialEvaluationStageMeasurement[];
  artifacts: EditorialEvaluationArtifact[];
  failure?: {
    code: string;
    message: string;
  };
};

export type EditorialEvaluationCheckpoint = {
  version: typeof EDITORIAL_EVALUATION_CHECKPOINT_VERSION;
  planDigest: string;
  updatedAt: string;
  runs: EditorialEvaluationRunCheckpoint[];
};

export type EditorialEvaluationResumeInspection = {
  compatible: boolean;
  errors: string[];
  completedRunIds: string[];
  pendingRunIds: string[];
};

export type EditorialEvaluationVerifiedArtifact = {
  sha256: string;
  bytes: number;
  semanticValidation: {
    valid: true;
    validator: string;
    metadata?: {
      runId?: string;
      caseId?: string;
      materialKeys?: string[];
      planId?: string;
      goal?: string;
      artifacts?: Record<string, {
        relativePath: string;
        sha256: string;
        bytes: number;
      }>;
      sourceBindings?: Record<string, string>;
      auditedVideoIds?: string[];
      sourceOutUsByVideoId?: Record<string, number>;
      videoIds?: string[];
      referenceVideoIds?: string[];
      clipIds?: string[];
      candidateIds?: string[];
      shotIds?: string[];
      referencedVideoIds?: string[];
      referencedClipIds?: string[];
      referencedCandidateIds?: string[];
      scriptSha256?: string;
      inventoryDigest?: string;
      evidenceBundleDigest?: string;
      mediaContentBindings?: Record<string, string>;
      mediaContentDigest?: string;
      machineChainConfigurationDigest?: string;
      curatorStage?: "curator";
      curatorIdentity?: EditorialOperatorDeclaredModelIdentity;
      curatorIdentityDigest?: string;
      curatorSeed?: number;
      curatorPromptDigest?: string;
      curatorInputDigest?: string;
      curatorOutputDigest?: string;
      curatorExecutionDigest?: string;
      curatorServerReportedModel?: EditorialServerReportedModel;
      curatorUpstreamBindings?: Record<string, string>;
      plannerStage?: "planner";
      plannerIdentity?: EditorialOperatorDeclaredModelIdentity;
      plannerIdentityDigest?: string;
      plannerSeed?: number;
      plannerPromptDigest?: string;
      plannerInputDigest?: string;
      plannerOutputDigest?: string;
      plannerExecutionDigest?: string;
      plannerServerReportedModel?: EditorialServerReportedModel;
      plannerUpstreamBindings?: Record<string, string>;
      planRunId?: string;
      embeddedScriptEvaluationDigest?: string;
      embeddedCriticIdentityDigest?: string;
      embeddedCriticStage?: "critic";
      embeddedCriticExecutionIdentity?:
        EditorialOperatorDeclaredModelIdentity;
      embeddedCriticSeed?: number;
      embeddedCriticPromptDigest?: string;
      embeddedCriticInputDigest?: string;
      embeddedCriticOutputDigest?: string;
      embeddedCriticExecutionDigest?: string;
      embeddedCriticServerReportedModel?:
        EditorialServerReportedModel;
      embeddedCriticUpstreamBindings?: Record<string, string>;
      embeddedReviewScriptSha256?: string;
      scriptEvaluationDigest?: string;
      criticIdentityDigest?: string;
      criticIdentity?: EditScriptCriticExecutionIdentity;
      criticStage?: "critic";
      criticExecutionIdentity?: EditorialOperatorDeclaredModelIdentity;
      criticSeed?: number;
      criticPromptDigest?: string;
      criticInputDigest?: string;
      criticOutputDigest?: string;
      criticExecutionDigest?: string;
      criticServerReportedModel?: EditorialServerReportedModel;
      criticUpstreamBindings?: Record<string, string>;
      renderRequestDigest?: string;
      renderRequestId?: string;
      renderReceiptDigest?: string;
      renderSignerKeyId?: string;
      renderExecutorId?: string;
      renderTrustStoreDigest?: string;
      renderSourceIdentities?: Record<
        string,
        EditorialEvaluationRenderSourceIdentity
      >;
      renderDigestSha256?: string;
      renderConfigurationSha256?: string;
      attestationPlanSha256?: string;
      attestationPlanVersion?: number;
      renderRendererId?: string;
      renderRendererVersion?: number;
      humanOperationsDigest?: string;
      humanOperationsReviewerId?: string;
      humanOperationsEvidenceStatus?: "unattested_self_report";
      humanOperationsEventCount?: number;
      humanOperationsStartingEditStateSha256?: string;
      humanOperationsFinalEditStateSha256?: string;
      humanOperationsFinalMediaSha256?: string;
      humanOperationsTotalCount?: number;
      humanEditingTimeSec?: number;
      humanPublishable?: boolean;
      humanReviewBundleDigest?: string;
      humanReviewTrustStoreDigest?: string;
      humanReviewNormalizedDecisionsDigest?: string;
      humanReviewCount?: number;
      humanReviewCandidateSourceRunId?: string;
      humanReviewCandidateSourcePlanId?: string;
      humanReviewCandidateProxySha256?: string;
      humanReviewCandidateProxyBytes?: number;
      humanReviewCandidateFfprobeDigest?: string;
      humanReviewCandidateRenderConfigurationSha256?: string;
      humanReviewCandidateRenderReceiptDigest?: string;
      humanReviewCandidateRenderTrustStoreDigest?: string;
      humanReviewBaselineSourceRunId?: string;
      humanReviewBaselineSourcePlanId?: string;
      humanReviewBaselineProxySha256?: string;
      humanReviewBaselineProxyBytes?: number;
      humanReviewBaselineFfprobeDigest?: string;
      humanReviewBaselineRenderConfigurationSha256?: string;
      humanReviewBaselineRenderReceiptDigest?: string;
      humanReviewBaselineRenderTrustStoreDigest?: string;
      humanReviewAssignmentIds?: string[];
      humanReviewSessionNonces?: string[];
      humanReviewAssignmentDigests?: string[];
      humanReviewResponseDigests?: string[];
      humanReviewCampaignEvidenceDigest?: string;
      humanReviewCampaignId?: string;
      humanReviewCampaignBatchId?: string;
      humanReviewCampaignTrustStoreDigest?: string;
      humanReviewCampaignReviewBundleDigest?: string;
      humanReviewCampaignFinalLogHeadDigest?: string;
      humanReviewCampaignReviewCount?: number;
      humanReviewCampaignAssignmentIds?: string[];
      humanReviewCampaignSessionNonces?: string[];
      humanReviewCampaignAssignmentDigests?: string[];
      humanReviewCampaignResponseDigests?: string[];
      humanReviewCampaignCellCounts?: Record<string, number>;
      finalChoiceDigest?: string;
      finalChoiceCandidateProxySha256?: string;
      finalChoiceBaselineProxySha256?: string;
      finalChoiceReviewBundleDigest?: string;
      finalChoiceReviewTrustStoreDigest?: string;
      finalChoiceNormalizedDecisionsDigest?: string;
      finalChoiceReviewCount?: number;
      finalChoiceDecisiveReviewCount?: number;
      finalChoiceVoteAgreementRate?: number;
      finalChoiceBlind?: boolean;
      finalChoiceWinner?: "baseline" | "candidate" | "inconclusive";
      finalChoiceFrozenVideoSha256?: string;
      ffprobeDocumentDigest?: string;
      metricsDigest?: string;
      usefulCandidatesDigest?: string;
      planProjectionDigest?: string;
      proxyPlanDigest?: string;
      proxySha256?: string;
      targetDurationUs?: number;
      actualDurationSec?: number;
      canvasFps?: number;
      durationSec?: number;
      sizeBytes?: number;
      width?: number;
      height?: number;
      fps?: number;
      videoCodec?: string;
      hasAudio?: boolean;
      quality?: "proxy" | "final";
      proxyWidth?: number;
      proxyHeight?: number;
      proxyFps?: number;
      finalWidth?: number;
      finalHeight?: number;
      finalFps?: number;
    };
  };
};

export type InspectEditorialEvaluationCheckpointOptions = {
  /**
   * Results of reading regular files beneath a trusted artifact root.
   * A completed run is never resumable from checkpoint metadata alone.
   */
  verifiedArtifacts?: Record<string, EditorialEvaluationVerifiedArtifact>;
};

export type EditorialEvaluationEnvelope = {
  version: typeof EDITORIAL_EVALUATION_ENVELOPE_VERSION;
  runnerVersion: typeof EDITORIAL_EVALUATION_RUNNER_VERSION;
  generatedAt: string;
  mode: EditorialEvaluationMode;
  validation: EditorialEvaluationValidation;
  provenance: EditorialEvaluationProvenance;
  plan: EditorialEvaluationAvailability<EditorialEvaluationRunPlan>;
  checkpoint: EditorialEvaluationAvailability<EditorialEvaluationCheckpoint>;
  resume: EditorialEvaluationAvailability<EditorialEvaluationResumeInspection>;
  execution: EditorialEvaluationAvailability<{
    executorVersion: string;
  }>;
};

export type PrepareEditorialEvaluationOptions = {
  mode?: EditorialEvaluationMode;
  splits?: EditorialCaseSplit[];
  seeds?: number[];
  allowHoldout?: boolean;
  requireFrozenInputs?: boolean;
  generatedAt?: string;
  codeCommit?: EditorialEvaluationAvailability<EditorialEvaluationCodeCommit>;
  dependencies?: Record<string, EditorialEvaluationDependency>;
  rulePack?: EditorialEvaluationAvailability<EditorialEvaluationRulePack>;
  plannerModel?: EditorialEvaluationAvailability<EditorialEvaluationPlannerModel>;
  curatorModel?: EditorialEvaluationAvailability<EditorialEvaluationPlannerModel>;
  criticIdentity?: EditorialEvaluationAvailability<
    EditScriptCriticExecutionIdentity
  >;
  renderAttestationTrust?: EditorialEvaluationAvailability<
    EditorialEvaluationRenderAttestationTrust
  >;
  humanReviewTrust?: EditorialEvaluationAvailability<
    EditorialEvaluationHumanReviewTrust
  >;
  executionProfile?: EditorialEvaluationAvailability<
    EditorialEvaluationExecutionProfile
  >;
  environment?: Partial<EditorialEvaluationEnvironment>;
  /**
   * SHA-256 values obtained by streaming the current media files, keyed by
   * material key. Manifest declarations alone are not treated as verification.
   */
  verifiedMediaSha256ByKey?: Record<string, string>;
  frozenEvidenceBundlesByCaseId?: Record<string, EditorialEvidenceBundle>;
  mediaProbes?: VlogEvaluationMediaProbe[];
  verifiedArtifacts?: Record<string, EditorialEvaluationVerifiedArtifact>;
  priorCheckpoint?: unknown;
};

function available<T>(value: T): EditorialEvaluationAvailability<T> {
  return { status: "available", value };
}

function unavailable<T>(reason: string): EditorialEvaluationAvailability<T> {
  return { status: "unavailable", reason };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function validateKnownKeys(
  value: Record<string, unknown>,
  allowed: readonly string[],
  label: string,
  errors: string[],
): void {
  const unknown = Object.keys(value).filter((key) => !allowed.includes(key));
  if (unknown.length > 0) {
    errors.push(`${label} 包含未知字段：${unknown.join(", ")}。`);
  }
}

function digestJson(value: unknown): string {
  return createHash("sha256")
    .update(canonicalEditorialCasesJson(value), "utf8")
    .digest("hex");
}

function normalizedEditorialSourcePath(value: string): string {
  if (path.win32.isAbsolute(value)) {
    return path.win32.normalize(value).toLocaleLowerCase("en-US");
  }
  if (path.posix.isAbsolute(value)) return path.posix.normalize(value);
  return value;
}

export function editorialMaterialSourceBindingDigest(
  materialKey: string,
  absolutePath: string,
): string {
  return digestJson({
    materialKey,
    absolutePath: normalizedEditorialSourcePath(absolutePath),
  });
}

function tryDigestJson(
  value: unknown,
  label: string,
): EditorialEvaluationAvailability<string> {
  try {
    return available(digestJson(value));
  } catch (error) {
    return unavailable(
      `${label} 无法生成 canonical SHA-256：${
        error instanceof Error ? error.message : String(error)
      }`,
    );
  }
}

function normalizeGeneratedAt(value: string | undefined): string {
  if (!value) return new Date().toISOString();
  const timestamp = Date.parse(value);
  if (!Number.isFinite(timestamp)) {
    throw new TypeError("generatedAt 必须是合法 ISO 时间。");
  }
  return new Date(timestamp).toISOString();
}

function defaultEnvironment(
  dependencies: Record<string, EditorialEvaluationDependency> | undefined,
): EditorialEvaluationEnvironment {
  const processors = cpus();
  return {
    platform: platform(),
    arch: arch(),
    osRelease: release(),
    nodeVersion: process.versions.node,
    runtimeVersions: Object.fromEntries(
      Object.entries(process.versions)
        .filter((entry): entry is [string, string] =>
          typeof entry[1] === "string")
        .sort(([left], [right]) => left.localeCompare(right)),
    ),
    cpu: {
      model: processors[0]?.model || "unknown",
      logicalCoreCount: processors.length,
      totalMemoryBytes: totalmem(),
    },
    dependencies: dependencies && Object.keys(dependencies).length > 0
      ? available(dependencies)
      : unavailable("调用方未提供 lockfile/runtime 依赖快照。"),
    calibratedHardwareProfile: unavailable(
      "尚未接入 M0 硬件校准结果；不能把操作系统信息当作校准档案。",
    ),
    gpuProfile: unavailable("plan-only 不探测 GPU 或 VRAM。"),
    storageProfile: unavailable("plan-only 不推断素材所在存储类型。"),
  };
}

function mergeEnvironment(
  defaults: EditorialEvaluationEnvironment,
  override: Partial<EditorialEvaluationEnvironment> | undefined,
): EditorialEvaluationEnvironment {
  if (!override) return defaults;
  return {
    ...defaults,
    ...override,
    cpu: {
      ...defaults.cpu,
      ...(override.cpu || {}),
    },
  };
}

function normalizeSelection(
  options: PrepareEditorialEvaluationOptions,
  cases: EditorialCase[],
): {
  splits: EditorialCaseSplit[];
  seeds: number[];
  errors: string[];
} {
  const errors: string[] = [];
  const requestedSplits: EditorialCaseSplit[] = options.splits?.length
    ? options.splits
    : ["dev"];
  const splits = [...new Set(requestedSplits)];
  for (const split of splits) {
    if (!["dev", "holdout", "stress"].includes(split)) {
      errors.push(`未知评测 split：${String(split)}。`);
    }
  }
  if (splits.includes("holdout") && !options.allowHoldout) {
    errors.push(
      "Holdout 必须同时显式设置 allowHoldout；日常评测不能隐式读取 Holdout。",
    );
  }
  for (const split of splits) {
    if (!cases.some((item) => item.split === split)) {
      errors.push(`editorial cases 中没有 ${split} case。`);
    }
  }

  const requestedSeeds = options.seeds?.length
    ? options.seeds
    : [...DEFAULT_EDITORIAL_EVALUATION_SEEDS];
  const seeds = [...new Set(requestedSeeds)];
  for (const seed of seeds) {
    if (!Number.isSafeInteger(seed) || seed < 0 || seed > 0xffff_ffff) {
      errors.push(`随机种子必须是 0～4294967295 的安全整数：${String(seed)}。`);
    }
  }
  if (seeds.length === 0) errors.push("至少需要一个随机种子。");
  return { splits, seeds, errors };
}

function materialManifestDigest(
  editorialCase: EditorialCase,
  dataset: VlogEvaluationDatasetManifest,
): string {
  const byKey = new Map(dataset.materials.map((material) => [
    material.key,
    material,
  ]));
  return digestJson(editorialCase.materialKeys.map((key) => byKey.get(key)));
}

function verifiedMediaContentDigest(
  editorialCase: EditorialCase,
  dataset: VlogEvaluationDatasetManifest,
  verifiedMediaSha256ByKey: Record<string, string> | undefined,
): EditorialEvaluationAvailability<string> {
  if (!verifiedMediaSha256ByKey) {
    return unavailable(
      "尚未从当前媒体文件流式计算 SHA-256；manifest 声明不能代替实物校验。",
    );
  }
  const materialByKey = new Map(dataset.materials.map((material) => [
    material.key,
    material,
  ]));
  const entries: Array<{ materialKey: string; sha256: string }> = [];
  for (const materialKey of editorialCase.materialKeys) {
    const declared = String(materialByKey.get(materialKey)?.sha256 || "")
      .toLowerCase();
    const verified = String(verifiedMediaSha256ByKey[materialKey] || "")
      .toLowerCase();
    if (!validSha256(declared) || !validSha256(verified)) {
      return unavailable(
        `素材 ${materialKey} 缺少声明或实测 SHA-256。`,
      );
    }
    if (declared !== verified) {
      return unavailable(
        `素材 ${materialKey} 的实测 SHA-256 与 manifest 不一致。`,
      );
    }
    entries.push({ materialKey, sha256: verified });
  }
  return available(digestJson(entries));
}

function verifiedMediaContentBindings(
  editorialCase: EditorialCase,
  dataset: VlogEvaluationDatasetManifest,
  verifiedMediaSha256ByKey: Record<string, string> | undefined,
): EditorialEvaluationAvailability<Record<string, string>> {
  if (!verifiedMediaSha256ByKey) {
    return unavailable(
      "尚未从当前媒体文件流式计算 SHA-256；不能生成逐素材内容绑定。",
    );
  }
  const materialByKey = new Map(dataset.materials.map((material) => [
    material.key,
    material,
  ]));
  const bindings: Record<string, string> = {};
  for (const materialKey of editorialCase.materialKeys) {
    const declared = String(materialByKey.get(materialKey)?.sha256 || "")
      .toLowerCase();
    const verified = String(verifiedMediaSha256ByKey[materialKey] || "")
      .toLowerCase();
    if (
      !validSha256(declared)
      || !validSha256(verified)
      || declared !== verified
    ) {
      return unavailable(
        `素材 ${materialKey} 缺少与 manifest 一致的实测 SHA-256。`,
      );
    }
    bindings[materialKey] = verified;
  }
  return available(bindings);
}

function verifiedMediaProbeDigest(
  editorialCase: EditorialCase,
  probes: readonly VlogEvaluationMediaProbe[] | undefined,
): EditorialEvaluationAvailability<string> {
  if (!probes) {
    return unavailable("没有当前文件的 FFprobe 工作量实测结果。");
  }
  const byKey = new Map(probes.map((probe) => [probe.materialKey, probe]));
  const entries: Array<Record<string, unknown>> = [];
  for (const materialKey of editorialCase.materialKeys) {
    const probe = byKey.get(materialKey);
    if (
      !probe
      || !probe.exists
      || probe.error
      || !validSha256(String(probe.sha256 || "").toLowerCase())
      || !Number.isFinite(probe.durationSec)
      || !Number.isFinite(probe.sizeBytes)
      || !Number.isFinite(probe.averageBitrateMbps)
      || !Number.isFinite(probe.width)
      || !Number.isFinite(probe.height)
      || !Number.isFinite(probe.fps)
      || !String(probe.codec || "").trim()
      || !Number.isFinite(probe.bitDepth)
    ) {
      return unavailable(`素材 ${materialKey} 缺少完整 FFprobe/SHA 实测。`);
    }
    entries.push({
      materialKey,
      sha256: String(probe.sha256).toLowerCase(),
      durationSec: probe.durationSec,
      sizeBytes: probe.sizeBytes,
      averageBitrateMbps: probe.averageBitrateMbps,
      width: probe.width,
      height: probe.height,
      fps: probe.fps,
      codec: String(probe.codec).toLowerCase(),
      bitDepth: probe.bitDepth,
      hasAudio: probe.hasAudio,
      audioChannels: probe.audioChannels,
    });
  }
  return available(digestJson(entries));
}

export function editorialMediaProbeAttestationDigest(
  probe: VlogEvaluationMediaProbe,
): string {
  return digestVlogEvaluationMediaProbeIdentity(probe);
}

function verifiedRenderSourceIdentities(
  editorialCase: EditorialCase,
  probes: readonly VlogEvaluationMediaProbe[] | undefined,
  contentBindings: EditorialEvaluationAvailability<Record<string, string>>,
): EditorialEvaluationAvailability<
  Record<string, EditorialEvaluationRenderSourceIdentity>
> {
  if (!probes || contentBindings.status !== "available") {
    return unavailable(
      "没有可与实测媒体 SHA 交叉的逐素材 FFprobe 身份。",
    );
  }
  const byKey = new Map(probes.map((probe) => [probe.materialKey, probe]));
  const identities: Record<string, EditorialEvaluationRenderSourceIdentity> =
    {};
  for (const materialKey of editorialCase.materialKeys) {
    const probe = byKey.get(materialKey);
    const mediaSha256 = contentBindings.value[materialKey];
    if (
      !probe
      || !validSha256(mediaSha256)
      || !Number.isSafeInteger(probe.sizeBytes)
      || Number(probe.sizeBytes) <= 0
      || String(probe.sha256 || "").toLowerCase() !== mediaSha256
    ) {
      return unavailable(
        `素材 ${materialKey} 缺少可证明的 render source 身份。`,
      );
    }
    identities[materialKey] = {
      mediaSha256,
      bytes: Number(probe.sizeBytes),
      ffprobeDigestSha256: editorialMediaProbeAttestationDigest(probe),
    };
  }
  return available(identities);
}

function verifiedMediaSourceBindings(
  editorialCase: EditorialCase,
  probes: readonly VlogEvaluationMediaProbe[] | undefined,
): EditorialEvaluationAvailability<Record<string, string>> {
  if (!probes) {
    return unavailable("没有当前文件的素材路径实测绑定。");
  }
  const byKey = new Map(probes.map((probe) => [probe.materialKey, probe]));
  const bindings: Record<string, string> = {};
  for (const materialKey of editorialCase.materialKeys) {
    const probe = byKey.get(materialKey);
    if (
      !probe
      || !probe.exists
      || probe.error
      || !String(probe.absolutePath || "").trim()
      || (
        !path.win32.isAbsolute(probe.absolutePath)
        && !path.posix.isAbsolute(probe.absolutePath)
      )
    ) {
      return unavailable(`素材 ${materialKey} 缺少绝对路径实测绑定。`);
    }
    bindings[materialKey] = editorialMaterialSourceBindingDigest(
      materialKey,
      probe.absolutePath,
    );
  }
  return available(bindings);
}

function verifiedMediaWorkload(
  editorialCase: EditorialCase,
  probes: readonly VlogEvaluationMediaProbe[] | undefined,
): EditorialEvaluationRunPlanEntry["mediaWorkload"] {
  if (!probes) return unavailable("没有当前文件的媒体工作量实测。");
  const byKey = new Map(probes.map((probe) => [probe.materialKey, probe]));
  let totalBytes = 0;
  let totalDurationSec = 0;
  let estimatedSourceFrames = 0;
  for (const materialKey of editorialCase.materialKeys) {
    const probe = byKey.get(materialKey);
    if (
      !probe
      || !Number.isSafeInteger(probe.sizeBytes)
      || Number(probe.sizeBytes) <= 0
      || !Number.isFinite(probe.durationSec)
      || Number(probe.durationSec) <= 0
      || !Number.isFinite(probe.fps)
      || Number(probe.fps) <= 0
    ) {
      return unavailable(`素材 ${materialKey} 缺少可计算的媒体工作量。`);
    }
    totalBytes += Number(probe.sizeBytes);
    totalDurationSec += Number(probe.durationSec);
    estimatedSourceFrames += Math.round(
      Number(probe.durationSec) * Number(probe.fps),
    );
  }
  if (!Number.isSafeInteger(totalBytes) || totalBytes <= 0) {
    return unavailable("当前 case 的素材总字节数超出安全整数范围。");
  }
  return available({
    totalBytes,
    totalDurationSec,
    estimatedSourceFrames,
  });
}

function verifiedMediaDurationsUs(
  editorialCase: EditorialCase,
  probes: readonly VlogEvaluationMediaProbe[] | undefined,
): EditorialEvaluationRunPlanEntry["mediaDurationsUs"] {
  if (!probes) return unavailable("没有当前文件的媒体时长实测。");
  const byKey = new Map(probes.map((probe) => [probe.materialKey, probe]));
  const durations: Record<string, number> = {};
  for (const materialKey of editorialCase.materialKeys) {
    const durationSec = byKey.get(materialKey)?.durationSec;
    const durationUs = Math.round(Number(durationSec) * 1_000_000);
    if (!Number.isSafeInteger(durationUs) || durationUs <= 0) {
      return unavailable(`素材 ${materialKey} 缺少可用的实测时长。`);
    }
    durations[materialKey] = durationUs;
  }
  return available(durations);
}

function verifiedEvidenceBundleDigest(
  editorialCase: EditorialCase,
  dataset: VlogEvaluationDatasetManifest,
  bundle: EditorialEvidenceBundle | undefined,
  contentBindings: EditorialEvaluationAvailability<Record<string, string>>,
  durationsUs: EditorialEvaluationAvailability<Record<string, number>>,
): EditorialEvaluationAvailability<string> {
  if (!bundle) {
    return unavailable(
      `case ${editorialCase.id} 没有运行前冻结的 candidate/shot/analysis 证据 Bundle。`,
    );
  }
  if (contentBindings.status !== "available") {
    return unavailable(
      `case ${editorialCase.id} 的证据 Bundle 无法绑定当前媒体内容。`,
    );
  }
  if (durationsUs.status !== "available") {
    return unavailable(
      `case ${editorialCase.id} 的证据 Bundle 无法校验媒体时间边界。`,
    );
  }
  const validation = validateEditorialEvidenceBundle(bundle, {
    expectedDatasetId: dataset.id,
    expectedCase: editorialCase,
    expectedMaterialContentBindings: contentBindings.value,
    mediaDurationsUs: durationsUs.value,
  });
  if (!validation.valid || !validation.measuredDigest) {
    return unavailable(
      `case ${editorialCase.id} 的冻结证据 Bundle 无效：${
        validation.errors.map((item) => item.code).join(", ") || "UNKNOWN"
      }。`,
    );
  }
  return available(validation.measuredDigest);
}

function availableIdentityDigest<T>(
  identity: EditorialEvaluationAvailability<T>,
): EditorialEvaluationAvailability<string> {
  return identity.status === "available"
    ? available(digestJson(identity.value))
    : unavailable(identity.reason);
}

type EditorialEvaluationRunIdentityFields = Pick<
  EditorialEvaluationRunPlanEntry,
  | "caseId"
  | "split"
  | "eventKey"
  | "seed"
  | "materialKeys"
  | "caseDigest"
  | "materialManifestDigest"
  | "mediaContentDigest"
  | "mediaContentBindings"
  | "renderSourceIdentities"
  | "mediaProbeDigest"
  | "mediaSourceBindings"
  | "mediaDurationsUs"
  | "mediaWorkload"
  | "cacheState"
  | "machineChainConfiguration"
  | "machineChainConfigurationDigest"
  | "evidenceBundleDigest"
  | "plannerIdentityDigest"
  | "curatorIdentityDigest"
  | "criticIdentityDigest"
  | "renderTrustStoreDigest"
  | "humanReviewTrustStoreDigest"
>;

export function editorialEvaluationRunId(input: {
  datasetId: string;
  casesId: string;
  datasetDigest: string;
  casesDigest: string;
  executionIdentityDigest: string;
  run: EditorialEvaluationRunIdentityFields;
}): string {
  const availabilityIdentity = <T>(
    value: EditorialEvaluationAvailability<T>,
  ): { status: "available"; value: T } | { status: "unavailable" } =>
    value.status === "available"
      ? { status: "available", value: value.value }
      : { status: "unavailable" };
  const run = input.run;
  return `editorial-run-${digestJson({
    runnerVersion: EDITORIAL_EVALUATION_RUNNER_VERSION,
    datasetId: input.datasetId,
    casesId: input.casesId,
    caseId: run.caseId,
    split: run.split,
    eventKey: run.eventKey,
    seed: run.seed,
    materialKeys: run.materialKeys,
    caseDigest: run.caseDigest,
    materialManifestDigest: run.materialManifestDigest,
    datasetDigest: input.datasetDigest,
    casesDigest: input.casesDigest,
    executionIdentityDigest: input.executionIdentityDigest,
    mediaContentDigest: availabilityIdentity(run.mediaContentDigest),
    mediaContentBindings: availabilityIdentity(run.mediaContentBindings),
    renderSourceIdentities:
      availabilityIdentity(run.renderSourceIdentities),
    mediaProbeDigest: availabilityIdentity(run.mediaProbeDigest),
    mediaSourceBindings: availabilityIdentity(run.mediaSourceBindings),
    mediaDurationsUs: availabilityIdentity(run.mediaDurationsUs),
    mediaWorkload: availabilityIdentity(run.mediaWorkload),
    cacheState: availabilityIdentity(run.cacheState),
    machineChainConfiguration:
      availabilityIdentity(run.machineChainConfiguration),
    machineChainConfigurationDigest:
      availabilityIdentity(run.machineChainConfigurationDigest),
    evidenceBundleDigest: availabilityIdentity(run.evidenceBundleDigest),
    plannerIdentityDigest: availabilityIdentity(run.plannerIdentityDigest),
    curatorIdentityDigest: availabilityIdentity(run.curatorIdentityDigest),
    criticIdentityDigest: availabilityIdentity(run.criticIdentityDigest),
    renderTrustStoreDigest:
      availabilityIdentity(run.renderTrustStoreDigest),
    humanReviewTrustStoreDigest:
      availabilityIdentity(run.humanReviewTrustStoreDigest),
  })}`;
}

function provenanceIdentity(
  provenance: EditorialEvaluationProvenance,
): Record<string, unknown> {
  const identity = <T>(
    value: EditorialEvaluationAvailability<T>,
  ): { status: "available"; value: T } | { status: "unavailable" } =>
    value.status === "available"
      ? { status: "available", value: value.value }
      : { status: "unavailable" };
  return {
    codeCommit: identity(provenance.codeCommit),
    rulePack: identity(provenance.rulePack),
    plannerModel: identity(provenance.plannerModel),
    curatorModel: identity(provenance.curatorModel),
    criticIdentity: identity(provenance.criticIdentity),
    renderAttestationTrust:
      identity(provenance.renderAttestationTrust),
    humanReviewTrust: identity(provenance.humanReviewTrust),
    executionProfile: identity(provenance.executionProfile),
    environment: provenance.environment,
  };
}

function completionEligibility(
  provenance: EditorialEvaluationProvenance,
  runs: EditorialEvaluationRunPlanEntry[],
): EditorialEvaluationRunPlan["completionEligibility"] {
  const missing: string[] = [];
  if (provenance.codeCommit.status !== "available") missing.push("codeCommit");
  if (provenance.rulePack.status !== "available") missing.push("rulePack");
  if (provenance.plannerModel.status !== "available") {
    missing.push("plannerModel");
  } else if (!String(provenance.plannerModel.value.revision || "").trim()) {
    missing.push("plannerModel.revision（operator-declared revision）");
  }
  if (provenance.curatorModel.status !== "available") {
    missing.push("curatorModel");
  } else if (!String(provenance.curatorModel.value.revision || "").trim()) {
    missing.push("curatorModel.revision（operator-declared revision）");
  }
  if (provenance.criticIdentity.status !== "available") {
    missing.push("criticIdentity");
  }
  if (provenance.renderAttestationTrust.status !== "available") {
    missing.push("renderAttestationTrust");
  }
  if (provenance.humanReviewTrust.status !== "available") {
    missing.push("humanReviewTrust");
  } else if (
    provenance.humanReviewTrust.value.trustedReviewerKeyCount < 1
  ) {
    missing.push("humanReviewTrust.trustedReviewerKeyCount");
  }
  if (provenance.executionProfile.status !== "available") {
    missing.push("executionProfile");
  } else if (
    !["cold", "hot"].includes(provenance.executionProfile.value.cacheState)
  ) {
    missing.push("executionProfile.cacheState");
  } else if (
    provenance.executionProfile.value.machineChainConfigurations === undefined
    || !validSha256(
      provenance.executionProfile.value.machineChainConfigurationsDigest,
    )
  ) {
    missing.push("executionProfile.machineChainConfigurations");
  }
  if (provenance.environment.dependencies.status !== "available") {
    missing.push("dependencies");
  }
  if (provenance.environment.calibratedHardwareProfile.status !== "available") {
    missing.push("calibratedHardwareProfile");
  } else if (
    provenance.environment.calibratedHardwareProfile.value.baselineEligible
      !== true
  ) {
    missing.push("calibratedHardwareProfile.baselineEligibility");
  }
  if (
    provenance.environment.storageProfile.status !== "available"
    || provenance.environment.storageProfile.value.storageClass === "unknown"
  ) {
    missing.push("storageProfile");
  }
  if (runs.some((run) => run.mediaContentDigest.status !== "available")) {
    missing.push("verifiedMediaContent");
  }
  if (runs.some((run) => run.mediaContentBindings.status !== "available")) {
    missing.push("verifiedMediaContentBindings");
  }
  if (runs.some((run) => run.renderSourceIdentities.status !== "available")) {
    missing.push("renderSourceIdentities");
  }
  if (runs.some((run) => run.mediaProbeDigest.status !== "available")) {
    missing.push("verifiedMediaWorkload");
  }
  if (runs.some((run) => run.mediaSourceBindings.status !== "available")) {
    missing.push("verifiedMediaSourceBindings");
  }
  if (runs.some((run) => run.mediaDurationsUs.status !== "available")) {
    missing.push("verifiedMediaDurations");
  }
  if (runs.some((run) => run.mediaWorkload.status !== "available")) {
    missing.push("verifiedMediaWorkloadMetrics");
  }
  if (
    runs.some((run) =>
      run.machineChainConfiguration.status !== "available"
      || run.machineChainConfigurationDigest.status !== "available")
  ) {
    missing.push("machineChainConfiguration");
  }
  if (runs.some((run) => run.evidenceBundleDigest.status !== "available")) {
    missing.push("frozenEvidenceBundle");
  }
  if (
    runs.some((run) =>
      run.humanReviewTrustStoreDigest.status !== "available")
  ) {
    missing.push("humanReviewTrustStoreDigest");
  }
  return missing.length > 0
    ? unavailable(
      `completed checkpoint 不可用；缺少可复现身份：${missing.join(", ")}。`,
    )
    : available({
      mediaContentVerified: true,
      reproducibleProvenance: true,
    });
}

function buildPlan(
  casesManifest: EditorialCasesManifest,
  dataset: VlogEvaluationDatasetManifest,
  splits: EditorialCaseSplit[],
  seeds: number[],
  datasetDigest: string,
  casesDigest: string,
  provenance: EditorialEvaluationProvenance,
  verifiedMediaSha256ByKey: Record<string, string> | undefined,
  mediaProbes: readonly VlogEvaluationMediaProbe[] | undefined,
  frozenEvidenceBundlesByCaseId:
    | Record<string, EditorialEvidenceBundle>
    | undefined,
): EditorialEvaluationRunPlan {
  const selectedCases = casesManifest.cases.filter((item) =>
    splits.includes(item.split));
  const executionIdentityDigest = digestJson(provenanceIdentity(provenance));
  const plannerIdentityDigest = availableIdentityDigest(
    provenance.plannerModel,
  );
  const curatorIdentityDigest = availableIdentityDigest(
    provenance.curatorModel,
  );
  const criticIdentityDigest = provenance.criticIdentity.status === "available"
    ? available(provenance.criticIdentity.value.digest)
    : unavailable<string>(provenance.criticIdentity.reason);
  const renderTrustStoreDigest =
    provenance.renderAttestationTrust.status === "available"
      ? available(provenance.renderAttestationTrust.value.digest)
      : unavailable<string>(provenance.renderAttestationTrust.reason);
  const humanReviewTrustStoreDigest =
    provenance.humanReviewTrust.status === "available"
      ? available(provenance.humanReviewTrust.value.digest)
      : unavailable<string>(provenance.humanReviewTrust.reason);
  const machineChainConfigurationsByKey = new Map(
    (
      provenance.executionProfile.status === "available"
        ? provenance.executionProfile.value.machineChainConfigurations
        : undefined
    )?.map((entry) => [
      editorialDevMachineConfigurationKey(entry.caseId, entry.seed),
      entry.configuration,
    ]) || [],
  );
  const inputRuns = selectedCases.flatMap((editorialCase) =>
    seeds.map((seed) => {
      const selectedMachineConfiguration =
        machineChainConfigurationsByKey.get(
          editorialDevMachineConfigurationKey(editorialCase.id, seed),
        );
      const machineChainConfiguration = selectedMachineConfiguration
        ? available(selectedMachineConfiguration)
        : unavailable<EditorialEvaluationMachineChainConfiguration>(
          `execution profile lacks machine-chain configuration for ${editorialCase.id}/${seed}.`,
        );
      const machineChainConfigurationDigest = selectedMachineConfiguration
        ? available(
          digestEditorialDevMachineConfiguration(
            selectedMachineConfiguration,
          ),
        )
        : unavailable<string>(
          `execution profile lacks machine-chain configuration digest for ${editorialCase.id}/${seed}.`,
        );
      const cacheState =
        provenance.executionProfile.status === "available"
          ? available(provenance.executionProfile.value.cacheState)
          : unavailable<EditorialEvaluationCacheState>(
            "未提供执行档案，不能声明本次计划的冷/热缓存目标。",
          );
      const caseDigest = digestJson(editorialCase);
      const materialDigest = materialManifestDigest(editorialCase, dataset);
      const mediaContentDigest = verifiedMediaContentDigest(
        editorialCase,
        dataset,
        verifiedMediaSha256ByKey,
      );
      const mediaContentBindings = verifiedMediaContentBindings(
        editorialCase,
        dataset,
        verifiedMediaSha256ByKey,
      );
      const mediaProbeDigest = verifiedMediaProbeDigest(
        editorialCase,
        mediaProbes,
      );
      const renderSourceIdentities = verifiedRenderSourceIdentities(
        editorialCase,
        mediaProbes,
        mediaContentBindings,
      );
      const mediaSourceBindings = verifiedMediaSourceBindings(
        editorialCase,
        mediaProbes,
      );
      const mediaWorkload = verifiedMediaWorkload(
        editorialCase,
        mediaProbes,
      );
      const mediaDurationsUs = verifiedMediaDurationsUs(
        editorialCase,
        mediaProbes,
      );
      const evidenceBundleDigest = verifiedEvidenceBundleDigest(
        editorialCase,
        dataset,
        frozenEvidenceBundlesByCaseId?.[editorialCase.id],
        mediaContentBindings,
        mediaDurationsUs,
      );
      return {
        runId: editorialEvaluationRunId({
          datasetId: dataset.id,
          casesId: casesManifest.id,
          datasetDigest,
          casesDigest,
          executionIdentityDigest,
          run: {
            caseId: editorialCase.id,
            split: editorialCase.split,
            eventKey: editorialCase.eventKey,
            seed,
            materialKeys: [...editorialCase.materialKeys],
            caseDigest,
            materialManifestDigest: materialDigest,
            mediaContentDigest,
            mediaContentBindings,
            renderSourceIdentities,
            mediaProbeDigest,
            mediaSourceBindings,
            mediaDurationsUs,
            mediaWorkload,
            cacheState,
            machineChainConfiguration,
            machineChainConfigurationDigest,
            evidenceBundleDigest,
            plannerIdentityDigest,
            curatorIdentityDigest,
            criticIdentityDigest,
            renderTrustStoreDigest,
            humanReviewTrustStoreDigest,
          },
        }),
        caseId: editorialCase.id,
        split: editorialCase.split,
        eventKey: editorialCase.eventKey,
        seed,
        materialKeys: [...editorialCase.materialKeys],
        caseDigest,
        materialManifestDigest: materialDigest,
        mediaContentDigest,
        mediaContentBindings,
        renderSourceIdentities,
        mediaProbeDigest,
        mediaSourceBindings,
        mediaDurationsUs,
        mediaWorkload,
        cacheState,
        machineChainConfiguration,
        machineChainConfigurationDigest,
        evidenceBundleDigest,
        plannerIdentityDigest,
        curatorIdentityDigest,
        criticIdentityDigest,
        renderTrustStoreDigest,
        humanReviewTrustStoreDigest,
      };
    }));
  const runs: EditorialEvaluationRunPlanEntry[] = inputRuns.map(
    (run, ordinal) => ({ ordinal, ...run }),
  );
  const canComplete = completionEligibility(provenance, runs);
  const stablePlan = {
    version: EDITORIAL_EVALUATION_PLAN_VERSION,
    runnerVersion: EDITORIAL_EVALUATION_RUNNER_VERSION,
    datasetId: dataset.id,
    casesId: casesManifest.id,
    datasetDigest,
    casesDigest,
    executionIdentityDigest,
    splits,
    seeds,
    expectedStages: EDITORIAL_EVALUATION_STAGES,
    runs,
    completionEligibility: canComplete.status === "available"
      ? { status: "available", value: canComplete.value }
      : { status: "unavailable" },
  };
  return {
    version: EDITORIAL_EVALUATION_PLAN_VERSION,
    runnerVersion: EDITORIAL_EVALUATION_RUNNER_VERSION,
    datasetId: dataset.id,
    casesId: casesManifest.id,
    planDigest: digestJson(stablePlan),
    datasetDigest,
    casesDigest,
    executionIdentityDigest,
    splits,
    seeds,
    runCount: runs.length,
    expectedStages: [...EDITORIAL_EVALUATION_STAGES],
    runs,
    completionEligibility: canComplete,
  };
}

const RUN_PLAN_AVAILABILITY_FIELDS = [
  "mediaContentDigest",
  "mediaContentBindings",
  "renderSourceIdentities",
  "mediaProbeDigest",
  "mediaSourceBindings",
  "mediaDurationsUs",
  "mediaWorkload",
  "cacheState",
  "machineChainConfiguration",
  "machineChainConfigurationDigest",
  "evidenceBundleDigest",
  "plannerIdentityDigest",
  "curatorIdentityDigest",
  "criticIdentityDigest",
  "renderTrustStoreDigest",
  "humanReviewTrustStoreDigest",
] as const;

const RUN_PLAN_ENTRY_FIELDS = [
  "runId",
  "ordinal",
  "caseId",
  "split",
  "eventKey",
  "seed",
  "materialKeys",
  "caseDigest",
  "materialManifestDigest",
  ...RUN_PLAN_AVAILABILITY_FIELDS,
] as const;

type RunPlanAvailabilityField =
  typeof RUN_PLAN_AVAILABILITY_FIELDS[number];

const RUN_PLAN_DIGEST_AVAILABILITY_FIELDS = new Set<RunPlanAvailabilityField>([
  "mediaContentDigest",
  "mediaProbeDigest",
  "machineChainConfigurationDigest",
  "evidenceBundleDigest",
  "plannerIdentityDigest",
  "curatorIdentityDigest",
  "criticIdentityDigest",
  "renderTrustStoreDigest",
  "humanReviewTrustStoreDigest",
]);

type StrictOwnDataEntry = readonly [string, unknown];

/**
 * Reads a JSON object without invoking a property getter. RunPlan is a public
 * JSON artifact, so class instances, polluted prototypes, accessors, symbols,
 * and hidden fields are all outside its runtime contract.
 */
function strictOwnDataEntries(value: unknown): StrictOwnDataEntry[] | undefined {
  if (
    !value
    || typeof value !== "object"
    || Array.isArray(value)
    || Object.getPrototypeOf(value) !== Object.prototype
  ) {
    return undefined;
  }
  const entries: StrictOwnDataEntry[] = [];
  for (const key of Reflect.ownKeys(value)) {
    if (typeof key !== "string") return undefined;
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (
      !descriptor
      || !descriptor.enumerable
      || !Object.prototype.hasOwnProperty.call(descriptor, "value")
    ) {
      return undefined;
    }
    entries.push([key, descriptor.value]);
  }
  return entries;
}

function strictOwnDataArrayValues(value: unknown): unknown[] | undefined {
  if (
    !Array.isArray(value)
    || Object.getPrototypeOf(value) !== Array.prototype
  ) {
    return undefined;
  }
  const lengthDescriptor = Object.getOwnPropertyDescriptor(value, "length");
  if (
    !lengthDescriptor
    || !Object.prototype.hasOwnProperty.call(lengthDescriptor, "value")
    || !Number.isSafeInteger(lengthDescriptor.value)
    || Number(lengthDescriptor.value) < 0
  ) {
    return undefined;
  }
  const length = Number(lengthDescriptor.value);
  const expectedKeys = new Set<PropertyKey>([
    "length",
    ...Array.from({ length }, (_, index) => String(index)),
  ]);
  if (
    Reflect.ownKeys(value).some((key) => !expectedKeys.has(key))
    || Reflect.ownKeys(value).length !== expectedKeys.size
  ) {
    return undefined;
  }
  const values: unknown[] = [];
  for (let index = 0; index < length; index += 1) {
    const descriptor = Object.getOwnPropertyDescriptor(value, String(index));
    if (
      !descriptor
      || !descriptor.enumerable
      || !Object.prototype.hasOwnProperty.call(descriptor, "value")
    ) {
      return undefined;
    }
    values.push(descriptor.value);
  }
  return values;
}

function exactStrictDataKeys(
  entries: readonly StrictOwnDataEntry[],
  expected: readonly string[],
): boolean {
  return JSON.stringify(entries.map(([key]) => key).sort())
    === JSON.stringify([...expected].sort());
}

function strictAvailabilitySnapshot(value: unknown):
  | { status: "available"; value: unknown }
  | { status: "unavailable"; reason: string }
  | undefined {
  const entries = strictOwnDataEntries(value);
  if (!entries) return undefined;
  const byKey = new Map(entries);
  const status = byKey.get("status");
  if (
    status === "available"
    && exactStrictDataKeys(entries, ["status", "value"])
  ) {
    return { status, value: byKey.get("value") };
  }
  const reason = byKey.get("reason");
  if (
    status === "unavailable"
    && exactStrictDataKeys(entries, ["reason", "status"])
    && typeof reason === "string"
    && Boolean(reason.trim())
  ) {
    return { status, reason };
  }
  return undefined;
}

function validRunPlanAvailability(value: unknown): boolean {
  return strictAvailabilitySnapshot(value) !== undefined;
}

const INVALID_RUN_PLAN_MAP_KEYS = new Set([
  "__proto__",
  "constructor",
  "prototype",
]);

function validRunPlanMaterialKey(value: unknown): value is string {
  return typeof value === "string"
    && value.length > 0
    && value.length <= 1_024
    && value === value.trim()
    && !/[\u0000-\u001f\u007f]/.test(value)
    && !INVALID_RUN_PLAN_MAP_KEYS.has(value);
}

function strictMaterialMap(
  value: unknown,
  materialKeys: readonly string[],
  validValue: (value: unknown, materialKey: string) => boolean,
): Map<string, unknown> | undefined {
  const entries = strictOwnDataEntries(value);
  if (
    !entries
    || !exactStrictDataKeys(entries, materialKeys)
    || entries.some(([key, entryValue]) =>
      !validRunPlanMaterialKey(key) || !validValue(entryValue, key))
  ) {
    return undefined;
  }
  return new Map(entries);
}

function validRenderSourceIdentities(
  value: unknown,
  materialKeys: readonly string[],
): boolean {
  return Boolean(strictMaterialMap(
    value,
    materialKeys,
    (identity) => {
      const entries = strictOwnDataEntries(identity);
      if (
        !entries
        || !exactStrictDataKeys(
          entries,
          ["mediaSha256", "bytes", "ffprobeDigestSha256"],
        )
      ) {
        return false;
      }
      const byKey = new Map(entries);
      return validSha256(byKey.get("mediaSha256"))
        && Number.isSafeInteger(byKey.get("bytes"))
        && Number(byKey.get("bytes")) > 0
        && validSha256(byKey.get("ffprobeDigestSha256"));
    },
  ));
}

function validMediaWorkload(value: unknown): boolean {
  const entries = strictOwnDataEntries(value);
  if (
    !entries
    || !exactStrictDataKeys(
      entries,
      ["totalBytes", "totalDurationSec", "estimatedSourceFrames"],
    )
  ) {
    return false;
  }
  const byKey = new Map(entries);
  const totalBytes = byKey.get("totalBytes");
  const totalDurationSec = byKey.get("totalDurationSec");
  const estimatedSourceFrames = byKey.get("estimatedSourceFrames");
  return Number.isSafeInteger(totalBytes)
    && Number(totalBytes) > 0
    && typeof totalDurationSec === "number"
    && Number.isFinite(totalDurationSec)
    && totalDurationSec > 0
    && totalDurationSec <= Number.MAX_SAFE_INTEGER / 1_000_000
    && Number.isSafeInteger(estimatedSourceFrames)
    && Number(estimatedSourceFrames) >= 0;
}

function validRunPlanAvailableValue(
  field: RunPlanAvailabilityField,
  value: unknown,
  materialKeys: readonly string[],
): boolean {
  if (RUN_PLAN_DIGEST_AVAILABILITY_FIELDS.has(field)) {
    return validSha256(value);
  }
  if (
    field === "mediaContentBindings"
    || field === "mediaSourceBindings"
  ) {
    return Boolean(strictMaterialMap(
      value,
      materialKeys,
      (binding) => validSha256(binding),
    ));
  }
  if (field === "mediaDurationsUs") {
    return Boolean(strictMaterialMap(
      value,
      materialKeys,
      (durationUs) =>
        Number.isSafeInteger(durationUs)
        && Number(durationUs) > 0
        && Number(durationUs) <= Number.MAX_SAFE_INTEGER,
    ));
  }
  if (field === "renderSourceIdentities") {
    return validRenderSourceIdentities(value, materialKeys);
  }
  if (field === "mediaWorkload") {
    return validMediaWorkload(value);
  }
  if (field === "cacheState") {
    return ["cold", "hot", "unknown", "mixed"].includes(String(value))
      && typeof value === "string";
  }
  if (field === "machineChainConfiguration") {
    try {
      normalizeEditorialDevMachineConfiguration(value);
      return true;
    } catch {
      return false;
    }
  }
  return false;
}

function validRunPlanAvailabilityField(
  field: RunPlanAvailabilityField,
  value: unknown,
  materialKeys: readonly string[],
): boolean {
  const snapshot = strictAvailabilitySnapshot(value);
  return snapshot?.status === "unavailable"
    || (
      snapshot?.status === "available"
      && validRunPlanAvailableValue(field, snapshot.value, materialKeys)
    );
}

function runPlanAvailabilityIdentity(
  value: EditorialEvaluationAvailability<unknown>,
): Record<string, unknown> {
  return value.status === "available"
    ? { status: "available", value: value.value }
    : { status: "unavailable" };
}

function runPlanCaseInvariant(
  run: EditorialEvaluationRunPlanEntry,
): string {
  return digestJson({
    caseId: run.caseId,
    split: run.split,
    eventKey: run.eventKey,
    materialKeys: run.materialKeys,
    caseDigest: run.caseDigest,
    materialManifestDigest: run.materialManifestDigest,
    mediaContentDigest:
      runPlanAvailabilityIdentity(run.mediaContentDigest),
    mediaContentBindings:
      runPlanAvailabilityIdentity(run.mediaContentBindings),
    renderSourceIdentities:
      runPlanAvailabilityIdentity(run.renderSourceIdentities),
    mediaProbeDigest:
      runPlanAvailabilityIdentity(run.mediaProbeDigest),
    mediaSourceBindings:
      runPlanAvailabilityIdentity(run.mediaSourceBindings),
    mediaDurationsUs:
      runPlanAvailabilityIdentity(run.mediaDurationsUs),
    mediaWorkload:
      runPlanAvailabilityIdentity(run.mediaWorkload),
    cacheState: runPlanAvailabilityIdentity(run.cacheState),
    evidenceBundleDigest:
      runPlanAvailabilityIdentity(run.evidenceBundleDigest),
    plannerIdentityDigest:
      runPlanAvailabilityIdentity(run.plannerIdentityDigest),
    curatorIdentityDigest:
      runPlanAvailabilityIdentity(run.curatorIdentityDigest),
    criticIdentityDigest:
      runPlanAvailabilityIdentity(run.criticIdentityDigest),
    renderTrustStoreDigest:
      runPlanAvailabilityIdentity(run.renderTrustStoreDigest),
    humanReviewTrustStoreDigest:
      runPlanAvailabilityIdentity(run.humanReviewTrustStoreDigest),
  });
}

/**
 * Verifies the public, content-addressed RunPlan shape and preimages.
 *
 * This proves internal integrity, not who authorized the plan. Production
 * callers must still use a freshly built plan or pin its expected planDigest
 * outside the artifact root.
 */
export function inspectEditorialEvaluationRunPlan(
  value: unknown,
): { valid: boolean; errors: string[] } {
  const errors: string[] = [];
  if (!isRecord(value)) {
    return { valid: false, errors: ["RunPlan 必须是 JSON 对象。"] };
  }
  validateKnownKeys(
    value,
    [
      "version",
      "runnerVersion",
      "datasetId",
      "casesId",
      "planDigest",
      "datasetDigest",
      "casesDigest",
      "executionIdentityDigest",
      "splits",
      "seeds",
      "runCount",
      "expectedStages",
      "runs",
      "completionEligibility",
    ],
    "RunPlan",
    errors,
  );
  const plan = value as unknown as EditorialEvaluationRunPlan;
  if (
    plan.version !== EDITORIAL_EVALUATION_PLAN_VERSION
    || plan.runnerVersion !== EDITORIAL_EVALUATION_RUNNER_VERSION
  ) {
    errors.push("RunPlan version/runnerVersion 与当前 runner 不一致。");
  }
  for (const [label, identity] of [
    ["datasetId", plan.datasetId],
    ["casesId", plan.casesId],
  ] as const) {
    if (typeof identity !== "string" || !identity.trim()) {
      errors.push(`RunPlan.${label} 必须是非空字符串。`);
    }
  }
  for (const [label, digest] of [
    ["planDigest", plan.planDigest],
    ["datasetDigest", plan.datasetDigest],
    ["casesDigest", plan.casesDigest],
    ["executionIdentityDigest", plan.executionIdentityDigest],
  ] as const) {
    if (!validSha256(digest)) {
      errors.push(`RunPlan.${label} 必须是 SHA-256。`);
    }
  }
  if (
    !Array.isArray(plan.expectedStages)
    || plan.expectedStages.length !== EDITORIAL_EVALUATION_STAGES.length
    || plan.expectedStages.some(
      (stage, index) => stage !== EDITORIAL_EVALUATION_STAGES[index],
    )
  ) {
    errors.push("RunPlan.expectedStages 与当前 runner 不一致。");
  }
  if (
    !Array.isArray(plan.splits)
    || plan.splits.length === 0
    || new Set(plan.splits).size !== plan.splits.length
    || plan.splits.some((split) =>
      !["dev", "holdout", "stress"].includes(String(split)))
  ) {
    errors.push("RunPlan.splits 必须是唯一且合法的冻结选择。");
  }
  if (
    !Array.isArray(plan.seeds)
    || plan.seeds.length === 0
    || new Set(plan.seeds).size !== plan.seeds.length
    || plan.seeds.some((seed) =>
      !Number.isSafeInteger(seed)
      || seed < 0
      || seed > 0xffff_ffff)
  ) {
    errors.push("RunPlan.seeds 必须是唯一的 uint32 冻结选择。");
  }
  if (
    !Array.isArray(plan.runs)
    || plan.runs.length === 0
    || !Number.isSafeInteger(plan.runCount)
    || plan.runCount !== plan.runs.length
  ) {
    errors.push("RunPlan.runCount 必须等于非空 runs 数组长度。");
  }

  const validRuns = Array.isArray(plan.runs)
    ? plan.runs.filter((run): run is EditorialEvaluationRunPlanEntry =>
      isRecord(run))
    : [];
  if (Array.isArray(plan.runs) && validRuns.length !== plan.runs.length) {
    errors.push("RunPlan.runs 只能包含对象。");
  }
  const seenRunIds = new Set<string>();
  const seenCaseSeedKeys = new Set<string>();
  const seenMachinePlanIds = new Set<string>();
  const seenRenderRequestIds = new Set<string>();
  const caseGroups = new Map<string, {
    invariant: string;
    seeds: number[];
  }>();
  const closedCaseGroups = new Set<string>();
  let activeCaseId: string | undefined;
  for (const [index, run] of validRuns.entries()) {
    validateKnownKeys(
      run as unknown as Record<string, unknown>,
      RUN_PLAN_ENTRY_FIELDS,
      `RunPlan.runs[${index}]`,
      errors,
    );
    const runEntries = strictOwnDataEntries(run);
    if (!runEntries) {
      errors.push(
        `RunPlan.runs[${index}] must contain complete plain JSON data fields.`,
      );
      continue;
    }
    if (!exactStrictDataKeys(runEntries, RUN_PLAN_ENTRY_FIELDS)) {
      errors.push(
        `RunPlan.runs[${index}] must contain complete plain JSON data fields.`,
      );
    }
    const runByKey = new Map(runEntries);
    const materialKeyValues = strictOwnDataArrayValues(run.materialKeys);
    const materialKeys = materialKeyValues?.filter(
      (key): key is string => validRunPlanMaterialKey(key),
    ) ?? [];
    if (
      typeof run.runId !== "string"
      || !run.runId.trim()
      || seenRunIds.has(run.runId)
    ) {
      errors.push(`RunPlan.runs[${index}].runId 无效或重复。`);
    } else {
      seenRunIds.add(run.runId);
    }
    if (
      run.ordinal !== index
      || typeof run.caseId !== "string"
      || !run.caseId.trim()
      || typeof run.eventKey !== "string"
      || !run.eventKey.trim()
      || !["dev", "holdout", "stress"].includes(run.split)
      || !Number.isSafeInteger(run.seed)
      || run.seed < 0
      || run.seed > 0xffff_ffff
      || !materialKeyValues
      || materialKeys.length === 0
      || materialKeys.length !== materialKeyValues.length
      || new Set(materialKeys).size !== materialKeys.length
      || !validSha256(run.caseDigest)
      || !validSha256(run.materialManifestDigest)
    ) {
      errors.push(`RunPlan.runs[${index}] 的基础身份无效。`);
    }
    if (
      !materialKeyValues
      || materialKeys.length === 0
      || materialKeys.length !== materialKeyValues.length
    ) {
      continue;
    }
    const invalidAvailabilityFields = RUN_PLAN_AVAILABILITY_FIELDS
      .filter((field) =>
        !validRunPlanAvailabilityField(
          field,
          runByKey.get(field),
          materialKeys,
        ));
    if (invalidAvailabilityFields.length > 0) {
      errors.push(
        `RunPlan.runs[${index}] 的 availability 结构无效：${invalidAvailabilityFields.join(", ")}。`,
      );
      continue;
    }
    if (
      run.machineChainConfiguration.status
        !== run.machineChainConfigurationDigest.status
    ) {
      errors.push(
        `RunPlan.runs[${index}] 的机器链配置 availability 不一致。`,
      );
    } else if (
      run.machineChainConfiguration.status === "available"
      && run.machineChainConfigurationDigest.status === "available"
    ) {
      try {
        const normalizedMachineChainConfiguration =
          normalizeEditorialDevMachineConfiguration(
            run.machineChainConfiguration.value,
          );
        if (
          digestEditorialDevMachineConfiguration(
            normalizedMachineChainConfiguration,
          ) !== run.machineChainConfigurationDigest.value
        ) {
          errors.push(
            `RunPlan.runs[${index}] 的机器链配置 digest 不一致。`,
          );
        }
        if (seenMachinePlanIds.has(normalizedMachineChainConfiguration.planId)) {
          errors.push(
            `RunPlan.runs[${index}] 的 machine planId 重复。`,
          );
        }
        if (
          seenRenderRequestIds.has(
            normalizedMachineChainConfiguration.render.requestId,
          )
        ) {
          errors.push(
            `RunPlan.runs[${index}] 的 render requestId 重复。`,
          );
        }
        seenMachinePlanIds.add(normalizedMachineChainConfiguration.planId);
        seenRenderRequestIds.add(
          normalizedMachineChainConfiguration.render.requestId,
        );
      } catch {
        errors.push(`RunPlan.runs[${index}] 的机器链配置无效。`);
      }
    }
    try {
      const expectedRunId = editorialEvaluationRunId({
        datasetId: plan.datasetId,
        casesId: plan.casesId,
        datasetDigest: plan.datasetDigest,
        casesDigest: plan.casesDigest,
        executionIdentityDigest: plan.executionIdentityDigest,
        run,
      });
      if (run.runId !== expectedRunId) {
        errors.push(`RunPlan.runs[${index}].runId 与完整身份不一致。`);
      }
    } catch {
      errors.push(`RunPlan.runs[${index}] 无法重算 runId。`);
    }
    const caseSeedKey = `${run.caseId}\u0000${run.seed}`;
    if (seenCaseSeedKeys.has(caseSeedKey)) {
      errors.push(`RunPlan caseId/seed 重复：${run.caseId}/${run.seed}。`);
    }
    seenCaseSeedKeys.add(caseSeedKey);
    if (activeCaseId !== run.caseId) {
      if (activeCaseId !== undefined) closedCaseGroups.add(activeCaseId);
      if (closedCaseGroups.has(run.caseId)) {
        errors.push(`RunPlan case ${run.caseId} 的 runs 必须连续。`);
      }
      activeCaseId = run.caseId;
    }
    let invariant = "";
    try {
      invariant = runPlanCaseInvariant(run);
    } catch {
      errors.push(`RunPlan case ${run.caseId} 的冻结身份无法重算。`);
    }
    const group = caseGroups.get(run.caseId);
    if (!group) {
      caseGroups.set(run.caseId, { invariant, seeds: [run.seed] });
    } else {
      if (group.invariant !== invariant) {
        errors.push(`RunPlan case ${run.caseId} 的跨 seed 身份不一致。`);
      }
      group.seeds.push(run.seed);
    }
  }

  if (Array.isArray(plan.splits) && Array.isArray(plan.seeds)) {
    const representedSplits =
      [...new Set(validRuns.map((run) => run.split))].sort();
    const representedSeeds =
      [...new Set(validRuns.map((run) => run.seed))]
        .sort((left, right) => left - right);
    if (
      JSON.stringify([...plan.splits].sort())
        !== JSON.stringify(representedSplits)
      || JSON.stringify([...plan.seeds].sort((left, right) => left - right))
        !== JSON.stringify(representedSeeds)
    ) {
      errors.push("RunPlan.splits/seeds 未精确表示 runs。");
    }
    for (const [caseId, group] of caseGroups) {
      if (JSON.stringify(group.seeds) !== JSON.stringify(plan.seeds)) {
        errors.push(`RunPlan case ${caseId} 未覆盖完整 seed 序列。`);
      }
    }
  }

  if (!validRunPlanAvailability(plan.completionEligibility)) {
    errors.push("RunPlan.completionEligibility 结构无效。");
  } else if (plan.completionEligibility.status === "available") {
    const proof = plan.completionEligibility.value;
    const proofEntries = strictOwnDataEntries(proof);
    const proofByKey = new Map(proofEntries ?? []);
    if (
      !proofEntries
      || !exactStrictDataKeys(
        proofEntries,
        ["mediaContentVerified", "reproducibleProvenance"],
      )
      || proofByKey.get("mediaContentVerified") !== true
      || proofByKey.get("reproducibleProvenance") !== true
    ) {
      errors.push("RunPlan.completionEligibility 证明无效。");
    }
  }

  if (
    plan.completionEligibility?.status === "available"
    && !(
      Array.isArray(plan.runs)
      && validRuns.length === plan.runs.length
      && validRuns.every((run) => {
        const runEntries = strictOwnDataEntries(run);
        if (!runEntries) return false;
        const runByKey = new Map(runEntries);
        return RUN_PLAN_AVAILABILITY_FIELDS.every((field) =>
          strictAvailabilitySnapshot(runByKey.get(field))?.status
            === "available");
      })
    )
  ) {
    errors.push(
      "RunPlan.completionEligibility cannot be available while any run availability is unavailable or malformed.",
    );
  }

  if (errors.length === 0 && validSha256(plan.planDigest)) {
    try {
      const stablePlan = {
        version: plan.version,
        runnerVersion: plan.runnerVersion,
        datasetId: plan.datasetId,
        casesId: plan.casesId,
        datasetDigest: plan.datasetDigest,
        casesDigest: plan.casesDigest,
        executionIdentityDigest: plan.executionIdentityDigest,
        splits: plan.splits,
        seeds: plan.seeds,
        expectedStages: plan.expectedStages,
        runs: plan.runs,
        completionEligibility:
          plan.completionEligibility?.status === "available"
            ? {
              status: "available" as const,
              value: plan.completionEligibility.value,
            }
            : { status: "unavailable" as const },
      };
      if (digestJson(stablePlan) !== plan.planDigest) {
        errors.push("RunPlan.planDigest 与完整公开 preimage 不一致。");
      }
    } catch {
      errors.push("RunPlan.planDigest 无法重算。");
    }
  }
  return { valid: errors.length === 0, errors };
}

export function createEditorialEvaluationCheckpoint(
  plan: EditorialEvaluationRunPlan,
  updatedAt?: string,
): EditorialEvaluationCheckpoint {
  const planInspection = inspectEditorialEvaluationRunPlan(plan);
  if (!planInspection.valid) {
    throw new Error(
      `不能为无效 RunPlan 创建 checkpoint：${planInspection.errors.join("；")}`,
    );
  }
  return {
    version: EDITORIAL_EVALUATION_CHECKPOINT_VERSION,
    planDigest: plan.planDigest,
    updatedAt: normalizeGeneratedAt(updatedAt),
    runs: plan.runs.map((run) => ({
      runId: run.runId,
      status: "planned",
      attempt: 0,
      stageMeasurements: [],
      artifacts: [],
    })),
  };
}

function validSha256(value: unknown): boolean {
  return typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
}

function validFormalServerModelSummary(
  value: unknown,
  identity: unknown,
): boolean {
  return isRecord(value)
    && isRecord(identity)
    && value.status === "available"
    && value.source === "response.model"
    && typeof value.model === "string"
    && value.model === identity.model;
}

function sameUniqueStringSet(left: unknown, right: unknown): boolean {
  if (!Array.isArray(left) || !Array.isArray(right)) return false;
  if (
    left.length !== right.length
    || left.some((value) => typeof value !== "string" || !value.trim())
    || right.some((value) => typeof value !== "string" || !value.trim())
  ) {
    return false;
  }
  const leftValues = new Set(left);
  const rightValues = new Set(right);
  return leftValues.size === left.length
    && rightValues.size === right.length
    && [...leftValues].every((value) => rightValues.has(value));
}

function validRelativeArtifactPath(value: unknown): boolean {
  if (typeof value !== "string" || !value || value.includes("\0")) return false;
  if (
    path.posix.isAbsolute(value)
    || path.win32.isAbsolute(value)
    || value.includes(":")
  ) {
    return false;
  }
  const segments = value.split(/[\\/]/);
  return !segments.some((segment) =>
    segment === "" || segment === "." || segment === "..");
}

function timestampMillis(value: unknown): number | undefined {
  if (typeof value !== "string" || !value.trim()) return undefined;
  const milliseconds = Date.parse(value);
  if (!Number.isFinite(milliseconds)) return undefined;
  return new Date(milliseconds).toISOString() === value
    ? milliseconds
    : undefined;
}

function validateCompletedStageMetrics(
  runId: string,
  stage: EditorialEvaluationStage,
  measurement: Record<string, unknown>,
  errors: string[],
): void {
  for (const field of REQUIRED_COMPLETED_STAGE_METRICS[stage]) {
    const value = measurement[field];
    if (!Number.isFinite(value) || Number(value) <= 0) {
      errors.push(
        `checkpoint ${runId} 阶段 ${stage} 完成但缺少正数 ${field}。`,
      );
    }
  }
  if (!isRecord(measurement.resources)) {
    errors.push(
      `checkpoint ${runId} 阶段 ${stage} 完成但缺少 resources 采样。`,
    );
    return;
  }
  if (
    !Number.isSafeInteger(measurement.resources.peakRssBytes)
    || Number(measurement.resources.peakRssBytes) <= 0
  ) {
    errors.push(
      `checkpoint ${runId} 阶段 ${stage} 完成但缺少正数 resources.peakRssBytes。`,
    );
  }
  if (
    !Number.isSafeInteger(measurement.resources.peakTemporaryBytes)
    || Number(measurement.resources.peakTemporaryBytes) < 0
  ) {
    errors.push(
      `checkpoint ${runId} 阶段 ${stage} 完成但缺少非负 resources.peakTemporaryBytes。`,
    );
  }
}

function validateCompletedRunTiming(
  runId: string,
  startedAt: number | undefined,
  finishedAt: number | undefined,
  observedStages: ReadonlyMap<
    EditorialEvaluationStage,
    Record<string, unknown>
  >,
  errors: string[],
): void {
  if (startedAt === undefined || finishedAt === undefined) return;
  const wallTimeMs = finishedAt - startedAt;
  if (wallTimeMs <= 0) {
    errors.push(`checkpoint ${runId} 完成态 wall time 必须为正数。`);
    return;
  }
  const measuredStageMs = [...observedStages.values()].reduce(
    (sum, measurement) =>
      sum + (
        Number.isFinite(measurement.elapsedMs)
          ? Number(measurement.elapsedMs)
          : 0
      ),
    0,
  );
  const overlapToleranceMs = Math.max(1_000, wallTimeMs * 0.05);
  if (measuredStageMs > wallTimeMs + overlapToleranceMs) {
    errors.push(
      `checkpoint ${runId} 的阶段耗时总和超过 wall time 容差。`,
    );
  }
  const unmeasuredToleranceMs = Math.max(5_000, measuredStageMs * 0.2);
  if (wallTimeMs > measuredStageMs + unmeasuredToleranceMs) {
    errors.push(
      `checkpoint ${runId} 的 wall time 与阶段耗时总和不一致。`,
    );
  }
}

function validateArtifactBindings(
  run: EditorialEvaluationRunPlanEntry,
  artifactsByKind: Map<
    EditorialEvaluationArtifactKind,
    Record<string, unknown>
  >,
  observedStages: ReadonlyMap<
    EditorialEvaluationStage,
    Record<string, unknown>
  >,
  verifiedArtifacts:
    | Record<string, EditorialEvaluationVerifiedArtifact>
    | undefined,
  scope: "awaiting_human_review" | "completed",
  errors: string[],
): void {
  const verifiedFor = (
    kind: EditorialEvaluationArtifactKind,
  ): EditorialEvaluationVerifiedArtifact | undefined => {
    const relativePath = artifactsByKind.get(kind)?.relativePath;
    return typeof relativePath === "string"
      ? verifiedArtifacts?.[relativePath]
      : undefined;
  };
  const editPlanMetadata = verifiedFor("edit_plan")
    ?.semanticValidation?.metadata;
  const manifestMetadata = verifiedFor("run_manifest")
    ?.semanticValidation?.metadata;
  if (scope === "completed") {
    if (
      !manifestMetadata
      || manifestMetadata.runId !== run.runId
      || manifestMetadata.caseId !== run.caseId
      || JSON.stringify(manifestMetadata.materialKeys) !== JSON.stringify(
        run.materialKeys,
      )
      || !String(manifestMetadata.planId || "").trim()
      || !manifestMetadata.artifacts
    ) {
      errors.push(
        `checkpoint ${run.runId} 的 run_manifest 未绑定当前 run/case/materials。`,
      );
      return;
    }
    for (const kind of REQUIRED_COMPLETED_RUN_ARTIFACT_KINDS) {
      if (kind === "run_manifest") continue;
      const artifact = artifactsByKind.get(kind);
      const manifestArtifact = manifestMetadata.artifacts[kind];
      if (
        !artifact
        || !manifestArtifact
        || manifestArtifact.relativePath !== artifact.relativePath
        || manifestArtifact.sha256 !== artifact.sha256
        || manifestArtifact.bytes !== artifact.bytes
      ) {
        errors.push(
          `checkpoint ${run.runId} 的 run_manifest 未绑定 ${kind} artifact。`,
        );
      }
    }
  }
  const boundPlanId = scope === "completed"
    ? manifestMetadata?.planId
    : editPlanMetadata?.planId;
  if (!String(boundPlanId || "").trim()) {
    errors.push(
      `checkpoint ${run.runId} 的机器 artifact 缺少有效 planId。`,
    );
    return;
  }
  const evidenceMetadata = verifiedFor("evidence_bundle")
    ?.semanticValidation?.metadata;
  if (
    run.evidenceBundleDigest.status !== "available"
    || run.mediaContentBindings.status !== "available"
    || evidenceMetadata?.caseId !== run.caseId
    || evidenceMetadata?.evidenceBundleDigest
      !== run.evidenceBundleDigest.value
    || !isRecord(evidenceMetadata?.mediaContentBindings)
    || digestJson(evidenceMetadata.mediaContentBindings)
      !== digestJson(run.mediaContentBindings.value)
    || !Array.isArray(evidenceMetadata.referenceVideoIds)
    || JSON.stringify([...evidenceMetadata.referenceVideoIds].sort())
      !== JSON.stringify([...run.materialKeys].sort())
    || !Array.isArray(evidenceMetadata.candidateIds)
    || evidenceMetadata.candidateIds.length === 0
    || !Array.isArray(evidenceMetadata.shotIds)
    || evidenceMetadata.shotIds.length === 0
  ) {
    errors.push(
      `checkpoint ${run.runId} 的 evidence bundle 未绑定预冻结 case/媒体内容。`,
    );
  }
  const editPlanId = verifiedFor("edit_plan")
    ?.semanticValidation?.metadata?.planId;
  const editScriptMetadata = verifiedFor("edit_script")
    ?.semanticValidation?.metadata;
  const scriptPlanId = verifiedFor("script_evaluation")
    ?.semanticValidation?.metadata?.planId;
  const proxyManifestMetadata = verifiedFor("proxy_manifest")
    ?.semanticValidation?.metadata;
  const inventoryMetadata = verifiedFor("useful_inventory")
    ?.semanticValidation?.metadata;
  const scriptEvaluationMetadata = verifiedFor("script_evaluation")
    ?.semanticValidation?.metadata;
  if (
    editPlanId !== boundPlanId
    || editScriptMetadata?.planId !== boundPlanId
    || scriptPlanId !== boundPlanId
    || proxyManifestMetadata?.planId !== boundPlanId
  ) {
    errors.push(
      `checkpoint ${run.runId} 的 EditPlan/script evaluation planId 不一致。`,
    );
  }
  let expectedMediaBindingsExecutionDigest = "";
  if (run.mediaContentBindings.status === "available") {
    try {
      expectedMediaBindingsExecutionDigest =
        digestEditorialMediaContentBindingsForExecution(
          run.mediaContentBindings.value,
        );
    } catch {
      expectedMediaBindingsExecutionDigest = "";
    }
  }
  if (
    run.curatorIdentityDigest?.status !== "available"
    || inventoryMetadata?.curatorStage !== "curator"
    || !isRecord(inventoryMetadata?.curatorIdentity)
    || inventoryMetadata?.curatorIdentityDigest
      !== run.curatorIdentityDigest.value
    || digestJson(inventoryMetadata.curatorIdentity)
      !== run.curatorIdentityDigest.value
    || inventoryMetadata?.curatorSeed !== run.seed
    || !validSha256(inventoryMetadata?.curatorPromptDigest)
    || !validSha256(inventoryMetadata?.curatorInputDigest)
    || !validSha256(inventoryMetadata?.curatorOutputDigest)
    || !validSha256(inventoryMetadata?.curatorExecutionDigest)
    || !validFormalServerModelSummary(
      inventoryMetadata?.curatorServerReportedModel,
      inventoryMetadata?.curatorIdentity,
    )
    || !isRecord(inventoryMetadata?.curatorUpstreamBindings)
    || run.evidenceBundleDigest.status !== "available"
    || digestJson(inventoryMetadata.curatorUpstreamBindings)
      !== digestJson({
        evidenceBundleDigestSha256:
          run.evidenceBundleDigest.value,
        mediaContentBindingsDigestSha256:
          expectedMediaBindingsExecutionDigest,
      })
  ) {
    errors.push(
      `checkpoint ${run.runId} 的 Curator execution trace 与 run plan/evidence/media 不一致。`,
    );
  }
  const editSourceBindings = editPlanMetadata?.sourceBindings;
  const editVideoIds = editPlanMetadata?.videoIds;
  if (
    run.mediaSourceBindings.status !== "available"
    || !isRecord(editSourceBindings)
    || Object.keys(editSourceBindings).length === 0
    || !Array.isArray(editVideoIds)
    || JSON.stringify([...new Set(editVideoIds)].sort())
      !== JSON.stringify(Object.keys(editSourceBindings).sort())
    || Object.entries(editSourceBindings).some(([materialKey, digest]) =>
      !run.materialKeys.includes(materialKey)
      || run.mediaSourceBindings.status !== "available"
      || run.mediaSourceBindings.value[materialKey] !== digest)
  ) {
    errors.push(
      `checkpoint ${run.runId} 的 EditPlan 未绑定当前 case 素材实物。`,
    );
  }
  if (
    run.plannerIdentityDigest?.status !== "available"
    || editPlanMetadata?.plannerStage !== "planner"
    || !isRecord(editPlanMetadata?.plannerIdentity)
    || editPlanMetadata?.plannerIdentityDigest
      !== run.plannerIdentityDigest.value
    || digestJson(editPlanMetadata.plannerIdentity)
      !== run.plannerIdentityDigest.value
    || editPlanMetadata?.plannerSeed !== run.seed
    || !validSha256(editPlanMetadata?.plannerPromptDigest)
    || !validSha256(editPlanMetadata?.plannerInputDigest)
    || !validSha256(editPlanMetadata?.plannerOutputDigest)
    || !validSha256(editPlanMetadata?.plannerExecutionDigest)
    || !validFormalServerModelSummary(
      editPlanMetadata?.plannerServerReportedModel,
      editPlanMetadata?.plannerIdentity,
    )
    || !isRecord(editPlanMetadata?.plannerUpstreamBindings)
    || run.evidenceBundleDigest.status !== "available"
    || !validSha256(inventoryMetadata?.inventoryDigest)
    || !validSha256(inventoryMetadata?.curatorOutputDigest)
    || digestJson(editPlanMetadata.plannerUpstreamBindings)
      !== digestJson({
        evidenceBundleDigestSha256:
          run.evidenceBundleDigest.value,
        inventoryDigestSha256:
          inventoryMetadata.inventoryDigest,
        curatorOutputDigestSha256:
          inventoryMetadata.curatorOutputDigest,
      })
    || editPlanMetadata?.planRunId !== run.runId
  ) {
    errors.push(
      `checkpoint ${run.runId} 的 EditPlan Planner 身份、seed、runId 或输入摘要与 run plan 不一致。`,
    );
  }
  const auditedVideoIds = editPlanMetadata?.auditedVideoIds;
  const sourceOutUsByVideoId = editPlanMetadata?.sourceOutUsByVideoId;
  if (
    !Array.isArray(auditedVideoIds)
    || JSON.stringify(auditedVideoIds)
      !== JSON.stringify(run.materialKeys)
    || run.mediaDurationsUs.status !== "available"
    || !isRecord(sourceOutUsByVideoId)
    || Object.entries(sourceOutUsByVideoId).some(([videoId, sourceOutUs]) =>
      !run.materialKeys.includes(videoId)
      || !Number.isSafeInteger(sourceOutUs)
      || Number(sourceOutUs) <= 0
      || run.mediaDurationsUs.status !== "available"
      || Number(sourceOutUs) > run.mediaDurationsUs.value[videoId])
  ) {
    errors.push(
      `checkpoint ${run.runId} 的素材审计或源时间码未覆盖当前 case。`,
    );
  }
  if (
    !Array.isArray(editScriptMetadata?.videoIds)
    || JSON.stringify([...editScriptMetadata.videoIds].sort())
      !== JSON.stringify([...(editVideoIds || [])].sort())
    || !validSha256(editPlanMetadata?.planProjectionDigest)
    || editPlanMetadata?.planProjectionDigest
      !== editScriptMetadata?.planProjectionDigest
  ) {
    errors.push(
      `checkpoint ${run.runId} 的 EditScript 与 EditPlan 素材不一致。`,
    );
  }
  if (
    run.criticIdentityDigest?.status !== "available"
    || scriptEvaluationMetadata?.criticStage !== "critic"
    || !isRecord(scriptEvaluationMetadata?.criticExecutionIdentity)
    || !isRecord(scriptEvaluationMetadata?.criticIdentity)
    || scriptEvaluationMetadata?.criticIdentityDigest
      !== run.criticIdentityDigest.value
    || scriptEvaluationMetadata.criticExecutionIdentity.provider
      !== scriptEvaluationMetadata.criticIdentity.provider
    || scriptEvaluationMetadata.criticExecutionIdentity.model
      !== scriptEvaluationMetadata.criticIdentity.model
    || scriptEvaluationMetadata.criticExecutionIdentity.revision
      !== scriptEvaluationMetadata.criticIdentity.revision
    || scriptEvaluationMetadata?.criticSeed !== run.seed
    || !validSha256(scriptEvaluationMetadata?.criticPromptDigest)
    || !validSha256(scriptEvaluationMetadata?.criticInputDigest)
    || !validSha256(scriptEvaluationMetadata?.criticOutputDigest)
    || !validSha256(scriptEvaluationMetadata?.criticExecutionDigest)
    || !validFormalServerModelSummary(
      scriptEvaluationMetadata?.criticServerReportedModel,
      scriptEvaluationMetadata?.criticExecutionIdentity,
    )
    || !isRecord(scriptEvaluationMetadata?.criticUpstreamBindings)
    || !validSha256(editScriptMetadata?.scriptSha256)
    || !validSha256(inventoryMetadata?.inventoryDigest)
    || !validSha256(editPlanMetadata?.plannerOutputDigest)
    || digestJson(scriptEvaluationMetadata.criticUpstreamBindings)
      !== digestJson({
        editScriptSha256: editScriptMetadata.scriptSha256,
        inventoryDigestSha256:
          inventoryMetadata.inventoryDigest,
        plannerOutputDigestSha256:
          editPlanMetadata.plannerOutputDigest,
      })
    || !isRecord(editPlanMetadata?.embeddedCriticExecutionIdentity)
    || editPlanMetadata?.embeddedCriticStage !== "critic"
    || digestJson(editPlanMetadata.embeddedCriticExecutionIdentity)
      !== digestJson(scriptEvaluationMetadata.criticExecutionIdentity)
    || editPlanMetadata?.embeddedCriticSeed
      !== scriptEvaluationMetadata.criticSeed
    || editPlanMetadata?.embeddedCriticPromptDigest
      !== scriptEvaluationMetadata.criticPromptDigest
    || editPlanMetadata?.embeddedCriticInputDigest
      !== scriptEvaluationMetadata.criticInputDigest
    || editPlanMetadata?.embeddedCriticOutputDigest
      !== scriptEvaluationMetadata.criticOutputDigest
    || editPlanMetadata?.embeddedCriticExecutionDigest
      !== scriptEvaluationMetadata.criticExecutionDigest
    || !isRecord(editPlanMetadata?.embeddedCriticServerReportedModel)
    || digestJson(editPlanMetadata.embeddedCriticServerReportedModel)
      !== digestJson(scriptEvaluationMetadata.criticServerReportedModel)
    || !isRecord(editPlanMetadata?.embeddedCriticUpstreamBindings)
    || digestJson(editPlanMetadata.embeddedCriticUpstreamBindings)
      !== digestJson(scriptEvaluationMetadata.criticUpstreamBindings)
  ) {
    errors.push(
      `checkpoint ${run.runId} 的 Critic execution trace 与 run plan/Planner/EditScript 不一致。`,
    );
  }
  if (
    !validSha256(inventoryMetadata?.inventoryDigest)
    || inventoryMetadata?.inventoryDigest !== editPlanMetadata?.inventoryDigest
    || inventoryMetadata?.inventoryDigest !== editScriptMetadata?.inventoryDigest
    || inventoryMetadata?.inventoryDigest
      !== scriptEvaluationMetadata?.inventoryDigest
    || inventoryMetadata?.goal !== editPlanMetadata?.goal
    || inventoryMetadata?.goal !== editScriptMetadata?.goal
    || !validSha256(editPlanMetadata?.metricsDigest)
    || editPlanMetadata?.metricsDigest !== editScriptMetadata?.metricsDigest
    || !validSha256(editScriptMetadata?.scriptSha256)
    || editScriptMetadata?.scriptSha256
      !== scriptEvaluationMetadata?.scriptSha256
    || !validSha256(editScriptMetadata?.inventoryDigest)
    || editScriptMetadata?.inventoryDigest
      !== scriptEvaluationMetadata?.inventoryDigest
    || !validSha256(editScriptMetadata?.metricsDigest)
    || editScriptMetadata?.metricsDigest
      !== scriptEvaluationMetadata?.metricsDigest
    || run.criticIdentityDigest.status !== "available"
    || scriptEvaluationMetadata?.criticIdentityDigest
      !== run.criticIdentityDigest.value
    || !validSha256(scriptEvaluationMetadata?.scriptEvaluationDigest)
    || scriptEvaluationMetadata?.scriptEvaluationDigest
      !== editPlanMetadata?.embeddedScriptEvaluationDigest
    || scriptEvaluationMetadata?.criticIdentityDigest
      !== editPlanMetadata?.embeddedCriticIdentityDigest
    || scriptEvaluationMetadata?.scriptSha256
      !== editPlanMetadata?.embeddedReviewScriptSha256
  ) {
    errors.push(
      `checkpoint ${run.runId} 的 EditScript 与 script evaluation 身份不一致。`,
    );
  }
  if (
    !validSha256(inventoryMetadata?.usefulCandidatesDigest)
    || inventoryMetadata?.usefulCandidatesDigest
      !== editScriptMetadata?.usefulCandidatesDigest
    || !Array.isArray(inventoryMetadata?.referenceVideoIds)
    || inventoryMetadata.referenceVideoIds.some(
      (videoId) => !run.materialKeys.includes(videoId),
    )
    || !isRecord(inventoryMetadata?.sourceOutUsByVideoId)
    || run.mediaDurationsUs.status !== "available"
    || Object.entries(inventoryMetadata.sourceOutUsByVideoId).some(
      ([videoId, sourceOutUs]) =>
        !run.materialKeys.includes(videoId)
        || !Number.isSafeInteger(sourceOutUs)
        || Number(sourceOutUs) < 0
        || run.mediaDurationsUs.status !== "available"
        || Number(sourceOutUs) > run.mediaDurationsUs.value[videoId],
    )
    || !Array.isArray(editScriptMetadata?.referenceVideoIds)
    || editScriptMetadata.referenceVideoIds.some(
      (videoId) => !run.materialKeys.includes(videoId),
    )
    || run.evidenceBundleDigest.status !== "available"
    || inventoryMetadata?.evidenceBundleDigest
      !== run.evidenceBundleDigest.value
    || editPlanMetadata?.evidenceBundleDigest
      !== run.evidenceBundleDigest.value
    || editScriptMetadata?.evidenceBundleDigest
      !== run.evidenceBundleDigest.value
    || run.mediaContentBindings.status !== "available"
    || [
      inventoryMetadata?.mediaContentBindings,
      editPlanMetadata?.mediaContentBindings,
      editScriptMetadata?.mediaContentBindings,
    ].some((bindings) =>
      !isRecord(bindings)
      || run.mediaContentBindings.status !== "available"
      || digestJson(bindings) !== digestJson(run.mediaContentBindings.value))
  ) {
    errors.push(
      `checkpoint ${run.runId} 的有用内容清单未绑定当前 case 或 EditScript。`,
    );
  }
  const allowedClipIds = new Set(editScriptMetadata?.clipIds || []);
  const allowedCandidateIds = new Set(editScriptMetadata?.candidateIds || []);
  const allowedVideoIds = new Set(editScriptMetadata?.referenceVideoIds || []);
  if (
    !Array.isArray(editScriptMetadata?.clipIds)
    || !Array.isArray(editScriptMetadata?.candidateIds)
    || !Array.isArray(editScriptMetadata?.referenceVideoIds)
    || !Array.isArray(scriptEvaluationMetadata?.referencedClipIds)
    || !Array.isArray(scriptEvaluationMetadata?.referencedCandidateIds)
    || !Array.isArray(scriptEvaluationMetadata?.referencedVideoIds)
    || scriptEvaluationMetadata.referencedClipIds.some(
      (id) => !allowedClipIds.has(id),
    )
    || scriptEvaluationMetadata.referencedCandidateIds.some(
      (id) => !allowedCandidateIds.has(id),
    )
    || scriptEvaluationMetadata.referencedVideoIds.some(
      (id) => !allowedVideoIds.has(id),
    )
  ) {
    errors.push(
      `checkpoint ${run.runId} 的 script evaluation 引用了脚本外对象。`,
    );
  }
  const proxyMetadata = verifiedFor("proxy")
    ?.semanticValidation?.metadata;
  const ffprobeMetadata = verifiedFor("ffprobe")
    ?.semanticValidation?.metadata;
  const renderRequestMetadata = verifiedFor("render_attestation_request")
    ?.semanticValidation?.metadata;
  const renderReceiptMetadata = verifiedFor("render_attestation_receipt")
    ?.semanticValidation?.metadata;
  const humanOperationsMetadata = verifiedFor("human_operations")
    ?.semanticValidation?.metadata;
  const humanReviewBundleMetadata = verifiedFor("human_review_bundle")
    ?.semanticValidation?.metadata;
  const humanReviewCampaignMetadata = verifiedFor("human_review_campaign")
    ?.semanticValidation?.metadata;
  const finalChoiceMetadata = verifiedFor("final_choice")
    ?.semanticValidation?.metadata;
  const proxyArtifact = artifactsByKind.get("proxy");
  let expectedMachineChainConfigurationDigest = "";
  if (
    run.machineChainConfiguration.status === "available"
    && run.machineChainConfigurationDigest.status === "available"
  ) {
    try {
      expectedMachineChainConfigurationDigest =
        digestEditorialDevMachineConfiguration(
          run.machineChainConfiguration.value,
        );
    } catch {
      expectedMachineChainConfigurationDigest = "";
    }
  }
  const machineChainMetadata = [
    inventoryMetadata,
    editPlanMetadata,
    scriptEvaluationMetadata,
    proxyManifestMetadata,
    renderRequestMetadata,
  ];
  if (
    !validSha256(expectedMachineChainConfigurationDigest)
    || run.machineChainConfigurationDigest.status !== "available"
    || run.machineChainConfigurationDigest.value
      !== expectedMachineChainConfigurationDigest
    || machineChainMetadata.some((metadata) =>
      metadata?.machineChainConfigurationDigest
        !== expectedMachineChainConfigurationDigest)
    || run.machineChainConfiguration.status !== "available"
    || boundPlanId !== run.machineChainConfiguration.value.planId
    || renderRequestMetadata?.renderRequestId
      !== run.machineChainConfiguration.value.render.requestId
    || renderRequestMetadata?.renderExecutorId
      !== run.machineChainConfiguration.value.render.executor.executorId
    || proxyManifestMetadata?.quality
      !== run.machineChainConfiguration.value.render.quality
  ) {
    errors.push(
      `checkpoint ${run.runId} 的机器产物未绑定 RunPlan 冻结的完整机器链配置。`,
    );
  }
  const expectedProxyWidth = proxyManifestMetadata?.quality === "final"
    ? editPlanMetadata?.finalWidth
    : editPlanMetadata?.proxyWidth;
  const expectedProxyHeight = proxyManifestMetadata?.quality === "final"
    ? editPlanMetadata?.finalHeight
    : editPlanMetadata?.proxyHeight;
  const expectedProxyFps = proxyManifestMetadata?.quality === "final"
    ? editPlanMetadata?.finalFps
    : editPlanMetadata?.proxyFps;
  if (
    !validSha256(editPlanMetadata?.proxyPlanDigest)
    || editPlanMetadata?.proxyPlanDigest
      !== proxyManifestMetadata?.proxyPlanDigest
    || !validSha256(proxyManifestMetadata?.proxySha256)
    || proxyManifestMetadata?.proxySha256 !== proxyArtifact?.sha256
    || proxyManifestMetadata?.sizeBytes !== proxyArtifact?.bytes
    || !["proxy", "final"].includes(String(proxyManifestMetadata?.quality))
    || proxyManifestMetadata?.width !== expectedProxyWidth
    || proxyManifestMetadata?.height !== expectedProxyHeight
    || proxyManifestMetadata?.fps !== expectedProxyFps
    || run.evidenceBundleDigest.status !== "available"
    || proxyManifestMetadata?.evidenceBundleDigest
      !== run.evidenceBundleDigest.value
    || run.mediaContentBindings.status !== "available"
    || !isRecord(proxyManifestMetadata?.mediaContentBindings)
    || digestJson(proxyManifestMetadata.mediaContentBindings)
      !== (
        run.mediaContentBindings.status === "available"
          ? digestJson(run.mediaContentBindings.value)
          : ""
      )
  ) {
    errors.push(
      `checkpoint ${run.runId} 的 proxy manifest 未绑定 EditPlan 与成片实物。`,
    );
  }
  if (
    !String(renderRequestMetadata?.renderRequestId || "").trim()
    || !validSha256(renderRequestMetadata?.renderRequestDigest)
    || renderRequestMetadata?.planId !== boundPlanId
    || renderRequestMetadata?.attestationPlanVersion !== 1
    || renderRequestMetadata?.attestationPlanSha256
      !== editPlanMetadata?.proxyPlanDigest
    || renderRequestMetadata?.renderRendererId
      !== "clipiq-proxy-renderer"
    || renderRequestMetadata?.renderRendererVersion !== 11
    || renderRequestMetadata?.renderDigestSha256
      !== proxyManifestMetadata?.renderDigestSha256
    || renderRequestMetadata?.renderConfigurationSha256
      !== proxyManifestMetadata?.renderConfigurationSha256
    || proxyManifestMetadata?.renderRendererId
      !== renderRequestMetadata?.renderRendererId
    || proxyManifestMetadata?.renderRendererVersion
      !== renderRequestMetadata?.renderRendererVersion
    || !isRecord(proxyManifestMetadata?.renderSourceIdentities)
    || digestJson(proxyManifestMetadata.renderSourceIdentities)
      !== digestJson(renderRequestMetadata?.renderSourceIdentities)
    || run.renderSourceIdentities.status !== "available"
    || !isRecord(renderRequestMetadata?.renderSourceIdentities)
    || digestJson(renderRequestMetadata.renderSourceIdentities)
      !== (
        run.renderSourceIdentities.status === "available"
          ? digestJson(run.renderSourceIdentities.value)
          : ""
      )
  ) {
    errors.push(
      `checkpoint ${run.runId} 的 render attestation request 未绑定计划、渲染配置或全部源素材。`,
    );
  }
  if (
    !validSha256(renderReceiptMetadata?.renderReceiptDigest)
    || renderReceiptMetadata?.renderRequestId
      !== renderRequestMetadata?.renderRequestId
    || renderReceiptMetadata?.renderRequestDigest
      !== renderRequestMetadata?.renderRequestDigest
    || renderReceiptMetadata?.renderExecutorId
      !== renderRequestMetadata?.renderExecutorId
    || !String(renderReceiptMetadata?.renderSignerKeyId || "").trim()
    || run.renderTrustStoreDigest.status !== "available"
    || renderReceiptMetadata?.renderTrustStoreDigest
      !== (
        run.renderTrustStoreDigest.status === "available"
          ? run.renderTrustStoreDigest.value
          : ""
      )
    || renderReceiptMetadata?.proxySha256 !== proxyArtifact?.sha256
    || renderReceiptMetadata?.sizeBytes !== proxyArtifact?.bytes
    || renderReceiptMetadata?.ffprobeDocumentDigest
      !== ffprobeMetadata?.ffprobeDocumentDigest
  ) {
    errors.push(
      `checkpoint ${run.runId} 的受信 render receipt 未证明当前代理实物。`,
    );
  }
  if (scope === "completed") {
    if (
      humanOperationsMetadata?.runId !== run.runId
    || humanOperationsMetadata?.caseId !== run.caseId
    || humanOperationsMetadata?.planId !== boundPlanId
    || humanOperationsMetadata?.proxySha256 !== proxyArtifact?.sha256
    || !validSha256(humanOperationsMetadata?.humanOperationsDigest)
    || !String(
      humanOperationsMetadata?.humanOperationsReviewerId || "",
    ).trim()
    || humanOperationsMetadata?.humanOperationsEvidenceStatus
      !== "unattested_self_report"
    || !Number.isSafeInteger(
      humanOperationsMetadata?.humanOperationsEventCount,
    )
    || Number(humanOperationsMetadata?.humanOperationsEventCount) < 0
    || !validSha256(
      humanOperationsMetadata?.humanOperationsStartingEditStateSha256,
    )
    || !validSha256(
      humanOperationsMetadata?.humanOperationsFinalEditStateSha256,
    )
    || !Number.isSafeInteger(
      humanOperationsMetadata?.humanOperationsTotalCount,
    )
    || Number(humanOperationsMetadata?.humanOperationsTotalCount) < 0
    || humanOperationsMetadata?.humanOperationsEventCount
      !== humanOperationsMetadata?.humanOperationsTotalCount
    || !Number.isSafeInteger(
      humanOperationsMetadata?.humanEditingTimeSec,
    )
    || Number(humanOperationsMetadata?.humanEditingTimeSec) < 0
    || typeof humanOperationsMetadata?.humanPublishable !== "boolean"
    || (
      humanOperationsMetadata?.humanPublishable === true
      && !validSha256(
        humanOperationsMetadata?.humanOperationsFinalMediaSha256,
      )
    )
    ) {
      errors.push(
        `checkpoint ${run.runId} 的人工操作记录未绑定当前 run、计划或代理实物。`,
      );
    }
    if (
      humanReviewBundleMetadata?.runId !== run.runId
    || humanReviewBundleMetadata?.caseId !== run.caseId
    || humanReviewBundleMetadata?.planId !== boundPlanId
    || !validSha256(
      humanReviewBundleMetadata?.humanReviewBundleDigest,
    )
    || !validSha256(
      humanReviewBundleMetadata?.humanReviewTrustStoreDigest,
    )
    || run.humanReviewTrustStoreDigest.status !== "available"
    || humanReviewBundleMetadata?.humanReviewTrustStoreDigest
      !== (
        run.humanReviewTrustStoreDigest.status === "available"
          ? run.humanReviewTrustStoreDigest.value
          : ""
      )
    || !validSha256(
      humanReviewBundleMetadata
        ?.humanReviewNormalizedDecisionsDigest,
    )
    || !Number.isSafeInteger(
      humanReviewBundleMetadata?.humanReviewCount,
    )
    || Number(humanReviewBundleMetadata?.humanReviewCount) < 1
    || humanReviewBundleMetadata?.humanReviewCandidateSourceRunId
      !== run.runId
    || humanReviewBundleMetadata?.humanReviewCandidateSourcePlanId
      !== boundPlanId
    || humanReviewBundleMetadata?.humanReviewCandidateProxySha256
      !== proxyArtifact?.sha256
    || humanReviewBundleMetadata?.humanReviewCandidateProxyBytes
      !== proxyArtifact?.bytes
    || humanReviewBundleMetadata?.humanReviewCandidateFfprobeDigest
      !== ffprobeMetadata?.ffprobeDocumentDigest
    || humanReviewBundleMetadata
      ?.humanReviewCandidateRenderConfigurationSha256
      !== proxyManifestMetadata?.renderConfigurationSha256
    || humanReviewBundleMetadata
      ?.humanReviewCandidateRenderReceiptDigest
      !== renderReceiptMetadata?.renderReceiptDigest
    || humanReviewBundleMetadata
      ?.humanReviewCandidateRenderTrustStoreDigest
      !== renderReceiptMetadata?.renderTrustStoreDigest
    || !String(
      humanReviewBundleMetadata?.humanReviewBaselineSourceRunId || "",
    ).trim()
    || !String(
      humanReviewBundleMetadata?.humanReviewBaselineSourcePlanId || "",
    ).trim()
    || !validSha256(
      humanReviewBundleMetadata?.humanReviewBaselineProxySha256,
    )
    || !Number.isSafeInteger(
      humanReviewBundleMetadata?.humanReviewBaselineProxyBytes,
    )
    || Number(
      humanReviewBundleMetadata?.humanReviewBaselineProxyBytes,
    ) <= 0
    || !validSha256(
      humanReviewBundleMetadata?.humanReviewBaselineFfprobeDigest,
    )
    || !validSha256(
      humanReviewBundleMetadata
        ?.humanReviewBaselineRenderConfigurationSha256,
    )
    || !validSha256(
      humanReviewBundleMetadata
        ?.humanReviewBaselineRenderReceiptDigest,
    )
    || !validSha256(
      humanReviewBundleMetadata
        ?.humanReviewBaselineRenderTrustStoreDigest,
    )
    || !Array.isArray(
      humanReviewBundleMetadata?.humanReviewAssignmentIds,
    )
    || humanReviewBundleMetadata?.humanReviewAssignmentIds.length
      !== humanReviewBundleMetadata?.humanReviewCount
    || new Set(
      humanReviewBundleMetadata?.humanReviewAssignmentIds,
    ).size !== humanReviewBundleMetadata?.humanReviewCount
    || !Array.isArray(
      humanReviewBundleMetadata?.humanReviewSessionNonces,
    )
    || humanReviewBundleMetadata?.humanReviewSessionNonces.length
      !== humanReviewBundleMetadata?.humanReviewCount
    || new Set(
      humanReviewBundleMetadata?.humanReviewSessionNonces,
    ).size !== humanReviewBundleMetadata?.humanReviewCount
    || !Array.isArray(
      humanReviewBundleMetadata?.humanReviewAssignmentDigests,
    )
    || humanReviewBundleMetadata?.humanReviewAssignmentDigests.length
      !== humanReviewBundleMetadata?.humanReviewCount
    || humanReviewBundleMetadata?.humanReviewAssignmentDigests.some(
      (digest) => !validSha256(digest),
    )
    || new Set(
      humanReviewBundleMetadata?.humanReviewAssignmentDigests,
    ).size !== humanReviewBundleMetadata?.humanReviewCount
    || !Array.isArray(
      humanReviewBundleMetadata?.humanReviewResponseDigests,
    )
    || humanReviewBundleMetadata?.humanReviewResponseDigests.length
      !== humanReviewBundleMetadata?.humanReviewCount
    || humanReviewBundleMetadata?.humanReviewResponseDigests.some(
      (digest) => !validSha256(digest),
    )
    || new Set(
      humanReviewBundleMetadata?.humanReviewResponseDigests,
    ).size !== humanReviewBundleMetadata?.humanReviewCount
    ) {
      errors.push(
        `checkpoint ${run.runId} 的签名人工评测未绑定当前 candidate、冻结 baseline 或信任库。`,
      );
    }
    const campaignCellCounts =
      humanReviewCampaignMetadata?.humanReviewCampaignCellCounts;
    const campaignCellValues = isRecord(campaignCellCounts)
      ? Object.values(campaignCellCounts)
      : [];
    if (
      humanReviewCampaignMetadata?.runId !== run.runId
    || humanReviewCampaignMetadata?.caseId !== run.caseId
    || humanReviewCampaignMetadata?.planId !== boundPlanId
    || !validSha256(
      humanReviewCampaignMetadata?.humanReviewCampaignEvidenceDigest,
    )
    || !String(
      humanReviewCampaignMetadata?.humanReviewCampaignId || "",
    ).trim()
    || !String(
      humanReviewCampaignMetadata?.humanReviewCampaignBatchId || "",
    ).trim()
    || !validSha256(
      humanReviewCampaignMetadata
        ?.humanReviewCampaignTrustStoreDigest,
    )
    || humanReviewCampaignMetadata
      ?.humanReviewCampaignTrustStoreDigest
      !== humanReviewBundleMetadata?.humanReviewTrustStoreDigest
    || humanReviewCampaignMetadata
      ?.humanReviewCampaignTrustStoreDigest
      !== (
        run.humanReviewTrustStoreDigest.status === "available"
          ? run.humanReviewTrustStoreDigest.value
          : ""
      )
    || !validSha256(
      humanReviewCampaignMetadata
        ?.humanReviewCampaignReviewBundleDigest,
    )
    || humanReviewCampaignMetadata
      ?.humanReviewCampaignReviewBundleDigest
      !== humanReviewBundleMetadata?.humanReviewBundleDigest
    || !validSha256(
      humanReviewCampaignMetadata
        ?.humanReviewCampaignFinalLogHeadDigest,
    )
    || !Number.isSafeInteger(
      humanReviewCampaignMetadata?.humanReviewCampaignReviewCount,
    )
    || Number(
      humanReviewCampaignMetadata?.humanReviewCampaignReviewCount,
    ) < 1
    || humanReviewCampaignMetadata?.humanReviewCampaignReviewCount
      !== humanReviewBundleMetadata?.humanReviewCount
    || !sameUniqueStringSet(
      humanReviewCampaignMetadata
        ?.humanReviewCampaignAssignmentIds,
      humanReviewBundleMetadata?.humanReviewAssignmentIds,
    )
    || !sameUniqueStringSet(
      humanReviewCampaignMetadata
        ?.humanReviewCampaignSessionNonces,
      humanReviewBundleMetadata?.humanReviewSessionNonces,
    )
    || !sameUniqueStringSet(
      humanReviewCampaignMetadata
        ?.humanReviewCampaignAssignmentDigests,
      humanReviewBundleMetadata?.humanReviewAssignmentDigests,
    )
    || !sameUniqueStringSet(
      humanReviewCampaignMetadata
        ?.humanReviewCampaignResponseDigests,
      humanReviewBundleMetadata?.humanReviewResponseDigests,
    )
    || !isRecord(campaignCellCounts)
    || JSON.stringify(Object.keys(campaignCellCounts).sort())
      !== JSON.stringify([...HUMAN_REVIEW_CAMPAIGN_CELL_IDS].sort())
    || campaignCellValues.some(
      (count) => !Number.isSafeInteger(count) || Number(count) < 0,
    )
    || campaignCellValues.reduce(
      (sum, count) => sum + Number(count),
      0,
    ) !== humanReviewCampaignMetadata?.humanReviewCampaignReviewCount
    || (
      campaignCellValues.length > 0
      && Math.max(...campaignCellValues.map(Number))
        - Math.min(...campaignCellValues.map(Number)) > 1
    )
    ) {
      errors.push(
        `checkpoint ${run.runId} human review campaign is not bound to the exact trusted bundle and completed run.`,
      );
    }
    if (
      finalChoiceMetadata?.runId !== run.runId
    || finalChoiceMetadata?.caseId !== run.caseId
    || finalChoiceMetadata?.planId !== boundPlanId
    || finalChoiceMetadata?.finalChoiceCandidateProxySha256
      !== proxyArtifact?.sha256
    || finalChoiceMetadata?.finalChoiceCandidateProxySha256
      !== humanReviewBundleMetadata?.humanReviewCandidateProxySha256
    || !validSha256(finalChoiceMetadata?.finalChoiceDigest)
    || !validSha256(
      finalChoiceMetadata?.finalChoiceBaselineProxySha256,
    )
    || finalChoiceMetadata?.finalChoiceBaselineProxySha256
      !== humanReviewBundleMetadata?.humanReviewBaselineProxySha256
    || finalChoiceMetadata?.finalChoiceReviewBundleDigest
      !== humanReviewBundleMetadata?.humanReviewBundleDigest
    || finalChoiceMetadata?.finalChoiceReviewBundleDigest
      !== humanReviewCampaignMetadata
        ?.humanReviewCampaignReviewBundleDigest
    || finalChoiceMetadata?.finalChoiceReviewTrustStoreDigest
      !== humanReviewBundleMetadata?.humanReviewTrustStoreDigest
    || finalChoiceMetadata?.finalChoiceNormalizedDecisionsDigest
      !== humanReviewBundleMetadata
        ?.humanReviewNormalizedDecisionsDigest
    || !Number.isSafeInteger(
      finalChoiceMetadata?.finalChoiceReviewCount,
    )
    || Number(finalChoiceMetadata?.finalChoiceReviewCount) < 1
    || finalChoiceMetadata?.finalChoiceReviewCount
      !== humanReviewBundleMetadata?.humanReviewCount
    || !Number.isSafeInteger(
      finalChoiceMetadata?.finalChoiceDecisiveReviewCount,
    )
    || Number(finalChoiceMetadata?.finalChoiceDecisiveReviewCount) < 0
    || Number(finalChoiceMetadata?.finalChoiceDecisiveReviewCount)
      > Number(finalChoiceMetadata?.finalChoiceReviewCount)
    || !Number.isFinite(
      finalChoiceMetadata?.finalChoiceVoteAgreementRate,
    )
    || Number(finalChoiceMetadata?.finalChoiceVoteAgreementRate) < 0
    || Number(finalChoiceMetadata?.finalChoiceVoteAgreementRate) > 1
    || finalChoiceMetadata?.finalChoiceBlind !== true
    || !["baseline", "candidate", "inconclusive"].includes(
      String(finalChoiceMetadata?.finalChoiceWinner),
    )
    || (
      run.split === "holdout"
      && (
        finalChoiceMetadata?.finalChoiceBlind !== true
        || Number(finalChoiceMetadata?.finalChoiceReviewCount) < 3
      )
    )
    ) {
      errors.push(
        `checkpoint ${run.runId} 的最终选择未绑定当前代理，或不满足 Holdout 盲评要求。`,
      );
    }
  }
  const durationValues = [
    editPlanMetadata?.actualDurationSec,
    editScriptMetadata?.actualDurationSec,
    proxyManifestMetadata?.durationSec,
    proxyMetadata?.durationSec,
    ffprobeMetadata?.durationSec,
  ];
  if (
    durationValues.some((value) =>
      !Number.isFinite(value) || Number(value) <= 0)
    || Math.max(...durationValues.map(Number))
      - Math.min(...durationValues.map(Number)) > 0.05
    || !Number.isSafeInteger(proxyMetadata?.sizeBytes)
    || proxyMetadata?.sizeBytes !== ffprobeMetadata?.sizeBytes
    || proxyMetadata?.width !== proxyManifestMetadata?.width
    || proxyMetadata?.height !== proxyManifestMetadata?.height
    || ffprobeMetadata?.width !== proxyManifestMetadata?.width
    || ffprobeMetadata?.height !== proxyManifestMetadata?.height
    || !Number.isFinite(proxyMetadata?.fps)
    || !Number.isFinite(ffprobeMetadata?.fps)
    || !Number.isFinite(proxyManifestMetadata?.fps)
    || Math.abs(
      Number(proxyMetadata?.fps) - Number(proxyManifestMetadata?.fps),
    ) > 0.01
    || Math.abs(
      Number(ffprobeMetadata?.fps) - Number(proxyManifestMetadata?.fps),
    ) > 0.01
    || proxyMetadata?.videoCodec !== "h264"
    || ffprobeMetadata?.videoCodec !== "h264"
    || proxyMetadata?.hasAudio !== true
    || ffprobeMetadata?.hasAudio !== true
  ) {
    errors.push(
      `checkpoint ${run.runId} 的 proxy 与 ffprobe artifact 不对应。`,
    );
  }
  const read = observedStages.get("read");
  const decode = observedStages.get("decode");
  const frameExtract = observedStages.get("frame_extract");
  const compile = observedStages.get("compile");
  const render = observedStages.get("render");
  const exportStage = observedStages.get("export");
  const workload = run.mediaWorkload.status === "available"
    ? run.mediaWorkload.value
    : undefined;
  const proxyBytes = Number(artifactsByKind.get("proxy")?.bytes);
  const editPlanBytes = Number(artifactsByKind.get("edit_plan")?.bytes);
  const proxyDurationSec = Number(proxyMetadata?.durationSec);
  const outputFps = Number(proxyManifestMetadata?.fps);
  const renderedFrames = Math.round(proxyDurationSec * outputFps);
  const sourceFrameTolerance = workload
    ? Math.max(2, Math.ceil(workload.estimatedSourceFrames * 0.01))
    : 0;
  const renderedFrameTolerance = Number.isFinite(renderedFrames)
    ? Math.max(2, Math.ceil(renderedFrames * 0.01))
    : 0;
  if (
    scope === "completed"
    && (
      !workload
    || read?.inputBytes !== workload.totalBytes
    || decode?.inputBytes !== workload.totalBytes
    || Math.abs(
      Number(decode?.mediaDurationSec)
      - workload.totalDurationSec,
    ) > 0.01
    || Math.abs(
      Number(decode?.processedFrames)
      - workload.estimatedSourceFrames,
    ) > sourceFrameTolerance
      || Number(frameExtract?.processedFrames)
        > Number(decode?.processedFrames)
    )
  ) {
    errors.push(
      `checkpoint ${run.runId} 的读取/解码指标与实测 Media Workload 不一致。`,
    );
  }
  if (
    scope === "completed"
    && (
      !Number.isSafeInteger(editPlanBytes)
    || compile?.outputBytes !== editPlanBytes
    || !Number.isSafeInteger(proxyBytes)
    || render?.outputBytes !== proxyBytes
    || exportStage?.inputBytes !== proxyBytes
    || exportStage?.outputBytes !== proxyBytes
    || Math.abs(
      Number(render?.mediaDurationSec) - proxyDurationSec,
    ) > 0.05
    || Math.abs(
      Number(exportStage?.mediaDurationSec) - proxyDurationSec,
    ) > 0.05
    || !Number.isFinite(outputFps)
    || outputFps <= 0
      || Math.abs(
        Number(render?.processedFrames) - renderedFrames,
      ) > renderedFrameTolerance
    )
  ) {
    errors.push(
      `checkpoint ${run.runId} 的编译/渲染/导出指标与实物 artifact 不一致。`,
    );
  }
}

export function inspectEditorialEvaluationCheckpoint(
  plan: EditorialEvaluationRunPlan,
  value: unknown,
  options: InspectEditorialEvaluationCheckpointOptions = {},
): EditorialEvaluationResumeInspection {
  const planInspection = inspectEditorialEvaluationRunPlan(plan);
  if (!planInspection.valid) {
    return {
      compatible: false,
      errors: planInspection.errors,
      completedRunIds: [],
      pendingRunIds: [],
    };
  }
  const errors: string[] = [];
  const expectedRuns = new Map(plan.runs.map((run) => [run.runId, run]));
  const expectedRunIds = new Set(expectedRuns.keys());
  const completedRunIds: string[] = [];
  const observedRunIds = new Set<string>();
  const observedArtifactPaths = new Set<string>();
  const observedRenderRequestIds = new Set<string>();
  const observedRenderRequestDigests = new Set<string>();
  const observedBaselineIdentityDigestByCaseId = new Map<string, string>();
  let latestRunTimestamp = Number.NEGATIVE_INFINITY;

  if (!isRecord(value)) {
    return {
      compatible: false,
      errors: ["checkpoint 必须是 JSON 对象。"],
      completedRunIds: [],
      pendingRunIds: [...expectedRunIds],
    };
  }
  validateKnownKeys(
    value,
    ["version", "planDigest", "updatedAt", "runs"],
    "checkpoint",
    errors,
  );
  if (value.version !== EDITORIAL_EVALUATION_CHECKPOINT_VERSION) {
    errors.push(
      `checkpoint.version 必须为 ${EDITORIAL_EVALUATION_CHECKPOINT_VERSION}。`,
    );
  }
  if (value.planDigest !== plan.planDigest) {
    errors.push("checkpoint planDigest 与当前运行计划不一致。");
  }
  const checkpointUpdatedAt = timestampMillis(value.updatedAt);
  if (checkpointUpdatedAt === undefined) {
    errors.push("checkpoint.updatedAt 必须是有效时间戳。");
  }
  if (!Array.isArray(value.runs)) {
    errors.push("checkpoint.runs 必须是数组。");
  } else {
    value.runs.forEach((item, index) => {
      if (!isRecord(item)) {
        errors.push(`checkpoint.runs[${index}] 必须是对象。`);
        return;
      }
      validateKnownKeys(
        item,
        [
          "runId",
          "status",
          "attempt",
          "startedAt",
          "finishedAt",
          "stageMeasurements",
          "artifacts",
          "failure",
        ],
        `checkpoint.runs[${index}]`,
        errors,
      );
      const runId = typeof item.runId === "string" ? item.runId : "";
      if (!runId || !expectedRunIds.has(runId)) {
        errors.push(`checkpoint.runs[${index}] 包含未知 runId。`);
        return;
      }
      if (observedRunIds.has(runId)) {
        errors.push(`checkpoint runId 重复：${runId}。`);
        return;
      }
      observedRunIds.add(runId);
      const runErrorCountBefore = errors.length;
      const observedStages = new Map<
        EditorialEvaluationStage,
        Record<string, unknown>
      >();
      const artifactKinds = new Set<EditorialEvaluationArtifactKind>();
      const artifactsByKind = new Map<
        EditorialEvaluationArtifactKind,
        Record<string, unknown>
      >();
      const status = String(item.status || "");
      const validStatus = [
        "planned",
        "running",
        "awaiting_human_review",
        "completed",
        "failed",
        "cancelled",
      ].includes(status);
      if (!validStatus) {
        errors.push(`checkpoint ${runId} 的 status 无效。`);
      }
      if (
        status === "completed"
        && plan.completionEligibility.status !== "available"
      ) {
        errors.push(
          `checkpoint ${runId} 不能标记完成：${plan.completionEligibility.reason}`,
        );
      }
      if (
        ["awaiting_human_review", "completed"].includes(status)
        && expectedRuns.get(runId)?.curatorIdentityDigest?.status !== "available"
      ) {
        errors.push(
          `checkpoint ${runId} 的正式状态缺少可用 curatorIdentityDigest。`,
        );
      }
      if (!Number.isSafeInteger(item.attempt) || Number(item.attempt) < 0) {
        errors.push(`checkpoint ${runId} 的 attempt 无效。`);
      }
      const startedAt = timestampMillis(item.startedAt);
      const finishedAt = timestampMillis(item.finishedAt);
      if (status === "planned") {
        if (item.startedAt !== undefined || item.finishedAt !== undefined) {
          errors.push(`checkpoint ${runId} 尚未运行却包含开始或结束时间。`);
        }
        if (item.attempt !== 0) {
          errors.push(`checkpoint ${runId} planned 状态的 attempt 必须为 0。`);
        }
      } else if (validStatus && startedAt === undefined) {
        errors.push(`checkpoint ${runId} 缺少有效 startedAt。`);
      } else if (
        validStatus
        && status !== "planned"
        && (
          !Number.isSafeInteger(item.attempt)
          || Number(item.attempt) < 1
        )
      ) {
        errors.push(`checkpoint ${runId} 已运行但 attempt 小于 1。`);
      }
      if (
        ["completed", "failed", "cancelled"].includes(status)
        && finishedAt === undefined
      ) {
        errors.push(`checkpoint ${runId} 缺少有效 finishedAt。`);
      }
      if (
        startedAt !== undefined
        && finishedAt !== undefined
        && finishedAt < startedAt
      ) {
        errors.push(`checkpoint ${runId} 的 finishedAt 早于 startedAt。`);
      }
      if (status === "running" && item.finishedAt !== undefined) {
        errors.push(`checkpoint ${runId} 仍在运行却包含 finishedAt。`);
      }
      if (
        status === "awaiting_human_review"
        && item.finishedAt !== undefined
      ) {
        errors.push(
          `checkpoint ${runId} 等待人工评测时不能包含 finishedAt。`,
        );
      }
      if (startedAt !== undefined) {
        latestRunTimestamp = Math.max(latestRunTimestamp, startedAt);
      }
      if (finishedAt !== undefined) {
        latestRunTimestamp = Math.max(latestRunTimestamp, finishedAt);
      }
      if (item.failure !== undefined) {
        if (
          !isRecord(item.failure)
          || !String(item.failure.code || "").trim()
          || !String(item.failure.message || "").trim()
        ) {
          errors.push(`checkpoint ${runId} 的 failure 无效。`);
        } else {
          validateKnownKeys(
            item.failure,
            ["code", "message"],
            `checkpoint ${runId} failure`,
            errors,
          );
        }
        if (status === "completed") {
          errors.push(`checkpoint ${runId} 完成态不能包含 failure。`);
        }
        if (!["failed", "cancelled"].includes(status)) {
          errors.push(
            `checkpoint ${runId} 仅 failed/cancelled 状态可包含 failure。`,
          );
        }
      } else if (["failed", "cancelled"].includes(status)) {
        errors.push(`checkpoint ${runId} ${status} 状态缺少 failure。`);
      }
      if (!Array.isArray(item.stageMeasurements)) {
        errors.push(`checkpoint ${runId} 缺少 stageMeasurements 数组。`);
      } else {
        item.stageMeasurements.forEach((measurement, stageIndex) => {
          if (!isRecord(measurement)) {
            errors.push(
              `checkpoint ${runId} stageMeasurements[${stageIndex}] 必须是对象。`,
            );
            return;
          }
          validateKnownKeys(
            measurement,
            [
              "stage",
              "status",
              "elapsedMs",
              "inputBytes",
              "outputBytes",
              "mediaDurationSec",
              "processedFrames",
              "inputTokens",
              "outputTokens",
              "process",
              "resources",
              "cache",
              "error",
            ],
            `checkpoint ${runId} stageMeasurements[${stageIndex}]`,
            errors,
          );
          const stage = String(measurement.stage || "");
          if (
            !EDITORIAL_EVALUATION_STAGES.includes(
              stage as EditorialEvaluationStage,
            )
          ) {
            errors.push(`checkpoint ${runId} 包含未知阶段 ${stage || "(空)"}。`);
          } else if (observedStages.has(stage as EditorialEvaluationStage)) {
            errors.push(`checkpoint ${runId} 阶段 ${stage} 重复。`);
          } else {
            observedStages.set(
              stage as EditorialEvaluationStage,
              measurement,
            );
          }
          if (
            !["completed", "failed", "cancelled", "unavailable"]
              .includes(String(measurement.status))
          ) {
            errors.push(`checkpoint ${runId} 阶段 ${stage} status 无效。`);
          }
          if (
            ["running", "awaiting_human_review"].includes(status)
            && measurement.status !== "completed"
          ) {
            errors.push(
              `checkpoint ${runId} 进行中状态只能包含已完成阶段。`,
            );
          }
          if (
            measurement.elapsedMs !== undefined
            && (!Number.isFinite(measurement.elapsedMs)
              || Number(measurement.elapsedMs) < 0)
          ) {
            errors.push(`checkpoint ${runId} 阶段 ${stage} elapsedMs 无效。`);
          }
          if (
            measurement.status === "completed"
            && (
              !Number.isFinite(measurement.elapsedMs)
              || Number(measurement.elapsedMs) <= 0
            )
          ) {
            errors.push(
              `checkpoint ${runId} 阶段 ${stage} 完成但缺少正数 elapsedMs。`,
            );
          }
          for (const field of [
            "inputBytes",
            "outputBytes",
            "processedFrames",
            "inputTokens",
            "outputTokens",
          ]) {
            const metric = measurement[field];
            if (
              metric !== undefined
              && (!Number.isSafeInteger(metric) || Number(metric) < 0)
            ) {
              errors.push(
                `checkpoint ${runId} 阶段 ${stage} ${field} 无效。`,
              );
            }
          }
          if (
            measurement.mediaDurationSec !== undefined
            && (
              !Number.isFinite(measurement.mediaDurationSec)
              || Number(measurement.mediaDurationSec) < 0
            )
          ) {
            errors.push(
              `checkpoint ${runId} 阶段 ${stage} mediaDurationSec 无效。`,
            );
          }
          if (measurement.resources !== undefined) {
            if (!isRecord(measurement.resources)) {
              errors.push(`checkpoint ${runId} 阶段 ${stage} resources 无效。`);
            } else {
              validateKnownKeys(
                measurement.resources,
                ["peakRssBytes", "peakVramBytes", "peakTemporaryBytes"],
                `checkpoint ${runId} 阶段 ${stage} resources`,
                errors,
              );
              for (const field of [
                "peakRssBytes",
                "peakVramBytes",
                "peakTemporaryBytes",
              ]) {
                const metric = measurement.resources[field];
                if (
                  metric !== undefined
                  && (!Number.isSafeInteger(metric) || Number(metric) < 0)
                ) {
                  errors.push(
                    `checkpoint ${runId} 阶段 ${stage} resources.${field} 无效。`,
                  );
                }
              }
            }
          }
          if (measurement.process !== undefined) {
            if (!isRecord(measurement.process)) {
              errors.push(`checkpoint ${runId} 阶段 ${stage} process 无效。`);
            } else {
              validateKnownKeys(
                measurement.process,
                ["exitCode", "signal", "peakCpuPercent"],
                `checkpoint ${runId} 阶段 ${stage} process`,
                errors,
              );
              if (
                measurement.process.exitCode !== undefined
                && !Number.isSafeInteger(measurement.process.exitCode)
              ) {
                errors.push(
                  `checkpoint ${runId} 阶段 ${stage} process.exitCode 无效。`,
                );
              }
              if (
                measurement.process.peakCpuPercent !== undefined
                && (
                  !Number.isFinite(measurement.process.peakCpuPercent)
                  || Number(measurement.process.peakCpuPercent) < 0
                )
              ) {
                errors.push(
                  `checkpoint ${runId} 阶段 ${stage} process.peakCpuPercent 无效。`,
                );
              }
              if (
                measurement.status === "completed"
                && (
                  (
                    measurement.process.exitCode !== undefined
                    && measurement.process.exitCode !== 0
                  )
                  || Boolean(String(measurement.process.signal || "").trim())
                )
              ) {
                errors.push(
                  `checkpoint ${runId} 阶段 ${stage} 完成态包含失败进程结果。`,
                );
              }
            }
          }
          if (measurement.error !== undefined) {
            if (
              !isRecord(measurement.error)
              || !String(measurement.error.code || "").trim()
              || !String(measurement.error.message || "").trim()
            ) {
              errors.push(`checkpoint ${runId} 阶段 ${stage} error 无效。`);
            } else {
              validateKnownKeys(
                measurement.error,
                ["code", "message"],
                `checkpoint ${runId} 阶段 ${stage} error`,
                errors,
              );
            }
            if (measurement.status === "completed") {
              errors.push(
                `checkpoint ${runId} 阶段 ${stage} 完成态不能包含 error。`,
              );
            }
          } else if (
            ["failed", "cancelled"].includes(String(measurement.status))
          ) {
            errors.push(
              `checkpoint ${runId} 阶段 ${stage} ${String(
                measurement.status,
              )} 但缺少 error。`,
            );
          }
          if (measurement.cache !== undefined) {
            if (!isRecord(measurement.cache)) {
              errors.push(`checkpoint ${runId} 阶段 ${stage} cache 无效。`);
            } else {
              validateKnownKeys(
                measurement.cache,
                ["state", "hitCount", "missCount"],
                `checkpoint ${runId} 阶段 ${stage} cache`,
                errors,
              );
              if (
                !["cold", "hot", "mixed", "unknown"]
                  .includes(String(measurement.cache.state))
              ) {
                errors.push(
                  `checkpoint ${runId} 阶段 ${stage} cache.state 无效。`,
                );
              }
              for (const field of ["hitCount", "missCount"]) {
                const metric = measurement.cache[field];
                if (
                  metric !== undefined
                  && (!Number.isSafeInteger(metric) || Number(metric) < 0)
                ) {
                  errors.push(
                    `checkpoint ${runId} 阶段 ${stage} cache.${field} 无效。`,
                  );
                }
              }
            }
          }
        });
      }
      if (!Array.isArray(item.artifacts)) {
        errors.push(`checkpoint ${runId} 缺少 artifacts 数组。`);
      } else {
        item.artifacts.forEach((artifact, artifactIndex) => {
          if (!isRecord(artifact) || !validSha256(artifact.sha256)) {
            errors.push(
              `checkpoint ${runId} artifacts[${artifactIndex}] 缺少有效 SHA-256。`,
            );
            return;
          }
          validateKnownKeys(
            artifact,
            ["kind", "sha256", "bytes", "relativePath"],
            `checkpoint ${runId} artifacts[${artifactIndex}]`,
            errors,
          );
          const kind = String(artifact.kind || "");
          if (
            !EDITORIAL_EVALUATION_ARTIFACT_KINDS.includes(
              kind as EditorialEvaluationArtifactKind,
            )
          ) {
            errors.push(
              `checkpoint ${runId} artifacts[${artifactIndex}] kind 无效。`,
            );
          } else if (artifactKinds.has(
            kind as EditorialEvaluationArtifactKind,
          )) {
            errors.push(
              `checkpoint ${runId} artifact kind ${kind} 重复。`,
            );
          } else {
            artifactKinds.add(kind as EditorialEvaluationArtifactKind);
            artifactsByKind.set(
              kind as EditorialEvaluationArtifactKind,
              artifact,
            );
          }
          if (
            artifact.bytes !== undefined
            && (!Number.isSafeInteger(artifact.bytes)
              || Number(artifact.bytes) < 0)
          ) {
            errors.push(
              `checkpoint ${runId} artifacts[${artifactIndex}] bytes 无效。`,
            );
          }
          if (
            artifact.relativePath !== undefined
            && !validRelativeArtifactPath(artifact.relativePath)
          ) {
            errors.push(
              `checkpoint ${runId} artifacts[${artifactIndex}] relativePath 无效。`,
            );
          }
          if (typeof artifact.relativePath === "string") {
            if (observedArtifactPaths.has(artifact.relativePath)) {
              errors.push(
                `checkpoint artifact relativePath 重复：${artifact.relativePath}。`,
              );
            } else {
              observedArtifactPaths.add(artifact.relativePath);
            }
          }
          if (
            status === "completed"
            || status === "awaiting_human_review"
          ) {
            if (!validRelativeArtifactPath(artifact.relativePath)) {
              errors.push(
                `checkpoint ${runId} 的已验证 artifact 必须有安全相对路径。`,
              );
              return;
            }
            if (!Number.isSafeInteger(artifact.bytes) || Number(artifact.bytes) <= 0) {
              errors.push(
                `checkpoint ${runId} 的已验证 artifact 必须声明正数 bytes。`,
              );
              return;
            }
            const verified = options.verifiedArtifacts?.[
              artifact.relativePath as string
            ];
            if (!verified) {
              errors.push(
                `checkpoint ${runId} artifact ${artifact.relativePath} 未经实物校验。`,
              );
              return;
            }
            if (
              !validSha256(verified.sha256)
              || verified.sha256 !== artifact.sha256
              || !Number.isSafeInteger(verified.bytes)
              || verified.bytes !== artifact.bytes
              || verified.semanticValidation?.valid !== true
              || !String(
                verified.semanticValidation?.validator || "",
              ).trim()
            ) {
              errors.push(
                `checkpoint ${runId} artifact ${artifact.relativePath} 的实测 bytes/SHA-256/语义校验不匹配。`,
              );
            }
          }
        });
      }
      if (status === "planned") {
        if (observedStages.size > 0) {
          errors.push(`checkpoint ${runId} planned 状态不能包含阶段记录。`);
        }
        if (artifactKinds.size > 0) {
          errors.push(`checkpoint ${runId} planned 状态不能包含 artifacts。`);
        }
      }
      if (
        status === "failed"
        && ![...observedStages.values()].some(
          (measurement) => measurement.status === "failed",
        )
      ) {
        errors.push(`checkpoint ${runId} failed 状态缺少 failed 阶段。`);
      }
      if (
        status === "cancelled"
        && ![...observedStages.values()].some(
          (measurement) => measurement.status === "cancelled",
        )
      ) {
        errors.push(`checkpoint ${runId} cancelled 状态缺少 cancelled 阶段。`);
      }
      if (status === "awaiting_human_review") {
        for (const [stage, measurement] of observedStages) {
          if (measurement.status !== "completed") {
            errors.push(
              `checkpoint ${runId} 等待人工评测但阶段 ${stage} 为 ${String(
                measurement.status,
              )}。`,
            );
            continue;
          }
          validateCompletedStageMetrics(
            runId,
            stage,
            measurement,
            errors,
          );
          const expectedCacheState = expectedRuns.get(runId)?.cacheState;
          if (
            expectedCacheState?.status !== "available"
            || !isRecord(measurement.cache)
            || measurement.cache.state !== expectedCacheState.value
          ) {
            errors.push(
              `checkpoint ${runId} 阶段 ${stage} 的 cache.state 与计划不一致。`,
            );
          }
        }
        for (
          const kind of REQUIRED_AWAITING_HUMAN_REVIEW_ARTIFACT_KINDS
        ) {
          if (!artifactKinds.has(kind)) {
            errors.push(
              `checkpoint ${runId} 等待人工评测但缺少 ${kind} artifact。`,
            );
          }
        }
        for (const kind of artifactKinds) {
          if (
            !REQUIRED_AWAITING_HUMAN_REVIEW_ARTIFACT_KINDS.includes(
              kind as
                typeof REQUIRED_AWAITING_HUMAN_REVIEW_ARTIFACT_KINDS[number],
            )
          ) {
            errors.push(
              `checkpoint ${runId} 等待人工评测时不能包含 ${kind} artifact。`,
            );
          }
        }
        const renderRequestPath = artifactsByKind
          .get("render_attestation_request")?.relativePath;
        const renderRequestMetadata =
          typeof renderRequestPath === "string"
            ? options.verifiedArtifacts?.[renderRequestPath]
              ?.semanticValidation.metadata
            : undefined;
        const renderRequestId = String(
          renderRequestMetadata?.renderRequestId || "",
        );
        const renderRequestDigest = String(
          renderRequestMetadata?.renderRequestDigest || "",
        );
        if (
          !renderRequestId
          || !validSha256(renderRequestDigest)
          || observedRenderRequestIds.has(renderRequestId)
          || observedRenderRequestDigests.has(renderRequestDigest)
        ) {
          errors.push(
            `checkpoint ${runId} 的 render attestation request 缺失或被跨 run 重放。`,
          );
        } else {
          observedRenderRequestIds.add(renderRequestId);
          observedRenderRequestDigests.add(renderRequestDigest);
        }
        const expectedRun = expectedRuns.get(runId);
        if (expectedRun) {
          validateArtifactBindings(
            expectedRun,
            artifactsByKind,
            observedStages,
            options.verifiedArtifacts,
            "awaiting_human_review",
            errors,
          );
        }
      }
      if (status === "completed") {
        if (Number(item.attempt) < 1) {
          errors.push(`checkpoint ${runId} 完成但 attempt 小于 1。`);
        }
        for (const stage of EDITORIAL_EVALUATION_STAGES) {
          if (!observedStages.has(stage)) {
            errors.push(`checkpoint ${runId} 完成但缺少阶段 ${stage}。`);
          }
        }
        for (const [stage, measurement] of observedStages) {
          if (measurement.status !== "completed") {
            errors.push(
              `checkpoint ${runId} 完成但阶段 ${stage} 为 ${String(measurement.status)}。`,
            );
          } else {
            validateCompletedStageMetrics(
              runId,
              stage,
              measurement,
              errors,
            );
          }
          const expectedCacheState = expectedRuns.get(runId)?.cacheState;
          if (
            expectedCacheState?.status !== "available"
            || !isRecord(measurement.cache)
            || measurement.cache.state !== expectedCacheState.value
          ) {
            errors.push(
              `checkpoint ${runId} 阶段 ${stage} 的 cache.state 与计划不一致。`,
            );
          }
        }
        validateCompletedRunTiming(
          runId,
          startedAt,
          finishedAt,
          observedStages,
          errors,
        );
        for (const kind of REQUIRED_COMPLETED_RUN_ARTIFACT_KINDS) {
          if (!artifactKinds.has(kind)) {
            errors.push(`checkpoint ${runId} 完成但缺少 ${kind} artifact。`);
          }
        }
        const renderRequestPath = artifactsByKind
          .get("render_attestation_request")?.relativePath;
        const renderRequestMetadata =
          typeof renderRequestPath === "string"
            ? options.verifiedArtifacts?.[renderRequestPath]
              ?.semanticValidation.metadata
            : undefined;
        const renderRequestId = String(
          renderRequestMetadata?.renderRequestId || "",
        );
        const renderRequestDigest = String(
          renderRequestMetadata?.renderRequestDigest || "",
        );
        if (
          !renderRequestId
          || !validSha256(renderRequestDigest)
          || observedRenderRequestIds.has(renderRequestId)
          || observedRenderRequestDigests.has(renderRequestDigest)
        ) {
          errors.push(
            `checkpoint ${runId} 的 render attestation request 缺失或被跨 run 重放。`,
          );
        } else {
          observedRenderRequestIds.add(renderRequestId);
          observedRenderRequestDigests.add(renderRequestDigest);
        }
        const expectedRun = expectedRuns.get(runId);
        if (expectedRun) {
          validateArtifactBindings(
            expectedRun,
            artifactsByKind,
            observedStages,
            options.verifiedArtifacts,
            "completed",
            errors,
          );
          const humanReviewBundlePath = artifactsByKind
            .get("human_review_bundle")?.relativePath;
          const humanReviewMetadata =
            typeof humanReviewBundlePath === "string"
              ? options.verifiedArtifacts?.[humanReviewBundlePath]
              ?.semanticValidation.metadata
              : undefined;
          const baselineIdentity = {
            sourceRunId:
              humanReviewMetadata?.humanReviewBaselineSourceRunId,
            sourcePlanId:
              humanReviewMetadata?.humanReviewBaselineSourcePlanId,
            sha256:
              humanReviewMetadata?.humanReviewBaselineProxySha256,
            bytes:
              humanReviewMetadata?.humanReviewBaselineProxyBytes,
            ffprobeDocumentDigest:
              humanReviewMetadata?.humanReviewBaselineFfprobeDigest,
            renderConfigurationSha256:
              humanReviewMetadata
                ?.humanReviewBaselineRenderConfigurationSha256,
            renderReceiptDigest:
              humanReviewMetadata
                ?.humanReviewBaselineRenderReceiptDigest,
            renderTrustStoreDigest:
              humanReviewMetadata
                ?.humanReviewBaselineRenderTrustStoreDigest,
          };
          const baselineIdentityValid =
            Boolean(String(baselineIdentity.sourceRunId || "").trim())
            && Boolean(String(baselineIdentity.sourcePlanId || "").trim())
            && validSha256(baselineIdentity.sha256)
            && Number.isSafeInteger(baselineIdentity.bytes)
            && Number(baselineIdentity.bytes) > 0
            && validSha256(baselineIdentity.ffprobeDocumentDigest)
            && validSha256(
              baselineIdentity.renderConfigurationSha256,
            )
            && validSha256(baselineIdentity.renderReceiptDigest)
            && validSha256(baselineIdentity.renderTrustStoreDigest);
          const baselineIdentityDigest = baselineIdentityValid
            ? digestJson(baselineIdentity)
            : "";
          const priorBaselineIdentityDigest =
            observedBaselineIdentityDigestByCaseId.get(
              expectedRun.caseId,
            );
          if (
            !baselineIdentityValid
            || (
              priorBaselineIdentityDigest !== undefined
              && priorBaselineIdentityDigest !== baselineIdentityDigest
            )
          ) {
            errors.push(
              `checkpoint ${runId} 的 baseline 不是该 case 跨 seed 冻结的同一实物。`,
            );
          } else {
            observedBaselineIdentityDigestByCaseId.set(
              expectedRun.caseId,
              baselineIdentityDigest,
            );
          }
        }
        if (errors.length === runErrorCountBefore) {
          completedRunIds.push(runId);
        }
      }
    });
  }
  for (const runId of expectedRunIds) {
    if (!observedRunIds.has(runId)) {
      errors.push(`checkpoint 缺少 runId：${runId}。`);
    }
  }
  if (
    checkpointUpdatedAt !== undefined
    && Number.isFinite(latestRunTimestamp)
    && checkpointUpdatedAt < latestRunTimestamp
  ) {
    errors.push("checkpoint.updatedAt 早于 run 的最新时间。");
  }
  if (errors.length > 0) {
    return {
      compatible: false,
      errors,
      completedRunIds: [],
      pendingRunIds: [...expectedRunIds].sort(),
    };
  }
  const completed = new Set(completedRunIds);
  return {
    compatible: true,
    errors,
    completedRunIds: completedRunIds.sort(),
    pendingRunIds: [...expectedRunIds]
      .filter((runId) => !completed.has(runId))
      .sort(),
  };
}

export function prepareEditorialEvaluation(
  casesValue: unknown,
  datasetValue: unknown,
  options: PrepareEditorialEvaluationOptions = {},
): EditorialEvaluationEnvelope {
  const generatedAt = normalizeGeneratedAt(options.generatedAt);
  const mode = options.mode || "plan_only";
  const datasetManifest = datasetValue as VlogEvaluationDatasetManifest;
  const casesManifest = casesValue as EditorialCasesManifest;
  const verifiedMaterialKeys = Object.keys(
    options.verifiedMediaSha256ByKey || {},
  );
  const verifyCurrentMedia = Boolean(
    options.requireFrozenInputs || options.mediaProbes?.length,
  );
  const datasetReport = validateVlogEvaluationDataset(
    datasetManifest,
    options.mediaProbes || [],
    {
    requireFileProbes: verifyCurrentMedia,
    requiredProbeMaterialKeys: verifiedMaterialKeys,
    requireMediaWorkload: verifyCurrentMedia,
    requireMaterialSha256: verifyCurrentMedia,
    },
  );
  const datasetDigest = tryDigestJson(datasetValue, "dataset manifest");
  const casesDigest = tryDigestJson(casesValue, "editorial cases");
  const casesValidation = datasetReport.valid
    ? available(validateEditorialCases(casesValue, datasetManifest, {
      requireM0Targets: options.requireFrozenInputs,
    }))
    : unavailable<EditorialCasesValidationResult>(
      "dataset manifest 未通过验证，因此没有继续解析 editorial cases。",
    );
  const casesForSelection = casesValidation.status === "available"
    && Array.isArray(casesManifest?.cases)
    ? casesManifest.cases
    : [];
  const selection = normalizeSelection(options, casesForSelection);
  const codeCommit = options.codeCommit || unavailable<
    EditorialEvaluationCodeCommit
  >(
    "调用方没有提供 git commit；不能从工作目录名称推断代码版本。",
  );
  if (codeCommit.status === "available") {
    if (!/^[a-f0-9]{40,64}$/i.test(codeCommit.value.sha)) {
      selection.errors.push("codeCommit.sha 必须是 40～64 位十六进制。");
    }
    if (
      codeCommit.value.dirty
      && !/^[a-f0-9]{64}$/i.test(
        String(codeCommit.value.workingTreeDigest || ""),
      )
    ) {
      selection.errors.push(
        "dirty codeCommit 必须包含 tracked diff 与 untracked 内容的 SHA-256。",
      );
    }
  }
  let executionProfile = options.executionProfile || unavailable<
    EditorialEvaluationExecutionProfile
  >(
    "尚未提供含执行参数、依赖与缓存目标的 execution profile。",
  );
  if (executionProfile.status === "available") {
    if (!String(executionProfile.value.version || "").trim()) {
      selection.errors.push("executionProfile.version 必须是非空字符串。");
    }
    if (!validSha256(executionProfile.value.digest)) {
      selection.errors.push("executionProfile.digest 必须是小写 SHA-256。");
    }
    if (
      !["cold", "hot", "mixed", "unknown"]
        .includes(executionProfile.value.cacheState)
    ) {
      selection.errors.push("executionProfile.cacheState 无效。");
    }
  }
  if (executionProfile.status === "available") {
    if (
      executionProfile.value.machineChainConfigurations === undefined
      || !validSha256(
        executionProfile.value.machineChainConfigurationsDigest,
      )
    ) {
      selection.errors.push(
        "executionProfile 必须包含 machineChainConfiguration 及其 SHA-256 digest。",
      );
    } else {
      try {
        const normalized = normalizeEditorialDevMachineConfigurationEntries(
          executionProfile.value.machineChainConfigurations,
        );
        const measured =
          digestEditorialDevMachineConfigurationEntries(normalized);
        if (
          measured
            !== executionProfile.value.machineChainConfigurationsDigest
        ) {
          selection.errors.push(
            "executionProfile.machineChainConfigurationDigest 与 canonical 配置不一致。",
          );
        } else {
          const actualConfigurationKeys = normalized
            .map((entry) =>
              editorialDevMachineConfigurationKey(entry.caseId, entry.seed))
            .sort();
          const expectedConfigurationKeys = casesForSelection
            .filter((editorialCase) =>
              selection.splits.includes(editorialCase.split))
            .flatMap((editorialCase) =>
              selection.seeds.map((seed) =>
                editorialDevMachineConfigurationKey(editorialCase.id, seed)))
            .sort();
          if (
            JSON.stringify(actualConfigurationKeys)
              !== JSON.stringify(expectedConfigurationKeys)
          ) {
            selection.errors.push(
              "executionProfile.machineChainConfigurations 必须恰好覆盖所选 case × seed。",
            );
          }
          executionProfile = available({
            ...executionProfile.value,
            machineChainConfigurations: normalized,
            machineChainConfigurationsDigest: measured,
          });
        }
      } catch (error) {
        selection.errors.push(
          `executionProfile.machineChainConfiguration 无效：${
            error instanceof Error ? error.message : String(error)
          }`,
        );
      }
    }
  }
  const rulePack = options.rulePack || unavailable<EditorialEvaluationRulePack>(
    "M0 尚未接入 Rule Registry；不得用 prompt 文件名冒充规则版本。",
  );
  if (rulePack.status === "available") {
    if (!String(rulePack.value.version || "").trim()) {
      selection.errors.push("rulePack.version 必须是非空字符串。");
    }
    if (!validSha256(rulePack.value.digest)) {
      selection.errors.push("rulePack.digest 必须是小写 SHA-256。");
    }
  }
  const plannerModel = options.plannerModel || unavailable<
    EditorialEvaluationPlannerModel
  >(
    "plan-only 未调用 Planner；没有可记录的模型。",
  );
  if (
    plannerModel.status === "available"
    && (
      !String(plannerModel.value.provider || "").trim()
      || !String(plannerModel.value.model || "").trim()
    )
  ) {
    selection.errors.push("plannerModel.provider/model 必须是非空字符串。");
  }
  const curatorModel = options.curatorModel || unavailable<
    EditorialEvaluationPlannerModel
  >(
    "尚未提供 operator-declared Curator provider/model/revision 身份。",
  );
  if (
    curatorModel.status === "available"
    && (
      !String(curatorModel.value.provider || "").trim()
      || !String(curatorModel.value.model || "").trim()
    )
  ) {
    selection.errors.push("curatorModel.provider/model 必须是非空字符串。");
  }
  let criticIdentity = options.criticIdentity || unavailable<
    EditScriptCriticExecutionIdentity
  >(
    "尚未提供 operator-declared Critic provider/model/revision 与 prompt 身份。",
  );
  if (criticIdentity.status === "available") {
    try {
      criticIdentity = available(
        validateEditScriptCriticExecutionIdentity(criticIdentity.value),
      );
    } catch (error) {
      selection.errors.push(
        `criticIdentity 无效：${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
  }
  const renderAttestationTrust = options.renderAttestationTrust
    || unavailable<EditorialEvaluationRenderAttestationTrust>(
      "尚未提供 out-of-band 受信渲染 executor 公钥集合。",
    );
  if (
    renderAttestationTrust.status === "available"
    && (
      !validSha256(renderAttestationTrust.value.digest)
      || !Number.isSafeInteger(
        renderAttestationTrust.value.trustedKeyCount,
      )
      || renderAttestationTrust.value.trustedKeyCount <= 0
    )
  ) {
    selection.errors.push(
      "renderAttestationTrust 必须包含有效 digest 与正数 trustedKeyCount。",
    );
  }
  const humanReviewTrust = options.humanReviewTrust
    || unavailable<EditorialEvaluationHumanReviewTrust>(
      "尚未提供 out-of-band 人工评测 coordinator/reviewer 公钥集合。",
    );
  if (
    humanReviewTrust.status === "available"
    && (
      !validSha256(humanReviewTrust.value.digest)
      || !Number.isSafeInteger(
        humanReviewTrust.value.trustedCoordinatorKeyCount,
      )
      || humanReviewTrust.value.trustedCoordinatorKeyCount < 1
      || !Number.isSafeInteger(
        humanReviewTrust.value.trustedReviewerKeyCount,
      )
      || humanReviewTrust.value.trustedReviewerKeyCount < 1
    )
  ) {
    selection.errors.push(
      "humanReviewTrust 必须包含有效 digest 及正数 coordinator/reviewer key count。",
    );
  }
  let verifiedMediaCount = 0;
  const selectedMaterialKeys = new Set(
    casesForSelection
      .filter((editorialCase) => selection.splits.includes(editorialCase.split))
      .flatMap((editorialCase) => editorialCase.materialKeys),
  );
  const materialList = Array.isArray(datasetManifest?.materials)
    ? datasetManifest.materials
    : [];
  for (const material of materialList) {
    const materialKey = String(material?.key || "");
    if (!selectedMaterialKeys.has(materialKey)) continue;
    const declared = String(material?.sha256 || "").toLowerCase();
    const verifiedRaw = options.verifiedMediaSha256ByKey?.[materialKey];
    const verified = String(verifiedRaw || "").toLowerCase();
    if (verifiedRaw !== undefined) {
      if (!validSha256(verified)) {
        selection.errors.push(
          `素材 ${materialKey || "(无 key)"} 的实测 SHA-256 无效。`,
        );
      } else if (!validSha256(declared) || verified !== declared) {
        selection.errors.push(
          `素材 ${materialKey || "(无 key)"} 的实测 SHA-256 与 manifest 不一致。`,
        );
      } else {
        verifiedMediaCount += 1;
      }
    } else if (options.requireFrozenInputs) {
      selection.errors.push(
        `正式冻结输入缺少素材 ${materialKey || "(无 key)"} 的实测 SHA-256。`,
      );
    }
  }
  const environment = mergeEnvironment(
    defaultEnvironment(options.dependencies),
    options.environment,
  );
  if (environment.calibratedHardwareProfile.status === "available") {
    if (!String(environment.calibratedHardwareProfile.value.profileId).trim()) {
      selection.errors.push(
        "calibratedHardwareProfile.profileId 必须是非空字符串。",
      );
    }
    if (!validSha256(environment.calibratedHardwareProfile.value.digest)) {
      selection.errors.push(
        "calibratedHardwareProfile.digest 必须是小写 SHA-256。",
      );
    }
    if (
      environment.calibratedHardwareProfile.value.baselineEligible
      !== true
    ) {
      selection.errors.push(
        "calibratedHardwareProfile 必须明确 baselineEligible=true。",
      );
    }
  }
  const casesAreValid = casesValidation.status === "available"
    && casesValidation.value.valid;
  const digestsAvailable = datasetDigest.status === "available"
    && casesDigest.status === "available";
  const valid = datasetReport.valid
    && casesAreValid
    && digestsAvailable
    && selection.errors.length === 0;
  const provenance: EditorialEvaluationProvenance = {
    codeCommit,
    dataset: {
      id: String(datasetManifest?.id || ""),
      digest: datasetDigest,
    },
    editorialCases: {
      id: String(casesManifest?.id || ""),
      digest: casesDigest,
    },
    rulePack,
    plannerModel,
    curatorModel,
    criticIdentity,
    renderAttestationTrust,
    humanReviewTrust,
    executionProfile,
    environment,
  };
  const validation: EditorialEvaluationValidation = {
    valid,
    frozenInputsRequired: Boolean(options.requireFrozenInputs),
    dataset: datasetReport,
    editorialCases: casesValidation,
    mediaFiles: options.verifiedMediaSha256ByKey
      ? available({
        verifiedMaterialCount: verifiedMediaCount,
        requiredMaterialCount: selectedMaterialKeys.size,
      })
      : unavailable(
        "没有读取当前媒体文件；manifest 中的 SHA-256 声明未被当作实物校验。",
      ),
    selectionErrors: selection.errors,
  };

  if (!valid) {
    return {
      version: EDITORIAL_EVALUATION_ENVELOPE_VERSION,
      runnerVersion: EDITORIAL_EVALUATION_RUNNER_VERSION,
      generatedAt,
      mode,
      validation,
      provenance,
      plan: unavailable("输入或运行选择未通过验证，未生成运行计划。"),
      checkpoint: unavailable("没有有效运行计划，无法生成 checkpoint。"),
      resume: unavailable("没有有效运行计划，无法检查恢复状态。"),
      execution: unavailable("M0 foundation runner 不包含 Planner 执行器。"),
    };
  }

  if (mode === "validate_only") {
    return {
      version: EDITORIAL_EVALUATION_ENVELOPE_VERSION,
      runnerVersion: EDITORIAL_EVALUATION_RUNNER_VERSION,
      generatedAt,
      mode,
      validation,
      provenance,
      plan: unavailable("validate-only 模式只验证输入，不生成运行计划。"),
      checkpoint: unavailable("validate-only 模式不生成 checkpoint。"),
      resume: unavailable("validate-only 模式不检查 checkpoint。"),
      execution: unavailable("validate-only 模式没有执行任何 Planner 或媒体阶段。"),
    };
  }

  const plan = buildPlan(
    casesManifest,
    datasetManifest,
    selection.splits,
    selection.seeds,
    datasetDigest.status === "available" ? datasetDigest.value : "",
    casesDigest.status === "available" ? casesDigest.value : "",
    provenance,
    options.verifiedMediaSha256ByKey,
    options.mediaProbes,
    options.frozenEvidenceBundlesByCaseId,
  );
  const checkpoint = createEditorialEvaluationCheckpoint(plan, generatedAt);
  const resume = options.priorCheckpoint === undefined
    ? unavailable<EditorialEvaluationResumeInspection>(
      "调用方未提供 prior checkpoint。",
    )
    : available(inspectEditorialEvaluationCheckpoint(
      plan,
      options.priorCheckpoint,
      { verifiedArtifacts: options.verifiedArtifacts },
    ));
  return {
    version: EDITORIAL_EVALUATION_ENVELOPE_VERSION,
    runnerVersion: EDITORIAL_EVALUATION_RUNNER_VERSION,
    generatedAt,
    mode,
    validation,
    provenance,
    plan: available(plan),
    checkpoint: available(checkpoint),
    resume,
    execution: unavailable(
      "当前仅生成可重复计划和 checkpoint；尚未调用 Planner、模型、FFmpeg 或 Validator。",
    ),
  };
}
