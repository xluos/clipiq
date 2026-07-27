import { describe, expect, it } from "vitest";
import {
  digestEditorialCases,
  type EditorialCase,
  type EditorialCasesManifest,
} from "../electron/editorial/editorial-cases";
import {
  buildEditorialEvidenceBundle,
  digestEditorialEvidenceSourceArtifacts,
  type EditorialEvidenceBundle,
} from "../electron/editorial/editorial-evidence-bundle";
import type {
  VlogEvaluationDatasetManifest,
  VlogEvaluationMediaProbe,
  VlogMaterialTrait,
} from "../electron/editing/vlog-evaluation-dataset";
import {
  DEFAULT_EDITORIAL_EVALUATION_SEEDS,
  EDITORIAL_EVALUATION_PLAN_VERSION,
  EDITORIAL_EVALUATION_STAGES,
  createEditorialEvaluationCheckpoint,
  editorialEvaluationRunId,
  editorialMaterialSourceBindingDigest,
  inspectEditorialEvaluationCheckpoint,
  inspectEditorialEvaluationRunPlan,
  prepareEditorialEvaluation,
  type EditorialEvaluationRunPlan,
  type EditorialEvaluationVerifiedArtifact,
} from "../electron/editorial/editorial-evaluation-runner";
import {
  digestEditorialDevMachineConfiguration,
  digestEditorialDevMachineConfigurationEntries,
  type EditorialEvaluationMachineChainConfigurationEntry,
} from "../electron/editorial/editorial-dev-machine-contract";
import {
  createEditScriptCriticExecutionIdentity,
} from "../electron/editing/edit-script-reviewer";
import {
  digestEditorialMediaContentBindingsForExecution,
} from "../electron/editorial/editorial-model-execution-trace";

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

function machineChainConfigurationEntries(
  caseIds: readonly string[] = ["case-dev"],
  seeds: readonly number[] = DEFAULT_EDITORIAL_EVALUATION_SEEDS,
): EditorialEvaluationMachineChainConfigurationEntry[] {
  return caseIds.flatMap((caseId) =>
    seeds.map((seed) => ({
      caseId,
      seed,
      configuration: {
        version: 1 as const,
        planId: `${caseId}-plan-${seed}`,
        sessionId: `${caseId}-session-${seed}`,
        generatedAt: 1_700_000_000_000 + seed * 10,
        curatorAssessedAt: 1_700_000_000_001 + seed * 10,
        criticCreatedAt: 1_700_000_000_002 + seed * 10,
        goal: "剪出完整、可执行的事件叙事。",
        targetDurationUs: 30_000_000,
        canvas: { width: 1_920, height: 1_080, fps: 30 },
        minimumUsefulContentRecall: 0.85,
        methodologyIds: ["R-VLOG-001"],
        sampling: { temperature: 0 },
        render: {
          quality: "proxy" as const,
          subtitleMode: "external" as const,
          requestId: `${caseId}/render/${seed}`,
          requestedAt: new Date(
            Date.UTC(2026, 6, 26, 0, 0, seed),
          ).toISOString(),
          executor: {
            executorId: "fixture-renderer",
            executorVersion: "fixture-v1",
            buildSha256: "4".repeat(64),
            configurationSha256: "5".repeat(64),
          },
        },
      },
    }))
  );
}

function executionProfileFixture(
  digestCharacter: string,
  cacheState: "cold" | "hot",
): {
  version: string;
  digest: string;
  cacheState: "cold" | "hot";
  machineChainConfigurations:
    EditorialEvaluationMachineChainConfigurationEntry[];
  machineChainConfigurationsDigest: string;
} {
  const machineChainConfigurations = machineChainConfigurationEntries();
  return {
    version: "executor-v1",
    digest: digestCharacter.repeat(64),
    cacheState,
    machineChainConfigurations,
    machineChainConfigurationsDigest:
      digestEditorialDevMachineConfigurationEntries(
        machineChainConfigurations,
      ),
  };
}

function rehashPublicRunPlan(
  plan: EditorialEvaluationRunPlan,
): void {
  for (const run of plan.runs) {
    run.runId = editorialEvaluationRunId({
      datasetId: plan.datasetId,
      casesId: plan.casesId,
      datasetDigest: plan.datasetDigest,
      casesDigest: plan.casesDigest,
      executionIdentityDigest: plan.executionIdentityDigest,
      run,
    });
  }
  plan.planDigest = digestEditorialCases({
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
      plan.completionEligibility.status === "available"
        ? {
          status: "available",
          value: plan.completionEligibility.value,
        }
        : { status: "unavailable" },
  });
}

function dataset(): VlogEvaluationDatasetManifest {
  return {
    version: 1,
    id: "editorial-runner-dataset-v1",
    profile: "full_vlog",
    materials: Array.from({ length: 10 }, (_, index) => {
      const number = index + 1;
      const key = `material-${number}`;
      const eventKey = number === 1
        ? "event-dev"
        : number === 2
          ? "event-holdout"
          : number === 3
            ? "event-stress"
            : `event-support-${number}`;
      return {
        key,
        file: `固定 素材/片段 ${number}.mp4`,
        durationSec: 60,
        orientation: number === 10 ? "portrait" as const : "landscape" as const,
        eventKey,
        shotRoles: number === 1
          ? ["wide", "person", "action", "detail", "reaction"] as const
          : ["action"] as const,
        traits: number === 1 ? REQUIRED_TRAITS : [],
        identities: number === 1
          ? [
            {
              id: "main-1",
              personKey: "main",
              startSec: 0,
              endSec: 8,
              focusBounds: { x: 0.1, y: 0.1, width: 0.3, height: 0.6 },
              conditions: ["outfit_change"] as const,
            },
            {
              id: "guest-1",
              personKey: "guest",
              startSec: 10,
              endSec: 18,
              focusBounds: { x: 0.55, y: 0.1, width: 0.3, height: 0.6 },
            },
          ]
          : number === 2
            ? [{
              id: "main-2",
              personKey: "main",
              startSec: 0,
              endSec: 8,
              conditions: ["side_face"] as const,
            }]
            : number === 3
              ? [{
                id: "main-3",
                personKey: "main",
                startSec: 0,
                endSec: 8,
                conditions: ["lighting_change"] as const,
              }]
              : [],
      };
    }),
  };
}

function freezeMediaVerification(
  value: VlogEvaluationDatasetManifest,
): {
  verifiedMediaSha256ByKey: Record<string, string>;
  mediaProbes: VlogEvaluationMediaProbe[];
} {
  const verifiedMediaSha256ByKey: Record<string, string> = {};
  let selectedProbe: VlogEvaluationMediaProbe | undefined;
  value.materials.forEach((material, index) => {
    const sha256 = ((index + 1) % 16).toString(16).repeat(64);
    const landscape = material.orientation === "landscape";
    material.sha256 = sha256;
    material.workload = {
      sizeBytes: 125_000_000,
      averageBitrateMbps: 16.667,
      width: landscape ? 1920 : 1080,
      height: landscape ? 1080 : 1920,
      fps: 30,
      codec: "h264",
      bitDepth: 8,
      audioChannels: 2,
      storageClass: "local_ssd",
    };
    if (material.key === "material-1") {
      verifiedMediaSha256ByKey[material.key] = sha256;
      selectedProbe = {
        materialKey: material.key,
        absolutePath: "C:\\fixtures\\material-1.mp4",
        exists: true,
        durationSec: material.durationSec,
        sizeBytes: material.workload.sizeBytes,
        averageBitrateMbps: material.workload.averageBitrateMbps,
        width: material.workload.width,
        height: material.workload.height,
        fps: material.workload.fps,
        codec: material.workload.codec,
        bitDepth: material.workload.bitDepth,
        hasAudio: true,
        audioChannels: material.workload.audioChannels,
        sha256,
      };
    }
  });
  if (!selectedProbe) throw new Error("fixture material-1 missing");
  return {
    verifiedMediaSha256ByKey,
    mediaProbes: [selectedProbe],
  };
}

function editorialCase(
  id: string,
  split: EditorialCase["split"],
  eventKey: string,
  materialKey: string,
  authenticReversal: boolean,
): EditorialCase {
  const range = (name: string): string => `${id}-${name}`;
  return {
    id,
    split,
    eventKey,
    materialKeys: [materialKey],
    ...(split === "stress" ? { stressors: ["strong_noise"] } : {}),
    ranges: [
      { id: range("setup"), materialKey, startSec: 0, endSec: 4, description: "目标" },
      { id: range("obstacle"), materialKey, startSec: 5, endSec: 9, description: "阻碍" },
      { id: range("turn"), materialKey, startSec: 10, endSec: 14, description: "转折" },
      { id: range("result"), materialKey, startSec: 15, endSec: 19, description: "结果" },
      { id: range("reaction"), materialKey, startSec: 20, endSec: 24, description: "反应" },
      { id: range("ending"), materialKey, startSec: 25, endSec: 29, description: "收束" },
      { id: range("delete"), materialKey, startSec: 30, endSec: 34, description: "删除" },
      { id: range("broll"), materialKey, startSec: 35, endSec: 39, description: "相关空镜" },
      { id: range("decoy"), materialKey, startSec: 40, endSec: 44, description: "无关空镜" },
    ],
    mustKeepRangeIds: [
      range("setup"),
      range("result"),
      range("reaction"),
      range("ending"),
    ],
    suggestedDeleteRangeIds: [range("delete")],
    storyBeats: [
      { id: range("beat-setup"), role: "setup", rangeIds: [range("setup")], summary: "目标" },
      { id: range("beat-obstacle"), role: "obstacle", rangeIds: [range("obstacle")], summary: "阻碍" },
      { id: range("beat-turn"), role: "turn", rangeIds: [range("turn")], summary: "转折" },
      { id: range("beat-result"), role: "result", rangeIds: [range("result")], summary: "结果" },
      { id: range("beat-reaction"), role: "reaction", rangeIds: [range("reaction")], summary: "反应" },
      { id: range("beat-ending"), role: "ending", rangeIds: [range("ending")], summary: "收束" },
    ],
    techniques: {
      available: [
        {
          id: range("tech-open"),
          technique: "open_loop",
          rationale: "目标在后段兑现。",
          evidenceRangeIds: [range("setup"), range("result")],
        },
        ...(authenticReversal
          ? [{
            id: range("tech-reversal"),
            technique: "reversal" as const,
            rationale: "结果推翻预期。",
            evidenceRangeIds: [range("setup"), range("result")],
          }]
          : []),
      ],
      unavailable: [{
        id: range("tech-unavailable"),
        technique: authenticReversal ? "montage" : "reversal",
        rationale: authenticReversal ? "过程素材不足。" : "结果没有推翻预期。",
        evidenceRangeIds: authenticReversal
          ? []
          : [range("setup"), range("result")],
      }],
    },
    setupPayoffPairs: [{
      id: range("pair"),
      technique: "open_loop",
      setupRangeIds: [range("setup")],
      payoffRangeIds: [range("result")],
      rationale: "前后闭环。",
    }],
    reversals: [{
      id: range("reversal"),
      kind: authenticReversal ? "authentic" : "false_positive",
      expectationRangeIds: [range("setup")],
      outcomeRangeIds: [range("result")],
      audienceExpectation: "按计划完成",
      actualOutcome: authenticReversal ? "计划被真实结果推翻" : "仍按计划完成",
      rationale: "预期和结果都有证据。",
    }],
    brollPairs: [
      {
        id: range("broll-relevant"),
        relation: "relevant",
        dialogueRangeId: range("setup"),
        visualRangeId: range("broll"),
        rationale: "画面对应对白。",
      },
      {
        id: range("broll-unrelated"),
        relation: "unrelated",
        dialogueRangeId: range("setup"),
        visualRangeId: range("decoy"),
        rationale: "画面与对白无关。",
      },
    ],
    cutPoints: [
      {
        id: range("cut-allowed"),
        kind: "allowed",
        materialKey,
        atSec: 4,
        rationale: "语义单元结束。",
      },
      {
        id: range("cut-forbidden"),
        kind: "forbidden",
        materialKey,
        atSec: 6,
        rationale: "句子尚未结束。",
      },
    ],
    musicWindows: [
      {
        id: range("music-entry"),
        kind: "entry",
        materialKey,
        startSec: 0,
        endSec: 2,
        rationale: "音乐进入。",
      },
      {
        id: range("music-change"),
        kind: "emotion_change",
        materialKey,
        startSec: 10,
        endSec: 12,
        emotion: "紧张转轻松",
        rationale: "情绪变化。",
      },
      {
        id: range("music-exit"),
        kind: "exit",
        materialKey,
        startSec: 27,
        endSec: 29,
        rationale: "音乐退出。",
      },
    ],
    humanReference: {
      summary: "保留目标、阻碍、结果和反应。",
      notes: ["不要求逐帧复刻。"],
      frameAccurateReplicationRequired: false,
    },
  };
}

