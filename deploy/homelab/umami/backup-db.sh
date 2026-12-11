#!/usr/bin/env bash
# Backs up Umami's database with pg_dump into a protected folder. Umami can keep running: pg_dump takes a consistent
# snapshot. Nothing is changed or deleted in Umami's database, volume or containers.
#
#   sudo deploy/homelab/umami/backup-db.sh [backup-folder]       default: /var/backups/homelab-umami
#
# The dump is ENCRYPTED AS IT IS MADE: pg_dump's output goes through a pipe into deploy/backup-crypt.sh (AES-256-CBC with
# an HMAC-SHA256 tag, encrypt-then-MAC). The readable dump is never written to disk, not even as a .partial file. It
# refuses to run without a passphrase: set MC_BACKUP_PASSPHRASE_FILE (a mode-600 file kept OUTSIDE the backup folder) or
# MC_BACKUP_PASSPHRASE. Without that passphrase the backup cannot be read: see docs/BACKUP-AND-RESTORE.md (key recovery).
# The folder is root-only (0700) and every file is made with umask 077 (0600). The encrypted file is written under a
# .partial name, authenticated, read back through pg_restore --list (the decrypted bytes stay in a pipe), checksummed,
# and only then given its final name. Older backups are never deleted by this script.
set -euo pipefail
umask 077
say() { printf '%s\n' "$*"; }
fail() { printf 'STOPPED: %s\n' "$*" >&2; exit 1; }
[ "$(id -u)" -eq 0 ] || fail "run it with sudo (Docker needs it on this machine, and the backup folder is root's alone)."
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=../../backup-crypt.sh
. "$here/../../backup-crypt.sh"
for tool in docker flock sha256sum stat openssl; do command -v "$tool" >/dev/null || fail "$tool is not installed."; done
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
bc_have_passphrase || fail "no passphrase: this backup is always encrypted. Set MC_BACKUP_PASSPHRASE_FILE (a mode-600 file outside $dest). Nothing was changed."
bc_prepare || fail "the passphrase could not be used (see above); nothing was changed."
bc_not_inside "$dest" || fail "the passphrase file is inside the backup folder; nothing was changed."
stamp="$(date -u +%Y%m%dT%H%M%SZ)"
name="umami-$dbname-$stamp.dump.enc"
part="$dest/$name.partial"
say "Backing up database $dbname to $dest/$name"
# pipefail: a pg_dump failure fails the whole pipe, so a truncated dump is never kept.
if ! docker exec "$id" pg_dump -U umami -d "$dbname" --format=custom | bc_encrypt_to "$part"; then rm -f "$part"; fail "pg_dump or the encryption failed; nothing was kept."; fi
bc_verify "$part" || { rm -f "$part"; fail "the encrypted file failed its own authentication check; nothing was kept."; }
list="$(bc_open "$part" | docker exec -i "$id" pg_restore --list)" || { rm -f "$part"; fail "the dump could not be read back by pg_restore; nothing was kept."; }
tables="$(grep -c ' TABLE ' <<<"$list" || true)"
[ "$tables" -ge 1 ] || { rm -f "$part"; fail "the dump holds no tables (is $dbname Umami's database?); nothing was kept."; }
mv "$part" "$dest/$name"
chmod 600 "$dest/$name"
(cd "$dest" && sha256sum "$name" > "$name.sha256" && chmod 600 "$name.sha256")
say "Verified: the tag authenticates and pg_restore reads the decrypted stream, $tables tables."
say "Backup:   $dest/$name"
say "Checksum: $(cut -d' ' -f1 "$dest/$name.sha256")"
say "Keep the passphrase file apart from the backup. Copy both files to a second device. Restore with: sudo deploy/homelab/umami/restore-db.sh $dest/$name"
