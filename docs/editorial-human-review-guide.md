# Dev Case 人工评审操作指南

更新时间：2026-07-27

本文只适用于三份已冻结的 **Dev authoring packet**。它说明如何生成和使用离线 HTML
表单、导出清单，并在页面之外完成本地签名。表单不是 Holdout 工具，也不会把机器草稿
自动升级为人工真值。

## 1. 当前三份表单

每份 HTML 只绑定一份 packet，不能混用：

| 表单 | Dev 素材目录 | 必须精确选择的相机序号 | 选择完成标记 |
|---|---|---|---:|
| 午潮山 ridge checkpoint | `C:\Users\13605\Videos\午潮山` | `0062 / 0064 / 0069` | `3 / 3` |
| 郭庄 full day | `C:\Users\13605\Videos\郭庄` | `0002 / 0003 / 0016 / 0019 / 0023 / 0031` | `6 / 6` |
| 大理双廊 | `C:\Users\13605\Videos\大理` | `0121 / 0142 / 0143 / 0149 / 0152` | `5 / 5` |

序号只用于人工复核；页面“本组文件”列表中显示的完整文件名和文件大小才是本次选择的
绑定值。不要选择同目录中的其他文件，也不要用文件名相近的导出片、代理文件或备份替代
原素材。

以下素材属于封存边界，不能在本流程中打开、选择、播放、解码或加入表单：

- 午潮山 `0078–0080`
- 大理 `0183–0185`

午潮山 `0070–0077` 也不在当前三条 Dev packet 中。它们只用于已经记录的事件边界说明，
本次表单不要选择。

## 2. 生成三份离线 HTML

在仓库根目录打开 PowerShell：

```powershell
Set-Location Z:\home\xluos\ai-workspace\clipiq

$base = Join-Path $env:APPDATA `
  "clipiq\evaluation-datasets\editorial-m0-candidate-pool-v2"
$reviewRoot = Join-Path $base "human-review\use-this"
New-Item -ItemType Directory -Path $reviewRoot -Force | Out-Null

$wuchaoshanPacket = Join-Path $base `
  "dev-authoring-wuchaoshan-ridge-checkpoint-v1.packet.json"
$guozhuangPacket = Join-Path $base `
  "dev-authoring-guozhuang-full-day-v1.packet.json"
$daliPacket = Join-Path $base `
  "dev-authoring-dali-shuanglang-v1.packet.json"
```

分别生成三份表单：

```powershell
npm run vlog:editorial-review-form -- `
  --packet $wuchaoshanPacket `
  --output (Join-Path $reviewRoot "wuchaoshan.review-form.html")

npm run vlog:editorial-review-form -- `
  --packet $guozhuangPacket `
  --output (Join-Path $reviewRoot "guozhuang.review-form.html")

npm run vlog:editorial-review-form -- `
  --packet $daliPacket `
  --output (Join-Path $reviewRoot "dali.review-form.html")
```

生成器只读取命令中指定的 packet 和仓库内静态模板，不读取、枚举、哈希或探测任何素材
目录。输出是无外部依赖的单文件 HTML，CSP 禁止网络连接。命令拒绝覆盖已有输出；重新
生成时应使用新文件名，不能先覆盖旧评审记录。

建议按素材量从小到大依次完成：午潮山、郭庄、大理。不要同时打开三份表单，以免把草稿
导入错误的 packet。

## 3. 精确选择 Dev 文件

双击对应 HTML 后，先在左侧“看片与取点”区域加载本组 Dev 素材。

### 目录模式

支持 File System Access API 的浏览器会显示“选择素材目录”。选择表格中与当前表单对应的
那个目录即可。页面不会遍历目录；它按 packet 内的相对文件名逐个调用直接文件句柄，只
读取本组指定文件。

### 精确文件模式

如果浏览器没有目录模式，点击“精确选择素材”，一次只选择页面“本组文件”列出的文件。
页面拒绝清单外文件、重复文件和字节数不匹配的文件。

无论使用哪种模式，都必须确认右上角计数达到 `3 / 3`、`6 / 6` 或 `5 / 5`，再开始正式
评审。页面会分块读取每个已选文件并核对文件名、字节数和 packet 冻结的 SHA-256；大
文件需要等待进度达到 `摘要已验证`。任何一项摘要不一致都会拒绝该组素材。后续
`finalize` 仍会复核外置授权和数据身份。

素材只通过本机 `blob:` URL 交给页面内播放器，不上传。若浏览器不能解码 HEVC，可用
系统播放器打开同一个精确 Dev 文件，在表单中手动填写秒数；仍不得改选其他素材。

## 4. 填写表单

### 评审身份

先填写：

- `Manifest ID`：由本轮 Case 管理者给出的 manifest 标识。
- `Reviewer ID`：必须与仓库外 reviewer trust store 中的 `reviewerId` 完全一致。
- `Reviewer 姓名`：实际承担判断责任的人。
- `Signing key ID`：必须与同一 trust store 中授权给该 reviewer 的公钥 `keyId` 一致。

`Signing key ID` 只是公开标识，不是私钥。页面没有私钥输入框，也不应该接触私钥文件。

### 八类判断

表单按依赖顺序组织：

1. 事件边界与人工参考。
2. 每条素材的时间段、必须保留和建议删除。
3. Setup、Action、Obstacle、Turn、Reaction、Result、Ending。
4. 可用与不可用的叙事技法。
5. 铺垫兑现、真实反转和伪反转负例。
6. 相关与不相关 B-roll。
7. 允许与禁止切点。
8. 音乐进入、情绪变化和退出窗口。

每个 checklist 都必须选择一个显式决定并填写评审备注：

