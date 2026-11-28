#!/usr/bin/env bash
# Run from a trusted local checkout on the Lenovo with Docker available.
set -euo pipefail
cd -- "$(dirname -- "$0")/.."
: "${MC_PUBLIC_ORIGIN:?Export the private HTTPS origin}"
compose=(docker compose -f deploy/docker-compose.yml)
if [[ -n ${MC_OPERATOR_SECRET_PATH:-} ]]; then
  "${compose[@]}" -f deploy/compose.bootstrap.yml up -d --build --wait --wait-timeout 150
  "${compose[@]}" up -d --wait --wait-timeout 150
else
  "${compose[@]}" up -d --build --wait --wait-timeout 150
fi
