#!/usr/bin/env node

import { spawnSync } from "node:child_process";
import {
  createHash,
  randomBytes,
  type KeyObject,
} from "node:crypto";
import { createReadStream } from "node:fs";
import {
  link,
  lstat,
  open,
  readFile,
  realpath,
  unlink,
} from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import ffprobeStatic from "@derhuerst/ffprobe-static";
import {
  frameRateFromFfprobe,
  inferFfprobeBitDepth,
} from "../electron/editing/hardware-calibration";
import {
  buildEditorialCaseAuthoringPacket,
  buildEditorialCaseHumanReviewWorksheet,
  finalizeEditorialCaseAuthoring,
  inspectCompletedEditorialCaseHumanReviewWorksheet,
  preflightEditorialCaseHumanReviewWorksheet,
  signEditorialCaseHumanReviewWorksheet,
  type EditorialCaseAuthoringFinalized,
  type EditorialCaseAuthoringResolvedSource,
  type EditorialCaseAuthoringSourceRequest,
  type EditorialCaseAuthoringValidation,
  type EditorialCaseAuthoringPacket,
  type EditorialCaseHumanReview,
  type EditorialCaseHumanReviewWorksheet,
} from "../electron/editorial/editorial-case-authoring";
import { canonicalEditorialCasesJson } from "../electron/editorial/editorial-cases";
import {
  validateTrustedHumanReviewKeys,
  type TrustedHumanReviewKey,
} from "../electron/editorial/human-review-attestation";
import { readSecureReviewerPrivateKey } from "../electron/editorial/secure-render-private-key";

type InitCommand = {
  kind: "init";
  candidatePoolPath: string;
  selectionPath: string;
  mediaMapPath: string;
  devAllowlistPath: string;
  expectedFrozenSelectionDigestSha256: string;
  datasetId: string;
  group: string;
  sourceRoot: string;
  outputPath: string;
  json: boolean;
};

type FinalizeCommand = {
  kind: "finalize";
  packetPath: string;
  humanReviewPath: string;
  datasetPath: string;
  reviewerTrustPath: string;
  devAllowlistPath: string;
  expectedFrozenSelectionDigestSha256: string;
  outputPath: string;
  json: boolean;
};

type ReviewWorksheetCommand = {
  kind: "review-worksheet";
  packetPath: string;
  outputPath: string;
  json: boolean;
};

type SignReviewCommand = {
  kind: "sign-review";
  packetPath: string;
  worksheetPath: string;
  reviewerTrustPath: string;
  privateKeyPath: string;
  outputPath: string;
  json: boolean;
};

export type AuthorEditorialCaseCommand =
  | InitCommand
  | FinalizeCommand
  | ReviewWorksheetCommand
  | SignReviewCommand;

export type NormalizedFfprobeIdentity = {
  durationSec: number;
  width: number;
  height: number;
  fps: number;
  codec: string;
  bitDepth: number;
  audioChannels: number;
};

type SourceStat = {
  size: number;
  dev?: number | bigint;
  ino?: number | bigint;
  mtimeMs?: number;
  ctimeMs?: number;
  isDirectory(): boolean;
  isFile(): boolean;
  isSymbolicLink(): boolean;
};

export type AuthorEditorialCaseCliDependencies = {
  readJson?: (filePath: string) => Promise<unknown>;
  outputExists?: (filePath: string) => Promise<boolean>;
  writeJsonExclusive?: (filePath: string, value: unknown) => Promise<void>;
  sourceRealpath?: (filePath: string) => Promise<string>;
  sourceLstat?: (filePath: string) => Promise<SourceStat>;
  hashSourceFile?: (
    filePath: string,
  ) => Promise<{ sha256: string; sizeBytes: number }>;
  probeSourceFile?: (
    filePath: string,
  ) => Promise<NormalizedFfprobeIdentity>;
  now?: () => Date;
  readReviewerPrivateKey?: (
    filePath: string,
    forbiddenRoots: readonly string[],
  ) => Promise<KeyObject>;
};

