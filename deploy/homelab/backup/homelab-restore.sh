#!/usr/bin/env bash
# Restores one service's encrypted backup into a NEW volume, never the volume it was taken from. Wrapper over deploy/volume-restore.sh.
#
#   HOMELAB_PASSPHRASE_FILE=<file> deploy/homelab/backup/homelab-restore.sh <service> <backup.tgz.enc> <new-volume-name>
#
# Refuses a target that is any volume named in volumes.tsv (the live data of any service), a name any HOMELAB_*/UPTIME_KUMA_* variable
# currently points a service at, or a volume that already exists. Nothing is overwritten or removed. Afterwards it prints how to point
# the service at the restored copy (each service's README has the variable); the old volume stays.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
die() { echo "homelab-restore.sh: $*" >&2; exit 1; }
[[ $# -eq 3 ]] || die "usage: homelab-restore.sh <service> <backup.tgz.enc> <new-volume-name>"
svc=$1; backup=$2; new=$3
row=$(awk -F'\t' -v s="$svc" '$1==s' "$here/volumes.tsv") || true
[[ -n $row ]] || die "unknown service '$svc'"
src=$(cut -f2 <<<"$row"); owner=$(cut -f3 <<<"$row")
[[ $backup == *.tgz.enc ]] || die "only encrypted backups (.tgz.enc) are restored by this wrapper"
while IFS=$'\t' read -r _ v _; do
  [[ $v == "$new" ]] && die "'$new' is the live data volume of a homelab service ($v); a restore never targets it. Choose a new name."
done < <(grep -v '^#' "$here/volumes.tsv")
for var in JELLYFIN_CONFIG_VOLUME HOMELAB_N8N_DATA_VOLUME HOMELAB_ADGUARD_DATA_VOLUME UPTIME_KUMA_DATA_VOLUME HOMELAB_NTFY_DATA_VOLUME MC_DATA_VOLUME; do
  [[ -z ${!var:-} || ${!var} != "$new" ]] || die "'$new' is what \$$var points a service at right now; a restore never targets it."
done
[[ -z ${HOMELAB_PASSPHRASE_FILE:-} ]] || export MC_BACKUP_PASSPHRASE_FILE=$HOMELAB_PASSPHRASE_FILE
export MC_DATA_VOLUME=$src MC_RESTORE_OWNER=$owner
bash "$here/../../volume-restore.sh" "$backup" "$new"
echo
echo "NOTE: the \"Next\" steps printed above are Mission Control's. For $svc, point the service at the restored volume with the variable in deploy/homelab/$svc/README.md (\"Restore\"); the live volume $src is untouched."
