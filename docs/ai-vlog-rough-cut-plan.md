# ClipIQ AI Vlog 粗剪迭代计划

> 状态：实施中（M0-1～M5 已完成首个 Windows 11.1 闭环；M6 持续迭代）
> 适用分支基线：`feature/v2`  
> 建议实施分支：`feature/ai-vlog-rough-cut`  
> 更新日期：2026-07-26

## 1. 目标与结论

ClipIQ 从“分析视频”继续演进为“理解用户素材并生成可人工精修的 Vlog 粗剪”。

第一阶段产品出口选择：

- ClipIQ 内部维护稳定、与编辑器无关的 `EditPlan`。
- 使用 FFmpeg 生成低清预览，完成粗剪确认。
- 将确认后的方案导出为剪映草稿，交给用户完成花字、贴纸、复杂转场和最终导出。
- 剪映草稿只是导出格式，不作为 ClipIQ 的数据源或业务模型。

本阶段不引入 OpenCut、Palmier Pro、OpenChatCut 等完整编辑器。可以借鉴其镜头排序、自动重构图和 Agent 工具设计，但不接管它们的时间线、项目文件和渲染体系。

### 2026-07-25 Windows 真实素材闭环

已使用 `C:\Users\13605\Videos\郭庄` 的两段 4K HEVC/AAC 素材完成一轮真实调用，不是 mock：

| 环节 | 结果 |
|---|---|
| 远程供应商 | `sub2api` 连接通过，发现 17 个模型；`gpt-5.5` 可用 |
| 任务槽位 | 六个全局任务槽位均已分配；音频槽位为本地 `whisper-base` |
| 本地 daemon | Windows `cuda` 后端，GPU 显存上限约 12 GiB；LLM、Whisper、SenseVoice 二进制可用 |
| 素材与 Shot | 两段真实素材生成 2 个 Shot、3 个可执行候选，0 个候选被拒绝 |
| Planner | `gpt-5.5` 生成 `EditPlan`，校验通过，目标/实际时长均为 `10,000,000µs` |
| 代理预览 | H.264 720×1280 30 fps + AAC 48 kHz 双声道；FFprobe 时长 `10.026s` |
| 代理 SHA-256 | `7a811d019d5b6b3869840c3d955c63f23127aae1264c73229d397eaa51ee2b92` |
| 缓存复验 | 第二次渲染命中 3 个片段缓存，重新编码片段数为 0 |
| 剪映闭环 | 同两段素材生成隔离旧格式草稿，剪映 11.1 可发现、打开、保存、重开和手工导出 |

实测同时修复了两个只会在真实环境暴露的问题：

- OpenAI-compatible SSE 收到 `[DONE]` 后立即取消 reader 并结束，避免代理保持连接时 IPC 永久等待。
- 代理缩放不再依赖新版 FFmpeg 才支持的 `force_divisible_by`，改用兼容项目内置 FFmpeg 2018 版本的偶数尺寸表达式。
- 代理片段和硬切合并都增加输出级时长上限，并清空源 timecode 元数据；实测容器时长从 `10.405s` 收敛到 `10.026s`。

本轮证明“真实素材 → Shot → LLM Planner → 有效 `EditPlan` → FFmpeg 代理预览”最小链路可运行。证据质量仍为 `partial`：这两段素材没有带时间字幕、人物轨迹和说话人轨迹，因此不能替代完整 `full_vlog` 固定集验收。

## 2. 用户闭环

目标流程：

1. 用户将生活、旅行、工作等拍摄素材加入素材库。
2. ClipIQ 对素材完成技术质量、镜头语义、对白和事件分析。
3. 用户输入目标，例如“生成一条 60 秒周末露营 Vlog”。
4. ClipIQ 从真实 `Shot` 候选中选择镜头并生成 `EditPlan`。
5. ClipIQ 输出低清预览。
6. 用户执行保留、删除、替换、缩短、重排等粗剪反馈。
7. ClipIQ 重新生成预览并保存用户决策。
8. 用户确认后导出剪映草稿。
9. 用户在剪映中做高级包装和最终导出。

成功标准不是“能生成一个 MP4”，而是：

- 所有镜头都来自用户真实素材。
- 不出现模型虚构时间范围、引用不存在镜头等问题。
- 粗剪叙事基本成立，用户只需精修而不是推倒重剪。
- 剪映草稿可稳定打开，媒体、字幕和音轨不丢失。

## 3. 非目标

首期明确不做：

- 在 ClipIQ 内建设完整专业时间线编辑器。
- 覆盖剪映全部动画、特效、滤镜和模板。
- 解析用户在剪映中产生的所有后续修改。
- 自动生成商业可用的音乐、贴纸或字体授权。
- 让大模型直接填写任意原视频时间码。
- 首期同时支持 Vlog、口播、影视混剪、带货等所有类型。

首期只验证生活记录类短 Vlog，建议目标时长为 30～90 秒。

## 4. 当前实现差距

### P0：数据正确性

- 素材角色目前没有稳定落到 v3 `videos` 数据模型，不能继续依赖旧 `kind = asset` 推断。
- `studio_sessions` 没有完整持久化 `mainShotRatio`、方法论引用、素材引用和缺失镜头等字段。
- 已有完整分析结果中的镜头语义没有稳定沉淀到 `shots`，Studio 使用的镜头信息不足。

### P0：剪辑决策可信度

- Studio 当前传给模型的主要是素材名称、时长和镜头数量。
- 模型会直接生成时间范围，无法保证对应真实镜头。
- 当前 `shots:analyze` 主要是 FFmpeg 场景检测，失败时按固定时长切段，不等于素材语义分析。

### P1：执行与预览

- 当前没有编辑器无关的剪辑中间模型。
- 没有对镜头引用、时间范围、轨道冲突和素材路径做统一校验。
- 没有根据剪辑方案生成可观看的代理预览。

### P2：交付

- 没有剪映版本探测、草稿适配和兼容性测试。
- 没有在剪映导出失败时提供稳定的降级产物。

## 5. 核心架构

```text
Video / Analysis / Shot
          ↓
 Candidate Builder
          ↓
 LLM Planner
  只返回 candidateId + 剪辑意图
          ↓
 Deterministic Compiler
  将 candidateId 解析为真实 Shot 时间范围
          ↓
 EditPlan Validator
          ↓
 EditPlan
   ├── FFmpeg Proxy Renderer
   ├── Jianying Draft Exporter
   └── Future Exporters
```

