import {
  KeyObject,
  createHash,
  createPublicKey,
} from "node:crypto";
import type {
  EditPlan,
  EditScriptArtifact,
  EditScriptCriticExecutionIdentity,
  EditScriptReviewReport,
  EditorialModelExecutionStage,
  EditorialModelExecutionTraceV1,
  EditorialOperatorDeclaredModelIdentity,
  EditorialServerReportedModel,
  MaterialAudit,
  UsefulContentInventory,
  UsefulRetentionMetrics,
} from "../../src/types";
import {
  canonicalEditorialCasesJson,
  digestEditorialCases,
  type EditorialCase,
} from "./editorial-cases";
import {
  editorialMaterialSourceBindingDigest,
} from "./editorial-evaluation-runner";
import {
  digestEditorialEvidenceBundle,
  validateEditorialEvidenceBundle,
  type EditorialEvidenceBundle,
} from "./editorial-evidence-bundle";
import {
  createEditorialModelExecutionTrace,
  digestEditorialMediaContentBindingsForExecution,
  validateEditorialModelExecutionTrace,
} from "./editorial-model-execution-trace";
import {
  normalizeEditorialDevMachineConfiguration,
  type EditorialEvaluationMachineChainConfiguration,
} from "./editorial-dev-machine-contract";
import {
  buildEditorialEditPlanSources,
  buildEditorialEvidenceCandidates,
  digestEditorialDevModelRequest,
  editorialDevResponseFormat,
  sumEditorialUsefulRangesUs,
} from "./editorial-dev-model-request";
import {
  parseRenderedFfprobeVideoIdentity,
} from "./media-probe-identity";
import type { VlogCandidate } from "../editing/candidate-builder";
import {
  buildUsefulContentCuratorPrompt,
  calculateUsefulRetention,
  parseUsefulContentInventory,
  summarizeUsefulInventoryBySource,
  usefulCandidatesFromInventory,
  USEFUL_CONTENT_INVENTORY_SCHEMA,
} from "../editing/useful-content-retention";
import {
  buildVlogPlannerPrompt,
  parseVlogPlannerOutput,
  VLOG_PLANNER_OUTPUT_SCHEMA,
  type PlannerSourceDecision,
} from "../editing/vlog-planner";
import {
  compileEditPlan,
} from "../editing/edit-plan-compiler";
import {
  buildEditScriptArtifact,
  buildEditScriptReviewPrompt,
  EDIT_SCRIPT_REVIEW_SCHEMA,
  EDIT_SCRIPT_SCORE_KEYS,
  parseEditScriptReview,
  validateEditScriptCriticExecutionIdentity,
} from "../editing/edit-script-reviewer";
import {
  PROXY_RENDERER_ID,
  PROXY_RENDERER_VERSION,
  PROXY_RENDER_PREFLIGHT_SCHEMA,
  digestProxyFfprobeDocument,
  finalVideoSpecForCanvas,
  proxyVideoSpecForCanvas,
  type ProxyRenderManifest,
  type ProxyRenderPreflightIdentity,
} from "../editing/proxy-renderer";
import {
  canonicalRenderAttestationJson,
  createRenderAttestationRequest,
  verifyRenderAttestationReceipt,
  type RenderAttestationRequest,
  type RenderAttestedOutput,
  type RenderExecutorIdentity,
  type RenderSourceIdentity,
  type SignedRenderAttestationReceipt,
  type TrustedRenderExecutorKey,
} from "./render-attestation";

const SHA256_PATTERN = /^[a-f0-9]{64}$/;
const SAFE_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:@/-]{0,255}$/;
const UINT32_MAX = 0xffff_ffff;

export type EditorialDevModelIdentity =
  EditorialOperatorDeclaredModelIdentity;

export type EditorialDevJsonStage = EditorialModelExecutionStage;

export type EditorialDevJsonGenerationRequest = {
  stage: EditorialDevJsonStage;
  seed: number;
  identity: EditorialDevModelIdentity;
  systemText: string;
  userText: string;
  responseSchema: unknown;
  responseFormat: {
    type: "json_schema";
    name: string;
    strict: false;
    schema: unknown;
  };
  sampling: Record<string, unknown>;
  promptDigestSha256: string;
  inputDigestSha256: string;
  signal?: AbortSignal;
};

export type EditorialDevJsonAdapter = {
  generateJson(
    request: EditorialDevJsonGenerationRequest,
  ): Promise<EditorialDevJsonGenerationResult>;
};

export type EditorialDevJsonGenerationResult = {
  parsed: unknown;
  serverReportedModel: EditorialServerReportedModel;
};

export type EditorialDevMediaSource = {
  sourcePath: string;
  mediaSha256: string;
  bytes: number;
  durationUs: number;
  ffprobeDigestSha256: string;
};

export type EditorialDevRendererResult = {
  manifest: ProxyRenderManifest;
  ffprobeDocument: unknown;
  observedOutput: RenderAttestedOutput;
  signedReceipt: SignedRenderAttestationReceipt;
};

/**
 * This interface is the process boundary. A production implementation may
 * delegate both calls to a controlled renderer sidecar. The executor never
 * receives a private key and cannot manufacture a receipt.
 */
export type EditorialDevRendererAdapter = {
  preflight(input: {
    plan: EditPlan;
    expectedPlan: ProxyRenderPreflightIdentity["plan"];
    requiredSources: RenderSourceIdentity[];
    sourceBindings: Record<string, string>;
    quality: "proxy" | "final";
    subtitleMode: "external" | "burn" | "none";
    signal?: AbortSignal;
  }): Promise<ProxyRenderPreflightIdentity>;
  render(input: {
    plan: EditPlan;
    preflight: ProxyRenderPreflightIdentity;
    request: RenderAttestationRequest;
    signal?: AbortSignal;
  }): Promise<EditorialDevRendererResult>;
};

export type EditorialDevExecutorInput = {
  runId: string;
  seed: number;
  case: EditorialCase;
  expectedCaseDigestSha256: string;
  datasetId: string;
  evidenceBundle: EditorialEvidenceBundle;
  expectedEvidenceBundleDigestSha256: string;
  expectedMaterialContentBindings: Record<string, string>;
  expectedMediaSourceBindings: Record<string, string>;
  mediaSources: Record<string, EditorialDevMediaSource>;
  goal: string;
  targetDurationUs: number;
  canvas: EditPlan["canvas"];
  planId: string;
  sessionId: string;
  generatedAt: number;
  curatorAssessedAt: number;
  criticCreatedAt: number;
  minimumUsefulContentRecall?: number;
  methodologyIds?: string[];
  curatorModel: EditorialDevModelIdentity;
  plannerModel: EditorialDevModelIdentity;
  criticIdentity: EditScriptCriticExecutionIdentity;
  sampling?: Record<string, unknown>;
  render: {
    quality?: "proxy" | "final";
    subtitleMode?: "external" | "burn" | "none";
    requestId: string;
    requestedAt: string;
    executor: RenderExecutorIdentity;
    trustedPublicKeys: readonly TrustedRenderExecutorKey[];
    trustStoreDigestSha256: string;
  };
  jsonAdapter: EditorialDevJsonAdapter;
  renderer: EditorialDevRendererAdapter;
  signal?: AbortSignal;
};

export type EditorialDevMachineArtifacts = {
  evidence_bundle: EditorialEvidenceBundle;
  useful_inventory: UsefulContentInventory;
  edit_plan: EditPlan;
  edit_script: EditScriptArtifact;
  script_evaluation: EditScriptReviewReport;
  proxy: {
    outputPath: string;
    sha256: string;
    bytes: number;
  };
  proxy_manifest: ProxyRenderManifest;
  ffprobe: {
    document: unknown;
    documentDigestSha256: string;
  };
  render_attestation_request: RenderAttestationRequest;
  render_attestation_receipt: SignedRenderAttestationReceipt;
};

export type EditorialDevMachineChainResult = {
  schemaVersion: "clipiq.editorial-dev-machine-chain/v1";
  runId: string;
  caseId: string;
  split: "dev";
  seed: number;
  status: "awaiting_human_review";
  completed: false;
  humanReviewRequired: true;
  planner: {
    provider: string;
    model: string;
    revision: string;
    promptDigestSha256: string;
    inputDigestSha256: string;
  };
  critic: {
    identity: EditScriptCriticExecutionIdentity;
    inputDigestSha256: string;
    independentFromPlanner: boolean;
  };
  render: {
    requestDigestSha256: string;
    receiptDigestSha256: string;
    signerKeyId: string;
    trustStoreDigestSha256: string;
  };
  candidates: VlogCandidate[];
  artifacts: EditorialDevMachineArtifacts;
};

type PreparedInput = {
  caseDigestSha256: string;
  evidenceBundleDigestSha256: string;
  bindings: Record<string, string>;
  sourceBindings: Record<string, string>;
  mediaSources: Record<string, EditorialDevMediaSource>;
  curatorModel: EditorialDevModelIdentity;
  plannerModel: EditorialDevModelIdentity;
  criticIdentity: EditScriptCriticExecutionIdentity;
  sampling: Record<string, unknown>;
  machineConfiguration: EditorialEvaluationMachineChainConfiguration;
  trustedPublicKeys: TrustedRenderExecutorKey[];
  renderTrustStoreDigestSha256: string;
};

