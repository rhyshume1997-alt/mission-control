#!/usr/bin/env bash
# Installs Stirling PDF on the Lenovo from compose.yml beside this script, then proves it is up, pinned and private.
# Run it yourself from the repository folder:
#
#   sudo deploy/homelab/stirling-pdf/install.sh
#                      install (or re-check) and verify; nothing is published. Try it at http://localhost:8081 through
#                      "ssh -L 8081:127.0.0.1:8081 <lenovo>".
#   sudo deploy/homelab/stirling-pdf/install.sh --serve   publish to your tailnet only, at https://<lenovo>:9443
#   sudo deploy/homelab/stirling-pdf/install.sh --stop    stop it; the container, network and settings volume are kept
#
# It keeps no accounts and no secrets, so there is nothing to create: access is the tailnet alone (README.md).
# Everything shared with the other homelab installers (labels, locking, Serve handling, checks) is in ../lib.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
SVC=stirling-pdf
HOST_PORT=8081
SERVE_PORT=9443 # taken: Mission Control 443, Kuma 3443, Jellyfin 8920, n8n 5443, AdGuard 4443, Umami 6443, SearXNG 7443
HEALTH_PATH=/api/v1/info/status
HEALTH_MATCH='UP'
WAIT_SECONDS=240
EXTRA_FLAGS=""
RUN_UID=10063
IMAGES=("$(grep -oE 'stirlingtools/stirling-pdf:[^ ]+@sha256:[0-9a-f]{64}' "$here/compose.yml" | head -1)")
CONTAINERS=(
  "stirling-pdf|root|8080/tcp=127.0.0.1:8081|volume:/configs,tmpfs:/tmp,tmpfs:/storage,tmpfs:/pipeline,tmpfs:/customFiles,tmpfs:/logs,tmpfs:/home/stirlingpdfuser,tmpfs:/configs/heap_dumps|no|stirling-pdf_stirling-pdf|CHOWN,DAC_READ_SEARCH,FOWNER,SETGID,SETUID|"
)
NETWORKS=("stirling-pdf_stirling-pdf|no|stirling-pdf")
[ -n "${IMAGES[0]}" ] || { echo "STOPPED: compose.yml names no pinned image; nothing was changed." >&2; exit 1; }
. "$here/../lib/homelab-lib.sh"

svc_prepare() {
  uid_is_free "$RUN_UID"
  # No secrets here; the state folder only exists so the installers all look alike and the lock/records have a home.
  [ ! -e "$state_dir" ] || private "$state_dir" 700
}
svc_before_start() { :; }
svc_after_health() {
  # Stirling's start script begins as root and then runs Java as PUID. Prove the Java process is the unprivileged id.
  local id table
  id="$(docker ps -q --filter "$(label_filter)")" || fail "Docker did not answer."
  # Docker needs the pid column to answer at all; the checks below read uid (2nd) and the command (3rd).
  table="$(docker top "$id" -eo pid,uid,args)" || unsafe_stop "could not list the processes inside it (docker top failed)"
  grep -q 'java' <<<"$table" || unsafe_stop "no Java process found inside it"
  if awk '$3 ~ /java/ && $2 != "'"$RUN_UID"'" {bad=1} END{exit !bad}' <<<"$table"; then
    unsafe_stop "its Java process does not run as the unprivileged id $RUN_UID"
  fi
  say "Stirling's Java process runs as the unprivileged id $RUN_UID (no account on this machine); the start script's root part has ended."
}
svc_serve_gate() { :; }
svc_done_message() {
  say "Done. Try it at http://localhost:8081 through 'ssh -L 8081:127.0.0.1:8081 <lenovo>', then run with --serve."
  say "Then add the Uptime Kuma monitor, and run the checks under \"Measurements\" in README.md (telemetry in particular)."
}
homelab_main "$@"
