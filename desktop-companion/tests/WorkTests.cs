using System;
using System.Linq;
using MissionControlCompanion.Core;

namespace MissionControlCompanion.Tests
{
    /// <summary>The click panel's real task, who appears and for how long. Every report here is a FIXTURE in the shape of the host's reply.</summary>
    static partial class Program
    {
        const string WorkFeed = "{\"at\":1000,\"approvalsPending\":0,\"statuses\":[" +
            "{\"id\":\"claude\",\"presence\":\"live\",\"state\":\"build\",\"place\":\"station\",\"oneShot\":null,\"counts\":{\"running\":1,\"waiting\":0,\"queued\":0}}," +
            "{\"id\":\"gemini\",\"presence\":\"available\",\"state\":\"idle\",\"place\":\"station\",\"oneShot\":null,\"counts\":{\"running\":0,\"waiting\":0,\"queued\":0}}]," +
            "\"work\":[{\"character\":\"claude\",\"state\":\"running\",\"title\":\"Check\\u202e stock\\u0007 helpers\",\"project\":\"exec-test\",\"startedAt\":900,\"update\":{\"at\":950,\"text\":\"Reading src/stock.js\"},\"output\":\"line one\\nline two\",\"waitingForOwner\":false}," +
            "{\"character\":\"ozo\",\"state\":\"running\",\"title\":\"ignored\"},{\"character\":\"grok\",\"state\":\"bogus\",\"title\":\"ignored\"}]," +
            "\"sys\":{\"openIncidents\":2,\"highestSeverity\":\"high\",\"confirmedThreat\":false}}";

        static FeedState LiveFrom(FeedSnapshot snap)
        {
            var f = new FeedState(); f.Mode = FeedMode.Live; f.Snapshot = snap; f.ReceivedUtc = DateTime.UtcNow; return f;
        }

        static void Test_Work_ParsedCleanedAndBounded()
        {
            var snap = FeedParser.Parse(WorkFeed);
            Eq(1, snap.Work.Count, "only a known, non-Ozo character with a known state");
            var w = snap.WorkFor("claude");
            Eq("Check stock helpers", w.Title, "direction override and control characters removed");
            Eq("exec-test", w.Project, "project");
            Eq("Reading src/stock.js", w.UpdateText, "update");
            Eq("line one\nline two", w.Output, "output keeps line breaks");
            True(!w.WaitingForOwner, "not waiting");
            Eq(2, snap.Sys.OpenIncidents, "sys count");
            Eq("high", snap.Sys.HighestSeverity, "sys severity");
            var big = FeedParser.Parse("{\"at\":1,\"approvalsPending\":0,\"statuses\":[],\"work\":[{\"character\":\"claude\",\"state\":\"running\",\"title\":\"" + new string('a', 500) + "\",\"output\":\"" + new string('b', 5000) + "\"}]}");
            True(big.Work[0].Title.Length <= FeedParser.TitleMax + 1, "title capped");
            True(big.Work[0].Output.Length <= FeedParser.OutputMax + 1, "output capped");
            Eq(null, big.Work[0].UpdateText, "no update is invented");
            var none = FeedParser.Parse("{\"at\":1,\"approvalsPending\":0,\"statuses\":[]}");
            Eq(0, none.Work.Count, "an older host sends no work");
            True(none.Sys == null, "and no sys");
            var alm = FeedParser.Parse("{\"at\":1,\"approvalsPending\":0,\"statuses\":[],\"work\":[{\"character\":\"claude\",\"state\":\"running\",\"title\":\"Check\\u061c stock\",\"output\":\"a\\u061cb\"}]}");
            Eq("Check stock", alm.Work[0].Title, "the Arabic letter mark (U+061C) is removed from titles");
            Eq("ab", alm.Work[0].Output, "and from output");
        }