关键边界：

- LLM 负责理解、选择和叙事规划。
- 程序负责时间计算、轨道编排、文件解析和合法性校验。
- 导出器只消费已通过校验的 `EditPlan`。
- UI 不直接拼装剪映草稿 JSON。

## 6. 建议数据模型

所有内部时间统一使用整数微秒 `*Us`，避免浮点秒累积误差。数据库现有秒字段可在读写边界转换。

```ts
export type EditPlan = {
  id: string;
  version: 1;
  sessionId: string;
  status: "draft" | "validated" | "rendered" | "exported";
  canvas: {
    width: number;
    height: number;
    fps: number;
  };
  color?: {
    lut?: {
      kind: "cube_3d";
      sourcePath: string;
      name: string;
      size: number;
      fileSize: number;
      mtimeMs: number;
      sha256: string;
    };
  };
  targetDurationUs: number;
  actualDurationUs: number;
  tracks: EditTrack[];
  transitions: EditTransition[];
  provenance: {
    goal: string;
    genre: "vlog";
    methodologyIds: string[];
    generatedAt: number;
    plannerProvider?: string;
    plannerModel?: string;
  };
  validation: {
    valid: boolean;
    warnings: EditPlanIssue[];
    errors: EditPlanIssue[];
  };
};

export type VideoClip = {
  id: string;
  shotId: string;
  videoId: string;
  sourcePath: string;
  sourceInUs: number;
  sourceOutUs: number;
  timelineInUs: number;
  speed: number;
  volume: number;
  crop?: CropSpec;
  transform?: TransformSpec;
  selectionReason: string;
  confidence: number;
};

export type CaptionCue = {
  id: string;
  startUs: number;
  endUs: number;
  text: string;
  styleId: string;
  wordTimings?: Array<{
    text: string;
    startUs: number;
    endUs: number;
  }>;
};

export type AudioClip = {
  id: string;
  kind: "original" | "voiceover" | "music";
  sourcePath?: string;
  ttsText?: string;
  anchorClipId?: string;
  timelineInUs: number;
  sourceInUs: number;
  sourceOutUs: number;
  volume: number;
  fadeInUs?: number;
  fadeOutUs?: number;
  ducking?: {
    enabled: boolean;
    targetVolume: number;
  };
  synthesis?: {
    engine: "macos-say";
    voice?: string;
    rateWpm: number;
    textDigest: string;
    synthesizedAt: number;
  };
};

export type OverlayItem = {
  id: string;
  kind: "text" | "image" | "sticker";
  assetPath?: string;
  resourceKey?: string;
  startUs: number;
  endUs: number;
  transform: TransformSpec;
  animation?: {
    in?: string;
    out?: string;
  };
};

export type EditTransition = {
  id: string;
  fromClipId: string;
  toClipId: string;
  type: "cut" | "dissolve" | "fade" | "slide";
  durationUs: number;
};
```

建议新增：

- `edit_plans`：保存内部方案、版本、校验结果和渲染状态。
- `edit_feedback_events`：保存用户对粗剪做出的删减、替换、裁切和重排。
- `export_jobs`：保存剪映或其他格式的导出状态、目标版本、产物路径和错误。
- `people`：素材库级人物实体，只保存内部 ID、可选名称、代表图和聚类状态。
- `person_appearances`：人物在某个视频、Shot 和精确时间范围内的出现记录。
- `speaker_tracks`：音频说话人轨迹。与人物实体分开保存，只有在视听证据充分时才关联。

`studio_sessions` 继续负责创作目标、素材和方法论上下文；`edit_plans` 负责可执行时间线。二者不要混为同一份 JSON。

## 7. 素材分析要求

### 7.1 复用已有结果

先将现有完整分析流程中的 `ShotContext` 映射到 `shots`，避免重复调用模型。

每个镜头至少具备：

- `startSec` / `endSec`
- 内容描述
- 景别
- 镜头运动
- 对白或自然声摘要
- 用途标签
- 缩略图

### 7.2 为粗剪补充的特征

技术质量：

- 清晰度、失焦、运动模糊
- 过曝、欠曝
- 抖动程度
- 收音质量和噪声
- 横竖屏和可裁切安全区

语义：

- 人物、地点、动作、物体
- 时间、事件和场景簇
- 情绪和精彩度
- 对白、旁白、自然声
- 重复或近重复镜头

叙事角色：

- `hook`
- `establishing`
- `action`
- `detail`
- `reaction`
- `transition`
- `emotion_anchor`
- `ending`

首期不要追求一次分析覆盖所有特征。允许采用“便宜规则先筛选，候选镜头再用视觉模型精排”的两阶段方式。

### 7.3 时间对齐证据与人物一致性

当前能力基线：

- Whisper 已返回分段级 `start / end / text`，可以回答某个时间范围内有哪些字幕。
- 本地 whisper.cpp 的 `verbose_json` 已能返回词级候选；ClipIQ 保留有效词时间和置信度，并以文本覆盖率校验。中文词元损坏或覆盖不足时仍降级为分段级，不宣称逐字帧精确。
- Sherpa-ONNX 已接入独立离线说话人分离，产出视频内匿名 `speakerId` 和精确说话区间；字幕段与词级证据在主导说话人足够明确时写入 `speakerId`。
- `ShotContext` 已有镜头起止时间、字幕分段、内容描述和代表帧。
- 已有结构化人物实体、出镜区间、说话人轨迹和跨素材身份聚类的数据契约、持久化与保守匹配策略。
- 已接入 YuNet 检测/关键点、SFace 128 维特征、单素材连续跟踪和保守跨素材聚类；清晰正脸在最小固定正负样本中可复用同一 `personId`，不同人物未发生自动误合并。
- 分析同步已将 `AnalysisNode` 与 Shot 的时间交集持久化为 `eventSegments`；能形成 Shot 内部边界时标为分段级，否则明确降级为 Shot 级。
- Candidate Builder 已将分段事件、字幕、人物出镜和说话人轨迹按全部起止边界合成为连续 `alignedSegments`；Planner 和 `EditPlan` 使用同一份时间片证据，验证见 [`aligned-material-evidence-validation.md`](./aligned-material-evidence-validation.md)。
- 每个人物出镜区间同时保存归一化人脸焦点范围；`EditPlan` 在焦点可完整容纳时生成横竖屏裁切，多人跨度过大或焦点缺失时保持等比缩放留边。
- 未知人数聚类采用避免误合并的保守参数，可能把同一人拆成多个匿名 speaker；当前不做跨素材声纹复用，也不自动把 speaker 等同于同屏人物。
- 侧脸、遮挡、相似人物和跨设备样本还需扩大固定集，低质量人脸继续保持匿名。

