# Desktop worker

The desktop worker lets Mission Control run agent jobs on the desktop PC. Mission Control on the Lenovo stays the control plane. It holds the queue, budgets, approvals and the global stop. The desktop is the execution plane. It pulls approved jobs from Mission Control over Tailscale HTTPS and opens no port of its own.

**Status: built, wired into the host, and tested with stubs only.** No real Claude Code, Codex, OpenCode or Ollama run has taken place through the worker. See [What is left](#what-is-left).

## How it works

1. The worker sends a heartbeat every 15 seconds. The heartbeat carries:
   - free RAM, plus graphics memory and GPU use from `nvidia-smi`;
   - the mode (Dev, Everyday or Gaming);
   - which executors are installed and verified;
   - the leases it is still working on.

   Mission Control renews those leases, names any to cancel or that are lost, and can ask the worker to stop claiming (global stop).
2. When this desktop has room, the worker works out which (executor, model) pairs it could start right now. It uses the same admission rules as the rest of Mission Control (see below) and sends the list with a claim. Mission Control hands back at most one approved job that matches. If nothing is admissible the worker sleeps until the next heartbeat. It never busy-loops.
3. Immediately before it launches a tool, the worker asks Mission Control whether the job may still start (`jobs/start`). The answer is no if the owner cancelled it, the global stop or a pause is on, or the lease has run out, and then nothing is launched. This closes the gap where a claim reply was in transit while the owner stopped the work. The worker counts its lease from when it sent the claim, then from when it asked to start, never from when a reply arrived, and keeps a 5-second margin. The process launcher itself refuses to spawn once that time has passed or the job has been stopped. As soon as the tool is running the worker asks again, and kills the process tree if the answer is now no. Mission Control accepts checkpoints and results only for a job whose start it allowed. The remaining window is described in [SECURITY.md](SECURITY.md).
4. Each claimed job carries a lease that lasts 90 seconds and is renewed by heartbeats. The lease is also capped at the job's time limit plus one minute. Every log batch, checkpoint and result must present the lease.
5. Mission Control refuses a lease that has expired, been revoked or been superseded by a later attempt (fencing). As soon as the worker sees a refusal it kills the job and publishes nothing more for it. A lost lease goes back to the queue as retryable. A job that runs past its time limit fails.

## Security

| Rule | How it is enforced |
| --- | --- |
| Narrow, revocable worker credential | Enrolment uses a single-use token that expires after 15 minutes. Mission Control stores only its hash. The worker receives an id and secret; Mission Control keeps a salted SHA-256 of the secret. The secret only lets a worker report resources and claim jobs that are already approved. Revoking a worker stops its credential at once and returns its jobs to the queue. |
| Short-lived, fenced leases | There is one active lease per task (a partial unique index). A lease token is checked on every write. Expiry is enforced on the server. |
| Idempotency | Log batches are keyed by (task, attempt, batch, line), so a retried batch is stored once. A retried completion or failure is accepted without repeating it. |
| Cancellation | An owner cancel or the global stop reaches the worker in the next heartbeat or write reply. The worker kills the job's whole process tree. A result that arrives after a cancel is refused. |
| Subscription CLIs only for owner-started jobs | Claude Code and Codex run only when `ownerInitiated` is true. This is checked three times: by admission, by Mission Control at claim time and by the executor before it starts anything. Scheduled and autonomous jobs can only use Ollama or OpenCode. |
| Restricted environment | A job's child process gets an allow-list of variables: system paths, the user profile folders and locale. API keys, tokens and anything named like a secret are never passed, even when an executor asks for them. That stops a stray `ANTHROPIC_API_KEY` or `OPENAI_API_KEY` from switching a CLI to API billing. Each CLI still finds its own sign-in in the user profile. TEMP and TMP point at the job's own folder. |
| Git hooks off | Git config is set through `GIT_CONFIG_COUNT`, `GIT_CONFIG_KEY_n` and `GIT_CONFIG_VALUE_n`:<br>• `core.hooksPath` points to an empty folder;<br>• `credential.helper` is cleared;<br>• `core.fsmonitor` is off;<br>• pushes to `origin` go to an invalid address.<br>`GIT_CONFIG_NOSYSTEM` and `GIT_TERMINAL_PROMPT=0` are also set. |
| Fixed Claude launch | Claude Code runs from one launcher only: set `command` to the **absolute path of the native executable the global package names in `bin.claude`**, with `prefixArgs` empty. On a standard install that is `%APPDATA%\\npm\\node_modules\\@anthropic-ai\\claude-code\\bin\\claude.exe` (check with `npm root -g`). The worker checks the package (name, supported version 2.1.337, `bin.claude` inside the package, no links leaving it) before it runs anything, never runs a bare `claude`, a `.cmd` or `.ps1` shim, node with a script or a wrapper, and asks the executable for its version afresh before every job: it must print exactly `2.1.337 (Claude Code)`. Anything else, or another Claude Code version, and Claude Code is reported as not available. |
| No bypass flags | The worker refuses to run any CLI with a permission-bypass flag, wherever the flag appears, including in the owner's own `prefixArgs`. Examples: `--dangerously-skip-permissions`, `bypassPermissions`, `--dangerously-bypass-approvals-and-sandbox`, `--full-auto`, `danger-full-access`. |
| No shell | Child processes are started directly, never through a shell. Prompts for Claude Code and Codex go in on standard input, not the command line. |
| Process tree kill | On cancel, timeout, lease loss or shutdown, the whole tree is killed: `taskkill /T /F` on Windows, the process group elsewhere. This also holds after the tool itself has exited while something it started still runs: the process group outlives its leader on Linux; on Windows the survivors are found by their parent's process ID (only those created after the tool started, and only if that ID has not been reused) and each tree is ended. |
| Reservations | A step refused before any tool was launched (a closed gate or the stop at the start check, a lease that ran out before the check, a claim the worker never took up, a job that could not be prepared) releases its budget reservation. A step that was launched and then failed is charged its whole reservation, because what it used is unknown. |
| Safe artefacts | Only files under the job's `out` folder are reported. Links are never followed. Unsafe names are skipped, including `..`, drive letters, hidden files and device names. Size and count limits apply. Only metadata is sent: path, size, SHA-256 and type. |
| Project scope | Job folders live under `jobs/<project>/<task>`, and every path is checked to stay inside the worker folder. A job can only name a repository id the owner approved in `worker.json` **for that project**, never a path. |
| Tailnet only | The worker refuses any Mission Control address that is not HTTPS on a `.ts.net` name or a `100.64.0.0/10` address. Plain HTTP is allowed only on loopback, which the tests use. Ollama must be on 127.0.0.1. |
| Config file protected | `worker.json` holds the secret. Its folder is restricted to you and SYSTEM with `icacls` (inheritance removed). |

**Worktrees are not sandboxes.** A Claude Code job can do whatever its allowed tools permit inside the worktree, and those tools run as you. Keep the allowed tool list short. Only approve repositories you are happy for an agent to change on a branch. Review each `mission/<task>` branch before merging. The worker never pushes.

## Admission

Admission uses the same rules on both sides of the protocol: `src/lib/mission/workers/admission.ts`.

**What is always refused (never deferred):**
- Claude Code or Codex for a job the owner did not start.
- A local model job that does not name its model.

**What is deferred until later:**
- The resource readings are older than a minute.
- Two jobs are already running, or one GPU job is.
- Free RAM minus the job's need would fall below the mode's headroom:
  - Dev keeps 4 GB free;
  - Everyday keeps 6 GB;
  - Gaming keeps 8 GB.
- The GPU is more than 40% busy with something else.
- Graphics memory is unknown or too small.

There is no force option.

**Footprints:**
- Qwen 4: about 13.5 GB of RAM and 13.8 GB of graphics memory, measured.
- Qwen 2.5 Coder 14B: about 2 GB of RAM and 10.5 GB of graphics memory.
- Unknown models are treated as 8 GB of RAM and 12 GB of graphics memory.

## Executors

| Executor | What runs | Notes |
| --- | --- | --- |
| `ollama` | Streamed `/api/chat` on `http://127.0.0.1:11434` with `keep_alive: "5m"` | The stream is closed if the job stops, so Ollama stops generating. Only models listed in `worker.json` **and** installed are offered. |
| `opencode` | `opencode-cli run --standalone --archived --format json --model ollama/<model> <prompt>` in the job's folder | **Run live 6 December 2026** with OpenCode 2.4.5 (the existing desktop app's own CLI) and `qwen2.5-coder:14b`. `--standalone` keeps it off the desktop app's background service. The job gets its own `opencode.json`: the local Ollama provider only, `bash` and `webfetch` denied, edits only for a develop job in its own worktree, sharing off, no MCP servers. `--auto` is refused as a bypass flag. Qwen 2.5 Coder writes its tool calls as plain text, so it cannot read files through OpenCode: use it to review or write from the text it is given. |
| `claude_code` | `claude -p --output-format stream-json --verbose --max-turns N --add-dir <out> --allowedTools …` | The prompt goes in on standard input. The session id from the `init` event is saved as a checkpoint, so a retry resumes with `--resume <id>` in the same worktree. Default tools: Read, Edit, Write, Glob, Grep, `Bash(npm test:*)`, `Bash(npm run lint:*)`, `Bash(git status:*)` and `Bash(git diff:*)`. |
| `codex` | `codex exec --sandbox read-only --json -` (or `workspace-write` for a "develop" job in its own worktree) | It can read the worktree but not change it, unless the job is allowed to develop. |
| `gemini` | With `"cli": "antigravity"`: `agy --print= --input-format stream-json --output-format stream-json --disable-slash-commands --sandbox --settings <session-only JSON>` | **Run live 6 December 2026** with agy 1.5.25, signed in with the owner's Google account. The prompt goes in on standard input. Session-only deny rules refuse shell commands, web, browser and MCP for every job, and file writes unless a develop job runs in its own worktree (`--mode accept-edits`). The run is stopped if agy reports any permission mode but `request-review`. `--mode plan` is not used: it does nothing once slash commands are off. agy updates itself in the background; there is no documented switch to stop that. The older Gemini CLI (`"cli": "gemini-cli"`) is kept, but Google no longer lets it sign in with a personal account. |
| `grok` | `grok --permission-mode default` (or `acceptEdits` to develop) `--output-format stream-json --disable-web-search` (left off for research) `--no-memory --no-subagents --prompt-file …` | **Run live 6 December 2026.** "default" refuses every write headless but still answers; "plan" replies with a plan instead. Works in the job's checkout. |
| `chatgpt` | `opencode-cli run --standalone --archived --format json --model openai/<model> <prompt>` in the job's sandbox folder, with `OPENCODE_CONFIG` pointing at a per-job file: `enabled_providers: ["openai"]`, `edit` and `bash` denied, `webfetch` allowed only for research, no sharing, no MCP, no auto-update | The owner's "Sign in with ChatGPT" through OpenCode 2.4 or newer (default command `%APPDATA%\ai.opencode.desktop\cli\2.4.5-x64\opencode-cli.exe`; the npm 1.19.6 is refused by its `--version`). Reported usable only when `--version` is 2.4+, `models` lists an `openai/...` model, and `auth list` shows OpenAI as an OAuth or ChatGPT sign-in; otherwise the heartbeat's `reason` says why (for example "needs sign-in") and Ozo tells the owner how to sign in. The worker log repeats that reason after `not available`, and the Agents page repeats it after `not verified`. An API-key connection is refused (billing). Read-only, owner-started jobs only, no repository, always a new session; no `--auto`, `--session`, `--continue` or `--fork`. Its checks have short limits, so they never delay the other tools. **Checked 8 December 2026:** `--version` is `opencode v2.4.5` and `models` lists no `openai/` model, so it reports "needs sign-in". **NOT RUN:** a real ChatGPT job, and the `auth list` wording for a signed-in ChatGPT account (the owner has not signed in); the config's `enabled_providers` key is accepted by `debug config` but its effect is not confirmed. |

