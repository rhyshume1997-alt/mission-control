# Uptime Kuma

Watches whether the homelab's services answer, and keeps the history. It is the first source Sys will report from:
until it runs, Sys shows as not connected.

**Status: prepared and tested here with stand-in commands, not yet installed.** Installing needs `sudo` on the
Lenovo, so only the owner can do it.

## Install (owner, once)

From the repository folder on the Lenovo, run `deploy/homelab/uptime-kuma/install.sh` with `sudo`. Add `--serve`
to publish it to the tailnet at `https://<lenovo>:3443`. It:

1. refuses to run without `sudo`, or if another program already holds port 3001;
2. pulls the pinned image (`louislam/uptime-kuma:2.5.13-slim-rootless`, digest in `compose.yml`) and starts it;
3. waits until it answers on `127.0.0.1:3001`;
4. checks every listener on port 3001 is loopback, and stops it again if not;
5. reports that no Docker socket is mounted and that it runs as a non-root user;
6. with `--serve` only: publishes it to the tailnet with Tailscale Serve, and withdraws that again if Funnel is on.

Then, straight away, open it from a tailnet device, choose **SQLite**, and create your own admin account. Until that
account exists, anyone on your tailnet could create it.

## Monitors to add first

| Name | Type | Address | Every |
|---|---|---|---|
| Mission Control | HTTP(s) - Keyword, keyword `"configured":true` | `http://127.0.0.1:8080/api/v1/health` | 60 s |
| Ollama on the desktop | TCP port | the desktop's tailnet name, port 11434 (only if it listens on the tailnet) | 60 s |
| Tailnet name for Mission Control | HTTP(s) | `https://homelab.tail2152e0.ts.net/api/v1/health` | 5 min |

Add Jellyfin and n8n when they are installed. Notifications are optional; none is set up by default, so nothing is sent
anywhere.

## How Sys will read it (next step, not built yet)

Create a status page with the slug `homelab` showing the monitors above. Its read-only JSON
(`/api/status-page/heartbeat/homelab`) carries up or down, response times and history, and no credentials. Qwen Ops's
restricted probe on the Lenovo will read it from `127.0.0.1:3001` and count the results in code, so Sys reports figures
that were measured, never ones a model estimated.

## Stop or roll back

`install.sh --stop` stops and removes the container and keeps the data volume (`uptime-kuma_kuma-data`). Running
`install.sh` again brings it back with the same data. Removing the data is a separate, deliberate step, not offered here.

## Known limits

- Not run anywhere yet: the container start, the health answer and the user id are checked by `install.sh` when the
  owner runs it, and recorded then.
- Host networking: Kuma shares the Lenovo's network so it can check loopback-only services; it is bound to
  `127.0.0.1` by `UPTIME_KUMA_HOST`, and `install.sh` checks that. A container on its own network could not see
  Mission Control on `127.0.0.1:8080`.
- The root filesystem is not set read-only: whether Kuma 2.5 runs that way has not been verified.
- The slim image has no built-in browser, so "real browser" monitors are not available. Nothing planned needs them.
