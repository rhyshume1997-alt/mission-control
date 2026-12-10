using System;
using System.Collections.Generic;

namespace MissionControlCompanion.Core
{
    /// <summary>
    /// Who is on the desktop. Ozo is always there. Every other character appears only while Mission Control says its real
    /// worker is active (a running task, or one waiting for the owner; for Sys, an open incident), and nobody but Ozo
    /// appears without a current live report: demo, refused and lost-contact feeds put nobody else on the desktop.
    /// When the work ends the character disappears, goes back to the office, or lingers for a while, by the "finished"
    /// setting. Pure logic: the clock is passed in.
    /// </summary>
    public sealed class Appearance
    {
        sealed class Entry
        {
            public bool Active;
            /// <summary>When the work last ended (ms on the caller's clock), or -1 while active or never seen.</summary>
            public long FinishedAt = -1;
            /// <summary>The last real task seen, so a lingering character's panel can say what it last did.</summary>
            public WorkItem Last;
            public bool SawWork;
        }

        readonly Dictionary<string, Entry> entries = new Dictionary<string, Entry>();

        static readonly HashSet<string> WorkStates = new HashSet<string>(StringComparer.Ordinal) { "type", "build", "research", "read", "draw", "review", "think", "task", "wait" };

        /// <summary>True while Mission Control reports real activity for a character other than Ozo.</summary>
        public static bool IsActive(FeedSnapshot snap, string id)
        {
            if (snap == null || id == "ozo") return false;
            if (id == "sys") return snap.Sys != null && snap.Sys.OpenIncidents > 0;
            var st = snap.Find(id);
            if (st != null && st.Presence == Presence.Live && st.State != null && WorkStates.Contains(st.State)) return true;
            var w = snap.WorkFor(id);
            return w != null && (w.State == "running" || w.State == "waiting_for_owner");
        }

        /// <summary>Feed one report. Anything but a live one clears everyone: there is nothing true to show.</summary>
        public void Update(FeedState feed, long nowMs)
        {
            if (feed == null || feed.Mode != FeedMode.Live || feed.Snapshot == null) { entries.Clear(); return; }
            foreach (var id in Cast.Ids)
            {
                if (id == "ozo") continue;
                Entry e;
                if (!entries.TryGetValue(id, out e)) { e = new Entry(); entries[id] = e; }
                if (IsActive(feed.Snapshot, id))
                {
                    var w = feed.Snapshot.WorkFor(id);
                    if (w != null) e.Last = w;
                    e.Active = true; e.SawWork = true; e.FinishedAt = -1;
                }
                else if (e.Active) { e.Active = false; e.FinishedAt = nowMs; }
            }
        }

        public void Clear() { entries.Clear(); }

        /// <summary>Is the character on the desktop now (Ozo: always, subject to the other rules the caller applies)?</summary>
        public bool Present(string id, long nowMs, CompanionConfig cfg)
        {
            if (id == "ozo") return true;
            Entry e;
            if (!entries.TryGetValue(id, out e)) return false;
            if (e.Active) return true;
            return e.SawWork && e.FinishedAt >= 0 && cfg.Finished == "linger" && nowMs - e.FinishedAt < cfg.LingerSeconds * 1000L;
        }

        /// <summary>True while a character is still on the desktop only because it finished and the setting says to linger.</summary>
        public bool Lingering(string id, long nowMs, CompanionConfig cfg)
        {
            Entry e;
            return id != "ozo" && entries.TryGetValue(id, out e) && !e.Active && Present(id, nowMs, cfg);
        }

        /// <summary>Whole seconds since the work ended, or -1.</summary>
        public int SecondsSinceFinished(string id, long nowMs)
        {
            Entry e;
            return entries.TryGetValue(id, out e) && !e.Active && e.FinishedAt >= 0 ? (int)Math.Max(0, (nowMs - e.FinishedAt) / 1000) : -1;
        }

        /// <summary>The last real task seen for the character, if any.</summary>
        public WorkItem LastWork(string id)
        {
            Entry e;
            return entries.TryGetValue(id, out e) ? e.Last : null;
        }
    }
}
