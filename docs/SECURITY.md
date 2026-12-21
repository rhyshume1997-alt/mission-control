# Security and recovery

Mission Control is designed for a private tailnet and one trusted household
profile. Operators administer the profile, viewer accounts, collectors, and
backups. Viewers can read the shared profile and fleet. A collector token can
write readings and heartbeats for its enrolled device. Revocation blocks future
writes. Rotate a leaked token by revoking it and enrolling a replacement.
There is no command channel.

Sessions last 12 hours by default in code (`MC_SESSION_HOURS`, 1 to 168); the homelab compose file sets 7 days. A session in
use slides: once half its lifetime has gone, any request renews it (and its cookie) for a full lifetime, so a browser in use
stays signed in, and one left unused for a full lifetime is signed out. The cookie is HttpOnly, SameSite=Lax,
and Secure in the configured HTTPS deployment. Session and collector tokens
are random and only their SHA-256 hashes are stored. Passwords are scrypt
hashes. Cookie mutations require a custom request header and reject a foreign
browser Origin. Production denies preview sessions, including previously
issued preview cookies when the preview flag is off. Login limits are
process-wide and per account, apply to valid attempts as well as failures,
and reset after a 15-minute window or restart. Keep application access private
because an allowed peer can exhaust the shared rate limit.

### Device credentials

Device credentials are managed at `/api/v1/viewer-devices` and
`/api/v1/companion-credentials`. Every method there, reads included, needs a
signed-in operator that is not a preview session, the `x-mc-request: 1` header,
and proof of this origin: a foreign `Origin` is refused, and with no `Origin`
the browser's `Sec-Fetch-Site` must be `same-origin` or `none`. A client that
sends neither header is refused. (The general check for other operator writes
accepts a request with no `Origin`; that wider gap is known and is not changed
here.) Tokens are shown once. Only a salted digest of the secret is stored
(SHA-256 for viewer devices, HMAC-SHA-256 with a deployment-local key for
companion credentials) and comparison is constant-time.

Failed attempts never lock out a valid credential. The credential is always
checked first; a valid one is limited only by its own budget (60 requests a
minute for a viewer device, 120 for a companion credential). Failures are
throttled to 429 in their own bucket: the device id when it names a real
credential (a wrong secret, or a revoked or expired one still polling), or one
shared bucket for missing, malformed and unknown credentials, 30 per 15
minutes each, with a ceiling of 300 failures from everyone that again slows
only failing callers. The host's handlers see only the request, not the peer
address, so buckets cannot be per address. The audit log gets the first five
failures in each 15 minutes and one summary, so a flood cannot roll it (it
keeps 5000 rows). All limiter state is bounded in size and expires; revoking
or rotating a credential clears its entries.

**Viewer devices (read-only).** A named token for a display such as the
desktop companion or the tablet, `vd-<id>.<secret>`. It is accepted only by
`GET /api/v1/office/companion`, which returns character presence and status
words from a fixed list and the number of pending approvals: no task titles,
task ids, briefs, prompts, repositories, workers, costs or memory. Every other
route answers it exactly as it answers an anonymous caller (status, headers and
body); a test tries prompt submission, cancellation, approval and execution
with it and gets the anonymous result with nothing changed. A session cookie is
not accepted on the companion route and it sends no CORS headers. Creation,
first use, failures and revocation are audited. Revocation takes effect on the
next request. Nothing turns a viewer token into anything else.

**Companion credentials (interactive; host side only, for RC4).** Separate
from the viewer token, for a named device that may chat with Ozo, send a
prompt and decide pending approvals on behalf of the operator who created it.

- Token: `mcc1.<host id>.<credential id>.<secret>`. The host id is derived
  from two parts: a random identity in the database (made once by migration
  `0045_companion_credentials.sql`; the work scope in `0046_companion_work.sql`) and a deployment-local key, 32 random
  bytes in `companion-host.key` in the data directory, created at first start
  with mode 0600. The key is never in the database, so never in a database
  backup, and the stored digest is an HMAC keyed with it. A token naming
  another host is refused, and so is a token presented to another Mission
  Control, including one started from a copy of this database (its key, and
  so its host id, differ).