function responseFormatFor(
  stage: EditorialDevJsonStage,
  schema: unknown,
): EditorialDevJsonGenerationRequest["responseFormat"] {
  return editorialDevResponseFormat(stage, schema);
}

function abortError(): Error {
  const error = new Error("Dev 机器闭环执行已取消");
  error.name = "AbortError";
  return error;
}

function ensureNotAborted(signal?: AbortSignal): void {
  if (signal?.aborted) throw abortError();
}

function strictString(value: unknown, label: string): string {
  if (typeof value !== "string" || !value.trim() || value !== value.trim()) {
    throw new Error(`${label} 必须是无首尾空白的非空字符串。`);
  }
  return value;
}

function strictIdentifier(value: unknown, label: string): string {
  const result = strictString(value, label);
  if (!SAFE_ID_PATTERN.test(result)) {
    throw new Error(`${label} 不是合法的稳定标识。`);
  }
  return result;
}

function strictSha256(value: unknown, label: string): string {
  const result = strictString(value, label);
  if (!SHA256_PATTERN.test(result)) {
    throw new Error(`${label} 必须是小写 SHA-256。`);
  }
  return result;
}

function strictPositiveSafeInteger(value: unknown, label: string): number {
  if (!Number.isSafeInteger(value) || Number(value) <= 0) {
    throw new Error(`${label} 必须是正安全整数。`);
  }
  return Number(value);
}

function sortedRecord<T>(value: Record<string, T>): Record<string, T> {
  return Object.fromEntries(
    Object.entries(value).sort(([left], [right]) =>
      left.localeCompare(right)),
  );
}

function canonicalDigest(domain: string, value: unknown): string {
  return createHash("sha256")
    .update(`${domain}\n`, "utf8")
    .update(canonicalEditorialCasesJson(value), "utf8")
    .digest("hex");
}

function renderCanonicalDigest(value: unknown): string {
  return createHash("sha256")
    .update(canonicalRenderAttestationJson(value), "utf8")
    .digest("hex");
}

function jsonDigest(value: unknown): string {
  return createHash("sha256")
    .update(JSON.stringify(value), "utf8")
    .digest("hex");
}

function sameCanonical(left: unknown, right: unknown): boolean {
  try {
    return canonicalEditorialCasesJson(left)
      === canonicalEditorialCasesJson(right);
  } catch {
    return false;
  }
}

function normalizeModelIdentity(
  value: EditorialDevModelIdentity,
  label: string,
): EditorialDevModelIdentity {
  return {
    provider: strictString(value?.provider, `${label}.provider`),
    model: strictString(value?.model, `${label}.model`),
    revision: strictString(value?.revision, `${label}.revision`),
  };
}

function normalizeBindings(
  value: Record<string, string>,
  label: string,
): Record<string, string> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error(`${label} 必须是对象。`);
  }
  const entries = Object.entries(value).map(([key, digest]) => [
    strictIdentifier(key, `${label} key`),
    strictSha256(digest, `${label}.${key}`),
  ] as const);
  if (entries.length === 0) throw new Error(`${label} 不能为空。`);
  return sortedRecord(Object.fromEntries(entries));
}

function normalizeMediaSources(
  value: Record<string, EditorialDevMediaSource>,
): Record<string, EditorialDevMediaSource> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("mediaSources 必须是对象。");
  }
  const entries = Object.entries(value).map(([materialKey, source]) => [
    strictIdentifier(materialKey, "mediaSources key"),
    {
      sourcePath: strictString(
        source?.sourcePath,
        `mediaSources.${materialKey}.sourcePath`,
      ),
      mediaSha256: strictSha256(
        source?.mediaSha256,
        `mediaSources.${materialKey}.mediaSha256`,
      ),
      bytes: strictPositiveSafeInteger(
        source?.bytes,
        `mediaSources.${materialKey}.bytes`,
      ),
      durationUs: strictPositiveSafeInteger(
        source?.durationUs,
        `mediaSources.${materialKey}.durationUs`,
      ),
      ffprobeDigestSha256: strictSha256(
        source?.ffprobeDigestSha256,
        `mediaSources.${materialKey}.ffprobeDigestSha256`,
      ),
    },
  ] as const);
  if (entries.length === 0) throw new Error("mediaSources 不能为空。");
  return sortedRecord(Object.fromEntries(entries));
}

