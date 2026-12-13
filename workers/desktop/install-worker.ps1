<#
  Registers the Mission Control desktop worker as a per-user scheduled task that starts when you sign in.
  It runs as you, with your normal (not elevated) rights, and opens no network port: it only connects out to
  Mission Control over the tailnet.

  The task runs the worker under deploy\windows\mc-supervisor.ps1, which keeps the worker and every tool it starts in one
  Windows Job Object. Stopping the task (Stop-ScheduledTask, End in Task Scheduler) therefore ends the worker AND those tools;
  the worker has no console window to close; and a second start cannot create a second worker. See docs/DESKTOP-WORKER.md.

  Replacing an older task requires the one-time owner migration in docs/DESKTOP-WORKER.md. This script does not end
  legacy processes. -LegacyMigrationConfirmed means the old task is disabled and the owner has checked its tree is gone.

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
  [switch]$LegacyMigrationConfirmed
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
$log = Join-Path $logDir 'worker.log'
$existing = Get-McTask -TaskName $TaskName
if ($existing) {
  $actions = @($existing.Actions)
  $expectedConfig = [regex]::Escape((Join-Path $logDir 'supervisor-worker.json'))
  $supervised = $actions.Count -eq 1 -and $actions[0].Arguments -match ('(?:^|\s)-ConfigFile\s+"?' + $expectedConfig + '"?\s*$')
  if (-not $supervised -and (-not $LegacyMigrationConfirmed -or $existing.Settings.Enabled -or $existing.State -in @('Running', 'Queued'))) {
    throw 'Legacy migration required. Disable the old task and verify its worker and every descendant have exited, then rerun with -LegacyMigrationConfirmed. See docs/DESKTOP-WORKER.md.'
  }
  if ($supervised) {
    Disable-ScheduledTask -TaskName $TaskName -TaskPath '\' -ErrorAction Stop | Out-Null
    Stop-ScheduledTask -TaskName $TaskName -TaskPath '\' -ErrorAction Stop
  }
}
$old = Find-McLegacyWorker -ConfigDirectory $configDir
if ($old) { throw "A previous worker is still running (PID $($old.ProcessId)). The installer will not terminate it. See docs/DESKTOP-WORKER.md." }

# The supervisor starts Node directly and captures its output in the worker log.
$runArguments = if ($PSBoundParameters.ContainsKey('ConfigDirectory')) { "run --config `"$configDir`"" } else { 'run' }
$arguments = "$NodeArguments `"$main`" $runArguments"
$action = New-McSupervisedAction -Name 'worker' -Exe $NodePath -Arguments $arguments -WorkingDirectory (Split-Path $main) -SupervisorScript $supervisor -StateDirectory $logDir -OutputFile $log
$trigger = New-ScheduledTaskTrigger -AtLogOn -User "$env:USERDOMAIN\$env:USERNAME"
$principal = New-ScheduledTaskPrincipal -UserId "$env:USERDOMAIN\$env:USERNAME" -LogonType Interactive -RunLevel Limited
$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable `
  -MultipleInstances IgnoreNew -ExecutionTimeLimit ([TimeSpan]::Zero) -RestartCount 3 -RestartInterval (New-TimeSpan -Minutes 5)

Register-ScheduledTask -TaskName $TaskName -Action $action -Trigger $trigger -Principal $principal -Settings $settings `
  -Force -Description 'Mission Control desktop worker: pulls approved jobs from Mission Control over the tailnet.' | Out-Null

Write-Host "Registered '$TaskName'. It starts at your next sign-in, or now with: Start-ScheduledTask -TaskName '$TaskName'"
Write-Host "Log: $log"
