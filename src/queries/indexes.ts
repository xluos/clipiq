import { useMemo } from "react";
import type { Analysis, Shot } from "../types";
import { useAllAnalyses } from "./analyses";
import { useShots } from "./shots";

export function useAnalysesByVideo(): Record<string, Analysis[]> {
  const analyses = useAllAnalyses().data ?? [];
  return useMemo(() => {
    const grouped: Record<string, Analysis[]> = {};
    for (const analysis of analyses) {
      if (analysis.videoId) (grouped[analysis.videoId] ||= []).push(analysis);
    }
    return grouped;
  }, [analyses]);
}

export function useShotsByVideo(): Record<string, Shot[]> {
  const shots = useShots(undefined).data ?? [];
  return useMemo(() => {
    const grouped: Record<string, Shot[]> = {};
    for (const shot of shots) {
      const videoId = shot.videoId || shot.assetProjectId;
      if (videoId) (grouped[videoId] ||= []).push(shot);
    }
    return grouped;
  }, [shots]);
}
