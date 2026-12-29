# Muse Emotion · FFmpeg 9.0.2 for Windows x64

Standard and Full include independent FFmpeg and FFprobe command-line tools under GPL-3.0-or-later. The Lite installer does not contain them. The application communicates with these tools through files, pipes and process arguments. No FFmpeg libraries are linked into the application.

The corresponding source is **[FFmpeg-Source.zip](https://github.com/Ammannw/Muse-Emotion/releases/download/v1.0.0/FFmpeg-Source.zip)**, next to the installers and [Windows binaries](https://github.com/Ammannw/Muse-Emotion/releases/download/v1.0.0/FFmpeg-Windows-x64.zip). Both downloads are free. Redistributors should preserve this access for their own recipients. Tools are supplied without warranty. See GPLv3 and the accompanying notices in the licenses directory.

## Rebuild

Unpack FFmpeg-Source.zip to a clean Linux x86-64 directory without spaces. Install bash, tar, gzip, xz, GNU make, a native C compiler and standard headers, pkgconf, NASM 2.16+ and [LLVM-MinGW 20261215 UCRT for Ubuntu x64](https://github.com/mstorsjo/llvm-mingw/releases/download/20261215/llvm-mingw-20261215-ucrt-ubuntu-22.04-x86_64.tar.xz) (SHA-256 `7f4e94c4c3a22644d55d161c15c3c0cb4aae2373a83af87e460bb8c0af7058be`). Put the extracted toolchain's bin directory on PATH.

```bash
sha256sum -c SOURCES.sha256
PKG_CONFIG=pkgconf HOSTCC=cc JOBS=4 bash build-linux.sh
```

The output is bin/ffmpeg.exe and bin/ffprobe.exe. The release used Clang 23.1.8 and a native compiler named hostcc. BINARIES.sha256 identifies the published executables. Rebuilds may differ in object metadata and host tool names. The complete compile commands, static library choices and generated pkg-config files are in build-linux.sh. No upstream source patches. Network input is disabled. This is a workbench build, with local decoding, GIF, still-image, PCM, AAC and H.264 output.

## Unmodified source archives

- [ffmpeg-9.0.2.tar.xz](https://ffmpeg.org/releases/ffmpeg-9.0.2.tar.xz)
- [x264.tar.gz](https://codeload.github.com/mirror/x264/tar.gz/c24e06c2e184345ceb33eb20a15d1024d9fd3497)
- [freetype.tar.gz](https://codeload.github.com/freetype/freetype/tar.gz/refs/tags/VER-2-14-1)
- [harfbuzz.tar.gz](https://codeload.github.com/harfbuzz/harfbuzz/tar.gz/refs/tags/11.5.1)
- [zlib.tar.gz](https://zlib.net/fossils/zlib-1.3.1.tar.gz)

FFmpeg is copyright the FFmpeg developers. x264 is copyright the x264 authors. Portions of this software are copyright © 1996–2025 The FreeType Project (www.freetype.org). All rights reserved. HarfBuzz, zlib and the LLVM runtime retain their respective notices.
