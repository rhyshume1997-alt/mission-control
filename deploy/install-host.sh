#!/usr/bin/env bash
# Run from a trusted local checkout or the unpacked release archive on the Lenovo with Docker available.
set -euo pipefail
cd -- "$(dirname -- "$0")/.."
: "${MC_PUBLIC_ORIGIN:?Export the private HTTPS origin}"
compose=(docker compose -f deploy/docker-compose.yml)
# The release archive carries the prebuilt server and no sources, so it builds from deploy/Dockerfile.archive.
if [[ ! -d src && -d .output ]]; then
  compose+=(-f deploy/compose.archive.yml)
fi
if [[ -n ${MC_OPERATOR_SECRET_PATH:-} ]]; then
  "${compose[@]}" -f deploy/compose.bootstrap.yml up -d --build --wait --wait-timeout 150
  "${compose[@]}" up -d --wait --wait-timeout 150
else
  "${compose[@]}" up -d --build --wait --wait-timeout 150
fi
