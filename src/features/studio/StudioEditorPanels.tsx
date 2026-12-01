import { type FunctionComponent, useState } from "react";
import { Captions, ClipboardCheck, Mic2, Sparkles } from "lucide-react";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import type {
  AutoRoughCutRunSummary,
  EditPlan,
  EditScriptReviewReport,
  MaterialAudit,
  OverlayItem,
  OverlayTemplateDefinition,
  StudioStep,
  Video,
} from "../../types";

function formatRunDuration(durationMs: number): string {
  if (durationMs < 60_000) return `${(durationMs / 1_000).toFixed(1)}s`;
  const minutes = Math.floor(durationMs / 60_000);
  const seconds = Math.round((durationMs % 60_000) / 1_000);
  return `${minutes}m ${seconds}s`;
}

export function AutoRoughCutRunPanel({
  summary,
}: {
  summary: AutoRoughCutRunSummary;
}) {
  const stageFacts = [
    ["导入", summary.stageDurationMs.import],
    ["分析", summary.stageDurationMs.analysis],
    ["规划", summary.stageDurationMs.planning],
    ["复审", summary.stageDurationMs.critic],
    ["渲染", summary.stageDurationMs.render],
  ] as const;
  const playableCount = summary.variants.filter((variant) =>
    variant.preview
  ).length;
  return (
    <section className="mb-4 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/60 p-4">
      <div className="flex items-start gap-3">
        <div className="h-8 w-8 shrink-0 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 flex items-center justify-center">
          <Sparkles className="h-4 w-4 text-slate-600 dark:text-slate-300" strokeWidth={1.5} />
        </div>
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <h3 className="text-[14px] font-semibold text-slate-900 dark:text-slate-100">
              自动粗剪运行
            </h3>
            <span className="rounded-sm bg-emerald-50 dark:bg-emerald-950/40 px-1.5 py-0.5 text-[10px] font-mono text-emerald-700 dark:text-emerald-300">
              {playableCount}/{summary.variants.length} 可播放
            </span>
          </div>
          <div className="mt-1 truncate text-[10.5px] font-mono text-slate-500 dark:text-slate-400" title={summary.directoryPath}>
            {summary.directoryPath}
          </div>
        </div>
        <div className="text-right">
          <div className="text-[20px] leading-none font-mono font-medium text-slate-900 dark:text-slate-100">
            {formatRunDuration(summary.totalDurationMs)}
          </div>
          <div className="mt-1 text-[10px] font-mono text-slate-500">
            总耗时
          </div>
        </div>
      </div>

      <div className="mt-3 grid grid-cols-5 gap-2">
        {stageFacts.map(([label, durationMs]) => (
          <div
            key={label}
            className="rounded-md bg-slate-50 dark:bg-slate-800/60 px-2 py-1.5"
          >
            <div className="text-[10px] text-slate-500">{label}</div>
            <div className="mt-0.5 text-[11.5px] font-mono text-slate-800 dark:text-slate-200">
              {formatRunDuration(durationMs)}
            </div>
          </div>
        ))}
      </div>

      <div className="mt-3 flex flex-wrap gap-x-4 gap-y-1 text-[10.5px] font-mono text-slate-500 dark:text-slate-400">
        <span>{summary.mode === "auto" ? "Auto" : "高级"}</span>
        <span>目标 {formatTimeShort(summary.targetDurationSec)}</span>
        <span>素材 {summary.selectedFileCount}</span>
        <span>新分析 {summary.analyzedFileCount}</span>
        <span>复用 {summary.reusedAnalysisCount}</span>
        <span>Holdout 隔离 {summary.excludedHoldoutFiles.length}</span>
      </div>
    </section>
  );
}

const SCRIPT_REVIEW_DIMENSIONS: Array<[
  keyof EditScriptReviewReport["dimensions"],
  string,
]> = [
  ["narrativeStructure", "叙事结构"],
  ["chronology", "时间连贯"],
  ["sourceCoverage", "素材覆盖"],
  ["clipSelection", "片段选择"],
  ["pacingPlan", "计划节奏"],
  ["dialogueCaption", "对白字幕"],
  ["openingEnding", "开头结尾"],
  ["executability", "可执行性"],
];

