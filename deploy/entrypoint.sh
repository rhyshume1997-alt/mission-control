#!/bin/sh
set -eu
umask 077
if [ "${MC_PREVIEW_SESSION:-0}" = "1" ]; then
  echo "Refusing to start with MC_PREVIEW_SESSION=1." >&2
  exit 1
fi
if [ ! -w "${MC_DATA_DIR:-/data}" ]; then
  echo "Mission Control needs a data directory writable by UID 1000." >&2
  exit 1
fi
exec node /app/.output/server/index.mjs
