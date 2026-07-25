import { describe, expect, it } from "vitest";
import { buildPowerShellSynthesisArgs } from "../electron/editing/voiceover-runtime";

describe("Windows 系统旁白合成参数", () => {
  it("使用 EncodedCommand，文本和路径不经过 shell 插值", () => {
    const args = buildPowerShellSynthesisArgs({
      text: "光线稳定后，开始拍摄。",
      outputPath: "C:\\旁白缓存\\voice 01.wav",
      rateWpm: 198,
    });

    expect(args.slice(0, 5)).toEqual([
      "-NoProfile",
      "-NonInteractive",
      "-ExecutionPolicy",
      "Bypass",
      "-EncodedCommand",
    ]);
    const decoded = Buffer.from(args[5], "base64").toString("utf16le");
    expect(decoded).toContain("System.Speech");
    expect(decoded).toContain("$synth.Rate=1");
    expect(decoded).not.toContain("光线稳定后");
    expect(decoded).not.toContain("旁白缓存");
  });
});
