using System;
using System.Diagnostics;
using System.IO;
using System.Net;
using System.Text;
using System.Threading;
using System.Threading.Tasks;

namespace MissionControlCompanion.Core
{
    /// <summary>
    /// A token belongs to one Mission Control origin (scheme, host and port). The origin is stored inside the
    /// DPAPI-protected blob with the token ("MCC-TOKEN-1\n&lt;origin&gt;\n&lt;token&gt;", ASCII), and the token is only ever
    /// released for, and sent to, that origin. The token part is handled as bytes so it can be cleared after use.
    /// </summary>
    public static class TokenBinding
    {
        /// <summary>The read-only viewer token's blob. The interactive credential has its own, so neither can be read as the other.</summary>
        public const string Magic = "MCC-TOKEN-1";
        public const string InteractiveMagic = "MCC-INTERACTIVE-1";

        /// <summary>"https://host:443" form, lower case ASCII host, explicit port. Null when the URL is not usable.</summary>
        public static string Origin(string url)
        {
            var a = McAddress.Parse(url);
            return a == null ? null : a.Origin;
        }

        public static byte[] Pack(string origin, string token, string magic = Magic)
        {
            if (origin == null || origin.IndexOf('\n') >= 0 ) throw new ArgumentException("origin");
            if (!CompanionConfig.TokenLooksValid(token)) throw new ArgumentException("token");
            return Encoding.ASCII.GetBytes(magic + "\n" + origin + "\n" + token);
        }

        

        /// <summary>Splits a payload; the token comes back as a new byte array the caller must clear. False when malformed.</summary>
        public static bool Unpack(byte[] payload, out string origin, out byte[] token, string magic = Magic)
        {
            origin = null; token = null;
            if (payload == null) return false;
            int a = Array.IndexOf(payload, (byte)'\n');
            int b = a < 0 ? -1 : Array.IndexOf(payload, (byte)'\n', a + 1);
            if (a < 0 || b < 0 || Array.IndexOf(payload, (byte)'\n', b + 1) >= 0) return false;
            if (Encoding.ASCII.GetString(payload, 0, a) != magic) return false;
            for (int i = a + 1; i < b; i++) if (payload[i] < 0x21 || payload[i] > 0x7e) return false;
            var o = Encoding.ASCII.GetString(payload, a + 1, b - a - 1);
            int n = payload.Length - b - 1;
            if (o.Length == 0 || n < 20 || n > 256) return false;
            var t = new byte[n];
            Array.Copy(payload, b + 1, t, 0, n);
            foreach (var x in t)
                if (!((x >= (byte)'a' && x <= (byte)'z') || (x >= (byte)'A' && x <= (byte)'Z') || (x >= (byte)'0' && x <= (byte)'9') || x == (byte)'-' || x == (byte)'_' || x == (byte)'.'))
                { Array.Clear(t, 0, t.Length); return false; }
            origin = o;
            token = t;
            return true;
        }

        /// <summary>The origin a payload is bound to, or null. The token bytes are cleared at once.</summary>
        public static string OriginOf(byte[] payload, string magic = Magic)
        {
            string origin; byte[] token;
            if (!Unpack(payload, out origin, out token, magic)) return null;
            Array.Clear(token, 0, token.Length);
            return origin;
        }

        /// <summary>Why no token can be used for this address, or null when the stored one is bound to it.</summary>
        public static string Check(byte[] payload, string configuredUrl, string magic = Magic)
        {
            if (payload == null) return "No Mission Control token is stored yet.";
            var stored = OriginOf(payload, magic);
            if (stored == null) return "The stored token is in an old or unreadable form; enter it again.";
            var want = Origin(configuredUrl);
            if (want == null) return CompanionConfig.CheckUrl(configuredUrl);
            if (stored != want) return "The stored token was given for a different Mission Control address, so it is not used. Enter a token for this address.";
            return null;
        }

        /// <summary>The token bytes, only if the payload is bound to exactly this origin; otherwise null. Caller clears them.</summary>
        public static byte[] TokenBytesFor(byte[] payload, string origin, string magic = Magic)
        {
            string stored; byte[] token;
            if (origin == null || !Unpack(payload, out stored, out token, magic)) return null;
            if (stored == origin) return token;
            Array.Clear(token, 0, token.Length);
            return null;
        }
    }

    /// <summary>Fixed error categories. Nothing from the response body ever travels with them.</summary>
    public enum FetchError { None, Timeout, Network, Cancelled, HttpStatus, Unreadable, TooLarge, OriginMismatch }

    public sealed class FetchResult
    {
        public int Status;
        public FeedSnapshot Snapshot;
        public FetchError Error;
    }

    /// <summary>
    /// One request, stamped with the configuration generation it was started under. It never holds the token itself:
    /// TokenSource decrypts it (DPAPI) into a fresh byte array for this one request, which is cleared once the header is
    /// built. Null bytes mean the stored token is gone or no longer bound to this origin.
    /// </summary>
    public sealed class FetchTicket
    {
        public int Generation;
        /// <summary>The full request URI, built from the parsed address (never by joining text).</summary>
        public Uri Endpoint;
        /// <summary>The origin the token is bound to. The request is refused if the endpoint's origin differs.</summary>
        public string Origin;
        public Func<string, byte[]> TokenSource;
    }

    /// <summary>
    /// The companion's only network call: one GET, with a deadline for the whole request (DNS, connect, headers and
    /// body), cancellable, using asynchronous I/O. Proxies are never used for it: a proxy that inspects TLS could read the
    /// bearer header. A locally trusted certificate authority can still intercept TLS; key pinning is not done (see the
    /// README's open risks).
    /// </summary>
    public static class Transport
    {
        public const int DefaultDeadlineMs = 10000;

