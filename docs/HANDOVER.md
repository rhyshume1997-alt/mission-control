# Technical handover

Mission Control is a private homelab dashboard. This document is for continued
work in Claude Code, Codex, or any other editor. It separates what was built
and tested from what is only simulated or still outstanding.

## Architecture

One Node process serves the TanStack Start UI and the `/api/v1` JSON API.
State lives in a single SQLite file. There is no Postgres, Redis, or message
bus. That is deliberate: the Lenovo IdeaPad 3 has 8GB of RAM, and a second
database would spend memory the host does not have.

Browsers keep a Zustand copy so the tablet still shows the last profile if the
server is unreachable. When a session exists, that copy syncs to one shared
`app_state` row. Desktop, tablet, and phone therefore see the same layout and
records. Telemetry is not stored in the browser as a source of truth. It is
fetched from SQLite and labelled collector, stale, or unavailable.

Collectors run on the machine they measure. They are not started by the
dashboard and they are not containers in Compose. An Ubuntu collector inside a
container would report the container's `/proc`, not the Lenovo's. Install it
as a systemd unit on the host. The dashboard container does not receive
`/var/run/docker.sock`.

Authentication is an application session, not the Grok Google/X broker. The
broker would require an external account and Postgres. Both were refused.
Passwords are scrypt hashes. Session tokens are random and only their SHA-256
is stored. The cookie is `mc_session`, HttpOnly, SameSite=Lax. Mutations that
rely on the cookie require the header `X-MC-Request: 1`, which a cross-site
form cannot set. Collector calls use `Authorization: Bearer` and do not use
the cookie.

`MC_PREVIEW_SESSION=1` exists only so the sandbox UI can open a local session.
Docker Compose sets it to `0` and the container entrypoint exits if it is `1`.

## Repository structure

```text
src/components/mission/     existing interface, plus session, collector, and tablet controls
src/lib/mission/model.ts    capability register, demonstration samples, layout rules
src/lib/mission/store.ts    browser cache
src/lib/mission/snapshot.ts sanitises the synced document
src/lib/mission/sync-client.ts
src/lib/mission/host/       SQLite, sessions, telemetry, HTTP router
src/routes/api/v1/$.ts      mounts the router
collectors/                 windows_collector.py, ubuntu_collector.py, parsers.py
deploy/                     Dockerfile, compose, entrypoint
docs/                       this handover and the operator guides
scripts/mc-maintenance.mjs  offline SQLite backup
```

Do not edit `src/lib/auth/*`. That tree is the unused Grok broker. Sign-in for
this app is `src/lib/mission/host/`.

Do not add SQL files under `migrations/`. Those files are applied to Postgres
or PGLite by the template. Mission Control migrations are the SQL strings in
`src/lib/mission/host/db.ts`, recorded in `schema_migrations`.

## API

| Method | Path | Auth |
| --- | --- | --- |
| GET | `/api/v1/health` | public |
| POST | `/api/v1/auth/login` | cookie CSRF header |
| POST | `/api/v1/auth/logout` | session |
| POST | `/api/v1/auth/preview` | only if `MC_PREVIEW_SESSION=1` |
| GET | `/api/v1/auth/session` | session |
| GET | `/api/v1/state` | session |
| PUT | `/api/v1/state` | operator |
| GET | `/api/v1/fleet` | session |
| POST | `/api/v1/collectors` | operator, returns the token once |
| POST | `/api/v1/collectors/revoke` | operator |
| POST | `/api/v1/telemetry` | bearer token |
| POST | `/api/v1/heartbeat` | bearer token |
| GET | `/api/v1/admin/backup` | operator |
| POST | `/api/v1/admin/restore` | operator and `X-MC-Confirm: RESTORE` |
| POST | `/api/v1/admin/viewers` | operator |

Out-of-range telemetry fields are dropped to null and named in `errors`. They
are not clamped into a fake reading. `gpu: null` and `docker: null` mean "not
read". An empty docker list means the CLI answered and no containers were
running.

A collector is `online` when its last heartbeat is inside three intervals
(minimum 15 seconds). Older than that is `disconnected`. The last payload is
kept. It becomes `stale` after ten minutes. Disconnected devices are not
deleted and their last numbers are not replaced with demonstration data.

## Environment

| Variable | Role |
| --- | --- |
| `MC_DATA_DIR` | directory for `mission.sqlite`. Default `./data` |
| `MC_OPERATOR_EMAIL` | bootstrap email. Default `operator@localhost` |
| `MC_OPERATOR_PASSWORD` | required on the Lenovo. Creates the operator if missing |
| `MC_SESSION_HOURS` | 1 to 168, default 12 |
| `MC_PREVIEW_SESSION` | `1` only in the sandbox |
| `NITRO_PRESET` | `node-server` for Docker. Unset keeps the Vercel build used by the template |
| `MC_COLLECTOR_CONFIG` | path to `collector.json` on the agent host |

No `.env` file is committed. Placeholder names live in `.env.example`.
Export the password in the shell, or in a root-only systemd EnvironmentFile
that stays gitignored.

## Dependencies

Runtime already in `package.json`: React 19, TanStack Start, Tailwind 4,
Zod, Zustand, `node:sqlite` from Node 22. No new npm packages were added.
Python collectors use the standard library only. `psutil` is not required.
`nvidia-smi` is used when it is on `PATH`.

## Install

Development, sandbox-style session:

```sh
npm install
export MC_PREVIEW_SESSION=1
export MC_DATA_DIR="$PWD/data"
npm run dev
```

