using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Net.Sockets;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using MissionControlCompanion.Core;

namespace MissionControlCompanion.Tests
{
    /// <summary>
    /// The interactive client (Ozo chat and approvals) against a local FIXTURE server on 127.0.0.1. Every reply here is a
    /// FIXTURE shaped like docs/COMPANION-API.md on the viewer-device-token branch, not Mission Control output. Credentials
    /// are assembled at run time and are not real.
    /// </summary>
    static partial class Program
    {
        const string HostA = "0123456789abcdef", HostB = "fedcba9876543210";

        /// <summary>A credential in the contract's shape: mcc1.&lt;host&gt;.cc-&lt;16 hex&gt;.&lt;43 base64url&gt;.</summary>
        static string Cred(string host, char fill) { return "mcc" + "1." + host + ".cc-" + new string('7', 16) + "." + new string(fill, 43); }

        static Func<string, byte[]> CredSrc(string cred) { return origin => Encoding.ASCII.GetBytes(cred); }

        static string C(int code) { return ((char)code).ToString(); }

        static T Done<T>(Task<T> t)
        {
            if (!t.Wait(15000)) throw new TimeoutException("the call did not finish");
            return t.Result;
        }

        static readonly string V1 = new string('a', 64), V2 = new string('b', 64);

        // ---------- the fixture server ----------

        sealed class Req
        {
            public string Method, Target, Path, Query, Head, Body;
            public string Header(string name)
            {
                foreach (var line in Head.Split('\n'))
                {
                    int i = line.IndexOf(':');
                    if (i > 0 && line.Substring(0, i).Trim().Equals(name, StringComparison.OrdinalIgnoreCase)) return line.Substring(i + 1).Trim();
                }
                return null;
            }
        }

        /// <summary>One request per connection (the client sends Connection: close), each on its own thread, all recorded.</summary>
        sealed class Fixture : IDisposable
        {
            readonly TcpListener listener;
            public readonly int Port;
            readonly List<Req> seen = new List<Req>();
            volatile bool stop;

            public Fixture(Action<Req, NetworkStream, Fixture> route)
            {
                listener = new TcpListener(System.Net.IPAddress.Loopback, 0);
                listener.Start();
                Port = ((System.Net.IPEndPoint)listener.LocalEndpoint).Port;
                var accept = new Thread(() =>
                {
                    while (!stop)
                    {
                        TcpClient c;
                        try { c = listener.AcceptTcpClient(); } catch (Exception) { return; }
                        var worker = new Thread(() =>
                        {
                            try
                            {
                                using (c)
                                {
                                    var s = c.GetStream();
                                    var r = Read(s);
                                    if (r == null) return;
                                    lock (seen) seen.Add(r);
                                    route(r, s, this);
                                }
                            }
                            catch (Exception) { }
                        });
                        worker.IsBackground = true;
                        worker.Start();
                    }
                });
                accept.IsBackground = true;
                accept.Start();
            }

            static Req Read(NetworkStream s)
            {
                var head = new MemoryStream();
                var one = new byte[1];
                while (true)
                {
                    if (s.Read(one, 0, 1) != 1) return null;
                    head.WriteByte(one[0]);
                    var n = head.Length;
                    var b = head.GetBuffer();
                    if (n >= 4 && b[n - 4] == '\r' && b[n - 3] == '\n' && b[n - 2] == '\r' && b[n - 1] == '\n') break;
                    if (n > 32 * 1024) return null;
                }
                var r = new Req { Head = Encoding.ASCII.GetString(head.ToArray()) };
                var first = r.Head.Substring(0, r.Head.IndexOf('\r')).Split(' ');
                r.Method = first[0];
                r.Target = first[1];
                int q = r.Target.IndexOf('?');
                r.Path = q < 0 ? r.Target : r.Target.Substring(0, q);
                r.Query = q < 0 ? "" : r.Target.Substring(q + 1);
                int len;
                var cl = r.Header("Content-Length");
                if (cl != null && int.TryParse(cl, out len) && len > 0)
                {
                    var body = new byte[len];
                    int got = 0;
                    while (got < len) { int k = s.Read(body, got, len - got); if (k <= 0) break; got += k; }
                    r.Body = Encoding.UTF8.GetString(body, 0, got);
                }
                return r;
            }

            public List<Req> Seen { get { lock (seen) return seen.ToList(); } }
            public string Url { get { return "http://127.0.0.1:" + Port; } }
            public void Dispose() { stop = true; listener.Stop(); }
        }

        static void Reply(Stream s, int status, string body, string extraHeaders)
        {
            var b = Encoding.UTF8.GetBytes(body ?? "");
            var head = "HTTP/1.1 " + status + " FIXTURE\r\nContent-Type: application/json; charset=utf-8\r\nContent-Length: " + b.Length + "\r\n" + (extraHeaders ?? "") + "Connection: close\r\n\r\n";
            var h = Encoding.ASCII.GetBytes(head);
            s.Write(h, 0, h.Length);
            s.Write(b, 0, b.Length);
        }

        static void StartStream(Stream s)
        {
            var h = Encoding.ASCII.GetBytes("HTTP/1.1 200 OK\r\nContent-Type: application/x-ndjson; charset=utf-8\r\nTransfer-Encoding: chunked\r\nConnection: close\r\n\r\n");
            s.Write(h, 0, h.Length);
        }

        static void Chunk(Stream s, byte[] data)
        {
            var h = Encoding.ASCII.GetBytes(data.Length.ToString("x") + "\r\n");
            s.Write(h, 0, h.Length);
            s.Write(data, 0, data.Length);
            s.Write(new byte[] { 13, 10 }, 0, 2);
            Thread.Sleep(20);
        }

        static void Chunk(Stream s, string text) { Chunk(s, Encoding.UTF8.GetBytes(text)); }

        static void EndStream(Stream s) { var e = Encoding.ASCII.GetBytes("0\r\n\r\n"); s.Write(e, 0, e.Length); }

