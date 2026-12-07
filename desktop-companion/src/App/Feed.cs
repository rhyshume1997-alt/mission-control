using System;
using System.IO;
using System.Net;
using System.Security.Cryptography;
using System.Text;
using System.Threading.Tasks;
using System.Windows.Forms;
using MissionControlCompanion.Core;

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
    /// The read-only Mission Control token, encrypted with Windows DPAPI for the current user only. The plain token is
    /// never written to disk, shown, or logged.
    /// </summary>
    static class TokenStore
    {
        // Fixed entropy: ties the blob to this program as well as to the Windows user.
        static readonly byte[] Entropy = Encoding.UTF8.GetBytes("MissionControlCompanion token v1");

        public static bool Exists { get { return File.Exists(Paths.Token); } }

        public static void Save(string token)
        {
            Paths.Ensure();
            var blob = ProtectedData.Protect(Encoding.UTF8.GetBytes(token), Entropy, DataProtectionScope.CurrentUser);
            var tmp = Paths.Token + ".tmp";
            File.WriteAllBytes(tmp, blob);
            if (File.Exists(Paths.Token)) File.Delete(Paths.Token);
            File.Move(tmp, Paths.Token);
        }

        public static string Load()
        {
            try
            {
                if (!File.Exists(Paths.Token)) return null;
                var plain = ProtectedData.Unprotect(File.ReadAllBytes(Paths.Token), Entropy, DataProtectionScope.CurrentUser);
                var token = Encoding.UTF8.GetString(plain);
                return CompanionConfig.TokenLooksValid(token) ? token : null;
            }
            catch (CryptographicException) { Log.Write("The stored token could not be decrypted for this Windows user; ignoring it."); return null; }
            catch (IOException) { return null; }
        }

        public static void Forget()
        {
            if (File.Exists(Paths.Token)) File.Delete(Paths.Token);
        }
    }

    /// <summary>
    /// Polls Mission Control's proposed read-only endpoint, GET /api/v1/office/companion, with the stored token as a
    /// bearer credential. Runs requests off the UI thread and reports results on it. Stops completely while suspended.
    /// </summary>
    sealed class FeedClient : IDisposable
    {
        public const string EndpointPath = "/api/v1/office/companion";
        const int StaleAfterSeconds = 30;
        readonly Control ui;
        readonly Timer timer = new Timer();
        CompanionConfig config;
        string token;
        bool suspended, inFlight, disposed, forceDemo;
        int failures;
        FeedSnapshot last;
        DateTime? lastOkUtc;
        public FeedState State = FeedState.Demo("No Mission Control token is stored yet.");
        public event Action Changed;

        public FeedClient(Control ui)
        {
            this.ui = ui;
            timer.Tick += delegate { timer.Stop(); Poll(); };
            try { ServicePointManager.SecurityProtocol = SecurityProtocolType.Tls12 | (SecurityProtocolType)12288; }
            catch (NotSupportedException) { ServicePointManager.SecurityProtocol = SecurityProtocolType.Tls12; }
        }

        /// <summary>(Re)starts from the current settings and token. Demo mode when either is missing.</summary>
        public void Configure(CompanionConfig cfg, bool demoOnly)
        {
            config = cfg;
            forceDemo = demoOnly;
            token = demoOnly ? null : TokenStore.Load();
            failures = 0; last = null; lastOkUtc = null;
            timer.Stop();
            string why = null;
            if (demoOnly) why = "Started in demo mode.";
            else if (CompanionConfig.CheckUrl(cfg.MissionControlUrl) != null) why = CompanionConfig.CheckUrl(cfg.MissionControlUrl);
            else if (token == null) why = "No Mission Control token is stored yet.";
            if (why != null) { Set(FeedState.Demo(why)); return; }
            Poll();
        }

        public bool Connected { get { return !forceDemo && token != null && CompanionConfig.CheckUrl(config.MissionControlUrl) == null; } }

        public void Suspend() { suspended = true; timer.Stop(); }

        public void Resume()
        {
            if (!suspended) return;
            suspended = false;
            if (Connected) Poll();
        }

        void Schedule(int seconds)
        {
            if (disposed || suspended || !Connected) return;
            timer.Interval = Math.Max(1000, seconds * 1000);
            timer.Start();
        }

        void Poll()
        {
            if (disposed || suspended || inFlight || !Connected) return;
            inFlight = true;
            string url = config.MissionControlUrl.TrimEnd('/') + EndpointPath;
            string bearer = token;
            Task.Factory.StartNew(() => Fetch(url, bearer)).ContinueWith(t =>
            {
                if (disposed || ui.IsDisposed) return;
                try { ui.BeginInvoke(new Action(() => Apply(t.Result))); } catch (InvalidOperationException) { }
            });
        }

        sealed class Result
        {
            public FeedSnapshot Snapshot;
            public int Status;
            public string Error;
        }

        static Result Fetch(string url, string bearer)
        {
            var r = new Result();
            try
            {
                var req = (HttpWebRequest)WebRequest.Create(url);
                req.Method = "GET";
                req.Accept = "application/json";
                req.UserAgent = "MissionControlCompanion/0.1";
                req.AllowAutoRedirect = false; // never carry the token to another address
                req.Timeout = 8000;
                req.ReadWriteTimeout = 8000;
                req.Headers[HttpRequestHeader.Authorization] = "Bearer " + bearer;
                req.Headers["x-mc-request"] = "1";
                using (var resp = (HttpWebResponse)req.GetResponse())
                {
                    r.Status = (int)resp.StatusCode;
                    if (r.Status != 200) { r.Error = "Unexpected status " + r.Status + "."; return r; }
                    using (var stream = resp.GetResponseStream())
                    using (var reader = new StreamReader(stream, Encoding.UTF8))
                    {
                        var buf = new char[FeedParser.MaxChars + 1];
                        int n = 0, got;
                        while (n < buf.Length && (got = reader.Read(buf, n, buf.Length - n)) > 0) n += got;
                        if (n > FeedParser.MaxChars) { r.Error = "Response too large."; return r; }
                        r.Snapshot = FeedParser.Parse(new string(buf, 0, n));
                    }
                }
            }
            catch (WebException e)
            {
                var resp = e.Response as HttpWebResponse;
                if (resp != null) { r.Status = (int)resp.StatusCode; resp.Close(); r.Error = "Status " + r.Status + "."; }
                else r.Error = e.Status.ToString();
            }
            catch (FormatException e) { r.Error = "Unreadable reply: " + e.Message; }
            catch (Exception e) { r.Error = e.GetType().Name; }
            return r;
        }

        void Apply(Result r)
        {
            inFlight = false;
            if (disposed) return;
            if (r.Snapshot != null)
            {
                failures = 0;
                last = r.Snapshot;
                lastOkUtc = DateTime.UtcNow;
                var s = new FeedState { Mode = FeedMode.Live, Snapshot = r.Snapshot, ReceivedUtc = lastOkUtc };
                Set(s);
                Schedule(config.PollSeconds);
                return;
            }
            failures++;
            if (r.Status == 401 || r.Status == 403)
            {
                Log.Write("Mission Control refused the companion token (status " + r.Status + ").");
                Set(new FeedState { Mode = FeedMode.Refused, Why = "Mission Control refused the token (status " + r.Status + ")." });
                Schedule(60);
                return;
            }
            if (r.Status == 404)
            {
                Set(new FeedState { Mode = FeedMode.Refused, Why = "This Mission Control has no companion endpoint yet (status 404). See the companion's README, \"Server follow-up\"." });
                Schedule(120);
                return;
            }
            if (r.Status >= 300 && r.Status < 400)
            {
                Set(new FeedState { Mode = FeedMode.Refused, Why = "Mission Control redirected the request; the companion does not follow redirects with its token." });
                Schedule(120);
                return;
            }
            Log.Write("Could not reach Mission Control: " + r.Error);
            if (lastOkUtc == null)
                Set(new FeedState { Mode = FeedMode.Refused, Why = "Cannot reach Mission Control (" + r.Error + ")." });
            else
                Set(new FeedState { Mode = FeedMode.Stale, Snapshot = last, ReceivedUtc = lastOkUtc, Why = "Last update " + lastOkUtc.Value.ToLocalTime().ToString("HH:mm:ss") + " (" + r.Error + ")." });
            Schedule((int)Math.Min(60, config.PollSeconds * Math.Pow(2, Math.Min(failures, 4))));
        }

        /// <summary>Marks a live feed stale once no success has arrived for 30 seconds (called from the slow timer).</summary>
        public void CheckAge()
        {
            if (State.Mode == FeedMode.Live && lastOkUtc != null && (DateTime.UtcNow - lastOkUtc.Value).TotalSeconds > StaleAfterSeconds)
                Set(new FeedState { Mode = FeedMode.Stale, Snapshot = last, ReceivedUtc = lastOkUtc, Why = "No update since " + lastOkUtc.Value.ToLocalTime().ToString("HH:mm:ss") + "." });
        }

        void Set(FeedState s)
        {
            State = s;
            if (Changed != null) Changed();
        }

        public void Dispose()
        {
            disposed = true;
            timer.Stop();
            timer.Dispose();
        }
    }
}
