#!/usr/bin/env bash
# Run by homelab-adguard.service at boot (README.md, "Start at boot"), through /bin/bash. It starts the EXISTING AdGuard
# container only once Docker answers, Tailscale has the address install.sh recorded (/etc/homelab-adguard/ts-ip) and the
# SAME shared validator install.sh uses (validate.sh) passes: exact saved bindings, typed config, Docker direct-routing
# protection, restart policy "no" and, for a Tailscale binding, the confirmed grant and matching client-source evidence.
# Anything else leaves the container STOPPED and DNS simply down. It creates, changes and removes nothing, never touches
# Docker's own start-up settings, and has no waiver. Takes the same lock as install.sh.
#   boot.sh          start (the unit's ExecStart)
#   boot.sh --stop   stop the container by its verified id (the unit's ExecStop)
# Exit 0: started, already running, or stopped. Exit 1: gave up or refused.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
# The household timer never waits for tailscaled or takes the tailnet lock.
if [ "$#" = 1 ] && [ "$1" = --lan ]; then exec python3 -I "$here/lan.py" --health; fi
name=adguard-adguard-1
network=adguard_adguard
owner_label=mission-control-homelab-adguard
dns_port=5353
host_dns=53
state_dir="${HOMELAB_ADGUARD_STATE_DIR:-/etc/homelab-adguard}"
tries="${HOMELAB_ADGUARD_BOOT_TRIES:-150}"   # x 2 seconds = 5 minutes
pause="${HOMELAB_ADGUARD_BOOT_PAUSE:-2}"
say() { printf '%s\n' "$*"; }
fail() { printf 'ERROR: %s\n' "$*" >&2; exit 1; }
if [ "$#" = 1 ] && [ "$1" = --warn-clients ]; then
  # Read-only reminder. Never start or stop either instance.
  source "$here/validate.sh"
  ts_ip="$(cat "$state_dir/ts-ip")"
  volume="$(cat "$state_dir/data-volume")"
  load_devices "$ts_ip" || fail "cannot read the named devices"
  cid="$(cid_of)"
  evidence_ok "$cid" || fail "renew the named client checks"
  exit 0
fi
mode="${1:-}"
case "$mode" in ""|--stop) ;; *) fail "unknown option: $mode" ;; esac
[ "$#" -le 1 ] || fail "too many options"
for tool in docker flock python3 ps grep awk ss; do command -v "$tool" >/dev/null || fail "$tool is not installed."; done
[ -d "$state_dir" ] || fail "no state folder ($state_dir): run install.sh first; not starting."
exec 9>"$state_dir/lock"
flock -w "${HOMELAB_ADGUARD_LOCK_WAIT:-120}" 9 || fail "install.sh (or another boot run) holds the lock; not starting."
source "$here/validate.sh"

if [ "$mode" = "--stop" ]; then
  id="$(cid_of)" || fail "Docker did not answer; could not stop AdGuard."
  [ -n "$id" ] || { say "no $name container; nothing to stop."; exit 0; }
  owned_ct "$id" || fail "$name does not carry this script's labels; it was not touched."
  docker stop "$id" >/dev/null 2>&1 || true
  state="$(stop_state "$id")" || fail "Cannot confirm the state of $name. Check Docker and port $host_dns now."
  [[ $state != running* ]] || fail "AdGuard is STILL RUNNING. Check Docker and port $host_dns now."
  say "stopped $name (checked)."
  exit 0
fi

load_web_port
[ -s "$state_dir/ts-ip" ] || fail "no recorded Tailscale address ($state_dir/ts-ip): run install.sh first; not starting."
want="$(tr -d '[:space:]' < "$state_dir/ts-ip")"
tailnet_ip "$want" || fail "the recorded address '$want' is not a Tailscale address; not starting."
[ -s "$state_dir/data-volume" ] || fail "no recorded data volume ($state_dir/data-volume): run install.sh first; not starting."
volume="$(tr -d '[:space:]' < "$state_dir/data-volume")"
valid_volume "$volume" || fail "the recorded data volume is not a valid name; not starting."
load_devices "$want" || fail "missing or invalid devices.list; not starting."
image="$(grep -oE 'adguard/adguardhome:[^ ]+@sha256:[0-9a-f]{64}' "$here/compose.yml" | head -1 || true)"
[ -n "$image" ] || fail "compose.yml names no pinned image; not starting."
ts_ip="$want"

for ((i = 1; i <= tries; i++)); do
  if docker info >/dev/null 2>&1 && [ "$(tailscale ip -4 2>/dev/null | head -n 1 || true)" = "$want" ]; then
    if out="$(V_VERBOSE=1 v_start_gate)"; then
      id="$(cid_of)"
      if [ -n "$(docker ps -q --no-trunc --filter "id=$id" 2>/dev/null)" ]; then say "$name is already running."; exit 0; fi
      docker start "$id" >/dev/null
      say "$out"
      say "started $name (Tailscale address $want is up)."
      exit 0
    fi
    say "$out"
    fail "the shared validator refused to start $name; it stays STOPPED. Run: sudo deploy/homelab/adguard/install.sh --validate"
  fi
  sleep "$pause"
done
fail "Docker and Tailscale address $want were not both ready after $((tries * pause)) seconds; AdGuard stays stopped."
