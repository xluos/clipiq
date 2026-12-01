import { createHash } from "node:crypto";
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { createReadStream } from "node:fs";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import type {
  AudioClip,
  CaptionCue,
  ColorLutConfig,
  EditPlan,
  EditTransition,
  OverlayItem,
  VideoClip,
} from "../../src/types";
import {
  captionCueFromEvidenceSegment,
  captionEventSummaries,
  deriveCaptionHighlights,
} from "./caption-highlights";
import { getOverlayTemplate } from "./overlay-templates";
import {
  canonicalRenderAttestationJson,
  digestFfprobeMediaIdentity,
  type RenderAttestationRequestPayload,
  type RenderConfigurationIdentity,
  type RenderPlanIdentity,
  type RenderSourceIdentity,
} from "./render-identity-helpers";

const US_PER_SECOND = 1_000_000;
export const PROXY_RENDERER_ID = "clipiq-proxy-renderer" as const;
export const PROXY_RENDERER_VERSION = 12;
export const PROXY_RENDER_PREFLIGHT_SCHEMA =
  "clipiq.proxy-render-preflight/v1" as const;
export const DEFAULT_ASPECT_RATIO_TOLERANCE = 0.03;
export const DEFAULT_SEGMENT_CONCURRENCY = 3;

export type ProxySubtitleMode = "external" | "burn" | "none";

export type ProxyVideoEncoder =
  | "libx264"
  | "h264_nvenc"
  | "h264_qsv"
  | "h264_amf"
  | "h264_videotoolbox";

export type ResolvedVideoEncoder = {
  codec: ProxyVideoEncoder;
  isHardware: boolean;
  encoderArgs: string[];
};

export type ProxySegmentRenderOptions = {
  sourceWidth?: number;
  sourceHeight?: number;
  aspectRatioTolerance?: number;
  videoEncoder?: ResolvedVideoEncoder;
};

export type ProxyVideoSpec = {
  width: number;
  height: number;
  fps: number;
  videoCodec: "libx264";
  audioCodec: "aac";
  audioSampleRate: 48_000;
};

export type ProxyRenderManifest = {
  version: 1;
  planId: string;
  planVersion: number;
  planDigest: string;
  renderDigest: string;
  rendererId?: typeof PROXY_RENDERER_ID;
  renderConfigurationSha256?: string;
  renderSourceIdentities?: RenderSourceIdentity[];
  evidenceBundleDigest?: string;
  mediaContentBindings?: Record<string, string>;
  mediaContentDigest?: string;
  outputPath: string;
  outputSha256: string;
  outputBytes: number;
  captionsPath?: string;
  durationUs: number;
  width: number;
  height: number;
  fps: number;
  subtitleMode: ProxySubtitleMode;
  quality: "proxy" | "final";
  rendererVersion: number;
  cacheHits: number;
  renderedSegments: number;
  warnings?: string[];
  createdAt: number;
};

export type ProxyProgress = {
  progress: number;
  stage: string;
  message?: string;
};

export type ProxyRendererOptions = {
  ffmpegPath: string;
  ffprobePath?: string | null;
  outputRoot: string;
  cacheRoot: string;
  quality?: "proxy" | "final";
  subtitleMode?: ProxySubtitleMode;
  /**
   * Maximum number of segment transcodes run in parallel. Defaults to 3.
   */
  concurrency?: number;
  /**
   * When true (and not in attestedPreflight mode), skips the extra full-timeline
   * loudnorm finalize pass for faster preview renders.
   */
  fastPreview?: boolean;
  /**
   * Controls hardware H.264 encoder auto-detection. Defaults to "auto".
   */
  hardwareAcceleration?: "auto" | "none";
  signal?: AbortSignal;
  onProgress?: (progress: ProxyProgress) => void;
  registerChild?: (child: { kill: (signal?: string) => void }) => void;
  now?: () => number;
  /**
   * Supplying a preflight opts into attested mode. The renderer re-measures
   * every source before invoking FFmpeg and refuses any plan, configuration,
   * source, or FFprobe identity drift.
   */
  attestedPreflight?: ProxyRenderPreflightIdentity;
};

export type ProxyRenderConfiguration = {
  readonly quality: "proxy" | "final";
  readonly width: number;
  readonly height: number;
  readonly fps: number;
  readonly subtitleMode: ProxySubtitleMode;
  readonly rendererVersion: number;
};

export type ProxyRenderAssetIdentity = {
  readonly assetId: "color-lut";
  readonly sourcePath: string;
  readonly sha256: string;
  readonly bytes: number;
};

export type ProxyRenderPreflightIdentity = {
  readonly schemaVersion: typeof PROXY_RENDER_PREFLIGHT_SCHEMA;
  readonly plan: Readonly<RenderPlanIdentity>;
  readonly render: Readonly<RenderConfigurationIdentity>;
  readonly configuration: ProxyRenderConfiguration;
  readonly sources: readonly Readonly<RenderSourceIdentity>[];
  readonly sourceBindings: Readonly<Record<string, string>>;
  readonly assets: readonly ProxyRenderAssetIdentity[];
};

export type ProxyRenderPreflightOptions = {
  ffprobePath: string;
  quality?: "proxy" | "final";
  subtitleMode?: ProxySubtitleMode;
  /**
   * Additional frozen case sources which must be attested even when the
   * Planner legitimately excludes them from the compiled timeline.
   */
  requiredSourceBindings?: Readonly<Record<string, string>>;
  signal?: AbortSignal;
  registerChild?: (child: { kill: (signal?: string) => void }) => void;
};

type ProcessResult = {
  stdout: string;
  stderr: string;
};

type TransitionBoundary = {
  type: EditTransition["type"];
  durationUs: number;
};

function abortError(): Error {
  const error = new Error("代理预览渲染已取消");
  error.name = "AbortError";
  return error;
}

function ensureNotAborted(signal?: AbortSignal): void {
  if (signal?.aborted) throw abortError();
}

function even(value: number): number {
  const rounded = Math.max(2, Math.round(value));
  return rounded % 2 === 0 ? rounded : rounded - 1;
}

export function proxyVideoSpecForCanvas(canvas: EditPlan["canvas"]): ProxyVideoSpec {
  const canvasWidth = Math.max(1, Number(canvas.width) || 1);
  const canvasHeight = Math.max(1, Number(canvas.height) || 1);
  const landscape = canvasWidth >= canvasHeight;
  const maxWidth = landscape ? 1280 : 720;
  const maxHeight = landscape ? 720 : 1280;
  const scale = Math.min(maxWidth / canvasWidth, maxHeight / canvasHeight);
  return {
    width: even(canvasWidth * scale),
    height: even(canvasHeight * scale),
    fps: Math.max(1, Math.min(60, Math.round(Number(canvas.fps) || 30))),
    videoCodec: "libx264",
    audioCodec: "aac",
    audioSampleRate: 48_000,
  };
}

export function finalVideoSpecForCanvas(canvas: EditPlan["canvas"]): ProxyVideoSpec {
  const canvasWidth = Math.max(2, Number(canvas.width) || 1920);
  const canvasHeight = Math.max(2, Number(canvas.height) || 1080);
  const scale = Math.min(1, 3840 / canvasWidth, 3840 / canvasHeight);
  return {
    width: even(canvasWidth * scale),
    height: even(canvasHeight * scale),
    fps: Math.max(1, Math.min(60, Math.round(Number(canvas.fps) || 30))),
    videoCodec: "libx264",
    audioCodec: "aac",
    audioSampleRate: 48_000,
  };
}

function secondsFromUs(value: number): string {
  return (value / US_PER_SECOND).toFixed(6);
}

function atempoFilters(speed: number): string[] {
  const filters: string[] = [];
  let remaining = speed;
  while (remaining > 2) {
    filters.push("atempo=2");
    remaining /= 2;
  }
  while (remaining < 0.5) {
    filters.push("atempo=0.5");
    remaining /= 0.5;
  }
  filters.push(`atempo=${remaining.toFixed(6)}`);
  return filters;
}

function clipDurationUs(clip: VideoClip): number {
  return Math.round((clip.sourceOutUs - clip.sourceInUs) / clip.speed);
}

function videoTrack(plan: EditPlan): VideoClip[] {
  const track = plan.tracks.find((item) => item.kind === "video" && item.role !== "broll");
  return track?.kind === "video" ? track.items : [];
}

function brollTrack(plan: EditPlan): VideoClip[] {
  return plan.tracks
    .filter((item) => item.kind === "video" && item.role === "broll")
    .flatMap((item) => item.kind === "video" ? item.items : [])
    .filter((clip) => clip.sourceOutUs > clip.sourceInUs)
    .sort((a, b) => a.timelineInUs - b.timelineInUs || a.id.localeCompare(b.id));
}

function allVideoClips(plan: EditPlan): VideoClip[] {
  return [...videoTrack(plan), ...brollTrack(plan)];
}

function audioTrack(plan: EditPlan): AudioClip[] {
  return plan.tracks
    .filter((item) => item.kind === "audio")
    .flatMap((item) => item.kind === "audio" ? item.items : []);
}

function explicitCaptions(plan: EditPlan): CaptionCue[] {
  return plan.tracks
    .filter((item) => item.kind === "caption")
    .flatMap((item) => item.kind === "caption" ? item.items : []);
}

function overlayTrack(plan: EditPlan): OverlayItem[] {
  return plan.tracks
    .filter((item) => item.kind === "overlay")
    .flatMap((item) => item.kind === "overlay" ? item.items : []);
}

export function collectProxyWarnings(plan: EditPlan): string[] {
  const warnings: string[] = [];
  const unsupportedTts = audioTrack(plan)
    .filter((clip) => clip.kind === "voiceover" && clip.ttsText && !clip.sourcePath);
  if (unsupportedTts.length > 0) {
    warnings.push(`有 ${unsupportedTts.length} 段旁白尚未合成，代理预览已跳过。`);
  }
  const unsupportedOverlays = overlayTrack(plan)
    .filter((item) => !getOverlayTemplate(item.resourceKey));
  if (unsupportedOverlays.length > 0) {
    warnings.push(`有 ${unsupportedOverlays.length} 个自定义贴图或未知模板无法烧录，代理预览已跳过。`);
  }
  return warnings;
}

export function collectProxyOverlays(plan: EditPlan): OverlayItem[] {
  return overlayTrack(plan)
    .filter((item) =>
      Boolean(getOverlayTemplate(item.resourceKey))
      && item.endUs > item.startUs)
    .sort((left, right) =>
      left.startUs - right.startUs || left.id.localeCompare(right.id));
}

