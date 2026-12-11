# Test results for branch claude/homelab-platform-v5 (11 December 2026)

Windows 11 PC, Node 22, Docker Desktop 29.10.1, Git Bash. Nothing here ran on the Lenovo.

| Command | Result |
|---|---|
| `node node_modules/typescript/bin/tsc --noEmit -p .` | clean (no output) |
| `node --test scripts/homelab-platform.test.mjs` | 33 pass, 0 fail |
| `scripts/volume-scripts.test.mjs` (encrypted backups, guards) | 15 pass, 0 fail |
| `homelab-compose`, `homelab-jellyfin`, `homelab-searxng`, `homelab-stirling-pdf` | 16, 31, 16, 15 pass, 0 fail (run after the compose changes) |
| `homelab-n8n` | 44 pass, 0 fail (takes about 14 minutes on this PC) |
| `homelab-umami`, `homelab-adguard` | **NOT CONCLUSIVE**: the first run was killed by a 900 second limit I set while `npm run test:mission` ran at the same time, so the file reported "failed" with no sub-test results; a re-run of Umami alone was still going when this was written. Neither compose file was changed by me. |
| `scripts/compose-stages.test.mjs` | **17 fail, 2 pass, environmental**: its tests run `docker compose` with a stripped environment in which this PC's Docker cannot find the compose plugin ("unknown shorthand flag: 'f'", before the file is read). I rendered `deploy/docker-compose.yml` with the plugin by hand to check my network change: it renders, with one network `mission-control` and the port still `127.0.0.1:8080`. Not proved on a machine where this suite normally passes. |
| `npm run -s test:mission` (once, in the background) | 1079 tests, 1070 pass, 9 fail: the known Windows baseline (358, 370, 371, deployment safeguards, Ozo mTLS, with their sub-tests). No new failure. |

Real Docker rehearsals (throwaway names, removed afterwards): `scripts/rehearse-encrypted-backup.sh` 15/15, `scripts/rehearse-restic-backup.sh` 16/16,
`scripts/rehearse-wireguard-gateway.sh` 8/8 (plus controls), `scripts/rehearse-personal-cloud.sh` for Paperless-ngx, Nextcloud and Immich (healthy, answering, loopback only),
and ntfy, Kuma, Jellyfin and SearXNG by hand as described in `ARCHITECTURE.md`.
