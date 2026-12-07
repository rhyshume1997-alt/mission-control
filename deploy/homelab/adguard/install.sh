#!/usr/bin/env bash
# Installs AdGuard Home on the Lenovo from compose.yml beside this script, as an isolated DNS test for ONE device over
# Tailscale, then proves it is up, pinned and private. Run it yourself from the repository folder, connected with:
#   ssh -L 3000:127.0.0.1:3000 <lenovo>
#
#   sudo deploy/homelab/adguard/install.sh
#                      install (or re-check) and verify; nothing is published to the tailnet's web. Then open
#                      http://localhost:3000 on the desktop (through that SSH session) and make the admin account in
#                      AdGuard's first-run wizard. Leave the wizard's ports as they are (admin page 3000, DNS 53).
#   sudo HOMELAB_ADGUARD_TEST_DEVICE=<100.x address of the one test device> deploy/homelab/adguard/install.sh --apply-seed
#                      after the wizard: writes dns-seed.yaml's encrypted upstream resolvers into AdGuard's config and
#                      limits who AdGuard answers to that one device. Stops AdGuard for a moment; keeps a copy of the
#                      config it replaced. Refused until the admin account exists.
#   sudo deploy/homelab/adguard/install.sh --serve   publish the admin page to your tailnet only, at
#                                                    https://<lenovo>:4443, refused until the admin account exists
#   sudo deploy/homelab/adguard/install.sh --stop    stop it; the container and its data are kept. Put the test device
#                                                    back to normal DNS FIRST (README.md): a stopped resolver answers nothing.
#
# The DNS port (53, TCP and UDP) is published ONLY on the Lenovo's Tailscale address, found with 'tailscale ip -4'. It is
# never published on 0.0.0.0, the LAN or loopback, and never touches systemd-resolved's stub on 127.0.0.53. After every
# start the script lists every listener on port 53 (IPv4 and IPv6, TCP and UDP) and takes AdGuard down if any is anything
# but the Tailscale address (or systemd-resolved's own loopback stub).
#
# It sets no password and holds no secret: the admin account is made by you in the wizard. If AdGuard's config exists
# with no user in it, the admin page would have no login at all, so the script takes AdGuard down rather than leave it so.
#
# AdGuard's user: 10060:10060 by default, an id that is no account on this machine (refused if it is). Choose another with
# HOMELAB_ADGUARD_UID=<n>, remembered in /etc/homelab-adguard/uid. The data volume is handed to that id before AdGuard
# starts, by a one-off root container of the same pinned image with no network and only the capabilities chown needs.
#
# Data volume: adguard_adguard-data, or the one recorded in /etc/homelab-adguard/data-volume. After a restore (README.md,
# "Restore"), run once with HOMELAB_ADGUARD_DATA_VOLUME=<restored volume> to move onto it; the old one is kept.
#
# Safe to run again. It never touches the router, DHCP, the tailnet's DNS settings, the host's own DNS, systemd-resolved,
# the firewall, Funnel, the Docker socket, or any container, network or volume it did not create; it never resets
# Tailscale Serve.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
name=adguard-adguard-1
network=adguard_adguard
default_volume=adguard_adguard-data
web_port=3000
dns_port=53
serve_port=4443 # Mission Control has Serve's default HTTPS port (443), Uptime Kuma 3443, Jellyfin 8920, n8n 5443
say() { printf '%s\n' "$*"; }
fail() { printf 'STOPPED: %s\n' "$*" >&2; exit 1; }

[ "$#" -le 2 ] || fail "too many options (use --apply-seed, --serve, --serve --admin-account-exists, or --stop)"
mode="${1:-}"
override="${2:-}"
case "$mode" in ""|--apply-seed|--serve|--stop) ;; *) fail "unknown option: $mode (use --apply-seed, --serve or --stop)" ;; esac
case "$override" in ""|--admin-account-exists) ;; *) fail "unknown option: $override" ;; esac
[ -z "$override" ] || [ "$mode" = "--serve" ] || fail "--admin-account-exists only goes with --serve."
[ "$(id -u)" -eq 0 ] || fail "run it with sudo (Docker needs it on this machine)."
for tool in docker ss curl getent grep sed awk; do command -v "$tool" >/dev/null || fail "$tool is not installed."; done
docker compose version >/dev/null 2>&1 || fail "the Docker Compose plugin is not installed."

