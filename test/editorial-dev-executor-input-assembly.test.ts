import { generateKeyPairSync } from "node:crypto";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  assembleEditorialDevExecutorInput,
  loadRenderTrustStore,
} from "../scripts/evaluate-editorial";
import {
  digestEditorialCases,
  type EditorialCase,
} from "../electron/editorial/editorial-cases";
import {
  buildEditorialEvidenceBundle,
  digestEditorialEvidenceSourceArtifacts,
  type EditorialEvidenceBundle,
} from "../electron/editorial/editorial-evidence-bundle";
import {
  normalizeEditorialDevMachineConfiguration,
} from "../electron/editorial/editorial-dev-machine-contract";
import type {
  EditorialDevJsonAdapter,
  EditorialDevRendererAdapter,
} from "../electron/editorial/editorial-dev-executor";
import {
  editorialMaterialSourceBindingDigest,
  editorialMediaProbeAttestationDigest,
  type EditorialEvaluationRunPlanEntry,
} from "../electron/editorial/editorial-evaluation-runner";
import type {
  EditorialDevMachineCoordinatorPreflight,
} from "../electron/editorial/editorial-dev-run-coordinator";
import {
  createEditorialLocalJsonRuntimeDescriptor,
  type EditorialLocalJsonRuntimeDescriptor,
  type EditorialLocalJsonRuntimeDescriptorPayload,
} from "../electron/editorial/editorial-local-json-runtime";
import type {
  EditorialLocalRenderRuntimeDescriptor,
} from "../electron/editorial/editorial-local-render-runtime";
import {
  createEditScriptCriticExecutionIdentity,
} from "../electron/editing/edit-script-reviewer";
import type {
  VlogEvaluationMediaProbe,
} from "../electron/editing/vlog-evaluation-dataset";

const MATERIAL_KEY = "assembly-material-1";
const MEDIA_SHA256 = "1".repeat(64);
const MEDIA_BYTES = 12_345;
const MEDIA_DURATION_US = 5_000_000;
const SOURCE_PATH = path.resolve(
  "test",
  "fixtures",
  "assembly-source.mp4",
);
const PLAN_DIGEST = "2".repeat(64);
const RUN_ID = "assembly-run-1";
const SEED = 17;

type AssemblyInput = Parameters<
  typeof assembleEditorialDevExecutorInput
>[0];

function available<T>(value: T): { status: "available"; value: T } {
  return { status: "available", value };
}

function unavailable<T>(reason: string): {
  status: "unavailable";
  reason: string;
} {
  return { status: "unavailable", reason };
}

function editorialCase(): EditorialCase {
  return {
    id: "assembly-case-1",
    title: "Assembly fixture",
    split: "dev",
    eventKey: "assembly-event-1",
    materialKeys: [MATERIAL_KEY],
    ranges: [{
      id: "assembly-range-1",
      materialKey: MATERIAL_KEY,
      startSec: 0,
      endSec: 5,
      description: "A complete event.",
    }],
    mustKeepRangeIds: ["assembly-range-1"],
    suggestedDeleteRangeIds: [],
    storyBeats: [{
      id: "assembly-beat-1",
      role: "setup",
      rangeIds: ["assembly-range-1"],
      summary: "The event begins.",
    }],
    techniques: { available: [], unavailable: [] },
    setupPayoffPairs: [],
    reversals: [],
    brollPairs: [],
    cutPoints: [],
    musicWindows: [],
    humanReference: {
      summary: "Keep the complete event.",
      notes: [],
      frameAccurateReplicationRequired: false,
    },
  };
}

