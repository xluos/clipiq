# ClipIQ 视频事实理解底座：产品迭代路径与技术方案

> 状态：提案（待评审）  
> 文档版本：v0.2  
> 更新日期：2026-08-13  
> 适用范围：素材库、视频分析、素材搜索、AI Vlog 粗剪  
> 相关文档：[`analysis-performance-benchmark-2026-07-30.md`](../analysis-performance-benchmark-2026-07-30.md)、[`data-model-v3.md`](../data-model-v3.md)、[`person-identity-analysis-design.md`](../person-identity-analysis-design.md)、[`ai-vlog-rough-cut-plan.md`](../ai-vlog-rough-cut-plan.md)

## 1. 决策摘要

ClipIQ 应把当前 `builtin-pipeline` 中的“视频事实提取”拆成独立、稳定、可版本化的底层能力 `Video Understanding`。素材库、搜索、拉片和自动剪辑不再通过复用完整拉片流水线获得基础数据，而是消费同一份视频事实产物，并按业务需要追加解释层。

核心决策：

1. **事实先于解释**：先生成镜头边界、镜头事实描述、时间对齐字幕、代表帧和人物聚类；叙事功能、情绪、剪辑意图、方法论等改为按需派生产物。
2. **复用产物，不复用大流水线**：每条视频只做一次基础理解；不同业务读取同一份版本化结果。
3. **分级能力**：`index`、`semantic`、`editing` 三个等级按需补全，避免素材入库默认执行全部昂贵阶段。
4. **Shot 成为统一时间事实**：物理 Shot 是素材库、搜索、拉片和剪辑共同引用的一级时间边界；长镜头内部的 Event Segment 是剪辑级二级边界。
5. **人物是独立证据**：视频内人脸聚类属于基础理解；跨素材身份、说话人关联按证据和需求增量补全。
6. **渐进迁移**：不重写 `main.cjs`，不一次性替换旧分析结果；新底座先影子运行，再逐个切换素材库、粗剪和拉片。

### 1.1 技术路线选择

附件方案把视频理解分为“模块化流水线”和“端到端多模态模型”两条路线。对 ClipIQ，更合适的不是二选一，而是明确主次：

| 路线 | 在 ClipIQ 中的定位 | 优点 | 主要风险 |
| --- | --- | --- | --- |
| 模块化流水线 | 默认主链路 | 结果可缓存、可局部重跑、时间戳准确、便于离线运行 | 模块较多，需要统一契约和对齐层 |
| VLM 端到端理解 | 单镜头描述和疑难片段增强 | 语义强，能联合理解人物、动作、环境和画面文字 | 成本与耗时高，长视频时间定位不稳定 |
| 全视频端到端分析 | 仅用于质量评测或用户显式深度分析 | 上下文完整，实现简单 | 无法满足默认导入的速度、可解释性和增量缓存要求 |

采用 **“确定性模块建立时间骨架，VLM 按镜头补语义，长视频分层聚合”** 的混合架构：

```text
视频
  ├─ ffprobe / ffmpeg ──> 媒体事实、镜头边界、代表帧
  ├─ whisper.cpp / ASR ──> 带时间戳语音证据
  ├─ 可选 OCR ──────────> 带时间戳画面文字证据
  └─ VLM（按镜头）──────> 画面语义、动作、人物角色、事件候选
                           │
                           v
                 多模态时间对齐与证据融合
                           │
                           v
                 Shot → Chapter → Video 文本理解
```

这条路线的重点不是减少能力，而是让昂贵能力只在确实产生增量价值时运行。

### 1.2 相对附件方案的取舍

- 保留：镜头切分、ASR、OCR、视觉描述、多模态融合、分层摘要、检索增强的总体思想。
- 调整：不把 YOLO、动作识别、说话人分离等模型设为默认必跑项，而是做成可选 capability。
- 调整：不在桌面端第一阶段引入 Milvus、Qdrant 等独立服务；先用 SQLite FTS5 和可替换的本地向量索引。
- 调整：不立即替换当前 ffmpeg 场景检测、whisper.cpp、Qwen3-VL、YuNet + SFace；先用基准集验证替代方案是否带来真实收益。
- 暂缓：需要额外 Python 或服务端运行时的方案，除非质量收益能覆盖安装体积、跨平台和维护成本。

目标依赖关系：

```text
Video
  └── Video Understanding（事实层）
        ├── Shot 边界与描述
        ├── Transcript / Speaker evidence
        ├── Person / Appearance evidence
        ├── Event Segment（editing 级）
        └── Keyframe evidence
              ├── 素材库与搜索
              ├── 拉片 Analysis
              ├── 自动剪辑 Candidate / EditPlan
              └── 方法论、弹幕等可选分析
```

## 2. 背景与问题

### 2.1 当前性能基线

现有性能回归已经表明，即使经过候选帧预算、批量抽帧和并行人物分析优化，完整分析仍可能慢于视频本身：

| 样本时长 | 优化后完整分析耗时 | 实时系数 RTF |
| ---: | ---: | ---: |
| 21.5 秒 | 132 秒 | 6.14 |
| 60.3 秒 | 161 秒 | 2.67 |
| 239.7 秒 | 约 243～301 秒 | 1.01～1.26 |

`RTF = 分析墙钟时间 / 视频时长`。完整拉片允许 RTF 大于 1，但素材入库、浏览和搜索若必须等待相同流程，产品体验不可接受。

当前主要成本并非单一算法，而是一次任务串联或并联了过多目标：

- 媒体探测与分析代理；
- 场景切换检测、候选抽帧、dHash 去重；
- 本地视觉模型逐帧初筛；
- Whisper 转写与说话人分离；
- `shot-merger` 镜头合并；
- `summarizer` 全局聚合和类型识别；
- 复杂视觉模型主分析、分块和 audit pass；
- 方法论审计；
- 人脸检测、轨迹和跨素材身份匹配；
- B 站弹幕情绪；
- 自动标题生成。

这些阶段对“完整拉片报告”可能有价值，但不是素材库显示一条可搜索镜头描述的必要条件。

