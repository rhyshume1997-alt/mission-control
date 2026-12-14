#!/usr/bin/env bash
# For one to five named devices use HOMELAB_ADGUARD_CLIENTS (NAMED-CLIENTS.md).
# Legacy pilot for ONE device over
# Tailscale, then proves it is up, pinned and private. Run it yourself from the repository folder, connected with:
#   For a new Lenovo install pass HOMELAB_ADGUARD_WEB_PORT=3010 after sudo. Default host port elsewhere is 3000.
#   ssh -L 3010:127.0.0.1:3010 <lenovo>
#
#   sudo HOMELAB_ADGUARD_WEB_PORT=3010 deploy/homelab/adguard/install.sh
#                      install (or re-check) and verify. Admin page AND DNS on LOOPBACK only. Then open
#                      http://localhost:3010 on the desktop (through that SSH session) and make the admin account in
#                      AdGuard's first-run wizard, setting its web port to 3000 and its DNS port to 5353 yourself
#                      (an unprivileged port inside the container; Docker maps the host's 53 onto it). On a first run (no
#                      AdGuardHome.yaml yet) this script itself starts a ONE-OFF setup container for that wizard, because
#                      AdGuard refuses its very first launch unless it is root: root, every capability dropped but
#                      DAC_OVERRIDE, selected host port published on 127.0.0.1 ONLY, no DNS port published. It waits for you to finish the
#                      wizard, stops and removes that container, and only then starts the hardened one (user 10060, no
#                      capabilities) from the saved settings. If AdGuardHome.yaml already exists the wizard is skipped.
#   sudo HOMELAB_ADGUARD_TEST_DEVICE=<100.x address of the one test device> deploy/homelab/adguard/install.sh --apply-seed
#                      after the wizard: writes dns-seed.yaml's encrypted upstream resolvers into AdGuard's config, clears
#                      every other resolver setting, limits who AdGuard answers to that one device, reads the result back
#                      with the typed checker and puts the old file back if it is not exactly the reviewed one.
#   sudo HOMELAB_ADGUARD_TEST_DEVICE=<100.x> deploy/homelab/adguard/install.sh --confirm-grant
#                      records that YOU have applied the Tailscale grant (tailnet-grants.example.hujson) and checked that
#                      an unauthorised device cannot reach port 53 (README.md, "Design notes"). Changes nothing else.
#   sudo HOMELAB_ADGUARD_TEST_DEVICE=<100.x> deploy/homelab/adguard/install.sh --check-clients
#                      the only way DNS reaches the Tailscale address: after the config, direct-routing and grant checks it
#                      publishes DNS there FOR THIS CHECK, asks you to look up a random name from the test device, finds
#                      that exact query in AdGuard's query log and confirms it came from the device's own address. It then
#                      stores short-lived evidence bound to this container, volume, device and address. If anything fails
#                      it puts DNS back on loopback.
#   sudo deploy/homelab/adguard/install.sh --validate
#                      read-only: could the container start as it is? (the same validator boot.sh runs)
#   sudo deploy/homelab/adguard/install.sh --serve   publish the admin page to your tailnet only, at
#                                                    https://<lenovo>:4443, refused unless the shared gate passes
#   sudo deploy/homelab/adguard/install.sh --stop    stop it; the container and its data are kept. Put the test device
#                                                    back to normal DNS FIRST (README.md): a stopped resolver answers nothing.
#
# There is ONE validator (validate.sh), used here, by boot.sh and by the rollback after a failed seed. It fails closed and
# checks: the exact saved port bindings (loopback, or exactly the current Tailscale address), the typed config, Docker's
# direct-routing protection (the running daemon's real settings), the restart policy ("no"), and, for a Tailscale binding,
# your confirmed grant and fresh client-source evidence. There is no waiver. This script never adds, changes or removes a
# firewall rule, a Docker daemon setting, a systemd unit or a Tailscale policy.
#
# It sets no password and holds no secret. An existing config is checked BEFORE AdGuard starts: unreadable, or with no
# admin user (an admin page with no login), it is refused. Only a genuinely fresh first run (no config) may start without
# one, and only after Tailscale Serve's setup was parsed and explicitly shows nothing proxying to the selected loopback port.
#
# What it touches is tracked by immutable id: only a container and network that carry the homelab.owner label are ever
# stopped, and only what this very run created is removed after a failure; a container this run started or replaced is
# stopped (and checked) after a failure or signal. The data volume is in no removal path. One run at a time (a lock file).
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
# Serve and never undoes a Serve change by port.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
name=adguard-adguard-1
network=adguard_adguard
owner_label=mission-control-homelab-adguard
default_volume=adguard_adguard-data
dns_port=5353 # AdGuard's DNS port INSIDE the container: unprivileged, so nothing needs a capability to bind it
host_dns=53   # the host's DNS port, mapped onto it by compose.dns.yml
serve_port=4443 # Mission Control has Serve's default HTTPS port (443), Uptime Kuma 3443, Jellyfin 8920, n8n 5443
evidence_days=7
say() { printf '%s\n' "$*"; }
fail() { printf 'STOPPED: %s\n' "$*" >&2; exit 1; }

