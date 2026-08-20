import type { Person, SpeakerTrack } from "../../src/types";
import type {
  AutomaticPersonClusterMaterializationResult,
  PersonAppearanceEvidence,
} from "../repositories/identity-repository";
import {
  buildAutomaticPersonMergeDryRun,
  type AutomaticPersonMergeDryRunReport,
} from "./person-auto-merge-dry-run";
import {
  planUnassignedPersonClusters,
  SFACE_DENSITY_CLUSTER_POLICY,
  type AutomaticPersonCluster,
} from "./person-density-clustering";

export type PersonLibraryOptimizationReport = {
  activePersonCountBefore: number;
  unassignedAppearanceCountBefore: number;
  plannedClusterCount: number;
  clusteredAppearanceCount: number;
  plannedDemotionCount: number;
  demotedAppearanceCount: number;
  plannedMergeCount: number;
  estimatedActivePersonCountAfter: number;
  clusters: AutomaticPersonCluster[];
  mergeReport: AutomaticPersonMergeDryRunReport;
  appliedClusterCount: number;
  appliedDemotionCount: number;
  appliedMergeCount: number;
};

export type WeakAutomaticPersonCandidate = {
  personId: string;
  appearanceIds: string[];
  observationCount: number;
};

export type PersonLibraryOptimizationRepository = {
  listPeople(): Person[];
  listAppearanceEvidence(videoId?: string): PersonAppearanceEvidence[];
  listDifferentPersonPairs(): Array<{
    leftPersonId: string;
    rightPersonId: string;
  }>;
  listSpeakerTracks?(videoId?: string): SpeakerTrack[];
  materializeAutomaticPersonClusters(
    clusters: AutomaticPersonCluster[],
  ): AutomaticPersonClusterMaterializationResult;
  mergePeopleAutomatically(merges: Array<{
    sourcePersonId: string;
    targetPersonId: string;
    similarity: number;
    sourceRunnerUpSimilarity?: number;
    targetRunnerUpSimilarity?: number;
  }>): number;
  demoteWeakAutomaticPeople(
    candidates: WeakAutomaticPersonCandidate[],
  ): { personCount: number; appearanceCount: number };
};

function applySimulatedMerges(
  people: Person[],
  appearances: PersonAppearanceEvidence[],
  report: AutomaticPersonMergeDryRunReport,
): void {
  for (const merge of report.merges) {
    const source = people.find((person) => person.id === merge.sourcePersonId);
    if (source) {
      source.status = "merged";
      source.mergedIntoPersonId = merge.targetPersonId;
    }
    for (const appearance of appearances) {
      if (appearance.personId === merge.sourcePersonId) {
        appearance.personId = merge.targetPersonId;
      }
    }
  }
}

export function planWeakAutomaticPersonDemotions(input: {
  people: Person[];
  appearances: PersonAppearanceEvidence[];
  speakerTracks: SpeakerTrack[];
  differentPersonPairs: Array<{ leftPersonId: string; rightPersonId: string }>;
}): WeakAutomaticPersonCandidate[] {
  const protectedPersonIds = new Set([
    ...input.speakerTracks.flatMap((track) => track.personId ? [track.personId] : []),
    ...input.differentPersonPairs.flatMap((pair) => [
      pair.leftPersonId,
      pair.rightPersonId,
    ]),
  ]);
  return input.people
    .filter((person) =>
      person.status === "auto"
      && !person.displayName
      && !protectedPersonIds.has(person.id))
    .flatMap((person) => {
      const appearances = input.appearances.filter(
        (appearance) => appearance.personId === person.id,
      );
      if (
        appearances.length === 0
        || appearances.some((appearance) => appearance.manualLocked)
      ) {
        return [];
      }
      const observations = new Set(
        appearances
          .filter((appearance) =>
            appearance.embeddingModel
            && appearance.embedding?.length
            && (appearance.embeddingQuality ?? 0)
              >= SFACE_DENSITY_CLUSTER_POLICY.minimumQuality)
          .map((appearance) =>
            `${appearance.embeddingModel}\0${appearance.videoId}\0${appearance.trackId}`),
      );
      return observations.size < SFACE_DENSITY_CLUSTER_POLICY.minimumCoreObservations
        ? [{
          personId: person.id,
          appearanceIds: appearances.map((appearance) => appearance.id),
          observationCount: observations.size,
        }]
        : [];
    })
    .sort((left, right) => left.personId.localeCompare(right.personId));
}

type OptimizationPlan = Omit<
  PersonLibraryOptimizationReport,
  "appliedClusterCount" | "appliedDemotionCount" | "appliedMergeCount"
> & {
  initialMergeReport: AutomaticPersonMergeDryRunReport;
  demotions: WeakAutomaticPersonCandidate[];
  finalMergeReport: AutomaticPersonMergeDryRunReport;
};