### 2.2 当前模型边界混杂

当前存在三个大量重叠的结构：

- `ShotContext`：物理镜头、代表帧、字幕、镜头描述；
- `AnalysisNode`：时间范围、画面描述、情绪、叙事、剪辑意图和方法论；
- `Shot`：素材库与剪辑使用的时间范围、描述、字幕、事件和用途字段。

现有路径是：

```text
物理镜头与字幕
  → ShotContext
  → 主分析生成 AnalysisNode / AnalysisReport
  → buildShotsFromAnalysis
  → Shot
```

这导致基础 Shot 依赖完整主分析完成。正确依赖应改为：

```text
媒体证据
  → 标准 Shot / Transcript / Person / Event
      ├── AnalysisNode / AnalysisReport
      ├── Search Document
      └── Edit Candidate / EditPlan
```

### 2.3 产品问题

- 用户导入素材后等待时间长，无法快速浏览、搜索或开始创作。
- 素材库和自动粗剪通过 `ensureVideoAnalyzed(...builtin-pipeline)` 绑定到完整拉片。
- `video.status === "completed"` 同时承担“基础理解完成”和“完整分析完成”的语义。
- 不同业务依赖同一条大流水线，任何新增报告能力都会放大素材入库成本。
- 同一事实可能在 `ShotContext`、`AnalysisNode` 和 `Shot` 之间重复存储、映射和漂移。

## 3. 产品目标与非目标

### 3.1 产品目标

1. 导入视频后尽快获得可浏览、可搜索的镜头索引。
2. 每个镜头至少回答“几秒到几秒、画面发生什么、说了什么、出现谁”。
3. 同一份理解结果被素材库、搜索、拉片和粗剪共同引用。
4. 完整拉片和剪辑增强按需执行，不阻塞基础理解可用。
5. 所有文本结论能回到时间范围、字幕、代表帧或人物证据。
6. 基础理解结果具备来源指纹、模型版本、schema 版本和可重复缓存语义。

### 3.2 非目标

首轮不追求：

- 端到端逐帧视频模型替换全部现有算法；
- 基础理解直接判断叙事功能、剪辑意图、方法论优劣；
- 仅凭同框和时间重叠强行建立 `speakerId → personId`；
- 每次导入都完成跨素材人物自动合并；
- 一次迁移清理所有旧 `AnalysisNode`、`ShotContext` 和历史 artifact；
- 让 LLM 自由生成任意时间码作为剪辑事实。

## 4. 用户体验与能力分级

### 4.1 等级定义

#### Level 0：`index`

目标：最快建立可播放、可定位的物理索引。

必需产物：

- 媒体元数据和源指纹；
- 分析代理信息；
- Shot 起止时间；
- 每个 Shot 一张缩略图；
- 音轨存在性。

不需要 LLM。适合导入后尽快呈现时间轴骨架。

#### Level 1：`semantic`

目标：默认的视频事实理解，支持素材库、基础搜索和拉片输入。

在 `index` 上增加：

- 每个 Shot 的事实型描述；
- 1～3 张代表帧；
- 时间对齐字幕；
- 视频内人物聚类和出镜区间；
- 可选的一段视频级事实摘要；
- 每个结论的置信度、来源和模型版本。

素材库默认只确保到该等级。

#### Level 2：`editing`

目标：支持精细自动剪辑。

在 `semantic` 上按需增加：

- 长 Shot 内的 Event Segment；
- 可用时的词级字幕时间；
- 说话人分离；
- 保守的说话人与人物关联；
- 候选窗口需要的时间对齐证据；
- 可选的技术质量、连续性和可裁切证据。

自动粗剪确保到该等级，但只补跑缺失能力，不重做 Level 0/1。

### 4.2 业务最低依赖

| 业务 | 最低等级 | 额外派生能力 |
| --- | --- | --- |
| 素材库列表与镜头详情 | `semantic` | 无 |
| 文本素材搜索 | `semantic` | 搜索文档和 embedding |
| 人物素材搜索 | `semantic` | 跨视频人物库匹配可后台完成 |
| AI Vlog 粗剪 | `editing` | 有用内容裁判、Planner、Critic |
| 完整拉片 | `semantic` | 叙事、情绪、节奏、剪辑、方法论 |
| 方法论审计 | `semantic` | 类型规则和 audit pass |
| B 站观众反应 | 任意 | 独立弹幕扩展，不属于基础等级 |

### 4.3 产品状态展示

素材状态需要与分析状态解耦：

```text
基础索引中 → 理解中 → 可搜索 → 剪辑证据就绪
```

完整拉片另有：

```text
未分析 → 分析中 → 已完成 / 失败
```

一个视频可以是“可搜索、可剪辑，但没有完整拉片报告”。UI 不再用单一 `completed` 表达所有状态。

## 5. 领域模型与数据契约

### 5.1 核心契约

