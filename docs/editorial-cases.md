# Vlog 剪辑方法论固定 Case

更新时间：2026-07-27

## 目的

`editorial-cases.json` 保存剪辑质量真值，媒体路径和基础素材信息继续由仓库外的
`VlogEvaluationDatasetManifest` 管理。Case 只引用稳定 `materialKey` 和源时间范围，
不复制视频，也不把本机绝对路径提交到仓库。

运行时契约位于 `electron/editorial/editorial-cases.ts`。

## 数据划分

- `dev`：日常实现和调参可见，目标至少 3 个不同事件。
- `holdout`：只在里程碑验收运行，目标至少 2 个不同事件，不能进入 Prompt 示例。
- `stress`：无对白、单一长镜头、B-roll 缺失、多人混说、横竖屏混合或强噪声等边界。

同一个 `eventKey` 或 `materialKey` 都不能同时出现在 Dev 和 Holdout。Case 的
`eventKey` 还必须与外部 dataset 对应素材的 `eventKey` 一致，不能靠改事件字符串绕过
隔离。当前郭庄素材已有多轮人工查看和历史实跑，只能作为 Dev 或回归样本，不能再充当
Holdout。

## Case 契约

每个 Case 至少包含：

- 按源时间排序的 `materialKeys`。
- 统一 `ranges` 目录；其他标注只引用 range ID。
- 必须保留和建议删除的范围。
- Setup、Obstacle、Turn、Result、Reaction、Ending。
- 可用与不可用的叙事技法。
- Setup/Payoff、真实反转和伪反转负例。
- 相关/不相关的对白—B-roll 配对。
- 允许和禁止切点。
- 音乐进入、退出和情绪变化窗口。
- 只描述意图、不要求逐帧复刻的人工参考。

校验器拒绝不存在的素材或 range 引用、重复 ID、未知字段、非法时间、晚于 Payoff 的
Setup、互相冲突的保留/删除范围，以及 Dev/Holdout 事件或素材交叉。

对象字段顺序不影响 SHA-256 digest；数组顺序保留，因为 `materialKeys` 同时表达源时间顺序。

## 校验命令

先验证外部素材 manifest：

```powershell
npm run vlog:validate-dataset -- "C:\path\to\vlog-dataset.json"
```

再验证剪辑标注：

```powershell
npm run vlog:validate-editorial-cases -- `
  "C:\path\to\editorial-cases.json" `
  "C:\path\to\vlog-dataset.json"
```

追加 `--json` 可输出机器可读的错误、警告和稳定 digest。普通编辑校验会把少于 5 个
Case、3 个 Dev 事件或 2 个 Holdout 事件保留为警告；统一 runner 的
`--require-frozen-inputs` 会把三项 M0 退出目标提升为错误。结构、引用或数据隔离错误始终
直接失败。

## M0 校准与评测计划

### 硬件校准

先用代表性 Dev 素材做安全 smoke：

```powershell
npm run vlog:calibrate-hardware -- `
  --sample "C:\path\to\dev-sample.mp4" `
  --work-dir "C:\path\to\dedicated-calibration-dir" `
  --output "C:\path\to\hardware-calibration.json" `
  --cache-state unknown `
  --storage-class unknown `
  --io-mib 1 `
  --duration 1 `
  --decode-mode software `
  --encode-heights 720
```

素材始终只读；只有显式 `--work-dir` 会创建唯一临时文件，`fsync` 后立即删除。
校准报告把 schema-valid 与 `baselineEligibility` 分开。只有受控缓存、已知
Media Workload、关键阶段同配置至少 3 次及本地模型 prefill/decode 都齐全时，才可冻结为
正式基线。CLI 不会假装能清理操作系统页缓存，因此未提供可验证控制时会把 `cold` 降级为
`unknown`；FFmpeg 编译进某个硬件 decoder 也不等于本机已验证，只有显式 decoder 实跑成功
才进入 `verifiedHardwareDecode`。

当前命令仍是 smoke-only：`cacheControl` 固定为 `declared_only`，且尚未执行本地 LLM
prefill/decode，所以它不能诚实生成 `baselineEligibility=true`。正式入口要等逐次缓存
控制证据、排除计时的 warm-up 和本地模型原始重复测量接入后才开放。

正式评测加载校准报告时还会重新比对当前 platform、arch、OS release、Node、CPU、RAM、
GPU、VRAM、ClipIQ 与关键依赖，以及 FFmpeg/FFprobe 实际版本。报告必须
`baselineEligibility=true`，其 storage class 和 cache state 还要与所选素材及 execution
profile 一致。软件、系统、机器或工作量发生变化时必须重新校准。

### 冻结输入与运行身份

统一评测 foundation 默认只为 Dev 生成 `1,2,3` 三个 seed 的稳定 plan 与 checkpoint：

```powershell
npm run vlog:evaluate-editorial -- `
  "C:\path\to\editorial-cases.json" `
  "C:\path\to\vlog-dataset.json" `
  --plan-only `
  --require-frozen-inputs `
  --output "C:\path\to\evaluation-plan.json"
```

