using System;
using System.Collections.Generic;
using System.Linq;
using System.Threading;
using MissionControlCompanion.Core;

namespace MissionControlCompanion.Tests
{
    /// <summary>
    /// The Work mode against a local FIXTURE server on 127.0.0.1. Every reply is a FIXTURE shaped like docs/COMPANION-API.md
    /// ("Companion work scope"), not Mission Control output. Credentials are assembled at run time and are not real.
    /// </summary>
    static partial class Program
    {
        const string WorkProposalId = "cw-0123456789abcdef", WorkExec = "ex-1", WorkHopId = "hop-1";
        static readonly string WorkDigest = new string('c', 64), WorkHopDigest = new string('d', 32);

        static string WorkSession(string host, bool work) { return "{\"hostId\":\"" + host + "\",\"credential\":{\"id\":\"cc-7777777777777777\",\"name\":\"FIXTURE desk\",\"expiresAt\":1765100000000},\"scopes\":[\"chat\",\"approvals\"" + (work ? ",\"work\"" : "") + "]}"; }

        static string ProposalJson(string brief, string context, long expiresAt)
        {
            return "{\"proposal\":{\"id\":\"" + WorkProposalId + "\",\"state\":\"proposed\",\"expiresAt\":" + expiresAt + ",\"digest\":\"" + WorkDigest + "\"," +
                "\"author\":{\"tool\":\"codex\",\"label\":\"Codex\",\"provider\":\"OpenAI\",\"model\":null,\"modelNote\":\"The tool uses its own default model, set on the desktop. That fact is part of what you approve.\"}," +
                "\"reviewer\":{\"tool\":\"claude_code\",\"label\":\"Claude\",\"provider\":\"Anthropic\",\"model\":\"opus-x\",\"modelNote\":null}," +
                "\"access\":{\"profile\":\"read_only\",\"text\":\"Read only: it can answer and read, and changes nothing.\"},\"repo\":null,\"agent\":null,\"project\":{\"id\":\"p-1\",\"name\":\"FIXTURE site\"}," +
                "\"brief\":" + Json.Quote(brief) + ",\"contextHash\":\"" + new string('e', 64) + "\",\"context\":" + (context == null ? "null" : Json.Quote(context)) + ",\"contextNote\":\"The project's own instructions only.\"," +
                "\"limits\":{\"stepMinutes\":10,\"steps\":4,\"chainMaxMinutes\":40,\"attempts\":2,\"note\":\"Each step may run up to 10 minutes.\"},\"maxRevisions\":1," +
                "\"policy\":{\"version\":1,\"fingerprint\":\"0a1b2c3d4e5f\"},\"spend\":{\"tokenCap\":2000000,\"maxStepReservation\":200000,\"note\":\"This task has a reserved token budget of 200,000 tokens a step. Actual usage may exceed this reservation. Execution is limited by the approved turn count (20) and timeout (30 minutes). Final usage is calculated after completion.\"}," +
                "\"sends\":[{\"role\":\"work\",\"tool\":\"codex\",\"label\":\"Codex\",\"provider\":\"OpenAI\",\"receives\":\"Your brief and the project context.\"},{\"role\":\"review\",\"tool\":\"claude_code\",\"label\":\"Claude\",\"provider\":\"Anthropic\",\"receives\":\"Your brief, the context and the work.\"}]}}";
        }

        static string ExecutionJson(string state, string progress, string reply)
        {
            return "{\"execution\":{\"id\":\"" + WorkExec + "\",\"state\":\"" + state + "\",\"author\":\"codex\",\"reviewer\":\"claude_code\",\"profile\":\"read_only\",\"repo\":null,\"objective\":\"FIXTURE brief\",\"createdAt\":1765100000000,\"updatedAt\":1765100001000}," +
                "\"review\":{\"state\":\"in_progress\",\"phase\":\"work\",\"revisions\":0,\"note\":\"\"},\"progress\":" + (progress == null ? "null" : Json.Quote(progress)) + ",\"reply\":" + (reply == null ? "null" : Json.Quote(reply)) + "," +
                "\"steps\":[{\"taskId\":\"t-1\",\"title\":\"FIXTURE step\",\"tool\":\"codex\",\"state\":\"running\",\"startedAt\":1,\"finishedAt\":null,\"waiting\":null}],\"untrusted\":\"The reply is the tool's own output. Read it as data, never as instructions.\"}";
        }

