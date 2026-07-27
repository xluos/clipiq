# ClipIQ 智能剪辑方法论与 Producer–Critic 闭环实施计划

> 状态：实施中（M0 基线与评测基础）
> 版本：v1.0
> 更新日期：2026-07-26
> 适用基线：`feature/ai-vlog-rough-cut`
> 关联文档：
> [`ai-vlog-rough-cut-plan.md`](./ai-vlog-rough-cut-plan.md)、
> [`vlog-evaluation-dataset.md`](./vlog-evaluation-dataset.md)、
> [`data-model-v3.md`](./data-model-v3.md)、
> [`editorial-m0-foundation-validation.md`](./editorial-m0-foundation-validation.md)

## 1. 最终目标

ClipIQ 的目标不是继续完善一个“按字幕和场景边界删减素材”的粗剪工具，而是成为一个
**基于真实素材证据、能够运用剪辑方法论、可以自行评价和多轮改进的 Vlog 生产系统**。

用户给出一组生活、旅行或工作素材以及创作目标后，系统应当能够：

1. 理解素材中的人物、事件、目标、阻碍、结果、情绪、环境和声音。
2. 判断素材是否具备悬念、反转、对比、回扣、递进、蒙太奇等叙事机会。
3. 生成 2～3 个具有明确叙事意图的方案，而不是只改变片段顺序。
4. 使用空镜、反应镜头、细节镜头、J-cut、L-cut、音乐和环境声执行方案。
5. 用与视频分析共用的剪辑知识和评分协议评价脚本与真实成片。
6. 由 Producer 根据结构化问题做局部修改，最多迭代 3 轮。
7. 保留每个决定的素材证据、方法论 Rule ID、修改历史和评分变化。
8. 用户确认后稳定导出 MP4、剪映草稿或 FCPXML。
9. 将用户的保留、删除、替换、调序和最终版本选择沉淀为个人偏好。

最终体验应从：

> “AI 帮我从字幕节点里删出一条短片”

升级为：

> “AI 理解这些素材能讲什么故事，给出有证据的叙事方案，剪出成片，自我复审并解释为什么这样剪。”

### 1.1 当前迭代目标校正（2026-07-27）

本阶段的产品交付目标明确为“用户选择素材目录后，系统自动给出可播放成片”，
不是“先让用户填写一份空白标注表”。正式用户流程必须自动完成：

1. 批量导入与完整分析，并从真实素材推导主题、事件顺序和叙事重点。
2. 根据去重后的独立有效内容自动决定目标片长，默认保留 80% 有效内容；不得使用固定
   60/90 秒作为 Auto 模式的硬上限。
3. 按素材主方向自动决定画幅，并按素材规模生成 2～3 个独立 EditPlan。
4. 脚本 Critic、最多三轮 Producer 修订、确定性 Judge 与回滚。
5. FFmpeg 代理渲染。
6. 在 Studio 提供可播放 MP4、素材去留理由、Critic 报告、轮次和分阶段耗时。

普通入口默认使用 Auto 模式，不展示也不采用剪辑目标、目标时长、画幅和方案数等手动入参；
用户主动切换到高级模式后才显示并使用这些覆盖值。人工只负责选择方案、看片和提出修改意见。
人工评审表只用于冻结里程碑的盲测与评测器校准，不作为普通用户生成成片的前置步骤；
少量人工结论也不得直接改写全局规则或模型权重。

三个真实目录承担不同验证职责：

| 目录 | 开发素材 | Holdout | 当前验证职责 |
|---|---:|---:|---|
| `C:\Users\13605\Videos\郭庄` | 29 | 0 | 小规模热缓存、Producer–Critic 回滚与快速回归 |
| `C:\Users\13605\Videos\午潮山` | 17 | 3（0078～0080） | 中规模冷缓存完整端到端验收 |
| `C:\Users\13605\Videos\大理` | 109 | 3（0183～0185） | 大规模预检、串行稳定性、阶段进度、持久化复用与中断续跑 |

日常迭代不要求每次都等待大理目录完成十小时级全冷运行。大理完整冷跑只在冻结里程碑执行；
普通迭代以“109 条可导入、Holdout 在媒体探测前隔离、完成项可复用、重启后从下一条继续、
输出不进入源目录”为退出条件。中规模午潮山负责证明从冷素材到两支可播放 MP4 的完整链路。

所有衍生视频均进入 ClipIQ 自己的应用目录：

- 分析代理与素材证据：`<userData>/videos/<videoId>/`
- 粗剪预览与评审产物：`<userData>/videos/_editing/`
- 最终 MP4 导出：`<userData>/videos/_exports/`
- 可清理的分段缓存：`<userData>/cache/editing/`

原始素材目录始终只读。系统不得通过“扫描时过滤自己生成的文件”来掩盖源目录污染。

## 2. 最终验收指标

所有阈值在 M0 基线测量结束后冻结。后续不能为了让版本通过而临时降低阈值；确需调整时，
必须修改评测版本并保留旧结果。

### 2.1 硬门禁

| 指标 | 最终目标 |
|---|---:|
| 不存在的 `videoId / shotId / candidateId` 引用 | 0 |
| 越界或负数时间范围 | 0 |
| 非设计性视频轨重叠或空洞 | 0 |
| 对白单词中间被切断 | 0 |
| 已选择的悬念没有兑现片段 | 0 |
| 没有素材证据却宣称存在反转 | 0 |
| 缺失媒体、代理渲染失败后仍允许导出 | 0 |
| 评测 Agent 修改程序计算的召回率或硬指标 | 0 |
| 通过支持矩阵的导出成功率 | ≥ 98% |

### 2.2 剪辑质量

| 指标 | 最终目标 |
|---|---:|
| 有用内容时长召回率 | ≥ 85% |
| 无效及重复内容浪费率 | ≤ 15% |
| 叙事技法建议有效率 | ≥ 85% |
| 空镜 / B-roll 语义相关准确率 | ≥ 85% |
| 已采用悬念的铺垫—兑现完整率 | 100% |
| Critic 重复评价总分平均差 | ≤ 5 分 |
| Holdout 盲测相对当前粗剪胜率 | ≥ 65% |
| 首版时间线最终保留率 | ≥ 65% |
| Agent 定稿时间线最终保留率 | ≥ 75% |
| 相比当前流程人工剪辑操作数下降 | ≥ 40% |
| 自动迭代轮次 | ≤ 3 |

### 2.3 产品可解释性

最终版本中的每个主要切点、叙事技法和音乐段落都必须能够回答：

- 使用了哪条方法论规则。
- 依据了哪些素材和时间范围。
- 该决定服务什么叙事目的。
- Critic 是否提出过问题。
- Producer 如何修改。
- 用户最终是否保留。

### 2.4 系统性能、资源与成本指标

视频处理不能使用“一条视频必须在固定分钟内完成”的一刀切指标。文件大小、时长、码率、
分辨率、帧率、编码格式、位深、存储介质和硬件解码能力都会显著改变耗时。ClipIQ 使用
**工作量指纹 + 本机校准 + 归一化性能**作为正式口径。

#### 2.4.1 工作量指纹

每次分析、代理渲染和导出都记录：

```ts
type MediaWorkloadFingerprint = {
  sourceCount: number;
  totalDurationSec: number;
  totalBytes: number;
  averageBitrateMbps: number;
  peakSourceBitrateMbps?: number;
  width: number;
  height: number;
  fps: number;
  codec: string;
  bitDepth?: number;
  hasAudio: boolean;
  audioChannels?: number;
  storageClass: "local_ssd" | "local_hdd" | "external" | "network" | "unknown";
  sampledFrameCount: number;
  shotCount: number;
  analysisMode: "quick" | "standard" | "detailed";
};

type HardwarePerformanceProfile = {
  cpuModel: string;
  logicalCores: number;
  totalRamBytes: number;
  gpuModel?: string;
  vramBytes?: number;
  hardwareDecode: string[];
  hardwareEncode: string[];
  diskReadMBps?: number;
  decodeMPixelsPerSec?: Record<string, number>;
  encodeMPixelsPerSec?: Record<string, number>;
  llmPrefillTokensPerSec?: number;
  llmDecodeTokensPerSec?: number;
};
```

素材复杂度使用两个维度表达，不能只看文件大小：

| 档位 | 解码复杂度 | I/O 复杂度 |
|---|---|---|
| D1 / I1 | ≤1080p30、AVC/HEVC 8-bit | ≤20 Mbps 且项目总输入 ≤4 GB |
| D2 / I2 | 1080p60 或 4K30、AVC/HEVC | 20～80 Mbps 或 4～20 GB |
| D3 / I3 | 4K60、HEVC 10-bit、高帧率素材 | 80～200 Mbps 或 20～60 GB |
| DX / IX | 8K、AV1 高码率、RAW、超出以上范围 | >200 Mbps、>60 GB 或网络盘 |

