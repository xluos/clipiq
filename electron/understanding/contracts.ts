import { createHash } from "node:crypto";
import type {
  UnderstandingCapability,
  UnderstandingSourceFingerprint,
} from "../../src/types";

export type UnderstandingCapabilityArtifact = {
  capability: UnderstandingCapability;
  version: string;
  cacheKey: string;
  path: string;
  status: "completed" | "failed" | "skipped";
  modelId?: string;
  generatedAt: string;
  errorMessage?: string;
};

export type UnderstandingArtifactManifest = {
  schemaVersion: 1;
  understandingId: string;
  videoId: string;
  pipelineVersion: string;
  sourceFingerprint: UnderstandingSourceFingerprint;
  artifacts: Partial<Record<UnderstandingCapability, UnderstandingCapabilityArtifact>>;
  createdAt: string;
  updatedAt: string;
};

export type CapabilityCacheKeyInput = {
  sourceFingerprint: UnderstandingSourceFingerprint;
  proxyVersion?: string;
  capability: UnderstandingCapability;
  capabilityVersion: string;
  modelId?: string;
  modelVersion?: string;
  promptVersion?: string;
  schemaVersion?: number;
  options?: Record<string, unknown>;
};

function stableValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stableValue);
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([key, child]) => [key, stableValue(child)]),
    );
  }
  return value;
}

export function createCapabilityCacheKey(input: CapabilityCacheKeyInput): string {
  const payload = JSON.stringify(stableValue(input));
  return createHash("sha256").update(payload).digest("hex");
}

export function createUnderstandingArtifactManifest(input: {
  understandingId: string;
  videoId: string;
  pipelineVersion: string;
  sourceFingerprint: UnderstandingSourceFingerprint;
  generatedAt?: string;
}): UnderstandingArtifactManifest {
  const now = input.generatedAt || new Date().toISOString();
  return {
    schemaVersion: 1,
    understandingId: input.understandingId,
    videoId: input.videoId,
    pipelineVersion: input.pipelineVersion,
    sourceFingerprint: input.sourceFingerprint,
    artifacts: {},
    createdAt: now,
    updatedAt: now,
  };
}

export function mergeCapabilityArtifact(
  manifest: UnderstandingArtifactManifest,
  artifact: UnderstandingCapabilityArtifact,
): UnderstandingArtifactManifest {
  return {
    ...manifest,
    artifacts: {
      ...manifest.artifacts,
      [artifact.capability]: artifact,
    },
    updatedAt: artifact.generatedAt,
  };
}

export function validateUnderstandingArtifactManifest(
  value: unknown,
): value is UnderstandingArtifactManifest {
  if (!value || typeof value !== "object") return false;
  const manifest = value as Partial<UnderstandingArtifactManifest>;
  return manifest.schemaVersion === 1
    && typeof manifest.understandingId === "string"
    && typeof manifest.videoId === "string"
    && typeof manifest.pipelineVersion === "string"
    && Boolean(manifest.sourceFingerprint)
    && typeof manifest.artifacts === "object"
    && typeof manifest.createdAt === "string"
    && typeof manifest.updatedAt === "string";
}
