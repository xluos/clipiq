"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { syncBuiltinESMExports } = require("node:module");

function remapWslNetworkPath(value, nativeRoot, mappedDriveRoot) {
  const returnBuffer = Buffer.isBuffer(value);
  const resolved = returnBuffer ? value.toString() : String(value);
  const normalizedNativeRoot = String(nativeRoot).replace(/[\\/]+$/, "");
  const normalizedMappedRoot = String(mappedDriveRoot).replace(/[\\/]+$/, "");
  const resolvedLower = resolved.toLocaleLowerCase();
  const nativeRootLower = normalizedNativeRoot.toLocaleLowerCase();
  const nativePrefix = `${normalizedNativeRoot}\\`;

  if (resolvedLower === nativeRootLower) {
    return returnBuffer ? Buffer.from(normalizedMappedRoot) : normalizedMappedRoot;
  }
  if (resolvedLower.startsWith(nativePrefix.toLocaleLowerCase())) {
    const remapped = `${normalizedMappedRoot}\\${resolved.slice(nativePrefix.length)}`;
    return returnBuffer ? Buffer.from(remapped) : remapped;
  }
  return returnBuffer ? value : resolved;
}

// Vite and Vitest intentionally use realpathSync.native() while resolving
// packages. On a Windows drive mapped to a WSL share (for example Z: ->
// \\wsl$\Ubuntu-24.04), Node returns the UNC spelling even though the process
// and import URLs use the drive spelling. Older Vite/Vitest path utilities can
// then concatenate both roots and produce an impossible mixed path.
//
// Keep real paths inside the current mapped drive in the same namespace as
// process.cwd(). The patch is loaded before either tool and is a no-op on
// ordinary Windows volumes and non-Windows hosts.
if (process.platform === "win32") {
  const originalNativeRealpath = fs.realpathSync.native;
  const cwd = path.resolve(".");
  const driveRoot = path.parse(cwd).root;

  if (/^[A-Za-z]:\\$/.test(driveRoot)) {
    try {
      const nativeRoot = originalNativeRealpath(driveRoot)
        .replace(/[\\/]+$/, "");
      const mappedDriveRoot = driveRoot.replace(/[\\/]+$/, "");

      if (nativeRoot.startsWith("\\\\")) {
        // Vite's default fs.watch backend is unreliable on Windows drive
        // letters mapped to WSL shares (it can report a regular file as
        // EISDIR). Let vite.config.ts switch only these workspaces to polling.
        process.env.CLIPIQ_WSL_MAPPED_WORKSPACE = "1";
        fs.realpathSync.native = (input, options) => {
          const resolved = originalNativeRealpath(input, options);
          return remapWslNetworkPath(resolved, nativeRoot, mappedDriveRoot);
        };
        syncBuiltinESMExports();
      }
    } catch {
      // Resolution should continue with Node's default behavior when the
      // current drive cannot be inspected.
    }
  }
}

module.exports = { remapWslNetworkPath };
