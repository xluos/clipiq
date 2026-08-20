import { useApp } from "../AppContext";
import { useConfirm } from "../components/ConfirmDialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Progress } from "@/components/ui/progress";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  ArrowLeft,
  CheckCircle2,
  Copy,
  DatabaseBackup,
  DownloadCloud,
  FolderOpen,
  Loader2,
  Plug,
  Plus,
  RefreshCw,
  Settings2,
  Sparkles,
  Square,
  Trash2,
  XCircle,
} from "lucide-react";
import { Fragment, type FunctionComponent, type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  DefaultAnalysisPreset,
  ModelCapability,
  ModelDescriptor,
  ModelProvider,
  ProviderKind,
  ProviderModel,
  SlotAssignment,
  TaskAxis,
  TaskDifficulty,
  TaskSlotKey,
  VideoGenre,
  PipelineId,
} from "../types";
import type { CachePolicy, CacheScopeStats, CacheStats, ExtensionBridgeStatus, LlamaProgress, LlamaStatus, RuntimeStatus, YtDlpUpdateInfo } from "../electron-api";

type Section = "providers" | "tasks" | "deps" | "local" | "analysis" | "douyin" | "bridge" | "data";


const SECTION_GROUPS: Array<{ label: string; sections: Array<{ key: Section; label: string }> }> = [
  {
    label: "推荐配置",
    sections: [
      { key: "providers", label: "模型服务" },
      { key: "analysis", label: "默认分析" },
    ],
  },
  {
    label: "高级配置",
    sections: [
      { key: "tasks", label: "任务分配" },
      { key: "local", label: "本地推理" },
      { key: "deps", label: "本地依赖" },
      { key: "douyin", label: "抖音账号" },
      { key: "bridge", label: "浏览器插件桥" },
      { key: "data", label: "项目数据" },
    ],
  },
];

const SCOPE_LABELS_ZH: Record<string, string> = {
  "transcript": "字幕识别",
  "prefilter": "本地初筛",
  "shot-merger": "镜头合并",
  "summarizer": "全局聚合",
  "detect-genre": "视频类型识别",
  "main-analysis": "主分析",
  "danmaku-emotion": "弹幕情绪",
};

function whisperModelHint(modelId?: string) {
  switch (modelId) {
    case "whisper-tiny":
      return "~75 MB · 最快,但中文准确率一般,适合英文 / 噪声小的素材。";
    case "whisper-small":
      return "~466 MB · 中文较准,速度适中,常规拉片推荐。";
    case "whisper-medium":
      return "~1.5 GB · 准确率高,速度慢,长视频耗时较多。";
    case "whisper-large-v3-turbo":
      return "~1.6 GB · 最高准确率,适合专业字幕场景。";
    case "whisper-base":
    default:
      return "~142 MB · 默认选项,速度和准确率折中。";
  }
}

// ModelCapability (provider.models[i].capabilities) 的中文映射,任务分配 dropdown 用
import { PipelineRow, CAPABILITY_LABELS_ZH, type SlotMeta, type PipelineStage } from "../components/PipelineSlotPicker";
import { useSidecarReadiness } from "../hooks/useSidecarReadiness";

function formatBytes(bytes: number) {
  if (!bytes) return "0 B";
  const units = ["B", "KB", "MB", "GB"];
  let val = bytes;
  let unit = 0;
  while (val >= 1024 && unit < units.length - 1) {
    val /= 1024;
    unit += 1;
  }
  return `${val.toFixed(val >= 100 ? 0 : val >= 10 ? 1 : 2)} ${units[unit]}`;
}

export function SettingsScreen() {
  const { setCurrentScreen } = useApp();
  const [section, setSection] = useState<Section>("providers");

  return (
    <div className="flex-1 flex h-full">
      <main className="flex-1 flex bg-slate-50 dark:bg-[#0A0A0B] overflow-hidden">
        <aside className="w-48 border-r border-slate-200 dark:border-slate-800/50 bg-white dark:bg-[#0E0E10] p-4 space-y-1 overflow-y-auto hidden md:block">
          <div className="flex items-center gap-1.5 pl-1 mt-2 mb-4">
            <button
              type="button"
              onClick={() => setCurrentScreen("home")}
              className="p-1.5 -ml-1 text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-100 rounded-md hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
              title="返回首页"
            >
              <ArrowLeft className="w-4 h-4" />
            </button>
            <div className="text-xs font-bold text-slate-500 uppercase tracking-widest">设置</div>
          </div>
          {SECTION_GROUPS.map((group, groupIndex) => (
            <div key={group.label} className={groupIndex > 0 ? "pt-4" : ""}>
              <div className="px-3 pb-1.5 text-[10px] font-mono uppercase tracking-wider text-slate-400 dark:text-slate-500">
                {group.label}
              </div>
              <div className="space-y-1">
                {group.sections.map((s) => (
                  <button
                    key={s.key}
                    type="button"
                    onClick={() => setSection(s.key)}
                    className={`w-full text-left px-3 py-2 rounded-md text-sm transition-colors ${
                      section === s.key
                        ? "bg-indigo-50 dark:bg-indigo-600/20 text-indigo-600 dark:text-indigo-400 font-medium"
                        : "text-slate-600 hover:bg-slate-100 dark:text-slate-400 dark:hover:bg-slate-800/50"
                    }`}
                  >
                    {s.label}
                  </button>
                ))}
              </div>
            </div>
          ))}
        </aside>

        <div className="flex-1 overflow-y-auto p-8 md:p-12">
          <div className="max-w-4xl space-y-8">
            {section === "providers" && <ProvidersSection />}
            {section === "tasks" && <TaskAssignmentSection />}
            {section === "deps" && <DepsSection />}
            {section === "local" && <LocalInferenceSection />}
            {section === "analysis" && <AnalysisDefaultsSection />}
            {section === "douyin" && <DouyinAccountSection />}
            {section === "bridge" && <ExtensionBridgeSection />}
            {section === "data" && <DataSection />}
          </div>
        </div>
      </main>
    </div>
  );
}

function ProvidersSection() {
  const {
    providers,
    setProviders,
    activeVideoProviderId,
    setActiveVideoProviderId,
    activeAudioProviderId,
    setActiveAudioProviderId,
  } = useApp();
  const confirm = useConfirm();

  const videoProviders = useMemo(() => providers.filter((p) => p.kind === "video"), [providers]);
  const audioProviders = useMemo(() => providers.filter((p) => p.kind === "audio"), [providers]);

  const updateProvider = useCallback(
    (id: string, patch: Partial<ModelProvider>) => {
      setProviders((prev) => prev.map((p) => (p.id === id ? { ...p, ...patch } : p)));
    },
    [setProviders]
  );

  const handleAdd = (kind: ProviderKind) => {
    const id = `provider-${Date.now()}`;
    const draft: ModelProvider = kind === "audio"
      ? {
          id,
          name: "新语音模型",
          source: "remote",
          baseUrl: "https://api.openai.com/v1",
          apiKeyRef: "",
          endpointType: "openai_audio_transcriptions",
          inputMode: "keyframe_sequence",
          models: [
            {
              id: "whisper-1",
              label: "whisper-1",
              capabilities: ["audio_transcription"],
              language: "zh",
            },
          ],
          model: "whisper-1",
          kind: "audio",
          language: "zh",
        }
      : {
          id,
          name: "新视觉模型",
          source: "remote",
          baseUrl: "https://api.openai.com/v1",
          apiKeyRef: "",
          endpointType: "openai_chat_completions",
          inputMode: "auto",
          models: [
            {
              id: "gpt-4o-mini",
              label: "gpt-4o-mini",
              capabilities: ["vision", "reasoning"],
            },
          ],
          model: "gpt-4o-mini",
          kind: "video",
        };
    setProviders((prev) => [...prev, draft]);
  };

  const handleDelete = async (id: string) => {
    const p = providers.find((x) => x.id === id);
    if (!p) return;
    const ok = await confirm({
      title: "删除供应商",
      description: `确定删除「${p.name}」?`,
      confirmLabel: "删除",
      destructive: true,
    });
    if (!ok) return;
    setProviders((prev) => prev.filter((x) => x.id !== id));
    if (activeVideoProviderId === id) {
      const next = providers.find((x) => x.kind === "video" && x.id !== id);
      setActiveVideoProviderId(next?.id ?? null);
    }
    if (activeAudioProviderId === id) setActiveAudioProviderId(null);
  };

  return (
    <>
      <h2 className="text-2xl font-semibold tracking-tight text-slate-900 dark:text-slate-100">供应商</h2>
      <p className="text-sm text-slate-500 dark:text-slate-400 -mt-4">
        管理可用的模型供应商。
      </p>

      <ProviderGroup
        kind="video"
        title="视觉模型"
        emptyHint="暂无视觉模型"
        providers={videoProviders}
        activeId={activeVideoProviderId}
        onAdd={() => handleAdd("video")}
        onSetDefault={(id) => setActiveVideoProviderId(id)}
        onDelete={handleDelete}
        onUpdate={updateProvider}
      />

      <ProviderGroup
        kind="audio"
        title="字幕识别"
        emptyHint="暂无字幕识别服务"
        providers={audioProviders}
        activeId={activeAudioProviderId}
        onAdd={() => handleAdd("audio")}
        onSetDefault={(id) => setActiveAudioProviderId(id)}
        onDelete={handleDelete}
        onUpdate={updateProvider}
      />
    </>
  );
}

const SLOT_METAS: SlotMeta[] = [
  { key: "simple_vision", label: "简单 · 视觉", difficulty: "simple", axis: "vision", hint: "用于本地视觉初筛打标", used: true },
  { key: "medium_text", label: "中等 · 文本", difficulty: "medium", axis: "text", hint: "用于字幕推断视频类型", used: true },
  { key: "complex_vision", label: "复杂 · 视觉", difficulty: "complex", axis: "vision", hint: "用于主分析", used: true },
];

const CONTENT_STAGES: PipelineStage[] = [
  { num: "01", title: "字幕识别", badges: ["audio"], desc: "从音轨提取台词。", slot: "__audio__" },
  { num: "02", title: "内容分析", badges: ["complex · vision"], desc: "基于关键帧和字幕,分析视频内容、选题和受众。", slot: "complex_vision", isKey: true },
];

const PIPELINE_STAGES: PipelineStage[] = [
  { num: "01", title: "抽帧初筛", badges: ["simple · vision"], desc: "对每秒 1-2 帧的抽帧打标(场景类型、主体、是否空帧),过滤重复与低信息量帧。", slot: "simple_vision" },
  { num: "02", title: "字幕识别", badges: ["audio"], desc: "从音轨提取台词,作为节点字幕来源。", slot: "__audio__" },
  { num: "03", title: "镜头合并 + 全局摘要", badges: ["medium · text"], desc: "把同一镜头的若干帧合并成镜头描述,聚合成全局摘要并推断视频类型。", slot: "medium_text" },
  { num: "04", title: "主分析", badges: ["complex · vision"], desc: "基于镜头描述 + 字幕 + 关键帧,产出节点评审、方法论审计、情绪曲线。", slot: "complex_vision", isKey: true },
];

function ConcurrencyControl() {
  const [value, setValue] = useState(0);
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    window.videoAnalyzer?.getConfigField?.("pipelineConcurrency").then((v: any) => {
      setValue(Number(v) || 0);
      setLoaded(true);
    }).catch(() => setLoaded(true));
  }, []);

  const handleChange = (next: number) => {
    setValue(next);
    window.videoAnalyzer?.saveConfigField?.("pipelineConcurrency", next).catch(() => {});
  };

  if (!loaded) return null;

  const options = [
    { value: 0, label: "自动" },
    { value: 1, label: "1" },
    { value: 2, label: "2" },
    { value: 3, label: "3" },
    { value: 4, label: "4" },
    { value: 6, label: "6" },
  ];

  return (
    <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#14151a] px-4 py-3 flex items-center justify-between">
      <div>
        <div className="text-[13px] font-medium text-slate-900 dark:text-slate-100">在线模型并发</div>
        <div className="text-[11.5px] text-slate-500 dark:text-slate-400 mt-0.5">镜头合并等批量阶段同时发几个请求,本地模型始终为 1</div>
      </div>
      <div className="flex gap-1 shrink-0">
        {options.map((opt) => (
          <button
            key={opt.value}
            type="button"
            onClick={() => handleChange(opt.value)}
            className={`px-2.5 py-1 text-[11.5px] rounded border transition-colors ${
              value === opt.value
                ? "bg-indigo-50 border-indigo-300 text-indigo-700 dark:bg-indigo-500/15 dark:border-indigo-500/40 dark:text-indigo-300 font-medium"
                : "border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-400 hover:bg-slate-50 dark:hover:bg-slate-800"
            }`}
          >
            {opt.label}
          </button>
        ))}
      </div>
    </div>
  );
}

function TaskAssignmentSection() {
  const { providers, getPipelineSlot, setPipelineSlot } = useApp();
  const { readyLocalIds, readyWhisperIds } = useSidecarReadiness();

  const slotMetaByKey: Record<string, SlotMeta> = SLOT_METAS.reduce((acc, m) => {
    acc[m.key] = m;
    return acc;
  }, {} as Record<string, SlotMeta>);
  const audioMeta: SlotMeta = {
    key: "__audio__" as unknown as TaskSlotKey,
    label: "字幕识别",
    difficulty: "simple",
    axis: "text",
    hint: "本地 Whisper 速度快、隐私好;远端服务准确度更高",
    used: true,
  };

  const renderStages = (pipelineId: PipelineId, stages: PipelineStage[]) =>
    stages.map((stage, idx) => {
      const isAudio = stage.slot === "__audio__";
      const slotKey = isAudio ? ("__audio__" as const) : (stage.slot as TaskSlotKey);
      const meta = isAudio ? audioMeta : slotMetaByKey[stage.slot];
      const assignment = getPipelineSlot(pipelineId, slotKey);
      const onChange = (a: SlotAssignment) => setPipelineSlot(pipelineId, slotKey, a);
      return (
        <PipelineRow
          key={stage.slot + stage.num}
          stage={stage}
          isFirst={idx === 0}
          providers={providers}
          meta={meta}
          assignment={assignment}
          onChange={onChange}
          audioMode={isAudio}
          readyLocalIds={readyLocalIds}
          readyWhisperIds={readyWhisperIds}
        />
      );
    });

  return (
    <>
      <h2 className="text-2xl font-semibold tracking-tight text-slate-900 dark:text-slate-100">任务分配</h2>
      <p className="text-sm text-slate-500 dark:text-slate-400 -mt-4">
        每一步绑定独立模型,分别为两条管线配置默认值。
      </p>

      <ConcurrencyControl />

      <h3 className="text-lg font-semibold text-slate-900 dark:text-slate-100 mt-2">内容分析</h3>
      <p className="text-[12.5px] text-slate-500 dark:text-slate-400 -mt-4">账号视频的轻量内容分析管线。</p>
      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#14151a] overflow-hidden">
        {renderStages("content", CONTENT_STAGES)}
      </div>

      <h3 className="text-lg font-semibold text-slate-900 dark:text-slate-100 mt-4">结构拆解</h3>
      <p className="text-[12.5px] text-slate-500 dark:text-slate-400 -mt-4">完整的视频结构拆解管线。</p>
      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#14151a] overflow-hidden">
        {renderStages("pipeline", PIPELINE_STAGES)}
      </div>
    </>
  );
}



function ProviderGroup({
  kind,
  title,
  emptyHint,
  providers,
  activeId,
  onAdd,
  onSetDefault,
  onDelete,
  onUpdate,
}: {
  kind: ProviderKind;
  title: string;
  emptyHint: string;
  providers: ModelProvider[];
  activeId: string | null;
  onAdd: () => void;
  onSetDefault: (id: string) => void;
  onDelete: (id: string) => void;
  onUpdate: (id: string, patch: Partial<ModelProvider>) => void;
}) {
  return (
    <section className="space-y-3">
      <div className="flex items-center justify-between">
        <h3 className="text-sm font-semibold text-slate-700 dark:text-slate-200">{title}</h3>
        <Button variant="outline" size="sm" onClick={onAdd} className="border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0E0E10]">
          <Plus className="w-4 h-4 mr-1" /> 新增
        </Button>
      </div>
      {providers.length === 0 ? (
        <div className="rounded-lg border border-dashed border-slate-200 dark:border-slate-800 p-6 text-sm text-slate-500 dark:text-slate-400">
          {emptyHint}
        </div>
      ) : (
        <div className="space-y-4">
          {providers.map((provider) => (
            <Fragment key={provider.id}>
              <ProviderCard
                provider={provider}
                isDefault={activeId === provider.id}
                onSetDefault={() => onSetDefault(provider.id)}
                onDelete={() => onDelete(provider.id)}
                onUpdate={(patch) => onUpdate(provider.id, patch)}
                kind={kind}
              />
            </Fragment>
          ))}
        </div>
      )}
    </section>
  );
}

