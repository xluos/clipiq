import { createHash } from "node:crypto";
import type {
  EditPlan,
  UsefulCandidateAssessment,
  UsefulContentInventory,
  UsefulRetentionMetrics,
} from "../../src/types";
import type { VlogCandidate } from "./candidate-builder";

export const USEFUL_CONTENT_INVENTORY_SCHEMA = {
  type: "object",
  properties: {
    assessments: {
      type: "array",
      items: {
        type: "object",
        properties: {
          candidateId: { type: "string" },
          verdict: {
            type: "string",
            enum: ["essential", "useful", "filler", "reject"],
          },
          confidence: { type: "number" },
          usefulRangesUs: {
            type: "array",
            items: {
              type: "object",
              properties: {
                startUs: { type: "number" },
                endUs: { type: "number" },
              },
              required: ["startUs", "endUs"],
            },
          },
          duplicateOfCandidateId: { type: "string" },
          narrativeRole: { type: "string" },
          reasonCodes: {
            type: "array",
            items: { type: "string" },
          },
        },
        required: [
          "candidateId",
          "verdict",
          "confidence",
          "usefulRangesUs",
          "narrativeRole",
          "reasonCodes",
        ],
      },
    },
  },
  required: ["assessments"],
} as const;

type Range = { startUs: number; endUs: number };

function unionRanges(ranges: Range[]): Range[] {
  const sorted = ranges
    .filter((range) =>
      Number.isSafeInteger(range.startUs)
      && Number.isSafeInteger(range.endUs)
      && range.endUs > range.startUs)
    .sort((left, right) => left.startUs - right.startUs || left.endUs - right.endUs);
  const result: Range[] = [];
  for (const range of sorted) {
    const last = result[result.length - 1];
    if (!last || range.startUs > last.endUs) {
      result.push({ ...range });
    } else {
      last.endUs = Math.max(last.endUs, range.endUs);
    }
  }
  return result;
}

function rangesDurationUs(ranges: Range[]): number {
  return unionRanges(ranges).reduce(
    (total, range) => total + range.endUs - range.startUs,
    0,
  );
}

function intersectionDurationUs(left: Range[], right: Range[]): number {
  const a = unionRanges(left);
  const b = unionRanges(right);
  let i = 0;
  let j = 0;
  let total = 0;
  while (i < a.length && j < b.length) {
    total += Math.max(
      0,
      Math.min(a[i].endUs, b[j].endUs) - Math.max(a[i].startUs, b[j].startUs),
    );
    if (a[i].endUs <= b[j].endUs) i += 1;
    else j += 1;
  }
  return total;
}

function candidateText(candidate: VlogCandidate): string {
  const subtitles = candidate.subtitleSegments
    .map((segment) => segment.text)
    .filter(Boolean)
    .join(" ");
  return [
    `candidateId=${candidate.candidateId}`,
    `videoId=${candidate.videoId}`,
    `rangeUs=${candidate.startUs}-${candidate.endUs}`,
    `event=${candidate.description || "(无描述)"}`,
    `subtitles=${subtitles || "(无对白)"}`,
    `roles=${candidate.usageTags.join(",") || "(无)"}`,
    `evidence=${candidate.qualitySignals.join(",") || "(无)"}`,
  ].join(" | ");
}

