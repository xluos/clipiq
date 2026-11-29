import { describe, expect, it, vi } from "vitest";
import { attachWindowStateEvents, getWindowState, registerWindowHandlers } from "./window-handlers";

function createFakeWindow(initial = { maximized: false, fullScreen: false }) {
  let maximized = initial.maximized;
  let fullScreen = initial.fullScreen;
  const listeners = new Map<string, Array<() => void>>();
  const send = vi.fn();

  const win = {
    isDestroyed: () => false,
    isMaximized: () => maximized,
    isFullScreen: () => fullScreen,
    minimize: vi.fn(),
    maximize: vi.fn(() => {
      maximized = true;
      listeners.get("maximize")?.forEach((fn) => fn());
    }),
    unmaximize: vi.fn(() => {
      maximized = false;
      listeners.get("unmaximize")?.forEach((fn) => fn());
    }),
    close: vi.fn(),
    on: vi.fn((event: string, fn: () => void) => {
      const list = listeners.get(event) || [];
      list.push(fn);
      listeners.set(event, list);
    }),
    webContents: { send },
    _emit(event: string) {
      if (event === "enter-full-screen") fullScreen = true;
      if (event === "leave-full-screen") fullScreen = false;
      listeners.get(event)?.forEach((fn) => fn());
    },
  };

  return win;
}

describe("window-handlers", () => {
  it("reads initial state and emits window:stateChanged on maximize/unmaximize/fullscreen", () => {
    const win = createFakeWindow();
    attachWindowStateEvents(win as any);

    expect(getWindowState(win as any)).toEqual({
      platform: process.platform,
      isMaximized: false,
      isFullScreen: false,
    });

    win.maximize();
    expect(win.webContents.send).toHaveBeenLastCalledWith("window:stateChanged", {
      platform: process.platform,
      isMaximized: true,
      isFullScreen: false,
    });

    win._emit("enter-full-screen");
    expect(win.webContents.send).toHaveBeenLastCalledWith("window:stateChanged", {
      platform: process.platform,
      isMaximized: true,
      isFullScreen: true,
    });
  });

  it("registers invoke handlers for getState, minimize, toggleMaximize, and close", () => {
    const handlers = new Map<string, (...args: any[]) => unknown>();
    const ipcMain = {
      handle: (channel: string, listener: (...args: any[]) => unknown) => {
        handlers.set(channel, listener);
      },
    };
    const win = createFakeWindow();
    attachWindowStateEvents(win as any);
    registerWindowHandlers({ ipcMain, getMainWindow: () => win as any });

    expect(handlers.get("window:getState")?.()).toEqual({
      platform: process.platform,
      isMaximized: false,
      isFullScreen: false,
    });

    handlers.get("window:minimize")?.();
    expect(win.minimize).toHaveBeenCalledTimes(1);

    const afterMax = handlers.get("window:toggleMaximize")?.();
    expect(afterMax).toEqual({
      platform: process.platform,
      isMaximized: true,
      isFullScreen: false,
    });

    const afterRestore = handlers.get("window:toggleMaximize")?.();
    expect(afterRestore).toEqual({
      platform: process.platform,
      isMaximized: false,
      isFullScreen: false,
    });

    handlers.get("window:close")?.();
    expect(win.close).toHaveBeenCalledTimes(1);
  });
});
