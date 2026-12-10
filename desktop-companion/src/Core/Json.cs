using System;
using System.Collections.Generic;
using System.Globalization;
using System.Text;
using System.Web.Script.Serialization;

namespace MissionControlCompanion.Core
{
    /// <summary>Small helpers over the .NET Framework's built-in JavaScriptSerializer (no downloads).</summary>
    public static class Json
    {
        public static object Parse(string text, int maxChars)
        {
            if (text == null) throw new FormatException("Empty response.");
            if (text.Length > maxChars) throw new FormatException("Response too large.");
            var s = new JavaScriptSerializer();
            s.MaxJsonLength = maxChars;
            s.RecursionLimit = 20;
            try { return s.DeserializeObject(text); }
            catch (ArgumentException e) { throw new FormatException("Not valid JSON: " + e.Message); }
            catch (InvalidOperationException e) { throw new FormatException("Not valid JSON: " + e.Message); }
        }

        public static Dictionary<string, object> Obj(object o) { return o as Dictionary<string, object>; }
        public static object[] Arr(object o) { return o as object[]; }

        public static object Get(Dictionary<string, object> d, string key)
        {
            object v;
            return d != null && d.TryGetValue(key, out v) ? v : null;
        }

        public static string Str(Dictionary<string, object> d, string key) { return Get(d, key) as string; }

        public static bool TryNumber(object v, out double n)
        {
            n = 0;
            if (v is int) { n = (int)v; return true; }
            if (v is long) { n = (long)v; return true; }
            if (v is decimal) { n = (double)(decimal)v; return true; }
            if (v is double) { n = (double)v; return true; }
            return false;
        }

        public static double Num(Dictionary<string, object> d, string key, double fallback)
        {
            double n;
            return TryNumber(Get(d, key), out n) ? n : fallback;
        }

        public static bool Bool(Dictionary<string, object> d, string key, bool fallback)
        {
            var v = Get(d, key);
            return v is bool ? (bool)v : fallback;
        }

        /// <summary>Text from the server shown in the panel: control characters removed, length capped.</summary>
        public static string Clean(string s, int max)
        {
            if (s == null) return null;
            var b = new StringBuilder(Math.Min(s.Length, max));
            foreach (var ch in s)
            {
                if (b.Length >= max) break;
                b.Append(char.IsControl(ch) ? ' ' : ch);
            }
            var t = b.ToString().Trim();
            return s.Length > max ? t + "…" : t;
        }

        /// <summary>
        /// Server text for the click panel, as plain text: control characters (newlines too unless keepLines), direction
        /// overrides, zero-width and other invisible format characters removed, runs of spaces collapsed, then capped.
        /// </summary>
        public static string Plain(string s, int max, bool keepLines)
        {
            if (s == null) return null;
            var b = new StringBuilder(Math.Min(s.Length, max + 8));
            bool space = false, truncated = false;
            for (int i = 0; i < s.Length; i++)
            {
                char ch = s[i];
                if (ch == '\r') { if (i + 1 < s.Length && s[i + 1] == '\n') continue; ch = '\n'; }
                if (ch == '\n' && keepLines)
                {
                    while (b.Length > 0 && b[b.Length - 1] == ' ') b.Length--;
                    if (b.Length > 0 && b[b.Length - 1] != '\n') b.Append('\n');
                    space = false;
                    continue;
                }
                if (char.IsControl(ch) || ch == '\t') ch = ' ';
                else if (IsInvisible(ch)) continue;
                if (ch == ' ' || char.IsWhiteSpace(ch)) { space = b.Length > 0 && b[b.Length - 1] != '\n'; continue; }
                if (space) { b.Append(' '); space = false; }
                if (b.Length >= max) { truncated = true; break; }
                b.Append(ch);
            }
            var t = b.ToString().Trim();
            return truncated ? t + "…" : t;
        }

        static bool IsInvisible(char ch)
        {
            return (ch >= '​' && ch <= '‏') || (ch >= '‪' && ch <= '‮') || (ch >= '⁠' && ch <= '⁯') || ch == '﻿' || ch == '­' || ch == '؜';
        }

        public static string Quote(string s)
        {
            var b = new StringBuilder("\"");
            foreach (var ch in s ?? "")
            {
                switch (ch)
                {
                    case '"': b.Append("\\\""); break;
                    case '\\': b.Append("\\\\"); break;
                    case '\n': b.Append("\\n"); break;
                    case '\r': b.Append("\\r"); break;
                    case '\t': b.Append("\\t"); break;
                    default:
                        if (ch < 0x20) b.Append("\\u").Append(((int)ch).ToString("x4", CultureInfo.InvariantCulture));
                        else b.Append(ch);
                        break;
                }
            }
            return b.Append('"').ToString();
        }
    }

    /// <summary>
    /// Parses the proposed companion feed. Shape (documented in README, "Server follow-up"):
    /// { "at": ms, "approvalsPending": n, "statuses": [ CharacterStatus from officeState() ] }.
    /// Anything malformed is rejected rather than guessed at; unknown characters are ignored.
    /// </summary>
    public static class FeedParser
    {
        public const int MaxChars = 256 * 1024;

