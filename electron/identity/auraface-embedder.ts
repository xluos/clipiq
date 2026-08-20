import { promises as fs } from "node:fs";
import { createReadStream } from "node:fs";
import { createHash } from "node:crypto";
import type {
  FaceEmbeddingLandmark,
  FaceEmbeddingProvider,
} from "./face-embedding-provider";
import type { FaceModelDescriptor } from "./face-analysis-provider";

type OrtModule = typeof import("onnxruntime-node");
type OrtSession = import("onnxruntime-node").InferenceSession;

export const AURAFACE_EMBEDDING_MODEL_ID = "fal-auraface-v1-glintr100";
export const AURAFACE_MODEL_SHA256 =
  "a7933ea5330113b01c9b60351d8f4c33003f145d8470ac5f0e52ee2effe25c60";
export const AURAFACE_MODEL_BYTES = 260_694_151;
export const AURAFACE_MODEL_URL =
  "https://huggingface.co/fal/AuraFace-v1/resolve/main/glintr100.onnx?download=true";
export const AURAFACE_EMBEDDING_DESCRIPTOR = {
  id: AURAFACE_EMBEDDING_MODEL_ID,
  role: "embedding" as const,
  version: "1.0",
  sourceUrl: "https://huggingface.co/fal/AuraFace-v1",
  licenseName: "Apache-2.0",
  productionUse: "allowed" as const,
};

export type ArcFaceCompatibleEmbedderOptions = {
  descriptor?: FaceModelDescriptor;
  expectedSha256?: string;
  expectedBytes?: number;
  inputNormalization?: "arcface" | "raw_rgb";
};

// ArcFace norm_crop template for an aligned 112 × 112 input. It is declared
// independently from SFace so model-specific preprocessing cannot drift
// silently when either provider changes.
export const AURAFACE_REFERENCE_LANDMARKS: readonly FaceEmbeddingLandmark[] = [
  { x: 38.2946, y: 51.6963 },
  { x: 73.5318, y: 51.5014 },
  { x: 56.0252, y: 71.7366 },
  { x: 41.5493, y: 92.3655 },
  { x: 70.7299, y: 92.2041 },
];

type SimilarityTransform = {
  a: number;
  b: number;
  tx: number;
  ty: number;
};

function solveArcFaceTransform(
  source: FaceEmbeddingLandmark[],
): SimilarityTransform {
  if (
    source.length !== 5
    || source.some((point) =>
      !Number.isFinite(point.x) || !Number.isFinite(point.y))
  ) {
    throw new Error("AuraFace 需要五个有效人脸关键点");
  }
  const sourceMean = source.reduce(
    (mean, point) => ({ x: mean.x + point.x / 5, y: mean.y + point.y / 5 }),
    { x: 0, y: 0 },
  );
  const targetMean = AURAFACE_REFERENCE_LANDMARKS.reduce(
    (mean, point) => ({ x: mean.x + point.x / 5, y: mean.y + point.y / 5 }),
    { x: 0, y: 0 },
  );
  let denominator = 0;
  let real = 0;
  let imaginary = 0;
  for (let index = 0; index < 5; index += 1) {
    const sourceX = source[index].x - sourceMean.x;
    const sourceY = source[index].y - sourceMean.y;
    const targetX = AURAFACE_REFERENCE_LANDMARKS[index].x - targetMean.x;
    const targetY = AURAFACE_REFERENCE_LANDMARKS[index].y - targetMean.y;
    denominator += sourceX * sourceX + sourceY * sourceY;
    real += sourceX * targetX + sourceY * targetY;
    imaginary += sourceX * targetY - sourceY * targetX;
  }
  if (!Number.isFinite(denominator) || denominator <= 1e-8) {
    throw new Error("AuraFace 人脸关键点退化，无法对齐");
  }
  const a = real / denominator;
  const b = imaginary / denominator;
  const determinant = a * a + b * b;
  if (!Number.isFinite(determinant) || determinant <= 1e-12) {
    throw new Error("AuraFace 人脸对齐变换无效");
  }
  return {
    a,
    b,
    tx: targetMean.x - a * sourceMean.x + b * sourceMean.y,
    ty: targetMean.y - b * sourceMean.x - a * sourceMean.y,
  };
}

function bilinearChannel(
  rgba: Uint8Array,
  imageWidth: number,
  imageHeight: number,
  x: number,
  y: number,
  channel: number,
): number {
  if (x < 0 || y < 0 || x > imageWidth - 1 || y > imageHeight - 1) return 0;
  const x0 = Math.floor(x);
  const y0 = Math.floor(y);
  const x1 = Math.min(imageWidth - 1, x0 + 1);
  const y1 = Math.min(imageHeight - 1, y0 + 1);
  const xWeight = x - x0;
  const yWeight = y - y0;
  const topLeft = rgba[(y0 * imageWidth + x0) * 4 + channel];
  const topRight = rgba[(y0 * imageWidth + x1) * 4 + channel];
  const bottomLeft = rgba[(y1 * imageWidth + x0) * 4 + channel];
  const bottomRight = rgba[(y1 * imageWidth + x1) * 4 + channel];
  const top = topLeft + (topRight - topLeft) * xWeight;
  const bottom = bottomLeft + (bottomRight - bottomLeft) * xWeight;
  return top + (bottom - top) * yWeight;
}

