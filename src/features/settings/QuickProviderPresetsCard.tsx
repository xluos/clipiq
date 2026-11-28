import { useEffect, useState } from "react";
import { Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { ModelProvider } from "../../types";
import {
  buildProviderFromPreset,
  mergeQuickProviderPresets,
  type QuickProviderPreset,
} from "./provider-presets";

type QuickProviderPresetsCardProps = {
  onAddProvider: (provider: ModelProvider) => void;
};

export function QuickProviderPresetsCard({ onAddProvider }: QuickProviderPresetsCardProps) {
  const [presets, setPresets] = useState<QuickProviderPreset[]>(() =>
    mergeQuickProviderPresets(null),
  );

  useEffect(() => {
    const loader = window.videoAnalyzer?.listProviderPresets;
    if (typeof loader !== "function") return;
    let cancelled = false;
    loader()
      .then((remote) => {
        if (!cancelled) {
          setPresets(mergeQuickProviderPresets(remote));
        }
      })
      .catch(() => {
        // Fallback silently to built-in quick presets
      });
    return () => {
      cancelled = true;
    };
  }, []);

  return (
    <section className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#14151a] p-4 space-y-3">
      <div className="flex items-center justify-between gap-2">
        <div>
          <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">一键添加常用供应商</h3>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
            预填接口地址、适配器与推荐模型，填入 API Key 即可使用。
          </p>
        </div>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        {presets.map((preset) => (
          <div
            key={preset.id}
            className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-[#0E0E10] p-3.5 flex flex-col justify-between gap-3"
          >
            <div className="space-y-1.5 min-w-0">
              <div className="flex items-center justify-between gap-2">
                <span className="text-sm font-semibold text-slate-900 dark:text-slate-100 truncate">
                  {preset.label}
                </span>
                <span className="inline-flex h-5 items-center rounded px-1.5 font-mono text-[10.5px] bg-slate-200/70 dark:bg-slate-800 text-slate-700 dark:text-slate-300 shrink-0">
                  {preset.adapterId}
                </span>
              </div>
              <p className="text-xs text-slate-500 dark:text-slate-400">{preset.description}</p>
              <div className="font-mono text-[11px] text-slate-500 dark:text-slate-400 truncate">
                {preset.baseUrl}
              </div>
              {preset.models.length > 0 && (
                <div className="flex flex-wrap gap-1 pt-0.5">
                  {preset.models.slice(0, 4).map((m) => (
                    <span
                      key={m.id}
                      className="inline-flex h-5 items-center rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#14151a] px-1.5 font-mono text-[10.5px] text-slate-700 dark:text-slate-300"
                    >
                      {m.id}
                    </span>
                  ))}
                </div>
              )}
            </div>

            <div className="flex justify-end">
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => onAddProvider(buildProviderFromPreset(preset))}
                className="h-8 border-slate-200 dark:border-slate-700 bg-white dark:bg-[#14151a] text-xs"
              >
                <Plus className="w-3.5 h-3.5 mr-1" />
                添加 {preset.label}
              </Button>
            </div>
          </div>
        ))}
      </div>
    </section>
  );
}
