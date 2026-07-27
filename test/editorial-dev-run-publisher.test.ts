import {
  createHash,
  generateKeyPairSync,
} from "node:crypto";
import { execFile } from "node:child_process";
import {
  mkdirSync,
  promises as fs,
  readdirSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import type {
  EditorialDevExecutorInput,
  EditorialDevMachineChainResult,
} from "../electron/editorial/editorial-dev-executor";
import {
  captureEditorialDevArtifactRootIdentity,
  createEditorialDevArtifactRootIdentity,
  executeAndPublishEditorialDevRun,
  EditorialDevRunPublisherError,
  type EditorialDevArtifactRelativePaths,
  type EditorialDevArtifactRootIdentity,
  type EditorialDevExecuteAndPublishInput,
} from "../electron/editorial/editorial-dev-run-publisher";
import {
  digestEditorialCases,
  type EditorialCase,
} from "../electron/editorial/editorial-cases";
import {
  digestEditorialEvidenceBundle,
} from "../electron/editorial/editorial-evidence-bundle";
import {
  EDITORIAL_EVALUATION_PLAN_VERSION,
  EDITORIAL_EVALUATION_RUNNER_VERSION,
  EDITORIAL_EVALUATION_STAGES,
  editorialEvaluationRunId,
  editorialMaterialSourceBindingDigest,
  type EditorialEvaluationRunPlan,
} from "../electron/editorial/editorial-evaluation-runner";
import {
  digestEditorialDevMachineConfiguration,
  type EditorialEvaluationMachineChainConfiguration,
} from "../electron/editorial/editorial-dev-machine-contract";
import {
  canonicalRenderAttestationJson,
  createRenderAttestationRequest,
  signRenderAttestationReceipt,
} from "../electron/editorial/render-attestation";
import {
  createEditScriptCriticExecutionIdentity,
} from "../electron/editing/edit-script-reviewer";
import {
  digestProxyFfprobeDocument,
  PROXY_RENDERER_ID,
  PROXY_RENDERER_VERSION,
} from "../electron/editing/proxy-renderer";

const executorMock = vi.hoisted(() => vi.fn());

vi.mock(
  "../electron/editorial/editorial-dev-executor",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("../electron/editorial/editorial-dev-executor")
    >()),
    executeEditorialDevMachineChain: executorMock,
  }),
);

const execFileAsync = promisify(execFile);
const moduleRequire = createRequire(import.meta.url);
const ffmpegPath = (
  moduleRequire("@ffmpeg-installer/ffmpeg") as { path: string }
).path;
const ffprobePath = (
  moduleRequire("ffprobe-static") as { path: string }
).path;

function sha256(value: Buffer | string): string {
  return createHash("sha256").update(value).digest("hex");
}

function refreshRunPlanDigest(
  plan: EditorialEvaluationRunPlan,
): EditorialEvaluationRunPlan {
  const {
    planDigest: _planDigest,
    runCount: _runCount,
    ...stablePlan
  } = plan;
  plan.planDigest = digestEditorialCases({
    ...stablePlan,
    completionEligibility:
      plan.completionEligibility.status === "available"
        ? {
          status: "available",
          value: plan.completionEligibility.value,
        }
        : { status: "unavailable" },
  });
  return plan;
}

function artifactPaths(
  runId: string,
  root = `runs/${runId}`,
): EditorialDevArtifactRelativePaths {
  return {
    evidence_bundle: `${root}/evidence_bundle.json`,
    useful_inventory: `${root}/useful_inventory.json`,
    edit_plan: `${root}/edit_plan.json`,
    edit_script: `${root}/edit_script.json`,
    script_evaluation: `${root}/script_evaluation.json`,
    proxy: `${root}/proxy.mp4`,
    proxy_manifest: `${root}/proxy_manifest.json`,
    ffprobe: `${root}/ffprobe.json`,
    render_attestation_request:
      `${root}/render_attestation_request.json`,
    render_attestation_receipt:
      `${root}/render_attestation_receipt.json`,
  };
}

async function fileIdentity(filePath: string): Promise<{
  sha256: string;
  bytes: number;
}> {
  const value = await fs.readFile(filePath);
  return { sha256: sha256(value), bytes: value.length };
}

