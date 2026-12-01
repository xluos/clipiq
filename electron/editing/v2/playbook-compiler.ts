import type {
  AnyMethodology,
  PackagingDensity,
  PacingDensity,
} from "../../../src/types";
import type { EditingPlaybook, NarrativeSkeleton } from "./types";

export type RawMethodologyRecord = {
  id: string;
  label?: string;
  data: AnyMethodology;
};

export type CompilePlaybookInput = {
  methodologies?: RawMethodologyRecord[];
  targetPlatform?: string;
  stylePreset?: string;
  packagingDensity?: PackagingDensity;
  pacingDensity?: PacingDensity;
  targetAslSec?: number;
};

function resolvePreferredSkeleton(
  stylePreset: string,
  targetPlatform?: string,
  methodologyText?: string,
): NarrativeSkeleton | "auto" {
  const joined = `${stylePreset} ${targetPlatform || ""} ${methodologyText || ""}`.toLowerCase();
  if (stylePreset === "highlight_reel" || joined.includes("蒙太奇") || joined.includes("集锦")) {
    return "mood_montage";
  }
  if (joined.includes("结果前置") || joined.includes("成品前置") || joined.includes("种草") || joined.includes("探店")) {
    return "climax_first";
  }
  if (stylePreset === "vlog") {
    return "cold_open_flashback";
  }
  if (stylePreset === "freeform" || !stylePreset) {
    return "auto";
  }
  return "auto";
}

