# AI workforce: gap analysis and completion plan (7 December 2026)

Scope: section 3 of the owner's directive of 7 December. The owner submits one objective and the right agents work on it
together, with no owner acting as middleman between them. Choosing agents by hand must still work. The base is
[AUDIT-2026-12-07.md](AUDIT-2026-12-07.md) and its security review follow-up. Branch `claude/workforce-audit`.

Words used as in the roadmap: **Implemented** (code and automated tests), **Tested** (run live on this setup),
**Integrated** (in a release candidate), **Deployed** (in production). "Fixture" means the test plays the provider: the
output, token figures and tool reports are made up and labelled as such.

## Summary

Status: (a) to (f) below are **planned, not yet built**. Nothing in the right-hand column exists on this branch yet.

| Bullet | Now | Planned |
|---|---|---|
| Ozo planning and orchestration | Implemented: rule-based split of a written list, owner approves the plan | (a) Also split "X, then Y" prose; explicit "part N" references |
| Automatic agent selection | Implemented: fixed preference order plus completed-run counts | (a) Declared capability, availability (online, verified, not refused for resources), budget fit, evidence. Deterministic score with its parts on the card |
| Manual agent choice | Implemented in the message box; plan changes only through the API | (a) Per-part choice on the plan card, saved as a new plan to approve |
| Parallel independent tasks | Implemented (up to 2, the agent's setting, conservative budget rule) | Unchanged |
| Delegation and handovers | Delegation Deployed; no handover between parts | (b) A part's accepted output becomes a shared artefact; the next part receives it by reference |
| Independent reviews and revisions | Deployed (different company, at most two revisions; plans use one) | (c), planned below |
| Shared artefacts | Implemented for missions and chats | (b) Plan parts write artefacts |
| Persistent conversations | Tested | Unchanged |
| Conversations with every agent | Implemented (agent chats on the Agents page) | Unchanged |
| Cross-conversation memory | Tested (local only by default, cloud per memory with approval) | (f), planned below |
| Project memory and instructions | Instructions reach chat replies only | (f), planned below |
| Live session visibility | Deployed (worker log, polled every 3 s) | (d), planned below |
| Agent permissions | Deployed (profiles, tool lists, repositories, owner-started only) | Unchanged |
| Intervention during execution | Tested (note to the next step; cancel) | (d), planned below |
| Durable cancellation | Implemented (security follow-ups: stop ends plans in its transaction; start check before and just after launch; one test per way a cancel can be missed) | Unchanged |
| Failure recovery and reconnection | Implemented (leases, retry, sweep) | (e), planned below |
| Efficient token reservations | Implemented on the release candidate (sized by task) | (a) Used by selection for budget fit |
| Provider availability monitoring | `--version` probe only | (e), planned below |
| Usage and spending safeguards | Deployed (reservation limits) and Implemented (parallel margin, overrun hold) | Unchanged |
| All execution information genuine | Session ids and logs from the worker; tokens as the tool reports | Kept; see "Genuine or fixture" under each bullet |

## Each bullet

### Ozo planning and orchestration

- **Exists.** `src/lib/mission/workspace/plan.ts` (`splitObjective`, `proposePlan`, `readySteps`).
  `src/lib/mission/host/workspace-plans.ts` handles propose, approve, dispatch, advance and the stop. The owner approves
  the exact plan through its digest, which covers every brief.
- **Genuine or fixture.** Planning is local, rule-based code, so nothing in it is fixture. The parts it starts are real
  delegated executions, tested with fixtures.
- **Missing.** Only a written list was split. A sentence such as "research X, then write Y" stayed one part, and a part
  could only depend on the part just before it.
- **Plan (a).** Prose joined by "then", "after that" or "and then" is split into parts that run in order. A part
  that names "part N" (or "step N") waits for that part. The plan records why each dependency exists. It never invents
  sub-tasks: the parts are the owner's own words. Planning by Ozo's own model stays later (audit item 10).

### Automatic agent selection

- **Exists.** `chooseAgents` uses a fixed preference order per kind of work, the completed-run count, and avoids two
  parts at once on one tool.
- **Missing.** No declared capability table, no budget check, and no resource refusal from the worker. The reasons were
  text only, with no score.
- **Plan (a).**
  - A new `src/lib/mission/workspace/selection.ts` declares each tool's capability for code, research and writing, plus a
    review figure, from the live record in AI-WORKSPACE.md.
  - Every candidate pair (author, independent reviewer) gets a deterministic score with named parts: capability, evidence
    (completed runs here, capped), availability (refused now by the worker's own admission rule), a busy penalty for
    another part at the same time, the injection caution (Gemini as author on a repository), and budget fit. Budget fit
    uses the sized reservation estimate for author plus reviewer against what is left on the agent's budget.
  - A pair that cannot fit the budget, or whose tool is not verified on an online worker, is excluded with the reason.
  - Ties break on a fixed tool order.
  - The plan card shows the chosen pair's score, its parts, and the runners-up.

### Manual agent choice

- **Exists.** The message box hands a task to any author and reviewer (`POST /api/v1/workspace/executions`). For plans,
  `changes` on approve makes a new proposal (security follow-up).
- **Missing.** No way on the plan card to change a part.
- **Plan (a).** Each part on the card has author and reviewer choices. Saving them makes a new plan, marked
  "chosen by you" with the owner's reason in place of Ozo's score. The owner then approves that plan as shown.

### Parallel independent tasks

- **Exists, Implemented.** `readySteps` runs up to the plan's limit (at most 2, never above the agent's setting).
  `agents-store.ts` `parallelTokenRoom` admits a second step only with room for both reservations plus 50%, and holds
  new work after an overrun. Tests in `agents-store.test.ts`, `workspace-plans.test.ts`.
- **Missing.** Nothing for (b) beyond the handover.

### Delegation and handovers; shared artefacts

- **Exists.** Delegation `agents-router.ts` `delegate` (Deployed). Missions and chats save artefacts (`ws_artefacts`,
  `workspace-missions.ts` `artefacts`).
- **Missing.** A later part got only its own brief: the owner had to copy part 1's result into part 2.
- **Plan (b).**
  - When a part ends accepted, its final work (the latest author or revision output) is saved once as a markdown artefact
    in the chat. The artefact is linked to the part (`ws_plan_steps.output_artefact`, in a new migration with the next
    free number; 0030 is taken by the RC3 safety work).
  - A part that waits for it receives it by reference: its brief carries the artefact's id and title, and its content
    quoted as data, not instructions.
  - The approved brief shows a marked slot for each handover, so the owner sees where the earlier output goes. The slot is
    filled only with output an independent reviewer accepted.
  - The worker cannot fetch from Mission Control, so the content travels in the brief. The artefact stays the single
    stored copy, and the chat and Artefacts page show it.

### Independent reviews and revisions, then the owner (c)

- **Exists.** `agents-reviews.ts`: a reviewer from a different company, verdict JSON, revisions up to the chain's
  maximum, then `accepted` or `awaiting_owner`; the owner can accept or reject. Plans use one revision. Deployed for
  single executions.
- **Missing.**
  - The plan treats a reviewer's acceptance as final. Nothing records the owner's decision on the plan's result as a
    whole.
  - A dependent part can start before the owner has looked. That is intended: no middleman.
- **Plan (c).** Keep reviewer acceptance as the gate between parts. When the plan finishes, show one "Result for you"
  block with every part's accepted output and the owner's accept or reject, recorded on the plan and audited. Tests with
  fixture verdicts.

### Persistent conversations; conversations with every agent

- **Exists, Tested.** Chats persist (`workspace-store.ts`). Agent conversations go through the desktop worker
  (`agents-workforce-store.ts`, `agents-router.ts` `jobFor` conversation branch). Live on the dev server.
- **Missing.** No change needed. Production restart check not run (roadmap).

### Cross-conversation memory; project memory and instructions (f)

- **Exists.**
  - `workspace-store.ts` `memories` and `saveMemory`. Memories stay on local models unless the owner approves each one
    for cloud models (migration 0022, test "memories stay on local models unless …").
  - Project instructions and recall reach chat replies (`workspace-router.ts` `gatherContext`, `systemPrompt`).
  - Agents have their own memories (`agents-workforce-store.ts` `activeMemories`), and one agent cannot reach another's.
- **Missing.** Delegated work (single executions and plan parts) receives neither the project's instructions nor any
  memory. The tools are cloud providers, so only cloud-approved memories may go.
- **Plan (f).**
  - A delegated brief from a chat in a project includes that project's instructions, quoted and labelled.
  - It includes memories the owner approved for cloud models that apply to the project (personal ones, or that
    project's).
  - Nothing else. Nothing new is shared without the owner's existing per-memory approval.
  - It is shown in the approval card's brief, so it is covered by the digest. Tests for the filter and the brief.

### Live session visibility and intervention (d)

- **Exists.** The Execution page polls every 3 s (`executions-page.tsx`), showing worker log lines (genuine, from the
  worker) and session ids from start lines. Intervention: a note to the next step (`addNote`) and cancel (start check
  plus heartbeat cancel).
- **Missing.** No stream. No pause. A note cannot reach the step already running: the headless CLIs take no input
  mid-run.
- **Plan (d).**
  - Server-sent events from the worker log table (`GET .../executions/<id>/events`), operator session only. The events
    are the worker's own lines, nothing invented.
  - Pause: an owner hold on a chain's next step, checked at claim and at the start check. A running step is not frozen
    (no CLI supports it). Resume lifts the hold.
  - Add an instruction: the existing note, now also available while paused.
  - Cancel: as now.

### Failure recovery and automatic reconnection (e)

- **Exists.** Lease expiry returns a job to the queue (`worker-store.ts` `sweep`). An orphaned lease is released. The
  worker resumes Claude Code sessions from a checkpoint. Retry is bounded (two attempts). A chain hands a failed step to
  the owner. The start check refuses stale claims.
- **Missing.** No test of a worker dropping mid-job and returning with the same credential while its old job is still
  known.
- **Plan (e).** An end-to-end test of drop and return (old lease refused, job re-queued, finished once, nothing published
  twice), plus any fixes it finds.

### Provider availability monitoring (e)

- **Exists.** Each executor reports `verified` from a `--version` probe (`workers/desktop/executors.ts`), refreshed every
  40 heartbeats. Being signed in is only known once a job runs.
- **Missing.** No record of real outcomes per provider, so a signed-out tool looks as available as a working one.
- **Plan (e).** Availability from real evidence only, shown with its source:
  - installed (probe);
  - last real run succeeded or failed, with the time and the failure text (from `agent_runs` and failed task notes);
  - refused for resources now (worker admission).
  Nothing is shown as live for a provider that has not run here. Fixture runs are excluded (`locality = 'fixture'`).

### Agent permissions, durable cancellation, reservations, spending

Implemented and tested in the audit and its two security follow-ups. No change planned. Selection (a) will use the
reservation estimate so a plan does not pick a pair the budget cannot hold.

## What is not done here

- Nothing on this branch has run with a live provider. Every new test uses fixtures, labelled as such.
- Ozo's own model does not plan; the rules do.
- A running CLI cannot be paused or given input mid-run.