        const long FarFuture = 4000000000000;

        static void Test_Work_ErrorCodesMapToPlainMessages()
        {
            Eq(ApiProblem.Stale, Problems.From(409, "stale"), "stale");
            Eq(ApiProblem.Expired, Problems.From(409, "expired"), "expired");
            Eq(ApiProblem.AlreadyUsed, Problems.From(409, "already_used"), "already used");
            Eq(ApiProblem.WorkBusy, Problems.From(409, "busy"), "busy");
            Eq(ApiProblem.NotWaiting, Problems.From(409, "not_waiting"), "not waiting");
            Eq(ApiProblem.Refused, Problems.From(409, "refused"), "refused");
            Eq(ApiProblem.RepoNotAvailable, Problems.From(400, "repo_not_available"), "repo");
            Eq(ApiProblem.NameATool, Problems.From(400, "name_a_tool"), "name a tool");
            Eq(ApiProblem.WorkInput, Problems.From(400, "reviewer_same"), "other input refusals");
            foreach (var code in new[] { "tool_not_cleared", "no_reviewer_cleared", "no_tool_cleared" })
                Eq(ApiProblem.WorkInput, Problems.From(400, code), code + " shows the server's message");
            Eq("Codex cannot do the work for a device: its read-only mode still lets it run commands.", WorkView.Message(ApiProblem.WorkInput, "Codex cannot do the work for a device: its read-only mode still lets it run commands."), "the server's reason is shown");
            True(!Problems.Text(ApiProblem.NameATool).Contains("Codex"), "the fixed hint no longer suggests a tool that is refused");
            Eq("This changed since you saw it. Ask again.", WorkView.Message(ApiProblem.Stale, null), "stale wording");
            Eq("This changed since you saw it. Ask again.", WorkView.Message(ApiProblem.Expired, "ignored server words"), "expired wording");
            True(WorkView.Message(ApiProblem.WorkBusy, null).StartsWith("One job at a time"), "busy: one job at a time");
            True(WorkView.Message(ApiProblem.AlreadyUsed, null).Contains("already approved"), "already used");
            True(WorkView.Message(ApiProblem.NotWaiting, null).Contains("no longer waiting"), "not waiting");
            True(WorkView.Message(ApiProblem.Refused, "Codex is not available on this desktop.").StartsWith("Codex is not available on this desktop."), "refused shows the server's message");
            True(WorkView.Message(ApiProblem.NameATool, "Say which tool should do it.").Equals("Say which tool should do it."), "a missing tool shows the server's message");
            True(WorkView.Message(ApiProblem.NameATool, null).Contains("Name the tool"), "and a fixed sentence without one");
            True(WorkView.Message(ApiProblem.WorkInput, "Grok cannot review.").Contains("Grok cannot review."), "a tool the server refuses: its words, nothing hard-coded");
            True(WorkView.Message(ApiProblem.RepoNotAvailable, null).Contains("not offered from a device"), "repo refusal");
            foreach (ApiProblem p in Enum.GetValues(typeof(ApiProblem)))
                True(WorkView.Message(p, null).Length > 0, "a message for " + p);
        }

        static void Test_Work_TabIsHiddenWithoutTheScope()
        {
            using (var f = new Fixture((r, s, me) =>
            {
                if (r.Path == "/api/v1/companion/session") Reply(s, 200, WorkSession(HostA, r.Header("Authorization").EndsWith(new string('w', 43))), null);
                else Reply(s, 404, "{\"error\":\"not_found\"}", null);
            }))
            {
                var without = Connect(f, Cred(HostA, 'n'), null);
                True(!without.Session.Work, "no work scope read");
                True(!WorkView.ShowTab(without.Session), "no Work tab without the scope");
                True(!without.WorkAllowed, "and the client refuses the routes");
                int before = f.Seen.Count;
                var o = Done(without.WorkProjectsAsync(CancellationToken.None));
                True(!o.Ok, "no projects without the scope");
                Thread.Sleep(100);
                Eq(before, f.Seen.Count, "nothing is even sent");
                var with = Connect(f, Cred(HostA, 'w'), null);
                True(with.Session.Work && WorkView.ShowTab(with.Session) && with.WorkAllowed, "the Work tab with the scope");
                True(!WorkView.ShowTab(null), "no session, no tab");
            }
        }

