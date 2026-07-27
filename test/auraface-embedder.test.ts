import { describe, expect, it } from "vitest";
import {
  AURAFACE_EMBEDDING_DESCRIPTOR,
  AURAFACE_MODEL_BYTES,
  AURAFACE_MODEL_SHA256,
  AURAFACE_REFERENCE_LANDMARKS,
  prepareAuraFaceRgbaInput,
} from "../electron/identity/auraface-embedder";

describe("AuraFace embedding 制品与输入契约", () => {
  it("冻结可审计制品身份和生产许可", () => {
    expect(AURAFACE_EMBEDDING_DESCRIPTOR).toMatchObject({
      id: "fal-auraface-v1-glintr100",
      licenseName: "Apache-2.0",
      productionUse: "allowed",
    });
    expect(AURAFACE_MODEL_SHA256).toMatch(/^[a-f0-9]{64}$/);
    expect(AURAFACE_MODEL_BYTES).toBe(260_694_151);
  });

  it("使用独立 ArcFace 模板生成归一化 RGB NCHW", () => {
    const rgba = new Uint8Array(112 * 112 * 4);
    for (let index = 0; index < 112 * 112; index += 1) {
      rgba[index * 4] = 255;
      rgba[index * 4 + 1] = 128;
      rgba[index * 4 + 2] = 0;
      rgba[index * 4 + 3] = 255;
    }
    const input = prepareAuraFaceRgbaInput(
      rgba,
      112,
      112,
      AURAFACE_REFERENCE_LANDMARKS.map((point) => ({ ...point })),
    );
    const center = 56 * 112 + 56;
    expect(input).toHaveLength(3 * 112 * 112);
    expect(input[center]).toBeCloseTo(1, 5);
    expect(input[112 * 112 + center]).toBeCloseTo((128 - 127.5) / 127.5, 5);
    expect(input[2 * 112 * 112 + center]).toBeCloseTo(-1, 5);
  });

  it("拒绝退化关键点", () => {
    expect(() => prepareAuraFaceRgbaInput(
      new Uint8Array(112 * 112 * 4),
      112,
      112,
      Array.from({ length: 5 }, () => ({ x: 1, y: 1 })),
    )).toThrow(/退化/);
  });
});
