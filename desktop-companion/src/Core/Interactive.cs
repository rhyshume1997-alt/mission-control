using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Net;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Threading.Tasks;

namespace MissionControlCompanion.Core
{
    /// <summary>
    /// The interactive companion credential, <c>mcc1.&lt;16 hex host id&gt;.cc-&lt;16 hex&gt;.&lt;43 base64url&gt;</c>
    /// (docs/COMPANION-API.md on the viewer-device-token branch). It is kept apart from the read-only viewer token: its own
    /// file, its own DPAPI entropy and its own blob header, and each transport refuses the other's credential.
    /// </summary>
    public static class InteractiveToken
    {
        public const int Length = 85;

        /// <summary>Starts with "mcc1.": an interactive credential, whatever its shape. The read-only feed never sends one.</summary>
        public static bool IsInteractive(byte[] b)
        {
            return b != null && b.Length >= 5 && b[0] == (byte)'m' && b[1] == (byte)'c' && b[2] == (byte)'c' && b[3] == (byte)'1' && b[4] == (byte)'.';
        }

        static bool Hex(byte x) { return (x >= (byte)'0' && x <= (byte)'9') || (x >= (byte)'a' && x <= (byte)'f'); }
        static bool B64(byte x) { return (x >= (byte)'a' && x <= (byte)'z') || (x >= (byte)'A' && x <= (byte)'Z') || (x >= (byte)'0' && x <= (byte)'9') || x == (byte)'-' || x == (byte)'_'; }

        /// <summary>The exact shape. Checked on bytes so it can run on the decrypted token without making a string.</summary>
        public static bool HasShape(byte[] b)
        {
            if (b == null || b.Length != Length || !IsInteractive(b)) return false;
            for (int i = 5; i < 21; i++) if (!Hex(b[i])) return false;
            if (b[21] != (byte)'.' || b[22] != (byte)'c' || b[23] != (byte)'c' || b[24] != (byte)'-') return false;
            for (int i = 25; i < 41; i++) if (!Hex(b[i])) return false;
            if (b[41] != (byte)'.') return false;
            for (int i = 42; i < 85; i++) if (!B64(b[i])) return false;
            return true;
        }

        public static bool LooksValid(string token)
        {
            if (token == null || token.Length != Length) return false;
            foreach (var c in token) if (c > 127) return false;
            return HasShape(Encoding.ASCII.GetBytes(token));
        }

        /// <summary>The host id the credential was issued by (its second part), or null.</summary>
        public static string HostIdOf(byte[] b) { return HasShape(b) ? Encoding.ASCII.GetString(b, 5, 16) : null; }
    }

    /// <summary>
    /// Text from Mission Control is untrusted: it is only ever shown as plain text in the panel, after this. Control
    /// characters, direction overrides and other invisible formatting are removed and the length is capped. It is never
    /// written to the log, the report, the settings or any other file.
    /// </summary>
    public static class UntrustedText
    {
        public const string Ellipsis = "…";

        static bool Invisible(char c)
        {
            // Escapes, not literal characters: U+2028 and U+2029 count as line ends in C# source.
            return c == '\u200B' || c == '\u200C' || c == '\u200D' || c == '\u200E' || c == '\u200F' || c == '\u2028' || c == '\u2029'
                || (c >= '\u202A' && c <= '\u202E') || (c >= '\u2066' && c <= '\u2069') || c == '\uFEFF' || c == '\u061C';
        }

        /// <summary>Multi-line text (briefs, prompts, replies): line breaks and tabs kept, everything else invisible removed.</summary>
        public static string Block(string s, int max) { return Clean(s, max, false); }

        /// <summary>One line (titles, names, actions): line breaks become spaces.</summary>
        public static string Line(string s, int max) { return Clean(s, max, true); }

        static string Clean(string s, int max, bool oneLine)
        {
            if (string.IsNullOrEmpty(s)) return "";
            var b = new StringBuilder(Math.Min(s.Length, max + 1));
            for (int i = 0; i < s.Length && b.Length <= max; i++)
            {
                char c = s[i];
                if (c == '\r') continue;
                if (c == '\n' || c == '\t') { b.Append(oneLine ? ' ' : c); continue; }
                if (char.IsControl(c) || Invisible(c)) continue;
                if (char.IsHighSurrogate(c) && (i + 1 >= s.Length || !char.IsLowSurrogate(s[i + 1]))) continue;
                if (char.IsLowSurrogate(c) && (i == 0 || !char.IsHighSurrogate(s[i - 1]))) continue;
                b.Append(c);
            }
            if (b.Length > max)
            {
                int cut = max - 1;
                if (cut > 0 && char.IsHighSurrogate(b[cut - 1])) cut--;
                b.Length = Math.Max(0, cut);
                b.Append(Ellipsis);
            }
            return b.ToString();
        }
    }

    /// <summary>What went wrong with an interactive call: a closed list. The server's own error text is never kept.</summary>
    public enum ApiProblem
    {
        None, Unauthorised, RateLimited, Csrf, NotFound, Invalid, AlreadyDecided, Expired, TaskNotActive, Stale,
        MemoryNotAllowed, TooLarge, OzoBusy, OzoQuarantined, OzoCancelled, OzoModelUnavailable, OzoRetryUnavailable,
        OzoRequestConflict, OzoOffline, OzoStorageFull, OzoNotFound, OzoInvalidInput, HostMismatch, NotConnected, Network,
        Timeout, Cancelled, Unreadable, Redirect, OriginMismatch, RouteRefused, HttpStatus, Busy,
        // The work routes (409 and 400 codes). The server's wording is kept only for Refused, NameATool and WorkInput.
        AlreadyUsed, NotWaiting, WorkBusy, Refused, RepoNotAvailable, NameATool, WorkInput,
    }

