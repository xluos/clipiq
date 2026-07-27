import { createHash, generateKeyPairSync } from "node:crypto";
import { describe, expect, it } from "vitest";
import type { EditorialCase } from "../electron/editorial/editorial-cases";
import { digestEditorialCases } from "../electron/editorial/editorial-cases";
import {
  buildEditorialEvidenceBundle,
  digestEditorialEvidenceSourceArtifacts,
  type EditorialEvidenceBundle,
} from "../electron/editorial/editorial-evidence-bundle";
import {
  editorialMaterialSourceBindingDigest,
} from "../electron/editorial/editorial-evaluation-runner";
import {
  executeEditorialDevMachineChain,
  type EditorialDevExecutorInput,
  type EditorialDevJsonAdapter,
  type EditorialDevJsonGenerationRequest,
  type EditorialDevRendererAdapter,
} from "../electron/editorial/editorial-dev-executor";
import { candidateIdForShotWindow } from "../electron/editing/candidate-windows";
import {
  createEditScriptCriticExecutionIdentity,
} from "../electron/editing/edit-script-reviewer";
import {
  PROXY_RENDERER_ID,
  PROXY_RENDERER_VERSION,
  PROXY_RENDER_PREFLIGHT_SCHEMA,
  proxyVideoSpecForCanvas,
  type ProxyRenderPreflightIdentity,
} from "../electron/editing/proxy-renderer";
import {
  canonicalRenderAttestationJson,
  signRenderAttestationReceipt,
  type RenderAttestedOutput,
} from "../electron/editorial/render-attestation";
import type {
  EditorialServerReportedModel,
} from "../src/types";

const MEDIA_SHA = "1".repeat(64);
const MEDIA_BYTES = 12_345;
const SOURCE_FFPROBE_SHA = "2".repeat(64);
const OUTPUT_SHA = "3".repeat(64);
const OUTPUT_BYTES = 4_321;
const MATERIAL_ID = "dev-material-1";
const SHOT_ID = "dev-shot-1";
const CANDIDATE_ID = candidateIdForShotWindow(
  SHOT_ID,
  0,
  5_000_000,
);
const USEFUL_CANDIDATE_ID = `${CANDIDATE_ID}::useful-1`;

function renderDigest(value: unknown): string {
  return createHash("sha256")
    .update(canonicalRenderAttestationJson(value), "utf8")
    .digest("hex");
}

function fixtureCase(): EditorialCase {
  return {
    id: "dev-case-1",
    title: "Dev fixture",
    split: "dev",
    eventKey: "event-dev-1",
    materialKeys: [MATERIAL_ID],
    ranges: [{
      id: "range-1",
      materialKey: MATERIAL_ID,
      startSec: 0,
      endSec: 5,
      description: "真实事件",
    }],
    mustKeepRangeIds: ["range-1"],
    suggestedDeleteRangeIds: [],
    storyBeats: [{
      id: "beat-1",
      role: "setup",
      rangeIds: ["range-1"],
      summary: "事件发生",
    }],
    techniques: { available: [], unavailable: [] },
    setupPayoffPairs: [],
    reversals: [],
    brollPairs: [],
    cutPoints: [],
    musicWindows: [],
    humanReference: {
      summary: "真实事件顺叙",
      notes: [],
      frameAccurateReplicationRequired: false,
    },
  };
}

function fixtureEvidence(editorialCase: EditorialCase): EditorialEvidenceBundle {
  const sourceArtifacts = [{
    id: "analysis-1",
    kind: "analysis_result" as const,
    sha256: "a".repeat(64),
  }];
  return buildEditorialEvidenceBundle({
    version: 1,
    id: "evidence-bundle-1",
    datasetId: "dataset-dev-1",
    caseId: editorialCase.id,
    caseDigest: digestEditorialCases(editorialCase),
    materialContentBindings: { [MATERIAL_ID]: MEDIA_SHA },
    generatedBy: {
      pipelineVersion: "pipeline-v1",
      provider: "fixture",
      model: "fixture-analysis",
      revision: "fixture-analysis-r1",
      promptVersion: "analysis-prompt-v1",
      analysisInputDigest: "b".repeat(64),
      analysisOutputDigest:
        digestEditorialEvidenceSourceArtifacts(sourceArtifacts),
    },
    sourceArtifacts,
    evidence: [{
      id: "evidence-1",
      kind: "analysis_node",
      videoId: MATERIAL_ID,
      startUs: 0,
      endUs: 5_000_000,
      text: "人物从入口走到观景点",
      confidence: 0.95,
      sourceArtifactId: "analysis-1",
    }],
    shots: [{
      shotId: SHOT_ID,
      videoId: MATERIAL_ID,
      startUs: 0,
      endUs: 5_000_000,
      description: "人物走向观景点",
      evidenceIds: ["evidence-1"],
    }],
    candidates: [{
      candidateId: CANDIDATE_ID,
      shotId: SHOT_ID,
      videoId: MATERIAL_ID,
      startUs: 0,
      endUs: 5_000_000,
      description: "人物走向观景点",
      boundaryReason: "shot",
      evidenceIds: ["evidence-1"],
    }],
    frozenAt: 1_700_000_000_000,
  });
}

