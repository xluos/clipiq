import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  FIRST_USE_FUNNEL_STORAGE_KEY,
  readFirstUseFunnel,
  trackFirstUseEvent,
} from "./first-use-funnel";

describe("first-use funnel", () => {
  beforeEach(() => window.localStorage.removeItem(FIRST_USE_FUNNEL_STORAGE_KEY));

  it("每个里程碑只在本机记录一次", () => {
    expect(trackFirstUseEvent("first_task_imported", { source: "url" })).toBe(true);
    expect(trackFirstUseEvent("first_task_imported", { source: "file" })).toBe(false);

    expect(readFirstUseFunnel()).toHaveLength(1);
    expect(readFirstUseFunnel()[0]).toMatchObject({
      name: "first_task_imported",
      context: { source: "url" },
    });
  });

  it("写入成功后派发本地事件", () => {
    const listener = vi.fn();
    window.addEventListener("clipiq:first-use", listener);
    trackFirstUseEvent("first_review");
    window.removeEventListener("clipiq:first-use", listener);

    expect(listener).toHaveBeenCalledOnce();
  });
});
