import type { CSSProperties } from "react";
import { ModeToggle } from "./theme-toggle";
import { RuntimeStatusIndicator } from "./RuntimeStatusIndicator";
import type { WindowState } from "../electron-api";

type DragStyle = CSSProperties & { WebkitAppRegion?: "drag" | "no-drag" };

const DRAG_STYLE: DragStyle = { WebkitAppRegion: "drag" };
const NO_DRAG_STYLE: DragStyle = { WebkitAppRegion: "no-drag" };

function MinimizeIcon() {
  return (
    <svg width="10" height="10" viewBox="0 0 10 10" fill="none" aria-hidden="true">
      <path d="M1 5.5H9" stroke="currentColor" strokeWidth="1.1" strokeLinecap="square" />
    </svg>
  );
}

function MaximizeIcon() {
  return (
    <svg width="10" height="10" viewBox="0 0 10 10" fill="none" aria-hidden="true">
      <rect x="1.5" y="1.5" width="7" height="7" stroke="currentColor" strokeWidth="1.1" />
    </svg>
  );
}

function RestoreIcon() {
  return (
    <svg width="10" height="10" viewBox="0 0 10 10" fill="none" aria-hidden="true">
      <path d="M3 3V1.5H8.5V7H7" stroke="currentColor" strokeWidth="1.1" />
      <rect x="1.5" y="3" width="5.5" height="5.5" stroke="currentColor" strokeWidth="1.1" />
    </svg>
  );
}

function CloseIcon() {
  return (
    <svg width="10" height="10" viewBox="0 0 10 10" fill="none" aria-hidden="true">
      <path d="M1.5 1.5L8.5 8.5M8.5 1.5L1.5 8.5" stroke="currentColor" strokeWidth="1.15" strokeLinecap="square" />
    </svg>
  );
}

export function TitleBar({ windowState }: { windowState?: WindowState }) {
  const platform = windowState?.platform ?? "web";
  const isMac = platform === "darwin";
  const isWin = platform === "win32";
  const isMaximized = Boolean(windowState?.isMaximized);

  const handleMinimize = () => {
    window.videoAnalyzer?.window?.minimize().catch(() => {});
  };

  const handleToggleMaximize = () => {
    window.videoAnalyzer?.window?.toggleMaximize().catch(() => {});
  };

  const handleClose = () => {
    window.videoAnalyzer?.window?.close().catch(() => {});
  };

  const paddingClass = isMac ? "pl-[88px] pr-4" : isWin ? "pl-4 pr-0" : "px-4";

  return (
    <div
      className={`h-12 border-b border-[#ebedf1] dark:border-slate-800 bg-[#fbfbfc]/90 dark:bg-[#0F172A]/85 backdrop-blur flex items-center justify-between ${paddingClass} shrink-0 relative z-20 select-none`}
      style={DRAG_STYLE}
    >
      {/* 单色 wordmark — 品牌入口在左侧 Sidebar, 顶栏保持安静的标题 + 副标 */}
      <div className="flex items-baseline gap-2 min-w-0">
        <span className="text-[13px] font-medium tracking-tight text-[#1f2128] dark:text-slate-200">ClipIQ</span>
        <span className="text-[11px] text-[#6f7484] dark:text-slate-500 hidden sm:inline truncate">看懂每一帧的逻辑</span>
      </div>

      <div className="flex items-center h-full" style={NO_DRAG_STYLE}>
        <div className="flex items-center space-x-2">
          <RuntimeStatusIndicator />
          <div className="w-px h-4 bg-[#ebedf1] dark:bg-slate-700 mx-1" />
          <ModeToggle />
        </div>

        {isWin && (
          <>
            <div className="w-px h-4 bg-[#ebedf1] dark:bg-slate-700 ml-3 mr-1" />
            <div className="flex items-center h-full" role="group" aria-label="窗口控制">
              <button
                type="button"
                onClick={handleMinimize}
                aria-label="最小化"
                title="最小化"
                className="h-full w-[46px] flex items-center justify-center text-[#2c2f38] dark:text-slate-300 hover:bg-[#ebedf1] dark:hover:bg-slate-800 transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-[#4f46e5]"
              >
                <MinimizeIcon />
              </button>
              <button
                type="button"
                onClick={handleToggleMaximize}
                aria-label={isMaximized ? "还原" : "最大化"}
                title={isMaximized ? "还原" : "最大化"}
                className="h-full w-[46px] flex items-center justify-center text-[#2c2f38] dark:text-slate-300 hover:bg-[#ebedf1] dark:hover:bg-slate-800 transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-[#4f46e5]"
              >
                {isMaximized ? <RestoreIcon /> : <MaximizeIcon />}
              </button>
              <button
                type="button"
                onClick={handleClose}
                aria-label="关闭"
                title="关闭"
                className="h-full w-[46px] flex items-center justify-center text-[#2c2f38] dark:text-slate-300 hover:bg-[#b91c1c] hover:text-white transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-[#b91c1c]"
              >
                <CloseIcon />
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
