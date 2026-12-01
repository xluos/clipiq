import { spawn } from "node:child_process";
import fsSync from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import type {
  AudioBeatAnalysis,
  BuiltinMusicTrack,
  EmotionTone,
} from "../../src/types";

const SAMPLE_RATE = 44_100;
const US_PER_SECOND = 1_000_000;
const SYNTH_CACHE_VERSION = "v1";

type BuiltinTrackSpec = BuiltinMusicTrack & {
  bars: number;
  beatsPerBar: number;
  /** MIDI note numbers per bar (4 chords cycled across bars). */
  chords: number[][];
  bassNotes: number[];
  style: "lofi" | "acoustic" | "funk" | "cinematic" | "montage";
  swing: number;
};

const BUILTIN_TRACK_SPECS: readonly BuiltinTrackSpec[] = [
  {
    id: "lofi_afternoon",
    title: "午后街角",
    subtitle: "温暖电钢与慵懒鼓点 · 探店 / 日常 / 咖啡",
    genre: "Lo-Fi Chill",
    mood: "warm",
    bpm: 88,
    bars: 16,
    beatsPerBar: 4,
    durationSec: Number(((16 * 4 * 60) / 88).toFixed(2)),
    tags: ["日常", "探店", "松弛"],
    // Fmaj9 -> Em7 -> Dm9 -> Cmaj9
    chords: [
      [53, 60, 64, 67, 74],
      [52, 59, 62, 67, 71],
      [50, 57, 60, 64, 72],
      [48, 55, 59, 64, 71],
    ],
    bassNotes: [41, 40, 38, 36],
    style: "lofi",
    swing: 0.04,
  },
  {
    id: "sunny_acoustic",
    title: "晴日海岸",
    subtitle: "明快木吉他拨弦与轻鼓 · 旅行 / 出游 / 风景",
    genre: "Acoustic Pop",
    mood: "upbeat",
    bpm: 112,
    bars: 16,
    beatsPerBar: 4,
    durationSec: Number(((16 * 4 * 60) / 112).toFixed(2)),
    tags: ["旅行", "出游", "阳光"],
    // C -> G -> Am7 -> Fadd9
    chords: [
      [48, 55, 60, 64, 67],
      [43, 55, 59, 62, 67],
      [45, 52, 57, 60, 67],
      [41, 53, 57, 60, 67],
    ],
    bassNotes: [36, 43, 45, 41],
    style: "acoustic",
    swing: 0.01,
  },
  {
    id: "city_groove",
    title: "都市漫游",
    subtitle: "律动贝斯与清脆切分 · 打卡 / 逛展 / 穿搭",
    genre: "City Pop Groove",
    mood: "upbeat",
    bpm: 106,
    bars: 16,
    beatsPerBar: 4,
    durationSec: Number(((16 * 4 * 60) / 106).toFixed(2)),
    tags: ["都市", "律动", "打卡"],
    // Dm9 -> G13 -> Em9 -> A7alt
    chords: [
      [50, 57, 60, 64, 72],
      [43, 53, 59, 64, 71],
      [52, 59, 62, 66, 74],
      [45, 55, 61, 65, 72],
    ],
    bassNotes: [38, 43, 40, 45],
    style: "funk",
    swing: 0.025,
  },
  {
    id: "sunset_cinematic",
    title: "日落余晖",
    subtitle: "舒展钢琴琶音与弦乐铺底 · 傍晚 / 叙事 / 纪实",
    genre: "Cinematic Piano",
    mood: "reflective",
    bpm: 76,
    bars: 12,
    beatsPerBar: 4,
    durationSec: Number(((12 * 4 * 60) / 76).toFixed(2)),
    tags: ["情绪", "日落", "电影感"],
    // Am9 -> Fmaj7 -> Cmaj7 -> G6
    chords: [
      [45, 52, 57, 60, 64, 71],
      [41, 48, 57, 60, 64, 69],
      [48, 55, 60, 64, 71],
      [43, 50, 59, 62, 67],
    ],
    bassNotes: [33, 41, 36, 43],
    style: "cinematic",
    swing: 0,
  },
  {
    id: "upbeat_montage",
    title: "高能节拍",
    subtitle: "鲜明四四拍鼓点与合成器 · 快切 / 运动 / 集锦",
    genre: "Indie Electro",
    mood: "upbeat",
    bpm: 124,
    bars: 16,
    beatsPerBar: 4,
    durationSec: Number(((16 * 4 * 60) / 124).toFixed(2)),
    tags: ["卡点", "快切", "高能"],
    // Abmaj7 -> Bb6 -> Cm9 -> Gm7
    chords: [
      [44, 51, 56, 60, 67],
      [46, 53, 58, 62, 67],
      [48, 55, 58, 63, 74],
      [43, 50, 55, 58, 65],
    ],
    bassNotes: [32, 34, 36, 31],
    style: "montage",
    swing: 0,
  },
] as const;

