# 智能剪辑闭环 M0 Foundation 验证

- 日期：2026-07-26
- 基线 commit：`7d735ee`
- 当前阶段：M0 foundation 已形成，M0 退出门槛尚未达到
- 正式 dataset / editorial cases digest：尚未冻结
- Producer / Critic：尚未形成闭环

## 2026-07-27 产品闭环增量验证

本节记录正式产品入口的真实运行结果，与下方 M0 离线评测/签名基础设施结论分开。
M0 人工 Case 尚未冻结，不再解释为“普通用户必须先填表才能得到成片”。

### 郭庄：小规模闭环与回滚

- 29 条素材，全部分析结果可复用。
- 自动生成叙事均衡与节奏优先两套 EditPlan 和可播放代理。
- 叙事均衡真实闭环：69.0 → 63.8，Judge 拒绝退化版本并回滚原计划。
- 回滚后的代理重新渲染成功，1280×720，可播放。
- 原素材目录中的 10 个历史 ClipIQ 输出已迁到
  `%APPDATA%\clipiq\videos\_exports\legacy-guozhuang`。

### 午潮山：中规模完整冷运行

- 开发素材 17 条；0078～0080 三条 Holdout 在 ffprobe、解码和模型调用前隔离。
- 自动流程真实完成：批量导入 → 17/17 完整分析 → 2 个 EditPlan →
  Producer–Critic → Judge → FFmpeg 渲染 → Studio。
- 总耗时 162 分 01 秒：导入 0.2 秒、分析 135 分 31 秒、规划 6 分 25 秒、
  复审 11 分 48 秒、渲染 8 分 16 秒。
- 叙事均衡：13 镜头 / 13 素材 / 60.1483 秒；Critic 74.3；两轮。
  revision 2 得分 79.1，但单维回退 4 分，Judge 拒绝晋级并回滚 revision 1。
- 节奏优先：14 镜头 / 14 素材 / 62.0713 秒。第二轮 Critic 两次返回不完整 schema；
  系统拒绝保存假报告，保留已验证初始计划并继续渲染。
- 两支实际 MP4 均为 1280×720、25 fps，媒体实载时 `readyState=4`、无错误。
- 源目录最终仍只有 20 个原始 MP4，没有 preview、export、JSON、HTML 或字幕产物。

关键产物：

- Studio session：`studio-auto-00296aca-cb95-4de1-bae4-2bdaf5484c0b`
- 均衡计划：`edit-4e329305-d5ab-4f2a-a7a3-afde5974ef1b`
- 均衡预览 SHA-256：
  `28639a74062d445ed9a5fb6d631d9658375947715c0e7d943c076f86153e5098`
- 节奏计划：`edit-560d848b-63c7-4d08-9af4-97b1a6447f81`
- 节奏预览 SHA-256：
  `884e6c4b384c175705aa23d315d6b657836e82539dc257af272ce9e3ebaab758`

### 大理：大规模导入、进度与续跑

- 开发素材 109 条，共 4254.704533 秒（70 分 55 秒），全部 3840×2880。
- 单条中位时长 24.085 秒，P90 85.888 秒，最长 308.864 秒。
- 0183～0185 三条 Holdout 在媒体探测前隔离。
- 正式 UI 已完成 109/109 批量导入；首条 0081 完整冷分析成功，耗时 8 分钟。
- 主进程中断并重启后，同一目录直接复用 0081，从 2/109 的 0082 继续。
- 自动剪片进度现显示当前素材的真实子阶段、消息和百分比，例如分析代理、关键画面、
  预筛、说话人识别、主分析审计与人物分析。
- 按午潮山实测吞吐估算，大理完整全冷运行约 14～17 小时；日常 PR 不以等待该目录
  全冷完成为门禁，冻结里程碑再执行完整大规模冷跑。

### 输出位置与已知问题

所有粗剪预览和评审产物已从 `%APPDATA%\clipiq\editing` 一次性迁到
`%APPDATA%\clipiq\videos\_editing`；最终导出进入
`%APPDATA%\clipiq\videos\_exports`。18 份迁移清单的绝对路径已更新，旧路径引用为 0。

本轮修复：

- `analysis:start` 返回统一 Analysis 契约，冷分析不再被误判为 `status=undefined`。
- Critic 支持真实第三种字段 schema，并拒绝不完整维度、空问题和空指令假报告。
- Critic 领域校验失败自动重试一次；仍失败时工作流保留已验证计划并继续渲染。
- YuNet 人物分析跳过 FFmpeg 未实际产出的尾帧，不再因单张 ENOENT 降级整条素材。
- 自动目录剪片接入真实分析子阶段进度。
- 预览与最终视频统一写入 ClipIQ 应用目录，不依靠源目录过滤规则。

