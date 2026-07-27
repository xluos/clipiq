import type { FaceModelDescriptor } from "./face-analysis-provider";

export type FaceEmbeddingLandmark = {
  x: number;
  y: number;
};

export type FaceEmbeddingProvider = {
  readonly descriptor: FaceModelDescriptor;
  getReadiness(): Promise<{ ready: true } | { ready: false; reason: string }>;
  embed(
    rgba: Uint8Array,
    imageWidth: number,
    imageHeight: number,
    landmarks: FaceEmbeddingLandmark[],
  ): Promise<number[]>;
};
