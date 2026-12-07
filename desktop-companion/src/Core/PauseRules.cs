using System;
using System.Collections.Generic;
using System.IO;

namespace MissionControlCompanion.Core
{
    public enum PauseReason { None, HiddenByUser, Away, FullScreen, HeavyApp }

    /// <summary>What is in front, gathered by the app from Win32 calls; plain data so the rules can be tested.</summary>
    public sealed class ForegroundInfo
    {
        /// <summary>Process image name, for example "Resolve.exe". Null when it could not be read.</summary>
        public string ProcessName;
        public string ClassName;
        public RectI WindowRect;
        /// <summary>The visible frame from DWM (DWMWA_EXTENDED_FRAME_BOUNDS), without invisible resize borders. Empty if unknown.</summary>
        public RectI FrameRect;
        /// <summary>The window has a title bar (WS_CAPTION).</summary>
        public bool HasCaption;
        /// <summary>The window is maximised (WS_MAXIMIZE).</summary>
        public bool IsMaximized;
        /// <summary>The full bounds (not the work area) of the monitor holding the window.</summary>
        public RectI MonitorBounds;
        public bool IsOwnProcess;
        /// <summary>SHQueryUserNotificationState: 1 not present, 2 busy, 3 D3D full screen, 4 presentation, 5 normal.</summary>
        public int NotificationState = 5;
    }

    public struct PauseDecision
    {
        public PauseReason Reason;
        public string Detail;
        public bool Paused { get { return Reason != PauseReason.None; } }
        public string Text
        {
            get
            {
                switch (Reason)
                {
                    case PauseReason.HiddenByUser: return "Hidden";
                    case PauseReason.Away: return "Paused: screen locked or away";
                    case PauseReason.FullScreen: return "Paused: a full-screen app is in front";
                    case PauseReason.HeavyApp: return "Paused: " + Detail + " is in front";
                    default: return "";
                }
            }
        }
    }

    public static class PauseRules
    {
        /// <summary>The desktop and taskbar can cover a whole monitor without being a full-screen app.</summary>
        static readonly HashSet<string> ShellClasses = new HashSet<string>(StringComparer.Ordinal)
        {
            "Progman", "WorkerW", "Shell_TrayWnd", "Shell_SecondaryTrayWnd",
        };

        public const int QunsNotPresent = 1, QunsBusy = 2, QunsD3DFullScreen = 3, QunsPresentation = 4;

        public static PauseDecision Decide(ForegroundInfo fg, IList<string> heavyApps, bool pauseOnFullScreen, bool hiddenByUser)
        {
            var d = new PauseDecision();
            if (hiddenByUser) { d.Reason = PauseReason.HiddenByUser; return d; }
            if (fg == null) return d;
            if (fg.NotificationState == QunsNotPresent) { d.Reason = PauseReason.Away; return d; }
            // Our own panel or tray menu in front never pauses us.
            if (fg.IsOwnProcess) return d;
            var heavy = MatchHeavy(fg.ProcessName, heavyApps);
            if (heavy != null) { d.Reason = PauseReason.HeavyApp; d.Detail = heavy; return d; }
            if (!pauseOnFullScreen) return d;
            // Exclusive Direct3D full screen is reported by Windows itself and needs no window check.
            if (fg.NotificationState == QunsD3DFullScreen) { d.Reason = PauseReason.FullScreen; return d; }
            // "Busy" and presentation mode count only when the window in front really covers its monitor.
            if ((fg.NotificationState == QunsBusy || fg.NotificationState == QunsPresentation) && CoversMonitor(fg)) { d.Reason = PauseReason.FullScreen; return d; }
            if (IsFullScreenWindow(fg)) d.Reason = PauseReason.FullScreen;
            return d;
        }

        static RectI Frame(ForegroundInfo fg) { return fg.FrameRect.IsEmpty ? fg.WindowRect : fg.FrameRect; }

        /// <summary>The visible frame covers the whole monitor (and the window is not the desktop or taskbar).</summary>
        public static bool CoversMonitor(ForegroundInfo fg)
        {
            if (fg.ClassName != null && ShellClasses.Contains(fg.ClassName)) return false;
            var frame = Frame(fg);
            if (fg.MonitorBounds.IsEmpty || frame.IsEmpty) return false;
            return frame.Covers(fg.MonitorBounds);
        }

        /// <summary>
        /// A full-screen window: its visible frame covers the monitor, and it either has no title bar, or (not maximised)
        /// exactly matches the monitor. An ordinary maximised window never counts, even with an auto-hiding taskbar.
        /// </summary>
        public static bool IsFullScreenWindow(ForegroundInfo fg)
        {
            if (!CoversMonitor(fg)) return false;
            if (!fg.HasCaption) return true;
            if (fg.IsMaximized) return false;
            var f = Frame(fg);
            var m = fg.MonitorBounds;
            return f.X == m.X && f.Y == m.Y && f.W == m.W && f.H == m.H;
        }

        /// <summary>Case-insensitive match on the image name, with or without ".exe" in the setting.</summary>
        public static string MatchHeavy(string processName, IList<string> heavyApps)
        {
            if (string.IsNullOrEmpty(processName) || heavyApps == null) return null;
            string name = Path.GetFileName(processName);
            string bare = Path.GetFileNameWithoutExtension(name);
            foreach (var h in heavyApps)
            {
                if (string.IsNullOrWhiteSpace(h)) continue;
                string want = h.Trim();
                if (string.Equals(want, name, StringComparison.OrdinalIgnoreCase)) return name;
                if (!want.EndsWith(".exe", StringComparison.OrdinalIgnoreCase) && string.Equals(want, bare, StringComparison.OrdinalIgnoreCase)) return name;
            }
            return null;
        }
    }
}
