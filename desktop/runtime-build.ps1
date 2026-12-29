# Build on Windows x64 with the Studio source tree and its prepared Python venv.
# Only the build needs those inputs. -VerifyOnly exercises an existing runtime.
param(
    [string]$StudioDir = $env:MUSE_STUDIO_DIR,
    [string]$NodeExe,
    [string]$FFmpegExe,
    [switch]$VerifyOnly
)
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$runtime = Join-Path $root 'runtime'
$licenses = Join-Path $runtime 'licenses'
$node = Join-Path $runtime 'node.exe'

if (-not $VerifyOnly) {
    if ([string]::IsNullOrWhiteSpace($StudioDir)) {
        throw 'Specify the Muse Studio source directory with -StudioDir or MUSE_STUDIO_DIR.'
    }
    $StudioDir = (Resolve-Path -LiteralPath $StudioDir).ProviderPath
    $bridge = Join-Path $StudioDir 'apps/server/python'
    $config = Get-Content -LiteralPath (Join-Path $bridge '.venv/pyvenv.cfg') -Encoding UTF8
    if (-not $NodeExe) { $NodeExe = Get-Command node.exe -CommandType Application | Select-Object -First 1 -ExpandProperty Source }
    if (-not $FFmpegExe) { $FFmpegExe = Get-Command ffmpeg.exe -CommandType Application | Select-Object -First 1 -ExpandProperty Source }
    $version = & $NodeExe -p 'process.version'
    if ($LASTEXITCODE -ne 0 -or $version -notmatch '^v\d+\.\d+\.\d+$') { throw "Invalid Node.js at $NodeExe" }
    $bin = Split-Path -Parent $FFmpegExe
    $ffmpeg = Split-Path -Parent $bin
    $pythonHome = @(($config -match '^home\s*=') -replace '^home\s*=\s*','')
    if ($pythonHome.Count -ne 1) { throw 'Expected one Python home in pyvenv.cfg' }
    $builder = Join-Path $pythonHome[0] 'python.exe'
    New-Item -ItemType Directory -Force -Path $licenses | Out-Null
    Copy-Item -LiteralPath $NodeExe -Destination $node -Force
    Copy-Item -LiteralPath $FFmpegExe -Destination (Join-Path $runtime 'ffmpeg.exe') -Force
    Copy-Item -LiteralPath (Join-Path $bin 'ffprobe.exe') -Destination $runtime -Force
    Copy-Item -LiteralPath (Join-Path $ffmpeg 'LICENSE') -Destination (Join-Path $licenses 'FFmpeg.txt') -Force
    Copy-Item -LiteralPath (Join-Path $ffmpeg 'README.txt') -Destination (Join-Path $licenses 'FFmpeg-build-and-source.txt') -Force
    Copy-Item -LiteralPath (Join-Path $StudioDir 'LICENSE') -Destination (Join-Path $licenses 'Muse-Studio.txt') -Force
    $notice = Join-Path $licenses "Node-$version.txt"
    if (-not (Test-Path -LiteralPath $notice)) {
        $url = "https://raw.githubusercontent.com/nodejs/node/$version/LICENSE"
        Invoke-WebRequest -Uri $url -UseBasicParsing -MaximumRedirection 0 -OutFile $notice
    }
    if (-not (Select-String -LiteralPath $notice -SimpleMatch 'Copyright Node.js contributors' -Quiet)) {
        throw "Invalid Node.js license at $notice"
    }

    # Use the wheel records and active dependency markers, never the full venv or Studio data.
    @'
import base64, hashlib, importlib.metadata, shutil, sys, tempfile
from pathlib import Path

bridge, runtime = (Path(arg).resolve(strict=True) for arg in sys.argv[1:])
base = Path(sys.base_prefix)
site = bridge / ".venv/Lib/site-packages"
sys.path.insert(0, str(site))
from pip._vendor.packaging.requirements import Requirement

def install_dependencies(target):
    queue = [Requirement(line) for raw in (bridge / "requirements.txt").read_text().splitlines()
             if (line := raw.partition("#")[0].strip())]
    included = {}
    while queue:
        req = queue.pop()
        if req.marker and not req.marker.evaluate():
            continue
        dist = importlib.metadata.distribution(req.name)
        if not req.specifier.contains(dist.version):
            raise RuntimeError(f"Studio requires {req}, found {dist.version}")
        if dist.name in included:
            continue
        notices = []
        for record in dist.files:
            # Console launchers reference the original interpreter. The bridge imports modules.
            if record.parts[0] in ("..", "examples") or record.suffix == ".pyc":
                continue
            src = record.locate().resolve(strict=True)
            rel = src.relative_to(site)
            dst = target / rel
            if record.hash:
                with src.open("rb") as f:
                    digest = hashlib.file_digest(f, record.hash.mode).digest()
                if base64.urlsafe_b64encode(digest).rstrip(b"=").decode() != record.hash.value:
                    raise RuntimeError(f"Modified wheel file: {rel}")
            dst.parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(src, dst)
            if rel.name.upper().startswith("LICENSE"):
                notices.append(rel.as_posix())
        if not notices:
            raise RuntimeError(f"Missing license for {dist.name}")
        included[dist.name] = f"{dist.name}=={dist.version}   " + ", ".join(sorted(notices))
        queue.extend(Requirement(line) for line in dist.requires or ())
    return "\n".join(sorted(included.values())) + "\n"

version = "python" + sys.winver.replace(".", "")
output = runtime / "python"
with tempfile.TemporaryDirectory(dir=runtime) as tmp:
    stage = Path(tmp) / "python"
    stage.mkdir()
    for filename in ("python.exe", "python3.dll", version + ".dll", "vcruntime140.dll", "vcruntime140_1.dll"):
        shutil.copyfile(base / filename, stage / filename)
    shutil.copytree(base / "DLLs", stage / "DLLs",
                    ignore=shutil.ignore_patterns("*_test*", "_tkinter.*", "tcl*.dll", "tk*.dll"))
    shutil.copytree(base / "Lib", stage / "Lib", ignore=shutil.ignore_patterns(
        "site-packages", "__pycache__", "*.pyc", "ensurepip", "idlelib", "tkinter", "turtledemo", "test"))
    target = stage / "Lib/site-packages"
    packages = install_dependencies(target)
    shutil.copyfile(bridge / "muse_bridge.py", target / "muse_bridge.py")
    # Ignore the registry, user site, PYTHONHOME and PYTHONPATH, including on developer machines.
    (stage / (version + "._pth")).write_text("Lib\nDLLs\nLib/site-packages\n../../tools\n", encoding="ascii")
    if output.exists():
        if output.is_symlink() or not any(output.glob("python*._pth")):
            raise RuntimeError(f"Refusing to replace an unrelated directory: {output}")
        output.rename(Path(tmp) / "previous")
    try:
        stage.rename(output)
    except OSError:
        if (Path(tmp) / "previous").exists():
            (Path(tmp) / "previous").rename(output)
        raise
    shutil.copyfile(base / "LICENSE.txt", runtime / "licenses/Python.txt")
    (runtime / "licenses/Python-dependencies.txt").write_text(
        f"Python {sys.version.split()[0]}\nLicenses relative to runtime/python/Lib/site-packages/\n\n{packages}",
        encoding="utf-8")
'@ | & $builder -I -S -B -X utf8 - $bridge $runtime
    if ($LASTEXITCODE -ne 0) { throw "Python runtime build failed ($LASTEXITCODE)" }
}

