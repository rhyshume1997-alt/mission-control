#!/usr/bin/env bash
# Installs Home Assistant on the Lenovo from compose.yml beside this script, with the smart meter reader already in it,
# then proves it is up, pinned and private. Run it yourself from the repository folder:
#
#   sudo deploy/homelab/home-assistant/install.sh
#                      install (or re-check, or update the meter reader) and verify; nothing is published. Open it at
#                      http://localhost:8123 through "ssh -L 8123:127.0.0.1:8123 <lenovo>" and make your account.
#   sudo deploy/homelab/home-assistant/install.sh --serve   publish to your tailnet only, at https://<lenovo>:8123.
#                      Refused until your account exists: until then, whoever opens the page first would own it.
#   sudo deploy/homelab/home-assistant/install.sh --stop    stop it; container, network, settings and history are kept
#
# It holds no secret of its own. Your account and Bright sign-in are typed into Home Assistant and stay in its volume.
# Everything shared with the other homelab installers (labels, locking, Serve handling, checks) is in ../lib.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
SVC=home-assistant
HOST_PORT=8123
SERVE_PORT=8123 # taken: Mission Control 443, Kuma 3443, Jellyfin 8920, n8n 5443, AdGuard 4443, Umami 6443, SearXNG 7443, Stirling 9443
HEALTH_PATH=/manifest.json
HEALTH_MATCH='Home Assistant'
WAIT_SECONDS=300
EXTRA_FLAGS=""
RUN_UID=10064
VOLUME=home-assistant_config
IMAGES=("$(grep -oE 'homeassistant/home-assistant:[^ ]+@sha256:[0-9a-f]{64}' "$here/compose.yml" | head -1)")
CONTAINERS=(
  "home-assistant|10064:10064|8123/tcp=127.0.0.1:8123|volume:/config,tmpfs:/tmp|yes|home-assistant_home-assistant||"
)
NETWORKS=("home-assistant_home-assistant|no|home-assistant")
[ -n "${IMAGES[0]}" ] || { echo "STOPPED: compose.yml names no pinned image; nothing was changed." >&2; exit 1; }
. "$here/../lib/homelab-lib.sh"

reader=""
owner_state=unknown
svc_prepare() {
  uid_is_free "$RUN_UID"
  [ ! -e "$state_dir" ] || private "$state_dir" 700
  [ -f "$here/config/configuration.yaml" ] && [ -f "$here/config/http.json" ] && [ -f "$here/custom_components/bright_meter/manifest.json" ] \
    || fail "the settings file or the smart meter reader is missing beside this script; nothing was changed."
}
svc_before_start() {
  # Two one-off containers of the same pinned image, with no network. The first hands the volume to Home Assistant's
  # user, with only the capabilities chown needs and never following a link. The second, as that user, puts the settings
  # files in place if there are none yet, and the meter reader if it differs. "nocopy" matters: without it Docker gives an
  # empty volume back to root each time it is mounted.
  docker run --rm --network none --user 0:0 --read-only --cap-drop ALL --cap-add CHOWN --cap-add DAC_READ_SEARCH \
    --security-opt no-new-privileges:true -v "$VOLUME":/config:nocopy --entrypoint chown "${IMAGES[0]}" -hR "$RUN_UID:$RUN_UID" /config >/dev/null \
    || fail "could not hand the settings volume to Home Assistant's user ($RUN_UID)."
  reader="$(docker run --rm --network none --user "$RUN_UID:$RUN_UID" --read-only --cap-drop ALL \
    --security-opt no-new-privileges:true -v "$VOLUME":/config:nocopy -v "$here/config":/src/config:ro -v "$here/custom_components":/src/cc:ro \
    --entrypoint sh "${IMAGES[0]}" -euc '
      umask 077
      [ -e /config/configuration.yaml ] || cat /src/config/configuration.yaml > /config/configuration.yaml
      mkdir -p /config/.storage
      [ -e /config/.storage/http ] || cat /src/config/http.json > /config/.storage/http
      new=/src/cc/bright_meter; old=/config/custom_components/bright_meter
      if diff -r -x __pycache__ "$new" "$old" >/dev/null 2>&1; then echo same; exit 0; fi
      mkdir -p /config/custom_components
      rm -rf "$old"
      cp -r "$new" "$old"
      find "$old" -type d -exec chmod 700 {} + ; find "$old" -type f -exec chmod 600 {} +
      echo changed')" || fail "could not put the settings and the smart meter reader in place."
  say "Settings and smart meter reader: in place in the volume $VOLUME."
  # Home Assistant only reads the reader when it starts, so one that is already running is stopped here and started next.
  local id
  if [ "$reader" = changed ]; then
    for id in $(running_owned); do docker stop "$id" >/dev/null || fail "could not restart it to load the new meter reader."; done
  fi
}
svc_after_health() {
  local body code
  # Tailscale Serve adds this header. Home Assistant answers 400 if it does not trust where the request came from.
  code="$(curl -s --max-time 10 -o /dev/null -w '%{http_code}' -H 'X-Forwarded-For: 100.64.0.1' -H 'X-Forwarded-Proto: https' "http://127.0.0.1:$HOST_PORT/manifest.json" || true)"
  [ "$code" = 200 ] || fail "it refuses requests passed on by Tailscale Serve (HTTP ${code:-none}). Check its trusted proxies (README.md, \"If --serve is refused\")."
  # Once every first-run step is done this page is gone (404). Before that it lists the steps.
  body="$work/onboarding"
  code="$(curl -s --max-time 10 -o "$body" -w '%{http_code}' "http://127.0.0.1:$HOST_PORT/api/onboarding" || true)"
  if [ "$code" = 404 ]; then owner_state=made
  elif [ "$code" = 200 ] && grep -qE '"step": ?"user", ?"done": ?true' "$body"; then owner_state=made
  elif [ "$code" = 200 ] && grep -qE '"step": ?"user", ?"done": ?false' "$body"; then owner_state=none
  fi
  case "$owner_state" in
    made) say "Your account: it exists." ;;
    none) say "Your account: NOT MADE YET. --serve is refused until you make it." ;;
    *) say "Your account: could not tell whether it exists (HTTP ${code:-none})." ;;
  esac
}
svc_serve_gate() {
  case "$owner_state" in
    made) : ;;
    none) fail "you have not made your Home Assistant account yet, so the first person to open the page would own it. Make it at http://localhost:$HOST_PORT through 'ssh -L 8123:127.0.0.1:8123 <lenovo>', then run --serve again. Not published." ;;
    *) fail "could not confirm that your Home Assistant account exists. Not published." ;;
  esac
}
svc_done_message() {
  if [ "$owner_state" != made ]; then
    say "Done. Next: open http://localhost:$HOST_PORT through 'ssh -L 8123:127.0.0.1:8123 <lenovo>' and make your account. Then run with --serve."
  elif [ "${1:-}" = "--serve" ]; then
    say "Done. Next: in Home Assistant, Settings > Devices & services > Add integration > \"Bright smart meter\" (README.md, step 5)."
  else
    say "Done. Run with --serve to reach it from your tablet."
  fi
}
homelab_main "$@"
