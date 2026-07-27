import {
  createHash,
  generateKeyPairSync,
} from "node:crypto";
import { execFile } from "node:child_process";
import {
  promises as fs,
  readdirSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import {
  afterAll,
  beforeAll,
  describe,
  expect,
  it,
} from "vitest";
import type { EditPlan } from "../src/types";
import {
  createEditorialLocalRenderAdapter,
  editorialLocalRenderAdapterConfigurationDigest,
  editorialLocalRenderFileLedgerIdentity,
  type EditorialLocalRenderAdapterOptions,
} from "../electron/editorial/editorial-local-render-adapter";
import {
  FileTrustedRenderRequestLedger,
} from "../electron/editorial/trusted-render-file-ledger";
import {
  createRenderAttestationRequest,
  verifyRenderAttestationReceipt,
  type RenderExecutorIdentity,
} from "../electron/editorial/render-attestation";
import {
  parseRenderedFfprobeVideoIdentity,
} from "../electron/editorial/media-probe-identity";
import {
  preflightEditPlanProxy,
  renderAttestationInputsFromProxyPreflight,
  type ProxyProgress,
  type ProxyRenderPreflightIdentity,
} from "../electron/editing/proxy-renderer";

const execFileAsync = promisify(execFile);
const moduleRequire = createRequire(import.meta.url);
const ffmpegPath = (
  moduleRequire("@ffmpeg-installer/ffmpeg") as { path: string }
).path;
const ffprobePath = (
  moduleRequire("ffprobe-static") as { path: string }
).path;
const NOW = Date.parse("2026-07-26T04:00:01.000Z");
const REQUESTED_AT = "2026-07-26T04:00:00.000Z";
const SIGNING_KEY_ID = "editorial-local-render-test-key-v1";
const keyPair = generateKeyPairSync("ed25519");

type Harness = {
  adapter: ReturnType<typeof createEditorialLocalRenderAdapter>;
  executorIdentity: RenderExecutorIdentity;
  plan: EditPlan;
  preflight: ProxyRenderPreflightIdentity;
  request: ReturnType<typeof createRenderAttestationRequest>;
  outputRoot: string;
  ledgerRoot: string;
};

function sha256(value: Buffer): string {
  return createHash("sha256").update(value).digest("hex");
}

function testPlan(input: {
  id: string;
  sourcePath: string;
  mediaContentBindings: Record<string, string>;
}): EditPlan {
  return {
    id: input.id,
    version: 1,
    sessionId: `${input.id}-session`,
    status: "validated",
    canvas: { width: 64, height: 64, fps: 25 },
    targetDurationUs: 400_000,
    actualDurationUs: 400_000,
    tracks: [{
      id: "video-track",
      kind: "video",
      items: [{
        id: "clip-1",
        shotId: "shot-1",
        videoId: "source-a",
        sourcePath: input.sourcePath,
        sourceInUs: 0,
        sourceOutUs: 400_000,
        timelineInUs: 0,
        speed: 1,
        volume: 1,
        selectionReason: "fixture",
        confidence: 1,
      }],
    }],
    transitions: [],
    provenance: {
      goal: "adapter fixture",
      genre: "vlog",
      methodologyIds: [],
      generatedAt: NOW,
      usefulContent: {
        inventoryDigest: "8".repeat(64),
        evidenceBundleDigest: "9".repeat(64),
        mediaContentBindings: input.mediaContentBindings,
        retention: {
          inventoryDigest: "8".repeat(64),
          minimumRecall: 0.8,
          uniqueUsefulDurationUs: 400_000,
          retainedUsefulDurationUs: 400_000,
          usefulContentRecall: 1,
          usefulUnitCount: 1,
          coveredUsefulUnitCount: 1,
          usefulCountRecall: 1,
          planVideoDurationUs: 400_000,
          wasteRatio: 0,
          duplicateWasteRatio: 0,
          requiredUsefulDurationUs: 400_000,
          feasibleAtTargetDuration: true,
          passed: true,
        },
      },
    },
    validation: { valid: true, warnings: [], errors: [] },
  };
}

describe("editorial local render adapter", () => {
  let root = "";
  let sourcePath = "";
  let excludedSourcePath = "";
  let sourceSha256 = "";
  let excludedSourceSha256 = "";

  beforeAll(async () => {
    root = await fs.mkdtemp(
      path.join(os.tmpdir(), "clipiq-editorial-local-render-"),
    );
    sourcePath = path.join(root, "source.mp4");
    excludedSourcePath = path.join(root, "excluded-source.mp4");
    await execFileAsync(ffmpegPath, [
      "-y",
      "-f", "lavfi",
      "-i", "color=c=blue:s=64x64:r=25",
      "-f", "lavfi",
      "-i", "sine=frequency=1000:sample_rate=48000",
      "-t", "0.8",
      "-c:v", "libx264",
      "-pix_fmt", "yuv420p",
      "-c:a", "aac",
      sourcePath,
    ], {
      windowsHide: true,
      timeout: 30_000,
    });
    await execFileAsync(ffmpegPath, [
      "-y",
      "-f", "lavfi",
      "-i", "color=c=red:s=64x64:r=25",
      "-f", "lavfi",
      "-i", "sine=frequency=800:sample_rate=48000",
      "-t", "0.8",
      "-c:v", "libx264",
      "-pix_fmt", "yuv420p",
      "-c:a", "aac",
      excludedSourcePath,
    ], {
      windowsHide: true,
      timeout: 30_000,
    });
    sourceSha256 = sha256(await fs.readFile(sourcePath));
    excludedSourceSha256 =
      sha256(await fs.readFile(excludedSourcePath));
  }, 30_000);

  afterAll(async () => {
    if (root) await fs.rm(root, { recursive: true, force: true });
  });

  async function harness(input: {
    name: string;
    requestId?: string;
    onProgress?: (progress: ProxyProgress) => void;
    registerChild?: EditorialLocalRenderAdapterOptions["registerChild"];
  }): Promise<Harness> {
    const fixtureRoot = path.join(root, input.name);
    const outputRoot = path.join(fixtureRoot, "output");
    const cacheRoot = path.join(fixtureRoot, "cache");
    const ledgerRoot = path.join(fixtureRoot, "ledger");
    await Promise.all([
      fs.mkdir(outputRoot, { recursive: true }),
      fs.mkdir(cacheRoot, { recursive: true }),
      fs.mkdir(ledgerRoot, { recursive: true }),
    ]);
    const sourceBindings = {
      "source-a": sourcePath,
      "source-excluded": excludedSourcePath,
    };
    const plan = testPlan({
      id: `${input.name}-plan`,
      sourcePath,
      mediaContentBindings: {
        "source-a": sourceSha256,
        "source-excluded": excludedSourceSha256,
      },
    });
    const referencePreflight = await preflightEditPlanProxy(plan, {
      ffprobePath,
      quality: "final",
      subtitleMode: "none",
      requiredSourceBindings: sourceBindings,
    });
    const configuration = {
      ffmpegPath,
      ffprobePath,
      outputRoot,
      cacheRoot,
      signingKeyId: SIGNING_KEY_ID,
      ledgerIdentity:
        editorialLocalRenderFileLedgerIdentity(ledgerRoot),
    };
    const ledger = new FileTrustedRenderRequestLedger({
      rootDirectory: ledgerRoot,
    });
    const executorIdentity: RenderExecutorIdentity = {
      executorId: "editorial-local-render-test",
      executorVersion: "test-v1",
      buildSha256: "7".repeat(64),
      configurationSha256:
        editorialLocalRenderAdapterConfigurationDigest(configuration),
    };
    const adapter = createEditorialLocalRenderAdapter({
      ...configuration,
      executorIdentity,
      signingPrivateKey: keyPair.privateKey,
      ledger,
      onProgress: input.onProgress,
      registerChild: input.registerChild,
      now: () => NOW,
    });
    const preflight = await adapter.preflight({
      plan,
      expectedPlan: referencePreflight.plan,
      requiredSources: [...referencePreflight.sources],
      sourceBindings,
      quality: "final",
      subtitleMode: "none",
    });
    const request = createRenderAttestationRequest({
      requestId: input.requestId || `${input.name}-request`,
      requestedAt: REQUESTED_AT,
      executor: executorIdentity,
      inputs: renderAttestationInputsFromProxyPreflight(preflight),
    });
    return {
      adapter,
      executorIdentity,
      plan,
      preflight,
      request,
      outputRoot,
      ledgerRoot,
    };
  }

  it("renders real H264/AAC, captures raw FFprobe JSON, signs, and blocks replay", async () => {
    const fixture = await harness({ name: "real-render" });
    expect(fixture.preflight.sources.map((source) => source.sourceId))
      .toEqual(["source-a", "source-excluded"]);

    const result = await fixture.adapter.render({
      plan: fixture.plan,
      preflight: fixture.preflight,
      request: fixture.request,
    });
    const probe = parseRenderedFfprobeVideoIdentity(
      result.ffprobeDocument,
      "adapter test output",
    );
    expect(probe).toMatchObject({
      videoCodec: "h264",
      hasAudio: true,
      width: 64,
      height: 64,
      fps: 25,
    });
    expect(result.manifest.outputSha256)
      .toBe(result.observedOutput.mediaSha256);
    expect(result.manifest.outputBytes).toBe(result.observedOutput.bytes);
    expect(verifyRenderAttestationReceipt({
      request: fixture.request,
      signedReceipt: result.signedReceipt,
      observedOutput: result.observedOutput,
      trustedPublicKeys: [{
        keyId: SIGNING_KEY_ID,
        executor: fixture.executorIdentity,
        publicKey: keyPair.publicKey,
      }],
    })).toMatchObject({
      valid: true,
      signerKeyId: SIGNING_KEY_ID,
    });
    expect(Object.keys(result).sort()).toEqual([
      "ffprobeDocument",
      "manifest",
      "observedOutput",
      "signedReceipt",
    ]);
    expect(Object.keys(fixture.adapter).sort()).toEqual([
      "preflight",
      "render",
    ]);
    expect(JSON.stringify(result)).not.toContain("PRIVATE KEY");
    expect(JSON.stringify(result)).not.toContain("privateKey");

    await expect(fixture.adapter.render({
      plan: fixture.plan,
      preflight: fixture.preflight,
      request: fixture.request,
    })).rejects.toThrow(/already reserved or committed/);
  }, 30_000);

  it("aborts a live hidden child and safely permits the same request to retry", async () => {
    const controller = new AbortController();
    let abortScheduled = false;
    let childRegistrations = 0;
    const fixture = await harness({
      name: "abort-render",
      onProgress(progress) {
        if (progress.progress === 1 && !abortScheduled) {
          abortScheduled = true;
          setTimeout(() => controller.abort(), 10);
        }
      },
      registerChild() {
        childRegistrations += 1;
      },
    });

    await expect(fixture.adapter.render({
      plan: fixture.plan,
      preflight: fixture.preflight,
      request: fixture.request,
      signal: controller.signal,
    })).rejects.toMatchObject({ name: "AbortError" });
    expect(childRegistrations).toBeGreaterThan(0);

    const retried = await fixture.adapter.render({
      plan: fixture.plan,
      preflight: fixture.preflight,
      request: fixture.request,
    });
    expect(retried.observedOutput.bytes).toBeGreaterThan(0);
  }, 30_000);

  it("fails closed on output FFprobe failure and releases the uncommitted request", async () => {
    let corruptNextOutput = true;
    let outputRoot = "";
    const fixture = await harness({
      name: "ffprobe-failure",
      onProgress(progress) {
        if (!corruptNextOutput || progress.progress !== 100) return;
        const planOutput = path.join(
          outputRoot,
          "ffprobe-failure-plan",
        );
        let outputFile: string | undefined;
        try {
          outputFile = readdirSync(planOutput)
            .find((name) =>
              name.startsWith("preview-") && name.endsWith(".mp4"));
        } catch {
          return;
        }
        if (!outputFile) return;
        writeFileSync(
          path.join(planOutput, outputFile),
          Buffer.from("not a playable video"),
        );
        corruptNextOutput = false;
      },
    });
    outputRoot = fixture.outputRoot;

    await expect(fixture.adapter.render({
      plan: fixture.plan,
      preflight: fixture.preflight,
      request: fixture.request,
    })).rejects.toThrow(/FFprobe failed|valid JSON/);
    expect(await fs.readdir(fixture.ledgerRoot)).toEqual([]);

    const retried = await fixture.adapter.render({
      plan: fixture.plan,
      preflight: fixture.preflight,
      request: fixture.request,
    });
    expect(parseRenderedFfprobeVideoIdentity(
      retried.ffprobeDocument,
    )).toMatchObject({
      videoCodec: "h264",
      hasAudio: true,
    });
  }, 30_000);

  it("rejects configuration, expected identity, and executor drift", async () => {
    const fixtureRoot = path.join(root, "drift-constructor");
    const outputRoot = path.join(fixtureRoot, "output");
    const cacheRoot = path.join(fixtureRoot, "cache");
    const ledgerRoot = path.join(fixtureRoot, "ledger");
    await Promise.all([
      fs.mkdir(outputRoot, { recursive: true }),
      fs.mkdir(cacheRoot, { recursive: true }),
      fs.mkdir(ledgerRoot, { recursive: true }),
    ]);
    expect(() => createEditorialLocalRenderAdapter({
      ffmpegPath,
      ffprobePath,
      outputRoot,
      cacheRoot,
      signingKeyId: SIGNING_KEY_ID,
      ledgerIdentity:
        editorialLocalRenderFileLedgerIdentity(ledgerRoot),
      executorIdentity: {
        executorId: "drifted-executor",
        executorVersion: "test-v1",
        buildSha256: "1".repeat(64),
        configurationSha256: "2".repeat(64),
      },
      signingPrivateKey: keyPair.privateKey,
      ledger: new FileTrustedRenderRequestLedger({
        rootDirectory: ledgerRoot,
      }),
    })).toThrow(/configurationSha256/);

    const otherLedgerRoot = path.join(fixtureRoot, "other-ledger");
    await fs.mkdir(otherLedgerRoot);
    const fileLedgerConfiguration = {
      ffmpegPath,
      ffprobePath,
      outputRoot,
      cacheRoot,
      signingKeyId: SIGNING_KEY_ID,
      ledgerIdentity:
        editorialLocalRenderFileLedgerIdentity(ledgerRoot),
    };
    const boundExecutorIdentity: RenderExecutorIdentity = {
      executorId: "ledger-bound-executor",
      executorVersion: "test-v1",
      buildSha256: "4".repeat(64),
      configurationSha256:
        editorialLocalRenderAdapterConfigurationDigest(
          fileLedgerConfiguration,
        ),
    };
    expect(editorialLocalRenderAdapterConfigurationDigest({
      ...fileLedgerConfiguration,
      ledgerIdentity:
        editorialLocalRenderFileLedgerIdentity(otherLedgerRoot),
    })).not.toBe(boundExecutorIdentity.configurationSha256);
    expect(editorialLocalRenderAdapterConfigurationDigest({
      ...fileLedgerConfiguration,
      ledgerIdentity: {
        ...fileLedgerConfiguration.ledgerIdentity,
        kind: "generic-durable-ledger-v1",
      },
    })).not.toBe(boundExecutorIdentity.configurationSha256);
    expect(() => createEditorialLocalRenderAdapter({
      ...fileLedgerConfiguration,
      executorIdentity: boundExecutorIdentity,
      signingPrivateKey: keyPair.privateKey,
      ledger: new FileTrustedRenderRequestLedger({
        rootDirectory: otherLedgerRoot,
      }),
    })).toThrow(/does not bind the injected file ledger root/);

    const validOptions: EditorialLocalRenderAdapterOptions = {
      ...fileLedgerConfiguration,
      executorIdentity: boundExecutorIdentity,
      signingPrivateKey: keyPair.privateKey,
      ledger: new FileTrustedRenderRequestLedger({
        rootDirectory: ledgerRoot,
      }),
    };
    expect(() => createEditorialLocalRenderAdapter({
      ...validOptions,
      extra: true,
    } as EditorialLocalRenderAdapterOptions)).toThrow(
      /unexpected or missing fields/,
    );

    let getterInvoked = false;
    const accessorOptions = { ...validOptions };
    Object.defineProperty(accessorOptions, "ledger", {
      enumerable: true,
      configurable: true,
      get() {
        getterInvoked = true;
        return validOptions.ledger;
      },
    });
    expect(() => createEditorialLocalRenderAdapter(
      accessorOptions as EditorialLocalRenderAdapterOptions,
    )).toThrow(/must be an enumerable data field/);
    expect(getterInvoked).toBe(false);

    expect(() => createEditorialLocalRenderAdapter({
      ...validOptions,
      [Symbol("hidden")]: true,
    })).toThrow(/cannot contain symbol fields/);

    const fixture = await harness({ name: "identity-drift" });
    const driftedExpectedPlan = {
      ...fixture.preflight.plan,
      planSha256: "3".repeat(64),
    };
    await expect(fixture.adapter.preflight({
      plan: fixture.plan,
      expectedPlan: driftedExpectedPlan,
      requiredSources: [...fixture.preflight.sources],
      sourceBindings: { ...fixture.preflight.sourceBindings },
      quality: "final",
      subtitleMode: "none",
    })).rejects.toThrow(/preflight drifted/);

    const wrongExecutorRequest = createRenderAttestationRequest({
      requestId: "wrong-executor-request",
      requestedAt: REQUESTED_AT,
      executor: {
        ...fixture.executorIdentity,
        executorId: "another-executor",
      },
      inputs: renderAttestationInputsFromProxyPreflight(
        fixture.preflight,
      ),
    });
    await expect(fixture.adapter.render({
      plan: fixture.plan,
      preflight: fixture.preflight,
      request: wrongExecutorRequest,
    })).rejects.toThrow(/fixed identity/);

    const originalExcludedSource =
      await fs.readFile(excludedSourcePath);
    try {
      await fs.appendFile(
        excludedSourcePath,
        Buffer.from("all-source-identity-drift"),
      );
      await expect(fixture.adapter.render({
        plan: fixture.plan,
        preflight: fixture.preflight,
        request: fixture.request,
      })).rejects.toThrow(/实测媒体 SHA-256 不一致|preflight drifted/);
    } finally {
      await fs.writeFile(excludedSourcePath, originalExcludedSource);
    }
  }, 30_000);
});