export type AuthorEditorialCaseCliRun =
  | {
    command: "init";
    outputPath: string;
    json: boolean;
    value: EditorialCaseAuthoringPacket;
  }
  | {
    command: "finalize";
    outputPath: string;
    json: boolean;
    value: EditorialCaseAuthoringFinalized;
  }
  | {
    command: "review-worksheet";
    outputPath: string;
    json: boolean;
    value: EditorialCaseHumanReviewWorksheet;
  }
  | {
    command: "sign-review";
    outputPath: string;
    json: boolean;
    value: EditorialCaseHumanReview;
  };

export class AuthorEditorialCaseCliError extends Error {
  readonly issues?: Array<{ code: string; message: string; path: string }>;

  constructor(
    message: string,
    issues?: Array<{ code: string; message: string; path: string }>,
  ) {
    super(message);
    this.name = "AuthorEditorialCaseCliError";
    this.issues = issues;
  }
}

const INIT_OPTIONS = new Set([
  "--candidate-pool",
  "--selection",
  "--media-map",
  "--dev-allowlist",
  "--dev-allowlist-sha256",
  "--dataset-id",
  "--group",
  "--source-root",
  "--output",
]);

const FINALIZE_OPTIONS = new Set([
  "--packet",
  "--human-review",
  "--dataset",
  "--reviewer-trust",
  "--dev-allowlist",
  "--dev-allowlist-sha256",
  "--output",
]);

const REVIEW_WORKSHEET_OPTIONS = new Set([
  "--packet",
  "--output",
]);

const SIGN_REVIEW_OPTIONS = new Set([
  "--packet",
  "--worksheet",
  "--reviewer-trust",
  "--private-key",
  "--output",
]);

export function authorEditorialCaseUsage(): string {
  return [
    "用法：",
    "  tsx scripts/author-editorial-case.ts init \\",
    "    --candidate-pool <candidate-pool.json> \\",
    "    --selection <selection.json> \\",
    "    --media-map <media-digest-map.json> \\",
    "    --dev-allowlist <独立冻结-dev-allowlist.json> \\",
    "    --dev-allowlist-sha256 <外置固定的 canonical SHA-256> \\",
    "    --dataset-id <id> --group <dev-group> \\",
    "    --source-root <目录> --output <packet.json> [--json]",
    "",
    "  tsx scripts/author-editorial-case.ts finalize \\",
    "    --packet <packet.json> --human-review <signed-review.json> \\",
    "    --dataset <dataset.json> --reviewer-trust <trusted-reviewers.json> \\",
    "    --dev-allowlist <独立冻结-dev-allowlist.json> \\",
    "    --dev-allowlist-sha256 <外置固定的 canonical SHA-256> \\",
    "    --output <finalized.json> [--json]",
    "",
    "  tsx scripts/author-editorial-case.ts review-worksheet \\",
    "    --packet <packet.json> --output <review-worksheet.json> [--json]",
    "",
    "  tsx scripts/author-editorial-case.ts sign-review \\",
    "    --packet <packet.json> --worksheet <completed-review-worksheet.json> \\",
    "    --reviewer-trust <trusted-reviewers.json> \\",
    "    --private-key <仓库外绝对路径/reviewer-ed25519-pkcs8.pem> \\",
    "    --output <signed-review.json> [--json]",
    "",
    "安全约束：Dev allowlist 与 reviewer trust 必须独立于待验证 artifact 加载；",
    "worksheet 默认 incomplete，不生成决定；sign-review 只签署真人已完整填写的 worksheet；",
    "reviewer 私钥必须位于仓库外，且不会写入输出或回显；",
    "输出采用 exclusive publication，已存在的路径不会覆盖。",
  ].join("\n");
}

function parseOptions(
  args: readonly string[],
  allowed: ReadonlySet<string>,
): { values: Map<string, string>; json: boolean } {
  const values = new Map<string, string>();
  let json = false;
  for (let index = 0; index < args.length; index += 1) {
    const token = args[index];
    if (token === "--json") {
      if (json) {
        throw new AuthorEditorialCaseCliError("--json 不能重复。");
      }
      json = true;
      continue;
    }
    if (!allowed.has(token)) {
      throw new AuthorEditorialCaseCliError(`未知选项：${token}`);
    }
    if (values.has(token)) {
      throw new AuthorEditorialCaseCliError(`选项不能重复：${token}`);
    }
    const value = args[index + 1];
    if (!value || value.startsWith("--")) {
      throw new AuthorEditorialCaseCliError(`选项 ${token} 缺少值。`);
    }
    values.set(token, value);
    index += 1;
  }
  return { values, json };
}

