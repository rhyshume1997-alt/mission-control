using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Text;
using System.Threading;
using System.Windows.Forms;
using MissionControlCompanion.Core;
using FormsTimer = System.Windows.Forms.Timer;

namespace MissionControlCompanion
{
    sealed class Options
    {
        public bool Demo;
        public int ExitAfter, HideAfter;
        public string Report, ArtDir, ConfigPath;

        public static Options Parse(string[] args)
        {
            var o = new Options();
            for (int i = 0; i < args.Length; i++)
            {
                string a = args[i];
                Func<string> next = () => i + 1 < args.Length ? args[++i] : null;
                if (a == "--demo") o.Demo = true;
                else if (a == "--exit-after") o.ExitAfter = ParseInt(next());
                else if (a == "--hide-after") o.HideAfter = ParseInt(next());
                else if (a == "--report") o.Report = next();
                else if (a == "--art") o.ArtDir = next();
                else if (a == "--config") o.ConfigPath = next();
            }
            return o;
        }

        static int ParseInt(string s)
        {
            int n;
            return int.TryParse(s, NumberStyles.None, CultureInfo.InvariantCulture, out n) ? Math.Min(n, 3600) : 0;
        }
    }

    static class Program
    {
        [STAThread]
        static int Main(string[] args)
        {
            var opts = Options.Parse(args);
            DpiMode = EnableDpiAwareness();
            bool created;
            using (var mutex = new Mutex(true, "Local\\MissionControlCompanion", out created))
            {
                if (!created) return 3; // already running
                Application.EnableVisualStyles();
                Application.SetCompatibleTextRenderingDefault(false);
                var c = new Controller(opts);
                try
                {
                    if (!c.Start()) return 1;
                    Application.Run();
                }
                finally { c.Dispose(); }
                return c.ExitCode;
            }
        }

        /// <summary>Which DPI awareness the process ended up with, for the log and report.</summary>
        public static string DpiMode = "unknown";

        /// <summary>
        /// Per-monitor DPI awareness before any window exists, so monitor rectangles are physical pixels. Tries per-monitor
        /// v2, then v1, then the Windows 8.1 call, then system awareness, and says which one took.
        /// </summary>
        static string EnableDpiAwareness()
        {
            try
            {
                if (Native.SetProcessDpiAwarenessContext(new IntPtr(-4))) return "per-monitor v2";
                if (Native.SetProcessDpiAwarenessContext(new IntPtr(-3))) return "per-monitor v1 (context)";
            }
            catch (EntryPointNotFoundException) { }
            try { if (Native.SetProcessDpiAwareness(2) == 0) return "per-monitor (Windows 8.1 call)"; }
            catch (EntryPointNotFoundException) { }
            catch (DllNotFoundException) { }
            try { if (Native.SetProcessDPIAware()) return "system aware only: on monitors with different scaling, positions may be off"; }
            catch (EntryPointNotFoundException) { }
            return "not DPI aware: positions may be off on scaled monitors";
        }
    }

    /// <summary>Hidden top-level window: receives the hotkey and display/setting broadcasts.</summary>
    sealed class MessageWindow : NativeWindow, IDisposable
    {
        public Action<Message> OnMessage;
        public MessageWindow() { CreateHandle(new CreateParams { Caption = "MissionControlCompanionMessages" }); }
        protected override void WndProc(ref Message m)
        {
            if (OnMessage != null) OnMessage(m);
            base.WndProc(ref m);
        }
        public void Dispose() { DestroyHandle(); }
    }

    sealed class Runtime
    {
        public string Id;
        public CharacterArt Art;
        public Walker W = new Walker();
        public Slot Slot;
        public Behaviour B;
        public long WalkStart, StoppedAt = -1;
        public bool WasWalking, WasShown, Drawn;
        public Drawable D = new Drawable();
    }

    sealed class Controller : IDisposable
    {
        const string LabelId = "__label";
        const long StandHoldMs = 2500;
        static readonly string[] LayoutOrder = { "claude", "chatgpt", "gemini", "qwen", "meta", "grok", "sys", "ozo" };

        readonly Options opts;
        readonly Stopwatch clock = Stopwatch.StartNew();
        readonly SeededRandom rng = new SeededRandom((uint)Environment.TickCount);
        readonly FormsTimer anim = new FormsTimer(), slow = new FormsTimer(), relayoutTimer = new FormsTimer(), testTimer = new FormsTimer();
        readonly Dictionary<string, Runtime> chars = new Dictionary<string, Runtime>();
        readonly List<StripWindow> windows = new List<StripWindow>();
        readonly Dictionary<uint, string> processNames = new Dictionary<uint, string>();
        readonly uint ownPid = (uint)Process.GetCurrentProcess().Id;
        readonly StringBuilder report = new StringBuilder();
        CompanionConfig cfg;
        Dictionary<string, CharacterArt> arts;
        Sprites sprites;
        List<Strip> strips = new List<Strip>();
        FeedClient feed;
        Control invoker;
        MessageWindow msg;
        NotifyIcon tray;
        ContextMenuStrip menu;
        ToolStripMenuItem headerItem, hideItem, interactItem, fullScreenItem, openItem;
        Icon trayIcon;
        InfoPanel panel;
        Native.WinEventProc hookProc;
        IntPtr hook;
        bool interact, reducedMotion, hotkeyOk, disposed;
        PauseDecision pause;
        bool userHidden;
        string screenSignature;
        long lastTick;
        int redraws, presentsRects;
        TimeSpan cpuAtStart, cpuAtHide;
        long wallAtStart, wallAtHide = -1;
        public int ExitCode;

