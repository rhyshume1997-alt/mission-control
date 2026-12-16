using System;
using System.Collections.Generic;
using System.Globalization;

namespace MissionControlCompanion.Core
{
    /// <summary>One labelled line in a click panel. Plain text only; Mono is for a worker's output.</summary>
    public sealed class PanelRow
    {
        public string Label, Value;
        public bool Mono;
        public PanelRow(string label, string value, bool mono = false) { Label = label; Value = value; Mono = mono; }
    }

    /// <summary>
    /// What the click panel shows for one character. The phrases are the companion's own. The only server text in it is the
    /// real task's title, project, latest worker line and recent output, which were cleaned and capped when the report was
    /// read (see WorkItem); the panel shows them as plain text and nothing here is logged or saved.
    /// </summary>
    public sealed class PanelModel
    {
        public string WorldUrl, AskUrl, AskText;
        public string Title, Mode, Headline, Detail, Progress, ArtNote, LinkText, LinkUrl, Link2Text, Link2Url;
        public List<PanelRow> Rows = new List<PanelRow>();
        /// <summary>
        /// Prompting, history, continuing a conversation and task controls need an interactive credential. The read-only
        /// token can never submit, cancel, approve or run anything. Empty unless there is something to add.
        /// </summary>
        public string InteractiveNote;
        public const string InteractiveAvailable = "Ozo chat and approvals are available with your interactive credential.";
        public const string NoUpdate = "Mission Control has no update from it yet.";
        public const string NoOutput = "Mission Control has no output from it yet.";
        public const string NoDetails = "Mission Control has not sent this task's details.";

        public static PanelModel For(string id, string name, string role, Behaviour b, FeedState feed, string artNote, string configuredUrl,
            Appearance appear = null, long nowMs = 0, CompanionConfig cfg = null)
        {
            var p = new PanelModel();
            p.Title = name + (string.IsNullOrEmpty(role) ? "" : " — " + role);
            p.Mode = StateMapping.ModeLine(feed, null);
            if (feed.Mode == FeedMode.Live && feed.ReceivedUtc != null)
                p.Mode += ", updated " + feed.ReceivedUtc.Value.ToLocalTime().ToString("HH:mm:ss", CultureInfo.InvariantCulture);
            p.Headline = b.Headline;
            p.Detail = b.Detail;
            bool live = feed.Mode == FeedMode.Live && feed.Snapshot != null;
            var st = live ? feed.Snapshot.Find(id) : null;
            if (st != null && (st.Running > 0 || st.Waiting > 0 || st.Queued > 0))
                p.Progress = string.Format(CultureInfo.InvariantCulture, "{0} running · {1} waiting for approval · {2} queued", st.Running, st.Waiting, st.Queued);
            if (id == "ozo") AddOzoRows(p, live ? feed.Snapshot : null);
            else if (id == "sys") AddSysRows(p, live ? feed.Snapshot : null);
            else AddWorkRows(p, id, live ? feed.Snapshot : null, appear, nowMs, cfg);
            p.ArtNote = artNote;
            p.LinkText = id == "ozo" ? "Open Ozo" : id == "sys" ? "Open security in Mission Control" : "Open in Ozo";
            var address = McAddress.Parse(configuredUrl);
            if (address != null)
            {
                if (live && Array.IndexOf(Cast.Ids, id) >= 0)
                {
                    p.WorldUrl = new UriBuilder(address.Endpoint("/universe")) { Query = "renderer=real&focus=agent%3A" + id }.Uri.AbsoluteUri;
                    if (id == "claude" || id == "qwen" || id == "meta")
                    {
                        p.AskUrl = new UriBuilder(address.Endpoint("/")) { Query = "home=classic&ask=" + id }.Uri.AbsoluteUri;
                        p.AskText = id == "claude" ? "Draft a question for Claude Code" : id == "meta" ? "Ask Llama locally" : "Ask Qwen locally";
                    }
                }
                p.LinkUrl = Endpoint(address, b.LinkPath ?? "/assistant");
                if (id == "ozo" && live && feed.Snapshot.ApprovalsPending > 0) { p.Link2Text = "Open approvals"; p.Link2Url = Endpoint(address, "/approvals"); }
            }
            return p;
        }