```ts
export type UnderstandingLevel = "index" | "semantic" | "editing";

export type UnderstandingCapability =
  | "media"
  | "shots"
  | "transcript"
  | "onscreen_text"
  | "shot_descriptions"
  | "persons"
  | "events"
  | "speakers"
  | "word_timing"
  | "chapters"
  | "search_index";

export type EvidenceSource =
  | "ffprobe"
  | "ffmpeg_scene"
  | "whisper"
  | "ocr"
  | "vision_model"
  | "yunet"
  | "sface"
  | "sherpa"
  | "manual"
  | "legacy_analysis";

export type VideoUnderstanding = {
  id: string;
  videoId: string;
  schemaVersion: 1;
  pipelineVersion: string;
  sourceFingerprint: {
    size: number;
    mtimeMs: number;
    sha256?: string;
  };
  status: "pending" | "running" | "completed" | "partial" | "failed";
  requestedLevel: UnderstandingLevel;
  completedCapabilities: UnderstandingCapability[];
  durationSec: number;
  language?: string;
  summary?: string;
  shots: UnderstoodShot[];
  chapters?: UnderstandingChapter[];
  persons: PersonClusterRef[];
  limitations: UnderstandingLimitation[];
  generatedAt: string;
  updatedAt: string;
};

export type UnderstoodShot = {
  id: string;
  videoId: string;
  understandingId: string;
  index: number;
  startSec: number;
  endSec: number;
  boundarySource: "scene_cut" | "fallback_partition" | "manual";
  description?: string;
  descriptionConfidence?: number;
  keyframes: Array<{
    timeSec: number;
    thumbnailUrl: string;
    role: "start" | "middle" | "end" | "salient";
  }>;
  transcriptSegments: ShotTranscriptSegment[];
  onScreenTextSegments?: OnScreenTextSegment[];
  fusedText?: {
    caption: string;
    keywords: string[];
    evidenceIds: string[];
  };
  personIds: string[];
  eventSegments?: ShotEventSegment[];
  evidence: Array<{
    id: string;
    source: EvidenceSource;
    modelId?: string;
    artifactRef?: string;
    startSec?: number;
    endSec?: number;
    confidence?: number;
  }>;
};

export type OnScreenTextSegment = {
  id: string;
  startSec: number;
  endSec: number;
  text: string;
  box?: [number, number, number, number];
  confidence?: number;
  evidenceId: string;
};

export type UnderstandingChapter = {
  id: string;
  startSec: number;
  endSec: number;
  shotIds: string[];
  title?: string;
  summary: string;
  evidenceIds: string[];
};

export type PersonClusterRef = {
  personId: string;
  representativeThumbnailUrl?: string;
  appearanceCount: number;
  confidence?: number;
};

export type UnderstandingLimitation = {
  capability: UnderstandingCapability;
  code: string;
  message: string;
};
```

### 5.2 事实层字段边界

基础层保留：

- Shot 起止时间和边界来源；
- 事实描述和描述置信度；
- 代表帧；
- 字幕段、可选说话人和词时间；
- 可选画面文字及其时间、位置和原始证据；
- 人物 ID、出镜时间和代表图；
- 可选事实型 Event Segment；
- 可重算的 Chapter 与 evidence-preserving `fusedText`；
- 模型、artifact 和限制说明。

字段控制原则：

- canonical 契约只保留“跨两个以上消费方复用”或“重算成本明显”的数据；
- 模型原始响应、逐帧候选和调试信息进入 artifact，不进入主对象；
- 搜索关键词、embedding、评分等可重建结果进入索引表，不反向污染事实层；
- `fusedText` 是证据的可读投影，不取代 ASR、OCR、帧和人物原始证据；
- 未被任何消费方读取的字段不得仅因为模型能够生成就加入 v1 schema。

以下字段移到拉片派生层：

- `nodeTypes`；
- `cameraMovement` 的解释性结论；
- `editIntent`；
- `emotionLabel` / `emotionIntensity`；
- `narrativeFunction`；
- `isHighlight`；
- `methodologyTags`；
- `structure`、`pacing`、`editingStyle`、`composition`、`takeaways`；
- `methodologyAudit`、`danmaku`。

以下字段移到剪辑派生层：

- `usageTags`；
- `qualityScore`；
- 是否值得保留；
- Candidate Window；
- 有用内容保留率；
- EditPlan 选择原因和剪辑意图。

### 5.3 时间单位

- 理解层沿用现有秒字段以减少迁移面，但所有边界必须来自同一代理时间轴。
- 进入 `EditPlan` 时统一转换为整数微秒。
- 不允许 LLM 产生未绑定真实 Shot/Event 的自由时间码。

## 6. 技术架构

### 6.1 新的执行关系

```text
ensureVideoUnderstanding(videoId, requestedLevel)
  ├── 校验 source fingerprint / pipeline version
  ├── 缺 media/shots      → 运行 Level 0
  ├── 缺 transcript/desc/persons → 增量运行 Level 1
  ├── 缺 events/speakers  → 增量运行 Level 2
  └── 返回 canonical VideoUnderstanding

runAnalysis(videoId)
  └── ensure semantic
      └── 从事实层生成 AnalysisNode / AnalysisReport

generateEditPlan(videoIds)
  └── ensure editing
      └── Candidate → Curator → Planner → Validator → Critic
```

每个能力单独声明：

- 输入依赖；
- cache key；
- 输出 artifact；
- 模型与版本；
- 可否降级；
- 是否阻断请求等级完成。

### 6.2 Level 0：镜头索引算法

1. `ffprobe` 获取时长、分辨率、编码、fps、位深和音轨。
2. 必要时复用现有 `ensureAnalysisProxyForSource` 生成分析代理。
3. 使用 ffmpeg `select='gt(scene,T)',showinfo` 获取候选切点。
4. 对切点执行确定性后处理：
   - 合并过短区间；
   - 丢弃非法或越界切点；
   - 保证从 0 到视频结束连续覆盖；
   - 切点不足时仅标记 `fallback_partition`，不得伪称真实剪辑切点。
5. 每个 Shot 抽取中点缩略图。

初期沿用密度阈值 `0.18 / 0.30 / 0.45`，但底座默认固定标准阈值，业务的“分析密度”不再改变物理 Shot 事实。阈值调整需要在固定镜头边界集上评估，而不是由拉片 preset 隐式改变。

### 6.3 Level 1：字幕

字幕和画面理解并行运行：

```text
audio → 16 kHz mono PCM → Whisper → transcript segments
video → shots → representative frames → shot description
```

字幕规则：

- 优先复用现有 `transcript.json` 和内容寻址缓存；
- 保留 segment 时间；
- 词级时间只有通过覆盖率和合法性校验才标记 `word_timing` 完成；
- 字幕按时间 overlap 挂到 Shot，不复制成多个互相独立的真相；
- 无音轨、模型不可用或识别失败时记录 limitation，不阻断画面理解。

### 6.4 Level 1：镜头描述

默认路径改为直接融合代表帧和字幕，不再强制执行“逐帧初筛 → caption → shot-merger”两层推理。

每个 Shot 选择最多三帧：