valid_volume() { [[ $1 =~ ^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$ ]]; }
# A tailnet address: IPv4 in 100.64.0.0/10.
tailnet_ip() { [[ $1 =~ ^100\.(6[4-9]|[7-9][0-9]|1[01][0-9]|12[0-7])\.([0-9]{1,3})\.([0-9]{1,3})$ ]] && [ "${BASH_REMATCH[2]}" -le 255 ] && [ "${BASH_REMATCH[3]}" -le 255 ]; }
ids="$(docker ps -a -q --filter "name=^${name}\$")" || fail "Docker did not answer (docker ps failed); nothing was changed."
existed=0
[ -z "$ids" ] || existed=1
data_volume() { docker inspect "$name" --format '{{range .Mounts}}{{if eq .Destination "/data"}}{{.Name}}{{end}}{{end}}'; }
in_use=""
[ "$existed" -eq 0 ] || in_use="$(data_volume)"

# --stop needs nothing but the container.
if [ "$mode" = "--stop" ]; then
  if [ "$existed" -eq 0 ]; then say "AdGuard Home is not installed here; nothing to stop."; exit 0; fi
  docker stop "$name" >/dev/null
  say "AdGuard Home stopped. The container and its data volume (${in_use:-unknown}) are kept; nothing was deleted."
  say "A device still pointed at it has NO working DNS now. Put it back to automatic DNS (README.md, \"Put the test device back\")."
  [ -z "$in_use" ] || say "To back it up now: sudo MC_DATA_VOLUME=$in_use deploy/volume-backup.sh ~/adguard-backups"
  exit 0
fi

# Loopback-only needs Docker Engine 28 or newer (older engines let the home network reach a port bound to 127.0.0.1).
engine="$(docker version --format '{{.Server.Version}}' 2>/dev/null || true)"
[[ $engine =~ ^([0-9]+)\. ]] || fail "could not tell Docker Engine's version ('$engine'); nothing was changed."
[ "${BASH_REMATCH[1]}" -ge 28 ] || fail "Docker Engine $engine is older than 28.0, so a port bound to 127.0.0.1 is not private from the home network. Upgrade Docker first; nothing was changed."

# The Lenovo's Tailscale address: the only place DNS is ever published.
command -v tailscale >/dev/null || fail "Tailscale is not installed; AdGuard's DNS is only ever published on the Lenovo's Tailscale address. Nothing was changed."
ts_ip="$(tailscale ip -4 2>/dev/null | head -n 1 || true)"
tailnet_ip "$ts_ip" || fail "could not find the Lenovo's Tailscale address (tailscale ip -4 gave '$ts_ip'); is Tailscale running? Nothing was changed."
ts_re="${ts_ip//./\\.}"

state_dir="${HOMELAB_ADGUARD_STATE_DIR:-/etc/homelab-adguard}" # changed only by the tests; holds no secret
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
export HOMELAB_ADGUARD_UID="$run_uid" HOMELAB_ADGUARD_TS_IP="$ts_ip" # compose.yml reads both
recorded_ts=""
if [ -f "$state_dir/ts-ip" ]; then recorded_ts="$(tr -d '[:space:]' < "$state_dir/ts-ip")"; fi
[ -z "$recorded_ts" ] || [ "$recorded_ts" = "$ts_ip" ] || say "The Lenovo's Tailscale address is now $ts_ip (was $recorded_ts); DNS is published on the new one."