        public Controller(Options opts) { this.opts = opts; }

        string ConfigPath { get { return opts.ConfigPath ?? Paths.Config; } }

        public bool Start()
        {
            Note("Mission Control companion " + typeof(Controller).Assembly.GetName().Version + ", started " + DateTime.Now.ToString("yyyy-MM-dd HH:mm:ss"));
            Note("DPI awareness: " + Program.DpiMode);
            if (!Program.DpiMode.StartsWith("per-monitor")) Log.Write("DPI awareness: " + Program.DpiMode);
            Note("Windows " + Environment.OSVersion.Version + ", .NET runtime " + Environment.Version + ", 64-bit process: " + Environment.Is64BitProcess);
            cfg = LoadConfig();
            string artDir = opts.ArtDir ?? Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "art");
            try
            {
                string v01 = File.ReadAllText(Path.Combine(artDir, "v0.1", "manifest.json"));
                string v02Path = Path.Combine(artDir, "v0.2", "manifest.json");
                string v02 = File.Exists(v02Path) ? File.ReadAllText(v02Path) : null;
                if (v02 == null) Note("Animation pack v0.2 not found in the art folder; using v0.1 art only.");
                arts = ManifestReader.Parse(v01, v02);
                sprites = new Sprites(artDir);
                foreach (var a in arts.Values) sprites.Get(a, 64); // load every sheet once now, so a missing file fails here
            }
            catch (Exception e)
            {
                Log.Write("Could not load the character art from " + artDir + " (" + e.GetType().Name + ").");
                Note("ART ERROR: " + e.Message);
                if (opts.ExitAfter == 0) MessageBox.Show("The companion could not load the character art from:\n" + artDir + "\n\n" + e.Message + "\n\nRun build.ps1 again; it copies the art next to the program.", "Mission Control companion");
                WriteReport();
                return false;
            }
            foreach (var a in arts.Values)
                Note(string.Format("Art {0}: idle {1} frames ({2}); walk: {3}; stand: {4}", a.Id, a.Idle.Frames, a.Idle.Quality ?? "?",
                    a.HasWalk ? a.WalkRight.Frames + " frames, " + (a.MirrorLeft ? "left mirrored by the companion" : "left from the pack") : "none (stays in place)",
                    a.StandRight != null ? "pack stand_SE/SW" : a.HasWalk ? "still, flipped by facing" : "none"));

            invoker = new Control();
            invoker.CreateControl();
            reducedMotion = !Native.ClientAnimationsOn();
            Note("Windows animation effects on: " + !reducedMotion);
            foreach (var id in Cast.Ids)
            {
                var r = new Runtime { Id = id, Art = arts[id] };
                r.W.Id = id;
                r.W.Restless = 8 + rng.Next() * 20;
                r.D.Id = id;
                chars[id] = r;
            }

            msg = new MessageWindow();
            msg.OnMessage = OnBroadcast;
            Hotkey hk;
            if (Hotkey.TryParse(cfg.InteractHotkey, out hk))
            {
                hotkeyOk = Native.RegisterHotKey(msg.Handle, 1, hk.Modifiers | Hotkey.ModNoRepeat, hk.VirtualKey);
                if (!hotkeyOk) Log.Write("The interact hotkey " + cfg.InteractHotkey + " is taken by another program; use the tray menu instead.");
            }
            Note("Interact hotkey " + cfg.InteractHotkey + " registered: " + hotkeyOk);

            feed = new FeedClient(invoker);
            feed.Changed += OnFeedChanged;
            BuildTray();

            anim.Tick += delegate { Tick(); };
            slow.Interval = 2000;
            slow.Tick += delegate { SlowTick(); };
            relayoutTimer.Interval = 400;
            relayoutTimer.Tick += delegate { relayoutTimer.Stop(); Relayout(false); };

            hookProc = OnForegroundEvent;
            hook = Native.SetWinEventHook(Native.EVENT_SYSTEM_FOREGROUND, Native.EVENT_SYSTEM_FOREGROUND, IntPtr.Zero, hookProc, 0, 0, Native.WINEVENT_OUTOFCONTEXT | Native.WINEVENT_SKIPOWNPROCESS);
            Note("Foreground hook installed: " + (hook != IntPtr.Zero));

            feed.Configure(cfg, opts.Demo);
            Relayout(true);
            EvaluatePause();
            slow.Start();
            if (!pause.Paused) StartAnim();