- 短 Shot：中点一帧；
- 中等 Shot：靠前和靠后两帧；
- 长 Shot：靠前、中间、靠后三帧；
- 使用 dHash 避免三帧高度重复；
- 不跨 Shot 借帧。

批量描述请求：

- 每批 4～8 个 Shot，根据上下文和总图片数动态调整；
- 输入 Shot ID、时间、代表帧和重叠字幕；
- 输出仅允许 `shotId + description + confidence`；
- 描述只陈述画面、动作和对白共同支持的事实；
- JSON Schema 约束，不接受额外时间码；
- 失败时保留缩略图和字幕，`description` 可为空，不用占位幻觉补齐。

本地逐帧 prefilter 保留为可选优化：

- 超长视频、候选帧过多时用于选择代表帧；
- 用户选择离线模式时作为低成本描述来源；
- 不再是所有 `semantic` 请求的必经阶段。

### 6.5 Level 1：人物聚类

复用现有 YuNet、SFace、FaceTracker、PersonClusterer 和 repository：

1. 先在 Shot 代表帧上运行 YuNet。
2. 若全片无有效人脸，直接完成 `persons` 能力并返回空人物集合。
3. 仅对检测到人脸的 Shot 增加低频采样。
4. 使用 SFace 生成通过质量门槛的 128 维归一化向量。
5. Shot 内使用 IoU、中心位移和时间间隔建立轨迹。
6. 跨 Shot 只用同模型 embedding 做保守关联。
7. 先产出视频内匿名人物 A/B/C；跨素材匹配可以后台继续。

继续遵守现有原则：错误自动合并数优先保持为 0，允许保守拆分；人工确认、合并和拆分优先于自动结果。

### 6.6 Level 2：事件与说话人

#### Event Segment

Shot 是物理剪辑边界，但长 Shot 可能包含多个动作。仅在以下条件触发事件细分：

- Shot 长于配置阈值；
- 字幕存在多个明显语义段；
- 代表帧差异明显；
- 自动剪辑请求需要 Shot 内裁切。

事件候选边界来源：

- 字幕停顿、标点和说话人变化；
- Shot 内补充采样的视觉变化；
- 音频静音或能量变化；
- 模型只在候选边界间选择，不自由生成时间码。

每个 Event 只保存事实摘要、起止时间和来源证据。`hook`、`reaction`、`ending` 等叙事角色不属于事实层。

#### Speaker

- 复用 Sherpa-ONNX 的 pyannote segmentation + ERes2Net；
- 未知人数保持保守聚类；
- 字幕按覆盖率和主导比例写 `speakerId`；
- `speakerId → personId` 仍需可靠口型活动、人工确认或其他显式证据；
- 说话人不可用不阻断 `editing`，但必须降低对应证据质量等级。

### 6.7 可选 OCR 与画面文字

画面文字对教程、演示录屏、采访字幕、商品信息和标题卡片很重要，但不应无条件给每一帧跑 OCR。

第一阶段采用两级策略：

1. VLM 描述镜头时同步返回显著画面文字，作为低成本 `onscreen_text` 候选；
2. 满足以下任一条件时，再调用独立 OCR：
   - VLM 判断为录屏、幻灯片、标题卡或文字密集画面；
   - 相邻代表帧中文字变化明显；
   - 用户请求“画面文字可检索”或业务明确依赖准确文本；
   - VLM 与 ASR 对关键专有名词存在冲突。

OCR 候选实现可评估 PaddleOCR 等方案，但首个版本不承诺引入新的 Python sidecar。是否落地必须同时评估中文识别、Windows 打包体积、CPU 延迟和许可证。

OCR 后处理规则：

- 相邻帧相同文本按编辑距离和空间重叠去重，合并成时间段；
- 原始识别文本不被 LLM 改写，修正结果写入单独的 normalized 字段；
- 同一文本若来自视频内嵌字幕和 ASR，不重复进入搜索文档；
- 每条文字保留时间范围、位置、置信度和证据引用。

### 6.8 多模态时间对齐与高质量文本理解

最终底层产物不只是若干零散字段，而是每个 Shot 一段可直接被人阅读、也可被机器检索的 `fusedText`。它由确定性对齐器生成输入，再由规则或轻量模型完成归一化：

```text
Shot 时间范围
  ├── 代表帧与 VLM 画面事实
  ├── overlap 的 ASR 字幕
  ├── overlap 的 OCR 文字
  ├── 人物聚类与出现证据
  └── 可选音频 / Event 事实
          ↓
    evidence-preserving fusion
          ↓
    “谁在什么环境做什么、说了什么、画面写了什么”
```

对齐规则必须先于 LLM：

- 所有模态统一使用秒制、左闭右开区间 `[startSec, endSec)`；
- Transcript、OCR、人物轨迹按 overlap 挂接到 Shot；
- 跨 Shot 的证据只存一次，通过 ID 引用，不复制成多个真相；
- 视觉与声音冲突时并列保留，不让模型静默覆盖原证据；
- `fusedText` 的每个关键结论必须能回指一个或多个 evidence ID；
- 低置信度信息使用“可能”“画面疑似”等不确定表达，不能提升为事实。

建议的可读文本格式：

```text
00:12.400–00:18.920｜人物 A 在厨房切番茄，随后把食材放入锅中。
对白：“今天先把番茄炒软。”
画面文字：“番茄牛腩 第一步”
```

素材搜索、拉片和自动剪辑默认消费这层文本；需要精确定位时再跟随 evidence ID 回到字幕、帧或人物轨迹。

### 6.9 长视频分层理解

附件中的“镜头 → 片段 → 全片”分层摘要适合 ClipIQ，但要把分层对象固定下来：

1. **Shot**：物理镜头和最小检索单元；
2. **Chapter**：若干连续 Shot 的主题段落，可重算，不作为物理剪辑事实；
3. **Video**：只基于 Chapter 摘要生成全片概述，不重新上传或扫描所有原始帧。

Chapter 边界由字幕主题变化、时间间隔、镜头视觉相似度和场景连续性共同产生。默认导入只需完成 Shot；Chapter 和全片摘要在用户打开详情、搜索需要或请求拉片时异步补全。

