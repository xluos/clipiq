import { type FunctionComponent, useEffect, useMemo, useRef, useState } from "react";
import { FolderOpen, Music2, Play, RotateCcw, Square } from "lucide-react";
import { Slider } from "@/components/ui/slider";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  derivePacingProfile,
  durationSecToSliderPos,
  formatDurationClock,
  recommendTargetDuration,
  sliderPosToDurationSec,
} from "../../lib/duration-recommender";
import type {
  BuiltinMusicTrack,
  PackagingDensity,
  RoughCutMusicSelection,
} from "../../types";

const FALLBACK_BUILTIN_TRACKS: BuiltinMusicTrack[] = [
  {
    id: "lofi_afternoon",
    title: "午后街角",
    subtitle: "温暖电钢与鼓点",
    genre: "Lo-Fi Chill",
    mood: "warm",
    bpm: 88,
    durationSec: 43.64,
    tags: ["日常", "探店", "松弛"],
  },
  {
    id: "sunny_acoustic",
    title: "晴日海岸",
    subtitle: "明快木吉他拨弦",
    genre: "Acoustic Pop",
    mood: "upbeat",
    bpm: 112,
    durationSec: 34.29,
    tags: ["旅行", "出游", "阳光"],
  },
  {
    id: "city_groove",
    title: "都市漫游",
    subtitle: "律动贝斯与切分",
    genre: "City Pop Groove",
    mood: "upbeat",
    bpm: 106,
    durationSec: 36.23,
    tags: ["都市", "律动", "打卡"],
  },
  {
    id: "sunset_cinematic",
    title: "日落余晖",
    subtitle: "舒展钢琴琶音",
    genre: "Cinematic Piano",
    mood: "reflective",
    bpm: 76,
    durationSec: 37.89,
    tags: ["情绪", "日落", "电影感"],
  },
  {
    id: "upbeat_montage",
    title: "高能节拍",
    subtitle: "四四拍鼓点与合成器",
    genre: "Indie Electro",
    mood: "upbeat",
    bpm: 124,
    durationSec: 30.97,
    tags: ["集锦", "运动", "快切"],
  },
];

const PACKAGING_OPTIONS: ReadonlyArray<{
  value: PackagingDensity;
  label: string;
  fact: string;
}> = [
  { value: "minimal", label: "克制素剪", fact: "仅保留切点与基础叠化" },
  { value: "standard", label: "标准包装", fact: "章节胶囊 · 跳切放大 · 微运镜" },
  { value: "rich", label: "网感丰富", fact: "个性花字 · 空镜覆盖 · 多样转场" },
];