写入 `shots` 的剪辑证据至少包含：

```ts
type ShotEventSegment = {
  startSec: number;
  endSec: number;
  summary: string;
  granularity: "shot" | "segment";
  source: "analysis_node" | "shot_description";
  sourceNodeId?: string;
  confidence?: number;
};

type ShotTranscriptSegment = {
  startSec: number;
  endSec: number;
  text: string;
  speakerId?: string;
  words?: Array<{
    text: string;
    startSec: number;
    endSec: number;
    speakerId?: string;
  }>;
};

type TranscriptEvidence = {
  granularity: "segment" | "word";
  segments: ShotTranscriptSegment[];
};

type PersonAppearance = {
  id: string;
  personId?: string;       // 无可靠身份向量时保持为空；不确定匹配时新建自动人物而非误并
  videoId: string;
  shotId: string;
  trackId: string;         // 单素材内连续跟踪 ID
  startSec: number;
  endSec: number;
  confidence: number;
  thumbnailUrl?: string;
  focusBounds?: {           // 归一化人脸轨迹联合框，供可追溯重构图使用
    x: number;
    y: number;
    width: number;
    height: number;
  };
  speakingConfidence?: number;
};

type VideoClipEvidenceSegment = {
  startUs: number;
  endUs: number;
  eventSummary?: string;
  eventGranularity?: "shot" | "segment"; // segment 有节点内部边界；shot 是明确降级
  subtitleText?: string;
  transcriptGranularity?: "segment" | "word";
  visiblePeople: Array<{
    appearanceId: string;
    trackId: string;
    personId?: string;       // 只保留可信或人工确认的跨素材身份
  }>;
  activeSpeakers: Array<{
    trackId: string;
    speakerId: string;
    personId?: string;       // 只保留已有可靠关联，不由同时出镜猜测
  }>;
};
```

人物识别分三层，不能让视觉 LLM 直接决定“这是同一个人”：

1. 单素材内做人脸检测和连续跟踪，生成 `trackId` 和出现时间范围。
2. 对清晰人脸生成本地特征向量，在素材库范围聚类为稳定 `personId`。
3. 低置信度候选保持未归并，允许用户命名、合并和拆分人物；人工决策优先于自动聚类。

说话人身份与出镜人物身份分开处理：

- 音频 diarization 先产生独立 `speakerId`。
- 只有口型活动、同时间出镜和声纹等证据达到阈值时，才把 `speakerId` 关联到 `personId`。
- 画外音、背影、遮挡和多人同框场景允许保持未知，不能强行匹配。

隐私与降级：

- 人脸特征默认只保存在本机，不上传给通用视觉模型。
- 无清晰人脸时，只做单素材内的服装/身体轨迹辅助，不用于跨素材自动合并。
- 不确定身份以多个匿名人物保留；“少合并”优先于把不同人物误并为同一个人。

## 8. LLM 剪辑规划契约

模型输入必须包含真实候选镜头，至少提供：

- `candidateId`
- `shotId`
- 所属 `videoId`
- 真实起止时间
- 时长
- 描述
- 技术质量分
- 精彩度
- 叙事角色
- 对白摘要
- 精确字幕分段
- `personId` / 人物出现区间（存在且置信度足够时）
- 事件或场景簇
- 缩略图或代表帧（视觉模型场景）

模型输出只能引用候选 ID：

```json
{
  "structure": [
    {
      "section": "hook",
      "targetDurationSec": 4,
      "clips": [
        {
          "candidateId": "shot_123::1200000-3700000",
          "reason": "露营失败的反差画面，适合作为开场"
        }
      ]
    }
  ],
  "voiceover": [
    {
      "afterCandidateId": "shot_123::1200000-3700000",
      "text": "本来以为今天会很顺利。"
    }
  ]
}
```

禁止模型输出：

- 本地文件路径
- 不存在的 `candidateId`
- 任意 `sourceIn/sourceOut`
- 剪映资源 ID
- 最终轨道坐标

当模型返回非法引用时，应先尝试结构化修复；仍非法则中止生成并显示明确错误，不能静默替换成随机镜头。

## 9. EditPlan 编译与校验

编译器负责：

- 将 `candidateId` 解析为真实 `shotId`、素材路径和固定时间范围。
- 根据目标时长裁切镜头，但不得越过原 Shot 边界。
- 处理相邻镜头、转场占用时间和音频衔接。
- 根据画布方向生成初始裁切建议。
- 把配音、字幕、音乐和贴图放到确定轨道。

校验器至少检查：

- 所有 `videoId`、`shotId` 均存在。
- 所有素材路径存在且可读。
- `sourceInUs < sourceOutUs`。
- 时间范围不超出视频和 Shot 边界。
- 时间线上没有非预期空隙或重叠。
- 转场两端存在足够画面余量。
- 实际时长与目标时长偏差在允许范围内。
- 字幕和音频没有负时间或越界。
- 输出画布、帧率和素材编码可被目标导出器处理。

建议目标时长容差：

- 30～90 秒短 Vlog：`±5%`
- 如果素材不足，允许短于目标，但必须将原因写入 `validation.warnings`。

## 10. 分阶段实施

### M0：数据地基修复

任务：

- [x] 明确 v3 素材归属：优先使用素材收藏夹或显式 `video_role`，不再通过 `account_id` 推导。
- [x] 修复 Library 和 Studio 重启后素材消失问题。
- [x] 内容分析与完整分析结束时将 FFprobe 的时长、宽高和方向通过 video repo 完整回写，避免账号竖屏素材重启后回落成默认横屏。
- [x] 扩展 `studio_sessions` 持久化契约，保存素材、方法论、缺失镜头等完整上下文；Studio 异步载入已保存会话时按会话 ID 回填目标、平台、时长、方法论和素材，不覆盖同一会话内正在编辑的草稿。
- [x] 将完整分析产生的真实镜头语义写入或同步到 `shots`。
- [x] 在 `shots` 保留原始字幕分段时间、音频摘要和镜头事件描述，不再只存拼接文本。
- [x] 为数据库 migration、row mapper 和 upsert 补测试。