[ "$#" -le 1 ] || fail "too many options (use --apply-seed, --confirm-grant, --check-clients, --validate, --serve or --stop)"
mode="${1:-}"
case "$mode" in ""|--apply-seed|--serve|--stop|--check-clients|--confirm-grant|--validate) ;; *) fail "unknown option: $mode (use --apply-seed, --confirm-grant, --check-clients, --validate, --serve or --stop)" ;; esac
[ "$(id -u)" -eq 0 ] || fail "run it with sudo (Docker needs it on this machine)."
for tool in docker ss curl getent grep sed awk flock python3 ps; do command -v "$tool" >/dev/null || fail "$tool is not installed."; done
docker compose version >/dev/null 2>&1 || fail "the Docker Compose plugin is not installed."

state_dir="${HOMELAB_ADGUARD_STATE_DIR:-/etc/homelab-adguard}" # changed only by the tests; holds no secret
(umask 022 && mkdir -p "$state_dir") || fail "could not create $state_dir; nothing was changed."
exec 9>"$state_dir/lock"
flock -n 9 || fail "another run of this script is in progress (lock $state_dir/lock); nothing was changed."
source "$here/validate.sh"

ids="$(cid_of)" || fail "Docker did not answer (docker ps failed); nothing was changed."
net_ids="$(nid_of)" || fail "Docker did not answer (docker network ls failed); nothing was changed."
initial_ids="$ids"; initial_nets="$net_ids"
existed=0
[ -z "$ids" ] || existed=1
# Only what this script made is ever touched: the container must carry the compose project and the owner label, the
# network the owner label. Anything else with the same name is somebody else's.
if [ "$existed" -eq 1 ]; then
  owned_ct "$ids" || fail "a container named $name exists that this script did not make (no homelab.owner label); it was not touched."
fi
if [ -n "$net_ids" ]; then
  owned_net "$net_ids" || fail "a Docker network named $network exists that this script did not make (no homelab.owner label); it was not touched."
fi
data_volume() { docker inspect "$(cid_of)" --format '{{range .Mounts}}{{if eq .Destination "/data"}}{{.Name}}{{end}}{{end}}'; }
in_use=""
[ "$existed" -eq 0 ] || in_use="$(data_volume)"

# Stop the container (by its verified id) and check it really stopped; say plainly if it did not.
emergency_stop() {
  local id still
  id="$(cid_of 2>/dev/null || true)"
  if [ -z "$id" ]; then say "AdGuard is stopped (checked): there is no container."; return 0; fi
  if ! owned_ct "$id"; then say "WARNING: $name does not carry this script's labels; it was not touched."; return 1; fi
  docker stop "$id" >/dev/null 2>&1 || true
  still="$(docker ps -q --no-trunc --filter "id=$id" 2>/dev/null || echo unknown)"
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

load_web_port
if { [ "$existed" -eq 1 ] || [ -e "$state_dir/data-volume" ]; } && ! web_record_matches; then
  fail "existing installation has no matching web-port record (legacy default 3000)"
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

# A single legacy device or an explicit ordered list. Never merge inputs.
recorded_device=""
if [ -f "$state_dir/test-device" ]; then recorded_device="$(cat "$state_dir/test-device")"; fi
batch=0
if [ -n "${HOMELAB_ADGUARD_CLIENTS+x}" ]; then
  [ -n "$HOMELAB_ADGUARD_CLIENTS" ] && [ -z "${HOMELAB_ADGUARD_TEST_DEVICE:-}" ] || fail "give one non-empty client list only"
  device="$HOMELAB_ADGUARD_CLIENTS"
  batch=1
else
  device="${HOMELAB_ADGUARD_TEST_DEVICE:-$recorded_device}"
  if [[ $device == *,* ]]; then
    [ -z "${HOMELAB_ADGUARD_TEST_DEVICE:-}" ] || fail "use HOMELAB_ADGUARD_CLIENTS for lists"
    batch=1
  fi
fi
if [ -n "$device" ]; then
  cfgpy clients --device "$device" --ts "$ts_ip" </dev/null || fail "invalid Tailscale client list or Lenovo's own address. Nothing was changed."
fi
IFS=, read -ra clients <<< "$device"
for m in --apply-seed --confirm-grant --check-clients; do
  [ "$mode" != "$m" ] || [ -n "$device" ] \
    || fail "say which ONE device may use AdGuard, by its Tailscale address: sudo HOMELAB_ADGUARD_TEST_DEVICE=<100.x.y.z> $0 $m. Nothing was changed."
done

if [ "$mode" = "--confirm-grant" ]; then
  (umask 077 && printf '%s %s %s\n' "$device" "$ts_ip" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" > "$state_dir/grant-confirmed")
  say "Recorded: you have confirmed that the Tailscale access rules let ONLY $device reach $ts_ip on port 53 (TCP and UDP), and that an"
  say "unauthorised device's attempt timed out rather than being refused (README.md, \"Design notes\"). Nothing else was changed."
  setting=HOMELAB_ADGUARD_TEST_DEVICE
  if [ "$batch" = 1 ]; then setting=HOMELAB_ADGUARD_CLIENTS; fi
  say "This is your statement, not something this script can see. Next: sudo $setting=$device $0 --check-clients"
  exit 0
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
pinned_digest="$(grep -oE 'sha256:[0-9a-f]{64}' "$here/compose.yml" | head -1 || true)"
[ -n "$pinned_digest" ] || fail "compose.yml names no digest; nothing was changed."
run_image=homelab-adguard:v1.0.1-nocap # the pinned image with its binary's file capability removed (image/Dockerfile); compose.nocap.yml
wizard_name=adguard-setup-oneoff
wizard_wait="${HOMELAB_ADGUARD_WIZARD_WAIT:-1800}" # seconds to wait for the wizard; changed only by the tests
[[ $wizard_wait =~ ^[0-9]{1,6}$ ]] || fail "HOMELAB_ADGUARD_WIZARD_WAIT must be a number of seconds; nothing was changed."
wizard_started=0
docker image inspect "$image" >/dev/null 2>&1 || docker pull -q "$image" >/dev/null \
  || fail "could not download the pinned image $image (is the Lenovo online?); nothing was changed."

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
. "$here/../../restore-guard.sh"
rg_usable "$volume" || fail "volume $volume was made by a restore that is not complete; nothing was changed."

# ---- Reading AdGuard's config (the typed checker in config-check.py) ----
cfg="$(config_text)"
account="$(account_of "$cfg")"
port_note=""
seed_msg=""

if [ "$mode" = "--validate" ]; then
  V_VERBOSE=1 v_start_gate && exit 0
  exit 1
fi

# Refuse BEFORE anything starts. A running container with such a config is stopped (and checked).
refuse_config() { if [ "$existed" -eq 1 ]; then emergency_stop || true; fi; fail "$1 Nothing was started or changed."; }
case "$account" in
  open) refuse_config "AdGuard's config has no admin user, so its admin page would have no login. Restore a backup or redo the wizard." ;;
  unknown) refuse_config "AdGuard's settings could not be read or understood safely, so the admin account cannot be confirmed." ;;
  ready)
    config_ports_ok "$cfg" || refuse_config "AdGuard's own settings say '$port_note', not the admin page on port 3000 and DNS on port $dns_port inside the container. Set them in the admin page (Settings, DNS settings and General settings)."
    ;;
  needed)
    case "$mode" in
      --apply-seed) fail "make the admin account first (http://localhost:$web_port through your SSH session, AdGuard's first-run wizard), then run --apply-seed. Nothing was changed." ;;
      --serve) fail "make AdGuard's admin account first (http://localhost:$web_port through your SSH session), then run --serve again. Not published." ;;
      --check-clients) fail "make AdGuard's admin account first, then --apply-seed; nothing to check. Nothing was changed." ;;
    esac
    # A fresh wizard has no login yet: it may start only if Serve's setup was PARSED and explicitly shows nothing proxying
    # to the selected loopback port. An unreadable or unparsable answer is a refusal, never "nothing there".
    sj="$(tailscale serve status --json 2>/dev/null)" || refuse_config "Tailscale Serve's setup could not be read, so it cannot be confirmed that nothing proxies to 127.0.0.1:$web_port (the wizard has no login yet)."
    rc=0; hits="$(python3 -I "$here/serve-json.py" proxies "http://127.0.0.1:$web_port" "http://localhost:$web_port" <<<"$sj")" || rc=$?
    case "$rc" in
      0) refuse_config "Tailscale Serve already proxies to 127.0.0.1:$web_port ($hits); the first-run wizard has no login, so it must not be reachable that way." ;;
      1) ;;
      *) refuse_config "Tailscale Serve's setup could not be parsed, so it cannot be confirmed that nothing proxies to 127.0.0.1:$web_port (the wizard has no login yet)." ;;
    esac
    ;;