function frozenEvidenceBundle(
  value: EditorialCase,
  mediaSha256: string,
): EditorialEvidenceBundle {
  const sourceArtifacts = [{
    id: `${value.id}-analysis`,
    kind: "analysis_result" as const,
    sha256: "9".repeat(64),
  }];
  const videoId = value.materialKeys[0];
  return buildEditorialEvidenceBundle({
    version: 1,
    id: `${value.id}-evidence-v1`,
    datasetId: "editorial-runner-dataset-v1",
    caseId: value.id,
    caseDigest: digestEditorialCases(value),
    materialContentBindings: { [videoId]: mediaSha256 },
    generatedBy: {
      pipelineVersion: "analysis-v1",
      provider: "local",
      model: "fixture-analysis",
      revision: "fixture-analysis-revision",
      promptVersion: "analysis-prompt-v1",
      analysisInputDigest: "8".repeat(64),
      analysisOutputDigest:
        digestEditorialEvidenceSourceArtifacts(sourceArtifacts),
    },
    sourceArtifacts,
    evidence: [{
      id: `${value.id}-evidence-1`,
      kind: "analysis_node",
      videoId,
      startUs: 0,
      endUs: 4_000_000,
      text: "冻结的事件目标证据。",
      confidence: 0.9,
      sourceArtifactId: sourceArtifacts[0].id,
    }],
    shots: [{
      shotId: `${value.id}-shot-1`,
      videoId,
      startUs: 0,
      endUs: 5_000_000,
      description: "冻结镜头。",
      evidenceIds: [`${value.id}-evidence-1`],
    }],
    candidates: [{
      candidateId: `${value.id}-shot-1::0-4000000`,
      shotId: `${value.id}-shot-1`,
      videoId,
      startUs: 0,
      endUs: 4_000_000,
      description: "冻结候选。",
      boundaryReason: "evidence",
      evidenceIds: [`${value.id}-evidence-1`],
    }],
    frozenAt: 1_722_000_000_000,
  });
}

function editorialCases(): EditorialCasesManifest {
  return {
    version: 1,
    id: "editorial-runner-cases-v1",
    datasetId: "editorial-runner-dataset-v1",
    cases: [
      editorialCase("case-dev", "dev", "event-dev", "material-1", true),
      editorialCase(
        "case-holdout",
        "holdout",
        "event-holdout",
        "material-2",
        false,
      ),
      editorialCase(
        "case-stress",
        "stress",
        "event-stress",
        "material-3",
        false,
      ),
    ],
  };
}

