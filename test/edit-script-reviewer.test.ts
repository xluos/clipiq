import { describe, expect, it } from "vitest";
import {
  buildEditScriptArtifact,
  buildEditScriptReviewPrompt,
  parseEditScriptReview,
  shouldPromoteScriptReview,
} from "../electron/editing/edit-script-reviewer";
import type {
  EditPlan,
  EditScriptReviewReport,
  UsefulContentInventory,
  UsefulRetentionMetrics,
} from "../src/types";

const metrics: UsefulRetentionMetrics = {
  inventoryDigest: "inventory",
  minimumRecall: 0.8,
  uniqueUsefulDurationUs: 5_000_000,
  retainedUsefulDurationUs: 5_000_000,
  usefulContentRecall: 1,
  usefulUnitCount: 1,
  coveredUsefulUnitCount: 1,
  usefulCountRecall: 1,
  planVideoDurationUs: 5_000_000,
  wasteRatio: 0,
  duplicateWasteRatio: 0,
  requiredUsefulDurationUs: 4_000_000,
  feasibleAtTargetDuration: true,
  passed: true,
};

const inventory: UsefulContentInventory = {
  version: 1,
  digest: "inventory",
  goal: "一天出行",
  assessedAt: 1,
  assessments: [{
    candidateId: "candidate-1",
    videoId: "video-1",
    verdict: "essential",
    confidence: 0.9,
    usefulRangesUs: [{ startUs: 0, endUs: 5_000_000 }],
    narrativeRole: "交代出发",
    reasonCodes: ["推进事件"],
  }],
};

const plan: EditPlan = {
  id: "plan-1",
  version: 1,
  sessionId: "session-1",
  status: "validated",
  canvas: { width: 1920, height: 1080, fps: 30 },
  targetDurationUs: 5_000_000,
  actualDurationUs: 5_000_000,
  tracks: [{
    id: "video",
    kind: "video",
    items: [{
      id: "clip-1",
      candidateId: "candidate-1::useful-1",
      shotId: "shot-1",
      videoId: "video-1",
      sourcePath: "C:\\素材\\出发.mp4",
      sourceInUs: 0,
      sourceOutUs: 5_000_000,
      timelineInUs: 0,
      speed: 1,
      volume: 1,
      selectionReason: "开场交代出发",
      confidence: 0.9,
      evidence: {
        eventSummary: "人物从家中出发",
        subtitleSegments: [{
          startUs: 500_000,
          endUs: 2_000_000,
          text: "今天去郭庄",
        }],
      },
    }],
  }, {
    id: "captions",
    kind: "caption",
    items: [{
      id: "caption-1",
      startUs: 500_000,
      endUs: 2_000_000,
      text: "今天去郭庄",
      styleId: "default",
      sourceClipId: "clip-1",
    }],
  }],
  transitions: [],
  provenance: {
    goal: "一天出行",
    genre: "vlog",
    methodologyIds: [],
    generatedAt: 1,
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
        videoId: "video-1",
        chronologyIndex: 0,
        decision: "included",
        reason: "开场交代出发",
        candidateCount: 1,
        usefulCandidateCount: 1,
        selectedCandidateIds: ["candidate-1::useful-1"],
        selectedDurationUs: 5_000_000,
      }],
      createdAt: 1,
    },
  },
  validation: { valid: true, warnings: [], errors: [] },
};

function parsedReview(score: number) {
  return {
    dimensions: {
      narrativeStructure: score,
      chronology: score,
      sourceCoverage: score,
      clipSelection: score,
      pacingPlan: score,
      dialogueCaption: score,
      openingEnding: score,
      executability: score,
    },
    verdict: score >= 85 ? "pass" : "revise",
    strengths: ["结构清楚"],
    issues: [],
    directives: [],
  };
}

function review(score: number): EditScriptReviewReport {
  const artifact = buildEditScriptArtifact(plan, inventory, metrics);
  return parseEditScriptReview(parsedReview(score), {
    artifact,
    inventory,
    metrics,
    provider: "provider",
    model: "model",
    createdAt: 1,
  });
}

describe("剪辑脚本复审", () => {
  it("只生成结构化脚本，不携带素材路径或渲染成片", () => {
    const artifact = buildEditScriptArtifact(plan, inventory, metrics);
    expect(artifact.clips[0]).toMatchObject({
      clipId: "clip-1",
      videoId: "video-1",
      event: "人物从家中出发",
      dialogue: "今天去郭庄",
      captions: ["今天去郭庄"],
    });
    expect(JSON.stringify(artifact)).not.toContain("C:\\\\素材");
    expect(buildEditScriptReviewPrompt({ artifact }).systemText)
      .toContain("不评价尚未渲染的视频画质");
  });

  it("过滤脚本外引用并由程序计算加权总分", () => {
    const artifact = buildEditScriptArtifact(plan, inventory, metrics);
    const result = parseEditScriptReview({
      ...parsedReview(80),
      issues: [{
        id: "issue-1",
        dimension: "chronology",
        severity: "major",
        claim: "出发缺少承接",
        relatedClipIds: ["clip-1", "fake-clip"],
        relatedCandidateIds: ["candidate-1", "fake-candidate"],
        relatedVideoIds: ["video-1", "fake-video"],
        confidence: 0.9,
      }],
      directives: [{
        id: "directive-1",
        kind: "move",
        issueIds: ["issue-1"],
        instruction: "保留出发镜头在第一位",
        clipId: "clip-1",
      }],
    }, {
      artifact,
      inventory,
      metrics,
      provider: "provider",
      model: "model",
      createdAt: 1,
    });
    expect(result.overallScore).toBe(80);
    expect(result.issues[0]).toMatchObject({
      relatedClipIds: ["clip-1"],
      relatedCandidateIds: ["candidate-1"],
      relatedVideoIds: ["video-1"],
    });
    expect(result.directives[0]).toMatchObject({
      kind: "move",
      clipId: "clip-1",
    });
  });

  it("脚本达标后通过，退步版本不覆盖最佳脚本", () => {
    expect(shouldPromoteScriptReview(null, review(90))).toMatchObject({
      promote: true,
      passed: true,
    });
    expect(shouldPromoteScriptReview(review(90), review(84))).toMatchObject({
      promote: false,
      passed: false,
    });
  });
});