# The one test device, for --apply-seed: a tailnet address that is not the Lenovo itself.
recorded_device=""
if [ -f "$state_dir/test-device" ]; then recorded_device="$(tr -d '[:space:]' < "$state_dir/test-device")"; fi
device="${HOMELAB_ADGUARD_TEST_DEVICE:-$recorded_device}"
if [ "$mode" = "--apply-seed" ]; then
  [ -n "$device" ] || fail "say which ONE device may use AdGuard, by its Tailscale address: sudo HOMELAB_ADGUARD_TEST_DEVICE=<100.x.y.z> $0 --apply-seed. Nothing was changed."
  tailnet_ip "$device" || fail "'$device' is not a Tailscale address (100.64.0.0 to 100.127.255.255); one device, by that address. Nothing was changed."
  [ "$device" != "$ts_ip" ] || fail "'$device' is the Lenovo's own address; give the test device's. Nothing was changed."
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

# One-off helpers from the same pinned image (busybox inside), with no network, run as the stated user. Never the Docker socket.
helper_ro() { # read-only view of a volume, any file readable
  docker run --rm --network none --user 0:0 --cap-drop ALL --cap-add DAC_READ_SEARCH --security-opt no-new-privileges:true --read-only \
    -v "$1":/data:ro --entrypoint sh "$image" -c "$2"
}

if [ -n "${HOMELAB_ADGUARD_DATA_VOLUME:-}" ] && [ "$HOMELAB_ADGUARD_DATA_VOLUME" != "$current" ]; then
  # Moving onto another volume (a restored copy): it must exist, belong to nothing else, and hold AdGuard's settings.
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
export HOMELAB_ADGUARD_DATA_VOLUME="$volume" # compose.yml names the volume from this

# Listeners on a port, one address per line. Port 53 is also asked for UDP.
listeners() { # <port> <tcp-only?>
  { ss -ltnH "sport = :$1"; [ "${2:-}" = tcp ] || ss -lunH "sport = :$1"; } | awk '{print $4}'
}
# Port 53 listeners that are neither the Tailscale address nor systemd-resolved's own loopback stubs (127.0.0.53, 127.0.0.54).
foreign53() { listeners "$dns_port" | grep -vE "^(127\.0\.0\.5[34](%lo)?|$ts_re):$dns_port\$" || true; }
if [ "$existed" -eq 0 ]; then
  other="$(foreign53)"
  [ -z "$other" ] || fail "something already listens on port $dns_port beyond systemd-resolved's loopback stub ($(tr '\n' ' ' <<<"$other")); AdGuard was not installed and nothing was changed."
  [ -z "$(listeners "$web_port" tcp)" ] || fail "something else already listens on port $web_port; nothing was changed."
fi

compose=(docker compose -f "$here/compose.yml")
stopped_for_seed=0
# If anything below fails on a first install, remove only what this run created (the container and its network); the data
# volume is always kept. A container that already existed is left as it was, unless it is exposed or unsafe (below). If
# this run stopped it to change its settings, it is started again, so a failed seed never leaves the test device without DNS.
cleanup() {
  status=$?
  if [ "$status" -ne 0 ] && [ "$existed" -eq 0 ]; then
    "${compose[@]}" down >/dev/null 2>&1 || true
    left="$(docker ps -a -q --filter "name=^${name}\$" 2>/dev/null || echo unknown)"
    if [ -z "$left" ]; then
      say "Removed AdGuard's container and network; the data volume is kept."
    else
      docker stop "$name" >/dev/null 2>&1 || true
      running="$(docker ps -q --filter "name=^${name}\$" 2>/dev/null || echo unknown)"
      if [ -z "$running" ]; then
        say "Could not remove AdGuard's container, so it was stopped instead; the volume is kept. See: sudo docker ps -a"
      else
        say "WARNING: could not stop AdGuard's container. Stop it now by hand: sudo docker stop $name"
      fi
    fi
  elif [ "$status" -ne 0 ] && [ "$stopped_for_seed" -eq 1 ]; then
    docker start "$name" >/dev/null 2>&1 && say "Started AdGuard again with the settings it had before." \
      || say "WARNING: AdGuard is stopped and could not be started. Start it by hand: sudo docker start $name"
  fi
  exit "$status"
}
trap cleanup EXIT