describe("editorial M0 evaluation runner", () => {
  it("默认只为 Dev 生成 3 seeds 的稳定计划，不伪造执行结果", () => {
    const first = prepareEditorialEvaluation(editorialCases(), dataset(), {
      generatedAt: "2026-07-26T00:00:00.000Z",
    });
    const second = prepareEditorialEvaluation(editorialCases(), dataset(), {
      generatedAt: "2026-07-27T00:00:00.000Z",
    });

    expect(first.validation.valid).toBe(true);
    expect(first.plan.status).toBe("available");
    expect(second.plan.status).toBe("available");
    if (first.plan.status !== "available" || second.plan.status !== "available") {
      throw new Error("expected available plans");
    }
    expect(first.plan.value).toMatchObject({
      version: EDITORIAL_EVALUATION_PLAN_VERSION,
      splits: ["dev"],
      seeds: [...DEFAULT_EDITORIAL_EVALUATION_SEEDS],
      runCount: 3,
      expectedStages: [...EDITORIAL_EVALUATION_STAGES],
    });
    expect(first.plan.value.planDigest).toBe(second.plan.value.planDigest);
    expect(first.plan.value.runs.map((run) => run.runId)).toEqual(
      second.plan.value.runs.map((run) => run.runId),
    );
    expect(first.plan.value.runs.map((run) => run.seed)).toEqual([1, 2, 3]);
    expect(first.plan.value.runs.every((run) =>
      run.mediaContentDigest.status === "unavailable"
      && run.cacheState.status === "unavailable")).toBe(true);
    expect(first.plan.value.completionEligibility.status).toBe("unavailable");
    expect(first.provenance.rulePack.status).toBe("unavailable");
    expect(first.provenance.plannerModel.status).toBe("unavailable");
    expect(first.provenance.curatorModel).toMatchObject({
      status: "unavailable",
      reason: expect.stringContaining("operator-declared Curator"),
    });
    expect(first.execution.status).toBe("unavailable");
    expect(first.checkpoint.status).toBe("available");
  });

  it("strictly validates every available RunPlan sibling value without invoking getters", () => {
    const frozenDataset = dataset();
    const { verifiedMediaSha256ByKey, mediaProbes } =
      freezeMediaVerification(frozenDataset);
    const prepared = prepareEditorialEvaluation(
      editorialCases(),
      frozenDataset,
      {
        verifiedMediaSha256ByKey,
        mediaProbes,
        executionProfile: {
          status: "available",
          value: executionProfileFixture("e", "cold"),
        },
      },
    );
    if (prepared.plan.status !== "available") {
      throw new Error("expected a public plan");
    }
    const plan = prepared.plan.value;
    expect(inspectEditorialEvaluationRunPlan(plan)).toEqual({
      valid: true,
      errors: [],
    });

    const digestFields = [
      "mediaContentDigest",
      "mediaProbeDigest",
      "machineChainConfigurationDigest",
      "evidenceBundleDigest",
      "plannerIdentityDigest",
      "curatorIdentityDigest",
      "criticIdentityDigest",
      "renderTrustStoreDigest",
      "humanReviewTrustStoreDigest",
    ] as const;
    const attacks: Array<readonly [string, unknown]> = [
      ...digestFields.map((field) =>
        [field, { status: "available", value: false }] as const),
      ["mediaContentBindings", { status: "available", value: {} }],
      ["mediaSourceBindings", {
        status: "available",
        value: { "material-1": "not-a-digest" },
      }],
      ["mediaDurationsUs", {
        status: "available",
        value: { "material-1": 1.5 },
      }],
      ["mediaWorkload", {
        status: "available",
        value: {
          totalBytes: 1,
          totalDurationSec: -1,
          estimatedSourceFrames: 0,
          extra: true,
        },
      }],
      ["renderSourceIdentities", {
        status: "available",
        value: {
          "material-1": {
            mediaSha256: "1".repeat(64),
            bytes: 1,
            ffprobeDigestSha256: "2".repeat(64),
            extra: true,
          },
        },
      }],
      ["cacheState", { status: "available", value: "warm" }],
      ["machineChainConfiguration", {
        status: "available",
        value: {},
      }],
    ];
    for (const [field, replacement] of attacks) {
      const attacked = structuredClone(plan);
      (attacked.runs[1] as unknown as Record<string, unknown>)[field] =
        replacement;
      rehashPublicRunPlan(attacked);
      const inspection = inspectEditorialEvaluationRunPlan(attacked);
      expect(inspection.valid, field).toBe(false);
      expect(
        inspection.errors.some((error) => error.includes(field)),
        field,
      ).toBe(true);
    }

    const accessorPlan = structuredClone(plan);
    let getterCalls = 0;
    Object.defineProperty(
      accessorPlan.runs[1],
      "mediaContentBindings",
      {
        enumerable: true,
        configurable: true,
        get() {
          getterCalls += 1;
          return plan.runs[1].mediaContentBindings;
        },
      },
    );
    expect(inspectEditorialEvaluationRunPlan(accessorPlan).valid).toBe(false);
    expect(getterCalls).toBe(0);

    const pollutedPlan = structuredClone(plan);
    const pollutedBindings = Object.create({ polluted: true }) as Record<
      string,
      unknown
    >;
    pollutedBindings["material-1"] = "1".repeat(64);
    pollutedPlan.runs[1].mediaContentBindings = {
      status: "available",
      value: pollutedBindings as Record<string, string>,
    };
    expect(inspectEditorialEvaluationRunPlan(pollutedPlan).valid).toBe(false);

    const forgedCompletion = structuredClone(plan);
    forgedCompletion.completionEligibility = {
      status: "available",
      value: {
        mediaContentVerified: true,
        reproducibleProvenance: true,
      },
    };
    rehashPublicRunPlan(forgedCompletion);
    const completionInspection =
      inspectEditorialEvaluationRunPlan(forgedCompletion);
    expect(completionInspection.valid).toBe(false);
    expect(completionInspection.errors).toContain(
      "RunPlan.completionEligibility cannot be available while any run availability is unavailable or malformed.",
    );
  });

  it("resume inspector independently rejects a jointly rehashed incomplete plan and checkpoint", () => {
    const prepared = prepareEditorialEvaluation(editorialCases(), dataset());
    if (prepared.plan.status !== "available") {
      throw new Error("expected a draft plan");
    }
    const attackedPlan = structuredClone(prepared.plan.value);
    const attackedCheckpoint = createEditorialEvaluationCheckpoint(
      prepared.plan.value,
      "2026-07-26T00:00:00.000Z",
    );
    attackedPlan.runs.splice(1, 1);
    attackedPlan.runCount = attackedPlan.runs.length;
    attackedPlan.planDigest = digestEditorialCases({
      version: attackedPlan.version,
      runnerVersion: attackedPlan.runnerVersion,
      datasetId: attackedPlan.datasetId,
      casesId: attackedPlan.casesId,
      datasetDigest: attackedPlan.datasetDigest,
      casesDigest: attackedPlan.casesDigest,
      executionIdentityDigest: attackedPlan.executionIdentityDigest,
      splits: attackedPlan.splits,
      seeds: attackedPlan.seeds,
      expectedStages: attackedPlan.expectedStages,
      runs: attackedPlan.runs,
      completionEligibility: { status: "unavailable" },
    });
    attackedCheckpoint.runs.splice(1, 1);
    attackedCheckpoint.planDigest = attackedPlan.planDigest;

    const inspection = inspectEditorialEvaluationCheckpoint(
      attackedPlan,
      attackedCheckpoint,
    );
    expect(inspection.compatible).toBe(false);
    expect(inspection.pendingRunIds).toEqual([]);
    expect(inspection.errors).toEqual(expect.arrayContaining([
      expect.stringContaining("未覆盖完整 seed 序列"),
    ]));
  });

  it("先拒绝非法 dataset，不继续解释 cases 或生成计划", () => {
    const invalidDataset = { ...dataset(), materials: [] };
    const result = prepareEditorialEvaluation(editorialCases(), invalidDataset);

    expect(result.validation.valid).toBe(false);
    expect(result.validation.dataset.valid).toBe(false);
    expect(result.validation.editorialCases).toMatchObject({
      status: "unavailable",
      reason: expect.stringContaining("dataset manifest 未通过验证"),
    });
    expect(result.plan.status).toBe("unavailable");
    expect(result.checkpoint.status).toBe("unavailable");
  });

  it("正式基线模式拒绝没有冻结 workload 和媒体 SHA-256 的输入", () => {
    const result = prepareEditorialEvaluation(editorialCases(), dataset(), {
      requireFrozenInputs: true,
    });
    const issueCodes = result.validation.dataset.issues.map(
      (issue) => issue.code,
    );

    expect(result.validation.frozenInputsRequired).toBe(true);
    expect(result.validation.valid).toBe(false);
    expect(issueCodes.filter((code) =>
      code === "MATERIAL_WORKLOAD_MISSING")).toHaveLength(10);
    expect(issueCodes.filter((code) =>
      code === "MATERIAL_SHA256_MISSING")).toHaveLength(10);
    expect(result.plan.status).toBe("unavailable");
  });

  it("Holdout 默认封闭，必须显式选择并打开安全闸", () => {
    const blocked = prepareEditorialEvaluation(editorialCases(), dataset(), {
      splits: ["holdout"],
    });
    expect(blocked.validation.valid).toBe(false);
    expect(blocked.validation.selectionErrors).toEqual([
      expect.stringContaining("Holdout"),
    ]);

    const allowed = prepareEditorialEvaluation(editorialCases(), dataset(), {
      splits: ["holdout"],
      allowHoldout: true,
    });
    expect(allowed.validation.valid).toBe(true);
    expect(allowed.plan.status).toBe("available");
    if (allowed.plan.status !== "available") throw new Error("missing plan");
    expect(allowed.plan.value.runs).toHaveLength(3);
    expect(allowed.plan.value.runs.every((run) =>
      run.caseId === "case-holdout" && run.split === "holdout")).toBe(true);
  });

  it("validate-only 只返回验证和来源信息", () => {
    const result = prepareEditorialEvaluation(editorialCases(), dataset(), {
      mode: "validate_only",
      codeCommit: {
        status: "available",
        value: {
          sha: "a".repeat(40),
          dirty: true,
          workingTreeDigest: "d".repeat(64),
        },
      },
      dependencies: {
        vitest: { version: "2.1.9", source: "lockfile" },
      },
    });

    expect(result.validation.valid).toBe(true);
    expect(result.plan).toMatchObject({
      status: "unavailable",
      reason: expect.stringContaining("validate-only"),
    });
    expect(result.provenance.codeCommit.status).toBe("available");
    expect(result.provenance.environment.dependencies.status).toBe("available");
    expect(result.execution.status).toBe("unavailable");
  });

  it("代码、规则或模型身份属于 plan digest，避免跨版本错误恢复", () => {
    const left = prepareEditorialEvaluation(editorialCases(), dataset(), {
      codeCommit: {
        status: "available",
        value: { sha: "a".repeat(40), dirty: false },
      },
    });
    const right = prepareEditorialEvaluation(editorialCases(), dataset(), {
      codeCommit: {
        status: "available",
        value: { sha: "b".repeat(40), dirty: false },
      },
    });
    if (left.plan.status !== "available" || right.plan.status !== "available") {
      throw new Error("missing plan");
    }

    expect(left.plan.value.datasetDigest).toMatch(/^[a-f0-9]{64}$/);
    expect(left.plan.value.casesDigest).toMatch(/^[a-f0-9]{64}$/);
    expect(left.plan.value.planDigest).not.toBe(right.plan.value.planDigest);
    expect(left.plan.value.runs[0].runId).not.toBe(
      right.plan.value.runs[0].runId,
    );

    const dirtyLeft = prepareEditorialEvaluation(
      editorialCases(),
      dataset(),
      {
        codeCommit: {
          status: "available",
          value: {
            sha: "c".repeat(40),
            dirty: true,
            workingTreeDigest: "1".repeat(64),
          },
        },
      },
    );
    const dirtyRight = prepareEditorialEvaluation(
      editorialCases(),
      dataset(),
      {
        codeCommit: {
          status: "available",
          value: {
            sha: "c".repeat(40),
            dirty: true,
            workingTreeDigest: "2".repeat(64),
          },
        },
      },
    );
    if (
      dirtyLeft.plan.status !== "available"
      || dirtyRight.plan.status !== "available"
    ) {
      throw new Error("missing dirty worktree plan");
    }
    expect(dirtyLeft.plan.value.planDigest).not.toBe(
      dirtyRight.plan.value.planDigest,
    );

    const ambiguousDirty = prepareEditorialEvaluation(
      editorialCases(),
      dataset(),
      {
        codeCommit: {
          status: "available",
          value: { sha: "c".repeat(40), dirty: true },
        },
      },
    );
    expect(ambiguousDirty.validation.valid).toBe(false);
    expect(ambiguousDirty.validation.selectionErrors).toEqual([
      expect.stringContaining("dirty codeCommit"),
    ]);
  });

  it("Curator 的 operator-declared 完整身份绑定执行身份、计划与每个 run", () => {
    const baseIdentity = {
      provider: "local",
      model: "fixture-curator",
      revision: "curator-revision-1",
    };
    const prepareWithCurator = (
      value: typeof baseIdentity,
    ) => prepareEditorialEvaluation(editorialCases(), dataset(), {
      curatorModel: { status: "available", value },
    });
    const first = prepareWithCurator(baseIdentity);
    const same = prepareWithCurator({ ...baseIdentity });
    const changed = [
      prepareWithCurator({ ...baseIdentity, provider: "another-provider" }),
      prepareWithCurator({ ...baseIdentity, model: "another-model" }),
      prepareWithCurator({ ...baseIdentity, revision: "curator-revision-2" }),
    ];
    if (
      first.plan.status !== "available"
      || same.plan.status !== "available"
      || changed.some((item) => item.plan.status !== "available")
    ) {
      throw new Error("missing curator identity plan");
    }

    expect(first.plan.value.executionIdentityDigest).toBe(
      same.plan.value.executionIdentityDigest,
    );
    expect(first.plan.value.planDigest).toBe(same.plan.value.planDigest);
    expect(first.plan.value.runs.map((run) => run.runId)).toEqual(
      same.plan.value.runs.map((run) => run.runId),
    );
    expect(first.plan.value.runs.every((run) =>
      run.curatorIdentityDigest.status === "available"
      && run.curatorIdentityDigest.value === digestEditorialCases(baseIdentity)))
      .toBe(true);

    for (const candidate of changed) {
      if (candidate.plan.status !== "available") {
        throw new Error("missing changed curator identity plan");
      }
      expect(candidate.plan.value.executionIdentityDigest).not.toBe(
        first.plan.value.executionIdentityDigest,
      );
      expect(candidate.plan.value.planDigest).not.toBe(
        first.plan.value.planDigest,
      );
      expect(candidate.plan.value.runs.map((run) => run.runId)).not.toEqual(
        first.plan.value.runs.map((run) => run.runId),
      );
    }

    const oldCheckpoint = createEditorialEvaluationCheckpoint(
      first.plan.value,
      "2026-07-26T00:00:00.000Z",
    );
    const changedPlan = changed[0].plan;
    if (changedPlan.status !== "available") {
      throw new Error("missing changed curator plan");
    }
    const incompatible = inspectEditorialEvaluationCheckpoint(
      changedPlan.value,
      oldCheckpoint,
    );
    expect(incompatible.compatible).toBe(false);
    expect(incompatible.errors).toEqual(expect.arrayContaining([
      expect.stringContaining("planDigest"),
    ]));
  });

  it("Curator provider/model 严格非空，缺失身份或 operator-declared revision 不可完成", () => {
    for (const value of [
      { provider: "", model: "fixture-curator", revision: "revision-1" },
      { provider: "local", model: " ", revision: "revision-1" },
    ]) {
      const invalid = prepareEditorialEvaluation(editorialCases(), dataset(), {
        curatorModel: { status: "available", value },
      });
      expect(invalid.validation.valid).toBe(false);
      expect(invalid.validation.selectionErrors).toContain(
        "curatorModel.provider/model 必须是非空字符串。",
      );
    }

    const missing = prepareEditorialEvaluation(editorialCases(), dataset());
    const missingRevision = prepareEditorialEvaluation(
      editorialCases(),
      dataset(),
      {
        curatorModel: {
          status: "available",
          value: { provider: "local", model: "fixture-curator" },
        },
      },
    );
    const missingPlannerRevision = prepareEditorialEvaluation(
      editorialCases(),
      dataset(),
      {
        plannerModel: {
          status: "available",
          value: { provider: "local", model: "fixture-planner" },
        },
      },
    );
    if (
      missing.plan.status !== "available"
      || missingRevision.plan.status !== "available"
      || missingPlannerRevision.plan.status !== "available"
    ) {
      throw new Error("missing completion eligibility plan");
    }
    expect(missing.plan.value.completionEligibility).toMatchObject({
      status: "unavailable",
      reason: expect.stringContaining("curatorModel"),
    });
    expect(missingRevision.plan.value.completionEligibility).toMatchObject({
      status: "unavailable",
      reason: expect.stringContaining(
        "curatorModel.revision（operator-declared revision）",
      ),
    });
    expect(missingPlannerRevision.plan.value.completionEligibility).toMatchObject({
      status: "unavailable",
      reason: expect.stringContaining(
        "plannerModel.revision（operator-declared revision）",
      ),
    });
  });

  it("available execution profile must exactly cover the selected case × seed", () => {
    for (const machineChainConfigurations of [
      machineChainConfigurationEntries().slice(0, 2),
      machineChainConfigurationEntries(
        ["case-dev", "case-stress"],
      ),
    ]) {
      const result = prepareEditorialEvaluation(
        editorialCases(),
        dataset(),
        {
          executionProfile: {
            status: "available",
            value: {
              version: "executor-v1",
              digest: "e".repeat(64),
              cacheState: "cold",
              machineChainConfigurations,
              machineChainConfigurationsDigest:
                digestEditorialDevMachineConfigurationEntries(
                  machineChainConfigurations,
                ),
            },
          },
        },
      );
      expect(result.validation.valid).toBe(false);
      expect(result.validation.selectionErrors).toContain(
        "executionProfile.machineChainConfigurations 必须恰好覆盖所选 case × seed。",
      );
      expect(result.plan.status).toBe("unavailable");
    }
  });

  it("rejects duplicate machine planId and render requestId before publishing", () => {
    for (const field of ["planId", "requestId"] as const) {
      const machineChainConfigurations = machineChainConfigurationEntries();
      if (field === "planId") {
        machineChainConfigurations[1].configuration.planId =
          machineChainConfigurations[0].configuration.planId;
      } else {
        machineChainConfigurations[1].configuration.render.requestId =
          machineChainConfigurations[0].configuration.render.requestId;
      }
      expect(() =>
        digestEditorialDevMachineConfigurationEntries(
          machineChainConfigurations,
        )
      ).toThrow(/duplicate/);
      const prepared = prepareEditorialEvaluation(
        editorialCases(),
        dataset(),
        {
          executionProfile: {
            status: "available",
            value: {
              version: "executor-v1",
              digest: "e".repeat(64),
              cacheState: "cold",
              machineChainConfigurations,
              machineChainConfigurationsDigest: "f".repeat(64),
            },
          },
        },
      );
      expect(prepared.validation.valid, field).toBe(false);
      expect(
        prepared.validation.selectionErrors.some((error) =>
          error.includes("duplicate")),
        field,
      ).toBe(true);
      expect(prepared.plan.status, field).toBe("unavailable");
    }
  });

  it("public RunPlan inspector rejects rehashed duplicate plan/request ids", () => {
    const frozenDataset = dataset();
    const { verifiedMediaSha256ByKey, mediaProbes } =
      freezeMediaVerification(frozenDataset);
    const prepared = prepareEditorialEvaluation(
      editorialCases(),
      frozenDataset,
      {
        verifiedMediaSha256ByKey,
        mediaProbes,
        executionProfile: {
          status: "available",
          value: executionProfileFixture("e", "cold"),
        },
      },
    );
    if (prepared.plan.status !== "available") {
      throw new Error("expected a public plan");
    }
    for (const field of ["planId", "requestId"] as const) {
      const attacked = structuredClone(prepared.plan.value);
      const first = attacked.runs[0].machineChainConfiguration;
      const sibling = attacked.runs[1].machineChainConfiguration;
      if (first.status !== "available" || sibling.status !== "available") {
        throw new Error("missing machine-chain configuration");
      }
      if (field === "planId") {
        sibling.value.planId = first.value.planId;
      } else {
        sibling.value.render.requestId = first.value.render.requestId;
      }
      attacked.runs[1].machineChainConfigurationDigest = {
        status: "available",
        value: digestEditorialDevMachineConfiguration(sibling.value),
      };
      rehashPublicRunPlan(attacked);
      const inspection = inspectEditorialEvaluationRunPlan(attacked);
      expect(inspection.valid, field).toBe(false);
      expect(
        inspection.errors.some((error) => error.includes("重复")),
        field,
      ).toBe(true);
    }
  });

  it("run identity 绑定执行档案、环境与实测媒体内容", () => {
    const frozenDataset = dataset();
    const mediaVerification = freezeMediaVerification(frozenDataset);
    const { verifiedMediaSha256ByKey, mediaProbes } = mediaVerification;
    const baseOptions = {
      verifiedMediaSha256ByKey,
      mediaProbes,
      executionProfile: {
        status: "available" as const,
        value: executionProfileFixture("e", "cold"),
      },
    };
    const left = prepareEditorialEvaluation(
      editorialCases(),
      frozenDataset,
      baseOptions,
    );
    const changedProfile = prepareEditorialEvaluation(
      editorialCases(),
      frozenDataset,
      {
        ...baseOptions,
        executionProfile: {
          status: "available",
          value: executionProfileFixture("f", "hot"),
        },
      },
    );
    const changedEnvironment = prepareEditorialEvaluation(
      editorialCases(),
      frozenDataset,
      {
        ...baseOptions,
        environment: {
          storageProfile: {
            status: "available",
            value: { storageClass: "local_ssd", profileId: "nvme-a" },
          },
        },
      },
    );
    if (
      left.plan.status !== "available"
      || changedProfile.plan.status !== "available"
      || changedEnvironment.plan.status !== "available"
    ) {
      throw new Error("missing identity test plan");
    }

    expect(left.plan.value.runs[0].mediaContentDigest.status).toBe("available");
    expect(left.plan.value.runs[0].mediaProbeDigest.status).toBe("available");
    expect(left.plan.value.runs[0].cacheState).toEqual({
      status: "available",
      value: "cold",
    });
    expect(left.plan.value.planDigest).not.toBe(
      changedProfile.plan.value.planDigest,
    );
    expect(left.plan.value.planDigest).not.toBe(
      changedEnvironment.plan.value.planDigest,
    );

    const changedBytes = {
      ...verifiedMediaSha256ByKey,
      "material-1": "0".repeat(64),
    };
    const rejected = prepareEditorialEvaluation(
      editorialCases(),
      frozenDataset,
      {
        ...baseOptions,
        verifiedMediaSha256ByKey: changedBytes,
      },
    );
    expect(rejected.validation.valid).toBe(false);
    expect(rejected.validation.selectionErrors).toEqual([
      expect.stringContaining("实测 SHA-256 与 manifest 不一致"),
    ]);

    const forgedWorkload = structuredClone(frozenDataset);
    forgedWorkload.materials[0].workload!.width = 1280;
    const workloadRejected = prepareEditorialEvaluation(
      editorialCases(),
      forgedWorkload,
      baseOptions,
    );
    expect(workloadRejected.validation.valid).toBe(false);
    expect(workloadRejected.validation.dataset.issues.map((issue) => issue.code))
      .toContain("MATERIAL_WORKLOAD_DIMENSIONS_MISMATCH");
    expect(workloadRejected.plan.status).toBe("unavailable");
  });

  it("checkpoint 用 planDigest/runId 恢复，并拒绝跨计划或伪造 artifact", () => {
    const checkpointDataset = dataset();
    const checkpointCases = editorialCases();
    const {
      verifiedMediaSha256ByKey,
      mediaProbes,
    } = freezeMediaVerification(checkpointDataset);
    const devCase = checkpointCases.cases.find(
      (item) => item.split === "dev",
    );
    if (!devCase) throw new Error("missing dev case");
    const evidenceBundle = frozenEvidenceBundle(
      devCase,
      verifiedMediaSha256ByKey["material-1"],
    );
    const criticIdentity = createEditScriptCriticExecutionIdentity({
      provider: "local",
      model: "fixture-critic",
      revision: "critic-revision-1",
    });
    const renderTrustStoreDigest = "7".repeat(64);
    const humanReviewTrustStoreDigest = "8".repeat(64);
    const prepared = prepareEditorialEvaluation(
      checkpointCases,
      checkpointDataset,
      {
        generatedAt: "2026-07-26T00:00:00.000Z",
        verifiedMediaSha256ByKey,
        mediaProbes,
        codeCommit: {
          status: "available",
          value: { sha: "a".repeat(40), dirty: false },
        },
        dependencies: {
          clipiq: { version: "0.2.1", source: "package" },
        },
        rulePack: {
          status: "available",
          value: { version: "rules-v1", digest: "b".repeat(64) },
        },
        plannerModel: {
          status: "available",
          value: {
            provider: "local",
            model: "fixture",
            revision: "model-revision-1",
          },
        },
        curatorModel: {
          status: "available",
          value: {
            provider: "local",
            model: "fixture-curator",
            revision: "curator-revision-1",
          },
        },
        criticIdentity: {
          status: "available",
          value: criticIdentity,
        },
        renderAttestationTrust: {
          status: "available",
          value: {
            digest: renderTrustStoreDigest,
            trustedKeyCount: 1,
          },
        },
        humanReviewTrust: {
          status: "available",
          value: {
            digest: humanReviewTrustStoreDigest,
            trustedCoordinatorKeyCount: 1,
            trustedReviewerKeyCount: 3,
          },
        },
        frozenEvidenceBundlesByCaseId: {
          [devCase.id]: evidenceBundle,
        },
        executionProfile: {
          status: "available",
          value: executionProfileFixture("c", "hot"),
        },
        environment: {
          calibratedHardwareProfile: {
            status: "available",
            value: {
              profileId: "hardware-fixture",
              digest: "d".repeat(64),
              baselineEligible: true,
            },
          },
          storageProfile: {
            status: "available",
            value: { storageClass: "local_ssd", profileId: "nvme-fixture" },
          },
        },
      },
    );
    if (prepared.plan.status !== "available") throw new Error("missing plan");
    expect(prepared.plan.value.completionEligibility.status).toBe("available");
    const checkpoint = createEditorialEvaluationCheckpoint(
      prepared.plan.value,
      "2026-07-26T00:01:00.000Z",
    );
    checkpoint.runs[0] = {
      ...checkpoint.runs[0],
      status: "completed",
      attempt: 1,
      startedAt: "2026-07-26T00:00:00.000Z",
      finishedAt: "2026-07-26T00:00:30.000Z",
      stageMeasurements: EDITORIAL_EVALUATION_STAGES.map((stage) => {
        const stageMetrics = {
          read: { inputBytes: 125_000_000 },
          decode: {
            inputBytes: 125_000_000,
            mediaDurationSec: 60,
            processedFrames: 1_800,
          },
          frame_extract: {
            inputBytes: 8_000_000,
            outputBytes: 750_000,
            processedFrames: 30,
          },
          model: { inputTokens: 1_500, outputTokens: 300 },
          compile: { inputBytes: 80_000, outputBytes: 456 },
          render: {
            outputBytes: 456,
            mediaDurationSec: 12.5,
            processedFrames: 375,
          },
          export: {
            inputBytes: 456,
            outputBytes: 456,
            mediaDurationSec: 12.5,
          },
        }[stage];
        return {
          stage,
          status: "completed" as const,
          elapsedMs: 4_000,
          ...stageMetrics,
          process: { exitCode: 0, peakCpuPercent: 75 },
          resources: {
            peakRssBytes: 128 * 1_024 ** 2,
            peakTemporaryBytes: 0,
          },
          cache: { state: "hot" as const, hitCount: 1, missCount: 0 },
        };
      }),
      artifacts: [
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
      ].map((kind, index) => ({
        kind: kind as
          | "run_manifest"
          | "evidence_bundle"
          | "useful_inventory"
          | "edit_plan"
          | "edit_script"
          | "script_evaluation"
          | "proxy"
          | "proxy_manifest"
          | "ffprobe"
          | "render_attestation_request"
          | "render_attestation_receipt"
          | "human_operations"
          | "human_review_bundle"
          | "human_review_campaign"
          | "final_choice",
        sha256: (index + 10).toString(16).repeat(64).slice(0, 64),
        bytes: 456,
        relativePath: `runs/one/${kind}.json`,
      })),
    };
    expect(checkpoint.runs[0].artifacts).toHaveLength(15);
    const verifiedArtifacts: Record<
      string,
      EditorialEvaluationVerifiedArtifact
    > = Object.fromEntries(
      checkpoint.runs[0].artifacts.map((artifact) => [
        artifact.relativePath as string,
        {
          sha256: artifact.sha256,
          bytes: artifact.bytes as number,
          semanticValidation: {
            valid: true as const,
            validator: `fixture-${artifact.kind}-v1`,
          },
        },
      ]),
    );
    const plannedRun = prepared.plan.value.runs[0];
    if (
      plannedRun.mediaContentBindings.status !== "available"
      || plannedRun.evidenceBundleDigest.status !== "available"
      || plannedRun.plannerIdentityDigest.status !== "available"
      || plannedRun.criticIdentityDigest.status !== "available"
      || plannedRun.renderSourceIdentities.status !== "available"
      || plannedRun.machineChainConfiguration.status !== "available"
      || plannedRun.machineChainConfigurationDigest.status !== "available"
    ) {
      throw new Error("missing frozen run identities");
    }
    const machineChainConfiguration =
      plannedRun.machineChainConfiguration.value;
    const machineChainConfigurationDigest =
      plannedRun.machineChainConfigurationDigest.value;
    const planId = machineChainConfiguration.planId;
    const mediaContentBindings =
      plannedRun.mediaContentBindings.value;
    const evidenceBundleDigest =
      plannedRun.evidenceBundleDigest.value;
    const curatorExecutionIdentity = {
      provider: "local",
      model: "fixture-curator",
      revision: "curator-revision-1",
    };
    const plannerExecutionIdentity = {
      provider: "local",
      model: "fixture",
      revision: "model-revision-1",
    };
    const criticExecutionIdentity = {
      provider: criticIdentity.provider,
      model: criticIdentity.model,
      revision: criticIdentity.revision,
    };
    const curatorOutputDigest = "9".repeat(64);
    const plannerOutputDigest = "a".repeat(64);
    const criticOutputDigest = "b".repeat(64);
    const curatorUpstreamBindings = {
      evidenceBundleDigestSha256: evidenceBundleDigest,
      mediaContentBindingsDigestSha256:
        digestEditorialMediaContentBindingsForExecution(
          mediaContentBindings,
        ),
    };
    const artifactFor = (
      kind:
        | "run_manifest"
        | "evidence_bundle"
        | "useful_inventory"
        | "edit_plan"
        | "edit_script"
        | "script_evaluation"
        | "proxy"
        | "proxy_manifest"
        | "ffprobe"
        | "render_attestation_request"
        | "render_attestation_receipt"
        | "human_operations"
        | "human_review_bundle"
        | "human_review_campaign"
        | "final_choice",
    ) => {
      const artifact = checkpoint.runs[0].artifacts.find(
        (candidate) => candidate.kind === kind,
      );
      if (!artifact?.relativePath || !artifact.bytes) {
        throw new Error(`fixture ${kind} artifact missing`);
      }
      return artifact;
    };
    const runManifest = artifactFor("run_manifest");
    verifiedArtifacts[runManifest.relativePath!].semanticValidation.metadata = {
      runId: checkpoint.runs[0].runId,
      caseId: prepared.plan.value.runs[0].caseId,
      materialKeys: [...prepared.plan.value.runs[0].materialKeys],
      planId,
      artifacts: Object.fromEntries(
        ([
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
        ] as const).map((kind) => {
          const artifact = artifactFor(kind);
          return [
            kind,
            {
              relativePath: artifact.relativePath!,
              sha256: artifact.sha256,
              bytes: artifact.bytes!,
            },
          ];
        }),
      ),
    };
    const evidenceArtifact = artifactFor("evidence_bundle");
    verifiedArtifacts[
      evidenceArtifact.relativePath!
    ].semanticValidation.metadata = {
      caseId: plannedRun.caseId,
      evidenceBundleDigest,
      mediaContentBindings,
      candidateIds: evidenceBundle.candidates.map(
        (candidate) => candidate.candidateId,
      ),
      shotIds: evidenceBundle.shots.map((shot) => shot.shotId),
      referenceVideoIds: [...plannedRun.materialKeys],
      sourceOutUsByVideoId: { "material-1": 5_000_000 },
    };
    const editPlanArtifact = artifactFor("edit_plan");
    const planProjectionDigest = "1".repeat(64);
    verifiedArtifacts[
      editPlanArtifact.relativePath!
    ].semanticValidation.metadata = {
      planId,
      goal: machineChainConfiguration.goal,
      sourceBindings: {
        "material-1": editorialMaterialSourceBindingDigest(
          "material-1",
          "C:\\fixtures\\material-1.mp4",
        ),
      },
      auditedVideoIds: ["material-1"],
      sourceOutUsByVideoId: { "material-1": 12_500_000 },
      videoIds: ["material-1"],
      inventoryDigest: "f".repeat(64),
      evidenceBundleDigest,
      mediaContentBindings,
      machineChainConfigurationDigest,
      plannerStage: "planner",
      plannerIdentity: plannerExecutionIdentity,
      plannerIdentityDigest:
        plannedRun.plannerIdentityDigest.value,
      plannerSeed: plannedRun.seed,
      plannerPromptDigest: "5".repeat(64),
      plannerInputDigest: "6".repeat(64),
      plannerOutputDigest,
      plannerExecutionDigest: "7".repeat(64),
      plannerServerReportedModel: {
        status: "available",
        source: "response.model",
        model: plannerExecutionIdentity.model,
      },
      plannerUpstreamBindings: {
        evidenceBundleDigestSha256: evidenceBundleDigest,
        inventoryDigestSha256: "f".repeat(64),
        curatorOutputDigestSha256: curatorOutputDigest,
      },
      planRunId: plannedRun.runId,
      embeddedScriptEvaluationDigest: "8".repeat(64),
      embeddedCriticIdentityDigest:
        plannedRun.criticIdentityDigest.value,
      embeddedCriticStage: "critic",
      embeddedCriticExecutionIdentity: criticExecutionIdentity,
      embeddedCriticSeed: plannedRun.seed,
      embeddedCriticPromptDigest: "8".repeat(64),
      embeddedCriticInputDigest: "9".repeat(64),
      embeddedCriticOutputDigest: criticOutputDigest,
      embeddedCriticExecutionDigest: "a".repeat(64),
      embeddedCriticServerReportedModel: {
        status: "available",
        source: "response.model",
        model: criticExecutionIdentity.model,
      },
      embeddedCriticUpstreamBindings: {
        editScriptSha256: "e".repeat(64),
        inventoryDigestSha256: "f".repeat(64),
        plannerOutputDigestSha256: plannerOutputDigest,
      },
      embeddedReviewScriptSha256: "e".repeat(64),
      metricsDigest: "2".repeat(64),
      proxyPlanDigest: "4".repeat(64),
      planProjectionDigest,
      targetDurationUs: machineChainConfiguration.targetDurationUs,
      actualDurationSec: 12.5,
      canvasFps: 30,
      proxyWidth: 1280,
      proxyHeight: 720,
      proxyFps: 30,
      finalWidth: 1920,
      finalHeight: 1080,
      finalFps: 30,
    };
    const scriptSha256 = "e".repeat(64);
    const inventoryDigest = "f".repeat(64);
    const metricsDigest = "2".repeat(64);
    const usefulCandidatesDigest = "3".repeat(64);
    const usefulInventoryArtifact = artifactFor("useful_inventory");
    verifiedArtifacts[
      usefulInventoryArtifact.relativePath!
    ].semanticValidation.metadata = {
      inventoryDigest,
      goal: machineChainConfiguration.goal,
      evidenceBundleDigest,
      mediaContentBindings,
      machineChainConfigurationDigest,
      usefulCandidatesDigest,
      candidateIds: evidenceBundle.candidates.map(
        (candidate) => candidate.candidateId,
      ),
      referenceVideoIds: ["material-1"],
      sourceOutUsByVideoId: { "material-1": 12_500_000 },
      curatorStage: "curator",
      curatorIdentity: curatorExecutionIdentity,
      curatorIdentityDigest:
        plannedRun.curatorIdentityDigest.status === "available"
          ? plannedRun.curatorIdentityDigest.value
          : "",
      curatorSeed: plannedRun.seed,
      curatorPromptDigest: "1".repeat(64),
      curatorInputDigest: "2".repeat(64),
      curatorOutputDigest,
      curatorExecutionDigest: "3".repeat(64),
      curatorServerReportedModel: {
        status: "available",
        source: "response.model",
        model: curatorExecutionIdentity.model,
      },
      curatorUpstreamBindings,
    };
    const editScriptArtifact = artifactFor("edit_script");
    verifiedArtifacts[
      editScriptArtifact.relativePath!
    ].semanticValidation.metadata = {
      planId,
      goal: machineChainConfiguration.goal,
      videoIds: ["material-1"],
      referenceVideoIds: ["material-1"],
      clipIds: ["clip-1"],
      candidateIds: [],
      scriptSha256,
      inventoryDigest,
      evidenceBundleDigest,
      mediaContentBindings,
      metricsDigest,
      usefulCandidatesDigest,
      planProjectionDigest,
      targetDurationUs: machineChainConfiguration.targetDurationUs,
      actualDurationSec: 12.5,
    };
    const scriptEvaluationArtifact = artifactFor("script_evaluation");
    verifiedArtifacts[
      scriptEvaluationArtifact.relativePath!
    ].semanticValidation.metadata = {
      planId,
      scriptSha256,
      inventoryDigest,
      metricsDigest,
      criticIdentity,
      criticIdentityDigest:
        plannedRun.criticIdentityDigest.value,
      criticStage: "critic",
      criticExecutionIdentity,
      criticSeed: plannedRun.seed,
      criticPromptDigest: "8".repeat(64),
      criticInputDigest: "9".repeat(64),
      criticOutputDigest,
      criticExecutionDigest: "a".repeat(64),
      criticServerReportedModel: {
        status: "available",
        source: "response.model",
        model: criticExecutionIdentity.model,
      },
      criticUpstreamBindings: {
        editScriptSha256: scriptSha256,
        inventoryDigestSha256: inventoryDigest,
        plannerOutputDigestSha256: plannerOutputDigest,
      },
      machineChainConfigurationDigest,
      scriptEvaluationDigest: "8".repeat(64),
      referencedClipIds: [],
      referencedCandidateIds: [],
      referencedVideoIds: [],
    };
    const proxyArtifact = artifactFor("proxy");
    const proxyManifestArtifact = artifactFor("proxy_manifest");
    verifiedArtifacts[
      proxyManifestArtifact.relativePath!
    ].semanticValidation.metadata = {
      planId,
      proxyPlanDigest: "4".repeat(64),
      evidenceBundleDigest,
      mediaContentBindings,
      mediaContentDigest: "8".repeat(64),
      renderDigestSha256: "9".repeat(64),
      renderConfigurationSha256: "a".repeat(64),
      renderRendererId: "clipiq-proxy-renderer",
      renderRendererVersion: 11,
      renderSourceIdentities:
        plannedRun.renderSourceIdentities.value,
      machineChainConfigurationDigest,
      proxySha256: proxyArtifact.sha256,
      durationSec: 12.5,
      sizeBytes: proxyArtifact.bytes,
      width: 1280,
      height: 720,
      fps: 30,
      quality: machineChainConfiguration.render.quality,
    };
    for (const kind of ["proxy", "ffprobe"] as const) {
      const artifact = artifactFor(kind);
      verifiedArtifacts[artifact.relativePath!].semanticValidation.metadata = {
        durationSec: 12.5,
        sizeBytes: artifact.bytes,
        width: 1280,
        height: 720,
        fps: 30,
        videoCodec: "h264",
        hasAudio: true,
        ...(kind === "ffprobe"
          ? { ffprobeDocumentDigest: "b".repeat(64) }
          : {}),
      };
    }
    const renderRequestArtifact = artifactFor(
      "render_attestation_request",
    );
    const renderRequestId = machineChainConfiguration.render.requestId;
    const renderRequestDigest = "c".repeat(64);
    verifiedArtifacts[
      renderRequestArtifact.relativePath!
    ].semanticValidation.metadata = {
      planId,
      renderRequestId,
      renderRequestDigest,
      attestationPlanSha256: "4".repeat(64),
      attestationPlanVersion: 1,
      renderRendererId: "clipiq-proxy-renderer",
      renderRendererVersion: 11,
      renderDigestSha256: "9".repeat(64),
      renderConfigurationSha256: "a".repeat(64),
      renderExecutorId:
        machineChainConfiguration.render.executor.executorId,
      machineChainConfigurationDigest,
      renderSourceIdentities:
        plannedRun.renderSourceIdentities.value,
    };
    const renderReceiptArtifact = artifactFor(
      "render_attestation_receipt",
    );
    verifiedArtifacts[
      renderReceiptArtifact.relativePath!
    ].semanticValidation.metadata = {
      renderRequestId,
      renderRequestDigest,
      renderReceiptDigest: "d".repeat(64),
      renderSignerKeyId: "fixture-key",
      renderExecutorId:
        machineChainConfiguration.render.executor.executorId,
      renderTrustStoreDigest,
      proxySha256: proxyArtifact.sha256,
      sizeBytes: proxyArtifact.bytes,
      ffprobeDocumentDigest: "b".repeat(64),
    };
    const humanOperationsArtifact = artifactFor("human_operations");
    verifiedArtifacts[
      humanOperationsArtifact.relativePath!
    ].semanticValidation.metadata = {
      runId: plannedRun.runId,
      caseId: plannedRun.caseId,
      planId,
      proxySha256: proxyArtifact.sha256,
      humanOperationsDigest: "e".repeat(64),
      humanOperationsReviewerId: "reviewer-1",
      humanOperationsEvidenceStatus: "unattested_self_report",
      humanOperationsEventCount: 8,
      humanOperationsStartingEditStateSha256: "2".repeat(64),
      humanOperationsFinalEditStateSha256: "3".repeat(64),
      humanOperationsFinalMediaSha256: "4".repeat(64),
      humanOperationsTotalCount: 8,
      humanEditingTimeSec: 420,
      humanPublishable: true,
    };
    const humanReviewBundleArtifact = artifactFor(
      "human_review_bundle",
    );
    const normalizedDecisionsDigest = "6".repeat(64);
    const humanReviewAssignmentDigest = "7".repeat(64);
    const humanReviewResponseDigest = "8".repeat(64);
    verifiedArtifacts[
      humanReviewBundleArtifact.relativePath!
    ].semanticValidation.metadata = {
      runId: plannedRun.runId,
      caseId: plannedRun.caseId,
      planId,
      humanReviewBundleDigest: humanReviewBundleArtifact.sha256,
      humanReviewTrustStoreDigest,
      humanReviewNormalizedDecisionsDigest:
        normalizedDecisionsDigest,
      humanReviewCount: 1,
      humanReviewCandidateSourceRunId: plannedRun.runId,
      humanReviewCandidateSourcePlanId: planId,
      humanReviewCandidateProxySha256: proxyArtifact.sha256,
      humanReviewCandidateProxyBytes: proxyArtifact.bytes,
      humanReviewCandidateFfprobeDigest: "b".repeat(64),
      humanReviewCandidateRenderConfigurationSha256: "a".repeat(64),
      humanReviewCandidateRenderReceiptDigest: "d".repeat(64),
      humanReviewCandidateRenderTrustStoreDigest:
        renderTrustStoreDigest,
      humanReviewBaselineSourceRunId: "baseline-run-1",
      humanReviewBaselineSourcePlanId: "baseline-plan-1",
      humanReviewBaselineProxySha256: "1".repeat(64),
      humanReviewBaselineProxyBytes: 789,
      humanReviewBaselineFfprobeDigest: "2".repeat(64),
      humanReviewBaselineRenderConfigurationSha256: "3".repeat(64),
      humanReviewBaselineRenderReceiptDigest: "4".repeat(64),
      humanReviewBaselineRenderTrustStoreDigest: "5".repeat(64),
      humanReviewAssignmentIds: ["assignment-1"],
      humanReviewSessionNonces: ["session-nonce-1"],
      humanReviewAssignmentDigests: [humanReviewAssignmentDigest],
      humanReviewResponseDigests: [humanReviewResponseDigest],
    };
    const humanReviewCampaignArtifact = artifactFor(
      "human_review_campaign",
    );
    verifiedArtifacts[
      humanReviewCampaignArtifact.relativePath!
    ].semanticValidation.metadata = {
      runId: plannedRun.runId,
      caseId: plannedRun.caseId,
      planId,
      humanReviewCampaignEvidenceDigest:
        humanReviewCampaignArtifact.sha256,
      humanReviewCampaignId: "campaign-1",
      humanReviewCampaignBatchId: "batch-1",
      humanReviewCampaignTrustStoreDigest:
        humanReviewTrustStoreDigest,
      humanReviewCampaignReviewBundleDigest:
        humanReviewBundleArtifact.sha256,
      humanReviewCampaignFinalLogHeadDigest: "9".repeat(64),
      humanReviewCampaignReviewCount: 1,
      humanReviewCampaignAssignmentIds: ["assignment-1"],
      humanReviewCampaignSessionNonces: ["session-nonce-1"],
      humanReviewCampaignAssignmentDigests: [
        humanReviewAssignmentDigest,
      ],
      humanReviewCampaignResponseDigests: [
        humanReviewResponseDigest,
      ],
      humanReviewCampaignCellCounts: {
        "candidate-a/order-ab": 1,
        "candidate-a/order-ba": 0,
        "candidate-b/order-ab": 0,
        "candidate-b/order-ba": 0,
      },
    };
    const finalChoiceArtifact = artifactFor("final_choice");
    verifiedArtifacts[
      finalChoiceArtifact.relativePath!
    ].semanticValidation.metadata = {
      runId: plannedRun.runId,
      caseId: plannedRun.caseId,
      planId,
      finalChoiceDigest: "f".repeat(64),
      finalChoiceReviewBundleDigest:
        humanReviewBundleArtifact.sha256,
      finalChoiceReviewTrustStoreDigest:
        humanReviewTrustStoreDigest,
      finalChoiceNormalizedDecisionsDigest:
        normalizedDecisionsDigest,
      finalChoiceCandidateProxySha256: proxyArtifact.sha256,
      finalChoiceBaselineProxySha256: "1".repeat(64),
      finalChoiceReviewCount: 1,
      finalChoiceDecisiveReviewCount: 1,
      finalChoiceVoteAgreementRate: 1,
      finalChoiceBlind: true,
      finalChoiceWinner: "candidate",
      finalChoiceFrozenVideoSha256: proxyArtifact.sha256,
    };

    const compatible = inspectEditorialEvaluationCheckpoint(
      prepared.plan.value,
      checkpoint,
      { verifiedArtifacts },
    );
    expect(compatible).toMatchObject({
      compatible: true,
      errors: [],
      completedRunIds: [checkpoint.runs[0].runId],
    });
    expect(compatible.pendingRunIds).toHaveLength(2);
    const driftedMachineConfiguration = structuredClone(verifiedArtifacts);
    driftedMachineConfiguration[
      editPlanArtifact.relativePath!
    ].semanticValidation.metadata!.machineChainConfigurationDigest =
      "0".repeat(64);
    const driftedMachineConfigurationResult =
      inspectEditorialEvaluationCheckpoint(
        prepared.plan.value,
        checkpoint,
        { verifiedArtifacts: driftedMachineConfiguration },
      );
    expect(driftedMachineConfigurationResult.compatible).toBe(false);
    expect(driftedMachineConfigurationResult.errors).toContain(
      `checkpoint ${checkpoint.runs[0].runId} 的机器产物未绑定 RunPlan 冻结的完整机器链配置。`,
    );
    const planWithoutCuratorDigest = structuredClone(prepared.plan.value);
    delete (
      planWithoutCuratorDigest.runs[0] as unknown as Record<string, unknown>
    ).curatorIdentityDigest;
    const completedWithoutCuratorDigest =
      inspectEditorialEvaluationCheckpoint(
        planWithoutCuratorDigest,
        checkpoint,
        { verifiedArtifacts },
      );
    expect(completedWithoutCuratorDigest.compatible).toBe(false);
    expect(completedWithoutCuratorDigest.errors).toEqual(
      expect.arrayContaining([
        expect.stringContaining("curatorIdentityDigest"),
      ]),
    );

    const awaitingArtifactKinds = new Set([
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
    ]);
    const awaitingCheckpoint = structuredClone(checkpoint);
    awaitingCheckpoint.runs[0].status = "awaiting_human_review";
    delete awaitingCheckpoint.runs[0].finishedAt;
    awaitingCheckpoint.runs[0].stageMeasurements = [];
    awaitingCheckpoint.runs[0].artifacts =
      awaitingCheckpoint.runs[0].artifacts.filter(
        (artifact) => awaitingArtifactKinds.has(artifact.kind),
      );
    expect(awaitingCheckpoint.runs[0].artifacts).toHaveLength(10);
    const awaitingResult = inspectEditorialEvaluationCheckpoint(
      prepared.plan.value,
      awaitingCheckpoint,
      { verifiedArtifacts },
    );
    expect(awaitingResult).toMatchObject({
      compatible: true,
      errors: [],
      completedRunIds: [],
    });
    expect(awaitingResult.pendingRunIds).toContain(
      awaitingCheckpoint.runs[0].runId,
    );
    const awaitingWithoutCuratorDigest = inspectEditorialEvaluationCheckpoint(
      planWithoutCuratorDigest,
      awaitingCheckpoint,
      { verifiedArtifacts },
    );
    expect(awaitingWithoutCuratorDigest.compatible).toBe(false);
    expect(awaitingWithoutCuratorDigest.errors).toEqual(
      expect.arrayContaining([
        expect.stringContaining("curatorIdentityDigest"),
      ]),
    );

    // EditPlan carries the declared Planner seed/runId and the trusted render
    // receipt binds the canonical normalized plan digest, so JSON formatting
    // cannot break the chain and it cannot be reassigned to a sibling seed.
    const siblingSeedAwaiting = createEditorialEvaluationCheckpoint(
      prepared.plan.value,
      "2026-07-26T00:01:00.000Z",
    );
    siblingSeedAwaiting.runs[1] = {
      ...structuredClone(awaitingCheckpoint.runs[0]),
      runId: siblingSeedAwaiting.runs[1].runId,
    };
    const siblingSeedAwaitingResult =
      inspectEditorialEvaluationCheckpoint(
        prepared.plan.value,
        siblingSeedAwaiting,
        { verifiedArtifacts },
      );
    expect(siblingSeedAwaitingResult.compatible).toBe(false);
    expect(siblingSeedAwaitingResult.completedRunIds).toEqual([]);
    expect(siblingSeedAwaitingResult.errors).toContain(
      `checkpoint ${siblingSeedAwaiting.runs[1].runId} 的 EditPlan Planner 身份、seed、runId 或输入摘要与 run plan 不一致。`,
    );

    const missingAwaitingArtifact = structuredClone(awaitingCheckpoint);
    missingAwaitingArtifact.runs[0].artifacts =
      missingAwaitingArtifact.runs[0].artifacts.filter(
        (artifact) => artifact.kind !== "ffprobe",
      );
    const missingAwaitingResult = inspectEditorialEvaluationCheckpoint(
      prepared.plan.value,
      missingAwaitingArtifact,
      { verifiedArtifacts },
    );
    expect(missingAwaitingResult.compatible).toBe(false);
    expect(missingAwaitingResult.completedRunIds).toEqual([]);
    expect(missingAwaitingResult.errors).toContain(
      `checkpoint ${checkpoint.runs[0].runId} 等待人工评测但缺少 ffprobe artifact。`,
    );

    const extraHumanArtifact = structuredClone(awaitingCheckpoint);
    extraHumanArtifact.runs[0].artifacts.push(
      structuredClone(humanOperationsArtifact),
    );
    const extraHumanResult = inspectEditorialEvaluationCheckpoint(
      prepared.plan.value,
      extraHumanArtifact,
      { verifiedArtifacts },
    );
    expect(extraHumanResult.compatible).toBe(false);
    expect(extraHumanResult.errors).toContain(
      `checkpoint ${checkpoint.runs[0].runId} 等待人工评测时不能包含 human_operations artifact。`,
    );

    const invalidAwaitingSemantics = structuredClone(verifiedArtifacts);
    invalidAwaitingSemantics[
      proxyArtifact.relativePath!
    ].semanticValidation.validator = "";
    const invalidAwaitingSemanticsResult =
      inspectEditorialEvaluationCheckpoint(
        prepared.plan.value,
        awaitingCheckpoint,
        { verifiedArtifacts: invalidAwaitingSemantics },
      );
    expect(invalidAwaitingSemanticsResult.compatible).toBe(false);
    expect(
      invalidAwaitingSemanticsResult.errors.some((error) =>
        error.includes("实测 bytes/SHA-256/语义校验不匹配")),
    ).toBe(true);

    const driftedAwaitingIdentities = structuredClone(verifiedArtifacts);
    driftedAwaitingIdentities[
      evidenceArtifact.relativePath!
    ].semanticValidation.metadata!.caseId = "another-case";
    driftedAwaitingIdentities[
      editScriptArtifact.relativePath!
    ].semanticValidation.metadata!.planId = "another-plan";
    driftedAwaitingIdentities[
      renderReceiptArtifact.relativePath!
    ].semanticValidation.metadata!.renderTrustStoreDigest = "0".repeat(64);
    const driftedAwaitingResult = inspectEditorialEvaluationCheckpoint(
      prepared.plan.value,
      awaitingCheckpoint,
      { verifiedArtifacts: driftedAwaitingIdentities },
    );
    expect(driftedAwaitingResult.compatible).toBe(false);
    expect(driftedAwaitingResult.errors).toEqual(
      expect.arrayContaining([
        `checkpoint ${checkpoint.runs[0].runId} 的 evidence bundle 未绑定预冻结 case/媒体内容。`,
        `checkpoint ${checkpoint.runs[0].runId} 的 EditPlan/script evaluation planId 不一致。`,
        `checkpoint ${checkpoint.runs[0].runId} 的受信 render receipt 未证明当前代理实物。`,
      ]),
    );

    const driftedPlannerSeed = structuredClone(verifiedArtifacts);
    driftedPlannerSeed[
      editPlanArtifact.relativePath!
    ].semanticValidation.metadata!.plannerSeed = plannedRun.seed + 1;
    const driftedPlannerSeedResult = inspectEditorialEvaluationCheckpoint(
      prepared.plan.value,
      awaitingCheckpoint,
      { verifiedArtifacts: driftedPlannerSeed },
    );
    expect(driftedPlannerSeedResult.compatible).toBe(false);
    expect(driftedPlannerSeedResult.errors).toContain(
      `checkpoint ${checkpoint.runs[0].runId} 的 EditPlan Planner 身份、seed、runId 或输入摘要与 run plan 不一致。`,
    );

    const traceMetadataAttacks: Array<[
      string,
      (artifacts: Record<string, EditorialEvaluationVerifiedArtifact>) =>
        void,
    ]> = [
      ["missing Curator trace", (artifacts) => {
        delete artifacts[usefulInventoryArtifact.relativePath!]
          .semanticValidation.metadata!.curatorExecutionDigest;
      }],
      ["Curator stage", (artifacts) => {
        (
          artifacts[usefulInventoryArtifact.relativePath!]
            .semanticValidation.metadata as Record<string, unknown>
        ).curatorStage = "planner";
      }],
      ["Curator sibling seed", (artifacts) => {
        artifacts[usefulInventoryArtifact.relativePath!]
          .semanticValidation.metadata!.curatorSeed = plannedRun.seed + 1;
      }],
      ["Curator sibling identity", (artifacts) => {
        artifacts[usefulInventoryArtifact.relativePath!]
          .semanticValidation.metadata!.curatorIdentity = {
            ...curatorExecutionIdentity,
            model: "another-curator",
          };
      }],
      ["missing Planner trace", (artifacts) => {
        delete artifacts[editPlanArtifact.relativePath!]
          .semanticValidation.metadata!.plannerExecutionDigest;
      }],
      ["Planner stage", (artifacts) => {
        (
          artifacts[editPlanArtifact.relativePath!]
            .semanticValidation.metadata as Record<string, unknown>
        ).plannerStage = "critic";
      }],
      ["Planner sibling identity", (artifacts) => {
        artifacts[editPlanArtifact.relativePath!]
          .semanticValidation.metadata!.plannerIdentity = {
            ...plannerExecutionIdentity,
            model: "another-planner",
          };
      }],
      ["Curator to Planner broken chain", (artifacts) => {
        artifacts[editPlanArtifact.relativePath!]
          .semanticValidation.metadata!.plannerUpstreamBindings = {
            evidenceBundleDigestSha256: evidenceBundleDigest,
            inventoryDigestSha256: inventoryDigest,
            curatorOutputDigestSha256: "0".repeat(64),
          };
      }],
      ["missing Critic trace", (artifacts) => {
        delete artifacts[scriptEvaluationArtifact.relativePath!]
          .semanticValidation.metadata!.criticExecutionDigest;
      }],
      ["Critic stage", (artifacts) => {
        (
          artifacts[scriptEvaluationArtifact.relativePath!]
            .semanticValidation.metadata as Record<string, unknown>
        ).criticStage = "curator";
      }],
      ["Critic sibling seed", (artifacts) => {
        artifacts[scriptEvaluationArtifact.relativePath!]
          .semanticValidation.metadata!.criticSeed = plannedRun.seed + 1;
      }],
      ["Critic sibling identity", (artifacts) => {
        artifacts[scriptEvaluationArtifact.relativePath!]
          .semanticValidation.metadata!.criticExecutionIdentity = {
            ...criticExecutionIdentity,
            model: "another-critic",
          };
      }],
      ["Planner to Critic broken chain", (artifacts) => {
        artifacts[scriptEvaluationArtifact.relativePath!]
          .semanticValidation.metadata!.criticUpstreamBindings = {
            editScriptSha256: scriptSha256,
            inventoryDigestSha256: inventoryDigest,
            plannerOutputDigestSha256: "0".repeat(64),
          };
      }],
      ["Critic server model unavailable", (artifacts) => {
        artifacts[scriptEvaluationArtifact.relativePath!]
          .semanticValidation.metadata!.criticServerReportedModel = {
            status: "unavailable",
            source: "response.model",
            reason: "response_model_missing",
          };
      }],
    ];
    for (const [attack, mutate] of traceMetadataAttacks) {
      const attacked = structuredClone(verifiedArtifacts);
      mutate(attacked);
      const result = inspectEditorialEvaluationCheckpoint(
        prepared.plan.value,
        awaitingCheckpoint,
        { verifiedArtifacts: attacked },
      );
      expect(result.compatible, attack).toBe(false);
      expect(result.completedRunIds, attack).toEqual([]);
    }

    const driftedEmbeddedCritic = structuredClone(verifiedArtifacts);
    driftedEmbeddedCritic[
      editPlanArtifact.relativePath!
    ].semanticValidation.metadata!.embeddedScriptEvaluationDigest =
      "0".repeat(64);
    const driftedEmbeddedCriticResult =
      inspectEditorialEvaluationCheckpoint(
        prepared.plan.value,
        awaitingCheckpoint,
        { verifiedArtifacts: driftedEmbeddedCritic },
      );
    expect(driftedEmbeddedCriticResult.compatible).toBe(false);
    expect(driftedEmbeddedCriticResult.errors).toContain(
      `checkpoint ${checkpoint.runs[0].runId} 的 EditScript 与 script evaluation 身份不一致。`,
    );

    const prematurelyCompleted = structuredClone(checkpoint);
    prematurelyCompleted.runs[0].artifacts =
      prematurelyCompleted.runs[0].artifacts.filter(
        (artifact) => awaitingArtifactKinds.has(artifact.kind),
      );
    const prematurelyCompletedResult =
      inspectEditorialEvaluationCheckpoint(
        prepared.plan.value,
        prematurelyCompleted,
        { verifiedArtifacts },
      );
    expect(prematurelyCompletedResult.compatible).toBe(false);
    expect(prematurelyCompletedResult.completedRunIds).toEqual([]);
    expect(
      prematurelyCompletedResult.errors.some((error) =>
        error.includes("完成但缺少 human_review_bundle artifact")),
    ).toBe(true);

    const falselyFinishedAwaiting = structuredClone(awaitingCheckpoint);
    falselyFinishedAwaiting.runs[0].finishedAt =
      "2026-07-26T00:00:30.000Z";
    const falselyFinishedAwaitingResult =
      inspectEditorialEvaluationCheckpoint(
        prepared.plan.value,
        falselyFinishedAwaiting,
        { verifiedArtifacts },
      );
    expect(falselyFinishedAwaitingResult.compatible).toBe(false);
    expect(falselyFinishedAwaitingResult.errors).toContain(
      `checkpoint ${checkpoint.runs[0].runId} 等待人工评测时不能包含 finishedAt。`,
    );

    const failedStageAwaiting = structuredClone(awaitingCheckpoint);
    failedStageAwaiting.runs[0].stageMeasurements = [{
      stage: "render",
      status: "failed" as const,
      elapsedMs: 1_000,
      error: {
        code: "render_failed",
        message: "fixture render failed",
      },
      cache: {
        state: "cold",
        hitCount: 0,
        missCount: 1,
      },
    }];
    const failedStageAwaitingResult = inspectEditorialEvaluationCheckpoint(
      prepared.plan.value,
      failedStageAwaiting,
      { verifiedArtifacts },
    );
    expect(failedStageAwaitingResult.compatible).toBe(false);
    expect(failedStageAwaitingResult.completedRunIds).toEqual([]);
    expect(failedStageAwaitingResult.errors).toContain(
      `checkpoint ${checkpoint.runs[0].runId} 等待人工评测但阶段 render 为 failed。`,
    );

    const mismatchedCampaignArtifacts = structuredClone(verifiedArtifacts);
    mismatchedCampaignArtifacts[
      humanReviewCampaignArtifact.relativePath!
    ].semanticValidation.metadata!
      .humanReviewCampaignResponseDigests = ["0".repeat(64)];
    const mismatchedCampaignResult = inspectEditorialEvaluationCheckpoint(
      prepared.plan.value,
      checkpoint,
      { verifiedArtifacts: mismatchedCampaignArtifacts },
    );
    expect(mismatchedCampaignResult.compatible).toBe(false);
    expect(mismatchedCampaignResult.errors).toContain(
      `checkpoint ${checkpoint.runs[0].runId} human review campaign is not bound to the exact trusted bundle and completed run.`,
    );

    const missingCampaignCheckpoint = structuredClone(checkpoint);
    missingCampaignCheckpoint.runs[0].artifacts =
      missingCampaignCheckpoint.runs[0].artifacts.filter(
        (artifact) => artifact.kind !== "human_review_campaign",
      );
    const missingCampaignResult = inspectEditorialEvaluationCheckpoint(
      prepared.plan.value,
      missingCampaignCheckpoint,
      { verifiedArtifacts },
    );
    expect(missingCampaignResult.compatible).toBe(false);
    expect(
      missingCampaignResult.errors.some((error) =>
        error.includes("human_review_campaign")),
    ).toBe(true);

    const mismatchedDecisionArtifacts = structuredClone(verifiedArtifacts);
    mismatchedDecisionArtifacts[
      finalChoiceArtifact.relativePath!
    ].semanticValidation.metadata!.finalChoiceNormalizedDecisionsDigest =
      "0".repeat(64);
    const mismatchedDecisionResult = inspectEditorialEvaluationCheckpoint(
      prepared.plan.value,
      checkpoint,
      { verifiedArtifacts: mismatchedDecisionArtifacts },
    );
    expect(mismatchedDecisionResult.compatible).toBe(false);
    expect(mismatchedDecisionResult.errors).toContain(
      `checkpoint ${checkpoint.runs[0].runId} 的最终选择未绑定当前代理，或不满足 Holdout 盲评要求。`,
    );

    const stableBaselineCheckpoint = structuredClone(checkpoint);
    const secondPlannedRun = prepared.plan.value.runs[1];
    if (
      secondPlannedRun.machineChainConfiguration.status !== "available"
      || secondPlannedRun.machineChainConfigurationDigest.status !== "available"
    ) {
      throw new Error("second run is missing its frozen machine configuration");
    }
    const secondMachineChainConfiguration =
      secondPlannedRun.machineChainConfiguration.value;
    const secondMachineChainConfigurationDigest =
      secondPlannedRun.machineChainConfigurationDigest.value;
    const secondCompletedRun = structuredClone(checkpoint.runs[0]);
    secondCompletedRun.runId = secondPlannedRun.runId;
    secondCompletedRun.artifacts.forEach((artifact, index) => {
      artifact.relativePath = `runs/two/${artifact.kind}.json`;
      artifact.sha256 = (index + 30).toString(16).repeat(64).slice(0, 64);
    });
    stableBaselineCheckpoint.runs[1] = secondCompletedRun;
    const stableBaselineArtifacts = structuredClone(verifiedArtifacts);
    checkpoint.runs[0].artifacts.forEach((sourceArtifact, index) => {
      const targetArtifact = secondCompletedRun.artifacts[index];
      stableBaselineArtifacts[targetArtifact.relativePath!] = {
        ...structuredClone(
          stableBaselineArtifacts[sourceArtifact.relativePath!],
        ),
        sha256: targetArtifact.sha256,
        bytes: targetArtifact.bytes!,
      };
    });
    const secondArtifactFor = (
      kind: Parameters<typeof artifactFor>[0],
    ) => {
      const artifact = secondCompletedRun.artifacts.find(
        (candidate) => candidate.kind === kind,
      );
      if (!artifact?.relativePath || !artifact.bytes) {
        throw new Error(`second fixture ${kind} artifact missing`);
      }
      return artifact;
    };
    const secondMetadataFor = (
      kind: Parameters<typeof artifactFor>[0],
    ) => {
      const artifact = secondArtifactFor(kind);
      const metadata = stableBaselineArtifacts[artifact.relativePath!]
        .semanticValidation.metadata;
      if (!metadata) {
        throw new Error(`second fixture ${kind} metadata missing`);
      }
      return metadata;
    };
    const secondPlanId = secondMachineChainConfiguration.planId;
    const secondRunManifestMetadata = secondMetadataFor("run_manifest");
    secondRunManifestMetadata.runId = secondPlannedRun.runId;
    secondRunManifestMetadata.caseId = secondPlannedRun.caseId;
    secondRunManifestMetadata.materialKeys = [...secondPlannedRun.materialKeys];
    secondRunManifestMetadata.planId = secondPlanId;
    secondRunManifestMetadata.artifacts = Object.fromEntries(
      secondCompletedRun.artifacts
        .filter((artifact) => artifact.kind !== "run_manifest")
        .map((artifact) => [
          artifact.kind,
          {
            relativePath: artifact.relativePath!,
            sha256: artifact.sha256,
            bytes: artifact.bytes!,
          },
        ]),
    );
    for (const kind of [
      "edit_plan",
      "edit_script",
      "script_evaluation",
      "proxy_manifest",
      "render_attestation_request",
      "human_operations",
      "human_review_bundle",
      "human_review_campaign",
      "final_choice",
    ] as const) {
      secondMetadataFor(kind).planId = secondPlanId;
    }
    for (const kind of [
      "useful_inventory",
      "edit_plan",
      "script_evaluation",
      "proxy_manifest",
      "render_attestation_request",
    ] as const) {
      secondMetadataFor(kind).machineChainConfigurationDigest =
        secondMachineChainConfigurationDigest;
    }
    Object.assign(secondMetadataFor("edit_plan"), {
      plannerSeed: secondPlannedRun.seed,
      plannerInputDigest: "7".repeat(64),
      embeddedCriticSeed: secondPlannedRun.seed,
      planRunId: secondPlannedRun.runId,
      embeddedScriptEvaluationDigest: "9".repeat(64),
    });
    Object.assign(secondMetadataFor("useful_inventory"), {
      curatorSeed: secondPlannedRun.seed,
    });
    Object.assign(secondMetadataFor("script_evaluation"), {
      criticSeed: secondPlannedRun.seed,
      scriptEvaluationDigest: "9".repeat(64),
    });
    const secondProxyArtifact = secondArtifactFor("proxy");
    secondMetadataFor("proxy_manifest").proxySha256 =
      secondProxyArtifact.sha256;
    const secondRenderRequestId =
      secondMachineChainConfiguration.render.requestId;
    const secondRenderRequestDigest = "0".repeat(64);
    const secondRenderReceiptDigest = "5".repeat(64);
    Object.assign(secondMetadataFor("render_attestation_request"), {
      renderRequestId: secondRenderRequestId,
      renderRequestDigest: secondRenderRequestDigest,
      renderExecutorId:
        secondMachineChainConfiguration.render.executor.executorId,
      attestationPlanSha256:
        secondMetadataFor("edit_plan").proxyPlanDigest,
    });
    Object.assign(secondMetadataFor("render_attestation_receipt"), {
      renderRequestId: secondRenderRequestId,
      renderRequestDigest: secondRenderRequestDigest,
      renderReceiptDigest: secondRenderReceiptDigest,
      proxySha256: secondProxyArtifact.sha256,
    });
    Object.assign(secondMetadataFor("human_operations"), {
      runId: secondPlannedRun.runId,
      caseId: secondPlannedRun.caseId,
      proxySha256: secondProxyArtifact.sha256,
    });
    const secondHumanReviewBundleArtifact = secondArtifactFor(
      "human_review_bundle",
    );
    Object.assign(secondMetadataFor("human_review_bundle"), {
      runId: secondPlannedRun.runId,
      caseId: secondPlannedRun.caseId,
      humanReviewBundleDigest: secondHumanReviewBundleArtifact.sha256,
      humanReviewCandidateSourceRunId: secondPlannedRun.runId,
      humanReviewCandidateSourcePlanId: secondPlanId,
      humanReviewCandidateProxySha256: secondProxyArtifact.sha256,
      humanReviewCandidateRenderReceiptDigest: secondRenderReceiptDigest,
      humanReviewAssignmentIds: ["assignment-2"],
      humanReviewSessionNonces: ["session-nonce-2"],
      humanReviewAssignmentDigests: ["a".repeat(64)],
      humanReviewResponseDigests: ["b".repeat(64)],
    });
    const secondHumanReviewCampaignArtifact = secondArtifactFor(
      "human_review_campaign",
    );
    Object.assign(secondMetadataFor("human_review_campaign"), {
      runId: secondPlannedRun.runId,
      caseId: secondPlannedRun.caseId,
      humanReviewCampaignEvidenceDigest:
        secondHumanReviewCampaignArtifact.sha256,
      humanReviewCampaignId: "campaign-2",
      humanReviewCampaignBatchId: "batch-2",
      humanReviewCampaignReviewBundleDigest:
        secondHumanReviewBundleArtifact.sha256,
      humanReviewCampaignFinalLogHeadDigest: "c".repeat(64),
      humanReviewCampaignAssignmentIds: ["assignment-2"],
      humanReviewCampaignSessionNonces: ["session-nonce-2"],
      humanReviewCampaignAssignmentDigests: ["a".repeat(64)],
      humanReviewCampaignResponseDigests: ["b".repeat(64)],
    });
    Object.assign(secondMetadataFor("final_choice"), {
      runId: secondPlannedRun.runId,
      caseId: secondPlannedRun.caseId,
      finalChoiceReviewBundleDigest:
        secondHumanReviewBundleArtifact.sha256,
      finalChoiceCandidateProxySha256: secondProxyArtifact.sha256,
      finalChoiceFrozenVideoSha256: secondProxyArtifact.sha256,
    });

    const stableBaselineResult = inspectEditorialEvaluationCheckpoint(
      prepared.plan.value,
      stableBaselineCheckpoint,
      { verifiedArtifacts: stableBaselineArtifacts },
    );
    expect(stableBaselineResult).toMatchObject({
      compatible: true,
      errors: [],
      completedRunIds: [
        stableBaselineCheckpoint.runs[0].runId,
        stableBaselineCheckpoint.runs[1].runId,
      ].sort(),
    });
    expect(stableBaselineResult.pendingRunIds).toHaveLength(1);

    const driftingBaselineFields = [
      ["humanReviewBaselineSourceRunId", "baseline-run-2"],
      ["humanReviewBaselineSourcePlanId", "baseline-plan-2"],
      ["humanReviewBaselineRenderReceiptDigest", "9".repeat(64)],
      ["humanReviewBaselineRenderTrustStoreDigest", "a".repeat(64)],
    ] as const;
    for (const [field, changedValue] of driftingBaselineFields) {
      const driftingBaselineArtifacts =
        structuredClone(stableBaselineArtifacts);
      const secondBundlePath = secondHumanReviewBundleArtifact.relativePath!;
      const secondBundleMetadata = driftingBaselineArtifacts[
        secondBundlePath
      ].semanticValidation.metadata as Record<string, unknown>;
      secondBundleMetadata[field] = changedValue;
      const driftingBaselineResult = inspectEditorialEvaluationCheckpoint(
        prepared.plan.value,
        stableBaselineCheckpoint,
        { verifiedArtifacts: driftingBaselineArtifacts },
      );
      expect(driftingBaselineResult.compatible, field).toBe(false);
      expect(driftingBaselineResult.errors, field).toContain(
        `checkpoint ${secondPlannedRun.runId} 的 baseline 不是该 case 跨 seed 冻结的同一实物。`,
      );
    }

    const holdoutPlan = structuredClone(prepared.plan.value);
    holdoutPlan.runs[0].split = "holdout";
    const insufficientHoldoutReview =
      inspectEditorialEvaluationCheckpoint(
        holdoutPlan,
        checkpoint,
        { verifiedArtifacts },
      );
    expect(insufficientHoldoutReview.compatible).toBe(false);
    expect(insufficientHoldoutReview.errors).toEqual(
      expect.arrayContaining([
        expect.stringMatching(/RunPlan.*runId|RunPlan\.planDigest/),
      ]),
    );

    const mismatchedArtifacts = structuredClone(verifiedArtifacts);
    mismatchedArtifacts[
      artifactFor("script_evaluation").relativePath!
    ].semanticValidation.metadata = { planId: "another-plan" };
    mismatchedArtifacts[
      artifactFor("ffprobe").relativePath!
    ].semanticValidation.metadata = {
      durationSec: 20,
      sizeBytes: artifactFor("proxy").bytes,
    };
    mismatchedArtifacts[
      artifactFor("edit_plan").relativePath!
    ].semanticValidation.metadata!.sourceBindings = {
      "material-1": "0".repeat(64),
    };
    mismatchedArtifacts[
      artifactFor("edit_script").relativePath!
    ].semanticValidation.metadata!.planProjectionDigest = "3".repeat(64);
    const mismatchedResult = inspectEditorialEvaluationCheckpoint(
      prepared.plan.value,
      checkpoint,
      { verifiedArtifacts: mismatchedArtifacts },
    );
    expect(mismatchedResult.compatible).toBe(false);
    expect(mismatchedResult.errors).toEqual(expect.arrayContaining([
      expect.stringContaining("planId 不一致"),
      expect.stringContaining("proxy 与 ffprobe artifact 不对应"),
      expect.stringContaining("EditPlan 未绑定当前 case 素材实物"),
      expect.stringContaining("EditScript 与 EditPlan 素材不一致"),
    ]));

    const mismatchedPerformance = structuredClone(checkpoint);
    mismatchedPerformance.runs[0].stageMeasurements.find(
      (measurement) => measurement.stage === "render",
    )!.outputBytes = 5_000_000;
    const mismatchedPerformanceResult = inspectEditorialEvaluationCheckpoint(
      prepared.plan.value,
      mismatchedPerformance,
      { verifiedArtifacts },
    );
    expect(mismatchedPerformanceResult.compatible).toBe(false);
    expect(mismatchedPerformanceResult.errors).toEqual(expect.arrayContaining([
      expect.stringContaining("编译/渲染/导出指标与实物 artifact 不一致"),
    ]));

    const tampered = structuredClone(checkpoint);
    tampered.planDigest = "0".repeat(64);
    tampered.runs[0].artifacts[0].sha256 = "not-a-sha";
    const rejected = inspectEditorialEvaluationCheckpoint(
      prepared.plan.value,
      tampered,
      { verifiedArtifacts },
    );
    expect(rejected.compatible).toBe(false);
    expect(rejected.completedRunIds).toEqual([]);
    expect(rejected.pendingRunIds).toHaveLength(3);
    expect(rejected.errors).toEqual(expect.arrayContaining([
      expect.stringContaining("planDigest"),
      expect.stringContaining("SHA-256"),
    ]));

    const metadataOnly = inspectEditorialEvaluationCheckpoint(
      prepared.plan.value,
      checkpoint,
    );
    expect(metadataOnly.compatible).toBe(false);
    expect(metadataOnly.errors).toEqual(expect.arrayContaining([
      expect.stringContaining("未经实物校验"),
    ]));

    const hashOnlyArtifacts = structuredClone(verifiedArtifacts);
    delete (hashOnlyArtifacts[
      checkpoint.runs[0].artifacts[0].relativePath as string
    ] as Partial<
      (typeof hashOnlyArtifacts)[string]
    >).semanticValidation;
    const hashOnlyResult = inspectEditorialEvaluationCheckpoint(
      prepared.plan.value,
      checkpoint,
      { verifiedArtifacts: hashOnlyArtifacts as typeof verifiedArtifacts },
    );
    expect(hashOnlyResult.compatible).toBe(false);
    expect(hashOnlyResult.errors).toEqual(expect.arrayContaining([
      expect.stringContaining("语义校验"),
    ]));

    const contradictoryCompletion = structuredClone(checkpoint);
    contradictoryCompletion.runs[0].failure = {
      code: "PROCESS_FAILED",
      message: "fixture failure",
    };
    contradictoryCompletion.runs[0].stageMeasurements[0].process = {
      exitCode: 1,
      signal: "SIGKILL",
    };
    contradictoryCompletion.runs[0].stageMeasurements[0].error = {
      code: "READ_FAILED",
      message: "fixture error",
    };
    contradictoryCompletion.runs[0].stageMeasurements[0].cache = {
      state: "cold",
    };
    const contradictoryResult = inspectEditorialEvaluationCheckpoint(
      prepared.plan.value,
      contradictoryCompletion,
      { verifiedArtifacts },
    );
    expect(contradictoryResult.compatible).toBe(false);
    expect(contradictoryResult.completedRunIds).toEqual([]);
    expect(contradictoryResult.errors).toEqual(expect.arrayContaining([
      expect.stringContaining("完成态不能包含 failure"),
      expect.stringContaining("失败进程结果"),
      expect.stringContaining("完成态不能包含 error"),
      expect.stringContaining("cache.state 与计划不一致"),
    ]));

    const missingBaselineMetrics = structuredClone(checkpoint);
    delete missingBaselineMetrics.runs[0].stageMeasurements[0].inputBytes;
    delete missingBaselineMetrics.runs[0].stageMeasurements[1].resources
      ?.peakTemporaryBytes;
    missingBaselineMetrics.runs[0].finishedAt = "2026-07-26T00:02:00.000Z";
    const missingMetricsResult = inspectEditorialEvaluationCheckpoint(
      prepared.plan.value,
      missingBaselineMetrics,
      { verifiedArtifacts },
    );
    expect(missingMetricsResult.compatible).toBe(false);
    expect(missingMetricsResult.errors).toEqual(expect.arrayContaining([
      expect.stringContaining("缺少正数 inputBytes"),
      expect.stringContaining("peakTemporaryBytes"),
      expect.stringContaining("wall time 与阶段耗时总和不一致"),
    ]));

    const fakeCompletion = structuredClone(checkpoint);
    fakeCompletion.updatedAt = "not-a-date";
    fakeCompletion.runs[0].stageMeasurements = EDITORIAL_EVALUATION_STAGES.map(
      (stage) => ({ stage, status: "unavailable" as const }),
    );
    (
      fakeCompletion.runs[0].stageMeasurements[0] as unknown as
        Record<string, unknown>
    ).peakRSSBytes = 123;
    fakeCompletion.runs[0].artifacts[0].relativePath =
      String.raw`\\server\share\plan.json`;
    const fakeResult = inspectEditorialEvaluationCheckpoint(
      prepared.plan.value,
      fakeCompletion,
      { verifiedArtifacts },
    );
    expect(fakeResult.compatible).toBe(false);
    expect(fakeResult.completedRunIds).toEqual([]);
    expect(fakeResult.errors).toEqual(expect.arrayContaining([
      expect.stringContaining("updatedAt"),
      expect.stringContaining("relativePath"),
      expect.stringContaining("阶段"),
      expect.stringContaining("未知字段：peakRSSBytes"),
    ]));

    const invalidStateMachine = structuredClone(checkpoint);
    invalidStateMachine.updatedAt = "2026-07-25T23:59:59.000Z";
    invalidStateMachine.runs[1].attempt = 99;
    invalidStateMachine.runs[1].failure = {
      code: "SHOULD_NOT_EXIST",
      message: "planned run failure",
    };
    invalidStateMachine.runs[1].stageMeasurements = [{
      stage: "read",
      status: "failed",
      elapsedMs: 1,
    }];
    invalidStateMachine.runs[2] = {
      ...invalidStateMachine.runs[2],
      status: "failed",
      attempt: 0,
      startedAt: "2026-07-26T00:00:00.000Z",
      finishedAt: "2026-07-26T00:00:01.000Z",
    };
    const invalidStateResult = inspectEditorialEvaluationCheckpoint(
      prepared.plan.value,
      invalidStateMachine,
      { verifiedArtifacts },
    );
    expect(invalidStateResult.compatible).toBe(false);
    expect(invalidStateResult.errors).toEqual(expect.arrayContaining([
      expect.stringContaining("planned 状态的 attempt 必须为 0"),
      expect.stringContaining("仅 failed/cancelled 状态可包含 failure"),
      expect.stringContaining("planned 状态不能包含阶段记录"),
      expect.stringContaining("failed 状态缺少 failure"),
      expect.stringContaining("failed 状态缺少 failed 阶段"),
      expect.stringContaining("updatedAt 早于 run 的最新时间"),
    ]));
  });

  it("自定义 seeds 去重并拒绝超出 uint32 的值", () => {
    const deduplicated = prepareEditorialEvaluation(editorialCases(), dataset(), {
      seeds: [7, 7, 9],
    });
    expect(deduplicated.plan.status).toBe("available");
    if (deduplicated.plan.status !== "available") throw new Error("missing plan");
    expect(deduplicated.plan.value.seeds).toEqual([7, 9]);
    expect(deduplicated.plan.value.runCount).toBe(2);

    const invalid = prepareEditorialEvaluation(editorialCases(), dataset(), {
      seeds: [0x1_0000_0000],
    });
    expect(invalid.validation.valid).toBe(false);
    expect(invalid.validation.selectionErrors[0]).toContain("4294967295");
    expect(invalid.plan.status).toBe("unavailable");
  });
});
