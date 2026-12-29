using System;
using Microsoft.Win32;

static class Prerequisites {
    const string BrowserKey = @"Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}";
    internal static bool HasBrowser() {
        foreach (string path in new[] { @"HKEY_LOCAL_MACHINE\SOFTWARE\WOW6432Node\", @"HKEY_CURRENT_USER\Software\" }) {
            var version = Registry.GetValue(path + BrowserKey, "pv", null) as string;
            if (!String.IsNullOrWhiteSpace(version) && version != "0.0.0.0") return true;
        }
        return false;
    }
    internal static bool SupportedFramework(object level) { return level is int && (int)level >= 528040; }
    internal static bool HasFramework() {
        return SupportedFramework(Registry.GetValue(@"HKEY_LOCAL_MACHINE\SOFTWARE\Microsoft\NET Framework Setup\NDP\v4\Full", "Release", null));
    }
    internal static bool Ensure(string name, bool offline, Func<bool> present, Func<string,bool> ask, Func<int> install) {
        if (present()) return true;
        if (!ask("此电脑缺少 " + name + "。现在" + (offline ? "使用随包的微软离线安装程序安装" : "联网下载并安装") + "吗？")) return false;
        int result = install();
        if (result == 3010 || result == 1641) throw new InvalidOperationException("请重启电脑后重新运行工作台安装包。");
        if (!present()) throw new InvalidOperationException(name + " 安装未完成。" +
            (offline ? "请检查系统版本和安装权限。" : "请检查网络，或改用完整版。") + "返回码 " + result);
        return true;
    }
}