            if (opts.HideAfter > 0)
            {
                var hideTimer = new FormsTimer { Interval = opts.HideAfter * 1000 };
                hideTimer.Tick += delegate
                {
                    hideTimer.Stop();
                    cpuAtHide = Process.GetCurrentProcess().TotalProcessorTime;
                    wallAtHide = clock.ElapsedMilliseconds;
                    Note("Test: hiding the characters (as the tray's Hide would).");
                    SetUserHidden(true);
                };
                hideTimer.Start();
            }
            if (opts.ExitAfter > 0)
            {
                testTimer.Interval = opts.ExitAfter * 1000;
                testTimer.Tick += delegate { testTimer.Stop(); Note("Test: quitting after " + opts.ExitAfter + " s."); Quit(); };
                testTimer.Start();
            }
            cpuAtStart = Process.GetCurrentProcess().TotalProcessorTime;
            wallAtStart = clock.ElapsedMilliseconds;
            return true;
        }

        // ---------- settings ----------

        CompanionConfig LoadConfig()
        {
            try
            {
                if (!File.Exists(ConfigPath))
                {
                    var d = CompanionConfig.Defaults();
                    Directory.CreateDirectory(Path.GetDirectoryName(ConfigPath));
                    File.WriteAllText(ConfigPath, d.Serialize(), new UTF8Encoding(false));
                    Note("Wrote default settings to " + ConfigPath);
                    return d;
                }
                return CompanionConfig.Parse(File.ReadAllText(ConfigPath));
            }
            catch (Exception e)
            {
                Log.Write("Settings could not be read (" + e.GetType().Name + "); using defaults and leaving the file alone.");
                Note("Settings unreadable, defaults used: " + e.GetType().Name);
                return CompanionConfig.Defaults();
            }
        }

        void SaveConfig()
        {
            try
            {
                var tmp = ConfigPath + ".tmp";
                File.WriteAllText(tmp, cfg.Serialize(), new UTF8Encoding(false));
                if (File.Exists(ConfigPath)) File.Delete(ConfigPath);
                File.Move(tmp, ConfigPath);
            }
            catch (Exception e) { Log.Write("Could not save settings: " + e.Message); }
        }

        // ---------- monitors and layout ----------

        static List<ScreenInfo> EnumerateScreens()
        {
            var list = new List<ScreenInfo>();
            foreach (var s in Screen.AllScreens)
            {
                var b = s.Bounds;
                var w = s.WorkingArea;
                var mon = Native.MonitorFromPoint(new Native.POINT(b.X + b.Width / 2, b.Y + b.Height / 2), Native.MONITOR_DEFAULTTONEAREST);
                list.Add(new ScreenInfo(s.DeviceName, new RectI(b.X, b.Y, b.Width, b.Height), new RectI(w.X, w.Y, w.Width, w.Height), Native.MonitorScale(mon), s.Primary));
            }
            return list;
        }

        void RequestRelayout()
        {
            relayoutTimer.Stop();
            relayoutTimer.Start();
        }

        List<string> VisibleOrder() { return LayoutOrder.Where(id => cfg.Visible(id)).ToList(); }

        void Relayout(bool force)
        {
            var screens = EnumerateScreens();
            var sig = string.Join(";", screens.Select(s => s.Id + "=" + s.Bounds + "/" + s.Work + "@" + s.Scale.ToString("0.###", CultureInfo.InvariantCulture) + (s.Primary ? "P" : "")));
            if (!force && sig == screenSignature) return;
            bool first = screenSignature == null;
            screenSignature = sig;
            Note((first ? "Monitors: " : "Monitors changed: ") + screens.Count);
            foreach (var s in screens) Note(string.Format("  {0} primary={1} bounds={2} work={3} scale={4}", s.Id, s.Primary, s.Bounds, s.Work, s.Scale));

            ClosePanel();
            foreach (var w in windows) { w.Hide(); w.Dispose(); }
            windows.Clear();
            strips = Layout.Strips(screens, cfg.SizePx, cfg.Monitors);
            var slots = Layout.Assign(VisibleOrder(), strips);
            var keep = new HashSet<string>();
            foreach (var r in chars.Values)
            {
                var slot = slots.FirstOrDefault(s => s.Id == r.Id);
                bool moved = r.Slot == null || slot == null || r.Slot.StripIndex != slot.StripIndex;
                r.Slot = slot;
                r.Drawn = false;
                r.D.Frame = null;
                if (slot == null) continue;
                if (moved) { r.W.X = slot.HomeX; r.W.TargetX = slot.HomeX; r.W.Away = false; }
                else { r.W.X = Math.Max(slot.MinX, Math.Min(slot.MaxX, r.W.X)); r.W.TargetX = Math.Max(slot.MinX, Math.Min(slot.MaxX, r.W.TargetX)); }
                keep.Add(Sprites.Key(r.Id, BoxSize(r)));
            }
            sprites.Retain(keep);
            for (int i = 0; i < strips.Count; i++)
            {
                var w = new StripWindow(strips[i], i);
                w.HitTest = HitTest;
                w.ItemClicked += OnItemClicked;
                w.DisplayChanged += RequestRelayout;
                w.SetClickThrough(!interact);
                windows.Add(w);
                Note(string.Format("  strip {0} on {1}: {2}, sprite {3} px", i, strips[i].Screen.Id, strips[i].Rect, strips[i].SpritePx));
            }
            foreach (var slot in slots) Note(string.Format("  {0} -> strip {1}, home x {2:0}, stroll {3:0}..{4:0}", slot.Id, slot.StripIndex, slot.HomeX, slot.MinX, slot.MaxX));
            RefreshBehaviours();
            Tick();
            foreach (var w in windows)
            {
                w.Redraw(new RectI(0, 0, w.Strip.Rect.W, w.Strip.Rect.H), Drawables(w.Index));
                if (!pause.Paused) { w.Show(); w.KeepOnTop(); }
            }
            UpdateLabel();
        }

