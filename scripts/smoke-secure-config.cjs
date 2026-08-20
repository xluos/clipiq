"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { app, safeStorage } = require("electron");
const ElectronStore = require("electron-store");

require("tsx/cjs");

const {
  createSecureConfigStore,
  SAFE_STORAGE_PREFIX,
} = require("../electron/secure-config-store");

const TEMP_PREFIX = "clipiq-secure-config-smoke-";

app.disableHardwareAcceleration();

function assertDisposableTempDirectory(directory) {
  const tempRoot = path.resolve(os.tmpdir());
  const resolved = path.resolve(directory);
  const relative = path.relative(tempRoot, resolved);
  assert.ok(relative && !relative.startsWith("..") && !path.isAbsolute(relative));
  assert.ok(path.basename(resolved).startsWith(TEMP_PREFIX));
  return resolved;
}

async function run() {
  await app.whenReady();
  assert.equal(safeStorage.isEncryptionAvailable(), true, "Electron safeStorage is unavailable");

  const tempDirectory = assertDisposableTempDirectory(
    await fs.mkdtemp(path.join(os.tmpdir(), TEMP_PREFIX)),
  );
  const legacySecret = `clipiq-legacy-smoke-${Date.now()}`;
  const updatedSecret = `clipiq-updated-smoke-${Date.now()}`;

  try {
    const store = new ElectronStore({ cwd: tempDirectory, name: "config" });
    store.store = {
      providers: [{
        id: "smoke-remote",
        source: "remote",
        endpointType: "openai_compatible",
        apiKeyRef: legacySecret,
      }],
    };

    const secureStore = createSecureConfigStore({ store, safeStorage });
    const migrated = secureStore.read();
    assert.equal(migrated.providers[0].apiKeyRef, legacySecret);

    let persisted = await fs.readFile(store.path, "utf8");
    assert.equal(persisted.includes(legacySecret), false);
    assert.equal(persisted.includes(SAFE_STORAGE_PREFIX), true);

    migrated.providers[0].apiKeyRef = updatedSecret;
    secureStore.write(migrated);

    const reloadedStore = new ElectronStore({ cwd: tempDirectory, name: "config" });
    const reloadedSecureStore = createSecureConfigStore({ store: reloadedStore, safeStorage });
    const reloaded = reloadedSecureStore.read();
    assert.equal(reloaded.providers[0].apiKeyRef, updatedSecret);

    persisted = await fs.readFile(reloadedStore.path, "utf8");
    assert.equal(persisted.includes(updatedSecret), false);
    assert.equal(persisted.includes(SAFE_STORAGE_PREFIX), true);

    process.stdout.write("secure-config smoke passed: legacy migration, encrypted reload, plaintext absence\n");
  } finally {
    await fs.rm(assertDisposableTempDirectory(tempDirectory), { recursive: true, force: true });
  }
}

run()
  .catch((error) => {
    process.stderr.write(`secure-config smoke failed: ${error?.stack || error}\n`);
    process.exitCode = 1;
  })
  .finally(() => app.quit());
