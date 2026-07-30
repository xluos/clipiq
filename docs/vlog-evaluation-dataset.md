# Vlog 真人固定素材集

更新时间：2026-07-26

## 目的

真人视频和人物真值保存在仓库外；仓库只维护 manifest 契约、探测命令和质量计算。这样既不提交个人素材，也能保证每次迭代使用同一套文件和标注口径。

示例 manifest：[`vlog-evaluation-dataset.example.json`](./vlog-evaluation-dataset.example.json)。

示例只展示结构，不附带视频，直接运行会正确报告文件缺失。建立固定集时，将示例复制到仓库外的素材目录并替换为真实相对路径。

## 两种验证 Profile

`profile` 不填时默认为 `full_vlog`：

- `full_vlog`：完整粗剪固定集。要求 10～20 条、10～30 分钟、横竖屏混合、一个事件覆盖五类镜头角色，以及全部画质/声音/人物负样本。
- `identity_bootstrap`：只用于先标定跨素材人物识别。仍要求 10～20 条、10～30 分钟、中文和空格路径、同一人物跨至少 3 条素材且覆盖换衣/侧脸/光照变化，并至少包含另一个不同人物；不要求横竖屏混合、事件叙事角色或粗剪负样本。

`identity_bootstrap` 通过只能说明人物真值集结构合格，不能用于宣称 Vlog 选镜、叙事或预览质量通过。完整 MVP 验收仍必须使用 `full_vlog`。

## 校验命令

先对一个或多个候选目录做只读盘点：

```bash
npm run vlog:inventory-dataset -- /absolute/path/to/videos /another/path
```

需要逐文件机器可读结果时追加 `--json`。盘点命令按真实文件 inode
去重，并通过 FFprobe 输出时长、尺寸、横竖屏和音轨；它不会复制素材，
也不会从文件名或画面猜测 `eventKey / shotRoles / traits / identities`。
这些字段必须经人工查看原片后标注。

目录中同时存在代理、成片或缓存时，使用可重复的 basename 过滤参数：

```bash
npm run vlog:inventory-dataset -- /absolute/path/to/videos \
  --include-name "DJI_*.MP4" \
  --exclude-dir "*-cache"
```

另支持 `--exclude-name <glob>`。报告会保留 `activeFilters`，并输出文件大小、码率、
fps、codec、位深、声道和 D1～DX / I1～IX 工作量档位。

确定固定子集并填好 manifest 后再运行契约校验：

```bash
npm run vlog:validate-dataset -- /absolute/path/to/dataset/manifest.json
```

需要机器可读结果时：

```bash
npm run vlog:validate-dataset -- /absolute/path/to/dataset/manifest.json --json
```

冻结 M0 正式基线时同时要求逐素材工作量和内容 digest：

```bash
npm run vlog:validate-dataset -- /absolute/path/to/dataset/manifest.json \
  --require-workload \
  --require-sha256 \
  --verify-sha256
```

`--require-sha256` 只校验 manifest 已保存 64 位 SHA-256，不会自动重算完整文件散列。
`--verify-sha256` 会按 manifest 顺序流式读取当前媒体字节并核对 digest，但不会解码画面
或音频；正式冻结输入时必须使用，后续运行可按已验证 checkpoint 策略决定是否重验。

`identity_bootstrap` 通过文件校验后，可运行生产人物链路评测：

```bash
npm run vlog:evaluate-identity-dataset -- /absolute/path/to/dataset/manifest.json

npm run vlog:evaluate-identity-dataset -- /absolute/path/to/dataset/manifest.json \
  --provider auraface \
  --embedding-model /absolute/path/to/glintr100.onnx \
  --threshold 0.5
```

该命令只抽人物真值窄窗的中间帧，使用临时 SQLite，不写业务数据库；阈值对比时可传 `--threshold <number>`。报告包含 pair precision/recall、错误合并、B-Cubed precision/recall/F1、singleton、人物碎片率、每脸/P95 推理耗时、单素材耗时、峰值 RSS 和模型体积。SFace 与 AuraFace 必须分别标定阈值，不能跨模型复用。

存量人物合并只允许先运行只读预演：

```bash
npm run identity:merge-dry-run -- --json
```

该命令输出预计合并轮次、相似度、runner-up、出镜数量和受影响素材，不写数据库。

命令通过项目内 `@derhuerst/ffprobe-static` 读取真实文件，不修改素材，检查：

