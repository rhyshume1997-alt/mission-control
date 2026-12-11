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
# ONE COPY: the backup is first copied into a private (0700) temporary folder, and the checksum, the HMAC, the listing and the
# extraction all read THAT copy. If the original file is swapped after it was authenticated, the swapped bytes are never read.
# The temporary folder is removed on success, failure and interruption.
#
# The new volume is created by this run (labelled with an operation id), must be empty, and is recorded as INCOMPLETE until the
# restore has finished (deploy/restore-guard.sh). Restores are serialised by a lock. A failed Docker query is a refusal.
#
# Afterwards the service is pointed at the new volume with MC_DATA_VOLUME=<new-volume-name> (printed below), then the OLD release's
# install-host.sh is run. Remove the old volume only later, by hand, once you are certain you will not need it.
set -euo pipefail
die() { echo "volume-restore.sh: $*" >&2; exit 1; }
# shellcheck source=backup-crypt.sh
source "$(dirname "${BASH_SOURCE[0]}")/backup-crypt.sh"
source "$(dirname "${BASH_SOURCE[0]}")/restore-guard.sh"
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

ORIG=$(cd "$(dirname "$BACKUP")" && pwd -P)/$(basename "$BACKUP")
WORK=$(umask 077; mktemp -d "${TMPDIR:-/tmp}/mc-restore.XXXXXX") || die "could not make a private temporary folder. Nothing was changed."
chmod 700 "$WORK"
cleanup() { rm -rf -- "$WORK"; }
trap cleanup EXIT
trap 'cleanup; exit 130' INT TERM HUP
want=$(awk 'NR==1{print $1}' "$ORIG.sha256") || die "could not read $ORIG.sha256. Nothing was changed."
[[ $want =~ ^[0-9a-f]{64}$ ]] || die "$ORIG.sha256 does not hold a SHA-256 sum. Nothing was changed."
COPY=$WORK/backup.copy
(umask 077; cp -- "$ORIG" "$COPY") || die "could not copy the backup. Nothing was changed."
chmod 600 "$COPY"
# From here on ONLY $COPY is read; $ORIG is never opened again.
[[ $(sha256sum "$COPY" | awk '{print $1}') == "$want" ]] || die "checksum mismatch: the backup is damaged or altered. Nothing was changed."
if [[ $ENC == yes ]]; then
  bc_prepare || die "the passphrase could not be used (see above). Nothing was changed."
  bc_not_inside "$(dirname "$ORIG")" || die "keep the passphrase file apart from the backup folder. Nothing was changed."
  bc_verify "$COPY" || die "authentication failed (tampered, damaged or wrong passphrase). Nothing was changed."
  bc_open "$COPY" 2>/dev/null | gzip -t 2>/dev/null || die "the authenticated backup could not be decrypted. Nothing was changed."
  listing=$(bc_open "$COPY" 2>/dev/null | tar tz) || die "the decrypted backup is not a readable archive. Nothing was changed."
else
  gzip -t "$COPY" || die "the backup is not a valid gzip archive. Nothing was changed."
  listing=$(tar tzf "$COPY") || die "the backup is not a readable archive. Nothing was changed."
fi
[[ $(grep -vc '/$' <<<"$listing" || true) -ge 1 ]] || die "the backup contains no files. Nothing was changed."
grep -Eq '(^|/)\.\.(/|$)|^/' <<<"$listing" && die "the backup contains unsafe paths. Nothing was changed." || true

[[ $NEW != "$CURRENT" ]] || die "the new volume must differ from the current one ($CURRENT); the upgraded data is never overwritten"
rg_lock
rg_inventory || die "docker volume ls failed, so I cannot tell which volumes exist. Nothing was changed."
if rg_has "$CURRENT"; then
  running=$(docker ps -q --filter "volume=$CURRENT") || die "docker ps failed, so I cannot tell whether $CURRENT is in use. Nothing was changed."
  [[ -z $running ]] || die "the service is still running on $CURRENT. Stop it first: docker compose -p mission-control stop"
  echo "Current volume $CURRENT is left untouched (it still holds the upgraded data)."
fi

rg_new_volume "$NEW" "$IMAGE"
if [[ $ENC == yes ]]; then
  bc_open "$COPY" | docker run -i --rm -v "$NEW":/data "$IMAGE" sh -c "tar xzf - -C /data && chown -R $OWNER /data" && ok=0 || ok=$?
else
  docker run -i --rm -v "$NEW":/data "$IMAGE" sh -c "tar xzf - -C /data && chown -R $OWNER /data" < "$COPY" && ok=0 || ok=$?
fi
if [[ $ok -ne 0 ]]; then
  rg_incomplete_notice "$NEW"
  echo "volume-restore.sh: extraction failed. The new volume $NEW is incomplete and marked UNUSABLE; remove it with: docker volume rm $NEW (the original volume was not touched)" >&2
  exit 1
fi
rg_complete "$NEW"
echo "Restored $(basename "$ORIG") into new volume $NEW (files owned by $OWNER); recorded as complete."
echo
echo "Next, from the folder of the release that created this backup:"
echo "  1. Add this line to your MC_ENV_FILE:   MC_DATA_VOLUME=$NEW"
echo "  2. Run:   MC_ENV_FILE=<your env file> ./deploy/install-host.sh"
echo "  3. Check health and sign-in. To return to the upgraded data, remove that line and start the newer release again."
