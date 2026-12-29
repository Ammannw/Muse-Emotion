// The offline envelope runs the very same Standard installer. Only Standard is retained for repairs.
using System;
using System.Diagnostics;
using System.IO;
using System.Reflection;
using System.Security.Cryptography;
using System.Windows.Forms;

[assembly: AssemblyTitle("Muse Emotion 离线完整版")]
[assembly: AssemblyProduct("Muse Emotion")]
[assembly: AssemblyVersion(AppVersion.Assembly)]

static class Full {
    static bool Ask(string text) {
        return MessageBox.Show(text,"Muse Emotion",MessageBoxButtons.YesNo,MessageBoxIcon.Question) == DialogResult.Yes;
    }
    static int Run(string resource, string digest, string arguments) {
        string file = Path.Combine(Path.GetTempPath(), "Muse-" + Guid.NewGuid().ToString("N") + "-" + resource);
        using (var output = File.Open(file, FileMode.CreateNew, FileAccess.Write, FileShare.None)) {
            using (var input = Assembly.GetExecutingAssembly().GetManifestResourceStream(resource))
                input.CopyTo(output);
        }
        try {
            using (var stream = File.OpenRead(file))
            using (var sha = SHA256.Create()) {
                if (BitConverter.ToString(sha.ComputeHash(stream)).Replace("-", "") != digest)
                    throw new InvalidDataException("离线安装文件校验失败，请重新下载安装包。");
                using (var child = Process.Start(new ProcessStartInfo(file, arguments) {
                    UseShellExecute = true, WorkingDirectory = Path.GetDirectoryName(file)
                })) {
                    child.WaitForExit();
                    return child.ExitCode;
                }
            }
        } finally { File.Delete(file); }
    }
    [STAThread]
    static int Main(string[] args) {
        try {
            string options = "";
            if (args.Length == 0) {
                if (!Prerequisites.Ensure(".NET Framework 4.8",true,Prerequisites.HasFramework,Ask,
                    () => Run("Framework.exe",Offline.Framework,"/norestart"))) return 1;
                if (!Prerequisites.Ensure("Microsoft Edge WebView2",true,Prerequisites.HasBrowser,Ask,
                    () => Run("WebView2.exe",Offline.WebView,"/silent /install"))) return 1;
            } else {
                bool remove = args.Length == 3 && args[0] == "--uninstall";
                if ((!remove && args.Length != 2) || args[args.Length-2] != "--isolated") return 1;
                string path = args[args.Length-1].TrimEnd('\\','/');
                if (path.Contains("\"") || !Path.IsPathRooted(path)) return 1;
                options = (remove ? "--uninstall " : "") + "--isolated \"" + path + "\"";
            }
            return Run("Standard.exe",Offline.Standard,options);
        } catch (Exception error) {
            if (args.Length == 0) MessageBox.Show(error.Message,"Muse Emotion",MessageBoxButtons.OK,MessageBoxIcon.Error);
            else File.WriteAllText(Path.Combine(Path.GetTempPath(), "Muse-Video-Setup-" + Process.GetCurrentProcess().Id + ".log"), error.ToString());
            return 1;
        }
    }
}
