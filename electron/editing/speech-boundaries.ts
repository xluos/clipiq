import type {
  SpeechBoundaryEvidence,
  SpeechBoundaryPoint,
  VideoClipSubtitleEvidence,
} from "../../src/types";

const DEFAULT_SILENCE_GAP_US = 280_000;
const DEFAULT_TAIL_PADDING_US = 220_000;
const STRONG_PUNCTUATION = /[。！？!?；;]$/u;

function validRange(value: { startUs: number; endUs: number }): boolean {
  return Number.isSafeInteger(value.startUs)
    && Number.isSafeInteger(value.endUs)
    && value.startUs >= 0
    && value.endUs > value.startUs;
}

function wordsIn(
  subtitleSegments: VideoClipSubtitleEvidence[],
): Array<NonNullable<VideoClipSubtitleEvidence["words"]>[number]> {
  return subtitleSegments
    .flatMap((segment) => segment.words || [])
    .filter(validRange)
    .sort((left, right) =>
      left.startUs - right.startUs
      || left.endUs - right.endUs
      || left.text.localeCompare(right.text));
}

export function classifySpeechBoundary(
  subtitleSegments: VideoClipSubtitleEvidence[],
  boundaryUs: number,
  silenceGapUs = DEFAULT_SILENCE_GAP_US,
): SpeechBoundaryPoint {
  const activeSegments = subtitleSegments.filter((segment) =>
    validRange(segment)
    && segment.startUs < boundaryUs
    && segment.endUs > boundaryUs);
  const words = wordsIn(subtitleSegments);
  const crossingWord = words.find((word) =>
    word.startUs < boundaryUs && word.endUs > boundaryUs);
  if (crossingWord) {
    return {
      status: "inside_word",
      boundaryUs,
      word: crossingWord.text,
      wordStartUs: crossingWord.startUs,
      wordEndUs: crossingWord.endUs,
    };
  }
  if (activeSegments.length === 0) {
    return { status: "safe", boundaryUs, reason: "silence" };
  }
  if (activeSegments.some((segment) => !(segment.words?.length))) {
    return { status: "inside_utterance", boundaryUs, reason: "segment_only" };
  }

  const previous = words.filter((word) => word.endUs <= boundaryUs).at(-1);
  const next = words.find((word) => word.startUs >= boundaryUs);
  if (!previous || !next) {
    return { status: "safe", boundaryUs, reason: "utterance_edge" };
  }
  if (STRONG_PUNCTUATION.test(previous.text.trim())) {
    return { status: "safe", boundaryUs, reason: "punctuation" };
  }
  if (next.startUs - previous.endUs >= silenceGapUs) {
    return { status: "safe", boundaryUs, reason: "pause" };
  }
  return { status: "inside_utterance", boundaryUs, reason: "continuous_speech" };
}

export function speechBoundaryEvidence(
  subtitleSegments: VideoClipSubtitleEvidence[],
  startUs: number,
  endUs: number,
): SpeechBoundaryEvidence {
  return {
    start: classifySpeechBoundary(subtitleSegments, startUs),
    end: classifySpeechBoundary(subtitleSegments, endUs),
  };
}

export function speechSafeCutBoundaries(
  subtitleSegments: VideoClipSubtitleEvidence[],
  rangeStartUs: number,
  rangeEndUs: number,
  options: {
    silenceGapUs?: number;
    tailPaddingUs?: number;
  } = {},
): number[] {
  const silenceGapUs = options.silenceGapUs ?? DEFAULT_SILENCE_GAP_US;
  const tailPaddingUs = options.tailPaddingUs ?? DEFAULT_TAIL_PADDING_US;
  const words = wordsIn(subtitleSegments);
  const values = new Set<number>([rangeStartUs, rangeEndUs]);

  for (const segment of subtitleSegments.filter(validRange)) {
    values.add(Math.max(rangeStartUs, segment.startUs));
    values.add(Math.min(rangeEndUs, segment.endUs));
  }
  for (const [index, word] of words.entries()) {
    const next = words[index + 1];
    const gapUs = next ? next.startUs - word.endUs : Number.POSITIVE_INFINITY;
    if (
      STRONG_PUNCTUATION.test(word.text.trim())
      || gapUs >= silenceGapUs
      || !next
    ) {
      const availableTailUs = Number.isFinite(gapUs)
        ? Math.max(0, Math.floor(gapUs / 2))
        : tailPaddingUs;
      values.add(Math.min(
        rangeEndUs,
        word.endUs + Math.min(tailPaddingUs, availableTailUs),
      ));
    }
  }

  return [...values]
    .filter((value) =>
      Number.isSafeInteger(value)
      && value >= rangeStartUs
      && value <= rangeEndUs
      && classifySpeechBoundary(subtitleSegments, value, silenceGapUs).status === "safe")
    .sort((left, right) => left - right);
}

export function snapSpeechBoundaryForward(
  subtitleSegments: VideoClipSubtitleEvidence[],
  desiredUs: number,
  rangeEndUs: number,
): number {
  if (desiredUs >= rangeEndUs) return rangeEndUs;
  if (classifySpeechBoundary(subtitleSegments, desiredUs).status === "safe") {
    return desiredUs;
  }
  return speechSafeCutBoundaries(
    subtitleSegments,
    Math.max(0, desiredUs),
    rangeEndUs,
  ).find((value) => value >= desiredUs) ?? rangeEndUs;
}