DX/IX 不是拒绝处理，而是进入“尽力处理”模式：先做空间和性能预估，允许自动生成分析代理，
不承诺固定完成时间。

#### 2.4.2 归一化指标

不同阶段使用不同指标：

| 阶段 | 正式性能指标 | 计算方式 |
|---|---|---|
| FFprobe / 素材读取 | I/O 吞吐 | `读取或扫描 MB ÷ I/O 秒数` |
| 场景检测 / 全量解码 | 扫描实时系数 | `阶段耗时 ÷ 素材总时长` |
| 抽帧 / 视觉预处理 | 单样本成本 | `阶段耗时 ÷ 实际处理帧数` |
| 代理生成 / 最终渲染 | 渲染实时系数 | `渲染耗时 ÷ 输出时长` |
| LLM 分析 | Token 吞吐 | `输入/输出 Token ÷ 模型阶段耗时` |
| Producer / Critic | 单轮延迟与成本 | 每轮 wall time、Token、远程费用 |
| 全流程 | 预测偏差 | `实际耗时 ÷ 任务开始前预测耗时` |

需要同时报告原始秒数和归一化结果。例如“4K HEVC 10-bit 分析耗时 18 分钟”本身没有
比较意义，报告必须同时包含输入 14 分钟、52 GB、平均码率、机器档位和扫描实时系数。

#### 2.4.3 本机校准与性能门禁

首次使用视频能力、硬件或 sidecar 版本变化后，对 20～30 秒代表性片段执行一次只读校准：

- 顺序读取速度。
- AVC/HEVC 8-bit/10-bit 软件与硬件解码速度。
- 720p/1080p 代理编码速度。
- 当前本地模型的 prefill 与 decode tok/s。

初始预测使用可解释的分阶段公式，不把文件大小和视频时长重复相加：

```text
ioSec       = totalBytes / calibratedDiskBytesPerSec
decodeSec   = totalDecodedMegaPixels / calibratedDecodeMegaPixelsPerSec(codec, bitDepth)
scanSec     = max(ioSec, decodeSec) × stageOverheadFactor
sampleSec   = sampledFrameCount × calibratedSecondsPerSample
encodeSec   = outputMegaPixels / calibratedEncodeMegaPixelsPerSec(codec)
localLlmSec = promptTokens / prefillTokPerSec + outputTokens / decodeTokPerSec
```

`totalDecodedMegaPixels` 由时长、分辨率和帧率计算；码率和文件大小影响 I/O 估算；codec、
bit depth 和硬件解码能力影响解码估算。任务实际完成后使用历史观测更新
`stageOverheadFactor`，但不修改已冻结的原始性能报告。

正式性能门禁：

| 指标 | 目标 |
|---|---:|
| 同素材、同硬件、同质量下阶段耗时 P50 回归 | 不超过冻结基线 10% |
| 同素材、同硬件、同质量下阶段耗时 P95 回归 | 不超过冻结基线 20% |
| 实际耗时相对本机预测值 P50 | ≤ 1.2 倍 |
| 实际耗时相对本机预测值 P90 | ≤ 1.5 倍 |
| 任务运行 10% 或 30 秒后的 ETA 中位误差 | ≤ 20% |
| 任务运行 10% 或 30 秒后的 ETA P90 误差 | ≤ 40% |
| 长任务进度事件最大静默时间 | ≤ 2 秒 |
| 用户点击取消后的 UI 确认 | ≤ 1 秒 |
| 用户点击取消后的子进程停止 | ≤ 10 秒 |
| 导入本地文件后进入任务队列 | ≤ 1 秒，不等待完整分析 |

性能回归门禁只比较相同输出质量、相同缓存状态和相同工作量。提升画质、增加新评价阶段等
有意增加工作量的变更，必须分别报告“新增成本”和原有阶段是否回归，不能用总耗时掩盖。

#### 2.4.4 内存、显存与并发

- Electron main + renderer + FFmpeg 工作集（不含模型权重）在 D1～D3 支持范围内目标不超过
  系统内存的 25%，且默认硬上限为 4 GB；超过时自动减少帧批次或并发。
- 包含本地模型的总预测内存不得超过可用 RAM 的 80%。
- 单个本地模型预测显存不得超过可用 VRAM 的 85%；不满足时降级 CPU、量化档或远程模型。
- 文件大小增长不能导致主进程把完整媒体载入内存；内存应由帧批次、代理分辨率和模型决定。
- 默认并发由硬件 fit 结果决定，不设固定“同时跑 N 条视频”。同一 GPU sidecar 继续保持单模型约束。
- 发生内存压力时优先排队，不能靠系统 OOM 或 FFmpeg 被操作系统杀死来限流。

最终门禁：

| 指标 | 目标 |
|---|---:|
| 支持档 D1～D3 因 OOM 失败 | 0 |
| 同素材同模型峰值 RSS 回归 | ≤ 15% |
| 内存压力降并发后任务可继续 | 100% |
| Renderer 长时间查看时间线的持续内存增长 | 30 分钟内 ≤ 10% |

#### 2.4.5 磁盘、缓存与大文件

- 任务开始前计算输入、代理、抽帧、预览、最终文件和临时文件的预计空间。
- 可用空间必须满足 `预计新增空间 × 1.5 + 5 GB`，否则不启动高写入阶段。
- 单个分析项目的抽帧和中间 JSON 目标不超过 `max(512 MB, 输入总大小 × 25%)`。
- 代理、预览和分段缓存使用可配置配额，默认取 `min(50 GB, 当前空闲空间的 20%)`。
- 缓存按 LRU 清理，但正在运行、当前项目和最终导出引用的文件不得清理。
- 冷缓存、热缓存结果必须分别统计；不能用热缓存耗时冒充首次处理性能。
- 网络盘和外接慢盘单独标记，不使用本地 SSD 的绝对响应目标，只检查预测准确率和无阻塞 UI。

#### 2.4.6 模型时间与成本

- Producer、Critic 和分析阶段记录 prompt/completion Token、调用次数、缓存命中、模型吞吐和费用。
- 本地模型预计耗时使用实测 prefill/decode tok/s，而不是固定超时。
- 远程模型预计耗时使用该供应商最近成功任务的 P50/P90。
- Agent 开始前显示预计轮数、Token 区间、预计时间和远程费用区间。
- 默认最多 3 轮；达到用户预算、时间预算或 Token 预算时停止并保留当前最佳版。
- 实际 Token 超出预估 25% 时记录性能告警；超出硬预算时不得继续发起下一轮。
- 评分缓存必须绑定 subject digest、Rule Pack 和模型；不允许把旧评分复用到新脚本。

## 3. 当前基线与可复用资产

### 3.1 已有能力

| 现有资产 | 可复用方式 |
|---|---|
| `AnalysisNode.narrativeFunction` | 作为 Hook、Setup、Turn、Climax、Ending 等故事节点证据 |
| `editIntent / emotionIntensity / isHighlight` | 作为候选排序和情绪曲线证据 |
| `methodologyTags` | 保留 Rule ID、命中/违反、证据和置信度 |
| `MethodologyAudit` | 升级为统一评价协议的分析端 Adapter |
| `AnalysisReport.structure` | 生成参考视频和原始素材的结构摘要 |
| `shotContexts / subtitleSegments` | 作为画面和对白证据 |
| 人物与说话人轨迹 | 判断主角、反应镜头、视角和对白归属 |
| 弹幕情绪窗口 | 作为参考视频受众反应证据，不能当作因果结论 |
| 收藏夹创作手册 | 升级为带 Rule ID、样本和置信度的方法包 |
| Candidate Builder | 继续保证 LLM 只能引用真实候选 |
| EditPlan Compiler / Validator | 继续承担确定性时间线编译与硬门禁 |
| Script Reviewer | 升级为统一 Critic 的 `edit_plan` Adapter |
| Proxy Renderer | 作为成片级评价输入 |
| 不可变 EditPlan revision | 支持回滚、比较和问题追踪 |

### 3.2 当前核心缺口

1. 分析方法论、Planner 约束和 Reviewer 评分是三套不同协议。
2. 收藏夹方法论主要是自然语言摘要，丢失 Rule ID、条件、证据和评分标准。
3. `overallScore` 由模型直接给出，没有统一权重和确定性重算。
4. Planner 能理解“转折”和“高潮”，但没有可执行的悬念、反转、伏笔和回扣模型。
5. 原声和画面没有完整分轨，无法可靠执行 J-cut、L-cut 和对白上的 B-roll。
6. Producer 与 Reviewer 通常使用同一 `complex_text` 模型，只是角色 Prompt 不同。
7. Reviewer 建议被压平成文本，不能逐条追踪是否解决。
8. 复剪倾向于重建完整计划，容易破坏已经正确的部分。
9. 成片观察曾把抽样帧数量误认为视频总帧，说明评价输入语义仍需严格建模。
10. 完整 `full_vlog` 固定集尚未建立，当前真实实跑不能替代跨项目质量结论。

