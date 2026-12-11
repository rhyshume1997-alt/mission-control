#!/usr/bin/env bash
# Checks that volumes made by a restore are COMPLETE, using the guard in THIS (current) release. Run it before pointing an OLDER release's installer
# at a restored volume (a rollback): an older installer does not know the restore state and would start on a half-restored volume.
#
#   deploy/restore-check.sh <volume> [<volume>...]
#
# Exit 0 only if every volume is either not made by a restore, or recorded as complete. Any Docker failure, missing or untrusted state is a refusal.
# Changes nothing.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
die() { echo "restore-check.sh: $*" >&2; exit 1; }
[[ $# -ge 1 ]] || die "usage: restore-check.sh <volume> [<volume>...]"
. "$here/restore-guard.sh"
for v in "$@"; do
  [[ $v =~ ^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$ ]] || die "invalid volume name '$v'"
  rg_usable "$v" || die "$v is NOT usable. Do not start any release's installer on it."
  echo "$v: usable (not made by a restore, or recorded as complete)."
done
