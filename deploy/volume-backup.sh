#!/usr/bin/env bash
# Cold backup of the Mission Control data volume. Read-only against the volume; the service must be stopped first.
#
#   deploy/volume-backup.sh [backup-directory]       default: ~/mc-rollback
#   MC_DATA_VOLUME=<name>   back up a different volume (default: the one the install uses, mission-control_mission-data)
#
# The volume is named explicitly (no guessing from a volume list), the archive is written to a partial file, verified, checksummed,
# and only then given its final name. Nothing is deleted or modified.
# companion-host.key and companion-revoked are left out on purpose: they bind companion credentials to this machine and
# hold their revocations (docs/SECURITY.md, docs/BACKUP-AND-RESTORE.md).
#
# Every file and folder it makes is readable by its owner alone, the partial archive included (umask 077, inside the
# container as well).
#
# Encryption (optional, see deploy/backup-crypt.sh): set MC_BACKUP_PASSPHRASE_FILE (a mode-600 file) or MC_BACKUP_PASSPHRASE
# and the backup is written as <name>.tgz.enc (AES-256-CBC + HMAC-SHA256 encrypt-then-MAC, PBKDF2 600000 rounds); the unencrypted archive is never written to
# disk, it is piped straight into openssl. MC_BACKUP_ENCRYPT=required refuses to run without a passphrase. The passphrase is
# never on a command line and never printed.
#
# Run as root (sudo), it refuses a backup directory that is a link or is not owned by root, so no
# other account can pre-create the folder, or swap in a link, and read what lands there.
set -euo pipefail
umask 077
die() { echo "volume-backup.sh: $*" >&2; exit 1; }
# shellcheck source=backup-crypt.sh
source "$(dirname "${BASH_SOURCE[0]}")/backup-crypt.sh"
ENCRYPT=no
if bc_have_passphrase; then ENCRYPT=yes; fi
[[ ${MC_BACKUP_ENCRYPT:-} != required || $ENCRYPT == yes ]] || die "MC_BACKUP_ENCRYPT=required but no passphrase is set (MC_BACKUP_PASSPHRASE_FILE or MC_BACKUP_PASSPHRASE)"
if [[ $ENCRYPT == yes ]]; then bc_prepare || die "the passphrase could not be used (see above); nothing was changed"; fi
VOLUME=${MC_DATA_VOLUME:-mission-control_mission-data}
IMAGE=${MC_HELPER_IMAGE:-node:22.23.5-bookworm-slim}
DEST=${1:-$HOME/mc-rollback}
[[ $VOLUME =~ ^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$ ]] || die "invalid volume name: $VOLUME"

docker volume inspect "$VOLUME" >/dev/null 2>&1 || die "volume $VOLUME does not exist. Volumes present:
$(docker volume ls --format '  {{.Name}}')"
running=$(docker ps -q --filter "volume=$VOLUME") || die "docker ps failed, so I cannot tell whether $VOLUME is in use; nothing was changed"
[[ -z $running ]] || die "a container is still using $VOLUME. Stop the service first: docker compose -p mission-control stop"

while [[ $DEST == */ && $DEST != / ]]; do DEST=${DEST%/}; done
if [[ $(id -u) -eq 0 ]]; then
  [[ ! -L $DEST ]] || die "$DEST is a link; as root, back up only into a real folder owned by root (for example /var/backups/<service>)"
fi
mkdir -p "$DEST"
if [[ $(id -u) -eq 0 ]]; then
  owner=$(stat -c %u "$DEST") || die "could not read the owner of $DEST"
  [[ $owner == 0 ]] || die "$DEST is owned by user $owner, not root; as root, back up only into a folder owned by root (for example /var/backups/<service>)"
fi
chmod 700 "$DEST"
DEST=$(cd "$DEST" && pwd -P)
stamp=$(date -u +%Y%m%dT%H%M%SZ)
name="mission-data-${VOLUME}-${stamp}.tgz"
[[ $ENCRYPT == yes ]] && name="$name.enc"
echo "Backing up volume $VOLUME to $DEST/$name"
TAR_SCRIPT='umask 077 && exec tar czf "$1" --exclude=./companion-host.key --exclude=./companion-revoked -C /data .'
if [[ $ENCRYPT == yes ]]; then
  # The archive goes straight from tar into openssl: no unencrypted copy is ever written to disk.
  bc_not_inside "$DEST" || { rm -f "$DEST/$name.partial"; die "refusing: the passphrase file is in the backup folder. Nothing was kept."; }
  docker run --rm -v "$VOLUME":/data:ro "$IMAGE" sh -c "$TAR_SCRIPT" sh - | bc_encrypt_to "$DEST/$name.partial" || { rm -f "$DEST/$name.partial"; die "tar or encryption failed; nothing was kept"; }
  bc_verify "$DEST/$name.partial" || { rm -f "$DEST/$name.partial"; die "the encrypted archive failed its authentication check; nothing was kept"; }
  bc_open "$DEST/$name.partial" | gzip -t || { rm -f "$DEST/$name.partial"; die "the encrypted archive failed its read-back check; nothing was kept"; }
  entries=$(bc_open "$DEST/$name.partial" | tar tz | grep -vc '/$' || true)
else
  docker run --rm -v "$VOLUME":/data:ro -v "$DEST":/backup "$IMAGE" sh -c "$TAR_SCRIPT" sh "/backup/$name.partial" || { rm -f "$DEST/$name.partial"; die "tar failed; nothing was kept"; }
  # Verify before publishing: gzip integrity, the archive lists, and it holds at least one file.
  gzip -t "$DEST/$name.partial" || { rm -f "$DEST/$name.partial"; die "the archive failed its integrity check; nothing was kept"; }
  entries=$(tar tzf "$DEST/$name.partial" | grep -vc '/$' || true)
fi
[[ $entries -ge 1 ]] || { rm -f "$DEST/$name.partial"; die "the volume holds no files; refusing to keep an empty backup"; }
mv "$DEST/$name.partial" "$DEST/$name"
chmod 600 "$DEST/$name"
(cd "$DEST" && sha256sum "$name" > "$name.sha256" && chmod 600 "$name.sha256")
echo "Verified: $entries files, $([[ $ENCRYPT == yes ]] && echo 'encrypted, decrypts and reads back' || echo 'gzip intact')."
echo "Backup:   $DEST/$name"
echo "Checksum: $(cut -d' ' -f1 "$DEST/$name.sha256")"
[[ $ENCRYPT == yes ]] && echo "Encrypted with your passphrase. Without it the backup cannot be read: keep the passphrase somewhere separate from the backup."
echo "Copy both files to a second device. Restore with: deploy/volume-restore.sh $DEST/$name <new-volume-name>"
