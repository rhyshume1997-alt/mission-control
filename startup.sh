#!/bin/sh
cd /workspace
if curl -sf -o /dev/null --max-time 1 http://127.0.0.1:8080/; then
  exit 0
fi
export MC_PREVIEW_SESSION=1
export MC_DATA_DIR=/workspace/data
export MC_OPERATOR_EMAIL=preview@localhost
npm run dev >/tmp/mission-control-dev.log 2>&1 &
exit 0