## 结论先行

本轮已经建立可复现的候选素材、硬件校准和统一评测基础设施，并把 runner 升级为
`m0-foundation-v8`，加固了 `awaiting_human_review` 与 completed checkpoint 的真实性约束。
Dev 单轮 Curator → Planner → Critic 机器执行、严格 OpenAI JSON 边界、持久 request
账本、独立 sidecar 受信渲染和原子发布已经通过真实临时媒体的组合回归；正式 CLI 现已增加
Dev-only 单 run 执行入口，把现有 `llama-manager` 本地 JSON runtime、独立 renderer
sidecar、目录身份钉住和唯一 execute-and-publish 入口接成一条 fail-closed 路径。
正式 CLI 只把私钥绝对路径传给 sidecar；安全读取、信任匹配、账本和签名都留在子进程。
本轮没有启动真实本地模型，也没有生成真实 Dev run；正式私钥生命周期、生产级 OS
隔离和性能测量仍未部署。这些结果证明“正式执行接线可验证”，不证明当前 Planner
质量、性能基线或 Producer–Critic 闭环已经达标。

M0 仍缺少 5 个完整人工 Case、可验证的冷/热缓存基线、D1/D2 素材档、本地 LLM 测量、
第二类硬件、当前 Planner 冻结结果、真实模型 run、人工盲测和 completed run，因此
**M0 尚未完成**。

## 已建立的基础能力

| 范围 | 当前结果 | 仍不代表 |
|---|---|---|
| Windows 映射路径 | Vite/Vitest 可从当前映射仓库真实收集测试 | Electron 生产路径或其他 UNC 路径被改写 |
| CI 与发布依赖 | lint/test/build 三门禁已配置；daemon 来源固定到提交 | 本次最终全量验证结果，见交付结果 |
| 素材盘点 | 三个真实目录可只读 FFprobe，并按 D/I 工作量分层 | 目录名或录制间隔构成剪辑语义真值 |
| `editorial-cases` | 引用、时间边界、Dev/Holdout 事件与素材隔离、canonical digest、M0 严格模式已实现 | 已经存在 5 个合格人工 Case |
| 硬件校准 | schema-valid 与 `baselineEligibility` 分离，能记录磁盘、解码、编码和模型阶段 | 当前 smoke 可作为性能基线 |
| 统一评测 runner | `m0-foundation-v8` 已实现稳定 plan/checkpoint；公开 RunPlan 可重算 planDigest 与每个 runId，并冻结每个 case × seed 的完整机器链配置；awaiting 需要恰好 10 类机器 artifact，completed 需要 15 类 artifact 和外置 campaign 日志头；CLI 重建 Curator/Planner 请求、Planner 编译投影与 Curator/Planner/Critic execution trace，断链即 fail closed；正式执行还要求 artifact root 外提供精确 `expectedPlanDigest` | 已经得到正式 Planner 基线、真人盲审或 completed run |
| Dev 机器执行与发布 | Dev-only 单轮核心冻结 Case/Evidence、内容 SHA、源路径、三阶段 operator identity、采样参数、计划/会话/时间身份、画布、目标时长、方法论、渲染请求/执行器和全部 source identity；正式 CLI 的 `--execute-dev-run` 只接受唯一 Dev split，要求外置 plan/model-runtime/render-runtime 摘要、正式 Evidence/Profile/Trust 和安全私钥；`llama-manager` adapter 固定 stage/model/context；renderer sidecar 在首次模型 acquire 前完成私钥读取、信任匹配与 runtime 初始化；默认 production sidecar entry 已真实执行临时 H.264/AAC 的 FFprobe preflight、FFmpeg render、输出身份和签名 receipt；`executeAndPublishEditorialDevRun` 是唯一生产发布入口，10 类机器工件的发布、CLI 复核和 resume 已贯通 | 已完成多轮 Producer 修订、真实 Dev 模型执行、sidecar 真实 Dev 运行验证、生产级 OS 隔离、性能基线或人工确认 |
| 文件与发布安全 | 文件账本以 request operation lock、目录身份和 reservation ID 阻断旧 reservation 的 ABA commit/release，并用 hard-link no-replace 发布 commit；trusted executor 固定 output/cache root 与输出文件句柄；formal CLI 在任何媒体 resolver 前完成纯 Case/Dev–Holdout 校验，并钉住 repo/artifact/render/report roots 的 realpath/dev/ino/mode；publisher 在模型前后与发布关键点重复核对 artifact root，并以 no-replace 方式发布 checkpoint；报告临时文件以 inode/SHA/bytes 绑定 hard-link，报告失败时输出 `runPublished=true` 的无密恢复坐标 | 能抵抗 CLI 内 Dev-run coordinator/publisher、sidecar 本身或同用户 artifact-root 写入者被攻陷，或特殊网络文件系统语义与内核级路径替换；Node 子进程不是 OS 权限边界 |
| Dev Case authoring | 三个 Dev group 已用独立 canonical allowlist pin 生成源身份可复核的机器 packet；每份 packet 可生成禁止联网、只精确读取 Dev 文件且不遍历目录的离线 HTML；草稿与 completed worksheet 分离，Node 在读取真实 reviewer 私钥前执行完整 Case/trust preflight；build/finalize 均重验 pin | 已经产生人工 Case、真人签名或语义真值 |

