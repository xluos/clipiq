import { describe, expect, it, vi } from "vitest";
import {
  createSecureConfigStore,
  SAFE_STORAGE_PREFIX,
  SECRET_STORAGE_VERSION,
} from "./secure-config-store.ts";

function fakeSafeStorage(available = true) {
  return {
    isEncryptionAvailable: () => available,
    encryptString: (value) => Buffer.from(`encrypted:${value}`, "utf8"),
    decryptString: (value) => value.toString("utf8").replace(/^encrypted:/, ""),
  };
}

function remoteProvider(apiKeyRef) {
  return {
    id: "remote-provider",
    source: "remote",
    endpointType: "openai_chat_completions",
    apiKeyRef,
  };
}

describe("secure config store", () => {
  it("encrypts remote provider keys at rest and reveals them at runtime", () => {
    const backing = { store: {} };
    const secure = createSecureConfigStore({
      store: backing,
      safeStorage: fakeSafeStorage(),
    });

    secure.write({ providers: [remoteProvider("sk-live-secret")] });

    expect(backing.store.providers[0].apiKeyRef).toMatch(new RegExp(`^${SAFE_STORAGE_PREFIX}`));
    expect(JSON.stringify(backing.store)).not.toContain("sk-live-secret");
    expect(backing.store.secretStorageVersion).toBe(SECRET_STORAGE_VERSION);
    expect(secure.read().providers[0].apiKeyRef).toBe("sk-live-secret");
  });

  it("migrates legacy plaintext without losing the in-memory key", () => {
    const backing = { store: { providers: [remoteProvider("legacy-secret")] } };
    const secure = createSecureConfigStore({
      store: backing,
      safeStorage: fakeSafeStorage(),
    });

    const runtime = secure.read();

    expect(runtime.providers[0].apiKeyRef).toBe("legacy-secret");
    expect(JSON.stringify(backing.store)).not.toContain("legacy-secret");
    expect(backing.store.providers[0].apiKeyRef).toMatch(new RegExp(`^${SAFE_STORAGE_PREFIX}`));
  });

  it("never persists plaintext when OS encryption is unavailable", () => {
    const backing = { store: {} };
    const warning = vi.fn();
    const secure = createSecureConfigStore({
      store: backing,
      safeStorage: fakeSafeStorage(false),
      onWarning: warning,
    });

    secure.write({ providers: [remoteProvider("session-only-secret")] });

    expect(JSON.stringify(backing.store)).not.toContain("session-only-secret");
    expect(secure.read().providers[0].apiKeyRef).toBe("session-only-secret");
    expect(warning).toHaveBeenCalledTimes(1);
  });

  it("does not encrypt local runtime placeholder keys", () => {
    const backing = { store: {} };
    const secure = createSecureConfigStore({ store: backing, safeStorage: fakeSafeStorage() });

    secure.write({
      providers: [{
        id: "local-model",
        source: "local_llama",
        endpointType: "local_llama_server",
        apiKeyRef: "managed-by-llama-manager",
      }],
    });

    expect(backing.store.providers[0].apiKeyRef).toBe("managed-by-llama-manager");
  });
});

