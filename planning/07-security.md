# Security and permissions

v0.1.0 is the floor. New modules do not weaken session cookies, CSRF, login limits, hashed collector tokens, loopback publishing, or the restore rules in `docs/SECURITY.md`.

## Roles

Keep operator and viewer. Add grants later, per module and per workspace, default deny. A viewer can read the modules you list. A viewer cannot approve, restore, enrol a collector, or see a raw token.

Workspace grants stop the RDH Coaching document index from being retrieved in a Tolra chat. Homelab tokens are not valid for a customer API, and the reverse is also true.

## Secrets

- Operator password stays in a root-only file, as v0.1.0 already requires.
- Integration tokens live in files outside the image and outside git, mode 0600, one file per integration.
- The database stores a hash or a reference, not the Tailscale, Home Assistant, or cloud API secret, unless a later design proves a sealed column and a tested rotation story. Default is: not in SQLite.
- Rotation and revocation are operator actions and write an audit row.
- Backups that contain hashes are still confidential. Off-host copies are encrypted. Keys are not stored only on the machine being backed up.

## Assistant boundary

The model sees the current conversation, the selected knowledge chunks, and tool results. Tool results are data. They cannot change the system policy. Documents and web pages are untrusted. The tool runner is deterministic code: it checks the user, the grant, the privacy class, and the approval hash before any side effect. Read tools come first. Write tools do not exist until the approval queue does.

No model process gets the Docker socket, SSH, `sudo`, or `mission.sqlite`.

## Network

Tailscale Serve to loopback remains the access path. Granular tailnet grants should allow your phone, tablet, and desktop to the dashboard, and collectors only to the telemetry routes they need. Exit node is a separate, explicit change. Funnel is out of scope permanently unless a future decision reopens it.

Integrations call a fixed allow-list of hosts. They are not a general proxy.

## Files

Uploads for knowledge are size-capped, type-checked, and stored outside the web root. The index runs in a worker that cannot approve its own actions. Deleting a document deletes chunks.

## Audit

Keep the existing audit table and cap. New events use the shared envelope in [08-data-and-events.md](08-data-and-events.md). Security events include login failure, restore, token issue, token revoke, module flag change, and approval decision. Tokens and passwords are not written in the detail column. That rule already exists. Keep it.
