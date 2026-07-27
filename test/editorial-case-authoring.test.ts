import { createHash, generateKeyPairSync } from "node:crypto";
import { describe, expect, it } from "vitest";
import type { VlogEvaluationDatasetManifest } from "../electron/editing/vlog-evaluation-dataset";
import {
  buildEditorialCaseAuthoringPacket,
  digestEditorialCaseAuthoringFrozenSelection,
  digestEditorialCaseAuthoringPacket,
  digestEditorialCaseHumanReview,
  EDITORIAL_CASE_HUMAN_REVIEW_SIGNATURE_DOMAIN,
  finalizeEditorialCaseAuthoring,
  inspectEditorialCaseAuthoringPacket,
  inspectEditorialCaseHumanReview,
  type EditorialCaseAuthoringPacket,
  type EditorialCaseHumanReview,
  type EditorialCaseHumanReviewPayload,
} from "../electron/editorial/editorial-case-authoring";
import {
  signHumanReviewDetachedDigest,
  type HumanReviewSignature,
  type TrustedHumanReviewKey,
} from "../electron/editorial/human-review-attestation";

const sha = (character: string): string => character.repeat(64);
const reviewerKeys = generateKeyPairSync("ed25519");
const reviewerTrust: readonly TrustedHumanReviewKey[] = [{
  keyId: "reviewer-xuluo-ed25519-v1",
  role: "reviewer",
  reviewerId: "reviewer-xuluo-001",
  publicKey: reviewerKeys.publicKey,
}];

function signReviewerDigest(
  digestSha256: string,
): HumanReviewSignature<"reviewer"> {
  return signHumanReviewDetachedDigest({
    domain: EDITORIAL_CASE_HUMAN_REVIEW_SIGNATURE_DOMAIN,
    digestSha256,
    keyId: "reviewer-xuluo-ed25519-v1",
    signerRole: "reviewer",
    privateKey: reviewerKeys.privateKey,
  }) as HumanReviewSignature<"reviewer">;
}

function jsonSha(value: unknown): string {
  return createHash("sha256")
    .update(JSON.stringify(value), "utf8")
    .digest("hex");
}

function candidateDocuments() {
  const candidatePool = [
    {
      split: "dev",
      group: "dev-ridge-checkpoint-v2",
      materialKey: "dev-material-1",
      file: "午潮山 Dev/素材 01.mp4",
      durationSec: 60,
      sizeBytes: 1_000,
      width: 3840,
      height: 2880,
      fps: 59.94,
      codec: "hevc",
      bitDepth: 10,
      audioChannels: 2,
      storageClass: "local_ssd",
      frameReviewed: true,
      reviewStatus: "machine_assisted_draft",
      machineEventName: "步道入口到第一处山脊观景 checkpoint",
      machineStoryRoles: ["setup", "progress", "ending"],
      machineRanges: [{
        id: "machine-range-setup",
        startSec: 1,
        endSec: 4,
        description: "机器建议的入口建立镜头",
      }],
    },
    {
      split: "holdout",
      group: "holdout-sealed-event",
      materialKey: "holdout-secret-1",
      file: "封存/不可读取.mp4",
      durationSec: 10,
      sizeBytes: 2_000,
      width: 3840,
      height: 2880,
      fps: 59.94,
      codec: "hevc",
      bitDepth: 10,
      audioChannels: 2,
      storageClass: "unknown",
      frameReviewed: false,
      reviewStatus: "sealed_holdout",
      machineEventName: null,
      machineStoryRoles: [],
    },
  ];
  const mediaDigestMap = [
    {
      materialKey: "dev-material-1",
      file: "午潮山 Dev/素材 01.mp4",
      sizeBytes: 1_000,
      sha256: sha("a"),
    },
    {
      materialKey: "holdout-secret-1",
      file: "封存/不可读取.mp4",
      sizeBytes: 2_000,
      sha256: sha("b"),
    },
  ];
  const sortedMedia = [...mediaDigestMap].sort((left, right) =>
    left.materialKey.localeCompare(right.materialKey));
  const selection = {
    schemaVersion: "clipiq.editorial-candidate-selection/v2",
    status: "machine_assisted_draft",
    createdAt: "2026-07-26",
    selectionDigestSha256: jsonSha(candidatePool),
    digestScope: "SHA256(JSON.stringify(parsed candidate-pool.json))",
    mediaDigestMapSha256: jsonSha(sortedMedia),
    mediaDigestScope: "materialKey-sorted parsed media digest map",
    roots: {
      wuchaoshan: "C:\\Videos\\午潮山",
      guozhuang: "C:\\Videos\\郭庄",
      dali: "C:\\Videos\\大理",
    },
    counts: {
      dev: 1,
      holdout: 1,
      total: 2,
    },
    workload: {
      durationSecFromRoundedEntries: 70,
      totalBytes: 3_000,
      landscapeCount: 2,
      portraitCount: 0,
      decodeTier: "D3",
      ioTier: "I3",
      storageClass: "local_ssd",
      storageEvidence: "synthetic fixture",
    },
    devMachineEventDrafts: [{
      group: "dev-ridge-checkpoint-v2",
      eventName: "步道入口到第一处山脊观景 checkpoint",
      materials: ["dev-material-1"],
    }],
    holdoutPolicy: {
      groups: ["holdout-sealed-event"],
      preservedFromSelectionVersion: "editorial-m0-candidate-pool-v1",
      contentReviewed: false,
      metadataReusedWithoutSourceRead: true,
      allowedBeforeMilestone: ["metadata"],
      forbiddenBeforeMilestone: ["frame decode", "audio playback"],
    },
    reviewState: {
      semanticGroundTruthComplete: false,
      audioListeningComplete: false,
      humanEditorialCasesComplete: false,
    },
    limitations: [
      "机器建议不是人工真值。",
      "封存素材不得读取。",
    ],
  };
  const frozenSelection = {
    version: 1,
    trustedCandidatePoolSelectionDigestSha256:
      selection.selectionDigestSha256,
    trustedMediaDigestMapDigestSha256: selection.mediaDigestMapSha256,
    allowedDevGroups: [{
      group: "dev-ridge-checkpoint-v2",
      allowedDevMaterialKeys: ["dev-material-1"],
    }],
  };
  const expectedFrozenSelectionDigestSha256 =
    digestEditorialCaseAuthoringFrozenSelection(frozenSelection);
  return {
    candidatePool,
    mediaDigestMap,
    selection,
    frozenSelection,
    expectedFrozenSelectionDigestSha256,
  };
}

