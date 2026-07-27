import { createHash, randomBytes } from "node:crypto";
import {
  lstat,
  link,
  open,
  readFile,
  unlink,
} from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  buildEditorialCaseReviewFormBootstrap,
  serializeEditorialCaseReviewFormBootstrap,
  type EditorialCaseReviewFormBootstrap,
} from "../electron/editorial/editorial-case-review-form";

const SCRIPT_DIRECTORY = path.dirname(fileURLToPath(import.meta.url));
const TEMPLATE_PATH = path.join(
  SCRIPT_DIRECTORY,
  "editorial-review-form",
  "template.html",
);
const STYLE_PATH = path.join(
  SCRIPT_DIRECTORY,
  "editorial-review-form",
  "styles.css",
);
const RUNTIME_PATH = path.join(
  SCRIPT_DIRECTORY,
  "editorial-review-form",
  "runtime.js",
);

type GenerateEditorialReviewFormCommand = {
  packetPath: string;
  outputPath: string;
  json: boolean;
};

export type EditorialReviewFormAssets = {
  template: string;
  style: string;
  runtime: string;
};

export type GenerateEditorialReviewFormDependencies = {
  outputExists?: (filePath: string) => Promise<boolean>;
  readJson?: (filePath: string) => Promise<unknown>;
  readAssets?: () => Promise<EditorialReviewFormAssets>;
  writeTextExclusive?: (filePath: string, value: string) => Promise<void>;
};

export type GenerateEditorialReviewFormResult = {
  outputPath: string;
  packetId: string;
  packetDigestSha256: string;
  materialCount: number;
  checklistCount: number;
  htmlBytes: number;
  htmlSha256: string;
};

export class GenerateEditorialReviewFormCliError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "GenerateEditorialReviewFormCliError";
  }
}

function usage(): string {
  return [
    "用法：",
    "  npm run vlog:editorial-review-form -- \\",
    "    --packet <authoring.packet.json> \\",
    "    --output <offline-review-form.html> [--json]",
    "",
    "输出是无外部依赖、禁止联网的单文件 HTML；不会读取或扫描素材目录。",
  ].join("\n");
}

function parseArgs(args: readonly string[]): GenerateEditorialReviewFormCommand {
  if (args.includes("--help") || args.includes("-h")) {
    throw new GenerateEditorialReviewFormCliError(usage());
  }
  const values = new Map<string, string>();
  let json = false;
  for (let index = 0; index < args.length; index += 1) {
    const token = args[index];
    if (token === "--json") {
      json = true;
      continue;
    }
    if (token !== "--packet" && token !== "--output") {
      throw new GenerateEditorialReviewFormCliError(
        `未知参数：${token}\n\n${usage()}`,
      );
    }
    if (values.has(token)) {
      throw new GenerateEditorialReviewFormCliError(`参数重复：${token}`);
    }
    const value = args[index + 1];
    if (!value || value.startsWith("--")) {
      throw new GenerateEditorialReviewFormCliError(`参数 ${token} 缺少值。`);
    }
    values.set(token, value);
    index += 1;
  }
  const packetPath = values.get("--packet");
  const outputPath = values.get("--output");
  if (!packetPath || !outputPath) {
    throw new GenerateEditorialReviewFormCliError(usage());
  }
  return { packetPath, outputPath, json };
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

async function defaultReadJson(filePath: string): Promise<unknown> {
  const text = await readFile(filePath, "utf8");
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new GenerateEditorialReviewFormCliError(
      `packet 不是有效 JSON：${filePath}`,
    );
  }
}

async function defaultReadAssets(): Promise<EditorialReviewFormAssets> {
  const [template, style, runtime] = await Promise.all([
    readFile(TEMPLATE_PATH, "utf8"),
    readFile(STYLE_PATH, "utf8"),
    readFile(RUNTIME_PATH, "utf8"),
  ]);
  return { template, style, runtime };
}

