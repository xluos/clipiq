# 播放后端演进方案：Chromium + libmpv Render API

状态：暂缓实施  
记录日期：2026-07-28  
当前方案：Chromium 原生播放优先，不兼容素材使用 H.264 + AAC 播放代理

## 背景

Electron 内置 Chromium 无法稳定解码部分 HEVC Main 10、10-bit 和 HDR 素材。当前实现会对不兼容素材按需生成 H.264 8-bit + AAC 播放代理，能够保证播放器、分析和导出职责分离，但高分辨率、高帧率代理可能占用较多磁盘空间。

更换 Video.js、Plyr 等前端播放器无法改变 Chromium 的编解码能力。长期优化方向是引入 libmpv，通过 Render API 直接解码原片，并把 GPU 纹理送入 Chromium 渲染管线。

## 决策

后续采用混合播放架构：

```text
素材
 ├─ Chromium 可直接解码
 │   └─ HTML video + Media Chrome
 ├─ HEVC / 10-bit / HDR，且 libmpv 可用
 │   └─ libmpv Render API → GPU 共享纹理 → Chromium
 └─ libmpv 不可用或播放失败
     └─ H.264 8-bit + AAC 播放代理
```

以下职责保持不变：

- 素材播放根据兼容性选择 Chromium、libmpv 或播放代理。
- 分析继续使用独立的 analysis proxy。
- 时间线和最终导出继续引用原片。
- libmpv 失败不得阻塞素材列表、分析或导出。

## 不采用的方案

- 不依赖 Windows HEVC 扩展。
- 不通过更换 Web 播放器解决编解码问题。
- 不使用 WebAssembly 解码 4K 10-bit 视频。
- 不把 mpv 原生窗口通过 `--wid` 覆盖到 Electron 页面上。该方式会引入窗口层级、DPI、裁剪、全屏和 HTML 控件遮盖问题。
- 不要求最终用户安装 Visual Studio、Xcode、Homebrew 或 libmpv SDK。
- 不把 mpv 独立进程的 JSON IPC 方案称为 libmpv Render API；两者是不同接入方式。

## 目标架构

### Renderer

建立统一的 `PlayableMedia` 接口，播放器控件不感知底层后端：

```ts
type PlaybackBackend = "chromium" | "libmpv" | "proxy";

type PlaybackState = {
  backend: PlaybackBackend;
  currentTime: number;
  duration: number;
  paused: boolean;
  volume: number;
  muted: boolean;
  buffering: boolean;
  error?: string;
};
```

统一支持：

- 打开、播放、暂停、停止。
- 精确跳转和进度同步。
- 音量、静音、倍速和循环。
- 加载、结束和失败事件。
- 画面尺寸、旋转和色彩信息。
- 页面切换时销毁会话，不残留解码器或音频设备。

现有 Media Chrome 继续作为视觉控件层。libmpv 后端需要提供与 HTMLMediaElement 等价的状态适配器，不能在各个页面分别实现控制逻辑。

### Electron Main

增加统一播放路由：

```text
probe source
  → Chromium 兼容：返回 direct
  → libmpv runtime 可用：返回 libmpv session
  → 其他情况：ensure playback proxy
```

Main 进程负责：

- ffprobe 兼容性分类。
- libmpv runtime 和 GPU 互操作能力检测。
- 播放会话创建、隔离和销毁。
- 播放代理兜底。
- 进程退出、窗口关闭和 renderer 崩溃后的资源回收。

读取素材列表不得触发代理生成、数据库写回或 libmpv 会话创建。

### Native Render Bridge

目标数据路径：

```text
Windows:
libmpv OpenGL Render API
  → WGL / D3D11 互操作纹理
  → D3D11 shared handle
  → Electron sharedTexture
  → VideoFrame / WebGPU

macOS:
libmpv OpenGL Render API
  → IOSurface
  → Electron sharedTexture
  → VideoFrame / WebGPU
```

要求：

- 使用 N-API，按平台和架构发布预编译模块。
- Native 回调不得直接执行耗时 JS。
- libmpv 事件循环与 Electron 主线程解耦。
- 同一时间只发送仍有效的最新帧，避免 renderer 处理不过来时积压。
- 正确管理 shared texture 的释放回调，不能在 Chromium 使用完纹理前复用或销毁资源。
- GPU 互操作失败时允许切换到软件帧模式进行诊断，但软件模式不作为 4K 60fps 的正式播放路径。

## 二进制与打包

libmpv 运行库可以使用现成平台二进制；Electron Render Bridge 需要自行预编译。

建议 CI 构建矩阵：

| 平台 | 架构 | 产物 |
|---|---|---|
| Windows | x64 | `mpv-render.node`、`libmpv-2.dll` 及依赖 DLL |
| macOS | arm64 | `mpv-render.node`、`libmpv.dylib` 及依赖 dylib |
| macOS | x64 | `mpv-render.node`、`libmpv.dylib` 及依赖 dylib |
| Linux | x64 | 后续评估 DMA-BUF / Vulkan 路径 |

