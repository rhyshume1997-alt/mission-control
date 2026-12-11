#!/usr/bin/env bash
# Installs Uptime Kuma on the Lenovo from compose.yml beside this script, then proves it is up, pinned and private.
# Run it yourself from the repository folder, connected with:  ssh -L 3001:127.0.0.1:3001 <lenovo>
#
#   sudo deploy/homelab/uptime-kuma/install.sh          install (or re-check) and verify; nothing is published
#   then open http://localhost:3001 on the desktop (through that SSH session), choose SQLite, create your admin account
#   sudo deploy/homelab/uptime-kuma/install.sh --serve  publish to your tailnet only, at https://<lenovo>:3443,
#                                                       refused while no admin account exists
#   sudo deploy/homelab/uptime-kuma/install.sh --stop   stop it; the container and its monitoring data are kept
#
# Data volume: uptime-kuma_kuma-data, or the one recorded in /etc/uptime-kuma/data-volume. After a restore (README.md,
# "Restore"), run once with UPTIME_KUMA_DATA_VOLUME=<restored volume> to move Kuma onto it; the old volume is kept.
#
# Safe to run again. It never opens a router port, uses Funnel, touches DNS or the firewall, mounts the Docker socket,
# resets Tailscale Serve, or touches any container, network or volume it did not create.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
compose=(docker compose -f "$here/compose.yml")
name=uptime-kuma-uptime-kuma-1
default_volume=uptime-kuma_kuma-data
port=3001
say() { printf '%s\n' "$*"; }
fail() { printf 'STOPPED: %s\n' "$*" >&2; exit 1; }

mode="${1:-}"
override="${2:-}"
case "$mode" in ""|--serve|--stop) ;; *) fail "unknown option: $mode (use --serve or --stop)" ;; esac
[ "$(id -u)" -eq 0 ] || fail "run it with sudo (Docker needs it on this machine)."
command -v docker >/dev/null || fail "Docker is not installed."
docker compose version >/dev/null 2>&1 || fail "the Docker Compose plugin is not installed."

valid_volume() { [[ $1 =~ ^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$ ]]; }
existed=0
ids="$(docker ps -a -q --no-trunc --filter "name=^${name}\$")" || fail "Docker did not answer (docker ps failed); nothing was changed."
[ -z "$ids" ] || existed=1
# Identity: a container or network that merely carries our NAME is not ours. It is acted on only if Docker Compose made it for
# THIS compose.yml (project and service labels), and then only by the immutable ID it had when this run began.
old_id=""
if [ "$existed" -eq 1 ]; then
  [ "$(wc -l <<<"$ids")" -eq 1 ] || fail "more than one container is named $name; nothing was changed."
  old_id="$(docker inspect "$name" --format '{{.Id}}')" || fail "Docker could not describe $name; nothing was changed."
  labels="$(docker inspect "$old_id" --format '{{index .Config.Labels "com.docker.compose.project"}}/{{index .Config.Labels "com.docker.compose.service"}}')" \
    || fail "Docker could not describe $name; nothing was changed."
  [ "$labels" = "uptime-kuma/uptime-kuma" ] || fail "a container named $name exists but was not made from this compose.yml (Compose labels: $labels); it was not touched and nothing was changed."
fi
mounted_volume() { docker inspect "$old_id" --format '{{range .Mounts}}{{if eq .Destination "/app/data"}}{{.Name}}{{end}}{{end}}'; }
in_use=""
[ "$existed" -eq 0 ] || in_use="$(mounted_volume)"
# The volume Kuma's data is on is recorded here (root only) once an install passes its checks, so it survives the
# container being removed or pruned. Without a record, a first install uses the default.
state_dir="${UPTIME_KUMA_STATE_DIR:-/etc/uptime-kuma}"
recorded=""
if [ -f "$state_dir/data-volume" ]; then
  recorded="$(tr -d '[:space:]' < "$state_dir/data-volume")"
  valid_volume "$recorded" || fail "$state_dir/data-volume does not hold a valid volume name; nothing was changed."
fi
if [ -n "$recorded" ] && [ -n "$in_use" ] && [ "$recorded" != "$in_use" ] && [ -z "${UPTIME_KUMA_DATA_VOLUME:-}" ]; then
  fail "the container uses volume $in_use but $recorded is recorded as Kuma's data. Nothing was changed; name the one to use with UPTIME_KUMA_DATA_VOLUME=<volume>."
fi
current="${recorded:-${in_use:-$default_volume}}"