    public static class Problems
    {
        /// <summary>Maps a status and the server's error code (matched against a fixed list, never kept) to our category.</summary>
        public static ApiProblem From(int status, string code)
        {
            switch (code)
            {
                case "unauthorised": case "unauthorized": return ApiProblem.Unauthorised;
                case "rate_limited": return ApiProblem.RateLimited;
                case "csrf": return ApiProblem.Csrf;
                case "not_found": return ApiProblem.NotFound;
                case "invalid": case "invalid_json": return ApiProblem.Invalid;
                case "already_decided": return ApiProblem.AlreadyDecided;
                case "expired": return ApiProblem.Expired;
                case "task_not_active": return ApiProblem.TaskNotActive;
                case "stale": return ApiProblem.Stale;
                case "memory_not_allowed": return ApiProblem.MemoryNotAllowed;
                case "payload_too_large": return ApiProblem.TooLarge;
                case "ozo_busy": return ApiProblem.OzoBusy;
                case "ozo_quarantined": return ApiProblem.OzoQuarantined;
                case "ozo_cancelled": return ApiProblem.OzoCancelled;
                case "ozo_model_unavailable": return ApiProblem.OzoModelUnavailable;
                case "ozo_retry_unavailable": return ApiProblem.OzoRetryUnavailable;
                case "ozo_request_conflict": return ApiProblem.OzoRequestConflict;
                case "ozo_offline": return ApiProblem.OzoOffline;
                case "ozo_not_found": return ApiProblem.OzoNotFound;
                case "ozo_invalid_input": return ApiProblem.OzoInvalidInput;
                case "ozo_chat_limit": return ApiProblem.OzoStorageFull;
                case "already_used": return ApiProblem.AlreadyUsed;
                case "not_waiting": return ApiProblem.NotWaiting;
                case "busy": return ApiProblem.WorkBusy;
                case "refused": return ApiProblem.Refused;
                case "repo_not_available": return ApiProblem.RepoNotAvailable;
                case "name_a_tool": return ApiProblem.NameATool;
                case "profile_not_allowed": case "author_not_allowed": case "reviewer_not_allowed": case "reviewer_same": case "tool_not_cleared": case "no_reviewer_cleared": case "no_tool_cleared": return ApiProblem.WorkInput;
                case "invalid_input": return ApiProblem.Invalid;
            }
            if (status == 401) return ApiProblem.Unauthorised;
            if (status == 429) return ApiProblem.RateLimited;
            if (status == 404) return ApiProblem.NotFound;
            if (status == 413) return ApiProblem.TooLarge;
            if (status == 503) return ApiProblem.OzoOffline;
            if (status == 507) return ApiProblem.OzoStorageFull;
            if (status >= 300 && status < 400) return ApiProblem.Redirect;
            return ApiProblem.HttpStatus;
        }

        /// <summary>A fixed sentence for the panel.</summary>
        public static string Text(ApiProblem p)
        {
            switch (p)
            {
                case ApiProblem.None: return "Done.";
                case ApiProblem.Unauthorised: return "Mission Control refused the interactive credential (revoked, expired or replaced). Connect again with a new one.";
                case ApiProblem.RateLimited: return "Too many requests for now. The companion waits before trying again.";
                case ApiProblem.Csrf: return "Mission Control refused the request's origin check.";
                case ApiProblem.NotFound: return "Not available: it no longer exists, or that part of Mission Control is switched off.";
                case ApiProblem.Invalid: return "Mission Control did not accept the request.";
                case ApiProblem.AlreadyDecided: return "This approval was already decided. Nothing was recorded; the list has been refreshed.";
                case ApiProblem.Expired: return "This approval's time ran out. Nothing was recorded; the list has been refreshed.";
                case ApiProblem.TaskNotActive: return "The task was cancelled or has finished. Nothing was recorded; the list has been refreshed.";
                case ApiProblem.Stale: return "Something about this approval changed. Nothing was recorded; check the refreshed details.";
                case ApiProblem.MemoryNotAllowed: return "Saved memory cannot be used from the companion.";
                case ApiProblem.TooLarge: return "That is too long for Mission Control.";
                case ApiProblem.OzoBusy: return "Ozo is answering something else. Try again shortly.";
                case ApiProblem.OzoQuarantined: return "Ozo is recovering from an unfinished reply. Try later.";
                case ApiProblem.OzoCancelled: return "Cancelled before it started.";
                case ApiProblem.OzoModelUnavailable: return "This conversation's model is not installed.";
                case ApiProblem.OzoRetryUnavailable: return "That reply cannot be retried.";
                case ApiProblem.OzoRequestConflict: return "Mission Control already has a different request under this key.";
                case ApiProblem.OzoOffline: return "Ozo has no model available right now.";
                case ApiProblem.OzoStorageFull: return "Ozo's storage is full. Make room in Mission Control.";
                case ApiProblem.OzoNotFound: return "That conversation was not found.";
                case ApiProblem.OzoInvalidInput: return "Mission Control did not accept that message.";
                case ApiProblem.HostMismatch: return "The credential belongs to a different Mission Control. Connect again with one from this address.";
                case ApiProblem.NotConnected: return "No interactive credential is connected.";
                case ApiProblem.Network: return "Mission Control could not be reached.";
                case ApiProblem.Timeout: return "Mission Control took too long to answer.";
                case ApiProblem.Cancelled: return "Cancelled.";
                case ApiProblem.Unreadable: return "Mission Control's answer could not be read.";
                case ApiProblem.Redirect: return "Mission Control answered with a redirect, so the address is probably wrong.";
                case ApiProblem.OriginMismatch: return "The stored credential does not belong to this address.";
                case ApiProblem.RouteRefused: return "The companion does not make that request.";
                case ApiProblem.Busy: return "Wait for the current request to finish.";
                case ApiProblem.AlreadyUsed: return "That was already approved once. Nothing more was started.";
                case ApiProblem.NotWaiting: return "That is no longer waiting for you.";
                case ApiProblem.WorkBusy: return "One job at a time: this device already has work running. Wait for it to finish or stop it first.";
                case ApiProblem.Refused: return "Mission Control would not start it.";
                case ApiProblem.RepoNotAvailable: return "Work on a repository is not offered from a device. Ask for research with no repository.";
                case ApiProblem.NameATool: return "Name the tool that should do it, for example \"Get Claude to ...\".";
                case ApiProblem.WorkInput: return "Mission Control would not take that request.";
                default: return "Mission Control answered with an error.";
            }
        }

        /// <summary>409 decisions and a missing approval: nothing was recorded and the list must be fetched again (never resent).</summary>
        public static bool NeedsRefresh(ApiProblem p)
        {
            return p == ApiProblem.AlreadyDecided || p == ApiProblem.Expired || p == ApiProblem.TaskNotActive || p == ApiProblem.Stale || p == ApiProblem.NotFound;
        }
    }

    // ---------- what the routes return, after the closed-list mapping and caps ----------

    public sealed class SessionInfo
    {
        public string HostId, CredentialId, Name;
        public long ExpiresAt;
        public bool Chat, Approvals, Work;
    }

    public sealed class TaskSummary
    {
        public string Id, AgentId, Title, State, StateNote, Input, Kind, Route, Params, BudgetId, Budget;
        public int Attempt, MaxAttempts;
        public long TimeoutMs;
        public bool InputTruncated, ParamsTruncated;

        /// <summary>
        /// Whether everything a grant would release is shown here in full. When the brief or the settings are cut short the
        /// companion can still refuse, but granting needs Mission Control, where all of it can be read.
        /// </summary>
        public bool ShownInFull { get { return !InputTruncated && !ParamsTruncated; } }

        /// <summary>A time limit as shown: never rounded down, so it never reads shorter than it is ("1 min 59 s", "10 min").</summary>
        public static string Duration(long ms)
        {
            long s = (ms + 999) / 1000, m = s / 60, r = s % 60;
            if (m == 0) return s + " s";
            return r == 0 ? m + " min" : m + " min " + r + " s";
        }
    }

