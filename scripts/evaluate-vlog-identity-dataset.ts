#!/usr/bin/env node

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, realpathSync } from "node:fs";
import {
  mkdir,
  mkdtemp,
  readFile,
  rm,
  stat,
} from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { performance } from "node:perf_hooks";
import path from "node:path";
import { createRequire } from "node:module";
import { DatabaseSync } from "node:sqlite";
import {
  buildIdentityGroundTruthFromDataset,
  validateVlogEvaluationDataset,
  type VlogEvaluationDatasetManifest,
} from "../electron/editing/vlog-evaluation-dataset";
import {
  evaluateIdentityGroundTruth,
  type VlogQualityEvaluationReport,
} from "../electron/editing/vlog-quality-evaluator";
import type { FaceAnalysisFrame } from "../electron/identity/face-analysis-provider";
import { runPersonAppearanceAnalysis } from "../electron/identity/person-analysis-pipeline";
import { SFACE_AUTO_IDENTITY_POLICY } from "../electron/identity/person-identity-assignment";
import { YuNetFaceAnalysisProvider } from "../electron/identity/yunet-provider";
import {
  SFaceEmbedder,
} from "../electron/identity/sface-embedder";
import {
  AuraFaceEmbedder,
} from "../electron/identity/auraface-embedder";
import type { FaceEmbeddingProvider } from "../electron/identity/face-embedding-provider";
import {
  evaluateIdentityClustering,
  type IdentityClusteringMetrics,
} from "../electron/identity/identity-clustering-metrics";
import { createIdentityRepository } from "../electron/repositories/identity-repository";

type IdentityEvaluationReport = {
  valid: boolean;
  gateEligible: boolean;
  measurementComplete: boolean;
  labelSource: "human_ground_truth" | "historical_predictions";
  generatedAt: string;
  datasetId: string;
  manifestPath: string;
  policy: typeof SFACE_AUTO_IDENTITY_POLICY;
  models: {
    yunet: { file: string; sha256: string };
    embedding: {
      id: string;
      file: string;
      sha256: string;
      bytes: number;
      licenseName?: string;
      sourceUrl?: string;
      input: string;
      output: string;
    };
  };
  stats: {
    materialCount: number;
    identityLabelCount: number;
    extractedFrameCount: number;
    appearanceCount: number;
    embeddingAppearanceCount: number;
    assignedAppearanceCount: number;
    matchedExistingTrackCount: number;
    predictedPersonCount: number;
  };
  identity: VlogQualityEvaluationReport["identity"];
  clustering: IdentityClusteringMetrics;
  performance: {
    embeddingInferenceCount: number;
    meanEmbeddingInferenceMs: number | null;
    p95EmbeddingInferenceMs: number | null;
    totalEmbeddingInferenceMs: number;
    totalDatasetMs: number;
    meanMaterialMs: number | null;
    peakRssBytes: number;
    materialDurationsMs: Array<{ materialKey: string; durationMs: number }>;
  };
  unmappedMaterialKeys: string[];
  unmatchedLabelIds: string[];
};

type EmbeddingProviderKey = "sface" | "auraface" | "arcface-r100";

const ARCFACE_R100_DESCRIPTOR = {
  id: "onnx-model-zoo-arcface-r100-opset8",
  role: "embedding" as const,
  version: "8",
  sourceUrl: "https://github.com/onnx/models/tree/main/validated/vision/body_analysis/arcface",
  licenseName: "Apache-2.0",
  productionUse: "allowed" as const,
};
const ARCFACE_R100_SHA256 = "f3a6bc281e72f88862f5748b53be3d76b3b48f8f1ab1f4a537941bdc4e1b01da";
const ARCFACE_R100_BYTES = 261_036_388;

class MeasuredEmbeddingProvider implements FaceEmbeddingProvider {
  readonly descriptor;
  readonly durationsMs: number[] = [];
  peakRssBytes = process.memoryUsage().rss;