        static string SessionBody(string host) { return "{\"hostId\":\"" + host + "\",\"credential\":{\"id\":\"cc-7777777777777777\",\"name\":\"FIXTURE desk\",\"expiresAt\":1765100000000},\"scopes\":[\"chat\",\"approvals\"]}"; }

        static string ApprovalsBody()
        {
            return "{\"approvals\":[" +
                "{\"id\":\"ap-1\",\"action\":\"run\",\"requestedAt\":1765100000000,\"expiresAt\":1765103600000,\"version\":\"" + V1 + "\",\"task\":{\"id\":\"t-1\",\"agentId\":\"claude\",\"title\":\"FIXTURE: tidy the docs\",\"state\":\"awaiting_approval\",\"stateNote\":\"Waiting for you\",\"attempt\":1,\"input\":\"FIXTURE brief\",\"inputTruncated\":false,\"kind\":\"task\",\"route\":\"worker-codex / default\",\"params\":\"{\\\"project\\\":\\\"site\\\"}\",\"paramsTruncated\":false}}," +
                "{\"id\":\"ap-2\",\"action\":\"run\",\"requestedAt\":1765100000000,\"expiresAt\":1765103600000,\"version\":\"" + V2 + "\",\"task\":{\"id\":\"t-2\",\"agentId\":\"chatgpt\",\"title\":\"FIXTURE: second\",\"state\":\"queued\",\"stateNote\":\"\",\"attempt\":2,\"input\":\"x\",\"inputTruncated\":true}}" +
                "]}";
        }

        /// <summary>A client on the fixture, already connected (its session answered with host A).</summary>
        static InteractiveClient Connect(Fixture f, string cred, Func<long> clock)
        {
            var c = new InteractiveClient(McAddress.Parse(f.Url), CredSrc(cred), clock);
            var s = Done(c.ConnectAsync(CancellationToken.None));
            True(s.Ok && c.Ready, "connected to the fixture (" + s.Problem + ")");
            return c;
        }

        // ---------- credential shape and storage ----------

        static void Test_Interactive_CredentialShape()
        {
            var good = Cred(HostA, 'x');
            Eq(85, good.Length, "85 characters, as the contract says");
            True(InteractiveToken.LooksValid(good), "the contract's shape is accepted");
            Eq(HostA, InteractiveToken.HostIdOf(Encoding.ASCII.GetBytes(good)), "host id read from the bytes");
            True(InteractiveToken.LooksValid(Cred(HostA, '_')) && InteractiveToken.LooksValid(Cred(HostA, '-')), "base64url secret");
            True(!InteractiveToken.LooksValid(Cred("0123456789ABCDEF", 'x')), "upper-case hex refused");
            True(!InteractiveToken.LooksValid(good.Substring(0, 84)), "one short refused");
            True(!InteractiveToken.LooksValid(good + "x"), "one long refused");
            True(!InteractiveToken.LooksValid(good.Replace(".cc-", ".cd-")), "credential id prefix checked");
            True(!InteractiveToken.LooksValid(Cred(HostA, '+')), "base64 (not url) refused");
            True(!InteractiveToken.LooksValid(good.Substring(0, 84) + C(0xE9)), "non-ASCII refused");
            True(!InteractiveToken.LooksValid(Tok('a')), "a read-only viewer token is not an interactive credential");
            True(!InteractiveToken.LooksValid(null) && !InteractiveToken.LooksValid(""), "nothing");
            True(InteractiveToken.IsInteractive(Encoding.ASCII.GetBytes("mcc" + "1.anything")), "anything starting mcc1. is treated as interactive");
            Eq(null, InteractiveToken.HostIdOf(Encoding.ASCII.GetBytes(Tok('a'))), "no host id for other tokens");
        }

        static void Test_Interactive_StoredApartFromTheViewerToken()
        {
            const string origin = "https://mission.example:443";
            var cred = Cred(HostA, 's');
            var inter = TokenBinding.Pack(origin, cred, TokenBinding.InteractiveMagic);
            var view = TokenBinding.Pack(origin, Tok('v'));
            Eq(cred, Encoding.ASCII.GetString(TokenBinding.TokenBytesFor(inter, origin, TokenBinding.InteractiveMagic)), "the interactive blob gives its credential");
            Eq(null, TokenBinding.TokenBytesFor(inter, origin), "but never when read as the viewer token");
            Eq(null, TokenBinding.TokenBytesFor(view, origin, TokenBinding.InteractiveMagic), "and the viewer token is never read as the interactive one");
            Eq(null, TokenBinding.Check(inter, "https://mission.example", TokenBinding.InteractiveMagic), "bound to its origin");
            True(TokenBinding.Check(inter, "https://other.example", TokenBinding.InteractiveMagic) != null, "refused for another origin");
            Eq(null, TokenBinding.TokenBytesFor(inter, "https://other.example:443", TokenBinding.InteractiveMagic), "and never released for it");
            True(TokenBinding.Check(inter, "https://mission.example") != null, "the read-only check does not accept the interactive blob");
        }

        static void Test_Interactive_ReadOnlyFeedNeverSendsTheCredential()
        {
            using (var srv = new TestServer(s => Send(s, "HTTP/1.1 200 OK\r\nContent-Length: 0\r\nConnection: close\r\n\r\n")))
            {
                var t = TicketFor(srv.Url);
                t.TokenSource = CredSrc(Cred(HostA, 'r'));
                var r = Transport.Fetch(t, 3000, CancellationToken.None);
                Eq(FetchError.OriginMismatch, r.Error, "the read-only transport refuses an interactive credential");
                Thread.Sleep(150);
                Eq(0, srv.Hits, "and makes no connection");
            }
        }