const SPEC_BY_ID = new Map(BUILTIN_TRACK_SPECS.map((s) => [s.id, s]));

function midiToHz(midi: number): number {
  return 440 * Math.pow(2, (midi - 69) / 12);
}

function seededNoise(index: number): number {
  const x = Math.sin(index * 12.9898 + 78.233) * 43758.5453;
  return (x - Math.floor(x)) * 2 - 1;
}

function addEnvelopeNote(
  left: Float32Array,
  right: Float32Array,
  startSample: number,
  durationSamples: number,
  freqHz: number,
  gain: number,
  timbre: "epiano" | "pluck" | "pad" | "bass" | "synth",
  pan = 0,
): void {
  const endSample = Math.min(left.length, startSample + durationSamples);
  if (startSample >= endSample || startSample < 0) return;
  const panL = Math.cos(((pan + 1) * Math.PI) / 4);
  const panR = Math.sin(((pan + 1) * Math.PI) / 4);
  const attackSamples =
    timbre === "pad"
      ? Math.round(SAMPLE_RATE * 0.18)
      : timbre === "epiano"
        ? Math.round(SAMPLE_RATE * 0.012)
        : Math.round(SAMPLE_RATE * 0.005);
  const decayRate =
    timbre === "pluck"
      ? 4.6
      : timbre === "epiano"
        ? 2.1
        : timbre === "bass"
          ? 2.8
          : timbre === "synth"
            ? 3.4
            : 0.7;

  const twoPiF = (2 * Math.PI * freqHz) / SAMPLE_RATE;
  for (let i = startSample; i < endSample; i++) {
    const local = i - startSample;
    const tSec = local / SAMPLE_RATE;
    const attack = local < attackSamples ? local / Math.max(1, attackSamples) : 1;
    const releaseWindow = Math.round(SAMPLE_RATE * 0.06);
    const remaining = endSample - i;
    const release = remaining < releaseWindow ? remaining / releaseWindow : 1;
    const env = attack * Math.exp(-decayRate * tSec) * release;
    if (env < 0.0005) continue;

    const ph = twoPiF * local;
    let sample = 0;
    if (timbre === "epiano") {
      const tine = Math.sin(ph * 3) * Math.exp(-12 * tSec) * 0.22;
      sample = Math.sin(ph + Math.sin(ph * 2) * 0.35 * env) * 0.78 + tine;
    } else if (timbre === "pluck") {
      sample =
        Math.sin(ph) * 0.62 +
        Math.sin(ph * 2) * 0.26 * Math.exp(-6 * tSec) +
        Math.sin(ph * 3) * 0.12 * Math.exp(-11 * tSec);
    } else if (timbre === "bass") {
      sample = Math.tanh((Math.sin(ph) * 0.85 + Math.sin(ph * 2) * 0.25) * 1.3);
    } else if (timbre === "synth") {
      sample =
        Math.sin(ph) * 0.55 +
        Math.sin(ph * 1.004) * 0.3 +
        Math.sin(ph * 2) * 0.18;
    } else {
      // Warm stereo pad with slight detune
      sample =
        Math.sin(ph * 0.998) * 0.45 +
        Math.sin(ph * 1.002) * 0.45 +
        Math.sin(ph * 2) * 0.1;
    }

    const v = sample * gain * env;
    left[i] += v * panL;
    right[i] += v * panR;
  }
}

