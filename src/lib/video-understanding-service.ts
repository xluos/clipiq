import type {
  Shot,
  UnderstandingCapability,
  UnderstandingLevel,
  VideoUnderstanding,
} from "../types";
import type { UnderstandingProgressEvent } from "../electron-api";

export type SharedVideoUnderstandingApi = {
  listShots(videoId?: string): Promise<Shot[]>;
  getVideoUnderstanding(videoId: string): Promise<VideoUnderstanding | null>;
  ensureVideoUnderstanding(input: {
    videoId: string;
    level: UnderstandingLevel;
    forceCapabilities?: UnderstandingCapability[];
  }): Promise<VideoUnderstanding>;
  onUnderstandingProgress?(
    callback: (event: UnderstandingProgressEvent) => void,
  ): () => void;
};

const REQUIRED: Record<UnderstandingLevel, UnderstandingCapability[]> = {
  index: ["media", "shots"],
  semantic: ["media", "shots", "transcript", "shot_descriptions", "persons"],
  editing: ["media", "shots", "transcript", "shot_descriptions", "persons", "events", "speakers"],
};

export function needsVideoUnderstanding(shots: Shot[]): boolean {
  return shots.length === 0;
}

export async function ensureVideoUnderstood(
  api: SharedVideoUnderstandingApi,
  videoId: string,
  options: {
    level?: UnderstandingLevel;
    forceCapabilities?: UnderstandingCapability[];
    onProgress?: (event: UnderstandingProgressEvent) => void;
  } = {},
): Promise<{ reused: boolean; understanding: VideoUnderstanding; shots: Shot[] }> {
  const level = options.level || "semantic";
  const existing = await api.getVideoUnderstanding(videoId);
  const reused = !options.forceCapabilities?.length
    && existing?.status !== "failed"
    && REQUIRED[level].every((capability) => existing?.completedCapabilities.includes(capability));
  if (existing && reused) {
    return { reused: true, understanding: existing, shots: await api.listShots(videoId) };
  }
  const unsubscribe = api.onUnderstandingProgress?.((event) => {
    if (event.videoId === videoId) options.onProgress?.(event);
  });
  try {
    const understanding = await api.ensureVideoUnderstanding({
      videoId,
      level,
      forceCapabilities: options.forceCapabilities,
    });
    if (understanding.status === "failed") throw new Error("视频理解失败");
    return { reused: false, understanding, shots: await api.listShots(videoId) };
  } finally {
    unsubscribe?.();
  }
}