本轮已持续运行 v8 的 runner、executor、正式 CLI/runtime、publisher、账本和真实临时
媒体 scoped 回归。最终 `npm run lint` 通过，`npm test` 为 89/89 个测试文件、
801 passed、3 skipped，`npm run build` 与 `git diff --check` 通过。账本另以 128 个并发
contender 运行 30 个独立进程轮次，30/30 通过；这只证明当前 Windows/NTFS 竞争
场景，不外推到特殊文件系统。
前端主 chunk 大于 500 kB 的既存警告不计为本轮通过的性能基线。

## 候选素材与 Holdout 边界

仓库外候选池位于：

`%APPDATA%\clipiq\evaluation-datasets\editorial-m0-candidate-pool-v2`

| 项目 | 值 |
|---|---:|
| 候选素材 | 20 条 |
| Dev | 14 条 |
| Holdout | 6 条 |
| 总时长 | 870.184 秒 |
| 总字节 | 13,958,103,918 bytes |
| 方向 | 横屏 19 条、竖屏 1 条 |
| 工作量 | D3 / I3，本地 SSD |
| selection digest | `254026c3932537e62cfd77279b52309b8b8f45909360e51a0d811d006ba2f090` |
| media digest map | `b63cdaad0a3b8351376ce027836fbb7d7e79fe987f070467b081adcef92be226` |

两个 digest 的含义不同：

- selection digest 绑定候选选择与 FFprobe 元数据，不是媒体内容摘要，也不是人工 Case 真值。
- media digest map 绑定 20 条素材的完整原始字节 SHA-256。

v1 保留不覆盖；v2 的状态是 `machine_assisted_draft`，不是正式数据集。午潮山 Dev 的
`0062 / 0064 / 0069` 暂组成“未来乡村步道入口到第一处山脊观景 checkpoint”，只能描述
到第一处观景点；`0070～0077` 说明行程仍在继续上升，不能宣称登顶或完成整段徒步。

Holdout 只允许进行原始字节流 SHA-256 和容器级 FFprobe。v2 复用 v1 的 Holdout 元数据，
未访问或解码午潮山 `0078～0080` 与大理 `0183～0185` 的源内容，也没有把 Holdout 送入
模型、Prompt 或日常调参。文件名、目录名和录制时间间隔只用于组织候选；语义、声音、
事件边界、故事节点和技法真值仍须真人完整看片听声确认。
Case 校验不只比较 materialKey/eventKey：即使使用不同 key 和事件，只要 Dev/Holdout
声明了同一规范相对文件（含大小写/分隔符变体）或同一 SHA-256，也会在任何媒体 resolver
或模型调用前按纯 manifest 元数据拒绝。

三组 Dev 已分别使用只授权本组 materialKeys 的外置 allowlist，并将完整 allowlist 的
canonical SHA-256 作为独立 CLI pin。`init` 在任何 source resolver 调用前核对
selection/media/group/material 边界，通过后才流式复核源 SHA 与 FFprobe：

| Dev group | 素材 | 时长 | 源字节 | allowlist pin | packet digest |
|---|---:|---:|---:|---|---|
| 午潮山 ridge checkpoint | 3 | 186.133 秒 | 3,120,897,992 | `ab9a23eccf6f07bf66704141a6b14d7f98e1f978116f81d62e162a39507885d7` | `26d191db76362d24b76f40ab6de739f3675052d13aee06c7fde742f1facf383a` |
| 郭庄 full day | 6 | 229.709 秒 | 3,279,409,921 | `2c9a7ebdc5e2b0ba9635def027526575fb3222ce7f3dfb10785ea9b2cb1f757a` | `ba29f9f86e26f96ec5b57c2397a2e49f45748a9d2e6999be0d9b24afe6e9ddeb` |
| 大理双廊 | 5 | 266.283 秒 | 4,459,866,051 | `fe5eb5d9a054cf6a5faff7a5879d80023032188ca4ed67a6efeb47e9f2c0260a` | `1f4515770befac3a388864093777f1293901d45ebbda067f9d509bb45b58f086` |