        static void Test_Interactive_TransportRefusesViewerTokensAndOtherRoutes()
        {
            using (var f = new Fixture((r, s, me) => Reply(s, 200, SessionBody(HostA), null)))
            {
                var viewer = new InteractiveClient(McAddress.Parse(f.Url), TokSrc('a'), null);
                Eq(ApiProblem.OriginMismatch, Done(viewer.ConnectAsync(CancellationToken.None)).Problem, "a viewer token is never sent to the interactive routes");
                var a = McAddress.Parse(f.Url);
                Func<string, string, string, string, ApiProblem> call = (method, path, query, origin) =>
                    Done(ApiTransport.SendAsync(new ApiCall { Address = a, Origin = origin ?? a.Origin, Method = method, Path = path, Query = query, TokenSource = CredSrc(Cred(HostA, 'x')) }, CancellationToken.None)).Problem;
                Eq(ApiProblem.RouteRefused, call("GET", "/api/v1/office/companion", null, null), "only /api/v1/companion/*");
                Eq(ApiProblem.RouteRefused, call("GET", "/api/v1/companion/../office", null, null), "no parent steps");
                Eq(ApiProblem.RouteRefused, call("GET", "/api/v1/companion//x", null, null), "no empty segments");
                Eq(ApiProblem.RouteRefused, call("DELETE", "/api/v1/companion/ozo/conversations/c-1", null, null), "GET and POST only");
                Eq(ApiProblem.RouteRefused, call("GET", "/api/v1/companion/session", "q=a b", null), "query characters checked");
                Eq(ApiProblem.RouteRefused, call("GET", "/api/v1/companion/session", "x=1#y", null), "no fragment");
                Eq(ApiProblem.OriginMismatch, call("GET", "/api/v1/companion/session", null, "https://mission.example:443"), "the credential's origin must be the request's");
                Thread.Sleep(150);
                Eq(0, f.Seen.Count, "none of these reached the server");
                Eq(ApiProblem.None, call("GET", "/api/v1/companion/session", null, null), "control: a proper call goes through");
            }
        }

        // ---------- untrusted text and parsing ----------

        static void Test_Interactive_UntrustedTextIsCleanedAndCapped()
        {
            string bidi = C(0x202E), zw = C(0x200B), iso = C(0x2066), bom = C(0xFEFF), ls = C(0x2028), bell = C(7), esc = C(27);
            Eq("abcd\ne", UntrustedText.Block("a" + bidi + "b" + zw + "c" + bell + "d\r\ne", 100), "direction overrides, zero-width and control characters removed");
            Eq("abcde", UntrustedText.Block(iso + "a" + bom + "b" + ls + "c" + esc + "[31md" + C(0x2069) + "e", 100).Replace("[31m", ""), "isolates, BOM, line separators, escapes removed");
            Eq("a b c", UntrustedText.Line("a\nb\tc", 100), "one line");
            Eq("ab", UntrustedText.Line("a" + C(0xD800) + "b", 100), "an unpaired surrogate removed");
            Eq(2, UntrustedText.Line(C(0xD83D) + C(0xDE00), 100).Length, "a proper pair kept");
            var capped = UntrustedText.Block(new string('x', 50), 10);
            Eq(10, capped.Length, "capped");
            True(capped.EndsWith(UntrustedText.Ellipsis), "and marked");
            Eq("xxxxxxxx" + UntrustedText.Ellipsis, UntrustedText.Line("xxxxxxxx" + C(0xD83D) + C(0xDE00) + "yyy", 10), "the cap never splits a pair");
            Eq("", UntrustedText.Block(null, 10), "null is empty");
        }