async function defaultWriteTextExclusive(
  filePath: string,
  value: string,
): Promise<void> {
  const parentPath = path.dirname(filePath);
  const parent = await lstat(parentPath);
  if (!parent.isDirectory()) {
    throw new GenerateEditorialReviewFormCliError(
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
      await handle.writeFile(value, "utf8");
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
        throw new GenerateEditorialReviewFormCliError(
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

function inlineHash(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("base64");
}

function normalizeBrowserSource(value: string): string {
  return value.replace(/\r\n?/g, "\n");
}

function replaceExactlyOnce(
  source: string,
  placeholder: string,
  value: string,
): string {
  const first = source.indexOf(placeholder);
  const last = source.lastIndexOf(placeholder);
  if (first < 0 || first !== last) {
    throw new GenerateEditorialReviewFormCliError(
      `评审表模板占位符异常：${placeholder}`,
    );
  }
  return `${source.slice(0, first)}${value}${
    source.slice(first + placeholder.length)
  }`;
}

export function renderEditorialReviewFormHtml(
  bootstrap: EditorialCaseReviewFormBootstrap,
  assets: EditorialReviewFormAssets,
): string {
  /*
   * CSP hashes are calculated over the exact inline bytes Chromium parses.
   * Normalize every text asset before both hashing and embedding so a Windows
   * checkout with CRLF cannot produce a page whose script/style are blocked.
   */
  const template = normalizeBrowserSource(assets.template);
  const style = normalizeBrowserSource(assets.style);
  const runtime = normalizeBrowserSource(assets.runtime);
  const bootstrapBase64 = Buffer.from(
    serializeEditorialCaseReviewFormBootstrap(bootstrap),
    "utf8",
  ).toString("base64");
  const csp = [
    "default-src 'none'",
    `script-src 'sha256-${inlineHash(runtime)}'`,
    `style-src 'sha256-${inlineHash(style)}'`,
    "media-src blob:",
    "img-src data: blob:",
    "connect-src 'none'",
    "font-src 'none'",
    "object-src 'none'",
    "frame-src 'none'",
    "worker-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
  ].join("; ");
  let html = template;
  html = replaceExactlyOnce(html, "__CLIPIQ_CSP__", csp);
  html = replaceExactlyOnce(
    html,
    "__CLIPIQ_BOOTSTRAP__",
    bootstrapBase64,
  );
  html = replaceExactlyOnce(html, "__CLIPIQ_STYLE__", style);
  html = replaceExactlyOnce(html, "__CLIPIQ_RUNTIME__", runtime);
  return html.endsWith("\n") ? html : `${html}\n`;
}

export async function runGenerateEditorialReviewFormCli(
  args: readonly string[],
  dependencies: GenerateEditorialReviewFormDependencies = {},
): Promise<GenerateEditorialReviewFormResult> {
  const command = parseArgs(args);
  const outputPath = path.resolve(command.outputPath);
  const outputExists = dependencies.outputExists || defaultOutputExists;
  if (await outputExists(outputPath)) {
    throw new GenerateEditorialReviewFormCliError(
      `拒绝覆盖已存在的输出：${outputPath}`,
    );
  }
  const readJson = dependencies.readJson || defaultReadJson;
  const packetValue = await readJson(path.resolve(command.packetPath));
  const bootstrap = buildEditorialCaseReviewFormBootstrap(packetValue);
  if (!bootstrap.valid) {
    throw new GenerateEditorialReviewFormCliError(
      `packet 校验失败：${
        bootstrap.errors.map((item) =>
          `${item.code}@${item.path}: ${item.message}`).join("; ")
      }`,
    );
  }
  const readAssets = dependencies.readAssets || defaultReadAssets;
  const assets = await readAssets();
  const html = renderEditorialReviewFormHtml(bootstrap.value, assets);
  const writeTextExclusive =
    dependencies.writeTextExclusive || defaultWriteTextExclusive;
  await writeTextExclusive(outputPath, html);
  const result: GenerateEditorialReviewFormResult = {
    outputPath,
    packetId: bootstrap.value.packet.packetId,
    packetDigestSha256: bootstrap.value.packet.packetDigestSha256,
    materialCount: bootstrap.value.packet.materials.length,
    checklistCount: bootstrap.value.packet.unresolvedChecklist.length,
    htmlBytes: Buffer.byteLength(html, "utf8"),
    htmlSha256: createHash("sha256").update(html, "utf8").digest("hex"),
  };
  if (command.json) {
    process.stdout.write(`${JSON.stringify(result)}\n`);
  }
  return result;
}

async function main(): Promise<void> {
  try {
    const result = await runGenerateEditorialReviewFormCli(
      process.argv.slice(2),
    );
    if (!process.argv.includes("--json")) {
      process.stdout.write(
        `人工评审表已生成：${result.outputPath}\n`
          + `素材 ${result.materialCount} 条，清单 ${result.checklistCount} 项。\n`,
      );
    }
  } catch (error) {
    process.stderr.write(
      `${error instanceof Error ? error.message : String(error)}\n`,
    );
    process.exitCode = 1;
  }
}

const directEntry = process.argv[1]
  ? path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
  : false;
if (directEntry) {
  void main();
}