        static void Test_Appearance_OnlyWhileActiveThenLingers()
        {
            var cfg = CompanionConfig.Defaults();
            cfg.Finished = "linger"; // the owner chose to let finished characters stay for a while
            var a = new Appearance();
            True(a.Present("ozo", 0, cfg), "Ozo is always present");
            True(!a.Present("claude", 0, cfg), "nobody else before a report");
            a.Update(LiveFrom(FeedParser.Parse(WorkFeed)), 1000);
            True(a.Present("claude", 1000, cfg), "Claude appears while its job runs");
            True(!a.Present("gemini", 1000, cfg), "an available, idle character does not appear");
            True(a.Present("sys", 1000, cfg), "Sys appears for a genuine open incident");
            var idle = FeedParser.Parse("{\"at\":2,\"approvalsPending\":0,\"statuses\":[{\"id\":\"claude\",\"presence\":\"available\",\"state\":\"idle\",\"counts\":{}}]}");
            a.Update(LiveFrom(idle), 5000);
            True(a.Present("claude", 5000, cfg) && a.Lingering("claude", 5000, cfg), "lingers when the owner chose linger");
            True(a.Present("claude", 34999, cfg), "still there just under 30 s");
            True(!a.Present("claude", 35001, cfg), "gone after about 30 s");
            True(!a.Present("sys", 35001, cfg), "Sys goes when the incident closes and the linger ends");
            Eq("exec-test", a.LastWork("claude").Project, "the last real task is remembered for the panel");
            cfg.Finished = "disappear";
            a.Update(LiveFrom(FeedParser.Parse(WorkFeed)), 40000);
            a.Update(LiveFrom(idle), 41000);
            True(!a.Present("claude", 41000, cfg), "disappear: gone at once");
            cfg.Finished = "office";
            a.Update(LiveFrom(FeedParser.Parse(WorkFeed)), 42000);
            a.Update(LiveFrom(idle), 43000);
            True(!a.Present("claude", 43000, cfg), "office: gone from the desktop at once");
            a.Update(LiveFrom(FeedParser.Parse(WorkFeed)), 44000);
            True(a.Present("claude", 44000, cfg), "back while active");
            a.Update(FeedState.Demo("x"), 45000);
            True(!a.Present("claude", 45000, cfg), "without a live report nobody but Ozo is shown, active or not");
            True(a.Present("ozo", 45000, cfg), "Ozo still is");
        }