export function ScriptReviewPanel({
  state,
  busy,
  error,
  onReview,
  onFinalize,
}: {
  state: EditPlan["provenance"]["scriptReview"];
  busy: boolean;
  error: string;
  onReview: () => void;
  onFinalize: () => void;
}) {
  const review = state?.review;
  const status = state?.status || "pending";
  const statusView = {
    pending: {
      label: review ? "待修订" : "未复审",
      cls: "bg-amber-50 dark:bg-amber-950/40 text-amber-700 dark:text-amber-300",
    },
    passed: {
      label: "已定稿",
      cls: "bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300",
    },
    converged: {
      label: "已收敛",
      cls: "bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300",
    },
    limit_reached: {
      label: "已完成轮次",
      cls: "bg-amber-50 dark:bg-amber-950/40 text-amber-700 dark:text-amber-300",
    },
  }[status];
  return (
    <section className="mb-4 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/60 p-4">
      <div className="flex items-start gap-3">
        <div className="h-8 w-8 shrink-0 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 flex items-center justify-center">
          <ClipboardCheck className="h-4 w-4 text-slate-600 dark:text-slate-300" strokeWidth={1.5} />
        </div>
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <h3 className="text-[14px] font-semibold text-slate-900 dark:text-slate-100">
              剪辑脚本复审
            </h3>
            <span className={`rounded-sm px-1.5 py-0.5 text-[10px] font-mono ${statusView.cls}`}>
              {statusView.label}
            </span>
          </div>
          <div className="mt-1 text-[12px] text-slate-500 dark:text-slate-400">
            {review
              ? `${state?.round || 1}/${state?.maxRounds || 1} 轮 · ${review.generatedBy.model}`
              : "结构、顺序、字幕与素材去留"}
          </div>
        </div>
        {review && (
          <div className="text-right">
            <div className="text-[22px] leading-none font-mono font-medium text-slate-900 dark:text-slate-100">
              {review.overallScore.toFixed(1)}
            </div>
            <div className="mt-1 text-[10px] font-mono text-slate-500">
              目标 {state?.targetScore || 85}
            </div>
          </div>
        )}
      </div>

      {review && (
        <>
          <div className="mt-3 grid grid-cols-4 gap-2">
            {SCRIPT_REVIEW_DIMENSIONS.map(([key, label]) => (
              <div
                key={key}
                className="rounded-md bg-slate-50 dark:bg-slate-800/60 px-2 py-1.5"
              >
                <div className="text-[10px] text-slate-500">{label}</div>
                <div className="mt-0.5 text-[11.5px] font-mono text-slate-800 dark:text-slate-200">
                  {review.dimensions[key].toFixed(0)}
                </div>
              </div>
            ))}
          </div>
          {review.strengths.length > 0 && (
            <div className="mt-3 text-[12px] leading-relaxed text-slate-600 dark:text-slate-300">
              {review.strengths.slice(0, 2).join("；")}
            </div>
          )}
          {review.issues.length > 0 && (
            <div className="mt-2 space-y-1">
              {review.issues.slice(0, 4).map((issue) => (
                <div
                  key={issue.id}
                  className="rounded-md bg-amber-50 dark:bg-amber-950/30 px-2 py-1.5 text-[11.5px] text-amber-800 dark:text-amber-200"
                >
                  {issue.claim}
                </div>
              ))}
            </div>
          )}
        </>
      )}

      {error && (
        <div className="mt-3 rounded-md bg-red-50 dark:bg-red-950/30 px-2 py-1.5 text-[11.5px] text-red-700 dark:text-red-300">
          {error}
        </div>
      )}
      <div className="mt-3 flex items-center gap-2">
        <button
          onClick={onReview}
          disabled={busy}
          className="h-8 px-3 rounded-md border border-slate-300 dark:border-slate-700 text-[12px] text-slate-700 dark:text-slate-300 disabled:opacity-50"
        >
          {busy ? "复审中…" : "评分一次"}
        </button>
        <button
          onClick={onFinalize}
          disabled={busy}
          className="h-8 px-3 rounded-md border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-[12px] text-slate-800 dark:text-slate-200 disabled:opacity-50"
        >
          {busy ? "复审中…" : "自动复审并定稿"}
        </button>
        <span className="text-[10.5px] font-mono text-slate-500">
          最多 3 轮
        </span>
      </div>
    </section>
  );
}