        static void Test_Interactive_ParsesFixturesShapedLikeTheContract()
        {
            var s = CompanionParse.Session("{\"hostId\":\"" + HostA + "\",\"credential\":{\"id\":\"cc-7777777777777777\",\"name\":\"FIXTURE" + C(0x202E) + " desk\",\"expiresAt\":1765100000000},\"scopes\":[\"chat\",\"approvals\",\"other\"]}");
            Eq(HostA, s.HostId, "host id");
            Eq("cc-7777777777777777", s.CredentialId, "credential id");
            Eq("FIXTURE desk", s.Name, "name cleaned");
            True(s.Chat && s.Approvals, "scopes");
            Throws<FormatException>(() => CompanionParse.Session("{\"credential\":{}}"), "a session without a host id is refused");
            Throws<FormatException>(() => CompanionParse.Session("{\"hostId\":\"0123456789ABCDEF\"}"), "a malformed host id is refused");
            Throws<FormatException>(() => CompanionParse.Session("[1]"), "not an object");

            var longTitle = new string('T', 500);
            var list = CompanionParse.Approvals("{\"approvals\":[" +
                "{\"id\":\"ap-1\",\"action\":\"run\",\"version\":\"" + V1 + "\",\"requestedAt\":1765100000000,\"expiresAt\":99999999999999999,\"task\":{\"id\":\"t-1\",\"agentId\":\"claude\",\"title\":\"" + longTitle + "\",\"state\":\"deleted\",\"attempt\":-4,\"input\":\"line1\\nline2\",\"inputTruncated\":true,\"extra\":{\"x\":1}}}," +
                "{\"id\":\"ap-2\",\"version\":\"" + V1.ToUpperInvariant() + "\",\"task\":{}}," +
                "{\"id\":\"../ap-3\",\"version\":\"" + V1 + "\",\"task\":{}}," +
                "{\"id\":\"ap-4\",\"version\":\"" + V1 + "\"}," +
                "\"junk\"]}");
            Eq(1, list.Count, "rows without a valid id, version and task are left out");
            var a = list[0];
            Eq(CompanionParse.MaxTitle, a.Task.Title.Length, "title capped");
            Eq("unknown", a.Task.State, "an unknown state is not passed through");
            Eq(0, a.Task.Attempt, "attempt clamped");
            Eq(0L, a.ExpiresAt, "an absurd time is dropped");
            Eq("line1\nline2", a.Task.Input, "the brief keeps its lines");
            True(a.Task.InputTruncated, "truncation flag");
            Eq("", a.Task.Route, "an older host without a route: shown as nothing, not invented");
            var withRoute = CompanionParse.Approvals(ApprovalsBody())[0].Task;
            Eq("worker-codex / default", withRoute.Route, "the model route is read");
            Eq("{\"project\":\"site\"}", withRoute.Params, "the settings are read");
            Eq("task", withRoute.Kind, "the kind is read");
            True(withRoute.ShownInFull, "shown in full: may be granted here");
            True(!a.Task.ShownInFull, "a cut-short brief: refuse only, grant in Mission Control");
            Eq("1 min 59 s", TaskSummary.Duration(119000), "a time limit is never rounded down");
            Eq("10 min", TaskSummary.Duration(600000), "whole minutes");
            Eq("1 s", TaskSummary.Duration(1), "under a second reads as one second, not nothing");
            Throws<FormatException>(() => CompanionParse.Approvals("{\"nope\":[]}"), "no approvals array");

            var convs = CompanionParse.Conversations("{\"rows\":[{\"id\":\"c-1\",\"title\":\"FIXTURE chat\",\"updated_at\":1765100000000,\"model\":\"m\"},{\"id\":\"bad id\",\"title\":\"x\"}],\"next\":true}");
            Eq(1, convs.Rows.Count, "bad ids skipped");
            True(convs.Next, "next page");
            var turns = CompanionParse.Turns("{\"conversation\":{\"id\":\"c-1\",\"title\":\"t\"},\"rows\":[{\"id\":\"u-2\",\"prompt\":\"FIXTURE again\",\"reply\":\"FIXTURE reply\",\"status\":\"complete\",\"created_at\":1765100000001},{\"id\":\"u-1\",\"prompt\":\"p\",\"reply\":\"r\",\"status\":\"weird\"}],\"next\":false}");
            Eq(2, turns.Rows.Count, "turns");
            Eq("u-2", turns.Rows[0].Id, "newest first, as sent");
            Eq("unknown", turns.Rows[1].Status, "unknown status");
            Eq("c-1", turns.Conversation.Id, "conversation");

            Eq("accepted", CompanionParse.StreamLine("{\"type\":\"accepted\",\"id\":\"g-1\",\"contextOmitted\":0}").Type, "accepted");
            Eq("Hel", CompanionParse.StreamLine("{\"type\":\"delta\",\"text\":\"Hel\"}").Text, "delta");
            Eq("completed", CompanionParse.StreamLine("{\"type\":\"completed\"}").Type, "completed");
            Eq(null, CompanionParse.StreamLine("{\"type\":\"tool\",\"text\":\"x\"}"), "unknown event types dropped");
            Eq(null, CompanionParse.StreamLine("{\"type\":\"delta\"}"), "a delta without text dropped");
            Eq(null, CompanionParse.StreamLine("not json"), "junk dropped");
            var dup = CompanionParse.Duplicate("{\"id\":\"u-1\",\"status\":\"complete\",\"duplicate\":true}");
            Eq("duplicate", dup.Type, "duplicate");
            Eq("u-1", dup.Id, "with the turn id");
            Eq(null, CompanionParse.Duplicate("{\"id\":\"u-1\"}"), "only when flagged");

            Eq(ApiProblem.Stale, Problems.From(409, "stale"), "stale");
            Eq(ApiProblem.AlreadyDecided, Problems.From(409, "already_decided"), "already decided");
            Eq(ApiProblem.Unauthorised, Problems.From(401, "unauthorized"), "Ozo's spelling");
            Eq(ApiProblem.Unauthorised, Problems.From(401, "unauthorised"), "the companion's spelling");
            Eq(ApiProblem.Unauthorised, Problems.From(401, null), "401 without a body");
            Eq(ApiProblem.RateLimited, Problems.From(429, "something new"), "429 whatever the code");
            Eq(ApiProblem.HttpStatus, Problems.From(500, "made up"), "anything else is a status, the code is not kept");
            Eq(ApiProblem.OzoStorageFull, Problems.From(507, "ozo_storage_other"), "507 storage codes");
            True(Problems.NeedsRefresh(ApiProblem.Stale) && Problems.NeedsRefresh(ApiProblem.Expired) && Problems.NeedsRefresh(ApiProblem.TaskNotActive) && Problems.NeedsRefresh(ApiProblem.AlreadyDecided), "every 409 decision needs a fresh list");
            True(!Problems.NeedsRefresh(ApiProblem.Network), "a network failure does not");
        }

        // ---------- the client against the fixture ----------

        static void Test_Interactive_SessionChecksTheHostId()
        {
            using (var f = new Fixture((r, s, me) =>
            {
                if (r.Path == "/api/v1/companion/session") Reply(s, 200, SessionBody(HostA), null);
                else Reply(s, 200, ApprovalsBody(), null);
            }))
            {
                var good = Cred(HostA, 'g');
                var c = Connect(f, good, null);
                True(c.Session.Chat && c.Session.Approvals, "scopes read");
                var r0 = f.Seen[0];
                Eq("GET", r0.Method, "session is a GET");
                Eq("Bearer " + good, r0.Header("Authorization"), "the credential as a bearer");
                Eq(null, r0.Header("Origin"), "no Origin header");
                Eq(null, r0.Header("Cookie"), "no cookie");
                Eq(null, r0.Header("x-mc-request"), "the CSRF header only on POSTs");

                var other = new InteractiveClient(McAddress.Parse(f.Url), CredSrc(Cred(HostB, 'g')), null);
                var o = Done(other.ConnectAsync(CancellationToken.None));
                Eq(ApiProblem.HostMismatch, o.Problem, "a credential from another Mission Control is refused");
                True(!other.Ready, "not ready");
                int before = f.Seen.Count;
                Eq(ApiProblem.HostMismatch, Done(other.ApprovalsAsync(CancellationToken.None)).Problem, "and it makes no further calls");
                Thread.Sleep(100);
                Eq(before, f.Seen.Count, "nothing sent");
                var fresh = new InteractiveClient(McAddress.Parse(f.Url), CredSrc(good), null);
                Eq(ApiProblem.NotConnected, Done(fresh.ApprovalsAsync(CancellationToken.None)).Problem, "nothing before the session is checked");
            }
        }

