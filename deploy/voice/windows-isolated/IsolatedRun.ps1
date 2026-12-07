# Library: run one program inside a Windows AppContainer (no network capability, so the OS itself denies network and loopback),
# inside a Job Object (memory cap, CPU hard cap, one process, kill on close), with a clean environment block, a fixed working
# directory, a time limit, and a sampler that fails the run if the process ever owns a non-loopback TCP or UDP endpoint.
# Creating an AppContainer process fails (error 203) unless the environment block has LOCALAPPDATA, so it is set to the folder's own tmp.
# Needs no administrator rights and changes no Windows setting: it creates one per-user AppContainer profile and grants that
# profile access to ONE folder with icacls (the folder's owner can do that). It does not touch Defender or SmartScreen.
# Dot-source this file; it only defines functions. It is not run by itself.
Set-StrictMode -Version 2

if (-not ('MCIso' -as [type])) {
Add-Type -Language CSharp -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.Runtime.InteropServices;
using System.Text;

public static class MCIso {
  [StructLayout(LayoutKind.Sequential)] struct SECURITY_ATTRIBUTES { public int nLength; public IntPtr lpSecurityDescriptor; public int bInheritHandle; }
  [StructLayout(LayoutKind.Sequential)] struct SECURITY_CAPABILITIES { public IntPtr AppContainerSid; public IntPtr Capabilities; public uint CapabilityCount; public uint Reserved; }
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)] struct STARTUPINFO {
    public int cb; public string lpReserved; public string lpDesktop; public string lpTitle;
    public int dwX, dwY, dwXSize, dwYSize, dwXCountChars, dwYCountChars, dwFillAttribute, dwFlags;
    public short wShowWindow, cbReserved2; public IntPtr lpReserved2, hStdInput, hStdOutput, hStdError; }
  [StructLayout(LayoutKind.Sequential)] struct STARTUPINFOEX { public STARTUPINFO StartupInfo; public IntPtr lpAttributeList; }
  [StructLayout(LayoutKind.Sequential)] struct PROCESS_INFORMATION { public IntPtr hProcess, hThread; public int dwProcessId, dwThreadId; }
  [StructLayout(LayoutKind.Sequential)] struct IO_COUNTERS { public ulong a, b, c, d, e, f; }
  [StructLayout(LayoutKind.Sequential)] struct JOBOBJECT_BASIC_LIMIT_INFORMATION {
    public long PerProcessUserTimeLimit, PerJobUserTimeLimit; public uint LimitFlags; public UIntPtr MinimumWorkingSetSize, MaximumWorkingSetSize;
    public uint ActiveProcessLimit; public UIntPtr Affinity; public uint PriorityClass, SchedulingClass; }
  [StructLayout(LayoutKind.Sequential)] struct JOBOBJECT_EXTENDED_LIMIT_INFORMATION {
    public JOBOBJECT_BASIC_LIMIT_INFORMATION Basic; public IO_COUNTERS Io; public UIntPtr ProcessMemoryLimit, JobMemoryLimit, PeakProcessMemoryUsed, PeakJobMemoryUsed; }
  [StructLayout(LayoutKind.Sequential)] struct JOBOBJECT_CPU_RATE { public uint ControlFlags; public uint CpuRate; }
  [StructLayout(LayoutKind.Sequential)] struct JOBOBJECT_BASIC_ACCOUNTING {
    public long TotalUserTime, TotalKernelTime, ThisPeriodTotalUserTime, ThisPeriodTotalKernelTime;
    public uint TotalPageFaultCount, TotalProcesses, ActiveProcesses, TotalTerminatedProcesses; }

  [DllImport("userenv.dll", CharSet = CharSet.Unicode)] static extern int CreateAppContainerProfile(string name, string display, string desc, IntPtr caps, uint n, out IntPtr sid);
  [DllImport("userenv.dll", CharSet = CharSet.Unicode)] static extern int DeriveAppContainerSidFromAppContainerName(string name, out IntPtr sid);
  [DllImport("advapi32.dll", CharSet = CharSet.Unicode, SetLastError = true)] static extern bool ConvertSidToStringSid(IntPtr sid, out string s);
  [DllImport("advapi32.dll", CharSet = CharSet.Unicode, SetLastError = true)] static extern bool ConvertStringSidToSid(string s, out IntPtr sid);
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool InitializeProcThreadAttributeList(IntPtr list, int count, int flags, ref IntPtr size);
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool UpdateProcThreadAttribute(IntPtr list, uint flags, IntPtr attr, IntPtr value, IntPtr size, IntPtr prev, IntPtr ret);
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)] static extern bool CreateProcessW(string app, StringBuilder cmd, IntPtr pa, IntPtr ta, bool inherit, uint flags, IntPtr env, string cwd, ref STARTUPINFOEX si, out PROCESS_INFORMATION pi);
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)] static extern IntPtr CreateFileW(string path, uint access, uint share, ref SECURITY_ATTRIBUTES sa, uint disp, uint attrs, IntPtr t);
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)] static extern IntPtr CreateJobObjectW(IntPtr sa, string name);
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool SetInformationJobObject(IntPtr job, int cls, IntPtr info, int len);
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool QueryInformationJobObject(IntPtr job, int cls, IntPtr info, int len, IntPtr ret);
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool AssignProcessToJobObject(IntPtr job, IntPtr proc);
  [DllImport("kernel32.dll", SetLastError = true)] static extern uint ResumeThread(IntPtr t);
  [DllImport("kernel32.dll", SetLastError = true)] static extern uint WaitForSingleObject(IntPtr h, uint ms);
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool GetExitCodeProcess(IntPtr h, out uint code);
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool TerminateJobObject(IntPtr job, uint code);
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool CloseHandle(IntPtr h);
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool TerminateProcess(IntPtr h, uint code);

  public static string Profile(string name) {
    IntPtr sid;
    int hr = CreateAppContainerProfile(name, name, "Mission Control isolated voice test (no capabilities)", IntPtr.Zero, 0, out sid);
    if (hr == unchecked((int)0x800700B7)) hr = DeriveAppContainerSidFromAppContainerName(name, out sid);
    if (hr != 0) throw new Win32Exception(hr);
    string s; ConvertSidToStringSid(sid, out s); return s;
  }

  [DllImport("userenv.dll", CharSet = CharSet.Unicode)] static extern int DeleteAppContainerProfile(string name);
  public static int DeleteProfile(string name) { return DeleteAppContainerProfile(name); }
  public static string SidOf(string name) {
    IntPtr sid; int hr = DeriveAppContainerSidFromAppContainerName(name, out sid);
    if (hr != 0) return null;
    string s; ConvertSidToStringSid(sid, out s); return s;
  }

  public class Handle { public IntPtr Proc, Job; public int Pid; }

  // handle-list attribute 0x20002, security capabilities 0x20009
  public static Handle Launch(string exe, string cmdline, string cwd, string[] env, string outFile, string errFile, ulong memBytes, uint cpuRate, string sidString) {
    IntPtr sid; if (!ConvertStringSidToSid(sidString, out sid)) throw new Win32Exception(Marshal.GetLastWin32Error() == 0 ? 0 : Marshal.GetLastWin32Error(), "error " + Marshal.GetLastWin32Error() + " at step 1");
    var sa = new SECURITY_ATTRIBUTES { nLength = Marshal.SizeOf(typeof(SECURITY_ATTRIBUTES)), bInheritHandle = 1 };
    IntPtr hIn = CreateFileW("NUL", 0x80000000, 3, ref sa, 3, 0x80, IntPtr.Zero);
    IntPtr hOut = CreateFileW(outFile, 0x40000000, 1, ref sa, 2, 0x80, IntPtr.Zero);
    IntPtr hErr = CreateFileW(errFile, 0x40000000, 1, ref sa, 2, 0x80, IntPtr.Zero);
    if (hIn == (IntPtr)(-1) || hOut == (IntPtr)(-1) || hErr == (IntPtr)(-1)) throw new Win32Exception(Marshal.GetLastWin32Error() == 0 ? 0 : Marshal.GetLastWin32Error(), "error " + Marshal.GetLastWin32Error() + " at step 2");

    try {
    IntPtr caps = Marshal.AllocHGlobal(Marshal.SizeOf(typeof(SECURITY_CAPABILITIES)));
    Marshal.StructureToPtr(new SECURITY_CAPABILITIES { AppContainerSid = sid, Capabilities = IntPtr.Zero, CapabilityCount = 0 }, caps, false);
    IntPtr hlist = Marshal.AllocHGlobal(IntPtr.Size * 3);
    Marshal.WriteIntPtr(hlist, 0, hIn); Marshal.WriteIntPtr(hlist, IntPtr.Size, hOut); Marshal.WriteIntPtr(hlist, IntPtr.Size * 2, hErr);
    IntPtr size = IntPtr.Zero; InitializeProcThreadAttributeList(IntPtr.Zero, 2, 0, ref size);
    IntPtr attrs = Marshal.AllocHGlobal(size);
    if (!InitializeProcThreadAttributeList(attrs, 2, 0, ref size)) throw new Win32Exception(Marshal.GetLastWin32Error() == 0 ? 0 : Marshal.GetLastWin32Error(), "error " + Marshal.GetLastWin32Error() + " at step 3");
    if (!UpdateProcThreadAttribute(attrs, 0, (IntPtr)0x20009, caps, (IntPtr)Marshal.SizeOf(typeof(SECURITY_CAPABILITIES)), IntPtr.Zero, IntPtr.Zero)) throw new Win32Exception(Marshal.GetLastWin32Error() == 0 ? 0 : Marshal.GetLastWin32Error(), "error " + Marshal.GetLastWin32Error() + " at step 4");
    if (!UpdateProcThreadAttribute(attrs, 0, (IntPtr)0x20002, hlist, (IntPtr)(IntPtr.Size * 3), IntPtr.Zero, IntPtr.Zero)) throw new Win32Exception(Marshal.GetLastWin32Error() == 0 ? 0 : Marshal.GetLastWin32Error(), "error " + Marshal.GetLastWin32Error() + " at step 5");

    var si = new STARTUPINFOEX();
    si.StartupInfo.cb = Marshal.SizeOf(typeof(STARTUPINFOEX));
    si.StartupInfo.dwFlags = 0x100; // STARTF_USESTDHANDLES
    si.StartupInfo.hStdInput = hIn; si.StartupInfo.hStdOutput = hOut; si.StartupInfo.hStdError = hErr;
    si.lpAttributeList = attrs;

    string block = string.Join("\0", env) + "\0\0";
    IntPtr envPtr = Marshal.StringToHGlobalUni(block);
    PROCESS_INFORMATION pi;
    // CREATE_SUSPENDED | EXTENDED_STARTUPINFO_PRESENT | CREATE_UNICODE_ENVIRONMENT | CREATE_NO_WINDOW
    if (!CreateProcessW(exe, new StringBuilder(cmdline), IntPtr.Zero, IntPtr.Zero, true, 0x4u | 0x80000u | 0x400u | 0x08000000u, envPtr, cwd, ref si, out pi)) throw new Win32Exception(Marshal.GetLastWin32Error() == 0 ? 0 : Marshal.GetLastWin32Error(), "error " + Marshal.GetLastWin32Error() + " at step 6");

    IntPtr job = CreateJobObjectW(IntPtr.Zero, null);
    var ext = new JOBOBJECT_EXTENDED_LIMIT_INFORMATION();
    ext.Basic.LimitFlags = 0x8 | 0x100 | 0x200 | 0x2000; // active process, process memory, job memory, kill on close
    ext.Basic.ActiveProcessLimit = 1;
    ext.ProcessMemoryLimit = (UIntPtr)memBytes; ext.JobMemoryLimit = (UIntPtr)memBytes;
    IntPtr p = Marshal.AllocHGlobal(Marshal.SizeOf(typeof(JOBOBJECT_EXTENDED_LIMIT_INFORMATION)));
    Marshal.StructureToPtr(ext, p, false);
    if (!SetInformationJobObject(job, 9, p, Marshal.SizeOf(typeof(JOBOBJECT_EXTENDED_LIMIT_INFORMATION)))) { TerminateProcessSafe(pi); throw new Win32Exception(Marshal.GetLastWin32Error() == 0 ? 0 : Marshal.GetLastWin32Error(), "error " + Marshal.GetLastWin32Error() + " at step 7"); }
    var cpu = new JOBOBJECT_CPU_RATE { ControlFlags = 0x1 | 0x4, CpuRate = cpuRate }; // enable + hard cap; rate is hundredths of a percent of all CPUs
    IntPtr c = Marshal.AllocHGlobal(8); Marshal.StructureToPtr(cpu, c, false);
    if (!SetInformationJobObject(job, 15, c, 8)) { TerminateProcessSafe(pi); throw new Win32Exception(Marshal.GetLastWin32Error() == 0 ? 0 : Marshal.GetLastWin32Error(), "error " + Marshal.GetLastWin32Error() + " at step 8"); }
    if (!AssignProcessToJobObject(job, pi.hProcess)) { TerminateProcessSafe(pi); throw new Win32Exception(Marshal.GetLastWin32Error() == 0 ? 0 : Marshal.GetLastWin32Error(), "error " + Marshal.GetLastWin32Error() + " at step 9"); }
    ResumeThread(pi.hThread);
    CloseHandle(pi.hThread); CloseHandle(hIn); CloseHandle(hOut); CloseHandle(hErr);
    return new Handle { Proc = pi.hProcess, Job = job, Pid = pi.dwProcessId };
    } catch { CloseHandle(hIn); CloseHandle(hOut); CloseHandle(hErr); throw; }
  }
  static void TerminateProcessSafe(PROCESS_INFORMATION pi) { TerminateProcess(pi.hProcess, 1); CloseHandle(pi.hThread); CloseHandle(pi.hProcess); }

  public static bool Exited(Handle h, uint ms) { return WaitForSingleObject(h.Proc, ms) == 0; }
  public static uint ExitCode(Handle h) { uint c; GetExitCodeProcess(h.Proc, out c); return c; }
  public static void Kill(Handle h) { TerminateJobObject(h.Job, 1); }
  public static void Close(Handle h) { CloseHandle(h.Proc); CloseHandle(h.Job); }
  public static ulong PeakBytes(Handle h) {
    IntPtr p = Marshal.AllocHGlobal(Marshal.SizeOf(typeof(JOBOBJECT_EXTENDED_LIMIT_INFORMATION)));
    QueryInformationJobObject(h.Job, 9, p, Marshal.SizeOf(typeof(JOBOBJECT_EXTENDED_LIMIT_INFORMATION)), IntPtr.Zero);
    var r = (JOBOBJECT_EXTENDED_LIMIT_INFORMATION)Marshal.PtrToStructure(p, typeof(JOBOBJECT_EXTENDED_LIMIT_INFORMATION));
    return (ulong)r.PeakJobMemoryUsed;
  }
  public static double CpuSeconds(Handle h) {
    IntPtr p = Marshal.AllocHGlobal(Marshal.SizeOf(typeof(JOBOBJECT_BASIC_ACCOUNTING)));
    QueryInformationJobObject(h.Job, 1, p, Marshal.SizeOf(typeof(JOBOBJECT_BASIC_ACCOUNTING)), IntPtr.Zero);
    var r = (JOBOBJECT_BASIC_ACCOUNTING)Marshal.PtrToStructure(p, typeof(JOBOBJECT_BASIC_ACCOUNTING));
    return (r.TotalUserTime + r.TotalKernelTime) / 1e7;
  }
}
'@
}

