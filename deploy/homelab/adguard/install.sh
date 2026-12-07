#!/usr/bin/env bash
# Installs AdGuard Home on the Lenovo from compose.yml beside this script, as an isolated DNS test for ONE device over
# Tailscale, then proves it is up, pinned and private. Run it yourself from the repository folder, connected with:
#   ssh -L 3000:127.0.0.1:3000 <lenovo>
#
#   sudo deploy/homelab/adguard/install.sh
#                      install (or re-check) and verify. ADMIN-ONLY: DNS is not published. Then open
#                      http://localhost:3000 on the desktop (through that SSH session) and make the admin account in
#                      AdGuard's first-run wizard, setting its web port to 3000 and its DNS port to 5353 yourself
#                      (an unprivileged port inside the container; Docker maps the host's 53 onto it).
#   sudo HOMELAB_ADGUARD_TEST_DEVICE=<100.x address of the one test device> deploy/homelab/adguard/install.sh --apply-seed
#                      after the wizard: writes dns-seed.yaml's encrypted upstream resolvers into AdGuard's config,
#                      clears every other resolver setting, and limits who AdGuard answers to that one device. Stops
#                      AdGuard for a moment; keeps a copy of the config it replaced. Refused until the admin account exists.
#   sudo [HOMELAB_ADGUARD_TEST_DEVICE=<100.x>] deploy/homelab/adguard/install.sh --print-ingress
#                      prints the reviewed firewall rules (ingress.nft.in) filled in, for YOU to review and load. Changes nothing.
#   sudo deploy/homelab/adguard/install.sh --check-ingress
#                      read-only: Docker's direct routing is off and the reviewed rules are loaded. Changes nothing.
#   sudo HOMELAB_ADGUARD_TEST_DEVICE=<100.x> deploy/homelab/adguard/install.sh --check-clients
#                      read-only (it writes one marker file in /etc/homelab-adguard): reads AdGuard's query log and checks that
#                      the queries it logged came from the test device's own Tailscale address, not a Docker bridge address.
#   sudo deploy/homelab/adguard/install.sh --serve   publish the admin page to your tailnet only, at
#                                                    https://<lenovo>:4443, refused until the admin account exists
#   sudo deploy/homelab/adguard/install.sh --stop    stop it; the container and its data are kept. Put the test device
#                                                    back to normal DNS FIRST (README.md): a stopped resolver answers nothing.
#
# DNS (the host's port 53, TCP and UDP, onto AdGuard's port 5353 in the container) starts on LOOPBACK (127.0.0.1) only. It
# moves to the Lenovo's Tailscale address (tailscale ip -4) only when ALL hold, checked on every run before anything
# starts: the config has an admin user; its allowlist names exactly one valid Tailscale device; its upstreams are the
# encrypted reviewed set (no upstream file, no fallbacks); Docker's direct routing is off (daemon.json, dockerd flags,
# the network's options); the reviewed ingress filter is loaded, unless you set
# HOMELAB_ADGUARD_NO_INGRESS_FILTER=yes-the-owner-accepts-this yourself; and no earlier --check-clients found the device's
# address rewritten (/etc/homelab-adguard/client-source-bad). Otherwise it stays on loopback and says why.
# This script never adds, changes or removes a firewall rule or a Docker daemon setting.
#
# It sets no password and holds no secret. An existing config is checked BEFORE AdGuard starts: unreadable, or with no
# admin user (an admin page with no login), it is refused. Only a genuinely fresh first run (no config) may start without
# one, and only while nothing in Tailscale Serve proxies to 127.0.0.1:3000.
#
# What it touches is tracked: only a container and network that carry the homelab.owner label are ever stopped, and only
# the container and network created by this very run are ever removed after a failure. The data volume is in no removal
# path. One run at a time (a lock file).
#
# AdGuard's user: 10060:10060 by default, an id that is no account on this machine (refused if it is). Choose another with
# HOMELAB_ADGUARD_UID=<n>, remembered in /etc/homelab-adguard/uid. The data volume is handed to that id before AdGuard
# starts, by a one-off root container of the same pinned image with no network and only the capabilities chown needs.
#
# Data volume: adguard_adguard-data, or the one recorded in /etc/homelab-adguard/data-volume. After a restore (README.md,
# "Restore"), run once with HOMELAB_ADGUARD_DATA_VOLUME=<restored volume> to move onto it; the old one is kept.
#
# Safe to run again. It never touches the router, DHCP, the tailnet's DNS settings, the host's own DNS, systemd-resolved,
# the firewall, Funnel, the Docker socket, or any container, network or volume it did not create; it never resets Tailscale
# Serve and changes only the one address (host and port) it publishes.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
name=adguard-adguard-1
network=adguard_adguard
owner_label=mission-control-homelab-adguard
default_volume=adguard_adguard-data
web_port=3000
dns_port=5353 # AdGuard's DNS port INSIDE the container: unprivileged, so nothing needs a capability to bind it
host_dns=53   # the host's DNS port, mapped onto it by compose.dns.yml
serve_port=4443 # Mission Control has Serve's default HTTPS port (443), Uptime Kuma 3443, Jellyfin 8920, n8n 5443
say() { printf '%s\n' "$*"; }
fail() { printf 'STOPPED: %s\n' "$*" >&2; exit 1; }

[ "$#" -le 1 ] || fail "too many options (use --apply-seed, --serve, --stop, --print-ingress, --check-ingress or --check-clients)"
mode="${1:-}"
case "$mode" in ""|--apply-seed|--serve|--stop|--print-ingress|--check-ingress|--check-clients) ;; *) fail "unknown option: $mode (use --apply-seed, --serve, --stop, --print-ingress, --check-ingress or --check-clients)" ;; esac
[ "$(id -u)" -eq 0 ] || fail "run it with sudo (Docker needs it on this machine)."
for tool in docker ss curl getent grep sed awk flock python3; do command -v "$tool" >/dev/null || fail "$tool is not installed."; done
docker compose version >/dev/null 2>&1 || fail "the Docker Compose plugin is not installed."

state_dir="${HOMELAB_ADGUARD_STATE_DIR:-/etc/homelab-adguard}" # changed only by the tests; holds no secret
(umask 022 && mkdir -p "$state_dir") || fail "could not create $state_dir; nothing was changed."
exec 9>"$state_dir/lock"
flock -n 9 || fail "another run of this script is in progress (lock $state_dir/lock); nothing was changed."