验收：

- 素材导入后重启应用仍在素材库和 Studio 可见。
- Studio 保存后重启，选择的素材、方法论、步骤和缺失镜头不丢。
- 每个被用于剪辑的 Shot 都能追溯到真实视频和时间范围。
- 每个有对白的 Shot 能读回原始字幕分段及其起止时间。

### M0-3：时序证据与人物身份地基

任务：

- [x] 验证当前 Whisper 后端的词级时间戳能力；不支持时保留 segment 级精度并显式标记。
- [x] 评估现有 Whisper 的说话人分离能力，确认当前不能产出通用多人 `speakerId`。
- [x] 保留 whisper.cpp 词级候选时间和置信度；文本覆盖不足的分段自动降级。
- [x] 接入 Sherpa-ONNX 独立本地说话人分离后端，产出视频内 `speakerId` 与字幕段/词级归属，不与人物 ID 强绑定；验证见 `docs/speaker-diarization-validation.md`。
- [x] 建立 `people / person_appearances / speaker_tracks / person_identity_events / person_identity_constraints` 本地数据层。
- [x] 建立保守的跨素材人物原型匹配策略；阈值由具体模型和固定测试集标定。
- [x] 建立可插拔人脸分析 Provider 契约和生产模型许可门禁。
- [x] 建立确定性单素材轨迹构建器；无向量时不跨 Shot 猜测同一人物。
- [x] 建立人物分析编排器；Provider 未就绪或异常时不覆盖旧人物证据。
- [x] 新增 YuNet 单素材人脸检测与连续跟踪，按 1 秒证据窗口保存 `person_appearances`；长素材最多 900 帧并显式降采样。
- [x] 新增 SFace 本地人脸特征与跨素材聚类，生成稳定 `personId`；最小正负样本验证和阈值记录见 `docs/person-identity-sface-validation.md`。
- [x] 在素材库人物管理 UI 支持命名、合并、按出镜区间拆分，以及人工关联/取消关联说话人。
- [x] 建立说话人到人物的保守关联器；只接受声明独立口型活动模型的证据，身份/覆盖/主导性不足时保持未知并输出审计原因。
- [x] Candidate Builder 可按人物、说话人、事件、对白和素材内时间范围检索真实 Shot。
- [x] 将事件、字幕、出镜人物和说话人按微秒边界对齐为连续素材时间片，写入 Planner 输入和 `EditPlan`；镜头裁切后同步重建并校验完整覆盖。

验收：

- 同一素材中，同一人物跨多个相邻镜头保持一致 `trackId`。
- 固定测试素材中，同一人物跨视频可归到同一 `personId`；不同人物不发生错误自动合并。
- 多人同框、背影、遮挡和画外音可以保持未知，不因缺证据被强行关联。
- 任一说话人轨迹都能回到 `videoId / speakerId / startSec / endSec`；混合说话或主导证据不足的字幕段不强填 `speakerId`。
- 任一人物出现记录都能回到 `videoId / shotId / startSec / endSec` 和代表图。
- Planner 输入只使用达到置信度阈值或经人工确认的人物身份。

### M1：真实候选与剪辑规划

任务：

- [x] 新增 Vlog 候选镜头构建器。
- [x] 增加基础质量评分和重复镜头过滤。
- [x] 将 `prompts/methodology/genre/vlog.md` 的规则转成 planner 可消费的约束。
- [x] 新增真实候选 Planner 后端契约：模型只输出 `candidateId`、剪辑意图和置信度。
- [x] 长 Shot 按字幕、人物和说话人证据边界生成最长 6 秒的确定性子镜头候选；同一 Shot 可选择多个不重叠窗口，验证见 [`subshot-candidate-validation.md`](./subshot-candidate-validation.md)。
- [x] 将 Studio UI 从旧 `generateSteps` 切到 `generateEditPlan`，移除猜测时间段的旧契约和启发式 fallback。
- [x] 新增确定性编译器，禁止模型直接生成时间段。
- [x] 新增 `EditPlan` schema、版本号和校验器。
- [x] 新增 `edit_plans` repository 和 IPC，整份保存可执行方案。
- [x] 保存 planner 输入摘要、输出和模型信息，便于复现问题。

验收：

- 连续运行相同固定输入时，不出现非法镜头引用。
- 输出中的每个镜头都能在素材库定位和预览。
- 生成失败时提供可解释错误，不退化为猜测时间段。
- 60 秒目标样例的时长误差不超过 5%，或明确提示素材不足。

### M2：FFmpeg 代理预览

任务：

- [x] 根据 `EditPlan` 生成统一规格的低清代理素材。
- [x] 支持画面裁切、排序、硬切、叠化和淡化。
- [x] 支持原声、配音、BGM、音量和基础 ducking。
- [x] 支持 SRT 字幕烧录或外挂预览；当前内置 FFmpeg 缺少 `subtitles/libass` 时自动降级为外挂 SRT。
- [x] 支持加载经过结构校验的 3D `.cube` LUT；代理预览与最终 MP4 在拆分前景/背景前应用同一 LUT，LUT 文件变化会让片段缓存失效。
- [x] 显示渲染进度，支持取消和失败重试。
- [x] 缓存未变化的代理片段，避免每次全量重编码。

建议首期代理规格：

- 720p
- H.264
- AAC
- 固定帧率
- 输出只用于预览，不作为最终高质量成片

验收：

- 30～90 秒固定样例可稳定生成并播放。
- 画面、配音、字幕的同步误差不超过 100ms。
- 用户取消后任务状态和临时文件可正确收敛。
- 修改单个镜头后可以复用未变化片段缓存。

### M3：ClipIQ 内粗剪反馈

首期不做自由时间线，只做结构化编辑：

- [x] 保留/删除镜头。
- [x] 替换为候选镜头。
- [x] 调整镜头前后顺序。
- [x] 缩短镜头。
- [x] 修改字幕。
- [x] 修改旁白并只重新合成对应音频；使用镜头锚点保持重排一致，未合成或合成失败时代理预览明确跳过并保留 warning。验证见 [`voiceover-synthesis-validation.md`](./voiceover-synthesis-validation.md)。
- [x] 开关相邻镜头的硬切/叠化。
- [x] 加载、更换和移除 3D `.cube` LUT。
- [x] 重新生成预览。
- [x] 每次操作生成不可变的新 `EditPlan` revision，并支持撤销到父版本。