export function MaterialAuditPanel({
  audit,
  assetTitle,
}: {
  audit: MaterialAudit;
  assetTitle: (videoId: string) => string;
}) {
  return (
    <details className="mb-4 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/60">
      <summary className="cursor-pointer list-none px-4 py-3">
        <div className="flex items-center gap-3">
          <div className="min-w-0 flex-1">
            <div className="text-[13px] font-semibold text-slate-900 dark:text-slate-100">
              全部素材去留审计
            </div>
            <div className="mt-1 text-[10.5px] font-mono text-slate-500">
              已分析 {audit.analyzedSourceCount}/{audit.sourceCount} ·
              采用 {audit.includedSourceCount} · 排除 {audit.excludedSourceCount}
            </div>
          </div>
          <span className={`rounded-sm px-1.5 py-0.5 text-[10px] font-mono ${
            audit.complete
              ? "bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300"
              : "bg-amber-50 dark:bg-amber-950/40 text-amber-700 dark:text-amber-300"
          }`}>
            {audit.complete ? "完整" : "待补全"}
          </span>
        </div>
      </summary>
      <div className="border-t border-slate-200 dark:border-slate-800 px-4 py-2">
        {audit.decisions
          .slice()
          .sort((left, right) => left.chronologyIndex - right.chronologyIndex)
          .map((decision) => (
            <div
              key={decision.videoId}
              className="grid grid-cols-[88px_1fr] gap-3 border-b border-slate-100 dark:border-slate-800 py-2.5 last:border-b-0"
            >
              <div>
                <span className={`rounded-sm px-1.5 py-0.5 text-[10px] font-mono ${
                  decision.decision === "included"
                    ? "bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300"
                    : "bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300"
                }`}>
                  {decision.decision === "included" ? "采用" : "排除"}
                </span>
                <div className="mt-1 text-[10px] font-mono text-slate-500">
                  {(decision.selectedDurationUs / 1_000_000).toFixed(1)}s
                </div>
              </div>
              <div className="min-w-0">
                <div className="truncate text-[11px] font-mono text-slate-700 dark:text-slate-300">
                  {assetTitle(decision.videoId)}
                </div>
                <div className="mt-1 text-[11.5px] leading-relaxed text-slate-600 dark:text-slate-400">
                  {decision.reason}
                </div>
              </div>
            </div>
          ))}
      </div>
    </details>
  );
}

export const CaptionEditor: FunctionComponent<{
  initialText: string;
  disabled: boolean;
  onSave: (text: string) => Promise<boolean>;
}> = ({ initialText, disabled, onSave }) => {
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState(initialText);

  if (!editing) {
    return (
      <button
        onClick={() => setEditing(true)}
        disabled={disabled}
        className="h-7 px-2 inline-flex items-center gap-1 rounded-md border border-slate-300 dark:border-slate-700 text-[11.5px] text-slate-600 dark:text-slate-300 disabled:opacity-50"
      >
        <Captions className="w-3 h-3" strokeWidth={1.5} />
        改字幕
      </button>
    );
  }
  return (
    <div className="flex items-center gap-1.5 basis-full mt-1">
      <input
        value={value}
        onChange={(event) => setValue(event.target.value)}
        className="h-8 flex-1 min-w-0 px-2 rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-[12px] text-slate-800 dark:text-slate-200"
      />
      <button
        onClick={async () => {
          if (await onSave(value)) setEditing(false);
        }}
        disabled={disabled || !value.trim()}
        className="h-8 px-2 rounded-md bg-indigo-600 text-white text-[11.5px] disabled:opacity-50"
      >
        保存
      </button>
      <button
        onClick={() => {
          setValue(initialText);
          setEditing(false);
        }}
        className="h-8 px-2 rounded-md border border-slate-300 dark:border-slate-700 text-[11.5px] text-slate-600 dark:text-slate-300"
      >
        取消
      </button>
    </div>
  );
};

