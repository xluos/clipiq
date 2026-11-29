import { useState } from "react";
import { ChevronDown, Download, FileDown, PackageOpen } from "lucide-react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import type { StudioCapability } from "./studio-capabilities";

type ExportMenuProps = {
  videoExport: StudioCapability;
  jianyingExport: StudioCapability;
  packageExport: StudioCapability;
  exportingVideo: boolean;
  exportingJianying: boolean;
  exportingPackage: boolean;
  onExportVideo: () => void;
  onExportJianying: () => void;
  onExportPackage: () => void;
};

export function StudioExportMenu({
  videoExport,
  jianyingExport,
  packageExport,
  exportingVideo,
  exportingJianying,
  exportingPackage,
  onExportVideo,
  onExportJianying,
  onExportPackage,
}: ExportMenuProps) {
  const [open, setOpen] = useState(false);
  const anyBusy = exportingVideo || exportingJianying || exportingPackage;
  const anyReady =
    videoExport.state === "ready"
    || jianyingExport.state === "ready"
    || packageExport.state === "ready";

  const items = [
    {
      key: "video",
      title: exportingVideo ? "正在导出成片…" : "导出成片 MP4",
      desc: videoExport.state === "ready" ? "直接渲染完整成片视频" : videoExport.message,
      icon: Download,
      disabled: videoExport.state !== "ready" || exportingVideo,
      badge: null as string | null,
      onClick: onExportVideo,
    },
    {
      key: "jianying",
      title: exportingJianying ? "正在导出剪映草稿…" : "导出剪映草稿",
      desc: jianyingExport.state === "ready" ? "在剪映中打开继续精修与调色" : jianyingExport.message,
      icon: FileDown,
      disabled: jianyingExport.state !== "ready" || exportingJianying,
      badge: "推荐精剪",
      onClick: onExportJianying,
    },
    {
      key: "package",
      title: exportingPackage ? "正在导出素材包…" : "导出精选素材包",
      desc: packageExport.state === "ready" ? "打包所选片段、时间线与字幕文件" : packageExport.message,
      icon: PackageOpen,
      disabled: packageExport.state !== "ready" || exportingPackage,
      badge: null as string | null,
      onClick: onExportPackage,
    },
  ];

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        render={<button type="button" />}
        disabled={!anyReady && !anyBusy}
        className="inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md bg-indigo-600 px-3 text-[12.5px] font-medium text-white hover:bg-indigo-700 disabled:bg-slate-200 disabled:text-slate-400 dark:disabled:bg-slate-800 dark:disabled:text-slate-500 transition-colors"
      >
        <Download className="size-3.5" strokeWidth={1.75} />
        <span>{anyBusy ? "导出中…" : "导出"}</span>
        <ChevronDown className="size-3 opacity-80" strokeWidth={2} />
      </PopoverTrigger>
      <PopoverContent
        align="end"
        sideOffset={6}
        className="w-72 p-1.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#14151a] shadow-lg"
      >
        <div className="space-y-1">
          {items.map((item) => {
            const Icon = item.icon;
            return (
              <button
                key={item.key}
                type="button"
                disabled={item.disabled}
                onClick={() => {
                  setOpen(false);
                  item.onClick();
                }}
                className="w-full flex items-start gap-2.5 rounded-lg px-2.5 py-2 text-left hover:bg-slate-100 dark:hover:bg-slate-800/70 disabled:opacity-45 disabled:hover:bg-transparent transition-colors"
              >
                <div className="mt-0.5 size-7 rounded-md border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 grid place-items-center text-slate-600 dark:text-slate-300 shrink-0">
                  <Icon className="size-3.5" strokeWidth={1.5} />
                </div>
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-1.5">
                    <span className="text-[12.5px] font-medium text-slate-900 dark:text-slate-100">
                      {item.title}
                    </span>
                    {item.badge && !item.disabled && (
                      <span className="rounded bg-indigo-50 dark:bg-indigo-950/50 px-1.5 py-0.5 text-[10px] font-medium text-indigo-700 dark:text-indigo-300">
                        {item.badge}
                      </span>
                    )}
                  </div>
                  <div className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400 leading-snug">
                    {item.desc}
                  </div>
                </div>
              </button>
            );
          })}
        </div>
      </PopoverContent>
    </Popover>
  );
}
