import { describe, expect, it, vi } from "vitest";
import { streamSSE } from "./openai-client.cjs";

describe("openai-client streamSSE", () => {
  it("收到 [DONE] 后结束，即使网关保持连接", async () => {
    const encoder = new TextEncoder();
    let cancelCalled = false;
    const response = {
      body: new ReadableStream({
        start(controller) {
          controller.enqueue(encoder.encode([
            'data: {"choices":[{"delta":{"content":"ok"}}]}',
            "data: [DONE]",
            "",
          ].join("\n")));
        },
        cancel() {
          cancelCalled = true;
        },
      }),
    };
    const onEvent = vi.fn();

    await streamSSE(response, onEvent);

    expect(onEvent).toHaveBeenCalledOnce();
    expect(onEvent.mock.calls[0][0]).toEqual({
      choices: [{ delta: { content: "ok" } }],
    });
    expect(cancelCalled).toBe(true);
  });
});
