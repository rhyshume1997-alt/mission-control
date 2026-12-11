#!/usr/bin/env bash
# Installs Jellyfin on the Lenovo from compose.yml beside this script, then proves it is up, pinned and private.
# Run it yourself from the repository folder, connected with:  ssh -L 8096:127.0.0.1:8096 <lenovo>
#
#   sudo JELLYFIN_MEDIA_DIR=/srv/media deploy/homelab/jellyfin/install.sh
#                      install (or re-check) and verify; nothing is published. The media folder is mounted read-only and
#                      remembered, so later runs need no JELLYFIN_MEDIA_DIR unless you want to change it.
#   then open http://localhost:8096 on the desktop (through that SSH session) and finish the setup wizard, which
#   creates your admin account
#   sudo deploy/homelab/jellyfin/install.sh --serve   publish to your tailnet only, at https://<lenovo>:8920,
#                                                     refused until the setup wizard is finished
#   sudo deploy/homelab/jellyfin/install.sh --stop    stop it; the container, its settings and its cache are kept
#
# Settings volume: jellyfin_jellyfin-config, or the one recorded in /etc/homelab-jellyfin/config-volume. After a restore
# (README.md, "Restore"), run once with JELLYFIN_CONFIG_VOLUME=<restored volume> to move onto it; the old one is kept.
#
# Intel GPU: if /dev/dri/renderD128 exists, compose.intel-gpu.yml passes that one device in (never privileged) and adds
# the group that owns it. If it does not, Jellyfin runs with software transcoding; this is reported, not required.
#
# Safe to run again. It never opens a router port, uses Funnel, touches DNS or the firewall, mounts the Docker socket,
# resets Tailscale Serve, writes to the media folder, or touches any container, network or volume it did not create.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
name=jellyfin-jellyfin-1
network=jellyfin_jellyfin
default_volume=jellyfin_jellyfin-config
port=8096
serve_port=8920 # Mission Control has Serve's default HTTPS port (443), Uptime Kuma 3443
say() { printf '%s\n' "$*"; }
fail() { printf 'STOPPED: %s\n' "$*" >&2; exit 1; }

[ "$#" -le 2 ] || fail "too many options: $* (use --serve, --serve --admin-account-exists, or --stop)"
mode="${1:-}"
override="${2:-}"
case "$mode" in ""|--serve|--stop) ;; *) fail "unknown option: $mode (use --serve or --stop)" ;; esac
case "$override" in ""|--admin-account-exists) ;; *) fail "unknown option: $override" ;; esac
[ -z "$override" ] || [ "$mode" = "--serve" ] || fail "--admin-account-exists only goes with --serve."
[ "$(id -u)" -eq 0 ] || fail "run it with sudo (Docker needs it on this machine)."
for tool in docker ss curl stat; do command -v "$tool" >/dev/null || fail "$tool is not installed."; done
docker compose version >/dev/null 2>&1 || fail "the Docker Compose plugin is not installed."

valid_volume() { [[ $1 =~ ^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$ ]]; }
# Does Jellyfin's container exist? If Docker cannot answer, stop: guessing "no" would treat an existing install as new.
ids="$(docker ps -a -q --no-trunc --filter "name=^${name}\$")" || fail "Docker did not answer (docker ps failed); nothing was changed."
existed=0
[ -z "$ids" ] || existed=1
# Identity: a container or network that merely carries our NAME is not ours. It is acted on only if Docker Compose made it for
# THIS compose.yml (project and service labels), and then only by the immutable ID it had when this run began.
old_id=""
if [ "$existed" -eq 1 ]; then
  [ "$(wc -l <<<"$ids")" -eq 1 ] || fail "more than one container is named $name; nothing was changed."
  old_id="$(docker inspect "$name" --format '{{.Id}}')" || fail "Docker could not describe $name; nothing was changed."
  labels="$(docker inspect "$old_id" --format '{{index .Config.Labels "com.docker.compose.project"}}/{{index .Config.Labels "com.docker.compose.service"}}')" \
    || fail "Docker could not describe $name; nothing was changed."
  [ "$labels" = "jellyfin/jellyfin" ] || fail "a container named $name exists but was not made from this compose.yml (Compose labels: $labels); it was not touched and nothing was changed."
