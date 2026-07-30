// @vitest-environment jsdom

import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { usePlayableMedia } from "./usePlayableMedia";

describe("usePlayableMedia", () => {
  afterEach(() => {
    delete window.videoAnalyzer;
  });

  it("等待播放代理完成后再暴露不兼容素材地址", async () => {
    let resolveEnsure!: (result: any) => void;
    const ensurePlaybackProxy = vi.fn(() => new Promise((resolve) => {
      resolveEnsure = resolve;
    }));
    window.videoAnalyzer = {
      ensurePlaybackProxy,
      cancelPlaybackProxy: vi.fn(),
      onPlaybackProxyProgress: vi.fn(() => () => {}),
    } as any;

    const { result } = renderHook(() => usePlayableMedia({
      videoId: "asset-1",
      sourceUrl: "media://external/original-hevc.mp4",
    }));

    await waitFor(() => expect(result.current.status).toBe("preparing"));
    expect(result.current.src).toBeUndefined();
    await act(async () => {
      resolveEnsure({
        status: "ready",
        sourceUrl: "media://external/original-hevc.mp4",
        playUrl: "media://project/asset-1/playback-proxy/proxy.mp4",
        proxyPath: "C:\\cache\\proxy.mp4",
        cacheKey: "abc",
      });
    });
    expect(result.current.status).toBe("ready");
    expect(result.current.src).toContain("playback-proxy");
  });

  it("已有 playUrl 时立即播放，同时在后台验证缓存", async () => {
    const ensurePlaybackProxy = vi.fn().mockResolvedValue({
      status: "ready",
      sourceUrl: "media://external/original.mp4",
      playUrl: "media://project/asset-2/playback-proxy/cached.mp4",
      proxyPath: "C:\\cache\\cached.mp4",
      cacheKey: "cached",
      fromCache: true,
    });
    window.videoAnalyzer = {
      ensurePlaybackProxy,
      cancelPlaybackProxy: vi.fn(),
      onPlaybackProxyProgress: vi.fn(() => () => {}),
    } as any;

    const { result } = renderHook(() => usePlayableMedia({
      videoId: "asset-2",
      sourceUrl: "media://external/original.mp4",
      playUrl: "media://project/asset-2/playback-proxy/cached.mp4",
    }));

    expect(result.current.src).toContain("cached.mp4");
    await waitFor(() => expect(ensurePlaybackProxy).toHaveBeenCalledWith({
      videoId: "asset-2",
    }));
  });
});