esac
m="$(direct_routing_msg)"
[ -z "$m" ] || refuse_config "$m."

# ---- Where should DNS be published? Loopback, unless this container already has valid, current evidence. ----
dns_mode=loopback; dns_why=""; dns_bind=127.0.0.1; probing=0
decide_dns() {
  local cur sb
  dns_mode=loopback; dns_why=""; probing=0
  if [ "$account" != "ready" ]; then dns_why="the admin account does not exist yet"; return 0; fi
  if ! check_seeded "$cfg"; then dns_why="the config is not the reviewed one: $seed_msg. Run --apply-seed"; return 0; fi
  if [ "$mode" = "--check-clients" ]; then
    grant_ok || fail "you have not confirmed the Tailscale grant for $device and $ts_ip. Apply tailnet-grants.example.hujson, check an unauthorised device cannot reach port 53, then run --confirm-grant. Nothing was changed."
    dns_mode=on; probing=1; return 0
  fi
  cur="$(cid_of)"
  sb=""; [ -z "$cur" ] || sb="$(saved_bindings "$cur" 2>/dev/null || true)"
  if [[ $sb == *"$dns_port/tcp=$ts_ip:"* ]]; then
    if ! grant_ok; then dns_why="the Tailscale grant is not confirmed for $device and $ts_ip (--confirm-grant); DNS is put back on loopback"
    elif ! evidence_ok "$cur"; then dns_why="its client-source evidence is missing, expired or for another container, volume or device (--check-clients); DNS is put back on loopback"
    else dns_mode=on; fi
  else dns_why="DNS is not on the Tailscale address yet: --confirm-grant, then --check-clients (README.md, \"Design notes\")"; fi
}
set_bind() { if [ "$dns_mode" = on ]; then dns_bind="$ts_ip"; else dns_bind=127.0.0.1; fi; }
if [ "$mode" = "--apply-seed" ]; then dns_why="decided after the seed is written"; else decide_dns; set_bind; fi
[ "$mode" != "--check-clients" ] || [ "$dns_mode" = on ] || fail "$dns_why. Nothing was changed."

