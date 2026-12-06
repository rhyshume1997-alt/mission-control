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
| Homelab services (Uptime Kuma, Jellyfin, n8n, Umami, SearXNG, Stirling PDF) | Installing on the Lenovo needs `sudo`, which only you can type. Compose files will be prepared for you to run | Preparing |
| Sysmon and AdGuard Home | Security and household-network changes need approval | Not requested yet |
| Animation frames (walk, sit, blink and others) for all characters | New artwork; see [CHARACTER-ASSET-GAPS.md](CHARACTER-ASSET-GAPS.md) | Not started |
| Agent token budget | Decided: reservations sized by the expected task, hard caps kept. Being built on a branch; deploying it needs your approval | In progress |
| Review the layout branch | `claude/layout-consistency` (`fc94ce0`), not merged or deployed | Waiting |

## Done

| When (UTC) | What | Evidence |
|---|---|---|
| 6 Dec, 22:35 | Single authoritative roadmap in the directive's 11 sections, with statuses | [ROADMAP.md](ROADMAP.md) |
| 6 Dec, 22:33 | Qwen miscounted the Lenovo's services (28 reported as 25). The probe now returns counts itself, and an unreadable list gives no count rather than a wrong one | Probe re-run: 28 services, containers `null` |
| 6 Dec, 22:28 | Qwen Ops supervised and started at logon (approved): one copy only, hidden, no administrator rights; adapter and runner restart within 2 s if killed | Cold start from the Startup shortcut; kill and restart tests |
| 6 Dec, 22:15 | Restricted SSH key for Qwen (approved): its own key, forced to one read-only script on the Lenovo. A shell, a terminal and port forwarding were all refused; the personal key was not used | Live refusal tests; homelab check 2 of 2 steps verified |
| 6 Dec, 22:00 | Living office simulation core on branch `claude/living-office`: floor grid from the furniture, A* paths with no corner cutting, walking at each character's own speed, strolls for idle characters only, avoidance, depth. Work is shown only for a real live task. Not yet drawn on the page | 10 new tests pass; typecheck and lint clean |
| 6 Dec, 21:58 | Architecture review (ChatGPT) approved the direction with conditions. Applied now: Qwen's SSH probe switched off, interrupted queue tasks never rerun, adapter rejects unexpected arguments | Queue re-tested after restart |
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

- Qwen Ops supervisor, runner and adapter (start at logon, hidden). Delegated so far: the operations check (6 of 6 steps verified) and a hand-over test (allowed step verified, `whoami` refused).

## Next

1. Draw the living office from the simulation, then measure CPU, memory and frame times for the DOM, Canvas 2D and PixiJS renderers (PixiJS install approved, branch only).
2. Token reservations sized by task and provider, with measured, estimated and reserved tokens shown separately (review advice).
3. Show refused agent actions (such as Gemini's blocked canary read) in the execution history; keep the injection fixture as a regression test.
4. Stop test on a running mission; persistence after a restart; memory permissions in production.
