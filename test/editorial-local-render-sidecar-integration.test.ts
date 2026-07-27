import {
  createHash,
  generateKeyPairSync,
} from "node:crypto";
import { execFile } from "node:child_process";
import { promises as fs } from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import {
  describe,
  expect,
  it,
} from "vitest";
import type { EditPlan } from "../src/types";
import {
  editorialLocalRenderAdapterConfigurationDigest,
  editorialLocalRenderFileLedgerIdentity,
} from "../electron/editorial/editorial-local-render-adapter";
import {
  createEditorialLocalRenderSidecarClient,
} from "../electron/editorial/editorial-local-render-sidecar";
import {
  digestEditorialLocalRenderRuntimeDescriptor,
  type EditorialLocalRenderRuntimeDescriptorPreimage,
} from "../electron/editorial/editorial-local-render-runtime";
import {
  createRenderAttestationRequest,
  verifyRenderAttestationReceipt,
} from "../electron/editorial/render-attestation";
import {
  parseRenderedFfprobeVideoIdentity,
} from "../electron/editorial/media-probe-identity";
import {
  preflightEditPlanProxy,
  renderAttestationInputsFromProxyPreflight,
} from "../electron/editing/proxy-renderer";

const execFileAsync = promisify(execFile);
const moduleRequire = createRequire(import.meta.url);
const ffmpegPath = (
  moduleRequire("@ffmpeg-installer/ffmpeg") as { path: string }
).path;
const ffprobePath = (
  moduleRequire("ffprobe-static") as { path: string }
).path;
const SIGNING_KEY_ID = "editorial-sidecar-integration-key-v1";

function sha256(value: Buffer): string {
  return createHash("sha256").update(value).digest("hex");
}

function integrationPlan(input: {
  sourcePath: string;
  sourceSha256: string;
}): EditPlan {
  return {
    id: "sidecar-integration-plan",
    version: 1,
    sessionId: "sidecar-integration-session",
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
        selectionReason: "synthetic sidecar integration fixture",
        confidence: 1,
      }],
    }],
    transitions: [],
    provenance: {
      goal: "sidecar integration fixture",
      genre: "vlog",
      methodologyIds: [],
      generatedAt: Date.now(),
      usefulContent: {
        inventoryDigest: "8".repeat(64),
        evidenceBundleDigest: "9".repeat(64),
        mediaContentBindings: {
          "source-a": input.sourceSha256,
        },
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

describe("editorial local render production sidecar integration", () => {
  it("preflights and renders synthetic H264/AAC through the default child entry", async () => {
    const root = await fs.mkdtemp(path.join(
      os.tmpdir(),
      "clipiq-render-sidecar-integration-",
    ));
    const mediaRoot = path.join(root, "media");
    const keyRoot = path.join(root, "keys");
    const outputRoot = path.join(root, "output");
    const cacheRoot = path.join(root, "cache");
    const ledgerRoot = path.join(root, "ledger");
    const sourcePath = path.join(mediaRoot, "source.mp4");
    const keyPath = path.join(keyRoot, "render-private-key.pem");
    const keys = generateKeyPairSync("ed25519");
    let client:
      | ReturnType<typeof createEditorialLocalRenderSidecarClient>
      | undefined;

    try {
      await Promise.all([
        fs.mkdir(mediaRoot),
        fs.mkdir(keyRoot),
        fs.mkdir(outputRoot),
        fs.mkdir(cacheRoot),
        fs.mkdir(ledgerRoot),
      ]);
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
      await fs.writeFile(
        keyPath,
        keys.privateKey.export({
          type: "pkcs8",
          format: "pem",
        }),
        { mode: 0o600 },
      );
      await fs.chmod(keyPath, 0o600);

      const sourceSha256 = sha256(await fs.readFile(sourcePath));
      const plan = integrationPlan({ sourcePath, sourceSha256 });
      const sourceBindings = { "source-a": sourcePath };
      const referencePreflight = await preflightEditPlanProxy(plan, {
        ffprobePath,
        quality: "final",
        subtitleMode: "none",
        requiredSourceBindings: sourceBindings,
      });
      const configurationSha256 =
        editorialLocalRenderAdapterConfigurationDigest({
          ffmpegPath,
          ffprobePath,
          outputRoot,
          cacheRoot,
          signingKeyId: SIGNING_KEY_ID,
          ledgerIdentity:
            editorialLocalRenderFileLedgerIdentity(ledgerRoot),
        });
      const descriptorPreimage:
        EditorialLocalRenderRuntimeDescriptorPreimage = {
          version: 1,
          ffmpegPath,
          ffprobePath,
          outputRoot,
          cacheRoot,
          ledgerRoot,
          signingKeyId: SIGNING_KEY_ID,
          executorIdentity: {
            executorId: "clipiq-sidecar-integration",
            executorVersion: "test-v1",
            buildSha256: "7".repeat(64),
            configurationSha256,
          },
        };
      const descriptor = {
        ...descriptorPreimage,
        digest:
          digestEditorialLocalRenderRuntimeDescriptor(descriptorPreimage),
      };
      const trustedPublicKeys = [{
        keyId: SIGNING_KEY_ID,
        executor: descriptor.executorIdentity,
        publicKey: keys.publicKey.export({
          type: "spki",
          format: "pem",
        }).toString(),
      }];

      client = createEditorialLocalRenderSidecarClient({
        descriptor,
        signingPrivateKeyPath: keyPath,
        trustedPublicKeys,
        forbiddenRoots: [outputRoot, cacheRoot, ledgerRoot, mediaRoot],
        initializationTimeoutMs: 15_000,
        requestTimeoutMs: 60_000,
      });
      await client.ready();
      const preflight = await client.adapter.preflight({
        plan,
        expectedPlan: referencePreflight.plan,
        requiredSources: [...referencePreflight.sources],
        sourceBindings,
        quality: "final",
        subtitleMode: "none",
      });
      const request = createRenderAttestationRequest({
        requestId: "sidecar-integration-request",
        requestedAt: new Date().toISOString(),
        executor: descriptor.executorIdentity,
        inputs: renderAttestationInputsFromProxyPreflight(preflight),
      });
      const result = await client.adapter.render({
        plan,
        preflight,
        request,
      });

      expect(parseRenderedFfprobeVideoIdentity(
        result.ffprobeDocument,
        "sidecar integration output",
      )).toMatchObject({
        videoCodec: "h264",
        hasAudio: true,
        width: 64,
        height: 64,
        fps: 25,
      });
      expect(result.manifest.outputSha256)
        .toBe(result.observedOutput.mediaSha256);
      expect(result.manifest.outputBytes)
        .toBe(result.observedOutput.bytes);
      expect(verifyRenderAttestationReceipt({
        request,
        signedReceipt: result.signedReceipt,
        observedOutput: result.observedOutput,
        trustedPublicKeys,
      })).toMatchObject({
        valid: true,
        signerKeyId: SIGNING_KEY_ID,
      });
      expect(JSON.stringify(result)).not.toContain("PRIVATE KEY");
      expect(JSON.stringify(result)).not.toContain("privateKey");
    } finally {
      await client?.close();
      await fs.rm(root, { recursive: true, force: true });
    }
  }, 60_000);
});