        public static FeedSnapshot Parse(string text)
        {
            var root = Json.Obj(Json.Parse(text, MaxChars));
            if (root == null) throw new FormatException("Expected a JSON object.");
            var list = Json.Arr(Json.Get(root, "statuses"));
            if (list == null) throw new FormatException("Missing \"statuses\".");
            double approvals;
            if (!Json.TryNumber(Json.Get(root, "approvalsPending"), out approvals) || approvals < 0) throw new FormatException("Missing \"approvalsPending\".");
            var snap = new FeedSnapshot();
            snap.At = (long)Json.Num(root, "at", 0);
            snap.ApprovalsPending = (int)Math.Min(approvals, 9999);
            foreach (var item in list)
            {
                var o = Json.Obj(item);
                if (o == null) throw new FormatException("A status is not an object.");
                var id = Json.Str(o, "id");
                if (id == null || !Cast.IsKnown(id)) continue;
                var st = new CharacterStatus();
                st.Id = id;
                st.Presence = ParsePresence(Json.Str(o, "presence"));
                if (st.Presence == Presence.Unknown) throw new FormatException("Unknown presence for " + id + ".");
                // Closed lists only. "reason", "taskId" and any other text are deliberately not read.
                st.State = OneOf(Json.Str(o, "state"), KnownStates); // null when missing or unknown: never treated as work
                st.Place = OneOf(Json.Str(o, "place"), KnownPlaces);
                st.OneShotState = OneOf(Json.Str(Json.Obj(Json.Get(o, "oneShot")), "state"), KnownOneShots);
                var counts = Json.Obj(Json.Get(o, "counts"));
                st.Running = Count(Json.Num(counts, "running", 0));
                st.Waiting = Count(Json.Num(counts, "waiting", 0));
                st.Queued = Count(Json.Num(counts, "queued", 0));
                bool duplicate = false;
                foreach (var existing in snap.Statuses) if (existing.Id == id) duplicate = true;
                if (!duplicate) snap.Statuses.Add(st);
            }
            // The click panel's real task details. Optional (an older host has none); malformed items are skipped, never guessed at.
            var work = Json.Arr(Json.Get(root, "work"));
            if (work != null)
                foreach (var item in work)
                {
                    if (snap.Work.Count >= MaxWork) break;
                    var w = ParseWork(Json.Obj(item));
                    if (w != null) snap.Work.Add(w);
                }
            snap.Sys = ParseSys(Json.Obj(Json.Get(root, "sys")));
            return snap;
        }

        public const int MaxWork = 16;
        public const int TitleMax = 100, ProjectMax = 40, UpdateMax = 200, OutputMax = 600;
        static readonly string[] WorkStatesKnown = { "running", "waiting_for_owner", "queued" };
        static readonly string[] Severities = { "info", "low", "medium", "high", "critical" };

        static WorkItem ParseWork(Dictionary<string, object> o)
        {
            if (o == null) return null;
            var who = Json.Str(o, "character");
            if (who == null || !Cast.IsKnown(who) || who == "ozo") return null;
            var state = OneOf(Json.Str(o, "state"), WorkStatesKnown);
            if (state == null) return null;
            var w = new WorkItem { Character = who, State = state };
            w.Title = Json.Plain(Json.Str(o, "title"), TitleMax, false);
            if (string.IsNullOrEmpty(w.Title)) w.Title = "Untitled task";
            w.Project = Json.Plain(Json.Str(o, "project"), ProjectMax, false);
            if (string.IsNullOrEmpty(w.Project)) w.Project = null;
            w.StartedAt = (long)Math.Max(0, Json.Num(o, "startedAt", 0));
            var update = Json.Obj(Json.Get(o, "update"));
            if (update != null)
            {
                w.UpdateText = Json.Plain(Json.Str(update, "text"), UpdateMax, false);
                if (string.IsNullOrEmpty(w.UpdateText)) w.UpdateText = null;
                else w.UpdateAt = (long)Math.Max(0, Json.Num(update, "at", 0));
            }
            w.Output = Json.Plain(Json.Str(o, "output"), OutputMax, true);
            if (string.IsNullOrEmpty(w.Output)) w.Output = null;
            // Ours, from the closed state: the server's own flag is not trusted to disagree with it.
            w.WaitingForOwner = state == "waiting_for_owner";
            return w;
        }

        static SysAlert ParseSys(Dictionary<string, object> o)
        {
            if (o == null) return null;
            double n;
            if (!Json.TryNumber(Json.Get(o, "openIncidents"), out n)) return null;
            var a = new SysAlert { OpenIncidents = Count(n), HighestSeverity = OneOf(Json.Str(o, "highestSeverity"), Severities), ConfirmedThreat = Json.Bool(o, "confirmedThreat", false) };
            return a;
        }

        /// <summary>The office's state words (src/lib/mission/characters/manifest.ts stateIds).</summary>
        public static readonly string[] KnownStates = { "idle", "blink", "walk", "run", "sleep", "wake", "think", "type", "read", "research", "draw", "build", "review", "pass", "receive", "task", "celebrate", "frustrated", "mistake", "confused", "wait", "wave" };
        static readonly string[] KnownPlaces = { "station", "collab", "approvals", "rest" };
        static readonly string[] KnownOneShots = { "celebrate", "frustrated" };

        static string OneOf(string s, string[] allowed)
        {
            if (s == null) return null;
            foreach (var a in allowed) if (string.Equals(a, s, StringComparison.Ordinal)) return a; // our own constant, never the server's string
            return null;
        }

        static int Count(double n) { return double.IsNaN(n) || n <= 0 ? 0 : (int)Math.Min(9999, Math.Floor(n)); }

        public static Presence ParsePresence(string s)
        {
            switch (s)
            {
                case "live": return Presence.Live;
                case "available": return Presence.Available;
                case "disconnected": return Presence.Disconnected;
                case "not_connected": return Presence.NotConnected;
                default: return Presence.Unknown;
            }
        }
    }
}
