import {
  constants,
  accessSync,
  existsSync,
  readFileSync,
  readdirSync,
  statSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";

export type EditingAppKind = "jianying" | "capcut";

export type EditingAppMetadata = {
  name?: string;
  bundleId?: string;
  version?: string;
  build?: string;
};

export type EditingAppInstallation = {
  kind: EditingAppKind;
  name: string;
  appPath: string;
  bundleId?: string;
  version?: string;
  build?: string;
  readable: boolean;
  compatibility: "verified" | "unverified";
};

export type EditingDraftRoot = {
  kind: EditingAppKind;
  path: string;
  source: "known_default" | "discovered" | "override";
  exists: boolean;
  isDirectory: boolean;
  readable: boolean;
  writable: boolean;
  projectCount: number;
};

export type EditingAppEnvironmentIssue = {
  code: string;
  severity: "info" | "warning" | "error";
  message: string;
  kind?: EditingAppKind;
  path?: string;
};

export type EditingAppEnvironmentReport = {
  platform: string;
  detectedAt: number;
  readiness:
    | "unsupported_platform"
    | "not_installed"
    | "app_detected"
    | "ready_for_spike";
  exporterReady: boolean;
  installations: EditingAppInstallation[];
  draftRoots: EditingDraftRoot[];
  issues: EditingAppEnvironmentIssue[];
};

export type VerifiedEditingAppTarget = {
  kind: EditingAppKind;
  bundleId: string;
  version: string;
  build: string;
  reportId: string;
  testedAt: string;
};

export type EditingAppEnvironmentOptions = {
  platform?: string;
  homeDir?: string;
  applicationRoots?: string[];
  draftRootCandidates?: Array<{
    kind: EditingAppKind;
    path: string;
  }>;
  verifiedTargets?: ReadonlyArray<VerifiedEditingAppTarget>;
  readAppMetadata?: (appPath: string) => EditingAppMetadata;
  canAccess?: (targetPath: string, mode: number) => boolean;
  detectedAt?: number;
};

const KNOWN_MAC_APP_NAMES = [
  "剪映专业版.app",
  "JianyingPro.app",
  "CapCut.app",
];

const KNOWN_WINDOWS_EXECUTABLES = [
  "JianyingPro.exe",
  "CapCut.exe",
];

// 只有真机打开/保存/重启/导出与隔离写入检查通过的精确 build 才能加入。
export const VERIFIED_EDITING_APP_TARGETS:
  ReadonlyArray<VerifiedEditingAppTarget> = Object.freeze([{
    kind: "jianying",
    bundleId: "com.lemon.lv",
    version: "11.1.0",
    build: "11.1.0.14287",
    reportId: "jianying-win-11.1.0.14287-rich-20260725",
    testedAt: "2026-07-25T16:00:00.000Z",
  }]);

function canAccessDefault(targetPath: string, mode: number): boolean {
  try {
    accessSync(targetPath, mode);
    return true;
  } catch {
    return false;
  }
}

function readMacAppMetadata(appPath: string): EditingAppMetadata {
  const plistPath = path.join(appPath, "Contents", "Info.plist");
  if (!existsSync(plistPath)) return {};
  const result = spawnSync("/usr/bin/plutil", [
    "-convert",
    "json",
    "-o",
    "-",
    plistPath,
  ], {
    encoding: "utf8",
    timeout: 5_000,
    maxBuffer: 1024 * 1024,
  });
  if (result.error || result.status !== 0) return {};
  try {
    const value = JSON.parse(result.stdout) as Record<string, unknown>;
    return {
      name: String(
        value.CFBundleDisplayName
        || value.CFBundleName
        || "",
      ).trim() || undefined,
      bundleId: String(value.CFBundleIdentifier || "").trim() || undefined,
      version: String(value.CFBundleShortVersionString || "").trim() || undefined,
      build: String(value.CFBundleVersion || "").trim() || undefined,
    };
  } catch {
    return {};
  }
}

function readWindowsPacketMetadata(appPath: string): EditingAppMetadata {
  const kind = inferKind(appPath);
  const appName = kind === "capcut" ? "CapCut" : "剪映专业版";
  const bundleId = kind === "capcut"
    ? "com.lemon.lvoverseas"
    : "com.lemon.lv";
  const versionDirectory = path.basename(path.dirname(appPath));
  const appsDirectory = /^\d+(?:\.\d+){2,}$/.test(versionDirectory)
    ? path.dirname(path.dirname(appPath))
    : path.dirname(appPath);
  const packetNames = kind === "capcut"
    ? ["CapCutPacket.xml", "JianyingProPacket.xml"]
    : ["JianyingProPacket.xml"];
  for (const packetName of packetNames) {
    const packetPath = path.join(appsDirectory, packetName);
    if (!existsSync(packetPath)) continue;
    try {
      const packet = readFileSync(packetPath, "utf8");
      const version = packet.match(/<appver\s+value="([^"]+)"/i)?.[1]?.trim();
      const build = packet.match(/<full_appver\s+value="([^"]+)"/i)?.[1]?.trim();
      return {
        name: appName,
        bundleId,
        ...(version ? { version } : {}),
        ...(build ? { build } : {}),
      };
    } catch {
      // 安装清单不可读时继续从版本目录推断。
    }
  }
  if (/^\d+(?:\.\d+){2,}$/.test(versionDirectory)) {
    const versionParts = versionDirectory.split(".");
    return {
      name: appName,
      bundleId,
      version: versionParts.slice(0, 3).join("."),
      build: versionDirectory,
    };
  }
  return { name: appName, bundleId };
}

