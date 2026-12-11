#!/usr/bin/env bash
# Installs Umami (website analytics) and its PostgreSQL on the Lenovo from compose.yml beside this script, then proves
# they are up, pinned and private. Run it yourself from the repository folder:
#
#   sudo deploy/homelab/umami/install.sh
#                      install (or re-check) and verify; nothing is published. Open http://localhost:3100 through
#                      "ssh -L 3100:127.0.0.1:3100 <lenovo>" and change the default login at once (README.md).
#   sudo deploy/homelab/umami/install.sh --serve    publish to your tailnet only, at https://<lenovo>:6443. Refused while
#                                                   Umami's built-in default password still works.
#   sudo deploy/homelab/umami/install.sh --serve --admin-password-changed
#                                                   only if the check could not tell and you have changed it yourself
#   sudo deploy/homelab/umami/install.sh --stop     stop it; containers, networks, data and secrets are kept
#
# Secrets: a first install generates the database password and the app secret from the kernel's random source into
# /etc/homelab-umami (folder 0700 root; each file 0400 and readable by its one service user only). They are never
# printed, never in an argument, never in the compose file or the container's environment, and never replaced.
# Refused if the database volume exists but its password file is missing (the data would be unreachable).
# Everything shared with the other homelab installers (labels, locking, Serve handling, checks) is in ../lib.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
SVC=umami
HOST_PORT=3100
SERVE_PORT=6443 # taken: Mission Control 443, Kuma 3443, Jellyfin 8920, n8n 5443, AdGuard 4443
HEALTH_PATH=/api/heartbeat
HEALTH_MATCH='"ok" *: *true'
WAIT_SECONDS=240
EXTRA_FLAGS="--admin-password-changed"
UMAMI_UID=10061
PG_UID=70
IMAGES=(
  "$(grep -oE 'postgres:[^ ]+@sha256:[0-9a-f]{64}' "$here/compose.yml" | head -1)"
  "$(grep -oE 'ghcr\.io/umami-software/umami:[^ ]+@sha256:[0-9a-f]{64}' "$here/compose.yml" | head -1)"
)
CONTAINERS=(
  "db|70:70|none|volume:/var/lib/postgresql/data,tmpfs:/tmp,tmpfs:/var/run/postgresql,bind:/run/secrets/db_password|yes|umami_umami_back||POSTGRES_PASSWORD,DATABASE_URL,APP_SECRET"
  "umami|10061:10061|3000/tcp=127.0.0.1:3100|bind:/run/secrets/db_password,bind:/run/secrets/app_secret,tmpfs:/tmp,tmpfs:/app/.next/cache|yes|umami_umami_back,umami_umami_front||POSTGRES_PASSWORD,DATABASE_URL,APP_SECRET"
)
NETWORKS=(
  "umami_umami_back|yes|umami-app,umami-db"
  "umami_umami_front|no|umami-app"
)
for i in 0 1; do [ -n "${IMAGES[$i]}" ] || { echo "STOPPED: compose.yml names no pinned image; nothing was changed." >&2; exit 1; }; done
. "$here/../lib/homelab-lib.sh"

admin_state="unknown"
volume_exists() { local out; out="$(docker volume ls -q --filter "name=^$1\$")" || fail "Docker did not answer (docker volume ls failed); nothing was changed."; [ -n "$out" ]; }
read_secret() { local line="" v=""; IFS= read -r line < "$1" || true; v="$line"; [[ $v =~ ^[0-9a-f]{64}$ ]] || fail "$1 does not hold a usable secret; nothing was changed. See README.md, \"If a secret file is lost\"."; printf '%s' "$v"; }

