#!/usr/bin/env bash
# Installs n8n on the Lenovo from compose.yml beside this script, then proves it is up, pinned and private.
# Run it yourself from the repository folder, connected with:  ssh -L 5678:127.0.0.1:5678 <lenovo>
#
#   sudo HOMELAB_N8N_TAILNET_HOST=<lenovo>.<tailnet>.ts.net deploy/homelab/n8n/install.sh
#                      install (or re-check) and verify; nothing is published. The tailnet name is remembered, so later
#                      runs need no HOMELAB_N8N_TAILNET_HOST unless you want to change it.
#   then open http://localhost:5678 on the desktop (through that SSH session, in Chrome, Edge or Firefox) and create
#   n8n's owner account straight away
#   sudo deploy/homelab/n8n/install.sh --serve   publish to your tailnet only, at https://<lenovo>:5443, refused until
#                                                the owner account exists
#   sudo deploy/homelab/n8n/install.sh --stop    stop it; the container and its data are kept
#
# The encryption key: a first install generates it from the kernel's random source and writes it, with the tailnet
# address, to /etc/homelab-n8n/n8n.env (folder 0700, file 0600, root only). It is never printed, never passed to a
# command as an argument, and never replaced: a later run reuses it, and refuses if the file is missing while n8n's data
# volume exists (the data would be unreadable without it). Back it up as README.md says.
#
# n8n's user: 10050:10050 by default, an id that is no account on this machine, so no login (the owner's included,
# which is 1000) can read n8n's key or data through /proc. Refused if that id is a user or group here; choose another
# with HOMELAB_N8N_UID=<n>, remembered in /etc/homelab-n8n/uid. The data volume is handed to that id before n8n starts,
# by a one-off root container of the same pinned image with no network and only the capabilities chown needs.
#
# Data volume: n8n_n8n-data, or the one recorded in /etc/homelab-n8n/data-volume. After a restore (README.md,
# "Restore"), run once with HOMELAB_N8N_DATA_VOLUME=<restored volume> to move onto it; the old one is kept.
#
# Safe to run again. It never opens a router port, uses Funnel, touches DNS or the firewall, mounts the Docker socket,
# resets Tailscale Serve, or touches any container, network or volume it did not create.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
name=n8n-n8n-1
network=n8n_n8n
default_volume=n8n_n8n-data
port=5678
serve_port=5443 # Mission Control has Serve's default HTTPS port (443), Uptime Kuma 3443, Jellyfin 8920
say() { printf '%s\n' "$*"; }
fail() { printf 'STOPPED: %s\n' "$*" >&2; exit 1; }

[ "$#" -le 2 ] || fail "too many options (use --serve, --serve --owner-account-exists, or --stop)"
mode="${1:-}"
override="${2:-}"
case "$mode" in ""|--serve|--stop) ;; *) fail "unknown option: $mode (use --serve or --stop)" ;; esac
case "$override" in ""|--owner-account-exists) ;; *) fail "unknown option: $override" ;; esac
[ -z "$override" ] || [ "$mode" = "--serve" ] || fail "--owner-account-exists only goes with --serve."
# Everything below runs as root, and only below this line does the script read or write its root-only files.
[ "$(id -u)" -eq 0 ] || fail "run it with sudo (Docker needs it on this machine, and the key file is root's alone)."
for tool in docker ss curl stat od getent; do command -v "$tool" >/dev/null || fail "$tool is not installed."; done
docker compose version >/dev/null 2>&1 || fail "the Docker Compose plugin is not installed."

valid_volume() { [[ $1 =~ ^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$ ]]; }
# Does n8n's container exist? If Docker cannot answer, stop: guessing "no" would treat an existing install as new.
ids="$(docker ps -a -q --filter "name=^${name}\$")" || fail "Docker did not answer (docker ps failed); nothing was changed."
existed=0
[ -z "$ids" ] || existed=1
data_volume() { docker inspect "$name" --format '{{range .Mounts}}{{if eq .Destination "/home/node/.n8n"}}{{.Name}}{{end}}{{end}}'; }
in_use=""
[ "$existed" -eq 0 ] || in_use="$(data_volume)"

