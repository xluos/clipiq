import type { Person } from "../../src/types";
import type { PersonAppearanceEvidence } from "../repositories/identity-repository";
import {
  planAutomaticPersonMerges,
  SFACE_AUTO_CLUSTER_POLICY,
  type AutomaticPersonMerge,
} from "./person-auto-clustering";
import type { PersonMatchPolicy } from "./person-clusterer";

export type AutomaticPersonMergeDryRunItem = AutomaticPersonMerge & {
  round: number;
  affectedVideoIds: string[];
  sourceAppearanceCount: number;
  targetAppearanceCountBeforeMerge: number;
};

export type AutomaticPersonMergeDryRunReport = {
  policy: PersonMatchPolicy;
  activePersonCountBefore: number;
  estimatedActivePersonCountAfter: number;
  plannedMergeCount: number;
  merges: AutomaticPersonMergeDryRunItem[];
};

/**
 * Simulates the same bounded reconciliation used by the analysis pipeline.
 * It only mutates local copies and is safe to run against a live library read.
 */
export function buildAutomaticPersonMergeDryRun(input: {
  people: Person[];
  appearances: PersonAppearanceEvidence[];
  differentPersonPairs: Array<{ leftPersonId: string; rightPersonId: string }>;
  policy?: PersonMatchPolicy;
  maximumRounds?: number;
}): AutomaticPersonMergeDryRunReport {
  const policy = input.policy || SFACE_AUTO_CLUSTER_POLICY;
  const maximumRounds = Math.max(1, Math.min(20, input.maximumRounds ?? 4));
  const people = input.people.map((person) => ({ ...person }));
  const appearances = input.appearances.map((appearance) => ({ ...appearance }));
  const activePersonCountBefore = people.filter(
    (person) => person.status !== "merged",
  ).length;
  const merges: AutomaticPersonMergeDryRunItem[] = [];
  for (let round = 1; round <= maximumRounds; round += 1) {
    const planned = planAutomaticPersonMerges({
      people,
      appearances,
      differentPersonPairs: input.differentPersonPairs,
      policy,
    });
    if (planned.length === 0) break;
    for (const merge of planned) {
      const sourceAppearances = appearances.filter(
        (appearance) => appearance.personId === merge.sourcePersonId,
      );
      const targetAppearances = appearances.filter(
        (appearance) => appearance.personId === merge.targetPersonId,
      );
      merges.push({
        ...merge,
        round,
        sourceAppearanceCount: sourceAppearances.length,
        targetAppearanceCountBeforeMerge: targetAppearances.length,
        affectedVideoIds: [...new Set([
          ...sourceAppearances.map((appearance) => appearance.videoId),
          ...targetAppearances.map((appearance) => appearance.videoId),
        ])].sort(),
      });
      const source = people.find((person) => person.id === merge.sourcePersonId);
      if (source) {
        source.status = "merged";
        source.mergedIntoPersonId = merge.targetPersonId;
      }
      for (const appearance of sourceAppearances) {
        appearance.personId = merge.targetPersonId;
      }
    }
  }
  return {
    policy,
    activePersonCountBefore,
    estimatedActivePersonCountAfter: activePersonCountBefore - merges.length,
    plannedMergeCount: merges.length,
    merges,
  };
}