A read-only job gives Claude Code only Read, Glob and Grep, and denies Edit, Write, Bash and web tools.

**Continuing a session (Ozo follow-ups).** A job may carry `sessionKey` (a project id) and `resumeSessionId`, both set by Mission Control from its own records and only for read-only or research jobs with no repository. The worker then works in `sessions/<tool>/<key>` under its data folder, validates the id again (a UUID, nothing else) and uses the tool's own flag: Claude Code `--resume <id>`, Codex `exec resume <id>`, Antigravity `--conversation <id>`, Grok `--resume <id>` (all from each CLI's `--help`, 8 December 2026; the older Gemini CLI resumes by position, so it is not used). The permission and sandbox arguments are the same as for a new session. If the folder or session is gone, or the tool exits without starting a session, the worker runs the job once more as a new session and logs `Resume: not continued (<reason>)`; it logs `Resume: continued <tool> session <id>` only once the tool has started the earlier session. A worker declares the `resume_sessions` capability when it asks for work; one that does not is sent no session fields.

**Research jobs** may search and read the web, and nothing else: no edits, no commands, no browser control. Each tool
enforces this with its own settings, not only the prompt:

| Tool | Research setting |
| --- | --- |
| Claude Code | Read, Glob, Grep, WebSearch, WebFetch allowed; Edit, Write, MultiEdit, NotebookEdit, Bash and Task denied |
| Codex | `--search` with `--sandbox read-only` |
| Antigravity (Gemini) | `read_url(*)` allowed (which also allows its web search); commands, writes, browser and MCP still denied |
| Grok Build | Web search left on; "default" permission mode still refuses every write |

