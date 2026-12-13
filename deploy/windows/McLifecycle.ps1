<#
  Helpers shared by the Mission Control Windows installers. Process discovery is read-only; shutdown is through Task Scheduler.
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
    [int]$LockWaitSeconds = 30,
    [string]$WindowlessPython = "",
    [string]$WindowlessLauncher = ""
  )
  New-Item -ItemType Directory -Force -Path $StateDirectory | Out-Null
  $configFile = Join-Path $StateDirectory "supervisor-$Name.json"
  $config = [ordered]@{ name = $Name; exe = $Exe; arguments = $Arguments; workingDirectory = $WorkingDirectory; logDirectory = $StateDirectory; outputFile = $OutputFile; lockWaitSeconds = $LockWaitSeconds }
  ($config | ConvertTo-Json) | Set-Content -LiteralPath $configFile -Encoding UTF8
  $powershell = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
  $argument = "-NoProfile -NonInteractive -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$SupervisorScript`" -ConfigFile `"$configFile`""
  if ($WindowlessPython -or $WindowlessLauncher) {
    if (-not (Test-Path -LiteralPath $WindowlessPython -PathType Leaf) -or
        -not (Test-Path -LiteralPath $WindowlessLauncher -PathType Leaf)) {
      throw 'The windowless collector launcher or its Python executable is missing.'
    }
    $argument = ('"{0}" -ConfigFile "{1}"' -f $WindowlessLauncher, $configFile)
    return New-ScheduledTaskAction -Execute $WindowlessPython -Argument $argument -WorkingDirectory $WorkingDirectory
  }
  New-ScheduledTaskAction -Execute $powershell -Argument $argument -WorkingDirectory $WorkingDirectory
}

function Get-McTask {
  param([Parameter(Mandatory)][string]$TaskName)
  if ($TaskName -notmatch '^[a-zA-Z0-9 _.-]+$') { throw 'Invalid scheduled task name.' }
  try {
    Get-ScheduledTask -TaskPath '\' -TaskName $TaskName -ErrorAction Stop
  } catch {
    if ($_.FullyQualifiedErrorId -notlike 'CmdletizationQuery_NotFound*') { throw }
  }
}

function Find-McLegacyWorker {
  <# Read-only check. Never guess whether an unreadable result means the old worker has stopped. #>
  param([Parameter(Mandatory)][string]$ConfigDirectory)
  $lock = Join-Path $ConfigDirectory 'worker.lock'
  try { $text = Get-Content -LiteralPath $lock -Raw -ErrorAction Stop }
  catch [System.Management.Automation.ItemNotFoundException] { return }
  $workerPid = 0
  if (-not $text -or -not [int]::TryParse($text.Trim(), [ref]$workerPid) -or $workerPid -le 0) {
    throw 'The previous worker lock does not name a valid PID. Confirm the old worker has stopped before retrying.'
  }
  $p = Get-CimInstance Win32_Process -Filter "ProcessId=$workerPid" -ErrorAction Stop
  if (-not $p -or $p.Name -ne 'node.exe') { return }
  if ([string]::IsNullOrWhiteSpace($p.CommandLine)) { throw "Cannot inspect the worker lock holder (PID $workerPid)." }
  if ($p.CommandLine -match 'main\.ts"?\s+run(\s|$)') { $p }
}