三份 packet 合计覆盖 14 条 Dev，逐条匹配 media digest map，状态均为
`machine_assisted_draft`。它们只冻结机器建议、源身份和未决 checklist；不是人工 Case、
Evidence Bundle、Planner 输出或 completed run。`finalize` 还会在 reviewer 签名与 dataset
遍历前再次重验同一 allowlist pin、selection/media digest、group 与有序 materialKeys。
三份离线 HTML 的生成、精确 Dev 文件选择、草稿/完成清单和页面外签名流程见
[`editorial-human-review-guide.md`](./editorial-human-review-guide.md)。该流程明确排除
午潮山 `0078～0080` 与大理 `0183～0185`，不会把 Holdout 带入日常评审。

对当前 `%APPDATA%\clipiq\data.db` 的只读查询没有找到与这 14 个 Dev 文件精确对应的
`videos` 或 `analyses` 记录。因此不能把既有数据库结果冒充 Evidence Bundle；第一条真实
机器 run 仍需先执行分析，或导入带来源摘要的受信分析 artifact。

## 三档真实素材盘点

盘点只读取 `DJI_*.MP4` 的 FFprobe 信息，不转码、不抽帧、不运行模型，也不修改源文件。

| 目录 | 原片 | 总时长 | 大小 | 解码 / I/O 档 | 方向 | 当前用途 |
|---|---:|---:|---:|---|---|---|
| 午潮山 | 20 | 14.0 分钟 | 13.00 GiB | D3 / I3 | 横屏 20 | Dev 候选 |
| 郭庄 | 29 | 14.0 分钟 | 11.24 GiB | D3 / I3 | 横屏 28、竖屏 1 | 已知回归与 Dev 候选 |
| 大理 | 112 | 72.0 分钟 | 62.16 GiB | D3 / IX | 横屏 112 | Stress、流式和资源上限 |

三组均为高码率 HEVC 10-bit，代表样本约 59.94 fps。素材量必须同时报告条数和字节；
按条数是午潮山、郭庄、大理，按字节则郭庄略小于午潮山。当前没有 D1/D2 代表素材。

## 硬件校准

加固后的本机 smoke：

- 文件：`hardware-smoke-hardened-20260726.json`
- digest：
  `ae4b48e7c867cf06fb7a68972d7c3e6ea7f11cf0e730d0d6b2b370282ffb6029`
- 重复：3 次 1 MiB 读写、3 次 1 秒软件解码、3 次 720p 软件编码
- 缓存证明：`unknown / declared_only`
- 本地 LLM prefill/decode：缺失
- `baselineEligibility=false`

这份 smoke 只证明测量链路可以运行。它不能进入冻结性能基线，也不能满足 runner 的
completion eligibility。

当前 `vlog:calibrate-hardware` 明确只负责 smoke。命令固定记录
`cacheControl=declared_only`，不会执行本地 LLM prefill/decode；因此由该命令诚实生成的
报告目前不可能得到 `baselineEligibility=true`。正式基线入口要等逐次 cold cache
清理证明、排除计时的 hot warm-up 证明和同配置本地模型原始测量接入后才开放。

正式硬件报告除自身 digest 和 `baselineEligibility=true` 外，还必须在使用时与当前环境
重新比对：

- platform、arch、OS release、Node 版本；
- CPU、逻辑核心数、RAM、GPU 和 VRAM；
- ClipIQ 与关键依赖版本；
- FFmpeg、FFprobe 实际版本；
- 所选素材的 storage class；
- execution profile 声明的缓存状态。

任一身份或工作量不匹配都应重新校准，不能沿用旧报告。

## Runner 的完成资格

runner 可以在来源不全时生成草稿 plan，但只有以下身份全部可验证时，
`completionEligibility` 才能为 `available`：

1. 完整代码身份，包括 commit 与工作树状态。
2. Rule Pack 的 `version`、`payload`，以及 canonical
   `{version,payload}` 的 SHA-256 digest。
3. Curator 与 Planner 的 provider、model 和 operator-declared revision。
4. Execution Profile 的 `version`、`cacheState`、`configuration`，以及 canonical
   `{version,cacheState,configuration}` 的 SHA-256 digest。
5. `baselineEligibility=true` 且仍与当前 OS、Node、依赖、FFmpeg/FFprobe 和机器匹配的
   硬件校准报告。
6. 与所选素材一致的 storage class 和缓存状态。
7. 所选 split 素材的实测完整字节 SHA-256、FFprobe 结果和 Media Workload。
8. 每个 Case 的冻结 Evidence Bundle，精确绑定 candidate/shot/analysis preimage。
9. Critic provider、model、operator-declared revision 与 prompt/schema digest。
10. out-of-band render executor 信任库及全部源素材的 render identity。
11. 冻结的 Human Review Trust Store，包括 coordinator/reviewer Ed25519 公钥、角色、
    有效期、吊销状态和 canonical digest；同一 SPKI 公钥不能换别名或跨角色复用。

