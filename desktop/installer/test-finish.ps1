# Exercise the actual packaging step with disposable stand-ins, never the project's release directory.
$ErrorActionPreference = 'Stop'
$fixture = [IO.Directory]::CreateTempSubdirectory('muse-finish-').FullName
try {
    $script = Join-Path $fixture 'desktop/installer'
    $stage = Join-Path $fixture 'stage'
    $release = Join-Path $fixture 'release'
    New-Item -ItemType Directory -Path $stage,$script,$release,(Join-Path $release 'archive') -Force | Out-Null
    $finish = Join-Path $script 'finish.ps1'
    Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'finish.ps1') -Destination $finish
    $keep = @('notes.txt','Other-1.0.1-Lite-x64.exe','Muse-Emotion-2.0.0-Full-x64.exe',
        'archive/Muse-Emotion-1.0.1-Lite-x64.exe','Muse-Emotion-1.0.1-Extra-x64.exe')
    $old = foreach ($edition in 'Lite','Standard','Full','Setup') { "Muse-Emotion-1.0.1-$edition-x64.exe" }
    foreach ($name in ($keep + $old)) { [IO.File]::WriteAllText((Join-Path $release $name),'old') }
    $names = @('FFmpeg-Source.zip','FFmpeg-Windows-x64.zip')
    foreach ($edition in 'Lite','Standard','Full') { $names += "Muse-Emotion-1.0.3-$edition-x64.exe" }
    foreach ($value in 'first','rebuild') {
        $checks = foreach ($name in $names) {
            $file = Join-Path $stage $name
            [IO.File]::WriteAllText($file,$value)
            (Get-FileHash -LiteralPath $file).Hash.ToLowerInvariant() + '  ' + $name
        }
        [IO.File]::WriteAllLines((Join-Path $stage 'SHA256SUMS.txt'),[string[]]$checks)
        $file = Join-Path $stage $names[-1]
        [IO.File]::WriteAllText($file,'corrupt')
        try {
            & $finish -Stage $stage -Version 1.0.3
            throw 'Corruption was not detected'
        } catch { if ($_.Exception.Message -notlike 'Invalid release artifact:*') { throw } }
        if ($value -eq 'first') {
            foreach ($name in $old) {
                if ([IO.File]::ReadAllText((Join-Path $release $name)) -ne 'old') { throw "Lost $name" }
            }
        } elseif ([IO.File]::ReadAllText((Join-Path $release $names[0])) -ne 'first') { throw 'Partial replacement' }
        [IO.File]::WriteAllText($file,$value)
        if ($value -eq 'rebuild') {
            $lock = [IO.File]::Open((Join-Path $release $names[-1]),'Open','Read','Read')
            $interrupted = $false
            try {
                try { & $finish -Stage $stage -Version 1.0.3 | Out-Null }
                catch { $interrupted = $true }
            } finally { $lock.Dispose() }
            if (!$interrupted) { throw 'A locked destination must interrupt the exchange' }
            foreach ($name in $names) {
                if ([IO.File]::ReadAllText((Join-Path $release $name)) -ne 'first') { throw "Partial replacement: $name" }
                if ([IO.File]::ReadAllText((Join-Path $stage $name)) -ne 'rebuild') { throw "Lost staged file: $name" }
            }
        }
        & $finish -Stage $stage -Version 1.0.3 | Out-Null
        foreach ($name in $old) { if (Test-Path -LiteralPath (Join-Path $release $name)) { throw "Not cleaned: $name" } }
        foreach ($name in $keep) { if ([IO.File]::ReadAllText((Join-Path $release $name)) -ne 'old') { throw "Changed $name" } }
        foreach ($name in $names) { if ([IO.File]::ReadAllText((Join-Path $release $name)) -ne $value) { throw "Missing $name" } }
    }
    'Verified staged replacement, bad manifest protection, same-version rebuild and scoped cleanup'
} finally {
    $absolute = (Resolve-Path -LiteralPath $fixture).Path
    if ($absolute -ne $fixture -or (Split-Path $absolute -Leaf) -notlike 'muse-finish-*') { throw 'Invalid temporary folder' }
    Remove-Item -LiteralPath $absolute -Recurse -Force
}
