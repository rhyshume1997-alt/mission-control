using System;
using System.Collections.Generic;
using System.Drawing;
using System.Globalization;
using System.Linq;
using System.Text;
using System.Threading;
using System.Windows.Forms;
using MissionControlCompanion.Core;
using FormsTimer = System.Windows.Forms.Timer;

namespace MissionControlCompanion
{
    /// <summary>
    /// Ozo chat and pending approvals, through the interactive companion credential. Everything Mission Control sends is
    /// shown as plain text only (cleaned and capped by UntrustedText) and is never written anywhere. A decision is sent only
    /// after an explicit confirmation of exactly what is shown. Closing this window (or the companion) stops only its own
    /// streaming reply; agent tasks and missions keep running on Mission Control.
    /// </summary>
    sealed partial class InteractiveWindow : Form
    {
        readonly InteractiveClient client;
        readonly string missionControlUrl;
        readonly CancellationTokenSource life = new CancellationTokenSource();
        CancellationTokenSource streaming;
        readonly ChatFlow chat = new ChatFlow();
        readonly ApprovalFlow decision = new ApprovalFlow();
        readonly FormsTimer approvalsTimer = new FormsTimer { Interval = 20000 };
        readonly FormsTimer redraw = new FormsTimer { Interval = 150 };

        readonly Label header = Plain(""), chatStatus = Plain(""), approvalStatus = Plain("");
        readonly ListBox conversations = new ListBox { IntegralHeight = false };
        readonly TextBox history = new TextBox { Multiline = true, ReadOnly = true, ScrollBars = ScrollBars.Vertical, WordWrap = true };
        readonly TextBox prompt = new TextBox { Multiline = true, ScrollBars = ScrollBars.Vertical, AcceptsReturn = true };
        readonly Button send = new Button { Text = "Send", AutoSize = true }, cancel = new Button { Text = "Stop reply", AutoSize = true, Enabled = false },
            retry = new Button { Text = "Try again", AutoSize = true, Enabled = false }, newChat = new Button { Text = "New conversation", AutoSize = true },
            more = new Button { Text = "More", AutoSize = true, Enabled = false };
        readonly ListBox approvals = new ListBox { IntegralHeight = false };
        readonly TextBox approvalDetail = new TextBox { Multiline = true, ReadOnly = true, ScrollBars = ScrollBars.Vertical, WordWrap = true };
        readonly Button grant = new Button { Text = "Grant…", AutoSize = true, Enabled = false }, refuse = new Button { Text = "Refuse…", AutoSize = true, Enabled = false },
            refresh = new Button { Text = "Refresh", AutoSize = true };
        readonly TabControl tabs = new TabControl { Dock = DockStyle.Fill };

        readonly List<ConversationRow> rows = new List<ConversationRow>();
        List<TurnRow> turns = new List<TurnRow>();
        List<ApprovalItem> pending = new List<ApprovalItem>();
        string currentConversation;
        int page;
        bool busy;

