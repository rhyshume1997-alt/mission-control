using System;
using System.Collections.Generic;
using System.Globalization;

namespace MissionControlCompanion.Core
{
    /// <summary>
    /// The feed's state machine, without timers, threads or network, so every rule can be tested:
    /// - every request carries the configuration generation it started under; a reply from an older generation (token
    ///   forgotten, address changed, companion hidden) is discarded;
    /// - freshness comes from Mission Control's own "at" timestamp: too old, too far ahead, going backwards, or not moving
    ///   for 30 seconds is never shown as live;
    /// - log lines and reasons come from a fixed set of categories; nothing from a response body is ever kept.
    /// Times: localMs is a monotonic local clock; unixMs is wall-clock time, compared with the server's "at".
    /// </summary>
    public sealed class FeedMachine
    {
        public const long StaleAfterMs = 30000;
        public const long MaxAgeMs = 120000;
        public const long MaxAheadMs = 120000;

        int generation;
        bool suspended, inFlight, demoOnly;
        McAddress address;
        Func<string, byte[]> tokenSource;
        int pollSeconds = 5;
        int failures;
        FeedSnapshot last;
        long lastAt = -1, lastAdvanceLocal = -1;
        DateTime? lastOkUtc;
        readonly List<string> logLines = new List<string>();

        public FeedState State = FeedState.Demo("No Mission Control token is stored yet.");
        public int Generation { get { return generation; } }
        public bool InFlight { get { return inFlight; } }
        public bool Connected { get { return !demoOnly && tokenSource != null && address != null; } }

        /// <summary>Lines for the log: fixed wording plus status codes only.</summary>
        public List<string> TakeLog()
        {
            var copy = new List<string>(logLines);
            logLines.Clear();
            return copy;
        }

        /// <summary>
        /// (Re)starts from settings. tokenSourceOrNull reads the token afresh for each request (and returns null unless the
        /// stored token is bound to the origin it is asked for); tokenWhy says why there is none. The machine never holds
        /// the token itself. Returns true when a poll should start now.
        /// </summary>
        public bool Configure(string configuredUrl, Func<string, byte[]> tokenSourceOrNull, string tokenWhy, bool demo, int poll)
        {
            generation++;
            inFlight = false;
            failures = 0; last = null; lastAt = -1; lastAdvanceLocal = -1; lastOkUtc = null;
            demoOnly = demo;
            pollSeconds = Math.Max(5, poll);
            string addressWhy;
            address = McAddress.Parse(configuredUrl, out addressWhy);
            tokenSource = demo || address == null ? null : tokenSourceOrNull;
            string why = null;
            if (demo) why = "Started in demo mode.";
            else if (address == null) why = addressWhy;
            else if (tokenSource == null) why = tokenWhy ?? "No Mission Control token is stored yet.";
            if (why != null) { State = FeedState.Demo(why); return false; }
            State = FeedState.Demo("Connecting to Mission Control…");
            return !suspended;
        }

        /// <summary>Hidden or paused: any reply to a request already sent is discarded.</summary>
        public void Suspend()
        {
            suspended = true;
            generation++;
            inFlight = false;
        }

        /// <summary>Returns true when a poll should start now.</summary>
        public bool Resume()
        {
            suspended = false;
            return Connected && !inFlight;
        }

        /// <summary>A ticket for the next request, or null when none should be sent.</summary>
        public FetchTicket Begin(string endpointPath)
        {
            if (suspended || inFlight || !Connected) return null;
            Uri endpoint;
            try { endpoint = address.Endpoint(endpointPath); }
            catch (Exception) { return null; }
            inFlight = true;
            return new FetchTicket { Generation = generation, Endpoint = endpoint, Origin = address.Origin, TokenSource = tokenSource };
        }

