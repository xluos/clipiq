import { promises as fs } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import type { UnderstoodShot } from "../src/types";
import { buildShotDescriptionBatches } from "../electron/understanding/shot-description-batcher";
import { describeShotBatch } from "../electron/understanding/openai-compatible-vision";

const DEFAULT_MODELS = [
  "Qwen/Qwen3-VL-8B-Instruct",
  "Qwen/Qwen3-VL-30B-A3B-Instruct",
  "Qwen/Qwen3-VL-32B-Instruct",
  "zai-org/GLM-4.5V",
];

type ModelEvaluation = {
  model: string;
  status: "completed" | "failed";
  wallClockMs: number;
  batchLatenciesMs: number[];
  requestedShots: number;
  describedShots: number;
  nonEmptyDescriptions: number;
  averageConfidence?: number;
  usage: Record<string, number>;
  descriptions: Array<{ shotId: string; description: string; confidence: number; onScreenText?: string }>;
  error?: string;
};

async function readSecretFromStdin(): Promise<string> {
  if (!process.stdin.isTTY || !process.stdin.setRawMode) {
    const chunks: Buffer[] = [];
    for await (const chunk of process.stdin) chunks.push(Buffer.from(chunk));
    return Buffer.concat(chunks).toString("utf8").trim();
  }
  process.stdin.setRawMode(true);
  process.stdin.resume();
  return new Promise((resolve) => {
    let secret = "";
    const onData = (chunk: Buffer) => {
      const value = chunk.toString("utf8");
      const lineEnd = value.search(/[\r\n]/);
      if (lineEnd >= 0) {
        secret += value.slice(0, lineEnd);
        process.stdin.off("data", onData);
        process.stdin.setRawMode?.(false);
        process.stdin.pause();
        resolve(secret.trim());
        return;
      }
      secret += value;
    };
    process.stdin.on("data", onData);
  });
}

function option(args: string[], name: string): string | undefined {
  const index = args.indexOf(name);
  return index >= 0 ? args[index + 1] : undefined;
}

function pickStratified<T>(values: T[], count: number): T[] {
  if (values.length <= count) return values;
  const indices = new Set<number>();
  for (let index = 0; index < count; index += 1) {
    indices.add(Math.round(index * (values.length - 1) / (count - 1)));
  }
  return [...indices].map((index) => values[index]);
}

async function mapConcurrent<T, R>(
  values: T[], concurrency: number, worker: (value: T) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(values.length);
  let cursor = 0;
  await Promise.all(Array.from({ length: Math.min(concurrency, values.length) }, async () => {
    while (cursor < values.length) {
      const index = cursor++;
      results[index] = await worker(values[index]);
    }
  }));
  return results;
}