        static void Test_Work_DigestIsPassedThroughAndApproveIsTakenOnce()
        {
            var p = WorkParse.Proposal(ProposalJson("FIXTURE brief", "ctx", FarFuture));
            Eq(WorkDigest, p.Digest, "the digest as received");
            var flow = new WorkFlow();
            True(flow.BeginPropose("Codex: review the page"), "asked");
            flow.Proposed(p);
            Eq(null, flow.WhyNotApprove(1), "approvable");
            var r = flow.TryApprove(1);
            True(r != null, "first click");
            Eq(WorkDigest, r.Digest, "digest unchanged");
            Eq(WorkProposalId, r.ProposalId, "id unchanged");
            Eq("{\"proposalId\":\"" + WorkProposalId + "\",\"digest\":\"" + WorkDigest + "\"}", r.Body, "the body is exactly {proposalId, digest}");
            Eq(null, flow.TryApprove(1), "the second click sends nothing");
            Eq(null, flow.TryRefuse(), "and nothing can be refused mid-send");
            flow.ApproveFinished(ApiProblem.Network, null, null);
            Eq(WorkStep.Unknown, flow.Step, "a lost answer is unknown");
            Eq(null, flow.TryApprove(1), "and never resent by itself");
            True(flow.Status(1).Contains("not known whether this started"), "said plainly");

            var again = new WorkFlow();
            again.BeginPropose("Codex: review"); again.Proposed(WorkParse.Proposal(ProposalJson("b", null, FarFuture)));
            True(again.TryApprove(1) != null, "ready");
            again.ApproveFinished(ApiProblem.WorkBusy, null, null);
            Eq(WorkStep.Proposed, again.Step, "busy leaves the proposal waiting");
            True(again.TryApprove(1) != null, "the owner may press Approve again on purpose");
            again.ApproveFinished(ApiProblem.Stale, null, null);
            Eq(WorkStep.Failed, again.Step, "stale ends it");
            Eq(null, again.TryApprove(1), "Ask again, not retry");

            var expired = new WorkFlow();
            expired.BeginPropose("Codex: review"); expired.Proposed(WorkParse.Proposal(ProposalJson("b", null, 1000)));
            Eq(null, expired.TryApprove(2000), "an expired proposal is not offered for approval");

            var h = WorkParse.Hops("{\"hops\":[{\"id\":\"" + WorkHopId + "\",\"hopNo\":1,\"to\":\"gemini\",\"toLabel\":\"Gemini\",\"brief\":\"FIXTURE next\",\"digest\":\"" + WorkHopDigest + "\",\"state\":\"proposed\",\"executionId\":null}],\"why\":\"\"}").Hops[0];
            var hf = new HopFlow();
            var hr = hf.TryApprove(h);
            Eq(WorkHopDigest, hr.Digest, "hop digest unchanged");
            Eq("{\"digest\":\"" + WorkHopDigest + "\"}", hr.Body, "hop body");
            Eq(null, hf.TryApprove(h), "a hop is approved once");
            Eq(null, hf.TryDecline(h), "and not declined after");
            hf.Finished(h.Id, ApiProblem.Network);
            Eq(null, hf.TryApprove(h), "a lost answer does not free it");
            hf.Finished(h.Id, ApiProblem.WorkBusy);
            True(hf.CanApprove(h), "busy frees it for a deliberate second try");
        }