每次操作记录到 `edit_feedback_events`：

- 操作类型
- 原镜头和新镜头
- 修改前后时间
- 所属 `EditPlan` 版本
- 操作时间

验收：

- 用户修改不会污染原始素材和 Shot。
- 每次修改产生新的可回滚 `EditPlan` 版本。
- 可以统计模型选择被保留、删除和替换的比例。

### M4：剪映兼容性 Spike

当前 Spike 记录见 [`jianying-compatibility-spike.md`](./jianying-compatibility-spike.md)。2026-07-25 已在 Windows 剪映专业版 `11.1.0.14287` 用 `C:\Users\13605\Videos\郭庄` 真实素材完成富内容闭环：旧格式明文草稿可发现、打开、升级保存、完全退出后重启重开，并导出带原声、环境音床、中文 TTS 旁白、字幕、标题、叠化和 PNG 贴图的 4K HEVC/AAC 成片。2026-07-26 已补齐源素材缺失诊断、原子落位和带 SHA-256 的导出清单，并将该精确 build 加入验证矩阵。

- [x] 只读探测剪映 / CapCut 的安装位置、bundle/version、已有草稿根目录和权限。
- [x] 未进入真机验证矩阵的版本保持 `exporterReady = false`。
- [x] 通过 IPC 和 `npm run vlog:probe-editing-app -- --json` 输出同一份机器可读报告。
- [x] 建立真机 Spike 报告契约和 `vlog:validate-jianying-spike` 门禁；应用身份、隔离草稿、固定 fixture、九项检查及本地证据 SHA-256 必须全部复核通过。
- [x] 支持矩阵要求 `bundleId / version / build / reportId / testedAt` 完整匹配，不能只凭版本号解锁 exporter。

在正式接入前，用目标机器和目标剪映版本验证以下固定用例：

1. 两段视频裁切、排序并打开草稿。
2. 增加原声、BGM 和配音。
3. 导入中文字幕。
4. 增加一种转场和一个自定义图片贴图。
5. 重启剪映后重新打开、保存并手工导出。

对候选实现分别记录：

| 方案 | 评估重点 |
|---|---|
| `capcut-cli` | Node/Electron 接入成本、目标剪映版本兼容性、草稿路径和资源复制 |
| `pyJianYingDraft` | 功能覆盖、macOS 生成草稿限制、新版草稿兼容性 |
| 自建 exporter | 最小草稿结构是否可控、后续维护成本 |

Windows 11.1 首轮结果：

- `pyJianYingDraft 0.3.0` 的 `new_version = 110.0.0` 明文草稿可被 11.1 直接导入。
- 剪映首次打开会自行补充项目文件并重写草稿，ClipIQ 不需要解析新版加密草稿。
- `scripts/create-jianying-rich-spike.py` 生成的 6 轨组合草稿已验证 BGM、旁白、字幕、标题、叠化、PNG 贴图和关键帧均可进入最终成片。
- 正式实现采用单向新建草稿、临时目录校验后原子落位、每次生成唯一 ID；ClipIQ 的 `EditPlan` 保持唯一事实源。
- [x] 源素材缺失时在写入剪映前停止并列出路径。
- [x] 生成 `clipiq-export.json`，记录计划、轨道数量、源文件数量和草稿 SHA-256。
- [x] 精确目标 `com.lemon.lv / 11.1.0 / 11.1.0.14287` 已写入 `VERIFIED_EDITING_APP_TARGETS`。

Spike 通过条件：

- 五个固定用例全部能被剪映识别。
- 重启后草稿仍可打开。
- 路径包含中文、空格时可用。
- 源素材移动或缺失时有明确诊断。
- 失败不会覆盖用户现有草稿。

如果目标剪映版本无法稳定生成草稿，M5 不进入正式实现，先使用导出素材包降级。

### M5：剪映草稿导出

首期支持：

- [x] 视频裁切、变速、音量和排序。
- [x] 原声、BGM、TTS 配音；重叠音频自动拆分轨道。
- [x] 基础字幕和字幕样式；重叠字幕自动拆分轨道。
- [x] 硬切、叠化和音频淡入淡出；未支持转场明确降级。
- [x] 自定义图片与文字叠加层。
- [x] 草稿名称、默认封面和基础画布设置。
- [x] 导出前精确版本、草稿根目录、权限和源文件探测。
- [x] 原子导出、SHA-256 清单和错误诊断。
- [x] 检测 EditPlan 外部 LUT 并明确提示剪映旧格式草稿不会携带该 LUT，避免把降级结果误报为完整导入。

复杂效果策略：

- 优先维护少量经过验证的剪映模板。
- ClipIQ 的 `resourceKey` 映射到模板槽位。
- 不在业务逻辑中散落硬编码剪映资源 ID。

降级产物：

- [x] 在剪映真机 Spike 未通过时，原子导出不覆盖已有目录的可移植素材包。
- [x] 素材包内 `EditPlan` 使用相对路径，并为每个文件记录 SHA-256、大小和引用项。
- [x] 素材包携带 LUT 文件并改写为相对路径；FCPXML 不自动应用 LUT 时写入显式 warning。
- [x] 缺少已合成旁白、模板贴图或代理预览时生成明确 warning，不伪造资源。

```text
export-package/
├── edit-plan.json
├── timeline.fcpxml
├── manifest.json
├── captions.srt
├── media/
├── audio/
├── overlays/
└── preview.mp4
```

验收：

- 草稿时间线与 ClipIQ 预览的镜头顺序和裁切一致。
- 字幕、配音时间误差不超过 100ms。
- 导出只创建新草稿，不覆盖已有项目。
- 不支持的效果有明确提示，并可降级为硬切或静态贴图。

### M6：效果增强

只在 M0～M5 稳定后继续：

