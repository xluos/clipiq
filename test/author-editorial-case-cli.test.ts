import {
  createHash,
  generateKeyPairSync,
} from "node:crypto";
import {
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  digestEditorialCaseAuthoringFrozenSelection,
  inspectEditorialCaseAuthoringPacket,
  type EditorialCaseHumanReviewWorksheet,
} from "../electron/editorial/editorial-case-authoring";
import { canonicalEditorialCasesJson } from "../electron/editorial/editorial-cases";
import {
  AuthorEditorialCaseCliError,
  parseAuthorEditorialCaseArgs,
  runAuthorEditorialCaseCli,
} from "../scripts/author-editorial-case";

const temporaryDirectories: string[] = [];

afterEach(async () => {
  await Promise.all(temporaryDirectories.splice(0).map((directory) =>
    rm(directory, { recursive: true, force: true })));
});

async function temporaryDirectory(): Promise<string> {
  const directory = await mkdtemp(
    path.join(os.tmpdir(), "clipiq-author-cli-"),
  );
  temporaryDirectories.push(directory);
  return directory;
}

function jsonSha(value: unknown): string {
  return createHash("sha256")
    .update(JSON.stringify(value), "utf8")
    .digest("hex");
}

function fixtureDocuments(input: {
  file: string;
  sha256: string;
  sizeBytes: number;
}) {
  const candidatePool = [{
    split: "dev",
    group: "dev-cli-group",
    materialKey: "dev-cli-material",
    file: input.file,
    durationSec: 40,
    sizeBytes: input.sizeBytes,
    width: 1920,
    height: 1080,
    fps: 25,
    codec: "h264",
    bitDepth: 8,
    audioChannels: 2,
    storageClass: "local_ssd",
    frameReviewed: true,
    reviewStatus: "machine_assisted_draft",
    machineEventName: "CLI 合成 Dev 事件",
    machineStoryRoles: ["setup", "ending"],
    machineRanges: [{
      id: "machine-cli-setup",
      startSec: 0,
      endSec: 3,
      description: "机器建议入口",
    }],
  }];
  const mediaDigestMap = [{
    materialKey: "dev-cli-material",
    file: input.file,
    sizeBytes: input.sizeBytes,
    sha256: input.sha256,
  }];
  const selection = {
    schemaVersion: "clipiq.editorial-candidate-selection/v2",
    status: "machine_assisted_draft",
    createdAt: "2026-07-26",
    selectionDigestSha256: jsonSha(candidatePool),
    digestScope: "SHA256(JSON.stringify(parsed candidate-pool.json))",
    mediaDigestMapSha256: jsonSha(mediaDigestMap),
    mediaDigestScope: "materialKey-sorted parsed media digest map",
    roots: {
      wuchaoshan: "C:\\Videos\\午潮山",
      guozhuang: "C:\\Videos\\郭庄",
      dali: "C:\\Videos\\大理",
    },
    counts: { dev: 1, holdout: 0, total: 1 },
    workload: {
      durationSecFromRoundedEntries: 40,
      totalBytes: input.sizeBytes,
      landscapeCount: 1,
      portraitCount: 0,
      decodeTier: "D1",
      ioTier: "I1",
      storageClass: "local_ssd",
      storageEvidence: "synthetic CLI fixture",
    },
    devMachineEventDrafts: [{
      group: "dev-cli-group",
      eventName: "CLI 合成 Dev 事件",
      materials: ["dev-cli-material"],
    }],
    holdoutPolicy: {
      groups: [],
      preservedFromSelectionVersion: "synthetic-v1",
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
    limitations: ["机器建议不是人工真值。"],
  };
  const frozenSelection = {
    version: 1,
    trustedCandidatePoolSelectionDigestSha256:
      selection.selectionDigestSha256,
    trustedMediaDigestMapDigestSha256: selection.mediaDigestMapSha256,
    allowedDevGroups: [{
      group: "dev-cli-group",
      allowedDevMaterialKeys: ["dev-cli-material"],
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

function initArgs(input: {
  sourceRoot: string;
  output: string;
  group?: string;
  allowlistDigestSha256?: string;
}): string[] {
  return [
    "init",
    "--candidate-pool",
    "candidate.json",
    "--selection",
    "selection.json",
    "--media-map",
    "media.json",
    "--dev-allowlist",
    "allowlist.json",
    "--dev-allowlist-sha256",
    input.allowlistDigestSha256 || "a".repeat(64),
    "--dataset-id",
    "dataset-cli-v1",
    "--group",
    input.group || "dev-cli-group",
    "--source-root",
    input.sourceRoot,
    "--output",
    input.output,
  ];
}

function metadataReader(documents: ReturnType<typeof fixtureDocuments>) {
  return async (filePath: string): Promise<unknown> => {
    const basename = path.basename(filePath);
    if (basename === "candidate.json") return documents.candidatePool;
    if (basename === "selection.json") return documents.selection;
    if (basename === "media.json") return documents.mediaDigestMap;
    if (basename === "allowlist.json") return documents.frozenSelection;
    throw new Error(`unexpected metadata path ${filePath}`);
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
    materialKey: "dev-cli-material",
    startSec,
    endSec,
    description,
  });
  return [
    range("human-setup", 0, 3, "建立事件"),
    range("human-action", 3, 6, "开始行动"),
    range("human-obstacle", 6, 9, "遇到阻碍"),
    range("human-turn", 9, 12, "发生转折"),
    range("human-result", 12, 15, "得到结果"),
    range("human-reaction", 15, 18, "真实反应"),
    range("human-ending", 18, 21, "事件收束"),
    range("human-delete", 21, 24, "重复片段"),
    range("human-broll", 24, 27, "相关空镜"),
    range("human-decoy", 27, 30, "无关空镜"),
  ];
}

function reviewValues(): Map<string, unknown> {
  const beat = (
    id: string,
    role: string,
    rangeId: string,
    summary: string,
  ) => ({ id, role, rangeIds: [rangeId], summary });
  return new Map<string, unknown>([
    ["event-boundary", {
      caseId: "human-cli-case",
      title: "人工确认 CLI Dev 事件",
      eventKey: "human-cli-event",
      materialKeys: ["dev-cli-material"],
      stressors: [],
      humanReference: {
        summary: "人工确认的合成测试事件。",
        notes: ["只用于 CLI 合成测试。"],
        frameAccurateReplicationRequired: false,
      },
    }],
    ["material:dev-cli-material", {
      materialKey: "dev-cli-material",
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
      "beat-setup",
      "setup",
      "human-setup",
      "建立事件",
    )],
    ["beat:action", beat(
      "beat-action",
      "attempt",
      "human-action",
      "采取行动",
    )],
    ["beat:obstacle", beat(
      "beat-obstacle",
      "obstacle",
      "human-obstacle",
      "阻碍出现",
    )],
    ["beat:turn", beat(
      "beat-turn",
      "turn",
      "human-turn",
      "事件转折",
    )],
    ["beat:reaction", beat(
      "beat-reaction",
      "reaction",
      "human-reaction",
      "保留反应",
    )],
    ["beat:result", beat(
      "beat-result",
      "result",
      "human-result",
      "兑现结果",
    )],
    ["beat:ending", beat(
      "beat-ending",
      "ending",
      "human-ending",
      "完成收束",
    )],
    ["techniques", {
      available: [
        {
          id: "tech-open-loop",
          technique: "open_loop",
          rationale: "目标与结果形成兑现。",
          evidenceRangeIds: ["human-setup", "human-result"],
        },
        {
          id: "tech-reversal",
          technique: "reversal",
          rationale: "预期与结果可核对。",
          evidenceRangeIds: ["human-setup", "human-result"],
        },
      ],
      unavailable: [{
        id: "tech-unavailable",
        technique: "montage",
        rationale: "素材种类不足。",
        evidenceRangeIds: [],
      }],
    }],
    ["negative-examples", {
      setupPayoffPairs: [{
        id: "pair-open-loop",
        technique: "open_loop",
        setupRangeIds: ["human-setup"],
        payoffRangeIds: ["human-result"],
        rationale: "目标得到兑现。",
      }],
      reversals: [
        {
          id: "reversal-authentic",
          kind: "authentic",
          expectationRangeIds: ["human-setup"],
          outcomeRangeIds: ["human-result"],
          audienceExpectation: "事件会得到结果",
          actualOutcome: "素材展示明确结果",
          rationale: "预期与结果均有证据。",
        },
        {
          id: "reversal-false",
          kind: "false_positive",
          expectationRangeIds: ["human-setup"],
          outcomeRangeIds: ["human-ending"],
          audienceExpectation: "阶段结果就是全部终点",
          actualOutcome: "素材只支持阶段结果",
          rationale: "不得过度包装。",
        },
      ],
    }],
    ["broll-pairs", [
      {
        id: "broll-relevant",
        relation: "relevant",
        dialogueRangeId: "human-setup",
        visualRangeId: "human-broll",
        rationale: "视觉与语义相关。",
      },
      {
        id: "broll-unrelated",
        relation: "unrelated",
        dialogueRangeId: "human-setup",
        visualRangeId: "human-decoy",
        rationale: "视觉与语义无关。",
      },
    ]],
    ["cut-points", [
      {
        id: "cut-allowed",
        kind: "allowed",
        materialKey: "dev-cli-material",
        atSec: 3,
        rationale: "语义单元结束。",
      },
      {
        id: "cut-forbidden",
        kind: "forbidden",
        materialKey: "dev-cli-material",
        atSec: 4,
        rationale: "动作仍在继续。",
      },
    ]],
    ["music-windows", [
      {
        id: "music-entry",
        kind: "entry",
        materialKey: "dev-cli-material",
        startSec: 0,
        endSec: 2,
        rationale: "入口后进入音乐。",
      },
      {
        id: "music-change",
        kind: "emotion_change",
        materialKey: "dev-cli-material",
        startSec: 9,
        endSec: 11,
        emotion: "紧张转舒展",
        rationale: "转折对应情绪变化。",
      },
      {
        id: "music-exit",
        kind: "exit",
        materialKey: "dev-cli-material",
        startSec: 19,
        endSec: 21,
        rationale: "事件收束时退出。",
      },
    ]],
  ]);
}

describe("author-editorial-case CLI", () => {
  it("解析 init/finalize 的独立 allowlist 与 reviewer trust 参数", () => {
    const init = parseAuthorEditorialCaseArgs(initArgs({
      sourceRoot: "C:\\source",
      output: "packet.json",
    }));
    expect(init).toMatchObject({
      kind: "init",
      devAllowlistPath: "allowlist.json",
      expectedFrozenSelectionDigestSha256: "a".repeat(64),
    });
    const finalize = parseAuthorEditorialCaseArgs([
      "finalize",
      "--packet",
      "packet.json",
      "--human-review",
      "review.json",
      "--dataset",
      "dataset.json",
      "--reviewer-trust",
      "trust.json",
      "--dev-allowlist",
      "allowlist.json",
      "--dev-allowlist-sha256",
      "b".repeat(64),
      "--output",
      "finalized.json",
      "--json",
    ]);
    expect(finalize).toMatchObject({
      kind: "finalize",
      reviewerTrustPath: "trust.json",
      devAllowlistPath: "allowlist.json",
      expectedFrozenSelectionDigestSha256: "b".repeat(64),
      json: true,
    });
    expect(parseAuthorEditorialCaseArgs([
      "review-worksheet",
      "--packet",
      "packet.json",
      "--output",
      "worksheet.json",
    ])).toEqual({
      kind: "review-worksheet",
      packetPath: "packet.json",
      outputPath: "worksheet.json",
      json: false,
    });
    const absolutePrivateKey = path.resolve(
      "outside-repo-reviewer.pem",
    );
    expect(parseAuthorEditorialCaseArgs([
      "sign-review",
      "--packet",
      "packet.json",
      "--worksheet",
      "worksheet.json",
      "--reviewer-trust",
      "trust.json",
      "--private-key",
      absolutePrivateKey,
      "--output",
      "signed-review.json",
    ])).toMatchObject({
      kind: "sign-review",
      privateKeyPath: absolutePrivateKey,
    });
    expect(() => parseAuthorEditorialCaseArgs([
      "sign-review",
      "--packet",
      "packet.json",
      "--worksheet",
      "worksheet.json",
      "--reviewer-trust",
      "trust.json",
      "--private-key",
      "relative-reviewer.pem",
      "--output",
      "signed-review.json",
    ])).toThrow(/绝对路径/);
  });

  it("init/finalize 缺失 pin 或传入大写 SHA 时在任何 I/O 前拒绝", () => {
    const missingInitPin = initArgs({
      sourceRoot: "never-read",
      output: "never-written.json",
    });
    const pinIndex = missingInitPin.indexOf("--dev-allowlist-sha256");
    missingInitPin.splice(pinIndex, 2);
    expect(() => parseAuthorEditorialCaseArgs(missingInitPin)).toThrow(
      /--dev-allowlist-sha256/,
    );

    const uppercasePin = initArgs({
      sourceRoot: "never-read",
      output: "never-written.json",
      allowlistDigestSha256: "A".repeat(64),
    });
    expect(() => parseAuthorEditorialCaseArgs(uppercasePin)).toThrow(
      /64 位小写 SHA-256/,
    );

    expect(() => parseAuthorEditorialCaseArgs([
      "finalize",
      "--packet",
      "packet.json",
      "--human-review",
      "review.json",
      "--dataset",
      "dataset.json",
      "--reviewer-trust",
      "trust.json",
      "--dev-allowlist",
      "allowlist.json",
      "--output",
      "finalized.json",
    ])).toThrow(/--dev-allowlist-sha256/);
  });

  it("错误的外置 allowlist pin 在 resolver/source/write 前拒绝", async () => {
    const documents = fixtureDocuments({
      file: "safe/source.mp4",
      sha256: "a".repeat(64),
      sizeBytes: 10,
    });
    const counts = {
      realpath: 0,
      lstat: 0,
      hash: 0,
      probe: 0,
      write: 0,
    };

    await expect(runAuthorEditorialCaseCli(initArgs({
      sourceRoot: "never-read",
      output: "never-written.json",
      allowlistDigestSha256: "0".repeat(64),
    }), {
      readJson: metadataReader(documents),
      outputExists: async () => false,
      sourceRealpath: async () => {
        counts.realpath += 1;
        throw new Error("must not resolve source root");
      },
      sourceLstat: async () => {
        counts.lstat += 1;
        throw new Error("must not stat source");
      },
      hashSourceFile: async () => {
        counts.hash += 1;
        throw new Error("must not hash source");
      },
      probeSourceFile: async () => {
        counts.probe += 1;
        throw new Error("must not probe source");
      },
      writeJsonExclusive: async () => {
        counts.write += 1;
      },
      now: () => new Date("2026-07-26T04:00:00.000Z"),
    })).rejects.toMatchObject({
      issues: expect.arrayContaining([
        expect.objectContaining({
          code: "FROZEN_SELECTION_DIGEST_MISMATCH",
        }),
      ]),
    });
    expect(counts).toEqual({
      realpath: 0,
      lstat: 0,
      hash: 0,
      probe: 0,
      write: 0,
    });
  });

  it("Holdout group 在 core preflight 失败时 source resolver/read 计数保持零", async () => {
    const documents = fixtureDocuments({
      file: "safe/source.mp4",
      sha256: "a".repeat(64),
      sizeBytes: 10,
    });
    const sourceCounts = {
      realpath: 0,
      lstat: 0,
      hash: 0,
      probe: 0,
      write: 0,
    };
    await expect(runAuthorEditorialCaseCli(initArgs({
      sourceRoot: "never-read",
      output: "never-written.json",
      group: "holdout-sealed",
      allowlistDigestSha256:
        documents.expectedFrozenSelectionDigestSha256,
    }), {
      readJson: metadataReader(documents),
      outputExists: async () => false,
      sourceRealpath: async () => {
        sourceCounts.realpath += 1;
        throw new Error("must not resolve source root");
      },
      sourceLstat: async () => {
        sourceCounts.lstat += 1;
        throw new Error("must not stat source");
      },
      hashSourceFile: async () => {
        sourceCounts.hash += 1;
        throw new Error("must not hash source");
      },
      probeSourceFile: async () => {
        sourceCounts.probe += 1;
        throw new Error("must not probe source");
      },
      writeJsonExclusive: async () => {
        sourceCounts.write += 1;
      },
      now: () => new Date("2026-07-26T04:00:00.000Z"),
    })).rejects.toBeInstanceOf(AuthorEditorialCaseCliError);
    expect(sourceCounts).toEqual({
      realpath: 0,
      lstat: 0,
      hash: 0,
      probe: 0,
      write: 0,
    });
  });

  it("拒绝 source-root 路径逃逸，且不会 hash/probe/write", async () => {
    const directory = await temporaryDirectory();
    const sourceRoot = path.join(directory, "source");
    await mkdir(sourceRoot);
    const documents = fixtureDocuments({
      file: "../escape.mp4",
      sha256: "a".repeat(64),
      sizeBytes: 10,
    });
    let hashCalls = 0;
    let probeCalls = 0;
    let writeCalls = 0;
    await expect(runAuthorEditorialCaseCli(initArgs({
      sourceRoot,
      output: path.join(directory, "packet.json"),
      allowlistDigestSha256:
        documents.expectedFrozenSelectionDigestSha256,
    }), {
      readJson: metadataReader(documents),
      outputExists: async () => false,
      hashSourceFile: async () => {
        hashCalls += 1;
        return { sha256: "a".repeat(64), sizeBytes: 10 };
      },
      probeSourceFile: async () => {
        probeCalls += 1;
        return {
          durationSec: 40,
          width: 1920,
          height: 1080,
          fps: 25,
          codec: "h264",
          bitDepth: 8,
          audioChannels: 2,
        };
      },
      writeJsonExclusive: async () => {
        writeCalls += 1;
      },
      now: () => new Date("2026-07-26T04:00:00.000Z"),
    })).rejects.toThrow(/不安全路径段/);
    expect({ hashCalls, probeCalls, writeCalls }).toEqual({
      hashCalls: 0,
      probeCalls: 0,
      writeCalls: 0,
    });
  });

  it("输出已存在时先拒绝覆盖，不读取 metadata/source", async () => {
    let metadataReads = 0;
    let sourceReads = 0;
    await expect(runAuthorEditorialCaseCli(initArgs({
      sourceRoot: "never-read",
      output: "existing.json",
    }), {
      outputExists: async () => true,
      readJson: async () => {
        metadataReads += 1;
        return {};
      },
      sourceRealpath: async () => {
        sourceReads += 1;
        return "";
      },
    })).rejects.toThrow(/拒绝覆盖/);
    expect({ metadataReads, sourceReads }).toEqual({
      metadataReads: 0,
      sourceReads: 0,
    });

    const samePrivateAndOutput = path.resolve("same-review-key.pem");
    await expect(runAuthorEditorialCaseCli([
      "sign-review",
      "--packet",
      "packet.json",
      "--worksheet",
      "worksheet.json",
      "--reviewer-trust",
      "trust.json",
      "--private-key",
      samePrivateAndOutput,
      "--output",
      samePrivateAndOutput,
    ], {
      outputExists: async () => {
        throw new Error("私钥/输出同路径必须在 filesystem I/O 前拒绝");
      },
    })).rejects.toThrow(/私钥路径不能与输出路径相同/);
  });

  it("用真实 containment/stream SHA 与注入 probe 成功 init，再以外置 trust 成功 finalize", async () => {
    const directory = await temporaryDirectory();
    const sourceRoot = path.join(directory, "source");
    await mkdir(sourceRoot);
    const sourceBytes = Buffer.from("synthetic-video-bytes");
    const sourcePath = path.join(sourceRoot, "clip.mp4");
    await writeFile(sourcePath, sourceBytes);
    const sourceSha256 = createHash("sha256")
      .update(sourceBytes)
      .digest("hex");
    const documents = fixtureDocuments({
      file: "clip.mp4",
      sha256: sourceSha256,
      sizeBytes: sourceBytes.byteLength,
    });
    const candidatePath = path.join(directory, "candidate.json");
    const selectionPath = path.join(directory, "selection.json");
    const mediaPath = path.join(directory, "media.json");
    const allowlistPath = path.join(directory, "allowlist.json");
    const packetPath = path.join(directory, "packet.json");
    await Promise.all([
      writeFile(candidatePath, JSON.stringify(documents.candidatePool)),
      writeFile(selectionPath, JSON.stringify(documents.selection)),
      writeFile(mediaPath, JSON.stringify(documents.mediaDigestMap)),
      writeFile(allowlistPath, JSON.stringify(documents.frozenSelection)),
    ]);

    const init = await runAuthorEditorialCaseCli([
      "init",
      "--candidate-pool",
      candidatePath,
      "--selection",
      selectionPath,
      "--media-map",
      mediaPath,
      "--dev-allowlist",
      allowlistPath,
      "--dev-allowlist-sha256",
      documents.expectedFrozenSelectionDigestSha256,
      "--dataset-id",
      "dataset-cli-v1",
      "--group",
      "dev-cli-group",
      "--source-root",
      sourceRoot,
      "--output",
      packetPath,
      "--json",
    ], {
      probeSourceFile: async () => ({
        durationSec: 40,
        width: 1920,
        height: 1080,
        fps: 25,
        codec: "H264",
        bitDepth: 8,
        audioChannels: 2,
      }),
      now: () => new Date("2026-07-26T04:00:00.000Z"),
    });
    expect(init.command).toBe("init");
    if (init.command !== "init") {
      throw new Error("expected init result");
    }
    const expectedProbeDigest = createHash("sha256")
      .update(canonicalEditorialCasesJson({
        durationSec: 40,
        width: 1920,
        height: 1080,
        fps: 25,
        codec: "h264",
        bitDepth: 8,
        audioChannels: 2,
      }), "utf8")
      .digest("hex");
    expect(init.value.materials[0]).toMatchObject({
      sha256: sourceSha256,
      sizeBytes: sourceBytes.byteLength,
      ffprobe: {
        codec: "h264",
        documentDigestSha256: expectedProbeDigest,
      },
    });
    const writtenPacket = JSON.parse(
      await readFile(packetPath, "utf8"),
    ) as unknown;
    const packetInspection = inspectEditorialCaseAuthoringPacket(
      writtenPacket,
    );
    expect(packetInspection.valid).toBe(true);
    if (!packetInspection.valid) return;
    const packet = packetInspection.value;

    const reviewerKeys = generateKeyPairSync("ed25519");
    const dataset = {
      version: 1,
      id: "dataset-cli-v1",
      materials: [{
        key: "dev-cli-material",
        file: "clip.mp4",
        durationSec: 40,
        orientation: "landscape",
        eventKey: "human-cli-event",
        shotRoles: ["wide", "person", "action", "detail", "reaction"],
        traits: [],
        identities: [],
        sha256: sourceSha256,
      }],
    };
    const trust = [{
      keyId: "reviewer-cli-ed25519-v1",
      role: "reviewer",
      reviewerId: "reviewer-cli-001",
      publicKey: reviewerKeys.publicKey.export({
        format: "pem",
        type: "spki",
      }).toString(),
    }];
    const worksheetPath = path.join(directory, "review-worksheet.json");
    const completedWorksheetPath = path.join(
      directory,
      "completed-review-worksheet.json",
    );
    const reviewPath = path.join(directory, "review.json");
    const datasetPath = path.join(directory, "dataset.json");
    const trustPath = path.join(directory, "trust.json");
    const reviewerPrivateKeyPath = path.join(
      directory,
      "reviewer-private.pem",
    );
    const finalizedPath = path.join(directory, "finalized.json");
    await Promise.all([
      writeFile(datasetPath, JSON.stringify(dataset)),
      writeFile(trustPath, JSON.stringify(trust)),
      writeFile(
        reviewerPrivateKeyPath,
        reviewerKeys.privateKey.export({
          format: "pem",
          type: "pkcs8",
        }),
        { mode: 0o600 },
      ),
    ]);
    if (process.platform !== "win32") {
      await chmod(reviewerPrivateKeyPath, 0o600);
    }

    const worksheetRun = await runAuthorEditorialCaseCli([
      "review-worksheet",
      "--packet",
      packetPath,
      "--output",
      worksheetPath,
    ], {
      sourceRealpath: async () => {
        throw new Error("review-worksheet 不得访问 source root");
      },
      sourceLstat: async () => {
        throw new Error("review-worksheet 不得 stat source");
      },
      hashSourceFile: async () => {
        throw new Error("review-worksheet 不得 hash source");
      },
      probeSourceFile: async () => {
        throw new Error("review-worksheet 不得 FFprobe source");
      },
    });
    expect(worksheetRun.command).toBe("review-worksheet");
    if (worksheetRun.command !== "review-worksheet") {
      throw new Error("expected review-worksheet result");
    }
    expect(worksheetRun.value).toMatchObject({
      reviewStatus: "incomplete",
      packetId: packet.packetId,
      packetDigestSha256: packet.packetDigestSha256,
      manifestId: "",
      reviewer: {
        key: "",
        name: "",
        signingKeyId: "",
      },
    });
    expect(worksheetRun.value.checklist).toHaveLength(
      packet.unresolvedChecklist.length,
    );
    expect(worksheetRun.value.checklist.map((item) => ({
      checklistId: item.checklistId,
      projectionDigest: item.machineProjectionDigestSha256,
      machineProjection: item.machineProjection,
      decision: item.decision,
      note: item.note,
    }))).toEqual(packet.unresolvedChecklist.map((item) => ({
      checklistId: item.id,
      projectionDigest:
        item.machineSuggestionProjectionDigestSha256,
      machineProjection: item.machineSuggestionProjection,
      decision: null,
      note: "",
    })));

    const incompleteKeyReads: string[] = [];
    await expect(runAuthorEditorialCaseCli([
      "sign-review",
      "--packet",
      packetPath,
      "--worksheet",
      worksheetPath,
      "--reviewer-trust",
      trustPath,
      "--private-key",
      reviewerPrivateKeyPath,
      "--output",
      reviewPath,
    ], {
      readReviewerPrivateKey: async (filePath) => {
        incompleteKeyReads.push(filePath);
        return reviewerKeys.privateKey;
      },
    })).rejects.toThrow(/WORKSHEET_INCOMPLETE|reviewStatus/);
    expect(incompleteKeyReads).toEqual([]);

    const completedWorksheet = structuredClone(
      worksheetRun.value,
    ) as EditorialCaseHumanReviewWorksheet;
    completedWorksheet.reviewStatus = "completed";
    completedWorksheet.manifestId = "editorial-cli-v1";
    completedWorksheet.reviewer = {
      key: "reviewer-cli-001",
      name: "CLI 测试 reviewer",
      signingKeyId: "reviewer-cli-ed25519-v1",
    };
    completedWorksheet.confirmedAt = "2026-07-26T06:00:00.000Z";
    const values = reviewValues();
    completedWorksheet.checklist.forEach((item) => {
      item.decision = "change";
      item.note = "合成测试中的具名人工决定。";
      item.finalValue = structuredClone(values.get(item.checklistId));
    });
    await writeFile(
      completedWorksheetPath,
      JSON.stringify(completedWorksheet),
    );

    const invalidTrustPath = path.join(directory, "invalid-trust.json");
    const invalidReviewPath = path.join(directory, "invalid-review.json");
    await writeFile(
      invalidTrustPath,
      JSON.stringify([trust[0], structuredClone(trust[0])]),
    );
    const invalidTrustKeyReads: string[] = [];
    await expect(runAuthorEditorialCaseCli([
      "sign-review",
      "--packet",
      packetPath,
      "--worksheet",
      completedWorksheetPath,
      "--reviewer-trust",
      invalidTrustPath,
      "--private-key",
      reviewerPrivateKeyPath,
      "--output",
      invalidReviewPath,
    ], {
      readReviewerPrivateKey: async (filePath) => {
        invalidTrustKeyReads.push(filePath);
        return reviewerKeys.privateKey;
      },
    })).rejects.toThrow(/reviewer trust 校验失败|duplicate/);
    expect(invalidTrustKeyReads).toEqual([]);
    await expect(readFile(invalidReviewPath, "utf8")).rejects.toMatchObject({
      code: "ENOENT",
    });

    const invalidSemanticWorksheet = structuredClone(completedWorksheet);
    const invalidEventDecision = invalidSemanticWorksheet.checklist.find(
      (item) => item.checklistId === "event-boundary",
    );
    if (!invalidEventDecision) {
      throw new Error("missing event-boundary worksheet item");
    }
    invalidEventDecision.finalValue = null;
    const invalidSemanticWorksheetPath = path.join(
      directory,
      "invalid-semantic-worksheet.json",
    );
    const invalidSemanticReviewPath = path.join(
      directory,
      "invalid-semantic-review.json",
    );
    await writeFile(
      invalidSemanticWorksheetPath,
      JSON.stringify(invalidSemanticWorksheet),
    );
    const invalidSemanticKeyReads: string[] = [];
    await expect(runAuthorEditorialCaseCli([
      "sign-review",
      "--packet",
      packetPath,
      "--worksheet",
      invalidSemanticWorksheetPath,
      "--reviewer-trust",
      trustPath,
      "--private-key",
      reviewerPrivateKeyPath,
      "--output",
      invalidSemanticReviewPath,
    ], {
      readReviewerPrivateKey: async (filePath) => {
        invalidSemanticKeyReads.push(filePath);
        return reviewerKeys.privateKey;
      },
    })).rejects.toThrow(/DECISION_VALUE_INVALID|decision value/);
    expect(invalidSemanticKeyReads).toEqual([]);
    await expect(readFile(
      invalidSemanticReviewPath,
      "utf8",
    )).rejects.toMatchObject({
      code: "ENOENT",
    });

    const wrongReviewerKeys = generateKeyPairSync("ed25519");
    const wrongPrivateKeyPath = path.join(
      directory,
      "wrong-reviewer-private.pem",
    );
    const wrongReviewPath = path.join(directory, "wrong-review.json");
    await writeFile(
      wrongPrivateKeyPath,
      wrongReviewerKeys.privateKey.export({
        format: "pem",
        type: "pkcs8",
      }),
      { mode: 0o600 },
    );
    if (process.platform !== "win32") {
      await chmod(wrongPrivateKeyPath, 0o600);
    }
    await expect(runAuthorEditorialCaseCli([
      "sign-review",
      "--packet",
      packetPath,
      "--worksheet",
      completedWorksheetPath,
      "--reviewer-trust",
      trustPath,
      "--private-key",
      wrongPrivateKeyPath,
      "--output",
      wrongReviewPath,
    ])).rejects.toThrow(/SIGNATURE_UNTRUSTED|signature|验证|verify/i);
    await expect(readFile(wrongReviewPath, "utf8")).rejects.toMatchObject({
      code: "ENOENT",
    });

    const signed = await runAuthorEditorialCaseCli([
      "sign-review",
      "--packet",
      packetPath,
      "--worksheet",
      completedWorksheetPath,
      "--reviewer-trust",
      trustPath,
      "--private-key",
      reviewerPrivateKeyPath,
      "--output",
      reviewPath,
    ]);
    expect(signed.command).toBe("sign-review");
    if (signed.command !== "sign-review") {
      throw new Error("expected sign-review result");
    }
    expect(signed.value).toMatchObject({
      packetDigestSha256: packet.packetDigestSha256,
      reviewer: {
        key: "reviewer-cli-001",
        name: "CLI 测试 reviewer",
      },
      signature: {
        keyId: "reviewer-cli-ed25519-v1",
        signerRole: "reviewer",
      },
    });

    const finalized = await runAuthorEditorialCaseCli([
      "finalize",
      "--packet",
      packetPath,
      "--human-review",
      reviewPath,
      "--dataset",
      datasetPath,
      "--reviewer-trust",
      trustPath,
      "--dev-allowlist",
      allowlistPath,
      "--dev-allowlist-sha256",
      documents.expectedFrozenSelectionDigestSha256,
      "--output",
      finalizedPath,
    ]);
    expect(finalized.command).toBe("finalize");
    if (finalized.command !== "finalize") {
      throw new Error("expected finalize result");
    }
    expect(finalized.value).toMatchObject({
      status: "dev_case_finalized_global_manifest_incomplete",
      case: {
        id: "human-cli-case",
        split: "dev",
      },
      reviewer: {
        key: "reviewer-cli-001",
      },
    });
    const writtenFinalized = JSON.parse(
      await readFile(finalizedPath, "utf8"),
    ) as { status?: string };
    expect(writtenFinalized.status).toBe(
      "dev_case_finalized_global_manifest_incomplete",
    );
  });
});
