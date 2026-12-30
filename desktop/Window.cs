using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Linq;
using System.Net;
using System.Net.Http;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

[assembly: AssemblyTitle("Muse Emotion")]
[assembly: AssemblyProduct("Muse Emotion")]
[assembly: AssemblyVersion(AppVersion.Assembly)]
[assembly: AssemblyInformationalVersion(AppVersion.Value)]

internal static partial class Launcher {
    internal static readonly string Root = Path.GetDirectoryName(Assembly.GetExecutingAssembly().Location);
    internal static readonly bool Installed = File.Exists(Path.Combine(Root, "installed.flag")) || File.Exists(Path.Combine(Root,"Repair.exe"));
    internal static readonly string UserHome = Path.Combine(Environment.GetEnvironmentVariable("LOCALAPPDATA") ?? Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Muse Video");
    internal static string Work = Installed ? Path.Combine(UserHome, "Workspace") : Root;
    internal static readonly string Runtime = Installed ? Path.Combine(UserHome, "Desktop") : Path.Combine(Root, "desktop", "runtime");
    internal static bool Smoke;
    internal static string Workspace;
    internal static Uri Origin;
    public sealed class WorkspaceChoice {
        public string path { get; set; }
        public string id { get; set; }
    }

    internal static byte[] Resource(string name) {
        using (var stream = Assembly.GetExecutingAssembly().GetManifestResourceStream(name)) {
            if (stream == null) throw new FileNotFoundException("窗口组件缺失，请重新构建。", name);
            using (var memory = new MemoryStream()) {
                stream.CopyTo(memory);
                return memory.ToArray();
            }
        }
    }

    internal static void Fail(string message) {
        Environment.ExitCode = 1;
        if (Smoke) File.WriteAllText(Path.Combine(Runtime, "smoke-error.txt"), message);
        else MessageBox.Show(message, "Muse Emotion", MessageBoxButtons.OK, MessageBoxIcon.Error);
    }

    [STAThread]
    static void Main(string[] args) {
        Smoke = args.Length == 1 && args[0] == "--smoke";
        AppDomain.CurrentDomain.AssemblyResolve += delegate(object sender, ResolveEventArgs e) {
            string name = new AssemblyName(e.Name).Name;
            if (name == "Microsoft.Web.WebView2.Core" || name == "Microsoft.Web.WebView2.WinForms")
                return Assembly.Load(Resource(name + ".dll"));
            return null;
        };
        try {
            Directory.CreateDirectory(Runtime);
            string config = Path.Combine(Installed ? UserHome : Runtime, "workspace.json");
            if (File.Exists(config)) {
                var selected = new JavaScriptSerializer().Deserialize<WorkspaceChoice>(File.ReadAllText(config));
                if (selected == null || String.IsNullOrWhiteSpace(selected.path) || !Path.IsPathRooted(selected.path) ||
                    String.IsNullOrWhiteSpace(selected.id) || !File.Exists(Path.Combine(selected.path,".muse-workspace")) ||
                    File.ReadAllText(Path.Combine(selected.path,".muse-workspace")) != selected.id)
                    throw new InvalidDataException("工作目录不可用。请连接原磁盘，核对 " + config);
                Work = Path.GetFullPath(selected.path);
            }
            using (var sha = SHA256.Create())
                Workspace = BitConverter.ToString(sha.ComputeHash(Encoding.UTF8.GetBytes(Work.ToLowerInvariant()))).Replace("-", "").ToLowerInvariant();
            int port;
            var configured = Environment.GetEnvironmentVariable("MUSE_VIDEO_PORT");
            if (!Int32.TryParse(configured ?? (Smoke ? "" : "43127"), out port) || port < 1 || port > 65535)
                throw new InvalidOperationException("MUSE_VIDEO_PORT 必须是有效的本机端口。");
            string remembered = Path.Combine(Runtime,"preferred-port.txt");
            if (!Smoke && configured == null && File.Exists(remembered)) {
                int previous;
                if (Int32.TryParse(File.ReadAllText(remembered), out previous) && previous > 0 && previous <= 65535)
                    port = previous;
            }
            Origin = new Uri("http://127.0.0.1:" + port + "/");
            bool first;
            string instance = "Local\\MuseEmotion." + (Smoke ? "test."+ Workspace : Environment.UserName);
            using (var activate = new EventWaitHandle(false, EventResetMode.AutoReset, instance+".Show"))
            using (var mutex = new Mutex(true, instance, out first)) {
                if (!first) {
                    if (!Smoke) activate.Set();
                    return;
                }
                Application.EnableVisualStyles();
                Application.SetCompatibleTextRenderingDefault(false);
                if (Installed && !CheckInstallation()) return;
                using (var server = new ServerLease())
                using (var form = new Workbench(server)) {
                    RegisteredWaitHandle listener = null;
                    form.Shown += delegate {
                        listener = ThreadPool.RegisterWaitForSingleObject(activate, (s,timeout) => {
                            if (!form.IsHandleCreated || form.IsDisposed) return;
                            try { form.BeginInvoke(new Action(() => {
                                if (form.WindowState == FormWindowState.Minimized) form.WindowState = FormWindowState.Normal;
                                form.Activate();
                            })); } catch (InvalidOperationException ex) { Trace.TraceWarning(ex.Message); }
                        }, null, Timeout.Infinite, false);
                    };
                    try { Application.Run(form); }
                    finally { if (listener != null) listener.Unregister(null); }
                }
            }
        } catch (Exception e) {
            Fail("启动失败。请检查项目目录和桌面组件。\n" + e.GetBaseException().Message);
        }
    }

}

// Only a child created here owns an input pipe. An existing server never receives a stop instruction.
internal sealed class ServerLease : IDisposable {
    sealed class Identity {
        public string app { get; set; }
        public string workspace { get; set; }
        public string version { get; set; }
    }
    Process child;
    bool readyToUse;
    public async Task Start() {
        // 各入口通过相同的服务协议登记使用期，由后台决定复用或新建。
        {
            var script = "server/index.mjs";
            if (!File.Exists(Path.Combine(Launcher.Root, script)))
                throw new InvalidOperationException("请在项目根目录运行 Muse Emotion.exe。");
            // Node 输出 UTF-8。中文系统的默认编码可能把消息末尾的换行也解作汉字的一部分。
            var node = Path.Combine(Launcher.Root, "runtime", "node.exe");
            if (!File.Exists(node)) throw new InvalidOperationException("缺少工作台运行组件，请重新安装或构建 runtime。");
            var info = new ProcessStartInfo(node, "--disable-warning=ExperimentalWarning " + script + " --desktop") {
                WorkingDirectory = Launcher.Root, UseShellExecute = false, CreateNoWindow = true,
                RedirectStandardInput = true, RedirectStandardOutput = true, StandardOutputEncoding = Encoding.UTF8
            };
            if (Launcher.Smoke) info.EnvironmentVariables["MUSE_VIDEO_ACCOUNTS"] = Path.Combine(Launcher.Runtime, "smoke-accounts");
            if (Launcher.Smoke) info.EnvironmentVariables["MUSE_VIDEO_SMOKE"] = "1";
            info.EnvironmentVariables["MUSE_VIDEO_PORT"] = Launcher.Origin.Port.ToString();
            child = Process.Start(info);
            Task<string> ready = child.StandardOutput.ReadLineAsync();
            if (await Task.WhenAny(ready, Task.Delay(15000)) != ready || String.IsNullOrEmpty(await ready))
                throw new InvalidOperationException("后端未能启动。请确认 Node.js 24 和端口配置。");
            const string prefix = "MUSE_START_ERROR ";
            if ((await ready).StartsWith(prefix, StringComparison.Ordinal))
                throw new InvalidOperationException((await ready).Substring(prefix.Length));
            Uri endpoint;
            string[] fields = (await ready).Split(new[] {' '}, StringSplitOptions.RemoveEmptyEntries);
            if (fields.Length < 3 || !Uri.TryCreate(fields[2], UriKind.Absolute, out endpoint)
                || endpoint.Scheme != "http" || endpoint.Host != "127.0.0.1")
                throw new InvalidOperationException("本机工作台返回了无效地址。");
            Launcher.Origin = endpoint;
            if (!await IsSameWorkspace()) throw new InvalidOperationException("无法核实本机工作区，请检查启动目录。");
            readyToUse = true;
            if (!Launcher.Smoke && Environment.GetEnvironmentVariable("MUSE_VIDEO_PORT") == null)
                File.WriteAllText(Path.Combine(Launcher.Runtime,"preferred-port.txt"),endpoint.Port.ToString());
        }
    }
    async Task<bool> IsSameWorkspace() {
        using (var http = new HttpClient(new HttpClientHandler { AllowAutoRedirect = false, UseProxy = false })) {
            http.Timeout = TimeSpan.FromSeconds(3);
            http.MaxResponseContentBufferSize = 4096;
            try {
                var result = await http.GetStringAsync(new Uri(Launcher.Origin, "api/identity"));
                var identity = new JavaScriptSerializer().Deserialize<Identity>(result);
                return identity != null && identity.app == "muse-video" && identity.workspace == Launcher.Workspace
                    && identity.version == AppVersion.Value;
            } catch (Exception error) {
                if (!(error is HttpRequestException || error is TaskCanceledException ||
                    error is ArgumentException || error is InvalidOperationException)) throw;
                Trace.TraceInformation("Port in use by a different service.");
                return false;
            }
        }
    }

