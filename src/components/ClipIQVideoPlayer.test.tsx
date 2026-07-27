// @vitest-environment jsdom

import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { ClipIQVideoPlayer } from "./ClipIQVideoPlayer";

describe("ClipIQVideoPlayer", () => {
  it("uses Media Chrome controls instead of browser-native controls", () => {
    const { container } = render(
      <ClipIQVideoPlayer
        src="media://external/example.mp4"
        poster="media://external/poster.jpg"
        title="测试素材"
      />,
    );

    const video = container.querySelector("video");
    expect(video).not.toBeNull();
    expect(video?.hasAttribute("controls")).toBe(false);
    expect(video?.getAttribute("slot")).toBe("media");
    expect(container.querySelector("media-controller")).not.toBeNull();
    expect(container.querySelector("media-control-bar")).not.toBeNull();
    expect(container.querySelector("media-time-range")).not.toBeNull();
    expect(container.querySelector("media-fullscreen-button")).not.toBeNull();
  });
});
