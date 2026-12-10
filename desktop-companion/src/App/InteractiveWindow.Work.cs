using System;
using System.Collections.Generic;
using System.Drawing;
using System.Linq;
using System.Windows.Forms;
using MissionControlCompanion.Core;
using FormsTimer = System.Windows.Forms.Timer;

namespace MissionControlCompanion
{
    /// <summary>
    /// The Work tab (only with the credential's "work" scope). The owner asks, Mission Control proposes, the card shows all of
    /// it as plain text, and nothing starts until Approve. Approve is taken once; nothing is retried that could start work.
    /// Text from the tools is shown as plain text only. Closing the window only stops the polling; the job keeps running.
    /// </summary>
    sealed partial class InteractiveWindow
    {
        readonly WorkFlow work = new WorkFlow();
        readonly HopFlow hopFlow = new HopFlow();
        readonly FormsTimer workTimer = new FormsTimer { Interval = WorkPoll.IntervalMs };
        TabPage workPage;
        readonly ComboBox workProject = new ComboBox { DropDownStyle = ComboBoxStyle.DropDownList, Width = 300 };
        readonly TextBox workRequest = new TextBox { Multiline = true, ScrollBars = ScrollBars.Vertical, AcceptsReturn = true };
        readonly TextBox workCard = new TextBox { Multiline = true, ReadOnly = true, ScrollBars = ScrollBars.Vertical, WordWrap = true };
        readonly TextBox workRun = new TextBox { Multiline = true, ReadOnly = true, ScrollBars = ScrollBars.Vertical, WordWrap = true };
        readonly TextBox hopCard = new TextBox { Multiline = true, ReadOnly = true, ScrollBars = ScrollBars.Vertical, WordWrap = true };
        readonly Button workAsk = new Button { Text = "Ask", AutoSize = true }, workApprove = new Button { Text = "Approve", AutoSize = true, Enabled = false },
            workRefuse = new Button { Text = "Refuse", AutoSize = true, Enabled = false }, workCancel = new Button { Text = "Cancel job…", AutoSize = true, Enabled = false },
            hopApprove = new Button { Text = "Approve next step", AutoSize = true, Enabled = false }, hopDecline = new Button { Text = "Decline", AutoSize = true, Enabled = false };
        readonly Label workStatus = Plain(""), runStatus = Plain(""), hopStatus = Plain("");

        List<WorkProject> workProjects = new List<WorkProject>();
        string renderedProposal, runId, runShown;
        WorkExecution runLatest;
        bool pollActive, polling;
        WorkHop shownHop;

        static long NowMs() { return (long)(DateTime.UtcNow - new DateTime(1970, 1, 1, 0, 0, 0, DateTimeKind.Utc)).TotalMilliseconds; }

