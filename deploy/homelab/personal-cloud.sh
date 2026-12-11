#!/usr/bin/env bash
# The ONE way to start, check or stop a Nextcloud, Paperless-ngx or Immich instance. It derives everything that belongs to the instance
# from two words (the service and personal|business) and validates it together, so a business instance can never run on the personal
# secrets, port, project name or storage. The compose files have no fallback for any of these: run on their own they refuse to start.
#
#   deploy/homelab/personal-cloud.sh <nextcloud|paperless-ngx|immich> <personal|business> <config|up|down>
#
# Derived (and checked):
#   project name   <service>-<instance>                         secrets file  /etc/homelab-<service>-<instance>/env  (root-owned, mode 600/400)
#   port           a fixed table below, on 127.0.0.1 only       storage       named volumes <service>_<instance>_* (set by the compose file)
#   Nextcloud only: network subnet and gateway from a fixed table; the gateway is the only trusted proxy.
# Refused: an unknown service or instance; a secrets file that is missing, a link, not root-owned, group/world-readable, or the same
# file (or identical content) as the OTHER instance's; any HOMELAB_* variable already set to something that disagrees with the derived
# value (nothing is silently overridden); a derived port or subnet that something else is using. `down` never removes volumes.
# Needs root for `up` (the secrets folder is root's). Starts nothing without the explicit `up`. OWNER APPROVAL REQUIRED to run `up`.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
die() { echo "personal-cloud.sh: $*" >&2; exit 1; }
[[ $# -eq 3 ]] || die "usage: personal-cloud.sh <nextcloud|paperless-ngx|immich> <personal|business> <config|up|down>"
svc=$1; inst=$2; act=$3
case "$act" in config|up|down) ;; *) die "action must be config, up or down";; esac
case "$inst" in personal|business) ;; *) die "instance must be 'personal' or 'business' (not '$inst')";; esac
other=business; [[ $inst == business ]] && other=personal
case "$svc" in
  nextcloud)     V=NEXTCLOUD; port_personal=8180; port_business=8181; sub_personal=10.231.80; sub_business=10.231.81;;
  paperless-ngx) V=PAPERLESS; port_personal=8010; port_business=8011;;
  immich)        V=IMMICH;    port_personal=2283; port_business=2284;;
  *) die "unknown service '$svc'";;
esac
etc=${HOMELAB_PERSONAL_CLOUD_ETC:-/etc}           # changed only by the tests
env_file=$etc/homelab-$svc-$inst/env
other_file=$etc/homelab-$svc-$other/env
port_var=port_$inst; port=${!port_var}
sub_var=sub_$inst
# Nothing already in the environment may disagree with what is derived here.
expect() { local name=$1 want=$2 have=${!1:-}; [[ -z $have || $have == "$want" ]] || die "$name is set to '$have' but '$inst' means '$want'; unset it. Nothing was started."; }
expect HOMELAB_INSTANCE "$inst"; expect "HOMELAB_${V}_ENV_FILE" "$env_file"; expect "HOMELAB_${V}_PORT" "$port"
export HOMELAB_INSTANCE=$inst "HOMELAB_${V}_ENV_FILE=$env_file" "HOMELAB_${V}_PORT=$port"
if [[ $svc == nextcloud ]]; then
  net=${!sub_var}; expect HOMELAB_NEXTCLOUD_SUBNET "$net.0/24"; expect HOMELAB_NEXTCLOUD_GATEWAY "$net.1"
  export HOMELAB_NEXTCLOUD_SUBNET=$net.0/24 HOMELAB_NEXTCLOUD_GATEWAY=$net.1
fi
if [[ $act == up ]]; then
  command -v docker >/dev/null || die "docker is not installed"
  command -v ss >/dev/null || die "ss is not installed, so I cannot see who holds port $port; nothing was started."
  PY=$(command -v python3 || command -v python) || die "python3 is needed to compare subnets and secrets; nothing was started."
  [[ -f $env_file && ! -L $env_file ]] || die "$env_file does not exist (or is a link). Create it first (docs/homelab/PERSONAL-CLOUD.md); a '$inst' instance never falls back to the '$other' secrets."
  case "$(uname -s)" in MINGW*|MSYS*|CYGWIN*) ;; *)
    got=$(stat -c '%a %u' "$env_file") || die "could not read $env_file's owner"
    want_uid=0
    # HOMELAB_PERSONAL_CLOUD_ETC is only for tests and rehearsals on a developer machine (the Lenovo never sets it): there the invoking user may own the file.
    [[ -z ${HOMELAB_PERSONAL_CLOUD_ETC:-} ]] || want_uid=$(id -u)
    [[ $got == "600 $want_uid" || $got == "400 $want_uid" ]] || die "$env_file must be owned by $([[ $want_uid == 0 ]] && echo root || echo "user $want_uid") with mode 600 or 400 (it is: $got)";; esac
  grep -qE '^HOMELAB_INSTANCE=' "$env_file" && ! grep -qxF "HOMELAB_INSTANCE=$inst" "$env_file" && die "$env_file names a different instance; refusing."
  # Independent credentials: no secret-like value (PASSWORD, PASS, SECRET, KEY, TOKEN) in this file may equal ANY secret-like value in any OTHER
  # homelab secrets file (this service's other instance, or another service's), and each must be at least 12 characters. Values are never printed.
  others=()
  for f in "$etc"/homelab-*/env; do [[ -f $f && $f != "$env_file" ]] && others+=("$f"); done
  "$PY" - "$env_file" "${others[@]}" <<'PYEOF' || die "the secrets in $env_file are not independent of the other instances' (or too short); see above. Nothing was started."
