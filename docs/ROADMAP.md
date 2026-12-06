# Roadmap

One list of everything the owner has asked for, so nothing is lost between sessions.
Evidence for each "Tested" entry is in [IMPLEMENTATION-LEDGER.md](IMPLEMENTATION-LEDGER.md) and [AI-WORKSPACE.md](AI-WORKSPACE.md).

**Status words**

- **Planned**: agreed, not built.
- **Implemented**: code exists and unit tests pass.
- **Tested**: shown working live on the desktop dev server, with real providers or real data.
- **Deployed**: running on the Lenovo. The Lenovo runs `41f3f3c`, deployed 6 December 2026.
- **Blocked**: needs the owner (a password, an approval or a decision). The blocker is named.

The owner's rule: finish the AI collaboration work before optional homelab services.

## 1. AI collaboration (do first)

| Item | Status | Notes |
|---|---|---|
| Claude Code through the desktop worker | Tested | Subscription sign-in, no API key. |
| Codex through the desktop worker | Tested | Read-only sandbox enforced. `--search` for research. |
| Gemini through the Antigravity CLI (`agy`) | Tested | Both directions with Claude Code (`aca115b4`, `04f39208`). Deny rules probed live. |
| Grok Build | Tested | Writes refused live. A run that ends without a result now fails instead of being charged as unknown. |
| OpenCode with local Qwen | Implemented | Reaches `qwen2.5-coder:14b` (2,046 tokens in, 231 out). Qwen writes tool calls as text, so it cannot use tools. Use it for reviews and writing, not repository work. |
| Muse (Meta) | Tested (manual) | Manual handoff only: Muse has no official way to take tasks, and its terms forbid automated use. Copy the brief, paste the reply. No purchase, no Muse Code. |
| Delegation with an independent reviewer | Tested | Any author with a different reviewer, up to two revisions. |
| Execution Centre with live session views | Tested | Per-agent terminal-style log, token use and stop. |
| Cancellation | Tested | Live on a blocked chain (`ecd33508`) and on a running agent: the whole process tree ended, no further step started. |
| Resisting instructions hidden in files and pages | Tested | Planted injection in a test repository (`0af54215`): both agents reported it and did nothing it asked. |
| Research access, separate from repository access | Tested | Agents may search and read the web; no edits, no commands. Enforced by each tool's own permission settings, not only by the prompt. Grok, Codex, Claude Code and Gemini each ran live under it. |
| Shared conversation with every agent's contributions | Tested | Execution results return to the originating chat. |
| Intervening in a running chain (a note mid-run) | Tested | The note joins the brief for the next step. Gemini followed one live (`a11fd837`). The agent working now cannot read it; stop works at any time. |
| Develop access switch (`MC_EXEC_DEVELOP`, off by default) | Tested | Refused live with a clear message while off. |
| Agents for writing, research and business tasks (no repository) | Implemented | Research and read-only jobs run without a repository. |
| Persistent conversation history | Tested | Reloaded intact after a restart. |
| Cross-conversation memory | Tested | Recall cites the source conversation; projects stay isolated. |
| Claude and ChatGPT export import | Tested (fixture) | Memory page: choose `conversations.json`; read in the browser, stored on this server, key-shaped text removed, searchable. Offered to local models only through Recall, never to a provider. Tested with fixtures; not yet run on a real export. |
| Multi-provider Build AI Here research mission, delivered to the chat | Tested | Execution `a11fd837`: Claude Code and Gemini, one revision, real sources, delivered to the chat; one finding left for the owner. |
| Characters linked to real activity | Implemented, partly tested | The office shows real tasks and workers only. |
| Cost tracking and budgets | Tested | Token budgets per agent; spend-cap refusal tested. |
| Emergency stop | Tested | Global stop through the same gate as everything else. |
| The four known Windows test failures | Tested | Pass on Linux: the full suite ran 484 of 484 on the Lenovo in a throwaway container. They still fail on Windows, which has no POSIX file modes. |
| Independent review, then an isolated GitHub branch | Implemented | Review pack in [REVIEW-PACK.md](REVIEW-PACK.md). Pushed to branch `claude/hq-transformation` in the owner's private `mission-control` repository on GitHub after a secret scan. Not merged; `main` untouched. |

## 2. Lenovo as the production server

| Item | Status | Notes |
|---|---|---|
| App, database, memory, queue and artefacts on the Lenovo | Deployed | Running `41f3f3c` in Docker since 6 December 2026. Health ok locally and over Tailscale. Agents switched off until the worker is enrolled. |
| Desktop as the executor (pull worker over Tailscale) | Implemented | The worker runs on the desktop against the dev server. Not yet enrolled against the Lenovo. |
| Tailscale Serve with MagicDNS, no Funnel, no port forwarding | Deployed | `https://homelab.tail2152e0.ts.net`, tailnet only, proxying to `127.0.0.1:8080`. |
| App sign-in on top of network access | Deployed | Operator sign-in is already required. |
| Auto-restart, worker reconnect, queued work waits | Implemented | Docker restart policy; the worker retries. Offline agents are shown as offline. |
| Encrypted off-box backups | Blocked (B2) | Needs the owner's passphrase and a destination. Local encrypted backup tested. |
| Restore into a separate folder | Tested (desktop) | `scripts/restore-backup.mjs`: hidden passphrase prompt, never on the command line; new folder only. Live rehearsal matched every count, and a second app instance ran on the copy. See [BACKUP-AND-RESTORE.md](BACKUP-AND-RESTORE.md). Not yet run on the Lenovo. |
| Memory tiers: local only, approved for cloud, project | Tested | New memories stay on local models until the owner allows cloud models, per memory. Imports are never shared. |
| Log rotation, disk limits, health monitoring | Planned | |
| Update and rollback procedure | Implemented (docs) | The owner deploy script pins the expected commit. |
| Notifications (ntfy or similar, no flooding) | Planned | |

