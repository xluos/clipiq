import { createHash } from "node:crypto";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import type { ColorLutConfig } from "../../src/types";

const MAX_CUBE_BYTES = 32 * 1024 * 1024;
const MIN_LUT_SIZE = 2;
const MAX_LUT_SIZE = 256;

function parseFiniteTriplet(value: string): boolean {
  const parts = value.trim().split(/\s+/);
  return parts.length === 3 && parts.every((part) => Number.isFinite(Number(part)));
}

export async function inspectCubeLut(sourcePath: string): Promise<ColorLutConfig> {
  const absolutePath = path.resolve(sourcePath);
  if (path.extname(absolutePath).toLowerCase() !== ".cube") {
    throw new Error("LUT 必须是 .cube 文件");
  }
  const stat = await fs.stat(absolutePath).catch(() => null);
  if (!stat?.isFile()) throw new Error(`LUT 文件不存在：${absolutePath}`);
  if (stat.size <= 0 || stat.size > MAX_CUBE_BYTES) {
    throw new Error("LUT 文件必须大于 0 且不超过 32 MB");
  }

  const content = await fs.readFile(absolutePath);
  const text = content.toString("utf8").replace(/^\uFEFF/, "");
  let lutSize = 0;
  let dataRows = 0;
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.replace(/#.*/, "").trim();
    if (!line) continue;
    const sizeMatch = /^LUT_3D_SIZE\s+(\d+)$/i.exec(line);
    if (sizeMatch) {
      lutSize = Number(sizeMatch[1]);
      continue;
    }
    if (/^LUT_1D_SIZE\b/i.test(line)) {
      throw new Error("当前仅支持 3D .cube LUT");
    }
    if (/^(TITLE|DOMAIN_MIN|DOMAIN_MAX)\b/i.test(line)) continue;
    if (parseFiniteTriplet(line)) dataRows += 1;
  }
  if (!Number.isInteger(lutSize) || lutSize < MIN_LUT_SIZE || lutSize > MAX_LUT_SIZE) {
    throw new Error("LUT 缺少有效的 LUT_3D_SIZE（支持 2–256）");
  }
  const expectedRows = lutSize ** 3;
  if (dataRows !== expectedRows) {
    throw new Error(`LUT 数据行数无效：需要 ${expectedRows} 行，实际 ${dataRows} 行`);
  }

  return {
    kind: "cube_3d",
    sourcePath: absolutePath,
    name: path.basename(absolutePath),
    size: lutSize,
    fileSize: stat.size,
    mtimeMs: Math.round(stat.mtimeMs),
    sha256: createHash("sha256").update(content).digest("hex"),
  };
}
