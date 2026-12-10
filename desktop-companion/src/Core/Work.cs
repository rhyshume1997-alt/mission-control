using System;
using System.Collections.Generic;
using System.Globalization;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Threading.Tasks;

namespace MissionControlCompanion.Core
{
    // The "work" scope of the interactive credential (docs/COMPANION-API.md, "Companion work scope"): the owner types a
    // request that names a tool, Mission Control proposes exactly what would run, and nothing starts until Approve. Every
    // word from the server is untrusted: shown as plain text only (cleaned and capped), never run, never written anywhere.

    public sealed class WorkProject
    {
        public string Id, Name;
    }

    public sealed class WorkTool
    {
        public string Tool, Label, Provider, Model, ModelNote;
        /// <summary>True when the server says the tool uses its own default model (no model is named).</summary>
        public bool UsesOwnDefault { get { return string.IsNullOrEmpty(Model); } }
    }

    public sealed class WorkSend
    {
        public string Role, Label, Provider, Receives;
    }

    public sealed class WorkLimits
    {
        public int StepMinutes, Steps, ChainMaxMinutes, Attempts;
        public string Note;
    }

    public sealed class WorkProposal
    {
        public string Id, State, Digest, AccessText, AccessProfile, ProjectName, ProjectId, Brief, Context, ContextNote;
        public long ExpiresAt;
        public WorkTool Author, Reviewer;
        public WorkLimits Limits;
        public int MaxRevisions;
        /// <summary>The rules for device work the approval binds: their version and a short fingerprint (empty when the server sent none).</summary>
        public int PolicyVersion; public string PolicyFingerprint = "";
        /// <summary>The token budget the approval binds. Reserved, not a hard ceiling: TokenCap is -1 when none is set, and 0 with HasSpend false when the server sent nothing.</summary>
        public bool HasSpend; public long TokenCap, StepCeiling; public string SpendNote = "";
        public List<WorkSend> Sends = new List<WorkSend>();
        /// <summary>The brief and the context reached us whole and unaltered, so what is shown is exactly what would be sent.</summary>
        public bool BriefInFull, ContextInFull;
        public bool ShownInFull { get { return BriefInFull && ContextInFull; } }
    }

    public sealed class WorkStepRow
    {
        public string Title, Tool, State, Waiting;
    }

    public sealed class WorkExecution
    {
        public string Id, State, Author, Reviewer, Profile, Objective, Progress, Reply, UntrustedNote;
        public string ReviewState, ReviewPhase, ReviewNote;
        public int Revisions;
        public long CreatedAt, UpdatedAt;
        public bool ReplyShortened;
        public List<WorkStepRow> Steps = new List<WorkStepRow>();
        /// <summary>Only "running" is still going; anything else (delivered, stopped, or a state we do not know) stops the polling.</summary>
        public bool Running { get { return State == "running"; } }
    }

    public sealed class WorkHop
    {
        public string Id, To, ToLabel, Brief, Digest, State, ExecutionId;
        public int HopNo;
        public bool BriefInFull;
        public bool Proposed { get { return State == "proposed"; } }
    }

    public sealed class HopList
    {
        public List<WorkHop> Hops = new List<WorkHop>();
        public string Why;
    }

    /// <summary>Parses the work routes' replies. Every string is capped and cleaned; ids and digests are checked and otherwise passed through untouched.</summary>
    public static class WorkParse
    {
        public const int MaxBrief = 20000, MaxContext = 60000, MaxReplyText = 64000, MaxReceives = 600;
        static readonly Regex FingerprintRx = new Regex("^[0-9a-f]{12}$", RegexOptions.CultureInvariant);
        static readonly Regex ProposalIdRx = new Regex("^cw-[0-9a-f]{16}$", RegexOptions.CultureInvariant);
        static readonly Regex DigestRx = new Regex("^[0-9a-f]{64}$", RegexOptions.CultureInvariant);
        static readonly Regex HopDigestRx = new Regex("^[0-9a-f]{16,64}$", RegexOptions.CultureInvariant);
        static readonly string[] ProposalStates = { "proposed", "approved", "refused", "expired", "revoked" };
        static readonly string[] ExecutionStates = { "running", "delivered", "stopped" };
        static readonly string[] HopStates = { "proposed", "approved", "declined", "expired", "started" };

        public static bool IsProposalId(string s) { return s != null && ProposalIdRx.IsMatch(s); }
        public static bool IsDigest(string s) { return s != null && DigestRx.IsMatch(s); }
        public static bool IsHopDigest(string s) { return s != null && HopDigestRx.IsMatch(s); }

        static Dictionary<string, object> Root(string text, int max)
        {
            var root = Json.Obj(Json.Parse(text, max));
            if (root == null) throw new FormatException("not an object");
            return root;
        }

        static string OneOf(string s, string[] list) { return s != null && Array.IndexOf(list, s) >= 0 ? s : "unknown"; }