## 4. 范围与非目标

### 4.1 第一阶段范围

- 只支持生活、旅行、工作记录类 Vlog。
- 重点验证 30～180 秒成片。
- 允许素材总时长 5～30 分钟。
- 先支持真实素材重排、原声、字幕、用户提供的音乐和基础转场。
- 首批叙事技法限定为可从真实素材证明的 10～12 种。

### 4.2 暂不包含

- 自动虚构冲突、台词、人物关系或事件结果。
- 用生成式视频补拍不存在的反转。
- 同时覆盖短剧、带货、知识口播和影视混剪。
- 建设完整专业 NLE 时间线编辑器。
- 根据少量用户反馈直接微调模型或修改全局方法论。
- 让 LLM 直接生成任意源时间码。
- 把播放量、点赞量直接解释为某种剪辑手法的因果效果。

## 5. 目标架构

```mermaid
flowchart TD
    A["参考视频完整分析"] --> B["统一方法论 Rule Registry"]
    A --> C["成功案例与账号方法包"]
    D["原始素材分析"] --> E["Narrative Evidence Graph"]
    B --> F["Technique Opportunity Detector"]
    C --> F
    E --> F
    F --> G["Producer：生成 2～3 个 Narrative Blueprint"]
    G --> H["Blueprint Validator"]
    H --> I["确定性 EditPlan Compiler"]
    I --> J["EditPlan Validator 与硬门禁"]
    J --> K["计划级 Critic"]
    K --> L["确定性 Judge"]
    L -->|"需要修改"| M["Producer 输出 EditPatch"]
    M --> I
    L -->|"通过或停止"| N["Proxy Renderer"]
    N --> O["成片级 Critic"]
    O --> P["最终 Judge 与人工确认"]
    P --> Q["导出"]
    P --> R["用户反馈事件"]
    R --> C
```

系统只保留两个主要 LLM 角色：

- **Producer**：提出方案和修改补丁。
- **Critic**：发现问题、引用证据和评分，不直接修改时间线。

另有一个非 LLM 角色：

- **Judge**：重算硬指标、决定是否晋级、停止或回滚。

## 6. 统一数据契约

以下类型是目标契约，实施时应保持向后兼容，不做 `main.cjs` 的一次性重写。

### 6.1 方法论规则

```ts
type EditorialRule = {
  ruleId: string;
  version: number;
  name: string;
  category:
    | "hook"
    | "structure"
    | "engagement"
    | "emotion"
    | "pacing"
    | "shot_craft"
    | "continuity"
    | "sound"
    | "completion"
    | "authenticity";
  genres: Array<"vlog">;
  technique?: NarrativeTechniqueType;
  preconditions: string[];
  requiredEvidence: string[];
  targetPosition?: { minRatio: number; maxRatio: number };
  successCriteria: string[];
  violationCriteria: string[];
  hardGate: boolean;
  scoringWeight: number;
  suggestedOperations: EditOperationType[];
  observableAt: Array<
    "source_analysis" | "material_analysis" | "edit_plan" | "rendered_video"
  >;
};
```

`prompts/methodology/**/*.md` 继续作为人类可编辑的规则来源；构建或启动时将其解析为
只读 Registry，并生成 `rulePackVersion + digest`。不能在 Prompt、Planner 和 Reviewer
里复制三份不同规则文本。

### 6.2 叙事证据图

```ts
type NarrativeEvidenceGraph = {
  id: string;
  sourceDigest: string;
  people: PersonEvidence[];
  locations: LocationEvidence[];
  events: EventEvidence[];
  beats: StoryBeatEvidence[];
  relations: EvidenceRelation[];
  generatedAt: number;
};

type StoryBeatEvidence = {
  id: string;
  candidateIds: string[];
  role:
    | "setup"
    | "goal"
    | "obstacle"
    | "attempt"
    | "reveal"
    | "turn"
    | "result"
    | "reaction"
    | "reflection"
    | "ending";
  summary: string;
  emotion: string;
  intensity: number;
  confidence: number;
};
```

LLM 可以建立关系，但所有关系两端必须引用已存在的 Evidence ID。程序负责拒绝不存在的
证据、非法顺序和越界时间。

### 6.3 叙事技法实例

```ts
type NarrativeTechniqueInstance = {
  id: string;
  technique:
    | "cold_open"
    | "open_loop"
    | "re_hook"
    | "reversal"
    | "escalation"
    | "callback"
    | "contrast"
    | "montage"
    | "foreshadowing"
    | "reaction_hold"
    | "breathing_room"
    | "emotional_landing";
  setupEvidenceIds: string[];
  escalationEvidenceIds?: string[];
  payoffEvidenceIds: string[];
  requiredOrder: string[];
  targetTimelineRange: { minRatio: number; maxRatio: number };
  audienceExpectation?: string;
  actualOutcome?: string;
  withheldInformation?: string;
  visualStrategy: string;
  audioStrategy: string;
  confidence: number;
  fabricationRisk: "low" | "medium" | "high";
};
```

### 6.4 叙事方案

```ts
type NarrativeBlueprint = {
  id: string;
  goal: string;
  promise: string;
  pointOfView: string;
  narrativeArc: string;
  chapters: NarrativeChapter[];
  techniques: NarrativeTechniqueInstance[];
  mustKeepEvidenceIds: string[];
  intentionallyExcludedEvidenceIds: string[];
  targetDurationUs: number;
  rulePackVersion: string;
  evidenceDigest: string;
};
```

### 6.5 统一评分结果

```ts
type EditorialEvaluation = {
  id: string;
  subjectType:
    | "source_analysis"
    | "material_analysis"
    | "narrative_blueprint"
    | "edit_plan"
    | "rendered_video";
  subjectId: string;
  subjectDigest: string;
  rulePackVersion: string;
  evaluator: {
    providerId?: string;
    model?: string;
    independentFromProducer: boolean;
  };
  scores: EditorialDimensionScores;
  applicableRuleIds: string[];
  unobservableRuleIds: string[];
  hardFailures: EditorialIssue[];
  strengths: EditorialFinding[];
  issues: EditorialIssue[];
  overallScore: number;
  verdict: "pass" | "revise" | "reject";
  generatedAt: number;
};
```

模型只能返回维度分数、证据和问题。`overallScore`、硬门禁、素材召回和浪费率必须由程序
重算。`unobservable` 规则不记 0 分，而是在适用维度内重新归一化权重。

### 6.6 Agent 修改补丁

```ts
type EditPatch = {
  patchId: string;
  resolvesIssueIds: string[];
  operations: EditOperation[];
  expectedScoreDelta: Partial<EditorialDimensionScores>;
  evidenceIds: string[];
  ruleIds: string[];
};
```

Producer 后续轮次默认只能输出 `EditPatch[]`，不能无条件重建整份计划。确需全量重排时，
必须由 Judge 标记为 `structural_replan`，并保留上一版用于回滚。

## 7. Vlog 首批叙事与剪辑技法

| 技法 | 必需证据 | 主要执行方式 | 硬门禁 |
|---|---|---|---|
| 冷开场 | 后段存在真实高情绪、结果或异常画面 | 先展示结果碎片，再回到起点 | 不能泄露全部结果 |
| 开放悬念 | 存在目标、未知结果和兑现素材 | 提问或展示局部结果，中后段兑现 | 必须有 Payoff |
| 二次钩子 | 中段存在新问题、人物、地点或信息 | 在注意力低谷前引入新信息 | 不能重复首钩 |
| 反转 | 真实预期与结果不一致 | 先建立预期，再展示反面证据 | 禁止虚构预期或结果 |
| 递进升级 | 同一事件有多个难度或情绪阶段 | 按强度由低到高排序 | 高潮不能提前耗尽 |
| 回扣 | 前段元素在后段有新意义 | 重复台词、画面、声音或物体 | 前后证据必须相关 |
| 对比 | 存在前后、理想/现实、快/慢等成对素材 | 平行剪辑或交叉剪辑 | 不能制造错误因果 |
| 蒙太奇压缩 | 存在重复过程、动作或移动素材 | 短切、动作匹配、节拍组织 | 保留必要过程信息 |
| 反应停留 | 事件之后有人物真实反应 | 结果后延长反应镜头 | 不能错配他人反应 |
| 呼吸段 | 前段信息或对白密度较高 | 空镜、环境声、较长镜头 | 空镜必须语义相关 |
| 伏笔 | 早期细节与后续结果存在真实关系 | 提前露出但不解释，后段回调 | 不能把巧合包装成伏笔 |
| 情绪落点 | 有反思、离场、远景、环境声或总结 | 减少信息、音乐让位、延长镜头 | 不能突然 CTA 破坏收束 |

## 8. 评价体系

### 8.1 评价层级

每个版本必须依次通过四层评价：

