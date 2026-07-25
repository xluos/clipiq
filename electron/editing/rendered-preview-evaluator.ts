import type {
  EditPlan,
  RenderedPreviewAnalysis,
  UsefulContentInventory,
  UsefulRetentionMetrics,
  VlogReviewReport,
} from "../../src/types";

export const RENDERED_PREVIEW_ANALYSIS_SCHEMA = {
  type: "object",
  properties: {
    overview: { type: "string" },
    timeline: {
      type: "array",
      items: {
        type: "object",
        properties: {
          startUs: { type: "number" },
          endUs: { type: "number" },
          visual: { type: "string" },
          audio: { type: "string" },
          dialogue: { type: "string" },
          narrativeRole: { type: "string" },
          confidence: { type: "number" },
        },
        required: [
          "startUs",
          "endUs",
          "visual",
          "audio",
          "dialogue",
          "narrativeRole",
          "confidence",
        ],
      },
    },
    repetition: {
      type: "array",
      items: {
        type: "object",
        properties: {
          startUs: { type: "number" },
          endUs: { type: "number" },
          claim: { type: "string" },
        },
        required: ["startUs", "endUs", "claim"],
      },
    },
    captionObservations: {
      type: "array",
      items: { type: "string" },
    },
    endingObservation: { type: "string" },
  },
  required: [
    "overview",
    "timeline",
    "repetition",
    "captionObservations",
    "endingObservation",
  ],
} as const;

export const VLOG_REVIEW_SCHEMA = {
  type: "object",
  properties: {
    overallScore: { type: "number" },
    dimensions: {
      type: "object",
      properties: {
        narrativeArc: { type: "number" },
        pacing: { type: "number" },
        visualContinuity: { type: "number" },
        audioDialogue: { type: "number" },
        captionVoiceover: { type: "number" },
        authenticity: { type: "number" },
        usefulMaterialUse: { type: "number" },
        openingEnding: { type: "number" },
      },
      required: [
        "narrativeArc",
        "pacing",
        "visualContinuity",
        "audioDialogue",
        "captionVoiceover",
        "authenticity",
        "usefulMaterialUse",
        "openingEnding",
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
          startUs: { type: "number" },
          endUs: { type: "number" },
          relatedClipIds: { type: "array", items: { type: "string" } },
          relatedCandidateIds: { type: "array", items: { type: "string" } },
          confidence: { type: "number" },
        },
        required: [
          "id",
          "dimension",
          "severity",
          "claim",
          "startUs",
          "endUs",
          "relatedClipIds",
          "relatedCandidateIds",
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
        },
        required: ["id", "kind", "issueIds", "instruction"],
      },
    },
  },
  required: [
    "overallScore",
    "dimensions",
    "verdict",
    "strengths",
    "issues",
    "directives",
  ],
} as const;

const SCORE_KEYS = [
  "narrativeArc",
  "pacing",
  "visualContinuity",
  "audioDialogue",
  "captionVoiceover",
  "authenticity",
  "usefulMaterialUse",
  "openingEnding",
] as const;

function clampScore(value: unknown): number {
  const score = Number(
    value && typeof value === "object"
      ? (value as { score?: unknown }).score
      : value,
  );
  return Number.isFinite(score) ? Math.max(0, Math.min(100, score)) : 0;
}

export function buildRenderedPreviewAnalysisPrompt(input: {
  durationUs: number;
  transcript: string;
  frameTimesUs: number[];
}): { systemText: string; userText: string } {
  return {
    systemText: [
      "你是成片内容观察 Agent。你只陈述从实际渲染视频画面、混音后音频和转写中能观察到的事实，不评价剪辑质量，也不读取 Planner 的意图。",
      "timeline 要覆盖整片，所有时间必须在视频时长内；无法确认的内容降低 confidence，不猜人物身份、因果或地点。",
      "指出真实重复画面/信息、字幕可读性观察和结尾实际呈现。只返回合法 JSON。",
    ].join("\n"),
    userText: [
      `成片时长微秒: ${input.durationUs}`,
      `抽帧时间微秒: ${input.frameTimesUs.join(",")}`,
      "",
      "# 混音后音频转写",
      input.transcript || "(无可用转写)",
      "",
      "请按给定 schema 复析这支实际成片。",
    ].join("\n"),
  };
}

