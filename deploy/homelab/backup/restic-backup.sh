#!/usr/bin/env bash
# Versioned, encrypted, de-duplicated backups of homelab volumes with restic, run from a pinned container (nothing installed on the host).
# restic encrypts and authenticates everything it stores (AES-256 with Poly1305), so a tampered or wrong-key repository fails to open.
#
#   HOMELAB_RESTIC_PASSWORD_FILE=<file>  restic-backup.sh <repository-folder> <volume> [<volume>...]
#   HOMELAB_RESTIC_PASSWORD_FILE=<file>  restic-backup.sh --check <repository-folder>
#
# - The password is a file you keep OUTSIDE the repository folder (mode 600 or 400; refused if it is inside). It is mounted read-only into
#   the container as RESTIC_PASSWORD_FILE: it is never on a command line or in the environment.
# - Volumes are mounted READ-ONLY and must not be in use: stop the service first. There is no override. If Docker cannot answer the
#   "is anything using it?" question, the script stops: a failed query never counts as "nothing is running".
# - Every container runs with --network none: the repository is a local folder, so nothing here needs, or gets, a network.
# - The repository is created on first use. Existing snapshots are only ever added to: this script never runs forget, prune, rm or
#   anything that deletes a snapshot or a file. Retention is a separate, owner-approved decision.
# - Key recovery: lose the password and the repository cannot be opened by anyone. See docs/BACKUP-AND-RESTORE.md.
set -euo pipefail
IMAGE=${HOMELAB_RESTIC_IMAGE:-restic/restic:0.20.0@sha256:93999df80d4ac6cb148e82d2ef1fe6a81996f17ff535e772723538211b31555a}
die() { echo "restic-backup.sh: $*" >&2; exit 1; }
check=no; [[ ${1:-} == --check ]] && { check=yes; shift; }
[[ $# -ge 1 ]] || die "usage: restic-backup.sh <repository-folder> <volume>...   |   restic-backup.sh --check <repository-folder>"
repo=$1; shift
pw=${HOMELAB_RESTIC_PASSWORD_FILE:-}
[[ -n $pw && -f $pw && ! -L $pw ]] || die "set HOMELAB_RESTIC_PASSWORD_FILE to a regular file holding the repository password"
case "$(uname -s)" in MINGW*|MSYS*|CYGWIN*) ;; *) m=$(stat -c %a "$pw"); [[ $m == 600 || $m == 400 ]] || die "the password file must be mode 600 or 400 (it is $m)";; esac
[[ $(head -c 12 "$pw" | wc -c) -ge 12 ]] || die "the password must be at least 12 characters"
mkdir -p "$repo"; repo_abs=$(cd "$repo" && pwd -P); pw_abs=$(cd "$(dirname "$pw")" && pwd -P)/$(basename "$pw")
case "$pw_abs" in "$repo_abs"/*) die "the password file is inside the repository folder; keep it somewhere else";; esac
common=(--rm --network none --cap-drop ALL --security-opt no-new-privileges:true --memory 512m --pids-limit 256 -e RESTIC_REPOSITORY=/repo -e RESTIC_PASSWORD_FILE=/pw -e RESTIC_CACHE_DIR=/tmp/cache --tmpfs /tmp:size=256m -v "$repo":/repo -v "$pw":/pw:ro)
r() { docker run "${common[@]}" "$@"; }
# --check is the FULL integrity check (reads and verifies every stored data block). It is slow and is a different question from
# "does the password work?", which restic-restore.sh answers cheaply by opening the repository.
if [[ $check == yes ]]; then r "$IMAGE" check --read-data; exit $?; fi
[[ $# -ge 1 ]] || die "name at least one volume to back up"
mounts=()
for v in "$@"; do
  [[ $v =~ ^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$ ]] || die "invalid volume name: $v"
  docker volume inspect "$v" >/dev/null 2>&1 || die "volume $v does not exist"
  users=$(docker ps -q --filter "volume=$v") || die "docker ps failed, so I cannot tell whether $v is in use; nothing was backed up"
  [[ -z $users ]] || die "a container is using $v; stop the service first (there is no override)"
  mounts+=(-v "$v":/data/"$v":ro)
done
if [[ ! -f $repo/config ]]; then r "$IMAGE" init >/dev/null || die "could not create the repository"; echo "Created a new restic repository in $repo"; fi
# DAC_READ_SEARCH lets the container read files whatever their owner and mode; it can write nothing outside the repository mount.
r --cap-add DAC_READ_SEARCH "${mounts[@]}" "$IMAGE" backup --tag homelab --host homelab /data || die "restic backup failed; the repository was only appended to, not changed"
r "$IMAGE" snapshots --compact
echo "Done. Snapshots are only added. Check integrity with: restic-backup.sh --check $repo"
