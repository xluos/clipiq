import { createHash } from "node:crypto";
import { spawn } from "node:child_process";
import { promises as fs } from "node:fs";
import path from "node:path";

export const PLAYBACK_PROXY_VERSION = 3;

export type PlaybackSourceFingerprint = {
  size: number;
  mtimeMs: number;
};

export type PlaybackProbeStream = {
  index?: number;
  codec_type?: string;
  codec_name?: string;
  codec_tag_string?: string;
  profile?: string;
  pix_fmt?: string;
  bits_per_raw_sample?: string | number;
  bits_per_sample?: string | number;
  width?: number;
  height?: number;
  duration?: string | number;
  avg_frame_rate?: string;
  r_frame_rate?: string;
  color_range?: string;
  color_space?: string;
  color_transfer?: string;
  color_primaries?: string;
  disposition?: { attached_pic?: number; default?: number };
  tags?: Record<string, string>;
  side_data_list?: Array<{ rotation?: number }>;
};

export type PlaybackProbe = {
  streams?: PlaybackProbeStream[];
  format?: {
    duration?: string | number;
    bit_rate?: string | number;
  };
};

export type PlaybackCompatibility = {
  compatible: boolean;
  reasons: string[];
  videoStream: PlaybackProbeStream | null;
  hasAudio: boolean;
  durationSec: number;
  frameRate: number | null;
  rotation: number;
  isHdr: boolean;
};

export type PlaybackProxySpec = {
  longEdge: number;
  maxFps: number;
  crf: number;
  preset: "veryfast";
  pixelFormat: "yuv420p";
  videoCodec: "libx264";
  audioCodec: "aac";
  audioBitrate: string;
};

export type PlaybackProxyDescriptor = {
  version: number;
  cacheKey: string;
  sourcePath: string;
  sourceFingerprint: PlaybackSourceFingerprint;
  outputPath: string;
  manifestPath: string;
  compatibility: PlaybackCompatibility;
  spec: PlaybackProxySpec;
};

export type PlaybackProxyManifest = {
  version: number;
  cacheKey: string;
  sourcePath: string;
  sourceFingerprint: PlaybackSourceFingerprint;
  outputPath: string;
  spec: PlaybackProxySpec;
  encoder?: PlaybackVideoEncoder;
  createdAt: string;
};

export type PlaybackProxyProgress = {
  videoId: string;
  cacheKey: string;
  stage: "probing" | "transcoding" | "ready" | "cancelled" | "failed";
  progress: number;
  message: string;
};

export type PlaybackProxyResult = {
  status: "direct" | "ready";
  sourcePath: string;
  proxyPath: string | null;
  cacheKey: string | null;
  fromCache: boolean;
  reasons: string[];
  compatibility: PlaybackCompatibility;
  encoder?: PlaybackVideoEncoder;
};

export type PlaybackVideoEncoder =
  | "libx264"
  | "h264_nvenc"
  | "h264_qsv"
  | "h264_videotoolbox";

export type EnsurePlaybackProxyInput = {
  videoId: string;
  sourcePath: string;
  cacheRoot: string;
  ffmpegPath: string;
  ffprobePath: string;
  hardwareEncoders?: PlaybackVideoEncoder[];
  onProgress?: (progress: PlaybackProxyProgress) => void;
};

export const DEFAULT_PLAYBACK_PROXY_SPEC: PlaybackProxySpec = Object.freeze({
  longEdge: 1920,
  maxFps: 60,
  crf: 21,
  preset: "veryfast",
  pixelFormat: "yuv420p",
  videoCodec: "libx264",
  audioCodec: "aac",
  audioBitrate: "192k",
});

export function estimatePlaybackProxyBytes(sourceBytes: number): number {
  const safeSourceBytes = Math.max(0, Number(sourceBytes) || 0);
  return Math.max(256 * 1024 * 1024, Math.ceil(safeSourceBytes * 0.5));
}