    public sealed class ApprovalItem
    {
        public string Id, Action, Version;
        public long RequestedAt, ExpiresAt;
        public TaskSummary Task;
    }

    public sealed class ConversationRow
    {
        public string Id, Title, Model;
        public long UpdatedAt;
    }

    public sealed class TurnRow
    {
        public string Id, Prompt, Reply, Status;
        public long CreatedAt;
    }

    public sealed class Page<T>
    {
        public List<T> Rows = new List<T>();
        public bool Next;
        public ConversationRow Conversation;
    }

    public sealed class StreamEvent
    {
        /// <summary>accepted, delta, completed, failed, cancelled or duplicate. Anything else is dropped.</summary>
        public string Type;
        public string Text, Id, Status;
    }

    /// <summary>Parses the companion routes' replies (docs/COMPANION-API.md). Every string is capped and cleaned; ids are checked.</summary>
    public static class CompanionParse
    {
        public const int MaxTitle = 160, MaxShort = 64, MaxNote = 200, MaxInput = 700, MaxPrompt = 4096, MaxReply = 32000, MaxName = 80;
        static readonly Regex IdRx = new Regex("^[A-Za-z0-9_-]{1,80}$", RegexOptions.CultureInvariant);
        static readonly Regex Hex64 = new Regex("^[0-9a-f]{64}$", RegexOptions.CultureInvariant);
        static readonly Regex Hex16 = new Regex("^[0-9a-f]{16}$", RegexOptions.CultureInvariant);
        static readonly Regex CredRx = new Regex("^cc-[0-9a-f]{16}$", RegexOptions.CultureInvariant);
        static readonly string[] TaskStates = { "queued", "awaiting_approval", "running" };
        static readonly string[] TurnStates = { "pending", "queued", "generating", "streaming", "complete", "completed", "failed", "cancelled" };

        public static bool IsId(string s) { return s != null && IdRx.IsMatch(s); }
        public static bool IsVersion(string s) { return s != null && Hex64.IsMatch(s); }

        static readonly Regex ModelRx = new Regex("^[a-zA-Z0-9][a-zA-Z0-9._-]*:[a-zA-Z0-9][a-zA-Z0-9._-]*$", RegexOptions.CultureInvariant);

        /// <summary>The host's model name rule: name:tag, at most 100 characters, never a cloud or remote model.</summary>
        public static bool IsModel(string s)
        {
            return s != null && s.Length <= 100 && ModelRx.IsMatch(s) && s.IndexOf("cloud", StringComparison.OrdinalIgnoreCase) < 0 && s.IndexOf("remote", StringComparison.OrdinalIgnoreCase) < 0;
        }

        /// <summary>{"models":[{"name":"..."}],"status":...}: the names that pass IsModel, at most 50.</summary>
        public static List<string> Models(string text)
        {
            var arr = Json.Arr(Json.Get(Root(text, 256 * 1024), "models"));
            if (arr == null) throw new FormatException("no models");
            var list = new List<string>();
            foreach (var o in arr)
            {
                var name = Json.Str(Json.Obj(o), "name");
                if (IsModel(name) && !list.Contains(name) && list.Count < 50) list.Add(name);
            }
            return list;
        }

        static Dictionary<string, object> Root(string text, int max)
        {
            var root = Json.Obj(Json.Parse(text, max));
            if (root == null) throw new FormatException("not an object");
            return root;
        }

        static long Time(Dictionary<string, object> d, string key)
        {
            double n = Json.Num(d, key, 0);
            return n > 0 && n < 4102444800000 ? (long)n : 0;
        }

        static string OneOf(string s, string[] list) { return s != null && Array.IndexOf(list, s) >= 0 ? s : "unknown"; }

        public static SessionInfo Session(string text)
        {
            var root = Root(text, 16 * 1024);
            var cred = Json.Obj(Json.Get(root, "credential"));
            var s = new SessionInfo();
            var host = Json.Str(root, "hostId");
            s.HostId = host != null && Hex16.IsMatch(host) ? host : null;
            var id = Json.Str(cred, "id");
            s.CredentialId = id != null && CredRx.IsMatch(id) ? id : null;
            s.Name = UntrustedText.Line(Json.Str(cred, "name"), MaxName);
            s.ExpiresAt = Time(cred, "expiresAt");
            var scopes = Json.Arr(Json.Get(root, "scopes"));
            if (scopes != null)
                foreach (var o in scopes)
                {
                    if ("chat".Equals(o)) s.Chat = true;
                    if ("approvals".Equals(o)) s.Approvals = true;
                    if ("work".Equals(o)) s.Work = true;
                }
            if (s.HostId == null) throw new FormatException("no host id");
            return s;
        }

        public static List<ApprovalItem> Approvals(string text)
        {
            var list = new List<ApprovalItem>();
            var arr = Json.Arr(Json.Get(Root(text, 1024 * 1024), "approvals"));
            if (arr == null) throw new FormatException("no approvals");
            foreach (var o in arr)
            {
                var a = Json.Obj(o);
                var t = Json.Obj(Json.Get(a, "task"));
                var id = Json.Str(a, "id");
                var version = Json.Str(a, "version");
                // Without a valid id and version there is nothing that could be decided safely, so the row is left out.
                if (!IsId(id) || !IsVersion(version) || t == null) continue;
                var item = new ApprovalItem { Id = id, Version = version, Action = UntrustedText.Line(Json.Str(a, "action"), MaxShort), RequestedAt = Time(a, "requestedAt"), ExpiresAt = Time(a, "expiresAt") };
                item.Task = new TaskSummary
                {
                    Id = UntrustedText.Line(Json.Str(t, "id"), MaxName),
                    AgentId = UntrustedText.Line(Json.Str(t, "agentId"), MaxShort),
                    Title = UntrustedText.Line(Json.Str(t, "title"), MaxTitle),
                    State = OneOf(Json.Str(t, "state"), TaskStates),
                    StateNote = UntrustedText.Line(Json.Str(t, "stateNote"), MaxNote),
                    Attempt = (int)Math.Max(0, Math.Min(1000, Json.Num(t, "attempt", 0))),
                    Input = UntrustedText.Block(Json.Str(t, "input"), MaxInput),
                    InputTruncated = Json.Bool(t, "inputTruncated", false),
                    // What runs if granted; the version the host checks covers these too.
                    Kind = UntrustedText.Line(Json.Str(t, "kind"), MaxShort),
                    Route = UntrustedText.Line(Json.Str(t, "route"), MaxTitle),
                    Params = UntrustedText.Block(Json.Str(t, "params"), MaxInput),
                    ParamsTruncated = Json.Bool(t, "paramsTruncated", false),
                    BudgetId = UntrustedText.Line(Json.Str(t, "budgetId"), MaxShort),
                    Budget = UntrustedText.Line(Json.Str(t, "budget"), MaxTitle),
                    TimeoutMs = (long)Math.Max(0, Math.Min(7L * 24 * 3600 * 1000, Json.Num(t, "timeoutMs", 0))),
                    MaxAttempts = (int)Math.Max(0, Math.Min(100, Json.Num(t, "maxAttempts", 0))),
                };
                list.Add(item);
                if (list.Count >= 50) break;
            }
            return list;
        }

