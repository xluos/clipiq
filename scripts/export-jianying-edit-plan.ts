import { DatabaseSync } from "node:sqlite";
import * as os from "node:os";
import * as path from "node:path";
import type { EditPlan } from "../src/types";
import { exportJianyingDraft } from "../electron/editing/exporters/jianying-exporter";

function option(name: string): string | undefined {
  const index = process.argv.indexOf(name);
  if (index < 0) return undefined;
  return process.argv[index + 1];
}

function requiredOption(name: string): string {
  const value = option(name)?.trim();
  if (!value) throw new Error(`缺少参数 ${name}`);
  return value;
}

function defaultUserDataPath(): string {
  if (process.platform === "win32") {
    return path.join(process.env.APPDATA || path.join(os.homedir(), "AppData", "Roaming"), "clipiq");
  }
  if (process.platform === "darwin") {
    return path.join(os.homedir(), "Library", "Application Support", "clipiq");
  }
  return path.join(os.homedir(), ".config", "clipiq");
}

function defaultJianyingDraftRoot(): string {
  if (process.platform !== "win32") {
    throw new Error("非 Windows 环境必须显式提供 --draft-root");
  }
  return path.join(
    process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local"),
    "JianyingPro",
    "User Data",
    "Projects",
    "com.lveditor.draft",
  );
}

async function main() {
  const planId = requiredOption("--plan-id");
  const projectName = requiredOption("--project-name");
  const databasePath = path.resolve(
    option("--db") || path.join(defaultUserDataPath(), "data.db"),
  );
  const draftRoot = path.resolve(option("--draft-root") || defaultJianyingDraftRoot());
  const database = new DatabaseSync(databasePath, { readOnly: true });
  try {
    const row = database.prepare(
      "SELECT plan_json FROM edit_plans WHERE id = ?",
    ).get(planId) as { plan_json?: string } | undefined;
    if (!row?.plan_json) throw new Error(`EditPlan 不存在: ${planId}`);
    const plan = JSON.parse(row.plan_json) as EditPlan;
    const result = await exportJianyingDraft(plan, {
      draftRoot,
      projectName,
      pythonScriptPath: path.resolve("electron", "export-jianying-draft.py"),
    });
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  } finally {
    database.close();
  }
}

main().catch((error) => {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
});
