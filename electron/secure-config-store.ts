type StoredConfig = Record<string, unknown> & {
  providers?: Array<Record<string, unknown>>;
};

type ConfigStoreAdapter = {
  store: StoredConfig;
};

type SafeStorageAdapter = {
  isEncryptionAvailable: () => boolean;
  encryptString: (value: string) => Buffer;
  decryptString: (value: Buffer) => string;
};

type SecureConfigStoreOptions = {
  store: ConfigStoreAdapter;
  safeStorage: SafeStorageAdapter;
  onWarning?: (message: string) => void;
};

export const SAFE_STORAGE_PREFIX = "safe-storage:v1:";
export const SECRET_STORAGE_VERSION = 1;

function providerIdentity(provider: Record<string, unknown>, index: number): string {
  const id = String(provider.id || "").trim();
  return id || `provider-${index}`;
}

function isLocalProvider(provider: Record<string, unknown>): boolean {
  const source = String(provider.source || "");
  const endpointType = String(provider.endpointType || "");
  return source === "local_llama"
    || source === "local_whisper"
    || endpointType.startsWith("local_");
}

function shouldProtectProvider(provider: Record<string, unknown>): boolean {
  const value = String(provider.apiKeyRef || "");
  if (!value || value.startsWith(SAFE_STORAGE_PREFIX)) return false;
  return !isLocalProvider(provider);
}

function cloneConfig(config: StoredConfig | null | undefined): StoredConfig {
  const source = config && typeof config === "object" ? config : {};
  return {
    ...source,
    providers: Array.isArray(source.providers)
      ? source.providers.map((provider) => ({ ...provider }))
      : source.providers,
  };
}

function encryptionAvailable(safeStorage: SafeStorageAdapter): boolean {
  try {
    return safeStorage.isEncryptionAvailable();
  } catch {
    return false;
  }
}

/**
 * Keeps renderer/runtime config backward compatible (apiKeyRef is plaintext in
 * memory) while ensuring the electron-store representation never contains a
 * remote provider secret in plaintext.
 */
export function createSecureConfigStore({
  store,
  safeStorage,
  onWarning = () => {},
}: SecureConfigStoreOptions) {
  const ephemeralSecrets = new Map<string, string>();
  let warnedUnavailable = false;

  const warnUnavailable = () => {
    if (warnedUnavailable) return;
    warnedUnavailable = true;
    onWarning("系统安全存储不可用，API Key 仅在本次运行期间保留，重启后需要重新填写。");
  };

  const protect = (config: StoredConfig): StoredConfig => {
    const persisted = cloneConfig(config);
    const available = encryptionAvailable(safeStorage);
    persisted.providers = (persisted.providers || []).map((provider, index) => {
      const value = String(provider.apiKeyRef || "");
      const identity = providerIdentity(provider, index);
      if (!value || isLocalProvider(provider)) {
        ephemeralSecrets.delete(identity);
        return provider;
      }
      if (value.startsWith(SAFE_STORAGE_PREFIX)) return provider;

      if (!available) {
        ephemeralSecrets.set(identity, value);
        warnUnavailable();
        return { ...provider, apiKeyRef: "" };
      }

      try {
        const encrypted = safeStorage.encryptString(value).toString("base64");
        ephemeralSecrets.delete(identity);
        return { ...provider, apiKeyRef: `${SAFE_STORAGE_PREFIX}${encrypted}` };
      } catch {
        ephemeralSecrets.set(identity, value);
        warnUnavailable();
        return { ...provider, apiKeyRef: "" };
      }
    });
    persisted.secretStorageVersion = SECRET_STORAGE_VERSION;
    return persisted;
  };

  const reveal = (persistedInput: StoredConfig): { config: StoredConfig; migrate: boolean } => {
    const persisted = cloneConfig(persistedInput);
    const runtime = cloneConfig(persistedInput);
    const available = encryptionAvailable(safeStorage);
    let migrate = false;

    runtime.providers = (runtime.providers || []).map((provider, index) => {
      const value = String(provider.apiKeyRef || "");
      const identity = providerIdentity(provider, index);

      if (!value) {
        const ephemeral = ephemeralSecrets.get(identity);
        return ephemeral ? { ...provider, apiKeyRef: ephemeral } : provider;
      }

      if (value.startsWith(SAFE_STORAGE_PREFIX)) {
        if (!available) {
          warnUnavailable();
          return { ...provider, apiKeyRef: ephemeralSecrets.get(identity) || "" };
        }
        try {
          const encoded = value.slice(SAFE_STORAGE_PREFIX.length);
          const decrypted = safeStorage.decryptString(Buffer.from(encoded, "base64"));
          return { ...provider, apiKeyRef: decrypted };
        } catch {
          onWarning(`供应商 ${identity} 的 API Key 无法解密，请重新填写。`);
          return { ...provider, apiKeyRef: "" };
        }
      }

      if (shouldProtectProvider(provider)) {
        // Legacy plaintext: return it for the current runtime, then immediately
        // rewrite the at-rest representation through protect().
        ephemeralSecrets.set(identity, value);
        migrate = true;
      }
      return provider;
    });

    return { config: runtime, migrate };
  };

  return {
    read(): StoredConfig {
      const persisted = cloneConfig(store.store);
      const { config, migrate } = reveal(persisted);
      if (migrate) store.store = protect(config);
      return config;
    },

    write(config: StoredConfig): void {
      store.store = protect(config);
    },
  };
}