function readAppMetadataDefault(
  appPath: string,
  platform: string,
): EditingAppMetadata {
  if (platform === "win32") return readWindowsPacketMetadata(appPath);
  return readMacAppMetadata(appPath);
}

function inferKind(value: string): EditingAppKind | undefined {
  const normalized = value.toLocaleLowerCase();
  if (
    normalized.includes("capcut")
    || normalized.includes("lvoverseas")
  ) {
    return "capcut";
  }
  if (
    normalized.includes("剪映")
    || normalized.includes("jianying")
    || normalized.includes("com.lemon.lv")
  ) {
    return "jianying";
  }
  return undefined;
}

function editingAppPathCandidates(
  applicationRoots: string[],
  platform: string,
): string[] {
  const values = new Set<string>();
  for (const root of applicationRoots) {
    if (platform === "win32") {
      const versionedKinds = new Set<EditingAppKind>();
      try {
        for (const entry of readdirSync(root, { withFileTypes: true })) {
          if (!entry.isDirectory() || !/^\d+(?:\.\d+){2,}$/.test(entry.name)) {
            continue;
          }
          for (const executable of KNOWN_WINDOWS_EXECUTABLES) {
            const executablePath = path.join(root, entry.name, executable);
            if (!existsSync(executablePath)) continue;
            values.add(executablePath);
            const kind = inferKind(executable);
            if (kind) versionedKinds.add(kind);
          }
        }
      } catch {
        // 应用目录不存在或不可读时继续检查其他候选根目录。
      }
      for (const executable of KNOWN_WINDOWS_EXECUTABLES) {
        const kind = inferKind(executable);
        if (kind && !versionedKinds.has(kind)) {
          values.add(path.join(root, executable));
        }
      }
      continue;
    }
    for (const name of KNOWN_MAC_APP_NAMES) values.add(path.join(root, name));
    try {
      for (const entry of readdirSync(root, { withFileTypes: true })) {
        if (
          entry.isDirectory()
          && entry.name.endsWith(".app")
          && inferKind(entry.name)
        ) {
          values.add(path.join(root, entry.name));
        }
      }
    } catch {
      // 应用目录不存在或不可读时继续检查其他候选根目录。
    }
  }
  return [...values].sort();
}

function defaultDraftRootCandidates(
  homeDir: string,
  platform: string,
): NonNullable<EditingAppEnvironmentOptions["draftRootCandidates"]> {
  if (platform === "win32") {
    return [
      {
        kind: "jianying",
        path: path.join(
          homeDir,
          "AppData",
          "Local",
          "JianyingPro",
          "User Data",
          "Projects",
          "com.lveditor.draft",
        ),
      },
      {
        kind: "capcut",
        path: path.join(
          homeDir,
          "AppData",
          "Local",
          "CapCut",
          "User Data",
          "Projects",
          "com.lveditor.draft",
        ),
      },
    ];
  }
  return [
    {
      kind: "jianying",
      path: path.join(
        homeDir,
        "Movies",
        "JianyingPro",
        "User Data",
        "Projects",
        "com.lveditor.draft",
      ),
    },
    {
      kind: "jianying",
      path: path.join(
        homeDir,
        "Library",
        "Application Support",
        "JianyingPro",
        "User Data",
        "Projects",
        "com.lveditor.draft",
      ),
    },
    {
      kind: "capcut",
      path: path.join(
        homeDir,
        "Movies",
        "CapCut",
        "User Data",
        "Projects",
        "com.lveditor.draft",
      ),
    },
    {
      kind: "capcut",
      path: path.join(
        homeDir,
        "Library",
        "Application Support",
        "CapCut",
        "User Data",
        "Projects",
        "com.lveditor.draft",
      ),
    },
  ];
}