# --stop needs nothing but the container: no record or key file can stand in its way.
if [ "$mode" = "--stop" ]; then
  if [ "$existed" -eq 0 ]; then say "n8n is not installed here; nothing to stop."; exit 0; fi
  docker stop "$name" >/dev/null
  say "n8n stopped. The container and its data volume (${in_use:-unknown}) are kept; nothing was deleted."
  [ -z "$in_use" ] || say "To back it up now: sudo MC_DATA_VOLUME=$in_use deploy/volume-backup.sh /var/backups/homelab-n8n"
  say "Back up the key file as well (README.md, \"Back up\"): the data cannot be read without it."
  exit 0
fi

# Loopback-only needs Docker Engine 28 or newer. Older engines let another device on the home network reach a port
# published to 127.0.0.1, or reach the container straight through the Lenovo (fixed in Docker Engine 28.0.0).
engine="$(docker version --format '{{.Server.Version}}' 2>/dev/null || true)"
[[ $engine =~ ^([0-9]+)\. ]] || fail "could not tell Docker Engine's version ('$engine'); nothing was changed."
[ "${BASH_REMATCH[1]}" -ge 28 ] || fail "Docker Engine $engine is older than 28.0, so a port bound to 127.0.0.1 is not private from the home network (Mission Control's included). Upgrade Docker first; nothing was changed."

# Root-only records: the key file and the data volume, kept here so they survive the container being removed.
state_dir="${HOMELAB_N8N_STATE_DIR:-/etc/homelab-n8n}" # changed only by the tests
env_file="$state_dir/n8n.env"
# A root-only path must be exactly that: owned by root (user and group), with the given mode, and not a link. Checked
# on the real file every run, because a stand-in or a copied file can look right without being so.
private() {
  local got
  [ ! -L "$1" ] || fail "$1 is a link; it must be a plain root-only file or folder. Nothing was changed."
  got="$(stat -c '%a %u %g' "$1" 2>/dev/null || true)"
  [ "$got" = "$2 0 0" ] || fail "$1 must be owned by root with mode $2 (it is: ${got:-unreadable}). Nobody else may read n8n's key. Fix it with: sudo chown root:root $1 && sudo chmod $2 $1 (and consider the key exposed if anyone else could read it). Nothing was changed."
}
[ ! -e "$state_dir" ] || private "$state_dir" 700
[ ! -e "$env_file" ] || private "$env_file" 600
# A key file half-written by an interrupted run never reached n8n (it is renamed into place only when complete).
if [ -e "$env_file.new" ]; then rm -f "$env_file.new"; say "Removed a half-written key file left by an earlier run."; fi

# n8n's own user and group id: never an account or group on this machine. The owner's login (uid 1000) or any other
# account sharing the id could read the key from /proc/<pid>/environ and the data through /proc/<pid>/root.
recorded_uid=""
if [ -f "$state_dir/uid" ]; then recorded_uid="$(tr -d '[:space:]' < "$state_dir/uid")"; fi
run_uid="${HOMELAB_N8N_UID:-${recorded_uid:-10050}}"
[[ $run_uid =~ ^[1-9][0-9]{4}$ ]] && [ "$run_uid" -le 59999 ] \
  || fail "n8n's user id must be a number from 10000 to 59999 (got: '$run_uid'); nothing was changed."
taken="$(getent passwd "$run_uid" || true)"
[ -z "$taken" ] || fail "user id $run_uid is the account '${taken%%:*}' on this machine, which could then read n8n's key and data. Choose an unused id: sudo HOMELAB_N8N_UID=<unused number from 10000 to 59999> $0. Nothing was changed."
taken="$(getent group "$run_uid" || true)"
[ -z "$taken" ] || fail "group id $run_uid is the group '${taken%%:*}' on this machine, whose members could then read n8n's data. Choose an unused id: sudo HOMELAB_N8N_UID=<unused number from 10000 to 59999> $0. Nothing was changed."
[ -z "$recorded_uid" ] || [ "$recorded_uid" = "$run_uid" ] || say "Changing n8n's user id from $recorded_uid to $run_uid; its data volume is handed over before it starts."
export HOMELAB_N8N_UID="$run_uid" # compose.yml runs n8n as this user and group

recorded=""
if [ -f "$state_dir/data-volume" ]; then
  recorded="$(tr -d '[:space:]' < "$state_dir/data-volume")"
  valid_volume "$recorded" || fail "$state_dir/data-volume does not hold a valid volume name; nothing was changed."