export function collectProxyCaptions(plan: EditPlan): CaptionCue[] {
  const explicit = explicitCaptions(plan);
  if (explicit.length > 0) {
    const clipById = new Map(videoTrack(plan).map((clip) => [clip.id, clip]));
    return explicit
      .filter((cue) => cue.text.trim() && cue.endUs > cue.startUs)
      .map((cue) => {
        if (cue.highlights?.length || !cue.sourceClipId) return cue;
        const clip = clipById.get(cue.sourceClipId);
        if (!clip) return cue;
        const highlights = deriveCaptionHighlights(
          cue,
          captionEventSummaries(clip),
        );
        return highlights.length > 0 ? { ...cue, highlights } : cue;
      })
      .sort((a, b) => a.startUs - b.startUs || a.id.localeCompare(b.id));
  }

  const generated: CaptionCue[] = [];
  for (const clip of videoTrack(plan)) {
    for (const [index, segment] of (clip.evidence?.subtitleSegments || []).entries()) {
      const cue = captionCueFromEvidenceSegment(clip, segment, index);
      if (cue) generated.push(cue);
    }
  }
  return generated.sort((a, b) => a.startUs - b.startUs || a.id.localeCompare(b.id));
}

function srtTimestamp(timeUs: number): string {
  const totalMs = Math.max(0, Math.round(timeUs / 1_000));
  const hours = Math.floor(totalMs / 3_600_000);
  const minutes = Math.floor((totalMs % 3_600_000) / 60_000);
  const seconds = Math.floor((totalMs % 60_000) / 1_000);
  const millis = totalMs % 1_000;
  return `${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")},${String(millis).padStart(3, "0")}`;
}

export function serializeSrt(cues: CaptionCue[]): string {
  return cues.map((cue, index) => [
    String(index + 1),
    `${srtTimestamp(cue.startUs)} --> ${srtTimestamp(cue.endUs)}`,
    cue.text.replace(/\r?\n/g, " "),
    "",
  ].join("\n")).join("\n");
}

function assTimestamp(timeUs: number): string {
  const totalCentiseconds = Math.max(0, Math.round(timeUs / 10_000));
  const hours = Math.floor(totalCentiseconds / 360_000);
  const minutes = Math.floor((totalCentiseconds % 360_000) / 6_000);
  const seconds = Math.floor((totalCentiseconds % 6_000) / 100);
  const centiseconds = totalCentiseconds % 100;
  return `${hours}:${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}.${String(centiseconds).padStart(2, "0")}`;
}

function escapeAssText(value: string): string {
  return value
    .replace(/\\/g, "\\\\")
    .replace(/\{/g, "\\{")
    .replace(/\}/g, "\\}")
    .replace(/\r?\n/g, "\\N");
}

function highlightedAssText(cue: CaptionCue): string {
  const highlights = [...(cue.highlights || [])]
    .filter((highlight) =>
      highlight.startOffset >= 0
      && highlight.endOffset > highlight.startOffset
      && highlight.endOffset <= cue.text.length)
    .sort((left, right) => left.startOffset - right.startOffset);
  if (highlights.length === 0) return escapeAssText(cue.text);
  const parts: string[] = [];
  let cursor = 0;
  for (const highlight of highlights) {
    if (highlight.startOffset < cursor) continue;
    parts.push(escapeAssText(cue.text.slice(cursor, highlight.startOffset)));
    parts.push(
      "{\\c&H00E5464F&\\b1}",
      escapeAssText(cue.text.slice(highlight.startOffset, highlight.endOffset)),
      "{\\r}",
    );
    cursor = highlight.endOffset;
  }
  parts.push(escapeAssText(cue.text.slice(cursor)));
  return parts.join("");
}

function assOverlayStyleName(resourceKey: string): string {
  return `Overlay_${resourceKey.replace(/[^A-Za-z0-9]+/g, "_")}`;
}

function assAlpha(opacity: number): string {
  return Math.round((1 - Math.max(0, Math.min(1, opacity))) * 255)
    .toString(16)
    .padStart(2, "0")
    .toUpperCase();
}

function overlayAssOverride(
  item: OverlayItem,
  spec: Pick<ProxyVideoSpec, "width" | "height">,
): string {
  const x = Math.round(item.transform.x * spec.width);
  const y = Math.round(item.transform.y * spec.height);
  const targetScaleX = Math.max(1, Math.round(item.transform.scaleX * 100));
  const targetScaleY = Math.max(1, Math.round(item.transform.scaleY * 100));
  const durationMs = Math.max(1, Math.round((item.endUs - item.startUs) / 1_000));
  const fadeInMs = item.animation?.in === "fade" ? Math.min(180, durationMs / 3) : 0;
  const fadeOutMs = item.animation?.out === "fade" ? Math.min(160, durationMs / 3) : 0;
  const overrides = [
    `\\pos(${x},${y})`,
    `\\frz${Number(item.transform.rotationDeg.toFixed(2))}`,
    `\\alpha&H${assAlpha(item.transform.opacity)}&`,
  ];
  if (item.animation?.in === "pop") {
    overrides.push(
      `\\fscx${Math.max(1, Math.round(targetScaleX * 0.72))}`,
      `\\fscy${Math.max(1, Math.round(targetScaleY * 0.72))}`,
      `\\t(0,180,\\fscx${targetScaleX}\\fscy${targetScaleY})`,
    );
  } else {
    overrides.push(`\\fscx${targetScaleX}`, `\\fscy${targetScaleY}`);
  }
  if (fadeInMs > 0 || fadeOutMs > 0) {
    overrides.push(`\\fad(${Math.round(fadeInMs)},${Math.round(fadeOutMs)})`);
  }
  return overrides.join("");
}

export function serializeAss(
  cues: CaptionCue[],
  spec: Pick<ProxyVideoSpec, "width" | "height">,
  overlays: OverlayItem[] = [],
): string {
  const fontSize = Math.max(28, Math.round(spec.height * 0.034));
  const marginV = Math.max(32, Math.round(spec.height * 0.045));
  const templates = [...new Map(
    overlays.flatMap((overlay) => {
      const template = getOverlayTemplate(overlay.resourceKey);
      return template ? [[template.key, template] as const] : [];
    }),
  ).values()];
  return [
    "[Script Info]",
    "ScriptType: v4.00+",
    `PlayResX: ${spec.width}`,
    `PlayResY: ${spec.height}`,
    "WrapStyle: 2",
    "ScaledBorderAndShadow: yes",
    "",
    "[V4+ Styles]",
    "Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding",
    `Style: Default,PingFang SC,${fontSize},&H00FFFFFF,&H00FFFFFF,&H80000000,&H00000000,0,0,0,0,100,100,0,0,1,1,0,2,36,36,${marginV},1`,
    ...templates.map((template) => {
      const templateFontSize = Math.max(
        20,
        Math.round(spec.height * (template.ass.fontSizeRatio || 0.04)),
      );
      const outline = Math.max(1, Math.round(
        spec.height * template.ass.outlineRatio,
      ));
      return [
        `Style: ${assOverlayStyleName(template.key)}`,
        "PingFang SC",
        templateFontSize,
        template.ass.primaryColor,
        template.ass.primaryColor,
        template.ass.outlineColor,
        template.ass.backColor,
        template.ass.bold ? -1 : 0,
        0,
        0,
        0,
        100,
        100,
        0,
        0,
        template.ass.borderStyle,
        outline,
        0,
        template.ass.alignment,
        0,
        0,
        0,
        1,
      ].join(",");
    }),
    "",
    "[Events]",
    "Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text",
    ...cues.map((cue) =>
      `Dialogue: 0,${assTimestamp(cue.startUs)},${assTimestamp(cue.endUs)},Default,,0,0,0,,${highlightedAssText(cue)}`),
    ...overlays.flatMap((overlay) => {
      const template = getOverlayTemplate(overlay.resourceKey);
      if (!template) return [];
      const content = template.ass.drawing
        ? `{${overlayAssOverride(overlay, spec)}\\p1}${template.ass.drawing}{\\p0}`
        : `{${overlayAssOverride(overlay, spec)}}${escapeAssText(overlay.text || "")}`;
      return [
        `Dialogue: 1,${assTimestamp(overlay.startUs)},${assTimestamp(overlay.endUs)},${assOverlayStyleName(template.key)},,0,0,0,,${content}`,
      ];
    }),
    "",
  ].join("\n");
}

function cropFilter(clip: VideoClip): string | null {
  const crop = clip.crop;
  if (!crop) return null;
  if (
    !Number.isFinite(crop.x)
    || !Number.isFinite(crop.y)
    || !Number.isFinite(crop.width)
    || !Number.isFinite(crop.height)
    || crop.width <= 0
    || crop.height <= 0
  ) {
    throw new Error(`片段 ${clip.id} 的裁切参数无效`);
  }
  return `crop=${Math.round(crop.width)}:${Math.round(crop.height)}:${Math.round(crop.x)}:${Math.round(crop.y)}`;
}

export function aspectRatioMatchesCanvas(
  sourceWidth: number | undefined,
  sourceHeight: number | undefined,
  targetWidth: number,
  targetHeight: number,
  tolerance = DEFAULT_ASPECT_RATIO_TOLERANCE,
): boolean {
  if (
    !Number.isFinite(sourceWidth)
    || !Number.isFinite(sourceHeight)
    || (sourceWidth as number) <= 0
    || (sourceHeight as number) <= 0
    || !Number.isFinite(targetWidth)
    || !Number.isFinite(targetHeight)
    || targetWidth <= 0
    || targetHeight <= 0
  ) {
    return false;
  }
  const sourceAspect = (sourceWidth as number) / (sourceHeight as number);
  const targetAspect = targetWidth / targetHeight;
  return Math.abs(sourceAspect / targetAspect - 1) <= tolerance;
}

export function candidateHardwareEncodersForPlatform(
  platform: NodeJS.Platform = process.platform,
): ProxyVideoEncoder[] {
  if (platform === "darwin") return ["h264_videotoolbox"];
  if (platform === "win32") return ["h264_nvenc", "h264_qsv", "h264_amf"];
  if (platform === "linux") return ["h264_nvenc", "h264_qsv"];
  return [];
}