- Revocation list: `companion-revoked`, beside the key and kept out of
  backups the same way, records the keyed digest of every secret that was
  revoked or replaced by a rotation, before the database changes. A database
  restored from before a revocation or rotation still holds the old row, and
  the list refuses it. Each entry is flushed to disk before the database
  changes. The list is created with the key; a key found without its list is
  never paired with a new empty one, so nothing is issued or accepted until
  the list is restored (or the key is removed to start a new identity, after
  which every credential must be issued again). A revocation is never refused:
  if the list cannot be written, the database still records it, the audit
  entry says so, and nothing is issued or accepted until a restart can write
  the list. At every start, revocations the database holds but the list lacks
  are added to it first; if that fails, nothing is accepted.
- Restore: restoring the database onto the same machine keeps credentials
  working, because the key file is still in the data directory. Restoring onto
  a new machine (or after the data directory itself was lost) leaves the
  records listed but unusable: revoke them and issue new ones. Copying the key
  file to another machine would make that machine accept the tokens, so do
  not include it in backups or copies. If the key file exists but is
  unreadable or malformed it is not replaced: companion credentials are
  refused and none can be issued until the owner fixes or removes the file
  (removing it makes a new key, so every credential must be issued again).
- Scope, fixed: `GET /api/v1/companion/session`; `GET /api/v1/companion/approvals`
  (pending approvals with what a decision rests on: the action, the task's
  agent, title, state, attempt and the start of its brief, and a version that
  covers all of it) and `POST /api/v1/companion/approvals/<id>/decide`, which
  must carry that version. In one transaction the decision checks that the
  approval is still pending and unexpired, the task is still active and on the
  same attempt, and the version still matches; otherwise it is refused (409)
  and nothing is recorded. Its effect is otherwise the same as a decision on
  the Agents page. Ozo status, models, listing
  and creating conversations, reading one, `generate` and `cancel` under
  `/api/v1/companion/ozo/`. Not Ozo memory or settings, renaming or deleting,
  the office feed, or any other route: elsewhere it is treated exactly as an
  anonymous caller. Only this credential is accepted on these routes: not a
  session, a viewer token, a collector or a worker.
- Ozo memory: the companion never reads saved memory. A `generate` request
  naming any memory is refused before Ozo sees it (so before duplicate lookup,
  preflight, the provider or any write), and a conversation the companion
  creates always has memory off, whatever the request says.
- It acts as the operator who created it; a decision records
  `<operator> (companion <id>)` as the decider and in the audit log, with the
  operator's address shortened if need be so the device id always fits. If that
  account stops being an operator, the credential stops working. It is
  re-checked on every call a handler makes, so revocation takes effect
  mid-request.
- Expiry is required: 1 to 365 days, 90 by default, chosen at creation. At
  most four are active.
- Only the operator who created a credential can rotate it, because a new
  secret would let whoever holds it act as the creator; any operator can
  revoke one. Rotation issues a new secret, stops the old one at once and
  starts the expiry again. An expired or revoked credential cannot be rotated
  back (create a new one), so the limit of four holds. Creation, first use,
  rotation, revocation and failures are audited.
- The operator manages them on the Agents page under "Companion
  credentials". The client contract is in `docs/COMPANION-API.md`.
- Local storage is the companion's job: it must keep the token encrypted for
  the Windows user (DPAPI, as it does for the viewer token) and never log it.
  The host cannot verify this; it stores only the digest.
- Closing the companion never ends server work: agent tasks and missions run
  on the host and the worker. An Ozo reply being streamed to the companion
  stops if the companion disconnects, as it does for a browser.

A browser can retain cached profile information after sign-out. Use separate
OS/browser profiles and clear site data before sharing or retiring a device.
The dashboard has a single trusted operator role and manual collector rotation.
Keep credentials out of profile records.

## Companion work scope

A companion credential created with the work scope (off by default, set only at
creation and never added later; rotating keeps it, and existing credentials
keep chat and approvals only, by migration `0046_companion_work.sql`) may
propose agent work and start it after an exact approval. Routes and limits are
in `docs/COMPANION-API.md`. The rules:

- Every route is a thin bridge to the existing relay and executions path. There
  is no new executor, queue or provider code, and the workspace's operator,
  assistant-gate, global stop, local-only-chat and agent-setup checks apply
  unchanged. Without the scope, every work route answers 404.
- A typed message never starts work. A proposal stores the exact brief, the
  author and reviewer with their models, the access, the repository, the
  project and a hash of the project context, and shows what each provider
  receives. Approval needs the digest of all of it, expires after 15 minutes
  and is used once: the claim, the credential check, the one-running-execution
  check and the dispatch happen in one `begin immediate` transaction, so a
  double tap, a retry, a second device or a revocation cannot start a second
  execution or slip past the check. A changed context, model or default
  reviewer makes the proposal stale (nothing starts). A tool that is no longer
  available refuses the approval, naming it; no other tool is used in its place.
