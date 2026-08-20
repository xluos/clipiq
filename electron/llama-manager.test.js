import { createRequire } from "node:module";
import { describe, expect, it, vi } from "vitest";

const require = createRequire(import.meta.url);
const { ensureRuntimeAssets } = require("./llama-manager.cjs");

function runtimeClient(overrides = {}) {
  return {
    getBinariesStatus: vi.fn(async () => ({ llamaServer: { available: true } })),
    downloadBinary: vi.fn(async () => ({ ok: true })),
    getModelStatus: vi.fn(async () => ({ id: "local-model", name: "Local Model", ready: true })),
    downloadModel: vi.fn(async () => ({ ok: true })),
    ...overrides,
  };
}

describe("llama-manager runtime assets", () => {
  it("reuses ready runtime assets without downloading", async () => {
    const client = runtimeClient();
    const onProgress = vi.fn();

    await ensureRuntimeAssets("local-model", onProgress, client);

    expect(client.downloadBinary).not.toHaveBeenCalled();
    expect(client.downloadModel).not.toHaveBeenCalled();
    expect(onProgress).not.toHaveBeenCalled();
  });

  it("downloads the binary and model before first start", async () => {
    const client = runtimeClient({
      getBinariesStatus: vi.fn(async () => ({ llamaServer: { available: false } })),
      downloadBinary: vi.fn(async (_kind, onProgress) => {
        onProgress({ pct: 25 });
        return { ok: true };
      }),
      getModelStatus: vi.fn(async () => ({ id: "local-model", name: "推荐模型", ready: false })),
      downloadModel: vi.fn(async (_modelKey, onProgress) => {
        onProgress({ pct: 50 });
        return { ok: true };
      }),
    });
    const onProgress = vi.fn();

    await ensureRuntimeAssets("local-model", onProgress, client);

    expect(client.downloadBinary).toHaveBeenCalledWith("llama-server", expect.any(Function));
    expect(client.downloadModel).toHaveBeenCalledWith("local-model", expect.any(Function));
    expect(onProgress.mock.calls.map(([event]) => [event.scope, event.stage])).toEqual([
      ["binary", "start"],
      ["binary", "progress"],
      ["binary", "done"],
      ["model", "start"],
      ["model", "progress"],
      ["model", "done"],
    ]);
  });

  it("does not start with a cancelled model download", async () => {
    const client = runtimeClient({
      getModelStatus: vi.fn(async () => ({ id: "local-model", name: "推荐模型", ready: false })),
      downloadModel: vi.fn(async () => ({ ok: false, cancelled: true })),
    });

    await expect(ensureRuntimeAssets("local-model", vi.fn(), client)).rejects.toThrow("下载已取消");
  });
});
