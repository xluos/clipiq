import { createHash } from "node:crypto";
import { spawn } from "node:child_process";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import type { EditPlan } from "../../../src/types";

export type JianyingDraftExportResult = {
  cancelled: false;
  projectName: string;
  draftPath: string;
  draftContentPath: string;
  manifestPath: string;
  planId: string;
  durationUs: number;
  width: number;
  height: number;
  fps: number;
  trackCount: number;
  videoClipCount: number;
  audioClipCount: number;
  captionCount: number;
  overlayCount: number;
  sourceFileCount: number;
  draftContentSha256: string;
  warnings: string[];
};

type PythonExportOutput = Omit<
  JianyingDraftExportResult,
  | "cancelled"
  | "manifestPath"
  | "sourceFileCount"
  | "draftContentSha256"
>;

export type JianyingPythonRunner = (
  scriptPath: string,
  args: string[],
) => Promise<{ stdout: string; stderr: string }>;

export type JianyingDraftExportOptions = {
  draftRoot: string;
  projectName: string;
  pythonScriptPath: string;
  pythonRunner?: JianyingPythonRunner;
  now?: () => number;
};

function sha256(content: Buffer | string): string {
  return createHash("sha256").update(content).digest("hex");
}

function collectPortableSourcePaths(plan: EditPlan): string[] {
  return [...new Set(plan.tracks.flatMap((track) => {
    if (track.kind === "video") {
      return track.items.map((item) => item.sourcePath);
    }
    if (track.kind === "audio") {
      return track.items.flatMap((item) => item.sourcePath ? [item.sourcePath] : []);
    }
    if (track.kind === "overlay") {
      return track.items.flatMap((item) => item.assetPath ? [item.assetPath] : []);
    }
    return [];
  }).map((item) => path.resolve(item)))];
}

