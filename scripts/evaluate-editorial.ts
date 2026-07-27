#!/usr/bin/env node

import {
  createHash,
  createPublicKey,
  randomUUID,
} from "node:crypto";
import { spawnSync } from "node:child_process";
import {
  constants as fsConstants,
  createReadStream,
} from "node:fs";
import { createRequire } from "node:module";
import { cpus, release, tmpdir, totalmem } from "node:os";
import {
  chmod,
  link,
  lstat,
  mkdtemp,
  open,
  readFile,
  readlink,
  realpath,
  rm,
  type FileHandle,
  unlink,
} from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import ffprobeStatic from "ffprobe-static";
import {
  editorialMediaProbeAttestationDigest,
  editorialMaterialSourceBindingDigest,
  prepareEditorialEvaluation,
  type EditorialEvaluationAvailability,
  type EditorialEvaluationCheckpoint,
  type EditorialEvaluationCodeCommit,
  type EditorialEvaluationDependency,
  type EditorialEvaluationEnvironment,
  type EditorialEvaluationExecutionProfile,
  type EditorialEvaluationHumanReviewTrust,
  type EditorialEvaluationMode,
  type EditorialEvaluationPlannerModel,
  type EditorialEvaluationRenderAttestationTrust,
  type EditorialEvaluationRenderSourceIdentity,
  type EditorialEvaluationRulePack,
  type EditorialEvaluationVerifiedArtifact,
} from "../electron/editorial/editorial-evaluation-runner";
import {
  digestEditorialCases,
  validateEditorialCases,
  type EditorialCase,
  type EditorialCasesManifest,
  type EditorialCaseSplit,
} from "../electron/editorial/editorial-cases";
import {
  prepareEditorialDevMachineExecution,
  type EditorialDevMachineCoordinatorPreflight,
  type EditorialDevRunSelector,
} from "../electron/editorial/editorial-dev-run-coordinator";
import {
  EditorialDevRunPublisherError,
  createEditorialDevArtifactRootIdentity,
  executeAndPublishEditorialDevRun,
  type EditorialDevExecuteAndPublishResult,
} from "../electron/editorial/editorial-dev-run-publisher";
import type {
  EditorialDevExecutorInput,
  EditorialDevMediaSource,
} from "../electron/editorial/editorial-dev-executor";
import {
  createEditorialLocalJsonRuntimeAdapter,
  parseEditorialLocalJsonRuntimeDescriptor,
  type EditorialLocalJsonRuntimeDescriptor,
} from "../electron/editorial/editorial-local-json-runtime";
import {
  assertEditorialLocalRenderRuntimeEnvironment,
  loadEditorialLocalRenderRuntimeDescriptor,
  type EditorialLocalRenderRuntimeDescriptor,
} from "../electron/editorial/editorial-local-render-runtime";
import {
  createEditorialLocalRenderSidecarClient,
  type EditorialLocalRenderSidecarClient,
} from "../electron/editorial/editorial-local-render-sidecar";
import {
  digestEditorialMediaContentBindingsForExecution,
  validateEditorialModelExecutionTrace,
} from "../electron/editorial/editorial-model-execution-trace";
import {
  digestEditorialDevMachineConfiguration,
  digestEditorialDevMachineConfigurationEntries,
  editorialDevMachineConfigurationKey,
  normalizeEditorialDevMachineConfiguration,
  normalizeEditorialDevMachineConfigurationEntries,
  type EditorialEvaluationMachineChainConfiguration,
  type EditorialEvaluationMachineChainConfigurationEntry,
} from "../electron/editorial/editorial-dev-machine-contract";
import {
  buildEditorialEditPlanSources,
  buildEditorialEvidenceCandidates,
  digestEditorialDevModelRequest,
  sumEditorialUsefulRangesUs,
} from "../electron/editorial/editorial-dev-model-request";
import {
  parseRenderedFfprobeVideoIdentity,
} from "../electron/editorial/media-probe-identity";
import {
  validateEditorialEvidenceBundle,
  type EditorialEvidenceBundle,
} from "../electron/editorial/editorial-evidence-bundle";
import {
  inspectRenderAttestationRequest,
  verifyRenderAttestationReceipt,
  type RenderAttestationRequest,
  type RenderAttestedOutput,
  type TrustedRenderExecutorKey,
} from "../electron/editorial/render-attestation";
import {
  validateEditorialFinalChoiceArtifact,
  validateEditorialHumanOperationsArtifact,
} from "../electron/editorial/human-evaluation-artifacts";
import {
  validateHumanReviewBundle,
} from "../electron/editorial/human-review-bundle";
import {
  validateHumanReviewCampaignEvidence,
} from "../electron/editorial/human-review-campaign";
import type {
  TrustedHumanReviewKey,
} from "../electron/editorial/human-review-attestation";
import type {
  VlogEvaluationDatasetManifest,
  VlogEvaluationMediaProbe,
} from "../electron/editing/vlog-evaluation-dataset";
import {
  validateHardwareCalibrationReport,
  type HardwareCalibrationReportV1,
} from "../electron/editing/hardware-calibration";
import { validateEditPlan } from "../electron/editing/edit-plan-validator";
import {
  finalVideoSpecForCanvas,
  proxyVideoSpecForCanvas,
} from "../electron/editing/proxy-renderer";
import {
  EDIT_SCRIPT_SCORE_KEYS,
  EDIT_SCRIPT_REVIEW_SCHEMA,
  buildEditScriptArtifact,
  buildEditScriptPlanProjection,
  buildEditScriptReviewPrompt,
  calculateEditScriptOverallScore,
  createEditScriptCriticExecutionIdentity,
  parseEditScriptReview,
  validateEditScriptCriticExecutionIdentity,
} from "../electron/editing/edit-script-reviewer";
import {
  USEFUL_CONTENT_INVENTORY_SCHEMA,
  buildUsefulContentCuratorPrompt,
  calculateUsefulRetention,
  parseUsefulContentInventory,
  summarizeUsefulInventoryBySource,
  usefulCandidatesFromInventory,
} from "../electron/editing/useful-content-retention";
import {
  VLOG_PLANNER_OUTPUT_SCHEMA,
  buildVlogPlannerPrompt,
  parseVlogPlannerOutput,
} from "../electron/editing/vlog-planner";
import {
  buildEditorialPlannerCompiledPlanProjection,
  compileEditPlan,
} from "../electron/editing/edit-plan-compiler";
import type {
  EditPlan,
  EditScriptArtifact,
  EditorialModelExecutionStage,
  EditorialModelExecutionTraceV1,
  EditorialOperatorDeclaredModelIdentity,
  EditorialServerReportedModel,
  UsefulContentInventory,
  UsefulRetentionMetrics,
} from "../src/types";
import { probeVlogEvaluationMaterial } from "./validate-vlog-evaluation-dataset";

type CliOptions = {
  casesPath: string;
  datasetPath: string;
  mode: EditorialEvaluationMode;
  splits: EditorialCaseSplit[];
  seeds?: number[];
  allowHoldout: boolean;
  requireFrozenInputs: boolean;
  json: boolean;
  outputPath?: string;
  resumePath?: string;
  artifactRoot?: string;
  evidenceBundlePaths: string[];
  rulePackPath?: string;
  executionProfilePath?: string;
  hardwareCalibrationPath?: string;
  renderTrustStorePath?: string;
  humanReviewTrustStorePath?: string;
  humanReviewCampaignHeads: Record<string, string>;
  executeDevRun?: "next" | string;
  expectedPlanDigest?: string;
  modelRuntimePath?: string;
  expectedModelRuntimeDigest?: string;
  renderRuntimePath?: string;
  expectedRenderRuntimeDigest?: string;
  renderPrivateKeyPath?: string;
  plannerProvider?: string;
  plannerModel?: string;
  plannerRevision?: string;
  curatorProvider?: string;
  curatorModel?: string;
  curatorRevision?: string;
  criticProvider?: string;
  criticModel?: string;
  criticRevision?: string;
  requireCompletionEligible: boolean;
};

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(scriptDir, "..");
const moduleRequire = createRequire(import.meta.url);
const CALIBRATION_RUNTIME_DEPENDENCIES = [
  "@ffmpeg-installer/ffmpeg",
  "ffprobe-static",
  "tsx",
  "electron",
] as const;

function usage(): string {
  return [
    "用法：npm run vlog:evaluate-editorial -- <editorial-cases.json> <vlog-dataset.json> [选项]",
    "",
    "模式：",
    "  --plan-only                 验证后生成稳定 run plan 和 checkpoint（默认）",
    "  --validate, --validate-only 只验证，不生成运行计划",
    "  --execute-dev-run <next|runId> 执行一个仍为 planned 的 Dev run",
    "  --expected-plan-digest <sha256> 外置授权的 RunPlan 摘要",
    "",
    "选择：",
    "  --split <dev|stress|holdout> 可重复；默认只选 dev",
    "  --seeds <1,2,3>             随机种子；默认 Dev 使用 1,2,3",
    "  --allow-holdout             生成 holdout plan 的显式安全闸",
    "  --require-frozen-inputs      强制逐素材 workload 与 SHA-256 已冻结",
    "  --rule-pack <json>           {version,digest,payload} 规则身份",
    "  --planner-provider <name>    Planner 供应商（与下两项同时提供）",
    "  --planner-model <name>       Planner 模型",
    "  --planner-revision <id>      operator-declared Planner revision",
    "  --curator-provider <name>    Curator 供应商（与下两项同时提供）",
    "  --curator-model <name>       Curator 模型",
    "  --curator-revision <id>      operator-declared Curator revision",
    "  --critic-provider <name>     Critic 供应商（与下两项同时提供）",
    "  --critic-model <name>        Critic 模型",
    "  --critic-revision <id>       operator-declared Critic revision",
    "  --evidence-bundle <json>     运行前冻结的 candidate/shot/analysis Bundle；可重复",
    "  --execution-profile <json>   configuration digest 与 cacheState",
    "  --model-runtime <json>       本地 llama-manager 三阶段运行时绑定",
    "  --expected-model-runtime-digest <sha256> 外置模型运行时摘要",
    "  --render-runtime <json>      本地可信渲染运行时绑定",
    "  --expected-render-runtime-digest <sha256> 外置渲染运行时摘要",
    "  --render-private-key <pem>   独立 Ed25519 渲染签名私钥",
    "  --hardware-calibration <json> 绑定已校验硬件/存储档案",
    "  --render-trust-store <json>  out-of-band Ed25519 渲染 executor 信任库",
    "  --human-review-trust-store <json> out-of-band 人工评测 coordinator/reviewer 信任库",
    "  --human-review-campaign-head <runId=sha256> out-of-band campaign 日志头；可重复",
    "  --require-completion-eligible 缺少完整执行身份时失败",
    "",
    "输出与恢复：",
    "  --output <report.json>      原子写入新文件；已存在时拒绝覆盖",
    "  --resume-from <report.json> 检查旧 checkpoint 与当前 plan 是否兼容",
    "  --artifact-root <dir>       从该目录读取并核对 completed artifacts",
    "  --json                      stdout 输出完整 JSON",
    "",
    "未提供 --execute-dev-run 时不会执行模型、Planner 或媒体渲染；",
    "--require-frozen-inputs 会运行 FFprobe 并流式散列当前媒体；恢复完成态时会校验 inventory、EditPlan、EditScript、评分、proxy manifest 和代理实物。",
    "恢复校验证明产物内部一致，不等同于受信执行或渲染 attestation。",
    "尚未产生的数据会明确记录为 unavailable。",
  ].join("\n");
}

function requireOptionValue(args: string[], index: number, option: string): string {
  const value = args[index + 1];
  if (!value || value.startsWith("-")) {
    throw new Error(`${option} 缺少参数。`);
  }
  return value;
}

function parseSeeds(value: string): number[] {
  if (!value.trim()) throw new Error("--seeds 不能为空。");
  return value.split(",").map((part) => {
    const normalized = part.trim();
    if (!/^\d+$/.test(normalized)) {
      throw new Error(`无效随机种子：${part}。`);
    }
    return Number(normalized);
  });
}

const HUMAN_REVIEW_CAMPAIGN_RUN_ID_PATTERN =
  /^[A-Za-z0-9][A-Za-z0-9._:@/-]{0,255}$/;

export function parseHumanReviewCampaignHeadBindings(
  values: readonly string[],
): Record<string, string> {
  const seenRunIds = new Set<string>();
  const entries: Array<[string, string]> = [];
  for (const value of values) {
    const match = /^([^=]+)=([a-fA-F0-9]{64})$/.exec(value);
    const runId = match?.[1] || "";
    if (!match || !HUMAN_REVIEW_CAMPAIGN_RUN_ID_PATTERN.test(runId)) {
      throw new Error(
        "--human-review-campaign-head 必须使用 <runId=sha256> 格式。",
      );
    }
    if (seenRunIds.has(runId)) {
      throw new Error(
        `--human-review-campaign-head 重复提供 runId：${runId}。`,
      );
    }
    seenRunIds.add(runId);
    entries.push([runId, match[2].toLowerCase()]);
  }
  return Object.fromEntries(entries);
}

export function assertHumanReviewCampaignHeadsForCheckpoint(
  checkpointValue: unknown,
  bindings: Readonly<Record<string, string>>,
): void {
  const completedRunIds: string[] = [];
  if (
    checkpointValue
    && typeof checkpointValue === "object"
    && !Array.isArray(checkpointValue)
  ) {
    const runs = (checkpointValue as { runs?: unknown }).runs;
    if (Array.isArray(runs)) {
      for (const run of runs) {
        if (
          !run
          || typeof run !== "object"
          || Array.isArray(run)
          || (run as { status?: unknown }).status !== "completed"
        ) {
          continue;
        }
        const runId = (run as { runId?: unknown }).runId;
        if (
          typeof runId !== "string"
          || !HUMAN_REVIEW_CAMPAIGN_RUN_ID_PATTERN.test(runId)
        ) {
          throw new Error(
            "completed run 缺少合法 runId，无法绑定 campaign 日志头。",
          );
        }
        if (completedRunIds.includes(runId)) {
          throw new Error(`completed checkpoint 包含重复 runId：${runId}。`);
        }
        completedRunIds.push(runId);
      }
    }
  }
  const completedSet = new Set(completedRunIds);
  for (const [runId, digest] of Object.entries(bindings)) {
    if (
      !HUMAN_REVIEW_CAMPAIGN_RUN_ID_PATTERN.test(runId)
      || !/^[a-f0-9]{64}$/.test(digest)
    ) {
      throw new Error(`run ${runId} 的 campaign 日志头不是合法 SHA-256。`);
    }
    if (!completedSet.has(runId)) {
      throw new Error(
        `--human-review-campaign-head 引用了未知 completed runId：${runId}。`,
      );
    }
  }
  for (const runId of completedRunIds) {
    if (!Object.hasOwn(bindings, runId)) {
      throw new Error(
        `completed run ${runId} 缺少 --human-review-campaign-head。`,
      );
    }
  }
}

export function parseEditorialEvaluationArgs(
  args: string[],
): CliOptions | "help" {
  if (args.includes("--help") || args.includes("-h")) return "help";
  const positional: string[] = [];
  const splits: EditorialCaseSplit[] = [];
  let mode: EditorialEvaluationMode = "plan_only";
  let explicitMode = false;
  let seeds: number[] | undefined;
  let allowHoldout = false;
  let requireFrozenInputs = false;
  let json = false;
  let outputPath: string | undefined;
  let resumePath: string | undefined;
  let artifactRoot: string | undefined;
  const evidenceBundlePaths: string[] = [];
  let rulePackPath: string | undefined;
  let executionProfilePath: string | undefined;
  let hardwareCalibrationPath: string | undefined;
  let renderTrustStorePath: string | undefined;
  let humanReviewTrustStorePath: string | undefined;
  const humanReviewCampaignHeadValues: string[] = [];
  let executeDevRun: "next" | string | undefined;
  let expectedPlanDigest: string | undefined;
  let modelRuntimePath: string | undefined;
  let expectedModelRuntimeDigest: string | undefined;
  let renderRuntimePath: string | undefined;
  let expectedRenderRuntimeDigest: string | undefined;
  let renderPrivateKeyPath: string | undefined;
  const formalExecutionOptionsSeen = new Set<string>();
  let plannerProvider: string | undefined;
  let plannerModel: string | undefined;
  let plannerRevision: string | undefined;
  let curatorProvider: string | undefined;
  let curatorModel: string | undefined;
  let curatorRevision: string | undefined;
  let criticProvider: string | undefined;
  let criticModel: string | undefined;
  let criticRevision: string | undefined;
  let requireCompletionEligible = false;

  for (let index = 0; index < args.length; index += 1) {
    const argument = args[index];
    if (!argument.startsWith("-")) {
      positional.push(argument);
      continue;
    }
    if (argument === "--plan-only") {
      if (explicitMode && mode !== "plan_only") {
        throw new Error("--plan-only 与 --validate-only 不能同时使用。");
      }
      explicitMode = true;
      mode = "plan_only";
      continue;
    }
    if (argument === "--validate" || argument === "--validate-only") {
      if (explicitMode && mode !== "validate_only") {
        throw new Error("--plan-only 与 --validate-only 不能同时使用。");
      }
      explicitMode = true;
      mode = "validate_only";
      continue;
    }
    if ([
      "--execute-dev-run",
      "--expected-plan-digest",
      "--model-runtime",
      "--expected-model-runtime-digest",
      "--render-runtime",
      "--expected-render-runtime-digest",
      "--render-private-key",
    ].includes(argument)) {
      if (formalExecutionOptionsSeen.has(argument)) {
        throw new Error(`${argument} 不能重复提供。`);
      }
      formalExecutionOptionsSeen.add(argument);
      const value = requireOptionValue(args, index, argument);
      if (argument === "--execute-dev-run") {
        if (
          value !== "next"
          && !HUMAN_REVIEW_CAMPAIGN_RUN_ID_PATTERN.test(value)
        ) {
          throw new Error(
            "--execute-dev-run 必须是 next 或安全的精确 runId。",
          );
        }
        executeDevRun = value;
      }
      if (argument === "--expected-plan-digest") {
        expectedPlanDigest = value;
      }
      if (argument === "--model-runtime") {
        modelRuntimePath = path.resolve(value);
      }
      if (argument === "--expected-model-runtime-digest") {
        expectedModelRuntimeDigest = value;
      }
      if (argument === "--render-runtime") {
        renderRuntimePath = path.resolve(value);
      }
      if (argument === "--expected-render-runtime-digest") {
        expectedRenderRuntimeDigest = value;
      }
      if (argument === "--render-private-key") {
        renderPrivateKeyPath = path.resolve(value);
      }
      index += 1;
      continue;
    }
    if (argument === "--allow-holdout") {
      allowHoldout = true;
      continue;
    }
    if (argument === "--require-frozen-inputs") {
      requireFrozenInputs = true;
      continue;
    }
    if (argument === "--require-completion-eligible") {
      requireCompletionEligible = true;
      continue;
    }
    if (argument === "--json") {
      json = true;
      continue;
    }
    if (argument === "--split") {
      const value = requireOptionValue(args, index, argument);
      if (!["dev", "stress", "holdout"].includes(value)) {
        throw new Error(`未知 split：${value}。`);
      }
      splits.push(value as EditorialCaseSplit);
      index += 1;
      continue;
    }
    if (argument === "--seeds") {
      seeds = parseSeeds(requireOptionValue(args, index, argument));
      index += 1;
      continue;
    }
    if (argument === "--output") {
      outputPath = requireOptionValue(args, index, argument);
      index += 1;
      continue;
    }
    if (argument === "--resume-from") {
      resumePath = requireOptionValue(args, index, argument);
      index += 1;
      continue;
    }
    if (argument === "--artifact-root") {
      artifactRoot = requireOptionValue(args, index, argument);
      index += 1;
      continue;
    }
    if (argument === "--evidence-bundle") {
      evidenceBundlePaths.push(
        path.resolve(requireOptionValue(args, index, argument)),
      );
      index += 1;
      continue;
    }
    if (argument === "--human-review-campaign-head") {
      humanReviewCampaignHeadValues.push(
        requireOptionValue(args, index, argument),
      );
      index += 1;
      continue;
    }
    if ([
      "--rule-pack",
      "--execution-profile",
      "--hardware-calibration",
      "--render-trust-store",
      "--human-review-trust-store",
      "--planner-provider",
      "--planner-model",
      "--planner-revision",
      "--curator-provider",
      "--curator-model",
      "--curator-revision",
      "--critic-provider",
      "--critic-model",
      "--critic-revision",
    ].includes(argument)) {
      const value = requireOptionValue(args, index, argument);
      if (argument === "--rule-pack") rulePackPath = path.resolve(value);
      if (argument === "--execution-profile") {
        executionProfilePath = path.resolve(value);
      }
      if (argument === "--hardware-calibration") {
        hardwareCalibrationPath = path.resolve(value);
      }
      if (argument === "--render-trust-store") {
        renderTrustStorePath = path.resolve(value);
      }
      if (argument === "--human-review-trust-store") {
        humanReviewTrustStorePath = path.resolve(value);
      }
      if (argument === "--planner-provider") plannerProvider = value;
      if (argument === "--planner-model") plannerModel = value;
      if (argument === "--planner-revision") plannerRevision = value;
      if (argument === "--curator-provider") curatorProvider = value;
      if (argument === "--curator-model") curatorModel = value;
      if (argument === "--curator-revision") curatorRevision = value;
      if (argument === "--critic-provider") criticProvider = value;
      if (argument === "--critic-model") criticModel = value;
      if (argument === "--critic-revision") criticRevision = value;
      index += 1;
      continue;
    }
    throw new Error(`未知选项：${argument}。`);
  }
  if (positional.length !== 2) {
    throw new Error("必须提供 editorial-cases.json 和 vlog-dataset.json。");
  }
  if (mode === "validate_only" && resumePath) {
    throw new Error("--resume-from 只能和 --plan-only 一起使用。");
  }
  if (mode === "validate_only" && requireCompletionEligible) {
    throw new Error("--require-completion-eligible 只能和 --plan-only 一起使用。");
  }
  if (artifactRoot && !resumePath && !executeDevRun) {
    throw new Error("--artifact-root 只能与 --resume-from 一起使用。");
  }
  if (executeDevRun) {
    if (explicitMode) {
      throw new Error(
        "--execute-dev-run 不能与 --plan-only/--validate-only 同时使用。",
      );
    }
    const selectedSplits = splits.length ? splits : ["dev"];
    if (
      selectedSplits.length !== 1
      || selectedSplits[0] !== "dev"
      || allowHoldout
    ) {
      throw new Error(
        "--execute-dev-run 只接受唯一 split=dev，且不能使用 --allow-holdout。",
      );
    }
    const required: Array<[unknown, string]> = [
      [expectedPlanDigest, "--expected-plan-digest"],
      [modelRuntimePath, "--model-runtime"],
      [expectedModelRuntimeDigest, "--expected-model-runtime-digest"],
      [renderRuntimePath, "--render-runtime"],
      [expectedRenderRuntimeDigest, "--expected-render-runtime-digest"],
      [renderPrivateKeyPath, "--render-private-key"],
      [artifactRoot, "--artifact-root"],
      [rulePackPath, "--rule-pack"],
      [executionProfilePath, "--execution-profile"],
      [renderTrustStorePath, "--render-trust-store"],
    ];
    const missing = required
      .filter(([value]) => !value)
      .map(([, option]) => option);
    if (evidenceBundlePaths.length === 0) {
      missing.push("--evidence-bundle");
    }
    if (missing.length > 0) {
      throw new Error(
        `--execute-dev-run 缺少正式输入：${missing.join("、")}。`,
      );
    }
    for (const [value, option] of [
      [expectedPlanDigest, "--expected-plan-digest"],
      [
        expectedModelRuntimeDigest,
        "--expected-model-runtime-digest",
      ],
      [
        expectedRenderRuntimeDigest,
        "--expected-render-runtime-digest",
      ],
    ] as const) {
      if (!/^[a-f0-9]{64}$/.test(String(value || ""))) {
        throw new Error(`${option} 必须是小写 SHA-256。`);
      }
    }
    requireFrozenInputs = true;
  }
  const plannerIdentityParts = [
    plannerProvider,
    plannerModel,
    plannerRevision,
  ].filter(Boolean).length;
  if (plannerIdentityParts !== 0 && plannerIdentityParts !== 3) {
    throw new Error(
      "--planner-provider、--planner-model、--planner-revision 必须同时提供。",
    );
  }
  const curatorIdentityParts = [
    curatorProvider,
    curatorModel,
    curatorRevision,
  ].filter(Boolean).length;
  if (curatorIdentityParts !== 0 && curatorIdentityParts !== 3) {
    throw new Error(
      "--curator-provider、--curator-model、--curator-revision 必须同时提供。",
    );
  }
  const criticIdentityParts = [
    criticProvider,
    criticModel,
    criticRevision,
  ].filter(Boolean).length;
  if (criticIdentityParts !== 0 && criticIdentityParts !== 3) {
    throw new Error(
      "--critic-provider、--critic-model、--critic-revision 必须同时提供。",
    );
  }
  return {
    casesPath: path.resolve(positional[0]),
    datasetPath: path.resolve(positional[1]),
    mode,
    splits: splits.length ? splits : ["dev"],
    ...(seeds ? { seeds } : {}),
    allowHoldout,
    requireFrozenInputs,
    json,
    ...(outputPath ? { outputPath: path.resolve(outputPath) } : {}),
    ...(resumePath ? { resumePath: path.resolve(resumePath) } : {}),
    ...(artifactRoot ? { artifactRoot: path.resolve(artifactRoot) } : {}),
    evidenceBundlePaths,
    humanReviewCampaignHeads:
      parseHumanReviewCampaignHeadBindings(
        humanReviewCampaignHeadValues,
      ),
    ...(executeDevRun ? { executeDevRun } : {}),
    ...(expectedPlanDigest ? { expectedPlanDigest } : {}),
    ...(modelRuntimePath ? { modelRuntimePath } : {}),
    ...(expectedModelRuntimeDigest
      ? { expectedModelRuntimeDigest }
      : {}),
    ...(renderRuntimePath ? { renderRuntimePath } : {}),
    ...(expectedRenderRuntimeDigest
      ? { expectedRenderRuntimeDigest }
      : {}),
    ...(renderPrivateKeyPath ? { renderPrivateKeyPath } : {}),
    ...(rulePackPath ? { rulePackPath } : {}),
    ...(executionProfilePath ? { executionProfilePath } : {}),
    ...(hardwareCalibrationPath ? { hardwareCalibrationPath } : {}),
    ...(renderTrustStorePath ? { renderTrustStorePath } : {}),
    ...(humanReviewTrustStorePath
      ? { humanReviewTrustStorePath }
      : {}),
    ...(plannerProvider ? { plannerProvider } : {}),
    ...(plannerModel ? { plannerModel } : {}),
    ...(plannerRevision ? { plannerRevision } : {}),
    ...(curatorProvider ? { curatorProvider } : {}),
    ...(curatorModel ? { curatorModel } : {}),
    ...(curatorRevision ? { curatorRevision } : {}),
    ...(criticProvider ? { criticProvider } : {}),
    ...(criticModel ? { criticModel } : {}),
    ...(criticRevision ? { criticRevision } : {}),
    requireCompletionEligible,
  };
}

async function readJson(filePath: string): Promise<unknown> {
  const content = await readFile(filePath, "utf8");
  try {
    return JSON.parse(content);
  } catch (error) {
    throw new Error(
      `${filePath} 不是合法 JSON：${
        error instanceof Error ? error.message : String(error)
      }`,
    );
  }
}

function indexEvidenceBundles(
  values: readonly unknown[],
): Record<string, EditorialEvidenceBundle> {
  const result: Record<string, EditorialEvidenceBundle> = {};
  values.forEach((value, index) => {
    const record = jsonRecord(
      value,
      `evidence bundle #${index + 1}`,
    );
    const caseId = typeof record.caseId === "string"
      ? record.caseId.trim()
      : "";
    if (!caseId) {
      throw new Error(`evidence bundle #${index + 1} 缺少 caseId。`);
    }
    if (result[caseId]) {
      throw new Error(`case ${caseId} 提供了重复 evidence bundle。`);
    }
    result[caseId] = value as EditorialEvidenceBundle;
  });
  return result;
}

function jsonRecord(
  value: unknown,
  label: string,
): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error(`${label} 必须是 JSON 对象。`);
  }
  return value as Record<string, unknown>;
}

function canonicalJsonValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalJsonValue);
  if (!value || typeof value !== "object") return value;
  const record = value as Record<string, unknown>;
  return Object.fromEntries(
    Object.keys(record)
      .sort()
      .map((key) => [key, canonicalJsonValue(record[key])]),
  );
}

export function digestEvaluationIdentityDocument(value: unknown): string {
  return createHash("sha256")
    .update(JSON.stringify(canonicalJsonValue(value)), "utf8")
    .digest("hex");
}

function rejectUnknownIdentityKeys(
  record: Record<string, unknown>,
  allowed: readonly string[],
  label: string,
): void {
  const unknown = Object.keys(record).filter((key) => !allowed.includes(key));
  if (unknown.length > 0) {
    throw new Error(`${label} 包含未知字段：${unknown.join(", ")}。`);
  }
}

export function loadRulePackIdentity(
  value: unknown,
): EditorialEvaluationRulePack {
  const record = jsonRecord(value, "rule pack");
  rejectUnknownIdentityKeys(
    record,
    ["version", "digest", "payload"],
    "rule pack",
  );
  const version = String(record.version || "").trim();
  const digest = String(record.digest || "").trim().toLowerCase();
  if (
    !version
    || record.payload === undefined
    || !/^[a-f0-9]{64}$/.test(digest)
  ) {
    throw new Error(
      "rule pack 必须包含 version、payload 和小写 SHA-256 digest。",
    );
  }
  const measured = digestEvaluationIdentityDocument({
    version,
    payload: record.payload,
  });
  if (measured !== digest) {
    throw new Error("rule pack digest 与 canonical {version,payload} 不一致。");
  }
  return { version, digest };
}

export function loadExecutionProfile(
  value: unknown,
): EditorialEvaluationExecutionProfile {
  const record = jsonRecord(value, "execution profile");
  rejectUnknownIdentityKeys(
    record,
    ["version", "digest", "cacheState", "configuration"],
    "execution profile",
  );
  const version = String(record.version || "").trim();
  const digest = String(record.digest || "").trim().toLowerCase();
  const cacheState = String(record.cacheState || "");
  if (
    !version
    || record.configuration === undefined
    || !/^[a-f0-9]{64}$/.test(digest)
    || !["cold", "hot", "mixed", "unknown"].includes(cacheState)
  ) {
    throw new Error(
      "execution profile 必须包含 version、SHA-256 digest 和有效 cacheState。",
    );
  }
  const configuration = jsonRecord(
    record.configuration,
    "execution profile.configuration",
  );
  rejectUnknownIdentityKeys(
    configuration,
    ["machineChains"],
    "execution profile.configuration",
  );
  const machineChainConfigurations =
    normalizeEditorialDevMachineConfigurationEntries(
      configuration.machineChains,
    );
  const machineChainConfigurationsDigest =
    digestEditorialDevMachineConfigurationEntries(
      machineChainConfigurations,
    );
  const measured = digestEvaluationIdentityDocument({
    version,
    cacheState,
    configuration: { machineChains: machineChainConfigurations },
  });
  if (measured !== digest) {
    throw new Error(
      "execution profile digest 与 canonical {version,cacheState,configuration} 不一致。",
    );
  }
  return {
    version,
    digest,
    cacheState: cacheState as EditorialEvaluationExecutionProfile["cacheState"],
    machineChainConfigurations,
    machineChainConfigurationsDigest,
  };
}

type RenderTrustStoreDocument = {
  version: 1;
  keys: Array<{
    keyId: string;
    executor: TrustedRenderExecutorKey["executor"];
    publicKeyPem: string;
  }>;
};

export type LoadedRenderTrustStore = {
  identity: EditorialEvaluationRenderAttestationTrust;
  trustedPublicKeys: TrustedRenderExecutorKey[];
  canonicalDocument: RenderTrustStoreDocument;
};

