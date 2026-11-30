$ErrorActionPreference = "Stop"

$SubKeys = @(
    "Software\Classes\*\shell\FeedNaiwa",
    "Software\Classes\Directory\shell\FeedNaiwa",
    "Software\Classes\*\shell\NaiwaEatFile",
    "Software\Classes\Directory\shell\NaiwaEatFile"
)

foreach ($subKey in $SubKeys) {
    [Microsoft.Win32.Registry]::CurrentUser.DeleteSubKeyTree($subKey, $false)
}

Write-Host "[uninstall_context_menu] Removed HKCU context menu entries:"
Write-Host "  HKCU\Software\Classes\*\shell\FeedNaiwa"
Write-Host "  HKCU\Software\Classes\Directory\shell\FeedNaiwa"
Write-Host "  HKCU\Software\Classes\*\shell\NaiwaEatFile (legacy)"
Write-Host "  HKCU\Software\Classes\Directory\shell\NaiwaEatFile (legacy)"
exit 0
