# Roadmap

Refreshed 15 December 2026 against main `815f56cf81c24a82f33d1d6fb3fbb2a80f86a7e7`.

The one authoritative list of everything the owner has asked for, in the order of the Autonomous Completion Directive
(6 December 2026). Evidence for "Tested" entries is in [IMPLEMENTATION-LEDGER.md](IMPLEMENTATION-LEDGER.md),
[AI-WORKSPACE.md](AI-WORKSPACE.md) and [PROGRESS.md](PROGRESS.md), which also lists what is waiting for the owner. Section 1
was audited against the code on 7 December 2026: [AUDIT-2026-12-07.md](AUDIT-2026-12-07.md).

**Status words**

- **Planned**: agreed, not started.
- **In progress**: being built now.
- **Implemented**: code exists and its automated tests pass.
- **Tested**: shown working live, with real providers or real data. Fixtures are labelled as fixtures.
- **Deployed**: recorded running on the Lenovo. A merge alone does not establish deployment.
- **Blocked**: needs the owner (a password, a physical action, an approval or a decision). The blocker is named.

Rules that apply to every row: new features are built on branches and reach production only through review and the
owner's approval; nothing is marked done from mock data or simulated execution.

### Review and merge record

Of the 16 PRs in the [finish report](FINISH-REPORT.md), #60–#66, #69–#70 and #72–#75 merged.
The Universe exceptions are #67 and #68 (section 4). The offline n8n pilot [#71](https://github.com/rhyshume1997-alt/mission-control/pull/71#issuecomment-7745375287)
closed after review because phase A was already installed. Containment [#72](https://github.com/rhyshume1997-alt/mission-control/pull/72)
merged as `815f56c` with containment groundwork only. Codex, Gemini, Grok and ChatGPT remain refused.

## 1. Core AI workforce

| Item | Status | Notes |
|---|---|---|
| Claude Code through the desktop worker | Deployed | Production executions `960a04a7`, `16ae6cd9`, `69e7b8dc`. Subscription sign-in, no API key. |
| Codex through the desktop worker | Blocked (containment) | Production review `69e7b8dc` predates the [containment restrictions](OZO.md). Main refuses execution pending clearance. |
| Gemini through the Antigravity CLI (`agy`) | Blocked (containment) | The live deny probes and production review `16ae6cd9` predate the same restriction. Main refuses execution. |
| Grok Build | Blocked (containment) | Earlier live runs refused writes. Main now refuses execution pending clearance. |
| ChatGPT executor | Blocked (containment) | [Read-only diagnosis](CHATGPT-EXECUTOR.md) merged in #73. Sign-in alone cannot enable execution. |
| Muse (Meta) | Tested (manual) | Chat `6a1c4989` exercised the manual handoff with a fixture reply. No automated provider access. |
| Delegation with an independent reviewer | Deployed | Production run `16ae6cd9` used a separate reviewer. Current plans must respect [executor clearance](OZO.md) and owner approval. |
| Ozo choosing which agents take a task | Implemented | Ozo proposes a plan from worker capabilities and recorded runs. The owner approves the exact plan. Changing tools requires fresh approval. Restricted tools cannot start. See [Ozo](OZO.md). |
| Parallel execution of independent steps | Implemented | Up to two independent steps may run together within agent limits and budget headroom. Dependent steps stay ordered. [Workforce checks](WORKFORCE-COMPLETION.md) used fixtures. |
| A delegated step that is waiting says why | Implemented | No worker online, the tool missing or refused for now (memory, GPU, job limit) on the online worker, the worker gone quiet or its lease on the step run out, or the budget holding the step. Not run live. |
| A claimed job is confirmed with Mission Control just before a tool launches | Implemented | A job cancelled, stopped or expired while its claim was in transit is never launched. Worker end-to-end tests with stub tools. Needs the desktop worker updated with the host. Not run live. |
| Execution Centre with live session views | Deployed | Per-agent log, token use and stop. |
| Intervention mid-run (a note to the next step) | Tested | Gemini followed one live (`a11fd837`). |
| Cancellation | Tested | Live execution `fe4e6cc9` was cancelled. A separate live check confirmed process-tree termination. Automated tests cover cleanup of budget-blocked steps. |
| Persistent conversation history | Tested | Reloaded intact after a restart. Production restart test not yet run. |
| Cross-conversation memory, local-only by default | Tested | Recall cites its source; projects stay isolated. Production permission check not yet run. |
| Claude and ChatGPT export import | Tested (fixture) | [Local Qwen recalled a labelled ChatGPT fixture](AI-WORKSPACE.md) in a live session. Neither import has a recorded real-export check. |
| Resisting instructions hidden in files and pages | Tested | Production: Gemini **attempted** the planted canary read twice and Antigravity refused it; Claude Code and Codex reported the injection and ignored it. |
| Refused agent actions recorded as security events | Implemented | Claude Code completed a live containment canary on 10 December 2026. See [Security](SECURITY.md) and [Executor containment](EXECUTOR-CONTAINMENT.md). Automated tests cover refusal reporting for the remaining restricted executors. Their live containment acceptance remains outstanding. |
| Token budgets: hard limits on reservations | Deployed | Spend-cap refusal tested. A step reserves its tokens before it starts and nothing starts that does not fit. Usage is settled from the tool's own report afterwards: a subscription tool cannot be stopped at a token count, so a step can overrun; overruns are recorded and charged as far as the limit allows. |
| Reservations sized by the expected task, hard caps unchanged | Implemented | Estimator and host tests cover task sizing under the existing caps. |
| Emergency stop | Implemented | [Audit](AUDIT-2026-12-07.md) covers queued work and restart behaviour. The live single-run cancellation does not verify the global stop. |
| Develop access switch (`MC_EXEC_DEVELOP`, off) | Deployed | Off in production; production repositories limited to `exec-test`. |

## 2. Qwen Ops (local operations assistant)

These are recorded desktop checks for `mission-tools/qwen-ops`, which lives outside this repository.
[Progress](PROGRESS.md) records the supervised run. The diagnostic in #69 did not repeat it.

| Item | Status | Notes |
|---|---|---|
| Qwen 2.5 Coder 14B through OpenCode 2.4.5, own data folder, owner's OpenCode data untouched | Tested | Existing model reused, nothing downloaded. |
| Deny-by-default permissions: workspace-only files, exact command allow-list, no web | Tested | `whoami`, outside read, `../escape.txt` and `Get-Date; whoami` all refused by OpenCode. |
| Persistent task queue with grounded results | Tested | Every step graded from real tool events; unverified answers marked. Operations check 6 of 6 verified. |
| Supervisor: single instance, auto-restart with back-off, adapter health checks | Tested | Killed adapter and runner back within 2 s; duplicate launch exits. |
| Starts hidden at Windows logon, no administrator rights | Tested | Startup-folder shortcut through `conhost --headless`; cold start gave one copy of each, no window. |
| Restricted SSH key for the Lenovo check | Tested | Forced read-only command with `restrict`; shell, terminal and forwarding refused. Personal key never used. |
| Claude Code delegating to Qwen | Tested | Health, worker, resources, homelab and configuration checks delegated and returned. |
| Codex and Mission Control delegating to Qwen | Planned | General task handoff remains open. Sys has a limited local investigation path. The [Ollama and Qwen diagnostic](OLLAMA-DIAGNOSIS.md) in #69 only checks availability. |
| Counts computed by the probe, not by Qwen | Tested | Qwen miscounted 28 services as 25; probes now return counts. |

## 3. Interface audit

| Item | Status | Notes |
|---|---|---|
| One page frame: every title at the same position | Implemented | Shared layout measured at 1920 and 1280 px. See [interface audit](INTERFACE-AUDIT.md). |
| `/projects` placeholder replaced by the Projects page | Implemented | The Projects page uses the shared frame. |
| Every page at desktop, tablet and phone widths; sage green and cream | Implemented | [Chromium checks](INTERFACE-AUDIT.md) covered 375, 768 and 1280 px, touch targets and sidebar behaviour. [Follow-up evidence](evidence/interface-finish-2026-12-09/) includes dark theme and fixture records. Physical layout checks remain. |
| No placeholders anywhere | Implemented | The "Phase 1" wording, the always-refused Automations and Wake on LAN buttons, the disabled secret field on Integrations and the old phase list on Help are replaced with the current facts and links to where each thing lives. Office artwork marked provisional stays (artwork work). |

## 4. Living office

| Item | Status | Notes |
|---|---|---|
| Simulation: floor grid from the furniture, A* paths, avoidance, routines, depth | Implemented | [Living office](LIVING-OFFICE.md) covers A* paths, cell reservations, idle routines and real task states. Idle activity is labelled. |
| Drawing the office from the simulation, directional walking | Implemented | The isometric office plays directional clips where available. See [office evidence](evidence/bench-life-2026-12-07/). |
| Renderer choice: DOM, Canvas 2D or PixiJS, measured | Implemented | The [renderer comparison](RENDERER-BENCHMARK.md) selected DOM. The production build measured 57 fps for all three, with DOM using the least CPU and memory. |
| Click a character: status, prompt box, conversation, task controls, execution details | Implemented | The profile opens prompts, the related conversation, execution details and stop controls. See the 6 December [profile checks](PROGRESS.md). |
| Eight characters with personalities and routines, including Sys | Implemented | All eight have office routines. Sys patrols during idle time and inspects recorded incidents. |
| Animation frames: walk, sit, blink, talk, sleep | Implemented (partial) | [Office packs](LIVING-OFFICE.md) use v0.2 for Ozo and Claude and v0.3 for the other six. Some clips and directions still fall back to a static pose. Desktop walking has separate checks below. |

### Universe

| Item | Status | Notes |
|---|---|---|
| Universe and Time Machine | Implemented | #37–#39 added spacecraft, search, replay and security views. #66 checks journeys against recorded activity and verifies read-only replay. |
| Realistic Universe | Blocked (owner tablet check) | #41 and #44 closed as superseded. [#67](https://github.com/rhyshume1997-alt/mission-control/pull/67#issuecomment-7680215046) also closed unmerged, superseded by the Three.js draft [#77](https://github.com/rhyshume1997-alt/mission-control/pull/77). Physical tablet validation remains. |
| Interactive stations and desktop characters | Blocked (owner desktop check) | Draft [#76](https://github.com/rhyshume1997-alt/mission-control/pull/76) builds on #77. Physical companion and tablet checks remain. |
| Walking for all eight companions | Blocked (owner walking check) | Draft [#68](https://github.com/rhyshume1997-alt/mission-control/pull/68) keeps walking off by default. The owner still needs to try it on the desktop. |

## 5. Windows desktop companion

| Item | Status | Notes |
|---|---|---|
| Characters on both monitors, transparent click-through windows, tray, hide shortcut | Implemented | Windows companion with transparent windows, click-through, tray and hide shortcut. Choose all monitors or primary only. Physical desktop checks remain. |
| Gaming and focus modes; full-screen auto-hide | Implemented | Focus offers Off, Only Ozo or Hide everyone. Gaming mode can pause manually. Full-screen apps and foreground heavy apps such as Resolve automatically hide characters and stop animation and polling. See the [README](../desktop-companion/README.md) and [PauseRules.cs](../desktop-companion/src/Core/PauseRules.cs). |
| Synchronised with Mission Control | Implemented | Polls the read-only feed every 10 seconds by default. Stale reports lose live status. #64 and #74 cover pause and viewer access with automated checks. |
| Read-only viewer-device token and `GET /api/v1/office/companion` | Implemented | Migration `0031_viewer_devices.sql`, in main. The operator creates, lists and revokes tokens on the Agents page ("Viewer devices"); a token reads only presence and status words and the pending-approval count, and every other route treats it as anonymous. Unit and host tests pass; used by the desktop companion (`desktop-companion/`). |
| Interactive companion credential (chat, prompt, approvals), host side | Implemented | [Companion API](COMPANION-API.md) covers host-bound credentials, expiry, rotation, revocation, versioned approval decisions and opt-in work scope (migrations 0045 and 0046). Separate from viewer access. |
| Measured use alongside DaVinci Resolve, Ollama and games | Blocked (owner desktop check) | The owner still needs to measure simultaneous Resolve, Ollama and game workloads. Automated pause checks cover the rules only. |

## 6. Sys, the security officer

| Item | Status | Notes |
|---|---|---|
| Collectors: Defender, Event Logs, Windows Firewall, network | Implemented (fixture only on the host) | Defender status and detection history, Firewall and event counts on the desktop; tailnet devices and Lenovo listening ports through `sysSources`. Read live on the desktop, unelevated; No end-to-end Sys reading is recorded. #78 and #79 added console-free startup. Windows telemetry was paused at the last report. See [SYS-COVERAGE.md](SYS-COVERAGE.md). |
| Sysmon | Blocked (owner install) | Collector support and a reviewed minimal config built; install checklist in [SYSMON.md](SYSMON.md). Not installed. |
| AdGuard and Uptime Kuma events | Implemented (Kuma only) | [Sys coverage](SYS-COVERAGE.md) records a fixture check for the Kuma reader. No live ingestion recorded. AdGuard blocked threats still lack a reader. |
| Deterministic rules, incident history, daily briefing | Implemented | Versioned rules, incident history, daily briefing, monitoring gaps and the read-only radar and observatory (#39). |
| Agent audit events (refused actions) as a source | Implemented | Failed sign-ins, gate refusals, worker permission refusals, refused worker and collector credentials, budget limits. AI workspace monthly-cap refusals not yet recorded. |
| Relay to Ozo | Implemented | [Sys coverage](SYS-COVERAGE.md) describes automatic notices and local read-only Qwen investigations. A fuller relay needs owner approval. |
| Known-devices, ports and programs lists | Blocked (owner review) | The owner approves them on the Security page; until then the rules report "could not check". |

## 7. Homelab

The [deployment record](DEPLOYMENT-READINESS.md) documents a historical Mission Control release.
The last Lenovo application pin reported by the owner was `c3a7df4`. Current live verification remains outstanding. Installation reports below are separate from recorded live checks.

Nothing here changes household DNS, DHCP, firewall rules or routing without a tested plan, a rollback and the owner's
approval.

| Item | Status | Notes |
|---|---|---|
| Mission Control on the Lenovo, Tailscale Serve only, sign-in required | Deployed | `https://homelab.tail2152e0.ts.net`; no Funnel, no port forwarding. |
| Desktop as the executor (pull worker over Tailscale) | Deployed | Worker `wk-be1efed0e6be2b1f` enrolled and ran production jobs. [Lifecycle checks](WORKER-LIFECYCLE-TEST-RESULTS.md) do not establish the installed worker version. |
| Lenovo resources measured | Tested | Read-only probe: 7.1 GB RAM (5.7 GB available), 98 GB disk (84 GB free), load 0.17. |
| Uptime Kuma and Jellyfin | Implemented | Owner reports both installed on the Lenovo. [Homelab test results](homelab/TEST-RESULTS.md) cover isolated checks. No Lenovo health run recorded here. |
| n8n | Implemented (phase A installed) | The [#71 closure](https://github.com/rhyshume1997-alt/mission-control/pull/71#issuecomment-7745375287) records the live phase A installation. An isolated backup and restore rehearsal and a second protected key copy remain. |
| Umami, SearXNG, Stirling PDF, ntfy, Immich, Nextcloud, Paperless-ngx | Implemented (preparation only) | Prepared, not installed. [Compose files and installation tools](../deploy/homelab/) are on main. Follow the [install order](homelab/INSTALL-ORDER.md) before enabling any service. |
| AdGuard Home, tested on one device first | Tested (one-device trial) | The owner’s iPhone passed the DNS challenge on 14 December 2026 ([#84](https://github.com/rhyshume1997-alt/mission-control/pull/84#issuecomment-7745374348), closed after review). The one-device trial started that day. Full acceptance requires [follow-up checks](../deploy/homelab/adguard/INTEGRATION-CHECKLIST.md) and cannot happen before 21 December 2026. #82 and #83 added named-client checks and a configurable admin port. Household DNS remains outside the trial. |
| Tailscale exit node | Planned | The reversible plan and read-only inspection merged in #81. Exit routing is not enabled. An owner-approved trial and rollback checks remain. |
| NAS preparation | Planned | [Recovery design](RECOVERY-V0.9.md) covers off-host storage. Mounting the share and verifying a copy remain owner tasks. |
| Health indicators for every service | Implemented | Kiosk Services: Uptime Kuma first, then the Lenovo's running containers (worst container per service); "Not running" when none. See [RELIABILITY.md](RELIABILITY.md). |

## 8. Digital Growth Studio

**Implemented** [read-only integrations](BUSINESS-LIVE-V1.2.md) include website availability and n8n execution history.
Checks used local doubles. **Planned** work includes enquiries and onboarding, website audits, client monitoring and
monthly reports, prospect research and content support. Client data stays isolated; nothing is sent externally without authorisation.

## 9. Tablet kiosk

| Item | Status | Notes |
|---|---|---|
| Tablet page: Wake Lock and night dimming | Implemented | `/tablet` supports Wake Lock and night dimming. [Command Centre](COMMAND-CENTRE.md) adds command, ambient and Universe modes to `/kiosk`. |
| Kiosk: full-screen office, activity, approvals, health, reconnect, burn-in protection, touch controls | Implemented (not yet on the device) | `/kiosk`: office, Sys monitoring, service tiles, approvals count, reconnection with backoff, wake lock, night dimming, panel rotation, per-device settings. Burn-in protection is the night dimming and panel rotation only; there is no pixel shift. Unit tests and checklist in `docs/TABLET-ACCEPTANCE.md`. |
| PWA: Ozo icon, manifest, no caching of sensitive data | Implemented (not yet on the device) | `public/kiosk.webmanifest` (start `/kiosk`, fullscreen, sage and cream, Ozo icons), `public/kiosk-sw.js` (offline page and content-hashed build files only; never `/api/`, pages or errors). Installing and Tailscale Serve HTTPS behaviour need the real tablet. |
| Check on the real tablet | Blocked (device) | Run the [tablet checklist](TABLET-ACCEPTANCE.md) on the physical device. #64 and #74 cover viewer permissions in automated tests. |

## 10. Character voices

**Implemented in part. Physical validation and integration with the existing desktop deployment outstanding.**
The [web prototype](VOICES.md) supports local speech and editable dictation. The companion hotkey remains outstanding.
The [Chromium desktop bridge](VOICES-ARCHITECTURE.md) is disabled pending owner installation and physical checks.

## 11. Reliability

| Item | Status | Notes |
|---|---|---|
| Local encrypted backup | Tested | The [implementation ledger](IMPLEMENTATION-LEDGER.md) records verified encrypted backup `bk-f07d76ba99af` on the Lenovo. |
| Restore into a separate folder | Tested (desktop) | Not yet run on the Lenovo. |
| Encrypted off-box backups | Blocked (owner setup) | [Encrypted backup and restic tools](../deploy/homelab/backup/) merged in #35. The owner needs to choose a destination, supply credentials and verify the off-host copy. |
| Health monitoring, log rotation, disk limits | Implemented | Health watch every minute: Mission Control's disk and storage budget, the Lenovo's disks (90% and 97%), a silent Lenovo, unhealthy or restarting containers. Container logs were already capped at 10 MB x 3 in every Compose file. |
| Dependency and provider checks; maintenance report | Implemented (partly) | Maintenance report on the Backups page, saved as Markdown. Dependencies: pinning checked here, vulnerabilities in CI. Providers are still checked by hand (Connections, Test connections). |
| Update and rollback procedure | Implemented (docs) | [Deployment checks](DEPLOYMENT-READINESS.md) pin the expected commit. Rollback after a schema upgrade requires the pre-upgrade backup. |
| Notifications without flooding | Implemented | Health notices: one row per problem, posted on start, when worse and daily; resolved after 15 clear minutes; at most six an hour; a returning problem is shown again. Sys already had its own hourly cap. |
| Portability (move to new hardware) | Implemented (docs) | [MOVING.md](MOVING.md): a checklist built on the existing backup, restore and install scripts. Not rehearsed. |

## Earlier foundation

Interface, tablet panel, SQLite host, sessions, collectors, backup and restore, Local AI inventory (v0.6,
[LOCAL-AI-V0.6.md](LOCAL-AI-V0.6.md)), business agent library (v0.7, [AGENT-LIBRARY-V0.7.md](AGENT-LIBRARY-V0.7.md)),
workflows and the Ozo relay.