这条基础命令可以发现结构、引用和媒体漂移，但身份来源不全时只会生成草稿：
`completionEligibility=unavailable`。要让 plan 具备完成资格，还必须提供完整执行身份：

```powershell
npm run vlog:evaluate-editorial -- `
  "C:\path\to\editorial-cases.json" `
  "C:\path\to\vlog-dataset.json" `
  --plan-only `
  --require-frozen-inputs `
  --rule-pack "C:\path\to\rule-pack.json" `
  --planner-provider "provider-id" `
  --planner-model "model-id" `
  --planner-revision "immutable-revision" `
  --critic-provider "provider-id" `
  --critic-model "model-id" `
  --critic-revision "immutable-revision" `
  --evidence-bundle "C:\path\to\case-evidence-bundle.json" `
  --execution-profile "C:\path\to\execution-profile.json" `
  --hardware-calibration "C:\path\to\hardware-calibration.json" `
  --render-trust-store "C:\path\to\render-trust-store.json" `
  --human-review-trust-store "C:\path\to\human-review-trust-store.json" `
  --require-completion-eligible `
  --output "C:\path\to\evaluation-plan.json"
```

Rule Pack 身份文件必须只包含 `version`、`digest` 和 `payload`；`digest` 是 canonical
`{version,payload}` 的 SHA-256。Execution Profile 必须只包含 `version`、`digest`、
`cacheState` 和 `configuration`；`digest` 是 canonical
`{version,cacheState,configuration}` 的 SHA-256。只给一个任意 hash、遗漏 payload /
configuration，或修改内容后沿用旧 digest 都会失败。

run identity 绑定代码 commit 与工作树、依赖、当前环境、硬件/存储报告、规则 payload、
Planner 不可变 revision、execution configuration、缓存目标，以及所选媒体的实测
SHA-256、FFprobe 和 Media Workload。`--require-frozen-inputs` 流式读取当前媒体，不信任
manifest 自报 digest；dirty worktree 的非忽略 untracked 文件也使用流式散列。

### Holdout 加载边界

Holdout 必须同时显式传 `--split holdout --allow-holdout`。日常 Dev 运行只校验所选 Dev
媒体，不读取 Holdout 原始字节。建立候选池时，Holdout 只允许完整原始字节 SHA-256 和
容器级 FFprobe；不解码帧或音频，不进入模型、Prompt 或日常调参。

当前单一 cases manifest 仍包含三种 split；foundation 命令不执行 Planner 或媒体渲染，
但冻结输入会运行 FFprobe，恢复 completed checkpoint 会调用 EditPlan/EditScript/评分
语义校验。接入真实 executor 前仍须建立受控 Holdout
加载边界，避免日常 Dev 执行获得 Holdout 真值正文。

### Completed checkpoint

恢复 checkpoint 时必须复用生成原 plan 的全部 cases、dataset、split、seed 和身份参数，
并在同一命令上追加：

```powershell
--resume-from "C:\path\to\evaluation-plan.json" `
--artifact-root "C:\path\to\artifacts" `
--human-review-campaign-head "run-id=外置最终日志头SHA256"
```

每个 completed run 必须包含以下 15 类 artifact：`run_manifest`、
`evidence_bundle`、`useful_inventory`、`edit_plan`、`edit_script`、
`script_evaluation`、`proxy_manifest`、`proxy`、`ffprobe`、
`render_attestation_request`、`render_attestation_receipt`、
`human_operations`、`human_review_bundle`、`human_review_campaign` 和
`final_choice`。其中：

- `run_manifest` v1 绑定当前 `runId`、`caseId`、有序 `materialKeys`、`planId`，以及其余
  14 种 artifact 的相对路径、bytes 和 SHA-256。
- 校验器从 artifact root 重新读取普通文件、计算真实 bytes/SHA-256，并运行对应的语义
  校验；checkpoint 自报值不可信。
- `evidence_bundle` 绑定当前 Case digest、逐素材 content SHA、分析来源 artifact、
  analysis evidence、shot 和确定性 candidate ID；inventory、EditPlan、EditScript 和
  proxy manifest 必须继续携带同一 Bundle 与媒体绑定。