        void BuildWorkPage()
        {
            workPage = new TabPage("Work");
            var intro = Plain("Ask for work and name the tool, for example \"Get Claude to read the notes in the project and summarise them\". Only read-only requests that name Claude can be started from here. Nothing starts until you approve what is proposed. " + WorkView.NoRepo);
            var left = new TableLayoutPanel { Dock = DockStyle.Fill, ColumnCount = 1, RowCount = 7 };
            left.RowStyles.Add(new RowStyle(SizeType.AutoSize));
            left.RowStyles.Add(new RowStyle(SizeType.AutoSize));
            left.RowStyles.Add(new RowStyle(SizeType.Percent, 20));
            left.RowStyles.Add(new RowStyle(SizeType.AutoSize));
            left.RowStyles.Add(new RowStyle(SizeType.Percent, 80));
            left.RowStyles.Add(new RowStyle(SizeType.AutoSize));
            left.RowStyles.Add(new RowStyle(SizeType.AutoSize));
            intro.MaximumSize = new Size(420, 0);
            left.Controls.Add(intro);
            var pick = new FlowLayoutPanel { AutoSize = true, Dock = DockStyle.Fill };
            pick.Controls.Add(new Label { Text = "Project:", AutoSize = true, Margin = new Padding(3, 7, 3, 3) });
            pick.Controls.Add(workProject);
            left.Controls.Add(pick);
            workRequest.Dock = DockStyle.Fill; workCard.Dock = DockStyle.Fill;
            left.Controls.Add(workRequest);
            var askRow = new FlowLayoutPanel { AutoSize = true, Dock = DockStyle.Fill };
            askRow.Controls.Add(workAsk);
            left.Controls.Add(askRow);
            left.Controls.Add(workCard);
            var decide = new FlowLayoutPanel { AutoSize = true, Dock = DockStyle.Fill };
            decide.Controls.Add(workApprove); decide.Controls.Add(workRefuse);
            left.Controls.Add(decide);
            workStatus.MaximumSize = new Size(420, 0);
            left.Controls.Add(workStatus);

            var right = new TableLayoutPanel { Dock = DockStyle.Fill, ColumnCount = 1, RowCount = 6 };
            right.RowStyles.Add(new RowStyle(SizeType.AutoSize));
            right.RowStyles.Add(new RowStyle(SizeType.Percent, 62));
            right.RowStyles.Add(new RowStyle(SizeType.AutoSize));
            right.RowStyles.Add(new RowStyle(SizeType.Percent, 38));
            right.RowStyles.Add(new RowStyle(SizeType.AutoSize));
            right.RowStyles.Add(new RowStyle(SizeType.AutoSize));
            runStatus.MaximumSize = new Size(420, 0); hopStatus.MaximumSize = new Size(420, 0);
            right.Controls.Add(runStatus);
            workRun.Dock = DockStyle.Fill; hopCard.Dock = DockStyle.Fill;
            right.Controls.Add(workRun);
            var runRow = new FlowLayoutPanel { AutoSize = true, Dock = DockStyle.Fill };
            runRow.Controls.Add(workCancel);
            right.Controls.Add(runRow);
            right.Controls.Add(hopCard);
            var hopRow = new FlowLayoutPanel { AutoSize = true, Dock = DockStyle.Fill };
            hopRow.Controls.Add(hopApprove); hopRow.Controls.Add(hopDecline);
            right.Controls.Add(hopRow);
            right.Controls.Add(hopStatus);

            var split = new SplitContainer { Dock = DockStyle.Fill, SplitterDistance = 440 };
            split.Panel1.Controls.Add(left);
            split.Panel2.Controls.Add(right);
            workPage.Controls.Add(split);

            workAsk.Click += delegate { AskWork(); };
            workApprove.Click += delegate { ApproveWork(); };
            workRefuse.Click += delegate { RefuseWork(); };
            workCancel.Click += delegate { CancelRun(); };
            hopApprove.Click += delegate { ApproveHop(); };
            hopDecline.Click += delegate { DeclineHop(); };
            workTimer.Tick += delegate
            {
                if (!Visible) return;
                UpdateWorkButtons(); // a proposal that has run out stops being approvable
                if (pollActive && !polling) PollRun();
            };
        }

        async void StartWork()
        {
            tabs.TabPages.Add(workPage);
            workProject.Items.Add("No project");
            workProject.SelectedIndex = 0;
            workStatus.Text = "";
            workTimer.Start();
            var o = await client.WorkProjectsAsync(life.Token);
            if (IsDisposed) return;
            if (!o.Ok) { workStatus.Text = "The project list could not be loaded, so it will be asked with no project. " + WorkView.Message(o.Problem, o.Message); return; }
            workProjects = o.Value;
            foreach (var p in workProjects) workProject.Items.Add(p.Name.Length == 0 ? "(unnamed project)" : p.Name);
        }

        string SelectedProjectId()
        {
            int i = workProject.SelectedIndex - 1;
            return i >= 0 && i < workProjects.Count ? workProjects[i].Id : null;
        }

        void WorkFatal(ApiProblem p)
        {
            if (p == ApiProblem.Unauthorised || p == ApiProblem.HostMismatch)
            {
                header.Text = Problems.Text(p);
                workAsk.Enabled = workApprove.Enabled = workRefuse.Enabled = workCancel.Enabled = hopApprove.Enabled = hopDecline.Enabled = false;
                pollActive = false;
            }
        }

