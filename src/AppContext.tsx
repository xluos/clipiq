import { useEffect, type ReactNode } from "react";
import { useConfigStore } from "./stores/config";
import { useProgressStore } from "./stores/progress";
import { useAnalysisCacheStore } from "./stores/analysis-cache";
import { initIpcSubscriptions } from "./stores/subscriptions";
import { queryClient } from "./queries/client";

/**
 * 应用启动边界：只负责从持久化配置注水并注册全局 IPC 订阅。
 * 页面数据由 TanStack Query、交互状态由领域 Zustand store 提供。
 */
export function AppProvider({ children }: { children: ReactNode }) {
  useEffect(() => {
    const load = async () => {
      try {
        if (window.videoAnalyzer) {
          const config = await window.videoAnalyzer.loadConfig();
          if (config) useConfigStore.getState().hydrate(config);

          if (window.videoAnalyzer.listAccountFetchInFlight) {
            try {
              const inflight = await window.videoAnalyzer.listAccountFetchInFlight();
              for (const item of inflight) {
                useProgressStore.getState().setAccountFetchUi(item.accountId, {
                  stage: item.stage,
                  progress: item.progress,
                  message: item.message,
                });
              }
            } catch { /* 启动恢复失败不阻断应用 */ }
          }
        } else {
          const raw = window.localStorage.getItem("video-analyzer-state");
          if (raw) {
            const state = JSON.parse(raw);
            useConfigStore.getState().hydrate(state);
            queryClient.setQueryData(["videos", {}], state.videos || state.projects || []);
            if (state.nodesByAnalysis) {
              useAnalysisCacheStore.setState({ nodesByAnalysis: state.nodesByAnalysis });
            }
            if (state.reportByAnalysis) {
              useAnalysisCacheStore.setState({ reportByAnalysis: state.reportByAnalysis });
            }
          }
        }
      } catch (error) {
        console.warn("Failed to load app state", error);
      }
    };
    void load();
  }, []);

  useEffect(() => initIpcSubscriptions(queryClient), []);

  return children;
}