valid_volume() { [[ $1 =~ ^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$ ]]; }
# A tailnet address: IPv4 in 100.64.0.0/10.
tailnet_ip() { [[ $1 =~ ^100\.(6[4-9]|[7-9][0-9]|1[01][0-9]|12[0-7])\.([0-9]{1,3})\.([0-9]{1,3})$ ]] && [ "${BASH_REMATCH[2]}" -le 255 ] && [ "${BASH_REMATCH[3]}" -le 255 ]; }
ids="$(docker ps -a -q --filter "name=^${name}\$")" || fail "Docker did not answer (docker ps failed); nothing was changed."
net_ids="$(docker network ls -q --filter "name=^${network}\$")" || fail "Docker did not answer (docker network ls failed); nothing was changed."
existed=0
[ -z "$ids" ] || existed=1
# Only what this script made is ever touched: the container must carry the compose project and the owner label, the
# network the owner label. Anything else with the same name is somebody else's.
if [ "$existed" -eq 1 ]; then
  [ "$(docker inspect "$name" --format '{{index .Config.Labels "com.docker.compose.project"}}|{{index .Config.Labels "homelab.owner"}}')" = "adguard|$owner_label" ] \
    || fail "a container named $name exists that this script did not make (no homelab.owner label); it was not touched."
fi
if [ -n "$net_ids" ]; then
  [ "$(docker network inspect "$network" --format '{{index .Labels "homelab.owner"}}')" = "$owner_label" ] \
    || fail "a Docker network named $network exists that this script did not make (no homelab.owner label); it was not touched."
fi
data_volume() { docker inspect "$name" --format '{{range .Mounts}}{{if eq .Destination "/data"}}{{.Name}}{{end}}{{end}}'; }
in_use=""
[ "$existed" -eq 0 ] || in_use="$(data_volume)"

# Stop the container and check it really stopped; say plainly if it did not.
emergency_stop() {
  docker stop "$name" >/dev/null 2>&1 || true
  local still
  still="$(docker ps -q --filter "name=^${name}\$" 2>/dev/null || echo unknown)"
  if [ -z "$still" ]; then say "AdGuard is stopped (checked)."; return 0; fi
  say "WARNING: AdGuard is STILL RUNNING and could not be stopped. Stop it now by hand: sudo docker stop $name"
  return 1
}

# --stop needs nothing but the container.
if [ "$mode" = "--stop" ]; then
  if [ "$existed" -eq 0 ]; then say "AdGuard Home is not installed here; nothing to stop."; exit 0; fi
  emergency_stop || exit 1
  say "The container and its data volume (${in_use:-unknown}) are kept; nothing was deleted."
  say "A device still pointed at it has NO working DNS now. Put it back to automatic DNS (README.md, \"Put the test device back\")."
  [ -z "$in_use" ] || say "To back it up now: sudo MC_DATA_VOLUME=$in_use deploy/volume-backup.sh ~/adguard-backups"
  exit 0
fi

# Loopback-only needs Docker Engine 28 or newer (older engines let the home network reach a port bound to 127.0.0.1).
engine="$(docker version --format '{{.Server.Version}}' 2>/dev/null || true)"
[[ $engine =~ ^([0-9]+)\. ]] || fail "could not tell Docker Engine's version ('$engine'); nothing was changed."
[ "${BASH_REMATCH[1]}" -ge 28 ] || fail "Docker Engine $engine is older than 28.0, so a port bound to 127.0.0.1 is not private from the home network. Upgrade Docker first; nothing was changed."

command -v tailscale >/dev/null || fail "Tailscale is not installed; AdGuard's DNS is only ever published on the Lenovo's Tailscale address. Nothing was changed."
ts_ip="$(tailscale ip -4 2>/dev/null | head -n 1 || true)"
tailnet_ip "$ts_ip" || fail "could not find the Lenovo's Tailscale address (tailscale ip -4 gave '$ts_ip'); is Tailscale running? Nothing was changed."
ts_re="${ts_ip//./\\.}"

recorded_uid=""
if [ -f "$state_dir/uid" ]; then recorded_uid="$(tr -d '[:space:]' < "$state_dir/uid")"; fi
run_uid="${HOMELAB_ADGUARD_UID:-${recorded_uid:-10060}}"
[[ $run_uid =~ ^[1-9][0-9]{4}$ ]] && [ "$run_uid" -le 59999 ] \
  || fail "AdGuard's user id must be a number from 10000 to 59999 (got: '$run_uid'); nothing was changed."
taken="$(getent passwd "$run_uid" || true)"
[ -z "$taken" ] || fail "user id $run_uid is the account '${taken%%:*}' on this machine, which could then read AdGuard's data. Choose an unused id: sudo HOMELAB_ADGUARD_UID=<unused number from 10000 to 59999> $0. Nothing was changed."
taken="$(getent group "$run_uid" || true)"
[ -z "$taken" ] || fail "group id $run_uid is the group '${taken%%:*}' on this machine, whose members could then read AdGuard's data. Choose an unused id: sudo HOMELAB_ADGUARD_UID=<unused number from 10000 to 59999> $0. Nothing was changed."
[ -z "$recorded_uid" ] || [ "$recorded_uid" = "$run_uid" ] || say "Changing AdGuard's user id from $recorded_uid to $run_uid; its data volume is handed over before it starts."
export HOMELAB_ADGUARD_UID="$run_uid"
recorded_ts=""
if [ -f "$state_dir/ts-ip" ]; then recorded_ts="$(tr -d '[:space:]' < "$state_dir/ts-ip")"; fi
[ -z "$recorded_ts" ] || [ "$recorded_ts" = "$ts_ip" ] || say "The Lenovo's Tailscale address is now $ts_ip (was $recorded_ts)."

# The one test device: a tailnet address that is not the Lenovo itself.
recorded_device=""
if [ -f "$state_dir/test-device" ]; then recorded_device="$(tr -d '[:space:]' < "$state_dir/test-device")"; fi
device="${HOMELAB_ADGUARD_TEST_DEVICE:-$recorded_device}"
if [ -n "$device" ]; then
  tailnet_ip "$device" || fail "'$device' is not a Tailscale address (100.64.0.0 to 100.127.255.255); one device, by that address. Nothing was changed."
  [ "$device" != "$ts_ip" ] || fail "'$device' is the Lenovo's own address; give the test device's. Nothing was changed."
fi
[ "$mode" != "--apply-seed" ] || [ -n "$device" ] \
  || fail "say which ONE device may use AdGuard, by its Tailscale address: sudo HOMELAB_ADGUARD_TEST_DEVICE=<100.x.y.z> $0 --apply-seed. Nothing was changed."