function requireOption(values: Map<string, string>, option: string): string {
  const value = values.get(option);
  if (!value) {
    throw new AuthorEditorialCaseCliError(`缺少必填选项：${option}`);
  }
  return value;
}

function requireLowercaseSha256Option(
  values: Map<string, string>,
  option: string,
): string {
  const value = requireOption(values, option);
  if (!/^[a-f0-9]{64}$/.test(value)) {
    throw new AuthorEditorialCaseCliError(
      `${option} 必须是 64 位小写 SHA-256。`,
    );
  }
  return value;
}

function requireNormalizedAbsolutePathOption(
  values: Map<string, string>,
  option: string,
): string {
  const value = requireOption(values, option);
  if (
    !path.isAbsolute(value)
    || path.normalize(value) !== value
    || path.resolve(value) !== value
  ) {
    throw new AuthorEditorialCaseCliError(
      `${option} 必须是已规范化的绝对路径。`,
    );
  }
  return value;
}

export function parseAuthorEditorialCaseArgs(
  args: readonly string[],
): AuthorEditorialCaseCommand {
  const command = args[0];
  if (
    command !== "init"
    && command !== "finalize"
    && command !== "review-worksheet"
    && command !== "sign-review"
  ) {
    throw new AuthorEditorialCaseCliError(
      command
        ? `未知命令：${command}\n${authorEditorialCaseUsage()}`
        : authorEditorialCaseUsage(),
    );
  }
  if (command === "init") {
    const { values, json } = parseOptions(args.slice(1), INIT_OPTIONS);
    return {
      kind: "init",
      candidatePoolPath: requireOption(values, "--candidate-pool"),
      selectionPath: requireOption(values, "--selection"),
      mediaMapPath: requireOption(values, "--media-map"),
      devAllowlistPath: requireOption(values, "--dev-allowlist"),
      expectedFrozenSelectionDigestSha256: requireLowercaseSha256Option(
        values,
        "--dev-allowlist-sha256",
      ),
      datasetId: requireOption(values, "--dataset-id"),
      group: requireOption(values, "--group"),
      sourceRoot: requireOption(values, "--source-root"),
      outputPath: requireOption(values, "--output"),
      json,
    };
  }
  if (command === "review-worksheet") {
    const { values, json } = parseOptions(
      args.slice(1),
      REVIEW_WORKSHEET_OPTIONS,
    );
    return {
      kind: "review-worksheet",
      packetPath: requireOption(values, "--packet"),
      outputPath: requireOption(values, "--output"),
      json,
    };
  }
  if (command === "sign-review") {
    const { values, json } = parseOptions(
      args.slice(1),
      SIGN_REVIEW_OPTIONS,
    );
    return {
      kind: "sign-review",
      packetPath: requireOption(values, "--packet"),
      worksheetPath: requireOption(values, "--worksheet"),
      reviewerTrustPath: requireOption(values, "--reviewer-trust"),
      privateKeyPath: requireNormalizedAbsolutePathOption(
        values,
        "--private-key",
      ),
      outputPath: requireOption(values, "--output"),
      json,
    };
  }
  const { values, json } = parseOptions(
    args.slice(1),
    FINALIZE_OPTIONS,
  );
  return {
    kind: "finalize",
    packetPath: requireOption(values, "--packet"),
    humanReviewPath: requireOption(values, "--human-review"),
    datasetPath: requireOption(values, "--dataset"),
    reviewerTrustPath: requireOption(values, "--reviewer-trust"),
    devAllowlistPath: requireOption(values, "--dev-allowlist"),
    expectedFrozenSelectionDigestSha256: requireLowercaseSha256Option(
      values,
      "--dev-allowlist-sha256",
    ),
    outputPath: requireOption(values, "--output"),
    json,
  };
}