exposed() { existed=0; stopped_for_seed=0; fail "$1; taking AdGuard down so nothing stays exposed (the data volume is kept)."; }
unsafe() { existed=0; stopped_for_seed=0; fail "$1; taking AdGuard down so it does not keep running like that (the data volume is kept)."; }
# Docker may publish exactly 127.0.0.1:3000 (admin page) and <Tailscale address>:53 over TCP and UDP.
check_bindings() {
  bindings="$(docker inspect "$name" --format '{{range $p, $b := .NetworkSettings.Ports}}{{range $b}}{{$p}}={{.HostIp}}:{{.HostPort}} {{end}}{{end}}')"
  [ -n "$bindings" ] || exposed "Docker reports no port binding for it"
  for b in $bindings; do
    case "$b" in
      "$web_port/tcp=127.0.0.1:$web_port"|"$dns_port/tcp=$ts_ip:$dns_port"|"$dns_port/udp=$ts_ip:$dns_port") ;;
      *) exposed "Docker publishes it somewhere it must not ($b); only 127.0.0.1:$web_port and $ts_ip:$dns_port are allowed" ;;
    esac
  done
  for need in "$web_port/tcp=127.0.0.1:$web_port" "$dns_port/tcp=$ts_ip:$dns_port" "$dns_port/udp=$ts_ip:$dns_port"; do
    [[ " $bindings " == *" $need "* ]] || exposed "Docker does not publish $need"
  done
}

say "Creating AdGuard's network, volume and container from the pinned image (not started yet)..."
"${compose[@]}" up --no-start
# Hand the data volume to AdGuard's user before it starts: a one-off root container of the same pinned image, no network,
# only the capabilities chown, mkdir and reading any folder need, never following a link.
own='u="$1"; mkdir -p /data/conf /data/work; n=$(find /data \( ! -user "$u" -o ! -group "$u" \) | wc -l); [ "$n" -eq 0 ] || chown -hR "$u:$u" /data; echo "$n"'
handed="$(docker run --rm --network none --user 0:0 --cap-drop ALL --cap-add CHOWN --cap-add DAC_READ_SEARCH --cap-add DAC_OVERRIDE \
  --security-opt no-new-privileges:true --read-only -v "$volume":/data --entrypoint sh "$image" -c "$own" sh "$run_uid")" \
  || fail "could not hand volume $volume to AdGuard's user $run_uid."
if [[ $handed =~ ^[0-9]+$ ]] && [ "$handed" -gt 0 ]; then say "Data volume $volume: $handed entries handed to AdGuard's user $run_uid."
else say "Data volume $volume: already AdGuard's user $run_uid's."; fi

# The admin account. AdGuard's own config says: no file yet = first-run wizard waiting; a file with a user = ready; a file
# with no user = an admin page with NO login (never acceptable); anything else = could not tell.
config_text() { helper_ro "$volume" 'if [ -f /data/conf/AdGuardHome.yaml ]; then cat /data/conf/AdGuardHome.yaml; else echo __NO_CONFIG__; fi' 2>/dev/null || echo __UNREADABLE__; }
account_of() { # <config text>
  case "$1" in
    *__NO_CONFIG__*) echo needed ;;
    *__UNREADABLE__*|"") echo unknown ;;
    *) if awk '/^users:/{u=1;next} u&&/^[^ #-]/{u=0} u&&/^[ ]*-[ ]+name:[ ]*[^ ]/{f=1} END{exit !f}' <<<"$1"; then echo ready; else echo open; fi ;;
  esac
}
# The items of a list under dns: in the config, one per line.
dns_list() { # <config text> <key>
  awk -v k="$2" '/^[^ #]/{d=($0 ~ /^dns:/);on=0} d&&/^  [a-z_]+:/{on=($0 ~ "^  " k ":");next} d&&on&&/^ *-[ ]+/{sub(/^ *-[ ]+/,"");print}' <<<"$1"
}