fi
if [ -n "$recorded" ] && [ -n "$in_use" ] && [ "$recorded" != "$in_use" ] && [ -z "${HOMELAB_N8N_DATA_VOLUME:-}" ]; then
  fail "the container uses volume $in_use but $recorded is recorded as n8n's data. Nothing was changed; name the one to use with HOMELAB_N8N_DATA_VOLUME=<volume>."
fi
current="${recorded:-${in_use:-$default_volume}}"
image="$(grep -oE 'n8nio/n8n:[^ ]+@sha256:[0-9a-f]{64}' "$here/compose.yml" | head -1 || true)"
[ -n "$image" ] || fail "compose.yml names no pinned n8nio/n8n image; nothing was changed."

# The key file: read (never printed), or generated on a first install. The key is only ever handled by shell
# built-ins (read, printf), so it never appears in a process list.
key=""
host=""
if [ -e "$env_file" ]; then
  while IFS= read -r line || [ -n "$line" ]; do
    case "$line" in
      N8N_ENCRYPTION_KEY=*) key="${line#N8N_ENCRYPTION_KEY=}" ;;
      N8N_HOST=*) host="${line#N8N_HOST=}" ;;
    esac
  done < "$env_file"
  [[ $key =~ ^[A-Za-z0-9+/=_-]{24,}$ ]] || fail "$env_file holds no usable N8N_ENCRYPTION_KEY. Put back the copy you backed up (README.md, \"Restore\"); nothing was changed."
else
  if docker volume inspect "$current" >/dev/null 2>&1; then
    fail "n8n's data volume $current exists but its key file $env_file is missing, so its credentials could not be read. Put back the key file you backed up (README.md, \"If the key file is lost\"); nothing was changed."
  fi
fi
new_host="${HOMELAB_N8N_TAILNET_HOST:-$host}"
[ -n "$new_host" ] || fail "say the Lenovo's tailnet name, for example: sudo HOMELAB_N8N_TAILNET_HOST=<lenovo>.<tailnet>.ts.net $0 (the host in Mission Control's address, which 'tailscale serve status' shows, ending in .ts.net). Nothing was changed."
[[ $new_host =~ ^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)*\.ts\.net$ ]] \
  || fail "'$new_host' is not a tailnet name (lower case, ending in .ts.net); n8n is only ever addressed on the tailnet. Nothing was changed."
[ -z "$host" ] || [ "$host" = "$new_host" ] || say "Changing n8n's tailnet address from $host to $new_host (the key is kept)."

# The pinned image, pulled only if missing, so a failed download is reported as one, not as a problem with the data.
docker image inspect "$image" >/dev/null 2>&1 || docker pull -q "$image" >/dev/null \
  || fail "could not download the pinned image $image (is the Lenovo online?); nothing was changed."

if [ -n "${HOMELAB_N8N_DATA_VOLUME:-}" ] && [ "$HOMELAB_N8N_DATA_VOLUME" != "$current" ]; then
  # Moving onto another volume (a restored copy). It must already exist, belong to nothing else, hold n8n's database
  # and settings, and have been made with this same key, so a typo, a half-finished restore, another service's volume
  # or another installation's data never becomes n8n's.
  volume="$HOMELAB_N8N_DATA_VOLUME"
  valid_volume "$volume" || fail "invalid volume name: $volume"
  docker volume inspect "$volume" >/dev/null 2>&1 || fail "volume $volume does not exist; nothing was changed."
  project="$(docker volume inspect "$volume" --format '{{index .Labels "com.docker.compose.project"}}')"
  case "$project" in ""|n8n|"<no value>") ;; *) fail "volume $volume belongs to $project, not n8n; nothing was changed." ;; esac
  users="$(docker ps -a --filter "volume=$volume" --format '{{.Names}}' | grep -vx "$name" || true)"
  [ -z "$users" ] || fail "volume $volume is used by another container ($users); nothing was changed."
  [ -n "$key" ] || fail "there is no key file for volume $volume; put back the key file you backed up first. Nothing was changed."
  # The key reaches the check through --env-file, never the command line, and the check prints nothing either way.
  # Read-only, as root with only the right to read any file, so a restore still owned by another id can be checked.
  docker run --rm --network none --user 0:0 --cap-drop ALL --cap-add DAC_READ_SEARCH --security-opt no-new-privileges:true \
    --env-file "$env_file" -v "$volume":/data:ro --entrypoint node "$image" -e \
    'try{const f=require("fs");const s=JSON.parse(f.readFileSync("/data/config","utf8"));process.exit(f.statSync("/data/database.sqlite").size>0&&s.encryptionKey===process.env.N8N_ENCRYPTION_KEY?0:1)}catch(e){process.exit(2)}' \
    >/dev/null 2>&1 \
    || fail "volume $volume holds no n8n data made with this key (config and database.sqlite, the key matching $env_file), or the image could not be run; nothing was changed."
  say "Moving n8n's data from volume $current to $volume. $current is kept unchanged."
