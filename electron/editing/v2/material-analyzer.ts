import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import type {
  CameraMotionKind,
  MaterialUnderstanding,
  ModelStageClient,
  MultimodalInputPart,
  NaturalSegment,
  NaturalSegmentKind,
  NormalizedUsage,
  PackagedMedia,
  RoughCutSourceVideo,
  SegmentAudioRole,
  ShotScaleKind,
  SilenceInterval,
} from "./types";
import { addUsage, throwIfAborted, zeroUsage } from "./types";

export const MATERIAL_ANALYSIS_PROMPT_VERSION = "roughcut-v2-material-2";

const VALID_SEGMENT_KINDS = new Set<NaturalSegmentKind>([
  "dialogue",
  "action",
  "broll",
  "hook",
  "ending",
  "filler",
]);

const VALID_SHOT_SCALES = new Set<ShotScaleKind>([
  "wide",
  "medium",
  "close",
  "detail",
]);

const VALID_CAMERA_MOTIONS = new Set<CameraMotionKind>([
  "static",
  "pan",
  "push",
  "walk_pov",
  "action",
  "shaky",
]);

const VALID_AUDIO_ROLES = new Set<SegmentAudioRole>([
  "highlight_speech",
  "clean_ambient",
  "noisy_mute",
]);

export type AnalyzeMaterialOptions = {
  cacheDir?: string;
  goalHint?: string;
  temperature?: number;
  maxTokens?: number;
  timeoutMs?: number;
  enableThinking?: boolean;
  seed?: number;
  signal?: AbortSignal;
};

export type AnalyzeMaterialsBatchOptions = AnalyzeMaterialOptions & {
  concurrency?: number;
  onProgress?: (event: {
    completed: number;
    total: number;
    videoId: string;
    fromCache: boolean;
  }) => void;
};

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function roundSec(value: number): number {
  return Number(value.toFixed(3));
}

function normalizeSegmentKind(raw: unknown): NaturalSegmentKind {
  const value = String(raw || "").trim().toLowerCase().replace(/[\s-]+/g, "_");
  if (VALID_SEGMENT_KINDS.has(value as NaturalSegmentKind)) {
    return value as NaturalSegmentKind;
  }
  if (value === "b_roll" || value === "scenery" || value === "establishing" || value === "cutaway") {
    return "broll";
  }
  if (value === "speech" || value === "talking" || value === "narration" || value === "interview") {
    return "dialogue";
  }
  if (value === "intro" || value === "opening" || value === "teaser") {
    return "hook";
  }
  if (value === "outro" || value === "closing" || value === "wrap_up") {
    return "ending";
  }
  if (value === "silence" || value === "dead_air" || value === "shake" || value === "bloopers" || value === "unusable") {
    return "filler";
  }
  return "action";
}

function normalizeShotScale(raw: unknown): ShotScaleKind | undefined {
  const value = String(raw || "").trim().toLowerCase().replace(/[\s-]+/g, "_");
  if (VALID_SHOT_SCALES.has(value as ShotScaleKind)) return value as ShotScaleKind;
  if (value === "establishing" || value === "long" || value === "full") return "wide";
  if (value === "closeup" || value === "close_up") return "close";
  if (value === "macro" || value === "insert" || value === "extreme_close") return "detail";
  return undefined;
}

function normalizeCameraMotion(raw: unknown): CameraMotionKind | undefined {
  const value = String(raw || "").trim().toLowerCase().replace(/[\s-]+/g, "_");
  if (VALID_CAMERA_MOTIONS.has(value as CameraMotionKind)) return value as CameraMotionKind;
  if (value === "fixed" || value === "still" || value === "tripod") return "static";
  if (value === "zoom" || value === "dolly" || value === "push_in" || value === "pull_out") return "push";
  if (value === "tilt" || value === "pan_tilt" || value === "sweep") return "pan";
  if (value === "pov" || value === "walking" || value === "follow" || value === "tracking") return "walk_pov";
  if (value === "dynamic" || value === "fast" || value === "whip") return "action";
  if (value === "shake" || value === "unstable") return "shaky";
  return undefined;
}

function normalizeAudioRole(
  raw: unknown,
  kind: NaturalSegmentKind,
  hasSpeech: boolean,
): SegmentAudioRole {
  const value = String(raw || "").trim().toLowerCase().replace(/[\s-]+/g, "_");
  if (VALID_AUDIO_ROLES.has(value as SegmentAudioRole)) return value as SegmentAudioRole;
  if (value === "speech" || value === "dialogue" || value === "must_keep") return "highlight_speech";
  if (value === "mute" || value === "noisy" || value === "noise") return "noisy_mute";
  if (value === "ambient" || value === "natural") return "clean_ambient";
  if (hasSpeech || kind === "dialogue") return "highlight_speech";
  if (kind === "filler") return "noisy_mute";
  return "clean_ambient";
}