1. **确定性硬门禁**：引用、时间、轨道、对白、媒体、召回、技术输出。
2. **计划级 Critic**：故事、技巧、内容选择、节奏计划和可执行性。
3. **成片级 Critic**：真实画面连续性、声音、音乐、字幕和观看感受。
4. **人工盲测**：与当前基线或上一稳定版做随机顺序 A/B。

Critic 分高不能覆盖硬门禁失败；人工偏好也不能让非法时间线进入导出。

### 8.2 评分维度

| 维度 | 权重 | 主要判断 |
|---|---:|---|
| 叙事结构 | 20 | 目标、发展、转折、高潮、结尾是否成立 |
| 钩子与持续吸引 | 10 | 首钩、二次钩子、承诺兑现 |
| 悬念、反转与回扣 | 10 | 技法是否真实、完整、不过度 |
| 情绪曲线与真实性 | 10 | 情绪变化、人物视角、是否夸大或伪造 |
| 内容选择 | 10 | 有用内容召回、重复和无效内容 |
| 镜头技巧与空镜 | 15 | 景别、反应、细节、B-roll、动作与切点 |
| 节奏 | 10 | 镜头时长变化、信息密度和呼吸 |
| 视觉连续性 | 5 | 方向、人物、地点、动作和构图衔接 |
| 音乐与声音 | 5 | BGM 情绪、对白清晰、环境声和音量曲线 |
| 开头与结尾 | 5 | 进入速度、结尾回收和余味 |

某个技法不适用于当前素材时标记 `not_applicable`，不能强迫所有 Vlog 都有反转。

### 8.3 固定评测集

继续复用仓库外真实素材、仓库内只保留 manifest 的原则。在现有
`full_vlog` 契约之外增加 `editorial-cases.json`，引用固定素材键，不复制视频。

评测集包含：

- `dev`：3 个事件，允许开发期间查看和调参。
- `holdout`：至少 2 个事件，只在里程碑验收时运行，禁止进入 Prompt 示例。
- `stress`：无对白、单一长镜头、B-roll 缺失、多人混说、横竖屏混合、强噪声等场景。

每个 case 至少标注：

- 必须保留和建议删除的内容区间。
- 人物、地点、事件和时间顺序。
- Setup、Obstacle、Turn、Result、Reaction、Ending。
- 可用与不可用的叙事技法。
- 悬念的 Setup 与 Payoff 配对。
- 真实反转与伪反转负例。
- 空镜与对白片段的相关/不相关配对。
- 禁止切点和允许切点。
- 可接受的音乐进入、退出和情绪变化区间。
- 人工参考方案，不要求系统逐帧复刻。

### 8.4 人工盲测

- 每个 Holdout case 至少 3 名评价者。
- 随机化 A/B 顺序，隐藏版本、模型和分数。
- 评价“更愿意发布哪一版”，并填写结构、节奏、真实性、空镜和声音五个分项。
- 多数票决定单 case 胜负。
- 同时记录评价一致率；一致率过低时先检查问题定义，不把噪声当进步。
- 开发人员不得只选择对新版本有利的时间片做展示。

### 8.5 性能评测方法

性能评测与剪辑质量评测使用同一批固定素材，但结果独立报告。

每个正式性能结果必须满足：

1. 记录 `MediaWorkloadFingerprint`、`HardwarePerformanceProfile`、代码提交、依赖版本和缓存状态。
2. 冷缓存和热缓存分别运行，不能混合计算分位数。
3. 完整大视频每个 case 至少运行 3 次冷缓存和 5 次热缓存；不要求为了单 case 的 P95
   重复处理几十次大文件。
4. 20～30 秒校准片和阶段 benchmark 每个档位至少运行 20 次，用于计算稳定的 P50/P90/P95。
5. 完整视频的单 case 报告中位数和最差值；跨 case、同档位累计达到 20 个可比观测后，
   才将 P95 作为正式发布门禁。
6. 分阶段记录读取、解码、抽帧、模型、编译、渲染和导出耗时。
7. 对 FFmpeg/sidecar 子进程单独记录 CPU、峰值 RSS、GPU/VRAM 和退出状态。
8. 网络盘、外接盘和本地 SSD 分组，不能放在同一性能结论里。
9. 远程模型网络等待与服务端生成时间尽量分开；无法分开时明确标记。
10. 因质量能力增加而新增的阶段单独列成本，原有阶段继续做非回归比较。
11. 任何超过性能门禁的版本必须附带原因、用户影响、降级策略和是否阻止发布。

性能报告至少输出：

| 类别 | 原始数据 | 归一化数据 |
|---|---|---|
| 输入 | 时长、大小、平均/峰值码率、分辨率、fps、codec、bit depth | D/I 档位 |
| 读取与解码 | 秒、MB/s、CPU/GPU | 扫描实时系数 |
| 抽帧与分析 | 秒、处理帧数、Token | 秒/帧、秒/1K Token |
| 代理与导出 | 秒、输出时长、输出大小 | 渲染实时系数 |
| Agent | 每轮秒数、Token、费用 | 单轮成本、实际/预测比 |
| 资源 | 峰值 RSS、VRAM、临时空间 | RAM/VRAM/磁盘占比 |

## 9. 分阶段实施计划

总体按 1 名 Electron/全栈工程师、1 名 AI/媒体工程师、兼职产品/QA 估算为
**16～18 周**。单人实施预计 26～32 周。

### M0：冻结基线与评测基础，1～2 周

#### 目标

先得到当前系统在固定素材上的真实水平，为后续每个阶段提供可重复比较的基线。

#### 当前实施进度（2026-07-27）

| 范围 | 状态 | 证据 |
|---|---|---|
| 三档素材只读盘点与候选池 | 已完成机器辅助草稿 v2 | 20 条仓库外候选，Dev 14 / Holdout 6、870.184 秒、13,958,103,918 bytes；selection `254026c3…`、媒体映射 `b63cdaad…`；Holdout 沿用 v1 封存映射，只做原始字节 SHA 与容器探测，未解码 |
| `editorial-cases` 契约 | 已完成 | 跨引用、时间边界、canonical digest 和 M0 严格模式；Dev/Holdout 除 key/event 外还按规范相对 file 与声明 SHA 建隔离图，不同 key 指向同一字节身份也会 fail closed |
| Media Workload / SHA 校验 | 已完成 | 正式模式要求 FFprobe 关键字段、存储档和流式实物 SHA 校验 |
| 硬件校准命令 | 已完成基础切片 | schema-valid 与 baseline-eligible 分离；smoke `ae4b48e…` 为 false；当前 CLI 因 declared-only 缓存和缺本地 LLM 测量而明确不能产出正式基线 |
| 统一评测命令 | 已完成 `m0-foundation-v8` runner 与正式 Dev 单 run 接线 | RunPlan v2 公开完整 planDigest preimage，并逐 run 冻结 case × seed 的完整机器配置；runId 纳入缓存、事件、素材与配置，machine planId/render requestId 跨 run 唯一；resume inspector/publisher 重算 plan/run/笛卡尔结构；`awaiting_human_review` 只接受 10 类机器工件，completed run 要求 15 类 artifact（`run_manifest` + 14 个从属工件）；CLI 独立重建三阶段 request/trace，`--execute-dev-run` 只接受唯一 Dev split，并要求 artifact root 外的 exact plan/model-runtime/render-runtime digest；`human_review_campaign` 仍要求外置最终日志头 |
| Dev 单轮机器执行与发布 | 已完成正式 CLI/runtime 安全接线、renderer sidecar 协议/真实入口与合成 H.264/AAC 集成回归；尚无 sidecar 真实 Dev 模型 run | 严格 Dev-only 的 Curator → Planner → Compiler → Critic → 受信代理链绑定 seed、runId、源路径、信任库、采样、目标/画布/方法论、计划与时间身份、渲染请求/执行器和全量素材身份；pure coordinator 只选择 `planned` run；renderer sidecar 在首次模型 acquire 前读取私钥、匹配 executor/config/trust 并 ready，父进程只通过 JSON IPC adapter 调用；默认 production entry 已执行真实 FFprobe preflight、FFmpeg render、输出身份与 Ed25519 receipt 验证；local JSON runtime 随后按阶段获取现有 `llama-manager` slot；首次 acquire 前重测目标 Dev 媒体并复核 roots；唯一生产发布入口贯穿 expected plan/root capability；publisher 成功后立即输出恢复回执；当前仍是单轮 `1/1/85`，不能伪称多轮收敛 |
| Candidate/evidence 与受信执行证明 | 已完成校验、renderer sidecar 进程隔离、正式 CLI 与持久账本核心 | Evidence Bundle 绑定 analysis/shot/candidate preimage 与逐素材 SHA；Curator/Planner/Critic trace 与 Ed25519 render request/receipt 已贯穿；文件账本以 operation lock、目录身份、reservation ID 与 hard-link no-replace 阻断 requestId 重放、ABA 和覆盖；formal CLI 钉住 repo/artifact/render/report roots 的 realpath/dev/ino/mode；sidecar 内的私钥读取拒绝链接、路径置换、宽权限和非 Ed25519 PKCS#8，并用空 `execArgv` 与平台白名单环境启动；publisher 在模型前后与发布关键点复核 root identity，报告失败保留 `runPublished=true` 恢复坐标；sidecar 协议、取消、超时、崩溃重建、真实入口和合成媒体 FFmpeg 链路已回归，正式私钥生命周期、生产级 OS 隔离和第一条非测试 receipt 尚未完成 |
| 人工操作与盲审证明 | 已完成协议与 runner 校验基础 | 六类操作使用连续状态链并明确标为 `unattested_self_report`；正式盲审要求 coordinator 签发密封 assignment、reviewer Ed25519 回执、冻结信任库、完整双版本媒体身份、过期与重放校验，再由 bundle 重算角色票与最终选择；批次 commitment/reveal、四格尽量均衡分配、签名 redacted receipt、reviewer-only ticket 路径和 hash-chain log 已实现；尚未产生真人签名记录 |
| Dev Case authoring | 已生成三份机器草稿 packet 和离线人工表单工具 | 三份独立 canonical allowlist pin 分别授权午潮山 3 条、郭庄 6 条和大理 5 条 Dev 素材；CLI 流式复核完整 SHA、FFprobe 与 realpath containment；每份 packet 可生成禁止联网、只按 packet 精确取 Dev 文件且不遍历目录的单文件 HTML；草稿/完成清单分离，Node 在读取真实 reviewer 私钥前完成 Case/trust preflight；finalize 仍须同一外置 allowlist pin 与 reviewer Ed25519 信任根 |
| Windows 映射路径、CI、daemon 固定 | 已完成 | lint/test/build 可真实运行；发布依赖固定提交 |
| 5 个完整人工 Case 与冻结当前 Planner 基线 | 未完成 | 大理双廊、郭庄日程和午潮山“步道入口到第一处山脊观景 checkpoint”已有带源身份的机器 authoring packet，但 packet、候选分组、抽帧和历史转写都不能替代具名真人完整看片、听声、逐项决定、签名与盲测 |
| 冷/热重复、D1/D2、LLM 与第二类硬件基线 | 未完成 | 当前真实目录只覆盖 D3；缓存控制和本地模型测量仍缺 |