else
  volume="$current"
fi
# compose.yml names the volume and the key file from these.
export HOMELAB_N8N_DATA_VOLUME="$volume" HOMELAB_N8N_ENV_FILE="$env_file"

listening="$(ss -ltnH "sport = :$port")"
if [ "$existed" -eq 0 ] && [ -n "$listening" ]; then
  fail "something else already listens on port $port; nothing was changed."
fi

# Write the key file (first install, or a changed tailnet name) as root, 0600, through a temporary file in the same
# root-only folder, then check the real modes and owner.
if [ ! -e "$env_file" ] || [ "$host" != "$new_host" ]; then
  created_key=0
  if [ -z "$key" ]; then
    key="$(od -An -tx1 -N32 /dev/urandom | tr -d ' \n')" # 256 bits from the kernel's CSPRNG
    [[ $key =~ ^[0-9a-f]{64}$ ]] || fail "could not generate an encryption key; nothing was changed."
    created_key=1
  fi
  url="https://$new_host:$serve_port/"
  (
    umask 077
    mkdir -p "$state_dir"
    tmp="$env_file.new"
    {
      printf '%s\n' "# Written by deploy/homelab/n8n/install.sh. Root only. Holds n8n's encryption key: never share or print it."
      printf '%s\n' "# Back it up apart from the data (README.md). Losing it makes every saved credential unreadable."
      printf 'N8N_ENCRYPTION_KEY=%s\n' "$key"
      printf 'N8N_HOST=%s\n' "$new_host"
      printf '%s\n' "N8N_PROTOCOL=https"
      printf 'N8N_EDITOR_BASE_URL=%s\n' "$url"
      printf 'N8N_WEBHOOK_URL=%s\n' "$url"
      printf 'WEBHOOK_URL=%s\n' "$url" # the older name for N8N_WEBHOOK_URL, still read
    } > "$tmp"
    chmod 600 "$tmp"
    mv -f "$tmp" "$env_file"
  ) || { rm -f "$env_file.new"; fail "could not write $env_file; nothing else was changed."; }
  chmod 700 "$state_dir"
  private "$state_dir" 700
  private "$env_file" 600
  if [ "$created_key" -eq 1 ]; then say "Encryption key: generated and saved in $env_file (root only, 0600). Back it up (README.md)."
  else say "Key file: rewritten for $new_host with the same key ($env_file, root only, 0600)."; fi
else
  say "Encryption key: kept from $env_file (root only, 0600)."
fi
key="" # not needed again in this script

compose=(docker compose -f "$here/compose.yml")
# If anything below fails on a first install, remove only what this run created (the container and its network).
# The data volume and the key file are always kept together: n8n may already have written data with that key. A
# container that already existed is left as it was, unless it is exposed beyond loopback or unsafe (see below).
cleanup() {
  status=$?
  if [ "$status" -ne 0 ] && [ "$existed" -eq 0 ]; then
    "${compose[@]}" down >/dev/null 2>&1 || true
    left="$(docker ps -a -q --filter "name=^${name}\$" 2>/dev/null || echo unknown)"
    if [ -z "$left" ]; then
      say "Removed n8n's container and network; the data volume and the key file are kept."
    else
      docker stop "$name" >/dev/null 2>&1 || true
      running="$(docker ps -q --filter "name=^${name}\$" 2>/dev/null || echo unknown)"
      if [ -z "$running" ]; then
        say "Could not remove n8n's container, so it was stopped instead; the volume and key file are kept. See: sudo docker ps -a"
      else
        say "WARNING: could not stop n8n's container. Stop it now by hand: sudo docker stop $name"
      fi
    fi
  fi
  exit "$status"
}
trap cleanup EXIT

