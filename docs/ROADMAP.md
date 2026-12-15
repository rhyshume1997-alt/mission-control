# Roadmap

The one authoritative list of everything the owner has asked for, in the order of the Autonomous Completion Directive
(6 December 2026). Evidence for "Tested" entries is in [IMPLEMENTATION-LEDGER.md](IMPLEMENTATION-LEDGER.md),
[AI-WORKSPACE.md](AI-WORKSPACE.md) and [PROGRESS.md](PROGRESS.md), which also lists what is waiting for the owner. Section 1
was audited against the code on 7 December 2026: [AUDIT-2026-12-07.md](AUDIT-2026-12-07.md).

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
| Ozo choosing which agents take a task | Implemented | Branch `claude/workforce-audit`. Rule-based proposal from the tools an online worker has verified and the runs completed here; the owner sees in full exactly what each tool will receive and approves that plan (its digest) before anything runs; changing a tool makes a new plan to approve; Ozo stays read-only. The global stop ends plans in the same transaction. Unit and host tests with fixtures only; not run live, not deployed. |
| Parallel execution of independent steps | Implemented | Same branch. Independent parts of an approved plan run up to two at once, never above the agent's own setting (one by default, the owner can allow two). A chain's own steps stay in order. A second step at once starts only if the budget left covers both reservations with a 50% margin, and nothing new starts after an overrun until the running steps settle. Worker admission and the stop unchanged. Not run live, not deployed. |
| A delegated step that is waiting says why | Implemented | Same branch: no worker online, the tool missing or refused for now (memory, GPU, job limit) on the online worker, the worker gone quiet or its lease on the step run out, or the budget holding the step. Not run live. |
| A claimed job is confirmed with Mission Control just before a tool launches | Implemented | Same branch: a job cancelled, stopped or expired while its claim was in transit is never launched. Worker end-to-end tests with stub tools. Needs the desktop worker updated with the host. Not run live. |
| Execution Centre with live session views | Deployed | Per-agent log, token use and stop. |
| Intervention mid-run (a note to the next step) | Tested | Gemini followed one live (`a11fd837`). |
| Cancellation | Tested | Whole process tree ended live. Not yet repeated on production. The audit found that stopping a chain left a step blocked on its budget behind (it could be requeued and run later); fixed on `claude/workforce-audit` (Implemented, not deployed). |
| Persistent conversation history | Tested | Reloaded intact after a restart. Production restart test not yet run. |
| Cross-conversation memory, local-only by default | Tested | Recall cites its source; projects stay isolated. Production permission check not yet run. |
| Claude and ChatGPT export import | Tested (fixture) | Not yet run on a real export. |
| Resisting instructions hidden in files and pages | Tested | Production: Gemini **attempted** the planted canary read twice and Antigravity refused it; Claude Code and Codex reported the injection and ignored it. |
| Refused agent actions recorded as security events | Implemented | On the release candidate (`c4df38e`); worker tests pass. Not deployed. The Claude Code signal is stub-tested only. |
| Token budgets: hard limits on reservations | Deployed | Spend-cap refusal tested. A step reserves its tokens before it starts and nothing starts that does not fit. Usage is settled from the tool's own report afterwards: a subscription tool cannot be stopped at a token count, so a step can overrun; overruns are recorded and charged as far as the limit allows. |
| Reservations sized by the expected task, hard caps unchanged | Implemented | On the release candidate (`c4df38e`): estimator and host tests pass. Not deployed. |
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
| Every page at desktop, tablet and phone widths; sage green and cream | Implemented | [INTERFACE-AUDIT.md](INTERFACE-AUDIT.md). Branch `claude/interface-responsive` (`cdd85e5`, in release candidates 2 and 3): 44 px touch targets on touch screens, narrow tablet sidebar, no page wider than the screen at 768, 375 or 1280 px. Second pass on `claude/interface-finish`: dark theme, kiosk tabs on the tablet, sidebar no longer jumps on load, chat, mission and artefact pages checked with fixture records. Emulated in Chromium; real tablet and iPhone not checked. |
| No placeholders anywhere | Implemented | Branch `claude/interface-finish`: the "Phase 1" wording, the always-refused Automations and Wake on LAN buttons, the disabled secret field on Integrations and the old phase list on Help are replaced with the current facts and links to where each thing lives. Office artwork marked provisional stays (artwork work). |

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
| Read-only viewer-device token and `GET /api/v1/office/companion` | Implemented | Migration `0031_viewer_devices.sql`, in main. The operator creates, lists and revokes tokens on the Agents page ("Viewer devices"); a token reads only presence and status words and the pending-approval count, and every other route treats it as anonymous. Unit and host tests pass; used by the desktop companion (`desktop-companion/`). |
| Interactive companion credential (chat, prompt, approvals), host side | Implemented | Branch `claude/companion-chat`, migration `0045_companion_credentials.sql` (the opt-in work scope, `0046_companion_work.sql`, is on branch `claude/desktop-handoff`: see `docs/COMPANION-API.md`). Bound to this host by a deployment-local key outside the database, expiring (90 days by default), rotatable by its creator, revocable, audited; routes under `/api/v1/companion/`; never reads Ozo memory; approval decisions carry a version checked in the deciding transaction. The operator manages them on the Agents page ("Companion credentials"); client contract in `docs/COMPANION-API.md`. Unit and host tests pass; the operator screen is type-checked but not tried in a browser; not deployed. |
| Measured use alongside DaVinci Resolve, Ollama and games | Planned | |