export function loadRenderTrustStore(value: unknown): LoadedRenderTrustStore {
  const record = jsonRecord(value, "render trust store");
  rejectUnknownIdentityKeys(
    record,
    ["version", "keys"],
    "render trust store",
  );
  if (record.version !== 1 || !Array.isArray(record.keys)) {
    throw new Error("render trust store 必须是含 keys 数组的 v1 对象。");
  }
  if (record.keys.length === 0) {
    throw new Error("render trust store 至少需要一把受信公钥。");
  }
  const observedKeyIds = new Set<string>();
  const observedPublicKeyDigests = new Set<string>();
  const normalized = record.keys.map((raw, index) => {
    const key = jsonRecord(raw, `render trust store.keys[${index}]`);
    rejectUnknownIdentityKeys(
      key,
      ["keyId", "executor", "publicKeyPem"],
      `render trust store.keys[${index}]`,
    );
    const keyId = String(key.keyId || "");
    if (
      !/^[A-Za-z0-9][A-Za-z0-9._:@/-]{0,255}$/.test(keyId)
      || observedKeyIds.has(keyId)
    ) {
      throw new Error(
        `render trust store.keys[${index}].keyId 无效或重复。`,
      );
    }
    const executor = jsonRecord(
      key.executor,
      `render trust store.keys[${index}].executor`,
    );
    rejectUnknownIdentityKeys(
      executor,
      [
        "executorId",
        "executorVersion",
        "buildSha256",
        "configurationSha256",
      ],
      `render trust store.keys[${index}].executor`,
    );
    const normalizedExecutor = {
      executorId: String(executor.executorId || ""),
      executorVersion: String(executor.executorVersion || ""),
      buildSha256: String(executor.buildSha256 || ""),
      configurationSha256: String(executor.configurationSha256 || ""),
    };
    if (
      !/^[A-Za-z0-9][A-Za-z0-9._:@/-]{0,255}$/.test(
        normalizedExecutor.executorId,
      )
      || !normalizedExecutor.executorVersion
      || normalizedExecutor.executorVersion
        !== normalizedExecutor.executorVersion.trim()
      || !/^[a-f0-9]{64}$/.test(normalizedExecutor.buildSha256)
      || !/^[a-f0-9]{64}$/.test(
        normalizedExecutor.configurationSha256,
      )
    ) {
      throw new Error(
        `render trust store.keys[${index}].executor 无效。`,
      );
    }
    const publicKeyPem = String(key.publicKeyPem || "");
    if (!publicKeyPem || /PRIVATE KEY/.test(publicKeyPem)) {
      throw new Error(
        `render trust store.keys[${index}] 必须提供 Ed25519 public key PEM，不能提供私钥。`,
      );
    }
    let publicKey;
    try {
      publicKey = createPublicKey(publicKeyPem);
    } catch (error) {
      throw new Error(
        `render trust store.keys[${index}] 公钥无法加载：${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
    if (
      publicKey.type !== "public"
      || publicKey.asymmetricKeyType !== "ed25519"
    ) {
      throw new Error(
        `render trust store.keys[${index}] 不是 Ed25519 public key。`,
      );
    }
    const normalizedPublicKeyPem = publicKey.export({
      type: "spki",
      format: "pem",
    }).toString();
    const publicKeyDigest = createHash("sha256")
      .update(publicKey.export({ type: "spki", format: "der" }))
      .digest("hex");
    if (observedPublicKeyDigests.has(publicKeyDigest)) {
      throw new Error(
        `render trust store.keys[${index}] 重复授权了同一公钥。`,
      );
    }
    observedKeyIds.add(keyId);
    observedPublicKeyDigests.add(publicKeyDigest);
    return {
      keyId,
      executor: normalizedExecutor,
      publicKey: normalizedPublicKeyPem,
    } satisfies TrustedRenderExecutorKey;
  }).sort((left, right) => left.keyId.localeCompare(right.keyId));
  const identityPayload = {
    version: 1 as const,
    keys: normalized.map((key) => ({
      keyId: key.keyId,
      executor: key.executor,
      publicKeyPem: key.publicKey,
    })),
  };
  return {
    identity: {
      digest: digestEvaluationIdentityDocument(identityPayload),
      trustedKeyCount: normalized.length,
    },
    trustedPublicKeys: normalized,
    canonicalDocument: identityPayload,
  };
}

type HumanReviewTrustStoreDocument = {
  version: 1;
  keys: Array<{
    keyId: string;
    role: "trusted_coordinator" | "reviewer";
    reviewerId?: string;
    publicKeyPem: string;
    validFrom: string;
    validUntil: string;
    revoked: false;
  }>;
};

export type LoadedHumanReviewTrustStore = {
  identity: EditorialEvaluationHumanReviewTrust;
  trustedKeys: TrustedHumanReviewKey[];
  canonicalDocument: HumanReviewTrustStoreDocument;
};

export function loadHumanReviewTrustStore(
  value: unknown,
  evaluatedAt = new Date(),
): LoadedHumanReviewTrustStore {
  const record = jsonRecord(value, "human review trust store");
  rejectUnknownIdentityKeys(
    record,
    ["version", "keys"],
    "human review trust store",
  );
  if (record.version !== 1 || !Array.isArray(record.keys)) {
    throw new Error(
      "human review trust store 必须是含 keys 数组的 v1 对象。",
    );
  }
  if (record.keys.length === 0) {
    throw new Error(
      "human review trust store 至少需要一把 coordinator 与一把 reviewer 公钥。",
    );
  }
  const evaluatedAtMs = evaluatedAt.getTime();
  if (!Number.isFinite(evaluatedAtMs)) {
    throw new Error("human review trust store 评估时间无效。");
  }
  const observedKeyIds = new Set<string>();
  const observedPublicKeyDigests = new Set<string>();
  const normalized = record.keys.map((raw, index) => {
    const key = jsonRecord(
      raw,
      `human review trust store.keys[${index}]`,
    );
    rejectUnknownIdentityKeys(
      key,
      [
        "keyId",
        "role",
        "reviewerId",
        "publicKeyPem",
        "validFrom",
        "validUntil",
        "revoked",
      ],
      `human review trust store.keys[${index}]`,
    );
    const keyId = String(key.keyId || "");
    const role = String(key.role || "");
    const reviewerId = key.reviewerId === undefined
      ? undefined
      : String(key.reviewerId);
    const validFrom = String(key.validFrom || "");
    const validUntil = String(key.validUntil || "");
    const validFromMs = Date.parse(validFrom);
    const validUntilMs = Date.parse(validUntil);
    const canonicalTimestamp = (rawValue: string, milliseconds: number) =>
      Number.isFinite(milliseconds)
      && new Date(milliseconds).toISOString() === rawValue;
    if (
      !/^[A-Za-z0-9][A-Za-z0-9._:@/-]{0,255}$/.test(keyId)
      || observedKeyIds.has(keyId)
      || !["trusted_coordinator", "reviewer"].includes(role)
      || (
        role === "reviewer"
        && !/^[A-Za-z0-9][A-Za-z0-9._:@/-]{0,255}$/.test(
          reviewerId || "",
        )
      )
      || (role === "trusted_coordinator" && reviewerId !== undefined)
      || !canonicalTimestamp(validFrom, validFromMs)
      || !canonicalTimestamp(validUntil, validUntilMs)
      || validUntilMs <= validFromMs
      || key.revoked !== false
    ) {
      throw new Error(
        `human review trust store.keys[${index}] 身份、有效期或撤销状态无效。`,
      );
    }
    if (evaluatedAtMs < validFromMs || evaluatedAtMs > validUntilMs) {
      throw new Error(
        `human review trust store.keys[${index}] 在当前评测时间不生效。`,
      );
    }
    const publicKeyPem = String(key.publicKeyPem || "");
    if (!publicKeyPem || /PRIVATE KEY/.test(publicKeyPem)) {
      throw new Error(
        `human review trust store.keys[${index}] 必须提供 Ed25519 public key PEM，不能提供私钥。`,
      );
    }
    let publicKey;
    try {
      publicKey = createPublicKey(publicKeyPem);
    } catch (error) {
      throw new Error(
        `human review trust store.keys[${index}] 公钥无法加载：${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
    if (
      publicKey.type !== "public"
      || publicKey.asymmetricKeyType !== "ed25519"
    ) {
      throw new Error(
        `human review trust store.keys[${index}] 不是 Ed25519 public key。`,
      );
    }
    const normalizedPublicKeyPem = publicKey.export({
      type: "spki",
      format: "pem",
    }).toString();
    const publicKeyDigest = createHash("sha256")
      .update(publicKey.export({ type: "spki", format: "der" }))
      .digest("hex");
    if (observedPublicKeyDigests.has(publicKeyDigest)) {
      throw new Error(
        `human review trust store.keys[${index}] 重复或跨角色授权了同一公钥。`,
      );
    }
    observedKeyIds.add(keyId);
    observedPublicKeyDigests.add(publicKeyDigest);
    return {
      keyId,
      role: role as "trusted_coordinator" | "reviewer",
      ...(reviewerId ? { reviewerId } : {}),
      publicKey: normalizedPublicKeyPem,
      publicKeyDigest,
      validFrom,
      validUntil,
      revoked: false as const,
    };
  }).sort((left, right) => left.keyId.localeCompare(right.keyId));
  const trustedCoordinatorKeyCount = normalized.filter(
    (key) => key.role === "trusted_coordinator",
  ).length;
  const trustedReviewerKeyCount = normalized.filter(
    (key) => key.role === "reviewer",
  ).length;
  if (
    trustedCoordinatorKeyCount < 1
    || trustedReviewerKeyCount < 1
  ) {
    throw new Error(
      "human review trust store 必须同时包含 coordinator 与 reviewer 公钥。",
    );
  }
  const canonicalDocument: HumanReviewTrustStoreDocument = {
    version: 1,
    keys: normalized.map((key) => ({
      keyId: key.keyId,
      role: key.role,
      ...(key.reviewerId ? { reviewerId: key.reviewerId } : {}),
      publicKeyPem: key.publicKey,
      validFrom: key.validFrom,
      validUntil: key.validUntil,
      revoked: key.revoked,
    })),
  };
  const identityPayload = {
    version: 1 as const,
    keys: normalized.map((key) => ({
      keyId: key.keyId,
      role: key.role,
      ...(key.reviewerId ? { reviewerId: key.reviewerId } : {}),
      publicKeyDigest: key.publicKeyDigest,
      publicKeyPem: key.publicKey,
      validFrom: key.validFrom,
      validUntil: key.validUntil,
      revoked: key.revoked,
    })),
  };
  return {
    identity: {
      digest: digestEvaluationIdentityDocument(identityPayload),
      trustedCoordinatorKeyCount,
      trustedReviewerKeyCount,
    },
    trustedKeys: normalized.map((key) => key.role === "reviewer"
      ? {
        keyId: key.keyId,
        role: key.role,
        reviewerId: key.reviewerId!,
        publicKey: key.publicKey,
      }
      : {
        keyId: key.keyId,
        role: key.role,
        publicKey: key.publicKey,
      }),
    canonicalDocument,
  };
}

function requiredRunAvailability<T>(
  value: EditorialEvaluationAvailability<T>,
  label: string,
): T {
  if (!value || value.status !== "available") {
    throw new Error(
      `${label} unavailable: ${
        value && "reason" in value ? value.reason : "missing value"
      }`,
    );
  }
  return value.value;
}

function sameOperatorIdentity(
  left: EditorialOperatorDeclaredModelIdentity,
  right: EditorialOperatorDeclaredModelIdentity,
): boolean {
  return left.provider === right.provider
    && left.model === right.model
    && left.revision === right.revision;
}

function sameRenderExecutorIdentity(
  left: TrustedRenderExecutorKey["executor"],
  right: TrustedRenderExecutorKey["executor"],
): boolean {
  return left.executorId === right.executorId
    && left.executorVersion === right.executorVersion
    && left.buildSha256 === right.buildSha256
    && left.configurationSha256 === right.configurationSha256;
}

type EditorialDevExecutorAssemblyInput = {
  preflight: EditorialDevMachineCoordinatorPreflight;
  datasetId: string;
  editorialCase: EditorialCase;
  evidenceBundle: EditorialEvidenceBundle;
  mediaProbes: readonly VlogEvaluationMediaProbe[];
  modelRuntime: Readonly<EditorialLocalJsonRuntimeDescriptor>;
  renderRuntime: Readonly<EditorialLocalRenderRuntimeDescriptor>;
  renderTrustStore: LoadedRenderTrustStore;
  jsonAdapter: EditorialDevExecutorInput["jsonAdapter"];
  renderer: EditorialDevExecutorInput["renderer"];
  signal?: AbortSignal;
};

/**
 * Revalidates measured media against the exact source identities frozen into
 * one coordinator-selected Dev run. Formal execution invokes this both while
 * assembling the executor and from the local runtime's first-acquire barrier.
 */
export function assertEditorialDevMediaBarrier(
  preflight: EditorialDevMachineCoordinatorPreflight,
  mediaProbes: readonly VlogEvaluationMediaProbe[],
): {
  contentBindings: Record<string, string>;
  sourceBindings: Record<string, string>;
  sourceIdentities: Record<string, EditorialEvaluationRenderSourceIdentity>;
  mediaDurationsUs: Record<string, number>;
  mediaSources: Record<string, EditorialDevMediaSource>;
} {
  const { target } = preflight;
  if (target.split !== "dev") {
    throw new Error("media barrier only accepts a coordinator-selected Dev run.");
  }
  const contentBindings = requiredRunAvailability(
    target.mediaContentBindings,
    "target.mediaContentBindings",
  );
  const sourceBindings = requiredRunAvailability(
    target.mediaSourceBindings,
    "target.mediaSourceBindings",
  );
  const sourceIdentities = requiredRunAvailability(
    target.renderSourceIdentities,
    "target.renderSourceIdentities",
  );
  const mediaDurationsUs = requiredRunAvailability(
    target.mediaDurationsUs,
    "target.mediaDurationsUs",
  );
  const probeByKey = new Map<string, VlogEvaluationMediaProbe>();
  for (const probe of mediaProbes) {
    if (probeByKey.has(probe.materialKey)) {
      throw new Error(
        `material ${probe.materialKey} has duplicate media probes.`,
      );
    }
    probeByKey.set(probe.materialKey, probe);
  }
  const mediaSources: Record<string, EditorialDevMediaSource> = {};
  for (const materialKey of target.materialKeys) {
    const probe = probeByKey.get(materialKey);
    const sourceIdentity = sourceIdentities[materialKey];
    const durationUs = mediaDurationsUs[materialKey];
    if (
      !probe
      || !probe.exists
      || probe.error
      || !path.isAbsolute(probe.absolutePath)
      || !sourceIdentity
      || !Number.isSafeInteger(sourceIdentity.bytes)
      || sourceIdentity.bytes <= 0
      || !Number.isSafeInteger(durationUs)
      || durationUs <= 0
      || probe.sizeBytes !== sourceIdentity.bytes
      || String(probe.sha256 || "").toLowerCase()
        !== contentBindings[materialKey]
      || editorialMediaProbeAttestationDigest(probe)
        !== sourceIdentity.ffprobeDigestSha256
      || editorialMaterialSourceBindingDigest(
        materialKey,
        probe.absolutePath,
      ) !== sourceBindings[materialKey]
    ) {
      throw new Error(
        `material ${materialKey} no longer matches its pinned media identity.`,
      );
    }
    mediaSources[materialKey] = {
      sourcePath: probe.absolutePath,
      mediaSha256: contentBindings[materialKey],
      bytes: sourceIdentity.bytes,
      durationUs,
      ffprobeDigestSha256: sourceIdentity.ffprobeDigestSha256,
    };
  }
  return {
    contentBindings,
    sourceBindings,
    sourceIdentities,
    mediaDurationsUs,
    mediaSources,
  };
}

/**
 * Assembles one executor input entirely from already-pinned plan/runtime
 * identities. The executor and publisher repeat the semantic checks; this
 * boundary prevents an obviously drifted runtime from being initialized.
 */
export function assembleEditorialDevExecutorInput(
  input: EditorialDevExecutorAssemblyInput,
): EditorialDevExecutorInput {
  const { target } = input.preflight;
  if (
    target.split !== "dev"
    || input.editorialCase.id !== target.caseId
    || input.editorialCase.split !== "dev"
    || digestEditorialCases(input.editorialCase) !== target.caseDigest
  ) {
    throw new Error(
      "selected editorial case does not exactly match the pinned Dev run.",
    );
  }
  const evidenceBundleDigest = requiredRunAvailability(
    target.evidenceBundleDigest,
    "target.evidenceBundleDigest",
  );
  const {
    contentBindings,
    sourceBindings,
    mediaSources,
  } = assertEditorialDevMediaBarrier(
    input.preflight,
    input.mediaProbes,
  );
  if (
    input.evidenceBundle.digest !== evidenceBundleDigest
    || input.evidenceBundle.datasetId !== input.datasetId
    || input.evidenceBundle.caseId !== input.editorialCase.id
    || input.evidenceBundle.caseDigest !== target.caseDigest
    || digestEditorialCases(input.evidenceBundle.materialContentBindings)
      !== digestEditorialCases(contentBindings)
  ) {
    throw new Error(
      "evidence bundle identity does not match the pinned Dev run.",
    );
  }
  const machineConfiguration = normalizeEditorialDevMachineConfiguration(
    requiredRunAvailability(
      target.machineChainConfiguration,
      "target.machineChainConfiguration",
    ),
  );
  const curatorIdentity = input.modelRuntime.stages.curator.identity;
  const plannerIdentity = input.modelRuntime.stages.planner.identity;
  const criticIdentity = createEditScriptCriticExecutionIdentity(
    input.modelRuntime.stages.critic.identity,
  );
  if (
    digestEditorialCases(curatorIdentity)
      !== requiredRunAvailability(
        target.curatorIdentityDigest,
        "target.curatorIdentityDigest",
      )
    || digestEditorialCases(plannerIdentity)
      !== requiredRunAvailability(
        target.plannerIdentityDigest,
        "target.plannerIdentityDigest",
      )
    || criticIdentity.digest
      !== requiredRunAvailability(
        target.criticIdentityDigest,
        "target.criticIdentityDigest",
      )
  ) {
    throw new Error(
      "local model runtime identities do not match the pinned RunPlan.",
    );
  }
  if (
    !sameRenderExecutorIdentity(
      input.renderRuntime.executorIdentity,
      machineConfiguration.render.executor,
    )
  ) {
    throw new Error(
      "local render runtime executor does not match the machine configuration.",
    );
  }
  const renderTrustStoreDigest = requiredRunAvailability(
    target.renderTrustStoreDigest,
    "target.renderTrustStoreDigest",
  );
  if (renderTrustStoreDigest !== input.renderTrustStore.identity.digest) {
    throw new Error(
      "render trust store does not match the pinned RunPlan.",
    );
  }
  return {
    runId: target.runId,
    seed: target.seed,
    case: input.editorialCase,
    expectedCaseDigestSha256: target.caseDigest,
    datasetId: input.datasetId,
    evidenceBundle: input.evidenceBundle,
    expectedEvidenceBundleDigestSha256: evidenceBundleDigest,
    expectedMaterialContentBindings: { ...contentBindings },
    expectedMediaSourceBindings: { ...sourceBindings },
    mediaSources,
    goal: machineConfiguration.goal,
    targetDurationUs: machineConfiguration.targetDurationUs,
    canvas: { ...machineConfiguration.canvas },
    planId: machineConfiguration.planId,
    sessionId: machineConfiguration.sessionId,
    generatedAt: machineConfiguration.generatedAt,
    curatorAssessedAt: machineConfiguration.curatorAssessedAt,
    criticCreatedAt: machineConfiguration.criticCreatedAt,
    minimumUsefulContentRecall:
      machineConfiguration.minimumUsefulContentRecall,
    methodologyIds: [...machineConfiguration.methodologyIds],
    curatorModel: { ...curatorIdentity },
    plannerModel: { ...plannerIdentity },
    criticIdentity,
    sampling: structuredClone(machineConfiguration.sampling),
    render: {
      quality: machineConfiguration.render.quality,
      subtitleMode: machineConfiguration.render.subtitleMode,
      requestId: machineConfiguration.render.requestId,
      requestedAt: machineConfiguration.render.requestedAt,
      executor: { ...machineConfiguration.render.executor },
      trustedPublicKeys: input.renderTrustStore.trustedPublicKeys.map(
        (key) => ({
          keyId: key.keyId,
          executor: { ...key.executor },
          publicKey: key.publicKey,
        }),
      ),
      trustStoreDigestSha256: renderTrustStoreDigest,
    },
    jsonAdapter: input.jsonAdapter,
    renderer: input.renderer,
    ...(input.signal ? { signal: input.signal } : {}),
  };
}

export type HardwareCalibrationRuntimeBinding = {
  platform: string;
  arch: string;
  osRelease: string;
  nodeVersion: string;
  cpuModel: string;
  logicalCores: number;
  totalRamBytes: number;
  gpuModel?: string;
  vramBytes?: number;
  clipiqVersion?: string;
  dependencies: Record<string, string>;
  tools: {
    ffmpeg: string;
    ffprobe: string;
  };
};

export function assertHardwareCalibrationRuntimeBinding(
  report: HardwareCalibrationReportV1,
  current: HardwareCalibrationRuntimeBinding,
): void {
  const mismatches: string[] = [];
  const compare = (
    label: string,
    reported: unknown,
    actual: unknown,
  ): void => {
    if (reported !== actual) mismatches.push(label);
  };
  compare("platform", report.environment.platform, current.platform);
  compare("arch", report.environment.arch, current.arch);
  compare("osRelease", report.environment.osRelease, current.osRelease);
  compare("nodeVersion", report.environment.nodeVersion, current.nodeVersion);
  compare(
    "CPU",
    report.hardwareProfile.cpuModel.trim(),
    current.cpuModel.trim(),
  );
  compare(
    "logicalCores",
    report.hardwareProfile.logicalCores,
    current.logicalCores,
  );
  const reportedRam = Number(report.hardwareProfile.totalRamBytes);
  if (
    !Number.isFinite(reportedRam)
    || current.totalRamBytes <= 0
    || Math.abs(reportedRam - current.totalRamBytes) / current.totalRamBytes
      > 0.05
  ) {
    mismatches.push("RAM");
  }
  if (
    report.hardwareProfile.gpuModel !== undefined
    || current.gpuModel !== undefined
  ) {
    compare(
      "GPU",
      report.hardwareProfile.gpuModel?.trim(),
      current.gpuModel?.trim(),
    );
  }
  if (
    report.hardwareProfile.vramBytes !== undefined
    || current.vramBytes !== undefined
  ) {
    const reportedVram = Number(report.hardwareProfile.vramBytes);
    const currentVram = Number(current.vramBytes);
    if (
      !Number.isFinite(reportedVram)
      || !Number.isFinite(currentVram)
      || currentVram <= 0
      || Math.abs(reportedVram - currentVram) / currentVram > 0.05
    ) {
      mismatches.push("VRAM");
    }
  }
  if (
    report.environment.clipiqVersion !== undefined
    || current.clipiqVersion !== undefined
  ) {
    compare(
      "clipiqVersion",
      report.environment.clipiqVersion,
      current.clipiqVersion,
    );
  }
  for (const name of CALIBRATION_RUNTIME_DEPENDENCIES) {
    const reported = report.environment.dependencies[name];
    const actual = current.dependencies[name];
    if (!reported || !actual || reported !== actual) {
      mismatches.push(`dependency:${name}`);
    }
  }
  compare(
    "tool:ffmpeg",
    report.environment.tools.ffmpeg,
    current.tools.ffmpeg,
  );
  compare(
    "tool:ffprobe",
    report.environment.tools.ffprobe,
    current.tools.ffprobe,
  );
  if (mismatches.length > 0) {
    throw new Error(
      `hardware calibration 与当前运行环境不一致：${mismatches.join(", ")}。`,
    );
  }
}

function loadHardwareEnvironment(
  value: unknown,
  currentDependencies: Record<string, EditorialEvaluationDependency>,
): Partial<EditorialEvaluationEnvironment> {
  const validation = validateHardwareCalibrationReport(value, {
    requireBaselineEligible: true,
  });
  if (!validation.valid) {
    throw new Error(
      `hardware calibration 无效：${validation.errors.join("；")}`,
    );
  }
  const report = value as HardwareCalibrationReportV1;
  const digest = String(report.reportDigestSha256 || "").toLowerCase();
  if (!/^[a-f0-9]{64}$/.test(digest)) {
    throw new Error("hardware calibration 缺少已验证 reportDigestSha256。");
  }
  const currentCpu = cpus();
  const currentGpu = currentGpuBinding();
  assertHardwareCalibrationRuntimeBinding(report, {
    platform: process.platform,
    arch: process.arch,
    osRelease: release(),
    nodeVersion: process.version,
    cpuModel: currentCpu[0]?.model.trim() || "unknown",
    logicalCores: currentCpu.length,
    totalRamBytes: totalmem(),
    ...currentGpu,
    clipiqVersion: currentDependencies.clipiq?.version,
    dependencies: Object.fromEntries(
      CALIBRATION_RUNTIME_DEPENDENCIES.map((name) => [
        name,
        currentDependencies[name]?.version,
      ]),
    ) as Record<string, string>,
    tools: {
      ffmpeg: toolVersionLine(ffmpegExecutable(), "FFmpeg"),
      ffprobe: toolVersionLine(ffprobeExecutable(), "FFprobe"),
    },
  });
  const storageClass = report.mediaWorkload?.storageClass || "unknown";
  return {
    calibratedHardwareProfile: {
      status: "available",
      value: {
        profileId: `hardware-${digest.slice(0, 16)}`,
        digest,
        baselineEligible: true,
      },
    },
    storageProfile: {
      status: "available",
      value: {
        storageClass,
        profileId: `storage-${digest.slice(0, 16)}`,
      },
    },
    ...(report.hardwareProfile.gpuModel
      ? {
        gpuProfile: {
          status: "available" as const,
          value: {
            name: report.hardwareProfile.gpuModel,
            ...(report.hardwareProfile.vramBytes
              ? { vramBytes: report.hardwareProfile.vramBytes }
              : {}),
          },
        },
      }
      : {}),
  };
}

function assertHardwareMatchesSelectedMedia(
  hardwareValue: unknown,
  datasetValue: unknown,
  materialKeys: ReadonlySet<string>,
  executionProfile:
    | EditorialEvaluationExecutionProfile
    | undefined,
): void {
  const report = hardwareValue as HardwareCalibrationReportV1;
  if (
    executionProfile
    && report.cacheState !== executionProfile.cacheState
  ) {
    throw new Error(
      `execution profile cacheState=${executionProfile.cacheState} `
      + `与 hardware calibration cacheState=${report.cacheState} 不一致。`,
    );
  }
  const dataset = datasetValue as VlogEvaluationDatasetManifest;
  const selectedStorageClasses = new Set(
    (Array.isArray(dataset?.materials) ? dataset.materials : [])
      .filter((material) => materialKeys.has(String(material?.key || "")))
      .map((material) => material.workload?.storageClass || "unknown"),
  );
  const calibratedStorageClass =
    report.mediaWorkload?.storageClass || "unknown";
  if (
    selectedStorageClasses.size !== 1
    || selectedStorageClasses.has("unknown")
    || !selectedStorageClasses.has(calibratedStorageClass)
  ) {
    throw new Error(
      "hardware calibration storageClass 与所选素材 workload.storageClass 不一致。",
    );
  }
}

function safeRelativePath(value: unknown): value is string {
  if (
    typeof value !== "string"
    || !value
    || value.includes("\0")
    || value.includes(":")
    || path.posix.isAbsolute(value)
    || path.win32.isAbsolute(value)
  ) {
    return false;
  }
  return !value.split(/[\\/]/).some((part) =>
    part === "" || part === "." || part === "..");
}

async function sha256File(filePath: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = createHash("sha256");
    const input = createReadStream(filePath);
    input.on("data", (chunk) => hash.update(chunk));
    input.once("error", reject);
    input.once("end", () => resolve(hash.digest("hex")));
  });
}

const MAX_JSON_ARTIFACT_BYTES = 64 * 1024 * 1024;
const ARTIFACT_COPY_BUFFER_BYTES = 1024 * 1024;
const ARTIFACT_TEMP_PREFIX = "clipiq-artifact-verify-";

type ArtifactNodeIdentity = {
  dev: bigint;
  ino: bigint;
};

type ArtifactFileIdentity = ArtifactNodeIdentity & {
  size: bigint;
  mode: bigint;
  mtimeNs: bigint;
  ctimeNs: bigint;
};

type PinnedArtifactDirectory = ArtifactNodeIdentity & {
  absolutePath: string;
  realPath: string;
  mode: bigint;
};

type PinnedArtifactRoot = PinnedArtifactDirectory & {
  requestedPath: string;
};

type PinnedFormalDirectory = Readonly<{
  requestedPath: string;
  realPath: string;
  dev: bigint;
  ino: bigint;
  mode: bigint;
}>;

const FORMAL_REPORT_OUTPUT_CAPABILITY = Symbol(
  "formal-report-output-capability",
);

export type FormalReportOutputParentCapability = Readonly<{
  requestedOutputPath: string;
  requestedParentPath: string;
  realParentPath: string;
  realOutputPath: string;
  fileName: string;
  dev: bigint;
  ino: bigint;
  mode: bigint;
  controlledRoots: readonly PinnedFormalDirectory[];
  [FORMAL_REPORT_OUTPUT_CAPABILITY]: true;
}>;

export type FormalExecutionPathIsolation = Readonly<{
  artifactRootRealPath: string;
  artifactRoot: PinnedArtifactRoot;
  forbiddenPrivateKeyRoots: readonly string[];
  controlledRoots: readonly PinnedFormalDirectory[];
  reportOutput?: FormalReportOutputParentCapability;
}>;

type OwnedProxySnapshot = {
  directory: PinnedArtifactDirectory;
  absolutePath: string;
  fileIdentity: ArtifactFileIdentity;
};

type PinnedArtifactSnapshot = {
  kind: string;
  relativePath: string;
  absolutePath: string;
  realPath: string;
  handle: FileHandle;
  fileIdentity: ArtifactFileIdentity;
  parentDirectories: PinnedArtifactDirectory[];
  bytes: number;
  sha256: string;
  snapshot:
    | { type: "json"; value: unknown }
    | { type: "proxy"; file: OwnedProxySnapshot }
    | { type: "opaque" };
};

export type EditorialArtifactVerificationPhase = {
  phase: "opened" | "snapshotted";
  kind: string;
  relativePath: string;
  absolutePath: string;
};

type EditorialArtifactVerificationHook = (
  event: EditorialArtifactVerificationPhase,
) => void | Promise<void>;

function nodeIdentity(
  metadata: { dev: bigint; ino: bigint },
): ArtifactNodeIdentity {
  return {
    dev: metadata.dev,
    ino: metadata.ino,
  };
}

function fileIdentity(
  metadata: {
    dev: bigint;
    ino: bigint;
    size: bigint;
    mode: bigint;
    mtimeNs: bigint;
    ctimeNs: bigint;
  },
): ArtifactFileIdentity {
  return {
    ...nodeIdentity(metadata),
    size: metadata.size,
    mode: metadata.mode,
    mtimeNs: metadata.mtimeNs,
    ctimeNs: metadata.ctimeNs,
  };
}

function sameNodeIdentity(
  left: ArtifactNodeIdentity,
  right: ArtifactNodeIdentity,
): boolean {
  return left.dev === right.dev && left.ino === right.ino;
}

function sameFileIdentity(
  left: ArtifactFileIdentity,
  right: ArtifactFileIdentity,
): boolean {
  return sameNodeIdentity(left, right)
    && left.size === right.size
    && left.mode === right.mode
    && left.mtimeNs === right.mtimeNs
    && left.ctimeNs === right.ctimeNs;
}

function sameResolvedPath(left: string, right: string): boolean {
  return path.relative(left, right) === ""
    && path.relative(right, left) === "";
}

function pathIsWithin(rootPath: string, candidatePath: string): boolean {
  const relative = path.relative(rootPath, candidatePath);
  return relative === ""
    || (
      relative !== ".."
      && !relative.startsWith(`..${path.sep}`)
      && !path.isAbsolute(relative)
  );
}

function pathsOverlap(left: string, right: string): boolean {
  return pathIsWithin(left, right) || pathIsWithin(right, left);
}

function sameFormalDirectory(
  left: PinnedFormalDirectory,
  right: PinnedFormalDirectory,
): boolean {
  return sameResolvedPath(left.requestedPath, right.requestedPath)
    && sameResolvedPath(left.realPath, right.realPath)
    && left.dev === right.dev
    && left.ino === right.ino
    && left.mode === right.mode;
}

async function pinFormalDirectory(
  requestedPath: string,
  label: string,
): Promise<PinnedFormalDirectory> {
  const absolutePath = path.resolve(requestedPath);
  const before = await lstat(absolutePath, { bigint: true });
  if (!before.isDirectory() || before.isSymbolicLink()) {
    throw new Error(`${label} 必须是无符号链接的普通目录。`);
  }
  const firstRealPath = await realpath(absolutePath);
  const resolved = await lstat(firstRealPath, { bigint: true });
  const after = await lstat(absolutePath, { bigint: true });
  const secondRealPath = await realpath(absolutePath);
  if (
    !resolved.isDirectory()
    || resolved.isSymbolicLink()
    || !after.isDirectory()
    || after.isSymbolicLink()
    || before.dev !== resolved.dev
    || before.ino !== resolved.ino
    || before.mode !== resolved.mode
    || before.dev !== after.dev
    || before.ino !== after.ino
    || before.mode !== after.mode
    || !sameResolvedPath(firstRealPath, secondRealPath)
  ) {
    throw new Error(`${label} 在身份钉住期间被替换。`);
  }
  return Object.freeze({
    requestedPath: absolutePath,
    realPath: firstRealPath,
    dev: resolved.dev,
    ino: resolved.ino,
    mode: resolved.mode,
  });
}

async function assertFormalDirectoryStable(
  pinned: PinnedFormalDirectory,
  label: string,
): Promise<void> {
  const current = await pinFormalDirectory(pinned.requestedPath, label);
  if (!sameFormalDirectory(pinned, current)) {
    throw new Error(`${label} 的路径或目录身份已改变。`);
  }
  const realCurrent = await pinFormalDirectory(
    pinned.realPath,
    `${label} realpath`,
  );
  if (
    !sameResolvedPath(realCurrent.realPath, pinned.realPath)
    || realCurrent.dev !== pinned.dev
    || realCurrent.ino !== pinned.ino
    || realCurrent.mode !== pinned.mode
  ) {
    throw new Error(`${label} 的真实目录身份已改变。`);
  }
}

function assertControlledRootIsolation(
  controlledRoots: readonly PinnedFormalDirectory[],
): void {
  for (let left = 0; left < controlledRoots.length; left += 1) {
    for (
      let right = left + 1;
      right < controlledRoots.length;
      right += 1
    ) {
      if (
        pathsOverlap(
          controlledRoots[left].realPath,
          controlledRoots[right].realPath,
        )
        || (
          controlledRoots[left].dev === controlledRoots[right].dev
          && controlledRoots[left].ino === controlledRoots[right].ino
        )
      ) {
        throw new Error(
          "formal execution 的 repo、artifact、output、cache 与 ledger roots 必须两两分离。",
        );
      }
    }
  }
}

async function assertControlledRootsStable(
  controlledRoots: readonly PinnedFormalDirectory[],
): Promise<void> {
  for (const root of controlledRoots) {
    await assertFormalDirectoryStable(root, "formal controlled root");
  }
  assertControlledRootIsolation(controlledRoots);
}

function assertOutputOutsideControlledRoots(
  outputPath: string,
  controlledRoots: readonly PinnedFormalDirectory[],
): void {
  if (
    controlledRoots.some((root) =>
      pathIsWithin(root.realPath, outputPath))
  ) {
    throw new Error(
      "formal execution report 必须写入 repo 与所有受控执行 roots 之外。",
    );
  }
}

async function pinFormalReportOutputParentFromRoots(
  outputPath: string,
  controlledRoots: readonly PinnedFormalDirectory[],
): Promise<FormalReportOutputParentCapability> {
  if (
    !path.isAbsolute(outputPath)
    || path.resolve(outputPath) !== outputPath
    || path.normalize(outputPath) !== outputPath
    || outputPath === path.parse(outputPath).root
  ) {
    throw new Error("formal execution report path 必须是规范绝对文件路径。");
  }
  const requestedParentPath = path.dirname(outputPath);
  const fileName = path.basename(outputPath);
  if (!fileName || fileName === "." || fileName === "..") {
    throw new Error("formal execution report path 缺少安全文件名。");
  }
  const parent = await pinFormalDirectory(
    requestedParentPath,
    "formal report output parent",
  );
  const realOutputPath = path.join(parent.realPath, fileName);
  assertOutputOutsideControlledRoots(realOutputPath, controlledRoots);
  const existing = await lstat(realOutputPath).catch(
    (error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return undefined;
      throw error;
    },
  );
  if (existing) {
    throw Object.assign(
      new Error(`输出文件已存在，拒绝在执行后覆盖：${outputPath}`),
      { code: "EEXIST" },
    );
  }
  await assertFormalDirectoryStable(
    parent,
    "formal report output parent",
  );
  return Object.freeze({
    requestedOutputPath: outputPath,
    requestedParentPath: parent.requestedPath,
    realParentPath: parent.realPath,
    realOutputPath,
    fileName,
    dev: parent.dev,
    ino: parent.ino,
    mode: parent.mode,
    controlledRoots,
    [FORMAL_REPORT_OUTPUT_CAPABILITY]: true as const,
  });
}

export async function pinFormalReportOutputParent(
  outputPath: string,
  controlledRootPaths: readonly string[],
): Promise<FormalReportOutputParentCapability> {
  const controlledRoots: PinnedFormalDirectory[] = [];
  for (const rootPath of controlledRootPaths) {
    controlledRoots.push(await pinFormalDirectory(
      rootPath,
      "formal controlled root",
    ));
  }
  const frozenRoots = Object.freeze(controlledRoots);
  await assertControlledRootsStable(frozenRoots);
  return pinFormalReportOutputParentFromRoots(outputPath, frozenRoots);
}

async function assertFormalReportOutputParentStable(
  capability: FormalReportOutputParentCapability,
  requireOutputAbsent: boolean,
): Promise<void> {
  if (
    !capability
    || capability[FORMAL_REPORT_OUTPUT_CAPABILITY] !== true
  ) {
    throw new Error("formal report output parent capability 无效。");
  }
  await assertControlledRootsStable(capability.controlledRoots);
  const parent: PinnedFormalDirectory = {
    requestedPath: capability.requestedParentPath,
    realPath: capability.realParentPath,
    dev: capability.dev,
    ino: capability.ino,
    mode: capability.mode,
  };
  await assertFormalDirectoryStable(
    parent,
    "formal report output parent",
  );
  const currentRealOutputPath = path.join(
    capability.realParentPath,
    capability.fileName,
  );
  if (
    !sameResolvedPath(
      currentRealOutputPath,
      capability.realOutputPath,
    )
  ) {
    throw new Error("formal report pinned real output path 已改变。");
  }
  assertOutputOutsideControlledRoots(
    capability.realOutputPath,
    capability.controlledRoots,
  );
  if (requireOutputAbsent) {
    const existing = await lstat(capability.realOutputPath).catch(
      (error: NodeJS.ErrnoException) => {
        if (error.code === "ENOENT") return undefined;
        throw error;
      },
    );
    if (existing) {
      throw Object.assign(
        new Error(
          `输出文件已存在，拒绝覆盖：${capability.requestedOutputPath}`,
        ),
        { code: "EEXIST" },
      );
    }
  }
}

export async function assertFormalExecutionPathIsolation(input: {
  artifactRoot: string;
  renderRuntime: EditorialLocalRenderRuntimeDescriptor;
  outputPath?: string;
}): Promise<FormalExecutionPathIsolation> {
  const artifactRoot = await pinArtifactRoot(input.artifactRoot);
  await assertPinnedRootStable(artifactRoot);
  await assertEditorialLocalRenderRuntimeEnvironment(input.renderRuntime);
  const controlledRoots = Object.freeze([
    await pinFormalDirectory(repoRoot, "repository root"),
    Object.freeze({
      requestedPath: artifactRoot.requestedPath,
      realPath: artifactRoot.realPath,
      dev: artifactRoot.dev,
      ino: artifactRoot.ino,
      mode: artifactRoot.mode,
    }),
    await pinFormalDirectory(
      input.renderRuntime.outputRoot,
      "render outputRoot",
    ),
    await pinFormalDirectory(
      input.renderRuntime.cacheRoot,
      "render cacheRoot",
    ),
    await pinFormalDirectory(
      input.renderRuntime.ledgerRoot,
      "render ledgerRoot",
    ),
  ]);
  await assertControlledRootsStable(controlledRoots);
  const reportOutput = input.outputPath
    ? await pinFormalReportOutputParentFromRoots(
      input.outputPath,
      controlledRoots,
    )
    : undefined;
  await assertPinnedRootStable(artifactRoot);
  const isolation = Object.freeze({
    artifactRootRealPath: artifactRoot.realPath,
    artifactRoot,
    forbiddenPrivateKeyRoots: Object.freeze(
      controlledRoots.map((root) => root.realPath),
    ),
    controlledRoots,
    ...(reportOutput ? { reportOutput } : {}),
  });
  await assertFormalExecutionPathIsolationStable(isolation);
  return isolation;
}

export async function assertFormalExecutionPathIsolationStable(
  isolation: FormalExecutionPathIsolation,
): Promise<void> {
  await assertPinnedRootStable(isolation.artifactRoot);
  await assertControlledRootsStable(isolation.controlledRoots);
  if (isolation.reportOutput) {
    await assertFormalReportOutputParentStable(
      isolation.reportOutput,
      true,
    );
  }
}

function assertSafeArtifactByteCount(
  size: bigint,
  relativePath: string,
): number {
  if (size < 0n || size > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new Error(`artifact 大小超出安全整数范围：${relativePath}`);
  }
  return Number(size);
}

async function pinArtifactDirectory(
  absolutePath: string,
  rootRealPath: string,
  label: string,
): Promise<PinnedArtifactDirectory> {
  const before = await lstat(absolutePath, { bigint: true });
  if (!before.isDirectory() || before.isSymbolicLink()) {
    throw new Error(`${label} 必须是无符号链接的普通目录。`);
  }
  const directoryRealPath = await realpath(absolutePath);
  if (!pathIsWithin(rootRealPath, directoryRealPath)) {
    throw new Error(`${label} 越出 artifact root。`);
  }
  const resolved = await lstat(directoryRealPath, { bigint: true });
  if (
    !resolved.isDirectory()
    || resolved.isSymbolicLink()
    || !sameNodeIdentity(nodeIdentity(before), nodeIdentity(resolved))
    || before.mode !== resolved.mode
  ) {
    throw new Error(`${label} 在解析期间被替换。`);
  }
  return {
    absolutePath,
    realPath: directoryRealPath,
    ...nodeIdentity(resolved),
    mode: resolved.mode,
  };
}

async function pinArtifactRoot(rootPath: string): Promise<PinnedArtifactRoot> {
  const requestedPath = path.resolve(rootPath);
  const before = await lstat(requestedPath, { bigint: true });
  if (!before.isDirectory() || before.isSymbolicLink()) {
    throw new Error("artifact root 必须是无符号链接的普通目录。");
  }
  const rootRealPath = await realpath(requestedPath);
  const resolved = await lstat(rootRealPath, { bigint: true });
  if (
    !resolved.isDirectory()
    || resolved.isSymbolicLink()
    || !sameNodeIdentity(nodeIdentity(before), nodeIdentity(resolved))
    || before.mode !== resolved.mode
  ) {
    throw new Error("artifact root 在解析期间被替换。");
  }
  return {
    requestedPath,
    absolutePath: requestedPath,
    realPath: rootRealPath,
    ...nodeIdentity(resolved),
    mode: resolved.mode,
  };
}

async function assertPinnedDirectoryStable(
  pinned: PinnedArtifactDirectory,
  rootRealPath: string,
  label: string,
): Promise<void> {
  const current = await lstat(pinned.absolutePath, { bigint: true });
  if (
    !current.isDirectory()
    || current.isSymbolicLink()
    || !sameNodeIdentity(pinned, nodeIdentity(current))
    || current.mode !== pinned.mode
  ) {
    throw new Error(`${label} 已被替换或变为符号链接。`);
  }
  const currentRealPath = await realpath(pinned.absolutePath);
  if (
    !sameResolvedPath(currentRealPath, pinned.realPath)
    || !pathIsWithin(rootRealPath, currentRealPath)
  ) {
    throw new Error(`${label} 的解析路径已改变或越出 artifact root。`);
  }
}

async function assertPinnedRootStable(
  root: PinnedArtifactRoot,
): Promise<void> {
  await assertPinnedDirectoryStable(root, root.realPath, "artifact root");
  const requestedRealPath = await realpath(root.requestedPath);
  if (!sameResolvedPath(requestedRealPath, root.realPath)) {
    throw new Error("artifact root 的请求路径已被替换。");
  }
}

function noFollowReadFlags(): number {
  const noFollow = (
    fsConstants as typeof fsConstants & { O_NOFOLLOW?: number }
  ).O_NOFOLLOW;
  return fsConstants.O_RDONLY
    | (typeof noFollow === "number" ? noFollow : 0);
}

async function openPinnedArtifact(
  root: PinnedArtifactRoot,
  relativePath: string,
): Promise<{
  absolutePath: string;
  realPath: string;
  handle: FileHandle;
  fileIdentity: ArtifactFileIdentity;
  parentDirectories: PinnedArtifactDirectory[];
}> {
  if (!safeRelativePath(relativePath)) {
    throw new Error(`不安全的相对路径：${relativePath}`);
  }
  await assertPinnedRootStable(root);
  const segments = relativePath.split(/[\\/]/);
  const parentDirectories: PinnedArtifactDirectory[] = [];
  for (let index = 1; index < segments.length; index += 1) {
    const parentPath = path.join(
      root.realPath,
      ...segments.slice(0, index),
    );
    parentDirectories.push(await pinArtifactDirectory(
      parentPath,
      root.realPath,
      `artifact 父目录 ${segments.slice(0, index).join("/")}`,
    ));
  }
  const absolutePath = path.join(root.realPath, ...segments);
  const before = await lstat(absolutePath, { bigint: true });
  if (!before.isFile() || before.isSymbolicLink()) {
    throw new Error(`必须是 artifact root 内的普通文件：${relativePath}`);
  }
  const initialRealPath = await realpath(absolutePath);
  if (!pathIsWithin(root.realPath, initialRealPath)) {
    throw new Error(`路径越出受控根目录：${relativePath}`);
  }
  let handle: FileHandle | undefined;
  try {
    handle = await open(absolutePath, noFollowReadFlags());
    const opened = await handle.stat({ bigint: true });
    if (
      !opened.isFile()
      || !sameFileIdentity(fileIdentity(before), fileIdentity(opened))
    ) {
      throw new Error(`artifact 在打开期间被替换或修改：${relativePath}`);
    }
    const afterOpen = await lstat(absolutePath, { bigint: true });
    const afterOpenRealPath = await realpath(absolutePath);
    if (
      !afterOpen.isFile()
      || afterOpen.isSymbolicLink()
      || !sameFileIdentity(fileIdentity(opened), fileIdentity(afterOpen))
      || !sameResolvedPath(initialRealPath, afterOpenRealPath)
      || !pathIsWithin(root.realPath, afterOpenRealPath)
    ) {
      throw new Error(`artifact 路径在打开期间被替换：${relativePath}`);
    }
    for (const directory of parentDirectories) {
      await assertPinnedDirectoryStable(
        directory,
        root.realPath,
        `artifact 父目录 ${relativePath}`,
      );
    }
    return {
      absolutePath,
      realPath: initialRealPath,
      handle,
      fileIdentity: fileIdentity(opened),
      parentDirectories,
    };
  } catch (error) {
    await handle?.close().catch(() => undefined);
    throw error;
  }
}

async function readPinnedBytes(
  handle: FileHandle,
  bytes: number,
  relativePath: string,
): Promise<Buffer> {
  const result = Buffer.allocUnsafe(bytes);
  let offset = 0;
  while (offset < bytes) {
    const read = await handle.read(
      result,
      offset,
      Math.min(ARTIFACT_COPY_BUFFER_BYTES, bytes - offset),
      offset,
    );
    if (read.bytesRead <= 0) {
      throw new Error(`artifact 在读取期间被截断：${relativePath}`);
    }
    offset += read.bytesRead;
  }
  return result;
}

async function streamPinnedBytes(
  source: FileHandle,
  bytes: number,
  relativePath: string,
  destination?: FileHandle,
): Promise<string> {
  const hash = createHash("sha256");
  const buffer = Buffer.allocUnsafe(
    Math.max(1, Math.min(ARTIFACT_COPY_BUFFER_BYTES, bytes)),
  );
  let offset = 0;
  while (offset < bytes) {
    const read = await source.read(
      buffer,
      0,
      Math.min(buffer.length, bytes - offset),
      offset,
    );
    if (read.bytesRead <= 0) {
      throw new Error(`artifact 在读取期间被截断：${relativePath}`);
    }
    const chunk = buffer.subarray(0, read.bytesRead);
    hash.update(chunk);
    if (destination) {
      let written = 0;
      while (written < chunk.length) {
        const write = await destination.write(
          chunk,
          written,
          chunk.length - written,
          offset + written,
        );
        if (write.bytesWritten <= 0) {
          throw new Error(`proxy 私有快照写入失败：${relativePath}`);
        }
        written += write.bytesWritten;
      }
    }
    offset += read.bytesRead;
  }
  return hash.digest("hex");
}

async function assertOwnedProxySnapshotStable(
  snapshot: OwnedProxySnapshot,
): Promise<void> {
  await assertPinnedDirectoryStable(
    snapshot.directory,
    snapshot.directory.realPath,
    "proxy 私有快照目录",
  );
  const metadata = await lstat(snapshot.absolutePath, { bigint: true });
  const snapshotRealPath = await realpath(snapshot.absolutePath);
  if (
    !metadata.isFile()
    || metadata.isSymbolicLink()
    || !sameFileIdentity(snapshot.fileIdentity, fileIdentity(metadata))
    || !pathIsWithin(snapshot.directory.realPath, snapshotRealPath)
  ) {
    throw new Error("proxy 私有快照已被替换或修改。");
  }
}

async function cleanupOwnedProxySnapshot(
  snapshot: OwnedProxySnapshot,
): Promise<void> {
  const metadata = await lstat(
    snapshot.directory.absolutePath,
    { bigint: true },
  ).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return undefined;
    throw error;
  });
  if (!metadata) return;
  const tempRootRealPath = await realpath(tmpdir());
  if (
    !metadata.isDirectory()
    || metadata.isSymbolicLink()
    || !sameNodeIdentity(snapshot.directory, nodeIdentity(metadata))
    || !pathIsWithin(tempRootRealPath, snapshot.directory.absolutePath)
    || !path.basename(snapshot.directory.absolutePath)
      .startsWith(ARTIFACT_TEMP_PREFIX)
  ) {
    throw new Error("拒绝清理身份已改变的 proxy 私有快照目录。");
  }
  await rm(snapshot.directory.absolutePath, {
    recursive: true,
    force: true,
  });
}

