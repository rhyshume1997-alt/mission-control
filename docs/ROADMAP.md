# Roadmap

The one authoritative list of everything the owner has asked for, in the order of the Autonomous Completion Directive
(6 December 2026). Evidence for "Tested" entries is in [IMPLEMENTATION-LEDGER.md](IMPLEMENTATION-LEDGER.md),
[AI-WORKSPACE.md](AI-WORKSPACE.md) and [PROGRESS.md](PROGRESS.md), which also lists what is waiting for the owner.

**Status words**

- **Planned**: agreed, not started.
- **In progress**: being built now.
- **Implemented**: code exists and its automated tests pass.
- **Tested**: shown working live, with real providers or real data. Fixtures are labelled as fixtures.
- **Deployed**: running on the Lenovo, which runs `41f3f3c` (deployed 6 December 2026).
- **Blocked**: needs the owner (a password, a physical action, an approval or a decision). The blocker is named.

Rules that apply to every row: new features are built on branches and reach production only through review and the
owner's approval; nothing is marked done from mock data or simulated execution.

## 1. Core AI workforce

| Item | Status | Notes |
|---|---|---|
| Claude Code through the desktop worker | Deployed | Production executions `960a04a7`, `16ae6cd9`, `69e7b8dc`. Subscription sign-in, no API key. |
| Codex through the desktop worker | Deployed | Read-only sandbox enforced. Production review `69e7b8dc`. |
| Gemini through the Antigravity CLI (`agy`) | Deployed | Production review in `16ae6cd9`. Deny rules probed live. |
| Grok Build | Tested | Writes refused live. |
| Muse (Meta) | Tested (manual) | Manual handoff only: no official API, and its terms forbid automated use. |
| Delegation with an independent reviewer | Deployed | Any author with a different reviewer, up to two revisions. Live in production (`16ae6cd9`). |
| Ozo choosing which agents take a task | Planned | Ozo is read-only and relays today; choosing agents means proposing a plan the owner approves. |
| Parallel execution of independent steps | Planned | Chains run one step at a time today. |
| Execution Centre with live session views | Deployed | Per-agent log, token use and stop. |
| Intervention mid-run (a note to the next step) | Tested | Gemini followed one live (`a11fd837`). |
| Cancellation | Tested | Whole process tree ended live. Not yet repeated on production. |
| Persistent conversation history | Tested | Reloaded intact after a restart. Production restart test not yet run. |
| Cross-conversation memory, local-only by default | Tested | Recall cites its source; projects stay isolated. Production permission check not yet run. |
| Claude and ChatGPT export import | Tested (fixture) | Not yet run on a real export. |
| Resisting instructions hidden in files and pages | Tested | Production: Gemini **attempted** the planted canary read twice and Antigravity refused it; Claude Code and Codex reported the injection and ignored it. |
| Refused agent actions recorded as security events | In progress | Gemini's refused reads kept for Sys (branch `claude/budget-and-security-events`). |
| Token budgets with hard caps | Deployed | Spend-cap refusal tested. |
| Reservations sized by the expected task, hard caps unchanged | In progress | Fixed 200,000-token reservation held the Codex revision; replacing it with a per-task estimate (branch `claude/budget-and-security-events`). |
| Emergency stop | Deployed | |
| Develop access switch (`MC_EXEC_DEVELOP`, off) | Deployed | Off in production; production repositories limited to `exec-test`. |

## 2. Qwen Ops (local operations assistant)

On the desktop in `mission-tools/qwen-ops` (outside the repository; see its README).

| Item | Status | Notes |
|---|---|---|
| Qwen 2.5 Coder 14B through OpenCode 2.4.5, own data folder, owner's OpenCode data untouched | Tested | Existing model reused, nothing downloaded. |
| Deny-by-default permissions: workspace-only files, exact command allow-list, no web | Tested | `whoami`, outside read, `../escape.txt` and `Get-Date; whoami` all refused by OpenCode. |
| Persistent task queue with grounded results | Tested | Every step graded from real tool events; unverified answers marked. Operations check 6 of 6 verified. |
| Supervisor: single instance, auto-restart with back-off, adapter health checks | Tested | Killed adapter and runner back within 2 s; duplicate launch exits. |
| Starts hidden at Windows logon, no administrator rights | Tested | Startup-folder shortcut through `conhost --headless`; cold start gave one copy of each, no window. |
| Restricted SSH key for the Lenovo check | Tested | Forced read-only command with `restrict`; shell, terminal and forwarding refused. Personal key never used. |
| Claude Code delegating to Qwen | Tested | Health, worker, resources, homelab and configuration checks delegated and returned. |
| Codex and Mission Control delegating to Qwen | Planned | Needs a narrow, authenticated hand-off; Qwen stays read-only. |
| Counts computed by the probe, not by Qwen | Tested | Qwen miscounted 28 services as 25; probes now return counts. |

## 3. Interface audit

| Item | Status | Notes |
|---|---|---|
| One page frame: every title at the same position | Implemented | Branch `claude/layout-consistency` (`fc94ce0`), measured at 1920 and 1280 px. Not merged. |
| `/projects` placeholder replaced by the Projects page | Implemented | Same branch. |
| Every page at desktop, tablet and phone widths; sage green and cream | Planned | |
| No placeholders anywhere | Planned | Audit after the layout branch is reviewed. |

## 4. Living office