function ProviderCard({
  provider: persisted,
  isDefault,
  onSetDefault,
  onDelete,
  onUpdate: persist,
  kind,
}: {
  provider: ModelProvider;
  isDefault: boolean;
  onSetDefault: () => void;
  onDelete: () => void;
  onUpdate: (patch: Partial<ModelProvider>) => void;
  kind: ProviderKind;
}) {
  const { taskSlots, audioSlot, pipelineSlots, localModelOverrides, updateLocalModelOverride } = useApp();
  const [isTesting, setIsTesting] = useState(false);
  const [testResult, setTestResult] = useState<{ ok: boolean; message: string } | null>(null);
  const [whisperCache, setWhisperCache] = useState<{ cached: boolean; sizeBytes?: number } | null>(null);
  const [whisperModelStatus, setWhisperModelStatus] = useState<Map<string, boolean>>(new Map());
  const [draft, setDraft] = useState<ModelProvider>(persisted);
  // 测试连接成功后,/models 返回的 ModelDescriptor 列表; combobox 下拉数据源
  const [fetchedModels, setFetchedModels] = useState<ModelDescriptor[]>([]);

  // 当外部 persisted 引用变化（保存后 / 切换默认 / 改名），同步 draft
  useEffect(() => {
    setDraft(persisted);
  }, [persisted]);

  const isDirty = useMemo(() => {
    const keys: (keyof ModelProvider)[] = [
      "name",
      "baseUrl",
      "apiKeyRef",
      "model",
      "endpointType",
      "language",
      "localWhisperModel",
      "localWhisperMirror",
    ];
    if (keys.some((k) => (draft[k] ?? "") !== (persisted[k] ?? ""))) return true;
    // 测试连接后自动对齐会改 draft.models[0].capabilities,这里也算 dirty
    const stripModel = (m?: ProviderModel) =>
      m ? { id: m.id, capabilities: [...(m.capabilities || [])].sort().join(",") } : "";
    return stripModel(draft.models?.[0]) !== stripModel(persisted.models?.[0]);
  }, [draft, persisted]);

  // 这两个别名让下方 JSX 的编辑控件直接走草稿 / 草稿写入,header 和保存提交才走 persisted
  const provider = draft;
  const onUpdate = (patch: Partial<ModelProvider>) => {
    setDraft((prev) => ({ ...prev, ...patch }));
  };

  const handleSave = () => {
    persist(draft);
  };

  const handleReset = () => {
    setDraft(persisted);
  };

  // 模型管理 dialog 内的增删改即时 persist:走 persist({...persisted, models: next}),
  // 同步 setDraft 让 UI 一致;不依赖 ProviderCard 的 "保存" 按钮
  const persistModels = useCallback(
    (nextModels: ProviderModel[]) => {
      persist({ ...persisted, models: nextModels });
      setDraft((d) => ({ ...d, models: nextModels }));
    },
    [persist, persisted],
  );

  // 给 ModelManagerDialog 用:查某 modelId 被哪些 slot 引用
  const slotUsage = useCallback(
    (modelId: string): string[] => {
      const usage: string[] = [];
      const pid = persisted.id;
      for (const [pipelineId, pc] of Object.entries(pipelineSlots) as [string, import("../types").PipelineSlotConfig][]) {
        if (pc.audioSlot?.providerId === pid && pc.audioSlot.modelId === modelId) {
          usage.push(`${pipelineId}:audio`);
        }
        for (const [slotKey, asn] of Object.entries(pc.taskSlots || {}) as [string, SlotAssignment][]) {
          if (asn?.providerId === pid && asn.modelId === modelId) {
            usage.push(`${pipelineId}:${slotKey}`);
          }
        }
      }
      return usage;
    },
    [pipelineSlots, persisted.id],
  );

  const isLocalWhisper = draft.endpointType === "local_whisper_cpp";
  const isLocalLlama = draft.source === "local_llama";
  const isLocalProvider = isLocalWhisper || isLocalLlama;
  const [manageOpen, setManageOpen] = useState(false);
  const modelKey = isLocalWhisper ? draft.localWhisperModel || draft.model : null;

  // 通过 whisperCpp.listModels 拿"已下载 + size"信息, 给按钮文案提供"已就绪 (XX MB)" / "下载并预热"
  useEffect(() => {
    if (!isLocalWhisper || !modelKey || !window.videoAnalyzer?.whisperCpp) {
      setWhisperCache(null);
      return;
    }
    let cancelled = false;
    setWhisperCache(null);
    window.videoAnalyzer.whisperCpp.listModels().then((models) => {
      if (cancelled) return;
      const target = models.find((m) => m.id === modelKey);
      if (target) {
        setWhisperCache({ cached: !!target.local?.downloaded, sizeBytes: target.local?.downloadedBytes });
      } else {
        setWhisperCache({ cached: false });
      }
    }).catch(() => {
      if (!cancelled) setWhisperCache({ cached: false });
    });
    return () => {
      cancelled = true;
    };
  }, [isLocalWhisper, modelKey]);

  useEffect(() => {
    if (!isLocalWhisper || !window.videoAnalyzer?.whisperCpp) return;
    let cancelled = false;
    window.videoAnalyzer.whisperCpp.listModels().then((models) => {
      if (cancelled) return;
      const map = new Map<string, boolean>();
      models.forEach((m) => map.set(m.id, m.availability.state === "ready"));
      setWhisperModelStatus(map);
    }).catch(() => {});
    return () => { cancelled = true; };
  }, [isLocalWhisper]);

  const handleTest = async () => {
    setIsTesting(true);
    setTestResult(null);
    try {
      if (window.videoAnalyzer) {
        const result = await window.videoAnalyzer.testProvider(draft);
        setTestResult({ ok: result.ok, message: result.message });
        if (result.ok && result.models) {
          // fetched 仅作 ModelManagerDialog 的"待添加"候选源;不再 silently 写 draft.models
          setFetchedModels(result.models);
        }
        if (isLocalWhisper && modelKey && window.videoAnalyzer.whisperCpp) {
          const models = await window.videoAnalyzer.whisperCpp.listModels().catch(() => null);
          const target = models?.find((m) => m.id === modelKey);
          if (target) setWhisperCache({ cached: !!target.local?.downloaded, sizeBytes: target.local?.downloadedBytes });
        }
        return;
      }
      const response = await fetch(`${draft.baseUrl.replace(/\/+$/, "")}/models`, {
        method: "GET",
        headers: draft.apiKeyRef ? { authorization: `Bearer ${draft.apiKeyRef}` } : {},
      });
      setTestResult({
        ok: response.ok,
        message: response.ok ? "连接成功 (浏览器预览)。" : `请求失败 ${response.status}`,
      });
    } catch (error) {
      setTestResult({ ok: false, message: error instanceof Error ? error.message : String(error) });
    } finally {
      setIsTesting(false);
    }
  };

  const cachedSizeLabel = whisperCache?.cached && whisperCache.sizeBytes
    ? ` · ${formatBytes(whisperCache.sizeBytes)}`
    : "";
  const isWhisperReady = isLocalWhisper && whisperCache?.cached === true;
  const buttonLabel = isTesting
    ? isLocalWhisper
      ? (whisperCache?.cached ? "加载中..." : "下载中...")
      : "测试中..."
    : isLocalWhisper
      ? (isWhisperReady ? `已就绪${cachedSizeLabel}` : "下载并预热")
      : "测试连接";

  return (
    <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0E0E10] shadow-sm overflow-hidden">
      <header className="flex items-center justify-between px-5 py-3 border-b border-slate-100 dark:border-slate-800/60 bg-slate-50/60 dark:bg-slate-900/20">
        <div className="flex items-center gap-2 min-w-0">
          <span className="truncate font-medium text-slate-800 dark:text-slate-100">{persisted.name}</span>
          {isDefault && (
            <span className="rounded-full bg-emerald-100 px-2 py-0.5 text-[10px] font-medium text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300">
              默认
            </span>
          )}
          {persisted.builtin && (
            <span className="rounded-full bg-violet-100 px-2 py-0.5 text-[10px] font-medium text-violet-700 dark:bg-violet-500/15 dark:text-violet-300">
              内置
            </span>
          )}
          {!persisted.builtin && persisted.endpointType === "local_whisper_cpp" && (
            <span className="rounded-full bg-violet-100 px-2 py-0.5 text-[10px] font-medium text-violet-700 dark:bg-violet-500/15 dark:text-violet-300">
              本地
            </span>
          )}
          {!persisted.builtin && persisted.endpointType !== "local_whisper_cpp" && !persisted.apiKeyRef && (
            <span className="rounded-full bg-amber-100 px-2 py-0.5 text-[10px] font-medium text-amber-700 dark:bg-amber-500/15 dark:text-amber-300">
              缺 Key
            </span>
          )}
          {isDirty && (
            <span className="rounded-full bg-indigo-100 px-2 py-0.5 text-[10px] font-medium text-indigo-700 dark:bg-indigo-500/15 dark:text-indigo-300">
              未保存
            </span>
          )}
        </div>
        <div className="flex items-center gap-2 shrink-0">
          {!isDefault && (
            <Button variant="outline" size="sm" onClick={onSetDefault} className="border-slate-200 dark:border-slate-800">
              设为默认
            </Button>
          )}
          {!provider.builtin && (
            <Button
              variant="ghost"
              size="sm"
              onClick={onDelete}
              className="text-red-600 hover:text-red-700 hover:bg-red-50 dark:hover:bg-red-500/10"
            >
              <Trash2 className="w-4 h-4 mr-1" />
              删除
            </Button>
          )}
        </div>
      </header>

      <div className="p-5 space-y-4 text-sm">
        <Field label="名称">
          <Input value={provider.name} onChange={(e) => onUpdate({ name: e.target.value })} placeholder="给这个 Provider 起个名字" />
        </Field>
        {kind === "audio" && (
          <Field
            label="模式"
            hint={
              provider.endpointType === "local_whisper_cpp"
                ? "首次使用会下载模型文件(40 – 500 MB),之后在本机离线运行。"
                : "通过远端 API 转录,需要配 Base URL 和 API Key。"
            }
          >
            <Select
              value={provider.endpointType === "local_whisper_cpp" ? "local_whisper_cpp" : "openai_audio_transcriptions"}
              onValueChange={(v) => {
                const next = v as ModelProvider["endpointType"];
                if (next === "local_whisper_cpp") {
                  onUpdate({
                    endpointType: next,
                    localWhisperModel: provider.localWhisperModel || "whisper-base",
                    localWhisperMirror: provider.localWhisperMirror || "https://hf-mirror.com",
                    model: provider.localWhisperModel || "whisper-base",
                  });
                } else {
                  onUpdate({ endpointType: next });
                }
              }}
            >
              <SelectTrigger className="w-[260px]">
                <SelectValue>
                  {provider.endpointType === "local_whisper_cpp" ? "本地" : "云端"}
                </SelectValue>
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="local_whisper_cpp">本地</SelectItem>
                <SelectItem value="openai_audio_transcriptions">云端</SelectItem>
              </SelectContent>
            </Select>
          </Field>
        )}
        {provider.endpointType !== "local_whisper_cpp" && (
          <>
            <Field label="API Base URL">
              <Input
                value={provider.baseUrl}
                onChange={(e) => onUpdate({ baseUrl: e.target.value })}
                placeholder="https://api.openai.com/v1"
                className="font-mono"
                readOnly={isLocalLlama}
                disabled={isLocalLlama}
              />
            </Field>
            <Field label="API Key">
              <Input
                type="password"
                value={provider.apiKeyRef}
                onChange={(e) => onUpdate({ apiKeyRef: e.target.value })}
                placeholder="sk-..."
                className="font-mono"
                readOnly={isLocalLlama}
                disabled={isLocalLlama}
              />
            </Field>
          </>
        )}
        <Field label="模型">
          <Button
            variant="outline"
            size="sm"
            onClick={() => setManageOpen(true)}
            className="font-mono text-xs"
          >
            <Settings2 className="w-3.5 h-3.5 mr-1.5" />
            管理模型 ({provider.models?.length || 0})
          </Button>
        </Field>
        {kind === "video" ? (
          <>
            <Field
              label="API 协议"
              hint={
                provider.endpointType === "openai_responses"
                  ? "OpenAI 新版协议，部分网关 / 国产平台尚未完整实现，谨慎使用。"
                  : "兼容性最广，OpenAI / DashScope / 字节豆包 / 智谱等大多数 OpenAI 兼容服务都支持。"
              }
            >
              <Select
                value={provider.endpointType === "openai_responses" ? "openai_responses" : "openai_chat_completions"}
                onValueChange={(v) => onUpdate({ endpointType: v as ModelProvider["endpointType"] })}
              >
                <SelectTrigger className="w-[260px]">
                  <SelectValue>
                    {provider.endpointType === "openai_responses" ? "/v1/responses" : "/v1/chat/completions"}
                  </SelectValue>
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="openai_chat_completions">/v1/chat/completions</SelectItem>
                  <SelectItem value="openai_responses">/v1/responses</SelectItem>
                </SelectContent>
              </Select>
            </Field>
          </>
        ) : (
          <>
            <Field label="语言提示">
              <Input
                value={provider.language ?? ""}
                onChange={(e) => onUpdate({ language: e.target.value || undefined })}
                placeholder="zh / en / 留空自动"
                className="font-mono max-w-[160px]"
              />
            </Field>
            {provider.endpointType === "local_whisper_cpp" && (
              <Field label="HF 镜像">
                <Input
                  value={provider.localWhisperMirror ?? "https://hf-mirror.com"}
                  onChange={(e) => onUpdate({ localWhisperMirror: e.target.value })}
                  placeholder="https://hf-mirror.com 或 https://huggingface.co"
                  className="font-mono"
                />
              </Field>
            )}
          </>
        )}
      </div>

      <footer className="flex items-center justify-between gap-3 px-5 py-3 border-t border-slate-100 dark:border-slate-800/60 bg-slate-50/60 dark:bg-slate-900/20">
        <div className="flex items-center gap-3 min-w-0">
          <Button
            variant="secondary"
            size="sm"
            onClick={handleTest}
            disabled={isTesting || (!isLocalWhisper && !provider.baseUrl)}
            className={
              isWhisperReady
                ? "border border-emerald-200 bg-emerald-50 text-emerald-700 hover:bg-emerald-100 dark:border-emerald-500/30 dark:bg-emerald-500/10 dark:text-emerald-300 dark:hover:bg-emerald-500/20 shrink-0"
                : "bg-white dark:bg-[#0E0E10] border border-slate-200 dark:border-slate-800 shrink-0"
            }
          >
            {isTesting ? (
              <Loader2 className="w-4 h-4 mr-2 animate-spin text-slate-400" />
            ) : (
              <CheckCircle2 className={`w-4 h-4 mr-2 ${isWhisperReady ? "text-emerald-500" : "text-slate-400"}`} />
            )}
            {buttonLabel}
          </Button>
          {testResult && (
            <span className={`text-xs flex items-start gap-1.5 min-w-0 break-words ${testResult.ok ? "text-emerald-600 dark:text-emerald-400" : "text-red-600 dark:text-red-400"}`}>
              {testResult.ok ? <CheckCircle2 className="w-3.5 h-3.5 mt-0.5 flex-none" /> : <XCircle className="w-3.5 h-3.5 mt-0.5 flex-none" />}
              <span>{testResult.message}</span>
            </span>
          )}
        </div>
        <div className="flex items-center gap-2 shrink-0">
          {isDirty && (
            <Button
              variant="ghost"
              size="sm"
              onClick={handleReset}
              className="text-slate-500 hover:text-slate-800 dark:hover:text-slate-100"
            >
              撤销
            </Button>
          )}
          <Button
            variant={isDirty ? "default" : "outline"}
            size="sm"
            onClick={handleSave}
            disabled={!isDirty}
            className={
              isDirty
                ? "bg-indigo-600 hover:bg-indigo-700 text-white"
                : "border-slate-200 dark:border-slate-800 text-slate-400"
            }
          >
            保存
          </Button>
          <span className="text-[10px] text-slate-400 font-mono">{persisted.id}</span>
        </div>
      </footer>
      <ModelManagerDialog
        open={manageOpen}
        onOpenChange={setManageOpen}
        provider={persisted}
        fetched={fetchedModels}
        readOnly={isLocalProvider}
        isLocalLlama={isLocalLlama}
        isLocalWhisper={isLocalWhisper}
        whisperModelStatus={whisperModelStatus}
        localModelOverrides={localModelOverrides}
        onLocalContextOverride={updateLocalModelOverride}
        onPersistModels={persistModels}
        slotUsage={slotUsage}
      />
    </div>
  );
}

