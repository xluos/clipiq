import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";

const require = createRequire(import.meta.url);
const { redactSensitiveText, redactSensitiveValue } = require("./redaction.cjs");

describe("sensitive data redaction", () => {
  it("removes bearer tokens, common API keys and secret query parameters", () => {
    const result = redactSensitiveText(
      "Authorization: Bearer abc.def-123 sk-testsecret123 https://x.test?q=1&api_key=query-secret",
    );

    expect(result).not.toContain("abc.def-123");
    expect(result).not.toContain("sk-testsecret123");
    expect(result).not.toContain("query-secret");
    expect(result).toContain("[REDACTED]");
  });

  it("redacts structured secrets without hiding token usage metrics", () => {
    const result = redactSensitiveValue({
      provider: { apiKeyRef: "raw-secret", authorization: "Bearer other-secret" },
      tokenUsage: { promptTokens: 120 },
      message: "apiKey=third-secret",
    });

    expect(result.provider.apiKeyRef).toBe("[REDACTED]");
    expect(result.provider.authorization).toBe("[REDACTED]");
    expect(result.tokenUsage.promptTokens).toBe(120);
    expect(result.message).not.toContain("third-secret");
  });
});