        public InteractiveWindow(InteractiveClient client, string missionControlUrl)
        {
            this.client = client;
            this.missionControlUrl = missionControlUrl;
            Text = WorkView.WindowTitle(null);
            StartPosition = FormStartPosition.CenterScreen;
            AutoScaleMode = AutoScaleMode.Dpi;
            Font = new Font("Segoe UI", 9f);
            ClientSize = new Size(900, 600);
            MinimumSize = new Size(640, 420);
            TopMost = true;
            ShowInTaskbar = true;

            var chatPage = new TabPage("Ozo");
            var left = new TableLayoutPanel { Dock = DockStyle.Fill, ColumnCount = 1, RowCount = 3 };
            left.RowStyles.Add(new RowStyle(SizeType.Percent, 100));
            left.RowStyles.Add(new RowStyle(SizeType.AutoSize));
            left.RowStyles.Add(new RowStyle(SizeType.AutoSize));
            conversations.Dock = DockStyle.Fill;
            left.Controls.Add(conversations);
            var leftButtons = new FlowLayoutPanel { AutoSize = true, Dock = DockStyle.Fill };
            leftButtons.Controls.Add(newChat); leftButtons.Controls.Add(more);
            left.Controls.Add(leftButtons);
            var right = new TableLayoutPanel { Dock = DockStyle.Fill, ColumnCount = 1, RowCount = 4 };
            right.RowStyles.Add(new RowStyle(SizeType.Percent, 75));
            right.RowStyles.Add(new RowStyle(SizeType.Percent, 25));
            right.RowStyles.Add(new RowStyle(SizeType.AutoSize));
            right.RowStyles.Add(new RowStyle(SizeType.AutoSize));
            history.Dock = DockStyle.Fill; prompt.Dock = DockStyle.Fill;
            right.Controls.Add(history);
            right.Controls.Add(prompt);
            var chatButtons = new FlowLayoutPanel { AutoSize = true, Dock = DockStyle.Fill };
            chatButtons.Controls.Add(send); chatButtons.Controls.Add(cancel); chatButtons.Controls.Add(retry);
            right.Controls.Add(chatButtons);
            right.Controls.Add(chatStatus);
            var split = new SplitContainer { Dock = DockStyle.Fill, SplitterDistance = 240 };
            split.Panel1.Controls.Add(left);
            split.Panel2.Controls.Add(right);
            chatPage.Controls.Add(split);

            var approvalPage = new TabPage("Approvals");
            var a = new TableLayoutPanel { Dock = DockStyle.Fill, ColumnCount = 1, RowCount = 4 };
            a.RowStyles.Add(new RowStyle(SizeType.Percent, 35));
            a.RowStyles.Add(new RowStyle(SizeType.Percent, 65));
            a.RowStyles.Add(new RowStyle(SizeType.AutoSize));
            a.RowStyles.Add(new RowStyle(SizeType.AutoSize));
            approvals.Dock = DockStyle.Fill; approvalDetail.Dock = DockStyle.Fill;
            a.Controls.Add(approvals);
            a.Controls.Add(approvalDetail);
            var ab = new FlowLayoutPanel { AutoSize = true, Dock = DockStyle.Fill };
            ab.Controls.Add(grant); ab.Controls.Add(refuse); ab.Controls.Add(refresh);
            a.Controls.Add(ab);
            a.Controls.Add(approvalStatus);
            approvalPage.Controls.Add(a);

            tabs.TabPages.Add(chatPage);
            tabs.TabPages.Add(approvalPage);
            BuildWorkPage(); // added to the tabs only if the credential has the work scope
            var outer = new TableLayoutPanel { Dock = DockStyle.Fill, ColumnCount = 1, RowCount = 3, Padding = new Padding(8) };
            outer.RowStyles.Add(new RowStyle(SizeType.AutoSize));
            outer.RowStyles.Add(new RowStyle(SizeType.Percent, 100));
            outer.RowStyles.Add(new RowStyle(SizeType.AutoSize));
            outer.Controls.Add(header);
            outer.Controls.Add(tabs);
            var open = new LinkLabel { Text = "Open in Mission Control", AutoSize = true };
            open.LinkClicked += delegate { OpenMissionControl("/office"); };
            outer.Controls.Add(open);
            Controls.Add(outer);

            conversations.SelectedIndexChanged += delegate { var i = conversations.SelectedIndex; if (i >= 0 && i < rows.Count) LoadConversation(rows[i].Id); };
            newChat.Click += delegate { currentConversation = null; conversations.ClearSelected(); turns = new List<TurnRow>(); ShowHistory(); chatStatus.Text = "New conversation: it starts when you send the first message. Saved memory is never used from the companion."; prompt.Focus(); };
            more.Click += delegate { page++; LoadConversations(false); };
            send.Click += delegate { Send(); };
            cancel.Click += delegate { StopReply(true); };
            retry.Click += delegate { RetrySame(); };
            approvals.SelectedIndexChanged += delegate { ShowApproval(); };
            refresh.Click += delegate { LoadApprovals(); };
            grant.Click += delegate { Decide(true); };
            refuse.Click += delegate { Decide(false); };
            approvalsTimer.Tick += delegate { if (Visible && tabs.SelectedIndex == 1 && decision.Step != ApprovalStep.Confirming && decision.Step != ApprovalStep.Sending) LoadApprovals(); };
            redraw.Tick += delegate { redraw.Stop(); ShowHistory(); };
            FormClosing += delegate
            {
                // Only this window's own streaming reply is stopped (closing the connection); nothing else is cancelled.
                approvalsTimer.Stop();
                workTimer.Stop();
                if (streaming != null) streaming.Cancel();
                life.Cancel();
            };
            Shown += delegate { Start(); };
        }

        static Label Plain(string text) { return new Label { Text = text, AutoSize = true, UseMnemonic = false, MaximumSize = new Size(780, 0), Margin = new Padding(3, 4, 3, 4) }; }

        /// <summary>Line breaks for a Windows text box. The text is already cleaned and capped.</summary>
        static string Box(string s) { return (s ?? "").Replace("\r", "").Replace("\n", "\r\n"); }

