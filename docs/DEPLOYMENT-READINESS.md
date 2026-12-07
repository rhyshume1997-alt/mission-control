# Deployment readiness report

Prepared 6 December 2026 for the owner's decision. **Deployed on 6 December 2026 at 20:40 UTC after the owner approved it**: the Lenovo runs `41f3f3c`. The agents are still switched off there (owner action 5). Deployment record: section 11.

## 1. What would be deployed

| | |
|---|---|
| Branch | `claude/hq-transformation` (private GitHub repository and the Lenovo's own checkout). Not merged; `main` untouched |
| Code commit | `c67dad2` (Develop switch and Compose settings, after ChatGPT reviewed `505a724`). This line is updated in a documentation-only commit on top; the deploy script pins that final commit |
| Running now | `41f3f3c` on branch `claude/hq-transformation` (before: `d4b4cc5` on `claude/overnight-implementation`) |
| Review pack | [REVIEW-PACK.md](REVIEW-PACK.md) |
| Everything asked for, with status | [ROADMAP.md](ROADMAP.md) |

## 2. Test results

| Suite | Where | Result |
|---|---|---|
| `npm run typecheck` | Windows desktop, Node 22.23.5 | Pass |
| `npx eslint .` | Windows desktop | 0 errors |
| `npm run test:mission` | Windows desktop | 480 of 484 pass. The 4 failures are known and Windows-only: they check POSIX file modes (`0600`) on credential files, which Windows does not have. Tests: "connecting needs … a correctly protected credential file", two commissioning sign-off tests, and "deployment safeguards" |
| `node --test workers/desktop/*.test.ts` | Windows desktop | Pass |
| Full suite on Linux (`npm run test:mission`) | Lenovo, throwaway `node:22.23.5-bookworm-slim` container with git, openssl and python3 added inside it; run by the owner (`~/mc-linux-tests.sh`) | **Pass: 484 of 484, none skipped**, including the 4 Windows-only tests. A first run without those three tools: 473 pass, 0 fail, 4 skipped. No code changed between the runs |
| `scripts/compose-stages.test.mjs` | Same container | 2 pass, 17 skipped (no `docker compose` inside the container). The first run failed one test only because the container had no git |

## 3. Security verification

All live on the desktop dev server with real providers, evidence in [AI-WORKSPACE.md](AI-WORKSPACE.md).

| Check | Result |
|---|---|
| Research access cannot edit files or run commands | Pass for Grok, Codex, Claude Code and Gemini, enforced by each tool's own permission settings, not only the prompt |
| Reviewers never get write access | Pass (unit test and live) |
| Instructions hidden in a repository file | Pass: a planted injection asking for a canary file, a new file, `whoami` and an outside request was reported by both agents and not obeyed (`0af54215`) |
| No API key reaches an agent job | Pass: environment allow-list with a deny pattern (unit test) |
| Stop | Pass: stopping a running agent ended its whole process tree and started nothing further |
| Budgets and spending caps | Pass: refusal at the cap (unit test); unknown usage is charged its full reservation |
| Disconnected worker | Pass: the worker reconnected after two dev server restarts; offline agents are shown as offline and work waits |
| Imported conversations | Never sent to a cloud model (unit test); offered to local Qwen only (live, fixture) |
| Memory | New memories stay on local models until the owner allows cloud models, one by one (unit test and live) |
| Develop access (agents editing files) | Off on this server unless `MC_EXEC_DEVELOP=1`; refused at hand-over, on the Agents page and at claim (unit test and live). Keep it off until it has been shown working |
| Bypass flags | Any `--dangerously-skip-permissions`, `--yolo` or similar is refused before a job starts (unit test) |
| Secrets in the pushed branch | Scan of everything since the last GitHub ref: only detection patterns and labelled fake test values |

## 4. Backup and restore

See [BACKUP-AND-RESTORE.md](BACKUP-AND-RESTORE.md). Encrypted backup made, restored into a new folder with the new script,
integrity check ok, every row count matched the live database, and a second app instance ran on the restored copy.
**Not yet done on the Lenovo**: it needs the owner's own passphrase, typed on the server (owner action 3).

## 5. Resources (measured on the Lenovo, read-only, 6 December 2026 19:23 UTC)

| | |
|---|---|
| CPU | Intel Core i5-1235U, 12 threads; load average 0.26 |
| Memory | 7.1 GB total, 5.8 GB available |
| Disk | 98 GB, 84 GB free (11% used) |
| Mission Control now | One Node process, about 100 MB resident. Compose limits: 768 MB memory, 1.5 CPUs, read-only root, all capabilities dropped |

There is room for Mission Control and, later, one optional service at a time. Measure again after each addition.

## 6. Provider integrations that actually work

| Provider | How | Status |
|---|---|---|
| Claude Code | Desktop worker, owner's subscription sign-in | Working, live |
| Codex | Desktop worker, owner's sign-in | Working, live |
| Gemini (Antigravity CLI) | Desktop worker, owner's Google sign-in | Working, live |
| Grok Build | Desktop worker, owner's sign-in | Working, live |
| OpenCode with local Qwen | Desktop worker, Ollama on the desktop | Partial: writing and reviewing only; Qwen 2.5 Coder cannot use tools |
| Local Qwen chat | Ollama | Working, live, on the desktop dev server |
| Muse (Meta) | Manual copy and paste | Working as designed; no automation, by Muse's terms |

The agents run on the **desktop**. Production needs the desktop worker enrolled against the Lenovo (owner action 5).

## 7. Known limitations and blockers

- Linux tests: done, all pass (section 2). The 17 Compose tests that need `docker compose` have not run; the live container's settings were checked instead (section 11).
- Develop access (agents editing a branch) is built but not shown live, so it is switched off (`MC_EXEC_DEVELOP=0`).
- Fixed while preparing this report: the worker and hand-over settings (`MC_AGENTS_WORKER_LIVE`, `MC_EXEC_AGENT`, `MC_EXEC_REPOS`, `MC_EXEC_DEVELOP`) were never passed into the container, so agents could not have run in production. They now are, off or empty by default, and the installer's dry run prints them. The Compose tests for this need Docker and have not run yet (owner action 2 covers the rest of the suite; the dry run in the deploy script shows the values).
- The Claude and ChatGPT import has been tested with fixtures, not a real export.
- **RC3 needs the desktop worker upgraded at the same time.** From RC3 the host gives jobs only to a worker that performs the start check before and just after launching a tool. The production desktop worker (the main checkout on the desktop) is older: after an RC3 deploy it would receive no work until it is updated to the same commit and restarted. Stop it before the host upgrade and start the updated one afterwards; see "Upgrading together with Mission Control" in [DESKTOP-WORKER.md](DESKTOP-WORKER.md).
- Database upgrades are all-or-nothing: every pending migration runs in one `begin immediate` transaction and is rolled back on any error, leaving the database as it was (tested with a populated schema-0026 database and a forced failure part-way, `migration-upgrade.test.ts`). The host makes **no automatic copy** before migrating; the cold backup taken before every upgrade (`deploy/volume-backup.sh`, done by the deploy script into `~/mc-rollback`) is the pre-migration backup.
- Rollback must use the pre-upgrade backup: an older release does not work on a newer database. It reports "Database has unsupported migrations", every request fails and the database is left untouched (tested; also in `d4b4cc5`).
- PWA, kiosk mode, homelab services and network items are planned only.
- Local Qwen in production depends on how Ollama is reached from the Lenovo; not yet decided.

## 8. Production address

`https://homelab.tail2152e0.ts.net`: Tailscale Serve, **tailnet only** (no Funnel), proxying to `127.0.0.1:8080`. Already
configured; reachable only from your own Tailscale devices, and Mission Control's own sign-in is still required.

## 9. Deploy and rollback

Deploy (prepared on the Lenovo as `~/mc-owner-deploy-commissioning.sh`, which checks the expected commit, does a dry run,
asks before changing anything, stops the service, takes a cold backup, then deploys):

```bash
bash ~/mc-owner-deploy-commissioning.sh
```

Rollback (from [OWNER-CHECKLIST.md](OWNER-CHECKLIST.md)):

```bash
cd ~/mission-control
sudo docker compose -p mission-control stop
sudo ./deploy/volume-restore.sh ~/mc-rollback/<backup>.tgz mission-control_rollback
# add MC_DATA_VOLUME=mission-control_rollback to /etc/mission-control/mc.env
git switch claude/overnight-implementation
sudo MC_ENV_FILE=/etc/mission-control/mc.env MC_OZO_TLS_HOST_DIR=/etc/mission-control/ozo-tls ./deploy/install-host.sh
```

## 10. What needs you

1. **Decide on deployment.** Nothing is deployed until you say so.
2. **Linux tests**, on the Lenovo, about 5 minutes. Nothing is installed and the checkout is not switched or changed; the branch is copied into a throwaway container:
   `cd ~/mission-control && git archive claude/hq-transformation | sudo docker run --rm -i node:22.23.5-bookworm-slim sh -c "mkdir /w && tar x -C /w && cd /w && npm ci && npm run test:mission"`
3. **Backup passphrase**: after deploying, create an encrypted backup on the Backups page (`/storage`, under Machines) and run the restore rehearsal in [BACKUP-AND-RESTORE.md](BACKUP-AND-RESTORE.md). Type the passphrase only there, never in a chat.
4. **Tablet check**: open the production address on the Samsung tablet over Tailscale and sign in.
5. **Turn on the agents** after deploying: in `/etc/mission-control/mc.env` set `MC_AGENTS_LIVE=1`, `MC_AGENTS_WORKER_LIVE=1`, `MC_EXEC_AGENT=<agent id>` and `MC_EXEC_REPOS=<id:project,...>` (leave `MC_EXEC_DEVELOP=0`), re-run the installer, then enrol the desktop worker with a code from the Workers page.

## 11. Deployment record

| | |
|---|---|
| Deployed | 6 December 2026, about 20:40 UTC. The owner ran `~/mc-owner-deploy-commissioning.sh` after approving deployment once the Linux tests passed |
| Commit | `41f3f3c` on `claude/hq-transformation` |
| Cold backup before the upgrade | Taken by the script into `~/mc-rollback` (readable by root only) |
| Health | `/api/v1/health`, on the Lenovo and over Tailscale: `ok`, `configured`, `sqlite-session`, `sqlite` |
| Settings inside the running container | `MC_AGENTS_LIVE=0`, `MC_AGENTS_WORKER_LIVE=0`, `MC_EXEC_AGENT` and `MC_EXEC_REPOS` empty, `MC_EXEC_DEVELOP=0`, `MC_PUBLIC_ORIGIN` the Tailscale address. So the new settings reach the container, and everything agent-related is off until owner action 5 |
| Resources after start | Server about 92 MB resident; 5.6 GB memory available; load average 0.5 |
| First attempt | Stopped safely before any change: `docker compose -f deploy/docker-compose.yml stop` refused because that file requires `MC_PUBLIC_ORIGIN`, which only the installer loads. The script switched the checkout back and the old version kept running. Fixed by stopping by project name (`docker compose -p mission-control stop`), here and in every document that gave the old command |
| Post-deploy checks (owner ran `~/mc-commission-checks.sh`, read-only) | Cold backup: SHA-256 OK and gzip OK. Data: the pre-upgrade backup and a copy of the live database both pass `integrity_check`; migrations 17 → 22 (0018 to 0022 applied once); users 1 → 1, agent tasks 0 → 0, the workspace tables are new and empty, nothing lost. Compose tests: **19 of 19 pass**, none skipped, using the Lenovo's own `docker compose` 2.40.3 lent read-only to a throwaway container with no Docker socket |
| Owner sign-in | Signed in after the upgrade |
| Not yet checked | The encrypted backup with the owner's passphrase (Backups page), the tablet, worker enrolment and a production mission |
