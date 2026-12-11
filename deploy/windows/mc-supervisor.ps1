<#
  Mission Control process supervisor (Windows). Shared by the desktop worker and the Windows collector.

  A scheduled task runs THIS script, never the worker or collector directly:

    powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -WindowStyle Hidden -File mc-supervisor.ps1 -ConfigFile <supervisor.json>

  What it guarantees, using nothing but Windows itself:

  1. Everything it starts lives in a Windows Job Object set to kill on close. The script puts ITSELF in the job before it
     starts anything, so every descendant is a member from its first instruction (no race), and the job's only handle is
     this process's. When this process ends for any reason (Stop-ScheduledTask, End Task, crash, sign-out), Windows ends the
     whole tree, including the executors the worker started. Nothing is left holding the log or the lock.
  2. One supervisor per name. A named mutex (released by Windows the moment the owner dies, so it is never stale) stops a
     second copy; a restart waits for the old one to finish dying instead of racing it.
  3. No console to close. The script frees its own console straight away, and the child is started with no window of its own, so
     closing a console window, or logging off the window's owner, cannot reach the background process.

  It never kills by name or by image and never touches a process it did not start.

  The configuration file is JSON: { "name": "worker", "exe": "C:\\...\\cmd.exe", "arguments": "...", "workingDirectory": "...",
  "logDirectory": "...", "lockWaitSeconds": 30 }. `exe` must be an absolute path. `arguments` is the child's raw command line.
#>
[CmdletBinding()]
param([Parameter(Mandatory = $true)][string]$ConfigFile)
$ErrorActionPreference = 'Stop'

# Exit codes: 0/child's own = ran; 2 = bad configuration; 3 = another supervisor with this name is running; 4 = no job object.
$cfg = Get-Content -LiteralPath $ConfigFile -Raw | ConvertFrom-Json
$name = [string]$cfg.name
$logDir = if ($cfg.logDirectory) { [string]$cfg.logDirectory } else { Split-Path -Parent $ConfigFile }
New-Item -ItemType Directory -Force -Path $logDir | Out-Null
$logFile = Join-Path $logDir "supervisor-$name.log"
function Write-SupervisorLog([string]$text) {
  # Appends, never throws: there may be no console to write to, and the log is advisory.
  try { Add-Content -LiteralPath $logFile -Value ("{0} [{1}] {2}" -f (Get-Date).ToString('o'), $PID, $text) } catch { }
}

if ($name -notmatch '^[A-Za-z0-9._-]{1,40}$' -or -not [IO.Path]::IsPathRooted([string]$cfg.exe) -or -not (Test-Path -LiteralPath ([string]$cfg.exe) -PathType Leaf)) {
  Write-SupervisorLog "bad configuration (name or exe)"
  exit 2
}

