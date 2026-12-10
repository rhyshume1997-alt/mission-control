using System;
using System.Collections.Generic;
using System.IO;
using System.Net;
using System.Security.AccessControl;
using System.Security.Cryptography;
using System.Security.Principal;
using System.Text;
using System.Windows.Forms;
using MissionControlCompanion.Core;
using Timer = System.Windows.Forms.Timer;

namespace MissionControlCompanion
{
    /// <summary>The companion's own folder: %LOCALAPPDATA%\MissionControlCompanion. Nothing is written anywhere else.</summary>
    static class Paths
    {
        /// <summary>Test runs only (--data): a scratch folder instead of the real one.</summary>
        public static string Override;
        public static string Folder
        {
            get { return Override ?? Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "MissionControlCompanion"); }
        }
        public static string Config { get { return Path.Combine(Folder, "config.json"); } }
        public static string Token { get { return Path.Combine(Folder, "token.dat"); } }
        public static string Interactive { get { return Path.Combine(Folder, "interactive.dat"); } }
        public static string Log { get { return Path.Combine(Folder, "companion.log"); } }
        public static void Ensure() { Directory.CreateDirectory(Folder); }
    }

    /// <summary>
    /// A short log for problems. Only fixed sentences and numbers are ever written: never the token, never anything from
    /// Mission Control's replies, never exception messages.
    /// </summary>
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

        /// <summary>A fixed category for a failure: the exception's type name only, never its message.</summary>
        public static string Category(Exception e)
        {
            if (e is UnauthorizedAccessException) return "access denied";
            if (e is FileNotFoundException || e is DirectoryNotFoundException) return "file not found";
            if (e is IOException) return "file in use or unwritable";
            if (e is OutOfMemoryException) return "out of memory or unreadable image";
            if (e is FormatException) return "unreadable content";
            return "unexpected " + e.GetType().Name;
        }
    }

    /// <summary>
    /// The read-only Mission Control token, encrypted with Windows DPAPI for the current user only, together with the
    /// origin it was given for. The plain token is never written to disk, shown, or logged, and is not kept in memory:
    /// each request decrypts it into a byte array that is cleared once the request header is built.
    /// </summary>
    static class TokenStore
    {
        // Fixed, public entropy: ties the blob to this program as well as to the Windows user.
        /// <summary>Which credential: the read-only viewer token or the interactive one. Each has its own file, DPAPI entropy and blob header.</summary>
        public sealed class Kind
        {
            public Func<string> Path;
            public byte[] Entropy;
            public string Magic;
        }
        public static readonly Kind ReadOnly = new Kind { Path = () => Paths.Token, Entropy = Encoding.UTF8.GetBytes("MissionControlCompanion token v1"), Magic = TokenBinding.Magic };
        public static readonly Kind Interactive = new Kind { Path = () => Paths.Interactive, Entropy = Encoding.UTF8.GetBytes("MissionControlCompanion interactive v1"), Magic = TokenBinding.InteractiveMagic };

        static string UserSid { get { using (var id = WindowsIdentity.GetCurrent()) return id.User == null ? null : id.User.Value; } }

        /// <summary>
        /// Makes sure the folder is private to this user. A folder we own is tightened (inheritance off; this user and
        /// SYSTEM only). Returns null when safe, otherwise a fixed reason; the token is then neither stored nor read.
        /// </summary>
        public static string SecureFolder()
        {
            try
            {
                string user = UserSid;
                if (!Directory.Exists(Paths.Folder))
                {
                    Directory.CreateDirectory(Paths.Folder, PrivateDirectory(user));
                }
                string problem = Inspect(user);
                if (problem == null) return null;
                var ds = Directory.GetAccessControl(Paths.Folder, AccessControlSections.Owner);
                var owner = ds.GetOwner(typeof(SecurityIdentifier)) as SecurityIdentifier;
                if (owner == null || !FolderSafety.MayTighten(owner.Value, user)) return problem;
                Directory.SetAccessControl(Paths.Folder, PrivateDirectory(user));
                return Inspect(user);
            }
            catch (Exception e)
            {
                Log.Write("Could not check the companion folder's permissions (" + Log.Category(e) + ").");
                return "The companion's folder permissions could not be checked.";
            }
        }

        static DirectorySecurity PrivateDirectory(string userSid)
        {
            var ds = new DirectorySecurity();
            ds.SetAccessRuleProtection(true, false);
            var inherit = InheritanceFlags.ContainerInherit | InheritanceFlags.ObjectInherit;
            ds.AddAccessRule(new FileSystemAccessRule(new SecurityIdentifier(userSid), FileSystemRights.FullControl, inherit, PropagationFlags.None, AccessControlType.Allow));
            ds.AddAccessRule(new FileSystemAccessRule(new SecurityIdentifier(FolderSafety.SystemSid), FileSystemRights.FullControl, inherit, PropagationFlags.None, AccessControlType.Allow));
            return ds;
        }

        static string Inspect(string user)
        {
            var ds = Directory.GetAccessControl(Paths.Folder, AccessControlSections.Access | AccessControlSections.Owner);
            var owner = ds.GetOwner(typeof(SecurityIdentifier)) as SecurityIdentifier;
            var aces = new List<AceInfo>();
            foreach (FileSystemAccessRule rule in ds.GetAccessRules(true, true, typeof(SecurityIdentifier)))
            {
                var r = rule.FileSystemRights;
                bool read = (r & (FileSystemRights.ReadData | FileSystemRights.FullControl | FileSystemRights.Modify | FileSystemRights.Read | FileSystemRights.TakeOwnership | FileSystemRights.ChangePermissions)) != 0;
                aces.Add(new AceInfo(rule.IdentityReference.Value, rule.AccessControlType == AccessControlType.Allow, read));
            }
            return FolderSafety.Problem(owner == null ? null : owner.Value, aces, user);
        }

        public static bool Exists { get { return File.Exists(Paths.Token); } }
        public static bool Has(Kind k) { return File.Exists(k.Path()); }

        /// <summary>
        /// Stores the token bound to the origin of the given address: written to a new, uniquely named file that only this
        /// user can read, then swapped in atomically (File.Replace), so the old token stays until the new one is committed.
        /// </summary>
        public static void Save(string url, string token) { Save(url, token, ReadOnly); }

        public static void Save(string url, string token, Kind k)
        {
            var origin = TokenBinding.Origin(url);
            if (origin == null) throw new ArgumentException("address");
            var problem = SecureFolder();
            if (problem != null) throw new UnauthorizedAccessException(problem);
            // Each store takes only its own kind of credential.
            if ((k == Interactive) != InteractiveToken.LooksValid(token)) throw new ArgumentException("token");
            byte[] payload = TokenBinding.Pack(origin, token, k.Magic), blob;
            try { blob = ProtectedData.Protect(payload, k.Entropy, DataProtectionScope.CurrentUser); }
            finally { Array.Clear(payload, 0, payload.Length); }
            string user = UserSid;
            var fs = new FileSecurity();
            fs.SetAccessRuleProtection(true, false);
            fs.AddAccessRule(new FileSystemAccessRule(new SecurityIdentifier(user), FileSystemRights.FullControl, AccessControlType.Allow));
            fs.AddAccessRule(new FileSystemAccessRule(new SecurityIdentifier(FolderSafety.SystemSid), FileSystemRights.FullControl, AccessControlType.Allow));
            var tmp = Path.Combine(Paths.Folder, "token." + Guid.NewGuid().ToString("N") + ".tmp");
            try
            {
                using (var f = new FileStream(tmp, FileMode.CreateNew, FileSystemRights.Write, FileShare.None, 4096, FileOptions.WriteThrough, fs))
                    f.Write(blob, 0, blob.Length);
                var dest = k.Path();
                if (File.Exists(dest)) File.Replace(tmp, dest, null, true);
                else File.Move(tmp, dest);
                File.SetAccessControl(dest, fs);
            }
            finally
            {
                try { if (File.Exists(tmp)) File.Delete(tmp); } catch (IOException) { } catch (UnauthorizedAccessException) { }
            }
        }

        /// <summary>The decrypted payload, or null. The caller clears it.</summary>
        static byte[] Payload(Kind k)
        {
            try
            {
                if (!File.Exists(k.Path())) return null;
                return ProtectedData.Unprotect(File.ReadAllBytes(k.Path()), k.Entropy, DataProtectionScope.CurrentUser);
            }
            catch (CryptographicException) { Log.Write("The stored token could not be decrypted for this Windows user; ignoring it."); return new byte[0]; }
            catch (IOException) { return new byte[0]; }
            catch (UnauthorizedAccessException) { return new byte[0]; }
        }

        /// <summary>Why the stored token cannot be used for this address, or null when it can.</summary>
        public static string CheckFor(string url) { return CheckFor(url, ReadOnly); }

        public static string CheckFor(string url, Kind k)
        {
            var folder = SecureFolder();
            if (folder != null) return folder + " The token is not used until that is fixed.";
            var p = Payload(k);
            try { return TokenBinding.Check(p, url, k.Magic); }
            finally { if (p != null) Array.Clear(p, 0, p.Length); }
        }

        /// <summary>Reads the token for one request: a new byte array, only if bound to exactly this origin. Caller clears it.</summary>
        public static byte[] ReadFor(string origin) { return ReadFor(origin, ReadOnly); }

        public static byte[] ReadFor(string origin, Kind k)
        {
            var folder = SecureFolder();
            if (folder != null) return null;
            var p = Payload(k);
            try { return TokenBinding.TokenBytesFor(p, origin, k.Magic); }
            finally { if (p != null) Array.Clear(p, 0, p.Length); }
        }

        /// <summary>The origin the stored token belongs to, or null.</summary>
        public static string StoredOrigin() { return StoredOrigin(ReadOnly); }

        public static string StoredOrigin(Kind k)
        {
            var p = Payload(k);
            try { return TokenBinding.OriginOf(p, k.Magic); }
            finally { if (p != null) Array.Clear(p, 0, p.Length); }
        }

        public static void Forget() { Forget(ReadOnly); }

        public static void Forget(Kind k)
        {
            if (File.Exists(k.Path())) File.Delete(k.Path());
        }
    }

    /// <summary>
    /// Polls Mission Control's read-only endpoint, GET /api/v1/office/companion, with the stored token as a bearer
    /// credential. The rules live in FeedMachine and the request ownership in FeedLoop (both tested); this class only adds
    /// the WinForms timer and the UI-thread marshalling.
    /// </summary>
    sealed class FeedClient : IDisposable
    {
        readonly Control ui;
        readonly Timer timer = new Timer();
        readonly FeedLoop loop;
        readonly System.Diagnostics.Stopwatch clock = System.Diagnostics.Stopwatch.StartNew();
        public event Action Changed;

        public FeedClient(Control ui)
        {
            this.ui = ui;
            try { ServicePointManager.SecurityProtocol = SecurityProtocolType.Tls12 | (SecurityProtocolType)12288; }
            catch (NotSupportedException) { ServicePointManager.SecurityProtocol = SecurityProtocolType.Tls12; }
            loop = new FeedLoop(
                a => { if (!ui.IsDisposed) { try { ui.BeginInvoke(a); } catch (InvalidOperationException) { } } },
                seconds => { timer.Stop(); if (seconds >= 0) { timer.Interval = Math.Max(1000, seconds * 1000); timer.Start(); } },
                Log.Write,
                () => clock.ElapsedMilliseconds,
                () => (long)(DateTime.UtcNow - new DateTime(1970, 1, 1, 0, 0, 0, DateTimeKind.Utc)).TotalMilliseconds,
                null);
            loop.Changed += delegate { if (Changed != null) Changed(); };
            timer.Tick += delegate { timer.Stop(); loop.Poll(); };
        }

        public FeedState State { get { return loop.State; } }
        public bool Connected { get { return loop.Machine.Connected; } }
        public int RequestsStarted { get { return loop.Started; } }

        /// <summary>(Re)starts from the current settings and token. Demo mode when either is missing or they do not match.</summary>
        public void Configure(CompanionConfig cfg, bool demoOnly)
        {
            string why = demoOnly ? null : TokenStore.CheckFor(cfg.MissionControlUrl);
            Func<string, byte[]> source = demoOnly || why != null ? null : (Func<string, byte[]>)TokenStore.ReadFor;
            loop.Configure(cfg.MissionControlUrl, source, why, demoOnly, cfg.PollSeconds);
        }

        public void Suspend() { loop.Suspend(); }
        public void Resume() { loop.Resume(); }
        public void CheckAge() { loop.CheckAge(); }

        public void Dispose()
        {
            loop.Dispose();
            timer.Stop();
            timer.Dispose();
        }
    }
}