function numberValue(value: unknown): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

function parseFrameRate(value: unknown): number | null {
  const raw = String(value || "").trim();
  if (!raw || raw === "0/0") return null;
  const [numerator, denominator] = raw.split("/").map(Number);
  const rate = denominator ? numerator / denominator : Number(raw);
  return Number.isFinite(rate) && rate > 0 ? rate : null;
}

function detectedBitDepth(stream: PlaybackProbeStream): number {
  const explicit = numberValue(stream.bits_per_raw_sample)
    || numberValue(stream.bits_per_sample);
  if (explicit > 0) return explicit;
  const pixelFormat = String(stream.pix_fmt || "").toLowerCase();
  const match = pixelFormat.match(/(?:p|le|be)(10|12|16)(?:le|be)?$/)
    || pixelFormat.match(/(10|12|16)/);
  return match ? Number(match[1]) : 8;
}

function mainVideoStream(probe: PlaybackProbe): PlaybackProbeStream | null {
  const videoStreams = (probe.streams || []).filter((stream) =>
    stream.codec_type === "video" && stream.disposition?.attached_pic !== 1
  );
  return videoStreams.find((stream) => stream.disposition?.default === 1)
    || videoStreams[0]
    || null;
}

function streamRotation(stream: PlaybackProbeStream | null): number {
  if (!stream) return 0;
  const tagRotation = numberValue(stream.tags?.rotate);
  if (tagRotation) return tagRotation;
  return numberValue(
    stream.side_data_list?.find((item) => Number.isFinite(item.rotation))?.rotation,
  );
}

export function classifyPlaybackCompatibility(
  probe: PlaybackProbe,
): PlaybackCompatibility {
  const videoStream = mainVideoStream(probe);
  const reasons: string[] = [];
  if (!videoStream) reasons.push("missing_video_stream");

  const codec = String(videoStream?.codec_name || "").toLowerCase();
  const pixelFormat = String(videoStream?.pix_fmt || "").toLowerCase();
  const bitDepth = videoStream ? detectedBitDepth(videoStream) : 0;
  const directlySupportedCodecs = new Set(["h264", "av1", "vp8", "vp9"]);

  if (codec === "hevc" || codec === "h265") reasons.push("hevc");
  else if (codec && !directlySupportedCodecs.has(codec)) reasons.push("unsupported_video_codec");
  if (bitDepth > 8) reasons.push("high_bit_depth");
  if (pixelFormat && ![
    "yuv420p",
    "yuvj420p",
    "nv12",
    "rgba",
    "bgra",
  ].includes(pixelFormat)) {
    reasons.push("unsupported_pixel_format");
  }

  const durationSec = numberValue(probe.format?.duration)
    || numberValue(videoStream?.duration);
  const frameRate = parseFrameRate(videoStream?.avg_frame_rate)
    || parseFrameRate(videoStream?.r_frame_rate);
  const colorTransfer = String(videoStream?.color_transfer || "").toLowerCase();
  const colorPrimaries = String(videoStream?.color_primaries || "").toLowerCase();
  const isHdr = colorTransfer === "smpte2084"
    || colorTransfer === "arib-std-b67"
    || colorPrimaries === "bt2020";
  if (isHdr) reasons.push("hdr");

  return {
    compatible: reasons.length === 0,
    reasons: [...new Set(reasons)],
    videoStream,
    hasAudio: Boolean((probe.streams || []).some((stream) =>
      stream.codec_type === "audio"
    )),
    durationSec,
    frameRate,
    rotation: streamRotation(videoStream),
    isHdr,
  };
}