Every job's prompt also says what the agent may do, so it answers in its reply instead of trying a refused action. A
reviewer of research work keeps web access to check sources, and is told what the author was allowed to do, so a refused
file write is not counted as a fault. A Grok run that ends without its result event (it can stop after a refused action)
now fails instead of being charged its whole reservation as unknown usage.

**Run live on 6 December 2026:** Claude Code 2.1.337 (signed in with the Claude plan) and Codex 0.174.0 (signed in with
ChatGPT), in both directions, on Windows 11. Grok Build, the Antigravity CLI and OpenCode were run live the same day. See
`docs/AI-WORKSPACE.md`.

**Keep the data folder out of `%TEMP%`.** Codex's Windows sandbox runs commands as a separate account. With the data
folder under `%TEMP%` that account could not start in the job's worktree, so its commands ran in `C:\` and it could not
see the repository (error 267). The worker warns at start-up if this is the case.

## Upgrading together with Mission Control

From RC3, Mission Control gives jobs only to a worker that performs the start
check and says so when it claims (`capabilities: ["start_check"]`). An older worker keeps calling in but receives no
work, and the Workers page says it is out of date. Upgrade the desktop worker in the same maintenance window as the host:

1. Stop the desktop worker. Any job it was running goes back to the queue when its lease runs out (90 seconds).
2. Upgrade and restart Mission Control (take the cold backup first, see [BACKUP-AND-RESTORE.md](BACKUP-AND-RESTORE.md)).
3. Update the worker's checkout to the same commit and start it again. It keeps its enrolment.

