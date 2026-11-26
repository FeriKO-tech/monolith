@echo off
echo ===================================================
echo [MONOLITH] Stopping Home Stream Node & Tunnel...
echo ===================================================
powershell -ExecutionPolicy Bypass -NoProfile -Command "Get-NetTCPConnection -LocalPort 3000 -State Listen -ErrorAction SilentlyContinue | ForEach-Object { Stop-Process -Id $_.OwningProcess -Force -ErrorAction SilentlyContinue }; Get-Process -Name 'cloudflared' -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue; Write-Host '[MONOLITH] Local server (port 3000) and cloudflared tunnel terminated.'"
node launcher\publish-tunnel.mjs --offline >nul 2>&1
echo [MONOLITH] Daemon & Stream Node stopped cleanly.
timeout /t 2 >nul