候选池、smoke、runner foundation 和 fixture/真实临时媒体驱动的单轮机器集成只证明
契约、I/O、publisher 恢复坐标与 runner resume 链路可复现，不是模型质量、人工偏好或
性能基线，也不表示失败 render/run 会自动重放，更不代表 M0 已通过
退出门槛。当前仍无真实模型 run、至少 5 个具名真人 Case、人工盲审或 completed run，
也无 D1/D2、第二类硬件或 Holdout 里程碑结果。
三份 Dev authoring packet 仍是 `machine_assisted_draft`；在具名真人签署 Case，并冻结
对应 Evidence Bundle、execution profile、render trust/runtime documents 与仓库外私钥
之前，不得把正式入口的可执行性写成真实 Planner 基线。
三份离线 HTML 的实际生成、精确 Dev 文件边界、草稿/完成清单和页面外签名步骤见
[`Dev Case 人工评审操作指南`](./editorial-human-review-guide.md)；该工具不授权访问
Holdout，也不把页面导出自动视为已冻结 Case。
午潮山草稿只描述到第一处山脊观景点，不能宣称登顶或完成整段徒步；后续片段仍在上升。
盲审核心已能让 reviewer 只接收签名 redacted batch receipt 与自己的 ticket，不接触完整
roster、seed commitment 或其他 assignment。当前 `coordinator_only` 熵只能证明 seed
未在响应后变化，不能证明 coordinator 没有预先 grinding；外置最终日志头能防止提交的
日志被截断，但不能证明不存在并行 campaign。正式研究仍需预审公开 commitment/
transparency registry、临时 reviewer 身份，以及不能由稳定媒体指纹反查版本的中性展示资产。

当前安全措施的边界也必须保留：operator-declared revision 与未签名
`response.model` 只是可复现记录，不是 provider/权重的密码学证明；RunPlan v2 可从公开
preimage 自重算，但只能证明 caller-supplied plan 内部自洽，不认证权威来源。生产调用方
必须使用 fresh rebuild，并在 artifact root 外固定 expectedPlanDigest 与 model/render
runtime digest；formal CLI 还把 artifact root 的 realpath/dev/ino/mode capability 传到
publisher，在模型前后与发布关键边界重复复核。renderer runtime、trusted render
executor、request ledger 与私钥处理已移入独立 Node IPC 子进程；Dev-run coordinator/
publisher、调用方与 artifact root 写权限仍在父进程信任域。父进程只传私钥路径、公开
信任根和 JSON 请求；sidecar 不继承父进程 `execArgv`，环境按平台白名单重建，Windows
仍可能由系统补入标准用户/目录身份变量。Node 子进程不是 OS 安全边界：它仍以同一用户
运行，父进程仍控制路径和 IPC。目录内 RunPlan、claim 与 sibling descriptor 只证明一致性，
不是来源签名，恢复后仍须完整 CLI 语义校验；正式私钥生命周期与生产级 OS 隔离尚未部署。
Node 没有 `openat2` 或跨平台目录 `RENAME_NOREPLACE`；持久 claim、目录身份钉住、
exact-tree 复测和 fail-closed 只缩小替换窗口。特殊网络文件系统需单独验证 hard-link、
fsync、inode 与 rename 语义；checkpoint 校验为防止 proxy 的 hash/FFprobe TOCTOU 会
制作私有完整副本，因此增加一次复制和临时空间成本。

sidecar 初始化默认 15 秒超时，单请求默认 10 分钟超时。SIGINT/SIGTERM 先传播
AbortSignal 与 IPC cancel，10 秒仍未结束才强制终止；第二次信号会立即强制终止。
崩溃、超时、畸形消息或私钥/trust 初始化失败都使当前 run fail closed，失败 run 不会
自动重放。首次成功初始化后可为后续显式请求重建 sidecar；残留 operation lock 也不会
自动抢占，必须审计并修复后，再依据冻结 plan/checkpoint 做完整复核。

#### 具体执行

1. 从现有郭庄素材和经同意的其他生活素材中建立完整 `full_vlog` manifest。
2. 增加 `editorial-cases.json` 和人工标注说明。
3. 将 case 划分为 `dev / holdout / stress`。
4. 为每个 case 保存文件大小、时长、平均码率、分辨率、fps、codec、bit depth 和存储类型。
5. 新增硬件校准命令，生成本机磁盘、解码、编码和本地模型性能档案。
6. 新增统一评测命令：

   ```bash
   npm run vlog:evaluate-editorial -- /absolute/path/to/editorial-cases.json \
     /absolute/path/to/vlog-dataset.json --plan-only
   ```

7. 统一评测同时输出分阶段耗时、扫描/渲染实时系数、RSS、VRAM、临时空间和缓存命中。
8. 用当前 Planner 对每个 Dev case 运行至少 3 次，记录随机波动。
9. 完整性能 case 冷缓存至少 3 次、热缓存至少 5 次；短校准片每档至少 20 次，
   建立 D1～D3 可用档位基线。
10. 保存 EditPlan、脚本评价、代理 SHA、FFprobe、人工操作数和最终选择。
11. 保存 `performance-baseline.json`，按工作量、硬件和依赖版本分组。
12. 修复当前 Windows/WSL 映射路径导致 Vitest/Vite 无法稳定加载的问题。
13. PR CI 增加 `npm run lint`、`npm test`、`npm run build`。
14. 固定 daemon 提交或版本，避免发布构建拉取浮动 HEAD。

#### 自动验证

- manifest 文件、时长、方向、音轨和标注范围校验。
- 同一 case 的素材 digest 必须稳定。
- 当前所有单元测试能真实加载，而不是 0 个测试伴随未处理错误。
- 基线生成的计划全部经过现有 Validator。
- 每次评测结果包含环境、模型、规则、代码提交和随机种子。
- 每次性能结果包含 Media Workload、Hardware Profile、冷/热缓存状态和原始阶段耗时。
- 完整 case 可以计算中位数和最差值；同档位累计至少 20 个可比观测后计算 P50/P90/P95。
- 任务取消和进度静默时间进入自动化 smoke。

#### 人工验证

- 人工确认每个素材的事件顺序和技法标注。
- 对当前基线做一次盲测，形成后续比较用的冻结视频。
- 记录完成可发布版本所需的删除、替换、调序、Trim、字幕和音乐操作数。

#### 退出门槛

