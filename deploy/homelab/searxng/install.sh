#!/usr/bin/env bash
# Installs SearXNG (private metasearch) on the Lenovo from compose.yml beside this script, then proves it is up, pinned
# and private. Run it yourself from the repository folder:
#
#   sudo HOMELAB_SEARXNG_TAILNET_HOST=<lenovo>.<tailnet>.ts.net deploy/homelab/searxng/install.sh
#                      install (or re-check) and verify; nothing is published. The tailnet name is remembered.
#   sudo deploy/homelab/searxng/install.sh --serve   publish to your tailnet only, at https://<lenovo>:7443
#   sudo deploy/homelab/searxng/install.sh --stop    stop it; the container and network are kept
#
# SearXNG has no accounts, so there is nothing for you to create: access is the tailnet alone (README.md).
# The secret key: a first install generates it from the kernel's random source and writes it into
# /etc/homelab-searxng/settings.yml (folder 0700 root; file 0400, readable by SearXNG's user only). It is never printed,
# never an argument, never an environment line, and never replaced: a later run reuses it.
# Everything shared with the other homelab installers (labels, locking, Serve handling, checks) is in ../lib.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
SVC=searxng
HOST_PORT=8888
SERVE_PORT=7443 # taken: Mission Control 443, Kuma 3443, Jellyfin 8920, n8n 5443, AdGuard 4443, Umami 6443
HEALTH_PATH=/healthz
HEALTH_MATCH=""
WAIT_SECONDS=120
EXTRA_FLAGS=""
RUN_UID=10062
IMAGES=("$(grep -oE 'searxng/searxng:[^ ]+@sha256:[0-9a-f]{64}' "$here/compose.yml" | head -1)")
CONTAINERS=(
  "searxng|10062:10062|8080/tcp=127.0.0.1:8888|bind:/etc/searxng/settings.yml,tmpfs:/tmp,tmpfs:/etc/searxng,tmpfs:/var/cache/searxng|yes|searxng_searxng||SEARXNG_SECRET,SEARXNG_SETTINGS_PATH_SECRET"
)
NETWORKS=("searxng_searxng|no|searxng")
[ -n "${IMAGES[0]}" ] || { echo "STOPPED: compose.yml names no pinned image; nothing was changed." >&2; exit 1; }
. "$here/../lib/homelab-lib.sh"

svc_prepare() {
  uid_is_free "$RUN_UID"
  ( umask 077; mkdir -p "$state_dir" ) || fail "could not make $state_dir."
  chmod 700 "$state_dir"
  private "$state_dir" 700
  local f="$state_dir/settings.yml" key="" host="" line new_host tpl url out
  rm -f "$f.new"
  if [ -e "$f" ]; then
    secret_file_ok "$f" "$RUN_UID"
    while IFS= read -r line || [ -n "$line" ]; do
      case "$line" in
        *secret_key:*) key="${line#*\"}"; key="${key%%\"*}" ;;
        *base_url:*) host="${line#*https://}"; host="${host%%:*}" ;;
      esac
    done < "$f"
    [[ $key =~ ^[0-9a-f]{64}$ ]] || fail "$f holds no usable secret key; nothing was changed. Remove it yourself to start afresh (nothing else depends on the key)."
  fi
  new_host="${HOMELAB_SEARXNG_TAILNET_HOST:-$host}"
  [ -n "$new_host" ] || fail "say the Lenovo's tailnet name, for example: sudo HOMELAB_SEARXNG_TAILNET_HOST=<lenovo>.<tailnet>.ts.net $0 (the host in Mission Control's address, ending in .ts.net). Nothing was changed."
  [[ $new_host =~ ^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)*\.ts\.net$ ]] \
    || fail "'$new_host' is not a tailnet name (lower case, ending in .ts.net); nothing was changed."
  if [ ! -e "$f" ] || [ "$host" != "$new_host" ]; then
    if [ -z "$key" ]; then key="$(gen_hex32)"; say "Secret key: generated (never printed)."; else say "Settings: rewritten for $new_host with the same secret key."; fi
    [ -f "$here/settings.yml.template" ] || fail "settings.yml.template is missing; nothing was changed."
    tpl="$(cat "$here/settings.yml.template")"
    url="https://$new_host:$SERVE_PORT/"
    out="${tpl//__SECRET_KEY__/$key}"
    out="${out//__BASE_URL__/$url}"
    # Validated before it is written: no placeholder left, and exactly one well-formed key line.
    [[ $out != *__SECRET_KEY__* && $out != *__BASE_URL__* ]] || fail "the settings template was not filled in; nothing was changed."
    [ "$(grep -c 'secret_key: "[0-9a-f]\{64\}"' <<<"$out")" -eq 1 ] || fail "the generated settings do not hold exactly one secret key; nothing was changed."
    grep -q '^  limiter: false$' <<<"$out" && grep -q '^  public_instance: false$' <<<"$out" || fail "the settings do not keep the limiter and public-instance features off; nothing was changed."
    write_file_owned "$f" "$RUN_UID" 400 out
    out=""; key=""
  fi
  secret_file_ok "$f" "$RUN_UID"
  say "Settings and secret key: $f, readable by SearXNG's user only (0400), never in an environment line."
  export HOMELAB_SEARXNG_STATE_DIR="$state_dir"
}
svc_before_start() { :; }
svc_after_health() { :; }
svc_serve_gate() { :; }
svc_done_message() {
  say "Done. Open it from the desktop through 'ssh -L 8888:127.0.0.1:8888 <lenovo>' at http://localhost:8888 to try it, then run with --serve."
  say "Then add the Uptime Kuma monitor (README.md)."
}
homelab_main "$@"
