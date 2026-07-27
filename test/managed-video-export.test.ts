import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  buildManagedVideoEditingRoot,
  buildManagedVideoExportPath,
} from "../electron/editing/managed-video-export";

describe("managed video export path", () => {
  it("keeps previews and editing artifacts inside the ClipIQ video root", () => {
    const userDataPath = "C:/Users/test/AppData/Roaming/clipiq";

    expect(buildManagedVideoEditingRoot(userDataPath)).toBe(path.join(
      path.resolve(userDataPath),
      "videos",
      "_editing",
    ));
  });

  it("keeps final videos inside the ClipIQ userData video export root", () => {
    const userDataPath = "C:/Users/test/AppData/Roaming/clipiq";
    const outputPath = buildManagedVideoExportPath({
      userDataPath,
      sessionId: "studio-auto-123",
      goal: "郭庄: 完整日程 / 90 秒",
      planId: "edit-abcdef123456",
      renderDigest: "0123456789abcdef",
    });

    expect(path.dirname(outputPath)).toBe(path.join(
      path.resolve(userDataPath),
      "videos",
      "_exports",
      "studio-auto-123",
    ));
    expect(path.basename(outputPath)).toMatch(
      /^郭庄- 完整日程 - 90 秒-ef123456-01234567\.mp4$/,
    );
    expect(outputPath).not.toContain("Videos\\郭庄");
  });
});
