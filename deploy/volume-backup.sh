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
# container as well). Run as root (sudo), it refuses a backup directory that is a link or is not owned by root, so no
# other account can pre-create the folder, or swap in a link, and read what lands there.
set -euo pipefail
umask 077
die() { echo "volume-backup.sh: $*" >&2; exit 1; }
VOLUME=${MC_DATA_VOLUME:-mission-control_mission-data}
IMAGE=${MC_HELPER_IMAGE:-node:22.23.5-bookworm-slim}
DEST=${1:-$HOME/mc-rollback}
[[ $VOLUME =~ ^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$ ]] || die "invalid volume name: $VOLUME"

docker volume inspect "$VOLUME" >/dev/null 2>&1 || die "volume $VOLUME does not exist. Volumes present:
$(docker volume ls --format '  {{.Name}}')"
running=$(docker ps -q --filter "volume=$VOLUME")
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
echo "Backing up volume $VOLUME to $DEST/$name"
docker run --rm -v "$VOLUME":/data:ro -v "$DEST":/backup "$IMAGE" sh -c 'umask 077 && exec tar czf "$1" --exclude=./companion-host.key --exclude=./companion-revoked -C /data .' sh "/backup/$name.partial" || { rm -f "$DEST/$name.partial"; die "tar failed; nothing was kept"; }

# Verify before publishing: gzip integrity, the archive lists, and it holds at least one file.
gzip -t "$DEST/$name.partial" || { rm -f "$DEST/$name.partial"; die "the archive failed its integrity check; nothing was kept"; }
entries=$(tar tzf "$DEST/$name.partial" | grep -vc '/$' || true)
[[ $entries -ge 1 ]] || { rm -f "$DEST/$name.partial"; die "the volume holds no files; refusing to keep an empty backup"; }
mv "$DEST/$name.partial" "$DEST/$name"
chmod 600 "$DEST/$name"
(cd "$DEST" && sha256sum "$name" > "$name.sha256" && chmod 600 "$name.sha256")
echo "Verified: $entries files, gzip intact."
echo "Backup:   $DEST/$name"
echo "Checksum: $(cut -d' ' -f1 "$DEST/$name.sha256")"
echo "Copy both files to a second device. Restore with: deploy/volume-restore.sh $DEST/$name <new-volume-name>"