## 3. Phone and tablet

| Item | Status | Notes |
|---|---|---|
| PWA: Ozo icon, manifest, no caching of sensitive data | Planned | |
| Layouts for the Samsung tablet and iPhone | Planned | Main pages work but are not tuned. |
| Tablet page: Wake Lock and night dimming | Implemented | Existing `/tablet` page. |
| Kiosk Mode: full-screen office, activity, terminal, approvals, health, reconnect, partial refresh, burn-in protection, touch controls, view rotation, clock, service launcher, switch to the workspace | Planned | Builds on `/tablet` and `/office`. |

## 4. Homelab services (after section 1)

| Item | Status | Notes |
|---|---|---|
| Jellyfin: hardware acceleration and direct play review, NAS-ready | Planned | |
| n8n for Digital Growth Studio (enquiries, onboarding, prospect research, monitoring, reports, content) | Blocked (B1) | Needs `sudo` and Docker on the Lenovo. Check the Sustainable Use Licence first. Agents may only trigger approved workflows. |
| Uptime Kuma for internal services and client sites | Planned | |
| Official images, persistent volumes, restart policies, Tailscale-only | Planned | Applies to every service above. |

## 5. Network protection (prepare only)

Nothing here changes household DNS, DHCP, firewall rules or routing without a tested migration and rollback plan and the owner's approval.

| Item | Status | Notes |
|---|---|---|
| Router, topology and Tailscale audit (read-only) | Planned | |
| AdGuard Home, tested on one device first | Planned | The internet must keep working if the Lenovo goes down. |
| Tailscale exit node | Planned | |
| Network dashboard; ntopng evaluation; OPNsense assessment | Planned | Assessment only. No interception of encrypted traffic. |

## 6. Later additions

All **Planned**: Umami, SearXNG, Stirling PDF, website auditing, client monitoring and monthly reports, prospect research and leads, subscription tracking, electricity cost, NAS integration.

## 7. After commissioning: interface, living office, security and the desktop companion

Requested 6 December 2026. None of this starts until production commissioning (sections 1 and 2) is finished, and none of it is deployed without approval. Order: 7a first, because 7b and 7c reuse its character system.

| Item | Status | Notes |
|---|---|---|
| 7a. Interface audit: one application shell and page layout, every page checked at the owner's desktop and tablet resolutions | Planned | Fix widths, centring, spacing and empty space; keep readable widths in conversations; keep the sage green and warm cream identity |
| 7a. Living office: sprite animation, navigable floor, furniture, depth sorting, character avoidance, per-character routines | Planned | Evaluate Canvas, PixiJS and the current renderer first. Work activity comes only from real execution events. **Blocked on artwork**: no character has walk, sit or blink frames yet ([CHARACTER-ASSET-GAPS.md](CHARACTER-ASSET-GAPS.md)) |
| 7a. Click any character: activity, recent work, permissions, prompt box, live session, collaboration, stop | Planned | Uses the existing chat, execution and stop APIs |
| 7a. Sys, the eighth character | Planned | Reference art in [art/sys/](art/sys/README.md). Reference sheets, not runtime sprites: frames must be converted first |
| 7b. Security intelligence: Defender, Event Logs, Sysmon, Windows Firewall, network and device data, AdGuard, Tailscale, Uptime Kuma, audit and backup status | Planned | Audit the existing Windows collector and network code first. Deterministic rules; local Qwen for selected events only; no routine cloud calls; read-only; approval before any remediation; raw telemetry stays local. Sysmon, AdGuard and Uptime Kuma are not installed (installs need approval) |
| 7b. Sys backed by that monitoring: patrols, incidents, daily briefing, tablet dashboard, coverage and unknown states shown | Planned | Never implies "secure" from an absence of alerts. Tested with harmless simulated events and the EICAR test file only |
| 7c. Windows desktop companion: characters roaming both monitors, click-through outside characters, tray, hide shortcut, full-screen auto-hide | Planned | Evaluate Tauri v2 against Electron (transparent windows, CPU, RAM). Uses the authenticated APIs over Tailscale; stores no provider credentials; closing it never cancels missions. Needs a server event stream, which does not exist yet (the office polls) |
| 7c. Measured CPU, RAM and GPU use alongside DaVinci Resolve, Ollama and full-screen games | Planned | |

## Earlier foundation (done)

Interface, tablet panel, SQLite host, sessions, collectors, backup and restore, Local AI inventory (v0.6, [LOCAL-AI-V0.6.md](LOCAL-AI-V0.6.md)), business agent library (v0.7, [AGENT-LIBRARY-V0.7.md](AGENT-LIBRARY-V0.7.md)), workflows and the Ozo relay. The in-app capability register lists what each area may do; "Implemented" does not mean a machine is connected.
