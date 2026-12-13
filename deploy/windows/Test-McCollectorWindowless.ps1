<#
Runs only uniquely-named disposable interactive tasks with an offline fixture.
-CompareLegacy may open a brief console on the current desktop.
#>
[CmdletBinding()]
param([switch]$CompareLegacy)
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'McLifecycle.ps1')
$python = (& python.exe -c "import sys; print(sys.executable)").Trim()
if ($LASTEXITCODE -ne 0 -or -not (Test-Path -LiteralPath $python -PathType Leaf)) {
  throw 'A native Windows Python interpreter is required.'
}
$pythonw = Join-Path (Split-Path -Parent $python) 'pythonw.exe'
if (-not (Test-Path -LiteralPath $pythonw -PathType Leaf)) { throw 'pythonw.exe is missing.' }
$testId = 'MC-Lifecycle-Test-Windowless-' + [Guid]::NewGuid().ToString('N')
$root = Join-Path ([IO.Path]::GetTempPath()) $testId
$ownerId = [Security.Principal.WindowsIdentity]::GetCurrent().Name
$principal = New-ScheduledTaskPrincipal -UserId $ownerId -LogonType Interactive -RunLevel Limited
$settings = New-ScheduledTaskSettingsSet -ExecutionTimeLimit (New-TimeSpan -Minutes 3)
$script = @"
import ctypes, json, os, pathlib, subprocess, sys, time
child = subprocess.Popen(
    [sys.executable, "-c", "import time; time.sleep(110)"],
    creationflags=subprocess.CREATE_NO_WINDOW,
)
pathlib.Path("probe.json").write_text(json.dumps({
    "ownConsole": bool(ctypes.windll.kernel32.GetConsoleWindow()),
    "ownPid": os.getpid(),
    "childPid": child.pid,
}), encoding="utf-8")
time.sleep(110)
"@

Add-Type -TypeDefinition @"
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;
public static class McProbeWindows {
  delegate bool EnumCallback(IntPtr h, IntPtr state);
  [DllImport("user32.dll")] static extern bool EnumWindows(EnumCallback cb, IntPtr state);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr h, StringBuilder name, int size);
  public static string[] VisibleConsoles() {
    var found = new List<string>();
    EnumWindows((h, s) => {
      if (IsWindowVisible(h)) {
        var name = new StringBuilder(256);
        GetClassName(h, name, name.Capacity);
        if (name.ToString() == "ConsoleWindowClass" || name.ToString().StartsWith("CASCADIA", StringComparison.OrdinalIgnoreCase)) {
          uint pid; GetWindowThreadProcessId(h, out pid);
          found.Add(pid + ":" + h.ToInt64());
        }
      }
      return true;
    }, IntPtr.Zero);
    return found.ToArray();
  }
}
"@
function Wait-ForProbe([string]$Directory, [string[]]$PreexistingWindows) {
  $deadline = [DateTime]::UtcNow.AddSeconds(42)
  $path = Join-Path $Directory 'probe.json'
  $seen = @{}
  $record = $null
  $newWindows = @{}
  while ([DateTime]::UtcNow -lt $deadline) {
    foreach ($window in [McProbeWindows]::VisibleConsoles()) { if ($window -notin $PreexistingWindows) { $newWindows[$window]=$true } }
    foreach ($p in @(Get-McCollectorProcesses -Directory $Directory)) {
      $seen[[int]$p.ProcessId] = $p
    }
    if (Test-Path -LiteralPath $path) {
      try { $record = Get-Content -Raw -LiteralPath $path | ConvertFrom-Json } catch {}
      if ($null -ne $record) { break }
    }
    Start-Sleep -Milliseconds 70
  }
  if ($null -eq $record) { throw 'The synthetic collector did not start.' }
  $live = @(Get-McCollectorProcesses -Directory $Directory)
  foreach ($p in $live) { $seen[[int]$p.ProcessId] = $p }
  if (-not $seen.ContainsKey([int]$record.ownPid) -or -not $seen.ContainsKey([int]$record.childPid)) {
    throw 'Could not verify both synthetic descendants.'
  }
  $hosts = @($seen.Values | Where-Object { $_.Name -match '^(conhost|OpenConsole|WindowsTerminal)\.exe$' })
  [pscustomobject]@{Live=$live;Probe=$record;ConsoleHosts=$hosts.Count;NewConsoleWindows=$newWindows.Count;ConsoleParents=@(foreach($hostProc in $hosts){if($seen.ContainsKey([int]$hostProc.ParentProcessId)){$seen[[int]$hostProc.ParentProcessId].Name}else{"unknown"}})}
}