        int BoxSize(Runtime r)
        {
            var strip = strips[r.Slot.StripIndex];
            return (int)Math.Round(strip.SpritePx * r.Art.Scale);
        }

        // ---------- behaviour and animation ----------

        void OnFeedChanged()
        {
            RefreshBehaviours();
            UpdateLabel();
            UpdateTray();
            if (!pause.Paused) { Tick(); StartAnim(); }
        }

        void RefreshBehaviours()
        {
            foreach (var r in chars.Values)
                r.B = StateMapping.For(r.Id, feed.State, cfg, r.Art.HasWalk, reducedMotion);
        }

        void UpdateLabel()
        {
            if (windows.Count == 0) return;
            string text;
            switch (feed.State.Mode)
            {
                case FeedMode.Live: text = null; break;
                case FeedMode.Stale: text = "Lost contact with Mission Control"; break;
                case FeedMode.Refused: text = "Not connected"; break;
                default: text = StateMapping.DemoLabel; break;
            }
            windows[0].SetLabel(text, Drawables(0));
        }

        void StartAnim()
        {
            lastTick = clock.ElapsedMilliseconds;
            anim.Interval = 50;
            anim.Start();
        }

        List<Drawable> Drawables(int strip)
        {
            return LayoutOrder.Select(id => chars[id]).Where(r => r.Drawn && r.Slot != null && r.Slot.StripIndex == strip).Select(r => r.D).ToList();
        }

        void Tick()
        {
            if (disposed || strips.Count == 0) return;
            long now = clock.ElapsedMilliseconds;
            double dt = Math.Min(0.25, Math.Max(0, (now - lastTick) / 1000.0));
            lastTick = now;
            long wake = 1000;
            var dirty = new List<RectI>[strips.Count];
            for (int i = 0; i < dirty.Length; i++) dirty[i] = new List<RectI>();

            foreach (var id in LayoutOrder)
            {
                var r = chars[id];
                if (r.Slot == null || r.B == null) continue;
                var strip = strips[r.Slot.StripIndex];
                if (!r.B.Shown)
                {
                    if (r.Drawn) { dirty[r.Slot.StripIndex].Add(r.D.Area); r.Drawn = false; }
                    r.WasShown = false;
                    continue;
                }
                bool canMove = !reducedMotion && (r.Art.HasWalk || cfg.StillsMayGlide);
                if (!r.WasShown)
                {
                    // Appearing (Ozo when approvals arrive): walk in from a little way off, with real walk frames only.
                    if (canMove && r.Id == "ozo") { r.W.X = Math.Max(strip.SpritePx / 2.0, r.Slot.HomeX - 3 * strip.SpritePx); r.W.TargetX = r.Slot.HomeX; }
                    r.WasShown = true;
                }
                r.W.Step(dt, r.Slot, canMove, r.B.MayStroll, Walker.Speed(r.Id, strip.Scale), rng);
                var set = sprites.Get(r.Art, BoxSize(r));
                Bitmap frame;
                long until = long.MaxValue;
                if (r.W.Walking)
                {
                    if (!r.WasWalking) r.WalkStart = now;
                    if (r.Art.HasWalk && !reducedMotion)
                    {
                        var spec = r.W.FacingLeft && !r.Art.MirrorLeft ? r.Art.WalkLeft : r.Art.WalkRight;
                        int f = ManifestReader.FrameAt(spec, now - r.WalkStart);
                        frame = (r.W.FacingLeft ? set.WalkLeft : set.WalkRight)[f];
                    }
                    else frame = set.Still; // labelled static fallback: the still moved as it is, never bounced
                    until = 66; // 15 Hz position updates; walk frames last 110 to 117 ms
                }
                else
                {
                    if (r.WasWalking) r.StoppedAt = now;
                    var stand = r.W.FacingLeft ? set.StandLeft : set.StandRight;
                    if (r.B.Dimmed) frame = set.Dimmed;
                    else if (r.B.Still || reducedMotion) frame = stand ?? set.Still;
                    else if (stand != null && (r.Art.Idle.Frames <= 1 || (r.StoppedAt >= 0 && now - r.StoppedAt < StandHoldMs)))
                    {
                        frame = stand;
                        if (r.Art.Idle.Frames > 1) until = StandHoldMs - (now - r.StoppedAt);
                    }
                    else
                    {
                        // One shared clock for idle loops, so most frame changes land in the same tick.
                        frame = set.Idle[ManifestReader.FrameAt(r.Art.Idle, now)];
                        until = ManifestReader.UntilNextFrame(r.Art.Idle, now);
                    }
                }
                r.WasWalking = r.W.Walking;
                wake = Math.Min(wake, until);

                var box = Layout.SpriteBox(strip, r.W.X, r.Art.Scale);
                int top = Math.Max(0, box.Y - strip.Headroom);
                var area = new RectI(box.X, top, box.W, box.Bottom - top);
                if (!r.Drawn || frame != r.D.Frame || r.D.Badge != r.B.Badge || box.X != r.D.Box.X || box.W != r.D.Box.W)
                {
                    dirty[r.Slot.StripIndex].Add(r.Drawn ? RectI.Union(r.D.Area, area) : area);
                    r.D.Frame = frame;
                    r.D.Box = box;
                    r.D.Area = area;
                    r.D.Badge = r.B.Badge;
                    r.D.ContentTop = set.ContentTop;
                    r.Drawn = true;
                }
            }

            for (int i = 0; i < windows.Count && i < dirty.Length; i++)
            {
                if (dirty[i].Count == 0) continue;
                var items = Drawables(i);
                foreach (var rect in Merge(dirty[i]))
                {
                    windows[i].Redraw(rect, items);
                    presentsRects++;
                }
                redraws++;
            }
            anim.Interval = (int)Math.Max(30, Math.Min(1000, wake));
        }