if [ -n "${UPTIME_KUMA_DATA_VOLUME:-}" ] && [ "$mode" != "--stop" ] && [ "$UPTIME_KUMA_DATA_VOLUME" != "$current" ]; then
  # Moving onto another volume (a restored copy). It must already exist, belong to nothing else, and hold Kuma's
  # database, so a typo, a half-finished restore or another service's volume can never become Kuma's data.
  volume="$UPTIME_KUMA_DATA_VOLUME"
  valid_volume "$volume" || fail "invalid volume name: $volume"
  docker volume inspect "$volume" >/dev/null 2>&1 || fail "volume $volume does not exist; nothing was changed."
  project="$(docker volume inspect "$volume" --format '{{index .Labels "com.docker.compose.project"}}')"
  case "$project" in ""|uptime-kuma|"<no value>") ;; *) fail "volume $volume belongs to $project, not Kuma; nothing was changed." ;; esac
  users="$(docker ps -a --filter "volume=$volume" --format '{{.Names}}' | grep -vx "$name" || true)"
  [ -z "$users" ] || fail "volume $volume is used by another container ($users); nothing was changed."
  image="$(grep -oE 'louislam/uptime-kuma:[^ ]+@sha256:[0-9a-f]{64}' "$here/compose.yml" | head -1)"
  docker run --rm --network none -v "$volume":/data:ro --entrypoint sh "$image" -c 'test -s /data/kuma.db' \
    || fail "volume $volume holds no Kuma database (kuma.db); nothing was changed."
  say "Moving Kuma's data from volume $current to $volume. $current is kept unchanged."
else
  volume="$current"
fi
export UPTIME_KUMA_DATA_VOLUME="$volume" # compose.yml names the volume from this
. "$here/../../restore-guard.sh"
rg_usable "$volume" || fail "volume $volume was made by a restore that is not complete; nothing was changed."

if [ "$mode" = "--stop" ]; then
  if [ "$existed" -eq 0 ]; then say "Uptime Kuma is not installed here; nothing to stop."; exit 0; fi
  docker stop "$old_id" >/dev/null || fail "docker stop failed for Kuma's container; check: sudo docker ps -a"
  say "Uptime Kuma stopped. The container and its data volume ($volume) are kept; nothing was deleted."
  say "To back it up now: sudo MC_DATA_VOLUME=$volume deploy/volume-backup.sh ~/kuma-backups"
  exit 0
fi
if [ "$existed" -eq 0 ] && ss -ltnH "sport = :$port" | grep -q .; then
  fail "something else already listens on port $port; nothing was changed."
fi

# If anything below fails on a first install, remove only what this run created (the container and its network).
# The data volume is always kept. A container that already existed is left as it was.
cleanup() {
  status=$?
  if [ "$status" -ne 0 ] && [ "$existed" -eq 0 ]; then
    "${compose[@]}" down >/dev/null 2>&1 || true
    say "Removed the container this run created; the data volume is kept."
  fi
  exit "$status"
}
trap cleanup EXIT

say "Starting Uptime Kuma from the pinned image (pulled only if missing)..."
"${compose[@]}" up -d

say "Waiting for it to answer on 127.0.0.1:$port (up to 2 minutes)..."
code=000
for _ in $(seq 1 60); do
  code="$(curl -s -o /dev/null -w '%{http_code}' "http://127.0.0.1:$port/" || true)"
  case "$code" in 200|301|302) break ;; esac
  sleep 2
done
case "$code" in
  200|301|302) say "Answering: HTTP $code." ;;
  *) "${compose[@]}" logs --tail 40; fail "it did not answer (last HTTP status $code); the logs are above." ;;
esac

# Private: every listener on the port, IPv4 and IPv6, must be loopback.
listeners="$(ss -ltnH "sport = :$port" | awk '{print $4}')"
say "Listening on: $(echo "$listeners" | tr '\n' ' ')"
if echo "$listeners" | grep -vqE "^(127\.0\.0\.1|\[::1\]):$port\$"; then
  existed=0 # stop it even if it existed before: it must never stay exposed
  fail "it listened beyond loopback, so it was stopped. Nothing is exposed."
fi
say "Private: loopback only (IPv4 and IPv6 checked)."

# Pinned: the running image is the digest in compose.yml.
pinned="$(grep -oE 'sha256:[0-9a-f]{64}' "$here/compose.yml" | head -1)"
image_id="$(docker inspect "$name" --format '{{.Image}}')"
digests="$(docker image inspect "$image_id" --format '{{join .RepoDigests " "}}')"
case "$digests" in
  *"$pinned"*) say "Image: the pinned digest ${pinned:0:19}..." ;;
  *) fail "the running image ($digests) is not the pinned digest $pinned." ;;
esac

policy="$(docker inspect "$name" --format '{{.HostConfig.RestartPolicy.Name}}')"
[ "$policy" = "unless-stopped" ] || fail "restart policy is '$policy', expected unless-stopped."
say "Restarts after a reboot: yes (unless-stopped)."

mounts="$(docker inspect "$name" --format '{{range .Mounts}}{{.Source}} {{end}}')"
sockets="$(printf '%s\n' "$mounts" | grep -c 'docker\.sock' || true)" # grep -c exits 1 on no match, the good case
[ "$sockets" = "0" ] || fail "the Docker socket is mounted; it must not be."
uid="$(docker exec "$name" id -u)"
[ "$uid" != "0" ] || fail "it runs as root; the rootless image should not."
[ "$(mounted_volume)" = "$volume" ] || fail "its data is not on volume $volume."
docker exec "$name" sh -c 'test -w /app/data' || fail "it cannot write to its data volume (/app/data)."
say "Docker socket: not mounted. User: $uid (not root). Data volume $volume: writable."
(umask 077 && mkdir -p "$state_dir" && printf '%s\n' "$volume" > "$state_dir/data-volume") # folder 0700, file 0600
# Installed and verified: from here on a refusal (for example to publish) leaves the working install in place.
trap - EXIT

