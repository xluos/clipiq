import { describe, expect, it } from "vitest";
import {
  compileEditPlan,
  type CompileEditPlanOptions,
  type EditPlanShotSource,
  type PlannerCandidateSelection,
} from "../electron/editing/edit-plan-compiler";

const source: EditPlanShotSource = {
  candidateId: "candidate-1",
  shot: {
    id: "shot-1",
    assetProjectId: "project-1",
    shotIndex: 1,
    startSec: 0,
    endSec: 4,
    description: "A person starts walking.",
    usageTags: ["opening"],
  },
  videoId: "video-1",
  sourcePath: "/videos/video-1.mp4",
  sourceInUs: 0,
  sourceOutUs: 4_000_000,
};

const selection: PlannerCandidateSelection = {
  candidateId: source.candidateId,
  shotId: source.shot.id,
  intent: "Open the story.",
  confidence: 0.9,
};

function compile(overrides: Partial<CompileEditPlanOptions> = {}) {
  return compileEditPlan([selection], [source], {
    planId: "plan-1",
    sessionId: "session-1",
    targetDurationUs: 4_000_000,
    canvas: { width: 1920, height: 1080, fps: 30 },
    goal: "Create a short vlog.",
    generatedAt: 1_000,
    ...overrides,
  });
}

describe("Planner provenance", () => {
  it("preserves the caller-bound revision and canonical input digest exactly", () => {
    const plannerRevision = "weights-sha256:revision-2026-07-26";
    const plannerSeed = 4_294_967_295;
    const plannerInputDigest = "ab".repeat(32);

    const plan = compile({
      plannerRevision,
      plannerSeed,
      plannerInputDigest,
    });

    expect(plan.provenance.plannerRevision).toBe(plannerRevision);
    expect(plan.provenance.plannerSeed).toBe(plannerSeed);
    expect(plan.provenance.plannerInputDigest).toBe(plannerInputDigest);
  });

  it.each([-1, 1.5, 4_294_967_296, Number.NaN])(
    "rejects invalid Planner seed %s before compilation",
    (plannerSeed) => {
      expect(() => compile({ plannerSeed })).toThrow(
        "plannerSeed 必须是 0～4294967295 的安全整数",
      );
    },
  );

  it("keeps the legacy deterministic digest fallback when provenance is omitted", () => {
    const first = compile();
    const second = compile({ planId: "plan-2", generatedAt: 2_000 });

    expect(first.provenance.plannerRevision).toBeUndefined();
    expect(first.provenance.plannerInputDigest).toMatch(/^[a-f0-9]{64}$/);
    expect(second.provenance.plannerInputDigest)
      .toBe(first.provenance.plannerInputDigest);
  });

  it("includes declared Planner execution identity and seed in the fallback digest", () => {
    const first = compile({
      plannerProvider: "local",
      plannerModel: "fixture",
      plannerRevision: "revision-1",
      plannerSeed: 1,
    });
    const changedSeed = compile({
      plannerProvider: "local",
      plannerModel: "fixture",
      plannerRevision: "revision-1",
      plannerSeed: 2,
    });
    const changedRevision = compile({
      plannerProvider: "local",
      plannerModel: "fixture",
      plannerRevision: "revision-2",
      plannerSeed: 1,
    });

    expect(changedSeed.provenance.plannerInputDigest)
      .not.toBe(first.provenance.plannerInputDigest);
    expect(changedRevision.provenance.plannerInputDigest)
      .not.toBe(first.provenance.plannerInputDigest);
  });
});
