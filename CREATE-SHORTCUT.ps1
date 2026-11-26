# MONOLITH — Desktop Shortcut Creator
$ErrorActionPreference = 'SilentlyContinue'

$ProjectDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$DesktopPath = [Environment]::GetFolderPath("Desktop")
$ShortcutPath = Join-Path $DesktopPath "MONOLITH.lnk"

$WshShell = New-Object -ComObject WScript.Shell
$Shortcut = $WshShell.CreateShortcut($ShortcutPath)
$Shortcut.TargetPath = "wscript.exe"
$Shortcut.Arguments = "`"$ProjectDir\MONOLITH.vbs`""
$Shortcut.WorkingDirectory = $ProjectDir
$Shortcut.Description = "MONOLITH — Neo-Noir Monochrome Audio System"
$Shortcut.IconLocation = "$env:SystemRoot\System32\shell32.dll,220"
$Shortcut.Save()

Write-Host "Desktop shortcut created successfully at: $ShortcutPath"
