import { describe, expect, it } from "vitest";
import jpeg from "jpeg-js";
import {
  dHashFromJpegBuffer,
  hammingDistance,
} from "../electron/frame-hash.cjs";

function gradientJpeg(reverse = false) {
  const width = 90;
  const height = 80;
  const data = Buffer.alloc(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const value = reverse
        ? Math.round(255 * (1 - x / (width - 1)))
        : Math.round(255 * (x / (width - 1)));
      const offset = (y * width + x) * 4;
      data[offset] = value;
      data[offset + 1] = value;
      data[offset + 2] = value;
      data[offset + 3] = 255;
    }
  }
  return jpeg.encode({ width, height, data }, 90).data;
}

describe("frame hash", () => {
  it("is stable for the same JPEG", () => {
    const source = gradientJpeg();
    expect(dHashFromJpegBuffer(source)).toBe(dHashFromJpegBuffer(source));
  });

  it("separates opposite visual gradients", () => {
    const forward = dHashFromJpegBuffer(gradientJpeg());
    const reverse = dHashFromJpegBuffer(gradientJpeg(true));
    expect(hammingDistance(forward, reverse)).toBeGreaterThan(40);
  });
});
