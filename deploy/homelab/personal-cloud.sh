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
  [[ -f $env_file && ! -L $env_file ]] || die "$env_file does not exist (or is a link). Create it first (docs/homelab/PERSONAL-CLOUD.md); a '$inst' instance never falls back to the '$other' secrets."
  case "$(uname -s)" in MINGW*|MSYS*|CYGWIN*) ;; *)
    got=$(stat -c '%a %u' "$env_file") || die "could not read $env_file's owner"
    [[ $got == "600 0" || $got == "400 0" ]] || die "$env_file must be owned by root with mode 600 or 400 (it is: $got)";; esac
  if [[ -e $other_file ]]; then
    [[ ! $env_file -ef $other_file ]] || die "$env_file and $other_file are the same file; the two instances must have their own secrets."
    ! cmp -s "$env_file" "$other_file" || die "$env_file is identical to $other_file; the two instances must have their own secrets."
  fi
  grep -qE '^HOMELAB_INSTANCE=' "$env_file" && ! grep -qxF "HOMELAB_INSTANCE=$inst" "$env_file" && die "$env_file names a different instance; refusing."
  command -v docker >/dev/null || die "docker is not installed"
  used=$(docker ps --format '{{.Ports}}') || die "docker ps failed, so I cannot check that port $port is free; nothing was started."
  grep -qE "127\.0\.0\.1:$port->|:$port->" <<<"$used" && ! docker ps -q --filter "label=com.docker.compose.project=$svc-$inst" | grep -q . && die "port $port is already published by another container; nothing was started."
  if [[ $svc == nextcloud ]]; then
    nets=$(docker network inspect --format '{{range .IPAM.Config}}{{.Subnet}} {{end}}' $(docker network ls -q) 2>/dev/null) || nets=""
    grep -qF "$net.0/24" <<<"$nets" && ! docker network ls --format '{{.Name}}' | grep -qx "nextcloud_$inst" && die "subnet $net.0/24 is already used by another Docker network; nothing was started."
  fi
fi
args=(compose -f "$here/$svc/compose.yml" -p "$svc-$inst")
case "$act" in
  config) exec docker "${args[@]}" config --quiet;;
  up)     exec docker "${args[@]}" up -d;;
  down)   exec docker "${args[@]}" down;;   # no -v: volumes are never removed here
esac
