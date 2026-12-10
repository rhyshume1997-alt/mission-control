using System;
using System.Collections.Generic;
using System.IO;
using System.Text;
using Microsoft.Win32;
using MissionControlCompanion.Core;

namespace MissionControlCompanion
{
    /// <summary>Reads the top-level windows (topmost first) as plain data for World.Ledges. Reads only; changes nothing.</summary>
    static class WindowScan
    {
        public static List<WinInfo> Read(uint ownPid, bool frameIsPhysical)
        {
            var list = new List<WinInfo>();
            var cls = new StringBuilder(256);
            Native.EnumWindowsProc proc = (hwnd, l) =>
            {
                if (list.Count >= 400) return false;
                if (!Native.IsWindowVisible(hwnd)) return true;
                var w = new WinInfo();
                w.Id = hwnd.ToInt64();
                uint pid;
                Native.GetWindowThreadProcessId(hwnd, out pid);
                w.OwnProcess = pid == ownPid;
                cls.Length = 0;
                Native.GetClassName(hwnd, cls, cls.Capacity);
                w.ClassName = cls.ToString();
                int style = Native.GetWindowLong(hwnd, Native.GWL_STYLE), ex = Native.GetWindowLong(hwnd, Native.GWL_EXSTYLE);
                w.HasCaption = (style & Native.WS_CAPTION) == Native.WS_CAPTION;
                w.Maximised = (style & Native.WS_MAXIMIZE) != 0;
                w.ToolWindow = (ex & Native.WS_EX_TOOLWINDOW) != 0;
                w.Topmost = (ex & Native.WS_EX_TOPMOST) != 0;
                w.AppWindow = (ex & Native.WS_EX_APPWINDOW) != 0 || Native.GetWindow(hwnd, Native.GW_OWNER) == IntPtr.Zero;
                w.Minimised = Native.IsIconic(hwnd);
                w.Visible = true;
                w.Cloaked = Native.IsCloaked(hwnd);
                var frame = frameIsPhysical ? Native.FrameBounds(hwnd) : new RectI();
                if (frame.IsEmpty)
                {
                    Native.RECT r;
                    if (Native.GetWindowRect(hwnd, out r)) frame = new RectI(r.Left, r.Top, r.Right - r.Left, r.Bottom - r.Top);
                }
                w.Frame = frame;
                list.Add(w);
                return true;
            };
            Native.EnumWindows(proc, IntPtr.Zero);
            GC.KeepAlive(proc);
            return list;
        }
    }

    /// <summary>
    /// Start with Windows for the current user only: our one value under HKCU\...\Run. Reads the user's Startup folder to
    /// avoid a duplicate. Never needs administrator rights and never touches HKLM.
    /// </summary>
    static class AutostartStore
    {
        const string RunKey = @"Software\Microsoft\Windows\CurrentVersion\Run";
        const string ApprovedKey = @"Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run";

        public static Dictionary<string, string> RunValues()
        {
            var d = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
            using (var k = Registry.CurrentUser.OpenSubKey(RunKey))
            {
                if (k == null) return d;
                foreach (var name in k.GetValueNames())
                {
                    var v = k.GetValue(name) as string;
                    if (v != null) d[name] = v;
                }
            }
            return d;
        }

        /// <summary>Startup-folder shortcuts and their targets (read through the Windows Script Host shell object).</summary>
        public static List<KeyValuePair<string, string>> StartupShortcuts()
        {
            var list = new List<KeyValuePair<string, string>>();
            string folder = Environment.GetFolderPath(Environment.SpecialFolder.Startup);
            if (string.IsNullOrEmpty(folder) || !Directory.Exists(folder)) return list;
            Type shellType = Type.GetTypeFromProgID("WScript.Shell");
            if (shellType == null) return list;
            object shell = null;
            try
            {
                shell = Activator.CreateInstance(shellType);
                foreach (var lnk in Directory.GetFiles(folder, "*.lnk"))
                {
                    try
                    {
                        object sc = shellType.InvokeMember("CreateShortcut", System.Reflection.BindingFlags.InvokeMethod, null, shell, new object[] { lnk });
                        var target = sc.GetType().InvokeMember("TargetPath", System.Reflection.BindingFlags.GetProperty, null, sc, null) as string;
                        System.Runtime.InteropServices.Marshal.FinalReleaseComObject(sc);
                        if (target != null) list.Add(new KeyValuePair<string, string>(Path.GetFileName(lnk), "\"" + target + "\""));
                    }
                    catch (Exception) { }
                }
            }
            catch (Exception) { }
            finally { if (shell != null) System.Runtime.InteropServices.Marshal.FinalReleaseComObject(shell); }
            return list;
        }

        /// <summary>True when Task Manager's "Startup apps" has our Run value switched off (it then does not start).</summary>
        public static bool DisabledInTaskManager()
        {
            using (var k = Registry.CurrentUser.OpenSubKey(ApprovedKey))
            {
                var v = k == null ? null : k.GetValue(Autostart.ValueName) as byte[];
                return v != null && v.Length > 0 && (v[0] & 1) == 1;
            }
        }

        public static bool IsOn() { return Autostart.IsOn(RunValues(), StartupShortcuts()); }

        public static AutostartPlan Apply(string exePath, bool want)
        {
            var plan = Autostart.Plan(RunValues(), StartupShortcuts(), exePath, want);
            using (var k = Registry.CurrentUser.CreateSubKey(RunKey))
            {
                if (plan.RemoveOurs) k.DeleteValue(Autostart.ValueName, false);
                if (plan.Write != null) k.SetValue(Autostart.ValueName, plan.Write, RegistryValueKind.String);
            }
            if (want && plan.Write != null && DisabledInTaskManager())
                plan.Note = "Added, but Task Manager's Startup apps has it switched off; switch it on there.";
            return plan;
        }
    }
}