function frozenBoundary() {
  const {
    frozenSelection,
    expectedFrozenSelectionDigestSha256,
  } = candidateDocuments();
  return { frozenSelection, expectedFrozenSelectionDigestSha256 };
}

function resolvedSource() {
  return {
    materialKey: "dev-material-1",
    file: "午潮山 Dev/素材 01.mp4",
    sha256: sha("a"),
    sizeBytes: 1_000,
    ffprobe: {
      documentDigestSha256: sha("c"),
      durationSec: 60,
      width: 3840,
      height: 2880,
      fps: 59.94,
      codec: "hevc",
      bitDepth: 10,
      audioChannels: 2,
    },
  };
}

async function packetFixture(): Promise<EditorialCaseAuthoringPacket> {
  const documents = candidateDocuments();
  const result = await buildEditorialCaseAuthoringPacket({
    ...documents,
    datasetId: "dataset-dev-v1",
    group: "dev-ridge-checkpoint-v2",
    createdAt: "2026-07-26T04:00:00.000Z",
    resolveSource: () => resolvedSource(),
  });
  if (!result.valid) {
    throw new Error(JSON.stringify(result.errors));
  }
  return result.value;
}

function datasetFixture(): VlogEvaluationDatasetManifest {
  return {
    version: 1,
    id: "dataset-dev-v1",
    materials: [{
      key: "dev-material-1",
      file: "午潮山 Dev/素材 01.mp4",
      durationSec: 60,
      orientation: "landscape",
      eventKey: "human-ridge-event",
      shotRoles: ["wide", "person", "action", "detail", "reaction"],
      traits: [],
      identities: [],
      sha256: sha("a"),
    }],
  };
}

function finalRanges() {
  const range = (
    id: string,
    startSec: number,
    endSec: number,
    description: string,
  ) => ({
    id,
    materialKey: "dev-material-1",
    startSec,
    endSec,
    description,
  });
  return [
    range("human-setup", 0, 4, "真人确认的事件入口"),
    range("human-action", 4, 8, "开始行走"),
    range("human-obstacle", 8, 12, "路面坡度增加"),
    range("human-turn", 12, 16, "转入山脊方向"),
    range("human-result", 16, 20, "抵达第一处观景点"),
    range("human-reaction", 20, 24, "人物驻足观察"),
    range("human-ending", 24, 28, "观景 checkpoint 收束"),
    range("human-delete", 28, 32, "重复移动镜头"),
    range("human-broll", 32, 36, "与地点相关的环境空镜"),
    range("human-decoy", 36, 40, "与事件无关的空镜负例"),
  ];
}