    public void Dispose() {
        if (child == null) return;
        using (child) {
            child.StandardInput.Close();
            if (!child.WaitForExit(8000))
                Launcher.Fail("后台仍在处理当前操作。工作台会在该操作返回后退出。");
            else if (readyToUse && child.ExitCode == 2)
                Launcher.Fail("工作台与后台服务的连接已断开。请重新打开工作台，从作品页续查原任务，勿重复提交。");
            else if (readyToUse && child.ExitCode != 0)
                Launcher.Fail("后台异常退出。请检查历史诊断，并从原任务续查。");
        }
    }
}

internal sealed class Workbench : Form {
    readonly ServerLease server;
    readonly WebView2 web = new WebView2 { Dock = DockStyle.Fill };
    readonly Label loading = new Label {
        Dock = DockStyle.Fill, Text = "正在启动工作台…", TextAlign = ContentAlignment.MiddleCenter,
        ForeColor = Color.FromArgb(98, 98, 108), Font = SystemFonts.MessageBoxFont
    };
    protected override bool ShowWithoutActivation { get { return Launcher.Smoke; } }
    public Workbench(ServerLease server) {
        this.server = server;
        Text = "Muse Emotion";
        Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath);
        AutoScaleMode = AutoScaleMode.None;
        StartPosition = FormStartPosition.CenterScreen;
        BackColor = Color.White;
        if (Launcher.Smoke) {
            ShowInTaskbar = false;
            StartPosition = FormStartPosition.Manual;
            Location = new Point(-30000, -30000);
        }
        Controls.Add(web);
        Controls.Add(loading);
        loading.BringToFront();
        Shown += Start;
    }

