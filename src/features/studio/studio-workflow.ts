export type StudioWorkflowAsset = {
  id: string;
  title: string;
  available: boolean;
};

export type StudioWorkflowIssue = {
  id: "brief" | "assets" | "model";
  message: string;
};

export type StudioWorkflowStage = {
  id: "brief" | "assets" | "plan" | "finish";
  index: number;
  label: string;
  status: "complete" | "current" | "upcoming" | "blocked";
};

export type StudioWorkflowState = {
  stages: StudioWorkflowStage[];
  issues: StudioWorkflowIssue[];
  canGenerate: boolean;
  nextAction: "complete_brief" | "select_assets" | "fix_model" | "generate_plan" | "render_preview" | "export" | "done";
};

export function deriveStudioWorkflow(input: {
  goal: string;
  targetDurationSec?: number;
  selectedAssets: StudioWorkflowAsset[];
  planningModelReady: boolean;
  planningModelMessage?: string;
  hasPlan: boolean;
  hasPreview: boolean;
  hasExport: boolean;
}): StudioWorkflowState {
  const issues: StudioWorkflowIssue[] = [];
  const durationValid = input.targetDurationSec === undefined
    || (Number.isFinite(input.targetDurationSec) && input.targetDurationSec > 0);
  const briefProblems = [
    ...(input.goal.trim().length > 0 ? [] : ["填写剪辑目标"]),
    ...(durationValid ? [] : ["设置有效目标时长"]),
  ];
  const briefReady = briefProblems.length === 0;
  if (!briefReady) issues.push({ id: "brief", message: briefProblems.join("；") });

  const assetsReady = input.selectedAssets.length > 0
    && input.selectedAssets.every((asset) => asset.available);
  if (input.selectedAssets.length === 0) {
    issues.push({ id: "assets", message: "至少选择一条素材" });
  } else {
    const missing = input.selectedAssets.filter((asset) => !asset.available);
    if (missing.length > 0) {
      issues.push({
        id: "assets",
        message: `${missing.map((asset) => asset.title).join("、")} 缺少本地文件`,
      });
    }
  }

  if (!input.planningModelReady) {
    issues.push({
      id: "model",
      message: input.planningModelMessage || "配置可用的文本规划模型",
    });
  }

  const canGenerate = issues.length === 0;
  const stageReady = [briefReady, assetsReady, input.hasPlan, input.hasExport];
  const firstIncomplete = stageReady.findIndex((ready) => !ready);
  const labels = ["Brief", "素材", "方案", "精修与导出"] as const;
  const ids = ["brief", "assets", "plan", "finish"] as const;
  const stages = ids.map((id, index): StudioWorkflowStage => {
    if (stageReady[index]) return { id, index: index + 1, label: labels[index], status: "complete" };
    if (index === firstIncomplete) {
      const blocked = (id === "plan" && !canGenerate) || (id === "finish" && !input.hasPlan);
      return { id, index: index + 1, label: labels[index], status: blocked ? "blocked" : "current" };
    }
    return { id, index: index + 1, label: labels[index], status: "upcoming" };
  });

  const nextAction = !briefReady
    ? "complete_brief"
    : !assetsReady
      ? "select_assets"
      : !input.planningModelReady
        ? "fix_model"
        : !input.hasPlan
          ? "generate_plan"
          : !input.hasPreview
            ? "render_preview"
            : !input.hasExport
              ? "export"
              : "done";

  return { stages, issues, canGenerate, nextAction };
}
