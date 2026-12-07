#!/usr/bin/env bash
# Run by homelab-adguard.service at boot (README.md, "Start at boot"). It starts the EXISTING AdGuard container only once
# Docker answers and Tailscale has the address recorded by install.sh (/etc/homelab-adguard/ts-ip). It creates, changes
# and removes nothing, and never touches Docker's own start-up settings. The container's restart policy is "no", so
# Docker never starts it on its own and this is the only thing that does; the unit and the policy cannot fight.
# Exit 0: started (or already running). Exit 1: gave up; the container stays stopped and DNS is simply down.
set -euo pipefail
name=adguard-adguard-1
state_dir="${HOMELAB_ADGUARD_STATE_DIR:-/etc/homelab-adguard}"
tries="${HOMELAB_ADGUARD_BOOT_TRIES:-150}"   # x 2 seconds = 5 minutes
pause="${HOMELAB_ADGUARD_BOOT_PAUSE:-2}"
say() { printf '%s\n' "$*"; }
[ -s "$state_dir/ts-ip" ] || { say "no recorded Tailscale address ($state_dir/ts-ip): run install.sh first; not starting."; exit 1; }
want="$(tr -d '[:space:]' < "$state_dir/ts-ip")"
[[ $want =~ ^100\.[0-9]{1,3}\.[0-9]{1,3}\.[0-9]{1,3}$ ]] || { say "the recorded address '$want' is not a Tailscale address; not starting."; exit 1; }
for ((i = 1; i <= tries; i++)); do
  if docker info >/dev/null 2>&1 && [ "$(tailscale ip -4 2>/dev/null | head -n 1 || true)" = "$want" ]; then
    [ -n "$(docker ps -a -q --filter "name=^${name}\$")" ] || { say "container $name does not exist; run install.sh first."; exit 1; }
    [ "$(docker inspect "$name" --format '{{index .Config.Labels "homelab.owner"}}')" = mission-control-homelab-adguard ] \
      || { say "$name does not carry the homelab.owner label; not starting it."; exit 1; }
    # A container bound to the Tailscale address must not come back without the reviewed ingress filter (a reboot clears a
    # table loaded by hand). Loopback-only is always safe. install.sh decides this for real; this is the same rule, read-only.
    binds="$(docker inspect "$name" --format '{{range $p, $b := .NetworkSettings.Ports}}{{range $b}}{{.HostIp}} {{end}}{{end}}{{range $p, $b := .HostConfig.PortBindings}}{{range $b}}{{.HostIp}} {{end}}{{end}}')"
    if [ -n "$(tr ' ' '
' <<<"$binds" | grep -vxE '127\.0\.0\.1|' || true)" ] && [ "${HOMELAB_ADGUARD_NO_INGRESS_FILTER:-}" != "yes-the-owner-accepts-this" ]; then
      nft list table inet homelab_adguard >/dev/null 2>&1         || { say "$name publishes DNS beyond loopback but the ingress table (inet homelab_adguard) is not loaded; not starting. Load it (README.md, Ingress filter) and run install.sh."; exit 1; }
    fi
    docker start "$name" >/dev/null
    say "started $name (Tailscale address $want is up)."
    exit 0
  fi
  sleep "$pause"
done
say "gave up: Docker and Tailscale address $want were not both ready after $((tries * pause)) seconds; AdGuard stays stopped."
exit 1
