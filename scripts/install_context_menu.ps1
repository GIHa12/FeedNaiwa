$ErrorActionPreference = "Stop"

$ProjectRoot = Split-Path -Parent $PSScriptRoot
$TriggerExe = Join-Path $ProjectRoot "native\feed_naiwa_trigger.exe"
$IconPath = Join-Path $ProjectRoot "assets\icon.ico"

if (-not (Test-Path -LiteralPath $TriggerExe)) {
    Write-Error "Missing native trigger executable: $TriggerExe. Run scripts\build_native.ps1 first."
    exit 1
}

# Exact Unicode string for "投喂给奶蛙" (encoding-safe across PowerShell 5.1 & 7)
$MenuLabel = -join ([char[]]@(0x6295, 0x5582, 0x7ED9, 0x5976, 0x86D9))
$CommandValue = '"{0}" "%1"' -f $TriggerExe

$LegacySubKeys = @(
    "Software\Classes\*\shell\NaiwaEatFile",
    "Software\Classes\Directory\shell\NaiwaEatFile"
)
foreach ($legacyKey in $LegacySubKeys) {
    [Microsoft.Win32.Registry]::CurrentUser.DeleteSubKeyTree($legacyKey, $false)
}

$SubKeys = @(
    "Software\Classes\*\shell\FeedNaiwa",
    "Software\Classes\Directory\shell\FeedNaiwa"
)

foreach ($subKey in $SubKeys) {
    $key = $null
    $cmdKey = $null
    try {
        $key = [Microsoft.Win32.Registry]::CurrentUser.CreateSubKey($subKey)
        if ($null -eq $key) {
            throw "Failed to open or create HKCU\$subKey"
        }

        $key.SetValue("", $MenuLabel, [Microsoft.Win32.RegistryValueKind]::String)
        $key.SetValue("Icon", $IconPath, [Microsoft.Win32.RegistryValueKind]::String)

        $cmdKey = $key.CreateSubKey("command")
        if ($null -eq $cmdKey) {
            throw "Failed to open or create HKCU\$subKey\command"
        }
        $cmdKey.SetValue("", $CommandValue, [Microsoft.Win32.RegistryValueKind]::String)
    }
    finally {
        if ($null -ne $cmdKey) { $cmdKey.Close() }
        if ($null -ne $key) { $key.Close() }
    }
}

Write-Host "[install_context_menu] Registered HKCU context menu entries:"
Write-Host "  HKCU\Software\Classes\*\shell\FeedNaiwa"
Write-Host "  HKCU\Software\Classes\Directory\shell\FeedNaiwa"
Write-Host "  Icon:    $IconPath"
Write-Host "  Command: $CommandValue"
if (-not (Test-Path -LiteralPath $IconPath)) {
    Write-Warning "Icon file not found yet at $IconPath (run scripts\generate_icons.py to generate it)."
}
exit 0