if [ "$mode" = "--apply-seed" ]; then
  cfg="$(config_text)"
  account="$(account_of "$cfg")"
  case "$account" in
    ready) ;;
    needed) fail "make the admin account first (http://localhost:$web_port through your SSH session, AdGuard's first-run wizard), then run --apply-seed. Nothing was changed." ;;
    open) fail "AdGuard's config has no user, so its admin page has no login. Settings were not changed; finish or redo the wizard first." ;;
    *) fail "could not read AdGuard's settings, so the admin account could not be confirmed. Nothing was changed." ;;
  esac
  # The reviewed seed, checked line by line: only upstream_dns (https, tls or quic) and bootstrap_dns (plain addresses).
  frag_dir="$state_dir/seed"
  (umask 022 && mkdir -p "$frag_dir")
  frag="$frag_dir/dns.frag"
  key=""; upstreams=0
  : > "$frag.new"
  while IFS= read -r line || [ -n "$line" ]; do
    line="${line%%#*}"; line="${line%"${line##*[![:space:]]}"}"
    [ -n "$line" ] || continue
    case "$line" in
      "upstream_dns:"|"bootstrap_dns:") key="${line%:}"; printf '%s\n' "$line" >> "$frag.new" ;;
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
  # AdGuard answers only the test device (and its own loopback, for the self-test below).
  printf 'allowed_clients:\n  - %s\n  - 127.0.0.1\n  - ::1\n' "$device" >> "$frag.new"
  chmod 644 "$frag.new"
  mv -f "$frag.new" "$frag"
  stamp="$(date -u +%Y%m%dT%H%M%SZ)"
  if [ -n "$(docker ps -q --filter "name=^${name}\$")" ]; then docker stop "$name" >/dev/null; fi
  stopped_for_seed=1
  # Edited while stopped (AdGuard rewrites its config when running); a copy of the old file is kept in the volume, and the
  # new file replaces it only if the edit succeeded. Run as AdGuard's own user, read-only root, no network, no capabilities.
  docker run --rm --network none --user "$run_uid:$run_uid" --cap-drop ALL --security-opt no-new-privileges:true --read-only \
    -v "$volume":/data -v "$here/seed-patch.awk":/tmp/seed.awk:ro -v "$frag":/tmp/frag:ro --entrypoint sh "$image" -c \
    'c=/data/conf/AdGuardHome.yaml; cp -p "$c" "$c.before-seed-$1" && awk -f /tmp/seed.awk /tmp/frag "$c" > "$c.new" && mv "$c.new" "$c" || { rm -f "$c.new"; exit 1; }' sh "$stamp" \
    || fail "could not write the DNS seed into AdGuard's settings; they are unchanged."
  say "DNS seed written: encrypted upstream resolvers (dns-seed.yaml), and AdGuard answers only $device. The settings it replaced are kept in the volume as conf/AdGuardHome.yaml.before-seed-$stamp."
fi

say "Starting AdGuard Home..."
"${compose[@]}" up -d
stopped_for_seed=0
check_bindings

say "Waiting for its admin page on 127.0.0.1:$web_port (up to 2 minutes)..."
code=000
for _ in $(seq 1 60); do
  code="$(curl -s --max-time 10 -o /dev/null -w '%{http_code}' "http://127.0.0.1:$web_port/" || true)"
  [[ $code =~ ^[23] ]] && break
  sleep 2
done
if [[ $code =~ ^[23] ]]; then say "Answering: HTTP $code."
else "${compose[@]}" logs --tail 40; fail "it did not answer (last HTTP status $code); the logs are above."; fi