        /// <summary>Joins dirty rectangles that touch, so each compositor update stays small.</summary>
        static List<RectI> Merge(List<RectI> rects)
        {
            var list = rects.Where(r => !r.IsEmpty).OrderBy(r => r.X).ToList();
            var outList = new List<RectI>();
            foreach (var r in list)
            {
                if (outList.Count > 0)
                {
                    var last = outList[outList.Count - 1];
                    if (r.X <= last.Right + 8) { outList[outList.Count - 1] = RectI.Union(last, r); continue; }
                }
                outList.Add(r);
            }
            return outList;
        }

        // ---------- pausing ----------

        void OnForegroundEvent(IntPtr h, uint evt, IntPtr hwnd, int obj, int child, uint thread, uint time) { EvaluatePause(); }

        void SlowTick()
        {
            EvaluatePause();
            feed.CheckAge();
            slow.Interval = pause.Paused ? 3000 : 2000;
            // A strip whose last compositor update failed is repainted whole.
            if (!pause.Paused)
                foreach (var w in windows)
                    if (w.NeedsFullRedraw) w.Redraw(new RectI(0, 0, w.Strip.Rect.W, w.Strip.Rect.H), Drawables(w.Index));
        }

        ForegroundInfo ReadForeground()
        {
            var fg = new ForegroundInfo();
            int quns;
            try { if (Native.SHQueryUserNotificationState(out quns) == 0) fg.NotificationState = quns; }
            catch (EntryPointNotFoundException) { }
            var hwnd = Native.GetForegroundWindow();
            if (hwnd == IntPtr.Zero) return fg;
            uint pid;
            Native.GetWindowThreadProcessId(hwnd, out pid);
            fg.IsOwnProcess = pid == ownPid;
            fg.ProcessName = ProcessName(pid);
            var cls = new StringBuilder(256);
            Native.GetClassName(hwnd, cls, cls.Capacity);
            fg.ClassName = cls.ToString();
            Native.RECT wr;
            if (Native.GetWindowRect(hwnd, out wr)) fg.WindowRect = new RectI(wr.Left, wr.Top, wr.Right - wr.Left, wr.Bottom - wr.Top);
            // The visible frame, without the invisible resize borders GetWindowRect includes.
            Native.RECT fr;
            try
            {
                if (Native.DwmGetWindowAttribute(hwnd, Native.DWMWA_EXTENDED_FRAME_BOUNDS, out fr, System.Runtime.InteropServices.Marshal.SizeOf(typeof(Native.RECT))) == 0)
                    fg.FrameRect = new RectI(fr.Left, fr.Top, fr.Right - fr.Left, fr.Bottom - fr.Top);
            }
            catch (DllNotFoundException) { }
            int style = Native.GetWindowLong(hwnd, Native.GWL_STYLE);
            fg.HasCaption = (style & Native.WS_CAPTION) == Native.WS_CAPTION;
            fg.IsMaximized = (style & Native.WS_MAXIMIZE) != 0;
            var mi = new Native.MONITORINFO { cbSize = System.Runtime.InteropServices.Marshal.SizeOf(typeof(Native.MONITORINFO)) };
            if (Native.GetMonitorInfo(Native.MonitorFromWindow(hwnd, Native.MONITOR_DEFAULTTONEAREST), ref mi))
                fg.MonitorBounds = new RectI(mi.rcMonitor.Left, mi.rcMonitor.Top, mi.rcMonitor.Right - mi.rcMonitor.Left, mi.rcMonitor.Bottom - mi.rcMonitor.Top);
            return fg;
        }

