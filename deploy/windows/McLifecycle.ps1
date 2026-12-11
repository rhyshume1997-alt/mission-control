<#
  Helpers shared by the Mission Control Windows installers (dot-source this file). Nothing here kills by name or image: every
  process it ends is one it was handed by process ID, checked against what that process is, plus its own children.
#>

function New-McSupervisedAction {
  <#
    Writes the supervisor configuration and returns the scheduled task action that runs the command under the supervisor.
    -Exe is an absolute path; -Arguments is its raw command line.
  #>
  param(
    [Parameter(Mandatory)][string]$Name,
    [Parameter(Mandatory)][string]$Exe,
    [Parameter(Mandatory)][string]$Arguments,
    [Parameter(Mandatory)][string]$WorkingDirectory,
    [Parameter(Mandatory)][string]$SupervisorScript,
    [Parameter(Mandatory)][string]$StateDirectory,
    [string]$OutputFile = "",
    [int]$LockWaitSeconds = 30
  )
  New-Item -ItemType Directory -Force -Path $StateDirectory | Out-Null
  $configFile = Join-Path $StateDirectory "supervisor-$Name.json"
  $config = [ordered]@{ name = $Name; exe = $Exe; arguments = $Arguments; workingDirectory = $WorkingDirectory; logDirectory = $StateDirectory; outputFile = $OutputFile; lockWaitSeconds = $LockWaitSeconds }
  ($config | ConvertTo-Json) | Set-Content -LiteralPath $configFile -Encoding UTF8
  $powershell = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
  $argument = "-NoProfile -NonInteractive -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$SupervisorScript`" -ConfigFile `"$configFile`""
  New-ScheduledTaskAction -Execute $powershell -Argument $argument -WorkingDirectory $WorkingDirectory
}

function Get-McChildren {
  <# The processes that descend from $RootPid. A child counts only if it was created after its parent (a reused parent ID never matches an older process). #>
  param([Parameter(Mandatory)][int]$RootPid)
  $all = @(Get-CimInstance Win32_Process)
  $byId = @{}
  foreach ($p in $all) { $byId[[int]$p.ProcessId] = $p }
  $found = New-Object System.Collections.Generic.List[object]
  $queue = New-Object System.Collections.Generic.Queue[int]
  $queue.Enqueue($RootPid)
  while ($queue.Count -gt 0) {
    $parent = $queue.Dequeue()
    $parentStart = if ($byId.ContainsKey($parent)) { $byId[$parent].CreationDate } else { [datetime]::MinValue }
    foreach ($p in $all) {
      if ([int]$p.ParentProcessId -eq $parent -and [int]$p.ProcessId -ne $parent -and $p.CreationDate -ge $parentStart) { $found.Add($p); $queue.Enqueue([int]$p.ProcessId) }
    }
  }
  $found
}

function Find-McLegacyWorker {
  <#
    A worker started by the old scheduled task (cmd.exe wrapper) can outlive that task: Stop-ScheduledTask ended cmd.exe only.
    It is identified from the worker's own lock file (worker.lock holds its process ID) and checked: the process must be node
    and its command line must be `<main.ts> run` for this repository. Returns the process or $null.
  #>
  param([Parameter(Mandatory)][string]$ConfigDirectory, [Parameter(Mandatory)][string]$MainScript)
  $lock = Join-Path $ConfigDirectory 'worker.lock'
  if (-not (Test-Path -LiteralPath $lock)) { return $null }
  $text = (Get-Content -LiteralPath $lock -Raw -ErrorAction SilentlyContinue)
  $workerPid = 0
  if (-not $text -or -not [int]::TryParse($text.Trim(), [ref]$workerPid) -or $workerPid -le 0) { return $null }
  $p = Get-CimInstance Win32_Process -Filter "ProcessId=$workerPid" -ErrorAction SilentlyContinue
  if (-not $p -or $p.Name -ne 'node.exe') { return $null }
  $command = [string]$p.CommandLine
  if ($command.IndexOf($MainScript, [StringComparison]::OrdinalIgnoreCase) -lt 0 -or $command -notmatch '\srun(\s|$)') { return $null }
  # The lock was written when that process started, so the process cannot be younger than its lock file.
  if ($p.CreationDate -gt (Get-Item -LiteralPath $lock).LastWriteTime.AddSeconds(5)) { return $null }
  $p
}

function Stop-McProcessTree {
  <# Ends one verified process and everything that descends from it. Children first. #>
  param([Parameter(Mandatory)][int]$RootPid)
  $tree = @(Get-McChildren -RootPid $RootPid)
  [array]::Reverse($tree)
  foreach ($p in $tree) { Stop-Process -Id ([int]$p.ProcessId) -Force -ErrorAction SilentlyContinue }
  Stop-Process -Id $RootPid -Force -ErrorAction SilentlyContinue
}
