import type {
  OnScreenTextSegment,
  PersonAppearance,
  ShotTranscriptSegment,
  UnderstoodShot,
  UnderstandingEvidence,
} from "../../src/types";

export type TranscriptEvidenceSegment = ShotTranscriptSegment & {
  id?: string;
  confidence?: number;
};

function validRange(value: { startSec: number; endSec: number }): boolean {
  return Number.isFinite(value.startSec)
    && Number.isFinite(value.endSec)
    && value.endSec > value.startSec;
}

function overlaps(
  left: { startSec: number; endSec: number },
  right: { startSec: number; endSec: number },
): boolean {
  return Math.min(left.endSec, right.endSec) > Math.max(left.startSec, right.startSec);
}

function uniqueEvidence(evidence: UnderstandingEvidence[]): UnderstandingEvidence[] {
  return [...new Map(evidence.map((item) => [item.id, item])).values()];
}

export function alignEvidenceToShots(input: {
  understandingId: string;
  shots: UnderstoodShot[];
  transcriptSegments?: TranscriptEvidenceSegment[];
  onScreenTextSegments?: OnScreenTextSegment[];
  personAppearances?: PersonAppearance[];
}): UnderstoodShot[] {
  const transcripts = (input.transcriptSegments || []).filter(validRange);
  const onScreenTexts = (input.onScreenTextSegments || []).filter(validRange);
  const appearances = (input.personAppearances || []).filter(validRange);

  return input.shots.map((shot) => {
    const transcriptSegments = transcripts.filter((segment) => overlaps(shot, segment));
    const onScreenTextSegments = onScreenTexts.filter((segment) => overlaps(shot, segment));
    const shotAppearances = appearances.filter((appearance) => overlaps(shot, appearance));
    const transcriptEvidence = transcriptSegments.map((segment, index) => ({
      id: segment.id || `${input.understandingId}:transcript:${segment.startSec}:${index}`,
      source: "whisper" as const,
      startSec: segment.startSec,
      endSec: segment.endSec,
      confidence: segment.confidence,
    }));
    const personEvidence = shotAppearances.map((appearance) => ({
      id: `${input.understandingId}:appearance:${appearance.id}`,
      source: appearance.source === "manual" ? "manual" as const : "yunet" as const,
      startSec: appearance.startSec,
      endSec: appearance.endSec,
      confidence: appearance.identityConfidence ?? appearance.confidence,
    }));
    const descriptionEvidenceIds = shot.evidence
      .filter((evidence) => evidence.source === "vision_model" || evidence.source === "legacy_analysis")
      .map((evidence) => evidence.id);
    const dialogue = transcriptSegments
      .map((segment) => segment.text.trim())
      .filter(Boolean)
      .join(" ");
    const onScreenText = onScreenTextSegments
      .map((segment) => segment.text.trim())
      .filter(Boolean)
      .join(" / ");
    const caption = [
      shot.description?.trim(),
      dialogue ? `对白：“${dialogue}”` : undefined,
      onScreenText ? `画面文字：“${onScreenText}”` : undefined,
    ].filter(Boolean).join("\n");
    const evidenceIds = [
      ...descriptionEvidenceIds,
      ...transcriptEvidence.map((evidence) => evidence.id),
      ...onScreenTextSegments.map((segment) => segment.evidenceId),
      ...personEvidence.map((evidence) => evidence.id),
    ];

    return {
      ...shot,
      transcriptSegments,
      onScreenTextSegments: onScreenTextSegments.length ? onScreenTextSegments : undefined,
      personIds: [...new Set(shotAppearances.map((appearance) => appearance.personId).filter(
        (personId): personId is string => Boolean(personId),
      ))],
      fusedText: caption ? {
        caption,
        keywords: [],
        evidenceIds: [...new Set(evidenceIds)],
      } : undefined,
      evidence: uniqueEvidence([
        ...shot.evidence,
        ...transcriptEvidence,
        ...personEvidence,
      ]),
    };
  });
}

export function fusedTextHasCompleteEvidence(shot: UnderstoodShot): boolean {
  if (!shot.fusedText) return true;
  const available = new Set([
    ...shot.evidence.map((evidence) => evidence.id),
    ...(shot.onScreenTextSegments || []).map((segment) => segment.evidenceId),
  ]);
  return shot.fusedText.evidenceIds.length > 0
    && shot.fusedText.evidenceIds.every((evidenceId) => available.has(evidenceId));
}
