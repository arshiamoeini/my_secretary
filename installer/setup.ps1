# My Secretary - Windows bootstrap installer (small, download-on-demand).
#
#   powershell -NoProfile -ExecutionPolicy Bypass -File installer\setup.ps1
#
# What it does (idempotent; re-run = repair/update):
#   1. Checks Node >= 20 and (unless -NoVenv/-InPlace with ready venv) Python 3.10+.
#   2. Gets the app source (2.3 MB, no deps):
#        - default: git clone %RepoUrl% into %LOCALAPPDATA%\MySecretary\app
#        - -InPlace: use the checkout that contains this script (owner's dev machine)
#   3. CowAgent fork (NOT in the public repo): -CowAgentDir <path> copies it
#      (without .venv/.git) or -CowAgentUrl <git-url> clones it. Optional:
#      shortcuts still get created; doctor tells you what is missing.
#   4. Builds the CowAgent Python venv on demand (~250 MB of pip wheels),
#      unless -NoVenv. Voice vendor files (533 MB piper/ffmpeg/models) are
#      NEVER downloaded here - simulated/Aval-cloud voice paths work without them.
#   5. Seeds user config into %LOCALAPPDATA%\MySecretary (from repo examples;
#      never contains secrets - the Aval key stays in phone.config.json/env).
#   6. Creates normal Windows shortcuts (Start Menu, + Desktop with -Desktop).
#
# Nothing needs admin. Uninstall: installer\uninstall.ps1

param(
    [string]$RepoUrl = "https://github.com/arshiamoeini/my_secretary.git",
    [string]$Branch = "main",
    [string]$AppDir = (Join-Path $env:LOCALAPPDATA "My Secretary\app"),
    [string]$CowAgentDir = "",
    [string]$CowAgentUrl = "",
    [switch]$InPlace,
    [switch]$Desktop,
    [switch]$NoVenv,
    [switch]$AutoInstallDeps,
    [string]$NodeExe = "",   # explicit node path (bootstrap passes its resolved one; not always on PATH)
    [switch]$DryRun
)

# native stderr از git/pip در Windows PowerShell 5.1 با EAP=Stop به خطای
# مهلک تبدیل می‌شود؛ پس Continue است و شکست‌ها با LASTEXITCODE بررسی می‌شوند.
$ErrorActionPreference = "Continue"
$ProgressPreference = "Continue"
$InstallerDir = $PSScriptRoot
$AppName = "My Secretary"

function Say([string]$m) { Write-Host "==> $m" }
function Dry([string]$m) {
    if ($DryRun) { Write-Host "   [dry-run] $m" ; return $true }
    return $false
}

function Test-Winget { return [bool](Get-Command winget -ErrorAction SilentlyContinue) }

# ---------------------------------------------------------------- 1. prerequisites
Say "Checking prerequisites"
# Node را این‌طور پیدا کن: مسیر صریح (bootstrap) -> نصب per-user خود bootstrap ->
# نصب سیستمی -> PATH. روی PC بدون winget، نود دانلودشده در PATH نیست.
function Find-NodeExe {
    $candidates = @()
    if ($NodeExe) { $candidates += $NodeExe }
    $candidates += (Join-Path $env:LOCALAPPDATA "My Secretary\tools\node.exe")
    $candidates += (Join-Path $env:ProgramFiles "nodejs\node.exe")
    foreach ($c in $candidates) {
        if ($c -and (Test-Path $c)) { return (Resolve-Path $c).Path }
    }
    $cmd = Get-Command node -ErrorAction SilentlyContinue
    if ($cmd) { return $cmd.Source }
    return $null
}
$NodeExe = Find-NodeExe
if (-not $NodeExe -and $AutoInstallDeps -and -not (Dry "install Node.js LTS")) {
    if (Test-Winget) {
        winget install -e --id OpenJS.NodeJS.LTS --accept-source-agreements --accept-package-agreements
        # PATH در همین سشن refresh نمی‌شود؛ Find-NodeExe پوشه Program Files را هم چک می‌کند.
        $NodeExe = Find-NodeExe
    } else {
        Say "WARNING: winget is not available on this PC (App Installer missing)."
        Say "         Run MySecretary-Setup-x64.exe instead (it downloads node.exe itself),"
        Say "         or install Node.js >= 20 manually and rerun."
    }
}
if (-not $NodeExe) { throw "Node.js >= 20 not found. Install it (winget install -e --id OpenJS.NodeJS.LTS) or rerun with -AutoInstallDeps." }
$nodeVersion = (& $NodeExe --version) 2>$null
$nodeMajor = 0
if ($nodeVersion -match '^v(\d+)') { $nodeMajor = [int]$Matches[1] }
if ($nodeMajor -lt 20) { throw "Node $nodeVersion is too old or unreadable (>= 20 required): $NodeExe" }
Say "   node $nodeVersion -> $NodeExe"

