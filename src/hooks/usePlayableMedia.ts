import { useCallback, useEffect, useRef, useState } from "react";
import type {
  PlaybackProxyProgress,
  PlaybackProxyResult,
} from "../electron-api";

type PlayableMediaInput = {
  videoId?: string;
  sourceUrl?: string;
  playUrl?: string;
};

export type PlayableMediaState = {
  src?: string;
  status: "idle" | "preparing" | "ready" | "failed";
  progress: number;
  message: string;
  error?: string;
  retry: () => void;
  cancel: () => Promise<void>;
  reportPlaybackError: () => void;
};

export function usePlayableMedia(input: PlayableMediaInput): PlayableMediaState {
  const fallbackUrl = input.playUrl || input.sourceUrl;
  const [src, setSrc] = useState<string | undefined>(input.playUrl);
  const [status, setStatus] = useState<PlayableMediaState["status"]>(
    input.playUrl ? "ready" : "idle",
  );
  const [progress, setProgress] = useState(input.playUrl ? 1 : 0);
  const [message, setMessage] = useState("");
  const [error, setError] = useState<string>();
  const requestIdRef = useRef(0);

  const ensure = useCallback(async () => {
    const api = window.videoAnalyzer;
    const requestId = ++requestIdRef.current;
    setError(undefined);

    if (!input.videoId || !api?.ensurePlaybackProxy) {
      setSrc(fallbackUrl);
      setStatus(fallbackUrl ? "ready" : "failed");
      setProgress(fallbackUrl ? 1 : 0);
      if (!fallbackUrl) setError("没有可播放的素材地址");
      return;
    }

    if (!input.playUrl) {
      setSrc(undefined);
      setStatus("preparing");
      setProgress(0);
      setMessage("正在准备播放");
    }
    const result: PlaybackProxyResult = await api.ensurePlaybackProxy({
      videoId: input.videoId,
    });
    if (requestId !== requestIdRef.current) return;
    if (result.status === "failed" || !result.playUrl) {
      setSrc(undefined);
      setStatus("failed");
      setProgress(0);
      setError(result.error || "播放准备失败");
      return;
    }
    setSrc(result.playUrl);
    setStatus("ready");
    setProgress(1);
    setMessage("");
  }, [fallbackUrl, input.playUrl, input.videoId]);

  useEffect(() => {
    setSrc(input.playUrl);
    setStatus(input.playUrl ? "ready" : "idle");
    setProgress(input.playUrl ? 1 : 0);
    void ensure();
    return () => {
      requestIdRef.current += 1;
    };
  }, [ensure, input.playUrl]);

  useEffect(() => {
    const api = window.videoAnalyzer;
    if (!input.videoId || !api?.onPlaybackProxyProgress) return;
    return api.onPlaybackProxyProgress((event: PlaybackProxyProgress) => {
      if (event.videoId !== input.videoId) return;
      setMessage(event.message);
      setProgress(event.progress);
      if (event.stage === "probing" || event.stage === "transcoding") {
        if (!input.playUrl) setStatus("preparing");
      } else if (event.stage === "failed") {
        setStatus("failed");
      }
    });
  }, [input.playUrl, input.videoId]);

  const cancel = useCallback(async () => {
    requestIdRef.current += 1;
    if (input.videoId) {
      await window.videoAnalyzer?.cancelPlaybackProxy?.({ videoId: input.videoId });
    }
    setStatus("idle");
    setProgress(0);
    setMessage("");
  }, [input.videoId]);

  const reportPlaybackError = useCallback(() => {
    setSrc(undefined);
    setStatus("preparing");
    setMessage("正在准备兼容格式");
    void ensure();
  }, [ensure]);

  return {
    src,
    status,
    progress,
    message,
    error,
    retry: () => { void ensure(); },
    cancel,
    reportPlaybackError,
  };
}
