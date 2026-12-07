# Qwen Ops in Mission Control

Qwen Ops is the local operations assistant on the desktop: Qwen 2.5 Coder 14B on Ollama, driven through OpenCode. Since
7 December 2026 its code lives in this repository under `tools/qwen-ops/`, and it can take **ops tasks** from Mission
Control. The copy that has been running since 6 December (`C:\Users\<you>\mission-tools\qwen-ops`) is unchanged; moving to
this version is an owner-run cut-over (below).

## What an ops task is

A title and up to 12 steps. Each step is one operation from a closed allowlist, with typed parameters. There is no
free-form shell, no administrator operation and nothing that reads a secret.

| Operation | Read-only | What it runs |
| --- | --- | --- |
| `probe.health`, `probe.worker`, `probe.resources`, `probe.homelab`, `probe.config` | yes | A section of `ops/probe.mjs` (the Lenovo report goes through its restricted forced-command key) |
| `windows.defender_status` | yes | `Get-MpComputerStatus`: mode, protection switches, signature age |
| `windows.security_center` | yes | Antivirus products registered with Security Center, by name and `productState` |
| `windows.firewall_profiles` | yes | `Get-NetFirewallProfile`: on or off, default actions |
| `windows.event_counts` (`hours` 1 to 168, default 24) | yes | Event counts by id in the System, Defender, firewall and Security logs. Counts only: no messages, no user names. The Security log needs administrator rights, so it is reported as not readable |
| `windows.services` | yes | A fixed list of security-relevant services, plus the running count |
| `windows.update_status` | yes | The five latest updates and the last boot time |
| `windows.disk`, `windows.memory` | yes | Space per drive; free and total memory |
| `tailscale.status` | yes | Tailnet devices by name, system and online state. Addresses and keys are dropped |
| `workspace.list`, `workspace.read` (`path`) | yes | Inside the Qwen Ops workspace folder only; links out of it are refused |
| `workspace.write` (`path`, `text`) | **no** | Inside the workspace folder only |
| `repo.npm_test` (`repo`, `script`) | **no** | `npm run test`, `test:mission`, `test:template` or `test:collectors` in a repository the owner listed in `qwen-ops.local.json`, through the heavy-step gate (one heavy step at a time, only with enough free RAM) |

The same list is enforced three times: by Mission Control when a task is created (`src/lib/mission/ops/protocol.ts`), by
the worker before it asks Qwen, and by `ops/run-op.mjs` before anything runs. `ops.test.ts` checks that Mission Control's
list and the tool's list are the same. Every PowerShell script runs unelevated with `-NoProfile -NonInteractive`, passed as
an encoded command (no script files are executed, so the execution policy is untouched); only typed numbers are ever
added to a script.

## Who may start what

- **The owner**: a task the owner creates is approved by creating it.
- **Sys**: when Sys queues a local investigation for a genuine incident (see `docs/SYS-COVERAGE.md` on the
  `claude/sys-security` branch), the ops store turns it into an ops task. If every step is read-only it runs on the
  owner's standing authority; anything that could change something waits for the owner's approval. The graded steps go
  back onto Sys's incident. An operation Qwen Ops does not offer is reported back to Sys as refused.
- **Ozo** (reserved): always waits for the owner's approval.
- The agents' **global stop** pauses ops tasks: nothing is handed out, and a running task stops at its next step. The
  agents' execute gate does not: these are local operations from a closed list, not agent runs.

Wiring with Sys: this branch starts from `c4df38e`, which has no Sys incident store. The ops store takes Sys through a
small interface (`SysInvestigationSource`: `claimInvestigation()` and `completeInvestigation(id, steps)`), which is the
shape of `sys-store.ts` on `claude/sys-security`. When the two branches meet, pass the Sys store to `createOpsStore` in
`router.ts` (`sys: sysStore`); the relay itself is tested here with a stand-in of that shape. Sys's investigation
operations are all in the read-only list above.

## How a task runs

1. The ops worker (`tools/qwen-ops/ops-worker.mjs`) claims a task. Mission Control gives it a lease (10 minutes, renewed
   at each step, with an overall deadline of 7 minutes per step plus 10). One task at a time per worker.
2. Before each step it calls the **start check** (`tasks/start`), modelled on the desktop worker's `jobs/start`: the
   credential is still valid, the lease is this worker's, active and unexpired, the task is not cancelled and the global
   stop is not engaged. A refusal stops the task; no further step starts.
3. Qwen is asked, through OpenCode, to run one exact command: `node <root>/ops/run-op.mjs <operation> <parameters as
   base64url JSON> <nonce>`. The nonce is new for each step.
4. The step is graded from OpenCode's tool events, never from Qwen's words (`lib/grading.mjs`):
   - `verified`: that exact command completed and printed an evidence record with this operation, this step's nonce and
     `ok: true`;
   - `failed`: it ran and the evidence says the operation failed;
   - `refused`: it was attempted and refused before it reported;
   - `unverified`: no matching tool event, whatever Qwen says.
5. The worker reports the graded steps with the operation's own result as evidence (at most 2,000 characters each).
   Mission Control checks that they are the task's own operations in order. The task is `done` only if every step is
   verified, `failed` if any failed or was refused, otherwise `unverified`.
6. A task whose lease runs out is failed as interrupted and **never rerun**, so no step can run twice.

## The credential

The ops worker has its own credential (`ow-…`), separate from the desktop worker's (`wk-…`): an ops credential is refused
on the desktop worker routes and a desktop credential is refused on the ops routes (tested both ways). The owner creates a
single-use enrolment token in Mission Control (valid 15 minutes); the worker swaps it for an id and secret, which Mission
Control stores only salted and hashed. On the desktop the credential is stored encrypted with Windows DPAPI for the current
user (`state/mission-control.credential`); the secret passes only through standard input and output, never a command
line, an environment variable or a log. The owner can revoke the worker at once; its lease ends and its task is failed.

