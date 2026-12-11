#!/usr/bin/env bash
# "Fits on the Lenovo?" check. Reads the output of inspect-lenovo.sh and refuses to enable services that would push the
# machine past 80% of RAM or 85% of the Docker disk. It only reads files; it changes nothing and talks to nothing.
#
#   deploy/homelab/check-fits.sh <inspection.txt> <service>... | all
#
# Rules (worst case, so the answer is safe rather than hopeful). Two separate memory estimates, both must pass:
#   RAM, current usage:   (RAM in use now + the mem_limit of every service asked for) / total RAM <= 80%.
#                         "In use now" is total minus available, so services already running are counted by what they use; do not ask about them again.
#   RAM, capacity budget: (the memory LIMITS of every container already running + the mem_limit of every service asked for) / total RAM <= 80%.
#                         This is what the machine would have to carry if every container reached its limit. A running container with NO limit makes the
#                         capacity unknown, so it is refused unless you say how much to assume for each one (HOMELAB_ASSUME_UNLIMITED_MB).
#   Disk: (Docker disk used now + the disk estimate of every service asked for) / total must be at most 85%.
#   Jellyfin also needs its media disk reported (set JELLYFIN_MEDIA_DIR when running the inspection) to be under 85% used.
# Refused as bad input (exit 2), never certified: a missing fact; facts that contradict each other (available RAM above total, used disk above
# capacity); Docker not present, or a Docker query that failed during the inspection (a failed query is NOT "no containers"), or a disk figure
# that did not come from Docker's own data folder (it must not fall back to the root filesystem).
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
[ "$mem_avail" -le "$mem_total" ] || die "inconsistent inspection: available RAM ($mem_avail MB) is more than total RAM ($mem_total MB)"
[ "$disk_used" -le "$disk_total" ] || die "inconsistent inspection: Docker disk used ($disk_used MB) is more than its capacity ($disk_total MB)"
txt() { sed -n "s/^$1=\\(yes\\|no\\)\$/\\1/p" "$file" | tail -n1; }
[ "$(txt docker_present)" = yes ] || die "the inspection says Docker is not present (or does not say), so the existing containers' limits are unknown"
[ "$(txt docker_info_ok)" = yes ] || die "the inspection could not query Docker (its info query failed), so nothing can be certified"
[ "$(txt docker_inspect_ok)" = yes ] || die "the inspection could not list and inspect the running containers, so their limits are unknown (a failed query is not 'no containers')"
[ "$(txt docker_disk_from_docker_root)" = yes ] || die "the disk figure did not come from Docker's own data folder (it fell back to the root filesystem), so nothing can be certified"
lim_now=$(fact running_container_mem_limits_mb); unl_now=$(fact running_containers_without_limit)
[ -n "$lim_now" ] && [ -n "$unl_now" ] || die "the inspection has no running_container_mem_limits_mb / running_containers_without_limit (run inspect-lenovo.sh on the Lenovo, not elsewhere)"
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
assume=${HOMELAB_ASSUME_UNLIMITED_MB:-}
case "$assume" in ""|*[!0-9]*) [ -z "$assume" ] || die "HOMELAB_ASSUME_UNLIMITED_MB must be a whole number of MB";; esac
cap_known=1; cap_base=$lim_now
if [ "$unl_now" -gt 0 ]; then
  if [ -n "$assume" ]; then cap_base=$((lim_now + unl_now * assume)); else cap_known=0; fi
fi
cap_after=$((cap_base + mem_add))
mem_pct=$((mem_after * 100 / mem_total)); disk_pct=$((disk_after * 100 / disk_total))
echo "Services asked for:$names"
printf 'RAM, current usage : %d MB in use now + %d MB limits = %d of %d MB = %d%% (limit %d%%)\n' "$mem_used" "$mem_add" "$mem_after" "$mem_total" "$mem_pct" "$RAM_MAX"
if [ "$cap_known" -eq 1 ]; then
  printf 'RAM, capacity budget: %d MB of limits already running (%d containers without a limit%s) + %d MB = %d of %d MB = %d%% (limit %d%%)\n' "$cap_base" "$unl_now" "$([ "$unl_now" -gt 0 ] && echo ", each assumed $assume MB")" "$mem_add" "$cap_after" "$mem_total" "$((cap_after * 100 / mem_total))" "$RAM_MAX"
else
  printf 'RAM, capacity budget: UNKNOWN: %d running container(s) have no memory limit (the others hold %d MB of limits)\n' "$unl_now" "$lim_now"
fi
printf 'Disk: %d MB used now + %d MB estimated = %d of %d MB = %d%% (limit %d%%)\n' "$disk_used" "$disk_add" "$disk_after" "$disk_total" "$disk_pct" "$DISK_MAX"
refuse=0
[ $((mem_after * 100)) -le $((mem_total * RAM_MAX)) ] || { echo "REFUSED: RAM (current usage) would pass ${RAM_MAX}%."; refuse=1; }
if [ "$cap_known" -eq 0 ]; then echo "REFUSED: $unl_now running container(s) have no memory limit, so the capacity budget is unknown. Give them limits, or set HOMELAB_ASSUME_UNLIMITED_MB to a figure you accept for each."; refuse=1
elif [ $((cap_after * 100)) -gt $((mem_total * RAM_MAX)) ]; then echo "REFUSED: RAM (capacity budget: every container at its limit) would pass ${RAM_MAX}%."; refuse=1; fi
[ $((disk_after * 100)) -le $((disk_total * DISK_MAX)) ] || { echo "REFUSED: disk would pass ${DISK_MAX}%."; refuse=1; }
case " $names " in *" jellyfin "*)
  mt=$(fact media_disk_total_mb); mu=$(fact media_disk_used_mb)
  if [ -z "$mt" ] || [ "$mt" -eq 0 ]; then echo "REFUSED: Jellyfin needs the media disk reported (run the inspection with JELLYFIN_MEDIA_DIR set)."; refuse=1
  elif [ $((mu * 100)) -gt $((mt * DISK_MAX)) ]; then echo "REFUSED: the media disk is already past ${DISK_MAX}%."; refuse=1; fi;;
esac
case " $names " in *" jellyfin "*) [ "$(fact cpus)" -ge 2 ] 2>/dev/null || { echo "REFUSED: Jellyfin is limited to 2 CPUs and the host reports fewer."; refuse=1; };; esac
[ "$refuse" -eq 0 ] && echo "FITS: nothing here is enabled by this check; install each service on its own." || exit 1