A lease that was active during the upgrade is treated as already started (migration `0030_start_check_and_holds.sql`
fills in its start time), so a job that was running when the host restarted can still report its result.

## Setting it up on the desktop

Do these yourself, in this order:

1. **In Mission Control on the Lenovo, create an enrolment token.** Use `POST /api/v1/workers/enrolment` as the owner. The token is valid for 15 minutes and can be used once.
2. **On the desktop, enrol.** Run:
   ```powershell
   node workers\desktop\main.ts enrol --server https://<lenovo>.<tailnet>.ts.net --name Desktop
   ```
   The token is typed at the prompt, so it stays out of your shell history. The configuration is written to `%LOCALAPPDATA%\MissionWorker\worker.json`, readable only by you and SYSTEM.
3. **Install Claude Code where the worker can see it (only if you use it).** The worker runs Claude Code from one place only: the package's own native executable under your real npm global folder (see "Fixed Claude launch" above).
   - Install it from your **own PowerShell window, not from inside the Claude app**, signed in as the **same Windows account the worker's scheduled task runs as**. An install made inside the Claude app is kept in that app's private file area, and the worker, which runs outside the app, cannot see it.
     ```powershell
     npm install -g @anthropic-ai/claude-code@2.1.337
     ```
   - Find the exact value for `command`:
     ```powershell
     (npm root -g) + "\@anthropic-ai\claude-code\bin\claude.exe"
     ```
     Use that full path, with the backslashes doubled, as `command` in the next step, and leave `prefixArgs` empty.
   - Check it: run `& "<that path>" --version`. It must print exactly `2.1.337 (Claude Code)`. The file must exist, and `npm root -g` must be the folder it sits under. Sign in once with `& "<that path>"` if it asks.
   - If Claude Code is later updated to another version, the worker reports Claude Code as not available until the supported version in Mission Control is changed.
