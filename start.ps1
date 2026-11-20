# ProjectInvest: one-command start on Windows (PowerShell). The same steps as start.sh on Linux.
#   .\start.ps1          install what's missing, build the web app, serve on http://127.0.0.1:8765
#   .\start.ps1 -Dev     also run the Vite dev server with hot reload on :5173
# Double-clicking start.bat runs this script too.
param([switch]$Dev)
$ErrorActionPreference = "Stop"
Set-Location -Path $PSScriptRoot

$Port = if ($env:INVEST_PORT) { $env:INVEST_PORT } else { "8765" }
$env:PYTHONUTF8 = "1"          # read and write text as UTF-8, as on Linux and macOS

function Fail($msg) { Write-Host "! $msg" -ForegroundColor Red; exit 1 }
function Step($msg) { Write-Host "-> $msg" }

# Python 3.10+ (the "py" launcher from python.org, or python.exe on PATH)
$pyExe = $null; $pyArgs = @()
if ($env:PYTHON) { $pyExe = $env:PYTHON }
elseif (Get-Command py -ErrorAction SilentlyContinue) { $pyExe = "py"; $pyArgs = @("-3") }
elseif (Get-Command python -ErrorAction SilentlyContinue) { $pyExe = "python" }
else { Fail "Python not found. Install Python 3.10+ from https://www.python.org/downloads/ (tick 'Add python.exe to PATH')." }

$venvPy = Join-Path $PSScriptRoot ".venv\Scripts\python.exe"
if (-not (Test-Path $venvPy)) {
    Step "creating .venv"
    & $pyExe @pyArgs -m venv .venv
    if ($LASTEXITCODE -ne 0) { Fail "could not create the virtual environment (.venv)" }
}

$stamp = ".venv\.installed"
$manifests = @("pyproject.toml", "packages\pattern_engine\pyproject.toml", "packages\intraday_timing\pyproject.toml")
$stale = -not (Test-Path $stamp)
if (-not $stale) {
    $t = (Get-Item $stamp).LastWriteTime
    foreach ($m in $manifests) { if ((Get-Item $m).LastWriteTime -gt $t) { $stale = $true } }
}
if ($stale) {
    Step "installing Python packages"
    & $venvPy -m pip install -q --upgrade pip
    & $venvPy -m pip install -q -e ".[dev]"
    if ($LASTEXITCODE -ne 0) { Fail "pip install failed (see above)" }
    & $venvPy -m pip install -q -e packages/intraday_timing
    # The pattern engine (advisor scan #1) uses numba; without a wheel for this Python it runs in pure-numpy mode.
    & $venvPy -m pip install -q -e "packages/pattern_engine[api]"
    if ($LASTEXITCODE -ne 0) {
        Write-Host "! numba not available for this Python; installing pattern_engine without it (slower)"
        & $venvPy -m pip install -q numpy scipy pandas
        & $venvPy -m pip install -q --no-deps -e packages/pattern_engine
    }
    New-Item -ItemType File -Force -Path $stamp | Out-Null
}

if (-not (Get-Command npm -ErrorAction SilentlyContinue)) {
    Fail "npm not found. Install Node.js 20+ from https://nodejs.org/ (the LTS installer), then open a new terminal."
}
$lock = Get-Item "web\package-lock.json"
if (-not (Test-Path "web\node_modules") -or $lock.LastWriteTime -gt (Get-Item "web\node_modules").LastWriteTime) {
    Step "installing web packages"
    Push-Location web; npm ci --silent; $code = $LASTEXITCODE; Pop-Location
    if ($code -ne 0) { Fail "npm ci failed (see above)" }
}
$dist = "web\dist\index.html"
$build = -not (Test-Path $dist)
if (-not $build) {
    $t = (Get-Item $dist).LastWriteTime
    $newer = Get-ChildItem -Recurse -File web\src, web\index.html | Where-Object { $_.LastWriteTime -gt $t } | Select-Object -First 1
    $build = [bool]$newer
}
if ($build) {
    Step "building web app"
    Push-Location web; npm run build --silent; $code = $LASTEXITCODE; Pop-Location
    if ($code -ne 0) { Fail "web build failed (see above)" }
}

$devJob = $null
if ($Dev) {
    $devJob = Start-Process -PassThru -NoNewWindow -WorkingDirectory (Join-Path $PSScriptRoot "web") -FilePath "npm.cmd" -ArgumentList "run", "dev"
}

Write-Host "-> ProjectInvest on http://127.0.0.1:$Port  (Ctrl+C to stop)"
Start-Job -ScriptBlock { param($u) Start-Sleep -Seconds 2; Start-Process $u } -ArgumentList "http://127.0.0.1:$Port" | Out-Null
try {
    & $venvPy -m invest serve --port $Port
} finally {
    if ($devJob -and -not $devJob.HasExited) { Stop-Process -Id $devJob.Id -Force -ErrorAction SilentlyContinue }
}
