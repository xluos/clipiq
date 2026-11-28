import { useConfigStore } from "../../stores/config";

export function ExecutionModeCard() {
  const preferLocalOffline = useConfigStore((state) => state.preferLocalOffline);
  const setPreferLocalOffline = useConfigStore((state) => state.setPreferLocalOffline);

  return (
    <section className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#14151a] p-4 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <div className="text-sm font-semibold text-slate-900 dark:text-slate-100">推理模式</div>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
            {preferLocalOffline
              ? "纯离线本地：视觉理解与剪辑规划仅使用本机 llama.cpp，字幕走本地 Whisper。"
              : "云边协同：视觉理解与剪辑规划优先调用云端模型，字幕识别使用本地 Whisper。"}
          </p>
        </div>
        <div
          role="radiogroup"
          aria-label="推理模式"
          className="inline-flex rounded-md border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-[#0E0E10] p-0.5 shrink-0"
        >
          <button
            type="button"
            role="radio"
            aria-checked={!preferLocalOffline}
            onClick={() => setPreferLocalOffline(false)}
            className={`px-3 py-1.5 text-xs rounded-[5px] transition-colors ${
              !preferLocalOffline
                ? "bg-indigo-600 text-white font-medium"
                : "text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100"
            }`}
          >
            云边协同（默认）
          </button>
          <button
            type="button"
            role="radio"
            aria-checked={preferLocalOffline}
            onClick={() => setPreferLocalOffline(true)}
            className={`px-3 py-1.5 text-xs rounded-[5px] transition-colors ${
              preferLocalOffline
                ? "bg-indigo-600 text-white font-medium"
                : "text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100"
            }`}
          >
            纯离线本地
          </button>
        </div>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 pt-1 border-t border-slate-100 dark:border-slate-800/80 text-xs">
        <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-[#0E0E10] px-3 py-2">
          <div className="font-medium text-slate-800 dark:text-slate-200">视觉理解（Flash 档）</div>
          <div className="font-mono text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
            {preferLocalOffline ? "本地 llama.cpp" : "云端多模态 · 高并发"}
          </div>
        </div>
        <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-[#0E0E10] px-3 py-2">
          <div className="font-medium text-slate-800 dark:text-slate-200">剪辑规划（强推理档）</div>
          <div className="font-mono text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
            {preferLocalOffline ? "本地 llama.cpp" : "云端长上下文强模型"}
          </div>
        </div>
        <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-[#0E0E10] px-3 py-2">
          <div className="font-medium text-slate-800 dark:text-slate-200">字幕识别</div>
          <div className="font-mono text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
            本地 Whisper ASR
          </div>
        </div>
      </div>
    </section>
  );
}
