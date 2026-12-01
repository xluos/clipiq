import { createHash } from "node:crypto";
import type {
  EditPlan,
  EditScriptCriticExecutionIdentity,
  EditScriptCriticPromptIdentity,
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

function deepFreeze<T>(value: T): T {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    Object.values(value).forEach((nested) => deepFreeze(nested));
    Object.freeze(value);
  }
  return value;
}

deepFreeze(EDIT_SCRIPT_REVIEW_SCHEMA);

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

export const EDIT_SCRIPT_REVIEW_PROMPT_VERSION = "edit-script-review-v1";

const EDIT_SCRIPT_REVIEW_SYSTEM_TEXT = [
  "你是与剪辑 Planner 分离的 Vlog 脚本复审 Agent。你只评价结构化剪辑脚本，不评价尚未渲染的视频画质、调色、收音质量或编码质量。",
  "脚本中的 clip、candidate、video、字幕、旁白和素材审计均来自真实分析结果；不得虚构脚本之外的人物、地点、对白或事件。",
  "检查事件起因、准备、行动、变化、结果是否完整；评估叙事因果连贯性（允许并鼓励合理的 Cold Open 高光前置、倒叙悬念、插叙或情绪蒙太奇组片，不要机械要求严格按源文件拍摄时间顺序排队）。",
  "逐项核对全部源文件去留理由。sourceCoverage 评价有用内容和故事完整性，不得为提高文件覆盖率建议加入 filler/reject。",
  "deterministicMetrics 是程序按真实源时间区间计算的硬指标，不能修改或猜测。executability 只评价时间码、引用和指令能否由软件执行。",
  "问题必须引用真实 clipId、candidateId 或 videoId。指令必须能让下一轮 Planner 直接执行。",
  "八个维度均为 0-100：叙事结构20%、时间连贯15%、素材覆盖15%、片段选择15%、计划节奏10%、对白字幕10%、开头结尾10%、可执行性5%。",
  "只返回合法 JSON，不要 Markdown，不要解释。",
].join("\n");

const EDIT_SCRIPT_REVIEW_ARTIFACT_PLACEHOLDER =
  "{{EDIT_SCRIPT_ARTIFACT_JSON}}";

const EDIT_SCRIPT_REVIEW_USER_TEMPLATE = [
  "# 待复审剪辑脚本",
  EDIT_SCRIPT_REVIEW_ARTIFACT_PLACEHOLDER,
  "",
  "输出各维度评分、优点、问题和下一轮可执行修订指令。",
].join("\n");

function canonicalJsonValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalJsonValue);
  if (!value || typeof value !== "object") return value;
  const record = value as Record<string, unknown>;
  return Object.fromEntries(
    Object.keys(record)
      .sort()
      .map((key) => [key, canonicalJsonValue(record[key])]),
  );
}

function canonicalDigest(value: unknown): string {
  return createHash("sha256")
    .update(JSON.stringify(canonicalJsonValue(value)), "utf8")
    .digest("hex");
}

export const EDIT_SCRIPT_REVIEW_PROMPT_IDENTITY:
EditScriptCriticPromptIdentity = Object.freeze({
  version: EDIT_SCRIPT_REVIEW_PROMPT_VERSION,
  digest: canonicalDigest({
    version: EDIT_SCRIPT_REVIEW_PROMPT_VERSION,
    systemText: EDIT_SCRIPT_REVIEW_SYSTEM_TEXT,
    userTemplate: EDIT_SCRIPT_REVIEW_USER_TEMPLATE,
    responseFormat: {
      type: "json_schema",
      name: "edit_script_review",
      strict: false,
      schema: EDIT_SCRIPT_REVIEW_SCHEMA,
    },
  }),
});

function exactIdentityKeys(
  value: Record<string, unknown>,
  expected: readonly string[],
  label: string,
): void {
  const actual = Object.keys(value).sort();
  const normalizedExpected = [...expected].sort();
  if (JSON.stringify(actual) !== JSON.stringify(normalizedExpected)) {
    throw new Error(`${label} 字段必须严格为 ${normalizedExpected.join(", ")}。`);
  }
}

