using System;
using System.Collections.Generic;

namespace MissionControlCompanion.Core
{
    /// <summary>A rectangle in physical screen pixels. Kept here so the pure logic needs no System.Drawing.</summary>
    public struct RectI
    {
        public int X, Y, W, H;
        public RectI(int x, int y, int w, int h) { X = x; Y = y; W = w; H = h; }
        public int Right { get { return X + W; } }
        public int Bottom { get { return Y + H; } }
        public bool IsEmpty { get { return W <= 0 || H <= 0; } }
        public bool Contains(int px, int py) { return px >= X && py >= Y && px < Right && py < Bottom; }
        public bool Covers(RectI other) { return X <= other.X && Y <= other.Y && Right >= other.Right && Bottom >= other.Bottom; }
        public bool Intersects(RectI o) { return !IsEmpty && !o.IsEmpty && X < o.Right && o.X < Right && Y < o.Bottom && o.Y < Bottom; }
        public static RectI Union(RectI a, RectI b)
        {
            if (a.IsEmpty) return b;
            if (b.IsEmpty) return a;
            int x = Math.Min(a.X, b.X), y = Math.Min(a.Y, b.Y);
            return new RectI(x, y, Math.Max(a.Right, b.Right) - x, Math.Max(a.Bottom, b.Bottom) - y);
        }
        public RectI ClipTo(RectI c)
        {
            int x = Math.Max(X, c.X), y = Math.Max(Y, c.Y);
            int r = Math.Min(Right, c.Right), b = Math.Min(Bottom, c.Bottom);
            return r <= x || b <= y ? new RectI(0, 0, 0, 0) : new RectI(x, y, r - x, b - y);
        }
        public override string ToString() { return string.Format("{0},{1} {2}x{3}", X, Y, W, H); }
    }

    /// <summary>Mirrors Mission Control's office presence (src/lib/mission/characters/office-state.ts).</summary>
    public enum Presence { Live, Available, Disconnected, NotConnected, Unknown }

    /// <summary>
    /// One character's status, as Mission Control's companion view reports it. Every field here is from a closed list or
    /// a number: the server's free text (its "reason", task ids) is never kept, so it can never be shown, logged or saved.
    /// </summary>
    public sealed class CharacterStatus
    {
        public string Id;
        public Presence Presence;
        /// <summary>The visual state word, only if it is one of the office's known states; otherwise null (never work).</summary>
        public string State;
        /// <summary>station, collab, approvals or rest; otherwise null.</summary>
        public string Place;
        /// <summary>celebrate or frustrated; otherwise null.</summary>
        public string OneShotState;
        public int Running, Waiting, Queued;
    }

    /// <summary>The proposed read-only companion feed (see README, "Server follow-up").</summary>
    public sealed class FeedSnapshot
    {
        public long At;
        public int ApprovalsPending;
        public List<CharacterStatus> Statuses = new List<CharacterStatus>();
        public CharacterStatus Find(string id)
        {
            foreach (var s in Statuses) if (s.Id == id) return s;
            return null;
        }
    }

    /// <summary>
    /// Demo: no address or no token, so nothing real is shown. Live: a current snapshot drives the characters.
    /// Stale: contact lost; the last snapshot no longer drives anyone. Refused: the token or endpoint was refused.
    /// </summary>
    public enum FeedMode { Demo, Live, Stale, Refused }

    public sealed class FeedState
    {
        public FeedMode Mode;
        public FeedSnapshot Snapshot;
        public DateTime? ReceivedUtc;
        public string Why;

        public static FeedState Demo(string why)
        {
            var f = new FeedState();
            f.Mode = FeedMode.Demo;
            f.Why = why;
            return f;
        }
    }

    /// <summary>The characters Mission Control knows, in the office's order (manifest characterIds).</summary>
    public static class Cast
    {
        public static readonly string[] Ids = { "ozo", "claude", "chatgpt", "gemini", "qwen", "meta", "grok", "sys" };

        /// <summary>Office walking speed in floor tiles per second (src/lib/mission/characters/cast.ts).</summary>
        public static double WalkSpeed(string id)
        {
            switch (id)
            {
                case "ozo": return 1.6;
                case "claude": return 1.1;
                case "chatgpt": return 1.5;
                case "gemini": return 1.3;
                case "qwen": return 1.2;
                case "meta": return 1.9;
                case "grok": return 2.3;
                case "sys": return 1.4;
                default: return 1.3;
            }
        }

        public static bool IsKnown(string id) { return Array.IndexOf(Ids, id) >= 0; }
    }
}