function decisionValues() {
  const beat = (
    id: string,
    role: string,
    rangeId: string,
    summary: string,
  ) => ({ id, role, rangeIds: [rangeId], summary });
  return new Map<string, unknown>([
    ["event-boundary", {
      caseId: "human-dev-ridge-case",
      title: "真人确认的第一处山脊观景 checkpoint",
      eventKey: "human-ridge-event",
      materialKeys: ["dev-material-1"],
      stressors: [],
      humanReference: {
        summary: "只叙述入口到第一处观景点，不宣称登顶。",
        notes: ["允许微调节奏，但不得把后续上升包装成登顶。"],
        frameAccurateReplicationRequired: false,
      },
    }],
    ["material:dev-material-1", {
      materialKey: "dev-material-1",
      ranges: finalRanges(),
      mustKeepRangeIds: [
        "human-setup",
        "human-result",
        "human-reaction",
        "human-ending",
      ],
      suggestedDeleteRangeIds: ["human-delete"],
    }],
    ["beat:setup", beat(
      "human-beat-setup",
      "setup",
      "human-setup",
      "建立入口和行程目标",
    )],
    ["beat:action", beat(
      "human-beat-action",
      "attempt",
      "human-action",
      "开始沿步道上升",
    )],
    ["beat:obstacle", beat(
      "human-beat-obstacle",
      "obstacle",
      "human-obstacle",
      "坡度构成真实阻碍",
    )],
    ["beat:turn", beat(
      "human-beat-turn",
      "turn",
      "human-turn",
      "路线转向山脊",
    )],
    ["beat:reaction", beat(
      "human-beat-reaction",
      "reaction",
      "human-reaction",
      "保留抵达后的真实反应",
    )],
    ["beat:result", beat(
      "human-beat-result",
      "result",
      "human-result",
      "抵达第一处观景 checkpoint",
    )],
    ["beat:ending", beat(
      "human-beat-ending",
      "ending",
      "human-ending",
      "在第一处观景点收束",
    )],
    ["techniques", {
      available: [
        {
          id: "human-tech-open-loop",
          technique: "open_loop",
          rationale: "入口建立目标，观景点兑现阶段结果。",
          evidenceRangeIds: ["human-setup", "human-result"],
        },
        {
          id: "human-tech-reversal",
          technique: "reversal",
          rationale: "一个真实预期可以用素材结果核对。",
          evidenceRangeIds: ["human-setup", "human-result"],
        },
      ],
      unavailable: [{
        id: "human-tech-unavailable",
        technique: "montage",
        rationale: "过程种类不足，不制造蒙太奇。",
        evidenceRangeIds: [],
      }],
    }],
    ["negative-examples", {
      setupPayoffPairs: [{
        id: "human-open-loop-pair",
        technique: "open_loop",
        setupRangeIds: ["human-setup"],
        payoffRangeIds: ["human-result"],
        rationale: "阶段目标在第一处观景点得到兑现。",
      }],
      reversals: [
        {
          id: "human-authentic-reversal",
          kind: "authentic",
          expectationRangeIds: ["human-setup"],
          outcomeRangeIds: ["human-result"],
          audienceExpectation: "步道入口后会抵达阶段观景点",
          actualOutcome: "素材展示了第一处观景 checkpoint",
          rationale: "预期和结果都有明确素材范围。",
        },
        {
          id: "human-false-reversal",
          kind: "false_positive",
          expectationRangeIds: ["human-setup"],
          outcomeRangeIds: ["human-ending"],
          audienceExpectation: "第一处观景点就是山顶",
          actualOutcome: "后续仍在上升，不能宣称登顶",
          rationale: "checkpoint 不等于完整徒步终点。",
        },
      ],
    }],
    ["broll-pairs", [
      {
        id: "human-broll-relevant",
        relation: "relevant",
        dialogueRangeId: "human-setup",
        visualRangeId: "human-broll",
        rationale: "空镜直接展示所述步道环境。",
      },
      {
        id: "human-broll-unrelated",
        relation: "unrelated",
        dialogueRangeId: "human-setup",
        visualRangeId: "human-decoy",
        rationale: "该空镜与入口事件无关。",
      },
    ]],
    ["cut-points", [
      {
        id: "human-cut-allowed",
        kind: "allowed",
        materialKey: "dev-material-1",
        atSec: 4,
        rationale: "动作语义单元结束。",
      },
      {
        id: "human-cut-forbidden",
        kind: "forbidden",
        materialKey: "dev-material-1",
        atSec: 6,
        rationale: "动作仍在连续进行。",
      },
    ]],
    ["music-windows", [
      {
        id: "human-music-entry",
        kind: "entry",
        materialKey: "dev-material-1",
        startSec: 0,
        endSec: 2,
        rationale: "入口环境声后可进入音乐。",
      },
      {
        id: "human-music-change",
        kind: "emotion_change",
        materialKey: "dev-material-1",
        startSec: 12,
        endSec: 14,
        emotion: "吃力转开阔",
        rationale: "路线转向观景点后情绪变化。",
      },
      {
        id: "human-music-exit",
        kind: "exit",
        materialKey: "dev-material-1",
        startSec: 26,
        endSec: 28,
        rationale: "checkpoint 收束时退出音乐。",
      },
    ]],
  ]);
}

