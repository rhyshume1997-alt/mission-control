<#
  Test helper for scripts/lifecycle-task-test.mjs. One JSON line out.
    -Pids 1,2,3          the top-level windows (visible or hidden) owned by those processes; add -Close to send them WM_CLOSE
    -AllVisible          every visible top-level window: hwnd, pid, class, title
    -CloseHwnds 12,34    send WM_CLOSE (what the X button sends) to exactly those windows
#>
param([string]$Pids = '', [switch]$Close, [switch]$AllVisible, [string]$CloseHwnds = '')
Add-Type -TypeDefinition @'
using System; using System.Collections.Generic; using System.Runtime.InteropServices; using System.Text;
public static class McWin {
  delegate bool EnumProc(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc p, IntPtr l);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassNameW(IntPtr h, StringBuilder b, int n);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowTextW(IntPtr h, StringBuilder b, int n);
  [DllImport("user32.dll")] static extern bool PostMessage(IntPtr h, uint m, IntPtr w, IntPtr l);
  public static List<string> Windows(HashSet<int> owners, bool visibleOnly, bool close) {
    var result = new List<string>();
    EnumWindows((h, l) => {
      uint pid; GetWindowThreadProcessId(h, out pid);
      if (owners != null && !owners.Contains((int)pid)) return true;
      bool visible = IsWindowVisible(h);
      if (visibleOnly && !visible) return true;
      var c = new StringBuilder(256); GetClassNameW(h, c, 256);
      var t = new StringBuilder(256); GetWindowTextW(h, t, 256);
      result.Add(h.ToInt64() + "\t" + pid + "\t" + c + "\t" + visible + "\t" + t);
      if (close) PostMessage(h, 0x0010, IntPtr.Zero, IntPtr.Zero);
      return true; }, IntPtr.Zero);
    return result;
  }
  public static void CloseExact(long[] hwnds) { foreach (var h in hwnds) PostMessage(new IntPtr(h), 0x0010, IntPtr.Zero, IntPtr.Zero); }
}
'@
function ConvertTo-Rows($lines) { @(foreach ($w in $lines) { $h, $p, $c, $v, $t = $w -split "`t", 5; [pscustomobject]@{ hwnd = [long]$h; pid = [int]$p; class = $c; visible = ($v -eq 'True'); title = $t } }) }
if ($CloseHwnds) {
  [McWin]::CloseExact([long[]]($CloseHwnds -split ',' | Where-Object { $_ }))
  '[]'
} elseif ($AllVisible) {
  ConvertTo-Json -InputObject (ConvertTo-Rows ([McWin]::Windows($null, $true, $false))) -Compress
} else {
  $set = New-Object 'System.Collections.Generic.HashSet[int]'
  foreach ($i in ($Pids -split ',' | Where-Object { $_ })) { [void]$set.Add([int]$i) }
  ConvertTo-Json -InputObject (ConvertTo-Rows ([McWin]::Windows($set, $false, [bool]$Close))) -Compress
}
