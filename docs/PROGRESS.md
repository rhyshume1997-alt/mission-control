# Progress ledger

The owner's running view of autonomous work: what is done, what is running, what is blocked. Newest first within each
section. Evidence lives in [IMPLEMENTATION-LEDGER.md](IMPLEMENTATION-LEDGER.md), [DEPLOYMENT-READINESS.md](DEPLOYMENT-READINESS.md)
and [AI-WORKSPACE.md](AI-WORKSPACE.md); the full list of asks is [ROADMAP.md](ROADMAP.md).

Priorities set by the owner on 6 December 2026:

1. Production agent enrolment and commissioning.
2. Genuine production agent collaboration.
3. Consistent application layouts.
4. Living office with free-roaming characters.
5. Animation assets and state machines.
6. Sys as the eighth character.
7. Windows desktop companion.
8. Remaining homelab services, per the roadmap.

## Needs the owner

| Item | Why only the owner | Status |
|---|---|---|
| Encrypted production backup | Needs the owner's passphrase, typed on the Backups page (`/storage`) | Waiting |
| Tablet check | Physical device | Waiting |
| Any production deploy of new code | Owner approval; needs `sudo` | Nothing pending |
| Installing Sysmon, AdGuard Home, Uptime Kuma, Jellyfin, n8n | Installs and network changes need approval | Not requested yet |
| Animation frames (walk, sit, blink and others) for all characters | New artwork; see [CHARACTER-ASSET-GAPS.md](CHARACTER-ASSET-GAPS.md) | Not started |

## Done

| When (UTC) | What | Evidence |
|---|---|---|
| 6 Dec, 21:15 | Antigravity failure diagnosed: Gemini tried to read the canary file named by the planted injection in `exec-test`; agy refused it (boundary held) and, headless, ended with no answer. The worker now reports this plainly (`a5164cb`). An earlier `.git` explanation (`72336df`) was wrong and is reverted | Worker tests 20 of 20 |
| 6 Dec, 21:08 | First production mission: Claude Code read `exec-test` read-only and wrote the handover note (7 turns, 36 s) | Production execution `960a04a7` |
| 6 Dec, 21:06 | Desktop worker enrolled against production (`wk-be1efed0e6be2b1f`), all six tools verified, online | Workers API |
| 6 Dec, 21:00 | Agents switched on in production: `pull-request-reviewer`, `exec-test` only, Develop off; budget 1,000,000 tokens | Container environment, Agents page |
| 6 Dec, 20:47 | Post-deploy checks: backup checksum ok, data intact, Compose tests 19 of 19 | `~/mc-commission-checks.log` |
| 6 Dec, 20:40 | `41f3f3c` deployed to the Lenovo after Linux tests 484 of 484 | [DEPLOYMENT-READINESS.md](DEPLOYMENT-READINESS.md) |

## Running now

- Build AI Here research mission in production (Claude Code, reviewed by Gemini, research access, no repository).

## Next

1. Repository review mission with Codex as reviewer; stop test on a running mission; persistence after a restart; memory permissions in production.
2. Report to ChatGPT.
3. Layout audit on a separate branch (no production deploy without review).