async function defaultReadJson(filePath: string): Promise<unknown> {
  const text = await readFile(filePath, "utf8");
  try {
    return JSON.parse(text.replace(/^\uFEFF/, "")) as unknown;
  } catch (error) {
    throw new AuthorEditorialCaseCliError(
      `${filePath} 不是有效 JSON：${
        error instanceof Error ? error.message : String(error)
      }`,
    );
  }
}

async function defaultOutputExists(filePath: string): Promise<boolean> {
  try {
    await lstat(filePath);
    return true;
  } catch (error) {
    if (
      error
      && typeof error === "object"
      && "code" in error
      && error.code === "ENOENT"
    ) {
      return false;
    }
    throw error;
  }
}

async function defaultWriteJsonExclusive(
  filePath: string,
  value: unknown,
): Promise<void> {
  const parentPath = path.dirname(filePath);
  const parent = await lstat(parentPath);
  if (!parent.isDirectory()) {
    throw new AuthorEditorialCaseCliError(
      `输出父路径不是目录：${parentPath}`,
    );
  }
  const temporaryPath = path.join(
    parentPath,
    `.${path.basename(filePath)}.${process.pid}.${
      randomBytes(8).toString("hex")
    }.tmp`,
  );
  let temporaryCreated = false;
  try {
    const handle = await open(temporaryPath, "wx", 0o600);
    temporaryCreated = true;
    try {
      await handle.writeFile(
        `${canonicalEditorialCasesJson(value)}\n`,
        "utf8",
      );
      await handle.sync();
    } finally {
      await handle.close();
    }
    try {
      await link(temporaryPath, filePath);
    } catch (error) {
      if (
        error
        && typeof error === "object"
        && "code" in error
        && error.code === "EEXIST"
      ) {
        throw new AuthorEditorialCaseCliError(
          `拒绝覆盖已存在的输出：${filePath}`,
        );
      }
      throw error;
    }
  } finally {
    if (temporaryCreated) {
      try {
        await unlink(temporaryPath);
      } catch (error) {
        if (
          !error
          || typeof error !== "object"
          || !("code" in error)
          || error.code !== "ENOENT"
        ) {
          throw error;
        }
      }
    }
  }
}

async function defaultHashSourceFile(
  filePath: string,
): Promise<{ sha256: string; sizeBytes: number }> {
  const hash = createHash("sha256");
  let sizeBytes = 0;
  for await (const chunk of createReadStream(filePath)) {
    const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    sizeBytes += bytes.byteLength;
    hash.update(bytes);
  }
  return { sha256: hash.digest("hex"), sizeBytes };
}

function ffprobeExecutable(): string {
  const value: unknown = ffprobeStatic;
  const bundled = typeof value === "string"
    ? value
    : value && typeof value === "object" && "path" in value
      ? String(value.path || "")
      : "";
  return process.env.FFPROBE_PATH || bundled || "ffprobe";
}

function roundThree(value: number): number {
  return Math.round(value * 1_000) / 1_000;
}

function normalizeProbeIdentity(
  value: NormalizedFfprobeIdentity,
): NormalizedFfprobeIdentity {
  const normalized = {
    durationSec: roundThree(Number(value.durationSec)),
    width: Number(value.width),
    height: Number(value.height),
    fps: roundThree(Number(value.fps)),
    codec: String(value.codec || "").trim().toLowerCase(),
    bitDepth: Number(value.bitDepth),
    audioChannels: Number(value.audioChannels),
  };
  if (
    !Number.isFinite(normalized.durationSec)
    || normalized.durationSec <= 0
    || !Number.isSafeInteger(normalized.width)
    || normalized.width <= 0
    || !Number.isSafeInteger(normalized.height)
    || normalized.height <= 0
    || !Number.isFinite(normalized.fps)
    || normalized.fps <= 0
    || !normalized.codec
    || !Number.isSafeInteger(normalized.bitDepth)
    || normalized.bitDepth <= 0
    || !Number.isSafeInteger(normalized.audioChannels)
    || normalized.audioChannels <= 0
  ) {
    throw new AuthorEditorialCaseCliError(
      "FFprobe 缺少完整、有限且为正的视频/音频 identity。",
    );
  }
  return normalized;
}

