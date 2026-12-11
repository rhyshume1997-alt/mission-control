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


## Second fix round (restore from one copy, fail-closed volume checks, restic state, personal cloud, Linux CI), 11 December 2026

Same Windows PC, plus a Linux container on the same Docker Desktop (Debian bookworm, Node 22.23.5, OpenSSL 3.0.22, running as a normal user, uid 1000). Nothing ran on the Lenovo, and **the GitHub Actions job has not run on GitHub** (it is new; the Linux runs below are my stand-in for it).

| Where | Command | Result |
|---|---|---|
| Windows | tsc | clean |
| Windows | `homelab-platform` | 39 pass |
| Windows | `volume-scripts` | 21 pass, 1 skipped (POSIX-only), 0 fail |
| Windows | `homelab-n8n`, `homelab-searxng`, `stirling-pdf`, `compose`, `jellyfin` | 44, 16, 15, 18, 33 pass (jellyfin run before its test tolerance fix; rerun alone: pass) |
| Windows | `homelab-adguard` | 52 pass; one test (direct routing, 28) timed out under load and passed alone; the three seed tests failed on a missing guard file, were fixed, and passed on rerun |
| Windows | `homelab-umami` restore tests only (`--test-name-pattern`) | 8 pass; the full file ran only in the Linux container (34 pass) |
| Linux container | `compose-stages` | 19 pass, 0 fail, **0 skipped**: the four POSIX-mode `install-host.sh` tests ran (they are NOT RUN on Windows) |
| Linux container | `volume-scripts` | 22 pass, 0 fail |
| Linux container | `homelab-platform` | 39 pass, 0 fail |
| Linux container | `homelab-compose`, `searxng`, `stirling-pdf`, `n8n`, `umami` | 18, 16, 15, 44, 34 pass, 0 fail |
| Linux container | `homelab-jellyfin` | 34 pass after one test was made tolerant of Compose 2.33 leaving a `false` value out of its rendered output; the compose file itself is checked for it |
| Linux container | `homelab-adguard` | 52 pass, 1 skipped (it needs a git checkout, which the copy in the container does not have) |
| Windows | `homelab-n8n` | 44 pass |

Real Docker (throwaway names, all removed afterwards; `rdh-local-db-1` and `rdh-local_pgdata` untouched):

- `scripts/rehearse-restic-backup.sh`: 23 pass, 0 fail. It now also restores a volume that has its **own top-level `data` folder** (kept intact, nothing extra left), checks the restore state is `complete` and outside the data, and that an installer's check refuses a volume whose state is not `complete`. Git Bash has no `flock`, so the script puts a stand-in on the path: **locking itself is not exercised in that run**.
- `scripts/rehearse-personal-cloud-wrapper.sh nextcloud:personal nextcloud:business`: 0 failures. The wrapper's own `up` and `down` ran for each instance in turn: a copy of the other instance's secrets was refused, every container healthy, answers on loopback (HTTP 200), published on 127.0.0.1 only, trusted proxy equal to the instance gateway (10.231.80.1 and 10.231.81.1), a second `up` accepted, `down` removed the containers and kept the volumes, and everything was removed afterwards. Paperless-ngx and Immich were **not** run through the wrapper (only through the earlier compose-level rehearsal).

Not run: the Lenovo, GitHub Actions, any OpenSSL other than 4.1.0 (Windows) and 3.0.22 (Linux container), a real contested lock between two restores (the tests use a stand-in that reports "held").