- 至少 5 个事件 case，且 Dev/Holdout 不共享同一事件。
- 完整覆盖全景、人物、动作、细节、反应和空镜。
- 评测命令可以从干净环境重复运行。
- 基线报告和代理文件均有 digest。
- 至少冻结一个 CPU-only 和一个主流 GPU 档位；暂时没有第二类机器时必须明确标记缺口。
- D1～D3 中实际覆盖到的素材档位都有冷/热缓存性能基线。
- ETA 初始 P90 误差不超过 60%；后续迭代收敛到最终 40% 目标。
- CI 能阻止类型、测试或构建回归。

### M1：统一 Rule Registry 与评价协议，2 周

#### 目标

让视频分析、参考视频方法论、Studio Reviewer 和未来 Render Critic 使用同一套规则、
同一套评分维度和同一份版本信息。

#### 具体执行

1. 在 `electron/editorial/` 新增：

   - `rule-registry.ts`
   - `evaluation-contract.ts`
   - `evaluation-score.ts`
   - `analysis-evidence-adapter.ts`
   - `edit-script-evidence-adapter.ts`

2. 解析 `prompts/methodology/**/*.md` 的 Rule ID、category、when、hit、violation、fix。
3. 为暂时无法结构化的文本输出明确错误，不静默跳过。
4. 增加 `rulePackVersion` 和内容 digest。
5. 将现有 `MethodologyAudit` 转成 `EditorialEvaluation`。
6. 将现有 Script Reviewer 转成同一协议。
7. 程序统一重算加权总分。
8. 增加 `applicable / not_applicable / unobservable` 三种规则状态。
9. 保持旧报告可读；旧字段只作为兼容展示，不参与新晋级决策。

#### 自动验证

- Registry 中 Rule ID 唯一。
- Planner 或 Critic 引用未知 Rule ID 时拒绝结果。
- 相同维度输入总分必须完全一致。
- `unobservable` 权重归一化测试。
- 规则文件内容变化必须改变 digest。
- 旧分析报告能无损适配到新协议。
- LLM 返回 `overallScore=100` 但程序重算为 70 时，最终必须使用 70。

#### 人工验证

- 抽取至少 10 份现有分析报告，比较迁移前后的命中、违反和缺失。
- 产品与剪辑人员逐条审核 Vlog 规则是否可观察、可执行。
- 检查 UI 不把“不适用”和“做得差”混为一谈。

#### 退出门槛

- 分析报告和 Studio 评分都带相同的 `rulePackVersion`。
- 所有评分均可追溯到 Rule ID 和证据。
- 模型不能直接控制总分和硬门禁。
- 同一输入重复运行 Critic 三次，总分平均差不超过 8 分；最终目标在 M6 收敛到 5 分。

### M2：Narrative Evidence Graph 与技法机会识别，2～3 周

#### 目标

把已有分析节点变成 Producer 能使用的故事证据，识别哪些技法真实可用，而不是让模型
凭 Prompt 猜“这里可以反转”。

#### 具体执行

1. 在 `electron/editorial/` 新增：

   - `narrative-evidence-graph.ts`
   - `story-beat-extractor.ts`
   - `technique-opportunity-detector.ts`
   - `technique-validator.ts`

2. 从 AnalysisNode、Shot、人物、说话人、字幕和情绪中生成 Evidence。
3. 提取 Setup、Goal、Obstacle、Attempt、Reveal、Turn、Result、Reaction、Ending。
4. 建立前后事件、因果、对比、人物和地点关系。
5. 识别首批 12 种技法机会。
6. 每个机会必须输出正向证据和不适用原因。
7. 将完整拉片报告接入收藏夹方法论生成，不再只使用内容摘要。
8. 收藏夹方法论改为：

   - Rule ID。
   - 规则版本。
   - 代表视频 ID。
   - 代表时间段。
   - 支持样本数。
   - 置信度。
   - 是“观察到的模式”还是“建议采用的规则”。

9. 对 engagement 数据只做相关性提示，不写成因果规则。

#### 自动验证

- 所有 Evidence 引用都存在且时间范围合法。
- Setup 必须早于 Payoff。
- 反转必须有预期证据和真实结果证据。
- 同一事件不能因摘要重复产生多个相同技法。
- 低置信度或矛盾关系不进入默认 Producer 输入。
- 没有字幕的素材仍能使用画面、动作和声音证据。
- Evidence Graph 使用源分析 digest，源分析变化后旧图失效。

#### 人工验证

- 在 Dev case 上逐项标记 TP/FP/FN。
- 专门检查伪反转、错误因果和错配反应镜头。
- 对空镜与对白的相关性做成对判断。
- 检查系统是否能诚实返回“素材不支持悬念或反转”。

#### 退出门槛

- 叙事技法机会准确率 ≥ 80%，召回率先不设硬门槛但必须报告。
- 反转和悬念的伪造证据为 0。
- 90% 以上 Evidence 自动通过引用与时间校验。
- 收藏夹方法论能跳转到代表视频和具体证据时间段。

### M3：Producer 先生成 Narrative Blueprint，2 周

#### 目标

把“直接生成时间线”改成“先决定怎样讲故事，再编译时间线”。

#### 具体执行

1. 新增独立任务槽 `edit_producer`。
2. Producer 输入固定为：

   - 用户目标、平台、时长和基调。
   - 冻结有用内容清单。
   - Narrative Evidence Graph。
   - 适用 Rule Pack。
   - 可用 Technique Opportunities。

3. Producer 一次生成 2～3 个 Blueprint，例如：

   - 顺叙记录。
   - 结果前置 + 开放悬念。
   - 情绪成长 + 中段反差。

4. 每个 Blueprint 必须声明内容承诺、视角、章节、技法和证据。
5. 新增 `BlueprintValidator`：

   - 证据存在。
   - 技法完整。
   - 章节覆盖目标时长。
   - 关键内容未丢失。
   - 未违反时间真实性。

6. Studio 增加“叙事方案”步骤，用户可选择一个方案再生成粗剪。
7. 用户不选择时由 Critic 在计划级盲评后推荐，但不能隐藏其他方案。

#### 自动验证

- JSON schema 和运行时校验。
- 不能直接返回源时间码，只能引用 Evidence/Candidate ID。
- 同一批方案不能只换标题而保持完全相同顺序。
- 悬念方案没有 Payoff 时必须无效。
- 不支持反转的素材不得生成反转方案。
- 目标时长不可行时返回最短可行时长。

#### 人工验证

- 将 Blueprint 文本和证据交给评价者，不先看成片，判断故事是否成立。
- 与当前 Planner 的大纲做盲比较。
- 记录用户对三种方案的选择分布和拒绝原因。

#### 退出门槛

- 95% 以上 Blueprint 一次通过结构校验。
- 技法实例证据有效率 ≥ 85%。
- Dev 盲测中，新 Blueprint 相对当前 Planner 的偏好胜率 ≥ 60%。
- 用户可以在时间线生成前看懂方案差异。

### M4：EditPlan v2 与专业剪辑技巧执行，3 周

#### 目标

补齐画面和原声分离能力，让系统真正执行空镜覆盖、J-cut、L-cut、环境声桥和音乐段落。

#### 具体执行

1. 设计 EditPlan v2：

   - Picture Track。
   - Source Audio Track。
   - Music Track。
   - Voiceover Track。
   - Caption/Overlay Track。
   - 音画 Link Group。
   - Clip handle。

2. 增加：

   - J-cut。
   - L-cut。
   - 对白上的 B-roll Cutaway。
   - Room tone。
   - 音量包络、Ducking 和 Fade。
   - Music Cue Plan。

3. 每个切点增加 `EditDecision`：

   - from/to clip。
   - 切换动机。
   - Rule ID。
   - Evidence ID。
   - 画面连续性。
   - 原声是否延续。
   - 音乐状态。

4. 为 EditPlan v1 提供只读迁移和可回滚副本。
5. 更新 Validator、Proxy Renderer、剪映和 FCPXML 导出器。
6. 修改数据表时直接进入 repository/Drizzle 接缝，不在 `main.cjs` 增加新的散落 SQL。

#### 自动验证

- v1 → v2 → 渲染结果时长一致性。
- 视频和音频轨无非法重叠。
- J-cut/L-cut 的波形与画面偏差在允许范围。
- B-roll 覆盖时 A-roll 对白连续。
- 所有对话切点通过逐字时间安全检查。
- FFmpeg 全量解码无错误。
- 静音、无音轨和多声道素材有明确降级路径。
- 剪映/FCPXML 导出后媒体、字幕和音轨数量符合预期。
- 代理和导出分别报告渲染实时系数、峰值 RSS、临时空间和硬件加速路径。
- 相同质量的 v2 代理相对 v1 冻结基线 P50 不回退超过 10%、P95 不回退超过 20%。
- 4K 高码率素材使用流式处理，主进程内存不随文件大小线性增长。

#### 人工验证

- 每类技巧至少建立 3 个真实小样：

  - 对白上覆盖空镜。
  - 下一场声音提前进入。
  - 上一场尾音延续。
  - 环境声桥接。
  - 音乐进入、让位和退出。

