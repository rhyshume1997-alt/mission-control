#!/usr/bin/env bash
# "Fits on the Lenovo?" check. Reads the output of inspect-lenovo.sh and refuses to enable services that would push the
# machine past 80% of RAM or 85% of the Docker disk. It only reads files; it changes nothing and talks to nothing.
#
#   deploy/homelab/check-fits.sh <inspection.txt> <service>... | all
#
# Rules (worst case, so the answer is safe rather than hopeful):
#   RAM:  (RAM in use now + the mem_limit of every service asked for) / total RAM must be at most 80%.
#         "In use now" is total minus available, so services already running are already counted; do not ask about them again.
#   Disk: (Docker disk used now + the disk estimate of every service asked for) / total must be at most 85%.
#   Jellyfin also needs its media disk reported (set JELLYFIN_MEDIA_DIR when running the inspection) to be under 85% used.
# Exit 0: fits. Exit 1: refused (nothing should be enabled). Exit 2: bad or incomplete input, which is also a refusal.
# The budget is deploy/homelab/resource-budget.tsv; its disk numbers are estimates until measured.
set -u
here=$(cd "$(dirname "$0")" && pwd)
budget=${HOMELAB_BUDGET:-$here/resource-budget.tsv}
RAM_MAX=${HOMELAB_RAM_MAX_PCT:-80}; DISK_MAX=${HOMELAB_DISK_MAX_PCT:-85}
die() { echo "REFUSED: $*" >&2; exit 2; }
[ $# -ge 2 ] || die "usage: check-fits.sh INSPECTION-FILE SERVICE... (or all)"
file=$1; shift
[ -f "$file" ] || die "$file is not a file"
fact() { sed -n "s/^$1=\\([0-9][0-9]*\\)\$/\\1/p" "$file" | tail -n1; }
need() { local v; v=$(fact "$1"); [ -n "$v" ] || die "the inspection has no $1 (run inspect-lenovo.sh on the Lenovo, not elsewhere)"; echo "$v"; }
mem_total=$(need mem_total_mb); mem_avail=$(need mem_available_mb)
disk_total=$(need docker_disk_total_mb); disk_used=$(need docker_disk_used_mb)
[ "$mem_total" -gt 0 ] && [ "$mem_avail" -gt 0 ] || die "RAM figures are zero: this does not look like a Linux host"
[ "$disk_total" -gt 0 ] || die "disk size is zero"
[ -f "$budget" ] || die "budget file $budget missing"
if [ "$1" = all ]; then set -- $(grep -v '^#' "$budget" | cut -f1); fi
mem_add=0; disk_add=0; names=""
for s in "$@"; do
  row=$(grep -v '^#' "$budget" | awk -F'\t' -v s="$s" '$1==s{print}')
  [ -n "$row" ] || die "unknown service '$s' (known: $(grep -v '^#' "$budget" | cut -f1 | tr '\n' ' '))"
  m=$(cut -f2 <<<"$row"); d=$(cut -f4 <<<"$row")
  mem_add=$((mem_add + m)); disk_add=$((disk_add + d)); names="$names $s"
done
mem_used=$((mem_total - mem_avail))
mem_after=$((mem_used + mem_add)); disk_after=$((disk_used + disk_add))
mem_pct=$((mem_after * 100 / mem_total)); disk_pct=$((disk_after * 100 / disk_total))
echo "Services asked for:$names"
printf 'RAM : %d MB in use now + %d MB limits = %d of %d MB = %d%% (limit %d%%)\n' "$mem_used" "$mem_add" "$mem_after" "$mem_total" "$mem_pct" "$RAM_MAX"
printf 'Disk: %d MB used now + %d MB estimated = %d of %d MB = %d%% (limit %d%%)\n' "$disk_used" "$disk_add" "$disk_after" "$disk_total" "$disk_pct" "$DISK_MAX"
refuse=0
[ $((mem_after * 100)) -le $((mem_total * RAM_MAX)) ] || { echo "REFUSED: RAM would pass ${RAM_MAX}%."; refuse=1; }
[ $((disk_after * 100)) -le $((disk_total * DISK_MAX)) ] || { echo "REFUSED: disk would pass ${DISK_MAX}%."; refuse=1; }
case " $names " in *" jellyfin "*)
  mt=$(fact media_disk_total_mb); mu=$(fact media_disk_used_mb)
  if [ -z "$mt" ] || [ "$mt" -eq 0 ]; then echo "REFUSED: Jellyfin needs the media disk reported (run the inspection with JELLYFIN_MEDIA_DIR set)."; refuse=1
  elif [ $((mu * 100)) -gt $((mt * DISK_MAX)) ]; then echo "REFUSED: the media disk is already past ${DISK_MAX}%."; refuse=1; fi;;
esac
case " $names " in *" jellyfin "*) [ "$(fact cpus)" -ge 2 ] 2>/dev/null || { echo "REFUSED: Jellyfin is limited to 2 CPUs and the host reports fewer."; refuse=1; };; esac
[ "$refuse" -eq 0 ] && echo "FITS: nothing here is enabled by this check; install each service on its own." || exit 1
