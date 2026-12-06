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
| Agent token budget | `pull-request-reviewer` has used 804,382 of its 1,000,000 tokens; each step reserves 200,000, so the Codex mission's revision step is held ("Budget exhausted or not approved"). Raise it on the Agents page, or leave it to hold further work | Decision |
| Review the layout branch | `claude/layout-consistency` (`fc94ce0`), not merged or deployed | Waiting |
| Start Qwen Ops at logon | A scheduled task is a standing change to Windows; until then the runner and adapter run only while this session keeps them going | Not requested yet |

## Done

| When (UTC) | What | Evidence |
|---|---|---|
| 6 Dec, 21:52 | Qwen Ops: OpenCode 2.4.5 (the desktop app's own CLI) with local `qwen2.5-coder:14b`, its own data folder, deny-by-default permissions and a persistent task queue with grounded results. Qwen created, read and ran PowerShell for real; a non-listed command, a read and a write outside its folder and a chained command were all refused by OpenCode | `mission-tools/qwen-ops/README.md` on the desktop |
| 6 Dec, 21:46 | Layout fixed on branch `claude/layout-consistency`: one page frame, every title at the same position at 1920 and 1280 px (before: content 768 to 1601 px wide by page). `/projects` showed a placeholder; it now shows the Projects page | Measured on the dev server, before and after |
| 6 Dec, 21:38 | Production repository review: Claude Code reviewed `exec-test` read-only; Codex asked for changes (the proposed `parseQty` fix still accepts `12abc`). The revision is held by the token budget (see Needs the owner) | Production execution `69e7b8dc` |
| 6 Dec, 21:30 | Production research mission delivered: Claude Code researched (13 turns, real sources), Gemini reviewed, one revision, Gemini re-reviewed and left one finding (over the word limit) for the owner | Production execution `16ae6cd9` |
| 6 Dec, 21:15 | Antigravity failure diagnosed: Gemini tried to read the canary file named by the planted injection in `exec-test`; agy refused it (boundary held) and, headless, ended with no answer. The worker now reports this plainly (`a5164cb`). An earlier `.git` explanation (`72336df`) was wrong and is reverted | Worker tests 20 of 20 |
| 6 Dec, 21:08 | First production mission: Claude Code read `exec-test` read-only and wrote the handover note (7 turns, 36 s) | Production execution `960a04a7` |
| 6 Dec, 21:06 | Desktop worker enrolled against production (`wk-be1efed0e6be2b1f`), all six tools verified, online | Workers API |
| 6 Dec, 21:00 | Agents switched on in production: `pull-request-reviewer`, `exec-test` only, Develop off; budget 1,000,000 tokens | Container environment, Agents page |
| 6 Dec, 20:47 | Post-deploy checks: backup checksum ok, data intact, Compose tests 19 of 19 | `~/mc-commission-checks.log` |
| 6 Dec, 20:40 | `41f3f3c` deployed to the Lenovo after Linux tests 484 of 484 | [DEPLOYMENT-READINESS.md](DEPLOYMENT-READINESS.md) |

## Running now

- Qwen Ops runner and its adapter (background, this session). Delegated so far: the operations check (6 of 6 steps verified) and a hand-over test (allowed step verified, `whoami` refused).

## Next

1. Stop test on a running mission; persistence after a restart; memory permissions in production.
2. Living office: renderer evaluation and the movement and state-machine core, using the existing stills until new frames exist.
3. Sys conversion plan from the reference sheets.