function addKick(
  left: Float32Array,
  right: Float32Array,
  startSample: number,
  gain: number,
): void {
  const dur = Math.round(SAMPLE_RATE * 0.22);
  const end = Math.min(left.length, startSample + dur);
  let phase = 0;
  for (let i = Math.max(0, startSample); i < end; i++) {
    const t = (i - startSample) / SAMPLE_RATE;
    const freq = 48 + 115 * Math.exp(-34 * t);
    phase += (2 * Math.PI * freq) / SAMPLE_RATE;
    const env = Math.exp(-13 * t);
    const click = seededNoise(i) * Math.exp(-120 * t) * 0.15;
    const v = (Math.sin(phase) * env + click) * gain;
    left[i] += v;
    right[i] += v;
  }
}

function addSnareOrRim(
  left: Float32Array,
  right: Float32Array,
  startSample: number,
  gain: number,
  soft: boolean,
): void {
  const dur = Math.round(SAMPLE_RATE * (soft ? 0.09 : 0.14));
  const end = Math.min(left.length, startSample + dur);
  for (let i = Math.max(0, startSample); i < end; i++) {
    const t = (i - startSample) / SAMPLE_RATE;
    const body = Math.sin(2 * Math.PI * (soft ? 320 : 195) * t) * Math.exp(-38 * t);
    const snap = seededNoise(i * 3) * Math.exp((soft ? -45 : -24) * t);
    const v = (body * 0.45 + snap * 0.55) * gain;
    left[i] += v * 0.96;
    right[i] += v * 1.04;
  }
}

function addHat(
  left: Float32Array,
  right: Float32Array,
  startSample: number,
  gain: number,
): void {
  const dur = Math.round(SAMPLE_RATE * 0.045);
  const end = Math.min(left.length, startSample + dur);
  let prev = 0;
  for (let i = Math.max(0, startSample); i < end; i++) {
    const t = (i - startSample) / SAMPLE_RATE;
    const n = seededNoise(i * 7);
    const hp = n - prev;
    prev = n;
    const v = hp * Math.exp(-65 * t) * gain;
    left[i] += v * 0.85;
    right[i] += v * 1.1;
  }
}