# Private: Docker may publish only 127.0.0.1:5678. Checked as soon as the container exists, before anything waits on it.
# If not, it is taken down even if it existed before: it must never stay exposed.
exposed() { existed=0; fail "$1; taking n8n down so nothing stays exposed (the data volume and key file are kept)."; }
# The same for privileges and mounts: a re-run may just have recreated the container from a changed file, and it must
# never be left running privileged, as root, or with the Docker socket (restart: unless-stopped).
unsafe() { existed=0; fail "$1; taking n8n down so it does not keep running like that (the data volume and key file are kept)."; }
check_bindings() {
  bindings="$(docker inspect "$name" --format '{{range $p, $b := .NetworkSettings.Ports}}{{range $b}}{{$p}}={{.HostIp}}:{{.HostPort}} {{end}}{{end}}')"
  if [ -z "$bindings" ]; then
    # A container that has stopped, or is restarting after a crash, has no bindings at all: that is n8n failing to
    # start, not an exposure. Say so.
    state="$(docker inspect "$name" --format '{{.State.Status}} {{.State.ExitCode}}' 2>/dev/null || true)"
    read -r status exit_code <<<"$state"
    if [ "${status:-}" != "running" ]; then
      say "n8n is not running (state: ${status:-unknown}, exit code ${exit_code:-unknown}). Its last log lines:"
      "${compose[@]}" logs --tail 40 || true
      fail "n8n stopped as it started, so nothing is published; the log lines above say why."
    fi
    exposed "Docker reports no port binding for it"
  fi
  for b in $bindings; do
    [ "$b" = "$port/tcp=127.0.0.1:$port" ] || exposed "Docker publishes it beyond loopback ($b)"
  done
}

say "Creating n8n's network, volume and container from the pinned image (not started yet)..."
"${compose[@]}" up --no-start
# Hand the data volume to n8n's user before it starts: a one-off root container of the same pinned image, no network,
# every capability dropped except chown and reading any folder, changing only entries not already that user's and
# never following a link.
own='const f=require("fs"),p=require("path"),u=Number(process.argv[1]);let n=0;const fix=q=>{const s=f.lstatSync(q);if(s.uid!==u||s.gid!==u){f.lchownSync(q,u,u);n++}if(s.isDirectory())for(const e of f.readdirSync(q))fix(p.join(q,e))};fix("/data");console.log(n)'
handed="$(docker run --rm --network none --user 0:0 --cap-drop ALL --cap-add CHOWN --cap-add DAC_READ_SEARCH \
  --security-opt no-new-privileges:true -v "$volume":/data --entrypoint node "$image" -e "$own" "$run_uid")" \
  || fail "could not hand volume $volume to n8n's user $run_uid."
if [[ $handed =~ ^[0-9]+$ ]] && [ "$handed" -gt 0 ]; then say "Data volume $volume: $handed entries handed to n8n's user $run_uid."
else say "Data volume $volume: already n8n's user $run_uid's."; fi

say "Starting n8n..."
"${compose[@]}" up -d
check_bindings

say "Waiting for it to answer on 127.0.0.1:$port/healthz (up to 3 minutes; the first start builds its database)..."
code=000
for _ in $(seq 1 90); do
  code="$(curl -s --max-time 10 -o /dev/null -w '%{http_code}' "http://127.0.0.1:$port/healthz" || true)"
  [ "$code" = "200" ] && break
  sleep 2
done
if [ "$code" = "200" ]; then say "Answering: HTTP 200."
else "${compose[@]}" logs --tail 40; fail "it did not answer (last HTTP status $code); the logs are above."; fi

# Private again, now it runs: the binding, every listener on the port (IPv4 and IPv6) loopback, and its own network alone.
check_bindings
listeners="$(ss -ltnH "sport = :$port" | awk '{print $4}')"
if [ -n "$listeners" ]; then
  say "Listening on: $(tr '\n' ' ' <<<"$listeners")"
  if grep -vqE "^(127\.0\.0\.1|\[::1\]):$port\$" <<<"$listeners"; then exposed "it listened beyond loopback"; fi
else
  say "Listening on: no proxy process (Docker's userland proxy is off); Docker's binding is 127.0.0.1:$port only."
