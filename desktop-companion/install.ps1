# Installs the companion for the current Windows user only. No administrator rights, no service, nothing machine-wide.
#   powershell -ExecutionPolicy Bypass -File desktop-companion\install.ps1
# Run build.ps1 first: this copies bin\MissionControlCompanion.exe and bin\art into
#   %LOCALAPPDATA%\Programs\MissionControlCompanion
# adds a Start menu shortcut, and records every file and folder it created in install-manifest.txt, which
# uninstall.ps1 (copied alongside) reads so that it removes only what was installed.
# The program is not signed: Windows SmartScreen may ask before its first run ("More info", then "Run anyway").
param(
  [string]$Source = (Join-Path $PSScriptRoot 'bin'),
  [string]$Target = (Join-Path $env:LOCALAPPDATA 'Programs\MissionControlCompanion'),
  [string]$StartMenu = (Join-Path $env:APPDATA 'Microsoft\Windows\Start Menu\Programs')
)
$ErrorActionPreference = 'Stop'
$exeName = 'MissionControlCompanion.exe'
$shortcutName = 'Mission Control Companion.lnk'

$principal = New-Object Security.Principal.WindowsPrincipal([Security.Principal.WindowsIdentity]::GetCurrent())
if ($principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
  Write-Warning 'This is an elevated window. The companion installs for your user only and does not need administrator rights; consider running this from a normal window.'
}
$exe = Join-Path $Source $exeName
if (-not (Test-Path $exe) -or -not (Test-Path (Join-Path $Source 'art'))) { throw "Build first: $exe or its art folder is missing (run build.ps1)." }
$running = @(Get-Process -Name 'MissionControlCompanion' -ErrorAction SilentlyContinue | Where-Object { $_.Path -and $_.Path.StartsWith($Target, [StringComparison]::OrdinalIgnoreCase) })
if ($running.Count -gt 0) { throw 'The installed companion is running. Quit it from its tray icon, then run this again.' }

$manifestPath = Join-Path $Target 'install-manifest.txt'
$previous = @()
if (Test-Path $manifestPath) { $previous = @(Get-Content -Encoding UTF8 $manifestPath) }
$created = New-Object System.Collections.Generic.List[string]
foreach ($line in $previous) { if ($line -and -not $created.Contains($line)) { $created.Add($line) } }
function Add-Entry([string]$kind, [string]$path) { $e = "$kind`t$path"; if (-not $created.Contains($e)) { $created.Add($e) } }

if (-not (Test-Path $Target)) { New-Item -ItemType Directory -Force $Target | Out-Null; Add-Entry 'dir' $Target }
Copy-Item $exe (Join-Path $Target $exeName) -Force
Add-Entry 'file' (Join-Path $Target $exeName)
$artSource = Join-Path $Source 'art'
$artTarget = Join-Path $Target 'art'
# Art from an earlier install that this build no longer has is removed (only files the manifest lists).
foreach ($line in $previous) {
  $parts = $line -split "`t", 2
  if ($parts.Count -eq 2 -and $parts[0] -eq 'file' -and $parts[1].StartsWith($artTarget + '\', [StringComparison]::OrdinalIgnoreCase)) {
    $rel = $parts[1].Substring($artTarget.Length + 1)
    if (-not (Test-Path (Join-Path $artSource $rel)) -and (Test-Path $parts[1])) { Remove-Item -LiteralPath $parts[1] -Force; $created.Remove($line) | Out-Null }
  }
}
foreach ($d in @(Get-Item $artSource) + @(Get-ChildItem -Recurse -Directory $artSource)) {
  $dst = Join-Path $artTarget $d.FullName.Substring($artSource.Length).TrimStart('\')
  if (-not (Test-Path $dst)) { New-Item -ItemType Directory -Force $dst | Out-Null; Add-Entry 'dir' $dst }
}
foreach ($f in Get-ChildItem -Recurse -File $artSource) {
  $dst = Join-Path $artTarget $f.FullName.Substring($artSource.Length + 1)
  Copy-Item -LiteralPath $f.FullName $dst -Force
  Add-Entry 'file' $dst
}
Copy-Item (Join-Path $PSScriptRoot 'uninstall.ps1') (Join-Path $Target 'uninstall.ps1') -Force
Add-Entry 'file' (Join-Path $Target 'uninstall.ps1')

if (-not (Test-Path $StartMenu)) { New-Item -ItemType Directory -Force $StartMenu | Out-Null; Add-Entry 'dir' $StartMenu }
$lnk = Join-Path $StartMenu $shortcutName
$shell = New-Object -ComObject WScript.Shell
try {
  $sc = $shell.CreateShortcut($lnk)
  $sc.TargetPath = Join-Path $Target $exeName
  $sc.WorkingDirectory = $Target
  $sc.Description = 'Mission Control characters on the desktop (read-only)'
  $sc.Save()
} finally { [void][Runtime.InteropServices.Marshal]::FinalReleaseComObject($shell) }
Add-Entry 'shortcut' $lnk

# Directories are listed before their contents; uninstall.ps1 removes files first, then empty listed folders, deepest first.
[IO.File]::WriteAllLines($manifestPath, $created, (New-Object Text.UTF8Encoding($false)))
Write-Host "Installed for $env:USERNAME in $Target"
Write-Host "Start menu: $lnk"
Write-Host "Settings and the token stay in $env:LOCALAPPDATA\MissionControlCompanion (kept on uninstall unless you ask)."
Write-Host 'Not signed: SmartScreen may ask before the first run ("More info", then "Run anyway").'
Write-Host "To remove: powershell -ExecutionPolicy Bypass -File `"$(Join-Path $Target 'uninstall.ps1')`" [-RemoveSettings]"