svc_prepare() {
  uid_is_free "$UMAMI_UID"
  uid_is_free "$PG_UID"
  ( umask 077; mkdir -p "$state_dir" ) || fail "could not make $state_dir."
  chmod 700 "$state_dir"
  private "$state_dir" 700
  local f_app="$state_dir/app_secret" f_pgu="$state_dir/db_password.umami" f_pgp="$state_dir/db_password.postgres" dbpw="" appsec=""
  rm -f "$f_app.new" "$f_pgu.new" "$f_pgp.new" # half-written files from an interrupted run never reached a service
  local have_db=0
  volume_exists umami_pgdata && have_db=1
  [ ! -e "$f_pgp" ] || { secret_file_ok "$f_pgp" "$PG_UID"; dbpw="$(read_secret "$f_pgp")"; }
  if [ -e "$f_pgu" ]; then
    secret_file_ok "$f_pgu" "$UMAMI_UID"
    local other; other="$(read_secret "$f_pgu")"
    [ -z "$dbpw" ] || [ "$dbpw" = "$other" ] || fail "the two copies of the database password disagree; nothing was changed. See README.md, \"If a secret file is lost\"."
    dbpw="$other"
  fi
  if [ -z "$dbpw" ]; then
    [ "$have_db" -eq 0 ] || fail "the database volume umami_pgdata exists but its password file is missing, so the database could not be opened. Put back the files you backed up (README.md, \"Back up the secrets\"); nothing was changed."
    dbpw="$(gen_hex32)"
    say "Database password: generated (never printed)."
  fi
  if [ ! -e "$f_pgp" ]; then write_file_owned "$f_pgp" "$PG_UID" 400 dbpw; fi
  if [ ! -e "$f_pgu" ]; then write_file_owned "$f_pgu" "$UMAMI_UID" 400 dbpw; fi
  dbpw=""
  if [ -e "$f_app" ]; then secret_file_ok "$f_app" "$UMAMI_UID"; read_secret "$f_app" >/dev/null
  else appsec="$(gen_hex32)"; write_file_owned "$f_app" "$UMAMI_UID" 400 appsec; appsec=""; say "App secret: generated (never printed)."; fi
  secret_file_ok "$f_pgp" "$PG_UID"; secret_file_ok "$f_pgu" "$UMAMI_UID"; secret_file_ok "$f_app" "$UMAMI_UID"
  say "Secrets: in $state_dir, each readable by its service user only (0400), never in an environment line."

  local dbname="umami"
  if [ -f "$state_dir/db-name" ]; then dbname="$(tr -d '[:space:]' < "$state_dir/db-name")"; fi
  dbname="${HOMELAB_UMAMI_DB_NAME:-$dbname}"
  [[ $dbname =~ ^[a-z][a-z0-9_]{0,40}$ ]] || fail "'$dbname' is not a usable database name (lower case letters, digits, underscore); nothing was changed."
  export HOMELAB_UMAMI_DB_NAME="$dbname" HOMELAB_UMAMI_STATE_DIR="$state_dir"
  [ "$dbname" = umami ] || say "Umami will use database '$dbname' (recorded in $state_dir/db-name once it is verified)."
}

svc_before_start() {
  # Hand the database volume to PostgreSQL's own user before it starts: a one-off root container of the same pinned image,
  # no network, read-only root, only the capabilities chown and chmod need, never following a link.
  docker run --rm --network none --user 0:0 --read-only --cap-drop ALL --cap-add CHOWN --cap-add FOWNER --cap-add DAC_READ_SEARCH \
    --security-opt no-new-privileges:true -v umami_pgdata:/data --entrypoint sh "${IMAGES[0]}" \
    -c "chown -R -h $PG_UID:$PG_UID /data && chmod 700 /data" >/dev/null \
    || fail "could not hand the database volume to PostgreSQL's user ($PG_UID)."
  say "Database volume umami_pgdata: handed to PostgreSQL's user $PG_UID."
}

svc_after_health() {
  local code
  code="$(curl -s --max-time 10 -o /dev/null -w '%{http_code}' -X POST -H 'Content-Type: application/json' \
    -d '{"username":"admin","password":"umami"}' "http://127.0.0.1:$HOST_PORT/api/auth/login" || true)"
  case "$code" in
    200) admin_state=default ;;
    401|403) admin_state=changed ;;
    *) admin_state=unknown ;;
  esac
  case "$admin_state" in
    default) say "Admin login: STILL THE BUILT-IN DEFAULT. Open http://localhost:$HOST_PORT through your SSH session and change it now. --serve is refused until you do." ;;
    changed) say "Admin login: the built-in default no longer works." ;;
    *) say "Admin login: could not tell whether the built-in default still works (HTTP ${code:-none})." ;;
  esac
  (umask 077; printf '%s\n' "$HOMELAB_UMAMI_DB_NAME" > "$state_dir/db-name")
}

svc_serve_gate() {
  case "$admin_state" in
    default) fail "Umami's built-in default login (documented publicly) still works. Change it first, then run --serve again. Not published." ;;
    unknown) [ "${1:-}" = "--admin-password-changed" ] || fail "could not confirm the default password was changed. If you have changed it, run: install.sh --serve --admin-password-changed. Not published." ;;
  esac
}

svc_done_message() {
  if [ "$admin_state" != changed ]; then
    say "Done. Next: open http://localhost:$HOST_PORT through 'ssh -L 3100:127.0.0.1:3100 <lenovo>', sign in and CHANGE the default login."
    say "Then add the Uptime Kuma monitor and run with --serve (README.md)."
  else
    say "Done. If you have not yet: add the Uptime Kuma monitor and take a first backup (README.md)."
  fi
}

homelab_main "$@"
