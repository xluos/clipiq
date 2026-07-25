import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { inspectCubeLut } from "../electron/editing/color-lut";

const roots: string[] = [];

async function writeCube(body: string, name = "Log to Rec709.cube"): Promise<string> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "clipiq-lut-"));
  roots.push(root);
  const sourcePath = path.join(root, name);
  await fs.writeFile(sourcePath, body, "utf8");
  return sourcePath;
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) =>
    fs.rm(root, { recursive: true, force: true })));
});

describe("3D CUBE LUT", () => {
  it("校验并提取可复现的 LUT 元数据", async () => {
    const sourcePath = await writeCube([
      'TITLE "Log to Rec709"',
      "LUT_3D_SIZE 2",
      "DOMAIN_MIN 0 0 0",
      "DOMAIN_MAX 1 1 1",
      "0 0 0",
      "1 0 0",
      "0 1 0",
      "1 1 0",
      "0 0 1",
      "1 0 1",
      "0 1 1",
      "1 1 1",
    ].join("\n"));
    const lut = await inspectCubeLut(sourcePath);
    expect(lut).toEqual(expect.objectContaining({
      kind: "cube_3d",
      sourcePath,
      name: "Log to Rec709.cube",
      size: 2,
    }));
    expect(lut.sha256).toMatch(/^[a-f0-9]{64}$/);
  });

  it("拒绝 1D LUT 和数据不完整的 3D LUT", async () => {
    const oneDimensional = await writeCube(
      "LUT_1D_SIZE 2\n0 0 0\n1 1 1\n",
      "one.cube",
    );
    await expect(inspectCubeLut(oneDimensional)).rejects.toThrow(/仅支持 3D/);

    const incomplete = await writeCube(
      "LUT_3D_SIZE 2\n0 0 0\n1 1 1\n",
      "incomplete.cube",
    );
    await expect(inspectCubeLut(incomplete)).rejects.toThrow(/需要 8 行/);
  });
});
