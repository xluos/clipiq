# 人脸向量模型制品审计

本文件记录 ClipIQ 人脸识别候选的代码、权重、训练数据声明和再分发状态。
模型能够下载或运行，不代表允许随产品发布。

## 可用于生产或生产评测

### SFace 2021dec

- 状态：当前生产基线。
- 制品：`face_recognition_sface_2021dec.onnx`
- SHA-256：`0ba9fbfa01b5270c96627c4ef784da859931e02f04419c829e83484087c34e79`
- 输出：128 维。
- 来源：[OpenCV Zoo SFace](https://github.com/opencv/opencv_zoo/tree/main/models/face_recognition_sface)
- 许可：模型目录声明 Apache-2.0。
- 输入契约：112×112、RGB NCHW、`0..255`，使用 SFace 五点模板。

### AuraFace-v1

- 状态：允许进入本地 A/B 评测；通过 ClipIQ 真人固定集门禁前不替换 SFace。
- 制品：`glintr100.onnx`
- 版本：AuraFace 1.0 / ResNet100 / Additive Angular Margin。
- SHA-256：`a7933ea5330113b01c9b60351d8f4c33003f145d8470ac5f0e52ee2effe25c60`
- 字节数：`260694151`
- 输出：512 维。
- 来源：[fal/AuraFace-v1](https://huggingface.co/fal/AuraFace-v1)
- 精确下载地址：[glintr100.onnx](https://huggingface.co/fal/AuraFace-v1/resolve/main/glintr100.onnx?download=true)
- 许可：模型仓库与制品声明 Apache-2.0；仓库包含完整 Apache 2.0 文本。
- 训练数据声明：模型卡声明使用商业及公开可用数据训练，面向商业使用；没有公开训练集明细，因此仍需在发布清单中保留该声明和上游版本。
- 输入契约：独立 ArcFace 112×112 五点模板，RGB NCHW，`(pixel - 127.5) / 127.5`。
- 运行约束：ONNX Runtime Node CPU；模型路径、大小和 SHA-256 必须全部匹配。

## 仅研究评测

### AdaFace R18

- 状态：仅本地研究，不进入可分发清单。
- 原因：代码仓库为 MIT，但不同预训练权重来自 CASIA-WebFace、VGGFace2、WebFace 等不同数据源；逐个权重完成训练数据和再分发审计前不能发布。
- 来源：[AdaFace 官方仓库](https://github.com/mk-minchul/AdaFace)

### OpenVINO face-recognition-resnet100-arcface

- 状态：等待锁定精确 Open Model Zoo 制品版本、下载地址、SHA-256、输入输出契约和模型级许可后再接入评测。
- 不接受只记录模型显示名称而没有精确制品身份的接入。

## 排除

- InsightFace `buffalo_*`、`antelope*` 等官方预训练包：官方许可说明预训练模型仅限非商业研究。
- EdgeFace：CC BY-NC-SA，不满足商业分发要求。
- GhostFaceNet：预训练权重和训练数据再分发许可未完成审计。

## 上线门禁

1. 不同人物错误自动合并数为 `0`。
2. 同人物跨素材召回率、B-Cubed F1、碎片率和 singleton 指标优于 SFace。
3. singleton 预测人物数量相对 SFace 至少下降 `20%`。
4. 记录每脸推理耗时、P95、单素材耗时、峰值 RSS 和模型体积。
5. Windows/macOS CPU 可运行，断网后可重复推理。
6. 存量库只能先输出 dry-run；不得由评测或读取路径写回。

## 当前评测记录

- 2026-07-27：已在 23 条现有素材、233 个历史人物区间上完成 SFace 与 AuraFace
  同链路只读回放。AuraFace 未超过 SFace 的 B-Cubed F1，CPU 每脸耗时约为
  SFace 的 2.7～3.3 倍，因此继续保持评测候选状态。详见
  [`person-identity-auraface-replay-20260727.md`](./person-identity-auraface-replay-20260727.md)。
- 该回放使用历史预测标签，`gateEligible=false`；人工真人固定集缺失，不能据此
  宣称通过“错误自动合并数为 0”的上线门禁。
