const fs = require("fs");
const path = require("path");
const { redactSensitiveText } = require("./redaction.cjs");

let logDir = null;
let logStream = null;
let stdoutAvailable = true;
let stderrAvailable = true;
const MAX_LOG_BYTES = 10 * 1024 * 1024; // 10 MB → rotate

// Packaged Electron can outlive the terminal or installer process that launched
// it. Windows then reports EPIPE asynchronously on stdout/stderr; without an
// error listener Node treats it as an uncaught main-process exception. File
// logging remains authoritative, so a detached console must never crash ClipIQ.
function guardConsoleStream(stream, markUnavailable) {
  if (!stream || typeof stream.on !== "function") return;
  stream.on("error", (error) => {
    if (error?.code === "EPIPE" || error?.code === "ERR_STREAM_DESTROYED") {
      markUnavailable();
      return;
    }
    markUnavailable();
  });
}

guardConsoleStream(process.stdout, () => { stdoutAvailable = false; });
guardConsoleStream(process.stderr, () => { stderrAvailable = false; });

function init(dir) {
  logDir = dir;
  logStream = null;
}

function ensureStream() {
  if (!logDir) return null;
  if (logStream && !logStream.destroyed) return logStream;
  try { fs.mkdirSync(logDir, { recursive: true }); } catch {}
  const logPath = path.join(logDir, "app.log");
  try {
    const stat = fs.statSync(logPath);
    if (stat.size > MAX_LOG_BYTES) {
      const bak = logPath + ".1";
      try { fs.unlinkSync(bak); } catch {}
      fs.renameSync(logPath, bak);
    }
  } catch {}
  logStream = fs.createWriteStream(logPath, { flags: "a" });
  logStream.on("error", () => {});
  return logStream;
}

function fmt(...args) {
  return args
    .map((a) => (typeof a === "string" ? a : JSON.stringify(a)))
    .join(" ");
}

function write(level, tag, args) {
  const ts = new Date().toISOString();
  const body = redactSensitiveText(fmt(...args));
  const line = `[${ts}] [${level}]${tag ? ` [${tag}]` : ""} ${body}\n`;
  const consoleFn =
    level === "ERROR"
      ? console.error
      : level === "WARN"
        ? console.warn
        : console.log;
  const consoleAvailable = level === "INFO" ? stdoutAvailable : stderrAvailable;
  if (consoleAvailable) consoleFn(line.trimEnd());
  const s = ensureStream();
  if (s) s.write(line);
}

function info(tag, ...args) { write("INFO", tag, args); }
function warn(tag, ...args) { write("WARN", tag, args); }
function error(tag, ...args) { write("ERROR", tag, args); }

function close() {
  if (logStream && !logStream.destroyed) {
    logStream.end();
    logStream = null;
  }
}

module.exports = { init, info, warn, error, close };