对长视频采用检索优先：先根据查询召回相关 Shot / Chapter，再把少量证据交给模型回答。禁止为了回答一个局部问题重新进行全视频端到端推理。

### 6.10 动态路由与模型选择

运行前根据媒体事实和低成本探测选择能力，不让所有视频走相同路径：

| 视频特征 | 默认执行 | 按需增强 |
| --- | --- | --- |
| 对话 / 采访为主 | Shot + ASR + 少量 VLM | speaker、word timing |
| 无音轨风景 / B-roll | Shot + VLM | 人物、细粒度 Event |
| 录屏 / PPT / 标题卡 | Shot + ASR + OCR | 更多关键帧、Chapter |
| 长镜头教学 / 播客 | ASR 语义分段 + 稀疏画面采样 | Event Segment、speaker |
| 快剪 / 高运动画面 | 更密镜头检测 + 自适应关键帧 | 人物轨迹 |
| 超长视频 | Level 0 先可用，后台逐级补全 | 检索命中的局部深理解 |

代表帧也从固定数量升级为预算内自适应选择：默认 1～3 帧；只有长 Shot、画面变化大或 OCR 变化明显时增加到 3～8 帧。视觉差异、字幕边界和人脸出现变化共同决定采样点。

模型选型按以下顺序评估，而不是只比较榜单分数：

1. ClipIQ 固定基准集上的 groundedness 和时间对齐质量；
2. 首次可用时间、单 Shot P95 和整片 RTF；
3. 本地运行内存、安装体积和 Windows 支持；
4. 商用许可证、隐私边界和离线可用性；
5. 是否支持结构化输出、批量请求、版本固定和稳定缓存。

PySceneDetect、WhisperX、FunASR、PaddleOCR、CLIP、InsightFace、动作识别模型以及新的端到端视频模型都列为 benchmark / spike 候选，不直接成为实施承诺。只有在同一基准集上显著优于当前栈，且工程成本可接受时才替换。

## 7. 存储、缓存与 repository

### 7.1 数据库建议

新增薄的 canonical 记录：

```text
video_understandings
  id                    PK
  video_id              FK
  schema_version        INT
  pipeline_version      TEXT
  source_fingerprint    JSON
  status                TEXT
  requested_level       TEXT
  completed_capabilities JSON
  summary               TEXT nullable
  language              TEXT nullable
  manifest_path         TEXT
  duration_ms           INT nullable
  error_message         TEXT nullable
  created_at            INT
  updated_at            INT
```

现有 `shots`、`people`、`person_appearances`、`speaker_tracks` 继续存结构化证据。`shots` 渐进增加：

- `understanding_id`；
- `boundary_source`；
- `description_confidence`；
- `evidence` JSON 或 artifact 引用。

不要把所有帧、字幕词和模型原始响应塞进 SQLite 大 JSON。大型证据写 artifact，数据库保存可查询字段和路径。

### 7.2 磁盘布局

```text
videos/<videoId>/understandings/<understandingId>/
├── manifest.json
├── media-inspection.json
├── shot-boundaries.json
├── transcript.json
├── onscreen-text.json
├── shot-descriptions.json
├── fused-text.json
├── chapters.json
├── keyframes/
├── events.json
├── speakers.json
├── timings.json
└── model-usage.json
```

人物 canonical 数据仍进 repository；必要的帧图像可引用 understanding keyframes，不重复复制。

### 7.3 缓存键

每个能力使用独立 cache key：

```text
source fingerprint
+ analysis proxy spec/version
+ capability name/version
+ model ID/version
+ prompt/schema version
+ relevant options
```

改变拉片 focus、方法论或报告 prompt 不应让镜头边界、字幕和人物缓存失效。

### 7.4 数据写入铁律

- partial JSON 写入必须 merge，不得整列覆盖其他能力结果；
- 读取 understanding 不得触发写回；
- `replaceForVideo` 必须保留用户收藏、人工人物关系和其他人工锁定字段；
- touching `shots` 或新表时进入 repository 层，并按项目约定使用 Drizzle 作为渐进接缝；
- schema 与对象映射只保留一份，不在 handler 中重复手列字段。

## 8. IPC 与任务模型

建议新增语义 IPC：

```ts
ensureVideoUnderstanding(input: {
  videoId: string;
  level: UnderstandingLevel;
  forceCapabilities?: UnderstandingCapability[];
}): Promise<VideoUnderstanding>;

getVideoUnderstanding(videoId: string): Promise<VideoUnderstanding | null>;

listVideoUnderstandingStatus(videoIds?: string[]): Promise<Array<{
  videoId: string;
  status: VideoUnderstanding["status"];
  completedCapabilities: UnderstandingCapability[];
}>>;

onUnderstandingProgress(callback: (event: {
  videoId: string;
  understandingId: string;
  capability: UnderstandingCapability;
  progress: number;
  message?: string;
  fromCache?: boolean;
}) => void): () => void;
```

实现时只修改 `electron/preload.cjs` 顶部 `CHANNELS` manifest，不手写 preload 方法，并补 `test/contract.test.ts`。

任务调度原则：

- 按 `videoId + capability + sourceFingerprint` 去重；
- 高等级请求复用低等级正在运行的子任务；
- 取消调用方不自动删除已完成的低等级产物；
- 每个 capability 独立记录失败和重试；
- 本地 llama/whisper 单例约束由现有 manager 处理；
- UI 可在 `semantic` 已完成时开始工作，不必等待后台 enrichment。

## 9. 消费方改造

### 9.1 素材库

从：

```ts
ensureVideoAnalyzed(video, { pipelineId: "builtin-pipeline" })
```

改为：

```ts
ensureVideoUnderstanding(video.id, { level: "semantic" })
```

素材卡和 Shot 详情直接读取 canonical Shot。未完成时先展示 Level 0 时间轴，随后增量补充描述、字幕和人物。

### 9.2 自动粗剪

导入目录后并发确保 `editing`，不再要求每条素材生成完整 `AnalysisReport`。

Candidate Builder 输入改为：

