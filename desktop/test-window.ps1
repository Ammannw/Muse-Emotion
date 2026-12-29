# Production backend with a missing Studio directory and an isolated WebView2 profile.
$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot -Parent
$window = Join-Path $root 'Muse Emotion.exe'
$listener = [Net.Sockets.TcpListener]::new([Net.IPAddress]::Loopback, 0)
$listener.Start()
try { $port = $listener.LocalEndpoint.Port } finally { $listener.Stop() }
$start = [Diagnostics.ProcessStartInfo]::new($window, '--smoke')
$start.WorkingDirectory = [IO.Path]::GetTempPath()
$start.EnvironmentVariables['MUSE_VIDEO_PORT'] = "$port"
$start.UseShellExecute = $false
$start.CreateNoWindow = $true
$start.WindowStyle = [Diagnostics.ProcessWindowStyle]::Hidden
$started = [DateTime]::UtcNow
$proc = [Diagnostics.Process]::Start($start)
try {
    $client = [Net.Http.HttpClient]::new([Net.Http.HttpClientHandler]@{UseProxy=$false})
    $client.Timeout = [TimeSpan]::FromSeconds(2)
    try {
        while (!$proc.WaitForExit(100) -and ([DateTime]::UtcNow - $started).TotalSeconds -lt 12) {
            if ([Net.NetworkInformation.IPGlobalProperties]::GetIPGlobalProperties().GetActiveTcpListeners().Port -contains $port) {
                $id = $client.GetStringAsync("http://127.0.0.1:$port/api/identity").GetAwaiter().GetResult() | ConvertFrom-Json
                if ($id.app -ne 'muse-video') { throw 'Unexpected application.' }
                Write-Output "Backend responded after $([int]([DateTime]::UtcNow - $started).TotalMilliseconds) ms"
                break
            }
        }
    } finally { $client.Dispose() }
    if (-not $proc.WaitForExit(35000)) { throw 'WebView2 smoke did not return in time.' }
    if ($proc.ExitCode -ne 0) {
        $report = Join-Path $PSScriptRoot 'runtime/smoke-error.txt'
        if ([IO.File]::GetLastWriteTimeUtc($report) -lt $started) { throw "Window exited with code $($proc.ExitCode)." }
        throw (Get-Content -LiteralPath $report -Raw -Encoding utf8)
    }
    $png = Get-Item -LiteralPath (Join-Path $PSScriptRoot 'runtime/smoke.png')
    if ($png.LastWriteTimeUtc -lt $started -or $png.Length -eq 0) { throw 'No new preview.' }
    $listeners = [Net.NetworkInformation.IPGlobalProperties]::GetIPGlobalProperties().GetActiveTcpListeners()
    if ($listeners.Port -contains $port) { throw 'Backend port is still listening.' }
    Write-Output "Window closed and backend port released. Screenshot: $($png.FullName)"
} finally { $proc.Dispose() }