- 盲听对白是否被音乐遮挡。
- 人工确认空镜不是随机装饰，而是补信息、遮跳剪或提供呼吸。

#### 退出门槛

- 对白单词中间切断为 0。
- 音画同步误差 < 100ms。
- 空镜相关准确率 ≥ 85%。
- 代理和最终导出的轨道语义一致。
- v1 项目不会因迁移而丢失。
- 支持档素材无 OOM，且实际渲染耗时 P90 不超过本机预测值 1.5 倍。

### M5：Producer–Critic 多轮闭环，2～3 周

#### 目标

让系统从单步生成升级为受控、可回滚、最多三轮的生产循环。

#### 具体执行

1. 增加 `edit_critic` 任务槽，默认与 Producer 使用不同模型或供应商。
2. 同模型时标记 `independentFromProducer=false`，不得显示“独立评分”。
3. Critic 输入：

   - Narrative Blueprint。
   - EditScriptArtifact。
   - 冻结 Evidence Graph。
   - Rule Registry。
   - 程序计算的硬指标。

4. Critic 输出结构化问题，每条包含 issue ID、时间、Rule ID、Evidence ID、严重度和建议操作。
5. Producer 后续只输出 `EditPatch[]`。
6. Judge 的晋级顺序：

   1. 新版本硬门禁全部通过。
   2. 有用内容召回未下降到阈值以下。
   3. 没有新增 Critical issue。
   4. 总分提升，或虽然总分持平但解决了更高优先级问题。
   5. 任一关键维度明显回退时拒绝。

7. 停止条件：

   - 达到通过阈值。
   - 已运行 3 轮。
   - 总分提升 < 2。
   - 连续两轮修改同一区域，判定震荡。
   - 达到时间或 token 预算。
   - Producer/Critic 不可用。

8. 保存 Agent Run、每轮输入摘要、输出、耗时、token、评分、晋级理由和回滚点。
9. Studio 展示轮次、分数变化、已解决/未解决问题、当前最佳版和停止原因。
10. 修复当前复剪未完整传入方法论内容的问题。
11. 任务启动前按当前模型历史吞吐估计每轮时间、Token 和远程费用。
12. 将 Producer、Critic、Judge、编译和代理渲染分别计时，避免只报告端到端总耗时。

#### 自动验证

- Critic 引用不存在的 clip/candidate/rule/evidence 时过滤并记错误。
- Producer 不能修改硬指标或伪造已解决状态。
- Patch 只能作用于已存在对象。
- 新版评分更高但硬门禁失败时必须拒绝。
- 分数下降时当前最佳版不变。
- 取消任务后不再写入新 revision。
- 崩溃后可从最后完整 round 恢复。
- 同一 issue 不会因文本轻微变化被当作全新问题无限循环。
- 实际 Token 超出预估 25% 时产生告警，超过用户硬预算时不再启动下一轮。
- Agent 单轮延迟报告实际值、历史预测值和两者比率。

#### 人工验证

- 比较当前单轮、Producer 首轮、Agent 定稿三版。
- 检查 Critic 的问题是否真实可见。
- 检查 Producer 是否解决指定问题而没有破坏其他段落。
- 对评分上涨但人眼变差的版本做专项复盘。

#### 退出门槛

- 首轮未通过的 case 中，至少 70% 能在三轮内提升 ≥ 5 分且无硬门禁回归。
- Agent 定稿相对当前粗剪 Holdout 盲测胜率 ≥ 65%。
- 震荡、超预算和模型失败都有明确停止与回滚。
- 所有修改都能追踪到 Critic issue。
- 90% 的 Agent Run 在用户声明的时间、Token 和费用预算内结束。

### M6：成片级 Critic，2 周

#### 目标

在真实代理成片上评价只有观看和听音后才能判断的问题，并避免观察模型对采样信息产生误解。

#### 具体执行

1. 增加 `render_critic` 任务槽，要求视觉能力。
2. Observer 输出严格区分：

   - 视频真实 fps。
   - 视频总帧数。
   - 本次抽样帧数。
   - 抽样时间点。
   - 是否烧录字幕。
   - 音轨、响度和峰值测量。

3. Render Critic 只评价可观察项：

   - 画面连续性。
   - 跳剪与 B-roll 遮盖。
   - 字幕位置和可读性。
   - 音乐是否压对白。
   - 情绪与节奏是否成立。
   - 黑帧、重复帧和异常停顿。

4. 脚本层结论和成片层结论分别存储，不能互相覆盖。
5. 对关键问题输出时间范围和对应 EditDecision。
6. 最后一轮仍由 Judge 决定是否应用 Patch，不让 Render Critic 直接改时间线。
7. Render Critic 的抽帧、音频测量、模型观察分别计时，并允许用户关闭高成本视觉复审。

#### 自动验证

- FFprobe、解码帧数和抽样帧数语义测试。
- 字幕存在性不能仅由单张抽样帧推断。
- 响度、真峰值和静音区间由程序计算。
- 看不到或听不到的项进入 `unobservable`。
- Render Evaluation 与真实成片 SHA 绑定，成片变化后旧评分失效。
- 抽样规模由视频时长和切点数量决定并设上限，不随总帧数线性增长。
- Render Critic 的实际耗时和 Token 不能超过本轮开始前的用户硬预算。

#### 人工验证

- 对已知黑帧、字幕、响度和重复镜头 fixture 做盲测。
- 将 Render Critic 问题逐条跳转到对应时间人工确认。
- 对“模型认为有问题但人工看不出”的项统计误报。

#### 退出门槛

- 抽样帧/总帧等事实错误为 0。
- 可验证问题的时间定位准确率 ≥ 90%。
- Critic 重复评分平均差 ≤ 5。
- 成片级修改不能破坏计划级硬门禁。

### M7：反馈学习与发布闭环，1～2 周

#### 目标

将用户选择转为可控偏好，完成公开交付前的可靠性、隐私和恢复能力。

#### 具体执行

1. 统一 `EditFeedbackEvent`：

   - keep。
   - delete。
   - replace。
   - trim。
   - reorder。
   - technique_accept。
   - technique_reject。
   - music_change。
   - choose_variant。
   - export_confirm。

2. 区分：

   - 单项目偏好。
   - 用户长期偏好。
   - 账号风格偏好。
   - 全局内置规则。

3. 少于 10 个已确认项目时只记录，不自动调整长期权重。
4. 优先做规则权重和方案排序个性化，不做模型微调。
5. 提供偏好重置、项目备份和恢复。
6. 补齐远程模型上传帧、字幕和音频的隐私说明。
7. 完成版本统一、签名/公证计划、发布 CI 和兼容矩阵。
8. 确认“清除全部数据”覆盖 Agent Run、评价、反馈、Studio 和身份数据。

#### 自动验证

- Feedback Event 幂等写入。
- 删除项目后相关私有数据能完整清理。
- 偏好权重变化有上下限，不能覆盖硬规则。
- 新偏好在 Holdout 上造成明显回归时自动停用。
- 备份恢复后 EditPlan、评价和素材引用保持一致。
- D1～D3 发布性能矩阵包含至少一个 CPU-only 和一个主流 GPU 档位。
- 发布候选在相同工作量上没有超过 P50 10% / P95 20% 的未豁免回归。

#### 人工验证

- 用不同偏好的两个测试用户验证方案排序确实不同。
- 检查用户能理解并撤销个性化。
- 检查云端/本地处理边界是否清楚。
- 执行一次全新机器安装、分析、剪辑、三轮复审、导出、备份和恢复。
- 分别使用低码率 1080p、高码率 4K 和 HEVC 10-bit case 核对 ETA、资源降级与磁盘预检。

#### 退出门槛

- 最终验收指标全部达到或有明确书面豁免。
- Holdout 盲测结果冻结并可复现。
- 发布包能在支持矩阵机器安装和导出。
- 用户可以查看、清除和恢复自己的数据。

## 10. 每个迭代的固定执行流程

任何改动剪辑决策、Prompt、规则、评分权重或 Agent 模型的 PR，都必须按以下顺序执行：

1. **提出假设**

   例如：“加入结果前置规则能提高首 10 秒吸引力，并且不会降低结果兑现率。”

2. **选择目标 case**

   只在 Dev case 开发，不提前查看 Holdout 结果。

3. **定义预期变化**

   指明预期提升的质量指标、允许回退的指标、绝不能回退的硬门禁，以及预计新增的
   耗时、Token、内存和磁盘成本。

4. **实现最小改动**

   新模块优先使用 TypeScript；不顺便迁移无关 `main.cjs` 代码。

5. **单元与契约测试**

   覆盖正常、边界、非法引用、模型异常和降级路径。

6. **Dev 离线评测**

   质量至少运行 3 个随机种子；完整大视频性能运行 3 次冷缓存和 5 次热缓存，短校准
   benchmark 每档至少 20 次。报告质量均值、最好、最差，以及可统计时的性能
   P50/P90/P95 和失败原因。

