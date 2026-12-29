#!/usr/bin/env bash
# Windows x64 cross build. Run with bash in a clean directory beside SOURCES.sha256.
set -euo pipefail
cd "$(dirname "$0")"
export LC_ALL=C SOURCE_DATE_EPOCH=1767225600
sha256sum -c SOURCES.sha256
build="$PWD/work"
prefix="$build/prefix"
jobs="${JOBS:-4}"
cross=x86_64-w64-mingw32
cc=$cross-clang
ar=$cross-ar
export PKG_CONFIG_LIBDIR="$prefix/lib/pkgconfig"
mkdir -p "$prefix"/{include,lib/pkgconfig} bin
unpack(){
    mkdir -p "$build/$1"
    tar -xf "$2" --strip-components=1 -C "$build/$1"
}
pc(){
    printf 'Name: %s\nDescription: %s static\nVersion: %s\nLibs: -L%s/lib %s\nCflags: -I%s/include\n' \
        "$1" "$1" "$2" "$prefix" "$3" "$prefix" > "$prefix/lib/pkgconfig/$1.pc"
}
flags=(-O2 -ffile-prefix-map="$build"=. -ffunction-sections -fdata-sections)
if [[ ! -e "$prefix/lib/libz.a" ]]; then
    unpack zlib zlib.tar.gz
    (cd "$build/zlib"
     "$cc" "${flags[@]}" -c adler32.c compress.c crc32.c deflate.c gzclose.c gzlib.c gzread.c gzwrite.c \
          inflate.c infback.c inftrees.c inffast.c trees.c uncompr.c zutil.c
     "$ar" rcs "$prefix/lib/libz.a" ./*.o
     cp zconf.h zlib.h "$prefix/include/")
fi
pc zlib 1.3.1 '-lz'
if [[ ! -e "$prefix/lib/libfreetype.a" ]]; then
    unpack freetype freetype.tar.gz
    (cd "$build/freetype"
     for unit in base/{ftbase,ftsystem,ftinit,ftdebug,ftbbox,ftglyph,ftbitmap,ftmm,ftbdf,ftcid,ftfstype,ftgasp,ftgxval,ftotval,ftpatent,ftpfr,ftstroke,ftsynth,fttype1,ftwinfnt} \
         autofit/autofit bdf/bdf cff/cff cid/type1cid gzip/ftgzip lzw/ftlzw pcf/pcf pfr/pfr psaux/psaux \
         pshinter/pshinter psnames/psnames raster/raster sdf/sdf sfnt/sfnt smooth/smooth svg/svg \
         truetype/truetype type1/type1 type42/type42 winfonts/winfnt; do
         "$cc" "${flags[@]}" -Iinclude -I"$prefix/include" -DFT2_BUILD_LIBRARY -DFT_CONFIG_OPTION_SYSTEM_ZLIB -c "src/$unit.c" -o "${unit##*/}.o"
     done
     cp -R include/freetype include/ft2build.h "$prefix/include/"
     "$ar" rcs "$prefix/lib/libfreetype.a" ./*.o)
fi
pc freetype2 26.4.20 '-lfreetype -lz'
if [[ ! -e "$prefix/lib/libharfbuzz.a" ]]; then
    unpack harfbuzz harfbuzz.tar.gz
    (cd "$build/harfbuzz"
     "$cross-clang++" "${flags[@]}" -O1 -std=c++17 -DHAVE_FREETYPE=1 -DHB_NO_GRAPHITE2=1 \
         -I"$prefix/include" -Isrc -c src/harfbuzz.cc -o hb.o
     cp src/hb*.h "$prefix/include/"
     "$ar" rcs "$prefix/lib/libharfbuzz.a" hb.o)
fi
pc harfbuzz 11.5.1 '-lharfbuzz -lfreetype -lz -lc++ -lunwind'
if [[ ! -e "$prefix/lib/libx264.a" ]]; then
    unpack x264 x264.tar.gz
    (cd "$build/x264"
     ./configure --prefix="$prefix" --cross-prefix="$cross-" --host="$cross" --enable-static \
       --disable-opencl --disable-cli --disable-avs --disable-swscale --disable-lavf
     make -j"$jobs"
     make install)
fi
if [[ ! -e "$build/ffmpeg/ffbuild/config.mak" ]]; then
    unpack ffmpeg ffmpeg-9.0.2.tar.xz
    (cd "$build/ffmpeg"
     ./configure --prefix=/ffmpeg --enable-cross-compile --arch=x86_64 --target-os=mingw32 \
       --cross-prefix="$cross-" --cc="$cc" --cxx="$cross-clang++" --host-cc="${HOSTCC:-cc}" \
       --pkg-config="${PKG_CONFIG:-pkg-config}" --pkg-config-flags=--static \
       --disable-autodetect --disable-shared --enable-static --enable-gpl --enable-version3 \
       --disable-ffplay --disable-doc --disable-debug --disable-network --disable-devices --enable-indev=lavfi \
       --enable-libx264 --enable-libfreetype --enable-libharfbuzz --enable-zlib \
       --extra-ldflags="-static -Wl,--gc-sections" --extra-cflags="-ffunction-sections -fdata-sections" \
       --disable-encoders --enable-encoder=libx264,libx264rgb,rawvideo,wrapped_avframe,gif,png,apng,bmp,mjpeg,ppm,pam,pgm,aac,flac,pcm_s16le,pcm_s24le,pcm_f32le)
fi
make -C "$build/ffmpeg" -j"$jobs" ffmpeg.exe ffprobe.exe
cp "$build"/ffmpeg/{ffmpeg,ffprobe}.exe bin/
"$cross-strip" bin/*.exe
sha256sum bin/*.exe
