import type { BrowserWindow } from "electron";

export type WindowStatePayload = {
  platform: NodeJS.Platform;
  isMaximized: boolean;
  isFullScreen: boolean;
};

type IpcRegistrar = {
  handle: (channel: string, listener: (...args: any[]) => unknown) => void;
};

export function getWindowState(win: BrowserWindow | null | undefined): WindowStatePayload {
  if (!win || win.isDestroyed()) {
    return {
      platform: process.platform,
      isMaximized: false,
      isFullScreen: false,
    };
  }
  return {
    platform: process.platform,
    isMaximized: win.isMaximized(),
    isFullScreen: win.isFullScreen(),
  };
}

export function attachWindowStateEvents(win: BrowserWindow): void {
  const emit = () => {
    if (win.isDestroyed()) return;
    win.webContents.send("window:stateChanged", getWindowState(win));
  };

  win.on("maximize", emit);
  win.on("unmaximize", emit);
  win.on("enter-full-screen", emit);
  win.on("leave-full-screen", emit);
}

export function registerWindowHandlers(deps: {
  ipcMain: IpcRegistrar;
  getMainWindow: () => BrowserWindow | null;
}): void {
  const { ipcMain, getMainWindow } = deps;

  ipcMain.handle("window:getState", () => {
    return getWindowState(getMainWindow());
  });

  ipcMain.handle("window:minimize", () => {
    const win = getMainWindow();
    if (win && !win.isDestroyed()) {
      win.minimize();
    }
  });

  ipcMain.handle("window:toggleMaximize", () => {
    const win = getMainWindow();
    if (win && !win.isDestroyed()) {
      if (win.isMaximized()) {
        win.unmaximize();
      } else {
        win.maximize();
      }
    }
    return getWindowState(win);
  });

  ipcMain.handle("window:close", () => {
    const win = getMainWindow();
    if (win && !win.isDestroyed()) {
      win.close();
    }
  });
}