        public static ConversationRow Conversation(Dictionary<string, object> c)
        {
            var id = Json.Str(c, "id");
            if (!IsId(id)) return null;
            return new ConversationRow { Id = id, Title = UntrustedText.Line(Json.Str(c, "title"), MaxTitle), Model = UntrustedText.Line(Json.Str(c, "model"), MaxName), UpdatedAt = Time(c, "updated_at") };
        }

        public static ConversationRow Created(string text) { var c = Conversation(Root(text, 64 * 1024)); if (c == null) throw new FormatException("no id"); return c; }

        public static Page<ConversationRow> Conversations(string text)
        {
            var root = Root(text, 1024 * 1024);
            var rows = Json.Arr(Json.Get(root, "rows"));
            if (rows == null) throw new FormatException("no rows");
            var p = new Page<ConversationRow> { Next = Json.Bool(root, "next", false) };
            foreach (var o in rows)
            {
                var c = Conversation(Json.Obj(o));
                if (c != null && p.Rows.Count < 50) p.Rows.Add(c);
            }
            return p;
        }

        public static Page<TurnRow> Turns(string text)
        {
            var root = Root(text, 4 * 1024 * 1024);
            var rows = Json.Arr(Json.Get(root, "rows"));
            if (rows == null) throw new FormatException("no rows");
            var p = new Page<TurnRow> { Next = Json.Bool(root, "next", false), Conversation = Conversation(Json.Obj(Json.Get(root, "conversation"))) };
            foreach (var o in rows)
            {
                var r = Json.Obj(o);
                var id = Json.Str(r, "id");
                if (!IsId(id) || p.Rows.Count >= 50) continue;
                p.Rows.Add(new TurnRow { Id = id, Prompt = UntrustedText.Block(Json.Str(r, "prompt"), MaxPrompt), Reply = UntrustedText.Block(Json.Str(r, "reply"), MaxReply), Status = OneOf(Json.Str(r, "status"), TurnStates), CreatedAt = Time(r, "created_at") });
            }
            return p;
        }

        /// <summary>One line of the generate stream; null for anything not on the list.</summary>
        public static StreamEvent StreamLine(string line)
        {
            Dictionary<string, object> o;
            try { o = Json.Obj(Json.Parse(line, 64 * 1024)); }
            catch (FormatException) { return null; }
            var type = Json.Str(o, "type");
            switch (type)
            {
                case "accepted": { var id = Json.Str(o, "id"); return new StreamEvent { Type = type, Id = IsId(id) ? id : null }; }
                case "delta": { var t = Json.Str(o, "text"); return t == null ? null : new StreamEvent { Type = type, Text = t }; }
                case "completed": case "failed": case "cancelled": return new StreamEvent { Type = type };
                default: return null;
            }
        }

        /// <summary>A repeated request key: 200 {"id","status","duplicate":true} instead of a stream.</summary>
        public static StreamEvent Duplicate(string text)
        {
            var root = Root(text, 16 * 1024);
            if (!Json.Bool(root, "duplicate", false)) return null;
            var id = Json.Str(root, "id");
            return new StreamEvent { Type = "duplicate", Id = IsId(id) ? id : null, Status = OneOf(Json.Str(root, "status"), TurnStates) };
        }

        public static string ErrorCode(string text)
        {
            try { return Json.Str(Json.Obj(Json.Parse(text, 4096)), "error"); }
            catch (FormatException) { return null; }
        }

        public const int MaxMessage = 300;

        /// <summary>The error body's "message", cleaned to one line and capped; null if there is none.</summary>
        public static string ErrorMessage(string text)
        {
            try
            {
                var m = Json.Str(Json.Obj(Json.Parse(text, 4096)), "message");
                var clean = UntrustedText.Line(m, MaxMessage).Trim();
                return clean.Length == 0 ? null : clean;
            }
            catch (FormatException) { return null; }
        }
    }

    // ---------- transport ----------

    public sealed class ApiCall
    {
        public McAddress Address;
        /// <summary>The origin the credential is bound to; the final request URI must have exactly this origin.</summary>
        public string Origin;
        public string Method = "GET";
        /// <summary>Under /api/v1/companion/ only.</summary>
        public string Path;
        public string Query;
        /// <summary>A JSON body we built ourselves (POST only).</summary>
        public string Body;
        public Func<string, byte[]> TokenSource;
        public int DeadlineMs = 15000;
        public int MaxBytes = 4 * 1024 * 1024;
        /// <summary>Keep the server's short error message (cleaned, capped) for the caller. Only the work routes ask for it.</summary>
        public bool KeepMessage;
    }

    public sealed class ApiResult
    {
        public int Status;
        public ApiProblem Problem;
        /// <summary>The body, for the caller to parse at once. Never logged or stored.</summary>
        public string Text;
        public int RetryAfterSeconds;
        /// <summary>The server's error message, cleaned and capped, only when the call asked for it (ApiCall.KeepMessage). Shown, never logged or stored.</summary>
        public string Message;
    }

    /// <summary>
    /// Calls on /api/v1/companion/* with the interactive credential, under the same rules as the read-only feed: the route
    /// must be one of the companion routes, the final URI must have the credential's origin, never a proxy, never a redirect,
    /// the token decrypted per request into bytes that are cleared once the header is built, a deadline for the whole call,
    /// asynchronous I/O, and cancellation that aborts the connection. The read-only viewer token is never sent here.
    /// </summary>
    public static class ApiTransport
    {
        public const string Prefix = "/api/v1/companion/";
        static readonly Regex PathRx = new Regex("^/api/v1/companion/[A-Za-z0-9_/-]{1,200}$", RegexOptions.CultureInvariant);
        static readonly Regex QueryRx = new Regex("^[A-Za-z0-9_=&%.-]{0,512}$", RegexOptions.CultureInvariant);