fi
net_old_id="$(docker network ls -q --no-trunc --filter "name=^${network}\$")" || fail "Docker did not answer (docker network ls failed); nothing was changed."
if [ -n "$net_old_id" ]; then
  net_project="$(docker network inspect "$net_old_id" --format '{{index .Labels "com.docker.compose.project"}}')" || fail "Docker could not describe network $network; nothing was changed."
  [ "$net_project" = jellyfin ] || fail "a network named $network exists but is not this install's (Compose project: $net_project); it was not touched and nothing was changed."
fi
config_volume() { docker inspect "$old_id" --format '{{range .Mounts}}{{if eq .Destination "/config"}}{{.Name}}{{end}}{{end}}'; }
media_mount() { docker inspect "$old_id" --format '{{range .Mounts}}{{if eq .Destination "/media"}}{{.Source}}|{{.RW}}{{end}}{{end}}'; }
in_use=""
[ "$existed" -eq 0 ] || in_use="$(config_volume)"

# --stop needs nothing but the container: no record, media folder or GPU can stand in its way.
if [ "$mode" = "--stop" ]; then
  if [ "$existed" -eq 0 ]; then say "Jellyfin is not installed here; nothing to stop."; exit 0; fi
  docker stop "$old_id" >/dev/null || fail "docker stop failed for Jellyfin's container; check: sudo docker ps -a"
  say "Jellyfin stopped. The container, its settings volume (${in_use:-unknown}) and its cache are kept; nothing was deleted."
  [ -z "$in_use" ] || say "To back it up now: sudo MC_DATA_VOLUME=$in_use deploy/volume-backup.sh ~/jellyfin-backups"
  exit 0
fi

# Loopback-only needs Docker Engine 28 or newer. Older engines let another device on the home network reach a port
# published to 127.0.0.1, or reach the container straight through the Lenovo (fixed in Docker Engine 28.0.0).
engine="$(docker version --format '{{.Server.Version}}' 2>/dev/null || true)"
[[ $engine =~ ^([0-9]+)\. ]] || fail "could not tell Docker Engine's version ('$engine'); nothing was changed."
[ "${BASH_REMATCH[1]}" -ge 28 ] || fail "Docker Engine $engine is older than 28.0, so a port bound to 127.0.0.1 is not private from the home network (Mission Control's included). Upgrade Docker first; nothing was changed."

# The settings volume and the media folder are recorded here (root only) once an install passes its checks, so they
# survive the container being removed or pruned. Without a record, a first install uses the default volume.
state_dir="${JELLYFIN_STATE_DIR:-/etc/homelab-jellyfin}" # changed only by the tests
recorded=""
if [ -f "$state_dir/config-volume" ]; then
  recorded="$(tr -d '[:space:]' < "$state_dir/config-volume")"
  valid_volume "$recorded" || fail "$state_dir/config-volume does not hold a valid volume name; nothing was changed."
fi
if [ -n "$recorded" ] && [ -n "$in_use" ] && [ "$recorded" != "$in_use" ] && [ -z "${JELLYFIN_CONFIG_VOLUME:-}" ]; then
  fail "the container uses volume $in_use but $recorded is recorded as Jellyfin's settings. Nothing was changed; name the one to use with JELLYFIN_CONFIG_VOLUME=<volume>."
fi
current="${recorded:-${in_use:-$default_volume}}"

