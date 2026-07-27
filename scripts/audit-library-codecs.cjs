const { execFileSync } = require("node:child_process");
const { DatabaseSync } = require("node:sqlite");
const path = require("node:path");

const db = new DatabaseSync(
  "C:/Users/13605/AppData/Roaming/clipiq/data.db",
  { readOnly: true },
);
const ffprobe = require("ffprobe-static").path;
const videos = db.prepare(`
  SELECT id, title, local_path
  FROM videos
  WHERE video_role = 'asset' AND local_path IS NOT NULL
  ORDER BY updated_at DESC
`).all();
db.close();

const counts = new Map();
const failures = [];
for (const video of videos) {
  try {
    const payload = JSON.parse(execFileSync(ffprobe, [
      "-v", "error",
      "-show_entries", "stream=codec_type,codec_name,profile,pix_fmt",
      "-of", "json",
      video.local_path,
    ], {
      encoding: "utf8",
      windowsHide: true,
      maxBuffer: 1024 * 1024,
    }));
    const primaryVideo = payload.streams?.find((stream) =>
      stream.codec_type === "video" && stream.codec_name !== "mjpeg"
    );
    const hasAudio = payload.streams?.some((stream) =>
      stream.codec_type === "audio"
    );
    const key = [
      primaryVideo?.codec_name || "none",
      primaryVideo?.profile || "unknown",
      primaryVideo?.pix_fmt || "unknown",
      hasAudio ? "audio" : "silent",
    ].join(" | ");
    counts.set(key, (counts.get(key) || 0) + 1);
  } catch (error) {
    failures.push({
      id: video.id,
      title: video.title,
      file: path.basename(video.local_path),
      error: error.message,
    });
  }
}

process.stdout.write(`${JSON.stringify({
  total: videos.length,
  codecs: Object.fromEntries(
    [...counts.entries()].sort((left, right) => right[1] - left[1]),
  ),
  failures,
}, null, 2)}\n`);