- inventory canonical digest 必须可重算；EditPlan 的召回指标按 inventory × candidate
  范围重算，逐素材 audit 按 Case 原顺序完整覆盖，所有源时间码不得超过 FFprobe 实测时长。
- EditPlan 的 `videoId/sourcePath` 必须绑定当前 Case 的实测素材；EditScript 与评分通过
  `planId`、脚本 SHA、inventory digest、完整渲染输入投影和素材集合互相绑定。评分维度
  限定 0～100，`overallScore` 由程序重算；Planner 与 Critic 的
  provider/model/revision/prompt identity 必须与 run plan 一致。
- `proxy_manifest` 绑定标准化计划 digest、renderer 版本和 proxy SHA/bytes；
  EditPlan、EditScript、manifest、proxy 和 FFprobe 时长必须对应，proxy 必须可读，且
  duration / size 与 FFprobe artifact 一致。
- render request 绑定计划实物、renderer/configuration 和全部源素材
  SHA/bytes/FFprobe digest；receipt 必须由 out-of-band 信任库中的 Ed25519 key 签名，
  并证明当前 proxy 与 FFprobe 实物。request ID/digest 不能跨 completed run 重放。
- `human_operations` 固定删除、替换、调序、Trim、字幕和音乐六类事件；唯一 ID、连续
  序号和前后编辑状态 SHA 必须形成链，计数由程序重算，并绑定最终状态、proxy 与发布
  媒体。当前证据等级固定为 `unattested_self_report`。
- `human_review_bundle` 聚合 coordinator 签发的密封 assignment 和 reviewer Ed25519
  回执；校验器检查有效期、重放、信任库、candidate/baseline 的 run、plan、媒体、
  FFprobe、render configuration/receipt/trust identity，并按真实角色重算 vote、评分和
  normalized decision digest。正式响应默认只接受 reviewer key。
- `human_review_campaign` 绑定签名 batch commitment/reveal、四格尽量均衡分配、
  assignment/response digest 集合、签名 hash-chain log 和同一 review bundle。CLI
  要求按 runId 提供 out-of-band 最终日志头；reviewer-facing 路径只接收 redacted
  batch receipt 与自己的 ticket，不接收 roster、seed commitment 或其他 assignment。
- `final_choice` 精确绑定 review bundle、Human Review Trust Store、重算后的决定和获胜
  媒体；Holdout 必须 `blind=true`、至少 3 名 reviewer，且无明确胜者时不能冻结。
- 在独立资产清单接入前，正式 completed 暂不接受外部音乐/旁白文件或 `assetPath`
  overlay；LUT 必须按 size、mtime 和 SHA-256 重新核对普通文件。该限制只影响正式恢复
  资格，不改变普通粗剪功能。
- 所有预期阶段都必须为 completed，并带正数耗时、阶段必需指标、峰值 RSS、临时空间
  和与计划一致的缓存状态；如记录子进程结果，其退出状态也必须成功。
- 读取/解码指标绑定实测 Media Workload；编译、渲染和导出指标绑定真实 EditPlan 与
  proxy 的 bytes、duration 和 frame 数。
- 阶段耗时总和必须与 run wall time 在容差内一致；failure、阶段 error、非零退出码或
  signal 会使 completed 失效。

因此，旧 artifact、任意 JSON、只填 SHA 的记录或带 `unavailable` 阶段的 checkpoint
不能冒充正式完成结果。

校验端已经具备 candidate/shot evidence、Critic 不可变身份、受信 render receipt、
reviewer 签名和 campaign 日志五条信任链，但当前命令仍是 plan-only：应用尚未接入能够
实际生成这些 15 类 artifact 的受控 executor，也没有 renderer sidecar / reviewer 的
正式密钥发布、轮换与吊销流程。当前 `coordinator_only` 熵不抵抗 coordinator 预先
grinding；最终日志头也不能证明不存在并行 campaign。正式研究仍需预审公开 commitment
或 transparency registry、临时 reviewer 身份与中性展示资产。因此“schema 可以严格
验证”仍不等于已经产生一条真实 completed run。

## 本机候选素材盘点

只读 FFprobe 使用统一过滤命令：

```powershell
npm run vlog:inventory-dataset -- `
  "C:\Users\13605\Videos\郭庄" `
  --include-name "DJI_*.MP4"
```

2026-07-26 结果：

