# Shared by the Umami, SearXNG and Stirling PDF installers (sourced, never run on its own).
#
# Every rule the AdGuard review found wanting is here once, so the three installers cannot differ:
#  - Only resources carrying this installer's ownership label (homelab.installer=<service>) are ever stopped or removed,
#    and a failed run removes only the container and network IDs this run created. No project-wide "compose down", and
#    no command here ever removes a volume. Runs are serialised with flock.
#  - Tailscale Serve is read as JSON. An occupied port is refused with nothing changed; after publishing, the whole
#    Serve setup must equal "what was there plus our one entry"; a bad result withdraws only our own entry, and only
#    after reading the setup again and finding that entry unchanged. Funnel anywhere on the machine means no publishing.
#  - Every probe checks its exit status: a failed inspection is a stop, never "nothing there".
#  - The pass/fail rules for a container live in inspect-check.py and are read from `docker inspect`'s JSON.
#
# The installer that sources this sets: SVC, HOST_PORT, SERVE_PORT, HEALTH_PATH, HEALTH_MATCH, WAIT_SECONDS, IMAGES (array
# of pinned references from compose.yml), CONTAINERS (array of "service|user|ports|mounts|readonly|networks|capadd|forbidenv"),
# NETWORKS (array of "name|internal|members"), COMPOSE_PROJECT_NETWORK_NOTE, and the functions svc_prepare,
# svc_before_start, svc_after_health, svc_serve_gate, svc_done_message.
set -euo pipefail
lib_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
say() { printf '%s\n' "$*"; }
fail() { printf 'STOPPED: %s\n' "$*" >&2; exit 1; }

# A root-only path must be exactly that: owned by root with the given mode, and not a link. Read from the real file.
private() {
  local got
  [ ! -L "$1" ] || fail "$1 is a link; it must be a plain root-only file or folder. Nothing was changed."
  got="$(stat -c '%a %u %g' "$1" 2>/dev/null || true)"
  [ "$got" = "$2 0 0" ] || fail "$1 must be owned by root with mode $2 (it is: ${got:-unreadable}). Fix it with: sudo chown root:root $1 && sudo chmod $2 $1 (and consider anything secret in it exposed). Nothing was changed."
}
# A secret file handed to the service's own user: that user alone may read it (0400).
secret_file_ok() { # path uid
  local got
  [ ! -L "$1" ] || fail "$1 is a link; it must be a plain file. Nothing was changed."
  got="$(stat -c '%a %u %g' "$1" 2>/dev/null || true)"
  [ "$got" = "400 $2 $2" ] || fail "$1 must be owned by $2:$2 with mode 400 (it is: ${got:-unreadable}). Nothing was changed."
}
gen_hex32() { # 256 bits from the kernel's random source, as 64 hex characters, built by shell built-ins and od only
  local k
  k="$(od -An -tx1 -N32 /dev/urandom | tr -d ' \n')"
  [[ $k =~ ^[0-9a-f]{64}$ ]] || fail "could not generate a secret; nothing was changed."
  printf '%s' "$k"
}
# Writes the content of the shell variable named $4 to $1 with owner $2:$2 and mode $3 through a temporary file in the
# same folder. printf is a built-in, so the content never appears in a process list.
write_file_owned() { # path uid mode varname
  local tmp="$1.new"
  (umask 077; printf '%s\n' "${!4}" > "$tmp") || { rm -f "$tmp"; fail "could not write $1; nothing else was changed."; }
  chmod "$3" "$tmp" && chown "$2:$2" "$tmp" && mv -f "$tmp" "$1" || { rm -f "$tmp"; fail "could not finish writing $1; nothing else was changed."; }
}
uid_is_free() { # no account and no group on this machine has the id
  local taken
  taken="$(getent passwd "$1" || true)"
  [ -z "$taken" ] || fail "user id $1 is the account '${taken%%:*}' on this machine, so that account could read this service's secrets and data through /proc. Choose another id (see the README). Nothing was changed."
  taken="$(getent group "$1" || true)"
  [ -z "$taken" ] || fail "group id $1 is the group '${taken%%:*}' on this machine. Choose another id (see the README). Nothing was changed."
}
valid_uid() { [[ $1 =~ ^[1-9][0-9]{4}$ ]] && [ "$1" -le 59999 ]; }