- Read-only and research access only. Development, creative work, any
  repository, and ChatGPT as author or reviewer are refused. Repository work is
  off because no executor can yet be held to reading and searching only (Codex's
  read-only sandbox still allows shell commands); `GET work/repos` returns an
  empty list with the reason.
- Only a tool the worker is shown to hold to reading may do device work, as
  author, reviewer or next step (`deviceTools` in `companion-work.ts`). Today
  that is Claude Code alone: its read-only and research jobs get only Read, Glob
  and Grep (and web search and fetch for research), with Bash, Edit and Write
  denied by `--disallowedTools` (`claudeToolPolicy`), and the job runs with
  `--restricted --strict-mcp-config --disable-slash-commands --tools <those>`
  (`claudeIsolationArgs`, `executors.ts`). A live test on 10 December 2026 with
  Claude Code 2.1.337 showed that `--allowedTools Read Glob Grep` alone was NOT
  enough: it read a canary outside the job folder by absolute path, through a
  junction, and with Glob and Grep, and `-p` loaded the owner's own MCP servers
  and extra tools. With the flags above, in a read-only and a research run, the
  same prompts read only the job folder, every outside read was refused (including
  the junction, "resolves through a symlink"), the canary never appeared in the
  output, Bash and Write were not available, the tool list was Glob, Grep and Read
  (plus WebFetch and WebSearch for research) with no MCP server, and the refusals
  were listed in `permission_denials`. Residual risk: this holds for that CLI
  version, so a worker with a Claude Code that lacks these flags fails the job
  rather than running it unrestricted; research can still send what it reads from
  its folder to the web by design; and `--restricted` ignores the owner's own
  settings, including their hooks, allow rules and plugins, for these jobs. Codex (its read-only sandbox runs commands and reads
  anywhere), Gemini (the worker may use the older CLI, and the host cannot tell
  which), Grok (nothing keeps it to its folder) and ChatGPT are refused, naming the
  tool and the reason. Research needs a second cleared tool to check it, so with
  one cleared tool only read-only, single-step work is possible. `GET work/tools`
  lists both sets. A single step carries no approval digest to the worker: it is
  built from the stored proposal in the approval transaction, notes on it are
  refused, and there is no later step to change.
- The context is the project's own instructions only: no saved memory and no
  earlier replies from the chat. For a reviewed chain the approval travels with
  the task (the plan-approval mechanism) and the worker recomputes it at every
  step claim, so a web note or any change after approval means the step is not
  sent, and notes on this work are refused. A reviewer's and reviser's prompts
  escape literal data-block tags in the quoted text. At most one running
  execution per credential, counted from the agents host's own chains by root
  task (deleting a chat does not hide one, and now stops it), plus the
  credential's request budget.
- A device sees and cancels only the executions it started, and approves or
  declines only the next steps that follow them. A tool's reply is returned as
  data, never as an instruction; next steps keep the existing untrusted-output
  framing and still need their own approval.
- Revoking a credential cancels what it started that is still running, revokes
  its waiting proposals and declines its waiting next steps, in the same
  transaction as the revocation, all audited with history kept. Repeating the
  revoke and the start-up check finish a withdrawal that was cut short, and the
  worker claim refuses any step of a revoked credential's chain. If a running
  step cannot be stopped, the revoke answers `503 withdrawal_incomplete`
  (`revoked: true`, how many are still running), the marker stays, and the lease
  start, renewal, logs, checkpoint and result, the successor step and the claim
  all refuse that chain; a marker that cannot be read counts as revoked. A next
  step approved on the web from this work is recorded under the same credential.
  The shared next-step approval (web, typed yes and device alike) checks the
  credential, the tool and the running limit before it claims the step, and a
  suggestion is not made for a revoked device's work. A web suggestion replaces
  only a web step; a device's waiting step is replaced only from its own lineage.
  Deleting a chat first stops its running plans and chains, and if one cannot be
  stopped the chat is kept and the delete is an error. A log upload for a revoked
  or unreadable chain stores nothing, does not renew the lease and tells the worker
  to stop.
