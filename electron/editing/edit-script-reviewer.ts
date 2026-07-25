import { createHash } from "node:crypto";
import type {
  EditPlan,
  EditScriptArtifact,
  EditScriptReviewReport,
  UsefulContentInventory,
  UsefulRetentionMetrics,
  VideoClip,
} from "../../src/types";

export const EDIT_SCRIPT_REVIEW_SCHEMA = {
  type: "object",
  properties: {
    dimensions: {
      type: "object",
      properties: {
        narrativeStructure: { type: "number" },
        chronology: { type: "number" },
        sourceCoverage: { type: "number" },
        clipSelection: { type: "number" },
        pacingPlan: { type: "number" },
        dialogueCaption: { type: "number" },
        openingEnding: { type: "number" },
        executability: { type: "number" },
      },
      required: [
        "narrativeStructure",
        "chronology",
        "sourceCoverage",
        "clipSelection",
        "pacingPlan",
        "dialogueCaption",
        "openingEnding",
        "executability",
      ],
    },
    verdict: { type: "string", enum: ["pass", "revise", "reject"] },
    strengths: { type: "array", items: { type: "string" } },
    issues: {
      type: "array",
      items: {
        type: "object",
        properties: {
          id: { type: "string" },
          dimension: { type: "string" },
          severity: {
            type: "string",
            enum: ["critical", "major", "minor"],
          },
          claim: { type: "string" },
          relatedClipIds: { type: "array", items: { type: "string" } },
          relatedCandidateIds: { type: "array", items: { type: "string" } },
          relatedVideoIds: { type: "array", items: { type: "string" } },
          confidence: { type: "number" },
        },
        required: [
          "id",
          "dimension",
          "severity",
          "claim",
          "relatedClipIds",
          "relatedCandidateIds",
          "relatedVideoIds",
          "confidence",
        ],
      },
    },
    directives: {
      type: "array",
      items: {
        type: "object",
        properties: {
          id: { type: "string" },
          kind: {
            type: "string",
            enum: [
              "remove",
              "trim",
              "move",
              "replace",
              "insert",
              "caption",
              "transition",
              "voiceover",
            ],
          },
          issueIds: { type: "array", items: { type: "string" } },
          instruction: { type: "string" },
          candidateId: { type: "string" },
          clipId: { type: "string" },
          videoId: { type: "string" },
        },
        required: ["id", "kind", "issueIds", "instruction"],
      },
    },
  },
  required: ["dimensions", "verdict", "strengths", "issues", "directives"],
} as const;

export const EDIT_SCRIPT_SCORE_KEYS = [
  "narrativeStructure",
  "chronology",
  "sourceCoverage",
  "clipSelection",
  "pacingPlan",
  "dialogueCaption",
  "openingEnding",
  "executability",
] as const;

const SCORE_WEIGHTS: Record<(typeof EDIT_SCRIPT_SCORE_KEYS)[number], number> = {
  narrativeStructure: 0.2,
  chronology: 0.15,
  sourceCoverage: 0.15,
  clipSelection: 0.15,
  pacingPlan: 0.1,
  dialogueCaption: 0.1,
  openingEnding: 0.1,
  executability: 0.05,
};

function clipDurationUs(clip: VideoClip): number {
  return Math.round((clip.sourceOutUs - clip.sourceInUs) / clip.speed);
}

function clipEvent(clip: VideoClip): string {
  const aligned = (clip.evidence?.alignedSegments || [])
    .map((segment) => segment.eventSummary)
    .filter(Boolean);
  if (aligned.length > 0) return [...new Set(aligned)].join("；");
  const segmented = (clip.evidence?.eventSegments || [])
    .map((segment) => segment.summary)
    .filter(Boolean);
  return [...new Set([
    ...segmented,
    clip.evidence?.eventSummary,
  ].filter((value): value is string => Boolean(value?.trim())))]
    .join("；");
}

