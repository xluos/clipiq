import { useMemo, useState } from "react";
import { Check, FolderOpen, Search } from "lucide-react";
import { formatTimeShort } from "./StudioEditorPanels";
import type { Video } from "../../types";

function parentFolderName(video: Video): string {
  const raw = String(video.localPath || video.localFilePath || "").replace(/\\/g, "/").replace(/\/+$/, "");
  if (!raw) return "未分组";
  const parts = raw.split("/").filter(Boolean);
  return parts.length >= 2 ? parts[parts.length - 2] : "未分组";
}

type AssetPoolSelectorProps = {
  assets: Video[];
  selectedIds: string[];
  onChange: (nextIds: string[]) => void;
};

export function AssetPoolSelector({
  assets,
  selectedIds,
  onChange,
}: AssetPoolSelectorProps) {
  const [query, setQuery] = useState("");
  const selectedSet = useMemo(() => new Set(selectedIds), [selectedIds]);

  const folderGroups = useMemo(() => {
    const map = new Map<string, string[]>();
    for (const asset of assets) {
      const folder = parentFolderName(asset);
      const list = map.get(folder) || [];
      list.push(asset.id);
      map.set(folder, list);
    }
    return [...map.entries()]
      .map(([name, ids]) => ({
        name,
        ids,
        selectedCount: ids.filter((id) => selectedSet.has(id)).length,
      }))
      .sort((a, b) => b.ids.length - a.ids.length);
  }, [assets, selectedSet]);

  const filteredAssets = useMemo(() => {
    const q = query.trim().toLocaleLowerCase();
    if (!q) return assets;
    return assets.filter((asset) => {
      const hay = `${asset.title || ""} ${parentFolderName(asset)} ${(asset.tags || []).join(" ")}`.toLocaleLowerCase();
      return hay.includes(q);
    });
  }, [assets, query]);

  const toggleFolder = (ids: string[]) => {
    const allSelected = ids.every((id) => selectedSet.has(id));
    if (allSelected) {
      const removeSet = new Set(ids);
      onChange(selectedIds.filter((id) => !removeSet.has(id)));
    } else {
      const merged = [...selectedIds];
      for (const id of ids) {
        if (!selectedSet.has(id)) merged.push(id);
      }
      onChange(merged);
    }
  };

  if (assets.length === 0) {
    return (
      <div className="text-[12px] text-slate-500 px-2.5 py-2.5 border border-dashed border-slate-300 dark:border-slate-700 rounded-md">
        先在「素材库」导入素材，可按目录快速勾选。
      </div>
    );
  }

  return (
    <div className="space-y-2">
      {/* 按目录一键勾选 */}
      {folderGroups.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {folderGroups.map((group) => {
            const allSelected = group.selectedCount === group.ids.length;
            const partial = group.selectedCount > 0 && !allSelected;
            return (
              <button
                key={group.name}
                type="button"
                onClick={() => toggleFolder(group.ids)}
                title={allSelected ? `取消全选「${group.name}」` : `一键全选「${group.name}」全部 ${group.ids.length} 条素材`}
                className={`inline-flex items-center gap-1 rounded-md border px-2 py-1 text-[11px] transition-colors ${
                  allSelected
                    ? "border-indigo-300 bg-indigo-50 text-indigo-700 font-medium dark:border-indigo-700 dark:bg-indigo-950/40 dark:text-indigo-300"
                    : partial
                      ? "border-indigo-200 bg-white text-indigo-700 dark:border-indigo-900 dark:bg-slate-900 dark:text-indigo-300"
                      : "border-slate-200 bg-white text-slate-600 hover:bg-slate-50 dark:border-slate-800 dark:bg-slate-900/60 dark:text-slate-300 dark:hover:bg-slate-800/60"
                }`}
              >
                <FolderOpen className="size-3 shrink-0 opacity-75" strokeWidth={1.5} />
                <span className="max-w-[96px] truncate">{group.name}</span>
                <span className="font-mono text-[10px] opacity-75">
                  {group.selectedCount > 0 ? `${group.selectedCount}/${group.ids.length}` : group.ids.length}
                </span>
              </button>
            );
          })}
        </div>
      )}

      {/* 快捷搜索 */}
      {assets.length > 8 && (
        <div className="relative">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 size-3 text-slate-400" strokeWidth={1.5} />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="搜索素材或目录名"
            className="w-full h-8 pl-7 pr-2.5 rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-[12px] text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-indigo-200 dark:focus:ring-indigo-900/40"
          />
        </div>
      )}

      {/* 素材列表 */}
      <div className="space-y-1">
        {filteredAssets.map((asset) => {
          const active = selectedSet.has(asset.id);
          return (
            <button
              key={asset.id}
              type="button"
              onClick={() => {
                const next = active
                  ? selectedIds.filter((x) => x !== asset.id)
                  : [...selectedIds, asset.id];
                onChange(next);
              }}
              className={`w-full flex items-center gap-2.5 p-1.5 rounded-md border transition-colors text-left ${
                active
                  ? "border-indigo-200 bg-indigo-50/70 dark:border-indigo-800/60 dark:bg-indigo-950/40"
                  : "border-transparent bg-white dark:bg-slate-900/60 hover:bg-slate-50 dark:hover:bg-slate-800/40"
              }`}
            >
              <div className="relative w-12 h-7 rounded bg-slate-200 dark:bg-slate-700 shrink-0 overflow-hidden">
                {asset.thumbnailUrl && (
                  <img src={asset.thumbnailUrl} alt={asset.title} className="w-full h-full object-cover" />
                )}
              </div>
              <div className="flex-1 min-w-0">
                <div className="text-[12px] text-slate-900 dark:text-slate-100 truncate">{asset.title}</div>
                <div className="text-[10.5px] font-mono text-slate-500 dark:text-slate-400 truncate">
                  {parentFolderName(asset)} · {formatTimeShort(asset.durationSec)}
                </div>
              </div>
              <span
                className={`size-4 rounded border grid place-items-center shrink-0 ${
                  active
                    ? "border-indigo-600 bg-indigo-600 text-white"
                    : "border-slate-300 dark:border-slate-700"
                }`}
              >
                {active && <Check className="size-2.5" strokeWidth={2.5} />}
              </span>
            </button>
          );
        })}
        {filteredAssets.length === 0 && (
          <div className="py-4 text-center text-[11.5px] text-slate-400">没有匹配的素材</div>
        )}
      </div>
    </div>
  );
}
