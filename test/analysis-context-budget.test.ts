import { describe, expect, it } from "vitest";
import {
  analysisContextSize,
  DEFAULT_LOCAL_CONTEXT_SIZE,
  DEFAULT_REMOTE_CONTEXT_SIZE,
} from "../electron/analysis-context-budget.cjs";

describe("analysis context budget", () => {
  it("honors an explicit provider context size", () => {
    expect(analysisContextSize({ source: "remote", contextSize: 65_536 })).toBe(
      65_536,
    );
  });

  it("uses a conservative modern context for remote providers", () => {
    expect(analysisContextSize({ source: "remote" })).toBe(
      DEFAULT_REMOTE_CONTEXT_SIZE,
    );
  });

  it("keeps the smaller fallback for local llama", () => {
    expect(analysisContextSize({ source: "local_llama" })).toBe(
      DEFAULT_LOCAL_CONTEXT_SIZE,
    );
  });
});
