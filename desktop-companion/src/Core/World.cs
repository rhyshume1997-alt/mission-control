using System;
using System.Collections.Generic;
using System.Linq;

namespace MissionControlCompanion.Core
{
    /// <summary>A top-level window as the app reads it (EnumWindows order: topmost first). Plain data, so it can be tested.</summary>
    public sealed class WinInfo
    {
        public long Id;
        /// <summary>DWM visible frame, physical pixels.</summary>
        public RectI Frame;
        public string ClassName;
        public bool Visible = true, Cloaked, Minimised, Maximised, ToolWindow, HasCaption = true, OwnProcess, Topmost;
        /// <summary>Shown in the taskbar and Alt+Tab (unowned, or WS_EX_APPWINDOW): an app window even without a title bar.</summary>
        public bool AppWindow;
    }

    /// <summary>
    /// Something a character can stand on: the floor (the top of the taskbar, i.e. the bottom of a monitor's work area,
    /// joined across monitors that sit side by side at the same height and scale) or the visible top edge of an
    /// application window (a "ledge"). Coordinates are absolute physical pixels; X0..X1 is where feet may be.
    /// </summary>
    public sealed class Surface
    {
        public bool IsFloor;
        /// <summary>The window a ledge belongs to (0 for floors).</summary>
        public long WindowId;
        /// <summary>The window's frame left edge when this ledge was computed, so a character can ride along as it moves.</summary>
        public int WindowX;
        public int Y, X0, X1;
        public double Scale;
        /// <summary>The work area of the monitor the surface is on (for the space above it).</summary>
        public RectI Work;
        public bool Contains(double x) { return x >= X0 && x <= X1; }
        public override string ToString() { return (IsFloor ? "floor" : "ledge " + WindowId) + " y=" + Y + " x=" + X0 + ".." + X1; }
    }

    public static class World
    {
        /// <summary>Window classes that are part of the shell, never ledges (and never full-screen apps).</summary>
        public static readonly HashSet<string> ShellClasses = new HashSet<string>(StringComparer.Ordinal)
        {
            "Progman", "WorkerW", "Shell_TrayWnd", "Shell_SecondaryTrayWnd", "NotifyIconOverflowWindow", "Windows.UI.Core.CoreWindow",
            "XamlExplorerHostIslandWindow", "TopLevelWindowForOverflowXamlIsland", "MultitaskingViewFrame", "ForegroundStaging",
            "Shell_InputSwitchTopLevelWindow", "TaskListThumbnailWnd", "#32768",
        };

        /// <summary>One floor per monitor, joined with neighbours that share the bottom edge and the scale.</summary>
        public static List<Surface> Floors(IList<ScreenInfo> screens, string monitors)
        {
            var usable = screens.Where(s => !s.Work.IsEmpty).ToList();
            if (monitors == "primary") usable = usable.Where(s => s.Primary).Take(1).ToList();
            var floors = usable.OrderBy(s => s.Work.X).Select(s => new Surface { IsFloor = true, Y = s.Work.Bottom, X0 = s.Work.X, X1 = s.Work.Right, Scale = s.Scale, Work = s.Work }).ToList();
            var merged = new List<Surface>();
            foreach (var f in floors)
            {
                var prev = merged.Count == 0 ? null : merged[merged.Count - 1];
                if (prev != null && prev.Y == f.Y && Math.Abs(prev.Scale - f.Scale) < 0.001 && Math.Abs(prev.X1 - f.X0) <= 1)
                {
                    prev.X1 = f.X1;
                    prev.Work = RectI.Union(prev.Work, f.Work);
                    continue;
                }
                merged.Add(f);
            }
            return merged;
        }

        /// <summary>
        /// Ledges from the top-level windows, topmost first. A window gives a ledge when it is a visible, uncloaked,
        /// restored (not minimised or maximised) application window of reasonable size, not a tool window, not ours and not
        /// part of the shell; its top edge is on a monitor with room above it for the character; and the parts of the edge
        /// that windows above it cover are cut out. Pieces narrower than the character are dropped.
        /// </summary>
        public static List<Surface> Ledges(IList<WinInfo> zOrder, IList<ScreenInfo> screens, int spriteLogical, int maxWindows)
        {
            var result = new List<Surface>();
            var above = new List<RectI>();
            int considered = 0;
            foreach (var w in zOrder)
            {
                bool shows = w.Visible && !w.Cloaked && !w.Minimised && !w.Frame.IsEmpty;
                if (shows && considered < maxWindows && IsCandidate(w))
                {
                    considered++;
                    var screen = ScreenAt(screens, w.Frame.X + w.Frame.W / 2, w.Frame.Y);
                    if (screen != null)
                    {
                        int sprite = (int)Math.Round(spriteLogical * screen.Scale);
                        int y = w.Frame.Y;
                        bool roomAbove = y - sprite >= screen.Work.Y;
                        bool aboveFloor = y <= screen.Work.Bottom - sprite;
                        if (roomAbove && aboveFloor && w.Frame.W >= Math.Max(2 * sprite, (int)(160 * screen.Scale)) && w.Frame.H >= (int)(80 * screen.Scale))
                        {
                            int half = sprite / 2;
                            var pieces = new List<int[]> { new[] { Math.Max(w.Frame.X, screen.Work.X) + half, Math.Min(w.Frame.Right, screen.Work.Right) - half } };
                            // Anything above in z-order touching the edge band hides that part of the edge.
                            var band = new RectI(w.Frame.X - sprite, y - 4, w.Frame.W + 2 * sprite, 8);
                            foreach (var a in above)
                                if (a.Intersects(band)) pieces = Cut(pieces, a.X - half, a.Right + half);
                            foreach (var p in pieces)
                                if (p[1] - p[0] >= sprite / 2)
                                    result.Add(new Surface { IsFloor = false, WindowId = w.Id, WindowX = w.Frame.X, Y = y, X0 = p[0], X1 = p[1], Scale = screen.Scale, Work = screen.Work });
                        }
                    }
                }
                if (shows) above.Add(w.Frame);
            }
            return result;
        }

