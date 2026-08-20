import { createRequire } from "node:module";
import { promises as fs } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { runIndexCapability } from "../electron/understanding/index-capability";

const runtimeRequire = createRequire(import.meta.url);

export type IndexBenchmarkResult = {
  sourcePath: string;
  durationSec: number;
  wallClockMs: number;
  rtf: number;
  shotCount: number;
  keyframeCount: number;
  limitations: string[];
  timings: Record<string, number>;
  artifactDir: string;
};

export async function benchmarkIndexCapability(input: {
  sourcePaths: string[];
  outputRoot: string;
}): Promise<IndexBenchmarkResult[]> {
  const ffmpegPath = runtimeRequire("ffmpeg-static") as string;
  const ffprobePath = runtimeRequire("@derhuerst/ffprobe-static") as string;
  const results: IndexBenchmarkResult[] = [];

  for (const [index, sourcePath] of input.sourcePaths.entries()) {
    const sourceStat = await fs.stat(sourcePath);
    if (!sourceStat.isFile()) throw new Error(`不是视频文件: ${sourcePath}`);
    const videoId = `benchmark-${String(index + 1).padStart(2, "0")}`;
    const understandingId = `${videoId}-${Date.now()}`;
    const artifactDir = path.join(input.outputRoot, understandingId);
    const startedAt = Date.now();
    const result = await runIndexCapability({
      videoId,
      understandingId,
      pipelineVersion: "video-understanding-index-v1",
      sourcePath,
      artifactDir,
      ffmpegPath,
      ffprobePath,
      keyframeWidth: 480,
      keyframeConcurrency: 4,
      onProgress: ({ progress, message }) => {
        process.stderr.write(`[${path.basename(sourcePath)}] ${Math.round(progress * 100)}% ${message}\n`);
      },
    });
    const wallClockMs = Date.now() - startedAt;
    results.push({
      sourcePath,
      durationSec: result.media.durationSec,
      wallClockMs,
      rtf: wallClockMs / 1000 / result.media.durationSec,
      shotCount: result.shots.length,
      keyframeCount: result.shots.filter((shot) => shot.keyframes.length > 0).length,
      limitations: result.limitations.map((limitation) => limitation.code),
      timings: Object.fromEntries(result.timings.map((timing) => [timing.stage, timing.durationMs])),
      artifactDir,
    });
  }

  await fs.mkdir(input.outputRoot, { recursive: true });
  await fs.writeFile(
    path.join(input.outputRoot, "index-benchmark-latest.json"),
    JSON.stringify({ generatedAt: new Date().toISOString(), results }, null, 2),
    "utf8",
  );
  return results;
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const outputFlagIndex = args.indexOf("--output");
  const outputRoot = outputFlagIndex >= 0
    ? path.resolve(args[outputFlagIndex + 1])
    : path.resolve(".mocks", "understanding-benchmarks");
  const sourcePaths = args
    .filter((_, index) => index !== outputFlagIndex && index !== outputFlagIndex + 1)
    .map((sourcePath) => path.resolve(sourcePath));
  if (!sourcePaths.length) {
    throw new Error("用法: tsx scripts/benchmark-video-understanding.ts <video...> [--output <dir>]");
  }
  const results = await benchmarkIndexCapability({ sourcePaths, outputRoot });
  process.stdout.write(`${JSON.stringify(results, null, 2)}\n`);
}

if (import.meta.url === pathToFileURL(process.argv[1] || "").href) {
  main().catch((error) => {
    process.stderr.write(`${error?.stack || error}\n`);
    process.exitCode = 1;
  });
}
