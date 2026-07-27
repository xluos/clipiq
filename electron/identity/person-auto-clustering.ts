import type { Person } from "../../src/types";
import type { PersonAppearanceEvidence } from "../repositories/identity-repository";
import { cosineSimilarity, type PersonMatchPolicy } from "./person-clusterer";

// Library-wide clustering is stricter than forward assignment. Reciprocal
// nearest-neighbor agreement replaces the forward match margin because a
// fragmented identity can legitimately occupy several of the closest slots.
export const SFACE_AUTO_CLUSTER_POLICY: PersonMatchPolicy = {
  minimumQuality: 0.5,
  autoMergeThreshold: 0.7,
  minimumMargin: 0,
};

export type AutomaticPersonMerge = {
  sourcePersonId: string;
  targetPersonId: string;
  similarity: number;
  sourceRunnerUpSimilarity?: number;
  targetRunnerUpSimilarity?: number;
};

type PersonExemplar = {
  personId: string;
  videoId: string;
  trackId: string;
  embeddingModel: string;
  embedding: number[];
  intervals: Array<{ startSec: number; endSec: number }>;
};

function normalizedAverage(vectors: number[][]): number[] | undefined {
  const dimension = vectors[0]?.length;
  if (!dimension || vectors.some((vector) => vector.length !== dimension)) return undefined;
  const sum = Array.from({ length: dimension }, (_, index) =>
    vectors.reduce((total, vector) => total + vector[index], 0));
  const norm = Math.sqrt(sum.reduce((total, value) => total + value * value, 0));
  if (!Number.isFinite(norm) || norm <= 0) return undefined;
  return sum.map((value) => value / norm);
}

function buildExemplars(
  appearances: PersonAppearanceEvidence[],
  activePersonIds: Set<string>,
  minimumQuality: number,
): PersonExemplar[] {
  const groups = new Map<string, {
    personId: string;
    videoId: string;
    trackId: string;
    embeddingModel: string;
    vectors: number[][];
    intervals: Array<{ startSec: number; endSec: number }>;
  }>();
  for (const appearance of appearances) {
    if (
      !appearance.personId
      || !activePersonIds.has(appearance.personId)
      || !appearance.embeddingModel
      || !appearance.embedding?.length
      || (appearance.embeddingQuality ?? 0) < minimumQuality
    ) {
      continue;
    }
    const key = [
      appearance.personId,
      appearance.embeddingModel,
      appearance.videoId,
      appearance.trackId,
    ].join("\0");
    const group = groups.get(key) || {
      personId: appearance.personId,
      videoId: appearance.videoId,
      trackId: appearance.trackId,
      embeddingModel: appearance.embeddingModel,
      vectors: [],
      intervals: [],
    };
    group.vectors.push(appearance.embedding);
    group.intervals.push({
      startSec: appearance.startSec,
      endSec: appearance.endSec,
    });
    groups.set(key, group);
  }
  return [...groups.values()].flatMap((group) => {
    const embedding = normalizedAverage(group.vectors);
    return embedding
      ? [{
        personId: group.personId,
        videoId: group.videoId,
        trackId: group.trackId,
        embeddingModel: group.embeddingModel,
        embedding,
        intervals: group.intervals,
      }]
      : [];
  });
}

function pairKey(leftPersonId: string, rightPersonId: string): string {
  return [leftPersonId, rightPersonId].sort().join("\0");
}

function exemplarsCooccur(left: PersonExemplar, right: PersonExemplar): boolean {
  if (left.videoId !== right.videoId || left.trackId === right.trackId) return false;
  return left.intervals.some((leftInterval) =>
    right.intervals.some((rightInterval) =>
      Math.min(leftInterval.endSec, rightInterval.endSec)
        > Math.max(leftInterval.startSec, rightInterval.startSec)));
}

function supportedPairScore(
  left: PersonExemplar[],
  right: PersonExemplar[],
  allowSingleExemplarMatch: boolean,
): number | undefined {
  if (
    left.some((leftExemplar) =>
      right.some((rightExemplar) =>
        exemplarsCooccur(leftExemplar, rightExemplar)))
  ) {
    return undefined;
  }
  const compatibleSimilarity = (source: PersonExemplar, target: PersonExemplar) => {
    if (source.embeddingModel !== target.embeddingModel) return undefined;
    return cosineSimilarity(source.embedding, target.embedding) ?? undefined;
  };
  const allScores = left.flatMap((leftExemplar) =>
    right.flatMap((rightExemplar) => {
      const similarity = compatibleSimilarity(leftExemplar, rightExemplar);
      return similarity == null ? [] : [similarity];
    }));
  if (allScores.length === 0) return undefined;
  if (allowSingleExemplarMatch || Math.min(left.length, right.length) === 1) {
    return Math.max(...allScores);
  }

  // Two automatic groups need reciprocal support from more than one prototype.
  // This prevents a single blurred or look-alike exemplar from joining otherwise
  // unrelated groups while retaining singleton-fragment recovery.
  const rankedPairs = left.flatMap((leftExemplar, leftIndex) =>
    right.flatMap((rightExemplar, rightIndex) => {
      const similarity = compatibleSimilarity(leftExemplar, rightExemplar);
      return similarity == null
        ? []
        : [{ leftIndex, rightIndex, similarity }];
    }))
    .sort((leftPair, rightPair) =>
      rightPair.similarity - leftPair.similarity
      || leftPair.leftIndex - rightPair.leftIndex
      || leftPair.rightIndex - rightPair.rightIndex);
  const usedLeft = new Set<number>();
  const usedRight = new Set<number>();
  const independentScores: number[] = [];
  for (const pair of rankedPairs) {
    if (usedLeft.has(pair.leftIndex) || usedRight.has(pair.rightIndex)) continue;
    usedLeft.add(pair.leftIndex);
    usedRight.add(pair.rightIndex);
    independentScores.push(pair.similarity);
    if (independentScores.length === 2) break;
  }
  return independentScores[1];
}

