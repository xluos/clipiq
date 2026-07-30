#!/usr/bin/env node

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  createReadStream,
  existsSync,
  realpathSync,
  statSync,
} from "node:fs";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import ffprobeStatic from "@derhuerst/ffprobe-static";
import {
  frameRateFromFfprobe,
  inferFfprobeBitDepth,
} from "../electron/editing/hardware-calibration";
import {
  isPortableVlogMaterialPath,
  validateVlogEvaluationDataset,
  type VlogEvaluationDatasetManifest,
  type VlogEvaluationMediaProbe,
} from "../electron/editing/vlog-evaluation-dataset";

function usage(): string {
  return [
    "用法：npm run vlog:validate-dataset -- <manifest.json> [--json]",
    "     [--require-workload] [--require-sha256] [--verify-sha256]",
    "",
    "manifest 中的素材路径相对 manifest 文件所在目录解析。",
    "命令会用 ffprobe 核对文件、时长、工作量元数据和音轨，不会修改素材。",
    "--require-sha256 只要求 manifest 已冻结 digest；当前命令不会读取整段媒体重新散列。",
    "--verify-sha256 会顺序读取每个媒体的完整字节并核对 digest，可能耗时较长。",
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

function positiveNumber(value: unknown): number | undefined {
  const numeric = Number(value);
  return Number.isFinite(numeric) && numeric > 0 ? numeric : undefined;
}

function sha256File(filePath: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = createHash("sha256");
    const input = createReadStream(filePath);
    input.on("data", (chunk) => hash.update(chunk));
    input.once("error", reject);
    input.once("end", () => resolve(hash.digest("hex")));
  });
}

