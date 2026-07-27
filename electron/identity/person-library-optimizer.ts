import type { Person } from "../../src/types";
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
  plannedMergeCount: number;
  estimatedActivePersonCountAfter: number;
  clusters: AutomaticPersonCluster[];
  mergeReport: AutomaticPersonMergeDryRunReport;
  appliedClusterCount: number;
  appliedMergeCount: number;
};

export type PersonLibraryOptimizationRepository = {
  listPeople(): Person[];
  listAppearanceEvidence(videoId?: string): PersonAppearanceEvidence[];
  listDifferentPersonPairs(): Array<{
    leftPersonId: string;
    rightPersonId: string;
  }>;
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
};

function plan(repository: Pick<
  PersonLibraryOptimizationRepository,
  "listPeople" | "listAppearanceEvidence" | "listDifferentPersonPairs"
>): Omit<PersonLibraryOptimizationReport, "appliedClusterCount" | "appliedMergeCount"> {
  const people = repository.listPeople();
  const appearances = repository.listAppearanceEvidence();
  const clusters = planUnassignedPersonClusters({
    people,
    appearances,
    policy: SFACE_DENSITY_CLUSTER_POLICY,
  });
  const clusteredAppearanceIds = new Map(
    clusters.flatMap((cluster) =>
      cluster.appearanceIds.map((appearanceId) => [
        appearanceId,
        cluster.person.id,
      ] as const)),
  );
  const simulatedPeople = [
    ...people,
    ...clusters
      .map((cluster) => cluster.person)
      .filter((person) => !people.some((existing) => existing.id === person.id)),
  ];
  const simulatedAppearances = appearances.map((appearance) => {
    const personId = clusteredAppearanceIds.get(appearance.id);
    return personId ? { ...appearance, personId } : { ...appearance };
  });
  const mergeReport = buildAutomaticPersonMergeDryRun({
    people: simulatedPeople,
    appearances: simulatedAppearances,
    differentPersonPairs: repository.listDifferentPersonPairs(),
  });
  const activePersonCountBefore = people.filter(
    (person) => person.status !== "merged",
  ).length;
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
    plannedMergeCount: mergeReport.plannedMergeCount,
    estimatedActivePersonCountAfter:
      activePersonCountBefore + clusters.length - mergeReport.plannedMergeCount,
    clusters,
    mergeReport,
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
      appliedMergeCount: 0,
    };
  }

  const materialized = repository.materializeAutomaticPersonClusters(
    preview.clusters,
  );
  const mergePlan = buildAutomaticPersonMergeDryRun({
    people: repository.listPeople(),
    appearances: repository.listAppearanceEvidence(),
    differentPersonPairs: repository.listDifferentPersonPairs(),
  });
  const appliedMergeCount = repository.mergePeopleAutomatically(
    mergePlan.merges.map((merge) => ({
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
    appliedMergeCount,
  };
}
