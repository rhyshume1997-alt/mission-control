#!/bin/sh
set -e
if [ -z "$MC_OPERATOR_PASSWORD" ]; then
  echo "MC_OPERATOR_PASSWORD is required. Do not invent one in the image." >&2
  exit 1
fi
if [ "${MC_PREVIEW_SESSION:-0}" = "1" ]; then
  echo "Refusing to start with MC_PREVIEW_SESSION=1. That switch is only for the sandbox." >&2
  exit 1
fi
mkdir -p "${MC_DATA_DIR:-/data}"
if [ "$(id -u)" = "0" ]; then
  chown -R node:node "${MC_DATA_DIR:-/data}"
  exec su node -s /bin/sh -c 'exec node /app/.output/server/index.mjs'
fi
exec node /app/.output/server/index.mjs