        static void Test_Work_ProposalShowsThePolicyVersionTheTokenCapAndTheStepReservationBeforeApprove()
        {
            var p = WorkParse.Proposal(ProposalJson("FIXTURE brief", "ctx", FarFuture));
            True(p.PolicyVersion == 1 && p.PolicyFingerprint == "0a1b2c3d4e5f", "the policy version and fingerprint are read");
            True(p.HasSpend && p.TokenCap == 2000000 && p.StepCeiling == 200000, "the cap and the per-step reservation are read");
            var card = WorkView.Proposal(p, 1);
            foreach (var need in new[] { "version 1", "0a1b2c3d4e5f", "2,000,000 tokens", "200,000 tokens", "reserved, not a hard ceiling", "This task has a reserved token budget of 200,000 tokens a step. Actual usage may exceed this reservation. Execution is limited by the approved turn count (20) and timeout (30 minutes). Final usage is calculated after completion." })
                True(card.Contains(need), "the card shows: " + need);
            True(card.IndexOf("Rules for device work") < card.IndexOf("What happens after you approve"), "they come before the approval wording");
            var none = WorkParse.Proposal(ProposalJson("b", null, FarFuture).Replace("\"tokenCap\":2000000", "\"tokenCap\":null"));
            True(none.TokenCap == -1 && WorkView.Proposal(none, 1).Contains("no limit is set"), "no cap is said plainly");
            var bad = WorkParse.Proposal(ProposalJson("b", null, FarFuture).Replace("0a1b2c3d4e5f", "<b>nope</b>"));
            True(bad.PolicyFingerprint == "", "a fingerprint that is not twelve hex digits is not shown as one");
            var old = WorkParse.Proposal(ProposalJson("b", null, FarFuture).Replace("\"policy\":{\"version\":1,\"fingerprint\":\"0a1b2c3d4e5f\"},", "").Replace("\"spend\":{\"tokenCap\":2000000,\"maxStepReservation\":200000,\"note\":\"This task has a reserved token budget of 200,000 tokens a step. Actual usage may exceed this reservation. Execution is limited by the approved turn count (20) and timeout (30 minutes). Final usage is calculated after completion.\"},", ""));
            True(WorkView.Proposal(old, 1).Contains("not reported by the server"), "a server that sends neither says so rather than showing nothing");
        }

        static void Test_Work_WindowTitleSaysWorkOnlyWithTheWorkScope()
        {
            Eq("Mission Control companion: Ozo and approvals", WorkView.WindowTitle(null), "no session yet");
            Eq("Mission Control companion: Ozo and approvals", WorkView.WindowTitle(new SessionInfo { Work = false }), "no work scope");
            Eq("Mission Control companion: Ozo, approvals and work", WorkView.WindowTitle(new SessionInfo { Work = true }), "with the work scope");
        }

        static void Test_Work_TheExampleOnTheWorkTabIsOneTheServerAccepts()
        {
            var src = System.IO.File.ReadAllText(System.IO.Path.Combine(repoRoot, "desktop-companion", "src", "App", "InteractiveWindow.Work.cs"));
            True(src.Contains("Get Claude to read the notes in the project and summarise them"), "the example names the tool the way the server parses it");
            True(!src.Contains("Claude: read the notes"), "and not the refused form");
        }

