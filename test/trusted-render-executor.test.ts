import { createHash, generateKeyPairSync } from "node:crypto";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { EditPlan } from "../src/types";
import {
  canonicalRenderAttestationJson,
  createRenderAttestationRequest,
  verifyRenderAttestationReceipt,
  type RenderAttestationRequest,
  type RenderExecutorIdentity,
} from "../electron/editorial/render-attestation";
import {
  InMemoryTrustedRenderRequestLedger,
  executeTrustedRender,
  type TrustedRenderAdapter,
  type TrustedRenderExecutorInput,
  type TrustedRenderOutputMeasurer,
  type TrustedRenderRequestLedger,
} from "../electron/editorial/trusted-render-executor";
import {
  PROXY_RENDERER_ID,
  PROXY_RENDERER_VERSION,
  PROXY_RENDER_PREFLIGHT_SCHEMA,
  renderAttestationInputsFromProxyPreflight,
  type ProxyRenderManifest,
  type ProxyRenderPreflightIdentity,
} from "../electron/editing/proxy-renderer";

const FFPROBE_DIGEST = "f".repeat(64);
const EXECUTOR: RenderExecutorIdentity = {
  executorId: "trusted-render-fixture",
  executorVersion: "fixture-v1",
  buildSha256: "a".repeat(64),
  configurationSha256: "b".repeat(64),
};
const REQUESTED_AT = "2026-07-26T02:00:00.000Z";
const NOW = Date.parse("2026-07-26T02:00:01.000Z");

function canonicalSha256(value: unknown): string {
  return createHash("sha256")
    .update(canonicalRenderAttestationJson(value), "utf8")
    .digest("hex");
}

function bytesSha256(value: Buffer): string {
  return createHash("sha256").update(value).digest("hex");
}

function fakePlan(id = "plan-a"): EditPlan {
  return {
    id,
    version: 1,
    status: "validated",
  } as EditPlan;
}

function makePreflight(
  plan: EditPlan,
  patch: {
    quality?: "proxy" | "final";
    width?: number;
    sourceMediaSha256?: string;
  } = {},
): ProxyRenderPreflightIdentity {
  const configuration = {
    quality: patch.quality || "proxy",
    width: patch.width || 1280,
    height: 720,
    fps: 30,
    subtitleMode: "none" as const,
    rendererVersion: PROXY_RENDERER_VERSION,
  };
  const planIdentity = {
    planId: plan.id,
    planVersion: plan.version,
    planSha256: canonicalSha256({
      planId: plan.id,
      planVersion: plan.version,
    }),
  };
  const sources = [{
    sourceId: "source-a",
    mediaSha256: patch.sourceMediaSha256 || "c".repeat(64),
    bytes: 64,
    ffprobeDigestSha256: "d".repeat(64),
  }];
  const configurationSha256 = canonicalSha256(configuration);
  const assets: [] = [];
  const renderDigestSha256 = canonicalSha256({
    plan: planIdentity,
    rendererId: PROXY_RENDERER_ID,
    configuration,
    configurationSha256,
    sources,
    assets,
  });
  return {
    schemaVersion: PROXY_RENDER_PREFLIGHT_SCHEMA,
    plan: planIdentity,
    render: {
      rendererId: PROXY_RENDERER_ID,
      rendererVersion: PROXY_RENDERER_VERSION,
      renderDigestSha256,
      configurationSha256,
    },
    configuration,
    sources,
    sourceBindings: {
      "source-a": path.join(os.tmpdir(), "source-a.mp4"),
    },
    assets,
  };
}

function makeRequest(
  preflight: ProxyRenderPreflightIdentity,
  requestId = "request-a",
  executor = EXECUTOR,
): RenderAttestationRequest {
  return createRenderAttestationRequest({
    requestId,
    requestedAt: REQUESTED_AT,
    executor,
    inputs: renderAttestationInputsFromProxyPreflight(preflight),
  });
}