/**
 * Finds conservative, disjoint automatic merges from the complete person library.
 *
 * Each track is kept as a separate exemplar. A person therefore matches when any
 * good face in the target group matches, instead of requiring a single averaged
 * face to represent every pose and lighting condition.
 */
export function planAutomaticPersonMerges(input: {
  people: Person[];
  appearances: PersonAppearanceEvidence[];
  differentPersonPairs: Array<{ leftPersonId: string; rightPersonId: string }>;
  policy: PersonMatchPolicy;
  mergeableSourcePersonIds?: string[];
}): AutomaticPersonMerge[] {
  const activePeople = input.people.filter((person) => person.status !== "merged");
  const activePersonIds = new Set(activePeople.map((person) => person.id));
  const peopleById = new Map(activePeople.map((person) => [person.id, person]));
  const mergeableSources = input.mergeableSourcePersonIds
    ? new Set(input.mergeableSourcePersonIds)
    : undefined;
  const exemplars = buildExemplars(
    input.appearances,
    activePersonIds,
    input.policy.minimumQuality,
  );
  const exemplarGroups = new Map<string, PersonExemplar[]>();
  for (const exemplar of exemplars) {
    const group = exemplarGroups.get(exemplar.personId) || [];
    group.push(exemplar);
    exemplarGroups.set(exemplar.personId, group);
  }
  const blockedPairs = new Set(input.differentPersonPairs.map((pair) =>
    pairKey(pair.leftPersonId, pair.rightPersonId)));
  const scores = new Map<string, number>();
  for (let leftIndex = 0; leftIndex < activePeople.length; leftIndex += 1) {
    const left = activePeople[leftIndex];
    const leftExemplars = exemplarGroups.get(left.id) || [];
    for (let rightIndex = leftIndex + 1; rightIndex < activePeople.length; rightIndex += 1) {
      const right = activePeople[rightIndex];
      if (
        blockedPairs.has(pairKey(left.id, right.id))
        || (left.status === "confirmed" && right.status === "confirmed")
      ) {
        continue;
      }
      const rightExemplars = exemplarGroups.get(right.id) || [];
      const score = supportedPairScore(
        leftExemplars,
        rightExemplars,
        left.status === "confirmed" || right.status === "confirmed",
      );
      if (score != null) scores.set(pairKey(left.id, right.id), score);
    }
  }

  const nearest = new Map<string, {
    personId: string;
    similarity: number;
    runnerUpSimilarity?: number;
  }>();
  for (const person of activePeople) {
    const ranked = activePeople
      .filter((candidate) => candidate.id !== person.id)
      .flatMap((candidate) => {
        const similarity = scores.get(pairKey(person.id, candidate.id));
        return similarity == null ? [] : [{ personId: candidate.id, similarity }];
      })
      .sort((left, right) =>
        right.similarity - left.similarity
        || left.personId.localeCompare(right.personId));
    if (ranked[0]) {
      nearest.set(person.id, {
        ...ranked[0],
        ...(ranked[1] ? { runnerUpSimilarity: ranked[1].similarity } : {}),
      });
    }
  }

  const used = new Set<string>();
  const merges: AutomaticPersonMerge[] = [];
  for (const person of activePeople) {
    if (used.has(person.id)) continue;
    const match = nearest.get(person.id);
    if (!match || used.has(match.personId)) continue;
    const reciprocal = nearest.get(match.personId);
    if (
      !reciprocal
      || reciprocal.personId !== person.id
      || match.similarity < input.policy.autoMergeThreshold
      || reciprocal.similarity < input.policy.autoMergeThreshold
      || (
        match.runnerUpSimilarity != null
        && match.similarity - match.runnerUpSimilarity < input.policy.minimumMargin
      )
      || (
        reciprocal.runnerUpSimilarity != null
        && reciprocal.similarity - reciprocal.runnerUpSimilarity
          < input.policy.minimumMargin
      )
    ) {
      continue;
    }
    const other = peopleById.get(match.personId)!;
    const personMergeable = mergeableSources?.has(person.id) ?? true;
    const otherMergeable = mergeableSources?.has(other.id) ?? true;
    if (!personMergeable && !otherMergeable) continue;
    const personCount = exemplarGroups.get(person.id)?.length || 0;
    const otherCount = exemplarGroups.get(other.id)?.length || 0;
    const target = personMergeable !== otherMergeable
      ? personMergeable
        ? other
        : person
      : person.status === "confirmed"
      ? person
      : other.status === "confirmed"
        ? other
        : personCount > otherCount
          ? person
          : otherCount > personCount
            ? other
            : person.id.localeCompare(other.id) <= 0
              ? person
              : other;
    const source = target.id === person.id ? other : person;
    merges.push({
      sourcePersonId: source.id,
      targetPersonId: target.id,
      similarity: match.similarity,
      ...(source.id === person.id
        ? { sourceRunnerUpSimilarity: match.runnerUpSimilarity }
        : { sourceRunnerUpSimilarity: reciprocal.runnerUpSimilarity }),
      ...(target.id === person.id
        ? { targetRunnerUpSimilarity: match.runnerUpSimilarity }
        : { targetRunnerUpSimilarity: reciprocal.runnerUpSimilarity }),
    });
    used.add(source.id);
    used.add(target.id);
  }
  return merges;
}