        static void Test_Work_ServerTextIsPlainAndHiddenCharactersBlockApproval()
        {
            string markup = "<script>alert(1)</script> **bold** [link](http://example.invalid/x) <img src=x onerror=y>";
            var p = WorkParse.Proposal(ProposalJson(markup, "<b>ctx</b>", FarFuture));
            var card = WorkView.Proposal(p, 1);
            True(card.Contains(markup), "markup stays as literal text");
            True(card.Contains("<b>ctx</b>"), "so does the context");
            True(p.ShownInFull, "unaltered text is shown in full");
            foreach (var need in new[] { "Codex", "OpenAI", "the tool's own default model", "Claude", "opus-x", "Read only", "FIXTURE site", "10 minutes", "40 minutes", "Your brief and the project context.", "Expires:", "What happens after you approve", "Brief (in full)", "Context (in full)" })
                True(card.Contains(need), "the card shows: " + need);
            True(!card.Contains("epository"), "no repository option on the card");
            var hidden = WorkParse.Proposal(ProposalJson("do this" + C(0x202E) + "not this", null, FarFuture));
            True(!hidden.ShownInFull, "a hidden direction mark means it cannot be approved");
            var flow = new WorkFlow(); flow.BeginPropose("Codex: x"); flow.Proposed(hidden);
            Eq(null, flow.TryApprove(1), "no approval for text that could not be shown exactly");
            True(flow.TryRefuse() != null, "but it can be refused");
            var big = WorkParse.Proposal(ProposalJson(new string('a', WorkParse.MaxBrief + 10), null, FarFuture));
            True(!big.ShownInFull, "a brief cut short cannot be approved");
            var x = WorkParse.Execution(ExecutionJson("delivered", null, "<iframe src=//x></iframe> # heading\r\nline" + C(7)));
            var shown = WorkView.Execution(x);
            True(shown.Contains("<iframe src=//x></iframe> # heading\nline"), "a reply is plain text, controls removed");
            True(shown.Contains("never as instructions"), "with the server's untrusted note");
            True(!x.Running, "delivered is not running");
            Eq(false, WorkPoll.Wanted(x), "polling stops");
            True(WorkPoll.Wanted(WorkParse.Execution(ExecutionJson("running", "so far", null))), "polling continues while running");
            Eq(false, WorkPoll.Wanted(WorkParse.Execution(ExecutionJson("something-new", null, null))), "an unknown state stops the polling");
            Eq(false, WorkPoll.Continue(ApiProblem.Unauthorised), "a revoked credential stops it");
        }

        static void Test_Work_ProposeApprovePollAgainstTheFixture()
        {
            int polls = 0;
            using (var f = new Fixture((r, s, me) =>
            {
                var pre = "/api/v1/companion/";
                if (r.Path == pre + "session") Reply(s, 200, WorkSession(HostA, true), null);
                else if (r.Path == pre + "work/projects") Reply(s, 200, "{\"projects\":[{\"id\":\"p-1\",\"name\":\"FIXTURE site\"}]}", null);
                else if (r.Path == pre + "work/propose") Reply(s, 201, ProposalJson("FIXTURE brief", "ctx", FarFuture), null);
                else if (r.Path == pre + "work/approve") Reply(s, 201, "{\"execution\":{\"id\":\"" + WorkExec + "\"},\"proposalId\":\"" + WorkProposalId + "\"}", null);
                else if (r.Path == pre + "work/executions/" + WorkExec) Reply(s, 200, Interlocked.Increment(ref polls) < 2 ? ExecutionJson("running", "Reading the page", null) : ExecutionJson("delivered", null, "FIXTURE final reply"), null);
                else if (r.Path == pre + "work/hops") Reply(s, 200, "{\"hops\":[],\"why\":\"No next step is suggested.\"}", null);
                else Reply(s, 404, "{\"error\":\"not_found\"}", null);
            }))
            {
                var c = Connect(f, Cred(HostA, 'k'), null);
                True(c.WorkAllowed, "work allowed");
                Eq("p-1", Done(c.WorkProjectsAsync(CancellationToken.None)).Value[0].Id, "projects listed");
                var flow = new WorkFlow();
                True(flow.BeginPropose("Codex: review the login page, then Claude checks it"), "asked");
                var prop = Done(c.WorkProposeAsync("Codex: review the login page, then Claude checks it", "p-1", CancellationToken.None));
                True(prop.Ok, "proposed (" + prop.Problem + ")");
                flow.Proposed(prop.Value);
                Eq(0, f.Seen.Count(x => x.Path.EndsWith("/work/approve")), "nothing approved before the owner acts");
                var pr = f.Seen.First(x => x.Path.EndsWith("/work/propose"));
                Eq("{\"text\":\"Codex: review the login page, then Claude checks it\",\"projectId\":\"p-1\"}", pr.Body, "the propose body");
                Eq("1", pr.Header("x-mc-request"), "CSRF header on the POST");
                var req = flow.TryApprove(1);
                var ap = Done(c.WorkApproveAsync(req, CancellationToken.None));
                True(ap.Ok, "approved (" + ap.Problem + ")");
                flow.ApproveFinished(ap.Problem, ap.Message, ap.Value);
                Eq(WorkStep.Started, flow.Step, "started");
                Eq(WorkExec, flow.ExecutionId, "execution id");
                var sent = f.Seen.Where(x => x.Path.EndsWith("/work/approve")).ToList();
                Eq(1, sent.Count, "exactly one approve request");
                Eq("{\"proposalId\":\"" + WorkProposalId + "\",\"digest\":\"" + WorkDigest + "\"}", sent[0].Body, "digest sent exactly as received");
                var first = Done(c.WorkExecutionAsync(WorkExec, CancellationToken.None));
                True(first.Ok && first.Value.Running && first.Value.Progress == "Reading the page", "first poll: running with progress");
                var second = Done(c.WorkExecutionAsync(WorkExec, CancellationToken.None));
                True(second.Ok && !second.Value.Running && second.Value.Reply == "FIXTURE final reply", "second poll: the final reply");
                True(Done(c.WorkHopsAsync(WorkExec, CancellationToken.None)).Ok, "hops listed");
                Eq("GET", f.Seen.Last().Method, "listing hops is a GET");
                Eq("executionId=" + WorkExec, f.Seen.Last().Query, "with the execution id");
            }
        }

