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
    static partial class Program
    {
        static int passed, failed;
        /// <summary>Longest a single test may take (override with --timeout=ms). The slowest real test takes a few seconds.</summary>
        static int TestTimeoutMs = 90000;
        static string current;
        static string repoRoot;

        static int Main(string[] args)
        {
            var tm = args.Skip(1).Where(a => a.StartsWith("--timeout=")).Select(a => a.Substring(10)).FirstOrDefault();
            if (tm != null) TestTimeoutMs = int.Parse(tm);
            repoRoot = args.Length > 0 ? args[0] : Path.GetFullPath(Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "..", ".."));
            var tests = typeof(Program).GetMethods(System.Reflection.BindingFlags.Static | System.Reflection.BindingFlags.NonPublic)
                .Where(m => m.Name.StartsWith("Test_")).OrderBy(m => m.MetadataToken).ToList();
            // Optional filters for a slow or stuck machine: --only=<regex> or --skip=<regex> on test names (after the repo path).
            string only = args.Skip(1).Where(a => a.StartsWith("--only=")).Select(a => a.Substring(7)).FirstOrDefault();
            string skip = args.Skip(1).Where(a => a.StartsWith("--skip=")).Select(a => a.Substring(7)).FirstOrDefault();
            if (only != null) tests = tests.Where(m => System.Text.RegularExpressions.Regex.IsMatch(m.Name.Substring(5), only)).ToList();
            if (skip != null) tests = tests.Where(m => !System.Text.RegularExpressions.Regex.IsMatch(m.Name.Substring(5), skip)).ToList();
            foreach (var t in tests)
            {
                current = t.Name.Substring(5);
                if (Environment.GetEnvironmentVariable("COMPANION_TESTS_VERBOSE") == "1") Console.WriteLine("...  " + current);
                int before = failed;
                // Every test runs on its own thread with a bounded time, so a hang fails that test instead of blocking the suite.
                Exception thrown = null;
                var runner = new System.Threading.Thread(() =>
                {
                    try { t.Invoke(null, null); }
                    catch (System.Reflection.TargetInvocationException e) { thrown = e.InnerException; }
                    catch (Exception e) { thrown = e; }
                });
                runner.IsBackground = true;
                runner.SetApartmentState(System.Threading.ApartmentState.STA);
                runner.Start();
                if (!runner.Join(TestTimeoutMs))
                {
                    // Never carry on beside an abandoned thread: it could still be using the ports and files later tests need.
                    Fail("HUNG: did not finish within " + TestTimeoutMs + " ms");
                    Console.WriteLine("FAIL " + current + " (HUNG, exiting at once with code 2)");
                    Console.Out.Flush();
                    Environment.Exit(2);
                }
                else if (thrown != null) Fail("threw " + thrown.GetType().Name + ": " + thrown.Message);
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
            // The reason argument documents what the server might say; the companion never keeps it.
            return new CharacterStatus { Id = id, Presence = p, State = state };
        }

        static FeedState Live(int approvals, params CharacterStatus[] statuses)
        {
            var snap = new FeedSnapshot { At = 1, ApprovalsPending = approvals };
            snap.Statuses.AddRange(statuses);
            return new FeedState { Mode = FeedMode.Live, Snapshot = snap, ReceivedUtc = DateTime.UtcNow };
        }

        static bool Walks(string id) { return id == "claude" || id == "ozo"; }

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

        static void Test_FeedParser_KeepsClosedListsOnly()
        {
            var s = FeedParser.Parse("{\"at\":1,\"approvalsPending\":0,\"statuses\":[{\"id\":\"qwen\",\"presence\":\"live\",\"state\":\"build-SENTINEL\",\"place\":\"SENTINEL\",\"reason\":\"SENTINEL\",\"oneShot\":{\"state\":\"SENTINEL\"},\"counts\":{\"running\":1e9,\"queued\":-4}}]}");
            var q = s.Find("qwen");
            Eq(null, q.State, "an unknown state word is dropped");
            Eq(null, q.Place, "an unknown place is dropped");
            Eq(null, q.OneShotState, "an unknown one-shot is dropped");
            Eq(9999, q.Running, "counts capped");
            Eq(0, q.Queued, "negative counts are zero");
            var known = FeedParser.Parse("{\"at\":1,\"approvalsPending\":0,\"statuses\":[{\"id\":\"qwen\",\"presence\":\"live\",\"state\":\"build\",\"place\":\"approvals\"}]}").Find("qwen");
            True(object.ReferenceEquals(known.State, "build"), "a known word is our own constant, not the server's string");
        }

        // ---------- state mapping ----------

        static void Test_Demo_IdlesOnlyAndSaysSo()
        {
            var cfg = CompanionConfig.Defaults();
            cfg.WalkingEnabled = true;
            var feed = FeedState.Demo(null);
            foreach (var id in Cast.Ids)
            {
                var b = StateMapping.For(id, feed, cfg, Walks(id), false);
                if (id == "ozo") { True(b.Shown, "Ozo is always there, even in demo"); continue; }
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
            cfg.WalkingEnabled = true;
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
                    if (id == "ozo") { True(b.Shown, "Ozo is there in " + feed.Mode); True(b.Activity == Activity.Idle && b.Badge == Badge.None, "but old approvals no longer drive him in " + feed.Mode); };
                }
        }

        static void Test_LiveWorkShowsTheRealReason()
        {
            var cfg = CompanionConfig.Defaults();
            var feed = Live(0, S("claude", Presence.Live, "build", "Working: Tidy the backlog"));
            var b = StateMapping.For("claude", feed, cfg, true, false);
            Eq(Activity.Working, b.Activity, "working");
            Eq(Badge.Work, b.Badge, "work badge");
            Eq("Working on a coding task.", b.Headline, "a fixed phrase for the real activity");
            True(!b.MayStroll, "working characters do not stroll");
        }

        static void Test_LiveStatesMap()
        {
            var cfg = CompanionConfig.Defaults();
            cfg.WalkingEnabled = true;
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
            True(StateMapping.For("ozo", feed, cfg, true, false).Shown, "Ozo is there with no approvals");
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

        static void Test_OzoIsAlwaysThere()
        {
            var cfg = CompanionConfig.Defaults();
            var two = StateMapping.For("ozo", Live(2), cfg, true, false);
            True(two.Shown, "shown with approvals");
            Eq("2 approvals are waiting for you.", two.Headline, "plural");
            Eq("/assistant", two.LinkPath, "links to Ozo");
            Eq("1 approval is waiting for you.", StateMapping.For("ozo", Live(1), cfg, true, false).Headline, "singular");
            True(StateMapping.For("ozo", Live(0), cfg, true, false).Shown, "still there with none");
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
            st.OneShotState = "celebrate";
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
        static readonly List<string> NoApps = new List<string>();

        static void Test_Pause_HeavyApps()
        {
            var d = PauseRules.Decide(Fg("resolve.EXE", "Qt5QWindow", new RectI(100, 100, 800, 600), Mon, 5), Heavy, NoApps, true, false, false);
            Eq(PauseReason.HeavyApp, d.Reason, "Resolve pauses, case-insensitive");
            Eq("Paused: resolve.EXE is in front", d.Text, "says which app");
            Eq(PauseReason.HeavyApp, PauseRules.Decide(Fg("obs64.exe", "x", new RectI(0, 0, 10, 10), Mon, 5), Heavy, NoApps, true, false, false).Reason, "setting without .exe matches");
            Eq(PauseReason.None, PauseRules.Decide(Fg("notepad.exe", "Notepad", new RectI(0, 0, 10, 10), Mon, 5), Heavy, NoApps, true, false, false).Reason, "others do not pause");
            Eq(PauseReason.HeavyApp, PauseRules.Decide(Fg("Resolve.exe", "x", new RectI(0, 0, 10, 10), Mon, 5), Heavy, NoApps, false, false, false).Reason, "heavy apps pause even with full-screen pausing off");
            Eq(PauseReason.None, PauseRules.Decide(Fg(null, "x", new RectI(0, 0, 10, 10), Mon, 5), Heavy, NoApps, true, false, false).Reason, "unreadable process name does not pause");
        }

        static void Test_Pause_FullScreen()
        {
            Eq(PauseReason.FullScreen, PauseRules.Decide(Fg("game.exe", "UnityWndClass", Mon, Mon, 5), Heavy, NoApps, true, false, false).Reason, "borderless window covering the monitor");
            Eq(PauseReason.None, PauseRules.Decide(Fg("chrome.exe", "Chrome_WidgetWin_1", new RectI(-8, -8, 2576, 1408), Mon, 5), Heavy, NoApps, true, false, false).Reason, "a maximised window is not full screen");
            Eq(PauseReason.None, PauseRules.Decide(Fg("explorer.exe", "Progman", Mon, Mon, 5), Heavy, NoApps, true, false, false).Reason, "the desktop is not full screen");
            Eq(PauseReason.None, PauseRules.Decide(Fg("explorer.exe", "WorkerW", Mon, Mon, 5), Heavy, NoApps, true, false, false).Reason, "nor is WorkerW");
            Eq(PauseReason.FullScreen, PauseRules.Decide(Fg("game.exe", "x", new RectI(0, 0, 10, 10), Mon, 3), Heavy, NoApps, true, false, false).Reason, "Direct3D exclusive full screen");
            Eq(PauseReason.None, PauseRules.Decide(Fg("game.exe", "x", Mon, Mon, 3), Heavy, NoApps, false, false, false).Reason, "full-screen pausing can be turned off");
            var left = new RectI(-2560, 0, 2560, 1440);
            Eq(PauseReason.FullScreen, PauseRules.Decide(Fg("game.exe", "x", left, left, 5), Heavy, NoApps, true, false, false).Reason, "full screen on a monitor at negative coordinates");
        }

        static void Test_Pause_PrecedenceAndOwnWindows()
        {
            Eq(PauseReason.HiddenByUser, PauseRules.Decide(Fg("Resolve.exe", "x", Mon, Mon, 3), Heavy, NoApps, true, true, false).Reason, "hidden by the owner wins");
            Eq(PauseReason.Away, PauseRules.Decide(Fg("x.exe", "x", Mon, Mon, 1), Heavy, NoApps, true, false, false).Reason, "locked or away");
            var own = Fg("MissionControlCompanion.exe", "x", Mon, Mon, 5);
            own.IsOwnProcess = true;
            Eq(PauseReason.None, PauseRules.Decide(own, Heavy, NoApps, true, false, false).Reason, "our own panel never pauses us");
            Eq(PauseReason.None, PauseRules.Decide(null, Heavy, NoApps, true, false, false).Reason, "no foreground window");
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
            // Until their rigged v0.3 clips arrive, the other six stand (idle_front or their v0.1 idle) and say so.
            foreach (var id in new[] { "chatgpt", "gemini", "grok", "qwen", "meta", "sys" })
            {
                True(!arts[id].HasWalk, id + " has no walk: stands in place");
                True(arts[id].ArtNote.StartsWith("Not yet animated"), id + " labelled as not yet animated");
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
            True(!arts["claude"].HasWalk && !arts["sys"].HasWalk, "without the pack nobody walks (the v0.1 provisional walk is not used)");
            True(arts.Values.All(a => a.ArtNote.StartsWith("Not yet animated")), "and everyone is labelled");
        }

        static void Test_Pause_ShellBusyNeedsACoveringWindow()
        {
            var small = new RectI(100, 100, 800, 600);
            Eq(PauseReason.None, PauseRules.Decide(Fg("ppt.exe", "x", small, Mon, 4), Heavy, NoApps, true, false, false).Reason, "presentation mode alone does not pause");
            Eq(PauseReason.None, PauseRules.Decide(Fg("video.exe", "x", small, Mon, 2), Heavy, NoApps, true, false, false).Reason, "shell busy alone does not pause");
            Eq(PauseReason.FullScreen, PauseRules.Decide(Fg("video.exe", "x", Mon, Mon, 2), Heavy, NoApps, true, false, false).Reason, "busy with a covering window pauses");
            var cap = Fg("ppt.exe", "x", Mon, Mon, 4); cap.HasCaption = true; cap.IsMaximized = true;
            Eq(PauseReason.None, PauseRules.Decide(cap, Heavy, NoApps, true, false, false).Reason, "presentation mode with a maximised window does not pause");
            var show = Fg("ppt.exe", "screenClass", Mon, Mon, 4);
            Eq(PauseReason.FullScreen, PauseRules.Decide(show, Heavy, NoApps, true, false, false).Reason, "a slide show covering the monitor pauses");
            // The development desktop's real case: the Claude app covering a 3840 x 2160 monitor, shell busy.
            var real = Fg("claude.exe", "Chrome_WidgetWin_1", new RectI(0, 0, 3840, 2160), new RectI(0, 0, 3840, 2160), 2);
            Eq(PauseReason.FullScreen, PauseRules.Decide(real, Heavy, NoApps, true, false, false).Reason, "the observed full-screen app");
        }

        static void Test_Pause_MaximisedWithAutoHideTaskbar()
        {
            // Maximised on a monitor whose taskbar auto-hides: GetWindowRect includes the invisible 8 px borders.
            var max = Fg("chrome.exe", "Chrome_WidgetWin_1", new RectI(-8, -8, 2576, 1456), Mon, 5);
            max.FrameRect = Mon; max.HasCaption = true; max.IsMaximized = true;
            Eq(PauseReason.None, PauseRules.Decide(max, Heavy, NoApps, true, false, false).Reason, "an ordinary maximised window never pauses");
            var noFrame = Fg("app.exe", "x", new RectI(-8, -8, 2576, 1456), Mon, 5);
            noFrame.HasCaption = true; noFrame.IsMaximized = true;
            Eq(PauseReason.None, PauseRules.Decide(noFrame, Heavy, NoApps, true, false, false).Reason, "maximised, even without the DWM frame");
            var exact = Fg("game.exe", "x", new RectI(-8, -8, 2576, 1456), Mon, 5);
            exact.FrameRect = Mon; exact.HasCaption = true;
            Eq(PauseReason.FullScreen, PauseRules.Decide(exact, Heavy, NoApps, true, false, false).Reason, "a captioned, not maximised window exactly on the monitor");
            var bigger = Fg("app.exe", "x", new RectI(-20, -20, 2600, 1500), Mon, 5);
            bigger.FrameRect = new RectI(-12, -12, 2584, 1484); bigger.HasCaption = true;
            Eq(PauseReason.None, PauseRules.Decide(bigger, Heavy, NoApps, true, false, false).Reason, "a captioned window dragged larger than the monitor");
            var borders = Fg("game.exe", "x", new RectI(-8, -8, 2576, 1456), Mon, 5);
            borders.FrameRect = new RectI(0, 0, 2560, 1432);
            Eq(PauseReason.None, PauseRules.Decide(borders, Heavy, NoApps, true, false, false).Reason, "the visible frame decides, not the invisible borders");
        }

        // ---------- token binding ----------

        static string Tok(char c) { return new string(c, 43); }

        static Func<string, byte[]> TokSrc(char c) { return origin => System.Text.Encoding.ASCII.GetBytes(Tok(c)); }

        static void Test_TokenBinding_OriginOnly()
        {
            Eq("https://mission.example:443", TokenBinding.Origin("https://Mission.Example"), "origin normalised");
            Eq("https://mission.example:443", TokenBinding.Origin("https://mission.example:443/"), "default port explicit, root path allowed");
            Eq("http://localhost:3000", TokenBinding.Origin("http://localhost:3000"), "loopback http");
            Eq(null, TokenBinding.Origin("http://mission.example"), "no origin for refused addresses");
            Eq(null, TokenBinding.Origin("https://mission.example/office"), "paths refused");
            byte[] payload = TokenBinding.Pack("https://mission.example:443", Tok('a'));
            Eq(null, TokenBinding.Check(payload, "https://mission.example"), "same origin");
            Eq(null, TokenBinding.Check(payload, "https://MISSION.example:443"), "same origin, other spelling");
            True(TokenBinding.Check(payload, "https://other.example").Contains("different Mission Control address"), "different host refused, and says why");
            True(TokenBinding.Check(payload, "https://mission.example:8443") != null, "different port refused");
            True(TokenBinding.Check(payload, "http://localhost:443") != null, "different scheme and host refused");
            True(TokenBinding.Check(System.Text.Encoding.ASCII.GetBytes(Tok('a')), "https://mission.example") != null, "an unbound (old) token is refused");
            True(TokenBinding.Check(null, "https://mission.example") != null, "nothing stored");
            var bytes = TokenBinding.TokenBytesFor(payload, "https://mission.example:443");
            Eq(Tok('a'), System.Text.Encoding.ASCII.GetString(bytes), "token released for its own origin");
            Eq(null, TokenBinding.TokenBytesFor(payload, "https://other.example:443"), "never for another origin");
            Eq("https://mission.example:443", TokenBinding.OriginOf(payload), "stored origin");
            Throws<ArgumentException>(() => TokenBinding.Pack("https://a:443\nx", Tok('a')), "origin cannot smuggle a line");
            var bad = TokenBinding.Pack("https://mission.example:443", Tok('a'));
            bad[bad.Length - 1] = (byte)' ';
            Eq(null, TokenBinding.TokenBytesFor(bad, "https://mission.example:443"), "a damaged token is refused");
        }

        // ---------- feed machine ----------

        static FeedSnapshot Snap(long at, int approvals, params CharacterStatus[] s)
        {
            var snap = new FeedSnapshot { At = at, ApprovalsPending = approvals };
            snap.Statuses.AddRange(s);
            return snap;
        }

        static FetchResult Ok(FeedSnapshot s) { return new FetchResult { Status = 200, Snapshot = s }; }

        const long T0 = 1765100000000L;

        static FeedMachine Connected(out FetchTicket t)
        {
            var m = new FeedMachine();
            True(m.Configure("https://mission.example", TokSrc('a'), null, false, 5), "configured to poll");
            t = m.Begin("/api/v1/office/companion");
            return m;
        }

        static void Test_Feed_TicketCarriesTheBoundOrigin()
        {
            FetchTicket t;
            var m = Connected(out t);
            Eq("https://mission.example/api/v1/office/companion", t.Endpoint.AbsoluteUri, "url");
            Eq("https://mission.example:443", t.Origin, "origin");
            Eq(null, m.Begin("/x"), "only one request at a time");
            var demo = new FeedMachine();
            True(!demo.Configure("https://mission.example", null, "No token.", false, 5), "no token, no poll");
            Eq(FeedMode.Demo, demo.State.Mode, "demo");
            Eq(null, demo.Begin("/x"), "no ticket without a token");
        }

        static void Test_Feed_RepliesFromAnOlderConfigurationAreDiscarded()
        {
            FetchTicket t;
            var m = Connected(out t);
            // The owner forgets the token while the request is in flight.
            m.Configure("https://mission.example", null, "Forgotten.", false, 5);
            var working = Snap(T0, 3, S("claude", Presence.Live, "build", "Working: X"));
            Eq(-1, m.Complete(t, Ok(working), 1000, T0 + 500), "discarded");
            Eq(FeedMode.Demo, m.State.Mode, "stays demo; the old reply cannot bring work back");
            // Server changed.
            var m2 = Connected(out t);
            m2.Configure("https://other.example", TokSrc('b'), null, false, 5);
            Eq(-1, m2.Complete(t, Ok(working), 1000, T0 + 500), "discarded after an address change");
            True(m2.State.Mode != FeedMode.Live, "not live from the old server");
            // Hidden.
            var m3 = Connected(out t);
            m3.Suspend();
            Eq(-1, m3.Complete(t, Ok(working), 1000, T0 + 500), "discarded after hiding");
            True(!m3.InFlight, "nothing left in flight");
            True(m3.Resume(), "resuming polls again at once");
            True(m3.Begin("/x") != null, "a new request can start");
        }

        static void Test_Feed_FreshnessFromTheServerClock()
        {
            FetchTicket t;
            var m = Connected(out t);
            Eq(5, m.Complete(t, Ok(Snap(T0, 0)), 0, T0 + 1000), "fresh report accepted");
            Eq(FeedMode.Live, m.State.Mode, "live");
            t = m.Begin("/x");
            m.Complete(t, Ok(Snap(T0 + 5000, 0)), 5000, T0 + 6000);
            Eq(FeedMode.Live, m.State.Mode, "advancing reports stay live");
            // The same "at" again and again: live for 30 s after it last moved, then stale.
            t = m.Begin("/x"); m.Complete(t, Ok(Snap(T0 + 5000, 0)), 20000, T0 + 21000);
            Eq(FeedMode.Live, m.State.Mode, "a repeat within 30 s is tolerated");
            t = m.Begin("/x"); m.Complete(t, Ok(Snap(T0 + 5000, 0)), 36000, T0 + 37000);
            Eq(FeedMode.Stale, m.State.Mode, "a report that never moves goes stale");
            // Too old.
            var old = Connected(out t);
            old.Complete(t, Ok(Snap(T0, 1, S("claude", Presence.Live, "build", "Working: X"))), 0, T0 + FeedMachine.MaxAgeMs + 1);
            True(old.State.Mode != FeedMode.Live, "an old report is not live");
            True(StateMapping.For("ozo", old.State, CompanionConfig.Defaults(), true, false).Badge == Badge.None, "and its approvals do not drive Ozo");
            // Small clock skew either way is fine; a lot is not.
            var skew = Connected(out t);
            skew.Complete(t, Ok(Snap(T0 + 30000, 0)), 0, T0);
            Eq(FeedMode.Live, skew.State.Mode, "server 30 s ahead tolerated");
            var ahead = Connected(out t);
            ahead.Complete(t, Ok(Snap(T0 + FeedMachine.MaxAheadMs + 1000, 0)), 0, T0);
            True(ahead.State.Mode != FeedMode.Live, "server far ahead refused");
            var none = Connected(out t);
            none.Complete(t, Ok(Snap(0, 0)), 0, T0);
            True(none.State.Mode != FeedMode.Live, "no timestamp refused");
        }

        static void Test_Feed_OutOfOrderReportsIgnored()
        {
            FetchTicket t;
            var m = Connected(out t);
            m.Complete(t, Ok(Snap(T0 + 5000, 0, S("claude", Presence.Available, "idle", "Ready."))), 0, T0 + 5000);
            t = m.Begin("/x");
            m.Complete(t, Ok(Snap(T0, 0, S("claude", Presence.Live, "build", "Working: older"))), 1000, T0 + 6000);
            Eq(Presence.Available, m.State.Snapshot.Find("claude").Presence, "an older report does not replace a newer one");
        }

        static void Test_Feed_CheckAgeTurnsLiveStale()
        {
            FetchTicket t;
            var m = Connected(out t);
            m.Complete(t, Ok(Snap(T0, 0)), 0, T0);
            True(!m.CheckAge(29000, T0 + 29000), "fresh at 29 s");
            True(m.CheckAge(31000, T0 + 31000), "stale after 30 s");
            Eq(FeedMode.Stale, m.State.Mode, "stale");
        }

        static void Test_Feed_RefusalsAndCategories()
        {
            FetchTicket t;
            var m = Connected(out t);
            Eq(60, m.Complete(t, new FetchResult { Status = 401, Error = FetchError.HttpStatus }, 0, T0), "refused: retry in a minute");
            Eq(FeedMode.Refused, m.State.Mode, "refused");
            t = m.Begin("/x");
            Eq(120, m.Complete(t, new FetchResult { Status = 404, Error = FetchError.HttpStatus }, 0, T0), "no endpoint");
            True(m.State.Why.Contains("Server follow-up"), "points at the README");
            t = m.Begin("/x");
            m.Complete(t, new FetchResult { Status = 302, Error = FetchError.HttpStatus }, 0, T0);
            True(m.State.Why.Contains("redirect"), "redirect explained");
            t = m.Begin("/x");
            m.Complete(t, new FetchResult { Error = FetchError.Timeout }, 0, T0);
            True(m.State.Why.Contains("timed out"), "timeout category");
            var lines = m.TakeLog();
            True(lines.Count == 4, "one log line per problem (" + lines.Count + ")");
            Eq(0, m.TakeLog().Count, "log drained");
        }

        static void Test_UnknownLiveStateIsNeverWork()
        {
            var cfg = CompanionConfig.Defaults();
            foreach (var state in new[] { null, "", "dance", "celebrate", "idle" })
            {
                var b = StateMapping.For("claude", Live(0, S("claude", Presence.Live, state, "Something.")), cfg, true, false);
                True(b.Activity != Activity.Working && b.Badge != Badge.Work, "live with state '" + (state ?? "null") + "' is not work");
            }
            var parsed = FeedParser.Parse("{\"at\":1,\"approvalsPending\":0,\"statuses\":[{\"id\":\"claude\",\"presence\":\"live\",\"reason\":\"x\"}]}");
            Eq(null, parsed.Find("claude").State, "a missing state stays missing");
            True(StateMapping.For("claude", Live(0, parsed.Statuses[0]), cfg, true, false).Activity == Activity.Idle, "and maps to idle");
        }

        // ---------- transport, against local test servers on 127.0.0.1 ----------

        sealed class TestServer : IDisposable
        {
            readonly System.Net.Sockets.TcpListener listener;
            public int Port;
            public int Hits;
            public string LastRequest = "";
            readonly System.Threading.Thread thread;
            volatile bool stop;

            public TestServer(Action<System.Net.Sockets.NetworkStream> respond)
            {
                listener = new System.Net.Sockets.TcpListener(System.Net.IPAddress.Loopback, 0);
                listener.Start();
                Port = ((System.Net.IPEndPoint)listener.LocalEndpoint).Port;
                thread = new System.Threading.Thread(() =>
                {
                    while (!stop)
                    {
                        System.Net.Sockets.TcpClient c;
                        try { c = listener.AcceptTcpClient(); } catch (Exception) { return; }
                        System.Threading.Interlocked.Increment(ref Hits);
                        try
                        {
                            using (c)
                            {
                                var s = c.GetStream();
                                var req = new System.Text.StringBuilder();
                                var buf = new byte[1];
                                while (!req.ToString().EndsWith("\r\n\r\n") && s.Read(buf, 0, 1) == 1) req.Append((char)buf[0]);
                                LastRequest = req.ToString();
                                respond(s);
                            }
                        }
                        catch (Exception) { }
                    }
                });
                thread.IsBackground = true;
                thread.Start();
            }

            public string Url { get { return "http://127.0.0.1:" + Port; } }
            public void Dispose() { stop = true; listener.Stop(); }
        }

        static void Send(System.Net.Sockets.NetworkStream s, string text)
        {
            var b = System.Text.Encoding.UTF8.GetBytes(text);
            s.Write(b, 0, b.Length);
        }

        static FetchTicket TicketFor(string baseUrl)
        {
            var a = McAddress.Parse(baseUrl);
            return new FetchTicket { Generation = 1, Endpoint = a.Endpoint("/api/v1/office/companion"), Origin = a.Origin, TokenSource = TokSrc('z') };
        }

        static void Test_Transport_ReadsAGoodReply()
        {
            string body = "{\"at\":" + T0 + ",\"approvalsPending\":1,\"statuses\":[]}";
            using (var srv = new TestServer(s => Send(s, "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: " + body.Length + "\r\nConnection: close\r\n\r\n" + body)))
            {
                var r = Transport.Fetch(TicketFor(srv.Url), 5000, System.Threading.CancellationToken.None);
                Eq(FetchError.None, r.Error, "no error");
                Eq(1, r.Snapshot.ApprovalsPending, "parsed");
                True(srv.LastRequest.Contains("Authorization: Bearer " + Tok('z')), "bearer sent to the bound origin");
                True(srv.LastRequest.StartsWith("GET /api/v1/office/companion "), "the one endpoint");
            }
        }

        static void Test_Transport_DripFeedHitsTheWholeRequestDeadline()
        {
            using (var srv = new TestServer(s =>
            {
                Send(s, "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: 100000\r\nConnection: close\r\n\r\n{");
                for (int i = 0; i < 40; i++) { System.Threading.Thread.Sleep(150); Send(s, " "); }
            }))
            {
                var sw = System.Diagnostics.Stopwatch.StartNew();
                var r = Transport.Fetch(TicketFor(srv.Url), 1000, System.Threading.CancellationToken.None);
                Eq(FetchError.Timeout, r.Error, "a slow drip times out");
                True(sw.ElapsedMilliseconds < 2500, "within the deadline, not per read (" + sw.ElapsedMilliseconds + " ms)");
            }
        }

        static void Test_Transport_CancelStopsAHangingRequest()
        {
            using (var srv = new TestServer(s => System.Threading.Thread.Sleep(5000)))
            using (var cts = new System.Threading.CancellationTokenSource())
            {
                cts.CancelAfter(300);
                var sw = System.Diagnostics.Stopwatch.StartNew();
                var r = Transport.Fetch(TicketFor(srv.Url), 10000, cts.Token);
                Eq(FetchError.Cancelled, r.Error, "cancelled");
                True(sw.ElapsedMilliseconds < 2000, "promptly (" + sw.ElapsedMilliseconds + " ms)");
            }
        }

        static void Test_Transport_RedirectNotFollowed()
        {
            using (var other = new TestServer(s => Send(s, "HTTP/1.1 200 OK\r\nContent-Length: 0\r\nConnection: close\r\n\r\n")))
            using (var srv = new TestServer(s => Send(s, "HTTP/1.1 302 Found\r\nLocation: " + other.Url + "/steal\r\nContent-Length: 0\r\nConnection: close\r\n\r\n")))
            {
                var r = Transport.Fetch(TicketFor(srv.Url), 3000, System.Threading.CancellationToken.None);
                Eq(302, r.Status, "redirect reported");
                Eq(FetchError.HttpStatus, r.Error, "as a status");
                System.Threading.Thread.Sleep(200);
                Eq(0, other.Hits, "the other server never saw the token");
            }
        }

        static void Test_Transport_RefusesAnotherOrigin()
        {
            using (var srv = new TestServer(s => Send(s, "HTTP/1.1 200 OK\r\nContent-Length: 0\r\n\r\n")))
            {
                var t = TicketFor(srv.Url);
                t.Origin = "https://mission.example:443";
                var r = Transport.Fetch(t, 3000, System.Threading.CancellationToken.None);
                Eq(FetchError.OriginMismatch, r.Error, "refused before connecting");
                System.Threading.Thread.Sleep(200);
                Eq(0, srv.Hits, "no connection was made");
            }
        }

        static void Test_Transport_ReplyTextNeverReachesTheLog()
        {
            string secret = "ECHO-" + Tok('q');
            string body = "{\"oops\": \"" + secret + "\" ";
            using (var srv = new TestServer(s => Send(s, "HTTP/1.1 200 OK\r\nContent-Length: " + body.Length + "\r\nConnection: close\r\n\r\n" + body)))
            {
                var t = TicketFor(srv.Url);
                var r = Transport.Fetch(t, 3000, System.Threading.CancellationToken.None);
                Eq(FetchError.Unreadable, r.Error, "unreadable");
                var m = new FeedMachine();
                m.Configure(srv.Url, TokSrc('z'), null, false, 5);
                var ticket = m.Begin("/api/v1/office/companion");
                m.Complete(ticket, r, 0, T0);
                foreach (var line in m.TakeLog()) True(!line.Contains("ECHO") && !line.Contains(Tok('q')) && !line.Contains(Tok('z')), "log line has no reply text or token: " + line);
                True(!m.State.Why.Contains("ECHO"), "the reason shown has no reply text");
            }
        }

        // ---------- review fixes: address, freshness, pause, proxy, request ownership, sentinels ----------

        static void Test_Address_CanonicalAndStrict()
        {
            var a = McAddress.Parse("HTTPS://Mission.EXAMPLE");
            Eq("https://mission.example:443", a.Origin, "case folded, default port explicit");
            Eq("https://mission.example", a.Base, "base without the default port");
            Eq("https://mission.example/api/v1/office/companion", a.Endpoint("/api/v1/office/companion").AbsoluteUri, "endpoint built from parts");
            var idn = McAddress.Parse("https://bücher.example");
            Eq("https://xn--bcher-kva.example:443", idn.Origin, "Unicode host held as punycode");
            Eq(idn.Origin, McAddress.Parse("https://XN--BCHER-KVA.example").Origin, "punycode in any case is the same origin");
            Eq(idn.Origin, McAddress.Parse("https://BÜCHER.example").Origin, "upper-case Unicode is the same origin");
            Eq("https://xn--bcher-kva.example/api/v1/office/companion", idn.Endpoint("/api/v1/office/companion").AbsoluteUri, "the request goes to the punycode host");
            Eq("http://[::1]:3000", McAddress.Parse("http://[::1]:3000").Origin, "IPv6 loopback");
            Eq("https://mission.example:8443", McAddress.Parse("https://mission.example:8443/").Origin, "root path allowed");
            string why;
            foreach (var bad in new[] { "https://mission.example/office", "https://mission.example?x=1", "https://mission.example/?x", "https://mission.example#frag", "https://u:p@mission.example", "https://mission.example\\evil", "https://mission.example/ x", "http://mission.example", "ftp://mission.example", "", "mission.example", "https://mission.example/api/v1/office/companion" })
                True(McAddress.Parse(bad, out why) == null && why != null, "refused: " + bad);
            Throws<ArgumentException>(() => a.Endpoint("/x?y"), "an endpoint cannot carry a query");
            Throws<ArgumentException>(() => a.Endpoint("//other.example/x"), "nor a second authority");
            Throws<ArgumentException>(() => a.Endpoint("/../x"), "nor a parent step");
        }

        static void Test_Feed_AgeRecheckedOnTimer()
        {
            FetchTicket t;
            var m = Connected(out t);
            m.Complete(t, Ok(Snap(T0, 0)), 0, T0 + 119000);
            Eq(FeedMode.Live, m.State.Mode, "119 s old is accepted");
            True(!m.CheckAge(1000, T0 + 119500), "still inside the limit");
            True(m.CheckAge(2000, T0 + 121000), "the timer ages it out once the report itself passes 120 s");
            Eq(FeedMode.Stale, m.State.Mode, "stale");
            // An old, out-of-order reply is discarded before the age check, so it cannot spoil a newer live state.
            var n = Connected(out t);
            n.Complete(t, Ok(Snap(T0 + 200000, 0, S("claude", Presence.Live, "build", "x"))), 0, T0 + 200000);
            t = n.Begin("/x");
            n.Complete(t, Ok(Snap(T0, 0)), 1000, T0 + 201000);
            Eq(FeedMode.Live, n.State.Mode, "the newer live state stays");
            Eq(Presence.Live, n.State.Snapshot.Find("claude").Presence, "with its data");
        }

        static void Test_Pause_VisibilityToleranceAndOverrides()
        {
            var near = Fg("game.exe", "x", Mon, Mon, 5);
            near.FrameRect = new RectI(1, 1, 2558, 1438);
            Eq(PauseReason.FullScreen, PauseRules.Decide(near, Heavy, NoApps, true, false, false).Reason, "a frame 1 px short of each edge still counts");
            near.FrameRect = new RectI(4, 0, 2556, 1440);
            Eq(PauseReason.None, PauseRules.Decide(near, Heavy, NoApps, true, false, false).Reason, "4 px short does not");
            var cloaked = Fg("game.exe", "x", Mon, Mon, 5); cloaked.IsCloaked = true;
            Eq(PauseReason.None, PauseRules.Decide(cloaked, Heavy, NoApps, true, false, false).Reason, "a cloaked window never counts");
            var hidden = Fg("game.exe", "x", Mon, Mon, 2); hidden.IsVisible = false;
            Eq(PauseReason.None, PauseRules.Decide(hidden, Heavy, NoApps, true, false, false).Reason, "nor an invisible one, even with shell busy");
            var maxBusy = Fg("electron.exe", "Chrome_WidgetWin_1", Mon, Mon, 2); maxBusy.IsMaximized = true;
            Eq(PauseReason.None, PauseRules.Decide(maxBusy, Heavy, NoApps, true, false, false).Reason, "maximised, captionless, covering, shell busy: not full screen");
            var never = new List<string> { "game" };
            Eq(PauseReason.None, PauseRules.Decide(Fg("game.exe", "x", Mon, Mon, 3), Heavy, never, true, false, false).Reason, "never-pause list wins over Direct3D full screen");
            Eq(PauseReason.HeavyApp, PauseRules.Decide(Fg("Resolve.exe", "x", Mon, Mon, 5), Heavy, new List<string> { "Resolve.exe" }, true, false, false).Reason, "always-pause (heavy) wins over never-pause");
            Eq(PauseReason.GamingMode, PauseRules.Decide(Fg("notepad.exe", "x", new RectI(0, 0, 10, 10), Mon, 5), Heavy, NoApps, true, false, true).Reason, "gaming mode by hand");
            Eq(PauseReason.HiddenByUser, PauseRules.Decide(null, Heavy, NoApps, true, true, true).Reason, "hidden wins over gaming mode");
        }

        sealed class RecordingProxy : System.Net.IWebProxy
        {
            readonly Uri proxy;
            public RecordingProxy(Uri proxy) { this.proxy = proxy; }
            public System.Net.ICredentials Credentials { get; set; }
            public Uri GetProxy(Uri destination) { return proxy; }
            public bool IsBypassed(Uri host) { return false; }
        }

        static void Test_Transport_NeverUsesAProxy()
        {
            string body = "{\"at\":" + T0 + ",\"approvalsPending\":0,\"statuses\":[]}";
            Action<System.Net.Sockets.NetworkStream> ok = s => Send(s, "HTTP/1.1 200 OK\r\nContent-Length: " + body.Length + "\r\nConnection: close\r\n\r\n" + body);
            var saved = System.Net.WebRequest.DefaultWebProxy;
            using (var proxy = new TestServer(ok))
            {
                try
                {
                    // .NET never proxies loopback, so a non-loopback https address is used; it does not resolve, which is fine.
                    const string remote = "https://companion-test.invalid";
                    System.Net.WebRequest.DefaultWebProxy = new RecordingProxy(new Uri(proxy.Url));
                    // Control: an ordinary request does go to the configured proxy, so the check below means something.
                    var plain = (System.Net.HttpWebRequest)System.Net.WebRequest.Create(remote + "/control");
                    plain.Timeout = 3000;
                    try { using (plain.GetResponse()) { } } catch (System.Net.WebException) { }
                    int before = proxy.Hits;
                    True(before >= 1, "control request went to the proxy");
                    var r = Transport.Fetch(TicketFor(remote), 3000, System.Threading.CancellationToken.None);
                    Eq(FetchError.Network, r.Error, "the companion tried to go direct (and the name does not resolve)");
                    System.Threading.Thread.Sleep(100);
                    Eq(before, proxy.Hits, "the bearer request never went to the proxy");
                }
                finally { System.Net.WebRequest.DefaultWebProxy = saved; }
            }
        }

        static long NowMs() { return (long)(DateTime.UtcNow - new DateTime(1970, 1, 1, 0, 0, 0, DateTimeKind.Utc)).TotalMilliseconds; }

        /// <summary>Runs posted completions on the test's own thread, as the WinForms UI thread would.</summary>
        sealed class Pump
        {
            readonly System.Collections.Concurrent.BlockingCollection<Action> q = new System.Collections.Concurrent.BlockingCollection<Action>();
            public void Post(Action a) { q.Add(a); }
            public bool RunUntil(Func<bool> done, int ms)
            {
                var sw = System.Diagnostics.Stopwatch.StartNew();
                while (!done())
                {
                    Action a;
                    if (q.TryTake(out a, 20)) a();
                    if (sw.ElapsedMilliseconds > ms) return false;
                }
                return true;
            }
        }

        /// <summary>A server that handles each connection on its own thread (so a slow one does not block the next).</summary>
        sealed class ThreadedServer : IDisposable
        {
            readonly System.Net.Sockets.TcpListener listener;
            public int Port, Hits;
            public volatile bool HeadersSent;
            volatile bool stop;
            public ThreadedServer(Action<System.Net.Sockets.NetworkStream, ThreadedServer> respond)
            {
                listener = new System.Net.Sockets.TcpListener(System.Net.IPAddress.Loopback, 0);
                listener.Start();
                Port = ((System.Net.IPEndPoint)listener.LocalEndpoint).Port;
                var accept = new System.Threading.Thread(() =>
                {
                    while (!stop)
                    {
                        System.Net.Sockets.TcpClient c;
                        try { c = listener.AcceptTcpClient(); } catch (Exception) { return; }
                        System.Threading.Interlocked.Increment(ref Hits);
                        var worker = new System.Threading.Thread(() =>
                        {
                            try
                            {
                                using (c)
                                {
                                    var s = c.GetStream();
                                    var req = new System.Text.StringBuilder();
                                    var buf = new byte[1];
                                    while (!req.ToString().EndsWith("\r\n\r\n") && s.Read(buf, 0, 1) == 1) req.Append((char)buf[0]);
                                    LastRequest = req.ToString();
                                    respond(s, this);
                                }
                            }
                            catch (Exception) { }
                        });
                        worker.IsBackground = true;
                        worker.Start();
                    }
                });
                accept.IsBackground = true;
                accept.Start();
            }
            public string LastRequest = "";
            public string Url { get { return "http://127.0.0.1:" + Port; } }
            public void Dispose() { stop = true; listener.Stop(); }
        }

        static string GoodBody(int approvals)
        {
            return "{\"at\":" + NowMs() + ",\"approvalsPending\":" + approvals + ",\"statuses\":[{\"id\":\"claude\",\"presence\":\"live\",\"state\":\"build\",\"place\":\"station\",\"counts\":{\"running\":1,\"waiting\":0,\"queued\":0}}]}";
        }

        /// <summary>A FeedLoop wired to a pump, counting how many requests are really running at once (client side).</summary>
        sealed class LoopRig
        {
            public readonly Pump Pump = new Pump();
            public readonly List<string> Log = new List<string>();
            public int InFlight, MaxInFlight;
            public FeedLoop Loop;
            readonly System.Diagnostics.Stopwatch clock = System.Diagnostics.Stopwatch.StartNew();
            public LoopRig(int deadlineMs)
            {
                Loop = new FeedLoop(Pump.Post, s => { }, Log.Add, () => clock.ElapsedMilliseconds, NowMs, (t, c) =>
                {
                    int now = System.Threading.Interlocked.Increment(ref InFlight);
                    lock (this) MaxInFlight = Math.Max(MaxInFlight, now);
                    return System.Threading.Tasks.Task.Run(() => Transport.FetchAsync(t, deadlineMs, c))
                        .ContinueWith(x => { System.Threading.Interlocked.Decrement(ref InFlight); return x.Result; });
                });
            }
        }

        static void Test_FeedLoop_OneRequestThroughTeardown_WhileWaitingForHeaders()
        {
            using (var srv = new ThreadedServer((s, me) => { System.Threading.Thread.Sleep(600); var b = GoodBody(0); Send(s, "HTTP/1.1 200 OK\r\nContent-Length: " + b.Length + "\r\nConnection: close\r\n\r\n" + b); }))
            {
                var rig = new LoopRig(3000);
                rig.Loop.Configure(srv.Url, TokSrc('k'), null, false, 5);
                Eq(1, rig.Loop.Started, "first request started");
                for (int i = 0; i < 5; i++)
                {
                    rig.Loop.Suspend(); rig.Loop.Resume();
                    rig.Loop.Configure(srv.Url, TokSrc('k'), null, false, 5);
                }
                Eq(1, rig.Loop.Started, "nothing new starts while the cancelled request is still unwinding");
                True(rig.Pump.RunUntil(() => rig.Loop.Started == 2 && !rig.Loop.Busy, 8000), "the replacement ran once the first had finished");
                Eq(1, rig.MaxInFlight, "never two requests at once");
                Eq(FeedMode.Live, rig.Loop.State.Mode, "the current configuration's reply applied");
                rig.Loop.Dispose();
            }
        }

        static void Test_FeedLoop_OneRequestThroughTeardown_DuringBodyReads()
        {
            using (var srv = new ThreadedServer((s, me) =>
            {
                var b = GoodBody(0);
                Send(s, "HTTP/1.1 200 OK\r\nContent-Length: " + b.Length + "\r\nConnection: close\r\n\r\n" + b.Substring(0, 5));
                me.HeadersSent = true;
                for (int i = 0; i < 6; i++) { System.Threading.Thread.Sleep(150); Send(s, b.Substring(5 + i, 1)); }
                Send(s, b.Substring(11));
            }))
            {
                var rig = new LoopRig(3000);
                rig.Loop.Configure(srv.Url, TokSrc('k'), null, false, 5);
                True(rig.Pump.RunUntil(() => srv.HeadersSent, 3000), "body started");
                for (int i = 0; i < 4; i++) { rig.Loop.Suspend(); rig.Loop.Resume(); }
                rig.Loop.Configure(srv.Url, TokSrc('k'), null, false, 5);
                True(rig.Pump.RunUntil(() => rig.Loop.Started >= 2 && !rig.Loop.Busy && rig.Loop.State.Mode == FeedMode.Live, 10000), "settled live on a fresh request");
                Eq(1, rig.MaxInFlight, "never two requests at once");
                Eq(2, rig.Loop.Started, "exactly one replacement");
                rig.Loop.Dispose();
            }
        }

        static void Test_FeedLoop_ReconfigureDuringNameLookup()
        {
            var rig = new LoopRig(3000);
            rig.Loop.Configure("https://companion-test.invalid", TokSrc('k'), null, false, 5);
            for (int i = 0; i < 3; i++) rig.Loop.Configure("https://companion-test.invalid", TokSrc('k'), null, false, 5);
            True(rig.Pump.RunUntil(() => !rig.Loop.Busy && rig.Loop.State.Mode != FeedMode.Demo, 15000), "settled");
            Eq(1, rig.MaxInFlight, "never two requests at once");
            True(rig.Loop.Started <= 2, "at most one replacement (" + rig.Loop.Started + ")");
            True(rig.Loop.State.Mode != FeedMode.Live, "a failed lookup is never live");
            rig.Loop.Dispose();
        }

        static void Test_FeedLoop_DisposeIsBounded()
        {
            using (var srv = new ThreadedServer((s, me) => System.Threading.Thread.Sleep(10000)))
            {
                var rig = new LoopRig(8000);
                rig.Loop.Configure(srv.Url, TokSrc('k'), null, false, 5);
                True(rig.Pump.RunUntil(() => srv.Hits == 1, 3000), "request reached the server");
                var sw = System.Diagnostics.Stopwatch.StartNew();
                rig.Loop.Dispose();
                True(sw.ElapsedMilliseconds < 2000, "teardown cancels and finishes promptly (" + sw.ElapsedMilliseconds + " ms)");
                System.Threading.Thread.Sleep(100);
                Eq(0, rig.InFlight, "nothing left running");
            }
        }

        static void Test_Sentinels_NeverReachLogsReportConfigTrayOrPanel()
        {
            string reply = "REPLYSENTINEL" + Guid.NewGuid().ToString("N");
            string token = "TOKENSENTINEL" + Guid.NewGuid().ToString("N");
            Func<string, byte[]> src = o => System.Text.Encoding.ASCII.GetBytes(token);
            var seen = new List<string>();
            // 1. A hostile server: echoes the bearer header back and puts its own text in every field.
            Action<System.Net.Sockets.NetworkStream, ThreadedServer> hostile = (s, me) =>
            {
                string auth = "";
                foreach (var line in me.LastRequest.Split('\n')) if (line.StartsWith("Authorization:", StringComparison.OrdinalIgnoreCase)) auth = line.Trim();
                string esc = auth.Replace("\"", "'");
                var b = "{\"at\":" + NowMs() + ",\"approvalsPending\":1,\"echo\":\"" + esc + "\",\"statuses\":[" +
                    "{\"id\":\"claude\",\"presence\":\"live\",\"state\":\"build\",\"reason\":\"" + reply + " " + esc + "\",\"taskId\":\"" + reply + "\",\"place\":\"approvals\",\"oneShot\":{\"state\":\"celebrate\",\"reason\":\"" + reply + "\"},\"counts\":{\"running\":1,\"waiting\":1,\"queued\":1}}," +
                    "{\"id\":\"gemini\",\"presence\":\"live\",\"state\":\"" + reply + "\",\"place\":\"" + reply + "\",\"reason\":\"" + reply + "\",\"counts\":{}}]}";
                Send(s, "HTTP/1.1 200 OK\r\nContent-Length: " + System.Text.Encoding.UTF8.GetByteCount(b) + "\r\nX-Echo: " + reply + "\r\nConnection: close\r\n\r\n" + b);
            };
            using (var srv = new ThreadedServer(hostile))
            {
                True(srv.Url.Length > 0, "server up");
                var rig = new LoopRig(3000);
                rig.Loop.Configure(srv.Url, src, null, false, 5);
                True(rig.Pump.RunUntil(() => !rig.Loop.Busy && rig.Loop.State.Mode == FeedMode.Live, 5000), "live from the hostile server");
                True(srv.LastRequest.Contains(token), "the token really was sent (so the sentinel could have leaked)");
                var cfg = CompanionConfig.Defaults();
                cfg.MissionControlUrl = srv.Url;
                var feed = rig.Loop.State;
                foreach (var id in Cast.Ids)
                {
                    var b = StateMapping.For(id, feed, cfg, true, false);
                    seen.Add(StateMapping.ReportLine(id, b, 10, false));
                    seen.AddRange(PanelModel.For(id, id, "role", b, feed, "art note", cfg.MissionControlUrl).AllText().Where(x => x != null));
                }
                seen.Add(StateMapping.ModeLine(feed, "Paused: x"));
                seen.Add(feed.Why ?? "");
                seen.Add(cfg.Serialize());
                seen.AddRange(rig.Log);
                rig.Loop.Dispose();
            }
            // 2. Failures carrying the same text: an unreadable body, an error status with a body, and a redirect.
            foreach (var status in new[] { "200 OK", "500 Internal Server Error", "302 Found" })
            {
                string st = status;
                using (var srv = new ThreadedServer((s, me) =>
                {
                    var b = "{\"oops\":\"" + reply + "\" " + me.LastRequest.Replace("\r\n", " ");
                    Send(s, "HTTP/1.1 " + st + "\r\nLocation: http://127.0.0.1:1/" + reply + "\r\nContent-Length: " + System.Text.Encoding.UTF8.GetByteCount(b) + "\r\nConnection: close\r\n\r\n" + b);
                }))
                {
                    var rig = new LoopRig(3000);
                    rig.Loop.Configure(srv.Url, src, null, false, 5);
                    True(rig.Pump.RunUntil(() => !rig.Loop.Busy && rig.Loop.State.Mode != FeedMode.Demo, 5000), "settled after " + st);
                    seen.AddRange(rig.Log);
                    seen.Add(rig.Loop.State.Why ?? "");
                    seen.Add(StateMapping.ModeLine(rig.Loop.State, null));
                    foreach (var id in Cast.Ids)
                    {
                        var b = StateMapping.For(id, rig.Loop.State, CompanionConfig.Defaults(), true, false);
                        seen.Add(StateMapping.ReportLine(id, b, 0, false));
                        seen.AddRange(PanelModel.For(id, id, "", b, rig.Loop.State, null, srv.Url).AllText().Where(x => x != null));
                    }
                    rig.Loop.Dispose();
                }
            }
            True(seen.Count > 40, "checked " + seen.Count + " strings");
            foreach (var text in seen)
            {
                True(!text.Contains("SENTINEL"), "no sentinel in: " + (text.Length > 80 ? text.Substring(0, 80) : text));
                True(!text.Contains(token) && !text.Contains(reply), "neither sentinel in full");
            }
        }

        static void Test_FolderSafety()
        {
            const string me = "S-1-5-21-1-2-3-1001", other = "S-1-5-21-1-2-3-1002", users = "S-1-5-32-545", everyone = "S-1-1-0";
            var ok = new List<AceInfo> { new AceInfo(me, true, true), new AceInfo(FolderSafety.SystemSid, true, true), new AceInfo(FolderSafety.AdministratorsSid, true, true) };
            Eq(null, FolderSafety.Problem(me, ok, me), "this user, SYSTEM and Administrators only");
            True(FolderSafety.Problem(other, ok, me) != null, "owned by another account");
            True(FolderSafety.Problem(me, new List<AceInfo>(ok) { new AceInfo(users, true, true) }, me) != null, "Users can read");
            True(FolderSafety.Problem(me, new List<AceInfo>(ok) { new AceInfo(everyone, true, true) }, me) != null, "Everyone can read");
            Eq(null, FolderSafety.Problem(me, new List<AceInfo>(ok) { new AceInfo(everyone, false, true) }, me), "a deny rule is fine");
            Eq(null, FolderSafety.Problem(me, new List<AceInfo>(ok) { new AceInfo(users, true, false) }, me), "a right that cannot read is fine");
            True(FolderSafety.MayTighten(me, me) && !FolderSafety.MayTighten(other, me), "only our own folder is tightened");
            True(FolderSafety.Problem(me, ok, null) != null, "unknown user refused");
        }

        static void Test_Hotkey_NormaliseSameAndDuplicates()
        {
            Hotkey k;
            Eq("Ctrl+Alt+Shift+M", Hotkey.Normalise("shift + alt + control + m"), "canonical spelling");
            Eq("Ctrl+F9", Hotkey.Normalise("ctrl+f9"), "F-key");
            True(Hotkey.Same("Ctrl+Alt+H", "alt+ctrl+h"), "same combination in any order");
            True(!Hotkey.Same("Ctrl+Alt+H", "Ctrl+Alt+J"), "different keys");
            True(!Hotkey.TryParse("Ctrl+Ctrl+M", out k), "a repeated modifier is refused");
            True(!Hotkey.TryParse("Ctrl+Alt+", out k), "missing key refused");
            True(!Hotkey.TryParse("Ctrl+Alt+MM", out k), "two-letter key refused");
            var c = CompanionConfig.Parse("{\"interactHotkey\":\"alt+ctrl+shift+k\",\"hideHotkey\":\"Ctrl+Alt+Shift+K\"}");
            Eq("Ctrl+Alt+Shift+K", c.InteractHotkey, "interact normalised");
            Eq("Ctrl+Alt+Shift+H", c.HideHotkey, "a hide shortcut equal to the interact one is refused");
            Eq("Ctrl+Alt+Shift+J", CompanionConfig.Parse("{\"hideHotkey\":\"ctrl+alt+shift+j\"}").HideHotkey, "a distinct hide shortcut is kept");
        }

        static void Test_Config_NewSettingsRoundTrip()
        {
            var d = CompanionConfig.Defaults();
            Eq("off", d.FocusMode, "focus off by default");
            Eq("desktop", d.Mode, "desktop mode by default");
            Eq(96, d.SizeFor("claude"), "size from the default percent");
            d.FocusMode = "ozo"; d.Mode = "floating"; d.GamingMode = true; d.WindowEdges = false; d.FreeRoam = false;
            d.Sizes["claude"] = 150; d.Positions["sys"] = new[] { -1200, 2000 }; d.NeverPauseApps.Add("Video.exe");
            var back = CompanionConfig.Parse(d.Serialize());
            Eq("ozo", back.FocusMode, "focus");
            Eq("floating", back.Mode, "mode");
            True(back.GamingMode && !back.WindowEdges && !back.FreeRoam, "flags");
            Eq(144, back.SizeFor("claude"), "per-character size");
            Eq(-1200, back.Positions["sys"][0], "position x");
            Eq(2000, back.Positions["sys"][1], "position y");
            Eq("Video.exe", back.NeverPauseApps[0], "never-pause list");
            var junk = CompanionConfig.Parse("{\"focusMode\":\"nap\",\"mode\":\"orbit\",\"sizes\":{\"claude\":900,\"nobody\":100},\"positions\":{\"sys\":[1],\"grok\":[1,\"x\"],\"qwen\":[1e9,0]}}");
            Eq("off", junk.FocusMode, "bad focus ignored");
            Eq("desktop", junk.Mode, "bad mode ignored");
            Eq(200, junk.SizePercent("claude"), "size clamped to 200%");
            Eq(0, junk.Positions.Count, "bad positions ignored");
        }

        // ---------- desktop world: floors, window edges, drops (FIXTURE geometry, not a real desktop) ----------

        static ScreenInfo MonX(string id, int x, int w, int h, int taskbar, double scale, bool primary)
        {
            return new ScreenInfo(id, new RectI(x, 0, w, h), new RectI(x, 0, w, h - taskbar), scale, primary);
        }

        static WinInfo Win(long id, int x, int y, int w, int h) { return new WinInfo { Id = id, Frame = new RectI(x, y, w, h), ClassName = "AppWindowClass", AppWindow = true }; }

        static void Test_World_FloorsJoinAcrossMonitors()
        {
            var a = MonX("A", 0, 1920, 1080, 40, 1, true);
            var b = MonX("B", 1920, 1920, 1080, 40, 1, false);
            var floors = World.Floors(new List<ScreenInfo> { b, a }, "all");
            Eq(1, floors.Count, "side by side, same bottom and scale: one floor");
            Eq(0, floors[0].X0, "from the left edge");
            Eq(3840, floors[0].X1, "to the right edge");
            Eq(1040, floors[0].Y, "on the taskbar's top edge");
            var c = MonX("C", 1920, 2560, 1440, 48, 1.5, false);
            Eq(2, World.Floors(new List<ScreenInfo> { a, c }, "all").Count, "different height or scale: separate floors");
            var p = World.Floors(new List<ScreenInfo> { a, b }, "primary");
            Eq(1, p.Count, "primary only");
            Eq(1920, p[0].X1, "primary only: its own width");
        }

        static void Test_World_LedgesFilterSensibly()
        {
            var screens = new List<ScreenInfo> { MonX("A", 0, 1920, 1080, 40, 1, true) };
            Func<WinInfo, int> count = one => World.Ledges(new List<WinInfo> { one }, screens, 96, 40).Count;
            var ok = Win(1, 100, 300, 800, 600);
            var ledges = World.Ledges(new List<WinInfo> { ok }, screens, 96, 40);
            Eq(1, ledges.Count, "an ordinary application window gives a ledge");
            Eq(300, ledges[0].Y, "at its visible top edge");
            Eq(148, ledges[0].X0, "inset by half a character at the left");
            Eq(852, ledges[0].X1, "and at the right");
            Eq(100, ledges[0].WindowX, "remembers where the window was");
            var w = Win(2, 100, 300, 800, 600); w.ToolWindow = true; Eq(0, count(w), "tool windows are not ledges");
            w = Win(2, 100, 300, 800, 600); w.Maximised = true; Eq(0, count(w), "maximised windows are not ledges");
            w = Win(2, 100, 300, 800, 600); w.Minimised = true; Eq(0, count(w), "minimised windows are not ledges");
            w = Win(2, 100, 300, 800, 600); w.Cloaked = true; Eq(0, count(w), "cloaked windows (another desktop) are not ledges");
            w = Win(2, 100, 300, 800, 600); w.Visible = false; Eq(0, count(w), "hidden windows are not ledges");
            w = Win(2, 100, 300, 800, 600); w.OwnProcess = true; Eq(0, count(w), "our own windows are not ledges");
            w = Win(2, 100, 300, 800, 600); w.Topmost = true; Eq(0, count(w), "always-on-top windows are not ledges");
            w = Win(2, 100, 300, 800, 600); w.ClassName = "Shell_TrayWnd"; Eq(0, count(w), "the taskbar is not a ledge");
            w = Win(2, 100, 300, 800, 600); w.HasCaption = false; w.AppWindow = false; Eq(0, count(w), "an owned popup without a title bar is not a ledge");
            w = Win(2, 100, 300, 800, 600); w.HasCaption = false; Eq(1, count(w), "an app window without a title bar (a browser) is");
            Eq(0, count(Win(2, 100, 50, 800, 600)), "no room above the edge for a character");
            Eq(0, count(Win(2, 100, 980, 800, 100)), "an edge too close to the floor");
            Eq(0, count(Win(2, 100, 300, 150, 600)), "a window narrower than two characters");
            Eq(0, count(Win(2, 100, 300, 800, 60)), "a window too short");
            var many = new List<WinInfo>();
            for (int i = 0; i < 60; i++) many.Add(Win(100 + i, 10 * i, 300 + 5 * i, 400, 300));
            True(World.Ledges(many, screens, 96, 40).Select(l => l.WindowId).Distinct().Count() <= 40, "at most the 40 topmost candidates are looked at");
        }

        static void Test_World_LedgesCutWhereCovered()
        {
            var screens = new List<ScreenInfo> { MonX("A", 0, 1920, 1080, 40, 1, true) };
            var top = Win(1, 300, 250, 200, 400);
            var under = Win(2, 100, 300, 800, 600);
            var ledges = World.Ledges(new List<WinInfo> { top, under }, screens, 96, 40);
            var pieces = ledges.Where(l => l.WindowId == 2).OrderBy(l => l.X0).ToList();
            Eq(2, pieces.Count, "the covered middle of the lower edge is cut out");
            Eq(252, pieces[0].X1, "left piece ends half a character before the covering window");
            Eq(548, pieces[1].X0, "right piece starts half a character after it");
            var nonCandidate = Win(3, 300, 250, 200, 400); nonCandidate.Topmost = true; nonCandidate.ToolWindow = true;
            Eq(2, World.Ledges(new List<WinInfo> { nonCandidate, under }, screens, 96, 40).Count, "a window that is not a ledge itself still covers");
            var lower = Win(4, 300, 400, 200, 400);
            Eq(1, World.Ledges(new List<WinInfo> { under, lower }, screens, 96, 40).Count(l => l.WindowId == 2), "a window below in z-order does not cut");
        }

        static void Test_World_DropFollowAndClamp()
        {
            var screens = new List<ScreenInfo> { MonX("A", 0, 1920, 1080, 40, 1, true) };
            var floors = World.Floors(screens, "all");
            var ledges = World.Ledges(new List<WinInfo> { Win(7, 100, 300, 800, 600) }, screens, 96, 40);
            double x;
            var s = World.DropTarget(400, 280, floors, ledges, 12, out x);
            True(s != null && !s.IsFloor && s.WindowId == 7, "dropped just above a window's edge: stands on it");
            Eq(400.0, x, "where it was dropped");
            s = World.DropTarget(400, 309, floors, ledges, 12, out x);
            True(s != null && !s.IsFloor, "a little below the edge, within the tolerance, still lands on it");
            s = World.DropTarget(400, 320, floors, ledges, 12, out x);
            True(s != null && s.IsFloor, "dropped inside the window, below its edge: falls to the floor");
            s = World.DropTarget(50, 280, floors, ledges, 12, out x);
            True(s != null && s.IsFloor, "beside the window: the floor");
            s = World.DropTarget(400, 1070, floors, ledges, 12, out x);
            True(s != null && s.IsFloor && s.Y == 1040, "dropped on the taskbar: the floor nearest");
            s = World.DropTarget(5000, 500, floors, ledges, 12, out x);
            True(s != null && s.IsFloor, "dropped off every screen: the nearest floor");
            Eq(1920.0, x, "x clamped onto it");

            var moved = World.Ledges(new List<WinInfo> { Win(7, 150, 320, 800, 600) }, screens, 96, 40);
            double nx;
            var f = World.Follow(7, 100, 400, moved, out nx);
            True(f != null && f.Y == 320, "rides along when the window moves");
            Eq(450.0, nx, "shifted with the window");
            True(World.Follow(7, 100, 400, new List<Surface>(), out nx) == null, "window gone: back to the floor");
            var covered = World.Ledges(new List<WinInfo> { Win(9, 380, 200, 300, 300), Win(7, 100, 300, 800, 600) }, screens, 96, 40);
            True(World.Follow(7, 100, 400, covered, out nx) == null, "covered where it stands: back to the floor");
            True(World.Follow(8, 100, 400, moved, out nx) == null, "only its own window counts");

            int fx = 5000, fy = -50;
            True(World.ClampFloating(screens, 96, ref fx, ref fy), "floating: clamped");
            Eq(1920 - 48, fx, "kept whole on the right");
            Eq(96, fy, "head below the top");
            fx = 600; fy = 700;
            World.ClampFloating(screens, 96, ref fx, ref fy);
            True(fx == 600 && fy == 700, "a spot inside the work area is kept exactly");
        }

        static void Test_Focus_Modes()
        {
            True(Focus.Allows("off", "claude") && Focus.Allows("off", "ozo"), "off: everyone");
            True(Focus.Allows("ozo", "ozo") && !Focus.Allows("ozo", "claude"), "ozo: only Ozo");
            True(!Focus.Allows("all", "ozo") && !Focus.Allows("all", "sys"), "all: nobody");
        }

        // ---------- start with Windows ----------

        static void Test_Autostart_NeverDuplicates()
        {
            const string exe = @"C:\Users\someone\AppData\Local\Programs\MissionControlCompanion\MissionControlCompanion.exe";
            var none = new List<KeyValuePair<string, string>>();
            var run = new Dictionary<string, string> { { "OneDrive", "\"C:\\Program Files\\OneDrive\\OneDrive.exe\" /background" } };
            var p = Autostart.Plan(run, none, exe, true);
            Eq("\"" + exe + "\"", p.Write, "nothing yet: our value is written, quoted");
            True(p.WillStart && !p.RemoveOurs && p.Others.Count == 0, "and it will start");
            run[Autostart.ValueName] = "\"" + exe + "\"";
            p = Autostart.Plan(run, none, exe, true);
            True(p.Write == null && p.WillStart, "already ours: nothing written twice");
            run[Autostart.ValueName] = "\"D:\\old\\MissionControlCompanion.exe\"";
            p = Autostart.Plan(run, none, exe, true);
            Eq("\"" + exe + "\"", p.Write, "ours points elsewhere: rewritten in place (same value name)");
            run.Remove(Autostart.ValueName);
            run["Companion (old)"] = "D:\\tools\\MissionControlCompanion.exe --demo";
            p = Autostart.Plan(run, none, exe, true);
            True(p.Write == null && p.WillStart && p.Others.Count == 1, "another Run value starts it: nothing added");
            run.Remove("Companion (old)");
            var lnk = new List<KeyValuePair<string, string>> { new KeyValuePair<string, string>("Companion.lnk", "\"" + exe + "\"") };
            p = Autostart.Plan(run, lnk, exe, true);
            True(p.Write == null && p.Others.Count == 1, "a Startup-folder shortcut starts it: nothing added");
            run[Autostart.ValueName] = "\"" + exe + "\"";
            p = Autostart.Plan(run, lnk, exe, true);
            True(p.RemoveOurs && p.Write == null, "both ours and a shortcut: ours removed, so it starts once");
            p = Autostart.Plan(run, none, exe, false);
            True(p.RemoveOurs && !p.WillStart, "switched off: ours removed");
            p = Autostart.Plan(run, lnk, exe, false);
            True(p.RemoveOurs && p.WillStart && p.Note != null, "switched off but a shortcut remains: says so");
            Eq(@"C:\a b\MissionControlCompanion.exe", Autostart.ProgramOf("\"C:\\a b\\MissionControlCompanion.exe\" --x"), "quoted command");
            Eq(@"C:\tools\MissionControlCompanion.exe", Autostart.ProgramOf("C:\\tools\\MissionControlCompanion.exe --demo"), "unquoted command");
            True(!Autostart.StartsCompanion("notepad.exe") && !Autostart.StartsCompanion("") && !Autostart.StartsCompanion("\"unterminated"), "other programs and junk are not ours");
            True(Autostart.IsOn(new Dictionary<string, string>(), lnk) && !Autostart.IsOn(new Dictionary<string, string>(), none), "IsOn");
        }

        // ---------- character registry (v0.3 atlases) ----------

        /// <summary>FIXTURE: a made-up atlas in the office's v0.3 format. Not real art.</summary>
        const string FixtureAtlas = @"{
  ""frames"": {
    ""i0"": { ""frame"": { ""x"": 0, ""y"": 0, ""w"": 64, ""h"": 64 }, ""anchor"": { ""x"": 32, ""y"": 60 } },
    ""i1"": { ""frame"": { ""x"": 64, ""y"": 0, ""w"": 64, ""h"": 64 } },
    ""e0"": { ""frame"": { ""x"": 0, ""y"": 64, ""w"": 64, ""h"": 64 } },
    ""e1"": { ""frame"": { ""x"": 64, ""y"": 64, ""w"": 64, ""h"": 64 } },
    ""w0"": { ""frame"": { ""x"": 0, ""y"": 128, ""w"": 64, ""h"": 64 } },
    ""w1"": { ""frame"": { ""x"": 64, ""y"": 128, ""w"": 64, ""h"": 64 } },
    ""s0"": { ""frame"": { ""x"": 128, ""y"": 0, ""w"": 64, ""h"": 64 } }
  },
  ""animations"": { ""idle_front"": [""i0"", ""i1""], ""walk_SE"": [""e0"", ""e1""], ""walk_SW"": [""w0"", ""w1""], ""stand_SE"": [""s0""], ""stand_SW"": [""s0""] },
  ""durationsMs"": { ""walk_SE"": [100, 120], ""idle_front"": 250 },
  ""meta"": { ""image"": ""atlas.png"", ""size"": { ""w"": 192, ""h"": 192 } }
}";

        static void Test_Registry_V03AtlasAppearsOncePresent()
        {
            string v01 = File.ReadAllText(Path.Combine(repoRoot, "public", "characters", "v0.1", "manifest.json"));
            string v02 = File.ReadAllText(Path.Combine(repoRoot, "docs", "art", "animation-handover-v0.2", "pack", "manifest.json"));
            var before = ManifestReader.Parse(v01, v02, id => null);
            True(!before["gemini"].HasWalk && before["gemini"].ArtNote.StartsWith("Not yet animated"), "no atlas yet: Gemini stands, labelled");
            var arts = ManifestReader.Parse(v01, v02, id => id == "gemini" ? FixtureAtlas : null);
            var g = arts["gemini"];
            True(g.HasWalk && !g.MirrorLeft, "atlas present: Gemini walks with its own SE and SW clips");
            Eq("v0.3 atlas", g.Source, "source");
            Eq("v0.3/gemini/atlas.png", g.WalkRight.Sheet, "sheet inside the character's own folder");
            Eq(2, g.WalkRight.Cells.Length, "cells from the frames");
            Eq(128, g.WalkLeft.Cells[0].Y, "walk_SW uses its own cells");
            Eq(100, g.WalkRight.DurationMs[0], "per-frame times from durationsMs");
            Eq(120, g.WalkRight.DurationMs[1], "second frame time");
            Eq(110, g.WalkLeft.DurationMs[0], "default walk time when none is given");
            Eq(250, g.Idle.DurationMs[1], "a single number applies to every frame");
            True(g.StandRight != null && g.StandRight.Frames == 1 && !g.StandRight.Loop, "stand clips");
            True(!g.ArtNote.StartsWith("Not yet animated"), "no longer labelled as not animated");
            True(arts["claude"].Source == "v0.2 pack" && !arts["grok"].HasWalk, "others unchanged");

            var outside = FixtureAtlas.Replace("\"x\": 128, \"y\": 0, \"w\": 64", "\"x\": 160, \"y\": 0, \"w\": 64");
            var a1 = ManifestReader.Parse(v01, v02, id => id == "gemini" ? outside : null)["gemini"];
            True(a1.WalkRight != null && a1.StandRight == null, "a cell outside the image drops that clip only");
            var escape = FixtureAtlas.Replace("\"atlas.png\"", "\"../../evil.png\"");
            True(!ManifestReader.Parse(v01, v02, id => id == "gemini" ? escape : null)["gemini"].HasWalk, "an image path that leaves the folder is refused");
            True(!ManifestReader.Parse(v01, v02, id => id == "gemini" ? "{not json" : null)["gemini"].HasWalk, "a malformed atlas is ignored whole");
            var oneWalk = FixtureAtlas.Replace("\"walk_SW\": [\"w0\", \"w1\"], ", "");
            True(!ManifestReader.Parse(v01, v02, id => id == "gemini" ? oneWalk : null)["gemini"].HasWalk, "only one direction: still stands (never a half walk)");
        }

        // ---------- click panel ----------

        static void Test_Panel_ModelFromFixedPhrases()
        {
            var cfg = CompanionConfig.Defaults();
            var st = new CharacterStatus { Id = "claude", Presence = Presence.Live, State = "build", Running = 1, Queued = 2 };
            var feed = Live(1, st);
            var b = StateMapping.For("claude", feed, cfg, true, false);
            var m = PanelModel.For("claude", "Claude", "Builder", b, feed, "art note", "https://mission.example");
            Eq("Claude — Builder", m.Title, "title");
            Eq("1 running · 0 waiting for approval · 2 queued", m.Progress, "genuine counts");
            Eq("https://mission.example/assistant", m.LinkUrl, "link to Ozo");
            Eq("Open in Ozo", m.LinkText, "link text");
            var oz = PanelModel.For("ozo", "Ozo", "", StateMapping.For("ozo", feed, cfg, true, false), feed, null, "https://mission.example");
            Eq("https://mission.example/assistant", oz.LinkUrl, "Ozo links to his page");
            Eq("https://mission.example/approvals", oz.Link2Url, "and, with approvals waiting, to approvals");
            Eq("Open Ozo", oz.LinkText, "Open Ozo");
            Eq("Ozo", oz.Title, "no dash without a role");
            True(PanelModel.For("claude", "Claude", "", b, feed, null, "http://evil.example").LinkUrl == null, "no link for an address the companion refuses");
            var demo = PanelModel.For("claude", "Claude", "", StateMapping.For("claude", FeedState.Demo(null), cfg, true, false), FeedState.Demo(null), null, "");
            True(demo.Progress == null && demo.LinkUrl == null, "demo: no progress, no link");
        }
    }
}