export function buildUsefulContentCuratorPrompt(input: {
  goal: string;
  candidates: VlogCandidate[];
}): { systemText: string; userText: string } {
  return {
    systemText: [
      "你是独立的源素材内容裁判，只判断哪些真实片段对当前成片目标有用，不负责剪辑排序。",
      "逐个返回全部 candidateId，不得遗漏，不得生成候选集以外的 ID。",
      "essential 表示缺失会让故事难以理解；useful 表示能推进事件、人物、空间、情绪或结果；filler/reject 不进入有用内容分母。",
      "usefulRangesUs 必须位于该 candidate 的真实 rangeUs 内，只保留真正有信息或审美价值的子区间；filler/reject 返回空数组。",
      "开拍前确认设备、调整机位、等待同伴、重复开场、与主题无关的碎碎念，以及结束后的“好了”“就这样”“走吧”等收机话语，默认判为 filler；只有它们提供后文必需的新事实时才可保留。",
      "一句对白或一个动作只有在引入新信息、推进事件、形成明确反应或完成叙事闭环时才算 useful；口头填充、重复表达和没有结果的铺垫不算。",
      "同一 candidate 前后混有准备话语或收尾废话时，必须收紧 usefulRangesUs，只圈定正式内容，不得因为中间有用就保留整个范围。",
      "纯环境或过场画面只有在建立新空间、时间变化、行动转折或必要节奏时才算 useful；重复风景、抖动、遮挡和无新增信息的连续拍摄判为 filler/reject。",
      "只有内容近乎相同、任取其一不会损失新信息时才使用 duplicateOfCandidateId；相似但包含新动作、对白或结果的片段不能合并。",
      "duplicateOfCandidateId 只能指向本批更早出现的 candidateId。",
      "不要因为目标片长短而把有用内容改判为无用。不要按文件数量凑覆盖率。",
      "只返回合法 JSON，不要 Markdown，不要解释。",
    ].join("\n"),
    userText: [
      "# 成片目标",
      input.goal,
      "",
      "# 待判定候选",
      ...input.candidates.map(candidateText),
      "",
      "# 输出",
      '{"assessments":[{"candidateId":"真实ID","verdict":"essential|useful|filler|reject","confidence":0.9,"usefulRangesUs":[{"startUs":0,"endUs":1000000}],"duplicateOfCandidateId":"可选且只能指向更早ID","narrativeRole":"片段作用","reasonCodes":["推进事件"]}]}',
    ].join("\n"),
  };
}

export function parseUsefulContentInventory(
  parsed: unknown,
  candidates: VlogCandidate[],
  input: {
    goal: string;
    assessedAt: number;
    minimumConfidence?: number;
    evidenceBundleDigest?: string;
    mediaContentBindings?: Record<string, string>;
  },
): { inventory: UsefulContentInventory | null; errors: string[] } {
  const candidateById = new Map(
    candidates.map((candidate) => [candidate.candidateId, candidate]),
  );
  const rawAssessments = Array.isArray((parsed as any)?.assessments)
    ? (parsed as any).assessments
    : [];
  const errors: string[] = [];
  const seen = new Set<string>();
  const assessments: UsefulCandidateAssessment[] = [];
  const minimumConfidence = input.minimumConfidence ?? 0.55;
  for (const [index, raw] of rawAssessments.entries()) {
    const candidateId = String(raw?.candidateId || "").trim();
    const candidate = candidateById.get(candidateId);
    if (!candidate || seen.has(candidateId)) {
      errors.push(`assessments[${index}] candidateId 无效或重复: ${candidateId || "(空)"}`);
      continue;
    }
    const verdict = String(raw?.verdict || "") as UsefulCandidateAssessment["verdict"];
    const confidence = Number(raw?.confidence);
    if (
      !["essential", "useful", "filler", "reject"].includes(verdict)
      || !Number.isFinite(confidence)
      || confidence < 0
      || confidence > 1
    ) {
      errors.push(`assessments[${index}] verdict/confidence 无效: ${candidateId}`);
      continue;
    }
    const ranges = unionRanges(
      (Array.isArray(raw?.usefulRangesUs) ? raw.usefulRangesUs : [])
        .map((range: any) => ({
          startUs: Math.round(Number(range?.startUs)),
          endUs: Math.round(Number(range?.endUs)),
        }))
        .filter((range: Range) =>
          range.startUs >= candidate.startUs
          && range.endUs <= candidate.endUs
          && range.endUs > range.startUs),
    );
    const usefulVerdict = verdict === "essential" || verdict === "useful";
    if (usefulVerdict && confidence >= minimumConfidence && ranges.length === 0) {
      errors.push(`assessments[${index}] 有用候选缺少合法 usefulRangesUs: ${candidateId}`);
      continue;
    }
    const requestedDuplicateOfCandidateId = String(
      raw?.duplicateOfCandidateId || "",
    ).trim();
    // duplicateOfCandidateId 只是可选的去重提示。模型偶尔会把关系写成
    // “当前候选 → 本批稍后候选”；核心裁判字段仍然完整时，丢弃这条无效引用，
    // 不能连带丢掉整条 assessment 并把自动剪片硬失败。
    const duplicateOfCandidateId =
      requestedDuplicateOfCandidateId
      && seen.has(requestedDuplicateOfCandidateId)
        ? requestedDuplicateOfCandidateId
        : "";
    assessments.push({
      candidateId,
      videoId: candidate.videoId,
      verdict,
      confidence,
      usefulRangesUs: usefulVerdict && confidence >= minimumConfidence ? ranges : [],
      ...(duplicateOfCandidateId ? { duplicateOfCandidateId } : {}),
      narrativeRole: String(raw?.narrativeRole || "").trim().slice(0, 120),
      reasonCodes: (Array.isArray(raw?.reasonCodes) ? raw.reasonCodes : [])
        .map(String)
        .map((value: string) => value.trim())
        .filter(Boolean)
        .slice(0, 8),
    });
    seen.add(candidateId);
  }
  for (const candidate of candidates) {
    if (!seen.has(candidate.candidateId)) {
      errors.push(`内容裁判遗漏 candidateId: ${candidate.candidateId}`);
    }
  }
  if (errors.length > 0 || assessments.length !== candidates.length) {
    return { inventory: null, errors };
  }
  const evidenceBundleDigest = String(input.evidenceBundleDigest || "")
    .trim()
    .toLowerCase();
  if (
    evidenceBundleDigest
    && !/^[a-f0-9]{64}$/.test(evidenceBundleDigest)
  ) {
    return {
      inventory: null,
      errors: ["evidenceBundleDigest 必须是小写 SHA-256。"],
    };
  }
  const mediaContentBindings: Record<string, string> | undefined =
    input.mediaContentBindings
    ? Object.fromEntries(
      Object.entries(input.mediaContentBindings)
        .map(([videoId, sha256]) => [
          String(videoId).trim(),
          String(sha256).trim().toLowerCase(),
        ] as const)
        .sort(([left], [right]) => left.localeCompare(right)),
    )
    : undefined;
  if (
    mediaContentBindings
    && (
      Object.keys(mediaContentBindings).length === 0
      || Object.entries(mediaContentBindings).some(([videoId, sha256]) =>
        !videoId || !/^[a-f0-9]{64}$/.test(sha256))
    )
  ) {
    return {
      inventory: null,
      errors: ["mediaContentBindings 必须包含非空 videoId 与小写 SHA-256。"],
    };
  }
  const identity = {
    version: 1 as const,
    goal: input.goal,
    ...(evidenceBundleDigest ? { evidenceBundleDigest } : {}),
    ...(mediaContentBindings ? { mediaContentBindings } : {}),
    assessments,
  };
  return {
    inventory: {
      version: 1,
      digest: createHash("sha256")
        .update(JSON.stringify(identity))
        .digest("hex"),
      goal: input.goal,
      assessedAt: input.assessedAt,
      ...(evidenceBundleDigest ? { evidenceBundleDigest } : {}),
      ...(mediaContentBindings ? { mediaContentBindings } : {}),
      assessments,
    },
    errors: [],
  };
}

