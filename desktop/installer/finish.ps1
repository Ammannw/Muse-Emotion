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
$stagePath = (Resolve-Path -LiteralPath $Stage).Path
if ($stagePath -eq (Resolve-Path -LiteralPath $release).Path) { throw 'Stage and destination must differ' }
$batch = $names + 'SHA256SUMS.txt'
foreach ($name in $batch) {
    $source = Get-Item -LiteralPath (Join-Path $stagePath $name)
    if ($source.PSIsContainer -or ($source.Attributes -band [IO.FileAttributes]::ReparsePoint)) { throw "Invalid staged file: $name" }
    $dest = Join-Path $release $name
    if (Test-Path -LiteralPath $dest) {
        $old = Get-Item -LiteralPath $dest
        if ($old.PSIsContainer -or ($old.Attributes -band [IO.FileAttributes]::ReparsePoint)) { throw "Invalid release destination: $name" }
    }
}
$checks = Get-Content -LiteralPath (Join-Path $stagePath 'SHA256SUMS.txt')
if ($checks.Count -ne $names.Count) { throw 'Incomplete release manifest' }
foreach ($name in $names) {
    $file = Get-Item -LiteralPath (Join-Path $Stage $name)
    $hash = (Get-FileHash -LiteralPath $file.FullName).Hash
    if (!$file.Length -or "$hash  $name" -notin $checks) { throw "Invalid release artifact: $name" }
}
# Keep a same-volume backup until all members including the manifest have been exchanged.
$backup = Join-Path $release ('.rollback-' + [guid]::NewGuid())
[IO.Directory]::CreateDirectory($backup) | Out-Null
$changed = [Collections.Generic.Stack[string]]::new()
try {
    foreach ($name in $batch) {
        $dest = Join-Path $release $name
        $file = Join-Path $stagePath $name
        if ([IO.File]::Exists($dest)) {
            [IO.File]::Replace($file,$dest,(Join-Path $backup $name))
        } else {
            [IO.File]::Move($file,$dest)
        }
        $changed.Push($name)
    }
} catch {
    $failure = $_
    try {
        while ($changed.Count) {
            $name = $changed.Pop()
            $prior = Join-Path $backup $name
            $dest = Join-Path $release $name
            $file = Join-Path $stagePath $name
            if ([IO.File]::Exists($prior)) { [IO.File]::Replace($prior,$dest,$file) }
            else { [IO.File]::Move($dest,$file) }
        }
        [IO.Directory]::Delete($backup)
    } catch {
        throw "Replacement and rollback interrupted. Preserve $backup and $stagePath for recovery. $_"
    }
    throw $failure
}
foreach ($name in $batch) { [IO.File]::Delete((Join-Path $backup $name)) }
[IO.Directory]::Delete($backup)
# No recursion. Keep unrelated executables, upgrade fixtures and newer versions.
foreach ($item in Get-ChildItem -LiteralPath $release -File) {
    if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) { continue }
    if ($item.Name -match '^Muse-Emotion-(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?)-(Lite|Standard|Full|Setup)-x64\.exe$') {
        $old = $Matches[1] -as [semver]
        if ($old -and $old -lt $Version) { Remove-Item -LiteralPath $item.FullName -ErrorAction Stop }
    }
}
Get-ChildItem -LiteralPath $release -File | Where-Object Name -In $names