function evidenceBundle(
  selectedCase: EditorialCase,
): EditorialEvidenceBundle {
  const sourceArtifacts = [{
    id: "assembly-analysis-1",
    kind: "analysis_result" as const,
    sha256: "3".repeat(64),
  }];
  return buildEditorialEvidenceBundle({
    version: 1,
    id: "assembly-evidence-1",
    datasetId: "assembly-dataset-1",
    caseId: selectedCase.id,
    caseDigest: digestEditorialCases(selectedCase),
    materialContentBindings: { [MATERIAL_KEY]: MEDIA_SHA256 },
    generatedBy: {
      pipelineVersion: "assembly-pipeline-v1",
      provider: "fixture",
      model: "fixture-analysis",
      revision: "fixture-analysis-r1",
      promptVersion: "assembly-prompt-v1",
      analysisInputDigest: "4".repeat(64),
      analysisOutputDigest:
        digestEditorialEvidenceSourceArtifacts(sourceArtifacts),
    },
    sourceArtifacts,
    evidence: [{
      id: "assembly-evidence-node-1",
      kind: "analysis_node",
      videoId: MATERIAL_KEY,
      startUs: 0,
      endUs: MEDIA_DURATION_US,
      text: "The subject completes the action.",
      confidence: 0.95,
      sourceArtifactId: "assembly-analysis-1",
    }],
    shots: [{
      shotId: "assembly-shot-1",
      videoId: MATERIAL_KEY,
      startUs: 0,
      endUs: MEDIA_DURATION_US,
      description: "The complete action.",
      evidenceIds: ["assembly-evidence-node-1"],
    }],
    candidates: [{
      candidateId: "assembly-candidate-1",
      shotId: "assembly-shot-1",
      videoId: MATERIAL_KEY,
      startUs: 0,
      endUs: MEDIA_DURATION_US,
      description: "The complete action.",
      boundaryReason: "shot",
      evidenceIds: ["assembly-evidence-node-1"],
    }],
    frozenAt: 1_700_000_000_000,
  });
}

function mediaProbe(): VlogEvaluationMediaProbe {
  return {
    materialKey: MATERIAL_KEY,
    absolutePath: SOURCE_PATH,
    exists: true,
    durationSec: MEDIA_DURATION_US / 1_000_000,
    sizeBytes: MEDIA_BYTES,
    averageBitrateMbps: 2,
    width: 1_920,
    height: 1_080,
    fps: 30,
    codec: "h264",
    bitDepth: 8,
    hasAudio: true,
    audioChannels: 2,
    sha256: MEDIA_SHA256,
  };
}

function modelRuntime(
  overrides: Partial<Record<
    "curator" | "planner" | "critic",
    Partial<EditorialLocalJsonRuntimeDescriptorPayload[
      "stages"
    ]["curator"]["identity"]>
  >> = {},
): EditorialLocalJsonRuntimeDescriptor {
  const stage = (
    name: "curator" | "planner" | "critic",
  ): EditorialLocalJsonRuntimeDescriptorPayload["stages"]["curator"] => {
    const modelKey = `assembly-${name}`;
    return {
      identity: {
        provider: "local_llama",
        model: modelKey,
        revision: `assembly-${name}-r1`,
        ...overrides[name],
      },
      modelKey,
      contextSize: 8_192,
    };
  };
  return createEditorialLocalJsonRuntimeDescriptor({
    schemaVersion: "clipiq.editorial-local-json-runtime/v1",
    runtime: "llama-manager",
    endpointType: "openai_chat_completions",
    stages: {
      curator: stage("curator"),
      planner: stage("planner"),
      critic: stage("critic"),
    },
  });
}

const RENDER_EXECUTOR = {
  executorId: "assembly-renderer",
  executorVersion: "1.0.0",
  buildSha256: "5".repeat(64),
  configurationSha256: "6".repeat(64),
};

function renderRuntime(): EditorialLocalRenderRuntimeDescriptor {
  return {
    version: 1,
    digest: "7".repeat(64),
    ffmpegPath: path.resolve("bin", "assembly-ffmpeg"),
    ffprobePath: path.resolve("bin", "assembly-ffprobe"),
    outputRoot: path.resolve("tmp", "assembly-output"),
    cacheRoot: path.resolve("tmp", "assembly-cache"),
    ledgerRoot: path.resolve("tmp", "assembly-ledger"),
    signingKeyId: "assembly-render-key",
    executorIdentity: { ...RENDER_EXECUTOR },
  };
}

function renderTrustStore() {
  const { publicKey } = generateKeyPairSync("ed25519");
  return loadRenderTrustStore({
    version: 1,
    keys: [{
      keyId: "assembly-render-key",
      executor: { ...RENDER_EXECUTOR },
      publicKeyPem: publicKey.export({
        type: "spki",
        format: "pem",
      }).toString(),
    }],
  });
}