# ---- Ports: what is listening. Each probe is checked on its own; a failed inspection stops the run. ----
started=0
# A failed inspection is never "nothing listening": it stops the run, and takes AdGuard down if it is already running.
probe_failed() { if [ "$started" -eq 1 ]; then take_down=1; fi; fail "$1 (ss failed), so the listeners could not be checked."; }
probe() {
  tcp53="$(ss -ltnH "sport = :$host_dns")" || probe_failed "could not inspect TCP listeners on port $host_dns"
  udp53="$(ss -lunH "sport = :$host_dns")" || probe_failed "could not inspect UDP listeners on port $host_dns"
  tcp_web="$(ss -ltnH "sport = :$web_port")" || probe_failed "could not inspect listeners on port $web_port"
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
  [ -z "$tcp_web" ] || fail "something else already listens on port $web_port; nothing was changed."
fi

if [ "$existed" -eq 1 ]; then
  web_slot "$ids" || fail "admin port $web_port occupied, mismatched or unreadable; nothing was changed."
fi

# ---- Compose, created resources, cleanup ----
set_compose() {
  compose=(docker compose -f "$here/compose.yml" -f "$here/compose.nocap.yml" -f "$here/compose.dns.yml")
  set_bind
  export HOMELAB_ADGUARD_DNS_BIND="$dns_bind"
}
set_compose
created_c=""; created_n=""; touched=""; take_down=0; stopped_for_seed=0; seed_swapped=0; seed_stamp=""; safe_state=0
# Record, by immutable id, the container and network this invocation made or replaced. Only resources that carry the
# owner label are ever recorded. A container that did not exist when the run began and was made by it is "created"; one that
# already existed and was started, replaced or restarted by it is only "touched" (stopped, never removed, after a failure).
record_touched() {
  local id n
  id="$(cid_of 2>/dev/null || true)"
  if [ -n "$id" ] && owned_ct "$id"; then
    case " $touched " in *" $id "*) ;; *) touched="$touched $id" ;; esac
    if [ "$existed" -eq 0 ]; then created_c="$id"; fi
  fi
  n="$(nid_of 2>/dev/null || true)"
  if [ -n "$n" ] && owned_net "$n"; then
    case " $initial_nets " in *" $n "*) ;; *) created_n="$n" ;; esac
  fi
}
restore_seed() {
  docker run --rm --network none --user "$run_uid:$run_uid" --cap-drop ALL --security-opt no-new-privileges:true --read-only \
    -v "$volume":/data --entrypoint sh "$image" -c 'cp -p "/data/conf/AdGuardHome.yaml.before-seed-$1" /data/conf/AdGuardHome.yaml' sh "$seed_stamp" >/dev/null 2>&1 \
    && say "The settings AdGuard had before the seed were put back." || say "WARNING: could not put the previous settings back; the copy is conf/AdGuardHome.yaml.before-seed-$seed_stamp in the volume."
}
# After a failure: remove only what this run created, by id (verified); stop, by id, any container this run started or
# replaced; never the data volume, never a project-wide "down". A container this run stopped to change its settings is
# started again only if the shared validator passes with the previous settings put back.
cleanup() {
  status=$?
  if [ "$status" -ne 0 ]; then
    if [ "$wizard_started" -eq 1 ]; then remove_wizard || true; fi
    record_touched
    if [ -n "$created_c" ] && owned_ct "$created_c"; then
      docker rm -f "$created_c" >/dev/null 2>&1 || true
      if [ -z "$(docker ps -a -q --no-trunc --filter "id=$created_c" 2>/dev/null || echo unknown)" ]; then say "Removed the container this run created ($created_c)."
      else
        docker stop "$created_c" >/dev/null 2>&1 || true
        say "WARNING: could not remove the container this run created ($created_c); it was stopped if possible. See: sudo docker ps -a"
      fi
    fi
    if [ -n "$created_n" ] && owned_net "$created_n"; then
      if docker network rm "$created_n" >/dev/null 2>&1; then say "Removed the network this run created ($created_n)."
      else say "The network this run created ($created_n) could not be removed; it is empty and harmless."; fi
    fi
    if [ -n "$created_c" ] || [ -n "$created_n" ]; then say "The data volume is kept (it is never removed)."
    elif [ "$safe_state" -eq 0 ] && { [ "$take_down" -eq 1 ] || [ "$started" -eq 1 ]; }; then
      emergency_stop || true
      say "The container and its network are kept, with the data volume."
    elif [ "$stopped_for_seed" -eq 1 ]; then
      [ "$seed_swapped" -eq 0 ] || restore_seed
      if gate_out="$(v_start_gate)"; then
        docker start "$(cid_of)" >/dev/null 2>&1 && say "Started AdGuard again with the settings it had before." \
          || say "WARNING: AdGuard is stopped and could not be started. Recheck with install.sh --validate before retrying install.sh."
      else
        say "AdGuard was left STOPPED: the shared validator refused to start it as it is:"; say "$gate_out"
      fi
    fi
  fi
  exit "$status"
}
trap cleanup EXIT
# An interrupt (Ctrl-C, a dropped SSH session, kill) runs the same cleanup. Every state this script leaves behind is
# private anyway: the admin page and DNS are on loopback until every check has passed.
trap 'exit 130' INT HUP TERM

