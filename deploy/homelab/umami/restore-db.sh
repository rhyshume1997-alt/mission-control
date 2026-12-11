#!/usr/bin/env bash
# Restores an Umami backup (from backup-db.sh) into a NEW database inside the running PostgreSQL. The current database
# is never overwritten, dropped or altered, so you can always go back to it.
#
#   sudo MC_BACKUP_PASSPHRASE_FILE=<file> deploy/homelab/umami/restore-db.sh <backup.dump.enc> [new-database-name]
#
# ONE COPY: the backup is copied once into a private 0700 temporary folder; the checksum, the authentication and every decryption read that
# copy and never the original again, so swapping the original mid-run changes nothing. The folder is removed on success, failure and interruption.
# ORDER: the checksum is checked, then the file is AUTHENTICATED with the passphrase (a wrong passphrase or any changed
# byte stops here, before Docker is even asked anything). Only then is it decrypted, and only into a pipe: no readable dump
# is written to disk. It then checks that pg_restore can read the dump; refuses a database
# name that already exists; restores; counts the tables; and prints the command that moves Umami onto the restored
# database. If the restore fails part-way, it drops only the database it created in this run.
set -euo pipefail
umask 077
say() { printf '%s\n' "$*"; }
fail() { printf 'STOPPED: %s\n' "$*" >&2; exit 1; }
[ "$#" -ge 1 ] && [ "$#" -le 2 ] || fail "usage: restore-db.sh <backup.dump.enc> [new-database-name]"
[ "$(id -u)" -eq 0 ] || fail "run it with sudo."
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=../../backup-crypt.sh
. "$here/../../backup-crypt.sh"
for tool in docker flock sha256sum openssl; do command -v "$tool" >/dev/null || fail "$tool is not installed."; done
exec 9>"${HOMELAB_LOCK_DIR:-/run/lock}/homelab-umami.lock" || fail "could not open the lock file."
flock -n 9 || fail "the Umami installer or a backup is running; wait for it to finish. Nothing was changed."
orig="$1"
new="${2:-umami_restore_$(date -u +%Y%m%d_%H%M%S)}"
[[ $new =~ ^[a-z][a-z0-9_]{0,40}$ ]] || fail "'$new' is not a usable database name (lower case letters, digits, underscore)."
[ -f "$orig" ] || fail "$orig is not a file."
[ -f "$orig.sha256" ] || fail "$orig.sha256 is missing; a backup without its checksum is not restored."
work="$(mktemp -d "${TMPDIR:-/tmp}/umami-restore.XXXXXX")" || fail "could not make a private temporary folder; nothing was changed."
chmod 700 "$work"
cleanup() { rm -rf -- "$work"; }
trap cleanup EXIT
trap 'cleanup; exit 130' INT TERM HUP
want="$(awk 'NR==1{print $1}' "$orig.sha256")"
[[ $want =~ ^[0-9a-f]{64}$ ]] || fail "$orig.sha256 does not hold a SHA-256 sum; nothing was changed."
dump="$work/backup.copy"
cp -- "$orig" "$dump" || fail "could not copy the backup; nothing was changed."
chmod 600 "$dump"
# From here on only $dump (the private copy) is read.
[ "$(sha256sum "$dump" | awk '{print $1}')" = "$want" ] || fail "the checksum does not match; the backup is damaged or changed. Nothing was changed."

bc_have_passphrase || fail "no passphrase: set MC_BACKUP_PASSPHRASE_FILE (the file the backup was made with). Nothing was changed."
bc_prepare || fail "the passphrase could not be used (see above); nothing was changed."
bc_verify "$dump" || fail "the backup did not authenticate (see above); nothing was changed."

id="$(docker ps -q --filter "label=homelab.installer=umami" --filter "label=com.docker.compose.service=db")" || fail "Docker did not answer (docker ps failed)."
[ -n "$id" ] && [ "$(wc -l <<<"$id")" -eq 1 ] || fail "PostgreSQL is not running (found: ${id:-none}). Start it with: sudo deploy/homelab/umami/install.sh"
bc_open "$dump" | docker exec -i "$id" pg_restore --list >/dev/null || fail "pg_restore cannot read this dump; nothing was changed."
exists="$(docker exec "$id" psql -U umami -d postgres -At -c "select 1 from pg_database where datname='$new'")" || fail "could not ask PostgreSQL which databases exist; nothing was changed."
[ -z "$exists" ] || fail "a database called $new already exists; choose another name. Nothing was changed."

docker exec "$id" createdb -U umami "$new" || fail "could not create database $new; nothing was changed."
if ! bc_open "$dump" | docker exec -i "$id" pg_restore -U umami -d "$new" --no-owner --exit-on-error; then
  docker exec "$id" dropdb -U umami "$new" >/dev/null 2>&1 && say "Dropped the half-restored database $new (the one this run created)." \
    || say "WARNING: could not drop the half-restored database $new. Drop it by hand: sudo docker exec $id dropdb -U umami $new"
  fail "the restore failed; Umami's own database is untouched."
fi
tables="$(docker exec "$id" psql -U umami -d "$new" -At -c "select count(*) from information_schema.tables where table_schema='public'")" || fail "restored, but could not count its tables; check by hand."
[[ $tables =~ ^[0-9]+$ ]] && [ "$tables" -ge 1 ] || fail "restored, but database $new holds no tables; do not switch to it."
say "Restored into database $new: $tables tables."
say "To move Umami onto it (the current database is kept): sudo HOMELAB_UMAMI_DB_NAME=$new deploy/homelab/umami/install.sh"
say "To go back: sudo HOMELAB_UMAMI_DB_NAME=umami deploy/homelab/umami/install.sh"
