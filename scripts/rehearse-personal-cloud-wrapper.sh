#!/usr/bin/env bash
# Real-Docker acceptance of deploy/homelab/personal-cloud.sh `up` and `down` on a developer PC (not the Lenovo):
#   bash scripts/rehearse-personal-cloud-wrapper.sh nextcloud:personal nextcloud:business paperless-ngx:business ...
# For each <service>:<instance> it generates its OWN secrets in a temporary folder (never printed), runs the wrapper's `up`, waits for every container to
# be healthy, checks the answer on loopback and that the port is on 127.0.0.1 only, runs `down` and checks the containers are gone but the volumes kept,
# then removes ONLY the containers, network and volumes whose names the wrapper derives for those instances (and the images it pulled that were not
# there before). It refuses to start if any of those names already exists, so it can never touch something that was already there.
# On Windows there is no `ss`; a small stand-in built on netstat is put first on PATH for the run.
set -uo pipefail
here=$(cd "$(dirname "$0")/.." && pwd)
win() { if command -v cygpath >/dev/null; then cygpath -m "$1"; else printf %s "$1"; fi; }
T=$(mktemp -d); umask 077
if ! command -v ss >/dev/null; then
  mkdir -p "$T/bin"; cat > "$T/bin/ss" <<'SS'
#!/usr/bin/env bash
port=${@: -1}; port=${port##*:}
netstat -an 2>/dev/null | tr -d '\r' | grep -E "(127\.0\.0\.1|0\.0\.0\.0|\[::\]):$port .*LISTEN" | while read -r _; do echo "LISTEN 0 0 127.0.0.1:$port 0.0.0.0:*"; done
SS
  chmod +x "$T/bin/ss"; export PATH="$T/bin:$PATH"
fi
ETC=$(win "$T/etc"); export HOMELAB_PERSONAL_CLOUD_ETC=$ETC
declare -A PORT=( [nextcloud:personal]=8180 [nextcloud:business]=8181 [paperless-ngx:personal]=8010 [paperless-ngx:business]=8011 [immich:personal]=2283 [immich:business]=2284 )
declare -A URL=( [nextcloud]=/status.php [paperless-ngx]=/api/ [immich]=/api/server/ping )
fails=0; pass() { echo "PASS: $*"; }; fail() { echo "FAIL: $*"; fails=$((fails+1)); }
specs=("$@"); [ ${#specs[@]} -ge 1 ] || { echo "usage: $0 <service>:<instance> ..."; exit 2; }
volnames() { # service instance -> the volume names its compose file creates
  case $1 in nextcloud) for v in "" _html _data _db; do echo "nextcloud_$2$v"; done;; paperless-ngx) for v in "" _data _media _consume _export _db; do echo "paperless_$2$v"; done;; immich) for v in "" _library _db; do echo "immich_$2$v"; done;; esac
}
# 1. refuse if anything with these names exists already
for sp in "${specs[@]}"; do svc=${sp%%:*}; inst=${sp##*:}
  if docker ps -a --format '{{.Names}}' | grep -q "^$svc-$inst-"; then echo "REFUSING: containers named $svc-$inst-* already exist"; exit 3; fi
  for v in $(volnames "$svc" "$inst"); do docker volume ls -q | grep -qx "$v" && { echo "REFUSING: volume $v already exists"; exit 3; }; done
done
imgs_before=$(docker images --format '{{.Repository}}:{{.Tag}}@{{.ID}}' | sort)
# 2. secrets per instance, independently generated
mk() { # service instance
  local d=$T/etc/homelab-$1-$2; mkdir -p "$d"; local P A K; P=$(openssl rand -hex 16); A=$(openssl rand -hex 12); K=$(openssl rand -hex 24)
  case $1 in
    nextcloud) printf 'POSTGRES_PASSWORD=%s\nNEXTCLOUD_ADMIN_USER=admin\nNEXTCLOUD_ADMIN_PASSWORD=%s\n' "$P" "$A";;
    paperless-ngx) printf 'POSTGRES_PASSWORD=%s\nPAPERLESS_DBPASS=%s\nPAPERLESS_SECRET_KEY=%s\nPAPERLESS_ADMIN_USER=admin\nPAPERLESS_ADMIN_PASSWORD=%s\n' "$P" "$P" "$K" "$A";;
    immich) printf 'POSTGRES_PASSWORD=%s\nDB_PASSWORD=%s\n' "$P" "$P";;
  esac > "$d/env"
}
remove_all() { # service instance: containers of the compose project, its network, and ONLY the named volumes derived from the instance (compose interpolation needs variables, so docker is used directly)
  local svc=$1 inst=$2 c n v
  for c in $(docker ps -aq --filter "label=com.docker.compose.project=$svc-$inst"); do docker rm -f -v "$c" >/dev/null 2>&1; done
  for n in $(docker network ls -q --filter "label=com.docker.compose.project=$svc-$inst"); do docker network rm "$n" >/dev/null 2>&1; done
  for v in $(volnames "$svc" "$inst"); do docker volume rm "$v" >/dev/null 2>&1; done
}
cleanup() {
  for sp in "${specs[@]}"; do svc=${sp%%:*}; inst=${sp##*:}
    remove_all "$svc" "$inst"
  done
  rm -rf "$T"
}
trap cleanup EXIT
for sp in "${specs[@]}"; do svc=${sp%%:*}; inst=${sp##*:}; mk "$svc" "$inst"; done
# the same secrets file for another instance must be refused (a control for the independence check)
if [ ${#specs[@]} -ge 2 ] && [ "${specs[0]%%:*}" = "${specs[1]%%:*}" ]; then
  s=${specs[0]%%:*}; a=${specs[0]##*:}; b=${specs[1]##*:}
  cp "$T/etc/homelab-$s-$a/env" "$T/etc/homelab-$s-$b/env.copy"; mv "$T/etc/homelab-$s-$b/env" "$T/etc/homelab-$s-$b/env.own"; mv "$T/etc/homelab-$s-$b/env.copy" "$T/etc/homelab-$s-$b/env"
  bash "$here/deploy/homelab/personal-cloud.sh" "$s" "$b" up >/dev/null 2>&1 && fail "a copy of the other instance's secrets was accepted" || pass "a copy of the other instance's secrets was refused"
  mv "$T/etc/homelab-$s-$b/env.own" "$T/etc/homelab-$s-$b/env"
fi
finish() { local svc=$1 inst=$2 # a second `up` of a running instance is accepted (its own port holder), then down: one stack at a time
  bash "$here/deploy/homelab/personal-cloud.sh" "$svc" "$inst" up >/dev/null 2>&1 && pass "$svc $inst: a second up (re-run) is accepted" || fail "$svc $inst: re-run refused"
  bash "$here/deploy/homelab/personal-cloud.sh" "$svc" "$inst" down >/dev/null 2>&1 && pass "$svc $inst: down" || fail "$svc $inst: down failed"
  [ -z "$(docker ps -aq --filter "label=com.docker.compose.project=$svc-$inst")" ] && pass "$svc $inst: containers removed by down" || fail "$svc $inst: containers remain after down"
  kept=0; for v in $(volnames "$svc" "$inst" | sed 1d); do docker volume ls -q | grep -qx "$v" && kept=$((kept+1)); done
  [ "$kept" -ge 2 ] && pass "$svc $inst: volumes kept by down ($kept)" || fail "$svc $inst: volumes missing after down"
}
# 3. up (one stack at a time: each is taken down before the next starts)
for sp in "${specs[@]}"; do svc=${sp%%:*}; inst=${sp##*:}; port=${PORT[$sp]}
  echo "== up $svc $inst"
  docker compose version >/dev/null 2>&1 || { echo "no docker compose"; exit 4; }
  out=$(bash "$here/deploy/homelab/personal-cloud.sh" "$svc" "$inst" up 2>&1) && pass "$svc $inst: up" || { fail "$svc $inst: up: $(echo "$out" | tail -3)"; continue; }
  ok=0
  for i in $(seq 1 60); do sleep 10
    ps=$(docker ps --filter "label=com.docker.compose.project=$svc-$inst" --format '{{.Names}} {{.Status}}' 2>/dev/null | tr -d '\r')
    [ "$(printf %s "$ps" | grep -c .)" -ge 3 ] || continue
    ! printf '%s\n' "$ps" | grep -vq ' Up ' && ! printf '%s\n' "$ps" | grep -qE 'starting|unhealthy' && printf '%s\n' "$ps" | grep -q '(healthy)' && { ok=1; break; }
  done
  [ $ok = 1 ] && pass "$svc $inst: every container healthy" || { fail "$svc $inst: not all healthy"; printf '%s\n' "$ps"; }
  code=$(curl -s -o /dev/null -w '%{http_code}' -m 15 "http://127.0.0.1:$port${URL[$svc]}"); case $code in 200|301|302|401|403) pass "$svc $inst: answers on loopback (HTTP $code)";; *) fail "$svc $inst: HTTP $code";; esac
  docker ps --filter "label=com.docker.compose.project=$svc-$inst" --format '{{.Ports}}' | tr -d '\r' | grep -q '0\.0\.0\.0\|\[::\]' && fail "$svc $inst: published beyond loopback" || pass "$svc $inst: published on 127.0.0.1 only"
  if [ "$svc" = nextcloud ]; then echo "info: trusted proxies = $(docker exec "$svc-$inst-app-1" printenv TRUSTED_PROXIES 2>&1 | head -1)"; fi
  finish "$svc" "$inst"
done
# 5. remove exactly what these runs made
for sp in "${specs[@]}"; do svc=${sp%%:*}; inst=${sp##*:}
  remove_all "$svc" "$inst"
  left=0; for v in $(volnames "$svc" "$inst"); do docker volume ls -q | grep -qx "$v" && left=$((left+1)); done
  [ $left = 0 ] && pass "$svc $inst: its volumes removed afterwards" || fail "$svc $inst: $left volumes left"
done
for img in $(docker images --format '{{.Repository}}:{{.Tag}}@{{.ID}}' | sort | comm -13 <(echo "$imgs_before") - ); do docker rmi "${img##*@}" >/dev/null 2>&1; done
echo "failures: $fails"; exit $fails
