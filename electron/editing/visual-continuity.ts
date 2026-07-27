import type {
  VideoClipEventEvidence,
  VideoClipSubtitleEvidence,
} from "../../src/types";

export const DEFAULT_POST_SPEECH_VISUAL_TAIL_US = 1_000_000;
export const DEFAULT_MAX_POST_SPEECH_VISUAL_TAIL_US = 2_500_000;

export type PreservePostSpeechVisualTailOptions = {
  minimumTailUs?: number;
  maximumTailUs?: number;
};

function speechRanges(
  subtitleSegments: VideoClipSubtitleEvidence[],
): Array<{ startUs: number; endUs: number }> {
  return subtitleSegments
    .flatMap((segment) => segment.words?.length
      ? segment.words.map((word) => ({
          startUs: word.startUs,
          endUs: word.endUs,
        }))
      : [{
          startUs: segment.startUs,
          endUs: segment.endUs,
        }])
    .filter((range) =>
      Number.isSafeInteger(range.startUs)
      && Number.isSafeInteger(range.endUs)
      && range.endUs > range.startUs)
    .sort((left, right) =>
      left.startUs - right.startUs || left.endUs - right.endUs);
}

/**
 * Speech completion and visual completion are separate edit constraints.
 *
 * This keeps a short silent tail after the final utterance and, when possible,
 * lands on the end of the visual event that continues through that utterance.
 * A following utterance is never crossed merely to create visual padding.
 */
export function preservePostSpeechVisualTail(
  desiredEndUs: number,
  rangeEndUs: number,
  subtitleSegments: VideoClipSubtitleEvidence[],
  eventSegments: VideoClipEventEvidence[] = [],
  options: PreservePostSpeechVisualTailOptions = {},
): number {
  if (desiredEndUs >= rangeEndUs) return rangeEndUs;
  const minimumTailUs = Math.max(
    0,
    Math.round(options.minimumTailUs ?? DEFAULT_POST_SPEECH_VISUAL_TAIL_US),
  );
  const maximumTailUs = Math.max(
    minimumTailUs,
    Math.round(options.maximumTailUs ?? DEFAULT_MAX_POST_SPEECH_VISUAL_TAIL_US),
  );
  if (minimumTailUs === 0) return desiredEndUs;

  const ranges = speechRanges(subtitleSegments);
  const previousSpeech = ranges
    .filter((range) => range.endUs <= desiredEndUs)
    .at(-1);
  if (!previousSpeech) return desiredEndUs;

  const existingTailUs = desiredEndUs - previousSpeech.endUs;
  if (existingTailUs >= minimumTailUs) return desiredEndUs;

  const nextSpeech = ranges.find((range) =>
    range.startUs > previousSpeech.endUs);
  const minimumEndUs = Math.min(
    rangeEndUs,
    previousSpeech.endUs + minimumTailUs,
  );

  // A nearby next utterance means this is an intentional dialogue boundary,
  // not the silent visual tail after the speaker has finished.
  if (nextSpeech && nextSpeech.startUs <= minimumEndUs) {
    return desiredEndUs;
  }

  const maximumEndUs = Math.min(
    rangeEndUs,
    previousSpeech.endUs + maximumTailUs,
    nextSpeech?.startUs ?? Number.POSITIVE_INFINITY,
  );
  const continuingEventEnds = eventSegments
    .filter((event) =>
      // The event must already be in progress while the utterance ends.
      // An event that starts exactly at the cut is the next semantic beat,
      // not evidence that the previous picture is still continuing.
      event.startUs < previousSpeech.endUs
      && event.endUs > desiredEndUs)
    .map((event) => Math.min(event.endUs, maximumEndUs))
    .filter((eventEndUs) => eventEndUs >= minimumEndUs)
    .sort((left, right) => left - right);

  if (eventSegments.length > 0 && continuingEventEnds.length === 0) {
    return desiredEndUs;
  }

  return Math.max(
    desiredEndUs,
    continuingEventEnds[0] ?? Math.min(minimumEndUs, maximumEndUs),
  );
}
