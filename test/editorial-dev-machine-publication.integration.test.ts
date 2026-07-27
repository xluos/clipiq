import {
  createHash,
  generateKeyPairSync,
} from "node:crypto";
import { execFile } from "node:child_process";
import { promises as fs } from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";
import type {
  EditorialCase,
  EditorialCasesManifest,
} from "../electron/editorial/editorial-cases";
import {
  digestEditorialCases,
} from "../electron/editorial/editorial-cases";
import {
  buildEditorialEvidenceBundle,
  digestEditorialEvidenceSourceArtifacts,
  type EditorialEvidenceBundle,
} from "../electron/editorial/editorial-evidence-bundle";
import {
  type EditorialDevExecutorInput,
  type EditorialDevRendererAdapter,
} from "../electron/editorial/editorial-dev-executor";
import {
  createEditorialOpenAIJsonAdapter,
} from "../electron/editorial/editorial-openai-json-adapter";
import {
  EDITORIAL_DEV_MACHINE_ARTIFACT_KINDS,
  executeAndPublishEditorialDevRun,
} from "../electron/editorial/editorial-dev-run-publisher";
import {
  createEditorialEvaluationCheckpoint,
  editorialMaterialSourceBindingDigest,
  inspectEditorialEvaluationCheckpoint,
  prepareEditorialEvaluation,
} from "../electron/editorial/editorial-evaluation-runner";
import {
  digestEditorialDevMachineConfigurationEntries,
  type EditorialEvaluationMachineChainConfiguration,
} from "../electron/editorial/editorial-dev-machine-contract";
import {
  type RenderExecutorIdentity,
} from "../electron/editorial/render-attestation";
import {
  digestEditorialMediaProbeIdentity,
  parseEditorialMediaProbeIdentity,
} from "../electron/editorial/media-probe-identity";
import {
  executeTrustedRender,
  type TrustedRenderOutputMeasurer,
} from "../electron/editorial/trusted-render-executor";
import {
  FileTrustedRenderRequestLedger,
} from "../electron/editorial/trusted-render-file-ledger";
import {
  createEditScriptCriticExecutionIdentity,
} from "../electron/editing/edit-script-reviewer";
import {
  candidateIdForShotWindow,
} from "../electron/editing/candidate-windows";
import {
  digestProxyFfprobeDocument,
  preflightEditPlanProxy,
  renderEditPlanProxy,
} from "../electron/editing/proxy-renderer";
import type {
  VlogEvaluationDatasetManifest,
  VlogEvaluationMediaProbe,
  VlogMaterialTrait,
} from "../electron/editing/vlog-evaluation-dataset";
import {
  loadRenderTrustStore,
  verifyCheckpointArtifacts,
} from "../scripts/evaluate-editorial";

const execFileAsync = promisify(execFile);
const moduleRequire = createRequire(import.meta.url);
const ffmpegPath = (
  moduleRequire("@ffmpeg-installer/ffmpeg") as { path: string }
).path;
const ffprobePath = (
  moduleRequire("ffprobe-static") as { path: string }
).path;

const MATERIAL_ID = "material-1";
const SHOT_ID = "dev-integration-shot-1";
const CANDIDATE_ID = candidateIdForShotWindow(
  SHOT_ID,
  0,
  1_000_000,
);
const USEFUL_CANDIDATE_ID = `${CANDIDATE_ID}::useful-1`;
const SEED = 0x1234_abcd;
const STARTED_AT = "2026-07-26T00:00:00.000Z";
const REQUESTED_AT = "2026-07-26T00:00:01.000Z";
const RENDER_REQUEST_ID = "dev-integration-render-request-1";
const RENDERED_AT = Date.parse("2026-07-26T00:00:02.000Z");
const UPDATED_AT = "2026-07-26T00:00:03.000Z";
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

