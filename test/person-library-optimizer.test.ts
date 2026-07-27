import { describe, expect, it } from "vitest";
import {
  optimizePersonLibrary,
  planWeakAutomaticPersonDemotions,
  type PersonLibraryOptimizationRepository,
} from "../electron/identity/person-library-optimizer";
import type { PersonAppearanceEvidence } from "../electron/repositories/identity-repository";
import type { Person } from "../src/types";

function appearance(
  id: string,
  videoId: string,
  personId?: string,
): PersonAppearanceEvidence {
  return {
    id,
    personId,
    videoId,
    trackId: `track-${id}`,
    startSec: 0,
    endSec: 1,
    confidence: 0.9,
    source: "face_track",
    embeddingModel: "face-v1",
    embeddingQuality: 0.9,
    embedding: [1, 0],
  };
}

function fixture(includeWeakLegacyPerson = false) {
  let people: Person[] = [
    { id: "person-known", status: "confirmed" },
    ...(includeWeakLegacyPerson
      ? [{ id: "person-legacy-weak", status: "auto" as const }]
      : []),
  ];
  let appearances = [
    appearance("known", "video-known", "person-known"),
    appearance("a", "video-a"),
    appearance("b", "video-b"),
    appearance("c", "video-c"),
    ...(includeWeakLegacyPerson
      ? [{
        ...appearance("legacy", "video-legacy", "person-legacy-weak"),
        embedding: [0, 1],
      }]
      : []),
  ];
  const repository: PersonLibraryOptimizationRepository = {
    listPeople: () => people.map((person) => ({ ...person })),
    listAppearanceEvidence: () =>
      appearances.map((item) => ({ ...item, embedding: [...(item.embedding || [])] })),
    listDifferentPersonPairs: () => [],
    listSpeakerTracks: () => [],
    materializeAutomaticPersonClusters: (clusters) => {
      for (const cluster of clusters) {
        if (!people.some((person) => person.id === cluster.person.id)) {
          people.push(cluster.person);
        }
        appearances = appearances.map((item) =>
          cluster.appearanceIds.includes(item.id)
            ? { ...item, personId: cluster.person.id }
            : item);
      }
      return {
        personCount: clusters.length,
        appearanceCount: clusters.flatMap((cluster) => cluster.appearanceIds).length,
      };
    },
    mergePeopleAutomatically: (merges) => {
      for (const merge of merges) {
        appearances = appearances.map((item) =>
          item.personId === merge.sourcePersonId
            ? { ...item, personId: merge.targetPersonId }
            : item);
        people = people.map((person) =>
          person.id === merge.sourcePersonId
            ? {
              ...person,
              status: "merged",
              mergedIntoPersonId: merge.targetPersonId,
            }
            : person);
      }
      return merges.length;
    },
    demoteWeakAutomaticPeople: (candidates) => {
      const candidateIds = new Set(candidates.map((candidate) => candidate.personId));
      appearances = appearances.map((item) =>
        item.personId && candidateIds.has(item.personId)
          ? { ...item, personId: undefined, identityConfidence: undefined }
          : item);
      return {
        personCount: candidates.length,
        appearanceCount: candidates.flatMap(
          (candidate) => candidate.appearanceIds,
        ).length,
      };
    },
  };
  return { repository, people: () => people, appearances: () => appearances };
}

describe("人物库整理", () => {
  it("默认只预演，确认后才创建密度分组并合并到已确认人物", () => {
    const state = fixture();
    const preview = optimizePersonLibrary(state.repository);
    expect(preview).toMatchObject({
      activePersonCountBefore: 1,
      unassignedAppearanceCountBefore: 3,
      plannedClusterCount: 1,
      clusteredAppearanceCount: 3,
      plannedDemotionCount: 0,
      plannedMergeCount: 1,
      estimatedActivePersonCountAfter: 1,
      appliedClusterCount: 0,
      appliedDemotionCount: 0,
      appliedMergeCount: 0,
    });
    expect(state.people()).toHaveLength(1);
    expect(state.appearances().filter((item) => item.personId)).toHaveLength(1);

    const applied = optimizePersonLibrary(state.repository, true);
    expect(applied.appliedClusterCount).toBe(1);
    expect(applied.appliedMergeCount).toBe(1);
    expect(state.appearances().every(
      (item) => item.personId === "person-known",
    )).toBe(true);
  });

  it("把没有保护证据的历史单轨自动人物降回候选池", () => {
    const state = fixture(true);
    const preview = optimizePersonLibrary(state.repository);
    expect(preview).toMatchObject({
      activePersonCountBefore: 2,
      plannedDemotionCount: 1,
      demotedAppearanceCount: 1,
      estimatedActivePersonCountAfter: 1,
    });
    expect(state.appearances().find(
      (item) => item.id === "legacy",
    )?.personId).toBe("person-legacy-weak");

    const applied = optimizePersonLibrary(state.repository, true);
    expect(applied.appliedDemotionCount).toBe(1);
    expect(state.appearances().find(
      (item) => item.id === "legacy",
    )?.personId).toBeUndefined();
  });

  it("人工锁、说话人关联和拆分约束都会保护弱人物", () => {
    const weak = { id: "person-weak", status: "auto" as const };
    const weakAppearance = {
      ...appearance("weak", "video-weak", weak.id),
      manualLocked: true,
    };
    expect(planWeakAutomaticPersonDemotions({
      people: [weak],
      appearances: [weakAppearance],
      speakerTracks: [],
      differentPersonPairs: [],
    })).toEqual([]);
    expect(planWeakAutomaticPersonDemotions({
      people: [weak],
      appearances: [{ ...weakAppearance, manualLocked: false }],
      speakerTracks: [{
        id: "speaker-1",
        videoId: "video-weak",
        speakerId: "speaker",
        personId: weak.id,
        startSec: 0,
        endSec: 1,
        confidence: 1,
      }],
      differentPersonPairs: [],
    })).toEqual([]);
    expect(planWeakAutomaticPersonDemotions({
      people: [weak],
      appearances: [{ ...weakAppearance, manualLocked: false }],
      speakerTracks: [],
      differentPersonPairs: [{
        leftPersonId: weak.id,
        rightPersonId: "person-other",
      }],
    })).toEqual([]);
  });
});
