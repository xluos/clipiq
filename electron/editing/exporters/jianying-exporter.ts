import { createHash } from "node:crypto";
import { spawn } from "node:child_process";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import type { ColorLutConfig, EditPlan } from "../../../src/types";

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
  lutAppliedClipCount: number;
  lutAssetPath?: string;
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

function normalizedWindowsPath(value: string): string {
  return path.resolve(value).replaceAll("\\", "/").toLocaleLowerCase();
}

function stableLegacyId(seed: string): string {
  const hex = createHash("sha256").update(seed).digest("hex").slice(0, 32).toUpperCase();
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    `4${hex.slice(13, 16)}`,
    `8${hex.slice(17, 20)}`,
    hex.slice(20),
  ].join("-");
}

function legacyLutEffect(
  id: string,
  lut: ColorLutConfig,
  assetPath: string,
): Record<string, unknown> {
  return {
    adjust_params: [],
    algorithm_artifact_path: "",
    apply_target_type: 0,
    bloom_params: null,
    category_id: "",
    category_name: "",
    color_match_info: {
      source_feature_path: "",
      target_feature_path: "",
      target_image_path: "",
    },
    effect_id: "",
    enable_skin_tone_correction: false,
    exclusion_group: [],
    face_adjust_params: [],
    formula_id: "",
    id,
    intensity_key: "",
    multi_language_current: "",
    name: lut.name,
    panel_id: "",
    path: assetPath.replaceAll("\\", "/"),
    platform: "all",
    request_id: "",
    resource_id: "",
    source_platform: 0,
    sub_type: "none",
    time_range: null,
    type: "lut",
    value: 1,
    version: "",
  };
}

async function embedLegacyJianyingLut(
  draftContentPath: string,
  projectPath: string,
  finalProjectPath: string,
  plan: EditPlan,
): Promise<{ appliedClipCount: number; assetRelativePath?: string }> {
  const lut = plan.color?.lut;
  if (!lut) return { appliedClipCount: 0 };
  const assetDir = path.join(projectPath, "clipiq-assets");
  const safeName = path.basename(lut.name).replace(/[<>:"/\\|?*\u0000-\u001F]/g, "-");
  const assetFileName = `${lut.sha256.slice(0, 12)}-${safeName}`;
  const assetPath = path.join(assetDir, assetFileName);
  const finalAssetPath = path.join(finalProjectPath, "clipiq-assets", assetFileName);
  await fs.mkdir(assetDir, { recursive: true });
  await fs.copyFile(lut.sourcePath, assetPath);

  const parsed = JSON.parse(await fs.readFile(draftContentPath, "utf8")) as {
    materials?: {
      effects?: Array<Record<string, unknown>>;
      videos?: Array<{ id?: string; path?: string }>;
    };
    tracks?: Array<{
      type?: string;
      segments?: Array<{
        id?: string;
        material_id?: string;
        enable_lut?: boolean;
        extra_material_refs?: string[];
      }>;
    }>;
  };
  parsed.materials ||= {};
  parsed.materials.effects ||= [];
  const sourcePaths = new Set(plan.tracks.flatMap((track) =>
    track.kind === "video" ? track.items.map((item) => normalizedWindowsPath(item.sourcePath)) : []));
  const videoMaterialIds = new Set((parsed.materials.videos || [])
    .filter((material) =>
      material.id
      && material.path
      && sourcePaths.has(normalizedWindowsPath(material.path)))
    .map((material) => material.id as string));
  let appliedClipCount = 0;
  for (const track of parsed.tracks || []) {
    if (track.type !== "video") continue;
    for (const segment of track.segments || []) {
      if (!segment.id || !segment.material_id || !videoMaterialIds.has(segment.material_id)) {
        continue;
      }
      const effectId = stableLegacyId(`${segment.id}:${lut.sha256}`);
      parsed.materials.effects.push(legacyLutEffect(effectId, lut, finalAssetPath));
      segment.enable_lut = true;
      segment.extra_material_refs ||= [];
      if (!segment.extra_material_refs.includes(effectId)) {
        segment.extra_material_refs.push(effectId);
      }
      appliedClipCount += 1;
    }
  }
  if (appliedClipCount === 0) {
    throw new Error("剪映草稿没有找到可绑定 LUT 的视频片段");
  }
  await fs.writeFile(draftContentPath, JSON.stringify(parsed), "utf8");
  return {
    appliedClipCount,
    assetRelativePath: path.join("clipiq-assets", assetFileName),
  };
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
    const lutResult = await embedLegacyJianyingLut(
      stagingDraftContentPath,
      stagingProjectPath,
      targetPath,
      plan,
    );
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
      lutAppliedClipCount: lutResult.appliedClipCount,
      ...(lutResult.assetRelativePath ? {
        lutAssetPath: path.join(targetPath, lutResult.assetRelativePath),
      } : {}),
      warnings: [
        ...(generated.warnings || []),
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
