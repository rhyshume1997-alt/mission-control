# Removes what install.ps1 installed, and nothing else: the files, folders and shortcut listed in install-manifest.txt,
# our own "Start with Windows" value (only if it points into the install folder), and our Windows Error Reporting
# exclusion for this user. Settings and the token in %LOCALAPPDATA%\MissionControlCompanion are kept unless
# -RemoveSettings is given.
#   powershell -ExecutionPolicy Bypass -File "%LOCALAPPDATA%\Programs\MissionControlCompanion\uninstall.ps1" [-RemoveSettings]
param(
  [string]$Target = $PSScriptRoot,
  [switch]$RemoveSettings,
  [string]$SettingsFolder = (Join-Path $env:LOCALAPPDATA 'MissionControlCompanion')
)
$ErrorActionPreference = 'Stop'
$exeName = 'MissionControlCompanion.exe'
$Target = (Resolve-Path $Target).Path.TrimEnd('\')
$manifestPath = Join-Path $Target 'install-manifest.txt'
if (-not (Test-Path $manifestPath)) { throw "No install-manifest.txt in $Target, so nothing is known to be ours. Nothing was removed." }
$running = @(Get-Process -Name 'MissionControlCompanion' -ErrorAction SilentlyContinue | Where-Object { $_.Path -and $_.Path.StartsWith($Target, [StringComparison]::OrdinalIgnoreCase) })
if ($running.Count -gt 0) { throw 'The companion is running. Quit it from its tray icon, then run this again. Nothing was removed.' }

$entries = @(Get-Content -Encoding UTF8 $manifestPath | Where-Object { $_ } | ForEach-Object { $p = $_ -split "`t", 2; [pscustomobject]@{ Kind = $p[0]; Path = $p[1] } })
$startMenu = Join-Path $env:APPDATA 'Microsoft\Windows\Start Menu\Programs'
function Test-Ours($e) {
  # Only paths inside the install folder, or the one shortcut we made: a damaged manifest cannot point elsewhere.
  $full = [IO.Path]::GetFullPath($e.Path)
  if ($full.StartsWith($Target + '\', [StringComparison]::OrdinalIgnoreCase) -or $full -eq $Target) { return $true }
  return ($e.Kind -eq 'shortcut' -and $full.EndsWith('.lnk', [StringComparison]::OrdinalIgnoreCase))
}
$removed = 0
foreach ($e in $entries | Where-Object { $_.Kind -eq 'file' -or $_.Kind -eq 'shortcut' }) {
  if (-not (Test-Ours $e)) { Write-Warning "Skipped (outside the install folder): $($e.Path)"; continue }
  if ($e.Path -eq (Join-Path $Target 'uninstall.ps1')) { continue }
  if (Test-Path -LiteralPath $e.Path) { Remove-Item -LiteralPath $e.Path -Force; $removed++ }
}

# Our own Run value, only if it starts the program in this folder.
$run = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run'
$value = (Get-ItemProperty -Path $run -Name 'MissionControlCompanion' -ErrorAction SilentlyContinue).MissionControlCompanion
if ($value -and $value.Trim('"', ' ').StartsWith($Target, [StringComparison]::OrdinalIgnoreCase)) {
  Remove-ItemProperty -Path $run -Name 'MissionControlCompanion'
  Write-Host 'Removed "Start with Windows".'
}
# The crash-report exclusion the companion adds for this user (only our own value).
$wer = 'HKCU:\Software\Microsoft\Windows\Windows Error Reporting\ExcludedApplications'
if ((Get-ItemProperty -Path $wer -Name $exeName -ErrorAction SilentlyContinue) -ne $null) {
  Remove-ItemProperty -Path $wer -Name $exeName
  Write-Host 'Removed the Windows Error Reporting exclusion for the companion.'
}

Remove-Item -LiteralPath $manifestPath -Force
Remove-Item -LiteralPath (Join-Path $Target 'uninstall.ps1') -Force -ErrorAction SilentlyContinue
# Listed folders, deepest first, only when empty (anything you added yourself is left alone).
foreach ($e in $entries | Where-Object { $_.Kind -eq 'dir' } | Sort-Object { $_.Path.Length } -Descending) {
  if (-not (Test-Ours $e) -and $e.Path -ne $startMenu) { continue }
  if ((Test-Path -LiteralPath $e.Path) -and -not (Get-ChildItem -Force -LiteralPath $e.Path)) { Remove-Item -LiteralPath $e.Path -Force }
}
Write-Host "Removed $removed installed files and the Start menu shortcut."
if ($RemoveSettings) {
  if (Test-Path $SettingsFolder) { Remove-Item -Recurse -Force -LiteralPath $SettingsFolder; Write-Host "Removed settings and token: $SettingsFolder" }
} else {
  Write-Host "Kept settings and the token in $SettingsFolder (run with -RemoveSettings to remove them)."
}
