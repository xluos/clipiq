import { describe, expect, it } from "vitest";
import type { UnderstoodShot } from "../src/types";
import {
  buildShotDescriptionBatches,
  buildShotDescriptionPrompt,
  parseShotDescriptionResponse,
} from "../electron/understanding/shot-description-batcher";

function shot(index: number): UnderstoodShot {
  return {
    id: `shot-${index}`,
    videoId: "video-1",
    understandingId: "u-1",
    index,
    startSec: index * 2,
    endSec: index * 2 + 2,
    boundarySource: "scene_cut",
    keyframes: [{ timeSec: index * 2 + 1, thumbnailUrl: `C:/tmp/${index}.jpg`, role: "middle" }],
    transcriptSegments: [],
    personIds: [],
    evidence: [],
  };
}

describe("shot description batching", () => {
  it("以有限批次保持镜头顺序", () => {
    const batches = buildShotDescriptionBatches([0, 1, 2, 3, 4].map(shot), { batchSize: 2 });
    expect(batches.map((batch) => batch.shots.map((item) => item.id))).toEqual([
      ["shot-0", "shot-1"], ["shot-2", "shot-3"], ["shot-4"],
    ]);
  });

  it("提示词绑定图片、镜头 ID 与时间范围", () => {
    const batch = buildShotDescriptionBatches([shot(1)])[0];
    expect(buildShotDescriptionPrompt(batch)).toContain("shotId=shot-1 | image=1 | range=2.000-4.000");
  });

  it("允许调用方把持久化的 media URL 解析为本地代表帧", () => {
    const mediaShot = shot(2);
    mediaShot.keyframes[0].thumbnailUrl = "media://project/video-1/keyframes/shot.jpg";
    const batches = buildShotDescriptionBatches([mediaShot], {
      resolveImagePath: (value) => value.startsWith("media://") ? "C:/resolved/shot.jpg" : value,
    });
    expect(batches[0].imagePaths).toEqual(["C:/resolved/shot.jpg"]);
  });

  it("只接受已请求且不重复的镜头，并限制置信度", () => {
    const result = parseShotDescriptionResponse(JSON.stringify({ shots: [
      { shotId: "shot-1", description: "人物走过石桥", confidence: 1.4 },
      { shotId: "unknown", description: "忽略", confidence: 1 },
      { shotId: "shot-1", description: "重复", confidence: 0.2 },
    ] }), ["shot-1"]);
    expect(result).toEqual([{ shotId: "shot-1", description: "人物走过石桥", confidence: 1 }]);
  });

  it("模型简写长镜头 ID 时按输入顺序回填", () => {
    const result = parseShotDescriptionResponse(JSON.stringify({ shots: [
      { shotId: "shot-1", description: "人物进入车站", confidence: 0.8 },
      { shotId: "shot-2", description: "列车驶入站台", confidence: 0.9 },
    ] }), ["asset-video-shot-a1b2c3", "asset-video-shot-d4e5f6"]);
    expect(result.map((item) => item.shotId)).toEqual([
      "asset-video-shot-a1b2c3",
      "asset-video-shot-d4e5f6",
    ]);
  });

  it("清除模型自行添加的时间码", () => {
    expect(parseShotDescriptionResponse(
      '{"shots":[{"shotId":"shot-1","description":"00:03 人物走路","confidence":0.8}]}',
      ["shot-1"],
    )).toEqual([{ shotId: "shot-1", description: "人物走路", confidence: 0.8 }]);
  });
});
