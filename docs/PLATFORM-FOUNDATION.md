# v0.2 platform foundation

Draft implementation based on v0.1.0 at
`6f86fafa81146c2a96e5dd437fdb86edbbf7b1cc`. The architecture proposal lives in
planning PR #2 at `210610d3e40dec795651d933bc1f63263a5491a2`. This branch
adds no files under `planning/` and can be reviewed independently.

## Decisions and limits

- One Nitro process, one SQLite database, one household workspace (`home`),
  and the current operator and viewer roles. The server selects the workspace.
  A caller-supplied different workspace is rejected. Relational tenancy,
  membership and business-workspace access need a separate review.
- The module registry covers all 20 requested modules. Overview and Settings
  are fixed entry points so a flag cannot remove recovery or sign-in. Existing
  modules retain their stable defaults. Future modules start disabled. A flag
  can mark a future module enabled, but a module with no implementation reports
  unsupported and never creates a navigation link. Viewer access to new
  modules defaults to deny. Notification viewer access is a role-level grant
  in the household workspace. Approval operations are operator-only.
- The navigation groups are Today, Intelligence, Infrastructure, Home, Work,
  and System. Legacy URLs, tablet route, Demo and Actual, account and backup
  controls, and theme tokens are retained. The Fleet flag stops browser fleet
  fetches on receipt of the new session manifest, refuses new telemetry and
  collector registration, and allows revocation even while disabled. Existing
  collectors are independent processes and may continue attempting requests
  until stopped on their hosts. Core session and profile sync stay active.
- The adapter registry describes proposed external integrations as disabled
  and unconfigured with no callable operations or credentials. Built-in
  Windows and Ubuntu collectors retain their dedicated bearer protocol.
  Development fixtures are individually disabled by default, run only by explicit request and expose a typed
  measurement operation with an operator permission, timeout, bounded
  concurrency, separate timestamps and sanitised error codes. One hung
  operation remains quarantined until it settles, preventing retry fan-out.
  Cooperative cancellation cannot interrupt synchronous code or a foreign
  process. Such adapters require process isolation before admission.
- The new event stream records platform changes and trusted in-process
  producers. It validates the envelope, payload schema, dedup key and
  workspace. Existing audit events and collector telemetry keep their
  existing storage. Event-driven notifications can be written atomically
  with a related event. They deduplicate by workspace, source and subject,
  preserve each user's inbox state, and count repeat observations with
  distinct producer keys. Notification read, acknowledgement and dismissal
  are forward-only. No OS push, snooze scheduler, or customer integration.
- Approvals bind canonical JSON covering the workspace, action, target,
  parameters, requester, expiry and permission. A scoped creation key
  makes retries idempotent. Decision compares the submitted digest to the
  stored action and changes a pending row once in SQLite. Approval records
  a simulated outcome. No tool registry, job runner or command is invoked.
  Production configuration disables all fixture operations and excludes
  fixture content, even if a test database is accidentally copied.
- The planning proposal to restrict a collector by HTTP path with tailnet
  grants alone is insufficient. Tailnet grants work at the network transport
  layer. Current HTTP authorization uses the existing collector token and
  separate session permissions. No new network listener or ingress path.

## Storage budget

| Series | Age | Row ceiling |
| --- | --- | --- |
| Platform events | 30 days | 4,000 |
| Notifications | 400 days | 750 |
| Inbox markers | Parent notification lifetime | 5,000 |
| Approval records | 400 days | 500 |
| Approval request validity | At most 15 minutes | Included above |

Writes to optional stores refuse at their caps. SQLite pages are reused after
pruning. A retained event suppresses a repeated producer key for its retention
window. Requests are bounded to 4 KiB, event payloads to 1 KiB, and list pages
to 50 rows. Maintenance runs at startup and at most hourly on platform writes,
with expired rows hidden on reads. There is no background retention timer.

Resources in Settings reports SQLite, WAL, SHM, the rolling pre-restore
snapshot, notification text bytes and counts, process RSS and JS heap. The
reported files trigger a warning at 256 MB and optional ingest refusal at
1 GB. Other backup copies and host disk usage require separate measurement.
The report is a point-in-time process sample. The existing Compose limits
remain 768 MiB, 1.5 CPU and 128 PIDs.

## API threat model

All routes below are relative to `/api/v1/platform/`. Responses are non-cacheable.
Mutations use the existing same-origin browser checks and revalidate the session
after upload. Collector bearer credentials confer no access. Inputs use fixed
schemas, parameterised SQL and bounded queries. IDs and query parameters never
become paths, URLs, commands or credential references.