# ---- Docker: ownership by label, IDs recorded in this run ------------------------------------------------------
label_filter() { printf 'label=homelab.installer=%s' "$SVC"; }
owned_containers() { local out; out="$(docker ps -a -q --filter "$(label_filter)")" || return 1; sort <<<"$out"; }
owned_networks() { local out; out="$(docker network ls -q --filter "$(label_filter)")" || return 1; sort <<<"$out"; }
running_owned() { local out; out="$(docker ps -q --filter "$(label_filter)")" || return 1; sort <<<"$out"; }
has_label() { # id kind(container|network): the installer's label is really on it
  local got
  if [ "$2" = network ]; then got="$(docker network inspect "$1" --format '{{index .Labels "homelab.installer"}}')" || return 1
  else got="$(docker inspect "$1" --format '{{index .Config.Labels "homelab.installer"}}')" || return 1; fi
  [ "$got" = "$SVC" ]
}
before_c=""; before_n=""; unsafe=0; existed=0
only_new() { comm -13 <(printf '%s\n' "$1") <(printf '%s\n' "$2"); } # lines in $2 not in $1

# Failure on an install run: remove only the containers and networks this run created, each re-checked for the label.
# Pre-existing ones are left alone, unless one was found unsafe or exposed: then it is stopped (never removed).
# Volumes, key files and everything else are never touched.
rollback() {
  local now_c now_n id left
  if now_c="$(owned_containers)"; then
    for id in $(only_new "$before_c" "$now_c"); do
      if has_label "$id" container; then docker rm -f "$id" >/dev/null 2>&1 || say "Could not remove the container this run created ($id). Remove it by hand: sudo docker rm -f $id"
      else say "Left $id alone: it does not carry this installer's label."; fi
    done
  else say "Could not list this installer's containers to clean up; nothing was removed. Check: sudo docker ps -a --filter label=homelab.installer=$SVC"; fi
  if now_n="$(owned_networks)"; then
    for id in $(only_new "$before_n" "$now_n"); do
      if has_label "$id" network; then docker network rm "$id" >/dev/null 2>&1 || say "Could not remove the network this run created ($id). Remove it by hand: sudo docker network rm $id"; fi
    done
  fi
  if [ "$unsafe" -eq 1 ]; then
    if now_c="$(running_owned)"; then
      for id in $now_c; do
        if has_label "$id" container; then
          docker stop "$id" >/dev/null 2>&1 || true
          left="$(docker ps -q --filter "id=$id" 2>/dev/null || echo unknown)"
          if [ -z "$left" ]; then say "Stopped $id because it was not safe to leave running; it and its data are kept."
          else say "WARNING: could not stop $id. Stop it now by hand: sudo docker stop $id"; fi
        fi
      done
    else say "WARNING: could not list the running containers. Stop them by hand: sudo docker ps --filter label=homelab.installer=$SVC"; fi
  fi
  say "Data volumes were not touched."
}
on_exit() {
  local status=$?
  trap - EXIT
  rm -rf "${work:-}"
  if [ "$status" -ne 0 ]; then rollback; fi
  exit "$status"
}
exposed() { unsafe=1; fail "$1; stopping it so nothing stays exposed (its data volume and secrets are kept)."; }
unsafe_stop() { unsafe=1; fail "$1; stopping it so it does not keep running like that (its data volume and secrets are kept)."; }

stop_owned() {
  local ids id left
  ids="$(running_owned)" || fail "Docker did not answer (docker ps failed); nothing was changed."
  if [ -z "$ids" ]; then say "$SVC is not running here; nothing to stop."; return 0; fi
  for id in $ids; do
    has_label "$id" container || fail "could not confirm $id carries this installer's label; it was not stopped."
    docker stop "$id" >/dev/null || fail "could not stop $id. Stop it by hand: sudo docker stop $id"
    left="$(docker ps -q --filter "id=$id")" || fail "could not confirm $id stopped."
    [ -z "$left" ] || fail "$id is still running after docker stop. Stop it by hand: sudo docker stop $id"
  done
  say "$SVC stopped. Its containers, networks, data volumes and secrets are kept; nothing was deleted."
}