        /// <summary>Builds and checks the request. Null with a problem when it must not be made.</summary>
        static HttpWebRequest Build(ApiCall c, out ApiProblem problem)
        {
            problem = ApiProblem.None;
            if (c == null || c.Address == null || c.Origin == null || c.TokenSource == null) { problem = ApiProblem.NotConnected; return null; }
            if (c.Path == null || !PathRx.IsMatch(c.Path) || c.Path.Contains("//") || c.Path.Contains("..")) { problem = ApiProblem.RouteRefused; return null; }
            if (c.Method != "GET" && c.Method != "POST") { problem = ApiProblem.RouteRefused; return null; }
            if (c.Query != null && !QueryRx.IsMatch(c.Query)) { problem = ApiProblem.RouteRefused; return null; }
            Uri uri;
            try
            {
                uri = c.Address.Endpoint(c.Path);
                if (!string.IsNullOrEmpty(c.Query)) uri = new UriBuilder(uri) { Query = c.Query }.Uri;
            }
            catch (ArgumentException) { problem = ApiProblem.RouteRefused; return null; }
            var final = McAddress.Of(uri);
            if (final == null || final.Origin != c.Origin || !uri.AbsolutePath.StartsWith(Prefix, StringComparison.Ordinal)) { problem = ApiProblem.OriginMismatch; return null; }
            HttpWebRequest req;
            try { req = (HttpWebRequest)WebRequest.Create(uri); }
            catch (Exception) { problem = ApiProblem.Network; return null; }
            req.Method = c.Method;
            req.Accept = "application/json, application/x-ndjson";
            req.UserAgent = "MissionControlCompanion/0.3";
            req.AllowAutoRedirect = false;
            req.Timeout = c.DeadlineMs;
            req.ReadWriteTimeout = c.DeadlineMs;
            req.KeepAlive = false;
            req.Proxy = null;
            if (c.Method == "POST")
            {
                req.Headers["x-mc-request"] = "1";
                req.ContentType = "application/json";
                // Send the small body at once instead of waiting for "100 Continue".
                req.ServicePoint.Expect100Continue = false;
            }
            byte[] token = null;
            try
            {
                token = c.TokenSource(final.Origin);
                // Only the interactive credential, in its exact shape; never the read-only viewer token.
                if (!InteractiveToken.HasShape(token)) { problem = ApiProblem.OriginMismatch; return null; }
                req.Headers[HttpRequestHeader.Authorization] = "Bearer " + Encoding.ASCII.GetString(token);
            }
            catch (Exception) { problem = ApiProblem.OriginMismatch; return null; }
            finally { if (token != null) Array.Clear(token, 0, token.Length); }
            return req;
        }

        static async Task<string> ReadAll(Stream s, int max, CancellationToken ct)
        {
            using (var body = new MemoryStream())
            {
                var chunk = new byte[8192];
                int got;
                while ((got = await s.ReadAsync(chunk, 0, chunk.Length, ct).ConfigureAwait(false)) > 0)
                {
                    body.Write(chunk, 0, got);
                    if (body.Length > max) throw new InvalidDataException("too large");
                }
                return new UTF8Encoding(false, true).GetString(body.GetBuffer(), 0, (int)body.Length);
            }
        }

        static int RetryAfter(WebResponse r)
        {
            int n;
            var h = r == null ? null : r.Headers["retry-after"];
            return h != null && int.TryParse(h.Trim(), NumberStyles.None, CultureInfo.InvariantCulture, out n) ? Math.Min(3600, n) : 0;
        }

        static async Task WriteBody(HttpWebRequest req, ApiCall c, CancellationToken ct)
        {
            if (c.Method != "POST") return;
            var bytes = Encoding.UTF8.GetBytes(c.Body ?? "{}");
            req.ContentLength = bytes.Length;
            using (var s = await req.GetRequestStreamAsync().ConfigureAwait(false))
                await s.WriteAsync(bytes, 0, bytes.Length, ct).ConfigureAwait(false);
        }

        /// <summary>A non-2xx answer: its status and our category for its error code. Its body is not kept.</summary>
        static async Task<ApiResult> Failure(HttpWebResponse resp, CancellationToken ct, bool keepMessage)
        {
            var r = new ApiResult { Status = (int)resp.StatusCode, RetryAfterSeconds = RetryAfter(resp) };
            string code = null;
            try
            {
                using (var s = resp.GetResponseStream())
                {
                    var body = await ReadAll(s, 4096, ct).ConfigureAwait(false);
                    code = CompanionParse.ErrorCode(body);
                    if (keepMessage) r.Message = CompanionParse.ErrorMessage(body);
                }
            }
            catch (Exception) { }
            r.Problem = Problems.From(r.Status, code);
            return r;
        }

        static ApiProblem Classify(Exception e, CancellationToken caller, bool timedOut)
        {
            if (caller.IsCancellationRequested) return ApiProblem.Cancelled;
            if (timedOut) return ApiProblem.Timeout;
            var we = e as WebException;
            if (we != null && (we.Status == WebExceptionStatus.Timeout || we.Status == WebExceptionStatus.RequestCanceled)) return ApiProblem.Timeout;
            if (e is InvalidDataException) return ApiProblem.TooLarge;
            if (e is ArgumentException || e is DecoderFallbackException) return ApiProblem.Unreadable;
            return ApiProblem.Network;
        }

        /// <summary>One JSON call.</summary>
        public static async Task<ApiResult> SendAsync(ApiCall c, CancellationToken cancel)
        {
            ApiProblem p;
            if (cancel.IsCancellationRequested) return new ApiResult { Problem = ApiProblem.Cancelled };
            var req = Build(c, out p);
            if (req == null) return new ApiResult { Problem = p };
            var clock = Stopwatch.StartNew();
            using (var cts = CancellationTokenSource.CreateLinkedTokenSource(cancel))
            {
                cts.CancelAfter(c.DeadlineMs);
                using (cts.Token.Register(() => { try { req.Abort(); } catch (Exception) { } }))
                {
                    HttpWebResponse failed = null;
                    try
                    {
                        await WriteBody(req, c, cts.Token).ConfigureAwait(false);
                        using (var resp = (HttpWebResponse)await req.GetResponseAsync().ConfigureAwait(false))
                        {
                            int status = (int)resp.StatusCode;
                            if (status < 200 || status > 299) return await Failure(resp, cts.Token, c.KeepMessage).ConfigureAwait(false);
                            string text;
                            using (var s = resp.GetResponseStream()) text = await ReadAll(s, c.MaxBytes, cts.Token).ConfigureAwait(false);
                            if (cts.IsCancellationRequested || clock.ElapsedMilliseconds > c.DeadlineMs)
                                return new ApiResult { Status = status, Problem = cancel.IsCancellationRequested ? ApiProblem.Cancelled : ApiProblem.Timeout };
                            return new ApiResult { Status = status, Text = text };
                        }
                    }
                    catch (WebException e)
                    {
                        // C# 5 cannot await inside a catch, so an error answer is read just after it.
                        failed = e.Response as HttpWebResponse;
                        if (failed == null || cts.IsCancellationRequested)
                        {
                            if (failed != null) failed.Dispose();
                            return new ApiResult { Problem = Classify(e, cancel, cts.IsCancellationRequested) };
                        }
                    }
                    catch (Exception e) { return new ApiResult { Problem = Classify(e, cancel, cts.IsCancellationRequested && !cancel.IsCancellationRequested) }; }
                    using (failed) return await Failure(failed, CancellationToken.None, c.KeepMessage).ConfigureAwait(false);
                }
            }
        }