export function buildPlaybackProxyKey(
  sourcePath: string,
  sourceFingerprint: PlaybackSourceFingerprint,
  probe: PlaybackProbe,
  spec: PlaybackProxySpec = DEFAULT_PLAYBACK_PROXY_SPEC,
): string {
  const compatibility = classifyPlaybackCompatibility(probe);
  const stream = compatibility.videoStream;
  return createHash("sha256")
    .update(JSON.stringify({
      version: PLAYBACK_PROXY_VERSION,
      sourcePath: path.resolve(sourcePath),
      sourceFingerprint,
      source: {
        codec: stream?.codec_name || "",
        profile: stream?.profile || "",
        pixelFormat: stream?.pix_fmt || "",
        bitDepth: stream ? detectedBitDepth(stream) : 0,
        width: numberValue(stream?.width),
        height: numberValue(stream?.height),
        durationSec: compatibility.durationSec,
        frameRate: compatibility.frameRate,
        rotation: compatibility.rotation,
        hasAudio: compatibility.hasAudio,
        colorRange: stream?.color_range || "",
        colorSpace: stream?.color_space || "",
        colorTransfer: stream?.color_transfer || "",
        colorPrimaries: stream?.color_primaries || "",
      },
      spec,
    }))
    .digest("hex");
}

export function createPlaybackProxyDescriptor(input: {
  sourcePath: string;
  sourceFingerprint: PlaybackSourceFingerprint;
  probe: PlaybackProbe;
  cacheRoot: string;
  spec?: PlaybackProxySpec;
}): PlaybackProxyDescriptor {
  const spec = input.spec || DEFAULT_PLAYBACK_PROXY_SPEC;
  const cacheKey = buildPlaybackProxyKey(
    input.sourcePath,
    input.sourceFingerprint,
    input.probe,
    spec,
  );
  return {
    version: PLAYBACK_PROXY_VERSION,
    cacheKey,
    sourcePath: path.resolve(input.sourcePath),
    sourceFingerprint: input.sourceFingerprint,
    outputPath: path.join(input.cacheRoot, `${cacheKey}.mp4`),
    manifestPath: path.join(input.cacheRoot, `${cacheKey}.json`),
    compatibility: classifyPlaybackCompatibility(input.probe),
    spec,
  };
}

export function buildPlaybackProxyArgs(
  descriptor: PlaybackProxyDescriptor,
  outputPath: string,
  encoder: PlaybackVideoEncoder = descriptor.spec.videoCodec,
): string[] {
  const { spec, compatibility } = descriptor;
  const fit = `min(1\\,${spec.longEdge}/max(iw\\,ih))`;
  const filters = [
    ...(compatibility.isHdr
      ? [
          "zscale=t=linear:npl=100",
          "format=gbrpf32le",
          "zscale=p=bt709",
          "tonemap=tonemap=hable:desat=0",
          "zscale=t=bt709:m=bt709:r=tv",
        ]
      : []),
    `scale=max(2\\,trunc(iw*${fit}/2)*2):max(2\\,trunc(ih*${fit}/2)*2)`,
  ];
  if (
    compatibility.frameRate
    && compatibility.frameRate > spec.maxFps + 0.01
  ) {
    filters.push(`fps=${spec.maxFps}`);
  }
  filters.push(`format=${spec.pixelFormat}`);

  const colorArgs = compatibility.isHdr
    ? [
        "-color_primaries", "bt709",
        "-color_trc", "bt709",
        "-colorspace", "bt709",
        "-color_range", "tv",
      ]
    : [];
  const encoderArgs = encoder === "h264_nvenc"
    ? ["-c:v", encoder, "-preset", "fast", "-cq", String(spec.crf), "-b:v", "0"]
    : encoder === "h264_qsv"
      ? ["-c:v", encoder, "-global_quality", String(spec.crf)]
      : encoder === "h264_videotoolbox"
        ? ["-c:v", encoder, "-q:v", "65"]
        : [
            "-c:v", spec.videoCodec,
            "-preset", spec.preset,
            "-crf", String(spec.crf),
          ];
  return [
    "-y",
    "-hide_banner",
    "-loglevel", "error",
    "-i", descriptor.sourcePath,
    "-map", "0:v:0",
    "-map", "0:a:0?",
    "-sn",
    "-dn",
    "-vf", filters.join(","),
    ...encoderArgs,
    "-pix_fmt", spec.pixelFormat,
    ...colorArgs,
    "-fps_mode", "vfr",
    "-c:a", spec.audioCodec,
    "-b:a", spec.audioBitrate,
    "-map_metadata", "-1",
    "-movflags", "+faststart",
    "-progress", "pipe:2",
    "-nostats",
    outputPath,
  ];
}