async function createPrivateProxySnapshot(
  source: FileHandle,
  bytes: number,
  relativePath: string,
): Promise<{ file: OwnedProxySnapshot; sha256: string }> {
  const tempRootRealPath = await realpath(tmpdir());
  const directoryPath = await mkdtemp(
    path.join(tempRootRealPath, ARTIFACT_TEMP_PREFIX),
  );
  await chmod(directoryPath, 0o700);
  const directory = await pinArtifactDirectory(
    directoryPath,
    tempRootRealPath,
    "proxy 私有快照目录",
  );
  const rawExtension = path.extname(relativePath).toLowerCase();
  const extension = /^\.[a-z0-9]{1,10}$/.test(rawExtension)
    ? rawExtension
    : ".bin";
  const snapshotPath = path.join(directory.realPath, `proxy${extension}`);
  let destination: FileHandle | undefined;
  try {
    destination = await open(snapshotPath, "wx", 0o600);
    const sha256 = await streamPinnedBytes(
      source,
      bytes,
      relativePath,
      destination,
    );
    await destination.sync();
    await destination.close();
    destination = undefined;
    await chmod(snapshotPath, 0o400);
    const metadata = await lstat(snapshotPath, { bigint: true });
    if (
      !metadata.isFile()
      || metadata.isSymbolicLink()
      || metadata.size !== BigInt(bytes)
    ) {
      throw new Error(`proxy 私有快照不完整：${relativePath}`);
    }
    const file = {
      directory,
      absolutePath: snapshotPath,
      fileIdentity: fileIdentity(metadata),
    };
    await assertOwnedProxySnapshotStable(file);
    return { file, sha256 };
  } catch (error) {
    await destination?.close().catch(() => undefined);
    const placeholder = {
      directory,
      absolutePath: snapshotPath,
      fileIdentity: {
        ...nodeIdentity(directory),
        size: 0n,
        mode: 0n,
        mtimeNs: 0n,
        ctimeNs: 0n,
      },
    };
    await cleanupOwnedProxySnapshot(placeholder).catch(() => undefined);
    throw error;
  }
}

async function createPinnedArtifactSnapshot(
  root: PinnedArtifactRoot,
  kind: string,
  relativePath: string,
  hook?: EditorialArtifactVerificationHook,
): Promise<PinnedArtifactSnapshot> {
  const pinned = await openPinnedArtifact(root, relativePath);
  let proxySnapshot: OwnedProxySnapshot | undefined;
  try {
    const bytes = assertSafeArtifactByteCount(
      pinned.fileIdentity.size,
      relativePath,
    );
    await hook?.({
      phase: "opened",
      kind,
      relativePath,
      absolutePath: pinned.absolutePath,
    });
    let sha256: string;
    let snapshot: PinnedArtifactSnapshot["snapshot"];
    if (kind === "proxy") {
      const proxy = await createPrivateProxySnapshot(
        pinned.handle,
        bytes,
        relativePath,
      );
      proxySnapshot = proxy.file;
      sha256 = proxy.sha256;
      snapshot = { type: "proxy", file: proxy.file };
    } else if (kind === "other") {
      sha256 = await streamPinnedBytes(
        pinned.handle,
        bytes,
        relativePath,
      );
      snapshot = { type: "opaque" };
    } else {
      if (bytes <= 0) {
        throw new Error(`${kind} artifact 不能为空。`);
      }
      if (bytes > MAX_JSON_ARTIFACT_BYTES) {
        throw new Error(`${kind} JSON artifact 超过 64 MiB 安全上限。`);
      }
      const buffer = await readPinnedBytes(
        pinned.handle,
        bytes,
        relativePath,
      );
      sha256 = createHash("sha256").update(buffer).digest("hex");
      snapshot = {
        type: "json",
        value: JSON.parse(buffer.toString("utf8")) as unknown,
      };
    }
    const afterSnapshot = await pinned.handle.stat({ bigint: true });
    if (
      !afterSnapshot.isFile()
      || !sameFileIdentity(
        pinned.fileIdentity,
        fileIdentity(afterSnapshot),
      )
    ) {
      throw new Error(`artifact 在快照期间被修改：${relativePath}`);
    }
    await hook?.({
      phase: "snapshotted",
      kind,
      relativePath,
      absolutePath: pinned.absolutePath,
    });
    return {
      kind,
      relativePath,
      ...pinned,
      bytes,
      sha256,
      snapshot,
    };
  } catch (error) {
    await pinned.handle.close().catch(() => undefined);
    if (proxySnapshot) {
      await cleanupOwnedProxySnapshot(proxySnapshot).catch(() => undefined);
    }
    throw error;
  }
}

async function assertPinnedArtifactStable(
  root: PinnedArtifactRoot,
  artifact: PinnedArtifactSnapshot,
): Promise<void> {
  await assertPinnedRootStable(root);
  for (const directory of artifact.parentDirectories) {
    await assertPinnedDirectoryStable(
      directory,
      root.realPath,
      `artifact 父目录 ${artifact.relativePath}`,
    );
  }
  const opened = await artifact.handle.stat({ bigint: true });
  const currentPath = await lstat(artifact.absolutePath, { bigint: true });
  const currentRealPath = await realpath(artifact.absolutePath);
  if (
    !opened.isFile()
    || !sameFileIdentity(artifact.fileIdentity, fileIdentity(opened))
    || !currentPath.isFile()
    || currentPath.isSymbolicLink()
    || !sameFileIdentity(
      artifact.fileIdentity,
      fileIdentity(currentPath),
    )
    || !sameResolvedPath(currentRealPath, artifact.realPath)
    || !pathIsWithin(root.realPath, currentRealPath)
  ) {
    throw new Error(
      `artifact 在验证期间被替换、修改或移出受控根目录：${artifact.relativePath}`,
    );
  }
}

async function disposePinnedArtifact(
  artifact: PinnedArtifactSnapshot,
): Promise<void> {
  const errors: unknown[] = [];
  try {
    await artifact.handle.close();
  } catch (error) {
    errors.push(error);
  }
  if (artifact.snapshot.type === "proxy") {
    try {
      await cleanupOwnedProxySnapshot(artifact.snapshot.file);
    } catch (error) {
      errors.push(error);
    }
  }
  if (errors.length > 0) {
    throw new AggregateError(
      errors,
      `artifact 验证资源清理失败：${artifact.relativePath}`,
    );
  }
}

async function verifyDatasetMedia(
  value: unknown,
  datasetPath: string,
  requiredMaterialKeys: ReadonlySet<string>,
): Promise<{
  verifiedMediaSha256ByKey: Record<string, string>;
  mediaProbes: Awaited<ReturnType<typeof probeVlogEvaluationMaterial>>[];
}> {
  const dataset = value as VlogEvaluationDatasetManifest;
  if (!Array.isArray(dataset?.materials)) {
    throw new Error("dataset.materials 不是数组，无法核对媒体 SHA-256。");
  }
  const manifestRoot = path.dirname(datasetPath);
  const verifiedMediaSha256ByKey: Record<string, string> = {};
  const mediaProbes: Awaited<
    ReturnType<typeof probeVlogEvaluationMaterial>
  >[] = [];
  for (const material of dataset.materials) {
    const materialKey = String(material?.key || "");
    if (!requiredMaterialKeys.has(materialKey)) continue;
    if (!materialKey) {
      throw new Error("dataset 中存在缺少 key 的素材，无法核对媒体 SHA-256。");
    }
    const probe = await probeVlogEvaluationMaterial(
      material,
      manifestRoot,
      true,
    );
    mediaProbes.push(probe);
    if (probe.sha256) {
      verifiedMediaSha256ByKey[materialKey] = probe.sha256;
    }
  }
  return { verifiedMediaSha256ByKey, mediaProbes };
}

function selectedCaseMaterialKeys(
  casesValue: unknown,
  splits: readonly EditorialCaseSplit[],
): Set<string> {
  if (
    !casesValue
    || typeof casesValue !== "object"
    || Array.isArray(casesValue)
  ) {
    return new Set();
  }
  const cases = (casesValue as { cases?: unknown }).cases;
  if (!Array.isArray(cases)) return new Set();
  const selected = new Set<string>();
  for (const editorialCase of cases) {
    const split = editorialCase
      && typeof editorialCase === "object"
      && !Array.isArray(editorialCase)
      ? (editorialCase as { split?: unknown }).split
      : undefined;
    if (
      !editorialCase
      || typeof editorialCase !== "object"
      || Array.isArray(editorialCase)
      || !splits.includes(split as EditorialCaseSplit)
    ) {
      continue;
    }
    const materialKeys = (editorialCase as { materialKeys?: unknown })
      .materialKeys;
    if (!Array.isArray(materialKeys)) continue;
    materialKeys.forEach((materialKey) => {
      if (typeof materialKey === "string" && materialKey.trim()) {
        selected.add(materialKey.trim());
      }
    });
  }
  return selected;
}

export type EditorialMediaAccessSelection = Readonly<{
  valid: boolean;
  materialKeys: readonly string[];
  errors: readonly string[];
}>;

/**
 * Pure manifest gate for every path that may resolve, probe, or hash media.
 *
 * In particular, materialKeys are not trusted merely because their containing
 * case declares split=dev. The complete dataset and Case manifest, including
 * Dev/Holdout isolation, must validate before any selected key is handed to a
 * media resolver.
 */
export function validateEditorialMediaAccessSelection(
  casesValue: unknown,
  datasetValue: unknown,
  splits: readonly EditorialCaseSplit[],
  options: Readonly<{ requireM0Targets?: boolean }> = {},
): EditorialMediaAccessSelection {
  const dataset = datasetValue as VlogEvaluationDatasetManifest;
  const casesReport = validateEditorialCases(casesValue, dataset, {
    requireM0Targets: Boolean(options.requireM0Targets),
  });
  const caseErrors = casesReport.errors.map(
    (issue) => `${issue.code} ${issue.path}: ${issue.message}`,
  );
  if (!casesReport.valid) {
    return Object.freeze({
      valid: false,
      materialKeys: Object.freeze([]),
      errors: Object.freeze(caseErrors),
    });
  }

  return Object.freeze({
    valid: true,
    materialKeys: Object.freeze(
      [...selectedCaseMaterialKeys(casesValue, splits)].sort(),
    ),
    errors: Object.freeze([]),
  });
}

function ffprobeExecutable(): string {
  const value: unknown = ffprobeStatic;
  const bundled = typeof value === "string"
    ? value
    : value && typeof value === "object" && "path" in value
      ? String(value.path || "")
      : "";
  return process.env.FFPROBE_PATH || bundled || "ffprobe";
}

function ffmpegExecutable(): string {
  const value = moduleRequire("@ffmpeg-installer/ffmpeg") as unknown;
  const bundled = value && typeof value === "object" && "path" in value
    ? String(value.path || "")
    : "";
  return process.env.FFMPEG_PATH || bundled || "ffmpeg";
}

function toolVersionLine(executable: string, label: string): string {
  const result = spawnSync(executable, ["-version"], {
    encoding: "utf8",
    timeout: 5_000,
    maxBuffer: 4 * 1024 * 1024,
    windowsHide: true,
  });
  const line = `${result.stdout || ""}\n${result.stderr || ""}`
    .split(/\r?\n/)
    .map((candidate) => candidate.trim())
    .find(Boolean);
  if (result.error || result.status !== 0 || !line) {
    throw new Error(
      `${label} 版本探测失败：${
        result.error?.message || line || `exit ${String(result.status)}`
      }。`,
    );
  }
  return line;
}

function currentGpuBinding(): { gpuModel?: string; vramBytes?: number } {
  const result = spawnSync("nvidia-smi", [
    "--query-gpu=name,memory.total",
    "--format=csv,noheader,nounits",
  ], {
    encoding: "utf8",
    timeout: 5_000,
    maxBuffer: 1024 * 1024,
    windowsHide: true,
  });
  if (result.error || result.status !== 0) return {};
  const first = String(result.stdout || "")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find(Boolean);
  if (!first) return {};
  const separator = first.lastIndexOf(",");
  if (separator < 0) return { gpuModel: first };
  const gpuModel = first.slice(0, separator).trim();
  const memoryMiB = Number(first.slice(separator + 1).trim());
  return {
    ...(gpuModel ? { gpuModel } : {}),
    ...(Number.isFinite(memoryMiB) && memoryMiB > 0
      ? { vramBytes: Math.round(memoryMiB * 1_024 ** 2) }
      : {}),
  };
}

function assertFfprobeVideoPayload(
  value: unknown,
  label: string,
): {
  durationSec: number;
  sizeBytes: number;
  width: number;
  height: number;
  fps: number;
  videoCodec: string;
  hasAudio: boolean;
} {
  return parseRenderedFfprobeVideoIdentity(value, label);
}

function assertStringArray(value: unknown, label: string): string[] {
  if (
    !Array.isArray(value)
    || value.some((item) => typeof item !== "string")
  ) {
    throw new Error(`${label} 必须是字符串数组。`);
  }
  return value as string[];
}

function assertUniqueNonEmptyStringArray(
  value: unknown,
  label: string,
): string[] {
  const items = assertStringArray(value, label);
  if (
    items.some((item) => !item.trim())
    || new Set(items).size !== items.length
  ) {
    throw new Error(`${label} 必须由不重复的非空字符串组成。`);
  }
  return items;
}

function rootEditorialCandidateId(candidateId: string): string {
  return candidateId.replace(/::useful-\d+$/, "");
}

type FormalExecutionSummary = {
  stage: EditorialModelExecutionStage;
  identity: EditorialOperatorDeclaredModelIdentity;
  identityDigest: string;
  seed: number;
  promptDigestSha256: string;
  inputDigestSha256: string;
  outputDigestSha256: string;
  executionDigestSha256: string;
  serverReportedModel: EditorialServerReportedModel;
  upstreamBindings: Record<string, string>;
};

