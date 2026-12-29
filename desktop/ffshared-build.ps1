# Match the Gyan full build in runtime/ while sharing its libraries in the installer.
$ErrorActionPreference = 'Stop'
$target = Join-Path $PSScriptRoot 'build/ffshared'
$folder = 'ffmpeg-9.0.2-full_build-shared'
$archive = Join-Path $target "$folder.7z"
$url = "https://www.gyan.dev/ffmpeg/builds/packages/$folder.7z"
# Published at https://www.gyan.dev/ffmpeg/builds/packages/ffmpeg-9.0.2-full_build-shared.7z.sha256
$hash = '4d2060a8b34a940aa47d785142055bb92a63053781e55f2ace4546edd519a8f5'
New-Item -ItemType Directory -Force -Path $target | Out-Null
if (-not (Test-Path -LiteralPath $archive)) {
    curl.exe --disable --fail --silent --show-error --location --output "$archive.part" $url
    if ($LASTEXITCODE -ne 0) { throw "Download failed: $url" }
    if ((Get-FileHash -LiteralPath "$archive.part").Hash -ne $hash) { throw "Invalid download: $archive.part" }
    Move-Item -LiteralPath "$archive.part" -Destination $archive
}
if ((Get-FileHash -LiteralPath $archive).Hash -ne $hash) { throw "Invalid FFmpeg archive: $archive" }

# Extract only the two tools used by Muse Video, their DLLs and the build notices.
$members = @("$folder/bin/ffmpeg.exe", "$folder/bin/ffprobe.exe", "$folder/bin/*.dll")
$expected = tar.exe -tf $archive @members
if ($LASTEXITCODE -ne 0) { throw "Cannot list $archive" }
tar.exe -xf $archive -C $target --strip-components 1 "$folder/LICENSE" "$folder/README.txt" @members
if ($LASTEXITCODE -ne 0) { throw "Cannot extract $archive" }
$files = Get-ChildItem -LiteralPath (Join-Path $target 'bin') -Force
if (Compare-Object ($expected -replace '^.+/bin/', '') $files.Name) {
    throw "Unexpected files in $target/bin. Check the build directory before packaging."
}