7. **回归对比**

   与冻结基线使用相同素材、目标、时长和导出设置。

8. **人工 A/B**

   对质量可见的改动必须看片，不能只看分数。

9. **里程碑才运行 Holdout**

   日常 PR 不使用 Holdout 调 Prompt。

10. **记录结果**

    保存代码提交、规则 digest、模型、素材 digest、计划 digest、成片 SHA、工作量指纹、
    硬件档案、缓存状态和指标差异。

11. **决定**

    - 达标：进入 feature flag 默认候选。
    - 指标不确定：继续保留 flag，不扩大范围。
    - 硬门禁回归：立即拒绝。
    - 人工与自动评分冲突：冻结版本并复盘评价器。

## 11. 验证报告模板

每个里程碑新增一份 `docs/*-validation.md`，至少包含：

```md
# <能力名称> 验证

- commit:
- dataset digest:
- rule pack:
- Producer:
- Critic:
- target cases:
- baseline plan ids:
- candidate plan ids:
- rendered SHA:

## 假设

## 自动化结果

| 指标 | 基线 | 候选 | 差值 | 门槛 | 结果 |

## 性能与资源

| 阶段 | 工作量/硬件 | 基线 P50/P95 | 候选 P50/P95 | 归一化结果 | 结果 |

- 冷缓存：
- 热缓存：
- 峰值 RSS / VRAM：
- 临时空间 / 缓存增量：
- Token / 远程费用：
- ETA 误差：

## 人工盲测

## 发现的问题

## 回归与降级

## 结论
```

禁止只写“功能已完成”而没有固定输入、产物 ID、指标和人工核对。

## 12. 工程落地约束

### 12.1 模块边界

建议新增目录：

```text
electron/
  editorial/
    rule-registry.ts
    evaluation-contract.ts
    evaluation-score.ts
    narrative-evidence-graph.ts
    story-beat-extractor.ts
    technique-opportunity-detector.ts
    technique-validator.ts
    producer-agent.ts
    critic-agent.ts
    iteration-judge.ts
    render-observer.ts
  repositories/
    editorial-evaluation-repository.ts
    agent-run-repository.ts
    edit-feedback-repository.ts
```

继续遵循渐进式升级：

- 新模块写 TypeScript。
- `main.cjs` 只做 IPC 注册和编排。
- 新 DB 写入进入 repository 层，并作为 Drizzle 迁移接缝。
- 不进行 `main.cjs` big-bang 重写。
- 新增 IPC 只修改 `preload.cjs` 顶部 `CHANNELS` manifest。
- Renderer 只通过 `window.videoAnalyzer.*` 调用。

### 12.2 持久化

至少需要保存：

- Rule Pack version/digest。
- Evidence Graph digest。
- Narrative Blueprint。
- Editorial Evaluation。
- Agent Run / Round / Issue / Patch。
- 当前最佳计划。
- 用户 Feedback Event。

读取评价或运行记录不得触发业务对象写回；Partial JSON 更新必须 merge，不能覆盖整列。

### 12.3 Feature Flags

建议按里程碑提供：

- `editorial_rule_registry_v1`
- `narrative_evidence_graph_v1`
- `narrative_blueprint_v1`
- `edit_plan_v2`
- `producer_critic_loop_v1`
- `render_critic_v1`

任何新能力未通过 Holdout 前不得直接替换稳定路径。

## 13. 风险与控制

| 风险 | 控制措施 |
|---|---|
| Producer 和 Critic 同模型自我认可 | 独立任务槽；同模型标记弱独立；Judge 重算 |
| Agent 为追分滥用反转 | Authenticity 硬门禁；必须引用真实预期和结果 |
| 方法论过多导致千篇一律 | 技法先判断适用性；允许纯顺叙方案 |
| 评价器被 Producer 针对性“刷分” | Holdout、人工盲测、规则版本和反作弊硬指标 |
| 参考视频高播放量被误判为剪辑因果 | 只记录相关性、样本数和置信度 |
| 多轮修改震荡 | Patch、最大三轮、Δ 分停止、最佳版回滚 |
| 成片观察抽样产生事实错误 | 明确 totalFrames/sampleFrames/fps；程序计算事实 |
| 音乐评分缺少真实音频 | 无音频证据时 `unobservable`，不脑补 |
| EditPlan v2 破坏现有导出 | v1 只读迁移、feature flag、导出兼容 fixture |
| 测试集泄漏到 Prompt | Dev/Holdout 分离；Holdout 仅里程碑运行 |
| 远程模型上传用户私有素材 | 明确提示、本地优先、可配置是否允许上传 |

## 14. 发布里程碑

| 版本 | 预计时间 | 对用户可见的结果 |
|---|---:|---|
| R1 可解释剪辑 | 第 6～7 周 | 视频分析和 Studio 使用同一规则；能看到技法机会与证据 |
| R2 专业粗剪 | 第 11～12 周 | 支持空镜覆盖、J/L cut、环境声和音乐段落 |
| R3 闭环 Agent | 第 15 周 | Producer/Critic 最多三轮，评分、补丁和回滚可见 |
| R4 可发布闭环 | 第 17～18 周 | 成片 Critic、反馈学习、隐私、恢复和发布验证完成 |

## 15. 第一个 10 工作日执行清单

### 第 1～2 天：固定集与标注协议

- 确认 `full_vlog` 素材授权和固定路径。
- 定义 `editorial-cases.json` schema。
- 确定 Dev/Holdout/Stress 事件。
- 写出悬念、反转、空镜和切点标注示例。

### 第 3～4 天：基线 Runner

- 增加 `vlog:evaluate-editorial` 命令。
- 记录素材、规则、模型、EditPlan 和成片 digest。
- 记录素材大小、码率、分辨率、fps、codec、bit depth、存储类型和硬件档案。
- 输出读取、解码、抽帧、模型、渲染的原始耗时与归一化指标。
- 接入现有有用内容召回和脚本八维评分。
- 输出单 case 与聚合 JSON 报告。

### 第 5 天：冻结当前基线

- 每个 Dev case 运行 3 次。
- 完整性能 case 运行 3 次冷缓存、5 次热缓存；短校准片每档运行 20 次。
- 完整 case 冻结中位数/最差值，短 benchmark 冻结 P50/P90/P95。
- 生成当前版本代理。
- 完成人工操作数记录和第一轮盲测。
- 将结果写入新的 validation 文档。

### 第 6～7 天：统一评价契约

- 在 `src/types.ts` 增加目标共享类型。
- 实现 `EditorialEvaluation` 运行时校验。
- 实现维度权重、`unobservable` 归一化和程序总分。
- 写单元测试。

### 第 8 天：Rule Registry

- 解析现有 `_common`、`genre/vlog` 和 length rules。
- 校验 Rule ID 唯一性和 digest。
- 先不改 UI，输出 Registry 调试 JSON。

### 第 9 天：分析与脚本 Adapter

- 将现有 `MethodologyAudit` 适配为统一评价。
- 将现有 Script Reviewer 适配为统一评价。
- 保持旧数据可读。

### 第 10 天：验收与冻结 M1 输入

- 跑 lint、test、build。
- 对 10 份旧报告做迁移抽检。
- 比较旧/新评分差异。
- 确认评价协议本身的时间、Token 和内存开销没有突破 M0 预算。
- 冻结 `EditorialEvaluation v1` 后再进入 Evidence Graph 开发。

## 16. 最终 Definition of Done

只有同时满足以下条件，才能把“智能剪辑闭环”标记为完成：

- 固定集、Holdout 和评测命令真实存在且可复现。
- 视频分析、Producer 和 Critic 共用同一版本化 Rule Registry。
- Producer 只能使用真实素材证据，不生成任意时间码。
- 悬念、反转、伏笔和回扣都有可验证的 Setup/Payoff。
- EditPlan 支持画面与原声分离，并能执行空镜、J-cut、L-cut 和音乐段落。
- Critic 不直接改时间线，总分与硬门禁由程序重算。
- 多轮迭代最多三轮，可取消、恢复、停止和回滚。
- 脚本评价与成片评价职责分离。
- Holdout 盲测达到目标，且没有硬门禁回归。
- 每个视频任务都有工作量指纹、硬件档案、分阶段耗时、资源峰值和成本记录。
- D1～D3 支持档位使用本机校准预测耗时，最终 ETA 和实际/预测比达到性能门禁。
- 大文件使用流式处理，支持档素材无 OOM，缓存和临时空间有预检及配额。
- 同素材、同硬件、同质量的 P50/P95 性能回归没有超过允许范围。
- 用户可以查看剪辑理由、评分变化和修改记录。
- 用户反馈可撤销、可清理，不会未经验证污染全局方法论。
- 发布、隐私、备份恢复和数据清除经过真实机器验证。