- 10～20 条素材、总时长 10～30 分钟。
- 所有路径均相对 manifest，不能越出数据集目录。
- 中文路径、带空格路径、横竖屏混合。
- 至少一个事件覆盖全景、人物、动作、细节、反应镜头。
- 模糊、抖动、重复、无声、强噪声等负样本。
- 多人同框、背影、遮挡、画外音和相似人物负例。
- 同一人物出现在至少 3 条素材，且覆盖换衣、侧脸和光照变化。
- 至少两个不同人物，用于统计错误自动合并。
- 人物标注时间范围不越过真实素材时长。

声明时长与 `ffprobe` 实测相差超过 1 秒会产生 warning；文件缺失、方向不一致、
冻结的工作量元数据漂移或必需覆盖缺失会判定失败。FFprobe 可以复核文件、时长、大小、
码率、尺寸、fps、codec、位深、声道和方向；存储类型以及模糊、遮挡、相似人物等内容标签
仍是人工/硬件校准真值，校验器只保证这些标签在固定集中有明确覆盖。

## Manifest 字段

每条 `materials` 记录包含：

- `key`：固定素材键，用于把测试集映射到 ClipIQ 的 `videoId`。
- `file`：相对 manifest 的视频路径。
- `durationSec`、`orientation`：人工清单值，运行时由 `ffprobe` 复核。
- `eventKey`：同一真实事件的分组键。
- `shotRoles`：`wide / person / action / detail / reaction`。
- `traits`：负样本或身份挑战标签。
- `identities`：人物真值时间段，`personKey` 只在该固定集内使用；多人同框素材必须提供归一化 `focusBounds`。
- `workload`：冻结 `sizeBytes / averageBitrateMbps / width / height / fps / codec /
  bitDepth / audioChannels / storageClass`。`storageClass` 使用
  `local_ssd / local_hdd / external / network / unknown`。
- `sha256`：完整媒体内容散列；正式 M0 基线要求提供，旧 manifest 和
  `identity_bootstrap` 可渐进补齐。

人物条件使用：

- `outfit_change`
- `side_face`
- `lighting_change`

## 与质量评估器衔接

`buildIdentityGroundTruthFromDataset` 接收：

- 已校验的 manifest。
- 本轮分析生成的 `PersonAppearance[]`。
- `materialKey → videoId` 映射。

它按同素材时间重叠选择最匹配的检测轨迹；标注提供 `focusBounds` 时还必须命中对应空间区域，避免多人同框时选错人物。转换结果用于生成 `evaluateVlogQuality` 所需的 `IdentityGroundTruthItem[]`。没有检测到的人物标注仍会以 `missing:*` 项进入评估，用于真实计算跨素材召回；不会被静默丢弃。

输出同时列出：

- `unmappedMaterialKeys`：尚未导入或无法映射的素材。
- `unmatchedLabelIds`：没有任何人物轨迹命中的真值段。

只要存在未映射素材，调用方就不能把身份评估标成完成。

## 当前状态

契约、文件探测、覆盖校验和身份真值转换已经自动化。仓库外已建立本机 `identity_bootstrap`：

- manifest：`~/Library/Application Support/clipiq/evaluation-datasets/人物 身份 bootstrap v1/manifest.json`
- 18 条真实素材，共 25.2 分钟；1 个主人物跨 8 条素材，另含 10 个不同人物负例
- 素材使用硬链接复用 ClipIQ 已下载文件，不复制视频，也不进入 Git
- FFprobe 和覆盖校验已通过
- 生产阈值 `0.5` 下，同人物 pair 召回 `75%`、错误合并 `0`、精确率 `100%`；侧脸低头样本保守拆开

完整 Vlog 固定集仍需另行准备经同意的生活素材，覆盖横竖屏、事件镜头角色和粗剪负样本。

2026-07-25 已在 Windows 对 `C:\Users\13605\Videos\郭庄` 做只读候选盘点：

- 发现 29 条、去重后仍为 29 条，全部 FFprobe 成功，共 `837.99s`（约 14 分钟）。
- 横屏 28 条、竖屏 1 条；29 条均带音轨。
- 机械条件只剩“候选多于 20 条，需要人工筛选固定子集”。
- 本轮端到端 smoke 只选取 `DJI_20260723114330_0001_D.MP4` 和 `DJI_20260723123723_0007_D.MP4`，用于验证真实 Shot、Planner、代理渲染和剪映草稿导入，不作为固定集质量结论。
- 目录尚未建立 `full_vlog` manifest；`eventKey / shotRoles / traits / identities` 必须人工看片标注，不能由文件名或自动盘点推断。

