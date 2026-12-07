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
| Install Uptime Kuma | Needs `sudo` on the Lenovo. Connect with `ssh -L 3001:127.0.0.1:3001`, run `deploy/homelab/uptime-kuma/install.sh`, create your admin account at `http://localhost:3001`, then run it with `--serve` for the tailnet and limit port 3443 to your devices in your tailnet rules. Steps in its README | Installed 7 Dec, 07:48. Next: create the admin account at the desktop (`ssh -L 3001:127.0.0.1:3001 rhys@homelab`, open `http://localhost:3001`, SQLite), then `--serve`, monitors, reboot check and restore rehearsal |
| Jellyfin, n8n and the rest | Installing needs `sudo`; prepared one at a time after Uptime Kuma | Next |
| Sysmon and AdGuard Home | Security and household-network changes need approval | Not requested yet |
| Animation frames (walk, sit, blink and others) for all characters | New artwork; see [CHARACTER-ASSET-GAPS.md](CHARACTER-ASSET-GAPS.md) | Not started |
| Deploy the reviewed branches | Release candidate `ebf991b` on `claude/release-candidate`: sized reservations, security events, layout, living office with Sys, Uptime Kuma files. Production deploys need your approval and `sudo` | Deployed 7 Dec, 07:37 UTC |
| Look at Sys | He is in the office provisionally (Character lab shows his frames). Keep him, or ask for changes | Waiting |

## Done