exposed() { take_down=1; stopped_for_seed=0; fail "$1; taking AdGuard down so nothing stays exposed (its data volume is kept)."; }
unsafe() { take_down=1; stopped_for_seed=0; fail "$1; taking AdGuard down so it does not keep running like that (its data volume is kept)."; }
expected_bindings() {
  echo "3000/tcp=127.0.0.1:$web_port"
  echo "$dns_port/tcp=$dns_bind:$host_dns"; echo "$dns_port/udp=$dns_bind:$host_dns"
}
check_bindings() {
  local want got b need
  web_record_matches || unsafe "the recorded web-port changed"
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

# The pinned image's binary carries a file capability (cap_net_bind_service) that makes it fail to start at all once every
# capability is dropped ("operation not permitted"; seen on a real Docker). image/Dockerfile rewrites the binary without it,
# from the same pinned digest (recorded in the image's label). Built here, once; proven to start as AdGuard's user with nothing.
ensure_run_image() {
  local base
  base="$(docker image inspect "$run_image" --format '{{index .Config.Labels "homelab.base-digest"}}' 2>/dev/null || true)"
  if [[ $base != *"$pinned_digest"* ]]; then
    say "Building the no-capability copy of the pinned image ($run_image; no network, no packages)..."
    docker build -q -t "$run_image" "$here/image" >/dev/null || fail "could not build $run_image from image/Dockerfile; nothing was started."
  fi
  docker run --rm --network none --user "$run_uid:$run_uid" --cap-drop ALL --security-opt no-new-privileges:true --read-only \
    --entrypoint /opt/adguardhome/AdGuardHome "$run_image" --version >/dev/null 2>&1 \
    || fail "$run_image does not start as user $run_uid with every capability dropped; nothing was started."
}
# Remove the one-off setup container, but only one that carries this script's owner label.
remove_wizard() {
  local id
  id="$(docker ps -a -q --no-trunc --filter "name=^${wizard_name}\$" 2>/dev/null || true)"
  [ -n "$id" ] || return 0
  if [ "$(docker inspect "$id" --format '{{index .Config.Labels "homelab.owner"}}' 2>/dev/null)" != "$owner_label" ]; then
    say "WARNING: a container named $wizard_name exists that this script did not make; it was not touched."
    return 1
  fi
  docker stop "$id" >/dev/null 2>&1 || true
  docker rm -f "$id" >/dev/null 2>&1 || true
  [ -z "$(docker ps -a -q --no-trunc --filter "id=$id" 2>/dev/null || echo unknown)" ] || { say "WARNING: could not remove $wizard_name; remove it by hand: sudo docker rm -f $wizard_name"; return 1; }
}
# AdGuard refuses its very first launch unless it is root ("you must run it as administrator"), and no-new-privileges stops a
# file capability helping, so the first-run wizard cannot run in the hardened container. This one-off container is the only
# thing that runs as root: every capability dropped except DAC_OVERRIDE (it writes into a volume handed to another user), port
# 3000 published at the selected host port on 127.0.0.1 ONLY (never 0.0.0.0), no DNS port published at all, its own network, bounded memory, CPU and processes.
# It lives only until you finish the wizard.
run_wizard() {
  local waited=0 got=needed
  say "First run: AdGuard has no settings yet, so there is no admin account. Starting its ONE-OFF setup container (root, one capability, port $web_port on 127.0.0.1 only)..."
  remove_wizard || fail "could not clear an old setup container; nothing was started."
  web_record_matches && web_slot "" || fail "wizard port $web_port occupied, mismatched or unreadable."
  wizard_started=1
  docker run -d --name "$wizard_name" --label "homelab.owner=$owner_label" --label homelab.wizard=1 --network "$network" \
    -p "127.0.0.1:$web_port:3000" --user 0:0 --cap-drop ALL --cap-add DAC_OVERRIDE --security-opt no-new-privileges:true \
    --memory 512m --cpus 1 --pids-limit 256 -v "$volume":/data "$run_image" --no-check-update -c /data/conf/AdGuardHome.yaml -w /data/work >/dev/null \
    || fail "could not start the setup container; nothing was kept."
  local published
  published="$(docker inspect "$wizard_name" --format '{{range $p, $b := .NetworkSettings.Ports}}{{range $b}}{{$p}}={{.HostIp}}:{{.HostPort}} {{end}}{{end}}')" \
    && [ "${published% }" = "3000/tcp=127.0.0.1:$web_port" ] || fail "unexpected setup container binding; removing it."
  say "Now open http://localhost:$web_port on the desktop (through your SSH session) and finish AdGuard's wizard: admin page on port 3000, DNS on port $dns_port (NOT 53), then an admin name and a password. I wait up to $((wizard_wait / 60)) minutes."
  while :; do
    cfg="$(config_text)"; got="$(account_of "$cfg")"
    [ "$got" = needed ] || break
    [ "$waited" -lt "$wizard_wait" ] || { remove_wizard || true; fail "the wizard was not finished within $((wizard_wait / 60)) minutes; the setup container was removed and the data volume kept. Run this script again to start over."; }
    sleep 3; waited=$((waited + 3))
  done
  [ "$got" = ready ] || fail "the wizard left settings that could not be read safely ($got); the setup container was removed. Restore a backup or start over."
  config_ports_ok "$cfg" || fail "the wizard saved ports '$port_note', not the admin page on 3000 and DNS on $dns_port inside the container; the setup container was removed. Run this script again and set them in the wizard."
  say "The wizard is finished: the admin account exists. Stopping and removing the setup container..."
  remove_wizard || fail "the setup container could not be removed; nothing else was started."
  wizard_started=0
}

hand_volume() {
  # Hand the data volume to AdGuard's user before it starts: a one-off root container of the same pinned image, no network,
  # only the capabilities chown, mkdir and reading any folder need, never following a link.
  own='u="$1"; mkdir -p /data/conf /data/work; n=$(find /data \( ! -user "$u" -o ! -group "$u" \) | wc -l); [ "$n" -eq 0 ] || chown -hR "$u:$u" /data; echo "$n"'
  handed="$(docker run --rm --network none --user 0:0 --cap-drop ALL --cap-add CHOWN --cap-add DAC_READ_SEARCH --cap-add DAC_OVERRIDE \
    --security-opt no-new-privileges:true --read-only -v "$volume":/data --entrypoint sh "$image" -c "$own" sh "$run_uid")" \
    || fail "could not hand volume $volume to AdGuard's user $run_uid."
  if [[ $handed =~ ^[0-9]+$ ]] && [ "$handed" -gt 0 ]; then say "Data volume $volume: $handed entries handed to AdGuard's user $run_uid."
  else say "Data volume $volume: already AdGuard's user $run_uid's."; fi
}
ensure_run_image
say "Creating AdGuard's network, volume and container from the pinned image (not started yet)..."
# Persist before creating either container, including an interrupted wizard.
if [ ! -e "$state_dir/web-port" ]; then
  (umask 077 && set -C && printf '%s\n' "$web_port" > "$state_dir/web-port") || fail "could not record the admin port."
fi
web_record_matches || fail "recorded web-port changed; nothing started."
"${compose[@]}" up --no-start
record_touched
m="$(direct_routing_msg)"
[ -z "$m" ] || fail "$m. Nothing was started."
if [ "$mode" = "" ] && [ "$account" = needed ] && [ "${HOMELAB_ADGUARD_WIZARD:-}" != skip ]; then
  hand_volume # the wizard needs /data/conf and /data/work to exist
  run_wizard
  account=ready; decide_dns; set_compose
fi
hand_volume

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
  {
    printf 'upstream_dns_file: ""\nfallback_dns:\nallowed_clients:\n'
    printf '  - %s\n' "${clients[@]}" 127.0.0.1 ::1
  } >> "$frag.new"
  chmod 644 "$frag.new"
  mv -f "$frag.new" "$frag"
  seed_stamp="$(date -u +%Y%m%dT%H%M%SZ)"
  if [ -n "$(docker ps -q --no-trunc --filter "name=^${name}\$")" ]; then docker stop "$(cid_of)" >/dev/null; fi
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
    -v "$volume":/data -v "$here/seed-patch.awk":/tmp/seed.awk:ro -v "$here/seed-list.awk":/tmp/list.awk:ro -v "$frag":/tmp/frag:ro --entrypoint sh "$image" -c "$patch" sh "$seed_stamp" \
    || fail "could not write the DNS seed into AdGuard's settings (the edit or its read-back failed); they are unchanged."
  seed_swapped=1
  say "DNS seed written and read back: encrypted upstreams only (dns-seed.yaml), no upstream file, no fallbacks, and AdGuard answers only $device. The settings it replaced are kept in the volume as conf/AdGuardHome.yaml.before-seed-$seed_stamp."
  # The typed checker (the same one every other gate uses) must agree with the read-back, or the old file goes back.
  cfg="$(config_text)"
  account="$(account_of "$cfg")"
  [ "$account" = "ready" ] || fail "after the seed the admin account could not be confirmed ($account); the previous settings are being put back."
  check_seeded "$cfg" || fail "after the seed the config is still not the reviewed one: $seed_msg; the previous settings are being put back."
  decide_dns
  set_compose
fi

check_web_start() {
  local id
  web_record_matches && id="$(cid_of)" && [ -n "$id" ] && owned_ct "$id" && web_slot "$id"
}
check_web_start || fail "admin port $web_port occupied, mismatched or unreadable before start."
say "Starting AdGuard Home (admin page on loopback; DNS on $dns_bind$([ "$dns_mode" = on ] || echo ", loopback only"))..."
seed_swapped=0; stopped_for_seed=0
started=1
"${compose[@]}" up -d
record_touched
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
[ -z "$other" ] || exposed "port $host_dns is listened on beyond what is allowed ($(tr '\n' ' ' <<<"$other"))"
say "DNS: host port $host_dns (TCP and UDP) on $dns_bind only, onto AdGuard's port $dns_port; listening: $({ addrs "$tcp53"; addrs "$udp53"; } | grep -E "^($ts_re|127\.0\.0\.1):$host_dns\$" | sort -u | tr '\n' ' ' || true)(systemd-resolved's own loopback stub is untouched)"
[ "$dns_mode" = on ] || say "DNS is NOT on the Tailscale address yet. Why: $dns_why."
web_listening="$(addrs "$tcp_web" | grep -v '^$' || true)"
if [ -n "$web_listening" ]; then
  say "Admin page listens on: $(tr '\n' ' ' <<<"$web_listening")"
  if grep -vqE "^(127\.0\.0\.1|\[::1\]):$web_port\$" <<<"$web_listening"; then exposed "the admin page listened beyond loopback"; fi
else
  say "Admin page: no proxy process listed; Docker's binding is 127.0.0.1:$web_port only."
fi
owned_net "$network" || unsafe "its network $network does not carry the owner label"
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
base_label="$(docker image inspect "$image_id" --format '{{index .Config.Labels "homelab.base-digest"}}' 2>/dev/null || true)"
case "$digests" in
  *"$pinned"*) say "Image: the pinned digest ${pinned:0:19}..." ;;
  *) case "$base_label" in
       *"$pinned"*) say "Image: $run_image, the pinned digest ${pinned:0:19}... with its binary's file capability removed (image/Dockerfile)." ;;
       *) fail "the running image ($digests) is not the pinned digest $pinned." ;;
     esac ;;
