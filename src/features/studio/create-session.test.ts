import { describe, expect, it } from "vitest";
import { createStudioSessionFromAssets } from "./create-session";

describe("create Studio session from material search", () => {
  it("deduplicates selected assets and creates a recoverable draft", () => {
    expect(createStudioSessionFromAssets(["asset-1", "asset-1", "asset-2"], {
      id: "session-1",
      now: "2026-08-20T00:00:00.000Z",
    })).toMatchObject({
      id: "session-1",
      usedAssetIds: ["asset-1", "asset-2"],
      output: { kind: "idea" },
      createdAt: "2026-08-20T00:00:00.000Z",
    });
  });
});