const jsonAdapter: EditorialDevJsonAdapter = {
  async generateJson() {
    throw new Error("assembly test must not invoke the JSON adapter");
  },
};

const renderer: EditorialDevRendererAdapter = {
  async preflight() {
    throw new Error("assembly test must not invoke renderer.preflight");
  },
  async render() {
    throw new Error("assembly test must not invoke renderer.render");
  },
};

function fixture(): AssemblyInput {
  const selectedCase = editorialCase();
  const evidence = evidenceBundle(selectedCase);
  const probe = mediaProbe();
  const runtime = modelRuntime();
  const trustStore = renderTrustStore();
  const ffprobeDigestSha256 =
    editorialMediaProbeAttestationDigest(probe);
  const sourceBinding = editorialMaterialSourceBindingDigest(
    MATERIAL_KEY,
    SOURCE_PATH,
  );
  const machineConfiguration =
    normalizeEditorialDevMachineConfiguration({
      version: 1,
      planId: "assembly-plan-1",
      sessionId: "assembly-session-1",
      generatedAt: 1_700_000_000_100,
      curatorAssessedAt: 1_700_000_000_101,
      criticCreatedAt: 1_700_000_000_102,
      goal: "Cut a complete evidence-bound event.",
      targetDurationUs: MEDIA_DURATION_US,
      canvas: { width: 1_920, height: 1_080, fps: 30 },
      minimumUsefulContentRecall: 0.85,
      methodologyIds: ["R-VLOG-001"],
      sampling: { temperature: 0, topP: 1 },
      render: {
        quality: "proxy",
        subtitleMode: "external",
        requestId: "assembly-render-request-1",
        requestedAt: "2026-07-27T00:00:00.000Z",
        executor: { ...RENDER_EXECUTOR },
      },
    });
  const target: EditorialEvaluationRunPlanEntry = {
    runId: RUN_ID,
    ordinal: 0,
    caseId: selectedCase.id,
    split: "dev",
    eventKey: selectedCase.eventKey,
    seed: SEED,
    materialKeys: [MATERIAL_KEY],
    caseDigest: digestEditorialCases(selectedCase),
    materialManifestDigest: "8".repeat(64),
    mediaContentDigest: available("9".repeat(64)),
    mediaContentBindings: available({
      [MATERIAL_KEY]: MEDIA_SHA256,
    }),
    renderSourceIdentities: available({
      [MATERIAL_KEY]: {
        mediaSha256: MEDIA_SHA256,
        bytes: MEDIA_BYTES,
        ffprobeDigestSha256,
      },
    }),
    mediaProbeDigest: available("a".repeat(64)),
    mediaSourceBindings: available({
      [MATERIAL_KEY]: sourceBinding,
    }),
    mediaDurationsUs: available({
      [MATERIAL_KEY]: MEDIA_DURATION_US,
    }),
    mediaWorkload: available({
      totalBytes: MEDIA_BYTES,
      totalDurationSec: MEDIA_DURATION_US / 1_000_000,
      estimatedSourceFrames: 150,
    }),
    cacheState: available("unknown"),
    machineChainConfiguration: available(machineConfiguration),
    machineChainConfigurationDigest: available("b".repeat(64)),
    evidenceBundleDigest: available(evidence.digest),
    plannerIdentityDigest: available(
      digestEditorialCases(runtime.stages.planner.identity),
    ),
    curatorIdentityDigest: available(
      digestEditorialCases(runtime.stages.curator.identity),
    ),
    criticIdentityDigest: available(
      createEditScriptCriticExecutionIdentity(
        runtime.stages.critic.identity,
      ).digest,
    ),
    renderTrustStoreDigest: available(trustStore.identity.digest),
    humanReviewTrustStoreDigest: unavailable(
      "Human review is not part of machine assembly.",
    ),
  };
  const preflight = {
    version: 1,
    planDigest: PLAN_DIGEST,
    target,
    targetCheckpoint: {
      runId: RUN_ID,
      status: "planned",
      attempt: 0,
      stageMeasurements: [],
      artifacts: [],
    },
    attempt: 1,
    startedAt: "2026-07-27T00:00:01.000Z",
    checkpointTemplate: {
      version: 1,
      planDigest: PLAN_DIGEST,
      updatedAt: "2026-07-27T00:00:01.000Z",
      runs: [{
        runId: RUN_ID,
        status: "planned",
        attempt: 0,
        stageMeasurements: [],
        artifacts: [],
      }],
    },
    classification: {
      planned: [RUN_ID],
      running: [],
      awaiting_human_review: [],
      completed: [],
      failed: [],
      cancelled: [],
    },
    eligibility: {
      eligible: true,
      errors: [],
      cacheState: "unknown",
    },
    probe: {
      planDigest: PLAN_DIGEST,
      runId: RUN_ID,
      ordinal: 0,
      caseId: selectedCase.id,
      seed: SEED,
    },
  } satisfies EditorialDevMachineCoordinatorPreflight;
  return {
    preflight,
    datasetId: "assembly-dataset-1",
    editorialCase: selectedCase,
    evidenceBundle: evidence,
    mediaProbes: [probe],
    modelRuntime: runtime,
    renderRuntime: renderRuntime(),
    renderTrustStore: trustStore,
    jsonAdapter,
    renderer,
    signal: new AbortController().signal,
  };
}