esac
policy="$(docker inspect "$name" --format '{{.HostConfig.RestartPolicy.Name}}')"
[ "$policy" = "no" ] || unsafe "restart policy is '$policy', expected no (Docker must not start it before Tailscale has its address)"
say "Restart policy: no. At boot it is started by homelab-adguard.service once Tailscale has $ts_ip and the shared validator passes (README.md, \"Start at boot\"); without that unit it stays stopped after a reboot."
[ "$(data_volume)" = "$volume" ] || fail "its data is not on volume $volume."
docker exec "$name" test -w /data || fail "it cannot write to its data volume (/data)."
say "Docker socket: not mounted. Host folders: none. User: $ids_in (no account on this machine). Data volume $volume: writable."
(umask 077 && printf '%s\n' "$volume" > "$state_dir/data-volume" && printf '%s\n' "$run_uid" > "$state_dir/uid" && printf '%s\n' "$ts_ip" > "$state_dir/ts-ip")
case "$mode" in --apply-seed|--check-clients) (umask 077 && printf '%s\n' "$device" > "$state_dir/test-device") ;; esac

cfg="$(config_text)"
account="$(account_of "$cfg")"
case "$account" in
  needed) say "Admin account: not created yet (AdGuard is showing its first-run wizard, on loopback only)." ;;
  ready) say "Admin account: exists." ;;
  *) emergency_stop || true; fail "AdGuard's config is $account after it started; it was stopped. Restore a backup (README.md)." ;;