export function videoEncoderArgsForCodec(
  codec: ProxyVideoEncoder,
  quality: "proxy" | "final" = "proxy",
): string[] {
  switch (codec) {
    case "h264_nvenc":
      return [
        "-c:v", "h264_nvenc",
        "-preset", "fast",
        "-cq", quality === "final" ? "20" : "26",
      ];
    case "h264_qsv":
      return [
        "-c:v", "h264_qsv",
        "-preset", "veryfast",
        "-global_quality", quality === "final" ? "21" : "27",
      ];
    case "h264_amf":
      return [
        "-c:v", "h264_amf",
        "-quality", "speed",
        "-rc", "cqp",
        "-qp_i", quality === "final" ? "20" : "26",
        "-qp_p", quality === "final" ? "20" : "26",
      ];
    case "h264_videotoolbox":
      return [
        "-c:v", "h264_videotoolbox",
        "-q:v", quality === "final" ? "70" : "58",
      ];
    case "libx264":
    default:
      return [
        "-c:v", "libx264",
        "-preset", "veryfast",
        "-crf", quality === "final" ? "22" : "28",
      ];
  }
}

export function softwareVideoEncoder(
  quality: "proxy" | "final" = "proxy",
): ResolvedVideoEncoder {
  return {
    codec: "libx264",
    isHardware: false,
    encoderArgs: videoEncoderArgsForCodec("libx264", quality),
  };
}

function defaultVideoEncoderArgs(
  spec: ProxyVideoSpec,
  videoEncoder?: ResolvedVideoEncoder,
): string[] {
  if (videoEncoder) return videoEncoder.encoderArgs;
  return [
    "-c:v", spec.videoCodec,
    "-preset", "veryfast",
    "-crf", "28",
  ];
}

export function buildProxySegmentArgs(
  clip: VideoClip,
  outputPath: string,
  spec: ProxyVideoSpec,
  hasAudio: boolean,
  lut?: ColorLutConfig,
  segmentOptions?: ProxySegmentRenderOptions,
): string[] {
  const durationUs = clipDurationUs(clip);
  if (durationUs <= 0) throw new Error(`片段 ${clip.id} 的时长无效`);
  const punchScale =
    clip.transform &&
    Number.isFinite(clip.transform.scaleX) &&
    clip.transform.scaleX > 1.01
      ? Math.min(2.0, clip.transform.scaleX)
      : null;
  const punchCropFilter = punchScale
    ? `crop=trunc(iw/${punchScale.toFixed(4)}/2)*2:trunc(ih/${punchScale.toFixed(4)}/2)*2:(iw-ow)/2:(ih-oh)/2`
    : null;
  const preparedVideoFilters = [
    cropFilter(clip),
    punchCropFilter,
    "setpts=(PTS-STARTPTS)/" + clip.speed.toFixed(6),
    lut ? `lut3d=file='${escapeSubtitleFilterPath(lut.sourcePath)}'` : null,
  ].filter(Boolean);
  const effectiveSourceWidth = clip.crop ? clip.crop.width : segmentOptions?.sourceWidth;
  const effectiveSourceHeight = clip.crop ? clip.crop.height : segmentOptions?.sourceHeight;
  const matchesCanvasAspect = aspectRatioMatchesCanvas(
    effectiveSourceWidth,
    effectiveSourceHeight,
    spec.width,
    spec.height,
    segmentOptions?.aspectRatioTolerance,
  );
  let videoFilter: string;
  if (matchesCanvasAspect) {
    const directFilters = [
      ...preparedVideoFilters,
      `scale=${spec.width}:${spec.height}`,
      `fps=${spec.fps}`,
      "setsar=1",
      "format=yuv420p",
    ];
    videoFilter = `[0:v:0]${directFilters.join(",")}[v]`;
  } else {
    const fitScale = `min(${spec.width}/iw\\,${spec.height}/ih)`;
    const foregroundFilters = [
      `scale=trunc(iw*${fitScale}/2)*2:trunc(ih*${fitScale}/2)*2`,
      "setsar=1",
      "format=yuv420p",
    ];
    videoFilter = [
      `[0:v:0]${preparedVideoFilters.join(",")},split=2[bgsrc][fgsrc]`,
      `[bgsrc]scale=${spec.width}:${spec.height}:force_original_aspect_ratio=increase,crop=${spec.width}:${spec.height},gblur=sigma=28:steps=2,format=yuv420p[bg]`,
      `[fgsrc]${foregroundFilters.join(",")}[fg]`,
      `[bg][fg]overlay=(W-w)/2:(H-h)/2:shortest=1,fps=${spec.fps},setsar=1,format=yuv420p[v]`,
    ].join(";");
  }
  const audioFilters = hasAudio
    ? [
      `atrim=duration=${secondsFromUs(clip.sourceOutUs - clip.sourceInUs)}`,
      "asetpts=PTS-STARTPTS",
      ...atempoFilters(clip.speed),
      `volume=${Math.max(0, clip.volume).toFixed(6)}`,
      "aresample=48000",
    ]
    : [
      `atrim=duration=${secondsFromUs(durationUs)}`,
      "asetpts=PTS-STARTPTS",
    ];
  const audioInputIndex = hasAudio ? 0 : 1;

  return [
    "-y",
    "-ss", secondsFromUs(clip.sourceInUs),
    "-t", secondsFromUs(clip.sourceOutUs - clip.sourceInUs),
    "-i", clip.sourcePath,
    ...(hasAudio ? [] : [
      "-f", "lavfi",
      "-t", secondsFromUs(durationUs),
      "-i", "anullsrc=channel_layout=stereo:sample_rate=48000",
    ]),
    "-filter_complex",
    `${videoFilter};[${audioInputIndex}:a:0]${audioFilters.join(",")}[a]`,
    "-map", "[v]",
    "-map", "[a]",
    "-map_metadata", "-1",
    ...defaultVideoEncoderArgs(spec, segmentOptions?.videoEncoder),
    "-c:a", spec.audioCodec,
    "-b:a", "128k",
    "-ar", String(spec.audioSampleRate),
    "-ac", "2",
    "-movflags", "+faststart",
    "-shortest",
    "-t", secondsFromUs(durationUs),
    "-progress", "pipe:2",
    "-nostats",
    outputPath,
  ];
}

export function buildProxyFinalizeArgs(
  inputPath: string,
  outputPath: string,
  spec: ProxyVideoSpec,
): string[] {
  return [
    "-y",
    "-i", inputPath,
    "-map", "0:v:0",
    "-map", "0:a:0",
    "-c:v", "copy",
    "-af", "loudnorm=I=-16:TP=-1.5:LRA=11",
    "-c:a", spec.audioCodec,
    "-b:a", "160k",
    "-ar", String(spec.audioSampleRate),
    "-ac", "2",
    "-movflags", "+faststart",
    "-progress", "pipe:2",
    "-nostats",
    outputPath,
  ];
}

function transitionForBoundary(
  transitions: EditTransition[],
  left: VideoClip,
  right: VideoClip,
): TransitionBoundary {
  const transition = transitions.find((item) =>
    item.fromClipId === left.id && item.toClipId === right.id);
  return transition
    ? { type: transition.type, durationUs: transition.durationUs }
    : { type: "cut", durationUs: 0 };
}

export function buildProxyAssemblyArgs(
  segmentPaths: string[],
  clips: VideoClip[],
  transitions: EditTransition[],
  outputPath: string,
  spec: ProxyVideoSpec,
  videoEncoder?: ResolvedVideoEncoder,
): string[] | null {
  if (segmentPaths.length !== clips.length || segmentPaths.length === 0) {
    throw new Error("代理片段与 EditPlan 视频轨数量不一致");
  }
  if (segmentPaths.length === 1) return null;
  const boundaries = clips.slice(1).map((clip, index) =>
    transitionForBoundary(transitions, clips[index], clip));
  if (clips[0].timelineInUs !== 0) {
    throw new Error("代理预览要求视频轨道从 0 开始");
  }
  boundaries.forEach((boundary, index) => {
    const left = clips[index];
    const right = clips[index + 1];
    const overlapUs = boundary.type === "cut" ? 0 : boundary.durationUs;
    const expectedTimelineInUs = left.timelineInUs + clipDurationUs(left) - overlapUs;
    if (right.timelineInUs !== expectedTimelineInUs) {
      throw new Error(`转场 ${index + 1} 与视频轨时间不一致`);
    }
    if (
      boundary.type !== "cut"
      && boundary.durationUs * 2 > Math.min(clipDurationUs(left), clipDurationUs(right))
    ) {
      throw new Error(`转场 ${index + 1} 时长超过相邻片段的一半`);
    }
  });
  if (boundaries.every((item) => item.type === "cut" || item.durationUs === 0)) {
    return null;
  }

  const inputs = segmentPaths.flatMap((segmentPath) => ["-i", segmentPath]);
  const filters: string[] = [];
  for (let index = 0; index < segmentPaths.length; index++) {
    filters.push(`[${index}:v]settb=AVTB,setpts=PTS-STARTPTS[v${index}]`);
    filters.push(`[${index}:a]asetpts=PTS-STARTPTS[a${index}]`);
  }
  let videoLabel = "v0";
  let audioLabel = "a0";
  let accumulatedUs = clipDurationUs(clips[0]);

  for (let index = 1; index < clips.length; index++) {
    const boundary = boundaries[index - 1];
    const nextVideo = `vx${index}`;
    const nextAudio = `ax${index}`;
    const durationUs = Math.max(0, boundary.durationUs);
    if (boundary.type === "cut" || durationUs === 0) {
      filters.push(`[${videoLabel}][v${index}]concat=n=2:v=1:a=0[${nextVideo}]`);
      filters.push(`[${audioLabel}][a${index}]concat=n=2:v=0:a=1[${nextAudio}]`);
      accumulatedUs += clipDurationUs(clips[index]);
    } else {
      const transitionName = boundary.type === "slide"
        ? "slideleft"
        : boundary.type === "whip_pan"
          ? "smoothleft"
          : boundary.type === "flash_white"
            ? "fadewhite"
            : boundary.type === "zoom_in"
              ? "circleopen"
              : boundary.type === "glitch"
                ? "pixelize"
                : boundary.type === "fade"
                  ? "fadeblack"
                  : "fade";
      const offsetUs = Math.max(0, accumulatedUs - durationUs);
      filters.push(
        `[${videoLabel}][v${index}]xfade=transition=${transitionName}:duration=${secondsFromUs(durationUs)}:offset=${secondsFromUs(offsetUs)}[${nextVideo}]`,
      );
      filters.push(
        `[${audioLabel}][a${index}]acrossfade=d=${secondsFromUs(durationUs)}[${nextAudio}]`,
      );
      accumulatedUs += clipDurationUs(clips[index]) - durationUs;
    }
    videoLabel = nextVideo;
    audioLabel = nextAudio;
  }

  return [
    "-y",
    ...inputs,
    "-filter_complex", filters.join(";"),
    "-map", `[${videoLabel}]`,
    "-map", `[${audioLabel}]`,
    "-t", secondsFromUs(accumulatedUs),
    ...defaultVideoEncoderArgs(spec, videoEncoder),
    "-c:a", spec.audioCodec,
    "-b:a", "128k",
    "-ar", String(spec.audioSampleRate),
    "-ac", "2",
    "-movflags", "+faststart",
    "-progress", "pipe:2",
    "-nostats",
    outputPath,
  ];
}

