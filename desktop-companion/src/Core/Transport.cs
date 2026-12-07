using System;
using System.Diagnostics;
using System.IO;
using System.Net;
using System.Text;
using System.Threading;

namespace MissionControlCompanion.Core
{
    /// <summary>
    /// A token belongs to one Mission Control origin (scheme, host and port). The origin is stored inside the
    /// DPAPI-protected blob with the token, and the token is only ever released for, and sent to, that origin.
    /// </summary>
    public static class TokenBinding
    {
        const string Magic = "MCC-TOKEN-1";

        /// <summary>"https://host:443" form, lower case, explicit port. Null when the URL is not usable.</summary>
        public static string Origin(string url)
        {
            if (CompanionConfig.CheckUrl(url) != null) return null;
            var u = new Uri(url);
            return u.Scheme.ToLowerInvariant() + "://" + u.Host.ToLowerInvariant() + ":" + u.Port;
        }

        public static string Pack(string origin, string token)
        {
            if (origin == null || origin.IndexOf('\n') >= 0) throw new ArgumentException("origin");
            if (!CompanionConfig.TokenLooksValid(token)) throw new ArgumentException("token");
            return Magic + "\n" + origin + "\n" + token;
        }

        public static bool Unpack(string payload, out string origin, out string token)
        {
            origin = null; token = null;
            if (payload == null) return false;
            var parts = payload.Split('\n');
            if (parts.Length != 3 || parts[0] != Magic || !CompanionConfig.TokenLooksValid(parts[2])) return false;
            origin = parts[1];
            token = parts[2];
            return origin.Length > 0;
        }

        /// <summary>The stored token, only if it was stored for the configured address's origin. Otherwise null and why.</summary>
        public static string TokenFor(string payload, string configuredUrl, out string why)
        {
            why = null;
            if (payload == null) { why = "No Mission Control token is stored yet."; return null; }
            string origin, token;
            if (!Unpack(payload, out origin, out token)) { why = "The stored token is in an old or unreadable form; enter it again."; return null; }
            var want = Origin(configuredUrl);
            if (want == null) { why = CompanionConfig.CheckUrl(configuredUrl); return null; }
            if (origin != want) { why = "The stored token was given for a different Mission Control address, so it is not used. Enter a token for this address."; return null; }
            return token;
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

    /// <summary>One request, stamped with the configuration generation it was started under.</summary>
    public sealed class FetchTicket
    {
        public int Generation;
        public string Url;
        /// <summary>The origin the token is bound to. The request is refused if the URL's origin differs.</summary>
        public string Origin;
        public string Token;
    }

    /// <summary>The companion's only network call: one GET, with a deadline for the whole request, cancellable.</summary>
    public static class Transport
    {
        public const int DefaultDeadlineMs = 10000;

        public static FetchResult Fetch(FetchTicket t, int deadlineMs, CancellationToken cancel)
        {
            var r = new FetchResult();
            if (t == null || t.Origin == null || TokenBinding.Origin(t.Url) != t.Origin) { r.Error = FetchError.OriginMismatch; return r; }
            var clock = Stopwatch.StartNew();
            HttpWebRequest req;
            try { req = (HttpWebRequest)WebRequest.Create(t.Url); }
            catch (Exception) { r.Error = FetchError.Network; return r; }
            req.Method = "GET";
            req.Accept = "application/json";
            req.UserAgent = "MissionControlCompanion/0.1";
            req.AllowAutoRedirect = false; // never carry the token to another address
            req.Timeout = deadlineMs;
            req.ReadWriteTimeout = deadlineMs;
            req.KeepAlive = false;
            if (req.RequestUri.IsLoopback) req.Proxy = null;
            req.Headers[HttpRequestHeader.Authorization] = "Bearer " + t.Token;
            req.Headers["x-mc-request"] = "1";
            using (var cts = CancellationTokenSource.CreateLinkedTokenSource(cancel))
            {
                cts.CancelAfter(deadlineMs);
                using (cts.Token.Register(() => { try { req.Abort(); } catch (Exception) { } }))
                {
                    try
                    {
                        using (var resp = (HttpWebResponse)req.GetResponse())
                        {
                            r.Status = (int)resp.StatusCode;
                            if (r.Status != 200) { r.Error = FetchError.HttpStatus; return r; }
                            using (var stream = resp.GetResponseStream())
                            using (var body = new MemoryStream())
                            {
                                // The byte cap equals the character cap, so a body over it is refused without decoding.
                                var chunk = new byte[8192];
                                int got;
                                while ((got = stream.Read(chunk, 0, chunk.Length)) > 0)
                                {
                                    body.Write(chunk, 0, got);
                                    if (body.Length > FeedParser.MaxChars) { r.Error = FetchError.TooLarge; return r; }
                                    if (clock.ElapsedMilliseconds > deadlineMs) { r.Error = cancel.IsCancellationRequested ? FetchError.Cancelled : FetchError.Timeout; return r; }
                                }
                                string text;
                                try { text = new UTF8Encoding(false, true).GetString(body.GetBuffer(), 0, (int)body.Length); }
                                catch (ArgumentException) { r.Error = FetchError.Unreadable; return r; }
                                try { r.Snapshot = FeedParser.Parse(text); }
                                catch (FormatException) { r.Error = FetchError.Unreadable; }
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
                    catch (IOException) { r.Error = cancel.IsCancellationRequested ? FetchError.Cancelled : cts.IsCancellationRequested ? FetchError.Timeout : FetchError.Network; }
                    catch (ObjectDisposedException) { r.Error = cancel.IsCancellationRequested ? FetchError.Cancelled : FetchError.Timeout; }
                    catch (Exception) { r.Error = FetchError.Network; }
                }
            }
            return r;
        }
    }
}
