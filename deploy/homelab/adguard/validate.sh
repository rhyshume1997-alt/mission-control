#!/usr/bin/env bash
# The ONE pre-start validator, sourced by install.sh and boot.sh (never run on its own). It only reads: nothing here starts,
# stops, creates, removes or edits anything. Every check FAILS CLOSED: a command that errors, a file that cannot be read or
# parsed, or an answer that is not exactly the expected one is a failure, never "nothing wrong".
#
# The caller sets: here name network owner_label dns_port host_dns state_dir ts_ip device volume image.
# Messages go to stdout; each check function prints its reason and returns non-zero on failure.
# Layers it enforces (README.md, "Design notes"): the owner's Tailscale grant (confirmed by --confirm-grant), AdGuard's own
# allowed_clients (typed check of the real config), and Docker's direct-routing protection (below), plus a client-source
# probe (--check-clients) before anything is published on the Tailscale address.

# Read one decimal number as data, never as a shell or systemd environment file.
# A missing record means 3000 for pre-existing installations, never a guessed custom port.
recorded_web_port() {
  python3 -I - "$state_dir/web-port" <<'PY'
import os, re, stat, sys
path = sys.argv[1]
try:
    mode = os.lstat(path).st_mode
except FileNotFoundError:
    sys.exit(0)
if not stat.S_ISREG(mode):
    sys.exit(1)
with open(path, "rb") as f:
    value = f.read(7)
if not re.fullmatch(rb"[1-9][0-9]{3,4}\n?", value):
    sys.exit(1)
print(int(value))
PY
}

load_web_port() {
  local saved
  saved="$(recorded_web_port)" || fail "invalid or unreadable web-port record in $state_dir"
  web_port="${HOMELAB_ADGUARD_WEB_PORT-${saved:-3000}}"
  [[ $web_port =~ ^[1-9][0-9]{3,4}$ ]] && (( web_port >= 1024 && web_port <= 65535 && web_port != 5353 )) \
    || fail "invalid HOMELAB_ADGUARD_WEB_PORT (use 1024 to 65535 except 5353)"
  [ -z "$saved" ] || [ "$saved" = "$web_port" ] || fail "HOMELAB_ADGUARD_WEB_PORT conflicts with the recorded web-port ($saved)"
  export HOMELAB_ADGUARD_WEB_PORT="$web_port"
}

web_record_matches() {
  local saved
  saved="$(recorded_web_port)" && [ "${saved:-3000}" = "$web_port" ]
}