function escapedConcatPath(filePath: string): string {
  return filePath.replace(/'/g, "'\\''");
}

function escapeSubtitleFilterPath(filePath: string): string {
  return filePath
    .replace(/\\/g, "\\\\")
    .replace(/:/g, "\\:")
    .replace(/'/g, "\\'")
    .replace(/,/g, "\\,")
    .replace(/\[/g, "\\[")
    .replace(/\]/g, "\\]");
}

export function buildAudioMixArgs(
  basePath: string,
  clips: AudioClip[],
  outputPath: string,
): string[] {
  const usable = clips.filter((clip) => clip.sourcePath);
  const voiceovers = usable.filter((clip) => clip.kind === "voiceover");
  const inputs = usable.flatMap((clip) => ["-i", clip.sourcePath as string]);
  const filters: string[] = ["[0:a]asetpts=PTS-STARTPTS[basea]"];
  const labels = ["[basea]"];

  usable.forEach((clip, index) => {
    const inputIndex = index + 1;
    const durationUs = Math.max(0, clip.sourceOutUs - clip.sourceInUs);
    const delayMs = Math.max(0, Math.round(clip.timelineInUs / 1_000));
    const chain = [
      `atrim=start=${secondsFromUs(clip.sourceInUs)}:duration=${secondsFromUs(durationUs)}`,
      "asetpts=PTS-STARTPTS",
      `volume=${Math.max(0, clip.volume).toFixed(6)}`,
    ];
    if (clip.fadeInUs && clip.fadeInUs > 0) {
      chain.push(`afade=t=in:st=0:d=${secondsFromUs(clip.fadeInUs)}`);
    }
    if (clip.fadeOutUs && clip.fadeOutUs > 0 && durationUs > clip.fadeOutUs) {
      chain.push(
        `afade=t=out:st=${secondsFromUs(durationUs - clip.fadeOutUs)}:d=${secondsFromUs(clip.fadeOutUs)}`,
      );
    }
    chain.push(`adelay=${delayMs}|${delayMs}`);
    if (clip.kind === "music" && clip.ducking?.enabled) {
      const duckWindows = [
        ...voiceovers.map((voiceover) => ({
          startUs: voiceover.timelineInUs,
          endUs: voiceover.timelineInUs + Math.max(0, voiceover.sourceOutUs - voiceover.sourceInUs),
        })),
        ...(clip.ducking.duckWindowsUs || []),
      ];
      for (const win of duckWindows) {
        const startSec = secondsFromUs(win.startUs);
        const endSec = secondsFromUs(win.endUs);
        chain.push(
          `volume=${Math.max(0, clip.ducking.targetVolume).toFixed(6)}:enable='between(t,${startSec},${endSec})'`,
        );
      }
    }
    const label = `extra${index}`;
    filters.push(`[${inputIndex}:a]${chain.join(",")}[${label}]`);
    labels.push(`[${label}]`);
  });
  filters.push(`${labels.join("")}amix=inputs=${labels.length}:duration=first:dropout_transition=0[mix]`);

  return [
    "-y",
    "-i", basePath,
    ...inputs,
    "-filter_complex", filters.join(";"),
    "-map", "0:v:0",
    "-map", "[mix]",
    "-c:v", "copy",
    "-c:a", "aac",
    "-b:a", "160k",
    "-movflags", "+faststart",
    "-progress", "pipe:2",
    "-nostats",
    outputPath,
  ];
}

function buildBurnSubtitleArgs(
  inputPath: string,
  captionsPath: string,
  outputPath: string,
  spec: ProxyVideoSpec,
  videoEncoder?: ResolvedVideoEncoder,
): string[] {
  const escaped = escapeSubtitleFilterPath(captionsPath);
  return [
    "-y",
    "-i", inputPath,
    "-vf", `subtitles=filename='${escaped}'`,
    "-map", "0:v:0",
    "-map", "0:a:0",
    ...defaultVideoEncoderArgs(spec, videoEncoder),
    "-c:a", "copy",
    "-movflags", "+faststart",
    "-progress", "pipe:2",
    "-nostats",
    outputPath,
  ];
}

export function buildBrollCompositeArgs(
  inputPath: string,
  brollSegmentPaths: string[],
  brollClips: VideoClip[],
  outputPath: string,
  spec: ProxyVideoSpec,
  videoEncoder?: ResolvedVideoEncoder,
): string[] {
  const inputs: string[] = ["-i", inputPath];
  for (const segPath of brollSegmentPaths) {
    inputs.push("-i", segPath);
  }
  const graph: string[] = [];
  let currentLabel = "0:v:0";
  for (let i = 0; i < brollClips.length; i += 1) {
    const clip = brollClips[i];
    const startSec = secondsFromUs(clip.timelineInUs);
    const endSec = secondsFromUs(clip.timelineInUs + clipDurationUs(clip));
    const bLabel = `bv${i}`;
    const outLabel = `vov${i}`;
    graph.push(
      `[${i + 1}:v:0]setpts=PTS-STARTPTS+${startSec}/TB[${bLabel}]`,
      `[${currentLabel}][${bLabel}]overlay=0:0:eof_action=pass:enable='between(t,${startSec},${endSec})'[${outLabel}]`,
    );
    currentLabel = outLabel;
  }
  return [
    "-y",
    ...inputs,
    "-filter_complex", graph.join(";"),
    "-map", `[${currentLabel}]`,
    "-map", "0:a:0",
    ...defaultVideoEncoderArgs(spec, videoEncoder),
    "-c:a", "copy",
    "-movflags", "+faststart",
    "-progress", "pipe:2",
    "-nostats",
    outputPath,
  ];
}

async function runProcess(
  command: string,
  args: string[],
  options: {
    signal?: AbortSignal;
    expectedDurationUs?: number;
    onProgress?: (ratio: number) => void;
    registerChild?: ProxyRendererOptions["registerChild"];
  } = {},
): Promise<ProcessResult> {
  ensureNotAborted(options.signal);
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    }) as ChildProcessWithoutNullStreams;
    options.registerChild?.({
      kill: (signal) => {
        child.kill(signal as NodeJS.Signals | number | undefined);
      },
    });
    let stdout = "";
    let stderr = "";
    let progressBuffer = "";
    const onAbort = () => {
      try { child.kill("SIGTERM"); } catch { /* already exited */ }
    };
    options.signal?.addEventListener("abort", onAbort, { once: true });
    child.stdout.on("data", (chunk) => { stdout += String(chunk); });
    child.stderr.on("data", (chunk) => {
      const text = String(chunk);
      stderr += text;
      progressBuffer += text;
      const lines = progressBuffer.split(/\r?\n/);
      progressBuffer = lines.pop() || "";
      for (const line of lines) {
        const match = /^(?:out_time_us|out_time_ms)=(\d+)$/.exec(line.trim());
        if (!match || !options.expectedDurationUs) continue;
        options.onProgress?.(
          Math.max(0, Math.min(1, Number(match[1]) / options.expectedDurationUs)),
        );
      }
    });
    child.on("error", (error) => {
      options.signal?.removeEventListener("abort", onAbort);
      reject(error);
    });
    child.on("close", (code) => {
      options.signal?.removeEventListener("abort", onAbort);
      if (options.signal?.aborted) {
        reject(abortError());
      } else if (code === 0) {
        resolve({ stdout, stderr });
      } else {
        const detail = stderr.trim().split(/\r?\n/).slice(-8).join("\n");
        reject(new Error(`命令执行失败 (${code ?? "signal"}): ${detail}`));
      }
    });
  });
}

type SourceMediaProbe = {
  hasAudio: boolean;
  width?: number;
  height?: number;
};

function parseStreamRotation(stream: Record<string, unknown>): number {
  const tags = stream.tags;
  if (tags && typeof tags === "object" && !Array.isArray(tags)) {
    const tagRotate = Number((tags as Record<string, unknown>).rotate);
    if (Number.isFinite(tagRotate)) return tagRotate;
  }
  if (Array.isArray(stream.side_data_list)) {
    for (const entry of stream.side_data_list) {
      if (entry && typeof entry === "object" && !Array.isArray(entry)) {
        const rotation = Number((entry as Record<string, unknown>).rotation);
        if (Number.isFinite(rotation)) return rotation;
      }
    }
  }
  return 0;
}

async function probeSourceMedia(
  ffprobePath: string | null | undefined,
  sourcePath: string,
  options: Pick<ProxyRendererOptions, "signal" | "registerChild">,
): Promise<SourceMediaProbe> {
  if (!ffprobePath) return { hasAudio: true };
  try {
    const result = await runProcess(ffprobePath, [
      "-v", "error",
      "-show_streams",
      "-of", "json",
      sourcePath,
    ], options);
    const parsed = JSON.parse(result.stdout) as { streams?: unknown };
    const streams = Array.isArray(parsed?.streams)
      ? parsed.streams.filter((item): item is Record<string, unknown> =>
        Boolean(item) && typeof item === "object" && !Array.isArray(item))
      : [];
    const hasAudio = streams.some((stream) =>
      String(stream.codec_type || "").trim().toLowerCase() === "audio");
    const videoStream = streams.find((stream) => {
      if (String(stream.codec_type || "").trim().toLowerCase() !== "video") {
        return false;
      }
      const disp = stream.disposition;
      if (disp && typeof disp === "object" && !Array.isArray(disp)) {
        return Number((disp as Record<string, unknown>).attached_pic) !== 1;
      }
      return true;
    }) || streams.find((stream) =>
      String(stream.codec_type || "").trim().toLowerCase() === "video");
    const rawWidth = Number(videoStream?.width);
    const rawHeight = Number(videoStream?.height);
    if (
      Number.isFinite(rawWidth) && rawWidth > 0
      && Number.isFinite(rawHeight) && rawHeight > 0
    ) {
      const rotation = videoStream ? Math.abs(Math.round(parseStreamRotation(videoStream))) : 0;
      const rotated = rotation % 180 === 90;
      return {
        hasAudio,
        width: rotated ? rawHeight : rawWidth,
        height: rotated ? rawWidth : rawHeight,
      };
    }
    return { hasAudio };
  } catch (error) {
    if (options.signal?.aborted) throw error;
    return { hasAudio: true };
  }
}

const detectedEncoderCodecCache = new Map<string, Promise<ProxyVideoEncoder>>();