        static long Time(Dictionary<string, object> d, string key)
        {
            double n = Json.Num(d, key, 0);
            return n > 0 && n < 4102444800000 ? (long)n : 0;
        }

        static int Small(Dictionary<string, object> d, string key, int max) { return (int)Math.Max(0, Math.Min(max, Json.Num(d, key, 0))); }

        /// <summary>
        /// Cleans a multi-line text and says whether what is shown is exactly what arrived: it fits the cap and nothing but
        /// carriage returns was taken out (no hidden direction marks, no control characters). A text that is not shown in
        /// full can be refused here but never approved.
        /// </summary>
        public static string Whole(string raw, int max, out bool inFull)
        {
            var shown = UntrustedText.Block(raw, max);
            inFull = string.Equals(shown, (raw ?? "").Replace("\r", ""), StringComparison.Ordinal);
            return shown;
        }

        public static List<WorkProject> Projects(string text)
        {
            var arr = Json.Arr(Json.Get(Root(text, 256 * 1024), "projects"));
            if (arr == null) throw new FormatException("no projects");
            var list = new List<WorkProject>();
            foreach (var o in arr)
            {
                var p = Json.Obj(o);
                var id = Json.Str(p, "id");
                if (!CompanionParse.IsId(id) || list.Count >= 100) continue;
                list.Add(new WorkProject { Id = id, Name = UntrustedText.Line(Json.Str(p, "name"), 80) });
            }
            return list;
        }

        static WorkTool Tool(Dictionary<string, object> t)
        {
            if (t == null) return null;
            var model = UntrustedText.Line(Json.Str(t, "model"), 100);
            return new WorkTool
            {
                Tool = UntrustedText.Line(Json.Str(t, "tool"), 40),
                Label = UntrustedText.Line(Json.Str(t, "label"), 60),
                Provider = UntrustedText.Line(Json.Str(t, "provider"), 60),
                Model = model.Length == 0 ? null : model,
                ModelNote = UntrustedText.Line(Json.Str(t, "modelNote"), 300),
            };
        }

        /// <summary>The reply to POST work/propose: { proposal }. Without a proper id and digest there is nothing that could be approved.</summary>
        public static WorkProposal Proposal(string text)
        {
            var root = Root(text, 2 * 1024 * 1024);
            var p = Json.Obj(Json.Get(root, "proposal"));
            if (p == null) throw new FormatException("no proposal");
            var id = Json.Str(p, "id");
            var digest = Json.Str(p, "digest");
            if (!IsProposalId(id) || !IsDigest(digest)) throw new FormatException("no usable id or digest");
            var w = new WorkProposal { Id = id, Digest = digest, State = OneOf(Json.Str(p, "state"), ProposalStates), ExpiresAt = Time(p, "expiresAt") };
            w.Author = Tool(Json.Obj(Json.Get(p, "author")));
            w.Reviewer = Tool(Json.Obj(Json.Get(p, "reviewer")));
            if (w.Author == null) throw new FormatException("no author");
            var access = Json.Obj(Json.Get(p, "access"));
            w.AccessProfile = UntrustedText.Line(Json.Str(access, "profile"), 30);
            w.AccessText = UntrustedText.Line(Json.Str(access, "text"), 300);
            var proj = Json.Obj(Json.Get(p, "project"));
            if (proj != null)
            {
                w.ProjectId = UntrustedText.Line(Json.Str(proj, "id"), 80);
                w.ProjectName = UntrustedText.Line(Json.Str(proj, "name"), 80);
            }
            bool ok;
            w.Brief = Whole(Json.Str(p, "brief"), MaxBrief, out ok);
            w.BriefInFull = ok && w.Brief.Trim().Length > 0;
            // A null context means none is sent; a text that is cut short or altered cannot be approved.
            var ctx = Json.Get(p, "context");
            if (ctx == null) { w.Context = null; w.ContextInFull = true; }
            else
            {
                w.Context = Whole(ctx as string, MaxContext, out ok);
                w.ContextInFull = ok && ctx is string;
            }
            w.ContextNote = UntrustedText.Line(Json.Str(p, "contextNote"), 300);
            var lim = Json.Obj(Json.Get(p, "limits"));
            w.Limits = new WorkLimits
            {
                StepMinutes = Small(lim, "stepMinutes", 100000), Steps = Small(lim, "steps", 100), ChainMaxMinutes = Small(lim, "chainMaxMinutes", 1000000), Attempts = Small(lim, "attempts", 100),
                Note = UntrustedText.Line(Json.Str(lim, "note"), 500),
            };
            w.MaxRevisions = Small(p, "maxRevisions", 100);
            var pol = Json.Obj(Json.Get(p, "policy"));
            if (pol != null)
            {
                w.PolicyVersion = Small(pol, "version", 100000);
                var fp = Json.Str(pol, "fingerprint");
                w.PolicyFingerprint = fp != null && FingerprintRx.IsMatch(fp) ? fp : "";
            }
            var spend = Json.Obj(Json.Get(p, "spend"));
            if (spend != null)
            {
                w.HasSpend = true;
                w.TokenCap = Json.Get(spend, "tokenCap") == null ? -1 : (long)Math.Max(0, Math.Min(1e12, Json.Num(spend, "tokenCap", 0)));
                w.StepCeiling = (long)Math.Max(0, Math.Min(1e12, Json.Num(spend, "maxStepReservation", 0)));
                w.SpendNote = UntrustedText.Line(Json.Str(spend, "note"), 600);
            }
            var sends = Json.Arr(Json.Get(p, "sends"));
            if (sends != null)
                foreach (var o in sends)
                {
                    var s = Json.Obj(o);
                    if (s == null || w.Sends.Count >= 8) continue;
                    w.Sends.Add(new WorkSend
                    {
                        Role = UntrustedText.Line(Json.Str(s, "role"), 30), Label = UntrustedText.Line(Json.Str(s, "label"), 60),
                        Provider = UntrustedText.Line(Json.Str(s, "provider"), 60), Receives = UntrustedText.Line(Json.Str(s, "receives"), MaxReceives),
                    });
                }
            return w;
        }

