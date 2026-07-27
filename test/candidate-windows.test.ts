import { describe, expect, it } from "vitest";
import {
  buildCandidateWindows,
  candidateIdForShotWindow,
} from "../electron/editing/candidate-windows";
import type { VideoClipEvidenceSegment } from "../src/types";

function segment(startUs: number, endUs: number): VideoClipEvidenceSegment {
  return {
    startUs,
    endUs,
    visiblePeople: [],
    activeSpeakers: [],
  };
}

describe("确定性子镜头候选窗口", () => {
  it("短 Shot 保持完整范围并生成稳定 candidateId", () => {
    expect(buildCandidateWindows(
      "shot-1",
      2_000_000,
      6_000_000,
      [segment(2_000_000, 6_000_000)],
    )).toEqual([{
      candidateId: "shot-1::2000000-6000000",
      startUs: 2_000_000,
      endUs: 6_000_000,
      boundaryReason: "shot",
    }]);
    expect(candidateIdForShotWindow("shot-1", 2_000_000, 6_000_000))
      .toBe("shot-1::2000000-6000000");
  });

  it("长 Shot 优先在字幕或人物证据边界切分，窗口连续且不超过上限", () => {
    const windows = buildCandidateWindows(
      "shot-long",
      0,
      15_000_000,
      [
        segment(0, 1_800_000),
        segment(1_800_000, 5_000_000),
        segment(5_000_000, 9_000_000),
        segment(9_000_000, 15_000_000),
      ],
      { maximumDurationUs: 6_000_000, minimumDurationUs: 800_000 },
    );

    expect(windows).toEqual([
      {
        candidateId: "shot-long::0-5000000",
        startUs: 0,
        endUs: 5_000_000,
        boundaryReason: "evidence",
      },
      {
        candidateId: "shot-long::5000000-9000000",
        startUs: 5_000_000,
        endUs: 9_000_000,
        boundaryReason: "evidence",
      },
      {
        candidateId: "shot-long::9000000-15000000",
        startUs: 9_000_000,
        endUs: 15_000_000,
        boundaryReason: "duration",
      },
    ]);
    expect(windows.every((window, index) =>
      window.endUs - window.startUs <= 6_000_000
      && (index === 0 || windows[index - 1].endUs === window.startUs)))
      .toBe(true);
  });

  it("缺少可用证据边界时按硬上限切分，并避免不足最小时长的尾段", () => {
    expect(buildCandidateWindows(
      "shot-flat",
      0,
      12_400_000,
      [segment(0, 12_400_000)],
      { maximumDurationUs: 6_000_000, minimumDurationUs: 800_000 },
    )).toEqual([
      expect.objectContaining({ startUs: 0, endUs: 6_000_000 }),
      expect.objectContaining({ startUs: 6_000_000, endUs: 11_600_000 }),
      expect.objectContaining({ startUs: 11_600_000, endUs: 12_400_000 }),
    ]);
  });

  it("硬上限落在对白中时延长到句尾，不在词中间切断", () => {
    const windows = buildCandidateWindows(
      "shot-dialogue",
      0,
      10_000_000,
      [segment(0, 10_000_000)],
      {
        maximumDurationUs: 6_000_000,
        minimumDurationUs: 800_000,
        subtitleSegments: [{
          startUs: 0,
          endUs: 10_000_000,
          text: "今天去郭庄。继续拍照",
          words: [
            { text: "今天", startUs: 0, endUs: 2_000_000 },
            { text: "去", startUs: 2_000_000, endUs: 4_000_000 },
            { text: "郭庄。", startUs: 4_000_000, endUs: 7_000_000 },
            { text: "继续拍照", startUs: 7_100_000, endUs: 9_000_000 },
          ],
        }],
      },
    );

    expect(windows[0]).toMatchObject({
      startUs: 0,
      endUs: 7_050_000,
      boundaryReason: "speech",
    });
    expect(windows[1]).toMatchObject({
      startUs: 7_050_000,
      endUs: 10_000_000,
    });
  });

  it("对白结束后保留仍在延续的无声画面，并落在视觉事件边界", () => {
    const windows = buildCandidateWindows(
      "shot-visual-tail",
      0,
      10_000_000,
      [
        segment(0, 5_000_000),
        segment(5_000_000, 7_400_000),
        segment(7_400_000, 10_000_000),
      ],
      {
        maximumDurationUs: 6_000_000,
        minimumDurationUs: 800_000,
        subtitleSegments: [{
          startUs: 1_000_000,
          endUs: 5_200_000,
          text: "说完以后动作还在继续",
          words: [
            { text: "说完", startUs: 4_200_000, endUs: 5_000_000 },
          ],
        }],
        eventSegments: [{
          startUs: 3_500_000,
          endUs: 7_400_000,
          summary: "人物说完后继续走向院门",
          granularity: "segment",
          source: "analysis_node",
        }],
      },
    );

    expect(windows[0]).toMatchObject({
      startUs: 0,
      endUs: 7_400_000,
      boundaryReason: "continuity",
    });
  });

  it("不把对白结束时才开始的下一事件误判为视觉延续", () => {
    const windows = buildCandidateWindows(
      "shot-adjacent-event",
      0,
      12_000_000,
      [
        segment(0, 5_000_000),
        segment(5_000_000, 9_000_000),
        segment(9_000_000, 12_000_000),
      ],
      {
        maximumDurationUs: 6_000_000,
        minimumDurationUs: 800_000,
        subtitleSegments: [{
          startUs: 4_000_000,
          endUs: 5_000_000,
          text: "上一事件结束",
        }],
        eventSegments: [{
          startUs: 0,
          endUs: 5_000_000,
          summary: "整理装备",
          granularity: "segment",
          source: "analysis_node",
        }, {
          startUs: 5_000_000,
          endUs: 9_000_000,
          summary: "到达营地",
          granularity: "segment",
          source: "analysis_node",
        }],
      },
    );

    expect(windows[0]).toMatchObject({
      startUs: 0,
      endUs: 5_000_000,
      boundaryReason: "evidence",
    });
  });
});
