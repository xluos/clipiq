const REDACTED = "[REDACTED]";

const SENSITIVE_KEYS = new Set([
  "apikey",
  "apikeyref",
  "authorization",
  "password",
  "refreshtoken",
  "accesstoken",
  "secret",
]);

function redactSensitiveText(input) {
  return String(input ?? "")
    .replace(/(bearer\s+)[a-z0-9._~+/=-]+/gi, `$1${REDACTED}`)
    .replace(/\bsk-[a-z0-9_-]{8,}\b/gi, REDACTED)
    .replace(/([?&](?:api[_-]?key|access[_-]?token|token)=)[^&\s]+/gi, `$1${REDACTED}`)
    .replace(
      /((?:api[_ -]?key(?:ref)?|authorization|password|access[_ -]?token|refresh[_ -]?token|secret)\s*[:=]\s*)(["']?)([^\s,"';}]+)\2/gi,
      `$1${REDACTED}`,
    )
    .replace(
      /("(?:apiKeyRef|apiKey|authorization|password|accessToken|refreshToken|secret)"\s*:\s*)"[^"]*"/gi,
      `$1"${REDACTED}"`,
    );
}

function redactSensitiveValue(value) {
  const seen = new WeakSet();

  const visit = (current) => {
    if (typeof current === "string") return redactSensitiveText(current);
    if (!current || typeof current !== "object") return current;
    if (seen.has(current)) return "[CIRCULAR]";
    seen.add(current);

    if (Array.isArray(current)) return current.map(visit);
    const output = {};
    for (const [key, child] of Object.entries(current)) {
      const normalized = key.replace(/[_ -]/g, "").toLowerCase();
      output[key] = SENSITIVE_KEYS.has(normalized) ? REDACTED : visit(child);
    }
    return output;
  };

  return visit(value);
}

module.exports = { redactSensitiveText, redactSensitiveValue };

