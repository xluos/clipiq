const fs = require("node:fs");
const path = require("node:path");
const zlib = require("node:zlib");

const distDir = path.resolve(__dirname, "..", "dist");
const htmlPath = path.join(distDir, "index.html");
if (!fs.existsSync(htmlPath)) {
  console.error("[bundle-budget] 缺少 dist/index.html，请先运行 npm run build");
  process.exit(1);
}

const html = fs.readFileSync(htmlPath, "utf8");
const initialAssets = [...html.matchAll(/(?:src|href)="\.\/assets\/([^"]+\.js)"/g)]
  .map((match) => match[1]);
const uniqueInitialAssets = [...new Set(initialAssets)];
const entryMatch = html.match(/<script[^>]+src="\.\/assets\/([^"]+\.js)"/);
const entryName = entryMatch?.[1];

const sizeOf = (name) => fs.statSync(path.join(distDir, "assets", name)).size;
const gzipSizeOf = (name) => zlib.gzipSync(fs.readFileSync(path.join(distDir, "assets", name))).byteLength;
const entryBytes = entryName ? sizeOf(entryName) : Number.POSITIVE_INFINITY;
const initialGzipBytes = uniqueInitialAssets.reduce((total, name) => total + gzipSizeOf(name), 0);
const maximumChunkBytes = Math.max(
  ...fs.readdirSync(path.join(distDir, "assets"))
    .filter((name) => name.endsWith(".js"))
    .map(sizeOf),
);

const budgets = {
  entryBytes: 220 * 1024,
  initialGzipBytes: 340 * 1024,
  maximumChunkBytes: 620 * 1024,
};
const results = { entryBytes, initialGzipBytes, maximumChunkBytes };
const failures = Object.entries(budgets)
  .filter(([key, budget]) => results[key] > budget)
  .map(([key, budget]) => `${key}: ${results[key]} > ${budget}`);

console.log("[bundle-budget]", JSON.stringify({ entryName, initialAssets: uniqueInitialAssets, results, budgets }, null, 2));
if (failures.length > 0) {
  console.error(`[bundle-budget] 超出预算\n${failures.join("\n")}`);
  process.exit(1);
}
