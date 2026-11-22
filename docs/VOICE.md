# 黑塔朗读与构建区别

The Herta 支持工作台与独立聊天中黑塔正文的自动朗读，也可手动重听历史回复。语音组件与模型按构建选择，不是所有安装包都有；下载前以对应 Release 的说明为准。

| 构建 | 本地语音 | 输出目录 |
| --- | --- | --- |
| 普通构建 `dist:personal` | 不附带模型或原生语音运行库 | `packages/gui/release-round-21/` |
| 个人语音构建 `@herta/gui dist:voice` | 附带固定的上游模型、前端、运行库和应用读音词典 | `packages/gui/release-voice/` |

个人语音候选与普通公开包分别管理；源码提供语音构建命令，不表示每个公开 Release 都分发声音模型。

## 使用

在带语音的构建中，新回复默认自动朗读。打开 **设置 → 语音** 可以关闭朗读，保存音色、音效、语速与音量；已有明确关闭的设置保留。试听使用固定文字；回复下方可手动重听或停止。音量为零时正文正常显示。

默认使用原声，语速为 **1.2 倍**，通信质感可选。 分段优先保留同段内已有文字的完整语境，合并不超过80字符，不跨段落、列表、硬换行或代码。流式回复已切出的首句照常合成，不额外等全文；较长单段的合成时间可能略增。 关闭朗读或把已保存音量设为零会释放常驻模型；再次开启后的第一声需要重新加载。普通停止保留模型预热。手动重听旧回复会立即释放被中断的新正文，重听结束后再继续待播队列。最小化、被其他窗口遮挡或切到工作台时可以继续朗读。更换或删除正在朗读的聊天、发送新消息等会使旧朗读任务失效，避免串到下一次对话。

自动朗读只处理当前页面的新黑塔正文，执行器、差分协助处理器、思考和代码不朗读。历史记录、重新打开页面和翻阅较早消息不会自动重播。

独立聊天的回复边生成边朗读：每写完一句就合成并播放，不必等整条回复收完。工作台的回复在定稿后朗读，生成期间先显示少量文字。发送消息时会提前加载语音模型，两次朗读之间模型保持加载。

文字跟随语音显示：每段语音都对应原文中的一段，段内按实际音频播放进度估算位置，最多提前约16个字符；这不是逐字时间对齐。代码块等不朗读的内容不占用语音时间，正在生成的代码块会直接显示。复制仍使用完整原文。停止、无模型、合成失败，或有文字未显示而语音15秒没有进展时会显示完整正文；朗读关闭时文字正常流式显示。一条回复最多朗读32段，超出的部分只显示。

## 自取黑塔音色

设置中的“黑塔音色”行提供下载、导入归档、进度、取消和重试。由用户手动取得固定上游版本，导入也只接受下方所列大小与SHA-256的归档；不是任意模型导入接口。通过校验后会重新探测音色，无需重启应用。

用户副本保存在应用资料目录，与安装包内置副本分开。“移除用户副本”只处理自己取得的副本；若当前安装包另有内置音色，会继续使用内置副本。失败或提交前取消保留旧模型，未完成的暂存会清理，恢复信息保留到可安全处理为止。

取得模型不等于当前构建已能朗读：普通构建仍不带原生运行组件，设置会分别说明模型和运行组件的状态。缺失或故障音色有其他健康音色可用时，下次朗读临时替代，保留原选择；没有可用声音则保留文字。上述模型管理能力需要包含它的新构建，以Release说明为准。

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

## 加密音色包（构建端，尚未随任何构建提供）

为将来随安装包提供的默认音色准备了加密音色包格式：单个 `.hvpack` 文件，用 AES-256-GCM 加密模型目录内的每个文件，并由构建端的 Ed25519 密钥签名。目前没有任何构建包含加密音色包。

```powershell
node packages/gui/scripts/seal-voice-pack.mjs keygen <仓库外的目录>
node packages/gui/scripts/seal-voice-pack.mjs seal <模型目录> <输出.hvpack> --keys <voice-pack-keys.build.json> --pack <id> --kind kokoro
node packages/gui/scripts/seal-voice-pack.mjs check <输出.hvpack> --keys <voice-pack-keys.app.json> --pack <id> --kind kokoro --decrypt
```

`keygen` 只接受仓库外的目录。构建时把环境变量 `HERTA_VOICE_PACK_KEYS` 指向 `voice-pack-keys.app.json`；含签名私钥的 `build` 文件会被构建拒绝。不设置该变量的构建不带密钥，也不会读取加密音色包。

应用每次启动语音进程时，先校验签名，再把音色包解密到个人资料下的 `voice-runtime` 目录，同时逐个核对每个文件。模型加载后立即删除权重文件，语音进程退出后删除整个目录；异常退出留下的目录在下次启动时清理。应用本身持有解密所需的密钥，所以这只是防止安装文件里出现明文模型、方便核验来源，不是防复制手段。

## 当前边界

词组覆盖是局部读音修正，不是完整的中文多音字、跨词变调或情感韵律模型。长回复也受文本、分段、音频体积和时间限制。保留这些限制与明确失败状态，不将成功生成音频当作任意文本读音或听感已通过。

自训练、任意模型导入、语音克隆和外部 TTS 服务尚未作为此朗读功能开放。遇到误读时，反馈具体句子、错误读法与期望读法即可。
