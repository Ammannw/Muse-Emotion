"""Build the GPL source/binary pair and feed the installer from the same verified inputs."""
from hashlib import sha256
from pathlib import Path
from subprocess import run
from tarfile import open as open_tar
from zipfile import ZipFile, ZIP_DEFLATED

DESKTOP = Path(__file__).resolve().parents[1]
SPEC = DESKTOP / "media"
STORE = DESKTOP / "build/media-10"
RELEASE = DESKTOP / "installer" / ".cache" / "next"
BASE = "https://github.com/Ammannw/Muse-Emotion/releases/download/v1.0.0/"
SOURCE = "FFmpeg-Source.zip"
BINARY = "FFmpeg-Windows-x64.zip"


def verified(listing, archive):
    checks = (SPEC / listing).read_text().splitlines()
    files = {}
    for line in checks:
        digest, name = line.split("  ")
        path = STORE / name
        if not path.exists():
            # The source distribution and the tool pair are pinned independently of the Windows edition.
            package = STORE / archive
            if not package.exists():
                partial = package.with_suffix(".partial")
                run(["curl.exe", "-fLsS", "--retry", "2", "--proto", "=https",
                     "-o", str(partial), BASE + archive], check=True)
                partial.replace(package)
            with ZipFile(package) as zipfile:
                value = zipfile.read(name)
                if sha256(value).hexdigest() != digest:
                    raise ValueError(f"Invalid release member {name}")
                path.parent.mkdir(exist_ok=True)
                path.write_bytes(value)
        if sha256(path.read_bytes()).hexdigest() != digest:
            raise ValueError(f"Unexpected media input {name}")
        files[name] = path
    return files


def distribution():
    STORE.mkdir(parents=True, exist_ok=True)
    sources = verified("SOURCES.sha256", SOURCE)
    binaries = verified("BINARIES.sha256", BINARY)
    notices = {"licenses/LLVM.txt": SPEC / "LLVM.txt", "README.md": SPEC / "README.md"}
    for name, (archive, item) in {
        "GPLv3": ("ffmpeg-9.0.2.tar.xz", "COPYING.GPLv3"),
        "FFmpeg": ("ffmpeg-9.0.2.tar.xz", "LICENSE.md"),
        "x264": ("x264.tar.gz", "COPYING"),
        "FreeType": ("freetype.tar.gz", "docs/FTL.TXT"),
        "HarfBuzz": ("harfbuzz.tar.gz", "COPYING"),
        "zlib": ("zlib.tar.gz", "LICENSE"),
    }.items():
        with open_tar(sources[archive]) as tar:
            entry = next(f for f in tar if f.name.partition("/")[2] == item and f.isfile())
            out = STORE / (name + ".txt")
            out.write_bytes(tar.extractfile(entry).read())
            notices["licenses/" + out.name] = out
    for package, inputs in [(SOURCE, {**sources, "SOURCES.sha256": SPEC / "SOURCES.sha256",
                                      "build-linux.sh": SPEC / "build-linux.sh"}), (BINARY, binaries)]:
        with ZipFile(RELEASE / package, "w", compression=ZIP_DEFLATED) as output:
            for name, path in {**inputs, **notices, "BINARIES.sha256": SPEC / "BINARIES.sha256"}.items():
                output.write(path, name)
    return {"runtime/media/" + name.removeprefix("bin/"): path
            for name, path in {**binaries, **notices}.items()}