  constructor(private readonly delegate: FaceEmbeddingProvider) {
    this.descriptor = delegate.descriptor;
  }

  getReadiness() {
    return this.delegate.getReadiness();
  }

  async embed(
    rgba: Uint8Array,
    imageWidth: number,
    imageHeight: number,
    landmarks: Array<{ x: number; y: number }>,
  ): Promise<number[]> {
    const startedAt = performance.now();
    try {
      return await this.delegate.embed(rgba, imageWidth, imageHeight, landmarks);
    } finally {
      this.durationsMs.push(performance.now() - startedAt);
      this.peakRssBytes = Math.max(this.peakRssBytes, process.memoryUsage().rss);
    }
  }
}

const require = createRequire(import.meta.url);
const ffmpegStatic = require("ffmpeg-static") as string | null;

function usage(): string {
  return [
    "用法：npm run vlog:evaluate-identity-dataset -- <manifest.json> [选项]",
    "",
    "选项：",
    "  --yunet-model <path>  YuNet ONNX 路径",
    "  --provider <name>      sface（默认）、auraface 或 arcface-r100",
    "  --embedding-model <path>  当前 provider 的 ONNX 路径",
    "  --sface-model <path>   兼容旧命令，等价于 --provider sface --embedding-model",
    "  --threshold <number>  临时覆盖自动复用阈值",
    "  --historical-replay   允许回放历史人物标签；输出不具备上线门禁资格",
    "  --frame-cache <dir>   复用历史回放抽帧，避免阈值扫描重复解码",
    "  --json                输出机器可读 JSON",
    "",
    "每个人物真值时间窗只抽中间一帧，走生产 YuNet → Embedding →",
    "Tracker → Assignment → 临时 SQLite。不会修改 ClipIQ 业务数据库，",
    "临时帧和身份向量在结束后删除。",
  ].join("\n");
}

function optionValue(args: string[], name: string): string | undefined {
  const index = args.indexOf(name);
  if (index < 0) return undefined;
  const value = args[index + 1];
  if (!value || value.startsWith("--")) {
    throw new Error(`${name} 缺少参数`);
  }
  return value;
}

function defaultModelPath(model: "yunet" | EmbeddingProviderKey): string {
  const file = model === "yunet"
    ? "face_detection_yunet_2023mar.onnx"
    : model === "sface"
      ? "face_recognition_sface_2021dec.onnx"
      : model === "auraface"
        ? "glintr100.onnx"
        : "arcfaceresnet100-8.onnx";
  const modelRoot = process.platform === "win32"
    ? path.join(process.env.LOCALAPPDATA || homedir(), "AIModels")
    : process.platform === "darwin"
      ? path.join(homedir(), "Library", "Application Support", "AIModels")
      : path.join(homedir(), ".local", "share", "AIModels");
  return path.join(modelRoot, model, file);
}

function embeddingProvider(
  key: EmbeddingProviderKey,
  modelPath: string,
): FaceEmbeddingProvider {
  if (key === "sface") return new SFaceEmbedder(modelPath);
  if (key === "auraface") return new AuraFaceEmbedder(modelPath);
  return new AuraFaceEmbedder(modelPath, {
    descriptor: ARCFACE_R100_DESCRIPTOR,
    expectedSha256: ARCFACE_R100_SHA256,
    expectedBytes: ARCFACE_R100_BYTES,
    inputNormalization: "raw_rgb",
  });
}

function percentile(values: number[], percentileValue: number): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((left, right) => left - right);
  const index = Math.min(
    sorted.length - 1,
    Math.max(0, Math.ceil(sorted.length * percentileValue) - 1),
  );
  return sorted[index];
}

async function requireModelFile(filePath: string, displayName: string): Promise<void> {
  const metadata = await stat(filePath).catch(() => null);
  if (!metadata?.isFile() || metadata.size <= 0) {
    throw new Error(`${displayName} 模型文件不存在：${filePath}`);
  }
}

