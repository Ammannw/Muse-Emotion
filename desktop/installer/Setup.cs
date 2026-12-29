using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.IO.Compression;
using System.Linq;
using System.Reflection;
using System.Security.Cryptography;
using System.Text;
using System.Threading.Tasks;
using System.Windows.Forms;
using Microsoft.Win32;

[assembly: AssemblyTitle("Muse Emotion 安装程序")]
[assembly: AssemblyProduct("Muse Emotion")]
[assembly: AssemblyVersion(AppVersion.Assembly)]

static class Setup {
    const string Title = "Muse Emotion";
    const string RegistryKeyName = @"Software\Microsoft\Windows\CurrentVersion\Uninstall\MuseVideo";
    static readonly string PowerShell = Path.Combine(Environment.SystemDirectory, @"WindowsPowerShell\v1.0\powershell.exe");
    static readonly Dictionary<string,string> Files = new Dictionary<string,string>(StringComparer.OrdinalIgnoreCase);
    static readonly Dictionary<string,string> Components = new Dictionary<string,string>(StringComparer.OrdinalIgnoreCase);
    static readonly List<string> Written = new List<string>();
    static readonly List<string> Created = new List<string>();
    static string Root;
    static bool Isolated;
    static bool RequestedRepair;
    static readonly List<string> Retained = new List<string>();
    static readonly List<string> Retired = new List<string>();
    static bool Bundled { get { return Components.ContainsKey("media.7z"); } }
    static readonly string Installer = Assembly.GetExecutingAssembly().Location;
    static bool FromCache { get { return String.Equals(Installer, Local("Repair.exe"), StringComparison.OrdinalIgnoreCase); } }