export const DynamicDurationSliderCard: FunctionComponent<{
  totalRawDurationSec: number;
  clipCount: number;
  stylePreset?: string;
  targetPlatform?: string;
  durationMode: "auto" | "manual";
  manualDurationSec?: number;
  disabled?: boolean;
  onChange: (next: {
    durationMode: "auto" | "manual";
    targetDurationSec: number;
  }) => void;
}> = ({
  totalRawDurationSec,
  clipCount,
  stylePreset,
  targetPlatform,
  durationMode,
  manualDurationSec,
  disabled,
  onChange,
}) => {
  const recommendation = useMemo(
    () =>
      recommendTargetDuration({
        totalRawDurationSec,
        clipCount,
        stylePreset,
        targetPlatform,
      }),
    [totalRawDurationSec, clipCount, stylePreset, targetPlatform],
  );

  const effectiveDurationSec =
    durationMode === "manual" && manualDurationSec && manualDurationSec > 0
      ? Math.max(
          recommendation.minSec,
          Math.min(recommendation.maxSec, Math.round(manualDurationSec)),
        )
      : recommendation.recommendedSec;

  const sliderPos = useMemo(
    () =>
      durationSecToSliderPos(
        effectiveDurationSec,
        recommendation.minSec,
        recommendation.maxSec,
      ),
    [effectiveDurationSec, recommendation.minSec, recommendation.maxSec],
  );

  const pacing = useMemo(
    () => derivePacingProfile(effectiveDurationSec, recommendation.recommendedSec),
    [effectiveDurationSec, recommendation.recommendedSec],
  );

  const retentionPct =
    totalRawDurationSec > 0
      ? Math.min(100, Math.max(1, Math.round((effectiveDurationSec / totalRawDurationSec) * 100)))
      : null;

  const recommendedSliderPos = useMemo(
    () =>
      durationSecToSliderPos(
        recommendation.recommendedSec,
        recommendation.minSec,
        recommendation.maxSec,
      ),
    [recommendation.recommendedSec, recommendation.minSec, recommendation.maxSec],
  );

  const recommendedTickPct = Math.max(
    2,
    Math.min(98, (recommendedSliderPos / 1000) * 100),
  );

  return (
    <div className="mb-2 rounded-lg border border-slate-200 bg-white p-3 dark:border-slate-800 dark:bg-slate-900/60">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5">
          <span className="text-[10.5px] font-mono tracking-wider uppercase text-slate-500 dark:text-slate-400">
            目标时长
          </span>
          <span
            className={`rounded-sm px-1.5 py-0.5 text-[10px] font-mono ${
              durationMode === "auto"
                ? "bg-indigo-50 text-indigo-700 dark:bg-indigo-950/40 dark:text-indigo-300"
                : "bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300"
            }`}
          >
            {durationMode === "auto" ? "推荐" : "手动"}
          </span>
        </div>
        <div className="flex items-center gap-2">
          {durationMode === "manual" && (
            <button
              type="button"
              disabled={disabled}
              onClick={() =>
                onChange({
                  durationMode: "auto",
                  targetDurationSec: recommendation.recommendedSec,
                })
              }
              className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10.5px] text-slate-500 hover:bg-slate-100 hover:text-slate-800 disabled:opacity-50 dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-slate-200"
            >
              <RotateCcw className="size-3" strokeWidth={1.5} />
              恢复推荐
            </button>
          )}
          <span className="text-[14px] font-mono font-medium text-slate-900 dark:text-slate-100">
            {formatDurationClock(effectiveDurationSec)}
          </span>
        </div>
      </div>

      <div className="relative mt-3 mb-2">
        <div
          aria-hidden="true"
          className="pointer-events-none absolute top-1/2 z-10 h-2.5 w-0.5 -translate-x-1/2 -translate-y-1/2 rounded-full bg-indigo-400/80 dark:bg-indigo-500/80"
          style={{ left: `${recommendedTickPct}%` }}
        />
        <Slider
          min={0}
          max={1000}
          step={1}
          disabled={disabled || clipCount === 0}
          value={[sliderPos]}
          onValueChange={(nextValue) => {
            const raw = Array.isArray(nextValue) ? nextValue[0] : nextValue;
            if (typeof raw !== "number" || !Number.isFinite(raw)) return;
            const sec = sliderPosToDurationSec(
              raw,
              recommendation.minSec,
              recommendation.maxSec,
            );
            const stepRound = sec <= 90 ? 5 : sec <= 240 ? 5 : 10;
            const snapped = Math.max(
              recommendation.minSec,
              Math.min(
                recommendation.maxSec,
                Math.round(sec / stepRound) * stepRound,
              ),
            );
            onChange({
              durationMode:
                Math.abs(snapped - recommendation.recommendedSec) <= 3
                  ? "auto"
                  : "manual",
              targetDurationSec:
                Math.abs(snapped - recommendation.recommendedSec) <= 3
                  ? recommendation.recommendedSec
                  : snapped,
            });
          }}
        />
      </div>

      <div className="flex items-center justify-between text-[10px] font-mono text-slate-400 dark:text-slate-500">
        <span>{formatDurationClock(recommendation.minSec)}</span>
        <span>推荐 {formatDurationClock(recommendation.recommendedSec)}</span>
        <span>{formatDurationClock(recommendation.maxSec)}</span>
      </div>

      <div className="mt-2 border-t border-slate-100 pt-1.5 text-[10.5px] font-mono text-slate-500 dark:border-slate-800 dark:text-slate-400">
        {totalRawDurationSec > 0 && clipCount > 0 ? (
          <span>
            {pacing.label} · 镜长 ~{pacing.targetAslSec}s
            {retentionPct != null ? ` · 精选比 ${retentionPct}%` : ""}
          </span>
        ) : (
          <span>选入素材后计算动态推荐时长</span>
        )}
      </div>
    </div>
  );
};

