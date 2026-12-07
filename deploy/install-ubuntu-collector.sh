#!/usr/bin/env bash
set -euo pipefail
[[ $EUID == 0 && $# == 1 ]] || { echo "Usage: sudo $0 /path/to/private/collector.json" >&2; exit 2; }
cd -- "$(dirname -- "$0")/.."
if ! id mission-collector >/dev/null 2>&1; then
  useradd --system --no-create-home --shell /usr/sbin/nologin mission-collector
fi
install -d -m 0755 /opt/mission-collector
install -m 0644 collectors/{ubuntu_collector,parsers,transport,kuma,sys_sources}.py /opt/mission-collector/
install -d -o root -g mission-collector -m 0750 /etc/mission-collector
install -o root -g mission-collector -m 0640 "$1" /etc/mission-collector/collector.json
install -m 0644 deploy/mission-collector.service /etc/systemd/system/mission-collector.service
systemctl daemon-reload
systemctl enable mission-collector.service
systemctl restart mission-collector.service
