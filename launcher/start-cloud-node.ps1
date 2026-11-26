# MONOLITH — Silent Home Stream Node & Cloudflare Auto-Tunnel Daemon
$ErrorActionPreference = 'SilentlyContinue'

$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$ProjectDir = Split-Path -Parent $ScriptDir

Set-Location $ProjectDir

function Test-PortOpen {
    $conn = Get-NetTCPConnection -LocalPort 3000 -State Listen -ErrorAction SilentlyContinue
    return ($null -ne $conn)
}

function Test-LocalHealth {
    try {
        $res = Invoke-WebRequest -Uri "http://127.0.0.1:3000/api/health" -UseBasicParsing -TimeoutSec 2 -ErrorAction Stop
        return ($res.StatusCode -eq 200)
    } catch {
        return $false
    }
}

# 1. Ensure production MONOLITH server is running on port 3000 without duplicates
if (-not (Test-PortOpen)) {
    $buildIdPath = Join-Path $ProjectDir ".next\BUILD_ID"
    if (-not (Test-Path $buildIdPath)) {
        Start-Process -FilePath "cmd.exe" -ArgumentList "/c npm run build" -WorkingDirectory $ProjectDir -Wait -WindowStyle Hidden
    }

    Start-Process -FilePath "cmd.exe" -ArgumentList "/c npm run start" -WorkingDirectory $ProjectDir -WindowStyle Hidden

    $attempts = 0
    while ($attempts -lt 25) {
        Start-Sleep -Seconds 1
        if (Test-LocalHealth) {
            break
        }
        $attempts++
    }
}

# 2. Locate cloudflared.exe or download official binary into launcher/cloudflared.exe
$CloudflaredPath = $null
$CmdInPath = Get-Command cloudflared.exe -ErrorAction SilentlyContinue
if ($CmdInPath -and $CmdInPath.Source) {
    $CloudflaredPath = $CmdInPath.Source
}

$LocalCloudflared = Join-Path $ScriptDir "cloudflared.exe"
if (-not $CloudflaredPath -and (Test-Path $LocalCloudflared)) {
    $CloudflaredPath = $LocalCloudflared
}

if (-not $CloudflaredPath) {
    try {
        [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
        $DownloadUrl = "https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-windows-amd64.exe"
        Invoke-WebRequest -Uri $DownloadUrl -OutFile $LocalCloudflared -UseBasicParsing -ErrorAction Stop
        if (Test-Path $LocalCloudflared) {
            $CloudflaredPath = $LocalCloudflared
        }
    } catch {
        exit 1
    }
}

if (-not $CloudflaredPath) {
    exit 1
}

# 3. Terminate stale quick tunnel instances before starting a fresh tunnel
Get-Process -Name "cloudflared" -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
Start-Sleep -Milliseconds 400

$TunnelLog = Join-Path $ScriptDir "tunnel-output.log"
$TunnelStdOut = Join-Path $ScriptDir "tunnel-stdout.log"
if (Test-Path $TunnelLog) { Remove-Item $TunnelLog -Force -ErrorAction SilentlyContinue }
if (Test-Path $TunnelStdOut) { Remove-Item $TunnelStdOut -Force -ErrorAction SilentlyContinue }

# Bind explicitly to IPv4 127.0.0.1:3000 to avoid localhost IPv6 (::1) 502 Bad Gateway issues on Windows
$cfProc = Start-Process -FilePath $CloudflaredPath `
    -ArgumentList "tunnel", "--edge-ip-version", "4", "--url", "http://127.0.0.1:3000", "--no-autoupdate" `
    -WorkingDirectory $ProjectDir `
    -RedirectStandardError $TunnelLog `
    -RedirectStandardOutput $TunnelStdOut `
    -WindowStyle Hidden `
    -PassThru

# 4. Wait for real quick-tunnel URL (with hyphens, strictly excluding api/www/update.trycloudflare.com)
$PublishScript = Join-Path $ScriptDir "publish-tunnel.mjs"
$RealTunnelPattern = "https://(?!(?:api|www|update)\.)[a-z0-9]+-[a-z0-9-]+\.trycloudflare\.com"
$MatchedUrl = $null

for ($i = 0; $i -lt 60; $i++) {
    Start-Sleep -Milliseconds 500
    $errContent = if (Test-Path $TunnelLog) { Get-Content $TunnelLog -Raw -ErrorAction SilentlyContinue } else { "" }
    $outContent = if (Test-Path $TunnelStdOut) { Get-Content $TunnelStdOut -Raw -ErrorAction SilentlyContinue } else { "" }
    $combined = "$errContent`n$outContent"

    $matchResult = [regex]::Match($combined, $RealTunnelPattern, [System.Text.RegularExpressions.RegexOptions]::IgnoreCase)
    if ($matchResult.Success) {
        $candidate = $matchResult.Value.Trim().ToLower()
        if ($candidate -ne "https://api.trycloudflare.com" -and $candidate -ne "https://www.trycloudflare.com" -and $candidate -ne "https://update.trycloudflare.com") {
            $MatchedUrl = $candidate
            break
        }
    }

    if ($cfProc.HasExited) {
        break
    }
}

if ($MatchedUrl) {
    # Allow DNS / Cloudflare Edge route to propagate, then verify /api/health up to 5 attempts
    Start-Sleep -Seconds 2
    [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
    for ($attempt = 1; $attempt -le 5; $attempt++) {
        try {
            $healthRes = Invoke-WebRequest -Uri "$MatchedUrl/api/health" -UseBasicParsing -TimeoutSec 5 -ErrorAction Stop
            if ($healthRes.StatusCode -eq 200) {
                break
            }
        } catch {
            Start-Sleep -Milliseconds 1500
        }
    }

    Start-Process -FilePath "node" `
        -ArgumentList "`"$PublishScript`" `"$MatchedUrl`"" `
        -WorkingDirectory $ProjectDir `
        -WindowStyle Hidden `
        -Wait
}