export function clearDetectedEncoderCache(): void {
  detectedEncoderCodecCache.clear();
}

async function runWithTimeoutSignal(
  command: string,
  args: string[],
  timeoutMs: number,
  options: Pick<ProxyRendererOptions, "signal" | "registerChild">,
): Promise<ProcessResult> {
  const controller = new AbortController();
  const onParentAbort = () => controller.abort();
  if (options.signal?.aborted) {
    controller.abort();
  } else {
    options.signal?.addEventListener("abort", onParentAbort, { once: true });
  }
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await runProcess(command, args, {
      signal: controller.signal,
      registerChild: options.registerChild,
    });
  } finally {
    clearTimeout(timer);
    options.signal?.removeEventListener("abort", onParentAbort);
  }
}

export async function detectHardwareH264Encoder(
  ffmpegPath: string,
  options: {
    quality?: "proxy" | "final";
    platform?: NodeJS.Platform;
    signal?: AbortSignal;
    registerChild?: ProxyRendererOptions["registerChild"];
    runCommand?: (command: string, args: string[]) => Promise<ProcessResult>;
  } = {},
): Promise<ResolvedVideoEncoder> {
  const quality = options.quality || "proxy";
  const platform = options.platform ?? process.platform;
  const cacheKey = `${ffmpegPath}::${platform}`;
  let pending = detectedEncoderCodecCache.get(cacheKey);
  if (!pending) {
    const execCmd = options.runCommand
      || ((cmd: string, args: string[]) =>
        runWithTimeoutSignal(cmd, args, 5_000, {
          signal: options.signal,
          registerChild: options.registerChild,
        }));
    pending = (async (): Promise<ProxyVideoEncoder> => {
      const candidates = candidateHardwareEncodersForPlatform(platform);
      if (candidates.length === 0) return "libx264";
      let encodersStdout = "";
      try {
        const listResult = await execCmd(ffmpegPath, ["-hide_banner", "-encoders"]);
        encodersStdout = listResult.stdout;
      } catch {
        return "libx264";
      }
      const compiled = candidates.filter((candidate) =>
        new RegExp(`\\b${candidate}\\b`, "i").test(encodersStdout));
      for (const candidate of compiled) {
        if (options.signal?.aborted) break;
        try {
          await execCmd(ffmpegPath, [
            "-hide_banner",
            "-v", "error",
            "-f", "lavfi",
            "-i", "color=c=black:s=256x256:d=0.04:r=25",
            "-frames:v", "1",
            "-pix_fmt", "yuv420p",
            ...videoEncoderArgsForCodec(candidate, "proxy"),
            "-f", "null",
            "-",
          ]);
          return candidate;
        } catch {
          // Compiled HW encoder is unavailable on this GPU/driver; try next candidate.
        }
      }
      return "libx264";
    })();
    detectedEncoderCodecCache.set(cacheKey, pending);
    pending.then(() => {
      if (options.signal?.aborted) {
        detectedEncoderCodecCache.delete(cacheKey);
      }
    }).catch(() => {
      detectedEncoderCodecCache.delete(cacheKey);
    });
  }
  const codec = await pending;
  return {
    codec,
    isHardware: codec !== "libx264",
    encoderArgs: videoEncoderArgsForCodec(codec, quality),
  };
}

export async function runWithConcurrency<T>(
  items: readonly T[],
  concurrency: number,
  worker: (item: T, index: number) => Promise<void>,
  signal?: AbortSignal,
): Promise<void> {
  if (items.length === 0) return;
  const limit = Math.max(1, Math.min(items.length, Math.floor(concurrency) || 1));
  let nextIndex = 0;
  let firstError: unknown = null;

  async function runWorker(): Promise<void> {
    while (firstError === null) {
      if (signal?.aborted) {
        firstError = abortError();
        return;
      }
      const currentIndex = nextIndex;
      if (currentIndex >= items.length) return;
      nextIndex += 1;
      try {
        await worker(items[currentIndex], currentIndex);
      } catch (error) {
        if (firstError === null) firstError = error;
        return;
      }
    }
  }

  await Promise.all(Array.from({ length: limit }, () => runWorker()));
  if (firstError !== null) throw firstError;
}

async function runFfmpegWithEncoderFallback(
  ffmpegPath: string,
  encoder: ResolvedVideoEncoder,
  fallbackEncoder: ResolvedVideoEncoder,
  buildArgs: (activeEncoder: ResolvedVideoEncoder) => string[],
  runOptions: {
    signal?: AbortSignal;
    expectedDurationUs?: number;
    onProgress?: (ratio: number) => void;
    registerChild?: ProxyRendererOptions["registerChild"];
  },
): Promise<ProcessResult> {
  try {
    return await runProcess(ffmpegPath, buildArgs(encoder), runOptions);
  } catch (error) {
    if (!encoder.isHardware || runOptions.signal?.aborted) {
      throw error;
    }
    return runProcess(ffmpegPath, buildArgs(fallbackEncoder), runOptions);
  }
}

async function existingNonEmpty(filePath: string): Promise<boolean> {
  try {
    return (await fs.stat(filePath)).size > 0;
  } catch {
    return false;
  }
}

async function sourceFingerprint(sourcePath: string): Promise<Record<string, unknown>> {
  const stat = await fs.stat(sourcePath);
  return {
    sourcePath,
    size: stat.size,
    mtimeMs: Math.round(stat.mtimeMs),
  };
}

function digest(value: unknown): string {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

function canonicalDigest(value: unknown): string {
  return createHash("sha256")
    .update(canonicalRenderAttestationJson(value), "utf8")
    .digest("hex");
}

/**
 * Canonical full-document digest for the rendered output receipt. Source
 * identities intentionally use the stable workload projection instead.
 */
export function digestProxyFfprobeDocument(value: unknown): string {
  return canonicalDigest(value);
}

function sortedBindings(
  value: Record<string, string> | undefined,
): Record<string, string> {
  return Object.fromEntries(
    Object.entries(value || {}).sort(([left], [right]) =>
      left.localeCompare(right)),
  );
}

async function fileSha256(
  filePath: string,
  signal?: AbortSignal,
): Promise<string> {
  const hash = createHash("sha256");
  await new Promise<void>((resolve, reject) => {
    const input = createReadStream(filePath);
    const onAbort = () => input.destroy(abortError());
    signal?.addEventListener("abort", onAbort, { once: true });
    input.on("data", (chunk) => hash.update(chunk));
    input.once("error", (error) => {
      signal?.removeEventListener("abort", onAbort);
      reject(error);
    });
    input.once("end", () => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    });
  });
  return hash.digest("hex");
}

function proxyRenderConfiguration(
  plan: EditPlan,
  options: Pick<ProxyRenderPreflightOptions, "quality" | "subtitleMode">,
): ProxyRenderConfiguration {
  const quality = options.quality || "proxy";
  const subtitleMode = options.subtitleMode || "external";
  const spec = quality === "final"
    ? finalVideoSpecForCanvas(plan.canvas)
    : proxyVideoSpecForCanvas(plan.canvas);
  return {
    quality,
    width: spec.width,
    height: spec.height,
    fps: spec.fps,
    subtitleMode,
    rendererVersion: PROXY_RENDERER_VERSION,
  };
}

function normalizedProxyPlanDigest(plan: EditPlan): string {
  // rendered/exported are lifecycle states, not changes to the timeline.
  // JSON artifacts omit optional undefined properties. Normalize through the
  // same JSON boundary before canonical hashing so in-memory optional fields
  // cannot make preflight disagree with the persisted artifact.
  const artifactProjection = JSON.parse(JSON.stringify({
    ...plan,
    status: "validated",
  })) as unknown;
  return canonicalDigest(artifactProjection);
}

function assertAttestableSourceId(sourceId: string): void {
  if (!/^[A-Za-z0-9][A-Za-z0-9._:@/-]{0,255}$/.test(sourceId)) {
    throw new Error(
      `代理渲染 preflight sourceId 无法用于渲染证明：${sourceId}`,
    );
  }
}

function proxySourceBindings(
  plan: EditPlan,
  requiredSourceBindings?: Readonly<Record<string, string>>,
): Record<string, string> {
  const bindings = new Map<string, string>();
  const videoPaths = new Set<string>();
  for (const clip of allVideoClips(plan)) {
    assertAttestableSourceId(clip.videoId);
    const existing = bindings.get(clip.videoId);
    if (existing && existing !== clip.sourcePath) {
      throw new Error(
        `代理渲染 preflight sourceId ${clip.videoId} 指向多个文件`,
      );
    }
    bindings.set(clip.videoId, clip.sourcePath);
    videoPaths.add(clip.sourcePath);
  }
  for (const clip of audioTrack(plan)) {
    if (!clip.sourcePath || videoPaths.has(clip.sourcePath)) continue;
    const sourceId = `audio:${digest({
      id: clip.id,
      sourcePath: clip.sourcePath,
    }).slice(0, 32)}`;
    bindings.set(sourceId, clip.sourcePath);
  }
  if (requiredSourceBindings !== undefined) {
    if (
      !requiredSourceBindings
      || typeof requiredSourceBindings !== "object"
      || Array.isArray(requiredSourceBindings)
      || (
        Object.getPrototypeOf(requiredSourceBindings) !== Object.prototype
        && Object.getPrototypeOf(requiredSourceBindings) !== null
      )
    ) {
      throw new Error(
        "代理渲染 preflight requiredSourceBindings 必须是普通对象。",
      );
    }
    if (Object.getOwnPropertySymbols(requiredSourceBindings).length > 0) {
      throw new Error(
        "代理渲染 preflight requiredSourceBindings 不能包含 symbol 字段。",
      );
    }
    for (const sourceId of Object.getOwnPropertyNames(requiredSourceBindings)) {
      assertAttestableSourceId(sourceId);
      const descriptor = Object.getOwnPropertyDescriptor(
        requiredSourceBindings,
        sourceId,
      );
      if (!descriptor?.enumerable || !("value" in descriptor)) {
        throw new Error(
          `代理渲染 preflight requiredSourceBindings.${sourceId} 不是普通字段。`,
        );
      }
      const sourcePath = descriptor.value;
      if (
        typeof sourcePath !== "string"
        || !sourcePath.trim()
        || sourcePath.includes("\0")
      ) {
        throw new Error(
          `代理渲染 preflight requiredSourceBindings.${sourceId} 路径无效。`,
        );
      }
      const existing = bindings.get(sourceId);
      if (existing !== undefined && existing !== sourcePath) {
        throw new Error(
          `代理渲染 preflight requiredSourceBindings.${sourceId} 与 EditPlan 路径冲突。`,
        );
      }
      bindings.set(sourceId, sourcePath);
    }
  }
  return Object.fromEntries(
    [...bindings.entries()].sort(([left], [right]) =>
      left.localeCompare(right)),
  );
}