- Work started from a device on Claude Code is leased only to a worker that
  declares `claude_isolation_v1` (it launches read-only and research Claude jobs
  with the isolation flags). Otherwise the step waits, with the plain reason
  "Update the desktop worker". At claim and when a successor step is created, the
  tool must still be cleared for device work. A reply from device work cannot be
  forwarded or followed up on the web (forward, forward-last and follow-up all
  refuse it); the device's next-step approval is the only way on, which keeps the
  credential, clearance and limits. Device replies are also kept out of ordinary
  web context: they are not gathered into a later web job's project context (with
  chat memory on or off), their sessions are not recorded for the project, and an
  ordinary follow-up never resumes a session that came from device work.
- The lease records what the worker declared at claim. A restricted device Claude
  step is checked again at `jobs/start`: if the leasing worker did not declare
  `claude_isolation_v1` (or the host restarted and the lease no longer knows), the
  start is refused, the lease ends and the step goes back to wait.
- The approval digest (version 3) also binds a fingerprint of the device-work
  policy: which tools are cleared and in which roles, the worker capability
  `claude_isolation_v1`, the restricted Claude tool lists for each profile, and the
  refused launch arguments. It is derived, so a change to any of them changes it
  (`policyVersion`, shown in the proposal with a short fingerprint, is bumped when
  the meaning of those inputs changes). It is recomputed at approve time; a
  difference answers 409 `stale`.
- Token spend is a reserved budget, not a hard ceiling. The proposal says, word for
  word: "This task has a reserved token budget of X. Actual usage may exceed this
  reservation. Execution is limited by the approved turn count (N) and timeout (M
  minutes). Final usage is calculated after completion." N (20) is sent with the job
  as `maxTurns` and the worker uses the smaller of it and its own limit; N and M are
  bound in the digest (version 4). Every step of a delegated chain reserves tokens against the owner's limit for the agent's budget in the
  same transaction that claims it, and is refused if the reservation would pass the
  limit; one step reserves at most 200,000 tokens. Actual use is settled after the
  run and can exceed the reservation (the overrun is recorded and charged as far as
  the limit allows). It is bounded by the approved `--max-turns` and the step
  timeout (30 minutes), and recorded after the run. The cap (null when none is set, which refuses every step) and the per-step
  ceiling are in the digest and shown in the proposal, so changing the cap after
  the owner looked makes the proposal stale.
- Dispatch re-check. The approved policy fingerprint, the Claude isolation
  fingerprint, the token cap, the turn limit and the per-step reservation ceiling
  are stored with the chain (a next step inherits its source's). At claim, inside
  the reservation transaction and before anything is reserved, the host compares
  each with what it enforces now; a difference fails the step with a plain reason
  and the cap is never silently changed. The job's `--max-turns` is the approved
  turn limit read back from the stored approval. A missing, zero or unreadable
  limit fails closed. A device Claude step is given only to a worker whose
  isolation fingerprint matches the approved one; the fingerprint covers the
  launcher policy (the accepted launcher forms and the supported version list) as
  well as the flags, tool lists and refused arguments. Otherwise the step waits for
  an updated worker.
- Claude Code version. A device Claude step (read-only or research) is given only
  to a worker reporting exactly Claude Code 2.1.337, the version the live
  isolation proof ran (`supportedRestrictedClaudeVersions` in
  `workers/desktop/executors.ts`). The version is parsed strictly from the CLI's
  own output; a missing, unreadable or other version waits with "This worker has an
  unsupported Claude Code version." The worker checks the version again before it
  launches.
- Chat history. A message that is a device reply, and the request it answered, are
  both always left out of the history sent to a model, whatever else shares that
  request as its parent. The owner still sees every message. Because the request is
  left out, an ordinary reply to it is then a leading reply, which the existing
  history fitting drops as an earlier message.
- The refusal an owner sees for an uncleared tool is plain English ("Codex can't do
  the work for a device yet, because its read-only mode can still run commands on
  your PC. Ask Claude instead."). The code-level reasons stay in `deviceTools` (the
  `technical` field: `executors.ts` `codexArgs` passes only `--sandbox read-only`;
  Gemini may run through the older CLI and the host cannot tell which; `grokMode`
  refuses only what needs approval) and in this document, never in the message.
  Work can also be typed as "Claude: read the notes", which is read as "Get Claude
  to read the notes" for device work only; the web chat's parser is unchanged.
- Device replies are also never sent to a model by an ordinary chat message: the
  device's reply and the request that started it stay visible to the owner but are
  left out of the history sent to any model adapter, with chat memory on or off.
- Next steps (hops) from device work are off in this version. No next step is
  suggested, listed or approved for work started from a device: the web suggestion
  says "Next steps from device work are not available in this version.", the
  device's hop list is empty and an approval (on the device, on the web or by typed
  yes) is refused with the same words. The code stays, dormant, behind a test-only
  switch.
