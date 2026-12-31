# One invocation builds every edition from a single application tree.
param([switch]$VerifyInstall)
$ErrorActionPreference = 'Stop'
$desktop = Split-Path -Parent $PSScriptRoot
$root = Split-Path -Parent $desktop
$release = Join-Path $PSScriptRoot '.cache/next'
. (Join-Path $desktop 'version.ps1')
& (Join-Path $desktop 'build.ps1')
& (Join-Path $desktop 'lzma-build.ps1')
$decoder = Join-Path $desktop 'build/lzma/bin/x64/7zdec.exe'
function Get-MicrosoftInstaller([string]$Name,[string]$Link,[string]$Pin='') {
    $path = Join-Path $desktop "build/$Name"
    $stage = $path
    if (!(Test-Path -LiteralPath $path)) {
        New-Item -ItemType Directory -Force -Path (Split-Path -Parent $path) | Out-Null
        $stage = "$path.download.exe"
        & curl.exe -fsSL --retry 2 --proto '=https' -o $stage "https://go.microsoft.com/fwlink/?linkid=$Link"
        if ($LASTEXITCODE) { throw "Download failed: $Name" }
    }
    $signature = Get-AuthenticodeSignature -LiteralPath $stage
    if ($signature.Status -ne 'Valid' -or $signature.SignerCertificate.Subject -notmatch '^CN=Microsoft Corporation,' -or
        ($Pin -and (Get-FileHash -LiteralPath $stage).Hash -ne $Pin)) { throw "Invalid Microsoft installer: $Name" }
    if ($stage -ne $path) { Move-Item -LiteralPath $stage -Destination $path }
    return $path
}
$browser = Get-MicrosoftInstaller 'MicrosoftEdgeWebview2Setup.exe' '2124703'
$webview = Get-MicrosoftInstaller 'offline-10/MicrosoftEdgeWebView2RuntimeInstallerX64.exe' '2124701'
$framework = Get-MicrosoftInstaller 'offline-10/NDP48-x86-x64-AllOS-ENU.exe' '2088631' '0A3A390C47E639D0F7FC65B21195FEE6B7F65B066F80F70C60FAB191D14B7E40'
New-Item -ItemType Directory -Force -Path $release | Out-Null
$compiler = Join-Path $env:WINDIR 'Microsoft.NET/Framework64/v4.0.30319/csc.exe'
$prefix = Join-Path $release "Muse-Emotion-$appVersion"
$artifacts = @("$release/FFmpeg-Source.zip","$release/FFmpeg-Windows-x64.zip")
Push-Location -LiteralPath $PSScriptRoot
try {
    & (Join-Path $root 'runtime/python/python.exe') -B -X utf8 package.py
    if ($LASTEXITCODE -ne 0) { throw "Packaging failed ($LASTEXITCODE)" }
    $common = @('/nologo','/target:winexe','/platform:x64','/optimize+','/codepage:65001',
        '/win32manifest:../window.manifest','/win32icon:../mark.ico','/reference:System.Windows.Forms.dll,System.Drawing.dll')
    foreach ($edition in 'Lite','Standard') {
        $setup = "$prefix-$edition-x64.exe"
        $extras = @{ 'WebView2.exe'=$browser; '7zdec.exe'=$decoder; 'core.7z'='.cache/core.7z' }
        if ($edition -eq 'Standard') { $extras['media.7z'] = '.cache/media.7z' }
        $digests = foreach ($key in $extras.Keys) { (Get-FileHash -LiteralPath $extras[$key]).Hash + '  ' + $key }
        [IO.File]::WriteAllLines((Join-Path $PSScriptRoot '.cache/components.index'),[string[]]$digests)
        $resources = @('application.zip','core.index','media.index','application.index','components.index') |
            ForEach-Object { "/resource:.cache/$_,$_" }
        $resources += foreach ($key in $extras.Keys) { "/resource:$($extras[$key]),$key" }
        & $compiler @common "/out:$setup" /reference:System.IO.Compression.dll,Microsoft.CSharp.dll @resources /resource:Uninstall.ps1,Uninstall.ps1 Setup.cs Prerequisites.cs $versionSource
        if ($LASTEXITCODE) { throw "Compilation failed: $edition" }
        $artifacts += $setup
    }
    $standard = "$prefix-Standard-x64.exe"
    $full = "$prefix-Full-x64.exe"
    $fields = foreach ($entry in (@{Standard=$standard;WebView=$webview;Framework=$framework}).GetEnumerator()) {
        'internal const string ' + $entry.Key + ' = "' + (Get-FileHash -LiteralPath $entry.Value).Hash + '";'
    }
    $offlineSource = Join-Path $PSScriptRoot '.cache/Offline.cs'
    [IO.File]::WriteAllText($offlineSource,"static class Offline { $fields }")
    & $compiler @common "/out:$full" "/resource:$standard,Standard.exe" "/resource:$webview,WebView2.exe" "/resource:$framework,Framework.exe" Full.cs Prerequisites.cs $versionSource $offlineSource
    if ($LASTEXITCODE) { throw 'Compilation failed: Full' }
    $artifacts += $full
    $hashes = foreach ($file in $artifacts) {
        (Get-FileHash -LiteralPath $file).Hash.ToLowerInvariant() + '  ' + [IO.Path]::GetFileName($file)
    }
    [IO.File]::WriteAllLines((Join-Path $release 'SHA256SUMS.txt'),[string[]]$hashes)
} finally { Pop-Location }

if ($VerifyInstall) {
    Push-Location -LiteralPath $root
    try {
        foreach ($edition in 'Lite','Standard','Full') {
            & node tools/test-install.mjs $edition $release
            if ($LASTEXITCODE) { throw "Installation test failed: $edition" }
        }
    } finally { Pop-Location }
}
& (Join-Path $PSScriptRoot 'finish.ps1') -Stage $release -Version $appVersion
