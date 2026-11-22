<div align="center">

<img src="packages/gui/build/icon.png" width="88" alt="The Herta" />

# The Herta · 黑塔

**把难题拿来，别让我无聊。**

Windows 桌面 AI 助手 · 编程协作与独立聊天

[下载安装](https://github.com/YuLi-YQ/The-Herta/releases) · [首次使用](#首次使用) · [从源码运行](#从源码运行) · [上游项目](https://github.com/PersonaCLI/Herta)

Windows x64 · 0.8.10 · MIT（代码）

</div>

你和黑塔讨论目标，由执行器处理项目里的具体操作；过程、审批和文件差分留在同一份记录中。也可以切到聊天，发图片、聊想法，让她记住值得留下的事。

The Herta 基于 [PersonaCLI/Herta](https://github.com/PersonaCLI/Herta) 继续开发，保留角色与执行器分工，拓展了多服务商、独立聊天、附件、插件工坊和桌面界面。

![The Herta 工作台欢迎页](docs/images/workbench.png)

*本项目实际构建截图，使用合成项目资料。本文对应当前源码；安装包包含哪些功能，以对应 Release 的批次说明为准。*

## 主要功能

- **黑塔与执行器分工**：交流模型负责与你沟通、安排和总结，执行模型处理项目；两者可以选择不同模型。
- **看得见的操作**：工具过程、运行结果、文件增删与差分、审批、状态及用时都能展开查看。
- **独立聊天**：自己的历史、草稿、图片、文件生成和记忆；聊天与工作区操作各有边界。
- **多服务商**：连接预设、模型验证、输入区模型切换、思考强度，以及模型支持的联网搜索。
- **可审阅的插件**：提示词快捷操作、受控执行插件，以及生成候选、试跑、检查差异和确认安装的制作流程。
- **统一桌面界面**：工作台与聊天共用顶栏、侧栏和输入区；通栏正文、相对时间与24小时制详情、深浅主题及可关闭动效。

### 工作台：讨论、执行、审阅

打开项目并新建任务，说明目标。需要操作时，黑塔会交给执行器；需要确认的动作会停下来等你。每轮的过程默认保持紧凑，可以展开工具详情、文件预览与真实差分。

目标、只读计划和上下文整理可以贯穿多轮交流。执行成功与结论已经验证分别记录，失败和待处理状态会明确显示。

### 聊天：附件、记忆与朗读

在顶栏切换到“聊天”。发送前可以检查文件卡、预览图片、移除附件；已发送图片可以停止或恢复继续交给模型。聊天也能生成文件供你另存。

记忆可查看、保存、更正、删除或关闭。启用空闲整理后，应用使用绑定模型整理聊天信息，前台回复优先；这一过程会调用模型服务。

**带语音的构建**默认朗读工作台与聊天中的新黑塔正文，文字跟随播放进度逐步显示；设置中可关闭或调整音量，旧回复可手动重听。执行器与差分记录不朗读。默认原声、语速1.2倍，通信质感可选；最小化、遮挡和切回工作台时可以继续播放。普通构建不附带本地语音模型。设置中还可以另填兼容 OpenAI 语音接口的外部朗读服务，选为音色后才会把待朗读正文发给它。构建区别、音色来源、外部服务和当前限制见[语音说明](docs/VOICE.md)。

### 插件：从快捷操作到自己制作

提示词插件生成可编辑草稿，由你决定是否发送。执行插件通过声明的能力访问宿主，可提出文件修改、生成文件、准备草稿、显示结果或请求联网和命令。

在 **设置 → 插件 → 执行插件 → 让黑塔制作** 中描述需求，生成独立候选，再检查源码、用样本试跑、审阅差异和权限，最后确认安装。生成、安装和运行分别触发。

![插件设置](docs/images/plugins.png)

*插件名称和资料为合成示例。*

[提示词插件](docs/plugins/README.md) · [执行插件 SDK](docs/PLUGIN_SDK_V2.md) · [制作流程](docs/PLUGIN_WORKSHOP.md) · [插件示例](docs/examples/plugins/README.md)

## 安装

从 [Releases](https://github.com/YuLi-YQ/The-Herta/releases) 下载 Windows x64 文件，按该批次说明选择构建：

| 文件 | 用途 |
| --- | --- |
| `The-Herta-Setup-0.8.10-x64.exe` | 常规安装，可选择目录 |
| `The-Herta-0.8.10-portable-x64.exe` | 直接运行，无需常规安装 |
| `SHA256SUMS.txt` | 下载文件的 SHA-256 校验清单 |

**便携启动仍使用 `%APPDATA%\HertaAtelier` 保存资料。** 升级或迁移前备份完整目录，包括附件与图片；项目文件和另存的输出文件另外保留。不同批次沿用 `0.8.10` 版本号，请同时查看 Release 标签。

应用需要你自行配置 API Key，服务用量由相应服务商计费。

## 首次使用

1. 进入侧栏底部 **设置 → 连接与模型**，选择服务商预设，填写 Key 并选择模型。
2. **保存并验证**，按用途完成文本或工具验证；需要图片时再运行识图检测。验证会发送小型请求。
3. 选择工作台的黑塔模型与执行模型。聊天可另选模型；输入区可以调整思考强度和受支持的搜索。
4. 编程时打开项目文件夹、新建任务；日常交流切到聊天。未选项目时使用独立工作区。
5. 用附件按钮、粘贴或拖放添加受支持文件，检查后发送。

默认 **Enter 换行，Ctrl+Enter 发送**。输入 `/` 或打开快捷操作菜单，可查看当前区域的操作。

内置 OpenAI、Anthropic、Google Gemini、DeepSeek、Qwen、Kimi、GLM 等预设，并支持自定义兼容接口。协议包括 OpenAI Responses、Chat Completions 和 Anthropic Messages；Gemini 预设使用其 OpenAI 兼容接口。具体模型、思考、识图和搜索能力以服务验证结果为准。

| 常用指令 | 用途 |
| --- | --- |
| `/goal` | 设置、修改或结束目标 |
| `/plan` | 工作台进入只读计划模式，退出后可将计划放入草稿 |
| `/compact` | 整理旧记录或生成待检查的续聊要点 |
| `/model`、`/permission` | 选择模型或权限 |
| `/export` | 导出本地 Markdown |
| `/feedback` | 预览并保存本地反馈文件 |

## 权限与数据

工作台提供只读、工作区编辑和完全访问档位。权限由程序执行，角色文案不会改变授权。**插件发起的每条本机命令都会单独确认，包括完全访问模式。** 获准程序以当前用户身份运行，权限档位不等于操作系统沙箱。

聊天不会隐式读取项目或运行工作区命令。会话、记忆、配置与附件副本保存在本机；使用模型、识图、搜索、空闲记忆整理或插件联网时，相应内容会发送给所选服务。

模型搜索和插件联网分别控制。插件支持显式 HTTP(S) CONNECT 代理和可信 HTTPS 解析，详见[插件联网](docs/PLUGIN_NETWORK_V1.md)。

## 从源码运行

在完整源码根目录的 Windows PowerShell 中，先准备固定工具链，再分别运行所需命令：

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\scripts\bootstrap-windows.ps1

# 构建共享包
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\scripts\pnpm.ps1 build

# 启动 Electron 开发界面
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\scripts\pnpm.ps1 dev:gui

# 生成普通 Windows 安装包与便携包（不含语音模型）
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\scripts\pnpm.ps1 dist:personal
```

工具链固定为 Node **22.23.3**、pnpm **9.15.0**。`pnpm.ps1` 会结束所在脚本调用，自动化时请分别调用。普通构建输出 `packages/gui/release-round-21/`；语音构建方式见[语音说明](docs/VOICE.md)。构建脚本不会自动发布。

主要目录：`packages/gui` 为桌面界面与主进程，`app-server` 为会话宿主，`herta` 为角色与交流逻辑，`core` / `tools` 为执行器和工具，`providers` 为服务适配，`memory` / `knowledge` 为记忆相关模块。

## 当前限制与反馈

- 当前发行目标为 Windows x64；服务商与模型能力不同，缺少的用量或缓存字段显示占位。
- 语音仍可能出现多音字、变调和语气问题；现有修正按词组维护，尚无通用韵律保证。
- 部分同步文件解码仍不能立即取消；图片按固定额度计入执行器工作集预算，属于粗略估算，不代表服务商实际用量。
- 远程插件市场、任意界面注入和无人确认修改应用核心未开放。

可在应用内用 `/feedback` 整理问题，检查后保存，再自行提交到 [Issues](https://github.com/YuLi-YQ/The-Herta/issues)。请附 Release 批次、Windows 版本、模型与最短复现步骤，并去除密钥和私人内容。

## 上游与致谢

感谢 [PersonaCLI/Herta](https://github.com/PersonaCLI/Herta) 的角色与执行器分工、记忆和语音实现。本 README 参考上游的产品介绍结构；本项目功能、平台与分发方式以自身源码和 Release 为准。开发过程中使用了 Codex、Claude Code 等 AI 工具辅助。

代码许可见 [LICENSE](LICENSE)，软件与字体声明见 [THIRD-PARTY-NOTICES](THIRD-PARTY-NOTICES.md)。角色、美术、对白和声音按各自来源记录，详见[上游归属](docs/UPSTREAM.md)、[素材台账](assets/ASSET_MANIFEST.md)与[素材说明](docs/ASSET_AUDIT.md)。本项目是非官方同人作品，与 HoYoverse 没有隶属或认可关系。
