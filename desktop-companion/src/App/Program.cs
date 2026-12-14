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
        public string Report, ArtDir, ConfigPath, DataDir, StoreUrl;
        /// <summary>Test only: drop characters at screen points (feet), as a drag would, after start-up.</summary>
        public List<PlaceRequest> Places = new List<PlaceRequest>();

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
                else if (a == "--data") o.DataDir = next();
                else if (a == "--store-token") o.StoreUrl = next();
                else if (a == "--place")
                {
                    string id = next(); int x, y;
                    if (id != null && int.TryParse(next(), NumberStyles.AllowLeadingSign, CultureInfo.InvariantCulture, out x) && int.TryParse(next(), NumberStyles.AllowLeadingSign, CultureInfo.InvariantCulture, out y))
                        o.Places.Add(new PlaceRequest { Id = id, X = x, Y = y });
                }
            }
            return o;
        }

        static int ParseInt(string s)
        {
            int n;
            return int.TryParse(s, NumberStyles.None, CultureInfo.InvariantCulture, out n) ? Math.Min(n, 3600) : 0;
        }
    }

    sealed class PlaceRequest { public string Id; public int X, Y; }

    static class Program
    {
        [STAThread]
        static int Main(string[] args)
        {
            var opts = Options.Parse(args);
            if (opts.DataDir != null) Paths.Override = Path.GetFullPath(opts.DataDir);
            if (opts.StoreUrl != null) return StoreToken(opts);
            InstallCrashHandlers();
            DpiMode = EnableDpiAwareness();
            WerExcluded = ExcludeFromErrorReporting();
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

        /// <summary>
        /// Headless enrolment, the same steps as Tray, Connect: `MissionControlCompanion.exe --store-token https://host` with the
        /// read-only token on standard input. The address and token are checked as the dialog checks them, the token goes into
        /// the same DPAPI store (tied to that address) and the address into the settings. Nothing is printed or logged.
        /// Exit codes: 0 stored, 10 address refused, 11 not a token, 12 could not be stored.
        /// </summary>
        static int StoreToken(Options opts)
        {
            string url = opts.StoreUrl.Trim().TrimEnd('/');
            if (CompanionConfig.CheckUrl(url) != null || TokenBinding.Origin(url) == null) return 10;
            string token = null;
            try { token = Console.In.ReadLine(); } catch (Exception) { }
            token = token == null ? "" : token.Trim();
            if (!CompanionConfig.TokenLooksValid(token) || InteractiveToken.LooksValid(token)) return 11;
            try
            {
                string path = opts.ConfigPath ?? Paths.Config;
                Directory.CreateDirectory(Path.GetDirectoryName(path));
                var c = File.Exists(path) ? CompanionConfig.Parse(File.ReadAllText(path)) : CompanionConfig.Defaults();
                c.MissionControlUrl = url;
                TokenStore.Save(url, token);
                File.WriteAllText(path, c.Serialize(), new UTF8Encoding(false));
                return 0;
            }
            catch (Exception) { return 12; }
        }

        /// <summary>
        /// Unhandled failures write one fixed line (category and exception type) to the log, never a message, stack or
        /// object dump, so nothing a failure carried (a header, a reply) can reach the disk this way.
        /// </summary>
        static void InstallCrashHandlers()
        {
            Application.SetUnhandledExceptionMode(UnhandledExceptionMode.CatchException);
            Application.ThreadException += (s, e) =>
            {
                Log.Write("Unexpected failure on the interface thread (" + (e.Exception == null ? "unknown" : e.Exception.GetType().Name) + "); the companion is closing.");
                Application.ExitThread();
            };
            AppDomain.CurrentDomain.UnhandledException += (s, e) =>
            {
                var ex = e.ExceptionObject as Exception;
                Log.Write("Unexpected failure (" + (ex == null ? "unknown" : ex.GetType().Name) + "); the companion stopped.");
            };
        }

        /// <summary>
        /// Asks Windows Error Reporting not to collect crash reports (which can include memory) for this program, for the
        /// current user only (WerAddExcludedApplication with bAllUsers = false, which writes
        /// HKCU\Software\Microsoft\Windows\Windows Error Reporting\ExcludedApplications). Returns what happened.
        /// </summary>
        static string ExcludeFromErrorReporting()
        {
            try
            {
                string exe = Path.GetFileName(Application.ExecutablePath);
                int hr = Native.WerAddExcludedApplication(exe, false);
                bool listed = false;
                using (var key = Microsoft.Win32.Registry.CurrentUser.OpenSubKey(@"Software\Microsoft\Windows\Windows Error Reporting\ExcludedApplications"))
                    listed = key != null && key.GetValue(exe) != null;
                return hr == 0 && listed ? "excluded for this user (verified in HKCU)" : "not confirmed (result 0x" + hr.ToString("X8") + ", listed " + listed + ")";
            }
            catch (Exception e) { return "not available (" + e.GetType().Name + ")"; }
        }

        public static string WerExcluded = "not attempted";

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

    /// <summary>One character on the desktop: its own small window, where it stands, and what it is doing.</summary>
    sealed class Runtime
    {
        public string Id;
        public CharacterArt Art;
        public Behaviour B;
        public LayeredWindow Win;
        public Walker W = new Walker();
        /// <summary>Feet position in physical screen pixels (W.X is the centre).</summary>
        public int FeetY;
        /// <summary>What it stands on in desktop mode (a floor or a window's top edge); null in floating mode.</summary>
        public Surface On;
        public double HomeX, Scale = 1;
        public int SizePx, Headroom;
        public bool Placed, WasWalking, WasShown, Painted, Dragging;
        public long WalkStart, StoppedAt = -1;
        public Bitmap Frame;
        public Badge DrawnBadge;
        public int WinX, WinY, GrabX, GrabY;
        public int WinW { get { return SizePx; } }
        public int WinH { get { return SizePx + Headroom; } }
    }

    sealed class Controller : IDisposable
    {
        const long StandHoldMs = 2500;
        const int InteractHotkeyId = 1, HideHotkeyId = 2;
        static readonly string[] LayoutOrder = { "claude", "chatgpt", "gemini", "qwen", "meta", "grok", "sys", "ozo" };

        readonly Options opts;
        readonly Stopwatch clock = Stopwatch.StartNew();
        readonly SeededRandom rng = new SeededRandom((uint)Environment.TickCount);
        readonly FormsTimer anim = new FormsTimer(), slow = new FormsTimer(), relayoutTimer = new FormsTimer(), ledgeTimer = new FormsTimer(), testTimer = new FormsTimer();
        readonly Dictionary<string, Runtime> chars = new Dictionary<string, Runtime>();
        /// <summary>Image names by pid, each with the process's creation time so a reused pid is never matched to an old name.</summary>
        readonly Dictionary<uint, KeyValuePair<long, string>> processNames = new Dictionary<uint, KeyValuePair<long, string>>();
        readonly uint ownPid = (uint)Process.GetCurrentProcess().Id;
        readonly StringBuilder report = new StringBuilder();
        CompanionConfig cfg;
        Dictionary<string, CharacterArt> arts;
        Sprites sprites;
        List<ScreenInfo> screens = new List<ScreenInfo>();
        List<Surface> floors = new List<Surface>(), ledges = new List<Surface>();
        LayeredWindow label;
        string labelText;
        double labelScale;
        FeedClient feed;
        Control invoker;
        MessageWindow msg;
        NotifyIcon tray;
        ContextMenuStrip menu;
        Icon trayIcon;
        InfoPanel panel;
        InteractiveClient interactive;
        InteractiveWindow interactiveWindow;
        string interactiveState = "none stored";
        Native.WinEventProc hookProc;
        IntPtr hook;
        bool interact, reducedMotion, interactKeyOk, hideKeyOk, disposed, userHidden, reported;
        readonly MissionControlCompanion.Core.Appearance appear = new MissionControlCompanion.Core.Appearance();
        PauseDecision pause;
        string screenSignature, lastFeedLine;
        long lastTick;
        int repaints, moves, ledgeScans, fallsToFloor, rides;
        TimeSpan cpuAtStart, cpuAtHide;
        long wallAtStart, wallAtHide = -1;
        public int ExitCode;

        public Controller(Options opts) { this.opts = opts; }

        string ConfigPath { get { return opts.ConfigPath ?? Paths.Config; } }
        bool Floating { get { return cfg.Mode == "floating"; } }
        /// <summary>Characters take the mouse on their drawn pixels only (never focus): always, or only in Interact mode.</summary>
        bool Clickable { get { return interact || cfg.AlwaysClickable; } }
        bool FramesArePhysical { get { return Program.DpiMode.StartsWith("per-monitor"); } }

        public bool Start()
        {
            Note("Mission Control companion " + typeof(Controller).Assembly.GetName().Version + ", started " + DateTime.Now.ToString("yyyy-MM-dd HH:mm:ss"));
            Note("DPI awareness: " + Program.DpiMode);
            Note("Windows Error Reporting: " + Program.WerExcluded);
            if (!FramesArePhysical) Log.Write("DPI awareness: " + Program.DpiMode);
            Note("Windows " + Environment.OSVersion.Version + ", .NET runtime " + Environment.Version + ", 64-bit process: " + Environment.Is64BitProcess);
            cfg = LoadConfig();
            string artDir = opts.ArtDir ?? Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "art");
            try
            {
                string v01 = File.ReadAllText(Path.Combine(artDir, "v0.1", "manifest.json"));
                string v02Path = Path.Combine(artDir, "v0.2", "manifest.json");
                string v02 = File.Exists(v02Path) ? File.ReadAllText(v02Path) : null;
                if (v02 == null) Note("Animation pack v0.2 not found in the art folder; using v0.1 art only.");
                // The registry: a character's rigged v0.3 atlas is used as soon as build.ps1 has copied one in.
                Func<string, string> v03 = id =>
                {
                    var p = Path.Combine(artDir, "v0.3", id, "atlas.json");
                    return File.Exists(p) ? File.ReadAllText(p) : null;
                };
                arts = ManifestReader.Parse(v01, v02, v03);
                sprites = new Sprites(artDir);
                foreach (var a in arts.Values) sprites.Get(a, 64); // load every sheet once now, so a missing file fails here
            }
            catch (Exception e)
            {
                Log.Write("Could not load the character art (" + Log.Category(e) + ").");
                Note("ART ERROR: " + Log.Category(e));
                if (opts.ExitAfter == 0) MessageBox.Show("The companion could not load the character art from:\n" + artDir + "\n\n(" + Log.Category(e) + ")\n\nRun build.ps1 again; it copies the art next to the program.", "Mission Control companion");
                WriteReport();
                return false;
            }
            foreach (var id in Cast.Ids)
            {
                var a = arts[id];
                Note(string.Format("Art {0}: source {1}; idle {2} frames ({3}); walk: {4}; stand: {5}", a.Id, a.Source, a.Idle.Frames, a.Idle.Quality ?? "?",
                    a.HasWalk ? a.WalkRight.Frames + " frames" : "none: stands in place, labelled not yet animated",
                    a.StandRight != null ? "stand_SE/SW" : "idle"));
            }

            invoker = new Control();
            invoker.CreateControl();
            reducedMotion = !Native.ClientAnimationsOn();
            Note("Windows animation effects on: " + !reducedMotion);
            foreach (var id in Cast.Ids)
            {
                var r = new Runtime { Id = id, Art = arts[id] };
                r.W.Id = id;
                r.W.Restless = 8 + rng.Next() * 20;
                r.Win = new LayeredWindow("Mission Control companion: " + r.Art.Name);
                var rr = r;
                r.Win.Clicked += w => OnCharacterClicked(rr);
                r.Win.DragStarted += (w, p) => OnDragStarted(rr, p);
                r.Win.DragMoved += (w, p) => OnDragMoved(rr, p);
                r.Win.DragEnded += (w, p) => OnDragEnded(rr, p);
                r.Win.DisplayChanged += RequestRelayout;
                chars[id] = r;
            }
            label = new LayeredWindow("Mission Control companion: status");
            label.Clicked += w => OnLabelClicked();
            label.DisplayChanged += RequestRelayout;

            msg = new MessageWindow();
            msg.OnMessage = OnBroadcast;
            RegisterHotkeys();

            feed = new FeedClient(invoker);
            feed.Changed += OnFeedChanged;
            BuildTray();

            anim.Tick += delegate { Tick(); };
            slow.Interval = 2000;
            slow.Tick += delegate { SlowTick(); };
            relayoutTimer.Interval = 400;
            relayoutTimer.Tick += delegate { relayoutTimer.Stop(); Relayout(false); };
            ledgeTimer.Interval = 300;
            ledgeTimer.Tick += delegate { RefreshLedges(); };

            hookProc = OnForegroundEvent;
            hook = Native.SetWinEventHook(Native.EVENT_SYSTEM_FOREGROUND, Native.EVENT_SYSTEM_FOREGROUND, IntPtr.Zero, hookProc, 0, 0, Native.WINEVENT_OUTOFCONTEXT | Native.WINEVENT_SKIPOWNPROCESS);
            Note("Foreground hook installed: " + (hook != IntPtr.Zero));
            Note("Mode: " + cfg.Mode + "; focus: " + cfg.FocusMode + "; gaming mode: " + cfg.GamingMode + "; window edges: " + cfg.WindowEdges + "; free roaming: " + cfg.FreeRoam);
            try { Note("Start with Windows: " + (AutostartStore.IsOn() ? "on" : "off") + " (read only at start)"); }
            catch (Exception e) { Note("Start with Windows: could not be read (" + e.GetType().Name + ")"); }

            feed.Configure(cfg, opts.Demo);
            ConfigureInteractive();
            Relayout(true);
            EvaluatePause();
            slow.Start();
            if (!pause.Paused) StartAnim();

            StartTestHooks();
            cpuAtStart = Process.GetCurrentProcess().TotalProcessorTime;
            wallAtStart = clock.ElapsedMilliseconds;
            return true;
        }

        void StartTestHooks()
        {
            if (opts.Places.Count > 0)
            {
                var placeTimer = new FormsTimer { Interval = 1500 };
                placeTimer.Tick += delegate
                {
                    placeTimer.Stop();
                    placeTimer.Dispose();
                    foreach (var p in opts.Places)
                    {
                        Runtime r;
                        if (!chars.TryGetValue(p.Id, out r)) { Note("Test: unknown character " + p.Id); continue; }
                        RefreshLedges();
                        Note(string.Format("Test: dropping {0} at {1},{2} (as a drag would).", p.Id, p.X, p.Y));
                        Place(r, p.X, p.Y, true);
                        Note("  landed on " + Where(r) + " at x " + (int)r.W.X + ", feet " + r.FeetY);
                    }
                    Tick();
                };
                placeTimer.Start();
            }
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
                Log.Write("Settings could not be read (" + Log.Category(e) + "); using defaults and leaving the file alone.");
                Note("Settings unreadable, defaults used: " + Log.Category(e));
                return CompanionConfig.Defaults();
            }
        }

        /// <summary>Writes a new file next to the old one, then swaps it in, so a failure never leaves half a file.</summary>
        void SaveConfig()
        {
            var tmp = ConfigPath + "." + Guid.NewGuid().ToString("N") + ".tmp";
            try
            {
                File.WriteAllText(tmp, cfg.Serialize(), new UTF8Encoding(false));
                if (File.Exists(ConfigPath)) File.Replace(tmp, ConfigPath, null, true);
                else File.Move(tmp, ConfigPath);
            }
            catch (Exception e) { Log.Write("Could not save settings (" + Log.Category(e) + ")."); }
            finally { try { if (File.Exists(tmp)) File.Delete(tmp); } catch (Exception) { } }
        }

        void RegisterHotkeys()
        {
            if (interactKeyOk) Native.UnregisterHotKey(msg.Handle, InteractHotkeyId);
            if (hideKeyOk) Native.UnregisterHotKey(msg.Handle, HideHotkeyId);
            interactKeyOk = Register(InteractHotkeyId, cfg.InteractHotkey, "interact");
            hideKeyOk = Register(HideHotkeyId, cfg.HideHotkey, "hide");
        }

        /// <summary>RegisterHotKey refuses a combination another program holds; the companion then says so and carries on.</summary>
        bool Register(int id, string text, string what)
        {
            Hotkey hk;
            if (!Hotkey.TryParse(text, out hk)) { Note("The " + what + " shortcut is not valid; none registered."); return false; }
            bool ok = Native.RegisterHotKey(msg.Handle, id, hk.Modifiers | Hotkey.ModNoRepeat, hk.VirtualKey);
            if (!ok) Log.Write("The " + what + " shortcut " + text + " is taken by another program; use the tray menu instead.");
            Note("The " + what + " shortcut " + text + " registered: " + ok);
            return ok;
        }

        // ---------- monitors, floors and window edges ----------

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

        int LargestSize() { return Cast.Ids.Where(id => cfg.Visible(id)).Select(id => cfg.SizeFor(id)).DefaultIfEmpty(cfg.SizePx).Max(); }

        bool UsesLedges { get { return !Floating && cfg.WindowEdges; } }

        void RefreshLedges()
        {
            if (disposed) return;
            if (!UsesLedges) { ledges = new List<Surface>(); ledgeTimer.Stop(); return; }
            ledges = World.Ledges(WindowScan.Read(ownPid, FramesArePhysical), screens, LargestSize(), 40);
            ledgeScans++;
            bool anyOnLedge = false, anyDragging = false;
            foreach (var r in chars.Values)
            {
                if (r.Dragging) { anyDragging = true; continue; }
                if (r.On == null || r.On.IsFloor) continue;
                double newX;
                var s = World.Follow(r.On.WindowId, r.On.WindowX, r.W.X, ledges, out newX);
                if (s != null)
                {
                    double dx = newX - r.W.X;
                    if (Math.Abs(dx) >= 1 || s.Y != r.FeetY) { rides++; if (rides <= 5) Note(r.Id + " rode along with its window (moved " + (int)Math.Round(dx) + ", " + (s.Y - r.FeetY) + " px)."); }
                    r.W.X = newX; r.W.TargetX += dx; r.HomeX += dx;
                    r.On = s;
                    r.FeetY = s.Y;
                    anyOnLedge = true;
                }
                else
                {
                    // The window closed, moved under another, was minimised or maximised: back to the floor below.
                    fallsToFloor++;
                    Note(r.Id + " went back to the floor: its window edge went away (closed, covered, minimised or maximised) at " + (clock.ElapsedMilliseconds / 1000.0).ToString("0.0", CultureInfo.InvariantCulture) + " s.");
                    Place(r, r.W.X, r.FeetY, false, true);
                }
            }
            if (anyOnLedge || anyDragging) { if (!ledgeTimer.Enabled) ledgeTimer.Start(); }
            else ledgeTimer.Stop();
        }

        /// <summary>
        /// Puts a character down at a screen point (feet). Desktop mode: on the first window edge or floor at or below the
        /// point. Floating mode: exactly there, kept on a monitor. byHand saves the spot in the settings.
        /// </summary>
        void Place(Runtime r, double x, double feetY, bool byHand, bool floorOnly = false)
        {
            int ix = (int)Math.Round(x), iy = (int)Math.Round(feetY);
            if (Floating)
            {
                var s = World.ScreenAt(screens, ix, iy - 1) ?? (screens.Count > 0 ? screens[0] : null);
                double scale = s == null ? 1 : s.Scale;
                int size = Math.Max(24, (int)Math.Round(cfg.SizeFor(r.Id) * scale * r.Art.Scale));
                World.ClampFloating(screens, size, ref ix, ref iy);
                r.On = null;
                r.Scale = scale;
                r.FeetY = iy;
                r.W.X = r.W.TargetX = r.HomeX = ix;
            }
            else
            {
                double landX;
                var target = World.DropTarget(x, feetY, floors, floorOnly || !UsesLedges ? new List<Surface>() : ledges, 12, out landX);
                if (target == null) return;
                r.On = target;
                r.Scale = target.Scale;
                if (target.IsFloor)
                {
                    double half = cfg.SizeFor(r.Id) * target.Scale * r.Art.Scale / 2;
                    landX = Math.Max(target.X0 + half, Math.Min(target.X1 - half, landX));
                }
                r.FeetY = target.Y;
                r.W.X = r.W.TargetX = r.HomeX = landX;
                if (!target.IsFloor && !ledgeTimer.Enabled) ledgeTimer.Start();
            }
            r.W.Away = false;
            r.W.Walking = false;
            r.Placed = true;
            r.SizePx = Math.Max(24, (int)Math.Round(cfg.SizeFor(r.Id) * r.Scale * r.Art.Scale));
            r.Headroom = (int)Math.Round(Layout.BadgeHeadroomLogical * r.Scale);
            r.Painted = false;
            if (byHand)
            {
                cfg.Positions[r.Id] = new[] { (int)Math.Round(r.W.X), r.FeetY };
                SaveConfig();
            }
        }

        static string Where(Runtime r)
        {
            if (r.On == null) return "floating";
            return r.On.IsFloor ? "the floor (taskbar edge)" : "a window's top edge";
        }

        void Relayout(bool force)
        {
            var now = EnumerateScreens();
            var sig = string.Join(";", now.Select(s => s.Id + "=" + s.Bounds + "/" + s.Work + "@" + s.Scale.ToString("0.###", CultureInfo.InvariantCulture) + (s.Primary ? "P" : "")));
            if (!force && sig == screenSignature) return;
            bool first = screenSignature == null;
            bool monitorsChanged = sig != screenSignature;
            screenSignature = sig;
            screens = now;
            if (monitorsChanged)
            {
                Note((first ? "Monitors: " : "Monitors changed: ") + screens.Count);
                foreach (var s in screens) Note(string.Format("  {0} primary={1} bounds={2} work={3} scale={4}", s.Id, s.Primary, s.Bounds, s.Work, s.Scale));
            }
            ClosePanel();
            floors = World.Floors(screens, cfg.Monitors);
            if (first) foreach (var f in floors) Note("  floor: " + f);
            RefreshLedges();

            // Default spots: spread along the bottom of the monitors, as before. A spot put by hand wins.
            var strips = Layout.Strips(screens, cfg.SizePx, cfg.Monitors);
            var slots = Layout.Assign(LayoutOrder.Where(id => cfg.Visible(id)).ToList(), strips);
            var keep = new HashSet<string>();
            foreach (var id in LayoutOrder)
            {
                var r = chars[id];
                int[] saved;
                if (r.Placed && !first) Place(r, r.W.X, r.FeetY, false);
                else if (cfg.Positions.TryGetValue(id, out saved)) Place(r, saved[0], saved[1], false);
                else
                {
                    var slot = slots.FirstOrDefault(s => s.Id == id);
                    if (slot != null) Place(r, strips[slot.StripIndex].Rect.X + slot.HomeX, strips[slot.StripIndex].Screen.Work.Bottom, false);
                    else if (floors.Count > 0) Place(r, (floors[0].X0 + floors[0].X1) / 2.0, floors[0].Y, false);
                }
                if (first) Note(string.Format("  {0}: {1} at x {2:0}, feet {3}, {4} px", id, Where(r), r.W.X, r.FeetY, r.SizePx));
                keep.Add(Sprites.Key(r.Id, r.SizePx));
            }
            sprites.Retain(keep);
            labelText = null; // repaint the label at its new place
            RefreshBehaviours();
            Tick();
        }

        // ---------- behaviour and animation ----------

        void OnFeedChanged()
        {
            appear.Update(feed.State, clock.ElapsedMilliseconds);
            RefreshBehaviours();
            // A timeline of what was shown, for the report: our own closed-list words and counts only.
            var st = feed.State;
            var line = st.Mode + (st.Snapshot != null && st.Mode == FeedMode.Live ? ", approvals " + st.Snapshot.ApprovalsPending : "") + ": " +
                string.Join(", ", LayoutOrder.Select(id => chars[id].B == null ? id + " ?" : id + " " + (chars[id].B.Shown ? chars[id].B.Activity.ToString() + (chars[id].B.Badge != Badge.None ? "/" + chars[id].B.Badge : "") : "not shown")));
            if (line != lastFeedLine) { Note("Feed at " + (clock.ElapsedMilliseconds / 1000.0).ToString("0.0", CultureInfo.InvariantCulture) + " s: " + line); lastFeedLine = line; }
            UpdateTray();
            if (!pause.Paused) { Tick(); StartAnim(); }
        }

        void RefreshBehaviours()
        {
            foreach (var r in chars.Values)
                r.B = StateMapping.For(r.Id, feed.State, cfg, r.Art.HasWalk, reducedMotion);
        }

        void StartAnim()
        {
            lastTick = clock.ElapsedMilliseconds;
            anim.Interval = 50;
            anim.Start();
        }

        bool ShowsNow(Runtime r) { return r.Placed && r.B != null && r.B.Shown && Focus.Allows(cfg.FocusMode, r.Id) && !pause.Paused && appear.Present(r.Id, clock.ElapsedMilliseconds, cfg); }

        /// <summary>The span a character may stroll in now, as the Walker's slot (absolute pixels).</summary>
        Slot RangeFor(Runtime r)
        {
            var slot = new Slot { Id = r.Id, HomeX = r.HomeX, MinX = r.HomeX, MaxX = r.HomeX };
            if (r.On == null) return slot;
            double half = r.On.IsFloor ? r.SizePx / 2.0 : 0;
            double min = r.On.X0 + half, max = r.On.X1 - half;
            if (!cfg.FreeRoam || !r.On.IsFloor) { min = Math.Max(min, r.HomeX - 4 * r.SizePx); max = Math.Min(max, r.HomeX + 4 * r.SizePx); }
            if (max < min) max = min = r.HomeX;
            slot.MinX = min; slot.MaxX = max;
            return slot;
        }

        void Tick()
        {
            if (disposed) return;
            long now = clock.ElapsedMilliseconds;
            double dt = Math.Min(0.25, Math.Max(0, (now - lastTick) / 1000.0));
            lastTick = now;
            long wake = 1000;
            foreach (var id in LayoutOrder)
            {
                var r = chars[id];
                if (!ShowsNow(r))
                {
                    if (r.Win.Visible) r.Win.Hide();
                    r.WasShown = false;
                    continue;
                }
                bool canMove = !Floating && !reducedMotion && (r.Art.HasWalk || cfg.StillsMayGlide);
                var slot = RangeFor(r);
                if (!r.WasShown)
                {
                    // Appearing (Ozo when approvals arrive): walk in from a little way off, with real walk frames only.
                    if (canMove && r.Id == "ozo" && !r.Dragging) { r.W.X = Math.Max(slot.MinX, r.HomeX - 3 * r.SizePx); r.W.TargetX = r.HomeX; }
                    r.WasShown = true;
                }
                var set = sprites.Get(r.Art, r.SizePx);
                Bitmap frame;
                long until = long.MaxValue;
                if (r.Dragging)
                {
                    frame = (r.W.FacingLeft ? set.StandLeft : set.StandRight) ?? set.Still;
                }
                else
                {
                    r.W.Step(dt, slot, canMove, r.B.MayStroll, Walker.Speed(r.Id, r.Scale), rng);
                    if (r.W.Walking)
                    {
                        if (!r.WasWalking) r.WalkStart = now;
                        if (r.Art.HasWalk && !reducedMotion)
                        {
                            var spec = r.W.FacingLeft ? r.Art.WalkLeft : r.Art.WalkRight;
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
                }
                wake = Math.Min(wake, until);

                if (!r.Dragging)
                {
                    r.WinX = (int)Math.Round(r.W.X - r.WinW / 2.0);
                    r.WinY = r.FeetY - r.WinH;
                    var monitor = World.ScreenAt(screens, (int)r.W.X, r.FeetY - 1);
                    int lift = StationMotion.FlightLift(feed.State, r.Id, cfg.WalkingEnabled, pause.Paused || Floating || r.B.Still || panel != null, reducedMotion,
                        now, r.SizePx, monitor == null ? 0 : r.WinY - monitor.Work.Y);
                    r.WinY -= lift;
                    if (lift > 0) wake = Math.Min(wake, 66);
                }
                if (!r.Painted || r.Win.NeedsFullRedraw || frame != r.Frame || r.DrawnBadge != r.B.Badge || r.Win.SurfaceWidth != r.WinW || r.Win.SurfaceHeight != r.WinH)
                    Paint(r, frame, set);
                else
                {
                    r.Win.MoveTo(r.WinX, r.WinY);
                    moves++;
                }
                if (!r.Win.Visible)
                {
                    r.Win.SetClickThrough(!Clickable);
                    r.Win.Show();
                    r.Win.KeepOnTop();
                }
            }
            UpdateLabel();
            anim.Interval = (int)Math.Max(30, Math.Min(1000, wake));
        }

        void Paint(Runtime r, Bitmap frame, SpriteSet set)
        {
            var w = r.Win;
            w.EnsureSurface(r.WinW, r.WinH);
            w.Clear();
            w.Canvas.DrawImageUnscaled(frame, 0, r.Headroom);
            if (r.B.Badge != Badge.None)
            {
                double s = r.Scale;
                int dia = (int)Math.Round(14 * s);
                int cx = Math.Min(r.WinW - dia / 2 - 1, r.WinW / 2 + (int)Math.Round(r.WinW * 0.18));
                int cy = Math.Max(dia / 2 + 1, r.Headroom + set.ContentTop - dia / 2 - (int)Math.Round(2 * s));
                MissionControlCompanion.Paint.Badge(w.Canvas, r.B.Badge, cx, cy, s);
            }
            w.Present(r.WinX, r.WinY);
            r.Frame = frame;
            r.DrawnBadge = r.B.Badge;
            r.Painted = true;
            repaints++;
        }

        /// <summary>The mode label ("Demo — not connected") sits just above the taskbar at the right of the main monitor.</summary>
        void UpdateLabel()
        {
            string text = null;
            switch (feed.State.Mode)
            {
                case FeedMode.Live: text = null; break;
                case FeedMode.Stale: text = "Lost contact with Mission Control"; break;
                case FeedMode.Refused: text = "Not connected"; break;
                default: text = StateMapping.DemoLabel; break;
            }
            var primary = screens.FirstOrDefault(sc => sc.Primary) ?? screens.FirstOrDefault();
            if (text == null || primary == null || pause.Paused || cfg.FocusMode == "all")
            {
                if (label.Visible) label.Hide();
                labelText = null;
                return;
            }
            if (text == labelText && label.Visible && !label.NeedsFullRedraw) return;
            double s = primary.Scale;
            int w = (int)Math.Round(214 * s), h = (int)Math.Round(26 * s), pad = (int)Math.Round(8 * s);
            label.EnsureSurface(w, h);
            label.Clear();
            MissionControlCompanion.Paint.Pill(label.Canvas, new Rectangle(0, 0, w - 1, h - 1), text, s);
            label.Present(primary.Work.Right - w - pad, primary.Work.Bottom - h - pad);
            labelText = text;
            labelScale = s;
            if (!label.Visible)
            {
                label.SetClickThrough(!interact);
                label.Show();
                label.KeepOnTop();
            }
        }

        // ---------- pausing ----------

        void OnForegroundEvent(IntPtr h, uint evt, IntPtr hwnd, int obj, int child, uint thread, uint time)
        {
            EvaluatePause();
            if (ledgeTimer.Enabled) RefreshLedges();
        }

        void SlowTick()
        {
            EvaluatePause();
            feed.CheckAge();
            slow.Interval = pause.Paused ? 3000 : 2000;
            if (pause.Paused) return;
            // A character that finished and has lingered long enough goes now, with no new report needed.
            long nowMs = clock.ElapsedMilliseconds;
            foreach (var r in chars.Values) if (r.Win.Visible && !appear.Present(r.Id, nowMs, cfg)) { Tick(); break; }
            // A window whose last compositor update failed is repainted whole on the next tick; others stay on top.
            bool any = false;
            foreach (var r in chars.Values) if (r.Win.Visible && r.Win.NeedsFullRedraw) any = true;
            if (any) Tick();
            if (panel == null) { foreach (var r in chars.Values) r.Win.KeepOnTop(); label.KeepOnTop(); }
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
            // The visible frame, without the invisible resize borders GetWindowRect includes. DWM reports it in physical
            // pixels, so it is compared with the monitor only when this process is per-monitor aware (same space).
            fg.FrameRect = FramesArePhysical ? Native.FrameBounds(hwnd) : new RectI();
            fg.IsVisible = Native.IsWindowVisible(hwnd);
            fg.IsCloaked = Native.IsCloaked(hwnd);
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
            // The process is opened every time (cheap) so its identity is checked: a cached name is used only when the
            // creation time still matches, since Windows reuses pids. Failures are never cached, so a process that refused
            // once (or a pid that now belongs to Resolve) is asked again next time.
            var h = Native.OpenProcess(Native.PROCESS_QUERY_LIMITED_INFORMATION, false, pid);
            if (h == IntPtr.Zero) { processNames.Remove(pid); return null; }
            try
            {
                long created, exited, kernel, user;
                if (!Native.GetProcessTimes(h, out created, out exited, out kernel, out user)) created = -1;
                KeyValuePair<long, string> hit;
                if (created >= 0 && processNames.TryGetValue(pid, out hit) && hit.Key == created) return hit.Value;
                var sb = new StringBuilder(1024);
                int size = sb.Capacity;
                if (!Native.QueryFullProcessImageName(h, 0, sb, ref size)) { processNames.Remove(pid); return null; }
                string name = Path.GetFileName(sb.ToString());
                if (created >= 0)
                {
                    if (processNames.Count > 256) processNames.Clear();
                    processNames[pid] = new KeyValuePair<long, string>(created, name);
                }
                return name;
            }
            finally { Native.CloseHandle(h); }
        }

        void EvaluatePause()
        {
            if (disposed) return;
            var fg = ReadForeground();
            var d = PauseRules.Decide(fg, cfg.HeavyApps, cfg.NeverPauseApps, cfg.PauseOnFullScreen, userHidden, cfg.GamingMode);
            if (d.Reason == pause.Reason && d.Detail == pause.Detail) return;
            bool was = pause.Paused;
            pause = d;
            Note("Pause state: " + (d.Paused ? d.Text : "showing") + " (at " + (clock.ElapsedMilliseconds / 1000.0).ToString("0.0", CultureInfo.InvariantCulture) + " s; in front: " + (fg.ProcessName ?? "?") + ", class " + fg.ClassName + ", window " + fg.WindowRect + ", frame " + fg.FrameRect + ", caption " + fg.HasCaption + ", maximised " + fg.IsMaximized + ", visible " + fg.IsVisible + ", cloaked " + fg.IsCloaked + ", monitor " + fg.MonitorBounds + ", notification state " + fg.NotificationState + ")");
            if (d.Paused && !was)
            {
                anim.Stop();
                ledgeTimer.Stop();
                feed.Suspend();
                ClosePanel();
                foreach (var r in chars.Values) { r.Win.Hide(); r.Dragging = false; }
                label.Hide();
                labelText = null;
            }
            else if (!d.Paused && was)
            {
                foreach (var r in chars.Values) r.Painted = false;
                RefreshLedges();
                lastTick = clock.ElapsedMilliseconds;
                Tick();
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
            if (m.Msg == Native.WM_HOTKEY)
            {
                int id = m.WParam.ToInt32();
                if (id == InteractHotkeyId) ToggleInteract();
                else if (id == HideHotkeyId) SetUserHidden(!userHidden);
            }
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
            foreach (var r in chars.Values) r.Win.SetClickThrough(!Clickable);
            label.SetClickThrough(!interact);
            if (!interact) ClosePanel();
            UpdateTray();
            if (tray != null && interact)
                tray.ShowBalloonTip(3000, "Mission Control companion", "Interact mode: click a character to see what it is doing, or drag it somewhere else. Press " + cfg.InteractHotkey + " again to make them click-through.", ToolTipIcon.None);
        }

        void OnDragStarted(Runtime r, Point at)
        {
            ClosePanel();
            r.Dragging = true;
            r.GrabX = at.X - r.WinX;
            r.GrabY = at.Y - r.WinY;
            RefreshLedges();
        }

        void OnDragMoved(Runtime r, Point p)
        {
            if (!r.Dragging) return;
            r.WinX = p.X - r.GrabX;
            r.WinY = p.Y - r.GrabY;
            r.Win.MoveTo(r.WinX, r.WinY);
        }

        void OnDragEnded(Runtime r, Point p)
        {
            if (!r.Dragging) return;
            r.Dragging = false;
            RefreshLedges();
            Place(r, r.WinX + r.WinW / 2.0, r.WinY + r.WinH, true);
            r.W.Restless = Walker.Restlessness(r.Id, rng);
            Tick();
            if (!anim.Enabled && !pause.Paused) StartAnim();
        }

        void OnCharacterClicked(Runtime r)
        {
            ClosePanel();
            if (r.B == null) return;
            Color accent;
            try { accent = ColorTranslator.FromHtml(r.Art.Colour); } catch (Exception) { accent = Color.White; }
            string artNote = r.Art.ArtNote;
            if (!r.Art.HasWalk && cfg.StillsMayGlide) artNote += " Gliding is on in settings: it may move as an unchanged still.";
            var model = PanelModel.For(r.Id, r.Art.Name, r.Art.Role, r.B, feed.State, artNote, cfg.MissionControlUrl, appear, clock.ElapsedMilliseconds, cfg);
            if (interactive != null) model.InteractiveNote = PanelModel.InteractiveAvailable;
            ShowPanel(model, accent, r.Scale, new Point(r.WinX + r.WinW / 2, r.WinY));
        }

        void OnLabelClicked()
        {
            ClosePanel();
            var model = new PanelModel();
            model.Title = "Mission Control companion";
            model.Mode = StateMapping.ModeLine(feed.State, null);
            model.Headline = feed.State.Why ?? "Connected.";
            model.Detail = feed.Connected ? null : "To connect, Mission Control needs a read-only companion token (see the README), then use Connect in the tray menu.";
            model.LinkText = "Open Mission Control";
            var address = McAddress.Parse(cfg.MissionControlUrl);
            model.LinkUrl = address == null ? null : address.Endpoint("/office").AbsoluteUri;
            var primary = screens.FirstOrDefault(s => s.Primary) ?? screens.FirstOrDefault();
            if (primary == null) return;
            ShowPanel(model, Color.FromArgb(255, 176, 32), labelScale <= 0 ? 1 : labelScale, new Point(primary.Work.Right - 120, primary.Work.Bottom - 40));
        }

        void ShowPanel(PanelModel model, Color accent, double scale, Point anchor)
        {
            var screen = World.ScreenAt(screens, anchor.X, anchor.Y) ?? screens.FirstOrDefault();
            if (screen == null) return;
            panel = new InfoPanel(model, accent, scale, interactive == null ? null : (Action)(() => OpenInteractive(0)));
            panel.FormClosed += delegate { panel = null; };
            panel.ShowNear(anchor, new Rectangle(screen.Work.X, screen.Work.Y, screen.Work.W, screen.Work.H));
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
            menu.Opening += delegate { FillMenu(); };
            FillMenu();
            trayIcon = MakeIcon();
            tray = new NotifyIcon { Icon = trayIcon, ContextMenuStrip = menu, Visible = true };
            tray.DoubleClick += delegate { SetUserHidden(!userHidden); };
            UpdateTray();
        }

        static ToolStripMenuItem Item(string text, bool check, Action click)
        {
            var i = new ToolStripMenuItem(text) { Checked = check };
            i.Click += delegate { click(); };
            return i;
        }

        /// <summary>The tray menu is rebuilt each time it opens, so every tick mark shows the current setting.</summary>
        void FillMenu()
        {
            menu.Items.Clear();
            string line = StateMapping.ModeLine(feed.State, pause.Paused && pause.Reason != PauseReason.HiddenByUser ? pause.Text : null);
            menu.Items.Add(new ToolStripMenuItem(line) { Enabled = false });
            menu.Items.Add(new ToolStripSeparator());
            menu.Items.Add(Item((userHidden ? "Show characters" : "Hide characters") + " (" + cfg.HideHotkey + (hideKeyOk ? "" : ", shortcut unavailable") + ")", false, () => SetUserHidden(!userHidden)));
            menu.Items.Add(Item("Interact: click or drag characters (" + cfg.InteractHotkey + (interactKeyOk ? "" : ", shortcut unavailable") + ")", interact, ToggleInteract));

            var charsMenu = new ToolStripMenuItem("Characters");
            foreach (var id in Cast.Ids)
            {
                string cid = id;
                var a = arts[id];
                var sub = new ToolStripMenuItem(a.Name + (cfg.Visible(id) ? "" : " (hidden)"));
                sub.DropDownItems.Add(Item("Show" + (id == "ozo" ? " (always there)" : " (only while its work is active)"), cfg.Visible(id), () => { cfg.Characters[cid] = !cfg.Visible(cid); SaveConfig(); RefreshBehaviours(); Relayout(true); }));
                var size = new ToolStripMenuItem("Size");
                foreach (var p in new[] { 75, 100, 125, 150 })
                {
                    int pp = p;
                    size.DropDownItems.Add(Item(p + "%", cfg.SizePercent(id) == p, () => { cfg.Sizes[cid] = pp; SaveConfig(); Relayout(true); }));
                }
                sub.DropDownItems.Add(size);
                sub.DropDownItems.Add(Item("Put back in its usual spot", false, () => { cfg.Positions.Remove(cid); SaveConfig(); chars[cid].Placed = false; screenSignature = null; Relayout(true); }));
                if (!a.HasWalk) sub.DropDownItems.Add(new ToolStripMenuItem("Not yet animated: stands in place") { Enabled = false });
                charsMenu.DropDownItems.Add(sub);
            }
            menu.Items.Add(charsMenu);

            var mode = new ToolStripMenuItem("Mode");
            mode.DropDownItems.Add(Item("Desktop: stand on the taskbar and window tops", !Floating, () => SetMode("desktop")));
            mode.DropDownItems.Add(Item("Floating: stay where they are put", Floating, () => SetMode("floating")));
            mode.DropDownItems.Add(new ToolStripSeparator());
            mode.DropDownItems.Add(Item("Walk on window tops", cfg.WindowEdges, () => { cfg.WindowEdges = !cfg.WindowEdges; SaveConfig(); Relayout(true); }));
            mode.DropDownItems.Add(Item("Roam the whole taskbar", cfg.FreeRoam, () => { cfg.FreeRoam = !cfg.FreeRoam; SaveConfig(); }));
            menu.Items.Add(mode);

            var focus = new ToolStripMenuItem("Focus");
            focus.DropDownItems.Add(Item("Off: everyone", cfg.FocusMode == "off", () => SetFocus("off")));
            focus.DropDownItems.Add(Item("Only Ozo", cfg.FocusMode == "ozo", () => SetFocus("ozo")));
            focus.DropDownItems.Add(Item("Hide everyone", cfg.FocusMode == "all", () => SetFocus("all")));
            menu.Items.Add(focus);

            var fin = new ToolStripMenuItem("When a character's work finishes");
            fin.DropDownItems.Add(Item("Stay for about " + cfg.LingerSeconds + " seconds", cfg.Finished == "linger", () => SetFinished("linger")));
            fin.DropDownItems.Add(Item("Disappear at once", cfg.Finished == "disappear", () => SetFinished("disappear")));
            fin.DropDownItems.Add(Item("Go back to the office (hidden here)", cfg.Finished == "office", () => SetFinished("office")));
            menu.Items.Add(fin);
            menu.Items.Add(Item("Click characters without Interact mode", cfg.AlwaysClickable, () => { cfg.AlwaysClickable = !cfg.AlwaysClickable; SaveConfig(); foreach (var r in chars.Values) r.Win.SetClickThrough(!Clickable); UpdateTray(); }));

            var gaming = new ToolStripMenuItem("Gaming");
            gaming.DropDownItems.Add(Item("Pause automatically for full-screen apps and games", cfg.PauseOnFullScreen, () => { cfg.PauseOnFullScreen = !cfg.PauseOnFullScreen; SaveConfig(); EvaluatePause(); }));
            gaming.DropDownItems.Add(Item("Gaming mode now: hide until switched off", cfg.GamingMode, () => { cfg.GamingMode = !cfg.GamingMode; SaveConfig(); EvaluatePause(); }));
            menu.Items.Add(gaming);

            bool autoOn = false;
            try { autoOn = AutostartStore.IsOn(); } catch (Exception) { }
            menu.Items.Add(Item("Start with Windows (this user only)", autoOn, () => ToggleAutostart(!autoOn)));
            menu.Items.Add(new ToolStripSeparator());
            var chatItem = Item(interactive == null ? "Ozo chat and approvals (needs an interactive credential)…" : "Ozo chat and approvals…", false, () => OpenInteractive(0));
            menu.Items.Add(chatItem);
            menu.Items.Add(Item("Connect to Mission Control…", false, ShowConnect));
            var open = Item("Open Mission Control", false, OpenMissionControl);
            open.Enabled = CompanionConfig.CheckUrl(cfg.MissionControlUrl) == null;
            menu.Items.Add(open);
            menu.Items.Add(Item("Open settings folder", false, () => { try { Process.Start("explorer.exe", "\"" + Path.GetDirectoryName(ConfigPath) + "\""); } catch (Exception) { } }));
            menu.Items.Add(Item("Reload settings", false, ReloadSettings));
            menu.Items.Add(new ToolStripSeparator());
            menu.Items.Add(Item("Quit (Mission Control keeps running)", false, Quit));
        }

        void SetMode(string mode)
        {
            if (cfg.Mode == mode) return;
            cfg.Mode = mode;
            SaveConfig();
            Relayout(true);
            Note("Mode switched to " + mode + ".");
        }

        void SetFinished(string how)
        {
            cfg.Finished = how;
            SaveConfig();
            foreach (var r in chars.Values) if (r.Win.Visible && !appear.Present(r.Id, clock.ElapsedMilliseconds, cfg)) { Tick(); break; }
            UpdateTray();
        }

        void SetFocus(string focus)
        {
            cfg.FocusMode = focus;
            SaveConfig();
            ClosePanel();
            Tick();
            UpdateTray();
        }

        void ToggleAutostart(bool want)
        {
            try
            {
                var plan = AutostartStore.Apply(Application.ExecutablePath, want);
                Note("Start with Windows set to " + want + "; " + (plan.Note ?? "done") + ".");
                if (plan.Note != null && tray != null) tray.ShowBalloonTip(5000, "Mission Control companion", plan.Note, ToolTipIcon.None);
            }
            catch (Exception e)
            {
                Log.Write("Could not change Start with Windows (" + Log.Category(e) + ").");
            }
        }

        void ReloadSettings()
        {
            cfg = LoadConfig();
            RegisterHotkeys();
            feed.Configure(cfg, opts.Demo);
            ConfigureInteractive();
            foreach (var r in chars.Values) { r.Placed = false; r.Win.SetClickThrough(!Clickable); }
            screenSignature = null;
            Relayout(true);
            EvaluatePause();
            Note("Settings reloaded.");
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
            var tip = "MC companion: " + line;
            tray.Text = tip.Length > 63 ? tip.Substring(0, 62) + "…" : tip;
        }

        /// <summary>The tray tooltip text, for the report (tests check nothing untrusted reaches it).</summary>
        public string TrayText { get { return tray == null ? null : tray.Text; } }

        void OpenMissionControl()
        {
            var address = McAddress.Parse(cfg.MissionControlUrl);
            if (address == null) return;
            try { Process.Start(new ProcessStartInfo(address.Endpoint("/office").AbsoluteUri) { UseShellExecute = true }); }
            catch (Exception e) { Log.Write("Could not open the browser (" + e.GetType().Name + ")."); }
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
            ConfigureInteractive();
            UpdateTray();
        }

        /// <summary>
        /// The interactive client exists only when an interactive credential is stored for this exact address (and never in
        /// demo mode). The read-only feed has no access to it, so read-only mode cannot reach the interactive routes.
        /// </summary>
        void ConfigureInteractive()
        {
            if (interactiveWindow != null && !interactiveWindow.IsDisposed) interactiveWindow.Close();
            interactiveWindow = null;
            interactive = null;
            if (opts.Demo || !TokenStore.Has(TokenStore.Interactive)) { interactiveState = "none stored"; return; }
            var why = TokenStore.CheckFor(cfg.MissionControlUrl, TokenStore.Interactive);
            if (why != null) { interactiveState = "stored, not usable for this address"; return; }
            interactive = new InteractiveClient(McAddress.Parse(cfg.MissionControlUrl), o => TokenStore.ReadFor(o, TokenStore.Interactive), () => clock.ElapsedMilliseconds);
            interactiveState = "stored, not yet checked";
            var client = interactive;
            System.Threading.Tasks.Task.Run(() => client.ConnectAsync(CancellationToken.None)).ContinueWith(t =>
            {
                if (disposed || client != interactive) return;
                var p = t.Status == System.Threading.Tasks.TaskStatus.RanToCompletion ? t.Result.Problem : ApiProblem.Network;
                interactiveState = p == ApiProblem.None ? "connected (" + (client.Session.Chat ? "chat" : "") + (client.Session.Chat && client.Session.Approvals ? " and " : "") + (client.Session.Approvals ? "approvals" : "") + ")" : "refused: " + p;
                Note("Interactive credential: " + interactiveState + ".");
                if (p != ApiProblem.None) Log.Write("The interactive credential could not be used (" + p + ").");
                // Mission Control answered and refused (or has no companion routes): drop the client so the menu cannot open
                // a window that would not work. A network blip, timeout or rate limit keeps it for the next try.
                bool transient = p == ApiProblem.Network || p == ApiProblem.Timeout || p == ApiProblem.Cancelled || p == ApiProblem.RateLimited || p == ApiProblem.Busy;
                if (p != ApiProblem.None && !transient)
                {
                    if (interactiveWindow != null && !interactiveWindow.IsDisposed) interactiveWindow.Close();
                    interactiveWindow = null;
                    interactive = null;
                    UpdateTray();
                }
            }, System.Threading.Tasks.TaskScheduler.FromCurrentSynchronizationContext());
        }

        void OpenInteractive(int tab)
        {
            if (interactive == null) { ShowConnect(); return; }
            ClosePanel();
            if (interactiveWindow == null || interactiveWindow.IsDisposed)
            {
                interactiveWindow = new InteractiveWindow(interactive, cfg.MissionControlUrl);
                interactiveWindow.FormClosed += delegate { interactiveWindow = null; };
            }
            interactiveWindow.Show();
            interactiveWindow.Activate();
        }

        // ---------- shutdown and report ----------

        /// <summary>Closing the companion only stops this program: it sends nothing to Mission Control and cancels no work.</summary>
        void Quit()
        {
            ExitCode = 0;
            // Report while the windows are still up, so it shows what was on screen.
            if (feed != null) { WriteReport(); reported = true; }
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
                if (chars.Count > 0)
                {
                    Note("Repaints: " + repaints + ", moves without repaint: " + moves + ", window-edge scans: " + ledgeScans + ", rides along: " + rides + ", returns to the floor: " + fallsToFloor);
                    Note("Compositor updates: " + chars.Values.Sum(r => r.Win.Presents) + ", failed: " + chars.Values.Sum(r => r.Win.PresentFailures));
                    Note("Character windows visible now: " + chars.Values.Count(r => r.Win.Visible) + " of " + chars.Count + "; status label visible: " + (label != null && label.Visible));
                    Note("Window edges usable now: " + ledges.Count + "; floors: " + floors.Count);
                }
                if (feed != null) Note("Feed mode: " + feed.State.Mode + (feed.State.Why != null ? " (" + feed.State.Why + ")" : "") + "; requests started: " + feed.RequestsStarted);
                if (tray != null) Note("Tray tooltip: " + TrayText);
                Note("Interactive credential: " + interactiveState + "; interactive requests: " + (interactive == null ? 0 : interactive.Requests));
                foreach (var id in LayoutOrder)
                {
                    Runtime r;
                    if (!chars.TryGetValue(id, out r) || r.B == null) continue;
                    Note(StateMapping.ReportLine(id, r.B, r.W.X, r.W.Walking) + "; on " + Where(r) + ", feet " + r.FeetY + ", " + r.SizePx + " px, window " + (r.Win.Visible ? "shown" : "hidden") + " at " + r.WinX + "," + r.WinY);
                }
                Directory.CreateDirectory(Path.GetDirectoryName(Path.GetFullPath(opts.Report)));
                File.WriteAllText(opts.Report, report.ToString(), new UTF8Encoding(false));
            }
            catch (Exception e) { Log.Write("Could not write the report (" + Log.Category(e) + ")."); }
        }

        public void Dispose()
        {
            if (disposed) return;
            // Report before tearing down so window and feed state are still readable.
            if (feed != null && !reported) WriteReport();
            disposed = true;
            anim.Stop(); slow.Stop(); relayoutTimer.Stop(); ledgeTimer.Stop(); testTimer.Stop();
            if (hook != IntPtr.Zero) { Native.UnhookWinEvent(hook); hook = IntPtr.Zero; }
            if (msg != null)
            {
                if (interactKeyOk) Native.UnregisterHotKey(msg.Handle, InteractHotkeyId);
                if (hideKeyOk) Native.UnregisterHotKey(msg.Handle, HideHotkeyId);
                msg.Dispose();
            }
            ClosePanel();
            // Closing stops only this window's own streaming reply. Agent tasks and missions keep running on Mission Control.
            if (interactiveWindow != null && !interactiveWindow.IsDisposed) interactiveWindow.Close();
            if (tray != null) { tray.Visible = false; tray.Dispose(); }
            if (menu != null) menu.Dispose();
            if (trayIcon != null) trayIcon.Dispose();
            foreach (var r in chars.Values) { r.Win.Hide(); r.Win.Dispose(); }
            if (label != null) { label.Hide(); label.Dispose(); }
            // Stops polling only. Nothing is sent to Mission Control, so no server work is touched.
            if (feed != null) feed.Dispose();
            if (sprites != null) sprites.Dispose();
            if (invoker != null) invoker.Dispose();
            anim.Dispose(); slow.Dispose(); relayoutTimer.Dispose(); ledgeTimer.Dispose(); testTimer.Dispose();
        }
    }
}
