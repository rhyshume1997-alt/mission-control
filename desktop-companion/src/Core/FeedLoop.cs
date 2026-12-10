using System;
using System.Threading;
using System.Threading.Tasks;

namespace MissionControlCompanion.Core
{
    /// <summary>
    /// Owns the feed's one request. Exactly one request is in flight at a time, through teardown: hiding, pausing or
    /// reconfiguring cancels it, but a new request is not started until the cancelled one has actually finished. The
    /// cancellation source is created and disposed only here. Every method must be called on the owner's thread (the
    /// WinForms UI thread in the app, a pump in the tests); completions come back through <c>post</c>.
    /// </summary>
    public sealed class FeedLoop : IDisposable
    {
        public const string EndpointPath = "/api/v1/office/companion";

        public readonly FeedMachine Machine = new FeedMachine();
        readonly Action<Action> post;
        readonly Action<int> schedule;
        readonly Action<string> log;
        readonly Func<long> localMs, unixMs;
        readonly Func<FetchTicket, CancellationToken, Task<FetchResult>> fetch;
        Task<FetchResult> running;
        CancellationTokenSource source;
        bool pollWanted, disposed;

        /// <summary>Requests started, for tests and the report.</summary>
        public int Started { get; private set; }
        public bool Busy { get { return running != null; } }
        public event Action Changed;

        /// <param name="post">Runs an action later on the owner's thread.</param>
        /// <param name="schedule">Asks for Poll() after n seconds; a negative n cancels any pending poll.</param>
        /// <param name="log">Receives fixed log lines only.</param>
        public FeedLoop(Action<Action> post, Action<int> schedule, Action<string> log, Func<long> localMs, Func<long> unixMs,
            Func<FetchTicket, CancellationToken, Task<FetchResult>> fetch)
        {
            this.post = post; this.schedule = schedule; this.log = log; this.localMs = localMs; this.unixMs = unixMs;
            this.fetch = fetch ?? ((t, c) => Task.Run(() => Transport.FetchAsync(t, Transport.DefaultDeadlineMs, c)));
        }

        public FeedState State { get { return Machine.State; } }

        public void Configure(string url, Func<string, byte[]> tokenSource, string tokenWhy, bool demo, int poll)
        {
            CancelCurrent();
            schedule(-1);
            pollWanted = false;
            bool start = Machine.Configure(url, tokenSource, tokenWhy, demo, poll);
            Raise();
            if (start) Poll();
        }

        public void Suspend()
        {
            CancelCurrent();
            schedule(-1);
            pollWanted = false;
            Machine.Suspend();
        }

        public void Resume()
        {
            if (Machine.Resume()) Poll();
        }

        public void Poll()
        {
            if (disposed) return;
            if (running != null) { pollWanted = true; return; } // the previous request has not finished unwinding yet
            var ticket = Machine.Begin(EndpointPath);
            if (ticket == null) return;
            var src = new CancellationTokenSource();
            Task<FetchResult> task;
            try { task = fetch(ticket, src.Token); }
            catch (Exception) { task = Task.FromResult(new FetchResult { Error = FetchError.Network }); }
            running = task;
            source = src;
            Started++;
            task.ContinueWith(t => post(() => Finished(t, ticket, src)), CancellationToken.None, TaskContinuationOptions.ExecuteSynchronously, TaskScheduler.Default);
        }

        void Finished(Task<FetchResult> task, FetchTicket ticket, CancellationTokenSource src)
        {
            if (running == task) { running = null; source = null; }
            src.Dispose();
            if (disposed) return;
            var r = task.Status == TaskStatus.RanToCompletion && task.Result != null ? task.Result : new FetchResult { Error = FetchError.Network };
            int next = Machine.Complete(ticket, r, localMs(), unixMs());
            Flush();
            if (next >= 0) { Raise(); schedule(next); }
            if (pollWanted) { pollWanted = false; Poll(); }
        }

        /// <summary>From a timer: ages a live feed out (no newer report for 30 s, or the report itself too old).</summary>
        public void CheckAge()
        {
            if (Machine.CheckAge(localMs(), unixMs())) { Flush(); Raise(); }
        }

        void CancelCurrent()
        {
            if (source != null) { try { source.Cancel(); } catch (ObjectDisposedException) { } }
        }

        void Flush() { foreach (var line in Machine.TakeLog()) log(line); }
        void Raise() { if (Changed != null) Changed(); }

        /// <summary>Waits (bounded) for the request in flight to finish. True when nothing is left running.</summary>
        public bool WaitIdle(int ms)
        {
            var t = running;
            if (t == null) return true;
            try { return t.Wait(ms); }
            catch (AggregateException) { return true; }
        }

        public void Dispose()
        {
            if (disposed) return;
            disposed = true;
            CancelCurrent();
            schedule(-1);
            WaitIdle(Transport.DefaultDeadlineMs + 1000);
        }
    }
}
