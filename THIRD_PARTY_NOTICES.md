# 第三方组件与分发说明

Muse Emotion 的原创代码和文档使用根目录的 MIT 许可证。随包提供的第三方组件分别适用各自的许可。用户的账号数据、素材和生成作品不在本项目的 MIT 授权范围内。

## 组件与许可位置

下表中的路径相对于 Windows 安装目录。仅检出源码时，部分文件需要构建运行环境后才会出现。

| 组件 | 用途 | 许可与通知 |
| --- | --- | --- |
| [Muse Studio](https://github.com/hekaixin66-sketch/muse-studio) | 账号管理和协议桥接 | MIT，© 2026 Muse Fleet Manager Contributors。见 `runtime/licenses/Muse-Studio.txt` 和 `runtime/studio/` 中的依赖声明 |
| [muse-cli](https://github.com/nikships/muse-cli) | 与 Muse 通信 | MIT，© 2026 Nik Ships。许可原文位于 Python 包的 `dist-info/licenses/LICENSE`，路径见 `runtime/licenses/Python-dependencies.txt` |
| [FFmpeg 与 FFprobe](https://github.com/FFmpeg/FFmpeg) | 视频解码、逐帧检查和 GIF 编码 | 标准版和完整版随附 GPLv3+ 工具，许可原文位于 `runtime/media/licenses` |
| [Node.js](https://github.com/nodejs/node) | 本地服务和命令行 | `runtime/licenses/Node-v*.txt`，以及随附依赖各自的许可文件 |
| [Python](https://github.com/python/cpython) | 会话桥接和媒体工具 | `runtime/licenses/Python.txt` 和 `runtime/licenses/Python-dependencies.txt` |
| [Microsoft WebView2](https://developer.microsoft.com/en-us/microsoft-edge/webview2/) | Windows 桌面窗口 | `desktop/WebView2-LICENSE.txt` 和 `desktop/WebView2-NOTICE.txt` |
| [LZMA SDK](https://www.7-zip.org/sdk.html) | 安装程序解压 | `runtime/licenses/LZMA-SDK.txt` |
| [Microsoft .NET Framework 4.8](https://dotnet.microsoft.com/download/dotnet-framework/net48) | 完整版离线安装 | 微软原版可再发行安装程序，保留其许可条款 |

## FFmpeg 和对应源码

标准版和完整版通过独立进程使用 FFmpeg 和 FFprobe 9.0.2。FFmpeg 及 x264、FreeType、HarfBuzz、zlib 的版权与许可原文随包保存。安装目录 `runtime/media/README.md` 列出源代码、工具链和重建方法。这两个工具依照 GPL 第三版或更新版本分发，不提供担保。

从[同一发布页](https://github.com/Ammannw/Muse-Emotion/releases/tag/v1.0.0)可免费下载 [FFmpeg-Source.zip](https://github.com/Ammannw/Muse-Emotion/releases/download/v1.0.0/FFmpeg-Source.zip)。它包含实际编译使用的原始源码包、校验清单、许可证和构建脚本。未对上游源码打补丁。再次分发二进制文件时，须保留相应许可和通知，按 [GPLv3 第 6 条](https://opensource.org/license/gpl-3.0)提供完整对应源码。更换构建后要同步更新源码包。

轻量版不附带媒体程序。用户可选本机工具或从 [Gyan](https://www.gyan.dev/ffmpeg/builds/packages/ffmpeg-9.0.2-essentials_build.7z) 获取 9.0.2 Essentials。下载版的许可和构建说明位于用户媒体目录中，适用该发行方的许可。