export function usefulCandidatesFromInventory(
  candidates: VlogCandidate[],
  inventory: UsefulContentInventory,
): VlogCandidate[] {
  const candidateById = new Map(
    candidates.map((candidate) => [candidate.candidateId, candidate]),
  );
  return inventory.assessments.flatMap((assessment) => {
    const candidate = candidateById.get(assessment.candidateId);
    if (!candidate || assessment.usefulRangesUs.length === 0) return [];
    return assessment.usefulRangesUs.map((range, index) => ({
      ...candidate,
      candidateId: `${candidate.candidateId}::useful-${index + 1}`,
      startUs: range.startUs,
      endUs: range.endUs,
      durationUs: range.endUs - range.startUs,
      description: assessment.narrativeRole
        ? `${candidate.description}；作用：${assessment.narrativeRole}`
        : candidate.description,
      qualityScore: Math.max(
        candidate.qualityScore,
        assessment.verdict === "essential" ? 0.95 : assessment.confidence,
      ),
      qualitySignals: [
        ...candidate.qualitySignals,
        `curator:${assessment.verdict}`,
        `inventory:${inventory.digest.slice(0, 12)}`,
      ],
    }));
  });
}

export function summarizeUsefulInventoryBySource(
  inventory: UsefulContentInventory,
  sourceVideoIds: string[],
): string[] {
  return sourceVideoIds.map((videoId, index) => {
    const assessments = inventory.assessments.filter(
      (assessment) => assessment.videoId === videoId,
    );
    const counts = {
      essential: assessments.filter((item) => item.verdict === "essential").length,
      useful: assessments.filter((item) => item.verdict === "useful").length,
      filler: assessments.filter((item) => item.verdict === "filler").length,
      reject: assessments.filter((item) => item.verdict === "reject").length,
    };
    const evidence = [...new Set(assessments.flatMap((assessment) => [
      assessment.narrativeRole,
      ...assessment.reasonCodes,
    ]).map((value) => value.trim()).filter(Boolean))].slice(0, 6);
    return [
      `${index + 1}. videoId=${videoId}`,
      `候选=${assessments.length}`,
      `essential=${counts.essential}`,
      `useful=${counts.useful}`,
      `filler=${counts.filler}`,
      `reject=${counts.reject}`,
      `内容依据=${evidence.join("；") || "没有生成候选，需据此说明素材不可用"}`,
    ].join(" | ");
  });
}