        string ProcessName(uint pid)
        {
            string name;
            if (processNames.TryGetValue(pid, out name)) return name;
            if (processNames.Count > 256) processNames.Clear();
            name = null;
            var h = Native.OpenProcess(Native.PROCESS_QUERY_LIMITED_INFORMATION, false, pid);
            if (h != IntPtr.Zero)
            {
                try
                {
                    var sb = new StringBuilder(1024);
                    int size = sb.Capacity;
                    if (Native.QueryFullProcessImageName(h, 0, sb, ref size)) name = Path.GetFileName(sb.ToString());
                }
                finally { Native.CloseHandle(h); }
            }
            // Cache failures too (elevated processes refuse even limited access), but only by pid.
            processNames[pid] = name;
            return name;
        }

        void EvaluatePause()
        {
            if (disposed) return;
            var fg = ReadForeground();
            var d = PauseRules.Decide(fg, cfg.HeavyApps, cfg.PauseOnFullScreen, userHidden);
            if (d.Reason == pause.Reason && d.Detail == pause.Detail) return;
            bool was = pause.Paused;
            pause = d;
            Note("Pause state: " + (d.Paused ? d.Text : "showing") + " (at " + (clock.ElapsedMilliseconds / 1000.0).ToString("0.0", CultureInfo.InvariantCulture) + " s; in front: " + (fg.ProcessName ?? "?") + ", class " + fg.ClassName + ", window " + fg.WindowRect + ", frame " + fg.FrameRect + ", caption " + fg.HasCaption + ", maximised " + fg.IsMaximized + ", monitor " + fg.MonitorBounds + ", notification state " + fg.NotificationState + ")");
            if (d.Paused && !was)
            {
                anim.Stop();
                feed.Suspend();
                ClosePanel();
                foreach (var w in windows) w.Hide();
            }
            else if (!d.Paused && was)
            {
                foreach (var r in chars.Values) r.Drawn = false;
                lastTick = clock.ElapsedMilliseconds;
                Tick();
                foreach (var w in windows)
                {
                    w.Redraw(new RectI(0, 0, w.Strip.Rect.W, w.Strip.Rect.H), Drawables(w.Index));
                    w.Show();
                    w.KeepOnTop();
                }
                feed.Resume();
                StartAnim();
            }
            UpdateTray();
        }

        void SetUserHidden(bool hidden)
        {
            userHidden = hidden;
            EvaluatePause();
        }

        // ---------- interaction ----------

        void OnBroadcast(Message m)
        {
            if (m.Msg == Native.WM_HOTKEY) ToggleInteract();
            else if (m.Msg == Native.WM_DISPLAYCHANGE || m.Msg == Native.WM_SETTINGCHANGE || m.Msg == Native.WM_DPICHANGED)
            {
                bool rm = !Native.ClientAnimationsOn();
                if (rm != reducedMotion) { reducedMotion = rm; RefreshBehaviours(); }
                RequestRelayout();
            }
        }

        void ToggleInteract()
        {
            interact = !interact;
            foreach (var w in windows) w.SetClickThrough(!interact);
            if (!interact) ClosePanel();
            UpdateTray();
            if (tray != null && interact)
                tray.ShowBalloonTip(3000, "Mission Control companion", "Interact mode: click a character to see what it is doing. Press " + cfg.InteractHotkey + " again to make them click-through.", ToolTipIcon.None);
        }

        string HitTest(StripWindow w, int x, int y)
        {
            if (w.Index == 0 && w.LabelContains(x, y)) return LabelId;
            foreach (var id in LayoutOrder.Reverse())
            {
                var r = chars[id];
                if (r.Drawn && r.Slot != null && r.Slot.StripIndex == w.Index && r.D.Box.Contains(x, y)) return id;
            }
            return null;
        }

        void OnItemClicked(StripWindow w, string id, Point at)
        {
            ClosePanel();
            string mode = StateMapping.ModeLine(feed.State, null);
            if (feed.State.Mode == FeedMode.Live && feed.State.ReceivedUtc != null) mode += ", updated " + feed.State.ReceivedUtc.Value.ToLocalTime().ToString("HH:mm:ss");
            string baseUrl = CompanionConfig.CheckUrl(cfg.MissionControlUrl) == null ? cfg.MissionControlUrl.TrimEnd('/') : null;
            var work = w.Strip.Screen.Work;
            var workRect = new Rectangle(work.X, work.Y, work.W, work.H);
            if (id == LabelId)
            {
                panel = new InfoPanel("Mission Control companion", mode, feed.State.Why ?? "Connected.", feed.Connected ? null : "To connect, Mission Control needs a read-only companion token (see the README's \"Server follow-up\"), then use Connect in the tray menu.", null, "Open Mission Control", baseUrl, Color.FromArgb(255, 176, 32), w.Strip.Scale);
            }
            else
            {
                var r = chars[id];
                Color accent;
                try { accent = ColorTranslator.FromHtml(r.Art.Colour); } catch (Exception) { accent = Color.White; }
                string artNote = r.Art.ArtNote;
                if (!r.Art.HasWalk && cfg.StillsMayGlide) artNote += " Gliding is on in settings: it may move as an unchanged still.";
                panel = new InfoPanel(r.Art.Name + " — " + r.Art.Role, mode, r.B.Headline, r.B.Detail, artNote,
                    id == "ozo" ? "Open approvals in Mission Control" : "Open Mission Control", baseUrl == null ? null : baseUrl + r.B.LinkPath, accent, w.Strip.Scale);
            }
            panel.FormClosed += delegate { panel = null; };
            panel.ShowNear(at, workRect);
        }

