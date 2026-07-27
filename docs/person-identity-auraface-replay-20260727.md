# AuraFace 现有素材回放（2026-07-27）

## 结论

AuraFace-v1 已完成本地模型校验和同链路回放，但当前结果不足以替换生产默认
SFace。AuraFace 保留为评测候选；在恢复或重建人工真人固定集并通过“错误自动
合并数为 0”之前，不进入生产人物索引。

## 制品

- 模型：`fal/AuraFace-v1` 的 `glintr100.onnx`
- 大小：`260694151` 字节
- SHA-256：`a7933ea5330113b01c9b60351d8f4c33003f145d8470ac5f0e52ee2effe25c60`
- 许可：Apache-2.0
- 本机位置：`%LOCALAPPDATA%\AIModels\auraface\glintr100.onnx`
- 模型清单 ID：`auraface`
- 能力标记：`face_embedding_evaluation`，不作为生产默认能力发布

## 回放集

从现有 `data.db` 只读生成：

- 23 条已有素材
- 233 个带历史 `person_id` 的出镜区间
- 50 个历史人物标签
- 原视频通过硬链接进入本机评测目录，未复制或改写原文件
- 抽帧缓存供不同模型和阈值复用

本回放集的标签来自历史 SFace 聚类，不是人工真值。评测器会把报告标记为
`labelSource=historical_predictions`、`gateEligible=false`，即使指标看似通过，
也不能作为上线门禁。

## 同链路结果

固定 YuNet、五点检测、抽帧、Tracker、Assignment 和聚类流程，只替换 embedding
模型与模型级阈值：

| Provider | 阈值 | Pair Recall | Pair Precision | 历史标签冲突 pair | B-Cubed F1 | 碎片人物 | 预测人物 | 每脸均值 | P95 | 峰值内存 |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| SFace | 0.5 | 65.1% | 71.4% | 1480 | 73.8% | 6/50 | 67 | 29.2 ms | 45.6 ms | 268 MB |
| AuraFace | 0.3 | 94.8% | 50.4% | 5302 | 72.4% | 4/50 | 17 | 97.2 ms | 170.7 ms | 645 MB |
| AuraFace | 0.4 | 46.3% | 75.0% | 879 | 69.3% | 5/50 | 110 | 82.8 ms | 121.7 ms | 617 MB |
| AuraFace | 0.5 | 45.1% | 79.5% | 662 | 69.8% | 6/50 | 118 | 79.4 ms | 116.5 ms | 658 MB |

“历史标签冲突 pair”不能解释为真实不同人物错误合并：历史标签本身包含 SFace
造成的碎片，并且同一标注帧可能检测到多个脸。它只用于比较候选的相对行为。

AuraFace 0.3 能减少 singleton 和人物碎片，但会明显过度聚合；0.4/0.5 更保守，
但 B-Cubed F1 均未超过 SFace。AuraFace CPU 每脸耗时约为 SFace 的 2.7～3.3
倍，模型体积约为 6.7 倍，峰值内存约为 2.3～2.5 倍。

## 复现

```powershell
npm run identity:build-replay-dataset

npm run vlog:evaluate-identity-dataset -- `
  "$env:APPDATA\clipiq\evaluation-datasets\人物 身份 historical replay 20260727\manifest.json" `
  --historical-replay `
  --frame-cache "$env:APPDATA\clipiq\evaluation-datasets\人物 身份 historical replay 20260727\frame-cache" `
  --provider auraface `
  --embedding-model "$env:LOCALAPPDATA\AIModels\auraface\glintr100.onnx" `
  --yunet-model "$env:LOCALAPPDATA\AIModels\yunet\face_detection_yunet_2023mar.onnx" `
  --threshold 0.4
```

## 上线门禁

1. 恢复或重建人工真人固定集，补齐侧脸、低头、眼镜、强弱光、模糊、遮挡、
   跨设备和相似人物负例。
2. 对 SFace 与 AuraFace 分别标定阈值，不跨模型比较向量。
3. 只有 AuraFace 在错误自动合并数为 0 时仍提高跨素材召回、B-Cubed F1，并使
   单出镜人物数量至少下降 20%，才允许接入生产人物索引。
4. 切换生产模型前先实现按 `embedding_model` 隔离的图库回填和存量 dry-run；
   不覆盖 SFace 证据，不直接迁移人物归属。