export function parseRenderedPreviewAnalysis(
  parsed: unknown,
  input: {
    artifact: RenderedPreviewAnalysis["artifact"];
    transcript: string;
    provider: string;
    model: string;
  },
): RenderedPreviewAnalysis {
  const durationUs = input.artifact.durationUs;
  const rawTimeline = Array.isArray((parsed as any)?.timeline)
    ? (parsed as any).timeline
    : Array.isArray((parsed as any)?.segments)
      ? (parsed as any).segments
      : [];
  const timeline = rawTimeline.flatMap((raw: any, index: number) => {
    const rawStart = raw?.startUs ?? (
      raw?.startSec != null ? Number(raw.startSec) * 1_000_000 : undefined
    );
    const rawEnd = raw?.endUs ?? (
      raw?.endSec != null ? Number(raw.endSec) * 1_000_000 : undefined
    );
    let startUs = Math.max(0, Math.round(Number(rawStart)));
    let endUs = Math.min(durationUs, Math.round(Number(rawEnd)));
    if (
      raw?.startUs != null
      && raw?.endUs != null
      && endUs <= Math.ceil(durationUs / 1_000_000) + 1
    ) {
      startUs = Math.max(0, Math.round(Number(raw.startUs) * 1_000_000));
      endUs = Math.min(durationUs, Math.round(Number(raw.endUs) * 1_000_000));
    }
    if (!Number.isSafeInteger(startUs) || !Number.isSafeInteger(endUs) || endUs <= startUs) {
      return [];
    }
    return [{
      id: `segment-${index + 1}`,
      startUs,
      endUs,
      visual: String(raw?.visual || "").trim(),
      audio: String(raw?.audio || "").trim(),
      dialogue: String(raw?.dialogue || "").trim(),
      narrativeRole: String(raw?.narrativeRole || "").trim(),
      confidence: Math.max(0, Math.min(1, Number(raw?.confidence) || 0)),
    }];
  });
  if (timeline.length === 0) {
    const overview = String((parsed as any)?.overview || "").trim();
    timeline.push({
      id: "segment-fallback",
      startUs: 0,
      endUs: durationUs,
      visual: overview || "模型未返回逐段视觉观察",
      audio: input.transcript ? "存在可转写的混音音轨" : "未取得可用音频转写",
      dialogue: input.transcript.slice(0, 500),
      narrativeRole: "整片低粒度观察",
      confidence: 0.25,
    });
  }
  return {
    version: 1,
    artifact: input.artifact,
    overview: String((parsed as any)?.overview || "").trim(),
    transcript: input.transcript,
    timeline,
    repetition: (Array.isArray((parsed as any)?.repetition)
      ? (parsed as any).repetition
      : []).flatMap((raw: any) => {
        const startUs = Math.max(0, Math.round(Number(raw?.startUs)));
        const endUs = Math.min(durationUs, Math.round(Number(raw?.endUs)));
        return endUs > startUs ? [{
          startUs,
          endUs,
          claim: String(raw?.claim || "").trim(),
        }] : [];
      }),
    captionObservations: (Array.isArray((parsed as any)?.captionObservations)
      ? (parsed as any).captionObservations
      : []).map(String).map((value: string) => value.trim()).filter(Boolean),
    endingObservation: String((parsed as any)?.endingObservation || "").trim(),
    generatedBy: {
      provider: input.provider,
      model: input.model,
      promptVersion: "rendered-preview-observer-v1",
    },
  };
}