function discoveredDraftRootCandidates(
  homeDir: string,
  platform: string,
): Array<{
  kind: EditingAppKind;
  path: string;
}> {
  const values: Array<{ kind: EditingAppKind; path: string }> = [];
  const bases = platform === "win32"
    ? [path.join(homeDir, "AppData", "Local")]
    : [
      path.join(homeDir, "Movies"),
      path.join(homeDir, "Library", "Application Support"),
    ];
  for (const base of bases) {
    try {
      for (const entry of readdirSync(base, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue;
        const kind = inferKind(entry.name);
        if (!kind) continue;
        values.push({
          kind,
          path: path.join(
            base,
            entry.name,
            "User Data",
            "Projects",
            "com.lveditor.draft",
          ),
        });
      }
    } catch {
      // 用户目录尚未创建时没有可发现项。
    }
  }
  return values;
}

function inspectDraftRoot(
  candidate: {
    kind: EditingAppKind;
    path: string;
  },
  source: EditingDraftRoot["source"],
  canAccess: (targetPath: string, mode: number) => boolean,
): EditingDraftRoot {
  const exists = existsSync(candidate.path);
  let isDirectory = false;
  let projectCount = 0;
  if (exists) {
    try {
      isDirectory = statSync(candidate.path).isDirectory();
      if (isDirectory) {
        projectCount = readdirSync(candidate.path, { withFileTypes: true })
          .filter((entry) => entry.isDirectory() && !entry.name.startsWith("."))
          .length;
      }
    } catch {
      isDirectory = false;
    }
  }
  return {
    kind: candidate.kind,
    path: candidate.path,
    source,
    exists,
    isDirectory,
    readable: exists && isDirectory
      ? canAccess(candidate.path, constants.R_OK)
      : false,
    writable: exists && isDirectory
      ? canAccess(candidate.path, constants.W_OK)
      : false,
    projectCount,
  };
}

function defaultApplicationRoots(
  homeDir: string,
  platform: string,
): string[] {
  if (platform === "win32") {
    const localAppData = process.env.LOCALAPPDATA
      || path.join(homeDir, "AppData", "Local");
    const programFiles = [
      process.env.ProgramFiles,
      process.env["ProgramFiles(x86)"],
    ].filter((value): value is string => Boolean(value));
    return [...new Set([
      path.join(localAppData, "JianyingPro", "Apps"),
      path.join(localAppData, "CapCut", "Apps"),
      ...programFiles.flatMap((root) => [
        path.join(root, "JianyingPro"),
        path.join(root, "CapCut"),
      ]),
    ])];
  }
  return [
    "/Applications",
    path.join(homeDir, "Applications"),
  ];
}

export function detectEditingAppEnvironment(
  options: EditingAppEnvironmentOptions = {},
): EditingAppEnvironmentReport {
  const platform = options.platform || process.platform;
  const homeDir = options.homeDir || os.homedir();
  const detectedAt = options.detectedAt ?? Date.now();
  const issues: EditingAppEnvironmentIssue[] = [];
  if (platform !== "darwin" && platform !== "win32") {
    return {
      platform,
      detectedAt,
      readiness: "unsupported_platform",
      exporterReady: false,
      installations: [],
      draftRoots: [],
      issues: [{
        code: "PLATFORM_UNSUPPORTED",
        severity: "error",
        message: "当前只支持 macOS 和 Windows 剪映/CapCut 环境探测。",
      }],
    };
  }

  const applicationRoots = options.applicationRoots
    || defaultApplicationRoots(homeDir, platform);
  const readAppMetadata = options.readAppMetadata
    || ((appPath: string) => readAppMetadataDefault(appPath, platform));
  const canAccess = options.canAccess || canAccessDefault;
  const verifiedTargets = options.verifiedTargets || VERIFIED_EDITING_APP_TARGETS;
  const installations: EditingAppInstallation[] = [];

  for (const appPath of editingAppPathCandidates(applicationRoots, platform)) {
    if (!existsSync(appPath)) continue;
    let isValidInstallation = false;
    try {
      const stat = statSync(appPath);
      isValidInstallation = platform === "win32"
        ? stat.isFile()
        : stat.isDirectory();
    } catch {
      // 后续按未安装处理。
    }
    if (!isValidInstallation) continue;
    const metadata = readAppMetadata(appPath);
    const kind = inferKind([
      path.basename(appPath),
      metadata.name,
      metadata.bundleId,
    ].filter(Boolean).join(" "));
    if (!kind) continue;
    const compatibility = metadata.bundleId
      && metadata.version
      && metadata.build
      && verifiedTargets.some((target) =>
        target.kind === kind
        && target.bundleId === metadata.bundleId
        && target.version === metadata.version
        && target.build === metadata.build
        && Boolean(target.reportId)
        && Number.isFinite(Date.parse(target.testedAt)))
      ? "verified"
      : "unverified";
    installations.push({
      kind,
      name: metadata.name || path.basename(appPath, path.extname(appPath)),
      appPath,
      ...(metadata.bundleId ? { bundleId: metadata.bundleId } : {}),
      ...(metadata.version ? { version: metadata.version } : {}),
      ...(metadata.build ? { build: metadata.build } : {}),
      readable: canAccess(appPath, constants.R_OK),
      compatibility,
    });
  }
  installations.sort((left, right) =>
    left.kind.localeCompare(right.kind)
    || left.appPath.localeCompare(right.appPath));

  const draftCandidates = options.draftRootCandidates
    ? options.draftRootCandidates.map((candidate) => ({
      ...candidate,
      source: "override" as const,
    }))
    : [
      ...defaultDraftRootCandidates(homeDir, platform).map((candidate) => ({
        ...candidate,
        source: "known_default" as const,
      })),
      ...discoveredDraftRootCandidates(homeDir, platform).map((candidate) => ({
        ...candidate,
        source: "discovered" as const,
      })),
    ];
  const seenDraftRoots = new Set<string>();
  const draftRoots = draftCandidates.flatMap((candidate) => {
    const key = `${candidate.kind}:${path.resolve(candidate.path)}`;
    if (seenDraftRoots.has(key)) return [];
    seenDraftRoots.add(key);
    return [inspectDraftRoot(
      { ...candidate, path: path.resolve(candidate.path) },
      candidate.source,
      canAccess,
    )];
  });

  if (installations.length === 0) {
    issues.push({
      code: "EDITING_APP_NOT_FOUND",
      severity: "warning",
      message: "没有检测到剪映专业版或 CapCut。",
    });
  }
  for (const installation of installations) {
    if (!installation.version) {
      issues.push({
        code: "APP_VERSION_UNKNOWN",
        severity: "warning",
        message: `${installation.name} 已安装，但无法读取版本。`,
        kind: installation.kind,
        path: installation.appPath,
      });
    } else if (installation.compatibility !== "verified") {
      issues.push({
        code: "TARGET_VERSION_UNVERIFIED",
        severity: "info",
        message: `${installation.name} ${installation.version} 尚未通过完整固定用例真机验证。`,
        kind: installation.kind,
        path: installation.appPath,
      });
    }
    const matchingRoots = draftRoots.filter((root) =>
      root.kind === installation.kind && root.exists);
    if (matchingRoots.length === 0) {
      issues.push({
        code: "DRAFT_ROOT_NOT_FOUND",
        severity: "warning",
        message: `${installation.name} 尚未发现已有草稿根目录；探测器不会自动创建。`,
        kind: installation.kind,
      });
    }
  }
  for (const root of draftRoots.filter((item) => item.exists)) {
    if (!root.isDirectory || !root.readable) {
      issues.push({
        code: "DRAFT_ROOT_UNREADABLE",
        severity: "error",
        message: "草稿根目录存在但不可读。",
        kind: root.kind,
        path: root.path,
      });
    } else if (!root.writable) {
      issues.push({
        code: "DRAFT_ROOT_NOT_WRITABLE",
        severity: "error",
        message: "草稿根目录不可写，不能创建隔离测试草稿。",
        kind: root.kind,
        path: root.path,
      });
    }
  }

  const environmentReady = installations.some((installation) =>
    installation.readable
    && draftRoots.some((root) =>
      root.kind === installation.kind
      && root.exists
      && root.isDirectory
      && root.readable
      && root.writable));
  const exporterReady = installations.some((installation) =>
    installation.compatibility === "verified"
    && installation.readable
    && draftRoots.some((root) =>
      root.kind === installation.kind
      && root.exists
      && root.isDirectory
      && root.readable
      && root.writable));
  return {
    platform,
    detectedAt,
    readiness: installations.length === 0
      ? "not_installed"
      : environmentReady
        ? "ready_for_spike"
        : "app_detected",
    exporterReady,
    installations,
    draftRoots,
    issues,
  };
}