function plan(repository: Pick<
  PersonLibraryOptimizationRepository,
  "listPeople" | "listAppearanceEvidence" | "listDifferentPersonPairs"
  | "listSpeakerTracks"
>): OptimizationPlan {
  const people = repository.listPeople().map((person) => ({ ...person }));
  const appearances = repository.listAppearanceEvidence().map(
    (appearance) => ({ ...appearance }),
  );
  const differentPersonPairs = repository.listDifferentPersonPairs();
  const initialMergeReport = buildAutomaticPersonMergeDryRun({
    people,
    appearances,
    differentPersonPairs,
  });
  applySimulatedMerges(people, appearances, initialMergeReport);
  const demotions = planWeakAutomaticPersonDemotions({
    people,
    appearances,
    speakerTracks: repository.listSpeakerTracks?.() || [],
    differentPersonPairs,
  });
  const demotedPersonIds = new Set(demotions.map((candidate) => candidate.personId));
  for (const appearance of appearances) {
    if (appearance.personId && demotedPersonIds.has(appearance.personId)) {
      delete appearance.personId;
      delete appearance.identityConfidence;
    }
  }
  const peopleAfterDemotion = people.filter(
    (person) => !demotedPersonIds.has(person.id),
  );
  const clusters = planUnassignedPersonClusters({
    people: peopleAfterDemotion,
    appearances,
    policy: {
      ...SFACE_DENSITY_CLUSTER_POLICY,
      // “整理人物”应能把弱单轨档案降回匿名候选，不能在同一轮重建。
      materializeSingletons: false,
    },
  });
  const clusteredAppearanceIds = new Map(
    clusters.flatMap((cluster) =>
      cluster.appearanceIds.map((appearanceId) => [
        appearanceId,
        cluster.person.id,
      ] as const)),
  );
  const simulatedPeople = [
    ...peopleAfterDemotion,
    ...clusters
      .map((cluster) => cluster.person)
      .filter((person) =>
        !peopleAfterDemotion.some((existing) => existing.id === person.id)),
  ];
  const simulatedAppearances = appearances.map((appearance) => {
    const personId = clusteredAppearanceIds.get(appearance.id);
    return personId ? { ...appearance, personId } : { ...appearance };
  });
  const finalMergeReport = buildAutomaticPersonMergeDryRun({
    people: simulatedPeople,
    appearances: simulatedAppearances,
    differentPersonPairs,
  });
  const activePersonCountBefore = initialMergeReport.activePersonCountBefore;
  const roundOffset = initialMergeReport.merges.reduce(
    (maximum, merge) => Math.max(maximum, merge.round),
    0,
  );
  const mergeReport: AutomaticPersonMergeDryRunReport = {
    ...initialMergeReport,
    estimatedActivePersonCountAfter:
      activePersonCountBefore
      - initialMergeReport.plannedMergeCount
      - demotions.length
      + clusters.length
      - finalMergeReport.plannedMergeCount,
    plannedMergeCount:
      initialMergeReport.plannedMergeCount + finalMergeReport.plannedMergeCount,
    merges: [
      ...initialMergeReport.merges,
      ...finalMergeReport.merges.map((merge) => ({
        ...merge,
        round: merge.round + roundOffset,
      })),
    ],
  };
  return {
    activePersonCountBefore,
    unassignedAppearanceCountBefore: appearances.filter(
      (appearance) => !appearance.personId,
    ).length,
    plannedClusterCount: clusters.length,
    clusteredAppearanceCount: clusters.reduce(
      (sum, cluster) => sum + cluster.appearanceIds.length,
      0,
    ),
    plannedDemotionCount: demotions.length,
    demotedAppearanceCount: demotions.reduce(
      (sum, candidate) => sum + candidate.appearanceIds.length,
      0,
    ),
    plannedMergeCount: mergeReport.plannedMergeCount,
    estimatedActivePersonCountAfter:
      activePersonCountBefore
      - initialMergeReport.plannedMergeCount
      - demotions.length
      + clusters.length
      - finalMergeReport.plannedMergeCount,
    clusters,
    mergeReport,
    initialMergeReport,
    demotions,
    finalMergeReport,
  };
}

/**
 * Produces a read-only report by default. Applying always recomputes the merge
 * plan after cluster materialization so stale UI previews cannot be written.
 */
export function optimizePersonLibrary(
  repository: PersonLibraryOptimizationRepository,
  apply = false,
): PersonLibraryOptimizationReport {
  const preview = plan(repository);
  if (!apply) {
    return {
      ...preview,
      appliedClusterCount: 0,
      appliedDemotionCount: 0,
      appliedMergeCount: 0,
    };
  }

  const initialAppliedMergeCount = repository.mergePeopleAutomatically(
    preview.initialMergeReport.merges,
  );
  const demotions = planWeakAutomaticPersonDemotions({
    people: repository.listPeople(),
    appearances: repository.listAppearanceEvidence(),
    speakerTracks: repository.listSpeakerTracks?.() || [],
    differentPersonPairs: repository.listDifferentPersonPairs(),
  });
  const demoted = repository.demoteWeakAutomaticPeople(demotions);
  const clusters = planUnassignedPersonClusters({
    people: repository.listPeople(),
    appearances: repository.listAppearanceEvidence(),
    policy: {
      ...SFACE_DENSITY_CLUSTER_POLICY,
      materializeSingletons: false,
    },
  });
  const materialized = repository.materializeAutomaticPersonClusters(clusters);
  const finalMergePlan = buildAutomaticPersonMergeDryRun({
    people: repository.listPeople(),
    appearances: repository.listAppearanceEvidence(),
    differentPersonPairs: repository.listDifferentPersonPairs(),
  });
  const finalAppliedMergeCount = repository.mergePeopleAutomatically(
    finalMergePlan.merges.map((merge) => ({
      sourcePersonId: merge.sourcePersonId,
      targetPersonId: merge.targetPersonId,
      similarity: merge.similarity,
      sourceRunnerUpSimilarity: merge.sourceRunnerUpSimilarity,
      targetRunnerUpSimilarity: merge.targetRunnerUpSimilarity,
    })),
  );
  return {
    ...preview,
    appliedClusterCount: materialized.personCount,
    appliedDemotionCount: demoted.personCount,
    appliedMergeCount: initialAppliedMergeCount + finalAppliedMergeCount,
  };
}