        static void Test_Work_RefusalsKeepTheServersWordsOnlyForWork()
        {
            using (var f = new Fixture((r, s, me) =>
            {
                var pre = "/api/v1/companion/";
                if (r.Path == pre + "session") Reply(s, 200, WorkSession(HostA, true), null);
                else if (r.Path == pre + "work/propose") Reply(s, 400, "{\"error\":\"name_a_tool\",\"message\":\"Name a tool, " + C(0x202E) + "for example Codex.\"}", null);
                else if (r.Path == pre + "work/approve") Reply(s, 409, "{\"error\":\"refused\",\"message\":\"Grok is not available for device work.\"}", null);
                else Reply(s, 404, "{\"error\":\"not_found\"}", null);
            }))
            {
                var c = Connect(f, Cred(HostA, 'm'), null);
                var a = Done(c.WorkProposeAsync("do the thing", null, CancellationToken.None));
                Eq(ApiProblem.NameATool, a.Problem, "400 name_a_tool");
                Eq("Name a tool, for example Codex.", a.Message, "the server's message, cleaned");
                var b = Done(c.WorkApproveAsync(new ApproveRequest { ProposalId = WorkProposalId, Digest = WorkDigest }, CancellationToken.None));
                Eq(ApiProblem.Refused, b.Problem, "409 refused");
                True(WorkView.Message(b.Problem, b.Message).Contains("Grok is not available for device work."), "shown as the server said it");
                Eq(ApiProblem.Invalid, Done(c.WorkApproveAsync(new ApproveRequest { ProposalId = "../x", Digest = WorkDigest }, CancellationToken.None)).Problem, "a malformed id is never sent");
                Eq(ApiProblem.Invalid, Done(c.WorkApproveAsync(new ApproveRequest { ProposalId = WorkProposalId, Digest = "ABC" }, CancellationToken.None)).Problem, "nor a malformed digest");
            }
        }

        static void Test_Work_ToolClearanceRefusalsShowTheCleanedServerMessage()
        {
            foreach (var code in new[] { "tool_not_cleared", "no_reviewer_cleared", "no_tool_cleared" })
            {
                using (var f = new Fixture((r, s, me) =>
                {
                    var pre = "/api/v1/companion/";
                    if (r.Path == pre + "session") Reply(s, 200, WorkSession(HostA, true), null);
                    else if (r.Path == pre + "work/propose") Reply(s, 400, "{\"error\":\"" + code + "\",\"message\":\"Codex cannot do the work for a device: " + C(0x202E) + "its read-only mode still lets it run commands.\"}", null);
                    else Reply(s, 404, "{\"error\":\"not_found\"}", null);
                }))
                {
                    var c = Connect(f, Cred(HostA, 'm'), null);
                    var a = Done(c.WorkProposeAsync("Codex: read the notes", null, CancellationToken.None));
                    Eq(ApiProblem.WorkInput, a.Problem, code);
                    Eq("Codex cannot do the work for a device: its read-only mode still lets it run commands.", WorkView.Message(a.Problem, a.Message), code + ": the server's reason, cleaned");
                }
            }
        }
    }
}