2026-07-24 候选盘点结果：

- ClipIQ 账号素材与现有人物固定集：发现 91 个文件，按 inode 去重 18 个，
  72 个可读取视频共 104.6 分钟，全部为竖屏，另有 1 个文件探测失败。
- 桌面 `变身` 目录与下载目录：54 个可读取视频共 13.4 分钟，横屏 12 个、
  竖屏 42 个。
- 抽检发现可用横屏候选主要是屏幕录制，不能据此宣称具备同一生活事件的
  全景、人物、动作、细节和反应镜头。完整集仍需要人工选择并确认语义真值。

## 2026-07-25 Windows 长素材端到端实跑

本轮从 `C:\Users\13605\Videos\郭庄` 选取三条连续事件素材做长片验证；它们是
真实验收样本，但尚未替代需要人工真值标注的 `full_vlog` 固定集：

| videoId | 文件 | 时长 | 源格式 |
|---|---|---:|---|
| `asset-guozhuang-long-0022` | `DJI_20260723162240_0022_D.MP4` | 80.469s | 3840×2160 / HEVC 10-bit / 音轨 |
| `asset-guozhuang-long-0023` | `DJI_20260723163326_0023_D.MP4` | 62.663s | 3840×2160 / HEVC 10-bit / 音轨 |
| `asset-guozhuang-long-0031` | `DJI_20260723192444_0031_D.MP4` | 40.448s | 3840×2160 / HEVC 10-bit / 音轨 |

验证结果：

- 三条素材均先生成可复用低码率分析代理，原始文件未改写。
- 主分析产出 4 个 Shot、14 个叙事节点；语义分段覆盖率 `99.97%`，字幕
  Shot 覆盖率 `100%`，候选时间越界和无效事件段均为 `0`。
- Planner 从 36 个合格候选中预筛 19 个，先生成 6 章故事大纲，再编译为
  105 秒横屏 `EditPlan`：走位开场 → 曝光问题 → 廊亭走拍 → 转身摆拍 →
  宣布收工 → 蓝天月亮归家。
- 最终版本包含 19 个主视频片段、29 条同期字幕和 3 段 Windows SAPI 中文旁白；
  三段旁白均写回不可变 EditPlan revision。
- 分析证据质量仍诚实标记为 `partial`：逐字时间覆盖 `80.77%`，当前没有达到
  可信阈值的跨视频人物身份，也没有独立口型活动证据，Planner 未伪造这两项能力。

会话 ID：`studio-guozhuang-long-vlog-20260725`。最终旁白版本 ID：
`edit-782f8a41-3191-4459-bb05-7d81a1ad2018`。

最终烧录字幕预览：

- 路径：`C:\Users\13605\AppData\Roaming\clipiq\editing\edit-782f8a41-3191-4459-bb05-7d81a1ad2018\preview-2ed5e8795bb40b56.mp4`
- `105.134s`，1280×720，30fps，H.264 `yuv420p`，AAC 48kHz 双声道。
- 19 个片段全部渲染，FFmpeg 完整视频/音频解码无错误。
- SHA-256：`a526889ea9393ff0a80bdbb723d190c9f8dfcc3c6ef6231e6acdbe1758396b61`。
- 1s、21s、41s、61s、81s、86s、94s、102s 抽帧人工复核确认横屏画面、
  烧录字幕、园林拍摄到蓝天/月亮/归家收尾的章节转换均已进入最终文件。

## 2026-07-25 冻结有用内容清单与成片 A/B 评价

同一三素材会话新增一份 Planner 前冻结的内容真值，用于回答“是否至少保留
80% 有用素材”，而不是要求所有文件或每个文件都被机械使用：

| 指标 | 结果 |
|---|---:|
| 原始合格候选 | 36 |
| `essential / useful` 单元 | 27 |
| 去重有用区间总时长 | `139.885498s` |
| 80% 最低保留时长 | `111.908399s` |
| 清单 digest | `01130845c86023d8146a33fd0b99088f303ee806cff962967a761ab0f19b16b7` |

冻结清单和每轮成片评价保存在仓库外：

```text
C:\Users\13605\AppData\Roaming\clipiq\editing\<planId>\evaluations\
```

每个成片 SHA 目录包含：

- `observer/content-analysis.json`：只基于真实预览画面、混音音轨和转写的内容观察。
- `review-raw.json`：独立 Reviewer 的原始结构化响应。
- 归一化评价报告：程序重算的 80% 召回、浪费率、八维评分和可引用问题。
- `runs/<iterationId>.json`：每轮晋级、拒绝和最终最佳版本。