export function synthesizeBuiltinTrackPcm(spec: BuiltinTrackSpec): {
  left: Float32Array;
  right: Float32Array;
  sampleRate: number;
} {
  const beatSec = 60 / spec.bpm;
  const totalBeats = spec.bars * spec.beatsPerBar;
  const totalSamples = Math.round(totalBeats * beatSec * SAMPLE_RATE);
  const left = new Float32Array(totalSamples);
  const right = new Float32Array(totalSamples);

  for (let bar = 0; bar < spec.bars; bar++) {
    const chord = spec.chords[bar % spec.chords.length];
    const bassMidi = spec.bassNotes[bar % spec.bassNotes.length];
    const barStartSec = bar * spec.beatsPerBar * beatSec;
    const barStartSample = Math.round(barStartSec * SAMPLE_RATE);
    const barSamples = Math.round(spec.beatsPerBar * beatSec * SAMPLE_RATE);

    // Harmonic bed / chords
    if (spec.style === "lofi") {
      chord.forEach((midi, idx) => {
        const strumOffset = Math.round(idx * 0.018 * SAMPLE_RATE);
        addEnvelopeNote(
          left,
          right,
          barStartSample + strumOffset,
          barSamples,
          midiToHz(midi),
          0.11,
          "epiano",
          (idx - 2) * 0.18,
        );
      });
      // Off-beat warm chord stab on beat 2.5
      const stabSample = Math.round((barStartSec + 2.5 * beatSec + spec.swing * beatSec) * SAMPLE_RATE);
      chord.slice(1).forEach((midi, idx) => {
        addEnvelopeNote(
          left,
          right,
          stabSample,
          Math.round(beatSec * 1.2 * SAMPLE_RATE),
          midiToHz(midi),
          0.065,
          "epiano",
          (idx - 1.5) * 0.2,
        );
      });
    } else if (spec.style === "acoustic") {
      // 8th-note acoustic arpeggio + strum pattern
      const eighthSec = beatSec / 2;
      for (let step = 0; step < 8; step++) {
        const noteMidi = chord[step % chord.length] + (step === 4 ? 12 : 0);
        const start = Math.round((barStartSec + step * eighthSec) * SAMPLE_RATE);
        addEnvelopeNote(
          left,
          right,
          start,
          Math.round(eighthSec * 2.2 * SAMPLE_RATE),
          midiToHz(noteMidi),
          step % 2 === 0 ? 0.13 : 0.085,
          "pluck",
          ((step % 3) - 1) * 0.25,
        );
      }
    } else if (spec.style === "cinematic") {
      // Sustained warm pad + gentle quarter-note piano arpeggio
      chord.slice(0, 4).forEach((midi, idx) => {
        addEnvelopeNote(
          left,
          right,
          barStartSample,
          barSamples,
          midiToHz(midi),
          0.075,
          "pad",
          (idx - 1.5) * 0.3,
        );
      });
      for (let step = 0; step < 8; step++) {
        const noteMidi = chord[step % chord.length] + 12;
        const start = Math.round((barStartSec + step * (beatSec / 2)) * SAMPLE_RATE);
        addEnvelopeNote(
          left,
          right,
          start,
          Math.round(beatSec * 1.6 * SAMPLE_RATE),
          midiToHz(noteMidi),
          0.085,
          "epiano",
          ((step % 4) - 1.5) * 0.22,
        );
      }
    } else {
      // Funk / Montage rhythmic synth chords
      const stabBeats = spec.style === "montage" ? [0, 1.5, 2.5, 3] : [0, 1.5, 3];
      for (const b of stabBeats) {
        const start = Math.round((barStartSec + b * beatSec) * SAMPLE_RATE);
        chord.forEach((midi, idx) => {
          addEnvelopeNote(
            left,
            right,
            start,
            Math.round(beatSec * 0.9 * SAMPLE_RATE),
            midiToHz(midi),
            0.095,
            "synth",
            (idx - 2) * 0.22,
          );
        });
      }
    }

    // Bassline
    const bassPattern =
      spec.style === "cinematic"
        ? [0]
        : spec.style === "montage"
          ? [0, 1, 2, 3]
          : [0, 1.5, 2.5];
    for (const b of bassPattern) {
      const start = Math.round((barStartSec + b * beatSec) * SAMPLE_RATE);
      const dur = Math.round(
        (spec.style === "cinematic" ? 3.8 : 0.9) * beatSec * SAMPLE_RATE,
      );
      addEnvelopeNote(
        left,
        right,
        start,
        dur,
        midiToHz(bassMidi),
        0.22,
        "bass",
        0,
      );
    }

    // Drums & percussion (clear transient grid for beat-sync cutting!)
    if (spec.style !== "cinematic") {
      for (let beat = 0; beat < spec.beatsPerBar; beat++) {
        const beatTime = barStartSec + beat * beatSec;
        const beatSample = Math.round(beatTime * SAMPLE_RATE);
        if (
          spec.style === "montage" ||
          beat === 0 ||
          beat === 2
        ) {
          addKick(left, right, beatSample, spec.style === "montage" ? 0.34 : 0.26);
        }
        if (spec.style === "lofi" && beat === 2 && bar % 2 === 1) {
          addKick(
            left,
            right,
            Math.round((beatTime - 0.5 * beatSec + spec.swing * beatSec) * SAMPLE_RATE),
            0.18,
          );
        }
        if (beat === 1 || beat === 3) {
          addSnareOrRim(
            left,
            right,
            beatSample,
            spec.style === "acoustic" ? 0.14 : 0.2,
            spec.style === "lofi" || spec.style === "acoustic",
          );
        }
        addHat(left, right, beatSample, 0.06);
        addHat(
          left,
          right,
          Math.round((beatTime + 0.5 * beatSec + spec.swing * beatSec) * SAMPLE_RATE),
          0.045,
        );
      }
    } else if (bar >= 4) {
      // Gentle cinematic pulse starting bar 5
      addKick(left, right, barStartSample, 0.14);
      addHat(
        left,
        right,
        Math.round((barStartSec + 2 * beatSec) * SAMPLE_RATE),
        0.025,
      );
    }
  }

  // Subtle stereo delay / room warmth + soft limiter
  const delaySamples = Math.round(SAMPLE_RATE * 0.19);
  for (let i = delaySamples; i < totalSamples; i++) {
    left[i] += right[i - delaySamples] * 0.12;
    right[i] += left[i - delaySamples] * 0.12;
  }
  for (let i = 0; i < totalSamples; i++) {
    left[i] = Math.tanh(left[i] * 1.15) * 0.85;
    right[i] = Math.tanh(right[i] * 1.15) * 0.85;
  }

  return { left, right, sampleRate: SAMPLE_RATE };
}

