import { createHash } from "node:crypto";
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import type {
  AdapterCapabilities,
  ContactSheetTile,
  PackagedMedia,
  PackagingMode,
  PackagingVideoEncoder,
  RoughCutSourceVideo,
  SilenceInterval,
} from "./types";
import { throwIfAborted } from "./types";

export const MEDIA_PACKAGER_CACHE_VERSION = 1;

export type DirectVideoProxySpec = {
  targetShortEdge: number;
  targetLongEdge: number;
  fps: number;
  crf: number;
  preset: "ultrafast" | "veryfast";
};

export type ContactSheetSpec = {
  gridCols: number;
  gridRows: number;
  tileWidth: number;
  maxSheets: number;
  jpegQuality: number;
  drawTimestamps: boolean;
};

export type SilenceDetectSpec = {
  noiseDb: number;
  minDurationSec: number;
};

export const DEFAULT_DIRECT_VIDEO_SPEC: DirectVideoProxySpec = Object.freeze({
  targetShortEdge: 360,
  targetLongEdge: 640,
  fps: 1.5,
  crf: 32,
  preset: "ultrafast",
});

export const DEFAULT_CONTACT_SHEET_SPEC: ContactSheetSpec = Object.freeze({
  gridCols: 3,
  gridRows: 2,
  tileWidth: 320,
  maxSheets: 4,
  jpegQuality: 5,
  drawTimestamps: true,
});

export const DEFAULT_SILENCE_DETECT_SPEC: SilenceDetectSpec = Object.freeze({
  noiseDb: -35,
  minDurationSec: 0.6,
});

export type FfmpegExecResult = {
  stdout: string;
  stderr: string;
  exitCode: number;
};

export type RunFfmpegFn = (
  args: string[],
  options?: { signal?: AbortSignal; ffmpegPath?: string },
) => Promise<FfmpegExecResult>;

export type PackageMediaOptions = {
  capabilities?: Pick<AdapterCapabilities, "supportsDirectVideo">;
  mode?: PackagingMode;
  cacheDir?: string;
  ffmpegPath?: string;
  preferredEncoder?: PackagingVideoEncoder;
  directVideoSpec?: Partial<DirectVideoProxySpec>;
  contactSheetSpec?: Partial<ContactSheetSpec>;
  silenceDetectSpec?: Partial<SilenceDetectSpec>;
  /**
   * When true, reads generated proxy video or contact sheet JPEGs as base64 data URLs
   * ready to attach directly to multimodal API calls. Default: false (keeps paths lightweight).
   */
  inlineBase64?: boolean;
  /** Skip FFmpeg silencedetect pass (default: false). */
  skipSilenceDetect?: boolean;
  signal?: AbortSignal;
  runFfmpeg?: RunFfmpegFn;
};

type PackagingCacheManifest = {
  version: number;
  cacheKey: string;
  videoId: string;
  mode: PackagingMode;
  proxyVideoPath?: string;
  proxyFps?: number;
  contactSheets?: Array<{
    sheetIndex: number;
    imagePath: string;
    frameTimestampsSec: number[];
    gridCols: number;
    gridRows: number;
  }>;
  silenceIntervals: SilenceInterval[];
  durationSec: number;
  sizeBytes: number;
};

export function defaultRunFfmpeg(
  args: string[],
  options: { signal?: AbortSignal; ffmpegPath?: string } = {},
): Promise<FfmpegExecResult> {
  return new Promise((resolve, reject) => {
    throwIfAborted(options.signal);
    const bin = options.ffmpegPath || "ffmpeg";
    const child = spawn(bin, args, {
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });
    let stdout = "";
    let stderr = "";
    let settled = false;

    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      options.signal?.removeEventListener("abort", onAbort);
      fn();
    };

    const onAbort = () => {
      try {
        child.kill("SIGKILL");
      } catch {
        // Ignore kill failures on already-exited child.
      }
      finish(() => {
        const err = new Error("FFmpeg packaging aborted");
        err.name = "AbortError";
        reject(err);
      });
    };

    options.signal?.addEventListener("abort", onAbort, { once: true });
    child.stdout?.on("data", (chunk) => {
      stdout += String(chunk);
    });
    child.stderr?.on("data", (chunk) => {
      stderr += String(chunk);
    });
    child.on("error", (error) => {
      finish(() => reject(error));
    });
    child.on("close", (code) => {
      finish(() => resolve({ stdout, stderr, exitCode: code ?? -1 }));
    });
  });
}

