<div align="center">

<img src="packages/gui/build/icon.png" width="96" alt="The Herta" />

# The Herta · 黑塔

**把难题拿来，别让我无聊。**

Windows 桌面 AI 助手：和黑塔讨论目标，让执行器动手处理项目；也可以只是聊天。

[下载](https://github.com/YuLi-YQ/The-Herta/releases) · [快速开始](#快速开始) · [从源码运行](#从源码运行) · [上游项目](https://github.com/PersonaCLI/Herta)

Windows x64 · 0.8.10 · 代码 MIT

</div>

![The Herta 工作台欢迎页](docs/images/workbench.png)

*本项目实际构建的截图，项目名和资料都是合成示例。本文按当前源码编写，最新 Release 可能落后于源码；安装包里有哪些功能，以对应 Release 的说明为准。*

## 这是什么

The Herta 基于 [PersonaCLI/Herta](https://github.com/PersonaCLI/Herta) 继续开发，保留了上游“角色负责交流、执行器负责动手”的分工，并扩展成支持多家服务商的桌面应用。

- **工作台**：打开项目文件夹、新建任务、说明目标。黑塔（交流模型）负责沟通、安排和总结；需要动手时交给执行器（执行模型），两者可以选不同的模型。工具过程、运行结果、文件增删与真实差分、审批和用时都留在同一份任务记录里，随时展开查看。
- **聊天**：独立的历史、草稿、图片与文件附件、文件生成和记忆。聊天不会读取项目，也不会运行工作区命令。
- **多服务商**：连接预设、模型验证、在输入区切换模型和思考强度，以及模型支持时的联网搜索。
- **插件**：提示词快捷操作；按声明能力、受权限约束的执行插件；还可以让黑塔按你的描述制作插件，检查和试跑后再确认安装。
- **界面**：工作台与聊天共用顶栏、侧栏和输入区；深浅两套主题，动效可以关闭或跟随系统，人物插画和背景装饰也能在设置里调整。

## 快速开始

1. 从 [Releases](https://github.com/YuLi-YQ/The-Herta/releases) 下载安装包或便携版（见下方[安装](#安装)）。
2. 打开侧栏底部 **设置 → 连接与模型**，选择服务商预设，填入 API Key 并选择模型，然后 **保存并验证**。验证会发送小型请求；需要识图时再运行识图检测。
3. 选择工作台的黑塔模型和执行模型；聊天可以另选模型。
4. 编程时 **打开项目文件夹 → 新建任务**，描述目标；日常交流切到顶栏的 **聊天**。没有选项目时，任务使用独立的临时工作区。
5. 用附件按钮、粘贴或拖放添加文件，检查后发送。

默认 **Enter 换行，Ctrl+Enter 发送**。输入 `/` 或打开快捷操作菜单，可以查看当前区域可用的操作。

| 常用指令 | 用途 |
| --- | --- |
| `/goal` | 设置、修改或结束目标 |
| `/plan` | 工作台进入只读计划模式，退出后可以把计划放进草稿 |
| `/compact` | 整理旧记录，或生成待检查的续聊要点 |
| `/model`、`/permission` | 选择模型或权限档位 |
| `/export` | 导出本地 Markdown |
| `/feedback` | 预览并保存本地反馈文件 |

内置 OpenAI、Anthropic、Google Gemini、DeepSeek、Qwen、Kimi、GLM 等预设，也支持自定义兼容接口。协议包括 OpenAI Responses、Chat Completions 和 Anthropic Messages；Gemini 预设使用它的 OpenAI 兼容接口。各模型的思考、识图和搜索能力以验证结果为准。API Key 由你自己配置，用量由相应服务商计费。

## 工作台

黑塔先和你把目标说清楚，需要操作时交给执行器；需要你确认的动作会停下来等待。每轮过程默认保持紧凑，可以展开工具详情、文件预览和真实差分。

目标、只读计划和上下文整理可以贯穿多轮交流。“执行成功”和“结论已经验证”分开记录，失败和待处理的状态会明确显示。

## 聊天与记忆

在顶栏切换到 **聊天**。发送前可以检查文件卡、预览图片、移除附件；已发送的图片可以停止交给模型，之后再恢复。聊天里生成的文件可以另存。

记忆可以查看、保存、更正、删除或整体关闭。开启空闲整理后，应用会用绑定的模型整理聊天信息，前台回复优先；整理时会调用模型服务。

## 插件

提示词插件把模板变成可编辑的草稿，由你决定是否发送。执行插件通过声明的能力访问宿主：提出文件修改、生成文件、准备草稿、显示结果，或请求联网和运行命令。

在 **设置 → 插件 → 执行插件 → 让黑塔制作** 中描述需求，会生成一个独立的候选；检查源码、用样本试跑、审阅差异和权限之后，再确认安装。生成、安装和运行分别触发。

![插件设置](docs/images/plugins.png)

*插件名称和资料为合成示例。*

[提示词插件](docs/plugins/README.md) · [执行插件 SDK](docs/PLUGIN_SDK_V2.md) · [制作流程](docs/PLUGIN_WORKSHOP.md) · [插件示例](docs/examples/plugins/README.md) · [插件联网](docs/PLUGIN_NETWORK_V1.md)

## 权限与数据

工作台有只读、工作区编辑和完全访问三档权限。权限由程序执行，角色文案不会改变授权。**插件发起的每条本机命令都要单独确认，完全访问模式也一样。** 获准的程序以当前用户身份运行，权限档位不等于操作系统沙箱。

会话、记忆、配置和附件副本保存在本机。使用模型、识图、搜索、空闲记忆整理或插件联网时，相关内容会发送给你选择的服务。模型搜索和插件联网分开控制；插件支持显式 HTTP(S) CONNECT 代理和可信 HTTPS 解析。

## 安装

在 [Releases](https://github.com/YuLi-YQ/The-Herta/releases) 下载 Windows x64 文件：

| 文件 | 用途 |
| --- | --- |
| `The-Herta-Setup-0.8.10-x64.exe` | 常规安装，可以选择目录 |
| `The-Herta-0.8.10-portable-x64.exe` | 免安装，直接运行 |
| `SHA256SUMS.txt` | 下载文件的 SHA-256 校验清单 |

**便携版同样把资料保存在 `%APPDATA%\HertaAtelier`。** 升级或迁移前请备份整个目录，包括附件和图片；项目文件和另存的输出文件另外保留。各批次沿用 `0.8.10` 版本号，请以 Release 标签区分。

## 从源码运行

在源码根目录的 Windows PowerShell 中，先准备固定的工具链，再分别运行需要的命令：

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\scripts\bootstrap-windows.ps1

# 构建共享包
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\scripts\pnpm.ps1 build

# 启动 Electron 开发界面
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\scripts\pnpm.ps1 dev:gui

# 生成 Windows 安装包与便携版
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\scripts\pnpm.ps1 dist:personal
```

工具链固定为 Node **22.23.3**、pnpm **9.15.0**。`pnpm.ps1` 运行完会结束所在的脚本，自动化时请分开调用。安装包输出到 `packages/gui/release-round-21/`；构建脚本不会自动发布。

| 目录 | 内容 |
| --- | --- |
| `packages/gui` | 桌面界面与 Electron 主进程 |
| `packages/app-server` | 会话宿主 |
| `packages/herta` | 角色与交流逻辑 |
| `packages/core`、`packages/tools` | 执行器与工具 |
| `packages/providers` | 服务商适配 |
| `packages/memory`、`packages/knowledge` | 记忆相关模块 |
| `packages/cli` | 命令行入口 |

## 当前限制

- 朗读（TTS）还在开发中，**暂不支持**。设置里的“语音”页属于开发中的功能，可能无法使用，请不要依赖它。
- 只发布 Windows x64。各服务商和模型的能力不同，缺少的用量或缓存数据显示为占位。
- 部分同步文件解码不能立即取消。发给执行器的图片按固定额度计入工作集预算，只是粗略估算，不代表服务商的实际用量。
- 远程插件市场、任意界面注入和无人确认地修改应用核心都没有开放。

## 反馈

可以在应用里用 `/feedback` 整理问题，检查后保存，再提交到 [Issues](https://github.com/YuLi-YQ/The-Herta/issues)。请写明 Release 标签、Windows 版本、所用模型和最短复现步骤，并去掉密钥和私人内容。

## 上游与致谢

感谢 [PersonaCLI/Herta](https://github.com/PersonaCLI/Herta) 的角色与执行器分工、记忆和语音实现。本 README 参考了上游的产品介绍结构；本项目的功能、平台和分发方式以自身源码和 Release 为准。开发过程中使用了 Codex、Claude Code 等 AI 工具辅助。

代码许可见 [LICENSE](LICENSE)，软件与字体声明见 [THIRD-PARTY-NOTICES](THIRD-PARTY-NOTICES.md)。角色、美术、对白和声音按各自来源记录，详见[上游归属](docs/UPSTREAM.md)、[素材台账](assets/ASSET_MANIFEST.md)与[素材说明](docs/ASSET_AUDIT.md)；应用图标和人物插画不在代码的 MIT 许可范围内。本项目是非官方同人作品，与 HoYoverse 没有隶属或认可关系。