function Field({ label, hint, children }: { label: string; hint?: ReactNode; children: ReactNode }) {
  return (
    <div className="grid grid-cols-[110px_1fr] items-start gap-3">
      <Label className="text-right text-slate-500 dark:text-slate-400 text-xs pt-2">{label}</Label>
      <div className="min-w-0">
        {children}
        {hint && <p className="mt-1.5 text-xs text-slate-400 dark:text-slate-500">{hint}</p>}
      </div>
    </div>
  );
}

// 提供给 ModelManagerDialog 编辑用的可勾选 capability 列表
const EDITABLE_CAPABILITIES: ModelCapability[] = [
  "vision",
  "audio_transcription",
  "reasoning",
  "fast",
  "long_context",
  "text",
];

function ModelManagerDialog({
  open,
  onOpenChange,
  provider,
  fetched,
  readOnly,
  isLocalLlama,
  isLocalWhisper,
  whisperModelStatus,
  localModelOverrides,
  onLocalContextOverride,
  onPersistModels,
  slotUsage,
}: {
  open: boolean;
  onOpenChange: (next: boolean) => void;
  provider: ModelProvider;
  fetched: ModelDescriptor[];
  // 整体只读 (本地 provider 不能增删模型, 模型清单由 manifest 锁死)
  readOnly: boolean;
  // 本地 llama provider 标识。即便 readOnly=true, 用户也可单独改 contextSize (走 localModelOverrides)
  isLocalLlama?: boolean;
  isLocalWhisper?: boolean;
  whisperModelStatus?: Map<string, boolean>;
  localModelOverrides?: Record<string, { contextSize?: number }>;
  onLocalContextOverride?: (modelKey: string, patch: { contextSize?: number } | null) => void;
  onPersistModels: (next: ProviderModel[]) => void;
  slotUsage: (modelId: string) => string[];
}) {
  const confirm = useConfirm();
  const [editingId, setEditingId] = useState<string | null>(null);
  const [picked, setPicked] = useState<Set<string>>(new Set());

  // fetched 中尚未在 provider.models 里的 candidate
  const candidates = useMemo(() => {
    const existing = new Set((provider.models || []).map((m) => m.id));
    return fetched.filter((f) => !existing.has(f.id));
  }, [fetched, provider.models]);

  // 弹窗关掉时清空临时勾选 + 编辑态
  useEffect(() => {
    if (!open) {
      setEditingId(null);
      setPicked(new Set());
    }
  }, [open]);

  const handleAddPicked = () => {
    const adds: ProviderModel[] = candidates
      .filter((c) => picked.has(c.id))
      .map((c) => ({
        id: c.id,
        label: c.label || c.id,
        capabilities: c.capabilities,
        capabilitiesSource: c.capabilitiesSource,
        family: c.family,
        contextSize: c.contextSize,
        ownedBy: c.ownedBy,
      }));
    if (adds.length === 0) return;
    onPersistModels([...(provider.models || []), ...adds]);
    setPicked(new Set());
  };

  const handleRemove = async (modelId: string) => {
    const used = slotUsage(modelId);
    if (used.length > 0) {
      const ok = await confirm({
        title: "删除模型?",
        description: `${used.length} 个任务槽位正在引用它,删除后这些槽位会变成未配置。`,
        destructive: true,
        confirmLabel: "确定删除",
      });
      if (!ok) return;
    }
    onPersistModels((provider.models || []).filter((m) => m.id !== modelId));
  };

  const handleSaveEdit = (modelId: string, patch: Partial<ProviderModel>) => {
    // 本地 llama: contextSize 走 localModelOverrides, 不写 provider.models (会被 builtin 重写)。
    // 其他字段 (label / capabilities) 本地不允许改, 这里走的只可能是 contextSize。
    if (isLocalLlama && onLocalContextOverride) {
      if ("contextSize" in patch) {
        onLocalContextOverride(modelId, { contextSize: patch.contextSize });
      }
      setEditingId(null);
      return;
    }
    onPersistModels(
      (provider.models || []).map((m) =>
        m.id === modelId ? { ...m, ...patch, capabilitiesSource: "manual" } : m,
      ),
    );
    setEditingId(null);
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-3xl max-h-[85vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{provider.name} · 模型管理</DialogTitle>
          {readOnly && <DialogDescription>只读</DialogDescription>}
        </DialogHeader>
        <div className="mt-3 space-y-5 text-sm">
          {/* 已保存 */}
          <section>
            <div className="flex items-baseline justify-between mb-2">
              <h3 className="text-[12px] font-semibold uppercase tracking-wider text-slate-500">
                已保存 ({provider.models?.length || 0})
              </h3>
            </div>
            {(provider.models || []).length === 0 ? (
              <div className="rounded-lg border border-dashed border-slate-200 dark:border-slate-800 p-4 text-xs text-slate-400">
                空
              </div>
            ) : (
              <div className="space-y-1.5">
                {(provider.models || []).map((m) => {
                  // 本地 llama: 即便整体 readOnly, ctx 也可改。effective ctx 显示 override > 默认。
                  const localOverrideCtx = isLocalLlama
                    ? localModelOverrides?.[m.id]?.contextSize
                    : undefined;
                  return (
                    <ModelRow
                      key={m.id}
                      model={m}
                      readOnly={readOnly && !isLocalLlama}
                      localCtxOnly={!!isLocalLlama}
                      localCtxOverride={localOverrideCtx}
                      isLocalWhisper={isLocalWhisper}
                      whisperDownloaded={isLocalWhisper ? whisperModelStatus?.get(m.id) : undefined}
                      editing={editingId === m.id}
                      onEdit={() => setEditingId(m.id)}
                      onCancel={() => setEditingId(null)}
                      onSave={(patch) => handleSaveEdit(m.id, patch)}
                      onRemove={() => handleRemove(m.id)}
                      usage={slotUsage(m.id)}
                    />
                  );
                })}
              </div>
            )}
          </section>

          {/* 待添加 */}
          {!readOnly && candidates.length > 0 && (
            <section className="border-t border-slate-200 dark:border-slate-800 pt-4">
              <div className="flex items-baseline justify-between mb-2">
                <h3 className="text-[12px] font-semibold uppercase tracking-wider text-slate-500">
                  待添加 ({candidates.length})
                </h3>
                <div className="flex items-center gap-2">
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() =>
                      setPicked(
                        picked.size === candidates.length
                          ? new Set()
                          : new Set(candidates.map((c) => c.id)),
                      )
                    }
                  >
                    {picked.size === candidates.length ? "取消全选" : "全选"}
                  </Button>
                  <Button
                    size="sm"
                    onClick={handleAddPicked}
                    disabled={picked.size === 0}
                    className={picked.size > 0 ? "bg-indigo-600 hover:bg-indigo-700 text-white" : ""}
                  >
                    添加 {picked.size} 个
                  </Button>
                </div>
              </div>
              <div className="space-y-1">
                {candidates.map((c) => (
                  <label
                    key={c.id}
                    className="flex items-center gap-3 p-2 rounded hover:bg-slate-50 dark:hover:bg-slate-800/40 cursor-pointer"
                  >
                    <input
                      type="checkbox"
                      checked={picked.has(c.id)}
                      onChange={(e) => {
                        const next = new Set(picked);
                        if (e.target.checked) next.add(c.id);
                        else next.delete(c.id);
                        setPicked(next);
                      }}
                      className="rounded border-slate-300"
                    />
                    <span className="font-mono text-xs text-slate-800 dark:text-slate-100 truncate flex-1">{c.id}</span>
                    <span className="text-[10.5px] text-slate-400 dark:text-slate-500 shrink-0">
                      {c.capabilities.length > 0
                        ? c.capabilities.map((cap) => CAPABILITY_LABELS_ZH[cap] || cap).join(" · ")
                        : "未识别"}
                      {c.capabilitiesSource === "inferred" && " · 自动识别"}
                    </span>
                  </label>
                ))}
              </div>
            </section>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}

// 把 token 数格式化成 "32K" / "128K" / "256K" 这样的简短显示。
// 非整 K 的(用户手动输入 35000)保持原值。
function formatCtxNumber(n: number): string {
  if (!n || n < 1024) return String(n);
  if (n >= 1024 && n % 1024 === 0) return `${n / 1024}K`;
  if (n >= 1024) return `${(n / 1024).toFixed(1)}K`;
  return String(n);
}

function formatBytesShort(bytes: number): string {
  if (!bytes || bytes <= 0) return "0";
  const gb = bytes / (1024 ** 3);
  if (gb >= 1) return `${gb.toFixed(1)} GB`;
  return `${(bytes / (1024 ** 2)).toFixed(0)} MB`;
}

// ctx slider + 实时 fit 预览。debounce 200ms 调 IPC recomputeFit 减少抖动。
type CtxSliderProps = {
  modelKey: string;
  value: string;       // 受控字符串 (跟 contextDraft 一致, "" 表示删除 override 回默认)
  onChange: (v: string) => void;
  min: number;
  max: number;
  defaultValue: number; // manifest 默认值 (空 string 时使用)
};

const CtxSlider: FunctionComponent<CtxSliderProps> = ({ modelKey, value, onChange, min, max, defaultValue }) => {
  const numeric = (() => {
    const n = Number(value);
    return Number.isFinite(n) && n > 0 ? n : defaultValue;
  })();
  // step 4K, 最小 4K (匹配下限) — slider 滑动颗粒度
  const step = 4096;
  // recomputeFit 拿到的本地预览, debounce 后异步更新
  const [preview, setPreview] = useState<{
    fit: string; memPercent: number; tps: number;
    totalMemBytes: number; weightBytes: number; kvBytes: number; memCapBytes: number;
  } | null>(null);

  useEffect(() => {
    if (!window.videoAnalyzer?.llama?.recomputeFit) return;
    const t = window.setTimeout(() => {
      window.videoAnalyzer!.llama.recomputeFit(modelKey, numeric).then((res) => {
        if (res) setPreview(res);
      }).catch(() => { /* noop */ });
    }, 200);
    return () => window.clearTimeout(t);
  }, [modelKey, numeric]);

  const isDefault = !value.trim();
  return (
    <div className="space-y-2">
      <div className="flex items-center gap-3">
        <input
          type="range"
          min={min}
          max={max}
          step={step}
          value={numeric}
          onChange={(e) => onChange(String(Number(e.target.value)))}
          className="flex-1 accent-indigo-600"
        />
        <div className="font-mono text-[12px] w-[110px] text-right">
          <span className="text-slate-900 dark:text-slate-100">{formatCtxNumber(numeric)}</span>
          <span className="text-slate-400 ml-1">/ {formatCtxNumber(max)}</span>
        </div>
      </div>
      <div className="flex items-center gap-2 text-[10.5px]">
        {preview && (
          <>
            <FitChip fit={preview.fit} />
            <span className="font-mono text-slate-500 dark:text-slate-400">
              占 {preview.memPercent}% · {formatBytesShort(preview.totalMemBytes)} / {formatBytesShort(preview.memCapBytes)}
            </span>
            <span className="font-mono text-slate-400 dark:text-slate-500">
              · 权重 {formatBytesShort(preview.weightBytes)} + KV {formatBytesShort(preview.kvBytes)}
            </span>
          </>
        )}
        <button
          type="button"
          onClick={() => onChange("")}
          className={`ml-auto text-[10.5px] ${isDefault ? "text-slate-300 cursor-default" : "text-slate-500 hover:text-indigo-600 dark:hover:text-indigo-400 underline"}`}
          disabled={isDefault}
        >
          {isDefault ? "已是默认" : "回到默认"}
        </button>
      </div>
    </div>
  );
};

type ModelRowProps = {
  model: ProviderModel;
  readOnly: boolean;
  // 本地 llama 模式: label / capabilities 不能改 (manifest 锁死), 但 contextSize 可改 (走 override)
  localCtxOnly?: boolean;
  // 当前生效的 override 值; 没有 override 时显 manifest 默认 (model.defaultContextSize)
  localCtxOverride?: number;
  isLocalWhisper?: boolean;
  whisperDownloaded?: boolean;
  editing: boolean;
  onEdit: () => void;
  onCancel: () => void;
  onSave: (patch: Partial<ProviderModel>) => void;
  onRemove: () => void;
  usage: string[];
};

// 已保存模型 row;non-editing 显 chip + 按钮;editing 展开 form
const ModelRow: FunctionComponent<ModelRowProps> = ({
  model,
  readOnly,
  localCtxOnly,
  localCtxOverride,
  isLocalWhisper,
  whisperDownloaded,
  editing,
  onEdit,
  onCancel,
  onSave,
  onRemove,
  usage,
}) => {
  const [labelDraft, setLabelDraft] = useState(model.label);
  const [capsDraft, setCapsDraft] = useState<Set<ModelCapability>>(new Set(model.capabilities));
  const [showAdvanced, setShowAdvanced] = useState(false);
  // 本地模式默认从 override 读, 没 override 用 model.contextSize (后者已经是 effective)。
  const initialContextDraft = localCtxOnly
    ? (localCtxOverride ?? model.contextSize ?? "").toString()
    : (model.contextSize?.toString() || "");
  const [contextDraft, setContextDraft] = useState(initialContextDraft);

  useEffect(() => {
    if (editing) {
      setLabelDraft(model.label);
      setCapsDraft(new Set(model.capabilities));
      setContextDraft(
        localCtxOnly
          ? (localCtxOverride ?? model.contextSize ?? "").toString()
          : (model.contextSize?.toString() || ""),
      );
      setShowAdvanced(localCtxOnly || false);
    }
  }, [editing, model, localCtxOnly, localCtxOverride]);

  if (!editing) {
    const defaultCtx = model.defaultContextSize;
    const isCustomCtx = localCtxOnly && defaultCtx != null && model.contextSize !== defaultCtx;
    return (
      <div className="flex items-center gap-3 rounded-lg border border-slate-200 dark:border-slate-800 px-3 py-2 bg-white dark:bg-[#0E0E10]">
        <div className="min-w-0 flex-1">
          <div className="font-mono text-xs text-slate-800 dark:text-slate-100 truncate">{model.id}</div>
          <div className="text-[10.5px] text-slate-400 dark:text-slate-500 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 mt-0.5">
            <span>
              {model.capabilities.length > 0
                ? model.capabilities.map((c) => CAPABILITY_LABELS_ZH[c] || c).join(" · ")
                : "未标记 capability"}
            </span>
            {model.capabilitiesSource === "manual" && <span className="text-slate-300">· 手动</span>}
            {model.capabilitiesSource === "inferred" && <span className="text-slate-300">· 自动识别</span>}
            {model.contextSize != null && (
              <span className={isCustomCtx ? "text-indigo-500 dark:text-indigo-400" : "text-slate-300"}>
                · ctx={model.contextSize}{isCustomCtx ? "(自定义)" : ""}
              </span>
            )}
            {usage.length > 0 && (
              <span className="text-indigo-500 dark:text-indigo-400">· {usage.length} 槽位在用</span>
            )}
            {isLocalWhisper && whisperDownloaded === true && (
              <span className="text-emerald-600 dark:text-emerald-400">· 已下载</span>
            )}
            {isLocalWhisper && whisperDownloaded === false && (
              <span className="text-amber-600 dark:text-amber-400">· 未下载</span>
            )}
          </div>
        </div>
        {(!readOnly || localCtxOnly) && (
          <div className="flex items-center gap-1 shrink-0">
            <Button size="sm" variant="ghost" onClick={onEdit} className="h-7 text-xs">
              {localCtxOnly ? "改 ctx" : "编辑"}
            </Button>
            {!readOnly && !localCtxOnly && (
              <Button
                size="sm"
                variant="ghost"
                onClick={onRemove}
                className="h-7 text-xs text-red-600 hover:text-red-700 hover:bg-red-50 dark:hover:bg-red-500/10"
              >
                <Trash2 className="w-3.5 h-3.5" />
              </Button>
            )}
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="rounded-lg border border-indigo-200 dark:border-indigo-500/40 bg-indigo-50/30 dark:bg-indigo-500/5 px-3 py-3 space-y-3">
      <div className="font-mono text-xs text-slate-700 dark:text-slate-200">{model.id}</div>
      <div className="space-y-2">
        {!localCtxOnly && (
          <>
            <div>
              <Label className="text-[11px] text-slate-500 mb-1 block">显示名</Label>
              <Input value={labelDraft} onChange={(e) => setLabelDraft(e.target.value)} className="h-8 text-sm" />
            </div>
            <div>
              <Label className="text-[11px] text-slate-500 mb-1 block">capabilities</Label>
              <div className="flex flex-wrap gap-2">
                {EDITABLE_CAPABILITIES.map((cap) => {
                  const on = capsDraft.has(cap);
                  return (
                    <button
                      key={cap}
                      type="button"
                      onClick={() => {
                        const next = new Set(capsDraft);
                        if (on) next.delete(cap);
                        else next.add(cap);
                        setCapsDraft(next);
                      }}
                      className={
                        on
                          ? "px-2 py-1 text-[11px] rounded border border-indigo-300 bg-indigo-100 text-indigo-700 dark:border-indigo-500/50 dark:bg-indigo-500/20 dark:text-indigo-300"
                          : "px-2 py-1 text-[11px] rounded border border-slate-200 bg-white text-slate-600 hover:border-slate-300 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-400"
                      }
                    >
                      {CAPABILITY_LABELS_ZH[cap] || cap}
                    </button>
                  );
                })}
              </div>
            </div>
            <button
              type="button"
              onClick={() => setShowAdvanced((v) => !v)}
              className="text-[11px] text-slate-500 hover:text-slate-700 dark:hover:text-slate-300"
            >
              {showAdvanced ? "− 收起高级" : "+ 高级"}
            </button>
          </>
        )}
        {(showAdvanced || localCtxOnly) && (
          <div>
            <Label className="text-[11px] text-slate-500 mb-1 block">
              上下文长度 (token)
              {localCtxOnly && model.defaultContextSize != null && (
                <span className="ml-2 text-slate-400 font-mono">
                  默认 {formatCtxNumber(model.defaultContextSize)}
                </span>
              )}
              {localCtxOnly && model.nativeContextSize != null && model.nativeContextSize > (model.defaultContextSize || 0) && (
                <span className="ml-2 text-slate-400 font-mono">
                  · 原生 {formatCtxNumber(model.nativeContextSize)}
                </span>
              )}
            </Label>
            {localCtxOnly && model.nativeContextSize != null ? (
              <CtxSlider
                modelKey={model.id}
                value={contextDraft}
                onChange={setContextDraft}
                min={4096}
                max={model.nativeContextSize}
                defaultValue={model.defaultContextSize ?? model.contextSize ?? 8192}
              />
            ) : (
              <Input
                value={contextDraft}
                onChange={(e) => setContextDraft(e.target.value)}
                placeholder={localCtxOnly ? `留空回到默认 ${model.defaultContextSize ?? ""}` : "如 128000"}
                className="h-8 text-sm font-mono w-[220px]"
              />
            )}
            {localCtxOnly && (
              <div className="text-[10.5px] text-slate-400 mt-1.5">
                改完保存后, 下次启动该模型时 llama-server --ctx-size 用这里的值。
                ctx 越大占内存越多 (KV cache), 小机器跑大 ctx 容易 OOM。
              </div>
            )}
          </div>
        )}
      </div>
      <div className="flex items-center justify-end gap-2 pt-1">
        <Button size="sm" variant="ghost" onClick={onCancel} className="h-7 text-xs">
          取消
        </Button>
        <Button
          size="sm"
          onClick={() => {
            if (localCtxOnly) {
              // 留空 → 删除 override, contextSize 传 undefined; 否则按数字传入。
              const trimmed = contextDraft.trim();
              const n = trimmed ? Number(trimmed) : undefined;
              onSave({ contextSize: n });
              return;
            }
            onSave({
              label: labelDraft,
              capabilities: Array.from(capsDraft),
              contextSize: contextDraft ? Number(contextDraft) : undefined,
            });
          }}
          className="h-7 text-xs bg-indigo-600 hover:bg-indigo-700 text-white"
        >
          保存
        </Button>
      </div>
    </div>
  );
};

function DepsSection() {
  const [runtimeStatus, setRuntimeStatus] = useState<RuntimeStatus | null>(null);
  const [ytDlpInfo, setYtDlpInfo] = useState<YtDlpUpdateInfo | null>(null);
  const [ytDlpInstalling, setYtDlpInstalling] = useState(false);
  const [ytDlpStatus, setYtDlpStatus] = useState<string>("");

  const refreshRuntime = useCallback(() => {
    if (!window.videoAnalyzer) return;
    window.videoAnalyzer.getRuntimeStatus().then(setRuntimeStatus).catch(() => setRuntimeStatus(null));
    window.videoAnalyzer.checkYtDlpUpdate().then(setYtDlpInfo).catch(() => setYtDlpInfo(null));
  }, []);

  useEffect(() => {
    refreshRuntime();
    if (!window.videoAnalyzer) return;
    const unsub = window.videoAnalyzer.onYtDlpProgress((p) => {
      setYtDlpStatus(`${p.stage === "download" ? "下载中" : p.stage === "resolve" ? "查询版本" : "完成"}：${p.message}`);
    });
    return unsub;
  }, [refreshRuntime]);

  const handleInstallYtDlp = async () => {
    if (!window.videoAnalyzer) return;
    setYtDlpInstalling(true);
    setYtDlpStatus("");
    try {
      const result = await window.videoAnalyzer.installYtDlp();
      setYtDlpStatus(`已安装 ${result.installedVersion ?? result.latestVersion}`);
      refreshRuntime();
    } catch (error) {
      setYtDlpStatus(`安装失败：${error instanceof Error ? error.message : String(error)}`);
    } finally {
      setYtDlpInstalling(false);
    }
  };

  return (
    <>
      <h2 className="text-2xl font-semibold tracking-tight text-slate-900 dark:text-slate-100">本地依赖</h2>
      <section className="bg-white dark:bg-[#0E0E10] border border-slate-200 dark:border-slate-800 rounded-xl p-6 shadow-sm space-y-3">
        <DependencyRow label="ffmpeg" value={runtimeStatus?.ffmpeg} bundled={runtimeStatus?.ffmpegBundled} />
        <DependencyRow label="ffprobe" value={runtimeStatus?.ffprobe} bundled={runtimeStatus?.ffprobeBundled} />
        <DependencyRow
          label="yt-dlp"
          value={runtimeStatus?.ytDlp}
          bundled={runtimeStatus?.ytDlpBundled}
          version={runtimeStatus?.ytDlpVersion ?? ytDlpInfo?.installedVersion}
          latestVersion={ytDlpInfo?.latestVersion}
          updateAvailable={ytDlpInfo?.updateAvailable}
          action={(
            <Button
              size="sm"
              variant="outline"
              disabled={ytDlpInstalling}
              onClick={handleInstallYtDlp}
              className="h-7 border-slate-200 dark:border-slate-800"
            >
              {ytDlpInstalling ? (
                <Loader2 className="w-3 h-3 mr-1 animate-spin" />
              ) : runtimeStatus?.ytDlp ? (
                <RefreshCw className="w-3 h-3 mr-1" />
              ) : (
                <DownloadCloud className="w-3 h-3 mr-1" />
              )}
              {runtimeStatus?.ytDlp ? "更新" : "安装"}
            </Button>
          )}
        />
        {ytDlpStatus && <p className="text-xs text-slate-500">{ytDlpStatus}</p>}
        {!window.videoAnalyzer && (
          <p className="text-xs text-slate-500">当前是浏览器预览环境，依赖检测只在 Electron 中可用。</p>
        )}
      </section>
    </>
  );
}

// 从 "Qwen3.5-0.8B (Q4_K_M)" 抽 "0.8B"。key 容易把版本号 "3_5" 误识别为 size。
function llamaSizeFromName(name: string) {
  const m = name.match(/-(\d+(?:\.\d+)?B)/i);
  return m ? m[1] : name;
}

// 副能力(纯展示 hint)的中文标签
const SECONDARY_LABELS: Record<string, string> = {
  chinese: "中文",
  english: "英文",
  code: "代码",
  reasoning: "推理",
  video: "视频",
  long_context: "长上下文",
  fast: "快速",
};

// fit 四档中文化
const FIT_LABELS: Record<string, string> = {
  perfect: "推荐",
  good: "可用",
  marginal: "紧张",
  tight: "不可用",
};

function FitChip({ fit }: { fit?: string }) {
  if (!fit) return null;
  const cls = ({
    perfect: "bg-emerald-50 border-emerald-200 text-emerald-700 dark:bg-emerald-900/20 dark:border-emerald-800 dark:text-emerald-300",
    good: "bg-emerald-50/50 border-emerald-100 text-emerald-700 dark:bg-emerald-900/10 dark:border-emerald-900/40 dark:text-emerald-400",
    marginal: "bg-amber-50/40 border-amber-100 text-amber-700 dark:bg-amber-900/10 dark:border-amber-900/40 dark:text-amber-400",
    tight: "bg-red-50 border-red-200 text-red-700 dark:bg-red-900/20 dark:border-red-800 dark:text-red-300",
  } as Record<string, string>)[fit] || "border-slate-200 text-slate-600";
  return (
    <span className={`inline-flex items-center gap-1.5 text-[11.5px] font-semibold px-2 py-0.5 rounded border whitespace-nowrap shrink-0 ${cls}`}>
      <span className="w-1.5 h-1.5 rounded-full bg-current" />
      {FIT_LABELS[fit] || fit}
    </span>
  );
}

type MachineInfo = {
  platform: string;
  arch: string;
  totalMemoryBytes: number;
  availableMemoryBytes: number;
  isAppleSilicon: boolean;
  cpuModel: string;
  backend: string;
  speedConstant: number;
  recommendedQuant: string;
};

function LocalInferenceSection() {
  const [status, setStatus] = useState<LlamaStatus | null>(null);
  const [machine, setMachine] = useState<MachineInfo | null>(null);
  const [manifestModels, setManifestModels] = useState<ModelDescriptor[]>([]);
  const { modelDownloads } = useApp();
  const [localProgressMap, setLocalProgressMap] = useState<Record<string, LlamaProgress | null>>({});
  const [busyMap, setBusyMap] = useState<Record<string, "binary" | "download" | "start" | "stop" | "selftest">>({});
  const setBusyFor = (key: string, action: "binary" | "download" | "start" | "stop" | "selftest") =>
    setBusyMap((prev) => ({ ...prev, [key]: action }));
  const clearBusyFor = (key: string) =>
    setBusyMap((prev) => { const next = { ...prev }; delete next[key]; return next; });
  const [error, setError] = useState<string>("");
  const [mirror, setMirror] = useState<"hf-mirror" | "modelscope">("hf-mirror");
  const [selfTestImage, setSelfTestImage] = useState<{ name: string; dataUrl: string } | null>(null);
  const [selfTestResult, setSelfTestResult] = useState<{
    latencyMs: number;
    text: string;
    usage: { total_tokens?: number } | null;
  } | null>(null);

  const refresh = useCallback(async () => {
    if (!window.videoAnalyzer?.llama) return;
    const [s, manifest, mirrorState] = await Promise.all([
      window.videoAnalyzer.llama.getStatus(),
      window.videoAnalyzer.llama.listManifest(),
      window.videoAnalyzer.mirror?.get?.() ?? Promise.resolve({ mirror: "hf-mirror" as const }),
    ]);
    setStatus(s);
    setMachine(manifest.machine as unknown as MachineInfo);
    setManifestModels(manifest.models);
    setMirror(mirrorState.mirror);
  }, []);

  const handleMirrorChange = async (next: "hf-mirror" | "modelscope") => {
    if (next === mirror) return;
    setMirror(next);
    try {
      await window.videoAnalyzer.mirror?.set?.(next);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  // 合并全局 modelDownloads (download 阶段) 和本地 progress (binary/start 阶段)
  const progressMap = useMemo(() => {
    const merged: Record<string, LlamaProgress | null> = { ...localProgressMap };
    for (const [key, dl] of Object.entries(modelDownloads) as [string, { label: string; percent: number; receivedBytes: number; totalBytes: number; speed: number }][]) {
      merged[key] = {
        scope: "model",
        modelKey: key,
        stage: "progress",
        label: dl.label,
        percent: dl.percent,
        receivedBytes: dl.receivedBytes,
        totalBytes: dl.totalBytes,
        speed: dl.speed,
      } as any;
    }
    return merged;
  }, [localProgressMap, modelDownloads]);

  useEffect(() => {
    refresh();
    if (!window.videoAnalyzer?.llama) return;
    const unsub = window.videoAnalyzer.llama.onProgress((event: any) => {
      const key = event.modelKey || "";
      // download 阶段由全局 modelDownloads 覆盖,本地只存 binary/start 等非下载进度
      if (key && event.scope !== "model") {
        setLocalProgressMap((prev) => ({ ...prev, [key]: event }));
      }
    });
    return unsub;
  }, [refresh]);

  const handleStart = async (modelKey: string) => {
    if (!window.videoAnalyzer?.llama) return;
    setError("");
    setLocalProgressMap((prev) => ({ ...prev, [modelKey]: null }));
    setBusyFor(modelKey, "download");
    try {
      const currentStatus = await window.videoAnalyzer.llama.getStatus();
      if (!currentStatus.binaryFound) {
        setBusyFor(modelKey, "binary");
        await window.videoAnalyzer.llama.ensureBinary();
      }
      const target = manifestModels.find((m) => m.id === modelKey);
      if (target && !target.local?.downloaded) {
        setBusyFor(modelKey, "download");
        await window.videoAnalyzer.llama.ensureModel(modelKey);
      }
      setBusyFor(modelKey, "start");
      await window.videoAnalyzer.llama.start(modelKey);
      await refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      await refresh();
    } finally {
      clearBusyFor(modelKey);
    }
  };

  const handleStop = async () => {
    if (!window.videoAnalyzer?.llama) return;
    const runKey = status?.modelKey;
    if (runKey) setBusyFor(runKey, "stop");
    try {
      await window.videoAnalyzer.llama.stop();
      await refresh();
    } finally {
      if (runKey) clearBusyFor(runKey);
    }
  };

  const handlePickImage = async (file: File) => {
    const reader = new FileReader();
    const dataUrl = await new Promise<string>((resolve, reject) => {
      reader.onerror = () => reject(reader.error);
      reader.onload = () => resolve(reader.result as string);
      reader.readAsDataURL(file);
    });
    setSelfTestImage({ name: file.name, dataUrl });
    setSelfTestResult(null);
  };

  const handleCancelDownload = async (modelKey: string) => {
    if (!window.videoAnalyzer?.llama) return;
    try {
      await window.videoAnalyzer.llama.cancelDownload(modelKey);
    } catch { /* daemon may have already finished */ }
    clearBusyFor(modelKey);
    setLocalProgressMap((prev) => { const next = { ...prev }; delete next[modelKey]; return next; });
    await refresh();
  };

  const handleSelfTest = async () => {
    if (!window.videoAnalyzer?.llama) return;
    if (!selfTestImage) {
      setError("请先选择一张图片");
      return;
    }
    setBusyFor("__selftest__", "selftest");
    setError("");
    setSelfTestResult(null);
    try {
      const result = await window.videoAnalyzer.llama.selfTest({
        imageDataUrl: selfTestImage.dataUrl,
        prompt: "用 1-2 句中文描述这张图片的主体、场景和氛围。",
      });
      setSelfTestResult({
        latencyMs: result.latencyMs,
        text: result.text,
        usage: result.usage,
      });
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      clearBusyFor("__selftest__");
    }
  };

  if (!window.videoAnalyzer?.llama) {
    return (
      <>
        <h2 className="text-2xl font-semibold tracking-tight text-slate-900 dark:text-slate-100">本地推理</h2>
        <section className="bg-white dark:bg-[#0E0E10] border border-slate-200 dark:border-slate-800 rounded-xl p-6 shadow-sm text-sm text-slate-500">
          当前是浏览器预览环境,本地推理只在 Electron 中可用。
        </section>
      </>
    );
  }

  const runningKey = status?.running ? status.modelKey : null;
  const busyEntries = Object.entries(busyMap);
  const isAnyBusy = busyEntries.some(([k, a]) => k !== "__selftest__" && a !== "selftest");
  const busyAction = busyEntries.length > 0 ? busyEntries[0][1] : null;

  const visionModels = manifestModels.filter((m) => m.capabilities.includes("vision"));
  const textModels = manifestModels.filter((m) =>
    !m.capabilities.includes("vision") && m.capabilities.includes("text")
  );

  // binary 阶段的横条进度(不属于某个卡片)
  const binaryBusyKey = busyEntries.find(([, a]) => a === "binary")?.[0];
  const binaryProgress = binaryBusyKey ? progressMap[binaryBusyKey] : null;
  const showProgress =
    binaryProgress && binaryProgress.percent != null;

  const totalMemoryGB = machine ? machine.totalMemoryBytes / 1024 / 1024 / 1024 : 0;
  const availMemoryGB = machine ? machine.availableMemoryBytes / 1024 / 1024 / 1024 : 0;
  const sysReservedGB = totalMemoryGB - availMemoryGB;

  return (
    <>
      <h2 className="text-2xl font-semibold tracking-tight text-slate-900 dark:text-slate-100">本地推理</h2>
      <p className="text-sm text-slate-500 dark:text-slate-400 -mt-4">
        下载与管理可在本机运行的开源模型。
      </p>

      {/* Machine banner */}
      {machine && (
        <section className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0E0E10] px-5 py-3.5 grid grid-cols-[auto_1fr_auto] gap-5 items-center">
          <div className="w-9 h-9 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 grid place-items-center font-mono text-[11px] font-semibold text-slate-700 dark:text-slate-300">
            {machine.isAppleSilicon ? machine.arch.toUpperCase() : machine.platform}
          </div>
          <div className="min-w-0">
            <div className="font-mono text-[12.5px] text-slate-900 dark:text-slate-100">
              {machine.cpuModel} · {totalMemoryGB.toFixed(0)} GB unified memory
            </div>
            <div className="text-[12px] text-slate-500 dark:text-slate-400">
              系统占用 <code className="font-mono bg-slate-100 dark:bg-slate-800 px-1 rounded">~{sysReservedGB.toFixed(1)} GB</code>
              {" · "}可用于推理 <code className="font-mono bg-slate-100 dark:bg-slate-800 px-1 rounded">~{availMemoryGB.toFixed(1)} GB</code>
              {" · "}{machine.backend === "metal" ? "Metal" : machine.backend === "cuda" ? "CUDA" : machine.backend === "rocm" ? "ROCm" : "CPU"} 后端
            </div>
          </div>
          <div className="flex flex-col items-end gap-1">
            <span className="font-mono text-[10px] uppercase tracking-wider text-slate-500">建议量化</span>
            <span className="font-mono text-[12.5px] px-2 py-0.5 rounded border border-indigo-200 bg-indigo-50 text-indigo-700 dark:border-indigo-500/40 dark:bg-indigo-500/10 dark:text-indigo-300">
              {machine.recommendedQuant}
            </span>
          </div>
        </section>
      )}

      {/* 模型库 */}
      <section className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0E0E10] overflow-hidden">
        <div className="px-5 py-3.5 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-4 bg-slate-50/60 dark:bg-slate-900/20">
          <div className="flex items-baseline gap-3 min-w-0">
            <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">本地模型库</h3>
            <span className="font-mono text-[10.5px] uppercase tracking-wider text-slate-500 truncate">按能力分组 · 按适配度排序</span>
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            <span className="font-mono text-[10px] uppercase tracking-wider text-slate-500">下载源</span>
            <div className="inline-flex rounded-md border border-slate-200 dark:border-slate-700 overflow-hidden">
              <button
                type="button"
                onClick={() => handleMirrorChange("hf-mirror")}
                className={`px-2.5 py-1 font-mono text-[11px] transition-colors ${
                  mirror === "hf-mirror"
                    ? "bg-indigo-50 text-indigo-700 dark:bg-indigo-500/15 dark:text-indigo-300"
                    : "bg-white text-slate-600 hover:bg-slate-100 dark:bg-transparent dark:text-slate-400 dark:hover:bg-slate-800"
                }`}
              >
                hf-mirror
              </button>
              <button
                type="button"
                onClick={() => handleMirrorChange("modelscope")}
                className={`px-2.5 py-1 font-mono text-[11px] transition-colors border-l border-slate-200 dark:border-slate-700 ${
                  mirror === "modelscope"
                    ? "bg-indigo-50 text-indigo-700 dark:bg-indigo-500/15 dark:text-indigo-300"
                    : "bg-white text-slate-600 hover:bg-slate-100 dark:bg-transparent dark:text-slate-400 dark:hover:bg-slate-800"
                }`}
              >
                modelscope
              </button>
            </div>
          </div>
        </div>

        <div className="p-5 space-y-6">
          <ModelGroup
            title="视觉 · 多模态"
            subtitle="用于 simple_vision / medium_vision / complex_vision · 也可被 text 槽位选"
            models={visionModels}
            runningKey={runningKey}
            busyMap={busyMap}
            isAnyBusy={isAnyBusy}
            progressMap={progressMap}
            onStart={handleStart}
            onStop={handleStop}
            onCancelDownload={handleCancelDownload}
          />
          <ModelGroup
            title="纯文本"
            subtitle="仅用于 simple_text / medium_text / complex_text"
            models={textModels}
            runningKey={runningKey}
            busyMap={busyMap}
            isAnyBusy={isAnyBusy}
            progressMap={progressMap}
            onStart={handleStart}
            onStop={handleStop}
            onCancelDownload={handleCancelDownload}
          />
        </div>

        {showProgress && (
          <div className="border-t border-slate-200 dark:border-slate-800 px-5 py-2.5 bg-slate-50/60 dark:bg-slate-900/20">
            <Progress value={binaryProgress!.percent || 0} className="h-1.5" />
            <div className="text-[11px] text-slate-500 mt-1.5">{binaryProgress!.message}</div>
          </div>
        )}

        {error && (
          <div className="border-t border-red-200 dark:border-red-500/20 bg-red-50 dark:bg-red-500/10 px-5 py-2 text-xs text-red-600 dark:text-red-400">
            {error}
          </div>
        )}
      </section>

      <section className="bg-white dark:bg-[#0E0E10] border border-slate-200 dark:border-slate-800 rounded-xl p-6 shadow-sm space-y-4">
        <div className="flex items-center justify-between">
          <h3 className="text-sm font-semibold text-slate-700 dark:text-slate-200">自检</h3>
          <span className="text-[11px] text-slate-400">需先启动模型</span>
        </div>
        <p className="text-xs text-slate-500">
          选一张本地图片,让运行中的模型描述它。
        </p>
        <div className="flex items-center gap-3 flex-wrap">
          <label className="inline-flex items-center gap-2 text-sm cursor-pointer">
            <input
              type="file"
              accept="image/*"
              className="hidden"
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) handlePickImage(f);
              }}
            />
            <span className="px-3 py-1.5 rounded-md border border-slate-200 dark:border-slate-800 hover:bg-slate-50 dark:hover:bg-slate-800/50 text-xs">
              {selfTestImage ? "更换图片" : "选择图片"}
            </span>
          </label>
          {selfTestImage && (
            <span className="text-xs text-slate-500 truncate max-w-xs">{selfTestImage.name}</span>
          )}
          <Button
            size="sm"
            disabled={!selfTestImage || !status?.running || !!busyMap["__selftest__"]}
            onClick={handleSelfTest}
            className="h-8"
          >
            {busyMap["__selftest__"] && <Loader2 className="w-3 h-3 mr-1 animate-spin" />}
            运行自检
          </Button>
        </div>
        {selfTestImage && (
          <img
            src={selfTestImage.dataUrl}
            alt="self-test"
            className="max-h-48 rounded border border-slate-200 dark:border-slate-800"
          />
        )}
        {selfTestResult && (
          <div className="rounded-lg border border-emerald-200 bg-emerald-50 dark:bg-emerald-900/10 dark:border-emerald-800 p-3 text-sm space-y-2">
            <div className="text-xs text-emerald-700 dark:text-emerald-300 font-mono">
              延迟 {selfTestResult.latencyMs} ms
              {selfTestResult.usage?.total_tokens != null && ` · ${selfTestResult.usage.total_tokens} tokens`}
            </div>
            <div className="text-slate-700 dark:text-slate-200 whitespace-pre-wrap">{selfTestResult.text}</div>
          </div>
        )}
      </section>

      <LocalAudioSection mirror={mirror} onMirrorChange={handleMirrorChange} />
    </>
  );
}

type BusyActionType = "binary" | "download" | "start" | "stop" | "selftest";

type ModelGroupProps = {
  title: string;
  subtitle: string;
  models: ModelDescriptor[];
  runningKey: string | null | undefined;
  busyMap: Record<string, BusyActionType>;
  isAnyBusy: boolean;
  progressMap: Record<string, LlamaProgress | null>;
  onStart: (modelKey: string) => void;
  onStop: () => void;
  onCancelDownload: (modelKey: string) => void;
};

const ModelGroup: FunctionComponent<ModelGroupProps> = ({
  title, subtitle, models, runningKey, busyMap, isAnyBusy, progressMap, onStart, onStop, onCancelDownload,
}) => {
  if (models.length === 0) return null;
  return (
    <div>
      <div className="flex items-baseline justify-between mb-2">
        <h4 className="text-[12.5px] font-semibold text-slate-900 dark:text-slate-100">{title}</h4>
        <span className="font-mono text-[10px] uppercase tracking-wider text-slate-500">{subtitle}</span>
      </div>
      <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
        {models.map((m) => (
          <ModelCard
            key={m.id}
            model={m}
            runningKey={runningKey}
            busyAction={busyMap[m.id] || null}
            isAnyBusy={isAnyBusy}
            progress={progressMap[m.id] || null}
            onStart={onStart}
            onStop={onStop}
            onCancelDownload={onCancelDownload}
          />
        ))}
      </div>
    </div>
  );
};

type ProgressButtonProps = {
  progress: LlamaProgress | null;
  busyAction: "binary" | "download" | "start" | "stop" | "selftest" | null;
};


function formatSpeed(bps: number): string {
  if (!bps || bps <= 0) return "—";
  if (bps >= 1024 * 1024) return `${(bps / 1024 / 1024).toFixed(1)} MB/s`;
  if (bps >= 1024) return `${Math.round(bps / 1024)} KB/s`;
  return `${Math.round(bps)} B/s`;
}

// 圆环进度按钮: 圆环 + 左侧常驻 speed 文字, hover 时上方浮 tooltip 显示完整进度.
// percent 已知 → 画弧; 否则 (start / extract / 启动期) → indeterminate spin.
const ProgressButton: FunctionComponent<ProgressButtonProps> = ({ progress, busyAction }) => {
  const percent = progress?.percent;
  const hasPercent = typeof percent === "number" && percent >= 0;
  const clamped = hasPercent ? Math.min(100, Math.max(0, percent)) : 0;
  const speed = (progress as any)?.speed ?? 0;

  const radius = 13;
  const circumference = 2 * Math.PI * radius;
  const dashOffset = circumference * (1 - clamped / 100);

  const fmtSize = (n?: number) => {
    if (!n) return null;
    if (n >= 1024 * 1024 * 1024) return `${(n / 1024 / 1024 / 1024).toFixed(1)} GB`;
    return `${(n / 1024 / 1024).toFixed(0)} MB`;
  };
  const recvLabel = fmtSize(progress?.receivedBytes);
  const totalLabel = fmtSize(progress?.totalBytes);
  const stageLabel = progress?.label
    || (busyAction === "binary" ? "推理引擎" : busyAction === "download" ? "下载中" : "启动中");
  const speedLabel = formatSpeed(speed);
  const tooltipBody = hasPercent && recvLabel && totalLabel
    ? `${stageLabel} · ${recvLabel} / ${totalLabel} · ${speedLabel}`
    : busyAction === "start"
      ? "正在启动模型"
      : `${stageLabel}…`;

  return (
    <div className="relative group shrink-0 flex items-center gap-1.5">
      <span className="font-mono text-[10px] tabular-nums text-slate-500 dark:text-slate-400 min-w-[3.6rem] text-right leading-none">
        {speedLabel}
      </span>
      <div
        role="progressbar"
        aria-valuenow={hasPercent ? clamped : undefined}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-label={tooltipBody}
        className="h-7 w-7 grid place-items-center"
      >
        <svg viewBox="0 0 32 32" className="h-7 w-7 -rotate-90">
          <circle
            cx="16"
            cy="16"
            r={radius}
            fill="none"
            className="stroke-slate-200 dark:stroke-slate-700"
            strokeWidth={2.5}
          />
          <circle
            cx="16"
            cy="16"
            r={radius}
            fill="none"
            className={`stroke-indigo-600 dark:stroke-indigo-400 ${hasPercent ? "transition-[stroke-dashoffset] duration-300 ease-out" : "animate-[spin_1.2s_linear_infinite] origin-center"}`}
            strokeWidth={2.5}
            strokeDasharray={circumference}
            strokeDashoffset={hasPercent ? dashOffset : circumference * 0.75}
            strokeLinecap="round"
          />
        </svg>
        <span className="absolute font-mono text-[9.5px] leading-none text-indigo-700 dark:text-indigo-300 tabular-nums">
          {hasPercent ? Math.round(clamped) : "…"}
        </span>
      </div>
      <div
        className="pointer-events-none absolute bottom-full right-0 mb-1.5 opacity-0 group-hover:opacity-100 transition-opacity duration-150 z-10"
        role="tooltip"
      >
        <div className="whitespace-nowrap rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2 py-1 shadow-md">
          <div className="font-mono text-[10.5px] text-slate-700 dark:text-slate-200 tabular-nums">
            {tooltipBody}
          </div>
        </div>
      </div>
    </div>
  );
};

type ModelCardProps = {
  model: ModelDescriptor;
  runningKey: string | null | undefined;
  busyAction: BusyActionType | null;
  isAnyBusy: boolean;
  progress: LlamaProgress | null;
  onStart: (modelKey: string) => void;
  onStop: () => void;
  onCancelDownload: (modelKey: string) => void;
};

const ModelCard: FunctionComponent<ModelCardProps> = ({
  model, runningKey, busyAction, isAnyBusy, progress, onStart, onStop, onCancelDownload,
}) => {
  const isRunning = runningKey === model.id;
  const isDownloaded = !!model.local?.downloaded;
  const isBusy = busyAction !== null;
  const defaultQuant = model.local?.quantizations?.[0];
  const isComingSoon = model.availability.state === "coming_soon";

  // 按钮态优先级: 即将上线 > 进度环 > 停止 > 下载 > 切换 > 启动
  // 进度环放在最前 (除了 coming_soon) — 否则下载完成前会被错误地归到 "切换" / "启动" 分支
  type Action =
    | { kind: "progress" }
    | { kind: "label"; label: string; variant: "default" | "outline" | "ghost"; onClick?: () => void; disabled?: boolean };
  let action: Action;
  if (isComingSoon) {
    action = { kind: "label", label: "即将上线", variant: "ghost", disabled: true };
  } else if (isBusy) {
    action = { kind: "progress" };
  } else if (isRunning) {
    action = { kind: "label", label: "停止", variant: "outline", onClick: onStop };
  } else if (!isDownloaded) {
    action = { kind: "label", label: "下载", variant: "default", onClick: () => onStart(model.id) };
  } else if (runningKey) {
    action = { kind: "label", label: "切换", variant: "default", onClick: () => onStart(model.id) };
  } else {
    action = { kind: "label", label: "启动", variant: "default", onClick: () => onStart(model.id) };
  }

  const cardCls = isRunning
    ? "border-indigo-300 bg-indigo-50/50 dark:border-indigo-500/40 dark:bg-indigo-500/10 shadow-[inset_2px_0_0] shadow-indigo-600"
    : isDownloaded
      ? "border-indigo-200 bg-indigo-50/30 dark:border-indigo-500/30 dark:bg-indigo-500/5"
      : "border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0E0E10]";

  const statusPill = isRunning
    ? <span className="font-mono text-[9.5px] uppercase tracking-wide bg-emerald-100 border border-emerald-200 text-emerald-700 px-1.5 py-0.5 rounded dark:bg-emerald-900/30 dark:border-emerald-700 dark:text-emerald-300">运行中</span>
    : isDownloaded
      ? <span className="font-mono text-[9.5px] uppercase tracking-wide bg-indigo-100 border border-indigo-200 text-indigo-700 px-1.5 py-0.5 rounded dark:bg-indigo-900/30 dark:border-indigo-700 dark:text-indigo-300">已安装</span>
      : null;

  return (
    <div className={`relative rounded-lg border ${cardCls} p-3 flex flex-col gap-1.5`}>
      {/* row1 — 身份 */}
      <div className="flex items-center gap-2 min-w-0">
        <span className="font-semibold text-[13px] text-slate-900 dark:text-slate-100 truncate">{model.label}</span>
        {statusPill}
        <span className="flex-1" />
        <FitChip fit={model.local?.fit} />
        {action.kind === "progress" ? (
          <div className="flex items-center gap-1">
            {busyAction === "download" && (
              <button
                type="button"
                onClick={() => onCancelDownload(model.id)}
                className="text-[11px] text-slate-400 hover:text-red-500 transition-colors px-1 whitespace-nowrap shrink-0"
                title="取消下载"
              >
                取消
              </button>
            )}
            <ProgressButton progress={progress} busyAction={busyAction} />
          </div>
        ) : (
          <button
            type="button"
            disabled={action.disabled}
            onClick={action.onClick}
            className={
              action.variant === "default"
                ? "px-2.5 py-1 text-[11.5px] rounded border border-indigo-600 bg-indigo-600 text-white hover:bg-indigo-700 disabled:opacity-50 disabled:cursor-not-allowed font-medium shrink-0"
                : action.variant === "outline"
                  ? "px-2.5 py-1 text-[11.5px] rounded border border-slate-300 bg-white text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300 disabled:opacity-50 disabled:cursor-not-allowed shrink-0"
                  : "px-2.5 py-1 text-[11.5px] rounded text-slate-400 disabled:cursor-not-allowed shrink-0"
            }
          >
            {action.label}
          </button>
        )}
      </div>

      {/* row2 — 数字 meta */}
      <div className="font-mono text-[11px] text-slate-500 dark:text-slate-400 flex flex-wrap items-center gap-2">
        <span className="bg-white dark:bg-[#0A0A0B] border border-slate-200 dark:border-slate-800 text-slate-700 dark:text-slate-300 px-1.5 py-0.5 rounded">
          {defaultQuant?.label || "—"}
        </span>
        <span className="text-slate-300">·</span>
        <span className="text-slate-700 dark:text-slate-300">{formatBytes(defaultQuant?.sizeBytes || 0)}</span>
        <span className="text-slate-300">·</span>
        <span><span className="text-slate-700 dark:text-slate-300">{model.local?.memPercent ?? 0}%</span> 内存</span>
        <span className="text-slate-300">·</span>
        <span><span className="text-slate-700 dark:text-slate-300">{model.local?.tps ?? 0}</span> tok/s</span>
      </div>

      {/* row3 — 能力 chip; capabilities 是任务分配过滤源,secondaryTags 仅展示语种/题材 hint */}
      <div className="flex flex-wrap gap-1">
        {model.capabilities.map((cap) => (
          <span key={cap} className="text-[10.5px] px-1.5 py-0.5 rounded border border-indigo-200 bg-indigo-50 text-indigo-700 dark:border-indigo-500/40 dark:bg-indigo-500/10 dark:text-indigo-300">
            {CAPABILITY_LABELS_ZH[cap] || cap}
          </span>
        ))}
        {(model.local?.secondaryTags || []).map((tag) => (
          <span key={tag} className="text-[10.5px] px-1.5 py-0.5 rounded border border-slate-200 bg-slate-50 text-slate-700 dark:border-slate-700 dark:bg-slate-800/50 dark:text-slate-400">
            {SECONDARY_LABELS[tag] || tag}
          </span>
        ))}
      </div>
    </div>
  );
};

type WhisperModelCardProps = {
  model: ModelDescriptor;
  runningKey: string | null | undefined;
  busyAction: "download" | "start" | "stop" | null;
  isAnyBusy: boolean;
  progress: any;
  onStart: (modelKey: string) => void;
  onStop: () => void;
  onCancelDownload: (modelKey: string) => void;
};

const WhisperModelCard: FunctionComponent<WhisperModelCardProps> = ({
  model, runningKey, busyAction, isAnyBusy, progress, onStart, onStop, onCancelDownload,
}) => {
  const isRunning = runningKey === model.id;
  const isDownloaded = !!model.local?.downloaded;
  const isBusy = busyAction !== null;
  const sizeBytes = model.availability.state === "needs_install"
    ? (model.availability as any).sizeBytes
    : model.local?.downloadedBytes;

  type Action =
    | { kind: "progress" }
    | { kind: "label"; label: string; variant: "default" | "outline" | "ghost"; onClick?: () => void; disabled?: boolean };
  let action: Action;
  if (isBusy) {
    action = { kind: "progress" };
  } else if (isRunning) {
    action = { kind: "label", label: "停止", variant: "outline", onClick: onStop };
  } else if (!isDownloaded) {
    action = { kind: "label", label: "下载", variant: "default", onClick: () => onStart(model.id) };
  } else if (runningKey) {
    action = { kind: "label", label: "切换", variant: "default", onClick: () => onStart(model.id) };
  } else {
    action = { kind: "label", label: "启动", variant: "default", onClick: () => onStart(model.id) };
  }

  const cardCls = isRunning
    ? "border-indigo-300 bg-indigo-50/50 dark:border-indigo-500/40 dark:bg-indigo-500/10 shadow-[inset_2px_0_0] shadow-indigo-600"
    : isDownloaded
      ? "border-indigo-200 bg-indigo-50/30 dark:border-indigo-500/30 dark:bg-indigo-500/5"
      : "border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0E0E10]";

  const statusPill = isRunning
    ? <span className="font-mono text-[9.5px] uppercase tracking-wide bg-emerald-100 border border-emerald-200 text-emerald-700 px-1.5 py-0.5 rounded dark:bg-emerald-900/30 dark:border-emerald-700 dark:text-emerald-300">运行中</span>
    : isDownloaded
      ? <span className="font-mono text-[9.5px] uppercase tracking-wide bg-indigo-100 border border-indigo-200 text-indigo-700 px-1.5 py-0.5 rounded dark:bg-indigo-900/30 dark:border-indigo-700 dark:text-indigo-300">已安装</span>
      : null;

  return (
    <div className={`relative rounded-lg border ${cardCls} p-3 flex flex-col gap-1.5`}>
      <div className="flex items-center gap-2 min-w-0">
        <span className="font-semibold text-[13px] text-slate-900 dark:text-slate-100 truncate">{model.label}</span>
        {statusPill}
        <span className="flex-1" />
        {action.kind === "progress" ? (
          <div className="flex items-center gap-1">
            {busyAction === "download" && (
              <button
                type="button"
                onClick={() => onCancelDownload(model.id)}
                className="text-[11px] text-slate-400 hover:text-red-500 transition-colors px-1 whitespace-nowrap shrink-0"
                title="取消下载"
              >
                取消
              </button>
            )}
            <ProgressButton progress={progress} busyAction={busyAction} />
          </div>
        ) : (
          <button
            type="button"
            disabled={action.disabled}
            onClick={action.onClick}
            className={
              action.variant === "default"
                ? "px-2.5 py-1 text-[11.5px] rounded border border-indigo-600 bg-indigo-600 text-white hover:bg-indigo-700 disabled:opacity-50 disabled:cursor-not-allowed font-medium shrink-0"
                : action.variant === "outline"
                  ? "px-2.5 py-1 text-[11.5px] rounded border border-slate-300 bg-white text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300 disabled:opacity-50 disabled:cursor-not-allowed shrink-0"
                  : "px-2.5 py-1 text-[11.5px] rounded text-slate-400 disabled:cursor-not-allowed shrink-0"
            }
          >
            {action.label}
          </button>
        )}
      </div>

      <div className="font-mono text-[11px] text-slate-500 dark:text-slate-400 flex items-center gap-2">
        {sizeBytes ? <span className="text-slate-700 dark:text-slate-300">{formatBytes(sizeBytes)}</span> : null}
        {model.description && (
          <>
            {sizeBytes ? <span className="text-slate-300">·</span> : null}
            <span>{model.description}</span>
          </>
        )}
      </div>

      <div className="flex flex-wrap gap-1">
        {model.capabilities.map((cap) => (
          <span key={cap} className="text-[10.5px] px-1.5 py-0.5 rounded border border-indigo-200 bg-indigo-50 text-indigo-700 dark:border-indigo-500/40 dark:bg-indigo-500/10 dark:text-indigo-300">
            {CAPABILITY_LABELS_ZH[cap] || cap}
          </span>
        ))}
      </div>
    </div>
  );
};

function LocalAudioSection({ mirror, onMirrorChange }: { mirror: "hf-mirror" | "modelscope"; onMirrorChange: (v: "hf-mirror" | "modelscope") => void }) {
  const [whisperModels, setWhisperModels] = useState<ModelDescriptor[]>([]);
  const [whisperStatus, setWhisperStatus] = useState<{ running: boolean; modelKey: string | null } | null>(null);
  const { whisperDownloads } = useApp();
  const [busyMap, setBusyMap] = useState<Record<string, "download" | "start" | "stop">>({});
  const setBusyFor = (key: string, action: "download" | "start" | "stop") =>
    setBusyMap((prev) => ({ ...prev, [key]: action }));
  const clearBusyFor = (key: string) =>
    setBusyMap((prev) => { const next = { ...prev }; delete next[key]; return next; });
  const [error, setError] = useState("");

  const refresh = useCallback(async () => {
    if (!window.videoAnalyzer?.whisperCpp) return;
    const [models, status] = await Promise.all([
      window.videoAnalyzer.whisperCpp.listModels(),
      window.videoAnalyzer.whisperCpp.getStatus(),
    ]);
    setWhisperModels(models);
    setWhisperStatus({ running: status.running, modelKey: status.modelKey });
  }, []);

  useEffect(() => {
    refresh();
    if (!window.videoAnalyzer?.whisperCpp) return;
    const unsub = window.videoAnalyzer.whisperCpp.onProgress((evt: any) => {
      if (evt.stage === "done" || evt.stage === "cancelled" || evt.stage === "skip") {
        refresh();
      }
    });
    return unsub;
  }, [refresh]);

  const progressMap = useMemo(() => {
    const merged: Record<string, any> = {};
    for (const [key, dl] of Object.entries(whisperDownloads) as [string, { label: string; percent: number; receivedBytes: number; totalBytes: number; speed: number }][]) {
      merged[key] = {
        scope: "model",
        modelKey: key,
        stage: "progress",
        label: dl.label,
        percent: dl.percent,
        receivedBytes: dl.receivedBytes,
        totalBytes: dl.totalBytes,
        speed: dl.speed,
      };
    }
    return merged;
  }, [whisperDownloads]);

  const handleStart = async (modelKey: string) => {
    if (!window.videoAnalyzer?.whisperCpp) return;
    setError("");
    setBusyFor(modelKey, "download");
    try {
      const target = whisperModels.find((m) => m.id === modelKey);
      if (target && !target.local?.downloaded) {
        setBusyFor(modelKey, "download");
        await window.videoAnalyzer.whisperCpp.ensureModel(modelKey);
      }
      setBusyFor(modelKey, "start");
      await window.videoAnalyzer.whisperCpp.start(modelKey);
      await refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      await refresh();
    } finally {
      clearBusyFor(modelKey);
    }
  };

  const handleStop = async () => {
    if (!window.videoAnalyzer?.whisperCpp) return;
    const runKey = whisperStatus?.modelKey;
    if (runKey) setBusyFor(runKey, "stop");
    try {
      await window.videoAnalyzer.whisperCpp.stop();
      await refresh();
    } finally {
      if (runKey) clearBusyFor(runKey);
    }
  };

  const handleCancelDownload = async (modelKey: string) => {
    if (!window.videoAnalyzer?.whisperCpp) return;
    try {
      await window.videoAnalyzer.whisperCpp.cancelDownload(modelKey);
    } catch { /* may have already finished */ }
    clearBusyFor(modelKey);
    await refresh();
  };

  if (!window.videoAnalyzer?.whisperCpp) return null;

  const runningKey = whisperStatus?.running ? whisperStatus.modelKey : null;
  const isAnyBusy = Object.keys(busyMap).length > 0;

  return (
    <>
      <h2 className="text-2xl font-semibold tracking-tight text-slate-900 dark:text-slate-100">本地音频识别</h2>
      <p className="text-sm text-slate-500 dark:text-slate-400 -mt-4">
        Whisper 语音识别模型,用于字幕提取。
      </p>

      <section className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0E0E10] overflow-hidden">
        <div className="px-5 py-3.5 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-4 bg-slate-50/60 dark:bg-slate-900/20">
          <div className="flex items-baseline gap-3 min-w-0">
            <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">音频模型库</h3>
            <span className="font-mono text-[10.5px] uppercase tracking-wider text-slate-500">下载源与上方共享</span>
          </div>
        </div>

        <div className="p-5">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
            {whisperModels.map((m) => (
              <WhisperModelCard
                key={m.id}
                model={m}
                runningKey={runningKey}
                busyAction={busyMap[m.id] || null}
                isAnyBusy={isAnyBusy}
                progress={progressMap[m.id] || null}
                onStart={handleStart}
                onStop={handleStop}
                onCancelDownload={handleCancelDownload}
              />
            ))}
          </div>
        </div>

        {error && (
          <div className="border-t border-red-200 dark:border-red-500/20 bg-red-50 dark:bg-red-500/10 px-5 py-2 text-xs text-red-600 dark:text-red-400">
            {error}
          </div>
        )}
      </section>
    </>
  );
}

const PRESET_OPTIONS: { key: DefaultAnalysisPreset; title: string; est: string; hint: string }[] = [
  { key: "quick", title: "轻拉片", est: "~ 45s", hint: "5-8 个节点;不跑方法论审计。" },
  { key: "standard", title: "标准拉片", est: "~ 2 min", hint: "10-15 个节点 + 字幕 + 方法论审计。" },
  { key: "deep", title: "深度拉片", est: "~ 5 min", hint: "20+ 节点;含构图 / 剪辑意图反推。" },
];

const GENRE_OPTIONS: { value: VideoGenre | "auto"; label: string }[] = [
  { value: "auto", label: "自动识别" },
  { value: "vlog", label: "vlog" },
  { value: "review", label: "测评" },
  { value: "short-drama", label: "短剧" },
];

function AnalysisDefaultsSection() {
  const { defaultAnalysis, setDefaultAnalysis } = useApp();

  return (
    <>
      <h2 className="text-2xl font-semibold tracking-tight text-slate-900 dark:text-slate-100">默认分析</h2>
      <p className="text-sm text-slate-500 dark:text-slate-400 -mt-4">
        新建项目首次进入「准备分析」时使用的默认参数。
      </p>

      <section className="bg-white dark:bg-[#0E0E10] border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-100 dark:border-slate-800/60">
          <div className="text-[10px] font-mono uppercase tracking-wider text-slate-500 mb-3">默认拉片强度</div>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            {PRESET_OPTIONS.map((p) => {
              const active = defaultAnalysis.preset === p.key;
              return (
                <button
                  key={p.key}
                  type="button"
                  onClick={() => setDefaultAnalysis((prev) => ({ ...prev, preset: p.key }))}
                  className={`text-left rounded-lg border p-4 transition-colors ${
                    active
                      ? "border-indigo-400 bg-indigo-50 dark:bg-indigo-500/10 dark:border-indigo-500/50"
                      : "border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0A0A0B] hover:border-slate-300 dark:hover:border-slate-700"
                  }`}
                >
                  <div className="flex items-baseline justify-between">
                    <span className={`text-sm font-semibold ${active ? "text-indigo-700 dark:text-indigo-300" : "text-slate-900 dark:text-slate-100"}`}>
                      {p.title}
                    </span>
                    <span className="font-mono text-[10.5px] text-slate-500">{p.est}</span>
                  </div>
                  <p className="text-[12px] text-slate-500 dark:text-slate-400 mt-1.5 leading-snug">{p.hint}</p>
                </button>
              );
            })}
          </div>
        </div>

        <div className="px-5 py-4">
          <div className="text-[10px] font-mono uppercase tracking-wider text-slate-500 mb-3">默认视频类型</div>
          <div className="flex flex-wrap gap-2">
            {GENRE_OPTIONS.map((g) => {
              const active = defaultAnalysis.manualGenre === g.value;
              return (
                <button
                  key={g.value}
                  type="button"
                  onClick={() => setDefaultAnalysis((prev) => ({ ...prev, manualGenre: g.value }))}
                  className={`h-8 px-3 rounded-md border text-xs transition-colors ${
                    active
                      ? "border-indigo-400 bg-indigo-50 text-indigo-700 dark:bg-indigo-500/10 dark:border-indigo-500/50 dark:text-indigo-300"
                      : "border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0A0A0B] text-slate-600 dark:text-slate-300 hover:border-slate-300 dark:hover:border-slate-700"
                  }`}
                >
                  {g.label}
                </button>
              );
            })}
          </div>
          <p className="text-[12px] text-slate-500 dark:text-slate-400 mt-2.5">
            选「自动识别」时,管线会让 LLM 根据字幕和镜头切换推断;指定具体类型可加载对应规则集。
          </p>
        </div>
      </section>
    </>
  );
}

const CACHE_STAGE_KEYS = ["transcript", "prefilter", "shot-merger", "summarizer", "detect-genre", "main-analysis", "danmaku-emotion"] as const;

function CacheSection() {
  const confirm = useConfirm();
  const [stats, setStats] = useState<CacheStats | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState("");
  const [maxBytesInput, setMaxBytesInput] = useState<string>("");
  const [maxBytesDirty, setMaxBytesDirty] = useState(false);
  const [policy, setPolicy] = useState<CachePolicy>({ enabled: true, stages: {} });

  const refreshPolicy = useCallback(async () => {
    if (!window.videoAnalyzer?.cache?.getPolicy) return;
    const p = await window.videoAnalyzer.cache.getPolicy().catch(() => null);
    if (p) setPolicy(p);
  }, []);

  const updatePolicy = useCallback(async (next: CachePolicy) => {
    setPolicy(next);
    if (!window.videoAnalyzer?.cache?.setPolicy) return;
    await window.videoAnalyzer.cache.setPolicy(next).catch(() => {});
  }, []);

  const refresh = useCallback(async () => {
    if (!window.videoAnalyzer) return;
    const next = await window.videoAnalyzer.cache.getStats().catch(() => null);
    setStats(next);
    if (next && !maxBytesDirty) {
      setMaxBytesInput(next.maxBytes > 0 ? (next.maxBytes / 1024 / 1024 / 1024).toFixed(2) : "0");
    }
  }, [maxBytesDirty]);

  useEffect(() => {
    refresh();
    refreshPolicy();
  }, [refresh, refreshPolicy]);

  const handleClearScope = async (scope: string) => {
    if (!window.videoAnalyzer) return;
    const ok = await confirm({
      title: `清除「${SCOPE_LABELS_ZH[scope] || scope}」缓存`,
      description: "该阶段下次分析会从头跑,其他阶段缓存不受影响。",
      confirmLabel: "清除",
      destructive: true,
    });
    if (!ok) return;
    setBusy(scope);
    setStatusMessage("");
    try {
      const result = await window.videoAnalyzer.cache.clear({ scope });
      setStatusMessage(`已清除 ${SCOPE_LABELS_ZH[scope] || scope}, 释放 ${formatBytes(result.freedBytes)}`);
      refresh();
    } finally {
      setBusy(null);
    }
  };

  const handleClearAll = async () => {
    if (!window.videoAnalyzer) return;
    const ok = await confirm({
      title: "清除全部缓存",
      description: `${stats?.totalEntries ?? 0} 条缓存共 ${formatBytes(stats?.totalBytes ?? 0)}, 清除后下次分析所有 LLM 阶段都会重跑。`,
      confirmLabel: "清除全部",
      destructive: true,
    });
    if (!ok) return;
    setBusy("__all__");
    setStatusMessage("");
    try {
      const result = await window.videoAnalyzer.cache.clear({});
      setStatusMessage(`已清除全部, 释放 ${formatBytes(result.freedBytes)}`);
      refresh();
    } finally {
      setBusy(null);
    }
  };

  const handleApplyMaxBytes = async () => {
    if (!window.videoAnalyzer) return;
    const gb = Number(maxBytesInput);
    if (!Number.isFinite(gb) || gb < 0) {
      setStatusMessage("容量上限要是 0 或正数, 0 表示不限。");
      return;
    }
    const bytes = Math.floor(gb * 1024 * 1024 * 1024);
    setBusy("__maxBytes__");
    try {
      await window.videoAnalyzer.cache.setMaxBytes(bytes);
      setStatusMessage(`容量上限已改为 ${gb === 0 ? "不限" : `${gb} GB`}`);
      setMaxBytesDirty(false);
      refresh();
    } finally {
      setBusy(null);
    }
  };

  const handleChangeDir = async () => {
    if (!window.videoAnalyzer) return;
    const picked = await window.videoAnalyzer.cache.browseDir();
    if (picked.canceled || !picked.dir) return;
    const ok = await confirm({
      title: "迁移缓存目录",
      description: `把现有缓存搬到\n${picked.dir}\n继续?`,
      confirmLabel: "迁移",
    });
    if (!ok) return;
    setBusy("__setDir__");
    setStatusMessage("");
    try {
      const result = await window.videoAnalyzer.cache.setDir(picked.dir);
      if (result.ok === true) {
        setStatusMessage(`已迁移到 ${result.cacheDir} (mode=${result.mode})`);
      } else {
        setStatusMessage(`迁移失败: ${result.message}`);
      }
      refresh();
    } finally {
      setBusy(null);
    }
  };

  const handleOpenDir = async () => {
    if (!window.videoAnalyzer) return;
    await window.videoAnalyzer.cache.openDir();
  };

  const scopeEntries: Array<[string, CacheScopeStats]> = stats
    ? (Object.entries(stats.byScope) as Array<[string, CacheScopeStats]>).sort((a, b) => b[1].bytes - a[1].bytes)
    : [];

  return (
    <section className="bg-white dark:bg-[#0E0E10] border border-slate-200 dark:border-slate-800 rounded-xl p-6 shadow-sm space-y-4 text-sm">
      <div className="flex items-center justify-between">
        <h3 className="text-base font-semibold text-slate-900 dark:text-slate-100">分析缓存</h3>
        <div className="flex items-center gap-2">
          <span className="text-xs text-slate-500">{policy.enabled ? "已启用" : "已禁用"}</span>
          <Switch
            size="sm"
            checked={policy.enabled}
            onCheckedChange={(checked: boolean) => updatePolicy({ ...policy, enabled: checked })}
          />
        </div>
      </div>
      <Stat label="总占用" value={stats ? `${formatBytes(stats.totalBytes)} · ${stats.totalEntries} 条` : "—"} />
      <Stat label="容量上限" value={stats ? (stats.maxBytes > 0 ? formatBytes(stats.maxBytes) : "不限") : "—"} />
      <Stat label="缓存目录" value={stats?.cacheDir ?? "—"} mono />

      <div className="grid grid-cols-[160px_1fr] items-center gap-3 pt-2">
        <span className="text-slate-500 dark:text-slate-400 text-right">改容量上限 (GB)</span>
        <div className="flex gap-2">
          <Input
            type="number"
            min={0}
            step={1}
            value={maxBytesInput}
            onChange={(e) => { setMaxBytesInput(e.target.value); setMaxBytesDirty(true); }}
            className="max-w-[120px] font-mono text-xs"
          />
          <Button
            variant="outline"
            size="sm"
            disabled={!maxBytesDirty || busy === "__maxBytes__"}
            onClick={handleApplyMaxBytes}
            className="border-slate-200 dark:border-slate-800"
          >
            应用
          </Button>
        </div>
      </div>

      <div className="flex flex-wrap gap-2 pt-2">
        <Button variant="outline" size="sm" onClick={handleChangeDir} disabled={busy === "__setDir__"} className="border-slate-200 dark:border-slate-800">
          <FolderOpen className="w-4 h-4 mr-1.5" />
          迁移到新目录
        </Button>
        <Button variant="outline" size="sm" onClick={handleOpenDir} className="border-slate-200 dark:border-slate-800">
          <FolderOpen className="w-4 h-4 mr-1.5" />
          打开缓存目录
        </Button>
        <Button variant="ghost" size="sm" onClick={refresh} className="text-slate-500 hover:text-slate-800 dark:hover:text-slate-100">
          <RefreshCw className="w-4 h-4 mr-1.5" />
          刷新
        </Button>
        <Button
          variant="ghost"
          size="sm"
          disabled={busy === "__all__" || !stats?.totalEntries}
          onClick={handleClearAll}
          className="text-red-600 hover:text-red-700 hover:bg-red-50 dark:hover:bg-red-500/10"
        >
          <Trash2 className="w-4 h-4 mr-1.5" />
          清除全部
        </Button>
      </div>

      <div className="pt-2 border-t border-slate-200 dark:border-slate-800">
        <div className="text-xs text-slate-500 dark:text-slate-400 pt-2 mb-2">按阶段</div>
        <div className="flex flex-wrap gap-2">
          {CACHE_STAGE_KEYS.map((scope) => {
            const info = stats?.byScope?.[scope];
            const stageEnabled = policy.stages?.[scope] !== false;
            const active = policy.enabled && stageEnabled;
            return (
              <button
                key={scope}
                type="button"
                disabled={!policy.enabled}
                onClick={() => updatePolicy({ ...policy, stages: { ...policy.stages, [scope]: !stageEnabled } })}
                className={`inline-flex items-center gap-1.5 h-7 px-2.5 rounded-md border text-xs transition-colors ${
                  active
                    ? "border-slate-300 bg-white text-slate-700 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
                    : "border-slate-200 bg-slate-50 text-slate-400 dark:border-slate-800 dark:bg-[#0A0A0B] dark:text-slate-600"
                } ${!policy.enabled ? "opacity-50 cursor-not-allowed" : "hover:border-slate-400 dark:hover:border-slate-600"}`}
              >
                <span className={`w-1.5 h-1.5 rounded-full ${active ? "bg-emerald-500" : "bg-slate-300 dark:bg-slate-700"}`} />
                {SCOPE_LABELS_ZH[scope] || scope}
                {info && info.count > 0 && (
                  <span className="font-mono text-[10px] text-slate-400 dark:text-slate-600">{info.count}</span>
                )}
              </button>
            );
          })}
        </div>
        {scopeEntries.length > 0 && (
          <div className="mt-3 space-y-1">
            {scopeEntries.map(([scope, info]) => (
              <div key={scope} className="flex items-center justify-between gap-3">
                <span className="text-xs text-slate-500">{SCOPE_LABELS_ZH[scope] || scope}</span>
                <div className="flex items-center gap-2">
                  <span className="font-mono text-[11px] text-slate-400">{formatBytes(info.bytes)} · {info.count} 条</span>
                  <Button
                    variant="ghost"
                    size="sm"
                    disabled={busy === scope}
                    onClick={() => handleClearScope(scope)}
                    className="h-6 px-2 text-[11px] text-red-600 hover:text-red-700 hover:bg-red-50 dark:hover:bg-red-500/10"
                  >
                    清除
                  </Button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
      {statusMessage && <p className="text-xs text-slate-500">{statusMessage}</p>}
    </section>
  );
}

function DouyinAccountSection() {
  const [status, setStatus] = useState<{ loggedIn: boolean } | null>(null);
  const [busy, setBusy] = useState(false);

  const refresh = useCallback(() => {
    window.videoAnalyzer?.douyinGetLoginStatus?.().then(setStatus).catch(() => setStatus({ loggedIn: false }));
  }, []);

  useEffect(() => { refresh(); }, [refresh]);

  const handleLogin = async () => {
    setBusy(true);
    try {
      const r = await window.videoAnalyzer?.douyinOpenLogin?.();
      if (r?.ok) refresh();
    } finally { setBusy(false); }
  };

  const handleLogout = async () => {
    if (!window.confirm("确认退出抖音登录？退出后拉取视频数量可能受限。")) return;
    setBusy(true);
    try {
      await window.videoAnalyzer?.douyinLogout?.();
      refresh();
    } finally { setBusy(false); }
  };

  return (
    <div>
      <h2 className="text-lg font-semibold text-slate-900 dark:text-slate-100 mb-1">抖音账号</h2>
      <p className="text-[12.5px] text-slate-500 dark:text-slate-400 mb-4">
        登录抖音后可拉取全部视频。未登录时受匿名限制，每次仅能拉取约 10 条。
      </p>
      <div className="flex items-center gap-3">
        {status?.loggedIn ? (
          <>
            <span className="inline-flex items-center gap-1.5 text-[12.5px] font-medium text-emerald-700 dark:text-emerald-400">
              <span className="w-2 h-2 rounded-full bg-emerald-500" />
              已登录
            </span>
            <button
              onClick={handleLogout}
              disabled={busy}
              className="h-7 px-3 rounded-md text-[12px] text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800 border border-slate-200 dark:border-slate-700 disabled:opacity-50"
            >
              退出登录
            </button>
          </>
        ) : (
          <>
            <span className="inline-flex items-center gap-1.5 text-[12.5px] text-slate-500 dark:text-slate-400">
              <span className="w-2 h-2 rounded-full bg-slate-400" />
              未登录
            </span>
            <button
              onClick={handleLogin}
              disabled={busy}
              className="h-7 px-3 rounded-md text-[12px] font-medium bg-indigo-600 hover:bg-indigo-700 text-white disabled:opacity-50"
            >
              {busy ? "等待登录…" : "扫码登录"}
            </button>
          </>
        )}
      </div>
    </div>
  );
}

function ExtensionBridgeSection() {
  const [status, setStatus] = useState<ExtensionBridgeStatus | null>(null);
  const [copied, setCopied] = useState(false);
  const [rotating, setRotating] = useState(false);

  const refresh = useCallback(() => {
    if (!window.videoAnalyzer?.extensionBridge) return;
    window.videoAnalyzer.extensionBridge.getStatus().then(setStatus).catch(() => setStatus(null));
  }, []);

  useEffect(() => {
    refresh();
    if (!window.videoAnalyzer?.extensionBridge?.onStatus) return;
    const off = window.videoAnalyzer.extensionBridge.onStatus(setStatus);
    return off;
  }, [refresh]);

  const handleCopy = async () => {
    if (!status?.token) return;
    try {
      await navigator.clipboard.writeText(status.token);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch { /* clipboard 不可用时静默 */ }
  };

  const handleRotate = async () => {
    if (!window.videoAnalyzer?.extensionBridge) return;
    setRotating(true);
    try {
      await window.videoAnalyzer.extensionBridge.rotateToken();
      refresh();
    } finally {
      setRotating(false);
    }
  };

  const indicatorColor =
    status?.connected ? "bg-emerald-500" :
    status ? "bg-slate-300 dark:bg-slate-700" :
    "bg-amber-400";

  return (
    <>
      <h2 className="text-2xl font-semibold tracking-tight text-slate-900 dark:text-slate-100 flex items-center gap-2">
        <Plug className="w-5 h-5 text-slate-500" strokeWidth={1.5} />
        浏览器插件桥
      </h2>
      <p className="text-[13px] text-slate-500 dark:text-slate-400 leading-relaxed -mt-4">
        装上 Chrome 插件后,桌面端会借用浏览器登录态调 B 站 / 抖音 API,绕开 wbi 风控 (412 / -352)。
      </p>

      <section className="bg-white dark:bg-[#0E0E10] border border-slate-200 dark:border-slate-800 rounded-xl p-6 shadow-sm space-y-4 text-sm">
        <div className="flex items-center gap-3">
          <span className={`w-2.5 h-2.5 rounded-full ${indicatorColor}`} />
          <div className="flex-1">
            <div className="font-medium text-slate-900 dark:text-slate-100">
              {status?.connected ? "插件已连接" : "插件未连接"}
            </div>
            <div className="text-[11.5px] font-mono text-slate-500 dark:text-slate-400 mt-0.5">
              ws://{status?.host ?? "127.0.0.1"}:{status?.port ?? "58713-58723"}/agent
            </div>
          </div>
          {status?.connected && status.connectedAt && (
            <span className="text-[11px] font-mono text-slate-500">
              {new Date(status.connectedAt).toLocaleTimeString()}
            </span>
          )}
        </div>

        <p className="text-[12px] text-slate-500 dark:text-slate-400 leading-relaxed">
          装好插件后会自动配对,无需手动复制 token。桌面端按浏览器 Origin 识别出连进来的是插件(网页伪造不了),首次连接自动认证。
          {status?.pairedOrigin && (
            <> 已配对:<code className="font-mono text-[11px] text-slate-600 dark:text-slate-300 break-all">{status.pairedOrigin}</code></>
          )}
        </p>

        <div className="flex items-center justify-between gap-3 pt-1">
          <Button variant="ghost" size="sm" onClick={handleRotate} disabled={rotating} className="text-slate-500 hover:text-slate-800 dark:hover:text-slate-100">
            <RefreshCw className={`w-3.5 h-3.5 mr-1.5 ${rotating ? "animate-spin" : ""}`} />
            重新配对
          </Button>
          <span className="text-[11px] text-slate-400">换连别的浏览器 / 误配对到其他扩展时用</span>
        </div>

        <details className="text-[12px] text-slate-500 dark:text-slate-400">
          <summary className="cursor-pointer select-none hover:text-slate-700 dark:hover:text-slate-200">手动 token(自动配对失败时兜底)</summary>
          <div className="flex gap-2 mt-2">
            <input
              readOnly
              value={status?.token ?? "—"}
              className="flex-1 h-9 px-3 rounded-md border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 font-mono text-[11.5px] text-slate-700 dark:text-slate-300"
            />
            <Button variant="outline" size="sm" onClick={handleCopy} disabled={!status?.token} className="border-slate-200 dark:border-slate-800">
              <Copy className="w-3.5 h-3.5 mr-1.5" />
              {copied ? "已复制" : "复制"}
            </Button>
          </div>
          <p className="text-[11.5px] text-slate-500 mt-1.5">
            在插件 popup 展开「手动填 Token」粘贴。
          </p>
        </details>
      </section>

      <section className="bg-white dark:bg-[#0E0E10] border border-slate-200 dark:border-slate-800 rounded-xl p-6 shadow-sm space-y-3">
        <h3 className="font-medium text-slate-900 dark:text-slate-100">安装步骤</h3>
        <ol className="text-[13px] text-slate-600 dark:text-slate-400 leading-relaxed space-y-1.5 list-decimal pl-5">
          <li>
            从 GitHub Release 下载 <code className="font-mono text-[11.5px] text-indigo-600 dark:text-indigo-400">clipiq-bridge-v{"<version>"}.zip</code> 并解压(开发者也可以直接用仓库下 <code className="font-mono text-[11.5px]">chrome-extension/</code>)
          </li>
          <li>Chrome 打开 <code className="font-mono text-[11.5px] text-indigo-600 dark:text-indigo-400">chrome://extensions</code>,右上角开「开发者模式」</li>
          <li>点「加载已解压的扩展程序」,选解压后的目录</li>
          <li>回到这里,状态指示灯自动变绿(无需复制 token)→ 即可拉账号视频列表</li>
        </ol>
      </section>
    </>
  );
}

function DataSection() {
  const { projects } = useApp();
  const confirm = useConfirm();
  const [info, setInfo] = useState<{
    userDataPath: string;
    projectsPath: string;
    configPath: string;
    dbPath: string;
    projectCount: number;
    dbProjectCount: number;
    totalBytes: number;
    dbBytes: number;
  } | null>(null);
  const [purging, setPurging] = useState(false);
  const [proxyBusy, setProxyBusy] = useState<"prepare" | "clear" | "">("");
  const [roughCutMigrationBusy, setRoughCutMigrationBusy] = useState(false);
  const [backupBusy, setBackupBusy] = useState(false);
  const [proxyStats, setProxyStats] = useState<{
    bytes: number;
    files: number;
    videosWithProxy: number;
  } | null>(null);
  const [statusMessage, setStatusMessage] = useState("");

  const refresh = useCallback(() => {
    if (!window.videoAnalyzer) return;
    window.videoAnalyzer.getDataInfo().then(setInfo).catch(() => setInfo(null));
    window.videoAnalyzer.getPlaybackProxyStats?.()
      .then(setProxyStats)
      .catch(() => setProxyStats(null));
  }, []);

  useEffect(() => {
    refresh();
  }, [refresh]);

  const handleOpenUserData = async () => {
    if (!window.videoAnalyzer) return;
    await window.videoAnalyzer.openDataFolder("userData");
  };
  const handleOpenProjects = async () => {
    if (!window.videoAnalyzer) return;
    await window.videoAnalyzer.openDataFolder("videos");
  };
  const handlePurge = async () => {
    if (!window.videoAnalyzer) return;
    const ok = await confirm({
      title: "清空本地项目数据",
      description: `确定清空 ${info?.projectCount ?? 0} 个项目的本地文件?此操作不可恢复。`,
      confirmLabel: "清空",
      destructive: true,
    });
    if (!ok) return;
    setPurging(true);
    setStatusMessage("");
    try {
      const result = await window.videoAnalyzer.purgeAllData();
      setStatusMessage(result.ok ? "已清空项目本地文件。" : `清空失败：${result.message}`);
      refresh();
    } finally {
      setPurging(false);
    }
  };

  const handlePreparePlayback = async () => {
    if (!window.videoAnalyzer?.preparePlaybackProxies) return;
    setProxyBusy("prepare");
    try {
      const result = await window.videoAnalyzer.preparePlaybackProxies();
      setStatusMessage(`已加入后台队列：${result.queued} 条素材`);
    } finally {
      setProxyBusy("");
    }
  };

  const handleClearPlayback = async () => {
    if (!window.videoAnalyzer?.clearPlaybackProxies) return;
    const ok = await confirm({
      title: "清理播放代理",
      description: `将删除 ${formatBytes(proxyStats?.bytes || 0)} 可重新生成的播放文件，不会删除原始素材。`,
      confirmLabel: "清理",
      destructive: true,
    });
    if (!ok) return;
    setProxyBusy("clear");
    try {
      const result = await window.videoAnalyzer.clearPlaybackProxies();
      setStatusMessage(`已清理 ${result.clearedVideos} 条素材的播放代理`);
      refresh();
    } finally {
      setProxyBusy("");
    }
  };

  const handleRegenerateLegacyRoughCuts = async () => {
    if (!window.videoAnalyzer?.regenerateLegacyEditPlans) return;
    const ok = await confirm({
      title: "重剪旧粗剪方案",
      description: "将按素材驱动的新流程生成新版方案。旧方案与当前选中方案都会保留。",
      confirmLabel: "开始重剪",
    });
    if (!ok) return;
    setRoughCutMigrationBusy(true);
    setStatusMessage("正在重剪旧方案…");
    try {
      const result = await window.videoAnalyzer.regenerateLegacyEditPlans({
        activate: false,
      });
      setStatusMessage(
        `已重剪 ${result.regenerated} 个，跳过 ${result.skipped} 个，失败 ${result.failed} 个`,
      );
    } catch (error) {
      setStatusMessage(error instanceof Error ? error.message : String(error));
    } finally {
      setRoughCutMigrationBusy(false);
    }
  };

  const handleCreateBackup = async () => {
    if (!window.videoAnalyzer?.createDataBackup) return;
    setBackupBusy(true);
    setStatusMessage("");
    try {
      const result = await window.videoAnalyzer.createDataBackup();
      if (!result.cancelled) setStatusMessage("元数据备份已创建");
    } catch (error) {
      setStatusMessage(error instanceof Error ? error.message : String(error));
    } finally {
      setBackupBusy(false);
    }
  };

  return (
    <>
      <h2 className="text-2xl font-semibold tracking-tight text-slate-900 dark:text-slate-100">项目数据</h2>
      <section className="bg-white dark:bg-[#0E0E10] border border-slate-200 dark:border-slate-800 rounded-xl p-6 shadow-sm space-y-4 text-sm">
        <h3 className="text-base font-semibold text-slate-900 dark:text-slate-100">项目文件</h3>
        <Stat label="项目数量（应用内）" value={`${projects.length} 个`} />
        <Stat label="项目数量（SQLite）" value={info ? `${info.dbProjectCount} 个` : "—"} />
        <Stat label="项目数量（磁盘目录）" value={info ? `${info.projectCount} 个` : "—"} />
        <Stat label="项目目录占用" value={info ? formatBytes(info.totalBytes) : "—"} />
        <Stat label="SQLite 大小" value={info ? formatBytes(info.dbBytes) : "—"} />
        <Stat label="userData 路径" value={info?.userDataPath ?? "—"} mono />
        <Stat label="config.json" value={info?.configPath ?? "—"} mono />
        <Stat label="data.db" value={info?.dbPath ?? "—"} mono />
        <Stat label="项目根目录" value={info?.projectsPath ?? "—"} mono />

        <div className="flex flex-wrap gap-2 pt-2">
          <Button variant="outline" size="sm" onClick={handleOpenUserData} disabled={!window.videoAnalyzer} className="border-slate-200 dark:border-slate-800">
            <FolderOpen className="w-4 h-4 mr-1.5" />
            打开 userData
          </Button>
          <Button variant="outline" size="sm" onClick={handleOpenProjects} disabled={!window.videoAnalyzer} className="border-slate-200 dark:border-slate-800">
            <FolderOpen className="w-4 h-4 mr-1.5" />
            打开项目根目录
          </Button>
          <Button variant="ghost" size="sm" onClick={refresh} className="text-slate-500 hover:text-slate-800 dark:hover:text-slate-100">
            <RefreshCw className="w-4 h-4 mr-1.5" />
            刷新
          </Button>
          <Button
            variant="outline"
            size="sm"
            disabled={backupBusy || !window.videoAnalyzer?.createDataBackup}
            onClick={handleCreateBackup}
            className="border-slate-200 dark:border-slate-800"
          >
            <DatabaseBackup className="mr-1.5 h-4 w-4" />
            {backupBusy ? "正在备份" : "创建元数据备份"}
          </Button>
          <Button
            variant="outline"
            size="sm"
            disabled={roughCutMigrationBusy || !window.videoAnalyzer?.regenerateLegacyEditPlans}
            onClick={handleRegenerateLegacyRoughCuts}
            className="border-slate-200 dark:border-slate-800"
          >
            <RefreshCw className={`mr-1.5 h-4 w-4 ${roughCutMigrationBusy ? "animate-spin" : ""}`} />
            重剪旧粗剪
          </Button>
          <Button
            variant="ghost"
            size="sm"
            disabled={purging || !window.videoAnalyzer}
            onClick={handlePurge}
            className="text-red-600 hover:text-red-700 hover:bg-red-50 dark:hover:bg-red-500/10"
          >
            <Trash2 className="w-4 h-4 mr-1.5" />
            清空所有项目文件
          </Button>
        </div>
        {statusMessage && <p className="text-xs text-slate-500">{statusMessage}</p>}
      </section>
      <section className="rounded-xl border border-slate-200 bg-white p-6 text-sm dark:border-slate-800 dark:bg-[#0E0E10]">
        <h3 className="text-base font-semibold text-slate-900 dark:text-slate-100">隐私与恢复</h3>
        <div className="mt-3 space-y-2 text-[12.5px] text-slate-600 dark:text-slate-300">
          <p>视频、字幕和分析 artifact 保存在本机项目目录。</p>
          <p>远程模型只在对应任务被分配到远程供应商时接收该任务所需内容。</p>
          <p>元数据备份包含 SQLite 与加密配置，不包含视频和分析 artifact。</p>
        </div>
      </section>
      <section className="rounded-xl border border-slate-200 bg-white p-6 text-sm dark:border-slate-800 dark:bg-[#0E0E10]">
        <div className="flex items-start justify-between gap-6">
          <div>
            <h3 className="text-base font-semibold text-slate-900 dark:text-slate-100">
              播放代理
            </h3>
            <p className="mt-1 text-[12.5px] text-slate-500 dark:text-slate-400">
              {proxyStats
                ? `${proxyStats.videosWithProxy} 条素材 · ${formatBytes(proxyStats.bytes)}`
                : "正在统计"}
            </p>
          </div>
          <div className="flex gap-2">
            <Button
              variant="outline"
              size="sm"
              disabled={Boolean(proxyBusy) || !window.videoAnalyzer?.preparePlaybackProxies}
              onClick={handlePreparePlayback}
              className="border-slate-200 dark:border-slate-800"
            >
              准备现有素材
            </Button>
            <Button
              variant="ghost"
              size="sm"
              disabled={Boolean(proxyBusy) || !proxyStats?.bytes}
              onClick={handleClearPlayback}
              className="text-red-600 hover:bg-red-50 hover:text-red-700 dark:hover:bg-red-500/10"
            >
              <Trash2 className="mr-1.5 h-4 w-4" />
              清理
            </Button>
          </div>
        </div>
      </section>
      <CacheSection />
    </>
  );
}

function Stat({ label, value, mono }: { label: string; value: string; mono?: boolean }) {
  return (
    <div className="grid grid-cols-[160px_1fr] items-start gap-3">
      <span className="text-slate-500 dark:text-slate-400 text-right">{label}</span>
      <span className={`min-w-0 break-all ${mono ? "font-mono text-xs" : ""}`}>{value}</span>
    </div>
  );
}

function DependencyRow({
  label,
  value,
  bundled,
  version,
  latestVersion,
  updateAvailable,
  action,
}: {
  label: string;
  value?: string | null;
  bundled?: boolean;
  version?: string | null;
  latestVersion?: string | null;
  updateAvailable?: boolean;
  action?: ReactNode;
}) {
  const ok = Boolean(value);
  const displayValue = version || (bundled ? "已内置" : value);
  return (
    <div className="flex flex-col gap-2 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 dark:border-slate-800 dark:bg-[#0A0A0B]">
      <div className="flex items-center justify-between gap-3">
        <div className="flex items-center gap-2 min-w-0 shrink-0">
          <span className="font-mono text-xs text-slate-600 dark:text-slate-400">{label}</span>
          {bundled && (
            <span className="rounded-full bg-emerald-100 px-2 py-0.5 text-[10px] font-medium text-emerald-700 whitespace-nowrap dark:bg-emerald-500/15 dark:text-emerald-300">
              内置
            </span>
          )}
          {ok && !bundled && (
            <span className="rounded-full bg-slate-200 px-2 py-0.5 text-[10px] font-medium text-slate-600 whitespace-nowrap dark:bg-slate-800 dark:text-slate-300">
              系统
            </span>
          )}
          {updateAvailable && (
            <span className="rounded-full bg-indigo-100 px-2 py-0.5 text-[10px] font-medium text-indigo-700 whitespace-nowrap dark:bg-indigo-500/15 dark:text-indigo-300">
              有更新
            </span>
          )}
        </div>
        <span
          title={value || ""}
          className={`min-w-0 flex-1 truncate text-right font-mono text-xs ${ok ? "text-emerald-600 dark:text-emerald-400" : "text-amber-600 dark:text-amber-400"}`}
        >
          {ok ? displayValue : "未检测到"}
        </span>
      </div>
      {(latestVersion || action) && (
        <div className="flex items-center justify-between gap-3 pl-1">
          <span className="text-[10px] text-slate-500 dark:text-slate-500 font-mono truncate">
            {latestVersion ? `最新: ${latestVersion}` : ""}
          </span>
          {action}
        </div>
      )}
    </div>
  );
}