        static void Test_Interactive_DecisionIsSentOnceExactlyAsConfirmed()
        {
            using (var f = new Fixture((r, s, me) =>
            {
                if (r.Path == "/api/v1/companion/session") Reply(s, 200, SessionBody(HostA), null);
                else if (r.Path == "/api/v1/companion/approvals") Reply(s, 200, ApprovalsBody(), null);
                else if (r.Path == "/api/v1/companion/approvals/ap-1/decide") Reply(s, 200, "{\"ok\":true}", null);
                else if (r.Path == "/api/v1/companion/approvals/ap-2/decide") Reply(s, 409, "{\"error\":\"stale\"}", null);
                else Reply(s, 404, "{\"error\":\"not_found\"}", null);
            }))
            {
                var c = Connect(f, Cred(HostA, 'd'), null);
                var list = Done(c.ApprovalsAsync(CancellationToken.None));
                True(list.Ok, "approvals listed");
                Eq(2, list.Value.Count, "two pending");
                var flow = new ApprovalFlow();
                Eq(null, flow.Confirm(), "nothing to confirm before asking");
                True(flow.Ask(list.Value[0], true), "asked to grant");
                Eq(ApprovalStep.Confirming, flow.Step, "waiting for the user's confirmation");
                flow.Dismiss();
                Eq(null, flow.Confirm(), "dismissed: nothing is sent");
                True(flow.Ask(list.Value[0], true), "asked again");
                var d = flow.Confirm();
                True(d != null, "confirmed");
                Eq(null, flow.Confirm(), "a second confirm sends nothing more");
                var o = Done(c.DecideAsync(d, CancellationToken.None));
                flow.Finished(o.Problem);
                Eq(ApprovalStep.Done, flow.Step, "granted");
                var sent = f.Seen.Where(x => x.Path.EndsWith("/decide")).ToList();
                Eq(1, sent.Count, "one decision request");
                Eq("POST", sent[0].Method, "a POST");
                Eq("{\"grant\":true,\"version\":\"" + V1 + "\"}", sent[0].Body, "the body is exactly {grant, version} from the listing");
                Eq("1", sent[0].Header("x-mc-request"), "with the CSRF header");
                True((sent[0].Header("Content-Type") ?? "").StartsWith("application/json"), "as JSON");
                Eq(null, sent[0].Header("Origin"), "and no Origin header");

                True(flow.Ask(list.Value[1], false), "asked to refuse the second");
                var d2 = flow.Confirm();
                Eq(false, d2.Grant, "a refusal");
                var o2 = Done(c.DecideAsync(d2, CancellationToken.None));
                Eq(ApiProblem.Stale, o2.Problem, "409 stale");
                flow.Finished(o2.Problem);
                Eq(ApprovalStep.NeedsRefresh, flow.Step, "the list must be fetched again");
                Eq(null, flow.Confirm(), "nothing is resent");
                Thread.Sleep(100);
                sent = f.Seen.Where(x => x.Path.EndsWith("/decide")).ToList();
                Eq(2, sent.Count, "exactly two decisions were ever sent");
                Eq("{\"grant\":false,\"version\":\"" + V2 + "\"}", sent[1].Body, "the refusal's body");
                flow.Refreshed();
                Eq(ApprovalStep.Idle, flow.Step, "after a refresh a new decision may be asked for");
                True(!flow.Ask(new ApprovalItem { Id = "ap-9", Version = "nope" }, true), "an item without a proper version cannot be decided");
                Eq(ApiProblem.Invalid, Done(c.DecideAsync(new DecisionRequest { ApprovalId = "../x", Version = V1, Grant = true }, CancellationToken.None)).Problem, "a malformed id is never sent");
            }
        }

        static void Test_Interactive_RefusedStopsAndRateLimitWaits()
        {
            int mode = 0;
            using (var f = new Fixture((r, s, me) =>
            {
                if (r.Path == "/api/v1/companion/session") Reply(s, 200, SessionBody(HostA), null);
                else if (mode == 0) Reply(s, 429, "{\"error\":\"rate_limited\"}", "Retry-After: 5\r\n");
                else if (mode == 1) Reply(s, 429, "{\"error\":\"rate_limited\"}", "Retry-After: 120\r\n");
                else Reply(s, 401, "{\"error\":\"unauthorised\"}", null);
            }))
            {
                long now = 1000;
                var c = Connect(f, Cred(HostA, 'w'), () => now);
                Eq(ApiProblem.RateLimited, Done(c.ApprovalsAsync(CancellationToken.None)).Problem, "429");
                Eq(60, c.WaitSeconds, "waits at least 60 seconds whatever retry-after says");
                int before = f.Seen.Count;
                Eq(ApiProblem.RateLimited, Done(c.ConversationsAsync(0, null, CancellationToken.None)).Problem, "every route waits");
                now += 59000;
                Eq(ApiProblem.RateLimited, Done(c.ApprovalsAsync(CancellationToken.None)).Problem, "still waiting at 59 s");
                Thread.Sleep(100);
                Eq(before, f.Seen.Count, "no request while waiting");
                now += 2000;
                mode = 1;
                Eq(ApiProblem.RateLimited, Done(c.ApprovalsAsync(CancellationToken.None)).Problem, "asked again after the wait");
                Eq(120, c.WaitSeconds, "a longer retry-after is honoured");
                now += 121000;
                mode = 2;
                Eq(ApiProblem.Unauthorised, Done(c.ApprovalsAsync(CancellationToken.None)).Problem, "401");
                True(c.Refused && !c.Ready, "the credential is treated as refused");
                before = f.Seen.Count;
                Eq(ApiProblem.Unauthorised, Done(c.ConversationsAsync(0, null, CancellationToken.None)).Problem, "and nothing more is tried");
                Eq(ApiProblem.Unauthorised, Done(c.ConnectAsync(CancellationToken.None)).Problem, "not even the session");
                Thread.Sleep(100);
                Eq(before, f.Seen.Count, "no request after a 401");
            }
        }

