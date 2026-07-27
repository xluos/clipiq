import { describe, expect, it } from "vitest";
import {
  EDIT_SCRIPT_REVIEW_PROMPT_IDENTITY,
  buildEditScriptArtifact,
  buildEditScriptReviewPrompt,
  createEditScriptCriticExecutionIdentity,
  parseEditScriptReview,
  shouldPromoteScriptReview,
  validateEditScriptCriticExecutionIdentity,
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
    criticIdentity: createEditScriptCriticExecutionIdentity({
      provider: "provider",
      model: "model",
      revision: "model-revision-1",
    }),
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

  it("把 provider、model、revision 与内建 prompt 固定为 canonical Critic 身份", () => {
    const identity = createEditScriptCriticExecutionIdentity({
      provider: "provider",
      model: "model",
      revision: "model-revision-1",
    });
    expect(EDIT_SCRIPT_REVIEW_PROMPT_IDENTITY).toEqual({
      version: "edit-script-review-v1",
      digest: expect.stringMatching(/^[a-f0-9]{64}$/),
    });
    expect(identity).toEqual({
      provider: "provider",
      model: "model",
      revision: "model-revision-1",
      prompt: EDIT_SCRIPT_REVIEW_PROMPT_IDENTITY,
      digest: expect.stringMatching(/^[a-f0-9]{64}$/),
    });
    expect(validateEditScriptCriticExecutionIdentity(structuredClone(identity)))
      .toEqual(identity);
    expect(createEditScriptCriticExecutionIdentity({
      ...identity,
      revision: "model-revision-2",
    }).digest).not.toBe(identity.digest);
    expect(() => validateEditScriptCriticExecutionIdentity({
      ...identity,
      revision: "forged-revision",
    })).toThrow(/canonical digest/);
    expect(() => validateEditScriptCriticExecutionIdentity({
      ...identity,
      prompt: {
        ...identity.prompt,
        digest: "0".repeat(64),
      },
    })).toThrow(/prompt identity/);
  });

  it("把声音、字幕、视觉层和 LUT 纳入脚本身份但不泄露本地路径", () => {
    const renderPlan = structuredClone(plan);
    renderPlan.color = {
      lut: {
        kind: "cube_3d",
        sourcePath: String.raw`C:\assets\look.cube`,
        name: "look",
        size: 17,
        fileSize: 128,
        mtimeMs: 1,
        sha256: "a".repeat(64),
      },
    };
    renderPlan.tracks.push({
      id: "audio",
      kind: "audio",
      items: [{
        id: "music-1",
        kind: "music",
        sourcePath: String.raw`C:\assets\music.wav`,
        timelineInUs: 0,
        sourceInUs: 0,
        sourceOutUs: 5_000_000,
        volume: 0.3,
      }],
    }, {
      id: "overlay",
      kind: "overlay",
      items: [{
        id: "overlay-1",
        kind: "text",
        text: "出发",
        startUs: 0,
        endUs: 1_000_000,
        transform: {
          x: 0,
          y: 0,
          scaleX: 1,
          scaleY: 1,
          rotationDeg: 0,
          opacity: 1,
        },
      }],
    });
    const first = buildEditScriptArtifact(renderPlan, inventory, metrics);
    expect(JSON.stringify(first)).not.toContain("C:\\\\assets");

    const changedAudio = structuredClone(renderPlan);
    const audio = changedAudio.tracks.find((track) => track.kind === "audio");
    if (audio?.kind !== "audio") throw new Error("fixture audio missing");
    audio.items[0].volume = 0.5;
    expect(buildEditScriptArtifact(changedAudio, inventory, metrics).sha256)
      .not.toBe(first.sha256);

    const changedClipMix = structuredClone(renderPlan);
    const video = changedClipMix.tracks.find((track) => track.kind === "video");
    if (video?.kind !== "video") throw new Error("fixture video missing");
    video.items[0].volume = 0.2;
    expect(buildEditScriptArtifact(changedClipMix, inventory, metrics).sha256)
      .not.toBe(first.sha256);

    const changedCaption = structuredClone(renderPlan);
    const captions = changedCaption.tracks.find(
      (track) => track.kind === "caption",
    );
    if (captions?.kind !== "caption") throw new Error("fixture captions missing");
    captions.items[0].styleId = "emphasis";
    expect(buildEditScriptArtifact(changedCaption, inventory, metrics).sha256)
      .not.toBe(first.sha256);

    const changedOverlay = structuredClone(renderPlan);
    const overlays = changedOverlay.tracks.find(
      (track) => track.kind === "overlay",
    );
    if (overlays?.kind !== "overlay") throw new Error("fixture overlay missing");
    overlays.items[0].text = "抵达";
    expect(buildEditScriptArtifact(changedOverlay, inventory, metrics).sha256)
      .not.toBe(first.sha256);

    const changedLut = structuredClone(renderPlan);
    changedLut.color!.lut.sha256 = "b".repeat(64);
    expect(buildEditScriptArtifact(changedLut, inventory, metrics).sha256)
      .not.toBe(first.sha256);
  });

  it("过滤脚本外引用并由程序计算加权总分", () => {
    const artifact = buildEditScriptArtifact(plan, inventory, metrics);
    const result = parseEditScriptReview({
      ...parsedReview(80),
      strengths: ["结构清楚", "结构清楚"],
      issues: [{
        id: "issue-1",
        dimension: "chronology",
        severity: "major",
        claim: "出发缺少承接",
        relatedClipIds: ["clip-1", "clip-1", "fake-clip"],
        relatedCandidateIds: ["candidate-1", "candidate-1", "fake-candidate"],
        relatedVideoIds: ["video-1", "video-1", "fake-video"],
        confidence: 0.9,
      }],
      directives: [{
        id: "directive-1",
        kind: "move",
        issueIds: ["issue-1", "issue-1"],
        instruction: "保留出发镜头在第一位",
        clipId: "clip-1",
      }],
    }, {
      artifact,
      inventory,
      metrics,
      criticIdentity: createEditScriptCriticExecutionIdentity({
        provider: "provider",
        model: "model",
        revision: "model-revision-1",
      }),
      createdAt: 1,
    });
    expect(result.overallScore).toBe(80);
    expect(result.strengths).toEqual(["结构清楚"]);
    expect(result.issues[0]).toMatchObject({
      relatedClipIds: ["clip-1"],
      relatedCandidateIds: ["candidate-1"],
      relatedVideoIds: ["video-1"],
    });
    expect(result.directives[0]).toMatchObject({
      kind: "move",
      clipId: "clip-1",
    });
    expect(result.generatedBy).toMatchObject({
      provider: "provider",
      model: "model",
      revision: "model-revision-1",
      prompt: EDIT_SCRIPT_REVIEW_PROMPT_IDENTITY,
      digest: expect.stringMatching(/^[a-f0-9]{64}$/),
    });
  });

  it("兼容真实 provider 的两类旧 Critic 字段，不再静默保存为 0 分", () => {
    const artifact = buildEditScriptArtifact(plan, inventory, metrics);
    const input = {
      artifact,
      inventory,
      metrics,
      criticIdentity: createEditScriptCriticExecutionIdentity({
        provider: "provider",
        model: "model",
        revision: "model-revision-1",
      }),
      createdAt: 1,
    };
    const dimensionScores = parseEditScriptReview({
      overallScore: 72.3,
      dimensionScores: {
        narrativeStructure: { score: 78, weight: 0.2 },
        temporalContinuity: { score: 70, weight: 0.15 },
        sourceCoverage: { score: 68, weight: 0.15 },
        clipSelection: { score: 72, weight: 0.15 },
        pacing: { score: 76, weight: 0.1 },
        dialogueAndCaptions: { score: 60, weight: 0.1 },
        openingAndEnding: { score: 74, weight: 0.1 },
        executability: { score: 84, weight: 0.05 },
      },
      strengths: [{ type: "narrative", detail: "日程闭环完整" }],
      issues: [{
        severity: "high",
        dimension: "temporalContinuity",
        clipIds: ["clip-1"],
        detail: "冷开场打乱日程顺序",
      }],
      revisionInstructions: [{
        priority: "high",
        action: "trim",
        ref: "clip-1",
        instruction: "缩短开场",
      }, {
        priority: "medium",
        action: "为关键对白补入完整字幕",
      }],
    }, input);
    expect(dimensionScores).toMatchObject({
      overallScore: 72.3,
      dimensions: {
        chronology: 70,
        pacingPlan: 76,
        dialogueCaption: 60,
        openingEnding: 74,
      },
      strengths: ["日程闭环完整"],
    });
    expect(dimensionScores.issues[0]).toMatchObject({
      dimension: "chronology",
      severity: "major",
      claim: "冷开场打乱日程顺序",
      relatedClipIds: ["clip-1"],
    });
    expect(dimensionScores.directives[0]).toMatchObject({
      kind: "trim",
      clipId: "clip-1",
      instruction: "缩短开场",
    });
    expect(dimensionScores.directives[1]).toMatchObject({
      kind: "caption",
      instruction: "为关键对白补入完整字幕",
    });

    const scores = parseEditScriptReview({
      scores: {
        narrativeStructure: 82,
        temporalContinuity: 73,
        sourceCoverage: 78,
        clipSelection: 74,
        pacing: 68,
        dialogueSubtitles: 60,
        openingEnding: 76,
        executability: 90,
      },
      weightedOverall: 75.1,
      positives: [{ dimension: "narrativeStructure", comment: "主线清楚" }],
      issues: [],
      revisionInstructions: [],
    }, input);
    expect(scores.overallScore).toBe(75.1);
    expect(scores.strengths).toEqual(["主线清楚"]);

    expect(() => parseEditScriptReview({ strengths: [] }, input))
      .toThrow(/缺少可识别的维度分数/);
    expect(() => parseEditScriptReview({
      dimensions: { narrativeStructure: 80 },
    }, input)).toThrow(/chronology/);
  });

  it("兼容带 refs、problem 和 dialogueCaptions 的真实 Critic 返回", () => {
    const artifact = buildEditScriptArtifact(plan, inventory, metrics);
    const result = parseEditScriptReview({
      scores: {
        narrativeStructure: 78,
        temporalContinuity: 60,
        sourceCoverage: 70,
        clipSelection: 72,
        pacing: 62,
        dialogueCaptions: 65,
        openingEnding: 72,
        executability: 88,
      },
      strengths: [{
        dimension: "narrativeStructure",
        comment: "主线具备完整闭环",
      }],
      issues: [{
        severity: "high",
        dimension: "dialogueCaptions",
        refs: [{ clipId: "clip-1", videoId: "video-1" }],
        problem: "关键对白没有实际字幕",
        impact: "观众无法理解现场互动",
      }],
      revisionInstructions: [{
        priority: 1,
        action: "修复关键对白字幕",
        refs: [{ clipId: "clip-1", candidateId: "candidate-1" }],
        instruction: "补齐完整字幕",
      }],
    }, {
      artifact,
      inventory,
      metrics,
      criticIdentity: createEditScriptCriticExecutionIdentity({
        provider: "provider",
        model: "model",
        revision: "model-revision-1",
      }),
      createdAt: 1,
    });

    expect(result.overallScore).toBe(70.2);
    expect(result.dimensions.dialogueCaption).toBe(65);
    expect(result.strengths).toEqual(["主线具备完整闭环"]);
    expect(result.issues[0]).toMatchObject({
      dimension: "dialogueCaption",
      severity: "major",
      claim: "关键对白没有实际字幕",
      relatedClipIds: ["clip-1"],
      relatedVideoIds: ["video-1"],
    });
    expect(result.directives[0]).toMatchObject({
      kind: "caption",
      instruction: "补齐完整字幕",
      clipId: "clip-1",
      candidateId: "candidate-1",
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