function normalizeRenderTrustStore(
  value: readonly TrustedRenderExecutorKey[],
): {
  trustedPublicKeys: TrustedRenderExecutorKey[];
  digestSha256: string;
} {
  if (!Array.isArray(value) || value.length === 0) {
    throw new Error("render.trustedPublicKeys 必须是非空数组。");
  }
  const keyIds = new Set<string>();
  const publicKeyDigests = new Set<string>();
  const trustedPublicKeys = value.map((entry, index) => {
    const keyId = strictIdentifier(
      entry?.keyId,
      `render.trustedPublicKeys[${index}].keyId`,
    );
    if (keyIds.has(keyId)) {
      throw new Error("render.trustedPublicKeys 包含重复 keyId。");
    }
    const executor = {
      executorId: strictIdentifier(
        entry?.executor?.executorId,
        `render.trustedPublicKeys[${index}].executor.executorId`,
      ),
      executorVersion: strictString(
        entry?.executor?.executorVersion,
        `render.trustedPublicKeys[${index}].executor.executorVersion`,
      ),
      buildSha256: strictSha256(
        entry?.executor?.buildSha256,
        `render.trustedPublicKeys[${index}].executor.buildSha256`,
      ),
      configurationSha256: strictSha256(
        entry?.executor?.configurationSha256,
        `render.trustedPublicKeys[${index}].executor.configurationSha256`,
      ),
    };
    const rawPublicKey = entry?.publicKey;
    if (rawPublicKey === undefined || rawPublicKey === null) {
      throw new Error(
        `render.trustedPublicKeys[${index}].publicKey 不能为空。`,
      );
    }
    if (
      !(rawPublicKey instanceof KeyObject)
      && Buffer.from(rawPublicKey as string | Buffer)
        .toString("utf8")
        .includes("PRIVATE KEY")
    ) {
      throw new Error("render trust store 不能包含 private key。");
    }
    let publicKey: KeyObject;
    try {
      publicKey = rawPublicKey instanceof KeyObject
        ? rawPublicKey
        : createPublicKey(rawPublicKey);
    } catch (error) {
      throw new Error(
        `render.trustedPublicKeys[${index}] 公钥无法加载：${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
    if (
      publicKey.type !== "public"
      || publicKey.asymmetricKeyType !== "ed25519"
    ) {
      throw new Error("render trust store 只接受 Ed25519 public key。");
    }
    const publicKeyDigest = createHash("sha256")
      .update(publicKey.export({ type: "spki", format: "der" }))
      .digest("hex");
    if (publicKeyDigests.has(publicKeyDigest)) {
      throw new Error("render trust store 重复授权了同一公钥。");
    }
    keyIds.add(keyId);
    publicKeyDigests.add(publicKeyDigest);
    return {
      keyId,
      executor,
      publicKey: publicKey.export({
        type: "spki",
        format: "pem",
      }).toString(),
    } satisfies TrustedRenderExecutorKey;
  }).sort((left, right) => left.keyId.localeCompare(right.keyId));
  return {
    trustedPublicKeys,
    digestSha256: renderCanonicalDigest({
      version: 1,
      keys: trustedPublicKeys.map((entry) => ({
        keyId: entry.keyId,
        executor: entry.executor,
        publicKeyPem: entry.publicKey,
      })),
    }),
  };
}

function assertExactKeys(
  actual: readonly string[],
  expected: readonly string[],
  label: string,
): void {
  const left = [...actual].sort();
  const right = [...expected].sort();
  if (JSON.stringify(left) !== JSON.stringify(right)) {
    throw new Error(`${label} 必须精确覆盖当前 Dev case 素材。`);
  }
}

function prepareInput(input: EditorialDevExecutorInput): PreparedInput {
  ensureNotAborted(input.signal);
  strictIdentifier(input.runId, "runId");
  if (
    !Number.isInteger(input.seed)
    || input.seed < 0
    || input.seed > UINT32_MAX
  ) {
    throw new Error("seed 必须是 uint32。");
  }
  if (!input.case || typeof input.case !== "object") {
    throw new Error("case 必须是对象。");
  }
  strictIdentifier(input.case.id, "case.id");
  if (input.case.split !== "dev") {
    throw new Error("Dev 机器闭环只允许执行 split=dev，禁止执行 Holdout/Stress。");
  }
  if (
    !Array.isArray(input.case.materialKeys)
    || input.case.materialKeys.length === 0
    || input.case.materialKeys.some((key) =>
      typeof key !== "string" || !SAFE_ID_PATTERN.test(key))
    || new Set(input.case.materialKeys).size !== input.case.materialKeys.length
  ) {
    throw new Error("case.materialKeys 必须是非空、唯一的稳定素材 ID。");
  }
  const caseDigestSha256 = digestEditorialCases(input.case);
  if (
    caseDigestSha256
      !== strictSha256(
        input.expectedCaseDigestSha256,
        "expectedCaseDigestSha256",
      )
  ) {
    throw new Error("case 内容与外置冻结 case digest 不一致。");
  }
  const datasetId = strictIdentifier(input.datasetId, "datasetId");
  if (input.evidenceBundle?.datasetId !== datasetId) {
    throw new Error("Evidence Bundle datasetId 与冻结 dataset 不一致。");
  }
  const evidenceBundleDigestSha256 = digestEditorialEvidenceBundle(
    input.evidenceBundle,
  );
  if (
    evidenceBundleDigestSha256
      !== strictSha256(
        input.expectedEvidenceBundleDigestSha256,
        "expectedEvidenceBundleDigestSha256",
      )
  ) {
    throw new Error("Evidence Bundle 与外置冻结 digest 不一致。");
  }
  const bindings = normalizeBindings(
    input.expectedMaterialContentBindings,
    "expectedMaterialContentBindings",
  );
  const sourceBindings = normalizeBindings(
    input.expectedMediaSourceBindings,
    "expectedMediaSourceBindings",
  );
  const mediaSources = normalizeMediaSources(input.mediaSources);
  assertExactKeys(
    Object.keys(bindings),
    input.case.materialKeys,
    "expectedMaterialContentBindings",
  );
  assertExactKeys(
    Object.keys(mediaSources),
    input.case.materialKeys,
    "mediaSources",
  );
  assertExactKeys(
    Object.keys(sourceBindings),
    input.case.materialKeys,
    "expectedMediaSourceBindings",
  );
  for (const materialKey of input.case.materialKeys) {
    if (mediaSources[materialKey].mediaSha256 !== bindings[materialKey]) {
      throw new Error(`素材 ${materialKey} 的冻结内容 SHA 与媒体身份不一致。`);
    }
    if (
      editorialMaterialSourceBindingDigest(
        materialKey,
        mediaSources[materialKey].sourcePath,
      ) !== sourceBindings[materialKey]
    ) {
      throw new Error(`素材 ${materialKey} 的执行路径与冻结 source binding 不一致。`);
    }
  }
  const renderTrustStore = normalizeRenderTrustStore(
    input.render?.trustedPublicKeys,
  );
  const expectedRenderTrustStoreDigestSha256 = strictSha256(
    input.render?.trustStoreDigestSha256,
    "render.trustStoreDigestSha256",
  );
  if (
    renderTrustStore.digestSha256
      !== expectedRenderTrustStoreDigestSha256
  ) {
    throw new Error("render trust store 与冻结 digest 不一致。");
  }
  const evidenceValidation = validateEditorialEvidenceBundle(
    input.evidenceBundle,
    {
      expectedDatasetId: datasetId,
      expectedCase: input.case,
      expectedMaterialContentBindings: bindings,
      mediaDurationsUs: Object.fromEntries(
        Object.entries(mediaSources).map(([key, source]) => [
          key,
          source.durationUs,
        ]),
      ),
    },
  );
  if (
    !evidenceValidation.valid
    || evidenceValidation.measuredDigest !== evidenceBundleDigestSha256
  ) {
    throw new Error(
      `Evidence Bundle 前置校验失败：${
        evidenceValidation.errors.map((item) => item.code).join(", ")
      }`,
    );
  }
  strictString(input.goal, "goal");
  strictPositiveSafeInteger(input.targetDurationUs, "targetDurationUs");
  strictIdentifier(input.planId, "planId");
  if (!/^[A-Za-z0-9._-]+$/.test(input.planId)) {
    throw new Error("planId 必须满足 renderer 安全路径约束。");
  }
  strictIdentifier(input.sessionId, "sessionId");
  for (const [key, value] of Object.entries(input.canvas)) {
    if (!Number.isFinite(value) || Number(value) <= 0) {
      throw new Error(`canvas.${key} 必须是有限正数。`);
    }
  }
  strictPositiveSafeInteger(input.generatedAt, "generatedAt");
  strictPositiveSafeInteger(input.curatorAssessedAt, "curatorAssessedAt");
  strictPositiveSafeInteger(input.criticCreatedAt, "criticCreatedAt");
  if (
    input.minimumUsefulContentRecall !== undefined
    && (
      !Number.isFinite(input.minimumUsefulContentRecall)
      || input.minimumUsefulContentRecall < 0.85
      || input.minimumUsefulContentRecall > 1
    )
  ) {
    throw new Error(
      "formal Dev chain 的 minimumUsefulContentRecall 必须在 [0.85, 1]。",
    );
  }
  const curatorModel = normalizeModelIdentity(
    input.curatorModel,
    "curatorModel",
  );
  const plannerModel = normalizeModelIdentity(
    input.plannerModel,
    "plannerModel",
  );
  const criticIdentity = validateEditScriptCriticExecutionIdentity(
    input.criticIdentity,
  );
  const machineConfiguration = normalizeEditorialDevMachineConfiguration({
    version: 1,
    planId: input.planId,
    sessionId: input.sessionId,
    generatedAt: input.generatedAt,
    curatorAssessedAt: input.curatorAssessedAt,
    criticCreatedAt: input.criticCreatedAt,
    goal: input.goal,
    targetDurationUs: input.targetDurationUs,
    canvas: input.canvas,
    minimumUsefulContentRecall:
      input.minimumUsefulContentRecall ?? 0.85,
    methodologyIds: input.methodologyIds || [],
    sampling: input.sampling || { temperature: 0 },
    render: {
      quality: input.render.quality || "proxy",
      subtitleMode: input.render.subtitleMode || "external",
      requestId: input.render.requestId,
      requestedAt: input.render.requestedAt,
      executor: input.render.executor,
    },
  });
  const sampling = machineConfiguration.sampling;
  strictIdentifier(input.render.requestId, "render.requestId");
  const requestedAt = strictString(
    input.render.requestedAt,
    "render.requestedAt",
  );
  if (
    !Number.isFinite(Date.parse(requestedAt))
    || new Date(Date.parse(requestedAt)).toISOString() !== requestedAt
  ) {
    throw new Error("render.requestedAt 必须是 canonical ISO 时间。");
  }
  for (const [key, value] of Object.entries(input.render.executor || {})) {
    if (key.endsWith("Sha256")) strictSha256(value, `render.executor.${key}`);
    else strictIdentifier(value, `render.executor.${key}`);
  }
  if (
    !input.render.executor
    || Object.keys(input.render.executor).sort().join(",")
      !== [
        "buildSha256",
        "configurationSha256",
        "executorId",
        "executorVersion",
      ].sort().join(",")
  ) {
    throw new Error("render.executor 身份字段不完整。");
  }
  if (
    !Array.isArray(input.render.trustedPublicKeys)
    || input.render.trustedPublicKeys.length === 0
  ) {
    throw new Error("renderer 必须提供外置受信公钥集合。");
  }
  const trustedKeyIds = input.render.trustedPublicKeys.map((key) =>
    strictIdentifier(key?.keyId, "render.trustedPublicKeys.keyId"));
  if (new Set(trustedKeyIds).size !== trustedKeyIds.length) {
    throw new Error("renderer 受信 keyId 不能重复。");
  }
  return {
    caseDigestSha256,
    evidenceBundleDigestSha256,
    bindings,
    sourceBindings,
    mediaSources,
    curatorModel,
    plannerModel,
    criticIdentity,
    sampling,
    machineConfiguration,
    trustedPublicKeys: renderTrustStore.trustedPublicKeys,
    renderTrustStoreDigestSha256:
      expectedRenderTrustStoreDigestSha256,
  };
}

async function generateJson(input: {
  adapter: EditorialDevJsonAdapter;
  stage: EditorialDevJsonStage;
  prompt: { systemText: string; userText: string };
  schema: unknown;
  seed: number;
  identity: EditorialDevModelIdentity;
  sampling: Record<string, unknown>;
  upstreamBindings: Record<string, string>;
  signal?: AbortSignal;
}): Promise<{
  parsed: unknown;
  promptDigestSha256: string;
  inputDigestSha256: string;
  execution: Readonly<EditorialModelExecutionTraceV1>;
}> {
  ensureNotAborted(input.signal);
  const digests = digestEditorialDevModelRequest(input);
  const adapterResult = await input.adapter.generateJson({
    stage: input.stage,
    seed: input.seed,
    identity: { ...input.identity },
    systemText: input.prompt.systemText,
    userText: input.prompt.userText,
    responseSchema: structuredClone(input.schema),
    responseFormat: structuredClone(
      responseFormatFor(input.stage, input.schema),
    ),
    sampling: structuredClone(input.sampling),
    ...digests,
    signal: input.signal,
  });
  ensureNotAborted(input.signal);
  if (
    !adapterResult
    || typeof adapterResult !== "object"
    || Array.isArray(adapterResult)
    || Object.getPrototypeOf(adapterResult) !== Object.prototype
  ) {
    throw new Error(
      `formal ${input.stage} adapter result must be a plain object.`,
    );
  }
  const resultKeys: string[] = [];
  const resultValues = new Map<string, unknown>();
  for (const key of Reflect.ownKeys(adapterResult)) {
    if (typeof key !== "string") {
      throw new Error(
        `formal ${input.stage} adapter result contains a symbol field.`,
      );
    }
    const descriptor = Object.getOwnPropertyDescriptor(adapterResult, key);
    if (
      !descriptor
      || !descriptor.enumerable
      || !Object.prototype.hasOwnProperty.call(descriptor, "value")
    ) {
      throw new Error(
        `formal ${input.stage} adapter result must contain data fields only.`,
      );
    }
    resultKeys.push(key);
    resultValues.set(key, descriptor.value);
  }
  if (
    JSON.stringify(resultKeys.sort())
      !== JSON.stringify(["parsed", "serverReportedModel"])
  ) {
    throw new Error(
      `formal ${input.stage} adapter result contains unknown or missing fields.`,
    );
  }
  const serverReportedModel = resultValues.get(
    "serverReportedModel",
  ) as EditorialServerReportedModel;
  if (serverReportedModel?.status !== "available") {
    throw new Error(
      `formal ${input.stage} execution requires response.model.`,
    );
  }
  if (serverReportedModel.model !== input.identity.model) {
    throw new Error(
      `formal ${input.stage} response.model does not exactly match the operator-declared model.`,
    );
  }
  const execution = createEditorialModelExecutionTrace({
    stage: input.stage,
    seed: input.seed,
    operatorDeclaredIdentity: input.identity,
    serverReportedModel,
    upstreamBindings: input.upstreamBindings,
    promptDigestSha256: digests.promptDigestSha256,
    inputDigestSha256: digests.inputDigestSha256,
    parsedOutput: resultValues.get("parsed"),
  });
  validateEditorialModelExecutionTrace(execution, {
    stage: input.stage,
    seed: input.seed,
    operatorDeclaredIdentity: input.identity,
    serverReportedModel: {
      status: "available",
      source: "response.model",
      model: input.identity.model,
    },
    upstreamBindings: input.upstreamBindings,
    promptDigestSha256: digests.promptDigestSha256,
    inputDigestSha256: digests.inputDigestSha256,
    parsedOutput: resultValues.get("parsed"),
  });
  return {
    parsed: execution.parsedOutput,
    ...digests,
    execution,
  };
}

function assertDenseArray(value: unknown, label: string): unknown[] {
  if (!Array.isArray(value)) throw new Error(`${label} 必须是数组。`);
  for (let index = 0; index < value.length; index += 1) {
    if (!Object.prototype.hasOwnProperty.call(value, index)) {
      throw new Error(`${label}[${index}] 不能是 sparse array hole。`);
    }
  }
  return value;
}

function assertStrictCuratorResponse(
  parsed: unknown,
  candidates: VlogCandidate[],
): void {
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("Curator 输出必须是 JSON 对象。");
  }
  const candidateById = new Map(
    candidates.map((candidate) => [candidate.candidateId, candidate]),
  );
  const assessments = assertDenseArray(
    (parsed as Record<string, unknown>).assessments,
    "Curator assessments",
  );
  const seen = new Set<string>();
  for (const [index, rawAssessment] of assessments.entries()) {
    if (
      !rawAssessment
      || typeof rawAssessment !== "object"
      || Array.isArray(rawAssessment)
    ) {
      throw new Error(`Curator assessments[${index}] 必须是对象。`);
    }
    const assessment = rawAssessment as Record<string, unknown>;
    const candidateId = strictIdentifier(
      assessment.candidateId,
      `Curator assessments[${index}].candidateId`,
    );
    const candidate = candidateById.get(candidateId);
    if (!candidate || seen.has(candidateId)) {
      throw new Error(`Curator candidateId 无效或重复：${candidateId}。`);
    }
    const verdict = String(assessment.verdict || "");
    const confidence = Number(assessment.confidence);
    if (
      !["essential", "useful", "filler", "reject"].includes(verdict)
      || !Number.isFinite(confidence)
      || confidence < 0
      || confidence > 1
    ) {
      throw new Error(`Curator assessment ${candidateId} verdict/confidence 无效。`);
    }
    const ranges = assertDenseArray(
      assessment.usefulRangesUs,
      `Curator assessment ${candidateId}.usefulRangesUs`,
    );
    for (const [rangeIndex, rawRange] of ranges.entries()) {
      if (!rawRange || typeof rawRange !== "object" || Array.isArray(rawRange)) {
        throw new Error(
          `Curator assessment ${candidateId} range[${rangeIndex}] 无效。`,
        );
      }
      const range = rawRange as Record<string, unknown>;
      if (
        !Number.isSafeInteger(range.startUs)
        || !Number.isSafeInteger(range.endUs)
        || Number(range.startUs) < candidate.startUs
        || Number(range.endUs) > candidate.endUs
        || Number(range.endUs) <= Number(range.startUs)
      ) {
        throw new Error(
          `Curator assessment ${candidateId} 引用了 Candidate 范围外时间。`,
        );
      }
    }
    if (
      (verdict === "essential" || verdict === "useful")
        ? ranges.length === 0
        : ranges.length !== 0
    ) {
      throw new Error(
        `Curator assessment ${candidateId} verdict 与 usefulRangesUs 不一致。`,
      );
    }
    strictString(
      assessment.narrativeRole,
      `Curator assessment ${candidateId}.narrativeRole`,
    );
    strictStringArray(
      assessment.reasonCodes,
      `Curator assessment ${candidateId}.reasonCodes`,
    );
    const duplicateOf = String(assessment.duplicateOfCandidateId || "");
    if (duplicateOf && !seen.has(duplicateOf)) {
      throw new Error(
        `Curator assessment ${candidateId} duplicateOf 必须指向更早候选。`,
      );
    }
    seen.add(candidateId);
  }
  if (seen.size !== candidateById.size) {
    throw new Error("Curator 必须精确返回全部冻结 Candidate。");
  }
}

function buildMaterialAudit(
  sourceVideoIds: string[],
  candidates: VlogCandidate[],
  inventory: UsefulContentInventory,
  decisions: PlannerSourceDecision[],
  plan: EditPlan,
  createdAt: number,
): MaterialAudit {
  const clips = plan.tracks.find((track) => track.kind === "video");
  const videoClips = clips?.kind === "video" ? clips.items : [];
  return {
    version: 1,
    sourceCount: sourceVideoIds.length,
    analyzedSourceCount: sourceVideoIds.length,
    assessedSourceCount: sourceVideoIds.length,
    includedSourceCount: decisions.filter(
      (item) => item.decision === "included",
    ).length,
    excludedSourceCount: decisions.filter(
      (item) => item.decision === "excluded",
    ).length,
    completeness: decisions.length / sourceVideoIds.length,
    complete: decisions.length === sourceVideoIds.length,
    decisions: sourceVideoIds.map((videoId, chronologyIndex) => {
      const decision = decisions.find((item) => item.videoId === videoId)!;
      const sourceCandidates = candidates.filter(
        (candidate) => candidate.videoId === videoId,
      );
      const usefulIds = new Set(
        inventory.assessments
          .filter((item) =>
            item.videoId === videoId && item.usefulRangesUs.length > 0)
          .map((item) => item.candidateId),
      );
      const selected = videoClips.filter((clip) => clip.videoId === videoId);
      return {
        videoId,
        chronologyIndex,
        decision: decision.decision,
        reason: decision.reason,
        candidateCount: sourceCandidates.length,
        usefulCandidateCount: usefulIds.size,
        selectedCandidateIds: selected.map((clip) => clip.candidateId),
        selectedDurationUs: selected.reduce(
          (total, clip) =>
            total
            + Math.round((clip.sourceOutUs - clip.sourceInUs) / clip.speed),
          0,
        ),
      };
    }),
    createdAt,
  };
}

function assertPlanBindings(input: {
  plan: EditPlan;
  usefulCandidates: VlogCandidate[];
  inventory: UsefulContentInventory;
  metrics: UsefulRetentionMetrics;
  evidenceBundleDigestSha256: string;
  bindings: Record<string, string>;
  planner: EditorialDevModelIdentity;
  plannerPromptDigestSha256: string;
  plannerInputDigestSha256: string;
  seed: number;
  materialKeys: string[];
}): void {
  if (!input.plan.validation.valid || input.plan.status !== "validated") {
    throw new Error("编译后的 EditPlan 未通过确定性 Validator。");
  }
  if (
    input.plan.provenance.plannerProvider !== input.planner.provider
    || input.plan.provenance.plannerModel !== input.planner.model
    || input.plan.provenance.plannerRevision !== input.planner.revision
    || input.plan.provenance.plannerSeed !== input.seed
    || input.plan.provenance.plannerInputDigest
      !== input.plannerInputDigestSha256
  ) {
    throw new Error("EditPlan 未绑定请求的 Planner 身份与输入 digest。");
  }
  const plannerOutput = input.plan.provenance.plannerOutput as
    | Record<string, unknown>
    | undefined;
  if (
    plannerOutput?.promptDigestSha256
      !== input.plannerPromptDigestSha256
    || plannerOutput?.inputDigestSha256
      !== input.plannerInputDigestSha256
    || plannerOutput?.seed !== input.seed
    || plannerOutput?.provider !== input.planner.provider
    || plannerOutput?.model !== input.planner.model
    || plannerOutput?.revision !== input.planner.revision
  ) {
    throw new Error("EditPlan 未绑定 Planner concrete prompt digest 与 seed。");
  }
  if (
    input.plan.provenance.usefulContent?.inventoryDigest
      !== input.inventory.digest
    || input.plan.provenance.usefulContent?.evidenceBundleDigest
      !== input.evidenceBundleDigestSha256
    || !sameCanonical(
      sortedRecord(
        input.plan.provenance.usefulContent?.mediaContentBindings || {},
      ),
      input.bindings,
    )
    || !sameCanonical(
      input.plan.provenance.usefulContent?.retention,
      input.metrics,
    )
  ) {
    throw new Error("EditPlan 未绑定冻结 useful inventory/evidence/media。");
  }
  const candidateById = new Map(
    input.usefulCandidates.map((candidate) => [
      candidate.candidateId,
      candidate,
    ]),
  );
  const track = input.plan.tracks.find((item) => item.kind === "video");
  const clips = track?.kind === "video" ? track.items : [];
  if (clips.length === 0) throw new Error("EditPlan 没有视频片段。");
  for (const clip of clips) {
    const candidate = candidateById.get(clip.candidateId);
    if (
      !candidate
      || clip.shotId !== candidate.shotId
      || clip.videoId !== candidate.videoId
      || clip.sourcePath !== candidate.sourcePath
      || clip.sourceInUs !== candidate.startUs
      || clip.sourceOutUs > candidate.endUs
      || clip.sourceOutUs <= clip.sourceInUs
    ) {
      throw new Error(`EditPlan clip ${clip.id} 与冻结 Candidate 不一致。`);
    }
  }
  if (
    !input.plan.provenance.materialAudit?.complete
    || JSON.stringify(
      input.plan.provenance.materialAudit.decisions.map(
        (item) => item.videoId,
      ),
    ) !== JSON.stringify(input.materialKeys)
  ) {
    throw new Error("EditPlan 未完整审计当前 case 的全部素材。");
  }
}

function strictStringArray(value: unknown, label: string): string[] {
  const items = assertDenseArray(value, label);
  if (
    items.some((item) =>
      typeof item !== "string" || !item.trim() || item !== item.trim())
  ) {
    throw new Error(`${label} 必须是无空值的字符串数组。`);
  }
  return items as string[];
}

function assertStrictCriticReferences(
  parsed: unknown,
  artifact: EditScriptArtifact,
  inventory: UsefulContentInventory,
): void {
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("Critic 输出必须是 JSON 对象。");
  }
  const record = parsed as Record<string, unknown>;
  const dimensions = record.dimensions as Record<string, unknown>;
  if (!dimensions || typeof dimensions !== "object" || Array.isArray(dimensions)) {
    throw new Error("Critic dimensions 缺失。");
  }
  const dimensionKeys = Object.keys(dimensions).sort();
  if (
    JSON.stringify(dimensionKeys)
      !== JSON.stringify([...EDIT_SCRIPT_SCORE_KEYS].sort())
    || Object.values(dimensions).some((value) =>
      !Number.isFinite(value) || Number(value) < 0 || Number(value) > 100)
  ) {
    throw new Error("Critic dimensions 必须精确覆盖八个 0-100 维度。");
  }
  if (!["pass", "revise", "reject"].includes(String(record.verdict))) {
    throw new Error("Critic verdict 无效。");
  }
  strictStringArray(record.strengths, "Critic strengths");
  if (!Array.isArray(record.issues) || !Array.isArray(record.directives)) {
    throw new Error("Critic issues/directives 必须是数组。");
  }
  const clipIds = new Set(artifact.clips.map((clip) => clip.clipId));
  const videoIds = new Set([
    ...artifact.clips.map((clip) => clip.videoId),
    ...(artifact.materialAudit?.decisions.map((item) => item.videoId) || []),
  ]);
  const candidateIds = new Set([
    ...inventory.assessments.map((item) => item.candidateId),
    ...artifact.clips.flatMap((clip) =>
      clip.candidateId
        ? [
          clip.candidateId,
          clip.candidateId.replace(/::useful-\d+$/, ""),
        ]
        : []),
  ]);
  const issueIds = new Set<string>();
  for (const [index, rawIssue] of record.issues.entries()) {
    if (!rawIssue || typeof rawIssue !== "object" || Array.isArray(rawIssue)) {
      throw new Error(`Critic issues[${index}] 必须是对象。`);
    }
    const issue = rawIssue as Record<string, unknown>;
    const id = strictIdentifier(issue.id, `Critic issues[${index}].id`);
    if (issueIds.has(id)) throw new Error(`Critic issue id 重复：${id}。`);
    issueIds.add(id);
    if (
      !EDIT_SCRIPT_SCORE_KEYS.includes(
        String(issue.dimension) as
          (typeof EDIT_SCRIPT_SCORE_KEYS)[number],
      )
      || !["critical", "major", "minor"].includes(String(issue.severity))
      || typeof issue.claim !== "string"
      || !issue.claim.trim()
      || !Number.isFinite(issue.confidence)
      || Number(issue.confidence) < 0
      || Number(issue.confidence) > 1
    ) {
      throw new Error(`Critic issue ${id} 的维度、严重度或 claim 无效。`);
    }
    const relatedClipIds = strictStringArray(
      issue.relatedClipIds,
      `Critic issues[${index}].relatedClipIds`,
    );
    const relatedCandidateIds = strictStringArray(
      issue.relatedCandidateIds,
      `Critic issues[${index}].relatedCandidateIds`,
    );
    const relatedVideoIds = strictStringArray(
      issue.relatedVideoIds,
      `Critic issues[${index}].relatedVideoIds`,
    );
    if (relatedClipIds.some((id) => !clipIds.has(id))) {
      throw new Error(`Critic issue ${id} 引用了脚本外 clip。`);
    }
    if (
      relatedCandidateIds.some((candidateId) =>
        !candidateIds.has(candidateId)
        && !candidateIds.has(candidateId.replace(/::useful-\d+$/, "")))
    ) {
      throw new Error(`Critic issue ${id} 引用了冻结证据外 candidate。`);
    }
    if (relatedVideoIds.some((videoId) => !videoIds.has(videoId))) {
      throw new Error(`Critic issue ${id} 引用了脚本外 video。`);
    }
  }
  const directiveIds = new Set<string>();
  for (const [index, rawDirective] of record.directives.entries()) {
    if (
      !rawDirective
      || typeof rawDirective !== "object"
      || Array.isArray(rawDirective)
    ) {
      throw new Error(`Critic directives[${index}] 必须是对象。`);
    }
    const directive = rawDirective as Record<string, unknown>;
    const id = strictIdentifier(
      directive.id,
      `Critic directives[${index}].id`,
    );
    if (directiveIds.has(id)) {
      throw new Error(`Critic directive id 重复：${id}。`);
    }
    directiveIds.add(id);
    if (
      ![
        "remove",
        "trim",
        "move",
        "replace",
        "insert",
        "caption",
        "transition",
        "voiceover",
      ].includes(String(directive.kind))
      || typeof directive.instruction !== "string"
      || !directive.instruction.trim()
    ) {
      throw new Error(`Critic directive ${id} 的 kind/instruction 无效。`);
    }
    if (
      strictStringArray(
        directive.issueIds,
        `Critic directives[${index}].issueIds`,
      ).some((issueId) => !issueIds.has(issueId))
    ) {
      throw new Error(`Critic directive ${id} 引用了未知 issue。`);
    }
    const candidateId = String(directive.candidateId || "");
    const clipId = String(directive.clipId || "");
    const videoId = String(directive.videoId || "");
    if (
      candidateId
      && !candidateIds.has(candidateId)
      && !candidateIds.has(candidateId.replace(/::useful-\d+$/, ""))
    ) {
      throw new Error(`Critic directive ${id} 引用了未知 candidate。`);
    }
    if (clipId && !clipIds.has(clipId)) {
      throw new Error(`Critic directive ${id} 引用了未知 clip。`);
    }
    if (videoId && !videoIds.has(videoId)) {
      throw new Error(`Critic directive ${id} 引用了未知 video。`);
    }
  }
}

function expectedProxyPlan(plan: EditPlan): ProxyRenderPreflightIdentity["plan"] {
  const artifactProjection = JSON.parse(JSON.stringify({
    ...plan,
    status: "validated",
  })) as unknown;
  return {
    planId: plan.id,
    planVersion: plan.version,
    planSha256: renderCanonicalDigest(artifactProjection),
  };
}

function expectedRenderSources(
  mediaSources: Record<string, EditorialDevMediaSource>,
): RenderSourceIdentity[] {
  return Object.entries(mediaSources).map(([sourceId, source]) => ({
    sourceId,
    mediaSha256: source.mediaSha256,
    bytes: source.bytes,
    ffprobeDigestSha256: source.ffprobeDigestSha256,
  }));
}

function assertRenderPreflight(input: {
  preflight: ProxyRenderPreflightIdentity;
  plan: EditPlan;
  sources: RenderSourceIdentity[];
  sourceBindings: Record<string, string>;
  quality: "proxy" | "final";
  subtitleMode: "external" | "burn" | "none";
}): void {
  const expectedPlan = expectedProxyPlan(input.plan);
  if (
    input.preflight?.schemaVersion !== PROXY_RENDER_PREFLIGHT_SCHEMA
    || !sameCanonical(input.preflight.plan, expectedPlan)
  ) {
    throw new Error("renderer preflight 的 EditPlan 身份发生漂移。");
  }
  const spec = input.quality === "final"
    ? finalVideoSpecForCanvas(input.plan.canvas)
    : proxyVideoSpecForCanvas(input.plan.canvas);
  const expectedConfiguration = {
    quality: input.quality,
    width: spec.width,
    height: spec.height,
    fps: spec.fps,
    subtitleMode: input.subtitleMode,
    rendererVersion: PROXY_RENDERER_VERSION,
  };
  const configurationSha256 = renderCanonicalDigest(expectedConfiguration);
  if (
    input.preflight.render.rendererId !== PROXY_RENDERER_ID
    || input.preflight.render.rendererVersion !== PROXY_RENDERER_VERSION
    || input.preflight.render.configurationSha256 !== configurationSha256
    || !sameCanonical(input.preflight.configuration, expectedConfiguration)
    || !sameCanonical(input.preflight.sources, input.sources)
    || !sameCanonical(input.preflight.sourceBindings, input.sourceBindings)
    || !Array.isArray(input.preflight.assets)
    || input.preflight.assets.length !== 0
  ) {
    throw new Error(
      "renderer preflight 的配置、源素材或资产身份发生漂移。",
    );
  }
  const renderDigestSha256 = renderCanonicalDigest({
    plan: expectedPlan,
    rendererId: PROXY_RENDERER_ID,
    configuration: expectedConfiguration,
    configurationSha256,
    sources: input.sources,
    assets: [],
  });
  if (input.preflight.render.renderDigestSha256 !== renderDigestSha256) {
    throw new Error("renderer preflight renderDigest 与冻结输入不一致。");
  }
}

function assertRendererResult(input: {
  result: EditorialDevRendererResult;
  plan: EditPlan;
  preflight: ProxyRenderPreflightIdentity;
  evidenceBundleDigestSha256: string;
  bindings: Record<string, string>;
  quality: "proxy" | "final";
  subtitleMode: "external" | "burn" | "none";
}): string {
  const { manifest, observedOutput } = input.result;
  const ffprobeDocumentDigestSha256 = digestProxyFfprobeDocument(
    input.result.ffprobeDocument,
  );
  const outputProbe = parseRenderedFfprobeVideoIdentity(
    input.result.ffprobeDocument,
    "renderer result FFprobe document",
  );
  const durationToleranceUs = Math.max(
    1_000,
    Math.ceil(1_000_000 / input.preflight.configuration.fps),
  );
  if (
    observedOutput.ffprobeDigestSha256 !== ffprobeDocumentDigestSha256
    || outputProbe.sizeBytes !== observedOutput.bytes
    || outputProbe.width !== manifest.width
    || outputProbe.height !== manifest.height
    || Math.abs(outputProbe.fps - manifest.fps) > 1e-6
    || Math.abs(
      Math.round(outputProbe.durationSec * 1_000_000)
        - manifest.durationUs,
    ) > durationToleranceUs
    || outputProbe.videoCodec !== "h264"
    || outputProbe.hasAudio !== true
  ) {
    throw new Error(
      "renderer result 的 FFprobe document 与输出实物或 manifest 不一致。",
    );
  }
  if (
    manifest.planId !== input.plan.id
    || manifest.planVersion !== input.plan.version
    || manifest.planDigest !== input.preflight.plan.planSha256
    || manifest.renderDigest
      !== input.preflight.render.renderDigestSha256
    || manifest.rendererId !== PROXY_RENDERER_ID
    || manifest.rendererVersion !== PROXY_RENDERER_VERSION
    || manifest.renderConfigurationSha256
      !== input.preflight.render.configurationSha256
    || !sameCanonical(
      manifest.renderSourceIdentities,
      input.preflight.sources,
    )
    || manifest.evidenceBundleDigest
      !== input.evidenceBundleDigestSha256
    || !sameCanonical(
      sortedRecord(manifest.mediaContentBindings || {}),
      input.bindings,
    )
    || manifest.mediaContentDigest !== jsonDigest(input.bindings)
    || manifest.outputSha256 !== observedOutput.mediaSha256
    || manifest.outputBytes !== observedOutput.bytes
    || manifest.durationUs !== input.plan.actualDurationUs
    || manifest.quality !== input.quality
    || manifest.subtitleMode !== input.subtitleMode
    || manifest.width !== input.preflight.configuration.width
    || manifest.height !== input.preflight.configuration.height
    || manifest.fps !== input.preflight.configuration.fps
  ) {
    throw new Error(
      "renderer manifest 未精确绑定计划、配置、源素材或输出实物。",
    );
  }
  return ffprobeDocumentDigestSha256;
}

/**
 * Executes one frozen Dev case and stops after a verified machine render.
 * The return value is deliberately non-completable: human operations, blind
 * review, campaign evidence, and final choice are outside this core.
 */
export async function executeEditorialDevMachineChain(
  input: EditorialDevExecutorInput,
): Promise<EditorialDevMachineChainResult> {
  const prepared = prepareInput(input);
  const frozenInputProjection = (): unknown => ({
    runId: input.runId,
    seed: input.seed,
    case: input.case,
    evidenceBundle: input.evidenceBundle,
    datasetId: input.datasetId,
    goal: input.goal,
    targetDurationUs: input.targetDurationUs,
    canvas: input.canvas,
    planId: input.planId,
    sessionId: input.sessionId,
    generatedAt: input.generatedAt,
    curatorAssessedAt: input.curatorAssessedAt,
    criticCreatedAt: input.criticCreatedAt,
    minimumUsefulContentRecall:
      input.minimumUsefulContentRecall ?? 0.85,
    methodologyIds: input.methodologyIds || [],
    curatorModel: prepared.curatorModel,
    plannerModel: prepared.plannerModel,
    criticIdentity: prepared.criticIdentity,
    sampling: prepared.sampling,
    render: {
      quality: input.render.quality || "proxy",
      subtitleMode: input.render.subtitleMode || "external",
      requestId: input.render.requestId,
      requestedAt: input.render.requestedAt,
      executor: input.render.executor,
      trustStoreDigestSha256:
        prepared.renderTrustStoreDigestSha256,
    },
    bindings: prepared.bindings,
    sourceBindings: prepared.sourceBindings,
    mediaSources: prepared.mediaSources,
  });
  const initialFrozenIdentity = canonicalDigest(
    "clipiq/editorial-dev/frozen-input/v1",
    frozenInputProjection(),
  );
  const assertFrozenIdentity = (): void => {
    const current = canonicalDigest(
      "clipiq/editorial-dev/frozen-input/v1",
      frozenInputProjection(),
    );
    if (current !== initialFrozenIdentity) {
      throw new Error("冻结 case/evidence/media 在执行期间发生漂移。");
    }
  };
  const sourceVideoIds = [...input.case.materialKeys];
  const { candidates, shotSources } = buildEditorialEvidenceCandidates(
    input.evidenceBundle,
    Object.fromEntries(
      Object.entries(prepared.mediaSources).map(([videoId, source]) => [
        videoId,
        source.sourcePath,
      ]),
    ),
  );
  if (candidates.length === 0) {
    throw new Error("冻结 Evidence Bundle 没有可供 Curator 使用的 Candidate。");
  }

  const curatorPrompt = buildUsefulContentCuratorPrompt({
    goal: prepared.machineConfiguration.goal,
    candidates,
  });
  const curatorResult = await generateJson({
    adapter: input.jsonAdapter,
    stage: "curator",
    prompt: curatorPrompt,
    schema: USEFUL_CONTENT_INVENTORY_SCHEMA,
    seed: input.seed,
    identity: prepared.curatorModel,
    sampling: prepared.sampling,
    upstreamBindings: {
      evidenceBundleDigestSha256:
        prepared.evidenceBundleDigestSha256,
      mediaContentBindingsDigestSha256:
        digestEditorialMediaContentBindingsForExecution(
          prepared.bindings,
        ),
    },
    signal: input.signal,
  });
  assertFrozenIdentity();
  assertStrictCuratorResponse(curatorResult.parsed, candidates);
  const parsedInventory = parseUsefulContentInventory(
    curatorResult.parsed,
    candidates,
    {
      goal: prepared.machineConfiguration.goal,
      assessedAt: prepared.machineConfiguration.curatorAssessedAt,
      evidenceBundleDigest: prepared.evidenceBundleDigestSha256,
      mediaContentBindings: prepared.bindings,
    },
  );
  if (!parsedInventory.inventory || parsedInventory.errors.length > 0) {
    throw new Error(
      `Curator useful inventory 无效：${parsedInventory.errors.join("；")}`,
    );
  }
  const inventory: UsefulContentInventory = {
    ...parsedInventory.inventory,
    curatorExecution: curatorResult.execution,
  };
  validateEditorialModelExecutionTrace(
    inventory.curatorExecution,
    {
      stage: "curator",
      seed: input.seed,
      operatorDeclaredIdentity: prepared.curatorModel,
      serverReportedModel: {
        status: "available",
        source: "response.model",
        model: prepared.curatorModel.model,
      },
      upstreamBindings: {
        evidenceBundleDigestSha256:
          prepared.evidenceBundleDigestSha256,
        mediaContentBindingsDigestSha256:
          digestEditorialMediaContentBindingsForExecution(
            prepared.bindings,
          ),
      },
      promptDigestSha256: curatorResult.promptDigestSha256,
      inputDigestSha256: curatorResult.inputDigestSha256,
      parsedOutput: curatorResult.parsed,
    },
  );
  const usefulCandidates = usefulCandidatesFromInventory(
    candidates,
    inventory,
  );
  if (usefulCandidates.length === 0) {
    throw new Error("Curator 没有冻结任何可用于 Planner 的内容。");
  }
  const uniqueUsefulDurationUs = sumEditorialUsefulRangesUs(
    inventory.assessments,
  );

  const minimumUsefulContentRecall =
    prepared.machineConfiguration.minimumUsefulContentRecall;
  const plannerPrompt = buildVlogPlannerPrompt({
    goal: prepared.machineConfiguration.goal,
    targetDurationUs: prepared.machineConfiguration.targetDurationUs,
    candidates: usefulCandidates,
    sourceVideoIds,
    sourceAssessmentSummaries: summarizeUsefulInventoryBySource(
      inventory,
      sourceVideoIds,
    ),
    minimumUsefulContentRecall,
    uniqueUsefulDurationUs,
    methodologySummaries: prepared.machineConfiguration.methodologyIds,
  });
  const plannerResult = await generateJson({
    adapter: input.jsonAdapter,
    stage: "planner",
    prompt: plannerPrompt,
    schema: VLOG_PLANNER_OUTPUT_SCHEMA,
    seed: input.seed,
    identity: prepared.plannerModel,
    sampling: prepared.sampling,
    upstreamBindings: {
      evidenceBundleDigestSha256:
        prepared.evidenceBundleDigestSha256,
      inventoryDigestSha256: inventory.digest,
      curatorOutputDigestSha256:
        curatorResult.execution.outputDigestSha256,
    },
    signal: input.signal,
  });
  assertFrozenIdentity();
  const parsedPlanner = parseVlogPlannerOutput(
    plannerResult.parsed,
    usefulCandidates,
    sourceVideoIds,
  );
  if (parsedPlanner.errors.length > 0 || parsedPlanner.selections.length === 0) {
    throw new Error(
      `Planner 输出无效：${parsedPlanner.errors.join("；")}`,
    );
  }
  if (parsedPlanner.voiceovers.length > 0) {
    throw new Error(
      "Dev 机器闭环尚未注入受证明 TTS 产物，拒绝静默跳过 Planner 旁白。",
    );
  }

  const editPlanSources = buildEditorialEditPlanSources(
    usefulCandidates,
    shotSources,
  );
  const compiled = compileEditPlan(
    parsedPlanner.selections,
    editPlanSources,
    {
      planId: prepared.machineConfiguration.planId,
      sessionId: prepared.machineConfiguration.sessionId,
      targetDurationUs: prepared.machineConfiguration.targetDurationUs,
      canvas: structuredClone(prepared.machineConfiguration.canvas),
      goal: prepared.machineConfiguration.goal,
      methodologyIds: prepared.machineConfiguration.methodologyIds,
      generatedAt: prepared.machineConfiguration.generatedAt,
      plannerProvider: prepared.plannerModel.provider,
      plannerModel: prepared.plannerModel.model,
      plannerRevision: prepared.plannerModel.revision,
      plannerSeed: input.seed,
      plannerInputDigest: plannerResult.inputDigestSha256,
      voiceovers: parsedPlanner.voiceovers,
      sourceExists: (sourcePath) =>
        Object.values(prepared.mediaSources).some(
          (source) => source.sourcePath === sourcePath,
        ),
    },
  );
  if (!compiled.validation.valid) {
    throw new Error(
      `EditPlan 编译失败：${
        compiled.validation.errors.map((item) => item.code).join(", ")
      }`,
    );
  }
  const metrics = calculateUsefulRetention(
    compiled,
    inventory,
    minimumUsefulContentRecall,
  );
  if (!metrics.passed || !metrics.feasibleAtTargetDuration) {
    throw new Error("EditPlan 未通过冻结有用内容召回硬门禁。");
  }
  const materialAudit = buildMaterialAudit(
    sourceVideoIds,
    candidates,
    inventory,
    parsedPlanner.sourceDecisions,
    compiled,
    prepared.machineConfiguration.generatedAt,
  );
  const boundPlan: EditPlan = {
    ...compiled,
    provenance: {
      ...compiled.provenance,
      plannerOutput: {
        ...(compiled.provenance.plannerOutput as Record<string, unknown>),
        promptDigestSha256: plannerResult.promptDigestSha256,
        inputDigestSha256: plannerResult.inputDigestSha256,
        seed: input.seed,
        provider: prepared.plannerModel.provider,
        model: prepared.plannerModel.model,
        revision: prepared.plannerModel.revision,
      },
      plannerExecution: plannerResult.execution,
      usefulContent: {
        inventoryDigest: inventory.digest,
        retention: structuredClone(metrics),
        evidenceBundleDigest: prepared.evidenceBundleDigestSha256,
        mediaContentBindings: structuredClone(prepared.bindings),
      },
      materialAudit,
    },
  };
  validateEditorialModelExecutionTrace(
    boundPlan.provenance.plannerExecution,
    {
      stage: "planner",
      seed: input.seed,
      operatorDeclaredIdentity: prepared.plannerModel,
      serverReportedModel: {
        status: "available",
        source: "response.model",
        model: prepared.plannerModel.model,
      },
      upstreamBindings: {
        evidenceBundleDigestSha256:
          prepared.evidenceBundleDigestSha256,
        inventoryDigestSha256: inventory.digest,
        curatorOutputDigestSha256:
          curatorResult.execution.outputDigestSha256,
      },
      promptDigestSha256: plannerResult.promptDigestSha256,
      inputDigestSha256: plannerResult.inputDigestSha256,
      parsedOutput: plannerResult.parsed,
    },
  );
  if (
    boundPlan.provenance.plannerProvider
      !== plannerResult.execution.operatorDeclaredIdentity.provider
    || boundPlan.provenance.plannerModel
      !== plannerResult.execution.operatorDeclaredIdentity.model
    || boundPlan.provenance.plannerRevision
      !== plannerResult.execution.operatorDeclaredIdentity.revision
    || boundPlan.provenance.plannerSeed
      !== plannerResult.execution.seed
    || boundPlan.provenance.plannerInputDigest
      !== plannerResult.execution.inputDigestSha256
  ) {
    throw new Error(
      "legacy Planner provenance does not mirror plannerExecution.",
    );
  }
  assertPlanBindings({
    plan: boundPlan,
    usefulCandidates,
    inventory,
    metrics,
    evidenceBundleDigestSha256: prepared.evidenceBundleDigestSha256,
    bindings: prepared.bindings,
    planner: prepared.plannerModel,
    plannerPromptDigestSha256: plannerResult.promptDigestSha256,
    plannerInputDigestSha256: plannerResult.inputDigestSha256,
    seed: input.seed,
    materialKeys: sourceVideoIds,
  });

  const editScript = buildEditScriptArtifact(
    boundPlan,
    inventory,
    metrics,
  );
  if (
    editScript.evidenceBundleDigest
      !== prepared.evidenceBundleDigestSha256
    || !sameCanonical(
      sortedRecord(editScript.mediaContentBindings || {}),
      prepared.bindings,
    )
  ) {
    throw new Error("EditScript 未绑定冻结 evidence/media。");
  }
  const criticPrompt = buildEditScriptReviewPrompt({
    artifact: editScript,
  });
  const criticModel: EditorialDevModelIdentity = {
    provider: prepared.criticIdentity.provider,
    model: prepared.criticIdentity.model,
    revision: prepared.criticIdentity.revision,
  };
  const criticResult = await generateJson({
    adapter: input.jsonAdapter,
    stage: "critic",
    prompt: criticPrompt,
    schema: EDIT_SCRIPT_REVIEW_SCHEMA,
    seed: input.seed,
    identity: criticModel,
    sampling: prepared.sampling,
    upstreamBindings: {
      editScriptSha256: editScript.sha256,
      inventoryDigestSha256: inventory.digest,
      plannerOutputDigestSha256:
        plannerResult.execution.outputDigestSha256,
    },
    signal: input.signal,
  });
  assertFrozenIdentity();
  assertStrictCriticReferences(
    criticResult.parsed,
    editScript,
    inventory,
  );
  const parsedScriptEvaluation = parseEditScriptReview(
    criticResult.parsed,
    {
      artifact: editScript,
      inventory,
      metrics,
      criticIdentity: prepared.criticIdentity,
      createdAt: prepared.machineConfiguration.criticCreatedAt,
    },
  );
  const scriptEvaluation: EditScriptReviewReport = {
    ...parsedScriptEvaluation,
    criticExecution: criticResult.execution,
  };
  if (
    scriptEvaluation.planId !== boundPlan.id
    || scriptEvaluation.scriptSha256 !== editScript.sha256
    || scriptEvaluation.inventoryDigest !== inventory.digest
    || scriptEvaluation.generatedBy.digest
      !== prepared.criticIdentity.digest
    || scriptEvaluation.generatedBy.provider
      !== criticResult.execution.operatorDeclaredIdentity.provider
    || scriptEvaluation.generatedBy.model
      !== criticResult.execution.operatorDeclaredIdentity.model
    || scriptEvaluation.generatedBy.revision
      !== criticResult.execution.operatorDeclaredIdentity.revision
    || !sameCanonical(scriptEvaluation.deterministicMetrics, metrics)
  ) {
    throw new Error("Critic report 未绑定当前 plan/script/inventory/evidence 链。");
  }
  validateEditorialModelExecutionTrace(
    scriptEvaluation.criticExecution,
    {
      stage: "critic",
      seed: input.seed,
      operatorDeclaredIdentity: criticModel,
      serverReportedModel: {
        status: "available",
        source: "response.model",
        model: criticModel.model,
      },
      upstreamBindings: {
        editScriptSha256: editScript.sha256,
        inventoryDigestSha256: inventory.digest,
        plannerOutputDigestSha256:
          plannerResult.execution.outputDigestSha256,
      },
      promptDigestSha256: criticResult.promptDigestSha256,
      inputDigestSha256: criticResult.inputDigestSha256,
      parsedOutput: criticResult.parsed,
    },
  );
  const finalPlan: EditPlan = {
    ...boundPlan,
    provenance: {
      ...boundPlan.provenance,
      scriptReview: {
        status: scriptEvaluation.verdict === "pass" ? "passed" : "pending",
        round: 1,
        maxRounds: 1,
        targetScore: 85,
        review: structuredClone(scriptEvaluation),
        runId: input.runId,
        completedAt: prepared.machineConfiguration.criticCreatedAt,
      },
    },
  };
  const finalScriptCheck = buildEditScriptArtifact(
    finalPlan,
    inventory,
    metrics,
  );
  if (finalScriptCheck.sha256 !== editScript.sha256) {
    throw new Error("Critic 状态写入导致 EditScript 投影漂移。");
  }

  ensureNotAborted(input.signal);
  const quality = prepared.machineConfiguration.render.quality;
  const subtitleMode =
    prepared.machineConfiguration.render.subtitleMode;
  const requiredSources = expectedRenderSources(prepared.mediaSources);
  const sourceBindings = Object.fromEntries(
    Object.entries(prepared.mediaSources).map(([key, source]) => [
      key,
      source.sourcePath,
    ]),
  );
  const expectedPlan = expectedProxyPlan(finalPlan);
  const preflight = await input.renderer.preflight({
    plan: structuredClone(finalPlan),
    expectedPlan: { ...expectedPlan },
    requiredSources: structuredClone(requiredSources),
    sourceBindings: structuredClone(sourceBindings),
    quality,
    subtitleMode,
    signal: input.signal,
  });
  ensureNotAborted(input.signal);
  assertFrozenIdentity();
  assertRenderPreflight({
    preflight,
    plan: finalPlan,
    sources: requiredSources,
    sourceBindings,
    quality,
    subtitleMode,
  });
  const renderRequest = createRenderAttestationRequest({
    requestId: prepared.machineConfiguration.render.requestId,
    requestedAt: prepared.machineConfiguration.render.requestedAt,
    executor: structuredClone(
      prepared.machineConfiguration.render.executor,
    ),
    inputs: {
      plan: { ...preflight.plan },
      render: { ...preflight.render },
      sources: preflight.sources.map((source) => ({ ...source })),
    },
  });
  const rendererResult = await input.renderer.render({
    plan: structuredClone(finalPlan),
    preflight: structuredClone(preflight),
    request: structuredClone(renderRequest),
    signal: input.signal,
  });
  ensureNotAborted(input.signal);
  assertFrozenIdentity();
  const ffprobeDocumentDigestSha256 = assertRendererResult({
    result: rendererResult,
    plan: finalPlan,
    preflight,
    evidenceBundleDigestSha256: prepared.evidenceBundleDigestSha256,
    bindings: prepared.bindings,
    quality,
    subtitleMode,
  });
  const receiptVerification = verifyRenderAttestationReceipt({
    request: renderRequest,
    signedReceipt: rendererResult.signedReceipt,
    observedOutput: rendererResult.observedOutput,
    trustedPublicKeys: prepared.trustedPublicKeys,
  });
  if (
    !receiptVerification.valid
    || receiptVerification.requestDigestSha256
      !== renderRequest.requestDigestSha256
    || receiptVerification.receiptDigestSha256
      !== rendererResult.signedReceipt.receiptDigestSha256
    || receiptVerification.output?.mediaSha256
      !== rendererResult.manifest.outputSha256
  ) {
    throw new Error(
      `renderer receipt 未通过外置信任校验：${
        receiptVerification.errors.join("；")
      }`,
    );
  }

  const usefulInventoryArtifact = structuredClone(inventory);
  usefulInventoryArtifact.curatorExecution = curatorResult.execution;
  const editPlanArtifact = structuredClone(finalPlan);
  editPlanArtifact.provenance.plannerExecution = plannerResult.execution;
  if (editPlanArtifact.provenance.scriptReview?.review) {
    editPlanArtifact.provenance.scriptReview.review.criticExecution =
      criticResult.execution;
  }
  const scriptEvaluationArtifact = structuredClone(scriptEvaluation);
  scriptEvaluationArtifact.criticExecution = criticResult.execution;

  return {
    schemaVersion: "clipiq.editorial-dev-machine-chain/v1",
    runId: input.runId,
    caseId: input.case.id,
    split: "dev",
    seed: input.seed,
    status: "awaiting_human_review",
    completed: false,
    humanReviewRequired: true,
    planner: {
      ...prepared.plannerModel,
      promptDigestSha256: plannerResult.promptDigestSha256,
      inputDigestSha256: plannerResult.inputDigestSha256,
    },
    critic: {
      identity: structuredClone(prepared.criticIdentity),
      inputDigestSha256: criticResult.inputDigestSha256,
      independentFromPlanner:
        prepared.plannerModel.provider !== prepared.criticIdentity.provider
        || prepared.plannerModel.model !== prepared.criticIdentity.model
        || prepared.plannerModel.revision !== prepared.criticIdentity.revision,
    },
    render: {
      requestDigestSha256: renderRequest.requestDigestSha256,
      receiptDigestSha256:
        rendererResult.signedReceipt.receiptDigestSha256,
      signerKeyId: rendererResult.signedReceipt.signature.keyId,
      trustStoreDigestSha256:
        prepared.renderTrustStoreDigestSha256,
    },
    candidates: structuredClone(candidates),
    artifacts: {
      evidence_bundle: structuredClone(input.evidenceBundle),
      useful_inventory: usefulInventoryArtifact,
      edit_plan: editPlanArtifact,
      edit_script: structuredClone(editScript),
      script_evaluation: scriptEvaluationArtifact,
      proxy: {
        outputPath: rendererResult.manifest.outputPath,
        sha256: rendererResult.observedOutput.mediaSha256,
        bytes: rendererResult.observedOutput.bytes,
      },
      proxy_manifest: structuredClone(rendererResult.manifest),
      ffprobe: {
        document: structuredClone(rendererResult.ffprobeDocument),
        documentDigestSha256: ffprobeDocumentDigestSha256,
      },
      render_attestation_request: structuredClone(renderRequest),
      render_attestation_receipt: structuredClone(
        rendererResult.signedReceipt,
      ),
    },
  };
}
