import {
  createHash,
  generateKeyPairSync,
} from "node:crypto";
import { spawnSync } from "node:child_process";
import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rename,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createEditorialDevRecoveryReceipt,
  createEditorialPublisherRecoveryEvent,
  emitEditorialDevRecoveryReceipt,
  emitEditorialPublisherRecoveryEvent,
  finalizeEditorialReportOutput,
  assertHardwareCalibrationRuntimeBinding,
  assertHumanReviewCampaignHeadsForCheckpoint,
  digestEvaluationIdentityDocument,
  loadExecutionProfile,
  loadHumanReviewTrustStore,
  loadRenderTrustStore,
  loadRulePackIdentity,
  normalizeVerifiedUsefulContentInventory,
  parseEditorialEvaluationArgs,
  parseHumanReviewCampaignHeadBindings,
  pinFormalReportOutputParent,
  validateArtifactSemantics,
  verifyCheckpointArtifacts,
  writeJsonAtomically,
  type EditorialDevRecoveryReceipt,
  type HardwareCalibrationRuntimeBinding,
} from "../scripts/evaluate-editorial";
import {
  EditorialDevRunPublisherError,
  type EditorialDevExecuteAndPublishResult,
} from "../electron/editorial/editorial-dev-run-publisher";
import {
  buildEditorialEvidenceBundle,
  digestEditorialEvidenceSourceArtifacts,
} from "../electron/editorial/editorial-evidence-bundle";
import {
  createRenderAttestationRequest,
  signRenderAttestationReceipt,
} from "../electron/editorial/render-attestation";
import {
  aggregateEditorialFinalChoice,
  buildEditorialFinalChoiceArtifact,
  buildEditorialHumanOperationsArtifact,
} from "../electron/editorial/human-evaluation-artifacts";
import {
  buildHumanReviewAssignment,
  buildHumanReviewResponse,
  deriveHumanReviewPresentation,
  signHumanReviewAssignment,
  signHumanReviewResponse,
} from "../electron/editorial/human-review-attestation";
import {
  buildHumanReviewBatchCommitment,
  buildHumanReviewBatchReveal,
  buildHumanReviewCampaignEvidence,
  buildHumanReviewCampaignLogEntry,
  buildHumanReviewPresentationTicket,
  buildHumanReviewResponseFromTicket,
  deriveHumanReviewBatchAllocations,
  digestHumanReviewCampaignResponseSet,
  signHumanReviewBatchCommitment,
  signHumanReviewBatchReveal,
  signHumanReviewCampaignLogEntry,
  signHumanReviewPresentationTicket,
  type HumanReviewBatchResponseReference,
  type HumanReviewCampaignLogEvent,
  type SignedHumanReviewCampaignLogEntry,
} from "../electron/editorial/human-review-campaign";
import {
  buildHumanReviewBundle,
} from "../electron/editorial/human-review-bundle";
import {
  EDIT_SCRIPT_REVIEW_SCHEMA,
  buildEditScriptArtifact,
  buildEditScriptReviewPrompt,
  createEditScriptCriticExecutionIdentity,
} from "../electron/editing/edit-script-reviewer";
import {
  createEditorialModelExecutionTrace,
  digestEditorialMediaContentBindingsForExecution,
} from "../electron/editorial/editorial-model-execution-trace";
import {
  normalizeEditorialDevMachineConfiguration,
  type EditorialEvaluationMachineChainConfiguration,
} from "../electron/editorial/editorial-dev-machine-contract";
import {
  buildEditorialEditPlanSources,
  buildEditorialEvidenceCandidates,
  digestEditorialDevModelRequest,
  sumEditorialUsefulRangesUs,
} from "../electron/editorial/editorial-dev-model-request";
import {
  USEFUL_CONTENT_INVENTORY_SCHEMA,
  buildUsefulContentCuratorPrompt,
  summarizeUsefulInventoryBySource,
  usefulCandidatesFromInventory,
} from "../electron/editing/useful-content-retention";
import {
  VLOG_PLANNER_OUTPUT_SCHEMA,
  buildVlogPlannerPrompt,
  parseVlogPlannerOutput,
} from "../electron/editing/vlog-planner";
import { compileEditPlan } from "../electron/editing/edit-plan-compiler";
import type {
  HardwareCalibrationReportV1,
} from "../electron/editing/hardware-calibration";
import { calculateUsefulRetention } from "../electron/editing/useful-content-retention";
import type {
  EditPlan,
  EditScriptArtifact,
  UsefulContentInventory,
} from "../src/types";

const temporaryDirectories: string[] = [];
const testRequire = createRequire(import.meta.url);
const ffmpegPath = (
  testRequire("@ffmpeg-installer/ffmpeg") as { path: string }
).path;

function formalExecutionTrace(input: {
  stage: "curator" | "planner" | "critic";
  seed?: number;
  identity: { provider: string; model: string; revision: string };
  upstreamBindings: Record<string, string>;
  parsedOutput: unknown;
  prompt?: { systemText: string; userText: string };
  schema?: unknown;
  sampling?: Record<string, unknown>;
}) {
  const digests = input.prompt && input.schema
    ? digestEditorialDevModelRequest({
      stage: input.stage,
      prompt: input.prompt,
      schema: input.schema,
      seed: input.seed ?? 1,
      identity: input.identity,
      sampling: input.sampling || { temperature: 0 },
    })
    : {
      promptDigestSha256: "1".repeat(64),
      inputDigestSha256: "2".repeat(64),
    };
  return createEditorialModelExecutionTrace({
    stage: input.stage,
    seed: input.seed ?? 1,
    operatorDeclaredIdentity: input.identity,
    serverReportedModel: {
      status: "available",
      source: "response.model",
      model: input.identity.model,
    },
    upstreamBindings: input.upstreamBindings,
    ...digests,
    parsedOutput: input.parsedOutput,
  });
}

function recreateFormalExecutionTrace(
  trace: ReturnType<typeof formalExecutionTrace>,
  overrides: {
    promptDigestSha256?: string;
    inputDigestSha256?: string;
    parsedOutput?: unknown;
    upstreamBindings?: Record<string, string>;
  },
) {
  return createEditorialModelExecutionTrace({
    stage: trace.stage,
    seed: trace.seed,
    operatorDeclaredIdentity: trace.operatorDeclaredIdentity,
    serverReportedModel: trace.serverReportedModel,
    upstreamBindings:
      overrides.upstreamBindings || trace.upstreamBindings,
    promptDigestSha256:
      overrides.promptDigestSha256 || trace.promptDigestSha256,
    inputDigestSha256:
      overrides.inputDigestSha256 || trace.inputDigestSha256,
    parsedOutput:
      overrides.parsedOutput === undefined
        ? trace.parsedOutput
        : overrides.parsedOutput,
  });
}

function formalMachineConfiguration(input: {
  goal?: string;
  targetDurationUs?: number;
  minimumUsefulContentRecall?: number;
  methodologyIds?: string[];
  sampling?: Record<string, unknown>;
  planId?: string;
  sessionId?: string;
  generatedAt?: number;
  curatorAssessedAt?: number;
  criticCreatedAt?: number;
  renderRequestId?: string;
  renderRequestedAt?: string;
  renderExecutor?: {
    executorId: string;
    executorVersion: string;
    buildSha256: string;
    configurationSha256: string;
  };
} = {}): EditorialEvaluationMachineChainConfiguration {
  return normalizeEditorialDevMachineConfiguration({
    version: 1,
    planId: input.planId || "plan-fixture",
    sessionId: input.sessionId || "session-fixture",
    generatedAt: input.generatedAt ?? 1,
    curatorAssessedAt: input.curatorAssessedAt ?? 1,
    criticCreatedAt: input.criticCreatedAt ?? 1,
    goal: input.goal || "fixture",
    targetDurationUs: input.targetDurationUs || 1_000_000,
    canvas: { width: 1920, height: 1080, fps: 30 },
    minimumUsefulContentRecall:
      input.minimumUsefulContentRecall ?? 0.85,
    methodologyIds: input.methodologyIds || [],
    sampling: input.sampling || { temperature: 0 },
    render: {
      quality: "proxy",
      subtitleMode: "external",
      requestId: input.renderRequestId || "render-fixture",
      requestedAt:
        input.renderRequestedAt || "2026-07-26T00:00:00.000Z",
      executor: input.renderExecutor || {
        executorId: "fixture-renderer",
        executorVersion: "1.0.0",
        buildSha256: "a".repeat(64),
        configurationSha256: "b".repeat(64),
      },
    },
  });
}

async function temporaryDirectory(): Promise<string> {
  const directory = await mkdtemp(path.join(os.tmpdir(), "clipiq-editorial-"));
  temporaryDirectories.push(directory);
  return directory;
}

afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all(
    temporaryDirectories.splice(0).map((directory) =>
      rm(directory, { recursive: true, force: true })),
  );
});

function signedCampaignFixture(assertedTrustStoreDigest?: string) {
  const coordinator = generateKeyPairSync("ed25519");
  const reviewer = generateKeyPairSync("ed25519");
  const publicPem = (
    key: typeof coordinator.publicKey,
  ) => key.export({ type: "spki", format: "pem" }).toString();
  const privatePem = (
    key: typeof coordinator.privateKey,
  ) => key.export({ type: "pkcs8", format: "pem" }).toString();
  const trustStore = loadHumanReviewTrustStore({
    version: 1,
    keys: [
      {
        keyId: "coordinator-key",
        role: "trusted_coordinator",
        publicKeyPem: publicPem(coordinator.publicKey),
        validFrom: "2020-01-01T00:00:00.000Z",
        validUntil: "2099-01-01T00:00:00.000Z",
        revoked: false,
      },
      {
        keyId: "reviewer-key",
        role: "reviewer",
        reviewerId: "reviewer-1",
        publicKeyPem: publicPem(reviewer.publicKey),
        validFrom: "2020-01-01T00:00:00.000Z",
        validUntil: "2099-01-01T00:00:00.000Z",
        revoked: false,
      },
    ],
  }, new Date("2026-07-26T00:00:00.000Z"));
  const trustStoreDigest =
    assertedTrustStoreDigest || trustStore.identity.digest;
  const candidateMedia = {
    sourceRunId: "run-1",
    sourcePlanId: "plan-1",
    sha256: "a".repeat(64),
    bytes: 1_024,
    ffprobeDocumentDigest: "b".repeat(64),
    renderConfigurationSha256: "c".repeat(64),
    renderReceiptDigest: "d".repeat(64),
    renderTrustStoreDigest: "e".repeat(64),
  };
  const baselineMedia = {
    sourceRunId: "baseline-run-1",
    sourcePlanId: "baseline-plan-1",
    sha256: "f".repeat(64),
    bytes: 2_048,
    ffprobeDocumentDigest: "1".repeat(64),
    renderConfigurationSha256: "2".repeat(64),
    renderReceiptDigest: "3".repeat(64),
    renderTrustStoreDigest: "4".repeat(64),
  };
  const coordinatorSeed = Buffer.alloc(32, 0x5a).toString("base64url");
  const commitment = buildHumanReviewBatchCommitment({
    campaignId: "campaign-1",
    batchId: "batch-1",
    runId: "run-1",
    caseId: "case-1",
    planId: "plan-1",
    trustStoreDigest,
    roster: [{
      allocationIndex: 0,
      assignmentId: "assignment-1",
      reviewerId: "reviewer-1",
    }],
    candidateMedia,
    baselineMedia,
    coordinatorSeed,
    createdAt: "2026-07-26T02:00:00.000Z",
    closesAt: "2026-07-26T03:00:00.000Z",
  });
  const signedCommitment = signHumanReviewBatchCommitment({
    commitment,
    keyId: "coordinator-key",
    privateKey: privatePem(coordinator.privateKey),
  });
  const allocation = deriveHumanReviewBatchAllocations({
    commitment,
    coordinatorSeed,
  })[0];
  const assignment = buildHumanReviewAssignment({
    assignmentId: allocation.assignmentId,
    sessionNonce: allocation.sessionNonce,
    runId: "run-1",
    caseId: "case-1",
    planId: "plan-1",
    reviewerId: allocation.reviewerId,
    media: {
      candidate: candidateMedia,
      baseline: baselineMedia,
    },
    labelMapping: allocation.presentation.labelMapping,
    presentedOrder: allocation.presentation.presentedOrder,
    createdAt: "2026-07-26T02:01:00.000Z",
    expiresAt: "2026-07-26T02:50:00.000Z",
  });
  const signedAssignment = signHumanReviewAssignment({
    assignment,
    keyId: "coordinator-key",
    privateKey: privatePem(coordinator.privateKey),
  });
  const ticket = buildHumanReviewPresentationTicket({
    commitment,
    coordinatorSeed,
    signedAssignment,
    issuedAt: "2026-07-26T02:02:00.000Z",
  });
  const signedTicket = signHumanReviewPresentationTicket({
    ticket,
    keyId: "coordinator-key",
    privateKey: privatePem(coordinator.privateKey),
  });
  const response = buildHumanReviewResponseFromTicket({
    signedCommitment,
    signedTicket,
    observedMediaByLabel: ticket.mediaByLabel,
    trustedKeys: trustStore.trustedKeys,
    vote: "A",
    ratings: {
      A: {
        structure: 4,
        pacing: 4,
        authenticity: 4,
        broll: 4,
        sound: 4,
      },
      B: {
        structure: 3,
        pacing: 3,
        authenticity: 3,
        broll: 3,
        sound: 3,
      },
    },
    reviewedAt: "2026-07-26T02:15:00.000Z",
  });
  const signedResponse = signHumanReviewResponse({
    response,
    keyId: "reviewer-key",
    signerRole: "reviewer",
    privateKey: privatePem(reviewer.privateKey),
  });
  const bundle = buildHumanReviewBundle({
    runId: "run-1",
    caseId: "case-1",
    planId: "plan-1",
    trustStoreDigest,
    reviews: [{ signedAssignment, signedResponse }],
    recordedAt: "2026-07-26T02:20:00.000Z",
  });
  const responseReferences: HumanReviewBatchResponseReference[] = [{
    allocationIndex: 0,
    assignmentId: assignment.assignmentId,
    responseDigestSha256: response.responseDigestSha256,
  }];
  const logEntries: SignedHumanReviewCampaignLogEntry[] = [];
  const appendLog = (
    event: HumanReviewCampaignLogEvent,
    occurredAt: string,
  ) => {
    const entry = buildHumanReviewCampaignLogEntry({
      campaignId: "campaign-1",
      previousEntry: logEntries.at(-1),
      event,
      occurredAt,
    });
    logEntries.push(signHumanReviewCampaignLogEntry({
      entry,
      keyId: "coordinator-key",
      privateKey: privatePem(coordinator.privateKey),
    }));
  };
  appendLog({
    type: "batch_committed",
    batchId: "batch-1",
    commitmentDigestSha256: commitment.commitmentDigestSha256,
  }, commitment.createdAt);
  appendLog({
    type: "ticket_issued",
    batchId: "batch-1",
    allocationIndex: 0,
    assignmentId: assignment.assignmentId,
    ticketDigestSha256: ticket.ticketDigestSha256,
  }, ticket.issuedAt);
  appendLog({
    type: "response_accepted",
    batchId: "batch-1",
    allocationIndex: 0,
    assignmentId: assignment.assignmentId,
    responseDigestSha256: response.responseDigestSha256,
  }, response.reviewedAt);
  appendLog({
    type: "batch_closed",
    batchId: "batch-1",
    responseSetDigestSha256:
      digestHumanReviewCampaignResponseSet(responseReferences),
    reviewBundleDigestSha256: bundle.bundleDigestSha256,
  }, "2026-07-26T02:30:00.000Z");
  const reveal = buildHumanReviewBatchReveal({
    commitment,
    coordinatorSeed,
    responses: responseReferences,
    reviewBundleDigestSha256: bundle.bundleDigestSha256,
    closedLogEntryDigestSha256:
      logEntries.at(-1)!.entry.entryDigestSha256,
    revealedAt: "2026-07-26T02:31:00.000Z",
  });
  const signedReveal = signHumanReviewBatchReveal({
    reveal,
    keyId: "coordinator-key",
    privateKey: privatePem(coordinator.privateKey),
  });
  appendLog({
    type: "batch_revealed",
    batchId: "batch-1",
    revealDigestSha256: reveal.revealDigestSha256,
  }, reveal.revealedAt);
  const evidence = buildHumanReviewCampaignEvidence({
    campaignId: "campaign-1",
    batchId: "batch-1",
    signedCommitment,
    signedTickets: [signedTicket],
    signedReveal,
    logEntries,
    reviewBundleDigestSha256: bundle.bundleDigestSha256,
    finalLogHeadDigestSha256:
      logEntries.at(-1)!.entry.entryDigestSha256,
    recordedAt: "2026-07-26T02:32:00.000Z",
  });
  return {
    trustStore,
    candidateMedia,
    baselineMedia,
    assignment,
    response,
    bundle,
    evidence,
  };
}

