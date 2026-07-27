import { describe, expect, it } from "vitest";
import type { VlogEvaluationDatasetManifest } from "../electron/editing/vlog-evaluation-dataset";
import {
  digestEditorialCases,
  validateEditorialCases,
  type EditorialCase,
  type EditorialCasesManifest,
} from "../electron/editorial/editorial-cases";
import {
  validateEditorialMediaAccessSelection,
} from "../scripts/evaluate-editorial";

function dataset(): VlogEvaluationDatasetManifest {
  return {
    version: 1,
    id: "three-size-vlog-v1",
    materials: [
      {
        key: "dali-main",
        file: "大理/主线.mp4",
        durationSec: 60,
        orientation: "landscape",
        eventKey: "dali-arrival",
        shotRoles: ["wide", "person", "action", "detail", "reaction"],
        traits: [],
        identities: [],
      },
      {
        key: "wuchaoshan-main",
        file: "午潮山/主线.mp4",
        durationSec: 60,
        orientation: "landscape",
        eventKey: "wuchaoshan-climb",
        shotRoles: ["wide", "person", "action", "detail", "reaction"],
        traits: [],
        identities: [],
      },
      {
        key: "guozhuang-main",
        file: "郭庄/主线.mp4",
        durationSec: 60,
        orientation: "portrait",
        eventKey: "guozhuang-walk",
        shotRoles: ["wide", "person", "action", "detail", "reaction"],
        traits: ["noisy"],
        identities: [],
      },
    ],
  };
}