        /// <summary>The reply to POST work/approve or POST work/hops/&lt;id&gt;/approve: { execution: { id } }. The id, or null.</summary>
        public static string StartedExecutionId(string text)
        {
            var e = Json.Obj(Json.Get(Root(text, 256 * 1024), "execution"));
            var id = Json.Str(e, "id");
            return CompanionParse.IsId(id) ? id : null;
        }

        public static WorkExecution Execution(string text)
        {
            var root = Root(text, 4 * 1024 * 1024);
            var e = Json.Obj(Json.Get(root, "execution"));
            var id = Json.Str(e, "id");
            if (!CompanionParse.IsId(id)) throw new FormatException("no execution");
            var x = new WorkExecution
            {
                Id = id, State = OneOf(Json.Str(e, "state"), ExecutionStates),
                Author = UntrustedText.Line(Json.Str(e, "author"), 40), Reviewer = UntrustedText.Line(Json.Str(e, "reviewer"), 40),
                Profile = UntrustedText.Line(Json.Str(e, "profile"), 30), Objective = UntrustedText.Block(Json.Str(e, "objective"), MaxBrief),
                CreatedAt = Time(e, "createdAt"), UpdatedAt = Time(e, "updatedAt"),
            };
            var review = Json.Obj(Json.Get(root, "review"));
            if (review != null)
            {
                x.ReviewState = UntrustedText.Line(Json.Str(review, "state"), 40);
                x.ReviewPhase = UntrustedText.Line(Json.Str(review, "phase"), 40);
                x.ReviewNote = UntrustedText.Line(Json.Str(review, "note"), 400);
                x.Revisions = Small(review, "revisions", 100);
            }
            var prog = Json.Str(root, "progress");
            x.Progress = prog == null ? null : UntrustedText.Block(prog, MaxReplyText);
            var reply = Json.Str(root, "reply");
            if (reply != null)
            {
                bool ok;
                x.Reply = Whole(reply, MaxReplyText, out ok);
                x.ReplyShortened = !ok && reply.Length > MaxReplyText;
            }
            var untrusted = UntrustedText.Line(Json.Str(root, "untrusted"), 300);
            x.UntrustedNote = untrusted.Length == 0 ? WorkView.DefaultUntrusted : untrusted;
            var steps = Json.Arr(Json.Get(root, "steps"));
            if (steps != null)
                foreach (var o in steps)
                {
                    var s = Json.Obj(o);
                    if (s == null || x.Steps.Count >= 20) continue;
                    var waiting = Json.Get(s, "waiting");
                    x.Steps.Add(new WorkStepRow
                    {
                        Title = UntrustedText.Line(Json.Str(s, "title"), 160), Tool = UntrustedText.Line(Json.Str(s, "tool"), 40), State = UntrustedText.Line(Json.Str(s, "state"), 40),
                        Waiting = waiting is string ? UntrustedText.Line((string)waiting, 300) : null,
                    });
                }
            return x;
        }