type MeasuredProxySource = {
  mediaSha256: string;
  bytes: number;
  ffprobeDigestSha256: string;
};

async function measureProxySource(
  sourcePath: string,
  options: Pick<
    ProxyRenderPreflightOptions,
    "ffprobePath" | "signal" | "registerChild"
  >,
): Promise<MeasuredProxySource> {
  ensureNotAborted(options.signal);
  const linkMetadata = await fs.lstat(sourcePath);
  if (!linkMetadata.isFile() || linkMetadata.isSymbolicLink()) {
    throw new Error(`代理渲染 preflight 只接受普通源文件：${sourcePath}`);
  }
  const before = await fs.stat(sourcePath);
  const mediaSha256 = await fileSha256(sourcePath, options.signal);
  const probe = await runProcess(options.ffprobePath, [
    "-v", "error",
    "-show_streams",
    "-show_format",
    "-of", "json",
    sourcePath,
  ], {
    signal: options.signal,
    registerChild: options.registerChild,
  });
  let ffprobeDocument: unknown;
  try {
    ffprobeDocument = JSON.parse(probe.stdout);
  } catch {
    throw new Error(`FFprobe 未返回可解析的 JSON：${sourcePath}`);
  }
  if (
    !ffprobeDocument
    || typeof ffprobeDocument !== "object"
    || Array.isArray(ffprobeDocument)
  ) {
    throw new Error(`FFprobe document 必须是 JSON 对象：${sourcePath}`);
  }
  const after = await fs.stat(sourcePath);
  if (
    before.size !== after.size
    || before.mtimeMs !== after.mtimeMs
    || before.ctimeMs !== after.ctimeMs
  ) {
    throw new Error(`源文件在代理渲染 preflight 期间发生变化：${sourcePath}`);
  }
  return {
    mediaSha256,
    bytes: after.size,
    ffprobeDigestSha256: digestFfprobeMediaIdentity(
      ffprobeDocument,
      after.size,
    ),
  };
}

async function measureProxyAssets(
  plan: EditPlan,
  signal?: AbortSignal,
): Promise<ProxyRenderAssetIdentity[]> {
  const lut = plan.color?.lut;
  if (!lut) return [];
  const metadata = await fs.lstat(lut.sourcePath);
  if (!metadata.isFile() || metadata.isSymbolicLink()) {
    throw new Error(`代理渲染 preflight 只接受普通 LUT 文件：${lut.sourcePath}`);
  }
  const sha256 = await fileSha256(lut.sourcePath, signal);
  if (metadata.size !== lut.fileSize || sha256 !== lut.sha256) {
    throw new Error("EditPlan LUT 身份与代理渲染 preflight 实测不一致");
  }
  return [{
    assetId: "color-lut",
    sourcePath: lut.sourcePath,
    sha256,
    bytes: metadata.size,
  }];
}

function assertMediaContentBindingsMatch(
  plan: EditPlan,
  sources: readonly Readonly<RenderSourceIdentity>[],
  requiredSourceBindings?: Readonly<Record<string, string>>,
): void {
  const bindings = plan.provenance.usefulContent?.mediaContentBindings;
  if (bindings === undefined) return;
  if (
    !bindings
    || typeof bindings !== "object"
    || Array.isArray(bindings)
  ) {
    throw new Error(
      "attested preflight mediaContentBindings 必须是 SHA-256 映射",
    );
  }
  const expectedVideoIds = [...new Set([
    ...allVideoClips(plan).map((clip) => clip.videoId),
    ...Object.keys(requiredSourceBindings || {})
      .filter((sourceId) => !sourceId.startsWith("audio:")),
  ])].sort((left, right) => left.localeCompare(right));
  const bindingVideoIds = Object.keys(bindings)
    .sort((left, right) => left.localeCompare(right));
  if (
    expectedVideoIds.length !== bindingVideoIds.length
    || expectedVideoIds.some((videoId, index) =>
      videoId !== bindingVideoIds[index])
  ) {
    throw new Error(
      "attested preflight mediaContentBindings 必须精确覆盖全部且仅覆盖 videoId",
    );
  }
  const sourceById = new Map(
    sources.map((source) => [source.sourceId, source]),
  );
  for (const videoId of expectedVideoIds) {
    const declaredSha256 = bindings[videoId];
    const measuredSha256 = sourceById.get(videoId)?.mediaSha256;
    if (
      !/^[a-f0-9]{64}$/.test(declaredSha256)
      || declaredSha256 !== measuredSha256
    ) {
      throw new Error(
        `attested preflight mediaContentBindings.${videoId} 与实测媒体 SHA-256 不一致`,
      );
    }
  }
}

function freezeProxyPreflight(
  value: ProxyRenderPreflightIdentity,
): ProxyRenderPreflightIdentity {
  Object.freeze(value.plan);
  Object.freeze(value.render);
  Object.freeze(value.configuration);
  value.sources.forEach(Object.freeze);
  Object.freeze(value.sources);
  Object.freeze(value.sourceBindings);
  value.assets.forEach(Object.freeze);
  Object.freeze(value.assets);
  return Object.freeze(value);
}

/**
 * Read-only preflight for an attested render. It hashes every selected and
 * required frozen source, captures a stable path-free FFprobe workload
 * identity, and performs no output or cache writes.
 */
export async function preflightEditPlanProxy(
  plan: EditPlan,
  options: ProxyRenderPreflightOptions,
): Promise<ProxyRenderPreflightIdentity> {
  ensureNotAborted(options.signal);
  if (!options.ffprobePath) {
    throw new Error("受证明代理渲染 preflight 必须提供 ffprobePath");
  }
  if (!/^[A-Za-z0-9._-]+$/.test(plan.id)) {
    throw new Error("EditPlan id 含有不安全的路径字符");
  }
  if (!plan.validation.valid) {
    throw new Error("EditPlan 未通过校验，不能生成受证明代理渲染 preflight");
  }
  if (videoTrack(plan).length === 0) {
    throw new Error("EditPlan 没有可渲染的视频片段");
  }

  const configuration = proxyRenderConfiguration(plan, options);
  const planIdentity: RenderPlanIdentity = {
    planId: plan.id,
    planVersion: plan.version,
    planSha256: normalizedProxyPlanDigest(plan),
  };
  const sourceBindings = proxySourceBindings(
    plan,
    options.requiredSourceBindings,
  );
  const measuredByPath = new Map<string, Promise<MeasuredProxySource>>();
  const sources = await Promise.all(
    Object.entries(sourceBindings).map(async ([sourceId, sourcePath]) => {
      let measured = measuredByPath.get(sourcePath);
      if (!measured) {
        measured = measureProxySource(sourcePath, options);
        measuredByPath.set(sourcePath, measured);
      }
      return {
        sourceId,
        ...await measured,
      } satisfies RenderSourceIdentity;
    }),
  );
  assertMediaContentBindingsMatch(
    plan,
    sources,
    options.requiredSourceBindings,
  );
  const assets = await measureProxyAssets(plan, options.signal);
  const configurationSha256 = canonicalDigest(configuration);
  const renderDigestSha256 = canonicalDigest({
    plan: planIdentity,
    rendererId: PROXY_RENDERER_ID,
    configuration,
    configurationSha256,
    sources,
    assets,
  });
  return freezeProxyPreflight({
    schemaVersion: PROXY_RENDER_PREFLIGHT_SCHEMA,
    plan: planIdentity,
    render: {
      rendererId: PROXY_RENDERER_ID,
      rendererVersion: PROXY_RENDERER_VERSION,
      renderDigestSha256,
      configurationSha256,
    },
    configuration,
    sources,
    sourceBindings,
    assets,
  });
}

/**
 * Produces the exact request inputs bound by a proxy preflight. The executor
 * identity and request timestamp remain the independent caller's concern.
 */
export function renderAttestationInputsFromProxyPreflight(
  preflight: ProxyRenderPreflightIdentity,
): RenderAttestationRequestPayload["inputs"] {
  return {
    plan: { ...preflight.plan },
    render: { ...preflight.render },
    sources: preflight.sources.map((source) => ({ ...source })),
  };
}

function preflightMismatch(message: string): Error {
  return new Error(`代理渲染 attested preflight 身份漂移：${message}`);
}

function assertPreflightPlanAndConfiguration(
  supplied: ProxyRenderPreflightIdentity,
  plan: EditPlan,
  options: Pick<ProxyRenderPreflightOptions, "quality" | "subtitleMode">,
): void {
  if (
    supplied.schemaVersion !== PROXY_RENDER_PREFLIGHT_SCHEMA
    || supplied.plan.planId !== plan.id
    || supplied.plan.planVersion !== plan.version
    || supplied.plan.planSha256 !== normalizedProxyPlanDigest(plan)
  ) {
    throw preflightMismatch("EditPlan");
  }
  const configuration = proxyRenderConfiguration(plan, options);
  const configurationSha256 = canonicalDigest(configuration);
  if (
    supplied.render.rendererId !== PROXY_RENDERER_ID
    || supplied.render.rendererVersion !== PROXY_RENDERER_VERSION
    || supplied.render.configurationSha256 !== configurationSha256
    || canonicalRenderAttestationJson(supplied.configuration)
      !== canonicalRenderAttestationJson(configuration)
  ) {
    throw preflightMismatch("renderer/configuration");
  }
}

function assertMeasuredPreflightMatches(
  supplied: ProxyRenderPreflightIdentity,
  measured: ProxyRenderPreflightIdentity,
): void {
  if (
    canonicalRenderAttestationJson(supplied.sourceBindings)
      !== canonicalRenderAttestationJson(measured.sourceBindings)
    || canonicalRenderAttestationJson(supplied.sources)
      !== canonicalRenderAttestationJson(measured.sources)
    || canonicalRenderAttestationJson(supplied.assets)
      !== canonicalRenderAttestationJson(measured.assets)
  ) {
    throw preflightMismatch("source SHA/bytes/FFprobe");
  }
  if (
    supplied.render.renderDigestSha256
      !== measured.render.renderDigestSha256
  ) {
    throw preflightMismatch("renderDigest");
  }
}

