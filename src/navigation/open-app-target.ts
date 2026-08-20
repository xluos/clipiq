import type { AppLocation } from "../types";
import { useNavigationStore } from "../stores/navigation";
import { useSelectionStore } from "../stores/selection";

export type AppTarget = {
  location: AppLocation;
  videoId?: string | null;
  analysisId?: string | null;
  accountId?: string | null;
};

/** Update the selected domain objects before exposing their destination screen. */
export function openAppTarget(target: AppTarget) {
  const selection: Partial<ReturnType<typeof useSelectionStore.getState>> = {};
  if ("videoId" in target) selection.activeVideoId = target.videoId ?? null;
  if ("analysisId" in target) selection.activeAnalysisId = target.analysisId ?? null;
  if ("accountId" in target) selection.activeAccountId = target.accountId ?? null;

  if (Object.keys(selection).length > 0) {
    if ("activeAccountId" in selection) {
      useSelectionStore.getState().setActiveAccountId(selection.activeAccountId ?? null);
      delete selection.activeAccountId;
    }
    useSelectionStore.setState(selection);
  }
  useNavigationStore.getState().setLocation(target.location);
}