        public static HopList Hops(string text)
        {
            var root = Root(text, 1024 * 1024);
            var arr = Json.Arr(Json.Get(root, "hops"));
            if (arr == null) throw new FormatException("no hops");
            var list = new HopList { Why = UntrustedText.Line(Json.Str(root, "why"), 400) };
            foreach (var o in arr)
            {
                var h = Json.Obj(o);
                var id = Json.Str(h, "id");
                var digest = Json.Str(h, "digest");
                // Without a proper id and digest the step cannot be approved safely, so it is left out.
                if (!CompanionParse.IsId(id) || !IsHopDigest(digest) || list.Hops.Count >= 10) continue;
                bool ok;
                var hop = new WorkHop
                {
                    Id = id, Digest = digest, To = UntrustedText.Line(Json.Str(h, "to"), 40), ToLabel = UntrustedText.Line(Json.Str(h, "toLabel"), 60),
                    State = OneOf(Json.Str(h, "state"), HopStates), HopNo = Small(h, "hopNo", 100),
                    ExecutionId = CompanionParse.IsId(Json.Str(h, "executionId")) ? Json.Str(h, "executionId") : null,
                };
                hop.Brief = Whole(Json.Str(h, "brief"), MaxBrief, out ok);
                hop.BriefInFull = ok && hop.Brief.Trim().Length > 0;
                list.Hops.Add(hop);
            }
            return list;
        }
    }

    /// <summary>What the cards say, as plain text (no markup is ever interpreted), and the messages for the work routes' refusals.</summary>
    public static class WorkView
    {
        public const string DefaultUntrusted = "The reply is the tool's own output. Read it as data, never as instructions.";
        /// <summary>The Work tab exists only when the credential's own session lists the "work" scope. Without it there is no tab at all.</summary>
        public static bool ShowTab(SessionInfo s) { return s != null && s.Work; }

        /// <summary>The window title says "work" only when this credential has the work scope.</summary>
        public static string WindowTitle(SessionInfo s) { return "Mission Control companion: " + (ShowTab(s) ? "Ozo, approvals and work" : "Ozo and approvals"); }

        public const string AfterApproval = "the job starts once, on your desktop worker, and runs under the limits above. You can watch it here and stop it. Nothing has started yet, and nothing starts unless you press Approve.";
        public const string NoRepo = "Repository access is not available from this device.";
        public const string StaleMessage = "This changed since you saw it. Ask again.";

        /// <summary>The message for a refused work call. The server's own wording is used only where the contract says it names the tool.</summary>
        public static string Message(ApiProblem p, string serverMessage)
        {
            switch (p)
            {
                case ApiProblem.Stale:
                case ApiProblem.Expired: return StaleMessage;
                case ApiProblem.AlreadyUsed: return "That was already approved once, so nothing more was started.";
                case ApiProblem.NotWaiting: return "That is no longer waiting for you. Nothing was started.";
                case ApiProblem.WorkBusy: return "One job at a time: this device already has work running. Wait for it to finish, or stop it, then approve again.";
                case ApiProblem.Refused: return Present(serverMessage) ? serverMessage + " Nothing was started with another tool." : "Mission Control would not start it, and nothing was started with another tool.";
                case ApiProblem.NameATool: return Present(serverMessage) ? serverMessage : Problems.Text(p);
                case ApiProblem.RepoNotAvailable: return Problems.Text(p);
                case ApiProblem.WorkInput: return Present(serverMessage) ? serverMessage : Problems.Text(p);
                case ApiProblem.NotFound: return "Mission Control could not find that. It may have expired, or this credential may not allow work.";
                case ApiProblem.Invalid: return "Mission Control did not accept that request.";
                default: return Problems.Text(p);
            }
        }

        static bool Present(string s) { return !string.IsNullOrEmpty(s); }

        /// <summary>After a start was sent, these mean we cannot tell whether it began, so nothing may be sent again by itself.</summary>
        public static bool Uncertain(ApiProblem p)
        {
            return p == ApiProblem.Network || p == ApiProblem.Timeout || p == ApiProblem.Unreadable || p == ApiProblem.Cancelled || p == ApiProblem.TooLarge;
        }

        /// <summary>The proposal is still waiting on the server after these, so the owner may press Approve again on purpose.</summary>
        public static bool StillWaiting(ApiProblem p)
        {
            return p == ApiProblem.WorkBusy || p == ApiProblem.Refused || p == ApiProblem.RateLimited || p == ApiProblem.NotConnected;
        }

        public static string When(long ms)
        {
            if (ms <= 0) return "?";
            return new DateTime(1970, 1, 1, 0, 0, 0, DateTimeKind.Utc).AddMilliseconds(ms).ToLocalTime().ToString("d MMM HH:mm", CultureInfo.InvariantCulture);
        }

        static string Minutes(int m) { return m % 60 == 0 && m >= 60 ? (m / 60) + (m == 60 ? " hour" : " hours") : m + (m == 1 ? " minute" : " minutes"); }

        static string ToolLine(WorkTool t)
        {
            return t.Label + (t.Provider.Length > 0 ? " (" + t.Provider + ")" : "") + ", model: " + (t.UsesOwnDefault ? "the tool's own default model" : t.Model) +
                (t.UsesOwnDefault && t.ModelNote.Length > 0 ? "\n    " + t.ModelNote : "");
        }

