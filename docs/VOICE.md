# 聊天朗读与构建区别

The Herta 支持独立聊天中已完成回复的手动朗读。语音组件与模型按构建选择，不是所有安装包都有；下载前以对应 Release 的说明为准。

| 构建 | 本地语音 | 输出目录 |
| --- | --- | --- |
| 普通构建 `dist:personal` | 不附带模型或原生语音运行库 | `packages/gui/release-round-21/` |
| 个人语音构建 `@herta/gui dist:voice` | 附带固定的上游模型、前端、运行库和应用读音词典 | `packages/gui/release-voice/` |

个人语音候选与普通公开包分别管理；源码提供语音构建命令，不表示每个公开 Release 都分发声音模型。

## 使用

在带语音的构建中，打开 **设置 → 语音**，开启手动朗读，保存音色、音效、语速与音量。试听使用固定文字；实际聊天中点击已完成回复的朗读按钮，随时可以停止。

默认使用原声，语速为 **1.2 倍**，通信质感可选。最小化、被其他窗口遮挡或切到工作台时可以继续朗读。更换或删除正在朗读的聊天、发送新消息等会使旧朗读任务失效，避免串到下一次对话。

朗读默认关闭。工作台不会自动播报，语音也不会阻塞文字回复。

## 从源码构建

先按根 README 准备工具链、安装依赖并构建共享包，再在源码根目录分别运行：

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\scripts\pnpm.ps1 build
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\scripts\pnpm.ps1 --filter @herta/gui dist:voice
```

脚本按固定地址下载并校验上游归档，缓存可用时复用缓存。也可以使用已下载的归档：

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\scripts\pnpm.ps1 --filter @herta/gui dist:voice --archive C:\Models\herta-best-e72.tar.gz
```

归档必须匹配源码中的固定大小与 SHA-256；解包后还会逐文件核对清单。脚本生成语音运行库声明并检查实际包内资源，最后生成安装包与便携包，不会自动安装或发布。

## 模型、前端与来源

- 模型：上游 [PersonaCLI/Herta 的 `voice-herta-best-e72`](https://github.com/PersonaCLI/Herta/releases/tag/voice-herta-best-e72)，基于 Kokoro 微调，24 kHz、单音色。
- 固定归档：`herta-best-e72.tar.gz`，76,255,506 字节；SHA-256：`ce993a6fab911e9a86328facc952120c21de54303652f648e96e9d14ee4f172e`。
- 模型与专用前端一起使用，包括词典、标点映射及中文规范化规则。应用复用上游分句，另在 [herta-lexicon-overrides.txt](../packages/gui/resources/tts/herta-lexicon-overrides.txt) 维护词组读音和已选择的跨词变调；上游归档本身不修改。
- 原生运行库为锁定的 `sherpa-onnx-node` / Windows x64 组件。运行库、eSpeak NG 数据及其他软件声明由实际语音构建生成并随包保留。

基础模型和前端的许可、角色声音来源及使用范围分别记录。语音构建的 [NOTICE](../packages/gui/resources/licenses/chat-voice-NOTICE.txt) 说明其个人非商业用途；代码 MIT 不同时授予角色声音权利。上游 Release 还列出了基础模型、前端及 eSpeak NG 数据的来源。

## 当前边界

词组覆盖是局部读音修正，不是完整的中文多音字、跨词变调或情感韵律模型。长回复也受文本、分段、音频体积和时间限制。保留这些限制与明确失败状态，不将成功生成音频当作任意文本读音或听感已通过。

自训练、任意模型导入、语音克隆和外部 TTS 服务尚未作为此手动朗读功能开放。遇到误读时，反馈具体句子、错误读法与期望读法即可。