        static void Test_Interactive_ConversationsCreateAndHistory()
        {
            using (var f = new Fixture((r, s, me) =>
            {
                if (r.Path == "/api/v1/companion/session") Reply(s, 200, SessionBody(HostA), null);
                else if (r.Path == "/api/v1/companion/ozo/models") Reply(s, 200, "{\"models\":[{\"name\":\"bad name\"},{\"name\":\"qwen3:cloud\"},{\"name\":\"fixture:local\",\"digest\":\"x\"},{\"name\":\"fixture:local\"},{\"name\":\"other:7b\"}],\"status\":\"available\"}", null);
                else if (r.Path == "/api/v1/companion/ozo/conversations" && r.Method == "GET") Reply(s, 200, "{\"rows\":[{\"id\":\"c-1\",\"title\":\"FIXTURE chat\",\"updated_at\":1765100000000,\"model\":\"m\"}],\"next\":false}", null);
                else if (r.Path == "/api/v1/companion/ozo/conversations" && r.Method == "POST") Reply(s, 201, "{\"id\":\"c-2\",\"title\":\"FIXTURE new\",\"model\":\"\",\"personality\":\"classic\",\"detail\":\"standard\",\"use_memory\":false,\"updated_at\":1765100000000}", null);
                else if (r.Path == "/api/v1/companion/ozo/conversations/c-1") Reply(s, 200, "{\"conversation\":{\"id\":\"c-1\",\"title\":\"FIXTURE chat\"},\"rows\":[{\"id\":\"u-1\",\"prompt\":\"FIXTURE hello\",\"reply\":\"FIXTURE hi\",\"status\":\"complete\",\"created_at\":1765100000000}],\"next\":false}", null);
                else Reply(s, 404, "{\"error\":\"not_found\"}", null);
            }))
            {
                var c = Connect(f, Cred(HostA, 'c'), null);
                var list = Done(c.ConversationsAsync(0, "hello there", CancellationToken.None));
                True(list.Ok && list.Value.Rows.Count == 1, "listed");
                var get = f.Seen.Last(x => x.Path == "/api/v1/companion/ozo/conversations");
                Eq("page=0&q=hello%20there", get.Query, "page and search sent escaped");
                var models = Done(c.ModelsAsync(CancellationToken.None));
                True(models.Ok, "models listed");
                Eq("fixture:local,other:7b", models.Ok ? string.Join(",", models.Value) : "", "malformed, cloud and repeated names left out");
                int beforeModel = f.Seen.Count;
                Eq(ApiProblem.OzoModelUnavailable, Done(c.CreateConversationAsync("x", "", CancellationToken.None)).Problem, "never created without a model (Mission Control refuses every reply for one)");
                Eq(ApiProblem.OzoModelUnavailable, Done(c.CreateConversationAsync("x", "remote:x", CancellationToken.None)).Problem, "nor with a remote one");
                Thread.Sleep(100);
                Eq(beforeModel, f.Seen.Count, "nothing sent for them");
                var made = Done(c.CreateConversationAsync("A first message\nwith two lines", "fixture:local", CancellationToken.None));
                Eq("c-2", made.Value.Id, "created");
                var post = f.Seen.Last(x => x.Method == "POST");
                var body = Json.Obj(Json.Parse(post.Body, 4096));
                Eq(false, Json.Bool(body, "useMemory", true), "useMemory is false");
                Eq("fixture:local", Json.Str(body, "model"), "with the chosen model");
                Eq("A first message with two lines", Json.Str(body, "title"), "title from the message, one line");
                Eq("1", post.Header("x-mc-request"), "CSRF header");
                var hist = Done(c.ConversationAsync("c-1", 0, CancellationToken.None));
                Eq("FIXTURE hi", hist.Value.Rows[0].Reply, "history read");
                int before = f.Seen.Count;
                Eq(ApiProblem.Invalid, Done(c.ConversationAsync("../c-1", 0, CancellationToken.None)).Problem, "a bad id is never requested");
                Eq(ApiProblem.Invalid, Done(c.CancelReplyAsync("c 1", CancellationToken.None)).Problem, "nor cancelled");
                Thread.Sleep(100);
                Eq(before, f.Seen.Count, "nothing sent for them");
            }
        }

        static Fixture StreamingFixture(Action<Req, NetworkStream, Fixture> generate)
        {
            return new Fixture((r, s, me) =>
            {
                if (r.Path == "/api/v1/companion/session") Reply(s, 200, SessionBody(HostA), null);
                else if (r.Path.EndsWith("/generate")) generate(r, s, me);
                else Reply(s, 200, "{\"ok\":true}", null);
            });
        }

        static void Test_Interactive_GenerateStreamsAReply()
        {
            var e = Encoding.UTF8.GetBytes("{\"type\":\"delta\",\"text\":\"lo " + C(0xE9) + "\"}\n");
            int split = Array.IndexOf(e, (byte)0xC3) + 1;
            using (var f = StreamingFixture((r, s, me) =>
            {
                StartStream(s);
                Chunk(s, "{\"type\":\"accepted\",\"id\":\"g-1\",\"contextOmitted\":0}\n{\"type\":\"del");
                Chunk(s, "ta\",\"text\":\"Hel\"}\n");
                Chunk(s, e.Take(split).ToArray());
                Chunk(s, e.Skip(split).ToArray());
                Chunk(s, "{\"type\":\"tool\",\"text\":\"ignored\"}\n\n");
                Chunk(s, "{\"type\":\"completed\"}\n");
                EndStream(s);
            }))
            {
                var c = Connect(f, Cred(HostA, 'm'), null);
                var chat = new ChatFlow();
                Eq(null, chat.Start("c-1", "   ", Guid.NewGuid()), "an empty prompt is not sent");
                Eq(null, chat.Start("c-1", new string('x', 4097), Guid.NewGuid()), "nor one over 4,096 bytes");
                Eq(null, chat.Start("c-1", new string(C(0xE9)[0], 2049), Guid.NewGuid()), "bytes, not characters");
                var key = Guid.NewGuid();
                var g = chat.Start("c-1", "Hi there", key);
                True(g != null && chat.Busy, "started");
                Eq(null, chat.Start("c-1", "again", Guid.NewGuid()), "one reply at a time");
                var o = Done(c.GenerateAsync(g, chat.OnEvent, CancellationToken.None));
                chat.Ended(o.Problem);
                Eq(ApiProblem.None, o.Problem, "streamed");
                Eq(ChatStep.Completed, chat.Step, "completed");
                Eq("Hello " + C(0xE9), chat.Reply, "deltas joined, split lines and a split character handled, unknown events dropped");
                Eq("g-1", chat.GenerationId, "generation id");
                var sent = f.Seen.Single(x => x.Path.EndsWith("/generate"));
                Eq("/api/v1/companion/ozo/conversations/c-1/generate", sent.Path, "the conversation's generate route");
                var body = Json.Obj(Json.Parse(sent.Body, 32768));
                Eq(key.ToString("D"), Json.Str(body, "requestKey"), "a request key");
                Eq("Hi there", Json.Str(body, "prompt"), "the prompt");
                Eq(false, Json.Bool(body, "critical", true), "never critical");
                var mem = Json.Arr(Json.Get(body, "memories"));
                True(mem != null && mem.Length == 0, "memories present and empty");
                True(Json.Get(body, "retryOf") == null && Json.Get(body, "agentActivity") == null, "nothing else");
                Eq("1", sent.Header("x-mc-request"), "CSRF header");
            }
        }