run identity 会绑定这些来源。缺少任一项仍可用于发现结构问题，但不能恢复成
`completed` checkpoint。

RunPlan v2 已公开生成 `planDigest` 所需的完整稳定 preimage。publisher 与 resume
inspector 会重算 planDigest、每个 runId、ordinal、case × seed 笛卡尔结构和同 Case
跨 seed 身份；`cacheState`、`eventKey` 与 `materialKeys` 也进入 runId。每个 run 还绑定
独立的完整机器链配置及其 digest，五类关键机器 artifact 必须贯穿同一配置 digest。
跨 run 的 machine `planId` 与 render `requestId` 也必须唯一，runner/shared inspector
会在发布前拒绝重复值。
这些检查只证明 caller-supplied plan 内部自洽，不认证是谁授权了该计划。生产调用方
仍须使用本次 fresh rebuild 的 RunPlan，或在 artifact root 外固定 expectedPlanDigest /
capability；不能把可自行重算的 digest 当成签名。

## Awaiting-human-review 机器边界

机器链成功后只能进入 `awaiting_human_review`，不能直接写成 completed。该状态必须
恰好包含以下 10 类实物：

1. `evidence_bundle`
2. `useful_inventory`
3. `edit_plan`
4. `edit_script`
5. `script_evaluation`
6. `proxy`
7. `proxy_manifest`
8. `ffprobe`
9. `render_attestation_request`
10. `render_attestation_receipt`

三阶段 formal execution trace 分别嵌入现有 `useful_inventory`、`edit_plan` 与
`script_evaluation`。每条 trace 绑定 stage、uint32 seed、operator-declared identity、
未签名的 `response.model`、固定 upstream digests、prompt/input/output/execution
digests 和 canonical parsed output。CLI 会从冻结 Evidence/配置独立重建 Curator 与
Planner 的 exact prompt/request digest，重新解析 canonical output，重编译完整 Planner
投影（包括视频、音频、字幕/文本、overlay、转场、画布与 transform），并逐段核对
Evidence → Curator → Planner → EditScript → Critic，任一断链都 fail closed。当前
schema 明确只允许一轮 `1/1/85` Critic 状态，不能用 `converged` 冒充多轮闭环。

OpenAI Chat Completions 与 Responses 两种路径都会透传同一 deterministic seed；正式链
默认要求服务端精确回显冻结 model。可选遥测只包含 stage、冻结身份、单调 elapsedMs 和
规范化 token usage（或显式 unavailable），不会带 raw response、reasoning 或凭据；
非法 usage 和遥测 callback 失败都会让该调用失败。operator-declared revision 与
`response.model` 都只是可复现记录，后者还是未签名的服务端自报，均不是权重或服务端
revision 的密码学证明。

唯一生产发布入口 `executeAndPublishEditorialDevRun` 会先对 executor/checkpoint
输入做严格 data snapshot，并在 executor 运行及 run claim 之前同步核对完整 RunPlan；
raw result publisher 不导出。publisher 使用同卷 0700 staging directory 写入并同步
恰好 10 类工件，发布前后复核 exact tree，流式复制 proxy 后复测 SHA/bytes，再用持久
runId claim 阻止同一 run 改路重放。多 run 恢复会从 sibling 的恰好 10 个 descriptor
推导唯一 run root，并在 executor 前后复核 claim 与 exact tree；合法自定义 run root
可以顺序发布，歧义或跨 root descriptor 会 fail closed。checkpoint 通过 hard-link no-replace 发布；
checkpoint 写入失败不会删除已发布 run，而是返回 `runPublished=true` 的显式错误供
恢复对账。发布器还会逐级拒绝 artifact root 下的符号链接/目录联接父路径。

该状态拒绝 `run_manifest`、任何 human artifact、`finishedAt`、run failure 和失败阶段。
CLI 会像 completed 一样重新读取这些文件并运行语义校验。EditPlan 绑定 runId、Planner
seed/input digest 和嵌入式 Critic review；受信 receipt 绑定 canonical 计划摘要、
renderer 配置、Case 全部源素材身份和真实 proxy/FFprobe。即便 Planner 合法排除某条
素材，request-time preflight 仍必须测量它。JSON 的键顺序不能改变 EditPlan 或
EditScript 的语义摘要。