        void ClosePanel()
        {
            if (panel != null && !panel.IsDisposed) panel.Close();
            panel = null;
        }

        // ---------- tray ----------

        void BuildTray()
        {
            menu = new ContextMenuStrip();
            headerItem = new ToolStripMenuItem("") { Enabled = false };
            hideItem = new ToolStripMenuItem("Hide characters", null, delegate { SetUserHidden(!userHidden); });
            interactItem = new ToolStripMenuItem("Interact: click characters (" + cfg.InteractHotkey + ")", null, delegate { ToggleInteract(); });
            var charsMenu = new ToolStripMenuItem("Characters");
            foreach (var id in Cast.Ids)
            {
                var name = arts[id].Name + (id == "ozo" ? " (appears when approvals wait)" : "");
                var item = new ToolStripMenuItem(name) { Checked = cfg.Visible(id), CheckOnClick = true };
                string cid = id;
                item.CheckedChanged += delegate { cfg.Characters[cid] = item.Checked; SaveConfig(); RefreshBehaviours(); Relayout(true); };
                charsMenu.DropDownItems.Add(item);
            }
            fullScreenItem = new ToolStripMenuItem("Pause when a full-screen app is in front") { Checked = cfg.PauseOnFullScreen, CheckOnClick = true };
            fullScreenItem.CheckedChanged += delegate { cfg.PauseOnFullScreen = fullScreenItem.Checked; SaveConfig(); EvaluatePause(); };
            openItem = new ToolStripMenuItem("Open Mission Control", null, delegate { OpenMissionControl(); });
            menu.Items.AddRange(new ToolStripItem[]
            {
                headerItem, new ToolStripSeparator(), hideItem, interactItem, charsMenu, fullScreenItem, new ToolStripSeparator(),
                new ToolStripMenuItem("Connect to Mission Control…", null, delegate { ShowConnect(); }),
                openItem,
                new ToolStripMenuItem("Open settings folder", null, delegate { try { Process.Start("explorer.exe", "\"" + Path.GetDirectoryName(ConfigPath) + "\""); } catch (Exception) { } }),
                new ToolStripSeparator(),
                new ToolStripMenuItem("Quit", null, delegate { Quit(); }),
            });
            trayIcon = MakeIcon();
            tray = new NotifyIcon { Icon = trayIcon, ContextMenuStrip = menu, Visible = true };
            tray.DoubleClick += delegate { SetUserHidden(!userHidden); };
            UpdateTray();
        }

        Icon MakeIcon()
        {
            try
            {
                using (var bmp = new Bitmap(32, 32))
                {
                    using (var g = Graphics.FromImage(bmp))
                    {
                        g.InterpolationMode = System.Drawing.Drawing2D.InterpolationMode.HighQualityBicubic;
                        var still = sprites.Get(arts["claude"], 64).Still;
                        g.DrawImage(still, new Rectangle(0, 0, 32, 32));
                    }
                    var h = bmp.GetHicon();
                    try { using (var tmp = Icon.FromHandle(h)) return (Icon)tmp.Clone(); }
                    finally { Native.DestroyIcon(h); }
                }
            }
            catch (Exception) { return (Icon)SystemIcons.Application.Clone(); }
        }

        void UpdateTray()
        {
            if (tray == null) return;
            string line = StateMapping.ModeLine(feed.State, pause.Paused && pause.Reason != PauseReason.HiddenByUser ? pause.Text : null);
            headerItem.Text = line;
            hideItem.Text = userHidden ? "Show characters" : "Hide characters";
            interactItem.Checked = interact;
            openItem.Enabled = CompanionConfig.CheckUrl(cfg.MissionControlUrl) == null;
            var tip = "MC companion: " + line;
            tray.Text = tip.Length > 63 ? tip.Substring(0, 62) + "…" : tip;
        }

        void OpenMissionControl()
        {
            if (CompanionConfig.CheckUrl(cfg.MissionControlUrl) != null) return;
            try { Process.Start(new ProcessStartInfo(cfg.MissionControlUrl.TrimEnd('/') + "/office") { UseShellExecute = true }); }
            catch (Exception e) { Log.Write("Could not open the browser: " + e.GetType().Name); }
        }

