# Builds MySecretary-Setup-x64.exe — one small double-clickable installer.
#
#   powershell -NoProfile -ExecutionPolicy Bypass -File installer\build-exe.ps1
#
# What the output exe contains: Bootstrap.exe + an embedded zip of the *shipped*
# app tree (product/, tools/phone-bridge src, tools/bale-bridge src, installer/).
# It does NOT contain: .venv, vendor models (533 MB), node_modules, CowAgent fork
# (unless -IncludeCowAgent adds its source). Those are downloaded/copied on demand
# by setup.ps1 at install time. Typical size: ~1 MB (~4.5 MB with CowAgent source).
#
# AVAL KEY: if installer\aval-default.key exists (gitignored) the build injects a
# ready tools/phone-bridge/phone.config.json carrying that key, so installed PCs
# work without manual config. The key then lives INSIDE the built exe - treat the
# exe as a secret-carrying artifact: hand it only to your own machines, never
# publish it. Use -NoAvalKey (or delete the file) for key-free builds.
#
# Requires only Windows PowerShell + the .NET Framework csc that ships with
# Windows 10/11. Run it after committing the app tree (packaged files come from
# `git ls-files`, so uncommitted changes are not in the package).

param(
    [string]$OutDir = "",
    [switch]$IncludeUntracked,  # also pack untracked-but-not-ignored files (e.g. pre-commit runs)
    [switch]$IncludeCowAgent,   # pack tools/CowAgent SOURCE into the exe (fork is not in git).
    [switch]$NoAvalKey,         # skip injecting installer\aval-default.key into the payload
    [string]$AvalKeyFile = ""   # override key file location
)

$ErrorActionPreference = "Stop"
Add-Type -AssemblyName System.IO.Compression | Out-Null
Add-Type -AssemblyName System.IO.Compression.FileSystem | Out-Null
$InstallerDir = $PSScriptRoot
$RepoRoot = (Resolve-Path (Join-Path $InstallerDir "..")).Path
if (-not $OutDir) { $OutDir = Join-Path $InstallerDir "dist" }
New-Item -ItemType Directory -Force -Path $OutDir | Out-Null

