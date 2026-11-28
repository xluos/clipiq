import { describe, expect, it } from "vitest";
import {
  deriveTranscriptCharBudget,
  sampleTranscriptBalanced,
  summarizeVideo,
} from "../electron/summarizer.cjs";

describe("summarizer transcript budgeting and balanced sampling", () => {
  it("derives higher transcript budgets for high-context cloud models and safe budgets for local models", () => {
    expect(deriveTranscriptCharBudget({ source: "remote" })).toBe(16000);
    expect(deriveTranscriptCharBudget({ source: "local_llama" })).toBe(4000);
    expect(deriveTranscriptCharBudget({ source: "remote", contextSize: 32768 })).toBe(16384);
    expect(deriveTranscriptCharBudget({ source: "remote", contextSize: 128000 })).toBe(32000);
    expect(deriveTranscriptCharBudget({ source: "local_llama", contextSize: 8192 })).toBe(4096);
    expect(deriveTranscriptCharBudget({ source: "local_llama", contextSize: 4096 })).toBe(4000);
  });

  it("returns short transcripts verbatim without omission markers", () => {
    const text = "开场问候，中间展开演示，最后总结收尾。";
    expect(sampleTranscriptBalanced(text, 1000)).toBe(text);
  });

  it("preserves head, middle, and tail segments for long transcripts within budget", () => {
    const head = "HEAD_HOOK_START_" + "A".repeat(4000);
    const middle = "B".repeat(2000) + "MID_CLIMAX_PEAK_" + "B".repeat(2000);
    const tail = "C".repeat(4000) + "_TAIL_ENDING_OUTRO";
    const full = `${head}${middle}${tail}`;

    const sampled = sampleTranscriptBalanced(full, 1200);
    expect(sampled.length).toBeLessThanOrEqual(1200);
    expect(sampled.startsWith("HEAD_HOOK_START_")).toBe(true);
    expect(sampled).toContain("MID_CLIMAX_PEAK_");
    expect(sampled.endsWith("_TAIL_ENDING_OUTRO")).toBe(true);
    expect(sampled).toContain("[前中段省略]");
    expect(sampled).toContain("[中后段省略]");
  });

  it("respects tiny maxChars budgets without overflowing", () => {
    const full = "0123456789".repeat(20);
    const sampled = sampleTranscriptBalanced(full, 20);
    expect(sampled.length).toBeLessThanOrEqual(20);
    expect(sampled.startsWith("0123456789")).toBe(true);
    expect(sampled.endsWith("0123456789")).toBe(true);
  });

  it("returns null immediately when shotContexts is empty", async () => {
    const result = await summarizeVideo({
      shotContexts: [],
      transcript: { text: "hello" },
      shotStats: {},
      project: { videoName: "demo.mp4", durationSec: 10, width: 1920, height: 1080, orientation: "landscape" },
      provider: { source: "remote", model: "qwen-plus", baseUrl: "https://example.com/v1", apiKeyRef: "k" },
      genreCatalog: { vlog: "Vlog" },
      allowedGenres: ["vlog", "other"],
    });
    expect(result).toBeNull();
  });
});