        static string Endpoint(McAddress address, string path)
        {
            try { return address.Endpoint(path).AbsoluteUri; }
            catch (ArgumentException) { return address.Endpoint("/assistant").AbsoluteUri; }
        }

        static void AddOzoRows(PanelModel p, FeedSnapshot snap)
        {
            if (snap == null) { p.Rows.Add(new PanelRow("State", "Not connected to Mission Control, so there is nothing to report.")); return; }
            p.Rows.Add(new PanelRow("Waiting for you", snap.ApprovalsPending == 0 ? "Nothing." : Plural(snap.ApprovalsPending, "approval") + "."));
        }

        static void AddSysRows(PanelModel p, FeedSnapshot snap)
        {
            if (snap == null || snap.Sys == null) return;
            p.Rows.Add(new PanelRow("Open incidents", snap.Sys.OpenIncidents.ToString(CultureInfo.InvariantCulture)));
            if (snap.Sys.HighestSeverity != null) p.Rows.Add(new PanelRow("Most serious", snap.Sys.HighestSeverity));
            p.Rows.Add(new PanelRow("Confirmed threat", snap.Sys.ConfirmedThreat ? "Yes." : "No."));
        }

        static void AddWorkRows(PanelModel p, string id, FeedSnapshot snap, Appearance appear, long nowMs, CompanionConfig cfg)
        {
            if (snap == null) return;
            var w = snap.WorkFor(id);
            bool lingering = false;
            if (w == null && appear != null && cfg != null && appear.Lingering(id, nowMs, cfg))
            {
                w = appear.LastWork(id);
                lingering = true;
                p.Rows.Add(new PanelRow("Status", "Finished. It stays here for a little longer."));
                if (w == null) { p.Rows.Add(new PanelRow("Last task", NoDetails)); return; }
            }
            if (w == null)
            {
                if (Appearance.IsActive(snap, id)) p.Rows.Add(new PanelRow("Task", NoDetails));
                return;
            }
            p.Rows.Add(new PanelRow(lingering ? "Last project" : "Project", w.Project ?? "None recorded."));
            p.Rows.Add(new PanelRow(lingering ? "Last task" : "Task", w.Title));
            if (!lingering)
            {
                p.Rows.Add(new PanelRow("Status", w.State == "running" ? "Working on it now." : w.State == "waiting_for_owner" ? "Waiting for your approval." : "Queued, not started."));
                p.Rows.Add(new PanelRow("Waiting for you", w.WaitingForOwner ? "Yes." : "No."));
            }
            p.Rows.Add(new PanelRow(lingering ? "Last update received" : "Latest update", w.UpdateText == null ? NoUpdate : w.UpdateText + At(w.UpdateAt)));
            p.Rows.Add(new PanelRow(lingering ? "Last output received" : "Recent output", w.Output ?? NoOutput, w.Output != null));
        }

        static string At(long unixMs)
        {
            if (unixMs <= 0) return "";
            try { return " (" + new DateTime(1970, 1, 1, 0, 0, 0, DateTimeKind.Utc).AddMilliseconds(unixMs).ToLocalTime().ToString("HH:mm:ss", CultureInfo.InvariantCulture) + ")"; }
            catch (ArgumentOutOfRangeException) { return ""; }
        }

        static string Plural(int n, string word) { return n + " " + word + (n == 1 ? "" : "s"); }

        /// <summary>Every visible string, for tests that check nothing untrusted can appear.</summary>
        public IEnumerable<string> AllText()
        {
            var all = new List<string> { Title, Mode, Headline, Detail, Progress, ArtNote, LinkText, LinkUrl, Link2Text, Link2Url, InteractiveNote };
            foreach (var r in Rows) { all.Add(r.Label); all.Add(r.Value); }
            return all;
        }
    }
}