        void UpdateWorkButtons()
        {
            long now = NowMs();
            bool ok = client.WorkAllowed;
            workAsk.Enabled = ok && !work.Busy;
            workApprove.Enabled = ok && work.WhyNotApprove(now) == null;
            workRefuse.Enabled = ok && work.Step == WorkStep.Proposed;
            workCancel.Enabled = ok && runId != null && runLatest != null && runLatest.Running && !cancelling;
            hopApprove.Enabled = ok && hopFlow.CanApprove(shownHop);
            hopDecline.Enabled = ok && hopFlow.CanDecline(shownHop);
            var s = work.Status(now);
            if (work.Step == WorkStep.Proposed) { var why = work.WhyNotApprove(now); if (why != null) s += " " + why; }
            if (workStatus.Text != s && work.Step != WorkStep.Idle) workStatus.Text = s;
        }

        void RenderProposal()
        {
            var id = work.Proposal == null ? null : work.Proposal.Id;
            if (id == renderedProposal) return;
            renderedProposal = id;
            workCard.Text = work.Proposal == null ? "" : Box(WorkView.Proposal(work.Proposal, NowMs()));
        }

        async void AskWork()
        {
            var text = workRequest.Text;
            var why = WorkFlow.CheckText(text);
            if (why != null) { workStatus.Text = why; return; }
            if (!work.BeginPropose(text)) return;
            renderedProposal = null; workCard.Text = "";
            UpdateWorkButtons();
            var o = await client.WorkProposeAsync(text, SelectedProjectId(), life.Token);
            if (IsDisposed) return;
            if (o.Ok) work.Proposed(o.Value); else work.ProposeFailed(o.Problem, o.Message);
            RenderProposal();
            WorkFatal(o.Problem);
            UpdateWorkButtons();
        }

        async void ApproveWork()
        {
            // The one approve request. A second click, or a click in any other state, gets null and sends nothing.
            var r = work.TryApprove(NowMs());
            workApprove.Enabled = false; workRefuse.Enabled = false; workAsk.Enabled = false;
            if (r == null) { UpdateWorkButtons(); return; }
            workStatus.Text = work.Status(NowMs());
            var o = await client.WorkApproveAsync(r, life.Token);
            if (IsDisposed) return;
            work.ApproveFinished(o.Problem, o.Message, o.Value);
            workStatus.Text = work.Status(NowMs());
            if (work.Step == WorkStep.Started) BeginRun(work.ExecutionId);
            WorkFatal(o.Problem);
            UpdateWorkButtons();
        }

        async void RefuseWork()
        {
            var id = work.TryRefuse();
            workApprove.Enabled = false; workRefuse.Enabled = false;
            if (id == null) { UpdateWorkButtons(); return; }
            var o = await client.WorkRefuseAsync(id, life.Token);
            if (IsDisposed) return;
            work.RefuseFinished(o.Problem, o.Message);
            workStatus.Text = work.Status(NowMs());
            WorkFatal(o.Problem);
            UpdateWorkButtons();
        }

        // ---------- the running job ----------

        bool cancelling;

        void BeginRun(string id)
        {
            runId = id; runLatest = null; runShown = null; shownHop = null; pollActive = true; cancelling = false;
            workRun.Text = ""; hopCard.Text = ""; hopStatus.Text = "";
            runStatus.Text = "Started. Checking on it every 5 seconds while this window is open.";
            PollRun();
        }