function toMediaUrl(filePath: string): string {
  if (/^(data:|https?:|file:)/i.test(filePath)) return filePath;
  return pathToFileURL(path.resolve(filePath)).href;
}

function extractJsonFallback(rawText: string): unknown {
  const trimmed = String(rawText || "").trim();
  if (!trimmed) return null;
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1].trim() : trimmed;
  try {
    return JSON.parse(candidate);
  } catch {
    const firstBrace = candidate.indexOf("{");
    const lastBrace = candidate.lastIndexOf("}");
    if (firstBrace >= 0 && lastBrace > firstBrace) {
      try {
        return JSON.parse(candidate.slice(firstBrace, lastBrace + 1));
      } catch {
        return null;
      }
    }
    return null;
  }
}

export function buildMaterialAnalysisCacheKey(input: {
  video: RoughCutSourceVideo;
  packaged: PackagedMedia;
  model: string;
}): string {
  const transcriptDigest = createHash("sha256")
    .update(JSON.stringify(input.video.transcriptSegments || []))
    .digest("hex")
    .slice(0, 16);
  return createHash("sha256")
    .update(JSON.stringify({
      promptVersion: MATERIAL_ANALYSIS_PROMPT_VERSION,
      videoId: input.video.videoId,
      durationSec: roundSec(input.video.durationSec),
      packagingCacheKey: input.packaged.cacheKey,
      model: input.model,
      transcriptDigest,
    }))
    .digest("hex");
}

function formatTranscriptForPrompt(video: RoughCutSourceVideo): string {
  const segments = video.transcriptSegments || [];
  if (segments.length === 0) return "(无语音转写 / 无对白)";
  return segments
    .map((seg) => {
      const start = roundSec(Math.max(0, seg.startSec)).toFixed(2);
      const end = roundSec(Math.min(video.durationSec, seg.endSec)).toFixed(2);
      const speaker = seg.speakerId ? `[${seg.speakerId}] ` : "";
      return `[${start}s-${end}s] ${speaker}${String(seg.text || "").trim()}`;
    })
    .join("\n");
}

function formatSilenceForPrompt(intervals: SilenceInterval[]): string {
  if (intervals.length === 0) return "(未检测到显著静音段)";
  return intervals
    .map((item) => `[${item.startSec.toFixed(2)}s-${item.endSec.toFixed(2)}s] (${item.durationSec.toFixed(2)}s)`)
    .join(", ");
}

