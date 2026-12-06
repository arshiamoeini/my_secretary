# My Secretary - remove Windows shortcuts.
#
#   powershell -NoProfile -ExecutionPolicy Bypass -File installer\uninstall.ps1 [-Purge]
#
# Default: removes the Start Menu / Desktop shortcuts only. The app clone and the
# school data (product\office\data) are NOT touched - they may contain real records.
# -Purge additionally deletes %LOCALAPPDATA%\MySecretary (config + cloned app).
# NEVER use -Purge on an -InPlace dev checkout: only the per-user data dir is deleted.

param(
    [switch]$Purge,
    [switch]$Force
)

$ErrorActionPreference = "Stop"
$AppName = "My Secretary"

$shortcutPaths = @(
    (Join-Path $env:APPDATA "Microsoft\Windows\Start Menu\Programs\$AppName\$AppName.lnk"),
    (Join-Path $env:APPDATA "Microsoft\Windows\Start Menu\Programs\$AppName\$AppName - Doctor.lnk"),
    (Join-Path ([Environment]::GetFolderPath("Startup")) "$AppName.lnk"),
    (Join-Path ([Environment]::GetFolderPath("Desktop")) "$AppName.lnk"),
    (Join-Path ([Environment]::GetFolderPath("Desktop")) "$AppName - Doctor.lnk")
)

foreach ($p in $shortcutPaths) {
    if (Test-Path $p) {
        Remove-Item $p -Force
        Write-Host "removed  $p"
    }
}
$startMenuDir = Join-Path $env:APPDATA "Microsoft\Windows\Start Menu\Programs\$AppName"
if ((Test-Path $startMenuDir) -and -not (Get-ChildItem $startMenuDir)) {
    Remove-Item $startMenuDir -Force
    Write-Host "removed  $startMenuDir"
}

if ($Purge) {
    $home_ = Join-Path $env:LOCALAPPDATA $AppName
    if (-not $Force) {
        Write-Host ""
        Write-Host "WARNING: -Purge deletes $home_ including school data seeds, configs, and call recordings (audit/recordings)."
        $answer = Read-Host "Type YES to delete"
        if ($answer -ne "YES") { Write-Host "cancelled"; exit 1 }
    }
    if (Test-Path $home_) {
        Remove-Item $home_ -Recurse -Force
        Write-Host "removed  $home_"
    }
}

Write-Host "Done. (CowAgent venv and tools\CowAgent under an -InPlace checkout are left on disk; delete manually if unwanted.)"