```text
canonical Shot
+ Event Segment
+ Transcript / Speaker
+ PersonAppearance
+ 技术质量 enrichment
```

有用内容裁判、Planner、Compiler、Validator、Critic 和 Renderer 保持为剪辑专用层。它们不写回事实描述，不改变 canonical Shot 边界。

### 9.3 完整拉片

`builtin-pipeline` 演进为派生分析：

```text
ensure semantic
  → Analysis prompt consumes VideoUnderstanding
  → AnalysisNode / AnalysisReport
```

移除其中重复的媒体探测、抽帧、转写和人物识别。类型识别、情绪、叙事、剪辑意图、方法论和弹幕仍属于该派生管线。

### 9.4 搜索

搜索文档由事实层确定性生成：

```text
视频标题
+ Shot 时间范围和描述
+ 字幕
+ 画面文字
+ 人物 ID/人工名称
+ Event 摘要
+ Chapter 摘要
```

检索分两步演进：

1. **第一阶段：SQLite FTS5**。索引视频、Chapter、Shot 三种文档，用字段权重区分标题、融合描述、字幕和 OCR；
2. **第二阶段：混合检索**。在有真实语义召回缺口时增加本地 embedding 和向量索引，并与 FTS、时间、人物、时长等过滤条件融合排序。

独立向量数据库不是桌面端前置依赖。只有团队版或服务端规模证明 SQLite / 本地索引无法满足时再评估外部服务。

文本索引和 embedding 是可重建派生产物，不写回 Shot description。搜索结果必须携带 `videoId + shotId/chapterId + time range + evidenceIds`，可直接跳转、查看证据和加入剪辑候选。

## 10. 性能与质量指标

### 10.1 性能 SLO

以下为首轮目标，需要固定 Windows 原生基准机和数据集验证；统计不含首次模型下载时间。

| 等级 | P50 RTF | P95 RTF | 用户可见目标 |
| --- | ---: | ---: | --- |
| `index` | ≤ 0.15 | ≤ 0.35 | 快速出现镜头时间轴 |
| `semantic` 总计 | ≤ 0.50 | ≤ 1.00 | 默认不慢于视频时长 |
| `editing` 增量 | ≤ 0.35 | ≤ 0.75 | 只补事件/说话人等缺失能力 |

额外预算：

- 分别统计“首次可浏览”“首次可搜索”“目标等级完成”，不能只记录整条任务完成时间；
- `semantic` 不调用主拉片 complex-vision audit；
- `semantic` 不调用方法论、弹幕和标题生成；
- Shot 描述按批调用，禁止默认逐帧 LLM 全扫；
- OCR、speaker、word timing、Chapter 不满足路由条件时耗时必须为 0；
- 已缓存视频 P50 返回时间 ≤ 500 ms；
- 任一 capability 的失败不能让已完成事实不可读。

### 10.2 质量指标

#### Shot 边界

- 在固定人工标注集上记录 precision、recall、F1；
- 切点容差建议先用 ±250 ms；
- `fallback_partition` 与真实 `scene_cut` 分开统计；
- 时间轴必须连续、无重叠、无越界。

#### 镜头描述

- 事实幻觉率；
- 主体、动作、场景覆盖率；
- 字幕与画面冲突率；
- 人工评分中“可用于搜索”的比例；
- 描述必须能回溯代表帧和字幕。

#### 字幕

- 中文 CER / 英文 WER；
- segment 时间合法率；
- 词级覆盖率；
- 无音轨和失败降级正确率。

#### OCR 与多模态融合

- OCR 中文字符准确率、文本块召回率和跨帧去重准确率；
- ASR、OCR、视觉描述冲突被显式保留的比例；
- `fusedText` 关键事实 evidence 覆盖率目标 100%；
- 无证据新增的人物、动作、地点和文字计为 groundedness 错误；
- 人工评分中“一眼能理解该镜头”的比例。

#### 人物

- 错误自动合并数必须为 0；
- 视频内轨迹误切换率；
- 同人物召回率单独报告；
- 每个 appearance 可回溯 Shot、时间和代表帧。

#### 自动剪辑

- Candidate 引用合法率 100%；
- `SOURCE_OUTSIDE_SHOT` 为 0；
- 有用内容保留率；
- Event 级候选覆盖率；
- 与旧完整分析输入相比，粗剪人工偏好不显著下降。

#### 搜索

- 固定查询集上的 Recall@K、MRR 或 nDCG；
- 人物、对白、画面文字、动作、场景五类查询分别统计；
- 结果时间定位正确率和点击后可解释率；
- FTS5 基线未证明不足前，不以“已经生成 embedding”作为完成标准。

### 10.3 可观测性与成本账本

每次理解任务记录：

- capability 的排队、运行、缓存读取、重试和降级耗时；
- 输入视频秒数、代理规格、抽取帧数、音频秒数；
- 模型 ID、版本、调用次数、输入图片数、token 和估算费用；
- 首次可浏览、首次可搜索、目标等级完成三个时间点；
- limitation、fallback 原因和人工纠错结果。

产品评审采用“质量增益 / 每分钟视频新增耗时 / 每分钟视频新增成本”共同判断是否把某能力加入默认路径。

## 11. 完整迭代路径

### M0：测量与冻结基线

目标：先证明瓶颈和质量基线，避免只凭感觉删阶段。

工作项：

- 固定短、中、长、4K、口播、Vlog、多人对话、无音轨、录屏/PPT 和快剪数据集；
- 记录每阶段耗时、调用次数、token、帧数、模型和缓存命中；
- 补充 RTF、首次可用时间、描述质量和人物质量报表；
- 保存当前 `builtin-pipeline` 结果作为对照集；
- 给素材库和自动粗剪记录其真正消费的字段。
- 对现有分析产物做字段审计：读取方、生成耗时、存储占用、可否重算、是否属于事实层；
- 为候选算法和模型建立统一 benchmark harness，禁止用不同样本横向比较。

退出标准：

- 每个昂贵阶段都有可比较的时间和质量指标；
- 明确哪些字段没有被任何消费者使用；
- 固定回归集可重复运行。