function requireAvailable<T>(
  value: { status: "available"; value: T } | {
    status: "unavailable";
    reason: string;
  },
): T {
  if (value.status !== "available") {
    throw new Error(value.reason);
  }
  return value.value;
}

describe("assembleEditorialDevExecutorInput", () => {
  it("assembles the exact pinned case, runtime, trust, and media identities", () => {
    const input = fixture();
    const target = input.preflight.target;
    const configuration = requireAvailable(
      target.machineChainConfiguration,
    );
    const contentBindings = requireAvailable(
      target.mediaContentBindings,
    );
    const sourceBindings = requireAvailable(
      target.mediaSourceBindings,
    );
    const sourceIdentities = requireAvailable(
      target.renderSourceIdentities,
    );
    const model = input.modelRuntime;

    const result = assembleEditorialDevExecutorInput(input);

    expect(result).toEqual({
      runId: RUN_ID,
      seed: SEED,
      case: input.editorialCase,
      expectedCaseDigestSha256: target.caseDigest,
      datasetId: input.datasetId,
      evidenceBundle: input.evidenceBundle,
      expectedEvidenceBundleDigestSha256: input.evidenceBundle.digest,
      expectedMaterialContentBindings: contentBindings,
      expectedMediaSourceBindings: sourceBindings,
      mediaSources: {
        [MATERIAL_KEY]: {
          sourcePath: SOURCE_PATH,
          mediaSha256: MEDIA_SHA256,
          bytes: MEDIA_BYTES,
          durationUs: MEDIA_DURATION_US,
          ffprobeDigestSha256:
            sourceIdentities[MATERIAL_KEY].ffprobeDigestSha256,
        },
      },
      goal: configuration.goal,
      targetDurationUs: configuration.targetDurationUs,
      canvas: configuration.canvas,
      planId: configuration.planId,
      sessionId: configuration.sessionId,
      generatedAt: configuration.generatedAt,
      curatorAssessedAt: configuration.curatorAssessedAt,
      criticCreatedAt: configuration.criticCreatedAt,
      minimumUsefulContentRecall:
        configuration.minimumUsefulContentRecall,
      methodologyIds: configuration.methodologyIds,
      curatorModel: model.stages.curator.identity,
      plannerModel: model.stages.planner.identity,
      criticIdentity: createEditScriptCriticExecutionIdentity(
        model.stages.critic.identity,
      ),
      sampling: configuration.sampling,
      render: {
        quality: configuration.render.quality,
        subtitleMode: configuration.render.subtitleMode,
        requestId: configuration.render.requestId,
        requestedAt: configuration.render.requestedAt,
        executor: configuration.render.executor,
        trustedPublicKeys:
          input.renderTrustStore.trustedPublicKeys,
        trustStoreDigestSha256:
          input.renderTrustStore.identity.digest,
      },
      jsonAdapter,
      renderer,
      signal: input.signal,
    });
    expect(result.jsonAdapter).toBe(jsonAdapter);
    expect(result.renderer).toBe(renderer);
    expect(result.signal).toBe(input.signal);
  });

  it.each([
    ["case id", (value: AssemblyInput) => {
      value.editorialCase = {
        ...value.editorialCase,
        id: "different-case",
      };
    }],
    ["case split", (value: AssemblyInput) => {
      value.editorialCase = {
        ...value.editorialCase,
        split: "stress",
      };
    }],
    ["case digest", (value: AssemblyInput) => {
      value.editorialCase = {
        ...value.editorialCase,
        title: "Changed after planning",
      };
    }],
  ])("rejects a mismatched %s", (_label, attack) => {
    const input = fixture();
    attack(input);
    expect(() =>
      assembleEditorialDevExecutorInput(input),
    ).toThrow(/selected editorial case does not exactly match/);
  });

  it.each([
    ["digest", (value: AssemblyInput) => {
      value.evidenceBundle = {
        ...value.evidenceBundle,
        digest: "f".repeat(64),
      };
    }],
    ["dataset", (value: AssemblyInput) => {
      value.evidenceBundle = {
        ...value.evidenceBundle,
        datasetId: "different-dataset",
      };
    }],
    ["content binding", (value: AssemblyInput) => {
      value.evidenceBundle = {
        ...value.evidenceBundle,
        materialContentBindings: {
          [MATERIAL_KEY]: "e".repeat(64),
        },
      };
    }],
  ])("rejects a mismatched evidence %s", (_label, attack) => {
    const input = fixture();
    attack(input);
    expect(() =>
      assembleEditorialDevExecutorInput(input),
    ).toThrow(/evidence bundle identity does not match/);
  });

  it.each([
    "curator",
    "planner",
    "critic",
  ] as const)(
    "rejects a %s runtime identity not pinned by the RunPlan",
    (stage) => {
      const input = fixture();
      input.modelRuntime = modelRuntime({
        [stage]: { revision: `drifted-${stage}-revision` },
      });
      expect(() =>
        assembleEditorialDevExecutorInput(input),
      ).toThrow(/local model runtime identities do not match/);
    },
  );

  it.each([
    ["executorId", "different-renderer"],
    ["executorVersion", "2.0.0"],
    ["buildSha256", "c".repeat(64)],
    ["configurationSha256", "d".repeat(64)],
  ] as const)(
    "rejects render executor %s drift",
    (field, replacement) => {
      const input = fixture();
      input.renderRuntime = {
        ...input.renderRuntime,
        executorIdentity: {
          ...input.renderRuntime.executorIdentity,
          [field]: replacement,
        },
      };
      expect(() =>
        assembleEditorialDevExecutorInput(input),
      ).toThrow(/render runtime executor does not match/);
    },
  );

  it("rejects a render trust store not pinned by the RunPlan", () => {
    const input = fixture();
    input.renderTrustStore = renderTrustStore();
    expect(() =>
      assembleEditorialDevExecutorInput(input),
    ).toThrow(/render trust store does not match/);
  });

  it.each([
    ["missing probe", (value: AssemblyInput) => {
      value.mediaProbes = [];
    }],
    ["duplicate probe", (value: AssemblyInput) => {
      value.mediaProbes = [
        value.mediaProbes[0],
        value.mediaProbes[0],
      ];
    }],
    ["content digest", (value: AssemblyInput) => {
      value.mediaProbes = [{
        ...value.mediaProbes[0],
        sha256: "e".repeat(64),
      }];
    }],
    ["source bytes", (value: AssemblyInput) => {
      value.mediaProbes = [{
        ...value.mediaProbes[0],
        sizeBytes: MEDIA_BYTES + 1,
      }];
    }],
    ["FFprobe attestation", (value: AssemblyInput) => {
      value.mediaProbes = [{
        ...value.mediaProbes[0],
        codec: "hevc",
      }];
    }],
    ["source binding", (value: AssemblyInput) => {
      value.mediaProbes = [{
        ...value.mediaProbes[0],
        absolutePath: path.resolve(
          "test",
          "fixtures",
          "moved-source.mp4",
        ),
      }];
    }],
  ])("rejects media %s drift", (_label, attack) => {
    const input = fixture();
    attack(input);
    expect(() =>
      assembleEditorialDevExecutorInput(input),
    ).toThrow(/duplicate media probes|no longer matches its pinned media identity/);
  });
});