function clipDialogue(clip: VideoClip): string {
  return (clip.evidence?.subtitleSegments || [])
    .map((segment) => segment.text.trim())
    .filter(Boolean)
    .join(" ");
}

export function buildEditScriptArtifact(
  plan: EditPlan,
  inventory: UsefulContentInventory,
  metrics: UsefulRetentionMetrics,
): EditScriptArtifact {
  const video = plan.tracks.find((track) => track.kind === "video");
  const caption = plan.tracks.find((track) => track.kind === "caption");
  const audio = plan.tracks.find((track) => track.kind === "audio");
  const clips = video?.kind === "video" ? video.items : [];
  const selectedCandidateIds = new Set(
    clips.flatMap((clip) => clip.candidateId ? [clip.candidateId] : []),
  );
  const canonical = {
    version: 1 as const,
    planId: plan.id,
    goal: plan.provenance.goal,
    targetDurationUs: plan.targetDurationUs,
    actualDurationUs: plan.actualDurationUs,
    canvas: plan.canvas,
    ...(plan.provenance.storyOutline
      ? { storyOutline: plan.provenance.storyOutline }
      : {}),
    clips: clips.map((clip, index) => ({
      index: index + 1,
      clipId: clip.id,
      ...(clip.candidateId ? { candidateId: clip.candidateId } : {}),
      videoId: clip.videoId,
      sourceInUs: clip.sourceInUs,
      sourceOutUs: clip.sourceOutUs,
      timelineInUs: clip.timelineInUs,
      durationUs: clipDurationUs(clip),
      selectionReason: clip.selectionReason,
      event: clipEvent(clip),
      dialogue: clipDialogue(clip),
      captions: caption?.kind === "caption"
        ? caption.items
          .filter((cue) => cue.sourceClipId === clip.id)
          .map((cue) => cue.text.trim())
          .filter(Boolean)
        : [],
      ...(clip.emotion ? { emotion: clip.emotion } : {}),
    })),
    voiceovers: audio?.kind === "audio"
      ? audio.items
        .filter((item) => item.kind === "voiceover" && item.ttsText?.trim())
        .map((item) => ({
          id: item.id,
          ...(item.anchorClipId ? { anchorClipId: item.anchorClipId } : {}),
          timelineInUs: item.timelineInUs,
          text: item.ttsText!.trim(),
        }))
      : [],
    transitions: plan.transitions.map((transition) => ({ ...transition })),
    ...(plan.provenance.materialAudit
      ? { materialAudit: plan.provenance.materialAudit }
      : {}),
    usefulCandidates: inventory.assessments
      .filter((assessment) => assessment.usefulRangesUs.length > 0)
      .map((assessment) => ({
        candidateId: assessment.candidateId,
        videoId: assessment.videoId,
        verdict: assessment.verdict,
        narrativeRole: assessment.narrativeRole,
        reasonCodes: assessment.reasonCodes,
        retained: [...selectedCandidateIds].some((candidateId) =>
          candidateId === assessment.candidateId
          || candidateId.startsWith(`${assessment.candidateId}::useful-`)),
      })),
    deterministicMetrics: metrics,
  };
  return {
    ...canonical,
    sha256: createHash("sha256")
      .update(JSON.stringify(canonical))
      .digest("hex"),
  };
}