async function defaultProbeSourceFile(
  filePath: string,
): Promise<NormalizedFfprobeIdentity> {
  const result = spawnSync(ffprobeExecutable(), [
    "-v",
    "error",
    "-show_entries",
    "format=duration:stream=codec_type,codec_name,width,height,avg_frame_rate,r_frame_rate,bits_per_raw_sample,bits_per_sample,pix_fmt,profile,channels",
    "-of",
    "json",
    filePath,
  ], {
    encoding: "utf8",
    timeout: 60_000,
    maxBuffer: 8 * 1024 * 1024,
    windowsHide: true,
  });
  if (result.error) {
    throw new AuthorEditorialCaseCliError(
      `FFprobe 失败：${result.error.message}`,
    );
  }
  if (result.status !== 0) {
    throw new AuthorEditorialCaseCliError(
      `FFprobe 退出码 ${String(result.status)}：${
        (result.stderr || "").trim()
      }`,
    );
  }
  let payload: {
    format?: { duration?: string | number };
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
  try {
    payload = JSON.parse(result.stdout || "{}") as typeof payload;
  } catch (error) {
    throw new AuthorEditorialCaseCliError(
      `FFprobe JSON 无效：${
        error instanceof Error ? error.message : String(error)
      }`,
    );
  }
  const video = payload.streams?.find((stream) =>
    stream.codec_type === "video");
  const audioChannels = (payload.streams || [])
    .filter((stream) => stream.codec_type === "audio")
    .map((stream) => Number(stream.channels))
    .filter((channels) => Number.isSafeInteger(channels) && channels > 0)
    .reduce<number | undefined>(
      (maximum, channels) =>
        maximum === undefined ? channels : Math.max(maximum, channels),
      undefined,
    );
  return normalizeProbeIdentity({
    durationSec: Number(payload.format?.duration),
    width: Number(video?.width),
    height: Number(video?.height),
    fps: frameRateFromFfprobe(video?.avg_frame_rate)
      || frameRateFromFfprobe(video?.r_frame_rate)
      || Number.NaN,
    codec: video?.codec_name || "",
    bitDepth: video ? inferFfprobeBitDepth(video) || Number.NaN : Number.NaN,
    audioChannels: audioChannels || Number.NaN,
  });
}

function safeRelativeSourcePath(file: string): string {
  if (
    !file
    || file.includes("\0")
    || path.isAbsolute(file)
    || path.win32.isAbsolute(file)
    || path.posix.isAbsolute(file)
    || file.includes(":")
  ) {
    throw new AuthorEditorialCaseCliError(
      `source file 不是安全相对路径：${file}`,
    );
  }
  const segments = file.replaceAll("\\", "/").split("/");
  if (
    segments.some((segment) =>
      segment === "" || segment === "." || segment === "..")
  ) {
    throw new AuthorEditorialCaseCliError(
      `source file 包含不安全路径段：${file}`,
    );
  }
  return path.join(...segments);
}

function isContainedPath(rootPath: string, candidatePath: string): boolean {
  const relative = path.relative(rootPath, candidatePath);
  return relative !== ""
    && relative !== ".."
    && !relative.startsWith(`..${path.sep}`)
    && !path.isAbsolute(relative);
}

function sameSourceStat(left: SourceStat, right: SourceStat): boolean {
  const comparable = (
    key: "dev" | "ino" | "mtimeMs" | "ctimeMs",
  ): boolean =>
    left[key] === undefined
    || right[key] === undefined
    || left[key] === right[key];
  return left.size === right.size
    && comparable("dev")
    && comparable("ino")
    && comparable("mtimeMs")
    && comparable("ctimeMs");
}

function sourceResolver(
  sourceRoot: string,
  dependencies: Required<
    Pick<
      AuthorEditorialCaseCliDependencies,
      | "sourceRealpath"
      | "sourceLstat"
      | "hashSourceFile"
      | "probeSourceFile"
    >
  >,
): (request: EditorialCaseAuthoringSourceRequest) =>
  Promise<EditorialCaseAuthoringResolvedSource> {
  let rootPromise: Promise<string> | undefined;
  const resolveRoot = async (): Promise<string> => {
    const rootRealPath = await dependencies.sourceRealpath(
      path.resolve(sourceRoot),
    );
    const rootStat = await dependencies.sourceLstat(rootRealPath);
    if (!rootStat.isDirectory()) {
      throw new AuthorEditorialCaseCliError(
        `source-root 不是目录：${sourceRoot}`,
      );
    }
    return rootRealPath;
  };
  return async (request) => {
    const relativePath = safeRelativeSourcePath(request.file);
    // resolveRoot is intentionally lazy. Core Dev/frozen-selection preflight
    // must complete before even the source root is touched.
    rootPromise ||= resolveRoot();
    const rootRealPath = await rootPromise;
    const lexicalPath = path.resolve(rootRealPath, relativePath);
    if (!isContainedPath(rootRealPath, lexicalPath)) {
      throw new AuthorEditorialCaseCliError(
        `source file 逃逸 source-root：${request.file}`,
      );
    }
    const lexicalStat = await dependencies.sourceLstat(lexicalPath);
    if (lexicalStat.isSymbolicLink() || !lexicalStat.isFile()) {
      throw new AuthorEditorialCaseCliError(
        `source file 必须是非 symlink regular file：${request.file}`,
      );
    }
    const fileRealPath = await dependencies.sourceRealpath(lexicalPath);
    if (!isContainedPath(rootRealPath, fileRealPath)) {
      throw new AuthorEditorialCaseCliError(
        `source file realpath 逃逸 source-root：${request.file}`,
      );
    }
    const fileStat = await dependencies.sourceLstat(fileRealPath);
    if (fileStat.isSymbolicLink() || !fileStat.isFile()) {
      throw new AuthorEditorialCaseCliError(
        `source file realpath 必须是 regular file：${request.file}`,
      );
    }
    const hashed = await dependencies.hashSourceFile(fileRealPath);
    if (hashed.sizeBytes !== fileStat.size) {
      throw new AuthorEditorialCaseCliError(
        `source file 在读取期间发生变化：${request.file}`,
      );
    }
    const normalizedProbe = normalizeProbeIdentity(
      await dependencies.probeSourceFile(fileRealPath),
    );
    const finalStat = await dependencies.sourceLstat(fileRealPath);
    if (
      finalStat.isSymbolicLink()
      || !finalStat.isFile()
      || !sameSourceStat(fileStat, finalStat)
    ) {
      throw new AuthorEditorialCaseCliError(
        `source file 在 SHA/FFprobe 期间发生变化：${request.file}`,
      );
    }
    const documentDigestSha256 = createHash("sha256")
      .update(canonicalEditorialCasesJson(normalizedProbe), "utf8")
      .digest("hex");
    return {
      materialKey: request.materialKey,
      file: request.file,
      sha256: hashed.sha256,
      sizeBytes: hashed.sizeBytes,
      ffprobe: {
        documentDigestSha256,
        ...normalizedProbe,
      },
    };
  };
}

function throwInvalid<T>(
  operation: string,
  result: EditorialCaseAuthoringValidation<T>,
): asserts result is { valid: true; value: T; errors: [] } {
  if (!result.valid) {
    throw new AuthorEditorialCaseCliError(
      `${operation} 校验失败：${
        result.errors.map((item) =>
          `${item.code}@${item.path}: ${item.message}`).join("; ")
      }`,
      result.errors,
    );
  }
}

function absoluteInput(filePath: string): string {
  return path.resolve(filePath);
}

const AUTHORING_REPOSITORY_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
);

