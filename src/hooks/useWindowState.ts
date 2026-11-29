import { useEffect, useState } from "react";
import type { WindowState } from "../electron-api";

const DEFAULT_WINDOW_STATE: WindowState = {
  platform: "web",
  isMaximized: false,
  isFullScreen: false,
};

export function useWindowState(): WindowState {
  const [state, setState] = useState<WindowState>(DEFAULT_WINDOW_STATE);

  useEffect(() => {
    const windowApi = window.videoAnalyzer?.window;
    if (!windowApi) return;

    let active = true;
    windowApi
      .getState()
      .then((next) => {
        if (active && next) setState(next);
      })
      .catch(() => {});

    const unsubscribe = windowApi.onStateChanged((next) => {
      if (active && next) setState(next);
    });

    return () => {
      active = false;
      unsubscribe?.();
    };
  }, []);

  return state;
}
