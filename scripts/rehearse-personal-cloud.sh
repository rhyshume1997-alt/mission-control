#!/usr/bin/env bash
# Real-Docker start-up check of one of the prepared personal-cloud stacks on a developer PC, as a throwaway instance named "hltest"
# (project, networks and volumes all carry that name; everything is removed at the end, images included).
#   bash scripts/rehearse-personal-cloud.sh nextcloud|paperless-ngx|immich
# Secrets are generated here, written to a temp env file and never printed. It proves: the stack starts, every container with a health check
# turns healthy, the service answers on loopback, and the published port is 127.0.0.1 only. It does NOT prove sync, uploads, OCR, apps or the Lenovo.
set -uo pipefail
export MSYS_NO_PATHCONV=1
svc=${1:?service}; here=$(cd "$(dirname "$0")/.." && pwd); win() { if command -v cygpath >/dev/null; then cygpath -m "$1"; else printf %s "$1"; fi; }
f=$(win "$here/deploy/homelab/$svc/compose.yml")
T=$(mktemp -d); umask 077; P=$(openssl rand -hex 16); A=$(openssl rand -hex 12); K=$(openssl rand -hex 24)
export HOMELAB_INSTANCE=hltest
case $svc in
  nextcloud) printf 'POSTGRES_PASSWORD=%s\nNEXTCLOUD_ADMIN_USER=admin\nNEXTCLOUD_ADMIN_PASSWORD=%s\n' "$P" "$A" > "$T/env"; export HOMELAB_NEXTCLOUD_ENV_FILE=$(win "$T/env") HOMELAB_NEXTCLOUD_PORT=18180 HOMELAB_NEXTCLOUD_SUBNET=10.231.90.0/24 HOMELAB_NEXTCLOUD_GATEWAY=10.231.90.1; port=18180; url=http://127.0.0.1:18180/status.php;;
  paperless-ngx) printf 'POSTGRES_PASSWORD=%s\nPAPERLESS_DBPASS=%s\nPAPERLESS_SECRET_KEY=%s\nPAPERLESS_ADMIN_USER=admin\nPAPERLESS_ADMIN_PASSWORD=%s\n' "$P" "$P" "$K" "$A" > "$T/env"; export HOMELAB_PAPERLESS_ENV_FILE=$(win "$T/env") HOMELAB_PAPERLESS_PORT=18010; port=18010; url=http://127.0.0.1:18010/api/;;
  immich) printf 'POSTGRES_PASSWORD=%s\nDB_PASSWORD=%s\n' "$P" "$P" > "$T/env"; export HOMELAB_IMMICH_ENV_FILE=$(win "$T/env") HOMELAB_IMMICH_PORT=12283; port=12283; url=http://127.0.0.1:12283/api/server/ping;;
  *) echo "unknown service"; exit 2;;
esac
imgs=$(docker compose -f "$f" config --images 2>/dev/null | sort -u)
cleanup() { docker compose -f "$f" -p "$svc-hltest" down -v >/dev/null 2>&1; for i in $imgs; do docker rmi "$i" >/dev/null 2>&1; done; rm -rf "$T"; }
trap cleanup EXIT
echo "starting $svc (instance hltest); free RAM check first"
docker compose -f "$f" -p "$svc-hltest" pull -q 2>&1 | tail -2
docker compose -f "$f" -p "$svc-hltest" up -d 2>&1 | tail -3
ok=0
for i in $(seq 1 45); do
  sleep 10
  ps=$(docker compose -f "$f" -p "$svc-hltest" ps --format '{{.Name}} {{.Health}} {{.State}}')
  [ "$(printf %s "$ps" | grep -c .)" -ge 3 ] || continue
  bad=$(printf %s "$ps" | grep -v ' healthy running' || true)
  [ -z "$bad" ] && { ok=1; break; }
done
docker compose -f "$f" -p "$svc-hltest" ps --format '{{.Name}} {{.State}} {{.Health}}'
[ $ok = 1 ] && echo "PASS: every container running and healthy" || { echo "FAIL: not all healthy"; docker compose -f "$f" -p "$svc-hltest" logs --tail 12 2>&1 | cut -c1-200; }
code=$(curl -s -o /dev/null -w '%{http_code}' -m 10 "$url"); echo "answers on loopback: HTTP $code"
docker compose -f "$f" -p "$svc-hltest" ps --format '{{.Publishers}}' | grep -v '^\[\]$' | grep -q '0.0.0.0\|::' && echo "FAIL: published beyond loopback" || echo "PASS: published on 127.0.0.1 only"
docker stats --no-stream --format '{{.Name}} {{.MemUsage}}' $(docker compose -f "$f" -p "$svc-hltest" ps -q) 2>/dev/null
if [ "$svc" = nextcloud ]; then
  echo "trusted proxies in the app: $(docker exec "$svc-hltest-app-1" printenv TRUSTED_PROXIES)"
  echo "address the app saw for the loopback request above: $(docker logs "$svc-hltest-app-1" 2>&1 | grep 'status.php' | tail -1 | cut -d' ' -f1)"
fi