Lenovo with Docker, 768MB cap, loopback port:

```sh
export MC_OPERATOR_PASSWORD='choose-a-long-password'
docker compose -f deploy/docker-compose.yml up -d --build
```

Lenovo without Docker, after `npm run build` with `NITRO_PRESET=node-server`:

```sh
export MC_OPERATOR_PASSWORD='choose-a-long-password'
export MC_PREVIEW_SESSION=0
export MC_DATA_DIR=/var/lib/mission-control
export HOST=0.0.0.0
export PORT=8080
node .output/server/index.mjs
```

Run that as a dedicated user, not root. Bind the firewall to the Tailscale
interface when it exists. Do not publish port 8080 on the router.

Windows collector, after issuing a token in Fleet:

```sh
copy collectors\collector.json.example collector.json
python collectors\windows_collector.py --once
```

Ubuntu collector, on the host, not in the dashboard container:

```sh
cp collectors/collector.json.example /etc/mission-control/collector.json
chmod 600 /etc/mission-control/collector.json
MC_COLLECTOR_CONFIG=/etc/mission-control/collector.json python3 collectors/ubuntu_collector.py --once
```

Offline database copy while the file is in place:

```sh
MC_DATA_DIR=/var/lib/mission-control node scripts/mc-maintenance.mjs backup
```

## Tests

```sh
npm test
npm run typecheck
npm audit --audit-level=moderate
python3 collectors/test_parsers.py
```

`npm test` runs the template suite plus Mission Control. The host, model, and
collector parser tests passed. Six template tests in `scripts/grok-pwa-plugin.test.mjs`
fail because the share-card injector writes this app's name, Mission Control,
where those fixtures still expect a placeholder title. They are not product
failures. `npm run typecheck` passed. Browser checks at 1280×800, 390×844, and
1920×1200 showed the interface with no console errors and no horizontal overflow.

`npm audit --audit-level=moderate` reported 12 advisories already present in the
template lockfile: 1 critical (`better-auth`, the unused Grok broker package),
1 high (`zod`, memory use on oversized collections), and moderate findings in
TypeScript ESLint, minimatch, and seroval. This change added no npm packages.
The advisories were not patched here because `better-auth` is pre-wired template
code and a blind upgrade can break the sandbox. Re-run the audit before the
Lenovo install and upgrade only with a passing `npm test` and `npm run build`.

Covered:

- demonstration samples stay inside their published ranges
- commands stay refused
- password verify, CSRF header, unauthenticated 401, viewer cannot back up
- preview session is 404 when the flag is off
- state survives closing and reopening SQLite
- invalid CPU percent is stored as null, not clamped
- a silent collector is disconnected and its last GPU sample stays stale
- backup then restore returns the previous operator name
- an expired session is rejected
- nvidia-smi, `/proc`, df, and docker parsers return null instead of inventing values

Not covered by a browser in this environment: a real Windows host, a real
RTX 5080, Ubuntu thermal zones, or a docker CLI. Those paths were not executed.

## Security notes

- Rate limit: 8 failed sign-ins per email and client IP per 15 minutes, in memory
- Viewer role can read state and fleet. It cannot write state, register a collector, back up, or restore
- Restore requires the header `X-MC-Confirm: RESTORE` and replaces the database file after `integrity_check`
- A pre-restore copy is written beside the database as `pre-restore-<timestamp>.sqlite`
- Tokens and passwords are not written to the audit detail
- Customer APIs remain unconfigured and read-only by policy
- Do not commit `collector.json`, `data/`, or a password

## Known limitations

- Node's `node:sqlite` is still marked experimental on Node 22.23. It works in
  the tests. Pin Node 22 and retest before moving to a later major
- Windows CPU temperature is always null. The collector says so. It does not
  read LibreHardwareMonitor
- Windows uptime is not reported
- Network rates on Windows need `Get-NetAdapterStatistics`. If that cmdlet
  fails, the fields are null
- Sync is last-writer with a revision check. A 409 reloads the server copy
- One shared profile, not a multi-tenant organisation
- Session rate limits reset when the process restarts
- The Grok template can still build with the Vercel Nitro preset. That build
  does not provide a durable disk. Do not publish this app to the public
  internet. Self-host it
- Service worker offline caching of telemetry is not implemented. The tablet
  keeps the Zustand profile only

## Remaining work

1. Install Ubuntu on the Lenovo and run Compose on loopback. Not done here
2. Issue a workstation token and run `windows_collector.py` on Windows 11. Confirm nvidia-smi with the RTX 5080
3. Run the Ubuntu collector under systemd once the host exists. Confirm thermal zones and, separately, whether the user may run `docker ps` without giving the dashboard the socket
4. Put the dashboard on Tailscale. Still no router port forward
5. Ollama and the other local AI tools, read-only, on the private network
6. Business integrations with their own read-only credentials, kept off the homelab token
7. Wake-on-LAN only after an explicit confirm path. The admin switch must stay unable to send it
8. Disk backup of the Windows and Lenovo volumes. The SQLite backup is only the app database
9. Create a private GitHub repository named `mission-control` and push this tree. No remote was created, and no existing repository was touched

## Status labels

| Label | Meaning in this tree |
| --- | --- |
| Implemented | Code is in the repo |
| Tested | An automated test ran in this environment |
| Simulated | Demonstration numbers, still labelled in the UI |
| Outstanding | Not built, or built but not run against real hardware |
