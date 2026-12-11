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
vol=$(cut -f2 <<<"$row"); project=$(cut -f4 <<<"$row"); mount=$(cut -f5 <<<"$row")
# Resolve the volume the service REALLY uses (its containers' mount at <mount>), never trust the table or a variable alone. If Docker
# cannot answer, there are no containers, the containers disagree with each other, the mount is not a named volume, or it is not the
# volume in volumes.tsv, refuse: a backup of the wrong volume looks exactly like a good one.
cids=$(docker ps -aq --filter "label=com.docker.compose.project=$project") || die "docker ps failed; I cannot tell which volume '$svc' uses. Nothing was backed up."
[[ -n $cids ]] || die "no container of the '$project' compose project exists, so I cannot confirm which volume '$svc' uses. Nothing was backed up."
actual=""
for c in $cids; do
  m=$(docker inspect --format "{{range .Mounts}}{{if eq .Destination \"$mount\"}}{{.Type}} {{.Name}}{{end}}{{end}}" "$c") || die "docker inspect failed for a '$project' container; nothing was backed up."
  [[ -n $m ]] || continue
  [[ -z $actual || $actual == "$m" ]] || die "the '$project' containers mount different things at $mount ('$actual' and '$m'); refusing."
  actual=$m
done
[[ -n $actual ]] || die "no '$project' container mounts anything at $mount; refusing to guess."
[[ ${actual%% *} == volume ]] || die "the service keeps $mount in a ${actual%% *} mount, not a named Docker volume; refusing (volumes.tsv says $vol)."
[[ ${actual#* } == "$vol" ]] || die "volumes.tsv says '$svc' uses volume '$vol' but its containers mount '${actual#* }' at $mount. Fix the table or the service first; nothing was backed up."
[[ -z ${HOMELAB_PASSPHRASE_FILE:-} ]] || export MC_BACKUP_PASSPHRASE_FILE=$HOMELAB_PASSPHRASE_FILE
export MC_BACKUP_ENCRYPT=required MC_DATA_VOLUME=$vol
dest=${2:-${HOMELAB_BACKUP_DIR:-$HOME/homelab-backups}/$svc}
exec bash "$here/../../volume-backup.sh" "$dest"
