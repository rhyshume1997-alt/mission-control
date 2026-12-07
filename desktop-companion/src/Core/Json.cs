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
            return snap;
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