export function selectPackagingMode(
  capabilities?: Pick<AdapterCapabilities, "supportsDirectVideo">,
  explicitMode?: PackagingMode,
): PackagingMode {
  if (explicitMode) return explicitMode;
  return capabilities?.supportsDirectVideo ? "direct_video" : "contact_sheet";
}

export function buildPackagingCacheKey(input: {
  video: RoughCutSourceVideo;
  mode: PackagingMode;
  directVideoSpec: DirectVideoProxySpec;
  contactSheetSpec: ContactSheetSpec;
  silenceDetectSpec: SilenceDetectSpec;
}): string {
  const fingerprint = input.video.fingerprint || tryStatFingerprint(input.video.sourcePath);
  return createHash("sha256")
    .update(JSON.stringify({
      version: MEDIA_PACKAGER_CACHE_VERSION,
      videoId: input.video.videoId,
      sourcePath: path.resolve(input.video.sourcePath),
      fingerprint,
      durationSec: Number(input.video.durationSec.toFixed(3)),
      mode: input.mode,
      spec: input.mode === "direct_video" ? input.directVideoSpec : input.contactSheetSpec,
      silenceDetectSpec: input.silenceDetectSpec,
    }))
    .digest("hex");
}

function tryStatFingerprint(sourcePath: string): { size: number; mtimeMs: number } | null {
  try {
    const stat = fs.statSync(sourcePath);
    return { size: stat.size, mtimeMs: Math.round(stat.mtimeMs) };
  } catch {
    return null;
  }
}

export function buildDirectVideoProxyArgs(input: {
  sourcePath: string;
  outputPath: string;
  spec?: Partial<DirectVideoProxySpec>;
  encoder?: PackagingVideoEncoder;
}): string[] {
  const spec: DirectVideoProxySpec = {
    ...DEFAULT_DIRECT_VIDEO_SPEC,
    ...input.spec,
  };
  const encoder: PackagingVideoEncoder = input.encoder || "libx264";
  // Scale so short edge <= targetShortEdge (360p) and long edge <= targetLongEdge (640), preserving even dimensions.
  const scaleExpr =
    `scale='if(gte(iw,ih),min(iw,${spec.targetLongEdge}),min(iw,${spec.targetShortEdge}))':'if(gte(iw,ih),min(ih,${spec.targetShortEdge}),min(ih,${spec.targetLongEdge}))':force_original_aspect_ratio=decrease:force_divisible_by=2`;
  const vf = `${scaleExpr},fps=${spec.fps},format=yuv420p`;

  const encoderArgs = encoder === "h264_nvenc"
    ? ["-c:v", "h264_nvenc", "-preset", "p1", "-cq", String(spec.crf), "-b:v", "0"]
    : encoder === "h264_qsv"
      ? ["-c:v", "h264_qsv", "-preset", "veryfast", "-global_quality", String(spec.crf)]
      : encoder === "h264_amf"
        ? ["-c:v", "h264_amf", "-quality", "speed", "-qp_i", String(spec.crf), "-qp_p", String(spec.crf)]
        : encoder === "h264_videotoolbox"
          ? ["-c:v", "h264_videotoolbox", "-q:v", "55"]
          : ["-c:v", "libx264", "-preset", spec.preset, "-crf", String(spec.crf)];

  return [
    "-y",
    "-hide_banner",
    "-loglevel", "error",
    "-i", input.sourcePath,
    "-map", "0:v:0",
    "-an",
    "-vf", vf,
    ...encoderArgs,
    "-g", String(Math.max(2, Math.round(spec.fps * 4))),
    "-movflags", "+faststart",
    input.outputPath,
  ];
}

/**
 * Computes evenly distributed timestamps covering the ENTIRE video duration
 * (from opening through ending — never prefix-slicing).
 */
