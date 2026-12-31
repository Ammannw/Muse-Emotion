# Validate the full staged set before replacing files in this project's release folder.
param([Parameter(Mandatory)][string]$Stage, [Parameter(Mandatory)][semver]$Version)
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent (Split-Path -Parent $PSScriptRoot)
$release = Join-Path $root 'release'
New-Item -ItemType Directory -Force -Path $release | Out-Null
if ((Get-Item -LiteralPath $release).Attributes -band [IO.FileAttributes]::ReparsePoint) {
    throw 'Refusing to replace files in a linked release directory'
}
$names = @('FFmpeg-Source.zip','FFmpeg-Windows-x64.zip')
foreach ($edition in 'Lite','Standard','Full') { $names += "Muse-Emotion-$Version-$edition-x64.exe" }
$checks = Get-Content -LiteralPath (Join-Path $Stage 'SHA256SUMS.txt')
if ($checks.Count -ne $names.Count) { throw 'Incomplete release manifest' }
foreach ($name in $names) {
    $file = Get-Item -LiteralPath (Join-Path $Stage $name)
    $hash = (Get-FileHash -LiteralPath $file.FullName).Hash
    if (!$file.Length -or "$hash  $name" -notin $checks) { throw "Invalid release artifact: $name" }
}
foreach ($name in ($names + 'SHA256SUMS.txt')) {
    $dest = Join-Path $release $name
    [IO.File]::Move((Join-Path $Stage $name),$dest,$true)
}
# No recursion. Keep unrelated executables, upgrade fixtures and newer versions.
foreach ($item in Get-ChildItem -LiteralPath $release -File) {
    if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) { continue }
    if ($item.Name -match '^Muse-Emotion-(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?)-(Lite|Standard|Full|Setup)-x64\.exe$') {
        $old = $Matches[1] -as [semver]
        if ($old -and $old -lt $Version) { Remove-Item -LiteralPath $item.FullName -ErrorAction Stop }
    }
}
Get-ChildItem -LiteralPath $release -File | Where-Object Name -In $names