if [ -n "${JELLYFIN_CONFIG_VOLUME:-}" ] && [ "$JELLYFIN_CONFIG_VOLUME" != "$current" ]; then
  # Moving onto another volume (a restored copy). It must already exist, belong to nothing else, and hold Jellyfin's
  # settings and database, so a typo, a half-finished restore or another service's volume never becomes Jellyfin's.
  volume="$JELLYFIN_CONFIG_VOLUME"
  valid_volume "$volume" || fail "invalid volume name: $volume"
  docker volume inspect "$volume" >/dev/null 2>&1 || fail "volume $volume does not exist; nothing was changed."
  project="$(docker volume inspect "$volume" --format '{{index .Labels "com.docker.compose.project"}}')"
  case "$project" in ""|jellyfin|"<no value>") ;; *) fail "volume $volume belongs to $project, not Jellyfin; nothing was changed." ;; esac
  users="$(docker ps -a --filter "volume=$volume" --format '{{.Names}}' | grep -vx "$name" || true)"
  [ -z "$users" ] || fail "volume $volume is used by another container ($users); nothing was changed."
  image="$(grep -oE 'jellyfin/jellyfin:[^ ]+@sha256:[0-9a-f]{64}' "$here/compose.yml" | head -1 || true)"
  [ -n "$image" ] || fail "compose.yml names no pinned jellyfin/jellyfin image; nothing was changed."
  docker run --rm --network none --user 1000:1000 --cap-drop ALL -v "$volume":/data:ro --entrypoint sh "$image" \
    -c 'test -s /data/config/system.xml && test -s /data/data/jellyfin.db' \
    || fail "volume $volume holds no Jellyfin settings (config/system.xml and data/jellyfin.db); nothing was changed."
  say "Moving Jellyfin's settings from volume $current to $volume. $current is kept unchanged."
else
  volume="$current"
fi
export JELLYFIN_CONFIG_VOLUME="$volume" # compose.yml names the volume from this
. "$here/../../restore-guard.sh"
rg_usable "$volume" || fail "volume $volume was made by a restore that is not complete; nothing was changed."

