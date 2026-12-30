# Muse Emotion 桌面窗口

构建后双击项目根目录的 `Muse Emotion.exe`。它在可缩放的 Windows 窗口里用 WebView2 加载同一套工作台。再次双击会尝试激活现有窗口。默认使用本机端口 43127，接受环境变量 `MUSE_VIDEO_PORT`。网页和 Agent 仍使用原有的 HTTP 接口。

首次启动会在项目版 `desktop/runtime/` 或安装版 `%LOCALAPPDATA%\Muse Video\Desktop` 展开加载器并准备独立浏览数据。需要 Windows x64、.NET Framework 4.8 和 [Microsoft Edge WebView2 运行时](https://developer.microsoft.com/en-us/microsoft-edge/webview2/)。已有运行时可以离线安装。缺少 WebView2 时，完整版可使用随包离线安装程序，轻量版和标准版征得同意后运行[微软联网引导程序](https://learn.microsoft.com/en-us/microsoft-edge/webview2/concepts/distribution)。窗口使用随包提供的 `runtime/node.exe`。

## 服务归属

- 窗口用隐藏进程执行 `node --disable-warning=ExperimentalWarning server/index.mjs --desktop`。桌面、网页启动器和配套命令通过同一个本机管道登记使用期。后台按账号目录复用，并核对版本和工作区。临时命令先退出，窗口仍可使用。关闭最后一个入口后，后台仍会跟踪正在提交或查询的任务，全部结束或暂停后才释放端口和账号库。后台意外退出时，重开后请从原任务续查，避免重复提交。关闭中的服务会完成清理后再让新入口接手。
- 后台绑定本机端口。目标端口被其他程序占用时改用空闲端口，命令行从工作区读取实际地址。启动器按 UTF-8 读取就绪消息，向 `/api/identity` 核对工作区和版本，再检查创作输入框与导航。再次启动优先使用上次成功的端口。工作区草稿可跨端口读取。旧版浏览器草稿首次接手时需从原浏览器资料和原地址打开。
- 千万不要把本机服务暴露给局域网。工作区摘要用来识别误占端口，不能认证不受信任的本机程序。

页面上的 GIF 元素可以提供 `data-muse-gif` 属性，值为 `projects/` 或 `成品/` 下的项目相对路径。成品菜单可以复制 GIF 文件，按住左键也可拖出。外部接收软件需要支持文件拖放。窗口拒绝绝对路径、上级目录、目录联接和非 GIF 文件。

## 构建与验收

从源码构建需要 Windows x64、PowerShell 7、Node 24、npm、已构建的 Muse Studio 0.9.0 源码与其 Python 3.12 环境、Gyan 完整版 FFmpeg。Studio 源码路径可以通过 `-StudioDir` 和 `-Source` 分别指定。只有构建端需要这些材料。测试控制器使用本机 Edge。详见[构建环境](../docs/build-preview.md)。以下命令在项目根目录运行，先设置环境变量 `MUSE_STUDIO_DIR`。

```powershell
npm ci
pwsh -NoProfile -File desktop/runtime-build.ps1
pwsh -NoProfile -File desktop/studio-build.ps1
pwsh -NoProfile -File desktop/build.ps1
pwsh -NoProfile -File desktop/test-window.ps1
npm run package
npm run test:all
npm run test:repair
npm run test:media-install
foreach ($edition in 'Lite','Standard','Full') {
    npm run test:install -- $edition
    if ($LASTEXITCODE) { throw $edition }
}
# 按 docs/build-preview.md 准备首次发布的 1.0.1 标准版
npm run test:upgrade
```

项目版本从根目录 `package.json` 读取，桌面窗口、安装器、工作台版本展示共用一处。修改后先运行桌面构建，再打包。

构建脚本使用系统自带的 .NET Framework 编译器。首次从 NuGet 取 [Microsoft.Web.WebView2 1.0.4402.50](https://www.nuget.org/packages/Microsoft.Web.WebView2/1.0.4402.50)，校验后在 `desktop/build/` 缓存。可执行文件嵌入 SDK 的 Core、WinForms 和 x64 加载器。发行时随附 [许可](WebView2-LICENSE.txt)和[第三方通知](WebView2-NOTICE.txt)。图标由工作台的 [mark.svg](../web/mark.svg) 生成。

构建机还需能读取 7z 格式的 tar.exe 与 curl.exe。首次打包缓存 [LZMA SDK](https://www.7-zip.org/sdk.html) 和 WebView2 引导程序，分别校验 SHA-256 与微软签名。应用文件采用 ZIP，核心运行环境采用 7z。轻量版按需获取 FFmpeg。标准版和完整版使用同一份独立媒体组件，完整版的离线系统组件不重复缓存。详见[环境检查与修复](../docs/environment.md)。

验收脚本从项目外的工作目录启动同一个 EXE，在临时端口使用正式的 `server/index.mjs` 和独立浏览器配置。自查时使用隔离的空账号库，只读展示项目里的最近作品。在离屏 WebView2 内点击「作品」「账号」「创作」，等待封面可见后保存截图到 `desktop/runtime/smoke.png`，再检查自有端口已释放。此脚本不会向 Muse 发包。更多交互场景运行 `npm run test:clicks` 和 `npm run test:collection`。
