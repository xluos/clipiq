import { useCallback, useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { DatabaseBackup, FolderOpen, RefreshCw, Trash2 } from "lucide-react";
import { useConfirm } from "../../components/ConfirmDialog";
import { useVideos } from "../../queries/videos";
import type { CachePolicy, CacheScopeStats, CacheStats } from "../../electron-api";

const SCOPE_LABELS_ZH: Record<string, string> = {
  transcript: "字幕识别",
  prefilter: "本地初筛",
  "shot-merger": "镜头合并",
  summarizer: "全局聚合",
  "detect-genre": "视频类型识别",
  "main-analysis": "主分析",
  "danmaku-emotion": "弹幕情绪",
};

function formatBytes(bytes: number) {
  if (!bytes) return "0 B";
  const units = ["B", "KB", "MB", "GB"];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${value.toFixed(value >= 100 ? 0 : value >= 10 ? 1 : 2)} ${units[unit]}`;
}

const CACHE_STAGE_KEYS = ["transcript", "prefilter", "shot-merger", "summarizer", "detect-genre", "main-analysis", "danmaku-emotion"] as const;

export function CacheSection() {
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

export function DataSection() {
  const projects = useVideos().data ?? [];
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

