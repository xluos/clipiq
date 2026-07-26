import { randomUUID } from "node:crypto";
import * as fsSync from "node:fs";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { inspectCubeLut } from "../electron/editing/color-lut";
import { exportJianyingDraft } from "../electron/editing/exporters/jianying-exporter";
import { renderEditPlanProxy } from "../electron/editing/proxy-renderer";
import { repairEditPlanSpeechBoundaries } from "../electron/editing/speech-plan-repair";
import { createEditPlanRepository } from "../electron/repositories/edit-plan-repository";
import { createShotRepository } from "../electron/repositories/shot-repository";
import { createStudioSessionRepository } from "../electron/repositories/studio-session-repository";

function argument(name: string): string | undefined {
  const index = process.argv.indexOf(name);
  return index >= 0 ? process.argv[index + 1] : undefined;
}

function requiredArgument(name: string): string {
  const value = argument(name)?.trim();
  if (!value) throw new Error(`缺少参数 ${name}`);
  return value;
}

async function main(): Promise<void> {
  const planId = requiredArgument("--plan-id");
  const appData = process.env.APPDATA || path.join(os.homedir(), "AppData", "Roaming");
  const databasePath = path.resolve(
    argument("--database") || path.join(appData, "clipiq", "data.db"),
  );
  const ffmpegPath = path.resolve(requiredArgument("--ffmpeg"));
  const ffprobePath = path.resolve(requiredArgument("--ffprobe"));
  const destinationPath = path.resolve(requiredArgument("--output"));
  const draftRoot = path.resolve(requiredArgument("--jianying-draft-root"));
  const projectName = requiredArgument("--project-name");
  const pythonScriptPath = path.resolve(
    argument("--jianying-script")
      || path.join(process.cwd(), "electron", "export-jianying-draft.py"),
  );
  const lutPath = argument("--lut");
  const dryRun = process.argv.includes("--dry-run");
  const db = new DatabaseSync(databasePath);
  try {
    const editPlans = createEditPlanRepository(db);
    const shots = createShotRepository(db);
    const sessions = createStudioSessionRepository(db);
    const sourcePlan = editPlans.get(planId);
    if (!sourcePlan) throw new Error(`EditPlan 不存在：${planId}`);
    const now = Date.now();
    const newPlanId = `edit-${randomUUID()}`;
    const repaired = repairEditPlanSpeechBoundaries(
      sourcePlan,
      shots.list(),
      {
        newPlanId,
        generatedAt: now,
        sourceExists: (sourcePath) => {
          try {
            return fsSync.statSync(sourcePath).isFile();
          } catch {
            return false;
          }
        },
      },
    );
    if (lutPath) {
      repaired.plan.color = {
        lut: await inspectCubeLut(path.resolve(lutPath)),
      };
    }
    if (dryRun) {
      process.stdout.write(`${JSON.stringify({
        plan: {
          id: repaired.plan.id,
          valid: repaired.plan.validation.valid,
          errors: repaired.plan.validation.errors,
          warnings: repaired.plan.validation.warnings,
          actualDurationUs: repaired.plan.actualDurationUs,
          targetDurationUs: repaired.plan.targetDurationUs,
          color: repaired.plan.color,
        },
        report: repaired.report,
      }, null, 2)}\n`);
      return;
    }
    editPlans.save(repaired.plan);
    sessions.upsert({
      id: repaired.plan.sessionId,
      currentEditPlanId: repaired.plan.id,
    });

    const userDataRoot = path.dirname(databasePath);
    const rendered = await renderEditPlanProxy(repaired.plan, {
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
    editPlans.save({ ...repaired.plan, status: "rendered" });

    const jianying = await exportJianyingDraft(repaired.plan, {
      draftRoot,
      projectName,
      pythonScriptPath,
    });
    process.stdout.write(`${JSON.stringify({
      planId: repaired.plan.id,
      report: repaired.report,
      rendered: {
        ...rendered,
        exportedPath: destinationPath,
      },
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
