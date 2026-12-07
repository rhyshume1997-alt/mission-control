# Security and recovery

Mission Control is designed for a private tailnet and one trusted household
profile. Operators administer the profile, viewer accounts, collectors, and
backups. Viewers can read the shared profile and fleet. A collector token can
write readings and heartbeats for its enrolled device. Revocation blocks future
writes. Rotate a leaked token by revoking it and enrolling a replacement.
There is no command channel.

Sessions expire after 12 hours by default. The cookie is HttpOnly, SameSite=Lax,
and Secure in the configured HTTPS deployment. Session and collector tokens
are random and only their SHA-256 hashes are stored. Passwords are scrypt
hashes. Cookie mutations require a custom request header and reject a foreign
browser Origin. Production denies preview sessions, including previously
issued preview cookies when the preview flag is off. Login limits are
process-wide and per account, apply to valid attempts as well as failures,
and reset after a 15-minute window or restart. Keep application access private
because an allowed peer can exhaust the shared rate limit.

A browser can retain cached profile information after sign-out. Use separate
OS/browser profiles and clear site data before sharing or retiring a device.
The dashboard has a single trusted operator role and manual collector rotation.
Keep credentials out of profile records.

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