        static void Test_Interactive_ReplyIsCapped()
        {
            var chat = new ChatFlow();
            var g = chat.Start("c-1", "hi", Guid.NewGuid());
            True(g != null, "started");
            chat.OnEvent(new StreamEvent { Type = "accepted", Id = "g-1" });
            var piece = new string('r', 10000);
            for (int i = 0; i < 5; i++) chat.OnEvent(new StreamEvent { Type = "delta", Text = piece });
            chat.OnEvent(new StreamEvent { Type = "completed" });
            True(chat.ReplyCapped, "marked as capped");
            True(chat.Reply.Length <= CompanionParse.MaxReply, "held at most " + CompanionParse.MaxReply + " characters (" + chat.Reply.Length + ")");
            chat.OnEvent(new StreamEvent { Type = "delta", Text = "late" });
            True(!chat.Reply.Contains("late"), "nothing is added after the reply ended");
        }

        static void Test_Interactive_ClosingStopsOnlyItsOwnReply()
        {
            var closed = new ManualResetEventSlim();
            long closedAfter = -1;
            using (var f = StreamingFixture((r, s, me) =>
            {
                StartStream(s);
                Chunk(s, "{\"type\":\"accepted\",\"id\":\"g-1\"}\n");
                Chunk(s, "{\"type\":\"delta\",\"text\":\"FIXTURE partial\"}\n");
                var sw = Stopwatch.StartNew();
                s.ReadTimeout = 8000;
                try { s.Read(new byte[16], 0, 16); } catch (IOException) { }
                if (sw.ElapsedMilliseconds < 7000) { closedAfter = sw.ElapsedMilliseconds; closed.Set(); }
            }))
            using (var cts = new CancellationTokenSource())
            {
                var c = Connect(f, Cred(HostA, 'q'), null);
                var chat = new ChatFlow();
                var g = chat.Start("c-1", "a long question", Guid.NewGuid());
                var gotDelta = new ManualResetEventSlim();
                var task = c.GenerateAsync(g, ev => { chat.OnEvent(ev); if (ev.Type == "delta") gotDelta.Set(); }, cts.Token);
                True(gotDelta.Wait(5000), "the reply started");
                var sw = Stopwatch.StartNew();
                cts.Cancel(); // what closing the window does
                var o = Done(task);
                chat.Ended(o.Problem);
                Eq(ApiProblem.Cancelled, o.Problem, "cancelled");
                True(sw.ElapsedMilliseconds < 2000, "promptly (" + sw.ElapsedMilliseconds + " ms)");
                Eq(ChatStep.Cancelled, chat.Step, "the reply is marked stopped");
                True(!chat.CanRetrySame, "and is not retried by itself");
                True(closed.Wait(3000), "the fixture saw the connection close, which is how the host is told to stop this reply");
                Thread.Sleep(200);
                var seen = f.Seen;
                Eq(2, seen.Count, "only the session and the one generate request: nothing else was cancelled or touched");
                True(seen.All(x => x.Path == "/api/v1/companion/session" || x.Path.EndsWith("/c-1/generate")), "no other route");
            }
        }

        static void Test_Interactive_DroppedReplyRetriesWithTheSameKey()
        {
            int calls = 0;
            using (var f = StreamingFixture((r, s, me) =>
            {
                if (Interlocked.Increment(ref calls) == 1)
                {
                    StartStream(s);
                    Chunk(s, "{\"type\":\"accepted\",\"id\":\"g-1\"}\n");
                    Chunk(s, "{\"type\":\"delta\",\"text\":\"FIXTURE cut \"}\n");
                    return; // the connection drops with no final event
                }
                Reply(s, 200, "{\"id\":\"u-1\",\"status\":\"complete\",\"duplicate\":true}", null);
            }))
            {
                var c = Connect(f, Cred(HostA, 'k'), null);
                var chat = new ChatFlow();
                var g = chat.Start("c-1", "question", Guid.NewGuid());
                var o = Done(c.GenerateAsync(g, chat.OnEvent, CancellationToken.None));
                chat.Ended(o.Problem);
                Eq(ApiProblem.Network, o.Problem, "a dropped connection");
                Eq(ChatStep.Failed, chat.Step, "not completed");
                True(chat.CanRetrySame, "may be retried with the same key");
                var again = chat.RetrySame();
                True(again != null && ReferenceEquals(again, g), "the same request");
                var o2 = Done(c.GenerateAsync(again, chat.OnEvent, CancellationToken.None));
                chat.Ended(o2.Problem);
                Eq(ApiProblem.None, o2.Problem, "answered");
                Eq(ChatStep.Completed, chat.Step, "the host recognised it instead of running it twice");
                var bodies = f.Seen.Where(x => x.Path.EndsWith("/generate")).Select(x => x.Body).ToList();
                Eq(2, bodies.Count, "two attempts");
                Eq(bodies[0], bodies[1], "identical bodies, so the same request key");
                Eq(null, chat.RetrySame(), "nothing more to retry");
                var r2 = chat.RetryTurn("c-1", "u-1", Guid.NewGuid());
                var rb = Json.Obj(Json.Parse(r2.Body, 4096));
                Eq("u-1", Json.Str(rb, "retryOf"), "retrying a failed turn uses retryOf");
                True(Json.Get(rb, "prompt") == null, "and no prompt");
            }
        }