The Lenovo key is unchanged: the `probe.homelab` operation still uses the restricted forced-command key
(`command="~/mc-probe/probe.sh",restrict`), never the owner's personal key.

## HTTP

| Route | Who | What |
| --- | --- | --- |
| `GET /api/v1/ops` | operator | Tasks, ops workers, the operation list and the read-only set |
| `POST /api/v1/ops/tasks` | operator | Create a task (`{ title, steps: [{ op, params }] }`) |
| `POST /api/v1/ops/tasks/<id>/approve`, `/cancel` | operator | Approve a waiting task; cancel a waiting, queued or running task |
| `POST /api/v1/ops/enrolment` | operator | A single-use enrolment token |
| `POST /api/v1/ops/workers/<id>/revoke` | operator | Revoke an ops worker |
| `POST /api/v1/ops/worker/enrol` | enrolment token | Swap the token for an ops credential |
| `POST /api/v1/ops/worker/claim`, `tasks/start`, `tasks/complete`, `tasks/fail` | ops credential | The worker's side |

The worker routes are exempt from the session and CSRF checks exactly as the desktop worker's are, and are rate-limited
per worker. Tables: `ops_workers`, `ops_enrolments`, `ops_tasks`, `ops_leases` (migration `0034_qwen_ops.sql`, additive).

## Cut-over (owner-run)

Nothing here changes the running copy. Do these steps when you are ready; each can be undone by restoring the old
shortcut.

1. **Stop the old supervisor**: `node C:\Users\<you>\mission-tools\qwen-ops\supervisor.mjs stop`. (The new supervisor
   also stops any stray adapter, runner or ops worker by name, so the two must not run at once.)
2. **Make the new folder**: copy `tools/qwen-ops` from this repository to, for example,
   `C:\Users\<you>\mission-tools\qwen-ops-v2`.
3. **Copy your working settings unchanged** from the old folder into the new one: `opencode.json`, `Modelfile`, and the
   `data` folder (OpenCode's sessions for Qwen Ops). Do not edit the old copies.
4. **Allow the one new command** in the new folder's `opencode.json`, in the `ops` agent's `bash` permissions, next to the
   existing probe commands: `"node <new folder with forward slashes>/ops/run-op.mjs *": "allow"`. Everything else in the
   file stays as it is. (`run-op.mjs` refuses anything that is not on the allowlist, whatever the arguments.) The old
   probe commands may stay; the free-text queue (`qwen-ops.mjs submit`) still uses them.
5. **Write `qwen-ops.local.json`** in the new folder from `qwen-ops.local.example.json`: Mission Control's address, the
   worker log and command-line fragment, the Lenovo key and target, the docs folder, the heavy-step script, the
   repositories `repo.npm_test` may use, and the path to `opencode-cli.exe`. It holds no secrets.
6. **Enrol** (needs Mission Control with this branch deployed): create a token with
   `POST /api/v1/ops/enrolment`, then in PowerShell:
   `Get-Clipboard | node C:\Users\<you>\mission-tools\qwen-ops-v2\ops-worker.mjs enrol --url <Mission Control URL>`
   (the token is read from standard input). Check with `node ops-worker.mjs status`.
7. **Point the logon shortcut at the new folder**: edit `Qwen Ops.lnk` in `shell:startup` so its target runs
   `conhost.exe --headless "<node>" "C:\Users\<you>\mission-tools\qwen-ops-v2\supervisor.mjs"`. Keep the old target
   written down to undo.
8. **Start it**: run the shortcut once. Check `queue\supervisor.log` shows the adapter, the runner and the ops worker
   started, then create a one-step task (`windows.memory`) in Mission Control and watch it finish `done`.

To undo: `node <new folder>\supervisor.mjs stop`, point the shortcut back at the old folder, and run it. Revoke the ops
worker in Mission Control if it will not be used.

## Tests

- `node --test tools/qwen-ops/test/*.test.mjs`: the allowlist (refusals, parameter typing, workspace paths, read-only
  marking, scripts free of state-changing commands), grading (verified only from the exact command and this step's
  nonce; unverified without a tool event; failed and refused), `run-op` with a fake process runner (nothing outside the
  allowlist starts; PowerShell arguments; npm through the gate; Tailscale summary without addresses; workspace links
  refused), the worker loop with a stand-in for Qwen, the adapter's strictness, and the DPAPI round trip (Windows only).
- `node --test src/lib/mission/host/ops.test.ts`: the two allowlists match; task creation refusals; claim, start check and
  graded completion; cancel, global stop, lease expiry and revocation; the Sys relay (standing authority, approval,
  refusal of unknown operations, cancel reported back); credentials refused both ways over HTTP.
- The nine read-only investigation operations were each run once directly through `run-op.mjs` on the desktop,
  unelevated, on 7 December 2026 (not through Qwen). All returned results; the Security log was reported as not readable.
- Results, 7 December 2026 (Windows 11, Node 22.23.5): tool tests 33 of 33 pass; `ops.test.ts` 14 of 14; with
  `hardware-history`, `agents-worker` and `worker-router` alongside, 38 of 38; `npx tsc --noEmit` through the heavy-step
  gate, no errors; `eslint` on the new files, clean. Install: `node_modules` is a junction to the shared copy in `mc-rc2`,
  allowed because `package-lock.json` and the dependency versions are unchanged from `c4df38e`.
- Not run: the full `npm test` suite, and a task end to end through Qwen and OpenCode with the new `opencode.json` permission (that needs the cut-over),
  and enrolment against a deployed Mission Control.