import re, sys
def secrets(path):
    out = {}
    for line in open(path, encoding="utf-8", errors="replace"):
        line = line.strip()
        if not line or line.startswith("#") or "=" not in line: continue
        k, v = line.split("=", 1)
        if re.search(r"PASSWORD|PASS|SECRET|KEY|TOKEN", k.upper()) and not k.upper().endswith("_FILE"): out[k] = v.strip().strip('"').strip("'")
    return out
mine = secrets(sys.argv[1])
bad = False
for k, v in mine.items():
    if len(v) < 12: print(f"{k} is shorter than 12 characters", file=sys.stderr); bad = True
seen = {}
for other in sys.argv[2:]:
    for k2, v2 in secrets(other).items(): seen.setdefault(v2, []).append((other, k2))
for k, v in mine.items():
    if v and v in seen:
        for other, k2 in seen[v]: print(f"{k} here has the same value as {k2} in {other}", file=sys.stderr)
        bad = True
sys.exit(1 if bad else 0)
PYEOF
  # The port: if anything listens on it, it must be THIS instance's own container publishing it on loopback (a re-run), never something else.
  listeners=$(ss -ltnH "sport = :$port") || die "ss failed, so I cannot see who holds port $port; nothing was started."
  mine_ports=$(docker ps --filter "label=com.docker.compose.project=$svc-$inst" --format '{{.Ports}}') || die "docker ps failed, so I cannot tell who holds port $port; nothing was started."
  if [[ -n $listeners ]]; then
    grep -qF "127.0.0.1:$port->" <<<"$mine_ports" || die "port $port is in use and it is not by the '$svc-$inst' containers (a published port of theirs on 127.0.0.1:$port was not found); nothing was started."
  else
    all_ports=$(docker ps --format '{{.Ports}}') || die "docker ps failed, so I cannot tell whether a container publishes port $port; nothing was started."
    if grep -qF ":$port->" <<<"$all_ports"; then die "a container publishes port $port even though nothing is listening on it; nothing was started."; fi
  fi
  # Never start on a volume left by a restore that did not finish (deploy/restore-guard.sh).
  . "$here/../restore-guard.sh"
  rg_usable_compose -f "$here/$svc/compose.yml" -p "$svc-$inst" || die "a volume of this instance was made by a restore that is not complete (see above); nothing was started."
  if [[ $svc == nextcloud ]]; then
    # The subnet: no existing Docker network may overlap it, except this instance's own network (named nextcloud_<instance>, made by this compose project).
    netids=$(docker network ls -q) || die "docker network ls failed, so I cannot check subnet $net.0/24; nothing was started."
    for nid in $netids; do
      info=$(docker network inspect --format '{{.Name}}|{{index .Labels "com.docker.compose.project"}}|{{range .IPAM.Config}}{{.Subnet}} {{end}}' "$nid") || die "docker network inspect $nid failed, so I cannot check subnet $net.0/24; nothing was started."
      IFS='|' read -r nname nproj nsubs <<<"$info"
      [[ $nname == "nextcloud_$inst" && $nproj == "nextcloud-$inst" ]] && continue
      for sub in $nsubs; do
        "$PY" -c 'import ipaddress,sys; sys.exit(1 if ipaddress.ip_network(sys.argv[1],strict=False).overlaps(ipaddress.ip_network(sys.argv[2])) else 0)' "$sub" "$net.0/24" \
          || die "subnet $net.0/24 overlaps $sub, which belongs to Docker network '$nname' (not this instance's); nothing was started."
      done
    done
  fi
fi
args=(compose -f "$here/$svc/compose.yml" -p "$svc-$inst")
case "$act" in
  config) exec docker "${args[@]}" config --quiet;;
  up)     exec docker "${args[@]}" up -d;;
  down)   exec docker "${args[@]}" down;;   # no -v: volumes are never removed here
esac
