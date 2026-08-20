import {
  forwardRef,
  type MutableRefObject,
  useCallback,
  useRef,
} from "react";
import { RotateCcw, X } from "lucide-react";
import { cn } from "../../lib/utils";
import { usePlayableMedia } from "../hooks/usePlayableMedia";
import {
  ClipIQVideoPlayer,
  type ClipIQVideoPlayerProps,
} from "./ClipIQVideoPlayer";
import { trackFirstUseEvent } from "../product/first-use-funnel";

export type PlayableVideoPlayerProps = Omit<ClipIQVideoPlayerProps, "src"> & {
  videoId?: string;
  sourceUrl?: string;
  playUrl?: string;
};

export const PlayableVideoPlayer = forwardRef<
  HTMLVideoElement,
  PlayableVideoPlayerProps
>(function PlayableVideoPlayer(
  {
    videoId,
    sourceUrl,
    playUrl,
    poster,
    autoPlay,
    controllerClassName,
    onError,
    onLoadedMetadata,
    onPlay,
    ...props
  },
  forwardedRef,
) {
  const media = usePlayableMedia({ videoId, sourceUrl, playUrl });
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const resumeTimeRef = useRef(0);
  const shouldResumeRef = useRef(Boolean(autoPlay));

  const setVideoRef = useCallback((node: HTMLVideoElement | null) => {
    videoRef.current = node;
    if (typeof forwardedRef === "function") forwardedRef(node);
    else if (forwardedRef) {
      (forwardedRef as MutableRefObject<HTMLVideoElement | null>).current = node;
    }
  }, [forwardedRef]);

  if (!media.src) {
    return (
      <div
        className={cn(
          "relative flex h-full w-full items-center justify-center overflow-hidden bg-[#0a0a0b]",
          controllerClassName,
        )}
        style={poster ? {
          backgroundImage: `linear-gradient(rgb(10 10 11 / 68%), rgb(10 10 11 / 68%)), url("${poster}")`,
          backgroundPosition: "center",
          backgroundRepeat: "no-repeat",
          backgroundSize: "contain",
        } : undefined}
      >
        <div className="w-[min(320px,72%)] text-center text-[#fbfbfc]">
          {media.status === "failed" ? (
            <>
              <div className="text-[14px] font-medium">播放准备失败</div>
              <div className="mt-2 line-clamp-2 text-[12.5px] text-[#ebedf1]">
                {media.error}
              </div>
              <button
                type="button"
                onClick={media.retry}
                className="mt-4 inline-flex h-8 items-center gap-2 rounded-lg border border-[#6f7484] px-3 text-[12.5px] hover:bg-[#1f2128]"
              >
                <RotateCcw className="h-3.5 w-3.5" strokeWidth={1.5} />
                重试
              </button>
            </>
          ) : (
            <>
              <div className="text-[14px] font-medium">
                {media.message || "正在准备播放"}
              </div>
              <div className="mt-3 h-1 overflow-hidden rounded-full bg-[#2c2f38]">
                <div
                  className="h-full rounded-full bg-[#4f46e5] transition-[width] duration-200"
                  style={{ width: `${Math.max(3, media.progress * 100)}%` }}
                />
              </div>
              <button
                type="button"
                onClick={() => { void media.cancel(); }}
                className="mt-4 inline-flex h-8 items-center gap-2 rounded-lg px-3 text-[12.5px] text-[#ebedf1] hover:bg-[#1f2128]"
              >
                <X className="h-3.5 w-3.5" strokeWidth={1.5} />
                取消
              </button>
            </>
          )}
        </div>
      </div>
    );
  }

  return (
    <ClipIQVideoPlayer
      {...props}
      key={media.src}
      ref={setVideoRef}
      src={media.src}
      poster={poster}
      autoPlay={autoPlay || shouldResumeRef.current}
      controllerClassName={controllerClassName}
      onError={(event) => {
        const video = event.currentTarget;
        resumeTimeRef.current = video.currentTime;
        shouldResumeRef.current = !video.paused || Boolean(autoPlay);
        onError?.(event);
        media.reportPlaybackError();
      }}
      onLoadedMetadata={(event) => {
        const video = event.currentTarget;
        if (resumeTimeRef.current > 0) {
          video.currentTime = Math.min(
            resumeTimeRef.current,
            Number.isFinite(video.duration) ? video.duration : resumeTimeRef.current,
          );
        }
        if (shouldResumeRef.current) void video.play().catch(() => {});
        onLoadedMetadata?.(event);
      }}
      onPlay={(event) => {
        trackFirstUseEvent("first_playback");
        onPlay?.(event);
      }}
    />
  );
});
