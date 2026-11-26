# MONOLITH — Windows Silent Launcher & Background Daemon
$ErrorActionPreference = 'SilentlyContinue'

$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$ProjectDir = Split-Path -Parent $ScriptDir

Set-Location $ProjectDir

# Function to check if local port 3000 is accepting connections
function Test-PortOpen {
    $conn = Get-NetTCPConnection -LocalPort 3000 -State Listen -ErrorAction SilentlyContinue
    return ($null -ne $conn)
}

# Function to check if server is responding over HTTP
function Test-HttpServer {
    try {
        $res = Invoke-WebRequest -Uri "http://localhost:3000" -UseBasicParsing -TimeoutSec 2 -ErrorAction Stop
        return ($res.StatusCode -eq 200)
    } catch {
        return $false
    }
}

# 1. Start background production server if not already running
if (-not (Test-PortOpen)) {
    # Check if production build exists; build if missing
    $buildIdPath = Join-Path $ProjectDir ".next\BUILD_ID"
    if (-not (Test-Path $buildIdPath)) {
        Start-Process -FilePath "cmd.exe" -ArgumentList "/c npm run build" -WorkingDirectory $ProjectDir -Wait -WindowStyle Hidden
    }

    # Start production server in completely hidden background process
    Start-Process -FilePath "cmd.exe" -ArgumentList "/c npm run start" -WorkingDirectory $ProjectDir -WindowStyle Hidden

    # Poll server until ready (up to 20 seconds)
    $attempts = 0
    while ($attempts -lt 20) {
        Start-Sleep -Seconds 1
        if (Test-HttpServer) {
            break
        }
        $attempts++
    }
}

# 2. Locate Chrome or Edge browser for native App Window mode
$BrowserPath = $null

$ChromePaths = @(
    "C:\Program Files\Google\Chrome\Application\chrome.exe",
    "C:\Program Files (x86)\Google\Chrome\Application\chrome.exe",
    "$env:LOCALAPPDATA\Google\Chrome\Application\chrome.exe"
)

foreach ($p in $ChromePaths) {
    if (Test-Path $p) {
        $BrowserPath = $p
        break
    }
}

if (-not $BrowserPath) {
    $EdgePaths = @(
        "C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe",
        "C:\Program Files\Microsoft\Edge\Application\msedge.exe",
        "$env:LOCALAPPDATA\Microsoft\Edge\Application\msedge.exe"
    )
    foreach ($p in $EdgePaths) {
        if (Test-Path $p) {
            $BrowserPath = $p
            break
        }
    }
}

# 3. Launch dedicated standalone window without browser chrome / tabs
if ($BrowserPath) {
    Start-Process -FilePath $BrowserPath -ArgumentList "--app=http://localhost:3000", "--window-size=1440,900"
} else {
    Start-Process -FilePath "http://localhost:3000"
}