产物放入：

```text
resources/mpv/<platform>-<arch>/
```

electron-builder 必须将 `.node`、DLL 和 dylib 解包到 `app.asar.unpacked` 或 `extraResources`。开发机和最终用户只加载预编译产物，不在 `npm install` 阶段运行 `node-gyp`。

Native 模块应使用明确的版本清单：

```json
{
  "bridgeVersion": 1,
  "napiVersion": 10,
  "platform": "win32",
  "arch": "x64",
  "libmpvClientApiVersion": "2.x",
  "licenseVariant": "LGPL"
}
```

启动时校验平台、架构、N-API 和 libmpv Client API；不匹配时禁用 libmpv 并回退播放代理，不能导致应用启动失败。

## 许可证

- mpv 默认使用 GPL-2.0-or-later。
- 排除 GPL-only 组件后可构建 LGPL-2.1-or-later 版本。
- 最终许可还取决于 libmpv 所链接的 FFmpeg、libplacebo、libass 等组件。
- 本地技术验证可以使用社区开发构建；正式发布前必须确定可分发的 LGPL 构建、保留许可证和第三方声明，并完成依赖审计。

## 实施阶段

### 阶段 1：播放路由与契约

- 抽出兼容性分类和播放后端选择纯逻辑。
- 定义 Chromium、libmpv、proxy 三种统一状态和命令。
- 增加 IPC contract、生命周期测试和 fallback 测试。
- 保持 libmpv feature flag 默认关闭。

### 阶段 2：Windows Render API 原型

- 使用现成 Windows libmpv 开发包。
- 完成 D3D11 共享纹理桥接。
- 仅接入一个素材详情播放器。
- 验证 DJI HEVC Main 10 的画面、声音、拖动和暂停。
- 对 GPU 进程崩溃、设备丢失、显示器切换和 DPI 缩放进行压力测试。

### 阶段 3：统一播放器接入

- 将 libmpv 后端接入 `PlayableVideoPlayer`。
- 保留当前 Media Chrome 外观。
- 覆盖素材库、MediaViewer、Workspace、Studio 和 Account 页面。
- 后端切换时恢复 currentTime、播放意图、音量和倍速。
- libmpv 初始化或运行失败时自动进入播放代理流程。

### 阶段 4：预编译与发布

- CI 生成 Windows 和 macOS 预编译产物。
- 校验 electron-builder 解包路径。
- 增加二进制哈希和版本清单。
- 完成许可证、代码签名、macOS notarization 和 Windows 安装包验证。

### 阶段 5：代理清理与策略调整

- libmpv 稳定后，不再为已支持素材默认生成播放代理。
- 保留手动“兼容播放”入口。
- 用户确认后清理已有播放代理。
- 分析代理、原片和导出文件不受影响。

## 验收标准

- DJI HEVC Main 10 + AAC 原片无需转码即可播放。
- 首帧、播放、暂停、跳转、音量、倍速和全屏正常。
- 4K 60fps 播放不产生持续 CPU 帧拷贝。
- 音画同步在长时间播放和反复跳转后保持稳定。
- React 控件、字幕和其他 HTML overlay 可以正常覆盖画面。
- 中文、空格和 UNC/Windows 路径能够打开。
- 旋转元数据、VFR、无音轨和 HDR 素材行为明确。
- renderer 刷新、页面切换和窗口关闭后无残留播放会话。
- libmpv 缺失、版本不匹配、GPU 互操作失败时自动回退代理。
- Chromium 原生兼容素材仍直接读取原文件。
- 播放不修改原片，不改变分析和导出引用。

## 启动条件

满足以下条件后再开始实施：

- 当前播放代理的磁盘占用成为主要用户问题。
- Windows HEVC Main 10 样本集和验收脚本准备完成。
- 确定可分发的 libmpv 构建和许可证策略。
- CI 可以生成并保存按平台、架构区分的 native artifact。
- Electron `sharedTexture` API 在目标 Electron 版本上经过稳定性验证。

## 调研参考

- [mpv manual](https://mpv.io/manual/stable/)
- [libmpv embedding examples](https://github.com/mpv-player/mpv-examples/tree/master/libmpv)
- [Electron sharedTexture API](https://www.electronjs.org/docs/latest/api/shared-texture)
- [Shinchiro mpv Windows builds](https://github.com/shinchiro/mpv-winbuild-cmake/releases)
- [electron-mpv-video：Render API + shared texture 参考实现](https://github.com/yscoder/electron-mpv-video)
- [NodeAV：预编译 FFmpeg bindings 备选调研](https://github.com/seydx/node-av)