    protected override void OnLoad(EventArgs e) {
        base.OnLoad(e);
        var area = Screen.FromControl(this).WorkingArea;
        using (var graphics = CreateGraphics()) {
            double scale = graphics.DpiX / 96d;
            Width = Math.Min((int)(1180 * scale), (int)(area.Width * 0.94));
            Height = Math.Min((int)(840 * scale), (int)(area.Height * 0.94));
            MinimumSize = new Size(Math.Min(Width, (int)(800 * scale)), Math.Min(Height, (int)(520 * scale)));
        }
        if (!Launcher.Smoke) CenterToScreen();
    }

    async void Start(object sender, EventArgs args) {
        try {
            await server.Start();
            loading.Text = "正在打开桌面窗口…";
            var loader = Launcher.Resource("WebView2Loader.dll");
            string lib = Path.Combine(Launcher.Runtime, "WebView2Loader.dll");
            if (!File.Exists(lib) || !File.ReadAllBytes(lib).SequenceEqual(loader)) File.WriteAllBytes(lib, loader);
            CoreWebView2Environment.SetLoaderDllFolderPath(Launcher.Runtime);
            string profile = Path.Combine(Launcher.Runtime, Launcher.Smoke ? "smoke-profile" : "webview");
            var environment = await CoreWebView2Environment.CreateAsync(null, profile);
            await web.EnsureCoreWebView2Async(environment);
            var core = web.CoreWebView2;
            core.Settings.AreDevToolsEnabled = false;
            core.Settings.AreHostObjectsAllowed = false;
            core.Settings.IsStatusBarEnabled = false;
            core.Settings.IsGeneralAutofillEnabled = false;
            core.Settings.IsPasswordAutosaveEnabled = false;
            core.NewWindowRequested += (s, e) => {
                e.Handled = true;
                if (!e.IsUserInitiated || !IsLocal(core.Source)) return;
                const string repo = "https://github.com/Ammannw/Muse-Emotion";
                if (e.Uri == repo || e.Uri == repo + "/issues" || e.Uri == repo + "/releases" || e.Uri == repo + "#readme") {
                    try { Process.Start(new ProcessStartInfo(e.Uri) { UseShellExecute = true }); }
                    catch (Exception ex) { MessageBox.Show(this, "打开链接失败。"+ex.Message, Text); }
                }
            };
            core.NavigationStarting += (s, e) => e.Cancel = !IsLocal(e.Uri);
            core.FrameNavigationStarting += (s, e) => e.Cancel = true;
            core.WebMessageReceived += OnMessage;
            await core.AddScriptToExecuteOnDocumentCreatedAsync(Encoding.UTF8.GetString(Launcher.Resource("drag.js")));
            core.NavigationCompleted += Loaded;
            loading.Text = "正在加载创作页…";
            core.Navigate(Launcher.Origin.AbsoluteUri);
        } catch (WebView2RuntimeNotFoundException) {
            if (Launcher.Installed) Launcher.OfferRepair("缺少 Microsoft Edge WebView2，安装需要联网。");
            else Launcher.Fail("请安装 Microsoft Edge WebView2 运行时后重试。");
            Close();
        } catch (Exception e) {
            if (IsDisposed) return;
            Launcher.Fail("无法打开工作台。\n" + e.GetBaseException().Message);
            Close();
        }
    }