export function buildMaterialAnalysisPrompt(
  video: RoughCutSourceVideo,
  packaged: PackagedMedia,
  options: { goalHint?: string } = {},
): { systemText: string; parts: MultimodalInputPart[] } {
  const systemText = [
    "你是专业视频粗剪与分镜师。请结合画面、时间戳字幕与静音区间，一次性输出整条素材的结构化语义与镜头语言理解（严格 JSON）。",
    "关键规则：",
    "1. 按自然语义与动作边界切分 segments（完整的一句话/反应、完整动作过程、空镜、开场钩子、收尾或无效废片）。",
    "2. 严禁机械按固定秒数切碎连续内容：一段连续 18 秒的精彩讲述就保持 18 秒，一个利落的 2 秒特写就保持 2 秒。",
    "3. 每个 segment 的 startSec 和 endSec 必须严格落在 [0, durationSec] 内且 endSec > startSec。",
    "4. kind 只能取: dialogue | action | broll | hook | ending | filler。",
    "5. 为每个 segment 额外标注镜头与声音属性，供后期非线性套剪：",
    "   - sceneCluster: 2-6 字场景/事件聚类短词（如“咖啡店门头”“手冲拉花”“海边漫步”），方便识别多条重拍同场景素材；",
    "   - shotScale: wide(远景/全景建立) | medium(人物中景/互动) | close(近景表情/动作) | detail(食物/物件微距特写)；",
    "   - cameraMotion: static(固定机位) | pan(横摇/俯仰) | push(推拉变焦) | walk_pov(移动跟拍/主观视角) | action(快速动势) | shaky(剧烈晃动废片)；",
    "   - audioRole: highlight_speech(有价值的现场对话/笑声/感叹，必须保留原声) | clean_ambient(自然环境音，可低音量铺底) | noisy_mute(杂乱底噪/风噪/无声，建议静音只配乐)；",
    "   - hookScore: 0-1，评估该片段单独抽出 1-3 秒作为全片前 3 秒 Cold Open 悬念钩子的冲击力；",
    "   - suggestedTagText: 可选 2-8 字精炼视觉标签（仅基于真实画面，如“日落海岸”“第一口惊艳”，不确定可省略）。",
    "6. 如果整条素材完全模糊、严重过曝/黑屏、剧烈晃动或纯误拍，设 usable=false 并填写 skipReason。",
    "7. 只输出一个合法 JSON 对象，不要包含额外说明文字。",
    "JSON 字段：summary, sceneType, usabilityScore (0-1), overallMood, usable (boolean), skipReason?, segments: [{ startSec, endSec, kind, summary, highlightScore (0-1), hookScore (0-1), sceneCluster, shotScale, cameraMotion, audioRole, suggestedTagText?, keepRecommended (boolean), tags: string[], speechText? }]。",
  ].join("\n");

  const parts: MultimodalInputPart[] = [];

  if (packaged.mode === "direct_video" && (packaged.proxyVideoDataUrl || packaged.proxyVideoPath)) {
    parts.push({
      type: "video_url",
      url: packaged.proxyVideoDataUrl || toMediaUrl(packaged.proxyVideoPath!),
      ...(packaged.proxyFps ? { fps: packaged.proxyFps } : {}),
    });
  } else if (packaged.contactSheets && packaged.contactSheets.length > 0) {
    for (const tile of packaged.contactSheets) {
      parts.push({
        type: "image_url",
        url: tile.dataUrl || toMediaUrl(tile.imagePath),
        detail: "low",
      });
    }
  }

  const sheetMapLines: string[] = [];
  if (packaged.mode === "contact_sheet" && packaged.contactSheets?.length) {
    sheetMapLines.push("视觉拼图时间戳映射（每张图按从左到右、从上到下排列）：");
    for (const tile of packaged.contactSheets) {
      const tsList = tile.frameTimestampsSec.map((t) => `${t.toFixed(2)}s`).join(", ");
      sheetMapLines.push(
        `- 拼图 #${tile.sheetIndex + 1} (${tile.gridCols}x${tile.gridRows}): [${tsList}]`,
      );
    }
  }

  const textLines = [
    `素材 ID: ${video.videoId}`,
    `素材标题: ${video.title}`,
    `总时长: ${roundSec(video.durationSec)} 秒`,
    ...(video.recordedAt ? [`拍摄时间: ${video.recordedAt}`] : []),
    ...(options.goalHint ? [`本次成片目标参考: ${options.goalHint}`] : []),
    ...(sheetMapLines.length ? ["", ...sheetMapLines] : []),
    "",
    "时间戳语音转写：",
    formatTranscriptForPrompt(video),
    "",
    "静音区间参考（FFmpeg silencedetect）：",
    formatSilenceForPrompt(packaged.silenceIntervals),
  ];

  parts.push({ type: "text", text: textLines.join("\n") });
  return { systemText, parts };
}

