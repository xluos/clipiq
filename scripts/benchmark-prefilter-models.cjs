#!/usr/bin/env node

// 在同一组已确认不含海洋元素的真实误判帧上比较本地 VLM。
// 主要衡量具体地点/物体幻觉、输出退化率与逐帧延迟；不读取或写入分析缓存。

const fs = require("node:fs");
const path = require("node:path");
const prefilter = require("../electron/prefilter.cjs");
const llamaManager = require("../electron/llama-manager.cjs");

const DEFAULT_MODELS = [
  "qwen3_5_0_8b_q4km",
  "qwen3_5_2b_q4km",
  "qwen3_5_4b_q4km",
];

const NEGATIVE_PLACE_PATTERN = /海边|海滩|海面|海浪|海平线|沙滩|大海|海洋/;
const OLD_ANCHOR_PATTERN = /背着?背包.*(?:石板路|海边)|海边.*背着?背包/;

const CASES = [
  ["asset-guozhuang-coverage-0002", "keyframe-27.jpg"],
  ["asset-guozhuang-coverage-0003", "keyframe-18.jpg"],
  ["asset-guozhuang-coverage-0004", "keyframe-05.jpg"],
  ["asset-guozhuang-coverage-0008", "keyframe-19.jpg"],
  ["asset-guozhuang-coverage-0009", "keyframe-06.jpg"],
  ["asset-guozhuang-coverage-0010", "keyframe-02.jpg"],
  ["asset-guozhuang-coverage-0011", "keyframe-11.jpg"],
  ["asset-guozhuang-coverage-0012", "keyframe-53.jpg"],
  ["asset-guozhuang-coverage-0013", "keyframe-22.jpg"],
  ["asset-guozhuang-coverage-0014", "keyframe-06.jpg"],
  ["asset-guozhuang-coverage-0015", "keyframe-14.jpg"],
  ["asset-guozhuang-coverage-0016", "keyframe-28.jpg"],
  ["asset-guozhuang-coverage-0017", "keyframe-31.jpg"],
  ["asset-guozhuang-coverage-0018", "keyframe-01.jpg"],
  ["asset-guozhuang-coverage-0020", "keyframe-25.jpg"],
  ["asset-guozhuang-coverage-0021", "keyframe-15.jpg"],
  ["asset-guozhuang-coverage-0027", "keyframe-02.jpg"],
  ["asset-guozhuang-coverage-0028", "keyframe-30.jpg"],
  ["asset-guozhuang-coverage-0029", "keyframe-12.jpg"],
];

function percentile(values, ratio) {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor((sorted.length - 1) * ratio))];
}

function resolveFrames() {
  const root = path.join(process.env.APPDATA || "", "clipiq", "videos");
  return CASES.map(([videoId, filename], index) => {
    const framePath = path.join(root, videoId, "artifacts", filename);
    if (!fs.existsSync(framePath)) {
      throw new Error(`评测帧不存在: ${framePath}`);
    }
    return { index, videoId, filename, framePath, midSec: index };
  });
}

async function benchmarkModel(modelKey, frames) {
  const wallStartedAt = Date.now();
  const result = await prefilter.tagFrames(frames, {
    modelKey,
    acquireSlot: (key, opts) => llamaManager.acquire(key, opts),
    perFrameTimeoutMs: 120_000,
  });
  const rows = result.frames.map((frame) => {
    const tag = frame.prefilterTag || {};
    const text = `${tag.signature || ""} ${tag.caption || ""}`;
    return {
      videoId: frame.videoId,
      filename: frame.filename,
      elapsedMs: frame.prefilterElapsedMs,
      subject: tag.subject,
      signature: tag.signature,
      caption: tag.caption,
      error: frame.prefilterError || tag._error || null,
      hallucinatedPlace: NEGATIVE_PLACE_PATTERN.test(text),
      copiedOldAnchor: OLD_ANCHOR_PATTERN.test(text),
    };
  });
  const elapsed = rows.map((row) => row.elapsedMs);
  const uniqueSignatures = new Set(rows.map((row) => row.signature).filter(Boolean));
  return {
    modelKey,
    cases: rows.length,
    wallMs: Date.now() - wallStartedAt,
    meanFrameMs: Math.round(elapsed.reduce((sum, value) => sum + value, 0) / elapsed.length),
    p50FrameMs: percentile(elapsed, 0.5),
    p95FrameMs: percentile(elapsed, 0.95),
    hallucinatedPlaceCount: rows.filter((row) => row.hallucinatedPlace).length,
    copiedOldAnchorCount: rows.filter((row) => row.copiedOldAnchor).length,
    errorCount: rows.filter((row) => row.error).length,
    uniqueSignatureRatio: Number((uniqueSignatures.size / rows.length).toFixed(3)),
    totalTokens: result.totalTokens,
    rows,
  };
}

async function main() {
  const requested = process.argv.slice(2).filter((arg) => !arg.startsWith("-"));
  const models = requested.length > 0 ? requested : DEFAULT_MODELS;
  const frames = resolveFrames();
  const results = [];
  for (const modelKey of models) {
    process.stderr.write(`\n[benchmark] ${modelKey} · ${frames.length} 帧\n`);
    results.push(await benchmarkModel(modelKey, frames));
  }
  process.stdout.write(`${JSON.stringify({
    promptVersion: "prefilter-v2",
    corpus: "guozhuang-no-sea-regression",
    results,
  }, null, 2)}\n`);
}

main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