        /// <summary>
        /// The generate stream: newline-delimited JSON, one event a line, handed to onEvent as it arrives. headersMs limits the
        /// wait for the answer to start, idleMs the gap between reads, totalMs the whole reply. Cancelling aborts the
        /// connection, which is how Mission Control is told to stop this reply (and only this reply).
        /// </summary>
        public static async Task<ApiResult> StreamAsync(ApiCall c, Action<StreamEvent> onEvent, int headersMs, int idleMs, int totalMs, CancellationToken cancel)
        {
            ApiProblem p;
            if (cancel.IsCancellationRequested) return new ApiResult { Problem = ApiProblem.Cancelled };
            c.DeadlineMs = Math.Max(c.DeadlineMs, totalMs);
            var req = Build(c, out p);
            if (req == null) return new ApiResult { Problem = p };
            req.Timeout = headersMs;
            req.ReadWriteTimeout = idleMs;
            using (var total = CancellationTokenSource.CreateLinkedTokenSource(cancel))
            using (var idle = CancellationTokenSource.CreateLinkedTokenSource(total.Token))
            {
                total.CancelAfter(totalMs);
                idle.CancelAfter(headersMs);
                using (idle.Token.Register(() => { try { req.Abort(); } catch (Exception) { } }))
                {
                    HttpWebResponse failed = null;
                    try
                    {
                        await WriteBody(req, c, idle.Token).ConfigureAwait(false);
                        using (var resp = (HttpWebResponse)await req.GetResponseAsync().ConfigureAwait(false))
                        {
                            int status = (int)resp.StatusCode;
                            if (status < 200 || status > 299) return await Failure(resp, idle.Token, false).ConfigureAwait(false);
                            var type = resp.ContentType ?? "";
                            using (var s = resp.GetResponseStream())
                            {
                                if (!type.StartsWith("application/x-ndjson", StringComparison.OrdinalIgnoreCase))
                                {
                                    // A repeated request key answers with the earlier turn instead of running it again.
                                    var dup = CompanionParse.Duplicate(await ReadAll(s, 16 * 1024, idle.Token).ConfigureAwait(false));
                                    if (dup == null) return new ApiResult { Status = status, Problem = ApiProblem.Unreadable };
                                    onEvent(dup);
                                    return new ApiResult { Status = status };
                                }
                                var line = new MemoryStream();
                                var chunk = new byte[4096];
                                long seen = 0;
                                bool ended = false;
                                var utf8 = new UTF8Encoding(false, true);
                                while (!ended)
                                {
                                    idle.CancelAfter(idleMs);
                                    int got = await s.ReadAsync(chunk, 0, chunk.Length, idle.Token).ConfigureAwait(false);
                                    if (got <= 0) break;
                                    seen += got;
                                    if (seen > c.MaxBytes) return new ApiResult { Status = status, Problem = ApiProblem.TooLarge };
                                    for (int i = 0; i < got; i++)
                                    {
                                        if (chunk[i] != (byte)'\n') { line.WriteByte(chunk[i]); if (line.Length > 64 * 1024) return new ApiResult { Status = status, Problem = ApiProblem.TooLarge }; continue; }
                                        string text;
                                        try { text = utf8.GetString(line.GetBuffer(), 0, (int)line.Length); }
                                        catch (ArgumentException) { return new ApiResult { Status = status, Problem = ApiProblem.Unreadable }; }
                                        line.SetLength(0);
                                        var e = text.Trim().Length == 0 ? null : CompanionParse.StreamLine(text);
                                        if (e == null) continue;
                                        if (idle.IsCancellationRequested) break;
                                        onEvent(e);
                                        if (e.Type == "completed" || e.Type == "failed" || e.Type == "cancelled") { ended = true; break; }
                                    }
                                }
                                if (cancel.IsCancellationRequested) return new ApiResult { Status = status, Problem = ApiProblem.Cancelled };
                                if (!ended) return new ApiResult { Status = status, Problem = idle.IsCancellationRequested ? ApiProblem.Timeout : ApiProblem.Network };
                                return new ApiResult { Status = status };
                            }
                        }
                    }
                    catch (WebException e)
                    {
                        // C# 5 cannot await inside a catch, so an error answer is read just after it.
                        failed = e.Response as HttpWebResponse;
                        if (failed == null || idle.IsCancellationRequested)
                        {
                            if (failed != null) failed.Dispose();
                            return new ApiResult { Problem = Classify(e, cancel, idle.IsCancellationRequested) };
                        }
                    }
                    catch (Exception e) { return new ApiResult { Problem = Classify(e, cancel, idle.IsCancellationRequested && !cancel.IsCancellationRequested) }; }
                    using (failed) return await Failure(failed, CancellationToken.None, false).ConfigureAwait(false);
                }
            }
        }
    }

    // ---------- the client: one per connected interactive credential ----------

    public sealed class Outcome<T>
    {
        public T Value;
        public ApiProblem Problem;
        public int Status;
        /// <summary>The server's own short message for a refused work call (cleaned, capped), or null.</summary>
        public string Message;
        public bool Ok { get { return Problem == ApiProblem.None; } }
    }

    /// <summary>
    /// The interactive client. It exists only when an interactive credential is stored for the configured address; the
    /// read-only mode has none and so cannot call these routes. After a 401 it stops (the user must connect again); after a
    /// 429 it makes no request until the retry-after time has passed. It never retries a decision by itself.
    /// </summary>
    public sealed partial class InteractiveClient
    {
        readonly McAddress address;
        readonly string origin;
        readonly Func<string, byte[]> tokenSource;
        readonly Func<long> nowMs;
        long blockedUntil = -1;
        public bool Refused { get; private set; }
        public bool HostMismatch { get; private set; }
        public SessionInfo Session { get; private set; }
        public int Requests;

        public InteractiveClient(McAddress address, Func<string, byte[]> tokenSource, Func<long> nowMs)
        {
            this.address = address;
            origin = address == null ? null : address.Origin;
            this.tokenSource = tokenSource;
            this.nowMs = nowMs ?? (() => Environment.TickCount);
        }

        public bool Ready { get { return Session != null && !Refused && !HostMismatch; } }

        /// <summary>Seconds left before another request may be made after a 429, or 0.</summary>
        public int WaitSeconds { get { long left = blockedUntil - nowMs(); return blockedUntil < 0 || left <= 0 ? 0 : (int)((left + 999) / 1000); } }

        ApiCall Call(string method, string path, string query, string body)
        {
            return new ApiCall { Address = address, Origin = origin, Method = method, Path = path, Query = query, Body = body, TokenSource = tokenSource };
        }

