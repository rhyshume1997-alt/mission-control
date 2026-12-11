#!/usr/bin/env bash
# Restores a restic snapshot into a NEW, empty volume. Never into a volume that exists, and never into a live homelab volume.
#
#   HOMELAB_RESTIC_PASSWORD_FILE=<file>  restic-restore.sh <repository-folder> <snapshot-id|latest> <source-volume-name> <new-volume-name>
#
# <source-volume-name> picks which volume's files to take from the snapshot (restic stored them under /data/<volume>). The new volume holds
# a copy of exactly that folder, with the original owners and modes. Wrong password or a damaged repository: restic refuses and the new
# volume is not created. Nothing existing is overwritten or deleted; if the restore fails part-way the new volume is left for you to inspect
# (remove it by hand with docker volume rm). Restore STATE is kept outside the volume (deploy/restore-guard.sh: a label with a per-operation id on the
# volume, and a state file in /var/lib/homelab/restore-state): "incomplete" from creation, "complete" only as the very last step. Every installer
# refuses a volume that is not complete. The new volume must be created by this run and empty before anything is written; restores are serialised
# by a lock; a failed Docker query is a refusal.
# Opening the repository here proves the password works; it is not a full integrity check (that is: restic-backup.sh --check <repo>),
# though restic restore --verify does compare every restored file with the repository.
set -euo pipefail
IMAGE=${HOMELAB_RESTIC_IMAGE:-restic/restic:0.20.0@sha256:93999df80d4ac6cb148e82d2ef1fe6a81996f17ff535e772723538211b31555a}
die() { echo "restic-restore.sh: $*" >&2; exit 1; }
[[ $# -eq 4 ]] || die "usage: restic-restore.sh <repository-folder> <snapshot-id|latest> <source-volume-name> <new-volume-name>"
repo=$1; snap=$2; src=$3; new=$4
here=$(cd "$(dirname "$0")" && pwd)
source "$here/../../restore-guard.sh"
pw=${HOMELAB_RESTIC_PASSWORD_FILE:-}
[[ -n $pw && -f $pw && ! -L $pw ]] || die "set HOMELAB_RESTIC_PASSWORD_FILE to a regular file holding the repository password"
case "$(uname -s)" in MINGW*|MSYS*|CYGWIN*) ;; *) m=$(stat -c %a "$pw"); [[ $m == 600 || $m == 400 ]] || die "the password file must be mode 600 or 400 (it is $m)";; esac
[[ $(head -c 12 "$pw" | wc -c) -ge 12 ]] || die "the password must be at least 12 characters"
[[ -f $repo/config ]] || die "$repo is not a restic repository"
repo_abs=$(cd "$repo" && pwd -P); pw_abs=$(cd "$(dirname "$pw")" && pwd -P)/$(basename "$pw")
case "$pw_abs" in "$repo_abs"/*) die "the password file is inside the repository folder; keep it somewhere else";; esac
[[ $new =~ ^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$ && $src =~ ^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$ ]] || die "invalid volume name"
[[ $snap =~ ^([0-9a-f]{8,64}|latest)$ ]] || die "the snapshot must be 'latest' or a hexadecimal snapshot id"
[[ $new != "$src" ]] || die "the new volume must differ from the source volume ($src)"
while IFS=$'\t' read -r _ v _; do [[ $v == "$new" ]] && die "'$new' is the live data volume of a homelab service; choose a new name"; done < <(grep -v '^#' "$here/volumes.tsv")
# Open the repository and read the snapshot list FIRST: a wrong password or a damaged repository stops here, before anything is created.
docker run --rm --network none --cap-drop ALL --security-opt no-new-privileges:true --memory 512m -e RESTIC_REPOSITORY=/repo -e RESTIC_PASSWORD_FILE=/pw -e RESTIC_CACHE_DIR=/tmp/cache --tmpfs /tmp:size=256m -v "$repo":/repo:ro -v "$pw":/pw:ro "$IMAGE" cat config --no-lock >/dev/null 2>&1 || die "restic could not open the repository (wrong password, or the repository is damaged). Nothing was created."
rg_lock
rg_new_volume "$new" "$IMAGE" --entrypoint sh
# Restore into a staging folder inside the new volume whose name cannot collide with the files being restored, then lift them to the top. (The old
# plan restored under /restore/data and moved up, which collides when the source volume has its own top-level "data" folder.)
STAGE=.stage-$RG_OP
docker run --rm --network none --cap-drop ALL --cap-add CHOWN --cap-add FOWNER --cap-add DAC_OVERRIDE --security-opt no-new-privileges:true --memory 512m \
  -e RESTIC_REPOSITORY=/repo -e RESTIC_PASSWORD_FILE=/pw -e RESTIC_CACHE_DIR=/tmp/cache --tmpfs /tmp:size=256m \
  -v "$repo":/repo:ro -v "$pw":/pw:ro -v "$new":/restore "$IMAGE" restore "$snap" --no-lock --verify --target "/restore/$STAGE" --include "/data/$src" \
  || { rg_incomplete_notice "$new"; die "the restore failed part-way; $new is UNUSABLE (marked incomplete) and is left as it is for you to inspect"; }
docker run --rm --network none --cap-drop ALL --cap-add CHOWN --cap-add FOWNER --cap-add DAC_OVERRIDE --security-opt no-new-privileges:true --memory 64m \
  -v "$new":/restore --entrypoint sh "$IMAGE" -c 'cd "/restore/$2/data/$1" && n=0 && for f in * .[!.]* ..?*; do [ -e "$f" ] || [ -L "$f" ] || continue; mv "$f" /restore/ && n=$((n+1)); done; [ "$n" -ge 1 ] && rmdir "/restore/$2/data/$1" "/restore/$2/data" "/restore/$2"' sh "$src" "$STAGE" \
  || { rg_incomplete_notice "$new"; die "the files were restored but could not be moved to the top of $new; it is UNUSABLE (marked incomplete). They are under /$STAGE/data/$src inside it. Inspect before use."; }
rg_complete "$new"
echo "Restored the files of $src from snapshot $snap into the new volume $new, recorded as complete. Point the service at it with its README's restore variable; $src is untouched."
