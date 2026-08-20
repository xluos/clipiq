import { describe, expect, it } from "vitest";
import { withIpcErrorBoundary } from "./ipc-error";

describe("IPC error boundary", () => {
  it("encodes a stable recoverable payload without a stack", async () => {
    const handler = withIpcErrorBoundary(
      async () => { throw new Error("database unavailable"); },
      { code: "ANALYSIS_LIST_FAILED", userAction: "重试" },
    );

    await expect(handler()).rejects.toMatchObject({
      message: expect.stringContaining('CLIPIQ_IPC_ERROR:{"code":"ANALYSIS_LIST_FAILED"'),
    });
    await handler().catch((error) => {
      expect(error.message).not.toContain("ipc-error.test");
    });
  });
});
