#!/usr/bin/env bash
# Owner step (sudo): switches on Sys's list of tailnet devices in the installed Ubuntu collector.
# Copies transport.py and sys_sources.py from this checkout, adds "sysSources" to collector.json in place (the token is
# neither shown nor copied) and restarts the collector. If anything fails, everything is put back.
# Listening ports stay off: Tailscale opens new random ports, which would be reported as unknown again and again.
#   sudo bash deploy/enable-sys-ubuntu.sh         switch on
#   sudo bash deploy/enable-sys-ubuntu.sh --off   remove the setting again
set -euo pipefail
[[ $EUID == 0 ]] || { echo "Run it with sudo." >&2; exit 2; }
[[ $# == 0 || ( $# == 1 && $1 == --off ) ]] || { echo "Usage: sudo bash $0 [--off]" >&2; exit 2; }
SRC=$(cd -- "$(dirname -- "$0")/../collectors" && pwd)
OPT=/opt/mission-collector CFG=/etc/mission-collector/collector.json UNIT=mission-collector.service SETTLE=${SETTLE:-20}
for f in "$SRC/transport.py" "$SRC/sys_sources.py" "$OPT/transport.py" "$CFG"; do [[ -f $f ]] || { echo "Missing: $f. Nothing was changed." >&2; exit 1; }; done

section() { # section on|off: edits collector.json atomically, keeping its owner and mode
  python3 -I - "$CFG" "$1" <<'PY'
import json, os, sys, tempfile
path, want = sys.argv[1:]
with open(path, encoding="utf-8") as f:
    data = json.load(f)
if not isinstance(data, dict) or not data.get("token"):
    sys.exit("collector.json is not the expected shape")
data.pop("sysSources", None)
if want == "on":
    data["sysSources"] = {"intervalSec": 300, "tailnet": True, "listeningPorts": False}
st = os.stat(path)
fd, tmp = tempfile.mkstemp(dir=os.path.dirname(path))
try:
    with os.fdopen(fd, "w", encoding="utf-8") as f:
        json.dump(data, f, indent=2); f.write("\n")
    os.chown(tmp, st.st_uid, st.st_gid); os.chmod(tmp, st.st_mode & 0o777); os.replace(tmp, path)
except BaseException:
    os.unlink(tmp); raise
PY
}
settled() { sleep "$SETTLE"; systemctl is-active --quiet "$UNIT" && [[ $(systemctl show -p NRestarts --value "$UNIT") == 0 ]]; }
restart() { systemctl reset-failed "$UNIT" 2>/dev/null || true; systemctl restart "$UNIT"; }

if [[ ${1:-} == --off ]]; then
  section off; restart; settled || { echo "STOPPED: the collector is not running."; exit 1; }
  echo HOMELAB-SECURITY-OFF; exit 0
fi

KEEP=$(mktemp -d); had_sources=no
cp -p "$OPT/transport.py" "$KEEP/"; [[ -f $OPT/sys_sources.py ]] && { cp -p "$OPT/sys_sources.py" "$KEEP/"; had_sources=yes; }
undo() {
  trap - ERR
  echo "STOPPED: putting everything back."
  cp -p "$KEEP/transport.py" "$OPT/"
  if [[ $had_sources == yes ]]; then cp -p "$KEEP/sys_sources.py" "$OPT/"; else rm -f "$OPT/sys_sources.py"; fi
  section off || true; restart || echo "RESTART-FAILED"; rm -rf "$KEEP"; exit 1
}
trap undo ERR
install -m 0644 "$SRC/transport.py" "$SRC/sys_sources.py" "$OPT/"
echo "Reading the tailnet as the collector's own account..."
runuser -u mission-collector -- python3 -B -c 'import sys; sys.path.insert(0, sys.argv[1])
import sys_sources; r = sys_sources.read_tailnet(); print(r["state"], len(r["devices"]), "devices"); sys.exit(r["state"] != "ok")' "$OPT"
section on
restart
echo "Restarted. Checking that it stays up ($SETTLE seconds)..."
settled
trap - ERR
rm -rf "$KEEP"
echo HOMELAB-SECURITY-ON