        static string When(long ms)
        {
            if (ms <= 0) return "?";
            return new DateTime(1970, 1, 1, 0, 0, 0, DateTimeKind.Utc).AddMilliseconds(ms).ToLocalTime().ToString("d MMM HH:mm", CultureInfo.InvariantCulture);
        }

        void OpenMissionControl(string path)
        {
            var a = McAddress.Parse(missionControlUrl);
            if (a == null) return;
            try { System.Diagnostics.Process.Start(new System.Diagnostics.ProcessStartInfo(a.Endpoint(path).AbsoluteUri) { UseShellExecute = true }); }
            catch (Exception e) { Log.Write("Could not open the browser (" + e.GetType().Name + ")."); }
        }

        void Problem(Label where, ApiProblem p)
        {
            where.Text = p == ApiProblem.RateLimited ? Problems.Text(p) + " (about " + client.WaitSeconds + " s)" : Problems.Text(p);
            if (p == ApiProblem.Unauthorised || p == ApiProblem.HostMismatch)
            {
                header.Text = Problems.Text(p);
                send.Enabled = retry.Enabled = grant.Enabled = refuse.Enabled = false;
            }
        }

        async void Start()
        {
            header.Text = "Connecting…";
            if (!client.Ready)
            {
                var s = await client.ConnectAsync(life.Token);
                if (IsDisposed) return;
                if (!s.Ok) { header.Text = Problems.Text(s.Problem); send.Enabled = newChat.Enabled = refresh.Enabled = false; return; }
            }
            var info = client.Session;
            var days = info.ExpiresAt <= 0 ? -1 : (info.ExpiresAt - (long)(DateTime.UtcNow - new DateTime(1970, 1, 1, 0, 0, 0, DateTimeKind.Utc)).TotalMilliseconds) / 86400000.0;
            header.Text = "Connected as companion credential \"" + info.Name + "\"" + (days >= 0 ? string.Format(CultureInfo.InvariantCulture, ", expires in {0:0} days", Math.Floor(days)) : "") + "." +
                (days >= 0 && days < 7 ? " It expires soon: the operator can rotate it on the Agents page." : "");
            if (!info.Chat) { chatStatus.Text = "This credential is not allowed to chat."; send.Enabled = newChat.Enabled = false; }
            if (!info.Approvals) { approvalStatus.Text = "This credential is not allowed to decide approvals."; refresh.Enabled = false; }
            if (info.Chat) LoadConversations(true);
            if (info.Approvals) { LoadApprovals(); approvalsTimer.Start(); }
            Text = WorkView.WindowTitle(info);
            if (WorkView.ShowTab(info)) StartWork();
        }

        // ---------- conversations ----------

        async void LoadConversations(bool reset)
        {
            if (reset) { page = 0; rows.Clear(); conversations.Items.Clear(); }
            var o = await client.ConversationsAsync(page, null, life.Token);
            if (IsDisposed) return;
            if (!o.Ok) { Problem(chatStatus, o.Problem); return; }
            foreach (var r in o.Value.Rows)
            {
                if (rows.Any(x => x.Id == r.Id)) continue;
                rows.Add(r);
                conversations.Items.Add(r.Title.Length == 0 ? "(untitled)" : r.Title);
            }
            more.Enabled = o.Value.Next;
            if (rows.Count == 0) chatStatus.Text = "No conversations yet. Type a message to start one.";
        }

        async void LoadConversation(string id)
        {
            if (chat.Busy) return;
            currentConversation = id;
            var o = await client.ConversationAsync(id, 0, life.Token);
            if (IsDisposed || currentConversation != id) return;
            if (!o.Ok) { Problem(chatStatus, o.Problem); return; }
            turns = o.Value.Rows;
            chatStatus.Text = o.Value.Next ? "Showing the latest 20 turns; older ones are in Mission Control." : "";
            ShowHistory();
        }

        void ShowHistory()
        {
            var b = new StringBuilder();
            foreach (var t in Enumerable.Reverse(turns))
            {
                b.Append("You (").Append(When(t.CreatedAt)).Append("):\n").Append(t.Prompt).Append("\n\n");
                b.Append("Ozo").Append(t.Status == "complete" || t.Status == "completed" ? "" : " (" + t.Status + ")").Append(":\n").Append(t.Reply).Append("\n\n");
            }
            if (chat.Busy || chat.Step == ChatStep.Completed || chat.Step == ChatStep.Failed || chat.Step == ChatStep.Cancelled)
            {
                if (chat.Busy || pendingPrompt != null)
                {
                    b.Append("You:\n").Append(UntrustedText.Block(pendingPrompt, CompanionParse.MaxPrompt)).Append("\n\n");
                    b.Append("Ozo").Append(chat.Busy ? " (replying…)" : chat.Step == ChatStep.Completed ? "" : " (" + chat.Step.ToString().ToLowerInvariant() + ")").Append(":\n").Append(chat.Reply);
                    if (chat.ReplyCapped) b.Append("\n[Reply shortened here; the whole reply is in Mission Control.]");
                }
            }
            history.Text = Box(b.ToString());
            history.SelectionStart = history.TextLength;
            history.ScrollToCaret();
        }

