# AIComp

AIComp 扩展负责 Live2D 覆盖层的启动、关闭与配置。Live2D 渲染发生在 Electron 创建的透明置顶窗口中，而不是 VS Code 的 Webview。

## Features

- 启动时自动拉起 Electron overlay 窗口
- 通过命令管理启动/关闭、角色设置与交互开关
- Overlay 置顶、无边框、透明背景，支持点击穿透
- 在侧边栏输入一句话，驱动 Live2D 表情（通过 ONNX 模型输出 target，再交给平滑器）

## Requirements

该扩展需要安装 `electron`（用于创建 cheerleader 的 overlay window）。

```bash
npm install electron
```

如果运行时仍提示找不到 electron，可在设置里填写 `aicomp.overlay.electronPath`，
或设置环境变量 `AICOMP_ELECTRON_PATH` 指向 electron 可执行文件。

如果你要使用“文字 → 表情”功能，还需要：

- Python 环境（`python` 在 PATH 中）
- 本机 Ollama（默认端口 `11434`）与模型：`qwen2.5:7b-instruct`
- 平滑控制器：由 `src/python/aicomp_main.py` 自动拉起（用于把 target 平滑成高频 state）

## Project Structure

- `src/`: TypeScript 源码
- `assets/`: 扩展静态资源（图标、Overlay HTML）
- `out/`: 编译输出（由 `npm run compile` 生成）

## Extension Settings

本扩展提供以下设置：

- `aicomp.overlay.enabled`: 是否在 VS Code 启动后拉起 overlay
- `aicomp.overlay.role`: Overlay 角色名称（默认 `cheerleader`）
- `aicomp.overlay.interactive`: 是否允许鼠标交互（关闭时可点击穿透）
- `aicomp.overlay.electronPath`: 自定义 electron 可执行文件路径/命令

## Commands

- `AIComp: 启动 Overlay`
- `AIComp: 关闭 Overlay`
- `AIComp: 设置 Overlay 角色`
- `AIComp: 切换 Overlay 交互`
- `AIComp: 输入文字驱动表情`

## 文字驱动表情（单一流程）

这是唯一的“输入方式”：你在 UI 输入一句话，模型输出表情 target，平滑器驱动 Live2D。

### 在 VS Code 侧边栏输入一句话

打开左侧 AIComp 视图，在输入框里写你对模型说的话并点击“发送”。

扩展会把文本写入：`assets/aicomp_user_text.txt`，并运行：

- `python src/python/aicomp_main.py --once`

模型会生成并覆盖：

- `assets/aicomp_face_target.json`

随后平滑器会读取 target 并持续输出：

- `assets/aicomp_face_state.json`
