import type { StudioSession } from "../../types";

export function createStudioSessionFromAssets(
  assetIds: string[],
  options: { id?: string; now?: string } = {},
): StudioSession {
  const now = options.now || new Date().toISOString();
  return {
    id: options.id || `ses-${Date.now()}`,
    goal: "",
    canvas: { width: 1920, height: 1080, fps: 30 },
    appliedMethodologies: [],
    usedAssetIds: [...new Set(assetIds.filter(Boolean))],
    missingShots: [],
    createdAt: now,
    updatedAt: now,
    output: { kind: "idea" },
  };
}
