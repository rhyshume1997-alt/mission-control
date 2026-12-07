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
  `0033_companion_credentials.sql`) and a deployment-local key, 32 random
  bytes in `companion-host.key` in the data directory, created at first start
  with mode 0600. The key is never in the database, so never in a database
  backup, and the stored digest is an HMAC keyed with it. A token naming
  another host is refused, and so is a token presented to another Mission
  Control, including one started from a copy of this database (its key, and
  so its host id, differ).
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
