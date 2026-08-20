import { describe, expect, it } from "vitest";
import { ClipIqIpcError, decodeIpcError } from "./ipc-error";

describe("IPC error decoding", () => {
  it("restores the code and recovery instruction from Electron's message", () => {
    const error = decodeIpcError(new Error(
      'Error invoking remote method: CLIPIQ_IPC_ERROR:{"code":"ANALYSIS_GET_FAILED","message":"读取失败","recoverable":true,"userAction":"重试"}',
    ));

    expect(error).toBeInstanceOf(ClipIqIpcError);
    expect(error).toMatchObject({
      code: "ANALYSIS_GET_FAILED",
      message: "读取失败",
      recoverable: true,
      userAction: "重试",
    });
  });
});