function strictIdentityString(value: unknown, label: string): string {
  if (typeof value !== "string" || !value.trim() || value !== value.trim()) {
    throw new Error(`${label} 必须是无首尾空白的非空字符串。`);
  }
  return value;
}

function strictIdentityRecord(
  value: unknown,
  label: string,
): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error(`${label} 必须是对象。`);
  }
  return value as Record<string, unknown>;
}

export function createEditScriptCriticExecutionIdentity(input: {
  provider: string;
  model: string;
  revision: string;
}): EditScriptCriticExecutionIdentity {
  const provider = strictIdentityString(input.provider, "Critic provider");
  const model = strictIdentityString(input.model, "Critic model");
  const revision = strictIdentityString(input.revision, "Critic revision");
  const prompt = {
    version: EDIT_SCRIPT_REVIEW_PROMPT_IDENTITY.version,
    digest: EDIT_SCRIPT_REVIEW_PROMPT_IDENTITY.digest,
  };
  return {
    provider,
    model,
    revision,
    prompt,
    digest: canonicalDigest({ provider, model, revision, prompt }),
  };
}

export function validateEditScriptCriticExecutionIdentity(
  value: unknown,
): EditScriptCriticExecutionIdentity {
  const identity = strictIdentityRecord(value, "Critic execution identity");
  exactIdentityKeys(
    identity,
    ["provider", "model", "revision", "prompt", "digest"],
    "Critic execution identity",
  );
  const prompt = strictIdentityRecord(
    identity.prompt,
    "Critic prompt identity",
  );
  exactIdentityKeys(
    prompt,
    ["version", "digest"],
    "Critic prompt identity",
  );
  const provider = strictIdentityString(
    identity.provider,
    "Critic execution identity.provider",
  );
  const model = strictIdentityString(
    identity.model,
    "Critic execution identity.model",
  );
  const revision = strictIdentityString(
    identity.revision,
    "Critic execution identity.revision",
  );
  const promptVersion = strictIdentityString(
    prompt.version,
    "Critic prompt identity.version",
  );
  const promptDigest = strictIdentityString(
    prompt.digest,
    "Critic prompt identity.digest",
  );
  if (
    promptVersion !== EDIT_SCRIPT_REVIEW_PROMPT_IDENTITY.version
    || promptDigest !== EDIT_SCRIPT_REVIEW_PROMPT_IDENTITY.digest
  ) {
    throw new Error("Critic prompt identity 与当前复审模板不一致。");
  }
  const expected = createEditScriptCriticExecutionIdentity({
    provider,
    model,
    revision,
  });
  if (
    typeof identity.digest !== "string"
    || identity.digest !== expected.digest
  ) {
    throw new Error("Critic execution identity canonical digest 不一致。");
  }
  return expected;
}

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

export function calculateEditScriptOverallScore(
  dimensions: Record<(typeof EDIT_SCRIPT_SCORE_KEYS)[number], number>,
): number {
  return Math.round(
    EDIT_SCRIPT_SCORE_KEYS.reduce(
      (total, key) => total + dimensions[key] * SCORE_WEIGHTS[key],
      0,
    ) * 10,
  ) / 10;
}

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