export function parseMaterialUnderstandingResponse(
  raw: unknown,
  video: RoughCutSourceVideo,
  silenceIntervals: SilenceInterval[],
  meta: { model?: string; cacheKey?: string; analyzedAt?: number } = {},
): MaterialUnderstanding {
  const obj = (raw && typeof raw === "object" && !Array.isArray(raw)
    ? raw
    : {}) as Record<string, unknown>;
  const durationSec = Math.max(0.1, Number.isFinite(video.durationSec) ? video.durationSec : 0.1);

  const summary = String(obj.summary || "").trim() || `${video.title}（${durationSec.toFixed(1)}s）`;
  const sceneType = String(obj.sceneType || obj.scene_type || "").trim() || "general";
  const overallMood = String(obj.overallMood || obj.overall_mood || "").trim() || "neutral";

  const rawUsability = Number(obj.usabilityScore ?? obj.usability_score);
  const usabilityScore = Number.isFinite(rawUsability)
    ? Number(clamp(rawUsability, 0, 1).toFixed(4))
    : 0.7;

  const usable = typeof obj.usable === "boolean"
    ? obj.usable
    : usabilityScore >= 0.2;
  const skipReason = !usable
    ? String(obj.skipReason || obj.skip_reason || "低可用度素材").trim()
    : undefined;

  const rawSegments = Array.isArray(obj.segments) ? obj.segments : [];
  const parsedSegments: Array<Omit<NaturalSegment, "segmentId">> = [];

  for (const item of rawSegments) {
    if (!item || typeof item !== "object") continue;
    const rec = item as Record<string, unknown>;
    const rawStart = Number(rec.startSec ?? rec.start_sec ?? rec.start);
    const rawEnd = Number(rec.endSec ?? rec.end_sec ?? rec.end);
    if (!Number.isFinite(rawStart) || !Number.isFinite(rawEnd)) continue;
    const startSec = roundSec(clamp(rawStart, 0, durationSec));
    const endSec = roundSec(clamp(rawEnd, 0, durationSec));
    if (endSec - startSec < 0.1) continue;

    const kind = normalizeSegmentKind(rec.kind);
    const segSummary = String(rec.summary || rec.description || "").trim() || summary;
    const rawScore = Number(rec.highlightScore ?? rec.highlight_score ?? rec.score);
    const highlightScore = Number.isFinite(rawScore)
      ? Number(clamp(rawScore, 0, 1).toFixed(4))
      : kind === "filler"
        ? 0.2
        : 0.65;
    const rawHook = Number(rec.hookScore ?? rec.hook_score);
    const hookScore = Number.isFinite(rawHook)
      ? Number(clamp(rawHook, 0, 1).toFixed(4))
      : kind === "hook"
        ? Math.max(0.75, highlightScore)
        : Number((highlightScore * 0.85).toFixed(4));
    const keepRecommended = typeof rec.keepRecommended === "boolean"
      ? rec.keepRecommended
      : typeof rec.keep_recommended === "boolean"
        ? rec.keep_recommended
        : kind !== "filler" && highlightScore >= 0.45;
    const tags = Array.isArray(rec.tags)
      ? [...new Set(rec.tags.map((tag) => String(tag || "").trim()).filter(Boolean))].slice(0, 8)
      : [];
    const speechText = String(rec.speechText ?? rec.speech_text ?? "").trim() || undefined;
    const overlappingTranscript = !speechText && (video.transcriptSegments || []).some(
      (t) => t.startSec < endSec && t.endSec > startSec && Boolean(t.text?.trim()),
    );
    const sceneCluster = String(rec.sceneCluster ?? rec.scene_cluster ?? "").trim().slice(0, 16) || undefined;
    const shotScale = normalizeShotScale(rec.shotScale ?? rec.shot_scale);
    const cameraMotion = normalizeCameraMotion(rec.cameraMotion ?? rec.camera_motion);
    const audioRole = normalizeAudioRole(
      rec.audioRole ?? rec.audio_role,
      kind,
      Boolean(speechText) || overlappingTranscript,
    );
    const suggestedTagText = String(rec.suggestedTagText ?? rec.suggested_tag_text ?? "")
      .trim()
      .slice(0, 12) || undefined;

    parsedSegments.push({
      videoId: video.videoId,
      startSec,
      endSec,
      kind,
      summary: segSummary,
      highlightScore,
      hookScore,
      keepRecommended,
      tags,
      audioRole,
      ...(speechText ? { speechText } : {}),
      ...(sceneCluster ? { sceneCluster } : {}),
      ...(shotScale ? { shotScale } : {}),
      ...(cameraMotion ? { cameraMotion } : {}),
      ...(suggestedTagText ? { suggestedTagText } : {}),
    });
  }

  parsedSegments.sort((a, b) => a.startSec - b.startSec || a.endSec - b.endSec);

  if (usable && parsedSegments.length === 0) {
    const combinedSpeech = (video.transcriptSegments || [])
      .map((seg) => String(seg.text || "").trim())
      .filter(Boolean)
      .join(" ")
      .trim();
    parsedSegments.push({
      videoId: video.videoId,
      startSec: 0,
      endSec: roundSec(durationSec),
      kind: combinedSpeech ? "dialogue" : "action",
      summary,
      highlightScore: usabilityScore,
      hookScore: Number((usabilityScore * 0.85).toFixed(4)),
      keepRecommended: true,
      tags: [],
      audioRole: combinedSpeech ? "highlight_speech" : "clean_ambient",
      ...(combinedSpeech ? { speechText: combinedSpeech } : {}),
    });
  }

  const segments: NaturalSegment[] = parsedSegments.map((seg, index) => ({
    segmentId: `${video.videoId}#seg-${index + 1}`,
    ...seg,
  }));

  return {
    schemaVersion: 1,
    videoId: video.videoId,
    title: video.title,
    durationSec: roundSec(durationSec),
    summary,
    sceneType,
    usabilityScore,
    overallMood,
    usable,
    ...(skipReason ? { skipReason } : {}),
    segments,
    silenceIntervals,
    ...(meta.model ? { model: meta.model } : {}),
    ...(meta.cacheKey ? { cacheKey: meta.cacheKey } : {}),
    fromCache: false,
    analyzedAt: meta.analyzedAt ?? Date.now(),
  };
}