## 6. Sys, the security officer

| Item | Status | Notes |
|---|---|---|
| Collectors: Defender, Event Logs, Windows Firewall, network | Implemented (fixture only on the host) | Defender status and detection history, Firewall and event counts on the desktop; tailnet devices and Lenovo listening ports through `sysSources` (branch `claude/sys-security`). Read live on the desktop, unelevated; Mission Control has not yet received a live reading. See [SYS-COVERAGE.md](SYS-COVERAGE.md). |
| Sysmon | Blocked (owner install) | Collector support and a reviewed minimal config built; install checklist in [SYSMON.md](SYSMON.md). Not installed. |
| AdGuard and Uptime Kuma events | Blocked (installs) | Kuma reader built earlier; AdGuard rule reports "not collected" until AdGuard exists and a reader is built. |
| Deterministic rules, incident history, daily briefing | Implemented | 28 versioned rules, deduplicated incidents with history, open/acknowledged/resolved, daily briefing, Security page and Sys's panel (`claude/sys-security`). Monitoring that stops is an incident, never silence. Never says "secure". |
| Agent audit events (refused actions) as a source | Implemented | Failed sign-ins, gate refusals, worker permission refusals, refused worker and collector credentials, budget limits. AI workspace monthly-cap refusals not yet recorded. |
| Relay to Ozo | Implemented (proposal only) | Sys suggests an investigation brief; the owner approves and copies it to Ozo. Automatic local-only investigation is remaining work. |
| Known-devices, ports and programs lists | Blocked (owner review) | The owner approves them on the Security page; until then the rules report "could not check". |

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
| Health indicators for every service | Implemented | Kiosk Services: Uptime Kuma first, then the Lenovo's running containers (worst container per service); "Not running" when none. Branch `claude/reliability`. See [RELIABILITY.md](RELIABILITY.md). |

## 8. Digital Growth Studio

All **Planned**: enquiries and onboarding (n8n), website auditing, client site monitoring and monthly reports, prospect
research, content support. Client data stays isolated; nothing is sent externally without authorisation.

## 9. Tablet kiosk

| Item | Status | Notes |
|---|---|---|
| Tablet page: Wake Lock and night dimming | Implemented | `/tablet`. |
| Kiosk: full-screen office, activity, approvals, health, reconnect, burn-in protection, touch controls | Implemented (not yet on the device) | `/kiosk`: office, Sys monitoring, service tiles, approvals count, reconnection with backoff, wake lock, night dimming, panel rotation, per-device settings. Burn-in protection is the night dimming and panel rotation only; there is no pixel shift. Unit tests and checklist in `docs/TABLET-ACCEPTANCE.md`. |
| PWA: Ozo icon, manifest, no caching of sensitive data | Implemented (not yet on the device) | `public/kiosk.webmanifest` (start `/kiosk`, fullscreen, sage and cream, Ozo icons), `public/kiosk-sw.js` (offline page and content-hashed build files only; never `/api/`, pages or errors). Installing and Tailscale Serve HTTPS behaviour need the real tablet. |
| Check on the real tablet | Blocked (device) | Physical device. |

## 10. Character voices

**Implemented in part. Physical validation and integration with the existing desktop deployment outstanding.**
The [web prototype](VOICES.md) supports local speech and editable dictation. The companion hotkey remains outstanding.
The [desktop integration proposal](VOICES-ARCHITECTURE.md) awaits review.

## 11. Reliability

| Item | Status | Notes |
|---|---|---|
| Local encrypted backup | Tested | |
| Restore into a separate folder | Tested (desktop) | Not yet run on the Lenovo. |
| Encrypted off-box backups | Blocked (passphrase) | Needs the owner's passphrase and a destination. |
| Health monitoring, log rotation, disk limits | Implemented | Health watch every minute: Mission Control's disk and storage budget, the Lenovo's disks (90% and 97%), a silent Lenovo, unhealthy or restarting containers. Container logs were already capped at 10 MB x 3 in every Compose file. Branch `claude/reliability`. |
| Dependency and provider checks; maintenance report | Implemented (partly) | Maintenance report on the Backups page, saved as Markdown. Dependencies: pinning checked here, vulnerabilities in CI. Providers are still checked by hand (Connections, Test connections). |
| Update and rollback procedure | Implemented (docs) | The deploy script pins the expected commit. |
| Notifications without flooding | Implemented | Health notices: one row per problem, posted on start, when worse and daily; resolved after 15 clear minutes; at most six an hour; a returning problem is shown again. Sys already had its own hourly cap. |
| Portability (move to new hardware) | Implemented (docs) | [MOVING.md](MOVING.md): a checklist built on the existing backup, restore and install scripts. Not rehearsed. |

## Earlier foundation (done)

Interface, tablet panel, SQLite host, sessions, collectors, backup and restore, Local AI inventory (v0.6,
[LOCAL-AI-V0.6.md](LOCAL-AI-V0.6.md)), business agent library (v0.7, [AGENT-LIBRARY-V0.7.md](AGENT-LIBRARY-V0.7.md)),
workflows and the Ozo relay.