export function playbackHardwareEncoderCandidates(
  platform: NodeJS.Platform,
  encodersOutput: string,
): PlaybackVideoEncoder[] {
  const available = new Set(
    [...String(encodersOutput).matchAll(/\b(h264_nvenc|h264_qsv|h264_videotoolbox)\b/g)]
      .map((match) => match[1] as PlaybackVideoEncoder),
  );
  const preferred: PlaybackVideoEncoder[] = platform === "darwin"
    ? ["h264_videotoolbox"]
    : platform === "win32"
      ? ["h264_nvenc", "h264_qsv"]
      : ["h264_nvenc", "h264_qsv"];
  return preferred.filter((encoder) => available.has(encoder));
}

export function playbackProxyManifestMatches(
  manifest: PlaybackProxyManifest | null | undefined,
  descriptor: PlaybackProxyDescriptor,
): boolean {
  return Boolean(
    manifest
    && manifest.version === descriptor.version
    && manifest.cacheKey === descriptor.cacheKey
    && path.resolve(manifest.sourcePath) === descriptor.sourcePath
    && path.resolve(manifest.outputPath) === descriptor.outputPath
    && manifest.sourceFingerprint.size === descriptor.sourceFingerprint.size
    && manifest.sourceFingerprint.mtimeMs === descriptor.sourceFingerprint.mtimeMs
    && JSON.stringify(manifest.spec) === JSON.stringify(descriptor.spec),
  );
}

async function runProcess(input: {
  command: string;
  args: string[];
  signal?: AbortSignal;
  onStderr?: (chunk: string) => void;
}): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(input.command, input.args, {
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    const abort = () => child.kill();
    input.signal?.addEventListener("abort", abort, { once: true });
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk) => { stdout += chunk; });
    child.stderr.on("data", (chunk) => {
      stderr += chunk;
      input.onStderr?.(chunk);
    });
    child.once("error", reject);
    child.once("close", (code) => {
      input.signal?.removeEventListener("abort", abort);
      if (input.signal?.aborted) {
        reject(Object.assign(new Error("播放准备已取消"), { code: "PLAYBACK_PROXY_CANCELLED" }));
      } else if (code === 0) {
        resolve({ stdout, stderr });
      } else {
        reject(Object.assign(
          new Error(stderr.trim() || `进程退出码 ${code}`),
          { code: "PLAYBACK_PROXY_PROCESS_FAILED", stderr },
        ));
      }
    });
  });
}

export async function probePlaybackSource(
  ffprobePath: string,
  sourcePath: string,
  signal?: AbortSignal,
): Promise<PlaybackProbe> {
  const result = await runProcess({
    command: ffprobePath,
    args: [
      "-v", "error",
      "-show_streams",
      "-show_format",
      "-of", "json",
      sourcePath,
    ],
    signal,
  });
  return JSON.parse(result.stdout) as PlaybackProbe;
}

type Flight = {
  promise: Promise<PlaybackProxyResult>;
};