        /// <summary>Everything the server returned for a proposal, in order, before any button.</summary>
        public static string Proposal(WorkProposal p, long nowMs)
        {
            var b = new StringBuilder();
            b.Append("Author: ").Append(ToolLine(p.Author)).Append('\n');
            b.Append("Reviewer: ").Append(p.Reviewer == null ? "none. No second tool checks this." : ToolLine(p.Reviewer)).Append('\n');
            b.Append("Access: ").Append(p.AccessText.Length > 0 ? p.AccessText : p.AccessProfile).Append('\n');
            b.Append("Project: ").Append(string.IsNullOrEmpty(p.ProjectName) ? (string.IsNullOrEmpty(p.ProjectId) ? "none" : p.ProjectId) : p.ProjectName).Append('\n');
            b.Append("Time limits: each step up to ").Append(Minutes(p.Limits.StepMinutes)).Append("; up to ").Append(p.Limits.Steps).Append(p.Limits.Steps == 1 ? " step" : " steps")
                .Append(", so up to ").Append(Minutes(p.Limits.ChainMaxMinutes)).Append(" in all");
            if (p.Limits.Attempts > 1) b.Append("; a step that fails is tried at most ").Append(p.Limits.Attempts).Append(" times in all");
            b.Append(".\n");
            if (p.Limits.Note.Length > 0) b.Append("    ").Append(p.Limits.Note).Append('\n');
            if (p.MaxRevisions > 0) b.Append("Revisions: up to ").Append(p.MaxRevisions).Append(".\n");
            b.Append("Rules for device work: ").Append(p.PolicyFingerprint.Length > 0 ? "version " + p.PolicyVersion + ", fingerprint " + p.PolicyFingerprint + ". The server refuses to start this if they change before it begins." : "not reported by the server.").Append('\n');
            if (!p.HasSpend) b.Append("Token budget: not reported by the server.\n");
            else
            {
                b.Append("Token budget (reserved, not a hard ceiling): ").Append(p.TokenCap < 0 ? "no limit is set for this agent, so nothing can start" : "your limit for this agent is " + p.TokenCap.ToString("N0", System.Globalization.CultureInfo.GetCultureInfo("en-GB")) + " tokens")
                    .Append("; each step reserves up to ").Append(p.StepCeiling.ToString("N0", System.Globalization.CultureInfo.GetCultureInfo("en-GB"))).Append(" tokens before it starts.\n");
                if (p.SpendNote.Length > 0) b.Append("    ").Append(p.SpendNote).Append('\n');
            }
            b.Append("Expires: ").Append(When(p.ExpiresAt));
            if (p.ExpiresAt > 0) b.Append(nowMs >= p.ExpiresAt ? " (already expired)" : " (in " + Math.Max(1, (p.ExpiresAt - nowMs + 59999) / 60000) + " min)");
            b.Append("\n\nWhat happens after you approve: ").Append(AfterApproval).Append("\n");
            b.Append("\nWhat each provider receives:\n");
            if (p.Sends.Count == 0) b.Append("  (the server listed nothing)\n");
            foreach (var s in p.Sends)
                b.Append("  ").Append(s.Role.Length > 0 ? s.Role + ": " : "").Append(s.Label).Append(s.Provider.Length > 0 ? " (" + s.Provider + ")" : "").Append(" receives: ").Append(s.Receives).Append('\n');
            b.Append("\nBrief (in full):\n").Append(p.Brief);
            b.Append("\n\nContext (in full)");
            if (p.ContextNote.Length > 0) b.Append(" - ").Append(p.ContextNote);
            b.Append(":\n").Append(p.Context == null || p.Context.Length == 0 ? "(no context is sent)" : p.Context);
            if (!p.ShownInFull)
                b.Append("\n\nPart of this could not be shown exactly as it was sent (too long, or it contained hidden characters), so it can only be refused here. Open Mission Control to read all of it.");
            return b.ToString();
        }

        public static string Execution(WorkExecution x)
        {
            var b = new StringBuilder();
            b.Append("State: ").Append(StateText(x.State)).Append('\n');
            b.Append("Author: ").Append(x.Author.Length > 0 ? x.Author : "?").Append("; reviewer: ").Append(x.Reviewer.Length > 0 && x.Reviewer != "none" ? x.Reviewer : "none").Append("; access: ").Append(x.Profile.Length > 0 ? x.Profile : "?").Append('\n');
            if (x.Objective.Length > 0) b.Append("Brief:\n").Append(x.Objective).Append('\n');
            if (x.ReviewState != null) b.Append("Review: ").Append(x.ReviewState).Append(x.ReviewPhase.Length > 0 ? " (" + x.ReviewPhase + ")" : "").Append(x.Revisions > 0 ? ", revisions: " + x.Revisions : "").Append(x.ReviewNote.Length > 0 ? ". " + x.ReviewNote : "").Append('\n');
            if (x.Steps.Count > 0)
            {
                b.Append("Steps:\n");
                foreach (var s in x.Steps)
                    b.Append("  ").Append(s.Tool).Append(s.Title.Length > 0 ? ", " + s.Title : "").Append(": ").Append(s.State).Append(s.Waiting != null && s.Waiting.Length > 0 ? " (" + s.Waiting + ")" : "").Append('\n');
            }
            b.Append('\n').Append(x.UntrustedNote).Append('\n');
            if (x.Running) b.Append("\nProgress so far:\n").Append(string.IsNullOrEmpty(x.Progress) ? "(nothing reported yet)" : x.Progress);
            else
            {
                b.Append("\nFinal reply:\n").Append(string.IsNullOrEmpty(x.Reply) ? "(no reply was recorded)" : x.Reply);
                if (x.ReplyShortened) b.Append("\n[Shortened here; the whole reply is in Mission Control.]");
            }
            return b.ToString();
        }