function assertExactModelOutputSchema(
  value: unknown,
  schemaValue: unknown,
  label: string,
): void {
  const schema = jsonRecord(schemaValue, `${label} schema`);
  if (Array.isArray(schema.enum) && !schema.enum.includes(value)) {
    throw new Error(`${label} is not one of the schema enum values.`);
  }
  if (schema.type === "object") {
    const record = jsonRecord(value, label);
    const properties = jsonRecord(schema.properties, `${label} schema.properties`);
    rejectUnknownIdentityKeys(record, Object.keys(properties), label);
    const required = Array.isArray(schema.required)
      ? schema.required.map(String)
      : [];
    for (const key of required) {
      if (!Object.hasOwn(record, key)) {
        throw new Error(`${label}.${key} is required.`);
      }
    }
    for (const [key, nested] of Object.entries(record)) {
      assertExactModelOutputSchema(
        nested,
        properties[key],
        `${label}.${key}`,
      );
    }
    return;
  }
  if (schema.type === "array") {
    if (!Array.isArray(value)) {
      throw new Error(`${label} must be an array.`);
    }
    for (let index = 0; index < value.length; index += 1) {
      if (!Object.hasOwn(value, index)) {
        throw new Error(`${label}[${index}] must not be a sparse hole.`);
      }
      assertExactModelOutputSchema(
        value[index],
        schema.items,
        `${label}[${index}]`,
      );
    }
    return;
  }
  if (
    schema.type === "string"
    && typeof value !== "string"
  ) {
    throw new Error(`${label} must be a string.`);
  }
  if (
    schema.type === "number"
    && (typeof value !== "number" || !Number.isFinite(value))
  ) {
    throw new Error(`${label} must be a finite number.`);
  }
  if (
    schema.type === "boolean"
    && typeof value !== "boolean"
  ) {
    throw new Error(`${label} must be a boolean.`);
  }
}

function validateFormalExecutionTrace(
  value: unknown,
  expected: {
    stage: EditorialModelExecutionStage;
    operatorDeclaredIdentity?: EditorialOperatorDeclaredModelIdentity;
    seed?: number;
    promptDigestSha256: string;
    inputDigestSha256?: string;
    upstreamBindings: Record<string, string>;
  },
): {
  trace: Readonly<EditorialModelExecutionTraceV1>;
  summary: FormalExecutionSummary;
} {
  const trace = validateEditorialModelExecutionTrace(value, {
    stage: expected.stage,
    ...(expected.operatorDeclaredIdentity
      ? {
        operatorDeclaredIdentity:
          expected.operatorDeclaredIdentity,
      }
      : {}),
    ...(expected.seed === undefined ? {} : { seed: expected.seed }),
    promptDigestSha256: expected.promptDigestSha256,
    ...(expected.inputDigestSha256
      ? { inputDigestSha256: expected.inputDigestSha256 }
      : {}),
    upstreamBindings: expected.upstreamBindings,
  });
  if (
    trace.serverReportedModel.status !== "available"
    || trace.serverReportedModel.source !== "response.model"
    || trace.serverReportedModel.model
      !== trace.operatorDeclaredIdentity.model
  ) {
    throw new Error(
      `formal ${expected.stage} execution requires an exact response.model match.`,
    );
  }
  return {
    trace,
    summary: {
      stage: trace.stage,
      identity: trace.operatorDeclaredIdentity,
      identityDigest:
        digestEvaluationIdentityDocument(trace.operatorDeclaredIdentity),
      seed: trace.seed,
      promptDigestSha256: trace.promptDigestSha256,
      inputDigestSha256: trace.inputDigestSha256,
      outputDigestSha256: trace.outputDigestSha256,
      executionDigestSha256: trace.executionDigestSha256,
      serverReportedModel: trace.serverReportedModel,
      upstreamBindings: trace.upstreamBindings,
    },
  };
}

function validateRecomputedFormalExecutionTrace(
  value: unknown,
  expected: {
    stage: EditorialModelExecutionStage;
    operatorDeclaredIdentity?: EditorialOperatorDeclaredModelIdentity;
    seed?: number;
    inputDigestSha256?: string;
    upstreamBindings: Record<string, string>;
    prompt: { systemText: string; userText: string };
    schema: unknown;
    sampling: Record<string, unknown>;
  },
): ReturnType<typeof validateFormalExecutionTrace> {
  const provisional = validateEditorialModelExecutionTrace(value, {
    stage: expected.stage,
    ...(expected.operatorDeclaredIdentity
      ? {
        operatorDeclaredIdentity:
          expected.operatorDeclaredIdentity,
      }
      : {}),
    ...(expected.seed === undefined ? {} : { seed: expected.seed }),
    upstreamBindings: expected.upstreamBindings,
  });
  const digests = digestEditorialDevModelRequest({
    stage: expected.stage,
    prompt: expected.prompt,
    schema: expected.schema,
    seed: provisional.seed,
    identity: provisional.operatorDeclaredIdentity,
    sampling: expected.sampling,
  });
  if (
    expected.inputDigestSha256 !== undefined
    && expected.inputDigestSha256 !== digests.inputDigestSha256
  ) {
    throw new Error(
      `formal ${expected.stage} legacy input digest does not match the rebuilt request.`,
    );
  }
  return validateFormalExecutionTrace(value, {
    stage: expected.stage,
    operatorDeclaredIdentity:
      provisional.operatorDeclaredIdentity,
    seed: provisional.seed,
    upstreamBindings: expected.upstreamBindings,
    promptDigestSha256: digests.promptDigestSha256,
    inputDigestSha256: digests.inputDigestSha256,
  });
}

function withoutExecutionTrace(
  value: Record<string, unknown>,
  key: "curatorExecution" | "criticExecution",
): Record<string, unknown> {
  const result = { ...value };
  delete result[key];
  return result;
}

function assertCanonicalEqual(
  actual: unknown,
  expected: unknown,
  label: string,
): void {
  if (
    digestEvaluationIdentityDocument(actual)
      !== digestEvaluationIdentityDocument(expected)
  ) {
    throw new Error(`${label} does not match the normalized model output.`);
  }
}

export function normalizeVerifiedUsefulContentInventory(
  rawInventory: UsefulContentInventory,
): UsefulContentInventory {
  const curatorExecution = rawInventory.curatorExecution === undefined
    ? undefined
    : validateEditorialModelExecutionTrace(
      rawInventory.curatorExecution,
      { stage: "curator" },
    );
  return {
    version: 1,
    digest: String(rawInventory.digest).trim(),
    goal: String(rawInventory.goal),
    assessedAt: Number(rawInventory.assessedAt),
    evidenceBundleDigest:
      String(rawInventory.evidenceBundleDigest || "").trim(),
    mediaContentBindings: Object.fromEntries(
      Object.entries(rawInventory.mediaContentBindings || {})
        .map(([videoId, sha256]) => [
          videoId.trim(),
          String(sha256).trim(),
        ] as const)
        .sort(([left], [right]) => left.localeCompare(right)),
    ),
    ...(curatorExecution ? { curatorExecution } : {}),
    assessments: rawInventory.assessments.map((assessment) => ({
      candidateId: String(assessment.candidateId).trim(),
      videoId: String(assessment.videoId).trim(),
      verdict: assessment.verdict,
      confidence: Number(assessment.confidence),
      usefulRangesUs: assessment.usefulRangesUs.map((range) => ({
        startUs: Number(range.startUs),
        endUs: Number(range.endUs),
      })),
      ...(assessment.duplicateOfCandidateId
        ? {
          duplicateOfCandidateId:
            String(assessment.duplicateOfCandidateId).trim(),
        }
        : {}),
      narrativeRole: String(assessment.narrativeRole),
      reasonCodes: assessment.reasonCodes.map(String),
    })),
  };
}

function assertFraction(value: unknown, label: string): number {
  if (
    typeof value !== "number"
    || !Number.isFinite(value)
    || value < 0
    || value > 1
  ) {
    throw new Error(`${label} 必须在 0～1。`);
  }
  return value;
}

function assertNonNegativeSafeInteger(
  value: unknown,
  label: string,
): number {
  if (!Number.isSafeInteger(value) || Number(value) < 0) {
    throw new Error(`${label} 必须是非负安全整数。`);
  }
  return Number(value);
}

function validateUsefulRetentionMetrics(
  value: unknown,
  label: string,
): UsefulRetentionMetrics {
  const record = jsonRecord(value, label);
  rejectUnknownIdentityKeys(
    record,
    [
      "inventoryDigest",
      "minimumRecall",
      "uniqueUsefulDurationUs",
      "retainedUsefulDurationUs",
      "usefulContentRecall",
      "usefulUnitCount",
      "coveredUsefulUnitCount",
      "usefulCountRecall",
      "planVideoDurationUs",
      "wasteRatio",
      "duplicateWasteRatio",
      "requiredUsefulDurationUs",
      "feasibleAtTargetDuration",
      "passed",
    ],
    label,
  );
  if (!/^[a-f0-9]{64}$/.test(String(record.inventoryDigest || ""))) {
    throw new Error(`${label}.inventoryDigest 必须是小写 SHA-256。`);
  }
  for (const field of [
    "minimumRecall",
    "usefulContentRecall",
    "usefulCountRecall",
    "wasteRatio",
    "duplicateWasteRatio",
  ]) {
    assertFraction(record[field], `${label}.${field}`);
  }
  for (const field of [
    "uniqueUsefulDurationUs",
    "retainedUsefulDurationUs",
    "usefulUnitCount",
    "coveredUsefulUnitCount",
    "planVideoDurationUs",
    "requiredUsefulDurationUs",
  ]) {
    assertNonNegativeSafeInteger(record[field], `${label}.${field}`);
  }
  if (
    record.feasibleAtTargetDuration !== true
    && record.feasibleAtTargetDuration !== false
  ) {
    throw new Error(`${label}.feasibleAtTargetDuration 必须是布尔值。`);
  }
  if (record.passed !== true && record.passed !== false) {
    throw new Error(`${label}.passed 必须是布尔值。`);
  }
  const metrics = record as unknown as UsefulRetentionMetrics;
  const expectedDurationRecall = metrics.uniqueUsefulDurationUs > 0
    ? metrics.retainedUsefulDurationUs / metrics.uniqueUsefulDurationUs
    : 1;
  const expectedCountRecall = metrics.usefulUnitCount > 0
    ? metrics.coveredUsefulUnitCount / metrics.usefulUnitCount
    : 1;
  if (
    metrics.retainedUsefulDurationUs > metrics.uniqueUsefulDurationUs
    || metrics.retainedUsefulDurationUs > metrics.planVideoDurationUs
    || metrics.coveredUsefulUnitCount > metrics.usefulUnitCount
    || Math.abs(metrics.usefulContentRecall - expectedDurationRecall) > 1e-9
    || Math.abs(metrics.usefulCountRecall - expectedCountRecall) > 1e-9
    || metrics.requiredUsefulDurationUs
      !== Math.ceil(metrics.uniqueUsefulDurationUs * metrics.minimumRecall)
    || metrics.passed
      !== (metrics.usefulContentRecall >= metrics.minimumRecall)
  ) {
    throw new Error(`${label} 的计数、召回或 passed 算术不一致。`);
  }
  return metrics;
}

function validateEditScriptReviewArtifact(
  value: unknown,
  context: {
    editPlan?: EditPlan;
    editScript?: EditScriptArtifact;
    usefulInventory?: UsefulContentInventory;
    machineChainConfiguration?: EditorialEvaluationMachineChainConfiguration;
  } = {},
): {
  planId: string;
  scriptSha256: string;
  inventoryDigest: string;
  metricsDigest: string;
  referencedClipIds: string[];
  referencedCandidateIds: string[];
  referencedVideoIds: string[];
  criticIdentity: ReturnType<
    typeof validateEditScriptCriticExecutionIdentity
  >;
  criticIdentityDigest: string;
  criticExecution: Readonly<EditorialModelExecutionTraceV1>;
  criticExecutionSummary: FormalExecutionSummary;
  machineChainConfigurationDigest: string;
} {
  const record = jsonRecord(value, "script_evaluation");
  rejectUnknownIdentityKeys(
    record,
    [
      "version",
      "planId",
      "scriptSha256",
      "inventoryDigest",
      "overallScore",
      "dimensions",
      "verdict",
      "strengths",
      "issues",
      "directives",
      "deterministicMetrics",
      "generatedBy",
      "criticExecution",
      "createdAt",
    ],
    "script_evaluation",
  );
  const dimensions = jsonRecord(
    record.dimensions,
    "script_evaluation.dimensions",
  );
  rejectUnknownIdentityKeys(
    dimensions,
    EDIT_SCRIPT_SCORE_KEYS,
    "script_evaluation.dimensions",
  );
  const normalizedDimensions = Object.fromEntries(
    EDIT_SCRIPT_SCORE_KEYS.map((key) => {
      const score = dimensions[key];
      if (
        typeof score !== "number"
        || !Number.isFinite(score)
        || score < 0
        || score > 100
      ) {
        throw new Error(
          `script_evaluation.dimensions.${key} 必须在 0～100。`,
        );
      }
      return [key, score];
    }),
  ) as Record<(typeof EDIT_SCRIPT_SCORE_KEYS)[number], number>;
  const overallScore = record.overallScore;
  const expectedOverallScore = calculateEditScriptOverallScore(
    normalizedDimensions,
  );
  const planId = String(record.planId || "").trim();
  const scriptSha256 = String(record.scriptSha256 || "");
  const inventoryDigest = String(record.inventoryDigest || "");
  if (
    record.version !== 1
    || !planId
    || !/^[a-f0-9]{64}$/.test(scriptSha256)
    || !/^[a-f0-9]{64}$/.test(inventoryDigest)
    || typeof overallScore !== "number"
    || !Number.isFinite(overallScore)
    || overallScore < 0
    || overallScore > 100
    || Math.abs(overallScore - expectedOverallScore) > 0.05
    || !["pass", "revise", "reject"].includes(String(record.verdict))
  ) {
    throw new Error("script_evaluation 的身份、分数或 verdict 无效。");
  }
  assertUniqueNonEmptyStringArray(
    record.strengths,
    "script_evaluation.strengths",
  );
  const issues = Array.isArray(record.issues) ? record.issues : undefined;
  const directives = Array.isArray(record.directives)
    ? record.directives
    : undefined;
  if (!issues || !directives) {
    throw new Error("script_evaluation 缺少 issues/directives 数组。");
  }
  const issueIds = new Set<string>();
  const referencedClipIds = new Set<string>();
  const referencedCandidateIds = new Set<string>();
  const referencedVideoIds = new Set<string>();
  for (const [index, issueValue] of issues.entries()) {
    const issue = jsonRecord(
      issueValue,
      `script_evaluation.issues[${index}]`,
    );
    rejectUnknownIdentityKeys(
      issue,
      [
        "id",
        "dimension",
        "severity",
        "claim",
        "relatedClipIds",
        "relatedCandidateIds",
        "relatedVideoIds",
        "confidence",
      ],
      `script_evaluation.issues[${index}]`,
    );
    const issueId = String(issue.id || "").trim();
    if (
      !issueId
      || issueIds.has(issueId)
      || !EDIT_SCRIPT_SCORE_KEYS.includes(
        String(issue.dimension || "") as (typeof EDIT_SCRIPT_SCORE_KEYS)[number],
      )
      || !["critical", "major", "minor"].includes(String(issue.severity))
      || !String(issue.claim || "").trim()
    ) {
      throw new Error(`script_evaluation.issues[${index}] 无效。`);
    }
    issueIds.add(issueId);
    const relatedClipIds = assertUniqueNonEmptyStringArray(
      issue.relatedClipIds,
      `script_evaluation.issues[${index}].relatedClipIds`,
    );
    const relatedCandidateIds = assertUniqueNonEmptyStringArray(
      issue.relatedCandidateIds,
      `script_evaluation.issues[${index}].relatedCandidateIds`,
    );
    const relatedVideoIds = assertUniqueNonEmptyStringArray(
      issue.relatedVideoIds,
      `script_evaluation.issues[${index}].relatedVideoIds`,
    );
    relatedClipIds.forEach((id) => referencedClipIds.add(id));
    relatedCandidateIds.forEach((id) => referencedCandidateIds.add(id));
    relatedVideoIds.forEach((id) => referencedVideoIds.add(id));
    assertFraction(
      issue.confidence,
      `script_evaluation.issues[${index}].confidence`,
    );
  }
  const directiveIds = new Set<string>();
  for (const [index, directiveValue] of directives.entries()) {
    const directive = jsonRecord(
      directiveValue,
      `script_evaluation.directives[${index}]`,
    );
    rejectUnknownIdentityKeys(
      directive,
      [
        "id",
        "kind",
        "issueIds",
        "instruction",
        "candidateId",
        "clipId",
        "videoId",
      ],
      `script_evaluation.directives[${index}]`,
    );
    const directiveId = String(directive.id || "").trim();
    if (
      !directiveId
      || directiveIds.has(directiveId)
      || ![
        "remove",
        "trim",
        "move",
        "replace",
        "insert",
        "caption",
        "transition",
        "voiceover",
      ].includes(String(directive.kind))
      || !String(directive.instruction || "").trim()
    ) {
      throw new Error(`script_evaluation.directives[${index}] 无效。`);
    }
    directiveIds.add(directiveId);
    const relatedIssueIds = assertUniqueNonEmptyStringArray(
      directive.issueIds,
      `script_evaluation.directives[${index}].issueIds`,
    );
    if (relatedIssueIds.some((id) => !issueIds.has(id))) {
      throw new Error(
        `script_evaluation.directives[${index}].issueIds 引用了不存在的问题。`,
      );
    }
    for (const [field, target] of [
      ["clipId", referencedClipIds],
      ["candidateId", referencedCandidateIds],
      ["videoId", referencedVideoIds],
    ] as const) {
      if (directive[field] === undefined) continue;
      const id = String(directive[field] || "").trim();
      if (!id) {
        throw new Error(
          `script_evaluation.directives[${index}].${field} 必须是非空字符串。`,
        );
      }
      target.add(id);
    }
  }
  const metrics = validateUsefulRetentionMetrics(
    record.deterministicMetrics,
    "script_evaluation.deterministicMetrics",
  );
  if (metrics.inventoryDigest !== inventoryDigest) {
    throw new Error(
      "script_evaluation inventoryDigest 与 deterministicMetrics 不一致。",
    );
  }
  const criticIdentity = validateEditScriptCriticExecutionIdentity(
    record.generatedBy,
  );
  if (
    !Number.isSafeInteger(record.createdAt)
    || Number(record.createdAt) <= 0
  ) {
    throw new Error("script_evaluation 的生成身份或 createdAt 无效。");
  }
  if (
    !context.editPlan
    || !context.editScript
    || !context.usefulInventory
    || !context.machineChainConfiguration
  ) {
    throw new Error(
      "formal script_evaluation verification requires EditPlan, EditScript, useful_inventory, and machineChainConfiguration.",
    );
  }
  const machineConfiguration =
    normalizeEditorialDevMachineConfiguration(
      context.machineChainConfiguration,
    );
  if (
    Number(record.createdAt)
      !== machineConfiguration.criticCreatedAt
  ) {
    throw new Error(
      "script_evaluation createdAt does not match machineChainConfiguration.",
    );
  }
  const plannerExecution = validateEditorialModelExecutionTrace(
    context.editPlan.provenance.plannerExecution,
    { stage: "planner" },
  );
  if (
    context.editScript.planId !== planId
    || context.editScript.sha256 !== scriptSha256
    || context.usefulInventory.digest !== inventoryDigest
  ) {
    throw new Error(
      "script_evaluation is not bound to the verified EditPlan/EditScript/inventory.",
    );
  }
  const criticModelIdentity: EditorialOperatorDeclaredModelIdentity = {
    provider: criticIdentity.provider,
    model: criticIdentity.model,
    revision: criticIdentity.revision,
  };
  const criticPrompt = buildEditScriptReviewPrompt({
    artifact: context.editScript,
  });
  const criticTrace = validateRecomputedFormalExecutionTrace(
    record.criticExecution,
    {
      stage: "critic",
      operatorDeclaredIdentity: criticModelIdentity,
      prompt: criticPrompt,
      schema: EDIT_SCRIPT_REVIEW_SCHEMA,
      sampling: machineConfiguration.sampling,
      upstreamBindings: {
        editScriptSha256: context.editScript.sha256,
        inventoryDigestSha256: context.usefulInventory.digest,
        plannerOutputDigestSha256:
          plannerExecution.outputDigestSha256,
      },
    },
  );
  assertExactModelOutputSchema(
    criticTrace.trace.parsedOutput,
    EDIT_SCRIPT_REVIEW_SCHEMA,
    "criticExecution.parsedOutput",
  );
  const normalizedReport = parseEditScriptReview(
    criticTrace.trace.parsedOutput,
    {
      artifact: context.editScript,
      inventory: context.usefulInventory,
      metrics,
      criticIdentity,
      createdAt: Number(record.createdAt),
    },
  );
  assertCanonicalEqual(
    withoutExecutionTrace(record, "criticExecution"),
    normalizedReport,
    "script_evaluation",
  );
  return {
    planId,
    scriptSha256,
    inventoryDigest,
    criticIdentity,
    criticIdentityDigest: criticIdentity.digest,
    criticExecution: criticTrace.trace,
    criticExecutionSummary: criticTrace.summary,
    machineChainConfigurationDigest:
      digestEditorialDevMachineConfiguration(machineConfiguration),
    metricsDigest: digestEvaluationIdentityDocument(metrics),
    referencedClipIds: [...referencedClipIds].sort(),
    referencedCandidateIds: [...referencedCandidateIds].sort(),
    referencedVideoIds: [...referencedVideoIds].sort(),
  };
}

function editScriptPlanProjectionFromRecord(
  record: Record<string, unknown>,
): Record<string, unknown> {
  return Object.fromEntries(
    [
      "version",
      "planId",
      "goal",
      "evidenceBundleDigest",
      "mediaContentBindings",
      "targetDurationUs",
      "actualDurationUs",
      "canvas",
      "color",
      "storyOutline",
      "clips",
      "voiceovers",
      "audio",
      "captionCues",
      "overlays",
      "transitions",
      "materialAudit",
    ].flatMap((key) =>
      record[key] === undefined ? [] : [[key, record[key]]]),
  );
}

type ArtifactSemanticContext = {
  evidenceBundle?: EditorialEvidenceBundle;
  usefulInventory?: UsefulContentInventory;
  editPlan?: EditPlan;
  editScript?: EditScriptArtifact;
  machineChainConfiguration?: EditorialEvaluationMachineChainConfiguration;
  renderAttestationRequest?: RenderAttestationRequest;
  observedRenderOutput?: RenderAttestedOutput;
  trustedRenderPublicKeys?: TrustedRenderExecutorKey[];
  renderTrustStoreDigest?: string;
  trustedHumanReviewKeys?: TrustedHumanReviewKey[];
  humanReviewTrustStoreDigest?: string;
  humanReviewBundle?: unknown;
  expectedHumanReviewCampaignLogHead?: string;
  expectedHumanReviewCampaignRunId?: string;
  expectedHumanReviewCampaignCaseId?: string;
  expectedHumanReviewCampaignPlanId?: string;
};

function requireFormalMachineConfiguration(
  context: ArtifactSemanticContext,
  label: string,
): EditorialEvaluationMachineChainConfiguration {
  if (context.machineChainConfiguration === undefined) {
    throw new Error(
      `${label} formal verification requires machineChainConfiguration.`,
    );
  }
  return normalizeEditorialDevMachineConfiguration(
    context.machineChainConfiguration,
  );
}

