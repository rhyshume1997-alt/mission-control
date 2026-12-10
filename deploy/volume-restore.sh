#!/usr/bin/env bash
# Rollback helper. Restores a verified cold backup into a NEW data volume. It never deletes, overwrites or modifies an existing volume,
# so the upgraded data stays intact and the upgrade can be redone.
#
#   deploy/volume-restore.sh <backup.tgz> <new-volume-name>
#   MC_RESTORE_OWNER=<uid>:<gid>   who owns the restored files (default 1000:1000, Mission Control's and Kuma's user;
#                                  n8n uses its own id, see deploy/homelab/n8n/README.md)
#
# An encrypted backup (.tgz.enc, made by volume-backup.sh with a passphrase) needs the same passphrase in
# MC_BACKUP_PASSPHRASE_FILE (a mode-600 file) or MC_BACKUP_PASSPHRASE; it is never taken from the command line or printed. A wrong
# passphrase or a tampered file fails the HMAC check BEFORE any volume is created, so nothing is written. The decrypted
# archive is piped into the new volume and never stored on disk.
#
# Afterwards the service is pointed at the new volume with MC_DATA_VOLUME=<new-volume-name> (printed below), then the OLD release's
# install-host.sh is run. Remove the old volume only later, by hand, once you are certain you will not need it.
set -euo pipefail
die() { echo "volume-restore.sh: $*" >&2; exit 1; }
# shellcheck source=backup-crypt.sh
source "$(dirname "${BASH_SOURCE[0]}")/backup-crypt.sh"
[[ $# -eq 2 ]] || die "usage: volume-restore.sh <backup.tgz> <new-volume-name>"
BACKUP=$1
NEW=$2
IMAGE=${MC_HELPER_IMAGE:-node:22.23.5-bookworm-slim}
CURRENT=${MC_DATA_VOLUME:-mission-control_mission-data}
OWNER=${MC_RESTORE_OWNER:-1000:1000}
[[ $OWNER =~ ^[0-9]{1,5}:[0-9]{1,5}$ ]] || die "MC_RESTORE_OWNER must be <uid>:<gid> in numbers, for example 1000:1000 (got: $OWNER)"
[[ $NEW =~ ^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$ ]] || die "invalid volume name: $NEW"
[[ -f $BACKUP && ( $BACKUP == *.tgz || $BACKUP == *.tgz.enc ) ]] || die "$BACKUP is not a .tgz or .tgz.enc backup file"
ENC=no; [[ $BACKUP == *.tgz.enc ]] && ENC=yes
[[ -f $BACKUP.sha256 ]] || die "$BACKUP.sha256 is missing: restore only backups made by volume-backup.sh, with their checksum file beside them"

BACKUP=$(cd "$(dirname "$BACKUP")" && pwd -P)/$(basename "$BACKUP")
(cd "$(dirname "$BACKUP")" && sha256sum --check --status "$(basename "$BACKUP").sha256") || die "checksum mismatch: the backup is damaged or altered. Nothing was changed."
if [[ $ENC == yes ]]; then
  bc_prepare || die "the passphrase could not be used (see above). Nothing was changed."
  bc_not_inside "$(dirname "$BACKUP")" || die "keep the passphrase file apart from the backup folder. Nothing was changed."
  bc_verify "$BACKUP" || die "authentication failed (tampered, damaged or wrong passphrase). Nothing was changed."
  bc_open "$BACKUP" 2>/dev/null | gzip -t 2>/dev/null || die "the authenticated backup could not be decrypted. Nothing was changed."
  listing=$(bc_open "$BACKUP" 2>/dev/null | tar tz) || die "the decrypted backup is not a readable archive. Nothing was changed."
else
  gzip -t "$BACKUP" || die "the backup is not a valid gzip archive. Nothing was changed."
  listing=$(tar tzf "$BACKUP") || die "the backup is not a readable archive. Nothing was changed."
fi
[[ $(grep -vc '/$' <<<"$listing" || true) -ge 1 ]] || die "the backup contains no files. Nothing was changed."
grep -Eq '(^|/)\.\.(/|$)|^/' <<<"$listing" && die "the backup contains unsafe paths. Nothing was changed." || true

[[ $NEW != "$CURRENT" ]] || die "the new volume must differ from the current one ($CURRENT); the upgraded data is never overwritten"
if docker volume inspect "$NEW" >/dev/null 2>&1; then die "volume $NEW already exists. Choose a name that is not in use; nothing is overwritten."; fi
if docker volume inspect "$CURRENT" >/dev/null 2>&1; then
  [[ -z $(docker ps -q --filter "volume=$CURRENT") ]] || die "the service is still running on $CURRENT. Stop it first: docker compose -p mission-control stop"
  echo "Current volume $CURRENT is left untouched (it still holds the upgraded data)."
fi

docker volume create "$NEW" >/dev/null
if [[ $ENC == yes ]]; then
  bc_open "$BACKUP" | docker run -i --rm -v "$NEW":/data "$IMAGE" sh -c "tar xzf - -C /data && chown -R $OWNER /data" && ok=0 || ok=$?
else
  docker run --rm -v "$NEW":/data -v "$(dirname "$BACKUP")":/backup:ro "$IMAGE" sh -c "tar xzf '/backup/$(basename "$BACKUP")' -C /data && chown -R $OWNER /data" && ok=0 || ok=$?
fi
if [[ $ok -ne 0 ]]; then
  echo "volume-restore.sh: extraction failed. The new volume $NEW is incomplete; remove it with: docker volume rm $NEW (the original volume was not touched)" >&2
  exit 1
fi
echo "Restored $(basename "$BACKUP") into new volume $NEW (files owned by $OWNER)."
echo
echo "Next, from the folder of the release that created this backup:"
echo "  1. Add this line to your MC_ENV_FILE:   MC_DATA_VOLUME=$NEW"
echo "  2. Run:   MC_ENV_FILE=<your env file> ./deploy/install-host.sh"
echo "  3. Check health and sign-in. To return to the upgraded data, remove that line and start the newer release again."
