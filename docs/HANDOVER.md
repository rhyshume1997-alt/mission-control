# Technical handover

## Deployment readiness

**SAFE WITH CONDITIONS** for a private, single-replica Lenovo deployment.
Commissioning requires tailnet access checks, verification on the real
collectors and mobile browsers, and an encrypted off-host recovery rehearsal.
See [installation](INSTALL.md) and [security and recovery](SECURITY.md).

Audited baseline: `424c903aaa2b754131d391d5785174454d085606`. The React layout,
navigation, desktop and tablet views, styling, demonstration data, and
control restrictions are preserved. The settings backup copy reflects the
new restore behavior.

## Changes and verification

| Area | Audit result |
| --- | --- |
| Architecture | Single TanStack/Nitro Node process and one SQLite WAL database. The production build has no migration side effect. The former broker, Postgres/PGLite runtime and Vercel target were removed. Legacy unit fixtures still run. |
| Migrations | `src/lib/mission/host/db.ts` owns the ordered migration list and applies it in a write transaction. The recorded `0001_init.sql` identifier stays compatible with existing databases. Unknown versions are refused. |
| Authentication | SQLite operator and viewer roles. A new production database requires a bootstrap password. Production refuses preview login and previously issued preview sessions. Cookies use HttpOnly, SameSite=Lax and Secure when the HTTPS origin is configured. |
| CSRF and rate limits | Browser mutations require `X-MC-Request: 1` and check the Origin when supplied. Only bearer-only telemetry and heartbeat routes bypass the browser check. Login allows eight attempts per account and 60 globally per 15-minute process window. Forwarded IP headers play no role. |
| Collector authorization | One random, hashed bearer credential per device. The API checks revocation immediately before telemetry writes. Requests can update telemetry and heartbeat only. Non-loopback collector transport requires HTTPS and rejects redirects. |
| Telemetry | At most 200 samples per collector and 24 points in fleet history. New writes accept up to 8 KB of normalized data per sample, at least two seconds apart. The registry is capped at 16 entries, including revoked entries. Additional capacity requires a deliberate retention change. |
| Growth | Fixed-size churn kept 200 samples after 501 accepted writes and stayed below 100 SQLite pages in the test. The live audit log is capped at 5,001 entries and sessions at 20 per account. SQLite reuses freed pages. File high-water size, local/off-host backups, WAL, container logs, and old installations still warrant disk monitoring. |
| Disconnection | A collector disconnects after three configured intervals, with a 15-second minimum. Its last reading remains visible and becomes stale at ten minutes. Collector timestamps in the future are bounded at server receipt. |
| Backup and restore | The SQLite backup API snapshots the WAL-backed database. Routine restore checks the input and imports profile plus telemetry for known collectors transactionally. Live account, audit, and revocation history stay in place. Restores sign out all sessions. The latest pre-restore snapshot is retained with mode 0600. |
| Docker | The image runs as UID 1000. Compose uses a read-only root filesystem, dropped capabilities, no-new-privileges, bounded logs, 768 MiB memory, 1.5 CPU and 128 PID limits. The named volume holds application data. The only published port is IPv4 loopback. |
| Private access | Tailscale Serve configuration and tailnet grants are documented. The service has no cloud deployment or public ingress configuration. |

## API

| Endpoint | Requirement |
| --- | --- |
| GET `/api/v1/health` | Readiness and preview status |
| POST `/api/v1/auth/login`, `/auth/logout` | Browser mutation checks |
| POST `/api/v1/auth/preview` | Browser mutation checks and development-only configuration |
| GET `/api/v1/auth/session`, `/state`, `/fleet` | Session status and authorized data reads |
| PUT `/api/v1/state` | Operator with a current revision |
| POST `/api/v1/collectors`, `/collectors/revoke` | Operator |
| POST `/api/v1/telemetry`, `/heartbeat` | Device bearer credential |
| GET `/api/v1/admin/backup` | Operator |
| POST `/api/v1/admin/restore` | Operator and `X-MC-Confirm: RESTORE` |
| POST `/api/v1/admin/viewers` | Operator |

All abbreviated paths in each row share the `/api/v1` prefix.

## Test evidence

| Check | Baseline | Remediated |
| --- | --- | --- |
| Template | 187 scripts passed, 10 failed. Six shared the checkout's OG identity and four depended on missing Grok docs. | 256 passed, 0 failed, including the TypeScript template tests. The original assertions remain. |
| TypeScript suites | 77 passed when run separately | 23 Mission Control tests passed, 0 failed. Template TypeScript tests are counted above. |
| Python | 3 passed when run separately | 8 passed, 0 failed. Parsers plus simulated collector entry points and real loopback HTTP. |
| npm audit | 12 findings, 2 low, 8 moderate, 1 high, 1 critical | 0 reported findings. Patched Zod, seroval, minimatch and the TypeScript ESLint dependency chain. Removed unused Better Auth and its adapters after tracing the runtime and test imports. |

Node 22.23.5 type checking, production build and HTTP smoke passed. Lint
passed with two existing React Fast Refresh warnings. Chromium rendered the
dev and production dashboard at 1280×800 and 390×844 without page overflow or
console errors on the final runs. The smoke comparison flagged just the
desktop status text because dev used the preview session and production
started signed out. A separate production browser run verified sign-in and
sign-out in Settings and renders at 3840×2160, tablet 1920×1200, and 390×844.
That run made no external requests. The mobile Fleet table remains
horizontally scrollable inside its panel.

The collector simulations replace PowerShell, NVIDIA, procfs, sysfs and Docker
sensor sources. They exercise JSON construction, credential handling, missing
sensors, temporary server errors and redirect refusal over loopback. These
results cannot establish actual NVIDIA, Windows task, thermal, or device
compatibility.

## Ownership and limits

- `src/lib/mission/model.ts` contains the in-app capability register.
- `src/lib/mission/host/` owns API authorization, SQLite and retention.
- `deploy/` contains Compose and equipment installation scripts.
- `.github/workflows/validate.yml` reports suites, typecheck, audit and build independently.
- Keep one app replica. Login state is in memory and the supported write path
  assumes one app process. An allowed peer can exhaust the shared login limit.
- The browser cache retains previously synced profile data. Clear site data
  before handing a device to someone else.
- Production uses community-maintained Node/Nitro dependencies and requires
  periodic patching. Keep the image and OS current.
- The collectors are telemetry-only. Wake-on-LAN, full host backup, local AI
  endpoints, automations, and business-account integrations remain outstanding.
