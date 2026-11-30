$ErrorActionPreference = "Stop"

$ProjectRoot = Split-Path -Parent $PSScriptRoot
$NativeDir = Join-Path $ProjectRoot "native"
$FrameworkDir = "C:\Windows\Microsoft.NET\Framework64\v4.0.30319"
$WpfDir = Join-Path $FrameworkDir "WPF"
$CscPath = Join-Path $FrameworkDir "csc.exe"

if (-not (Test-Path -LiteralPath $CscPath)) {
    Write-Error "C# compiler not found at: $CscPath"
    exit 1
}

$WinHelperSrc = Join-Path $NativeDir "WinHelper.cs"
$WinHelperOut = Join-Path $NativeDir "win_helper.exe"
$TriggerSrc = Join-Path $NativeDir "FeedNaiwaTrigger.cs"
$TriggerOut = Join-Path $NativeDir "feed_naiwa_trigger.exe"

if (-not (Test-Path -LiteralPath $WinHelperSrc)) {
    Write-Error "Source file not found: $WinHelperSrc"
    exit 1
}
if (-not (Test-Path -LiteralPath $TriggerSrc)) {
    Write-Error "Source file not found: $TriggerSrc"
    exit 1
}

Write-Host "[build_native] Compiling win_helper.exe (x64)..."
$winHelperArgs = @(
    "/nologo",
    "/target:exe",
    "/platform:x64",
    "/optimize+",
    "/utf8output",
    "/codepage:65001",
    "/out:$WinHelperOut",
    "/r:$FrameworkDir\System.Drawing.dll",
    "/r:$FrameworkDir\System.Core.dll",
    "/r:$WpfDir\UIAutomationClient.dll",
    "/r:$WpfDir\UIAutomationTypes.dll",
    "/r:$WpfDir\WindowsBase.dll",
    $WinHelperSrc
)

& $CscPath @winHelperArgs
if ($LASTEXITCODE -ne 0) {
    Write-Error "Failed to compile WinHelper.cs (exit code $LASTEXITCODE)"
    exit $LASTEXITCODE
}

Write-Host "[build_native] Compiling feed_naiwa_trigger.exe (x64 winexe)..."
$triggerArgs = @(
    "/nologo",
    "/target:winexe",
    "/platform:x64",
    "/optimize+",
    "/utf8output",
    "/codepage:65001",
    "/out:$TriggerOut",
    "/r:$FrameworkDir\System.Core.dll",
    $TriggerSrc
)

& $CscPath @triggerArgs
if ($LASTEXITCODE -ne 0) {
    Write-Error "Failed to compile FeedNaiwaTrigger.cs (exit code $LASTEXITCODE)"
    exit $LASTEXITCODE
}

$whInfo = Get-Item -LiteralPath $WinHelperOut
$trInfo = Get-Item -LiteralPath $TriggerOut
Write-Host ("[build_native] OK: win_helper.exe ({0} bytes), feed_naiwa_trigger.exe ({1} bytes)" -f $whInfo.Length, $trInfo.Length)
exit 0