# ---- Ingress: read-only checks, and the rules for the owner to load. Nothing here changes anything. ----
render_ingress() { sed -e "s/@TS_IP@/$ts_ip/g" -e "s/@DEVICE@/$device/g" "$here/ingress.nft.in"; }
# Docker's direct routing must be off (the default since Engine 28), but a daemon flag or a network option can switch it
# on. Prints the problem, or nothing.
direct_routing_msg() {
  local dj="${HOMELAB_ADGUARD_DOCKER_DAEMON_JSON:-/etc/docker/daemon.json}" args opts
  if [ -f "$dj" ] && grep -qiE '"allow-direct-routing"[[:space:]]*:[[:space:]]*true' "$dj"; then
    echo "Docker's daemon.json sets allow-direct-routing to true, so a host on the home network could reach published ports by routing to the container; set it back to false, Docker's default"; return 0
  fi
  args="$(ps -eo args= 2>/dev/null | grep -E '[d]ockerd' || true)"
  if grep -qE -- '--allow-direct-routing(=true)?( |$)' <<<"$args"; then
    echo "dockerd is running with --allow-direct-routing"; return 0
  fi
  if [ -n "$(docker network ls -q --filter "name=^${network}\$" 2>/dev/null)" ]; then
    opts="$(docker network inspect "$network" --format '{{json .Options}}' 2>/dev/null || echo unreadable)"
    case "$opts" in
      *trusted_host_interfaces*|*nat-unprotected*|*routed*|unreadable) echo "the network $network has direct-routing options, or its options could not be read ($opts)"; return 0 ;;
    esac
  fi
  return 0
}
# The reviewed nft table is loaded and names this device and this address (read-only). A token check, not a proof: the
# proof is INTEGRATION-CHECKLIST.md (TCP and UDP from the device, another tailnet device and the home network). Prints the
# problem, or nothing.
ingress_msg() {
  local listing token bad
  command -v nft >/dev/null || { echo "nft is not installed, so the ingress filter cannot be checked"; return 0; }
  listing="$(nft list table inet homelab_adguard 2>/dev/null)" || { echo "the reviewed ingress table (inet homelab_adguard) is not loaded, or nft could not read it"; return 0; }
  for token in "chain input" "chain forward" '"tailscale0"' "$device" "$ts_ip" "drop"; do
    [[ $listing == *"$token"* ]] || { echo "the loaded ingress table does not mention '$token'; load it from --print-ingress"; return 0; }
  done
  bad="$(grep -E 'saddr' <<<"$listing" | grep -vE "saddr $device|saddr != " || true)"
  [ -z "$bad" ] || echo "the loaded ingress table has a source rule other than $device"
  return 0
}
if [ "$mode" = "--print-ingress" ]; then
  [ -n "$device" ] || fail "say the test device first: sudo HOMELAB_ADGUARD_TEST_DEVICE=<100.x.y.z> $0 --print-ingress"
  render_ingress
  exit 0
fi
if [ "$mode" = "--check-ingress" ]; then
  [ -n "$device" ] || fail "say the test device first: sudo HOMELAB_ADGUARD_TEST_DEVICE=<100.x.y.z> $0 --check-ingress"
  bad=0
  m="$(direct_routing_msg)"; if [ -n "$m" ]; then say "NOT OK: $m"; bad=1; else say "OK: Docker's direct routing is off (daemon.json, dockerd flags, network options)."; fi
  m="$(ingress_msg)"; if [ -n "$m" ]; then say "NOT OK: $m"; bad=1; else say "OK: the reviewed ingress table is loaded for $device and $ts_ip."; fi
  exit "$bad"
fi

recorded=""
if [ -f "$state_dir/data-volume" ]; then
  recorded="$(tr -d '[:space:]' < "$state_dir/data-volume")"
  valid_volume "$recorded" || fail "$state_dir/data-volume does not hold a valid volume name; nothing was changed."
fi
if [ -n "$recorded" ] && [ -n "$in_use" ] && [ "$recorded" != "$in_use" ] && [ -z "${HOMELAB_ADGUARD_DATA_VOLUME:-}" ]; then
  fail "the container uses volume $in_use but $recorded is recorded as AdGuard's data. Nothing was changed; name the one to use with HOMELAB_ADGUARD_DATA_VOLUME=<volume>."
fi
current="${recorded:-${in_use:-$default_volume}}"
image="$(grep -oE 'adguard/adguardhome:[^ ]+@sha256:[0-9a-f]{64}' "$here/compose.yml" | head -1 || true)"
[ -n "$image" ] || fail "compose.yml names no pinned adguard/adguardhome image; nothing was changed."
docker image inspect "$image" >/dev/null 2>&1 || docker pull -q "$image" >/dev/null \
  || fail "could not download the pinned image $image (is the Lenovo online?); nothing was changed."

# One-off helpers from the same pinned image (busybox inside), with no network. Never the Docker socket.
helper_ro() { # read-only view of a volume, any file readable
  docker run --rm --network none --user 0:0 --cap-drop ALL --cap-add DAC_READ_SEARCH --security-opt no-new-privileges:true --read-only \
    -v "$1":/data:ro --entrypoint sh "$image" -c "$2"
}

if [ -n "${HOMELAB_ADGUARD_DATA_VOLUME:-}" ] && [ "$HOMELAB_ADGUARD_DATA_VOLUME" != "$current" ]; then
  volume="$HOMELAB_ADGUARD_DATA_VOLUME"
  valid_volume "$volume" || fail "invalid volume name: $volume"
  docker volume inspect "$volume" >/dev/null 2>&1 || fail "volume $volume does not exist; nothing was changed."
  project="$(docker volume inspect "$volume" --format '{{index .Labels "com.docker.compose.project"}}')"
  case "$project" in ""|adguard|"<no value>") ;; *) fail "volume $volume belongs to $project, not AdGuard; nothing was changed." ;; esac
  users="$(docker ps -a --filter "volume=$volume" --format '{{.Names}}' | grep -vx "$name" || true)"
  [ -z "$users" ] || fail "volume $volume is used by another container ($users); nothing was changed."
  helper_ro "$volume" 'test -s /data/conf/AdGuardHome.yaml' >/dev/null 2>&1 \
    || fail "volume $volume holds no AdGuard settings (conf/AdGuardHome.yaml), or the image could not be run; nothing was changed."
  say "Moving AdGuard's data from volume $current to $volume. $current is kept unchanged."
else
  volume="$current"
fi
export HOMELAB_ADGUARD_DATA_VOLUME="$volume"

