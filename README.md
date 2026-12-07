# Mission Control

A private homelab and local AI dashboard for a Lenovo IdeaPad host, Windows 11
workstation, Galaxy Tab A8, and iPhone. It serves one shared profile and accepts
read-only telemetry from collectors you enrol. The demonstration view uses
labelled sample data. Actual mode shows collector readings, stale values, or
unavailable sensors.

- [Install on your equipment](docs/INSTALL.md)
- [Technical handover and audit evidence](docs/HANDOVER.md)
- [Security and recovery](docs/SECURITY.md)
- [Architecture](docs/ARCHITECTURE.md)

Upgrading to RC3 or later: upgrade the desktop worker in the same maintenance window as the host. The host gives jobs
only to a worker that performs the start check, so an older worker receives no work. See
[Upgrading together with Mission Control](docs/DESKTOP-WORKER.md#upgrading-together-with-mission-control).

## Local development

Use Node.js 22.23.5 and Python 3.11 or later. Start a local sandbox with its own
database.

```sh
npm ci
MC_PREVIEW_SESSION=1 VITE_GROK_EXTENSIONS=0 MC_DATA_DIR="$(mktemp -d)" \
  npm run dev -- --host 127.0.0.1
npm test
npm run typecheck
npm audit --audit-level=low
npm run build
```

`npm test` reports template, Mission Control, and collector suites independently.
The production build targets a self-hosted Node server. The [deployment
guide](docs/INSTALL.md) sets up Docker on loopback behind Tailscale Serve.
