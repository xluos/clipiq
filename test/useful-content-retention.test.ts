import { describe, expect, it } from "vitest";
import type { EditPlan } from "../src/types";
import type { VlogCandidate } from "../electron/editing/candidate-builder";
import {
  buildUsefulContentCuratorPrompt,
  calculateUsefulRetention,
  parseUsefulContentInventory,
  summarizeUsefulInventoryBySource,
  usefulCandidatesFromInventory,
} from "../electron/editing/useful-content-retention";

it("明确把开拍准备、碎碎念和收机话语排除在有用内容之外", () => {
  const prompt = buildUsefulContentCuratorPrompt({
    goal: "旅行短片",
    candidates: [candidate("a", 0, 5_000_000)],
  });

  expect(prompt.systemText).toContain("与主题无关的碎碎念");
  expect(prompt.systemText).toContain("收机话语");
  expect(prompt.systemText).toContain("必须收紧 usefulRangesUs");
});

function candidate(
  candidateId: string,
  startUs: number,
  endUs: number,
): VlogCandidate {
  return {
    candidateId,
    shotId: `shot-${candidateId}`,
    videoId: `video-${candidateId}`,
    sourcePath: `C:\\videos\\${candidateId}.mp4`,
    startUs,
    endUs,
    durationUs: endUs - startUs,
    description: candidateId,
    eventSegments: [],
    subtitleSegments: [],
    personAppearances: [],
    speakerTracks: [],
    alignedSegments: [],
    boundaryReason: "evidence",
    personIds: [],
    speakerIds: [],
    usageTags: [],
    qualityScore: 0.8,
    qualitySignals: ["semantic"],
  };
}

function plan(
  clips: Array<{
    candidateId: string;
    sourceInUs: number;
    sourceOutUs: number;
  }>,
  targetDurationUs = 20_000_000,
): EditPlan {
  return {
    id: "plan-1",
    version: 1,
    sessionId: "session-1",
    status: "validated",
    canvas: { width: 1920, height: 1080, fps: 30 },
    targetDurationUs,
    actualDurationUs: clips.reduce(
      (total, clip) => total + clip.sourceOutUs - clip.sourceInUs,
      0,
    ),
    tracks: [{
      id: "video",
      kind: "video",
      items: clips.map((clip, index) => ({
        id: `clip-${index + 1}`,
        candidateId: clip.candidateId,
        shotId: `shot-${clip.candidateId}`,
        videoId: `video-${clip.candidateId}`,
        sourcePath: "C:\\videos\\source.mp4",
        sourceInUs: clip.sourceInUs,
        sourceOutUs: clip.sourceOutUs,
        timelineInUs: index * 10_000_000,
        speed: 1,
        volume: 1,
        transform: {
          x: 0,
          y: 0,
          scaleX: 1,
          scaleY: 1,
          rotationDeg: 0,
          opacity: 1,
        },
        selectionReason: "test",
        confidence: 1,
      })),
    }],
    transitions: [],
    provenance: {
      goal: "test",
      genre: "vlog",
      methodologyIds: [],
      generatedAt: 1,
    },
    validation: { valid: true, warnings: [], errors: [] },
  };
}