async function sha256File(filePath: string): Promise<string> {
  return createHash("sha256")
    .update(await readFile(filePath))
    .digest("hex");
}

function materialPath(manifestDir: string, relativePath: string): string {
  if (
    !relativePath
    || relativePath.includes("\0")
    || path.isAbsolute(relativePath)
    || relativePath.split(/[\\/]/).includes("..")
  ) {
    throw new Error(`素材路径不安全：${relativePath || "(空)"}`);
  }
  const absolutePath = path.resolve(manifestDir, relativePath);
  if (!existsSync(absolutePath)) {
    throw new Error(`素材文件不存在：${absolutePath}`);
  }
  const relativeRealPath = path.relative(
    realpathSync(manifestDir),
    realpathSync(absolutePath),
  );
  if (relativeRealPath.startsWith("..") || path.isAbsolute(relativeRealPath)) {
    throw new Error(`素材通过符号链接越出数据集目录：${relativePath}`);
  }
  return absolutePath;
}

function extractFrame(
  ffmpegPath: string,
  inputPath: string,
  outputPath: string,
  timeSec: number,
): void {
  const result = spawnSync(ffmpegPath, [
    "-hide_banner",
    "-loglevel",
    "error",
    "-ss",
    String(timeSec),
    "-i",
    inputPath,
    "-frames:v",
    "1",
    "-vf",
    "scale=640:-2",
    "-q:v",
    "4",
    outputPath,
  ], {
    encoding: "utf8",
    timeout: 30_000,
    maxBuffer: 4 * 1024 * 1024,
  });
  if (result.error || result.status !== 0) {
    throw new Error(
      result.error?.message
      || String(result.stderr || `ffmpeg exit ${result.status}`).trim(),
    );
  }
}

function formatRate(value: number | null): string {
  return value == null ? "未评估" : `${(value * 100).toFixed(1)}%`;
}