export function buildEditScriptReviewPrompt(input: {
  artifact: EditScriptArtifact;
}): { systemText: string; userText: string } {
  return {
    systemText: [
      "你是与剪辑 Planner 分离的 Vlog 脚本复审 Agent。你只评价结构化剪辑脚本，不评价尚未渲染的视频画质、调色、收音质量或编码质量。",
      "脚本中的 clip、candidate、video、字幕、旁白和素材审计均来自真实分析结果；不得虚构脚本之外的人物、地点、对白或事件。",
      "检查事件起因、准备、行动、变化、结果是否完整；检查镜头顺序是否符合源文件拍摄时间和事件因果。",
      "逐项核对全部源文件去留理由。sourceCoverage 评价有用内容和故事完整性，不得为提高文件覆盖率建议加入 filler/reject。",
      "deterministicMetrics 是程序按真实源时间区间计算的硬指标，不能修改或猜测。executability 只评价时间码、引用和指令能否由软件执行。",
      "问题必须引用真实 clipId、candidateId 或 videoId。指令必须能让下一轮 Planner 直接执行。",
      "八个维度均为 0-100：叙事结构20%、时间连贯15%、素材覆盖15%、片段选择15%、计划节奏10%、对白字幕10%、开头结尾10%、可执行性5%。",
      "只返回合法 JSON，不要 Markdown，不要解释。",
    ].join("\n"),
    userText: [
      "# 待复审剪辑脚本",
      JSON.stringify(input.artifact),
      "",
      "输出各维度评分、优点、问题和下一轮可执行修订指令。",
    ].join("\n"),
  };
}

function clampScore(value: unknown): number {
  const score = Number(value);
  return Number.isFinite(score) ? Math.max(0, Math.min(100, score)) : 0;
}

function rootCandidateId(value: string): string {
  return value.replace(/::useful-\d+$/, "");
}

export function parseEditScriptReview(
  parsed: unknown,
  input: {
    artifact: EditScriptArtifact;
    inventory: UsefulContentInventory;
    metrics: UsefulRetentionMetrics;
    provider: string;
    model: string;
    createdAt: number;
  },
): EditScriptReviewReport {
  const rawDimensions = (parsed as any)?.dimensions || {};
  const dimensions = Object.fromEntries(
    EDIT_SCRIPT_SCORE_KEYS.map((key) => [key, clampScore(rawDimensions[key])]),
  ) as EditScriptReviewReport["dimensions"];
  const overallScore = Math.round(
    EDIT_SCRIPT_SCORE_KEYS.reduce(
      (total, key) => total + dimensions[key] * SCORE_WEIGHTS[key],
      0,
    ) * 10,
  ) / 10;
  const clipIds = new Set(input.artifact.clips.map((clip) => clip.clipId));
  const videoIds = new Set([
    ...input.artifact.clips.map((clip) => clip.videoId),
    ...(input.artifact.materialAudit?.decisions.map((item) => item.videoId) || []),
  ]);
  const candidateIds = new Set([
    ...input.inventory.assessments.map((item) => item.candidateId),
    ...input.artifact.clips.flatMap((clip) =>
      clip.candidateId ? [clip.candidateId, rootCandidateId(clip.candidateId)] : []),
  ]);
  const issueIds = new Set<string>();
  const issues = (Array.isArray((parsed as any)?.issues) ? (parsed as any).issues : [])
    .flatMap((raw: any, index: number) => {
      const id = String(raw?.id || `issue-${index + 1}`).trim();
      const severity = String(raw?.severity || "");
      const claim = String(raw?.claim || "").trim();
      if (
        !id
        || issueIds.has(id)
        || !["critical", "major", "minor"].includes(severity)
        || !claim
      ) return [];
      issueIds.add(id);
      return [{
        id,
        dimension: String(raw?.dimension || "").trim(),
        severity: severity as EditScriptReviewReport["issues"][number]["severity"],
        claim: claim.slice(0, 500),
        relatedClipIds: (Array.isArray(raw?.relatedClipIds)
          ? raw.relatedClipIds
          : []).map(String).filter((value: string) => clipIds.has(value)),
        relatedCandidateIds: (Array.isArray(raw?.relatedCandidateIds)
          ? raw.relatedCandidateIds
          : []).map(String).filter((value: string) =>
          candidateIds.has(value) || candidateIds.has(rootCandidateId(value))),
        relatedVideoIds: (Array.isArray(raw?.relatedVideoIds)
          ? raw.relatedVideoIds
          : []).map(String).filter((value: string) => videoIds.has(value)),
        confidence: Math.max(0, Math.min(1, Number(raw?.confidence) || 0)),
      }];
    });
  const directives = (Array.isArray((parsed as any)?.directives)
    ? (parsed as any).directives
    : []).flatMap((raw: any, index: number) => {
      const kind = String(raw?.kind || "");
      const instruction = String(raw?.instruction || "").trim();
      if (
        ![
          "remove",
          "trim",
          "move",
          "replace",
          "insert",
          "caption",
          "transition",
          "voiceover",
        ].includes(kind)
        || !instruction
      ) return [];
      const candidateId = String(raw?.candidateId || "");
      const clipId = String(raw?.clipId || "");
      const videoId = String(raw?.videoId || "");
      return [{
        id: String(raw?.id || `directive-${index + 1}`).trim(),
        kind: kind as EditScriptReviewReport["directives"][number]["kind"],
        issueIds: (Array.isArray(raw?.issueIds) ? raw.issueIds : [])
          .map(String)
          .filter((value: string) => issueIds.has(value)),
        instruction: instruction.slice(0, 500),
        ...(candidateId
          && (candidateIds.has(candidateId) || candidateIds.has(rootCandidateId(candidateId)))
          ? { candidateId }
          : {}),
        ...(clipIds.has(clipId) ? { clipId } : {}),
        ...(videoIds.has(videoId) ? { videoId } : {}),
      }];
    });
  const rawVerdict = String((parsed as any)?.verdict || "");
  const verdict = ["pass", "revise", "reject"].includes(rawVerdict)
    ? rawVerdict as EditScriptReviewReport["verdict"]
    : overallScore >= 85
      ? "pass"
      : overallScore < 40
        ? "reject"
        : "revise";
  return {
    version: 1,
    planId: input.artifact.planId,
    scriptSha256: input.artifact.sha256,
    inventoryDigest: input.inventory.digest,
    overallScore,
    dimensions,
    verdict,
    strengths: (Array.isArray((parsed as any)?.strengths)
      ? (parsed as any).strengths
      : []).map(String).map((value: string) => value.trim()).filter(Boolean).slice(0, 12),
    issues,
    directives,
    deterministicMetrics: input.metrics,
    generatedBy: {
      provider: input.provider,
      model: input.model,
      promptVersion: "edit-script-review-v1",
    },
    createdAt: input.createdAt,
  };
}

