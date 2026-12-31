<div align="center">
  <img src="web/mark.svg" alt="" width="66">
  <h1>Muse Emotion</h1>
  <p><strong>Windows x64　·　v1.0.4</strong></p>
  <p><strong><a href="https://github.com/Ammannw/Muse-Emotion/releases/download/v1.0.4/Muse-Emotion-1.0.4-Standard-x64.exe">下载标准版 · 推荐</a></strong>　·　<a href="https://github.com/Ammannw/Muse-Emotion/releases/tag/v1.0.4">全部安装包</a></p>
  <p><a href="desktop/installed.md">使用手册</a>　·　<a href="docs/build-preview.md">从源码构建</a>　·　<a href="handbook/README.md">Agent 指南</a>　·　<a href="CHANGELOG.md">版本记录</a></p>
</div>

**Muse Emotion** 是一款基于 Muse 的 Windows 表情包创作工作台。你可以从一句话、一张角色图或一段参考视频开始，和 Muse 一起设计角色的动作和神态，再把生成的短片做成循环 GIF。手头已有视频，也可以直接导入，离线完成剪辑和导出。

## 核心功能

**先聊创意，确认后再生成**　做一张「我才没在等你」时，可以和 Muse 商量好，让小猫听见脚步声先抖一下耳朵，再撇开脸，眼睛却还在偷看。讨论时只发文字，确认方案后才上传所选素材，另开会话生成视频。

**复用角色和画风**　把人设图拖入角色库并命名，之后点头像或输入 `@` 就能选用。还可以拖入图片或视频，指定要参考的动作。内置的[实景表情](handbook/prompts/anime-live.md)风格可以让手绘角色出现在真实场景里。常用的画风、动作要求和提示词都能保存下来，下次接着用。

**逐帧剪辑，预览循环效果**　拖动时间轴选出最传神的几秒，用方向键微调到某一帧。可以拼接多个片段、分段调速，预览从最后一帧回到第一帧的效果，再按需要调整尺寸、帧率和文件大小。

**按作品保存每一版**　每一版都保留参考素材、发送给 Muse 的提示词、原片和导出参数。可以逐帧写批注，点导出的 GIF 放大预览。右键作品卡片选择「设为成品」，有多份 GIF 时可用左右键切换预览，选中最满意的一份。成品可右键复制到聊天窗口。

**多账号调度与受控并行**　可以手选账号，也可以让工作台优先使用免费额度，按剩余额度或账号顺序调度。设置里的最大并行制作数默认是 1，调到 2 时每条任务会占用不同账号，并在创作页显示任务列表，可单独暂停和续查。下载中断后，工作台会回到原会话核对附件。文件未变且支持续传时，自动从上次停下的位置继续下载。

**让 Agent 全程参与创作**　外部 Agent 可以按[工作台说明书](handbook/README.md)读取创作规范和已有批注，编写提示词、提交制作、取回原片、逐帧审片，再导出 GIF。制作记录和导出文件都保存在同一件作品里，随时可以打开查看或继续调整。

![创作页，两轮讨论确定小猫被点名时的眼神和动作](docs/images/conversation.png)

*截图中的账号和对话均为演示数据。*

## 下载

暂停查询会阻止尚未发出的自动补投。原会话有多个候选回片时，可在「制作会话」核对和取回指定附件。Agent 可以单独查看任务故障、补取迟到的留稿，按秒或帧号剪辑。

工作台不限制动作参考的时长或帧数。GIF 转动作视频时保留原画幅和逐帧节奏。未指定片长时，默认提示词建议取接近参考视频时长的整数秒，按动作和衔接需要增减几秒。制作工具明确拒绝参数后，打开制作会话查看原因，修正素材再提交。

一般选**标准版**，自带剪辑和导出所需的媒体工具。从 1.0.0 至 1.0.3 升级时，请先完成或暂停正在查询的任务，关闭旧工作台，再运行新版安装包。

