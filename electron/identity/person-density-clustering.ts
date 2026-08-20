import { createHash } from "node:crypto";
import type { Person } from "../../src/types";
import type { PersonAppearanceEvidence } from "../repositories/identity-repository";
import { cosineSimilarity } from "./person-clusterer";

export type PersonDensityClusterPolicy = {
  minimumQuality: number;
  neighborThreshold: number;
  minimumCoreObservations: number;
  minimumClusterSimilarity: number;
  materializeSingletons: boolean;
};

export const SFACE_DENSITY_CLUSTER_POLICY: PersonDensityClusterPolicy = {
  minimumQuality: 0.5,
  neighborThreshold: 0.7,
  minimumCoreObservations: 3,
  minimumClusterSimilarity: 0.5,
  materializeSingletons: true,
};

export type AutomaticPersonCluster = {
  person: Person;
  appearanceIds: string[];
  observationCount: number;
  minimumSimilarity: number;
};

type TrackObservation = {
  key: string;
  videoId: string;
  trackId: string;
  embeddingModel: string;
  embedding: number[];
  quality: number;
  appearanceIds: string[];
  intervals: Array<{ startSec: number; endSec: number }>;
  representativeThumbnailUrl?: string;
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

function buildTrackObservations(
  appearances: PersonAppearanceEvidence[],
  minimumQuality: number,
): TrackObservation[] {
  const groups = new Map<string, PersonAppearanceEvidence[]>();
  for (const appearance of appearances) {
    if (
      appearance.personId
      || appearance.manualLocked
      || !appearance.embeddingModel
      || !appearance.embedding?.length
      || (appearance.embeddingQuality ?? 0) < minimumQuality
    ) {
      continue;
    }
    const key = [
      appearance.embeddingModel,
      appearance.videoId,
      appearance.trackId,
    ].join("\0");
    const group = groups.get(key) || [];
    group.push(appearance);
    groups.set(key, group);
  }

  return [...groups.entries()].flatMap(([key, group]) => {
    const embedding = normalizedAverage(
      group
        .map((appearance) => appearance.embedding)
        .filter((vector): vector is number[] => Boolean(vector?.length)),
    );
    if (!embedding) return [];
    return [{
      key,
      videoId: group[0].videoId,
      trackId: group[0].trackId,
      embeddingModel: group[0].embeddingModel!,
      embedding,
      quality: group.reduce(
        (sum, appearance) => sum + (appearance.embeddingQuality ?? 0),
        0,
      ) / group.length,
      appearanceIds: group.map((appearance) => appearance.id),
      intervals: group.map((appearance) => ({
        startSec: appearance.startSec,
        endSec: appearance.endSec,
      })),
      representativeThumbnailUrl: group.find(
        (appearance) => appearance.thumbnailUrl,
      )?.thumbnailUrl,
    }];
  }).sort((left, right) => left.key.localeCompare(right.key));
}

export function observationsCooccur(
  left: Pick<TrackObservation, "videoId" | "trackId" | "intervals">,
  right: Pick<TrackObservation, "videoId" | "trackId" | "intervals">,
): boolean {
  if (left.videoId !== right.videoId || left.trackId === right.trackId) return false;
  return left.intervals.some((leftInterval) =>
    right.intervals.some((rightInterval) =>
      Math.min(leftInterval.endSec, rightInterval.endSec)
        > Math.max(leftInterval.startSec, rightInterval.startSec)));
}

function stableAutomaticPersonId(observation: TrackObservation): string {
  const digest = createHash("sha256")
    .update(`${observation.embeddingModel}\0${observation.videoId}\0${observation.trackId}`)
    .digest("hex")
    .slice(0, 20);
  return `person-auto-${digest}`;
}

/**
 * Conservative DBSCAN-style core clustering for currently unassigned tracks.
 *
 * Border observations never extend a cluster. A candidate component is rejected
 * wholesale if it contains simultaneous faces or if any pair falls outside the
 * cluster-radius floor, preventing density chains from joining two identities.
 */
export function planUnassignedPersonClusters(input: {
  appearances: PersonAppearanceEvidence[];
  people: Person[];
  policy?: PersonDensityClusterPolicy;
}): AutomaticPersonCluster[] {
  const policy = input.policy || SFACE_DENSITY_CLUSTER_POLICY;
  const observations = buildTrackObservations(
    input.appearances,
    policy.minimumQuality,
  );
  const unavailablePersonIds = new Set(
    input.people
      .filter((person) => person.status !== "auto")
      .map((person) => person.id),
  );
  const plannedPersonIds = new Set<string>();
  const similarities = new Map<string, number>();
  const similarityKey = (leftIndex: number, rightIndex: number) =>
    leftIndex < rightIndex
      ? `${leftIndex}\0${rightIndex}`
      : `${rightIndex}\0${leftIndex}`;
  const similarityAt = (leftIndex: number, rightIndex: number): number => {
    if (leftIndex === rightIndex) return 1;
    return similarities.get(similarityKey(leftIndex, rightIndex)) ?? -1;
  };

  for (let leftIndex = 0; leftIndex < observations.length; leftIndex += 1) {
    for (
      let rightIndex = leftIndex + 1;
      rightIndex < observations.length;
      rightIndex += 1
    ) {
      const left = observations[leftIndex];
      const right = observations[rightIndex];
      if (
        left.embeddingModel !== right.embeddingModel
        || observationsCooccur(left, right)
      ) {
        continue;
      }
      const similarity = cosineSimilarity(left.embedding, right.embedding);
      if (similarity != null) {
        similarities.set(similarityKey(leftIndex, rightIndex), similarity);
      }
    }
  }

  const neighbors = observations.map((_observation, index) =>
    observations
      .map((_candidate, candidateIndex) => candidateIndex)
      .filter((candidateIndex) =>
        similarityAt(index, candidateIndex) >= policy.neighborThreshold));
  const coreIndexes = new Set(
    neighbors
      .map((items, index) => ({ items, index }))
      .filter(({ items }) => items.length >= policy.minimumCoreObservations)
      .map(({ index }) => index),
  );
  const visitedCoreIndexes = new Set<number>();
  const usedObservationIndexes = new Set<number>();
  const clusters: AutomaticPersonCluster[] = [];

  for (const seedIndex of [...coreIndexes].sort((left, right) => left - right)) {
    if (visitedCoreIndexes.has(seedIndex)) continue;
    const component = new Set<number>();
    const queue = [seedIndex];
    visitedCoreIndexes.add(seedIndex);
    while (queue.length > 0) {
      const coreIndex = queue.shift()!;
      for (const neighborIndex of neighbors[coreIndex]) {
        component.add(neighborIndex);
        if (
          coreIndexes.has(neighborIndex)
          && !visitedCoreIndexes.has(neighborIndex)
        ) {
          visitedCoreIndexes.add(neighborIndex);
          queue.push(neighborIndex);
        }
      }
    }
    const indexes = [...component]
      .filter((index) => !usedObservationIndexes.has(index))
      .sort((left, right) => left - right);
    if (indexes.length < policy.minimumCoreObservations) continue;

    let minimumSimilarity = 1;
    let safe = true;
    for (let leftOffset = 0; leftOffset < indexes.length; leftOffset += 1) {
      for (
        let rightOffset = leftOffset + 1;
        rightOffset < indexes.length;
        rightOffset += 1
      ) {
        const leftIndex = indexes[leftOffset];
        const rightIndex = indexes[rightOffset];
        if (observationsCooccur(observations[leftIndex], observations[rightIndex])) {
          safe = false;
          break;
        }
        const similarity = similarityAt(leftIndex, rightIndex);
        minimumSimilarity = Math.min(minimumSimilarity, similarity);
        if (similarity < policy.minimumClusterSimilarity) {
          safe = false;
          break;
        }
      }
      if (!safe) break;
    }
    if (!safe) continue;

    const seed = indexes
      .map((index) => observations[index])
      .sort((left, right) => left.key.localeCompare(right.key))[0];
    const personId = stableAutomaticPersonId(seed);
    if (
      unavailablePersonIds.has(personId)
      || plannedPersonIds.has(personId)
    ) {
      continue;
    }
    const clusterObservations = indexes.map((index) => observations[index]);
    clusters.push({
      person: {
        id: personId,
        representativeThumbnailUrl: clusterObservations.find(
          (observation) => observation.representativeThumbnailUrl,
        )?.representativeThumbnailUrl,
        status: "auto",
      },
      appearanceIds: clusterObservations.flatMap(
        (observation) => observation.appearanceIds,
      ),
      observationCount: clusterObservations.length,
      minimumSimilarity,
    });
    indexes.forEach((index) => usedObservationIndexes.add(index));
    plannedPersonIds.add(personId);
  }
  if (policy.materializeSingletons) {
    for (let index = 0; index < observations.length; index += 1) {
      if (usedObservationIndexes.has(index)) continue;
      const observation = observations[index];
      const personId = stableAutomaticPersonId(observation);
      if (unavailablePersonIds.has(personId) || plannedPersonIds.has(personId)) continue;
      clusters.push({
        person: {
          id: personId,
          representativeThumbnailUrl: observation.representativeThumbnailUrl,
          status: "auto",
        },
        appearanceIds: observation.appearanceIds,
        observationCount: 1,
        minimumSimilarity: 1,
      });
      plannedPersonIds.add(personId);
    }
  }
  return clusters;
}