export function computeEvenContactSheetTimestamps(
  durationSec: number,
  spec: Partial<ContactSheetSpec> = {},
): {
  timestampsSec: number[];
  sheetCount: number;
  framesPerSheet: number;
  gridCols: number;
  gridRows: number;
} {
  const resolved: ContactSheetSpec = { ...DEFAULT_CONTACT_SHEET_SPEC, ...spec };
  const gridCols = Math.max(1, Math.round(resolved.gridCols));
  const gridRows = Math.max(1, Math.round(resolved.gridRows));
  const framesPerSheet = gridCols * gridRows;
  const maxSheets = Math.max(1, Math.round(resolved.maxSheets));
  const safeDuration = Number.isFinite(durationSec) && durationSec > 0 ? durationSec : 1;

  // Scale sheet count gracefully with video length:
  // <= 30s -> 1 sheet (6 frames), <= 90s -> 2 sheets (12 frames), <= 240s -> 3 sheets (18 frames), > 240s -> up to maxSheets
  const desiredSheets = safeDuration <= 30
    ? 1
    : safeDuration <= 90
      ? 2
      : safeDuration <= 240
        ? 3
        : 4;
  const sheetCount = Math.min(maxSheets, desiredSheets);
  const totalFrames = sheetCount * framesPerSheet;

  const timestampsSec: number[] = [];
  if (totalFrames === 1) {
    timestampsSec.push(Number((safeDuration / 2).toFixed(2)));
  } else {
    // Midpoint-of-bin sampling across [0, safeDuration] guarantees both head and tail coverage.
    for (let i = 0; i < totalFrames; i += 1) {
      const t = ((i + 0.5) / totalFrames) * safeDuration;
      timestampsSec.push(Number(Math.min(safeDuration, Math.max(0, t)).toFixed(2)));
    }
  }
  return { timestampsSec, sheetCount, framesPerSheet, gridCols, gridRows };
}

export function buildContactSheetArgs(input: {
  sourcePath: string;
  outputPattern: string;
  durationSec: number;
  spec?: Partial<ContactSheetSpec>;
}): {
  args: string[];
  timestampsSec: number[];
  sheetCount: number;
  gridCols: number;
  gridRows: number;
  framesPerSheet: number;
} {
  const resolved: ContactSheetSpec = { ...DEFAULT_CONTACT_SHEET_SPEC, ...input.spec };
  const plan = computeEvenContactSheetTimestamps(input.durationSec, resolved);
  const safeDuration = Math.max(0.5, input.durationSec);
  const totalFrames = plan.timestampsSec.length;
  const samplingFps = Number((totalFrames / safeDuration).toFixed(6));

  const filters: string[] = [
    `fps=${samplingFps}`,
    `scale=${resolved.tileWidth}:-2:force_original_aspect_ratio=decrease`,
  ];
  if (resolved.drawTimestamps) {
    filters.push(
      "drawtext=text='%{pts\\:hms}':x=8:y=8:fontsize=16:fontcolor=white:box=1:boxcolor=black@0.65:boxborderw=4",
    );
  }
  filters.push(`tile=${plan.gridCols}x${plan.gridRows}`);

  const args = [
    "-y",
    "-hide_banner",
    "-loglevel", "error",
    "-i", input.sourcePath,
    "-an",
    "-vf", filters.join(","),
    "-frames:v", String(plan.sheetCount),
    "-q:v", String(resolved.jpegQuality),
    input.outputPattern,
  ];
  return {
    args,
    timestampsSec: plan.timestampsSec,
    sheetCount: plan.sheetCount,
    gridCols: plan.gridCols,
    gridRows: plan.gridRows,
    framesPerSheet: plan.framesPerSheet,
  };
}

export function buildSilenceDetectArgs(
  sourcePath: string,
  spec: Partial<SilenceDetectSpec> = {},
): string[] {
  const resolved: SilenceDetectSpec = { ...DEFAULT_SILENCE_DETECT_SPEC, ...spec };
  return [
    "-hide_banner",
    "-nostats",
    "-i", sourcePath,
    "-af", `silencedetect=noise=${resolved.noiseDb}dB:d=${resolved.minDurationSec}`,
    "-f", "null",
    "-",
  ];
}