function localAssetPathBindingDigest(sourcePath: string): string {
  const normalized = sourcePath
    .replace(/\//g, "\\")
    .toLocaleLowerCase("en-US");
  return createHash("sha256").update(normalized, "utf8").digest("hex");
}

function sortedBindings(
  value: Record<string, string> | undefined,
): Record<string, string> {
  return Object.fromEntries(
    Object.entries(value || {}).sort(([left], [right]) =>
      left.localeCompare(right)),
  );
}

export function buildEditScriptPlanProjection(plan: EditPlan) {
  const video = plan.tracks.find((track) => track.kind === "video");
  const caption = plan.tracks.find((track) => track.kind === "caption");
  const audio = plan.tracks.find((track) => track.kind === "audio");
  const overlay = plan.tracks.find((track) => track.kind === "overlay");
  const clips = video?.kind === "video" ? video.items : [];
  return {
    version: 1 as const,
    planId: plan.id,
    goal: plan.provenance.goal,
    ...(plan.provenance.usefulContent?.evidenceBundleDigest
      ? {
        evidenceBundleDigest:
          plan.provenance.usefulContent.evidenceBundleDigest,
      }
      : {}),
    ...(plan.provenance.usefulContent?.mediaContentBindings
      ? {
        mediaContentBindings:
          plan.provenance.usefulContent.mediaContentBindings,
      }
      : {}),
    targetDurationUs: plan.targetDurationUs,
    actualDurationUs: plan.actualDurationUs,
    canvas: plan.canvas,
    ...(plan.color?.lut
      ? {
        color: {
          lut: {
            kind: plan.color.lut.kind,
            name: plan.color.lut.name,
            size: plan.color.lut.size,
            fileSize: plan.color.lut.fileSize,
            mtimeMs: plan.color.lut.mtimeMs,
            sha256: plan.color.lut.sha256,
          },
        },
      }
      : {}),
    ...(plan.provenance.storyOutline
      ? { storyOutline: plan.provenance.storyOutline }
      : {}),
    clips: clips.map((clip, index) => ({
      index: index + 1,
      clipId: clip.id,
      ...(clip.candidateId ? { candidateId: clip.candidateId } : {}),
      shotId: clip.shotId,
      videoId: clip.videoId,
      sourceInUs: clip.sourceInUs,
      sourceOutUs: clip.sourceOutUs,
      timelineInUs: clip.timelineInUs,
      durationUs: clipDurationUs(clip),
      speed: clip.speed,
      volume: clip.volume,
      ...(clip.crop ? { crop: clip.crop } : {}),
      ...(clip.transform ? { transform: clip.transform } : {}),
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
    audio: audio?.kind === "audio"
      ? audio.items.map((item) => {
        const { sourcePath, ...rest } = item;
        return {
          ...rest,
          ...(sourcePath
            ? {
              sourceBindingDigest:
                localAssetPathBindingDigest(sourcePath),
            }
            : {}),
        };
      })
      : [],
    captionCues: caption?.kind === "caption"
      ? caption.items.map((item) => ({ ...item }))
      : [],
    overlays: overlay?.kind === "overlay"
      ? overlay.items.map((item) => {
        const { assetPath, ...rest } = item;
        return {
          ...rest,
          ...(assetPath
            ? {
              assetBindingDigest:
                localAssetPathBindingDigest(assetPath),
            }
            : {}),
        };
      })
      : [],
    transitions: plan.transitions.map((transition) => ({ ...transition })),
    ...(plan.provenance.materialAudit
      ? { materialAudit: plan.provenance.materialAudit }
      : {}),
  };
}

export function buildEditScriptArtifact(
  plan: EditPlan,
  inventory: UsefulContentInventory,
  metrics: UsefulRetentionMetrics,
): EditScriptArtifact {
  const planProjection = buildEditScriptPlanProjection(plan);
  if (
    inventory.evidenceBundleDigest
    && plan.provenance.usefulContent?.evidenceBundleDigest
      !== inventory.evidenceBundleDigest
  ) {
    throw new Error(
      "EditPlan 与 useful inventory 的 evidenceBundleDigest 不一致。",
    );
  }
  if (
    inventory.mediaContentBindings
    && JSON.stringify(
      sortedBindings(
        plan.provenance.usefulContent?.mediaContentBindings,
      ),
    ) !== JSON.stringify(sortedBindings(inventory.mediaContentBindings))
  ) {
    throw new Error(
      "EditPlan 与 useful inventory 的 mediaContentBindings 不一致。",
    );
  }
  const selectedCandidateIds = new Set(
    planProjection.clips.flatMap((clip) =>
      clip.candidateId ? [clip.candidateId] : []),
  );
  const canonical = {
    ...planProjection,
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
    sha256: canonicalDigest(canonical),
  };
}

export function buildEditScriptReviewPrompt(input: {
  artifact: EditScriptArtifact;
}): { systemText: string; userText: string } {
  return {
    systemText: EDIT_SCRIPT_REVIEW_SYSTEM_TEXT,
    userText: EDIT_SCRIPT_REVIEW_USER_TEMPLATE.replace(
      EDIT_SCRIPT_REVIEW_ARTIFACT_PLACEHOLDER,
      JSON.stringify(input.artifact),
    ),
  };
}

function clampScore(value: unknown): number {
  const score = Number(
    value && typeof value === "object"
      ? (value as Record<string, unknown>).score
        ?? (value as Record<string, unknown>).value
        ?? (value as Record<string, unknown>).rating
      : value,
  );
  return Number.isFinite(score) ? Math.max(0, Math.min(100, score)) : 0;
}

const EDIT_SCRIPT_DIMENSION_ALIASES: Record<
  (typeof EDIT_SCRIPT_SCORE_KEYS)[number],
  readonly string[]
> = {
  narrativeStructure: ["narrativeStructure"],
  chronology: ["chronology", "temporalContinuity"],
  sourceCoverage: ["sourceCoverage"],
  clipSelection: ["clipSelection"],
  pacingPlan: ["pacingPlan", "pacing"],
  dialogueCaption: [
    "dialogueCaption",
    "dialogueAndCaptions",
    "dialogueCaptions",
    "dialogueSubtitles",
  ],
  openingEnding: ["openingEnding", "openingAndEnding"],
  executability: ["executability"],
};

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};
}

function readDimensionScore(
  parsed: Record<string, unknown>,
  key: (typeof EDIT_SCRIPT_SCORE_KEYS)[number],
): { found: boolean; value: number } {
  const containers = [
    asRecord(parsed.dimensions),
    asRecord(parsed.dimensionScores),
    asRecord(parsed.scores),
  ];
  for (const container of containers) {
    for (const alias of EDIT_SCRIPT_DIMENSION_ALIASES[key]) {
      if (Object.prototype.hasOwnProperty.call(container, alias)) {
        return { found: true, value: clampScore(container[alias]) };
      }
    }
  }
  return { found: false, value: 0 };
}

function normalizeDimension(value: unknown): string {
  const raw = String(value || "").trim();
  const match = EDIT_SCRIPT_SCORE_KEYS.find((key) =>
    EDIT_SCRIPT_DIMENSION_ALIASES[key].includes(raw));
  return match || raw;
}

function normalizeReviewText(value: unknown): string {
  if (typeof value === "string" || typeof value === "number") {
    return String(value).trim();
  }
  const record = asRecord(value);
  return String(
    record.detail
      ?? record.comment
      ?? record.claim
      ?? record.problem
      ?? record.text
      ?? record.description
      ?? record.instruction
      ?? record.action
      ?? "",
  ).trim();
}

function normalizeSeverity(
  value: unknown,
): EditScriptReviewReport["issues"][number]["severity"] | "" {
  const raw = String(value || "").toLowerCase();
  if (raw === "critical") return "critical";
  if (raw === "major" || raw === "high") return "major";
  if (raw === "minor" || raw === "medium" || raw === "low") return "minor";
  return "";
}

function normalizeDirectiveKind(
  value: unknown,
): EditScriptReviewReport["directives"][number]["kind"] | "" {
  const raw = String(value || "").toLowerCase();
  if ([
    "remove",
    "trim",
    "move",
    "replace",
    "insert",
    "caption",
    "transition",
    "voiceover",
  ].includes(raw)) {
    return raw as EditScriptReviewReport["directives"][number]["kind"];
  }
  if (raw.includes("caption") || raw.includes("subtitle")) return "caption";
  if (raw.includes("duration") || raw.includes("trim") || raw.includes("shorten")) {
    return "trim";
  }
  if (raw.includes("remove") || raw.includes("delete")) return "remove";
  if (raw.includes("move") || raw.includes("order") || raw.includes("sequence")) {
    return "move";
  }
  if (raw.includes("insert") || raw.startsWith("add")) return "insert";
  if (raw.includes("replace")) return "replace";
  if (raw.includes("transition")) return "transition";
  if (raw.includes("voiceover")) return "voiceover";
  if (raw.includes("字幕")) return "caption";
  if (raw.includes("缩短") || raw.includes("压缩") || raw.includes("时长")) {
    return "trim";
  }
  if (raw.includes("删除") || raw.includes("移除")) return "remove";
  if (raw.includes("顺序") || raw.includes("移到") || raw.includes("放到")) {
    return "move";
  }
  if (raw.includes("替换")) return "replace";
  if (raw.includes("增加") || raw.includes("补入") || raw.includes("加入")) {
    return "insert";
  }
  if (raw.includes("旁白")) return "voiceover";
  return "";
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
    criticIdentity: EditScriptCriticExecutionIdentity;
    createdAt: number;
  },
): EditScriptReviewReport {
  const criticIdentity = validateEditScriptCriticExecutionIdentity(
    input.criticIdentity,
  );
  const parsedRecord = asRecord(parsed);
  let recognizedDimensionCount = 0;
  const dimensions = Object.fromEntries(
    EDIT_SCRIPT_SCORE_KEYS.map((key) => {
      const score = readDimensionScore(parsedRecord, key);
      if (score.found) recognizedDimensionCount += 1;
      return [key, score.value];
    }),
  ) as EditScriptReviewReport["dimensions"];
  if (recognizedDimensionCount !== EDIT_SCRIPT_SCORE_KEYS.length) {
    const missing = EDIT_SCRIPT_SCORE_KEYS.filter((key) =>
      !readDimensionScore(parsedRecord, key).found);
    throw new Error(
      `Critic 返回缺少可识别的维度分数: ${missing.join(", ")}；`
      + "已拒绝把不完整报告保存为 0 分。",
    );
  }
  const overallScore = calculateEditScriptOverallScore(dimensions);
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
  const uniqueStrings = (values: unknown[]): string[] => [
    ...new Set(values.map(normalizeReviewText).filter(Boolean)),
  ];
  const issueIds = new Set<string>();
  const issues = (Array.isArray(parsedRecord.issues) ? parsedRecord.issues : [])
    .flatMap((raw: any, index: number) => {
      const id = String(raw?.id || `issue-${index + 1}`).trim();
      const dimension = normalizeDimension(raw?.dimension);
      const severity = normalizeSeverity(raw?.severity);
      const claim = normalizeReviewText(raw);
      const ref = String(raw?.ref || "").trim();
      const rawClipIds = Array.isArray(raw?.relatedClipIds)
        ? raw.relatedClipIds
        : Array.isArray(raw?.clipIds) ? raw.clipIds : [];
      const rawCandidateIds = Array.isArray(raw?.relatedCandidateIds)
        ? raw.relatedCandidateIds
        : Array.isArray(raw?.candidateIds) ? raw.candidateIds : [];
      const rawVideoIds = Array.isArray(raw?.relatedVideoIds)
        ? raw.relatedVideoIds
        : Array.isArray(raw?.videoIds) ? raw.videoIds : [];
      const refs = Array.isArray(raw?.refs)
        ? raw.refs.map(asRecord)
        : [];
      refs.forEach((reference) => {
        if (reference.clipId) rawClipIds.push(reference.clipId);
        if (reference.candidateId) rawCandidateIds.push(reference.candidateId);
        if (reference.videoId) rawVideoIds.push(reference.videoId);
      });
      if (ref && clipIds.has(ref)) rawClipIds.push(ref);
      if (
        ref
        && (candidateIds.has(ref) || candidateIds.has(rootCandidateId(ref)))
      ) rawCandidateIds.push(ref);
      if (ref && videoIds.has(ref)) rawVideoIds.push(ref);
      if (
        !id
        || issueIds.has(id)
        || !EDIT_SCRIPT_SCORE_KEYS.includes(
          dimension as (typeof EDIT_SCRIPT_SCORE_KEYS)[number],
        )
        || !["critical", "major", "minor"].includes(severity)
        || !claim
      ) return [];
      issueIds.add(id);
      return [{
        id,
        dimension,
        severity: severity as EditScriptReviewReport["issues"][number]["severity"],
        claim: claim.slice(0, 500),
        relatedClipIds: uniqueStrings(rawClipIds)
          .filter((value: string) => clipIds.has(value)),
        relatedCandidateIds: uniqueStrings(rawCandidateIds)
          .filter((value: string) =>
          candidateIds.has(value) || candidateIds.has(rootCandidateId(value))),
        relatedVideoIds: uniqueStrings(rawVideoIds)
          .filter((value: string) => videoIds.has(value)),
        confidence: Math.max(0, Math.min(
          1,
          Number.isFinite(Number(raw?.confidence)) ? Number(raw.confidence) : 0.7,
        )),
      }];
    });
  if (
    Array.isArray(parsedRecord.issues)
    && parsedRecord.issues.length > 0
    && issues.length === 0
  ) {
    throw new Error(
      "Critic 返回了问题列表，但没有一项能通过结构校验；已拒绝保存空问题报告。",
    );
  }
  const directiveIds = new Set<string>();
  const hasCanonicalDirectives = Array.isArray(parsedRecord.directives);
  const rawDirectives = hasCanonicalDirectives
    ? parsedRecord.directives as unknown[]
    : Array.isArray(parsedRecord.revisionInstructions)
      ? parsedRecord.revisionInstructions
      : [];
  const directives = rawDirectives.flatMap((raw: any, index: number) => {
      const kind = normalizeDirectiveKind(raw?.kind || raw?.action)
        || (!hasCanonicalDirectives && normalizeReviewText(raw) ? "replace" : "");
      const id = String(raw?.id || `directive-${index + 1}`).trim();
      const instruction = normalizeReviewText(raw);
      if (
        !id
        || directiveIds.has(id)
        || !kind
        || !instruction
      ) return [];
      directiveIds.add(id);
      const ref = String(raw?.ref || "").trim();
      const refs = Array.isArray(raw?.refs)
        ? raw.refs.map(asRecord)
        : [];
      const referencedCandidateId = refs
        .map((reference) => String(reference.candidateId || ""))
        .find((value) =>
          candidateIds.has(value) || candidateIds.has(rootCandidateId(value)));
      const referencedClipId = refs
        .map((reference) => String(reference.clipId || ""))
        .find((value) => clipIds.has(value));
      const referencedVideoId = refs
        .map((reference) => String(reference.videoId || ""))
        .find((value) => videoIds.has(value));
      const candidateId = String(raw?.candidateId || (
        candidateIds.has(ref) || candidateIds.has(rootCandidateId(ref)) ? ref : ""
      ) || referencedCandidateId || "");
      const clipId = String(
        raw?.clipId || (clipIds.has(ref) ? ref : "") || referencedClipId || "",
      );
      const videoId = String(
        raw?.videoId || (videoIds.has(ref) ? ref : "") || referencedVideoId || "",
      );
      return [{
        id,
        kind,
        issueIds: uniqueStrings(Array.isArray(raw?.issueIds) ? raw.issueIds : [])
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
  if (rawDirectives.length > 0 && directives.length === 0) {
    throw new Error(
      "Critic 返回了修改指令，但没有一项能通过结构校验；已拒绝保存空指令报告。",
    );
  }
  const rawVerdict = String(parsedRecord.verdict || "");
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
    strengths: uniqueStrings(Array.isArray(parsedRecord.strengths)
      ? parsedRecord.strengths
      : Array.isArray(parsedRecord.positives) ? parsedRecord.positives : [])
      .slice(0, 12),
    issues,
    directives,
    deterministicMetrics: input.metrics,
    generatedBy: criticIdentity,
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