# ---- Reading AdGuard's config ----
# no file yet = first-run wizard waiting; a file with a user = ready; a file with no user = an admin page with NO login;
# anything unreadable = could not tell. A volume that does not exist yet is a fresh run.
config_text() {
  if ! docker volume inspect "$volume" >/dev/null 2>&1; then echo __NO_CONFIG__; return 0; fi
  helper_ro "$volume" 'if [ -f /data/conf/AdGuardHome.yaml ]; then cat /data/conf/AdGuardHome.yaml; else echo __NO_CONFIG__; fi' 2>/dev/null || echo __UNREADABLE__
}
account_of() { # <config text>
  case "$1" in
    *__NO_CONFIG__*) echo needed ;;
    *__UNREADABLE__*|"") echo unknown ;;
    *) if awk '/^users:/{u=1;next} u&&/^[^ #-]/{u=0} u&&/^[ ]*-[ ]+name:[ ]*[^ ]/{f=1} END{exit !f}' <<<"$1"; then echo ready; else echo open; fi ;;
  esac
}
dns_list() { awk -v k="$2" -f "$here/seed-list.awk" <<<"$1"; } # <config text> <key>: the items, or the scalar
enc_re='^(https|tls|quic)://'
# Is the config the reviewed one: encrypted upstreams only, no upstream file, no fallbacks, exactly one allowed device?
# Sets seed_msg (empty when it is).
check_seeded() {
  local cfg="$1" up file fb allowed extra n
  seed_msg=""
  up="$(dns_list "$cfg" upstream_dns)"; file="$(dns_list "$cfg" upstream_dns_file)"; fb="$(dns_list "$cfg" fallback_dns)"
  file="${file//\"/}"; file="${file//\'/}"
  if [ -z "$up" ]; then seed_msg="no upstream resolver is set"
  elif grep -vqE "$enc_re" <<<"$up"; then seed_msg="an upstream resolver is not encrypted ($(grep -vE "$enc_re" <<<"$up" | tr '\n' ' '))"
  elif [ -n "$file" ]; then seed_msg="an upstream file is set ($file), and AdGuard uses it in place of the list"
  elif [ -n "$fb" ]; then seed_msg="fallback resolvers are set ($(tr '\n' ' ' <<<"$fb"))"
  fi
  allowed="$(dns_list "$cfg" allowed_clients)"
  extra="$(grep -vxE '127\.0\.0\.1|::1' <<<"$allowed" | grep -v '^$' || true)"
  n=0; [ -z "$extra" ] || n="$(wc -l <<<"$extra" | tr -d ' ')"
  if [ -z "$seed_msg" ]; then
    if [ "$n" -ne 1 ] || ! tailnet_ip "$extra" || [ "$extra" = "$ts_ip" ]; then seed_msg="the allowlist is not exactly one Tailscale device (${extra//$'\n'/ })"
    elif [ -n "$device" ] && [ "$extra" != "$device" ]; then seed_msg="the allowlist names $extra, not $device"; fi
  fi
  if [ -z "$seed_msg" ] && [ -z "$device" ]; then device="$extra"; fi # the config's own one device
  [ -z "$seed_msg" ]
}
config_ports_ok() { # <config text>: the wizard's ports must be the ones Docker publishes
  local note
  note="$(awk '/^[^ #]/{s=$0} s ~ /^http:/ && /^  address:/{print "web " $2} s ~ /^dns:/ && /^  port:/{print "dns " $2}' <<<"$1" | tr '\n' ' ')"
  port_note="${note:-nothing readable}"
  [[ $note =~ web\ [^\ ]*:$web_port\  ]] && [[ $note == *"dns $dns_port "* ]]
}

cfg="$(config_text)"
account="$(account_of "$cfg")"
port_note=""
# ---- --check-clients: were the queries AdGuard logged from the test device's own address? Read-only (one marker file). ----
# Docker can rewrite the source address of traffic it forwards to a container (a userland proxy, or masquerading), which
# would make every client look like the bridge gateway: the one-device allowlist would then refuse the device, or, worse,
# trust the wrong address. AdGuard's query log (work/data/querylog.json in the data volume, one JSON object per line, written
# to disk about once a minute and when it stops) records each client's address as "IP".
if [ "$mode" = "--check-clients" ]; then
  [ -n "$device" ] || fail "say the test device first: sudo HOMELAB_ADGUARD_TEST_DEVICE=<100.x.y.z> $0 --check-clients"
  [ "$account" = "ready" ] || fail "AdGuard's admin account does not exist yet (config: $account); nothing to check."
  raw="$(helper_ro "$volume" 'f=/data/work/data/querylog.json; if [ -f "$f" ]; then tail -n 500 "$f"; else echo __NO_LOG__; fi' 2>/dev/null)"     || fail "could not read AdGuard's query log from volume $volume."
  seen_ips="$(grep -oE '"IP":"[^"]+"' <<<"$raw" | sed -e 's/^"IP":"//' -e 's/"$//' | sort -u || true)"
  others="$(grep -vxE "${device//./\.}|127\.0\.0\.1|::1" <<<"$seen_ips" | grep -v '^$' || true)"
  if [ -n "$others" ]; then
    (umask 077 && printf 'addresses other than %s logged: %s
' "$device" "$(tr '
' ' ' <<<"$others")" > "$state_dir/client-source-bad")
    say "NOT OK: AdGuard's query log holds client addresses other than the test device $device: $(tr '
' ' ' <<<"$others")"
    say "That looks like Docker rewriting the source address (or another device querying it). DNS will stay on loopback until you apply the fix in README.md, \"Client addresses\", and remove $state_dir/client-source-bad."
    exit 1
  fi
  if grep -qxF "$device" <<<"$seen_ips"; then
    rm -f "$state_dir/client-source-bad"
    (umask 077 && date -u +%Y-%m-%dT%H:%M:%SZ > "$state_dir/client-source-ok")
    say "OK: AdGuard logged queries from $device itself, with no other client address (bridge gateway or otherwise)."
    exit 0
  fi
  say "NOT YET: no query from $device is in the log (clients seen: ${seen_ips:-none}). Make some lookups from the device, wait two minutes for AdGuard to write its log, and run this again."
  exit 2
fi

# Refuse BEFORE anything starts. A running container with such a config is stopped (and checked).
refuse_config() { if [ "$existed" -eq 1 ]; then emergency_stop || true; fi; fail "$1 Nothing was started or changed."; }
case "$account" in
  open) refuse_config "AdGuard's config has no admin user, so its admin page would have no login. Restore a backup or redo the wizard." ;;
  unknown) refuse_config "AdGuard's settings could not be read, so the admin account cannot be confirmed." ;;
  ready)
    config_ports_ok "$cfg" || refuse_config "AdGuard's own settings say '$port_note', not the admin page on port $web_port and DNS on port $dns_port that Docker publishes. Set them in the admin page (Settings, DNS settings and General settings)."
    ;;
  needed)
    case "$mode" in
      --apply-seed) fail "make the admin account first (http://localhost:$web_port through your SSH session, AdGuard's first-run wizard), then run --apply-seed. Nothing was changed." ;;
      --serve) fail "make AdGuard's admin account first (http://localhost:$web_port through your SSH session), then run --serve again. Not published." ;;
    esac
    # A fresh wizard has no login yet: it may start only if nothing in Tailscale Serve already proxies to 127.0.0.1:3000.
    sj="$(tailscale serve status --json 2>/dev/null)" || refuse_config "Tailscale Serve's setup could not be read, so it cannot be confirmed that nothing proxies to 127.0.0.1:$web_port (the wizard has no login yet)."
    if hits="$(python3 -I "$here/serve-json.py" proxies "http://127.0.0.1:$web_port" "http://localhost:$web_port" <<<"$sj")"; then
      refuse_config "Tailscale Serve already proxies to 127.0.0.1:$web_port ($hits); the first-run wizard has no login, so it must not be reachable that way."
    fi
    ;;