function curatorResponse() {
  return {
    assessments: [{
      candidateId: CANDIDATE_ID,
      verdict: "essential",
      confidence: 0.99,
      usefulRangesUs: [{ startUs: 0, endUs: 5_000_000 }],
      narrativeRole: "交代事件全过程",
      reasonCodes: ["推进事件"],
    }],
  };
}

function plannerResponse() {
  return {
    selections: [{
      candidateId: USEFUL_CANDIDATE_ID,
      intent: "完整呈现事件",
      confidence: 0.95,
      emotion: {
        tone: "warm",
        intensity: 0.6,
        confidence: 0.9,
        reason: "抵达观景点",
      },
    }],
    voiceover: [],
    sourceDecisions: [{
      videoId: MATERIAL_ID,
      decision: "included",
      reason: "包含事件起点和结果",
    }],
  };
}

function criticResponse() {
  return {
    dimensions: {
      narrativeStructure: 90,
      chronology: 95,
      sourceCoverage: 95,
      clipSelection: 94,
      pacingPlan: 88,
      dialogueCaption: 90,
      openingEnding: 86,
      executability: 98,
    },
    verdict: "pass",
    strengths: ["事件完整"],
    issues: [],
    directives: [],
  };
}

type HarnessOptions = {
  planner?: unknown;
  critic?: unknown;
  mutatePreflight?: (
    preflight: ProxyRenderPreflightIdentity,
  ) => ProxyRenderPreflightIdentity;
  mutateManifest?: (manifest: any) => any;
  mutateFfprobeDocument?: (document: any) => any;
  abortAtStage?: "curator" | "planner" | "critic";
  serverReportedModels?: Partial<Record<
    "curator" | "planner" | "critic",
    EditorialServerReportedModel
  >>;
};