Add-Type -TypeDefinition @'
using System;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
public static class McJob {
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)] static extern IntPtr CreateJobObjectW(IntPtr attributes, string jobName);
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool SetInformationJobObject(IntPtr job, int infoClass, IntPtr info, int length);
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool AssignProcessToJobObject(IntPtr job, IntPtr process);
  [DllImport("kernel32.dll")] static extern IntPtr GetCurrentProcess();
  [DllImport("kernel32.dll")] public static extern bool FreeConsole();
  [StructLayout(LayoutKind.Sequential)] struct BASIC { public long PerProcessUserTimeLimit; public long PerJobUserTimeLimit; public uint LimitFlags; public UIntPtr MinimumWorkingSetSize; public UIntPtr MaximumWorkingSetSize; public uint ActiveProcessLimit; public UIntPtr Affinity; public uint PriorityClass; public uint SchedulingClass; }
  [StructLayout(LayoutKind.Sequential)] struct IOC { public ulong a, b, c, d, e, f; }
  [StructLayout(LayoutKind.Sequential)] struct EXTENDED { public BASIC Basic; public IOC Io; public UIntPtr ProcessMemoryLimit; public UIntPtr JobMemoryLimit; public UIntPtr PeakProcessMemoryUsed; public UIntPtr PeakJobMemoryUsed; }
  public static int Run(ProcessStartInfo startInfo, string outputFile, Action<int> started) {
    bool capture = !String.IsNullOrEmpty(outputFile);
    startInfo.RedirectStandardOutput = capture;
    startInfo.RedirectStandardError = capture;
    using (var writer = capture ? new StreamWriter(new FileStream(outputFile, FileMode.Append, FileAccess.Write, FileShare.ReadWrite)) : null)
    using (var child = new Process { StartInfo = startInfo }) {
      if (writer != null) {
        writer.AutoFlush = true;
        DataReceivedEventHandler append = (sender, line) => {
          if (line.Data != null) lock (writer) writer.WriteLine(line.Data);
        };
        child.OutputDataReceived += append;
        child.ErrorDataReceived += append;
      }
      child.Start();
      if (capture) {
        child.BeginOutputReadLine();
        child.BeginErrorReadLine();
      }
      started(child.Id);
      // A descendant can inherit the pipes. Wait for the child process, independently of pipe EOF.
      while (!child.WaitForExit(Int32.MaxValue)) { }
      return child.ExitCode;
    }
  }
  static IntPtr job = IntPtr.Zero; // Held for the life of this process. The only handle to the job: closing it ends the tree.
  /// <summary>Creates a kill-on-close job and puts the calling process in it. Returns "ok" or a description of what failed.</summary>
  public static string EnterKillOnCloseJob() {
    job = CreateJobObjectW(IntPtr.Zero, null);
    if (job == IntPtr.Zero) return "CreateJobObject failed: " + Marshal.GetLastWin32Error();
    EXTENDED info = new EXTENDED();
    info.Basic.LimitFlags = 0x2000; // JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
    int length = Marshal.SizeOf(typeof(EXTENDED));
    IntPtr buffer = Marshal.AllocHGlobal(length);
    try {
      Marshal.StructureToPtr(info, buffer, false);
      if (!SetInformationJobObject(job, 9, buffer, length)) return "SetInformationJobObject failed: " + Marshal.GetLastWin32Error();
    } finally { Marshal.FreeHGlobal(buffer); }
    if (!AssignProcessToJobObject(job, GetCurrentProcess())) return "AssignProcessToJobObject failed: " + Marshal.GetLastWin32Error();
    return "ok";
  }
}
'@

# One supervisor per name. A restart that arrives while the previous tree is still dying waits for it.
$wait = if ($cfg.lockWaitSeconds) { [int]$cfg.lockWaitSeconds } else { 30 }
$sha = [Security.Cryptography.SHA256]::Create()
try {
  $scope = [Convert]::ToBase64String($sha.ComputeHash([Text.Encoding]::UTF8.GetBytes([IO.Path]::GetFullPath($logDir).ToUpperInvariant()))).Replace('/', '_')
} finally { $sha.Dispose() }
$mutex = New-Object System.Threading.Mutex($false, "Local\MissionControl.Supervisor.$name.$scope")
$owned = $false
try { $owned = $mutex.WaitOne([TimeSpan]::FromSeconds($wait)) } catch [System.Threading.AbandonedMutexException] { $owned = $true }
if (-not $owned) {
  Write-SupervisorLog "another supervisor named '$name' is running; this one is exiting"
  exit 3
}

try {
  $entered = [McJob]::EnterKillOnCloseJob()
  if ($entered -ne 'ok') {
    # Fail closed: without the job the guarantee would be a lie.
    Write-SupervisorLog "cannot start: $entered"
    exit 4
  }
  # No console of our own from here on: closing the window that started this script cannot reach us or the child.
  [void][McJob]::FreeConsole()

  $psi = New-Object System.Diagnostics.ProcessStartInfo
  $psi.FileName = [string]$cfg.exe
  $psi.Arguments = [string]$cfg.arguments
  if ($cfg.workingDirectory) { $psi.WorkingDirectory = [string]$cfg.workingDirectory }
  $psi.UseShellExecute = $false
  $psi.CreateNoWindow = $true
  $code = [McJob]::Run($psi, [string]$cfg.outputFile, [Action[int]]{
    param([int]$childPid)
    Write-SupervisorLog "started '$name': child $childPid, kill-on-close job active"
  })
  Write-SupervisorLog "'$name' exited with code $code; ending anything it left behind"
  exit $code
} finally {
  try { $mutex.ReleaseMutex() } catch { }
  $mutex.Dispose()
}