function humanReview(
  packet: EditorialCaseAuthoringPacket,
): EditorialCaseHumanReview {
  const values = decisionValues();
  const payload: EditorialCaseHumanReviewPayload = {
    version: 1,
    packetDigestSha256: packet.packetDigestSha256,
    manifestId: "editorial-dev-authoring-v1",
    reviewer: {
      key: "reviewer-xuluo-001",
      name: "徐洛",
    },
    confirmedAt: "2026-07-26T05:00:00.000Z",
    decisions: packet.unresolvedChecklist.map((item) => ({
      checklistId: item.id,
      decision: "change",
      machineSuggestionProjectionDigestSha256:
        item.machineSuggestionProjectionDigestSha256,
      value: structuredClone(values.get(item.id)),
      note: "真人逐项看片听声后显式填写。",
    })),
  };
  const reviewDigestSha256 = digestEditorialCaseHumanReview(payload);
  return {
    ...payload,
    reviewDigestSha256,
    signature: signReviewerDigest(reviewDigestSha256),
  };
}

function resignHumanReview(
  review: EditorialCaseHumanReview,
): EditorialCaseHumanReview {
  review.reviewDigestSha256 = digestEditorialCaseHumanReview(review);
  review.signature = signReviewerDigest(review.reviewDigestSha256);
  return review;
}

function mutableDecision(
  review: EditorialCaseHumanReview,
  checklistId: string,
): Record<string, any> {
  const decision = review.decisions.find((item) =>
    item.checklistId === checklistId);
  if (!decision) throw new Error(`missing decision ${checklistId}`);
  return decision as unknown as Record<string, any>;
}