export function prepareAuraFaceRgbaInput(
  rgba: Uint8Array,
  imageWidth: number,
  imageHeight: number,
  landmarks: FaceEmbeddingLandmark[],
  normalization: "arcface" | "raw_rgb" = "arcface",
): Float32Array {
  if (
    !(rgba instanceof Uint8Array)
    || !Number.isInteger(imageWidth)
    || !Number.isInteger(imageHeight)
    || imageWidth <= 0
    || imageHeight <= 0
    || rgba.length < imageWidth * imageHeight * 4
  ) {
    throw new Error("AuraFace 输入图像无效");
  }
  const transform = solveArcFaceTransform(landmarks);
  const determinant = transform.a * transform.a + transform.b * transform.b;
  const size = 112;
  const planeSize = size * size;
  const data = new Float32Array(planeSize * 3);
  for (let outputY = 0; outputY < size; outputY += 1) {
    for (let outputX = 0; outputX < size; outputX += 1) {
      const translatedX = outputX - transform.tx;
      const translatedY = outputY - transform.ty;
      const sourceX = (
        transform.a * translatedX + transform.b * translatedY
      ) / determinant;
      const sourceY = (
        -transform.b * translatedX + transform.a * translatedY
      ) / determinant;
      const target = outputY * size + outputX;
      for (let channel = 0; channel < 3; channel += 1) {
        const pixel = bilinearChannel(
          rgba,
          imageWidth,
          imageHeight,
          sourceX,
          sourceY,
          channel,
        );
        data[channel * planeSize + target] = normalization === "raw_rgb"
          ? pixel
          : (pixel - 127.5) / 127.5;
      }
    }
  }
  return data;
}

function normalizedEmbedding(values: ArrayLike<number>): number[] {
  if (values.length !== 512) {
    throw new Error(`AuraFace 输出维度异常：${values.length}`);
  }
  let squaredNorm = 0;
  for (let index = 0; index < values.length; index += 1) {
    const value = Number(values[index]);
    if (!Number.isFinite(value)) throw new Error("AuraFace 返回了无效向量");
    squaredNorm += value * value;
  }
  if (!Number.isFinite(squaredNorm) || squaredNorm <= 0) {
    throw new Error("AuraFace 返回了零向量");
  }
  const norm = Math.sqrt(squaredNorm);
  return Array.from(values, (value) => Number(value) / norm);
}

export class AuraFaceEmbedder implements FaceEmbeddingProvider {
  readonly descriptor;
  private sessionPromise?: Promise<OrtSession>;
  private identityPromise?: Promise<boolean>;

  private readonly expectedSha256: string;
  private readonly expectedBytes: number;
  private readonly inputNormalization: "arcface" | "raw_rgb";

  constructor(
    private readonly modelPath: string,
    options: ArcFaceCompatibleEmbedderOptions = {},
  ) {
    this.descriptor = options.descriptor || AURAFACE_EMBEDDING_DESCRIPTOR;
    this.expectedSha256 = options.expectedSha256 || AURAFACE_MODEL_SHA256;
    this.expectedBytes = options.expectedBytes || AURAFACE_MODEL_BYTES;
    this.inputNormalization = options.inputNormalization || "arcface";
  }

  private getSession(): Promise<OrtSession> {
    if (!this.sessionPromise) {
      const ort = require("onnxruntime-node") as OrtModule;
      this.sessionPromise = ort.InferenceSession.create(this.modelPath, {
        executionProviders: ["cpu"],
        logSeverityLevel: 3,
      });
    }
    return this.sessionPromise;
  }

  private verifyModelIdentity(): Promise<boolean> {
    if (!this.identityPromise) {
      this.identityPromise = new Promise<boolean>((resolve, reject) => {
        const hash = createHash("sha256");
        const stream = createReadStream(this.modelPath);
        stream.on("data", (chunk) => hash.update(chunk));
        stream.on("error", reject);
        stream.on("end", () => resolve(hash.digest("hex") === this.expectedSha256));
      }).catch((error) => {
        this.identityPromise = undefined;
        throw error;
      });
    }
    return this.identityPromise;
  }

  async getReadiness(): Promise<{ ready: true } | { ready: false; reason: string }> {
    try {
      const metadata = await fs.stat(this.modelPath);
      if (!metadata.isFile() || metadata.size !== this.expectedBytes) {
        return { ready: false, reason: `${this.descriptor.id} 模型文件大小不符合已审计制品` };
      }
      if (!await this.verifyModelIdentity()) {
        return { ready: false, reason: `${this.descriptor.id} 模型 SHA-256 不符合已审计制品` };
      }
      const session = await this.getSession();
      if (session.inputNames.length !== 1 || session.outputNames.length === 0) {
        return { ready: false, reason: "AuraFace 模型输入输出契约不兼容" };
      }
      return { ready: true };
    } catch (error) {
      this.sessionPromise = undefined;
      return {
        ready: false,
        reason: `AuraFace 运行时不可用: ${
          error instanceof Error ? error.message : String(error)
        }`,
      };
    }
  }

  async embed(
    rgba: Uint8Array,
    imageWidth: number,
    imageHeight: number,
    landmarks: FaceEmbeddingLandmark[],
  ): Promise<number[]> {
    const ort = require("onnxruntime-node") as OrtModule;
    const session = await this.getSession();
    const inputName = session.inputNames[0];
    const outputs = await session.run({
      [inputName]: new ort.Tensor(
        "float32",
        prepareAuraFaceRgbaInput(
          rgba,
          imageWidth,
          imageHeight,
          landmarks,
          this.inputNormalization,
        ),
        [1, 3, 112, 112],
      ),
    });
    const output = session.outputNames
      .map((name) => outputs[name])
      .find((tensor) =>
        tensor?.data instanceof Float32Array && tensor.data.length === 512);
    if (!output || !(output.data instanceof Float32Array)) {
      throw new Error("AuraFace 缺少 512 维 float32 输出");
    }
    return normalizedEmbedding(output.data);
  }
}