export function parseSilenceDetectOutput(
  stderr: string,
  durationSec: number,
): SilenceInterval[] {
  const safeDuration = Number.isFinite(durationSec) && durationSec > 0
    ? durationSec
    : Number.POSITIVE_INFINITY;
  const intervals: SilenceInterval[] = [];
  let pendingStart: number | null = null;
  const lines = String(stderr || "").split(/\r?\n/);

  for (const line of lines) {
    const startMatch = line.match(/silence_start:\s*([-+]?\d+(?:\.\d+)?)/);
    if (startMatch) {
      const value = Number(startMatch[1]);
      if (Number.isFinite(value)) {
        pendingStart = Math.max(0, Math.min(safeDuration, value));
      }
      continue;
    }
    const endMatch = line.match(
      /silence_end:\s*([-+]?\d+(?:\.\d+)?)(?:\s*\|\s*silence_duration:\s*([-+]?\d+(?:\.\d+)?))?/,
    );
    if (endMatch) {
      const rawEnd = Number(endMatch[1]);
      const rawDur = endMatch[2] != null ? Number(endMatch[2]) : NaN;
      if (!Number.isFinite(rawEnd)) continue;
      const endSec = Math.max(0, Math.min(safeDuration, rawEnd));
      const startSec = pendingStart != null
        ? pendingStart
        : Number.isFinite(rawDur)
          ? Math.max(0, endSec - rawDur)
          : 0;
      pendingStart = null;
      if (endSec > startSec) {
        intervals.push({
          startSec: Number(startSec.toFixed(3)),
          endSec: Number(endSec.toFixed(3)),
          durationSec: Number((endSec - startSec).toFixed(3)),
        });
      }
    }
  }

  if (pendingStart != null && Number.isFinite(safeDuration) && safeDuration > pendingStart) {
    intervals.push({
      startSec: Number(pendingStart.toFixed(3)),
      endSec: Number(safeDuration.toFixed(3)),
      durationSec: Number((safeDuration - pendingStart).toFixed(3)),
    });
  }
  return intervals;
}

function readAsDataUrl(filePath: string, mimeType: string): string {
  const bytes = fs.readFileSync(filePath);
  return `data:${mimeType};base64,${bytes.toString("base64")}`;
}

function safeFileSize(filePath: string): number {
  try {
    return fs.statSync(filePath).size;
  } catch {
    return 0;
  }
}

function tryLoadFromCache(
  manifestPath: string,
  expectedKey: string,
  inlineBase64: boolean,
): PackagedMedia | null {
  try {
    if (!fs.existsSync(manifestPath)) return null;
    const raw = JSON.parse(fs.readFileSync(manifestPath, "utf8")) as PackagingCacheManifest;
    if (raw.version !== MEDIA_PACKAGER_CACHE_VERSION || raw.cacheKey !== expectedKey) {
      return null;
    }
    if (raw.mode === "direct_video") {
      if (!raw.proxyVideoPath || !fs.existsSync(raw.proxyVideoPath)) return null;
      return {
        videoId: raw.videoId,
        mode: "direct_video",
        cacheKey: raw.cacheKey,
        fromCache: true,
        proxyVideoPath: raw.proxyVideoPath,
        ...(inlineBase64
          ? { proxyVideoDataUrl: readAsDataUrl(raw.proxyVideoPath, "video/mp4") }
          : {}),
        proxyFps: raw.proxyFps,
        silenceIntervals: raw.silenceIntervals || [],
        durationSec: raw.durationSec,
        sizeBytes: raw.sizeBytes,
        durationMs: 0,
      };
    }
    const sheets = raw.contactSheets || [];
    if (sheets.length === 0 || sheets.some((tile) => !fs.existsSync(tile.imagePath))) {
      return null;
    }
    return {
      videoId: raw.videoId,
      mode: "contact_sheet",
      cacheKey: raw.cacheKey,
      fromCache: true,
      contactSheets: sheets.map((tile) => ({
        ...tile,
        ...(inlineBase64 ? { dataUrl: readAsDataUrl(tile.imagePath, "image/jpeg") } : {}),
      })),
      silenceIntervals: raw.silenceIntervals || [],
      durationSec: raw.durationSec,
      sizeBytes: raw.sizeBytes,
      durationMs: 0,
    };
  } catch {
    return null;
  }
}

