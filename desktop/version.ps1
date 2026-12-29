# Compile the host and installer with the same package version.
$versionRoot = Split-Path -Parent $PSScriptRoot
$packageInfo = Get-Content -LiteralPath (Join-Path $versionRoot 'package.json') -Raw -Encoding utf8 | ConvertFrom-Json
$appVersion = [string]$packageInfo.version
if ($appVersion -notmatch '^(\d+)\.(\d+)\.(\d+)(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$') {
    throw 'Invalid application version in package.json'
}
$assembly = $Matches[1] + '.' + $Matches[2] + '.' + $Matches[3] + '.0'
$versionSource = Join-Path $PSScriptRoot 'build/AppVersion.cs'
New-Item -ItemType Directory -Path (Split-Path -Parent $versionSource) -Force | Out-Null
[IO.File]::WriteAllText($versionSource, @"
internal static class AppVersion {
    internal const string Value = "$appVersion";
    internal const string Assembly = "$assembly";
}
"@)