当前 `EditorialDevMachineChainResult`、严格离线 OpenAI adapter、持久文件账本与唯一
execute-and-publish 入口已在真实临时 H.264/AAC proxy 上贯通：执行后发布恰好 10 类
工件，CLI 从 pinned file descriptor 读取 JSON 的同一不可变 byte snapshot；proxy
则复制到私有临时快照后计算 SHA 并运行 FFprobe，结束前再核对 artifact/root/path
身份。runner 可恢复为 `awaiting_human_review`；篡改任一三阶段 trace、跨阶段 digest
或 EditPlan 内嵌 Critic 绑定，即使重算文件 SHA/bytes 仍会 fail closed。正式 CLI
现可用 `--execute-dev-run next|<runId>` 执行一个仍为 `planned` 的 Dev run：pure
coordinator 先用外置 plan digest 核对 fresh RunPlan/checkpoint；renderer sidecar 随后
必须在首次模型 acquire 前 ready。父进程只发送 runtime descriptor、私钥绝对路径、
公开信任根和 forbidden roots；子进程安全读取私钥并构建 trusted executor、request
ledger 与 renderer adapter。它不继承父进程 `execArgv`，请求环境仅按平台白名单重建；
Windows 创建进程时仍可能补入标准用户/目录身份变量。完成这些门禁后，local JSON
runtime 才按 Curator/Planner/Critic 阶段获取并释放现有 `llama-manager` slot。冷、热或
无法证明缓存状态可用于第一条功能 run，`mixed` 会在模型前拒绝。

正式入口还要求外置 model/render runtime digest，紧邻首次模型 acquire 重新测量目标
Dev run 的完整媒体 SHA/FFprobe，并再次核对 repo、artifact、render 与 report roots。
publisher 成功后立即向 stderr 输出不含密钥的 run/checkpoint 恢复回执；即使后续报告
遇到 `EEXIST`、`EACCES` 或 `ENOSPC`，已经发布的 run 仍有明确恢复坐标。sidecar 初始化
默认 15 秒超时，单请求默认 10 分钟超时；取消先通过 IPC abort 当前请求，10 秒仍未退出
才强制终止子进程。崩溃、超时或畸形消息使当前请求 fail closed，首次成功初始化后的
后续请求可以重建 sidecar，但正式 CLI 不会自动重放失败 run。上述恢复回执只覆盖“run
已经发布、随后 checkpoint/report 失败”，不表示 render 或 run 会自动重放。本轮只完成
代码与合成/临时媒体回归，没有用三份真实目录启动模型或发布第一条真实 awaiting chain。
单轮 Critic 只评价并记录问题；没有 Producer 根据 issue 输出 Patch，因此不得称为
多轮闭环。该 integration 只证明契约和真实媒体 I/O 链路，不是模型质量、人工偏好或
性能基线。

### 当前安全边界与残余

- trusted renderer、request ledger、executor 与私钥读取已经迁入独立 Node IPC
  sidecar；Dev-run coordinator/publisher 仍在 CLI 父进程。sidecar 会用 `O_NOFOLLOW`、
  父链与 inode 稳定性、Unix 权限位和 PKCS#8 Ed25519 类型安全读取仓库/执行 roots 外
  的私钥，并拒绝把私钥字段或 PEM 通过 IPC 返回。该子进程仍以同一 OS 用户运行，父进程
  控制其路径与 IPC，因此不抵抗父进程、sidecar 代码或同用户进程被攻陷。正式私钥的
  生成、保管、轮换和吊销也尚未部署。
- 当前调用方与 artifact root 写权限也属于同一信任域。可重算的 RunPlan、run claim
  和 sibling descriptor 提供一致性与防误写，不是来源签名；拥有该目录任意写权限的
  同用户进程仍可构造自洽 sibling。正式入口必须 fresh rebuild/pin RunPlan、传入外置
  `expectedPlanDigest`，并在恢复后继续执行完整 CLI 语义校验，不能把目录内 claim
  当成独立授权证明。
- Node 没有 `openat2` 等目录句柄相对寻址，也没有跨平台的目录
  `rename(..., RENAME_NOREPLACE)`。持久 claim、普通目录/realpath/dev/ino 固定、
  exact-tree 复测和 fail-closed 错误缩小了窗口，但不声称消除恶意同用户进程的所有
  内核级 swap/restore。
- hard-link、inode、mtime/ctime、fsync 和 rename 的保证依赖本地文件系统语义；特殊
  网络盘、用户态或非 POSIX/NTFS 语义文件系统必须单独验证，不能沿用本地盘结论。
- checkpoint 校验把 proxy 复制到受控私有临时目录后再运行 FFprobe，避免 hash 与语义
  校验读取不同文件；代价是额外磁盘空间和一次完整复制。
- operator label、revision 与 unsigned `response.model` 不是 provider attestation；
  可重算的 RunPlan digest 只证明内容自洽，不是授权签名。生产调用方必须在 artifact
  root 外固定 expectedPlanDigest/capability，或使用本次 fresh rebuild 的 plan。