| Endpoint | Authority and abuse control |
| --- | --- |
| GET `modules` and session manifest | The caller sees their module access. Anonymous sessions get only permitted legacy navigation. |
| PUT `modules/:id` | Operator only. Known IDs and strictly typed settings. Fixed entry points cannot be locked out. Audit records the change. |
| GET `integrations` | Operator only. Status and capability metadata. Real entries have no operations. |
| PUT `integrations/:id` | Operator and development simulation. Enables or disables a known fixture only. Disable cancels in-flight work. A real adapter cannot be enabled. |
| POST `integrations/:id/measure` | Operator, explicit development simulation and enabled owning module. Fixed fixture IDs only. No caller-provided URL or token. Timeout and one unresolved operation per adapter. |
| GET `notifications` | Enabled module, authenticated authorised role, household scope. Filter and page bounds. Simulation requires explicit inclusion in a fixture environment. |
| PUT `notifications/:id` | Same grant, updates only the signed-in account's inbox state for a visible record. |
| POST `notifications/fixture` | Operator, enabled Notifications, fixture environment. Curated content, UUID, severity, deduplication and storage caps. |
| GET/POST `approvals`, POST `approvals/:id` | Operator and enabled Approvals. Writes additionally require fixture environment. Action/target allow-list, request identity, digest, expiry, atomic terminal transition. |
| GET `resources` | Operator only. Fixed file and process counters. No file reads based on a request parameter. |

Residual risks include single-process login limits, trusted local DB access,
browser retention of the v0.1.0 profile, and a limited shared household role
model. The application remains for private access only.

## Migration and rollback

1. Keep a verified encrypted v0.1.0 SQLite snapshot off the live volume before
   starting v0.2. The application host applies additive `0002_platform.sql` on
   first database open. The build performs no migration.
2. For feature rollback within v0.2, disable the module flag. For a full binary
   rollback, stop v0.2, preserve its volume with WAL/SHM, and start v0.1.0
   against a fresh volume populated from the pre-upgrade v0.1.0 snapshot.
   Before reopening access, clear restored sessions, revoke restored collector
   credentials and verify which operator credentials and viewer accounts the
   older snapshot would reinstate. Follow the offline procedure in
   [Security and recovery](SECURITY.md). v0.1.0 rejects unknown migration versions. Avoid deleting migration
   markers or opening the upgraded file with the older binary.
3. Routine restore accepts reviewed v0.1 or v0.2 snapshots for profile and
   telemetry. Auth, collector revocations, audit history, module grants,
   approval decisions, and platform data remain live. All sessions end.
   Full disaster recovery uses the documented offline procedure. Clear
   restored sessions and revoke restored collector credentials before
   reopening access. When recovering an older v0.2 snapshot, clear any
   pending simulation approvals and review restored grants during isolation.
4. Keep the v0.1.0 release untouched. No change here commissions physical
   equipment or enables an external service.

## Verification

Use Node 22.23.5 and run `npm test`, `npm run typecheck`,
`npm audit --audit-level=low`, and `npm run build`. The production startup
check is `node scripts/smoke-production.mjs`. Install a Playwright test
browser with `npx playwright install chromium`, then run
`node scripts/smoke-platform-browser.mjs`. That test starts a temporary
loopback-only dev server using an isolated database, blocks external browser
requests, and uses simulated inputs only.

For manual fixture review, start only on loopback with an isolated data directory:

```sh
MC_DATA_DIR="$(mktemp -d)" MC_PREVIEW_SESSION=1 MC_PLATFORM_SIMULATION=1 \
  VITE_GROK_EXTENSIONS=0 npm run dev -- --host 127.0.0.1
```

In Settings, enable Notifications and Approvals. Use Demo mode to see fixture
buttons on those pages and in the integration register. Enable an individual
fixture there before running it. Switch to Actual to
hide simulation records. Treat this database as disposable.

## Ozo

Ozo is Mission Control’s personal assistant. The operator can rename it under
**Settings → Modules → Assistant display name**. Saving a blank field
restores Ozo. The navigation and assistant heading use the configured name.
The platform name and the broken-ring icon stay consistent.

Enable the Ozo module to show its navigation entry and offline landing page.
Development users can preview listening, thinking, responding, and approved
execution in Demo mode with fixture simulation enabled. The preview uses no
microphone, model, or command execution. Reduced-motion settings keep the
icon still and retain text status. Future implementations must derive motion
from real activity and use the execution state only after permission and
approval checks succeed.


The assistant page uses the supplied approved Ozo character reference as its
static portrait. The navigation retains the broken-ring mark. Future state
illustrations and optional motion assets belong in the bundled character
registry in `ozo.tsx`. Supply an approved still for each motion and keep
sources local. A missing state uses the approved reference, a failed image
leaves the activity mark and status visible, and reduced motion selects the
still. Asset selection is presentation state and does not call platform APIs
or authorize any action.