function makeManifest(input: {
  preflight: ProxyRenderPreflightIdentity;
  outputPath: string;
  output: Buffer;
}): ProxyRenderManifest {
  return {
    version: 1,
    planId: input.preflight.plan.planId,
    planVersion: input.preflight.plan.planVersion,
    planDigest: input.preflight.plan.planSha256,
    renderDigest: input.preflight.render.renderDigestSha256,
    rendererId: PROXY_RENDERER_ID,
    rendererVersion: PROXY_RENDERER_VERSION,
    renderConfigurationSha256:
      input.preflight.render.configurationSha256,
    renderSourceIdentities:
      input.preflight.sources.map((source) => ({ ...source })),
    outputPath: input.outputPath,
    outputSha256: bytesSha256(input.output),
    outputBytes: input.output.length,
    durationUs: 1_000_000,
    width: input.preflight.configuration.width,
    height: input.preflight.configuration.height,
    fps: input.preflight.configuration.fps,
    subtitleMode: input.preflight.configuration.subtitleMode,
    quality: input.preflight.configuration.quality,
    cacheHits: 0,
    renderedSegments: 1,
    createdAt: NOW,
  };
}

type FakeRendererOptions = {
  preflight?: (plan: EditPlan) => ProxyRenderPreflightIdentity;
  beforeWrite?: () => Promise<void>;
  failRender?: () => Error | undefined;
  mutateManifest?: (manifest: ProxyRenderManifest) => void;
};

function makeRenderer(options: FakeRendererOptions = {}): {
  adapter: TrustedRenderAdapter;
  preflightCalls: ReturnType<typeof vi.fn>;
  renderCalls: ReturnType<typeof vi.fn>;
} {
  const preflightCalls = vi.fn();
  const renderCalls = vi.fn();
  const output = Buffer.from("trusted-render-output");
  return {
    preflightCalls,
    renderCalls,
    adapter: {
      async preflight({ plan }) {
        preflightCalls(plan.id);
        return structuredClone(
          options.preflight?.(plan) || makePreflight(plan),
        );
      },
      async render(input) {
        renderCalls(input.plan.id);
        const failure = options.failRender?.();
        if (failure) throw failure;
        await options.beforeWrite?.();
        await fs.mkdir(input.outputRoot, { recursive: true });
        await fs.mkdir(input.cacheRoot, { recursive: true });
        const outputPath = path.resolve(
          input.outputRoot,
          `${input.plan.id}.mp4`,
        );
        await fs.writeFile(outputPath, output);
        const manifest = makeManifest({
          preflight: input.attestedPreflight,
          outputPath,
          output,
        });
        options.mutateManifest?.(manifest);
        return manifest;
      },
    },
  };
}

const measureOutput: TrustedRenderOutputMeasurer = async ({
  outputPath,
}) => {
  const output = await fs.readFile(outputPath);
  return {
    mediaSha256: bytesSha256(output),
    bytes: output.length,
    ffprobeDigestSha256: FFPROBE_DIGEST,
  };
};

function trackingLedger(): {
  ledger: TrustedRenderRequestLedger;
  reserveCalls: ReturnType<typeof vi.fn>;
} {
  const delegate = new InMemoryTrustedRenderRequestLedger();
  const reserveCalls = vi.fn();
  return {
    reserveCalls,
    ledger: {
      async reserve(input) {
        reserveCalls(input.requestId);
        return delegate.reserve(input);
      },
      commit: (reservation, value) =>
        delegate.commit(reservation, value),
      release: (reservation) => delegate.release(reservation),
    },
  };
}

