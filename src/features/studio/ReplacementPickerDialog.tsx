import { useMemo, useState } from "react";
import { Film, Search } from "lucide-react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@/components/ui/dialog";
import type { EditReplacementCandidate } from "../../electron-api";
import type { Video } from "../../types";

type ReplacementPickerDialogProps = {
  open: boolean;
  loading: boolean;
  disabled?: boolean;
  candidates: EditReplacementCandidate[];
  videoById: Map<string, Video>;
  onSelect: (candidateId: string) => void;
  onClose: () => void;
};

export function ReplacementPickerDialog({
  open,
  loading,
  disabled,
  candidates,
  videoById,
  onSelect,
  onClose,
}: ReplacementPickerDialogProps) {
  const [query, setQuery] = useState("");

  const filtered = useMemo(() => {
    const q = query.trim().toLocaleLowerCase();
    if (!q) return candidates;
    return candidates.filter((candidate) => {
      const video = videoById.get(candidate.videoId);
      const hay = `${candidate.description || ""} ${candidate.subtitle || ""} ${video?.title || ""}`.toLocaleLowerCase();
      return hay.includes(q);
    });
  }, [candidates, query, videoById]);

  return (
    <Dialog open={open} onOpenChange={(nextOpen) => { if (!nextOpen) onClose(); }}>
      <DialogContent
        overlayClassName="bg-black/30 dark:bg-black/50 backdrop-blur-none"
        className="w-[620px] max-w-[92vw] max-h-[82vh] flex flex-col gap-0 border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#14151a] shadow-xl p-5 sm:max-w-[620px]"
      >
        <div className="flex items-center justify-between gap-3">
          <div>
            <DialogTitle className="text-[15px] font-semibold text-slate-900 dark:text-slate-100">
              替换镜头
            </DialogTitle>
            <DialogDescription className="mt-0.5 text-[12px] text-slate-500 dark:text-slate-400">
              从同批素材中选择更合适的候选片段。
            </DialogDescription>
          </div>
          <span className="font-mono text-[11px] text-slate-500 dark:text-slate-400">
            {filtered.length} 个候选
          </span>
        </div>

        <div className="relative mt-3">
          <Search className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 size-3.5 text-slate-400" strokeWidth={1.5} />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="搜索画面描述、台词或素材名"
            className="w-full h-9 pl-9 pr-3 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 text-[13px] text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-indigo-200 dark:focus:ring-indigo-900/40"
          />
        </div>

        <div className="mt-3 flex-1 overflow-y-auto space-y-2 pr-1">
          {loading ? (
            <div className="py-12 text-center text-[13px] text-slate-500">正在加载候选镜头…</div>
          ) : filtered.length === 0 ? (
            <div className="py-12 text-center text-[13px] text-slate-500">
              没有可用的候选片段
            </div>
          ) : (
            filtered.map((candidate) => {
              const video = videoById.get(candidate.videoId);
              const startSec = candidate.startUs / 1_000_000;
              const endSec = candidate.endUs / 1_000_000;
              const durationSec = Math.max(0, endSec - startSec);
              return (
                <button
                  key={candidate.candidateId}
                  type="button"
                  disabled={disabled}
                  onClick={() => onSelect(candidate.candidateId)}
                  className="w-full flex items-start gap-3 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/50 p-2.5 text-left hover:border-indigo-300 hover:bg-indigo-50/40 dark:hover:border-indigo-700 dark:hover:bg-indigo-950/30 disabled:opacity-50 transition-colors"
                >
                  <div className="relative w-28 h-16 rounded-md overflow-hidden bg-slate-100 dark:bg-slate-800 border border-slate-200/80 dark:border-slate-800 shrink-0 grid place-items-center">
                    {video?.thumbnailUrl ? (
                      <img
                        src={video.thumbnailUrl}
                        alt={video.title}
                        className="w-full h-full object-cover"
                      />
                    ) : (
                      <Film className="size-4 text-slate-400" strokeWidth={1.5} />
                    )}
                    <span className="absolute bottom-1 right-1 rounded bg-slate-950/75 px-1 py-0.5 font-mono text-[10px] text-white leading-none">
                      {durationSec.toFixed(1)}s
                    </span>
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[12.5px] font-medium text-slate-900 dark:text-slate-100 truncate">
                        {video?.title || candidate.shotId}
                      </span>
                      <span className="font-mono text-[11px] text-slate-500 dark:text-slate-400 shrink-0">
                        {startSec.toFixed(1)}s – {endSec.toFixed(1)}s
                      </span>
                    </div>
                    <p className="mt-1 text-[12px] text-slate-600 dark:text-slate-300 line-clamp-2 leading-snug">
                      {candidate.description || candidate.subtitle || "无描述"}
                    </p>
                    {candidate.subtitle && candidate.description && (
                      <p className="mt-1 text-[11px] text-slate-400 dark:text-slate-500 truncate">
                        台词：{candidate.subtitle}
                      </p>
                    )}
                  </div>
                </button>
              );
            })
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