# Private again, now it runs: the binding, every listener on the DNS port (IPv4 and IPv6, TCP and UDP), the admin port,
# and its own network alone.
check_bindings
other="$(foreign53)"
[ -z "$other" ] || exposed "port $dns_port is listened on beyond the Tailscale address ($(tr '\n' ' ' <<<"$other"))"
dns_listening="$(listeners "$dns_port" | grep -E "^$ts_re:$dns_port\$" | sort -u | tr '\n' ' ' || true)"
if [ -n "$dns_listening" ]; then say "DNS port $dns_port listens on: $dns_listening(and systemd-resolved's own loopback stub, untouched)"
else say "DNS port $dns_port: no proxy process listed (Docker's userland proxy is off); Docker's binding is $ts_ip:$dns_port only."; fi
web_listening="$(listeners "$web_port" tcp)"
if [ -n "$web_listening" ]; then
  say "Admin page listens on: $(tr '\n' ' ' <<<"$web_listening")"
  if grep -vqE "^(127\.0\.0\.1|\[::1\]):$web_port\$" <<<"$web_listening"; then exposed "the admin page listened beyond loopback"; fi
else
  say "Admin page: no proxy process listed; Docker's binding is 127.0.0.1:$web_port only."
fi
nets="$(docker inspect "$name" --format '{{.HostConfig.NetworkMode}}|{{range $n, $_ := .NetworkSettings.Networks}}{{$n}} {{end}}')"
[ "$nets" = "$network|$network " ] || exposed "it is not on its own network $network alone ($nets)"
members="$(docker ps -a --filter "network=$network" --format '{{.Names}}' | sort | tr '\n' ' ' | sed 's/ $//')"
[ "$members" = "$name" ] || exposed "network $network is shared with other containers ($members); it must be AdGuard's alone"
posture="$(docker inspect "$name" --format 'privileged={{.HostConfig.Privileged}} drop={{join .HostConfig.CapDrop ","}} add={{join .HostConfig.CapAdd ","}} opts={{join .HostConfig.SecurityOpt ","}}')"
case " $posture " in *" privileged=false "*) ;; *) unsafe "it runs privileged; it must not ($posture)" ;; esac
case " $posture " in *" drop=ALL "*) ;; *) unsafe "not every capability is dropped ($posture)" ;; esac
case " $posture " in *" add=NET_BIND_SERVICE "*|*" add=CAP_NET_BIND_SERVICE "*) ;; *) unsafe "its added capabilities are not exactly NET_BIND_SERVICE ($posture)" ;; esac
nnp=0
IFS=, read -ra security_opts <<<"${posture##*opts=}"
for o in "${security_opts[@]}"; do
  case "$o" in no-new-privileges|no-new-privileges:true|no-new-privileges=true) nnp=1 ;; esac
done
[ "$nnp" -eq 1 ] || unsafe "no-new-privileges is not set ($posture)"
devices="$(docker inspect "$name" --format '{{range .HostConfig.Devices}}{{.PathOnHost}}:{{.PathInContainer}} {{end}}')"
[ -z "${devices// /}" ] || unsafe "it has devices '${devices}'; it must have none"
say "Private: Docker publishes 127.0.0.1:$web_port and $ts_ip:$dns_port (TCP and UDP) only, IPv4 and IPv6 listeners checked; own network $network, shared with nothing."
say "Least privilege: not privileged, every capability dropped but NET_BIND_SERVICE, no-new-privileges, no devices."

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
[ "$policy" = "unless-stopped" ] || fail "restart policy is '$policy', expected unless-stopped."
say "Restarts after Docker restarts: yes (unless-stopped). After a reboot, re-run this script if Tailscale came up after Docker."
[ "$(data_volume)" = "$volume" ] || fail "its data is not on volume $volume."
docker exec "$name" test -w /data || fail "it cannot write to its data volume (/data)."
say "Docker socket: not mounted. Host folders: none. User: $ids_in (no account on this machine). Data volume $volume: writable."
(umask 077 && mkdir -p "$state_dir" && printf '%s\n' "$volume" > "$state_dir/data-volume" \
  && printf '%s\n' "$run_uid" > "$state_dir/uid" && printf '%s\n' "$ts_ip" > "$state_dir/ts-ip")