export const RoughCutBgmSelector: FunctionComponent<{
  value: RoughCutMusicSelection | undefined;
  disabled?: boolean;
  onChange: (next: RoughCutMusicSelection) => void;
}> = ({ value, disabled, onChange }) => {
  const [tracks, setTracks] = useState<BuiltinMusicTrack[]>(FALLBACK_BUILTIN_TRACKS);
  const [playing, setPlaying] = useState(false);
  const [loadingAudio, setLoadingAudio] = useState(false);
  const audioRef = useRef<HTMLAudioElement | null>(null);

  useEffect(() => {
    let cancelled = false;
    window.videoAnalyzer
      ?.listBuiltinMusic?.()
      .then((items) => {
        if (!cancelled && Array.isArray(items) && items.length > 0) {
          setTracks(items);
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    return () => {
      if (audioRef.current) {
        audioRef.current.pause();
        audioRef.current = null;
      }
    };
  }, []);

  const stopPreview = () => {
    if (audioRef.current) {
      audioRef.current.pause();
      audioRef.current.currentTime = 0;
    }
    setPlaying(false);
  };

  const selection: RoughCutMusicSelection = value || { mode: "none" };
  const selectValue =
    selection.mode === "builtin"
      ? `builtin:${selection.trackId}`
      : selection.mode === "custom"
        ? "custom:current"
        : "none";

  const activeBuiltin =
    selection.mode === "builtin"
      ? tracks.find((item) => item.id === selection.trackId)
      : undefined;

  const customBpm = selection.mode === "custom" ? selection.bpm : undefined;

  const togglePreview = async () => {
    if (playing) {
      stopPreview();
      return;
    }
    let mediaUrl: string | undefined;
    if (selection.mode === "builtin") {
      if (!window.videoAnalyzer?.ensureBuiltinMusic) return;
      setLoadingAudio(true);
      try {
        const ensured = await window.videoAnalyzer.ensureBuiltinMusic(
          selection.trackId,
        );
        mediaUrl = ensured.mediaUrl;
      } finally {
        setLoadingAudio(false);
      }
    } else if (selection.mode === "custom") {
      mediaUrl =
        selection.mediaUrl ||
        `media://external/${encodeURIComponent(selection.filePath)}`;
    }
    if (!mediaUrl) return;
    if (!audioRef.current) {
      audioRef.current = new Audio();
      audioRef.current.addEventListener("ended", () => setPlaying(false));
      audioRef.current.addEventListener("error", () => setPlaying(false));
    }
    audioRef.current.src = mediaUrl;
    try {
      await audioRef.current.play();
      setPlaying(true);
    } catch {
      setPlaying(false);
    }
  };

  const handleImportCustom = async () => {
    stopPreview();
    if (!window.videoAnalyzer?.openAudioFile) return;
    const picked = await window.videoAnalyzer.openAudioFile();
    if (!("filePath" in picked)) return;
    onChange({
      mode: "custom",
      filePath: picked.filePath,
      label: picked.label,
      mediaUrl: picked.mediaUrl,
      ...(picked.bpm ? { bpm: picked.bpm } : {}),
      ...(picked.durationSec ? { durationSec: picked.durationSec } : {}),
    });
  };

  return (
    <div className="mb-2 rounded-lg border border-slate-200 bg-white p-3 dark:border-slate-800 dark:bg-slate-900/60">
      <div className="flex items-center justify-between gap-2 mb-2">
        <span className="inline-flex items-center gap-1.5 text-[10.5px] font-mono tracking-wider uppercase text-slate-500 dark:text-slate-400">
          <Music2 className="size-3" strokeWidth={1.5} />
          背景配乐
        </span>
        <div className="flex items-center gap-1.5">
          {selection.mode !== "none" && Boolean(window.videoAnalyzer) && (
            <button
              type="button"
              onClick={togglePreview}
              disabled={disabled || loadingAudio}
              className="inline-flex h-6 items-center gap-1 rounded border border-slate-200 px-2 text-[10.5px] text-slate-600 hover:bg-slate-50 disabled:opacity-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
            >
              {playing ? (
                <>
                  <Square className="size-2.5" strokeWidth={1.75} />
                  停止
                </>
              ) : (
                <>
                  <Play className="size-2.5" strokeWidth={1.75} />
                  {loadingAudio ? "准备中" : "试听"}
                </>
              )}
            </button>
          )}
          <button
            type="button"
            onClick={handleImportCustom}
            disabled={disabled || !window.videoAnalyzer?.openAudioFile}
            className="inline-flex h-6 items-center gap-1 rounded border border-slate-200 px-2 text-[10.5px] text-slate-600 hover:bg-slate-50 disabled:opacity-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
          >
            <FolderOpen className="size-2.5" strokeWidth={1.5} />
            导入音频
          </button>
        </div>
      </div>

      <Select
        value={selectValue}
        disabled={disabled}
        onValueChange={(val) => {
          stopPreview();
          if (val === "none") {
            onChange({ mode: "none" });
          } else if (val.startsWith("builtin:")) {
            onChange({
              mode: "builtin",
              trackId: val.slice("builtin:".length),
            });
          }
        }}
      >
        <SelectTrigger
          size="sm"
          className="h-8 w-full border-slate-200 bg-slate-50/70 px-2.5 text-[12.5px] text-slate-900 shadow-none dark:border-slate-700 dark:bg-slate-950/60 dark:text-slate-100"
        >
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="none">不配乐（仅保留原声）</SelectItem>
          {tracks.map((track) => (
            <SelectItem key={track.id} value={`builtin:${track.id}`}>
              {track.title} · {track.genre} · {track.bpm} BPM
            </SelectItem>
          ))}
          {selection.mode === "custom" && (
            <SelectItem value="custom:current">
              本地 · {selection.label || selection.filePath.split(/[\\/]/).pop()}
            </SelectItem>
          )}
        </SelectContent>
      </Select>

      {selection.mode !== "none" && (
        <div className="mt-2 flex items-center justify-between gap-2 text-[10.5px] font-mono text-slate-500 dark:text-slate-400">
          <span className="truncate">
            {activeBuiltin
              ? `${activeBuiltin.tags.join(" / ")} · 鼓点吸附 · 人声闪避`
              : "本地音频 · 自动鼓点检测 · 人声闪避"}
          </span>
          {(activeBuiltin?.bpm || customBpm) && (
            <span className="shrink-0">
              {activeBuiltin?.bpm || customBpm} BPM
            </span>
          )}
        </div>
      )}
    </div>
  );
};

export const RoughCutPackagingSelector: FunctionComponent<{
  value: PackagingDensity;
  disabled?: boolean;
  onChange: (next: PackagingDensity) => void;
}> = ({ value, disabled, onChange }) => {
  const activeSpec =
    PACKAGING_OPTIONS.find((item) => item.value === value) || PACKAGING_OPTIONS[1];
  return (
    <div className="mb-2 rounded-lg border border-slate-200 bg-white p-3 dark:border-slate-800 dark:bg-slate-900/60">
      <div className="mb-2 text-[10.5px] font-mono tracking-wider uppercase text-slate-500 dark:text-slate-400">
        剪辑包装
      </div>
      <div className="grid grid-cols-3 gap-1 rounded-md border border-slate-200 bg-slate-50 p-1 dark:border-slate-800 dark:bg-slate-950/60">
        {PACKAGING_OPTIONS.map((option) => {
          const active = option.value === value;
          return (
            <button
              key={option.value}
              type="button"
              disabled={disabled}
              onClick={() => onChange(option.value)}
              className={`h-7 rounded text-[11.5px] font-medium transition-colors disabled:opacity-50 ${
                active
                  ? "bg-[#4f46e5] text-white"
                  : "text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-200"
              }`}
            >
              {option.label}
            </button>
          );
        })}
      </div>
      <div className="mt-1.5 text-[10.5px] font-mono text-slate-500 dark:text-slate-400">
        {activeSpec.fact}
      </div>
    </div>
  );
};