- [x] 节拍检测和卡点：Studio 已接入本地 BGM 选择、FFmpeg PCM 解码、`energy-onset-v1` 节拍网格和置信度降级；用户逐个确认后，以不超过 5% 的轻微变速将硬切精确落到节拍，每次生成可撤销的 `EditPlan revision`。验证见 [`audio-beat-analysis-validation.md`](./audio-beat-analysis-validation.md)。
- [x] 基于人物焦点的横竖屏智能重构图；多人无法完整容纳或无可靠焦点时降级为留边。
- [x] 情绪段落驱动的 BGM 切换：Planner 基于候选窗口的真实事件、字幕和剪辑作用输出镜头级剪辑情绪，确定性编译为连续且最多 4 段的 `emotionSegments`；Studio 可选择 1 首全片 BGM，或按段落顺序选择等量音频，代理预览逐段裁切、淡入淡出、延迟和混音。当前不伪装自动识别歌曲情绪，验证见 [`emotion-bgm-validation.md`](./emotion-bgm-validation.md)。
- [x] 字幕关键词高亮：词级时间与镜头事件语义共同生成可追溯 `CaptionCue.highlights`，ASS 代理烧录显示强调色；句级字幕、人工改文和无 libass 环境均有明确降级，验证见 [`caption-keyword-highlight-validation.md`](./caption-keyword-highlight-validation.md)。
- [x] 贴纸和花字模板：建立三个版本化中立模板（重点花字、注释花字、闪光贴纸），以镜头 ID 和微秒偏移锚定，支持结构化添加、移除及 revision；FFmpeg/ASS 真实烧录，素材包携带模板清单，未知模板明确降级，且不写入未经验证的剪映资源 ID。验证见 [`overlay-template-validation.md`](./overlay-template-validation.md)。
- [x] 多版本粗剪对比：复用同一批真实候选和证据，分别生成“叙事均衡 / 节奏优先 / 人物优先”三个方向；candidateId 顺序签名阻止重复方案伪装成对比，整组计划原子持久化，Studio 可切换后分别预览和调整。验证见 [`vlog-variant-comparison-validation.md`](./vlog-variant-comparison-validation.md)。
- [x] FCPXML 1.10 粗剪时间线导出：素材包内生成 `timeline.fcpxml`，保留视频裁切、排序、恒定变速和有文件的音轨；字幕、贴图、人物裁切及未验证转场均显式降级，验证见 [`fcpxml-export-validation.md`](./fcpxml-export-validation.md)。
- [x] 将词级字幕（存在时）、人物出镜区间和说话人区间完整传入候选，并以连续对齐时间片写入 `EditPlan`。
- [x] 为每次 Planner 输入生成并持久化分析证据质量报告，缺失能力不伪装为可用。
- [x] Studio 显示语义覆盖、字幕粒度、人物一致性和说话人分离状态。
- [x] 将 Shot 内分析节点规范化为可追溯事件时间段；Planner 区分 `event@segment` 和 `event@shot`，验证见 [`event-semantic-quality-validation.md`](./event-semantic-quality-validation.md)。
- [x] 建立程序化 Vlog 质量评估器，覆盖候选/时间越界、预览和剪映尝试、人物 pair 指标及编辑反馈；未实测项保持 `null`。
- [x] 建立仓库外真人固定集的 manifest、FFprobe 校验和身份真值转换；真实素材未到位时不伪造评估结果，见 [`vlog-evaluation-dataset.md`](./vlog-evaluation-dataset.md)。
- [x] 将完整 Vlog 质量集与人物身份 bootstrap 集分开验收；人物集通过不能替代横竖屏、事件角色和负样本完整的粗剪固定集。
- [x] 用本机既有素材建立首个人物身份 bootstrap：18 条 / 25.2 分钟，主人物跨 8 条素材并含 10 个不同人物负例；文件与覆盖校验通过。
- [x] 用生产 YuNet → SFace → Tracker → Assignment 链路标定跨素材身份阈值：`0.5` 下同人物 pair 召回 `75%`、错误合并 `0`、精确率 `100%`；侧脸低头保持独立簇。

## 11. 首个可交付 MVP

MVP 场景：

> 用户选择 5～20 条生活素材，输入“做一条 60 秒周末记录”，ClipIQ 生成一版带原声、旁白、基础字幕和简单转场的粗剪预览；用户可以删、换、重排镜头；确认后导出剪映草稿。

MVP 必须具备：

- 只从真实 Shot 选镜头。
- 生成并持久化 `EditPlan`。
- FFmpeg 预览。
- 基础结构化调整。
- 剪映草稿导出或明确的兼容性降级。

MVP 可以暂缓：

- 自动贴纸选择。
- 复杂花字。
- 自动检索并推荐匹配情绪的音乐素材。
- 智能运镜。
- 自动学习剪映内的后续修改。

## 12. 测试素材与评估口径

建立固定、可重复的本地测试集：

- 10～20 条生活记录视频。
- 同一事件包含全景、人物、动作、细节、反应镜头。
- 包含模糊、抖动、重复、无声、强噪声等负样本。
- 包含中文路径、空格路径、横竖屏混合。
- 同一人物至少出现在 3 条不同素材中，并包含换衣、侧脸和光照变化。
- 包含多人同框、背影、遮挡、画外音和不同人物外观相似的负样本。
- 素材总时长建议 10～30 分钟。

固定集契约和校验命令：

```bash
npm run vlog:validate-dataset -- /absolute/path/to/dataset/manifest.json
```

manifest 示例、路径规则和人物真值映射见 [`vlog-evaluation-dataset.md`](./vlog-evaluation-dataset.md)。真人视频及人物标注保存在仓库外；当前只完成契约和自动校验，真实固定集仍待建立。

每次迭代固定评估：

技术正确性：

- 非法镜头引用率：目标 `0%`
- 时间越界率：目标 `0%`
- 预览成功率：目标 `100%`
- 剪映草稿可打开率：通过 Spike 后目标 `100%`
- 字幕分段时间越界率：目标 `0%`
- 事件语义分段时间越界率：目标 `0%`
- 人物错误自动合并数：固定测试集目标 `0`
- 跨素材同人物召回率：单独记录，不以降低错误合并为代价追求高召回
- 分析证据报告：记录语义覆盖率、字幕粒度/越界数、可信人物区间、跨素材人物数和说话人关联数
- 程序化评估器：已落地 [`vlog-quality-evaluator.ts`](../electron/editing/vlog-quality-evaluator.ts)，口径与未实测降级见 [`event-semantic-quality-validation.md`](./event-semantic-quality-validation.md)

粗剪质量：

- 用户保留镜头比例
- 用户重排镜头比例
- 用户替换镜头比例
- 首次生成到可接受版本所需操作次数
- 是否具备明确开场、事件发展、情绪锚点和收尾

第一版不要用“模型觉得好不好”作为唯一评估。用户真实编辑动作才是主要质量信号。

## 13. 风险与应对

### 剪映草稿格式不稳定

应对：

