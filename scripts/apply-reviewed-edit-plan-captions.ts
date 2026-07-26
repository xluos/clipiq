import { randomUUID } from "node:crypto";
import * as fsSync from "node:fs";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { shotSubtitleEvidence } from "../electron/editing/edit-plan-compiler";
import { validateEditPlan } from "../electron/editing/edit-plan-validator";
import { exportJianyingDraft } from "../electron/editing/exporters/jianying-exporter";
import { renderEditPlanProxy } from "../electron/editing/proxy-renderer";
import { createEditPlanRepository } from "../electron/repositories/edit-plan-repository";
import { createShotRepository } from "../electron/repositories/shot-repository";
import { createStudioSessionRepository } from "../electron/repositories/studio-session-repository";
import type { CaptionCue, EditPlan, Shot } from "../src/types";

function option(name: string): string | undefined {
  const index = process.argv.indexOf(name);
  return index >= 0 ? process.argv[index + 1] : undefined;
}

function requiredOption(name: string): string {
  const value = option(name)?.trim();
  if (!value) throw new Error(`缺少参数 ${name}`);
  return value;
}

function shotRange(shot: Shot) {
  return {
    startUs: Math.max(0, Math.round(shot.startSec * 1_000_000)),
    endUs: Math.max(0, Math.round(shot.endSec * 1_000_000)),
  };
}

async function main(): Promise<void> {
  const sourcePlanId = requiredOption("--plan-id");
  const reviewPath = path.resolve(requiredOption("--review"));
  const ffmpegPath = path.resolve(requiredOption("--ffmpeg"));
  const ffprobePath = path.resolve(requiredOption("--ffprobe"));
  const destinationPath = path.resolve(requiredOption("--output"));
  const draftRoot = path.resolve(requiredOption("--jianying-draft-root"));
  const projectName = requiredOption("--project-name");
  const appData = process.env.APPDATA
    || path.join(os.homedir(), "AppData", "Roaming");
  const databasePath = path.resolve(
    option("--database") || path.join(appData, "clipiq", "data.db"),
  );
  const pythonScriptPath = path.resolve(
    option("--jianying-script")
      || path.join(process.cwd(), "electron", "export-jianying-draft.py"),
  );
  const review = JSON.parse(await fs.readFile(reviewPath, "utf8")) as {
    source?: string;
    clips?: Array<{
      clipIndex?: number;
      captions?: Array<{ fromMs?: number; toMs?: number; text?: string }>;
    }>;
  };
  const db = new DatabaseSync(databasePath);
  try {
    const editPlans = createEditPlanRepository(db);
    const shotRepository = createShotRepository(db);
    const sessions = createStudioSessionRepository(db);
    const sourcePlan = editPlans.get(sourcePlanId);
    if (!sourcePlan) throw new Error(`EditPlan 不存在：${sourcePlanId}`);
    const videoTrack = sourcePlan.tracks.find((track) => track.kind === "video");
    if (videoTrack?.kind !== "video") throw new Error("EditPlan 缺少视频轨道");
    const captionsByClip = new Map(
      (review.clips || []).map((clip) => [Number(clip.clipIndex), clip.captions || []]),
    );
    const newPlanId = `edit-${randomUUID()}`;
    const captionItems: CaptionCue[] = [];
    for (const [index, clip] of videoTrack.items.entries()) {
      const clipDurationUs = Math.round(
        (clip.sourceOutUs - clip.sourceInUs) / clip.speed,
      );
      for (const [captionIndex, item] of (captionsByClip.get(index + 1) || []).entries()) {
        const fromUs = Math.max(0, Math.round(Number(item.fromMs) * 1_000));
        const toUs = Math.min(
          clipDurationUs,
          Math.max(0, Math.round(Number(item.toMs) * 1_000)),
        );
        const text = String(item.text || "").trim();
        if (!text || toUs <= fromUs) continue;
        captionItems.push({
          id: `${newPlanId}-caption-${index + 1}-${captionIndex + 1}`,
          startUs: clip.timelineInUs + fromUs,
          endUs: clip.timelineInUs + toUs,
          text,
          styleId: "proxy-default",
        });
      }
    }
    const captionTrackIndex = sourcePlan.tracks.findIndex(
      (track) => track.kind === "caption",
    );
    const tracks = structuredClone(sourcePlan.tracks);
    const captionTrack = {
      id: `${newPlanId}-caption-track-1`,
      kind: "caption" as const,
      items: captionItems,
    };
    if (captionTrackIndex >= 0) tracks[captionTrackIndex] = captionTrack;
    else tracks.splice(1, 0, captionTrack);

    const now = Date.now();
    const plan: EditPlan = {
      ...structuredClone(sourcePlan),
      id: newPlanId,
      revision: (sourcePlan.revision || 1) + 1,
      parentPlanId: sourcePlan.id,
      status: "validated",
      tracks,
      provenance: {
        ...structuredClone(sourcePlan.provenance),
        generatedAt: now,
        plannerProvider: "caption-review",
        plannerModel: review.source || "whisper+review",
        plannerOutput: `${sourcePlan.provenance.plannerOutput || ""}\n字幕复审：${review.source || "whisper+review"}`.trim(),
      },
    };
    const shots = shotRepository.list();
    plan.validation = validateEditPlan(plan, {
      shots: new Map(shots.map((shot) => [
        shot.id,
        {
          shotId: shot.id,
          videoId: videoTrack.items.find((clip) => clip.shotId === shot.id)?.videoId
            || shot.videoId,
          sourcePath: videoTrack.items.find((clip) => clip.shotId === shot.id)?.sourcePath
            || "",
          ...shotRange(shot),
          subtitleSegments: shotSubtitleEvidence(shot),
        },
      ])),
      sourceExists: (sourcePath) => {
        try {
          return fsSync.statSync(sourcePath).isFile();
        } catch {
          return false;
        }
      },
    });
    if (!plan.validation.valid) {
      throw new Error(
        `字幕复审计划校验失败：${plan.validation.errors.map((item) => item.message).join("；")}`,
      );
    }
    editPlans.save(plan);
    sessions.upsert({ id: plan.sessionId, currentEditPlanId: plan.id });

    const userDataRoot = path.dirname(databasePath);
    const rendered = await renderEditPlanProxy(plan, {
      ffmpegPath,
      ffprobePath,
      outputRoot: path.join(userDataRoot, "edit-previews"),
      cacheRoot: path.join(userDataRoot, "cache", "editing", "final-segments"),
      quality: "final",
      subtitleMode: "burn",
      onProgress: (progress) => {
        process.stderr.write(
          `[${String(progress.progress).padStart(3, " ")}%] ${progress.stage}`
          + `${progress.message ? ` · ${progress.message}` : ""}\n`,
        );
      },
    });
    await fs.mkdir(path.dirname(destinationPath), { recursive: true });
    await fs.copyFile(rendered.outputPath, destinationPath);
    editPlans.save({ ...plan, status: "rendered" });
    const jianying = await exportJianyingDraft(plan, {
      draftRoot,
      projectName,
      pythonScriptPath,
    });
    process.stdout.write(`${JSON.stringify({
      planId: plan.id,
      sourcePlanId,
      captionCount: captionItems.length,
      rendered: { ...rendered, exportedPath: destinationPath },
      jianying,
    }, null, 2)}\n`);
  } finally {
    db.close();
  }
}

main().catch((error) => {
  process.stderr.write(`${error instanceof Error ? error.stack || error.message : String(error)}\n`);
  process.exitCode = 1;
});