export function buildVlogReviewPrompt(input: {
  goal: string;
  plan: EditPlan;
  analysis: RenderedPreviewAnalysis;
  inventory: UsefulContentInventory;
  metrics: UsefulRetentionMetrics;
}): { systemText: string; userText: string } {
  const video = input.plan.tracks.find((track) => track.kind === "video");
  const clips = video?.kind === "video"
    ? video.items.map((clip) => ({
      clipId: clip.id,
      candidateId: clip.candidateId,
      timelineInUs: clip.timelineInUs,
      durationUs: Math.round((clip.sourceOutUs - clip.sourceInUs) / clip.speed),
    }))
    : [];
  const usefulCandidates = input.inventory.assessments
    .filter((assessment) => assessment.usefulRangesUs.length > 0)
    .map((assessment) => ({
      candidateId: assessment.candidateId,
      verdict: assessment.verdict,
      narrativeRole: assessment.narrativeRole,
      reasonCodes: assessment.reasonCodes,
      retained: clips.some((clip) =>
        clip.candidateId === assessment.candidateId
        || clip.candidateId.startsWith(`${assessment.candidateId}::useful-`)),
    }));
  return {
    systemText: [
      "你是与 Planner 分离的 Vlog 成片评价 Agent。根据实际渲染成片观察结果给分，并给下一轮重剪 Agent 可执行的指令。",
      "不要相信或修改程序给出的 deterministicMetrics；有用内容召回率由真实区间相交计算。",
      "artifact.frameCount 是评价器从正常帧率成片中抽取的观察样本数，不是成片总帧数；禁止据此推断低帧率、卡顿或动作不连续。",
      "所有 issue 必须引用成片中的 startUs/endUs；涉及片段或遗漏素材时必须引用给定的真实 clipId/candidateId。",
      "素材审计账本中的去留理由只是待核对声明，不能当成事实；必须用冻结内容清单和实际成片验证。不得为提高覆盖率建议加入 filler/reject。",
      "八个维度均为 0-100。overallScore 是加权总分：叙事20%、节奏15%、画面连续15%、音频对白10%、字幕旁白10%、真实性10%、有用素材15%、开头结尾5%。",
      "只返回合法 JSON，不要 Markdown，不要解释。",
    ].join("\n"),
    userText: [
      "# 成片目标",
      input.goal,
      "",
      "# 实际成片观察",
      JSON.stringify(input.analysis),
      "",
      "# 可引用的时间线片段",
      JSON.stringify(clips),
      "",
      "# 剪辑前冻结的有用内容清单（已去路径和文件名）",
      JSON.stringify(usefulCandidates),
      "",
      "# 全部源文件去留审计账本",
      JSON.stringify(input.plan.provenance.materialAudit || null),
      "",
      "# 程序确定性指标",
      JSON.stringify(input.metrics),
      "",
      "给出评分、带成片时间证据的问题，以及下一轮重剪指令。",
    ].join("\n"),
  };
}

