# Fetch mcr.microsoft.com/windows/servercore:ltsc2025 WITHOUT a VPN and import it into the
# local Windows container engine.
#
# Why this exists: dockerd (Go TLS) gets its MCR connections DPI-killed ("TLS handshake
# timeout" / "EOF") on this network without a VPN, but Windows' own TLS stack (curl.exe /
# Schannel) reaches MCR fine. So: download blobs with curl, assemble a `docker load`
# tarball, import. Idempotent + resumable - rerun after any network drop.
#
# Run elevated (docker load needs admin):
#   powershell -NoProfile -ExecutionPolicy Bypass -File installer\mcr-fetch-offline.ps1
param(
    [string]$Image = "mcr.microsoft.com/windows/servercore:ltsc2025",
    [string]$WorkDir = ""
)
$ErrorActionPreference = 'Stop'
$reg, $repo, $tag = 'mcr.microsoft.com', 'windows/servercore', 'ltsc2025'
if ($Image -match '^([a-z0-9.\-]+)/(.+):(.+)$') { $reg = $Matches[1]; $repo = $Matches[2]; $tag = $Matches[3] }
if (-not $WorkDir) { $WorkDir = Join-Path $PSScriptRoot "..\.tmp\mcr-$($tag -replace '[^a-z0-9]','')" }
$WorkDir = (New-Item -ItemType Directory -Force -Path $WorkDir).FullName
$layers = Join-Path $WorkDir 'layers'
[void](New-Item -ItemType Directory -Force -Path $layers)
$curl = 'curl.exe'
$base = "https://$reg/v2/$repo"

function Fetch([string]$url, [string]$out, [long]$expect = 0) {
    if (Test-Path $out) {
        $len = (Get-Item $out).Length
        if ($expect -eq 0 -or $len -eq $expect) { Write-Host "   [skip] $(Split-Path $out -Leaf) ($len bytes)"; return }
        Write-Host "   [resume] $(Split-Path $out -Leaf) $len/$expect"
    }
    & $curl --fail --location --retry 15 --retry-delay 4 -C - --output $out $url
    if ($LASTEXITCODE -ne 0) { throw "curl failed ($LASTEXITCODE) for $url - rerun this script to resume" }
    $len = (Get-Item $out).Length
    if ($expect -gt 0 -and $len -ne $expect) { throw "size mismatch for $out ($len != $expect)" }
    Write-Host "   [ok] $(Split-Path $out -Leaf) ($([math]::Round($len/1MB,1)) MB)"
}

Write-Host "==> manifest list for $repo`:$tag"
[Net.ServicePointManager]::SecurityProtocol = 'Tls12'
$ml = Invoke-RestMethod -Uri "$base/manifests/$tag" -Headers @{ Accept = 'application/vnd.docker.distribution.manifest.list.v2+json' } -TimeoutSec 30
$desc = $ml.manifests | Where-Object { $_.platform.architecture -eq 'amd64' -and $_.platform.os -eq 'windows' } | Select-Object -First 1
if (-not $desc) { throw "no amd64/windows manifest in list" }
Write-Host "   amd64 manifest: $($desc.digest)"

Write-Host "==> image manifest"
$m = Invoke-RestMethod -Uri "$base/manifests/$($desc.digest)" -Headers @{ Accept = 'application/vnd.docker.distribution.manifest.v2+json' } -TimeoutSec 30
$cfgHex = ($m.config.digest -split ':')[1]
$cfgPath = Join-Path $WorkDir "$cfgHex.json"
Fetch "$base/blobs/$($m.config.digest)" $cfgPath $m.config.size

Write-Host "==> $($m.layers.Count) layer(s), total $([math]::Round(($m.layers | Measure-Object size -Sum).Sum/1GB,2)) GB compressed"
$layerFiles = @()
foreach ($l in $m.layers) {
    $hex = ($l.digest -split ':')[1]
    $f = Join-Path $layers "$hex.tar.gz"
    Fetch "$base/blobs/$($l.digest)" $f $l.size
    $layerFiles += "layers/$hex.tar.gz"
}

Write-Host "==> docker-load manifest.json + tar"
$load = @{ Config = "$cfgHex.json"; RepoTags = @($Image); Layers = $layerFiles }
$json = ConvertTo-Json @($load) -Depth 5
[System.IO.File]::WriteAllText((Join-Path $WorkDir 'manifest.json'), $json)
$tar = Join-Path $WorkDir 'servercore-load.tar'
if (Test-Path $tar) { Remove-Item $tar -Force }
Push-Location $WorkDir
try {
    & tar.exe -cf $tar manifest.json "$cfgHex.json" layers
    if ($LASTEXITCODE -ne 0) { throw "tar failed" }
} finally { Pop-Location }
Write-Host "   [ok] $tar ($([math]::Round((Get-Item $tar).Length/1MB,1)) MB)"

Write-Host "==> docker load (needs elevation)"
$env:DOCKER_HOST = 'npipe:////./pipe/docker_engine_windows'
& 'C:\Program Files\Docker\Docker\resources\bin\docker.exe' load -i $tar
if ($LASTEXITCODE -ne 0) { throw "docker load failed - run this script from an ELEVATED powershell" }
& 'C:\Program Files\Docker\Docker\resources\bin\docker.exe' images $Image
Write-Host ""
Write-Host "DONE - image imported. You can now run: installer\container-test.ps1 (VPN not needed anymore)."
