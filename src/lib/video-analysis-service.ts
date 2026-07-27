import type {
  Analysis,
  AnalysisProgressEvent,
  Shot,
  Video,
} from "../types";

export type SharedVideoAnalysisApi = {
  listShots(videoId?: string): Promise<Shot[]>;
  analyzeVideo(payload: {
    videoId: string;
    pipelineId: string;
  }): Promise<Analysis>;
  onAnalysisProgress?(
    callback: (event: AnalysisProgressEvent) => void,
  ): () => void;
};

export type EnsureVideoAnalysisResult = {
  reused: boolean;
  analysis?: Analysis;
  shots: Shot[];
};

export function needsVideoAnalysis(video: Video, shots: Shot[]): boolean {
  return video.status !== "completed" || shots.length === 0;
}

export async function ensureVideoAnalyzed(
  api: SharedVideoAnalysisApi,
  video: Video,
  options: {
    pipelineId?: string;
    onProgress?: (event: AnalysisProgressEvent) => void;
  } = {},
): Promise<EnsureVideoAnalysisResult> {
  const existingShots = video.status === "completed"
    ? await api.listShots(video.id)
    : [];
  if (!needsVideoAnalysis(video, existingShots)) {
    return {
      reused: true,
      shots: existingShots,
    };
  }

  const unsubscribe = api.onAnalysisProgress?.((event) => {
    if ((event.videoId || event.projectId) === video.id) {
      options.onProgress?.(event);
    }
  });
  let analysis: Analysis;
  try {
    analysis = await api.analyzeVideo({
      videoId: video.id,
      pipelineId: options.pipelineId || "builtin-pipeline",
    });
  } finally {
    unsubscribe?.();
  }
  if (analysis.status !== "completed") {
    throw new Error(
      `${video.title} 分析未完成：${analysis.errorMessage || analysis.status}`,
    );
  }
  return {
    reused: false,
    analysis,
    shots: await api.listShots(video.id),
  };
}
