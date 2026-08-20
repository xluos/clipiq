import type { UnderstoodShot, UnderstandingLimitation } from "../../src/types";
import { describeShotBatch } from "./openai-compatible-vision";
import { buildShotDescriptionBatches } from "./shot-description-batcher";

export async function describeMissingShots(input: {
  shots: UnderstoodShot[];
  provider: { baseUrl: string; apiKey: string; model: string };
  budgetMs: number;
  batchSize?: number;
  concurrency?: number;
  maximumImages?: number;
  resolveImagePath?: (value: string) => string | undefined;
}): Promise<{
  shots: UnderstoodShot[];
  limitations: UnderstandingLimitation[];
  describedCount: number;
  modelUsage: { model: string; callCount: number; imageCount: number; durationMs: number; usage: Record<string, number> };
}> {
  const startedAt = Date.now();
  const batches = buildShotDescriptionBatches(
    input.shots.filter((shot) => !shot.description),
    {
      batchSize: input.batchSize ?? 4,
      maximumImages: input.maximumImages,
      resolveImagePath: input.resolveImagePath,
    },
  );
  const descriptions = new Map<string, { description: string; confidence: number; onScreenText?: string }>();
  const failures: string[] = [];
  const usage: Record<string, number> = {};
  let callCount = 0;
  let imageCount = 0;
  let modelDurationMs = 0;
  let cursor = 0;
  const worker = async () => {
    while (cursor < batches.length) {
      const batch = batches[cursor++];
      const remainingMs = input.budgetMs - (Date.now() - startedAt);
      if (remainingMs < 1_000) {
        failures.push("TIME_BUDGET_EXHAUSTED");
        return;
      }
      try {
        const result = await describeShotBatch({
          baseUrl: input.provider.baseUrl,
          apiKey: input.provider.apiKey,
          model: input.provider.model,
          batch,
          timeoutMs: Math.min(90_000, remainingMs),
        });
        callCount += 1;
        imageCount += batch.imagePaths.length;
        modelDurationMs += result.durationMs;
        for (const [key, value] of Object.entries(result.usage || {})) {
          if (typeof value === "number") usage[key] = (usage[key] || 0) + value;
        }
        for (const item of result.descriptions) {
          if (item.description) descriptions.set(item.shotId, item);
        }
      } catch (error: any) {
        failures.push(error?.name === "AbortError" ? "REMOTE_TIMEOUT" : "REMOTE_BATCH_FAILED");
      }
    }
  };
  await Promise.all(Array.from(
    { length: Math.min(Math.max(1, input.concurrency ?? 2), batches.length) },
    worker,
  ));
  const shots = input.shots.map((shot) => {
    const description = descriptions.get(shot.id);
    if (!description) return shot;
    const textEvidenceId = description.onScreenText
      ? `${shot.understandingId}:shot:${shot.index}:vision-onscreen-text`
      : undefined;
    return {
      ...shot,
      description: description.description,
      descriptionConfidence: description.confidence,
      onScreenTextSegments: textEvidenceId ? [{
        id: `${shot.understandingId}:shot:${shot.index}:text:0`,
        startSec: shot.startSec,
        endSec: shot.endSec,
        text: description.onScreenText!,
        confidence: description.confidence,
        evidenceId: textEvidenceId,
      }] : shot.onScreenTextSegments,
      evidence: [...shot.evidence, {
        id: `${shot.understandingId}:shot:${shot.index}:vision-description`,
        source: "vision_model" as const,
        modelId: input.provider.model,
        artifactRef: shot.keyframes[0]?.thumbnailUrl,
        startSec: shot.startSec,
        endSec: shot.endSec,
        confidence: description.confidence,
      }, ...(textEvidenceId ? [{
        id: textEvidenceId,
        source: "vision_model" as const,
        modelId: input.provider.model,
        artifactRef: shot.keyframes[0]?.thumbnailUrl,
        startSec: shot.startSec,
        endSec: shot.endSec,
        confidence: description.confidence,
      }] : [])],
    };
  });
  const limitations: UnderstandingLimitation[] = [];
  if (failures.length) {
    limitations.push({
      capability: "shot_descriptions",
      code: failures.includes("TIME_BUDGET_EXHAUSTED") ? "SHOT_DESCRIPTION_BUDGET_EXHAUSTED" : "SHOT_DESCRIPTION_REMOTE_PARTIAL",
      message: `${failures.length} 个远程描述批次未完成，已保留可用结果。`,
    });
  }
  return {
    shots,
    limitations,
    describedCount: descriptions.size,
    modelUsage: { model: input.provider.model, callCount, imageCount, durationMs: modelDurationMs, usage },
  };
}
