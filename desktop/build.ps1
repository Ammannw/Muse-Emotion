# Project-local build. No administrator session, global SDK install, or running Studio required.
$ErrorActionPreference = 'Stop'
$out = Join-Path $PSScriptRoot 'build'
$root = Split-Path $PSScriptRoot -Parent
New-Item -ItemType Directory -Force -Path $out | Out-Null
. (Join-Path $PSScriptRoot 'version.ps1')
$webview = '1.0.4402.50'
$package = Join-Path $out 'webview2.nupkg'
$hash = 'CE932A5FC2E49A050839434EEC3D31F8FF0B7CB8E2FFCC79CB541B256F4B1F2B'
if (-not (Test-Path -LiteralPath $package)) {
    $url = "https://api.nuget.org/v3-flatcontainer/microsoft.web.webview2/$webview/microsoft.web.webview2.$webview.nupkg"
    Invoke-WebRequest -Uri $url -OutFile $package -UseBasicParsing
}
if ((Get-FileHash -LiteralPath $package).Hash -ne $hash) { throw "Check the WebView2 SDK package at $package" }
Add-Type -AssemblyName System.IO.Compression.FileSystem
$sdk = [IO.Compression.ZipFile]::OpenRead($package)
try {
    foreach ($path in @('lib/net462/Microsoft.Web.WebView2.Core.dll','lib/net462/Microsoft.Web.WebView2.WinForms.dll','runtimes/win-x64/native/WebView2Loader.dll','LICENSE.txt','NOTICE.txt')) {
        $entry = $sdk.GetEntry($path)
        $dest = if ($path.EndsWith('.dll')) { Join-Path $out $entry.Name } else { Join-Path $PSScriptRoot ('WebView2-' + $entry.Name) }
        [IO.Compression.ZipFileExtensions]::ExtractToFile($entry, $dest, $true)
        if ($path.EndsWith('.txt')) {
            $text = [IO.File]::ReadAllText($dest) -replace '[ \t]+(?=\r?\n)', ''
            [IO.File]::WriteAllText($dest, $text)
        }
    }
} finally { $sdk.Dispose() }

$compiler = Join-Path $env:WINDIR 'Microsoft.NET/Framework64/v4.0.30319/csc.exe'
$exe = Join-Path $root 'Muse Emotion.exe'
Push-Location -LiteralPath $PSScriptRoot
try {
    & $compiler /nologo /target:winexe /platform:x64 /optimize+ /codepage:65001 /win32manifest:window.manifest /win32icon:mark.ico "/out:$exe" `
      /reference:System.Windows.Forms.dll,System.Drawing.dll,System.Net.Http.dll,System.Web.Extensions.dll `
      /reference:build/Microsoft.Web.WebView2.Core.dll,build/Microsoft.Web.WebView2.WinForms.dll `
      /resource:build/Microsoft.Web.WebView2.Core.dll,Microsoft.Web.WebView2.Core.dll `
      /resource:build/Microsoft.Web.WebView2.WinForms.dll,Microsoft.Web.WebView2.WinForms.dll `
      /resource:build/WebView2Loader.dll,WebView2Loader.dll /resource:drag.js,drag.js /resource:smoke.mjs,smoke.mjs Window.cs Health.cs $versionSource
    if ($LASTEXITCODE -ne 0) { throw "C# compilation failed ($LASTEXITCODE)" }
    Get-Item -LiteralPath $exe
} finally { Pop-Location }
