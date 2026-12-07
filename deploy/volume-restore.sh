#!/usr/bin/env bash
# Rollback helper. Restores a verified cold backup into a NEW data volume. It never deletes, overwrites or modifies an existing volume,
# so the upgraded data stays intact and the upgrade can be redone.
#
#   deploy/volume-restore.sh <backup.tgz> <new-volume-name>
#   MC_RESTORE_OWNER=<uid>:<gid>   who owns the restored files (default 1000:1000, Mission Control's and Kuma's user;
#                                  n8n uses its own id, see deploy/homelab/n8n/README.md)
#
# Afterwards the service is pointed at the new volume with MC_DATA_VOLUME=<new-volume-name> (printed below), then the OLD release's
# install-host.sh is run. Remove the old volume only later, by hand, once you are certain you will not need it.
set -euo pipefail
die() { echo "volume-restore.sh: $*" >&2; exit 1; }
[[ $# -eq 2 ]] || die "usage: volume-restore.sh <backup.tgz> <new-volume-name>"
BACKUP=$1
NEW=$2
IMAGE=${MC_HELPER_IMAGE:-node:22.23.5-bookworm-slim}
CURRENT=${MC_DATA_VOLUME:-mission-control_mission-data}
OWNER=${MC_RESTORE_OWNER:-1000:1000}
[[ $OWNER =~ ^[0-9]{1,5}:[0-9]{1,5}$ ]] || die "MC_RESTORE_OWNER must be <uid>:<gid> in numbers, for example 1000:1000 (got: $OWNER)"
[[ $NEW =~ ^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$ ]] || die "invalid volume name: $NEW"
[[ -f $BACKUP && $BACKUP == *.tgz ]] || die "$BACKUP is not a .tgz backup file"
[[ -f $BACKUP.sha256 ]] || die "$BACKUP.sha256 is missing: restore only backups made by volume-backup.sh, with their checksum file beside them"

BACKUP=$(cd "$(dirname "$BACKUP")" && pwd -P)/$(basename "$BACKUP")
(cd "$(dirname "$BACKUP")" && sha256sum --check --status "$(basename "$BACKUP").sha256") || die "checksum mismatch: the backup is damaged or altered. Nothing was changed."
gzip -t "$BACKUP" || die "the backup is not a valid gzip archive. Nothing was changed."
[[ $(tar tzf "$BACKUP" | grep -vc '/$' || true) -ge 1 ]] || die "the backup contains no files. Nothing was changed."
tar tzf "$BACKUP" | grep -Eq '(^|/)\.\.(/|$)|^/' && die "the backup contains unsafe paths. Nothing was changed." || true

[[ $NEW != "$CURRENT" ]] || die "the new volume must differ from the current one ($CURRENT); the upgraded data is never overwritten"
if docker volume inspect "$NEW" >/dev/null 2>&1; then die "volume $NEW already exists. Choose a name that is not in use; nothing is overwritten."; fi
if docker volume inspect "$CURRENT" >/dev/null 2>&1; then
  [[ -z $(docker ps -q --filter "volume=$CURRENT") ]] || die "the service is still running on $CURRENT. Stop it first: docker compose -p mission-control stop"
  echo "Current volume $CURRENT is left untouched (it still holds the upgraded data)."
fi

docker volume create "$NEW" >/dev/null
if ! docker run --rm -v "$NEW":/data -v "$(dirname "$BACKUP")":/backup:ro "$IMAGE" sh -c "tar xzf '/backup/$(basename "$BACKUP")' -C /data && chown -R $OWNER /data"; then
  echo "volume-restore.sh: extraction failed. The new volume $NEW is incomplete; remove it with: docker volume rm $NEW (the original volume was not touched)" >&2
  exit 1
fi
echo "Restored $(basename "$BACKUP") into new volume $NEW (files owned by $OWNER)."
echo
echo "Next, from the folder of the release that created this backup:"
echo "  1. Add this line to your MC_ENV_FILE:   MC_DATA_VOLUME=$NEW"
echo "  2. Run:   MC_ENV_FILE=<your env file> ./deploy/install-host.sh"
echo "  3. Check health and sign-in. To return to the upgraded data, remove that line and start the newer release again."