esac

# ---- Should DNS be published? Only for a reviewed config, with direct routing off and the ingress filter in place. ----
dns_mode=loopback; dns_why=""; ingress_waived=0; dns_bind=127.0.0.1
decide_dns() {
  local m
  dns_mode=loopback; ingress_waived=0; dns_why=""
  m="$(ingress_msg)"
  if [ -z "$m" ]; then dns_mode=on
  elif [ "${HOMELAB_ADGUARD_NO_INGRESS_FILTER:-}" = "yes-the-owner-accepts-this" ]; then dns_mode=on; ingress_waived=1
  else dns_why="$m (README.md, \"Ingress filter\"; or, at your own risk, HOMELAB_ADGUARD_NO_INGRESS_FILTER=yes-the-owner-accepts-this)"; fi
  if [ "$dns_mode" = on ] && [ -e "$state_dir/client-source-bad" ]; then
    dns_mode=loopback; ingress_waived=0
    dns_why="an earlier --check-clients found AdGuard logging addresses other than the test device's (the device's address is rewritten on the way in). Apply the fix in README.md, \"Client addresses\", then remove $state_dir/client-source-bad"
  fi
}
if [ "$account" != "ready" ]; then dns_why="the admin account does not exist yet"
elif [ "$mode" = "--apply-seed" ]; then dns_why="decided after the seed is written"
elif ! check_seeded "$cfg"; then dns_why="the config is not the reviewed one: $seed_msg. Run --apply-seed"
else decide_dns; fi
m="$(direct_routing_msg)"
[ -z "$m" ] || fail "$m. Nothing was started or changed."

# ---- Ports: what is listening. Each probe is checked on its own; a failed inspection stops the run. ----
started=0
# A failed inspection is never "nothing listening": it stops the run, and takes AdGuard down if it is already running.
probe_failed() { if [ "$started" -eq 1 ]; then take_down=1; fi; fail "$1 (ss failed), so the listeners could not be checked."; }
probe() {
  tcp53="$(ss -ltnH "sport = :$host_dns")" || probe_failed "could not inspect TCP listeners on port $host_dns"
  udp53="$(ss -lunH "sport = :$host_dns")" || probe_failed "could not inspect UDP listeners on port $host_dns"
  tcp3000="$(ss -ltnH "sport = :$web_port")" || probe_failed "could not inspect listeners on port $web_port"
}
addrs() { awk '{print $4}' <<<"$1"; }
# Port 53 listeners that are not systemd-resolved's loopback stubs (127.0.0.53, 127.0.0.54), nor AdGuard's own binding
# (127.0.0.1, and the Tailscale address when DNS is on). Before the first install ($1 = any) only the stubs and the
# Tailscale address are expected: anything on 127.0.0.1:53 is somebody else's.
foreign53() {
  local allow='127\.0\.0\.5[34](%lo)?'
  if [ "${1:-}" = any ]; then allow="$allow|$ts_re"
  else
    allow="$allow|127\.0\.0\.1"
    if [ "$dns_mode" = on ]; then allow="$allow|$ts_re"; fi
  fi
  { addrs "$tcp53"; addrs "$udp53"; } | grep -vE "^($allow):$host_dns\$" | grep -v '^$' || true
}
if [ "$existed" -eq 0 ]; then
  probe
  other="$(foreign53 any)"
  [ -z "$other" ] || fail "something already listens on port $host_dns beyond systemd-resolved's loopback stub ($(tr '\n' ' ' <<<"$other")); AdGuard was not installed and nothing was changed."
  [ -z "$(addrs "$tcp3000" | grep -v '^$' || true)" ] || fail "something else already listens on port $web_port; nothing was changed."
fi

# ---- Compose, created resources, cleanup ----
set_compose() {
  compose=(docker compose -f "$here/compose.yml" -f "$here/compose.dns.yml")
  if [ "$dns_mode" = on ]; then dns_bind="$ts_ip"; else dns_bind=127.0.0.1; fi
  export HOMELAB_ADGUARD_DNS_BIND="$dns_bind"
}
set_compose
created_c=""; created_n=""; take_down=0; stopped_for_seed=0; started=0
# The container and network THIS run created: only those that were missing when it started (a lock is held, so nothing
# else is creating them). Looked up by name again each time, because Compose may replace the container.
note_created() {
  if [ -z "$ids" ]; then created_c="$(docker ps -a -q --filter "name=^${name}\$" 2>/dev/null || true)"; fi
  if [ -z "$net_ids" ]; then created_n="$(docker network ls -q --filter "name=^${network}\$" 2>/dev/null || true)"; fi
}
# After a failure: remove only what this run created, by ID, never the data volume, never a project-wide "down". A
# container that was already there is left as it was, unless the result is unsafe, when it is stopped (kept, with its
# network). If this run stopped it to change its settings, it is started again, so a failed seed never leaves the test
# device without DNS.
cleanup() {
  status=$?
  if [ "$status" -ne 0 ]; then
    note_created
    if [ -n "$created_c" ]; then
      docker rm -f "$created_c" >/dev/null 2>&1 || true
      if [ -z "$(docker ps -a -q --filter "id=$created_c" 2>/dev/null || echo unknown)" ]; then say "Removed the container this run created ($created_c)."
      else
        docker stop "$created_c" >/dev/null 2>&1 || true
        say "WARNING: could not remove the container this run created ($created_c); it was stopped if possible. See: sudo docker ps -a"
      fi
    fi
    if [ -n "$created_n" ]; then
      if docker network rm "$created_n" >/dev/null 2>&1; then say "Removed the network this run created ($created_n)."
      else say "The network this run created ($created_n) could not be removed; it is empty and harmless."; fi
    fi
    if [ -n "$created_c" ] || [ -n "$created_n" ]; then say "The data volume is kept (it is never removed)."
    elif [ "$take_down" -eq 1 ]; then
      emergency_stop || true
      say "The container and its network are kept, with the data volume."
    elif [ "$stopped_for_seed" -eq 1 ]; then
      docker start "$name" >/dev/null 2>&1 && say "Started AdGuard again with the settings it had before." \
        || say "WARNING: AdGuard is stopped and could not be started. Start it by hand: sudo docker start $name"
    fi
  fi
  exit "$status"
}
trap cleanup EXIT
# An interrupt (Ctrl-C, a dropped SSH session, kill) runs the same cleanup. Every state this script leaves behind is
# private anyway: the admin page and DNS are bound to loopback until every check has passed.
trap 'exit 130' INT HUP TERM

