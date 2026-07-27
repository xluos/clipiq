#!/usr/bin/env node

import { spawnSync } from "node:child_process";
import { randomFillSync, randomUUID } from "node:crypto";
import {
  closeSync,
  existsSync,
  fsyncSync,
  openSync,
  readFileSync,
  readSync,
  realpathSync,
  statfsSync,
  statSync,
  unlinkSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import {
  buildHardwareCalibrationReport,
  buildMediaWorkloadFingerprint,
  decodedMegaPixels,
  digestHardwareCalibrationReport,
  effectiveCalibrationCacheState,
  frameRateFromFfprobe,
  inferFfprobeBitDepth,
  parseFfmpegHardwareCapabilities,
  selectCompiledHardwareDecoder,
  validateHardwareCalibrationReport,
  type CalibrationCacheState,
  type CalibrationMediaMetadata,
  type CalibrationStageMeasurementInput,
  type CalibrationStorageClass,
  type HardwareSnapshot,
} from "../electron/editing/hardware-calibration";

const require = createRequire(import.meta.url);
const scriptDirectory = path.dirname(fileURLToPath(import.meta.url));
const repositoryRoot = path.resolve(scriptDirectory, "..");
const MEBIBYTE = 1_024 ** 2;
const MAX_IO_MIB = 4_096;
const DEFAULT_IO_MIB = 256;
const DEFAULT_CALIBRATION_SEC = 20;
const DEFAULT_REPETITIONS = 3;
const MAX_REPETITIONS = 9;

type DecodeMode = "none" | "software" | "hardware" | "both";

type CliOptions = {
  samplePath?: string;
  workDirectory?: string;
  outputPath?: string;
  cacheState: CalibrationCacheState;
  storageClass: CalibrationStorageClass;
  ioMib: number;
  calibrationSec: number;
  repetitions: number;
  decodeMode: DecodeMode;
  encodeHeights: number[];
  ffmpegOverride?: string;
  ffprobeOverride?: string;
  readEnabled: boolean;
  writeEnabled: boolean;
  dryRun: boolean;
  jsonOutput: boolean;
  help: boolean;
};

type ToolResult = {
  available: boolean;
  output: string;
  reason?: string;
};

function usage(): string {
  return [
    "用法：npm run vlog:calibrate-hardware -- [选项]",
    "",
    "选项：",
    "  --sample <video>               只读代表性素材",
    "  --work-dir <existing-dir>      顺序写校准的专用已有目录",
    "  --output <new-json>            以排他创建方式保存报告，不覆盖已有文件",
    "  --cache-state <cold|hot|unknown>",
    "  --storage-class <local_ssd|local_hdd|external|network|unknown>",
    `  --io-mib <1-${MAX_IO_MIB}>              顺序读写字节量，默认 ${DEFAULT_IO_MIB} MiB`,
    "  --duration <1-30>              FFmpeg 校准窗口，默认 20 秒",
    `  --repetitions <1-${MAX_REPETITIONS}>          每个性能指标重复次数，默认 ${DEFAULT_REPETITIONS}`,
    "  --decode-mode <none|software|hardware|both>",
    "  --encode-heights <720,1080>    可选代理编码高度；不传则不编码",
    "  --ffmpeg-path <path-or-command>",
    "  --ffprobe-path <path-or-command>",
    "  --skip-read                    不执行顺序读取",
    "  --skip-write                   不执行顺序写入",
    "  --dry-run                      只生成计划，不读写大块数据、不运行 FFmpeg",
    "  --json                         即使指定 --output 也把 JSON 输出到 stdout",
    "  -h, --help",
    "",
    "素材文件始终只读。顺序写只会在显式 --work-dir 下创建唯一临时文件，fsync 后立即删除。",
    "CLI 不会主动清理操作系统页缓存；cold 会降级记录为 unknown，避免把已触碰素材误报为冷缓存。",
    "hot 仍只记录操作者声明，不能单独构成正式基线。",
    "当前命令只生成 smoke：尚未实现逐次缓存证明和本地 LLM prefill/decode，不能产出 baselineEligibility=true 的正式基线。",
  ].join("\n");
}

function optionValue(
  args: string[],
  index: number,
  option: string,
): { value: string; consumedNext: boolean } | undefined {
  const argument = args[index];
  if (argument === option) {
    const value = args[index + 1];
    if (!value || value.startsWith("-")) {
      throw new Error(`${option} 缺少参数`);
    }
    return { value, consumedNext: true };
  }
  if (argument.startsWith(`${option}=`)) {
    const value = argument.slice(option.length + 1);
    if (!value) throw new Error(`${option} 缺少参数`);
    return { value, consumedNext: false };
  }
  return undefined;
}

function parseCliOptions(args: string[]): CliOptions {
  const options: CliOptions = {
    cacheState: "unknown",
    storageClass: "unknown",
    ioMib: DEFAULT_IO_MIB,
    calibrationSec: DEFAULT_CALIBRATION_SEC,
    repetitions: DEFAULT_REPETITIONS,
    decodeMode: "none",
    encodeHeights: [],
    readEnabled: true,
    writeEnabled: true,
    dryRun: false,
    jsonOutput: false,
    help: false,
  };
  for (let index = 0; index < args.length; index += 1) {
    const argument = args[index];
    if (argument === "--help" || argument === "-h") {
      options.help = true;
      continue;
    }
    if (argument === "--dry-run") {
      options.dryRun = true;
      continue;
    }
    if (argument === "--json") {
      options.jsonOutput = true;
      continue;
    }
    if (argument === "--skip-read") {
      options.readEnabled = false;
      continue;
    }
    if (argument === "--skip-write") {
      options.writeEnabled = false;
      continue;
    }
    const valueOption = [
      "--sample",
      "--work-dir",
      "--output",
      "--cache-state",
      "--storage-class",
      "--io-mib",
      "--duration",
      "--repetitions",
      "--decode-mode",
      "--encode-heights",
      "--ffmpeg-path",
      "--ffprobe-path",
    ].map((option) => ({
      option,
      match: optionValue(args, index, option),
    })).find((candidate) => candidate.match);
    if (!valueOption?.match) {
      throw new Error(`未知选项：${argument}`);
    }
    const { option, match } = valueOption;
    if (match.consumedNext) index += 1;
    const value = match.value;
    if (option === "--sample") options.samplePath = value;
    if (option === "--work-dir") options.workDirectory = value;
    if (option === "--output") options.outputPath = value;
    if (option === "--ffmpeg-path") options.ffmpegOverride = value;
    if (option === "--ffprobe-path") options.ffprobeOverride = value;
    if (option === "--cache-state") {
      if (!["cold", "hot", "unknown"].includes(value)) {
        throw new Error(`--cache-state 非法：${value}`);
      }
      options.cacheState = value as CalibrationCacheState;
    }
    if (option === "--storage-class") {
      if (
        ![
          "local_ssd",
          "local_hdd",
          "external",
          "network",
          "unknown",
        ].includes(value)
      ) {
        throw new Error(`--storage-class 非法：${value}`);
      }
      options.storageClass = value as CalibrationStorageClass;
    }
    if (option === "--decode-mode") {
      if (!["none", "software", "hardware", "both"].includes(value)) {
        throw new Error(`--decode-mode 非法：${value}`);
      }
      options.decodeMode = value as DecodeMode;
    }
    if (option === "--io-mib") {
      const numeric = Number(value);
      if (
        !Number.isInteger(numeric)
        || numeric < 1
        || numeric > MAX_IO_MIB
      ) {
        throw new Error(`--io-mib 必须为 1～${MAX_IO_MIB} 的整数`);
      }
      options.ioMib = numeric;
    }
    if (option === "--duration") {
      const numeric = Number(value);
      if (!Number.isFinite(numeric) || numeric < 1 || numeric > 30) {
        throw new Error("--duration 必须在 1～30 秒之间");
      }
      options.calibrationSec = numeric;
    }
    if (option === "--repetitions") {
      const numeric = Number(value);
      if (
        !Number.isInteger(numeric)
        || numeric < 1
        || numeric > MAX_REPETITIONS
      ) {
        throw new Error(
          `--repetitions 必须为 1～${MAX_REPETITIONS} 的整数`,
        );
      }
      options.repetitions = numeric;
    }
    if (option === "--encode-heights") {
      const heights = value.split(",")
        .map((item) => Number(item.trim()));
      if (
        heights.length === 0
        || heights.some((height) => !Number.isFinite(height))
        || heights.some((height) => ![720, 1080].includes(height))
      ) {
        throw new Error("--encode-heights 只支持 720、1080 或 720,1080");
      }
      options.encodeHeights = [...new Set(heights)].sort((a, b) => a - b);
    }
  }
  return options;
}

function readJsonFile(filePath: string): Record<string, unknown> | undefined {
  try {
    return JSON.parse(readFileSync(filePath, "utf8")) as Record<string, unknown>;
  } catch {
    return undefined;
  }
}

function installedPackageVersion(packageName: string): string | undefined {
  const packageJson = readJsonFile(
    path.join(repositoryRoot, "node_modules", packageName, "package.json"),
  );
  return typeof packageJson?.version === "string"
    ? packageJson.version
    : undefined;
}

function bundledToolPath(packageName: string): string | undefined {
  try {
    const loaded = require(packageName) as
      | string
      | { path?: string }
      | null;
    const value = typeof loaded === "string" ? loaded : loaded?.path;
    return value ? String(value) : undefined;
  } catch {
    return undefined;
  }
}

function runTool(
  executable: string | undefined,
  args: string[],
  timeoutMs = 10_000,
): ToolResult {
  if (!executable) {
    return { available: false, output: "", reason: "未找到可执行文件" };
  }
  const result = spawnSync(executable, args, {
    encoding: "utf8",
    timeout: timeoutMs,
    windowsHide: true,
    maxBuffer: 16 * MEBIBYTE,
  });
  const output = `${result.stdout || ""}\n${result.stderr || ""}`.trim();
  if (result.error || result.status !== 0) {
    return {
      available: false,
      output,
      reason: result.error?.message
        || output.split(/\r?\n/).filter(Boolean).slice(-1)[0]
        || `exit ${String(result.status)}`,
    };
  }
  return { available: true, output };
}

function firstOutputLine(result: ToolResult): string | undefined {
  return result.available
    ? result.output.split(/\r?\n/).find((line) => line.trim())?.trim()
    : undefined;
}

function gitValue(args: string[]): string | undefined {
  const result = runTool("git", args, 5_000);
  return result.available ? result.output.trim() || undefined : undefined;
}

function detectGpu(): { gpuModel?: string; vramBytes?: number } {
  const result = runTool("nvidia-smi", [
    "--query-gpu=name,memory.total",
    "--format=csv,noheader,nounits",
  ], 5_000);
  if (!result.available) return {};
  const first = result.output.split(/\r?\n/)
    .map((line) => line.trim())
    .find(Boolean);
  if (!first) return {};
  const separator = first.lastIndexOf(",");
  if (separator < 0) return { gpuModel: first };
  const gpuModel = first.slice(0, separator).trim();
  const memoryMiB = Number(first.slice(separator + 1).trim());
  return {
    gpuModel: gpuModel || undefined,
    vramBytes: Number.isFinite(memoryMiB) && memoryMiB > 0
      ? Math.round(memoryMiB * MEBIBYTE)
      : undefined,
  };
}

function detectEnvironment(
  ffmpegExecutable: string | undefined,
  ffprobeExecutable: string | undefined,
): {
  environment: Parameters<typeof buildHardwareCalibrationReport>[0]["environment"];
  hardware: HardwareSnapshot;
  warnings: string[];
  ffmpegAvailable: boolean;
  ffprobeAvailable: boolean;
} {
  const warnings: string[] = [];
  const ffmpegVersion = runTool(ffmpegExecutable, ["-version"]);
  const ffprobeVersion = runTool(ffprobeExecutable, ["-version"]);
  if (!ffmpegVersion.available) {
    warnings.push(`FFmpeg 不可用：${ffmpegVersion.reason || "未知原因"}`);
  }
  if (!ffprobeVersion.available) {
    warnings.push(`FFprobe 不可用：${ffprobeVersion.reason || "未知原因"}`);
  }
  const capabilities = ffmpegVersion.available
    ? parseFfmpegHardwareCapabilities({
      hwaccels: runTool(ffmpegExecutable, [
        "-hide_banner",
        "-hwaccels",
      ]).output,
      decoders: runTool(ffmpegExecutable, [
        "-hide_banner",
        "-decoders",
      ]).output,
      encoders: runTool(ffmpegExecutable, [
        "-hide_banner",
        "-encoders",
      ]).output,
    })
    : { compiledHardwareDecode: [], compiledHardwareEncode: [] };
  const cpus = os.cpus();
  const gpu = detectGpu();
  const rootPackage = readJsonFile(path.join(repositoryRoot, "package.json"));
  const dirtyOutput = gitValue(["status", "--porcelain"]);
  const dependencies = Object.fromEntries(
    [
      "@ffmpeg-installer/ffmpeg",
      "ffprobe-static",
      "tsx",
      "electron",
    ].flatMap((name) => {
      const version = installedPackageVersion(name);
      return version ? [[name, version] as const] : [];
    }),
  );
  return {
    environment: {
      platform: process.platform,
      arch: process.arch,
      osRelease: os.release(),
      nodeVersion: process.version,
      clipiqVersion: typeof rootPackage?.version === "string"
        ? rootPackage.version
        : undefined,
      gitCommit: gitValue(["rev-parse", "HEAD"]),
      gitDirty: dirtyOutput !== undefined ? dirtyOutput.length > 0 : undefined,
      dependencies,
      tools: {
        ffmpeg: firstOutputLine(ffmpegVersion),
        ffprobe: firstOutputLine(ffprobeVersion),
      },
    },
    hardware: {
      cpuModel: cpus[0]?.model || "unknown",
      logicalCores: cpus.length || 1,
      totalRamBytes: os.totalmem(),
      ...gpu,
      compiledHardwareDecode: capabilities.compiledHardwareDecode,
      compiledHardwareEncode: capabilities.compiledHardwareEncode,
      verifiedHardwareDecode: [],
      verifiedHardwareEncode: [],
    },
    warnings,
    ffmpegAvailable: ffmpegVersion.available,
    ffprobeAvailable: ffprobeVersion.available,
  };
}

function probeMedia(
  ffprobeExecutable: string,
  samplePath: string,
  cacheState: CalibrationCacheState,
): {
  stage: CalibrationStageMeasurementInput;
  metadata?: CalibrationMediaMetadata;
} {
  const startedAt = performance.now();
  const result = spawnSync(ffprobeExecutable, [
    "-v",
    "error",
    "-show_entries",
    "format=duration,size,bit_rate:"
      + "stream=codec_type,codec_name,width,height,avg_frame_rate,r_frame_rate,"
      + "bits_per_raw_sample,bits_per_sample,pix_fmt,profile,channels",
    "-of",
    "json",
    samplePath,
  ], {
    encoding: "utf8",
    timeout: 30_000,
    windowsHide: true,
    maxBuffer: 4 * MEBIBYTE,
  });
  const wallTimeMs = performance.now() - startedAt;
  if (result.error || result.status !== 0) {
    return {
      stage: {
        stage: "ffprobe",
        status: "failed",
        cacheState,
        wallTimeMs,
        exitCode: result.status,
        reason: result.error?.message
          || String(result.stderr || `exit ${String(result.status)}`).trim(),
      },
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
    const video = payload.streams?.find(
      (stream) => stream.codec_type === "video",
    );
    const audio = payload.streams?.filter(
      (stream) => stream.codec_type === "audio",
    ) || [];
    const durationSec = Number(payload.format?.duration);
    const sizeBytes = Number(payload.format?.size) || statSync(samplePath).size;
    const width = Number(video?.width);
    const height = Number(video?.height);
    const fps = frameRateFromFfprobe(video?.avg_frame_rate)
      || frameRateFromFfprobe(video?.r_frame_rate);
    const codec = String(video?.codec_name || "").trim();
    if (
      !(durationSec > 0)
      || !(sizeBytes > 0)
      || !(width > 0)
      || !(height > 0)
      || !fps
      || !codec
    ) {
      throw new Error("缺少有效的视频时长、大小、尺寸、帧率或 codec");
    }
    const audioChannels = audio
      .map((stream) => Number(stream.channels))
      .filter((value) => Number.isFinite(value) && value > 0)
      .reduce<number | undefined>(
        (maximum, value) =>
          maximum === undefined ? value : Math.max(maximum, value),
        undefined,
      );
    const reportedBitrate = Number(payload.format?.bit_rate);
    return {
      stage: {
        stage: "ffprobe",
        status: "completed",
        cacheState,
        wallTimeMs,
        exitCode: result.status,
      },
      metadata: {
        durationSec,
        sizeBytes,
        averageBitrateMbps: Number.isFinite(reportedBitrate)
          && reportedBitrate > 0
          ? reportedBitrate / 1_000_000
          : undefined,
        width,
        height,
        fps,
        codec,
        bitDepth: video ? inferFfprobeBitDepth(video) : undefined,
        hasAudio: audio.length > 0,
        audioChannels,
      },
    };
  } catch (error) {
    return {
      stage: {
        stage: "ffprobe",
        status: "failed",
        cacheState,
        wallTimeMs,
        exitCode: result.status,
        reason: error instanceof Error ? error.message : String(error),
      },
    };
  }
}

function measureSequentialRead(
  samplePath: string,
  requestedBytes: number,
  cacheState: CalibrationCacheState,
): CalibrationStageMeasurementInput {
  let descriptor: number | undefined;
  let bytesProcessed = 0;
  try {
    const availableBytes = statSync(samplePath).size;
    const targetBytes = Math.min(requestedBytes, availableBytes);
    if (!(targetBytes > 0)) throw new Error("素材文件为空");
    const buffer = Buffer.allocUnsafe(Math.min(4 * MEBIBYTE, targetBytes));
    descriptor = openSync(samplePath, "r");
    const startedAt = performance.now();
    while (bytesProcessed < targetBytes) {
      const bytesToRead = Math.min(buffer.length, targetBytes - bytesProcessed);
      const bytesRead = readSync(
        descriptor,
        buffer,
        0,
        bytesToRead,
        bytesProcessed,
      );
      if (bytesRead <= 0) break;
      bytesProcessed += bytesRead;
    }
    const wallTimeMs = performance.now() - startedAt;
    return {
      stage: "disk_read",
      status: bytesProcessed > 0 ? "completed" : "failed",
      cacheState,
      wallTimeMs,
      bytesProcessed,
      reason: bytesProcessed > 0 ? undefined : "未读取到数据",
    };
  } catch (error) {
    return {
      stage: "disk_read",
      status: "failed",
      cacheState,
      reason: error instanceof Error ? error.message : String(error),
    };
  } finally {
    if (descriptor !== undefined) closeSync(descriptor);
  }
}

function measureSequentialWrite(
  workDirectory: string,
  requestedBytes: number,
  cacheState: CalibrationCacheState,
): {
  stage: CalibrationStageMeasurementInput;
  cleanupWarning?: string;
} {
  const temporaryPath = path.join(
    workDirectory,
    `.clipiq-hardware-calibration-${process.pid}-${randomUUID()}.tmp`,
  );
  let descriptor: number | undefined;
  let created = false;
  let bytesProcessed = 0;
  let stage: CalibrationStageMeasurementInput;
  let cleanupWarning: string | undefined;
  try {
    const filesystem = statfsSync(workDirectory);
    const availableBytes = Number(filesystem.bavail) * Number(filesystem.bsize);
    const requiredBytes = requestedBytes * 1.5 + 64 * MEBIBYTE;
    if (availableBytes < requiredBytes) {
      stage = {
        stage: "disk_write",
        status: "skipped",
        cacheState,
        reason: `校准目录剩余空间不足，需要至少 ${Math.ceil(
          requiredBytes / MEBIBYTE,
        )} MiB`,
      };
    } else {
      const buffer = Buffer.allocUnsafe(
        Math.min(4 * MEBIBYTE, requestedBytes),
      );
      randomFillSync(buffer);
      descriptor = openSync(temporaryPath, "wx");
      created = true;
      const startedAt = performance.now();
      while (bytesProcessed < requestedBytes) {
        const bytesToWrite = Math.min(
          buffer.length,
          requestedBytes - bytesProcessed,
        );
        bytesProcessed += writeSync(
          descriptor,
          buffer,
          0,
          bytesToWrite,
        );
      }
      fsyncSync(descriptor);
      const wallTimeMs = performance.now() - startedAt;
      stage = {
        stage: "disk_write",
        status: "completed",
        cacheState,
        wallTimeMs,
        bytesProcessed,
      };
    }
  } catch (error) {
    stage = {
      stage: "disk_write",
      status: "failed",
      cacheState,
      bytesProcessed: bytesProcessed || undefined,
      reason: error instanceof Error ? error.message : String(error),
    };
  } finally {
    if (descriptor !== undefined) {
      try {
        closeSync(descriptor);
      } catch (error) {
        cleanupWarning = `校准临时文件句柄关闭失败：${
          error instanceof Error ? error.message : String(error)
        }`;
      }
    }
    if (created) {
      try {
        unlinkSync(temporaryPath);
      } catch (error) {
        stage = {
          stage: "disk_write",
          status: "failed",
          cacheState,
          bytesProcessed: bytesProcessed || undefined,
          reason: "校准临时文件未能删除",
        };
        cleanupWarning = `请人工清理校准临时文件：${temporaryPath}（${
          error instanceof Error ? error.message : String(error)
        }）`;
      }
    }
  }
  return { stage, cleanupWarning };
}

function runFfmpegStage(input: {
  ffmpegExecutable: string;
  args: string[];
  stage: CalibrationStageMeasurementInput["stage"];
  cacheState: CalibrationCacheState;
  metricKey: string;
  mediaDurationSec: number;
  megaPixelsProcessed: number;
  timeoutMs: number;
}): CalibrationStageMeasurementInput {
  const startedAt = performance.now();
  const result = spawnSync(input.ffmpegExecutable, input.args, {
    encoding: "utf8",
    timeout: input.timeoutMs,
    windowsHide: true,
    maxBuffer: 16 * MEBIBYTE,
  });
  const wallTimeMs = performance.now() - startedAt;
  if (result.error || result.status !== 0) {
    const output = `${result.stdout || ""}\n${result.stderr || ""}`.trim();
    return {
      stage: input.stage,
      status: "failed",
      cacheState: input.cacheState,
      metricKey: input.metricKey,
      wallTimeMs,
      exitCode: result.status,
      reason: result.error?.message
        || output.split(/\r?\n/).filter(Boolean).slice(-1)[0]
        || `exit ${String(result.status)}`,
    };
  }
  return {
    stage: input.stage,
    status: "completed",
    cacheState: input.cacheState,
    metricKey: input.metricKey,
    wallTimeMs,
    mediaDurationSec: input.mediaDurationSec,
    megaPixelsProcessed: input.megaPixelsProcessed,
    exitCode: result.status,
  };
}

function ffmpegTimeoutMs(durationSec: number): number {
  return Math.min(15 * 60_000, Math.max(60_000, durationSec * 30_000));
}

function decodeStage(
  ffmpegExecutable: string,
  samplePath: string,
  metadata: CalibrationMediaMetadata,
  durationSec: number,
  cacheState: CalibrationCacheState,
  hardwareDecoder?: string,
): CalibrationStageMeasurementInput {
  const actualDurationSec = Math.min(durationSec, metadata.durationSec);
  const args = [
    "-nostdin",
    "-hide_banner",
    "-loglevel",
    "error",
    ...(hardwareDecoder
      ? ["-c:v", hardwareDecoder]
      : ["-hwaccel", "none"]),
    "-ss",
    "0",
    "-t",
    String(actualDurationSec),
    "-i",
    samplePath,
    "-map",
    "0:v:0",
    "-an",
    "-sn",
    "-dn",
    "-f",
    "null",
    "-",
  ];
  const depth = metadata.bitDepth ? `${metadata.bitDepth}bit` : "unknown-bit";
  return runFfmpegStage({
    ffmpegExecutable,
    args,
    stage: hardwareDecoder
      ? "ffmpeg_decode_hardware"
      : "ffmpeg_decode_software",
    cacheState,
    metricKey: `${metadata.codec.toLocaleLowerCase()}:${depth}:${
      hardwareDecoder ? `hardware:${hardwareDecoder}` : "software"
    }`,
    mediaDurationSec: actualDurationSec,
    megaPixelsProcessed: decodedMegaPixels(metadata, actualDurationSec),
    timeoutMs: ffmpegTimeoutMs(actualDurationSec),
  });
}

function evenFloor(value: number): number {
  return Math.max(2, Math.floor(value / 2) * 2);
}

function encodeStage(
  ffmpegExecutable: string,
  samplePath: string,
  metadata: CalibrationMediaMetadata,
  durationSec: number,
  targetHeight: number,
  cacheState: CalibrationCacheState,
): CalibrationStageMeasurementInput {
  const actualDurationSec = Math.min(durationSec, metadata.durationSec);
  const scale = Math.min(1, targetHeight / metadata.height);
  const outputWidth = evenFloor(metadata.width * scale);
  const outputHeight = evenFloor(metadata.height * scale);
  return runFfmpegStage({
    ffmpegExecutable,
    args: [
      "-nostdin",
      "-hide_banner",
      "-loglevel",
      "error",
      "-ss",
      "0",
      "-t",
      String(actualDurationSec),
      "-i",
      samplePath,
      "-map",
      "0:v:0",
      "-an",
      "-sn",
      "-dn",
      "-vf",
      `scale=${outputWidth}:${outputHeight}`,
      "-c:v",
      "libx264",
      "-preset",
      "veryfast",
      "-pix_fmt",
      "yuv420p",
      "-f",
      "null",
      "-",
    ],
    stage: "ffmpeg_encode_proxy",
    cacheState,
    metricKey: `h264:${targetHeight}p:software:veryfast`,
    mediaDurationSec: actualDurationSec,
    megaPixelsProcessed: decodedMegaPixels({
      width: outputWidth,
      height: outputHeight,
      fps: metadata.fps,
    }, actualDurationSec),
    timeoutMs: ffmpegTimeoutMs(actualDurationSec),
  });
}

function plannedOrSkippedStage(input: {
  stage: CalibrationStageMeasurementInput["stage"];
  cacheState: CalibrationCacheState;
  planned: boolean;
  reason: string;
  metricKey?: string;
}): CalibrationStageMeasurementInput {
  return {
    stage: input.stage,
    status: input.planned ? "planned" : "skipped",
    cacheState: input.cacheState,
    metricKey: input.metricKey,
    reason: input.reason,
  };
}

function main(): void {
  let options: CliOptions;
  try {
    options = parseCliOptions(process.argv.slice(2));
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    console.error(usage());
    process.exitCode = 2;
    return;
  }
  if (options.help) {
    console.log(usage());
    return;
  }

  let samplePath: string | undefined;
  let workDirectory: string | undefined;
  try {
    if (options.samplePath) {
      const resolved = path.resolve(options.samplePath);
      if (!existsSync(resolved) || !statSync(resolved).isFile()) {
        throw new Error(`代表性素材不存在或不是文件：${resolved}`);
      }
      samplePath = realpathSync(resolved);
    }
    if (options.workDirectory) {
      const resolved = path.resolve(options.workDirectory);
      if (!existsSync(resolved) || !statSync(resolved).isDirectory()) {
        throw new Error(`校准工作目录不存在或不是目录：${resolved}`);
      }
      workDirectory = realpathSync(resolved);
    }
    if (options.outputPath && existsSync(path.resolve(options.outputPath))) {
      throw new Error(`输出文件已存在，不会覆盖：${path.resolve(
        options.outputPath,
      )}`);
    }
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 2;
    return;
  }

  const ffmpegExecutable = options.ffmpegOverride
    || process.env.FFMPEG_PATH
    || bundledToolPath("@ffmpeg-installer/ffmpeg")
    || "ffmpeg";
  const ffprobeExecutable = options.ffprobeOverride
    || process.env.FFPROBE_PATH
    || bundledToolPath("ffprobe-static")
    || "ffprobe";
  const detected = detectEnvironment(ffmpegExecutable, ffprobeExecutable);
  const warnings = [...detected.warnings];
  const cacheState = effectiveCalibrationCacheState(
    options.cacheState,
    "declared_only",
  );
  if (options.cacheState === "cold") {
    warnings.push(
      "请求的 cold 已降级为 unknown：当前 CLI 不会在每次测量前验证清理操作系统页缓存，且 FFprobe/顺序读会先触碰素材",
    );
  } else if (cacheState === "unknown") {
    warnings.push("cacheState 未声明；此结果不能进入正式冷/热性能基线");
  }
  if (!samplePath) {
    warnings.push("未指定 --sample；不会生成媒体工作量或读/解码/编码指标");
  }
  if (options.writeEnabled && !workDirectory) {
    warnings.push("未指定 --work-dir；顺序写校准已跳过");
  }
  if (options.storageClass === "unknown") {
    warnings.push("storageClass 未声明；跨存储类型结果不可直接比较");
  }
  warnings.push("当前 CLI 尚未运行本地模型 prefill/decode 校准");
  if (
    options.decodeMode === "hardware"
    || options.decodeMode === "both"
  ) {
    warnings.push(
      "硬件解码只会运行与素材 codec 匹配的显式 FFmpeg 硬件 decoder；不会使用可能静默回退的 hwaccel=auto",
    );
  }

  const stages: CalibrationStageMeasurementInput[] = [];
  let metadata: CalibrationMediaMetadata | undefined;
  if (options.dryRun) {
    stages.push(plannedOrSkippedStage({
      stage: "ffprobe",
      cacheState,
      planned: Boolean(samplePath && detected.ffprobeAvailable),
      reason: samplePath
        ? "dry-run 未执行 FFprobe"
        : "未指定代表性素材",
    }));
  } else if (samplePath && detected.ffprobeAvailable) {
    const probed = probeMedia(
      ffprobeExecutable,
      samplePath,
      cacheState,
    );
    stages.push(probed.stage);
    metadata = probed.metadata;
  } else {
    stages.push(plannedOrSkippedStage({
      stage: "ffprobe",
      cacheState,
      planned: false,
      reason: samplePath ? "FFprobe 不可用" : "未指定代表性素材",
    }));
  }

  const requestedBytes = options.ioMib * MEBIBYTE;
  if (options.dryRun) {
    stages.push(plannedOrSkippedStage({
      stage: "disk_read",
      cacheState,
      planned: Boolean(options.readEnabled && samplePath),
      reason: options.readEnabled
        ? "dry-run 未读取素材"
        : "已通过 --skip-read 禁用",
    }));
  } else if (options.readEnabled && samplePath) {
    for (let repetition = 0; repetition < options.repetitions; repetition += 1) {
      stages.push(measureSequentialRead(
        samplePath,
        requestedBytes,
        cacheState,
      ));
    }
  } else {
    stages.push(plannedOrSkippedStage({
      stage: "disk_read",
      cacheState,
      planned: false,
      reason: options.readEnabled
        ? "未指定代表性素材"
        : "已通过 --skip-read 禁用",
    }));
  }

  if (options.dryRun) {
    stages.push(plannedOrSkippedStage({
      stage: "disk_write",
      cacheState,
      planned: Boolean(options.writeEnabled && workDirectory),
      reason: options.writeEnabled
        ? "dry-run 未创建校准临时文件"
        : "已通过 --skip-write 禁用",
    }));
  } else if (options.writeEnabled && workDirectory) {
    for (let repetition = 0; repetition < options.repetitions; repetition += 1) {
      const writeResult = measureSequentialWrite(
        workDirectory,
        requestedBytes,
        cacheState,
      );
      stages.push(writeResult.stage);
      if (writeResult.cleanupWarning) warnings.push(writeResult.cleanupWarning);
    }
  } else {
    stages.push(plannedOrSkippedStage({
      stage: "disk_write",
      cacheState,
      planned: false,
      reason: options.writeEnabled
        ? "未指定专用 --work-dir"
        : "已通过 --skip-write 禁用",
    }));
  }

  const explicitHardwareDecoder = metadata
    ? selectCompiledHardwareDecoder(
      metadata.codec,
      detected.hardware.compiledHardwareDecode || [],
    )
    : undefined;
  for (const hardware of [false, true]) {
    const requested = options.decodeMode === "both"
      || options.decodeMode === (hardware ? "hardware" : "software");
    const stage = hardware
      ? "ffmpeg_decode_hardware" as const
      : "ffmpeg_decode_software" as const;
    if (options.dryRun) {
      stages.push(plannedOrSkippedStage({
        stage,
        cacheState,
        planned: Boolean(
          requested && samplePath && detected.ffmpegAvailable,
        ),
        reason: requested
          ? "dry-run 未执行 FFmpeg 解码"
          : "未请求该解码模式",
      }));
    } else if (
      requested
      && samplePath
      && metadata
      && detected.ffmpegAvailable
      && (!hardware || explicitHardwareDecoder)
    ) {
      for (
        let repetition = 0;
        repetition < options.repetitions;
        repetition += 1
      ) {
        stages.push(decodeStage(
          ffmpegExecutable,
          samplePath,
          metadata,
          options.calibrationSec,
          cacheState,
          hardware ? explicitHardwareDecoder : undefined,
        ));
      }
    } else {
      stages.push(plannedOrSkippedStage({
        stage,
        cacheState,
        planned: false,
        reason: !requested
          ? "未请求该解码模式"
          : !samplePath
            ? "未指定代表性素材"
            : !detected.ffmpegAvailable
              ? "FFmpeg 不可用"
              : !metadata
                ? "FFprobe 元数据不可用"
                : hardware
                  ? `FFmpeg 未编译与 ${metadata.codec} 匹配的显式硬件 decoder；未使用 hwaccel=auto`
                  : "软件解码不可用",
      }));
    }
  }

  if (options.encodeHeights.length === 0) {
    stages.push(plannedOrSkippedStage({
      stage: "ffmpeg_encode_proxy",
      cacheState,
      planned: false,
      reason: "未通过 --encode-heights 请求代理编码",
    }));
  } else {
    for (const height of options.encodeHeights) {
      if (options.dryRun) {
        stages.push(plannedOrSkippedStage({
          stage: "ffmpeg_encode_proxy",
          cacheState,
          planned: Boolean(samplePath && detected.ffmpegAvailable),
          metricKey: `h264:${height}p:software:veryfast`,
          reason: "dry-run 未执行 FFmpeg 编码",
        }));
      } else if (
        samplePath
        && metadata
        && detected.ffmpegAvailable
      ) {
        for (
          let repetition = 0;
          repetition < options.repetitions;
          repetition += 1
        ) {
          stages.push(encodeStage(
            ffmpegExecutable,
            samplePath,
            metadata,
            options.calibrationSec,
            height,
            cacheState,
          ));
        }
      } else {
        stages.push(plannedOrSkippedStage({
          stage: "ffmpeg_encode_proxy",
          cacheState,
          planned: false,
          metricKey: `h264:${height}p:software:veryfast`,
          reason: !samplePath
            ? "未指定代表性素材"
            : !detected.ffmpegAvailable
              ? "FFmpeg 不可用"
              : "FFprobe 元数据不可用",
        }));
      }
    }
  }

  const verifiedHardwareDecode = explicitHardwareDecoder
    && stages.some((stage) =>
      stage.stage === "ffmpeg_decode_hardware"
      && stage.status === "completed"
      && stage.metricKey?.endsWith(`:hardware:${explicitHardwareDecoder}`)
    )
    ? [explicitHardwareDecoder]
    : [];
  const report = buildHardwareCalibrationReport({
    generatedAt: new Date().toISOString(),
    dryRun: options.dryRun,
    cacheState,
    cacheControl: "declared_only",
    calibrationWindowSec: options.calibrationSec,
    sample: samplePath
      ? {
        basename: path.basename(samplePath),
        sourceSizeBytes: statSync(samplePath).size,
      }
      : {},
    environment: detected.environment,
    mediaWorkload: metadata
      ? buildMediaWorkloadFingerprint(metadata, {
        storageClass: options.storageClass,
      })
      : undefined,
    hardware: {
      ...detected.hardware,
      verifiedHardwareDecode,
      verifiedHardwareEncode: [],
    },
    stages,
    warnings,
  });
  const reportDigestSha256 = digestHardwareCalibrationReport(report);
  const finalReport = { ...report, reportDigestSha256 };
  const validation = validateHardwareCalibrationReport(finalReport);
  if (!validation.valid) {
    console.error(validation.errors.join("\n"));
    process.exitCode = 1;
    return;
  }

  const prettyJson = `${JSON.stringify(finalReport, null, 2)}\n`;
  if (options.outputPath) {
    try {
      const outputPath = path.resolve(options.outputPath);
      writeFileSync(outputPath, prettyJson, {
        encoding: "utf8",
        flag: "wx",
      });
      if (!options.jsonOutput) {
        console.log(`硬件校准报告：${outputPath}`);
        console.log(`digest sha256:${reportDigestSha256}`);
      }
    } catch (error) {
      console.error(error instanceof Error ? error.message : String(error));
      process.exitCode = 2;
      return;
    }
  }
  if (!options.outputPath || options.jsonOutput) {
    process.stdout.write(prettyJson);
  }
  if (finalReport.stages.some((stage) => stage.status === "failed")) {
    process.exitCode = 1;
  }
}

main();