function encodeStereoWavBuffer(left: Float32Array, right: Float32Array, sampleRate: number): Buffer {
  const numFrames = Math.min(left.length, right.length);
  const dataBytes = numFrames * 4;
  const buffer = Buffer.alloc(44 + dataBytes);
  buffer.write("RIFF", 0);
  buffer.writeUInt32LE(36 + dataBytes, 4);
  buffer.write("WAVE", 8);
  buffer.write("fmt ", 12);
  buffer.writeUInt32LE(16, 16); // PCM
  buffer.writeUInt16LE(1, 20);  // Linear PCM
  buffer.writeUInt16LE(2, 22);  // Stereo
  buffer.writeUInt32LE(sampleRate, 24);
  buffer.writeUInt32LE(sampleRate * 4, 28);
  buffer.writeUInt16LE(4, 32);
  buffer.writeUInt16LE(16, 34);
  buffer.write("data", 36);
  buffer.writeUInt32LE(dataBytes, 40);

  let offset = 44;
  for (let i = 0; i < numFrames; i++) {
    const l = Math.max(-1, Math.min(1, left[i]));
    const r = Math.max(-1, Math.min(1, right[i]));
    buffer.writeInt16LE(Math.round(l * 32767), offset);
    buffer.writeInt16LE(Math.round(r * 32767), offset + 2);
    offset += 4;
  }
  return buffer;
}

async function transcodeWavToM4a(
  ffmpegPath: string,
  wavPath: string,
  m4aPath: string,
): Promise<boolean> {
  return new Promise((resolve) => {
    const child = spawn(
      ffmpegPath,
      [
        "-y",
        "-v", "error",
        "-i", wavPath,
        "-c:a", "aac",
        "-b:a", "160k",
        "-ar", "44100",
        "-ac", "2",
        "-movflags", "+faststart",
        m4aPath,
      ],
      { stdio: ["ignore", "ignore", "ignore"], windowsHide: true },
    );
    child.on("error", () => resolve(false));
    child.on("close", (code) => resolve(code === 0 && fsSync.existsSync(m4aPath)));
  });
}

export function toExternalMediaUrl(filePath: string): string {
  return `media://external/${encodeURIComponent(path.resolve(filePath))}`;
}

export function listBuiltinMusicTracks(cacheRoot?: string): BuiltinMusicTrack[] {
  return BUILTIN_TRACK_SPECS.map((spec) => {
    let previewUrl: string | undefined;
    if (cacheRoot) {
      const m4a = path.join(cacheRoot, `${spec.id}-${SYNTH_CACHE_VERSION}.m4a`);
      const wav = path.join(cacheRoot, `${spec.id}-${SYNTH_CACHE_VERSION}.wav`);
      if (fsSync.existsSync(m4a)) previewUrl = toExternalMediaUrl(m4a);
      else if (fsSync.existsSync(wav)) previewUrl = toExternalMediaUrl(wav);
    }
    return {
      id: spec.id,
      title: spec.title,
      subtitle: spec.subtitle,
      genre: spec.genre,
      mood: spec.mood,
      bpm: spec.bpm,
      durationSec: spec.durationSec,
      tags: [...spec.tags],
      ...(previewUrl ? { previewUrl } : {}),
    };
  });
}