# The media folder: given now, or remembered from the last verified install, or read from the existing container.
recorded_media=""
if [ -f "$state_dir/media-dir" ]; then IFS= read -r recorded_media < "$state_dir/media-dir" || true; fi
media="${JELLYFIN_MEDIA_DIR:-$recorded_media}"
if [ -z "$media" ] && [ "$existed" -eq 1 ]; then media_now="$(media_mount)"; media="${media_now%|*}"; fi
[ -n "$media" ] || fail "say where your media is, for example: sudo JELLYFIN_MEDIA_DIR=/srv/media $0. Nothing was changed."
[[ $media != *$'\n'* ]] || fail "the media folder path contains a line break; nothing was changed."
case "$media" in /*) ;; *) fail "the media folder must be a full path starting with / (got: $media); nothing was changed." ;; esac
[ -d "$media" ] || fail "the media folder $media does not exist; nothing was changed."
media="$(cd "$media" && pwd -P)" # follow links, so the check below sees the real folder
refuse_media() { fail "$media is not a media folder Jellyfin should see ($1); use a folder that holds only media. Nothing was changed."; }
case "$media" in /|/home|/srv|/mnt|/media|/opt|/tmp) refuse_media "too broad" ;; esac
case "$media" in */.*) refuse_media "a hidden folder, such as one holding keys or settings" ;; esac
[[ ! $media =~ ^/home/[^/]+$ ]] || refuse_media "a whole home folder, with its keys and settings"
for sys in /etc /proc /sys /dev /boot /root /run /usr /bin /sbin /lib /lib32 /lib64 /var /snap; do
  case "$media" in "$sys"|"$sys"/*) refuse_media "a system folder" ;; esac
done
# Never a folder that is, or holds, an account's home (also where /home is a link), the state folder, or Docker's
# data (which holds every container's volumes, Mission Control's included).
contains() { [ "$1" = "$2" ] || [ "${2#"$1"/}" != "$2" ]; } # is $2 the folder $1 or inside it?
docker_root="$(docker info --format '{{.DockerRootDir}}' 2>/dev/null || true)"
guarded=("$state_dir" "${docker_root:-/var/lib/docker}")
if command -v getent >/dev/null; then
  while IFS=: read -r _ _ _ _ _ home _; do guarded+=("$home"); done < <(getent passwd || true)
fi
for g in "${guarded[@]}"; do
  case "$g" in ""|/|/nonexistent|/dev/null) continue ;; esac
  real="$(readlink -f -- "$g" 2>/dev/null || printf '%s' "$g")"
  [ "$real" = "/" ] && continue
  if [ "$g" = "${docker_root:-/var/lib/docker}" ] || [ "$g" = "$state_dir" ]; then
    { contains "$media" "$real" || contains "$real" "$media"; } && refuse_media "Docker's data or this script's records ($real)"
  else
    contains "$media" "$real" && refuse_media "it is or holds the home folder $real"
  fi
done
if [ -n "$recorded_media" ] && [ "$recorded_media" != "$media" ]; then
  say "Changing the media folder from $recorded_media to $media (read-only either way)."
fi
export JELLYFIN_MEDIA_DIR="$media"

# Intel GPU: a read-only look at the render device. Present: passed in with its owning group. Absent: reported only.
dri_dir="${JELLYFIN_DRI_DIR:-/dev/dri}" # changed only by the tests
render="$dri_dir/renderD128"
compose=(docker compose -f "$here/compose.yml")
gpu=none
if [ -e "$render" ]; then
  info="$(stat -L -c '%F|%g' "$render" 2>/dev/null || true)"
  gid="${info##*|}"
  if [ "${info%%|*}" != "character special file" ]; then
    gpu_note="$render exists but is not a device"
  elif [[ ! $gid =~ ^[0-9]+$ ]] || [ "$gid" = "0" ]; then
    gpu_note="$render is owned by group ${gid:-?}, not a render group, so it was not passed in"
  else
    gpu=intel
    export JELLYFIN_RENDER_GID="$gid"
    compose+=(-f "$here/compose.intel-gpu.yml")
    gpu_note="$render found (group $gid); passed in as a device, not privileged"
  fi
else
  gpu_note="no $render on this machine"
fi
say "Intel GPU: $gpu_note."

listening="$(ss -ltnH "sport = :$port")"
if [ "$existed" -eq 0 ] && [ -n "$listening" ]; then
  fail "something else already listens on port $port; nothing was changed."
fi

# If anything below fails on a first install, remove only what this run created (the container and its network).
# The settings and cache volumes are always kept. A container that already existed is left as it was, unless it is
# exposed beyond loopback or unsafe (see exposed and unsafe below). Every outcome is checked, not assumed.
cleanup() {
  status=$?
  if [ "$status" -ne 0 ] && [ "$existed" -eq 0 ]; then
    "${compose[@]}" down >/dev/null 2>&1 || true
    left="$(docker ps -a -q --no-trunc --filter "name=^${name}\$" 2>/dev/null || echo unknown)"
    if [ -z "$left" ]; then
      say "Removed Jellyfin's container and network; the settings and cache volumes are kept."
    else
      # Stop it only if it really is the container this run made (Compose labels), never merely one with the name.
      if [ "$left" != unknown ] && [ "$(wc -l <<<"$left")" -eq 1 ] \
        && [ "$(docker inspect "$left" --format '{{index .Config.Labels "com.docker.compose.project"}}/{{index .Config.Labels "com.docker.compose.service"}}' 2>/dev/null)" = "jellyfin/jellyfin" ]; then
        docker stop "$left" >/dev/null 2>&1 || true
      else
        say "WARNING: a container named $name is there but does not carry this compose file's labels, so it was not touched."
      fi
      running="$(docker ps -q --filter "name=^${name}\$" 2>/dev/null || echo unknown)"
      if [ -z "$running" ]; then
        say "Could not remove Jellyfin's container, so it was stopped instead; the volumes are kept. See: sudo docker ps -a"
      else
        say "WARNING: could not stop Jellyfin's container. Stop it now by hand: sudo docker stop $name"
      fi
    fi
  fi
  exit "$status"
}
trap cleanup EXIT

say "Starting Jellyfin from the pinned image (pulled only if missing)..."
"${compose[@]}" up -d

say "Waiting for it to answer on 127.0.0.1:$port/health (up to 3 minutes; the first start builds its database)..."
code=000
for _ in $(seq 1 90); do
  code="$(curl -s --max-time 10 -o /dev/null -w '%{http_code}' "http://127.0.0.1:$port/health" || true)"
  [ "$code" = "200" ] && break
  sleep 2
done
if [ "$code" = "200" ]; then say "Answering: HTTP 200."
else "${compose[@]}" logs --tail 40; fail "it did not answer (last HTTP status $code); the logs are above."; fi

# Private: Docker may publish only 127.0.0.1:8096, every listener on the port (IPv4 and IPv6) must be loopback, and it
# must be on its own network alone. If not, it is taken down even if it existed before: it must never stay exposed.
exposed() { existed=0; fail "$1; taking Jellyfin down so nothing stays exposed (the volumes are kept)."; }
# The same for privileges and mounts: a re-run may just have recreated the container from a changed file, and it must
# never be left running privileged, as root, with the Docker socket or with writable media (restart: unless-stopped).
unsafe() { existed=0; fail "$1; taking Jellyfin down so it does not keep running like that (the volumes are kept)."; }
bindings="$(docker inspect "$name" --format '{{range $p, $b := .NetworkSettings.Ports}}{{range $b}}{{$p}}={{.HostIp}}:{{.HostPort}} {{end}}{{end}}')"
[ -n "$bindings" ] || exposed "Docker reports no port binding for it"
for b in $bindings; do
  [ "$b" = "$port/tcp=127.0.0.1:$port" ] || exposed "Docker publishes it beyond loopback ($b)"
done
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
[ "$members" = "$name" ] || exposed "network $network is shared with other containers ($members); it must be Jellyfin's alone"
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
expected_devices=""
[ "$gpu" != "intel" ] || expected_devices="/dev/dri/renderD128:/dev/dri/renderD128 "
[ "$devices" = "$expected_devices" ] || unsafe "it has devices '${devices}', expected '${expected_devices:-none}'"
say "Private: Docker publishes 127.0.0.1:$port only, IPv4 and IPv6 listeners checked; own network $network, shared with nothing."
say "Least privilege: not privileged, every capability dropped, none added, no-new-privileges, devices: ${devices:-none}."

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

# Mounts: exactly its settings, its cache and the media folder. Nothing else, so no Docker socket under any path.
mount_set="$(docker inspect "$name" --format '{{range .Mounts}}{{.Type}}:{{.Destination}} {{end}}' | tr ' ' '\n' | sed '/^$/d' | sort | tr '\n' ' ')"
[ "$mount_set" = "bind:/media volume:/cache volume:/config " ] \
  || unsafe "it has mounts other than its settings, cache and media ($mount_set); nothing else may be mounted"
mounts="$(docker inspect "$name" --format '{{range .Mounts}}{{.Source}} {{end}}')"
[[ $mounts != *docker.sock* ]] || unsafe "the Docker socket is mounted; it must not be"
uid="$(docker exec "$name" id -u)"
[ "$uid" != "0" ] || unsafe "it runs as root; compose.yml sets user 1000:1000"
[ "$(config_volume)" = "$volume" ] || fail "its settings are not on volume $volume."
docker exec "$name" sh -c 'test -w /config && test -w /cache' || fail "it cannot write to its settings (/config) or cache (/cache)."
say "Docker socket: not mounted. User: $uid (not root). Settings volume $volume and cache: writable."
media_now="$(media_mount)"
[ "${media_now%|*}" = "$media" ] || unsafe "the media folder mounted is '${media_now%|*}', expected $media"
[ "${media_now##*|}" = "false" ] || unsafe "the media folder is mounted writable; it must be read-only"
docker exec "$name" sh -c 'test ! -w /media' || unsafe "Jellyfin can write to the media folder; it must be read-only"
docker exec "$name" sh -c 'test -r /media && test -x /media' \
  || fail "Jellyfin's user (1000) cannot read $media. Make it readable (for example chmod o+rx on the folder), then run again."
say "Media: $media, mounted read-only and readable by Jellyfin's user."

if [ "$gpu" = "intel" ]; then
  if docker exec "$name" sh -c 'test -r /dev/dri/renderD128 && test -w /dev/dri/renderD128'; then
    profiles="$(docker exec "$name" /usr/lib/jellyfin-ffmpeg/vainfo --display drm --device /dev/dri/renderD128 2>/dev/null | grep -c 'VAProfile' || true)"
    if [ "${profiles:-0}" -gt 0 ] 2>/dev/null; then
      say "Intel GPU: usable by Jellyfin's user; VA-API lists $profiles profiles. Turn it on in Dashboard > Playback > Transcoding."
    else
      say "Intel GPU: usable by Jellyfin's user, but VA-API listed no profiles; see README.md, \"Measurements\"."
    fi
  else
    say "Intel GPU: passed in, but Jellyfin's user cannot open it; transcoding will be in software (README.md, \"Known limits\")."
  fi
else
  say "Intel GPU: not in use; Jellyfin will transcode in software."
fi
(umask 077 && mkdir -p "$state_dir" && printf '%s\n' "$volume" > "$state_dir/config-volume" \
  && printf '%s\n' "$media" > "$state_dir/media-dir") # folder 0700, files 0600
# Installed and verified: from here on a refusal (for example to publish) leaves the working install in place.
trap - EXIT

# Is there an admin account yet? Jellyfin's public system information says whether the setup wizard (which creates it)
# has been finished. Until then, whoever reaches the page first could take it over.
account_state() {
  local info
  info="$(curl -s --max-time 10 "http://127.0.0.1:$port/System/Info/Public" || true)"
  info="$(tr -d '[:space:]' <<<"$info")"
  case "$info" in
    *'"StartupWizardCompleted":true'*) echo ready ;;
    *'"StartupWizardCompleted":false'*) echo needed ;;
    *) echo unknown ;;
  esac
}
account="$(account_state)"
case "$account" in
  needed) say "Admin account: the setup wizard is not finished yet." ;;
  ready) say "Admin account: the setup wizard is finished." ;;
  *) say "Admin account: could not tell." ;;
esac

# What a Serve setup publishes, one entry per line: each web address (host:port), each port it listens on, and each
# path with its target. Every entry there before publishing must be there after.
serve_entries() {
  grep -oE '"[^"]+:[0-9]+":\{"Handlers"|"[0-9]+":\{"(HTTPS|HTTP|TCPForward|TerminateTLS)"|"[^"]*":\{"(Proxy|Path|Text)":"[^"]*"' <<<"$1" | sort -u || true
}
funnel_on() { grep -qE '"AllowFunnel":\{[^}]*true' <<<"$1"; }

if [ "$mode" = "--serve" ]; then
  command -v tailscale >/dev/null || fail "Tailscale is not installed."
  # The wizard must be finished. The owner's --admin-account-exists only stands in when the check cannot tell, never
  # when Jellyfin itself says the wizard is still open.
  [ "$account" != "needed" ] || fail "finish the setup wizard first (http://localhost:$port through your SSH session), then run --serve again. Not published."
  if [ "$account" = "unknown" ] && [ "$override" != "--admin-account-exists" ]; then
    fail "could not confirm the setup wizard is finished. If you have created your admin account, run: install.sh --serve --admin-account-exists. Not published."
  fi
  raw_before="$(tailscale serve status --json)" || fail "could not read Tailscale Serve's setup (is Tailscale running?). Not published."
  before="$(tr -d '[:space:]' <<<"$raw_before")"
  ours="\"Proxy\":\"http://127.0.0.1:$port\""
  on_port="$(grep -oE ":$serve_port\":\{\"Handlers\":\{[^}]*\}" <<<"$before" || true)"
  # Funnel would make it public: never publish while Funnel is on anywhere on this machine, and withdraw Jellyfin's
  # address if it is already there.
  if funnel_on "$before"; then
    if [[ $on_port == *"$ours"* ]]; then tailscale serve --https=$serve_port off; fi
    fail "Tailscale Funnel is on for this machine, so Jellyfin is not published. Switch Funnel off first."
  fi
  # Port 8920 must be free, or already Jellyfin's. Anything else on it is never overwritten.
  if grep -qE "(:$serve_port\"|\"$serve_port\":)" <<<"$before"; then # a web address or a raw TCP forward
    if [[ $on_port == *"$ours"* ]]; then
      say "Already published to your tailnet on port $serve_port; nothing changed."
      tailscale serve status
      exit 0
    fi
    fail "port $serve_port on Tailscale Serve is already used by something else; it was not changed. Check 'tailscale serve status'."
  fi
  # Keep a copy of what was published before, for recovery (README.md, "If a Serve address goes missing").
  saved_dir="${JELLYFIN_SERVE_BACKUP_DIR:-/var/backups/homelab-jellyfin}" # changed only by the tests
  saved="$saved_dir/tailscale-serve-before-$(date -u +%Y%m%dT%H%M%SZ).json"
  (umask 077 && mkdir -p "$saved_dir" && printf '%s\n' "$raw_before" > "$saved") # folder 0700, file 0600
  say "Saved the current Tailscale Serve setup to $saved."
  tailscale serve --bg --https=$serve_port "http://127.0.0.1:$port" \
    || fail "tailscale serve did not publish Jellyfin. Check 'tailscale serve status' against the copy saved in $saved."
  # Never leave an address published that could not be checked (for Funnel, or a lost address).
  after="$(tailscale serve status --json)" || {
    tailscale serve --https=$serve_port off || true
    fail "could not read Tailscale Serve's setup back after publishing, so Jellyfin's address was withdrawn. Check 'tailscale serve status'."
  }
  after="$(tr -d '[:space:]' <<<"$after")"
  if funnel_on "$after"; then
    tailscale serve --https=$serve_port off
    fail "Tailscale Funnel is on for this machine, so Jellyfin was not published. Switch Funnel off first."
  fi
  # Everything published before (Mission Control's and Kuma's addresses) must still be there, unchanged.
  while IFS= read -r entry; do
    [ -n "$entry" ] || continue
    [[ $after == *"$entry"* ]] || fail "an existing Tailscale Serve entry ($entry) is missing after publishing Jellyfin. The setup before is saved in $saved; see README.md, \"If a Serve address goes missing\"."
  done <<<"$(serve_entries "$before")"
  [[ $after == *":$serve_port\":{\"Handlers\":{\"/\":{$ours"* ]] || fail "Jellyfin's address on port $serve_port is not in Tailscale Serve after publishing; check 'tailscale serve status'."
  say "Published to your tailnet only (existing addresses kept):"
  tailscale serve status
  say "Limit who can reach port $serve_port with your tailnet access rules (grants) to your own devices."
fi

say ""
if [ "$account" = "needed" ]; then
  say "Done. Next: open http://localhost:$port through your SSH session and finish the setup wizard; add the library"
  say "from /media. Then run with --serve to reach it from your other devices."
else
  say "Done. Take the measurements listed in README.md if you have not yet."
fi