function Invoke-StartupCheck([bool]$Windowless) {
  $kind = if($Windowless){'candidate'}else{'legacy'}
  $name = "$testId-$kind"
  $directory = Join-Path $root $kind
  if (Get-McTask $name) { throw 'Refusing to touch an existing task.' }
  $created = $false
  try {
    New-Item -ItemType Directory -Path $directory -Force | Out-Null
    Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'mc-supervisor.ps1') -Destination $directory
    $launcher = Join-Path $directory 'mc-collector-launcher.pyw'
    Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'mc-collector-launcher.pyw') -Destination $launcher
    $supervisor = Join-Path $directory 'mc-supervisor.ps1'
    $fixture = Join-Path $directory 'windows_collector.py'
    [IO.File]::WriteAllText($fixture, $script)
    $argsForAction = @{
      Name='collector'; Exe=$python; Arguments=('"{0}"' -f $fixture); WorkingDirectory=$directory
      SupervisorScript=$supervisor; StateDirectory=(Join-Path $directory 'logs')
    }
    if ($Windowless) { $argsForAction.WindowlessPython=$pythonw; $argsForAction.WindowlessLauncher=$launcher }
    $action = New-McSupervisedAction @argsForAction
    Register-ScheduledTask -TaskName $name -TaskPath '\' -Action $action -Principal $principal -Settings $settings | Out-Null
    $created = $true
    $count = if($Windowless){2}else{1}
    for ($attempt=1; $attempt -le $count; $attempt++) {
      $probePath=Join-Path $directory 'probe.json'
      if (Test-Path -LiteralPath $probePath) { Remove-Item -LiteralPath $probePath -ErrorAction Stop }
      Enable-ScheduledTask -TaskName $name -TaskPath '\' | Out-Null
      $existingWindows = @([McProbeWindows]::VisibleConsoles())
      Start-ScheduledTask -TaskName $name -TaskPath '\'
      $result = Wait-ForProbe $directory $existingWindows
      $launchers = @($result.Live | Where-Object { $_.Name -like 'python*w.exe' }).Count
      $supervisors = @($result.Live | Where-Object Name -eq 'powershell.exe').Count
      $bootstrapEvidence = $false
      if ($Windowless) {
        $bootstrapEvidence = [bool](Select-String -Path (Join-Path $directory 'logs\supervisor-collector.log') -SimpleMatch 'no console; kill-on-close job active')
        [pscustomobject]@{Bootstrap=$bootstrapEvidence;ConsoleHosts=$result.ConsoleHosts;Parents=$result.ConsoleParents;ChildHasConsole=$result.Probe.ownConsole;Images=@($result.Live|ForEach-Object Name);Launchers=$launchers;Supervisors=$supervisors}|ConvertTo-Json -Compress
        if (-not $bootstrapEvidence -or $result.NewConsoleWindows -ne 0 -or $result.Probe.ownConsole -or
            $launchers -ne 1 -or $supervisors -ne 0) { throw 'The candidate did not start as one console-free supervised tree.' }
      }
      Stop-McCollectorTask -TaskName $name -Directory $directory
      foreach ($p in $result.Live) {
        $found = Get-CimInstance Win32_Process -Filter "ProcessId=$([int]$p.ProcessId)"
        if ($found -and $found.CreationDate -eq $p.CreationDate) { throw 'A member of the stopped tree survived.' }
      }
      [pscustomobject]@{
        Mode=$kind; Attempt=$attempt; ConsoleHostsObserved=$result.ConsoleHosts; NewVisibleConsoles=$result.NewConsoleWindows
        BootstrapJobProved=$bootstrapEvidence; ChildHasConsole=$result.Probe.ownConsole
        DescendantsVerified=$result.Live.Count; Remaining=0
      } | ConvertTo-Json -Compress
    }
  } finally {
    if ($created) {
      Stop-McCollectorTask -TaskName $name -Directory $directory
      Unregister-ScheduledTask -TaskName $name -TaskPath '\' -Confirm:$false
    }
  }
}
if ($CompareLegacy) { Invoke-StartupCheck $false }
Invoke-StartupCheck $true