export const VoiceoverEditor: FunctionComponent<{
  initialText: string;
  synthesized: boolean;
  disabled: boolean;
  busy: boolean;
  onSave: (text: string) => Promise<boolean>;
  onRemove?: () => Promise<boolean>;
}> = ({ initialText, synthesized, disabled, busy, onSave, onRemove }) => {
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState(initialText);

  if (!editing) {
    return (
      <button
        onClick={() => setEditing(true)}
        disabled={disabled}
        className="h-7 px-2 inline-flex items-center gap-1 rounded-md border border-slate-300 dark:border-slate-700 text-[11.5px] text-slate-600 dark:text-slate-300 disabled:opacity-50"
      >
        <Mic2 className="w-3 h-3" strokeWidth={1.5} />
        {initialText ? (synthesized ? "改旁白" : "合成旁白") : "加旁白"}
      </button>
    );
  }

  return (
    <div className="basis-full mt-1 rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900/60 p-2">
      <textarea
        value={value}
        maxLength={500}
        onChange={(event) => setValue(event.target.value)}
        placeholder="输入这段镜头的旁白"
        className="min-h-16 w-full resize-y rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2 py-1.5 text-[12.5px] leading-relaxed text-slate-800 dark:text-slate-200"
      />
      <div className="mt-2 flex items-center gap-1.5">
        <button
          onClick={async () => {
            if (await onSave(value)) setEditing(false);
          }}
          disabled={disabled || !value.trim()}
          className="h-8 px-2 rounded-md bg-indigo-600 text-white text-[11.5px] disabled:opacity-50"
        >
          {busy ? "合成中…" : synthesized ? "重新合成" : "合成"}
        </button>
        {onRemove && (
          <button
            onClick={async () => {
              if (await onRemove()) setEditing(false);
            }}
            disabled={disabled}
            className="h-8 px-2 rounded-md text-[11.5px] text-red-600 dark:text-red-300 hover:bg-red-50 dark:hover:bg-red-950/30 disabled:opacity-50"
          >
            移除
          </button>
        )}
        <button
          onClick={() => {
            setValue(initialText);
            setEditing(false);
          }}
          className="h-8 px-2 rounded-md border border-slate-300 dark:border-slate-700 text-[11.5px] text-slate-600 dark:text-slate-300"
        >
          取消
        </button>
      </div>
    </div>
  );
};

export const OverlayTemplateEditor: FunctionComponent<{
  anchorClipId: string;
  templates: OverlayTemplateDefinition[];
  overlays: OverlayItem[];
  disabled: boolean;
  onApply: (templateKey: string, text: string) => Promise<boolean>;
  onRemove: (overlayId: string) => Promise<boolean>;
}> = ({
  anchorClipId,
  templates,
  overlays,
  disabled,
  onApply,
  onRemove,
}) => {
  const [editing, setEditing] = useState(false);
  const [templateKey, setTemplateKey] = useState(templates[0]?.key || "");
  const [text, setText] = useState("");
  const selected = templates.find((template) => template.key === templateKey);
  const templateByKey = new Map<string, OverlayTemplateDefinition>(
    templates.map((template) => [template.key, template]),
  );

  if (!editing) {
    return (
      <button
        onClick={() => setEditing(true)}
        disabled={disabled || templates.length === 0}
        className="h-7 px-2 inline-flex items-center gap-1 rounded-md border border-slate-300 dark:border-slate-700 text-[11.5px] text-slate-600 dark:text-slate-300 disabled:opacity-50"
      >
        <Sparkles className="w-3 h-3" strokeWidth={1.5} />
        {overlays.length > 0 ? `视觉模板 · ${overlays.length}` : "加视觉模板"}
      </button>
    );
  }

  return (
    <div
      data-overlay-editor={anchorClipId}
      className="basis-full mt-1 rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900/60 p-2"
    >
      {overlays.length > 0 && (
        <div className="mb-2 space-y-1">
          {overlays.map((overlay) => (
            <div
              key={overlay.id}
              className="flex items-center gap-2 rounded-md border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-950 px-2 py-1.5"
            >
              <span className="min-w-0 flex-1 truncate text-[11.5px] text-slate-700 dark:text-slate-300">
                {templateByKey.get(overlay.resourceKey || "")?.label || "视觉模板"}
                {overlay.text ? ` · ${overlay.text}` : ""}
              </span>
              <span className="font-mono text-[10px] text-slate-500">
                {formatTimeShort((overlay.endUs - overlay.startUs) / 1_000_000)}
              </span>
              <button
                onClick={() => onRemove(overlay.id)}
                disabled={disabled}
                className="h-6 px-1.5 rounded-sm text-[10.5px] text-red-600 dark:text-red-300 hover:bg-red-50 dark:hover:bg-red-950/30 disabled:opacity-50"
              >
                移除
              </button>
            </div>
          ))}
        </div>
      )}
      <div className="flex items-center gap-1.5">
        <select
          value={templateKey}
          onChange={(event) => {
            setTemplateKey(event.target.value);
            setText("");
          }}
          disabled={disabled}
          className="h-8 min-w-32 rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2 text-[11.5px] text-slate-700 dark:text-slate-200"
        >
          {templates.map((template) => (
            <option key={template.key} value={template.key}>
              {template.label}
            </option>
          ))}
        </select>
        {selected?.textRequired && (
          <input
            value={text}
            maxLength={selected.maxTextLength}
            onChange={(event) => setText(event.target.value)}
            placeholder="输入花字"
            className="h-8 min-w-0 flex-1 rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2 text-[11.5px] text-slate-800 dark:text-slate-200"
          />
        )}
        <button
          onClick={async () => {
            if (selected && await onApply(selected.key, text)) {
              setEditing(false);
              setText("");
            }
          }}
          disabled={
            disabled
            || !selected
            || Boolean(selected.textRequired && !text.trim())
          }
          className="h-8 px-2 rounded-md bg-indigo-600 text-white text-[11.5px] disabled:opacity-50"
        >
          应用
        </button>
        <button
          onClick={() => {
            setText("");
            setEditing(false);
          }}
          className="h-8 px-2 rounded-md border border-slate-300 dark:border-slate-700 text-[11.5px] text-slate-600 dark:text-slate-300"
        >
          取消
        </button>
      </div>
      {selected && (
        <p className="mt-1.5 text-[10.5px] text-slate-500 dark:text-slate-400">
          {selected.description}
        </p>
      )}
    </div>
  );
};