function harness(options: HarnessOptions = {}) {
  const calls: string[] = [];
  const requests: EditorialDevJsonGenerationRequest[] = [];
  const controller = new AbortController();
  const jsonAdapter: EditorialDevJsonAdapter = {
    async generateJson(request) {
      calls.push(request.stage);
      requests.push(request);
      if (options.abortAtStage === request.stage) controller.abort();
      const parsed = request.stage === "curator"
        ? curatorResponse()
        : request.stage === "planner"
          ? options.planner ?? plannerResponse()
          : options.critic ?? criticResponse();
      return {
        parsed,
        serverReportedModel:
          options.serverReportedModels?.[request.stage] ?? {
            status: "available",
            source: "response.model",
            model: request.identity.model,
          },
      };
    },
  };
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const executor = {
    executorId: "fixture-renderer-sidecar",
    executorVersion: "1.0.0",
    buildSha256: "4".repeat(64),
    configurationSha256: "5".repeat(64),
  };
  const publicKeyPem = publicKey.export({
    type: "spki",
    format: "pem",
  }).toString();
  const trustedPublicKeys = [{
    keyId: "fixture-render-key",
    executor,
    publicKey: publicKeyPem,
  }];
  const trustStoreDigestSha256 = renderDigest({
    version: 1,
    keys: [{
      keyId: "fixture-render-key",
      executor,
      publicKeyPem,
    }],
  });
  const renderer: EditorialDevRendererAdapter = {
    async preflight(input) {
      calls.push("preflight");
      const configuration = {
        quality: input.quality,
        ...proxyVideoSpecForCanvas(input.plan.canvas),
        subtitleMode: input.subtitleMode,
        rendererVersion: PROXY_RENDERER_VERSION,
      };
      const normalizedConfiguration = {
        quality: configuration.quality,
        width: configuration.width,
        height: configuration.height,
        fps: configuration.fps,
        subtitleMode: configuration.subtitleMode,
        rendererVersion: configuration.rendererVersion,
      };
      const configurationSha256 = renderDigest(normalizedConfiguration);
      const preflight: ProxyRenderPreflightIdentity = {
        schemaVersion: PROXY_RENDER_PREFLIGHT_SCHEMA,
        plan: { ...input.expectedPlan },
        render: {
          rendererId: PROXY_RENDERER_ID,
          rendererVersion: PROXY_RENDERER_VERSION,
          configurationSha256,
          renderDigestSha256: renderDigest({
            plan: input.expectedPlan,
            rendererId: PROXY_RENDERER_ID,
            configuration: normalizedConfiguration,
            configurationSha256,
            sources: input.requiredSources,
            assets: [],
          }),
        },
        configuration: normalizedConfiguration,
        sources: input.requiredSources.map((source) => ({ ...source })),
        sourceBindings: { ...input.sourceBindings },
        assets: [],
      };
      return options.mutatePreflight
        ? options.mutatePreflight(preflight)
        : preflight;
    },
    async render(input) {
      calls.push("render");
      const rawFfprobeDocument = {
        streams: [{
          codec_type: "video",
          codec_name: "h264",
          width: input.preflight.configuration.width,
          height: input.preflight.configuration.height,
          avg_frame_rate:
            `${input.preflight.configuration.fps}/1`,
        }, {
          codec_type: "audio",
          codec_name: "aac",
          channels: 2,
        }],
        format: {
          duration: (
            input.plan.actualDurationUs / 1_000_000
          ).toFixed(6),
          size: String(OUTPUT_BYTES),
        },
      };
      const ffprobeDocument = options.mutateFfprobeDocument
        ? options.mutateFfprobeDocument(rawFfprobeDocument)
        : rawFfprobeDocument;
      const observedOutput: RenderAttestedOutput = {
        mediaSha256: OUTPUT_SHA,
        bytes: OUTPUT_BYTES,
        ffprobeDigestSha256: renderDigest(ffprobeDocument),
      };
      const manifest = {
        version: 1 as const,
        planId: input.plan.id,
        planVersion: input.plan.version,
        planDigest: input.preflight.plan.planSha256,
        renderDigest: input.preflight.render.renderDigestSha256,
        rendererId: PROXY_RENDERER_ID,
        renderConfigurationSha256:
          input.preflight.render.configurationSha256,
        renderSourceIdentities:
          input.preflight.sources.map((source) => ({ ...source })),
        evidenceBundleDigest:
          input.plan.provenance.usefulContent?.evidenceBundleDigest,
        mediaContentBindings:
          input.plan.provenance.usefulContent?.mediaContentBindings,
        mediaContentDigest: renderDigest(
          input.plan.provenance.usefulContent?.mediaContentBindings,
        ),
        outputPath: "C:\\fixtures\\proxy.mp4",
        outputSha256: OUTPUT_SHA,
        outputBytes: OUTPUT_BYTES,
        durationUs: input.plan.actualDurationUs,
        width: input.preflight.configuration.width,
        height: input.preflight.configuration.height,
        fps: input.preflight.configuration.fps,
        subtitleMode: input.preflight.configuration.subtitleMode,
        quality: input.preflight.configuration.quality,
        rendererVersion: PROXY_RENDERER_VERSION,
        cacheHits: 0,
        renderedSegments: 1,
        createdAt: 1_700_000_000_300,
      };
      return {
        manifest: options.mutateManifest
          ? options.mutateManifest(manifest)
          : manifest,
        ffprobeDocument,
        observedOutput,
        signedReceipt: signRenderAttestationReceipt({
          request: input.request,
          output: observedOutput,
          startedAt: "2026-07-26T00:00:01.000Z",
          completedAt: "2026-07-26T00:00:02.000Z",
          keyId: "fixture-render-key",
          privateKey,
        }),
      };
    },
  };
  const editorialCase = fixtureCase();
  const evidenceBundle = fixtureEvidence(editorialCase);
  const input: EditorialDevExecutorInput = {
    runId: "dev-run-1",
    seed: 0x1234_abcd,
    case: editorialCase,
    expectedCaseDigestSha256: digestEditorialCases(editorialCase),
    datasetId: "dataset-dev-1",
    evidenceBundle,
    expectedEvidenceBundleDigestSha256: evidenceBundle.digest,
    expectedMaterialContentBindings: { [MATERIAL_ID]: MEDIA_SHA },
    expectedMediaSourceBindings: {
      [MATERIAL_ID]: editorialMaterialSourceBindingDigest(
        MATERIAL_ID,
        "C:\\fixtures\\source.mp4",
      ),
    },
    mediaSources: {
      [MATERIAL_ID]: {
        sourcePath: "C:\\fixtures\\source.mp4",
        mediaSha256: MEDIA_SHA,
        bytes: MEDIA_BYTES,
        durationUs: 5_000_000,
        ffprobeDigestSha256: SOURCE_FFPROBE_SHA,
      },
    },
    goal: "剪出完整的五秒事件",
    targetDurationUs: 5_000_000,
    canvas: { width: 1_920, height: 1_080, fps: 30 },
    planId: "dev-plan-1",
    sessionId: "dev-session-1",
    generatedAt: 1_700_000_000_100,
    curatorAssessedAt: 1_700_000_000_100,
    criticCreatedAt: 1_700_000_000_200,
    minimumUsefulContentRecall: 0.85,
    methodologyIds: ["R-VLOG-001"],
    curatorModel: {
      provider: "fixture-provider",
      model: "fixture-curator",
      revision: "curator-r1",
    },
    plannerModel: {
      provider: "fixture-provider",
      model: "fixture-planner",
      revision: "planner-r1",
    },
    criticIdentity: createEditScriptCriticExecutionIdentity({
      provider: "fixture-critic-provider",
      model: "fixture-critic",
      revision: "critic-r1",
    }),
    sampling: { temperature: 0, top_p: 1 },
    render: {
      quality: "proxy",
      subtitleMode: "external",
      requestId: "dev-run-1/render",
      requestedAt: "2026-07-26T00:00:00.000Z",
      executor,
      trustedPublicKeys,
      trustStoreDigestSha256,
    },
    jsonAdapter,
    renderer,
    signal: options.abortAtStage ? controller.signal : undefined,
  };
  return { input, calls, requests, controller };
}

