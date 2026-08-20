import type {
  AnalysisNode,
  AnalysisReport,
  PersonAppearance,
  PersonClusterRef,
  ShotContext,
  ShotTranscriptSegment,
  UnderstoodShot,
  UnderstandingCapability,
  UnderstandingEvidence,
  UnderstandingLimitation,
  UnderstandingSourceFingerprint,
  VideoUnderstanding,
} from "../../src/types";

export type LegacyAnalysisUnderstandingInput = {
  analysisId: string;
  videoId: string;
  durationSec: number;
  sourceFingerprint: UnderstandingSourceFingerprint;
  report: Partial<AnalysisReport>;
  nodes?: AnalysisNode[];
  personAppearances?: PersonAppearance[];
  persons?: PersonClusterRef[];
  pipelineVersion?: string;
  generatedAt?: string;
};

function overlaps(
  a: { startSec: number; endSec: number },
  b: { startSec: number; endSec: number },
): boolean {
  return Math.min(a.endSec, b.endSec) > Math.max(a.startSec, b.startSec);
}

function transcriptSegment(
  segment: NonNullable<ShotContext["subtitleSegments"]>[number],
): ShotTranscriptSegment {
  return {
    startSec: segment.start,
    endSec: segment.end,
    text: segment.text,
    speakerId: segment.speakerId,
    words: segment.words?.map((word) => ({
      text: word.text,
      startSec: word.start,
      endSec: word.end,
      confidence: word.confidence,
      speakerId: word.speakerId,
    })),
  };
}

function keyframeRole(index: number, count: number): UnderstoodShot["keyframes"][number]["role"] {
  if (count <= 1) return "middle";
  if (index === 0) return "start";
  if (index === count - 1) return "end";
  return "middle";
}

function buildShot(
  input: LegacyAnalysisUnderstandingInput,
  understandingId: string,
  context: ShotContext,
  index: number,
): UnderstoodShot {
  const shotId = `${input.videoId}-shot-${index + 1}`;
  const frames = context.representativeFrames?.length
    ? context.representativeFrames
    : context.frames || [];
  const matchingNodes = (input.nodes || []).filter((node) => overlaps(node, context));
  const confidence = matchingNodes.length
    ? Math.max(...matchingNodes.map((node) => node.confidence || 0))
    : undefined;
  const segments = (context.subtitleSegments || [])
    .filter((segment) => segment.end > segment.start)
    .map(transcriptSegment);
  const evidence: UnderstandingEvidence[] = [];

  const keyframes = frames
    .filter((frame) => Boolean(frame.thumbnailUrl))
    .map((frame, frameIndex, allFrames) => {
      const evidenceId = `${understandingId}:shot:${index}:frame:${frameIndex}`;
      evidence.push({
        id: evidenceId,
        source: "legacy_analysis",
        artifactRef: frame.framePath || frame.thumbnailUrl,
        startSec: frame.midSec,
        endSec: frame.midSec,
      });
      return {
        timeSec: frame.midSec,
        thumbnailUrl: frame.thumbnailUrl!,
        role: keyframeRole(frameIndex, allFrames.length),
      };
    });

  const transcriptEvidenceIds = segments.map((segment, segmentIndex) => {
    const id = `${understandingId}:shot:${index}:transcript:${segmentIndex}`;
    evidence.push({
      id,
      source: "legacy_analysis",
      startSec: segment.startSec,
      endSec: segment.endSec,
    });
    return id;
  });

  const descriptionEvidenceId = context.shotDescription
    ? `${understandingId}:shot:${index}:description`
    : undefined;
  if (descriptionEvidenceId) {
    evidence.push({
      id: descriptionEvidenceId,
      source: "legacy_analysis",
      startSec: context.startSec,
      endSec: context.endSec,
      confidence,
    });
  }

  const personIds = [...new Set(
    (input.personAppearances || [])
      .filter((appearance) => appearance.personId && overlaps(appearance, context))
      .map((appearance) => appearance.personId!),
  )];
  const dialogue = segments.map((segment) => segment.text.trim()).filter(Boolean).join(" ");
  const caption = [
    context.shotDescription?.trim(),
    dialogue ? `对白：“${dialogue}”` : undefined,
  ].filter(Boolean).join("\n");

  return {
    id: shotId,
    videoId: input.videoId,
    understandingId,
    index,
    startSec: context.startSec,
    endSec: context.endSec,
    boundarySource: "fallback_partition",
    description: context.shotDescription || undefined,
    descriptionConfidence: confidence,
    keyframes,
    transcriptSegments: segments,
    fusedText: caption ? {
      caption,
      keywords: [],
      evidenceIds: [descriptionEvidenceId, ...transcriptEvidenceIds].filter(
        (id): id is string => Boolean(id),
      ),
    } : undefined,
    personIds,
    evidence,
  };
}

export function adaptLegacyAnalysisToUnderstanding(
  input: LegacyAnalysisUnderstandingInput,
): VideoUnderstanding {
  const understandingId = `legacy:${input.analysisId}`;
  const generatedAt = input.generatedAt || input.report.generatedAt || new Date().toISOString();
  const contexts = (input.report.shotContexts || [])
    .filter((context) => context.endSec > context.startSec)
    .sort((a, b) => a.startSec - b.startSec);
  const shots = contexts.map((context, index) => buildShot(input, understandingId, context, index));
  const completedCapabilities: UnderstandingCapability[] = ["media"];
  const limitations: UnderstandingLimitation[] = [];

  if (shots.length) completedCapabilities.push("shots");
  if (shots.length && shots.every((shot) => Boolean(shot.description))) {
    completedCapabilities.push("shot_descriptions");
  } else {
    limitations.push({
      capability: "shot_descriptions",
      code: "LEGACY_DESCRIPTION_INCOMPLETE",
      message: "历史分析未为所有镜头保存事实描述。",
    });
  }

  const transcriptSegments = shots.flatMap((shot) => shot.transcriptSegments);
  if (transcriptSegments.length || input.report.transcript) {
    completedCapabilities.push("transcript");
  }
  if (
    transcriptSegments.length
    && transcriptSegments.every((segment) => Boolean(segment.words?.length))
  ) {
    completedCapabilities.push("word_timing");
  }
  if (input.report.personAnalysis?.status === "completed") {
    completedCapabilities.push("persons");
  }
  if (input.report.speakerAnalysis?.status === "completed") {
    completedCapabilities.push("speakers");
  }
  limitations.push({
    capability: "shots",
    code: "LEGACY_BOUNDARY_PROVENANCE",
    message: "历史镜头未保存物理切点来源，已按 fallback 边界兼容读取。",
  });

  return {
    id: understandingId,
    videoId: input.videoId,
    schemaVersion: 1,
    pipelineVersion: input.pipelineVersion || input.report.pipelineVersion || "legacy-analysis-v1",
    sourceFingerprint: input.sourceFingerprint,
    status: shots.length ? "completed" : "partial",
    requestedLevel: "semantic",
    completedCapabilities,
    durationSec: input.durationSec,
    language: input.report.transcript?.language,
    summary: input.report.globalSummary || input.report.summary,
    shots,
    persons: input.persons || [],
    limitations,
    generatedAt,
    updatedAt: generatedAt,
  };
}
