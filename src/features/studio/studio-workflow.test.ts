import { describe, expect, it } from "vitest";
import { deriveStudioWorkflow } from "./studio-workflow";

const readyAsset = { id: "asset-1", title: "素材一", available: true };

describe("deriveStudioWorkflow", () => {
  it("points a new blank session without assets to select_assets (allowing unscripted empty goal)", () => {
    const state = deriveStudioWorkflow({
      goal: "",
      targetDurationSec: 60,
      selectedAssets: [],
      planningModelReady: true,
      hasPlan: false,
      hasPreview: false,
      hasExport: false,
    });

    expect(state.canGenerate).toBe(false);
    expect(state.nextAction).toBe("select_assets");
    expect(state.issues.map((issue) => issue.id)).toEqual(["assets"]);
    expect(state.stages[0].status).toBe("complete");
    expect(state.stages[1].status).toBe("current");
  });

  it("allows unscripted multi-clip vlog generation when goal is empty and assets are ready", () => {
    const state = deriveStudioWorkflow({
      goal: "",
      targetDurationSec: undefined,
      selectedAssets: [readyAsset],
      planningModelReady: true,
      hasPlan: false,
      hasPreview: false,
      hasExport: false,
    });

    expect(state.canGenerate).toBe(true);
    expect(state.issues).toEqual([]);
    expect(state.nextAction).toBe("generate_plan");
  });

  it("blocks when targetDurationSec is explicitly invalid", () => {
    const state = deriveStudioWorkflow({
      goal: "",
      targetDurationSec: 0,
      selectedAssets: [readyAsset],
      planningModelReady: true,
      hasPlan: false,
      hasPreview: false,
      hasExport: false,
    });

    expect(state.canGenerate).toBe(false);
    expect(state.nextAction).toBe("complete_brief");
    expect(state.issues.map((issue) => issue.id)).toEqual(["brief"]);
  });

  it("blocks generation when a remote planning model has no credentials", () => {
    const state = deriveStudioWorkflow({
      goal: "剪一条节奏清楚的旅行短片",
      targetDurationSec: 60,
      selectedAssets: [readyAsset],
      planningModelReady: false,
      planningModelMessage: "远程规划模型需要 API Key",
      hasPlan: false,
      hasPreview: false,
      hasExport: false,
    });

    expect(state.canGenerate).toBe(false);
    expect(state.nextAction).toBe("fix_model");
    expect(state.issues).toContainEqual({ id: "model", message: "远程规划模型需要 API Key" });
    expect(state.stages[2].status).toBe("blocked");
  });

  it("advances from plan to preview, export and completion", () => {
    const base = {
      goal: "剪一条节奏清楚的旅行短片",
      targetDurationSec: 60,
      selectedAssets: [readyAsset],
      planningModelReady: true,
      hasPlan: true,
      hasExport: false,
    };

    expect(deriveStudioWorkflow({ ...base, hasPreview: false }).nextAction).toBe("render_preview");
    expect(deriveStudioWorkflow({ ...base, hasPreview: true }).nextAction).toBe("export");
    const done = deriveStudioWorkflow({ ...base, hasPreview: true, hasExport: true });
    expect(done.nextAction).toBe("done");
    expect(done.stages.every((stage) => stage.status === "complete")).toBe(true);
  });

  it("allows leaving targetDurationSec unset for automatic duration", () => {
    const state = deriveStudioWorkflow({
      goal: "自由剪一条节奏明快的旅行片",
      targetDurationSec: undefined,
      selectedAssets: [readyAsset],
      planningModelReady: true,
      hasPlan: false,
      hasPreview: false,
      hasExport: false,
    });

    expect(state.canGenerate).toBe(true);
    expect(state.issues).toEqual([]);
    expect(state.nextAction).toBe("generate_plan");
  });
});