- Revocation timing. A log upload for a revoked or unreadable chain stores
  nothing, does not renew or extend the lease, and answers `cancel: true`; a
  heartbeat that lists the lease does not extend it either, and nothing more can be
  claimed. The lease itself is not ended by the upload: it ends at the next check,
  result or expiry (an accepted residual risk), and expiry is at most 90 seconds (the lease length) after its
  last renewal, so the worst case is 90 seconds from the last renewal before the
  revoke.
- A read-only or research Claude job is built in one fixed, reviewed form (the
  isolation flags in `claudeIsolationArgs`). Exactly one launcher is accepted: the
  absolute configured path of the native executable that the globally installed
  `@anthropic-ai/claude-code` package names in `bin.claude`, with no prefix arguments
  and no shell. The worker asks `npm root -g` once at startup. The package's real
  folder must lie inside that root; its `package.json` must be named
  `@anthropic-ai/claude-code` at a supported version (exactly 2.1.337 today);
  `bin.claude` must be a non-empty relative path whose real location is a file
  inside the package; and the configured command's real location must be exactly
  that file. Links or junctions that leave the package, `claude` found through
  PATH, `.cmd` and `.ps1` shims, node with a script, and any other file with a
  matching name are never run, not even to ask for a version (Claude Code is then
  reported as not available). The validated canonical path is used for everything
  after that. Just before every launch, resumed launches included, and after
  Mission Control has agreed, the package is checked again and that executable is
  asked for its version afresh: it must exit 0 and print exactly
  `2.1.337 (Claude Code)`. Nothing read earlier authorises a launch. Any failure
  refuses the launch with a "Security: refusing to launch" log line. The launcher
  rules, the supported version list and the fresh-probe rule are part of the
  isolation fingerprint. The earlier list of widening flags (`--add-dir`, `--mcp-config`,
  `--settings`, `--tools`, `--permission-mode`, the session-selection flags and the
  bypass flags) is kept as a second check. Session selection stays with the worker.
- Accepted residual risks: the worker's `command` itself is owner-configured and
  trusted (it must be the package's own native executable, but a modified
  install cannot be told apart from a genuine one); the hop digest (when hops are switched on) binds the tool, the brief,
  the profile and the hop number but not the agent, model, limits or executor
  policy; and the effective model a worker applies when the tool's own default is
  used is set on the desktop (the proposal says so) and is not bound.
- The refused-call log line names only the tool and its target (capped), never
  content; a live run on 10 December 2026 found the canary in no output, log line
  or security event. Every start and decision is recorded as
  `<operator> (companion <credential id>)`.

## Delegated work: cancelling and stopping

Agent work runs on the desktop worker, which pulls jobs from Mission Control. A cancel, the global stop or a pause is
recorded on the host at once. The worker learns of it in one of these ways:

- **Before launch.** Immediately before it spawns a tool (after the checkout and any other preparation), the worker
  asks `jobs/start`. The host checks, in one transaction, the worker's credential, the attempt, the cancel, the stop,
  a pause, the parent plan and the lease. If any of these refuses, the job is not launched. If the host allows it, it
  grants a lease and says for how long. The worker counts that time from when it **sent** the question, minus a
  5-second margin. It checks again after the answer arrives, and the process launcher refuses to spawn once that time
  has passed or the job has been stopped.
- **Just after launch.** As soon as the tool is running, the worker asks `jobs/start` again. If the host now refuses,
  the whole process tree is killed.
- **While it runs.** Heartbeats every 15 seconds name the jobs to cancel and the leases that are lost. The process tree
  is killed for either.
- **Afterwards.** The host accepts no checkpoint or result for an attempt that was cancelled, stopped, superseded or
  never allowed to start. Its log lines are kept as a record, and the answer tells the worker to stop. A late result
  cannot mark a task done or move a review on.

What remains: a stop committed while the host's "yes" to the first `jobs/start` is still on its way can let the tool
start. It is then killed within one round trip (the check just after launch), or by the next heartbeat if that request
fails: at most one round trip plus the 15-second heartbeat interval. Nothing it produces is accepted. A tool that acts
in that window (for example a develop job editing its own worktree) can leave changes in that worktree; they are never
published or merged.