4. **Edit `worker.json` to enable executors and approve repositories.** Everything starts switched off. Example:
   ```json
   {
     "mode": "Dev",
     "repos": { "site": { "path": "C:\\Users\\me\\Projects\\site", "projects": ["build-ai-here"] } },
     "executors": {
       "ollama": { "enabled": true, "endpoint": "http://127.0.0.1:11434", "models": ["qwen2.5-coder:14b"] },
       "claude_code": { "enabled": true, "command": "C:\\Users\\me\\AppData\\Roaming\\npm\\node_modules\\@anthropic-ai\\claude-code\\bin\\claude.exe", "prefixArgs": [], "maxTurns": 40 },
       "codex": { "enabled": true, "command": "C:\\Program Files\\nodejs\\node.exe", "prefixArgs": ["C:\\path\\to\\codex.js"] }
     }
   }
   ```
   For Codex, Gemini and other CLIs installed as an npm `.cmd` shim (which cannot be started without a shell), point `command` at `node.exe` and put the CLI's JavaScript entry file in `prefixArgs`. This never applies to Claude Code: Claude Code must use its absolute native executable with empty `prefixArgs` (see "Fixed Claude launch" above), and the worker refuses any other form.
5. **Check the setup.** Run:
   ```powershell
   node workers\desktop\main.ts status
   ```
   It shows the versions found, free memory and what could start now.