        ApiProblem Gate(bool needSession)
        {
            if (address == null || tokenSource == null) return ApiProblem.NotConnected;
            if (Refused) return ApiProblem.Unauthorised;
            if (HostMismatch) return ApiProblem.HostMismatch;
            if (WaitSeconds > 0) return ApiProblem.RateLimited;
            if (needSession && Session == null) return ApiProblem.NotConnected;
            return ApiProblem.None;
        }

        void Note(ApiResult r)
        {
            if (r.Problem == ApiProblem.Unauthorised) Refused = true;
            if (r.Problem == ApiProblem.RateLimited) blockedUntil = nowMs() + 1000L * Math.Max(60, r.RetryAfterSeconds);
        }

        async Task<Outcome<T>> Run<T>(ApiCall call, bool needSession, Func<string, T> parse, CancellationToken ct)
        {
            var o = new Outcome<T>();
            o.Problem = Gate(needSession);
            if (o.Problem != ApiProblem.None) return o;
            Interlocked.Increment(ref Requests);
            var r = await ApiTransport.SendAsync(call, ct).ConfigureAwait(false);
            Note(r);
            o.Status = r.Status;
            o.Problem = r.Problem;
            o.Message = r.Message;
            if (r.Problem != ApiProblem.None) return o;
            try { o.Value = parse(r.Text); }
            catch (FormatException) { o.Problem = ApiProblem.Unreadable; }
            return o;
        }

        /// <summary>GET session: checks the credential and that its host id is this Mission Control's.</summary>
        public async Task<Outcome<SessionInfo>> ConnectAsync(CancellationToken ct)
        {
            var o = await Run(Call("GET", Prefix + "session", null, null), false, CompanionParse.Session, ct).ConfigureAwait(false);
            if (!o.Ok) return o;
            byte[] t = null;
            string mine;
            try { t = tokenSource(origin); mine = InteractiveToken.HostIdOf(t); }
            finally { if (t != null) Array.Clear(t, 0, t.Length); }
            if (mine == null || mine != o.Value.HostId) { HostMismatch = true; o.Problem = ApiProblem.HostMismatch; o.Value = null; return o; }
            Session = o.Value;
            return o;
        }

        const string Prefix = ApiTransport.Prefix;

        public Task<Outcome<List<ApprovalItem>>> ApprovalsAsync(CancellationToken ct)
        {
            return Run(Call("GET", Prefix + "approvals", null, null), true, CompanionParse.Approvals, ct);
        }

        /// <summary>Sends one decision exactly as confirmed. Callers get here only through ApprovalFlow.Confirm.</summary>
        public Task<Outcome<bool>> DecideAsync(DecisionRequest d, CancellationToken ct)
        {
            if (d == null || !CompanionParse.IsId(d.ApprovalId) || !CompanionParse.IsVersion(d.Version))
                return Task.FromResult(new Outcome<bool> { Problem = ApiProblem.Invalid });
            var body = "{\"grant\":" + (d.Grant ? "true" : "false") + ",\"version\":" + Json.Quote(d.Version) + "}";
            return Run(Call("POST", Prefix + "approvals/" + d.ApprovalId + "/decide", null, body), true, text => true, ct);
        }

        public Task<Outcome<Page<ConversationRow>>> ConversationsAsync(int page, string search, CancellationToken ct)
        {
            var q = "page=" + Math.Max(0, Math.Min(10000, page)).ToString(CultureInfo.InvariantCulture);
            if (!string.IsNullOrEmpty(search)) q += "&q=" + Uri.EscapeDataString(search.Length > 128 ? search.Substring(0, 128) : search);
            return Run(Call("GET", Prefix + "ozo/conversations", q, null), true, CompanionParse.Conversations, ct);
        }

        /// <summary>GET ozo/models: the installed models' names (checked against the host's own name rule).</summary>
        public Task<Outcome<List<string>>> ModelsAsync(CancellationToken ct)
        {
            return Run(Call("GET", Prefix + "ozo/models", null, null), true, CompanionParse.Models, ct);
        }

        /// <summary>
        /// Creates a conversation for one installed model (Mission Control refuses to generate for a conversation without
        /// one), never with saved memory.
        /// </summary>
        public Task<Outcome<ConversationRow>> CreateConversationAsync(string title, string model, CancellationToken ct)
        {
            if (!CompanionParse.IsModel(model)) return Task.FromResult(new Outcome<ConversationRow> { Problem = ApiProblem.OzoModelUnavailable });
            var body = "{\"title\":" + Json.Quote(ChatFlow.TitleFrom(title)) + ",\"model\":" + Json.Quote(model) + ",\"personality\":\"classic\",\"detail\":\"standard\",\"useMemory\":false}";
            return Run(Call("POST", Prefix + "ozo/conversations", null, body), true, CompanionParse.Created, ct);
        }

        public Task<Outcome<Page<TurnRow>>> ConversationAsync(string id, int page, CancellationToken ct)
        {
            if (!CompanionParse.IsId(id)) return Task.FromResult(new Outcome<Page<TurnRow>> { Problem = ApiProblem.Invalid });
            return Run(Call("GET", Prefix + "ozo/conversations/" + id, "page=" + Math.Max(0, page).ToString(CultureInfo.InvariantCulture), null), true, CompanionParse.Turns, ct);
        }

        /// <summary>Asks Mission Control to stop this conversation's reply (the user's Cancel). Nothing else is ever cancelled.</summary>
        public Task<Outcome<bool>> CancelReplyAsync(string conversationId, CancellationToken ct)
        {
            if (!CompanionParse.IsId(conversationId)) return Task.FromResult(new Outcome<bool> { Problem = ApiProblem.Invalid });
            return Run(Call("POST", Prefix + "ozo/conversations/" + conversationId + "/cancel", null, "{}"), true, text => true, ct);
        }

        /// <summary>Streams one reply. Cancelling the token closes the connection, which stops this reply only.</summary>
        public async Task<Outcome<bool>> GenerateAsync(GenerateRequest g, Action<StreamEvent> onEvent, CancellationToken ct)
        {
            var o = new Outcome<bool>();
            if (g == null || !CompanionParse.IsId(g.ConversationId)) { o.Problem = ApiProblem.Invalid; return o; }
            o.Problem = Gate(true);
            if (o.Problem != ApiProblem.None) return o;
            Interlocked.Increment(ref Requests);
            var r = await ApiTransport.StreamAsync(Call("POST", Prefix + "ozo/conversations/" + g.ConversationId + "/generate", null, g.Body), onEvent, 30000, 120000, 15 * 60000, ct).ConfigureAwait(false);
            Note(r);
            o.Status = r.Status;
            o.Problem = r.Problem;
            o.Value = r.Problem == ApiProblem.None;
            return o;
        }
    }