exposed() { take_down=1; stopped_for_seed=0; fail "$1; taking AdGuard down so nothing stays exposed (its data volume is kept)."; }
unsafe() { take_down=1; stopped_for_seed=0; fail "$1; taking AdGuard down so it does not keep running like that (its data volume is kept)."; }
expected_bindings() {
  echo "$web_port/tcp=127.0.0.1:$web_port"
  echo "$dns_port/tcp=$dns_bind:$host_dns"; echo "$dns_port/udp=$dns_bind:$host_dns"
}
check_bindings() {
  local want got b need
  want="$(expected_bindings)"
  got="$(docker inspect "$name" --format '{{range $p, $b := .NetworkSettings.Ports}}{{range $b}}{{$p}}={{.HostIp}}:{{.HostPort}} {{end}}{{end}}')"
  [ -n "$got" ] || exposed "Docker reports no port binding for it"
  for b in $got; do
    grep -qxF "$b" <<<"$want" || exposed "Docker publishes it somewhere it must not ($b); allowed: $(tr '\n' ' ' <<<"$want")"
  done
  while IFS= read -r need; do
    [[ " $got " == *" $need "* ]] || exposed "Docker does not publish $need"
  done <<<"$want"
}

say "Creating AdGuard's network, volume and container from the pinned image (not started yet)..."
"${compose[@]}" up --no-start
note_created
m="$(direct_routing_msg)"
[ -z "$m" ] || fail "$m. Nothing was started."
# Hand the data volume to AdGuard's user before it starts: a one-off root container of the same pinned image, no network,
# only the capabilities chown, mkdir and reading any folder need, never following a link.
own='u="$1"; mkdir -p /data/conf /data/work; n=$(find /data \( ! -user "$u" -o ! -group "$u" \) | wc -l); [ "$n" -eq 0 ] || chown -hR "$u:$u" /data; echo "$n"'
handed="$(docker run --rm --network none --user 0:0 --cap-drop ALL --cap-add CHOWN --cap-add DAC_READ_SEARCH --cap-add DAC_OVERRIDE \
  --security-opt no-new-privileges:true --read-only -v "$volume":/data --entrypoint sh "$image" -c "$own" sh "$run_uid")" \
  || fail "could not hand volume $volume to AdGuard's user $run_uid."
if [[ $handed =~ ^[0-9]+$ ]] && [ "$handed" -gt 0 ]; then say "Data volume $volume: $handed entries handed to AdGuard's user $run_uid."
else say "Data volume $volume: already AdGuard's user $run_uid's."; fi

if [ "$mode" = "--apply-seed" ]; then
  # The reviewed seed, checked line by line: only upstream_dns (https, tls or quic) and bootstrap_dns (plain addresses),
  # each key once. The installer itself adds the overrides it clears and the one allowed device.
  frag_dir="$state_dir/seed"
  (umask 022 && mkdir -p "$frag_dir")
  frag="$frag_dir/dns.frag"
  key=""; upstreams=0; seen=" "
  : > "$frag.new"
  while IFS= read -r line || [ -n "$line" ]; do
    line="${line%%#*}"; line="${line%"${line##*[![:space:]]}"}"
    [ -n "$line" ] || continue
    case "$line" in
      "upstream_dns:"|"bootstrap_dns:")
        key="${line%:}"
        [[ $seen != *" $key "* ]] || { rm -f "$frag.new"; fail "dns-seed.yaml: '$key' appears twice; nothing was changed."; }
        seen="$seen$key "; printf '%s\n' "$line" >> "$frag.new" ;;
      "  - "*)
        value="${line#  - }"
        case "$key" in
          upstream_dns) [[ $value =~ ^(https|tls|quic)://[A-Za-z0-9.-]+(:[0-9]{1,5})?(/[A-Za-z0-9._~/-]*)?$ ]] \
            || { rm -f "$frag.new"; fail "dns-seed.yaml: upstream '$value' is not encrypted (https://, tls:// or quic://); nothing was changed."; }
            upstreams=$((upstreams + 1)) ;;
          bootstrap_dns) [[ $value =~ ^([0-9]{1,3}\.){3}[0-9]{1,3}$ ]] \
            || { rm -f "$frag.new"; fail "dns-seed.yaml: bootstrap '$value' is not an IPv4 address; nothing was changed."; } ;;
          *) rm -f "$frag.new"; fail "dns-seed.yaml: a list item before any key; nothing was changed." ;;
        esac
        printf '%s\n' "$line" >> "$frag.new" ;;
      *) rm -f "$frag.new"; fail "dns-seed.yaml: '$line' is not accepted (only upstream_dns and bootstrap_dns lists); nothing was changed." ;;
    esac
  done < "$here/dns-seed.yaml"
  [ "$upstreams" -ge 1 ] || { rm -f "$frag.new"; fail "dns-seed.yaml names no encrypted upstream; nothing was changed."; }
  # An upstream file would be used in place of the list, and fallbacks could be plain: both are cleared. AdGuard answers
  # only the test device (and its own loopback, for the self-test below).
  printf 'upstream_dns_file: ""\nfallback_dns:\nallowed_clients:\n  - %s\n  - 127.0.0.1\n  - ::1\n' "$device" >> "$frag.new"
  chmod 644 "$frag.new"
  mv -f "$frag.new" "$frag"
  stamp="$(date -u +%Y%m%dT%H%M%SZ)"
  if [ -n "$(docker ps -q --filter "name=^${name}\$")" ]; then docker stop "$name" >/dev/null; fi
  stopped_for_seed=1
  # Edited while stopped (AdGuard rewrites its config when running). The new file is built beside the old one, read back
  # with the same reader this script uses and compared with the fragment, and swapped in only if every key is exactly as
  # reviewed; a copy of the old file is kept in the volume. Run as AdGuard's own user, read-only root, no network, no capabilities.
  patch='c=/data/conf/AdGuardHome.yaml; set -e
cp -p "$c" "$c.before-seed-$1"
awk -f /tmp/seed.awk /tmp/frag "$c" > "$c.new" || { rm -f "$c.new"; exit 1; }
for k in upstream_dns upstream_dns_file fallback_dns allowed_clients; do
  want="$(awk -v k="$k" '"'"'/^[a-z_]+:/{on=($0 ~ "^" k ":"); v=$0; sub("^" k ":[ ]*","",v); if (on && v != "" && v != "[]") print v; next} on && /^ +- /{sub(/^ +- /,""); print}'"'"' /tmp/frag)"
  got="$(awk -v k="$k" -f /tmp/list.awk "$c.new")"
  [ "$want" = "$got" ] || { rm -f "$c.new"; echo "read-back of $k differs" >&2; exit 1; }
