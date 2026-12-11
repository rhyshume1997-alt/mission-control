#!/usr/bin/env bash
# Read-only inspection of the homelab host (the Lenovo). The owner runs it over SSH; it changes nothing.
#
#   ssh <lenovo> 'bash -s' < deploy/homelab/inspect-lenovo.sh > lenovo-inspection.txt
#   or on the host:  bash deploy/homelab/inspect-lenovo.sh > lenovo-inspection.txt
#
# It prints: CPU and model, RAM, swap, disk use per filesystem, kernel, Docker version and a few info fields, running containers
# with memory use and limits, Docker networks, listening TCP ports (no process names), Tailscale status (this machine only)
# and whether /dev/dri exists for Quick Sync. Last comes a "FACTS" block of key=value lines that check-fits.sh reads.
#
# It does not run sudo, write, move, remove, start, stop, install or configure anything, and it prints no environment
# variables, container settings, secrets, keys or logs. Commands that are missing or refused print "not available" and the
# script carries on. Paste the output back; it holds hostnames and addresses of your own machine, so read it first.
set -u
export LC_ALL=C
have() { command -v "$1" >/dev/null 2>&1; }
section() { printf '\n== %s ==\n' "$1"; }
try() { "$@" 2>/dev/null || echo "(not available: $1)"; }

echo "Lenovo inspection (read-only), $(date -u +%Y-%m-%dT%H:%M:%SZ)"

section "Host and kernel"
try uname -srmo
[ -r /etc/os-release ] && sed -n 's/^PRETTY_NAME=//p' /etc/os-release | tr -d '"'
try uptime -p

section "CPU"
if have lscpu; then lscpu | grep -E '^(Model name|Architecture|CPU\(s\)|Thread|Core|Socket|Flags)' | grep -v '^Flags' ; else grep -m1 'model name' /proc/cpuinfo; fi
echo "logical_cpus=$(nproc 2>/dev/null || echo unknown)"

section "Memory and swap"
try free -m
section "Disk use per filesystem"
try df -hT -x tmpfs -x devtmpfs -x squashfs -x overlay

section "Quick Sync (Intel GPU render device)"
if [ -d /dev/dri ]; then ls -l /dev/dri 2>/dev/null | sed 's/^/  /'; else echo "  /dev/dri: not present"; fi

section "Docker"
if have docker; then
  try docker --version
  docker info --format 'server_version={{.ServerVersion}} storage_driver={{.Driver}} cgroup={{.CgroupDriver}} root_dir={{.DockerRootDir}} containers={{.Containers}} running={{.ContainersRunning}} images={{.Images}} mem_total_bytes={{.MemTotal}} ncpu={{.NCPU}}' 2>/dev/null || echo "(docker info refused: run as a user in the docker group, or ask the owner to run it where Docker answers)"
  section "Running containers: memory use and limits"
  docker stats --no-stream --format 'table {{.Name}}\t{{.MemUsage}}\t{{.MemPerc}}\t{{.CPUPerc}}' 2>/dev/null || echo "(not available)"
  echo "-- configured limits (memory bytes, 0 = none; cpus; restart policy)"
  ids=$(docker ps -q 2>/dev/null)
  if [ -n "$ids" ]; then
    # shellcheck disable=SC2086
    docker inspect --format '{{.Name}} mem_limit={{.HostConfig.Memory}} cpus={{.HostConfig.NanoCpus}} restart={{.HostConfig.RestartPolicy.Name}} network_mode={{.HostConfig.NetworkMode}}' $ids 2>/dev/null
  else echo "(none running)"; fi
  section "Docker networks"
  try docker network ls --format '{{.Name}}\t{{.Driver}}\t{{.Scope}}'
  section "Docker volumes (names only)"
  try docker volume ls --format '{{.Name}}'
else echo "docker: not installed or not on PATH"; fi

section "Listening TCP ports (no process names)"
if have ss; then ss -tln 2>/dev/null; else echo "(ss not available)"; fi

section "Tailscale (this machine only)"
if have tailscale; then
  try tailscale ip -4
  try tailscale status --peers=false
else echo "tailscale: not installed or not on PATH"; fi

section "FACTS (read by check-fits.sh)"
mem_total=$(awk '/^MemTotal:/{print int($2/1024)}' /proc/meminfo 2>/dev/null)
mem_avail=$(awk '/^MemAvailable:/{print int($2/1024)}' /proc/meminfo 2>/dev/null)
swap_total=$(awk '/^SwapTotal:/{print int($2/1024)}' /proc/meminfo 2>/dev/null)
echo "mem_total_mb=${mem_total:-0}"
echo "mem_available_mb=${mem_avail:-0}"
echo "swap_total_mb=${swap_total:-0}"
echo "cpus=$(nproc 2>/dev/null || echo 0)"
# Container limits in MB. A limit of 0 means none: those containers are counted separately and check-fits.sh treats them as UNKNOWN. A Docker query that
# fails is reported as such (docker_info_ok / docker_inspect_ok = no), never as "no containers" and never as a fallback to the root filesystem.
lim=0; unl=0; info_ok=no; inspect_ok=no; droot=""
if have docker; then
  droot=$(docker info --format '{{.DockerRootDir}}' 2>/dev/null) && [ -n "$droot" ] && info_ok=yes
  if ids=$(docker ps -q 2>/dev/null); then
    if [ -z "$ids" ]; then inspect_ok=yes
    elif out=$(docker inspect --format '{{.HostConfig.Memory}}' $ids 2>/dev/null) && [ "$(printf '%s\n' "$out" | grep -c .)" -eq "$(printf '%s\n' "$ids" | grep -c .)" ]; then
      inspect_ok=yes
      for v in $out; do
        if [ "$v" -gt 0 ] 2>/dev/null; then lim=$((lim + v / 1048576)); else unl=$((unl + 1)); fi
      done
    fi
  fi
fi
echo "docker_present=$(have docker && echo yes || echo no)"
echo "docker_info_ok=$info_ok"
echo "docker_inspect_ok=$inspect_ok"
echo "running_container_mem_limits_mb=$lim"
echo "running_containers_without_limit=$unl"
# Disk: the filesystem holding Docker's data. Only trusted when Docker itself named its root (docker_disk_from_docker_root=yes).
if [ "$info_ok" = yes ] && [ -d "$droot" ]; then from_docker=yes; else from_docker=no; droot=/; fi
echo "docker_disk_from_docker_root=$from_docker"
df -Pm "$droot" 2>/dev/null | awk 'NR==2{printf "docker_disk_total_mb=%d\ndocker_disk_used_mb=%d\ndocker_disk_free_mb=%d\n",$2,$3,$4}'
if [ -n "${JELLYFIN_MEDIA_DIR:-}" ] && [ -d "$JELLYFIN_MEDIA_DIR" ]; then
  df -Pm "$JELLYFIN_MEDIA_DIR" 2>/dev/null | awk 'NR==2{printf "media_disk_total_mb=%d\nmedia_disk_used_mb=%d\nmedia_disk_free_mb=%d\n",$2,$3,$4}'
fi
if [ -e /dev/dri/renderD128 ]; then echo "dri_render_device=yes"; else echo "dri_render_device=no"; fi
echo "tailscale_present=$(have tailscale && echo yes || echo no)"
echo "END"
