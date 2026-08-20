import { beforeEach, describe, expect, it } from "vitest";
import { openAppTarget } from "./open-app-target";
import { useNavigationStore } from "../stores/navigation";
import { useSelectionStore } from "../stores/selection";

describe("openAppTarget", () => {
  beforeEach(() => {
    window.sessionStorage.clear();
    useSelectionStore.setState({
      activeVideoId: null,
      activeAnalysisId: null,
      activeAccountId: null,
    });
    useNavigationStore.setState({
      currentLocation: { module: "analysis", screen: "home" },
      history: [],
    });
  });

  it("组合更新视频、分析和页面位置", () => {
    openAppTarget({
      location: { module: "analysis", screen: "workspace" },
      videoId: "video-1",
      analysisId: "analysis-1",
    });

    expect(useSelectionStore.getState()).toMatchObject({
      activeVideoId: "video-1",
      activeAnalysisId: "analysis-1",
    });
    expect(useNavigationStore.getState().currentLocation).toEqual({ module: "analysis", screen: "workspace" });
  });

  it("组合更新账号并同步会话存储", () => {
    openAppTarget({
      location: { module: "account", screen: "detail" },
      accountId: "account-1",
    });

    expect(useSelectionStore.getState().activeAccountId).toBe("account-1");
    expect(window.sessionStorage.getItem("clipiq-active-account-id")).toBe("account-1");
  });
});
