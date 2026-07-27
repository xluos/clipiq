import type { IdentityGroundTruthItem } from "../editing/vlog-quality-evaluator";

export type IdentityClusteringMetrics = {
  itemCount: number;
  expectedPersonCount: number;
  predictedPersonCount: number;
  singletonPredictedPersonCount: number;
  singletonItemRate: number;
  fragmentedExpectedPersonCount: number;
  fragmentationRate: number;
  meanPredictedFragmentsPerExpectedPerson: number;
  bCubedPrecision: number;
  bCubedRecall: number;
  bCubedF1: number;
};

function groupMembers(
  items: IdentityGroundTruthItem[],
  key: (item: IdentityGroundTruthItem) => string,
): Map<string, Set<string>> {
  const groups = new Map<string, Set<string>>();
  for (const item of items) {
    const groupKey = key(item);
    const members = groups.get(groupKey) || new Set<string>();
    members.add(item.appearanceId);
    groups.set(groupKey, members);
  }
  return groups;
}

export function evaluateIdentityClustering(
  items: IdentityGroundTruthItem[],
): IdentityClusteringMetrics {
  if (items.length === 0) {
    return {
      itemCount: 0,
      expectedPersonCount: 0,
      predictedPersonCount: 0,
      singletonPredictedPersonCount: 0,
      singletonItemRate: 0,
      fragmentedExpectedPersonCount: 0,
      fragmentationRate: 0,
      meanPredictedFragmentsPerExpectedPerson: 0,
      bCubedPrecision: 0,
      bCubedRecall: 0,
      bCubedF1: 0,
    };
  }
  const predictedKey = (item: IdentityGroundTruthItem) =>
    item.predictedPersonId || `unassigned:${item.appearanceId}`;
  const expectedGroups = groupMembers(items, (item) => item.expectedPersonKey);
  const predictedGroups = groupMembers(items, predictedKey);
  let precisionSum = 0;
  let recallSum = 0;
  for (const item of items) {
    const expected = expectedGroups.get(item.expectedPersonKey)!;
    const predicted = predictedGroups.get(predictedKey(item))!;
    let intersection = 0;
    for (const appearanceId of predicted) {
      if (expected.has(appearanceId)) intersection += 1;
    }
    precisionSum += intersection / predicted.size;
    recallSum += intersection / expected.size;
  }
  const bCubedPrecision = precisionSum / items.length;
  const bCubedRecall = recallSum / items.length;
  const bCubedF1 = bCubedPrecision + bCubedRecall > 0
    ? 2 * bCubedPrecision * bCubedRecall / (bCubedPrecision + bCubedRecall)
    : 0;
  const fragmentCounts = [...expectedGroups.values()].map((expectedMembers) => {
    const fragments = new Set<string>();
    for (const item of items) {
      if (expectedMembers.has(item.appearanceId)) fragments.add(predictedKey(item));
    }
    return fragments.size;
  });
  const fragmentedExpectedPersonCount = fragmentCounts.filter(
    (count) => count > 1,
  ).length;
  const singletonPredictedPersonCount = [...predictedGroups.values()].filter(
    (members) => members.size === 1,
  ).length;
  return {
    itemCount: items.length,
    expectedPersonCount: expectedGroups.size,
    predictedPersonCount: predictedGroups.size,
    singletonPredictedPersonCount,
    singletonItemRate: singletonPredictedPersonCount / items.length,
    fragmentedExpectedPersonCount,
    fragmentationRate: expectedGroups.size > 0
      ? fragmentedExpectedPersonCount / expectedGroups.size
      : 0,
    meanPredictedFragmentsPerExpectedPerson: expectedGroups.size > 0
      ? fragmentCounts.reduce((sum, count) => sum + count, 0) / expectedGroups.size
      : 0,
    bCubedPrecision,
    bCubedRecall,
    bCubedF1,
  };
}