fi
nets="$(docker inspect "$name" --format '{{.HostConfig.NetworkMode}}|{{range $n, $_ := .NetworkSettings.Networks}}{{$n}} {{end}}')"
[ "$nets" = "$network|$network " ] || exposed "it is not on its own network $network alone ($nets)"
members="$(docker ps -a --filter "network=$network" --format '{{.Names}}' | sort | tr '\n' ' ' | sed 's/ $//')"
[ "$members" = "$name" ] || exposed "network $network is shared with other containers ($members); it must be n8n's alone"
posture="$(docker inspect "$name" --format 'privileged={{.HostConfig.Privileged}} drop={{join .HostConfig.CapDrop ","}} add={{join .HostConfig.CapAdd ","}} opts={{join .HostConfig.SecurityOpt ","}}')"
case " $posture " in *" privileged=false "*) ;; *) unsafe "it runs privileged; it must not ($posture)" ;; esac
case " $posture " in *" drop=ALL "*) ;; *) unsafe "not every capability is dropped ($posture)" ;; esac
case " $posture " in *" add= "*) ;; *) unsafe "it has capabilities added; it must have none ($posture)" ;; esac
nnp=0
IFS=, read -ra security_opts <<<"${posture##*opts=}"
for o in "${security_opts[@]}"; do
  case "$o" in no-new-privileges|no-new-privileges:true|no-new-privileges=true) nnp=1 ;; esac
done
[ "$nnp" -eq 1 ] || unsafe "no-new-privileges is not set ($posture)"
devices="$(docker inspect "$name" --format '{{range .HostConfig.Devices}}{{.PathOnHost}}:{{.PathInContainer}} {{end}}')"
[ -z "${devices// /}" ] || unsafe "it has devices '${devices}'; it must have none"
say "Private: Docker publishes 127.0.0.1:$port only, IPv4 and IPv6 listeners checked; own network $network, shared with nothing."
say "Least privilege: not privileged, every capability dropped, none added, no-new-privileges, no devices."

# Mounts: exactly its data volume. Nothing from the host, so no Docker socket under any path.
mount_set="$(docker inspect "$name" --format '{{range .Mounts}}{{.Type}}:{{.Destination}} {{end}}')"
[ "$mount_set" = "volume:/home/node/.n8n " ] \
  || unsafe "it has mounts other than its data volume ($mount_set); nothing else may be mounted"
mounts="$(docker inspect "$name" --format '{{range .Mounts}}{{.Source}} {{end}}')"
[[ $mounts != *docker.sock* ]] || unsafe "the Docker socket is mounted; it must not be"
# Its two in-memory folders (compose.yml, "tmpfs"): exactly these, as configured, and, inside the running container,
# really tmpfs and owned by n8n's user alone. Without .cache n8n cannot start; .n8n-files is the only folder its file
# nodes may use.
tmpfs_opts() { printf 'rw,noexec,nosuid,nodev,uid=%s,gid=%s,mode=0700,size=%s' "$run_uid" "$run_uid" "$1"; }
want_tmpfs="/home/node/.cache=$(tmpfs_opts 128m) /home/node/.n8n-files=$(tmpfs_opts 64m) "
tmpfs_set="$(docker inspect "$name" --format '{{range $p, $o := .HostConfig.Tmpfs}}{{$p}}={{$o}} {{end}}')"
[ "$tmpfs_set" = "$want_tmpfs" ] || unsafe "its in-memory folders are not the ones in compose.yml ($tmpfs_set)"
tmpfs_in="$(docker exec "$name" node -e 'const f=require("fs"),m=f.readFileSync("/proc/self/mounts","utf8").split(/\n/).map(l=>l.split(" "));process.stdout.write(["/home/node/.cache","/home/node/.n8n-files"].map(p=>{const e=m.filter(x=>x[1]===p).pop(),s=f.statSync(p);return p+"="+(e?e[2]:"none")+":"+s.uid+":"+s.gid+":"+(s.mode&0o777).toString(8)}).join(" "))' || true)"
[ "$tmpfs_in" = "/home/node/.cache=tmpfs:$run_uid:$run_uid:700 /home/node/.n8n-files=tmpfs:$run_uid:$run_uid:700" ] \
  || unsafe "its in-memory folders are not tmpfs owned by n8n's user alone with mode 0700 (${tmpfs_in:-unreadable})"