describe("Editorial Dev run publisher", () => {
  // These unit tests deliberately replace the statically imported executor
  // with a compromised in-process mock so they can attack the filesystem
  // publication boundary in isolation. They are not a formal machine-chain
  // success fixture; the real-executor success path is covered by the
  // integration test.
  let mediaFixtureRoot = "";
  let mediaFixturePath = "";
  let mediaFixtureFfprobe: unknown;
  let artifactRoot = "";
  let proxyPath = "";
  let result: EditorialDevMachineChainResult;
  let executorInput: EditorialDevExecutorInput;
  let evaluationPlan: EditorialEvaluationRunPlan;
  let trustedPublicKeyPem = "";
  let trustedExecutorIdentity: {
    executorId: string;
    executorVersion: string;
    buildSha256: string;
    configurationSha256: string;
  };
  let runId = "dev-run-publish-1";
  const startedAt = "2026-07-26T00:00:00.000Z";
  const updatedAt = "2026-07-26T00:00:03.000Z";
  let evaluationPlanDigest = "";

  beforeAll(async () => {
    mediaFixtureRoot = await fs.mkdtemp(
      path.join(os.tmpdir(), "clipiq-publisher-media-"),
    );
    mediaFixturePath = path.join(mediaFixtureRoot, "fixture.mp4");
    await execFileAsync(ffmpegPath, [
      "-y",
      "-f", "lavfi",
      "-i", "color=c=blue:s=64x64:r=25",
      "-f", "lavfi",
      "-i", "sine=frequency=1000:sample_rate=48000",
      "-t", "0.6",
      "-c:v", "libx264",
      "-pix_fmt", "yuv420p",
      "-c:a", "aac",
      mediaFixturePath,
    ], { windowsHide: true });
    const probe = await execFileAsync(ffprobePath, [
      "-v", "error",
      "-show_streams",
      "-show_format",
      "-of", "json",
      mediaFixturePath,
    ], { windowsHide: true });
    mediaFixtureFfprobe = JSON.parse(probe.stdout);
  }, 30_000);

  afterAll(async () => {
    if (mediaFixtureRoot) {
      await fs.rm(mediaFixtureRoot, { recursive: true, force: true });
    }
  });

  beforeEach(async () => {
    artifactRoot = await fs.mkdtemp(
      path.join(os.tmpdir(), "clipiq-dev-publisher-"),
    );
    proxyPath = path.join(artifactRoot, "source-proxy.mp4");
    await fs.copyFile(mediaFixturePath, proxyPath);
    const proxyBytes = await fs.readFile(proxyPath);
    const ffprobeDocument = structuredClone(mediaFixtureFfprobe);
    const ffprobeDigestSha256 =
      digestProxyFfprobeDocument(ffprobeDocument);
    const plan = {
      planId: "plan-publish-1",
      planVersion: 1,
      planSha256: "1".repeat(64),
    };
    const render = {
      rendererId: PROXY_RENDERER_ID,
      rendererVersion: PROXY_RENDERER_VERSION,
      renderDigestSha256: "2".repeat(64),
      configurationSha256: "3".repeat(64),
    };
    const materialKey = "source-a";
    const sources = [{
      sourceId: materialKey,
      mediaSha256: sha256(proxyBytes),
      bytes: proxyBytes.length,
      ffprobeDigestSha256,
    }];
    const executor = {
      executorId: "publisher-fixture-executor",
      executorVersion: "fixture-v1",
      buildSha256: "6".repeat(64),
      configurationSha256: "7".repeat(64),
    };
    const request = createRenderAttestationRequest({
      requestId: "publisher-render-request-1",
      requestedAt: startedAt,
      executor,
      inputs: { plan, render, sources },
    });
    const keys = generateKeyPairSync("ed25519");
    trustedPublicKeyPem = keys.publicKey.export({
      type: "spki",
      format: "pem",
    }).toString();
    trustedExecutorIdentity = executor;
    const renderTrustStoreDigest = sha256(
      canonicalRenderAttestationJson({
        version: 1,
        keys: [{
          keyId: "publisher-key-v1",
          executor,
          publicKeyPem: trustedPublicKeyPem,
        }],
      }),
    );
    const plannerModel = {
      provider: "fixture-planner-provider",
      model: "fixture-planner-model",
      revision: "fixture-planner-revision",
    };
    const curatorModel = {
      provider: "fixture-curator-provider",
      model: "fixture-curator-model",
      revision: "fixture-curator-revision",
    };
    const criticIdentity = createEditScriptCriticExecutionIdentity({
      provider: "fixture-critic-provider",
      model: "fixture-critic-model",
      revision: "fixture-critic-revision",
    });
    const output = {
      mediaSha256: sha256(proxyBytes),
      bytes: proxyBytes.length,
      ffprobeDigestSha256,
    };
    const receipt = signRenderAttestationReceipt({
      request,
      output,
      startedAt: "2026-07-26T00:00:01.000Z",
      completedAt: "2026-07-26T00:00:02.000Z",
      keyId: "publisher-key-v1",
      privateKey: keys.privateKey,
    });
    const proxyManifest = {
      version: 1 as const,
      planId: plan.planId,
      planVersion: plan.planVersion,
      planDigest: plan.planSha256,
      renderDigest: render.renderDigestSha256,
      rendererId: PROXY_RENDERER_ID,
      rendererVersion: PROXY_RENDERER_VERSION,
      renderConfigurationSha256: render.configurationSha256,
      renderSourceIdentities: sources,
      outputPath: proxyPath,
      outputSha256: output.mediaSha256,
      outputBytes: output.bytes,
      durationUs: 600_000,
      width: 64,
      height: 64,
      fps: 25,
      subtitleMode: "none" as const,
      quality: "proxy" as const,
      cacheHits: 0,
      renderedSegments: 1,
      createdAt: Date.parse("2026-07-26T00:00:02.000Z"),
    };
    result = {
      schemaVersion: "clipiq.editorial-dev-machine-chain/v1",
      runId,
      caseId: "case-publish-1",
      split: "dev",
      seed: 7,
      status: "awaiting_human_review",
      completed: false,
      humanReviewRequired: true,
      planner: {
        ...plannerModel,
        promptDigestSha256: "8".repeat(64),
        inputDigestSha256: "9".repeat(64),
      },
      critic: {
        identity: criticIdentity,
        inputDigestSha256: "d".repeat(64),
        independentFromPlanner: true,
      },
      render: {
        requestDigestSha256: request.requestDigestSha256,
        receiptDigestSha256: receipt.receiptDigestSha256,
        signerKeyId: receipt.signature.keyId,
        trustStoreDigestSha256: renderTrustStoreDigest,
      },
      candidates: [],
      artifacts: {
        evidence_bundle: {
          schemaVersion: "fixture-evidence/v1",
          caseId: "case-publish-1",
          evidence: [],
        } as never,
        useful_inventory: {
          schemaVersion: "fixture-inventory/v1",
          digest: "e".repeat(64),
          assessments: [],
        } as never,
        edit_plan: {
          id: plan.planId,
          version: plan.planVersion,
          status: "validated",
        } as never,
        edit_script: {
          schemaVersion: "fixture-edit-script/v1",
          planId: plan.planId,
          sha256: "f".repeat(64),
        } as never,
        script_evaluation: {
          schemaVersion: "fixture-script-review/v1",
          planId: plan.planId,
          verdict: "pass",
        } as never,
        proxy: {
          outputPath: proxyPath,
          sha256: output.mediaSha256,
          bytes: output.bytes,
        },
        proxy_manifest: proxyManifest,
        ffprobe: {
          document: ffprobeDocument,
          documentDigestSha256: ffprobeDigestSha256,
        },
        render_attestation_request: request,
        render_attestation_receipt: receipt,
      },
    } as unknown as EditorialDevMachineChainResult;

    const editorialCase = {
      id: result.caseId,
      split: "dev",
      eventKey: "publisher-event",
      materialKeys: [materialKey],
      ranges: [],
      mustKeepRangeIds: [],
      suggestedDeleteRangeIds: [],
      storyBeats: [],
      techniques: { available: [], unavailable: [] },
      setupPayoffPairs: [],
      reversals: [],
      brollPairs: [],
      cutPoints: [],
      musicWindows: [],
      humanReference: {
        summary: "publisher fixture",
        notes: [],
        frameAccurateReplicationRequired: false,
      },
    } as EditorialCase;
    const expectedCaseDigestSha256 = digestEditorialCases(editorialCase);
    const evidenceBundle = result.artifacts.evidence_bundle;
    const expectedEvidenceBundleDigestSha256 =
      digestEditorialEvidenceBundle(evidenceBundle);
    const expectedMaterialContentBindings = {
      [materialKey]: sources[0].mediaSha256,
    };
    const expectedMediaSourceBindings = {
      [materialKey]: editorialMaterialSourceBindingDigest(
        materialKey,
        proxyPath,
      ),
    };
    const mediaSources = {
      [materialKey]: {
        sourcePath: proxyPath,
        mediaSha256: sources[0].mediaSha256,
        bytes: sources[0].bytes,
        durationUs: 600_000,
        ffprobeDigestSha256,
      },
    };
    executorInput = {
      runId,
      seed: result.seed,
      case: editorialCase,
      expectedCaseDigestSha256,
      datasetId: "publisher-dataset",
      evidenceBundle,
      expectedEvidenceBundleDigestSha256,
      expectedMaterialContentBindings,
      expectedMediaSourceBindings,
      mediaSources,
      goal: "publisher fixture",
      targetDurationUs: 600_000,
      canvas: { width: 64, height: 64, fps: 25 },
      planId: plan.planId,
      sessionId: "publisher-session",
      generatedAt: 1_700_000_000_000,
      curatorAssessedAt: 1_700_000_000_001,
      criticCreatedAt: 1_700_000_000_002,
      curatorModel,
      plannerModel,
      criticIdentity,
      render: {
        quality: "proxy",
        subtitleMode: "none",
        requestId: request.requestId,
        requestedAt: request.requestedAt,
        executor,
        trustedPublicKeys: [{
          keyId: "publisher-key-v1",
          executor,
          publicKey: trustedPublicKeyPem,
        }],
        trustStoreDigestSha256: renderTrustStoreDigest,
      },
      jsonAdapter: {
        async generateJson() {
          throw new Error("mock executor must intercept JSON generation");
        },
      },
      renderer: {
        async preflight() {
          throw new Error("mock executor must intercept preflight");
        },
        async render() {
          throw new Error("mock executor must intercept render");
        },
      },
    };
    const machineChainConfiguration = {
      version: 1 as const,
      planId: executorInput.planId,
      sessionId: executorInput.sessionId,
      generatedAt: executorInput.generatedAt,
      curatorAssessedAt: executorInput.curatorAssessedAt,
      criticCreatedAt: executorInput.criticCreatedAt,
      goal: executorInput.goal,
      targetDurationUs: executorInput.targetDurationUs,
      canvas: structuredClone(executorInput.canvas),
      minimumUsefulContentRecall: 0.85,
      methodologyIds: [],
      sampling: { temperature: 0 },
      render: {
        quality: "proxy" as const,
        subtitleMode: "none" as const,
        requestId: executorInput.render.requestId,
        requestedAt: executorInput.render.requestedAt,
        executor: structuredClone(executorInput.render.executor),
      },
    };
    const runEntry = {
      runId,
      ordinal: 0,
      caseId: editorialCase.id,
      split: "dev" as const,
      eventKey: editorialCase.eventKey,
      seed: result.seed,
      materialKeys: [...editorialCase.materialKeys],
      caseDigest: expectedCaseDigestSha256,
      materialManifestDigest: "1".repeat(64),
      mediaContentDigest: {
        status: "available" as const,
        value: digestEditorialCases([{
          materialKey,
          sha256: sources[0].mediaSha256,
        }]),
      },
      mediaContentBindings: {
        status: "available" as const,
        value: expectedMaterialContentBindings,
      },
      renderSourceIdentities: {
        status: "available" as const,
        value: {
          [materialKey]: {
            mediaSha256: sources[0].mediaSha256,
            bytes: sources[0].bytes,
            ffprobeDigestSha256,
          },
        },
      },
      mediaProbeDigest: {
        status: "available" as const,
        value: "2".repeat(64),
      },
      mediaSourceBindings: {
        status: "available" as const,
        value: expectedMediaSourceBindings,
      },
      mediaDurationsUs: {
        status: "available" as const,
        value: { [materialKey]: 600_000 },
      },
      mediaWorkload: {
        status: "available" as const,
        value: {
          totalBytes: sources[0].bytes,
          totalDurationSec: 0.6,
          estimatedSourceFrames: 15,
        },
      },
      cacheState: {
        status: "available" as const,
        value: "cold" as const,
      },
      machineChainConfiguration: {
        status: "available" as const,
        value: machineChainConfiguration,
      },
      machineChainConfigurationDigest: {
        status: "available" as const,
        value: digestEditorialDevMachineConfiguration(
          machineChainConfiguration,
        ),
      },
      evidenceBundleDigest: {
        status: "available" as const,
        value: expectedEvidenceBundleDigestSha256,
      },
      plannerIdentityDigest: {
        status: "available" as const,
        value: digestEditorialCases(plannerModel),
      },
      curatorIdentityDigest: {
        status: "available" as const,
        value: digestEditorialCases(curatorModel),
      },
      criticIdentityDigest: {
        status: "available" as const,
        value: criticIdentity.digest,
      },
      renderTrustStoreDigest: {
        status: "available" as const,
        value: renderTrustStoreDigest,
      },
      humanReviewTrustStoreDigest: {
        status: "available" as const,
        value: "3".repeat(64),
      },
    };
    const planIdentity = {
      datasetId: "publisher-dataset",
      casesId: "publisher-cases",
      datasetDigest: "4".repeat(64),
      casesDigest: "5".repeat(64),
      executionIdentityDigest: "6".repeat(64),
    };
    runEntry.runId = editorialEvaluationRunId({
      ...planIdentity,
      run: runEntry,
    });
    runId = runEntry.runId;
    result.runId = runId;
    executorInput.runId = runId;
    const otherRunEntry = structuredClone(runEntry);
    otherRunEntry.seed = result.seed + 1;
    otherRunEntry.ordinal = 1;
    if (otherRunEntry.machineChainConfiguration.status !== "available") {
      throw new Error("missing other run machine-chain configuration");
    }
    otherRunEntry.machineChainConfiguration.value.planId =
      "plan-publish-2";
    otherRunEntry.machineChainConfiguration.value.render.requestId =
      "publisher-render-request-2";
    otherRunEntry.machineChainConfigurationDigest = {
      status: "available",
      value: digestEditorialDevMachineConfiguration(
        otherRunEntry.machineChainConfiguration.value,
      ),
    };
    otherRunEntry.runId = editorialEvaluationRunId({
      ...planIdentity,
      run: otherRunEntry,
    });
    evaluationPlan = {
      version: EDITORIAL_EVALUATION_PLAN_VERSION,
      runnerVersion: EDITORIAL_EVALUATION_RUNNER_VERSION,
      datasetId: planIdentity.datasetId,
      casesId: planIdentity.casesId,
      planDigest: "0".repeat(64),
      datasetDigest: planIdentity.datasetDigest,
      casesDigest: planIdentity.casesDigest,
      executionIdentityDigest: planIdentity.executionIdentityDigest,
      splits: ["dev"],
      seeds: [result.seed, otherRunEntry.seed],
      runCount: 2,
      expectedStages: [...EDITORIAL_EVALUATION_STAGES],
      runs: [
        runEntry,
        otherRunEntry,
      ],
      completionEligibility: {
        status: "available",
        value: {
          mediaContentVerified: true,
          reproducibleProvenance: true,
        },
      },
    };
    refreshRunPlanDigest(evaluationPlan);
    evaluationPlanDigest = evaluationPlan.planDigest;
    executorMock.mockReset();
    executorMock.mockResolvedValue(result);
  });

  afterEach(async () => {
    if (artifactRoot) {
      await fs.rm(artifactRoot, { recursive: true, force: true });
    }
  });

  function checkpointTemplate() {
    return {
      version: 1 as const,
      planDigest: evaluationPlanDigest,
      updatedAt: startedAt,
      runs: [
        {
          runId,
          status: "running" as const,
          attempt: 1,
          startedAt,
          stageMeasurements: [],
          artifacts: [],
        },
        {
          runId: evaluationPlan.runs[1].runId,
          status: "planned" as const,
          attempt: 0,
          stageMeasurements: [],
          artifacts: [],
        },
      ],
    };
  }

  function executionForCacheState(
    cacheState: "cold" | "hot" | "mixed" | "unknown",
  ) {
    const plan = structuredClone(evaluationPlan);
    plan.executionIdentityDigest = cacheState === "unknown"
      ? "7".repeat(64)
      : cacheState === "mixed"
      ? "8".repeat(64)
      : evaluationPlan.executionIdentityDigest;
    for (const plannedRun of plan.runs) {
      plannedRun.cacheState = {
        status: "available",
        value: cacheState,
      };
      plannedRun.runId = editorialEvaluationRunId({
        datasetId: plan.datasetId,
        casesId: plan.casesId,
        datasetDigest: plan.datasetDigest,
        casesDigest: plan.casesDigest,
        executionIdentityDigest: plan.executionIdentityDigest,
        run: plannedRun,
      });
    }
    refreshRunPlanDigest(plan);
    const targetExecutorInput: EditorialDevExecutorInput = {
      ...executorInput,
      runId: plan.runs[0].runId,
    };
    const machineResult = structuredClone(result);
    machineResult.runId = plan.runs[0].runId;
    return {
      plan,
      targetExecutorInput,
      machineResult,
      checkpoint: {
        version: 1 as const,
        planDigest: plan.planDigest,
        updatedAt: startedAt,
        runs: plan.runs.map((plannedRun, index) => index === 0
          ? {
            runId: plannedRun.runId,
            status: "running" as const,
            attempt: 1,
            startedAt,
            stageMeasurements: [],
            artifacts: [],
          }
          : {
            runId: plannedRun.runId,
            status: "planned" as const,
            attempt: 0,
            stageMeasurements: [],
            artifacts: [],
          }),
      },
    };
  }

  function publish(
    patch: Partial<EditorialDevExecuteAndPublishInput> = {},
  ) {
    return executeAndPublishEditorialDevRun({
      executorInput,
      plan: evaluationPlan,
      artifactRoot,
      attempt: 1,
      startedAt,
      checkpointTemplate: checkpointTemplate(),
      now: () => updatedAt,
      ...patch,
    }).then((value) => value.publication);
  }

  function captureArtifactRootIdentity(): Promise<
    EditorialDevArtifactRootIdentity
  > {
    return captureEditorialDevArtifactRootIdentity(artifactRoot);
  }

  function executorInputForPlanRun(
    index: number,
  ): EditorialDevExecutorInput {
    const plannedRun = evaluationPlan.runs[index];
    if (plannedRun.machineChainConfiguration.status !== "available") {
      throw new Error("planned run lacks machine-chain configuration");
    }
    const configuration = plannedRun.machineChainConfiguration.value;
    return {
      ...executorInput,
      runId: plannedRun.runId,
      seed: plannedRun.seed,
      goal: configuration.goal,
      targetDurationUs: configuration.targetDurationUs,
      canvas: structuredClone(configuration.canvas),
      planId: configuration.planId,
      sessionId: configuration.sessionId,
      generatedAt: configuration.generatedAt,
      curatorAssessedAt: configuration.curatorAssessedAt,
      criticCreatedAt: configuration.criticCreatedAt,
      minimumUsefulContentRecall:
        configuration.minimumUsefulContentRecall,
      methodologyIds: [...configuration.methodologyIds],
      sampling: structuredClone(configuration.sampling),
      render: {
        ...executorInput.render,
        quality: configuration.render.quality,
        subtitleMode: configuration.render.subtitleMode,
        requestId: configuration.render.requestId,
        requestedAt: configuration.render.requestedAt,
        executor: structuredClone(configuration.render.executor),
      },
    };
  }

  function machineResultForPlanRun(
    index: number,
  ): EditorialDevMachineChainResult {
    const plannedRun = evaluationPlan.runs[index];
    const plannedResult = structuredClone(result);
    plannedResult.runId = plannedRun.runId;
    plannedResult.seed = plannedRun.seed;
    return plannedResult;
  }

  function executePlanRun(input: {
    index: number;
    checkpointTemplate:
      EditorialDevExecuteAndPublishInput["checkpointTemplate"];
    runRelativePath?: string;
    artifactRelativePaths?: EditorialDevArtifactRelativePaths;
    checkpointRelativePath?: string;
    onProgress?: EditorialDevExecuteAndPublishInput["onProgress"];
  }) {
    return executeAndPublishEditorialDevRun({
      executorInput: executorInputForPlanRun(input.index),
      plan: evaluationPlan,
      artifactRoot,
      attempt: 1,
      startedAt,
      checkpointTemplate: input.checkpointTemplate,
      now: () => updatedAt,
      ...(input.runRelativePath === undefined
        ? {}
        : { runRelativePath: input.runRelativePath }),
      ...(input.artifactRelativePaths === undefined
        ? {}
        : { artifactRelativePaths: input.artifactRelativePaths }),
      ...(input.checkpointRelativePath === undefined
        ? {}
        : { checkpointRelativePath: input.checkpointRelativePath }),
      ...(input.onProgress === undefined
        ? {}
        : { onProgress: input.onProgress }),
    }).then((value) => value.publication);
  }

  function persistentClaimPath() {
    return path.join(
      artifactRoot,
      ".run-claims",
      `${runId}.claim.json`,
    );
  }

  function currentStagingDirectory() {
    const runParent = path.join(artifactRoot, "runs");
    const stagingName = readdirSync(runParent).find((name) =>
      name.startsWith(`.${runId}.staging-`));
    if (!stagingName) throw new Error("expected publisher staging directory");
    return path.join(runParent, stagingName);
  }

  it("exports no raw-result publication API", async () => {
    const publisherModule = await import(
      "../electron/editorial/editorial-dev-run-publisher"
    );
    expect(publisherModule).not.toHaveProperty("publishEditorialDevRun");
    expect(publisherModule).toHaveProperty(
      "executeAndPublishEditorialDevRun",
      executeAndPublishEditorialDevRun,
    );
  });

  it("leaves no claim or staging state when the real executor import rejects", async () => {
    executorMock.mockRejectedValueOnce(new Error("executor rejected"));

    await expect(publish()).rejects.toThrow("executor rejected");
    expect(executorMock).toHaveBeenCalledTimes(1);
    await expect(fs.stat(persistentClaimPath())).rejects.toThrow();
    await expect(fs.stat(path.join(artifactRoot, "runs"))).rejects.toThrow();
    await expect(fs.stat(path.join(artifactRoot, ".checkpoints")))
      .rejects.toThrow();
  });

  it("rejects caller-declared final time and unsafe clock fields before execution", async () => {
    await expect(publish({
      updatedAt,
    } as unknown as Partial<EditorialDevExecuteAndPublishInput>))
      .rejects.toThrow(/unexpected: updatedAt/);
    await expect(publish({
      now: "not-a-clock",
    } as unknown as Partial<EditorialDevExecuteAndPublishInput>))
      .rejects.toThrow("now must be a function");

    let getterInvocations = 0;
    const getterInput: EditorialDevExecuteAndPublishInput = {
      executorInput,
      plan: evaluationPlan,
      artifactRoot,
      attempt: 1,
      startedAt,
      checkpointTemplate: checkpointTemplate(),
    };
    Object.defineProperty(getterInput, "now", {
      enumerable: true,
      get() {
        getterInvocations += 1;
        return () => updatedAt;
      },
    });
    await expect(executeAndPublishEditorialDevRun(getterInput))
      .rejects.toThrow(/now must be an enumerable data field/);

    expect(getterInvocations).toBe(0);
    expect(executorMock).not.toHaveBeenCalled();
    await expect(fs.stat(persistentClaimPath())).rejects.toThrow();
  });

  it("strictly validates an expected artifact-root capability before execution", async () => {
    const identity = await captureArtifactRootIdentity();
    const mismatched = {
      ...identity,
      dev: (BigInt(identity.dev) + 1n).toString(10),
    };

    await expect(publish({
      expectedArtifactRootIdentity: mismatched,
    })).rejects.toThrow(
      /artifactRoot identity does not match expectedArtifactRootIdentity/,
    );

    let getterInvocations = 0;
    const accessorIdentity = {
      realPath: identity.realPath,
      dev: identity.dev,
      ino: identity.ino,
    } as Record<string, unknown>;
    Object.defineProperty(accessorIdentity, "mode", {
      enumerable: true,
      get() {
        getterInvocations += 1;
        return identity.mode;
      },
    });
    expect(() =>
      createEditorialDevArtifactRootIdentity(accessorIdentity)
    ).toThrow(/mode must be an enumerable data field/);
    expect(getterInvocations).toBe(0);

    const nullPrototype = Object.assign(
      Object.create(null) as Record<string, unknown>,
      identity,
    );
    expect(() =>
      createEditorialDevArtifactRootIdentity(nullPrototype)
    ).toThrow(/ordinary Object prototype/);
    expect(() =>
      createEditorialDevArtifactRootIdentity({
        ...identity,
        extra: "forbidden",
      })
    ).toThrow(/must contain exactly/);
    expect(() =>
      createEditorialDevArtifactRootIdentity({
        ...identity,
        mode: `0${identity.mode}`,
      })
    ).toThrow(/canonical non-negative decimal string/);

    expect(executorMock).not.toHaveBeenCalled();
    await expect(fs.stat(persistentClaimPath())).rejects.toThrow();
    await expect(fs.stat(path.join(artifactRoot, "runs")))
      .rejects.toThrow();
  });

  it("rejects an out-of-band plan digest mismatch before execution", async () => {
    await expect(publish({
      expectedPlanDigest: "a".repeat(64),
    })).rejects.toThrow(
      /plan\.planDigest does not match.*expectedPlanDigest/,
    );
    await expect(publish({
      expectedPlanDigest: "A".repeat(64),
    })).rejects.toThrow(/expectedPlanDigest.*lowercase SHA-256/);

    expect(executorMock).not.toHaveBeenCalled();
    await expect(fs.stat(persistentClaimPath())).rejects.toThrow();
  });

  it("rejects an ordinary root swap after execution without touching the replacement", async () => {
    const identity = await captureArtifactRootIdentity();
    const displacedRoot = `${artifactRoot}-displaced`;
    executorMock.mockImplementationOnce(async () => {
      await fs.rename(artifactRoot, displacedRoot);
      await fs.mkdir(artifactRoot);
      return result;
    });

    try {
      await expect(publish({
        expectedArtifactRootIdentity: identity,
      })).rejects.toThrow(/artifactRoot.*identity/);
      expect(executorMock).toHaveBeenCalledOnce();
      expect(await fs.readdir(artifactRoot)).toEqual([]);
      await expect(fs.stat(path.join(artifactRoot, ".run-claims")))
        .rejects.toThrow();
      await expect(fs.stat(path.join(artifactRoot, "runs")))
        .rejects.toThrow();
      await expect(fs.stat(path.join(artifactRoot, ".checkpoints")))
        .rejects.toThrow();
    } finally {
      await fs.rm(artifactRoot, { recursive: true, force: true });
      await fs.rename(displacedRoot, artifactRoot);
    }
  });

  it("validates the checkpoint clock before execution without requiring a final time", async () => {
    const template = checkpointTemplate();
    template.updatedAt = "2026-07-26T00:00:00Z";

    await expect(publish({ checkpointTemplate: template }))
      .rejects.toThrow(/checkpointTemplate\.updatedAt.*canonical/);
    expect(executorMock).not.toHaveBeenCalled();
    await expect(fs.stat(persistentClaimPath())).rejects.toThrow();
  });

  it("publishes an honest first functional run with unknown cache state", async () => {
    const execution = executionForCacheState("unknown");
    executorMock.mockResolvedValueOnce(execution.machineResult);

    const published = await executeAndPublishEditorialDevRun({
      executorInput: execution.targetExecutorInput,
      plan: execution.plan,
      artifactRoot,
      attempt: 1,
      startedAt,
      checkpointTemplate: execution.checkpoint,
      now: () => updatedAt,
    });

    expect(published.publication.runCheckpoint.status)
      .toBe("awaiting_human_review");
    expect(published.machineResult.runId).toBe(execution.plan.runs[0].runId);
    expect(executorMock).toHaveBeenCalledOnce();
  });

  it("rejects mixed cache state before executing the machine chain", async () => {
    const execution = executionForCacheState("mixed");

    await expect(executeAndPublishEditorialDevRun({
      executorInput: execution.targetExecutorInput,
      plan: execution.plan,
      artifactRoot,
      attempt: 1,
      startedAt,
      checkpointTemplate: execution.checkpoint,
      now: () => updatedAt,
    })).rejects.toThrow(
      "plan target cacheState must be cold, hot, or unknown",
    );

    expect(executorMock).not.toHaveBeenCalled();
  });

  it("rejects every target RunPlan binding drift before executor invocation or claim", async () => {
    const attacks: Array<[
      string,
      (target: Record<string, unknown>) => void,
    ]> = [
      ["runId", (target) => { target.runId = "attacker-run"; }],
      ["caseId", (target) => { target.caseId = "attacker-case"; }],
      ["seed", (target) => { target.seed = 8; }],
      ["materialKeys", (target) => { target.materialKeys = ["attacker"]; }],
      ["caseDigest", (target) => { target.caseDigest = "a".repeat(64); }],
      [
        "evidence unavailable",
        (target) => {
          target.evidenceBundleDigest = {
            status: "unavailable",
            reason: "attacker",
          };
        },
      ],
      [
        "content binding",
        (target) => {
          (
            (target.mediaContentBindings as Record<string, unknown>)
              .value as Record<string, string>
          )["source-a"] = "a".repeat(64);
        },
      ],
      [
        "source binding",
        (target) => {
          (
            (target.mediaSourceBindings as Record<string, unknown>)
              .value as Record<string, string>
          )["source-a"] = "b".repeat(64);
        },
      ],
      [
        "duration",
        (target) => {
          (
            (target.mediaDurationsUs as Record<string, unknown>)
              .value as Record<string, number>
          )["source-a"] = 599_999;
        },
      ],
      [
        "render source",
        (target) => {
          const source = (
            (target.renderSourceIdentities as Record<string, unknown>)
              .value as Record<string, Record<string, unknown>>
          )["source-a"];
          source.bytes = Number(source.bytes) + 1;
        },
      ],
      [
        "planner identity",
        (target) => {
          (target.plannerIdentityDigest as Record<string, unknown>).value =
            "c".repeat(64);
        },
      ],
      [
        "curator identity",
        (target) => {
          (target.curatorIdentityDigest as Record<string, unknown>).value =
            "d".repeat(64);
        },
      ],
      [
        "critic identity",
        (target) => {
          (target.criticIdentityDigest as Record<string, unknown>).value =
            "e".repeat(64);
        },
      ],
      [
        "render trust",
        (target) => {
          (target.renderTrustStoreDigest as Record<string, unknown>).value =
            "f".repeat(64);
        },
      ],
      [
        "cache state with a self-consistent plan digest",
        (target) => {
          target.cacheState = {
            status: "available",
            value: "hot",
          };
        },
      ],
      [
        "cache unavailable",
        (target) => {
          target.cacheState = {
            status: "unavailable",
            reason: "attacker",
          };
        },
      ],
      [
        "machine-chain goal and self-consistent digest",
        (target) => {
          const availability =
            target.machineChainConfiguration as {
              status: "available";
              value: EditorialEvaluationMachineChainConfiguration;
            };
          availability.value.goal = "attacker goal";
          target.machineChainConfigurationDigest = {
            status: "available",
            value: digestEditorialDevMachineConfiguration(
              availability.value,
            ),
          };
        },
      ],
      [
        "machine-chain sampling and self-consistent digest",
        (target) => {
          const availability =
            target.machineChainConfiguration as {
              status: "available";
              value: EditorialEvaluationMachineChainConfiguration;
            };
          availability.value.sampling = { temperature: 1 };
          target.machineChainConfigurationDigest = {
            status: "available",
            value: digestEditorialDevMachineConfiguration(
              availability.value,
            ),
          };
        },
      ],
      [
        "machine-chain renderer and self-consistent digest",
        (target) => {
          const availability =
            target.machineChainConfiguration as {
              status: "available";
              value: EditorialEvaluationMachineChainConfiguration;
            };
          availability.value.render.executor.configurationSha256 =
            "a".repeat(64);
          target.machineChainConfigurationDigest = {
            status: "available",
            value: digestEditorialDevMachineConfiguration(
              availability.value,
            ),
          };
        },
      ],
    ];

    for (const [label, mutate] of attacks) {
      executorMock.mockClear();
      const attackedPlan = structuredClone(evaluationPlan);
      mutate(attackedPlan.runs[0] as unknown as Record<string, unknown>);
      refreshRunPlanDigest(attackedPlan);
      const attackedCheckpoint = checkpointTemplate();
      attackedCheckpoint.planDigest = attackedPlan.planDigest;
      await expect(
        publish({
          plan: attackedPlan,
          checkpointTemplate: attackedCheckpoint,
        }),
        label,
      ).rejects.toThrow();
      expect(executorMock, label).not.toHaveBeenCalled();
      await expect(fs.stat(persistentClaimPath())).rejects.toThrow();
    }
  });

  it("rejects self-consistent but semantically forged plan selection fields", async () => {
    const attacks: Array<[
      string,
      (plan: EditorialEvaluationRunPlan) => void,
    ]> = [
      [
        "extra seed",
        (plan) => {
          plan.seeds.push(999);
        },
      ],
      [
        "extra split",
        (plan) => {
          plan.splits.push("stress");
        },
      ],
      [
        "invalid seed",
        (plan) => {
          plan.seeds[0] = -1;
        },
      ],
      [
        "invalid split",
        (plan) => {
          plan.splits[0] = "invalid" as "dev";
        },
      ],
      [
        "forged completion proof",
        (plan) => {
          if (plan.completionEligibility.status !== "available") {
            throw new Error("fixture completion proof unavailable");
          }
          (
            plan.completionEligibility.value as {
              mediaContentVerified: boolean;
            }
          ).mediaContentVerified = false;
        },
      ],
    ];

    for (const [label, mutate] of attacks) {
      executorMock.mockClear();
      const attackedPlan = structuredClone(evaluationPlan);
      mutate(attackedPlan);
      refreshRunPlanDigest(attackedPlan);
      const attackedCheckpoint = checkpointTemplate();
      attackedCheckpoint.planDigest = attackedPlan.planDigest;
      await expect(
        publish({
          plan: attackedPlan,
          checkpointTemplate: attackedCheckpoint,
        }),
        label,
      ).rejects.toThrow();
      expect(executorMock, label).not.toHaveBeenCalled();
      await expect(fs.stat(persistentClaimPath())).rejects.toThrow();
    }
  });

  it("rejects a self-consistent plan that does not cover every seed per case", async () => {
    executorMock.mockClear();
    const attackedPlan = structuredClone(evaluationPlan);
    const attackedSibling = attackedPlan.runs[1];
    attackedSibling.caseId = "publisher-other-case";
    attackedSibling.runId = editorialEvaluationRunId({
      datasetId: attackedPlan.datasetId,
      casesId: attackedPlan.casesId,
      datasetDigest: attackedPlan.datasetDigest,
      casesDigest: attackedPlan.casesDigest,
      executionIdentityDigest: attackedPlan.executionIdentityDigest,
      run: attackedSibling,
    });
    refreshRunPlanDigest(attackedPlan);
    const attackedCheckpoint = checkpointTemplate();
    attackedCheckpoint.planDigest = attackedPlan.planDigest;
    attackedCheckpoint.runs[1].runId = attackedSibling.runId;

    await expect(
      publish({
        plan: attackedPlan,
        checkpointTemplate: attackedCheckpoint,
      }),
    ).rejects.toThrow(/shared public RunPlan integrity contract/);
    expect(executorMock).not.toHaveBeenCalled();
    await expect(fs.stat(persistentClaimPath())).rejects.toThrow();
  });

  it("rejects every result-affecting executor configuration drift before execution", async () => {
    const attacks: Array<[
      string,
      (input: EditorialDevExecutorInput) => EditorialDevExecutorInput,
    ]> = [
      ["goal", (input) => ({ ...input, goal: "attacker goal" })],
      [
        "target duration",
        (input) => ({ ...input, targetDurationUs: input.targetDurationUs + 1 }),
      ],
      [
        "canvas",
        (input) => ({
          ...input,
          canvas: { ...input.canvas, fps: input.canvas.fps + 1 },
        }),
      ],
      [
        "sampling",
        (input) => ({ ...input, sampling: { temperature: 1 } }),
      ],
      [
        "methodology",
        (input) => ({ ...input, methodologyIds: ["attacker-method"] }),
      ],
      [
        "plan identity",
        (input) => ({ ...input, planId: "attacker-plan" }),
      ],
      [
        "artifact time",
        (input) => ({ ...input, generatedAt: input.generatedAt + 1 }),
      ],
      [
        "render request",
        (input) => ({
          ...input,
          render: {
            ...input.render,
            requestId: "attacker-render-request",
          },
        }),
      ],
      [
        "render executor",
        (input) => ({
          ...input,
          render: {
            ...input.render,
            executor: {
              ...input.render.executor,
              configurationSha256: "a".repeat(64),
            },
          },
        }),
      ],
    ];
    for (const [label, attack] of attacks) {
      executorMock.mockClear();
      await expect(
        publish({ executorInput: attack(executorInput) }),
        label,
      ).rejects.toThrow(/machine-chain configuration/);
      expect(executorMock, label).not.toHaveBeenCalled();
      await expect(fs.stat(persistentClaimPath())).rejects.toThrow();
    }
  });

  it("rejects numeric array accessors without invoking them", async () => {
    const attacks: Array<[
      string,
      (input: EditorialDevExecutorInput, getter: () => unknown) =>
        EditorialDevExecutorInput,
    ]> = [
      [
        "strict JSON data array",
        (input, getter) => {
          const materialKeys = [...input.case.materialKeys];
          Object.defineProperty(materialKeys, 0, {
            configurable: true,
            enumerable: true,
            get: getter,
          });
          return {
            ...input,
            case: {
              ...input.case,
              materialKeys,
            },
          };
        },
      ],
      [
        "trusted public key array",
        (input, getter) => {
          const trustedPublicKeys = [...input.render.trustedPublicKeys];
          Object.defineProperty(trustedPublicKeys, 0, {
            configurable: true,
            enumerable: true,
            get: getter,
          });
          return {
            ...input,
            render: {
              ...input.render,
              trustedPublicKeys,
            },
          };
        },
      ],
    ];

    for (const [label, attack] of attacks) {
      let getterInvocations = 0;
      const attackedInput = attack(executorInput, () => {
        getterInvocations += 1;
        return executorInput.case.materialKeys[0];
      });
      executorMock.mockClear();
      await expect(
        publish({ executorInput: attackedInput }),
        label,
      ).rejects.toThrow(/enumerable data field/);
      expect(getterInvocations, label).toBe(0);
      expect(executorMock, label).not.toHaveBeenCalled();
    }
  });

  it("atomically publishes exactly 10 measured artifacts and an awaiting checkpoint", async () => {
    (result.artifacts.edit_plan as unknown as Record<string, unknown>)
      .optionalUndefined = undefined;
    const otherRun = path.join(artifactRoot, "runs", "other-run");
    await fs.mkdir(otherRun, { recursive: true });
    await fs.writeFile(path.join(otherRun, "sentinel.txt"), "keep");

    const published = await publish();

    expect(published.runCheckpoint).toEqual({
      runId,
      status: "awaiting_human_review",
      attempt: 1,
      startedAt,
      stageMeasurements: [],
      artifacts: expect.any(Array),
    });
    expect(published.checkpoint).toMatchObject({
      version: 1,
      planDigest: evaluationPlanDigest,
      updatedAt,
      runs: [
        published.runCheckpoint,
        checkpointTemplate().runs[1],
      ],
    });
    expect(published.runCheckpoint.artifacts).toHaveLength(10);
    expect(published.runCheckpoint.artifacts.map((artifact) => artifact.kind))
      .toEqual([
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
    expect(published.runCheckpoint.artifacts.map((artifact) => artifact.kind))
      .not.toContain("run_manifest");
    expect(published.runCheckpoint).not.toHaveProperty("finishedAt");
    expect(published.runCheckpoint).not.toHaveProperty("failure");

    const runEntries = (await fs.readdir(published.runDirectory)).sort();
    expect(runEntries).toHaveLength(10);
    expect(runEntries).not.toContain("checkpoint.json");
    if (process.platform !== "win32") {
      expect(statSync(published.runDirectory).mode & 0o777).toBe(0o700);
    }
    expect((await fs.lstat(persistentClaimPath())).isFile()).toBe(true);
    expect(await fs.readFile(
      path.join(published.runDirectory, "proxy.mp4"),
    )).toEqual(await fs.readFile(proxyPath));
    expect(await fs.readFile(
      path.join(published.runDirectory, "evidence_bundle.json"),
      "utf8",
    )).toBe(JSON.stringify(result.artifacts.evidence_bundle));
    expect(await fs.readFile(
      path.join(published.runDirectory, "ffprobe.json"),
      "utf8",
    )).toBe(JSON.stringify(result.artifacts.ffprobe.document));

    const checkpointText = await fs.readFile(
      published.checkpointPath,
      "utf8",
    );
    expect(checkpointText).toBe(JSON.stringify(published.checkpoint));
    expect(await fileIdentity(published.checkpointPath)).toEqual({
      sha256: published.checkpointSha256,
      bytes: published.checkpointBytes,
    });
    for (const artifact of published.runCheckpoint.artifacts) {
      const artifactPath = path.resolve(
        artifactRoot,
        ...(artifact.relativePath as string).split("/"),
      );
      expect(await fileIdentity(artifactPath)).toEqual({
        sha256: artifact.sha256,
        bytes: artifact.bytes,
      });
    }
    const { validateArtifactSemantics } = await import(
      "../scripts/evaluate-editorial"
    );
    const artifactByKind = new Map(
      published.runCheckpoint.artifacts.map((artifact) => [
        artifact.kind,
        artifact,
      ]),
    );
    const proxyArtifact = artifactByKind.get("proxy")!;
    const ffprobeArtifact = artifactByKind.get("ffprobe")!;
    const receiptArtifact = artifactByKind.get(
      "render_attestation_receipt",
    )!;
    const absoluteFor = (artifact: typeof proxyArtifact) =>
      path.resolve(
        artifactRoot,
        ...(artifact.relativePath as string).split("/"),
      );
    await expect(validateArtifactSemantics(
      "proxy",
      absoluteFor(proxyArtifact),
      proxyArtifact.bytes as number,
    )).resolves.toMatchObject({
      valid: true,
      validator: "ffprobe-playable-video-v1",
    });
    const ffprobeValidation = await validateArtifactSemantics(
      "ffprobe",
      absoluteFor(ffprobeArtifact),
      ffprobeArtifact.bytes as number,
    );
    expect(ffprobeValidation).toMatchObject({
      valid: true,
      validator: "ffprobe-json-video-v1",
    });
    await expect(validateArtifactSemantics(
      "render_attestation_receipt",
      absoluteFor(receiptArtifact),
      receiptArtifact.bytes as number,
      {
        renderAttestationRequest:
          result.artifacts.render_attestation_request,
        observedRenderOutput: {
          mediaSha256: proxyArtifact.sha256,
          bytes: proxyArtifact.bytes as number,
          ffprobeDigestSha256: String(
            ffprobeValidation.metadata?.ffprobeDocumentDigest,
          ),
        },
        trustedRenderPublicKeys: [{
          keyId: result.render.signerKeyId,
          executor: trustedExecutorIdentity,
          publicKey: trustedPublicKeyPem,
        }],
        renderTrustStoreDigest:
          published.renderTrustStoreDigestSha256,
      },
    )).resolves.toMatchObject({
      valid: true,
      validator: "trusted-render-attestation-receipt-v1",
      metadata: {
        renderTrustStoreDigest:
          result.render.trustStoreDigestSha256,
      },
    });
    expect(await fs.readFile(
      path.join(otherRun, "sentinel.txt"),
      "utf8",
    )).toBe("keep");
    expect((await fs.readdir(path.join(artifactRoot, "runs"))).sort())
      .toEqual([runId, "other-run"].sort());
  }, 15_000);

  it("snapshots executor result/checkpoint before publication progress exposes shared mutation", async () => {
    const template = checkpointTemplate();
    const editPlanBytes = JSON.stringify(result.artifacts.edit_plan);
    const receiptBytes = JSON.stringify(
      result.artifacts.render_attestation_receipt,
    );
    const proxyBytes = await fs.readFile(proxyPath);

    let mutated = false;
    const published = await publish({
      checkpointTemplate: template,
      onProgress(progress) {
        if (progress.phase !== "staging_created" || mutated) return;
        mutated = true;
        (result.artifacts.edit_plan as unknown as Record<string, unknown>)
          .status = "completed";
        (result.artifacts.edit_plan as unknown as Record<string, unknown>)
          .humanChoice = { selected: true };
        (result.artifacts.render_attestation_receipt.receipt.output as unknown as
          Record<string, unknown>).mediaSha256 = "0".repeat(64);
        (result.artifacts.render_attestation_receipt as unknown as
          Record<string, unknown>).humanApproval = true;
        result.artifacts.proxy.outputPath = path.join(
          artifactRoot,
          "attacker-proxy.mp4",
        );
        result.artifacts.proxy.sha256 = "0".repeat(64);
        result.artifacts.proxy.bytes = 1;
        executorInput.case.id = "attacker-case";
        executorInput.plannerModel.model = "attacker-model";
        executorInput.mediaSources["source-a"].mediaSha256 =
          "0".repeat(64);
        const target = template.runs[0] as unknown as Record<string, unknown>;
        target.status = "completed";
        target.finishedAt = updatedAt;
        target.failure = { code: "INJECTED", message: "injected" };
        target.stageMeasurements = [{
          stage: "model",
          status: "failed",
          elapsedMs: 1,
          error: { code: "INJECTED", message: "injected" },
        }];
        target.artifacts = [{
          kind: "final_choice",
          sha256: "0".repeat(64),
          bytes: 1,
          relativePath: `runs/${runId}/final_choice.json`,
        }];
      },
    });

    expect(await fs.readFile(
      path.join(published.runDirectory, "edit_plan.json"),
      "utf8",
    )).toBe(editPlanBytes);
    expect(await fs.readFile(
      path.join(
        published.runDirectory,
        "render_attestation_receipt.json",
      ),
      "utf8",
    )).toBe(receiptBytes);
    expect(await fs.readFile(
      path.join(published.runDirectory, "proxy.mp4"),
    )).toEqual(proxyBytes);
    expect(published.runCheckpoint).toMatchObject({
      status: "awaiting_human_review",
      stageMeasurements: [],
    });
    expect(published.runCheckpoint).not.toHaveProperty("finishedAt");
    expect(published.runCheckpoint).not.toHaveProperty("failure");
    expect(published.runCheckpoint.artifacts.map((artifact) => artifact.kind))
      .not.toContain("final_choice");
    expect(JSON.stringify(published.checkpoint)).not.toContain("INJECTED");
    expect(JSON.stringify(published.checkpoint)).not.toContain(
      "final_choice",
    );
    const capturedExecutorInput = executorMock.mock.calls[0]?.[0] as
      EditorialDevExecutorInput;
    expect(capturedExecutorInput.case.id).toBe(result.caseId);
    expect(capturedExecutorInput.plannerModel.model)
      .toBe(result.planner.model);
    expect(capturedExecutorInput.mediaSources["source-a"].mediaSha256)
      .not.toBe("0".repeat(64));
    expect(mutated).toBe(true);
  });

  it("captures the progress callback before the executor await", async () => {
    let markExecutorStarted!: () => void;
    const executorStarted = new Promise<void>((resolve) => {
      markExecutorStarted = resolve;
    });
    let resolveMachineResult!: (
      value: EditorialDevMachineChainResult,
    ) => void;
    const delayedMachineResult = new Promise<EditorialDevMachineChainResult>(
      (resolve) => {
        resolveMachineResult = resolve;
      },
    );
    executorMock.mockImplementationOnce(async () => {
      markExecutorStarted();
      return delayedMachineResult;
    });
    const originalProgress: string[] = [];
    const replacementProgress: string[] = [];
    const publicationInput: EditorialDevExecuteAndPublishInput = {
      executorInput,
      plan: evaluationPlan,
      artifactRoot,
      attempt: 1,
      startedAt,
      checkpointTemplate: checkpointTemplate(),
      now: () => updatedAt,
      onProgress(progress) {
        originalProgress.push(progress.phase);
      },
    };

    const pending = executeAndPublishEditorialDevRun(publicationInput);
    await executorStarted;
    publicationInput.onProgress = (progress) => {
      replacementProgress.push(progress.phase);
    };
    resolveMachineResult(result);
    await expect(pending).resolves.toMatchObject({
      publication: {
        runDirectory: path.join(artifactRoot, "runs", runId),
      },
    });

    expect(originalProgress).toContain("staging_created");
    expect(originalProgress).toContain("checkpoint_written");
    expect(replacementProgress).toEqual([]);
  });

  it("captures the clock before awaiting execution but reads it only after completion", async () => {
    let markExecutorStarted!: () => void;
    const executorStarted = new Promise<void>((resolve) => {
      markExecutorStarted = resolve;
    });
    let resolveMachineResult!: (
      value: EditorialDevMachineChainResult,
    ) => void;
    const delayedMachineResult = new Promise<EditorialDevMachineChainResult>(
      (resolve) => {
        resolveMachineResult = resolve;
      },
    );
    let executorCompleted = false;
    executorMock.mockImplementationOnce(async () => {
      markExecutorStarted();
      const machineResult = await delayedMachineResult;
      executorCompleted = true;
      return machineResult;
    });
    let originalClockCalls = 0;
    let replacementClockCalls = 0;
    const publicationInput: EditorialDevExecuteAndPublishInput = {
      executorInput,
      plan: evaluationPlan,
      artifactRoot,
      attempt: 1,
      startedAt,
      checkpointTemplate: checkpointTemplate(),
      now() {
        originalClockCalls += 1;
        expect(executorCompleted).toBe(true);
        return "2026-07-26T00:00:01.500Z";
      },
    };

    const pending = executeAndPublishEditorialDevRun(publicationInput);
    await executorStarted;
    publicationInput.now = () => {
      replacementClockCalls += 1;
      return updatedAt;
    };
    resolveMachineResult(result);
    const execution = await pending;

    expect(originalClockCalls).toBe(1);
    expect(replacementClockCalls).toBe(0);
    expect(execution.publication.checkpoint.updatedAt)
      .toBe("2026-07-26T00:00:02.000Z");
  });

  it("uses a later checkpoint-template time than both clock and receipt", async () => {
    const template = checkpointTemplate();
    template.updatedAt = "2026-07-26T00:00:04.000Z";

    const published = await publish({
      checkpointTemplate: template,
      now: () => "2026-07-26T00:00:01.500Z",
    });

    expect(published.checkpoint.updatedAt).toBe(template.updatedAt);
  });

  it("fails closed without publication when the clock returns an invalid time", async () => {
    await expect(publish({
      now: () => "2026-07-26T00:00:03Z",
    })).rejects.toThrow(/now\(\).*canonical ISO timestamp/);

    expect(executorMock).toHaveBeenCalledTimes(1);
    await expect(fs.stat(persistentClaimPath())).rejects.toThrow();
    await expect(fs.stat(path.join(artifactRoot, "runs"))).rejects.toThrow();
    await expect(fs.stat(path.join(artifactRoot, ".checkpoints")))
      .rejects.toThrow();
  });

  it("preserves only validated completed running-stage measurements", async () => {
    const template = checkpointTemplate();
    template.runs[0].stageMeasurements = [{
      stage: "read",
      status: "completed",
      elapsedMs: 12,
      inputBytes: 100,
      outputBytes: 80,
      mediaDurationSec: 0.6,
      processedFrames: 15,
      inputTokens: 0,
      outputTokens: 0,
      process: {
        exitCode: 0,
        peakCpuPercent: 25,
      },
      resources: {
        peakRssBytes: 1_024,
        peakVramBytes: 0,
        peakTemporaryBytes: 512,
      },
      cache: {
        state: "cold",
        hitCount: 0,
        missCount: 1,
      },
    }];

    const published = await publish({ checkpointTemplate: template });

    expect(published.runCheckpoint.stageMeasurements).toEqual(
      template.runs[0].stageMeasurements,
    );
    const checkpointOnDisk = JSON.parse(
      await fs.readFile(published.checkpointPath, "utf8"),
    );
    expect(checkpointOnDisk.runs[0].stageMeasurements).toEqual(
      template.runs[0].stageMeasurements,
    );
  });

  it("rejects target terminal fields, failed measurements, and unexpected nested state", async () => {
    const attacks: Array<[
      string,
      (target: Record<string, unknown>) => void,
      RegExp,
    ]> = [
      [
        "failure",
        (target) => {
          target.failure = { code: "FAILED", message: "failed" };
        },
        /must contain exactly/,
      ],
      [
        "finishedAt",
        (target) => {
          target.finishedAt = updatedAt;
        },
        /must contain exactly/,
      ],
      [
        "unexpected run field",
        (target) => {
          target.humanApproved = true;
        },
        /must contain exactly/,
      ],
      ...(["failed", "cancelled", "unavailable"] as const).map((status) => [
        `${status} measurement`,
        (target: Record<string, unknown>) => {
          target.stageMeasurements = [{
            stage: "model",
            status,
            elapsedMs: 1,
          }];
        },
        /status must be completed/,
      ] as [
        string,
        (target: Record<string, unknown>) => void,
        RegExp,
      ]),
      [
        "unexpected measurement field",
        (target) => {
          target.stageMeasurements = [{
            stage: "model",
            status: "completed",
            elapsedMs: 1,
            injected: true,
          }];
        },
        /unexpected: injected/,
      ],
      [
        "unexpected process field",
        (target) => {
          target.stageMeasurements = [{
            stage: "model",
            status: "completed",
            elapsedMs: 1,
            process: { exitCode: 0, injected: true },
          }];
        },
        /unexpected: injected/,
      ],
      [
        "unexpected resources field",
        (target) => {
          target.stageMeasurements = [{
            stage: "model",
            status: "completed",
            elapsedMs: 1,
            resources: { peakRssBytes: 1, injected: true },
          }];
        },
        /unexpected: injected/,
      ],
      [
        "unexpected cache field",
        (target) => {
          target.stageMeasurements = [{
            stage: "model",
            status: "completed",
            elapsedMs: 1,
            cache: { state: "cold", injected: true },
          }];
        },
        /unexpected: injected/,
      ],
      [
        "pre-existing target artifact",
        (target) => {
          target.artifacts = [{
            kind: "human_operations",
            sha256: "0".repeat(64),
          }];
        },
        /artifacts must be empty/,
      ],
    ];

    for (const [label, mutate, expected] of attacks) {
      const template = checkpointTemplate();
      mutate(template.runs[0] as unknown as Record<string, unknown>);
      await expect(
        publish({ checkpointTemplate: template }),
        label,
      ).rejects.toThrow(expected);
    }
    await expect(fs.stat(path.join(artifactRoot, "runs"))).rejects.toThrow();
  });

  it("rejects replacement of an early staged artifact and recovers only its owned pre-publication claim", async () => {
    await expect(publish({
      onProgress(progress) {
        if (
          progress.phase === "artifact_written"
          && progress.artifactKind === "edit_plan"
        ) {
          writeFileSync(
            path.join(currentStagingDirectory(), "edit_plan.json"),
            "{\"attacker\":true}",
          );
        }
      },
    })).rejects.toThrow(/artifact identity changed/);

    await expect(fs.stat(persistentClaimPath())).rejects.toThrow();
    expect(await fs.readdir(path.join(artifactRoot, "runs"))).toEqual([]);

    await expect(publish()).resolves.toMatchObject({
      runDirectory: path.join(artifactRoot, "runs", runId),
    });
    expect((await fs.lstat(persistentClaimPath())).isFile()).toBe(true);
  });

  it("rejects an extra staged file before the run-directory rename", async () => {
    await expect(publish({
      onProgress(progress) {
        if (
          progress.phase === "artifact_written"
          && progress.artifactKind === "render_attestation_receipt"
        ) {
          writeFileSync(
            path.join(currentStagingDirectory(), "injected.txt"),
            "injected",
          );
        }
      },
    })).rejects.toThrow(/unexpected file/);

    await expect(fs.stat(persistentClaimPath())).rejects.toThrow();
    expect(await fs.readdir(path.join(artifactRoot, "runs"))).toEqual([]);
  });

  it("remeasures the exact run tree after rename and retains the committed claim on attack", async () => {
    let observed: unknown;
    try {
      await publish({
        onProgress(progress) {
          if (progress.phase === "run_published") {
            writeFileSync(
              path.join(artifactRoot, "runs", runId, "injected.txt"),
              "injected",
            );
          }
        },
      });
    } catch (error) {
      observed = error;
    }

    expect(observed).toBeInstanceOf(EditorialDevRunPublisherError);
    expect(observed).toMatchObject({
      code: "RUN_PUBLISHED_CHECKPOINT_UNCONFIRMED",
      runPublished: true,
    });
    expect(String((observed as Error & { cause?: unknown }).cause))
      .toMatch(/unexpected file/);
    expect((await fs.lstat(persistentClaimPath())).isFile()).toBe(true);
    await expect(fs.stat(
      path.join(
        artifactRoot,
        ".checkpoints",
        `${runId}.awaiting-human-review.json`,
      ),
    )).rejects.toThrow();
  });

  it("fails closed when checkpoint_written progress mutates a target artifact", async () => {
    let observed: unknown;
    try {
      await publish({
        onProgress(progress) {
          if (progress.phase === "checkpoint_written") {
            writeFileSync(
              path.join(
                artifactRoot,
                "runs",
                runId,
                "edit_plan.json",
              ),
              "{\"attacker\":true}",
            );
          }
        },
      });
    } catch (error) {
      observed = error;
    }

    expect(observed).toBeInstanceOf(EditorialDevRunPublisherError);
    expect(observed).toMatchObject({
      code: "RUN_PUBLISHED_CHECKPOINT_UNCONFIRMED",
      runPublished: true,
    });
    expect(String((observed as Error & { cause?: unknown }).cause))
      .toMatch(/artifact identity changed/);
    expect((await fs.lstat(persistentClaimPath())).isFile()).toBe(true);
  });

  it("fails closed when checkpoint_written progress mutates the checkpoint", async () => {
    const checkpointPath = path.join(
      artifactRoot,
      ".checkpoints",
      `${runId}.awaiting-human-review.json`,
    );
    let observed: unknown;
    try {
      await publish({
        onProgress(progress) {
          if (progress.phase === "checkpoint_written") {
            writeFileSync(checkpointPath, "{\"attacker\":true}");
          }
        },
      });
    } catch (error) {
      observed = error;
    }

    expect(observed).toBeInstanceOf(EditorialDevRunPublisherError);
    expect(observed).toMatchObject({
      code: "RUN_PUBLISHED_CHECKPOINT_UNCONFIRMED",
      runPublished: true,
    });
    expect(String((observed as Error & { cause?: unknown }).cause))
      .toMatch(/changed after checkpoint_written progress/);
    expect(await fs.readFile(checkpointPath, "utf8"))
      .toBe("{\"attacker\":true}");
    expect((await fs.lstat(persistentClaimPath())).isFile()).toBe(true);
  });

  it("fails closed when checkpoint_written progress deletes the persistent run claim", async () => {
    let observed: unknown;
    try {
      await publish({
        onProgress(progress) {
          if (progress.phase === "checkpoint_written") {
            unlinkSync(persistentClaimPath());
          }
        },
      });
    } catch (error) {
      observed = error;
    }

    expect(observed).toBeInstanceOf(EditorialDevRunPublisherError);
    expect(observed).toMatchObject({
      code: "RUN_PUBLISHED_CHECKPOINT_UNCONFIRMED",
      runPublished: true,
    });
    expect(String((observed as Error & { cause?: unknown }).cause))
      .toMatch(/run claim changed or disappeared/);
    await expect(fs.stat(persistentClaimPath())).rejects.toThrow();
  });

  it("fails closed when checkpoint_written progress replaces the persistent run claim", async () => {
    const attackerClaim = JSON.stringify({
      schemaVersion: "clipiq.editorial-dev-run-claim/v1",
      runId,
      ownerToken: "attacker-owner",
    });
    let observed: unknown;
    try {
      await publish({
        onProgress(progress) {
          if (progress.phase === "checkpoint_written") {
            writeFileSync(persistentClaimPath(), attackerClaim);
          }
        },
      });
    } catch (error) {
      observed = error;
    }

    expect(observed).toBeInstanceOf(EditorialDevRunPublisherError);
    expect(observed).toMatchObject({
      code: "RUN_PUBLISHED_CHECKPOINT_UNCONFIRMED",
      runPublished: true,
    });
    expect(String((observed as Error & { cause?: unknown }).cause))
      .toMatch(/run claim changed or disappeared/);
    expect(await fs.readFile(persistentClaimPath(), "utf8"))
      .toBe(attackerClaim);
  });

  it("publishes the checkpoint with atomic no-replace semantics", async () => {
    const checkpointPath = path.join(
      artifactRoot,
      ".checkpoints",
      `${runId}.awaiting-human-review.json`,
    );
    mkdirSync(path.dirname(checkpointPath), { recursive: true });
    let observed: unknown;
    try {
      await publish({
        onProgress(progress) {
          if (progress.phase === "run_published") {
            writeFileSync(checkpointPath, "attacker-checkpoint");
          }
        },
      });
    } catch (error) {
      observed = error;
    }

    expect(observed).toBeInstanceOf(EditorialDevRunPublisherError);
    expect(observed).toMatchObject({
      code: "RUN_PUBLISHED_CHECKPOINT_UNCONFIRMED",
      runPublished: true,
    });
    expect(await fs.readFile(checkpointPath, "utf8"))
      .toBe("attacker-checkpoint");
    expect(await fs.readdir(path.dirname(checkpointPath)))
      .toEqual([path.basename(checkpointPath)]);
    expect((await fs.lstat(persistentClaimPath())).isFile()).toBe(true);
  });

  it("uses one persistent root claim for a runId across alternate publication paths", async () => {
    const firstRunPath = `alternate-a/${runId}`;
    const first = await publish({
      runRelativePath: firstRunPath,
      artifactRelativePaths: artifactPaths(runId, firstRunPath),
      checkpointRelativePath:
        `alternate-checkpoints-a/${runId}.awaiting.json`,
    });
    expect(first.runDirectory).toBe(
      path.join(artifactRoot, "alternate-a", runId),
    );
    expect((await fs.lstat(persistentClaimPath())).isFile()).toBe(true);

    const secondRunPath = `alternate-b/${runId}`;
    await expect(publish({
      runRelativePath: secondRunPath,
      artifactRelativePaths: artifactPaths(runId, secondRunPath),
      checkpointRelativePath:
        `alternate-checkpoints-b/${runId}.awaiting.json`,
    })).rejects.toMatchObject({
      code: "RUN_ALREADY_CLAIMED",
      runPublished: false,
    });
    await expect(fs.stat(
      path.join(artifactRoot, "alternate-b", runId),
    )).rejects.toThrow();
    expect((await fs.lstat(persistentClaimPath())).isFile()).toBe(true);
  });

  it("sequentially publishes multiple runs from custom roots derived from checkpoint artifacts", async () => {
    const firstRunPath = `alternate-a/${runId}`;
    const first = await publish({
      runRelativePath: firstRunPath,
      artifactRelativePaths: artifactPaths(runId, firstRunPath),
      checkpointRelativePath:
        `alternate-checkpoints-a/${runId}.awaiting.json`,
    });
    const secondRunId = evaluationPlan.runs[1].runId;
    const secondRunPath = `alternate-b/${secondRunId}`;
    executorMock.mockResolvedValueOnce(machineResultForPlanRun(1));

    const second = await executePlanRun({
      index: 1,
      checkpointTemplate: first.checkpoint,
      runRelativePath: secondRunPath,
      artifactRelativePaths: artifactPaths(secondRunId, secondRunPath),
      checkpointRelativePath:
        `alternate-checkpoints-b/${secondRunId}.awaiting.json`,
    });

    expect(first.runDirectory).toBe(
      path.join(artifactRoot, "alternate-a", runId),
    );
    expect(second.runDirectory).toBe(
      path.join(artifactRoot, "alternate-b", secondRunId),
    );
    expect(second.checkpoint.runs.map((run) => run.status)).toEqual([
      "awaiting_human_review",
      "awaiting_human_review",
    ]);
    expect(second.checkpoint.runs[0].artifacts.map(
      (artifact) => artifact.relativePath,
    )).toEqual(first.runCheckpoint.artifacts.map(
      (artifact) => artifact.relativePath,
    ));
    expect((await fs.lstat(path.join(
      artifactRoot,
      ".run-claims",
      `${secondRunId}.claim.json`,
    ))).isFile()).toBe(true);
  });

  it("rejects cross-root and ambiguous sibling artifact descriptors before executing the next run", async () => {
    const firstRunPath = `alternate-a/${runId}`;
    const first = await publish({
      runRelativePath: firstRunPath,
      artifactRelativePaths: artifactPaths(runId, firstRunPath),
      checkpointRelativePath:
        `alternate-checkpoints-a/${runId}.awaiting.json`,
    });
    const secondRunId = evaluationPlan.runs[1].runId;
    const attacks: Array<[
      string,
      (checkpoint: EditorialDevExecuteAndPublishInput[
        "checkpointTemplate"
      ]) => void,
      RegExp,
    ]> = [
      [
        "cross-root",
        (checkpoint) => {
          checkpoint.runs[0].artifacts[0].relativePath =
            `forged/${runId}/evidence_bundle.json`;
        },
        /exactly one common run root/,
      ],
      [
        "ambiguous repeated runId",
        (checkpoint) => {
          for (const artifact of checkpoint.runs[0].artifacts) {
            const filename = path.posix.basename(artifact.relativePath);
            artifact.relativePath =
              `forged/${runId}/nested/${runId}/${filename}`;
          }
        },
        /exactly one common run root/,
      ],
    ];

    for (const [label, attack, expected] of attacks) {
      executorMock.mockClear();
      const attackedCheckpoint = structuredClone(first.checkpoint);
      attack(attackedCheckpoint);
      await expect(
        executePlanRun({
          index: 1,
          checkpointTemplate: attackedCheckpoint,
        }),
        label,
      ).rejects.toThrow(expected);
      expect(executorMock, label).not.toHaveBeenCalled();
      await expect(fs.stat(path.join(
        artifactRoot,
        ".run-claims",
        `${secondRunId}.claim.json`,
      ))).rejects.toThrow();
    }
  });

  it("remeasures awaiting siblings after a delayed executor returns", async () => {
    const firstRunPath = `alternate-a/${runId}`;
    const first = await publish({
      runRelativePath: firstRunPath,
      artifactRelativePaths: artifactPaths(runId, firstRunPath),
      checkpointRelativePath:
        `alternate-checkpoints-a/${runId}.awaiting.json`,
    });
    let markExecutorStarted!: () => void;
    const executorStarted = new Promise<void>((resolve) => {
      markExecutorStarted = resolve;
    });
    let resolveMachineResult!: (
      value: EditorialDevMachineChainResult,
    ) => void;
    const delayedMachineResult = new Promise<EditorialDevMachineChainResult>(
      (resolve) => {
        resolveMachineResult = resolve;
      },
    );
    executorMock.mockImplementationOnce(async () => {
      markExecutorStarted();
      return delayedMachineResult;
    });

    const pending = executePlanRun({
      index: 1,
      checkpointTemplate: first.checkpoint,
    });
    await executorStarted;
    await fs.writeFile(
      path.join(first.runDirectory, "edit_plan.json"),
      "{\"attacker\":true}",
    );
    resolveMachineResult(machineResultForPlanRun(1));

    await expect(pending).rejects.toThrow(/artifact identity changed/);
    const secondRunId = evaluationPlan.runs[1].runId;
    await expect(fs.stat(path.join(
      artifactRoot,
      ".run-claims",
      `${secondRunId}.claim.json`,
    ))).rejects.toThrow();
    await expect(fs.stat(path.join(
      artifactRoot,
      "runs",
      secondRunId,
    ))).rejects.toThrow();
  });

  it("rejects replay without overwriting the published run", async () => {
    const first = await publish();
    const before = await fileIdentity(
      path.join(first.runDirectory, "proxy.mp4"),
    );

    await expect(publish())
      .rejects.toThrow(/target run directory already exists/);
    expect(await fileIdentity(
      path.join(first.runDirectory, "proxy.mp4"),
    )).toEqual(before);
  });

  it("detects proxy file drift and removes partially written staging", async () => {
    await fs.writeFile(proxyPath, Buffer.from("drifted proxy content"));

    await expect(publish())
      .rejects.toThrow(/proxy source drifted|attested SHA\/bytes/);
    await expect(fs.stat(
      path.join(artifactRoot, "runs", runId),
    )).rejects.toThrow();
    const runs = await fs.readdir(path.join(artifactRoot, "runs"));
    expect(runs).toEqual([]);
  });

  it("cleans staging after a partial source failure", async () => {
    await fs.rm(proxyPath);

    await expect(publish()).rejects.toThrow();
    const runs = await fs.readdir(path.join(artifactRoot, "runs"));
    expect(runs).toEqual([]);
  });

  it("cleans staging when AbortSignal fires between artifact writes", async () => {
    const controller = new AbortController();

    await expect(publish({
      signal: controller.signal,
      onProgress(progress) {
        if (
          progress.phase === "artifact_written"
          && progress.artifactKind === "edit_plan"
        ) {
          controller.abort();
        }
      },
    })).rejects.toMatchObject({ name: "AbortError" });
    const runs = await fs.readdir(path.join(artifactRoot, "runs"));
    expect(runs).toEqual([]);
  });

  it("rejects extra machine artifacts and relativePath traversal before publication", async () => {
    const extraArtifactResult = structuredClone(result) as
      EditorialDevMachineChainResult;
    (extraArtifactResult.artifacts as unknown as Record<string, unknown>)
      .run_manifest = {};
    executorMock.mockResolvedValueOnce(extraArtifactResult);
    await expect(publish())
      .rejects.toThrow(/result\.artifacts must contain exactly/);

    const paths = artifactPaths(runId);
    paths.proxy = `runs/${runId}/../escaped.mp4`;
    await expect(publish({
      artifactRelativePaths: paths,
    })).rejects.toThrow(/unsafe path component/);
    await expect(publish({
      runRelativePath: "../escaped-run",
    })).rejects.toThrow(/unsafe path component/);
    await expect(publish({
      plan: {
        ...evaluationPlan,
        planDigest: "f".repeat(64),
      },
    })).rejects.toThrow(/planDigest does not match/);
    await expect(fs.stat(
      path.join(artifactRoot, "escaped-run"),
    )).rejects.toThrow();
  });

  it("rejects a linked run parent before writing outside artifactRoot", async () => {
    const outsideRoot = await fs.mkdtemp(
      path.join(os.tmpdir(), "clipiq-dev-publisher-outside-"),
    );
    const linkedRuns = path.join(artifactRoot, "runs");
    try {
      try {
        await fs.symlink(
          outsideRoot,
          linkedRuns,
          process.platform === "win32" ? "junction" : "dir",
        );
      } catch (error) {
        if (
          error
          && typeof error === "object"
          && "code" in error
          && ["EPERM", "EACCES"].includes(String(error.code))
        ) {
          return;
        }
        throw error;
      }

      await expect(publish()).rejects.toThrow(
        /ordinary directory chain/,
      );
      expect(await fs.readdir(outsideRoot)).toEqual([]);
    } finally {
      await fs.rm(linkedRuns, { force: true }).catch(() => undefined);
      await fs.rm(outsideRoot, { recursive: true, force: true });
    }
  });

  it("reports checkpoint failure after rename without deleting the published run", async () => {
    await fs.writeFile(path.join(artifactRoot, ".checkpoints"), "blocked");
    let observed: unknown;
    try {
      await publish();
    } catch (error) {
      observed = error;
    }

    expect(observed).toBeInstanceOf(EditorialDevRunPublisherError);
    expect(observed).toMatchObject({
      code: "RUN_PUBLISHED_CHECKPOINT_UNCONFIRMED",
      runPublished: true,
      runDirectory: path.join(artifactRoot, "runs", runId),
    });
    expect(await fs.readdir(
      path.join(artifactRoot, "runs", runId),
    )).toHaveLength(10);
    await expect(publish())
      .rejects.toThrow(/target run directory already exists/);
  });
});