- 内部只认 `EditPlan`。
- exporter 版本化。
- 每个支持的剪映版本维护兼容性记录。
- 默认创建新草稿。
- 始终提供导出素材包降级。

### 过早做效果，粗剪仍不可用

应对：

- M0～M3 只关注选对镜头、叙事顺序和时间正确性。
- 贴纸、花字和复杂转场不能阻塞 MVP。

### LLM 输入过大或成本过高

应对：

- 先用规则和 embedding 初筛。
- 按事件簇分组，只把 Top-K 候选交给 planner。
- 使用缩略图和结构化摘要，不把全部视频帧直接输入。

### 用户在剪映中的修改无法回流

应对：

- 在导出前完成 ClipIQ 内粗剪确认。
- 记录 ClipIQ 内所有编辑反馈。
- 暂不承诺完整导入新版剪映草稿。

### 音乐、字体、贴纸版权

应对：

- 首期只使用用户本地资源和明确可用的内置资源。
- 资源记录来源和授权信息。
- 不自动抓取未知版权素材。

## 14. 建议代码边界

建议逐步建立以下模块，实际文件名可随 Electron TS 迁移调整：

```text
src/
├── types/
│   └── edit-plan.ts
├── screens/
│   └── StudioScreen.tsx
└── queries/
    └── edit-plans.ts

electron/
├── editing/
│   ├── candidate-builder.ts
│   ├── analysis-shot-sync.ts
│   ├── vlog-planner.ts
│   ├── edit-plan-compiler.ts
│   ├── edit-plan-validator.ts
│   ├── proxy-renderer.ts
│   └── exporters/
│       ├── exporter.ts
│       ├── jianying-exporter.ts
│       └── package-exporter.ts
├── identity/
│   ├── face-analysis-provider.ts
│   ├── face-tracker.ts
│   ├── person-frame-sampler.ts
│   ├── person-analysis-pipeline.ts
│   ├── person-clusterer.ts
│   ├── person-identity-assignment.ts
│   ├── sface-embedder.ts
│   ├── yunet-provider.ts
│   └── speaker-linker.ts
└── migrations/
    └── ...
```

约束：

- 新增 IPC 时以 `electron/preload.cjs` 的 `CHANNELS` manifest 为唯一源。
- preload 继续保持只 `require("electron")`。
- 新 Electron 业务模块优先写 TypeScript，通过无后缀 `require` 接入。
- 数据库 migration 必须可重复执行，并补旧数据回填测试。
- FFmpeg 命令生成与执行分离，便于单测参数和时间线。

## 15. 实施顺序

推荐按以下 PR 边界推进：

1. `M0-1`：素材归属和 Studio 持久化修复。
2. `M0-2`：分析结果到 `shots` 的统一同步。
3. `M0-3`：时序证据、人物轨迹和跨素材身份地基。
4. `M1-1`：`EditPlan` schema、编译器和校验器。
5. `M1-2`：真实 Shot 候选和 Vlog planner。
6. `M2`：FFmpeg 代理预览。
7. `M3`：ClipIQ 内结构化粗剪反馈。
8. `M4`：剪映兼容性 Spike。
9. `M5`：正式剪映导出器。

每个 PR 独立迁移、独立测试、可独立回滚。不要在同一 PR 同时修改素材数据模型、LLM prompt、FFmpeg 渲染和剪映草稿格式。

## 16. 开工检查清单

- [x] 从 `feature/v2` 创建 `feature/ai-vlog-rough-cut`。
- [ ] 保留当前工作区中与本计划无关的未跟踪图标文件。
- [x] 先完成 M0 数据迁移设计，再动 Studio 生成逻辑。
- [ ] 建立一套固定 Vlog 测试素材。
- [x] 固定素材 manifest、真实文件探测与人物真值转换可重复执行。
- [x] 确认首个目标剪映版本及其安装环境：Windows 剪映专业版 `11.1.0.14287`。
- [x] M4 通过前，不将某个第三方草稿库写死为正式依赖；当前依赖中未加入 `capcut-cli` / `pyJianYingDraft`，正式 exporter 仍由真机报告门禁锁定。

## 17. 2026-07-25 郭庄长片验证结论

已用三条 4K HEVC 10-bit 郭庄素材完成真实长片路径，不再只以短 smoke 作为结论：

- 分析代理：按源文件指纹缓存，场景检测、关键帧和人物采样共用代理时间轴；
  原片始终作为最终渲染和导出的 source of truth。
- 分层规划：当目标时长不少于 90 秒且候选足够时，先让模型只输出章节、
  章节目的和候选 ID，再让逐镜 Planner 在该大纲内排镜；解析器会删除未知和
  重复候选，模型不能生成文件路径或自造时间范围。
- 本轮输出：36 个合格候选 → 19 个 Planner 候选 → 6 章故事大纲 →
  19 个主镜头 → 105 秒横屏成片计划，实际时长与目标误差 `0%`。
- Windows 旁白：本地合成已从仅支持 macOS `say` 扩展为 Windows SAPI；
  通过 Base64 `EncodedCommand` 传入文本和路径，不经过 shell 字符串插值，
  不需要新的 API Key。
- 模型 daemon：Windows 不再只依赖环境变量判断后端，而是调用
  `nvidia-smi`/ROCm 探测并选择匹配的 runtime 资源；本机交叉编译后的真实
  `hardware` 输出为 `backend: cuda`、显存上限 `12,878,610,432` bytes、
  `speedConstant: 220`。
- 剪映 11.1：`pyJianYingDraft 0.3.0` 的明文旧草稿可由新版打开并升级；
  富内容 Spike 已验证 6 轨、两段真实 4K 素材、原声、BGM、中文旁白、字幕、
  标题、叠化、PNG 贴图和关键帧，完全退出重启后仍可打开并导出。

本轮仍不把剪映正式 exporter 标记为 ready：还缺源素材移动/缺失诊断和九项
机器可读证据报告。这个门禁不影响 ClipIQ 长片分析、规划和预览已经可用。

最终 `EditPlan` 的烧录字幕预览已成功生成并完整解码：
`105.134s / 1280×720 / 30fps / H.264 + AAC / 19 clips`，SHA-256 为
`a526889ea9393ff0a80bdbb723d190c9f8dfcc3c6ef6231e6acdbe1758396b61`。

## 18. 2026-07-25 有用内容召回与真实成片迭代

“至少使用 80% 素材”已收紧为可验证的内容指标，而不是文件覆盖率：

