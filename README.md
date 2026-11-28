# Mission Control

Personal homelab and local AI command centre. This repository is the application
foundation: a private dashboard, a SQLite API, and collectors you install later
on your own machines.

Nothing here is connected to the Windows workstation, the Lenovo, a GPU, Docker
on a host, GitHub, Vercel, n8n, or a customer system.

## What is implemented

- Dark and light interface, tablet panel, widget layout, and the existing pages
- SQLite database (`node:sqlite`) for the shared profile, sessions, collectors, telemetry, and audit log
- Operator and viewer sessions (scrypt passwords, httpOnly cookies, expiry, login rate limit)
- Sync of settings, widgets, device records, and preferences across browsers that share the session
- Collector registration, bearer-token telemetry, heartbeat, and disconnected / stale detection
- Windows and Ubuntu collector programs. Missing sensors stay null
- SQLite backup download and confirmed restore
- Docker Compose aimed at an 8GB Ubuntu host, loopback only, no Docker socket
- Automated tests for policy, the API, and collector parsers

## What is simulated

Demonstration mode still draws illustrative CPU, GPU, VRAM, network, model, and
automation figures. They are labelled simulated. Actual mode hides them.

## What is not connected

- No machine has been enrolled from this environment
- No NVIDIA GPU was queried here
- Ollama, LM Studio, Open WebUI, ComfyUI, Whisper, and LiteLLM are not contacted
- GitHub, Vercel, Cloudflare, Stripe, and n8n are not contacted
- Tailscale, Wake-on-LAN, and administrative commands are not implemented
- Google and X sign-in are intentionally not used

The in-app Docs page is the capability register. `docs/HANDOVER.md` is the
technical handover.

## Run for development

Node.js 22.

```sh
npm install
export MC_PREVIEW_SESSION=1
export MC_DATA_DIR="$PWD/data"
npm run dev
```

`MC_PREVIEW_SESSION=1` opens a sandbox session so the UI is usable without a
password. Do not set it on the Lenovo.

## Run for the Lenovo

```sh
export MC_OPERATOR_PASSWORD='choose-a-long-password'
docker compose -f deploy/docker-compose.yml up -d --build
```

The published port is `127.0.0.1:8080` only. Use Tailscale or an SSH tunnel.
Do not forward it from the router. Native Node instructions are in `docs/INSTALL.md`.

```sh
npm test
npm run typecheck
```

## Layout

- `src/` interface and the SQLite host under `src/lib/mission/host/`
- `schema/sqlite/` schema reference for `0001_init.sql`
- `src/routes/api/v1/$.ts` HTTP API
- `collectors/` Windows and Ubuntu agents
- `deploy/` Docker Compose
- `docs/` architecture, install, security, roadmap, handover
- `.env.example` placeholder environment names. Real values stay untracked