# ---- Checks on what is running ---------------------------------------------------------------------------------
verify_containers() {
  local spec service user ports mounts ro nets capadd forbid id file out
  for spec in "${CONTAINERS[@]}"; do
    IFS='|' read -r service user ports mounts ro nets capadd forbid <<<"$spec"
    id="$(docker ps -a -q --filter "$(label_filter)" --filter "label=com.docker.compose.service=$service")" || fail "Docker did not answer when looking for $service."
    [ -n "$id" ] && [ "$(wc -l <<<"$id")" -eq 1 ] || unsafe_stop "expected exactly one container for $service, found: ${id:-none}"
    file="$work/inspect-$service.json"
    docker inspect --type container "$id" > "$file" || fail "docker inspect failed for $service."
    if ! out="$(python3 "$lib_dir/inspect-check.py" container "$file" --label "$SVC" --user "$user" --ports "$ports" --mounts "$mounts" \
        --readonly "$ro" --networks "$nets" --restart unless-stopped --cap-add "$capadd" --bind-prefix "$state_dir" --forbid-env "$forbid")"; then
      case "$out" in EXPOSED:*) exposed "$service: ${out#EXPOSED: }" ;; *) unsafe_stop "$service: ${out#UNSAFE: }" ;; esac
    fi
    rm -f "$file"
  done
  local nspec nname internal members nid
  for nspec in "${NETWORKS[@]}"; do
    IFS='|' read -r nname internal members <<<"$nspec"
    docker network inspect "$nname" > "$work/net.json" || fail "docker network inspect failed for $nname."
    if ! out="$(python3 "$lib_dir/inspect-check.py" network "$work/net.json" --internal "$internal" --members "$members")"; then
      exposed "network $nname: ${out#*: }"
    fi
    rm -f "$work/net.json"
  done
}
verify_images() {
  local img ref digest id cid
  for ref in "${IMAGES[@]}"; do
    digest="${ref##*@}"
    # The container that runs this image reports its image ID; the ID's repo digests must include the pinned digest.
    for cid in $(owned_containers); do
      docker inspect "$cid" --format '{{.Config.Image}} {{.Image}}' > "$work/img.txt" || fail "docker inspect failed."
      read -r img id < "$work/img.txt"
      [ "$img" = "$ref" ] || continue
      docker image inspect "$id" > "$work/imginfo.json" || fail "docker image inspect failed."
      python3 "$lib_dir/inspect-check.py" image "$work/imginfo.json" --digest "$digest" >/dev/null || unsafe_stop "a running container's image is not the pinned digest ${digest:0:19}"
      say "Image: ${ref%%@*} at the pinned digest ${digest:0:19}..."
    done
  done
  rm -f "$work/img.txt" "$work/imginfo.json"
}
check_listeners() {
  local out
  out="$(ss -ltnH "sport = :$HOST_PORT")" || fail "could not inspect listeners (ss failed); nothing is assumed."
  if [ -n "$out" ]; then
    out="$(awk '{print $4}' <<<"$out")"
    say "Listening on: $(tr '\n' ' ' <<<"$out")"
    if grep -vqE "^(127\.0\.0\.1|\[::1\]):$HOST_PORT\$" <<<"$out"; then exposed "it listened beyond loopback"; fi
  else
    say "Listening on: no proxy process (Docker's userland proxy is off); Docker's binding is 127.0.0.1:$HOST_PORT only."
  fi
}
wait_healthy() {
  local code=000 n body="$work/health.body"
  say "Waiting for it to answer on 127.0.0.1:$HOST_PORT$HEALTH_PATH (up to $WAIT_SECONDS seconds)..."
  for _ in $(seq 1 $((WAIT_SECONDS / 2))); do
    code="$(curl -s --max-time 10 -o "$body" -w '%{http_code}' "http://127.0.0.1:$HOST_PORT$HEALTH_PATH" || true)"
    if [ "$code" = "200" ] && { [ -z "${HEALTH_MATCH:-}" ] || grep -qE "$HEALTH_MATCH" "$body"; }; then say "Answering: HTTP 200."; return 0; fi
    sleep 2
  done
  "${compose[@]}" logs --tail 40 || true
  fail "it did not answer as expected (last HTTP status $code); the logs are above."
}

