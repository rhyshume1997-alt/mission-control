#!/usr/bin/env bash
# Installation entry point for the Lenovo host. Run from a source checkout of the reviewed commit, or from the unpacked release archive.
#
#   MC_PUBLIC_ORIGIN       required: the private HTTPS address (no trailing slash)
#   MC_ENV_FILE            optional: a file of MC_* settings (mode 0600, outside the checkout). Recommended for every live switch.
#   MC_OPERATOR_SECRET_PATH optional: first install only, the operator password file (see docs/OWNER-CHECKLIST.md)
#   MC_SECRETS_HOST_DIR    optional: host directory of integration credential files, mounted read-only (see the checklist)
#   MC_OZO_TLS_HOST_DIR    optional: host directory of Ozo's ca.crt, client.crt and client.key, mounted read-only (docs/OZO-RELAY.md).
#                          Read from this shell, not from MC_ENV_FILE.
#   MC_DATA_VOLUME         optional: use a different data volume (rollback only; see deploy/volume-restore.sh)
#   MC_DRY_RUN=1           validate and print the effective settings, then stop without starting anything
set -euo pipefail
cd -- "$(dirname -- "$0")/.."
die() { echo "install-host.sh: $*" >&2; exit 1; }

args=()
if [[ -n ${MC_ENV_FILE:-} ]]; then
  [[ -f $MC_ENV_FILE ]] || die "MC_ENV_FILE $MC_ENV_FILE does not exist"
  [[ $(( 8#$(stat -c %a "$MC_ENV_FILE") & 8#077 )) -eq 0 ]] || die "MC_ENV_FILE must not be readable by group or others (chmod 600)"
  case "$(cd "$(dirname "$MC_ENV_FILE")" && pwd -P)/" in "$(pwd -P)/"*) die "keep MC_ENV_FILE outside this checkout" ;; esac
  args+=(--env-file "$MC_ENV_FILE")
  # --env-file supplies the settings; an exported shell variable would silently override it, so refuse a conflict.
  for v in MC_HARDWARE_LIVE MC_AI_RUNTIME_LIVE MC_AI_ACTIONS_LIVE MC_AGENTS_LIVE MC_AGENTS_WORKER_LIVE MC_EXEC_AGENT MC_EXEC_REPOS MC_EXEC_DEVELOP MC_BUSINESS_LIVE MC_NETWORK_LIVE MC_HARDWARE_COLLECTORS MC_AI_HARDWARE_DEVICE MC_PUBLIC_ORIGIN MC_OZO_INFERENCE MC_OZO_PAUSED MC_OZO_HOST MC_OZO_IPV4 MC_OZO_CERT_SHA256 MC_OZO_MODELS MC_OZO_OLLAMA_VERSION; do
    if [[ -n ${!v+x} ]]; then
      fileval=$(grep -E "^${v}=" "$MC_ENV_FILE" | tail -1 | cut -d= -f2- || true)
      [[ ${!v} == "$fileval" ]] || die "$v is exported in this shell and differs from MC_ENV_FILE. Unset it (the file is the single source of truth)."
    fi
  done
fi
: "${MC_PUBLIC_ORIGIN:=$( [[ -n ${MC_ENV_FILE:-} ]] && grep -E '^MC_PUBLIC_ORIGIN=' "$MC_ENV_FILE" | tail -1 | cut -d= -f2- || true )}"
[[ -n $MC_PUBLIC_ORIGIN ]] || die "Export MC_PUBLIC_ORIGIN or put it in MC_ENV_FILE (the private HTTPS origin)"
export MC_PUBLIC_ORIGIN

files=(-f deploy/docker-compose.yml)
# The release archive carries the prebuilt server and no sources, so it builds from deploy/Dockerfile.archive.
if [[ ! -d src && -d .output ]]; then files+=(-f deploy/compose.archive.yml); fi

if [[ -n ${MC_SECRETS_HOST_DIR:-} ]]; then
  d=$MC_SECRETS_HOST_DIR
  [[ $d == /* ]] || die "MC_SECRETS_HOST_DIR must be an absolute path"
  [[ -d $d && ! -L $d ]] || die "$d must be a real directory"
  [[ $(stat -c '%a %u' "$d") == "700 1000" ]] || die "$d must be mode 700 and owned by UID 1000 (sudo chown 1000:1000 '$d' && sudo chmod 700 '$d')"
  shopt -s nullglob
  for f in "$d"/*; do
    [[ -f $f && ! -L $f ]] || die "$f must be a regular file"
    [[ $(stat -c '%a %u' "$f") == "600 1000" ]] || die "$f must be mode 600 and owned by UID 1000"
    [[ $(basename "$f") =~ ^[a-z][a-z0-9-]{1,31}\.[a-z0-9_]{2,32}$ ]] || die "$f is not named <workspace>.<integration>"
  done
  shopt -u nullglob
  files+=(-f deploy/compose.secrets.yml)
fi

if [[ -n ${MC_OZO_TLS_HOST_DIR:-} ]]; then
  d=$MC_OZO_TLS_HOST_DIR
  [[ $d == /* ]] || die "MC_OZO_TLS_HOST_DIR must be an absolute path"
  [[ -d $d && ! -L $d ]] || die "$d must be a real directory"
  [[ $(stat -c '%a %u' "$d") == "700 1000" ]] || die "$d must be mode 700 and owned by UID 1000 (sudo chown 1000:1000 '$d' && sudo chmod 700 '$d')"
  [[ $(find "$d" -mindepth 1 -maxdepth 1 | wc -l) -eq 3 ]] || die "$d must hold exactly ca.crt, client.crt and client.key"
  for f in ca.crt client.crt client.key; do
    [[ -f $d/$f && ! -L $d/$f ]] || die "$d/$f must be a regular file"
    [[ $(stat -c '%a %u' "$d/$f") == "600 1000" ]] || die "$d/$f must be mode 600 and owned by UID 1000"
  done
  files+=(-f deploy/compose.ozo.yml)
fi

compose=(docker compose "${args[@]}")
"${compose[@]}" "${files[@]}" config --quiet || die "the Compose configuration is not valid"
echo "Effective live switches (all must be 0 unless you are at that commissioning stage):"
"${compose[@]}" "${files[@]}" config | grep -E '^\s+MC_(HARDWARE_LIVE|AI_RUNTIME_LIVE|AI_ACTIONS_LIVE|AGENTS_LIVE|AGENTS_WORKER_LIVE|EXEC_AGENT|EXEC_REPOS|EXEC_DEVELOP|BUSINESS_LIVE|NETWORK_LIVE|HARDWARE_COLLECTORS|AI_HARDWARE_DEVICE|OZO_INFERENCE|OZO_PAUSED):' | sed 's/^ */  /'
echo "Data volume: $("${compose[@]}" "${files[@]}" config | awk '/^volumes:/{f=1} f&&/name:/{print $2; exit}')"
[[ ${MC_DRY_RUN:-} == 1 ]] && { echo "Dry run: nothing was started."; exit 0; }

# Never start on a volume left by a restore that did not finish (deploy/restore-guard.sh; the data volume may be a restored one when rolling back).
. "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/restore-guard.sh"
rg_usable_compose "${args[@]}" "${files[@]}" || die "a data volume was made by a restore that is not complete (see above); nothing was started."

if [[ -n ${MC_OPERATOR_SECRET_PATH:-} ]]; then
  "${compose[@]}" "${files[@]}" -f deploy/compose.bootstrap.yml up -d --build --wait --wait-timeout 150
  "${compose[@]}" "${files[@]}" up -d --wait --wait-timeout 150
else
  "${compose[@]}" "${files[@]}" up -d --build --wait --wait-timeout 150
fi
