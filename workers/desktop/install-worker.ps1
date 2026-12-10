<#
  Registers the Mission Control desktop worker as a per-user scheduled task that starts when you sign in.
  It runs as you, with your normal (not elevated) rights, and opens no network port: it only connects out to
  Mission Control over the tailnet.

  Run it yourself, after enrolling (see docs/DESKTOP-WORKER.md):
    powershell -ExecutionPolicy Bypass -File workers\desktop\install-worker.ps1
  Remove it with:
    Unregister-ScheduledTask -TaskName 'Mission Control Worker' -Confirm:$false
#>
[CmdletBinding()]
param(
  [string]$TaskName = 'Mission Control Worker',
  [string]$NodePath = (Get-Command node -ErrorAction Stop).Source
)
$ErrorActionPreference = 'Stop'

$main = Join-Path $PSScriptRoot 'main.ts'
if (-not (Test-Path $main)) { throw "Cannot find $main" }
$config = Join-Path $env:LOCALAPPDATA 'MissionWorker\worker.json'
if (-not (Test-Path $config)) { throw "No worker configuration at $config. Enrol first: node `"$main`" enrol --server https://<lenovo>.<tailnet>.ts.net" }

$version = & $NodePath --version
if ($version -notmatch '^v(2[2-9]|[3-9]\d)\.') { throw "Node 22 or later is needed (found $version)" }

$logDir = Join-Path $env:LOCALAPPDATA 'MissionWorker\logs'
New-Item -ItemType Directory -Force -Path $logDir | Out-Null
$log = Join-Path $logDir 'worker.log'

# cmd.exe is used only to redirect output to the log file. The worker itself never runs a shell.
$arguments = "/d /c `"`"$NodePath`" `"$main`" run >> `"$log`" 2>&1`""
$action = New-ScheduledTaskAction -Execute "$env:SystemRoot\System32\cmd.exe" -Argument $arguments -WorkingDirectory (Split-Path $main)
$trigger = New-ScheduledTaskTrigger -AtLogOn -User "$env:USERDOMAIN\$env:USERNAME"
$principal = New-ScheduledTaskPrincipal -UserId "$env:USERDOMAIN\$env:USERNAME" -LogonType Interactive -RunLevel Limited
$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable `
  -MultipleInstances IgnoreNew -ExecutionTimeLimit ([TimeSpan]::Zero) -RestartCount 3 -RestartInterval (New-TimeSpan -Minutes 5)

Register-ScheduledTask -TaskName $TaskName -Action $action -Trigger $trigger -Principal $principal -Settings $settings `
  -Description 'Mission Control desktop worker: pulls approved jobs from Mission Control over the tailnet.' | Out-Null

Write-Host "Registered '$TaskName'. It starts at your next sign-in, or now with: Start-ScheduledTask -TaskName '$TaskName'"
Write-Host "Log: $log"