        static void Test_Panel_ShowsTheRealTaskAndNeverInventsProgress()
        {
            var cfg = CompanionConfig.Defaults();
            var snap = FeedParser.Parse(WorkFeed);
            var feed = LiveFrom(snap);
            var b = StateMapping.For("claude", feed, cfg, true, false);
            var m = PanelModel.For("claude", "Claude", "Builder", b, feed, null, "http://127.0.0.1:8099");
            Eq(m.AskUrl, "http://127.0.0.1:8099/?home=classic&ask=claude", "station links and bounded live flight");
            Eq(Uri.UnescapeDataString(m.WorldUrl), "http://127.0.0.1:8099/universe?renderer=real&focus=agent:claude", "station links and bounded live flight");
            True(PanelModel.For("chatgpt", "", "", b, feed, null, "http://127.0.0.1:8099").AskUrl == null, "station links and bounded live flight");
            int lift = StationMotion.FlightLift(feed, "claude", true, false, false, 900, 96, 7);
            True(lift > 0 && lift <= 7, "station links and bounded live flight");
            Eq(StationMotion.FlightLift(feed, "claude", CompanionConfig.Defaults().WalkingEnabled, false, false, 900, 96, 7), 0, "off by default");
            Eq(StationMotion.FlightLift(feed, "claude", true, true, false, 900, 96, 7), 0, "paused");
            Eq(StationMotion.FlightLift(feed, "claude", true, false, true, 900, 96, 7), 0, "reduced motion");
            // One walking setting shared by desktop walking (#68) and station flight (#76): saved once, off by default, opt-in survives saving.
            string saved = CompanionConfig.Defaults().Serialize();
            Eq(System.Text.RegularExpressions.Regex.Matches(saved, "\"walkingEnabled\"").Count, 1, "one saved walkingEnabled property");
            True(!CompanionConfig.Parse(saved).WalkingEnabled, "walking off by default after a save");
            var optIn = CompanionConfig.Defaults(); optIn.WalkingEnabled = true;
            string optSaved = optIn.Serialize();
            Eq(System.Text.RegularExpressions.Regex.Matches(optSaved, "\"walkingEnabled\"").Count, 1, "one saved walkingEnabled property after opting in");
            True(CompanionConfig.Parse(optSaved).WalkingEnabled, "walking opt-in survives saving");
            Eq(StationMotion.FlightLift(feed, "claude", CompanionConfig.Parse(optSaved).WalkingEnabled, false, true, 900, 96, 7), 0, "reduced motion still wins after opting in");
            Eq(StationMotion.FlightLift(feed, "claude", CompanionConfig.Parse(optSaved).WalkingEnabled, true, false, 900, 96, 7), 0, "pause still wins after opting in");
            Eq(StationMotion.FlightLift(feed, "gemini", true, false, false, 900, 96, 7), 0, "station links and bounded live flight");
            string all = string.Join("|", m.Rows.Select(r => r.Label + "=" + r.Value));
            True(all.Contains("Project=exec-test"), "project");
            True(all.Contains("Task=Check stock helpers"), "task title");
            True(all.Contains("Status=Working on it now."), "status");
            True(all.Contains("Waiting for you=No."), "waiting flag");
            True(all.Contains("Latest update=Reading src/stock.js"), "latest update");
            True(all.Contains("line one\nline two"), "output");
            Eq("Open in Ozo", m.LinkText, "link text");
            Eq("http://127.0.0.1:8099/assistant", m.LinkUrl, "link to Ozo's page");
            // With no update or output from the server, the panel says so.
            var bare = FeedParser.Parse("{\"at\":1,\"approvalsPending\":0,\"statuses\":[{\"id\":\"claude\",\"presence\":\"live\",\"state\":\"build\",\"counts\":{\"running\":1}}],\"work\":[{\"character\":\"claude\",\"state\":\"waiting_for_owner\",\"title\":\"T\"}]}");
            var f2 = LiveFrom(bare);
            var m2 = PanelModel.For("claude", "Claude", "", StateMapping.For("claude", f2, cfg, true, false), f2, null, "http://127.0.0.1:8099");
            string all2 = string.Join("|", m2.Rows.Select(r => r.Label + "=" + r.Value));
            True(all2.Contains(PanelModel.NoUpdate) && all2.Contains(PanelModel.NoOutput), "no update and no output are said plainly");
            True(all2.Contains("Waiting for you=Yes."), "waiting for the owner");
            True(all2.Contains("Project=None recorded."), "no project recorded");
        }

        static void Test_Config_FinishedLingerAndClickable()
        {
            var d = CompanionConfig.Defaults();
            Eq("disappear", d.Finished, "by default a character goes as soon as its work stops");
            Eq(30, d.LingerSeconds, "about 30 s");
            True(d.AlwaysClickable, "clickable without Interact mode");
            var c = CompanionConfig.Parse("{\"finished\":\"office\",\"lingerSeconds\":1,\"alwaysClickable\":false}");
            Eq("office", c.Finished, "office");
            Eq(5, c.LingerSeconds, "clamped");
            True(!c.AlwaysClickable, "off");
            Eq("disappear", CompanionConfig.Parse("{\"finished\":\"nonsense\"}").Finished, "unknown falls back to the default");
            var again = CompanionConfig.Parse(c.Serialize());
            Eq("office", again.Finished, "round trip");
            // Older builds saved their default "linger" into every file; that was never the owner's choice.
            Eq("disappear", CompanionConfig.Parse("{\"finished\":\"linger\",\"lingerSeconds\":30}").Finished, "an old file's linger becomes the new default");
            Eq("office", CompanionConfig.Parse("{\"finished\":\"office\"}").Finished, "an old file's other choices are kept");
            var chosen = CompanionConfig.Defaults();
            chosen.Finished = "linger";
            var saved = chosen.Serialize();
            True(saved.Contains("\"settingsVersion\": " + CompanionConfig.SettingsVersion), "files are saved with the settings version");
            Eq("linger", CompanionConfig.Parse(saved).Finished, "linger chosen with this build is kept");
        }
    }
}