function sha256Bytes(value: Buffer | string): string {
  return createHash("sha256").update(value).digest("hex");
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

async function probeJson(filePath: string): Promise<unknown> {
  const result = await execFileAsync(ffprobePath, [
    "-v", "error",
    "-show_streams",
    "-show_format",
    "-of", "json",
    filePath,
  ], {
    encoding: "utf8",
    windowsHide: true,
  });
  return JSON.parse(result.stdout);
}

async function fileIdentity(filePath: string): Promise<{
  sha256: string;
  bytes: number;
}> {
  const bytes = await fs.readFile(filePath);
  return {
    sha256: sha256Bytes(bytes),
    bytes: bytes.length,
  };
}

function fixtureCase(input: {
  id: string;
  split: EditorialCase["split"];
  eventKey: string;
  materialKey: string;
  authenticReversal: boolean;
}): EditorialCase {
  const range = (name: string): string => `${input.id}-${name}`;
  return {
    id: input.id,
    title: "Dev integration fixture",
    split: input.split,
    eventKey: input.eventKey,
    materialKeys: [input.materialKey],
    ...(input.split === "stress"
      ? { stressors: ["strong_noise" as const] }
      : {}),
    ranges: [
      {
        id: range("setup"),
        materialKey: input.materialKey,
        startSec: 0,
        endSec: 0.08,
        description: "目标。",
      },
      {
        id: range("obstacle"),
        materialKey: input.materialKey,
        startSec: 0.1,
        endSec: 0.18,
        description: "阻碍。",
      },
      {
        id: range("turn"),
        materialKey: input.materialKey,
        startSec: 0.2,
        endSec: 0.28,
        description: "转折。",
      },
      {
        id: range("result"),
        materialKey: input.materialKey,
        startSec: 0.3,
        endSec: 0.38,
        description: "结果。",
      },
      {
        id: range("reaction"),
        materialKey: input.materialKey,
        startSec: 0.4,
        endSec: 0.48,
        description: "反应。",
      },
      {
        id: range("ending"),
        materialKey: input.materialKey,
        startSec: 0.5,
        endSec: 0.58,
        description: "收束。",
      },
      {
        id: range("delete"),
        materialKey: input.materialKey,
        startSec: 0.6,
        endSec: 0.68,
        description: "删除。",
      },
      {
        id: range("broll"),
        materialKey: input.materialKey,
        startSec: 0.7,
        endSec: 0.78,
        description: "相关空镜。",
      },
      {
        id: range("decoy"),
        materialKey: input.materialKey,
        startSec: 0.8,
        endSec: 0.88,
        description: "无关空镜。",
      },
    ],
    mustKeepRangeIds: [
      range("setup"),
      range("result"),
      range("reaction"),
      range("ending"),
    ],
    suggestedDeleteRangeIds: [range("delete")],
    storyBeats: [
      {
        id: range("beat-setup"),
        role: "setup",
        rangeIds: [range("setup")],
        summary: "目标。",
      },
      {
        id: range("beat-obstacle"),
        role: "obstacle",
        rangeIds: [range("obstacle")],
        summary: "阻碍。",
      },
      {
        id: range("beat-turn"),
        role: "turn",
        rangeIds: [range("turn")],
        summary: "转折。",
      },
      {
        id: range("beat-result"),
        role: "result",
        rangeIds: [range("result")],
        summary: "结果。",
      },
      {
        id: range("beat-reaction"),
        role: "reaction",
        rangeIds: [range("reaction")],
        summary: "反应。",
      },
      {
        id: range("beat-ending"),
        role: "ending",
        rangeIds: [range("ending")],
        summary: "收束。",
      },
    ],
    techniques: {
      available: [
        {
          id: range("tech-open"),
          technique: "open_loop",
          rationale: "目标在结果段兑现。",
          evidenceRangeIds: [range("setup"), range("result")],
        },
        ...(input.authenticReversal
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
        technique: input.authenticReversal
          ? "montage"
          : "reversal",
        rationale: input.authenticReversal
          ? "过程素材不足。"
          : "结果没有推翻预期。",
        evidenceRangeIds: input.authenticReversal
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
      kind: input.authenticReversal
        ? "authentic"
        : "false_positive",
      expectationRangeIds: [range("setup")],
      outcomeRangeIds: [range("result")],
      audienceExpectation: "按计划完成。",
      actualOutcome: input.authenticReversal
        ? "计划被结果推翻。"
        : "仍按计划完成。",
      rationale: "预期和结果都有证据。",
    }],
    brollPairs: [{
      id: range("broll-relevant"),
      relation: "relevant",
      dialogueRangeId: range("setup"),
      visualRangeId: range("broll"),
      rationale: "画面对应对白。",
    }, {
      id: range("broll-unrelated"),
      relation: "unrelated",
      dialogueRangeId: range("setup"),
      visualRangeId: range("decoy"),
      rationale: "画面与对白无关。",
    }],
    cutPoints: [{
      id: range("cut-allowed"),
      kind: "allowed",
      materialKey: input.materialKey,
      atSec: 0.09,
      rationale: "语义单元结束。",
    }, {
      id: range("cut-forbidden"),
      kind: "forbidden",
      materialKey: input.materialKey,
      atSec: 0.14,
      rationale: "语义单元尚未结束。",
    }],
    musicWindows: [{
      id: range("music-entry"),
      kind: "entry",
      materialKey: input.materialKey,
      startSec: 0,
      endSec: 0.05,
      rationale: "音乐进入。",
    }, {
      id: range("music-change"),
      kind: "emotion_change",
      materialKey: input.materialKey,
      startSec: 0.2,
      endSec: 0.25,
      emotion: "紧张转轻松",
      rationale: "情绪变化。",
    }, {
      id: range("music-exit"),
      kind: "exit",
      materialKey: input.materialKey,
      startSec: 0.53,
      endSec: 0.58,
      rationale: "音乐退出。",
    }],
    humanReference: {
      summary: "保留完整动作。",
      notes: ["不要求逐帧复制。"],
      frameAccurateReplicationRequired: false,
    },
  };
}

function fixtureEvidence(
  editorialCase: EditorialCase,
  mediaSha256: string,
): EditorialEvidenceBundle {
  const sourceArtifacts = [{
    id: "analysis-1",
    kind: "analysis_result" as const,
    sha256: "a".repeat(64),
  }];
  return buildEditorialEvidenceBundle({
    version: 1,
    id: "dev-integration-evidence-v1",
    datasetId: "dev-integration-dataset-v1",
    caseId: editorialCase.id,
    caseDigest: digestEditorialCases(editorialCase),
    materialContentBindings: { [MATERIAL_ID]: mediaSha256 },
    generatedBy: {
      pipelineVersion: "analysis-v1",
      provider: "fixture-provider",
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
      endUs: 1_000_000,
      text: "人物从画面左侧走到右侧。",
      confidence: 0.99,
      sourceArtifactId: "analysis-1",
    }],
    shots: [{
      shotId: SHOT_ID,
      videoId: MATERIAL_ID,
      startUs: 0,
      endUs: 1_000_000,
      description: "人物完成动作。",
      evidenceIds: ["evidence-1"],
    }],
    candidates: [{
      candidateId: CANDIDATE_ID,
      shotId: SHOT_ID,
      videoId: MATERIAL_ID,
      startUs: 0,
      endUs: 1_000_000,
      description: "完整动作。",
      boundaryReason: "shot",
      evidenceIds: ["evidence-1"],
    }],
    frozenAt: 1_700_000_000_000,
  });
}

function fixtureDataset(
  selectedProbe: VlogEvaluationMediaProbe,
  selectedSha256: string,
): VlogEvaluationDatasetManifest {
  return {
    version: 1,
    id: "dev-integration-dataset-v1",
    profile: "full_vlog",
    materials: Array.from({ length: 10 }, (_, index) => {
      const number = index + 1;
      const selected = number === 1;
      const landscape = number !== 10;
      const sha256 = selected
        ? selectedSha256
        : (number % 16).toString(16).repeat(64);
      const durationSec = selected
        ? Number(selectedProbe.durationSec)
        : 70;
      return {
        key: `material-${number}`,
        file: `固定 素材/片段 ${number}.mp4`,
        durationSec,
        orientation: landscape
          ? "landscape" as const
          : "portrait" as const,
        eventKey: number === 1
          ? "event-dev"
          : `event-support-${number}`,
        shotRoles: number === 1
          ? ["wide", "person", "action", "detail", "reaction"] as const
          : ["action"] as const,
        traits: number === 1 ? REQUIRED_TRAITS : [],
        identities: number === 1
          ? [{
            id: "main-1",
            personKey: "main",
            startSec: 0,
            endSec: 0.8,
            focusBounds: {
              x: 0.05,
              y: 0.05,
              width: 0.4,
              height: 0.9,
            },
            conditions: ["outfit_change"] as const,
          }, {
            id: "guest-1",
            personKey: "guest",
            startSec: 0,
            endSec: 0.8,
            focusBounds: {
              x: 0.55,
              y: 0.05,
              width: 0.4,
              height: 0.9,
            },
          }]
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
        workload: selected
          ? {
            sizeBytes: Number(selectedProbe.sizeBytes),
            averageBitrateMbps:
              Number(selectedProbe.averageBitrateMbps),
            width: Number(selectedProbe.width),
            height: Number(selectedProbe.height),
            fps: Number(selectedProbe.fps),
            codec: String(selectedProbe.codec),
            bitDepth: Number(selectedProbe.bitDepth),
            audioChannels: Number(selectedProbe.audioChannels),
            storageClass: "local_ssd" as const,
          }
          : {
            sizeBytes: 1_000_000,
            averageBitrateMbps: 1,
            width: landscape ? 1_920 : 1_080,
            height: landscape ? 1_080 : 1_920,
            fps: 30,
            codec: "h264",
            bitDepth: 8,
            audioChannels: 2,
            storageClass: "local_ssd" as const,
          },
        sha256,
      };
    }),
  };
}

function curatorResponse(): unknown {
  return {
    assessments: [{
      candidateId: CANDIDATE_ID,
      verdict: "essential",
      confidence: 0.99,
      usefulRangesUs: [{ startUs: 0, endUs: 1_000_000 }],
      narrativeRole: "完整动作",
      reasonCodes: ["推进事件"],
    }],
  };
}

function plannerResponse(): unknown {
  return {
    selections: [{
      candidateId: USEFUL_CANDIDATE_ID,
      intent: "完整呈现动作",
      confidence: 0.99,
      emotion: {
        tone: "calm",
        intensity: 0.5,
        confidence: 0.9,
        reason: "保持动作连续",
      },
    }],
    voiceover: [],
    sourceDecisions: [{
      videoId: MATERIAL_ID,
      decision: "included",
      reason: "包含唯一且完整的动作。",
    }],
  };
}

function criticResponse(): unknown {
  return {
    dimensions: {
      narrativeStructure: 95,
      chronology: 95,
      sourceCoverage: 95,
      clipSelection: 95,
      pacingPlan: 95,
      dialogueCaption: 95,
      openingEnding: 95,
      executability: 95,
    },
    verdict: "pass",
    strengths: ["动作完整且可执行。"],
    issues: [],
    directives: [],
  };
}

describe("Editorial Dev machine publication integration", () => {
  it("executes, publishes, semantically verifies, and resumes one strict pending chain", async () => {
    const root = await fs.mkdtemp(
      path.join(os.tmpdir(), "clipiq-dev-machine-integration-"),
    );
    try {
      const sourcePath = path.join(root, "source.mp4");
      await execFileAsync(ffmpegPath, [
        "-y",
        "-f", "lavfi",
        "-i", "color=c=blue:s=160x90:r=25",
        "-f", "lavfi",
        "-i", "sine=frequency=880:sample_rate=48000",
        "-t", "2",
        "-c:v", "libx264",
        "-pix_fmt", "yuv420p",
        "-c:a", "aac",
        "-movflags", "+faststart",
        sourcePath,
      ], { windowsHide: true });

      const sourceFile = await fileIdentity(sourcePath);
      const sourceProbeDocument = await probeJson(sourcePath);
      const sourceIdentity = parseEditorialMediaProbeIdentity(
        sourceProbeDocument,
        sourceFile.bytes,
      );
      const sourceProbeDigest =
        digestEditorialMediaProbeIdentity(sourceIdentity);
      const mediaProbe: VlogEvaluationMediaProbe = {
        materialKey: MATERIAL_ID,
        absolutePath: sourcePath,
        exists: true,
        ...sourceIdentity,
        sha256: sourceFile.sha256,
      };
      const dataset = fixtureDataset(mediaProbe, sourceFile.sha256);
      const editorialCase = fixtureCase({
        id: "dev-integration-case-1",
        split: "dev",
        eventKey: "event-dev",
        materialKey: MATERIAL_ID,
        authenticReversal: true,
      });
      const holdoutCase = fixtureCase({
        id: "holdout-integration-case-1",
        split: "holdout",
        eventKey: "event-support-2",
        materialKey: "material-2",
        authenticReversal: false,
      });
      const stressCase = fixtureCase({
        id: "stress-integration-case-1",
        split: "stress",
        eventKey: "event-support-3",
        materialKey: "material-3",
        authenticReversal: false,
      });
      const cases: EditorialCasesManifest = {
        version: 1,
        id: "dev-integration-cases-v1",
        datasetId: dataset.id,
        cases: [editorialCase, holdoutCase, stressCase],
      };
      const evidenceBundle = fixtureEvidence(
        editorialCase,
        sourceFile.sha256,
      );

      const plannerModel = {
        provider: "fixture-provider",
        model: "fixture-planner",
        revision: "planner-r1",
      };
      const curatorModel = {
        provider: "fixture-provider",
        model: "fixture-curator",
        revision: "curator-r1",
      };
      const criticIdentity =
        createEditScriptCriticExecutionIdentity({
          provider: "fixture-critic-provider",
          model: "fixture-critic",
          revision: "critic-r1",
        });
      const executorIdentity: RenderExecutorIdentity = {
        executorId: "integration-trusted-renderer",
        executorVersion: "fixture-v1",
        buildSha256: "4".repeat(64),
        configurationSha256: "5".repeat(64),
      };
      const keyPair = generateKeyPairSync("ed25519");
      const publicKeyPem = keyPair.publicKey.export({
        type: "spki",
        format: "pem",
      }).toString();
      const renderTrustStore = loadRenderTrustStore({
        version: 1,
        keys: [{
          keyId: "integration-render-key-v1",
          executor: executorIdentity,
          publicKeyPem,
        }],
      });
      const trustedPublicKeys = renderTrustStore.trustedPublicKeys;
      const renderTrustStoreDigest = renderTrustStore.identity.digest;
      const machineChainConfiguration:
        EditorialEvaluationMachineChainConfiguration = {
          version: 1,
          planId: "dev-integration-plan-1",
          sessionId: "dev-integration-session-1",
          generatedAt: 1_700_000_000_100,
          curatorAssessedAt: 1_700_000_000_100,
          criticCreatedAt: 1_700_000_000_200,
          goal: "剪出完整的一秒动作。",
          targetDurationUs: 1_000_000,
          canvas: { width: 160, height: 90, fps: 25 },
          minimumUsefulContentRecall: 0.85,
          methodologyIds: ["R-VLOG-001"],
          sampling: { temperature: 0 },
          render: {
            quality: "final",
            subtitleMode: "none",
            requestId: RENDER_REQUEST_ID,
            requestedAt: REQUESTED_AT,
            executor: executorIdentity,
          },
        };
      const machineChainConfigurations = [{
        caseId: editorialCase.id,
        seed: SEED,
        configuration: machineChainConfiguration,
      }];

      const prepared = prepareEditorialEvaluation(cases, dataset, {
        generatedAt: STARTED_AT,
        splits: ["dev"],
        seeds: [SEED],
        verifiedMediaSha256ByKey: {
          [MATERIAL_ID]: sourceFile.sha256,
        },
        mediaProbes: [mediaProbe],
        frozenEvidenceBundlesByCaseId: {
          [editorialCase.id]: evidenceBundle,
        },
        plannerModel: {
          status: "available",
          value: plannerModel,
        },
        curatorModel: {
          status: "available",
          value: curatorModel,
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
        executionProfile: {
          status: "available",
          value: {
            version: "integration-cold-v1",
            digest: "6".repeat(64),
            cacheState: "cold",
            machineChainConfigurations,
            machineChainConfigurationsDigest:
              digestEditorialDevMachineConfigurationEntries(
                machineChainConfigurations,
              ),
          },
        },
      });
      if (!prepared.validation.valid) {
        throw new Error(JSON.stringify(prepared.validation, null, 2));
      }
      expect(prepared.plan.status).toBe("available");
      if (prepared.plan.status !== "available") {
        throw new Error(prepared.plan.reason);
      }
      const evaluationPlan = prepared.plan.value;
      expect(evaluationPlan.runs).toHaveLength(1);
      const plannedRun = evaluationPlan.runs[0];
      expect(plannedRun).toMatchObject({
        split: "dev",
        seed: SEED,
        caseId: editorialCase.id,
      });

      const jsonAdapter = createEditorialOpenAIJsonAdapter({
        stages: {
          curator: {
            identity: curatorModel,
            provider: {
              baseUrl: "https://offline-fixture.invalid/v1",
              apiKeyRef: "unused-offline-key",
              model: curatorModel.model,
              endpointType: "openai_chat_completions",
            },
          },
          planner: {
            identity: plannerModel,
            provider: {
              baseUrl: "https://offline-fixture.invalid/v1",
              apiKeyRef: "unused-offline-key",
              model: plannerModel.model,
              endpointType: "openai_chat_completions",
            },
          },
          critic: {
            identity: {
              provider: criticIdentity.provider,
              model: criticIdentity.model,
              revision: criticIdentity.revision,
            },
            provider: {
              baseUrl: "https://offline-fixture.invalid/v1",
              apiKeyRef: "unused-offline-key",
              model: criticIdentity.model,
              endpointType: "openai_chat_completions",
            },
          },
        },
        completion: async (provider) => ({
          parsed: provider.model === curatorModel.model
            ? curatorResponse()
            : provider.model === plannerModel.model
              ? plannerResponse()
              : criticResponse(),
          model: provider.model,
        }),
      });
      const renderOutputRoot = path.join(root, "render-output");
      const renderCacheRoot = path.join(root, "render-cache");
      await fs.mkdir(renderOutputRoot);
      await fs.mkdir(renderCacheRoot);
      const trustedLedgerRoot = path.join(root, "trusted-render-ledger");
      await fs.mkdir(trustedLedgerRoot);
      const trustedLedger = new FileTrustedRenderRequestLedger({
        rootDirectory: trustedLedgerRoot,
      });
      const renderer: EditorialDevRendererAdapter = {
        async preflight(input) {
          return preflightEditPlanProxy(input.plan, {
            ffprobePath,
            quality: input.quality,
            subtitleMode: input.subtitleMode,
            requiredSourceBindings: input.sourceBindings,
            signal: input.signal,
          });
        },
        async render(input) {
          let measuredFfprobeDocument: unknown;
          const measureOutput: TrustedRenderOutputMeasurer = async ({
            outputPath,
            signal,
          }) => {
            if (signal?.aborted) {
              const error = new Error("measurement aborted");
              error.name = "AbortError";
              throw error;
            }
            const identity = await fileIdentity(outputPath);
            measuredFfprobeDocument = await probeJson(outputPath);
            return {
              mediaSha256: identity.sha256,
              bytes: identity.bytes,
              ffprobeDigestSha256:
                digestProxyFfprobeDocument(measuredFfprobeDocument),
            };
          };
          const trusted = await executeTrustedRender({
            request: input.request,
            plan: input.plan,
            executorIdentity,
            signing: {
              keyId: "integration-render-key-v1",
              privateKey: keyPair.privateKey,
            },
            outputRoot: renderOutputRoot,
            cacheRoot: renderCacheRoot,
            ledger: trustedLedger,
            measureOutput,
            renderer: {
              async preflight({ plan, signal }) {
                return preflightEditPlanProxy(plan, {
                  ffprobePath,
                  quality: input.preflight.configuration.quality,
                  subtitleMode:
                    input.preflight.configuration.subtitleMode,
                  requiredSourceBindings:
                    input.preflight.sourceBindings,
                  signal,
                });
              },
              async render({
                plan,
                attestedPreflight,
                outputRoot,
                cacheRoot,
                signal,
              }) {
                return renderEditPlanProxy(plan, {
                  ffmpegPath,
                  ffprobePath,
                  outputRoot,
                  cacheRoot,
                  quality: attestedPreflight.configuration.quality,
                  subtitleMode:
                    attestedPreflight.configuration.subtitleMode,
                  attestedPreflight,
                  signal,
                  now: () => RENDERED_AT,
                });
              },
            },
            signal: input.signal,
            now: () => RENDERED_AT,
          });
          if (measuredFfprobeDocument === undefined) {
            throw new Error("trusted executor did not measure FFprobe output");
          }
          return {
            ...trusted,
            ffprobeDocument: measuredFfprobeDocument,
          };
        },
      };

      const executorInput: EditorialDevExecutorInput = {
        runId: plannedRun.runId,
        seed: SEED,
        case: editorialCase,
        expectedCaseDigestSha256: plannedRun.caseDigest,
        datasetId: dataset.id,
        evidenceBundle,
        expectedEvidenceBundleDigestSha256: evidenceBundle.digest,
        expectedMaterialContentBindings: {
          [MATERIAL_ID]: sourceFile.sha256,
        },
        expectedMediaSourceBindings: {
          [MATERIAL_ID]: editorialMaterialSourceBindingDigest(
            MATERIAL_ID,
            sourcePath,
          ),
        },
        mediaSources: {
          [MATERIAL_ID]: {
            sourcePath,
            mediaSha256: sourceFile.sha256,
            bytes: sourceFile.bytes,
            durationUs: Math.round(sourceIdentity.durationSec * 1_000_000),
            ffprobeDigestSha256: sourceProbeDigest,
          },
        },
        goal: machineChainConfiguration.goal,
        targetDurationUs: machineChainConfiguration.targetDurationUs,
        canvas: machineChainConfiguration.canvas,
        planId: machineChainConfiguration.planId,
        sessionId: machineChainConfiguration.sessionId,
        generatedAt: machineChainConfiguration.generatedAt,
        curatorAssessedAt: machineChainConfiguration.curatorAssessedAt,
        criticCreatedAt: machineChainConfiguration.criticCreatedAt,
        minimumUsefulContentRecall:
          machineChainConfiguration.minimumUsefulContentRecall,
        methodologyIds: machineChainConfiguration.methodologyIds,
        curatorModel,
        plannerModel,
        criticIdentity,
        sampling: machineChainConfiguration.sampling,
        render: {
          ...machineChainConfiguration.render,
          trustedPublicKeys,
          trustStoreDigestSha256: renderTrustStoreDigest,
        },
        jsonAdapter,
        renderer,
      };
      const artifactRoot = path.join(root, "published");
      await fs.mkdir(artifactRoot);
      const checkpointTemplate = createEditorialEvaluationCheckpoint(
        evaluationPlan,
        STARTED_AT,
      );
      const execution = await executeAndPublishEditorialDevRun({
        executorInput,
        plan: evaluationPlan,
        artifactRoot,
        attempt: 1,
        startedAt: STARTED_AT,
        checkpointTemplate,
        now: () => UPDATED_AT,
      });
      const machineResult = execution.machineResult;
      const published = execution.publication;
      expect(Object.keys(machineResult.artifacts)).toEqual(
        EDITORIAL_DEV_MACHINE_ARTIFACT_KINDS,
      );
      expect(
        machineResult.artifacts.useful_inventory.curatorExecution,
      ).toMatchObject({
        stage: "curator",
        seed: SEED,
        serverReportedModel: {
          status: "available",
          source: "response.model",
          model: curatorModel.model,
        },
      });
      expect(
        machineResult.artifacts.edit_plan.provenance.plannerExecution,
      ).toMatchObject({
        stage: "planner",
        seed: SEED,
        serverReportedModel: {
          status: "available",
          source: "response.model",
          model: plannerModel.model,
        },
      });
      expect(
        machineResult.artifacts.script_evaluation.criticExecution,
      ).toMatchObject({
        stage: "critic",
        seed: SEED,
        serverReportedModel: {
          status: "available",
          source: "response.model",
          model: criticIdentity.model,
        },
      });
      expect(published.runCheckpoint.artifacts).toHaveLength(10);
      expect(published.runCheckpoint.artifacts.map((artifact) => artifact.kind))
        .toEqual(EDITORIAL_DEV_MACHINE_ARTIFACT_KINDS);

      const verifiedArtifacts = await verifyCheckpointArtifacts(
        published.checkpoint,
        artifactRoot,
        {
          renderTrustStore,
          machineChainConfigurations,
        },
      );
      expect(Object.keys(verifiedArtifacts)).toHaveLength(10);
      expect(Object.values(verifiedArtifacts).every((artifact) =>
        artifact.semanticValidation.valid)).toBe(true);

      const inspection = inspectEditorialEvaluationCheckpoint(
        evaluationPlan,
        published.checkpoint,
        { verifiedArtifacts },
      );
      expect(inspection).toEqual({
        compatible: true,
        errors: [],
        completedRunIds: [],
        pendingRunIds: [plannedRun.runId],
      });

      const attackedCheckpoint = structuredClone(published.checkpoint);
      const attackedRun = attackedCheckpoint.runs.find(
        (run) => run.runId === plannedRun.runId,
      );
      const attackedArtifact = attackedRun?.artifacts.find(
        (artifact) => artifact.kind === "edit_plan",
      );
      if (!attackedArtifact?.relativePath) {
        throw new Error("published edit_plan artifact missing");
      }
      const attackedPath = path.resolve(
        artifactRoot,
        ...attackedArtifact.relativePath.split("/"),
      );
      const attackedPlan: unknown = JSON.parse(
        await fs.readFile(attackedPath, "utf8"),
      );
      if (
        !isRecord(attackedPlan)
        || !isRecord(attackedPlan.provenance)
        || !isRecord(attackedPlan.provenance.scriptReview)
      ) {
        throw new Error("published edit plan lacks scriptReview provenance");
      }
      attackedPlan.provenance.scriptReview.runId = "attacker-run";
      const attackedBytes = Buffer.from(JSON.stringify(attackedPlan), "utf8");
      await fs.writeFile(attackedPath, attackedBytes);
      attackedArtifact.sha256 = sha256Bytes(attackedBytes);
      attackedArtifact.bytes = attackedBytes.length;

      const attackedVerified = await verifyCheckpointArtifacts(
        attackedCheckpoint,
        artifactRoot,
        {
          renderTrustStore,
          machineChainConfigurations,
        },
      );
      const attackedInspection = inspectEditorialEvaluationCheckpoint(
        evaluationPlan,
        attackedCheckpoint,
        { verifiedArtifacts: attackedVerified },
      );
      expect(attackedInspection.compatible).toBe(false);
      expect(attackedInspection.completedRunIds).toEqual([]);
      expect(attackedInspection.pendingRunIds).toEqual([
        plannedRun.runId,
      ]);
      expect(attackedInspection.errors.join("\n"))
        .toMatch(/Planner|runId|proxy manifest/);
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  }, 120_000);
});