6. **Start it at sign-in.** Run `workers\desktop\install-worker.ps1`. It registers a per-user scheduled task that starts at sign-in, with normal rights, and runs the worker under the lifecycle supervisor (see [Process lifecycle](#process-lifecycle)). The isolated scheduler tests use a separate task name and directory.

To remove the worker, revoke it in Mission Control (`POST /api/v1/workers/<id>/revoke`), then run:

```powershell
Unregister-ScheduledTask -TaskName 'Mission Control Worker' -Confirm:$false
```

## Process lifecycle

The scheduled task runs `deploy\windows\mc-supervisor.ps1` hidden. The supervisor starts Node directly with the detached Windows process flag and appends its output to `worker.log`. The Windows collector shares the supervisor.

| Need | How it is met |
| --- | --- |
| Stopping the task ends the worker **and** the tools it started | The supervisor puts itself in a Windows Job Object set to kill on close, before it starts anything, so every descendant is a member from its first instruction. The job's only handle is the supervisor's, so when the supervisor ends for any reason (Stop-ScheduledTask, End in Task Scheduler, a crash, sign-out) Windows ends the whole tree. Before this, stopping the task ended only `cmd.exe` and left `node.exe` holding the log. |
| Closing a console window does not end the worker | There is no console window: the task starts the supervisor hidden, and the supervisor frees its own console and starts the worker with no window. The worker also treats a closed console (`SIGHUP`) and Ctrl+Break as a tidy stop, the same as Ctrl+C: running jobs are stopped and reported as interrupted instead of being cut off with exit code `0xC000013A`. |
| A restart never makes two workers | Task Scheduler ignores duplicate starts. A named mutex scopes the supervisor to the state directory; a named Job Object prevents a replacement from starting until the old job has disappeared, including its executors and helpers. A named pipe excludes other worker processes for the same configuration. The worker also checks the process named by an older worker's lock file and refuses to start if it cannot verify that process. |
| Unrelated processes are left alone | The Job Object contains only the supervisor and its descendants. Legacy process cleanup is a one-time owner operation; the installer does not kill legacy PIDs. |
| Lease recovery still works | Nothing about leases changed. A worker that dies cannot renew, so Mission Control expires the lease after 90 seconds and puts the job back in the queue as retryable; the tool the dead worker started is now killed with it, so it cannot go on working (or publish) behind the new attempt's back. A tidy stop (Ctrl+C, closed console, SIGTERM) still reports the job as interrupted straight away. |
| Credentials, permissions, containment unchanged | The supervisor and the lock only start and stop processes. `worker.json`, the job environment allow-list, `claude_isolation_v1`, the profiles and the Claude launcher check are untouched. |

**One-time migration from the old task (owner only).** Use an agreed maintenance window. Export the old task for rollback and close delegation. Before stopping it, identify its worker and descendant tree using the full command lines, executable paths, parent relationships and start times. Disable the old task in Task Scheduler and stop it. If the old worker or any of its verified descendants survive, use the existing manual shutdown procedure and check that each process has exited. Do not end processes by image name, guess at reused PIDs or continue when the process tree cannot be verified. Leave the task disabled and ask for help if anything is unclear. Do not delete or edit `worker.json` or remove a lock simply to force a restart.

Only once the old tree is confirmed absent, run:

```powershell
powershell -ExecutionPolicy Bypass -File workers\desktop\install-worker.ps1 -LegacyMigrationConfirmed
Start-ScheduledTask -TaskName 'Mission Control Worker'
```

The flag records the owner's confirmation; it is not a kill switch and does not bypass the check for a live old worker.

Any job the old worker was running goes back to the queue when its lease ends. A console window may flash for a moment at sign-in while the supervisor starts; nothing is left on screen to close.

**Limits.** The job contains its own descendants. A separate service started outside the job is outside this lifecycle. `Stop-ScheduledTask` ends the tree at once and cannot ask the worker to finish tidily, so a running job is recovered by lease expiry (about 90 seconds), not reported straight away. To stop tidily, stop the job from Mission Control, or press Ctrl+C in a worker you started by hand.

**Evidence.** `node scripts\lifecycle-task-test.mjs` registers separately named test tasks (`MC-Lifecycle-Test-*`) and runs all of the above for real; its recorded results are in [WORKER-LIFECYCLE-TEST-RESULTS.md](WORKER-LIFECYCLE-TEST-RESULTS.md). It never touches the live tasks or files.

## Routes

**Worker routes.** These authenticate with `authorization: Bearer <workerId>.<secret>` and carry no session cookie. They are listed in `workerAuthPaths`.

| Route | Body |
| --- | --- |
| `POST /api/v1/workers/enrol` | `{token, name}` returns `{workerId, secret}` |
| `POST /api/v1/workers/heartbeat` | `{resources, executors, running}` returns `{cancel, lost, renewed, pauseClaims}`; each renewal carries `validForMs` |
| `POST /api/v1/workers/claim` | `{resources, admissible, capabilities}` returns `{job, retryAfterMs}`. A worker that does not list `start_check` in `capabilities` gets no job |
| `POST /api/v1/workers/jobs/start` | `{leaseId, leaseToken}` returns `{ok, expiresAt, validForMs}`, or 409 `cancelled`, `paused` or `lease_lost`. Called before launch and again just after; the second call is idempotent |
| `POST /api/v1/workers/jobs/log` | `{leaseId, leaseToken, seq, lines}` |
| `POST /api/v1/workers/jobs/checkpoint` | `{leaseId, leaseToken, payload}` (4 KB at most). 409 `not_started` if `jobs/start` never succeeded for this lease |
| `POST /api/v1/workers/jobs/complete` | `{leaseId, leaseToken, output, usage, artefacts}`. 409 `not_started` as for checkpoints |
| `POST /api/v1/workers/jobs/fail` | `{leaseId, leaseToken, reason, retryable}` |

Bodies are capped at 512 KB. Each worker has separate allowances, so no kind of traffic can crowd out another: 240
requests a minute for logs, claims, checkpoints and results, 60 heartbeats and 120 start checks. Any refused request
(429) names the worker's jobs that were cancelled or stopped, under a fourth allowance of 60 a minute that nothing else
uses, and the worker stops those jobs at once. So no amount of logging, heartbeats or start checks can delay a cancel;
the cancel itself is recorded on the task when the owner makes it, whatever the worker is doing. The worker spaces log batches a second apart, waits 30 seconds when told it is sending too much, and
keeps a run of blank lines as one (every line counts towards the job's log limit). If the check just after launch gets
no clear answer (a 429, a server error, no reply), it is asked again with a short back-off; if the start cannot be
confirmed within one heartbeat interval, the tool is stopped.

**Owner routes.** These use the operator session. Preview sessions can read but not change anything.

- `GET /api/v1/workers`
- `POST /api/v1/workers/enrolment`
- `POST /api/v1/workers/<id>/revoke`
- `GET /api/v1/workers/jobs/<task>/logs?attempt=n`

## What is left

**Wiring (done in the main session):**

- `0016_workers.sql` is in the migration list.
- `/api/v1/workers*` is routed. Only the `workerAuthPaths` skip the session and CSRF checks. A 20-second host timer sweeps expired leases.
- The agents host implements `WorkerQueue` (`workerQueue` in `agents-router.ts`):
  - **Routes.** A worker route is `worker-<executor>` with model `default` (Claude Code, Codex) or the model name (Ollama, OpenCode). The in-process dispatcher never runs one.
  - **Claims** go through the same atomic claim as everything else: the execute gate, the global stop, budgets, concurrency, the agent's profile and group, tool policy, the operating mode, and the host switch `MC_AGENTS_WORKER_LIVE` (with `MC_AGENTS_LIVE`).
  - **Owner-initiated** means a task an operator created by hand. Scheduled tasks never count, so Claude Code and Codex refuse them (the task is blocked with that reason).
  - **Local models.** A local-model job on the desktop takes the shared inference lease, so it never runs while Ozo is generating.
  - **Host restarts.** A running worker job is not failed on a host restart. Its lease decides: the worker renews and finishes it, or the lease expires and the task is retried with its last checkpoint (for example a Claude Code session id). This is tested end to end in `agents-worker.test.ts`.
  - **Results.** A completion records the run with no API charge and its cost basis (subscription allowance or local model). Artefacts are listed by path and SHA-256.
- **Interface.** The Agents page has a **Desktop worker** panel: enrolment token, online state, resources, executors, running jobs, logs and revoke.
- `npm run test:mission` includes the worker tests.

**For the owner:**

- Run the worker against the real CLIs.
- Check the flags noted under [Executors](#executors).
- Run `install-worker.ps1`.

## Tests

Command:

```
node --test src/lib/mission/workers/workers.test.ts src/lib/mission/host/worker-store.test.ts src/lib/mission/host/worker-router.test.ts workers/desktop/desktop.test.ts workers/desktop/worker.test.ts workers/desktop/chatgpt.test.ts
```

The tests use stub programs written to temporary folders, a stub Ollama on loopback and the real worker routes over loopback HTTP with a fake task queue. They cover:

- ChatGPT through OpenCode (`workers/desktop/chatgpt.test.ts`, with a fake OpenCode executable): arguments, the deny-by-default config, "needs sign-in" from a fake model listing, refusing 1.19.6, refusing an API key, read-only only;
- enrolment expiry and single use;
- secret hashing and revocation;
- fencing against a wrong token, another worker, an expired lease and a superseded lease;
- idempotent logs and completion;
- log caps and the deadline;
- checkpoint resume after a crash;
- refusing a subscription executor on an unattended job;
- the global stop and per-worker limits;
- the rate limit;
- bounded bodies;
- the environment allow-list;
- bypass flags;
- artefact path safety;
- tailnet-only addresses;
- process tree kill on abort and on owner cancel;
- lease loss stopping all publication;
- a real git worktree on a new branch with a `post-checkout` hook proven not to run;
- refusal of an unapproved repository.

`workers/` is not in the main `tsconfig.json`. Typecheck it with:

```
npx tsc --noEmit -p workers/desktop/tsconfig.json
```
