#!/usr/bin/env bash
# Backs up Umami's database with pg_dump into a protected folder. Umami can keep running: pg_dump takes a consistent
# snapshot. Nothing is changed or deleted in Umami's database, volume or containers.
#
#   sudo deploy/homelab/umami/backup-db.sh [backup-folder]       default: /var/backups/homelab-umami
#
# The folder is root-only (0700) and every file is made with umask 077 (0600). The dump is written to a partial file,
# checked (pg_restore can list it and it holds Umami's tables), checksummed, and only then given its final name. It
# holds your analytics data and Umami's user records (password hashes included): keep copies on encrypted storage only.
# Older backups are never deleted by this script.
set -euo pipefail
umask 077
say() { printf '%s\n' "$*"; }
fail() { printf 'STOPPED: %s\n' "$*" >&2; exit 1; }
[ "$(id -u)" -eq 0 ] || fail "run it with sudo (Docker needs it on this machine, and the backup folder is root's alone)."
for tool in docker flock sha256sum stat; do command -v "$tool" >/dev/null || fail "$tool is not installed."; done
exec 9>"${HOMELAB_LOCK_DIR:-/run/lock}/homelab-umami.lock" || fail "could not open the lock file."
flock -n 9 || fail "the Umami installer or another backup is running; wait for it to finish. Nothing was changed."

state_dir="${HOMELAB_STATE_DIR:-/etc/homelab-umami}" # changed only by the tests
dest="${1:-${HOMELAB_BACKUP_DIR:-/var/backups/homelab-umami}}"
dbname="umami"
if [ -f "$state_dir/db-name" ]; then dbname="$(tr -d '[:space:]' < "$state_dir/db-name")"; fi
[[ $dbname =~ ^[a-z][a-z0-9_]{0,40}$ ]] || fail "the recorded database name is not valid; nothing was changed."

id="$(docker ps -q --filter "label=homelab.installer=umami" --filter "label=com.docker.compose.service=db")" || fail "Docker did not answer (docker ps failed)."
[ -n "$id" ] && [ "$(wc -l <<<"$id")" -eq 1 ] || fail "PostgreSQL is not running (found: ${id:-none}). Start it with: sudo deploy/homelab/umami/install.sh"

mkdir -p "$dest"
chmod 700 "$dest"
got="$(stat -c '%a %u %g' "$dest")" || fail "could not read the backup folder's owner."
[ "$got" = "700 0 0" ] || fail "$dest must be owned by root with mode 700 (it is: $got); nothing was changed."
stamp="$(date -u +%Y%m%dT%H%M%SZ)"
name="umami-$dbname-$stamp.dump"
part="$dest/$name.partial"
say "Backing up database $dbname to $dest/$name"
if ! docker exec "$id" pg_dump -U umami -d "$dbname" --format=custom > "$part"; then rm -f "$part"; fail "pg_dump failed; nothing was kept."; fi
list="$(docker exec -i "$id" pg_restore --list < "$part")" || { rm -f "$part"; fail "the dump could not be read back by pg_restore; nothing was kept."; }
tables="$(grep -c ' TABLE ' <<<"$list" || true)"
[ "$tables" -ge 1 ] || { rm -f "$part"; fail "the dump holds no tables (is $dbname Umami's database?); nothing was kept."; }
mv "$part" "$dest/$name"
chmod 600 "$dest/$name"
(cd "$dest" && sha256sum "$name" > "$name.sha256" && chmod 600 "$name.sha256")
say "Verified: pg_restore reads it, $tables tables."
say "Backup:   $dest/$name"
say "Checksum: $(cut -d' ' -f1 "$dest/$name.sha256")"
say "Copy both files to a second device on encrypted storage. Restore with: sudo deploy/homelab/umami/restore-db.sh $dest/$name"