export function parseVlogReview(
  parsed: unknown,
  input: {
    plan: EditPlan;
    artifactSha256: string;
    inventory: UsefulContentInventory;
    metrics: UsefulRetentionMetrics;
    provider: string;
    model: string;
    independence: "strong" | "medium" | "weak";
    createdAt: number;
  },
): VlogReviewReport {
  const durationUs = input.plan.actualDurationUs;
  const video = input.plan.tracks.find((track) => track.kind === "video");
  const clipIds = new Set(video?.kind === "video" ? video.items.map((clip) => clip.id) : []);
  const candidateIds = new Set(input.inventory.assessments.map((item) => item.candidateId));
  const rawDimensions = (parsed as any)?.dimensions || (parsed as any)?.scores || {};
  const dimensionAliases: Record<(typeof SCORE_KEYS)[number], string[]> = {
    narrativeArc: ["narrativeArc", "narrative"],
    pacing: ["pacing", "rhythm"],
    visualContinuity: ["visualContinuity"],
    audioDialogue: ["audioDialogue"],
    captionVoiceover: [
      "captionVoiceover",
      "captionsVoiceover",
      "subtitlesVoiceover",
    ],
    authenticity: ["authenticity"],
    usefulMaterialUse: ["usefulMaterialUse", "usefulMaterial"],
    openingEnding: ["openingEnding"],
  };
  const dimensions = Object.fromEntries(
    SCORE_KEYS.map((key) => [
      key,
      clampScore(
        dimensionAliases[key]
          .map((alias) => rawDimensions?.[alias])
          .find((value) => value != null),
      ),
    ]),
  ) as VlogReviewReport["dimensions"];
  const issueIds = new Set<string>();
  const issues = (Array.isArray((parsed as any)?.issues) ? (parsed as any).issues : [])
    .flatMap((raw: any, index: number) => {
      const id = String(raw?.id || `issue-${index + 1}`).trim();
      const startUs = Math.max(0, Math.round(Number(raw?.startUs)));
      const endUs = Math.min(durationUs, Math.round(Number(raw?.endUs)));
      const rawSeverity = String(raw?.severity || "");
      const severity = rawSeverity === "high"
        ? "major"
        : rawSeverity === "medium"
          ? "minor"
          : rawSeverity === "low"
            ? "minor"
            : rawSeverity;
      if (
        !id
        || issueIds.has(id)
        || endUs <= startUs
        || !["critical", "major", "minor"].includes(severity)
      ) return [];
      issueIds.add(id);
      return [{
        id,
        dimension: String(raw?.dimension || raw?.type || "").trim(),
        severity: severity as "critical" | "major" | "minor",
        claim: String(
          raw?.claim
          || raw?.description
          || raw?.problem
          || raw?.evidence
          || "",
        ).trim(),
        startUs,
        endUs,
        relatedClipIds: [
          ...(Array.isArray(raw?.relatedClipIds) ? raw.relatedClipIds : []),
          ...(Array.isArray(raw?.clipIds) ? raw.clipIds : []),
          ...(raw?.clipId ? [raw.clipId] : []),
        ].map(String).filter((id: string) => clipIds.has(id)),
        relatedCandidateIds: [
          ...(Array.isArray(raw?.relatedCandidateIds) ? raw.relatedCandidateIds : []),
          ...(Array.isArray(raw?.candidateIds) ? raw.candidateIds : []),
          ...(raw?.candidateId ? [raw.candidateId] : []),
          ...(raw?.missingCandidateId ? [raw.missingCandidateId] : []),
        ]
          .map(String)
          .filter((id: string) =>
            candidateIds.has(id) || [...candidateIds].some((root) =>
              id.startsWith(`${root}::useful-`))),
        confidence: Math.max(
          0,
          Math.min(
            1,
            Number(raw?.confidence)
              || (rawSeverity === "high" ? 0.85 : rawSeverity === "medium" ? 0.72 : 0.6),
          ),
        ),
      }];
    });
  const rawDirectives = Array.isArray((parsed as any)?.directives)
    ? (parsed as any).directives
    : Array.isArray((parsed as any)?.nextEditInstructions)
      ? (parsed as any).nextEditInstructions
      : Array.isArray((parsed as any)?.nextRoundInstructions)
        ? (parsed as any).nextRoundInstructions
        : Array.isArray((parsed as any)?.reeditInstructions)
          ? (parsed as any).reeditInstructions.map((instruction: unknown) => ({
            action: "structure",
            instruction,
          }))
      : [];
  const directives = rawDirectives.flatMap((raw: any, index: number) => {
      const rawKind = String(raw?.kind || raw?.action || "");
      const kind = rawKind.includes("caption")
        ? "caption"
        : rawKind.includes("audio_cleanup") || rawKind.includes("audio_mix")
          ? "voiceover"
        : rawKind.includes("insert")
          ? "insert"
          : rawKind.includes("keep_and_emphasize") || rawKind.includes("reorder")
            ? "move"
            : rawKind.includes("structure")
              ? "move"
          : rawKind.includes("trim") || rawKind.includes("keep_and_tighten")
            ? "trim"
            : rawKind.includes("replace") || rawKind.includes("extend")
              ? "replace"
              : rawKind.includes("transition")
                ? "transition"
                : rawKind.includes("voiceover")
                  ? "voiceover"
                  : rawKind.includes("move")
                    ? "move"
                    : rawKind.includes("remove")
                      ? "remove"
                      : "";
      if (!["remove", "trim", "move", "replace", "insert", "caption", "transition", "voiceover"].includes(kind)) {
        return [];
      }
      const issueRefs = (Array.isArray(raw?.issueIds) ? raw.issueIds : [])
        .map(String).filter((id: string) => issueIds.has(id));
      return [{
        id: String(raw?.id || `directive-${index + 1}`).trim(),
        kind: kind as VlogReviewReport["directives"][number]["kind"],
        issueIds: issueRefs,
        instruction: String(
          raw?.instruction
          || raw?.purpose
          || raw?.description
          || raw?.detail
          || raw?.text
          || "",
        ).trim(),
        ...([...candidateIds].some((id) =>
          String(raw?.candidateId || "") === id
          || String(raw?.candidateId || "").startsWith(`${id}::useful-`))
          ? { candidateId: String(raw.candidateId) }
          : {}),
        ...(clipIds.has(String(
          raw?.clipId
          || raw?.positionAfterClipId
          || raw?.positionBeforeClipId
          || raw?.insertAfterClipId
          || raw?.insertBeforeClipId
          || "",
        ))
          ? { clipId: String(
            raw.clipId
            || raw.positionAfterClipId
            || raw.positionBeforeClipId
            || raw.insertAfterClipId
            || raw.insertBeforeClipId,
          ) }
          : {}),
      }];
    });
  const rawVerdict = String((parsed as any)?.verdict || "revise");
  const suppliedOverallScore = (parsed as any)?.overallScore
    ?? rawDimensions?.overallScore;
  const overallScore = suppliedOverallScore == null
    ? Math.round((
      dimensions.narrativeArc * 0.2
      + dimensions.pacing * 0.15
      + dimensions.visualContinuity * 0.15
      + dimensions.audioDialogue * 0.1
      + dimensions.captionVoiceover * 0.1
      + dimensions.authenticity * 0.1
      + dimensions.usefulMaterialUse * 0.15
      + dimensions.openingEnding * 0.05
    ) * 10) / 10
    : clampScore(suppliedOverallScore);
  const verdict = ["pass", "revise", "reject"].includes(rawVerdict)
    ? rawVerdict as VlogReviewReport["verdict"]
    : overallScore >= 85 ? "pass" : overallScore < 40 ? "reject" : "revise";
  return {
    version: 1,
    planId: input.plan.id,
    artifactSha256: input.artifactSha256,
    inventoryDigest: input.inventory.digest,
    overallScore,
    dimensions,
    verdict,
    strengths: (Array.isArray((parsed as any)?.strengths)
      ? (parsed as any).strengths
      : []).map(String).map((value: string) => value.trim()).filter(Boolean),
    issues,
    directives,
    deterministicMetrics: input.metrics,
    generatedBy: {
      provider: input.provider,
      model: input.model,
      promptVersion: "vlog-render-review-v1",
      independence: input.independence,
    },
    createdAt: input.createdAt,
  };
}

