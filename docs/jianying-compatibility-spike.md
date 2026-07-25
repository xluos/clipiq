# 剪映兼容性 Spike

更新时间：2026-07-25

## 结论

2026-07-25 已在 Windows 剪映专业版 `11.1.0.14287` 完成真实素材续测。结果证明：**剪映 11.1 可以发现、打开、升级、保存、重启重开并导出由 `pyJianYingDraft 0.3.0` 生成的旧格式明文新草稿**。测试草稿使用 `new_version = 110.0.0`，包含 `C:\Users\13605\Videos\郭庄` 下两段真实 4K HEVC 素材。

本轮通过的最小闭环：

- 草稿首页可发现隔离项目。
- 两段视频按预期顺序出现在同一主视频轨，预览画面正常。
- 剪映打开后会重写 `draft_content.json` 并生成 `.bak`、`draft.extra`、`timeline_layout.json` 等自身文件；重写后内容仍是可解析的明文 JSON。
- 返回首页后可再次打开，保存后的内容哈希保持稳定。
- 手工导出成功，产物为 3840×2160、60 fps、HEVC/AAC，时长 `10.38s`。
- 只新增 `ClipIQ Spike 11.1 20260725`，草稿目录从 18 个变为 19 个，没有覆盖已有项目。

这证明 M5 可以采用“**ClipIQ 内部 `EditPlan` 为唯一事实源，单向生成独立旧格式明文草稿，再交给剪映升级保存**”的路线，不需要读写用户在新版剪映中产生的加密草稿。

第二轮组合草稿进一步验证了 BGM、中文 TTS 旁白、中文字幕、章节标题、叠化、自定义 PNG 贴图和关键帧。它在剪映内实际播放正常，导出成片也保留了这些内容；关闭全部剪映进程后重启，仍可再次打开。

`exporterReady` 暂时仍保持 `false`。九项门禁现在只剩“源素材移动或缺失时，剪映与 ClipIQ 都给出明确诊断”以及正式带哈希证据报告尚未完成。正式 exporter 还需要把本轮脚本收敛为 Node/Electron 可调用的原子导出桥，并为所有草稿及内容对象使用唯一 ID。

## 2026-07-25 Windows 11.1 实机续测

| 项目 | 值 |
|---|---|
| 系统 | Windows 11（x64） |
| Python | 3.11.9 |
| 剪映专业版 | 11.1.0，build `11.1.0.14287` |
| bundle ID | `com.lemon.lv` |
| 安装路径 | `C:\Users\13605\AppData\Local\JianyingPro\Apps\11.1.0.14287\JianyingPro.exe` |
| 草稿根目录 | `C:\Users\13605\AppData\Local\JianyingPro\User Data\Projects\com.lveditor.draft` |
| 隔离草稿 | `ClipIQ Spike 11.1 20260725` |
| 草稿生成器 | `pyJianYingDraft 0.3.0`，commit `c3318066d964744e2bfc66f75c71745fe8cea52a` |
| 源素材 | `DJI_20260723114330_0001_D.MP4` + `DJI_20260723123723_0007_D.MP4` |
| 草稿时间线 | 1 条视频轨，2 个片段，`10,361,000µs`，3840×2160，60 fps |
| 导出产物 | `C:\Users\13605\Videos\JINGZHEN\ClipIQ Spike 11.1 20260725.mp4` |
| 导出探针 | HEVC 3840×2160 60 fps `10.366667s`；AAC 44.1kHz 双声道 `10.379002s` |
| 导出 SHA-256 | `6ad5814e0e6339f56056b15809a08b9b87f0739d1e2f5c3a8ca2abd6f950320b` |

### 富内容组合草稿

| 项目 | 值 |
|---|---|
| 隔离草稿 | `ClipIQ Rich Spike 11.1 20260725` |
| 生成脚本 | `scripts/create-jianying-rich-spike.py` |
| 草稿时间线 | 6 条轨道，`9,600,000µs`，3840×2160，30 fps |
| 视频 | 2 个真实 4K HEVC 片段，保留原声 |
| 音频 | 环境音床 + Microsoft Huihui Desktop 中文 TTS 旁白 |
| 文本 | 主标题、中文字幕、章节标题 |
| 视觉包装 | 500ms 叠化 + PNG 地点贴图 + 缩放/透明度关键帧 |
| 剪映升级后结构 | `new_version = 164.0.0`；6 tracks / 3 videos / 2 audios / 3 texts / 1 transition / 3 animations / 4 overlay keyframes |
| 导出产物 | `C:\Users\13605\Videos\JINGZHEN\ClipIQ Rich Spike 11.1 20260725.mp4` |
| 导出探针 | HEVC Main 10，3840×2160，30 fps，`9.61s`；AAC 44.1kHz 双声道 |
| 导出大小 | `22,637,364` bytes |
| 导出 SHA-256 | `5e340e1d4c2e9aabde9a7edbcd52ccb3dd490b95b4eccbe07553a916a1244f78` |

