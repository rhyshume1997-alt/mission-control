# v0.9 Resilience, Security and Recovery: binding specification

Source: the owner's master directive. No actual firewall, router, Tailscale, operating system or storage configuration is changed. Designs and gated plans only.

## Build
1. **Backups.** Snapshot creation with an optional passphrase (AES-256-GCM, scrypt-derived key, passphrase never stored or logged), a bounded inventory (count and bytes), SHA-256 integrity verification, deep verification (SQLite integrity check, migration compatibility) and **restore rehearsals** into a throwaway directory that never touch the live database. Backup planning reports age, unverified, unrehearsed and unencrypted risks and the retention it would apply.
2. **Storage and resource exhaustion.** Free-space monitoring of the data directory with warning and critical thresholds; backup creation refused when space is insufficient; database maintenance (integrity check, checkpoint, optimise, vacuum with typed confirmation).
3. **Configuration validation.** A deterministic check of the effective configuration (preview and simulation in production, weak or missing bootstrap secret, non-HTTPS origin, enabled live flags) shown as findings.
4. **Incident management and security events.** Incidents with severity and an event timeline (open, acknowledged, resolved, reopened) and a read-only view of security-relevant audit events.
5. **Secret rotation procedures** with manual rotation records and due and overdue status. Mission Control never creates or rotates a credential.
6. **Dependency monitoring.** Inventory of declared dependencies with findings for unpinned, git or wildcard specifiers; the audit job in CI remains the vulnerability check.
7. **Endpoint and adapter review.** An executable permission matrix covering every API route (anonymous, viewer, collector, operator, missing CSRF header) plus a written review of every execution adapter for privilege escalation, command injection, SSRF, path traversal and data leakage (`docs/SECURITY-REVIEW-V0.9.md`).
8. **Designs.** Tailscale-based private access (no public exposure), Wake on LAN behind an explicit approval gate (plan only, no packet is sent), NAS and external storage integration, disaster recovery. `docs/RECOVERY-V0.9.md`.
9. **Failure tests.** Interrupted upgrades, corrupted backups, expired sessions, revoked collectors, failed backups, process crashes (restart recovery), unavailable dependencies.

## Acceptance
Migration 0010 additive; nothing outward-facing is enabled; backups never contain the passphrase; a corrupt or tampered backup is detected by verification; a rehearsal never modifies the live database; every operator action is audited; viewers, collectors and anonymous callers cannot reach any new endpoint.