function editorialCase(
  id: string,
  split: EditorialCase["split"],
  eventKey: string,
  materialKey: string,
  reversal: "authentic" | "false_positive",
): EditorialCase {
  const rangeId = (suffix: string): string => `${id}-${suffix}`;
  const ranges: EditorialCase["ranges"] = [
    {
      id: rangeId("setup"),
      materialKey,
      startSec: 0,
      endSec: 4,
      description: "建立目标和观众预期",
    },
    {
      id: rangeId("obstacle"),
      materialKey,
      startSec: 5,
      endSec: 9,
      description: "出现阻碍",
    },
    {
      id: rangeId("turn"),
      materialKey,
      startSec: 10,
      endSec: 14,
      description: "事件发生转折",
    },
    {
      id: rangeId("result"),
      materialKey,
      startSec: 15,
      endSec: 19,
      description: "兑现结果",
    },
    {
      id: rangeId("reaction"),
      materialKey,
      startSec: 20,
      endSec: 24,
      description: "人物真实反应",
    },
    {
      id: rangeId("ending"),
      materialKey,
      startSec: 25,
      endSec: 29,
      description: "收束事件",
    },
    {
      id: rangeId("delete"),
      materialKey,
      startSec: 30,
      endSec: 34,
      description: "重复且无信息增量",
    },
    {
      id: rangeId("broll"),
      materialKey,
      startSec: 35,
      endSec: 39,
      description: "与对白语义相关的环境空镜",
    },
    {
      id: rangeId("decoy"),
      materialKey,
      startSec: 40,
      endSec: 44,
      description: "视觉好看但与对白无关的空镜",
    },
  ];
  const reversalAvailable = reversal === "authentic";

  return {
    id,
    title: `${eventKey} 标注`,
    split,
    eventKey,
    materialKeys: [materialKey],
    ...(split === "stress" ? { stressors: ["strong_noise"] } : {}),
    ranges,
    mustKeepRangeIds: [
      rangeId("setup"),
      rangeId("result"),
      rangeId("reaction"),
      rangeId("ending"),
    ],
    suggestedDeleteRangeIds: [rangeId("delete")],
    storyBeats: [
      {
        id: rangeId("beat-setup"),
        role: "setup",
        rangeIds: [rangeId("setup")],
        summary: "建立目标",
      },
      {
        id: rangeId("beat-obstacle"),
        role: "obstacle",
        rangeIds: [rangeId("obstacle")],
        summary: "出现阻碍",
      },
      {
        id: rangeId("beat-turn"),
        role: "turn",
        rangeIds: [rangeId("turn")],
        summary: "找到变化",
      },
      {
        id: rangeId("beat-result"),
        role: "result",
        rangeIds: [rangeId("result")],
        summary: "展示结果",
      },
      {
        id: rangeId("beat-reaction"),
        role: "reaction",
        rangeIds: [rangeId("reaction")],
        summary: "保留真实反应",
      },
      {
        id: rangeId("beat-ending"),
        role: "ending",
        rangeIds: [rangeId("ending")],
        summary: "完成收束",
      },
    ],
    techniques: {
      available: [
        {
          id: rangeId("tech-open-loop"),
          technique: "open_loop",
          rationale: "前段有目标，后段有结果。",
          evidenceRangeIds: [rangeId("setup"), rangeId("result")],
        },
        ...(reversalAvailable
          ? [{
            id: rangeId("tech-reversal"),
            technique: "reversal" as const,
            rationale: "真实结果与前段明确预期相反。",
            evidenceRangeIds: [rangeId("setup"), rangeId("result")],
          }]
          : []),
      ],
      unavailable: [
        {
          id: rangeId("tech-unavailable"),
          technique: reversalAvailable ? "montage" : "reversal",
          rationale: reversalAvailable
            ? "过程素材不足，不能制造蒙太奇。"
            : "结果没有推翻预期，不能制造反转。",
          evidenceRangeIds: reversalAvailable ? [] : [rangeId("setup"), rangeId("result")],
        },
      ],
    },
    setupPayoffPairs: [{
      id: rangeId("open-loop-pair"),
      technique: "open_loop",
      setupRangeIds: [rangeId("setup")],
      payoffRangeIds: [rangeId("result")],
      rationale: "开头提出的问题在结果段得到回答。",
    }],
    reversals: [{
      id: rangeId("reversal-label"),
      kind: reversal,
      expectationRangeIds: [rangeId("setup")],
      outcomeRangeIds: [rangeId("result")],
      audienceExpectation: "事情会按原计划完成",
      actualOutcome: reversalAvailable ? "真实结果与计划相反" : "结果仍符合原计划",
      rationale: reversalAvailable
        ? "预期与结果都有素材证据。"
        : "只有语气变化，不构成真实反转。",
    }],
    brollPairs: [
      {
        id: rangeId("broll-relevant"),
        relation: "relevant",
        dialogueRangeId: rangeId("setup"),
        visualRangeId: rangeId("broll"),
        rationale: "环境空镜直接展示对白中的地点。",
      },
      {
        id: rangeId("broll-unrelated"),
        relation: "unrelated",
        dialogueRangeId: rangeId("setup"),
        visualRangeId: rangeId("decoy"),
        rationale: "空镜与对白事件无关。",
      },
    ],
    cutPoints: [
      {
        id: rangeId("cut-allowed"),
        kind: "allowed",
        materialKey,
        atSec: 4,
        rationale: "完整语义单元结束。",
      },
      {
        id: rangeId("cut-forbidden"),
        kind: "forbidden",
        materialKey,
        atSec: 6,
        rationale: "对白句子尚未结束。",
      },
    ],
    musicWindows: [
      {
        id: rangeId("music-entry"),
        kind: "entry",
        materialKey,
        startSec: 0,
        endSec: 2,
        rationale: "开场环境声之后可进入。",
      },
      {
        id: rangeId("music-change"),
        kind: "emotion_change",
        materialKey,
        startSec: 10,
        endSec: 12,
        emotion: "紧张转轻松",
        rationale: "转折后情绪发生变化。",
      },
      {
        id: rangeId("music-exit"),
        kind: "exit",
        materialKey,
        startSec: 27,
        endSec: 29,
        rationale: "结尾让音乐退出并保留环境声。",
      },
    ],
    humanReference: {
      summary: "保留目标—阻碍—结果—反应的结构，并用相关空镜覆盖对白。",
      notes: ["允许更换等价空镜和微调节奏，不要求复刻参考时间线。"],
      frameAccurateReplicationRequired: false,
    },
  };
}

function manifest(): EditorialCasesManifest {
  return {
    version: 1,
    id: "editorial-three-size-v1",
    datasetId: "three-size-vlog-v1",
    cases: [
      editorialCase(
        "dali-dev",
        "dev",
        "dali-arrival",
        "dali-main",
        "authentic",
      ),
      editorialCase(
        "wuchaoshan-holdout",
        "holdout",
        "wuchaoshan-climb",
        "wuchaoshan-main",
        "false_positive",
      ),
      editorialCase(
        "guozhuang-stress",
        "stress",
        "guozhuang-walk",
        "guozhuang-main",
        "false_positive",
      ),
    ],
  };
}

function errorCodes(result: ReturnType<typeof validateEditorialCases>): Set<string> {
  return new Set(result.errors.map((error) => error.code));
}

