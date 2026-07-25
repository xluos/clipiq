import { describe, expect, it } from "vitest";
import {
  parseRenderedPreviewAnalysis,
  parseVlogReview,
  shouldPromoteReview,
} from "../electron/editing/rendered-preview-evaluator";
import type { VlogReviewReport } from "../src/types";

function review(score: number, recall: number): VlogReviewReport {
  const dimensions = {
    narrativeArc: score,
    pacing: score,
    visualContinuity: score,
    audioDialogue: score,
    captionVoiceover: score,
    authenticity: score,
    usefulMaterialUse: score,
    openingEnding: score,
  };
  return {
    version: 1,
    planId: "plan",
    artifactSha256: "a",
    inventoryDigest: "i",
    overallScore: score,
    dimensions,
    verdict: score >= 85 ? "pass" : "revise",
    strengths: [],
    issues: [],
    directives: [],
    deterministicMetrics: {
      inventoryDigest: "i",
      minimumRecall: 0.8,
      uniqueUsefulDurationUs: 10,
      retainedUsefulDurationUs: recall * 10,
      usefulContentRecall: recall,
      usefulUnitCount: 1,
      coveredUsefulUnitCount: recall > 0 ? 1 : 0,
      usefulCountRecall: recall > 0 ? 1 : 0,
      planVideoDurationUs: 10,
      wasteRatio: 0,
      duplicateWasteRatio: 0,
      requiredUsefulDurationUs: 8,
      feasibleAtTargetDuration: true,
      passed: recall >= 0.8,
    },
    generatedBy: {
      provider: "p",
      model: "m",
      promptVersion: "v1",
      independence: "strong",
    },
    createdAt: 1,
  };
}

describe("实际成片观察与晋级", () => {
  it("拒绝越界观察段，只保留实际成片时间内证据", () => {
    const analysis = parseRenderedPreviewAnalysis({
      overview: "test",
      timeline: [{
        startUs: 0,
        endUs: 2_000_000,
        visual: "湖面",
        audio: "环境声",
        dialogue: "",
        narrativeRole: "开场",
        confidence: 0.9,
      }, {
        startUs: 6_000_000,
        endUs: 7_000_000,
        visual: "越界",
        audio: "",
        dialogue: "",
        narrativeRole: "",
        confidence: 1,
      }],
      repetition: [],
      captionObservations: [],
      endingObservation: "结束",
    }, {
      artifact: {
        planId: "p",
        outputPath: "preview.mp4",
        sha256: "sha",
        durationUs: 5_000_000,
        frameCount: 24,
        audioPresent: true,
        createdAt: 1,
      },
      transcript: "",
      provider: "vision",
      model: "model",
    });
    expect(analysis.timeline).toHaveLength(1);
  });

  it("召回率不达标时高主观分也不能通过", () => {
    const result = shouldPromoteReview(null, review(95, 0.7));
    expect(result.promote).toBe(true);
    expect(result.passed).toBe(false);
  });

  it("退步版本不会覆盖当前最佳版本", () => {
    const result = shouldPromoteReview(review(88, 0.9), review(84, 0.9));
    expect(result.promote).toBe(false);
  });

  it("兼容 reviewer 返回的 scores/issues/nextEditInstructions 结构", () => {
    const metrics = review(80, 0.8).deterministicMetrics;
    const parsed = parseVlogReview({
      scores: {
        narrative: 70,
        rhythm: 64,
        visualContinuity: 66,
        audioDialogue: 55,
        subtitlesVoiceover: 25,
        authenticity: 84,
        usefulMaterial: 78,
        openingEnding: 80,
        overallScore: 65.6,
      },
      issues: [{
        type: "pacing",
        severity: "high",
        startUs: 1_000_000,
        endUs: 2_000_000,
        clipId: "clip-1",
        candidateId: "candidate-1",
        evidence: "repetitive",
      }],
      nextRoundInstructions: [{
        action: "insert",
        detail: "restore the missing scene",
        candidateId: "candidate-1",
      }],
    }, {
      plan: {
        id: "plan",
        actualDurationUs: 5_000_000,
        tracks: [{
          id: "video",
          kind: "video",
          items: [{
            id: "clip-1",
            candidateId: "candidate-1",
            assetId: "asset-1",
            sourceInUs: 0,
            sourceOutUs: 5_000_000,
            timelineStartUs: 0,
            timelineEndUs: 5_000_000,
          }],
        }],
      } as any,
      artifactSha256: "sha",
      inventory: {
        version: 1,
        digest: "inventory",
        assessments: [{
          candidateId: "candidate-1",
          assetId: "asset-1",
          classification: "useful",
          usefulRanges: [{ startUs: 0, endUs: 5_000_000 }],
          reason: "story beat",
          confidence: 0.9,
        }],
      } as any,
      metrics,
      provider: "provider",
      model: "model",
      independence: "weak",
      createdAt: 1,
    });

    expect(parsed.dimensions.narrativeArc).toBe(70);
    expect(parsed.dimensions.pacing).toBe(64);
    expect(parsed.dimensions.captionVoiceover).toBe(25);
    expect(parsed.overallScore).toBe(65.6);
    expect(parsed.issues[0]).toMatchObject({
      severity: "major",
      claim: "repetitive",
      relatedClipIds: ["clip-1"],
      relatedCandidateIds: ["candidate-1"],
    });
    expect(parsed.directives[0]).toMatchObject({
      kind: "insert",
      instruction: "restore the missing scene",
      candidateId: "candidate-1",
    });
  });
});