        async void PollRun()
        {
            if (polling || runId == null) return;
            polling = true;
            var id = runId;
            try
            {
                var o = await client.WorkExecutionAsync(id, life.Token);
                if (IsDisposed || id != runId) return;
                if (o.Ok)
                {
                    runLatest = o.Value;
                    var text = WorkView.Execution(o.Value);
                    if (text != runShown) { runShown = text; workRun.Text = Box(text); }
                    runStatus.Text = o.Value.Running ? "Running. Last checked " + DateTime.Now.ToString("HH:mm:ss") + "." : "Finished checking: Mission Control says it is no longer running.";
                    if (!o.Value.Running) { pollActive = false; await LoadHops(id); }
                }
                else
                {
                    runStatus.Text = WorkView.Message(o.Problem, o.Message);
                    if (!WorkPoll.Continue(o.Problem)) pollActive = false;
                    WorkFatal(o.Problem);
                }
            }
            finally { polling = false; if (!IsDisposed) UpdateWorkButtons(); }
        }

        async void CancelRun()
        {
            if (runId == null || runLatest == null || !runLatest.Running || cancelling) return;
            var answer = MessageBox.Show(this, "Stop this job?\n\n" + (runLatest.Objective.Length > 300 ? runLatest.Objective.Substring(0, 300) + "…" : runLatest.Objective) +
                "\n\nMission Control stops it through the same cancel as the web.", "Stop job", MessageBoxButtons.YesNo, MessageBoxIcon.Warning, MessageBoxDefaultButton.Button2);
            if (answer != DialogResult.Yes) return;
            cancelling = true;
            workCancel.Enabled = false;
            var id = runId;
            var o = await client.WorkCancelAsync(id, life.Token);
            if (IsDisposed) return;
            cancelling = false;
            runStatus.Text = o.Ok ? "Stop requested." : WorkView.Message(o.Problem, o.Message);
            WorkFatal(o.Problem);
            if (id == runId) { pollActive = true; PollRun(); }
        }

        // ---------- suggested next steps ----------

        async System.Threading.Tasks.Task LoadHops(string executionId)
        {
            var o = await client.WorkHopsAsync(executionId, life.Token);
            if (IsDisposed || executionId != runId) return;
            if (!o.Ok) { hopStatus.Text = WorkView.Message(o.Problem, o.Message); return; }
            var list = o.Value.Hops.Where(h => h.Proposed).ToList();
            shownHop = list.Count > 0 ? list[0] : null;
            hopCard.Text = shownHop == null ? "" : Box(WorkView.Hop(shownHop));
            hopStatus.Text = shownHop == null ? (o.Value.Why.Length > 0 ? o.Value.Why : "No next step is suggested.") :
                (list.Count > 1 ? "Showing 1 of " + list.Count + " suggestions; the others stay waiting in Mission Control. " : "") + "Nothing has started. Approve starts this one step.";
        }

        async void ApproveHop()
        {
            var h = shownHop;
            var r = hopFlow.TryApprove(h);
            hopApprove.Enabled = false; hopDecline.Enabled = false;
            if (r == null) { UpdateWorkButtons(); return; }
            hopStatus.Text = "Sending your approval…";
            var o = await client.WorkHopApproveAsync(r, life.Token);
            if (IsDisposed) return;
            hopFlow.Finished(r.HopId, o.Problem);
            if (o.Ok && o.Value != null) { hopStatus.Text = "Approved and started."; BeginRun(o.Value); }
            else if (o.Ok || WorkView.Uncertain(o.Problem)) hopStatus.Text = "Mission Control did not answer clearly, so it is not known whether this started. Nothing is sent again by itself. Check Mission Control before asking again.";
            else hopStatus.Text = WorkView.Message(o.Problem, o.Message);
            WorkFatal(o.Problem);
            UpdateWorkButtons();
        }

        async void DeclineHop()
        {
            var h = shownHop;
            var id = hopFlow.TryDecline(h);
            hopApprove.Enabled = false; hopDecline.Enabled = false;
            if (id == null) { UpdateWorkButtons(); return; }
            var o = await client.WorkHopDeclineAsync(id, life.Token);
            if (IsDisposed) return;
            hopFlow.Finished(id, o.Problem);
            hopStatus.Text = o.Ok ? "Declined. Nothing was started." : WorkView.Message(o.Problem, o.Message);
            UpdateWorkButtons();
        }
    }
}