describe("editorial Dev machine executor", () => {
  it("runs the exact machine chain, propagates one seed, and stops awaiting human review", async () => {
    const fixture = harness();
    const result = await executeEditorialDevMachineChain(fixture.input);

    expect(fixture.calls).toEqual([
      "curator",
      "planner",
      "critic",
      "preflight",
      "render",
    ]);
    expect(fixture.requests.map((request) => request.seed)).toEqual([
      fixture.input.seed,
      fixture.input.seed,
      fixture.input.seed,
    ]);
    expect(fixture.requests.every((request) =>
      request.responseFormat.type === "json_schema"
      && request.inputDigestSha256.length === 64)).toBe(true);
    expect(result).toMatchObject({
      split: "dev",
      status: "awaiting_human_review",
      completed: false,
      humanReviewRequired: true,
      seed: fixture.input.seed,
      render: {
        trustStoreDigestSha256:
          fixture.input.render.trustStoreDigestSha256,
      },
    });
    expect(result.artifacts.edit_plan.provenance).toMatchObject({
      plannerProvider: "fixture-provider",
      plannerModel: "fixture-planner",
      plannerRevision: "planner-r1",
      plannerSeed: fixture.input.seed,
      plannerInputDigest: result.planner.inputDigestSha256,
      plannerOutput: {
        promptDigestSha256: result.planner.promptDigestSha256,
        inputDigestSha256: result.planner.inputDigestSha256,
        seed: fixture.input.seed,
        provider: "fixture-provider",
        model: "fixture-planner",
        revision: "planner-r1",
      },
    });
    const curatorExecution =
      result.artifacts.useful_inventory.curatorExecution!;
    const plannerExecution =
      result.artifacts.edit_plan.provenance.plannerExecution!;
    const criticExecution =
      result.artifacts.script_evaluation.criticExecution!;
    expect([
      curatorExecution.stage,
      plannerExecution.stage,
      criticExecution.stage,
    ]).toEqual(["curator", "planner", "critic"]);
    expect([
      curatorExecution.seed,
      plannerExecution.seed,
      criticExecution.seed,
    ]).toEqual([
      fixture.input.seed,
      fixture.input.seed,
      fixture.input.seed,
    ]);
    expect(curatorExecution).toMatchObject({
      schemaVersion: "clipiq.editorial-model-execution-trace/v1",
      operatorDeclaredIdentity: fixture.input.curatorModel,
      serverReportedModel: {
        status: "available",
        source: "response.model",
        model: fixture.input.curatorModel.model,
      },
      upstreamBindings: {
        evidenceBundleDigestSha256:
          fixture.input.expectedEvidenceBundleDigestSha256,
        mediaContentBindingsDigestSha256:
          expect.stringMatching(/^[a-f0-9]{64}$/),
      },
      parsedOutput: curatorResponse(),
      promptDigestSha256: fixture.requests[0].promptDigestSha256,
      inputDigestSha256: fixture.requests[0].inputDigestSha256,
      outputDigestSha256: expect.stringMatching(/^[a-f0-9]{64}$/),
      executionDigestSha256: expect.stringMatching(/^[a-f0-9]{64}$/),
    });
    expect(plannerExecution).toMatchObject({
      operatorDeclaredIdentity: fixture.input.plannerModel,
      serverReportedModel: {
        status: "available",
        source: "response.model",
        model: fixture.input.plannerModel.model,
      },
      upstreamBindings: {
        evidenceBundleDigestSha256:
          fixture.input.expectedEvidenceBundleDigestSha256,
        inventoryDigestSha256:
          result.artifacts.useful_inventory.digest,
        curatorOutputDigestSha256:
          curatorExecution.outputDigestSha256,
      },
      parsedOutput: plannerResponse(),
    });
    expect(criticExecution).toMatchObject({
      operatorDeclaredIdentity: {
        provider: fixture.input.criticIdentity.provider,
        model: fixture.input.criticIdentity.model,
        revision: fixture.input.criticIdentity.revision,
      },
      serverReportedModel: {
        status: "available",
        source: "response.model",
        model: fixture.input.criticIdentity.model,
      },
      upstreamBindings: {
        editScriptSha256: result.artifacts.edit_script.sha256,
        inventoryDigestSha256:
          result.artifacts.useful_inventory.digest,
        plannerOutputDigestSha256:
          plannerExecution.outputDigestSha256,
      },
      parsedOutput: criticResponse(),
    });
    expect(result.artifacts.edit_plan.provenance).toMatchObject({
      plannerProvider:
        plannerExecution.operatorDeclaredIdentity.provider,
      plannerModel: plannerExecution.operatorDeclaredIdentity.model,
      plannerRevision:
        plannerExecution.operatorDeclaredIdentity.revision,
      plannerSeed: plannerExecution.seed,
      plannerInputDigest: plannerExecution.inputDigestSha256,
    });
    expect(result.artifacts.script_evaluation.generatedBy).toMatchObject(
      criticExecution.operatorDeclaredIdentity,
    );
    expect(Object.isFrozen(curatorExecution)).toBe(true);
    expect(Object.isFrozen(plannerExecution)).toBe(true);
    expect(Object.isFrozen(criticExecution)).toBe(true);
    expect(Object.isFrozen(curatorExecution.parsedOutput)).toBe(true);
    expect(Object.isFrozen(plannerExecution.parsedOutput)).toBe(true);
    expect(Object.isFrozen(criticExecution.parsedOutput)).toBe(true);
    expect(Object.keys(result.artifacts)).toEqual([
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
    expect(result.critic.independentFromPlanner).toBe(true);
  });

  it("rejects unavailable or drifting response.model reports in the formal chain", async () => {
    const unavailable = harness({
      serverReportedModels: {
        curator: {
          status: "unavailable",
          source: "response.model",
          reason: "response_model_missing",
        },
      },
    });
    await expect(
      executeEditorialDevMachineChain(unavailable.input),
    ).rejects.toThrow("requires response.model");
    expect(unavailable.calls).toEqual(["curator"]);

    const drift = harness({
      serverReportedModels: {
        curator: {
          status: "available",
          source: "response.model",
          model: "different-model",
        },
      },
    });
    await expect(
      executeEditorialDevMachineChain(drift.input),
    ).rejects.toThrow("does not exactly match");
    expect(drift.calls).toEqual(["curator"]);
  });

  it("keeps inventory and script semantic digests stable when only execution identity changes", async () => {
    const first = harness();
    const second = harness();
    second.input.curatorModel.revision = "curator-r2";
    second.input.plannerModel.revision = "planner-r2";
    second.input.criticIdentity =
      createEditScriptCriticExecutionIdentity({
        provider: "fixture-critic-provider",
        model: "fixture-critic",
        revision: "critic-r2",
      });

    const [left, right] = await Promise.all([
      executeEditorialDevMachineChain(first.input),
      executeEditorialDevMachineChain(second.input),
    ]);

    expect(right.artifacts.useful_inventory.digest).toBe(
      left.artifacts.useful_inventory.digest,
    );
    expect(right.artifacts.edit_script.sha256).toBe(
      left.artifacts.edit_script.sha256,
    );
    expect(
      right.artifacts.useful_inventory.curatorExecution
        ?.executionDigestSha256,
    ).not.toBe(
      left.artifacts.useful_inventory.curatorExecution
        ?.executionDigestSha256,
    );
  });

  it("rejects non-Dev split and uint32 violations before every adapter", async () => {
    const splitFixture = harness();
    splitFixture.input.case = {
      ...splitFixture.input.case,
      split: "holdout",
    };
    await expect(
      executeEditorialDevMachineChain(splitFixture.input),
    ).rejects.toThrow("只允许执行 split=dev");
    expect(splitFixture.calls).toEqual([]);

    const seedFixture = harness();
    seedFixture.input.seed = UINT32_MAX_FOR_TEST + 1;
    await expect(
      executeEditorialDevMachineChain(seedFixture.input),
    ).rejects.toThrow("uint32");
    expect(seedFixture.calls).toEqual([]);
  });

  it("rejects accessor or hidden sampling fields before every adapter", async () => {
    const accessorSampling = harness();
    Object.defineProperty(
      accessorSampling.input.sampling,
      "temperature",
      {
        configurable: true,
        enumerable: true,
        get: () => 0,
      },
    );
    await expect(
      executeEditorialDevMachineChain(accessorSampling.input),
    ).rejects.toThrow(/data field/);
    expect(accessorSampling.calls).toEqual([]);

    const symbolSampling = harness();
    Object.defineProperty(
      symbolSampling.input.sampling,
      Symbol("attacker"),
      {
        configurable: true,
        enumerable: true,
        value: "unbound",
      },
    );
    await expect(
      executeEditorialDevMachineChain(symbolSampling.input),
    ).rejects.toThrow(/symbol field/);
    expect(symbolSampling.calls).toEqual([]);
  });

  it("rejects evidence and media drift before Curator/Planner/Critic/render", async () => {
    const evidenceFixture = harness();
    evidenceFixture.input.evidenceBundle = {
      ...evidenceFixture.input.evidenceBundle,
      caseId: "dev-case-drift",
    };
    await expect(
      executeEditorialDevMachineChain(evidenceFixture.input),
    ).rejects.toThrow("外置冻结 digest");
    expect(evidenceFixture.calls).toEqual([]);

    const mediaFixture = harness();
    mediaFixture.input.mediaSources[MATERIAL_ID] = {
      ...mediaFixture.input.mediaSources[MATERIAL_ID],
      mediaSha256: "f".repeat(64),
    };
    await expect(
      executeEditorialDevMachineChain(mediaFixture.input),
    ).rejects.toThrow("冻结内容 SHA");
    expect(mediaFixture.calls).toEqual([]);
  });

  it("fails closed on invalid Planner output before Critic or renderer", async () => {
    const fixture = harness({
      planner: {
        ...plannerResponse(),
        selections: [{
          ...plannerResponse().selections[0],
          candidateId: "unknown-candidate",
        }],
      },
    });
    await expect(
      executeEditorialDevMachineChain(fixture.input),
    ).rejects.toThrow("Planner 输出无效");
    expect(fixture.calls).toEqual(["curator", "planner"]);
  });

  it("rejects a formal useful-content threshold below 0.85 before adapters", async () => {
    const fixture = harness();
    fixture.input.minimumUsefulContentRecall = 0.8;
    await expect(
      executeEditorialDevMachineChain(fixture.input),
    ).rejects.toThrow("[0.85, 1]");
    expect(fixture.calls).toEqual([]);
  });

  it("fails closed on Critic evidence drift before renderer preflight", async () => {
    const fixture = harness({
      critic: {
        ...criticResponse(),
        issues: [{
          id: "issue-1",
          dimension: "clipSelection",
          severity: "major",
          claim: "伪造引用",
          relatedClipIds: [],
          relatedCandidateIds: ["unknown-candidate"],
          relatedVideoIds: [],
          confidence: 0.9,
        }],
      },
    });
    await expect(
      executeEditorialDevMachineChain(fixture.input),
    ).rejects.toThrow("冻结证据外 candidate");
    expect(fixture.calls).toEqual(["curator", "planner", "critic"]);
  });

  it("rejects preflight plan drift without invoking render", async () => {
    const fixture = harness({
      mutatePreflight: (preflight) => ({
        ...preflight,
        plan: {
          ...preflight.plan,
          planSha256: "e".repeat(64),
        },
      }),
    });
    await expect(
      executeEditorialDevMachineChain(fixture.input),
    ).rejects.toThrow("EditPlan 身份发生漂移");
    expect(fixture.calls).toEqual([
      "curator",
      "planner",
      "critic",
      "preflight",
    ]);
  });

  it("rejects a source path alias that is not bound by the frozen run plan", async () => {
    const fixture = harness();
    fixture.input.mediaSources[MATERIAL_ID].sourcePath =
      "C:\\fixtures\\alias\\source.mp4";
    await expect(
      executeEditorialDevMachineChain(fixture.input),
    ).rejects.toThrow(/source binding/);
    expect(fixture.calls).toEqual([]);
  });

  it("rejects a valid but unfrozen render trust store before model execution", async () => {
    const fixture = harness();
    const replacement = generateKeyPairSync("ed25519");
    fixture.input.render.trustedPublicKeys = [{
      ...fixture.input.render.trustedPublicKeys[0],
      publicKey: replacement.publicKey,
    }];
    await expect(
      executeEditorialDevMachineChain(fixture.input),
    ).rejects.toThrow(/trust store.*digest/);
    expect(fixture.calls).toEqual([]);
  });

  it("rejects renderer output drift instead of publishing a machine chain", async () => {
    const fixture = harness({
      mutateManifest: (manifest) => ({
        ...manifest,
        outputSha256: "f".repeat(64),
      }),
    });
    await expect(
      executeEditorialDevMachineChain(fixture.input),
    ).rejects.toThrow("manifest 未精确绑定");
    expect(fixture.calls.at(-1)).toBe("render");
  });

  it("rejects an output FFprobe document that cannot describe the rendered file", async () => {
    const fixture = harness({
      mutateFfprobeDocument: (document) => ({
        ...document,
        streams: document.streams.map(
          (stream: Record<string, unknown>) => {
            const { width: _width, ...withoutWidth } = stream;
            return withoutWidth;
          },
        ),
      }),
    });
    await expect(
      executeEditorialDevMachineChain(fixture.input),
    ).rejects.toThrow(/FFprobe document/);
    expect(fixture.calls.at(-1)).toBe("render");
  });

  it("honors AbortSignal between adapters", async () => {
    const fixture = harness({ abortAtStage: "planner" });
    await expect(
      executeEditorialDevMachineChain(fixture.input),
    ).rejects.toMatchObject({ name: "AbortError" });
    expect(fixture.calls).toEqual(["curator", "planner"]);
  });

  it("records same-model Critic independence as false without claiming completion", async () => {
    const fixture = harness();
    fixture.input.criticIdentity = createEditScriptCriticExecutionIdentity({
      provider: fixture.input.plannerModel.provider,
      model: fixture.input.plannerModel.model,
      revision: fixture.input.plannerModel.revision,
    });
    const result = await executeEditorialDevMachineChain(fixture.input);
    expect(result.critic.independentFromPlanner).toBe(false);
    expect(result).toMatchObject({
      status: "awaiting_human_review",
      completed: false,
    });
  });
});

const UINT32_MAX_FOR_TEST = 0xffff_ffff;
