import type { UnderstoodShot } from "../../src/types";

export type ShotDescriptionInput = Pick<
  UnderstoodShot,
  "id" | "index" | "startSec" | "endSec" | "keyframes" | "transcriptSegments"
>;

export type ShotDescriptionBatch = {
  shots: ShotDescriptionInput[];
  imagePaths: string[];
};

export type ParsedShotDescription = {
  shotId: string;
  description: string;
  confidence: number;
  onScreenText?: string;
};

function localImagePath(value: string): string | undefined {
  if (!value || /^https?:|^data:/i.test(value)) return undefined;
  return value.startsWith("file://") ? decodeURIComponent(new URL(value).pathname) : value;
}

export function sampleShotsEvenly<T>(
  items: readonly T[],
  maximumCount: number,
): T[] {
  if (maximumCount <= 0 || items.length === 0) return [];
  if (items.length <= maximumCount) return items.slice();
  if (maximumCount === 1) return [items[0]];
  const lastIndex = items.length - 1;
  const step = lastIndex / (maximumCount - 1);
  const selected: T[] = [];
  for (let index = 0; index < maximumCount; index += 1) {
    const sourceIndex = index === maximumCount - 1
      ? lastIndex
      : Math.round(index * step);
    selected.push(items[sourceIndex]);
  }
  return selected;
}

export function buildShotDescriptionBatches(
  shots: ShotDescriptionInput[],
  options: {
    batchSize?: number;
    maximumImages?: number;
    resolveImagePath?: (value: string) => string | undefined;
  } = {},
): ShotDescriptionBatch[] {
  const batchSize = Math.max(1, Math.min(8, options.batchSize ?? 4));
  const maximumImages = Math.max(1, options.maximumImages ?? 120);
  const resolveImagePath = options.resolveImagePath ?? localImagePath;
  const eligible = sampleShotsEvenly(
    shots.filter((shot) =>
      shot.keyframes.some((frame) => resolveImagePath(frame.thumbnailUrl))),
    maximumImages,
  );
  const batches: ShotDescriptionBatch[] = [];
  for (let offset = 0; offset < eligible.length; offset += batchSize) {
    const batchShots = eligible.slice(offset, offset + batchSize);
    batches.push({
      shots: batchShots,
      imagePaths: batchShots.map((shot) => shot.keyframes
        .map((frame) => resolveImagePath(frame.thumbnailUrl))
        .find((imagePath): imagePath is string => Boolean(imagePath))!),
    });
  }
  return batches;
}

export function buildShotDescriptionPrompt(batch: ShotDescriptionBatch): string {
  const shotLines = batch.shots.map((shot, imageIndex) => {
    const transcript = shot.transcriptSegments.map((segment) => segment.text).join(" ").trim();
    return [
      `shotId=${shot.id}`,
      `image=${imageIndex + 1}`,
      `range=${shot.startSec.toFixed(3)}-${shot.endSec.toFixed(3)}`,
      `transcript=${transcript || "(none)"}`,
    ].join(" | ");
  });
  return [
    "你在为视频剪辑系统生成可验证的镜头事实。按输入顺序观察图片，并结合对应字幕。",
    "只描述画面可见事实与明确动作；不要推测人物身份、地点、情绪或镜头外事件。",
    "description 使用简洁中文，不要包含时间码。confidence 为 0 到 1。看不清时 description 留空并降低 confidence。",
    "只返回 JSON：{\"shots\":[{\"shotId\":\"...\",\"description\":\"...\",\"confidence\":0.0,\"onScreenText\":\"...\"}]}。",
    ...shotLines,
  ].join("\n");
}

function unwrapJson(value: string): string {
  const trimmed = value.trim();
  const fenced = trimmed.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  return fenced ? fenced[1] : trimmed;
}

export function parseShotDescriptionResponse(
  value: string,
  expectedShotIds: string[],
): ParsedShotDescription[] {
  const parsed = JSON.parse(unwrapJson(value));
  if (!parsed || !Array.isArray(parsed.shots)) throw new Error("模型结果缺少 shots 数组");
  const expected = new Set(expectedShotIds);
  const seen = new Set<string>();
  const results: ParsedShotDescription[] = [];
  for (const [index, item] of parsed.shots.entries()) {
    const returnedShotId = String(item?.shotId || "");
    // 一些 OpenAI-compatible 视觉模型会把较长的 shotId 简写成 shot-1。
    // 输出仍按图片顺序返回时，使用同位置的请求 ID，避免丢弃整批有效描述。
    const shotId = expected.has(returnedShotId)
      ? returnedShotId
      : expectedShotIds[index] || "";
    if (!expected.has(shotId) || seen.has(shotId)) continue;
    seen.add(shotId);
    const description = String(item?.description || "")
      .replace(/\b\d{1,2}:\d{2}(?::\d{2})?\b/g, "")
      .replace(/^\s*[-—–:：]\s*/, "")
      .trim();
    const confidence = Number(item?.confidence);
    results.push({
      shotId,
      description,
      confidence: Number.isFinite(confidence) ? Math.max(0, Math.min(1, confidence)) : 0,
      ...(String(item?.onScreenText || "").trim()
        ? { onScreenText: String(item.onScreenText).trim() }
        : {}),
    });
  }
  return results;
}
