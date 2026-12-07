using System;

namespace MissionControlCompanion.Core
{
    public enum Activity { Idle, Working, Waiting, Sleeping, Absent }

    /// <summary>Small marker drawn above a character's head. None draws nothing.</summary>
    public enum Badge { None, Work, Wait, Sleep, Done, Failed }

    /// <summary>What the desktop shows for one character.</summary>
    public sealed class Behaviour
    {
        public bool Shown;
        public Activity Activity;
        /// <summary>May wander along the taskbar. Only ever while idle; never drawn as work.</summary>
        public bool MayStroll;
        /// <summary>Draw a still, faded, as the office does for characters that are not connected.</summary>
        public bool Dimmed;
        /// <summary>Hold one frame (no idle loop): sleeping, not connected, or reduced motion.</summary>
        public bool Still;
        public Badge Badge;
        /// <summary>The panel's main line: a fixed phrase for the real activity, or why there is none. Never server text.</summary>
        public string Headline;
        public string Detail;
        /// <summary>Where the panel's link goes inside Mission Control.</summary>
        public string LinkPath;
    }

    /// <summary>
    /// Pure mapping from Mission Control's computed statuses to what the desktop draws. Same honesty rules as the office:
    /// a character works only while Mission Control says a real task is live, idle strolling is never shown as work, and
    /// with no live feed nobody works.
    /// </summary>
    public static class StateMapping
    {
        public const string DemoLabel = "Demo — not connected";

        /// <summary>Office states that mean real work. Anything else Mission Control sends while live is never shown as work.</summary>
        static readonly System.Collections.Generic.HashSet<string> WorkStates = new System.Collections.Generic.HashSet<string>(StringComparer.Ordinal)
        {
            "type", "build", "research", "read", "draw", "review", "think", "task",
        };

        public static Behaviour For(string id, FeedState feed, CompanionConfig cfg, bool hasWalkFrames, bool reducedMotion)
        {
            var b = new Behaviour();
            b.LinkPath = "/office";
            bool canMove = !reducedMotion && (hasWalkFrames || cfg.StillsMayGlide);
            if (!cfg.Visible(id)) { b.Shown = false; b.Headline = "Hidden in settings."; return b; }

            if (id == "ozo")
            {
                // Ozo appears only to say that approvals are waiting. With no live feed there is nothing true to say.
                b.LinkPath = "/approvals";
                int pending = feed.Mode == FeedMode.Live && feed.Snapshot != null ? feed.Snapshot.ApprovalsPending : 0;
                b.Shown = pending > 0;
                b.Activity = Activity.Waiting;
                b.Badge = Badge.Wait;
                b.Still = reducedMotion;
                b.Headline = pending == 1 ? "1 approval is waiting for you." : pending + " approvals are waiting for you.";
                b.Detail = "Open Mission Control to review them. The companion cannot approve anything.";
                return b;
            }

            b.Shown = true;
            b.Still = reducedMotion;
            switch (feed.Mode)
            {
                case FeedMode.Demo:
                    b.Activity = Activity.Idle;
                    b.MayStroll = canMove;
                    b.Headline = DemoLabel;
                    b.Detail = (feed.Why ?? "No Mission Control token is stored yet.") + " Idling only: nothing here is real activity.";
                    return b;
                case FeedMode.Refused:
                    b.Activity = Activity.Idle;
                    b.MayStroll = canMove;
                    b.Headline = "Not connected";
                    b.Detail = (feed.Why ?? "Mission Control refused the request.") + " Idling only.";
                    return b;
                case FeedMode.Stale:
                    b.Activity = Activity.Idle;
                    b.MayStroll = canMove;
                    b.Headline = "Lost contact with Mission Control";
                    b.Detail = (feed.Why ?? "No recent update.") + " The last report no longer drives anyone.";
                    return b;
            }

            var st = feed.Snapshot == null ? null : feed.Snapshot.Find(id);
            if (st == null)
            {
                b.Activity = Activity.Idle;
                b.MayStroll = false;
                b.Headline = "No report for this character.";
                return b;
            }

            b.Headline = Phrase(st);
            b.Detail = CountsLine(st);
            switch (st.Presence)
            {
                case Presence.Live:
                    if (st.State == "wait") { b.Activity = Activity.Waiting; b.Badge = Badge.Wait; }
                    else if (st.State != null && WorkStates.Contains(st.State)) { b.Activity = Activity.Working; b.Badge = Badge.Work; }
                    else
                    {
                        b.Activity = Activity.Idle;
                        b.Detail = "Mission Control reported an activity this companion does not recognise, so it is shown as idle.";
                    }
                    // Working characters stay at their spot (no work frames exist; the badge carries the meaning).
                    b.MayStroll = false;
                    break;
                case Presence.Available:
                    if (st.State == "wait") { b.Activity = Activity.Waiting; b.Badge = Badge.Wait; b.MayStroll = false; }
                    else { b.Activity = Activity.Idle; b.MayStroll = canMove; }
                    break;
                case Presence.Disconnected:
                    b.Activity = Activity.Sleeping;
                    b.Badge = Badge.Sleep;
                    b.Still = true;
                    break;
                default:
                    if (cfg.HideNotConnected) { b.Shown = false; }
                    b.Activity = Activity.Absent;
                    b.Dimmed = true;
                    b.Still = true;
                    break;
            }
            if (b.Activity == Activity.Idle || b.Activity == Activity.Working)
            {
                if (st.OneShotState == "celebrate") b.Badge = Badge.Done;
                else if (st.OneShotState == "frustrated") b.Badge = Badge.Failed;
                if (b.Badge == Badge.Done || b.Badge == Badge.Failed)
                    b.Detail = (b.Badge == Badge.Done ? "Finished a task." : "A task did not finish.") + (b.Detail == null ? "" : " " + b.Detail);
            }
            return b;
        }