        static string StateText(string s)
        {
            switch (s)
            {
                case "running": return "running";
                case "delivered": return "finished";
                case "stopped": return "stopped";
                default: return "unknown (this companion does not recognise what Mission Control reported)";
            }
        }

        public static string Hop(WorkHop h)
        {
            var b = new StringBuilder();
            b.Append("Suggested next step").Append(h.HopNo > 0 ? " " + h.HopNo : "").Append(": ").Append(h.ToLabel.Length > 0 ? h.ToLabel : h.To).Append(" (read-only)\n");
            b.Append("State: ").Append(h.State).Append("\n\nBrief (in full):\n").Append(h.Brief);
            if (!h.BriefInFull) b.Append("\n\nPart of this could not be shown exactly as it was sent, so it can only be declined here.");
            return b.ToString();
        }
    }

    // ---------- the flows ----------

    public sealed class ApproveRequest
    {
        public string ProposalId, Digest;
        /// <summary>The body exactly as it goes to Mission Control: the id and the digest as they were received.</summary>
        public string Body { get { return "{\"proposalId\":" + Json.Quote(ProposalId) + ",\"digest\":" + Json.Quote(Digest) + "}"; } }
    }

    public sealed class HopRequest
    {
        public string HopId, Digest;
        public string Body { get { return "{\"digest\":" + Json.Quote(Digest) + "}"; } }
    }

    public enum WorkStep { Idle, Proposing, Proposed, Approving, Refusing, Started, Refused, Failed, Unknown }

    /// <summary>
    /// One request at a time, one decision per proposal. Approve is available once: after it is taken the flow is busy, and
    /// nothing sends it again, whatever comes back (a lost answer leaves it Unknown, never resent). The digest is the
    /// proposal's own and is never built or changed here.
    /// </summary>
    public sealed class WorkFlow
    {
        public WorkStep Step { get; private set; }
        public WorkProposal Proposal { get; private set; }
        public ApiProblem Problem { get; private set; }
        public string ServerMessage { get; private set; }
        public string ExecutionId { get; private set; }
        public string Notice { get; private set; }

        public static string CheckText(string text)
        {
            if (string.IsNullOrWhiteSpace(text) || text.Trim().Length < 2) return "Type what you want done first, and name the tool.";
            if (text.Length > 8000) return "That is too long (at most 8,000 characters).";
            return null;
        }

        /// <summary>The body of POST work/propose. The project id, if any, is one of the ids Mission Control listed.</summary>
        public static string ProposeBody(string text, string projectId)
        {
            return "{\"text\":" + Json.Quote(text) + (CompanionParse.IsId(projectId) ? ",\"projectId\":" + Json.Quote(projectId) : "") + "}";
        }

        public bool Busy { get { return Step == WorkStep.Proposing || Step == WorkStep.Approving || Step == WorkStep.Refusing; } }

        public bool BeginPropose(string text)
        {
            if (Busy || CheckText(text) != null) return false;
            Step = WorkStep.Proposing;
            Proposal = null; ExecutionId = null; Notice = null; ServerMessage = null; Problem = ApiProblem.None;
            return true;
        }

        public void Proposed(WorkProposal p)
        {
            if (Step != WorkStep.Proposing) return;
            Proposal = p;
            Step = p == null ? WorkStep.Failed : WorkStep.Proposed;
            if (p == null) Problem = ApiProblem.Unreadable;
        }

        public void ProposeFailed(ApiProblem p, string message)
        {
            if (Step != WorkStep.Proposing) return;
            Problem = p; ServerMessage = message; Step = WorkStep.Failed;
        }

        /// <summary>Why Approve is not available now, or null if it is.</summary>
        public string WhyNotApprove(long nowMs)
        {
            if (Step != WorkStep.Proposed || Proposal == null) return Step == WorkStep.Approving ? "Sending…" : "Nothing is waiting for approval.";
            if (Proposal.State != "proposed") return "This is no longer waiting for approval.";
            if (!Proposal.ShownInFull) return "Part of this could not be shown exactly as it would be sent, so it can only be refused here.";
            if (Proposal.ExpiresAt > 0 && nowMs >= Proposal.ExpiresAt) return StaleMessageExpired;
            return null;
        }