# File access and the two nodes left out, as n8n itself sees them (only these three settings are read, never the key).
files_in="$(docker exec "$name" node -e 'const e=process.env;let x;try{x=JSON.parse(e.NODES_EXCLUDE)}catch{x="unreadable"}process.stdout.write(JSON.stringify([x,e.N8N_BLOCK_FILE_ACCESS_TO_N8N_FILES,e.N8N_RESTRICT_FILE_ACCESS_TO]))' || true)"
[ "$files_in" = '[["n8n-nodes-base.executeCommand","n8n-nodes-base.localFileTrigger"],"true","/home/node/.n8n-files"]' ] \
  || unsafe "its file access settings are not the ones in compose.yml (${files_in:-unreadable})"
ids_in="$(docker exec "$name" node -e 'process.stdout.write(process.getuid()+":"+process.getgid())')"
[ "$ids_in" = "$run_uid:$run_uid" ] || unsafe "it runs as $ids_in, not n8n's own user $run_uid:$run_uid"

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
[ "$(data_volume)" = "$volume" ] || fail "its data is not on volume $volume."
docker exec "$name" node -e 'const f=require("fs");f.accessSync("/home/node/.n8n",f.constants.W_OK)' \
  || fail "it cannot write to its data volume (/home/node/.n8n)."
say "Docker socket: not mounted. Host folders: none. User: $ids_in (no account on this machine). Data volume $volume: writable."
say "In memory (tmpfs, n8n's user only): /home/node/.cache 128 MB, /home/node/.n8n-files 64 MB. Files nodes: .n8n-files only; Execute Command and Local File Trigger not loaded."
(umask 077 && mkdir -p "$state_dir" && printf '%s\n' "$volume" > "$state_dir/data-volume" \
  && printf '%s\n' "$run_uid" > "$state_dir/uid") # folder 0700, files 0600
# Installed and verified: from here on a refusal (for example to publish) leaves the working install in place.
trap - EXIT

# Is there an owner account yet? n8n's public settings (no sign-in needed) say whether its first-run setup screen,
# which creates the owner, is still waiting. Until then, whoever reaches the page first could take n8n over.
account_state() {
  local info
  info="$(curl -s --max-time 10 "http://127.0.0.1:$port/rest/settings" || true)"
  info="$(tr -d '[:space:]' <<<"$info")"
  case "$info" in
    *'"showSetupOnFirstLoad":false'*) echo ready ;;
    *'"showSetupOnFirstLoad":true'*) echo needed ;;
    *) echo unknown ;;
  esac
}
account="$(account_state)"
# Its settings answer only once the database is ready, which on a slow first start can be after /healthz: ask again.
for _ in $(seq 1 30); do
  [ "$account" = "unknown" ] || break
  sleep 2
  account="$(account_state)"
done
case "$account" in
  needed) say "Owner account: not created yet." ;;
  ready) say "Owner account: exists." ;;
  *) say "Owner account: could not tell." ;;
esac

# What a Serve setup publishes, one entry per line: each web address (host:port), each port it listens on, and each
# path with its target. Every entry there before publishing must be there after.
serve_entries() {
  grep -oE '"[^"]+:[0-9]+":\{"Handlers"|"[0-9]+":\{"(HTTPS|HTTP|TCPForward|TerminateTLS)"|"[^"]*":\{"(Proxy|Path|Text)":"[^"]*"' <<<"$1" | sort -u || true
}
funnel_on() { grep -qE '"AllowFunnel":\{[^}]*true' <<<"$1"; }