export async function validateArtifactSemantics(
  kind: string,
  absolutePath: string,
  bytes: number,
  context: ArtifactSemanticContext = {},
  snapshot?: {
    parsedJson: unknown;
  },
): Promise<EditorialEvaluationVerifiedArtifact["semanticValidation"]> {
  if (!Number.isSafeInteger(bytes) || bytes <= 0) {
    throw new Error(`${kind} artifact 不能为空。`);
  }
  if (kind === "proxy") {
    const result = spawnSync(ffprobeExecutable(), [
      "-v",
      "error",
      "-show_entries",
      "format=duration,size:stream=codec_type,codec_name,width,height,avg_frame_rate,r_frame_rate",
      "-of",
      "json",
      absolutePath,
    ], {
      encoding: "utf8",
      timeout: 30_000,
      maxBuffer: 4 * 1024 * 1024,
      windowsHide: true,
    });
    if (result.error || result.status !== 0) {
      throw new Error(
        `proxy FFprobe 失败：${result.error?.message || result.stderr}`,
      );
    }
    const metadata = assertFfprobeVideoPayload(
      JSON.parse(result.stdout),
      "proxy",
    );
    return {
      valid: true,
      validator: "ffprobe-playable-video-v1",
      metadata,
    };
  }
  if (kind === "other") {
    return { valid: true, validator: "nonempty-opaque-file-v1" };
  }
  if (bytes > MAX_JSON_ARTIFACT_BYTES) {
    throw new Error(`${kind} JSON artifact 超过 64 MiB 安全上限。`);
  }
  const parsed = snapshot
    ? snapshot.parsedJson
    : JSON.parse(await readFile(absolutePath, "utf8")) as unknown;
  if (kind === "run_manifest") {
    const record = jsonRecord(parsed, "run_manifest");
    rejectUnknownIdentityKeys(
      record,
      ["version", "runId", "caseId", "materialKeys", "planId", "artifacts"],
      "run_manifest",
    );
    const materialKeys = Array.isArray(record.materialKeys)
      && record.materialKeys.every((item) =>
        typeof item === "string" && item.trim())
      ? record.materialKeys.map((item) => String(item).trim())
      : [];
    const requiredArtifactKinds = [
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
    const artifactRecord = jsonRecord(
      record.artifacts,
      "run_manifest.artifacts",
    );
    rejectUnknownIdentityKeys(
      artifactRecord,
      requiredArtifactKinds,
      "run_manifest.artifacts",
    );
    const artifacts: NonNullable<
      EditorialEvaluationVerifiedArtifact[
        "semanticValidation"
      ]["metadata"]
    >["artifacts"] = {};
    for (const [artifactKind, rawArtifact] of Object.entries(artifactRecord)) {
      const item = jsonRecord(
        rawArtifact,
        `run_manifest.artifacts.${artifactKind}`,
      );
      rejectUnknownIdentityKeys(
        item,
        ["relativePath", "sha256", "bytes"],
        `run_manifest.artifacts.${artifactKind}`,
      );
      const relativePath = String(item.relativePath || "");
      const sha256 = String(item.sha256 || "");
      const artifactBytes = Number(item.bytes);
      if (
        !safeRelativePath(relativePath)
        || !/^[a-f0-9]{64}$/.test(sha256)
        || !Number.isSafeInteger(artifactBytes)
        || artifactBytes <= 0
      ) {
        throw new Error(
          `run_manifest.artifacts.${artifactKind} 无效。`,
        );
      }
      artifacts[artifactKind] = {
        relativePath,
        sha256,
        bytes: artifactBytes,
      };
    }
    const runId = String(record.runId || "").trim();
    const caseId = String(record.caseId || "").trim();
    const planId = String(record.planId || "").trim();
    if (
      record.version !== 1
      || !runId
      || !caseId
      || !planId
      || materialKeys.length === 0
      || new Set(materialKeys).size !== materialKeys.length
      || requiredArtifactKinds.some((artifactKind) =>
        !artifacts[artifactKind])
    ) {
      throw new Error("run_manifest 不符合 v1 结构。");
    }
    return {
      valid: true,
      validator: "editorial-run-manifest-v1",
      metadata: {
        runId,
        caseId,
        materialKeys,
        planId,
        artifacts,
      },
    };
  }
  if (kind === "evidence_bundle") {
    const validation = validateEditorialEvidenceBundle(parsed);
    if (!validation.valid || !validation.measuredDigest) {
      throw new Error(
        `evidence_bundle 无效：${
          validation.errors.map((item) => item.code).join(", ") || "UNKNOWN"
        }。`,
      );
    }
    const bundle = parsed as EditorialEvidenceBundle;
    return {
      valid: true,
      validator: "editorial-evidence-bundle-v1",
      metadata: {
        caseId: bundle.caseId,
        evidenceBundleDigest: validation.measuredDigest,
        mediaContentBindings: bundle.materialContentBindings,
        candidateIds: bundle.candidates
          .map((candidate) => candidate.candidateId)
          .sort(),
        shotIds: bundle.shots.map((shot) => shot.shotId).sort(),
        referenceVideoIds: Object.keys(bundle.materialContentBindings).sort(),
        sourceOutUsByVideoId: Object.fromEntries(
          Object.keys(bundle.materialContentBindings)
            .sort()
            .map((videoId) => [
              videoId,
              Math.max(
                0,
                ...bundle.shots
                  .filter((shot) => shot.videoId === videoId)
                  .map((shot) => shot.endUs),
              ),
            ]),
        ),
      },
    };
  }
  if (kind === "render_attestation_request") {
    const machineConfiguration = requireFormalMachineConfiguration(
      context,
      "render_attestation_request",
    );
    const inspection = inspectRenderAttestationRequest(parsed);
    if (!inspection.valid) {
      throw new Error(
        `render_attestation_request 无效：${inspection.errors.join("；")}`,
      );
    }
    const request = inspection.value;
    if (
      request.requestId
        !== machineConfiguration.render.requestId
      || request.requestedAt
        !== machineConfiguration.render.requestedAt
      || request.inputs.plan.planId
        !== machineConfiguration.planId
      || digestEvaluationIdentityDocument(request.executor)
        !== digestEvaluationIdentityDocument(
          machineConfiguration.render.executor,
        )
    ) {
      throw new Error(
        "render_attestation_request does not match machineChainConfiguration.",
      );
    }
    return {
      valid: true,
      validator: "render-attestation-request-v1",
      metadata: {
        planId: request.inputs.plan.planId,
        renderRequestId: request.requestId,
        renderRequestDigest: request.requestDigestSha256,
        attestationPlanSha256: request.inputs.plan.planSha256,
        attestationPlanVersion: request.inputs.plan.planVersion,
        renderRendererId: request.inputs.render.rendererId,
        renderRendererVersion: request.inputs.render.rendererVersion,
        renderDigestSha256:
          request.inputs.render.renderDigestSha256,
        renderConfigurationSha256:
          request.inputs.render.configurationSha256,
        renderExecutorId: request.executor.executorId,
        machineChainConfigurationDigest:
          digestEditorialDevMachineConfiguration(machineConfiguration),
        renderSourceIdentities: Object.fromEntries(
          request.inputs.sources.map((source) => [
            source.sourceId,
            {
              mediaSha256: source.mediaSha256,
              bytes: source.bytes,
              ffprobeDigestSha256: source.ffprobeDigestSha256,
            },
          ]),
        ),
      },
    };
  }
  if (kind === "render_attestation_receipt") {
    if (
      !context.renderAttestationRequest
      || !context.observedRenderOutput
      || !context.trustedRenderPublicKeys?.length
      || !/^[a-f0-9]{64}$/.test(
        String(context.renderTrustStoreDigest || ""),
      )
    ) {
      throw new Error(
        "render_attestation_receipt 缺少 request、实测输出或 out-of-band 信任库。",
      );
    }
    const verification = verifyRenderAttestationReceipt({
      request: context.renderAttestationRequest,
      signedReceipt: parsed,
      observedOutput: context.observedRenderOutput,
      trustedPublicKeys: context.trustedRenderPublicKeys,
    });
    if (
      !verification.valid
      || !verification.requestDigestSha256
      || !verification.receiptDigestSha256
      || !verification.signerKeyId
      || !verification.executorId
      || !verification.output
    ) {
      throw new Error(
        `render_attestation_receipt 未通过受信验证：${
          verification.errors.join("；")
        }`,
      );
    }
    return {
      valid: true,
      validator: "trusted-render-attestation-receipt-v1",
      metadata: {
        renderRequestDigest: verification.requestDigestSha256,
        renderRequestId: context.renderAttestationRequest.requestId,
        renderReceiptDigest: verification.receiptDigestSha256,
        renderSignerKeyId: verification.signerKeyId,
        renderExecutorId: verification.executorId,
        renderTrustStoreDigest: context.renderTrustStoreDigest,
        proxySha256: verification.output.mediaSha256,
        sizeBytes: verification.output.bytes,
        ffprobeDocumentDigest:
          verification.output.ffprobeDigestSha256,
      },
    };
  }
  if (kind === "human_operations") {
    const validation = validateEditorialHumanOperationsArtifact(parsed);
    if (!validation.valid || !validation.measuredDigest
      || !validation.metadata) {
      throw new Error(
        `human_operations 无效：${
          validation.errors.map((item) => item.code).join(", ") || "UNKNOWN"
        }。`,
      );
    }
    return {
      valid: true,
      validator: "editorial-human-operations-v1",
      metadata: {
        runId: validation.metadata.runId,
        caseId: validation.metadata.caseId,
        planId: validation.metadata.planId,
        proxySha256: validation.metadata.proxySha256,
        humanOperationsDigest: validation.measuredDigest,
        humanOperationsReviewerId: validation.metadata.reviewerId,
        humanOperationsEvidenceStatus:
          validation.metadata.evidenceStatus,
        humanOperationsEventCount:
          validation.metadata.operationEventCount,
        humanOperationsStartingEditStateSha256:
          validation.metadata.startingEditStateSha256,
        humanOperationsFinalEditStateSha256:
          validation.metadata.finalEditStateSha256,
        ...(validation.metadata.finalMediaSha256
          ? {
            humanOperationsFinalMediaSha256:
              validation.metadata.finalMediaSha256,
          }
          : {}),
        humanOperationsTotalCount: validation.metadata.totalCount,
        humanEditingTimeSec: validation.metadata.editingTimeSec,
        humanPublishable: validation.metadata.publishable,
      },
    };
  }
  if (kind === "human_review_bundle") {
    const validation = validateHumanReviewBundle(parsed, {
      trustedKeys: context.trustedHumanReviewKeys,
      expectedTrustStoreDigest:
        context.humanReviewTrustStoreDigest,
    });
    if (
      !validation.valid
      || !validation.measuredDigest
      || !validation.metadata
    ) {
      throw new Error(
        `human_review_bundle 无效：${
          validation.errors.map((item) => item.code).join(", ")
            || "UNKNOWN"
        }。`,
      );
    }
    const { candidateMedia, baselineMedia } = validation.metadata;
    return {
      valid: true,
      validator: "trusted-human-review-bundle-v1",
      metadata: {
        runId: validation.metadata.runId,
        caseId: validation.metadata.caseId,
        planId: validation.metadata.planId,
        humanReviewBundleDigest: validation.measuredDigest,
        humanReviewTrustStoreDigest:
          validation.metadata.trustStoreDigest,
        humanReviewNormalizedDecisionsDigest:
          validation.metadata.normalizedDecisionsDigest,
        humanReviewCount: validation.metadata.reviewCount,
        humanReviewCandidateSourceRunId:
          candidateMedia.sourceRunId,
        humanReviewCandidateSourcePlanId:
          candidateMedia.sourcePlanId,
        humanReviewCandidateProxySha256: candidateMedia.sha256,
        humanReviewCandidateProxyBytes: candidateMedia.bytes,
        humanReviewCandidateFfprobeDigest:
          candidateMedia.ffprobeDocumentDigest,
        humanReviewCandidateRenderConfigurationSha256:
          candidateMedia.renderConfigurationSha256,
        humanReviewCandidateRenderReceiptDigest:
          candidateMedia.renderReceiptDigest,
        humanReviewCandidateRenderTrustStoreDigest:
          candidateMedia.renderTrustStoreDigest,
        humanReviewBaselineSourceRunId:
          baselineMedia.sourceRunId,
        humanReviewBaselineSourcePlanId:
          baselineMedia.sourcePlanId,
        humanReviewBaselineProxySha256: baselineMedia.sha256,
        humanReviewBaselineProxyBytes: baselineMedia.bytes,
        humanReviewBaselineFfprobeDigest:
          baselineMedia.ffprobeDocumentDigest,
        humanReviewBaselineRenderConfigurationSha256:
          baselineMedia.renderConfigurationSha256,
        humanReviewBaselineRenderReceiptDigest:
          baselineMedia.renderReceiptDigest,
        humanReviewBaselineRenderTrustStoreDigest:
          baselineMedia.renderTrustStoreDigest,
        humanReviewAssignmentIds:
          validation.metadata.assignmentIds,
        humanReviewSessionNonces:
          validation.metadata.sessionNonces,
        humanReviewAssignmentDigests:
          validation.metadata.assignmentDigests,
        humanReviewResponseDigests:
          validation.metadata.responseDigests,
      },
    };
  }
  if (kind === "human_review_campaign") {
    if (
      context.humanReviewBundle === undefined
      || !context.trustedHumanReviewKeys?.length
      || !/^[a-f0-9]{64}$/.test(
        String(context.humanReviewTrustStoreDigest || ""),
      )
      || !/^[a-f0-9]{64}$/.test(
        String(context.expectedHumanReviewCampaignLogHead || ""),
      )
    ) {
      throw new Error(
        "human_review_campaign 缺少已验证 bundle、out-of-band 信任库或外置日志头。",
      );
    }
    const validation = validateHumanReviewCampaignEvidence(parsed, {
      trustedKeys: context.trustedHumanReviewKeys,
      reviewBundle: context.humanReviewBundle,
      expectedLogHeadDigest:
        context.expectedHumanReviewCampaignLogHead,
      expectedTrustStoreDigest:
        context.humanReviewTrustStoreDigest,
      ...(context.expectedHumanReviewCampaignRunId
        ? { expectedRunId: context.expectedHumanReviewCampaignRunId }
        : {}),
      ...(context.expectedHumanReviewCampaignCaseId
        ? { expectedCaseId: context.expectedHumanReviewCampaignCaseId }
        : {}),
      ...(context.expectedHumanReviewCampaignPlanId
        ? { expectedPlanId: context.expectedHumanReviewCampaignPlanId }
        : {}),
    });
    if (
      !validation.valid
      || !validation.measuredDigest
      || !validation.metadata
    ) {
      throw new Error(
        `human_review_campaign 无效：${
          validation.errors.map((item) => item.code).join(", ")
            || "UNKNOWN"
        }。`,
      );
    }
    return {
      valid: true,
      validator: "trusted-human-review-campaign-v1",
      metadata: {
        runId: validation.metadata.runId,
        caseId: validation.metadata.caseId,
        planId: validation.metadata.planId,
        humanReviewCampaignEvidenceDigest:
          validation.measuredDigest,
        humanReviewCampaignId: validation.metadata.campaignId,
        humanReviewCampaignBatchId: validation.metadata.batchId,
        humanReviewCampaignTrustStoreDigest:
          validation.metadata.trustStoreDigest,
        humanReviewCampaignReviewBundleDigest:
          validation.metadata.reviewBundleDigestSha256,
        humanReviewCampaignFinalLogHeadDigest:
          validation.metadata.finalLogHeadDigestSha256,
        humanReviewCampaignReviewCount:
          validation.metadata.reviewCount,
        humanReviewCampaignAssignmentIds:
          validation.metadata.assignmentIds,
        humanReviewCampaignSessionNonces:
          validation.metadata.sessionNonces,
        humanReviewCampaignAssignmentDigests:
          validation.metadata.assignmentDigests,
        humanReviewCampaignResponseDigests:
          validation.metadata.responseDigests,
        humanReviewCampaignCellCounts: {
          ...validation.metadata.cellCounts,
        },
      },
    };
  }
  if (kind === "final_choice") {
    const validation = validateEditorialFinalChoiceArtifact(parsed);
    if (!validation.valid || !validation.measuredDigest
      || !validation.metadata) {
      throw new Error(
        `final_choice 无效：${
          validation.errors.map((item) => item.code).join(", ") || "UNKNOWN"
        }。`,
      );
    }
    return {
      valid: true,
      validator: "editorial-final-choice-v1",
      metadata: {
        runId: validation.metadata.runId,
        caseId: validation.metadata.caseId,
        planId: validation.metadata.planId,
        finalChoiceDigest: validation.measuredDigest,
        finalChoiceReviewBundleDigest:
          validation.metadata.reviewBundleDigest,
        finalChoiceReviewTrustStoreDigest:
          validation.metadata.reviewTrustStoreDigest,
        finalChoiceNormalizedDecisionsDigest:
          validation.metadata.normalizedDecisionsDigest,
        finalChoiceCandidateProxySha256:
          validation.metadata.candidateProxySha256,
        finalChoiceBaselineProxySha256:
          validation.metadata.baselineProxySha256,
        finalChoiceReviewCount: validation.metadata.reviewCount,
        finalChoiceDecisiveReviewCount:
          validation.metadata.decisiveReviewCount,
        finalChoiceVoteAgreementRate:
          validation.metadata.voteAgreementRate,
        finalChoiceBlind: validation.metadata.blind,
        finalChoiceWinner: validation.metadata.winner,
        ...(validation.metadata.frozenVideoSha256
          ? {
            finalChoiceFrozenVideoSha256:
              validation.metadata.frozenVideoSha256,
          }
          : {}),
      },
    };
  }
  if (kind === "useful_inventory") {
    const record = jsonRecord(parsed, "useful_inventory");
    rejectUnknownIdentityKeys(
      record,
      [
        "version",
        "digest",
        "goal",
        "assessedAt",
        "evidenceBundleDigest",
        "mediaContentBindings",
        "curatorExecution",
        "assessments",
      ],
      "useful_inventory",
    );
    const assessments = Array.isArray(record.assessments)
      ? record.assessments
      : undefined;
    if (
      record.version !== 1
      || !/^[a-f0-9]{64}$/.test(String(record.digest || ""))
      || !/^[a-f0-9]{64}$/.test(
        String(record.evidenceBundleDigest || ""),
      )
      || !String(record.goal || "").trim()
      || !Number.isSafeInteger(record.assessedAt)
      || Number(record.assessedAt) <= 0
      || !assessments
      || assessments.length === 0
    ) {
      throw new Error("useful_inventory 不符合 v1 结构。");
    }
    if (!context.evidenceBundle) {
      throw new Error(
        "useful_inventory 语义校验缺少已验证 evidence_bundle artifact。",
      );
    }
    const machineConfiguration = requireFormalMachineConfiguration(
      context,
      "useful_inventory",
    );
    if (
      String(record.goal) !== machineConfiguration.goal
      || Number(record.assessedAt)
        !== machineConfiguration.curatorAssessedAt
    ) {
      throw new Error(
        "useful_inventory goal/assessedAt does not match machineChainConfiguration.",
      );
    }
    const evidenceBundleDigest = String(record.evidenceBundleDigest);
    if (evidenceBundleDigest !== context.evidenceBundle.digest) {
      throw new Error(
        "useful_inventory 与 evidence_bundle digest 不一致。",
      );
    }
    const mediaContentBindings = jsonRecord(
      record.mediaContentBindings,
      "useful_inventory.mediaContentBindings",
    );
    const normalizedMediaContentBindings = Object.fromEntries(
      Object.entries(mediaContentBindings)
        .map(([videoId, sha256]) => [
          videoId.trim(),
          String(sha256).trim().toLowerCase(),
        ] as const)
        .sort(([left], [right]) => left.localeCompare(right)),
    );
    if (
      Object.entries(normalizedMediaContentBindings).some(([videoId, sha256]) =>
        !videoId
        || !/^[a-f0-9]{64}$/.test(String(sha256 || ""))
      )
      || digestEvaluationIdentityDocument(normalizedMediaContentBindings)
        !== digestEvaluationIdentityDocument(
          context.evidenceBundle.materialContentBindings,
        )
    ) {
      throw new Error(
        "useful_inventory 的媒体内容 SHA 与 evidence_bundle 不一致。",
      );
    }
    const frozenCandidateById = new Map(
      context.evidenceBundle.candidates.map((candidate) => [
        candidate.candidateId,
        candidate,
      ]),
    );
    const normalizedAssessments: Array<Record<string, unknown>> = [];
    const candidateIds = new Set<string>();
    const videoIds = new Set<string>();
    const sourceOutUsByVideoId: Record<string, number> = {};
    for (const [index, assessmentValue] of assessments.entries()) {
      const assessment = jsonRecord(
        assessmentValue,
        `useful_inventory.assessments[${index}]`,
      );
      rejectUnknownIdentityKeys(
        assessment,
        [
          "candidateId",
          "videoId",
          "verdict",
          "confidence",
          "usefulRangesUs",
          "duplicateOfCandidateId",
          "narrativeRole",
          "reasonCodes",
        ],
        `useful_inventory.assessments[${index}]`,
      );
      const candidateId = String(assessment.candidateId || "").trim();
      const videoId = String(assessment.videoId || "").trim();
      const verdict = String(assessment.verdict || "");
      const confidence = assertFraction(
        assessment.confidence,
        `useful_inventory.assessments[${index}].confidence`,
      );
      const ranges = Array.isArray(assessment.usefulRangesUs)
        ? assessment.usefulRangesUs
        : undefined;
      const narrativeRole = assessment.narrativeRole;
      const reasonCodes = assertStringArray(
        assessment.reasonCodes,
        `useful_inventory.assessments[${index}].reasonCodes`,
      );
      const duplicateOfCandidateId = assessment.duplicateOfCandidateId === undefined
        ? ""
        : String(assessment.duplicateOfCandidateId).trim();
      if (
        !candidateId
        || candidateIds.has(candidateId)
        || !videoId
        || !["essential", "useful", "filler", "reject"].includes(verdict)
        || !ranges
        || typeof narrativeRole !== "string"
        || narrativeRole.length > 120
        || reasonCodes.length > 8
        || reasonCodes.some((reason) => !reason.trim())
        || (duplicateOfCandidateId
          && !candidateIds.has(duplicateOfCandidateId))
      ) {
        throw new Error(`useful_inventory.assessments[${index}] 无效。`);
      }
      let previousEndUs = -1;
      const normalizedRanges = ranges.map((rangeValue, rangeIndex) => {
        const range = jsonRecord(
          rangeValue,
          `useful_inventory.assessments[${index}].usefulRangesUs[${rangeIndex}]`,
        );
        rejectUnknownIdentityKeys(
          range,
          ["startUs", "endUs"],
          `useful_inventory.assessments[${index}].usefulRangesUs[${rangeIndex}]`,
        );
        const startUs = assertNonNegativeSafeInteger(
          range.startUs,
          `useful_inventory.assessments[${index}].usefulRangesUs[${rangeIndex}].startUs`,
        );
        const endUs = assertNonNegativeSafeInteger(
          range.endUs,
          `useful_inventory.assessments[${index}].usefulRangesUs[${rangeIndex}].endUs`,
        );
        if (endUs <= startUs || startUs <= previousEndUs) {
          throw new Error(
            `useful_inventory.assessments[${index}].usefulRangesUs 必须严格排序且互不重叠。`,
          );
        }
        previousEndUs = endUs;
        return { startUs, endUs };
      });
      const shouldHaveUsefulRanges = (
        verdict === "essential" || verdict === "useful"
      ) && confidence >= 0.55;
      if (shouldHaveUsefulRanges !== (normalizedRanges.length > 0)) {
        throw new Error(
          `useful_inventory.assessments[${index}] 的 verdict/confidence 与 usefulRangesUs 不一致。`,
        );
      }
      const frozenCandidate = frozenCandidateById.get(candidateId);
      if (
        !frozenCandidate
        || frozenCandidate.videoId !== videoId
        || normalizedRanges.some((range) =>
          range.startUs < frozenCandidate.startUs
          || range.endUs > frozenCandidate.endUs)
      ) {
        throw new Error(
          `useful_inventory.assessments[${index}] 未绑定冻结 Candidate 范围。`,
        );
      }
      candidateIds.add(candidateId);
      videoIds.add(videoId);
      sourceOutUsByVideoId[videoId] = Math.max(
        sourceOutUsByVideoId[videoId] || 0,
        ...normalizedRanges.map((range) => range.endUs),
      );
      normalizedAssessments.push({
        candidateId,
        videoId,
        verdict,
        confidence,
        usefulRangesUs: normalizedRanges,
        ...(duplicateOfCandidateId ? { duplicateOfCandidateId } : {}),
        narrativeRole,
        reasonCodes,
      });
    }
    if (
      candidateIds.size !== frozenCandidateById.size
      || [...frozenCandidateById.keys()].some((candidateId) =>
        !candidateIds.has(candidateId))
    ) {
      throw new Error(
        "useful_inventory 必须精确评估 evidence_bundle 的全部 Candidate。",
      );
    }
    const measuredDigest = createHash("sha256")
      .update(JSON.stringify({
        version: 1,
        goal: String(record.goal),
        evidenceBundleDigest,
        mediaContentBindings: normalizedMediaContentBindings,
        assessments: normalizedAssessments,
      }), "utf8")
      .digest("hex");
    if (measuredDigest !== record.digest) {
      throw new Error("useful_inventory digest 与 canonical 内容不一致。");
    }
    const frozenCandidates = buildEditorialEvidenceCandidates(
      context.evidenceBundle,
    ).candidates;
    const curatorPrompt = buildUsefulContentCuratorPrompt({
      goal: machineConfiguration.goal,
      candidates: frozenCandidates,
    });
    const curatorTrace = validateRecomputedFormalExecutionTrace(
      record.curatorExecution,
      {
        stage: "curator",
        prompt: curatorPrompt,
        schema: USEFUL_CONTENT_INVENTORY_SCHEMA,
        sampling: machineConfiguration.sampling,
        upstreamBindings: {
          evidenceBundleDigestSha256: evidenceBundleDigest,
          mediaContentBindingsDigestSha256:
            digestEditorialMediaContentBindingsForExecution(
              normalizedMediaContentBindings,
            ),
        },
      },
    );
    assertExactModelOutputSchema(
      curatorTrace.trace.parsedOutput,
      USEFUL_CONTENT_INVENTORY_SCHEMA,
      "curatorExecution.parsedOutput",
    );
    const parsedInventory = parseUsefulContentInventory(
      curatorTrace.trace.parsedOutput,
      frozenCandidates,
      {
        goal: String(record.goal),
        assessedAt: Number(record.assessedAt),
        evidenceBundleDigest,
        mediaContentBindings: normalizedMediaContentBindings,
      },
    );
    if (!parsedInventory.inventory || parsedInventory.errors.length > 0) {
      throw new Error(
        `curatorExecution.parsedOutput is invalid: ${
          parsedInventory.errors.join(", ") || "missing inventory"
        }`,
      );
    }
    assertCanonicalEqual(
      {
        version: 1,
        digest: measuredDigest,
        goal: String(record.goal),
        assessedAt: Number(record.assessedAt),
        evidenceBundleDigest,
        mediaContentBindings: normalizedMediaContentBindings,
        assessments: normalizedAssessments,
      },
      parsedInventory.inventory,
      "useful_inventory",
    );
    const usefulCandidates = normalizedAssessments
      .filter((assessment) =>
        (assessment.usefulRangesUs as unknown[]).length > 0)
      .map((assessment) => ({
        candidateId: assessment.candidateId,
        videoId: assessment.videoId,
        verdict: assessment.verdict,
        narrativeRole: assessment.narrativeRole,
        reasonCodes: assessment.reasonCodes,
      }));
    return {
      valid: true,
      validator: "useful-content-inventory-v1",
      metadata: {
        inventoryDigest: measuredDigest,
        goal: String(record.goal),
        evidenceBundleDigest,
        mediaContentBindings: normalizedMediaContentBindings,
        mediaContentDigest:
          digestEvaluationIdentityDocument(normalizedMediaContentBindings),
        usefulCandidatesDigest:
          digestEvaluationIdentityDocument(usefulCandidates),
        candidateIds: [...candidateIds].sort(),
        referenceVideoIds: [...videoIds].sort(),
        sourceOutUsByVideoId,
        curatorIdentity: curatorTrace.summary.identity,
        curatorStage: "curator",
        curatorIdentityDigest: curatorTrace.summary.identityDigest,
        curatorSeed: curatorTrace.summary.seed,
        curatorPromptDigest:
          curatorTrace.summary.promptDigestSha256,
        curatorInputDigest:
          curatorTrace.summary.inputDigestSha256,
        curatorOutputDigest:
          curatorTrace.summary.outputDigestSha256,
        curatorExecutionDigest:
          curatorTrace.summary.executionDigestSha256,
        curatorServerReportedModel:
          curatorTrace.summary.serverReportedModel,
        curatorUpstreamBindings:
          curatorTrace.summary.upstreamBindings,
        machineChainConfigurationDigest:
          digestEditorialDevMachineConfiguration(machineConfiguration),
      },
    };
  }
  if (kind === "edit_plan") {
    const planRecord = jsonRecord(parsed, "edit_plan");
    rejectUnknownIdentityKeys(
      planRecord,
      [
        "id",
        "version",
        "revision",
        "parentPlanId",
        "sessionId",
        "status",
        "canvas",
        "color",
        "targetDurationUs",
        "actualDurationUs",
        "tracks",
        "transitions",
        "emotionSegments",
        "provenance",
        "validation",
      ],
      "edit_plan",
    );
    const embeddedValidation = jsonRecord(
      planRecord.validation,
      "edit_plan.validation",
    );
    rejectUnknownIdentityKeys(
      embeddedValidation,
      ["valid", "warnings", "errors"],
      "edit_plan.validation",
    );
    if (
      !["validated", "rendered", "exported"].includes(
        String(planRecord.status || ""),
      )
      || !Array.isArray(planRecord.tracks)
      || !Array.isArray(planRecord.transitions)
      || embeddedValidation.valid !== true
      || !Array.isArray(embeddedValidation.warnings)
      || !Array.isArray(embeddedValidation.errors)
      || embeddedValidation.errors.length > 0
    ) {
      throw new Error(
        "EditPlan 必须是无内嵌错误的 validated/rendered/exported v1 artifact。",
      );
    }
    const plan = planRecord as unknown as EditPlan;
    const validation = validateEditPlan(plan, {
      sourceExists: () => true,
    });
    if (!validation.valid) {
      throw new Error(
        `EditPlan 校验失败：${validation.errors
          .map((issue) => issue.code)
        .join(", ")}`,
      );
    }
    const videoTrack = plan.tracks.find((track) => track.kind === "video");
    const clips = videoTrack?.kind === "video" ? videoTrack.items : [];
    if (clips.length === 0) {
      throw new Error("EditPlan 缺少可绑定到当前素材的视频片段。");
    }
    if (clips.some((clip) => !String(clip.candidateId || "").trim())) {
      throw new Error("正式 EditPlan 的每个视频片段都必须绑定 candidateId。");
    }
    const provenance = jsonRecord(
      planRecord.provenance,
      "edit_plan.provenance",
    );
    rejectUnknownIdentityKeys(
      provenance,
      [
        "goal",
        "genre",
        "methodologyIds",
        "generatedAt",
        "plannerProvider",
        "plannerModel",
        "plannerRevision",
        "plannerSeed",
        "plannerInputDigest",
        "plannerOutput",
        "plannerExecution",
        "storyOutline",
        "usefulContent",
        "materialAudit",
        "scriptReview",
        "evidenceQuality",
        "variant",
      ],
      "edit_plan.provenance",
    );
    const plannerIdentity = {
      provider: String(provenance.plannerProvider || "").trim(),
      model: String(provenance.plannerModel || "").trim(),
      revision: String(provenance.plannerRevision || "").trim(),
    };
    if (
      !plannerIdentity.provider
      || !plannerIdentity.model
      || !plannerIdentity.revision
    ) {
      throw new Error(
        "正式 EditPlan 必须绑定 Planner provider/model/revision。",
      );
    }
    const plannerSeed = Number(provenance.plannerSeed);
    const plannerInputDigest = String(
      provenance.plannerInputDigest || "",
    );
    if (
      !Number.isSafeInteger(plannerSeed)
      || plannerSeed < 0
      || plannerSeed > 0xffff_ffff
    ) {
      throw new Error(
        "正式 EditPlan 必须绑定 0～4294967295 的 Planner seed。",
      );
    }
    if (!/^[a-f0-9]{64}$/.test(plannerInputDigest)) {
      throw new Error(
        "正式 EditPlan 必须绑定精确 Planner 输入的 SHA-256。",
      );
    }
    const usefulContent = jsonRecord(
      provenance.usefulContent,
      "edit_plan.provenance.usefulContent",
    );
    rejectUnknownIdentityKeys(
      usefulContent,
      [
        "inventoryDigest",
        "retention",
        "evidenceBundleDigest",
        "mediaContentBindings",
        "evaluationRound",
        "reviewArtifactSha256",
        "reviewScriptSha256",
      ],
      "edit_plan.provenance.usefulContent",
    );
    const inventoryDigest = String(usefulContent.inventoryDigest || "");
    const evidenceBundleDigest = String(
      usefulContent.evidenceBundleDigest || "",
    );
    const mediaContentBindings = jsonRecord(
      usefulContent.mediaContentBindings,
      "edit_plan.provenance.usefulContent.mediaContentBindings",
    );
    const retention = validateUsefulRetentionMetrics(
      usefulContent.retention,
      "edit_plan.provenance.usefulContent.retention",
    );
    if (!context.usefulInventory) {
      throw new Error(
        "EditPlan 语义校验缺少已验证 useful_inventory artifact。",
      );
    }
    const machineConfiguration = requireFormalMachineConfiguration(
      context,
      "edit_plan",
    );
    if (
      context.usefulInventory.digest !== inventoryDigest
      || context.usefulInventory.goal !== String(plan.provenance.goal || "")
      || context.usefulInventory.evidenceBundleDigest
        !== evidenceBundleDigest
      || digestEvaluationIdentityDocument(
        context.usefulInventory.mediaContentBindings,
      ) !== digestEvaluationIdentityDocument(mediaContentBindings)
    ) {
      throw new Error(
        "EditPlan 与 useful_inventory 的 digest/goal/evidence/media 身份不一致。",
      );
    }
    if (
      plan.provenance.goal !== machineConfiguration.goal
      || plan.id !== machineConfiguration.planId
      || plan.sessionId !== machineConfiguration.sessionId
      || plan.provenance.generatedAt
        !== machineConfiguration.generatedAt
      || plan.targetDurationUs
        !== machineConfiguration.targetDurationUs
      || digestEvaluationIdentityDocument(plan.canvas)
        !== digestEvaluationIdentityDocument(machineConfiguration.canvas)
      || digestEvaluationIdentityDocument(plan.provenance.methodologyIds)
        !== digestEvaluationIdentityDocument(
          machineConfiguration.methodologyIds,
        )
      || retention.minimumRecall
        !== machineConfiguration.minimumUsefulContentRecall
    ) {
      throw new Error(
        "EditPlan does not match the frozen machineChainConfiguration.",
      );
    }
    if (
      !/^[a-f0-9]{64}$/.test(evidenceBundleDigest)
      || Object.keys(mediaContentBindings).length === 0
      || Object.entries(mediaContentBindings).some(([videoId, sha256]) =>
        !videoId || !/^[a-f0-9]{64}$/.test(String(sha256 || "")))
    ) {
      throw new Error(
        "EditPlan 缺少有效 evidenceBundleDigest 或媒体内容 SHA。",
      );
    }
    if (retention.minimumRecall < 0.85) {
      throw new Error("正式 EditPlan 的 minimumRecall 必须至少为 0.85。");
    }
    const assessmentById = new Map(
      context.usefulInventory.assessments.map((assessment) => [
        assessment.candidateId,
        assessment,
      ]),
    );
    if (plan.provenance.storyOutline) {
      const referencedCandidates = plan.provenance.storyOutline.chapters
        .flatMap((chapter) => chapter.candidateIds);
      if (
        referencedCandidates.some((candidateId) =>
          !assessmentById.has(rootEditorialCandidateId(candidateId)))
      ) {
        throw new Error(
          "EditPlan storyOutline 引用了 useful_inventory 外的 Candidate。",
        );
      }
    }
    for (const [index, clip] of clips.entries()) {
      const match = /^(.*)::useful-(\d+)$/.exec(
        String(clip.candidateId || ""),
      );
      const assessment = match ? assessmentById.get(match[1]) : undefined;
      const usefulRangeIndex = match ? Number(match[2]) - 1 : -1;
      const usefulRange = assessment?.usefulRangesUs[usefulRangeIndex];
      if (
        !assessment
        || !Number.isSafeInteger(usefulRangeIndex)
        || usefulRangeIndex < 0
        || !usefulRange
        || clip.candidateId
          !== `${assessment.candidateId}::useful-${usefulRangeIndex + 1}`
        || clip.videoId !== assessment.videoId
        || clip.sourceInUs < usefulRange.startUs
        || clip.sourceOutUs > usefulRange.endUs
      ) {
        throw new Error(
          `EditPlan tracks.video.items[${index}] 未绑定真实 useful candidate 范围。`,
        );
      }
    }
    const expectedRetention = calculateUsefulRetention(
      plan,
      context.usefulInventory,
      retention.minimumRecall,
    );
    const planVideoDurationUs = clips.reduce(
      (total, clip) => total + Math.round(
        (clip.sourceOutUs - clip.sourceInUs) / clip.speed,
      ),
      0,
    );
    if (
      !/^[a-f0-9]{64}$/.test(inventoryDigest)
      || retention.inventoryDigest !== inventoryDigest
      || retention.planVideoDurationUs !== planVideoDurationUs
      || retention.feasibleAtTargetDuration
        !== (plan.targetDurationUs >= retention.requiredUsefulDurationUs)
      || digestEvaluationIdentityDocument(retention)
        !== digestEvaluationIdentityDocument(expectedRetention)
    ) {
      throw new Error(
        "EditPlan usefulContent 身份、时长或可行性与当前计划不一致。",
      );
    }
    const materialAudit = jsonRecord(
      provenance.materialAudit,
      "edit_plan.provenance.materialAudit",
    );
    rejectUnknownIdentityKeys(
      materialAudit,
      [
        "version",
        "sourceCount",
        "analyzedSourceCount",
        "assessedSourceCount",
        "includedSourceCount",
        "excludedSourceCount",
        "completeness",
        "complete",
        "decisions",
        "createdAt",
      ],
      "edit_plan.provenance.materialAudit",
    );
    const auditCounts = [
      "sourceCount",
      "analyzedSourceCount",
      "assessedSourceCount",
      "includedSourceCount",
      "excludedSourceCount",
    ].map((field) =>
      assertNonNegativeSafeInteger(
        materialAudit[field],
        `edit_plan.provenance.materialAudit.${field}`,
      ));
    const auditDecisions = Array.isArray(materialAudit.decisions)
      ? materialAudit.decisions
      : undefined;
    if (
      materialAudit.version !== 1
      || materialAudit.complete !== true
      || assertFraction(
        materialAudit.completeness,
        "edit_plan.provenance.materialAudit.completeness",
      ) !== 1
      || !Number.isSafeInteger(materialAudit.createdAt)
      || Number(materialAudit.createdAt) <= 0
      || Number(materialAudit.createdAt)
        !== machineConfiguration.generatedAt
      || !auditDecisions
      || auditDecisions.length === 0
      || auditCounts[0] !== auditDecisions.length
      || auditCounts[1] !== auditCounts[0]
      || auditCounts[2] !== auditCounts[0]
      || auditCounts[3] + auditCounts[4] !== auditCounts[0]
    ) {
      throw new Error("EditPlan materialAudit 不完整。");
    }
    const auditedVideoIds = new Set<string>();
    let includedDecisionCount = 0;
    let excludedDecisionCount = 0;
    for (const [index, decisionValue] of auditDecisions.entries()) {
      const decision = jsonRecord(
        decisionValue,
        `edit_plan.provenance.materialAudit.decisions[${index}]`,
      );
      rejectUnknownIdentityKeys(
        decision,
        [
          "videoId",
          "chronologyIndex",
          "decision",
          "reason",
          "candidateCount",
          "usefulCandidateCount",
          "selectedCandidateIds",
          "selectedDurationUs",
        ],
        `edit_plan.provenance.materialAudit.decisions[${index}]`,
      );
      const videoId = String(decision.videoId || "").trim();
      const selectedCandidateIds = assertUniqueNonEmptyStringArray(
        decision.selectedCandidateIds,
        `edit_plan.provenance.materialAudit.decisions[${index}].selectedCandidateIds`,
      );
      const candidateCount = assertNonNegativeSafeInteger(
        decision.candidateCount,
        `edit_plan.provenance.materialAudit.decisions[${index}].candidateCount`,
      );
      const usefulCandidateCount = assertNonNegativeSafeInteger(
        decision.usefulCandidateCount,
        `edit_plan.provenance.materialAudit.decisions[${index}].usefulCandidateCount`,
      );
      const selectedDurationUs = assertNonNegativeSafeInteger(
        decision.selectedDurationUs,
        `edit_plan.provenance.materialAudit.decisions[${index}].selectedDurationUs`,
      );
      const selectedClips = clips.filter((clip) => clip.videoId === videoId);
      const inventoryAssessments = context.usefulInventory.assessments.filter(
        (assessment) => assessment.videoId === videoId,
      );
      const expectedUsefulCandidateCount = inventoryAssessments.filter(
        (assessment) => assessment.usefulRangesUs.length > 0,
      ).length;
      const actualSelectedCandidateIds = [
        ...new Set(selectedClips.map((clip) => String(clip.candidateId))),
      ];
      const actualSelectedDurationUs = selectedClips.reduce(
        (total, clip) => total + Math.round(
          (clip.sourceOutUs - clip.sourceInUs) / clip.speed,
        ),
        0,
      );
      const decisionKind = String(decision.decision || "");
      if (decisionKind === "included") includedDecisionCount += 1;
      if (decisionKind === "excluded") excludedDecisionCount += 1;
      if (
        !videoId
        || auditedVideoIds.has(videoId)
        || decision.chronologyIndex !== index
        || !["included", "excluded"].includes(decisionKind)
        || !String(decision.reason || "").trim()
        || candidateCount !== inventoryAssessments.length
        || usefulCandidateCount !== expectedUsefulCandidateCount
        || JSON.stringify([...selectedCandidateIds].sort())
          !== JSON.stringify(actualSelectedCandidateIds.sort())
        || selectedDurationUs !== actualSelectedDurationUs
        || (decisionKind === "included" && selectedClips.length === 0)
        || (decisionKind === "excluded" && selectedClips.length > 0)
      ) {
        throw new Error(
          `edit_plan.provenance.materialAudit.decisions[${index}] 与当前计划不一致。`,
        );
      }
      auditedVideoIds.add(videoId);
    }
    if (
      includedDecisionCount !== auditCounts[3]
      || excludedDecisionCount !== auditCounts[4]
    ) {
      throw new Error("EditPlan materialAudit 汇总计数不一致。");
    }
    if (!context.evidenceBundle) {
      throw new Error(
        "formal EditPlan verification requires the verified evidence_bundle.",
      );
    }
    const curatorExecution = validateEditorialModelExecutionTrace(
      context.usefulInventory.curatorExecution,
      { stage: "curator" },
    );
    const sourceVideoIds = auditDecisions.map((decisionValue) =>
      String((decisionValue as Record<string, unknown>).videoId));
    const sourcePaths: Record<string, string> = {};
    for (const clip of clips) {
      const existing = sourcePaths[clip.videoId];
      if (existing !== undefined && existing !== clip.sourcePath) {
        throw new Error(
          `EditPlan videoId=${clip.videoId} is bound to multiple source paths.`,
        );
      }
      sourcePaths[clip.videoId] = clip.sourcePath;
    }
    const evidenceCandidates = buildEditorialEvidenceCandidates(
      context.evidenceBundle,
      sourcePaths,
    );
    const formalCandidates = usefulCandidatesFromInventory(
      evidenceCandidates.candidates,
      context.usefulInventory,
    );
    const plannerPrompt = buildVlogPlannerPrompt({
      goal: machineConfiguration.goal,
      targetDurationUs: machineConfiguration.targetDurationUs,
      candidates: formalCandidates,
      sourceVideoIds,
      sourceAssessmentSummaries: summarizeUsefulInventoryBySource(
        context.usefulInventory,
        sourceVideoIds,
      ),
      minimumUsefulContentRecall:
        machineConfiguration.minimumUsefulContentRecall,
      uniqueUsefulDurationUs: sumEditorialUsefulRangesUs(
        context.usefulInventory.assessments,
      ),
      methodologySummaries: machineConfiguration.methodologyIds,
    });
    const plannerTrace = validateRecomputedFormalExecutionTrace(
      provenance.plannerExecution,
      {
        stage: "planner",
        operatorDeclaredIdentity: plannerIdentity,
        seed: plannerSeed,
        inputDigestSha256: plannerInputDigest,
        prompt: plannerPrompt,
        schema: VLOG_PLANNER_OUTPUT_SCHEMA,
        sampling: machineConfiguration.sampling,
        upstreamBindings: {
          evidenceBundleDigestSha256: evidenceBundleDigest,
          inventoryDigestSha256: inventoryDigest,
          curatorOutputDigestSha256:
            curatorExecution.outputDigestSha256,
        },
      },
    );
    assertExactModelOutputSchema(
      plannerTrace.trace.parsedOutput,
      VLOG_PLANNER_OUTPUT_SCHEMA,
      "plannerExecution.parsedOutput",
    );
    const plannerOutput = jsonRecord(
      provenance.plannerOutput,
      "edit_plan.provenance.plannerOutput",
    );
    rejectUnknownIdentityKeys(
      plannerOutput,
      [
        "selections",
        "voiceover",
        "promptDigestSha256",
        "inputDigestSha256",
        "seed",
        "provider",
        "model",
        "revision",
      ],
      "edit_plan.provenance.plannerOutput",
    );
    const parsedPlanner = parseVlogPlannerOutput(
      plannerTrace.trace.parsedOutput,
      formalCandidates,
      sourceVideoIds,
    );
    if (
      parsedPlanner.errors.length > 0
      || parsedPlanner.selections.length === 0
    ) {
      throw new Error(
        `plannerExecution.parsedOutput is invalid: ${
          parsedPlanner.errors.join(", ") || "no selections"
        }`,
      );
    }
    if (parsedPlanner.voiceovers.length > 0) {
      throw new Error(
        "formal Dev machine artifacts cannot contain Planner voiceover output before attested TTS is implemented.",
      );
    }
    const generatedAt = Number(provenance.generatedAt);
    if (!Number.isSafeInteger(generatedAt) || generatedAt <= 0) {
      throw new Error("EditPlan provenance.generatedAt must be positive.");
    }
    const expectedCompiledPlan = compileEditPlan(
      parsedPlanner.selections,
      buildEditorialEditPlanSources(
        formalCandidates,
        evidenceCandidates.shotSources,
      ),
      {
        planId: machineConfiguration.planId,
        sessionId: machineConfiguration.sessionId,
        targetDurationUs: machineConfiguration.targetDurationUs,
        canvas: structuredClone(machineConfiguration.canvas),
        goal: machineConfiguration.goal,
        methodologyIds: machineConfiguration.methodologyIds,
        generatedAt: machineConfiguration.generatedAt,
        plannerProvider: plannerIdentity.provider,
        plannerModel: plannerIdentity.model,
        plannerRevision: plannerIdentity.revision,
        plannerSeed,
        plannerInputDigest,
        voiceovers: parsedPlanner.voiceovers,
        sourceExists: () => true,
      },
    );
    if (!expectedCompiledPlan.validation.valid) {
      throw new Error(
        `plannerExecution.parsedOutput cannot compile: ${
          expectedCompiledPlan.validation.errors
            .map((issue) => issue.code)
            .join(", ")
        }`,
      );
    }
    assertCanonicalEqual(
      buildEditorialPlannerCompiledPlanProjection(plan),
      buildEditorialPlannerCompiledPlanProjection(expectedCompiledPlan),
      "EditPlan compiled Planner projection",
    );
    assertCanonicalEqual(
      {
        selections: plannerOutput.selections,
        voiceover: plannerOutput.voiceover,
      },
      {
        selections: parsedPlanner.selections,
        voiceover: parsedPlanner.voiceovers,
      },
      "EditPlan planner selections",
    );
    if (
      plannerOutput.promptDigestSha256
        !== plannerTrace.trace.promptDigestSha256
      || plannerOutput.inputDigestSha256
        !== plannerTrace.trace.inputDigestSha256
      || plannerOutput.seed !== plannerTrace.trace.seed
      || plannerOutput.provider
        !== plannerTrace.trace.operatorDeclaredIdentity.provider
      || plannerOutput.model
        !== plannerTrace.trace.operatorDeclaredIdentity.model
      || plannerOutput.revision
        !== plannerTrace.trace.operatorDeclaredIdentity.revision
    ) {
      throw new Error(
        "EditPlan plannerOutput legacy mirrors do not match plannerExecution.",
      );
    }
    assertCanonicalEqual(
      auditDecisions.map((decisionValue) => {
        const decision = decisionValue as Record<string, unknown>;
        return {
          videoId: decision.videoId,
          decision: decision.decision,
          reason: decision.reason,
        };
      }),
      parsedPlanner.sourceDecisions,
      "EditPlan materialAudit source decisions",
    );
    const scriptReview = jsonRecord(
      provenance.scriptReview,
      "edit_plan.provenance.scriptReview",
    );
    rejectUnknownIdentityKeys(
      scriptReview,
      [
        "status",
        "round",
        "maxRounds",
        "targetScore",
        "review",
        "runId",
        "completedAt",
      ],
      "edit_plan.provenance.scriptReview",
    );
    const planRunId = String(scriptReview.runId || "").trim();
    const reviewRound = assertNonNegativeSafeInteger(
      scriptReview.round,
      "edit_plan.provenance.scriptReview.round",
    );
    const reviewMaxRounds = assertNonNegativeSafeInteger(
      scriptReview.maxRounds,
      "edit_plan.provenance.scriptReview.maxRounds",
    );
    const reviewTargetScore = Number(scriptReview.targetScore);
    const reviewCompletedAt = Number(scriptReview.completedAt);
    const embeddedReviewRecord = jsonRecord(
      scriptReview.review,
      "edit_plan.provenance.scriptReview.review",
    );
    const expectedEditScript = buildEditScriptArtifact(
      plan,
      context.usefulInventory,
      retention,
    );
    const embeddedReview = validateEditScriptReviewArtifact(
      embeddedReviewRecord,
      {
        editPlan: plan,
        editScript: expectedEditScript,
        usefulInventory: context.usefulInventory,
        machineChainConfiguration: machineConfiguration,
      },
    );
    const reviewVerdict = String(embeddedReviewRecord.verdict || "");
    const reviewStatus = String(scriptReview.status || "");
    if (
      !HUMAN_REVIEW_CAMPAIGN_RUN_ID_PATTERN.test(planRunId)
      || reviewRound !== 1
      || reviewMaxRounds !== 1
      || reviewTargetScore !== 85
      || !Number.isSafeInteger(reviewCompletedAt)
      || reviewCompletedAt <= 0
      || reviewCompletedAt !== Number(embeddedReviewRecord.createdAt)
      || reviewStatus
        !== (reviewVerdict === "pass" ? "passed" : "pending")
      || embeddedReview.planId !== plan.id
      || embeddedReview.scriptSha256 !== expectedEditScript.sha256
      || embeddedReview.inventoryDigest !== inventoryDigest
      || embeddedReview.metricsDigest
        !== digestEvaluationIdentityDocument(retention)
    ) {
      throw new Error(
        "EditPlan scriptReview 未绑定当前 run/plan/inventory/metrics/Critic review。",
      );
    }
    const sourceBindings: Record<string, string> = {};
    const sourcePathByVideoId = new Map<string, string>();
    const sourceOutUsByVideoId: Record<string, number> = {};
    for (const clip of clips) {
      const existing = sourcePathByVideoId.get(clip.videoId);
      const normalizedSourcePath = path.win32.isAbsolute(clip.sourcePath)
        ? path.win32.normalize(clip.sourcePath).toLocaleLowerCase("en-US")
        : path.posix.normalize(clip.sourcePath);
      if (existing && existing !== normalizedSourcePath) {
        throw new Error(
          `EditPlan videoId=${clip.videoId} 绑定了多个 sourcePath。`,
        );
      }
      sourcePathByVideoId.set(clip.videoId, normalizedSourcePath);
      sourceOutUsByVideoId[clip.videoId] = Math.max(
        sourceOutUsByVideoId[clip.videoId] || 0,
        clip.sourceOutUs,
      );
      sourceBindings[clip.videoId] = editorialMaterialSourceBindingDigest(
        clip.videoId,
        clip.sourcePath,
      );
    }
    const videoSourcePaths = new Set(sourcePathByVideoId.values());
    for (const track of plan.tracks) {
      if (track.kind !== "audio") continue;
      for (const audio of track.items) {
        if (audio.kind !== "original" && audio.sourcePath) {
          throw new Error(
            "正式 EditPlan 暂不接受未纳入资产清单的外部音乐或旁白文件。",
          );
        }
        if (audio.kind !== "original" || !audio.sourcePath) continue;
        const normalizedAudioPath = path.win32.isAbsolute(audio.sourcePath)
          ? path.win32.normalize(audio.sourcePath).toLocaleLowerCase("en-US")
          : path.posix.normalize(audio.sourcePath);
        if (!videoSourcePaths.has(normalizedAudioPath)) {
          throw new Error("EditPlan 原声轨引用了当前视频片段之外的素材。");
        }
        const sourceVideoId = [...sourcePathByVideoId.entries()].find(
          ([, sourcePath]) => sourcePath === normalizedAudioPath,
        )?.[0];
        if (sourceVideoId) {
          sourceOutUsByVideoId[sourceVideoId] = Math.max(
            sourceOutUsByVideoId[sourceVideoId] || 0,
            audio.sourceOutUs,
          );
        }
      }
    }
    for (const track of plan.tracks) {
      if (track.kind !== "overlay") continue;
      if (track.items.some((overlay) => Boolean(overlay.assetPath))) {
        throw new Error(
          "正式 EditPlan 暂不接受未纳入资产清单的外部 overlay 文件。",
        );
      }
    }
    if (plan.color?.lut) {
      const lutMetadata = await lstat(plan.color.lut.sourcePath).catch(
        () => undefined,
      );
      if (
        !lutMetadata
        || !lutMetadata.isFile()
        || lutMetadata.isSymbolicLink()
        || lutMetadata.size !== plan.color.lut.fileSize
        || Math.abs(lutMetadata.mtimeMs - plan.color.lut.mtimeMs) > 1
        || await sha256File(plan.color.lut.sourcePath)
          !== plan.color.lut.sha256
      ) {
        throw new Error("EditPlan LUT 身份与当前普通文件不一致。");
      }
    }
    const proxySpec = proxyVideoSpecForCanvas(plan.canvas);
    const finalSpec = finalVideoSpecForCanvas(plan.canvas);
    return {
      valid: true,
      validator: "edit-plan-validator-v1",
      metadata: {
        planId: String(plan.id || ""),
        goal: String(plan.provenance.goal || ""),
        sourceBindings,
        auditedVideoIds: [...auditedVideoIds],
        sourceOutUsByVideoId,
        videoIds: [...sourcePathByVideoId.keys()].sort(),
        inventoryDigest,
        evidenceBundleDigest,
        mediaContentBindings: mediaContentBindings as Record<string, string>,
        mediaContentDigest:
          digestEvaluationIdentityDocument(mediaContentBindings),
        plannerIdentityDigest:
          digestEvaluationIdentityDocument(plannerIdentity),
        plannerSeed,
        plannerIdentity: plannerTrace.summary.identity,
        plannerStage: "planner",
        plannerPromptDigest:
          plannerTrace.summary.promptDigestSha256,
        plannerInputDigest,
        plannerOutputDigest:
          plannerTrace.summary.outputDigestSha256,
        plannerExecutionDigest:
          plannerTrace.summary.executionDigestSha256,
        plannerServerReportedModel:
          plannerTrace.summary.serverReportedModel,
        plannerUpstreamBindings:
          plannerTrace.summary.upstreamBindings,
        machineChainConfigurationDigest:
          digestEditorialDevMachineConfiguration(machineConfiguration),
        planRunId,
        embeddedScriptEvaluationDigest:
          digestEvaluationIdentityDocument(embeddedReviewRecord),
        embeddedCriticIdentityDigest: embeddedReview.criticIdentityDigest,
        embeddedCriticExecutionIdentity:
          embeddedReview.criticExecutionSummary.identity,
        embeddedCriticStage: "critic",
        embeddedCriticSeed:
          embeddedReview.criticExecutionSummary.seed,
        embeddedCriticPromptDigest:
          embeddedReview.criticExecutionSummary.promptDigestSha256,
        embeddedCriticInputDigest:
          embeddedReview.criticExecutionSummary.inputDigestSha256,
        embeddedCriticOutputDigest:
          embeddedReview.criticExecutionSummary.outputDigestSha256,
        embeddedCriticExecutionDigest:
          embeddedReview.criticExecutionSummary.executionDigestSha256,
        embeddedCriticServerReportedModel:
          embeddedReview.criticExecutionSummary.serverReportedModel,
        embeddedCriticUpstreamBindings:
          embeddedReview.criticExecutionSummary.upstreamBindings,
        embeddedReviewScriptSha256: embeddedReview.scriptSha256,
        metricsDigest: digestEvaluationIdentityDocument(retention),
        proxyPlanDigest: digestEvaluationIdentityDocument({
          ...plan,
          status: "validated",
        }),
        planProjectionDigest: digestEvaluationIdentityDocument(
          buildEditScriptPlanProjection(plan),
        ),
        targetDurationUs: plan.targetDurationUs,
        actualDurationSec: plan.actualDurationUs / 1_000_000,
        canvasFps: plan.canvas.fps,
        proxyWidth: proxySpec.width,
        proxyHeight: proxySpec.height,
        proxyFps: proxySpec.fps,
        finalWidth: finalSpec.width,
        finalHeight: finalSpec.height,
        finalFps: finalSpec.fps,
      },
    };
  }
  if (kind === "edit_script") {
    const record = jsonRecord(parsed, "edit_script");
    rejectUnknownIdentityKeys(
      record,
      [
        "version",
        "planId",
        "sha256",
        "goal",
        "evidenceBundleDigest",
        "mediaContentBindings",
        "targetDurationUs",
        "actualDurationUs",
        "canvas",
        "color",
        "storyOutline",
        "clips",
        "voiceovers",
        "audio",
        "captionCues",
        "overlays",
        "transitions",
        "materialAudit",
        "usefulCandidates",
        "deterministicMetrics",
      ],
      "edit_script",
    );
    const scriptSha256 = String(record.sha256 || "");
    const { sha256: _scriptSha256, ...canonical } = record;
    const measuredScriptSha256 =
      digestEvaluationIdentityDocument(canonical);
    const planId = String(record.planId || "").trim();
    const evidenceBundleDigest = String(
      record.evidenceBundleDigest || "",
    );
    const mediaContentBindings = jsonRecord(
      record.mediaContentBindings,
      "edit_script.mediaContentBindings",
    );
    const targetDurationUs = assertNonNegativeSafeInteger(
      record.targetDurationUs,
      "edit_script.targetDurationUs",
    );
    const actualDurationUs = assertNonNegativeSafeInteger(
      record.actualDurationUs,
      "edit_script.actualDurationUs",
    );
    const canvas = jsonRecord(record.canvas, "edit_script.canvas");
    rejectUnknownIdentityKeys(
      canvas,
      ["width", "height", "fps"],
      "edit_script.canvas",
    );
    const clips = Array.isArray(record.clips) ? record.clips : undefined;
    if (
      record.version !== 1
      || !planId
      || !String(record.goal || "").trim()
      || !/^[a-f0-9]{64}$/.test(evidenceBundleDigest)
      || Object.keys(mediaContentBindings).length === 0
      || Object.entries(mediaContentBindings).some(([videoId, sha256]) =>
        !videoId || !/^[a-f0-9]{64}$/.test(String(sha256 || "")))
      || !/^[a-f0-9]{64}$/.test(scriptSha256)
      || scriptSha256 !== measuredScriptSha256
      || targetDurationUs <= 0
      || actualDurationUs <= 0
      || !Number.isSafeInteger(canvas.width)
      || Number(canvas.width) <= 0
      || !Number.isSafeInteger(canvas.height)
      || Number(canvas.height) <= 0
      || !Number.isFinite(canvas.fps)
      || Number(canvas.fps) <= 0
      || !clips
      || clips.length === 0
      || !Array.isArray(record.voiceovers)
      || !Array.isArray(record.audio)
      || !Array.isArray(record.captionCues)
      || !Array.isArray(record.overlays)
      || !Array.isArray(record.transitions)
      || !Array.isArray(record.usefulCandidates)
    ) {
      throw new Error("edit_script 不符合 v1 结构或内容 digest 无效。");
    }
    const videoIds = new Set<string>();
    const referenceVideoIds = new Set<string>();
    const clipIds = new Set<string>();
    const candidateIds = new Set<string>();
    const selectedCandidates: Array<{
      candidateId: string;
      videoId: string;
    }> = [];
    let computedDurationUs = 0;
    let planVideoDurationUs = 0;
    for (const [index, clipValue] of clips.entries()) {
      const clip = jsonRecord(clipValue, `edit_script.clips[${index}]`);
      rejectUnknownIdentityKeys(
        clip,
        [
          "index",
          "clipId",
          "candidateId",
          "shotId",
          "videoId",
          "sourceInUs",
          "sourceOutUs",
          "timelineInUs",
          "durationUs",
          "speed",
          "volume",
          "crop",
          "transform",
          "selectionReason",
          "event",
          "dialogue",
          "captions",
          "emotion",
        ],
        `edit_script.clips[${index}]`,
      );
      const sourceInUs = assertNonNegativeSafeInteger(
        clip.sourceInUs,
        `edit_script.clips[${index}].sourceInUs`,
      );
      const sourceOutUs = assertNonNegativeSafeInteger(
        clip.sourceOutUs,
        `edit_script.clips[${index}].sourceOutUs`,
      );
      const timelineInUs = assertNonNegativeSafeInteger(
        clip.timelineInUs,
        `edit_script.clips[${index}].timelineInUs`,
      );
      const durationUs = assertNonNegativeSafeInteger(
        clip.durationUs,
        `edit_script.clips[${index}].durationUs`,
      );
      const videoId = String(clip.videoId || "").trim();
      const clipId = String(clip.clipId || "").trim();
      const candidateId = clip.candidateId === undefined
        ? ""
        : String(clip.candidateId).trim();
      if (
        clip.index !== index + 1
        || !clipId
        || clipIds.has(clipId)
        || !videoId
        || (clip.candidateId !== undefined && !candidateId)
        || sourceOutUs <= sourceInUs
        || durationUs <= 0
        || !String(clip.selectionReason || "").trim()
        || !Array.isArray(clip.captions)
      ) {
        throw new Error(`edit_script.clips[${index}] 无效。`);
      }
      assertStringArray(
        clip.captions,
        `edit_script.clips[${index}].captions`,
      );
      clipIds.add(clipId);
      videoIds.add(videoId);
      referenceVideoIds.add(videoId);
      if (candidateId) {
        candidateIds.add(candidateId);
        candidateIds.add(rootEditorialCandidateId(candidateId));
        selectedCandidates.push({ candidateId, videoId });
      }
      planVideoDurationUs += durationUs;
      computedDurationUs = Math.max(
        computedDurationUs,
        timelineInUs + durationUs,
      );
    }
    if (computedDurationUs !== actualDurationUs) {
      throw new Error("edit_script.actualDurationUs 与 clips 不一致。");
    }
    const metrics = validateUsefulRetentionMetrics(
      record.deterministicMetrics,
      "edit_script.deterministicMetrics",
    );
    const allowedCandidateVideoIds = new Set(videoIds);
    if (record.materialAudit !== undefined) {
      const materialAudit = jsonRecord(
        record.materialAudit,
        "edit_script.materialAudit",
      );
      if (!Array.isArray(materialAudit.decisions)) {
        throw new Error("edit_script.materialAudit.decisions 必须是数组。");
      }
      for (
        const [index, decisionValue] of materialAudit.decisions.entries()
      ) {
        const decision = jsonRecord(
          decisionValue,
          `edit_script.materialAudit.decisions[${index}]`,
        );
        const videoId = String(decision.videoId || "").trim();
        if (!videoId) {
          throw new Error(
            `edit_script.materialAudit.decisions[${index}].videoId 无效。`,
          );
        }
        allowedCandidateVideoIds.add(videoId);
        referenceVideoIds.add(videoId);
      }
    }
    const usefulCandidateIds = new Set<string>();
    const usefulCandidateProjection: Array<Record<string, unknown>> = [];
    for (
      const [index, candidateValue] of
      (record.usefulCandidates as unknown[]).entries()
    ) {
      const candidate = jsonRecord(
        candidateValue,
        `edit_script.usefulCandidates[${index}]`,
      );
      rejectUnknownIdentityKeys(
        candidate,
        [
          "candidateId",
          "videoId",
          "verdict",
          "narrativeRole",
          "reasonCodes",
          "retained",
        ],
        `edit_script.usefulCandidates[${index}]`,
      );
      const candidateId = String(candidate.candidateId || "").trim();
      const videoId = String(candidate.videoId || "").trim();
      const reasonCodes = assertStringArray(
        candidate.reasonCodes,
        `edit_script.usefulCandidates[${index}].reasonCodes`,
      );
      const matchingSelections = selectedCandidates.filter(
        (selected) =>
          selected.candidateId === candidateId
          || selected.candidateId.startsWith(`${candidateId}::useful-`),
      );
      const expectedRetained = matchingSelections.length > 0;
      if (
        !candidateId
        || usefulCandidateIds.has(candidateId)
        || !videoId
        || !allowedCandidateVideoIds.has(videoId)
        || !["essential", "useful"].includes(
          String(candidate.verdict),
        )
        || typeof candidate.narrativeRole !== "string"
        || candidate.narrativeRole.length > 120
        || reasonCodes.length > 8
        || reasonCodes.some((reason) => !reason.trim())
        || typeof candidate.retained !== "boolean"
        || candidate.retained !== expectedRetained
        || matchingSelections.some((selection) => selection.videoId !== videoId)
      ) {
        throw new Error(`edit_script.usefulCandidates[${index}] 无效。`);
      }
      usefulCandidateIds.add(candidateId);
      candidateIds.add(candidateId);
      referenceVideoIds.add(videoId);
      usefulCandidateProjection.push({
        candidateId,
        videoId,
        verdict: candidate.verdict,
        narrativeRole: candidate.narrativeRole,
        reasonCodes,
      });
    }
    if (selectedCandidates.some(
      ({ candidateId }) =>
        !usefulCandidateIds.has(rootEditorialCandidateId(candidateId)),
    )) {
      throw new Error(
        "edit_script clips 引用了 usefulCandidates 中不存在的候选。",
      );
    }
    if (
      metrics.planVideoDurationUs !== planVideoDurationUs
      || metrics.feasibleAtTargetDuration
      !== (targetDurationUs >= metrics.requiredUsefulDurationUs)
    ) {
      throw new Error(
        "edit_script deterministicMetrics 与当前 clips/targetDurationUs 不一致。",
      );
    }
    return {
      valid: true,
      validator: "edit-script-artifact-v1",
      metadata: {
        planId,
        goal: String(record.goal),
        videoIds: [...videoIds].sort(),
        referenceVideoIds: [...referenceVideoIds].sort(),
        clipIds: [...clipIds].sort(),
        candidateIds: [...candidateIds].sort(),
        scriptSha256,
        inventoryDigest: metrics.inventoryDigest,
        evidenceBundleDigest,
        mediaContentBindings: mediaContentBindings as Record<string, string>,
        mediaContentDigest:
          digestEvaluationIdentityDocument(mediaContentBindings),
        metricsDigest: digestEvaluationIdentityDocument(metrics),
        usefulCandidatesDigest:
          digestEvaluationIdentityDocument(usefulCandidateProjection),
        planProjectionDigest: digestEvaluationIdentityDocument(
          editScriptPlanProjectionFromRecord(record),
        ),
        targetDurationUs,
        actualDurationSec: actualDurationUs / 1_000_000,
      },
    };
  }
  if (kind === "script_evaluation") {
    const review = validateEditScriptReviewArtifact(parsed, {
      editPlan: context.editPlan,
      editScript: context.editScript,
      usefulInventory: context.usefulInventory,
      machineChainConfiguration: context.machineChainConfiguration,
    });
    const {
      criticExecution: _criticExecution,
      criticExecutionSummary,
      ...reviewMetadata
    } = review;
    return {
      valid: true,
      validator: "edit-script-evaluation-v1",
      metadata: {
        ...reviewMetadata,
        criticExecutionIdentity:
          criticExecutionSummary.identity,
        criticStage: "critic",
        criticSeed: criticExecutionSummary.seed,
        criticPromptDigest:
          criticExecutionSummary.promptDigestSha256,
        criticInputDigest:
          criticExecutionSummary.inputDigestSha256,
        criticOutputDigest:
          criticExecutionSummary.outputDigestSha256,
        criticExecutionDigest:
          criticExecutionSummary.executionDigestSha256,
        criticServerReportedModel:
          criticExecutionSummary.serverReportedModel,
        criticUpstreamBindings:
          criticExecutionSummary.upstreamBindings,
        scriptEvaluationDigest: digestEvaluationIdentityDocument(parsed),
      },
    };
  }
  if (kind === "proxy_manifest") {
    const machineConfiguration = requireFormalMachineConfiguration(
      context,
      "proxy_manifest",
    );
    const record = jsonRecord(parsed, "proxy_manifest");
    rejectUnknownIdentityKeys(
      record,
      [
        "version",
        "planId",
        "planVersion",
        "planDigest",
        "renderDigest",
        "rendererId",
        "renderConfigurationSha256",
        "renderSourceIdentities",
        "evidenceBundleDigest",
        "mediaContentBindings",
        "mediaContentDigest",
        "outputPath",
        "outputSha256",
        "outputBytes",
        "captionsPath",
        "durationUs",
        "width",
        "height",
        "fps",
        "subtitleMode",
        "quality",
        "rendererVersion",
        "cacheHits",
        "renderedSegments",
        "warnings",
        "createdAt",
      ],
      "proxy_manifest",
    );
    if (record.warnings !== undefined) {
      assertStringArray(record.warnings, "proxy_manifest.warnings");
    }
    const planId = String(record.planId || "").trim();
    const planDigest = String(record.planDigest || "");
    const evidenceBundleDigest = String(
      record.evidenceBundleDigest || "",
    );
    const mediaContentBindings = jsonRecord(
      record.mediaContentBindings,
      "proxy_manifest.mediaContentBindings",
    );
    const mediaContentDigest = String(record.mediaContentDigest || "");
    const proxySha256 = String(record.outputSha256 || "");
    const renderConfigurationSha256 = String(
      record.renderConfigurationSha256 || "",
    );
    const rawRenderSourceIdentities = Array.isArray(
      record.renderSourceIdentities,
    )
      ? record.renderSourceIdentities
      : undefined;
    const renderSourceIdentities: Record<
      string,
      EditorialEvaluationRenderSourceIdentity
    > = {};
    if (!rawRenderSourceIdentities?.length) {
      throw new Error(
        "proxy_manifest 缺少受证明的全部源素材身份。",
      );
    }
    for (
      const [index, sourceValue]
      of rawRenderSourceIdentities.entries()
    ) {
      const source = jsonRecord(
        sourceValue,
        `proxy_manifest.renderSourceIdentities[${index}]`,
      );
      rejectUnknownIdentityKeys(
        source,
        [
          "sourceId",
          "mediaSha256",
          "bytes",
          "ffprobeDigestSha256",
        ],
        `proxy_manifest.renderSourceIdentities[${index}]`,
      );
      const sourceId = String(source.sourceId || "");
      const sourceBytes = assertNonNegativeSafeInteger(
        source.bytes,
        `proxy_manifest.renderSourceIdentities[${index}].bytes`,
      );
      if (
        !HUMAN_REVIEW_CAMPAIGN_RUN_ID_PATTERN.test(sourceId)
        || Object.hasOwn(renderSourceIdentities, sourceId)
        || !/^[a-f0-9]{64}$/.test(String(source.mediaSha256 || ""))
        || sourceBytes <= 0
        || !/^[a-f0-9]{64}$/.test(
          String(source.ffprobeDigestSha256 || ""),
        )
      ) {
        throw new Error(
          `proxy_manifest.renderSourceIdentities[${index}] 无效或重复。`,
        );
      }
      renderSourceIdentities[sourceId] = {
        mediaSha256: String(source.mediaSha256),
        bytes: sourceBytes,
        ffprobeDigestSha256: String(source.ffprobeDigestSha256),
      };
    }
    const outputBytes = assertNonNegativeSafeInteger(
      record.outputBytes,
      "proxy_manifest.outputBytes",
    );
    const durationUs = assertNonNegativeSafeInteger(
      record.durationUs,
      "proxy_manifest.durationUs",
    );
    if (
      record.version !== 1
      || record.planVersion !== 1
      || !planId
      || planId !== machineConfiguration.planId
      || !/^[a-f0-9]{64}$/.test(planDigest)
      || !/^[a-f0-9]{64}$/.test(String(record.renderDigest || ""))
      || record.rendererId !== "clipiq-proxy-renderer"
      || !/^[a-f0-9]{64}$/.test(renderConfigurationSha256)
      || !/^[a-f0-9]{64}$/.test(evidenceBundleDigest)
      || !/^[a-f0-9]{64}$/.test(mediaContentDigest)
      || mediaContentDigest
        !== digestEvaluationIdentityDocument(mediaContentBindings)
      || Object.keys(mediaContentBindings).length === 0
      || Object.entries(mediaContentBindings).some(([videoId, sha256]) =>
        !videoId || !/^[a-f0-9]{64}$/.test(String(sha256 || "")))
      || !/^[a-f0-9]{64}$/.test(proxySha256)
      || !String(record.outputPath || "").trim()
      || outputBytes <= 0
      || durationUs <= 0
      || !Number.isSafeInteger(record.width)
      || Number(record.width) <= 0
      || !Number.isSafeInteger(record.height)
      || Number(record.height) <= 0
      || typeof record.fps !== "number"
      || !Number.isFinite(record.fps)
      || Number(record.fps) <= 0
      || !["external", "burn", "none"].includes(
        String(record.subtitleMode),
      )
      || !["proxy", "final"].includes(String(record.quality))
      || record.subtitleMode
        !== machineConfiguration.render.subtitleMode
      || record.quality !== machineConfiguration.render.quality
      || record.rendererVersion !== 11
      || renderConfigurationSha256
        !== digestEvaluationIdentityDocument({
          quality: record.quality,
          width: record.width,
          height: record.height,
          fps: record.fps,
          subtitleMode: record.subtitleMode,
          rendererVersion: record.rendererVersion,
        })
      || !Number.isSafeInteger(record.cacheHits)
      || Number(record.cacheHits) < 0
      || !Number.isSafeInteger(record.renderedSegments)
      || Number(record.renderedSegments) < 0
      || !Number.isSafeInteger(record.createdAt)
      || Number(record.createdAt) <= 0
    ) {
      throw new Error("proxy_manifest 不符合当前 renderer v11 身份。");
    }
    return {
      valid: true,
      validator: "proxy-render-manifest-v1",
      metadata: {
        planId,
        proxyPlanDigest: planDigest,
        evidenceBundleDigest,
        mediaContentBindings: mediaContentBindings as Record<string, string>,
        mediaContentDigest,
        renderDigestSha256: String(record.renderDigest),
        renderConfigurationSha256,
        renderSourceIdentities,
        renderRendererId: String(record.rendererId),
        renderRendererVersion: Number(record.rendererVersion),
        proxySha256,
        durationSec: durationUs / 1_000_000,
        sizeBytes: outputBytes,
        width: Number(record.width),
        height: Number(record.height),
        fps: Number(record.fps),
        quality: String(record.quality) as "proxy" | "final",
        machineChainConfigurationDigest:
          digestEditorialDevMachineConfiguration(machineConfiguration),
      },
    };
  }
  if (kind === "ffprobe") {
    const metadata = assertFfprobeVideoPayload(
      parsed,
      "ffprobe artifact",
    );
    return {
      valid: true,
      validator: "ffprobe-json-video-v1",
      metadata: {
        ...metadata,
        ffprobeDocumentDigest:
          digestEvaluationIdentityDocument(parsed),
      },
    };
  }
  jsonRecord(parsed, `${kind} artifact`);
  return { valid: true, validator: "nonempty-json-object-v1" };
}

function normalizeRenderTrustStoreForArtifactVerification(
  value: unknown,
): LoadedRenderTrustStore {
  const record = jsonRecord(
    value,
    "checkpoint render trust store",
  );
  rejectUnknownIdentityKeys(
    record,
    ["identity", "trustedPublicKeys", "canonicalDocument"],
    "checkpoint render trust store",
  );
  const identity = jsonRecord(
    record.identity,
    "checkpoint render trust store.identity",
  );
  rejectUnknownIdentityKeys(
    identity,
    ["digest", "trustedKeyCount"],
    "checkpoint render trust store.identity",
  );
  const normalized = loadRenderTrustStore(record.canonicalDocument);
  if (
    identity.digest !== normalized.identity.digest
    || identity.trustedKeyCount !== normalized.identity.trustedKeyCount
  ) {
    throw new Error(
      "checkpoint render trust store 的声明 digest/count 与精确公钥集不一致。",
    );
  }
  if (!Array.isArray(record.trustedPublicKeys)) {
    throw new Error(
      "checkpoint render trust store.trustedPublicKeys 必须是数组。",
    );
  }
  const verificationKeyDocument = {
    version: 1,
    keys: record.trustedPublicKeys.map((raw, index) => {
      const key = jsonRecord(
        raw,
        `checkpoint render trust store.trustedPublicKeys[${index}]`,
      );
      rejectUnknownIdentityKeys(
        key,
        ["keyId", "executor", "publicKey"],
        `checkpoint render trust store.trustedPublicKeys[${index}]`,
      );
      return {
        keyId: key.keyId,
        executor: key.executor,
        publicKeyPem: key.publicKey,
      };
    }),
  };
  const normalizedVerificationKeys = loadRenderTrustStore(
    verificationKeyDocument,
  );
  if (
    normalizedVerificationKeys.identity.digest
      !== normalized.identity.digest
  ) {
    throw new Error(
      "checkpoint render trust store 的验签公钥与 canonical keyset 不一致。",
    );
  }
  return normalized;
}

function normalizeHumanReviewTrustStoreForArtifactVerification(
  value: unknown,
): LoadedHumanReviewTrustStore {
  const record = jsonRecord(
    value,
    "checkpoint human review trust store",
  );
  rejectUnknownIdentityKeys(
    record,
    ["identity", "trustedKeys", "canonicalDocument"],
    "checkpoint human review trust store",
  );
  const identity = jsonRecord(
    record.identity,
    "checkpoint human review trust store.identity",
  );
  rejectUnknownIdentityKeys(
    identity,
    [
      "digest",
      "trustedCoordinatorKeyCount",
      "trustedReviewerKeyCount",
    ],
    "checkpoint human review trust store.identity",
  );
  const normalized = loadHumanReviewTrustStore(record.canonicalDocument);
  if (
    identity.digest !== normalized.identity.digest
    || identity.trustedCoordinatorKeyCount
      !== normalized.identity.trustedCoordinatorKeyCount
    || identity.trustedReviewerKeyCount
      !== normalized.identity.trustedReviewerKeyCount
  ) {
    throw new Error(
      "checkpoint human review trust store 的声明 digest/count 与精确公钥集不一致。",
    );
  }
  if (!Array.isArray(record.trustedKeys)) {
    throw new Error(
      "checkpoint human review trust store.trustedKeys 必须是数组。",
    );
  }
  const canonicalKeysById = new Map(
    normalized.canonicalDocument.keys.map((key) => [key.keyId, key]),
  );
  const verificationKeyDocument = {
    version: 1,
    keys: record.trustedKeys.map((raw, index) => {
      const key = jsonRecord(
        raw,
        `checkpoint human review trust store.trustedKeys[${index}]`,
      );
      const role = String(key.role || "");
      rejectUnknownIdentityKeys(
        key,
        role === "reviewer"
          ? ["keyId", "role", "reviewerId", "publicKey"]
          : ["keyId", "role", "publicKey"],
        `checkpoint human review trust store.trustedKeys[${index}]`,
      );
      const keyId = String(key.keyId || "");
      const canonicalKey = canonicalKeysById.get(keyId);
      if (
        !canonicalKey
        || canonicalKey.role !== role
        || canonicalKey.reviewerId !== key.reviewerId
        || typeof key.publicKey !== "string"
      ) {
        throw new Error(
          "checkpoint human review trust store 的验签公钥身份与 canonical keyset 不一致。",
        );
      }
      return {
        ...canonicalKey,
        publicKeyPem: key.publicKey,
      };
    }),
  };
  const normalizedVerificationKeys = loadHumanReviewTrustStore(
    verificationKeyDocument,
  );
  if (
    normalizedVerificationKeys.identity.digest
      !== normalized.identity.digest
  ) {
    throw new Error(
      "checkpoint human review trust store 的验签公钥与 canonical keyset 不一致。",
    );
  }
  return normalized;
}

function pinnedJsonValue(
  artifact: PinnedArtifactSnapshot,
): unknown {
  if (artifact.snapshot.type !== "json") {
    throw new Error(`${artifact.kind} 缺少不可变 JSON 快照。`);
  }
  return artifact.snapshot.value;
}

async function validatePinnedArtifactSemantics(
  artifact: PinnedArtifactSnapshot,
  context: ArtifactSemanticContext = {},
): Promise<EditorialEvaluationVerifiedArtifact["semanticValidation"]> {
  if (artifact.snapshot.type === "proxy") {
    await assertOwnedProxySnapshotStable(artifact.snapshot.file);
    const validation = await validateArtifactSemantics(
      artifact.kind,
      artifact.snapshot.file.absolutePath,
      artifact.bytes,
      context,
    );
    await assertOwnedProxySnapshotStable(artifact.snapshot.file);
    return validation;
  }
  if (artifact.snapshot.type === "json") {
    return validateArtifactSemantics(
      artifact.kind,
      "",
      artifact.bytes,
      context,
      { parsedJson: artifact.snapshot.value },
    );
  }
  return validateArtifactSemantics(
    artifact.kind,
    "",
    artifact.bytes,
    context,
  );
}

export async function verifyCheckpointArtifacts(
  checkpointValue: unknown,
  artifactRoot: string,
  options: {
    machineChainConfigurations?:
      readonly EditorialEvaluationMachineChainConfigurationEntry[];
    renderTrustStore?: LoadedRenderTrustStore;
    humanReviewTrustStore?: LoadedHumanReviewTrustStore;
    humanReviewCampaignHeads?: Readonly<Record<string, string>>;
    artifactVerificationHook?: EditorialArtifactVerificationHook;
  } = {},
): Promise<Record<string, EditorialEvaluationVerifiedArtifact>> {
  const optionRecord = jsonRecord(
    options,
    "verifyCheckpointArtifacts options",
  );
  rejectUnknownIdentityKeys(
    optionRecord,
    [
      "renderTrustStore",
      "machineChainConfigurations",
      "humanReviewTrustStore",
      "humanReviewCampaignHeads",
      "artifactVerificationHook",
    ],
    "verifyCheckpointArtifacts options",
  );
  const machineChainConfigurations =
    options.machineChainConfigurations === undefined
      ? undefined
      : normalizeEditorialDevMachineConfigurationEntries(
        options.machineChainConfigurations,
      );
  const machineChainConfigurationByKey = new Map(
    (machineChainConfigurations || []).map((entry) => [
      editorialDevMachineConfigurationKey(entry.caseId, entry.seed),
      entry.configuration,
    ]),
  );
  const renderTrustStore = options.renderTrustStore === undefined
    ? undefined
    : normalizeRenderTrustStoreForArtifactVerification(
      options.renderTrustStore,
    );
  const humanReviewTrustStore =
    options.humanReviewTrustStore === undefined
      ? undefined
      : normalizeHumanReviewTrustStoreForArtifactVerification(
        options.humanReviewTrustStore,
      );
  const result: Record<string, EditorialEvaluationVerifiedArtifact> = {};
  assertHumanReviewCampaignHeadsForCheckpoint(
    checkpointValue,
    options.humanReviewCampaignHeads || {},
  );
  if (
    !checkpointValue
    || typeof checkpointValue !== "object"
    || Array.isArray(checkpointValue)
  ) {
    return result;
  }
  const runs = (checkpointValue as { runs?: unknown }).runs;
  if (!Array.isArray(runs)) return result;
  let root: PinnedArtifactRoot | undefined;
  for (const run of runs) {
    const status = run && typeof run === "object" && !Array.isArray(run)
      ? (run as { status?: unknown }).status
      : undefined;
    if (
      !run
      || typeof run !== "object"
      || Array.isArray(run)
      || (
        status !== "completed"
        && status !== "awaiting_human_review"
      )
    ) {
      continue;
    }
    const runId = String((run as { runId?: unknown }).runId || "");
    const artifacts = (run as { artifacts?: unknown }).artifacts;
    if (!Array.isArray(artifacts)) continue;
    const pinnedArtifacts: PinnedArtifactSnapshot[] = [];
    try {
      for (const artifact of artifacts) {
        if (
          !artifact
          || typeof artifact !== "object"
          || Array.isArray(artifact)
        ) {
          continue;
        }
        const relativePath =
          (artifact as { relativePath?: unknown }).relativePath;
        const kind = String((artifact as { kind?: unknown }).kind || "");
        if (!safeRelativePath(relativePath)) {
          throw new Error(
            `${String(status)} artifact 缺少安全 relativePath。`,
          );
        }
        root ||= await pinArtifactRoot(artifactRoot);
        pinnedArtifacts.push(await createPinnedArtifactSnapshot(
          root,
          kind,
          relativePath,
          options.artifactVerificationHook,
        ));
      }
      const evidenceArtifact = pinnedArtifacts.find(
        (artifact) => artifact.kind === "evidence_bundle",
      );
      let evidenceBundle: EditorialEvidenceBundle | undefined;
      if (evidenceArtifact) {
        const semanticValidation =
          await validatePinnedArtifactSemantics(evidenceArtifact);
        evidenceBundle =
          pinnedJsonValue(evidenceArtifact) as EditorialEvidenceBundle;
        result[evidenceArtifact.relativePath] = {
          bytes: evidenceArtifact.bytes,
          sha256: evidenceArtifact.sha256,
          semanticValidation,
        };
      }
      const inventoryArtifact = pinnedArtifacts.find(
        (artifact) => artifact.kind === "useful_inventory",
      );
      let usefulInventory: UsefulContentInventory | undefined;
      let machineChainConfiguration:
        | EditorialEvaluationMachineChainConfiguration
        | undefined;
      if (inventoryArtifact) {
        if (!evidenceBundle) {
          throw new Error(
            "formal useful_inventory verification requires evidence_bundle.",
          );
        }
        const inventorySnapshot = jsonRecord(
          pinnedJsonValue(inventoryArtifact),
          "useful_inventory",
        );
        const provisionalCuratorTrace =
          validateEditorialModelExecutionTrace(
            inventorySnapshot.curatorExecution,
            { stage: "curator" },
          );
        machineChainConfiguration =
          machineChainConfigurationByKey.get(
            editorialDevMachineConfigurationKey(
              evidenceBundle.caseId,
              provisionalCuratorTrace.seed,
            ),
          );
        const semanticValidation = await validatePinnedArtifactSemantics(
          inventoryArtifact,
          { evidenceBundle, machineChainConfiguration },
        );
        usefulInventory = normalizeVerifiedUsefulContentInventory(
          pinnedJsonValue(inventoryArtifact) as UsefulContentInventory,
        );
        result[inventoryArtifact.relativePath] = {
          bytes: inventoryArtifact.bytes,
          sha256: inventoryArtifact.sha256,
          semanticValidation,
        };
      }
      const editPlanArtifact = pinnedArtifacts.find(
        (artifact) => artifact.kind === "edit_plan",
      );
      let editPlan: EditPlan | undefined;
      if (editPlanArtifact) {
        const semanticValidation = await validatePinnedArtifactSemantics(
          editPlanArtifact,
          {
            evidenceBundle,
            usefulInventory,
            machineChainConfiguration,
          },
        );
        editPlan = pinnedJsonValue(editPlanArtifact) as EditPlan;
        result[editPlanArtifact.relativePath] = {
          bytes: editPlanArtifact.bytes,
          sha256: editPlanArtifact.sha256,
          semanticValidation,
        };
      }
      const editScriptArtifact = pinnedArtifacts.find(
        (artifact) => artifact.kind === "edit_script",
      );
      let editScript: EditScriptArtifact | undefined;
      if (editScriptArtifact) {
        const semanticValidation = await validatePinnedArtifactSemantics(
          editScriptArtifact,
          {
            evidenceBundle,
            usefulInventory,
            editPlan,
            machineChainConfiguration,
          },
        );
        editScript =
          pinnedJsonValue(editScriptArtifact) as EditScriptArtifact;
        result[editScriptArtifact.relativePath] = {
          bytes: editScriptArtifact.bytes,
          sha256: editScriptArtifact.sha256,
          semanticValidation,
        };
      }
      const scriptEvaluationArtifact = pinnedArtifacts.find(
        (artifact) => artifact.kind === "script_evaluation",
      );
      if (scriptEvaluationArtifact) {
        result[scriptEvaluationArtifact.relativePath] = {
          bytes: scriptEvaluationArtifact.bytes,
          sha256: scriptEvaluationArtifact.sha256,
          semanticValidation: await validatePinnedArtifactSemantics(
            scriptEvaluationArtifact,
            {
              evidenceBundle,
              usefulInventory,
              editPlan,
              editScript,
              machineChainConfiguration,
            },
          ),
        };
      }
      const requestArtifact = pinnedArtifacts.find(
        (artifact) => artifact.kind === "render_attestation_request",
      );
      let renderAttestationRequest: RenderAttestationRequest | undefined;
      if (requestArtifact) {
        const semanticValidation =
          await validatePinnedArtifactSemantics(requestArtifact, {
            machineChainConfiguration,
          });
        const inspection = inspectRenderAttestationRequest(
          pinnedJsonValue(requestArtifact),
        );
        if (!inspection.valid) {
          throw new Error(
            `render attestation request 无效：${
              inspection.errors.join("；")
            }`,
          );
        }
        renderAttestationRequest = inspection.value;
        result[requestArtifact.relativePath] = {
          bytes: requestArtifact.bytes,
          sha256: requestArtifact.sha256,
          semanticValidation,
        };
      }
      for (const artifact of pinnedArtifacts) {
        if (
          artifact.kind === "evidence_bundle"
          || artifact.kind === "useful_inventory"
          || artifact.kind === "edit_plan"
          || artifact.kind === "edit_script"
          || artifact.kind === "script_evaluation"
          || artifact.kind === "render_attestation_request"
          || artifact.kind === "render_attestation_receipt"
          || artifact.kind === "human_review_bundle"
          || artifact.kind === "human_review_campaign"
        ) continue;
        result[artifact.relativePath] = {
          bytes: artifact.bytes,
          sha256: artifact.sha256,
          semanticValidation: await validatePinnedArtifactSemantics(
            artifact,
            {
              evidenceBundle,
              usefulInventory,
              editPlan,
              editScript,
              machineChainConfiguration,
            },
          ),
        };
      }
      const humanReviewBundleArtifact = pinnedArtifacts.find(
        (artifact) => artifact.kind === "human_review_bundle",
      );
      let humanReviewBundle: unknown;
      if (humanReviewBundleArtifact) {
        humanReviewBundle = pinnedJsonValue(humanReviewBundleArtifact);
        result[humanReviewBundleArtifact.relativePath] = {
          bytes: humanReviewBundleArtifact.bytes,
          sha256: humanReviewBundleArtifact.sha256,
          semanticValidation: await validatePinnedArtifactSemantics(
            humanReviewBundleArtifact,
            {
              trustedHumanReviewKeys:
                humanReviewTrustStore?.trustedKeys,
              humanReviewTrustStoreDigest:
                humanReviewTrustStore?.identity.digest,
            },
          ),
        };
      }
      const humanReviewCampaignArtifact = pinnedArtifacts.find(
        (artifact) => artifact.kind === "human_review_campaign",
      );
      if (humanReviewCampaignArtifact) {
        const runManifestArtifact = pinnedArtifacts.find(
          (artifact) => artifact.kind === "run_manifest",
        );
        const runManifestMetadata = runManifestArtifact
          ? result[runManifestArtifact.relativePath]
            ?.semanticValidation.metadata
          : undefined;
        result[humanReviewCampaignArtifact.relativePath] = {
          bytes: humanReviewCampaignArtifact.bytes,
          sha256: humanReviewCampaignArtifact.sha256,
          semanticValidation: await validatePinnedArtifactSemantics(
            humanReviewCampaignArtifact,
            {
              trustedHumanReviewKeys:
                humanReviewTrustStore?.trustedKeys,
              humanReviewTrustStoreDigest:
                humanReviewTrustStore?.identity.digest,
              humanReviewBundle,
              expectedHumanReviewCampaignLogHead:
                options.humanReviewCampaignHeads?.[runId],
              expectedHumanReviewCampaignRunId: runId,
              expectedHumanReviewCampaignCaseId:
                runManifestMetadata?.caseId,
              expectedHumanReviewCampaignPlanId:
                runManifestMetadata?.planId,
            },
          ),
        };
      }
      const receiptArtifact = pinnedArtifacts.find(
        (artifact) => artifact.kind === "render_attestation_receipt",
      );
      if (receiptArtifact) {
        const proxyArtifact = pinnedArtifacts.find(
          (artifact) => artifact.kind === "proxy",
        );
        const ffprobeArtifact = pinnedArtifacts.find(
          (artifact) => artifact.kind === "ffprobe",
        );
        const ffprobeDigest = ffprobeArtifact
          ? result[ffprobeArtifact.relativePath]
            ?.semanticValidation.metadata?.ffprobeDocumentDigest
          : undefined;
        const observedRenderOutput =
          proxyArtifact && /^[a-f0-9]{64}$/.test(proxyArtifact.sha256)
            && Number.isSafeInteger(proxyArtifact.bytes)
            && proxyArtifact.bytes > 0
            && /^[a-f0-9]{64}$/.test(String(ffprobeDigest || ""))
            ? {
              mediaSha256: proxyArtifact.sha256,
              bytes: proxyArtifact.bytes,
              ffprobeDigestSha256: String(ffprobeDigest),
            }
            : undefined;
        result[receiptArtifact.relativePath] = {
          bytes: receiptArtifact.bytes,
          sha256: receiptArtifact.sha256,
          semanticValidation: await validatePinnedArtifactSemantics(
            receiptArtifact,
            {
              renderAttestationRequest,
              observedRenderOutput,
              trustedRenderPublicKeys:
                renderTrustStore?.trustedPublicKeys,
              renderTrustStoreDigest:
                renderTrustStore?.identity.digest,
            },
          ),
        };
      }
      if (root) {
        for (const artifact of pinnedArtifacts) {
          await assertPinnedArtifactStable(root, artifact);
        }
        await assertPinnedRootStable(root);
      }
    } finally {
      const cleanupErrors: unknown[] = [];
      for (const artifact of [...pinnedArtifacts].reverse()) {
        try {
          await disposePinnedArtifact(artifact);
        } catch (error) {
          cleanupErrors.push(error);
        }
      }
      if (cleanupErrors.length > 0) {
        throw new AggregateError(
          cleanupErrors,
          `run ${runId || "<unknown>"} artifact 验证资源清理失败。`,
        );
      }
    }
  }
  if (root) await assertPinnedRootStable(root);
  return result;
}

async function codeCommitSnapshot(): Promise<
  EditorialEvaluationAvailability<EditorialEvaluationCodeCommit>
> {
  const revision = spawnSync("git", ["rev-parse", "HEAD"], {
    cwd: repoRoot,
    encoding: "utf8",
    timeout: 5_000,
    maxBuffer: 64 * 1024 * 1024,
  });
  const sha = String(revision.stdout || "").trim();
  if (revision.error || revision.status !== 0 || !/^[a-f0-9]{40,64}$/i.test(sha)) {
    return {
      status: "unavailable",
      reason: revision.error?.message
        || String(revision.stderr || "git rev-parse 失败").trim(),
    };
  }
  const status = spawnSync("git", ["status", "--porcelain"], {
    cwd: repoRoot,
    encoding: "utf8",
    timeout: 5_000,
    maxBuffer: 64 * 1024 * 1024,
  });
  if (status.error || status.status !== 0) {
    return {
      status: "unavailable",
      reason: status.error?.message
        || String(status.stderr || "git status 失败").trim(),
    };
  }
  const dirty = Boolean(String(status.stdout).trim());
  if (!dirty) {
    return {
      status: "available",
      value: {
        sha: sha.toLowerCase(),
        dirty: false,
      },
    };
  }

  const trackedDiff = spawnSync(
    "git",
    ["diff", "--binary", "--no-ext-diff", "HEAD", "--", "."],
    {
      cwd: repoRoot,
      encoding: "utf8",
      timeout: 10_000,
      maxBuffer: 64 * 1024 * 1024,
    },
  );
  const untracked = spawnSync(
    "git",
    ["ls-files", "--others", "--exclude-standard", "-z"],
    {
      cwd: repoRoot,
      encoding: "utf8",
      timeout: 5_000,
      maxBuffer: 16 * 1024 * 1024,
    },
  );
  if (
    trackedDiff.error
    || trackedDiff.status !== 0
    || untracked.error
    || untracked.status !== 0
  ) {
    return {
      status: "unavailable",
      reason: trackedDiff.error?.message
        || untracked.error?.message
        || String(
          trackedDiff.stderr
          || untracked.stderr
          || "无法生成 dirty worktree digest",
        ).trim(),
    };
  }
  const workingTreeHash = createHash("sha256")
    .update("status\0")
    .update(String(status.stdout))
    .update("\0tracked-diff\0")
    .update(String(trackedDiff.stdout));
  const untrackedPaths = String(untracked.stdout)
    .split("\0")
    .filter(Boolean)
    .sort();
  for (const relativePath of untrackedPaths) {
    const absolutePath = path.resolve(repoRoot, relativePath);
    const relativeResolved = path.relative(repoRoot, absolutePath);
    if (
      relativeResolved.startsWith("..")
      || path.isAbsolute(relativeResolved)
    ) {
      return {
        status: "unavailable",
        reason: `untracked 路径越出仓库：${relativePath}`,
      };
    }
    workingTreeHash.update("\0untracked\0").update(relativePath).update("\0");
    try {
      const metadata = await lstat(absolutePath);
      if (metadata.isSymbolicLink()) {
        workingTreeHash
          .update("symbolic-link\0")
          .update(await readlink(absolutePath));
      } else if (metadata.isFile()) {
        await new Promise<void>((resolve, reject) => {
          const input = createReadStream(absolutePath);
          input.on("data", (chunk) => workingTreeHash.update(chunk));
          input.once("error", reject);
          input.once("end", resolve);
        });
      } else {
        workingTreeHash.update("non-file");
      }
    } catch (error) {
      return {
        status: "unavailable",
        reason: `无法读取 untracked 文件 ${relativePath}：${
          error instanceof Error ? error.message : String(error)
        }`,
      };
    }
  }
  return {
    status: "available",
    value: {
      sha: sha.toLowerCase(),
      dirty: true,
      workingTreeDigest: workingTreeHash.digest("hex"),
    },
  };
}

async function dependencySnapshot(): Promise<
  Record<string, EditorialEvaluationDependency>
> {
  const result: Record<string, EditorialEvaluationDependency> = {};
  try {
    const packageJson = JSON.parse(
      await readFile(path.join(repoRoot, "package.json"), "utf8"),
    ) as { name?: string; version?: string };
    if (packageJson.version) {
      result[packageJson.name || "clipiq"] = {
        version: packageJson.version,
        source: "package",
      };
    }
  } catch {
    // The unavailable dependency collection is represented by an empty map.
  }
  try {
    const lock = JSON.parse(
      await readFile(path.join(repoRoot, "package-lock.json"), "utf8"),
    ) as {
      packages?: Record<string, { version?: string }>;
    };
    const dependencyNames = [
      "electron",
      "tsx",
      "typescript",
      "vite",
      "vitest",
      "@ffmpeg-installer/ffmpeg",
      "ffprobe-static",
    ];
    for (const name of dependencyNames) {
      const version = lock.packages?.[`node_modules/${name}`]?.version;
      if (version) {
        result[name] = { version, source: "lockfile" };
      }
    }
  } catch {
    // Runtime Node information remains present in the environment snapshot.
  }
  return result;
}

function extractCheckpoint(value: unknown): unknown {
  if (!value || typeof value !== "object" || Array.isArray(value)) return value;
  const record = value as Record<string, unknown>;
  if (
    record.checkpoint
    && typeof record.checkpoint === "object"
    && !Array.isArray(record.checkpoint)
  ) {
    const checkpointAvailability = record.checkpoint as Record<string, unknown>;
    if (
      checkpointAvailability.status === "available"
      && checkpointAvailability.value
    ) {
      return checkpointAvailability.value;
    }
  }
  if (
    record.envelope
    && typeof record.envelope === "object"
    && !Array.isArray(record.envelope)
  ) {
    return extractCheckpoint(record.envelope);
  }
  return value;
}

export class EditorialReportWriteError extends Error {
  readonly code: string;
  readonly outputPath: string;

  constructor(input: {
    code: string;
    message: string;
    outputPath: string;
    cause?: unknown;
  }) {
    super(input.message, { cause: input.cause });
    this.name = "EditorialReportWriteError";
    this.code = input.code;
    this.outputPath = input.outputPath;
  }
}

export type JsonAtomicWriteOptions = Readonly<{
  formalOutputParent?: FormalReportOutputParentCapability;
  testHooks?: Readonly<{
    beforeTemporaryCreate?: () => void | Promise<void>;
    beforeLink?: () => void | Promise<void>;
    afterLink?: () => void | Promise<void>;
  }>;
}>;

function errorCode(error: unknown): string | undefined {
  if (!error || typeof error !== "object") return undefined;
  const descriptor = Object.getOwnPropertyDescriptor(error, "code");
  if (
    descriptor
    && Object.prototype.hasOwnProperty.call(descriptor, "value")
    && typeof descriptor.value === "string"
  ) {
    return descriptor.value;
  }
  return error instanceof EditorialReportWriteError
    ? error.code
    : undefined;
}

async function assertReportTemporaryStable(
  handle: FileHandle,
  temporaryPath: string,
  expectedIdentity: ArtifactFileIdentity,
  expectedBytes: number,
  expectedSha256: string,
): Promise<void> {
  const [openedBefore, pathBefore] = await Promise.all([
    handle.stat({ bigint: true }),
    lstat(temporaryPath, { bigint: true }),
  ]);
  if (
    !openedBefore.isFile()
    || !pathBefore.isFile()
    || pathBefore.isSymbolicLink()
    || !sameFileIdentity(
      expectedIdentity,
      fileIdentity(openedBefore),
    )
    || !sameFileIdentity(
      expectedIdentity,
      fileIdentity(pathBefore),
    )
    || openedBefore.size !== BigInt(expectedBytes)
  ) {
    throw new Error(
      "报告临时文件在 hard-link 前被替换或修改。",
    );
  }
  const measuredSha256 = await streamPinnedBytes(
    handle,
    expectedBytes,
    "report temporary file",
  );
  const [openedAfter, pathAfter] = await Promise.all([
    handle.stat({ bigint: true }),
    lstat(temporaryPath, { bigint: true }),
  ]);
  if (
    measuredSha256 !== expectedSha256
    || !sameFileIdentity(
      expectedIdentity,
      fileIdentity(openedAfter),
    )
    || !sameFileIdentity(
      expectedIdentity,
      fileIdentity(pathAfter),
    )
  ) {
    throw new Error(
      "报告临时文件内容或身份在 hard-link 前发生变化。",
    );
  }
}

async function assertPublishedReportMatchesTemporary(
  handle: FileHandle,
  temporaryPath: string,
  finalOutputPath: string,
  expectedIdentity: ArtifactFileIdentity,
  expectedBytes: number,
  expectedSha256: string,
): Promise<void> {
  const [openedBefore, temporaryBefore, publishedBefore] = await Promise.all([
    handle.stat({ bigint: true }),
    lstat(temporaryPath, { bigint: true }),
    lstat(finalOutputPath, { bigint: true }),
  ]);
  const expectedNode = nodeIdentity(expectedIdentity);
  const matchesExpectedNodeAndSize = (
    metadata: typeof openedBefore,
  ): boolean =>
    metadata.isFile()
    && !metadata.isSymbolicLink()
    && sameNodeIdentity(expectedNode, nodeIdentity(metadata))
    && metadata.size === BigInt(expectedBytes)
    && metadata.mode === expectedIdentity.mode;
  if (
    !matchesExpectedNodeAndSize(openedBefore)
    || !matchesExpectedNodeAndSize(temporaryBefore)
    || !matchesExpectedNodeAndSize(publishedBefore)
  ) {
    throw new Error(
      "报告 hard-link 未绑定到已写入临时文件的身份。",
    );
  }
  const measuredSha256 = await streamPinnedBytes(
    handle,
    expectedBytes,
    "published report",
  );
  const [openedAfter, temporaryAfter, publishedAfter] = await Promise.all([
    handle.stat({ bigint: true }),
    lstat(temporaryPath, { bigint: true }),
    lstat(finalOutputPath, { bigint: true }),
  ]);
  if (
    measuredSha256 !== expectedSha256
    || !matchesExpectedNodeAndSize(openedAfter)
    || !matchesExpectedNodeAndSize(temporaryAfter)
    || !matchesExpectedNodeAndSize(publishedAfter)
  ) {
    throw new Error(
      "报告 hard-link 的内容或身份在发布校验期间发生变化。",
    );
  }
}

async function assertPublishedReportPathStable(
  finalOutputPath: string,
  expectedIdentity: ArtifactFileIdentity,
  expectedBytes: number,
  expectedSha256: string,
): Promise<void> {
  const expectedNode = nodeIdentity(expectedIdentity);
  let publishedHandle: FileHandle | undefined;
  try {
    const pathBefore = await lstat(finalOutputPath, { bigint: true });
    publishedHandle = await open(finalOutputPath, noFollowReadFlags());
    const [openedBefore, pathAfterOpen] = await Promise.all([
      publishedHandle.stat({ bigint: true }),
      lstat(finalOutputPath, { bigint: true }),
    ]);
    const matchesExpectedNodeAndSize = (
      metadata: typeof openedBefore,
    ): boolean =>
      metadata.isFile()
      && !metadata.isSymbolicLink()
      && sameNodeIdentity(expectedNode, nodeIdentity(metadata))
      && metadata.size === BigInt(expectedBytes)
      && metadata.mode === expectedIdentity.mode;
    if (
      !matchesExpectedNodeAndSize(pathBefore)
      || !matchesExpectedNodeAndSize(openedBefore)
      || !matchesExpectedNodeAndSize(pathAfterOpen)
    ) {
      throw new Error(
        "已发布报告路径未绑定到已写入临时文件的身份。",
      );
    }
    const measuredSha256 = await streamPinnedBytes(
      publishedHandle,
      expectedBytes,
      "published report path",
    );
    const [openedAfter, pathAfterRead] = await Promise.all([
      publishedHandle.stat({ bigint: true }),
      lstat(finalOutputPath, { bigint: true }),
    ]);
    if (
      measuredSha256 !== expectedSha256
      || !matchesExpectedNodeAndSize(openedAfter)
      || !matchesExpectedNodeAndSize(pathAfterRead)
    ) {
      throw new Error(
        "已发布报告路径的内容或身份在复核期间发生变化。",
      );
    }
  } finally {
    await publishedHandle?.close().catch(() => undefined);
  }
}

export async function writeJsonAtomically(
  outputPath: string,
  value: unknown,
  options: JsonAtomicWriteOptions = {},
): Promise<void> {
  const formalOutputParent = options.formalOutputParent;
  if (
    formalOutputParent
    && (
      formalOutputParent[FORMAL_REPORT_OUTPUT_CAPABILITY] !== true
      || !sameResolvedPath(
        path.resolve(outputPath),
        formalOutputParent.requestedOutputPath,
      )
    )
  ) {
    throw new Error(
      "formal report output capability 与请求输出路径不一致。",
    );
  }
  const hooks = {
    beforeTemporaryCreate: options.testHooks?.beforeTemporaryCreate,
    beforeLink: options.testHooks?.beforeLink,
    afterLink: options.testHooks?.afterLink,
  };
  const finalOutputPath = formalOutputParent
    ? formalOutputParent.realOutputPath
    : outputPath;
  const temporaryPath =
    `${finalOutputPath}.tmp-${process.pid}-${randomUUID()}`;
  const content = `${JSON.stringify(value, null, 2)}\n`;
  const expectedBytes = Buffer.byteLength(content, "utf8");
  const expectedSha256 = createHash("sha256")
    .update(content, "utf8")
    .digest("hex");
  let published = false;
  let handle: Awaited<ReturnType<typeof open>> | undefined;
  let temporaryIdentity: ArtifactFileIdentity | undefined;
  try {
    if (formalOutputParent) {
      await assertFormalReportOutputParentStable(
        formalOutputParent,
        true,
      );
    }
    await hooks.beforeTemporaryCreate?.();
    if (formalOutputParent) {
      await assertFormalReportOutputParentStable(
        formalOutputParent,
        true,
      );
    }
    handle = await open(temporaryPath, "wx+");
    await handle.writeFile(content, "utf8");
    await handle.sync();
    const written = await handle.stat({ bigint: true });
    if (
      !written.isFile()
      || written.size !== BigInt(expectedBytes)
    ) {
      throw new Error(
        "报告临时文件写入后的类型或字节数不一致。",
      );
    }
    temporaryIdentity = fileIdentity(written);
    await handle.close();
    handle = undefined;
    await hooks.beforeLink?.();
    if (formalOutputParent) {
      await assertFormalReportOutputParentStable(
        formalOutputParent,
        true,
      );
    }
    handle = await open(temporaryPath, noFollowReadFlags());
    await assertReportTemporaryStable(
      handle,
      temporaryPath,
      temporaryIdentity,
      expectedBytes,
      expectedSha256,
    );
    // Linking the fully-written temp file into place is both atomic and
    // exclusive: unlike rename on POSIX, it can never replace an existing
    // report between a preflight check and publication.
    await link(temporaryPath, finalOutputPath);
    published = true;
    await assertPublishedReportMatchesTemporary(
      handle,
      temporaryPath,
      finalOutputPath,
      temporaryIdentity,
      expectedBytes,
      expectedSha256,
    );
    await handle.close();
    handle = undefined;
    await hooks.afterLink?.();
    if (formalOutputParent) {
      await assertFormalReportOutputParentStable(
        formalOutputParent,
        false,
      );
    }
    await assertPublishedReportPathStable(
      finalOutputPath,
      temporaryIdentity,
      expectedBytes,
      expectedSha256,
    );
    if (process.platform !== "win32") {
      try {
        const directoryHandle = await open(
          path.dirname(finalOutputPath),
          "r",
        );
        try {
          await directoryHandle.sync();
        } finally {
          await directoryHandle.close();
        }
      } catch (error) {
        console.warn(
          `报告已发布，但无法 fsync 输出目录：${
            error instanceof Error ? error.message : String(error)
          }`,
        );
      }
    }
    try {
      await unlink(temporaryPath);
    } catch (error) {
      console.warn(
        `报告已发布，但临时硬链接清理失败：${temporaryPath}：${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
  } catch (error) {
    await handle?.close().catch(() => undefined);
    if (!published) {
      await unlink(temporaryPath).catch(() => undefined);
    } else {
      console.warn(
        `报告已经发布，后续持久化步骤失败：${
          error instanceof Error ? error.message : String(error)
        }`,
      );
      throw error;
    }
    const code = errorCode(error);
    if (code === "EEXIST") {
      throw new EditorialReportWriteError({
        code,
        message: `输出文件已存在，拒绝覆盖：${outputPath}`,
        outputPath,
        cause: error,
      });
    }
    throw error;
  }
}

export const EDITORIAL_DEV_RECOVERY_EVENT_SCHEMA =
  "clipiq.editorial-dev-recovery-event/v1" as const;

export type EditorialDevRecoveryReceipt = Readonly<{
  schemaVersion: typeof EDITORIAL_DEV_RECOVERY_EVENT_SCHEMA;
  event: "run_published";
  runPublished: true;
  runId: string;
  runDirectory: string;
  checkpointPath: string;
  checkpointSha256: string;
  checkpointBytes: number;
}>;

export type EditorialReportWriteRecoveryEvent = Readonly<{
  schemaVersion: typeof EDITORIAL_DEV_RECOVERY_EVENT_SCHEMA;
  event: "report_write_failed";
  code: "EEXIST" | "EACCES" | "ENOSPC";
  runPublished: true;
  runId: string;
  runDirectory: string;
  checkpointPath: string;
  checkpointSha256: string;
  checkpointBytes: number;
  outputPath: string;
}>;

export type EditorialPublisherRecoveryEvent = Readonly<{
  schemaVersion: typeof EDITORIAL_DEV_RECOVERY_EVENT_SCHEMA;
  event: "publisher_failed_after_run_publication";
  code: string;
  runPublished: true;
  runDirectory: string | null;
  checkpointPath: string | null;
}>;

type RecoveryLineWriter = (line: string) => void;

function defaultRecoveryLineWriter(line: string): void {
  process.stderr.write(line);
}

function writeRecoveryEvent(
  value:
    | EditorialDevRecoveryReceipt
    | EditorialReportWriteRecoveryEvent
    | EditorialPublisherRecoveryEvent,
  writeLine: RecoveryLineWriter = defaultRecoveryLineWriter,
): void {
  writeLine(`${JSON.stringify(value)}\n`);
}

export function createEditorialDevRecoveryReceipt(
  result: EditorialDevExecuteAndPublishResult,
): EditorialDevRecoveryReceipt {
  return Object.freeze({
    schemaVersion: EDITORIAL_DEV_RECOVERY_EVENT_SCHEMA,
    event: "run_published",
    runPublished: true,
    runId: result.machineResult.runId,
    runDirectory: result.publication.runDirectory,
    checkpointPath: result.publication.checkpointPath,
    checkpointSha256: result.publication.checkpointSha256,
    checkpointBytes: result.publication.checkpointBytes,
  });
}

export function emitEditorialDevRecoveryReceipt(
  receipt: EditorialDevRecoveryReceipt,
  writeLine: RecoveryLineWriter = defaultRecoveryLineWriter,
): void {
  writeRecoveryEvent(receipt, writeLine);
}

export function createEditorialPublisherRecoveryEvent(
  error: EditorialDevRunPublisherError,
): EditorialPublisherRecoveryEvent {
  if (!error.runPublished) {
    throw new Error(
      "publisher recovery event requires runPublished=true。",
    );
  }
  return Object.freeze({
    schemaVersion: EDITORIAL_DEV_RECOVERY_EVENT_SCHEMA,
    event: "publisher_failed_after_run_publication",
    code: error.code,
    runPublished: true,
    runDirectory: error.runDirectory ?? null,
    checkpointPath: error.checkpointPath ?? null,
  });
}

export function emitEditorialPublisherRecoveryEvent(
  error: EditorialDevRunPublisherError,
  writeLine: RecoveryLineWriter = defaultRecoveryLineWriter,
): void {
  writeRecoveryEvent(
    createEditorialPublisherRecoveryEvent(error),
    writeLine,
  );
}

export async function finalizeEditorialReportOutput(input: {
  outputPath?: string;
  report: unknown;
  formalOutputParent?: FormalReportOutputParentCapability;
  recoveryReceipt?: EditorialDevRecoveryReceipt;
  writer?: typeof writeJsonAtomically;
  emitReport: (
    failure?: EditorialReportWriteRecoveryEvent,
  ) => void | Promise<void>;
  writeRecoveryLine?: RecoveryLineWriter;
}): Promise<{
  reportWriteFailure?: EditorialReportWriteRecoveryEvent;
}> {
  let reportWriteFailure: EditorialReportWriteRecoveryEvent | undefined;
  if (input.outputPath) {
    try {
      await (input.writer || writeJsonAtomically)(
        input.outputPath,
        input.report,
        input.formalOutputParent
          ? { formalOutputParent: input.formalOutputParent }
          : {},
      );
    } catch (error) {
      const code = errorCode(error);
      if (
        input.recoveryReceipt
        && (
          code === "EEXIST"
          || code === "EACCES"
          || code === "ENOSPC"
        )
      ) {
        reportWriteFailure = Object.freeze({
          schemaVersion: EDITORIAL_DEV_RECOVERY_EVENT_SCHEMA,
          event: "report_write_failed",
          code,
          runPublished: true,
          runId: input.recoveryReceipt.runId,
          runDirectory: input.recoveryReceipt.runDirectory,
          checkpointPath: input.recoveryReceipt.checkpointPath,
          checkpointSha256: input.recoveryReceipt.checkpointSha256,
          checkpointBytes: input.recoveryReceipt.checkpointBytes,
          outputPath: input.outputPath,
        });
        writeRecoveryEvent(
          reportWriteFailure,
          input.writeRecoveryLine,
        );
      } else {
        throw error;
      }
    }
  }
  await input.emitReport(reportWriteFailure);
  return reportWriteFailure ? { reportWriteFailure } : {};
}

function printHumanSummary(
  report: {
    casesPath: string;
    datasetPath: string;
    envelope: ReturnType<typeof prepareEditorialEvaluation>;
  },
  outputPath: string | undefined,
): void {
  const { envelope } = report;
  console.log(
    `Editorial M0 ${envelope.mode === "plan_only" ? "运行计划" : "输入验证"}：`
    + `${envelope.validation.valid ? "通过" : "未通过"}`,
  );
  console.log(`cases ${report.casesPath}`);
  console.log(`dataset ${report.datasetPath}`);
  if (envelope.provenance.editorialCases.digest.status === "available") {
    console.log(`cases digest ${envelope.provenance.editorialCases.digest.value}`);
  }
  if (envelope.provenance.dataset.digest.status === "available") {
    console.log(`dataset digest ${envelope.provenance.dataset.digest.value}`);
  }
  for (const issue of envelope.validation.dataset.issues) {
    console.log(`${issue.severity.toUpperCase()} ${issue.code}：${issue.message}`);
  }
  if (envelope.validation.editorialCases.status === "available") {
    for (const issue of envelope.validation.editorialCases.value.errors) {
      console.log(`ERROR ${issue.code} ${issue.path}：${issue.message}`);
    }
    for (const issue of envelope.validation.editorialCases.value.warnings) {
      console.log(`WARN ${issue.code} ${issue.path}：${issue.message}`);
    }
  } else {
    console.log(`editorial cases unavailable：${envelope.validation.editorialCases.reason}`);
  }
  for (const message of envelope.validation.selectionErrors) {
    console.log(`ERROR SELECTION：${message}`);
  }
  if (envelope.plan.status === "available") {
    console.log(
      `plan ${envelope.plan.value.planDigest} · `
      + `${envelope.plan.value.runCount} runs · `
      + `${envelope.plan.value.splits.join(",")} · `
      + `seeds ${envelope.plan.value.seeds.join(",")}`,
    );
    if (envelope.plan.value.completionEligibility.status === "available") {
      console.log("completion eligible：执行身份与媒体实测已完整绑定");
    } else {
      console.log(
        `completion unavailable：${
          envelope.plan.value.completionEligibility.reason
        }`,
      );
    }
  }
  if (envelope.resume.status === "available") {
    console.log(
      `resume ${envelope.resume.value.compatible ? "兼容" : "不兼容"} · `
      + `completed ${envelope.resume.value.completedRunIds.length} · `
      + `pending ${envelope.resume.value.pendingRunIds.length}`,
    );
    envelope.resume.value.errors.forEach((message) =>
      console.log(`ERROR RESUME：${message}`));
  }
  console.log(
    envelope.execution.status === "unavailable"
      ? `execution unavailable：${envelope.execution.reason}`
      : `execution ${envelope.execution.value.executorVersion}`,
  );
  if (outputPath) console.log(`report ${outputPath}`);
}

async function main(): Promise<void> {
  let options: CliOptions | "help";
  try {
    options = parseEditorialEvaluationArgs(process.argv.slice(2));
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    console.error(usage());
    process.exitCode = 2;
    return;
  }
  if (options === "help") {
    console.log(usage());
    return;
  }

  try {
    const [
      casesValue,
      datasetValue,
      dependencies,
      priorValue,
      codeCommit,
      rulePackValue,
      executionProfileValue,
      hardwareCalibrationValue,
      evidenceBundleValues,
      renderTrustStoreValue,
      humanReviewTrustStoreValue,
      modelRuntimeValue,
      renderRuntimeValue,
    ] =
      await Promise.all([
        readJson(options.casesPath),
        readJson(options.datasetPath),
        dependencySnapshot(),
        options.resumePath
          ? readJson(options.resumePath)
          : Promise.resolve(undefined),
        codeCommitSnapshot(),
        options.rulePackPath
          ? readJson(options.rulePackPath)
          : Promise.resolve(undefined),
        options.executionProfilePath
          ? readJson(options.executionProfilePath)
          : Promise.resolve(undefined),
        options.hardwareCalibrationPath
          ? readJson(options.hardwareCalibrationPath)
          : Promise.resolve(undefined),
        Promise.all(options.evidenceBundlePaths.map(readJson)),
        options.renderTrustStorePath
          ? readJson(options.renderTrustStorePath)
          : Promise.resolve(undefined),
        options.humanReviewTrustStorePath
          ? readJson(options.humanReviewTrustStorePath)
          : Promise.resolve(undefined),
        options.modelRuntimePath
          ? readJson(options.modelRuntimePath)
          : Promise.resolve(undefined),
        options.renderRuntimePath
          ? readJson(options.renderRuntimePath)
          : Promise.resolve(undefined),
      ]);
    const rulePack = rulePackValue === undefined
      ? undefined
      : {
        status: "available" as const,
        value: loadRulePackIdentity(rulePackValue),
      };
    const executionProfile = executionProfileValue === undefined
      ? undefined
      : {
        status: "available" as const,
        value: loadExecutionProfile(executionProfileValue),
      };
    const modelRuntime = modelRuntimeValue === undefined
      ? undefined
      : parseEditorialLocalJsonRuntimeDescriptor(modelRuntimeValue);
    if (
      modelRuntime
      && options.expectedModelRuntimeDigest
      && modelRuntime.descriptorDigestSha256
        !== options.expectedModelRuntimeDigest
    ) {
      throw new Error(
        "model runtime 不匹配外置 --expected-model-runtime-digest。",
      );
    }
    const renderRuntime = renderRuntimeValue === undefined
      ? undefined
      : loadEditorialLocalRenderRuntimeDescriptor(renderRuntimeValue);
    if (
      renderRuntime
      && options.expectedRenderRuntimeDigest
      && renderRuntime.digest !== options.expectedRenderRuntimeDigest
    ) {
      throw new Error(
        "render runtime 不匹配外置 --expected-render-runtime-digest。",
      );
    }
    const explicitPlannerModel = options.plannerProvider
      && options.plannerModel
      && options.plannerRevision
      ? {
        provider: options.plannerProvider,
        model: options.plannerModel,
        revision: options.plannerRevision,
      } satisfies EditorialEvaluationPlannerModel
      : undefined;
    const effectivePlannerModel = explicitPlannerModel
      || modelRuntime?.stages.planner.identity;
    if (
      explicitPlannerModel
      && modelRuntime
      && !sameOperatorIdentity(
        explicitPlannerModel,
        modelRuntime.stages.planner.identity,
      )
    ) {
      throw new Error(
        "Planner CLI identity 与 model runtime 不一致。",
      );
    }
    const plannerModel = effectivePlannerModel
      ? {
        status: "available" as const,
        value: { ...effectivePlannerModel },
      }
      : undefined;
    const explicitCuratorModel = options.curatorProvider
      && options.curatorModel
      && options.curatorRevision
      ? {
        provider: options.curatorProvider,
        model: options.curatorModel,
        revision: options.curatorRevision,
      } satisfies EditorialEvaluationPlannerModel
      : undefined;
    const effectiveCuratorModel = explicitCuratorModel
      || modelRuntime?.stages.curator.identity;
    if (
      explicitCuratorModel
      && modelRuntime
      && !sameOperatorIdentity(
        explicitCuratorModel,
        modelRuntime.stages.curator.identity,
      )
    ) {
      throw new Error(
        "Curator CLI identity 与 model runtime 不一致。",
      );
    }
    const curatorModel = effectiveCuratorModel
      ? {
        status: "available" as const,
        value: { ...effectiveCuratorModel },
      }
      : undefined;
    const explicitCriticModel = options.criticProvider
      && options.criticModel
      && options.criticRevision
      ? {
        provider: options.criticProvider,
        model: options.criticModel,
        revision: options.criticRevision,
      } satisfies EditorialOperatorDeclaredModelIdentity
      : undefined;
    const effectiveCriticModel = explicitCriticModel
      || modelRuntime?.stages.critic.identity;
    if (
      explicitCriticModel
      && modelRuntime
      && !sameOperatorIdentity(
        explicitCriticModel,
        modelRuntime.stages.critic.identity,
      )
    ) {
      throw new Error(
        "Critic CLI identity 与 model runtime 不一致。",
      );
    }
    const criticIdentity = effectiveCriticModel
      ? {
        status: "available" as const,
        value: createEditScriptCriticExecutionIdentity({
          ...effectiveCriticModel,
        }),
      }
      : undefined;
    const frozenEvidenceBundlesByCaseId = indexEvidenceBundles(
      evidenceBundleValues,
    );
    const renderTrustStore = renderTrustStoreValue === undefined
      ? undefined
      : loadRenderTrustStore(renderTrustStoreValue);
    const humanReviewTrustStore =
      humanReviewTrustStoreValue === undefined
        ? undefined
        : loadHumanReviewTrustStore(humanReviewTrustStoreValue);
    const hardwareEnvironment = hardwareCalibrationValue === undefined
      ? undefined
      : loadHardwareEnvironment(hardwareCalibrationValue, dependencies);
    const priorCheckpoint = priorValue === undefined
      ? undefined
      : extractCheckpoint(priorValue);
    assertHumanReviewCampaignHeadsForCheckpoint(
      priorCheckpoint,
      options.humanReviewCampaignHeads,
    );
    const mediaAccessSelection = validateEditorialMediaAccessSelection(
      casesValue,
      datasetValue,
      options.splits,
      { requireM0Targets: options.requireFrozenInputs },
    );
    const requiredMaterialKeys = new Set(
      mediaAccessSelection.materialKeys,
    );
    if (
      hardwareCalibrationValue !== undefined
      && (!options.requireFrozenInputs || mediaAccessSelection.valid)
    ) {
      assertHardwareMatchesSelectedMedia(
        hardwareCalibrationValue,
        datasetValue,
        requiredMaterialKeys,
        executionProfile?.value,
      );
    }
    const [verifiedMedia, verifiedArtifacts] = await Promise.all([
      options.requireFrozenInputs && mediaAccessSelection.valid
        ? verifyDatasetMedia(
          datasetValue,
          options.datasetPath,
          requiredMaterialKeys,
        )
        : Promise.resolve(undefined),
      options.artifactRoot && priorCheckpoint !== undefined
        ? verifyCheckpointArtifacts(
          priorCheckpoint,
          options.artifactRoot,
          {
            ...(executionProfile?.value.machineChainConfigurations
              ? {
                machineChainConfigurations:
                  executionProfile.value.machineChainConfigurations,
              }
              : {}),
            renderTrustStore,
            humanReviewTrustStore,
            humanReviewCampaignHeads:
              options.humanReviewCampaignHeads,
          },
        )
        : Promise.resolve(undefined),
    ]);
    const envelope = prepareEditorialEvaluation(casesValue, datasetValue, {
      mode: options.mode,
      splits: options.splits,
      ...(options.seeds ? { seeds: options.seeds } : {}),
      allowHoldout: options.allowHoldout,
      requireFrozenInputs: options.requireFrozenInputs,
      codeCommit,
      dependencies,
      ...(rulePack ? { rulePack } : {}),
      ...(executionProfile ? { executionProfile } : {}),
      ...(plannerModel ? { plannerModel } : {}),
      ...(curatorModel ? { curatorModel } : {}),
      ...(criticIdentity ? { criticIdentity } : {}),
      ...(renderTrustStore
        ? {
          renderAttestationTrust: {
            status: "available" as const,
            value: renderTrustStore.identity,
          },
        }
        : {}),
      ...(humanReviewTrustStore
        ? {
          humanReviewTrust: {
            status: "available" as const,
            value: humanReviewTrustStore.identity,
          },
        }
        : {}),
      ...(hardwareEnvironment ? { environment: hardwareEnvironment } : {}),
      ...(verifiedMedia
        ? {
          verifiedMediaSha256ByKey:
            verifiedMedia.verifiedMediaSha256ByKey,
          mediaProbes: verifiedMedia.mediaProbes,
        }
        : {}),
      ...(Object.keys(frozenEvidenceBundlesByCaseId).length > 0
        ? { frozenEvidenceBundlesByCaseId }
        : {}),
      ...(verifiedArtifacts ? { verifiedArtifacts } : {}),
      ...(priorCheckpoint === undefined
        ? {}
        : { priorCheckpoint }),
    });
    let executionResult: EditorialDevExecuteAndPublishResult | undefined;
    let formalExecutionIsolation:
      | FormalExecutionPathIsolation
      | undefined;
    let recoveryReceipt: EditorialDevRecoveryReceipt | undefined;
    let reportEnvelope = envelope;
    if (options.executeDevRun) {
      if (!envelope.validation.valid) {
        throw new Error(
          "正式 Dev 执行在输入验证未通过时拒绝启动模型。",
        );
      }
      if (
        envelope.plan.status !== "available"
        || envelope.checkpoint.status !== "available"
      ) {
        throw new Error("正式 Dev 执行缺少可用 RunPlan/checkpoint。");
      }
      if (
        envelope.resume.status === "available"
        && !envelope.resume.value.compatible
      ) {
        throw new Error(
          "正式 Dev 执行拒绝不兼容的 resume checkpoint。",
        );
      }
      if (
        options.requireCompletionEligible
        && envelope.plan.value.completionEligibility.status !== "available"
      ) {
        throw new Error(
          "RunPlan 尚不满足 --require-completion-eligible。",
        );
      }
      if (
        !options.expectedPlanDigest
        || !options.artifactRoot
        || !options.renderPrivateKeyPath
        || !options.expectedModelRuntimeDigest
        || !options.expectedRenderRuntimeDigest
        || !modelRuntime
        || !renderRuntime
        || !renderTrustStore
        || !verifiedMedia
      ) {
        throw new Error(
          "正式 Dev 执行的运行时、信任、媒体或外置摘要未完整加载。",
        );
      }
      const checkpointTemplate = priorCheckpoint
        ?? envelope.checkpoint.value;
      const startedAt = new Date().toISOString();
      const selector: EditorialDevRunSelector =
        options.executeDevRun === "next"
          ? "next"
          : { runId: options.executeDevRun };
      const preflight = prepareEditorialDevMachineExecution({
        plan: envelope.plan.value,
        expectedPlanDigest: options.expectedPlanDigest,
        checkpoint: checkpointTemplate,
        selector,
        startedAt,
        ...(verifiedArtifacts ? { verifiedArtifacts } : {}),
      });
      const isolation = await assertFormalExecutionPathIsolation({
        artifactRoot: options.artifactRoot,
        renderRuntime,
        ...(options.outputPath ? { outputPath: options.outputPath } : {}),
      });
      formalExecutionIsolation = isolation;
      const controller = new AbortController();
      const children = new Set<{ kill: (signal?: string) => void }>();
      let renderSidecar: EditorialLocalRenderSidecarClient | undefined;
      let hardAbortTimer: ReturnType<typeof setTimeout> | undefined;
      let forceAbort = false;
      const forceStopChildren = () => {
        forceAbort = true;
        for (const child of children) {
          try {
            child.kill();
          } catch {
            // The AbortSignal remains the authoritative cancellation path.
          }
        }
      };
      const abortExecution = () => {
        if (controller.signal.aborted) {
          forceStopChildren();
          return;
        }
        controller.abort();
        hardAbortTimer = setTimeout(forceStopChildren, 10_000);
        hardAbortTimer.unref?.();
      };
      process.on("SIGINT", abortExecution);
      process.on("SIGTERM", abortExecution);
      try {
        await assertFormalExecutionPathIsolationStable(isolation);
        renderSidecar = createEditorialLocalRenderSidecarClient({
          descriptor: renderRuntime,
          signingPrivateKeyPath: options.renderPrivateKeyPath,
          trustedPublicKeys: renderTrustStore.trustedPublicKeys,
          forbiddenRoots: isolation.forbiddenPrivateKeyRoots,
          registerChild(child) {
            children.add(child);
            if (forceAbort) child.kill();
          },
        });
        await renderSidecar.ready();
        await assertFormalExecutionPathIsolationStable(isolation);
        controller.signal.throwIfAborted();
        const jsonAdapter = createEditorialLocalJsonRuntimeAdapter(
          modelRuntime,
          {
            expectedDescriptorDigestSha256:
              options.expectedModelRuntimeDigest,
            async beforeFirstAcquire(signal) {
              signal?.throwIfAborted();
              const measured = await verifyDatasetMedia(
                datasetValue,
                options.datasetPath,
                new Set(preflight.target.materialKeys),
              );
              assertEditorialDevMediaBarrier(
                preflight,
                measured.mediaProbes,
              );
              await assertFormalExecutionPathIsolationStable(isolation);
              signal?.throwIfAborted();
            },
          },
        );
        const casesManifest = casesValue as EditorialCasesManifest;
        const editorialCase = casesManifest.cases.find(
          (candidate) => candidate.id === preflight.target.caseId,
        );
        const evidenceBundle =
          frozenEvidenceBundlesByCaseId[preflight.target.caseId];
        if (!editorialCase || !evidenceBundle) {
          throw new Error(
            `run ${preflight.target.runId} 缺少精确 Case/Evidence Bundle。`,
          );
        }
        const executorInput = assembleEditorialDevExecutorInput({
          preflight,
          datasetId: envelope.plan.value.datasetId,
          editorialCase,
          evidenceBundle,
          mediaProbes: verifiedMedia.mediaProbes,
          modelRuntime,
          renderRuntime,
          renderTrustStore,
          jsonAdapter,
          renderer: renderSidecar.adapter,
          signal: controller.signal,
        });
        await assertFormalExecutionPathIsolationStable(isolation);
        const expectedArtifactRootIdentity =
          createEditorialDevArtifactRootIdentity({
            realPath: isolation.artifactRoot.realPath,
            dev: isolation.artifactRoot.dev.toString(10),
            ino: isolation.artifactRoot.ino.toString(10),
            mode: isolation.artifactRoot.mode.toString(10),
          });
        executionResult = await executeAndPublishEditorialDevRun({
          executorInput,
          plan: envelope.plan.value,
          expectedPlanDigest: options.expectedPlanDigest,
          artifactRoot: isolation.artifactRootRealPath,
          expectedArtifactRootIdentity,
          attempt: preflight.attempt,
          startedAt: preflight.startedAt,
          checkpointTemplate: preflight.checkpointTemplate,
          signal: controller.signal,
        });
        recoveryReceipt = createEditorialDevRecoveryReceipt(
          executionResult,
        );
        emitEditorialDevRecoveryReceipt(recoveryReceipt);
      } finally {
        try {
          await renderSidecar?.close();
        } finally {
          if (hardAbortTimer) clearTimeout(hardAbortTimer);
          process.removeListener("SIGINT", abortExecution);
          process.removeListener("SIGTERM", abortExecution);
        }
      }
      reportEnvelope = {
        ...envelope,
        checkpoint: {
          status: "available",
          value: executionResult.publication.checkpoint,
        },
        execution: {
          status: "available",
          value: {
            executorVersion: "clipiq.editorial-dev-machine-chain/v1",
          },
        },
      };
    }
    const report = {
      casesPath: options.casesPath,
      datasetPath: options.datasetPath,
      envelope: reportEnvelope,
      ...(executionResult
        ? {
          machineExecution: {
            version: 1 as const,
            runId: executionResult.machineResult.runId,
            status: executionResult.machineResult.status,
            planDigest: reportEnvelope.plan.status === "available"
              ? reportEnvelope.plan.value.planDigest
              : "",
            runDirectory: executionResult.publication.runDirectory,
            checkpointPath: executionResult.publication.checkpointPath,
            checkpointSha256:
              executionResult.publication.checkpointSha256,
            checkpointBytes:
              executionResult.publication.checkpointBytes,
            modelRuntimeDescriptorDigestSha256:
              modelRuntime?.descriptorDigestSha256,
            renderRuntimeDescriptorDigestSha256:
              renderRuntime?.digest,
            renderTrustStoreDigestSha256:
              executionResult.publication
                .renderTrustStoreDigestSha256,
          },
        }
        : {}),
    };
    const finalization = await finalizeEditorialReportOutput({
      ...(options.outputPath ? { outputPath: options.outputPath } : {}),
      report,
      ...(formalExecutionIsolation?.reportOutput
        ? {
          formalOutputParent:
            formalExecutionIsolation.reportOutput,
        }
        : {}),
      ...(recoveryReceipt ? { recoveryReceipt } : {}),
      emitReport(reportWriteFailure) {
        if (options.json) {
          console.log(JSON.stringify(report, null, 2));
        } else {
          printHumanSummary(
            report,
            reportWriteFailure ? undefined : options.outputPath,
          );
        }
      },
    });
    if (finalization.reportWriteFailure) {
      process.exitCode = 2;
      return;
    }
    if (!reportEnvelope.validation.valid) {
      process.exitCode = 1;
    } else if (
      reportEnvelope.resume.status === "available"
      && !reportEnvelope.resume.value.compatible
    ) {
      process.exitCode = 1;
    } else if (
      options.requireCompletionEligible
      && (
        reportEnvelope.plan.status !== "available"
        || reportEnvelope.plan.value.completionEligibility.status !== "available"
      )
    ) {
      process.exitCode = 1;
    }
  } catch (error) {
    if (
      error instanceof EditorialDevRunPublisherError
      && error.runPublished
    ) {
      emitEditorialPublisherRecoveryEvent(error);
    }
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 2;
  }
}

const invokedScriptPath = process.argv[1]
  ? path.resolve(process.argv[1])
  : "";
if (invokedScriptPath === path.resolve(fileURLToPath(import.meta.url))) {
  void main();
}