    // ---------- the panel's two flows, as small state machines ----------

    public sealed class DecisionRequest
    {
        public string ApprovalId, Version;
        public bool Grant;
    }

    public enum ApprovalStep { Idle, Confirming, Sending, Done, NeedsRefresh, Failed }

    /// <summary>
    /// Granting or refusing needs an explicit confirmation of exactly what was shown; a decision is sent once, and after
    /// any 409 nothing is resent: the list must be fetched again and shown first.
    /// </summary>
    public sealed class ApprovalFlow
    {
        public ApprovalStep Step { get; private set; }
        public ApprovalItem Item { get; private set; }
        public bool Grant { get; private set; }
        public ApiProblem Problem { get; private set; }

        public bool Ask(ApprovalItem item, bool grant)
        {
            if (Step == ApprovalStep.Sending || item == null || !CompanionParse.IsVersion(item.Version)) return false;
            Item = item; Grant = grant; Problem = ApiProblem.None;
            Step = ApprovalStep.Confirming;
            return true;
        }

        /// <summary>The user confirmed: the one request to send, or null if nothing is waiting for confirmation.</summary>
        public DecisionRequest Confirm()
        {
            if (Step != ApprovalStep.Confirming) return null;
            Step = ApprovalStep.Sending;
            return new DecisionRequest { ApprovalId = Item.Id, Version = Item.Version, Grant = Grant };
        }

        public void Dismiss() { if (Step == ApprovalStep.Confirming) { Step = ApprovalStep.Idle; Item = null; } }

        public void Finished(ApiProblem p)
        {
            if (Step != ApprovalStep.Sending) return;
            Problem = p;
            Step = p == ApiProblem.None ? ApprovalStep.Done : Problems.NeedsRefresh(p) ? ApprovalStep.NeedsRefresh : ApprovalStep.Failed;
            Item = null;
        }

        /// <summary>The list was fetched again: a new decision may be asked for.</summary>
        public void Refreshed() { if (Step != ApprovalStep.Sending && Step != ApprovalStep.Confirming) Step = ApprovalStep.Idle; }
    }

    public sealed class GenerateRequest
    {
        public string ConversationId, RequestKey, Body;
    }

    public enum ChatStep { Idle, Sending, Streaming, Completed, Failed, Cancelled }

    /// <summary>
    /// One reply at a time. The reply text lives only here, in memory, capped; it is never written anywhere. A reply cut off by
    /// a dropped connection can be retried with the same request key and body, which Mission Control recognises instead of
    /// running it twice.
    /// </summary>
    public sealed class ChatFlow
    {
        public const int MaxPromptBytes = 4096;
        readonly StringBuilder reply = new StringBuilder();
        public ChatStep Step { get; private set; }
        public ApiProblem Problem { get; private set; }
        public GenerateRequest Current { get; private set; }
        public bool CanRetrySame { get; private set; }
        public bool ReplyCapped { get; private set; }
        public string GenerationId { get; private set; }

        public bool Busy { get { return Step == ChatStep.Sending || Step == ChatStep.Streaming; } }
        public string Reply { get { return UntrustedText.Block(reply.ToString(), CompanionParse.MaxReply); } }

        /// <summary>Why a prompt cannot be sent, or null.</summary>
        public static string CheckPrompt(string prompt)
        {
            if (string.IsNullOrWhiteSpace(prompt)) return "Type a message first.";
            if (Encoding.UTF8.GetByteCount(prompt) > MaxPromptBytes) return "That message is too long (at most 4,096 bytes).";
            return null;
        }

        /// <summary>A conversation title from the first message: one line, at most 60 characters and 160 bytes.</summary>
        public static string TitleFrom(string text)
        {
            var t = UntrustedText.Line((text ?? "").Trim(), 60).Trim();
            if (t.Length == 0) t = "Desktop companion";
            while (Encoding.UTF8.GetByteCount(t) > 160) t = t.Substring(0, t.Length - 1);
            return t;
        }

        public GenerateRequest Start(string conversationId, string prompt, Guid key)
        {
            if (Busy || CheckPrompt(prompt) != null || !CompanionParse.IsId(conversationId)) return null;
            return Begin(new GenerateRequest { ConversationId = conversationId, RequestKey = key.ToString("D"), Body = "{\"requestKey\":" + Json.Quote(key.ToString("D")) + ",\"prompt\":" + Json.Quote(prompt) + ",\"critical\":false,\"memories\":[]}" });
        }

        /// <summary>Retries a failed or cancelled turn on Mission Control (a new request key).</summary>
        public GenerateRequest RetryTurn(string conversationId, string turnId, Guid key)
        {
            if (Busy || !CompanionParse.IsId(conversationId) || !CompanionParse.IsId(turnId)) return null;
            return Begin(new GenerateRequest { ConversationId = conversationId, RequestKey = key.ToString("D"), Body = "{\"requestKey\":" + Json.Quote(key.ToString("D")) + ",\"retryOf\":" + Json.Quote(turnId) + ",\"critical\":false,\"memories\":[]}" });
        }

        /// <summary>The same request again (same key, same body) after the connection dropped.</summary>
        public GenerateRequest RetrySame()
        {
            if (Busy || !CanRetrySame || Current == null) return null;
            return Begin(Current);
        }

        GenerateRequest Begin(GenerateRequest g)
        {
            reply.Length = 0;
            ReplyCapped = false;
            GenerationId = null;
            Problem = ApiProblem.None;
            CanRetrySame = false;
            Current = g;
            Step = ChatStep.Sending;
            return g;
        }

        public void OnEvent(StreamEvent e)
        {
            if (!Busy || e == null) return;
            switch (e.Type)
            {
                case "accepted": GenerationId = e.Id; Step = ChatStep.Streaming; break;
                case "delta":
                    Step = ChatStep.Streaming;
                    if (reply.Length + e.Text.Length > CompanionParse.MaxReply) { ReplyCapped = true; reply.Append(e.Text, 0, Math.Max(0, CompanionParse.MaxReply - reply.Length)); }
                    else reply.Append(e.Text);
                    break;
                case "completed": Step = ChatStep.Completed; break;
                case "failed": Step = ChatStep.Failed; break;
                case "cancelled": Step = ChatStep.Cancelled; break;
                case "duplicate": Step = ChatStep.Completed; break; // already handled earlier; the history shows it
            }
        }

        /// <summary>The call ended. Without a final event, a dropped connection may be retried with the same key.</summary>
        public void Ended(ApiProblem p)
        {
            if (!Busy) return;
            Problem = p;
            if (p == ApiProblem.Cancelled) { Step = ChatStep.Cancelled; return; }
            Step = ChatStep.Failed;
            CanRetrySame = p == ApiProblem.Network || p == ApiProblem.Timeout;
        }
    }
}