describe("Dev-only editorial case authoring", () => {
  it("先完成 Dev 安全预检，再解析 source，并把机器建议与正式 unresolved 字段分离", async () => {
    const documents = candidateDocuments();
    const resolvedKeys: string[] = [];
    const result = await buildEditorialCaseAuthoringPacket({
      ...documents,
      datasetId: "dataset-dev-v1",
      group: "dev-ridge-checkpoint-v2",
      createdAt: "2026-07-26T04:00:00.000Z",
      resolveSource: (request) => {
        resolvedKeys.push(request.materialKey);
        return resolvedSource();
      },
    });

    expect(result.valid).toBe(true);
    if (!result.valid) return;
    expect(resolvedKeys).toEqual(["dev-material-1"]);
    expect(result.value).toMatchObject({
      reviewStatus: "machine_assisted_draft",
      frozenSelectionDigestSha256:
        documents.expectedFrozenSelectionDigestSha256,
      candidatePoolSelectionDigestSha256:
        documents.selection.selectionDigestSha256,
      mediaDigestMapSha256: documents.selection.mediaDigestMapSha256,
      materialKeys: ["dev-material-1"],
      machineSuggestions: {
        eventName: "步道入口到第一处山脊观景 checkpoint",
      },
    });
    expect(result.value.machineSuggestions.ranges).toEqual([{
      materialKey: "dev-material-1",
      id: "machine-range-setup",
      startSec: 1,
      endSec: 4,
      description: "机器建议的入口建立镜头",
    }]);
    expect(result.value.unresolvedChecklist.every(
      (item) =>
        item.status === "unresolved"
        && item.required
        && /^[a-f0-9]{64}$/.test(
          item.machineSuggestionProjectionDigestSha256,
        ),
    )).toBe(true);
    expect(result.value.unresolvedChecklist.find(
      (item) => item.id === "event-boundary",
    )?.machineSuggestionProjection).not.toBeNull();
    expect(result.value.unresolvedChecklist.find(
      (item) => item.id === "beat:setup",
    )?.machineSuggestionProjection).toBeNull();
    expect(result.value.unresolvedChecklist.map((item) => item.id)).toEqual(
      expect.arrayContaining([
        "event-boundary",
        "material:dev-material-1",
        "beat:setup",
        "beat:action",
        "beat:turn",
        "beat:reaction",
        "beat:result",
        "beat:ending",
        "techniques",
        "negative-examples",
        "broll-pairs",
        "cut-points",
        "music-windows",
      ]),
    );
    expect(inspectEditorialCaseAuthoringPacket(result.value).valid).toBe(true);
  });

  it("Holdout 与同源 allowlist 一起重标并重算，仍由外置 pinned digest 在 resolver 前拒绝", async () => {
    const documents = candidateDocuments();
    const disguised = documents.candidatePool[1];
    disguised.split = "dev";
    disguised.group = "dev-ridge-checkpoint-v2";
    disguised.materialKey = "dev-disguised-secret-1";
    disguised.file = "午潮山 Dev/伪装素材.mp4";
    disguised.storageClass = "local_ssd";
    disguised.frameReviewed = true;
    disguised.reviewStatus = "machine_assisted_draft";
    disguised.machineEventName = "步道入口到第一处山脊观景 checkpoint";
    disguised.machineStoryRoles = ["setup", "ending"];
    disguised.machineRanges = [{
      id: "machine-disguised-range",
      startSec: 0,
      endSec: 5,
      description: "攻击者伪造的机器建议",
    }];
    documents.mediaDigestMap[1].materialKey = disguised.materialKey;
    documents.mediaDigestMap[1].file = disguised.file;
    documents.selection.devMachineEventDrafts[0].materials.push(
      disguised.materialKey,
    );
    documents.selection.counts = { dev: 2, holdout: 0, total: 2 };
    documents.selection.selectionDigestSha256 = jsonSha(
      documents.candidatePool,
    );
    documents.selection.mediaDigestMapSha256 = jsonSha(
      [...documents.mediaDigestMap].sort((left, right) =>
        left.materialKey.localeCompare(right.materialKey)),
    );
    documents.frozenSelection
      .trustedCandidatePoolSelectionDigestSha256 =
        documents.selection.selectionDigestSha256;
    documents.frozenSelection.trustedMediaDigestMapDigestSha256 =
      documents.selection.mediaDigestMapSha256;
    documents.frozenSelection.allowedDevGroups[0].allowedDevMaterialKeys.push(
      disguised.materialKey,
    );
    let resolverCalls = 0;
    const result = await buildEditorialCaseAuthoringPacket({
      ...documents,
      datasetId: "dataset-dev-v1",
      group: "dev-ridge-checkpoint-v2",
      createdAt: "2026-07-26T04:00:00.000Z",
      resolveSource: () => {
        resolverCalls += 1;
        throw new Error("Holdout resolver 不应被调用");
      },
    });

    expect(result.valid).toBe(false);
    expect(resolverCalls).toBe(0);
    if (result.valid) return;
    expect(result.errors.map((item) => item.code)).toContain(
      "FROZEN_SELECTION_DIGEST_MISMATCH",
    );
  });

  it("具名 reviewer 显式决定全部 checklist 后稳定 finalize 为现有 Case 结构", async () => {
    const packet = await packetFixture();
    const review = humanReview(packet);
    const first = finalizeEditorialCaseAuthoring({
      packet,
      ...frozenBoundary(),
      humanReview: review,
      dataset: datasetFixture(),
      trustedReviewerKeys: reviewerTrust,
    });
    const reorderedPacket = {
      packetDigestSha256: packet.packetDigestSha256,
      ...Object.fromEntries(
        Object.entries(packet).filter(([key]) =>
          key !== "packetDigestSha256"),
      ),
    };
    const second = finalizeEditorialCaseAuthoring({
      packet: reorderedPacket,
      ...frozenBoundary(),
      humanReview: structuredClone(review),
      dataset: datasetFixture(),
      trustedReviewerKeys: reviewerTrust,
    });

    expect(first.valid).toBe(true);
    expect(second.valid).toBe(true);
    if (!first.valid || !second.valid) return;
    expect(first.value.case).toMatchObject({
      id: "human-dev-ridge-case",
      split: "dev",
      eventKey: "human-ridge-event",
      materialKeys: ["dev-material-1"],
    });
    expect(first.value.case.title).not.toBe(
      packet.machineSuggestions.eventName,
    );
    expect(first.value.case.storyBeats).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ role: "setup" }),
        expect.objectContaining({ role: "attempt" }),
        expect.objectContaining({ role: "obstacle" }),
        expect.objectContaining({ role: "turn" }),
        expect.objectContaining({ role: "reaction" }),
        expect.objectContaining({ role: "result" }),
        expect.objectContaining({ role: "ending" }),
      ]),
    );
    expect(first.value.reviewer).toEqual({
      key: "reviewer-xuluo-001",
      name: "徐洛",
      confirmedAt: "2026-07-26T05:00:00.000Z",
    });
    expect(first.value.pendingGlobalValidation.every(
      (item) => item.code === "CASE_SPLIT_MISSING",
    )).toBe(true);
    expect(first.value.caseDigestSha256).toBe(
      second.value.caseDigestSha256,
    );
    expect(first.value.manifestDigestSha256).toBe(
      second.value.manifestDigestSha256,
    );
  });

  it("unsigned、未知信任根和 reviewer/key 不对应时都不能 finalize", async () => {
    const packet = await packetFixture();
    const unsigned = humanReview(packet) as EditorialCaseHumanReview & {
      signature?: unknown;
    };
    delete unsigned.signature;
    const unsignedInspection = inspectEditorialCaseHumanReview(
      unsigned,
      packet,
    );
    expect(unsignedInspection.valid).toBe(false);
    if (!unsignedInspection.valid) {
      expect(unsignedInspection.errors.map((item) => item.code)).toContain(
        "HUMAN_REVIEW_SIGNATURE_MISSING",
      );
    }

    const untrusted = finalizeEditorialCaseAuthoring({
      packet,
      ...frozenBoundary(),
      humanReview: humanReview(packet),
      dataset: datasetFixture(),
      trustedReviewerKeys: [],
    });
    expect(untrusted.valid).toBe(false);
    if (!untrusted.valid) {
      expect(untrusted.errors.map((item) => item.code)).toContain(
        "HUMAN_REVIEW_SIGNATURE_UNTRUSTED",
      );
    }

    const wrongReviewer = humanReview(packet);
    wrongReviewer.reviewer.key = "reviewer-not-authorized";
    resignHumanReview(wrongReviewer);
    const reviewerMismatch = finalizeEditorialCaseAuthoring({
      packet,
      ...frozenBoundary(),
      humanReview: wrongReviewer,
      dataset: datasetFixture(),
      trustedReviewerKeys: reviewerTrust,
    });
    expect(reviewerMismatch.valid).toBe(false);
    if (!reviewerMismatch.valid) {
      expect(reviewerMismatch.errors.map((item) => item.code)).toContain(
        "HUMAN_REVIEW_SIGNATURE_UNTRUSTED",
      );
      expect(reviewerMismatch.errors.map((item) => item.message).join(" ")).toContain(
        "expectedReviewerId",
      );
    }
  });

  it("自洽伪造 packet 即使取得合法 reviewer 签名，也不能绕过 finalize 的冻结 Dev 边界", async () => {
    const packet = structuredClone(await packetFixture());
    const attackerFrozenSelection = structuredClone(
      candidateDocuments().frozenSelection,
    );
    attackerFrozenSelection.trustedCandidatePoolSelectionDigestSha256 =
      sha("d");
    attackerFrozenSelection.trustedMediaDigestMapDigestSha256 = sha("e");
    packet.frozenSelectionDigestSha256 =
      digestEditorialCaseAuthoringFrozenSelection(attackerFrozenSelection);
    packet.candidatePoolSelectionDigestSha256 = sha("d");
    packet.mediaDigestMapSha256 = sha("e");
    packet.packetDigestSha256 = digestEditorialCaseAuthoringPacket(packet);

    expect(inspectEditorialCaseAuthoringPacket(packet).valid).toBe(true);
    const signedReview = humanReview(packet);
    expect(inspectEditorialCaseHumanReview(signedReview, packet).valid).toBe(
      true,
    );

    const result = finalizeEditorialCaseAuthoring({
      packet,
      ...frozenBoundary(),
      humanReview: signedReview,
      dataset: datasetFixture(),
      trustedReviewerKeys: reviewerTrust,
    });

    expect(result.valid).toBe(false);
    if (!result.valid) {
      expect(result.errors.map((item) => item.code)).toEqual(
        expect.arrayContaining([
          "PACKET_FROZEN_SELECTION_DIGEST_MISMATCH",
          "PACKET_TRUSTED_SELECTION_DIGEST_MISMATCH",
          "PACKET_TRUSTED_MEDIA_DIGEST_MISMATCH",
        ]),
      );
    }
  });

  it("执行 accept/change/reject 的投影语义，并要求 decision 回绑 checklist digest", async () => {
    const packet = await packetFixture();
    const eventChecklist = packet.unresolvedChecklist.find(
      (item) => item.id === "event-boundary",
    )!;

    const accepted = humanReview(packet);
    const acceptedEvent = mutableDecision(accepted, "event-boundary");
    acceptedEvent.decision = "accept";
    acceptedEvent.value = structuredClone(
      eventChecklist.machineSuggestionProjection,
    );
    resignHumanReview(accepted);
    expect(inspectEditorialCaseHumanReview(accepted, packet).valid).toBe(true);
    const acceptDataset = datasetFixture();
    acceptDataset.materials[0].eventKey = "dev-ridge-checkpoint-v2";
    const acceptedFinal = finalizeEditorialCaseAuthoring({
      packet,
      ...frozenBoundary(),
      humanReview: accepted,
      dataset: acceptDataset,
      trustedReviewerKeys: reviewerTrust,
    });
    expect(acceptedFinal.valid).toBe(true);

    const acceptChanged = humanReview(packet);
    mutableDecision(acceptChanged, "event-boundary").decision = "accept";
    resignHumanReview(acceptChanged);
    const acceptChangedInspection = inspectEditorialCaseHumanReview(
      acceptChanged,
      packet,
    );
    expect(acceptChangedInspection.valid).toBe(false);
    if (!acceptChangedInspection.valid) {
      expect(acceptChangedInspection.errors.map((item) => item.code)).toContain(
        "ACCEPT_VALUE_MISMATCH",
      );
    }

    const acceptWithoutSuggestion = humanReview(packet);
    mutableDecision(acceptWithoutSuggestion, "beat:setup").decision = "accept";
    resignHumanReview(acceptWithoutSuggestion);
    const noSuggestionInspection = inspectEditorialCaseHumanReview(
      acceptWithoutSuggestion,
      packet,
    );
    expect(noSuggestionInspection.valid).toBe(false);
    if (!noSuggestionInspection.valid) {
      expect(noSuggestionInspection.errors.map((item) => item.code)).toContain(
        "ACCEPT_WITHOUT_MACHINE_SUGGESTION",
      );
    }

    const unchanged = humanReview(packet);
    mutableDecision(unchanged, "event-boundary").value = structuredClone(
      eventChecklist.machineSuggestionProjection,
    );
    resignHumanReview(unchanged);
    const unchangedInspection = inspectEditorialCaseHumanReview(
      unchanged,
      packet,
    );
    expect(unchangedInspection.valid).toBe(false);
    if (!unchangedInspection.valid) {
      expect(unchangedInspection.errors.map((item) => item.code)).toContain(
        "CHANGE_VALUE_UNCHANGED",
      );
    }

    const rejected = humanReview(packet);
    const rejectedEvent = mutableDecision(rejected, "event-boundary");
    rejectedEvent.decision = "reject";
    rejectedEvent.replacement = structuredClone(rejectedEvent.value);
    delete rejectedEvent.value;
    resignHumanReview(rejected);
    expect(inspectEditorialCaseHumanReview(rejected, packet).valid).toBe(true);

    const rejectedButReused = humanReview(packet);
    const rejectedReuseEvent = mutableDecision(
      rejectedButReused,
      "event-boundary",
    );
    rejectedReuseEvent.decision = "reject";
    rejectedReuseEvent.replacement = structuredClone(
      eventChecklist.machineSuggestionProjection,
    );
    delete rejectedReuseEvent.value;
    resignHumanReview(rejectedButReused);
    const rejectedReuseInspection = inspectEditorialCaseHumanReview(
      rejectedButReused,
      packet,
    );
    expect(rejectedReuseInspection.valid).toBe(false);
    if (!rejectedReuseInspection.valid) {
      expect(rejectedReuseInspection.errors.map((item) => item.code)).toContain(
        "REJECT_REPLACEMENT_REUSES_MACHINE_SUGGESTION",
      );
    }

    const rebound = humanReview(packet);
    mutableDecision(
      rebound,
      "event-boundary",
    ).machineSuggestionProjectionDigestSha256 = sha("f");
    resignHumanReview(rebound);
    const reboundInspection = inspectEditorialCaseHumanReview(
      rebound,
      packet,
    );
    expect(reboundInspection.valid).toBe(false);
    if (!reboundInspection.valid) {
      expect(reboundInspection.errors.map((item) => item.code)).toContain(
        "DECISION_PROJECTION_BINDING_MISMATCH",
      );
    }
  });

  it("拒绝根 machineSuggestions 与 material 投影分叉，即使攻击者重算 packet digest", async () => {
    const packet = structuredClone(await packetFixture());
    packet.machineSuggestions.materialStoryRoles[0].storyRoles.push(
      "fabricated-role",
    );
    packet.packetDigestSha256 = digestEditorialCaseAuthoringPacket(packet);
    const inspection = inspectEditorialCaseAuthoringPacket(packet);

    expect(inspection.valid).toBe(false);
    if (!inspection.valid) {
      expect(inspection.errors.map((item) => item.code)).toContain(
        "ROOT_MACHINE_SUGGESTIONS_MISMATCH",
      );
    }
  });

  it("candidate、packet 和 review 的 sparse arrays 都结构化拒绝且不触发 resolver", async () => {
    const documents = candidateDocuments();
    delete documents.candidatePool[0].machineStoryRoles[0];
    let resolverCalls = 0;
    const build = await buildEditorialCaseAuthoringPacket({
      ...documents,
      datasetId: "dataset-dev-v1",
      group: "dev-ridge-checkpoint-v2",
      createdAt: "2026-07-26T04:00:00.000Z",
      resolveSource: () => {
        resolverCalls += 1;
        return resolvedSource();
      },
    });
    expect(build.valid).toBe(false);
    expect(resolverCalls).toBe(0);
    if (!build.valid) {
      expect(build.errors.map((item) => item.code)).toContain(
        "SPARSE_ARRAY_FORBIDDEN",
      );
    }

    const packet = structuredClone(await packetFixture());
    delete packet.unresolvedChecklist[0];
    const packetInspection = inspectEditorialCaseAuthoringPacket(packet);
    expect(packetInspection.valid).toBe(false);
    if (!packetInspection.valid) {
      expect(packetInspection.errors.map((item) => item.code)).toContain(
        "SPARSE_ARRAY_FORBIDDEN",
      );
    }

    const cleanPacket = await packetFixture();
    const review = humanReview(cleanPacket);
    delete review.decisions[0];
    const reviewInspection = inspectEditorialCaseHumanReview(
      review,
      cleanPacket,
    );
    expect(reviewInspection.valid).toBe(false);
    if (!reviewInspection.valid) {
      expect(reviewInspection.errors.map((item) => item.code)).toContain(
        "SPARSE_ARRAY_FORBIDDEN",
      );
    }
  });

  it("拒绝缺失/机器隐式值、未知字段、重复素材和越界人工 range", async () => {
    const packet = await packetFixture();
    const missingValue = humanReview(packet) as EditorialCaseHumanReview & {
      decisions: Array<Record<string, unknown>>;
    };
    delete missingValue.decisions[0].value;
    missingValue.reviewDigestSha256 = digestEditorialCaseHumanReview(
      missingValue,
    );
    const missingInspection = inspectEditorialCaseHumanReview(
      missingValue,
      packet,
    );
    expect(missingInspection.valid).toBe(false);
    if (!missingInspection.valid) {
      expect(missingInspection.errors.map((item) => item.code)).toContain(
        "EXPLICIT_DECISION_VALUE_MISSING",
      );
    }

    const outOfBounds = humanReview(packet);
    const materialValue = mutableDecision(
      outOfBounds,
      "material:dev-material-1",
    ).value as {
      ranges: Array<{ endSec: number }>;
    };
    materialValue.ranges[0].endSec = 61;
    resignHumanReview(outOfBounds);
    const boundedResult = finalizeEditorialCaseAuthoring({
      packet,
      ...frozenBoundary(),
      humanReview: outOfBounds,
      dataset: datasetFixture(),
      trustedReviewerKeys: reviewerTrust,
    });
    expect(boundedResult.valid).toBe(false);
    if (!boundedResult.valid) {
      expect(boundedResult.errors.map((item) => item.code)).toContain(
        "SOURCE_RANGE_OUT_OF_BOUNDS",
      );
    }

    const documents = candidateDocuments();
    documents.candidatePool.push(structuredClone(documents.candidatePool[0]));
    documents.selection.selectionDigestSha256 = jsonSha(
      documents.candidatePool,
    );
    documents.selection.counts.dev = 2;
    documents.selection.counts.total = 3;
    documents.selection.workload.durationSecFromRoundedEntries = 130;
    documents.selection.workload.totalBytes = 4_000;
    documents.selection.workload.landscapeCount = 3;
    let resolverCalls = 0;
    const duplicate = await buildEditorialCaseAuthoringPacket({
      ...documents,
      datasetId: "dataset-dev-v1",
      group: "dev-ridge-checkpoint-v2",
      createdAt: "2026-07-26T04:00:00.000Z",
      resolveSource: () => {
        resolverCalls += 1;
        return resolvedSource();
      },
    });
    expect(duplicate.valid).toBe(false);
    expect(resolverCalls).toBe(0);
    if (!duplicate.valid) {
      expect(duplicate.errors.map((item) => item.code)).toContain(
        "DUPLICATE_MATERIAL",
      );
    }
  });

  it("循环、unknown 和非有限输入均结构化失败且不抛出", async () => {
    const documents = candidateDocuments();
    const cyclic = structuredClone(documents.candidatePool) as Array<
      Record<string, unknown>
    >;
    cyclic[0].cycle = cyclic;
    let resolverCalls = 0;
    const cyclicResult = await buildEditorialCaseAuthoringPacket({
      ...documents,
      candidatePool: cyclic,
      datasetId: "dataset-dev-v1",
      group: "dev-ridge-checkpoint-v2",
      createdAt: "2026-07-26T04:00:00.000Z",
      resolveSource: () => {
        resolverCalls += 1;
        return resolvedSource();
      },
    });
    expect(cyclicResult.valid).toBe(false);
    expect(resolverCalls).toBe(0);
    if (!cyclicResult.valid) {
      expect(cyclicResult.errors.map((item) => item.code)).toEqual(
        expect.arrayContaining(["CYCLIC_VALUE", "UNKNOWN_FIELD"]),
      );
    }

    const packet = await packetFixture();
    const nonFinite = humanReview(packet);
    (mutableDecision(
      nonFinite,
      "material:dev-material-1",
    ).value as { ranges: Array<{ startSec: number }> })
      .ranges[0].startSec = Number.POSITIVE_INFINITY;
    expect(() =>
      inspectEditorialCaseHumanReview(nonFinite, packet)
    ).not.toThrow();
    const nonFiniteResult = inspectEditorialCaseHumanReview(
      nonFinite,
      packet,
    );
    expect(nonFiniteResult.valid).toBe(false);
    if (!nonFiniteResult.valid) {
      expect(nonFiniteResult.errors.map((item) => item.code)).toContain(
        "NON_FINITE_NUMBER",
      );
    }
  });
});