## Completed checkpoint 的一致性约束

完成态不是由 checkpoint 自报状态决定。每个 completed run 必须同时满足：

- `run_manifest` 绑定当前 `runId`、`caseId`、有序 `materialKeys` 和 `planId`。
- `run_manifest` 逐项绑定 `evidence_bundle`、`useful_inventory`、`edit_plan`、
  `edit_script`、`script_evaluation`、`proxy_manifest`、`proxy`、`ffprobe`、
  `render_attestation_request`、`render_attestation_receipt`、`human_operations`、
  `human_review_bundle`、`human_review_campaign` 和 `final_choice` 的安全相对路径、
  bytes 与 SHA-256。即每条 completed run 共 15 类 artifact：`run_manifest` 加
  14 个从属工件。
- 所有 artifact 都位于显式 `artifact-root` 下的普通文件中；校验器重新读取真实
  bytes、流式计算 SHA-256，并运行类型对应的语义校验。
- `useful_inventory` 必须能从 canonical 内容重算 digest；EditPlan 的召回指标由程序按
  inventory × 真实 candidate 范围重新计算，不能自报分数。逐素材 audit 必须按 Case
  原顺序完整覆盖，所有源时间码不得超过实测媒体时长。
- EditPlan 的 `videoId/sourcePath` 必须绑定当前 Case 的实测素材路径；EditScript 与
  script evaluation 必须通过 `planId`、脚本 SHA、inventory digest、完整渲染输入投影
  和素材集合互相对应。
- 脚本评分必须具备完整结构，所有维度在 0～100，`overallScore` 由程序重算。
- Evidence Bundle 必须绑定 Case、逐素材 SHA、分析来源、shot/candidate ID 和时间边界；
  inventory、Plan、Script 与 proxy manifest 必须贯穿同一 digest。
- Curator/Planner/Critic 的 formal trace 必须分别存在于 inventory/plan/evaluation，
  operator identity 与 seed 必须与 run plan 一致；canonical parsed output、prompt/input/
  output/execution digest 和 upstream bindings 必须可重算并形成无断链的三阶段关系。
- `proxy_manifest` 必须绑定标准化 EditPlan digest、renderer 版本和 proxy 实物
  SHA/bytes；EditPlan、EditScript、manifest、proxy 与 FFprobe 的时长必须对应，proxy
  可由 FFprobe 读取，且其 duration/size 与独立 FFprobe artifact 一致。
- render request 必须绑定经程序重算的 canonical 计划语义摘要、renderer/configuration
  和全部源素材；Ed25519
  receipt 必须由 out-of-band 信任 key 证明当前 proxy/FFprobe，且不能跨 run 重放。
- `human_operations` 的删除、替换、调序、Trim、字幕和音乐六类事件必须具有唯一 ID、
  连续序号和前后状态 SHA 链，计数由程序重算，并绑定最终编辑状态、proxy 与发布媒体；
  当前证据等级固定为 `unattested_self_report`，不能冒充真人身份认证。
- 每个正式盲审 assignment 由 coordinator Ed25519 key 密封，响应默认只接受与
  reviewerId 对应的 reviewer key；过期响应、重复 assignment/session/response、同一
  公钥跨角色、媒体或 run/plan/render receipt/trust identity 错配都会失败。
  `human_review_bundle` 重算 candidate/baseline 角色票、评分和 normalized decision
  digest；`final_choice` 必须精确绑定该 bundle、信任库和获胜媒体。Holdout 至少 3 名
  reviewer、`blind=true`，且只能在有明确胜者时冻结选择。
- `human_review_campaign` 必须绑定同一 bundle、签名 commitment/reveal、四格尽量均衡
  分配、assignment/response digest 集合和签名 hash-chain log；CLI 按 runId 要求外置
  最终日志头。reviewer-facing 路径只接收 redacted batch receipt 与自己的 ticket。
- 独立资产清单接入前，正式恢复资格暂不接受外部音乐/旁白文件或 `assetPath` overlay；
  LUT 必须复核普通文件的 size、mtime 和 SHA-256。
- 所有预期阶段都存在且为 completed；每阶段包含正数耗时、阶段必需指标、峰值 RSS、
  临时空间和与计划一致的缓存状态；如记录子进程结果，其退出状态也必须成功。
- run 的开始/结束时间有效，阶段耗时总和与 wall time 在允许容差内一致。
- 读取/解码指标必须对应实测 Media Workload；编译、渲染和导出字节、时长与帧数必须
  对应真实 EditPlan 和 proxy artifact。
- completed run 不得包含 run failure、阶段 error、非零退出码或 signal。

