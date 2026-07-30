#!/usr/bin/env node

import { spawnSync } from "node:child_process";
import {
  existsSync,
  lstatSync,
  readdirSync,
  realpathSync,
  statSync,
} from "node:fs";
import path from "node:path";
import ffprobeStatic from "@derhuerst/ffprobe-static";
import {
  frameRateFromFfprobe,
  inferFfprobeBitDepth,
} from "../electron/editing/hardware-calibration";
import {
  shouldExcludeVlogDatasetDirectoryBasename,
  shouldIncludeVlogDatasetFileBasename,
  summarizeVlogDatasetCandidates,
  vlogDatasetFileIdentity,
  type VlogDatasetCandidateOrientation,
  type VlogDatasetCandidateProbe,
  type VlogDatasetInventoryNameFilters,
  type VlogDatasetTraversalFailure,
} from "../electron/editing/vlog-dataset-inventory";

const VIDEO_EXTENSIONS = new Set([
  ".m4v",
  ".mkv",
  ".mov",
  ".mp4",
  ".webm",
]);

function usage(): string {
  return [
    "用法：npm run vlog:inventory-dataset -- <目录或视频> [...] [选项]",
    "",
    "选项：",
    "  --include-name <glob>  只纳入 basename 匹配的视频，可重复",
    "  --exclude-name <glob>  排除 basename 匹配的视频，可重复",
    "  --exclude-dir <glob>    跳过 basename 匹配的目录，可重复",
    "  --json                  输出 JSON",
    "",
    "只读递归盘点候选视频，按真实文件去重，并用 FFprobe 获取媒体参数。",
    "glob 不区分大小写。不会复制素材，也不会推断语义真值。",
  ].join("\n");
}

function ffprobePath(): string {
  const value: unknown = ffprobeStatic;
  const bundled = typeof value === "string"
    ? value
    : value && typeof value === "object" && "path" in value
      ? String(value.path || "")
      : "";
  return process.env.FFPROBE_PATH || bundled || "ffprobe";
}

function collectVideoFiles(
  inputPath: string,
  filters: VlogDatasetInventoryNameFilters,
): {
  files: string[];
  traversalFailures: VlogDatasetTraversalFailure[];
} {
  const result: string[] = [];
  const traversalFailures: VlogDatasetTraversalFailure[] = [];
  const recordFailure = (
    operation: VlogDatasetTraversalFailure["operation"],
    candidatePath: string,
    error: unknown,
  ): void => {
    traversalFailures.push({
      operation,
      path: candidatePath,
      error: error instanceof Error ? error.message : String(error),
    });
  };
  const visit = (candidatePath: string): void => {
    let metadata;
    try {
      metadata = lstatSync(candidatePath);
    } catch (error) {
      recordFailure("lstat", candidatePath, error);
      return;
    }
    if (metadata.isSymbolicLink()) return;
    if (metadata.isFile()) {
      const basename = path.basename(candidatePath);
      if (
        VIDEO_EXTENSIONS.has(path.extname(candidatePath).toLocaleLowerCase())
        && shouldIncludeVlogDatasetFileBasename(basename, filters)
      ) {
        result.push(candidatePath);
      }
      return;
    }
    if (!metadata.isDirectory()) return;
    if (
      shouldExcludeVlogDatasetDirectoryBasename(
        path.basename(candidatePath),
        filters,
      )
    ) {
      return;
    }
    let entries;
    try {
      entries = readdirSync(candidatePath, { withFileTypes: true });
    } catch (error) {
      recordFailure("readdir", candidatePath, error);
      return;
    }
    for (const entry of entries) {
      visit(path.join(candidatePath, entry.name));
    }
  };
  visit(inputPath);
  return { files: result, traversalFailures };
}

function orientation(
  width: number,
  height: number,
): VlogDatasetCandidateOrientation | undefined {
  if (!(width > 0) || !(height > 0)) return undefined;
  if (width === height) return "square";
  return width > height ? "landscape" : "portrait";
}

function positiveNumber(value: unknown): number | undefined {
  const numeric = Number(value);
  return Number.isFinite(numeric) && numeric > 0 ? numeric : undefined;
}