export function getBuiltinMusicSpec(trackId: string): BuiltinTrackSpec | null {
  return SPEC_BY_ID.get(trackId) || null;
}

/**
 * Generates exact mathematical beat grid for a built-in BGM up to maximumDurationUs.
 */
export function buildBuiltinMusicBeatAnalysis(
  trackId: string,
  maximumDurationUs: number,
): AudioBeatAnalysis | null {
  const spec = getBuiltinMusicSpec(trackId);
  if (!spec) return null;
  const beatIntervalUs = Math.round((60 / spec.bpm) * US_PER_SECOND);
  const beatTimesUs: number[] = [];
  for (let t = 0; t <= maximumDurationUs; t += beatIntervalUs) {
    beatTimesUs.push(t);
  }
  return {
    algorithmVersion: "energy-onset-v1",
    status: "usable",
    sampleRate: 16_000,
    analyzedStartUs: 0,
    analyzedEndUs: Math.max(beatIntervalUs, maximumDurationUs),
    bpm: spec.bpm,
    confidence: 0.96,
    beatTimesUs,
  };
}

export async function ensureBuiltinMusicFile(options: {
  trackId: string;
  cacheRoot: string;
  ffmpegPath?: string | null;
}): Promise<{
  track: BuiltinMusicTrack;
  filePath: string;
  mediaUrl: string;
}> {
  const spec = getBuiltinMusicSpec(options.trackId);
  if (!spec) {
    throw new Error(`未知内置配乐: ${options.trackId}`);
  }
  await fs.mkdir(options.cacheRoot, { recursive: true });
  const m4aPath = path.join(options.cacheRoot, `${spec.id}-${SYNTH_CACHE_VERSION}.m4a`);
  const wavPath = path.join(options.cacheRoot, `${spec.id}-${SYNTH_CACHE_VERSION}.wav`);

  if (fsSync.existsSync(m4aPath)) {
    const mediaUrl = toExternalMediaUrl(m4aPath);
    return {
      track: { ...listBuiltinMusicTracks()[BUILTIN_TRACK_SPECS.indexOf(spec)], previewUrl: mediaUrl },
      filePath: m4aPath,
      mediaUrl,
    };
  }
  if (!options.ffmpegPath && fsSync.existsSync(wavPath)) {
    const mediaUrl = toExternalMediaUrl(wavPath);
    return {
      track: { ...listBuiltinMusicTracks()[BUILTIN_TRACK_SPECS.indexOf(spec)], previewUrl: mediaUrl },
      filePath: wavPath,
      mediaUrl,
    };
  }

  const pcm = synthesizeBuiltinTrackPcm(spec);
  const wavBuf = encodeStereoWavBuffer(pcm.left, pcm.right, pcm.sampleRate);
  await fs.writeFile(wavPath, wavBuf);

  let finalPath = wavPath;
  if (options.ffmpegPath) {
    const ok = await transcodeWavToM4a(options.ffmpegPath, wavPath, m4aPath);
    if (ok) {
      finalPath = m4aPath;
      await fs.rm(wavPath, { force: true }).catch(() => {});
    }
  }
  const mediaUrl = toExternalMediaUrl(finalPath);
  return {
    track: {
      id: spec.id,
      title: spec.title,
      subtitle: spec.subtitle,
      genre: spec.genre,
      mood: spec.mood,
      bpm: spec.bpm,
      durationSec: spec.durationSec,
      tags: [...spec.tags],
      previewUrl: mediaUrl,
    },
    filePath: finalPath,
    mediaUrl,
  };
}

/**
 * Picks the best-matching built-in track when mood/style calls for automatic BGM.
 */
export function recommendBuiltinTrackId(options: {
  stylePreset?: string;
  mood?: EmotionTone | string;
}): string {
  if (options.stylePreset === "highlight_reel") return "upbeat_montage";
  if (options.mood === "reflective" || options.mood === "calm") return "sunset_cinematic";
  if (options.mood === "upbeat") return "sunny_acoustic";
  return "lofi_afternoon";
}