$git = Get-Command git -ErrorAction SilentlyContinue
if (-not $git -and -not $InPlace) { throw "git not found (needed to clone the repo). Install Git for Windows or use -InPlace." }

$python = $null
if (-not $NoVenv) {
    # Python را این‌طور جست‌وجو کن: اسکریپت جانشینِ مایکروسافت‌استور
    # (alias که فقط پیام «Python was not found» را روی stderr می‌نویسد و با
    # کد 9009 خارج می‌شود) هیچ نسخه‌ای روی stdout نمی‌دهد، پس خودبه‌خود رد
    # می‌شود. پrobe باید با EAP=Continue باشد: در Windows PowerShell 5.1
    # stderr بومی با EAP=Stop به خطای مهلک تبدیل می‌شود.
    function Find-PythonExe {
        $candidates = @(
            @{ exe = "py";       pre = @("-3") },
            @{ exe = "python";   pre = @() },
            @{ exe = "python3";  pre = @() }
        )
        foreach ($c in $candidates) {
            $cmd = Get-Command $c.exe -ErrorAction SilentlyContinue
            if (-not $cmd) { continue }
            $verText = $null
            $prev = $ErrorActionPreference
            try {
                $ErrorActionPreference = "Continue"
                $call = @($c.pre) + @("--version")
                $verText = (& $cmd.Source $call 2>$null) -join " "
            } catch { $verText = $null } finally { $ErrorActionPreference = $prev }
            if ($verText -match '(\d+)\.(\d+)') {
                $major = [int]$Matches[1]; $minor = [int]$Matches[2]
                if ($major -eq 3 -and $minor -ge 10 -and $minor -le 13) {
                    return @{ exe = $cmd.Source; pre = $c.pre }
                }
            }
        }
        return $null
    }
    # PC بدون winget (App Installer نصب نیست): اینستالر رسمی python.org را
    # per-user و silent دانلود و اجرا کن — ادمین لازم ندارد.
    function Install-PythonNoWinget {
        $urls = @(
            "https://www.python.org/ftp/python/3.12.10/python-3.12.10-amd64.exe",
            "https://www.python.org/ftp/python/3.12.7/python-3.12.7-amd64.exe"
        )
        $tmp = Join-Path $env:TEMP "python-amd64-installer.exe"
        $prevProgress = $ProgressPreference
        $prevEap = $ErrorActionPreference
        try {
            $ProgressPreference = "SilentlyContinue"   # IWR با progress روی PS 5.1 عملاً قفل می‌شود
            $ErrorActionPreference = "Continue"
            [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
            $downloaded = $false
            foreach ($u in $urls) {
                Say "   winget missing - downloading Python installer: $u"
                try {
                    Invoke-WebRequest -Uri $u -OutFile $tmp -TimeoutSec 300
                    if (Test-Path $tmp) { $downloaded = $true; break }
                } catch { Say "   download failed: $($_.Exception.Message)" }
            }
            if (-not $downloaded) { return $null }
            Say "   installing Python per-user (silent, no admin)"
            # Include_launcher=0: py launcher نصب ادمین می‌خواهد؛ مسیر python.exe را مستقیم پیدا می‌کنیم.
            $ai = @("/quiet", "InstallAllUsers=0", "PrependPath=0", "Include_launcher=0", "Include_test=0", "Include_pip=1")
            Start-Process -FilePath $tmp -ArgumentList $ai -Wait
            Remove-Item $tmp -Force -ErrorAction SilentlyContinue
            $root = Join-Path $env:LOCALAPPDATA "Programs\Python"
            $hit = Get-ChildItem $root -Recurse -Filter python.exe -ErrorAction SilentlyContinue |
                Where-Object { $_.FullName -match '\\Python31[0-3]\\python\.exe$' } |
                Select-Object -First 1
            if ($hit) { return @{ exe = $hit.FullName; pre = @() } }
            return $null
        } finally {
            $ProgressPreference = $prevProgress
            $ErrorActionPreference = $prevEap
        }
    }
    $python = Find-PythonExe
    if (-not $python -and $AutoInstallDeps -and -not (Dry "install Python 3.12")) {
        if (Test-Winget) {
            winget install -e --id Python.Python.3.12 --accept-source-agreements --accept-package-agreements
            $python = Find-PythonExe   # PATH refresh نمی‌شود؛ اگر پیدا نشد دوباره run کنید
            if (-not $python) { throw "Python installed - rerun setup.ps1 so this session picks it up from PATH." }
        } else {
            $python = Install-PythonNoWinget
            if (-not $python) {
                Say "WARNING: no winget and the Python download/install failed - venv will be skipped."
                Say "         Install Python 3.10-3.13 from python.org and rerun setup.ps1."
            }
        }
    }
}

# ---------------------------------------------------------------- 2. app source
if ($InPlace) {
    $AppRoot = (Resolve-Path (Join-Path $InstallerDir "..")).Path
    Say "In-place mode: using existing checkout $AppRoot"
} elseif ($DryRun) {
    $AppRoot = $AppDir
    [void](Dry "git clone --branch $Branch $RepoUrl `"$AppDir`"   (or git pull if it exists)")
} else {
    Say "Getting app source (small: ~2.3 MB tracked)"
    New-Item -ItemType Directory -Force -Path (Split-Path $AppDir) | Out-Null
    if (Test-Path (Join-Path $AppDir ".git")) {
        git -C $AppDir pull --ff-only origin $Branch
        if ($LASTEXITCODE -ne 0) { throw "git pull failed in $AppDir" }
    } else {
        git clone --branch $Branch $RepoUrl $AppDir
        if ($LASTEXITCODE -ne 0) { throw "git clone failed" }
    }
    $AppRoot = $AppDir
}

# ---------------------------------------------------------------- 3. CowAgent fork
$CowRoot = Join-Path $AppRoot "tools\CowAgent"
if (-not (Test-Path (Join-Path $CowRoot "app.py"))) {
    if ($CowAgentUrl) {
        if (-not (Dry "git clone $CowAgentUrl `"$CowRoot`"")) {
            Say "Cloning CowAgent fork"
            git clone $CowAgentUrl $CowRoot
            if ($LASTEXITCODE -ne 0) { throw "git clone of CowAgent failed" }
        }
    } elseif ($CowAgentDir) {
        if (-not (Dry "robocopy `"$CowAgentDir`" `"$CowRoot`" (skip .venv/.git/caches)")) {
            Say "Copying CowAgent fork from $CowAgentDir (source only)"
            robocopy $CowAgentDir $CowRoot /E /XD .venv .git __pycache__ desktop /XF .cow.pid run.log pip-install.log | Out-Null
            if ($LASTEXITCODE -ge 8) { throw "robocopy failed ($LASTEXITCODE)" }
            $global:LASTEXITCODE = 0
        }
    } elseif ($DryRun) {
        [void](Dry "CowAgent fork: would copy from -CowAgentDir or clone -CowAgentUrl into $CowRoot")
    } else {
        Say "WARNING: CowAgent fork not found under $CowRoot."
        Say "         The office console needs it. Rerun with -CowAgentDir <path> or -CowAgentUrl <git-url>."
        Say "         (Other shortcuts and the phone-operator panel still work.)"
    }
} else {
    Say "CowAgent fork already present: $CowRoot"
}

# ---------------------------------------------------------------- 4. python venv (on demand)
$CowPython = Join-Path $CowRoot ".venv\Scripts\python.exe"
if ((Test-Path (Join-Path $CowRoot "app.py")) -and -not (Test-Path $CowPython) -and -not $NoVenv) {
    if ($python) {
        if (-not (Dry "$($python.exe) $($python.pre -join ' ') -m venv `"$CowRoot\.venv`" && pip install -r requirements.txt (~250 MB, first run only)")) {
            Say "Building CowAgent venv (this downloads pip wheels - the heavy step, done once)"
            $pre = @($python.pre)
            & $python.exe ($pre + @("-m", "venv", "$CowRoot\.venv"))
            if (-not (Test-Path $CowPython)) { throw "python -m venv failed" }
            & $CowPython -m pip install --upgrade pip
            & $CowPython -m pip install -r (Join-Path $CowRoot "requirements.txt")
            if ($LASTEXITCODE -ne 0) { throw "pip install failed" }
        }
    } else {
        Say "WARNING: Python 3.10-3.13 not found - skipping venv build. Console needs it."
        Say "         Rerun setup with -AutoInstallDeps (installs Python without winget too),"
        Say "         or install Python 3.12 from python.org and rerun setup.ps1."
    }
} elseif ($NoVenv) {
    Say "Skipping venv build (-NoVenv)"
}

# ---------------------------------------------------------------- 5. user config seeds
# ($NodeExe was resolved in section 1 - may be a per-user download, not on PATH)
$EnvModule = Join-Path $InstallerDir "env.mjs"
if (-not (Dry "node env.mjs --seed (writes $env:LOCALAPPDATA\$AppName\*.config.json if absent)")) {
    Say "Seeding user configuration (no secrets written)"
    # doctor/seed must see the app root this install chose:
    $env:MS_APP_DIR = $AppRoot
    & $NodeExe $EnvModule --seed
    if ($LASTEXITCODE -ne 0) { throw "config seeding failed" }
}

# ---------------------------------------------------------------- 6. shortcuts
$LnkDir = Join-Path $env:APPDATA "Microsoft\Windows\Start Menu\Programs\$AppName"

if (-not $DryRun) {
    Say "Creating Windows shortcuts (per-user, no admin)"
    New-Item -ItemType Directory -Force -Path $LnkDir | Out-Null
    # The shortcut launches the launch.mjs that lives inside the installed app root,
    # so it resolves every other path relative to that same checkout.
    $launchMjs = Join-Path $AppRoot "installer\launch.mjs"
    $ws = New-Object -ComObject WScript.Shell
    $targets = @(
        @{ File = "$AppName.lnk";          Mode = "console"; Desc = "My Secretary - school manager console (CowAgent)" },
        @{ File = "$AppName - Doctor.lnk"; Mode = "doctor";  Desc = "My Secretary - environment check" }
    )
    $dirs = @($LnkDir)
    if ($Desktop) { $dirs += [Environment]::GetFolderPath("Desktop") }
    foreach ($t in $targets) {
        foreach ($dir in $dirs) {
            $lnk = $ws.CreateShortcut((Join-Path $dir $t.File))
            $lnk.TargetPath = $NodeExe
            $lnk.Arguments = "`"$launchMjs`" $($t.Mode)"
            $lnk.WorkingDirectory = $AppRoot
            $lnk.Description = $t.Desc
            $lnk.Save()
        }
    }
}

# ---------------------------------------------------------------- 7. summary
Say "Done."
Write-Host @"

  App root : $AppRoot
  Config   : $env:LOCALAPPDATA\$AppName\ (product.config.json, phone.config.json)
  Launch   : Start Menu -> $AppName   (or double-click installer\run.cmd)
  Console  : http://127.0.0.1:9899   Panel: http://127.0.0.1:8787
  Doctor   : Start Menu -> $AppName - Doctor

  Next steps
    1. Put your Aval.ai key in $env:LOCALAPPDATA\$AppName\phone.config.json (aval.api_key)
       - live chat/calls need it; without it the console still opens in offline modes.
    2. School data lives in $AppRoot\product\office\data (sample rows are included -
       replace them with your real roster).
    3. Bale voice channel needs its own one-time login: see product/README.md.

"@
if (-not $DryRun) { & $NodeExe $EnvModule --doctor }