# ---- Tailscale Serve ---------------------------------------------------------------------------------------------
serve_flow() {
  command -v tailscale >/dev/null || fail "Tailscale is not installed."
  local target="http://127.0.0.1:$HOST_PORT" before_f after_f saved state now rc
  saved_dir="${HOMELAB_SERVE_BACKUP_DIR:-/var/backups/homelab-$SVC}" # changed only by the tests
  (umask 077; mkdir -p "$saved_dir") || fail "could not make $saved_dir."
  before_f="$saved_dir/tailscale-serve-before-$(date -u +%Y%m%dT%H%M%SZ).json"
  (umask 077; tailscale serve status --json > "$before_f") || { rm -f "$before_f"; fail "could not read Tailscale Serve's setup (is Tailscale running?). Not published."; }
  state="$(python3 "$lib_dir/serve-check.py" state "$before_f" "$SERVE_PORT" "$target")" || fail "could not parse Tailscale Serve's setup; not published and nothing changed."
  case "$state" in
    funnel) fail "Tailscale Funnel is on for this machine, so $SVC is not published and nothing was changed. Switch Funnel off yourself first." ;;
    other) fail "port $SERVE_PORT on Tailscale Serve is already used by something else; it was not changed. Check 'tailscale serve status'." ;;
    ours) say "Already published to your tailnet on port $SERVE_PORT exactly as intended; nothing changed."; tailscale serve status; return 0 ;;
    free) ;;
    *) fail "unexpected answer from the Serve check ('$state'); nothing was changed." ;;
  esac
  say "Saved the current Tailscale Serve setup to $before_f (root only)."
  tailscale serve --bg --https="$SERVE_PORT" "$target" \
    || fail "tailscale serve did not publish $SVC. Compare 'tailscale serve status' with the copy in $before_f."
  after_f="$saved_dir/.after.$$.json"
  if ! (umask 077; tailscale serve status --json > "$after_f"); then
    withdraw_own "$target" "could not read Serve's setup back after publishing"
  fi
  rc=0; now="$(python3 "$lib_dir/serve-check.py" verify "$before_f" "$after_f" "$SERVE_PORT" "$target")" || rc=$?
  rm -f "$after_f"
  if [ "$rc" -ne 0 ]; then withdraw_own "$target" "${now:-the check failed}"; fi
  say "Published to your tailnet only (everything that was there is unchanged):"
  tailscale serve status
  say "Limit who can reach port $SERVE_PORT with your tailnet access rules (grants) to your own devices."
}
# Withdraws only the entry this run created: Serve's setup is read again, and the port is turned off only if it still
# carries exactly the one handler this installer published. Anything else is left for the owner.
withdraw_own() { # target reason
  local chk="$saved_dir/.recheck.$$.json"
  if (umask 077; tailscale serve status --json > "$chk") && python3 "$lib_dir/serve-check.py" ours "$chk" "$SERVE_PORT" "$1"; then
    rm -f "$chk"
    tailscale serve --https="$SERVE_PORT" off || fail "$2, and $SVC's address on port $SERVE_PORT could not be withdrawn. Withdraw it now: sudo tailscale serve --https=$SERVE_PORT off"
    fail "$2, so $SVC's address on port $SERVE_PORT was withdrawn (only that entry). Check 'tailscale serve status'."
  fi
  rm -f "$chk"
  fail "$2, and port $SERVE_PORT no longer holds exactly the entry this installer made, so nothing was withdrawn. Check 'tailscale serve status' against the copy in $saved_dir."
}

