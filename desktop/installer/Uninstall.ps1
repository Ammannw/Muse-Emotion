# The installer embeds the program file list below. Nothing is discovered under the data directory.
$ErrorActionPreference = 'Stop'
$isolated = __ISOLATED__
$files = @'
__FILES__
'@ -split '\r?\n'
Add-Type -AssemblyName System.Windows.Forms
try {
    if (-not $isolated) {
        $answer = [Windows.Forms.MessageBox]::Show('卸载 Muse Emotion？账号、作品和用户资料将保留。', 'Muse Emotion', 'YesNo', 'Question')
        if ($answer -ne 'Yes') { exit 0 }
    }
    $root = $PSScriptRoot
    $folders = @{}
    if (([IO.File]::GetAttributes($root) -band [IO.FileAttributes]::ReparsePoint) -ne 0) { throw "安装目录已被替换为链接。$root" }
    foreach ($file in $files) {
        $dir = [IO.Path]::GetDirectoryName([IO.Path]::Combine($root, $file))
        while ($dir -ne $root -and -not $folders.ContainsKey($dir)) {
            if ([IO.Directory]::Exists($dir) -and ([IO.File]::GetAttributes($dir) -band [IO.FileAttributes]::ReparsePoint) -ne 0) {
                throw "安装目录内有链接，已中止卸载。$dir"
            }
            $folders[$dir] = $true
            $dir = [IO.Path]::GetDirectoryName($dir)
        }
    }
    foreach ($file in $files) {
        $path = [IO.Path]::Combine($root, $file)
        if ([IO.File]::Exists($path)) { [IO.File]::Delete($path) }
    }
    if (-not $isolated) {
        $key = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\MuseVideo'
        if ((Test-Path -LiteralPath $key) -and (Get-ItemProperty -LiteralPath $key).InstallLocation -eq $root) {
            $menu = [IO.Path]::Combine([Environment]::GetFolderPath('Programs'), 'Muse Emotion')
            [IO.File]::Delete([IO.Path]::Combine($menu, 'Muse Emotion.lnk'))
            [IO.File]::Delete([IO.Path]::Combine($menu, '卸载 Muse Emotion.lnk'))
            if ([IO.Directory]::Exists($menu) -and -not [IO.Directory]::GetFileSystemEntries($menu).Length) {
                [IO.Directory]::Delete($menu, $false)
            }
            Remove-Item -LiteralPath $key
        }
    }
    [IO.File]::Delete([IO.Path]::Combine($root, 'installed.flag'))
    [IO.File]::Delete($PSCommandPath)
    foreach ($dir in @($folders.Keys | Sort-Object Length -Descending) + @($root)) {
        if ([IO.Directory]::Exists($dir) -and -not [IO.Directory]::GetFileSystemEntries($dir).Length) {
            [IO.Directory]::Delete($dir, $false)
        }
    }
    if (-not $isolated) { [Windows.Forms.MessageBox]::Show('已卸载 Muse Emotion。用户资料已保留。', 'Muse Emotion') | Out-Null }
} catch {
    if ($isolated) { [Console]::Error.WriteLine($_.Exception.ToString()) }
    else { [Windows.Forms.MessageBox]::Show("卸载未完成，请关闭工作台后重试。" + $_.Exception.Message, 'Muse Emotion', 'OK', 'Error') | Out-Null }
    exit 1
}