describe("有用内容清单与召回率", () => {
  it("只把裁判确认的精确子区间交给 Planner", () => {
    const candidates = [candidate("a", 0, 10_000_000)];
    const parsed = parseUsefulContentInventory({
      assessments: [{
        candidateId: "a",
        verdict: "useful",
        confidence: 0.9,
        usefulRangesUs: [{ startUs: 8_000_000, endUs: 10_000_000 }],
        narrativeRole: "结果",
        reasonCodes: ["结果"],
      }],
    }, candidates, { goal: "test", assessedAt: 1 });
    expect(parsed.inventory).not.toBeNull();
    const useful = usefulCandidatesFromInventory(candidates, parsed.inventory!);
    expect(useful).toMatchObject([{
      candidateId: "a::useful-1",
      startUs: 8_000_000,
      endUs: 10_000_000,
    }]);
  });

  it("10 秒有用内容选中 8 秒时 recall 为 0.8", () => {
    const inventory = parseUsefulContentInventory({
      assessments: [{
        candidateId: "a",
        verdict: "useful",
        confidence: 1,
        usefulRangesUs: [{ startUs: 0, endUs: 10_000_000 }],
        narrativeRole: "过程",
        reasonCodes: ["推进"],
      }],
    }, [candidate("a", 0, 10_000_000)], { goal: "test", assessedAt: 1 }).inventory!;
    const metrics = calculateUsefulRetention(
      plan([{ candidateId: "a::useful-1", sourceInUs: 0, sourceOutUs: 8_000_000 }]),
      inventory,
      0.8,
    );
    expect(metrics.usefulContentRecall).toBe(0.8);
    expect(metrics.passed).toBe(true);
    expect(metrics.wasteRatio).toBe(0);
  });

  it("两个语义重复候选最多只给一个 canonical unit 的信用", () => {
    const candidates = [
      candidate("a", 0, 5_000_000),
      candidate("b", 0, 5_000_000),
    ];
    const inventory = parseUsefulContentInventory({
      assessments: [{
        candidateId: "a",
        verdict: "essential",
        confidence: 1,
        usefulRangesUs: [{ startUs: 0, endUs: 5_000_000 }],
        narrativeRole: "抵达",
        reasonCodes: ["推进"],
      }, {
        candidateId: "b",
        verdict: "useful",
        confidence: 1,
        usefulRangesUs: [{ startUs: 0, endUs: 5_000_000 }],
        duplicateOfCandidateId: "a",
        narrativeRole: "抵达重复",
        reasonCodes: ["近似重复"],
      }],
    }, candidates, { goal: "test", assessedAt: 1 }).inventory!;
    const metrics = calculateUsefulRetention(plan([
      { candidateId: "a::useful-1", sourceInUs: 0, sourceOutUs: 5_000_000 },
      { candidateId: "b::useful-1", sourceInUs: 0, sourceOutUs: 5_000_000 },
    ]), inventory);
    expect(metrics.uniqueUsefulDurationUs).toBe(5_000_000);
    expect(metrics.retainedUsefulDurationUs).toBe(5_000_000);
    expect(metrics.duplicateWasteRatio).toBe(0.5);
  });

  it("忽略指向本批稍后候选的可选重复引用，不丢掉核心裁判结果", () => {
    const candidates = [
      candidate("a", 0, 5_000_000),
      candidate("b", 0, 5_000_000),
    ];
    const parsed = parseUsefulContentInventory({
      assessments: [{
        candidateId: "a",
        verdict: "filler",
        confidence: 0.8,
        usefulRangesUs: [],
        duplicateOfCandidateId: "b",
        narrativeRole: "相似空镜",
        reasonCodes: ["近似重复"],
      }, {
        candidateId: "b",
        verdict: "useful",
        confidence: 0.9,
        usefulRangesUs: [{ startUs: 0, endUs: 5_000_000 }],
        narrativeRole: "保留版本",
        reasonCodes: ["推进"],
      }],
    }, candidates, { goal: "test", assessedAt: 1 });

    expect(parsed.errors).toEqual([]);
    expect(parsed.inventory?.assessments).toHaveLength(2);
    expect(parsed.inventory?.assessments[0].duplicateOfCandidateId).toBeUndefined();
  });

  it("目标时长不足时明确标记 80% 物理不可达", () => {
    const inventory = parseUsefulContentInventory({
      assessments: [{
        candidateId: "a",
        verdict: "useful",
        confidence: 1,
        usefulRangesUs: [{ startUs: 0, endUs: 100_000_000 }],
        narrativeRole: "完整事件",
        reasonCodes: ["推进"],
      }],
    }, [candidate("a", 0, 100_000_000)], { goal: "test", assessedAt: 1 }).inventory!;
    const metrics = calculateUsefulRetention(plan([], 70_000_000), inventory, 0.8);
    expect(metrics.requiredUsefulDurationUs).toBe(80_000_000);
    expect(metrics.feasibleAtTargetDuration).toBe(false);
  });

  it("为每个源文件生成完整裁判摘要，包括没有可用候选的文件", () => {
    const inventory = parseUsefulContentInventory({
      assessments: [{
        candidateId: "a",
        verdict: "useful",
        confidence: 1,
        usefulRangesUs: [{ startUs: 0, endUs: 5_000_000 }],
        narrativeRole: "到达目的地",
        reasonCodes: ["推进事件"],
      }],
    }, [candidate("a", 0, 5_000_000)], { goal: "test", assessedAt: 1 }).inventory!;
    const summaries = summarizeUsefulInventoryBySource(
      inventory,
      ["video-a", "video-missing"],
    );
    expect(summaries).toHaveLength(2);
    expect(summaries[0]).toContain("到达目的地");
    expect(summaries[1]).toContain("候选=0");
    expect(summaries[1]).toContain("说明素材不可用");
  });
});