export async function probeVlogEvaluationMaterial(
  material: VlogEvaluationDatasetManifest["materials"][number],
  manifestDir: string,
  verifySha256: boolean,
): Promise<VlogEvaluationMediaProbe> {
  const file = String(material?.file || "");
  const materialKey = String(material?.key || "");
  const unsafe = !isPortableVlogMaterialPath(file);
  const absolutePath = path.resolve(manifestDir, file);
  if (unsafe) {
    return {
      materialKey,
      absolutePath,
      exists: false,
      error: "路径不安全，未执行 ffprobe",
    };
  }
  if (!existsSync(absolutePath)) {
    return {
      materialKey,
      absolutePath,
      exists: false,
    };
  }
  try {
    const relativeRealPath = path.relative(
      realpathSync(manifestDir),
      realpathSync(absolutePath),
    );
    if (relativeRealPath.startsWith("..") || path.isAbsolute(relativeRealPath)) {
      return {
        materialKey,
        absolutePath,
        exists: true,
        error: "素材通过符号链接越出了数据集目录，未执行 ffprobe",
      };
    }
  } catch (error) {
    return {
      materialKey,
      absolutePath,
      exists: true,
      error: error instanceof Error ? error.message : String(error),
    };
  }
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
      materialKey,
      absolutePath,
      exists: true,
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
    const durationSec = positiveNumber(payload.format?.duration);
    const sizeBytes = positiveNumber(statSync(absolutePath).size)
      || positiveNumber(payload.format?.size);
    const reportedBitrate = positiveNumber(payload.format?.bit_rate);
    const calculatedBitrate = durationSec && sizeBytes
      ? (sizeBytes * 8) / durationSec / 1_000_000
      : undefined;
    const audioChannels = audioStreams
      .map((stream) => positiveNumber(stream.channels))
      .filter((value): value is number => value !== undefined)
      .reduce<number | undefined>(
        (maximum, value) =>
          maximum === undefined ? value : Math.max(maximum, value),
        undefined,
      );
    const sha256 = verifySha256 && /^[a-f0-9]{64}$/i.test(
      String(material.sha256 || ""),
    )
      ? await sha256File(absolutePath)
      : undefined;
    return {
      materialKey,
      absolutePath,
      exists: true,
      durationSec,
      sizeBytes,
      averageBitrateMbps: reportedBitrate
        ? reportedBitrate / 1_000_000
        : calculatedBitrate,
      width: Number(video?.width),
      height: Number(video?.height),
      fps: frameRateFromFfprobe(video?.avg_frame_rate)
        || frameRateFromFfprobe(video?.r_frame_rate),
      codec: video?.codec_name?.trim().toLocaleLowerCase() || undefined,
      bitDepth: video ? inferFfprobeBitDepth(video) : undefined,
      hasAudio: audioStreams.length > 0,
      audioChannels,
      sha256,
    };
  } catch (error) {
    return {
      materialKey,
      absolutePath,
      exists: true,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

type CliOptions = {
  manifestPath: string;
  jsonOutput: boolean;
  requireWorkload: boolean;
  requireSha256: boolean;
  verifySha256: boolean;
};

export function parseVlogEvaluationDatasetArgs(
  args: string[],
): CliOptions | "help" {
  if (args.includes("--help") || args.includes("-h")) return "help";
  const allowedFlags = new Set([
    "--json",
    "--require-workload",
    "--require-sha256",
    "--verify-sha256",
  ]);
  const positional: string[] = [];
  for (const argument of args) {
    if (argument.startsWith("-")) {
      if (!allowedFlags.has(argument)) {
        throw new Error(`未知选项：${argument}`);
      }
    } else {
      positional.push(argument);
    }
  }
  if (positional.length !== 1) {
    throw new Error("必须且只能提供一个 manifest.json。");
  }
  return {
    manifestPath: path.resolve(positional[0]),
    jsonOutput: args.includes("--json"),
    requireWorkload: args.includes("--require-workload"),
    requireSha256: args.includes("--require-sha256"),
    verifySha256: args.includes("--verify-sha256"),
  };
}

async function main(): Promise<void> {
  let options: CliOptions | "help";
  try {
    options = parseVlogEvaluationDatasetArgs(process.argv.slice(2));
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    console.error(usage());
    process.exitCode = 2;
    return;
  }
  if (options === "help") {
    console.log(usage());
    return;
  }
  const manifestPath = options.manifestPath;
  let manifest: VlogEvaluationDatasetManifest;
  try {
    manifest = JSON.parse(await readFile(manifestPath, "utf8")) as VlogEvaluationDatasetManifest;
  } catch (error) {
    console.error(`无法读取测试集 manifest：${error instanceof Error ? error.message : error}`);
    process.exitCode = 2;
    return;
  }
  const materials = Array.isArray(manifest.materials) ? manifest.materials : [];
  const probes: VlogEvaluationMediaProbe[] = [];
  for (const material of materials) {
    probes.push(await probeVlogEvaluationMaterial(
      material,
      path.dirname(manifestPath),
      options.verifySha256,
    ));
  }
  const report = validateVlogEvaluationDataset(
    manifest,
    probes,
    {
      requireFileProbes: true,
      requireMediaWorkload: options.requireWorkload,
      requireMaterialSha256:
        options.requireSha256 || options.verifySha256,
    },
  );
  if (options.jsonOutput) {
    console.log(JSON.stringify({ manifestPath, probes, report }, null, 2));
  } else {
    const mark = report.valid ? "通过" : "未通过";
    console.log(`Vlog 固定素材集校验：${mark}`);
    console.log(
      `数据集：${report.datasetId || "(无 id)"} · ${report.profile}`,
    );
    console.log(
      `素材 ${report.stats.materialCount} 条 · `
      + `总时长 ${(report.stats.totalDurationSec / 60).toFixed(1)} 分钟 · `
      + `横屏 ${report.stats.landscapeCount} · 竖屏 ${report.stats.portraitCount}`,
    );
    console.log(
      `人物标注 ${report.stats.identityLabelCount} 条 · `
      + `人物 ${report.stats.personCount} 个 · `
      + `跨 3 条以上素材 ${report.stats.crossVideoPersonCount} 个`,
    );
    for (const issue of report.issues) {
      console.log(
        `${issue.severity === "error" ? "ERROR" : "WARN"} `
        + `${issue.code}${issue.materialKey ? ` [${issue.materialKey}]` : ""}：`
        + issue.message,
      );
    }
  }
  if (!report.valid) process.exitCode = 1;
}

const invokedScriptPath = process.argv[1]
  ? path.resolve(process.argv[1])
  : "";
if (invokedScriptPath === path.resolve(fileURLToPath(import.meta.url))) {
  void main();
}