| 目录 | 原片 | 总时长 | 大小 | 工作量 | 方向 | 机械缺口 |
|---|---:|---:|---:|---|---|---|
| 午潮山 | 20 | 14.0 分钟 | 13.00 GiB | D3 / I3 | 横屏 20 | 缺竖屏 |
| 郭庄 | 29 | 14.0 分钟 | 11.24 GiB | D3 / I3 | 横屏 28、竖屏 1 | 需选 10～20 条子集 |
| 大理 | 112 | 72.0 分钟 | 62.16 GiB | D3 / IX | 横屏 112 | 数量、时长、方向均需分组 |

三个目录均为高码率 HEVC 10-bit 素材，代表样本为 59.94fps。大理和午潮山的代表样本为
3840×2880，郭庄为 3840×2160。素材量排序应同时报告条数和字节：按条数是
午潮山 → 郭庄 → 大理；按字节则郭庄略小于午潮山。

只读分组后，已在仓库外冻结一个 20 条候选池草稿：

- 位置：`%APPDATA%\clipiq\evaluation-datasets\editorial-m0-candidate-pool-v1`
- selection digest：
  `ca14e38f286478f0b96563b1c1961784e188cb8ca62fb25fee41ec2e83dd6d8b`
- media digest map：
  `ce7faab6a22497cdb78f11f950c79be37b967d054bc86d0b823f682636d9f83c`
- Dev 14 条，包含午潮山 7 条、郭庄 3 条和大理 4 条。
- Holdout 6 条、188.058 秒、2.885 GiB，分属午潮山和大理两个事件候选。
- 合计 601.737 秒、9,265,626,131 bytes（8.629 GiB），横屏 19 条、竖屏 1 条。
- Dev 只抽查了每条一个中点帧；Holdout 没有解码帧或音频。

在 v1 之上按 Dev 机器视觉复核结果重新冻结了 v2，但状态仍是
`machine_assisted_draft`，不是人工 Case 真值：

- 位置：
  `C:\Users\13605\AppData\Roaming\clipiq\evaluation-datasets\editorial-m0-candidate-pool-v2`
- selection digest：
  `254026c3932537e62cfd77279b52309b8b8f45909360e51a0d811d006ba2f090`
- media digest map：
  `b63cdaad0a3b8351376ce027836fbb7d7e79fe987f070467b081adcef92be226`
- Dev 14 条，包含午潮山 3 条、郭庄 6 条和大理 5 条；Holdout 沿用 v1 的 6 条封存素材。
- 合计 870.184 秒、13,958,103,918 bytes，横屏 19 条、竖屏 1 条；工作量为
  D3 / I3，存储为本地 SSD。
- 语义真值、听声复核和真人标注的 `editorial-cases` 均未完成。

午潮山 Dev 的 `0062 / 0064 / 0069` 只被机器视觉标为“未来乡村步道入口到第一处山脊
观景 checkpoint”。这组三条可以表达入口、上升过程和第一处观景 checkpoint，但不能
宣称登顶或完成整段徒步；`0070–0077` 仍显示继续上升，只用于确认这一叙事边界，不进入
该三条候选。午潮山 Holdout `0078–0080` 与大理 Holdout `0183–0185` 在 v2 构建中只复用
v1 已冻结的候选和媒体摘要，没有访问源素材，也没有解码帧或音频。

### Dev Case authoring packet

`vlog:author-editorial-case` 只接受外置冻结 Dev allowlist 及其独立 canonical SHA-256
pin。`init` 必须先完成 candidate split、selection/media digest、group/material
allowlist 的完整预检；失败时不会调用 source resolver。通过后才对允许的 Dev 文件做
realpath containment、普通文件检查、流式 SHA-256 和 FFprobe。输出使用 exclusive
publication，已存在文件不会被覆盖。

具名 reviewer 不需要手写下面的 JSON。三份 packet 可分别生成禁止联网的单文件 HTML，
页面按 packet 精确读取 Dev 文件而不遍历素材目录，支持草稿/完成清单；私钥不进入页面。
完整操作、三组文件边界和签名命令见
[`editorial-human-review-guide.md`](./editorial-human-review-guide.md)。Node
`sign-review` 会在读取真实私钥前完成 worksheet 绑定、Case 语义和 reviewer trust
preflight。

```powershell
npm run vlog:author-editorial-case -- init `
  --candidate-pool "C:\path\to\candidate-pool.json" `
  --selection "C:\path\to\selection.json" `
  --media-map "C:\path\to\media-sha256.json" `
  --dev-allowlist "C:\path\to\dev-allowlist.json" `
  --dev-allowlist-sha256 "<canonical-lowercase-sha256>" `
  --dataset-id "clipiq-editorial-m0-v2" `
  --group "<allowed-dev-group>" `
  --source-root "C:\path\to\Dev素材目录" `
  --output "C:\path\to\authoring.packet.json"
