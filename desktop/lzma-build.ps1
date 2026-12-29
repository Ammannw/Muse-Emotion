# Pinned public-domain LZMA SDK. Only the small decoder ships with the app installer.
$ErrorActionPreference = 'Stop'
$build = Join-Path $PSScriptRoot 'build'
$target = Join-Path $build 'lzma'
$archive = Join-Path $build 'lzma2606.7z'
$url = 'https://github.com/ip7z/7zip/releases/download/26.06/lzma2606.7z'
$hash = '1D9DA340870B12712E9068BE178A4436FBAD785486B62AED6E2AA88EA1E3BB65'
New-Item -ItemType Directory -Force -Path $target | Out-Null
if (-not (Test-Path -LiteralPath $archive)) {
    curl.exe --disable --fail --silent --show-error --location --output "$archive.part" $url
    if ($LASTEXITCODE -ne 0 -or (Get-FileHash -LiteralPath "$archive.part").Hash -ne $hash) { throw "Invalid LZMA SDK download: $url" }
    Move-Item -LiteralPath "$archive.part" -Destination $archive
}
if ((Get-FileHash -LiteralPath $archive).Hash -ne $hash) { throw "LZMA SDK checksum mismatch" }
tar.exe -xf $archive -C $target bin/x64/7zr.exe bin/x64/7zdec.exe DOC/lzma-sdk.txt
if ($LASTEXITCODE) { throw 'Cannot unpack LZMA SDK. A build host with 7z support in tar is required.' }