| Windows x64 | 适合谁 | 包含的组件 |
| --- | --- | --- |
| **[标准版 · 推荐](https://github.com/Ammannw/Muse-Emotion/releases/download/v1.0.4/Muse-Emotion-1.0.4-Standard-x64.exe)** · 46 MB | 下载后直接剪辑和导出 GIF | 工作台、Node、Python、FFmpeg 和 FFprobe |
| [轻量版](https://github.com/Ammannw/Muse-Emotion/releases/download/v1.0.4/Muse-Emotion-1.0.4-Lite-x64.exe) · 37 MB | 已有 FFmpeg 或暂时只写草稿 | 工作台、Node 和 Python，可按需下载媒体工具 |
| [离线完整版](https://github.com/Ammannw/Muse-Emotion/releases/download/v1.0.4/Muse-Emotion-1.0.4-Full-x64.exe) · 463 MB | 断网装机或缺少系统组件 | 标准版和微软 WebView2、.NET Framework 4.8 离线安装程序 |

三个版本功能相同。覆盖安装会保留账号、草稿、作品和设置。换回轻量版会移除标准版随附的媒体工具。系统已有 .NET Framework 4.8 和 WebView2 时，三版都可离线安装。登录和在线创作仍需网络及本机 Edge 或 Chrome。

[校验文件](https://github.com/Ammannw/Muse-Emotion/releases/download/v1.0.4/SHA256SUMS.txt)　·　[FFmpeg 对应源码](https://github.com/Ammannw/Muse-Emotion/releases/download/v1.0.4/FFmpeg-Source.zip)　·　[第三方许可](THIRD_PARTY_NOTICES.md)

<details>
<summary>安装与使用</summary>

从开始菜单打开，无需另装 Muse Studio 或 Switcher。程序缺件时可从本机缓存修复。请在可信的 Windows 环境使用，本机服务不验证访问者的 Windows 身份。不要转发端口或在不受信任的多人主机使用。

升级前先退出工作台。旧版网页草稿需用原浏览器资料和原地址打开一次，迁入后即可在「创作 → 草稿」继续编辑。

- **保存常用角色**　在「创作」页把 PNG、JPG 或 WebP 人设图拖到角色库，命名后点头像即可使用。
- **用现成视频做表情**　打开「作品 → 导入视频」，拖动时间轴两端选段，按空格预览。
- **和 Muse 一起创作**　在「创作」输入想法，按 Enter 讨论。点「生成视频」核对方案和发送稿，确认后才会提交。
- **把创意交给 Agent**　请它先读[工作台说明书](handbook/README.md)和[创作规范](创作规范.md)，再从已有作品或新创意开始。

[草稿与交接](docs/creation.md)　·　[账号与用量](docs/quota.md)　·　[登录流程](docs/login-design.md)　·　[作品和右键菜单](docs/collection.md)　·　[创作规范](创作规范.md)　·　[本机接口](docs/design.md)

</details>

<details>
<summary>账号与数据</summary>

- 在「设置 → 代理」选择默认网络，再到「账号」打开无痕窗口登录。工作台核对身份并自动保存。遇到本人确认或工作区暂不可用，保留原窗口，完成官网验证后点「重新检查」。
- 添加账号、重新登录、新连接成功后各查一次额度，实际使用前后也会更新。自动调度优先使用已知的免费套餐，支持按余量或顺序选择。讨论也可能消耗额度，具体用量以 Muse 为准。
- 安装版默认在 `%LOCALAPPDATA%\Muse Video\Workspace` 保存作品，账号库位于同级 `Accounts`。源码版默认使用项目目录。在「设置 → 工作目录」点「更改位置」，选择新位置后确认迁移。工作台会新建 `Muse Emotion` 子目录，复制并校验文件。完成后重新打开工作台，原文件和账号库保留在原位。
- 反馈问题时请隐去个人信息。请勿提交账号库、登录凭据、代理地址、素材或原始回执。服务只对本机开放。账号连接使用 Muse 网页能力，官网变更可能影响登录、用量和取片。

</details>

<details>
<summary>构建与维护</summary>

请先阅读[构建说明](docs/build-preview.md)准备 Windows 工具链、开发依赖与运行组件。已构建的源码工作区可用下面的命令运行离线回归。安装、修复和升级检查另需构建产物。

```powershell
npm run package
npm run test:all
```

| 目录 | 职责 |
| --- | --- |
| [web](web/) | 创作、作品、账号、设置和剪辑界面 |
| [server](server/) | 本地服务、会话、额度、制作和作品档案 |
| [desktop](desktop/) | WebView2 窗口、运行组件和安装器 |
| [handbook](handbook/) | 创作流程、可编辑模板和审片方法 |
| [tools](tools/) 与 [test](test/) | 命令行、媒体处理和隔离测试 |

</details>

## 参考与致谢

- **账号与会话**　沿用 [Muse Studio](https://github.com/hekaixin66-sketch/muse-studio) 的账号管理组件，通过 [muse-cli](https://github.com/nikships/muse-cli) 连接 Muse。连接管理参考了自用项目 Chatbox 及其采用的 [BotArk](https://github.com/qybaihe/botark)。
- **桌面体验**　布局和交互参考 [akproxy](https://github.com/aghub-app/akproxy)，额度重置的显示方式参考 [agy-quota-pill](https://github.com/Ammannw/agy-quota-pill)。
- **视频与窗口**　[FFmpeg](https://github.com/FFmpeg/FFmpeg) 负责视频处理和 GIF 导出，桌面窗口使用 [Microsoft WebView2](https://developer.microsoft.com/en-us/microsoft-edge/webview2/)（[官方示例](https://github.com/MicrosoftEdge/WebView2Samples)）。
- **项目调研**　感谢 [Muse Hub](https://github.com/Mengv0320/muse-hub)、[Muse Switcher](https://github.com/lucaisgrowing/muse-switcher) 和 [Muse MCP](https://github.com/joshi-Shubh/Muse-MCP) 在多账号管理、会话隔离和工具调用方面提供的思路。

## 开源协议

Muse Emotion 的原创代码和文档采用 [MIT License](LICENSE) · © 2026 [Ammannw](https://github.com/Ammannw)。

第三方组件保留各自的版权和许可。详见[第三方组件与分发说明](THIRD_PARTY_NOTICES.md)。
