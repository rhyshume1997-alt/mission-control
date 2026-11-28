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

## Backup

Download a snapshot from Settings as an operator or use the maintenance
command for a consistent SQLite backup even with WAL writes pending.

```sh
docker compose -f deploy/docker-compose.yml exec -T mission-control \
  node scripts/mc-maintenance.mjs backup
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
