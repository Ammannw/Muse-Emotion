using System;
using System.Diagnostics;
using System.IO;
using System.Security.Cryptography;
using System.Windows.Forms;

internal static partial class Launcher {
    static readonly string Manifest = Path.Combine(Root, "installed.flag");
    static readonly string RepairTool = Path.Combine(Root, "Repair.exe");
    static string FileDigest(string file) {
        using (var input = File.OpenRead(file))
        using (var sha = SHA256.Create()) return BitConverter.ToString(sha.ComputeHash(input)).Replace("-", "");
    }
    static bool SameFile(string path, string expected) {
        return File.Exists(path) && (File.GetAttributes(path) & FileAttributes.ReparsePoint)==0 &&
            String.Equals(FileDigest(path), expected, StringComparison.OrdinalIgnoreCase);
    }
    internal static bool OfferRepair(string problem) {
        if (Smoke) { Fail(problem); return false; }
        string digest=null;
        if (File.Exists(Manifest)) foreach (var line in File.ReadLines(Manifest)) {
            if (line.Length>66 && line.Substring(66)=="Repair.exe") digest=line.Substring(0,64);
        }
        if (digest==null || !SameFile(RepairTool,digest)) {
            Fail(problem+"\n本地修复包不可用，请重新运行原安装包。");
            return false;
        }
        if (MessageBox.Show(problem+"\n\n立即修复？账号、草稿和作品会保留。",
            "Muse Emotion", MessageBoxButtons.YesNo,MessageBoxIcon.Question)!=DialogResult.Yes) return false;
        using (var self=Process.GetCurrentProcess())
            Process.Start(new ProcessStartInfo(RepairTool,"--repair "+self.Id) {
                UseShellExecute=false, WorkingDirectory=Root
            });
        return true;
    }
    static bool CheckInstallation() {
        if (!File.Exists(Manifest)) { Fail("缺少安装清单，请重新运行原安装包。"); return false; }
        bool complete=false;
        foreach (var line in File.ReadLines(Manifest)) {
            if (line.Length<=66) break;
            var name=line.Substring(66);
            var path=Path.GetFullPath(Path.Combine(Root,name));
            if (!path.StartsWith(Root+Path.DirectorySeparatorChar,StringComparison.OrdinalIgnoreCase)) break;
            if (name=="Repair.exe") continue; // optional until repair is requested
            if (!SameFile(path,line.Substring(0,64))) {
                OfferRepair("程序文件缺失或损坏\n"+name);
                return false;
            }
            if (name=="Uninstall.ps1") complete=true;
        }
        if(!complete)Fail("安装清单不完整，请重新运行原安装包。");
        return complete;
    }
}