        string pendingPrompt;

        async void Send()
        {
            if (chat.Busy || busy) return;
            var text = prompt.Text;
            var why = ChatFlow.CheckPrompt(text);
            if (why != null) { chatStatus.Text = why; return; }
            busy = true;
            try
            {
                if (currentConversation == null)
                {
                    // A new conversation needs one of the installed models; the first one Mission Control lists is used.
                    var models = await client.ModelsAsync(life.Token);
                    if (IsDisposed) return;
                    if (!models.Ok) { Problem(chatStatus, models.Problem); return; }
                    if (models.Value.Count == 0) { Problem(chatStatus, ApiProblem.OzoOffline); return; }
                    var made = await client.CreateConversationAsync(text, models.Value[0], life.Token);
                    if (IsDisposed) return;
                    if (!made.Ok) { Problem(chatStatus, made.Problem); return; }
                    currentConversation = made.Value.Id;
                    rows.Insert(0, made.Value);
                    conversations.Items.Insert(0, made.Value.Title);
                    turns = new List<TurnRow>();
                }
                var g = chat.Start(currentConversation, text, Guid.NewGuid());
                if (g == null) return;
                pendingPrompt = text;
                prompt.Text = "";
                await Run(g);
            }
            finally { busy = false; }
        }

        async void RetrySame()
        {
            var g = chat.RetrySame();
            if (g != null) await Run(g);
        }

        async System.Threading.Tasks.Task Run(GenerateRequest g)
        {
            send.Enabled = false; retry.Enabled = false; cancel.Enabled = true; newChat.Enabled = false; conversations.Enabled = false;
            chatStatus.Text = "Ozo is replying…";
            ShowHistory();
            streaming = CancellationTokenSource.CreateLinkedTokenSource(life.Token);
            var o = await client.GenerateAsync(g, e => { if (!IsDisposed) BeginInvoke((Action)(() => { chat.OnEvent(e); if (!redraw.Enabled) redraw.Start(); })); }, streaming.Token);
            if (IsDisposed) return;
            // Stream events were posted to this thread in order; finishing is queued after them, so none is lost.
            BeginInvoke((Action)(() => Finish(g, o.Problem)));
        }

        void Finish(GenerateRequest g, ApiProblem p)
        {
            if (IsDisposed) return;
            chat.Ended(p);
            streaming.Dispose();
            streaming = null;
            cancel.Enabled = false; newChat.Enabled = true; conversations.Enabled = true;
            send.Enabled = client.Ready;
            retry.Enabled = chat.CanRetrySame;
            switch (chat.Step)
            {
                case ChatStep.Completed: chatStatus.Text = "Reply finished."; break;
                case ChatStep.Cancelled: chatStatus.Text = "Reply stopped."; break;
                default: chatStatus.Text = p == ApiProblem.None ? "Ozo could not finish this reply." : Problems.Text(p) + (chat.CanRetrySame ? " \"Try again\" resends the same request; Mission Control will not run it twice." : ""); break;
            }
            if (p != ApiProblem.None) Problem(chatStatus, p);
            ShowHistory();
            // The stored turn (Mission Control's own copy) replaces ours once the reply has ended.
            if (chat.Step == ChatStep.Completed && currentConversation == g.ConversationId) { pendingPrompt = null; LoadConversation(g.ConversationId); }
        }

        /// <summary>The user's Stop: tells Mission Control to stop this conversation's reply, and closes the stream.</summary>
        async void StopReply(bool askHost)
        {
            if (!chat.Busy || streaming == null) return;
            var id = chat.Current == null ? null : chat.Current.ConversationId;
            streaming.Cancel();
            if (askHost && id != null) await client.CancelReplyAsync(id, life.Token);
        }

        // ---------- approvals ----------