# ---- The common run ----------------------------------------------------------------------------------------------
homelab_main() {
  local mode="" extra="" arg
  for arg in "$@"; do
    case "$arg" in
      --serve|--stop) [ -z "$mode" ] || fail "use only one of --serve or --stop."; mode="$arg" ;;
      *) case " ${EXTRA_FLAGS:-} " in *" $arg "*) [ -z "$extra" ] || fail "too many options."; extra="$arg" ;; *) fail "unknown option: $arg (use --serve or --stop${EXTRA_FLAGS:+, or $EXTRA_FLAGS with --serve})" ;; esac ;;
    esac
  done
  [ -z "$extra" ] || [ "$mode" = "--serve" ] || fail "$extra only goes with --serve."
  [ "$(id -u)" -eq 0 ] || fail "run it with sudo (Docker needs it on this machine, and the secrets are root's alone)."
  for tool in docker ss curl stat od getent flock python3 comm; do command -v "$tool" >/dev/null || fail "$tool is not installed."; done
  docker compose version >/dev/null 2>&1 || fail "the Docker Compose plugin is not installed."
  work="$(mktemp -d)" ; trap 'rm -rf "$work"' EXIT
  # One run at a time per service: install, --serve and --stop share this lock.
  local lock_dir="${HOMELAB_LOCK_DIR:-/run/lock}"
  exec 9>"$lock_dir/homelab-$SVC.lock" || fail "could not open the lock file in $lock_dir."
  flock -n 9 || fail "another run of this installer is already in progress; wait for it to finish. Nothing was changed."

  if [ "$mode" = "--stop" ]; then stop_owned; exit 0; fi

  # Loopback-only needs Docker Engine 28 or newer (older engines let another device on the home network reach a port
  # published to 127.0.0.1, or reach the container straight through the Lenovo).
  local engine
  engine="$(docker version --format '{{.Server.Version}}' 2>/dev/null || true)"
  [[ $engine =~ ^([0-9]+)\. ]] || fail "could not tell Docker Engine's version ('$engine'); nothing was changed."
  [ "${BASH_REMATCH[1]}" -ge 28 ] || fail "Docker Engine $engine is older than 28.0, so a port bound to 127.0.0.1 is not private from the home network. Upgrade Docker first; nothing was changed."

  state_dir="${HOMELAB_STATE_DIR:-/etc/homelab-$SVC}" # changed only by the tests
  [ ! -e "$state_dir" ] || private "$state_dir" 700

  before_c="$(owned_containers)" || fail "Docker did not answer (docker ps failed); nothing was changed."
  before_n="$(owned_networks)" || fail "Docker did not answer (docker network ls failed); nothing was changed."
  [ -z "$before_c" ] || existed=1

  svc_prepare # service-specific files, secrets and ids; exports what compose.yml reads. Changes nothing in Docker.

  # Validate the file before anything starts. -q prints nothing, so no secret can be shown.
  compose=(docker compose -f "$here/compose.yml")
  "${compose[@]}" config -q || fail "compose.yml does not validate with these settings; nothing was started."

  local out
  out="$(ss -ltnH "sport = :$HOST_PORT")" || fail "could not inspect listeners (ss failed); nothing was changed."
  if [ "$existed" -eq 0 ] && [ -n "$out" ]; then fail "something else already listens on port $HOST_PORT; nothing was changed."; fi

  local ref
  for ref in "${IMAGES[@]}"; do
    docker image inspect "$ref" >/dev/null 2>&1 || docker pull -q "$ref" >/dev/null \
      || fail "could not download the pinned image $ref (is the Lenovo online?); nothing was changed."
  done

  # Every named volume this compose file uses must not be a half-restored one (deploy/restore-guard.sh).
  local here_lib vols v; here_lib="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"; . "$here_lib/../../restore-guard.sh"
  vols="$("${compose[@]}" config --format json | python3 -c 'import json,sys; print("\n".join(v.get("name","") for v in json.load(sys.stdin).get("volumes",{}).values() if v.get("name")))')" \
    || fail "could not read the compose file's volumes, so I cannot check them for a half-finished restore; nothing was changed."
  for v in $vols; do rg_usable "$v" || fail "volume $v was made by a restore that is not complete; nothing was changed."; done

  trap on_exit EXIT
  say "Creating the network(s), volume(s) and container(s) from the pinned images (not started yet)..."
  "${compose[@]}" up --no-start
  svc_before_start
  say "Starting..."
  "${compose[@]}" up -d
  verify_containers
  wait_healthy
  verify_containers # again, now it has run: a start can change nothing here, but a recreate must not either
  check_listeners
  verify_images
  svc_after_health
  say "Private: published on 127.0.0.1:$HOST_PORT only; own network(s); not privileged, every capability dropped, no-new-privileges, no Docker socket, limits and bounded logs set."
  # Installed and verified: from here on a refusal (for example to publish) leaves the working install in place.
  trap 'rm -rf "$work"' EXIT

  if [ "$mode" = "--serve" ]; then
    svc_serve_gate "$extra"
    serve_flow
  fi
  say ""
  svc_done_message "$mode"
}
