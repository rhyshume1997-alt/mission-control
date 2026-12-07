using System;
using System.Collections.Generic;
using System.Globalization;

namespace MissionControlCompanion.Core
{
    /// <summary>
    /// What the click panel shows for one character, built only from closed-list phrases, numbers and our own settings.
    /// Nothing in it is server text, so it can be shown, and if needed logged, safely.
    /// </summary>
    public sealed class PanelModel
    {
        public string Title, Mode, Headline, Detail, Progress, ArtNote, LinkText, LinkUrl;
        /// <summary>
        /// Prompting, history, continuing a conversation, live inspection and task controls need an interactive credential
        /// that does not exist yet. Until it does, the panel says so and those actions open Mission Control instead. The
        /// read-only token can never submit, cancel, approve or run anything.
        /// </summary>
        public string InteractiveNote = NeedsInteractiveAccess;
        public const string InteractiveAvailable = "Ozo chat and approvals are available with your interactive credential.";
        public const string NeedsInteractiveAccess = "Asking, history and task controls need interactive access, which this companion does not have yet. Use Open in Mission Control for those.";

        public static PanelModel For(string id, string name, string role, Behaviour b, FeedState feed, string artNote, string configuredUrl)
        {
            var p = new PanelModel();
            p.Title = name + (string.IsNullOrEmpty(role) ? "" : " — " + role);
            p.Mode = StateMapping.ModeLine(feed, null);
            if (feed.Mode == FeedMode.Live && feed.ReceivedUtc != null)
                p.Mode += ", updated " + feed.ReceivedUtc.Value.ToLocalTime().ToString("HH:mm:ss", CultureInfo.InvariantCulture);
            p.Headline = b.Headline;
            p.Detail = b.Detail;
            var st = feed.Mode == FeedMode.Live && feed.Snapshot != null ? feed.Snapshot.Find(id) : null;
            if (st != null && (st.Running > 0 || st.Waiting > 0 || st.Queued > 0))
                p.Progress = string.Format(CultureInfo.InvariantCulture, "{0} running · {1} waiting for approval · {2} queued", st.Running, st.Waiting, st.Queued);
            p.ArtNote = artNote;
            p.LinkText = id == "ozo" ? "Open approvals in Mission Control" : "Open in Mission Control";
            var address = McAddress.Parse(configuredUrl);
            if (address != null)
            {
                try { p.LinkUrl = address.Endpoint(b.LinkPath ?? "/office").AbsoluteUri; }
                catch (ArgumentException) { p.LinkUrl = address.Endpoint("/office").AbsoluteUri; }
            }
            return p;
        }

        /// <summary>Every visible string, for tests that check nothing untrusted can appear.</summary>
        public IEnumerable<string> AllText()
        {
            return new[] { Title, Mode, Headline, Detail, Progress, ArtNote, LinkText, LinkUrl, InteractiveNote };
        }
    }
}