function tryLoadMaterialCache(
  cacheFile: string,
  expectedCacheKey: string,
): MaterialUnderstanding | null {
  try {
    if (!fs.existsSync(cacheFile)) return null;
    const data = JSON.parse(fs.readFileSync(cacheFile, "utf8")) as MaterialUnderstanding;
    if (data && data.schemaVersion === 1 && data.cacheKey === expectedCacheKey) {
      return { ...data, fromCache: true };
    }
    return null;
  } catch {
    return null;
  }
}

export async function analyzeSingleMaterial(
  video: RoughCutSourceVideo,
  packaged: PackagedMedia,
  client: ModelStageClient,
  options: AnalyzeMaterialOptions = {},
): Promise<{
  understanding: MaterialUnderstanding;
  usage: NormalizedUsage;
  fromCache: boolean;
}> {
  throwIfAborted(options.signal);
  const cacheKey = buildMaterialAnalysisCacheKey({
    video,
    packaged,
    model: client.model,
  });
  const cacheFile = options.cacheDir
    ? path.join(options.cacheDir, `material-${cacheKey.slice(0, 20)}.json`)
    : null;

  if (cacheFile) {
    const cached = tryLoadMaterialCache(cacheFile, cacheKey);
    if (cached) {
      return { understanding: cached, usage: zeroUsage(), fromCache: true };
    }
  }

  const prompt = buildMaterialAnalysisPrompt(video, packaged, {
    goalHint: options.goalHint,
  });
  const response = await client.completeJson<Record<string, unknown>>({
    model: client.model,
    systemText: prompt.systemText,
    parts: prompt.parts,
    temperature: options.temperature ?? 0.2,
    maxTokens: options.maxTokens ?? 2560,
    responseFormat: { type: "json_object" },
    ...(client.capabilities.supportsThinkingControl
      ? { enableThinking: options.enableThinking ?? false }
      : {}),
    ...(options.timeoutMs != null ? { timeoutMs: options.timeoutMs } : {}),
    ...(options.seed != null ? { seed: options.seed } : {}),
    ...(options.signal ? { signal: options.signal } : {}),
  });

  const rawPayload = response.parsed ?? extractJsonFallback(response.rawText);
  const understanding = parseMaterialUnderstandingResponse(
    rawPayload,
    video,
    packaged.silenceIntervals,
    {
      model: response.model || client.model,
      cacheKey,
    },
  );

  if (cacheFile) {
    fs.mkdirSync(path.dirname(cacheFile), { recursive: true });
    fs.writeFileSync(cacheFile, JSON.stringify(understanding, null, 2), "utf8");
  }

  const usage = zeroUsage();
  addUsage(usage, response.usage);
  return { understanding, usage, fromCache: false };
}

export async function analyzeMaterialsBatch(
  videos: RoughCutSourceVideo[],
  packagedByVideoId: Map<string, PackagedMedia>,
  client: ModelStageClient,
  options: AnalyzeMaterialsBatchOptions = {},
): Promise<{
  materials: MaterialUnderstanding[];
  usage: NormalizedUsage;
  cacheHits: number;
  durationMs: number;
}> {
  throwIfAborted(options.signal);
  const startedAt = Date.now();
  const total = videos.length;
  if (total === 0) {
    return { materials: [], usage: zeroUsage(), cacheHits: 0, durationMs: 0 };
  }

  const concurrency = Math.max(
    1,
    Math.min(
      total,
      Math.round(options.concurrency ?? client.capabilities.recommendedConcurrency ?? 8),
    ),
  );
  const results = new Array<MaterialUnderstanding>(total);
  const totalUsage = zeroUsage();
  let cacheHits = 0;
  let completed = 0;
  let nextIndex = 0;

  async function worker(): Promise<void> {
    while (true) {
      throwIfAborted(options.signal);
      const index = nextIndex;
      if (index >= total) return;
      nextIndex += 1;

      const video = videos[index];
      const packaged = packagedByVideoId.get(video.videoId);
      if (!packaged) {
        throw new Error(`Missing packaged media for videoId=${video.videoId}`);
      }
      const res = await analyzeSingleMaterial(video, packaged, client, options);
      results[index] = res.understanding;
      addUsage(totalUsage, res.usage);
      if (res.fromCache) cacheHits += 1;
      completed += 1;
      options.onProgress?.({
        completed,
        total,
        videoId: video.videoId,
        fromCache: res.fromCache,
      });
    }
  }

  await Promise.all(Array.from({ length: concurrency }, () => worker()));

  return {
    materials: results,
    usage: totalUsage,
    cacheHits:
      cacheHits,
    durationMs: Date.now() - startedAt,
  };
}
