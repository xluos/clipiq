"use strict";

const fs = require("node:fs");
const path = require("node:path");

// Prefer the precompiled production module without loading a transpiler into
// the key-owning process. Dev starts from a cleaned tree and takes the explicit
// TypeScript branch.
const compiledPath = path.join(
  __dirname,
  "editorial-local-render-sidecar.js",
);
let runEditorialLocalRenderSidecarProcess;
if (fs.existsSync(compiledPath)) {
  ({
    runEditorialLocalRenderSidecarProcess,
  } = require(compiledPath));
} else {
  require("tsx/cjs");
  ({
    runEditorialLocalRenderSidecarProcess,
  } = require("./editorial-local-render-sidecar.ts"));
}

try {
  runEditorialLocalRenderSidecarProcess();
} catch (error) {
  process.stderr.write(
    `[editorial-render-sidecar] ${
      error instanceof Error ? error.message : String(error)
    }\n`,
  );
  process.exitCode = 1;
}