- `accept`：逐字接受 packet 中完整的机器投影。
- `change`：保留该判断方向，但由人工提交完整修正版。
- `reject`：拒绝机器判断，并由人工提交完整替代答案。

当前只有 `event-boundary` 有完整机器投影。其他项目的机器投影都是 `null`，因此不能选择
`accept`，只能由真人完整填写 `change` 或 `reject`。机器事件名、机器 Range 或历史转写
都只是提示，不能代替完整看片和听声。

时间段、故事节点和技法之间的引用都通过页面控件选择。不要导出后手工编辑 JSON 来绕过
页面校验。午潮山的叙事边界只能到第一处山脊观景 checkpoint，不能写成登顶或完成整段
徒步。

## 5. 草稿与完成清单

“保存草稿”导出 `reviewStatus: "incomplete"` 的 worksheet。草稿：

- 没有签名；
- 不能交给 `sign-review`；
- 可通过同一 HTML 的“导入草稿”继续填写；
- 会校验 packet ID、packet digest、checklist、机器投影及其 digest，不能跨表单导入。

页面会尽力在浏览器本地存储中保存进度，但这不是归档保证。每次暂停前都应显式导出草稿。

“完成并导出”会先检查必填项、时间范围、Range 引用、技法联动和各类最低覆盖。通过后，
页面要求 reviewer 再确认已经完整看片、听声，并写入 canonical ISO 确认时间，导出
`reviewStatus: "completed"` 的 worksheet。

如果完成后发现错误，不要直接改 JSON。把它导回原 HTML，修改后重新导出，并保留不同的
文件名。只有最终确认的 completed worksheet 可以进入签名。

## 6. 在页面之外本地签名

准备两个仓库外文件：

- reviewer trust store：只包含已授权公钥、角色、`reviewerId` 和 `keyId`；
- reviewer Ed25519 PKCS#8 私钥：使用规范化绝对路径，文件不得位于仓库内。

私钥不能粘贴进 HTML、worksheet、聊天、日志或仓库，也不能与表单一起发送。关闭 HTML
后，在 PowerShell 中把三份实际完成清单的绝对路径赋给变量：

```powershell
$reviewerTrust = "C:\secure\clipiq\trusted-reviewer-keys.json"
$reviewerPrivateKey = "C:\secure\clipiq\reviewer-ed25519-pkcs8.pem"

$wuchaoshanWorksheet = "C:\path\to\wuchaoshan.completed.worksheet.json"
$guozhuangWorksheet = "C:\path\to\guozhuang.completed.worksheet.json"
$daliWorksheet = "C:\path\to\dali.completed.worksheet.json"
```

分别签名：

```powershell
npm run vlog:sign-editorial-review -- `
  --packet $wuchaoshanPacket `
  --worksheet $wuchaoshanWorksheet `
  --reviewer-trust $reviewerTrust `
  --private-key $reviewerPrivateKey `
  --output (Join-Path $reviewRoot "wuchaoshan.signed-review.json")

npm run vlog:sign-editorial-review -- `
  --packet $guozhuangPacket `
  --worksheet $guozhuangWorksheet `
  --reviewer-trust $reviewerTrust `
  --private-key $reviewerPrivateKey `
  --output (Join-Path $reviewRoot "guozhuang.signed-review.json")

npm run vlog:sign-editorial-review -- `
  --packet $daliPacket `
  --worksheet $daliWorksheet `
  --reviewer-trust $reviewerTrust `
  --private-key $reviewerPrivateKey `
  --output (Join-Path $reviewRoot "dali.signed-review.json")
```

Node 签名流程按以下顺序 fail closed：

1. 读取并校验 packet、completed worksheet 和公开 reviewer trust store。
2. 复核 worksheet 与 packet 的精确绑定。
3. 使用临时内存密钥执行完整 Case 语义 preflight，检查 final value、时间、Range 引用、
   技法联动和最低覆盖。
4. 核对 `Reviewer ID` 与 `Signing key ID` 是否由 trust store 唯一授权。
5. **只有以上步骤全部通过后才读取真实私钥。**
6. 签名后立即用信任库公钥验签，再以不覆盖方式发布 signed review。

因此，表单错误、跨 packet 草稿、无效 trust 或 reviewer/key 不匹配不会触碰真实私钥。
signed review 只包含决定、摘要和签名，不包含私钥。

## 7. 交付与后续 finalize

每组交付以下四项即可：

- 原始 authoring packet；
- 最终 completed worksheet；
- signed review；
- 使用的 reviewer trust store 版本或其外置 digest。

签名不等于 Case 已经冻结。维护者还必须使用同一 packet、正式 dataset、对应 Dev
allowlist 及其外置 pin 运行 `finalize`。`finalize` 再次验证数据集事件身份、源摘要边界和
reviewer 签名，通过后才产生 finalized Dev Case。

三份 Dev 表单也不满足 M0 的全部人工门槛：后续仍需补足至少两个隔离 Holdout 事件和
Stress Case。Holdout 必须由隔离的里程碑流程处理，不能复用本文 HTML、Dev 私钥操作或
日常调参路径。

## 8. 停止条件

遇到以下任一情况立即停止，不要尝试“改 JSON 让它通过”：

- 页面列出的文件不在上述 Dev 序号内；
- 文件选择计数无法达到本组总数；
- packet digest 或导入草稿绑定不一致；
- reviewer trust 中找不到唯一匹配的 reviewer/key；
- Node Case preflight 失败；
- 私钥路径位于仓库内、是链接、权限过宽或无法安全读取；
- 任何步骤要求打开午潮山 `0078–0080` 或大理 `0183–0185`。

保存错误信息和相关非敏感 artifact 路径，交由 Case 管理者修正输入。不要复制私钥内容。
