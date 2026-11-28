# Architecture

A single TanStack Start and Nitro Node process serves React and `/api/v1`.
SQLite in WAL mode stores the shared profile, accounts, sessions, collector
registry, readings, and audit log. The host applies its own transactional,
versioned migrations. The production build targets Node and performs no
database writes. Retained template tests exercise dormant Grok helpers without
starting Postgres, PGLite, or broker routes.

Browsers keep a Zustand cache and reconcile their shared document against a
SQLite revision. Telemetry is read from SQLite. A missing sensor stays null.
A device disconnects after three configured intervals, with a 15-second
minimum, and its last sample becomes stale after ten minutes.

Collectors run on the machines they measure. Tailscale Serve forwards private
HTTPS to a loopback Docker port. The container runs as UID 1000 with a read-only
root filesystem and a writable data volume. The Ubuntu collector has a separate
systemd account and reports Docker telemetry as unavailable without permissions.

See [technical handover](HANDOVER.md) for deployment limits and verification.
