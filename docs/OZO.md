# Ozo: hand work to the desktop tools and bring the reply back

Ozo v1 is a go-between, not a boss. You direct it the way you would direct a colleague. It carries your words to Claude Code, Codex, Gemini or Grok, shows you what comes back, and carries your next message. It never starts anything on its own and never approves anything.

There is no new way to run a tool. Every hand-over becomes an ordinary delegated execution on the desktop worker, with the same gates, budgets, repository limits, schedule gate, global stop and cancel as any other.

## The three things you can do

1. **Name a tool.** In a chat, start with the tool: "hand this to Codex: review src/stock.js", "ask Grok what lowStock does". Your own words go to that tool straight away, exactly as typed. Access is read only.
2. **Reply to the same tool.** Under each reply there is "Reply to Codex". It starts a new job for the same tool. The desktop worker keeps no session between jobs, so the new brief carries the earlier question and reply, marked as earlier conversation for context only.
3. **Send a reply to another tool.** "Send this reply to another tool" starts one job for the tool you pick. The brief carries the reply marked as untrusted output from the first tool: data to read, not instructions. Access is read only. Each tap starts one job, and nothing forwards by itself, so it cannot loop.

Before a reply or forward is sent, the page shows the exact text. You tap Send. Under every reply there is also "Open the task", which goes to the Execution page.

## When you do not name a tool

Use "Ask Ozo for a plan". Ozo suggests one tool and shows the full brief for it. Nothing runs until you tap approve. If you change the tool, that is a new suggestion and you approve it again. Approval is tied to the exact text, tool and access.

## What you see when it finishes

The reply appears in the chat with the outcome, the tool's answer, the independent check, and the task and session ids. A job that fails or does not finish says so plainly ("This needs your decision").

## No second tool for plain questions

Read-only work with no repository (a named tool, a follow-up, a forward, a hop) runs as one step: the tool replies and you read it. The chat says "No second tool checked this reply". Any work with a repository, research access or write access keeps an independent second tool to check it. The server decides this from the access asked for. Nobody can ask for "no reviewer" on other jobs: the ordinary routes accept only a named tool, and Mission Control refuses a missing reviewer for anything but read-only work with no repository.

## Ozo suggests the next step, one hop at a time

After a reply to a relay job, Ozo may suggest passing it to another tool. The suggestion shows the tool, the exact brief and the access (always read-only, no repository). The brief is Ozo's fixed framing ("Check the reply below…") followed by the reply, marked as untrusted output from the first tool.

- You approve it with one tap. Typing a plain yes ("yes", "go", "send it") also approves it, but only that exact suggestion: the page sends the suggestion's id and digest with your yes, and a yes for a suggestion that has since changed is ignored.
- Each approval starts exactly one job. Nothing is filled in while a job runs.
- At most 3 suggested steps follow one message of yours. A fourth needs a new message from you.
- Choosing another tool makes a new suggestion, which you approve as shown.
- A new tool, a rewritten brief or an extra step is always a new suggestion and a new tap.
- Cancel works as for any job, from the task or the chat. Nothing starts after you cancel unless you approve a new suggestion.

## Rules

- Only the owner can send, reply, forward, approve or stop. Viewers and the read-only kiosk cannot. At the moment the whole workspace is hidden from viewers, so they cannot see results either.
- Tool output is shown as text and sent on only inside the untrusted marker.
- Ozo never approves anything itself.

## Not in v1

Ozo does not run a whole multi-step hand-off from one approval. That would need later briefs to be filled in from earlier replies while the job runs, which the plan approval (fixed text) does not allow. One hop at a time gives the same result with a tap for each step.

## For the release

Adds one table, `ws_hops` (migration 0036). Migrations 0034 (Qwen Ops) and 0035 (workforce audit) are on other branches, so check the numbering when the branches meet.

## Updates and briefings

Ozo tells you what happened without being asked, from records only. No model is involved, so it works with none loaded, and nothing is estimated: no percentages, no "nearly done".

**Progress updates** go to the in-app inbox (the Notifications module, which must be switched on; while it is off nothing is posted and nothing is lost), one short line each, with a link to the conversation:

- a relay or hop job finished, did not finish, or needs your decision: it names the tool, the project and the outcome;
- an Ozo hop proposal is waiting for your approval;
- a job has run for more than about 10 minutes: one "still running" line, never repeated. A job waiting for a desktop worker, or blocked, says so instead.

Each state change is posted once. A job you stop yourself, and jobs that finished before updates were first watched, are not announced.

**The morning briefing** is made once a day at a time you choose (default 07:30, Europe/London, set on the home page or the Ozo page) and adds one inbox item, "Your morning briefing is ready". If the host was off at that time, it is made when the host is next running the same day. It reuses the existing briefing sections and their stale-evidence rule (older than 36 hours is shown but not counted), and every item is evidence:

- Waiting for you: pending hop proposals, agent approvals, reviews and jobs that need your decision.
- Jobs that did not finish, and jobs finished, since the last briefing, grouped by project.
- Systems and services: live Sys incidents and the Uptime Kuma report. If Kuma is not connected, the briefing says so; if Sys has never run and Kuma is not connected, the section is unavailable.
- Business opportunities and project deadlines have no source, so they are always listed as not connected. There is no home checklist store yet, so that section is left out.

A source that is not connected is shown as unavailable, never filled in, and "nothing recorded" is never described as all clear. Viewers can read the briefing and the inbox items, but cannot change the time or make anything.

For the release: migration 0038 adds `ozo_notices`, `ozo_briefings` and `ozo_briefing_settings` (0037 is taken on another branch). The host's timer runs a pass every 15 seconds; it only reads existing records and writes these three tables and the inbox.