export function compileEditingPlaybook(input: CompilePlaybookInput): EditingPlaybook {
  const stylePreset = String(input.stylePreset || "freeform").trim() || "freeform";
  const packagingDensity: PackagingDensity =
    input.packagingDensity === "minimal" || input.packagingDensity === "rich"
      ? input.packagingDensity
      : "standard";
  const pacingDensity: PacingDensity =
    input.pacingDensity === "compact" || input.pacingDensity === "relaxed"
      ? input.pacingDensity
      : "balanced";
  const targetAslSec = Number.isFinite(input.targetAslSec) && (input.targetAslSec as number) > 0
    ? Number((input.targetAslSec as number).toFixed(2))
    : pacingDensity === "compact"
      ? 1.8
      : pacingDensity === "relaxed"
        ? 4.2
        : 2.8;

  const methodologyIds: string[] = [];
  const methodologySourceLabels: string[] = [];
  const methodologyItems: string[] = [];
  const hookHints: string[] = [];
  const structureHints: string[] = [];
  const pacingHints: string[] = [];
  const visualHints: string[] = [];

  for (const record of input.methodologies || []) {
    if (!record?.data) continue;
    methodologyIds.push(record.id);
    if (record.label) methodologySourceLabels.push(record.label);

    const data = record.data;
    if (data.hooks?.summary) hookHints.push(data.hooks.summary.trim());
    if (data.structure?.summary) structureHints.push(data.structure.summary.trim());
    if (data.pacing?.summary) pacingHints.push(data.pacing.summary.trim());
    if (data.visual?.summary) visualHints.push(data.visual.summary.trim());

    for (const item of data.playbook || []) {
      const line = [item.title, item.detail].filter(Boolean).join("：").trim();
      if (line) methodologyItems.push(line);
    }
    for (const item of data.commonalities || []) {
      const line = [item.title, item.detail].filter(Boolean).join("：").trim();
      if (line && methodologyItems.length < 12) methodologyItems.push(line);
    }
  }

  const platform = String(input.targetPlatform || "").trim() || undefined;
  const platformShortForm = Boolean(
    platform && (platform.includes("抖音") || platform.includes("小红书") || platform.includes("TikTok")),
  );

  const hookRule = hookHints.length > 0
    ? hookHints.join("；")
    : platformShortForm
      ? "前 2.5 秒直接切入全片最具视觉反差、最好看成品或最有感染力的现场反应瞬间（Cold Open），禁止平淡铺垫。"
      : "开头优先使用高冲击画面或高光瞬间建立悬念钩子，迅速交代本片看点。";

  const structureRule = structureHints.length > 0
    ? structureHints.join("；")
    : "禁止机械照搬文件编号顺序做流水账；同一场景连拍的多条素材只精选最佳 Take，章节内部按「建立远景 → 动作/细节特写 → 人物反应/现场原声」组织景别递进。";

  const pacingRule = pacingHints.length > 0
    ? `${pacingHints.join("；")}（目标平均镜长约 ${targetAslSec}s）`
    : pacingDensity === "compact"
      ? `高密快切节奏（目标平均镜长 ~${targetAslSec}s）：蒙太奇短镜头控制在 1.0-2.2s，果断砍掉过渡铺垫，保持高光密集推进。`
      : pacingDensity === "relaxed"
        ? `舒展呼吸节奏（目标平均镜长 ~${targetAslSec}s）：短镜头与 4-7s 的环境留白/现场对话交替，保留完整情绪余韵。`
        : `多短一长呼吸节奏（目标平均镜长 ~${targetAslSec}s）：连续 2-3 个 1.3-2.5s 的动作或细节特写后，接 1 个 3.5-6s 的主叙事或现场原声镜头，拒绝等长节拍器式平切。`;

  const visualRule = visualHints.length > 0
    ? visualHints.join("；")
    : packagingDensity === "minimal"
      ? "克制素剪：以干净硬切与少量自然叠化/黑场为主，仅在必要处保留精炼标题。"
      : packagingDensity === "rich"
        ? "网感丰富包装：积极运用闪白/推进/滑动/胶片转场，配合开场大标题、章节角落胶囊与重点花字强化网感。"
        : "标准 Vlog 包装：连续动作保持利落硬切，时空切换适度使用闪白/推进/平滑滑动/叠化，开场与章节切换配简洁胶囊花字，长讲述穿插特写 B-roll 覆盖。";

  const preferredSkeleton = resolvePreferredSkeleton(
    stylePreset,
    platform,
    [...structureHints, ...methodologyItems].join(" "),
  );

  return {
    methodologyIds,
    methodologySourceLabels,
    ...(platform ? { targetPlatform: platform } : {}),
    stylePreset,
    packagingDensity,
    pacingDensity,
    targetAslSec,
    preferredSkeleton,
    hookRule,
    structureRule,
    pacingRule,
    visualRule,
    methodologyItems: methodologyItems.slice(0, 10),
  };
}

export function formatPlaybookForPrompt(playbook: EditingPlaybook): string {
  const lines = [
    `# 套剪策略与节奏蓝图`,
    ...(playbook.targetPlatform ? [`- 目标平台: ${playbook.targetPlatform}`] : []),
    `- 节奏档位: ${playbook.pacingDensity}（建议平均镜长 ~${playbook.targetAslSec}s）`,
    `- 包装密度: ${playbook.packagingDensity}`,
    ...(playbook.preferredSkeleton !== "auto"
      ? [`- 推荐叙事骨架: ${playbook.preferredSkeleton}`]
      : [`- 推荐叙事骨架: 根据素材自由选择（可选 cold_open_flashback | climax_first | mood_montage | chaptered_daylog）`]),
    `- 开场钩子要求: ${playbook.hookRule}`,
    `- 结构与选材准则: ${playbook.structureRule}`,
    `- 镜头节奏包络: ${playbook.pacingRule}`,
    `- 视觉转场与包装: ${playbook.visualRule}`,
  ];
  if (playbook.methodologyItems.length > 0) {
    lines.push(
      `- 对标方法论细则${playbook.methodologySourceLabels.length ? `（${playbook.methodologySourceLabels.join(" / ")}）` : ""}:`,
      ...playbook.methodologyItems.map((item) => `  • ${item}`),
    );
  }
  return lines.join("\n");
}