function attestedFingerprints(
  preflight: ProxyRenderPreflightIdentity,
): Array<Record<string, unknown>> {
  const byPath = new Map<string, RenderSourceIdentity[]>();
  for (const source of preflight.sources) {
    const sourcePath = preflight.sourceBindings[source.sourceId];
    const identities = byPath.get(sourcePath) || [];
    identities.push(source);
    byPath.set(sourcePath, identities);
  }
  const fingerprints: Array<Record<string, unknown>> = [...byPath.entries()]
    .map(([sourcePath, identities]) => ({
      sourcePath,
      identities: [...identities].sort((left, right) =>
        left.sourceId.localeCompare(right.sourceId)),
    }));
  for (const asset of preflight.assets) {
    fingerprints.push({
      sourcePath: asset.sourcePath,
      assetIdentity: asset,
    });
  }
  return fingerprints;
}

async function replaceFile(sourcePath: string, targetPath: string): Promise<void> {
  await fs.rm(targetPath, { force: true });
  await fs.rename(sourcePath, targetPath);
}

export async function renderEditPlanProxy(
  plan: EditPlan,
  options: ProxyRendererOptions,
): Promise<ProxyRenderManifest> {
  ensureNotAborted(options.signal);
  if (!/^[A-Za-z0-9._-]+$/.test(plan.id)) {
    throw new Error("EditPlan id 含有不安全的路径字符");
  }
  if (!plan.validation.valid) throw new Error("EditPlan 未通过校验，不能生成代理预览");
  const clips = videoTrack(plan);
  if (clips.length === 0) throw new Error("EditPlan 没有可渲染的视频片段");

  const subtitleMode = options.subtitleMode || "external";
  let effectiveSubtitleMode = subtitleMode;
  const warnings = collectProxyWarnings(plan);
  const quality = options.quality || "proxy";
  const spec = quality === "final"
    ? finalVideoSpecForCanvas(plan.canvas)
    : proxyVideoSpecForCanvas(plan.canvas);
  const now = options.now || Date.now;
  let attestedPreflight: ProxyRenderPreflightIdentity | undefined;
  let fingerprints: Array<Record<string, unknown>>;
  let planDigest: string;
  let renderDigest: string;
  if (options.attestedPreflight) {
    if (!options.ffprobePath) {
      throw new Error(
        "attestedPreflight 模式必须提供 ffprobePath 以重新实测源身份",
      );
    }
    assertPreflightPlanAndConfiguration(options.attestedPreflight, plan, {
      quality,
      subtitleMode,
    });
    const measured = await preflightEditPlanProxy(plan, {
      ffprobePath: options.ffprobePath,
      quality,
      subtitleMode,
      requiredSourceBindings:
        options.attestedPreflight.sourceBindings,
      signal: options.signal,
      registerChild: options.registerChild,
    });
    assertMeasuredPreflightMatches(options.attestedPreflight, measured);
    // Reuse the request-time identity after proving it still matches disk.
    attestedPreflight = options.attestedPreflight;
    fingerprints = attestedFingerprints(attestedPreflight);
    planDigest = attestedPreflight.plan.planSha256;
    renderDigest = attestedPreflight.render.renderDigestSha256;
  } else {
    // Compatibility path for interactive previews. This remains an
    // unattested cache identity and must not be used to create a receipt.
    fingerprints = await Promise.all(
      [...new Set([
        ...allVideoClips(plan).map((clip) => clip.sourcePath),
        ...audioTrack(plan).flatMap((clip) =>
          clip.sourcePath ? [clip.sourcePath] : []),
        ...(plan.color?.lut?.sourcePath ? [plan.color.lut.sourcePath] : []),
      ])].map(sourceFingerprint),
    );
    planDigest = normalizedProxyPlanDigest(plan);
    renderDigest = digest({
      planDigest,
      fingerprints,
      subtitleMode,
      quality,
      fastPreview: Boolean(options.fastPreview),
      spec,
      rendererVersion: PROXY_RENDERER_VERSION,
    });
  }
  const mediaContentBindings = sortedBindings(
    plan.provenance.usefulContent?.mediaContentBindings,
  );
  const mediaContentDigest = Object.keys(mediaContentBindings).length > 0
    ? digest(mediaContentBindings)
    : undefined;
  const outputDir = path.join(options.outputRoot, plan.id);
  const outputPath = path.join(outputDir, `preview-${renderDigest.slice(0, 16)}.mp4`);
  const manifestPath = path.join(outputDir, "preview.json");
  const captionsPath = path.join(outputDir, `captions-${renderDigest.slice(0, 16)}.srt`);
  const burnCaptionsPath = path.join(outputDir, `captions-${renderDigest.slice(0, 16)}.ass`);
  await fs.mkdir(outputDir, { recursive: true });
  await fs.mkdir(options.cacheRoot, { recursive: true });

  if (!attestedPreflight && await existingNonEmpty(outputPath)) {
    try {
      const stored = JSON.parse(await fs.readFile(manifestPath, "utf8")) as ProxyRenderManifest;
      const outputMetadata = await fs.stat(outputPath);
      const outputSha256 = await fileSha256(outputPath);
      if (
        stored?.renderDigest === renderDigest
        && stored.outputPath === outputPath
        && stored.planDigest === planDigest
        && stored.outputBytes === outputMetadata.size
        && stored.outputSha256 === outputSha256
        && stored.quality === quality
        && stored.rendererVersion === PROXY_RENDERER_VERSION
        && stored.width === spec.width
        && stored.height === spec.height
        && stored.fps === spec.fps
        && stored.subtitleMode === subtitleMode
      ) {
        const cached = {
          ...stored,
          cacheHits: clips.length,
          renderedSegments: 0,
        };
        options.onProgress?.({ progress: 100, stage: "完成", message: "复用已有代理预览" });
        return cached;
      }
    } catch {
      // 缺失、损坏或旧版 manifest 不能证明现有文件来自当前计划。
    }
    await fs.rm(outputPath, { force: true });
    await fs.rm(manifestPath, { force: true });
  }

  const fallbackEncoder = softwareVideoEncoder(quality);
  const videoEncoder = (options.hardwareAcceleration === "none" || attestedPreflight)
    ? fallbackEncoder
    : await detectHardwareH264Encoder(options.ffmpegPath, {
      quality,
      signal: options.signal,
      registerChild: options.registerChild,
    });
  const segmentConcurrency = Math.max(
    1,
    Math.min(8, Math.floor(options.concurrency ?? DEFAULT_SEGMENT_CONCURRENCY)),
  );
  const sourceProbeCache = new Map<string, Promise<SourceMediaProbe>>();
  const getSourceProbe = (sourcePath: string): Promise<SourceMediaProbe> => {
    let pending = sourceProbeCache.get(sourcePath);
    if (!pending) {
      pending = probeSourceMedia(options.ffprobePath, sourcePath, options);
      sourceProbeCache.set(sourcePath, pending);
    }
    return pending;
  };

  const segmentPaths = new Array<string>(clips.length);
  const clipProgress = new Array<number>(clips.length).fill(0);
  const inFlightSegments = new Map<string, Promise<void>>();
  let cacheHits = 0;
  let renderedSegments = 0;
  let completedClips = 0;
  options.onProgress?.({ progress: 1, stage: "准备代理素材" });

  const reportSegmentProgress = (stage: string, message: string): void => {
    const totalRatio = clipProgress.reduce((sum, value) => sum + value, 0);
    options.onProgress?.({
      progress: Math.max(1, Math.min(70, Math.round((totalRatio / clips.length) * 70))),
      stage,
      message,
    });
  };

  await runWithConcurrency(
    clips,
    segmentConcurrency,
    async (clip, index) => {
      ensureNotAborted(options.signal);
      const fingerprint = fingerprints.find((item) => item.sourcePath === clip.sourcePath);
      const lutFingerprint = plan.color?.lut
        ? fingerprints.find((item) => item.sourcePath === plan.color?.lut?.sourcePath)
        : undefined;
      const segmentDigest = digest({
        clip,
        fingerprint,
        ...(mediaContentBindings[clip.videoId]
          ? { sourceContentSha256: mediaContentBindings[clip.videoId] }
          : {}),
        color: plan.color,
        lutFingerprint,
        spec,
        rendererVersion: PROXY_RENDERER_VERSION,
      });
      const segmentPath = path.join(options.cacheRoot, `${segmentDigest}.mp4`);
      segmentPaths[index] = segmentPath;

      if (!attestedPreflight && await existingNonEmpty(segmentPath)) {
        cacheHits += 1;
        completedClips += 1;
        clipProgress[index] = 1;
        reportSegmentProgress("准备代理素材", `复用片段 ${completedClips}/${clips.length}`);
        return;
      }

      const existingTask = inFlightSegments.get(segmentPath);
      if (existingTask) {
        await existingTask;
        cacheHits += 1;
        completedClips += 1;
        clipProgress[index] = 1;
        reportSegmentProgress("准备代理素材", `复用片段 ${completedClips}/${clips.length}`);
        return;
      }

      const renderTask = (async () => {
        const tempPath = `${segmentPath}.tmp-${process.pid}-${index}-${Date.now()}.mp4`;
        const mediaProbe = await getSourceProbe(clip.sourcePath);
        try {
          await runFfmpegWithEncoderFallback(
            options.ffmpegPath,
            videoEncoder,
            fallbackEncoder,
            (activeEncoder) =>
              buildProxySegmentArgs(
                clip,
                tempPath,
                spec,
                mediaProbe.hasAudio,
                plan.color?.lut,
                {
                  sourceWidth: mediaProbe.width,
                  sourceHeight: mediaProbe.height,
                  videoEncoder: activeEncoder,
                },
              ),
            {
              signal: options.signal,
              expectedDurationUs: clipDurationUs(clip),
              registerChild: options.registerChild,
              onProgress: (ratio) => {
                clipProgress[index] = Math.max(clipProgress[index], ratio);
                reportSegmentProgress("生成代理片段", `${completedClips + 1}/${clips.length}`);
              },
            },
          );
          await replaceFile(tempPath, segmentPath);
          renderedSegments += 1;
          completedClips += 1;
          clipProgress[index] = 1;
          reportSegmentProgress("生成代理片段", `${completedClips}/${clips.length}`);
        } catch (error) {
          await fs.rm(tempPath, { force: true });
          throw error;
        }
      })();
      inFlightSegments.set(segmentPath, renderTask);
      try {
        await renderTask;
      } finally {
        inFlightSegments.delete(segmentPath);
      }
    },
    options.signal,
  );

  const cues = collectProxyCaptions(plan);
  const overlays = collectProxyOverlays(plan);
  if (subtitleMode !== "none" && cues.length > 0) {
    await fs.writeFile(captionsPath, serializeSrt(cues), "utf8");
  }
  const needsAssBurn = (subtitleMode === "burn" && cues.length > 0)
    || overlays.length > 0;
  if (needsAssBurn) {
    await fs.writeFile(
      burnCaptionsPath,
      serializeAss(subtitleMode === "burn" ? cues : [], spec, overlays),
      "utf8",
    );
  }

  const workPrefix = path.join(outputDir, `.preview-${renderDigest.slice(0, 16)}`);
  const assembledPath = `${workPrefix}-assembled.mp4`;
  const brollCompositePath = `${workPrefix}-broll.mp4`;
  const mixedPath = `${workPrefix}-mixed.mp4`;
  const burnedPath = `${workPrefix}-subtitled.mp4`;
  const finalizedPath = `${workPrefix}-finalized.mp4`;
  const concatPath = `${workPrefix}.ffconcat`;
  const temporaryPaths = [
    assembledPath,
    brollCompositePath,
    mixedPath,
    burnedPath,
    finalizedPath,
    concatPath,
    burnCaptionsPath,
  ];
  let completed = false;
  try {
    let currentPath = assembledPath;
    const assemblyArgs = buildProxyAssemblyArgs(
      segmentPaths,
      clips,
      plan.transitions,
      currentPath,
      spec,
      videoEncoder,
    );
    if (assemblyArgs) {
      await runFfmpegWithEncoderFallback(
        options.ffmpegPath,
        videoEncoder,
        fallbackEncoder,
        (activeEncoder) =>
          buildProxyAssemblyArgs(
            segmentPaths,
            clips,
            plan.transitions,
            currentPath,
            spec,
            activeEncoder,
          ) || assemblyArgs,
        {
          signal: options.signal,
          expectedDurationUs: plan.actualDurationUs,
          registerChild: options.registerChild,
          onProgress: (ratio) => options.onProgress?.({
            progress: 70 + Math.round(ratio * 12),
            stage: "合并时间线",
          }),
        },
      );
    } else if (segmentPaths.length === 1) {
      await fs.copyFile(segmentPaths[0], currentPath);
      options.onProgress?.({ progress: 82, stage: "合并时间线" });
    } else {
      await fs.writeFile(
        concatPath,
        ["ffconcat version 1.0", ...segmentPaths.map((item) => `file '${escapedConcatPath(item)}'`)].join("\n"),
        "utf8",
      );
      try {
        await runProcess(options.ffmpegPath, [
          "-y",
          "-f", "concat",
          "-safe", "0",
          "-i", concatPath,
          "-t", secondsFromUs(plan.actualDurationUs),
          "-c", "copy",
          "-movflags", "+faststart",
          "-progress", "pipe:2",
          "-nostats",
          currentPath,
        ], {
          signal: options.signal,
          expectedDurationUs: plan.actualDurationUs,
          registerChild: options.registerChild,
          onProgress: (ratio) => options.onProgress?.({
            progress: 70 + Math.round(ratio * 12),
            stage: "合并时间线",
          }),
        });
      } finally {
        await fs.rm(concatPath, { force: true });
      }
    }

    const brollClips = brollTrack(plan);
    if (brollClips.length > 0) {
      const brollSegmentPaths = new Array<string>(brollClips.length);
      await runWithConcurrency(
        brollClips,
        segmentConcurrency,
        async (clip, bIndex) => {
          ensureNotAborted(options.signal);
          const fingerprint = fingerprints.find((item) => item.sourcePath === clip.sourcePath);
          const lutFingerprint = plan.color?.lut
            ? fingerprints.find((item) => item.sourcePath === plan.color?.lut?.sourcePath)
            : undefined;
          const segmentDigest = digest({
            clip: { ...clip, volume: 0 },
            fingerprint,
            ...(mediaContentBindings[clip.videoId]
              ? { sourceContentSha256: mediaContentBindings[clip.videoId] }
              : {}),
            color: plan.color,
            lutFingerprint,
            spec,
            rendererVersion: PROXY_RENDERER_VERSION,
          });
          const segmentPath = path.join(options.cacheRoot, `${segmentDigest}.mp4`);
          brollSegmentPaths[bIndex] = segmentPath;
          if (!attestedPreflight && await existingNonEmpty(segmentPath)) return;
          const tempPath = `${segmentPath}.tmp-${process.pid}-b${bIndex}-${Date.now()}.mp4`;
          const mediaProbe = await getSourceProbe(clip.sourcePath);
          try {
            await runFfmpegWithEncoderFallback(
              options.ffmpegPath,
              videoEncoder,
              fallbackEncoder,
              (activeEncoder) =>
                buildProxySegmentArgs(
                  { ...clip, volume: 0 },
                  tempPath,
                  spec,
                  false,
                  plan.color?.lut,
                  {
                    sourceWidth: mediaProbe.width,
                    sourceHeight: mediaProbe.height,
                    videoEncoder: activeEncoder,
                  },
                ),
              {
                signal: options.signal,
                expectedDurationUs: clipDurationUs(clip),
                registerChild: options.registerChild,
              },
            );
            await replaceFile(tempPath, segmentPath);
          } catch (error) {
            await fs.rm(tempPath, { force: true });
            throw error;
          }
        },
        options.signal,
      );
      await runFfmpegWithEncoderFallback(
        options.ffmpegPath,
        videoEncoder,
        fallbackEncoder,
        (activeEncoder) =>
          buildBrollCompositeArgs(
            currentPath,
            brollSegmentPaths,
            brollClips,
            brollCompositePath,
            spec,
            activeEncoder,
          ),
        {
          signal: options.signal,
          expectedDurationUs: plan.actualDurationUs,
          registerChild: options.registerChild,
          onProgress: (ratio) => options.onProgress?.({
            progress: 82 + Math.round(ratio * 4),
            stage: "合成空镜覆盖",
          }),
        },
      );
      await fs.rm(currentPath, { force: true });
      currentPath = brollCompositePath;
    }

    const extraAudio = audioTrack(plan)
      .filter((clip) => clip.kind !== "original" && clip.sourcePath);
    if (extraAudio.length > 0) {
      await runProcess(
        options.ffmpegPath,
        buildAudioMixArgs(currentPath, extraAudio, mixedPath),
        {
          signal: options.signal,
          expectedDurationUs: plan.actualDurationUs,
          registerChild: options.registerChild,
          onProgress: (ratio) => options.onProgress?.({
            progress: 82 + Math.round(ratio * 10),
            stage: "混合配音和音乐",
          }),
        },
      );
      await fs.rm(currentPath, { force: true });
      currentPath = mixedPath;
    } else {
      options.onProgress?.({ progress: 92, stage: "处理音轨" });
    }

    if (needsAssBurn) {
      try {
        await runFfmpegWithEncoderFallback(
          options.ffmpegPath,
          videoEncoder,
          fallbackEncoder,
          (activeEncoder) =>
            buildBurnSubtitleArgs(
              currentPath,
              burnCaptionsPath,
              burnedPath,
              spec,
              activeEncoder,
            ),
          {
            signal: options.signal,
            expectedDurationUs: plan.actualDurationUs,
            registerChild: options.registerChild,
            onProgress: (ratio) => options.onProgress?.({
              progress: 92 + Math.round(ratio * 7),
              stage: overlays.length > 0 ? "烧录字幕和视觉模板" : "烧录字幕",
            }),
          },
        );
        await fs.rm(currentPath, { force: true });
        currentPath = burnedPath;
      } catch (error) {
        await fs.rm(burnedPath, { force: true });
        const message = error instanceof Error ? error.message : String(error);
        if (/No such filter:\s*'subtitles'|Filter not found/i.test(message)) {
          if (attestedPreflight) {
            throw preflightMismatch(
              "runtime renderer 无法执行已绑定的字幕/overlay 配置",
            );
          }
          if (subtitleMode === "burn" && cues.length > 0) {
            effectiveSubtitleMode = "external";
            warnings.push("当前 FFmpeg 不支持字幕烧录，已输出外挂 SRT。");
          }
          if (overlays.length > 0) {
            warnings.push("当前 FFmpeg 不支持视觉模板烧录，代理预览已跳过。");
          }
          options.onProgress?.({
            progress: 99,
            stage: "视觉效果已降级",
            message: "当前 FFmpeg 不支持烧录",
          });
        } else {
          throw error;
        }
      }
    }

    if (!options.fastPreview || attestedPreflight) {
      await runProcess(
        options.ffmpegPath,
        buildProxyFinalizeArgs(currentPath, finalizedPath, spec),
        {
          signal: options.signal,
          expectedDurationUs: plan.actualDurationUs,
          registerChild: options.registerChild,
          onProgress: (ratio) => options.onProgress?.({
            progress: 99 + Math.round(ratio),
            stage: "统一响度",
          }),
        },
      );
      await fs.rm(currentPath, { force: true });
      currentPath = finalizedPath;
    }

    ensureNotAborted(options.signal);
    await replaceFile(currentPath, outputPath);
    const outputMetadata = await fs.stat(outputPath);
    const outputSha256 = await fileSha256(outputPath);
    const manifest: ProxyRenderManifest = {
      version: 1,
      planId: plan.id,
      planVersion: plan.version,
      planDigest,
      renderDigest,
      ...(attestedPreflight
        ? {
          rendererId: PROXY_RENDERER_ID,
          renderConfigurationSha256:
            attestedPreflight.render.configurationSha256,
          renderSourceIdentities:
            attestedPreflight.sources.map((source) => ({ ...source })),
        }
        : {}),
      ...(plan.provenance.usefulContent?.evidenceBundleDigest
        ? {
          evidenceBundleDigest:
            plan.provenance.usefulContent.evidenceBundleDigest,
        }
        : {}),
      ...(Object.keys(mediaContentBindings).length > 0
        ? { mediaContentBindings, mediaContentDigest }
        : {}),
      outputPath,
      outputSha256,
      outputBytes: outputMetadata.size,
      ...(subtitleMode !== "none" && cues.length > 0 ? { captionsPath } : {}),
      durationUs: plan.actualDurationUs,
      width: spec.width,
      height: spec.height,
      fps: spec.fps,
      subtitleMode: effectiveSubtitleMode,
      quality,
      rendererVersion: PROXY_RENDERER_VERSION,
      cacheHits,
      renderedSegments,
      ...(warnings.length > 0 ? { warnings } : {}),
      createdAt: now(),
    };
    await fs.writeFile(manifestPath, JSON.stringify(manifest, null, 2), "utf8");
    completed = true;
    options.onProgress?.({ progress: 100, stage: "完成" });
    return manifest;
  } finally {
    await Promise.all(temporaryPaths.map((filePath) => fs.rm(filePath, { force: true })));
    if (!completed) await fs.rm(captionsPath, { force: true });
  }
}