组合草稿首次打开时，剪映把旧 schema 升级到 `164.0.0`。升级后的明文快照仍有完整轨道、素材、转场和关键帧；关闭剪映后文件会进入剪映自己的编码格式，因此 ClipIQ 仍坚持单向生成，不尝试回读新版草稿。

导出文件已用 FFmpeg 从头到尾解码，288 帧视频和完整 AAC 音频均无错误。2 秒成片帧可见主标题、中文字幕和 PNG 地点贴图；3.58 秒帧可见两段真实素材的叠化。

### 实测过程

1. 在临时目录生成草稿，先解析 JSON、检查轨道/片段数量，并确认两个素材绝对路径均存在。
2. 确认目标草稿目录不存在后，只把这一份新草稿复制进真实草稿根目录。
3. 启动剪映 11.1；首页第一张本地草稿卡片识别到该项目。
4. 打开草稿，预览正常；时间线显示两个 DJI 文件，第一段后紧接第二段。
5. 返回首页后再次打开；`draft_content.json` 哈希保持 `d0260851618ee1f8a791b9bbc1851ce133f2926754ec899cb5fa594b3a36de18`。
6. 从“文件 → 导出”进入导出面板并完成导出；剪映显示“导出成功”。
7. 用 `ffprobe` 独立检查导出文件的编码、画布、帧率、音频和时长。

### 对实现路线的约束

- 只支持创建新草稿；写入前要求目标目录不存在，使用临时目录生成和校验后再原子落位。
- ClipIQ 不把剪映草稿当数据源，不读取新版加密草稿来回写。
- 每个草稿和内容对象必须生成唯一 ID；不能直接沿用 `pyJianYingDraft` 模板里的固定 `draft_id` / `id`。
- 素材路径写入前必须存在，导出报告记录绝对路径、大小和 SHA-256。
- 剪映首次打开后的 schema 升级由剪映完成；ClipIQ 只对首个精确目标 `11.1.0.14287` 维护兼容记录。

## 测试环境

以下为 2026-07-24 初次审计环境，保留作为历史基线：

| 项目 | 值 |
|---|---|
| 系统 | macOS 15.7.7（arm64） |
| Node.js | 22.22.2 |
| Python | 3.11.14 |
| FFmpeg | 8.1.1 |
| 剪映专业版 | 未安装 |
| CapCut | 未安装 |
| 剪映草稿目录 | 不存在 |
| CapCut 草稿目录 | 不存在 |

## 自动环境探测

已增加只读探测命令：

```bash
npm run vlog:probe-editing-app -- --json
```

探测内容：

- `/Applications` 和用户 `Applications` 下的剪映专业版 / CapCut。
- `Info.plist` 中的 bundle ID、版本号和 build。
- macOS 常见草稿根目录及用户目录中发现的同类路径是否存在、可读、可写，以及已有项目数。
- 当前精确版本是否进入真机验证矩阵。

命令不会启动应用、创建草稿目录或修改已有项目。renderer 也可以通过 `detectEditingAppEnvironment()` IPC 读取同一份报告。

2026-07-25 Windows 当前机器实测：

- `readiness = ready_for_spike`
- `exporterReady = false`
- 检测到剪映专业版 `11.1.0.14287`
- 剪映草稿根目录存在、可读写，组合续测后当前 20 个项目
- CapCut 未安装
- 退出码为 `0`，但 `TARGET_VERSION_UNVERIFIED` 仍会阻止正式 exporter 解锁

真机验证矩阵目前仍保持空。五个固定用例、重启重开和手工导出已经通过；仍需完成源素材缺失诊断并生成通过九项门禁的正式报告，之后才能加入 `VERIFIED_EDITING_APP_TARGETS`。

## 真机报告门禁

已增加可复核的报告契约和只读校验命令：

```bash
cp docs/jianying-spike-report.example.json /path/to/spike/report.json
npm run vlog:validate-jianying-spike -- /path/to/spike/report.json
```

报告中的 fixture manifest 和证据路径都相对于 `report.json` 所在目录。校验命令会重新读取当前机器，而不是信任报告内的环境声明，并同时检查：

1. 当前应用的 kind、名称、bundle ID、version、build 和安装路径与报告完全一致。
2. 当前环境仍为 `ready_for_spike`，草稿根目录仍可读写。
3. 隔离草稿目录真实存在，且是草稿根目录的严格子目录。
4. fixture manifest 和每项证据文件真实存在、不是符号链接，SHA-256 与报告一致。
5. 以下九项检查全部为 `passed` 且各自至少有一份有效证据：
   - 视频裁切、排序和时间线
   - 原声、BGM 和旁白音轨
   - 中文字幕
   - 转场和自定义图片贴图
   - 保存、退出、重启和重开
   - 手工导出
   - 中文和空格路径
   - 源素材移动或缺失诊断
   - 用户已有草稿未被覆盖

