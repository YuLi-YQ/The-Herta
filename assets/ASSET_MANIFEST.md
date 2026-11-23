# 分发素材与许可

本清单只列当前公开源码中的分发素材。文件哈希取自实际文件；构建时还会独立检查安装包内容，台账不能替代包内核验。素材文件不因同仓库的代码采用MIT而自动获得相同许可。

## 来源与授权

- **几何图形与图标**：项目原创的星芒、轨道和圆角图形，不包含角色形象。独立采用MIT，完整版权与许可见下表链接。位图由仓库图标脚本从几何源生成。
- **人物插画**：作者RainySky_13声明参考原画为本人绘制，并授权经其确认的衍生插画随本项目源码及安装包/便携包发布。两张PNG都由image_gen参考该画在同一次生成，不是手绘参考原图或官方素材：欢迎页一张未改像素；空聊天一张是当时的另一张候选，作者2026-11-10指示用于界面，R169只调整了头发的颜色（见下），线条、其余颜色和透明通道与候选原图相同。参考原图本体不在分发清单中。R195把两张PNG重新编码为WebP（有损，质量92；透明通道逐像素不变，可见像素的平均色差约1/255），画面没有改动。此授权不转移HoYoverse角色知识产权，也不把衍生角色图纳入代码MIT或授予任意再分发/商用权。
- **头发颜色的调整**：为了与欢迎页一张的粉紫发色一致，在本机用ComfyUI和Animagine XL 4.0（CreativeML Open RAIL++-M）以候选图自身的边缘为约束重绘出一张参考，只把参考图的色度套到候选图里原本是浅紫发色的像素上，并限制了偏移量；重绘图本身不分发。
- **星空与云雾背景**：R195在本机用ComfyUI和Stable Diffusion XL Base 1.0（CreativeML Open RAIL++-M）由文字提示重新生成，没有人物、文字或第三方图片输入。两张都按Lanczos放大1.5倍；星空把最亮的星点向浅金色偏移，云雾把纸面白色调成中性并裁掉4像素边缘。提示词、种子、生成与处理记录保存在开发记录中。
- **星图、光点与小星盘**：R195由开发脚本按固定参数绘制的原创几何SVG（圆环、刻度、罗盘玫瑰、轨道和自拟星座），没有文字、人物、第三方图形或生成模型参与。三者都是白色透明蒙版，界面按主题金色着色。它们不在上方几何图形MIT许可列出的文件之内。
- **Maple Mono**：来自[Maple-font固定提交](https://github.com/subframe7536/Maple-font/tree/c08fda97fef73d68c1755219852150770f6e6578)的普通可变WOFF2，未改字体字节；采用SIL OFL 1.1，原版权和完整许可随附。
- **Noto Serif SC**：来自Google Fonts的600字重字体，由其text子集接口生成固定标题字符集；来源元数据随字体分发，采用SIL OFL 1.1。正文继续使用系统字体，运行时不请求远程字体。

## 素材文件

| 文件 | 字节 | SHA-256 | 用途 / 许可 |
| --- | ---: | --- | --- |
| [packages/gui/build/icon.svg](../packages/gui/build/icon.svg) | 1568 | eab5914f6b27cf238d432437a26ad990661b4c8ed2767de3c6448281b8b13108 | 应用图标源；[原创几何 MIT](../packages/gui/resources/licenses/atelier-geometric-LICENSE.txt) |
| [packages/gui/build/icon-small.svg](../packages/gui/build/icon-small.svg) | 819 | 005e48f660679934550bce0b88de85c4025ae60796819486261b01f09810d174 | 小尺寸图标源；[原创几何 MIT](../packages/gui/resources/licenses/atelier-geometric-LICENSE.txt) |
| [packages/gui/build/icon.png](../packages/gui/build/icon.png) | 260099 | a72f9df580b965aed3fb2af0f4ba273b1f26a17bdeadca2d4d9af1f1ef5fe9b5 | 1024像素打包图标；[原创几何 MIT](../packages/gui/resources/licenses/atelier-geometric-LICENSE.txt) |
| [packages/gui/build/icon.ico](../packages/gui/build/icon.ico) | 49590 | 85cab8b48010c06bf2d870d7bd1c158d0dfd5a0fbd9bd66fee75f7cbdd5cd24d | Windows多尺寸图标；[原创几何 MIT](../packages/gui/resources/licenses/atelier-geometric-LICENSE.txt) |
| [packages/gui/resources/herta-icon.png](../packages/gui/resources/herta-icon.png) | 29050 | 05d9fdaf2cc79fc340318fce0c6c30817749c40e80380b41cb6ebfe8b70db383 | 256像素系统图标；[原创几何 MIT](../packages/gui/resources/licenses/atelier-geometric-LICENSE.txt) |
| [packages/gui/src/renderer/assets/great-herta-welcome-v1.webp](../packages/gui/src/renderer/assets/great-herta-welcome-v1.webp) | 392718 | 70f0aabd443bd144387cabbf6214e04d82d1f58bb84ae2f660953d6486078142 | 透明欢迎页插画；本项目发布授权；不适用代码MIT |
| [packages/gui/src/renderer/assets/great-herta-parlor-v1.webp](../packages/gui/src/renderer/assets/great-herta-parlor-v1.webp) | 470704 | 6e3a55b075d0aed43e3e784faf26485401e9963ba07c2b0e882f0ae7f66a60df | 透明空聊天插画；本项目发布授权；不属于代码MIT，不授予额外角色或再分发权利 |
| [packages/gui/src/renderer/assets/herta-astral-night.webp](../packages/gui/src/renderer/assets/herta-astral-night.webp) | 152066 | d282138dfd5b5faeabb9501bffb6135fd53130e97f315e7549abe8eb7ee33ca6 | 深色主题的星空背景；本地生成，无人物；随本项目分发 |
| [packages/gui/src/renderer/assets/herta-astral-mist.webp](../packages/gui/src/renderer/assets/herta-astral-mist.webp) | 51014 | bc1759cd2882ac1c07394d5d523986d01e64b1a535a7563b5fad279df3004c93 | 浅色主题的水彩云雾背景；本地生成，无人物；随本项目分发 |
| [packages/gui/src/renderer/assets/herta-astral-chart.svg](../packages/gui/src/renderer/assets/herta-astral-chart.svg) | 18987 | 92bc59bfcc28fbc774aede0afc754b75fe6f0411b32bbb6decf170475c5394b4 | 星图线稿的透明蒙版，由界面按主题金色着色；脚本绘制的原创几何，无人物；随本项目分发 |
| [packages/gui/src/renderer/assets/herta-motes.svg](../packages/gui/src/renderer/assets/herta-motes.svg) | 5270 | 438d5c4a66a2d2a66938e58b965f57b1db3668332d47a448e0371e26b7a7eec4 | 插画背后的金色光点蒙版，由界面按主题金色着色；脚本绘制的原创几何；随本项目分发 |
| [packages/gui/src/renderer/assets/herta-sigil.svg](../packages/gui/src/renderer/assets/herta-sigil.svg) | 2034 | 6583e6dfdece81e10387719d72ea2e9173c5f0dfedc26a31d5a391d9e64f0edf | 空状态和设置栏的小星盘蒙版，由界面按主题金色着色；脚本绘制的原创几何；随本项目分发 |
| [packages/gui/src/renderer/assets/fonts/MapleMono-Variable.woff2](../packages/gui/src/renderer/assets/fonts/MapleMono-Variable.woff2) | 130908 | e7080ef37fa8b3a38f71446e53e546634c27ce2cfe97673478cafc029d6344ee | 代码字体；[Maple Mono OFL](../packages/gui/resources/licenses/MapleMono-OFL.txt) |
| [packages/gui/src/renderer/assets/fonts/MapleMono-Italic-Variable.woff2](../packages/gui/src/renderer/assets/fonts/MapleMono-Italic-Variable.woff2) | 152816 | 6ee68f909d35b832b804649c8ddf2baadac0c00a035294b2b0eeef95990641ef | 代码斜体字体；[Maple Mono OFL](../packages/gui/resources/licenses/MapleMono-OFL.txt) |
| [packages/gui/src/renderer/assets/fonts/herta-display.woff2](../packages/gui/src/renderer/assets/fonts/herta-display.woff2) | 8648 | 1d29d0179ce2a6c7e0a678daf25527478788a32161ba657168cbbc82c8a2f301 | 固定标题文字的600字重子集；[Noto Serif SC OFL](../packages/gui/resources/licenses/NotoSerifSC-OFL.txt) |
| [packages/gui/src/renderer/assets/fonts/herta-display.json](../packages/gui/src/renderer/assets/fonts/herta-display.json) | 652 | 054413b07eada0ed3fe899f61919dfd23ae67fd4fe98ddf204e7ab5e3643b756 | 字体子集来源与字符元数据；[Noto Serif SC OFL](../packages/gui/resources/licenses/NotoSerifSC-OFL.txt) |

## README界面截图

截图来自本项目实际构建的合成资料界面，不含个人会话、密钥或个人路径。欢迎页取自R169的打包构建，插件设置取自R166；R169没有改动插件设置页。界面与字体沿用上方各自归属，截图不授予额外角色或字体权利。

| 文件 | 字节 | SHA-256 |
| --- | ---: | --- |
| [docs/images/workbench.png](../docs/images/workbench.png) | 353954 | 6b64aeb7acf56f6310c5205e852571a6152683051db0f707bc800b8b977dcc17 |
| [docs/images/plugins.png](../docs/images/plugins.png) | 174387 | 48d91ace675fc263dbea9d1324330d89f1264dcc9716426b2133452851f9353e |

## 随附许可

| 文件 | SHA-256 |
| --- | --- |
| [atelier-geometric-LICENSE.txt](../packages/gui/resources/licenses/atelier-geometric-LICENSE.txt) | c2130bacb77336ee3b06e764b90d7732d07d0873cf988ad33b31bb5c9151c378 |
| [MapleMono-OFL.txt](../packages/gui/resources/licenses/MapleMono-OFL.txt) | eb2d28d2e565a0757e3d64e34ebb452e75a0cad87c0ab3faf4e08ba7596de902 |
| [NotoSerifSC-OFL.txt](../packages/gui/resources/licenses/NotoSerifSC-OFL.txt) | 5e0da210fb04058a8c0087985d2d456b931c2579811a49655721d3cf0c36b6d6 |

代码及上游归属见[LICENSE](../LICENSE)，软件依赖见[THIRD-PARTY-NOTICES](../THIRD-PARTY-NOTICES.md)。未选用的上游人物及网站素材不属于分发清单。语音资源按构建区分，详见[语音说明](../docs/VOICE.md)与[独立NOTICE](../packages/gui/resources/licenses/chat-voice-NOTICE.txt)。
