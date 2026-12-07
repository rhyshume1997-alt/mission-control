using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using MissionControlCompanion.Core;

namespace MissionControlCompanion.Tests
{
    /// <summary>
    /// A tiny command-line test harness for the companion's pure logic (no window, no network). Run test.ps1.
    /// Every status in here is a FIXTURE: made-up data in the shape of the proposed endpoint, not Mission Control output.
    /// </summary>
    static class Program
    {
        static int passed, failed;
        static string current;
        static string repoRoot;

        static int Main(string[] args)
        {
            repoRoot = args.Length > 0 ? args[0] : Path.GetFullPath(Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "..", ".."));
            var tests = typeof(Program).GetMethods(System.Reflection.BindingFlags.Static | System.Reflection.BindingFlags.NonPublic)
                .Where(m => m.Name.StartsWith("Test_")).OrderBy(m => m.MetadataToken).ToList();
            foreach (var t in tests)
            {
                current = t.Name.Substring(5);
                int before = failed;
                try { t.Invoke(null, null); }
                catch (System.Reflection.TargetInvocationException e) { Fail("threw " + e.InnerException.GetType().Name + ": " + e.InnerException.Message); }
                Console.WriteLine((failed == before ? "ok   " : "FAIL ") + current);
            }
            Console.WriteLine();
            Console.WriteLine("{0} tests, {1} assertions passed, {2} failed", tests.Count, passed, failed);
            return failed == 0 ? 0 : 1;
        }

        static void Fail(string msg) { failed++; Console.WriteLine("    " + current + ": " + msg); }
        static void True(bool cond, string msg) { if (cond) passed++; else Fail(msg); }
        static void Eq<T>(T expected, T actual, string msg)
        {
            if (EqualityComparer<T>.Default.Equals(expected, actual)) passed++;
            else Fail(msg + " (expected " + expected + ", got " + actual + ")");
        }
        static void Throws<T>(Action a, string msg) where T : Exception
        {
            try { a(); Fail(msg + " (no exception)"); }
            catch (T) { passed++; }
            catch (Exception e) { Fail(msg + " (threw " + e.GetType().Name + ")"); }
        }

        // ---------- fixtures ----------

        static CharacterStatus S(string id, Presence p, string state, string reason)
        {
            return new CharacterStatus { Id = id, Presence = p, State = state, Reason = reason };
        }

        static FeedState Live(int approvals, params CharacterStatus[] statuses)
        {
            var snap = new FeedSnapshot { At = 1, ApprovalsPending = approvals };
            snap.Statuses.AddRange(statuses);
            return new FeedState { Mode = FeedMode.Live, Snapshot = snap, ReceivedUtc = DateTime.UtcNow };
        }

        static bool Walks(string id) { return id == "sys" || id == "claude" || id == "ozo"; }