    static Stream Open(string resource) {
        var stream = Assembly.GetExecutingAssembly().GetManifestResourceStream(resource);
        if (stream == null) throw new FileNotFoundException("缺少安装资源", resource);
        return stream;
    }
    static string Text(string resource) {
        using (var reader = new StreamReader(Open(resource), Encoding.UTF8)) return reader.ReadToEnd();
    }
    static string Hash(string file) {
        using (var stream = File.OpenRead(file))
        using (var sha = SHA256.Create()) return BitConverter.ToString(sha.ComputeHash(stream)).Replace("-", "");
    }
    static string Local(string name) {
        string path = Path.GetFullPath(Path.Combine(Root, name));
        if (!path.StartsWith(Root + @"\", StringComparison.OrdinalIgnoreCase))
            throw new InvalidDataException("安装路径异常 " + name);
        return path;
    }
    static void Index() {
        foreach (string name in new[] { "components.index", "core.index", "application.index", "media.index" }) {
            if (name == "media.index" && !Bundled) continue;
            using (var input = new StringReader(Text(name))) {
                string line;
                while ((line = input.ReadLine()) != null) {
                    string file = line.Substring(66);
                    Local(file);
                    var map = name == "components.index" ? Components : Files;
                    map.Add(file, line.Substring(0, 64));
                }
            }
        }
        Files.Add("Repair.exe", Hash(Installer));
        // 保留旧安装器已托管的媒体工具及许可供离线升级继续使用。只继承已知文件名，
        // 不在新包中分发这些内容，不把用户另行安装的 FFmpeg 纳入卸载清单。
        string script=Local("Uninstall.ps1");
        CheckPath(script,new HashSet<string>(StringComparer.OrdinalIgnoreCase));
        if(File.Exists(script)) {
            var old=new HashSet<string>(File.ReadLines(script),StringComparer.OrdinalIgnoreCase);
            foreach(string item in new[]{"ffmpeg.exe","ffprobe.exe","avcodec-63.dll","avdevice-63.dll",
                "avfilter-12.dll","avformat-63.dll","avutil-61.dll","swresample-7.dll","swscale-10.dll",
                @"licenses\FFmpeg.txt",@"licenses\FFmpeg-build-and-source.txt"}) {
                string path=@"runtime\"+item;
                if(old.Contains(path))Retained.Add(path);
            }
        }
    }
    static string Uninstaller(IEnumerable<string> content = null) {
        var names = (content ?? Files.Keys.Concat(Retained)).Select(name => name.Replace('/', '\\')).OrderBy(s => s, StringComparer.Ordinal);
        return Text("Uninstall.ps1").Replace("__ISOLATED__", Isolated ? "$true" : "$false")
            .Replace("__FILES__", String.Join("\r\n", names));
    }
    static string UninstallArguments() {
        return "-NoLogo -NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy RemoteSigned -File \"" +
               Local("Uninstall.ps1") + "\"";
    }
    static void Uninstall() {
        CheckPaths();
        if (!File.Exists(Local("installed.flag")) || File.ReadAllText(Local("Uninstall.ps1")) != Uninstaller())
            throw new InvalidOperationException("请指定本版安装器创建的隔离安装目录。");
        var start = new ProcessStartInfo(PowerShell, UninstallArguments()) {
            UseShellExecute = false, CreateNoWindow = true, RedirectStandardError = true,
            WorkingDirectory = Path.GetTempPath()
        };
        using (var process = Process.Start(start)) {
            string errors = process.StandardError.ReadToEnd();
            process.WaitForExit();
            if (process.ExitCode != 0) throw new InvalidOperationException("卸载失败 " + errors);
        }
    }
    static void NewFolder(string path) {
        if (Directory.Exists(path)) return;
        if (path != Root) NewFolder(Path.GetDirectoryName(path));
        Directory.CreateDirectory(path);
        Created.Add(path);
    }
    static FileStream NewFile(string path) {
        NewFolder(Path.GetDirectoryName(path));
        var stream = new FileStream(path, FileMode.CreateNew, FileAccess.Write, FileShare.None);
        Written.Add(path);
        return stream;
    }
    static void Stage(string name, string path) {
        using (var input = Open(name))
        using (var output = new FileStream(path, FileMode.CreateNew, FileAccess.Write, FileShare.None))
            input.CopyTo(output);
        if (Hash(path) != Components[name]) throw new InvalidDataException("安装组件校验失败 " + name);
    }
    static void Verify(string name, string path) {
        if (!String.Equals(Hash(path), Files[name], StringComparison.OrdinalIgnoreCase))
            throw new InvalidDataException("文件校验失败 " + name);
    }
    static int ExtractRuntime(Action<int> update) {
        string work = Local(".setup-" + Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(work);
        try {
            string decoder = Path.Combine(work, "7zdec.exe");
            Stage("7zdec.exe", decoder);
            foreach (string archive in Components.Keys.Where(k => k.EndsWith(".7z")).OrderBy(k => k)) {
                string path = Path.Combine(work, archive);
                Stage(archive, path);
                var start = new ProcessStartInfo(decoder, "x " + archive) {
                    UseShellExecute = false, CreateNoWindow = true, WorkingDirectory = work,
                    RedirectStandardOutput = true
                };
                using (var process = Process.Start(start)) {
                    process.StandardOutput.BaseStream.CopyTo(Stream.Null);
                    process.WaitForExit();
                    if (process.ExitCode != 0)
                        throw new InvalidDataException("无法解压 " + archive + "，返回码 " + process.ExitCode);
                }
                File.Delete(path);
                update(Bundled && archive == "core.7z" ? 45 : 65);
            }
            // Verify every file against the original build inputs before publishing it.
            int count = 0;
            foreach (string name in Files.Keys.Where(n => n.StartsWith("runtime/", StringComparison.Ordinal))) {
                var source = Path.Combine(work, name);
                Verify(name, source);
                string path = Local(name);
                NewFolder(Path.GetDirectoryName(path));
                File.Move(source, path);
                Written.Add(path);
                count++;
                if (count % 30 == 0) update(65 + count * 34 / Files.Count);
            }
            return count;
        } finally {
            // Only the private directory created for this run is temporary.
            if (Path.GetDirectoryName(work) == Root && Directory.Exists(work) &&
                (File.GetAttributes(work) & FileAttributes.ReparsePoint) == 0) Directory.Delete(work, true);
        }
    }
    static void Extract(Action<int> update) {
        int count = ExtractRuntime(update);
        using (var zip = new ZipArchive(Open("application.zip"), ZipArchiveMode.Read)) {
            foreach (var entry in zip.Entries) {
                string path = Local(entry.FullName);
                using (var output = NewFile(path))
                using (var input = entry.Open()) input.CopyTo(output);
                Verify(entry.FullName, path);
                count++;
            }
        }
        // Use this exact installer as an offline repair source, independent of Node and Python.
        using (var input = File.OpenRead(Installer))
        using (var output = NewFile(Local("Repair.exe"))) input.CopyTo(output);
        Verify("Repair.exe", Local("Repair.exe"));
        if (count + 1 != Files.Count) throw new InvalidDataException("安装文件不完整。");
        using (var output = new StreamWriter(NewFile(Local("Uninstall.ps1")), new UTF8Encoding(true)))
            output.Write(Uninstaller());
        using (var index = new StreamWriter(NewFile(Local("installed.flag")), new UTF8Encoding(false))) {
            foreach (var file in Files) index.WriteLine(file.Value + "  " + file.Key);
            index.WriteLine(Hash(Local("Uninstall.ps1")) + "  Uninstall.ps1");
        }
        update(100);
    }
    static bool Ask(string question) {
        return MessageBox.Show(question, Title, MessageBoxButtons.YesNo, MessageBoxIcon.Question) == DialogResult.Yes;
    }
    static int InstallBrowser() {
        string file = Path.Combine(Path.GetTempPath(), "Muse-WebView2-" + Guid.NewGuid().ToString("N") + ".exe");
        try {
            Stage("WebView2.exe", file);
            using (var process = Process.Start(new ProcessStartInfo(file, "/silent /install") { UseShellExecute = false })) {
                process.WaitForExit();
                return process.ExitCode;
            }
        } finally { File.Delete(file); }
    }
    static bool CheckFramework() {
        if (Prerequisites.HasFramework()) return true;
        if (Isolated) throw new InvalidOperationException("需要 .NET Framework 4.8");
        if (Ask("需要 .NET Framework 4.8。打开微软下载页面？安装完成后请重新运行安装程序。"))
            Process.Start(new ProcessStartInfo("https://dotnet.microsoft.com/download/dotnet-framework/net48") { UseShellExecute = true });
        return false;
    }
    static void Link(string name, string program, string args) {
        string menu = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.Programs), Title);
        NewFolder(menu);
        string path = Path.Combine(menu, name + ".lnk");
        if (File.Exists(path)) throw new IOException("开始菜单中已有同名项目 " + path);
        dynamic shell = Activator.CreateInstance(Type.GetTypeFromProgID("WScript.Shell", true));
        dynamic link = shell.CreateShortcut(path);
        link.TargetPath = program;
        link.WorkingDirectory = Path.GetDirectoryName(program);
        link.IconLocation = Local("Muse Emotion.exe") + ",0";
        link.Arguments = args;
        link.Save();
        Written.Add(path);
    }
    static void Register() {
        Link(Title, Local("Muse Emotion.exe"), "");
        Link("卸载 Muse Emotion", PowerShell, UninstallArguments());
        try {
            using (var key = Registry.CurrentUser.CreateSubKey(RegistryKeyName)) {
                key.SetValue("DisplayName", Title);
                key.SetValue("DisplayVersion", AppVersion.Value);
                key.SetValue("InstallLocation", Root);
                key.SetValue("DisplayIcon", Local("Muse Emotion.exe"));
                key.SetValue("UninstallString", "\"" + PowerShell + "\" " + UninstallArguments());
                key.SetValue("NoModify", 1);
                key.SetValue("NoRepair", 1);
            }
        } catch {
            Registry.CurrentUser.DeleteSubKey(RegistryKeyName, false);
            throw;
        }
    }
    static IEnumerable<string> Managed() {
        return Files.Keys.Select(n => n.Replace('/', '\\')).Concat(new[] { "installed.flag", "Uninstall.ps1" })
            .OrderBy(n => n == "Muse Emotion.exe" ? 0 : n == @"runtime\node.exe" ? 1 : 2);
    }
    static void CheckPath(string path, HashSet<string> seen) {
        if (String.IsNullOrEmpty(path) || !seen.Add(path)) return;
        CheckPath(Path.GetDirectoryName(path), seen);
        if ((Directory.Exists(path) || File.Exists(path)) && (File.GetAttributes(path) & FileAttributes.ReparsePoint) != 0)
            throw new IOException("安装路径中有目录链接或文件链接，请核对 " + path);
    }
    static void CheckPaths() {
        var seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        foreach (var name in Managed()) CheckPath(Local(name), seen);
    }
    // 旧卸载脚本只按原模板读取文件名。只用来判断冲突，不从旧清单构造写入或删除路径。
    static Version Previous() {
        Retired.Clear();
        CheckPaths();
        string exe = Local("Muse Emotion.exe"), script = Local("Uninstall.ps1");
        // A matching repair cache can recover a missing/damaged launcher without
        // loading it. Only a matching, installer-created directory qualifies.
        bool sameBuild = File.Exists(Local("installed.flag")) &&
            File.ReadLines(Local("installed.flag")).Contains(Files["Repair.exe"]+"  Repair.exe");
        if (sameBuild && ((File.Exists(script) && File.ReadAllText(script)==Uninstaller()) ||
            (File.Exists(exe) && Hash(exe).Equals(Files["Muse Emotion.exe"],StringComparison.OrdinalIgnoreCase)))) {
            if (File.Exists(Local(@"runtime\node.exe"))) {
                try { using (File.Open(Local(@"runtime\node.exe"),FileMode.Open,FileAccess.Write,FileShare.None)) {} }
                catch (IOException e) { throw new IOException("请先关闭正在运行的工作台及后台。",e); }
            }
            return new Version(AppVersion.Assembly);
        }
        if ((!File.Exists(Local("installed.flag")) && (!File.Exists(script)||File.ReadAllText(script)!=Uninstaller())) ||
            !File.Exists(exe) || !File.Exists(script) ||
            FileVersionInfo.GetVersionInfo(exe).ProductName != Title || AssemblyName.GetAssemblyName(exe).Name != Title)
            throw new InvalidOperationException("目标目录不是可升级的 Muse Emotion 安装目录。");
        string text = File.ReadAllText(script).Replace("\r\n", "\n");
        var parts = Uninstaller(new[] { "__FILES__" }).Replace("\r\n", "\n").Split(new[] { "__FILES__" }, StringSplitOptions.None);
        if (!text.StartsWith(parts[0], StringComparison.Ordinal) || !text.EndsWith(parts[1], StringComparison.Ordinal))
            throw new InvalidOperationException("卸载记录不匹配，请核对旧版安装目录和安装方式。");
        string list = text.Substring(parts[0].Length, text.Length - parts[0].Length - parts[1].Length);
        var names = new HashSet<string>(list.Split('\n'), StringComparer.OrdinalIgnoreCase);
        if (text != Uninstaller(names).Replace("\r\n", "\n") || !names.Contains("Muse Emotion.exe") || !names.Contains(@"runtime\node.exe"))
            throw new InvalidDataException("原安装文件清单不完整。");
        names.Add("installed.flag");
        names.Add("Uninstall.ps1");
        // 切换到轻量版时，仅回收本安装器认识且旧包明确托管的工具。
        if (!Bundled) {
            var seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            using (var index = new StringReader(Text("media.index"))) {
                string row;
                while ((row = index.ReadLine()) != null) {
                    var file = row.Substring(66).Replace('/', '\\');
                    if (!names.Contains(file)) continue;
                    CheckPath(Local(file), seen);
                    Retired.Add(file);
                }
            }
        }
        foreach (var name in Managed().Concat(Retired)) {
            string path = Local(name);
            if (Directory.Exists(path) || (File.Exists(path) && !names.Contains(name)))
                throw new IOException("新增程序文件与已有内容同名，请先核对 " + path);
            if (FromCache && name=="Repair.exe") continue;
            if (File.Exists(path) && name.EndsWith(".exe", StringComparison.OrdinalIgnoreCase)) {
                try { using (File.Open(path, FileMode.Open, FileAccess.Write, FileShare.None)) {} }
                catch (IOException e) { throw new IOException("程序仍在运行或文件被占用，请关闭工作台和后台再重试。", e); }
            }
        }
        var version = AssemblyName.GetAssemblyName(exe).Version;
        if (version > new Version(AppVersion.Assembly))
            throw new InvalidOperationException("已有较新版本，请使用对应安装包。");
        return version;
    }
    static void Cleanup() {
        foreach (string file in Written.AsEnumerable().Reverse()) if (File.Exists(file)) File.Delete(file);
        foreach (string dir in Created.AsEnumerable().Reverse())
            if (Directory.Exists(dir) && !Directory.EnumerateFileSystemEntries(dir).Any()) Directory.Delete(dir, false);
    }
    static void ExtractAll() {
        NewFolder(Root);
        if (Isolated) Extract(delegate(int percent) {});
        else ShowProgress();
    }
    static void Upgrade(Version previous) {
        string target = Root;
        string work = Path.Combine(Path.GetDirectoryName(target), ".muse-" + Guid.NewGuid().ToString("N"));
        string stage = Path.Combine(work, "new"), backup = Path.Combine(work, "old");
        var saved = new List<string>();
        var published = new List<string>();
        if (Directory.Exists(work) || File.Exists(work)) throw new IOException("临时目录已被占用。");
        NewFolder(work);
        try {
            Root = stage;
            try { ExtractAll(); }
            finally { Root = target; }
            if (!Previous().Equals(previous)) throw new IOException("安装目录已变化，请重新运行安装程序。");
            // 退出本版的组件也进入回滚备份。启动器最先移出、最后放回。
            try {
                foreach (string name in Managed().Concat(Retired).Where(n=>!FromCache || n!="Repair.exe")) {
                    string path = Local(name);
                    if (!File.Exists(path)) continue;
                    string dest = Path.Combine(backup, name);
                    NewFolder(Path.GetDirectoryName(dest));
                    File.Move(path, dest);
                    saved.Add(name);
                }
                foreach (string name in Managed().Where(n=>!FromCache || n!="Repair.exe").Reverse()) {
                    string path = Local(name);
                    NewFolder(Path.GetDirectoryName(path));
                    File.Move(Path.Combine(stage, name), path);
                    published.Add(name);
                }
                if (!Isolated) {
                    using (var key = Registry.CurrentUser.OpenSubKey(RegistryKeyName, true))
                        key.SetValue("DisplayVersion", AppVersion.Value);
                }
            } catch (Exception failure) {
                try {
                    foreach (var name in published.AsEnumerable().Reverse()) File.Move(Local(name), Path.Combine(stage, name));
                    foreach (var name in saved.AsEnumerable().Reverse()) File.Move(Path.Combine(backup, name), Local(name));
                } catch (Exception restore) {
                    throw new IOException("升级中断，部分文件未能恢复。旧版备份保留在 " + backup,
                        new AggregateException(failure, restore));
                }
                throw new IOException("升级失败，已恢复原版本。请关闭占用的程序后重试。\n" + failure.Message, failure);
            }
            // 新版和登记已提交。仅清理本次移入临时目录的旧程序文件。
            try {
                foreach (var name in saved) {
                    string path = Path.Combine(backup, name);
                    var attributes = File.GetAttributes(path);
                    if ((attributes & FileAttributes.ReadOnly) != 0)
                        File.SetAttributes(path, attributes & ~FileAttributes.ReadOnly);
                    File.Delete(path);
                }
            } catch (Exception error) {
                string message = "已更新到 " + AppVersion.Value + "。部分旧版文件未能清理，保留在 " + backup;
                if (Isolated) throw new IOException(message, error);
                MessageBox.Show(message, Title, MessageBoxButtons.OK, MessageBoxIcon.Warning);
            }
        } finally { Cleanup(); }
    }
    static void Install() {
        CheckPath(Root, new HashSet<string>(StringComparer.OrdinalIgnoreCase));
        bool upgrade = Directory.Exists(Root) && Directory.EnumerateFileSystemEntries(Root).Any();
        Version previous = upgrade ? Previous() : null;
        if (!Isolated) {
            using (var old = Registry.CurrentUser.OpenSubKey(RegistryKeyName)) {
                if ((old != null) != upgrade || (upgrade &&
                    ((string)old.GetValue("DisplayName") != Title ||
                    !String.Equals((string)old.GetValue("InstallLocation"), Root, StringComparison.OrdinalIgnoreCase))))
                    throw new InvalidOperationException("安装位置与 Windows 中的登记不一致，请先核对旧版安装。");
            }
            string question = upgrade ? "将 Muse Emotion " + previous.ToString(3) + " 更新到 " + AppVersion.Value +
                "？\n\n" + Root + "\n\n保留账号、作品、草稿和设置。" :
                "为当前用户安装 Muse Emotion？\n\n" + Root + "\n\n将添加开始菜单快捷方式。";
            if (upgrade && previous.Equals(new Version(AppVersion.Assembly)))
                question = (Retired.Count > 0 ? "切换至轻量版并移除随包的 FFmpeg" :
                    Bundled && !File.Exists(Local(@"runtime\media\ffmpeg.exe")) ? "安装标准版媒体工具" :
                    "修复 Muse Emotion " + AppVersion.Value) + "？\n\n保留账号、作品、草稿和设置。";
            if ((!RequestedRepair && !Ask(question)) || !Prerequisites.Ensure("Microsoft Edge WebView2",false,Prerequisites.HasBrowser,Ask,InstallBrowser)) return;
        }
        if (upgrade) Upgrade(previous);
        else {
            try {
                ExtractAll();
                if (!Isolated) Register();
            } catch { Cleanup(); throw; }
        }
        if (!Isolated && (RequestedRepair || Ask("安装完成。现在打开 Muse Emotion？")))
            Process.Start(new ProcessStartInfo(Local("Muse Emotion.exe")) { WorkingDirectory = Root });
    }
    static void ShowProgress() {
        Exception error = null;
        using (var window = new Form { Text = Title, StartPosition = FormStartPosition.CenterScreen,
            ClientSize = new Size(420, 112), FormBorderStyle = FormBorderStyle.FixedDialog, ControlBox = false,
            Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath), BackColor = Color.White }) {
            var label = new Label { Left = 24, Top = 24, Width = 376, Text = "正在安装并校验 Muse Emotion…" };
            var bar = new ProgressBar { Left = 24, Top = 58, Width = 372, Height = 20 };
            window.Controls.Add(label);
            window.Controls.Add(bar);
            window.Shown += async delegate {
                try { await Task.Run(() => Extract(p => window.Invoke(new Action(() => bar.Value = p)))); }
                catch (Exception ex) { error = ex; }
                window.Close();
            };
            window.ShowDialog();
        }
        if (error != null) throw error;
    }
    [STAThread]
    static int Main(string[] args) {
        RequestedRepair = args.Length==2 && args[0]=="--repair";
        Isolated = args.Length > 0 && !RequestedRepair;
        try {
            bool remove = args.Length == 3 && args[0] == "--uninstall";
            if (Isolated) {
                if ((!remove && args.Length != 2) || args[args.Length - 2] != "--isolated" ||
                    String.IsNullOrWhiteSpace(args.Last()) || !Path.IsPathRooted(args.Last()))
                    throw new ArgumentException("[--uninstall] --isolated <absolute-directory>");
                Root = Path.GetFullPath(args.Last()).TrimEnd('\\', '/');
            } else {
                Application.EnableVisualStyles();
                Root = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Programs", Title);
                if (RequestedRepair) {
                    if (!FromCache) throw new InvalidOperationException("请从已安装的工作台发起修复。");
                    int pid = Int32.Parse(args[1]);
                    try {
                        using (var previous = Process.GetProcessById(pid)) {
                            if (!String.Equals(previous.MainModule.FileName,Local("Muse Emotion.exe"),StringComparison.OrdinalIgnoreCase))
                                throw new InvalidOperationException("修复请求与当前工作台不匹配。");
                            if(!previous.WaitForExit(30000))throw new IOException("请关闭工作台再重试。");
                        }
                    } catch (ArgumentException) { /* the requesting window already exited */ }
                }
            }
            // 两个安装器不能同时交换同一目录。不同隔离目录可独立验收。
            string target;
            using (var sha = SHA256.Create())
                target = BitConverter.ToString(sha.ComputeHash(Encoding.UTF8.GetBytes(Root.ToUpperInvariant())));
            bool first;
            using (var gate = new System.Threading.Mutex(false, @"Local\MuseEmotion.Setup." + target, out first)) {
                if (!first) throw new InvalidOperationException("此目录已有安装程序正在运行，请等待完成。");
                Index();
                if (remove) Uninstall();
                else if(CheckFramework()) Install();
            }
            return 0;
        } catch (Exception error) {
            if (Isolated) File.WriteAllText(Path.Combine(Path.GetTempPath(), "Muse-Video-Setup-" + Process.GetCurrentProcess().Id + ".log"), error.ToString());
            else MessageBox.Show(error.Message, Title, MessageBoxButtons.OK, MessageBoxIcon.Error);
            return 1;
        }
    }
}