done
mv "$c.new" "$c"'
  docker run --rm --network none --user "$run_uid:$run_uid" --cap-drop ALL --security-opt no-new-privileges:true --read-only \
    -v "$volume":/data -v "$here/seed-patch.awk":/tmp/seed.awk:ro -v "$here/seed-list.awk":/tmp/list.awk:ro -v "$frag":/tmp/frag:ro --entrypoint sh "$image" -c "$patch" sh "$stamp" \
    || fail "could not write the DNS seed into AdGuard's settings (the edit or its read-back failed); they are unchanged."
  say "DNS seed written and read back: encrypted upstreams only (dns-seed.yaml), no upstream file, no fallbacks, and AdGuard answers only $device. The settings it replaced are kept in the volume as conf/AdGuardHome.yaml.before-seed-$stamp."
  cfg="$(config_text)"
  account="$(account_of "$cfg")"
  [ "$account" = "ready" ] || fail "after the seed the admin account could not be confirmed ($account); the previous settings are in the volume (conf/AdGuardHome.yaml.before-seed-$stamp)."
  check_seeded "$cfg" || fail "after the seed the config is still not the reviewed one: $seed_msg."
  decide_dns # now, as a normal run would
  set_compose
fi

say "Starting AdGuard Home (admin page on loopback; DNS on $dns_bind$([ "$dns_mode" = on ] || echo ", loopback only"))..."
"${compose[@]}" up -d
stopped_for_seed=0; started=1
check_bindings

say "Waiting for its admin page on 127.0.0.1:$web_port (up to 2 minutes)..."
code=000
for _ in $(seq 1 60); do
  code="$(curl -s --max-time 10 -o /dev/null -w '%{http_code}' "http://127.0.0.1:$web_port/" || true)"
  [[ $code =~ ^[23] ]] && break
  sleep 2
done
if [[ $code =~ ^[23] ]]; then say "Answering: HTTP $code."
else
  "${compose[@]}" logs --tail 40
  fail "it did not answer (last HTTP status $code); the logs are above. If they say 'operation not permitted' when the program starts, the image's own binary needs a capability that every-capability-dropped withholds: see INTEGRATION-CHECKLIST.md, \"If it will not start\"."
fi

# Private again, now it runs.
check_bindings
probe
other="$(foreign53)"
[ -z "$other" ] || exposed "port $dns_port is listened on beyond what is allowed ($(tr '\n' ' ' <<<"$other"))"
say "DNS: host port $host_dns (TCP and UDP) on $dns_bind only, onto AdGuard's port $dns_port; listening: $({ addrs "$tcp53"; addrs "$udp53"; } | grep -E "^($ts_re|127\.0\.0\.1):$host_dns\$" | sort -u | tr '\n' ' ' || true)(systemd-resolved's own loopback stub is untouched)"
[ "$dns_mode" = on ] || say "DNS is NOT on the Tailscale address yet. Why: $dns_why."
web_listening="$(addrs "$tcp3000" | grep -v '^$' || true)"
if [ -n "$web_listening" ]; then
  say "Admin page listens on: $(tr '\n' ' ' <<<"$web_listening")"
  if grep -vqE "^(127\.0\.0\.1|\[::1\]):$web_port\$" <<<"$web_listening"; then exposed "the admin page listened beyond loopback"; fi
else
  say "Admin page: no proxy process listed; Docker's binding is 127.0.0.1:$web_port only."
fi
[ "$(docker network inspect "$network" --format '{{index .Labels "homelab.owner"}}' 2>/dev/null || true)" = "$owner_label" ] || unsafe "its network $network does not carry the owner label"
nets="$(docker inspect "$name" --format '{{.HostConfig.NetworkMode}}|{{range $n, $_ := .NetworkSettings.Networks}}{{$n}} {{end}}')"
[ "$nets" = "$network|$network " ] || exposed "it is not on its own network $network alone ($nets)"
members="$(docker ps -a --filter "network=$network" --format '{{.Names}}' | sort | tr '\n' ' ' | sed 's/ $//')"
[ "$members" = "$name" ] || exposed "network $network is shared with other containers ($members); it must be AdGuard's alone"
m="$(direct_routing_msg)"; [ -z "$m" ] || unsafe "$m"
posture="$(docker inspect "$name" --format 'privileged={{.HostConfig.Privileged}} drop={{join .HostConfig.CapDrop ","}} add={{join .HostConfig.CapAdd ","}} opts={{join .HostConfig.SecurityOpt ","}}')"
case " $posture " in *" privileged=false "*) ;; *) unsafe "it runs privileged; it must not ($posture)" ;; esac
case " $posture " in *" drop=ALL "*) ;; *) unsafe "not every capability is dropped ($posture)" ;; esac
case " $posture " in *" add= "*) ;; *) unsafe "it has added capabilities; it must have none ($posture)" ;; esac
[ "$(docker inspect "$name" --format '{{len .HostConfig.Sysctls}}')" = 0 ] || unsafe "it has sysctls set; it must have none"
nnp=0
IFS=, read -ra security_opts <<<"${posture##*opts=}"
for o in "${security_opts[@]}"; do
  case "$o" in no-new-privileges|no-new-privileges:true|no-new-privileges=true) nnp=1 ;; esac
done
[ "$nnp" -eq 1 ] || unsafe "no-new-privileges is not set ($posture)"
devices="$(docker inspect "$name" --format '{{range .HostConfig.Devices}}{{.PathOnHost}}:{{.PathInContainer}} {{end}}')"
[ -z "${devices// /}" ] || unsafe "it has devices '${devices}'; it must have none"
say "Private: Docker publishes 127.0.0.1:$web_port and $dns_bind:$host_dns (TCP and UDP) only, IPv4 and IPv6 listeners checked; own network $network, shared with nothing."
[ "$ingress_waived" -eq 0 ] || say "WARNING: DNS is published WITHOUT the reviewed ingress filter, because you set HOMELAB_ADGUARD_NO_INGRESS_FILTER. A host on the home network that routes to $ts_ip through the Lenovo may be able to reach it."
say "Least privilege: not privileged, every capability dropped and none added, no sysctls, no-new-privileges, no devices."

mount_set="$(docker inspect "$name" --format '{{range .Mounts}}{{.Type}}:{{.Destination}} {{end}}')"
[ "$mount_set" = "volume:/data " ] || unsafe "it has mounts other than its data volume ($mount_set); nothing else may be mounted"
mounts="$(docker inspect "$name" --format '{{range .Mounts}}{{.Source}} {{end}}')"
[[ $mounts != *docker.sock* ]] || unsafe "the Docker socket is mounted; it must not be"
ids_in="$(docker exec "$name" id -u):$(docker exec "$name" id -g)"
[ "$ids_in" = "$run_uid:$run_uid" ] || unsafe "it runs as $ids_in, not AdGuard's own user $run_uid:$run_uid"