# Is there an admin account yet? Kuma tells a new connection "setup" while none exists (Socket.IO over HTTP polling).
account_state() {
  local base="http://127.0.0.1:$port" sid body
  if curl -s "$base/setup-database-info" | tr -d '[:space:]' | grep -q '"needSetup":true'; then echo needed; return; fi
  sid="$(curl -s "$base/socket.io/?EIO=4&transport=polling" | grep -oE '"sid":"[^"]+"' | head -1 | cut -d'"' -f4)"
  if [ -z "$sid" ]; then echo unknown; return; fi
  curl -s -X POST --data '40' "$base/socket.io/?EIO=4&transport=polling&sid=$sid" >/dev/null
  body="$(curl -s "$base/socket.io/?EIO=4&transport=polling&sid=$sid"; curl -s "$base/socket.io/?EIO=4&transport=polling&sid=$sid")"
  if printf '%s' "$body" | grep -q '42\["setup"\]'; then echo needed
  elif printf '%s' "$body" | grep -q '42\["info"'; then echo ready
  else echo unknown; fi
}
account="$(account_state)"
case "$account" in
  needed) say "Admin account: not created yet." ;;
  ready) say "Admin account: exists." ;;
  *) say "Admin account: could not tell." ;;
esac

if [ "$mode" = "--serve" ]; then
  command -v tailscale >/dev/null || fail "Tailscale is not installed."
  if [ "$account" != "ready" ] && [ "$override" != "--admin-account-exists" ]; then
    [ "$account" = "needed" ] && fail "create your admin account first (http://localhost:$port through your SSH session), then run --serve again. Not published."
    fail "could not confirm an admin account exists. If you have created it, run: install.sh --serve --admin-account-exists. Not published."
  fi
  raw_before="$(tailscale serve status --json)"
  before="$(printf '%s' "$raw_before" | tr -d '[:space:]')"
  # Port 3443 must be free, or already Kuma's. Anything else on it is never overwritten.
  kuma_proxy="\"Proxy\":\"http://127.0.0.1:$port\""
  if printf '%s' "$before" | grep -qE '(:3443"|"3443":)'; then # a web address or a raw TCP forward on 3443
    on_3443="$(printf '%s' "$before" | grep -oE ':3443":\{"Handlers":\{[^}]*\}' || true)"
    if printf '%s' "$on_3443" | grep -qF "$kuma_proxy"; then
      say "Already published to your tailnet on port 3443; nothing changed."
      tailscale serve status
      exit 0
    fi
    fail "port 3443 on Tailscale Serve is already used by something else; it was not changed. Check 'tailscale serve status'."
  fi
  # Keep a copy of what was published before, for recovery (README.md, "If a Serve address goes missing").
  saved_dir="${UPTIME_KUMA_SERVE_BACKUP_DIR:-/var/backups/uptime-kuma}"
  saved="$saved_dir/tailscale-serve-before-$(date -u +%Y%m%dT%H%M%SZ).json"
  (umask 077 && mkdir -p "$saved_dir" && printf '%s\n' "$raw_before" > "$saved") # folder 0700, file 0600
  say "Saved the current Tailscale Serve setup to $saved."
  tailscale serve --bg --https=3443 "http://127.0.0.1:$port"
  after="$(tailscale serve status --json | tr -d '[:space:]')"
  # Funnel would make it public: withdraw Kuma's address if Funnel is on anywhere on this machine.
  if printf '%s' "$after" | grep -q '"AllowFunnel":{[^}]*true'; then
    tailscale serve --https=3443 off
    fail "Tailscale Funnel is on for this machine, so Kuma was not published. Switch Funnel off first."
  fi
  # Everything published before (Mission Control's address) must still be there.
  for proxy in $(printf '%s' "$before" | grep -oE '"Proxy":"[^"]+"' | sort -u); do
    printf '%s' "$after" | grep -qF "$proxy" || fail "an existing Tailscale Serve address ($proxy) is missing after publishing Kuma. The setup before is saved in $saved; see README.md, \"If a Serve address goes missing\"."
  done
  say "Published to your tailnet only (existing addresses kept):"
  tailscale serve status
  say "Limit who can reach it with your tailnet access rules (grants) to your own devices."
fi

say ""
if [ "$account" = "needed" ]; then
  say "Done. Next: open http://localhost:$port through your SSH session, choose SQLite, and create your admin account."
  say "Then run with --serve to reach it from your other devices. Add the monitors listed in README.md."
else
  say "Done. Add the monitors listed in README.md if you have not yet."
fi