```text
usefulContentRecall =
  成片覆盖的去重有用源区间时长
  /
  独立内容裁判冻结的全部去重有用源区间时长
```

- 内容裁判在 Planner 之前逐候选标注 `essential / useful / filler / reject`，
  并给出候选内的精确有用区间；清单冻结后以 SHA-256 digest 绑定整个迭代链。
- 重复候选或重叠区间只计一次，成片重复使用同一区间不能提高召回率。
- `filler / reject` 不进入分母，也不能为了凑覆盖率进入 Planner 候选池。
- 若目标片长不足以容纳 80% 有用内容，生成入口会延长目标时长或明确报
  `USEFUL_RETENTION_INFEASIBLE`，不会缩小分母伪装达标。
- 文件数和“每个文件用了多少”只可作为诊断，不是质量门禁。

郭庄三条长素材的冻结清单 digest 为
`01130845c86023d8146a33fd0b99088f303ee806cff962967a761ab0f19b16b7`：

- 36 个候选中 27 个有独立有效内容，共 `139.885498s` 去重有用时长。
- 80% 所需时长为 `111.908399s`，原 105 秒目标因此自动延长。
- 基线版 `edit-99bc9b2d-342c-4bf7-b473-8cfa8bd9efa5` 实际保留
  `111.908399s`，召回率 `0.8000000043`，无 filler 浪费和重复浪费。
- 实际预览为 `112.000s / 720×1280 / 30fps / H.264 + AAC`，SHA-256
  `b662ee430dccaa59ce9b8c390dade7c0cfbd047d48a35c7499b46a58bbe5934b`。

以下“先渲染再看片”的链路保留为研发期 A/B 与回归诊断，不再作为 Studio
正式出片的默认门禁。它用于检查编码、字幕烧录、混音等成片层问题：

1. 烧录字幕并渲染真实 MP4，按文件 SHA 建立不可混淆的评价目录。
2. 成片观察 Agent 对混合后音轨做转写，并从正常帧率视频中抽取 28 个观察点，
   分批看图后输出带时间码的客观内容分析；观察点数量不是成片总帧数。
3. 与 Planner 分离的 Reviewer 只读取成片观察、真实 clip/candidate ID 和冻结清单，
   输出八维评分、带证据的问题和下一轮重剪指令。
4. 重剪 Agent 生成新的完整 EditPlan revision，再渲染和复析；只有 80% 硬门禁
   不退化、总分不下降且单维回退不超过阈值时才晋级，否则回滚到当前最佳版。

本轮从基线版生成了候选版
`edit-86d8a26c-d760-4d19-9186-a9ad45e6e8ca`。候选版仍满足
`0.8000000043` 的有用内容召回率。第一层自动 Reviewer 给出 `51.0`，低于基线的
`65.4`，迭代运行
`edit-iteration-5b91eb3b-75f9-4932-9604-dd3fe8fb47d7`
因此先拒绝候选版并回滚。

随后独立盲评 Agent 实际用 FFprobe/FFmpeg 检查两份成片、完整解码并复核时间码，
发现自动 Reviewer 的两项关键证据错误：`28` 是评价抽样帧数，不是视频总帧；
候选版也并非“没有字幕/没有离场”，而是在 `01:18.194–01:27.194` 明确烧录
“我们现在要离开古装了”。盲评 Agent 的加权结果为：

- 基线版：`69.6`。
- 候选版：`74.1`，实际 3361 帧、30fps，叙事闭环和结尾更完整。

在同样通过 80% 硬门禁的前提下，候选版因此被人工证据层重新激活为当前最佳版：
`edit-86d8a26c-d760-4d19-9186-a9ad45e6e8ca`。

当前最佳预览：

```text
C:\Users\13605\AppData\Roaming\clipiq\editing\edit-86d8a26c-d760-4d19-9186-a9ad45e6e8ca\preview-3e79b949d8f239f3.mp4
SHA-256: 5daebaa08efb4229364fb3c539b14096ce832dc9c45ca8c18fce1b8b64280602
```

当前未宣称质量验收通过：两版仍需要人工校正字幕和对白混音；最佳版还应压缩
`01:18–01:34` 的重复离场/蓝天描述，并在等时长替换下保持 80% 召回。闭环已能
真实渲染、看片、评分、重剪、回滚和由独立证据纠正误判，但第一层 Reviewer
与 Planner 当前使用同一远端 provider/model，模型独立性标记为 `weak`；达到目标分
后仍要求不同模型或人工盲评确认。

## 19. 2026-07-26 正式接入：脚本先复审，定稿后渲染

Studio 的正式流程改为脚本优先：

1. 完整分析会话选择的所有素材，冻结 `essential / useful / filler / reject`
   清单，并记录每个文件采用或不采用的具体理由。
2. Planner 基于冻结清单生成完整结构化剪辑脚本（镜头顺序、源区间、字幕、
   旁白、转场、章节和素材审计）。
3. 软件内 `complex_text` 任务槽模型只读取结构化脚本和冻结清单，不读取或评价
   尚未渲染的视频。
4. Reviewer 对叙事结构、时间连贯性、素材覆盖、片段选择、节奏计划、对白字幕、
   开头结尾和可执行性八个维度评分，并返回引用真实
   `clipId / candidateId / videoId` 的修改指令。
5. 重剪 Agent 最多执行 3 轮完整脚本重写。只有有用内容召回和可执行性门禁不退化、
   总分不下降且没有严重问题的版本才晋级；否则保留当前最佳脚本。
6. 脚本定稿后才允许按画布原始分辨率导出正式 MP4（最高 4K，代理预览仍为
   720p）。画幅不一致的素材使用模糊背景填充，最终音频统一到
   `-16 LUFS / -1.5 dBTP / LRA 11`。

每轮脚本复审按脚本 SHA-256 保存：

```text
editing/<planId>/evaluations/script/<scriptSha256>/
  script.json
  review-raw.json
  review.json
```

Studio 界面提供“评分一次”和“自动复审并定稿”两个入口，并直接展示八维分数、
问题、优点和全素材取舍审计。任何人工修改镜头、字幕、音频、转场或叠加内容后，
已有评分都会失效，必须重新复审，避免旧分数错误绑定到新脚本。

此前的真实成片观察器继续保留给编码/混音/字幕回归测试；它不再决定脚本是否可
进入渲染阶段，也不要求为每一轮脚本重写先付出一次完整视频渲染成本。