export function sanitizeJianyingProjectName(value: string): string {
  const sanitized = value
    .replace(/[<>:"/\\|?*\u0000-\u001F]/g, "-")
    .replace(/[. ]+$/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 96);
  if (!sanitized) throw new Error("剪映草稿名称不能为空");
  return sanitized;
}

async function defaultPythonRunner(
  scriptPath: string,
  args: string[],
): Promise<{ stdout: string; stderr: string }> {
  const command = process.platform === "win32" ? "py" : "python3";
  const commandArgs = process.platform === "win32"
    ? ["-3.11", scriptPath, ...args]
    : [scriptPath, ...args];
  return new Promise((resolve, reject) => {
    const child = spawn(command, commandArgs, {
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
      env: {
        ...process.env,
        PYTHONIOENCODING: "utf-8",
        PYTHONUTF8: "1",
      },
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => { stdout += chunk.toString("utf8"); });
    child.stderr.on("data", (chunk) => { stderr += chunk.toString("utf8"); });
    child.once("error", (error) => {
      reject(new Error(
        `无法启动 Python 3.11：${error.message}。请安装 pyJianYingDraft 0.3.0。`,
      ));
    });
    child.once("close", (code) => {
      if (code === 0) {
        resolve({ stdout, stderr });
        return;
      }
      reject(new Error(
        `剪映草稿生成失败（code=${code ?? "unknown"}）：${stderr.trim() || stdout.trim()}`,
      ));
    });
  });
}

async function assertSourcesExist(paths: string[]): Promise<void> {
  const missing: string[] = [];
  for (const sourcePath of paths) {
    try {
      const stat = await fs.stat(sourcePath);
      if (!stat.isFile()) missing.push(sourcePath);
    } catch {
      missing.push(sourcePath);
    }
  }
  if (missing.length > 0) {
    throw new Error(
      `有 ${missing.length} 个源素材不存在，不能创建剪映草稿：${missing.slice(0, 5).join("；")}`,
    );
  }
}

export async function exportJianyingDraft(
  plan: EditPlan,
  options: JianyingDraftExportOptions,
): Promise<JianyingDraftExportResult> {
  if (!plan.validation?.valid) {
    throw new Error("EditPlan 未通过校验，不能导出剪映草稿");
  }
  const projectName = sanitizeJianyingProjectName(options.projectName);
  const draftRoot = path.resolve(options.draftRoot);
  const targetPath = path.join(draftRoot, projectName);
  const pythonScriptPath = path.resolve(options.pythonScriptPath);
  const sourcePaths = collectPortableSourcePaths(plan);
  if (sourcePaths.length === 0) throw new Error("EditPlan 没有可导出的本地素材");

  const [draftRootStat, pythonStat] = await Promise.all([
    fs.stat(draftRoot).catch(() => null),
    fs.stat(pythonScriptPath).catch(() => null),
  ]);
  if (!draftRootStat?.isDirectory()) {
    throw new Error(`剪映草稿根目录不存在：${draftRoot}`);
  }
  if (!pythonStat?.isFile()) {
    throw new Error(`剪映草稿生成脚本不存在：${pythonScriptPath}`);
  }
  if (await fs.stat(targetPath).then(() => true).catch(() => false)) {
    throw new Error(`剪映草稿已存在，不会覆盖：${targetPath}`);
  }
  await assertSourcesExist(sourcePaths);

  const stagingRoot = await fs.mkdtemp(path.join(draftRoot, ".clipiq-stage-"));
  const stagingProjectPath = path.join(stagingRoot, projectName);
  const planPath = path.join(stagingRoot, "edit-plan.json");
  const runner = options.pythonRunner || defaultPythonRunner;
  try {
    await fs.writeFile(planPath, `${JSON.stringify(plan, null, 2)}\n`, "utf8");
    const processResult = await runner(pythonScriptPath, [
      "--plan", planPath,
      "--draft-root", stagingRoot,
      "--project-name", projectName,
    ]);
    let generated: PythonExportOutput;
    try {
      generated = JSON.parse(processResult.stdout.trim()) as PythonExportOutput;
    } catch {
      throw new Error(
        `剪映草稿生成器没有返回有效 JSON：${processResult.stdout.trim().slice(0, 500)}`,
      );
    }
    const stagingDraftContentPath = path.join(stagingProjectPath, "draft_content.json");
    const draftContent = await fs.readFile(stagingDraftContentPath);
    const parsed = JSON.parse(draftContent.toString("utf8")) as {
      tracks?: unknown[];
    };
    if (!Array.isArray(parsed.tracks) || parsed.tracks.length === 0) {
      throw new Error("生成的剪映草稿没有可编辑轨道");
    }

    await fs.rename(stagingProjectPath, targetPath);
    const draftContentPath = path.join(targetPath, "draft_content.json");
    const manifestPath = path.join(targetPath, "clipiq-export.json");
    const result: JianyingDraftExportResult = {
      cancelled: false,
      projectName,
      draftPath: targetPath,
      draftContentPath,
      manifestPath,
      planId: plan.id,
      durationUs: generated.durationUs,
      width: generated.width,
      height: generated.height,
      fps: generated.fps,
      trackCount: generated.trackCount,
      videoClipCount: generated.videoClipCount,
      audioClipCount: generated.audioClipCount,
      captionCount: generated.captionCount,
      overlayCount: generated.overlayCount,
      sourceFileCount: sourcePaths.length,
      draftContentSha256: sha256(draftContent),
      warnings: [
        ...(generated.warnings || []),
        ...(plan.color?.lut ? [
          `剪映旧格式草稿不携带外部 LUT，请在剪映中重新加载：${plan.color.lut.name}`,
        ] : []),
      ],
    };
    await fs.writeFile(manifestPath, `${JSON.stringify({
      version: 1,
      exporter: "clipiq-jianying-legacy-v1",
      exportedAt: (options.now || Date.now)(),
      ...result,
    }, null, 2)}\n`, "utf8");
    return result;
  } finally {
    await fs.rm(stagingRoot, { recursive: true, force: true });
  }
}