function sameFilesystemPath(left: string, right: string): boolean {
  const leftResolved = path.resolve(left);
  const rightResolved = path.resolve(right);
  return process.platform === "win32"
    ? leftResolved.toLocaleLowerCase("en-US")
      === rightResolved.toLocaleLowerCase("en-US")
    : leftResolved === rightResolved;
}

function assertReviewerTrustSelection(
  value: unknown,
  reviewerId: string,
  signingKeyId: string,
): asserts value is readonly TrustedHumanReviewKey[] {
  if (!Array.isArray(value)) {
    throw new AuthorEditorialCaseCliError(
      "reviewer trust 必须是数组。",
    );
  }
  const matches = value.filter((item) => (
    item
    && typeof item === "object"
    && !Array.isArray(item)
    && (item as { role?: unknown }).role === "reviewer"
    && (item as { keyId?: unknown }).keyId === signingKeyId
    && (item as { reviewerId?: unknown }).reviewerId === reviewerId
  ));
  if (matches.length !== 1) {
    throw new AuthorEditorialCaseCliError(
      "reviewer trust 必须恰好包含一个同时匹配 signingKeyId 与 reviewer.key 的 reviewer 授权。",
    );
  }
}

export async function runAuthorEditorialCaseCli(
  args: readonly string[],
  dependencies: AuthorEditorialCaseCliDependencies = {},
): Promise<AuthorEditorialCaseCliRun> {
  const command = parseAuthorEditorialCaseArgs(args);
  const outputPath = path.resolve(command.outputPath);
  if (
    command.kind === "sign-review"
    && sameFilesystemPath(command.privateKeyPath, outputPath)
  ) {
    throw new AuthorEditorialCaseCliError(
      "reviewer 私钥路径不能与输出路径相同。",
    );
  }
  const outputExists = dependencies.outputExists || defaultOutputExists;
  if (await outputExists(outputPath)) {
    throw new AuthorEditorialCaseCliError(
      `拒绝覆盖已存在的输出：${outputPath}`,
    );
  }
  const readJson = dependencies.readJson || defaultReadJson;
  const writeJsonExclusive =
    dependencies.writeJsonExclusive || defaultWriteJsonExclusive;

  if (command.kind === "init") {
    const [
      candidatePool,
      selection,
      mediaDigestMap,
      frozenSelection,
    ] = await Promise.all([
      readJson(absoluteInput(command.candidatePoolPath)),
      readJson(absoluteInput(command.selectionPath)),
      readJson(absoluteInput(command.mediaMapPath)),
      readJson(absoluteInput(command.devAllowlistPath)),
    ]);
    const resolveSource = sourceResolver(command.sourceRoot, {
      sourceRealpath: dependencies.sourceRealpath || realpath,
      sourceLstat: dependencies.sourceLstat || lstat,
      hashSourceFile: dependencies.hashSourceFile || defaultHashSourceFile,
      probeSourceFile:
        dependencies.probeSourceFile || defaultProbeSourceFile,
    });
    const result = await buildEditorialCaseAuthoringPacket({
      candidatePool,
      selection,
      mediaDigestMap,
      frozenSelection,
      expectedFrozenSelectionDigestSha256:
        command.expectedFrozenSelectionDigestSha256,
      datasetId: command.datasetId,
      group: command.group,
      createdAt: (dependencies.now || (() => new Date()))().toISOString(),
      resolveSource,
    });
    throwInvalid("init", result);
    await writeJsonExclusive(outputPath, result.value);
    return {
      command: "init",
      outputPath,
      json: command.json,
      value: result.value,
    };
  }

  if (command.kind === "review-worksheet") {
    const packet = await readJson(absoluteInput(command.packetPath));
    const result = buildEditorialCaseHumanReviewWorksheet(packet);
    throwInvalid("review-worksheet", result);
    await writeJsonExclusive(outputPath, result.value);
    return {
      command: "review-worksheet",
      outputPath,
      json: command.json,
      value: result.value,
    };
  }

  if (command.kind === "sign-review") {
    const [packet, worksheet, trustedReviewerKeys] = await Promise.all([
      readJson(absoluteInput(command.packetPath)),
      readJson(absoluteInput(command.worksheetPath)),
      readJson(absoluteInput(command.reviewerTrustPath)),
    ]);
    const completed = inspectCompletedEditorialCaseHumanReviewWorksheet(
      packet,
      worksheet,
    );
    throwInvalid("sign-review worksheet", completed);
    const casePreflight = preflightEditorialCaseHumanReviewWorksheet(
      packet,
      worksheet,
    );
    throwInvalid("sign-review case preflight", casePreflight);
    const trustInspection = validateTrustedHumanReviewKeys(
      trustedReviewerKeys,
    );
    if (!trustInspection.valid) {
      throw new AuthorEditorialCaseCliError(
        `sign-review reviewer trust 校验失败：${
          trustInspection.errors.join("; ")
        }`,
      );
    }
    assertReviewerTrustSelection(
      trustInspection.value,
      completed.value.payload.reviewer.key,
      completed.value.signingKeyId,
    );
    const readReviewerPrivateKey =
      dependencies.readReviewerPrivateKey
      || ((filePath: string, forbiddenRoots: readonly string[]) =>
        readSecureReviewerPrivateKey(filePath, { forbiddenRoots }));
    const privateKey = await readReviewerPrivateKey(
      command.privateKeyPath,
      [AUTHORING_REPOSITORY_ROOT],
    );
    const result = signEditorialCaseHumanReviewWorksheet({
      packet,
      worksheet,
      privateKey,
      trustedReviewerKeys: trustInspection.value,
    });
    throwInvalid("sign-review", result);
    await writeJsonExclusive(outputPath, result.value);
    return {
      command: "sign-review",
      outputPath,
      json: command.json,
      value: result.value,
    };
  }

  const [
    packet,
    humanReview,
    dataset,
    trustedReviewerKeys,
    frozenSelection,
  ] =
    await Promise.all([
      readJson(absoluteInput(command.packetPath)),
      readJson(absoluteInput(command.humanReviewPath)),
      readJson(absoluteInput(command.datasetPath)),
      readJson(absoluteInput(command.reviewerTrustPath)),
      readJson(absoluteInput(command.devAllowlistPath)),
    ]);
  const result = finalizeEditorialCaseAuthoring({
    packet,
    frozenSelection,
    expectedFrozenSelectionDigestSha256:
      command.expectedFrozenSelectionDigestSha256,
    humanReview,
    dataset,
    trustedReviewerKeys:
      trustedReviewerKeys as readonly TrustedHumanReviewKey[],
  });
  throwInvalid("finalize", result);
  await writeJsonExclusive(outputPath, result.value);
  return {
    command: "finalize",
    outputPath,
    json: command.json,
    value: result.value,
  };
}