### M1：领域契约与 repository

目标：建立 canonical understanding，不改变现有用户流程。

工作项：

- 定义 `VideoUnderstanding`、capability 和 level；
- 新建 `video_understandings` schema/repository；
- 为 `shots` 增加 provenance 与 understanding 关联；
- 定义 artifact manifest 和 cache key；
- 新增只读查询与内部服务 API；
- 为旧分析结果提供 `legacy_analysis` 适配器。

退出标准：

- 能从现有 `Analysis + ShotContext` 生成一个兼容 understanding；
- 冷读不产生数据库写回；
- partial capability 更新不会覆盖其他结果；
- repository 单测覆盖创建、merge、失败和版本切换。

### M2：Level 0/1 影子管线

目标：实现轻量底座，但暂不替换生产入口。

工作项：

- 抽出媒体探测、代理、镜头检测和代表帧模块；
- 抽出字幕 capability；
- 新建代表帧 + 字幕直达 Shot 描述器；
- 实现 ASR / OCR / 视觉 / 人物统一时间对齐器和 evidence ID；
- 生成每个 Shot 的 `fusedText`，先规则融合，再评估轻量模型润色；
- 实现 OCR 条件路由，未触发时不加载 OCR 运行时；
- 接入条件人物检测和视频内聚类；
- 与完整分析并行影子运行并比较结果；
- 记录新旧 Shot 数、边界、描述和耗时差异。

退出标准：

- `semantic` P50/P95 达到阶段目标或给出可解释差距；
- 新旧 Shot 边界差异完成抽样审核；
- 描述事实幻觉率不高于旧 `shot-merger`；
- `fusedText` 关键事实证据覆盖率达到 100%；
- 录屏/PPT 子集的画面文字可检索，普通视频 OCR 调用率受到预算约束；
- 人物错误合并为 0；
- 影子失败不影响现有分析。

### M3：素材库切换

目标：素材导入不再触发完整拉片。

工作项：

- 素材列表和单文件导入改为确保 `semantic`；
- UI 展示分层进度和 partial 结果；
- Shot 详情直接读取 canonical Shot；
- 批量分析改名为“理解素材”或等价产品动作；
- 完整拉片改为独立显式动作；
- 通过 feature flag 灰度。

退出标准：

- 新素材无需 `AnalysisReport` 即可浏览和搜索；
- 缓存命中不重复调用模型；
- 用户收藏 Shot 和人工人物关系在重跑后保留；
- 失败素材能显示明确缺失能力，不被错误标记为完整完成。

### M4：Editing enrichment 与自动粗剪切换

目标：自动粗剪消费事实底座，不再批量跑完整 `builtin-pipeline`。

工作项：

- 实现按需 Event Segment；
- 说话人 capability 接入 level 调度；
- Candidate Builder 直接读取 understanding 证据；
- `runAutoRoughCutWorkflow` 改为确保 `editing`；
- 保留有用内容裁判、Planner、Compiler、Validator、Critic；
- 新旧输入并行生成多个方案做盲评。

退出标准：

- 自动粗剪分析阶段耗时显著下降；
- Candidate 合法率 100%；
- 粗剪质量盲评不劣于旧流程的预设门槛；
- 长 Shot 可通过 Event Segment 做内部裁切；
- 无 word timing / speaker 时有清晰降级路径。

### M5：完整拉片改为派生分析

目标：`builtin-pipeline` 只做业务解释，不重做事实提取。

工作项：

- 主分析 prompt 改为消费 canonical Shot、字幕、人物和代表帧；
- 删除主分析内重复 prefilter/shot-merger/transcript/person 编排；
- 类型识别、全局结构、情绪、剪辑意图和方法论留在分析层；
- `AnalysisNode` 明确引用 `shotId/eventId`；
- Analysis 与 Understanding 分开版本和失效。

退出标准：

- 改拉片 prompt 不会让基础 Shot 缓存失效；
- 重跑方法论不重做 Whisper、人脸或镜头检测；
- 新旧报告回归达到产品接受标准；
- Analysis 失败不影响素材库继续使用事实层。

### M6：统一搜索与清理旧路径

目标：完成底座价值闭环并减少重复模型。

工作项：

- 建 Video/Chapter/Shot/Event 搜索文档，先接入 SQLite FTS5；
- 在 FTS 基线证明语义召回不足后，再以 feature flag 接入本地 embedding 混合检索；
- 增加 Chapter 分组和按需全片摘要，不阻塞素材首次可搜索；
- 搜索结果支持跳转、收藏和加入剪辑；
- 统计消费者迁移完成度；
- 停止新数据写入重复 `report.shotContexts`，保留兼容读取；
- 评估并废弃轻量 `shots:analyze` 或改为 Level 0 内部实现；
- 更新产品与架构文档。

退出标准：

- 素材库、搜索、粗剪、拉片全部读取 canonical understanding；
- 新数据不再依赖 `Analysis → Shot` 才可用；
- 旧结果仍可读取或按需升级；
- 重复字段和 IPC 有明确废弃版本；
- 固定查询集上搜索指标不低于旧路径，且结果均可回到证据时间范围。

## 12. 测试与验证策略

### 12.1 单元测试

- Shot 时间轴连续性、切点后处理和 fallback 标记；
- 字幕 overlap 与 word timing 覆盖率；
- OCR 跨帧去重、字幕去重和时间对齐；
- 多模态冲突保留、evidence 引用完整性和 `fusedText` groundedness；
- 代表帧采样和 dHash 去重；
- capability cache key 和增量 merge；
- legacy adapter；
- 人物聚类和人工锁定保护；
- Event 候选边界不能越过 Shot。
- Chapter 必须由连续 Shot 构成且完整覆盖其声明范围。

### 12.2 契约测试

- preload CHANNELS、main handler、TS 类型三层一致；
- schema version 和 artifact manifest 校验；
- IPC 取消、恢复、重复请求和缓存命中；
- 不同 level 请求的去重与升级。

### 12.3 集成测试