        void ShowConnect()
        {
            using (var dlg = new ConnectDialog(cfg.MissionControlUrl, TokenStore.StoredOrigin() != null && TokenStore.StoredOrigin() == TokenBinding.Origin(cfg.MissionControlUrl)))
            {
                if (dlg.ShowDialog() != DialogResult.OK) return;
                if (!dlg.Forgot) { cfg.MissionControlUrl = dlg.Url; SaveConfig(); }
                if (dlg.TokenForgotten && tray != null)
                    tray.ShowBalloonTip(5000, "Mission Control companion", "The address changed, so the old token was forgotten. Enter a token for the new address to connect.", ToolTipIcon.None);
            }
            feed.Configure(cfg, opts.Demo);
            UpdateTray();
        }

        // ---------- shutdown and report ----------

        void Quit()
        {
            ExitCode = 0;
            Application.ExitThread();
        }

        void Note(string line) { report.AppendLine(line); }

        void WriteReport()
        {
            if (opts.Report == null) return;
            try
            {
                var p = Process.GetCurrentProcess();
                p.Refresh();
                long wallEnd = clock.ElapsedMilliseconds;
                var cpuEnd = p.TotalProcessorTime;
                if (wallAtStart > 0 || cpuAtStart > TimeSpan.Zero)
                {
                    long visibleWall = (wallAtHide >= 0 ? wallAtHide : wallEnd) - wallAtStart;
                    var visibleCpu = (wallAtHide >= 0 ? cpuAtHide : cpuEnd) - cpuAtStart;
                    Note(string.Format(CultureInfo.InvariantCulture, "CPU while showing: {0:0} ms over {1:0.0} s = {2:0.00}% of one core", visibleCpu.TotalMilliseconds, visibleWall / 1000.0, visibleWall > 0 ? 100.0 * visibleCpu.TotalMilliseconds / visibleWall : 0));
                    if (wallAtHide >= 0)
                    {
                        long hiddenWall = wallEnd - wallAtHide;
                        var hiddenCpu = cpuEnd - cpuAtHide;
                        Note(string.Format(CultureInfo.InvariantCulture, "CPU while hidden: {0:0} ms over {1:0.0} s = {2:0.00}% of one core", hiddenCpu.TotalMilliseconds, hiddenWall / 1000.0, hiddenWall > 0 ? 100.0 * hiddenCpu.TotalMilliseconds / hiddenWall : 0));
                    }
                }
                Note(string.Format(CultureInfo.InvariantCulture, "Memory: working set {0:0.0} MB (peak {1:0.0} MB), private {2:0.0} MB", p.WorkingSet64 / 1048576.0, p.PeakWorkingSet64 / 1048576.0, p.PrivateMemorySize64 / 1048576.0));
                Note("Redraw passes: " + redraws + ", dirty rectangles sent: " + presentsRects);
                Note("Failed compositor updates: " + windows.Sum(w => w.PresentFailures));
                Note("Windows: " + windows.Count + " strip window(s); visible now: " + windows.Count(w => w.Visible));
                Note("Feed mode: " + feed.State.Mode + (feed.State.Why != null ? " (" + feed.State.Why + ")" : ""));
                foreach (var id in LayoutOrder)
                {
                    var r = chars[id];
                    if (r.B == null) continue;
                    Note(string.Format(CultureInfo.InvariantCulture, "  {0}: shown={1} activity={2} stroll={3} x={4:0} walking={5} headline=\"{6}\"", id, r.B.Shown, r.B.Activity, r.B.MayStroll, r.W.X, r.W.Walking, r.B.Headline));
                }
                Directory.CreateDirectory(Path.GetDirectoryName(Path.GetFullPath(opts.Report)));
                File.WriteAllText(opts.Report, report.ToString(), new UTF8Encoding(false));
            }
            catch (Exception e) { Log.Write("Could not write the report: " + e.Message); }
        }

        public void Dispose()
        {
            if (disposed) return;
            // Report before tearing down so window and feed state are still readable.
            if (feed != null) WriteReport();
            disposed = true;
            anim.Stop(); slow.Stop(); relayoutTimer.Stop(); testTimer.Stop();
            if (hook != IntPtr.Zero) { Native.UnhookWinEvent(hook); hook = IntPtr.Zero; }
            if (msg != null) { if (hotkeyOk) Native.UnregisterHotKey(msg.Handle, 1); msg.Dispose(); }
            ClosePanel();
            if (tray != null) { tray.Visible = false; tray.Dispose(); }
            if (menu != null) menu.Dispose();
            if (trayIcon != null) trayIcon.Dispose();
            foreach (var w in windows) { w.Hide(); w.Dispose(); }
            windows.Clear();
            if (feed != null) feed.Dispose();
            if (sprites != null) sprites.Dispose();
            if (invoker != null) invoker.Dispose();
            anim.Dispose(); slow.Dispose(); relayoutTimer.Dispose(); testTimer.Dispose();
        }
    }
}
