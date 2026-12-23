<#
  Owner step, no administrator rights: switches on the Windows security reading in the installed collector.
  It adds "windowsSecurity" to collector.json in place (the token is neither shown nor copied), updates windows_security.py
  and restarts the collector. If anything fails, both files are put back and the collector is started again.
    -Off   removes the setting again.
#>
param([switch]$Off, [string]$TaskName = "Mission Control Collector", [string]$InstallDirectory = (Join-Path $env:LOCALAPPDATA "MissionControlCollector"), [int]$SettleSeconds = 20)
$ErrorActionPreference = "Stop"
$config = Join-Path $InstallDirectory "collector.json"
$module = Join-Path $InstallDirectory "windows_security.py"
$newModule = Join-Path (Split-Path -Parent $PSScriptRoot) "collectors\windows_security.py"
foreach ($f in $config, $module, $newModule) { if (-not (Test-Path -LiteralPath $f -PathType Leaf)) { throw "Missing: $f. Nothing was changed." } }
. (Join-Path $InstallDirectory "McLifecycle.ps1")
$oldConfig = [IO.File]::ReadAllBytes($config)
$oldModule = [IO.File]::ReadAllBytes($module)
$json = [Text.Encoding]::UTF8.GetString($oldConfig).TrimStart([char]0xFEFF) | ConvertFrom-Json
if (-not $json.token -or -not $json.baseUrl) { throw "collector.json is not the expected shape. Nothing was changed." }
$json.PSObject.Properties.Remove("windowsSecurity")
if (-not $Off) { $json | Add-Member -NotePropertyName windowsSecurity -NotePropertyValue ([pscustomobject]@{ intervalSec = 300 }) }
$newConfig = (New-Object Text.UTF8Encoding($false)).GetBytes(($json | ConvertTo-Json -Depth 10))

function Start-Collector {
  Enable-ScheduledTask -TaskName $TaskName -TaskPath '\' | Out-Null
  Start-ScheduledTask -TaskName $TaskName -TaskPath '\'
}
try {
  Write-Host "Stopping the collector..."
  Stop-McCollectorTask -TaskName $TaskName -Directory $InstallDirectory
  # Written in place, so the files keep their private permissions.
  [IO.File]::WriteAllBytes($config, $newConfig)
  [IO.File]::WriteAllBytes($module, [IO.File]::ReadAllBytes($newModule))
  Start-Collector
  Write-Host "Started. Checking that it stays up ($SettleSeconds seconds)..."
  Start-Sleep -Seconds $SettleSeconds
  if (-not @(Get-McCollectorProcesses -Directory $InstallDirectory | Where-Object { $_.CommandLine -match 'windows_collector\.py' }).Count) { throw "The collector did not stay up." }
} catch {
  $why = $_.Exception.Message
  try { Stop-McCollectorTask -TaskName $TaskName -Directory $InstallDirectory } catch { Write-Host "Stopping it again: $($_.Exception.Message)" }
  [IO.File]::WriteAllBytes($config, $oldConfig)
  [IO.File]::WriteAllBytes($module, $oldModule)
  try { Start-Collector } catch { Write-Host "RESTART-FAILED: $($_.Exception.Message)" }
  Write-Host "STOPPED: $why"
  Write-Host "Both files were put back as they were."
  exit 1
}
if ($Off) { Write-Host "PC-SECURITY-OFF" } else { Write-Host "PC-SECURITY-ON" }