命令返回 `0` 才表示报告有效；未通过返回 `1`，参数或 JSON 无法读取返回 `2`。`passedCheckCount` 只统计证据文件和哈希也验证成功的项目，不能靠手改 `status = passed` 增加。

有效报告会产生带 `bundleId / version / build / reportId / testedAt` 的 `target`。支持矩阵也要求这些字段完整匹配，只有版本号不能解锁 exporter。示例报告故意保持全部 `not_run` 和占位字段，用于填写模板，不是通过凭证。

## 固定测试素材

测试素材全部在临时目录生成，不写入 ClipIQ 数据目录：

- 两段各 2 秒、带原声的 720×1280 H.264/AAC 视频。
- 4 秒 BGM。
- 4 秒旁白音频。
- 两条中文字幕 SRT。
- 一张 PNG 自定义贴图。
- 所有草稿、素材和文件名均包含中文与空格。

## 候选实现审计

### `capcut-cli`

审计版本：

- npm 包版本：`0.14.0`
- Git commit：`233357fb69da2213ea879f6be912c728e5189001`
- 仓库：<https://github.com/renezander030/capcut-cli>

结构验证结果：

- 可创建两段视频并排序。
- 可添加 BGM 和旁白音轨。
- 可导入两条中文字幕。
- 可添加叠化和 PNG 叠加轨。
- 中文、空格路径可用。
- `lint` 为 0 error / 0 warning。
- 自带 FFmpeg 代理渲染可生成 4 秒 H.264/AAC 文件。
- 当前机器 FFmpeg 不含 `drawtext`，代理渲染中的字幕烧录被明确跳过。

不满足点：

- `init` 使用的内置模板固定为 `platform.app_source = "cc"`、`app_version = "6.5.0"`，本轮生成的是 CapCut 草稿，不是剪映原生草稿。
- `--jianying` 只切换转场、特效等枚举命名空间，不会把新建草稿变成剪映草稿。
- 项目自身兼容矩阵把剪映 `6.0+` 加密草稿标为不可直接修改；只能检测，不能解密。
- `init --help` 会把 `--help` 当项目名并产生写入，不适合作为未经封装的 Electron 子进程接口。本轮意外生成的默认 CapCut 测试目录已立即移出原路径并保存在临时恢复目录。

判断：适合继续评估 CapCut 国际版路线，不足以证明新版剪映兼容。

### `pyJianYingDraft`

审计版本：

- Python 包版本：`0.3.0`
- Git commit：`c3318066d964744e2bfc66f75c71745fe8cea52a`
- 仓库：<https://github.com/GuanYixuan/pyJianYingDraft>

结构验证结果：

- 成功生成独立 `draft_content.json`。
- 主视频轨包含两段裁切素材。
- BGM、旁白各自位于独立音轨。
- 中文字幕生成两个 `type = "subtitle"` 文本素材。
- 叠化转场包含 300ms 时长和剪映资源 ID。
- PNG 自定义贴图位于独立视频叠加轨。
- 素材路径包含中文和空格时均可解析，所有引用文件存在。

未验证点：

- Windows 剪映 11.1 已验证两视频富内容草稿可发现、打开、播放、保存、完整退出后重启重开和导出。
- BGM、旁白、字幕、标题、叠化、PNG 贴图和关键帧已在 11.1 中完成组合真机验证。
- 当前实测是“新建明文草稿后由剪映升级”的单向路线，没有验证读取或修改新版加密草稿。
- 项目文档说明 macOS 支持草稿生成和模板模式，但不支持自动导出；新版模板读取还可能需要额外 `fallback_loader`。

判断：已证明适合首个 Windows 11.1 单向草稿导出实现；正式接入前仍需补齐源素材缺失诊断、唯一 ID/原子落位封装和正式证据报告。

### 自建 exporter

本轮不实现。缺少目标版本创建的最小真实草稿样本时，自建 schema 只会重复第三方项目的逆向工作，无法提高可打开率。

## 五个固定用例状态

| 用例 | 结构验证 | 剪映真机验证 |
|---|---|---|
| 两段视频裁切、排序 | 通过 | 通过：11.1.0.14287 |
| 原声、BGM、旁白 | 通过 | 通过：双音轨进入草稿和 AAC 成片 |
| 中文字幕 | 通过 | 通过：播放和导出帧均可见 |
| 叠化和自定义 PNG 贴图 | 通过 | 通过：导出转场帧和贴图关键帧可见 |
| 重启、重开、保存、手工导出 | 不适用 | 通过：完全退出剪映后重启重开，4K 成片导出成功 |

## 真机续测清单

1. 移动一份隔离测试源素材，验证剪映和 ClipIQ 都能给出明确缺失诊断，再恢复素材。
2. 把本轮截图、导出文件和诊断日志整理为稳定证据，计算 SHA-256 后填写真机报告。
3. 运行 `vlog:validate-jianying-spike`；只有返回 `0` 并产生 `target`，才把该目标写入支持矩阵并启动正式 M5 草稿导出器。