describe("editorial evaluation report publication", () => {
  function recoveryReceipt(): EditorialDevRecoveryReceipt {
    return createEditorialDevRecoveryReceipt({
      machineResult: {
        runId: "dev-case-a-seed-1",
      },
      publication: {
        runDirectory: "runs/dev-case-a-seed-1",
        checkpointPath: "checkpoints/checkpoint.json",
        checkpointSha256: "a".repeat(64),
        checkpointBytes: 4096,
      },
    } as unknown as EditorialDevExecuteAndPublishResult);
  }

  it("原子发布新报告并拒绝覆盖，且不遗留临时硬链接", async () => {
    const directory = await temporaryDirectory();
    const outputPath = path.join(directory, "report.json");

    await writeJsonAtomically(outputPath, { revision: 1 });
    await expect(
      writeJsonAtomically(outputPath, { revision: 2 }),
    ).rejects.toMatchObject({
      code: "EEXIST",
      message: expect.stringContaining("拒绝覆盖"),
    });

    expect(JSON.parse(await readFile(outputPath, "utf8"))).toEqual({
      revision: 1,
    });
    expect(await readdir(directory)).toEqual(["report.json"]);
  });

  it("并发发布同一路径时只有一个调用成功", async () => {
    const directory = await temporaryDirectory();
    const outputPath = path.join(directory, "report.json");
    const results = await Promise.allSettled([
      writeJsonAtomically(outputPath, { writer: "left" }),
      writeJsonAtomically(outputPath, { writer: "right" }),
    ]);

    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    expect(results.filter((result) => result.status === "rejected")).toHaveLength(1);
    expect(["left", "right"]).toContain(
      JSON.parse(await readFile(outputPath, "utf8")).writer,
    );
    expect(await readdir(directory)).toEqual(["report.json"]);
  });

  it("hard-link 前拒绝被删除并重建的报告临时文件", async () => {
    const directory = await temporaryDirectory();
    const outputPath = path.join(directory, "report.json");

    await expect(writeJsonAtomically(
      outputPath,
      { trusted: true },
      {
        testHooks: {
          beforeLink: async () => {
            const temporaryName = (await readdir(directory)).find(
              (name) => name.startsWith("report.json.tmp-"),
            );
            if (!temporaryName) {
              throw new Error("test temporary report was not created");
            }
            const temporaryPath = path.join(directory, temporaryName);
            await rm(temporaryPath);
            await writeFile(
              temporaryPath,
              `${JSON.stringify({ attacker: true })}\n`,
              "utf8",
            );
          },
        },
      },
    )).rejects.toThrow(/临时文件.*替换|临时文件.*变化/);

    expect(await readdir(directory)).toEqual([]);
  });

  it("formal writer 只写 pinned real output path 并拒绝受控 root containment", async () => {
    const directory = await temporaryDirectory();
    const controlledRoot = path.join(directory, "controlled");
    const reportParent = path.join(directory, "reports");
    await Promise.all([
      mkdir(controlledRoot),
      mkdir(reportParent),
    ]);
    const outputPath = path.join(reportParent, "report.json");
    const capability = await pinFormalReportOutputParent(
      outputPath,
      [controlledRoot],
    );

    await writeJsonAtomically(
      outputPath,
      { formal: true },
      { formalOutputParent: capability },
    );

    expect(JSON.parse(await readFile(outputPath, "utf8"))).toEqual({
      formal: true,
    });
    await expect(pinFormalReportOutputParent(
      path.join(controlledRoot, "forbidden.json"),
      [controlledRoot],
    )).rejects.toThrow(/受控执行 roots 之外/);
  });

  it("formal writer 在临时文件创建前阻断 output parent rename swap", async () => {
    const directory = await temporaryDirectory();
    const controlledRoot = path.join(directory, "controlled");
    const reportParent = path.join(directory, "reports");
    const movedParent = path.join(directory, "reports-before-swap");
    await Promise.all([
      mkdir(controlledRoot),
      mkdir(reportParent),
    ]);
    const outputPath = path.join(reportParent, "report.json");
    const capability = await pinFormalReportOutputParent(
      outputPath,
      [controlledRoot],
    );
    await rename(reportParent, movedParent);
    await mkdir(reportParent);

    await expect(writeJsonAtomically(
      outputPath,
      { mustNotPublish: true },
      { formalOutputParent: capability },
    )).rejects.toThrow(/身份|改变|普通目录/);
    expect(await readdir(reportParent)).toEqual([]);
    expect(await readdir(movedParent)).toEqual([]);
  });

  it("formal writer 在 hard-link 前后重复验证 parent identity", async () => {
    const directory = await temporaryDirectory();
    const controlledRoot = path.join(directory, "controlled");
    await mkdir(controlledRoot);

    const beforeLinkParent = path.join(directory, "reports-before-link");
    const beforeLinkMoved = path.join(
      directory,
      "reports-before-link-moved",
    );
    await mkdir(beforeLinkParent);
    const beforeLinkOutput = path.join(
      beforeLinkParent,
      "report.json",
    );
    const beforeLinkCapability = await pinFormalReportOutputParent(
      beforeLinkOutput,
      [controlledRoot],
    );
    await expect(writeJsonAtomically(
      beforeLinkOutput,
      { phase: "before-link" },
      {
        formalOutputParent: beforeLinkCapability,
        testHooks: {
          beforeLink: async () => {
            await rename(beforeLinkParent, beforeLinkMoved);
            await mkdir(beforeLinkParent);
          },
        },
      },
    )).rejects.toThrow(/身份|改变|普通目录/);
    expect(await readdir(beforeLinkParent)).toEqual([]);
    expect(await readdir(beforeLinkMoved))
      .not.toContain("report.json");

    const afterLinkParent = path.join(directory, "reports-after-link");
    const afterLinkMoved = path.join(
      directory,
      "reports-after-link-moved",
    );
    await mkdir(afterLinkParent);
    const afterLinkOutput = path.join(afterLinkParent, "report.json");
    const afterLinkCapability = await pinFormalReportOutputParent(
      afterLinkOutput,
      [controlledRoot],
    );
    const warning = vi.spyOn(console, "warn").mockImplementation(() => {});
    await expect(writeJsonAtomically(
      afterLinkOutput,
      { phase: "after-link" },
      {
        formalOutputParent: afterLinkCapability,
        testHooks: {
          afterLink: async () => {
            await rename(afterLinkParent, afterLinkMoved);
            await mkdir(afterLinkParent);
          },
        },
      },
    )).rejects.toThrow(/身份|改变|普通目录/);
    expect(await readdir(afterLinkParent)).toEqual([]);
    expect(await readdir(afterLinkMoved)).toContain("report.json");
    expect(warning).toHaveBeenCalled();
  });

  it("发布成功后输出 secret-free recovery receipt", () => {
    const receipt = recoveryReceipt();
    const lines: string[] = [];

    emitEditorialDevRecoveryReceipt(receipt, (line) => lines.push(line));

    expect(lines).toHaveLength(1);
    expect(JSON.parse(lines[0])).toEqual(receipt);
    expect(lines[0]).not.toMatch(
      /PRIVATE KEY|apiKey|token|modelRuntime|renderRuntime/,
    );
  });

  it("report 的 EEXIST/EACCES/ENOSPC 不吞掉已发布 run，并仍输出内存 report", async () => {
    const receipt = recoveryReceipt();
    const outputPath = path.join(
      await temporaryDirectory(),
      "report.json",
    );
    for (const code of ["EEXIST", "EACCES", "ENOSPC"] as const) {
      const emittedReports: unknown[] = [];
      const recoveryLines: string[] = [];
      const writer = vi.fn(async () => {
        throw Object.assign(new Error(`simulated ${code}`), { code });
      });
      const result = await finalizeEditorialReportOutput({
        outputPath,
        report: { inMemory: code },
        recoveryReceipt: receipt,
        writer,
        emitReport(failure) {
          emittedReports.push({
            report: { inMemory: code },
            failure,
          });
        },
        writeRecoveryLine(line) {
          recoveryLines.push(line);
        },
      });

      expect(writer).toHaveBeenCalledOnce();
      expect(emittedReports).toHaveLength(1);
      expect(result.reportWriteFailure).toMatchObject({
        event: "report_write_failed",
        code,
        runPublished: true,
        runId: receipt.runId,
        runDirectory: receipt.runDirectory,
        checkpointPath: receipt.checkpointPath,
        checkpointSha256: receipt.checkpointSha256,
        checkpointBytes: receipt.checkpointBytes,
        outputPath,
      });
      expect(JSON.parse(recoveryLines[0])).toEqual(
        result.reportWriteFailure,
      );
    }
  });

  it("top-level published-run publisher error exposes recovery code and paths", () => {
    const error = new EditorialDevRunPublisherError({
      code: "RUN_PUBLISHED_CHECKPOINT_UNCONFIRMED",
      message: "checkpoint failed",
      runPublished: true,
      runDirectory: "runs/dev-case-a-seed-1",
      checkpointPath: "checkpoints/checkpoint.json",
    });
    const event = createEditorialPublisherRecoveryEvent(error);
    const lines: string[] = [];

    emitEditorialPublisherRecoveryEvent(error, (line) => lines.push(line));

    expect(event).toEqual({
      schemaVersion: "clipiq.editorial-dev-recovery-event/v1",
      event: "publisher_failed_after_run_publication",
      code: "RUN_PUBLISHED_CHECKPOINT_UNCONFIRMED",
      runPublished: true,
      runDirectory: "runs/dev-case-a-seed-1",
      checkpointPath: "checkpoints/checkpoint.json",
    });
    expect(JSON.parse(lines[0])).toEqual(event);
  });
});

