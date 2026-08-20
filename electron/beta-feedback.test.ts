import { describe, expect, it } from "vitest";
import { buildBetaFeedbackBundle } from "./beta-feedback";

describe("Beta feedback bundle", () => {
  it("only includes diagnostic summaries and passes the complete bundle through redaction", () => {
    const seen: unknown[] = [];
    const bundle = buildBetaFeedbackBundle(
      { category: "problem", description: "导出失败", contact: "user@example.com" },
      {
        appVersion: "0.2.1",
        platform: "win32",
        arch: "x64",
        electronVersion: "35",
        samples: [{
          outcome: "failed",
          totalDurationMs: 1200,
          stages: [{ name: "export", durationMs: 500, status: "failed" }],
        }],
        sanitize: (value) => { seen.push(value); return value; },
      },
    );

    expect(seen).toHaveLength(1);
    expect(bundle).toMatchObject({
      feedback: { category: "problem", description: "导出失败" },
      privacy: { containsMedia: false, containsTranscript: false, secretsRedacted: true },
      diagnostics: { recentSamples: [{ outcome: "failed", totalDurationMs: 1200 }] },
    });
    expect(JSON.stringify(bundle)).not.toContain("projectId");
  });
});
