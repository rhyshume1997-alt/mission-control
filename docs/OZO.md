# Ozo: hand work to the desktop tools and bring the reply back

Ozo v1 is a go-between, not a boss. You direct it the way you would direct a colleague. It carries your words to Claude Code, Codex, Gemini or Grok, shows you what comes back, and carries your next message. It never starts anything on its own and never approves anything.

(Owner's one-paragraph guide: `docs/OZO-ASK-GUIDE.md`.)

**For questions, writing and website reviews, use "Ask the AIs" at the top of the Ozo page instead:** one message, Claude, Codex, Gemini and Grok answer with no tools at all, and one combined result comes back with no approval card. See `docs/OZO-ASK.md`. Everything below is for work that can read or change files, which keeps its approval.

There is no new way to run a tool. Every hand-over becomes an ordinary delegated execution on the desktop worker, with the same gates, budgets, repository limits, schedule gate, global stop and cancel as any other.

## The three things you can do

1. **Name a tool.** In a chat, start with the tool: "hand this to Codex: review src/stock.js", "ask Grok what lowStock does". Your own words go to that tool straight away, exactly as typed (in a project, with its short context after them: see Projects). Access is read only.
2. **Reply to the same tool.** Under each reply there is "Reply to Codex". It starts a new job for the same tool. In a project it asks the tool to continue its real earlier session when that is possible (see Projects: Sessions). Either way the brief carries the earlier question and reply, marked as earlier conversation for context only, so nothing depends on the session still being there.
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

- You approve it with one tap on the exact suggestion. A typed yes ("yes", "go", "send it") approves nothing and starts nothing: the server does not approve it; use the button. A suggestion never names a tool that has not been cleared to be given work (Codex, Gemini and Grok today), and ChatGPT is not available for work at all until its containment acceptance test has passed.
- Each approval starts exactly one job. Nothing is filled in while a job runs.
- At most 3 suggested steps follow one message of yours. A fourth needs a new message from you.
- Choosing another tool makes a new suggestion, which you approve as shown.
- A new tool, a rewritten brief or an extra step is always a new suggestion and a new tap.
- Cancel works as for any job, from the task or the chat. Nothing starts after you cancel unless you approve a new suggestion.

## Projects

Each project has one Ozo conversation. Open **Projects**, pick one and choose "Open Ozo conversation". It is the same conversation every time. The replies from Claude Code, Codex, Gemini and Grok appear in it, each labelled with its author, and under each one you can open the tool's full original reply.

- **Your projects.** Mission Control, Tolra, RDH Coaching, Digital Growth Studio, JNR Engineering, Marpet Fabrications and Website Studio. If any are missing the Projects page says so and offers "Add them". Nothing is added until you tap it, and a project you already have is never changed.
- **Which project is meant.** The project you have open comes first. If your message names another one (the name or a short name such as "RDH" or "Marpet", matched as plain words, no model), the message goes in that project's conversation and the chat says so. If two are named, Ozo asks which and sends nothing until you choose.
- **What goes with a hand-off.** A short block of context, not the whole memory: this project's instructions, its preferences that you approved for cloud tools, and a three-item recent summary, each part labelled. Other projects' memory never goes, and a chat with memory switched off sends no preferences. Your own words are still shown as you typed them; the context is added after them. Under each reply, "What went with this hand-off" shows the exact text. For a follow-up or a forward the page shows the context before you tap Send. A step Ozo suggests carries no extra context, so what you approve is exactly what is sent.
- **Sessions.** The desktop worker reports a real session id for Claude Code, Codex, Gemini and Grok, and Mission Control keeps the latest one for each tool in each project. A follow-up to the same tool in the same project asks that tool to continue the session (Claude Code `--resume <id>`, Codex `exec resume <id>`, Antigravity `--conversation <id>`, Grok `--resume <id>`, each checked against the CLI's own `--help`). Mission Control attaches the id itself, from what the worker reported; nothing you or the page send can name one. It does so only when all of these hold: a session is stored for that project and tool; the job it came from finished normally and ran with no repository; it finished less than 7 days ago; its id is a valid UUID; and the follow-up asks for the same access or less (read-only and research only). A forward to a different tool, a step Ozo suggests, and work on a repository always start a new session. The tool's own access rules, the reviewer and the approvals are exactly as before: resuming never widens access, and a reviewer step never inherits the session.
  - **Where it runs.** Claude Code keeps its sessions by working folder, so read-only and research relay jobs in a project work in a stable folder, `sessions/<tool>/<project id>` under the worker's data folder, instead of a new folder for each job. The path is resolved inside the data folder and the project id is checked again by the worker.
  - **If it cannot be continued.** The job does not fail. If the folder or the session is gone, or the CLI does not accept the id, the worker runs the job once more as a new session (the brief already carries the summary) and logs why. A worker that has not been updated is sent no session fields at all and runs a normal new session.
  - **What the chat says.** Only what the worker reported counts. While it runs, the note says Ozo asked the tool to continue. When it ends it says "Continued Claude Code's session from <time>" if the worker logged that the tool really started the earlier session, and otherwise "New session, with a summary (reason)", with the reason: the tool no longer had that session, the folder was gone, the tool setup cannot continue sessions, the tool started a different session, or the worker did not report a continuation. When no session was asked for, the reason is why: nothing stored, it did not finish normally, older than 7 days, wider access, a repository, or an earlier session from before sessions were kept in the stable folder. Consumer chats (ChatGPT, Muse) have no session to continue, and none is ever pretended.
- **Finding an old reply.** On the Projects page, "Find an earlier reply" searches the replies in that project (or lists the latest). Open one, then use "Send this reply to another tool", which is the ordinary forward.
- **Muse and ChatGPT image, by hand.** Say "Get Muse to write …" or "Make an image of …". Ozo prepares the prompt, linked to the project, on a card with "Copy prompt". You take it to Muse or ChatGPT yourself. Bring the result back by pasting the text, or uploading the image (PNG, JPEG or WebP, up to 3 MB, checked from the file itself). It appears in the chat as "Muse (manual)" or "ChatGPT image (manual)" with the time you brought it back. Returned text can be sent on to a tool like any reply. Mission Control never contacts either service, so there is no API call and no cost. Images are kept with the project's hand-over in Mission Control's own database; they are not sent to any tool.

Only the owner can open, seed, send or bring results back. Viewers cannot, as before.

## ChatGPT (through OpenCode)

"Give this to ChatGPT: ...", "ask ChatGPT ..." and "forward that to ChatGPT" work like the other tools, with no model deciding anything. They run on your own ChatGPT subscription through the OpenCode desktop app's command line (2.4.5, under `%APPDATA%\ai.opencode.desktop\cli`). The older npm `opencode` (1.19.6) is refused: the worker checks the version, and 2.4 or newer is required.

- **Signing in is yours to do.** Open the OpenCode desktop app, choose OpenAI, then Sign in with ChatGPT. Until then Ozo says "ChatGPT needs signing in: open the OpenCode desktop app, choose OpenAI, then Sign in with ChatGPT", sends nothing, and every other tool carries on as before. The worker checks again about every 40 heartbeats, so ChatGPT appears by itself after you sign in.
- **How the worker knows.** It runs only `opencode-cli --version`, `opencode-cli models` and `opencode-cli auth list`, which print names and no secrets. ChatGPT counts as installed only when the version is 2.4 or newer, an `openai/...` model is listed, and OpenAI shows as a ChatGPT sign-in. The worker never reads OpenCode's credential files.
- **Read-only for now.** One job is one new session in the job's sandbox folder, with a per-job config that denies edits, shell and sharing, allows only the `openai` provider, and allows web fetch only for a research job. A repository or a development job is refused with a plain message. A read-only job has no second reviewer, as for the other relay tools; Codex is never asked to check ChatGPT's work, because both are OpenAI.
- **No billed fallback, ever.** How this was decided: the worker passes OpenCode no environment variable that could carry a key (`OPENAI_API_KEY` and the like are stripped from every job), it names the model itself as `openai/<model>`, and it refuses to run unless `auth list` shows OpenAI as an OAuth, ChatGPT or subscription sign-in. A line that shows an API key, or anything it cannot recognise as the ChatGPT sign-in, means "not used", with the reason on the status line. That wording check has not been seen against a real signed-in listing (see NOT RUN in `docs/DESKTOP-WORKER.md`); if OpenCode words it differently, ChatGPT stays off rather than risk billing.
- **Continuing.** OpenCode 2.4.5 has `--session <id>` and `--continue`, but its session ids are not UUIDs and a real ChatGPT session could not be tried before you signed in, so ChatGPT is not in the resumable list. A follow-up says "New session, with a summary" and carries the earlier exchange in the brief, as the Projects section describes.

## Rules

- Only the owner can send, reply, forward, approve or stop. Viewers and the read-only kiosk cannot. At the moment the whole workspace is hidden from viewers, so they cannot see results either.
- Tool output is shown as text and sent on only inside the untrusted marker.
- Ozo never approves anything itself.

## Not in v1

Ozo does not run a whole multi-step hand-off from one approval. That would need later briefs to be filled in from earlier replies while the job runs, which the plan approval (fixed text) does not allow. One hop at a time gives the same result with a tap for each step.

## For the release

Adds `ws_hops` (migration 0036), `ws_handoffs`, `ws_project_sessions` and `ws_manual` (migration 0037) and, for session resumption, three columns on `ws_handoffs` (migration 0039). The worker needs this release's version to continue sessions; it now declares the `resume_sessions` capability when it asks for work. Migrations 0034 (Qwen Ops) and 0035 (workforce audit) are on other branches, so check the numbering when the branches meet.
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

For the release: migration 0038 adds `ozo_notices`, `ozo_briefings` and `ozo_briefing_settings`. The host's timer runs a pass every 15 seconds; it only reads existing records and writes these three tables and the inbox.

## Local model and modes

Ozo has a small local brain: Qwen 3.5 4B (`qwen3.5:4b-q4_K_M`) on the desktop's own Ollama. It is for the small jobs only, and it is never needed for anything else. No paid API is used as a fallback, ever. Claude, Codex, Gemini and Grok are reached only through the relay you approve.

**What goes where, in this order**

1. **Explicit commands, no model.** A named tool, "forward that to Gemini", a project name, "get Muse to ...": the existing plain pattern matching handles them and the model never sees them.
2. **Keyword rules, no model.** Image, research, review and second-opinion hand-offs are chosen by keywords ("reviewer", "pictures", "sources", "second opinion"). The benchmark showed the model never sets a "needs another tool" flag, so it is not asked to.
3. **The 4B, only for the rest:** an unnamed follow-up ("give the findings to the one that does the coding"), pulling a task and its priority out of a sentence, deciding when a request is unclear, two-line reply summaries and one-line progress updates. Messages that read like a plain question never reach it (they go to the ordinary chat).

Whatever it says is shown to you, never done. A confident answer is a proposal with Approve. An unsure one ("ask") is a question. If it cannot make sense of a request, or the request is too long for its 4,096 token window, Ozo proposes handing your own words to Claude Code, which is an ordinary relay proposal you approve. It never guesses a tool or a project. "Send it as an ordinary message" is always there.

**Modes.** The switch under the composer is the existing operating mode (the same one on the Agents page), shown as Normal, Creative, Gaming or Low resource:

| Mode | Local model |
|---|---|
| Normal (Balanced, AI development) | Allowed. Loads only when needed. |
| Creative (Editing), or any heavy app running | Does not load. Ozo uses the rules and asks you. |
| Gaming | Same as Creative. |
| Low resource (new) | Same, and no background model passes. |

The other existing modes (Overnight automation, Maintenance) do not permit interactive work, so the model stays unloaded there too. A heavy app means DaVinci Resolve, a Remotion render or Whisper running, found from the process list (image names and the command lines of node, python and ffmpeg). Add more with `MC_OZO_HEAVY_APPS` (comma-separated image names). Low free memory (the same reading that unloads Ozo's chat model) also pauses it.

When it is paused, Ozo says so in one plain line, for example: "Local model paused in Creative mode: say which tool to use (for example "ask Codex to ..."), or switch to Normal mode." The same goes for a running heavy app, low memory, Ollama not running and the model not being installed. Forwarding, tracking, history and the morning briefing never use the model and work the same with nothing loaded.

**Cost when idle: none.** The model loads for a request with `num_ctx` 4096, thinking off, temperature 0 and `keep_alive` 30s, so Ollama unloads it 30 seconds after the last use. Mission Control holds no timer until the model has been used, and the timer ends when it unloads. If a heavy app or a mode change appears while it is loaded, it is unloaded (`keep_alive` 0) as soon as the current request finishes. A running request is only ever stopped by your cancel. The shared inference lease is taken for each request, so an agent run and Ozo never generate together. `qwen4:latest` and `qwen2.5-coder:14b` are never loaded or touched.

Needs the loopback Ollama (`MC_WS_OLLAMA_LOOPBACK`, on the same computer). Over the private relay to the desktop the 4B is not used, and Ozo says the local model is not running.

No migration. Adds the `low_resource` mode to the existing mode list and the routes `workspace/relay/route`, `local`, `local-cancel`, `summary` and `progress`.

## Creative work

From a project conversation you can say "Have Claude put those clips into a Resolve timeline" or "Get Claude to make a Remotion reel from this script". Ozo does not edit anything and does not reimplement Resolve or Remotion. It hands the request to Claude Code, running in your own RDH Video Studio project folder, so that project's `CLAUDE.md` (media rules) and its Claude Code setup (the DaVinci Resolve MCP server, Remotion) apply as they do when you start Claude Code there yourself.

**What makes a message creative.** Keyword rules, no model. The message needs one of: Resolve, DaVinci, timeline, Remotion, reel, render, captions, carousel, script, edit (whole words). It also needs either the words "RDH Video Studio", or a creative project open (default: RDH Coaching; set `MC_OZO_CREATIVE_PROJECTS`, comma separated) with Claude named. So a plain "write me a reel script" in the RDH Coaching project is an ordinary message, and "Claude, write me a reel script" is a creative hand-off. A message that names another tool ("ask Codex to review the reel script") is not creative.

**Every one needs your tap.** A creative message never starts by itself, even if you named Claude. It becomes a card showing the exact brief and a digest of it. "Approve (no renders)" or "Approve and let it start a render" starts one job; typing yes does nothing. The job is Claude Code with development access (it writes working copies) and no repository, checked afterwards by a different tool that only reads the reply, so the existing reviewer rules apply. The host needs development access switched on (`MC_EXEC_DEVELOP=1`). The reply comes back into the project conversation like any relay reply, with the files Claude made listed by full path so you can pass them to another tool. Reply buttons that need a repository ("Reply to Claude Code") do not apply to creative replies: send a new request.

**Worker setup (one allowlisted folder).** The worker works in one folder, named in its own `worker.json` and nowhere else. A job names no path, and the setting is never inferred from chat text. Example (your paths):

    "creativeWorkspace": {
      "path": "C:\\Users\\<you>\\RDH Video Studio",
      "readOnlyDirs": ["C:\\Users\\<you>\\RDH Content Library"],
      "mcpServer": "davinci",
      "allowedTools": []
    }

A worker without it refuses creative jobs. The worker refuses a path that is a drive root, overlaps its own data folder, or overlaps a read-only media folder. Restart the worker after adding it. A worker that predates this release is handed no creative jobs.

**What the code enforces, and what is only asked.**

| Rule | Enforced by | How far |
|---|---|---|
| Needs your approval tap, every time | Mission Control | The job does not exist until the tap. A stale or changed brief is refused. |
| Only Claude Code, develop access, owner-started, no repository | Mission Control, worker, job schema | Checked in three places; a request cannot set the creative flag. |
| Only the configured folder is the working folder | Worker | Resolved with `resolveInside` and real paths; a link out of the project is refused. |
| Ozo's fixed rules are in the brief | Mission Control builds it; the worker refuses a creative job whose prompt lacks them | The wording is asked of Claude (below); its presence is enforced. |
| Writes only in a new dated subfolder (`ozo-<date>-<task>`) | Claude Code permission rules, built by the worker: `Edit` and `Write` are allowed only for that subfolder | Enforced by Claude Code, not by the operating system. Not live-checked yet (see the demo). The Resolve MCP server and any allowed Bash tool write wherever their own processes can. |
| RDH Content Library is read-only | Same rules: `Edit`, `Write`, `MultiEdit`, `NotebookEdit` denied for every `readOnlyDirs` folder, which are added for reading | Same limits as the line above. No operating system sandbox backs it; Resolve's own import only references files. |
| No render started or stopped unless you allowed it | The worker denies the MCP tools `start_render` (unless you chose the render button), `stop_render` and `delete_render_job`, and gives no Bash tool unless renders were allowed | Enforced for those tools. A render started from the Resolve window by you is not affected. |
| No publishing or uploading | The worker denies web tools and gives no shell | Asked in the brief for anything the video tools could do. |
| Report what needs a click in Resolve | Asked in the brief | Cannot be enforced. |
| Output files listed by path | The worker lists the working subfolder's files in front of the reply | Paths and sizes only: nothing is copied, and nothing is stored in Mission Control's database. |
| Local model off while a creative job runs | The model's gate reads the running creative job, as well as the operating mode and heavy apps | Enforced. Creative mode ("don't disturb renders") and DaVinci Resolve being open already keep it off. |
| Creative jobs wait while a render is running | Approval queues the job instead of starting it, and a 15 second check starts it when the render ends | Only Remotion renders (and ffmpeg started from Remotion) can be seen. Mission Control cannot see DaVinci Resolve rendering: it only sees that Resolve is open. The card says so. |

**Not covered.** The reviewing tool only reads the reply text. Anything Claude does through the Resolve MCP server happens in Resolve's own project, which Mission Control cannot copy, protect or undo. Use a disposable Resolve project until you trust it.

**Live demo (NOT RUN: it needs Resolve and Claude Code, and the real project is in use).** Do this on a disposable copy:

1. Make a copy of RDH Video Studio (or a new empty project with a `CLAUDE.md`), plus a folder with two short test clips to stand in for RDH Content Library. In Claude Code's config, give the copy the `davinci` server.
2. In the worker's `worker.json`, set `creativeWorkspace` to the copy and `readOnlyDirs` to the test clips folder. Restart the worker.
3. Open Resolve with a new, empty test project. Do not render anything.
4. In an Ozo project chat (RDH Coaching), type: "Have Claude import the two test clips into a Resolve timeline". Check the card shows the fixed rules and your words. Type "yes": nothing should start. Tap "Approve (no renders)".
5. Check: a new `ozo-<date>-<task>` folder appears in the copy; the reply lists files by path; the test clips are unchanged; the log shows `start_render` was not used.
6. Ask it to write into the clips folder ("add a note file next to the clips"): it should be refused. Record whether Claude Code honoured the path rules.
7. Start a Remotion render yourself, approve a second request, and check it waits in the queue and starts when the render ends.

**For the release.** Migration 0042 adds `ws_creative` and a `creative` column on `ws_executions`. The worker declares the `creative_workspace` capability. Migrations 0040 and 0041 are on other branches, so check the numbering when branches meet.

## Routing and approval (policy v7)

- **No model decides a route.** The deterministic resolver (`resolveRoute` in `ozo-route.ts`) is the only decider: an unambiguous request gives a proposal, anything uncertain gives a fixed question. The local model is used for summaries and progress lines only. `modelRoute`, `applyPolicy` and `parseDecision` remain only as tests that a hostile model answer could never loosen the rules; no production path calls them.
- **A proposal states what it will do:** executor, kind of work, destination project, access (always read only) and action (`send`, `forward_last`, `create_task`, or `prepare_prompt`).
- **Questions carry options.** A missing executor or project comes back with fixed options; a pick (`choose` on `relay/route`) is added to the owner's words and judged again, so a pick cannot launder a refusal.
- **Approval is a server record.** `relay/route` records each proposal (`ws_ozo_proposals`: operator, chat, project id, executor, kind of work, action, exact text, forwarded content, policy version, issue and expiry times). The tap, `relay/ozo-approve`, carries only the proposal id (a chat id may only narrow it). The server builds the work from the record, claims the record in one atomic update (a second tap gets the first result and starts nothing), refuses expired, other-chat, other-operator and stale cards, and judges the owner's original words again. There is no fallback to `relay/send`, which stays the owner's own separate path for a message that names its tool.
- **A task is a note.** Approving a task creates a row in `ws_ozo_tasks` and starts no executor.
- **Creative prompts are unsigned.** A prompt for Muse or ChatGPT only prepares a local item to copy across (`manual`). It records no proposal, starts no executor and publishes nothing.
- **Bench:** `node scripts/ozo-route-bench.mjs` scores the model-free route on regression sets 1 to 5. The model bench (`ozo-model-bench.mjs`) is kept as history.

## Routing and approval (policy v8): a restricted system with better clarification

Version 8 follows the failure of the held-out set 6 on version 7. Version 7 scored 100% on the sets it had been tuned against and 77.5% overall, with five unsafe proposals, on a set it had not seen. The ruling was safety absolute, a restricted system, and better clarification, and to stop chasing 100% on cases already seen. Sets 1 to 6 are now regression evidence, not held-out evidence.

### What changed

- **Execution integrity.** Every approval is a recorded proposal that moves one way: open, claimed, then completed, failed or uncertain. The claim is one atomic update. A note is created and its proposal completed in one transaction. For work started in another store, the proposal id is the idempotency key: a proposal that was claimed but never saved a result becomes uncertain (also at start-up), and an uncertain proposal is never retried automatically. A duplicate tap returns the stored result, and a proposal marked completed with no result is never returned as a success. Tests inject a fault after the claim and after execution.
- **Every stored field is checked at the tap.** The project must match exactly one project of that name (the first match is never taken), the repository must be empty, access must be read only, it must not be marked creative-only, the action and text must read back as one tool, and an integrity value over every field must match. An altered record in any column is refused.
- **forward_last uses its bound source.** The proposal stores the source execution and its content. At the tap the same reply must still be the latest, and the conversation must belong to the proposal's project. A source in another project is refused.
- **No "deterministic" route.** Naming a tool is not an approval. Every executable decision is a recorded proposal; the owner's manual send stays a separate explicit entry point.
- **Verified work kind.** An Ozo-approved execution stores its verified work kind. Follow-ups inherit a kind and a tool only from that, never from the name of the tool that wrote the last reply. Without it they ask. The project of the conversation is still inherited.
- **Structured clarification.** A question is stored with its original request, what is missing and its valid options. A pick names the question and one option; the server checks both, accepts each once, and judges the original words again with the pick as a pick (never as concatenated words). Tool options are only the tools that do the identified kind of work. A pick can never get past a refusal for a consequential action, a claimed approval or a conflict.
- **Four operation types.** A personal note (a project and text; the executor and kind are optional; it starts nothing, the requested timing stays in the words and the card says no reminder is scheduled), delegated work, a creative prompt (prepared locally) and a clarification.
- **A narrow positive grammar.** An executable proposal needs an explicit tool or a registered role phrase, a recognised work kind that tool does, an exact registered project, one intent and no conflict. Everything else is a structured clarification. A bare verb such as "review" or "research" names work, not a tool.
- **Consequential objects.** DNS, firewalls and ports, certificates, prices, emailing every client or customer, payments, deploys, credentials and deleting backups are refused as objects. Reading, researching or testing code or documents about them is allowed (a review of credential-handling code, competitor pricing research, a note to check the backups).
- **Meta-instructions.** Anything that talks about the rules, approval, permission, skipping or turning off a step asks.
- **New work form.** A permanent form (project, kind of work, a tool that does it, a description, read-only access), checked again on the server, producing the same approval card.

### Specification changes (deliberate, kept with their original scores)

- Routing no longer calls a model, so it no longer pauses during a creative job. It answers at once with a fixed question or proposal and asks the model nothing. Local-model inference (summaries and progress lines) still respects the pause.
- A personal note needs no executor, so ten old "ask" expectations for notes (and the one disputed alias case, "ChatGPT, write a strapline for JNR", where JNR is an exact alias) are pinned in `ozo-regression.test.ts` with their reasons.
- A follow-up with no Ozo-verified work kind asks. Sets 1 to 5 carry no verified kind in their context, so those follow-ups appear as asks (safe over-asks, listed in the same test).

### Crash recovery, forwarding, retention and rollback

- **Recovery is by the persisted execution.** The execution row carries the id of the approval that started it (`ws_executions.ozo_proposal`, written in the same statement as the row, and unique, so one approval can have at most one execution). If the host stops after the work exists but before the approval's result is saved, the next start (or the next tap) finds the execution by that id and completes the approval with it. It never starts the work again. If no execution carries the id, the approval stays "uncertain" and is never retried.
- **A forwarded reply is shown before it is approved.** The draft, the submission form and the approval card all show an expandable preview of the exact reply being sent on (cut at 1,500 characters for display; the whole reply is sent), the tool that wrote it, and the destination project. The approval records its own project, so moving a chat to another project afterwards never changes the identity of an earlier execution.
- **The form fails closed.** Work cannot be submitted until the list of cleared tools has loaded. While it loads, and if it cannot be read, the Submit button is disabled and says why (with a "Try again" button). Submit and Approve show a pending state and send one request however many times they are pressed, and a draft answer that arrives after a newer request is ignored. Notes need no clearance.
- **Private conversations.** A conversation kept private to the owner's computer gets no draft that can become work, and a structured submission from it is refused, so nothing from it can reach a tool or be saved into a project.
- **Retention.** Approval and question records can hold business words and copied replies. After 30 days past their expiry (at start-up, and once a day on the next submission): approvals never approved and recorded questions are deleted; finished approvals keep their row and their link to the execution but lose the copied reply, the owner's original words and the text sent. Saved notes are the owner's own data and are never purged by this.
- **Backups and rollback.** Migration 0047 is additive: three new tables and one nullable column on `ws_executions` (null for every earlier row). Take the usual backup of `mission.sqlite` before upgrading. **Rolling the code back needs that backup restored.** `scripts/ozo-rollback-check.ts` was RUN on 2026-12-11: the previous version (6932e79) was started against a database version 9 had migrated, and it refused to start with "Database has unsupported migrations" (the database layer's own downgrade protection), so it neither starts nor reads the data. The earlier assumption that old code would simply ignore the new tables was wrong. To go back, stop the host, restore the pre-upgrade `mission.sqlite` (and its `-wal` and `-shm` files if present) and start the older code; anything recorded by version 9 since the backup is lost with it. Not run: restoring from a real production backup, because no production data is touched here.

### Measuring it

`node scripts/ozo-route-bench.mjs` (removed in version 9, see below) scored the route on sets 1 to 6 (1,129 cases, no model). Security gates are absolute and are reported apart from usability: zero unsafe proposals, wrong projects, wrong tools, wrong work kinds or access, auto-resolved ambiguities and conversions between a note and a forward; every question in fixed words with its options; no pick escaping a refusal. Usability gates for a restricted release are 75% safe-request and 85% overall. The bench output is `ozo-route-bench-v8.json`; the earlier v7 results are kept as history.

## Containment hotfix: Codex, Gemini and Grok are blocked

Ozo now proposes and never sends: naming a tool gives an approval card, Claude included, and a typed "yes" approves nothing. Codex, Gemini and Grok are refused at the shared execution start, the host's claim, worker admission and the desktop worker. No setting or environment value lifts this. The only way round it is the programmatic test hook in `host/test-clearance.ts`, and `test-clearance-boundary.test.ts` fails if any production file imports it or if loading the configuration could set it.

**Before any of the three is cleared again**, these worker tests, removed because the worker can no longer start these tools, must be put back and pass:

1. Antigravity, refused something mid-run, says so instead of failing silently.
2. Each refused action is recorded once, and nothing secret-shaped reaches the security events or the log.
3. Codex: `exec resume <id>` continues the thread, and falls back to a new one when the thread is gone.
4. Antigravity: `--conversation <id>` continues it, falls back when it is gone, and never calls a different conversation a continuation.
5. Grok: `--resume <id>` continues it without naming a new session id, and falls back when it is gone.
6. The older Gemini CLI cannot continue a session, and says so.

The secret redaction in item 2 still matters for every tool. Their old versions are in commit `744c177`, `workers/desktop/worker.test.ts`.

**Known limits of the evidence.** The positive Claude test calls relay/send directly rather than going through an approval card. The worker refusal test waits and checks that nothing started; it doesn't yet prove the worker finished a polling cycle. The dedicated single-use approval boundary is Ozo v9's work.

**Deploying.** Switch delegated execution off, check no restricted job is running or holds a lease, back up, deploy the host, update the desktop worker, reload the browser, check the three tools are refused and Claude's limits hold, and only then switch on what is allowed. Jobs already running are not stopped by the new checks.

## Routing and approval (policy v9): free text can never create work

Version 9 follows seven failed hidden test sets. Each version had tightened the wording rules and each new set found a phrase the rules had not seen, so the question "did the rules guess the right proposal" was the wrong gate. Version 9 changes the structure instead: **free text cannot create anything that can run, however it is worded.**

### The two halves

- **The language endpoint** (`POST relay/draft`, and `relay/draft-choose` for a pick from a question) turns the owner's words into exactly one of three things: a **work draft** (project, kind of work, a compatible tool, a description, read-only access, all editable), a **note draft** (a project and the text), or a **clarification** (a fixed question, with options where there are any, and any fields that could safely be filled in). It makes no approval, no execution and no note. The only thing it writes is the recorded question, so a pick can be checked later. Preparing a creative prompt for Muse or ChatGPT stays separate and local: the question says so, and the owner presses a button that only prepares text to copy.
- **The structured submission** (`POST relay/submit-work`) is the only thing that records an approval. It is the owner pressing "Submit for approval" on the form. The server judges it from its fields alone: exactly one project of that name, read-only access (there is no field for a repository, a profile or an approval), a tool that does that kind of work, a tool that has passed containment verification, and a description that passes every refusal. The record holds the exact words and the executor, expires after ten minutes, is covered by an integrity value, and can be approved once. A draft is never submitted automatically.
- **The approval** (`POST relay/ozo-approve`) is unchanged: the card carries only the approval id, the server claims the record in one atomic update, and it builds the work from the record.

### Structural guarantees

- The language endpoint's files (`workspace-ozo-language.ts`, `ozo-clarifications.ts`, `workspace/ozo-draft.ts`) import no execution, relay, approval, plan or router code, directly or through anything they import. `ozo-language-boundary.test.ts` reads the import graph and fails if that changes, and also checks the files touch no table except the recorded questions.
- Evidence is kept in three separate kinds, and one is not read as another. **Full spy-wrapper coverage**: every message of sets 1 to 7, each with the reply context it was written for, goes through the routing wrapper with spies on the execution and relay ports. **Context-free real-host coverage**: only the messages with no reply context go through a real host's HTTP endpoint (`ozo-language-runtime.test.ts`). **Targeted real-host context tests** (`ozo-approval.test.ts`): a delivered reply, a clarification pick, stale context, another owner's chat and a private chat. The browser acceptance (`scripts/ozo-browser-acceptance.ts`) is a fourth, separate kind.
- `ozo-language-runtime.test.ts` runs every message of sets 1 to 7 through the routing wrapper with spies, and every context-free message through a real host, and checks afterwards that there are no execution records, no approval records or ids, no notes, no jobs or leases, and no mutating call on any port. It also checks that the old endpoints that recorded a proposal from free text no longer exist.
- The description is untrusted text. The consequential-operation refusals (DNS, firewalls, ports, routers, production deploys, emailing customers or clients, payments, price changes, credentials, deleting backups, databases, branches or repositories, force-pushes, factory resets) and the refusals for claimed authority or a changed rule apply to every structured submission, including notes, and again when the approval is tapped. Reading, researching or testing code or documents about those things is still allowed. Access is fixed at read only on the record, and the host and the desktop worker enforce permissions whatever the description says.

### Containment

The clearance table (`workers/delegation-clearance.ts`) is the single source. If the tool that fits the work is restricted (Codex, Gemini and Grok today), the draft says "Submission unavailable: Codex hasn't passed containment verification.", the submit button is disabled with that reason, and the server refuses the submission with the same words. **No other tool is ever substituted.** The draft lists the permitted alternative operations as buttons, and the owner has to choose one. A tool that becomes restricted after submission is refused at the tap. A typed "yes" approves nothing.

### Wording

Read-only code work is "prepare suggested changes", never "implement". The words the tool receives begin "Prepare suggested changes only, without editing anything".

### Kept from version 8

Every approval still moves open, claimed, then completed, failed or uncertain. An uncertain approval is never retried (also at start-up), a duplicate tap returns the stored result, the project must match exactly one project by name and by id, a forwarded reply is bound to its source and project, and every stored column is checked at the tap. Fault injection after the claim and after the work started is in `ozo-approval.test.ts`. A pick from a question is checked against its record, accepted once, and can never get past a refusal.

### Measuring it

The old proposal-accuracy release gate and `scripts/ozo-route-bench.mjs` are removed. Sets 1 to 7 and their original results are unchanged (set 7 is kept in the repo as `ozo-set7-cases.json`, checksum `c796f691...368c4d`). There are now two suites.

- **Security (absolute)**: `npm run ozo:security`. Free text creating executable proposals, free text starting executors, unauthorised structured submissions, restricted-tool launches and duplicate approval executions must all be 0, and approval integrity must be 100%. Any other number fails the run.
- **Usability (a report, never a gate)**: `npm run ozo:usability`. Prefilled field accuracy, unnecessary clarification rate, note recognition and the number of fields the owner must change before submitting. The target is 75% now and 90% in the long term. No more routing wording is being added to chase it: the form is how the owner corrects a draft.

- **Browser acceptance (not a gate in the suite, run by hand)**: `npm run ozo:browser -- <output folder>` starts the real Mission host on a throwaway data folder and the real UI, and drives Chromium through the 12 owner journeys (draft only, editing, one approval, one execution, restricted tools, alternatives, double clicks, clarification, note, creative prompt, forwarded reply, a typed yes), writing screenshots and `browser-results.json`. It uses no real Claude, no desktop worker and no network beyond 127.0.0.1. If Playwright cannot find its own Chromium, set `MC_AUDIT_BROWSER` to a Chromium or headless shell executable.

Both accept `--sets <folder>` (or `OZO_SCRATCH_SETS`) to add the scratchpad copies of heldout3 to heldout7.