function rootCandidateId(candidateId: string): string {
  return candidateId.replace(/::useful-\d+$/, "");
}

export function calculateUsefulRetention(
  plan: EditPlan,
  inventory: UsefulContentInventory,
  minimumRecall = 0.8,
): UsefulRetentionMetrics {
  const useful = inventory.assessments.filter(
    (assessment) => assessment.usefulRangesUs.length > 0,
  );
  const rootById = new Map(useful.map((assessment) => [
    assessment.candidateId,
    assessment.duplicateOfCandidateId || assessment.candidateId,
  ]));
  const groups = new Map<string, UsefulCandidateAssessment[]>();
  for (const assessment of useful) {
    let root = rootById.get(assessment.candidateId)!;
    const guard = new Set<string>();
    while (rootById.has(root) && rootById.get(root) !== root && !guard.has(root)) {
      guard.add(root);
      root = rootById.get(root)!;
    }
    const list = groups.get(root) || [];
    list.push(assessment);
    groups.set(root, list);
  }
  const clips = plan.tracks.find((track) => track.kind === "video");
  const selectedByCandidate = new Map<string, Range[]>();
  let planVideoDurationUs = 0;
  if (clips?.kind === "video") {
    for (const clip of clips.items) {
      const candidateId = rootCandidateId(clip.candidateId);
      const list = selectedByCandidate.get(candidateId) || [];
      list.push({ startUs: clip.sourceInUs, endUs: clip.sourceOutUs });
      selectedByCandidate.set(candidateId, list);
      planVideoDurationUs += Math.round(
        (clip.sourceOutUs - clip.sourceInUs) / clip.speed,
      );
    }
  }
  let uniqueUsefulDurationUs = 0;
  let retainedUsefulDurationUs = 0;
  let duplicateExcessUs = 0;
  let coveredUnitCount = 0;
  for (const assessments of groups.values()) {
    const unitDurationUs = Math.max(
      ...assessments.map((assessment) => rangesDurationUs(assessment.usefulRangesUs)),
    );
    const coveredAcrossAlternativesUs = assessments.reduce(
      (total, assessment) => total + intersectionDurationUs(
        assessment.usefulRangesUs,
        selectedByCandidate.get(assessment.candidateId) || [],
      ),
      0,
    );
    uniqueUsefulDurationUs += unitDurationUs;
    retainedUsefulDurationUs += Math.min(unitDurationUs, coveredAcrossAlternativesUs);
    duplicateExcessUs += Math.max(0, coveredAcrossAlternativesUs - unitDurationUs);
    if (coveredAcrossAlternativesUs > 0) coveredUnitCount += 1;
  }
  const usefulContentRecall = uniqueUsefulDurationUs > 0
    ? retainedUsefulDurationUs / uniqueUsefulDurationUs
    : 1;
  const selectedUsefulUs = [...selectedByCandidate.entries()].reduce(
    (total, [candidateId, selected]) => {
      const assessment = useful.find((item) => item.candidateId === candidateId);
      return total + (assessment
        ? intersectionDurationUs(assessment.usefulRangesUs, selected)
        : 0);
    },
    0,
  );
  const requiredUsefulDurationUs = Math.ceil(uniqueUsefulDurationUs * minimumRecall);
  return {
    inventoryDigest: inventory.digest,
    minimumRecall,
    uniqueUsefulDurationUs,
    retainedUsefulDurationUs,
    usefulContentRecall,
    usefulUnitCount: groups.size,
    coveredUsefulUnitCount: coveredUnitCount,
    usefulCountRecall: groups.size > 0 ? coveredUnitCount / groups.size : 1,
    planVideoDurationUs,
    wasteRatio: planVideoDurationUs > 0
      ? Math.max(0, planVideoDurationUs - selectedUsefulUs) / planVideoDurationUs
      : 0,
    duplicateWasteRatio: planVideoDurationUs > 0
      ? duplicateExcessUs / planVideoDurationUs
      : 0,
    requiredUsefulDurationUs,
    feasibleAtTargetDuration: plan.targetDurationUs >= requiredUsefulDurationUs,
    passed: usefulContentRecall >= minimumRecall,
  };
}