describe("trusted render executor core", () => {
  let root = "";
  let outputRoot = "";
  let cacheRoot = "";
  let privatePem = "";
  let publicPem = "";

  beforeEach(async () => {
    root = await fs.mkdtemp(
      path.join(os.tmpdir(), "clipiq-trusted-render-"),
    );
    outputRoot = path.join(root, "output");
    cacheRoot = path.join(root, "cache");
    await Promise.all([
      fs.mkdir(outputRoot),
      fs.mkdir(cacheRoot),
    ]);
    const pair = generateKeyPairSync("ed25519");
    privatePem = pair.privateKey.export({
      type: "pkcs8",
      format: "pem",
    }).toString();
    publicPem = pair.publicKey.export({
      type: "spki",
      format: "pem",
    }).toString();
  });

  afterEach(async () => {
    if (root) await fs.rm(root, { recursive: true, force: true });
  });

  function baseInput(patch: Partial<TrustedRenderExecutorInput> = {}):
  TrustedRenderExecutorInput {
    const plan = fakePlan();
    const preflight = makePreflight(plan);
    const renderer = makeRenderer();
    return {
      request: makeRequest(preflight),
      plan,
      executorIdentity: { ...EXECUTOR },
      signing: {
        keyId: "trusted-key-v1",
        privateKey: privatePem,
      },
      outputRoot,
      cacheRoot,
      renderer: renderer.adapter,
      measureOutput,
      ledger: new InMemoryTrustedRenderRequestLedger(),
      now: () => NOW,
      ...patch,
    };
  }

  it("signs only a fully reconciled manifest/output chain with external trust", async () => {
    const input = baseInput();
    const result = await executeTrustedRender(input);
    const verification = verifyRenderAttestationReceipt({
      request: input.request,
      signedReceipt: result.signedReceipt,
      observedOutput: result.observedOutput,
      trustedPublicKeys: [{
        keyId: "trusted-key-v1",
        executor: EXECUTOR,
        publicKey: publicPem,
      }],
    });

    expect(verification).toMatchObject({
      valid: true,
      output: result.observedOutput,
      signerKeyId: "trusted-key-v1",
    });
    expect(result.manifest.outputSha256)
      .toBe(result.observedOutput.mediaSha256);
    const serialized = JSON.stringify(result);
    expect(serialized).not.toContain(privatePem);
    expect(serialized).not.toContain(publicPem);
    expect(serialized).not.toContain("PRIVATE KEY");
    expect(serialized).not.toContain("PUBLIC KEY");
    expect(serialized).not.toContain('"privateKey"');
    expect(serialized).not.toContain('"publicKey"');
  });

  it("strictly rejects a malformed request before preflight or writes", async () => {
    const renderer = makeRenderer();
    const valid = makeRequest(makePreflight(fakePlan()));
    const input = baseInput({
      request: {
        ...valid,
        requestDigestSha256: "0".repeat(64),
      },
      renderer: renderer.adapter,
    });

    await expect(executeTrustedRender(input))
      .rejects.toThrow(/invalid render attestation request/);
    expect(renderer.preflightCalls).not.toHaveBeenCalled();
    expect(renderer.renderCalls).not.toHaveBeenCalled();
    expect(await fs.readdir(outputRoot)).toEqual([]);
    expect(await fs.readdir(cacheRoot)).toEqual([]);
  });

  it("does not let a request self-select a different executor identity", async () => {
    const renderer = makeRenderer();
    const preflight = makePreflight(fakePlan());
    const request = makeRequest(preflight, "executor-selection", {
      ...EXECUTOR,
      executorId: "request-selected-executor",
    });

    await expect(executeTrustedRender(baseInput({
      request,
      renderer: renderer.adapter,
    }))).rejects.toThrow(/fixed identity/);
    expect(renderer.preflightCalls).not.toHaveBeenCalled();
    expect(renderer.renderCalls).not.toHaveBeenCalled();
  });

  it("rejects plan, source, and configuration drift before reserve/render", async () => {
    const cases: Array<{
      name: string;
      plan: EditPlan;
      preflight: (plan: EditPlan) => ProxyRenderPreflightIdentity;
    }> = [
      {
        name: "plan",
        plan: fakePlan("plan-drifted"),
        preflight: (plan) => makePreflight(plan),
      },
      {
        name: "source",
        plan: fakePlan(),
        preflight: (plan) => makePreflight(plan, {
          sourceMediaSha256: "e".repeat(64),
        }),
      },
      {
        name: "configuration",
        plan: fakePlan(),
        preflight: (plan) => makePreflight(plan, {
          quality: "final",
          width: 1920,
        }),
      },
    ];
    const request = makeRequest(makePreflight(fakePlan()), "drift-request");

    for (const current of cases) {
      const caseOutput = path.join(root, `output-${current.name}`);
      const caseCache = path.join(root, `cache-${current.name}`);
      const renderer = makeRenderer({ preflight: current.preflight });
      const tracked = trackingLedger();
      await expect(executeTrustedRender(baseInput({
        request,
        plan: current.plan,
        outputRoot: caseOutput,
        cacheRoot: caseCache,
        renderer: renderer.adapter,
        ledger: tracked.ledger,
      }))).rejects.toThrow(/request plan\/render\/source identities/);
      expect(renderer.renderCalls).not.toHaveBeenCalled();
      expect(tracked.reserveCalls).not.toHaveBeenCalled();
      await expect(fs.stat(caseOutput)).rejects.toThrow();
      await expect(fs.stat(caseCache)).rejects.toThrow();
    }
  });

  it("rejects a self-consistent preflight whose configuration hash drifted", async () => {
    const renderer = makeRenderer({
      preflight: (plan) => {
        const value = makePreflight(plan);
        return {
          ...value,
          configuration: {
            ...value.configuration,
            width: value.configuration.width + 1,
          },
        };
      },
    });
    const tracked = trackingLedger();

    await expect(executeTrustedRender(baseInput({
      renderer: renderer.adapter,
      ledger: tracked.ledger,
    }))).rejects.toThrow(/configuration digest drifted/);
    expect(renderer.renderCalls).not.toHaveBeenCalled();
    expect(tracked.reserveCalls).not.toHaveBeenCalled();
  });

  it("requires controlled roots to exist before reserving or rendering", async () => {
    await Promise.all([
      fs.rmdir(outputRoot),
      fs.rmdir(cacheRoot),
    ]);
    const renderer = makeRenderer();
    const tracked = trackingLedger();

    await expect(executeTrustedRender(baseInput({
      renderer: renderer.adapter,
      ledger: tracked.ledger,
    }))).rejects.toThrow(/existing ordinary directory/);
    expect(tracked.reserveCalls).not.toHaveBeenCalled();
    expect(renderer.renderCalls).not.toHaveBeenCalled();
  });

  it("rejects manifest and measured output drift, then releases for retry", async () => {
    let corruptManifest = true;
    const renderer = makeRenderer({
      mutateManifest: (manifest) => {
        if (corruptManifest) manifest.outputSha256 = "0".repeat(64);
      },
    });
    const ledger = new InMemoryTrustedRenderRequestLedger();
    const input = baseInput({
      renderer: renderer.adapter,
      ledger,
    });

    await expect(executeTrustedRender(input))
      .rejects.toThrow(/manifest output identity/);
    corruptManifest = false;
    await expect(executeTrustedRender(input)).resolves.toMatchObject({
      signedReceipt: {
        signature: { keyId: "trusted-key-v1" },
      },
    });
  });

  it("detects output byte drift during independent FFprobe measurement", async () => {
    let mutateOnce = true;
    const driftingMeasurement: TrustedRenderOutputMeasurer = async ({
      outputPath,
    }) => {
      if (mutateOnce) {
        mutateOnce = false;
        const current = await fs.readFile(outputPath);
        current[0] ^= 1;
        await fs.writeFile(outputPath, current);
      }
      return measureOutput({ outputPath });
    };
    const renderer = makeRenderer();

    await expect(executeTrustedRender(baseInput({
      renderer: renderer.adapter,
      measureOutput: driftingMeasurement,
    }))).rejects.toThrow(/output bytes changed/);
  });

  it("rejects a same-byte output path replacement during measurement", async () => {
    const replacingMeasurement: TrustedRenderOutputMeasurer = async ({
      outputPath,
    }) => {
      const originalPath = `${outputPath}.opened`;
      const replacementPath = `${outputPath}.replacement`;
      await fs.copyFile(outputPath, replacementPath);
      await fs.rename(outputPath, originalPath);
      await fs.rename(replacementPath, outputPath);
      return measureOutput({ outputPath });
    };

    await expect(executeTrustedRender(baseInput({
      measureOutput: replacingMeasurement,
    }))).rejects.toThrow(/output path or controlled root changed/);
  });

  it("rejects cache-root replacement before signing", async () => {
    const renderer = makeRenderer();
    const swappingAdapter: TrustedRenderAdapter = {
      preflight: renderer.adapter.preflight,
      async render(input) {
        const manifest = await renderer.adapter.render(input);
        await fs.rename(input.cacheRoot, `${input.cacheRoot}.opened`);
        await fs.mkdir(input.cacheRoot);
        return manifest;
      },
    };

    await expect(executeTrustedRender(baseInput({
      renderer: swappingAdapter,
    }))).rejects.toThrow(/controlled render root identity changed/);
  });

  it("releases a failed render without producing a receipt", async () => {
    let shouldFail = true;
    const measure = vi.fn(measureOutput);
    const renderer = makeRenderer({
      failRender: () => {
        if (!shouldFail) return undefined;
        shouldFail = false;
        return new Error("fake renderer failed");
      },
    });
    const ledger = new InMemoryTrustedRenderRequestLedger();
    const input = baseInput({
      renderer: renderer.adapter,
      measureOutput: measure,
      ledger,
    });

    await expect(executeTrustedRender(input))
      .rejects.toThrow("fake renderer failed");
    expect(measure).not.toHaveBeenCalled();
    const result = await executeTrustedRender(input);
    expect(result.signedReceipt.signature.valueBase64).toMatch(
      /^[A-Za-z0-9+/]+={0,2}$/,
    );
  });

  it("blocks concurrent and committed requestId replay atomically", async () => {
    let releaseRender!: () => void;
    const renderGate = new Promise<void>((resolve) => {
      releaseRender = resolve;
    });
    let renderStarted!: () => void;
    const started = new Promise<void>((resolve) => {
      renderStarted = resolve;
    });
    const renderer = makeRenderer({
      beforeWrite: async () => {
        renderStarted();
        await renderGate;
      },
    });
    const ledger = new InMemoryTrustedRenderRequestLedger();
    const input = baseInput({
      renderer: renderer.adapter,
      ledger,
    });

    const first = executeTrustedRender(input);
    await started;
    await expect(executeTrustedRender(input))
      .rejects.toThrow(/already reserved or committed/);
    expect(renderer.renderCalls).toHaveBeenCalledTimes(1);
    releaseRender();
    await expect(first).resolves.toBeDefined();
    await expect(executeTrustedRender(input))
      .rejects.toThrow(/already reserved or committed/);
    expect(renderer.renderCalls).toHaveBeenCalledTimes(1);
  });

  it("release cannot overwrite a committed ledger entry", async () => {
    const ledger = new InMemoryTrustedRenderRequestLedger();
    const reservation = await ledger.reserve({
      requestId: "ledger-request",
      requestDigestSha256: "1".repeat(64),
    });
    if (!reservation) throw new Error("fixture reservation");
    await ledger.commit(reservation, {
      receiptDigestSha256: "2".repeat(64),
      output: {
        mediaSha256: "3".repeat(64),
        bytes: 1,
        ffprobeDigestSha256: "4".repeat(64),
      },
    });
    await ledger.release(reservation);
    await expect(ledger.reserve({
      requestId: "ledger-request",
      requestDigestSha256: "1".repeat(64),
    })).resolves.toBeNull();
  });

  it("propagates AbortSignal and releases an active reservation", async () => {
    const controller = new AbortController();
    const renderer = makeRenderer({
      beforeWrite: async () => {
        controller.abort();
      },
    });
    const ledger = new InMemoryTrustedRenderRequestLedger();
    const input = baseInput({
      renderer: renderer.adapter,
      ledger,
      signal: controller.signal,
    });

    await expect(executeTrustedRender(input))
      .rejects.toMatchObject({ name: "AbortError" });
    await expect(executeTrustedRender({
      ...input,
      signal: undefined,
    })).resolves.toBeDefined();
  });
});