        async void LoadApprovals()
        {
            var o = await client.ApprovalsAsync(life.Token);
            if (IsDisposed) return;
            if (!o.Ok) { Problem(approvalStatus, o.Problem); return; }
            var keep = approvals.SelectedIndex >= 0 && approvals.SelectedIndex < pending.Count ? pending[approvals.SelectedIndex].Id : null;
            pending = o.Value;
            decision.Refreshed();
            approvals.Items.Clear();
            foreach (var a in pending) approvals.Items.Add(a.Action + " · " + a.Task.AgentId + " · " + (a.Task.Title.Length == 0 ? "(untitled task)" : a.Task.Title));
            int again = keep == null ? -1 : pending.FindIndex(a => a.Id == keep);
            if (again >= 0) approvals.SelectedIndex = again;
            else if (pending.Count > 0) approvals.SelectedIndex = 0;
            ShowApproval();
            if (decision.Step == ApprovalStep.Idle && approvalStatus.Text.Length == 0) approvalStatus.Text = pending.Count == 0 ? "Nothing is waiting for approval." : "";
            tabs.TabPages[1].Text = pending.Count == 0 ? "Approvals" : "Approvals (" + pending.Count + ")";
        }

        ApprovalItem Selected { get { int i = approvals.SelectedIndex; return i >= 0 && i < pending.Count ? pending[i] : null; } }

        static string Describe(ApprovalItem a)
        {
            var t = a.Task;
            return "Action: " + a.Action + "\nAgent: " + t.AgentId + "\nTask: " + t.Title + "\nState: " + t.State.Replace('_', ' ') + (t.StateNote.Length > 0 ? " (" + t.StateNote + ")" : "") +
                (t.Route.Length > 0 ? "\nModel: " + t.Route : "") + (t.Kind.Length > 0 ? "\nKind: " + t.Kind : "") +
                (t.Budget.Length > 0 ? "\nBudget: " + (t.BudgetId.Length > 0 ? t.BudgetId + " " : "") + t.Budget : "") +
                (t.TimeoutMs > 0 ? "\nTime limit: " + TaskSummary.Duration(t.TimeoutMs) : "") + (t.MaxAttempts > 0 ? "; tries: " + t.MaxAttempts : "") +
                "\nAsked: " + When(a.RequestedAt) + "; expires " + When(a.ExpiresAt) + "\n\nBrief" + (t.InputTruncated ? " (first 600 characters)" : "") + ":\n" + t.Input +
                (t.Params.Length > 0 && t.Params != "{}" ? "\n\nSettings" + (t.ParamsTruncated ? " (first 600 characters)" : "") + ":\n" + t.Params : "") +
                (t.ShownInFull ? "" : "\n\nPart of this is cut short here, so it can only be refused from here: open it in Mission Control to read all of it and grant it there.");
        }

        void ShowApproval()
        {
            var a = Selected;
            approvalDetail.Text = a == null ? "" : Box(Describe(a));
            refuse.Enabled = a != null && client.Ready && decision.Step != ApprovalStep.Sending;
            grant.Enabled = refuse.Enabled && a.Task.ShownInFull;
        }

        async void Decide(bool yes)
        {
            var a = Selected;
            if (a == null || (yes && !a.Task.ShownInFull) || !decision.Ask(a, yes)) return;
            // An explicit confirmation of exactly what is shown. Nothing is sent without it.
            var answer = MessageBox.Show(this, (yes ? "Grant" : "Refuse") + " this approval?\n\n" + Describe(a) + "\n\n" + (yes ? "Granting lets the task go ahead." : "Refusing cancels the task if it was waiting for this.") + " It is recorded as you, through this companion.",
                yes ? "Grant approval" : "Refuse approval", MessageBoxButtons.YesNo, yes ? MessageBoxIcon.Question : MessageBoxIcon.Warning, MessageBoxDefaultButton.Button2);
            if (answer != DialogResult.Yes) { decision.Dismiss(); return; }
            var d = decision.Confirm();
            if (d == null) return;
            grant.Enabled = refuse.Enabled = false;
            approvalStatus.Text = "Sending…";
            var o = await client.DecideAsync(d, life.Token);
            if (IsDisposed) return;
            decision.Finished(o.Problem);
            approvalStatus.Text = decision.Step == ApprovalStep.Done ? (yes ? "Granted." : "Refused.") : Problems.Text(o.Problem);
            if (!o.Ok) Problem(approvalStatus, o.Problem);
            // After any outcome the list is fetched again and shown; a decision is never resent by itself.
            LoadApprovals();
        }

        protected override void Dispose(bool disposing)
        {
            if (disposing) { approvalsTimer.Dispose(); workTimer.Dispose(); redraw.Dispose(); life.Dispose(); }
            base.Dispose(disposing);
        }
    }
}
