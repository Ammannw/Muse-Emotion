# 从干净源码构建 Muse Emotion

适用于 Windows x64。请使用新检出的源码和独立的构建目录，以下命令在项目根目录的 PowerShell 7 中执行。源码不含预构建的 `runtime/`。项目版本来自 [package.json](../package.json)，桌面窗口和安装器共用[版本脚本](../desktop/version.ps1)。

## 准备构建环境

| 组件 | 构建脚本需要什么 |
| --- | --- |
| Node.js 24 x64、npm | 当前终端能找到 `node.exe` 和 npm。请安装开发依赖，浏览器验收使用 Playwright Core 和本机 Edge |
| Python 3.12 x64 | 完整的 Windows Python 安装。Studio 的虚拟环境须指向此解释器，并包含 pip 和已安装的依赖 |
| Muse Studio 0.9.0 | 按上游项目的构建说明准备源码、编译结果和 Python 虚拟环境。无需登录，也无需启动 Studio |
| Gyan FFmpeg 9.0.2 完整静态版 | 保留解压目录中的 `LICENSE`、`README.txt` 和 `bin/`，让终端能找到同一套 `ffmpeg.exe` 与 `ffprobe.exe` |
| Windows 桌面组件 | .NET Framework 4.8 的 x64 C# 编译器、Edge 和 WebView2 运行时。制作安装包还需要 `curl.exe` 和能解压 7z 的 `tar.exe` |