export class PlaybackProxyManager {
  readonly #flights = new Map<string, Flight>();
  readonly #requests = new Map<string, {
    controller: AbortController;
    promise: Promise<PlaybackProxyResult>;
  }>();

  ensure(input: EnsurePlaybackProxyInput): Promise<PlaybackProxyResult> {
    const existing = this.#requests.get(input.videoId);
    if (existing) return existing.promise;
    const controller = new AbortController();
    const promise = this.#ensure(input, controller.signal)
      .finally(() => this.#requests.delete(input.videoId));
    this.#requests.set(input.videoId, { controller, promise });
    return promise;
  }

  async #ensure(
    input: EnsurePlaybackProxyInput,
    signal: AbortSignal,
  ): Promise<PlaybackProxyResult> {
    input.onProgress?.({
      videoId: input.videoId,
      cacheKey: "",
      stage: "probing",
      progress: 0,
      message: "正在检查视频格式",
    });
    const sourceStat = await fs.stat(input.sourcePath);
    const probe = await probePlaybackSource(
      input.ffprobePath,
      input.sourcePath,
      signal,
    );
    const descriptor = createPlaybackProxyDescriptor({
      sourcePath: input.sourcePath,
      sourceFingerprint: {
        size: sourceStat.size,
        mtimeMs: sourceStat.mtimeMs,
      },
      probe,
      cacheRoot: input.cacheRoot,
    });

    if (descriptor.compatibility.compatible) {
      return {
        status: "direct",
        sourcePath: descriptor.sourcePath,
        proxyPath: null,
        cacheKey: descriptor.cacheKey,
        fromCache: false,
        reasons: [],
        compatibility: descriptor.compatibility,
      };
    }
    if (descriptor.compatibility.reasons.includes("missing_video_stream")) {
      throw Object.assign(new Error("素材中没有可播放的视频轨"), {
        code: "PLAYBACK_PROXY_NO_VIDEO",
      });
    }

    const existing = this.#flights.get(descriptor.cacheKey);
    if (existing) return existing.promise;

    const promise = this.#generate(input, descriptor, signal)
      .finally(() => this.#flights.delete(descriptor.cacheKey));
    this.#flights.set(descriptor.cacheKey, { promise });
    return promise;
  }

  cancel(videoId: string): boolean {
    const request = this.#requests.get(videoId);
    if (!request) return false;
    request.controller.abort();
    return true;
  }

  async #generate(
    input: EnsurePlaybackProxyInput,
    descriptor: PlaybackProxyDescriptor,
    signal: AbortSignal,
  ): Promise<PlaybackProxyResult> {
    const readManifest = async () => {
      try {
        return JSON.parse(
          await fs.readFile(descriptor.manifestPath, "utf8"),
        ) as PlaybackProxyManifest;
      } catch {
        return null;
      }
    };
    const manifest = await readManifest();
    const outputReady = playbackProxyManifestMatches(manifest, descriptor)
      && await fs.stat(descriptor.outputPath)
        .then((stat) => stat.isFile() && stat.size > 0)
        .catch(() => false);
    if (outputReady) {
      input.onProgress?.({
        videoId: input.videoId,
        cacheKey: descriptor.cacheKey,
        stage: "ready",
        progress: 1,
        message: "播放已就绪",
      });
      return {
        status: "ready",
        sourcePath: descriptor.sourcePath,
        proxyPath: descriptor.outputPath,
        cacheKey: descriptor.cacheKey,
        fromCache: true,
        reasons: descriptor.compatibility.reasons,
        compatibility: descriptor.compatibility,
        encoder: manifest?.encoder,
      };
    }

    await fs.mkdir(input.cacheRoot, { recursive: true });
    const sourceStat = await fs.stat(descriptor.sourcePath);
    const estimatedBytes = estimatePlaybackProxyBytes(sourceStat.size);
    const disk = await fs.statfs(input.cacheRoot).catch(() => null);
    if (disk) {
      const freeBytes = Number(disk.bavail) * Number(disk.bsize);
      const safetyReserve = 512 * 1024 * 1024;
      if (freeBytes < estimatedBytes + safetyReserve) {
        throw Object.assign(
          new Error("磁盘空间不足，无法准备播放"),
          {
            code: "PLAYBACK_PROXY_DISK_FULL",
            freeBytes,
            requiredBytes: estimatedBytes + safetyReserve,
          },
        );
      }
    }
    const encoders = [
      ...(input.hardwareEncoders || []).filter((encoder) => encoder !== "libx264"),
      "libx264" as const,
    ];
    let selectedEncoder: PlaybackVideoEncoder = "libx264";
    let partialPath = "";
    try {
      let lastError: unknown;
      for (const encoder of encoders) {
        selectedEncoder = encoder;
        partialPath = path.join(
          input.cacheRoot,
          `${descriptor.cacheKey}.${encoder}.${process.pid}.${Date.now()}.partial.mp4`,
        );
        let progressBuffer = "";
        try {
          await runProcess({
            command: input.ffmpegPath,
            args: buildPlaybackProxyArgs(descriptor, partialPath, encoder),
            signal,
            onStderr: (chunk) => {
              progressBuffer += chunk;
              const lines = progressBuffer.split(/\r?\n/);
              progressBuffer = lines.pop() || "";
              for (const line of lines) {
                const match = line.match(/^out_time_(?:ms|us)=(\d+)$/);
                if (!match) continue;
                const elapsedSec = Number(match[1]) / 1_000_000;
                const progress = descriptor.compatibility.durationSec > 0
                  ? Math.max(0, Math.min(0.99, elapsedSec / descriptor.compatibility.durationSec))
                  : 0;
                input.onProgress?.({
                  videoId: input.videoId,
                  cacheKey: descriptor.cacheKey,
                  stage: "transcoding",
                  progress,
                  message: `正在准备播放 · ${Math.round(progress * 100)}%`,
                });
              }
            },
          });
          lastError = undefined;
          break;
        } catch (error) {
          await fs.rm(partialPath, { force: true }).catch(() => {});
          lastError = error;
          if (signal.aborted || encoder === "libx264") throw error;
          input.onProgress?.({
            videoId: input.videoId,
            cacheKey: descriptor.cacheKey,
            stage: "transcoding",
            progress: 0,
            message: "硬件编码不可用，改用软件编码",
          });
        }
      }
      if (lastError) throw lastError;
      await fs.rm(descriptor.outputPath, { force: true });
      await fs.rename(partialPath, descriptor.outputPath);
      const nextManifest: PlaybackProxyManifest = {
        version: descriptor.version,
        cacheKey: descriptor.cacheKey,
        sourcePath: descriptor.sourcePath,
        sourceFingerprint: descriptor.sourceFingerprint,
        outputPath: descriptor.outputPath,
        spec: descriptor.spec,
        encoder: selectedEncoder,
        createdAt: new Date().toISOString(),
      };
      const manifestPartial = `${descriptor.manifestPath}.partial`;
      await fs.writeFile(manifestPartial, JSON.stringify(nextManifest, null, 2), "utf8");
      await fs.rm(descriptor.manifestPath, { force: true });
      await fs.rename(manifestPartial, descriptor.manifestPath);
      input.onProgress?.({
        videoId: input.videoId,
        cacheKey: descriptor.cacheKey,
        stage: "ready",
        progress: 1,
        message: "播放已就绪",
      });
      return {
        status: "ready",
        sourcePath: descriptor.sourcePath,
        proxyPath: descriptor.outputPath,
        cacheKey: descriptor.cacheKey,
        fromCache: false,
        reasons: descriptor.compatibility.reasons,
        compatibility: descriptor.compatibility,
        encoder: selectedEncoder,
      };
    } catch (error) {
      await fs.rm(partialPath, { force: true }).catch(() => {});
      input.onProgress?.({
        videoId: input.videoId,
        cacheKey: descriptor.cacheKey,
        stage: signal.aborted ? "cancelled" : "failed",
        progress: 0,
        message: signal.aborted ? "播放准备已取消" : "播放准备失败",
      });
      throw error;
    }
  }
}
