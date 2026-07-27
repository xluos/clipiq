import { describe, expect, it } from "vitest";
import {
  appearancesInShot,
  assetContentTitle,
  latestAnalysisSummary,
  personIdsInVideo,
  videoDirectoryName,
  videoDirectoryPath,
} from "../src/lib/library-analysis-view";
import type { Analysis, PersonAppearance, Shot, Video } from "../src/types";

const video = {
  id: "video-1",
  title: "DJI_0081.MP4",
  sourceType: "local",
  durationSec: 20,
  width: 1920,
  height: 1080,
  orientation: "landscape",
  videoRole: "asset",
  status: "completed",
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
} satisfies Video;

const shot = {
  id: "shot-1",
  videoId: "video-1",
  assetProjectId: "video-1",
  shotIndex: 1,
  startSec: 4,
  endSec: 10,
  description: "镜头展示两位游客沿湖边步道缓慢前行。远处可见山水。",
  usageTags: [],
} satisfies Shot;

describe("library analysis view", () => {
  it("uses analyzed shot content as the visible title for legacy filename rows", () => {
    expect(assetContentTitle(video, [shot])).toBe("两位游客沿湖边步道缓慢前行");
    expect(assetContentTitle({ ...video, title: "湖边漫步" }, [shot]))
      .toBe("湖边漫步");
  });

  it("derives a stable directory filter from local media paths", () => {
    const localVideo = {
      ...video,
      localPath: "C:\\Users\\13605\\Videos\\大理\\DJI_0081.MP4",
    };
    expect(videoDirectoryPath(localVideo))
      .toBe("C:\\Users\\13605\\Videos\\大理");
    expect(videoDirectoryName(localVideo)).toBe("大理");
  });

  it("reads the latest completed global summary", () => {
    const analyses = [
      {
        id: "old",
        videoId: "video-1",
        pipelineId: "builtin-pipeline",
        status: "completed",
        result: { report: { globalSummary: "旧摘要" } },
        startedAt: "2026-01-01T00:00:00.000Z",
        completedAt: "2026-01-01T00:00:01.000Z",
        createdAt: "2026-01-01T00:00:00.000Z",
      },
      {
        id: "new",
        videoId: "video-1",
        pipelineId: "builtin-pipeline",
        status: "completed",
        result: { report: { globalSummary: "新的完整内容摘要" } },
        startedAt: "2026-01-02T00:00:00.000Z",
        completedAt: "2026-01-02T00:00:01.000Z",
        createdAt: "2026-01-02T00:00:00.000Z",
      },
    ] satisfies Analysis[];

    expect(latestAnalysisSummary(analyses)).toBe("新的完整内容摘要");
  });

  it("maps overlapping appearances and unique people to reusable shots", () => {
    const appearances = [
      {
        id: "appearance-1",
        personId: "person-1",
        videoId: "video-1",
        trackId: "track-1",
        startSec: 2,
        endSec: 6,
        confidence: 0.9,
        source: "face_track",
      },
      {
        id: "appearance-2",
        personId: "person-1",
        videoId: "video-1",
        trackId: "track-2",
        startSec: 8,
        endSec: 12,
        confidence: 0.8,
        source: "face_track",
      },
      {
        id: "appearance-3",
        personId: "person-2",
        videoId: "video-2",
        trackId: "track-3",
        startSec: 4,
        endSec: 8,
        confidence: 0.8,
        source: "face_track",
      },
    ] satisfies PersonAppearance[];

    expect(appearancesInShot(shot, appearances).map((item) => item.id))
      .toEqual(["appearance-1", "appearance-2"]);
    expect(personIdsInVideo("video-1", appearances)).toEqual(["person-1"]);
  });
});
