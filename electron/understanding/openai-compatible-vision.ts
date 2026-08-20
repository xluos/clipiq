import { promises as fs } from "node:fs";
import path from "node:path";
import type { ShotDescriptionBatch, ParsedShotDescription } from "./shot-description-batcher";
import { buildShotDescriptionPrompt, parseShotDescriptionResponse } from "./shot-description-batcher";

export type VisionBatchResult = {
  model: string;
  durationMs: number;
  descriptions: ParsedShotDescription[];
  usage?: Record<string, number>;
};

function mimeType(filePath: string): string {
  return path.extname(filePath).toLowerCase() === ".png" ? "image/png" : "image/jpeg";
}

export async function describeShotBatch(input: {
  baseUrl: string;
  apiKey: string;
  model: string;
  batch: ShotDescriptionBatch;
  timeoutMs?: number;
}): Promise<VisionBatchResult> {
  const content: Array<Record<string, unknown>> = [{
    type: "text",
    text: buildShotDescriptionPrompt(input.batch),
  }];
  for (const imagePath of input.batch.imagePaths) {
    const bytes = await fs.readFile(imagePath);
    content.push({
      type: "image_url",
      image_url: { url: `data:${mimeType(imagePath)};base64,${bytes.toString("base64")}` },
    });
  }
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), Math.max(1_000, input.timeoutMs ?? 90_000));
  const startedAt = Date.now();
  try {
    const body = {
        model: input.model,
        messages: [{ role: "user", content }],
        temperature: 0.1,
        max_tokens: Math.max(512, input.batch.shots.length * 180),
        response_format: { type: "json_object" },
    };
    const request = (requestBody: Record<string, unknown>) => fetch(
      `${input.baseUrl.replace(/\/$/, "")}/chat/completions`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${input.apiKey}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(requestBody),
        signal: controller.signal,
      },
    );
    let response = await request(body);
    let payload: any = await response.json().catch(() => ({}));
    if (response.status === 400) {
      const { response_format: _ignored, ...compatibleBody } = body;
      response = await request(compatibleBody);
      payload = await response.json().catch(() => ({}));
    }
    if (!response.ok) {
      throw new Error(`远程模型请求失败 (${response.status}): ${payload?.error?.message || response.statusText}`);
    }
    const text = payload?.choices?.[0]?.message?.content;
    if (typeof text !== "string") throw new Error("远程模型未返回文本结果");
    return {
      model: input.model,
      durationMs: Date.now() - startedAt,
      descriptions: parseShotDescriptionResponse(text, input.batch.shots.map((shot) => shot.id)),
      usage: payload?.usage,
    };
  } finally {
    clearTimeout(timeout);
  }
}