esac
config_ok=0
if [ "$account" = "ready" ]; then
  if check_seeded "$cfg"; then
    config_ok=1
    say "Upstream DNS: the reviewed encrypted set only, no upstream file, no fallbacks, no per-client overrides (typed check)."
    if [ "$batch" = 1 ]; then say "Who it answers: only $device and loopback."
    else say "Who it answers: exactly one tailnet device ($device) and its own loopback."; fi
  else
    say "NOT the reviewed DNS config: $seed_msg. Run --apply-seed."
  fi
  if docker exec "$name" nslookup -port=$dns_port example.com 127.0.0.1 >/dev/null 2>&1; then say "Self-test lookup (example.com, from inside): answered."
  else say "WARNING: the self-test lookup did not answer (upstreams unreachable, or DNS not started). Check: sudo docker logs $name"; fi
fi

# ---- --check-clients: a separate, freshly generated name for each authorised source ----
new_token() {
  od -An -N6 -tx1 /dev/urandom | tr -d ' \n'
}
phone_lookup() {
  say "Only on $1, enter the entire URL in Safari or Chrome (including http:// and the final slash):"
  say "http://$2/"
  say "A page error is expected. Only the matching A or AAAA query in AdGuard proves the source."
}
read_log() { helper_ro "$volume" 'f=/data/work/data/querylog.json; if [ -f "$f" ]; then tail -n 2000 "$f"; else echo __NO_LOG__; fi' 2>/dev/null || echo __UNREADABLE__; }
write_evidence() { # bound to the container that is there now
  [ "$(cid_of)" = "$cid" ] || { demote_to_loopback; fail "container changed during the check"; }
  (umask 077 && printf '{"container":"%s","volume":"%s","device":"%s","ts":"%s","nonce":"%s","expires":%s}\n' "$cid" "$volume" "$device" "$ts_ip" "$nonce" "$(( $(date +%s) + evidence_days * 86400 ))" > "$state_dir/client-source.json")
}
demote_to_loopback() {
  rm -f "$state_dir/client-source.json"
  dns_mode=loopback; set_compose
  say "Putting DNS back on loopback..."
  if check_web_start && "${compose[@]}" up -d >/dev/null && [ -n "$(cid_of)" ]; then
    record_touched
    check_bindings
    safe_state=1
    say "DNS is back on loopback only (127.0.0.1:$host_dns). No evidence is stored."
  else
    say "WARNING: could not put DNS back on loopback; AdGuard will be stopped."
  fi
}
if [ "$mode" = "--check-clients" ]; then
  [ "$config_ok" = 1 ] || { demote_to_loopback; fail "config changed during publication"; }
  rm -f "$state_dir/client-source.json"
  cid="$(cid_of)"
  [ -n "$cid" ] || fail "missing container"
  limit="${HOMELAB_ADGUARD_PROBE_WAIT:-300}"
  say "Phone check ($limit seconds): stay on Wi-Fi with Tailscale connected. Turn Use Tailscale DNS off and use only $ts_ip for Wi-Fi DNS."
  say "If the check fails, times out or is interrupted, restore Automatic DNS immediately. Do not reuse a name."
  if [ "$batch" = 1 ]; then
    nonces=""
    for ip in "${clients[@]}"; do
      token="$(new_token)" && [[ $token =~ ^[0-9a-f]{12}$ && ,$nonces, != *",$token,"* ]] \
        || { demote_to_loopback; fail "invalid or repeated random name"; }
      nonces="${nonces:+$nonces,}$token"
      pname="$token.adguard-check.test"
      say "Only from $ip run: nslookup $pname $ts_ip"
      phone_lookup "$ip" "$pname"
    done
    scan_clients() {
      rc=0
      proof="$(read_log | cfgpy batch --nonces "$nonces" --device "$device" --container "$cid" --volume "$volume" --ts "$ts_ip")" || rc=$?
    }
    waited=0; stopped=0
    while :; do
      scan_clients
      [ "$rc" = 2 ] && [ "$waited" -lt "$limit" ] || break
      sleep 5; waited=$((waited+5))
    done
    if [ "$rc" = 2 ]; then
      emergency_stop || fail "could not stop for log flush"
      stopped=1
      scan_clients
    fi
    if [ "$rc" != 0 ] || [ "$(cid_of)" != "$cid" ]; then
      demote_to_loopback; fail "missing or mismatched source evidence"
    fi
    (umask 077 && printf '%s\n' "$proof" > "$state_dir/client-source.json.new" && mv "$state_dir/client-source.json.new" "$state_dir/client-source.json")
    v_start_gate >/dev/null || { demote_to_loopback; fail "validator refused client set"; }
    if [ "$stopped" = 1 ]; then docker start "$cid" >/dev/null || { demote_to_loopback; fail "could not restart"; }; fi
    say "Verified all sources for $device. Recheck after topology or membership changes."
    trap - EXIT; exit 0
  fi
  nonce="$(new_token)" && [[ $nonce =~ ^[0-9a-f]{12}$ ]] || { demote_to_loopback; fail "could not make a random check name."; }
  pname="$nonce.adguard-check.test"
  say "DNS is published on $ts_ip FOR THIS CHECK ONLY. AdGuard answers only $device there, and your Tailscale grant lets only that device reach it."
  say "NOW, from the test device, look up this name:   nslookup $pname $ts_ip"
  phone_lookup "$device" "$pname"
  say "Waiting up to ${limit}s for that exact query to appear in AdGuard's query log..."
  waited=0; rc=2; seen_from=""
  while :; do
    rc=0; seen_from="$(read_log | cfgpy probe --nonce "$nonce" --device "$device")" || rc=$?
    [ "$rc" -eq 2 ] || break
    [ "$waited" -lt "$limit" ] || break
    sleep 5; waited=$((waited + 5))
  done
  if [ "$rc" -eq 2 ]; then
    say "Not seen yet; stopping AdGuard for a moment so it writes its log to disk, then looking once more..."
    emergency_stop || true
    rc=0; seen_from="$(read_log | cfgpy probe --nonce "$nonce" --device "$device")" || rc=$?
    if [ "$rc" -eq 0 ]; then
      write_evidence
      v_start_gate >/dev/null || { demote_to_loopback; fail "the shared validator refused to start it again after the check; DNS is back on loopback."; }
      docker start "$(cid_of)" >/dev/null || { demote_to_loopback; fail "could not start it again after the check."; }
    fi
  elif [ "$rc" -eq 0 ]; then
    write_evidence
  fi
  case "$rc" in
    0) say "OK: the query for $pname came from $device itself, and from no other address. Evidence stored for $evidence_days days, bound to this container, volume, device and address; DNS stays on $ts_ip."
       trap - EXIT; exit 0 ;;
    1) demote_to_loopback; fail "NOT OK: the query for $pname was logged from ${seen_from:-another address} instead of $device. Docker is probably rewriting the source address (README.md, \"Client addresses\"). Never allow the gateway or a subnet instead." ;;
    *) demote_to_loopback; fail "NOT YET: that query was not found in AdGuard's query log, so nothing is proven. Restore Automatic DNS on the phone. Run --check-clients again for a fresh name." ;;
  esac