# The smoke test runs without the Studio tree, system Python, user profile, or developer PATH.
@'
const { execFileSync, spawn } = require('node:child_process')
const { once } = require('node:events')
const { mkdtempSync, rmSync, readFileSync } = require('node:fs')
const { join, dirname } = require('node:path')
const { tmpdir } = require('node:os')
const assert = require('node:assert/strict')
const runtime = dirname(process.execPath)
const python = join(runtime, 'python/python.exe')
const tools = join(runtime, '../tools')
const cwd = mkdtempSync(join(tmpdir(), 'Muse \u72ec\u7acb '))
const env = {
  PATH:runtime, SYSTEMROOT:process.env.SYSTEMROOT, WINDIR:process.env.WINDIR,
  TMP:cwd, TEMP:cwd, USERPROFILE:cwd, APPDATA:cwd, LOCALAPPDATA:cwd,
  PYTHONHOME:join(cwd, 'no-python'), PYTHONPATH:join(cwd, 'no-packages')
}
const options = { env, cwd, windowsHide:true, timeout:30000, encoding:'utf8' }
const run = (file, ...args) => execFileSync(file, args, options)
async function check() {
  assert.equal(run(process.execPath,'-p','process.platform+"-"+process.arch').trim(), 'win32-x64')
  run(python, '-B', '-X', 'utf8', '-c', `
import pathlib, sys, struct, ssl, certifi, cffi, cryptography, google.protobuf, noise.connection
import muse_bridge, review_video
assert struct.calcsize("P") == 8 and sys.flags.isolated
root = pathlib.Path(sys.executable).parent
assert all(pathlib.Path(p).resolve().is_relative_to(root) or
           pathlib.Path(p).resolve() == root.parent.parent / "tools" for p in sys.path), sys.path
assert pathlib.Path(certifi.where()).is_file()
assert muse_bridge._gateway_module().ROUTES
`)
  const child = spawn(python, ['-B',join(tools,'session_bridge.py')], { ...options, stdio:['pipe','pipe','inherit'] })
  const closed = once(child, 'close')
  child.stdin.write('{"id":1,"method":"ping","params":{}}\n')
  const lines = require('node:readline').createInterface({ input:child.stdout })
  const reply = await Promise.race([once(lines,'line'), closed])
  child.stdin.end()
  assert.equal((await closed)[0], 0)
  const {ok, result} = JSON.parse(reply[0])
  assert.ok(ok && result.ok && result.museCliVersion && result.pythonVersion)
  console.log('Local bridge ping:', result.museCliVersion, 'Python:', result.pythonVersion)
  const video = join(cwd, 'source.mp4')
  run('ffmpeg','-v','error','-f','lavfi','-i','testsrc2=size=160x120:rate=12:duration=1','-c:v','libx264',video)
  run(python,'-B','-X','utf8',join(tools,'review_video.py'),video,join(cwd,'out'))
  const csv = readFileSync(join(cwd,'out/frames.csv'),'utf8').trim().split(/\r?\n/)
  assert.equal(csv.length,13)
  const gif = JSON.parse(run('ffprobe','-v','error','-show_streams','-of','json',join(cwd,'out/sticker-240.gif'))).streams[0]
  assert.deepEqual([gif.width,gif.height,Number(gif.nb_frames)],[240,240,12])
  console.log('Isolated media round-trip:', gif.codec_name, gif.nb_frames, 'frames')
}
check().finally(() => rmSync(cwd, {recursive:true,force:true}))
'@ | & $node -
if ($LASTEXITCODE -ne 0) { throw "Private runtime check failed ($LASTEXITCODE)" }