export async function benchmarkShotDescriptionModels(input: {
  artifactDir: string;
  outputDir: string;
  apiKey: string;
  baseUrl: string;
  models: string[];
  sampleCount?: number;
  batchSize?: number;
  concurrency?: number;
  batchConcurrency?: number;
}): Promise<ModelEvaluation[]> {
  const payload = JSON.parse(await fs.readFile(path.join(input.artifactDir, "shot-boundaries.json"), "utf8"));
  const shots = pickStratified(
    (payload.shots as UnderstoodShot[]).filter((shot) => shot.keyframes.length > 0),
    Math.max(2, input.sampleCount ?? 8),
  );
  const batches = buildShotDescriptionBatches(shots, { batchSize: input.batchSize ?? 4 });
  const evaluations = await mapConcurrent(
    input.models,
    Math.max(1, Math.min(4, input.concurrency ?? 2)),
    async (model): Promise<ModelEvaluation> => {
      const startedAt = Date.now();
      try {
        const attemptedBatches = await mapConcurrent(
          batches,
          Math.max(1, Math.min(4, input.batchConcurrency ?? 2)),
          async (batch) => {
            try {
              return { result: await describeShotBatch({
                baseUrl: input.baseUrl,
                apiKey: input.apiKey,
                model,
                batch,
                timeoutMs: 90_000,
              }) };
            } catch (error: any) {
              return { error: error?.name === "AbortError" ? "REMOTE_TIMEOUT" : (error?.message || String(error)) };
            }
          },
        );
        const batchResults = attemptedBatches.flatMap((attempt) => attempt.result ? [attempt.result] : []);
        const batchErrors = attemptedBatches.flatMap((attempt) => attempt.error ? [attempt.error] : []);
        const descriptions = batchResults.flatMap((result) => result.descriptions);
        const nonEmpty = descriptions.filter((item) => item.description.length > 0);
        const usage = batchResults.reduce<Record<string, number>>((total, result) => {
          for (const [key, value] of Object.entries(result.usage || {})) {
            if (typeof value === "number") total[key] = (total[key] || 0) + value;
          }
          return total;
        }, {});
        return {
          model,
          status: batchResults.length > 0 ? "completed" : "failed",
          wallClockMs: Date.now() - startedAt,
          batchLatenciesMs: batchResults.map((result) => result.durationMs),
          requestedShots: shots.length,
          describedShots: descriptions.length,
          nonEmptyDescriptions: nonEmpty.length,
          averageConfidence: nonEmpty.length
            ? nonEmpty.reduce((sum, item) => sum + item.confidence, 0) / nonEmpty.length
            : undefined,
          usage,
          descriptions,
          ...(batchErrors.length ? { error: `${batchErrors.length}/${batches.length} batches failed: ${[...new Set(batchErrors)].join("; ")}` } : {}),
        };
      } catch (error: any) {
        return {
          model,
          status: "failed",
          wallClockMs: Date.now() - startedAt,
          batchLatenciesMs: [],
          requestedShots: shots.length,
          describedShots: 0,
          nonEmptyDescriptions: 0,
          usage: {},
          descriptions: [],
          error: error?.message || String(error),
        };
      }
    },
  );
  await fs.mkdir(input.outputDir, { recursive: true });
  await fs.writeFile(path.join(input.outputDir, "shot-description-models.json"), JSON.stringify({
    generatedAt: new Date().toISOString(),
    sourceArtifactDir: input.artifactDir,
    sampleShotIds: shots.map((shot) => shot.id),
    evaluations,
  }, null, 2), "utf8");
  return evaluations;
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const artifactDir = option(args, "--artifact");
  if (!artifactDir) throw new Error("缺少 --artifact <index artifact dir>");
  const apiKey = process.env.SILICONFLOW_API_KEY
    || (args.includes("--api-key-stdin") ? await readSecretFromStdin() : "");
  if (!apiKey) throw new Error("请通过 SILICONFLOW_API_KEY 或 --api-key-stdin 提供密钥");
  const models = option(args, "--models")?.split(",").filter(Boolean) || DEFAULT_MODELS;
  const outputDir = option(args, "--output")
    || path.join(path.resolve(artifactDir), "model-evaluation", String(Date.now()));
  const evaluations = await benchmarkShotDescriptionModels({
    artifactDir: path.resolve(artifactDir),
    outputDir: path.resolve(outputDir),
    apiKey,
    baseUrl: option(args, "--base-url") || "https://api.siliconflow.cn/v1",
    models,
    sampleCount: Number(option(args, "--samples")) || 8,
    batchSize: Number(option(args, "--batch-size")) || 4,
    concurrency: Number(option(args, "--concurrency")) || 2,
    batchConcurrency: Number(option(args, "--batch-concurrency")) || 2,
  });
  process.stdout.write(`${JSON.stringify(evaluations.map(({ descriptions, ...summary }) => summary), null, 2)}\n`);
}

if (import.meta.url === pathToFileURL(process.argv[1] || "").href) {
  main().catch((error) => {
    process.stderr.write(`${error?.message || error}\n`);
    process.exitCode = 1;
  });
}