function cliReport(run: AuthorEditorialCaseCliRun): unknown {
  if (run.command === "init") {
    return {
      command: run.command,
      outputPath: run.outputPath,
      packetId: run.value.packetId,
      packetDigestSha256: run.value.packetDigestSha256,
      materialKeys: run.value.materialKeys,
    };
  }
  if (run.command === "review-worksheet") {
    return {
      command: run.command,
      outputPath: run.outputPath,
      reviewStatus: run.value.reviewStatus,
      packetId: run.value.packetId,
      packetDigestSha256: run.value.packetDigestSha256,
      checklistCount: run.value.checklist.length,
    };
  }
  if (run.command === "sign-review") {
    return {
      command: run.command,
      outputPath: run.outputPath,
      packetDigestSha256: run.value.packetDigestSha256,
      reviewDigestSha256: run.value.reviewDigestSha256,
      reviewerKey: run.value.reviewer.key,
      signingKeyId: run.value.signature.keyId,
    };
  }
  return {
      command: run.command,
      outputPath: run.outputPath,
      status: run.value.status,
      caseId: run.value.case.id,
      caseDigestSha256: run.value.caseDigestSha256,
      manifestDigestSha256: run.value.manifestDigestSha256,
  };
}

async function main(): Promise<void> {
  try {
    const run = await runAuthorEditorialCaseCli(process.argv.slice(2));
    const report = cliReport(run);
    if (run.json) {
      process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    } else {
      const digest = run.command === "init"
        || run.command === "review-worksheet"
        ? run.value.packetDigestSha256
        : run.command === "sign-review"
          ? run.value.reviewDigestSha256
          : run.value.caseDigestSha256;
      process.stdout.write(
        `${run.command} 已写入 ${run.outputPath} · ${digest}\n`,
      );
    }
  } catch (error) {
    process.stderr.write(
      `${error instanceof Error ? error.message : String(error)}\n`,
    );
    process.exitCode = 1;
  }
}

const invokedAsScript = process.argv[1]
  ? path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))
  : false;

if (invokedAsScript) {
  void main();
}