[ "$mode" != "--apply-seed" ] || (umask 077 && printf '%s\n' "$device" > "$state_dir/test-device")
# Installed and verified: from here on a refusal leaves the working install in place, except the two checks below.
trap - EXIT

cfg="$(config_text)"
account="$(account_of "$cfg")"
case "$account" in
  needed) say "Admin account: not created yet (AdGuard is showing its first-run wizard)." ;;
  ready) say "Admin account: exists." ;;
  open)
    # A config with no user: the admin page has no login. Take it down.
    docker stop "$name" >/dev/null 2>&1 || true
    fail "AdGuard's config has no user, so its admin page has no login; it was stopped. Remove the config's volume contents only if you mean to start again, or restore a backup (README.md)." ;;
  *) say "Admin account: could not tell." ;;
esac
if [ "$account" = "ready" ]; then
  port_note="$(awk '/^[^ #]/{s=$0} s ~ /^http:/ && /^  address:/{print "web " $2} s ~ /^dns:/ && /^  port:/{print "dns " $2}' <<<"$cfg" | tr '\n' ' ')"
  case "$port_note" in
    *"web 0.0.0.0:$web_port "*"dns $dns_port "*|*"dns $dns_port "*"web 0.0.0.0:$web_port "*) ;;
    *) say "WARNING: AdGuard's own settings say '${port_note:-nothing readable}', not the admin page on 0.0.0.0:$web_port and DNS on port $dns_port that Docker publishes. If you changed them in the wizard, set them back in the admin page."; ;;
  esac
  upstreams="$(dns_list "$cfg" upstream_dns)"
  if [ -z "$upstreams" ]; then say "Upstream DNS: none set yet. Run --apply-seed."
  elif grep -vqE '^(https|tls|quic)://' <<<"$upstreams"; then
    say "WARNING: an upstream resolver is not encrypted ($(grep -vE '^(https|tls|quic)://' <<<"$upstreams" | tr '\n' ' ')). Run --apply-seed to set the reviewed encrypted ones."
  else say "Upstream DNS: encrypted only ($(tr '\n' ' ' <<<"$upstreams"))."; fi
  allowed="$(dns_list "$cfg" allowed_clients | tr '\n' ' ')"
  if [ -z "$allowed" ]; then say "Who it answers: every tailnet device that can reach $ts_ip:$dns_port (no limit set). Run --apply-seed to limit it to the one test device."
  else say "Who it answers: ${allowed}only."; fi
  if docker exec "$name" nslookup example.com 127.0.0.1 >/dev/null 2>&1; then say "Self-test lookup (example.com, from inside): answered."
  else say "WARNING: the self-test lookup did not answer (upstreams unreachable, or DNS not started). Check: sudo docker logs $name"; fi
fi

# What a Serve setup publishes, one entry per line.
serve_entries() {
  grep -oE '"[^"]+:[0-9]+":\{"Handlers"|"[0-9]+":\{"(HTTPS|HTTP|TCPForward|TerminateTLS)"|"[^"]*":\{"(Proxy|Path|Text)":"[^"]*"' <<<"$1" | sort -u || true
}
funnel_on() { grep -qE '"AllowFunnel":\{[^}]*true' <<<"$1"; }

