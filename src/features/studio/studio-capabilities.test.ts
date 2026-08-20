import { describe, expect, it } from "vitest";
import { deriveStudioCapabilities } from "./studio-capabilities";

describe("deriveStudioCapabilities", () => {
  it("blocks every delivery action until a plan exists", () => {
    const capabilities = deriveStudioCapabilities({
      hasPlan: false,
      planValid: false,
      previewSupported: true,
      videoExportSupported: true,
      packageExportSupported: true,
      jianyingExportSupported: true,
    });
    expect(Object.values(capabilities).every((item) => item.state === "blocked")).toBe(true);
    expect(capabilities.videoExport.userAction).toBe("generate_plan");
  });

  it("distinguishes an invalid plan from an unsupported browser environment", () => {
    const invalid = deriveStudioCapabilities({
      hasPlan: true,
      planValid: false,
      previewSupported: true,
      videoExportSupported: true,
      packageExportSupported: true,
      jianyingExportSupported: true,
    });
    expect(invalid.preview.userAction).toBe("fix_plan");

    const browser = deriveStudioCapabilities({
      hasPlan: true,
      planValid: true,
      previewSupported: false,
      videoExportSupported: false,
      packageExportSupported: false,
      jianyingExportSupported: false,
    });
    expect(browser.preview.state).toBe("unavailable");
    expect(browser.videoExport.userAction).toBe("use_electron");
  });

  it("marks supported actions ready for a valid plan", () => {
    const capabilities = deriveStudioCapabilities({
      hasPlan: true,
      planValid: true,
      previewSupported: true,
      videoExportSupported: true,
      packageExportSupported: true,
      jianyingExportSupported: true,
    });
    expect(Object.values(capabilities).every((item) => item.state === "ready")).toBe(true);
  });
});