export function shouldPromoteReview(
  currentBest: VlogReviewReport | null,
  candidate: VlogReviewReport,
  input: { targetScore?: number; minimumDimensionScore?: number } = {},
): {
  promote: boolean;
  passed: boolean;
  reason: string;
} {
  const targetScore = input.targetScore ?? 85;
  const minimumDimensionScore = input.minimumDimensionScore ?? 70;
  const noCritical = !candidate.issues.some((issue) => issue.severity === "critical");
  const dimensionsPass = SCORE_KEYS.every(
    (key) => candidate.dimensions[key] >= minimumDimensionScore,
  );
  const hardGatesPass = candidate.deterministicMetrics.passed
    && candidate.deterministicMetrics.feasibleAtTargetDuration
    && noCritical;
  const passed = hardGatesPass
    && dimensionsPass
    && candidate.overallScore >= targetScore;
  if (!currentBest) {
    return { promote: true, passed, reason: passed ? "达到自动通过门槛" : "首轮基线" };
  }
  const worstRegression = Math.max(
    ...SCORE_KEYS.map((key) =>
      currentBest.dimensions[key] - candidate.dimensions[key]),
  );
  const scoreGain = candidate.overallScore - currentBest.overallScore;
  const promote = hardGatesPass
    && scoreGain >= 0
    && worstRegression <= 2;
  return {
    promote,
    passed,
    reason: promote
      ? `总分提升 ${scoreGain.toFixed(1)}，且无维度明显回退`
      : `候选版未通过晋级：总分变化 ${scoreGain.toFixed(1)}，最大维度回退 ${worstRegression.toFixed(1)}`,
  };
}
