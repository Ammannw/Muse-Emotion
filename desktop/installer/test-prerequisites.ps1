# Verify actual embedded payloads and exercise OS branches with injected runtime state.
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent (Split-Path -Parent $PSScriptRoot)
$version = (Get-Content -LiteralPath (Join-Path $root 'package.json') -Raw -Encoding utf8 | ConvertFrom-Json).version
$prefix = Join-Path $root "release/Muse-Emotion-$version"
$flags = [Reflection.BindingFlags]'Static,NonPublic'
$present = [Func[bool]] { return $script:ready }
$ask = [Func[string,bool]] { param($text) $script:asks++; return $script:accepted }
$install = [Func[int]] { $script:count++; $script:ready=$script:result -eq 0; return $script:result }
foreach ($edition in 'Lite','Standard','Full') {
    $file = "$prefix-$edition-x64.exe"
    $binary = [Reflection.Assembly]::LoadFile($file)
    $type = $binary.GetType('Prerequisites',$true)
    $framework = $type.GetMethod('SupportedFramework',$flags)
    $ensure = $type.GetMethod('Ensure',$flags)
    foreach ($level in @(0,461808,528039,528040,533320)) {
        if ($framework.Invoke($null,@($level)) -ne ($level -ge 528040)) { throw "Unexpected framework decision $level" }
    }
    if ($framework.Invoke($null,[object[]]@(,$null))) { throw 'Missing .NET was accepted' }
    $offline = $edition -eq 'Full'
    if ($offline) {
        $payloads = @{'Standard.exe'="$prefix-Standard-x64.exe";
            'WebView2.exe'="$root/desktop/build/offline-10/MicrosoftEdgeWebView2RuntimeInstallerX64.exe";
            'Framework.exe'="$root/desktop/build/offline-10/NDP48-x86-x64-AllOS-ENU.exe"}
    } else { $payloads = @{'WebView2.exe'="$root/desktop/build/MicrosoftEdgeWebview2Setup.exe"} }
    foreach ($component in $payloads.Keys) {
        $inputStream = $binary.GetManifestResourceStream($component)
        try { $hash = (Get-FileHash -InputStream $inputStream).Hash } finally { $inputStream.Dispose() }
        $path = $payloads[$component]
        if ($hash -ne (Get-FileHash -LiteralPath $path).Hash) { throw "Wrong resource: $component" }
        if ($component -ne 'Standard.exe' -and (Get-AuthenticodeSignature -LiteralPath $path).Status -ne 'Valid') { throw "Bad signature: $component" }
    }
    $components = if ($offline) { @('.NET Framework 4.8','WebView2') } else { @('WebView2') }
    foreach ($component in $components) {
        foreach ($case in 'installed','declined','unavailable','success','restart') {
            $script:ready=$case -eq 'installed'
            $script:accepted=$case -ne 'declined'
            $script:result = switch ($case) { 'restart' {3010} 'unavailable' {1} default {0} }
            $script:count=0
            $script:asks=0
            $ok=$false
            $failed=$false
            try { $ok=$ensure.Invoke($null,@($component,$offline,$present,$ask,$install)) }
            catch {
                $failed=$true
                $reason=$_.Exception.GetBaseException().Message
                if ($case -eq 'restart' -and $reason -notmatch '重启') { throw }
                if ($case -eq 'unavailable' -and ($reason -notmatch '返回码 1' -or ($reason -match '网络') -eq $offline)) { throw }
            }
            if ($failed -ne ($case -in 'restart','unavailable') -or $ok -ne ($case -in 'installed','success') -or
                $script:asks -ne [int]($case -ne 'installed') -or $script:count -ne [int]($case -in 'unavailable','success','restart')) {
                throw "Unexpected $component decision $case"
            }
        }
    }
    Write-Output "$edition payloads checked; simulated missing OS components, refusal, failure, success, restart"
}