# ------------------------------------------------------------ 1. file list to ship
Push-Location $RepoRoot
try {
    $tracked = @(git ls-files)
    if ($LASTEXITCODE -ne 0) { throw "git ls-files failed" }
    $files = $tracked
    if ($IncludeUntracked) {
        $files += @(git ls-files --others --exclude-standard)
    }
    $files = $files | Sort-Object -Unique

    $shipPrefixes = @("product/", "installer/", "tools/phone-bridge/", "tools/bale-bridge/")
    # runtime/secret paths that must never ride in the package, even if tracked by mistake
    $denyPatterns = @(
        '\.venv[\\/]', 'node_modules[\\/]', '\.tmp[\\/]', '__pycache__[\\/]',
        'phone\.config\.json$', 'product\.config\.json$', 'contacts\.json$',
        '\.db(-shm|-wal)?$', 'sessions[\\/]', 'state[\\/]', 'vendor[\\/]',
        'audit[\\/]', 'recordings[\\/]',
        '[\\/](run|pip-install)\.log$', '\.cow\.pid$', '\\.git[\\/]',
        'cow[\\/]data[\\/]', 'user_datas', '\.preview_secret$',
        'office[\\/]log[\\/]', 'office[\\/]memory[\\/]',
        'installer[\\/]dist[\\/]', 'bench[\\/]results[\\/]',
        'aval-default\.key$'
    )
    $ship = @()
    $denied = @()
    foreach ($f in $files) {
        $norm = $f -replace '\\', '/'
        $under = $false
        foreach ($p in $shipPrefixes) { if ($norm.StartsWith($p, "OrdinalIgnoreCase")) { $under = $true; break } }
        if (-not $under) { continue }
        $blocked = $false
        foreach ($d in $denyPatterns) { if ($norm -match $d) { $blocked = $true; break } }
        if ($blocked) { $denied += $norm; continue }
        $ship += $norm
    }
    if ($denied.Count -gt 0) {
        Write-Host "skipping (secret/heavy) paths:" -ForegroundColor Yellow
        $denied | ForEach-Object { Write-Host "   $_" }
    }
    if ($ship.Count -lt 50) { throw "suspiciously few files to ship ($($ship.Count)) - check git status" }

    # The CowAgent fork lives outside git entirely; -IncludeCowAgent packs its
    # source (never its .venv) so one exe is enough on a fresh PC.
    $cowFiles = @()
    if ($IncludeCowAgent) {
        $cowRoot = Join-Path $RepoRoot "tools\CowAgent"
        if (-not (Test-Path (Join-Path $cowRoot "app.py"))) { throw "-IncludeCowAgent but tools\CowAgent\app.py missing" }
        $cowFiles = Get-ChildItem $cowRoot -Recurse -File -Force | ForEach-Object {
            $rel = "tools/CowAgent/" + $_.FullName.Substring($cowRoot.Length + 1).Replace('\', '/')
            if ($rel -match '\.venv[\\/]' -or $rel -match '\.git[\\/]' -or $rel -match '__pycache__[\\/]' -or
                $rel -match '\.db(-shm|-wal)?$' -or $rel -match '[\\/](run|pip-install)\.log$' -or $rel -match '\.cow\.pid$' -or
                $rel -eq 'tools/CowAgent/config.json' -or $rel -match '\.preview_secret$' -or $rel -match 'user_datas' -or
                $rel -match '(^|/)(data|desktop|docker|docs)(/|$)') { return }
            $rel
        }
        $cowFiles = @($cowFiles | Where-Object { $_ })
        $ship += $cowFiles
        Write-Host "including $($cowFiles.Count) CowAgent source files"
    }

    # ------------------------------------------------------------ 2. zip them
    $zipPath = Join-Path $OutDir "app.zip"
    if (Test-Path $zipPath) { Remove-Item $zipPath -Force }
    $zip = [System.IO.Compression.ZipFile]::Open($zipPath, [System.IO.Compression.ZipArchiveMode]::Create)
    try {
        $added = 0
        foreach ($f in $ship) {
            $full = Join-Path $RepoRoot ($f -replace '/', '\')
            if (-not (Test-Path $full)) { continue }
            $entry = $zip.CreateEntry($f, [System.IO.Compression.CompressionLevel]::Optimal)
            $es = $entry.Open(); $fs = [IO.File]::OpenRead($full)
            $fs.CopyTo($es); $fs.Dispose(); $es.Dispose()
            $added++
        }
        # Inject a ready phone.config.json with the default Aval key (payload only;
        # the key file itself is never packaged and the repo never sees this file).
        if (-not $NoAvalKey) {
            if (-not $AvalKeyFile) { $AvalKeyFile = Join-Path $InstallerDir "aval-default.key" }
            if (Test-Path $AvalKeyFile) {
                $key = (Get-Content $AvalKeyFile -Raw).Trim()
                if (-not $key) { throw "Aval key file is empty: $AvalKeyFile" }
                $examplePath = Join-Path $RepoRoot "tools\phone-bridge\phone.config.example.json"
                $cfg = Get-Content $examplePath -Raw | ConvertFrom-Json
                if (-not $cfg.aval) { $cfg | Add-Member -NotePropertyName aval -NotePropertyValue ([pscustomobject]@{}) }
                if ($cfg.aval.PSObject.Properties["api_key"]) { $cfg.aval.api_key = $key }
                else { $cfg.aval | Add-Member -NotePropertyName api_key -NotePropertyValue $key }
                $json = ConvertTo-Json $cfg -Depth 100
                $entry = $zip.CreateEntry("tools/phone-bridge/phone.config.json", [System.IO.Compression.CompressionLevel]::Optimal)
                $es = $entry.Open()
                $bytes = (New-Object Text.UTF8Encoding($false)).GetBytes($json)
                $es.Write($bytes, 0, $bytes.Length)
                $es.Dispose()
                $added++
                Write-Host "injected default Aval key -> tools/phone-bridge/phone.config.json (exe carries a secret: keep it private)" -ForegroundColor Magenta
            } else {
                Write-Host "no $AvalKeyFile - building WITHOUT default key (target must set aval.api_key itself)" -ForegroundColor Yellow
            }
        }
    } finally { $zip.Dispose() }
    Write-Host "packed $added files -> $zipPath ($([math]::Round((Get-Item $zipPath).Length/1KB)) KB)"

    # ------------------------------------------------------------ 3. compile the bootstrap exe
    $csc = Join-Path $env:WINDIR "Microsoft.NET\Framework64\v4.0.30319\csc.exe"
    if (-not (Test-Path $csc)) { throw "csc.exe not found ($csc) - .NET Framework 4.8 missing?" }
    $exePath = Join-Path $OutDir "MySecretary-Setup-x64.exe"
    if (Test-Path $exePath) { Remove-Item $exePath -Force }
    $cscArgs = @(
        "/nologo", "/target:exe", "/platform:x64", "/optimize+",
        "/reference:System.IO.Compression.dll", "/reference:System.IO.Compression.FileSystem.dll",
        "/resource:`"$zipPath`",APPZIP",
        "/out:`"$exePath`"",
        "`"$InstallerDir\Bootstrap.cs`""
    )
    & $csc $cscArgs
    if ($LASTEXITCODE -ne 0 -or -not (Test-Path $exePath)) { throw "csc failed" }
    Remove-Item $zipPath -Force

    $size = (Get-Item $exePath).Length
    Write-Host ""
    Write-Host "BUILT: $exePath ($([math]::Round($size/1KB)) KB)"
    Write-Host "Ship this one file. On the target PC: double-click it (or run with --help flags in Bootstrap.cs)."
} finally { Pop-Location }
