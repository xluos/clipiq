import {
  forwardRef,
  type VideoHTMLAttributes,
} from "react";
import {
  MediaControlBar,
  MediaController,
  MediaFullscreenButton,
  MediaLoadingIndicator,
  MediaMuteButton,
  MediaPipButton,
  MediaPlaybackRateButton,
  MediaPlayButton,
  MediaSeekBackwardButton,
  MediaSeekForwardButton,
  MediaTimeDisplay,
  MediaTimeRange,
  MediaVolumeRange,
} from "media-chrome/react";
import { cn } from "../../lib/utils";
import "./ClipIQVideoPlayer.css";

export type ClipIQVideoPlayerProps = Omit<
  VideoHTMLAttributes<HTMLVideoElement>,
  "controls"
> & {
  controllerClassName?: string;
  videoClassName?: string;
};

export const ClipIQVideoPlayer = forwardRef<
  HTMLVideoElement,
  ClipIQVideoPlayerProps
>(function ClipIQVideoPlayer(
  {
    controllerClassName,
    videoClassName,
    children,
    playsInline = true,
    preload = "metadata",
    title,
    ...videoProps
  },
  ref,
) {
  return (
    <MediaController
      lang="zh-CN"
      aria-label={title ? `${title} · 视频播放器` : "视频播放器"}
      className={cn("clipiq-video-player", controllerClassName)}
    >
      <video
        {...videoProps}
        ref={ref}
        slot="media"
        title={title}
        playsInline={playsInline}
        preload={preload}
        className={cn(videoClassName)}
      >
        {children}
      </video>

      <MediaLoadingIndicator slot="centered-chrome" />

      <MediaControlBar className="clipiq-video-player-controls">
        <MediaPlayButton />
        <MediaSeekBackwardButton
          seekOffset={10}
          className="clipiq-video-player-compact-control"
        />
        <MediaSeekForwardButton
          seekOffset={10}
          className="clipiq-video-player-compact-control"
        />
        <MediaTimeDisplay showDuration />
        <MediaTimeRange />
        <MediaPlaybackRateButton className="clipiq-video-player-wide-control" />
        <MediaMuteButton />
        <MediaVolumeRange className="clipiq-video-player-wide-control" />
        <MediaPipButton className="clipiq-video-player-wide-control" />
        <MediaFullscreenButton />
      </MediaControlBar>
    </MediaController>
  );
});