因此，旧 artifact、任意 JSON、只填 hash 的记录或带 `unavailable` 阶段的 checkpoint
都不能冒充正式完成结果。

校验基础已经能拒绝 unknown candidate、陈旧媒体、缺失或断链的三阶段 formal trace、
跨 seed/runId 重放、未冻结源路径或渲染信任库、未受信渲染结果、未受信 reviewer 和
被截断的已提交 campaign log。正式 Dev CLI、local JSON/runtime、trusted renderer、
安全私钥读取、独立 renderer sidecar、外置摘要与唯一 execute-and-publish 入口已经接线；当前缺口转为正式
输入与真实运行：三份 Case packet 仍是 `machine_assisted_draft`，真实 Evidence Bundle、
execution profile、trust/runtime documents 与私钥部署尚未冻结。trusted renderer
sidecar 的协议、取消、超时、崩溃重建、最小环境、真实进程入口和合成 H.264/AAC
FFmpeg 链路已回归；密钥发布、轮换、吊销、生产级 OS 隔离与真实 Dev 部署仍未落地，
同样尚未生成真实模型 awaiting run 或 15-artifact completed run。
真人 reviewer 同样尚未签发回执。签名 redacted receipt、
reviewer-only ticket、批次 commit/reveal、尽量均衡分配与 hash-chain log 已实现并接入
runner，但 `coordinator_only` 熵不抵抗 coordinator 预先 grinding，最终日志头也不能证明
不存在并行 campaign。正式研究仍需预审公开 commitment/transparency registry、临时
reviewer 身份与不能由稳定媒体指纹反查版本的中性展示资产。

## 尚未满足的 M0 退出门槛

| 门槛 | 当前状态 |
|---|---|
| 至少 5 个完整人工 Case | 未完成 |
| 至少 3 个 Dev 事件、2 个隔离 Holdout 事件的语义真值 | 未完成 |
| 当前 Planner 的 3 seed 冻结质量结果与代理 SHA | 未完成 |
| Candidate/shot evidence 信任根与逐素材 SHA 贯穿 | 校验基础完成；真实 Evidence Bundle 未冻结 |
| Curator/Planner/Critic 身份链与受信渲染证明 | v8 exact request/compiled-plan reconstruction、完整机器配置、外置 plan/runtime pin、Dev-only 正式 CLI、本地 JSON runtime、Node IPC renderer sidecar、子进程内 trusted executor/request ledger、安全私钥读取与唯一 execute-and-publish 入口完成；真实 Dev 模型 run、正式私钥生命周期、生产级 OS 隔离与第一条非测试 receipt 未完成 |
| 可验证的 cold/hot 重复性能基线 | 未完成 |
| D1、D2、D3 工作量覆盖 | 仅 D3 |
| 本地 LLM prefill/decode | 未完成 |
| 第二类硬件基线 | 未完成 |
| 人工操作数、盲测与冻结视频 | 状态链、签名 bundle、campaign commit/reveal、redacted receipt、重算与 runner 绑定完成；真实记录未产生，正式透明日志与中性展示资产未部署 |

## 下一轮

1. 由具名真人按
   [`Dev Case 人工评审操作指南`](./editorial-human-review-guide.md)
   逐条复核三份 Dev authoring packet，完整看片、听声并签署显式决定；继续标注直到
   至少 5 个 Case，再冻结正式 dataset/cases digest。
2. 冻结每个 Dev Case 的 Evidence Bundle、execution profile、render trust/runtime
   documents 与仓库外私钥；先在郭庄 Dev 上用外置 plan/runtime digest 执行第一条
   本地模型 awaiting checkpoint，并立即做 resume/完整 CLI 语义复核。
3. 用真实 Dev run 验证现有 renderer sidecar，并执行取消、超时、崩溃和显式恢复演练；
   建立 Ed25519 私钥发布、轮换与吊销流程，评估 OS sandbox/service-account，再生成
   第一条非测试受信 receipt。
4. 将 redacted reviewer 展示路径部署到独立进程，增加预审公开 commitment/透明日志与
   中性展示资产，再由 reviewer key 生成第一份真实 `human_review_bundle`。
5. 保持 Holdout 原始字节与容器探测边界，里程碑前不查看模型输出。
6. 补齐 D1/D2 素材、本地 LLM 和第二类硬件校准。
7. 在可验证缓存控制下建立 cold/hot 基线，并记录阶段耗时、RSS、临时空间与 ETA。
8. 对 Dev 跑 3 个随机种子，先保存完整 10-artifact awaiting chain；完成真人操作与
   签名盲审后再形成 15-artifact completed chain。
9. 由真人填写操作事件和签名盲审记录后，再评估 M0 退出门槛。