# Match exactly one mapping for the fixed container web port. DNS is checked separately.
web_mapping() {
  local entry count=0
  for entry in $1; do
    case "$entry" in
      "3000/tcp=127.0.0.1:$web_port") count=$((count + 1)) ;;
      3000/*|*":$web_port") return 1 ;;
    esac
  done
  [ "$count" = 1 ]
}

# Only a running, owned container with matching saved AND actual mappings can
# account for a listener. Docker may use NAT without a listening proxy.
web_slot() {
  local id="$1" listeners running="" bindings
  if [ -n "$id" ]; then
    bindings="$(saved_bindings "$id")" && web_mapping "$bindings" || return 1
    running="$(docker ps -q --no-trunc --filter "id=$id")" || return 1
    if [ -n "$running" ]; then
      [ "$running" = "$id" ] || return 1
      bindings="$(docker inspect "$id" --format '{{range $p, $b := .NetworkSettings.Ports}}{{range $b}}{{$p}}={{.HostIp}}:{{.HostPort}} {{end}}{{end}}')" && web_mapping "$bindings" || return 1
    fi
  fi
  listeners="$(ss -ltnH "sport = :$web_port")" || { echo "ss failed on port $web_port" >&2; return 1; }
  [ -z "$listeners" ] || { [ -n "$running" ] && awk -v addr="127.0.0.1:$web_port" '
    NR != 1 || $1 != "LISTEN" || $4 != addr { exit 1 }
  ' <<<"$listeners"; }
}

valid_volume() { [[ $1 =~ ^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$ ]]; }
# A tailnet address: IPv4 in 100.64.0.0/10.
tailnet_ip() { [[ $1 =~ ^100\.(6[4-9]|[7-9][0-9]|1[01][0-9]|12[0-7])\.([0-9]{1,3})\.([0-9]{1,3})$ ]] && [ "${BASH_REMATCH[2]}" -le 255 ] && [ "${BASH_REMATCH[3]}" -le 255 ]; }
cfgpy() { python3 -I "$here/config-check.py" "$@"; }

# ---- Docker objects, by immutable id, with ownership verified ----
# --no-trunc gives one full id or no rows. Reject malformed or ambiguous output.
container_id() {
  docker ps -a -q --no-trunc --filter "$1" | awk '
    NR > 1 || length != 64 || /[^0-9a-f]/ { exit 1 }
    { print }
  '
}
cid_of() { container_id "name=^${name}\$"; }

# Check both the name and the immutable id. Absence is safe for shutdown,
# but cannot prove a clean log flush by the container we challenged.
stop_state() {
  local current remaining state
  current="$(cid_of)" || return 1
  if [ -z "$current" ]; then
    remaining="$(container_id "id=$1")" && [ -z "$remaining" ] || return 1
    echo absent
    return 0
  fi
  [ "$current" = "$1" ] || return 1
  state="$(docker inspect "$1" --format '{{.State.Status}} {{.State.ExitCode}}')" || return 1
  [[ $state =~ ^(exited|running)\ [0-9]+$ ]] || return 1
  echo "$state"
}
nid_of() { docker network ls -q --no-trunc --filter "name=^${network}\$"; }
owned_ct() { [ "$(docker inspect "$1" --format '{{index .Config.Labels "com.docker.compose.project"}}|{{index .Config.Labels "homelab.owner"}}' 2>/dev/null)" = "adguard|$owner_label" ]; }
owned_net() { [ "$(docker network inspect "$1" --format '{{index .Labels "homelab.owner"}}' 2>/dev/null)" = "$owner_label" ]; }

# One-off helper from the same pinned image (busybox inside), no network, never the Docker socket.
helper_ro() { # read-only view of a volume, any file readable
  docker run --rm --network none --user 0:0 --cap-drop ALL --cap-add DAC_READ_SEARCH --security-opt no-new-privileges:true --read-only \
    -v "$1":/data:ro --entrypoint sh "$image" -c "$2"
}
# AdGuard's config as text; __NO_CONFIG__ when the volume or file is absent; __UNREADABLE__ when it could not be read.
config_text() {
  if ! docker volume inspect "$volume" >/dev/null 2>&1; then echo __NO_CONFIG__; return 0; fi
  helper_ro "$volume" 'if [ -f /data/conf/AdGuardHome.yaml ]; then cat /data/conf/AdGuardHome.yaml; else echo __NO_CONFIG__; fi' 2>/dev/null || echo __UNREADABLE__
}
account_of() { # <config text>: needed | ready | open | unknown
  case "$1" in
    *__NO_CONFIG__*) echo needed ;;
    *__UNREADABLE__*|"") echo unknown ;;
    *) cfgpy account <<<"$1" 2>/dev/null || echo unknown ;;
  esac
}
# The typed check of the reviewed config. Sets seed_msg (empty when it passes).
check_seeded() {
  local res
  res="$(cfgpy check --device "${device:-}" --ts "$ts_ip" <<<"$1" 2>/dev/null)" || { seed_msg="${res#FAIL: }"; [ -n "$seed_msg" ] || seed_msg="the config could not be checked"; return 1; }
  seed_msg=""
  return 0
}
config_ports_ok() { port_note="$(cfgpy ports <<<"$1" 2>/dev/null || true)"; [ -n "$port_note" ] || port_note="nothing readable"; cfgpy ports <<<"$1" >/dev/null 2>&1; }

# ---- Docker's direct-routing protection (the third layer) ----
# Off by default since Engine 28; a daemon flag, the daemon's real config file or a network option can switch it on. This
# resolves the RUNNING daemon's own configuration (--config-file included) and fails closed on any inspection error.
direct_routing_msg() {
  local ps_out line cf explicit="" nets opts rc
  ps_out="$(ps -eo args= 2>/dev/null)" || { echo "the process list could not be read, so dockerd's own settings could not be established"; return 0; }
  line="$(grep -E '(^|/| )dockerd( |$)' <<<"$ps_out" | head -n 1 || true)"
  [ -n "$line" ] || { echo "no dockerd process was found (rootless or unusual Docker setups are refused), so its settings could not be established"; return 0; }
  if grep -qE -- '--allow-direct-routing(=true)?( |$)' <<<"$line"; then echo "dockerd is running with --allow-direct-routing"; return 0; fi
  cf="${HOMELAB_ADGUARD_DOCKER_DAEMON_JSON:-/etc/docker/daemon.json}"
  if [[ $line =~ --config-file[=\ ]([^\ ]+) ]]; then cf="${BASH_REMATCH[1]}"; explicit=1; fi
  if [ -f "$cf" ]; then
    rc=0; python3 -I -c 'import json,sys
d=json.load(open(sys.argv[1]))
sys.exit(3 if str(d.get("allow-direct-routing")).lower()=="true" else 0)' "$cf" >/dev/null 2>&1 || rc=$?
    case "$rc" in
      0) ;;
      3) echo "the Docker daemon's config ($cf) sets allow-direct-routing to true, so a host on the home network could reach published ports by routing to the container; set it back to false, Docker's default"; return 0 ;;
      *) echo "the Docker daemon's config ($cf) could not be read as JSON, so direct routing could not be established"; return 0 ;;
    esac
  elif [ -n "$explicit" ]; then
    echo "dockerd was started with --config-file $cf, which cannot be read, so its settings could not be established"; return 0
  fi
  nets="$(docker network ls -q --filter "name=^${network}\$" 2>/dev/null)" || { echo "Docker's networks could not be listed, so direct routing could not be established"; return 0; }
  if [ -n "$nets" ]; then
    opts="$(docker network inspect "$network" --format '{{json .Options}}' 2>/dev/null)" || { echo "the network $network could not be inspected, so direct routing could not be established"; return 0; }
    case "$opts" in
      *trusted_host_interfaces*|*nat-unprotected*|*routed*) echo "the network $network has direct-routing options ($opts)"; return 0 ;;
    esac
  fi
  return 0
}

# ---- Owner's confirmation of the Tailscale grant, and the client-source evidence ----
load_devices() {
  local pair
  roster="$(cfgpy clients --ts "$1" < "$state_dir/devices.list")" || return 1
  IFS=, read -ra pairs <<< "$roster"
  clients=()
  for pair in "${pairs[@]}"; do clients+=("${pair#*=}"); done
  device="$(IFS=,; echo "${clients[*]}")"
}
grant_ok() {
  local current_list
  current_list="$(cfgpy clients --ts "$ts_ip" < "$state_dir/devices.list")" || return 1
  [ -n "$roster" ] && [ "$current_list" = "$roster" ] && [ -f "$state_dir/grant-confirmed" ] &&
    awk -v d="$roster" -v t="$ts_ip" 'NR==1 && NF==3 && $1==d && $2==t {f=1} END{exit !(f && NR==1)}' "$state_dir/grant-confirmed"
}
evidence_ok() {
  local pair label nonce used=" " bad=0
  [ -n "$roster" ] || return 1
  for pair in "${pairs[@]}"; do
    label="${pair%=*}"
    if ! nonce="$(cfgpy evidence --file "$state_dir/client-source-$label.json" --container "$1" \
        --volume "$volume" --name "$label" --device "${pair#*=}" --ts "$ts_ip" </dev/null)" ||
        [[ $used == *" $nonce "* ]]; then
      echo "$label needs a fresh check (--check-clients $label)"
      bad=1
    fi
    used+="$nonce "
  done
  return "$bad"
}
# The host address of the DNS binding saved in the container (it persists while stopped).
saved_bindings() { docker inspect "$1" --format '{{range $p, $b := .HostConfig.PortBindings}}{{range $b}}{{$p}}={{.HostIp}}:{{.HostPort}} {{end}}{{end}}'; }

# v_start_gate: may THIS container be started as it is? Used by boot.sh, by the rollback after a failed seed, and by
# --validate. Prints each reason; returns 0 only if every check passes. Sets gate_mode to loopback or tailnet.
v_start_gate() {
  local id bad=0 sb cfg acct m pol b
  gate_mode=""
  id="$(cid_of)" || { echo "NOT OK: Docker did not answer (docker ps failed)"; return 1; }
  [ -n "$id" ] || { echo "NOT OK: there is no $name container (run install.sh first)"; return 1; }
  owned_ct "$id" || { echo "NOT OK: $name does not carry the compose project and homelab.owner labels; it is not this script's"; return 1; }
  web_record_matches || { echo "NOT OK: recorded web-port differs or is unreadable"; bad=1; }
  web_slot "$id" || { echo "NOT OK: admin port $web_port occupied, mismatched or unreadable"; bad=1; }
  pol="$(docker inspect "$id" --format '{{.HostConfig.RestartPolicy.Name}}' 2>/dev/null)" || pol="unreadable"
  [ "$pol" = "no" ] || { echo "NOT OK: restart policy is '$pol', expected no"; bad=1; }
  sb="$(saved_bindings "$id" 2>/dev/null)" || sb="unreadable"
  b="$(tr ' ' '\n' <<<"$sb" | grep -v '^$' | sort | tr '\n' ' ')"
  if [ "$b" = "3000/tcp=127.0.0.1:$web_port $dns_port/tcp=127.0.0.1:$host_dns $dns_port/udp=127.0.0.1:$host_dns " ]; then gate_mode=loopback
  elif [ "$b" = "3000/tcp=127.0.0.1:$web_port $dns_port/tcp=$ts_ip:$host_dns $dns_port/udp=$ts_ip:$host_dns " ]; then gate_mode=tailnet
  else echo "NOT OK: the saved port bindings ($sb) are not exactly loopback, nor exactly the current Tailscale address $ts_ip"; bad=1; fi
  cfg="$(config_text)"
  acct="$(account_of "$cfg")"
  [ "$acct" = ready ] || { echo "NOT OK: AdGuard's config is '$acct' (it needs an admin account)"; bad=1; }
  if [ "$acct" = ready ]; then config_ports_ok "$cfg" || { echo "NOT OK: AdGuard's own ports are '$port_note', not web 3000 and DNS $dns_port"; bad=1; }; fi
  m="$(direct_routing_msg)"; [ -z "$m" ] || { echo "NOT OK: $m"; bad=1; }
  if [ "$gate_mode" = tailnet ]; then
    check_seeded "$cfg" || { echo "NOT OK: published on the Tailscale address, but the config is not the reviewed one: $seed_msg"; bad=1; }
    grant_ok || { echo "NOT OK: the Tailscale grant has not been confirmed for ${device:-no device} and $ts_ip (--confirm-grant)"; bad=1; }
    evidence_ok "$id" || { echo "NOT OK: no valid, unexpired client-source evidence for this container, volume, device and address (--check-clients)"; bad=1; }
  fi
  [ "$bad" -eq 0 ] || return 1
  [ -z "${V_VERBOSE:-}" ] || echo "OK: $name may start as it is ($gate_mode bindings, config, direct routing, restart policy$([ "$gate_mode" = tailnet ] && echo ", grant, client-source evidence"))."
  return 0
}

# Called only by the independent LAN gate. Reuse the daemon checks on its own bridge.
lan_direct_check() {
  local network=adguard-lan-private msg
  unset HOMELAB_ADGUARD_DOCKER_DAEMON_JSON
  msg="$(direct_routing_msg)" || return 1
  [ -z "$msg" ] || { echo "$msg" >&2; return 1; }
}