    static bool IsLocal(string address) {
        Uri uri;
        return Uri.TryCreate(address, UriKind.Absolute, out uri) &&
            uri.GetLeftPart(UriPartial.Authority) == Launcher.Origin.GetLeftPart(UriPartial.Authority);
    }

    sealed class DragRequest {
        public string action { get; set; }
        public string path { get; set; }
        public string id { get; set; }
    }
    static string ValidateGif(string relative) {
        if (String.IsNullOrWhiteSpace(relative) || relative.Contains(":") || Path.IsPathRooted(relative))
            throw new InvalidDataException("请从作品中的 GIF 导出文件拖动。");
        string[] parts = relative.Replace('\\', '/').Split('/');
        if (parts.Length < 2 || (parts[0] != "成品" && parts[0] != "projects") ||
            !relative.EndsWith(".gif", StringComparison.OrdinalIgnoreCase))
            throw new InvalidDataException("仅支持拖出项目 GIF。");
        string file = Launcher.Work;
        foreach (string part in parts) {
            if (part.Length == 0 || part.EndsWith(".") || part.EndsWith(" ") || part.IndexOfAny(Path.GetInvalidFileNameChars()) >= 0)
                throw new InvalidDataException("GIF 路径无效。");
            file = Path.Combine(file, part);
            if ((File.GetAttributes(file) & FileAttributes.ReparsePoint) != 0)
                throw new InvalidDataException("GIF 需要位于项目实际目录内。");
        }
        if (!File.Exists(file)) throw new FileNotFoundException("找不到导出文件。");
        return file;
    }
    void OnMessage(object sender, CoreWebView2WebMessageReceivedEventArgs e) {
        if (!IsLocal(e.Source)) return;
        try {
            var request = new JavaScriptSerializer().Deserialize<DragRequest>(e.WebMessageAsJson);
            if (request == null) return;
            if (request.action == "repair" && Launcher.Installed) {
                if(Launcher.OfferRepair("将关闭工作台并从本机安装包恢复程序文件。")) Close();
                return;
            }
            if (request.action == "open-projects" || request.action == "open-accounts") {
                string folder = Path.Combine(Launcher.Work, "projects");
                if (request.action == "open-accounts") {
                    folder = Environment.GetEnvironmentVariable("MUSE_VIDEO_ACCOUNTS");
                    if (String.IsNullOrWhiteSpace(folder)) folder = Path.Combine(Launcher.UserHome, "Accounts");
                    else if (!Path.IsPathRooted(folder)) folder = Path.Combine(Launcher.Root, folder);
                } else if (!Directory.Exists(folder)) folder = Launcher.Work;
                if (!Directory.Exists(folder)) throw new DirectoryNotFoundException("目录尚未创建。");
                Process.Start(new ProcessStartInfo(Path.GetFullPath(folder)) { UseShellExecute = true });
                return;
            }
            if (request.action == "copy-gif") {
                string failure = null;
                try {
                    var paths = new System.Collections.Specialized.StringCollection();
                    paths.Add(ValidateGif(request.path));
                    Clipboard.SetFileDropList(paths);
                } catch (Exception ex) {
                    Trace.TraceWarning(ex.GetType().Name);
                    failure = "无法复制 GIF，请确认文件仍在并重试。";
                }
                web.CoreWebView2.PostWebMessageAsJson(new JavaScriptSerializer().Serialize(
                    new {action="copy-gif", id=request.id, ok=failure==null, error=failure}));
                return;
            }
            if (request.action != "drag" || (Control.MouseButtons & MouseButtons.Left) == 0) return;
            var files = new DataObject(DataFormats.FileDrop, new[] { ValidateGif(request.path) });
            BeginInvoke(new Action(() => {
                if ((Control.MouseButtons & MouseButtons.Left) != 0) DoDragDrop(files, DragDropEffects.Copy);
            }));
        } catch (Exception error) {
            MessageBox.Show(this, "无法打开文件或目录。\n" + error.Message, Text, MessageBoxButtons.OK, MessageBoxIcon.Warning);
        }
    }
    async void Loaded(object sender, CoreWebView2NavigationCompletedEventArgs e) {
        try {
            if (!e.IsSuccess) throw new InvalidOperationException("页面加载失败，" + e.WebErrorStatus);
            var core = web.CoreWebView2;
            string rendered = await core.ExecuteScriptAsync(
                "document.title.includes('Muse Emotion') && !!document.querySelector('main #create-prompt') && " +
                "document.body.innerText.includes('账号') && typeof document.querySelector('#tasks')?.onclick === 'function'");
            if (rendered != "true") throw new InvalidOperationException("创作页未能初始化，请检查 web 目录中的脚本。");
            // 只检查首次加载。之后取消外部导航或下载文件不应关闭已就绪的工作台。
            core.NavigationCompleted -= Loaded;
            loading.Hide();
            if (!Launcher.Smoke) return;
            var timer = Stopwatch.StartNew();
            while (await core.ExecuteScriptAsync("!document.querySelector('#create-prompt').disabled && document.querySelector('#connection span').innerText !== '读取中'") != "true") {
                if (timer.ElapsedMilliseconds > 10000) throw new InvalidOperationException("创作页尚未就绪。");
                await Task.Delay(100);
            }
            string clicked = await core.ExecuteScriptAsync(Encoding.UTF8.GetString(Launcher.Resource("smoke.mjs")));
            if (clicked != "true") throw new InvalidOperationException("窗口切页自查失败。");
            timer.Restart();
            while (await core.ExecuteScriptAsync("Array.from(document.querySelectorAll('#recents video')).every(v => v.readyState >= 2 && !v.seeking)") != "true") {
                if (timer.ElapsedMilliseconds > 10000) throw new InvalidOperationException("最近作品封面未能加载。");
                await Task.Delay(100);
            }
            await Task.Delay(150);
            using (var png = File.Create(Path.Combine(Launcher.Runtime, "smoke.png")))
                await core.CapturePreviewAsync(CoreWebView2CapturePreviewImageFormat.Png, png);
        } catch (Exception error) {
            if (IsDisposed) return;
            Launcher.Fail("无法显示工作台。\n" + error.Message);
            Close();
            return;
        }
        Close();
    }
}
