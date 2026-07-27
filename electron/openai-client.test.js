import { createServer } from "node:http";
import { describe, expect, it, vi } from "vitest";
import {
  callJsonCompletion,
  streamSSE,
} from "./openai-client.cjs";

async function startCompletionServer() {
  const requests = [];
  const server = createServer(async (request, response) => {
    let rawBody = "";
    for await (const chunk of request) rawBody += chunk;
    requests.push({
      path: request.url,
      body: JSON.parse(rawBody),
    });

    response.writeHead(200, { "content-type": "text/event-stream" });
    if (request.url === "/responses") {
      response.end([
        'data: {"type":"response.output_text.delta","delta":"{\\"ok\\":true}"}',
        'data: {"type":"response.completed","response":{"model":"server-response-model"}}',
        "",
      ].join("\n\n"));
      return;
    }
    response.end([
      'data: {"choices":[{"delta":{"content":"{\\"ok\\":true}"}}],"model":"server-chat-model"}',
      "data: [DONE]",
      "",
    ].join("\n\n"));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") {
    throw new Error("fake completion server did not expose a TCP address");
  }
  return {
    baseUrl: `http://127.0.0.1:${address.port}`,
    requests,
    close: () => new Promise((resolve, reject) => {
      server.close((error) => error ? reject(error) : resolve());
    }),
  };
}

function provider(baseUrl, endpointType = "openai_chat_completions") {
  return {
    baseUrl,
    apiKeyRef: "test-key",
    model: "requested-model",
    endpointType,
  };
}

function completionOptions(seed) {
  return {
    systemText: "Return JSON.",
    userText: "Now.",
    ...(seed === undefined ? {} : { seed }),
  };
}

const STRICT_JSON_RESPONSE_FORMAT = {
  type: "json_schema",
  name: "editorial_dev_planner",
  strict: true,
  schema: {
    type: "object",
    properties: {
      ok: { type: "boolean" },
    },
    required: ["ok"],
    additionalProperties: false,
  },
};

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

describe("openai-client deterministic seed", () => {
  it("serializes the exact seed for both OpenAI-compatible endpoint shapes", async () => {
    const fake = await startCompletionServer();
    try {
      await callJsonCompletion(
        provider(fake.baseUrl),
        completionOptions(4_294_967_295),
      );
      await callJsonCompletion(
        provider(fake.baseUrl, "openai_responses"),
        completionOptions(17),
      );

      expect(fake.requests).toEqual([
        expect.objectContaining({
          path: "/chat/completions",
          body: expect.objectContaining({ seed: 4_294_967_295 }),
        }),
        expect.objectContaining({
          path: "/responses",
          body: expect.objectContaining({ seed: 17 }),
        }),
      ]);
    } finally {
      await fake.close();
    }
  });

  it("does not add a seed field when the caller omits it", async () => {
    const fake = await startCompletionServer();
    try {
      await callJsonCompletion(provider(fake.baseUrl), completionOptions());
      expect(fake.requests).toHaveLength(1);
      expect(fake.requests[0].body).not.toHaveProperty("seed");
    } finally {
      await fake.close();
    }
  });

  it.each([-1, 1.5, 4_294_967_296, Number.NaN])(
    "rejects invalid seed %s before issuing an HTTP request",
    async (seed) => {
      const fake = await startCompletionServer();
      try {
        await expect(callJsonCompletion(
          provider(fake.baseUrl),
          completionOptions(seed),
        )).rejects.toThrow("seed must be an integer between 0 and 4294967295");
        expect(fake.requests).toHaveLength(0);
      } finally {
        await fake.close();
      }
    },
  );
});

describe("openai-client Responses structured output transport", () => {
  it("serializes strict JSON format under text.format with the exact seed and prompt", async () => {
    const fake = await startCompletionServer();
    try {
      const result = await callJsonCompletion(
        provider(fake.baseUrl, "openai_responses"),
        {
          systemText: "Return the frozen editorial JSON.",
          userText: "Plan this case.",
          temperature: 0,
          seed: 4_294_967_295,
          maxOutputTokens: 1_234,
          responseFormat: STRICT_JSON_RESPONSE_FORMAT,
        },
      );

      expect(result.parsed).toEqual({ ok: true });
      expect(fake.requests).toEqual([{
        path: "/responses",
        body: {
          model: "requested-model",
          stream: true,
          temperature: 0,
          seed: 4_294_967_295,
          max_output_tokens: 1_234,
          input: [
            {
              role: "system",
              content: [{
                type: "input_text",
                text: "Return the frozen editorial JSON.",
              }],
            },
            {
              role: "user",
              content: [{
                type: "input_text",
                text: "Plan this case.",
              }],
            },
          ],
          text: {
            format: STRICT_JSON_RESPONSE_FORMAT,
          },
        },
      }]);
    } finally {
      await fake.close();
    }
  });

  it("keeps Chat response_format separate from Responses text.format", async () => {
    const fake = await startCompletionServer();
    try {
      await callJsonCompletion(provider(fake.baseUrl), {
        ...completionOptions(9),
        responseFormat: STRICT_JSON_RESPONSE_FORMAT,
      });

      expect(fake.requests).toHaveLength(1);
      expect(fake.requests[0]).toMatchObject({
        path: "/chat/completions",
        body: {
          seed: 9,
          response_format: STRICT_JSON_RESPONSE_FORMAT,
        },
      });
      expect(fake.requests[0].body).not.toHaveProperty("text");
    } finally {
      await fake.close();
    }
  });

  it("omits text when the caller does not request a response format", async () => {
    const fake = await startCompletionServer();
    try {
      await callJsonCompletion(
        provider(fake.baseUrl, "openai_responses"),
        completionOptions(23),
      );

      expect(fake.requests).toHaveLength(1);
      expect(fake.requests[0]).toMatchObject({
        path: "/responses",
        body: { seed: 23 },
      });
      expect(fake.requests[0].body).not.toHaveProperty("text");
      expect(fake.requests[0].body).not.toHaveProperty("response_format");
    } finally {
      await fake.close();
    }
  });
});