        const string FixtureFeed = @"{
  ""at"": 1765100000000,
  ""approvalsPending"": 2,
  ""statuses"": [
    { ""id"": ""claude"", ""presence"": ""live"", ""state"": ""build"", ""reason"": ""Working: FIXTURE task"", ""place"": ""station"", ""taskId"": ""t-1"", ""partner"": null, ""oneShot"": null, ""counts"": { ""running"": 1, ""waiting"": 0, ""queued"": 2 } },
    { ""id"": ""chatgpt"", ""presence"": ""available"", ""state"": ""idle"", ""reason"": ""Ready: desktop worker."", ""place"": ""station"", ""taskId"": null, ""partner"": null, ""oneShot"": { ""state"": ""celebrate"", ""key"": ""run:r1"", ""reason"": ""Finished a task."" }, ""counts"": { ""running"": 0, ""waiting"": 0, ""queued"": 0 } },
    { ""id"": ""grok"", ""presence"": ""not_connected"", ""state"": ""idle"", ""reason"": ""No authorised integration."", ""place"": ""rest"", ""taskId"": null, ""partner"": null, ""oneShot"": null, ""counts"": { ""running"": 0, ""waiting"": 0, ""queued"": 0 } },
    { ""id"": ""someone-new"", ""presence"": ""live"", ""state"": ""type"", ""reason"": ""ignored"", ""counts"": {} },
    { ""id"": ""claude"", ""presence"": ""available"", ""state"": ""idle"", ""reason"": ""duplicate, ignored"", ""counts"": {} }
  ]
}";

        // ---------- feed parsing ----------

        static void Test_FeedParser_ReadsTheProposedShape()
        {
            var s = FeedParser.Parse(FixtureFeed);
            Eq(2, s.ApprovalsPending, "approvals");
            Eq(3, s.Statuses.Count, "unknown ids and duplicates ignored");
            var c = s.Find("claude");
            Eq(Presence.Live, c.Presence, "claude presence");
            Eq("build", c.State, "claude state");
            Eq("Working: FIXTURE task", c.Reason, "claude reason");
            Eq(2, c.Queued, "queued count");
            Eq("celebrate", s.Find("chatgpt").OneShotState, "one-shot");
            Eq(Presence.NotConnected, s.Find("grok").Presence, "grok presence");
        }

        static void Test_FeedParser_RejectsMalformedInput()
        {
            Throws<FormatException>(() => FeedParser.Parse("not json"), "garbage");
            Throws<FormatException>(() => FeedParser.Parse("[]"), "array root");
            Throws<FormatException>(() => FeedParser.Parse("{\"approvalsPending\":0}"), "missing statuses");
            Throws<FormatException>(() => FeedParser.Parse("{\"statuses\":[]}"), "missing approvals");
            Throws<FormatException>(() => FeedParser.Parse("{\"approvalsPending\":0,\"statuses\":[{\"id\":\"claude\",\"presence\":\"busy\"}]}"), "unknown presence");
            Throws<FormatException>(() => FeedParser.Parse(new string(' ', FeedParser.MaxChars + 1)), "too large");
        }

        static void Test_FeedParser_CleansServerText()
        {
            var long_ = new string('x', 400);
            var s = FeedParser.Parse("{\"approvalsPending\":0,\"statuses\":[{\"id\":\"qwen\",\"presence\":\"available\",\"state\":\"idle\",\"reason\":\"a\\u0007b\\n" + long_ + "\"}]}");
            var r = s.Find("qwen").Reason;
            True(!r.Any(char.IsControl), "control characters removed");
            True(r.Length <= 301, "reason capped at 300 characters plus ellipsis");
        }

        // ---------- state mapping ----------

        static void Test_Demo_IdlesOnlyAndSaysSo()
        {
            var cfg = CompanionConfig.Defaults();
            var feed = FeedState.Demo(null);
            foreach (var id in Cast.Ids)
            {
                var b = StateMapping.For(id, feed, cfg, Walks(id), false);
                if (id == "ozo") { True(!b.Shown, "Ozo stays away in demo: no approvals are known"); continue; }
                True(b.Shown, id + " shown in demo");
                Eq(Activity.Idle, b.Activity, id + " idles in demo");
                Eq(Badge.None, b.Badge, id + " has no work badge in demo");
                Eq(StateMapping.DemoLabel, b.Headline, id + " labelled demo");
                Eq(Walks(id), b.MayStroll, id + " strolls only with real walk frames");
            }
        }

        static void Test_GlideSettingLetsStillsMove()
        {
            var cfg = CompanionConfig.Defaults();
            cfg.StillsMayGlide = true;
            True(StateMapping.For("chatgpt", FeedState.Demo(null), cfg, false, false).MayStroll, "chatgpt may glide when allowed");
        }

        static void Test_NobodyWorksWithoutALiveFeed()
        {
            var cfg = CompanionConfig.Defaults();
            var working = Live(3, S("claude", Presence.Live, "build", "Working: X"), S("gemini", Presence.Live, "research", "Working: Y"));
            var modes = new[]
            {
                FeedState.Demo("x"),
                new FeedState { Mode = FeedMode.Stale, Snapshot = working.Snapshot, Why = "old" },
                new FeedState { Mode = FeedMode.Refused, Snapshot = working.Snapshot, Why = "401" },
            };
            foreach (var feed in modes)
                foreach (var id in Cast.Ids)
                {
                    var b = StateMapping.For(id, feed, cfg, Walks(id), false);
                    True(b.Activity != Activity.Working, id + " not working in " + feed.Mode);
                    True(b.Badge != Badge.Work, id + " no work badge in " + feed.Mode);
                    if (id == "ozo") True(!b.Shown, "Ozo hidden in " + feed.Mode + " even if old approvals existed");
                }
        }

        static void Test_LiveWorkShowsTheRealReason()
        {
            var cfg = CompanionConfig.Defaults();
            var feed = Live(0, S("claude", Presence.Live, "build", "Working: Tidy the backlog"));
            var b = StateMapping.For("claude", feed, cfg, true, false);
            Eq(Activity.Working, b.Activity, "working");
            Eq(Badge.Work, b.Badge, "work badge");
            Eq("Working: Tidy the backlog", b.Headline, "real reason shown");
            True(!b.MayStroll, "working characters do not stroll");
        }

        static void Test_LiveStatesMap()
        {
            var cfg = CompanionConfig.Defaults();
            var feed = Live(0,
                S("chatgpt", Presence.Available, "idle", "Ready."),
                S("gemini", Presence.Live, "wait", "Waiting for your approval."),
                S("qwen", Presence.Disconnected, "sleep", "Its desktop worker is offline."),
                S("grok", Presence.NotConnected, "idle", "No authorised integration."),
                S("sys", Presence.Available, "wait", "2 tasks queued."),
                S("meta", Presence.Live, "review", "Reviewing a colleague's work."));
            var chat = StateMapping.For("chatgpt", feed, cfg, false, false);
            Eq(Activity.Idle, chat.Activity, "available idle");
            True(!chat.MayStroll, "no walk frames, no stroll");
            True(StateMapping.For("claude", Live(0, S("claude", Presence.Available, "idle", "Ready.")), cfg, true, false).MayStroll, "claude strolls when available and idle");
            Eq(Activity.Waiting, StateMapping.For("gemini", feed, cfg, false, false).Activity, "awaiting approval");
            var q = StateMapping.For("qwen", feed, cfg, false, false);
            Eq(Activity.Sleeping, q.Activity, "disconnected sleeps");
            Eq(Badge.Sleep, q.Badge, "sleep badge");
            True(q.Still, "sleep is a still (no sleep frames)");
            var g = StateMapping.For("grok", feed, cfg, false, false);
            Eq(Activity.Absent, g.Activity, "not connected");
            True(g.Dimmed && g.Still && g.Shown, "dimmed still, as in the office");
            var sys = StateMapping.For("sys", feed, cfg, true, false);
            Eq(Activity.Waiting, sys.Activity, "queued waits");
            True(!sys.MayStroll, "queued does not stroll");
            Eq(Activity.Working, StateMapping.For("meta", feed, cfg, false, false).Activity, "reviewing is work");
            True(!StateMapping.For("ozo", feed, cfg, true, false).Shown, "Ozo hidden with no approvals");
            var missing = StateMapping.For("claude", feed, cfg, true, false);
            Eq("No report for this character.", missing.Headline, "missing status");
            True(!missing.MayStroll, "missing status stays put");
        }

        static void Test_HideNotConnectedSetting()
        {
            var cfg = CompanionConfig.Defaults();
            cfg.HideNotConnected = true;
            True(!StateMapping.For("grok", Live(0, S("grok", Presence.NotConnected, "idle", "x")), cfg, false, false).Shown, "hidden when asked");
        }

        static void Test_OzoAppearsForPendingApprovals()
        {
            var cfg = CompanionConfig.Defaults();
            var two = StateMapping.For("ozo", Live(2), cfg, true, false);
            True(two.Shown, "shown with approvals");
            Eq("2 approvals are waiting for you.", two.Headline, "plural");
            Eq("/approvals", two.LinkPath, "links to approvals");
            Eq("1 approval is waiting for you.", StateMapping.For("ozo", Live(1), cfg, true, false).Headline, "singular");
            True(!StateMapping.For("ozo", Live(0), cfg, true, false).Shown, "hidden with none");
            cfg.Characters["ozo"] = false;
            True(!StateMapping.For("ozo", Live(5), cfg, true, false).Shown, "hidden when turned off");
        }

        static void Test_VisibilityAndReducedMotion()
        {
            var cfg = CompanionConfig.Defaults();
            cfg.Characters["claude"] = false;
            True(!StateMapping.For("claude", FeedState.Demo(null), cfg, true, false).Shown, "hidden by setting");
            var sys = StateMapping.For("sys", FeedState.Demo(null), cfg, true, true);
            True(!sys.MayStroll && sys.Still, "reduced motion: still, no stroll");
        }

        static void Test_OneShotBadges()
        {
            var cfg = CompanionConfig.Defaults();
            var st = S("chatgpt", Presence.Available, "idle", "Ready.");
            st.OneShotState = "celebrate"; st.OneShotReason = "Finished a task.";
            Eq(Badge.Done, StateMapping.For("chatgpt", Live(0, st), cfg, false, false).Badge, "done");
            st.OneShotState = "frustrated";
            Eq(Badge.Failed, StateMapping.For("chatgpt", Live(0, st), cfg, false, false).Badge, "failed");
        }

        // ---------- settings ----------

        static void Test_ConfigDefaultsAndRoundTrip()
        {
            var d = CompanionConfig.Defaults();
            True(d.HeavyApps.Contains("Resolve.exe"), "Resolve is a default heavy app");
            True(Cast.Ids.All(d.Visible), "everyone visible by default");
            Eq("", d.MissionControlUrl, "no address by default");
            d.MissionControlUrl = "https://mission.example";
            d.Characters["grok"] = false;
            d.HeavyApps.Add("Game \"X\".exe");
            d.SizePx = 120;
            var back = CompanionConfig.Parse(d.Serialize());
            Eq("https://mission.example", back.MissionControlUrl, "url");
            True(!back.Visible("grok") && back.Visible("sys"), "visibility");
            Eq(2, back.HeavyApps.Count, "heavy apps");
            Eq("Game \"X\".exe", back.HeavyApps[1], "quoted name survives");
            Eq(120, back.SizePx, "size");
        }

        static void Test_ConfigClampsAndIgnoresJunk()
        {
            var c = CompanionConfig.Parse("{\"sizePx\": 9999, \"pollSeconds\": 1, \"monitors\": \"sideways\", \"interactHotkey\": \"M\", \"characters\": {\"nobody\": false, \"sys\": \"no\"}, \"missionControlUrl\": \"https://a.example/\"}");
            Eq(256, c.SizePx, "size clamped");
            Eq(5, c.PollSeconds, "poll clamped");
            Eq("all", c.Monitors, "bad monitors ignored");
            Eq("Ctrl+Alt+Shift+M", c.InteractHotkey, "unsafe hotkey ignored");
            True(c.Visible("sys"), "non-bool visibility ignored");
            Eq("https://a.example", c.MissionControlUrl, "trailing slash trimmed");
            Throws<FormatException>(() => CompanionConfig.Parse("[1]"), "array root");
        }

        static void Test_UrlAndTokenChecks()
        {
            True(CompanionConfig.CheckUrl("https://mission.example") == null, "https ok");
            True(CompanionConfig.CheckUrl("http://localhost:3000") == null, "loopback http ok");
            True(CompanionConfig.CheckUrl("http://127.0.0.1:3000") == null, "127.0.0.1 http ok");
            True(CompanionConfig.CheckUrl("http://mission.example") != null, "plain http to another host refused");
            True(CompanionConfig.CheckUrl("https://user:pw@mission.example") != null, "credentials in URL refused");
            True(CompanionConfig.CheckUrl("ftp://x") != null, "other schemes refused");
            True(CompanionConfig.CheckUrl("") != null, "empty refused");
            string tok = new string('a', 22) + "_" + new string('B', 20);
            True(CompanionConfig.TokenLooksValid(tok), "token shape");
            True(!CompanionConfig.TokenLooksValid("short"), "too short");
            True(!CompanionConfig.TokenLooksValid(tok + " "), "spaces refused");
            True(!CompanionConfig.TokenLooksValid(tok + "é"), "non-ASCII refused");
        }

        static void Test_HotkeyParsing()
        {
            Hotkey k;
            True(Hotkey.TryParse("Ctrl+Alt+Shift+M", out k), "default parses");
            Eq(Hotkey.ModControl | Hotkey.ModAlt | Hotkey.ModShift, k.Modifiers, "modifiers");
            Eq((uint)'M', k.VirtualKey, "key");
            True(Hotkey.TryParse("ctrl + f12", out k) && k.VirtualKey == 0x7B, "F12 with one modifier");
            True(!Hotkey.TryParse("M", out k), "bare letter refused");
            True(!Hotkey.TryParse("Ctrl+M", out k), "one modifier with a letter refused");
            True(!Hotkey.TryParse("Ctrl+Alt+Foo", out k), "unknown key refused");
            True(!Hotkey.TryParse("Ctrl+F25", out k), "F25 refused");
        }

        // ---------- layout ----------

        static ScreenInfo Scr(string id, int x, int y, int w, int h, int taskbar, double scale, bool primary)
        {
            return new ScreenInfo(id, new RectI(x, y, w, h), new RectI(x, y, w, h - taskbar), scale, primary);
        }

        static readonly string[] Eight = { "claude", "chatgpt", "gemini", "qwen", "meta", "grok", "sys", "ozo" };

        static void Test_Layout_TwoMonitorsLikeTheOwnersDesk()
        {
            // The geometry Windows reported on the development desktop: two 2560 x 1440 at 100%, second to the left.
            var screens = new List<ScreenInfo> { Scr("DISPLAY5", -2560, 0, 2560, 1440, 48, 1.0, false), Scr("DISPLAY1", 0, 0, 2560, 1440, 48, 1.0, true) };
            var strips = Layout.Strips(screens, 96, "all");
            Eq(2, strips.Count, "a strip per monitor");
            Eq("DISPLAY1", strips[0].Screen.Id, "primary first");
            Eq(1392, strips[0].Rect.Bottom, "sits on the taskbar's top edge");
            Eq(96 + 22, strips[0].Rect.H, "height = sprite + badge headroom");
            Eq(-2560, strips[1].Rect.X, "second strip on the left monitor");
            True(strips[0].LabelReserve > 0 && strips[1].LabelReserve == 0, "label space only on the first strip");
            var slots = Layout.Assign(Eight, strips);
            Eq(8, slots.Count, "everyone placed");
            int onPrimary = slots.Count(s => s.StripIndex == 0);
            True(onPrimary == 4, "shared about evenly (" + onPrimary + " on the primary)");
            Eq("claude", slots[0].Id, "order kept");
            foreach (var strip in Enumerable.Range(0, 2))
            {
                var mine = slots.Where(s => s.StripIndex == strip).OrderBy(s => s.HomeX).ToList();
                for (int i = 1; i < mine.Count; i++) True(mine[i].HomeX - mine[i - 1].HomeX >= 96, "homes at least a sprite apart");
                for (int i = 1; i < mine.Count; i++) True(mine[i].MinX - mine[i - 1].MaxX >= 96 * 1.2 - 1, "stroll ranges keep a gap");
                foreach (var s in mine)
                {
                    True(s.MinX <= s.HomeX && s.HomeX <= s.MaxX, "home inside its range");
                    True(s.MinX >= 48 && s.MaxX <= strips[strip].Rect.W - strips[strip].LabelReserve - 48, "range inside the strip");
                }
            }
        }

        static void Test_Layout_DpiScaling()
        {
            var strips = Layout.Strips(new List<ScreenInfo> { Scr("A", 0, 0, 3840, 2160, 72, 1.5, true) }, 96, "all");
            Eq(144, strips[0].SpritePx, "sprite scales with DPI");
            Eq(144 + 33, strips[0].Rect.H, "headroom scales too");
            Eq(2088, strips[0].Rect.Bottom, "on the work area's bottom");
            var box = Layout.SpriteBox(strips[0], 500, 1.06);
            Eq(strips[0].Rect.H, box.Bottom, "feet on the strip's bottom");
            Eq(153, box.W, "character scale applied");
        }

        static void Test_Layout_MonitorRemovedAndPrimaryOnly()
        {
            var one = Layout.Strips(new List<ScreenInfo> { Scr("A", 0, 0, 2560, 1440, 48, 1, true) }, 96, "all");
            Eq(8, Layout.Assign(Eight, one).Count(s => s.StripIndex == 0), "all on the remaining monitor");
            var both = new List<ScreenInfo> { Scr("A", 0, 0, 2560, 1440, 48, 1, true), Scr("B", 2560, 0, 2560, 1440, 48, 1, false) };
            var prim = Layout.Strips(both, 96, "primary");
            Eq(1, prim.Count, "primary only");
            Eq("A", prim[0].Screen.Id, "the primary");
            Eq(0, Layout.Strips(new List<ScreenInfo>(), 96, "all").Count, "no monitors, no strips");
            Eq(0, Layout.Assign(Eight, new List<Strip>()).Count, "no strips, no slots");
        }

        static void Test_Layout_ProportionalToWidth()
        {
            var screens = new List<ScreenInfo> { Scr("Small", 0, 0, 1920, 1080, 40, 1, true), Scr("Big", 1920, 0, 3840, 2160, 40, 1, false) };
            var slots = Layout.Assign(Eight, Layout.Strips(screens, 96, "all"));
            True(slots.Count(s => s.StripIndex == 1) > slots.Count(s => s.StripIndex == 0), "the wider monitor gets more characters");
        }

        static void Test_Layout_TaskbarElsewhereAndTinyScreens()
        {
            // Taskbar on top: the work area reaches the bottom of the screen.
            var top = new ScreenInfo("T", new RectI(0, 0, 1920, 1080), new RectI(0, 48, 1920, 1032), 1, true);
            Eq(1080, Layout.Strips(new List<ScreenInfo> { top }, 96, "all")[0].Rect.Bottom, "strip at the bottom");
            var tiny = new ScreenInfo("tiny", new RectI(0, 0, 150, 150), new RectI(0, 0, 150, 150), 1, true);
            Eq(0, Layout.Strips(new List<ScreenInfo> { tiny }, 96, "all").Count, "too small to hold characters");
        }

        // ---------- motion ----------

        static Slot Slot(double home, double min, double max) { return new Slot { Id = "x", HomeX = home, MinX = min, MaxX = max }; }

        static void Test_Motion_NoWalkFramesMeansNoMovement()
        {
            var w = new Walker { Id = "chatgpt", X = 300, TargetX = 300 };
            var rng = new SeededRandom(1);
            for (int i = 0; i < 2000; i++) w.Step(0.1, Slot(200, 100, 300), false, true, 40, rng);
            Eq(200.0, w.X, "stays exactly at home");
            True(!w.Walking, "never walking");
        }

        static void Test_Motion_StrollsInsideRangeAndReturns()
        {
            var w = new Walker { Id = "sys", X = 200, TargetX = 200, Restless = 1 };
            var rng = new SeededRandom(42);
            var slot = Slot(200, 100, 300);
            bool walked = false, left = false, right = false;
            for (int i = 0; i < 20000; i++)
            {
                w.Step(0.1, slot, true, true, 40, rng);
                True(w.X >= 100 - 1e-9 && w.X <= 300 + 1e-9, "inside the stroll range");
                if (w.Walking) { walked = true; if (w.FacingLeft) left = true; else right = true; }
            }
            True(walked && left && right, "strolls both ways over half an hour");
        }

        static void Test_Motion_CalledHomeWhenWorkArrives()
        {
            var w = new Walker { Id = "claude", X = 280, TargetX = 280, Away = true };
            var rng = new SeededRandom(7);
            var slot = Slot(200, 100, 300);
            w.Step(0.1, slot, true, false, 40, rng);
            True(w.Walking && w.FacingLeft, "walks back towards home, facing left");
            for (int i = 0; i < 100; i++) w.Step(0.1, slot, true, false, 40, rng);
            Eq(200.0, w.X, "arrived home");
            True(!w.Walking, "stopped");
            for (int i = 0; i < 2000; i++) w.Step(0.1, slot, true, false, 40, rng);
            Eq(200.0, w.X, "stays home while not allowed to stroll");
        }

        static void Test_Motion_WalksInFromOutsideTheRange()
        {
            var w = new Walker { Id = "ozo", X = 0, TargetX = 600 };
            var slot = Slot(600, 550, 650);
            w.Step(0.1, slot, true, false, 50, new SeededRandom(3));
            True(w.Walking && !w.FacingLeft, "walks right, into place");
            True(w.X > 0 && w.X < 600, "moves gradually");
        }

        static void Test_Motion_Deterministic()
        {
            Func<double> run = () =>
            {
                var w = new Walker { Id = "sys", X = 200, TargetX = 200, Restless = 0.5 };
                var rng = new SeededRandom(99);
                for (int i = 0; i < 5000; i++) w.Step(0.1, Slot(200, 0, 400), true, true, 40, rng);
                return w.X;
            };
            Eq(run(), run(), "same seed, same path");
        }

        // ---------- pause rules ----------

        static ForegroundInfo Fg(string proc, string cls, RectI win, RectI mon, int quns)
        {
            return new ForegroundInfo { ProcessName = proc, ClassName = cls, WindowRect = win, MonitorBounds = mon, NotificationState = quns };
        }

        static readonly RectI Mon = new RectI(0, 0, 2560, 1440);
        static readonly List<string> Heavy = new List<string> { "Resolve.exe", "obs64" };

        static void Test_Pause_HeavyApps()
        {
            var d = PauseRules.Decide(Fg("resolve.EXE", "Qt5QWindow", new RectI(100, 100, 800, 600), Mon, 5), Heavy, true, false);
            Eq(PauseReason.HeavyApp, d.Reason, "Resolve pauses, case-insensitive");
            Eq("Paused: resolve.EXE is in front", d.Text, "says which app");
            Eq(PauseReason.HeavyApp, PauseRules.Decide(Fg("obs64.exe", "x", new RectI(0, 0, 10, 10), Mon, 5), Heavy, true, false).Reason, "setting without .exe matches");
            Eq(PauseReason.None, PauseRules.Decide(Fg("notepad.exe", "Notepad", new RectI(0, 0, 10, 10), Mon, 5), Heavy, true, false).Reason, "others do not pause");
            Eq(PauseReason.HeavyApp, PauseRules.Decide(Fg("Resolve.exe", "x", new RectI(0, 0, 10, 10), Mon, 5), Heavy, false, false).Reason, "heavy apps pause even with full-screen pausing off");
            Eq(PauseReason.None, PauseRules.Decide(Fg(null, "x", new RectI(0, 0, 10, 10), Mon, 5), Heavy, true, false).Reason, "unreadable process name does not pause");
        }

        static void Test_Pause_FullScreen()
        {
            Eq(PauseReason.FullScreen, PauseRules.Decide(Fg("game.exe", "UnityWndClass", Mon, Mon, 5), Heavy, true, false).Reason, "borderless window covering the monitor");
            Eq(PauseReason.None, PauseRules.Decide(Fg("chrome.exe", "Chrome_WidgetWin_1", new RectI(-8, -8, 2576, 1408), Mon, 5), Heavy, true, false).Reason, "a maximised window is not full screen");
            Eq(PauseReason.None, PauseRules.Decide(Fg("explorer.exe", "Progman", Mon, Mon, 5), Heavy, true, false).Reason, "the desktop is not full screen");
            Eq(PauseReason.None, PauseRules.Decide(Fg("explorer.exe", "WorkerW", Mon, Mon, 5), Heavy, true, false).Reason, "nor is WorkerW");
            Eq(PauseReason.FullScreen, PauseRules.Decide(Fg("game.exe", "x", new RectI(0, 0, 10, 10), Mon, 3), Heavy, true, false).Reason, "Direct3D exclusive full screen");
            Eq(PauseReason.FullScreen, PauseRules.Decide(Fg("ppt.exe", "x", new RectI(0, 0, 10, 10), Mon, 4), Heavy, true, false).Reason, "presentation mode");
            Eq(PauseReason.FullScreen, PauseRules.Decide(Fg("video.exe", "x", new RectI(0, 0, 10, 10), Mon, 2), Heavy, true, false).Reason, "busy (full-screen app)");
            Eq(PauseReason.None, PauseRules.Decide(Fg("game.exe", "x", Mon, Mon, 3), Heavy, false, false).Reason, "full-screen pausing can be turned off");
            var left = new RectI(-2560, 0, 2560, 1440);
            Eq(PauseReason.FullScreen, PauseRules.Decide(Fg("game.exe", "x", left, left, 5), Heavy, true, false).Reason, "full screen on a monitor at negative coordinates");
        }

        static void Test_Pause_PrecedenceAndOwnWindows()
        {
            Eq(PauseReason.HiddenByUser, PauseRules.Decide(Fg("Resolve.exe", "x", Mon, Mon, 3), Heavy, true, true).Reason, "hidden by the owner wins");
            Eq(PauseReason.Away, PauseRules.Decide(Fg("x.exe", "x", Mon, Mon, 1), Heavy, true, false).Reason, "locked or away");
            var own = Fg("MissionControlCompanion.exe", "x", Mon, Mon, 5);
            own.IsOwnProcess = true;
            Eq(PauseReason.None, PauseRules.Decide(own, Heavy, true, false).Reason, "our own panel never pauses us");
            Eq(PauseReason.None, PauseRules.Decide(null, Heavy, true, false).Reason, "no foreground window");
        }

        // ---------- art ----------

        static void Test_FrameTiming()
        {
            var a = new AnimSpec { Frames = 2, DurationMs = new[] { 100, 200 }, Loop = true };
            Eq(0, ManifestReader.FrameAt(a, 0), "start");
            Eq(0, ManifestReader.FrameAt(a, 99), "first frame's own duration");
            Eq(1, ManifestReader.FrameAt(a, 100), "second frame");
            Eq(1, ManifestReader.FrameAt(a, 299), "second frame lasts 200 ms");
            Eq(0, ManifestReader.FrameAt(a, 300), "loops");
            Eq(1L, ManifestReader.UntilNextFrame(a, 99), "next change");
            a.Loop = false;
            Eq(1, ManifestReader.FrameAt(a, 5000), "one-shot holds the last frame");
            Eq(long.MaxValue, ManifestReader.UntilNextFrame(a, 5000), "a finished one-shot never changes");
        }

        static int PngWidth(string path, out int height)
        {
            using (var f = File.OpenRead(path))
            {
                var b = new byte[24];
                f.Read(b, 0, 24);
                height = (b[20] << 24) | (b[21] << 16) | (b[22] << 8) | b[23];
                return (b[16] << 24) | (b[17] << 16) | (b[18] << 8) | b[19];
            }
        }

        static void Test_RealManifests_ArtIsUsedAsTheHandoverSays()
        {
            string v01Dir = Path.Combine(repoRoot, "public", "characters", "v0.1");
            string v02Dir = Path.Combine(repoRoot, "docs", "art", "animation-handover-v0.2", "pack");
            var arts = ManifestReader.Parse(File.ReadAllText(Path.Combine(v01Dir, "manifest.json")), File.ReadAllText(Path.Combine(v02Dir, "manifest.json")));
            Eq(8, arts.Count, "all eight characters");
            foreach (var id in new[] { "ozo", "claude" })
            {
                var a = arts[id];
                True(a.HasWalk && !a.MirrorLeft, id + " walks with the pack's own SE and SW clips");
                True(a.WalkRight.Sheet.EndsWith("walk_SE/strip.png") && a.WalkLeft.Sheet.EndsWith("walk_SW/strip.png"), id + " walk clips");
                True(a.StandRight != null && a.StandLeft != null, id + " stands on arrival");
                True(a.Idle.Sheet.EndsWith("idle_front/strip.png"), id + " idles with idle_front");
                Eq(110, a.WalkRight.DurationMs[0], id + " walk timing from the manifest");
            }
            var sys = arts["sys"];
            True(sys.HasWalk && sys.MirrorLeft && sys.WalkRight.Sheet == "v0.1/sys/sys-walk.png", "Sys keeps his v0.1 walk");
            True(sys.StandRight == null, "no stand clip for Sys");
            foreach (var id in new[] { "chatgpt", "gemini", "grok", "qwen", "meta" })
            {
                True(!arts[id].HasWalk, id + " has no walk: idles in place");
                True(arts[id].ArtNote.Contains("does not walk"), id + " labelled");
            }
            // Every sheet exists and is exactly frames wide.
            foreach (var a in arts.Values)
                foreach (var spec in new[] { a.Idle, a.WalkRight, a.WalkLeft, a.StandRight, a.StandLeft })
                {
                    if (spec == null) continue;
                    string root = spec.Sheet.StartsWith("v0.2/") ? v02Dir : v01Dir;
                    string path = Path.Combine(root, spec.Sheet.Substring(5).Replace('/', Path.DirectorySeparatorChar));
                    True(File.Exists(path), "sheet exists: " + spec.Sheet);
                    if (!File.Exists(path)) continue;
                    int h, w = PngWidth(path, out h);
                    Eq(spec.Frames * h, w, "sheet is frames x cell wide: " + spec.Sheet);
                }
        }

        static void Test_V01Only_NoNewWalks()
        {
            var arts = ManifestReader.Parse(File.ReadAllText(Path.Combine(repoRoot, "public", "characters", "v0.1", "manifest.json")), null);
            True(!arts["claude"].HasWalk && arts["sys"].HasWalk, "without the pack only Sys walks");
        }
    }
}