The host gives jobs only to workers that report the `start_check` capability, so an older worker gets nothing. The
desktop worker must be upgraded together with the host (see [DESKTOP-WORKER.md](DESKTOP-WORKER.md)).

Each worker has separate request allowances for logs and results, for heartbeats and for start checks. A refused
request names the worker's cancelled or stopped jobs, under a further allowance that no other traffic uses, so neither
a tool that writes a great deal of output nor a worker that sends too many heartbeats or start checks can hold back a
cancel. If the check just after launch cannot be confirmed within one heartbeat
interval (the host is busy or failing), the worker stops the tool.

## Approved plans run as approved

When the owner approves a plan, each part records its agent, project and a digest of everything it will send: the
author's, reviewer's and reviser's texts, the tools and models chosen for both, the repository, the base branch and the
access. Dispatch recomputes the digest and refuses a part whose destination or text changed. When a worker claims a
step, the host rebuilds the exact prompt that step will send (for a review or revision step, from the review chain's
stored brief and the earlier output) and refuses it if the digest or the step's own title, text, tool or access differ. A note
added to an approved part is refused: the owner stops the plan and proposes it again with the change. Approvals made
before this check was widened (digest version 1) are refused at dispatch and at claim after the upgrade; such a plan has to be
proposed and approved again.

## Backup

Download a snapshot from Settings as an operator or use the maintenance
command for a consistent SQLite backup even with WAL writes pending.

```sh
docker compose -f deploy/docker-compose.yml exec -T mission-control \
  node /app/mc-maintenance.mjs backup
```

Copy the resulting file to encrypted off-host storage before removing older
local copies. Use a restrictive umask for exports. Backups contain the shared
profile, audit history, password hashes, and token hashes. Treat those files as
sensitive. A SQLite snapshot covers the application only. Back up the Lenovo
SSD and workstation separately.

## Restore

For routine recovery, use Settings → Restore file with a trusted snapshot
and type `RESTORE`. The application checks SQLite integrity and schema, saves a
private rolling `pre-restore.sqlite` snapshot, then imports the profile and
telemetry for presently enrolled collectors in a transaction. Current account,
collector and audit records remain in place. It invalidates all sessions.
Use the browser route for snapshots up to 32 MB. After signing in again, check
the profile, collector status and Settings.

For full disaster recovery after volume loss, work on an isolated copy first.
Stop the service, preserve the failed volume and its WAL/SHM as one unit, and
verify the trusted off-host snapshot's integrity and permissions. Restore into
a fresh dedicated volume with no existing WAL or SHM. Set ownership to UID
1000 and database mode 0600. Before bringing that volume online, invalidate
restored sessions and revoke restored collector credentials with an offline
SQLite transaction, then re-enrol devices. Verify which accounts the restored
file contains and review any passwords changed since the snapshot. Confirm
health and sign-in on loopback before reopening private access. Rehearse this
procedure with a spare volume during commissioning.

## Viewer devices and the desktop companion feed

A viewer device is a named, revocable, read-only token (`vd-<16 hex>.<secret>`, migration 0031, shown once, only a salted
hash stored). It is accepted on exactly one route, `GET /api/v1/office/companion`, and nowhere else: a session cookie is
not accepted there, nothing opens CORS, and on every other route the token gets what an anonymous caller gets (probed
against every route in `route-probes.testkit.ts`). It cannot submit a prompt, cancel, approve or execute anything. Failed
attempts are throttled per bucket and audited with a cap, and never lock out a valid token. Create, list and revoke are
operator-only, preview sessions are refused, and each needs the request header and proof of the same origin.

What the feed contains: for each character presence, state, place and counts as fixed words; `approvalsPending`; `sys`
(open incident count, a closed severity word, one flag); and `work`, the click panel's real tasks: the task's title and
project and the desktop worker's own last log lines, for unfinished tasks only. That `work` text is the one place free text
leaves the host for a viewer token, so it is cleaned (control, direction-override and zero-width characters removed) and
capped (title 100, project 40, newest line 200, recent output 600 characters, six lines, two tasks per character, sixteen in
total), and the companion treats it as untrusted again. It can include whatever a worker printed, so a viewer token should
be treated as a read-only view of the owner's current work, and revoked if the PC is lost. No briefs, prompts, repositories,
memory, costs, worker names or personal data are included. The interactive companion credential (chat and approvals) is not
part of this release.