if [ "$mode" = "--serve" ]; then
  [ "$account" != "needed" ] || fail "make AdGuard's admin account first (http://localhost:$web_port through your SSH session), then run --serve again. Not published."
  if [ "$account" = "unknown" ] && [ "$override" != "--admin-account-exists" ]; then
    fail "could not confirm AdGuard's admin account exists. If you have created it, run: install.sh --serve --admin-account-exists. Not published."
  fi
  raw_before="$(tailscale serve status --json)" || fail "could not read Tailscale Serve's setup (is Tailscale running?). Not published."
  before="$(tr -d '[:space:]' <<<"$raw_before")"
  ours="\"Proxy\":\"http://127.0.0.1:$web_port\""
  on_port="$(grep -oE ":$serve_port\":\{\"Handlers\":\{[^}]*\}" <<<"$before" || true)"
  if funnel_on "$before"; then
    if [[ $on_port == *"$ours"* ]]; then
      tailscale serve --https=$serve_port off || fail "Tailscale Funnel is on and AdGuard's address could not be withdrawn. Withdraw it now: sudo tailscale serve --https=$serve_port off"
    fi
    fail "Tailscale Funnel is on for this machine, so the admin page is not published. Switch Funnel off first."
  fi
  if grep -qE "(:$serve_port\"|\"$serve_port\":)" <<<"$before"; then
    if [[ $on_port == *"$ours"* ]]; then
      say "Already published to your tailnet on port $serve_port; nothing changed."
      tailscale serve status
      exit 0
    fi
    fail "port $serve_port on Tailscale Serve is already used by something else; it was not changed. Check 'tailscale serve status'."
  fi
  saved_dir="${HOMELAB_ADGUARD_SERVE_BACKUP_DIR:-/var/backups/homelab-adguard}" # changed only by the tests
  saved="$saved_dir/tailscale-serve-before-$(date -u +%Y%m%dT%H%M%SZ).json"
  (umask 077 && mkdir -p "$saved_dir" && printf '%s\n' "$raw_before" > "$saved")
  say "Saved the current Tailscale Serve setup to $saved."
  tailscale serve --bg --https=$serve_port "http://127.0.0.1:$web_port" \
    || fail "tailscale serve did not publish the admin page. Check 'tailscale serve status' against the copy saved in $saved."
  after="$(tailscale serve status --json)" || {
    tailscale serve --https=$serve_port off || fail "could not read Tailscale Serve's setup back after publishing, nor withdraw AdGuard's address. Withdraw it now: sudo tailscale serve --https=$serve_port off"
    fail "could not read Tailscale Serve's setup back after publishing, so AdGuard's address was withdrawn. Check 'tailscale serve status'."
  }
  after="$(tr -d '[:space:]' <<<"$after")"
  if funnel_on "$after"; then
    tailscale serve --https=$serve_port off || fail "Tailscale Funnel is on and AdGuard's address could not be withdrawn. Withdraw it now: sudo tailscale serve --https=$serve_port off"
    fail "Tailscale Funnel is on for this machine, so the admin page was not published. Switch Funnel off first."
  fi
  while IFS= read -r entry; do
    [ -n "$entry" ] || continue
    [[ $after == *"$entry"* ]] || fail "an existing Tailscale Serve entry ($entry) is missing after publishing. The setup before is saved in $saved; see README.md, \"If a Serve address goes missing\"."
  done <<<"$(serve_entries "$before")"
  [[ $after == *":$serve_port\":{\"Handlers\":{\"/\":{$ours"* ]] || fail "AdGuard's address on port $serve_port is not in Tailscale Serve after publishing; check 'tailscale serve status'."
  say "Published to your tailnet only (existing addresses kept):"
  tailscale serve status
  say "Limit who can reach port $serve_port with your tailnet access rules (grants) to your own devices."
fi

say ""
case "$account" in
  needed) say "Done. Next: open http://localhost:$web_port through your SSH session and make the admin account, leaving the ports as they are. Then run --apply-seed." ;;
  ready)
    if [ "$mode" = "--apply-seed" ]; then
      say "Done. Point ONE device at $ts_ip as its DNS server (README.md, \"Point one device at it\"). Nothing else uses it; the household's DNS is untouched."
    else
      say "Done. If you have not yet: run --apply-seed, then point one device at $ts_ip (README.md)."
    fi ;;
  *) say "Done, but AdGuard did not say whether its admin account exists. If you have not made it, open http://localhost:$web_port through your SSH session first." ;;
esac
