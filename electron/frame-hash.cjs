const jpeg = require("jpeg-js");

function dHashFromJpegBuffer(buffer) {
  const decoded = jpeg.decode(buffer, {
    useTArray: true,
    formatAsRGBA: true,
  });
  const { width, height, data } = decoded;
  if (!width || !height || !data?.length) return null;

  const sums = new Float64Array(9 * 8);
  const counts = new Uint32Array(9 * 8);
  for (let y = 0; y < height; y++) {
    const cellY = Math.min(7, Math.floor((y * 8) / height));
    for (let x = 0; x < width; x++) {
      const cellX = Math.min(8, Math.floor((x * 9) / width));
      const cell = cellY * 9 + cellX;
      const offset = (y * width + x) * 4;
      sums[cell] += (
        data[offset] * 299
        + data[offset + 1] * 587
        + data[offset + 2] * 114
      ) / 1000;
      counts[cell] += 1;
    }
  }

  const values = Array.from(sums, (sum, index) =>
    counts[index] > 0 ? sum / counts[index] : 0
  );
  let hash = "";
  for (let y = 0; y < 8; y++) {
    for (let x = 0; x < 8; x++) {
      hash += values[y * 9 + x] > values[y * 9 + x + 1] ? "1" : "0";
    }
  }
  return hash;
}

function hammingDistance(a, b) {
  if (!a || !b || a.length !== b.length) return Number.POSITIVE_INFINITY;
  let distance = 0;
  for (let index = 0; index < a.length; index++) {
    if (a[index] !== b[index]) distance += 1;
  }
  return distance;
}

module.exports = {
  dHashFromJpegBuffer,
  hammingDistance,
};
