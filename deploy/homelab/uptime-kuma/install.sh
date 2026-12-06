#!/usr/bin/env bash
# Installs Uptime Kuma on the Lenovo from compose.yml beside this script, then proves it is up and private.
# Run it yourself, once, from the repository folder:
#
#   sudo deploy/homelab/uptime-kuma/install.sh            install (or update to the pinned version) and verify
#   sudo deploy/homelab/uptime-kuma/install.sh --serve    also publish it to your tailnet only, on https://<lenovo>:3443
#   sudo deploy/homelab/uptime-kuma/install.sh --stop     stop and remove the container; the monitoring data is kept
#
# Nothing here opens a router port, uses Tailscale Funnel, touches DNS or the firewall, or mounts the Docker socket.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
compose=(docker compose -f "$here/compose.yml")
say() { printf '%s\n' "$*"; }
fail() { printf 'STOPPED: %s\n' "$*" >&2; exit 1; }

[ "$(id -u)" -eq 0 ] || fail "run it with sudo (Docker needs it on this machine)."
command -v docker >/dev/null || fail "Docker is not installed."
docker compose version >/dev/null 2>&1 || fail "the Docker Compose plugin is not installed."

case "${1:-}" in
  --stop)
    "${compose[@]}" down
    say "Uptime Kuma stopped and removed. Its data volume (uptime-kuma_kuma-data) is kept; nothing was deleted."
    exit 0 ;;
  ""|--serve) ;;
  *) fail "unknown option: $1 (use --serve or --stop)" ;;
esac

if ss -ltnH 'sport = :3001' | grep -q . && ! docker ps --format '{{.Names}}' | grep -qx 'uptime-kuma-uptime-kuma-1'; then
  fail "something else already listens on port 3001; nothing was changed."
fi

say "Pulling the pinned image and starting Uptime Kuma..."
"${compose[@]}" up -d

say "Waiting for it to answer on 127.0.0.1:3001 (up to 2 minutes)..."
for _ in $(seq 1 60); do
  code="$(curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:3001/ || true)"
  case "$code" in 200|301|302) break ;; esac
  sleep 2
done
case "${code:-000}" in 200|301|302) say "Answering: HTTP $code." ;; *) "${compose[@]}" logs --tail 40; fail "it did not answer (last HTTP status ${code:-none}); the logs are above." ;; esac

# Private check: every listener on 3001 must be loopback.
listeners="$(ss -ltnH 'sport = :3001' | awk '{print $4}')"
say "Listening on: $(echo "$listeners" | tr '\n' ' ')"
if echo "$listeners" | grep -vqE '^(127\.0\.0\.1|\[::1\]):3001$'; then
  "${compose[@]}" down
  fail "it listened beyond loopback, so it was stopped again. Nothing is exposed."
fi
say "Private: loopback only."
say "Docker socket mounted: $(docker inspect uptime-kuma-uptime-kuma-1 --format '{{range .Mounts}}{{.Source}} {{end}}' | grep -c docker.sock || true) (must be 0)."
say "Runs as user: $(docker exec uptime-kuma-uptime-kuma-1 id -u) (0 would be root)."

if [ "${1:-}" = "--serve" ]; then
  command -v tailscale >/dev/null || fail "Tailscale is not installed."
  tailscale serve --bg --https=3443 http://127.0.0.1:3001
  # Funnel would make it public. It must not be on for anything on this machine.
  if tailscale serve status --json | tr -d '[:space:]' | grep -q '"AllowFunnel":{[^}]*true'; then
    tailscale serve --https=3443 off
    fail "Tailscale Funnel is on for this machine, so Kuma was not published. Switch Funnel off first."
  fi
  say "Published to your tailnet only:"
  tailscale serve status
fi

say ""
say "Done. Next, in your browser on a tailnet device: open Uptime Kuma, choose SQLite, and create your own admin account"
say "straight away (until you do, anyone on your tailnet could). Then add the monitors listed in README.md."