if [ "$mode" = "--serve" ]; then
  command -v tailscale >/dev/null || fail "Tailscale is not installed."
  # The owner account must exist. The owner's --owner-account-exists only stands in when the check cannot tell, never
  # when n8n itself says its setup screen is still waiting.
  [ "$account" != "needed" ] || fail "create n8n's owner account first (http://localhost:$port through your SSH session), then run --serve again. Not published."
  if [ "$account" = "unknown" ] && [ "$override" != "--owner-account-exists" ]; then
    fail "could not confirm n8n's owner account exists. If you have created it, run: install.sh --serve --owner-account-exists. Not published."
  fi
  raw_before="$(tailscale serve status --json)" || fail "could not read Tailscale Serve's setup (is Tailscale running?). Not published."
  before="$(tr -d '[:space:]' <<<"$raw_before")"
  ours="\"Proxy\":\"http://127.0.0.1:$port\""
  on_port="$(grep -oE ":$serve_port\":\{\"Handlers\":\{[^}]*\}" <<<"$before" || true)"
  # Funnel would make it public: never publish while Funnel is on anywhere on this machine, and withdraw n8n's address
  # if it is already there.
  if funnel_on "$before"; then
    if [[ $on_port == *"$ours"* ]]; then
      tailscale serve --https=$serve_port off || fail "Tailscale Funnel is on and n8n's address could not be withdrawn. Withdraw it now: sudo tailscale serve --https=$serve_port off"
    fi
    fail "Tailscale Funnel is on for this machine, so n8n is not published. Switch Funnel off first."
  fi
  # Port 5443 must be free, or already n8n's. Anything else on it is never overwritten.
  if grep -qE "(:$serve_port\"|\"$serve_port\":)" <<<"$before"; then # a web address or a raw TCP forward
    if [[ $on_port == *"$ours"* ]]; then
      say "Already published to your tailnet on port $serve_port; nothing changed."
      tailscale serve status
      exit 0
    fi
    fail "port $serve_port on Tailscale Serve is already used by something else; it was not changed. Check 'tailscale serve status'."
  fi
  # Keep a copy of what was published before, for recovery (README.md, "If a Serve address goes missing").
  saved_dir="${HOMELAB_N8N_SERVE_BACKUP_DIR:-/var/backups/homelab-n8n}" # changed only by the tests
  saved="$saved_dir/tailscale-serve-before-$(date -u +%Y%m%dT%H%M%SZ).json"
  (umask 077 && mkdir -p "$saved_dir" && printf '%s\n' "$raw_before" > "$saved") # folder 0700, file 0600
  say "Saved the current Tailscale Serve setup to $saved."
  tailscale serve --bg --https=$serve_port "http://127.0.0.1:$port" \
    || fail "tailscale serve did not publish n8n. Check 'tailscale serve status' against the copy saved in $saved."
  # Never leave an address published that could not be checked (for Funnel, or a lost address).
  after="$(tailscale serve status --json)" || {
    tailscale serve --https=$serve_port off || fail "could not read Tailscale Serve's setup back after publishing, nor withdraw n8n's address. Withdraw it now: sudo tailscale serve --https=$serve_port off"
    fail "could not read Tailscale Serve's setup back after publishing, so n8n's address was withdrawn. Check 'tailscale serve status'."
  }
  after="$(tr -d '[:space:]' <<<"$after")"
  if funnel_on "$after"; then
    tailscale serve --https=$serve_port off || fail "Tailscale Funnel is on and n8n's address could not be withdrawn. Withdraw it now: sudo tailscale serve --https=$serve_port off"
    fail "Tailscale Funnel is on for this machine, so n8n was not published. Switch Funnel off first."
  fi
  # Everything published before (Mission Control's, Kuma's and Jellyfin's addresses) must still be there, unchanged.
  while IFS= read -r entry; do
    [ -n "$entry" ] || continue
    [[ $after == *"$entry"* ]] || fail "an existing Tailscale Serve entry ($entry) is missing after publishing n8n. The setup before is saved in $saved; see README.md, \"If a Serve address goes missing\"."
  done <<<"$(serve_entries "$before")"
  [[ $after == *":$serve_port\":{\"Handlers\":{\"/\":{$ours"* ]] || fail "n8n's address on port $serve_port is not in Tailscale Serve after publishing; check 'tailscale serve status'."
  say "Published to your tailnet only (existing addresses kept):"
  tailscale serve status
  say "Limit who can reach port $serve_port with your tailnet access rules (grants) to your own devices."
fi

say ""
if [ "$account" != "ready" ]; then
  if [ "$account" = "needed" ]; then say "Done. Next: open http://localhost:$port through your SSH session and create n8n's owner account now."
  else say "Done, but n8n did not say whether its owner account exists. If you have not created it, open http://localhost:$port"
    say "through your SSH session and create n8n's owner account now."; fi
  say "Then back up the key file (README.md) and run with --serve to reach it from your other devices."
else
  say "Done. If you have not yet: back up the key file (README.md) and add the Uptime Kuma monitor."
fi