真实 A/B 结果：

| 版本 | 时长 / 格式 | 有用内容召回 | 主观总分 | 结果 |
|---|---|---:|---:|---|
| `edit-99bc9b2d-342c-4bf7-b473-8cfa8bd9efa5` | `112.000s / 720×1280 / 30fps / H.264 + AAC` | `0.8000000043` | `69.6` | 独立盲评基线 |
| `edit-86d8a26c-d760-4d19-9186-a9ad45e6e8ca` | `112.034s / 720×1280 / 30fps / H.264 + AAC` | `0.8000000043` | `74.1` | 独立盲评晋级 |

两版均通过 FFprobe，视频为真实 30fps；评价器的 `28` 是均匀加切点抽样的观察帧
数量，不是视频总帧。完整解码确认基线版 3360 帧、候选版 3361 帧，`mpdecimate`
后仍分别有 3312 和 3276 帧；两版都不是静帧拼接。

第一层自动 Reviewer 曾以 `65.4 / 51.0` 拒绝候选版，但独立盲评复核发现其证据
包含两处事实错误：把 28 个抽样帧当作视频总帧，以及把“字幕质量差”误判成
“没有字幕”。候选版实际在 `01:18.194–01:27.194` 烧录“我们现在要离开古装了”，
任务完成到离场的闭环比基线清楚。因此在两版都满足 80% 的前提下，独立盲评以
`74.1 > 69.6` 选择候选版，并重新将其设为当前 EditPlan。

当前最佳版仍有明确待办：全量人工校正字幕，把对白归一到约 `-16 LUFS` 并限制
真峰值，压缩 `01:18–01:34` 重复的离场和蓝天描述；由于有用时长召回刚好压线，
删减必须用等时长的有效园林建立镜头或正式拍摄反应替换。固定集合同样本仍未建立
完整人工 `full_vlog` manifest，所以本结果证明端到端闭环和本次样本上的硬门禁，
不替代跨数据集质量结论。

## 2026-07-26 脚本复审数据契约

正式 Studio 流程不再用成片 A/B 分数驱动每轮重剪。Reviewer 的输入改为不含本地
源路径的结构化脚本，至少包含：

- 脚本 SHA-256、画幅、时长、章节和按时间排序的完整镜头；
- 镜头对应的真实 `clipId / candidateId / videoId`、源区间、字幕、旁白和转场；
- 每个素材的采用/排除状态及理由；
- 冻结有用内容清单和程序计算的召回率、重复浪费率、无效内容浪费率。

Reviewer 输出八维 `0–100` 分数、优点、问题和可执行修改指令。程序负责重算加权
总分，并过滤不存在的 ID；模型不能自行修改召回率或伪造素材引用。复审产物保存到
`evaluations/script/<scriptSha256>/`，因此同一脚本不会因文件名或 plan revision
混淆。

成片评价数据仍用于最终视频的编码、字幕烧录和混音回归；脚本复审用于内容定稿。
两者职责分离后，评价器不会再把抽样帧数量误当成视频总帧，也不会在脚本尚未渲染
时对画质、调色、响度或编码质量做无依据评分。

## 2026-07-26 三档素材工作量盘点

使用 `--include-name "DJI_*.MP4"` 只读盘点相机原片，郭庄的 ClipIQ 派生成片、备份和
Whisper 临时目录均未计入：

| 目录 | 原片 | 总时长 | 大小 | 平均/最高文件平均码率 | 档位 | 探测失败 |
|---|---:|---:|---:|---:|---|---:|
| 午潮山 | 20 | 14.0 分钟 | 13.00 GiB | 132.8 / 136.3 Mbps | D3 / I3 | 0 |
| 郭庄 | 29 | 14.0 分钟 | 11.24 GiB | 115.2 / 117.0 Mbps | D3 / I3 | 0 |
| 大理 | 112 | 72.0 分钟 | 62.16 GiB | 123.6 / 141.4 Mbps | D3 / IX | 0 |

三个目录均不能直接替代 `full_vlog` 固定集：午潮山和大理没有竖屏；郭庄和大理超过
20 条；大理同时超过 30 分钟。固定 Dev/Holdout 仍需按事件人工选择 10～20 条子集并
补齐语义真值。剪辑标注契约和划分规则见
[`editorial-cases.md`](./editorial-cases.md)。