export const KVRow: FunctionComponent<{
  label: string;
  value: string;
  options: Array<string | { value: string; label: string }>;
  onChange: (v: string) => void;
}> = ({ label, value, options, onChange }) => {
  const normalized = options.map((option) =>
    typeof option === "string" ? { value: option, label: option } : option);
  return (
    <div className="flex items-center justify-between gap-2 px-3 py-2 mb-1.5 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/60">
      <span className="shrink-0 text-[10.5px] font-mono tracking-wider uppercase text-slate-500 dark:text-slate-400">
        {label}
      </span>
      <Select value={value} onValueChange={onChange}>
        <SelectTrigger
          size="sm"
          className="h-7 w-auto min-w-[120px] justify-end border-0 bg-transparent px-1.5 text-[12.5px] text-slate-900 shadow-none focus-visible:ring-0 dark:bg-transparent dark:text-slate-100"
        >
          <SelectValue />
        </SelectTrigger>
        <SelectContent align="end">
          {normalized.map((option) => (
            <SelectItem key={option.value} value={option.value}>
              {option.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );
};

export function collectMissingShots(steps: StudioStep[]): string[] {
  return steps
    .map((step) => step.missing?.trim())
    .filter((value): value is string => Boolean(value));
}

const TECHNIQUE_BADGE_LABELS: Record<string, string> = {
  cold_open: "高光开场",
  punch_in: "跳切放大 1.14x",
  ken_burns_in: "缓慢推镜",
  ken_burns_out: "缓慢拉远",
  broll_cutaway: "空镜切入",
  beat_cut: "鼓点卡点",
  speed_montage: "加速蒙太奇",
  chapter_open: "章节引入",
};

const TRANSITION_BADGE_LABELS: Record<string, string> = {
  dissolve: "叠化",
  fade: "渐隐",
  slide: "横滑",
  flash_white: "闪白",
  zoom_in: "推进",
  whip_pan: "甩镜",
  film_burn: "胶片闪光",
  glitch: "故障切",
};

export function describeClipCraftBadges(
  plan: EditPlan | null | undefined,
  clipIndex: number,
): string[] {
  if (!plan) return [];
  const primary = plan.tracks.find(
    (track) => track.kind === "video" && track.role !== "broll",
  );
  if (!primary || primary.kind !== "video") return [];
  const clip = primary.items[clipIndex];
  if (!clip) return [];

  const badges: string[] = [];
  if (clip.technique && TECHNIQUE_BADGE_LABELS[clip.technique]) {
    badges.push(TECHNIQUE_BADGE_LABELS[clip.technique]);
  } else if (clip.motionKeyframes && clip.motionKeyframes.length >= 2) {
    const delta =
      clip.motionKeyframes[clip.motionKeyframes.length - 1].scale -
      clip.motionKeyframes[0].scale;
    badges.push(delta >= 0 ? "缓慢推镜" : "缓慢拉远");
  }

  if (clip.speed && Math.abs(clip.speed - 1) >= 0.08) {
    badges.push(`${clip.speed.toFixed(2).replace(/\.?0+$/, "")}x`);
  }

  const incoming = plan.transitions.find(
    (item) => item.toClipId === clip.id && item.type !== "cut",
  );
  if (incoming && TRANSITION_BADGE_LABELS[incoming.type]) {
    badges.push(`转场 · ${TRANSITION_BADGE_LABELS[incoming.type]}`);
  }

  const clipEndUs =
    clip.timelineInUs + Math.round((clip.sourceOutUs - clip.sourceInUs) / clip.speed);
  const brollClips = plan.tracks
    .filter((track) => track.kind === "video" && track.role === "broll")
    .flatMap((track) => (track.kind === "video" ? track.items : []));
  const hasBroll = brollClips.some((broll) => {
    const brollEndUs =
      broll.timelineInUs + Math.round((broll.sourceOutUs - broll.sourceInUs) / broll.speed);
    return (
      broll.anchorClipId === clip.id ||
      (broll.timelineInUs < clipEndUs && brollEndUs > clip.timelineInUs)
    );
  });
  if (hasBroll) {
    badges.push("空镜覆盖");
  }

  return badges;
}

export function editPlanToStudioSteps(
  plan: EditPlan,
  assets: Video[],
): StudioStep[] {
  const videoTrack = plan.tracks.find(
    (track) => track.kind === "video" && track.role !== "broll",
  );
  if (!videoTrack || videoTrack.kind !== "video") return [];
  const captionTrack = plan.tracks.find((track) => track.kind === "caption");
  const durationWarning = plan.validation.warnings
    .find((issue) => issue.code === "TARGET_DURATION_MISS");

  return videoTrack.items.map((clip, index) => {
    const durationUs = Math.round((clip.sourceOutUs - clip.sourceInUs) / clip.speed);
    const startSec = clip.timelineInUs / 1_000_000;
    const endSec = (clip.timelineInUs + durationUs) / 1_000_000;
    const asset = assets.find((item) => item.id === clip.videoId);
    const subtitle = (captionTrack?.kind === "caption"
      ? captionTrack.items.filter((cue) => cue.sourceClipId === clip.id)
      : clip.evidence?.subtitleSegments || [])
      .map((segment) => segment.text)
      .filter(Boolean)
      .join(" ");
    const body = [
      clip.evidence?.eventSummary,
      subtitle ? `对白：${subtitle}` : undefined,
    ].filter(Boolean).join(" · ") || clip.selectionReason;

    return {
      index: index + 1,
      label: `${clip.selectionReason} · ${formatTimeShort(startSec)}-${formatTimeShort(endSec)}`,
      startSec,
      endSec,
      body,
      shotRefs: [{
        assetProjectId: clip.videoId,
        shotId: clip.shotId,
        rangeStart: clip.sourceInUs / 1_000_000,
        rangeEnd: clip.sourceOutUs / 1_000_000,
        note: `${asset?.title || clip.videoId} · ${clip.evidence?.eventSummary || clip.shotId}`,
      }],
      ...(durationWarning && index === videoTrack.items.length - 1
        ? { missing: "有效素材不足，粗剪时长未达到目标" }
        : {}),
    };
  });
}

export function formatTimeShort(sec?: number): string {
  if (sec == null) return "—";
  const s = Math.max(0, Math.round(sec));
  const m = Math.floor(s / 60);
  const r = s % 60;
  return `${m}:${String(r).padStart(2, "0")}`;
}