describe("editorial-cases.json v1", () => {
  it("引用外部素材并覆盖叙事、技法、B-roll、切点、音乐和人工参考契约", () => {
    const result = validateEditorialCases(manifest(), dataset());

    expect(result).toMatchObject({
      valid: true,
      manifestId: "editorial-three-size-v1",
      datasetId: "three-size-vlog-v1",
      digest: expect.stringMatching(/^[a-f0-9]{64}$/),
      errors: [],
    });
    expect(result.warnings.map((warning) => warning.code)).toEqual([
      "CASE_COUNT_BELOW_M0_TARGET",
      "DEV_EVENT_COUNT_BELOW_TARGET",
      "HOLDOUT_EVENT_COUNT_BELOW_TARGET",
    ]);
  });

  it("canonical digest 不受对象字段顺序影响，但内容变化会失效", () => {
    const value = manifest();
    const reordered: EditorialCasesManifest = {
      cases: value.cases,
      datasetId: value.datasetId,
      id: value.id,
      version: value.version,
    };
    const changed: EditorialCasesManifest = {
      ...value,
      cases: value.cases.map((item, index) =>
        index === 0
          ? {
            ...item,
            humanReference: {
              ...item.humanReference,
              summary: `${item.humanReference.summary} 调整`,
            },
          }
          : item),
    };

    expect(digestEditorialCases(reordered)).toBe(digestEditorialCases(value));
    expect(digestEditorialCases(changed)).not.toBe(digestEditorialCases(value));
  });

  it("canonicalizer 与 validator 都拒绝 sparse array holes，不把它们静默当 null", () => {
    const sparse: unknown[] = [];
    sparse.length = 1;
    expect(() => digestEditorialCases(sparse)).toThrow(/sparse array hole/);

    const value = manifest();
    delete value.cases[0].ranges[0];
    const result = validateEditorialCases(value, dataset());
    expect(result.valid).toBe(false);
    expect(result.errors.map((item) => item.code)).toContain(
      "MANIFEST_NOT_CANONICALIZABLE",
    );
  });

  it("拒绝不存在的素材/range、重复 ID 以及越界和非有限时间", () => {
    const value = manifest() as unknown as {
      cases: Array<Record<string, any>>;
    } & EditorialCasesManifest;
    const first = value.cases[0];
    first.ranges[0].materialKey = "missing-material";
    first.ranges[0].endSec = Number.POSITIVE_INFINITY;
    first.ranges[1].id = first.ranges[0].id;
    first.mustKeepRangeIds = ["missing-range"];
    first.cutPoints[0].atSec = 61;

    const result = validateEditorialCases(value, dataset());
    const codes = errorCodes(result);

    expect(result.valid).toBe(false);
    expect(codes).toEqual(expect.objectContaining(new Set([
      "MATERIAL_REFERENCE_MISSING",
      "ID_DUPLICATE",
      "TIME_RANGE_INVALID",
      "RANGE_REFERENCE_MISSING",
      "TIME_POINT_OUT_OF_BOUNDS",
    ])));
  });

  it("拒绝 payoff 早于 setup，并阻止 Dev/Holdout 共享事件", () => {
    const value = manifest();
    value.cases[0].setupPayoffPairs[0].setupRangeIds = ["dali-dev-result"];
    value.cases[0].setupPayoffPairs[0].payoffRangeIds = ["dali-dev-setup"];
    value.cases[1].eventKey = value.cases[0].eventKey;

    const result = validateEditorialCases(value, dataset());
    const codes = errorCodes(result);

    expect(codes.has("SETUP_NOT_BEFORE_PAYOFF")).toBe(true);
    expect(codes.has("DEV_HOLDOUT_EVENT_OVERLAP")).toBe(true);
  });

  it("不能靠伪造 eventKey 让 Dev/Holdout 复用同一素材", () => {
    const value = manifest();
    value.cases[1] = editorialCase(
      "forged-holdout",
      "holdout",
      "forged-holdout-event",
      "dali-main",
      "false_positive",
    );

    const result = validateEditorialCases(value, dataset());
    const codes = errorCodes(result);

    expect(result.valid).toBe(false);
    expect(codes.has("CASE_EVENT_KEY_MISMATCH")).toBe(true);
    expect(codes.has("DEV_HOLDOUT_MATERIAL_OVERLAP")).toBe(true);
  });

  it("Case 隔离失败时不向媒体 resolver 暴露任何 Dev material key", () => {
    const value = manifest();
    value.cases[0].materialKeys = ["wuchaoshan-main"];

    const selection = validateEditorialMediaAccessSelection(
      value,
      dataset(),
      ["dev"],
    );

    expect(selection.valid).toBe(false);
    expect(selection.materialKeys).toEqual([]);
    expect(selection.errors.join("\n")).toMatch(
      /DEV_HOLDOUT_MATERIAL_OVERLAP/,
    );
  });

  it("拒绝不同 key 和 event 的 Dev/Holdout 引用同一规范相对文件", () => {
    const externalDataset = dataset();
    externalDataset.materials[0].file = "Été/主线.mp4";
    externalDataset.materials[1].file = "E\u0301TE\u0301\\主线.MP4";

    const result = validateEditorialCases(manifest(), externalDataset);
    const codes = errorCodes(result);

    expect(result.valid).toBe(false);
    expect(codes.has("DEV_HOLDOUT_MATERIAL_FILE_OVERLAP")).toBe(true);
    expect(codes.has("DEV_HOLDOUT_EVENT_OVERLAP")).toBe(false);
    expect(codes.has("DEV_HOLDOUT_MATERIAL_OVERLAP")).toBe(false);
    expect(codes.has("CASE_EVENT_KEY_MISMATCH")).toBe(false);
  });

  it.each([
    ["文件名尾点别名", "大理/主线.mp4."],
    ["文件名尾空格别名", "大理/主线.mp4 "],
    ["目录名尾点别名", "大理./主线.mp4"],
    ["目录名尾空格别名", "大理 /主线.mp4"],
    ["Windows 保留设备名", "大理/NUL.mp4"],
    ["Windows ADS", "大理/主线.mp4:holdout"],
  ])("拒绝非 canonical 跨平台素材路径：%s", (_scenario, file) => {
    const externalDataset = dataset();
    externalDataset.materials[1].file = file;

    const result = validateEditorialCases(manifest(), externalDataset);

    expect(result.valid).toBe(false);
    expect(result.errors).toContainEqual(expect.objectContaining({
      code: "DATASET_MATERIAL_FILE_NON_CANONICAL",
      path: "dataset.materials[1].file",
      materialKey: "wuchaoshan-main",
    }));
  });

  it("拒绝不同 key 和 event 的 Dev/Holdout 声明同一素材 SHA-256", () => {
    const externalDataset = dataset();
    const sharedSha256 = "a".repeat(64);
    externalDataset.materials[0].sha256 = sharedSha256;
    externalDataset.materials[1].sha256 = sharedSha256;

    const result = validateEditorialCases(manifest(), externalDataset);
    const codes = errorCodes(result);

    expect(result.valid).toBe(false);
    expect(codes.has("DEV_HOLDOUT_MATERIAL_SHA256_OVERLAP")).toBe(true);
    expect(codes.has("DEV_HOLDOUT_EVENT_OVERLAP")).toBe(false);
    expect(codes.has("DEV_HOLDOUT_MATERIAL_OVERLAP")).toBe(false);
    expect(codes.has("CASE_EVENT_KEY_MISMATCH")).toBe(false);
  });

  it("引用素材必须由 dataset 提供 eventKey，不能只信 case 自报事件", () => {
    const datasetWithoutEvent = dataset();
    delete datasetWithoutEvent.materials[0].eventKey;

    const result = validateEditorialCases(manifest(), datasetWithoutEvent);

    expect(result.valid).toBe(false);
    expect(errorCodes(result).has("CASE_MATERIAL_EVENT_KEY_MISSING")).toBe(true);
  });

  it("至少要求 dev、holdout、stress 各一个，并安全报告非 JSON 输入", () => {
    const missingStress = manifest();
    missingStress.cases = missingStress.cases.filter(
      (item) => item.split !== "stress",
    );
    const missingResult = validateEditorialCases(missingStress, dataset());
    expect(errorCodes(missingResult).has("CASE_SPLIT_MISSING")).toBe(true);

    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    const cyclicResult = validateEditorialCases(cyclic, dataset());
    expect(cyclicResult.valid).toBe(false);
    expect(cyclicResult.digest).toBeUndefined();
    expect(errorCodes(cyclicResult).has("MANIFEST_NOT_CANONICALIZABLE")).toBe(true);
  });

  it("正式 M0 固定集把 case 与事件数量目标提升为错误", () => {
    const result = validateEditorialCases(manifest(), dataset(), {
      requireM0Targets: true,
    });
    const codes = errorCodes(result);

    expect(result.valid).toBe(false);
    expect(codes).toEqual(expect.objectContaining(new Set([
      "CASE_COUNT_BELOW_M0_TARGET",
      "DEV_EVENT_COUNT_BELOW_TARGET",
      "HOLDOUT_EVENT_COUNT_BELOW_TARGET",
    ])));
  });
});