        const string StaleMessageExpired = "This ran out of time (it expires after 15 minutes). Ask again.";

        /// <summary>The one approve request to send, or null. A second call, or a call in any other state, returns null.</summary>
        public ApproveRequest TryApprove(long nowMs)
        {
            if (WhyNotApprove(nowMs) != null) return null;
            Step = WorkStep.Approving;
            return new ApproveRequest { ProposalId = Proposal.Id, Digest = Proposal.Digest };
        }

        public void ApproveFinished(ApiProblem p, string message, string executionId)
        {
            if (Step != WorkStep.Approving) return;
            Problem = p; ServerMessage = message;
            if (p == ApiProblem.None && executionId != null) { ExecutionId = executionId; Step = WorkStep.Started; return; }
            if (p == ApiProblem.None) { Problem = ApiProblem.Unreadable; Step = WorkStep.Unknown; return; }
            // A lost or unreadable answer: it may have started. Never resent by itself, and Approve stays off.
            if (WorkView.Uncertain(p)) { Step = WorkStep.Unknown; return; }
            // The proposal is still waiting (busy, tool unavailable): the owner may press Approve again on purpose.
            Step = WorkView.StillWaiting(p) ? WorkStep.Proposed : WorkStep.Failed;
        }

        public string TryRefuse()
        {
            if (Step != WorkStep.Proposed || Proposal == null) return null;
            Step = WorkStep.Refusing;
            return Proposal.Id;
        }

        public void RefuseFinished(ApiProblem p, string message)
        {
            if (Step != WorkStep.Refusing) return;
            Problem = p; ServerMessage = message;
            Step = p == ApiProblem.None ? WorkStep.Refused : WorkView.Uncertain(p) ? WorkStep.Unknown : WorkStep.Failed;
        }

        /// <summary>The window was refreshed or a new request is wanted: leave a finished flow behind.</summary>
        public void Reset()
        {
            if (Busy) return;
            Step = WorkStep.Idle; Proposal = null; Problem = ApiProblem.None; ServerMessage = null; Notice = null; ExecutionId = null;
        }

        /// <summary>The line to show for the current state.</summary>
        public string Status(long nowMs)
        {
            switch (Step)
            {
                case WorkStep.Idle: return "";
                case WorkStep.Proposing: return "Asking Mission Control what this would do. Nothing starts yet.";
                case WorkStep.Proposed: return Problem == ApiProblem.None ? "Nothing has started. Read all of it, then Approve or Refuse." : WorkView.Message(Problem, ServerMessage) + " It is still waiting; you can try Approve again.";
                case WorkStep.Approving: return "Sending your approval…";
                case WorkStep.Refusing: return "Refusing…";
                case WorkStep.Started: return "Approved and started.";
                case WorkStep.Refused: return "Refused. Nothing was started.";
                case WorkStep.Unknown: return "Mission Control did not answer clearly, so it is not known whether this started. Nothing is sent again by itself. Check Mission Control (the Agents page) before asking again.";
                default: return WorkView.Message(Problem, ServerMessage);
            }
        }
    }

    /// <summary>A hop (a suggested next step) is acted on once from here. A definite refusal frees it; a lost answer never does.</summary>
    public sealed class HopFlow
    {
        readonly HashSet<string> taken = new HashSet<string>(StringComparer.Ordinal);

        public bool IsTaken(string hopId) { return hopId != null && taken.Contains(hopId); }

        public bool CanApprove(WorkHop h) { return h != null && h.Proposed && h.BriefInFull && !IsTaken(h.Id) && WorkParse.IsHopDigest(h.Digest); }
        public bool CanDecline(WorkHop h) { return h != null && h.Proposed && !IsTaken(h.Id); }

        /// <summary>The one approve request for this hop, with its digest as received, or null.</summary>
        public HopRequest TryApprove(WorkHop h)
        {
            if (!CanApprove(h)) return null;
            taken.Add(h.Id);
            return new HopRequest { HopId = h.Id, Digest = h.Digest };
        }

        public string TryDecline(WorkHop h)
        {
            if (!CanDecline(h)) return null;
            taken.Add(h.Id);
            return h.Id;
        }

        /// <summary>The call ended. Only a definite refusal that leaves the step waiting (busy, tool unavailable) frees it again.</summary>
        public void Finished(string hopId, ApiProblem p)
        {
            if (p != ApiProblem.None && WorkView.StillWaiting(p)) taken.Remove(hopId);
        }
    }

    public static class WorkPoll
    {
        public const int IntervalMs = 5000;

        /// <summary>Keep polling after this result? A read is safe to repeat, but not once the credential or the job is gone.</summary>
        public static bool Continue(ApiProblem p)
        {
            return p != ApiProblem.Unauthorised && p != ApiProblem.HostMismatch && p != ApiProblem.NotFound && p != ApiProblem.NotConnected;
        }