- 本地视频、URL 视频、纯音频、无音轨、录屏/PPT、4K/10-bit；
- 镜头密集、长连续镜头、渐变、闪光和快速运动；
- 单人、多人、无人脸、遮挡、侧脸；
- Whisper/视觉模型/人物模型分别不可用；
- Electron 重启后的恢复和 sidecar 接管。

### 12.4 产品验证

- 新旧镜头描述盲评；
- 搜索任务成功率；
- 自动粗剪方案偏好测试；
- 从导入到首个可用 Shot 的等待时间；
- 用户是否仍需要手工重新分析才能剪辑。

### 12.5 必跑命令

实现阶段至少执行：

```bash
npm run lint
npm test
npm run build
```

涉及 Electron main/preload 时需完整重启 `npm run electron:dev`。涉及 UI 时按仓库约定做 CDP 截图验证。

## 13. 兼容、迁移与回滚

### 13.1 历史数据

- 已有 `builtin-pipeline` 完成结果通过 adapter 暴露为 `legacy_analysis` understanding；
- 优先复用现有 `shots`、`transcript.json`、人物和说话人数据；
- 不为所有历史视频自动重跑；用户访问或业务请求时按需升级；
- adapter 生成结果必须标明缺失 capability 和证据来源。

### 13.2 双读双写阶段

- M2：新底座影子写，消费者仍读旧数据；
- M3/M4：消费者优先读新数据，缺失时回退旧 adapter；
- M5：完整拉片只写 Analysis 派生结果，事实写入底座；
- M6：停止重复写入后保留至少一个兼容读取周期。

### 13.3 Feature flags

建议：

```text
understanding.shadow.enabled
understanding.library.enabled
understanding.editing.enabled
understanding.analysisInput.enabled
understanding.search.enabled
understanding.ocr.enabled
understanding.chapters.enabled
```

每次切换都能按消费者回退，不以数据库 destructive migration 作为回滚手段。

## 14. 风险与缓解

| 风险 | 影响 | 缓解 |
| --- | --- | --- |
| Shot 切点不是语义事件边界 | 长镜头剪辑粗糙 | Level 2 Event Segment |
| 直接批量视觉描述丢失细节 | 搜索召回下降 | 代表帧策略、字幕融合、盲评和按需精化 |
| 去掉默认逐帧初筛导致关键瞬间漏检 | 描述不完整 | 长 Shot/高变化 Shot 条件追加采样 |
| 人物聚类增加默认耗时 | 入库变慢 | 代表帧预检，无脸即跳过，后台跨视频匹配 |
| 新旧 Shot ID 不稳定 | 收藏和 EditPlan 失效 | 稳定边界 ID、版本引用、保留人工字段 |
| 多 capability 并发争抢本地模型 | 延迟抖动 | 统一 task scheduler 和 llama/whisper 单例调度 |
| partial 更新覆盖其他结果 | 数据丢失 | repository merge、事务和回归测试 |
| 基础事实仍混入 LLM 解释 | 下游耦合复发 | 字段边界评审和 evidence provenance |
| 历史数据无法完整升级 | 双套读取长期存在 | adapter 指标、按需升级和明确废弃门槛 |
| OCR 默认全量运行 | 普通视频被无价值阶段拖慢 | 文字密度探测、条件路由和调用率预算 |
| 融合文本掩盖模态冲突 | 搜索与剪辑基于错误事实 | 原始证据不可变、冲突并列、evidence ID 强校验 |
| 直接引入外部向量数据库 | 桌面部署复杂、离线失效 | FTS5 基线、本地可替换索引、服务端另行决策 |
| 远程模型处理用户视频 | 隐私和合规风险 | 明示 provider、最小化上传帧、保留本地路线和调用日志 |

## 15. 评审时需要确认的决策

进入实现前需要确认：

1. 素材库默认目标是否确定为 `semantic`，而不是 `index` 后后台补全。
2. 人物视频内聚类是否属于默认 `semantic`；本提案建议“属于，但条件执行”。
3. `editing` 是否默认包含 speaker diarization；本提案建议“需要对白证据时包含，否则按需”。
4. 新 canonical Shot 是否继续复用 `shots` 表；本提案建议复用并渐进升级，而不是再建一张平行 Shot 表。
5. `report.shotContexts` 的兼容保留周期。
6. 首轮固定基准数据集和粗剪盲评通过门槛。
7. OCR 是否纳入首版；本提案建议“保留契约和条件路由，独立 OCR 以 benchmark 结果决定”。
8. `fusedText` 是否允许模型润色；本提案建议“允许，但必须保留 raw evidence 且通过 groundedness 校验”。
9. 搜索首版是否接受 SQLite FTS5；本提案建议“接受，embedding 由召回评测决定”。
10. Chapter 是否阻塞 `semantic`；本提案建议“不阻塞，作为可异步补全 capability”。

## 16. Definition of Done

该项目完成不是“新增了一个 understanding API”，而是同时满足：

- 新素材无需完整拉片即可生成高质量镜头文本索引；
- 每个镜头可回答“几秒到几秒、发生了什么、说了什么、画面写了什么、出现了谁”，缺失项有明确 limitation；
- 素材库、搜索、自动粗剪和拉片引用同一 Shot、字幕和人物事实；
- 自动粗剪不再批量调用完整 `builtin-pipeline`；
- 完整拉片不再重复媒体探测、抽帧、转写和人物识别；
- `semantic` 默认性能达到约定 RTF；
- 人物错误自动合并保持为 0；
- 所有剪辑时间范围绑定真实 Shot/Event；
- 融合文本的关键事实可回指 ASR、OCR、代表帧或人物证据；
- OCR、说话人、词时间、Chapter 等非必要能力未触发时不产生额外模型成本；
- 基础事实与业务解释可以独立重跑、独立缓存和独立失败；
- 历史数据可继续读取，用户收藏和人工身份关系不丢失；
- 性能、质量、token、费用、fallback 和缓存命中均可观察；
- 搜索先达到可量化的 FTS 基线，再决定是否承担向量索引复杂度。