async function evaluate(
  manifestPath: string,
  options: {
    yunetModelPath: string;
    embeddingProviderKey: EmbeddingProviderKey;
    embeddingModelPath: string;
    threshold?: number;
    historicalReplay?: boolean;
    frameCacheDir?: string;
  },
): Promise<IdentityEvaluationReport> {
  const manifest = JSON.parse(
    await readFile(manifestPath, "utf8"),
  ) as VlogEvaluationDatasetManifest;
  if ((manifest.profile || "full_vlog") !== "identity_bootstrap") {
    throw new Error("人物身份评测只接受 profile=identity_bootstrap 的固定集");
  }
  const contract = validateVlogEvaluationDataset(manifest);
  const replayOnlyIssueCodes = new Set([
    "MATERIAL_COUNT_OUT_OF_RANGE",
    "SHOT_ROLE_MISSING",
    "CHINESE_PATH_MISSING",
    "SPACE_PATH_MISSING",
    "IDENTITY_VARIATION_MISSING",
  ]);
  const blockingIssues = contract.issues.filter((issue) =>
    issue.severity === "error"
    && (!options.historicalReplay || !replayOnlyIssueCodes.has(issue.code)));
  if (blockingIssues.length > 0) {
    throw new Error(
      blockingIssues
        .map((issue) => `${issue.code}：${issue.message}`)
        .join("\n"),
    );
  }
  if (
    options.historicalReplay
    && !manifest.id.startsWith("clipiq-person-identity-historical-replay-")
  ) {
    throw new Error("--historical-replay 只接受明确标记的历史人物回放集");
  }
  if (options.frameCacheDir && !options.historicalReplay) {
    throw new Error("--frame-cache 只允许用于 --historical-replay");
  }
  await Promise.all([
    requireModelFile(options.yunetModelPath, "YuNet"),
    requireModelFile(options.embeddingModelPath, options.embeddingProviderKey),
  ]);
  const ffmpegPath = ffmpegStatic;
  if (!ffmpegPath || !existsSync(ffmpegPath)) {
    throw new Error("未找到 ffmpeg-static");
  }

  const ownsFrameDir = !options.frameCacheDir;
  const frameDir = options.frameCacheDir
    ? path.resolve(options.frameCacheDir)
    : await mkdtemp(path.join(tmpdir(), "clipiq-identity-evaluation-"));
  await mkdir(frameDir, { recursive: true });
  const database = new DatabaseSync(":memory:");
  const repository = createIdentityRepository(database);
  const policy = {
    ...SFACE_AUTO_IDENTITY_POLICY,
    ...(options.threshold == null
      ? {}
      : { autoMergeThreshold: options.threshold }),
  };
  const measuredEmbedder = new MeasuredEmbeddingProvider(embeddingProvider(
    options.embeddingProviderKey,
    options.embeddingModelPath,
  ));
  const provider = new YuNetFaceAnalysisProvider({
    modelPath: options.yunetModelPath,
    embeddingProvider: measuredEmbedder,
  });
  const videoIdByMaterialKey: Record<string, string> = {};
  let extractedFrameCount = 0;
  let matchedExistingTrackCount = 0;
  const datasetStartedAt = performance.now();
  const materialDurationsMs: Array<{ materialKey: string; durationMs: number }> = [];
  let peakRssBytes = process.memoryUsage().rss;

  try {
    const manifestDir = path.dirname(manifestPath);
    for (const [materialIndex, material] of manifest.materials.entries()) {
      const materialStartedAt = performance.now();
      const videoId = `evaluation:${manifest.id}:${material.key}`;
      videoIdByMaterialKey[material.key] = videoId;
      const inputPath = materialPath(manifestDir, material.file);
      const labels = Array.isArray(material.identities) ? material.identities : [];
      const frames: FaceAnalysisFrame[] = labels.map(
        (label, labelIndex) => {
          const timeSec = (label.startSec + label.endSec) / 2;
          const imagePath = path.join(
            frameDir,
            `${String(materialIndex + 1).padStart(2, "0")}-`
            + `${String(labelIndex + 1).padStart(2, "0")}.jpg`,
          );
          if (!existsSync(imagePath)) {
            extractFrame(ffmpegPath, inputPath, imagePath, timeSec);
          }
          extractedFrameCount += 1;
          return {
            videoId,
            frameId: `${videoId}:identity-label:${label.id}`,
            timeSec,
            evidenceStartSec: label.startSec,
            evidenceEndSec: label.endSec,
            shotId: `${videoId}:evaluation-shot`,
            imagePath,
          };
        },
      );
      const result = await runPersonAppearanceAnalysis({
        videoId,
        frames,
        provider,
        repository,
        usePolicy: { environment: "production" },
        identityPolicy: policy,
      });
      if (result.status !== "completed") {
        throw new Error(`${material.key} 人物分析不可用：${result.reason || "未知原因"}`);
      }
      matchedExistingTrackCount += result.matchedExistingPersonCount;
      materialDurationsMs.push({
        materialKey: material.key,
        durationMs: performance.now() - materialStartedAt,
      });
      peakRssBytes = Math.max(
        peakRssBytes,
        measuredEmbedder.peakRssBytes,
        process.memoryUsage().rss,
      );
    }

    const appearances = repository.listAppearanceEvidence();
    const groundTruth = buildIdentityGroundTruthFromDataset({
      manifest,
      appearances,
      videoIdByMaterialKey,
    });
    const identity = evaluateIdentityGroundTruth(groundTruth.items);
    const clustering = evaluateIdentityClustering(groundTruth.items);
    const measurementComplete = identity.status === "measured"
      && identity.matchedSamePairCount > 0
      && identity.falseMergePairCount === 0
      && groundTruth.unmappedMaterialKeys.length === 0
      && groundTruth.unmatchedLabelIds.length === 0;
    const gateEligible = !options.historicalReplay;
    const valid = gateEligible && measurementComplete;
    const [yunetSha256, embeddingSha256, embeddingMetadata] = await Promise.all([
      sha256File(options.yunetModelPath),
      sha256File(options.embeddingModelPath),
      stat(options.embeddingModelPath),
    ]);
    const embeddingDurations = measuredEmbedder.durationsMs;
    const totalEmbeddingInferenceMs = embeddingDurations.reduce(
      (sum, duration) => sum + duration,
      0,
    );
    return {
      valid,
      gateEligible,
      measurementComplete,
      labelSource: options.historicalReplay
        ? "historical_predictions"
        : "human_ground_truth",
      generatedAt: new Date().toISOString(),
      datasetId: manifest.id,
      manifestPath,
      policy,
      models: {
        yunet: {
          file: path.basename(options.yunetModelPath),
          sha256: yunetSha256,
        },
        embedding: {
          id: measuredEmbedder.descriptor.id,
          file: path.basename(options.embeddingModelPath),
          sha256: embeddingSha256,
          bytes: embeddingMetadata.size,
          licenseName: measuredEmbedder.descriptor.licenseName,
          sourceUrl: measuredEmbedder.descriptor.sourceUrl,
          input: options.embeddingProviderKey === "sface"
            ? "SFace 112×112 RGB NCHW, 0..255"
            : options.embeddingProviderKey === "arcface-r100"
              ? "ArcFace 112×112 RGB NCHW, 0..255"
              : "ArcFace 112×112 RGB NCHW, (pixel-127.5)/127.5",
          output: options.embeddingProviderKey === "sface"
            ? "128 维 L2-normalized"
            : "512 维 L2-normalized",
        },
      },
      stats: {
        materialCount: manifest.materials.length,
        identityLabelCount: manifest.materials.reduce(
          (sum, material) =>
            sum + (Array.isArray(material.identities) ? material.identities.length : 0),
          0,
        ),
        extractedFrameCount,
        appearanceCount: appearances.length,
        embeddingAppearanceCount: appearances.filter(
          (appearance) => Boolean(appearance.embedding?.length),
        ).length,
        assignedAppearanceCount: appearances.filter(
          (appearance) => Boolean(appearance.personId),
        ).length,
        matchedExistingTrackCount,
        predictedPersonCount: repository.listPeople().length,
      },
      identity,
      clustering,
      performance: {
        embeddingInferenceCount: embeddingDurations.length,
        meanEmbeddingInferenceMs: embeddingDurations.length > 0
          ? totalEmbeddingInferenceMs / embeddingDurations.length
          : null,
        p95EmbeddingInferenceMs: percentile(embeddingDurations, 0.95),
        totalEmbeddingInferenceMs,
        totalDatasetMs: performance.now() - datasetStartedAt,
        meanMaterialMs: materialDurationsMs.length > 0
          ? materialDurationsMs.reduce((sum, item) => sum + item.durationMs, 0)
            / materialDurationsMs.length
          : null,
        peakRssBytes,
        materialDurationsMs,
      },
      unmappedMaterialKeys: groundTruth.unmappedMaterialKeys,
      unmatchedLabelIds: groundTruth.unmatchedLabelIds,
    };
  } finally {
    database.close();
    if (ownsFrameDir) {
      await rm(frameDir, { recursive: true, force: true });
    }
  }
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  if (args.includes("--help") || args.includes("-h")) {
    console.log(usage());
    return;
  }
  try {
    const manifestArg = args.find((arg, index) =>
      !arg.startsWith("-")
      && ![
        "--yunet-model",
        "--provider",
        "--embedding-model",
        "--sface-model",
        "--threshold",
        "--frame-cache",
      ].includes(args[index - 1] || ""));
    if (!manifestArg) {
      console.error(usage());
      process.exitCode = 2;
      return;
    }
    const thresholdText = optionValue(args, "--threshold");
    const threshold = thresholdText == null ? undefined : Number(thresholdText);
    if (threshold != null && (!Number.isFinite(threshold) || threshold < -1 || threshold > 1)) {
      throw new Error("--threshold 必须是 -1～1 的有限数值");
    }
    const providerText = optionValue(args, "--provider") || "sface";
    if (!["sface", "auraface", "arcface-r100"].includes(providerText)) {
      throw new Error("--provider 必须是 sface、auraface 或 arcface-r100");
    }
    const embeddingProviderKey = providerText as EmbeddingProviderKey;
    if (embeddingProviderKey !== "sface" && threshold == null) {
      throw new Error(`${embeddingProviderKey} 尚无生产阈值，评测必须显式提供 --threshold`);
    }
    const legacySfacePath = optionValue(args, "--sface-model");
    if (legacySfacePath && embeddingProviderKey !== "sface") {
      throw new Error("--sface-model 只能与 --provider sface 同时使用");
    }
    const report = await evaluate(path.resolve(manifestArg), {
      yunetModelPath: path.resolve(
        optionValue(args, "--yunet-model") || defaultModelPath("yunet"),
      ),
      embeddingProviderKey,
      embeddingModelPath: path.resolve(
        optionValue(args, "--embedding-model")
        || legacySfacePath
        || defaultModelPath(embeddingProviderKey),
      ),
      threshold,
      historicalReplay: args.includes("--historical-replay"),
      frameCacheDir: optionValue(args, "--frame-cache"),
    });
    if (args.includes("--json")) {
      console.log(JSON.stringify(report, null, 2));
    } else {
      console.log(`人物身份固定集评测：${report.valid ? "通过" : "未通过"}`);
      console.log(
        `数据集：${report.datasetId} · ${report.stats.materialCount} 条素材 · `
        + `${report.stats.identityLabelCount} 个人物标注`,
      );
      console.log(
        `${report.models.embedding.id} 阈值 ${report.policy.autoMergeThreshold} · `
        + `有效向量 ${report.stats.embeddingAppearanceCount}/`
        + `${report.stats.identityLabelCount} · `
        + `预测人物 ${report.stats.predictedPersonCount} 个`,
      );
      console.log(
        `同人物 pair ${report.identity.matchedSamePairCount}/`
        + `${report.identity.crossVideoExpectedPairCount} · `
        + `召回 ${formatRate(report.identity.recall)}`,
      );
      console.log(
        `预测同人 pair ${report.identity.predictedSamePairCount} · `
        + `错误合并 ${report.identity.falseMergePairCount} · `
        + `精确率 ${formatRate(report.identity.precision)}`,
      );
      console.log(
        `B-Cubed F1 ${formatRate(report.clustering.bCubedF1)} · `
        + `碎片人物 ${report.clustering.fragmentedExpectedPersonCount}/`
        + `${report.clustering.expectedPersonCount} · `
        + `singleton ${report.clustering.singletonPredictedPersonCount}`,
      );
      console.log(
        `每脸 ${report.performance.meanEmbeddingInferenceMs?.toFixed(1) || "n/a"} ms · `
        + `P95 ${report.performance.p95EmbeddingInferenceMs?.toFixed(1) || "n/a"} ms · `
        + `峰值内存 ${(report.performance.peakRssBytes / 1024 ** 2).toFixed(0)} MB · `
        + `模型 ${(report.models.embedding.bytes / 1024 ** 2).toFixed(1)} MB`,
      );
      if (report.unmatchedLabelIds.length > 0) {
        console.log(`未命中标注：${report.unmatchedLabelIds.join("、")}`);
      }
    }
    if (!report.valid) process.exitCode = 1;
  } catch (error) {
    console.error(
      `人物身份固定集评测失败：${error instanceof Error ? error.message : String(error)}`,
    );
    process.exitCode = 2;
  }
}

void main();