fi

# Installed and verified: from here on a refusal leaves the working install in place.
trap - EXIT

# ---- Tailscale Serve for the admin page: one exact address, parsed as JSON, never undone by port ----
if [ "$mode" = "--serve" ]; then
  [ "$account" = "ready" ] || fail "make AdGuard's admin account first; not published."
  [ "$config_ok" -eq 1 ] || fail "AdGuard's config is not the reviewed one ($seed_msg), so the admin page is not published."
  gate_out="$(v_start_gate)" || fail "the shared validator does not pass, so the admin page is not published: $gate_out"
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
  # Tailscale's command can change a whole HTTPS port but cannot change one exact handler with a precondition, and Serve can
  # be changed by others at any moment. So nothing is ever rolled back by port: if anything is not as expected afterwards,
  # the entry is LEFT IN PLACE, the conflict is reported, and the owner decides.
  tailscale serve --bg --https="$serve_port" "$proxy" || fail "tailscale serve did not publish the admin page. Nothing was rolled back. Check 'tailscale serve status' against the copy saved in $saved."
  after="$(tailscale serve status --json)" || fail "could not read Tailscale Serve's setup back after publishing. Nothing was rolled back. Check 'tailscale serve status' against $saved."
  if py funnel <<<"$after"; then fail "Tailscale Funnel is on for this machine, so the admin page may be public. The entry was NOT rolled back (that would be a change by port): switch Funnel off, or remove the entry yourself with sudo tailscale serve --https=$serve_port off."; fi
  if ! py delta "$saved" "$hostport" "$serve_port" "$proxy" <<<"$after"; then
    fail "Tailscale Serve's setup after publishing is not the setup before plus exactly $hostport (something else changed it, or Tailscale did not do what was asked). The entry was left in place and nothing was rolled back. Compare 'tailscale serve status' with $saved; see README.md, \"If a Serve address goes missing\"."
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
      if [ "$batch" = 1 ]; then say "Verified DNS on $ts_ip for $device only."; else
      say "Done. DNS is on $ts_ip for $device, with valid client-source evidence. Point ONE device ($device) at $ts_ip as its DNS server (README.md, \"Point one device at it\"). Nothing else uses it; the household's DNS is untouched."
      fi
    else
      say "Done: DNS is on loopback only, not on the Tailscale address. To move it: $dns_why."
    fi ;;
esac
