using System;
using System.IO;
using System.Net;
using System.Security.Cryptography;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using System.Windows.Forms;
using MissionControlCompanion.Core;
using Timer = System.Windows.Forms.Timer;

namespace MissionControlCompanion
{
    /// <summary>The companion's own folder: %LOCALAPPDATA%\MissionControlCompanion. Nothing is written anywhere else.</summary>
    static class Paths
    {
        public static string Folder
        {
            get { return Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "MissionControlCompanion"); }
        }
        public static string Config { get { return Path.Combine(Folder, "config.json"); } }
        public static string Token { get { return Path.Combine(Folder, "token.dat"); } }
        public static string Log { get { return Path.Combine(Folder, "companion.log"); } }
        public static void Ensure() { Directory.CreateDirectory(Folder); }
    }

    /// <summary>A short log for problems. Never contains the token or anything from Mission Control beyond status codes.</summary>
    static class Log
    {
        public static void Write(string line)
        {
            try
            {
                Paths.Ensure();
                var info = new FileInfo(Paths.Log);
                if (info.Exists && info.Length > 256 * 1024) File.Delete(Paths.Log);
                File.AppendAllText(Paths.Log, DateTime.Now.ToString("yyyy-MM-dd HH:mm:ss") + "  " + line + Environment.NewLine, Encoding.UTF8);
            }
            catch (IOException) { }
            catch (UnauthorizedAccessException) { }
        }
    }

    /// <summary>
    /// The read-only Mission Control token, encrypted with Windows DPAPI for the current user only, together with the
    /// Mission Control origin it was given for. The plain token is never written to disk, shown, or logged.
    /// </summary>
    static class TokenStore
    {
        // Fixed entropy: ties the blob to this program as well as to the Windows user.
        static readonly byte[] Entropy = Encoding.UTF8.GetBytes("MissionControlCompanion token v1");

        public static bool Exists { get { return File.Exists(Paths.Token); } }

        /// <summary>Stores the token bound to the origin of the given address.</summary>
        public static void Save(string url, string token)
        {
            var origin = TokenBinding.Origin(url);
            if (origin == null) throw new ArgumentException("A valid Mission Control address is needed before a token can be stored.");
            Paths.Ensure();
            var blob = ProtectedData.Protect(Encoding.UTF8.GetBytes(TokenBinding.Pack(origin, token)), Entropy, DataProtectionScope.CurrentUser);
            var tmp = Paths.Token + ".tmp";
            File.WriteAllBytes(tmp, blob);
            if (File.Exists(Paths.Token)) File.Delete(Paths.Token);
            File.Move(tmp, Paths.Token);
        }

        static string Payload()
        {
            try
            {
                if (!File.Exists(Paths.Token)) return null;
                return Encoding.UTF8.GetString(ProtectedData.Unprotect(File.ReadAllBytes(Paths.Token), Entropy, DataProtectionScope.CurrentUser));
            }
            catch (CryptographicException) { Log.Write("The stored token could not be decrypted for this Windows user; ignoring it."); return ""; }
            catch (IOException) { return ""; }
        }

        /// <summary>The token only if it was stored for this address's origin; otherwise null and the reason.</summary>
        public static string LoadFor(string url, out string why)
        {
            return TokenBinding.TokenFor(Payload(), url, out why);
        }

        /// <summary>The origin the stored token belongs to, or null.</summary>
        public static string StoredOrigin()
        {
            string origin, token;
            return TokenBinding.Unpack(Payload(), out origin, out token) ? origin : null;
        }

        public static void Forget()
        {
            if (File.Exists(Paths.Token)) File.Delete(Paths.Token);
        }
    }

    /// <summary>
    /// Polls Mission Control's proposed read-only endpoint, GET /api/v1/office/companion, with the stored token as a
    /// bearer credential. The rules live in FeedMachine (tested); this class adds the timer, the worker thread and
    /// cancellation. Requests are cancelled when the companion is hidden, paused or reconfigured.
    /// </summary>
    sealed class FeedClient : IDisposable
    {
        public const string EndpointPath = "/api/v1/office/companion";
        readonly Control ui;
        readonly Timer timer = new Timer();
        readonly FeedMachine machine = new FeedMachine();
        readonly System.Diagnostics.Stopwatch clock = System.Diagnostics.Stopwatch.StartNew();
        CancellationTokenSource current;
        bool disposed;
        public event Action Changed;

        public FeedClient(Control ui)
        {
            this.ui = ui;
            timer.Tick += delegate { timer.Stop(); Poll(); };
            try { ServicePointManager.SecurityProtocol = SecurityProtocolType.Tls12 | (SecurityProtocolType)12288; }
            catch (NotSupportedException) { ServicePointManager.SecurityProtocol = SecurityProtocolType.Tls12; }
        }

        public FeedState State { get { return machine.State; } }
        public bool Connected { get { return machine.Connected; } }

        /// <summary>(Re)starts from the current settings and token. Demo mode when either is missing or they do not match.</summary>
        public void Configure(CompanionConfig cfg, bool demoOnly)
        {
            Cancel();
            timer.Stop();
            string why = null;
            string token = demoOnly ? null : TokenStore.LoadFor(cfg.MissionControlUrl, out why);
            bool start = machine.Configure(cfg.MissionControlUrl, token, why, demoOnly, cfg.PollSeconds);
            Raise();
            if (start) Poll();
        }

        public void Suspend()
        {
            Cancel();
            timer.Stop();
            machine.Suspend();
        }

        public void Resume()
        {
            if (machine.Resume()) Poll();
        }

        void Cancel()
        {
            if (current != null) { try { current.Cancel(); } catch (ObjectDisposedException) { } current = null; }
        }

        void Poll()
        {
            if (disposed) return;
            var ticket = machine.Begin(EndpointPath);
            if (ticket == null) return;
            var cts = new CancellationTokenSource();
            current = cts;
            Task.Factory.StartNew(() => Transport.Fetch(ticket, Transport.DefaultDeadlineMs, cts.Token), CancellationToken.None, TaskCreationOptions.LongRunning, TaskScheduler.Default)
                .ContinueWith(t =>
                {
                    cts.Dispose();
                    if (disposed || ui.IsDisposed) return;
                    try { ui.BeginInvoke(new Action(() => Apply(ticket, t.Result, cts))); } catch (InvalidOperationException) { }
                });
        }

        void Apply(FetchTicket ticket, FetchResult r, CancellationTokenSource cts)
        {
            if (disposed) return;
            if (current == cts) current = null;
            long unixMs = (long)(DateTime.UtcNow - new DateTime(1970, 1, 1, 0, 0, 0, DateTimeKind.Utc)).TotalMilliseconds;
            int next = machine.Complete(ticket, r, clock.ElapsedMilliseconds, unixMs);
            foreach (var line in machine.TakeLog()) Log.Write(line);
            if (next < 0) return; // a reply to an older configuration: ignored
            Raise();
            timer.Interval = Math.Max(1000, next * 1000);
            timer.Start();
        }

        /// <summary>Called from the slow timer: a live feed with no fresh report for 30 s turns stale.</summary>
        public void CheckAge()
        {
            if (machine.CheckAge(clock.ElapsedMilliseconds)) Raise();
        }

        void Raise() { if (Changed != null) Changed(); }

        public void Dispose()
        {
            disposed = true;
            Cancel();
            timer.Stop();
            timer.Dispose();
        }
    }
}