pinned="$(grep -oE 'sha256:[0-9a-f]{64}' "$here/compose.yml" | head -1)"
image_id="$(docker inspect "$name" --format '{{.Image}}')"
digests="$(docker image inspect "$image_id" --format '{{join .RepoDigests " "}}')"
case "$digests" in
  *"$pinned"*) say "Image: the pinned digest ${pinned:0:19}..." ;;
  *) fail "the running image ($digests) is not the pinned digest $pinned." ;;
esac
policy="$(docker inspect "$name" --format '{{.HostConfig.RestartPolicy.Name}}')"
[ "$policy" = "no" ] || unsafe "restart policy is '$policy', expected no (Docker must not start it before Tailscale has its address)"
say "Restart policy: no. At boot it is started by homelab-adguard.service once Tailscale has $ts_ip (README.md, \"Start at boot\"); without that unit it stays stopped after a reboot."
[ "$(data_volume)" = "$volume" ] || fail "its data is not on volume $volume."
docker exec "$name" test -w /data || fail "it cannot write to its data volume (/data)."
say "Docker socket: not mounted. Host folders: none. User: $ids_in (no account on this machine). Data volume $volume: writable."
(umask 077 && printf '%s\n' "$volume" > "$state_dir/data-volume" && printf '%s\n' "$run_uid" > "$state_dir/uid" && printf '%s\n' "$ts_ip" > "$state_dir/ts-ip")
[ "$mode" != "--apply-seed" ] || (umask 077 && printf '%s\n' "$device" > "$state_dir/test-device")
# Installed and verified: from here on a refusal leaves the working install in place.
trap - EXIT

cfg="$(config_text)"
account="$(account_of "$cfg")"
case "$account" in
  needed) say "Admin account: not created yet (AdGuard is showing its first-run wizard, on loopback only)." ;;
  ready) say "Admin account: exists." ;;
  *) emergency_stop || true; fail "AdGuard's config is $account after it started; it was stopped. Restore a backup (README.md)." ;;
esac
if [ "$account" = "ready" ]; then
  if check_seeded "$cfg"; then
    say "Upstream DNS: the reviewed encrypted set only ($(dns_list "$cfg" upstream_dns | tr '\n' ' ')), no upstream file, no fallbacks."
    say "Who it answers: $(dns_list "$cfg" allowed_clients | tr '\n' ' ')only."
  else
    say "NOT the reviewed DNS config: $seed_msg. Run --apply-seed."
  fi
  if docker exec "$name" nslookup -port=$dns_port example.com 127.0.0.1 >/dev/null 2>&1; then say "Self-test lookup (example.com, from inside): answered."
  else say "WARNING: the self-test lookup did not answer (upstreams unreachable, or DNS not started). Check: sudo docker logs $name"; fi
fi

# ---- Tailscale Serve for the admin page: one exact address, parsed as JSON, never a port-wide change we did not make ----
if [ "$mode" = "--serve" ]; then
  [ "$account" = "ready" ] || fail "make AdGuard's admin account first; not published."
  py() { python3 -I "$here/serve-json.py" "$@"; }
  raw_before="$(tailscale serve status --json)" || fail "could not read Tailscale Serve's setup (is Tailscale running?). Not published."
  self="$(tailscale status --json 2>/dev/null | py host)" || fail "could not read this machine's tailnet name from Tailscale. Not published."
  hostport="$self:$serve_port"
  proxy="http://127.0.0.1:$web_port"
  if py funnel <<<"$raw_before"; then fail "Tailscale Funnel is on for this machine, so the admin page is not published and nothing was changed. Switch Funnel off first."; fi
  slot="$(py slot "$hostport" "$serve_port" "$proxy" <<<"$raw_before")" || fail "Tailscale Serve's setup could not be read; not published, nothing changed."
  case "$slot" in
    ours) say "Already published to your tailnet at $hostport; nothing changed."; tailscale serve status; exit 0 ;;
    taken) fail "port $serve_port on Tailscale Serve is already used by something else; it was not changed. Check 'tailscale serve status'." ;;
    free) ;;
    *) fail "Tailscale Serve's setup could not be understood; not published, nothing changed." ;;
  esac
  saved_dir="${HOMELAB_ADGUARD_SERVE_BACKUP_DIR:-/var/backups/homelab-adguard}" # changed only by the tests
  saved="$saved_dir/tailscale-serve-before-$(date -u +%Y%m%dT%H%M%SZ).json"
  (umask 077 && mkdir -p "$saved_dir" && printf '%s\n' "$raw_before" > "$saved")
  say "Saved the current Tailscale Serve setup to $saved."
  # Withdraw only the exact entry this run just published (the port was free a moment ago, so it is this run's alone),
  # and only if it is still exactly that; otherwise say so and touch nothing.
  withdraw() {
    local now
    now="$(tailscale serve status --json 2>/dev/null || true)"
    if [ "$(py slot "$hostport" "$serve_port" "$proxy" <<<"$now" 2>/dev/null || true)" = ours ]; then
      tailscale serve --https="$serve_port" off || { say "WARNING: could not withdraw $hostport. Withdraw it now: sudo tailscale serve --https=$serve_port off"; return 1; }
      say "Withdrew $hostport (the address this run published)."
    else
      say "WARNING: $hostport is not exactly what this run published, so it was NOT withdrawn. Check 'tailscale serve status' against $saved."
    fi
  }
  tailscale serve --bg --https="$serve_port" "$proxy" || { withdraw || true; fail "tailscale serve did not publish the admin page. Check 'tailscale serve status' against the copy saved in $saved."; }
  after="$(tailscale serve status --json)" || { withdraw || true; fail "could not read Tailscale Serve's setup back after publishing. Check 'tailscale serve status'."; }
  if py funnel <<<"$after"; then withdraw || true; fail "Tailscale Funnel is on for this machine, so the admin page was not published."; fi
  if ! py delta "$saved" "$hostport" "$serve_port" "$proxy" <<<"$after"; then
    withdraw || true
    fail "Tailscale Serve's setup after publishing is not the setup before plus exactly $hostport. The setup before is saved in $saved; see README.md, \"If a Serve address goes missing\"."
  fi
  say "Published to your tailnet only (existing addresses kept, checked as JSON): $hostport"
  tailscale serve status
  say "Limit who can reach port $serve_port with your tailnet access rules (grants) to your own devices."
fi

say ""
case "$account" in
  needed) say "Done, admin-only. Next: open http://localhost:$web_port through your SSH session, make the admin account (web port 3000 and DNS port 5353, both set explicitly in the wizard), check the login page loads, then run --apply-seed." ;;
  ready)
    if [ "$dns_mode" = on ]; then
      say "Done. Point ONE device ($device) at $ts_ip as its DNS server (README.md, \"Point one device at it\"), then run --check-clients. Nothing else uses it; the household's DNS is untouched."
    else
      say "Done: DNS is on loopback only, not on the Tailscale address. To move it: $dns_why."
    fi ;;
esac
