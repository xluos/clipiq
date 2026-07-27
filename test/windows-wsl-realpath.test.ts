import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";

const require = createRequire(import.meta.url);
const {
  remapWslNetworkPath,
}: {
  remapWslNetworkPath: (
    value: string | Buffer,
    nativeRoot: string,
    mappedDriveRoot: string,
  ) => string | Buffer;
} = require("../scripts/windows-wsl-realpath.cjs");

describe("Windows WSL 映射盘 realpath 兼容", () => {
  it("把同一 WSL share 的 UNC 路径稳定映射回当前盘符", () => {
    expect(remapWslNetworkPath(
      "\\\\wsl$\\Ubuntu-24.04\\home\\xluos\\clipiq\\node_modules\\vitest",
      "\\\\wsl$\\Ubuntu-24.04\\",
      "Z:\\",
    )).toBe("Z:\\home\\xluos\\clipiq\\node_modules\\vitest");
    expect(remapWslNetworkPath(
      "\\\\WSL$\\UBUNTU-24.04",
      "\\\\wsl$\\Ubuntu-24.04",
      "Z:",
    )).toBe("Z:");
  });

  it("不改写其他 share 或只有字符串前缀相似的路径", () => {
    expect(remapWslNetworkPath(
      "\\\\server\\share\\clipiq",
      "\\\\wsl$\\Ubuntu-24.04",
      "Z:",
    )).toBe("\\\\server\\share\\clipiq");
    expect(remapWslNetworkPath(
      "\\\\wsl$\\Ubuntu-24.04-backup\\clipiq",
      "\\\\wsl$\\Ubuntu-24.04",
      "Z:",
    )).toBe("\\\\wsl$\\Ubuntu-24.04-backup\\clipiq");
  });

  it("保留 realpathSync.native 的 Buffer 返回类型", () => {
    const result = remapWslNetworkPath(
      Buffer.from("\\\\wsl$\\Ubuntu-24.04\\home\\xluos\\clipiq"),
      "\\\\wsl$\\Ubuntu-24.04",
      "Z:",
    );

    expect(Buffer.isBuffer(result)).toBe(true);
    expect(result.toString()).toBe("Z:\\home\\xluos\\clipiq");
  });
});