function probeVideo(
  absolutePath: string,
  rootPath: string,
): VlogDatasetCandidateProbe {
  let sizeBytes: number | undefined;
  try {
    sizeBytes = positiveNumber(statSync(absolutePath).size);
  } catch {
    sizeBytes = undefined;
  }
  const base: Omit<VlogDatasetCandidateProbe, "status"> = {
    absolutePath,
    rootPath,
    relativePath: path.relative(rootPath, absolutePath) || path.basename(absolutePath),
    sizeBytes,
  };
  const result = spawnSync(ffprobePath(), [
    "-v",
    "error",
    "-show_entries",
    "format=duration,size,bit_rate:"
      + "stream=codec_type,codec_name,width,height,avg_frame_rate,r_frame_rate,"
      + "bits_per_raw_sample,bits_per_sample,pix_fmt,profile,channels",
    "-of",
    "json",
    absolutePath,
  ], {
    encoding: "utf8",
    timeout: 30_000,
    maxBuffer: 4 * 1024 * 1024,
  });
  if (result.error || result.status !== 0) {
    return {
      ...base,
      status: "probe_failed",
      error: result.error?.message
        || String(result.stderr || `ffprobe exit ${result.status}`).trim(),
    };
  }
  try {
    const payload = JSON.parse(result.stdout) as {
      format?: {
        duration?: string;
        size?: string;
        bit_rate?: string;
      };
      streams?: Array<{
        codec_type?: string;
        codec_name?: string;
        width?: number;
        height?: number;
        avg_frame_rate?: string;
        r_frame_rate?: string;
        bits_per_raw_sample?: string;
        bits_per_sample?: number;
        pix_fmt?: string;
        profile?: string;
        channels?: number;
      }>;
    };
    const video = payload.streams?.find((stream) => stream.codec_type === "video");
    const audioStreams = payload.streams?.filter(
      (stream) => stream.codec_type === "audio",
    ) || [];
    const durationSec = Number(payload.format?.duration);
    const width = Number(video?.width);
    const height = Number(video?.height);
    if (
      !Number.isFinite(durationSec)
      || durationSec <= 0
      || !Number.isFinite(width)
      || !Number.isFinite(height)
      || width <= 0
      || height <= 0
    ) {
      throw new Error("缺少有效的视频时长或尺寸");
    }
    const resolvedSizeBytes = sizeBytes || positiveNumber(payload.format?.size);
    const reportedBitrateMbps = positiveNumber(payload.format?.bit_rate);
    const calculatedBitrateMbps = resolvedSizeBytes
      ? (resolvedSizeBytes * 8) / durationSec / 1_000_000
      : undefined;
    const fps = frameRateFromFfprobe(video?.avg_frame_rate)
      || frameRateFromFfprobe(video?.r_frame_rate);
    const audioChannels = audioStreams
      .map((stream) => positiveNumber(stream.channels))
      .filter((value): value is number => value !== undefined)
      .reduce<number | undefined>(
        (maximum, value) =>
          maximum === undefined ? value : Math.max(maximum, value),
        undefined,
      );
    return {
      ...base,
      status: "ready",
      durationSec: Math.round(durationSec * 1_000) / 1_000,
      sizeBytes: resolvedSizeBytes,
      averageBitrateMbps: reportedBitrateMbps
        ? Math.round(reportedBitrateMbps / 1_000) / 1_000
        : calculatedBitrateMbps === undefined
          ? undefined
          : Math.round(calculatedBitrateMbps * 1_000) / 1_000,
      width,
      height,
      fps: fps === undefined ? undefined : Math.round(fps * 1_000) / 1_000,
      codec: video?.codec_name?.trim().toLocaleLowerCase() || undefined,
      bitDepth: video ? inferFfprobeBitDepth(video) : undefined,
      orientation: orientation(width, height),
      hasAudio: audioStreams.length > 0,
      audioChannels,
    };
  } catch (error) {
    return {
      ...base,
      status: "probe_failed",
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

function dedupeFiles(
  roots: string[],
  filters: VlogDatasetInventoryNameFilters,
): {
  files: Array<{ absolutePath: string; rootPath: string }>;
  duplicateFileCount: number;
  traversalFailures: VlogDatasetTraversalFailure[];
} {
  const files: Array<{ absolutePath: string; rootPath: string }> = [];
  const seen = new Set<string>();
  const traversalFailures: VlogDatasetTraversalFailure[] = [];
  let duplicateFileCount = 0;
  for (const root of roots) {
    const rootPath = statSync(root).isDirectory()
      ? realpathSync(root)
      : path.dirname(realpathSync(root));
    const collected = collectVideoFiles(realpathSync(root), filters);
    traversalFailures.push(...collected.traversalFailures);
    for (const file of collected.files) {
      let metadata;
      let absolutePath;
      try {
        metadata = statSync(file, { bigint: true });
      } catch (error) {
        traversalFailures.push({
          operation: "stat",
          path: file,
          error: error instanceof Error ? error.message : String(error),
        });
        continue;
      }
      try {
        absolutePath = realpathSync(file);
      } catch (error) {
        traversalFailures.push({
          operation: "realpath",
          path: file,
          error: error instanceof Error ? error.message : String(error),
        });
        continue;
      }
      const identity = vlogDatasetFileIdentity(metadata);
      if (seen.has(identity)) {
        duplicateFileCount += 1;
        continue;
      }
      seen.add(identity);
      files.push({
        absolutePath,
        rootPath,
      });
    }
  }
  files.sort((left, right) =>
    left.absolutePath.localeCompare(right.absolutePath, "zh-CN"));
  return { files, duplicateFileCount, traversalFailures };
}

type InventoryCliArguments = {
  roots: string[];
  jsonOutput: boolean;
  help: boolean;
  filters: {
    includeName: string[];
    excludeName: string[];
    excludeDir: string[];
  };
};

function parseCliArguments(args: string[]): InventoryCliArguments {
  const parsed: InventoryCliArguments = {
    roots: [],
    jsonOutput: false,
    help: false,
    filters: {
      includeName: [],
      excludeName: [],
      excludeDir: [],
    },
  };
  let positionalOnly = false;
  for (let index = 0; index < args.length; index += 1) {
    const argument = args[index];
    if (positionalOnly) {
      parsed.roots.push(argument);
      continue;
    }
    if (argument === "--") {
      positionalOnly = true;
      continue;
    }
    if (argument === "--json") {
      parsed.jsonOutput = true;
      continue;
    }
    if (argument === "--help" || argument === "-h") {
      parsed.help = true;
      continue;
    }
    const filterOption = (
      [
        ["--include-name", "includeName"],
        ["--exclude-name", "excludeName"],
        ["--exclude-dir", "excludeDir"],
      ] as const
    ).find(([option]) =>
      argument === option || argument.startsWith(`${option}=`));
    if (filterOption) {
      const [option, key] = filterOption;
      const inlineValue = argument.startsWith(`${option}=`)
        ? argument.slice(option.length + 1)
        : undefined;
      const value = inlineValue ?? args[index + 1];
      if (!value || (inlineValue === undefined && value.startsWith("-"))) {
        throw new Error(`${option} 缺少 glob 参数`);
      }
      parsed.filters[key].push(value);
      if (inlineValue === undefined) index += 1;
      continue;
    }
    if (argument.startsWith("-")) {
      throw new Error(`未知选项：${argument}`);
    }
    parsed.roots.push(argument);
  }
  return parsed;
}

function main(): void {
  let cli: InventoryCliArguments;
  try {
    cli = parseCliArguments(process.argv.slice(2));
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    console.error(usage());
    process.exitCode = 2;
    return;
  }
  if (cli.help) {
    console.log(usage());
    return;
  }
  const requestedRoots = cli.roots;
  if (requestedRoots.length === 0) {
    console.error(usage());
    process.exitCode = 2;
    return;
  }
  const missingRoots = requestedRoots
    .map((value) => path.resolve(value))
    .filter((value) => !existsSync(value));
  if (missingRoots.length > 0) {
    console.error(`候选路径不存在：\n${missingRoots.join("\n")}`);
    process.exitCode = 2;
    return;
  }

  const roots = requestedRoots.map((value) => realpathSync(path.resolve(value)));
  const {
    files,
    duplicateFileCount,
    traversalFailures,
  } = dedupeFiles(roots, cli.filters);
  const candidates = files.map(({ absolutePath, rootPath }) =>
    probeVideo(absolutePath, rootPath));
  const summary = summarizeVlogDatasetCandidates(
    candidates,
    duplicateFileCount,
    traversalFailures.length,
  );
  const report = {
    roots,
    generatedAt: new Date().toISOString(),
    activeFilters: cli.filters,
    summary,
    candidates,
    traversalFailures,
    manualGroundTruthRequired: [
      "eventKey",
      "shotRoles",
      "traits",
      "identities",
    ],
  };

  if (cli.jsonOutput) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    console.log(
      `候选 ${summary.readyFileCount} 条`
      + ` · 去重 ${summary.duplicateFileCount} 条`
      + ` · ${(summary.totalDurationSec / 60).toFixed(1)} 分钟`,
    );
    console.log(
      `${summary.decodeComplexityTier || "D?"}`
      + ` / ${summary.ioComplexityTier || "I?"}`
      + ` · ${(summary.totalBytes / 1_024 ** 3).toFixed(2)} GiB`
      + ` · 平均 ${summary.averageBitrateMbps.toFixed(1)} Mbps`
      + " · 最高文件平均码率 "
      + `${(summary.maxObservedAverageBitrateMbps || 0).toFixed(1)} Mbps`,
    );
    console.log(
      `横屏 ${summary.landscapeCount}`
      + ` · 竖屏 ${summary.portraitCount}`
      + ` · 方形 ${summary.squareCount}`
      + ` · 探测失败 ${summary.failedProbeCount}`
      + ` · 遍历失败 ${summary.traversalFailureCount}`,
    );
    for (const failure of traversalFailures) {
      console.error(
        `遍历失败 ${failure.operation} ${failure.path}：${failure.error}`,
      );
    }
    if (
      cli.filters.includeName.length
      || cli.filters.excludeName.length
      || cli.filters.excludeDir.length
    ) {
      console.log(`activeFilters ${JSON.stringify(cli.filters)}`);
    }
    for (const gap of summary.mechanicalGaps) {
      console.log(`待补齐 ${gap.code}：${gap.message}`);
    }
    console.log("事件、镜头角色、负样本和人物时间段仍需人工真值。");
  }
  if (summary.readyFileCount === 0 || traversalFailures.length > 0) {
    process.exitCode = 1;
  }
}

main();
