#!/usr/bin/env node
// 将 server/cloud-gateway/server.ts（含所依赖的 electron/providers/*）
// 打包为单文件 CJS 产物 server/cloud-gateway/dist/server.cjs（零外部运行时依赖）。

const path = require("node:path");
const fs = require("node:fs");
const esbuild = require("esbuild");

const ROOT = path.join(__dirname, "..");
const ENTRY = path.join(ROOT, "server", "cloud-gateway", "server.ts");
const OUTFILE = path.join(ROOT, "server", "cloud-gateway", "dist", "server.cjs");

fs.mkdirSync(path.dirname(OUTFILE), { recursive: true });

esbuild.buildSync({
  entryPoints: [ENTRY],
  outfile: OUTFILE,
  bundle: true,
  platform: "node",
  format: "cjs",
  target: "node20",
  sourcemap: true,
  logLevel: "info",
});

console.log(`[build-gateway] bundled -> ${path.relative(ROOT, OUTFILE)}`);