function Test-LoopbackOnly {
  param([int]$ProcessId)
  # Returns a list of offending endpoints (empty when clean). Any TCP connection with a non-loopback remote address, and any
  # UDP endpoint not bound to loopback, is an offence. Listeners on loopback are tolerated (an AppContainer cannot create them anyway).
  $bad = @()
  $loop = '^(127\.|::1$|0\.0\.0\.0$|::$)'
  foreach ($c in @(Get-NetTCPConnection -OwningProcess $ProcessId -ErrorAction SilentlyContinue)) {
    if ($c.State -ne 'Listen' -and $c.RemoteAddress -notmatch $loop) { $bad += "tcp $($c.LocalAddress):$($c.LocalPort) -> $($c.RemoteAddress):$($c.RemotePort) $($c.State)" }
  }
  foreach ($u in @(Get-NetUDPEndpoint -OwningProcess $ProcessId -ErrorAction SilentlyContinue)) {
    if ($u.LocalAddress -notmatch '^(127\.|::1$)') { $bad += "udp $($u.LocalAddress):$($u.LocalPort)" }
  }
  return $bad
}

function Invoke-Isolated {
  [CmdletBinding()]
  param(
    [Parameter(Mandatory)][string]$Exe,           # absolute path, inside $Root
    [string[]]$Arguments = @(),
    [Parameter(Mandatory)][string]$Root,          # the dedicated folder: it is the working directory and the only place the program may touch
    [string[]]$WritableSubfolders = @('out','tmp'),
    [int]$TimeoutSeconds = 120,
    [int]$MemoryMB = 1024,
    [int]$CpuPercentOfMachine = 25,
    [string]$Name = 'mc-voice-iso',
    [string[]]$ExtraEnv = @()
  )
  $Root = (Resolve-Path -LiteralPath $Root).Path.TrimEnd('\')
  $Exe = (Resolve-Path -LiteralPath $Exe).Path
  if (-not $Exe.StartsWith($Root + '\', [StringComparison]::OrdinalIgnoreCase)) { throw "The program must live inside $Root" }
  $sid = [MCIso]::Profile($Name)
  # Read and execute for the whole folder, modify for the writable subfolders only. Nothing outside $Root is granted.
  & icacls $Root /grant ('*{0}:(OI)(CI)RX' -f $sid) | Out-Null
  foreach ($w in $WritableSubfolders) {
    New-Item -ItemType Directory -Force -Path (Join-Path $Root $w) | Out-Null
    & icacls (Join-Path $Root $w) /grant ('*{0}:(OI)(CI)M' -f $sid) | Out-Null
  }
  $tmp = Join-Path $Root 'tmp'
  $sys = $env:SystemRoot
  $envBlock = @("SystemRoot=$sys", "windir=$sys", "TEMP=$tmp", "TMP=$tmp", "LOCALAPPDATA=$tmp", "HF_HUB_OFFLINE=1", "HF_HOME=$tmp\hf", "RUST_BACKTRACE=0", "NO_PROXY=*") + $ExtraEnv | Sort-Object
  $quoted = ($Arguments | ForEach-Object { if ($_ -match '[\s"]') { '"' + ($_ -replace '"', '\"') + '"' } else { $_ } }) -join ' '
  $cmdline = ('"{0}" {1}' -f $Exe, $quoted).TrimEnd()
  $stdout = Join-Path $Root 'out\stdout.txt'; $stderr = Join-Path $Root 'out\stderr.txt'
  $rate = [uint32]([Math]::Max(1, [Math]::Min(100, $CpuPercentOfMachine)) * 100)
  $sw = [Diagnostics.Stopwatch]::StartNew()
  $h = [MCIso]::Launch($Exe, $cmdline, $Root, $envBlock, $stdout, $stderr, [uint64]$MemoryMB * 1MB, $rate, $sid)
  $samples = 0; $offences = @(); $reason = 'exited'
  try {
    while (-not [MCIso]::Exited($h, 200)) {
      $samples++
      $bad = @(Test-LoopbackOnly -ProcessId $h.Pid)
      if ($bad.Count) { $offences += $bad; $reason = 'network'; [MCIso]::Kill($h); break }
      if ($sw.Elapsed.TotalSeconds -gt $TimeoutSeconds) { $reason = 'timeout'; [MCIso]::Kill($h); break }
    }
    [void][MCIso]::Exited($h, 5000)
    $code = [MCIso]::ExitCode($h)
    $result = [pscustomobject]@{
      Reason = $reason; ExitCode = $code; WallSeconds = [Math]::Round($sw.Elapsed.TotalSeconds, 3)
      CpuSeconds = [Math]::Round([MCIso]::CpuSeconds($h), 3); PeakMemoryMB = [Math]::Round([MCIso]::PeakBytes($h) / 1MB, 1)
      NetworkSamples = $samples; NetworkOffences = $offences; Stdout = $stdout; Stderr = $stderr
      Failed = ($reason -ne 'exited' -or $offences.Count -gt 0)
    }
  } finally { [MCIso]::Close($h) }
  return $result
}

function Invoke-IsolatedCleanup {
  # Removes this profile's grants from the folder and everything under it, then deletes the AppContainer profile. Needs no administrator rights.
  param([Parameter(Mandatory)][string]$Root, [string]$Name = 'mc-voice-iso')
  $Root = (Resolve-Path -LiteralPath $Root).Path.TrimEnd('')
  $sid = [MCIso]::SidOf($Name)
  $removed = $false
  if ($sid) { & icacls $Root /remove ('*{0}' -f $sid) /T /C | Out-Null; $removed = $true }
  $hr = [MCIso]::DeleteProfile($Name)
  return [pscustomobject]@{ Profile = $Name; Sid = $sid; GrantsRemovedFrom = $(if ($removed) { $Root } else { $null }); DeleteProfileResult = ('0x{0:X8}' -f $hr) }
}
