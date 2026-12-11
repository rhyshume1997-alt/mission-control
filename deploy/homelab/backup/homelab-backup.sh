#!/usr/bin/env bash
# Encrypted cold backup of one homelab service's data volume. A thin, checked wrapper over deploy/volume-backup.sh, which does the
# work (stream into authenticated encryption, no plain archive on disk, verified before it gets its final name).
#
#   HOMELAB_PASSPHRASE_FILE=/path/outside/backup/folder/pass.txt  deploy/homelab/backup/homelab-backup.sh <service> [backup-folder]
#   (or MC_BACKUP_PASSPHRASE_FILE / MC_BACKUP_PASSPHRASE, see deploy/backup-crypt.sh)
#
# Services: see volumes.tsv. Stop the service first (the volume must not be in use; the script refuses otherwise). Encryption is
# REQUIRED here: there is no unencrypted mode. Nothing is deleted; every run makes a new, time-stamped file. Umami's database has its own
# dump scripts (deploy/homelab/umami/backup-db.sh).
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
die() { echo "homelab-backup.sh: $*" >&2; exit 1; }
[[ $# -ge 1 && $# -le 2 ]] || die "usage: homelab-backup.sh <service> [backup-folder]   (services: $(grep -v '^#' "$here/volumes.tsv" | cut -f1 | tr '\n' ' '))"
svc=$1
row=$(awk -F'\t' -v s="$svc" '$1==s' "$here/volumes.tsv") || true
[[ -n $row ]] || die "unknown service '$svc'"
vol=$(cut -f2 <<<"$row")
[[ -z ${HOMELAB_PASSPHRASE_FILE:-} ]] || export MC_BACKUP_PASSPHRASE_FILE=$HOMELAB_PASSPHRASE_FILE
export MC_BACKUP_ENCRYPT=required MC_DATA_VOLUME=$vol
dest=${2:-${HOMELAB_BACKUP_DIR:-$HOME/homelab-backups}/$svc}
exec bash "$here/../../volume-backup.sh" "$dest"