export function shouldPromoteScriptReview(
  currentBest: EditScriptReviewReport | null,
  candidate: EditScriptReviewReport,
  input: { targetScore?: number; minimumDimensionScore?: number } = {},
): { promote: boolean; passed: boolean; reason: string } {
  const targetScore = input.targetScore ?? 85;
  const minimumDimensionScore = input.minimumDimensionScore ?? 70;
  const noCritical = !candidate.issues.some((issue) => issue.severity === "critical");
  const dimensionsPass = EDIT_SCRIPT_SCORE_KEYS.every(
    (key) => candidate.dimensions[key] >= minimumDimensionScore,
  );
  const hardGatesPass = candidate.deterministicMetrics.passed
    && candidate.deterministicMetrics.feasibleAtTargetDuration
    && noCritical;
  const passed = hardGatesPass
    && dimensionsPass
    && candidate.overallScore >= targetScore;
  if (!currentBest) {
    return {
      promote: true,
      passed,
      reason: passed ? "脚本达到自动定稿门槛" : "建立首轮脚本基线",
    };
  }
  const scoreGain = candidate.overallScore - currentBest.overallScore;
  const worstRegression = Math.max(
    ...EDIT_SCRIPT_SCORE_KEYS.map((key) =>
      currentBest.dimensions[key] - candidate.dimensions[key]),
  );
  const promote = hardGatesPass && scoreGain >= 0 && worstRegression <= 3;
  return {
    promote,
    passed,
    reason: promote
      ? `脚本总分提升 ${scoreGain.toFixed(1)}，且无维度明显回退`
      : `脚本未晋级：总分变化 ${scoreGain.toFixed(1)}，最大维度回退 ${worstRegression.toFixed(1)}`,
  };
}