export async function detectSilenceIntervals(
  sourcePath: string,
  durationSec: number,
  options: {
    spec?: Partial<SilenceDetectSpec>;
    ffmpegPath?: string;
    signal?: AbortSignal;
    runFfmpeg?: RunFfmpegFn;
  } = {},
): Promise<SilenceInterval[]> {
  throwIfAborted(options.signal);
  const runFfmpeg = options.runFfmpeg || defaultRunFfmpeg;
  const args = buildSilenceDetectArgs(sourcePath, options.spec);
  try {
    const result = await runFfmpeg(args, {
      signal: options.signal,
      ffmpegPath: options.ffmpegPath,
    });
    return parseSilenceDetectOutput(result.stderr, durationSec);
  } catch (error) {
    if ((error as Error)?.name === "AbortError") throw error;
    // Silence detection is an advisory signal; missing audio stream should not fail packaging.
    return [];
  }
}

export async function packageSourceMedia(
  video: RoughCutSourceVideo,
  options: PackageMediaOptions = {},
): Promise<PackagedMedia> {
  throwIfAborted(options.signal);
  const startedAt = Date.now();
  const mode = selectPackagingMode(options.capabilities, options.mode);
  const directVideoSpec: DirectVideoProxySpec = {
    ...DEFAULT_DIRECT_VIDEO_SPEC,
    ...options.directVideoSpec,
  };
  const contactSheetSpec: ContactSheetSpec = {
    ...DEFAULT_CONTACT_SHEET_SPEC,
    ...options.contactSheetSpec,
  };
  const silenceDetectSpec: SilenceDetectSpec = {
    ...DEFAULT_SILENCE_DETECT_SPEC,
    ...options.silenceDetectSpec,
  };
  const inlineBase64 = Boolean(options.inlineBase64);
  const cacheKey = buildPackagingCacheKey({
    video,
    mode,
    directVideoSpec,
    contactSheetSpec,
    silenceDetectSpec,
  });

  const workDir = options.cacheDir
    ? path.join(options.cacheDir, cacheKey.slice(0, 20))
    : path.join(path.dirname(video.sourcePath), ".clipiq-v2-cache", cacheKey.slice(0, 20));
  const manifestPath = path.join(workDir, "manifest.json");

  if (options.cacheDir) {
    const cached = tryLoadFromCache(manifestPath, cacheKey, inlineBase64);
    if (cached) {
      return { ...cached, durationMs: Date.now() - startedAt };
    }
    fs.mkdirSync(workDir, { recursive: true });
  }

  const runFfmpeg = options.runFfmpeg || defaultRunFfmpeg;
  const silencePromise = options.skipSilenceDetect
    ? Promise.resolve<SilenceInterval[]>([])
    : detectSilenceIntervals(video.sourcePath, video.durationSec, {
        spec: silenceDetectSpec,
        ffmpegPath: options.ffmpegPath,
        signal: options.signal,
        runFfmpeg,
      });

  if (mode === "direct_video") {
    const proxyVideoPath = path.join(workDir, `proxy-${cacheKey.slice(0, 12)}.mp4`);
    const preferred = options.preferredEncoder || "libx264";
    const encodersToTry: PackagingVideoEncoder[] = preferred === "libx264"
      ? ["libx264"]
      : [preferred, "libx264"];

    let lastStderr = "";
    let succeeded = false;
    for (const encoder of encodersToTry) {
      throwIfAborted(options.signal);
      const args = buildDirectVideoProxyArgs({
        sourcePath: video.sourcePath,
        outputPath: proxyVideoPath,
        spec: directVideoSpec,
        encoder,
      });
      const result = await runFfmpeg(args, {
        signal: options.signal,
        ffmpegPath: options.ffmpegPath,
      });
      if (result.exitCode === 0) {
        succeeded = true;
        break;
      }
      lastStderr = result.stderr;
    }
    if (!succeeded) {
      throw new Error(
        `Direct-video proxy generation failed for ${video.videoId}: ${lastStderr.slice(0, 400)}`,
      );
    }

    const silenceIntervals = await silencePromise;
    const sizeBytes = safeFileSize(proxyVideoPath);
    const packaged: PackagedMedia = {
      videoId: video.videoId,
      mode: "direct_video",
      cacheKey,
      fromCache: false,
      proxyVideoPath,
      ...(inlineBase64 && fs.existsSync(proxyVideoPath)
        ? { proxyVideoDataUrl: readAsDataUrl(proxyVideoPath, "video/mp4") }
        : {}),
      proxyFps: directVideoSpec.fps,
      silenceIntervals,
      durationSec: video.durationSec,
      sizeBytes,
      durationMs: Date.now() - startedAt,
    };

    if (options.cacheDir) {
      const manifest: PackagingCacheManifest = {
        version: MEDIA_PACKAGER_CACHE_VERSION,
        cacheKey,
        videoId: video.videoId,
        mode: "direct_video",
        proxyVideoPath,
        proxyFps: directVideoSpec.fps,
        silenceIntervals,
        durationSec: video.durationSec,
        sizeBytes,
      };
      fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2), "utf8");
    }
    return packaged;
  }

  // Contact-sheet fallback mode
  const outputPattern = path.join(workDir, `sheet-${cacheKey.slice(0, 8)}-%03d.jpg`);
  const built = buildContactSheetArgs({
    sourcePath: video.sourcePath,
    outputPattern,
    durationSec: video.durationSec,
    spec: contactSheetSpec,
  });

  let sheetResult = await runFfmpeg(built.args, {
    signal: options.signal,
    ffmpegPath: options.ffmpegPath,
  });
  if (sheetResult.exitCode !== 0 && contactSheetSpec.drawTimestamps) {
    // Graceful fallback if FFmpeg build lacks libfreetype/drawtext.
    const fallbackBuilt = buildContactSheetArgs({
      sourcePath: video.sourcePath,
      outputPattern,
      durationSec: video.durationSec,
      spec: { ...contactSheetSpec, drawTimestamps: false },
    });
    sheetResult = await runFfmpeg(fallbackBuilt.args, {
      signal: options.signal,
      ffmpegPath: options.ffmpegPath,
    });
  }
  if (sheetResult.exitCode !== 0) {
    throw new Error(
      `Contact-sheet generation failed for ${video.videoId}: ${sheetResult.stderr.slice(0, 400)}`,
    );
  }

  const silenceIntervals = await silencePromise;
  const contactSheets: ContactSheetTile[] = [];
  let totalBytes = 0;

  for (let sheetIndex = 0; sheetIndex < built.sheetCount; sheetIndex += 1) {
    const fileIndex = String(sheetIndex + 1).padStart(3, "0");
    const imagePath = outputPattern.replace("%03d", fileIndex);
    const sliceStart = sheetIndex * built.framesPerSheet;
    const frameTimestampsSec = built.timestampsSec.slice(
      sliceStart,
      sliceStart + built.framesPerSheet,
    );
    const bytes = safeFileSize(imagePath);
    totalBytes += bytes;
    contactSheets.push({
      sheetIndex,
      imagePath,
      ...(inlineBase64 && fs.existsSync(imagePath)
        ? { dataUrl: readAsDataUrl(imagePath, "image/jpeg") }
        : {}),
      frameTimestampsSec,
      gridCols: built.gridCols,
      gridRows: built.gridRows,
    });
  }

  const packaged: PackagedMedia = {
    videoId: video.videoId,
    mode: "contact_sheet",
    cacheKey,
    fromCache: false,
    contactSheets,
    silenceIntervals,
    durationSec: video.durationSec,
    sizeBytes: totalBytes,
    durationMs: Date.now() - startedAt,
  };

  if (options.cacheDir) {
    const manifest: PackagingCacheManifest = {
      version: MEDIA_PACKAGER_CACHE_VERSION,
      cacheKey,
      videoId: video.videoId,
      mode: "contact_sheet",
      contactSheets: contactSheets.map(({ dataUrl: _dataUrl, ...rest }) => rest),
      silenceIntervals,
      durationSec: video.durationSec,
      sizeBytes: totalBytes,
    };
    fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2), "utf8");
  }

  return packaged;
}
