import fs from "node:fs/promises";
import path from "node:path";
import { buildBetaFeedbackBundle, type BetaFeedbackInput } from "../beta-feedback";
import { withIpcErrorBoundary } from "../ipc-error";

type IpcRegistrar = {
  handle: (channel: string, listener: (...args: any[]) => unknown) => void;
};

type AppLike = {
  getPath: (name: string) => string;
  getVersion: () => string;
};

type DialogLike = {
  showSaveDialog: (options: Record<string, unknown>) => Promise<{ canceled: boolean; filePath?: string }>;
  showOpenDialog: (options: Record<string, unknown>) => Promise<{ canceled: boolean; filePaths: string[] }>;
};

type ShellLike = {
  showItemInFolder: (filePath: string) => void;
  openPath: (filePath: string) => Promise<string>;
};

type HandlerDependencies = {
  ipcMain: IpcRegistrar;
  app: AppLike;
  dialog: DialogLike;
  shell: ShellLike;
  getDb: () => { exec: (sql: string) => unknown };
  log: { warn: (scope: string, message: string) => void };
  redactSensitiveText: (value: string) => string;
  redactSensitiveValue: <T>(value: T) => T;
};

export function registerBetaDataHandlers({
  ipcMain,
  app,
  dialog,
  shell,
  getDb,
  log,
  redactSensitiveText,
  redactSensitiveValue,
}: HandlerDependencies): void {
  ipcMain.handle("feedback:exportBeta", withIpcErrorBoundary(async (_event: unknown, input: Partial<BetaFeedbackInput> = {}) => {
    const description = String(input.description || "").trim();
    if (description.length < 10) throw new Error("反馈内容至少需要 10 个字");
    const category: BetaFeedbackInput["category"] = ["problem", "suggestion", "experience"].includes(input.category || "")
      ? input.category as BetaFeedbackInput["category"]
      : "experience";
    const date = new Date().toISOString().replace(/[:.]/g, "-");
    const selected = await dialog.showSaveDialog({
      title: "导出 Beta 反馈包",
      defaultPath: path.join(app.getPath("documents"), `ClipIQ-Beta-Feedback-${date}.json`),
      filters: [{ name: "JSON", extensions: ["json"] }],
    });
    if (selected.canceled || !selected.filePath) return { ok: true, cancelled: true };

    const samplesPath = path.join(app.getPath("userData"), "eta-samples.jsonl");
    const samples: Array<Record<string, unknown>> = [];
    try {
      const raw = await fs.readFile(samplesPath, "utf-8");
      for (const line of raw.trim().split("\n").filter(Boolean)) {
        try { samples.push(JSON.parse(line)); } catch { /* ignore malformed history */ }
      }
    } catch (error) {
      const code = error && typeof error === "object" && "code" in error ? error.code : undefined;
      if (code !== "ENOENT") {
        const message = error instanceof Error ? error.message : String(error);
        log.warn("feedback", `读取诊断摘要失败: ${message}`);
      }
    }
    const bundle = buildBetaFeedbackBundle(
      { category, description, contact: input.contact },
      {
        appVersion: app.getVersion(),
        platform: process.platform,
        arch: process.arch,
        electronVersion: process.versions.electron || "unknown",
        samples,
        sanitize: redactSensitiveValue,
      },
    );
    await fs.writeFile(selected.filePath, `${JSON.stringify(bundle, null, 2)}\n`, "utf-8");
    shell.showItemInFolder(selected.filePath);
    return { ok: true, filePath: selected.filePath };
  }, {
    code: "BETA_FEEDBACK_EXPORT_FAILED",
    userAction: "检查保存目录权限后重试",
    sanitize: redactSensitiveText,
  }));

  ipcMain.handle("data:createBackup", withIpcErrorBoundary(async () => {
    const selected = await dialog.showOpenDialog({
      title: "选择 ClipIQ 备份保存位置",
      properties: ["openDirectory", "createDirectory"],
    });
    if (selected.canceled || !selected.filePaths[0]) return { ok: true, cancelled: true };
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    const backupPath = path.join(selected.filePaths[0], `ClipIQ-Backup-${stamp}`);
    await fs.mkdir(backupPath, { recursive: false });
    const dbBackupPath = path.join(backupPath, "data.db");
    const escapedDbBackupPath = dbBackupPath.replace(/'/g, "''");
    getDb().exec(`VACUUM INTO '${escapedDbBackupPath}'`);

    const configPath = path.join(app.getPath("userData"), "config.json");
    await fs.copyFile(configPath, path.join(backupPath, "config.json")).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT") throw error;
    });
    await fs.writeFile(path.join(backupPath, "manifest.json"), `${JSON.stringify({
      schemaVersion: 1,
      createdAt: new Date().toISOString(),
      appVersion: app.getVersion(),
      contents: ["data.db", "config.json"],
      mediaIncluded: false,
      note: "视频和分析 artifact 仍保留在原 userData/videos 目录；API Key 密文受当前操作系统账户保护。",
    }, null, 2)}\n`, "utf-8");
    await shell.openPath(backupPath);
    return { ok: true, backupPath };
  }, {
    code: "DATA_BACKUP_FAILED",
    userAction: "选择可写目录并确认磁盘空间后重试",
    sanitize: redactSensitiveText,
  }));
}
