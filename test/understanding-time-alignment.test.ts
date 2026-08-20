import { describe, expect, it } from "vitest";
import type { UnderstoodShot } from "../src/types";
import {
  alignEvidenceToShots,
  fusedTextHasCompleteEvidence,
} from "../electron/understanding/time-alignment";

function shot(id: string, startSec: number, endSec: number): UnderstoodShot {
  return {
    id,
    videoId: "video-1",
    understandingId: "understanding-1",
    index: Number(id.at(-1)) - 1,
    startSec,
    endSec,
    boundarySource: "scene_cut",
    description: id === "shot-1" ? "人物 A 在厨房切番茄。" : undefined,
    keyframes: [],
    transcriptSegments: [],
    personIds: [],
    evidence: id === "shot-1" ? [{
      id: "description-1",
      source: "vision_model",
      startSec,
      endSec,
    }] : [],
  };
}

describe("multimodal time alignment", () => {
  it("使用左闭右开 overlap，不把边界相接证据重复挂到前一个 Shot", () => {
    const aligned = alignEvidenceToShots({
      understandingId: "understanding-1",
      shots: [shot("shot-1", 0, 5), shot("shot-2", 5, 10)],
      transcriptSegments: [
        { id: "transcript-1", startSec: 1, endSec: 5, text: "先把番茄切开" },
        { id: "transcript-2", startSec: 5, endSec: 8, text: "再放进锅里" },
      ],
    });

    expect(aligned[0].transcriptSegments.map((segment) => segment.text)).toEqual([
      "先把番茄切开",
    ]);
    expect(aligned[1].transcriptSegments.map((segment) => segment.text)).toEqual([
      "再放进锅里",
    ]);
  });

  it("融合描述、对白、OCR 与人物证据，且每个引用都可回溯", () => {
    const [aligned] = alignEvidenceToShots({
      understandingId: "understanding-1",
      shots: [shot("shot-1", 0, 5)],
      transcriptSegments: [
        { id: "transcript-1", startSec: 1, endSec: 4, text: "今天先把番茄炒软" },
      ],
      onScreenTextSegments: [{
        id: "ocr-1",
        startSec: 0,
        endSec: 5,
        text: "番茄牛腩 第一步",
        evidenceId: "ocr-evidence-1",
      }],
      personAppearances: [{
        id: "appearance-1",
        personId: "person-a",
        videoId: "video-1",
        trackId: "track-1",
        startSec: 0,
        endSec: 5,
        confidence: 0.9,
        source: "face_track",
      }],
    });

    expect(aligned.fusedText).toEqual({
      caption: "人物 A 在厨房切番茄。\n对白：“今天先把番茄炒软”\n画面文字：“番茄牛腩 第一步”",
      keywords: [],
      evidenceIds: [
        "description-1",
        "transcript-1",
        "ocr-evidence-1",
        "understanding-1:appearance:appearance-1",
      ],
    });
    expect(aligned.personIds).toEqual(["person-a"]);
    expect(fusedTextHasCompleteEvidence(aligned)).toBe(true);
  });

  it("检测悬空 evidence 引用", () => {
    const broken = shot("shot-1", 0, 5);
    broken.fusedText = { caption: "无来源文本", keywords: [], evidenceIds: ["missing"] };
    expect(fusedTextHasCompleteEvidence(broken)).toBe(false);
  });
});