        public static bool Wanted(WorkExecution latest) { return latest == null || latest.Running; }
    }

    // ---------- the client's work routes ----------

    public sealed partial class InteractiveClient
    {
        ApiCall WorkCall(string method, string path, string query, string body)
        {
            var c = Call(method, Prefix + path, query, body);
            c.KeepMessage = true;
            return c;
        }

        /// <summary>The work routes exist only for a credential whose session lists the "work" scope.</summary>
        public bool WorkAllowed { get { return Ready && Session.Work; } }

        ApiProblem WorkGate()
        {
            return WorkAllowed ? ApiProblem.None : (Ready ? ApiProblem.NotFound : ApiProblem.NotConnected);
        }

        Task<Outcome<T>> WorkRun<T>(ApiCall call, Func<string, T> parse, CancellationToken ct)
        {
            var g = WorkGate();
            if (g != ApiProblem.None) return Task.FromResult(new Outcome<T> { Problem = g });
            return Run(call, true, parse, ct);
        }

        public Task<Outcome<List<WorkProject>>> WorkProjectsAsync(CancellationToken ct)
        {
            return WorkRun(WorkCall("GET", "work/projects", null, null), WorkParse.Projects, ct);
        }

        /// <summary>Asks what would run. Starts nothing.</summary>
        public Task<Outcome<WorkProposal>> WorkProposeAsync(string text, string projectId, CancellationToken ct)
        {
            if (WorkFlow.CheckText(text) != null) return Task.FromResult(new Outcome<WorkProposal> { Problem = ApiProblem.Invalid });
            return WorkRun(WorkCall("POST", "work/propose", null, WorkFlow.ProposeBody(text, projectId)), WorkParse.Proposal, ct);
        }

        /// <summary>Sends the one approval, with the id and digest exactly as received. Callers get here only through WorkFlow.TryApprove.</summary>
        public Task<Outcome<string>> WorkApproveAsync(ApproveRequest r, CancellationToken ct)
        {
            if (r == null || !WorkParse.IsProposalId(r.ProposalId) || !WorkParse.IsDigest(r.Digest)) return Task.FromResult(new Outcome<string> { Problem = ApiProblem.Invalid });
            return WorkRun(WorkCall("POST", "work/approve", null, r.Body), WorkParse.StartedExecutionId, ct);
        }

        public Task<Outcome<bool>> WorkRefuseAsync(string proposalId, CancellationToken ct)
        {
            if (!WorkParse.IsProposalId(proposalId)) return Task.FromResult(new Outcome<bool> { Problem = ApiProblem.Invalid });
            return WorkRun(WorkCall("POST", "work/proposals/" + proposalId + "/refuse", null, "{}"), text => true, ct);
        }

        public Task<Outcome<WorkExecution>> WorkExecutionAsync(string executionId, CancellationToken ct)
        {
            if (!CompanionParse.IsId(executionId)) return Task.FromResult(new Outcome<WorkExecution> { Problem = ApiProblem.Invalid });
            return WorkRun(WorkCall("GET", "work/executions/" + executionId, null, null), WorkParse.Execution, ct);
        }

        public Task<Outcome<bool>> WorkCancelAsync(string executionId, CancellationToken ct)
        {
            if (!CompanionParse.IsId(executionId)) return Task.FromResult(new Outcome<bool> { Problem = ApiProblem.Invalid });
            return WorkRun(WorkCall("POST", "work/executions/" + executionId + "/cancel", null, "{}"), text => true, ct);
        }

        public Task<Outcome<HopList>> WorkHopsAsync(string executionId, CancellationToken ct)
        {
            if (!CompanionParse.IsId(executionId)) return Task.FromResult(new Outcome<HopList> { Problem = ApiProblem.Invalid });
            return WorkRun(WorkCall("GET", "work/hops", "executionId=" + executionId, null), WorkParse.Hops, ct);
        }

        public Task<Outcome<string>> WorkHopApproveAsync(HopRequest r, CancellationToken ct)
        {
            if (r == null || !CompanionParse.IsId(r.HopId) || !WorkParse.IsHopDigest(r.Digest)) return Task.FromResult(new Outcome<string> { Problem = ApiProblem.Invalid });
            return WorkRun(WorkCall("POST", "work/hops/" + r.HopId + "/approve", null, r.Body), WorkParse.StartedExecutionId, ct);
        }

        public Task<Outcome<bool>> WorkHopDeclineAsync(string hopId, CancellationToken ct)
        {
            if (!CompanionParse.IsId(hopId)) return Task.FromResult(new Outcome<bool> { Problem = ApiProblem.Invalid });
            return WorkRun(WorkCall("POST", "work/hops/" + hopId + "/decline", null, "{}"), text => true, ct);
        }
    }
}
