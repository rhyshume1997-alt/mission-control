<#
  Registers the Mission Control desktop worker as a per-user scheduled task that starts when you sign in.
  It runs as you, with your normal (not elevated) rights, and opens no network port: it only connects out to
  Mission Control over the tailnet.

  The task runs the worker under deploy\windows\mc-supervisor.ps1, which keeps the worker and every tool it starts in one
  Windows Job Object. Stopping the task (Stop-ScheduledTask, End in Task Scheduler) therefore ends the worker AND those tools;
  the worker has no console window to close; and a second start cannot create a second worker. See docs/DESKTOP-WORKER.md.

  Replacing an older task: a worker started by the OLD task can outlive it (stopping that task ended only cmd.exe). If one is
  still running this script stops and says so; add -StopRunningWorker to end it (it is found from worker.lock and checked to be
  this repository's `main.ts run`; nothing else is touched). Any job it was running goes back to the queue when its lease ends.

  Run it yourself, after enrolling (see docs/DESKTOP-WORKER.md):
    powershell -ExecutionPolicy Bypass -File workers\desktop\install-worker.ps1
  Remove it with:
    Unregister-ScheduledTask -TaskName 'Mission Control Worker' -Confirm:$false
#>
[CmdletBinding()]
param(
  [string]$TaskName = 'Mission Control Worker',
  # Where worker.json and the logs live. Only the lifecycle tests change this (with a separate TaskName).
  [string]$ConfigDirectory = (Join-Path $env:LOCALAPPDATA 'MissionWorker'),
  [string]$NodePath = (Get-Command node -ErrorAction Stop).Source,
  # Lets Node trust the Windows certificate store (the tailnet certificate chain). Node 22.15 or later.
  [string]$NodeArguments = '--use-system-ca',
  [switch]$StopRunningWorker
)
$ErrorActionPreference = 'Stop'

$main = Join-Path $PSScriptRoot 'main.ts'
if (-not (Test-Path $main)) { throw "Cannot find $main" }
$config = Join-Path $ConfigDirectory 'worker.json'
if (-not (Test-Path $config)) { throw "No worker configuration at $config. Enrol first: node `"$main`" enrol --server https://<lenovo>.<tailnet>.ts.net" }

$version = & $NodePath --version
if ($version -notmatch '^v(2[2-9]|[3-9]\d)\.') { throw "Node 22 or later is needed (found $version)" }

$repoRoot = Split-Path -Parent (Split-Path -Parent $PSScriptRoot)
$supervisor = Join-Path $repoRoot 'deploy\windows\mc-supervisor.ps1'
if (-not (Test-Path $supervisor)) { throw "Cannot find $supervisor" }
. (Join-Path $repoRoot 'deploy\windows\McLifecycle.ps1')

$configDir = Split-Path -Parent $config
$logDir = Join-Path $configDir 'logs'
New-Item -ItemType Directory -Force -Path $logDir | Out-Null
$log = Join-Path $logDir 'worker.log'

# A worker started by the old task may still be running. It holds the old lock, so a new one would refuse to start beside it.
$existing = Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
if ($existing -and $existing.State -eq 'Running') { Stop-ScheduledTask -TaskName $TaskName }
$legacy = Find-McLegacyWorker -ConfigDirectory $configDir -MainScript $main
if ($legacy) {
  if (-not $StopRunningWorker) { throw "A worker from the old task is still running (process $($legacy.ProcessId)). Run this script again with -StopRunningWorker to end it and the tools it started." }
  Write-Host "Stopping the old worker (process $($legacy.ProcessId)) and the tools it started"
  Stop-McProcessTree -RootPid ([int]$legacy.ProcessId)
}

# cmd.exe is used only to redirect output to the log file. The worker itself never runs a shell.
$runArguments = if ($PSBoundParameters.ContainsKey('ConfigDirectory')) { "run --config `"$configDir`"" } else { 'run' }
$arguments = "/d /c `"`"$NodePath`" $NodeArguments `"$main`" $runArguments >> `"$log`" 2>&1`""
$action = New-McSupervisedAction -Name 'worker' -Exe "$env:SystemRoot\System32\cmd.exe" -Arguments $arguments -WorkingDirectory (Split-Path $main) -SupervisorScript $supervisor -StateDirectory $logDir
$trigger = New-ScheduledTaskTrigger -AtLogOn -User "$env:USERDOMAIN\$env:USERNAME"
$principal = New-ScheduledTaskPrincipal -UserId "$env:USERDOMAIN\$env:USERNAME" -LogonType Interactive -RunLevel Limited
$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable `
  -MultipleInstances IgnoreNew -ExecutionTimeLimit ([TimeSpan]::Zero) -RestartCount 3 -RestartInterval (New-TimeSpan -Minutes 5)

Register-ScheduledTask -TaskName $TaskName -Action $action -Trigger $trigger -Principal $principal -Settings $settings `
  -Force -Description 'Mission Control desktop worker: pulls approved jobs from Mission Control over the tailnet.' | Out-Null

Write-Host "Registered '$TaskName'. It starts at your next sign-in, or now with: Start-ScheduledTask -TaskName '$TaskName'"
Write-Host "Log: $log"
