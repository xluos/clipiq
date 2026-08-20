import { describe, expect, it } from "vitest";
import {
  auditPersonContinuity,
  buildCreativeBriefPrompt,
  buildPersonStoryProfiles,
  parseCreativeBrief,
} from "../electron/editing/story-development";

describe("material-driven story development", () => {
  it("builds cross-material person profiles and rejects invented identities", () => {
    const profiles = buildPersonStoryProfiles(
      [{ id: "p1", displayName: "阿青", status: "confirmed", speakingTimeSec: 12 }],
      [
        { id: "a1", videoId: "v1", trackId: "t1", personId: "p1", startSec: 0, endSec: 5, confidence: 0.9, source: "face_track" },
        { id: "a2", videoId: "v2", trackId: "t2", personId: "p1", startSec: 2, endSec: 9, confidence: 0.9, source: "face_track" },
      ],
    );
    expect(profiles[0]).toMatchObject({
      personId: "p1",
      videoCount: 2,
      appearanceCount: 2,
      totalScreenTimeSec: 12,
      speakingTimeSec: 12,
    });

    const parsed = parseCreativeBrief({
      title: "回到山里",
      theme: "重新找到节奏",
      logline: "阿青从赶路到停下来观察山林。",
      audiencePromise: "看到一次有变化的真实旅程。",
      hookStrategy: "先用迷路的结果制造问题。",
      endingStrategy: "用抵达后的安静回应开头。",
      styleKeywords: ["观察感", "节奏递进"],
      primaryPersonIds: ["p1", "invented"],
      editingGoal: "围绕阿青的目标、阻碍和抵达组织素材。",
    }, ["p1"]);
    expect(parsed.errors).toEqual([]);
    expect(parsed.brief?.primaryPersonIds).toEqual(["p1"]);
  });

  it("keeps theme discovery before timeline planning", () => {
    const prompt = buildCreativeBriefPrompt({
      candidates: [],
      people: [],
    });
    expect(prompt.systemText).toContain("先定主题和创作简报");
    expect(prompt.systemText).toContain("不直接排时间线");
    expect(prompt.userText).toContain("由素材自动发现主题");
  });

  it("audits protagonist gaps and unknown clips", () => {
    const clips = [
      { id: "c1", evidence: { personIds: ["p1"] } },
      { id: "c2", evidence: { personIds: [] } },
      { id: "c3", evidence: { personIds: ["p2"] } },
      { id: "c4", evidence: { personIds: ["p1"] } },
    ] as any;
    const audit = auditPersonContinuity(clips, ["p1"]);
    expect(audit.protagonistClipCount).toBe(2);
    expect(audit.unknownIdentityClipCount).toBe(1);
    expect(audit.longestProtagonistGap).toBe(2);
    expect(audit.continuityScore).toBeGreaterThan(0);
    expect(audit.continuityScore).toBeLessThan(1);
  });
});