        static string Plural(int n, string word) { return n + " " + word + (n == 1 ? "" : "s"); }

        /// <summary>A fixed phrase for a status, chosen from closed lists (as Mission Control's companion view does).</summary>
        public static string Phrase(CharacterStatus s)
        {
            switch (s.Presence)
            {
                case Presence.NotConnected: return "Not connected to Mission Control.";
                case Presence.Disconnected: return "Offline or paused.";
                case Presence.Available: return s.State == "wait" && s.Queued > 0 ? Plural(s.Queued, "task") + " queued." : "Ready.";
            }
            switch (s.State)
            {
                case "think": return "Answering a question.";
                case "review": return "Reviewing work.";
                case "wait": return s.Place == "approvals" ? "Waiting for your approval." : s.Place == "collab" ? "Waiting for an independent review." : "Waiting.";
                case "research": return "Working on a research task.";
                case "build": return "Working on a coding task.";
                case "type": case "read": case "draw": case "task": return "Working on a task.";
                default: return "Activity not recognised; shown as idle.";
            }
        }

        /// <summary>One line per character for the diagnostic report: enum values and fixed phrases only.</summary>
        public static string ReportLine(string id, Behaviour b, double x, bool walking)
        {
            return string.Format(System.Globalization.CultureInfo.InvariantCulture, "  {0}: shown={1} activity={2} badge={3} stroll={4} x={5:0} walking={6} headline=\"{7}\"",
                id, b.Shown, b.Activity, b.Badge, b.MayStroll, x, walking, b.Headline);
        }

        static string CountsLine(CharacterStatus s)
        {
            if (s.Running == 0 && s.Waiting == 0 && s.Queued == 0) return null;
            return string.Format("{0} running, {1} waiting for approval, {2} queued.", s.Running, s.Waiting, s.Queued);
        }

        /// <summary>One line for the tray tooltip and menu header.</summary>
        public static string ModeLine(FeedState feed, string pauseText)
        {
            string mode;
            switch (feed.Mode)
            {
                case FeedMode.Live: mode = "Live from Mission Control"; break;
                case FeedMode.Stale: mode = "Lost contact with Mission Control"; break;
                case FeedMode.Refused: mode = "Not connected (refused)"; break;
                default: mode = DemoLabel; break;
            }
            return string.IsNullOrEmpty(pauseText) ? mode : mode + " · " + pauseText;
        }
    }
}