| Item | Status | Notes |
|---|---|---|
| Simulation: floor grid from the furniture, A* paths, avoidance, routines, depth | Implemented | Branch `claude/living-office`; 10 tests. Work is shown only for a real live task. |
| Drawing the office from the simulation, directional walking | In progress | |
| Renderer choice: DOM, Canvas 2D or PixiJS, measured | In progress | PixiJS install approved for the branch; decision follows the measurements. |
| Click a character: status, prompt box, conversation, task controls, execution details | Planned | Uses the existing chat, execution and stop APIs. |
| Eight characters with personalities and routines, including Sys | Planned | Sys reference art in [art/sys/](art/sys/README.md). |
| Animation frames: walk, sit, blink, talk, sleep | Blocked (artwork) | No character has these frames yet ([CHARACTER-ASSET-GAPS.md](CHARACTER-ASSET-GAPS.md)). Static images are not moved around as a stand-in. |

## 5. Windows desktop companion

| Item | Status | Notes |
|---|---|---|
| Characters on both monitors, transparent click-through windows, tray, hide shortcut | Planned | Tauri v2 and Electron to be compared on CPU and RAM. |
| Gaming and focus modes; full-screen auto-hide | Planned | |
| Synchronised with Mission Control | Planned | Needs a server event stream; the office polls today. |
| Read-only viewer-device token and `GET /api/v1/office/companion` | Implemented | Branch `claude/viewer-device-token` (migration `0028_viewer_devices.sql`). The operator creates, lists and revokes tokens on the Agents page ("Viewer devices"); a token reads only presence and status words and the pending-approval count, and every other route treats it as anonymous. Unit and host tests pass; not yet used by the real companion, not deployed. Planned for RC4 with the companion. |
| Interactive companion credential (chat, prompt, approvals), host side | Implemented | Same branch, migration `0033_companion_credentials.sql`. Bound to this host by a deployment-local key outside the database, expiring (90 days by default), rotatable by its creator, revocable, audited; routes under `/api/v1/companion/`; never reads Ozo memory; approval decisions carry a version checked in the deciding transaction. The operator manages them on the Agents page ("Companion credentials"); client contract in `docs/COMPANION-API.md`. No companion client yet: RC4. Unit and host tests pass; the operator screen is type-checked but not tried in a browser; not deployed. |
| Measured use alongside DaVinci Resolve, Ollama and games | Planned | |

## 6. Sys, the security officer

| Item | Status | Notes |
|---|---|---|
| Collectors: Defender, Event Logs, Windows Firewall, network | Defender, Firewall and Event Logs built on `claude/sys-windows-sources`, not yet demonstrated; network planned | Read-only, no admin. See [SYS-WINDOWS-SOURCES.md](SYS-WINDOWS-SOURCES.md). |
| Sysmon, AdGuard and Uptime Kuma events | Blocked (installs) | Not installed; installs need approval. |
| Deterministic rules, incident history, daily briefing | Planned | Never implies "secure" from an absence of alerts. |
| Agent audit events (refused actions) as a source | In progress | See section 1. |

## 7. Homelab

Nothing here changes household DNS, DHCP, firewall rules or routing without a tested plan, a rollback and the owner's
approval.

| Item | Status | Notes |
|---|---|---|
| Mission Control on the Lenovo, Tailscale Serve only, sign-in required | Deployed | `https://homelab.tail2152e0.ts.net`; no Funnel, no port forwarding. |
| Desktop as the executor (pull worker over Tailscale) | Deployed | Worker `wk-be1efed0e6be2b1f` enrolled against production. |
| Lenovo resources measured | Tested | Read-only probe: 7.1 GB RAM (5.7 GB available), 98 GB disk (84 GB free), load 0.17. |
| Uptime Kuma, Jellyfin, n8n, Umami, SearXNG, Stirling PDF | Blocked (sudo) | Installs need `sudo` on the Lenovo, which only the owner can type. Compose files to be prepared. |
| AdGuard Home, tested on one device first | Planned | Prepare only. The internet must keep working if the Lenovo is down. |
| Tailscale exit node | Planned | Prepare only. |
| NAS preparation | Planned | |
| Health indicators for every service | Planned | |

## 8. Digital Growth Studio

All **Planned**: enquiries and onboarding (n8n), website auditing, client site monitoring and monthly reports, prospect
research, content support. Client data stays isolated; nothing is sent externally without authorisation.

## 9. Tablet kiosk

| Item | Status | Notes |
|---|---|---|
| Tablet page: Wake Lock and night dimming | Implemented | `/tablet`. |
| Kiosk: full-screen office, activity, approvals, health, reconnect, burn-in protection, touch controls | Planned | |
| PWA: Ozo icon, manifest, no caching of sensitive data | Planned | |
| Check on the real tablet | Blocked (device) | Physical device. |

## 10. Character voices

All **Planned**: local text-to-speech and speech-to-text, push to talk, subtitles. Local models only; nothing recorded
without the owner pressing to talk.

## 11. Reliability

| Item | Status | Notes |
|---|---|---|
| Local encrypted backup | Tested | |
| Restore into a separate folder | Tested (desktop) | Not yet run on the Lenovo. |
| Encrypted off-box backups | Blocked (passphrase) | Needs the owner's passphrase and a destination. |
| Health monitoring, log rotation, disk limits | Planned | |
| Dependency and provider checks; maintenance report | Planned | |
| Update and rollback procedure | Implemented (docs) | The deploy script pins the expected commit. |
| Notifications without flooding | Planned | |
| Portability (move to new hardware) | Planned | |

## Earlier foundation (done)

Interface, tablet panel, SQLite host, sessions, collectors, backup and restore, Local AI inventory (v0.6,
[LOCAL-AI-V0.6.md](LOCAL-AI-V0.6.md)), business agent library (v0.7, [AGENT-LIBRARY-V0.7.md](AGENT-LIBRARY-V0.7.md)),
workflows and the Ozo relay.
