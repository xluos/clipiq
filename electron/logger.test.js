import { createRequire } from "node:module";
import { describe, expect, it, vi } from "vitest";

const require = createRequire(import.meta.url);

describe("logger detached console handling", () => {
  it("keeps logging callable after stdout reports EPIPE", () => {
    vi.resetModules();
    const logger = require("./logger.cjs");
    expect(() => process.stdout.emit("error", Object.assign(
      new Error("broken pipe"),
      { code: "EPIPE" },
    ))).not.toThrow();
    expect(() => logger.info("test", "file logging continues")).not.toThrow();
  });
});