        public static bool IsCandidate(WinInfo w)
        {
            if (w.ToolWindow || w.OwnProcess || w.Maximised || w.Topmost) return false;
            if (w.ClassName != null && ShellClasses.Contains(w.ClassName)) return false;
            return w.HasCaption || w.AppWindow;
        }

        static List<int[]> Cut(List<int[]> pieces, int from, int to)
        {
            var outList = new List<int[]>();
            foreach (var p in pieces)
            {
                if (to <= p[0] || from >= p[1]) { outList.Add(p); continue; }
                if (from > p[0]) outList.Add(new[] { p[0], from });
                if (to < p[1]) outList.Add(new[] { to, p[1] });
            }
            return outList;
        }

        public static ScreenInfo ScreenAt(IList<ScreenInfo> screens, int x, int y)
        {
            foreach (var s in screens) if (s.Bounds.Contains(x, y)) return s;
            return null;
        }

        /// <summary>
        /// Where a dropped character lands in desktop mode: the first surface at or below its feet (within a small
        /// tolerance above), whose span holds the drop x; otherwise the floor nearest the point. X is clamped into the span.
        /// </summary>
        public static Surface DropTarget(double x, double feetY, IList<Surface> floors, IList<Surface> ledges, double tolerance, out double landX)
        {
            Surface best = null;
            foreach (var s in ledges.Concat(floors))
            {
                if (!s.Contains(x) || s.Y < feetY - tolerance) continue;
                if (best == null || s.Y < best.Y) best = s;
            }
            if (best == null)
            {
                double bestD = double.MaxValue;
                foreach (var f in floors)
                {
                    double dx = x < f.X0 ? f.X0 - x : x > f.X1 ? x - f.X1 : 0;
                    double d = dx + Math.Abs(f.Y - feetY) * 0.25;
                    if (d < bestD) { bestD = d; best = f; }
                }
            }
            landX = best == null ? x : Math.Max(best.X0, Math.Min(best.X1, x));
            return best;
        }

        /// <summary>
        /// The ledge a character standing on a window is on now: same window, the piece holding its position after the window
        /// moved (its x shifts with the window). Null when the window is gone, minimised, maximised, covered there or too
        /// close to the top: the character then goes back to the floor.
        /// </summary>
        public static Surface Follow(long windowId, int oldWindowX, double x, IList<Surface> ledges, out double newX)
        {
            newX = x;
            foreach (var s in ledges)
            {
                if (s.WindowId != windowId) continue;
                double moved = x + (s.WindowX - oldWindowX);
                if (s.Contains(moved)) { newX = moved; return s; }
            }
            return null;
        }

        /// <summary>In floating mode a character stays where it was put, kept on a monitor with its whole body visible.</summary>
        public static bool ClampFloating(IList<ScreenInfo> screens, int spritePx, ref int x, ref int feetY)
        {
            ScreenInfo s = ScreenAt(screens, x, feetY - 1);
            if (s == null)
            {
                double bestD = double.MaxValue;
                foreach (var c in screens)
                {
                    double dx = Math.Max(0, Math.Max(c.Work.X - x, x - c.Work.Right)), dy = Math.Max(0, Math.Max(c.Work.Y - feetY, feetY - c.Work.Bottom));
                    if (dx + dy < bestD) { bestD = dx + dy; s = c; }
                }
            }
            if (s == null) return false;
            int half = spritePx / 2;
            x = Math.Max(s.Work.X + half, Math.Min(s.Work.Right - half, x));
            feetY = Math.Max(s.Work.Y + spritePx, Math.Min(s.Work.Bottom, feetY));
            return true;
        }
    }

    /// <summary>Focus mode: who may be shown.</summary>
    public static class Focus
    {
        public static bool Allows(string focusMode, string id)
        {
            if (focusMode == "all") return false;
            if (focusMode == "ozo") return id == "ozo";
            return true;
        }
    }
}