Studio 的源码目录要含以下文件。可从[上游项目](https://github.com/hekaixin66-sketch/muse-studio)核对版本。本版依据 [Studio 0.9.0 的源码提交](https://github.com/hekaixin66-sketch/muse-studio/commit/cfd446743bc75e9c4b5d6709d574a91ccea1499e)。本次打包机的 Studio 群组回复超时改为默认 600 秒，可通过 `MUSE_GROUP_REPLY_TIMEOUT_MS` 调整到 15–1800 秒。该改动不影响工作台的单会话流程。

- 根目录的 `LICENSE`、`packages/shared/package.json` 和 `packages/shared/dist/`。
- `apps/server/dist/` 下的 `core/`、`db/`、`drivers/` 和 `vault/`，其中包括 `core/fleet.js` 和 `drivers/muse/bridge.js`。
- `apps/server/python/` 下的 `requirements.txt`、`muse_bridge.py`、`.venv/pyvenv.cfg` 和 `.venv/Lib/site-packages/`。
- `packages/shared` 已安装依赖。构建脚本按这个包实际解析到的版本复制 `zod`，并核对工作台使用的 Studio 接口。

## 构建和检查

假设两个源码目录同级，Studio 文件夹叫 `muse-studio`。也可以把第一行改为它的实际路径。环境变量只在当前终端及其子进程中生效。

```powershell
$env:MUSE_STUDIO_DIR = (Resolve-Path -LiteralPath ../muse-studio).ProviderPath
npm ci --include=dev
pwsh -NoProfile -File desktop/runtime-build.ps1
pwsh -NoProfile -File desktop/studio-build.ps1
pwsh -NoProfile -File desktop/build.ps1
```

请逐步运行，遇到错误先排查当前一步。显式指定 `runtime-build.ps1 -StudioDir` 或 `studio-build.ps1 -Source` 会覆盖环境变量。两处应指向同一份 Studio 源码。若终端发现了错误的 Node 或 FFmpeg，可给第一份脚本传入 `-NodeExe` 和 `-FFmpegExe` 指定可执行文件的完整路径。

前两步脚本生成 `runtime/` 下的本地运行组件，第三步编译根目录的 `Muse Emotion.exe`。首次构建会从 npm、Node.js 的 GitHub 仓库和 NuGet 获取依赖、许可证及 WebView2 SDK。SDK 固定为 1.0.4402.50，并核对下载文件的 SHA-256。

```powershell
pwsh -NoProfile -File desktop/runtime-build.ps1 -VerifyOnly
npm run test:all
pwsh -NoProfile -File desktop/test-window.ps1
```

`-VerifyOnly` 使用现有运行组件检查桥接和媒体处理，无需 Studio 源码路径。构建完成后，`npm run test:all` 在本机运行服务、命令行及 Edge 界面回归，使用临时工作区、合成视频和模拟账号。无需登录，测试中断时按终端显示的失败命令单独复查。

| 单独运行 | 检查范围 |
| --- | --- |
| `npm test` | 服务、命令行、连接、存储和媒体处理 |
| `npm run test:clicks`、`npm run test:drafts`、`npm run test:prompts` | 创作、剪辑、草稿恢复及提示词编辑 |
| `npm run test:accounts`、`npm run test:login`、`npm run test:proxies` | 账号管理、模拟登录和代理预设 |
| `npm run test:collection`、`npm run test:design`、`npm run test:recovery` | 作品菜单、桌面布局及损坏记录隔离 |

桌面窗口脚本单独运行，使用已编译的 EXE 和隔离的 WebView2 配置。若要复查安装或升级，还需准备以下安装文件。

## 制作安装包

准备好上述运行组件后，在项目根目录执行一条命令即可生成三个 Windows x64 安装包。

```powershell
npm run package
```

三个安装包先在本地暂存并核对清单。运行 `npm run package -- -VerifyInstall` 可在替换前依次做三版隔离安装验收。构建或验收失败时保留原安装包。更新文件时如遇占用，按相反顺序还原已替换的文件。若回滚也遇到占用，保留备份与暂存目录并报告路径。成功后清理 `release/` 顶层版本较低的 Muse Emotion 安装包，保留升级测试所需的 `desktop/build/upgrade-from/` 和其他文件。

输出位于 `release/`。Lite 可按需获取媒体工具，Standard 附带 FFmpeg 和 FFprobe，Full 内嵌同一份 Standard 和微软的 WebView2、.NET Framework 4.8 离线安装程序。完整版安装后只保留标准版大小的程序修复源。

首次打包会缓存 LZMA SDK、微软安装程序，并从 1.0.0 发布页获取固定的媒体二进制和源码。分别核对摘要和微软签名。断网打包需提前准备缓存。也可将两个媒体压缩包原样放在 `desktop/build/media-10/`。自己编译请按[媒体构建说明](../desktop/media/README.md)在干净目录中构建，将五份原始压缩包和 `bin/` 放入该目录，复核后更新 `desktop/media/BINARIES.sha256`。如有改动应同步更换媒体来源、下载链接、对应源码及许可。

发布时把 `FFmpeg-Source.zip`、`FFmpeg-Windows-x64.zip`、`SHA256SUMS.txt` 和三个安装包放在同一发布页。禁用开发机目录、账号、缓存和创作数据作为发布输入。详见[分发说明](../THIRD_PARTY_NOTICES.md)。

## 安装验收

`pwsh -NoProfile -File desktop/installer/test-finish.ps1` 使用临时目录验证旧包清理、校验失败保护和同版本重打。要验证从当前发行版升级，请在打包前把旧包放到独立的升级测试目录，使用 `MUSE_UPGRADE_FROM` 和 `MUSE_UPGRADE_DIR` 指定版本与目录。

首次复测请从 [1.0.3 原始发布页](https://github.com/Ammannw/Muse-Emotion/releases/tag/v1.0.3) 下载标准版，原名放入 `desktop/build/upgrade-from/`。默认测试会在执行旧安装包前核对首次发布的 SHA-256。缓存缺失时依次查找 `release/` 和 `archive/release-snapshots/`，不会自动下载。缓存不参与打包。

```powershell
foreach ($edition in 'Standard','Lite','Full') {
    npm run test:install -- $edition
    if ($LASTEXITCODE) { throw $edition }
}
pwsh -NoProfile -File desktop/installer/test-prerequisites.ps1
npm run test:repair
npm run test:media-install
npm run test:upgrade
```

安装测试默认取标准版，用临时目录和空白资料验证本地使用。系统组件检测用编译后的方法模拟，安装器内的实际微软文件另行核对。媒体测试通过不可达代理模拟断网。附加 `node tools/test-media-install.mjs --online` 可接着实测下载及缓存。

[升级测试](../tools/test-upgrade.mjs)默认使用 `Muse-Emotion-1.0.3-Standard-x64.exe`，显式设置 `MUSE_UPGRADE_DIR` 会优先使用指定目录的旧包，复测其他版本时请自行核对来源和摘要，先检查原地升级、文件冲突及回滚，再验证三版的六个切换方向。设置 `$env:MUSE_UPGRADE_FROM='0.9.3'` 另测更早的旧版。0.9.x 是内部预览包，公开仓库不提供。每档安装测试完成后，在各自的验收目录生成 verified.json，记录安装包摘要、版本、档位和完成时间。