        /// <summary>Synchronous form for tests and tools: runs the asynchronous fetch on the pool and waits for it.</summary>
        public static FetchResult Fetch(FetchTicket t, int deadlineMs, CancellationToken cancel)
        {
            return Task.Run(() => FetchAsync(t, deadlineMs, cancel)).Result;
        }

        static bool TokenBytesValid(byte[] b)
        {
            if (b == null || b.Length < 20 || b.Length > 256) return false;
            foreach (var x in b)
                if (!((x >= (byte)'a' && x <= (byte)'z') || (x >= (byte)'A' && x <= (byte)'Z') || (x >= (byte)'0' && x <= (byte)'9') || x == (byte)'-' || x == (byte)'_' || x == (byte)'.')) return false;
            return true;
        }

        public static async Task<FetchResult> FetchAsync(FetchTicket t, int deadlineMs, CancellationToken cancel)
        {
            var r = new FetchResult();
            var target = t == null ? null : McAddress.Of(t.Endpoint);
            // The final URI is checked against the bound origin before the token is read or any connection is made.
            if (target == null || t.Origin == null || target.Origin != t.Origin || t.TokenSource == null) { r.Error = FetchError.OriginMismatch; return r; }
            if (cancel.IsCancellationRequested) { r.Error = FetchError.Cancelled; return r; }
            var clock = Stopwatch.StartNew();
            HttpWebRequest req;
            try { req = (HttpWebRequest)WebRequest.Create(t.Endpoint); }
            catch (Exception) { r.Error = FetchError.Network; return r; }
            req.Method = "GET";
            req.Accept = "application/json";
            req.UserAgent = "MissionControlCompanion/0.2";
            req.AllowAutoRedirect = false; // never carry the token to another address
            req.Timeout = deadlineMs;
            req.ReadWriteTimeout = deadlineMs;
            req.KeepAlive = false;
            req.Proxy = null; // never through a proxy, for any address
            req.Headers["x-mc-request"] = "1";
            byte[] token = null;
            try
            {
                token = t.TokenSource(target.Origin);
                // The read-only feed never sends an interactive credential, even if one were handed to it.
                if (!TokenBytesValid(token) || InteractiveToken.IsInteractive(token)) { r.Error = FetchError.OriginMismatch; return r; }
                // .NET needs the header as a string; that copy (and the HTTP stack's own) cannot be wiped. See README.
                req.Headers[HttpRequestHeader.Authorization] = "Bearer " + Encoding.ASCII.GetString(token);
            }
            catch (Exception) { r.Error = FetchError.OriginMismatch; return r; }
            finally { if (token != null) Array.Clear(token, 0, token.Length); }
            using (var cts = CancellationTokenSource.CreateLinkedTokenSource(cancel))
            {
                cts.CancelAfter(deadlineMs);
                using (cts.Token.Register(() => { try { req.Abort(); } catch (Exception) { } }))
                {
                    try
                    {
                        using (var resp = (HttpWebResponse)await req.GetResponseAsync().ConfigureAwait(false))
                        {
                            r.Status = (int)resp.StatusCode;
                            if (r.Status != 200) { r.Error = FetchError.HttpStatus; return r; }
                            using (var stream = resp.GetResponseStream())
                            using (var body = new MemoryStream())
                            {
                                // The byte cap equals the character cap, so a body over it is refused without decoding.
                                var chunk = new byte[8192];
                                int got;
                                while ((got = await stream.ReadAsync(chunk, 0, chunk.Length, cts.Token).ConfigureAwait(false)) > 0)
                                {
                                    body.Write(chunk, 0, got);
                                    if (body.Length > FeedParser.MaxChars) { r.Error = FetchError.TooLarge; return r; }
                                    if (cts.IsCancellationRequested || clock.ElapsedMilliseconds > deadlineMs) return Late(r, cancel);
                                }
                                string text;
                                try { text = new UTF8Encoding(false, true).GetString(body.GetBuffer(), 0, (int)body.Length); }
                                catch (ArgumentException) { r.Error = FetchError.Unreadable; return r; }
                                FeedSnapshot snap;
                                try { snap = FeedParser.Parse(text); }
                                catch (FormatException) { r.Error = FetchError.Unreadable; return r; }
                                // Published only if still inside the deadline and not cancelled meanwhile.
                                if (cts.IsCancellationRequested || clock.ElapsedMilliseconds > deadlineMs) return Late(r, cancel);
                                r.Snapshot = snap;
                                return r;
                            }
                        }
                    }
                    catch (WebException e)
                    {
                        var resp = e.Response as HttpWebResponse;
                        if (resp != null) { r.Status = (int)resp.StatusCode; resp.Close(); r.Error = FetchError.HttpStatus; }
                        else if (cancel.IsCancellationRequested) r.Error = FetchError.Cancelled;
                        else if (e.Status == WebExceptionStatus.Timeout || e.Status == WebExceptionStatus.RequestCanceled || cts.IsCancellationRequested) r.Error = FetchError.Timeout;
                        else r.Error = FetchError.Network;
                    }
                    catch (OperationCanceledException) { return Late(r, cancel); }
                    catch (IOException) { r.Error = cancel.IsCancellationRequested ? FetchError.Cancelled : cts.IsCancellationRequested ? FetchError.Timeout : FetchError.Network; }
                    catch (ObjectDisposedException) { r.Error = cancel.IsCancellationRequested ? FetchError.Cancelled : FetchError.Timeout; }
                    catch (Exception) { r.Error = FetchError.Network; }
                }
            }
            return r;
        }

        static FetchResult Late(FetchResult r, CancellationToken cancel)
        {
            r.Snapshot = null;
            r.Error = cancel.IsCancellationRequested ? FetchError.Cancelled : FetchError.Timeout;
            return r;
        }
    }
}
