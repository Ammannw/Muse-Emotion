# Only compiled program files. Never copy the original data or login profiles.
param([string]$Source = $env:MUSE_STUDIO_DIR, [string]$Destination)
$ErrorActionPreference = 'Stop'
if ([string]::IsNullOrWhiteSpace($Source)) {
    throw 'Specify the Muse Studio source directory with -Source or MUSE_STUDIO_DIR.'
}
$Source = (Resolve-Path -LiteralPath $Source).ProviderPath
if (-not (Test-Path -LiteralPath (Join-Path $Source 'apps/server/dist/core/fleet.js') -PathType Leaf)) {
    throw 'Build the Muse Studio server before running studio-build.ps1.'
}
$root = Split-Path $PSScriptRoot -Parent
$dest = if ($Destination) { [IO.Path]::GetFullPath($Destination) } else { Join-Path $root 'runtime/studio' }

# Use the exact installed dependency consumed by @muse/shared, independent of the package manager's layout.
$shared = Join-Path $Source 'packages/shared/package.json'
$zod = node --input-type=module -e "import {createRequire} from 'node:module';import {dirname} from 'node:path';console.log(dirname(createRequire(process.argv[1]).resolve('zod/package.json')))" $shared
if ($LASTEXITCODE -or !$zod) { throw 'Install the dependencies of @muse/shared before building Studio.' }

# Embedded Python uses ._pth and ignores PYTHONDONTWRITEBYTECODE during interpreter startup.
# Only adapt one known child launch in the packaged copy. Fail before copying if the contract has changed.
$bridgePath = 'apps/server/dist/drivers/muse/bridge.js'
$code = [IO.File]::ReadAllText((Join-Path $Source $bridgePath))
$candidates = [regex]::Matches($code, '\bspawn\s*\(\s*this\.pythonBin\s*,')
$prefix = 'spawn(this.pythonBin, ['
if ($candidates.Count -ne 1 -or !$code.Substring($candidates[0].Index).StartsWith($prefix + 'this.scriptPath], {')) {
    throw 'Expected exactly one known Studio Python launch. Review the bridge for this version.'
}
$adapted = $code.Insert($candidates[0].Index + $prefix.Length, "'-B', ")
function Copy-Component([string]$From,[string]$To) {
    $folder = Join-Path $dest $To
    New-Item -ItemType Directory -Path $folder -Force | Out-Null
    Copy-Item -Path (Join-Path $From '*') -Destination $folder -Recurse -Force
}
foreach ($module in 'core','db','drivers','vault') {
    Copy-Component "$Source/apps/server/dist/$module" "apps/server/dist/$module"
}
[IO.File]::WriteAllText((Join-Path $dest $bridgePath), $adapted)
Copy-Item "$Source/LICENSE" "$dest/LICENSE"
Set-Content "$dest/package.json" '{"name":"muse-video-studio-runtime","private":true,"type":"module"}' -Encoding utf8
Copy-Component "$Source/packages/shared/dist" 'node_modules/@muse/shared/dist'
Copy-Item "$Source/packages/shared/package.json" "$dest/node_modules/@muse/shared/package.json"
Copy-Component $zod 'node_modules/zod'
Copy-Component "$root/node_modules/playwright-core" 'node_modules/playwright-core'
Push-Location -LiteralPath $root
try {
    node --disable-warning=ExperimentalWarning --input-type=module -e "import {verifyStudio} from './server/studio-adapter.mjs';verifyStudio(process.argv[1])" $dest
    if ($LASTEXITCODE) { throw 'Independent Studio program files incomplete.' }
} finally { Pop-Location }
