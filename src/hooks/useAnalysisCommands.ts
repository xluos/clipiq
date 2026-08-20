import { useCallback } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useAnalysisCacheStore } from "../stores/analysis-cache";
import { openAppTarget } from "../navigation/open-app-target";
import type { Video } from "../types";

export function useHydrateAnalysis() {
  return useCallback(async (analysisId: string) => {
    const analysis = await window.videoAnalyzer?.getAnalysis?.(analysisId);
    if (!analysis) return;
    const result = analysis.result as any;
    useAnalysisCacheStore.getState().hydrateAnalysis(analysisId, {
      nodes: result?.nodes,
      report: result?.report,
    });
  }, []);
}

export function useRefreshAnalyses() {
  const queryClient = useQueryClient();
  return useCallback(
    () => queryClient.invalidateQueries({ queryKey: ["analyses"] }),
    [queryClient],
  );
}

export function usePatchVideoCache() {
  const queryClient = useQueryClient();
  return useCallback((videoId: string, patch: Partial<Video>) => {
    queryClient.setQueryData<Video[]>(["videos", {}], (videos = []) =>
      videos.map((video) => video.id === videoId ? { ...video, ...patch } : video),
    );
  }, [queryClient]);
}

export function useResumeAnalysis() {
  const queryClient = useQueryClient();
  const patchVideo = usePatchVideoCache();
  return useCallback((analysisId: string, videoId: string) => {
    openAppTarget({
      location: { module: "analysis", screen: "progress" },
      videoId,
      analysisId,
    });
    patchVideo(videoId, { status: "analyzing", currentAnalysisId: analysisId });
    window.videoAnalyzer?.resumeAnalysis?.(analysisId)
      .catch((error) => console.warn("resumeAnalysis failed", error))
      .finally(() => {
        queryClient.invalidateQueries({ queryKey: ["analyses"] });
        queryClient.invalidateQueries({ queryKey: ["videos"] });
      });
  }, [patchVideo, queryClient]);
}