| When (UTC) | What | Evidence |
|---|---|---|
| 6 Dec, 23:36 | Uptime Kuma prepared for the owner (first homelab service): official image pinned by digest, listens on loopback only, no Docker socket, bounded resources; one install script that checks it is private and only publishes to the tailnet when asked | Branch `claude/homelab-uptime-kuma`; 9 tests, including the install script against stand-in commands. Not installed |
| 7 Dec, 00:05 | Uptime Kuma installer hardened after review: checks IPv4 and IPv6 listeners, the running image digest, restart policy, data volume and non-root user; publishes to the tailnet only once an admin account exists, keeps every existing Serve address, withdraws Kuma's if Funnel is on; a failed first install removes only what it created. The new tests found and fixed a bug that would have stopped the real install | `e1dd00d`; 13 tests pass (Compose render skipped without Docker). Release candidate now `606aaae` (only homelab files changed since `c08b78a`). Not installed |
| 7 Dec, 00:20 | Kuma installer: `--serve` never takes over Tailscale Serve port 3443 (web or raw TCP), changes nothing if it is already Kuma's, and saves the previous Serve setup (root only) first; README has recovery steps; `--admin-account-exists` is the owner's confirmation only | `77da806`; 14 stand-in tests. Release candidate now `ebf991b` (homelab files only since `c08b78a`) |
| 7 Dec, 01:10 | Sys reads Uptime Kuma: the Lenovo's collector reads one status page from a fixed loopback address, classifies and counts monitors itself; Mission Control re-validates, recounts, stores it apart from core telemetry and shows it in Sys's profile, never as healthy unless current and valid. Independent review found 2 bugs and 1 risk (long names refused, cut reports hiding missing monitors, request size); all fixed with tests | Branch `claude/sys-kuma-monitoring`, `e96c4b4`: 94 collector tests, 23 TypeScript tests, built and checked in a browser against a fixture feed (screenshots in its `docs/evidence`). Not in the release candidate yet; no live Kuma |
| 7 Dec, 07:48 | Uptime Kuma installed by the owner with `~/mc-kuma-install.sh`: files from `95aab81` (6, each matching the commit); answering HTTP 302; listening on `127.0.0.1:3001` only (IPv4 and IPv6 checked); pinned digest; `unless-stopped`; no Docker socket; user 1000; data volume writable; refused on all six other addresses (home network, tailnet, IPv6, both Docker bridges). Admin account not created yet; nothing published | Install log `~/mc-kuma-install.log`. The script stopped before its own measurements (no output after its step 4 heading; the install was complete); measured read-only instead: Kuma's node process 150 MB resident (limit 384 MB), CPU about 0 over 20 s with no monitors yet; Lenovo 5.5 GB available, load 0.3, disk 82 GB free; Mission Control health `ok` throughout. Still to do: measure again with monitors, reboot recovery, restore rehearsal |
| 7 Dec, 08:10 | Kuma install prepared: `claude/homelab-uptime-kuma` at `95aab81` pushed to the Lenovo (checkout untouched) and `~/mc-kuma-install.sh` copied. It extracts only the homelab and backup files and checks each against the commit (nothing stale or extra), runs `install.sh`, tries Kuma on every other address of the Lenovo (home network, tailnet, IPv6, Docker bridges; all must refuse, or Kuma is stopped), then measures CPU, memory, image and data. ChatGPT approved; still to do before Kuma counts as commissioned: reboot recovery and a real database restore. Sys release 2 acceptance tests added: compatibility, failure isolation, freshness, collector restart | Script SHA-256 `b43db9b5…`, same on both machines; 23 stand-in checks. `dbe86e5` on `claude/sys-kuma-monitoring`: 95 collector and 27 TypeScript tests. Not installed yet |
| 7 Dec, 07:37 | `ebf991b` deployed to production by the owner with `~/mc-rc-upgrade.sh`, from their phone over Tailscale. Linux tests first: typecheck, 518 of 518 mission tests, collector tests, 20 script tests (18 skipped, the Compose stage tests); then dry run, go-ahead, stop, verified cold backup (4 files, gzip intact, SHA-256 `47ef00ab…`), install, health. The first run stopped at the go-ahead because the phone keyboard changed the typed word; the script now compares letters only, ignoring case, and reuses a same-day test pass for the same commit (49 stand-in checks) | Health `ok` on the Lenovo and over Tailscale; container healthy; checkout `claude/release-candidate` at `ebf991b`; office serves eight characters; desktop worker had one failed heartbeat during the restart and none since. Owner sign-in after the upgrade: not yet checked |
| 7 Dec, 02:20 | Owner's Kuma checklist (7 Dec): host networking kept for Kuma only, bound to loopback, recorded as an approved exception; Mission Control networking unchanged; later services on isolated Docker networks. Nine of ten pre-install checks were already in the installer; the gap was restore. Added: restore into a new volume, the verified volume recorded so a pruned container never comes back on the wrong data, refusal of a restore target that is missing, holds no `kuma.db`, or belongs to something else; a rehearsal step in the README. Independent review found 4 issues in the first version; all fixed | `95aab81` on `claude/homelab-uptime-kuma`; 16 stand-in tests pass, 1 needs Docker (runs on the Lenovo). Not installed. Not in `ebf991b`: Kuma is installed from these reviewed files after the release is verified |
| 7 Dec, 01:40 | Owner approved deploying `ebf991b`. Pushed `claude/release-candidate` to the Lenovo (checkout untouched, still on `41f3f3c`) and copied `~/mc-rc-upgrade.sh`: Linux tests (typecheck, mission, collectors, Compose, Kuma installer and backup scripts) in a throwaway container, dry run, owner types `DEPLOY`, stop, verified cold backup, install, health on the Lenovo and over Tailscale. If anything fails before the new version is healthy it reinstalls `41f3f3c` (same migrations, 0022) | Script SHA-256 `27aa4c26…`, identical on both machines; 39 stand-in checks over 9 scenarios (wrong commit, failed tests, no go-ahead, failed backup, failed install, failed health, failed put-back, success, local changes). Not yet run on the Lenovo |
| 6 Dec, 23:31 | Sys is in the office as the eighth character, provisionally: walks with his converted frames (seen stepping through them), stands as a walk frame of the same size, security desk, shows as not connected | `e845995`; 29 character tests; [screenshot](https://github.com/rhyshume1997-alt/mission-control/blob/claude/living-office/docs/evidence/office-with-sys-2026-12-06.png) |
| 6 Dec, 23:25 | Release candidate branch `claude/release-candidate`: production line plus layout, living office and budget branches, merged cleanly. Typecheck (app and worker) and build pass; mission suite 512 of 516 (the same 4 Windows-only file-mode checks); lint 0 errors | `3571227`, worktree `mc-release` |
| 6 Dec, 23:23 | Sys frames: shadow patches between the legs removed; idle, walk and patrol each cycle through 6 frames in headless Chrome. Still provisional and not in the office. Idle stands about 20% taller than the walk | `c8dfb56`; [check on the floor](https://github.com/rhyshume1997-alt/mission-control/blob/claude/living-office/docs/evidence/sys-frames-on-floor.png) |
| 6 Dec, 23:22 | Renderer rerun on a production build: DOM 11.8% of a core and 493 MB, Canvas 2D 14.7% and 587 MB, PixiJS 15.2% and 557 MB, all 57 fps. DOM for 10 minutes: no memory growth (heap 11.0 to 9.9 MB) | `c8dfb56`, RENDERER-BENCHMARK.md |
| 6 Dec, 23:20 | Token reservations stress-tested (review condition): two database connections cannot reserve one budget twice; impossible worker reports refused; wrong counts stay within the clamp. Fixed a real gap: a NaN usage figure passed through settlement | `8ef366e`; 39 of 39 in the affected files; the new test fails without the fix |
| 6 Dec, 23:03 | Character profile: ask the character (delegated work with a different reviewer, an Ozo chat or a Muse brief), open the conversation behind its work, watch it and stop it after a confirmation. Same APIs, gates and budgets as the chat page. Live send not yet run: needs a reviewed deploy | Branch `claude/living-office` `bc82fee`; checked in a sandbox for the unavailable states |
| 6 Dec, 23:03 | Renderer comparison, same scene and assets, real GPU: DOM, Canvas 2D and PixiJS hold the same frame rate; DOM uses the least CPU and memory, PixiJS the most memory. Office stays on DOM; PixiJS stays in the lab | [RENDERER-BENCHMARK.md](https://github.com/rhyshume1997-alt/mission-control/blob/claude/living-office/docs/RENDERER-BENCHMARK.md) on `claude/living-office` |
| 6 Dec, 22:45 | Living office drawn from the simulation: idle characters stroll on real paths and return when work arrives. The bouncing still that stood in for walking is gone; without walk frames a walker is a plain still | `6e51ace`; 27 tests; all seven characters walked in a 30 s measured run |
| 6 Dec, 22:38 | Token reservations sized by the task (tool, role, access, repository, brief, measured history), hard caps unchanged; refused agent actions recorded as redacted security events for Sys | Branch `claude/budget-and-security-events`; 28 new tests; mission suite 498 of 502 (the 4 known Windows file-mode failures) |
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

1. Owner signs in after the `ebf991b` upgrade.
2. Install Uptime Kuma on your approval, rehearse a restore, measure its CPU, memory and disk, and show real monitoring (a controlled outage) before Jellyfin.
3. Sys reading Uptime Kuma (release 2): read-only status page, validated and counted in code; acceptance checks for compatibility, failure isolation, freshness, collector restart and a real outage, with the desktop switched off.
4. Homelab, one service at a time, each on its own isolated Docker network where practical: Jellyfin next, then n8n, then AdGuard Home on one device (household DNS: separate approval).
5. Stop test on a running mission; persistence after a restart; memory permissions in production.
6. Interface audit at tablet and phone widths.