function Get-McCollectorProcesses {
  param([string]$Directory, [string]$LegacyImage)
  $config = [regex]::Escape((Join-Path $Directory 'logs\supervisor-collector.json'))
  $script = [regex]::Escape((Join-Path $Directory 'windows_collector.py'))
  $launcher = [regex]::Escape((Join-Path $Directory 'mc-collector-launcher.pyw'))
  $legacyName = if ($LegacyImage) { [IO.Path]::GetFileName($LegacyImage) } else { '' }
  $all = @(Get-CimInstance Win32_Process -ErrorAction Stop)
  $roots = @($all | Where-Object {
    $p = $_
    $line = [string]$p.CommandLine
    if ($p.Name -eq 'powershell.exe') { return $line -match ('(?:^|\s)-ConfigFile\s+"?' + $config + '"?\s*$') }
    if ($p.Name -notmatch '^python(?:[\d.]+)?w?\.exe$' -and $p.Name -ne $legacyName) { return $false }
    if ($line -match ('(?:^|\s)"?' + $script + '"?(?:\s|$)')) { return $true }
    if ($p.Name -match 'w\.exe$' -and $line -match ('(?:^|\s)"?' + $launcher + '"?(?:\s|$)') -and
        $line -match ('(?:^|\s)-ConfigFile\s+"?' + $config + '"?\s*$')) { return $true }
    # Old installers used a relative script argument. Windows does not expose the current directory via CIM.
    # With the old executable name, treat any unresolved relative match as a possible incumbent, not a PID to kill.
    if ($legacyName -and ($p.Name -eq $legacyName -or $p.Name -match '^python(?:[\d.]+)?w?\.exe$')) {
      if (-not $line) { throw "Cannot inspect a possible legacy collector (PID $($p.ProcessId))." }
      return $line -match '(?:^|\s)"?windows_collector\.py"?(?:\s|$)'
    }
    return $false
  })
  $known = @{}
  $queue = [System.Collections.Generic.Queue[object]]::new()
  foreach ($p in $roots) { if (!$p.CreationDate) { throw 'Cannot verify a collector process start time.' }; $queue.Enqueue($p) }
  while ($queue.Count) {
    $p = $queue.Dequeue()
    if ($known.ContainsKey([int]$p.ProcessId)) { continue }
    $known[[int]$p.ProcessId] = $p
    foreach ($child in $all) {
      if ($child.ParentProcessId -eq $p.ProcessId -and $child.ProcessId -ne $p.ProcessId) {
        if (!$child.CreationDate) { throw 'Cannot verify a collector descendant start time.' }
        if ($child.CreationDate -ge $p.CreationDate) { $queue.Enqueue($child) }
      }
    }
  }
  $known.Values
}

function Stop-McCollectorTask {
  param([Parameter(Mandatory)][string]$TaskName, [Parameter(Mandatory)][string]$Directory)
  $task = Get-McTask -TaskName $TaskName
  if (-not $task) { return }
  Disable-ScheduledTask -TaskName $TaskName -TaskPath '\' -ErrorAction Stop | Out-Null
  # Stop must still run if inspecting the old action fails. No installation files have been touched.
  $legacyImage = ''
  try {
    $actions = @($task.Actions)
    if ($actions.Count -ne 1) { throw 'Cannot verify the existing collector task action.' }
    $action = $actions[0]
    $config = [regex]::Escape((Join-Path $Directory 'logs\supervisor-collector.json'))
    $script = [regex]::Escape((Join-Path $Directory 'windows_collector.py'))
    if ($action.Arguments -notmatch ('(?:^|\s)-ConfigFile\s+"?' + $config + '"?\s*$')) {
      if ($action.Arguments -notmatch ('^\s*"?(?:windows_collector\.py|' + $script + ')"?\s*$') -or
          -not $action.WorkingDirectory -or [IO.Path]::GetFullPath($action.WorkingDirectory).TrimEnd('\') -ne $Directory.TrimEnd('\')) {
        throw 'Cannot verify that the existing collector action belongs to this installation.'
      }
      if ($action.Arguments -match '^\s*"?windows_collector\.py"?\s*$') { $legacyImage = $action.Execute }
    }
    $before = @(Get-McCollectorProcesses -Directory $Directory -LegacyImage $legacyImage)
  } finally {
    Stop-ScheduledTask -TaskName $TaskName -TaskPath '\' -ErrorAction Stop
  }
  $deadline = [DateTime]::UtcNow.AddSeconds(30)
  do {
    $now = Get-McTask -TaskName $TaskName
    if (-not $now -or $now.Settings.Enabled) { throw 'The existing collector task is no longer disabled.' }
    $still = @(Get-McCollectorProcesses -Directory $Directory -LegacyImage $legacyImage)
    foreach ($p in $before) {
      $current = Get-CimInstance Win32_Process -Filter "ProcessId=$([int]$p.ProcessId)" -ErrorAction Stop
      if ($current -and (!$current.CreationDate -or $current.CreationDate -eq $p.CreationDate)) { $still += $current }
    }
    if ($now.State -notin @('Running', 'Queued') -and $still.Count -eq 0) { return }
    Start-Sleep -Milliseconds 400
  } while ([DateTime]::UtcNow -lt $deadline)
  throw 'The previous collector or a possible descendant is still running. The task remains disabled; identify and stop the old collector before retrying.'
}