        static void Test_Interactive_NeverUsesAProxy()
        {
            var saved = System.Net.WebRequest.DefaultWebProxy;
            using (var proxy = new TestServer(s => Send(s, "HTTP/1.1 200 OK\r\nContent-Length: 0\r\nConnection: close\r\n\r\n")))
            {
                try
                {
                    const string remote = "https://companion-test.invalid";
                    System.Net.WebRequest.DefaultWebProxy = new RecordingProxy(new Uri(proxy.Url));
                    var plain = (System.Net.HttpWebRequest)System.Net.WebRequest.Create(remote + "/control");
                    plain.Timeout = 3000;
                    try { using (plain.GetResponse()) { } } catch (System.Net.WebException) { }
                    int before = proxy.Hits;
                    True(before >= 1, "control request went to the proxy");
                    var c = new InteractiveClient(McAddress.Parse(remote), CredSrc(Cred(HostA, 'p')), null);
                    Eq(ApiProblem.Network, Done(c.ConnectAsync(CancellationToken.None)).Problem, "went direct (and the name does not resolve)");
                    Thread.Sleep(100);
                    Eq(before, proxy.Hits, "the credential never went to the proxy");
                }
                finally { System.Net.WebRequest.DefaultWebProxy = saved; }
            }
        }

        static void Test_Interactive_ServerTextIsNeverKept()
        {
            string sentinel = "REPLYSENTINEL" + Guid.NewGuid().ToString("N");
            string cred = Cred(HostA, 'z');
            string hostile = sentinel + C(0x202E) + C(7) + "\\n";
            using (var f = new Fixture((r, s, me) =>
            {
                var auth = (r.Header("Authorization") ?? "").Replace("\"", "'");
                if (r.Path == "/api/v1/companion/session") Reply(s, 200, "{\"hostId\":\"" + HostA + "\",\"credential\":{\"id\":\"cc-7777777777777777\",\"name\":\"" + hostile + auth + "\"},\"scopes\":[\"chat\",\"approvals\"]}", "X-Echo: " + sentinel + "\r\n");
                else if (r.Path == "/api/v1/companion/approvals") Reply(s, 200, "{\"approvals\":[{\"id\":\"ap-1\",\"action\":\"" + hostile + "\",\"version\":\"" + V1 + "\",\"task\":{\"id\":\"" + hostile + "\",\"agentId\":\"" + hostile + "\",\"title\":\"" + hostile + auth + "\",\"state\":\"" + sentinel + "\",\"stateNote\":\"" + hostile + "\",\"input\":\"" + hostile + "\"}}]}", null);
                else if (r.Path.EndsWith("/decide")) Reply(s, 409, "{\"error\":\"" + sentinel + "\",\"message\":\"" + hostile + auth + "\"}", null);
                else if (r.Path.EndsWith("/generate")) { StartStream(s); Chunk(s, "{\"type\":\"delta\",\"text\":\"" + hostile + "\"}\n{\"type\":\"failed\",\"error\":\"" + sentinel + "\"}\n"); EndStream(s); }
                else Reply(s, 500, "{\"error\":\"" + sentinel + "\"}", null);
            }))
            {
                var c = Connect(f, cred, null);
                var outcomes = new List<ApiProblem>();
                var shown = new List<string>();
                shown.Add(c.Session.Name);
                var list = Done(c.ApprovalsAsync(CancellationToken.None));
                outcomes.Add(list.Problem);
                foreach (var a in list.Value) shown.AddRange(new[] { a.Action, a.Task.Id, a.Task.AgentId, a.Task.Title, a.Task.StateNote, a.Task.Input, a.Task.State });
                var dec = Done(c.DecideAsync(new DecisionRequest { ApprovalId = "ap-1", Version = V1, Grant = true }, CancellationToken.None));
                outcomes.Add(dec.Problem);
                Eq(ApiProblem.HttpStatus, dec.Problem, "an unknown error code becomes a status, never the server's word");
                outcomes.Add(Done(c.ConversationsAsync(0, null, CancellationToken.None)).Problem);
                var chat = new ChatFlow();
                var g = chat.Start("c-1", "hi", Guid.NewGuid());
                var gen = Done(c.GenerateAsync(g, chat.OnEvent, CancellationToken.None));
                chat.Ended(gen.Problem);
                outcomes.Add(gen.Problem);
                shown.Add(chat.Reply);
                var raw = Done(ApiTransport.SendAsync(new ApiCall { Address = McAddress.Parse(f.Url), Origin = McAddress.Parse(f.Url).Origin, Method = "GET", Path = "/api/v1/companion/other", TokenSource = CredSrc(cred) }, CancellationToken.None));
                Eq(null, raw.Text, "an error answer's body is not kept");
                outcomes.Add(raw.Problem);

                // What could ever be written down: fixed sentences and category names only.
                var written = new List<string>();
                foreach (var p in outcomes) { written.Add(Problems.Text(p)); written.Add(p.ToString()); }
                written.Add(chat.Step.ToString());
                foreach (var w in written)
                {
                    True(!w.Contains("SENTINEL"), "no server text in: " + w);
                    True(!w.Contains(cred.Substring(42)), "no credential in: " + w);
                }
                // What is shown: plain, cleaned and capped, never with invisible or control characters.
                True(shown.Any(x => x.Contains(sentinel)), "the server's text was really shown somewhere (so the check means something)");
                foreach (var t in shown)
                {
                    True(t.Length <= CompanionParse.MaxReply + 1, "capped");
                    True(!t.Any(ch => (char.IsControl(ch) && ch != '\n' && ch != '\t') || ch == (char)0x202E), "no control or direction characters shown");
                }
                Eq("unknown", list.Value[0].Task.State, "a made-up state is not shown");
            }
        }
    }
}
