# Existing architecture at v0.1.0

Source: commit `6f86fafa81146c2a96e5dd437fdb86edbbf7b1cc`, read from the repository. This is an assessment, not a new design.

## What is running in code

```mermaid
flowchart LR
  tablet[Tab A8 and browsers] --> serve[Tailscale Serve HTTPS]
  serve --> loop[127.0.0.1:8080]
  loop --> app[One Node process]
  app --> db[(mission.sqlite WAL)]
  win[Windows collector] -->|HTTPS bearer| serve
  ubu[Ubuntu collector] -->|HTTPS bearer| serve
```

One TanStack Start and Nitro process serves the React UI and `/api/v1`. SQLite in WAL mode holds the shared profile, users, sessions, collectors, telemetry, and the audit log. The production build does not migrate on startup as a side effect of the asset build. The host applies `0001_init.sql` from `src/lib/mission/host/db.ts` inside a transaction and refuses unknown versions.

The browser keeps a Zustand copy and reconciles it to one `app_state` revision. Telemetry is not stored in the browser as the source of truth. Missing sensors stay null. A collector is disconnected after three intervals (minimum 15 seconds). The last sample is stale after ten minutes.

## What the audit removed

Pull request #1 deleted the unused Grok broker, Postgres and PGLite runtime, Vercel target, and the live password-in-environment pattern. Template tests remain, but they do not start that stack. `npm audit` on the remediated tree reported no findings. That result is from the audit evidence in `docs/HANDOVER.md`. It is not a fresh scan of this planning branch.

## Security already in place

Preserve all of this:

- Operator and viewer roles. New production databases need a bootstrap password file, not a committed secret.
- Preview sessions are refused in production, including old preview cookies.
- Cookie is HttpOnly, SameSite=Lax, and Secure when `MC_PUBLIC_ORIGIN` is HTTPS.
- Mutations need `X-MC-Request: 1` and a matching Origin when the browser sends one.
- Login limit: 8 attempts per account and 60 globally per 15-minute process window. The counters live in memory. One replica only.
- Collector bearer tokens: random, hashed, revocation checked before write, HTTPS required off loopback, redirects rejected.
- Telemetry caps: 16 registry rows including revoked, 200 samples each, 8 KB normalised payload, 2 second minimum gap, 24 history points in the fleet response, 5,001 audit rows, 20 sessions per account.
- Docker: read-only root, all capabilities dropped, no new privileges, loopback publish, 768 MiB, 1.5 CPU, 128 PIDs, JSON logs capped.
- Routine restore does not resurrect revoked collectors or replace the account table. It does sign everyone out.
- Ubuntu collector has no Docker socket. Docker telemetry stays unavailable without host permissions.

## What v0.1.0 does not do

The handover is explicit. Still outstanding, and still unconnected:

- No machine is enrolled from this plan.
- No NVIDIA, Windows thermal, or SMART reading has been taken here.
- No Ollama, LM Studio, Open WebUI, or cloud model API.
- No Tailscale API client inside the app. Serve is an operator procedure, not an integration.
- No Home Assistant, inverter, smart plug, n8n, Nextcloud, Restic job, Uptime Kuma, or speed test.
- No Wake-on-LAN, no shell, no command channel.
- No customer GitHub, Vercel, or production database credentials.

The in-app capability register in `src/lib/mission/model.ts` remains the honesty list for the current UI. "Implemented" means the code path exists. It does not mean the house is connected.

## Reuse, do not rebuild

Keep the shell, dark and light tokens (`#0b1018`, `#121924`, `#8fb4d4`), tablet route, demonstration versus actual mode, collector protocol, session model, and backup command. New modules should be flags and adapters beside this host, not a second app and not a return of the deleted broker.
