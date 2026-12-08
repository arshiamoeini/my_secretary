# Runs MySecretary-Setup-x64.exe inside a clean Windows container — no winget, no node,
# no python, no user profile: exactly the bare-PC state that broke the 2026-12-06 install.
# Verified 2026-12-08: dry-run passes end-to-end (winget-missing -> node.exe download -> setup).
#
# Host requirements:
#  - Windows container engine running. On THIS dev PC that is the standalone `docker`
#    service bound to //./pipe/docker_engine_windows (see memory / README); run elevated.
#    If the default context doesn't answer, this script auto-points DOCKER_HOST at the
#    Windows engine pipe.
#  - Kernel match: build 26100+ (24H2/25H2) needs ltsc2025 images; older hosts use
#    ltsc2022/ltsc2019 via -Image.
#  - Windows containers do NOT support host-path bind mounts (-v E:/...): the exe is
#    copied in with docker create + docker cp + docker start.
#
# Usage (elevated):
#   powershell -File installer\container-test.ps1                 # dry-run of the packaged exe
#   powershell -File installer\container-test.ps1 -FullInstall    # real install incl. python+venv (slow)
param(
    [string]$Image = "mcr.microsoft.com/windows/servercore:ltsc2025",
    [string]$Exe = "",
    [switch]$FullInstall,
    [switch]$Keep        # leave the container around for `docker exec` debugging
)
$ErrorActionPreference = "Stop"
$InstallerDir = $PSScriptRoot
if (-not $Exe) { $Exe = Join-Path $InstallerDir "dist\MySecretary-Setup-x64.exe" }
if (-not (Test-Path $Exe)) { throw "exe not found: $Exe - run build-exe.ps1 first" }

# make sure we're talking to a WINDOWS engine
try { docker version --format '{{.Server.Os}}' | Out-Null; if ((docker version --format '{{.Server.Os}}') -ne 'windows') { throw "linux" } }
catch {
    $env:DOCKER_HOST = 'npipe:////./pipe/docker_engine_windows'
    docker version --format 'engine: {{.Server.Os}}/{{.Server.Arch}}'
}

$name = "ms-ct"
docker rm -f $name 2>&1 | Out-Null

$flags = "--dest C:\t --no-desktop --no-pause"
if (-not $FullInstall) { $flags += " --dry-run" }

Write-Host "==> create + cp + start ($Image)"
docker create --name $name $Image cmd /c "setup.exe $flags& echo EXITCODE=%ERRORLEVEL%" | Out-Null
docker cp $Exe "${name}:/setup.exe"
docker start -a $name
$code = $LASTEXITCODE
if ($Keep) { Write-Host "[keep] container '$name' left running for exec/debug" } else { docker rm -f $name | Out-Null }

Write-Host ""
if ($code -eq 0) {
    Write-Host "[ok] clean no-winget PC install completed (exit 0)"
} else {
    Write-Host "[X] container install failed with exit $code - this is the bug class the user hit"
}
exit $code
