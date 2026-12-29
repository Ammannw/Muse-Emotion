"""Assemble only the application payload and the private, rebuildable runtime."""

import hashlib
import posixpath
import re
import shutil
import subprocess
import sys
import tempfile
import zipfile
from pathlib import Path
from urllib.parse import unquote, urlsplit

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))  # Embedded Windows Python omits the script directory.
from media import distribution
ROOT = HERE.parent.parent
CACHE = HERE / ".cache"
SDK = HERE.parent / "build/lzma"


def tree(folder):
    for path in sorted((ROOT / folder).rglob("*")):
        if path.is_symlink() or path.is_junction():
            raise ValueError(f"Linked payload entry: {path}")
        if any(n in {"__pycache__", ".cache"} for n in path.parts) or path.suffix == ".pyc":
            continue
        if path.is_file():
            yield path


def solid(name, sources, switches):
    """Cache solid archives separately so changing the UI does not recompress the engines."""
    archive = CACHE / (name + ".7z")
    index = CACHE / (name + ".index")
    stamp = CACHE / (name + ".compression")
    compressor = SDK / "bin/x64/7zr.exe"
    options = ["-t7z", "-mx=9", "-ms=on", "-mmt=2", "-mtm=off", *switches]
    config = hashlib.sha256(compressor.read_bytes()).hexdigest() + " " + " ".join(options)
    rows = []
    for local, source in sorted(sources.items()):
        if source.is_symlink() or not source.resolve(strict=True).is_relative_to(ROOT):
            raise ValueError(f"Nonlocal component: {source}")
        with source.open("rb") as stream:
            rows.append(f"{hashlib.file_digest(stream, 'sha256').hexdigest()}  {local}\n")
    listing = "".join(rows)
    if (archive.is_file() and index.is_file() and stamp.is_file()
            and index.read_text(encoding="utf-8") == listing and stamp.read_text() == config):
        print(f"Using cached {name}: {len(rows)} files")
        return
    with tempfile.TemporaryDirectory(dir=CACHE) as stage:
        for local, src in sources.items():
            target = Path(stage) / local
            target.parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(src, target)
        payload = Path(stage) / "package.7z"
        subprocess.run([compressor, "a", *options, payload, "runtime"], cwd=stage, check=True)
        subprocess.run([SDK / "bin/x64/7zdec.exe", "t", payload], check=True, stdout=subprocess.DEVNULL)
        payload.replace(archive)
    index.write_text(listing, encoding="utf-8", newline="\n")
    stamp.write_text(config)


def runtime():
    components = [ROOT / "runtime/node.exe", *tree("runtime/python"),
                  *tree("runtime/studio"), *tree("runtime/licenses")]
    core = {p.relative_to(ROOT).as_posix(): p for p in components
            if not (p.parent == ROOT / "runtime/licenses" and p.name.startswith("FFmpeg"))}
    core["runtime/media-unpack.exe"] = SDK / "bin/x64/7zdec.exe"
    core["runtime/licenses/LZMA-SDK.txt"] = SDK / "DOC/lzma-sdk.txt"
    solid("core", core, ["-md=128m", "-mfb=128"])


def archive(name, files, replacements=None):
    payload = CACHE / f"{name}.zip"
    index = CACHE / f"{name}.index"
    replacements = replacements or {}
    entries = {}
    for path in files:
        local = path.relative_to(ROOT).as_posix()
        if path.is_symlink() or not path.resolve(strict=True).is_relative_to(ROOT):
            raise ValueError(f"Payload must be local: {local}")
        if local in replacements:
            entries[local] = hashlib.sha256(replacements[local]).hexdigest()
        else:
            with path.open("rb") as stream:
                entries[local] = hashlib.file_digest(stream, "sha256").hexdigest()
    listing = "".join(f"{digest}  {local}\n" for local, digest in entries.items())
    if payload.exists() and index.exists() and index.read_text(encoding="utf-8") == listing:
        print(f"Using cached {name}: {len(entries)} files")
        return
    staging = payload.with_suffix(".tmp")
    with zipfile.ZipFile(staging, "w", compression=zipfile.ZIP_DEFLATED) as output:
        for local in entries:
            if local in replacements:
                output.writestr(local, replacements[local])
            else:
                output.write(ROOT / local, local)
    staging.replace(payload)
    index.write_text(listing, encoding="utf-8", newline="\n")
    print(f"Created {name}: {len(entries)} files")


def application():
    files = [
        ROOT / "LICENSE", ROOT / "THIRD_PARTY_NOTICES.md", ROOT / "desktop/media/README.md",
        ROOT / "Muse Emotion.exe", ROOT / "package.json", ROOT / "agent.cmd", ROOT / "创作规范.md",
        ROOT / "desktop/installed.md", ROOT / "desktop/WebView2-LICENSE.txt", ROOT / "desktop/WebView2-NOTICE.txt",
        ROOT / "tools/muse_job.mjs", ROOT / "tools/workbench.mjs", ROOT / "tools/review_video.py",
        ROOT / "tools/session_bridge.py", ROOT / "tools/video_stream.py", ROOT / "tools/quota_read.py", *sorted((ROOT / "server").rglob("*.mjs")),
        *tree("web"), *tree("handbook"),
        # App dependencies only. Exclude development tools, benchmarks and test fixtures.
        *(file for name in ("busboy", "streamsearch") for file in (
            ROOT / "node_modules" / name / "package.json",
            ROOT / "node_modules" / name / "LICENSE",
            *tree("node_modules/" + name + "/lib")
        )),
    ]
    # Only link to resources that will be available on the new computer.
    names = {path.relative_to(ROOT).as_posix() for path in files}
    replacements = {"server/legacy.mjs": b"export const legacyGroups = []\nexport const characters = []\n"}
    for name in ("创作规范.md", "handbook/README.md"):
        def bundled_link(match):
            target = urlsplit(match[2])
            if target.scheme or target.netloc or not target.path:
                return match[0]
            local = posixpath.normpath(posixpath.join(posixpath.dirname(name), unquote(target.path)))
            return match[0] if local in names else match[1]

        source = "desktop/standards.md" if name == "创作规范.md" else name
        text = (ROOT / source).read_text(encoding="utf-8")
        replacements[name] = re.sub(r"\[([^\]\n]+)\]\(([^)\n]+)\)", bundled_link, text).encode("utf-8")
    return files, replacements


if __name__ == "__main__":
    CACHE.mkdir(exist_ok=True)
    for component in ("node.exe", "python/python.exe",
                      "studio/package.json", "licenses/Python-dependencies.txt"):
        if not (ROOT / "runtime" / component).is_file():
            raise FileNotFoundError(f"Missing runtime component: {component}")
    runtime()
    if "--runtime-only" not in sys.argv:
        solid("media", distribution(), ["-md=64m", "-mfb=128"])
        archive("application", *application())
