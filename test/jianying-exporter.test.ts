import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { EditPlan } from "../src/types";
import {
  exportJianyingDraft,
  sanitizeJianyingProjectName,
  type JianyingPythonRunner,
} from "../electron/editing/exporters/jianying-exporter";

const cleanupRoots: string[] = [];

afterEach(async () => {
  await Promise.all(cleanupRoots.splice(0).map((root) =>
    fs.rm(root, { recursive: true, force: true })));
});

function plan(sourcePath: string): EditPlan {
  return {
    id: "edit-jianying-test",
    version: 1,
    sessionId: "session-1",
    status: "validated",
    canvas: { width: 1920, height: 1080, fps: 30 },
    targetDurationUs: 4_000_000,
    actualDurationUs: 4_000_000,
    tracks: [
      {
        id: "video-track",
        kind: "video",
        items: [{
          id: "clip-1",
          shotId: "shot-1",
          videoId: "video-1",
          sourcePath,
          sourceInUs: 1_000_000,
          sourceOutUs: 5_000_000,
          timelineInUs: 0,
          speed: 1,
          volume: 1,
          selectionReason: "测试镜头",
          confidence: 1,
        }],
      },
      {
        id: "caption-track",
        kind: "caption",
        items: [{
          id: "caption-1",
          startUs: 0,
          endUs: 2_000_000,
          text: "测试字幕",
          styleId: "default",
        }],
      },
    ],
    transitions: [],
    provenance: {
      goal: "测试剪映导出",
      genre: "vlog",
      methodologyIds: [],
      generatedAt: 1,
    },
    validation: { valid: true, errors: [], warnings: [] },
  };
}

function fakePythonRunner(): JianyingPythonRunner {
  return async (_scriptPath, args) => {
    const planPath = args[args.indexOf("--plan") + 1];
    const sourcePlan = JSON.parse(await fs.readFile(planPath, "utf8")) as EditPlan;
    const videoTrack = sourcePlan.tracks.find((track) => track.kind === "video");
    const sourcePath = videoTrack?.kind === "video"
      ? videoTrack.items[0]?.sourcePath
      : undefined;
    const draftRoot = args[args.indexOf("--draft-root") + 1];
    const projectName = args[args.indexOf("--project-name") + 1];
    const projectPath = path.join(draftRoot, projectName);
    await fs.mkdir(projectPath, { recursive: true });
    await fs.writeFile(
      path.join(projectPath, "draft_content.json"),
      JSON.stringify({
        materials: {
          effects: [],
          videos: [{ id: "video-material-1", path: sourcePath }],
        },
        tracks: [{
          id: "video-track",
          type: "video",
          segments: [{
            id: "video-segment-1",
            material_id: "video-material-1",
            extra_material_refs: [],
          }],
        }],
      }),
      "utf8",
    );
    return {
      stderr: "",
      stdout: JSON.stringify({
        projectName,
        draftPath: projectPath,
        draftContentPath: path.join(projectPath, "draft_content.json"),
        planId: "edit-jianying-test",
        durationUs: 4_000_000,
        width: 1920,
        height: 1080,
        fps: 30,
        trackCount: 2,
        videoClipCount: 1,
        audioClipCount: 0,
        captionCount: 1,
        overlayCount: 0,
        warnings: [],
      }),
    };
  };
}

async function fixture() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "clipiq-jianying-test-"));
  cleanupRoots.push(root);
  const draftRoot = path.join(root, "drafts");
  const sourcePath = path.join(root, "source.mp4");
  const scriptPath = path.join(root, "export.py");
  await fs.mkdir(draftRoot);
  await fs.writeFile(sourcePath, "video");
  await fs.writeFile(scriptPath, "# test");
  return { root, draftRoot, sourcePath, scriptPath };
}

describe("剪映草稿导出器", () => {
  it("清理 Windows 非法项目名", () => {
    expect(sanitizeJianyingProjectName(' ClipIQ: 郭庄 / 二剪?. ')).toBe(
      "ClipIQ- 郭庄 - 二剪-",
    );
  });

  it("在隔离目录生成、验证并原子安装草稿", async () => {
    const item = await fixture();
    const result = await exportJianyingDraft(plan(item.sourcePath), {
      draftRoot: item.draftRoot,
      projectName: "ClipIQ 郭庄二剪",
      pythonScriptPath: item.scriptPath,
      pythonRunner: fakePythonRunner(),
      now: () => 123,
    });

    expect(result).toEqual(expect.objectContaining({
      projectName: "ClipIQ 郭庄二剪",
      planId: "edit-jianying-test",
      videoClipCount: 1,
      captionCount: 1,
      sourceFileCount: 1,
    }));
    expect(JSON.parse(await fs.readFile(result.draftContentPath, "utf8")).tracks)
      .toHaveLength(1);
    const manifest = JSON.parse(await fs.readFile(result.manifestPath, "utf8"));
    expect(manifest.exportedAt).toBe(123);
    expect(manifest.draftContentSha256).toMatch(/^[a-f0-9]{64}$/);
    expect((await fs.readdir(item.draftRoot)).some((name) =>
      name.startsWith(".clipiq-stage-"))).toBe(false);
  });

  it("源素材缺失时停止且不创建草稿", async () => {
    const item = await fixture();
    const missingPath = path.join(item.root, "missing.mp4");
    await expect(exportJianyingDraft(plan(missingPath), {
      draftRoot: item.draftRoot,
      projectName: "ClipIQ 缺失测试",
      pythonScriptPath: item.scriptPath,
      pythonRunner: fakePythonRunner(),
    })).rejects.toThrow(/源素材不存在/);
    expect(await fs.readdir(item.draftRoot)).toEqual([]);
  });

  it("把外部 LUT 作为可编辑调色材料绑定到剪映视频片段", async () => {
    const item = await fixture();
    const sourcePlan = plan(item.sourcePath);
    sourcePlan.color = {
      lut: {
        kind: "cube_3d",
        sourcePath: path.join(item.root, "log-to-rec709.cube"),
        name: "log-to-rec709.cube",
        size: 33,
        fileSize: 1,
        mtimeMs: 1,
        sha256: "c".repeat(64),
      },
    };
    await fs.writeFile(sourcePlan.color.lut.sourcePath, "LUT");
    const result = await exportJianyingDraft(sourcePlan, {
      draftRoot: item.draftRoot,
      projectName: "ClipIQ LUT 边界",
      pythonScriptPath: item.scriptPath,
      pythonRunner: fakePythonRunner(),
    });
    expect(result.lutAppliedClipCount).toBe(1);
    expect(result.lutAssetPath).toContain("clipiq-assets");
    expect(await fs.stat(result.lutAssetPath!)).toEqual(
      expect.objectContaining({ size: 3 }),
    );
    const content = JSON.parse(await fs.readFile(result.draftContentPath, "utf8"));
    expect(content.materials.effects).toEqual([
      expect.objectContaining({
        name: "log-to-rec709.cube",
        path: result.lutAssetPath!.replaceAll("\\", "/"),
        type: "lut",
        value: 1,
      }),
    ]);
    expect(content.tracks[0].segments[0].extra_material_refs)
      .toContain(content.materials.effects[0].id);
  });
});
