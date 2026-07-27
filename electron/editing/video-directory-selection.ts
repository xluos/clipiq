import { createHash } from "node:crypto";
import path from "node:path";

export type VideoDirectoryEntry = {
  name: string;
  isFile: boolean;
  isSymbolicLink?: boolean;
};

export type SelectedVideoDirectory = {
  directoryPath: string;
  files: Array<{
    videoId: string;
    filePath: string;
    filename: string;
  }>;
  excludedHoldoutFiles: Array<{
    filename: string;
    reason: "frozen_holdout";
  }>;
  skippedEntryCount: number;
};

const FROZEN_HOLDOUT_NUMBER_RANGES: Readonly<
  Record<string, ReadonlySet<string>>
> = Object.freeze({
  午潮山: new Set(["0078", "0079", "0080"]),
  大理: new Set(["0183", "0184", "0185"]),
});

function normalizedDirectoryName(directoryPath: string): string {
  return path.basename(path.resolve(directoryPath)).normalize("NFKC");
}

function cameraSequenceTokens(filename: string): string[] {
  return filename
    .normalize("NFKC")
    .split(/[^0-9]+/)
    .filter((token) => token.length === 4);
}

export function isFrozenEditorialHoldoutFile(
  directoryPath: string,
  filename: string,
): boolean {
  const protectedSequences =
    FROZEN_HOLDOUT_NUMBER_RANGES[normalizedDirectoryName(directoryPath)];
  if (!protectedSequences) return false;
  return cameraSequenceTokens(filename).some((token) =>
    protectedSequences.has(token)
  );
}

function stableAssetVideoId(filePath: string): string {
  const normalized = path.resolve(filePath).normalize("NFKC").toLowerCase();
  return `asset-local-${createHash("sha256")
    .update(normalized)
    .digest("hex")
    .slice(0, 20)}`;
}

export function buildVideoDirectorySelection(input: {
  directoryPath: string;
  entries: readonly VideoDirectoryEntry[];
  supportedExtensions: readonly string[];
}): SelectedVideoDirectory {
  const directoryPath = path.resolve(input.directoryPath);
  const supportedExtensions = new Set(
    input.supportedExtensions.map((extension) =>
      extension.replace(/^\./, "").toLocaleLowerCase("en-US")
    ),
  );
  const files: SelectedVideoDirectory["files"] = [];
  const excludedHoldoutFiles: SelectedVideoDirectory["excludedHoldoutFiles"] =
    [];
  let skippedEntryCount = 0;

  const entries = [...input.entries].sort((left, right) =>
    left.name.localeCompare(right.name, "zh-CN", {
      numeric: true,
      sensitivity: "base",
    })
  );

  for (const entry of entries) {
    if (!entry.isFile || entry.isSymbolicLink) {
      skippedEntryCount += 1;
      continue;
    }
    const extension = path
      .extname(entry.name)
      .slice(1)
      .toLocaleLowerCase("en-US");
    if (!supportedExtensions.has(extension)) {
      skippedEntryCount += 1;
      continue;
    }
    if (isFrozenEditorialHoldoutFile(directoryPath, entry.name)) {
      excludedHoldoutFiles.push({
        filename: entry.name,
        reason: "frozen_holdout",
      });
      continue;
    }
    const filePath = path.join(directoryPath, entry.name);
    files.push({
      videoId: stableAssetVideoId(filePath),
      filePath,
      filename: entry.name,
    });
  }

  return {
    directoryPath,
    files,
    excludedHoldoutFiles,
    skippedEntryCount,
  };
}