describe("editorial evaluation CLI identity documents", () => {
  function formalExecuteArgs(): string[] {
    return [
      "cases.json",
      "dataset.json",
      "--execute-dev-run",
      "next",
      "--expected-plan-digest",
      "a".repeat(64),
      "--model-runtime",
      "model-runtime.json",
      "--expected-model-runtime-digest",
      "b".repeat(64),
      "--render-runtime",
      "render-runtime.json",
      "--expected-render-runtime-digest",
      "c".repeat(64),
      "--render-private-key",
      "render-key.pem",
      "--artifact-root",
      "artifacts",
      "--rule-pack",
      "rules.json",
      "--execution-profile",
      "execution.json",
      "--render-trust-store",
      "render-trust.json",
      "--evidence-bundle",
      "evidence.json",
    ];
  }

  it("formal execute mode is Dev-only, complete, digest-pinned, and implicitly frozen", () => {
    expect(parseEditorialEvaluationArgs(formalExecuteArgs())).toMatchObject({
      mode: "plan_only",
      splits: ["dev"],
      executeDevRun: "next",
      expectedPlanDigest: "a".repeat(64),
      expectedModelRuntimeDigest: "b".repeat(64),
      expectedRenderRuntimeDigest: "c".repeat(64),
      requireFrozenInputs: true,
      allowHoldout: false,
    });

    for (const forbidden of [
      ["--split", "stress"],
      ["--split", "holdout"],
      ["--allow-holdout"],
      ["--plan-only"],
      ["--validate-only"],
    ]) {
      expect(() =>
        parseEditorialEvaluationArgs([
          ...formalExecuteArgs(),
          ...forbidden,
        ])
      ).toThrow(/execute-dev-run/);
    }
  });

  it("formal execute mode rejects missing, duplicated, or non-canonical authorization fields", () => {
    const without = (option: string): string[] => {
      const args = formalExecuteArgs();
      const index = args.indexOf(option);
      args.splice(index, 2);
      return args;
    };
    for (const required of [
      "--expected-plan-digest",
      "--model-runtime",
      "--expected-model-runtime-digest",
      "--render-runtime",
      "--expected-render-runtime-digest",
      "--render-private-key",
      "--artifact-root",
      "--rule-pack",
      "--execution-profile",
      "--render-trust-store",
      "--evidence-bundle",
    ]) {
      expect(() =>
        parseEditorialEvaluationArgs(without(required))
      ).toThrow(/缺少正式输入/);
    }
    expect(() => parseEditorialEvaluationArgs([
      ...formalExecuteArgs(),
      "--expected-plan-digest",
      "d".repeat(64),
    ])).toThrow(/不能重复提供/);
    const uppercase = formalExecuteArgs();
    uppercase[
      uppercase.indexOf("--expected-plan-digest") + 1
    ] = "A".repeat(64);
    expect(() => parseEditorialEvaluationArgs(uppercase))
      .toThrow(/小写 SHA-256/);
  });

  it("Curator operator-declared identity arguments are all-or-none", () => {
    const positional = ["cases.json", "dataset.json"];
    for (const partial of [
      ["--curator-provider", "local"],
      ["--curator-model", "fixture-curator"],
      ["--curator-revision", "revision-1"],
      [
        "--curator-provider",
        "local",
        "--curator-model",
        "fixture-curator",
      ],
    ]) {
      expect(() =>
        parseEditorialEvaluationArgs([...positional, ...partial])
      ).toThrow(
        "--curator-provider、--curator-model、--curator-revision 必须同时提供。",
      );
    }
    expect(
      parseEditorialEvaluationArgs([
        ...positional,
        "--curator-provider",
        "local",
        "--curator-model",
        "fixture-curator",
        "--curator-revision",
        "operator-revision-1",
      ]),
    ).toMatchObject({
      curatorProvider: "local",
      curatorModel: "fixture-curator",
      curatorRevision: "operator-revision-1",
    });
  });

  it("严格绑定 completed run 的外置 campaign 日志头", () => {
    const runOneHead = "a".repeat(64);
    const runTwoHead = "b".repeat(64);
    const bindings = parseHumanReviewCampaignHeadBindings([
      `run-1=${runOneHead.toUpperCase()}`,
      `run-2=${runTwoHead}`,
    ]);
    expect(bindings).toEqual({
      "run-1": runOneHead,
      "run-2": runTwoHead,
    });
    const checkpoint = {
      runs: [
        { runId: "run-1", status: "completed" },
        { runId: "run-2", status: "completed" },
        { runId: "run-3", status: "planned" },
      ],
    };
    expect(() =>
      assertHumanReviewCampaignHeadsForCheckpoint(checkpoint, bindings)
    ).not.toThrow();
    expect(() =>
      assertHumanReviewCampaignHeadsForCheckpoint(checkpoint, {
        "run-1": runOneHead,
      })
    ).toThrow(/run-2.*--human-review-campaign-head/);
    expect(() =>
      assertHumanReviewCampaignHeadsForCheckpoint(checkpoint, {
        ...bindings,
        "run-unknown": "c".repeat(64),
      })
    ).toThrow(/未知 completed runId/);
    expect(() =>
      parseHumanReviewCampaignHeadBindings([
        `run-1=${runOneHead}`,
        `run-1=${runTwoHead}`,
      ])
    ).toThrow(/重复提供 runId/);
    expect(() =>
      parseHumanReviewCampaignHeadBindings(["run-1=not-a-sha"])
    ).toThrow(/runId=sha256/);
    expect(() =>
      assertHumanReviewCampaignHeadsForCheckpoint(
        { runs: [{ runId: "run-1", status: "planned" }] },
        {},
      )
    ).not.toThrow();
  });

  it("重算 rule pack 与 execution profile canonical digest", () => {
    const rulePack = {
      version: "rules-v1",
      payload: { rules: [{ id: "story.setup", enabled: true }] },
      digest: "",
    };
    rulePack.digest = digestEvaluationIdentityDocument({
      version: rulePack.version,
      payload: rulePack.payload,
    });
    expect(loadRulePackIdentity(rulePack)).toEqual({
      version: "rules-v1",
      digest: rulePack.digest,
    });
    expect(() => loadRulePackIdentity({
      ...rulePack,
      payload: { rules: [] },
    })).toThrow("digest");

    const executionProfile = {
      version: "executor-v1",
      cacheState: "hot",
      configuration: {
        machineChains: [{
          caseId: "case-1",
          seed: 1,
          configuration: formalMachineConfiguration({
            sampling: { temperature: 0.2 },
          }),
        }],
      },
      digest: "",
    };
    executionProfile.digest = digestEvaluationIdentityDocument({
      version: executionProfile.version,
      cacheState: executionProfile.cacheState,
      configuration: executionProfile.configuration,
    });
    expect(loadExecutionProfile(executionProfile)).toMatchObject({
      version: "executor-v1",
      cacheState: "hot",
      digest: executionProfile.digest,
      machineChainConfigurations:
        executionProfile.configuration.machineChains,
    });
    expect(() => loadExecutionProfile({
      ...executionProfile,
      configuration: {
        machineChains: [{
          ...executionProfile.configuration.machineChains[0],
          configuration: {
            ...executionProfile.configuration.machineChains[0].configuration,
            targetDurationUs: 2_000_000,
          },
        }],
      },
    })).toThrow("digest");
    expect(() => loadExecutionProfile({
      ...executionProfile,
      ignoredParameter: true,
    })).toThrow("未知字段");
  });

  it("completed 校验使用 canonical inventory，不能用空白制造重复候选分裂", () => {
    const normalized = normalizeVerifiedUsefulContentInventory({
      version: 1,
      digest: "a".repeat(64),
      goal: "fixture",
      assessedAt: 1,
      evidenceBundleDigest: "b".repeat(64),
      mediaContentBindings: { " material-1 ": "c".repeat(64) },
      assessments: [
        {
          candidateId: "candidate-a",
          videoId: "material-1",
          verdict: "essential",
          confidence: 1,
          usefulRangesUs: [{ startUs: 0, endUs: 10 }],
          narrativeRole: "",
          reasonCodes: [],
        },
        {
          candidateId: "candidate-b",
          videoId: "material-1",
          verdict: "useful",
          confidence: 1,
          usefulRangesUs: [{ startUs: 10, endUs: 20 }],
          duplicateOfCandidateId: " candidate-a ",
          narrativeRole: "",
          reasonCodes: [],
        },
      ],
    });

    expect(normalized.mediaContentBindings).toEqual({
      "material-1": "c".repeat(64),
    });
    expect(
      normalized.assessments[1].duplicateOfCandidateId,
    ).toBe("candidate-a");
  });

  it("校验 proxy manifest 的计划与输出实物身份", async () => {
    const directory = await temporaryDirectory();
    const artifactPath = path.join(directory, "proxy-manifest.json");
    const mediaContentBindings = {
      "material-1": "d".repeat(64),
    };
    const renderConfiguration = {
      quality: "proxy",
      width: 1280,
      height: 720,
      fps: 30,
      subtitleMode: "external",
      rendererVersion: 11,
    };
    const manifest = {
      version: 1,
      planId: "plan-1",
      planVersion: 1,
      planDigest: "a".repeat(64),
      renderDigest: "b".repeat(64),
      rendererId: "clipiq-proxy-renderer",
      renderConfigurationSha256:
        digestEvaluationIdentityDocument(renderConfiguration),
      renderSourceIdentities: [{
        sourceId: "material-1",
        mediaSha256: "d".repeat(64),
        bytes: 2_048,
        ffprobeDigestSha256: "f".repeat(64),
      }],
      evidenceBundleDigest: "e".repeat(64),
      mediaContentBindings,
      mediaContentDigest:
        digestEvaluationIdentityDocument(mediaContentBindings),
      outputPath: String.raw`C:\artifacts\preview.mp4`,
      outputSha256: "c".repeat(64),
      outputBytes: 1_024,
      durationUs: 12_000_000,
      width: 1280,
      height: 720,
      fps: 30,
      subtitleMode: "external",
      quality: "proxy",
      rendererVersion: 11,
      cacheHits: 0,
      renderedSegments: 1,
      createdAt: 1,
    };
    const machineChainConfiguration = formalMachineConfiguration({
      planId: "plan-1",
    });
    const content = JSON.stringify(manifest);
    await writeFile(artifactPath, content, "utf8");
    await expect(
      validateArtifactSemantics(
        "proxy_manifest",
        artifactPath,
        Buffer.byteLength(content),
        { machineChainConfiguration },
      ),
    ).resolves.toMatchObject({
      valid: true,
      metadata: {
        planId: "plan-1",
        proxyPlanDigest: manifest.planDigest,
        proxySha256: manifest.outputSha256,
        sizeBytes: manifest.outputBytes,
        renderRendererId: "clipiq-proxy-renderer",
        renderSourceIdentities: {
          "material-1": {
            mediaSha256: "d".repeat(64),
            bytes: 2_048,
            ffprobeDigestSha256: "f".repeat(64),
          },
        },
      },
    });

    const staleContent = JSON.stringify({
      ...manifest,
      rendererVersion: 10,
    });
    await writeFile(artifactPath, staleContent, "utf8");
    await expect(
      validateArtifactSemantics(
        "proxy_manifest",
        artifactPath,
        Buffer.byteLength(staleContent),
        { machineChainConfiguration },
      ),
    ).rejects.toThrow(/renderer v11/);

    const forgedSourceContent = JSON.stringify({
      ...manifest,
      renderSourceIdentities: [{
        ...manifest.renderSourceIdentities[0],
        ffprobeDigestSha256: "not-a-digest",
      }],
    });
    await writeFile(artifactPath, forgedSourceContent, "utf8");
    await expect(
      validateArtifactSemantics(
        "proxy_manifest",
        artifactPath,
        Buffer.byteLength(forgedSourceContent),
        { machineChainConfiguration },
      ),
    ).rejects.toThrow(/renderSourceIdentities/);
  });

  it("用 out-of-band 信任库验证渲染 request/receipt artifact", async () => {
    const directory = await temporaryDirectory();
    const artifactPath = path.join(directory, "attestation.json");
    const { privateKey, publicKey } = generateKeyPairSync("ed25519");
    const executor = {
      executorId: "clipiq-controlled-renderer",
      executorVersion: "renderer-executor-v1",
      buildSha256: "1".repeat(64),
      configurationSha256: "2".repeat(64),
    };
    const trustStore = loadRenderTrustStore({
      version: 1,
      keys: [{
        keyId: "render-key-1",
        executor,
        publicKeyPem: publicKey.export({
          type: "spki",
          format: "pem",
        }).toString(),
      }],
    });
    const request = createRenderAttestationRequest({
      requestId: "request-1",
      requestedAt: "2026-07-26T00:00:00.000Z",
      executor,
      inputs: {
        plan: {
          planId: "plan-1",
          planVersion: 1,
          planSha256: "3".repeat(64),
        },
        render: {
          rendererId: "clipiq-proxy-renderer",
          rendererVersion: 11,
          renderDigestSha256: "4".repeat(64),
          configurationSha256: "5".repeat(64),
        },
        sources: [{
          sourceId: "material-1",
          mediaSha256: "6".repeat(64),
          bytes: 1_024,
          ffprobeDigestSha256: "7".repeat(64),
        }],
      },
    });
    const observedOutput = {
      mediaSha256: "8".repeat(64),
      bytes: 2_048,
      ffprobeDigestSha256: "9".repeat(64),
    };
    const receipt = signRenderAttestationReceipt({
      request,
      output: observedOutput,
      startedAt: "2026-07-26T00:00:01.000Z",
      completedAt: "2026-07-26T00:00:10.000Z",
      keyId: "render-key-1",
      privateKey,
    });
    const machineChainConfiguration = formalMachineConfiguration({
      planId: "plan-1",
      renderRequestId: request.requestId,
      renderRequestedAt: request.requestedAt,
      renderExecutor: executor,
    });

    const requestContent = JSON.stringify(request);
    await writeFile(artifactPath, requestContent, "utf8");
    await expect(validateArtifactSemantics(
      "render_attestation_request",
      artifactPath,
      Buffer.byteLength(requestContent),
      { machineChainConfiguration },
    )).resolves.toMatchObject({
      valid: true,
      metadata: {
        planId: "plan-1",
        renderRequestDigest: request.requestDigestSha256,
      },
    });

    const receiptContent = JSON.stringify(receipt);
    await writeFile(artifactPath, receiptContent, "utf8");
    await expect(validateArtifactSemantics(
      "render_attestation_receipt",
      artifactPath,
      Buffer.byteLength(receiptContent),
      {
        renderAttestationRequest: request,
        observedRenderOutput: observedOutput,
        trustedRenderPublicKeys: trustStore.trustedPublicKeys,
        renderTrustStoreDigest: trustStore.identity.digest,
      },
    )).resolves.toMatchObject({
      valid: true,
      metadata: {
        renderRequestDigest: request.requestDigestSha256,
        renderReceiptDigest: receipt.receiptDigestSha256,
        renderTrustStoreDigest: trustStore.identity.digest,
        proxySha256: observedOutput.mediaSha256,
      },
    });

    await expect(validateArtifactSemantics(
      "render_attestation_receipt",
      artifactPath,
      Buffer.byteLength(receiptContent),
      {
        renderAttestationRequest: request,
        observedRenderOutput: observedOutput,
      },
    )).rejects.toThrow(/out-of-band 信任库/);
    expect(() => loadRenderTrustStore({
      version: 1,
      keys: [{
        keyId: "private-key",
        executor,
        publicKeyPem: privateKey.export({
          type: "pkcs8",
          format: "pem",
        }).toString(),
      }],
    })).toThrow(/不能提供私钥/);
  });

  it("在读取 artifact 前拒绝攻击者渲染公钥伪称冻结 trust-store digest", async () => {
    const directory = await temporaryDirectory();
    const legitimateKeyPair = generateKeyPairSync("ed25519");
    const attackerKeyPair = generateKeyPairSync("ed25519");
    const executor = {
      executorId: "clipiq-controlled-renderer",
      executorVersion: "renderer-executor-v1",
      buildSha256: "1".repeat(64),
      configurationSha256: "2".repeat(64),
    };
    const loadStore = (
      publicKey: typeof legitimateKeyPair.publicKey,
    ) => loadRenderTrustStore({
      version: 1,
      keys: [{
        keyId: "render-key-1",
        executor,
        publicKeyPem: publicKey.export({
          type: "spki",
          format: "pem",
        }).toString(),
      }],
    });
    const legitimateTrustStore = loadStore(legitimateKeyPair.publicKey);
    const attackerTrustStore = loadStore(attackerKeyPair.publicKey);
    await expect(verifyCheckpointArtifacts(
      { runs: [] },
      directory,
      { renderTrustStore: legitimateTrustStore },
    )).resolves.toEqual({});
    const request = createRenderAttestationRequest({
      requestId: "attacker-request-1",
      requestedAt: "2026-07-26T00:00:00.000Z",
      executor,
      inputs: {
        plan: {
          planId: "plan-1",
          planVersion: 1,
          planSha256: "3".repeat(64),
        },
        render: {
          rendererId: "clipiq-proxy-renderer",
          rendererVersion: 11,
          renderDigestSha256: "4".repeat(64),
          configurationSha256: "5".repeat(64),
        },
        sources: [{
          sourceId: "material-1",
          mediaSha256: "6".repeat(64),
          bytes: 1_024,
          ffprobeDigestSha256: "7".repeat(64),
        }],
      },
    });
    const receipt = signRenderAttestationReceipt({
      request,
      output: {
        mediaSha256: "8".repeat(64),
        bytes: 2_048,
        ffprobeDigestSha256: "9".repeat(64),
      },
      startedAt: "2026-07-26T00:00:01.000Z",
      completedAt: "2026-07-26T00:00:10.000Z",
      keyId: "render-key-1",
      privateKey: attackerKeyPair.privateKey,
    });
    await writeFile(
      path.join(directory, "request.json"),
      JSON.stringify(request),
      "utf8",
    );
    await writeFile(
      path.join(directory, "receipt.json"),
      JSON.stringify(receipt),
      "utf8",
    );
    const forgedTrustStore = {
      ...attackerTrustStore,
      identity: {
        ...attackerTrustStore.identity,
        digest: legitimateTrustStore.identity.digest,
      },
    };

    await expect(verifyCheckpointArtifacts({
      runs: [{
        runId: "run-attacker-render",
        status: "awaiting_human_review",
        artifacts: [
          {
            kind: "render_attestation_request",
            relativePath: "request.json",
          },
          {
            kind: "render_attestation_receipt",
            relativePath: "receipt.json",
          },
        ],
      }],
    }, directory, {
      renderTrustStore: forgedTrustStore,
    })).rejects.toThrow(/render trust store.*digest\/count.*公钥集/);
  });

  it("冻结人工评测信任库并拒绝跨角色复用同一公钥", () => {
    const coordinator = generateKeyPairSync("ed25519");
    const reviewer = generateKeyPairSync("ed25519");
    const publicPem = (
      key: typeof coordinator.publicKey,
    ) => key.export({ type: "spki", format: "pem" }).toString();
    const validFrom = "2026-07-01T00:00:00.000Z";
    const validUntil = "2026-08-01T00:00:00.000Z";
    const trustStore = loadHumanReviewTrustStore({
      version: 1,
      keys: [
        {
          keyId: "coordinator-key",
          role: "trusted_coordinator",
          publicKeyPem: publicPem(coordinator.publicKey),
          validFrom,
          validUntil,
          revoked: false,
        },
        {
          keyId: "reviewer-key",
          role: "reviewer",
          reviewerId: "reviewer-1",
          publicKeyPem: publicPem(reviewer.publicKey),
          validFrom,
          validUntil,
          revoked: false,
        },
      ],
    }, new Date("2026-07-26T00:00:00.000Z"));
    expect(trustStore.identity).toMatchObject({
      trustedCoordinatorKeyCount: 1,
      trustedReviewerKeyCount: 1,
    });
    expect(trustStore.identity.digest).toMatch(/^[a-f0-9]{64}$/);
    expect(trustStore.trustedKeys).toHaveLength(2);

    expect(() => loadHumanReviewTrustStore({
      version: 1,
      keys: [
        {
          keyId: "coordinator-key",
          role: "trusted_coordinator",
          publicKeyPem: publicPem(coordinator.publicKey),
          validFrom,
          validUntil,
          revoked: false,
        },
        {
          keyId: "reviewer-key",
          role: "reviewer",
          reviewerId: "reviewer-1",
          publicKeyPem: publicPem(coordinator.publicKey),
          validFrom,
          validUntil,
          revoked: false,
        },
      ],
    }, new Date("2026-07-26T00:00:00.000Z"))).toThrow(
      /重复或跨角色授权了同一公钥/,
    );
  });

  it("语义校验 reviewer 签名的人工盲评 bundle", async () => {
    const directory = await temporaryDirectory();
    const artifactPath = path.join(directory, "human-review.json");
    const coordinator = generateKeyPairSync("ed25519");
    const reviewer = generateKeyPairSync("ed25519");
    const publicPem = (
      key: typeof coordinator.publicKey,
    ) => key.export({ type: "spki", format: "pem" }).toString();
    const privatePem = (
      key: typeof coordinator.privateKey,
    ) => key.export({ type: "pkcs8", format: "pem" }).toString();
    const trustStore = loadHumanReviewTrustStore({
      version: 1,
      keys: [
        {
          keyId: "coordinator-key",
          role: "trusted_coordinator",
          publicKeyPem: publicPem(coordinator.publicKey),
          validFrom: "2026-07-01T00:00:00.000Z",
          validUntil: "2026-08-01T00:00:00.000Z",
          revoked: false,
        },
        {
          keyId: "reviewer-key",
          role: "reviewer",
          reviewerId: "reviewer-1",
          publicKeyPem: publicPem(reviewer.publicKey),
          validFrom: "2026-07-01T00:00:00.000Z",
          validUntil: "2026-08-01T00:00:00.000Z",
          revoked: false,
        },
      ],
    }, new Date("2026-07-26T00:00:00.000Z"));
    const candidateMedia = {
      sourceRunId: "run-1",
      sourcePlanId: "plan-1",
      sha256: "a".repeat(64),
      bytes: 1_024,
      ffprobeDocumentDigest: "b".repeat(64),
      renderConfigurationSha256: "c".repeat(64),
      renderReceiptDigest: "d".repeat(64),
      renderTrustStoreDigest: "e".repeat(64),
    };
    const baselineMedia = {
      sourceRunId: "baseline-run-1",
      sourcePlanId: "baseline-plan-1",
      sha256: "f".repeat(64),
      bytes: 2_048,
      ffprobeDocumentDigest: "1".repeat(64),
      renderConfigurationSha256: "2".repeat(64),
      renderReceiptDigest: "3".repeat(64),
      renderTrustStoreDigest: "4".repeat(64),
    };
    const assignmentId = "assignment-1";
    const sessionNonce = "review_session_nonce_000000000001";
    const presentation = deriveHumanReviewPresentation({
      assignmentId,
      sessionNonce,
      reviewerId: "reviewer-1",
    });
    const assignment = buildHumanReviewAssignment({
      assignmentId,
      sessionNonce,
      runId: "run-1",
      caseId: "case-1",
      planId: "plan-1",
      reviewerId: "reviewer-1",
      media: {
        candidate: candidateMedia,
        baseline: baselineMedia,
      },
      labelMapping: presentation.labelMapping,
      presentedOrder: presentation.presentedOrder,
      createdAt: "2026-07-26T02:00:00.000Z",
      expiresAt: "2026-07-26T03:00:00.000Z",
    });
    const response = buildHumanReviewResponse({
      assignment,
      reviewerId: "reviewer-1",
      vote: assignment.labelMapping.A === "candidate" ? "A" : "B",
      ratings: {
        A: {
          structure: 4,
          pacing: 4,
          authenticity: 4,
          broll: 4,
          sound: 4,
        },
        B: {
          structure: 3,
          pacing: 3,
          authenticity: 3,
          broll: 3,
          sound: 3,
        },
      },
      reviewedAt: "2026-07-26T02:15:00.000Z",
    });
    const bundle = buildHumanReviewBundle({
      runId: "run-1",
      caseId: "case-1",
      planId: "plan-1",
      trustStoreDigest: trustStore.identity.digest,
      reviews: [{
        signedAssignment: signHumanReviewAssignment({
          assignment,
          keyId: "coordinator-key",
          privateKey: privatePem(coordinator.privateKey),
        }),
        signedResponse: signHumanReviewResponse({
          response,
          keyId: "reviewer-key",
          signerRole: "reviewer",
          privateKey: privatePem(reviewer.privateKey),
        }),
      }],
      recordedAt: "2026-07-26T02:30:00.000Z",
    });
    const content = JSON.stringify(bundle);
    await writeFile(artifactPath, content, "utf8");
    await expect(validateArtifactSemantics(
      "human_review_bundle",
      artifactPath,
      Buffer.byteLength(content),
      {
        trustedHumanReviewKeys: trustStore.trustedKeys,
        humanReviewTrustStoreDigest: trustStore.identity.digest,
      },
    )).resolves.toMatchObject({
      valid: true,
      validator: "trusted-human-review-bundle-v1",
      metadata: {
        runId: "run-1",
        humanReviewCount: 1,
        humanReviewCandidateProxySha256: candidateMedia.sha256,
        humanReviewBaselineProxySha256: baselineMedia.sha256,
        humanReviewTrustStoreDigest: trustStore.identity.digest,
      },
    });
  });

  it("使用外置日志头语义校验真实签名 campaign 链", async () => {
    const directory = await temporaryDirectory();
    const fixture = signedCampaignFixture();
    const bundlePath = path.join(directory, "human-review-bundle.json");
    const campaignPath = path.join(directory, "human-review-campaign.json");
    const bundleContent = JSON.stringify(fixture.bundle);
    const campaignContent = JSON.stringify(fixture.evidence);
    await writeFile(bundlePath, bundleContent, "utf8");
    await writeFile(campaignPath, campaignContent, "utf8");

    await expect(validateArtifactSemantics(
      "human_review_bundle",
      bundlePath,
      Buffer.byteLength(bundleContent),
      {
        trustedHumanReviewKeys: fixture.trustStore.trustedKeys,
        humanReviewTrustStoreDigest:
          fixture.trustStore.identity.digest,
      },
    )).resolves.toMatchObject({
      valid: true,
      metadata: {
        humanReviewAssignmentDigests: [
          fixture.assignment.assignmentDigestSha256,
        ],
        humanReviewResponseDigests: [
          fixture.response.responseDigestSha256,
        ],
      },
    });

    await expect(validateArtifactSemantics(
      "human_review_campaign",
      campaignPath,
      Buffer.byteLength(campaignContent),
      {
        trustedHumanReviewKeys: fixture.trustStore.trustedKeys,
        humanReviewTrustStoreDigest:
          fixture.trustStore.identity.digest,
        humanReviewBundle: fixture.bundle,
        expectedHumanReviewCampaignLogHead:
          fixture.evidence.finalLogHeadDigestSha256,
        expectedHumanReviewCampaignRunId: "run-1",
        expectedHumanReviewCampaignCaseId: "case-1",
        expectedHumanReviewCampaignPlanId: "plan-1",
      },
    )).resolves.toMatchObject({
      valid: true,
      validator: "trusted-human-review-campaign-v1",
      metadata: {
        runId: "run-1",
        humanReviewCampaignId: "campaign-1",
        humanReviewCampaignBatchId: "batch-1",
        humanReviewCampaignReviewBundleDigest:
          fixture.bundle.bundleDigestSha256,
        humanReviewCampaignFinalLogHeadDigest:
          fixture.evidence.finalLogHeadDigestSha256,
        humanReviewCampaignReviewCount: 1,
        humanReviewCampaignAssignmentDigests: [
          fixture.assignment.assignmentDigestSha256,
        ],
        humanReviewCampaignResponseDigests: [
          fixture.response.responseDigestSha256,
        ],
      },
    });

    await expect(validateArtifactSemantics(
      "human_review_campaign",
      campaignPath,
      Buffer.byteLength(campaignContent),
      {
        trustedHumanReviewKeys: fixture.trustStore.trustedKeys,
        humanReviewTrustStoreDigest:
          fixture.trustStore.identity.digest,
        humanReviewBundle: fixture.bundle,
        expectedHumanReviewCampaignLogHead: "0".repeat(64),
      },
    )).rejects.toThrow(/LOG_HEAD_MISMATCH/);
  });

  it("在读取 bundle/campaign 前拒绝攻击者人工公钥伪称冻结 trust-store digest", async () => {
    const directory = await temporaryDirectory();
    const legitimateFixture = signedCampaignFixture();
    const attackerFixture = signedCampaignFixture(
      legitimateFixture.trustStore.identity.digest,
    );
    await expect(verifyCheckpointArtifacts(
      { runs: [] },
      directory,
      { humanReviewTrustStore: legitimateFixture.trustStore },
    )).resolves.toEqual({});
    await writeFile(
      path.join(directory, "human-review-bundle.json"),
      JSON.stringify(attackerFixture.bundle),
      "utf8",
    );
    await writeFile(
      path.join(directory, "human-review-campaign.json"),
      JSON.stringify(attackerFixture.evidence),
      "utf8",
    );
    const forgedTrustStore = {
      ...attackerFixture.trustStore,
      identity: {
        ...attackerFixture.trustStore.identity,
        digest: legitimateFixture.trustStore.identity.digest,
      },
    };

    await expect(verifyCheckpointArtifacts({
      runs: [{
        runId: "run-1",
        status: "completed",
        artifacts: [
          {
            kind: "human_review_bundle",
            relativePath: "human-review-bundle.json",
          },
          {
            kind: "human_review_campaign",
            relativePath: "human-review-campaign.json",
          },
        ],
      }],
    }, directory, {
      humanReviewTrustStore: forgedTrustStore,
      humanReviewCampaignHeads: {
        "run-1": attackerFixture.evidence.finalLogHeadDigestSha256,
      },
    })).rejects.toThrow(
      /human review trust store.*digest\/count.*公钥集/,
    );
  });

  it("语义校验人工操作与盲评结果 artifact", async () => {
    const directory = await temporaryDirectory();
    const artifactPath = path.join(directory, "human.json");
    const candidateSha256 = "a".repeat(64);
    const baselineSha256 = "b".repeat(64);
    const operationCategories = [
      "delete",
      "delete",
      "replace",
      "trim",
      "trim",
      "trim",
      "subtitle",
      "music",
    ] as const;
    const operationStates = [
      "c",
      "d",
      "e",
      "f",
      "0",
      "1",
      "2",
      "3",
      "4",
    ].map((character) => character.repeat(64));
    const operations = operationCategories.map((category, index) => ({
      operationId: `operation-${index + 1}`,
      sequence: index + 1,
      category,
      targetRef: `timeline:${category}:${index + 1}`,
      beforeStateSha256: operationStates[index],
      afterStateSha256: operationStates[index + 1],
      occurredAt: 1_785_000_000_000 + index,
    }));
    const humanOperations = buildEditorialHumanOperationsArtifact({
      version: 1,
      runId: "run-1",
      caseId: "case-1",
      planId: "plan-1",
      proxySha256: candidateSha256,
      reviewerId: "reviewer-1",
      evidenceStatus: "unattested_self_report",
      startingEditStateSha256: operationStates[0],
      operations,
      counts: {
        delete: 2,
        replace: 1,
        reorder: 0,
        trim: 3,
        subtitle: 1,
        music: 1,
      },
      totalCount: 8,
      editingTimeSec: 420,
      publishable: true,
      finalOutput: {
        editStateSha256: operationStates.at(-1)!,
        mediaSha256: "5".repeat(64),
        bytes: 456_789,
        ffprobeDocumentDigest: "6".repeat(64),
      },
      recordedAt: 1_785_000_000_100,
    });
    const humanContent = JSON.stringify(humanOperations);
    await writeFile(artifactPath, humanContent, "utf8");
    await expect(validateArtifactSemantics(
      "human_operations",
      artifactPath,
      Buffer.byteLength(humanContent),
    )).resolves.toMatchObject({
      valid: true,
      metadata: {
        runId: "run-1",
        proxySha256: candidateSha256,
        humanOperationsTotalCount: 8,
      },
    });

    const bindings = {
      a: { role: "candidate" as const, sha256: candidateSha256 },
      b: { role: "baseline" as const, sha256: baselineSha256 },
    };
    const reviews = [
      {
        reviewerId: "reviewer-1",
        presentedOrder: ["a", "b"] as ["a", "b"],
        vote: "a" as const,
        ratings: {
          a: {
            structure: 4,
            pacing: 4,
            authenticity: 4,
            broll: 4,
            sound: 4,
          },
          b: {
            structure: 3,
            pacing: 3,
            authenticity: 3,
            broll: 3,
            sound: 3,
          },
        },
        reviewedAt: 1_785_000_000_000,
      },
    ];
    const finalChoice = buildEditorialFinalChoiceArtifact({
      version: 1,
      runId: "run-1",
      caseId: "case-1",
      planId: "plan-1",
      blind: true,
      reviewBundleDigest: "7".repeat(64),
      reviewTrustStoreDigest: "8".repeat(64),
      bindings,
      reviews,
      aggregate: aggregateEditorialFinalChoice(bindings, reviews),
      frozenVideoSha256: candidateSha256,
      recordedAt: 1_785_000_000_001,
    });
    const finalContent = JSON.stringify(finalChoice);
    await writeFile(artifactPath, finalContent, "utf8");
    await expect(validateArtifactSemantics(
      "final_choice",
      artifactPath,
      Buffer.byteLength(finalContent),
    )).resolves.toMatchObject({
      valid: true,
      metadata: {
        finalChoiceCandidateProxySha256: candidateSha256,
        finalChoiceReviewCount: 1,
        finalChoiceWinner: "candidate",
      },
    });
  });

  it("run manifest 必须绑定完整 14 个从属 artifact", async () => {
    const directory = await temporaryDirectory();
    const artifactPath = path.join(directory, "run-manifest.json");
    const requiredKinds = [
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
    ];
    expect(requiredKinds).toHaveLength(14);
    const manifest = {
      version: 1,
      runId: "run-1",
      caseId: "case-1",
      materialKeys: ["material-1"],
      planId: "plan-1",
      artifacts: Object.fromEntries(
        requiredKinds.map((kind, index) => [
          kind,
          {
            relativePath: `runs/one/${kind}.json`,
            sha256: (index + 1).toString(16)
              .repeat(64)
              .slice(0, 64),
            bytes: 100 + index,
          },
        ]),
      ),
    };
    const content = JSON.stringify(manifest);
    await writeFile(artifactPath, content, "utf8");
    await expect(validateArtifactSemantics(
      "run_manifest",
      artifactPath,
      Buffer.byteLength(content),
    )).resolves.toMatchObject({
      valid: true,
      metadata: {
        runId: "run-1",
        planId: "plan-1",
      },
    });

    const incomplete = structuredClone(manifest);
    delete incomplete.artifacts.final_choice;
    const incompleteContent = JSON.stringify(incomplete);
    await writeFile(artifactPath, incompleteContent, "utf8");
    await expect(validateArtifactSemantics(
      "run_manifest",
      artifactPath,
      Buffer.byteLength(incompleteContent),
    )).rejects.toThrow(/run_manifest 不符合 v1 结构/);
  });

  it("拒绝把旧 OS、Node、依赖或 FFmpeg 校准冒充当前环境", () => {
    const current: HardwareCalibrationRuntimeBinding = {
      platform: "win32",
      arch: "x64",
      osRelease: "10.0.26100",
      nodeVersion: "v22.18.0",
      cpuModel: "Fixture CPU",
      logicalCores: 16,
      totalRamBytes: 32 * 1_024 ** 3,
      gpuModel: "Fixture GPU",
      vramBytes: 8 * 1_024 ** 3,
      clipiqVersion: "0.2.1",
      dependencies: {
        "@ffmpeg-installer/ffmpeg": "1.1.0",
        "ffprobe-static": "3.1.0",
        tsx: "4.20.3",
        electron: "36.9.3",
      },
      tools: {
        ffmpeg: "ffmpeg version 7.1.1",
        ffprobe: "ffprobe version 7.1.1",
      },
    };
    const report = {
      environment: {
        platform: current.platform,
        arch: current.arch,
        osRelease: current.osRelease,
        nodeVersion: current.nodeVersion,
        clipiqVersion: current.clipiqVersion,
        dependencies: { ...current.dependencies },
        tools: { ...current.tools },
      },
      hardwareProfile: {
        cpuModel: current.cpuModel,
        logicalCores: current.logicalCores,
        totalRamBytes: current.totalRamBytes,
        gpuModel: current.gpuModel,
        vramBytes: current.vramBytes,
      },
    } as unknown as HardwareCalibrationReportV1;
    expect(() =>
      assertHardwareCalibrationRuntimeBinding(report, current)
    ).not.toThrow();

    const stale = structuredClone(report);
    stale.environment.osRelease = "10.0.22631";
    stale.environment.nodeVersion = "v20.0.0";
    stale.environment.dependencies["ffprobe-static"] = "2.0.0";
    stale.environment.tools.ffmpeg = "ffmpeg version 6.0";
    stale.hardwareProfile.gpuModel = "Another GPU";
    stale.hardwareProfile.vramBytes = 12 * 1_024 ** 3;
    expect(() =>
      assertHardwareCalibrationRuntimeBinding(stale, current)
    ).toThrow(
      /osRelease.*nodeVersion.*GPU.*VRAM.*dependency:ffprobe-static.*tool:ffmpeg/,
    );
  });

  it("完整校验脚本评分并重算 overallScore", async () => {
    const directory = await temporaryDirectory();
    const artifactPath = path.join(directory, "script-evaluation.json");
    const inventoryDigest = "a".repeat(64);
    const scriptSha256 = "b".repeat(64);
    const dimensions = {
      narrativeStructure: 80,
      chronology: 80,
      sourceCoverage: 80,
      clipSelection: 80,
      pacingPlan: 80,
      dialogueCaption: 80,
      openingEnding: 80,
      executability: 80,
    };
    const criticIdentity = createEditScriptCriticExecutionIdentity({
      provider: "fixture",
      model: "fixture-model",
      revision: "fixture-model-revision",
    });
    const deterministicMetrics = {
      inventoryDigest,
      minimumRecall: 0.8,
      uniqueUsefulDurationUs: 10_000_000,
      retainedUsefulDurationUs: 9_000_000,
      usefulContentRecall: 0.9,
      usefulUnitCount: 5,
      coveredUsefulUnitCount: 5,
      usefulCountRecall: 1,
      planVideoDurationUs: 12_000_000,
      wasteRatio: 0.1,
      duplicateWasteRatio: 0,
      requiredUsefulDurationUs: 8_000_000,
      feasibleAtTargetDuration: true,
      passed: true,
    };
    const plannerTrace = formalExecutionTrace({
      stage: "planner",
      identity: {
        provider: "fixture",
        model: "fixture-planner",
        revision: "planner-revision-1",
      },
      upstreamBindings: {
        evidenceBundleDigestSha256: "c".repeat(64),
        inventoryDigestSha256: inventoryDigest,
        curatorOutputDigestSha256: "d".repeat(64),
      },
      parsedOutput: {},
    });
    const reviewPlan = {
      provenance: { plannerExecution: plannerTrace },
    } as unknown as EditPlan;
    const reviewInventory = {
      version: 1,
      digest: inventoryDigest,
      goal: "fixture",
      assessedAt: 1,
      assessments: [],
    } as UsefulContentInventory;
    const reviewEditScript = {
      version: 1,
      planId: "plan-1",
      sha256: scriptSha256,
      clips: [],
      deterministicMetrics,
    } as unknown as EditScriptArtifact;
    const machineChainConfiguration = formalMachineConfiguration({
      criticCreatedAt: 1_753_488_000_000,
    });
    const rawCriticOutput = {
      dimensions,
      verdict: "revise",
      strengths: ["结构清楚"],
      issues: [],
      directives: [],
    };
    const criticExecution = formalExecutionTrace({
      stage: "critic",
      identity: {
        provider: criticIdentity.provider,
        model: criticIdentity.model,
        revision: criticIdentity.revision,
      },
      upstreamBindings: {
        editScriptSha256: scriptSha256,
        inventoryDigestSha256: inventoryDigest,
        plannerOutputDigestSha256: plannerTrace.outputDigestSha256,
      },
      parsedOutput: rawCriticOutput,
      prompt: buildEditScriptReviewPrompt({
        artifact: reviewEditScript,
      }),
      schema: EDIT_SCRIPT_REVIEW_SCHEMA,
      sampling: machineChainConfiguration.sampling,
    });
    const review = {
      version: 1,
      planId: "plan-1",
      scriptSha256,
      inventoryDigest,
      overallScore: 80,
      dimensions,
      verdict: "revise",
      strengths: ["结构清楚"],
      issues: [],
      directives: [],
      deterministicMetrics,
      generatedBy: criticIdentity,
      criticExecution,
      createdAt: 1_753_488_000_000,
    };
    const content = JSON.stringify(review);
    await writeFile(artifactPath, content, "utf8");
    await expect(
      validateArtifactSemantics(
        "script_evaluation",
        artifactPath,
        Buffer.byteLength(content),
        {
          editPlan: reviewPlan,
          editScript: reviewEditScript,
          usefulInventory: reviewInventory,
          machineChainConfiguration,
        },
      ),
    ).resolves.toMatchObject({
      valid: true,
      metadata: { planId: "plan-1", scriptSha256, inventoryDigest },
    });

    const forged = JSON.stringify({
      ...review,
      overallScore: 1e300,
      dimensions: { ...dimensions, chronology: -1e300 },
    });
    await writeFile(artifactPath, forged, "utf8");
    await expect(
      validateArtifactSemantics(
        "script_evaluation",
        artifactPath,
        Buffer.byteLength(forged),
        {
          editPlan: reviewPlan,
          editScript: reviewEditScript,
          usefulInventory: reviewInventory,
          machineChainConfiguration,
        },
      ),
    ).rejects.toThrow(/0～100|分数/);

    const contradictoryMetrics = JSON.stringify({
      ...review,
      deterministicMetrics: {
        ...review.deterministicMetrics,
        retainedUsefulDurationUs:
          review.deterministicMetrics.uniqueUsefulDurationUs + 1,
        usefulContentRecall: 1,
      },
    });
    await writeFile(artifactPath, contradictoryMetrics, "utf8");
    await expect(
      validateArtifactSemantics(
        "script_evaluation",
        artifactPath,
        Buffer.byteLength(contradictoryMetrics),
        {
          editPlan: reviewPlan,
          editScript: reviewEditScript,
          usefulInventory: reviewInventory,
        },
      ),
    ).rejects.toThrow(/算术不一致/);

    const scriptCanonical = {
      version: 1,
      planId: "plan-1",
      goal: "完成一条可发布 Vlog",
      evidenceBundleDigest: "c".repeat(64),
      mediaContentBindings: {
        "material-1": "d".repeat(64),
      },
      targetDurationUs: 12_000_000,
      actualDurationUs: 12_000_000,
      canvas: { width: 1920, height: 1080, fps: 30 },
      clips: [{
        index: 1,
        clipId: "clip-1",
        candidateId: "candidate-1::useful-1",
        videoId: "material-1",
        sourceInUs: 0,
        sourceOutUs: 12_000_000,
        timelineInUs: 0,
        durationUs: 12_000_000,
        selectionReason: "建立事件",
        event: "出发",
        dialogue: "",
        captions: [],
      }],
      voiceovers: [],
      audio: [],
      captionCues: [],
      overlays: [],
      transitions: [],
      usefulCandidates: [{
        candidateId: "candidate-1",
        videoId: "material-1",
        verdict: "essential",
        narrativeRole: "",
        reasonCodes: [],
        retained: true,
      }],
      deterministicMetrics: review.deterministicMetrics,
    };
    const editScript = {
      ...scriptCanonical,
      sha256: digestEvaluationIdentityDocument(scriptCanonical),
    };
    const scriptContent = JSON.stringify(editScript);
    await writeFile(artifactPath, scriptContent, "utf8");
    await expect(
      validateArtifactSemantics(
        "edit_script",
        artifactPath,
        Buffer.byteLength(scriptContent),
      ),
    ).resolves.toMatchObject({
      valid: true,
      metadata: {
        planId: "plan-1",
        videoIds: ["material-1"],
        inventoryDigest,
      },
    });

    const reorderedScript = Object.fromEntries(
      Object.entries(editScript).reverse(),
    );
    const reorderedScriptContent = JSON.stringify(reorderedScript);
    await writeFile(artifactPath, reorderedScriptContent, "utf8");
    await expect(
      validateArtifactSemantics(
        "edit_script",
        artifactPath,
        Buffer.byteLength(reorderedScriptContent),
      ),
    ).resolves.toMatchObject({
      valid: true,
      metadata: { scriptSha256: editScript.sha256 },
    });

    const tamperedScript = JSON.stringify({
      ...editScript,
      goal: "替换过的目标",
    });
    await writeFile(artifactPath, tamperedScript, "utf8");
    await expect(
      validateArtifactSemantics(
        "edit_script",
        artifactPath,
        Buffer.byteLength(tamperedScript),
      ),
    ).rejects.toThrow(/digest/);
  });

  it("会验证 awaiting_human_review 的机器工件，而不是只检查 completed", async () => {
    const directory = await temporaryDirectory();
    const artifactPath = path.join(directory, "evidence.json");
    const sourceArtifacts = [{
      id: "analysis-result-1",
      kind: "analysis_result" as const,
      sha256: "e".repeat(64),
    }];
    const evidenceBundle = buildEditorialEvidenceBundle({
      version: 1,
      id: "evidence-awaiting-1",
      datasetId: "dataset-1",
      caseId: "case-1",
      caseDigest: "f".repeat(64),
      materialContentBindings: {
        "material-1": "d".repeat(64),
      },
      generatedBy: {
        pipelineVersion: "analysis-v1",
        provider: "local",
        model: "fixture-analysis",
        revision: "analysis-revision-1",
        promptVersion: "analysis-prompt-v1",
        analysisInputDigest: "1".repeat(64),
        analysisOutputDigest:
          digestEditorialEvidenceSourceArtifacts(sourceArtifacts),
      },
      sourceArtifacts,
      evidence: [{
        id: "evidence-1",
        kind: "analysis_node",
        videoId: "material-1",
        startUs: 0,
        endUs: 1_000_000,
        text: "事件。",
        sourceArtifactId: "analysis-result-1",
      }],
      shots: [{
        shotId: "shot-1",
        videoId: "material-1",
        startUs: 0,
        endUs: 1_000_000,
        description: "事件镜头。",
        evidenceIds: ["evidence-1"],
      }],
      candidates: [{
        candidateId: "shot-1::0-1000000",
        shotId: "shot-1",
        videoId: "material-1",
        startUs: 0,
        endUs: 1_000_000,
        description: "事件候选。",
        boundaryReason: "shot",
        evidenceIds: ["evidence-1"],
      }],
      frozenAt: 1,
    });
    const content = JSON.stringify(evidenceBundle);
    await writeFile(artifactPath, content, "utf8");
    const verified = await verifyCheckpointArtifacts({
      runs: [{
        runId: "run-awaiting-1",
        status: "awaiting_human_review",
        artifacts: [{
          kind: "evidence_bundle",
          relativePath: "evidence.json",
        }],
      }],
    }, directory);
    expect(verified["evidence.json"]).toMatchObject({
      bytes: Buffer.byteLength(content),
      semanticValidation: {
        valid: true,
        validator: "editorial-evidence-bundle-v1",
      },
    });
  });

  it("固定 JSON fd，并拒绝读取期间修改与快照后的路径替换", async () => {
    const directory = await temporaryDirectory();
    const artifactPath = path.join(directory, "artifact.json");
    const originalContent = JSON.stringify({ value: "before" });
    const mutatedContent = JSON.stringify({ value: "attack" });
    const checkpoint = {
      runs: [{
        runId: "run-json-race",
        status: "awaiting_human_review",
        artifacts: [{
          kind: "fixture_json",
          relativePath: "artifact.json",
        }],
      }],
    };
    await writeFile(artifactPath, originalContent, "utf8");
    let inPlaceMutationApplied = false;
    await expect(verifyCheckpointArtifacts(
      checkpoint,
      directory,
      {
        artifactVerificationHook: async (event) => {
          if (event.phase !== "opened" || inPlaceMutationApplied) return;
          await new Promise((resolve) => setTimeout(resolve, 20));
          await writeFile(event.absolutePath, mutatedContent, "utf8");
          inPlaceMutationApplied = true;
        },
      },
    )).rejects.toThrow(/artifact 在快照期间被修改/);
    expect(inPlaceMutationApplied).toBe(true);

    await writeFile(artifactPath, originalContent, "utf8");
    const displacedPath = path.join(directory, "artifact.original.json");
    let replacementApplied = false;
    await expect(verifyCheckpointArtifacts(
      checkpoint,
      directory,
      {
        artifactVerificationHook: async (event) => {
          if (event.phase !== "snapshotted" || replacementApplied) return;
          await rename(event.absolutePath, displacedPath);
          await writeFile(event.absolutePath, "not-json", "utf8");
          replacementApplied = true;
        },
      },
    )).rejects.toThrow(
      /artifact 在验证期间被替换、修改或移出受控根目录/,
    );
    expect(replacementApplied).toBe(true);
  });

  it("拒绝通过符号链接父目录解析 artifact", async () => {
    const directory = await temporaryDirectory();
    const externalDirectory = await temporaryDirectory();
    await writeFile(
      path.join(externalDirectory, "artifact.json"),
      JSON.stringify({ value: "outside" }),
      "utf8",
    );
    const linkedDirectory = path.join(directory, "linked");
    await symlink(
      externalDirectory,
      linkedDirectory,
      process.platform === "win32" ? "junction" : "dir",
    );

    await expect(verifyCheckpointArtifacts({
      runs: [{
        runId: "run-parent-symlink",
        status: "awaiting_human_review",
        artifacts: [{
          kind: "fixture_json",
          relativePath: "linked/artifact.json",
        }],
      }],
    }, directory)).rejects.toThrow(
      /artifact 父目录 linked 必须是无符号链接的普通目录/,
    );
  });

  it.skipIf(process.platform === "win32")(
    "在快照后拒绝父目录被整体交换",
    async () => {
      const directory = await temporaryDirectory();
      const parentPath = path.join(directory, "nested");
      const displacedParentPath = path.join(directory, "nested.original");
      await mkdir(parentPath);
      await writeFile(
        path.join(parentPath, "artifact.json"),
        JSON.stringify({ value: "before" }),
        "utf8",
      );
      let parentSwapApplied = false;

      await expect(verifyCheckpointArtifacts({
        runs: [{
          runId: "run-parent-swap",
          status: "awaiting_human_review",
          artifacts: [{
            kind: "fixture_json",
            relativePath: "nested/artifact.json",
          }],
        }],
      }, directory, {
        artifactVerificationHook: async (event) => {
          if (event.phase !== "snapshotted" || parentSwapApplied) return;
          await rename(parentPath, displacedParentPath);
          await mkdir(parentPath);
          await writeFile(
            path.join(parentPath, "artifact.json"),
            JSON.stringify({ value: "replacement" }),
            "utf8",
          );
          parentSwapApplied = true;
        },
      })).rejects.toThrow(/artifact 父目录.*已被替换/);
      expect(parentSwapApplied).toBe(true);
    },
  );

  it("FFprobe 只读取 pinned fd 生成的私有 proxy 快照", async () => {
    const directory = await temporaryDirectory();
    const proxyPath = path.join(directory, "proxy.mp4");
    const generated = spawnSync(ffmpegPath, [
      "-y",
      "-f", "lavfi",
      "-i", "color=c=blue:s=64x64:r=25",
      "-t", "0.2",
      "-c:v", "libx264",
      "-pix_fmt", "yuv420p",
      "-movflags", "+faststart",
      proxyPath,
    ], {
      encoding: "utf8",
      windowsHide: true,
    });
    expect(generated.error).toBeUndefined();
    expect(generated.status, generated.stderr).toBe(0);
    let sourceMutationApplied = false;

    await expect(verifyCheckpointArtifacts({
      runs: [{
        runId: "run-proxy-race",
        status: "awaiting_human_review",
        artifacts: [{
          kind: "proxy",
          relativePath: "proxy.mp4",
        }],
      }],
    }, directory, {
      artifactVerificationHook: async (event) => {
        if (
          event.kind !== "proxy"
          || event.phase !== "snapshotted"
          || sourceMutationApplied
        ) return;
        await writeFile(event.absolutePath, "not-a-video", "utf8");
        sourceMutationApplied = true;
      },
    })).rejects.toThrow(
      /artifact 在验证期间被替换、修改或移出受控根目录/,
    );
    expect(sourceMutationApplied).toBe(true);
  });

  it("以 useful_inventory 实物重算计划召回并拒绝自报满分", async () => {
    const directory = await temporaryDirectory();
    const artifactPath = path.join(directory, "artifact.json");
    const candidateId = "shot-1::0-10000000";
    const alternateCandidateId = "shot-2::10000000-20000000";
    const mediaContentBindings = {
      "material-1": "d".repeat(64),
    };
    const sourceArtifacts = [{
      id: "analysis-result-1",
      kind: "analysis_result" as const,
      sha256: "e".repeat(64),
    }];
    const evidenceBundle = buildEditorialEvidenceBundle({
      version: 1,
      id: "evidence-case-1",
      datasetId: "dataset-1",
      caseId: "case-1",
      caseDigest: "f".repeat(64),
      materialContentBindings: mediaContentBindings,
      generatedBy: {
        pipelineVersion: "analysis-v1",
        provider: "local",
        model: "fixture-analysis",
        revision: "analysis-revision-1",
        promptVersion: "analysis-prompt-v1",
        analysisInputDigest: "1".repeat(64),
        analysisOutputDigest:
          digestEditorialEvidenceSourceArtifacts(sourceArtifacts),
      },
      sourceArtifacts,
      evidence: [{
        id: "evidence-1",
        kind: "analysis_node",
        videoId: "material-1",
        startUs: 0,
        endUs: 10_000_000,
        text: "完整事件。",
        sourceArtifactId: "analysis-result-1",
      }, {
        id: "evidence-2",
        kind: "analysis_node",
        videoId: "material-1",
        startUs: 10_000_000,
        endUs: 20_000_000,
        text: "备用事件。",
        sourceArtifactId: "analysis-result-1",
      }],
      shots: [{
        shotId: "shot-1",
        videoId: "material-1",
        startUs: 0,
        endUs: 10_000_000,
        description: "完整事件镜头。",
        evidenceIds: ["evidence-1"],
      }, {
        shotId: "shot-2",
        videoId: "material-1",
        startUs: 10_000_000,
        endUs: 20_000_000,
        description: "备用事件镜头。",
        evidenceIds: ["evidence-2"],
      }],
      candidates: [{
        candidateId,
        shotId: "shot-1",
        videoId: "material-1",
        startUs: 0,
        endUs: 10_000_000,
        description: "完整事件候选。",
        boundaryReason: "shot",
        evidenceIds: ["evidence-1"],
      }, {
        candidateId: alternateCandidateId,
        shotId: "shot-2",
        videoId: "material-1",
        startUs: 10_000_000,
        endUs: 20_000_000,
        description: "备用事件候选。",
        boundaryReason: "shot",
        evidenceIds: ["evidence-2"],
      }],
      frozenAt: 1,
    });
    const inventoryCanonical = {
      version: 1 as const,
      goal: "保留完整事件",
      evidenceBundleDigest: evidenceBundle.digest,
      mediaContentBindings,
      assessments: [{
        candidateId,
        videoId: "material-1",
        verdict: "essential" as const,
        confidence: 0.9,
        usefulRangesUs: [{ startUs: 0, endUs: 10_000_000 }],
        narrativeRole: "完整事件",
        reasonCodes: ["推进事件"],
      }, {
        candidateId: alternateCandidateId,
        videoId: "material-1",
        verdict: "essential" as const,
        confidence: 0.9,
        usefulRangesUs: [{
          startUs: 10_000_000,
          endUs: 20_000_000,
        }],
        narrativeRole: "备用事件",
        reasonCodes: ["补充事件"],
      }],
    };
    const inventory: UsefulContentInventory = {
      ...inventoryCanonical,
      digest: createHash("sha256")
        .update(JSON.stringify(inventoryCanonical), "utf8")
        .digest("hex"),
      assessedAt: 1,
    };
    const curatorIdentity = {
      provider: "local",
      model: "fixture-curator",
      revision: "curator-revision-1",
    };
    const curatorParsedOutput = {
      assessments: inventory.assessments.map((assessment) => ({
        candidateId: assessment.candidateId,
        verdict: assessment.verdict,
        confidence: assessment.confidence,
        usefulRangesUs: assessment.usefulRangesUs,
        narrativeRole: assessment.narrativeRole,
        reasonCodes: assessment.reasonCodes,
      })),
    };
    const machineChainConfiguration = formalMachineConfiguration({
      goal: inventory.goal,
      targetDurationUs: 1_000_000,
      planId: "plan-inventory-binding",
      sessionId: "session-1",
    });
    const evidenceCandidates = buildEditorialEvidenceCandidates(
      evidenceBundle,
      { "material-1": String.raw`C:\fixtures\material-1.mp4` },
    );
    inventory.curatorExecution = formalExecutionTrace({
      stage: "curator",
      identity: curatorIdentity,
      upstreamBindings: {
        evidenceBundleDigestSha256: evidenceBundle.digest,
        mediaContentBindingsDigestSha256:
          digestEditorialMediaContentBindingsForExecution(
            mediaContentBindings,
          ),
      },
      parsedOutput: curatorParsedOutput,
      prompt: buildUsefulContentCuratorPrompt({
        goal: machineChainConfiguration.goal,
        candidates: evidenceCandidates.candidates,
      }),
      schema: USEFUL_CONTENT_INVENTORY_SCHEMA,
      sampling: machineChainConfiguration.sampling,
    });
    const plannerIdentity = {
      provider: "local",
      model: "fixture-planner",
      revision: "planner-revision-1",
    };
    const plannerParsedOutput = {
      selections: [{
        candidateId: `${candidateId}::useful-1`,
        intent: "保留事件开端",
        confidence: 0.9,
        emotion: {
          tone: "neutral",
          intensity: 0.5,
          confidence: 0.9,
          reason: "事件开端",
        },
      }],
      voiceover: [],
      sourceDecisions: [{
        videoId: "material-1",
        decision: "included",
        reason: "保留事件开端",
      }],
    };
    const usefulCandidates = usefulCandidatesFromInventory(
      evidenceCandidates.candidates,
      inventory,
    );
    const plannerPrompt = buildVlogPlannerPrompt({
      goal: machineChainConfiguration.goal,
      targetDurationUs: machineChainConfiguration.targetDurationUs,
      candidates: usefulCandidates,
      sourceVideoIds: ["material-1"],
      sourceAssessmentSummaries: summarizeUsefulInventoryBySource(
        inventory,
        ["material-1"],
      ),
      minimumUsefulContentRecall:
        machineChainConfiguration.minimumUsefulContentRecall,
      uniqueUsefulDurationUs: sumEditorialUsefulRangesUs(
        inventory.assessments,
      ),
      methodologySummaries: machineChainConfiguration.methodologyIds,
    });
    const plannerExecution = formalExecutionTrace({
      stage: "planner",
      identity: plannerIdentity,
      upstreamBindings: {
        evidenceBundleDigestSha256: evidenceBundle.digest,
        inventoryDigestSha256: inventory.digest,
        curatorOutputDigestSha256:
          inventory.curatorExecution.outputDigestSha256,
      },
      parsedOutput: plannerParsedOutput,
      prompt: plannerPrompt,
      schema: VLOG_PLANNER_OUTPUT_SCHEMA,
      sampling: machineChainConfiguration.sampling,
    });
    const plan: EditPlan = {
      id: "plan-inventory-binding",
      version: 1,
      sessionId: "session-1",
      status: "validated",
      canvas: { width: 1920, height: 1080, fps: 30 },
      targetDurationUs: 1_000_000,
      actualDurationUs: 1_000_000,
      tracks: [{
        id: "video",
        kind: "video",
        items: [{
          id: "clip-1",
          candidateId: `${candidateId}::useful-1`,
          shotId: "shot-1",
          videoId: "material-1",
          sourcePath: String.raw`C:\fixtures\material-1.mp4`,
          sourceInUs: 0,
          sourceOutUs: 1_000_000,
          timelineInUs: 0,
          speed: 1,
          volume: 1,
          selectionReason: "保留事件开端",
          confidence: 0.9,
        }],
      }],
      transitions: [],
      provenance: {
        goal: inventory.goal,
        genre: "vlog",
        methodologyIds: [],
        generatedAt: 1,
        plannerProvider: plannerIdentity.provider,
        plannerModel: plannerIdentity.model,
        plannerRevision: plannerIdentity.revision,
        plannerSeed: 1,
        plannerInputDigest: plannerExecution.inputDigestSha256,
        plannerOutput: {
          selections: [{
            candidateId: `${candidateId}::useful-1`,
            shotId: "shot-1",
            intent: "保留事件开端",
            confidence: 0.9,
            emotion: {
              tone: "neutral",
              intensity: 0.5,
              confidence: 0.9,
              reason: "事件开端",
              source: "planner",
            },
          }],
          voiceover: [],
          promptDigestSha256: plannerExecution.promptDigestSha256,
          inputDigestSha256: plannerExecution.inputDigestSha256,
          seed: plannerExecution.seed,
          provider: plannerIdentity.provider,
          model: plannerIdentity.model,
          revision: plannerIdentity.revision,
        },
        plannerExecution,
        materialAudit: {
          version: 1,
          sourceCount: 1,
          analyzedSourceCount: 1,
          assessedSourceCount: 1,
          includedSourceCount: 1,
          excludedSourceCount: 0,
          completeness: 1,
          complete: true,
          decisions: [{
            videoId: "material-1",
            chronologyIndex: 0,
            decision: "included",
            reason: "保留事件开端",
            candidateCount: 1,
            usefulCandidateCount: 1,
            selectedCandidateIds: [`${candidateId}::useful-1`],
            selectedDurationUs: 1_000_000,
          }],
          createdAt: 1,
        },
      },
      validation: { valid: true, warnings: [], errors: [] },
    };
    const normalizedPlanner = parseVlogPlannerOutput(
      plannerParsedOutput,
      usefulCandidates,
      ["material-1"],
    );
    expect(normalizedPlanner.errors).toEqual([]);
    const compiledFixturePlan = compileEditPlan(
      normalizedPlanner.selections,
      buildEditorialEditPlanSources(
        usefulCandidates,
        evidenceCandidates.shotSources,
      ),
      {
        planId: machineChainConfiguration.planId,
        sessionId: machineChainConfiguration.sessionId,
        targetDurationUs: machineChainConfiguration.targetDurationUs,
        canvas: structuredClone(machineChainConfiguration.canvas),
        goal: machineChainConfiguration.goal,
        methodologyIds: machineChainConfiguration.methodologyIds,
        generatedAt: machineChainConfiguration.generatedAt,
        plannerProvider: plannerIdentity.provider,
        plannerModel: plannerIdentity.model,
        plannerRevision: plannerIdentity.revision,
        plannerSeed: 1,
        plannerInputDigest: plannerExecution.inputDigestSha256,
        voiceovers: normalizedPlanner.voiceovers,
        sourceExists: () => true,
      },
    );
    expect(compiledFixturePlan.validation.valid).toBe(true);
    Object.assign(plan, compiledFixturePlan);
    const compiledVideoTrack = plan.tracks.find(
      (track) => track.kind === "video",
    );
    const compiledVideoItems = compiledVideoTrack?.kind === "video"
      ? compiledVideoTrack.items
      : [];
    plan.provenance = {
      ...compiledFixturePlan.provenance,
      plannerOutput: {
        ...(compiledFixturePlan.provenance.plannerOutput as object),
        promptDigestSha256: plannerExecution.promptDigestSha256,
        inputDigestSha256: plannerExecution.inputDigestSha256,
        seed: plannerExecution.seed,
        provider: plannerIdentity.provider,
        model: plannerIdentity.model,
        revision: plannerIdentity.revision,
      },
      plannerExecution,
      materialAudit: {
        version: 1,
        sourceCount: 1,
        analyzedSourceCount: 1,
        assessedSourceCount: 1,
        includedSourceCount: 1,
        excludedSourceCount: 0,
        completeness: 1,
        complete: true,
        decisions: [{
          videoId: "material-1",
          chronologyIndex: 0,
          decision: "included",
          reason: "保留事件开端",
          candidateCount: 2,
          usefulCandidateCount: 2,
          selectedCandidateIds: compiledVideoItems.map(
            (clip) => clip.candidateId,
          ),
          selectedDurationUs: compiledVideoItems.reduce(
            (total, clip) => total + Math.round(
              (clip.sourceOutUs - clip.sourceInUs) / clip.speed,
            ),
            0,
          ),
        }],
        createdAt: machineChainConfiguration.generatedAt,
      },
    };
    const retention = calculateUsefulRetention(plan, inventory, 0.85);
    plan.provenance.usefulContent = {
      inventoryDigest: inventory.digest,
      retention,
      evidenceBundleDigest: evidenceBundle.digest,
      mediaContentBindings,
    };
    const embeddedCriticIdentity =
      createEditScriptCriticExecutionIdentity({
        provider: "fixture",
        model: "fixture-critic",
        revision: "fixture-critic-revision-1",
      });
    const expectedEditScript = buildEditScriptArtifact(
      plan,
      inventory,
      retention,
    );
    const embeddedCriticParsedOutput = {
      dimensions: {
        narrativeStructure: 90,
        chronology: 90,
        sourceCoverage: 90,
        clipSelection: 90,
        pacingPlan: 90,
        dialogueCaption: 90,
        openingEnding: 90,
        executability: 90,
      },
      verdict: "pass",
      strengths: ["结构完整"],
      issues: [],
      directives: [],
    };
    const embeddedCriticExecution = formalExecutionTrace({
      stage: "critic",
      identity: {
        provider: embeddedCriticIdentity.provider,
        model: embeddedCriticIdentity.model,
        revision: embeddedCriticIdentity.revision,
      },
      upstreamBindings: {
        editScriptSha256: expectedEditScript.sha256,
        inventoryDigestSha256: inventory.digest,
        plannerOutputDigestSha256:
          plannerExecution.outputDigestSha256,
      },
      parsedOutput: embeddedCriticParsedOutput,
      prompt: buildEditScriptReviewPrompt({
        artifact: expectedEditScript,
      }),
      schema: EDIT_SCRIPT_REVIEW_SCHEMA,
      sampling: machineChainConfiguration.sampling,
    });
    const embeddedReview = {
      version: 1 as const,
      planId: plan.id,
      scriptSha256: expectedEditScript.sha256,
      inventoryDigest: inventory.digest,
      overallScore: 90,
      dimensions: {
        narrativeStructure: 90,
        chronology: 90,
        sourceCoverage: 90,
        clipSelection: 90,
        pacingPlan: 90,
        dialogueCaption: 90,
        openingEnding: 90,
        executability: 90,
      },
      verdict: "pass" as const,
      strengths: ["结构完整"],
      issues: [],
      directives: [],
      deterministicMetrics: retention,
      generatedBy: embeddedCriticIdentity,
      criticExecution: embeddedCriticExecution,
      createdAt: 1,
    };
    plan.provenance.scriptReview = {
      status: "passed",
      round: 1,
      maxRounds: 1,
      targetScore: 85,
      review: embeddedReview,
      runId: "dev-case-1-seed-1",
      completedAt: 1,
    };

    const inventoryContent = JSON.stringify(inventory);
    await writeFile(artifactPath, inventoryContent, "utf8");
    await expect(
      validateArtifactSemantics(
        "useful_inventory",
        artifactPath,
        Buffer.byteLength(inventoryContent),
        { evidenceBundle, machineChainConfiguration },
      ),
    ).resolves.toMatchObject({
      valid: true,
      metadata: {
        inventoryDigest: inventory.digest,
        goal: inventory.goal,
      },
    });
    expect(
      normalizeVerifiedUsefulContentInventory(inventory)
        .curatorExecution?.executionDigestSha256,
    ).toBe(inventory.curatorExecution.executionDigestSha256);
    const curatorTraceAttacks: Array<[
      string,
      (artifact: Record<string, any>) => void,
    ]> = [
      ["missing", (artifact) => delete artifact.curatorExecution],
      ["unknown", (artifact) => {
        artifact.curatorExecution.unknown = true;
      }],
      ["seed", (artifact) => {
        artifact.curatorExecution.seed += 1;
      }],
      ["stage", (artifact) => {
        artifact.curatorExecution.stage = "planner";
      }],
      ["identity", (artifact) => {
        artifact.curatorExecution.operatorDeclaredIdentity.model =
          "another-curator";
      }],
      ["server status", (artifact) => {
        artifact.curatorExecution.serverReportedModel = {
          status: "unavailable",
          source: "response.model",
          reason: "response_model_missing",
        };
      }],
      ["parsed output", (artifact) => {
        artifact.curatorExecution.parsedOutput.assessments[0].confidence =
          0.1;
      }],
      ["output digest", (artifact) => {
        artifact.curatorExecution.outputDigestSha256 = "0".repeat(64);
      }],
      ["execution digest", (artifact) => {
        artifact.curatorExecution.executionDigestSha256 = "0".repeat(64);
      }],
      ["upstream", (artifact) => {
        artifact.curatorExecution.upstreamBindings
          .evidenceBundleDigestSha256 = "0".repeat(64);
      }],
      ["self-consistent request digests", (artifact) => {
        artifact.curatorExecution = recreateFormalExecutionTrace(
          artifact.curatorExecution,
          {
            promptDigestSha256: "a".repeat(64),
            inputDigestSha256: "b".repeat(64),
          },
        );
      }],
      ["reserved parsed-output key", (artifact) => {
        const parsedOutput = JSON.parse(
          JSON.stringify(artifact.curatorExecution.parsedOutput),
        ) as Record<string, unknown>;
        Object.defineProperty(parsedOutput, "__proto__", {
          value: "hidden",
          enumerable: true,
          writable: true,
          configurable: true,
        });
        artifact.curatorExecution = recreateFormalExecutionTrace(
          artifact.curatorExecution,
          { parsedOutput },
        );
      }],
    ];
    for (const [attack, mutate] of curatorTraceAttacks) {
      const attacked = structuredClone(
        inventory,
      ) as unknown as Record<string, any>;
      mutate(attacked);
      const attackedContent = JSON.stringify(attacked);
      await writeFile(artifactPath, attackedContent, "utf8");
      await expect(validateArtifactSemantics(
        "useful_inventory",
        artifactPath,
        Buffer.byteLength(attackedContent),
        { evidenceBundle, machineChainConfiguration },
      ), `Curator trace attack should fail: ${attack}`).rejects.toThrow();
    }

    const planSemanticContext = {
      evidenceBundle,
      usefulInventory: inventory,
      machineChainConfiguration,
    };
    const planContent = JSON.stringify(plan);
    await writeFile(artifactPath, planContent, "utf8");
    await expect(
      validateArtifactSemantics(
        "edit_plan",
        artifactPath,
        Buffer.byteLength(planContent),
        {
          evidenceBundle,
          usefulInventory: inventory,
          machineChainConfiguration,
        },
      ),
    ).resolves.toMatchObject({
      valid: true,
      metadata: {
        inventoryDigest: inventory.digest,
        metricsDigest: digestEvaluationIdentityDocument(retention),
        plannerSeed: 1,
        plannerInputDigest: plannerExecution.inputDigestSha256,
        planRunId: "dev-case-1-seed-1",
        embeddedScriptEvaluationDigest:
          digestEvaluationIdentityDocument(embeddedReview),
        embeddedCriticIdentityDigest: embeddedCriticIdentity.digest,
        embeddedReviewScriptSha256: embeddedReview.scriptSha256,
      },
    });
    const plannerTraceAttacks: Array<[
      string,
      (artifact: Record<string, any>) => void,
    ]> = [
      ["missing", (artifact) => delete artifact.provenance.plannerExecution],
      ["unknown", (artifact) => {
        artifact.provenance.plannerExecution.unknown = true;
      }],
      ["seed", (artifact) => {
        artifact.provenance.plannerExecution.seed += 1;
      }],
      ["stage", (artifact) => {
        artifact.provenance.plannerExecution.stage = "critic";
      }],
      ["identity", (artifact) => {
        artifact.provenance.plannerExecution.operatorDeclaredIdentity.model =
          "another-planner";
      }],
      ["server status", (artifact) => {
        artifact.provenance.plannerExecution.serverReportedModel = {
          status: "unavailable",
          source: "response.model",
          reason: "response_model_missing",
        };
      }],
      ["parsed output", (artifact) => {
        artifact.provenance.plannerExecution.parsedOutput
          .selections[0].intent = "tampered intent";
      }],
      ["output digest", (artifact) => {
        artifact.provenance.plannerExecution.outputDigestSha256 =
          "0".repeat(64);
      }],
      ["execution digest", (artifact) => {
        artifact.provenance.plannerExecution.executionDigestSha256 =
          "0".repeat(64);
      }],
      ["upstream", (artifact) => {
        artifact.provenance.plannerExecution.upstreamBindings
          .curatorOutputDigestSha256 = "0".repeat(64);
      }],
      ["self-consistent request digests", (artifact) => {
        artifact.provenance.plannerExecution =
          recreateFormalExecutionTrace(
            artifact.provenance.plannerExecution,
            {
              promptDigestSha256: "a".repeat(64),
              inputDigestSha256: "b".repeat(64),
            },
          );
      }],
    ];
    for (const [attack, mutate] of plannerTraceAttacks) {
      const attacked =
        structuredClone(plan) as unknown as Record<string, any>;
      mutate(attacked);
      const attackedContent = JSON.stringify(attacked);
      await writeFile(artifactPath, attackedContent, "utf8");
      await expect(validateArtifactSemantics(
        "edit_plan",
        artifactPath,
        Buffer.byteLength(attackedContent),
        planSemanticContext,
      ), `Planner trace attack should fail: ${attack}`).rejects.toThrow();
    }
    const divergentPlannerPlan = structuredClone(plan);
    const divergentPlannerParsedOutput = structuredClone(
      plannerParsedOutput,
    );
    divergentPlannerParsedOutput.selections[0].candidateId =
      `${alternateCandidateId}::useful-1`;
    const divergentPlannerNormalized = parseVlogPlannerOutput(
      divergentPlannerParsedOutput,
      usefulCandidates,
      ["material-1"],
    );
    expect(divergentPlannerNormalized.errors).toEqual([]);
    const divergentPlannerTrace = recreateFormalExecutionTrace(
      plannerExecution,
      { parsedOutput: divergentPlannerParsedOutput },
    );
    divergentPlannerPlan.provenance.plannerExecution =
      divergentPlannerTrace;
    divergentPlannerPlan.provenance.plannerOutput = {
      ...(divergentPlannerPlan.provenance.plannerOutput as object),
      selections: divergentPlannerNormalized.selections,
      voiceover: divergentPlannerNormalized.voiceovers,
    };
    const divergentCriticTrace = recreateFormalExecutionTrace(
      divergentPlannerPlan.provenance.scriptReview!.review!
        .criticExecution!,
      {
        upstreamBindings: {
          ...divergentPlannerPlan.provenance.scriptReview!.review!
            .criticExecution!.upstreamBindings,
          plannerOutputDigestSha256:
            divergentPlannerTrace.outputDigestSha256,
        },
      },
    );
    divergentPlannerPlan.provenance.scriptReview!.review!
      .criticExecution = divergentCriticTrace;
    const divergentPlannerContent = JSON.stringify(
      divergentPlannerPlan,
    );
    await writeFile(artifactPath, divergentPlannerContent, "utf8");
    await expect(validateArtifactSemantics(
      "edit_plan",
      artifactPath,
      Buffer.byteLength(divergentPlannerContent),
      planSemanticContext,
    )).rejects.toThrow(/compiled Planner projection/);

    const missingEmbeddedCriticTrace = structuredClone(plan);
    delete missingEmbeddedCriticTrace.provenance.scriptReview!.review!
      .criticExecution;
    const missingEmbeddedCriticTraceContent = JSON.stringify(
      missingEmbeddedCriticTrace,
    );
    await writeFile(
      artifactPath,
      missingEmbeddedCriticTraceContent,
      "utf8",
    );
    await expect(validateArtifactSemantics(
      "edit_plan",
      artifactPath,
      Buffer.byteLength(missingEmbeddedCriticTraceContent),
      planSemanticContext,
    )).rejects.toThrow();
    const canonicalProxyPlanDigest =
      digestEvaluationIdentityDocument({
        ...plan,
        status: "validated",
      });
    const reorderedPlan = Object.fromEntries(
      Object.entries(plan).reverse(),
    );
    const reorderedPlanContent = JSON.stringify(reorderedPlan);
    await writeFile(artifactPath, reorderedPlanContent, "utf8");
    await expect(validateArtifactSemantics(
      "edit_plan",
      artifactPath,
      Buffer.byteLength(reorderedPlanContent),
      planSemanticContext,
    )).resolves.toMatchObject({
      valid: true,
      metadata: { proxyPlanDigest: canonicalProxyPlanDigest },
    });
    const scriptEvaluationContent = JSON.stringify(embeddedReview);
    await writeFile(artifactPath, scriptEvaluationContent, "utf8");
    await expect(validateArtifactSemantics(
      "script_evaluation",
      artifactPath,
      Buffer.byteLength(scriptEvaluationContent),
      {
        editPlan: plan,
        editScript: expectedEditScript,
        usefulInventory: inventory,
        machineChainConfiguration,
      },
    )).resolves.toMatchObject({
      valid: true,
      metadata: {
        criticSeed: 1,
        criticOutputDigest:
          embeddedCriticExecution.outputDigestSha256,
      },
    });
    const criticTraceAttacks: Array<[
      string,
      (artifact: Record<string, any>) => void,
    ]> = [
      ["missing", (artifact) => delete artifact.criticExecution],
      ["unknown", (artifact) => {
        artifact.criticExecution.unknown = true;
      }],
      ["seed", (artifact) => {
        artifact.criticExecution.seed += 1;
      }],
      ["stage", (artifact) => {
        artifact.criticExecution.stage = "curator";
      }],
      ["identity", (artifact) => {
        artifact.criticExecution.operatorDeclaredIdentity.model =
          "another-critic";
      }],
      ["server status", (artifact) => {
        artifact.criticExecution.serverReportedModel = {
          status: "unavailable",
          source: "response.model",
          reason: "response_model_missing",
        };
      }],
      ["parsed output", (artifact) => {
        artifact.criticExecution.parsedOutput.strengths = [
          "tampered strength",
        ];
      }],
      ["output digest", (artifact) => {
        artifact.criticExecution.outputDigestSha256 = "0".repeat(64);
      }],
      ["execution digest", (artifact) => {
        artifact.criticExecution.executionDigestSha256 =
          "0".repeat(64);
      }],
      ["upstream", (artifact) => {
        artifact.criticExecution.upstreamBindings
          .plannerOutputDigestSha256 = "0".repeat(64);
      }],
      ["self-consistent request digests", (artifact) => {
        artifact.criticExecution = recreateFormalExecutionTrace(
          artifact.criticExecution,
          {
            promptDigestSha256: "a".repeat(64),
            inputDigestSha256: "b".repeat(64),
          },
        );
      }],
    ];
    for (const [attack, mutate] of criticTraceAttacks) {
      const attacked = structuredClone(
        embeddedReview,
      ) as unknown as Record<string, any>;
      mutate(attacked);
      const attackedContent = JSON.stringify(attacked);
      await writeFile(artifactPath, attackedContent, "utf8");
      await expect(validateArtifactSemantics(
        "script_evaluation",
        artifactPath,
        Buffer.byteLength(attackedContent),
        {
          editPlan: plan,
          editScript: expectedEditScript,
          usefulInventory: inventory,
          machineChainConfiguration,
        },
      ), `Critic trace attack should fail: ${attack}`).rejects.toThrow();
    }

    const missingScriptReview = structuredClone(plan);
    delete missingScriptReview.provenance.scriptReview;
    const missingScriptReviewContent = JSON.stringify(missingScriptReview);
    await writeFile(artifactPath, missingScriptReviewContent, "utf8");
    await expect(validateArtifactSemantics(
      "edit_plan",
      artifactPath,
      Buffer.byteLength(missingScriptReviewContent),
      planSemanticContext,
    )).rejects.toThrow(/scriptReview|not bound/);

    const forgedMultiRoundReview = structuredClone(plan);
    Object.assign(forgedMultiRoundReview.provenance.scriptReview!, {
      status: "converged",
      round: 3,
      maxRounds: 3,
    });
    const forgedMultiRoundReviewContent = JSON.stringify(
      forgedMultiRoundReview,
    );
    await writeFile(
      artifactPath,
      forgedMultiRoundReviewContent,
      "utf8",
    );
    await expect(validateArtifactSemantics(
      "edit_plan",
      artifactPath,
      Buffer.byteLength(forgedMultiRoundReviewContent),
      planSemanticContext,
    )).rejects.toThrow(/scriptReview|not bound/);

    const driftedMaterialAuditTime = structuredClone(plan);
    driftedMaterialAuditTime.provenance.materialAudit!.createdAt += 1;
    const driftedMaterialAuditTimeContent = JSON.stringify(
      driftedMaterialAuditTime,
    );
    await writeFile(
      artifactPath,
      driftedMaterialAuditTimeContent,
      "utf8",
    );
    await expect(validateArtifactSemantics(
      "edit_plan",
      artifactPath,
      Buffer.byteLength(driftedMaterialAuditTimeContent),
      planSemanticContext,
    )).rejects.toThrow(/material audit|materialAudit/);

    const mismatchedEmbeddedCritic = structuredClone(plan);
    mismatchedEmbeddedCritic.provenance.scriptReview!.review!.planId =
      "another-plan";
    const mismatchedEmbeddedCriticContent = JSON.stringify(
      mismatchedEmbeddedCritic,
    );
    await writeFile(
      artifactPath,
      mismatchedEmbeddedCriticContent,
      "utf8",
    );
    await expect(validateArtifactSemantics(
      "edit_plan",
      artifactPath,
      Buffer.byteLength(mismatchedEmbeddedCriticContent),
      planSemanticContext,
    )).rejects.toThrow(/scriptReview|not bound/);

    const missingPlannerSeed = structuredClone(plan);
    delete missingPlannerSeed.provenance.plannerSeed;
    const missingPlannerSeedContent = JSON.stringify(missingPlannerSeed);
    await writeFile(artifactPath, missingPlannerSeedContent, "utf8");
    await expect(validateArtifactSemantics(
      "edit_plan",
      artifactPath,
      Buffer.byteLength(missingPlannerSeedContent),
      planSemanticContext,
    )).rejects.toThrow(/Planner seed/);

    const invalidPlannerInputDigest = structuredClone(plan);
    invalidPlannerInputDigest.provenance.plannerInputDigest = "not-a-digest";
    const invalidPlannerInputDigestContent = JSON.stringify(
      invalidPlannerInputDigest,
    );
    await writeFile(
      artifactPath,
      invalidPlannerInputDigestContent,
      "utf8",
    );
    await expect(validateArtifactSemantics(
      "edit_plan",
      artifactPath,
      Buffer.byteLength(invalidPlannerInputDigestContent),
      planSemanticContext,
    )).rejects.toThrow(/Planner 输入/);

    const unknownStoryCandidatePlan = structuredClone(plan);
    unknownStoryCandidatePlan.provenance.storyOutline = {
      narrativeArc: "目标到结果",
      chapters: [{
        title: "伪造章节",
        purpose: "攻击引用",
        candidateIds: ["candidate-outside-inventory"],
      }],
    };
    const unknownStoryContent = JSON.stringify(
      unknownStoryCandidatePlan,
    );
    await writeFile(artifactPath, unknownStoryContent, "utf8");
    await expect(validateArtifactSemantics(
      "edit_plan",
      artifactPath,
      Buffer.byteLength(unknownStoryContent),
      planSemanticContext,
    )).rejects.toThrow(/storyOutline/);

    const forgedPlan = structuredClone(plan);
    forgedPlan.provenance.usefulContent!.retention = {
      ...retention,
      retainedUsefulDurationUs: 10_000_000,
      usefulContentRecall: 1,
      passed: true,
    };
    const forgedPlanContent = JSON.stringify(forgedPlan);
    await writeFile(artifactPath, forgedPlanContent, "utf8");
    await expect(
      validateArtifactSemantics(
        "edit_plan",
        artifactPath,
        Buffer.byteLength(forgedPlanContent),
        planSemanticContext,
      ),
    ).rejects.toThrow(/usefulContent/);

    const unknownRootPlan = {
      ...plan,
      ignoredCompletionFlag: true,
    };
    const unknownRootContent = JSON.stringify(unknownRootPlan);
    await writeFile(artifactPath, unknownRootContent, "utf8");
    await expect(
      validateArtifactSemantics(
        "edit_plan",
        artifactPath,
        Buffer.byteLength(unknownRootContent),
        planSemanticContext,
      ),
    ).rejects.toThrow(/未知字段/);
  });
});
