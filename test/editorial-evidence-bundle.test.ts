import { describe, expect, it } from "vitest";
import {
  buildEditorialEvidenceBundle,
  digestEditorialEvidenceBundle,
  digestEditorialEvidenceSourceArtifacts,
  validateEditorialEvidenceBundle,
  type EditorialEvidenceBundle,
  type EditorialEvidenceBundlePayload,
} from "../electron/editorial/editorial-evidence-bundle";
import {
  digestEditorialCases,
  type EditorialCase,
} from "../electron/editorial/editorial-cases";

const MEDIA_SHA = "a".repeat(64);
const ANALYSIS_INPUT_SHA = "b".repeat(64);
const SOURCE_SHA = "c".repeat(64);

const editorialCase: EditorialCase = {
  id: "case-dev-1",
  title: "午潮山主事件",
  split: "dev",
  eventKey: "wuchaoshan-climb",
  materialKeys: ["wuchaoshan-main"],
  ranges: [{
    id: "range-setup",
    materialKey: "wuchaoshan-main",
    startSec: 1,
    endSec: 3,
    description: "出发与目标",
  }],
  mustKeepRangeIds: ["range-setup"],
  suggestedDeleteRangeIds: [],
  storyBeats: [{
    id: "beat-setup",
    role: "setup",
    rangeIds: ["range-setup"],
    summary: "开始爬山",
  }],
  techniques: {
    available: [],
    unavailable: [],
  },
  setupPayoffPairs: [],
  reversals: [],
  brollPairs: [],
  cutPoints: [],
  musicWindows: [],
  humanReference: {
    summary: "保留出发目标。",
    notes: [],
    frameAccurateReplicationRequired: false,
  },
};

function evidencePayload(): EditorialEvidenceBundlePayload {
  const sourceArtifacts = [{
    id: "analysis-result-1",
    kind: "analysis_result" as const,
    sha256: SOURCE_SHA,
  }];
  return {
    version: 1,
    id: "evidence-case-dev-1-v1",
    datasetId: "dataset-v1",
    caseId: editorialCase.id,
    caseDigest: digestEditorialCases(editorialCase),
    materialContentBindings: {
      "wuchaoshan-main": MEDIA_SHA,
    },
    generatedBy: {
      pipelineVersion: "analysis-pipeline-v1",
      provider: "local",
      model: "qwen-test",
      revision: "model-sha-1",
      promptVersion: "analysis-prompt-v1",
      analysisInputDigest: ANALYSIS_INPUT_SHA,
      analysisOutputDigest:
        digestEditorialEvidenceSourceArtifacts(sourceArtifacts),
    },
    sourceArtifacts,
    evidence: [{
      id: "evidence-1",
      kind: "analysis_node",
      videoId: "wuchaoshan-main",
      startUs: 1_000_000,
      endUs: 3_000_000,
      text: "人物说明今天要爬到山顶。",
      confidence: 0.92,
      sourceArtifactId: "analysis-result-1",
    }],
    shots: [{
      shotId: "shot-1",
      videoId: "wuchaoshan-main",
      startUs: 0,
      endUs: 5_000_000,
      description: "人物在山脚说明目标。",
      evidenceIds: ["evidence-1"],
    }],
    candidates: [{
      candidateId: "shot-1::1000000-3000000",
      shotId: "shot-1",
      videoId: "wuchaoshan-main",
      startUs: 1_000_000,
      endUs: 3_000_000,
      description: "交代爬山目标。",
      boundaryReason: "evidence",
      evidenceIds: ["evidence-1"],
    }],
    frozenAt: 1_722_000_000_000,
  };
}

function bundle(): EditorialEvidenceBundle {
  return buildEditorialEvidenceBundle(evidencePayload());
}

function validate(value: unknown) {
  return validateEditorialEvidenceBundle(value, {
    expectedDatasetId: "dataset-v1",
    expectedCase: editorialCase,
    expectedMaterialContentBindings: {
      "wuchaoshan-main": MEDIA_SHA,
    },
    mediaDurationsUs: {
      "wuchaoshan-main": 10_000_000,
    },
  });
}

describe("editorial evidence bundle", () => {
  it("冻结 candidate、shot、analysis 前像并绑定 case 与当前媒体 SHA", () => {
    const value = bundle();
    const result = validate(value);

    expect(result).toEqual({
      valid: true,
      measuredDigest: value.digest,
      errors: [],
    });
  });

  it("canonical digest 不受对象字段顺序影响", () => {
    const value = bundle();
    const reordered = {
      digest: value.digest,
      frozenAt: value.frozenAt,
      candidates: value.candidates,
      shots: value.shots,
      evidence: value.evidence,
      sourceArtifacts: value.sourceArtifacts,
      generatedBy: value.generatedBy,
      materialContentBindings: value.materialContentBindings,
      caseDigest: value.caseDigest,
      caseId: value.caseId,
      datasetId: value.datasetId,
      id: value.id,
      version: value.version,
    } satisfies EditorialEvidenceBundle;

    expect(digestEditorialEvidenceBundle(reordered)).toBe(value.digest);
    expect(validate(reordered).valid).toBe(true);
  });

  it("拒绝脱离冻结 Shot 的 Candidate 以及非 canonical candidateId", () => {
    const value = bundle();
    value.candidates[0] = {
      ...value.candidates[0],
      candidateId: "invented-candidate",
      endUs: 6_000_000,
    };
    value.digest = digestEditorialEvidenceBundle(value);
    const result = validate(value);

    expect(result.valid).toBe(false);
    expect(result.errors.map((error) => error.code)).toEqual(
      expect.arrayContaining([
        "CANDIDATE_ID_NONCANONICAL",
        "CANDIDATE_SHOT_INVALID",
      ]),
    );
  });

  it("拒绝证据越界或未绑定冻结分析来源", () => {
    const value = bundle();
    value.evidence[0] = {
      ...value.evidence[0],
      sourceArtifactId: "untrusted-result",
      endUs: 12_000_000,
    };
    value.digest = digestEditorialEvidenceBundle(value);
    const result = validate(value);

    expect(result.valid).toBe(false);
    expect(result.errors.map((error) => error.code)).toEqual(
      expect.arrayContaining([
        "ANALYSIS_EVIDENCE_SOURCE_INVALID",
        "ANALYSIS_EVIDENCE_OUT_OF_MEDIA",
        "SHOT_EVIDENCE_INVALID",
        "CANDIDATE_EVIDENCE_INVALID",
      ]),
    );
  });

  it("拒绝与当前媒体实物不一致的内容 SHA", () => {
    const value = bundle();
    value.materialContentBindings["wuchaoshan-main"] = "d".repeat(64);
    value.digest = digestEditorialEvidenceBundle(value);
    const result = validate(value);

    expect(result.valid).toBe(false);
    expect(result.errors).toContainEqual(expect.objectContaining({
      code: "MEDIA_DIGEST_MISMATCH",
    }));
  });

  it("任一分析前像变化都会使旧 digest 失效", () => {
    const value = bundle();
    value.evidence[0].text = "被篡改的分析结论";
    const result = validate(value);

    expect(result.valid).toBe(false);
    expect(result.errors).toContainEqual(expect.objectContaining({
      code: "DIGEST_MISMATCH",
    }));
  });
});