```

`finalize` 会再次读取同一 allowlist 与独立 pin，并在解析 reviewer 签名或遍历 dataset
之前，精确核对 packet 的 selection digest、media digest、group 和有序 materialKeys。
每个 checklist 都必须有具名 reviewer 的显式 `accept / change / reject` 决定；`accept`
只能逐字接受完整机器投影，`change` 必须不同，`reject` 必须提供不会回退到机器值的完整
replacement。review digest 由 reviewer Ed25519 key 按
`clipiq/human-review/editorial-case-authoring-review-signature/v1` 域签名，信任根从
artifact 外部提供。

```powershell
npm run vlog:author-editorial-case -- finalize `
  --packet "C:\path\to\authoring.packet.json" `
  --human-review "C:\path\to\signed-human-review.json" `
  --dataset "C:\path\to\vlog-dataset.json" `
  --reviewer-trust "C:\path\to\trusted-reviewer-keys.json" `
  --dev-allowlist "C:\path\to\dev-allowlist.json" `
  --dev-allowlist-sha256 "<canonical-lowercase-sha256>" `
  --output "C:\path\to\finalized-dev-case.json"
```

2026-07-26 已对三组 Dev 子集生成仓库外机器 packet：

| Dev group | 素材 | 时长 | 源字节 | canonical allowlist pin | packet digest | checklist |
|---|---:|---:|---:|---|---|---:|
| 午潮山 ridge checkpoint | 3 | 186.133 秒 | 3,120,897,992 | `ab9a23eccf6f07bf66704141a6b14d7f98e1f978116f81d62e162a39507885d7` | `26d191db76362d24b76f40ab6de739f3675052d13aee06c7fde742f1facf383a` | 16 |
| 郭庄 full day | 6 | 229.709 秒 | 3,279,409,921 | `2c9a7ebdc5e2b0ba9635def027526575fb3222ce7f3dfb10785ea9b2cb1f757a` | `ba29f9f86e26f96ec5b57c2397a2e49f45748a9d2e6999be0d9b24afe6e9ddeb` | 19 |
| 大理双廊 | 5 | 266.283 秒 | 4,459,866,051 | `fe5eb5d9a054cf6a5faff7a5879d80023032188ca4ed67a6efeb47e9f2c0260a` | `1f4515770befac3a388864093777f1293901d45ebbda067f9d509bb45b58f086` | 18 |

三份 packet 都是 `machine_assisted_draft`。它们合计覆盖候选池的 14 条 Dev 素材，
逐条匹配 media digest map，但只有 event-boundary 存在完整可接受机器投影；其余项目
仍要求真人看片、听声和填写完整决定。没有任何 packet 是人工 Case、Evidence Bundle、
Planner 结果或 completed run。

加固后的本机 smoke 报告位于上述 v1 目录
`hardware-smoke-hardened-20260726.json`，digest 为
`ae4b48e7c867cf06fb7a68972d7c3e6ea7f11cf0e730d0d6b2b370282ffb6029`。
它完成了 3 次 1 MiB 读写、3 次 1 秒软件解码和 3 次 720p 软件编码，但缓存仍为
`unknown / declared_only`，且没有本地模型指标，所以
`baselineEligibility=false`；这份结果只用于证明测量链路，不是性能基线。

selection digest 只标识候选选择和 FFprobe 元数据，不是媒体内容 digest，也不是
`editorial-cases` 真值 digest。media digest map 是 20 条媒体完整字节 SHA-256 的稳定映射；
其中 Holdout 只做原始字节流读取，没有解码。事件候选按录制时间间隔分组，仍须完整看片确认。
Holdout 的文件映射保存在仓库外，里程碑前不进入模型、Prompt 或日常调参。

建议顺序：

1. 郭庄已知双片做路径、FFprobe 和既有 Planner smoke。
2. 午潮山选定一个 Dev 子集，运行三随机种子质量基线。
3. 郭庄选定另一个 Dev 事件做回归。
4. 大理只在 Stress、流式处理、RSS、磁盘预检和取消测试中扩量。
5. 从尚未用于日常开发的独立事件保留至少两个 Holdout；在里程碑前不查看其模型结果。

目录盘点不推断 `eventKey`、故事节点、人物、负样本或叙事技法。正式 manifest 仍需看片后
人工标注；文件名和拍摄时间间隔只能帮助组织候选，不能充当语义真值。
