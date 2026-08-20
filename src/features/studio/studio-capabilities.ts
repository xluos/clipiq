export type StudioCapabilityState = "ready" | "blocked" | "unavailable";

export type StudioCapability = {
  state: StudioCapabilityState;
  message: string;
  userAction?: "generate_plan" | "use_electron" | "fix_plan";
};

export type StudioCapabilities = {
  preview: StudioCapability;
  videoExport: StudioCapability;
  packageExport: StudioCapability;
  jianyingExport: StudioCapability;
};

function capability(input: {
  hasPlan: boolean;
  planValid: boolean;
  supported: boolean;
  label: string;
}): StudioCapability {
  if (!input.hasPlan) {
    return { state: "blocked", message: `先生成粗剪方案，再${input.label}`, userAction: "generate_plan" };
  }
  if (!input.planValid) {
    return { state: "blocked", message: `当前方案未通过校验，不能${input.label}`, userAction: "fix_plan" };
  }
  if (!input.supported) {
    return { state: "unavailable", message: `当前环境不支持${input.label}`, userAction: "use_electron" };
  }
  return { state: "ready", message: `可以${input.label}` };
}

export function deriveStudioCapabilities(input: {
  hasPlan: boolean;
  planValid: boolean;
  previewSupported: boolean;
  videoExportSupported: boolean;
  packageExportSupported: boolean;
  jianyingExportSupported: boolean;
}): StudioCapabilities {
  return {
    preview: capability({ ...input, supported: input.previewSupported, label: "生成预览" }),
    videoExport: capability({ ...input, supported: input.videoExportSupported, label: "导出成片" }),
    packageExport: capability({ ...input, supported: input.packageExportSupported, label: "导出素材包" }),
    jianyingExport: capability({ ...input, supported: input.jianyingExportSupported, label: "导出剪映草稿" }),
  };
}
