import {
  KeyObject,
  createHash,
  createPrivateKey,
  createPublicKey,
  sign as cryptoSign,
  verify as cryptoVerify,
} from "node:crypto";

export const RENDER_ATTESTATION_REQUEST_SCHEMA =
  "clipiq.render-attestation-request/v1" as const;
export const RENDER_ATTESTATION_RECEIPT_SCHEMA =
  "clipiq.render-attestation-receipt/v1" as const;
export const RENDER_ATTESTATION_SIGNATURE_ALGORITHM = "ed25519" as const;

const REQUEST_DIGEST_DOMAIN = "clipiq/render-attestation/request/v1";
const RECEIPT_DIGEST_DOMAIN = "clipiq/render-attestation/receipt/v1";
const RECEIPT_SIGNATURE_DOMAIN =
  "clipiq/render-attestation/receipt-signature/v1";
const ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:@/-]{0,255}$/;
const SHA256_PATTERN = /^[a-f0-9]{64}$/;

function compareCanonicalStrings(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

export type RenderExecutorIdentity = {
  executorId: string;
  executorVersion: string;
  buildSha256: string;
  configurationSha256: string;
};

export type RenderPlanIdentity = {
  planId: string;
  planVersion: number;
  planSha256: string;
};

export type RenderConfigurationIdentity = {
  rendererId: string;
  rendererVersion: number;
  renderDigestSha256: string;
  configurationSha256: string;
};

export type RenderSourceIdentity = {
  sourceId: string;
  mediaSha256: string;
  bytes: number;
  ffprobeDigestSha256: string;
};

export type RenderAttestedOutput = {
  mediaSha256: string;
  bytes: number;
  ffprobeDigestSha256: string;
};

export type RenderAttestationRequestPayload = {
  schemaVersion: typeof RENDER_ATTESTATION_REQUEST_SCHEMA;
  requestId: string;
  requestedAt: string;
  executor: RenderExecutorIdentity;
  inputs: {
    plan: RenderPlanIdentity;
    render: RenderConfigurationIdentity;
    sources: RenderSourceIdentity[];
  };
};

export type RenderAttestationRequest = RenderAttestationRequestPayload & {
  requestDigestSha256: string;
};

export type RenderAttestationReceiptPayload = {
  schemaVersion: typeof RENDER_ATTESTATION_RECEIPT_SCHEMA;
  requestId: string;
  requestDigestSha256: string;
  executor: RenderExecutorIdentity;
  output: RenderAttestedOutput;
  startedAt: string;
  completedAt: string;
};

export type SignedRenderAttestationReceipt = {
  receipt: RenderAttestationReceiptPayload;
  receiptDigestSha256: string;
  signature: {
    algorithm: typeof RENDER_ATTESTATION_SIGNATURE_ALGORITHM;
    keyId: string;
    valueBase64: string;
  };
};

export type RenderAttestationPrivateKey =
  | KeyObject
  | string
  | Buffer;
export type RenderAttestationPublicKey =
  | KeyObject
  | string
  | Buffer;

/**
 * Trust is supplied out-of-band. A receipt contains only keyId and never a
 * public key, certificate, or other self-selected trust root.
 */
export type TrustedRenderExecutorKey = {
  keyId: string;
  executor: RenderExecutorIdentity;
  publicKey: RenderAttestationPublicKey;
};

export type RenderAttestationValidation<T> =
  | { valid: true; value: T; errors: [] }
  | { valid: false; errors: string[] };

export type RenderAttestationVerification = {
  valid: boolean;
  errors: string[];
  requestDigestSha256?: string;
  receiptDigestSha256?: string;
  signerKeyId?: string;
  executorId?: string;
  output?: RenderAttestedOutput;
};

type PlainRecord = Record<string, unknown>;

function isPlainRecord(value: unknown): value is PlainRecord {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return false;
  }
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function canonicalValue(
  value: unknown,
  seen: Set<object>,
  location: string,
): unknown {
  if (
    value === null
    || typeof value === "string"
    || typeof value === "boolean"
  ) {
    return value;
  }
  if (typeof value === "number") {
    if (!Number.isFinite(value)) {
      throw new Error(`${location} 包含非有限数字。`);
    }
    return Object.is(value, -0) ? 0 : value;
  }
  if (Array.isArray(value)) {
    if (seen.has(value)) throw new Error(`${location} 包含循环引用。`);
    seen.add(value);
    try {
      if (Object.getOwnPropertySymbols(value).length > 0) {
        throw new Error(`${location} 包含 symbol 字段。`);
      }
      for (const key of Object.getOwnPropertyNames(value)) {
        if (key === "length") continue;
        if (!/^(0|[1-9]\d*)$/.test(key) || Number(key) >= value.length) {
          throw new Error(`${location} 包含非 JSON 数组字段 ${key}。`);
        }
      }
      const result: unknown[] = [];
      for (let index = 0; index < value.length; index += 1) {
        const descriptor = Object.getOwnPropertyDescriptor(
          value,
          String(index),
        );
        if (!descriptor) {
          throw new Error(`${location}[${index}] 是 sparse array hole。`);
        }
        if (!descriptor.enumerable || !("value" in descriptor)) {
          throw new Error(`${location}[${index}] 不是普通 JSON 数组项。`);
        }
        result.push(
          canonicalValue(
            descriptor.value,
            seen,
            `${location}[${index}]`,
          ),
        );
      }
      return result;
    } finally {
      seen.delete(value);
    }
  }
  if (!isPlainRecord(value)) {
    throw new Error(`${location} 包含不可 canonical 化的值。`);
  }
  if (seen.has(value)) throw new Error(`${location} 包含循环引用。`);
  seen.add(value);
  try {
    if (Object.getOwnPropertySymbols(value).length > 0) {
      throw new Error(`${location} 包含 symbol 字段。`);
    }
    const result: PlainRecord = Object.create(null) as PlainRecord;
    for (const key of Object.getOwnPropertyNames(value).sort()) {
      const descriptor = Object.getOwnPropertyDescriptor(value, key);
      if (!descriptor?.enumerable || !("value" in descriptor)) {
        throw new Error(`${location}.${key} 不是普通 JSON 字段。`);
      }
      if (descriptor.value === undefined) {
        throw new Error(`${location}.${key} 不能为 undefined。`);
      }
      result[key] = canonicalValue(
        descriptor.value,
        seen,
        `${location}.${key}`,
      );
    }
    return result;
  } finally {
    seen.delete(value);
  }
}

export function canonicalRenderAttestationJson(value: unknown): string {
  return JSON.stringify(canonicalValue(value, new Set(), "attestation"));
}

function domainDigest(domain: string, value: unknown): string {
  return createHash("sha256")
    .update(`${domain}\n`, "utf8")
    .update(canonicalRenderAttestationJson(value), "utf8")
    .digest("hex");
}

export function digestRenderAttestationRequest(
  payload: RenderAttestationRequestPayload,
): string {
  return domainDigest(REQUEST_DIGEST_DOMAIN, {
    schemaVersion: payload.schemaVersion,
    requestId: payload.requestId,
    requestedAt: payload.requestedAt,
    executor: payload.executor,
    inputs: payload.inputs,
  });
}

export function digestRenderAttestationReceipt(
  payload: RenderAttestationReceiptPayload,
): string {
  return domainDigest(RECEIPT_DIGEST_DOMAIN, {
    schemaVersion: payload.schemaVersion,
    requestId: payload.requestId,
    requestDigestSha256: payload.requestDigestSha256,
    executor: payload.executor,
    output: payload.output,
    startedAt: payload.startedAt,
    completedAt: payload.completedAt,
  });
}

function receiptSignatureMessage(
  receiptDigestSha256: string,
  keyId: string,
): Buffer {
  return Buffer.from(
    `${RECEIPT_SIGNATURE_DOMAIN}\n${
      canonicalRenderAttestationJson({
        algorithm: RENDER_ATTESTATION_SIGNATURE_ALGORITHM,
        keyId,
        receiptDigestSha256,
      })
    }`,
    "utf8",
  );
}

function addUnknownKeyErrors(
  record: PlainRecord,
  knownKeys: readonly string[],
  label: string,
  errors: string[],
): void {
  for (const key of Object.keys(record)) {
    if (!knownKeys.includes(key)) {
      errors.push(`${label} 包含未知字段 ${key}。`);
    }
  }
}

function parseRecord(
  value: unknown,
  label: string,
  errors: string[],
): PlainRecord | undefined {
  if (!isPlainRecord(value)) {
    errors.push(`${label} 必须是普通对象。`);
    return undefined;
  }
  if (Object.getOwnPropertySymbols(value).length > 0) {
    errors.push(`${label} 不能包含 symbol 字段。`);
    return undefined;
  }
  const result: PlainRecord = Object.create(null) as PlainRecord;
  let valid = true;
  for (const key of Object.getOwnPropertyNames(value)) {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (!descriptor?.enumerable || !("value" in descriptor)) {
      errors.push(`${label}.${key} 必须是普通可枚举数据字段。`);
      valid = false;
      continue;
    }
    result[key] = descriptor.value;
  }
  return valid ? result : undefined;
}

function parseDenseArray(
  value: unknown,
  label: string,
  errors: string[],
): unknown[] | undefined {
  if (!Array.isArray(value)) {
    errors.push(`${label} 必须是数组。`);
    return undefined;
  }
  const startingErrorCount = errors.length;
  if (Object.getOwnPropertySymbols(value).length > 0) {
    errors.push(`${label} 不能包含 symbol 字段。`);
  }
  for (const key of Object.getOwnPropertyNames(value)) {
    if (key === "length") continue;
    if (!/^(0|[1-9]\d*)$/.test(key) || Number(key) >= value.length) {
      errors.push(`${label} 包含非 JSON 数组字段 ${key}。`);
    }
  }
  const result: unknown[] = [];
  for (let index = 0; index < value.length; index += 1) {
    const descriptor = Object.getOwnPropertyDescriptor(value, String(index));
    if (!descriptor) {
      errors.push(`${label}[${index}] 是 sparse array hole。`);
      continue;
    }
    if (!descriptor.enumerable || !("value" in descriptor)) {
      errors.push(`${label}[${index}] 必须是普通可枚举数据项。`);
      continue;
    }
    result.push(descriptor.value);
  }
  return errors.length === startingErrorCount ? result : undefined;
}

function parseIdentifier(
  value: unknown,
  label: string,
  errors: string[],
): string | undefined {
  if (typeof value !== "string" || !ID_PATTERN.test(value)) {
    errors.push(`${label} 不是安全的稳定标识。`);
    return undefined;
  }
  return value;
}

function parseNonEmptyString(
  value: unknown,
  label: string,
  errors: string[],
): string | undefined {
  if (
    typeof value !== "string"
    || value !== value.trim()
    || value.length === 0
    || value.length > 256
  ) {
    errors.push(`${label} 必须是长度不超过 256 的非空字符串。`);
    return undefined;
  }
  return value;
}

function parseSha256(
  value: unknown,
  label: string,
  errors: string[],
): string | undefined {
  if (typeof value !== "string" || !SHA256_PATTERN.test(value)) {
    errors.push(`${label} 必须是小写 SHA-256。`);
    return undefined;
  }
  return value;
}

function parsePositiveSafeInteger(
  value: unknown,
  label: string,
  errors: string[],
): number | undefined {
  if (!Number.isSafeInteger(value) || Number(value) <= 0) {
    errors.push(`${label} 必须是正安全整数。`);
    return undefined;
  }
  return Number(value);
}

function parseIsoTimestamp(
  value: unknown,
  label: string,
  errors: string[],
): string | undefined {
  if (typeof value !== "string") {
    errors.push(`${label} 必须是 ISO 时间戳。`);
    return undefined;
  }
  const milliseconds = Date.parse(value);
  if (
    !Number.isFinite(milliseconds)
    || new Date(milliseconds).toISOString() !== value
  ) {
    errors.push(`${label} 必须是规范 ISO 时间戳。`);
    return undefined;
  }
  return value;
}

function parseExecutorIdentity(
  value: unknown,
  label: string,
  errors: string[],
): RenderExecutorIdentity | undefined {
  const record = parseRecord(value, label, errors);
  if (!record) return undefined;
  addUnknownKeyErrors(
    record,
    [
      "executorId",
      "executorVersion",
      "buildSha256",
      "configurationSha256",
    ],
    label,
    errors,
  );
  const executorId = parseIdentifier(
    record.executorId,
    `${label}.executorId`,
    errors,
  );
  const executorVersion = parseNonEmptyString(
    record.executorVersion,
    `${label}.executorVersion`,
    errors,
  );
  const buildSha256 = parseSha256(
    record.buildSha256,
    `${label}.buildSha256`,
    errors,
  );
  const configurationSha256 = parseSha256(
    record.configurationSha256,
    `${label}.configurationSha256`,
    errors,
  );
  return executorId && executorVersion && buildSha256 && configurationSha256
    ? { executorId, executorVersion, buildSha256, configurationSha256 }
    : undefined;
}

function parsePlanIdentity(
  value: unknown,
  label: string,
  errors: string[],
): RenderPlanIdentity | undefined {
  const record = parseRecord(value, label, errors);
  if (!record) return undefined;
  addUnknownKeyErrors(
    record,
    ["planId", "planVersion", "planSha256"],
    label,
    errors,
  );
  const planId = parseIdentifier(record.planId, `${label}.planId`, errors);
  const planVersion = parsePositiveSafeInteger(
    record.planVersion,
    `${label}.planVersion`,
    errors,
  );
  const planSha256 = parseSha256(
    record.planSha256,
    `${label}.planSha256`,
    errors,
  );
  return planId && planVersion && planSha256
    ? { planId, planVersion, planSha256 }
    : undefined;
}

function parseRenderIdentity(
  value: unknown,
  label: string,
  errors: string[],
): RenderConfigurationIdentity | undefined {
  const record = parseRecord(value, label, errors);
  if (!record) return undefined;
  addUnknownKeyErrors(
    record,
    [
      "rendererId",
      "rendererVersion",
      "renderDigestSha256",
      "configurationSha256",
    ],
    label,
    errors,
  );
  const rendererId = parseIdentifier(
    record.rendererId,
    `${label}.rendererId`,
    errors,
  );
  const rendererVersion = parsePositiveSafeInteger(
    record.rendererVersion,
    `${label}.rendererVersion`,
    errors,
  );
  const renderDigestSha256 = parseSha256(
    record.renderDigestSha256,
    `${label}.renderDigestSha256`,
    errors,
  );
  const configurationSha256 = parseSha256(
    record.configurationSha256,
    `${label}.configurationSha256`,
    errors,
  );
  return rendererId
      && rendererVersion
      && renderDigestSha256
      && configurationSha256
    ? {
      rendererId,
      rendererVersion,
      renderDigestSha256,
      configurationSha256,
    }
    : undefined;
}

function parseSourceIdentity(
  value: unknown,
  label: string,
  errors: string[],
): RenderSourceIdentity | undefined {
  const record = parseRecord(value, label, errors);
  if (!record) return undefined;
  addUnknownKeyErrors(
    record,
    ["sourceId", "mediaSha256", "bytes", "ffprobeDigestSha256"],
    label,
    errors,
  );
  const sourceId = parseIdentifier(
    record.sourceId,
    `${label}.sourceId`,
    errors,
  );
  const mediaSha256 = parseSha256(
    record.mediaSha256,
    `${label}.mediaSha256`,
    errors,
  );
  const bytes = parsePositiveSafeInteger(
    record.bytes,
    `${label}.bytes`,
    errors,
  );
  const ffprobeDigestSha256 = parseSha256(
    record.ffprobeDigestSha256,
    `${label}.ffprobeDigestSha256`,
    errors,
  );
  return sourceId && mediaSha256 && bytes && ffprobeDigestSha256
    ? { sourceId, mediaSha256, bytes, ffprobeDigestSha256 }
    : undefined;
}

function parseOutputIdentity(
  value: unknown,
  label: string,
  errors: string[],
): RenderAttestedOutput | undefined {
  const record = parseRecord(value, label, errors);
  if (!record) return undefined;
  addUnknownKeyErrors(
    record,
    ["mediaSha256", "bytes", "ffprobeDigestSha256"],
    label,
    errors,
  );
  const mediaSha256 = parseSha256(
    record.mediaSha256,
    `${label}.mediaSha256`,
    errors,
  );
  const bytes = parsePositiveSafeInteger(
    record.bytes,
    `${label}.bytes`,
    errors,
  );
  const ffprobeDigestSha256 = parseSha256(
    record.ffprobeDigestSha256,
    `${label}.ffprobeDigestSha256`,
    errors,
  );
  return mediaSha256 && bytes && ffprobeDigestSha256
    ? { mediaSha256, bytes, ffprobeDigestSha256 }
    : undefined;
}

function parseRequestPayload(
  value: unknown,
  errors: string[],
): RenderAttestationRequestPayload | undefined {
  const record = parseRecord(value, "request", errors);
  if (!record) return undefined;
  addUnknownKeyErrors(
    record,
    ["schemaVersion", "requestId", "requestedAt", "executor", "inputs"],
    "request",
    errors,
  );
  if (record.schemaVersion !== RENDER_ATTESTATION_REQUEST_SCHEMA) {
    errors.push(
      `request.schemaVersion 必须为 ${RENDER_ATTESTATION_REQUEST_SCHEMA}。`,
    );
  }
  const requestId = parseIdentifier(
    record.requestId,
    "request.requestId",
    errors,
  );
  const requestedAt = parseIsoTimestamp(
    record.requestedAt,
    "request.requestedAt",
    errors,
  );
  const executor = parseExecutorIdentity(
    record.executor,
    "request.executor",
    errors,
  );
  const inputs = parseRecord(record.inputs, "request.inputs", errors);
  let plan: RenderPlanIdentity | undefined;
  let render: RenderConfigurationIdentity | undefined;
  let sources: RenderSourceIdentity[] | undefined;
  if (inputs) {
    addUnknownKeyErrors(
      inputs,
      ["plan", "render", "sources"],
      "request.inputs",
      errors,
    );
    plan = parsePlanIdentity(inputs.plan, "request.inputs.plan", errors);
    render = parseRenderIdentity(
      inputs.render,
      "request.inputs.render",
      errors,
    );
    const sourceItems = parseDenseArray(
      inputs.sources,
      "request.inputs.sources",
      errors,
    );
    if (sourceItems && sourceItems.length === 0) {
      errors.push("request.inputs.sources 必须是非空数组。");
    } else if (sourceItems) {
      const parsedSources = sourceItems.map((source, index) =>
        parseSourceIdentity(
          source,
          `request.inputs.sources[${index}]`,
          errors,
        )
      );
      if (parsedSources.every(
        (source): source is RenderSourceIdentity => source !== undefined,
      )) {
        sources = parsedSources;
        const sourceIds = sources.map((source) => source.sourceId);
        if (new Set(sourceIds).size !== sourceIds.length) {
          errors.push("request.inputs.sources 包含重复 sourceId。");
        }
        const mediaIdentities = new Map<string, RenderSourceIdentity>();
        for (const source of sources) {
          const prior = mediaIdentities.get(source.mediaSha256);
          if (prior) {
            if (
              prior.bytes === source.bytes
              && prior.ffprobeDigestSha256 === source.ffprobeDigestSha256
            ) {
              errors.push(
                "request.inputs.sources 包含由不同 sourceId 重复声明的媒体身份。",
              );
            } else {
              errors.push(
                "request.inputs.sources 对同一 mediaSha256 声明了冲突身份。",
              );
            }
          } else {
            mediaIdentities.set(source.mediaSha256, source);
          }
        }
        const sortedIds = [...sourceIds].sort(compareCanonicalStrings);
        if (JSON.stringify(sourceIds) !== JSON.stringify(sortedIds)) {
          errors.push(
            "request.inputs.sources 必须按 sourceId 升序 canonical 排列。",
          );
        }
      }
    }
  }
  return record.schemaVersion === RENDER_ATTESTATION_REQUEST_SCHEMA
      && requestId
      && requestedAt
      && executor
      && plan
      && render
      && sources
    ? {
      schemaVersion: RENDER_ATTESTATION_REQUEST_SCHEMA,
      requestId,
      requestedAt,
      executor,
      inputs: { plan, render, sources },
    }
    : undefined;
}

export function inspectRenderAttestationRequest(
  value: unknown,
): RenderAttestationValidation<RenderAttestationRequest> {
  const errors: string[] = [];
  const record = parseRecord(value, "request envelope", errors);
  if (!record) return { valid: false, errors };
  addUnknownKeyErrors(
    record,
    [
      "schemaVersion",
      "requestId",
      "requestedAt",
      "executor",
      "inputs",
      "requestDigestSha256",
    ],
    "request envelope",
    errors,
  );
  const payload = parseRequestPayload({
    schemaVersion: record.schemaVersion,
    requestId: record.requestId,
    requestedAt: record.requestedAt,
    executor: record.executor,
    inputs: record.inputs,
  }, errors);
  const requestDigestSha256 = parseSha256(
    record.requestDigestSha256,
    "request.requestDigestSha256",
    errors,
  );
  if (
    payload
    && requestDigestSha256
    && digestRenderAttestationRequest(payload) !== requestDigestSha256
  ) {
    errors.push("requestDigestSha256 与 canonical request 不一致。");
  }
  return errors.length === 0 && payload && requestDigestSha256
    ? {
      valid: true,
      value: { ...payload, requestDigestSha256 },
      errors: [],
    }
    : { valid: false, errors };
}

export function createRenderAttestationRequest(
  input: Omit<RenderAttestationRequestPayload, "schemaVersion">,
): RenderAttestationRequest {
  const payload: RenderAttestationRequestPayload = {
    schemaVersion: RENDER_ATTESTATION_REQUEST_SCHEMA,
    requestId: input.requestId,
    requestedAt: input.requestedAt,
    executor: { ...input.executor },
    inputs: {
      plan: { ...input.inputs.plan },
      render: { ...input.inputs.render },
      sources: input.inputs.sources
        .map((source) => ({ ...source }))
        .sort((left, right) =>
          compareCanonicalStrings(left.sourceId, right.sourceId)
        ),
    },
  };
  const request: RenderAttestationRequest = {
    ...payload,
    requestDigestSha256: digestRenderAttestationRequest(payload),
  };
  const inspection = inspectRenderAttestationRequest(request);
  if (!inspection.valid) {
    throw new Error(inspection.errors.join("；"));
  }
  return inspection.value;
}

function parseReceiptPayload(
  value: unknown,
  errors: string[],
): RenderAttestationReceiptPayload | undefined {
  const record = parseRecord(value, "receipt", errors);
  if (!record) return undefined;
  addUnknownKeyErrors(
    record,
    [
      "schemaVersion",
      "requestId",
      "requestDigestSha256",
      "executor",
      "output",
      "startedAt",
      "completedAt",
    ],
    "receipt",
    errors,
  );
  if (record.schemaVersion !== RENDER_ATTESTATION_RECEIPT_SCHEMA) {
    errors.push(
      `receipt.schemaVersion 必须为 ${RENDER_ATTESTATION_RECEIPT_SCHEMA}。`,
    );
  }
  const requestId = parseIdentifier(
    record.requestId,
    "receipt.requestId",
    errors,
  );
  const requestDigestSha256 = parseSha256(
    record.requestDigestSha256,
    "receipt.requestDigestSha256",
    errors,
  );
  const executor = parseExecutorIdentity(
    record.executor,
    "receipt.executor",
    errors,
  );
  const output = parseOutputIdentity(
    record.output,
    "receipt.output",
    errors,
  );
  const startedAt = parseIsoTimestamp(
    record.startedAt,
    "receipt.startedAt",
    errors,
  );
  const completedAt = parseIsoTimestamp(
    record.completedAt,
    "receipt.completedAt",
    errors,
  );
  if (
    startedAt
    && completedAt
    && Date.parse(completedAt) < Date.parse(startedAt)
  ) {
    errors.push("receipt.completedAt 早于 startedAt。");
  }
  return record.schemaVersion === RENDER_ATTESTATION_RECEIPT_SCHEMA
      && requestId
      && requestDigestSha256
      && executor
      && output
      && startedAt
      && completedAt
    ? {
      schemaVersion: RENDER_ATTESTATION_RECEIPT_SCHEMA,
      requestId,
      requestDigestSha256,
      executor,
      output,
      startedAt,
      completedAt,
    }
    : undefined;
}

function parseCanonicalBase64Signature(
  value: unknown,
  label: string,
  errors: string[],
): string | undefined {
  if (
    typeof value !== "string"
    || !/^[A-Za-z0-9+/]+={0,2}$/.test(value)
  ) {
    errors.push(`${label} 必须是 canonical Base64。`);
    return undefined;
  }
  const bytes = Buffer.from(value, "base64");
  if (bytes.length !== 64 || bytes.toString("base64") !== value) {
    errors.push(`${label} 必须是 64-byte Ed25519 signature。`);
    return undefined;
  }
  return value;
}

function inspectSignedReceipt(
  value: unknown,
): RenderAttestationValidation<SignedRenderAttestationReceipt> {
  const errors: string[] = [];
  const record = parseRecord(value, "signed receipt", errors);
  if (!record) return { valid: false, errors };
  addUnknownKeyErrors(
    record,
    ["receipt", "receiptDigestSha256", "signature"],
    "signed receipt",
    errors,
  );
  const receipt = parseReceiptPayload(record.receipt, errors);
  const receiptDigestSha256 = parseSha256(
    record.receiptDigestSha256,
    "receiptDigestSha256",
    errors,
  );
  if (
    receipt
    && receiptDigestSha256
    && digestRenderAttestationReceipt(receipt) !== receiptDigestSha256
  ) {
    errors.push("receiptDigestSha256 与 canonical receipt 不一致。");
  }
  const signatureRecord = parseRecord(
    record.signature,
    "signature",
    errors,
  );
  let keyId: string | undefined;
  let valueBase64: string | undefined;
  if (signatureRecord) {
    addUnknownKeyErrors(
      signatureRecord,
      ["algorithm", "keyId", "valueBase64"],
      "signature",
      errors,
    );
    if (
      signatureRecord.algorithm
      !== RENDER_ATTESTATION_SIGNATURE_ALGORITHM
    ) {
      errors.push(
        `signature.algorithm 必须为 ${RENDER_ATTESTATION_SIGNATURE_ALGORITHM}。`,
      );
    }
    keyId = parseIdentifier(
      signatureRecord.keyId,
      "signature.keyId",
      errors,
    );
    valueBase64 = parseCanonicalBase64Signature(
      signatureRecord.valueBase64,
      "signature.valueBase64",
      errors,
    );
  }
  return errors.length === 0
      && receipt
      && receiptDigestSha256
      && keyId
      && valueBase64
    ? {
      valid: true,
      value: {
        receipt,
        receiptDigestSha256,
        signature: {
          algorithm: RENDER_ATTESTATION_SIGNATURE_ALGORITHM,
          keyId,
          valueBase64,
        },
      },
      errors: [],
    }
    : { valid: false, errors };
}

function privateEd25519Key(value: RenderAttestationPrivateKey): KeyObject {
  const key = value instanceof KeyObject ? value : createPrivateKey(value);
  if (key.type !== "private" || key.asymmetricKeyType !== "ed25519") {
    throw new Error("签名密钥必须是 Ed25519 private key。");
  }
  return key;
}

function publicEd25519Key(value: RenderAttestationPublicKey): KeyObject {
  if (
    !(value instanceof KeyObject)
    && Buffer.from(value).toString("utf8").includes("PRIVATE KEY")
  ) {
    throw new Error("受信密钥必须是 public key，不能加载 private key。");
  }
  const key = value instanceof KeyObject ? value : createPublicKey(value);
  if (key.type !== "public" || key.asymmetricKeyType !== "ed25519") {
    throw new Error("受信密钥必须是 Ed25519 public key。");
  }
  return key;
}

type ValidatedTrustedRenderExecutorKey = {
  keyId: string;
  executor: RenderExecutorIdentity;
  publicKey: KeyObject;
};

function parseTrustedRenderExecutorKeys(
  value: unknown,
  errors: string[],
): ValidatedTrustedRenderExecutorKey[] {
  const entries = parseDenseArray(value, "trustedPublicKeys", errors);
  if (!entries) return [];
  const parsed: ValidatedTrustedRenderExecutorKey[] = [];
  const keyIds = new Set<string>();
  entries.forEach((entry, index) => {
    const label = `trustedPublicKeys[${index}]`;
    const record = parseRecord(entry, label, errors);
    if (!record) return;
    addUnknownKeyErrors(
      record,
      ["keyId", "executor", "publicKey"],
      label,
      errors,
    );
    const keyId = parseIdentifier(
      record.keyId,
      `${label}.keyId`,
      errors,
    );
    const executor = parseExecutorIdentity(
      record.executor,
      `${label}.executor`,
      errors,
    );
    let publicKey: KeyObject | undefined;
    try {
      publicKey = publicEd25519Key(
        record.publicKey as RenderAttestationPublicKey,
      );
    } catch (error) {
      errors.push(
        `受信公钥无效：${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
    if (keyId) {
      if (keyIds.has(keyId)) {
        errors.push(`受信 keyId 重复：${keyId}。`);
      }
      keyIds.add(keyId);
    }
    if (keyId && executor && publicKey) {
      parsed.push({ keyId, executor, publicKey });
    }
  });
  return parsed;
}

function sameCanonicalIdentity(left: unknown, right: unknown): boolean {
  try {
    return canonicalRenderAttestationJson(left)
      === canonicalRenderAttestationJson(right);
  } catch {
    return false;
  }
}

export function signRenderAttestationReceipt(input: {
  request: RenderAttestationRequest;
  output: RenderAttestedOutput;
  startedAt: string;
  completedAt: string;
  keyId: string;
  privateKey: RenderAttestationPrivateKey;
}): SignedRenderAttestationReceipt {
  const requestInspection = inspectRenderAttestationRequest(input.request);
  if (!requestInspection.valid) {
    throw new Error(requestInspection.errors.join("；"));
  }
  const errors: string[] = [];
  const output = parseOutputIdentity(input.output, "output", errors);
  const keyId = parseIdentifier(input.keyId, "keyId", errors);
  const startedAt = parseIsoTimestamp(input.startedAt, "startedAt", errors);
  const completedAt = parseIsoTimestamp(
    input.completedAt,
    "completedAt",
    errors,
  );
  if (
    startedAt
    && Date.parse(startedAt)
      < Date.parse(requestInspection.value.requestedAt)
  ) {
    errors.push("startedAt 早于 request.requestedAt。");
  }
  if (
    startedAt
    && completedAt
    && Date.parse(completedAt) < Date.parse(startedAt)
  ) {
    errors.push("completedAt 早于 startedAt。");
  }
  if (errors.length > 0 || !output || !keyId || !startedAt || !completedAt) {
    throw new Error(errors.join("；"));
  }
  const receipt: RenderAttestationReceiptPayload = {
    schemaVersion: RENDER_ATTESTATION_RECEIPT_SCHEMA,
    requestId: requestInspection.value.requestId,
    requestDigestSha256: requestInspection.value.requestDigestSha256,
    executor: { ...requestInspection.value.executor },
    output,
    startedAt,
    completedAt,
  };
  const receiptDigestSha256 = digestRenderAttestationReceipt(receipt);
  const signature = cryptoSign(
    null,
    receiptSignatureMessage(receiptDigestSha256, keyId),
    privateEd25519Key(input.privateKey),
  );
  return {
    receipt,
    receiptDigestSha256,
    signature: {
      algorithm: RENDER_ATTESTATION_SIGNATURE_ALGORITHM,
      keyId,
      valueBase64: signature.toString("base64"),
    },
  };
}

export function verifyRenderAttestationReceipt(input: {
  request: unknown;
  signedReceipt: unknown;
  observedOutput: unknown;
  trustedPublicKeys: readonly TrustedRenderExecutorKey[];
}): RenderAttestationVerification {
  const errors: string[] = [];
  const requestInspection = inspectRenderAttestationRequest(input.request);
  if (!requestInspection.valid) {
    errors.push(...requestInspection.errors);
  }
  const receiptInspection = inspectSignedReceipt(input.signedReceipt);
  if (!receiptInspection.valid) {
    errors.push(...receiptInspection.errors);
  }
  const outputErrors: string[] = [];
  const observedOutput = parseOutputIdentity(
    input.observedOutput,
    "observedOutput",
    outputErrors,
  );
  errors.push(...outputErrors);

  const trustedPublicKeys = parseTrustedRenderExecutorKeys(
    input.trustedPublicKeys,
    errors,
  );

  if (requestInspection.valid && receiptInspection.valid) {
    const request = requestInspection.value;
    const signed = receiptInspection.value;
    if (
      signed.receipt.requestId !== request.requestId
      || signed.receipt.requestDigestSha256 !== request.requestDigestSha256
    ) {
      errors.push("receipt 未绑定当前 request。");
    }
    if (!sameCanonicalIdentity(signed.receipt.executor, request.executor)) {
      errors.push("receipt executor 与 request executor 不一致。");
    }
    if (
      Date.parse(signed.receipt.startedAt) < Date.parse(request.requestedAt)
    ) {
      errors.push("receipt.startedAt 早于 request.requestedAt。");
    }
    if (
      observedOutput
      && !sameCanonicalIdentity(signed.receipt.output, observedOutput)
    ) {
      errors.push("receipt output 与实测媒体/FFprobe 身份不一致。");
    }

    const trustedEntries = trustedPublicKeys.filter(
      (trusted) => trusted.keyId === signed.signature.keyId,
    );
    if (trustedEntries.length !== 1) {
      errors.push(`签名 keyId ${signed.signature.keyId} 不在唯一受信集合中。`);
    } else {
      const trusted = trustedEntries[0];
      if (!sameCanonicalIdentity(trusted.executor, request.executor)) {
        errors.push("受信 key 未授权当前 executor 身份。");
      } else {
        try {
          const signature = Buffer.from(
            signed.signature.valueBase64,
            "base64",
          );
          if (!cryptoVerify(
            null,
            receiptSignatureMessage(
              signed.receiptDigestSha256,
              signed.signature.keyId,
            ),
            trusted.publicKey,
            signature,
          )) {
            errors.push("Ed25519 signature 校验失败。");
          }
        } catch (error) {
          errors.push(
            `受信公钥无效：${
              error instanceof Error ? error.message : String(error)
            }`,
          );
        }
      }
    }
  }

  const valid = errors.length === 0
    && requestInspection.valid
    && receiptInspection.valid
    && observedOutput !== undefined;
  return {
    valid,
    errors,
    ...(requestInspection.valid
      ? {
        requestDigestSha256:
          requestInspection.value.requestDigestSha256,
        executorId: requestInspection.value.executor.executorId,
      }
      : {}),
    ...(receiptInspection.valid
      ? {
        receiptDigestSha256:
          receiptInspection.value.receiptDigestSha256,
        signerKeyId: receiptInspection.value.signature.keyId,
        output: receiptInspection.value.receipt.output,
      }
      : {}),
  };
}
