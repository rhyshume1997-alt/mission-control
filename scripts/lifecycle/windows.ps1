<#
  Test helper for scripts/lifecycle-task-test.mjs. One JSON line out.
    -Pids 1,2,3          the top-level windows (visible or hidden) owned by those processes; add -Close to send them WM_CLOSE
#>
param([string]$Pids = '', [switch]$Close, [int]$ConsolePid = 0)
Add-Type -TypeDefinition @'
using System; using System.Collections.Generic; using System.Runtime.InteropServices; using System.Text;
public static class McWin {
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool AttachConsole(uint processId);
  [DllImport("kernel32.dll")] static extern bool FreeConsole();
  public static int ConsoleAttachment(uint processId) {
    FreeConsole();
    if (!AttachConsole(processId)) return Marshal.GetLastWin32Error();
    FreeConsole();
    return 0;
  }
  delegate bool EnumProc(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc p, IntPtr l);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassNameW(IntPtr h, StringBuilder b, int n);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowTextW(IntPtr h, StringBuilder b, int n);
  [DllImport("user32.dll")] static extern bool PostMessage(IntPtr h, uint m, IntPtr w, IntPtr l);
  public static List<string> Windows(HashSet<int> owners, bool close) {
    var result = new List<string>();
    EnumWindows((h, l) => {
      uint pid; GetWindowThreadProcessId(h, out pid);
      if (!owners.Contains((int)pid)) return true;
      bool visible = IsWindowVisible(h);
      var c = new StringBuilder(256); GetClassNameW(h, c, 256);
      var t = new StringBuilder(256); GetWindowTextW(h, t, 256);
      result.Add(h.ToInt64() + "\t" + pid + "\t" + c + "\t" + visible + "\t" + t);
      if (close) PostMessage(h, 0x0010, IntPtr.Zero, IntPtr.Zero);
      return true; }, IntPtr.Zero);
    return result;
  }
}
'@
function ConvertTo-Rows($lines) { @(foreach ($w in $lines) { $h, $p, $c, $v, $t = $w -split "`t", 5; [pscustomobject]@{ hwnd = [long]$h; pid = [int]$p; class = $c; visible = ($v -eq 'True'); title = $t } }) }
if ($ConsolePid) {
  $stdout = [Console]::Out
  $result = [McWin]::ConsoleAttachment($ConsolePid)
  $stdout.WriteLine($result)
  return
}
$set = New-Object 'System.Collections.Generic.HashSet[int]'
foreach ($i in ($Pids -split ',' | Where-Object { $_ })) { [void]$set.Add([int]$i) }
ConvertTo-Json -InputObject @(ConvertTo-Rows ([McWin]::Windows($set, [bool]$Close))) -Compress