        /// <summary>
        /// Applies a reply. Returns the seconds until the next poll, or -1 when the reply was discarded because it belongs
        /// to an older configuration (the caller must then not reschedule from it).
        /// </summary>
        public int Complete(FetchTicket t, FetchResult r, long localMs, long unixMs)
        {
            if (t == null || t.Generation != generation) return -1;
            inFlight = false;
            if (r.Snapshot != null && r.Error == FetchError.None)
            {
                var s = r.Snapshot;
                if (s.At <= 0) return Failed(FetchError.Unreadable, r.Status);
                // An older reply than one already accepted is dropped first, so it can never change a newer state.
                if (lastAt > 0 && s.At < lastAt) { logLines.Add("Discarded an out-of-order report from Mission Control."); return pollSeconds; }
                long age = unixMs - s.At;
                if (age > MaxAgeMs) return Stale("Mission Control's report is " + (age / 1000) + " s old; check its clock or its connection.");
                if (-age > MaxAheadMs) return Stale("Mission Control's clock is " + (-age / 1000) + " s ahead of this PC's; its reports cannot be trusted as current.");
                if (s.At > lastAt) { lastAt = s.At; lastAdvanceLocal = localMs; }
                else if (localMs - lastAdvanceLocal > StaleAfterMs) return Stale("Mission Control keeps sending the same report (from " + Clock(s.At) + ").");
                failures = 0;
                last = s;
                lastOkUtc = DateTime.UtcNow;
                State = new FeedState { Mode = FeedMode.Live, Snapshot = s, ReceivedUtc = lastOkUtc };
                return pollSeconds;
            }
            return Failed(r.Error == FetchError.None ? FetchError.Unreadable : r.Error, r.Status);
        }

        int Stale(string why)
        {
            failures++;
            logLines.Add("Mission Control's report was not current.");
            State = new FeedState { Mode = last == null ? FeedMode.Refused : FeedMode.Stale, Snapshot = last, ReceivedUtc = lastOkUtc, Why = why };
            return Backoff();
        }

        int Failed(FetchError e, int status)
        {
            failures++;
            if (e == FetchError.HttpStatus && (status == 401 || status == 403))
            {
                logLines.Add("Mission Control refused the companion token (status " + status + ").");
                State = new FeedState { Mode = FeedMode.Refused, Why = "Mission Control refused the token (status " + status + ")." };
                return 60;
            }
            if (e == FetchError.HttpStatus && status == 404)
            {
                logLines.Add("Mission Control has no companion endpoint (status 404).");
                State = new FeedState { Mode = FeedMode.Refused, Why = "This Mission Control has no companion endpoint yet (status 404). See the companion's README, \"Server follow-up\"." };
                return 120;
            }
            if (e == FetchError.HttpStatus && status >= 300 && status < 400)
            {
                logLines.Add("Mission Control redirected the request (status " + status + "); not followed.");
                State = new FeedState { Mode = FeedMode.Refused, Why = "Mission Control redirected the request; the companion does not follow redirects with its token." };
                return 120;
            }
            string what = Describe(e, status);
            logLines.Add("Could not use Mission Control's reply: " + what + ".");
            if (last == null)
                State = new FeedState { Mode = FeedMode.Refused, Why = "Cannot reach Mission Control (" + what + ")." };
            else
                State = new FeedState { Mode = FeedMode.Stale, Snapshot = last, ReceivedUtc = lastOkUtc, Why = "Last update " + lastOkUtc.Value.ToLocalTime().ToString("HH:mm:ss", CultureInfo.InvariantCulture) + " (" + what + ")." };
            return Backoff();
        }

        int Backoff() { return (int)Math.Min(60, pollSeconds * Math.Pow(2, Math.Min(failures, 4))); }

        public static string Describe(FetchError e, int status)
        {
            switch (e)
            {
                case FetchError.Timeout: return "timed out";
                case FetchError.Network: return "network error";
                case FetchError.Cancelled: return "cancelled";
                case FetchError.HttpStatus: return "status " + status.ToString(CultureInfo.InvariantCulture);
                case FetchError.TooLarge: return "reply too large";
                case FetchError.OriginMismatch: return "address does not match the token";
                default: return "unreadable reply";
            }
        }

        /// <summary>
        /// Called on a timer. Live turns stale once no newer report has arrived for 30 seconds, or once the accepted report's
        /// own timestamp is older than the age limit. Returns true when the state changed.
        /// </summary>
        public bool CheckAge(long localMs, long unixMs)
        {
            if (State.Mode != FeedMode.Live || lastAdvanceLocal < 0) return false;
            bool stuck = localMs - lastAdvanceLocal > StaleAfterMs;
            bool tooOld = lastAt > 0 && unixMs - lastAt > MaxAgeMs;
            if (!stuck && !tooOld) return false;
            logLines.Add("Mission Control's report was not current.");
            State = new FeedState { Mode = FeedMode.Stale, Snapshot = last, ReceivedUtc = lastOkUtc, Why = "No current report since " + Clock(lastAt) + "." };
            return true;
        }

        static string Clock(long unixMs)
        {
            try { return new DateTime(1970, 1, 1, 0, 0, 0, DateTimeKind.Utc).AddMilliseconds(unixMs).ToLocalTime().ToString("HH:mm:ss", CultureInfo.InvariantCulture); }
            catch (ArgumentOutOfRangeException) { return "an unknown time"; }
        }
    }
}
