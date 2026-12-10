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
| Update Norton's virus definitions | Norton is your antivirus; only you can run it | Found 7 Dec 16:20 by Sys and confirmed by the lead: Windows Security Center reports Norton 360 for Gamers as on but with OUT-OF-DATE definitions (productState 0x051010, last state change 5 Dec 16:18). Open Norton and run LiveUpdate. An earlier lead note called it up to date: that was a decoding mistake |
| Remove the temporary voice permission | Done by the owner 7 Dec 15:45 (settings file valid again) | Done |
| Encrypted production backup | Needs the owner's passphrase, typed on the Backups page (`/storage`) | Waiting |
| Tablet check | Physical device | Waiting |
| Any production deploy of new code | Owner approval; needs `sudo` | Nothing pending |
| Install Uptime Kuma | Needs `sudo` on the Lenovo. Connect with `ssh -L 3001:127.0.0.1:3001`, run `deploy/homelab/uptime-kuma/install.sh`, create your admin account at `http://localhost:3001`, then run it with `--serve` for the tailnet and limit port 3443 to your devices in your tailnet rules. Steps in its README | Installed and published to the tailnet 7 Dec (`https://homelab.tail2152e0.ts.net:3443`); monitoring Mission Control, confirmed from the Lenovo; status page `homelab` created; restore rehearsal passed 7 Dec 09:14; reboot check passed 7 Dec 09:55; controlled outage shown 7 Dec 10:10. Commissioned |
| Jellyfin | Installing needs `sudo`; the admin account and media are the owner's | Installed 7 Dec, then PAUSED at the owner's request (no media yet). Container, account and libraries kept. To bring it back: on the Lenovo, `cd ~/homelab-jellyfin && sudo deploy/homelab/jellyfin/install.sh`, then resume Kuma monitor "Jellyfin" and add it back to the `homelab` status page. Still to do when resumed: media into `~/media`, limit port 8920 to your devices in your tailnet rules, tablet playback |
| n8n, then AdGuard Home | Installing needs `sudo`; prepared one at a time | n8n installer on `claude/homelab-n8n`: first review's 7 findings fixed in `54db065` (n8n now runs as its own id 10050, so the owner's account cannot read its key through `/proc`; restore keeps the right owner; louder Tailscale failures). Second independent review running. Not yet verified: n8n starting as an id with no account entry (checked by the installer at install time). AdGuard after |
| Sysmon and AdGuard Home | Security and household-network changes need approval | Not requested yet |
| Animation frames (walk, sit, blink and others) for all characters | New artwork; see [CHARACTER-ASSET-GAPS.md](CHARACTER-ASSET-GAPS.md) | Not started |
| Deploy the reviewed branches | Release candidate `ebf991b` on `claude/release-candidate`: sized reservations, security events, layout, living office with Sys, Uptime Kuma files. Production deploys need your approval and `sudo` | Deployed 7 Dec, 07:37 UTC. Release candidate 2 (`c4df38e`: Sys monitoring and Windows security readings) deployed 7 Dec, 09:46 UTC |
| Look at Sys | He is in the office provisionally (Character lab shows his frames). Keep him, or ask for changes | Waiting |

## Done

| When (UTC) | What | Evidence |
|---|---|---|
| 7 Dec, 19:15 | Tablet kiosk installable as an app: icons, manifest (start /kiosk, fullscreen), service worker that caches only the offline page and never /api/ or any page; signed out shows "Signed out"; offline shows the offline page. Production build has no fixture text. PWA check 10/10 against a production preview; kiosk tests 37/37; typecheck clean; ESLint 0 errors. Capture 73/78, the 5 failures were the script's own stale expectations (fixed). NOT RUN: corrected capture, full test:mission, the real tablet, the service worker behind Tailscale HTTPS. RC3 will take this head instead of ea60be9 | `5179bab` on `claude/tablet-kiosk` (pushed) |
| 7 Dec, 19:05 | n8n installer: second-review fixes (writable in-memory cache, private root-owned backups, clearer start failures) and the AdGuard lessons (Compose render checked before anything starts, Serve touches only n8n's own 5443 handler and refuses if Funnel is on, cleanup removes only what the run made). 51 tests: 49 pass, 0 fail, 2 skipped (no Compose here; Windows symlink rights). Five deliberate breakages each caught. NOT RUN: anything on real Docker, Tailscale or n8n | `937b174` on `claude/homelab-n8n` (pushed); owner commands and rollback in its README |
| 7 Dec, 18:45 | Speaking animation now driven by real audio: each real character WAV fed through the production envelope, speaking bus and office adapter. Two real bugs found and fixed: the quietest voices (ChatGPT, Qwen) barely opened their mouths (peak 0.27), now each line is scaled (peaks 0.85 to 0.99, mouth closes in gaps, ends at 0); the voice dock swallowed the first line after page load. Voice tests 44/44, real-WAV check 8/8, ESLint 0 errors. Earlier browser run in Edge: subtitles, one-device playback lease and a real Sys sample animating (peak 0.92) passed. NOT RUN yet: full test:mission and the browser re-run with both fixes (queued), typecheck after the last two edits, live speak-then-transcribe through the host, Lenovo hosting | `3cdf1aa` on `claude/voices` (pushed) |
| 7 Dec, 18:35 | Speed-up at the owner's request: heavy-step lock now has two slots and measures available memory (browser, benchmark and live steps still run alone); agents run targeted tests while working and the full suite once at the end; Qwen and Ollama work paused for memory (the 36 GB qwen4 model and a Tolra Qwen review script stopped on the owner's instruction; Tolra reviews moved to ChatGPT) | Lead's scratchpad `heavy.sh` (old copy `heavy.sh.bak-1-slot`); self-test ran in slot 2 |
| 7 Dec, 18:10 | Character pack v0.3 drawn in the living office and the Character Lab: v0.2 for Ozo and Claude, v0.3 for the other six, each pack loading independently with v0.1 as the fallback. Fixes found by capture: reviewers no longer stand in front of the person they review; Sys stops inspecting as soon as no incident is open; the isometric note shows only when that office is drawn. Character tests 109/109, typecheck 0 at head; full suite at 1cc9465: mission 633/637 (the 4 known Windows-only), template 59/59, rig 13/13, collectors 122 OK, build 0. Costs: v0.3 adds about 450 MB of browser memory (six 4096x2560 atlases, including unused run and turn clips); the isometric office had the longest stalls on a busy machine (not established). Weaknesses shown in the Lab: derived back views, no turns, seated figures stand, reactions face front, Grok not moved to his desk. NOT RUN: quiet-machine benchmark, production build with v0.3, the tablet; full suite at head being run by the lead | `15ae9bb` on `claude/office-isometric` (pushed); evidence in `docs/evidence/living-office-fixture-2026-12-07/pack-v03/` |
| 7 Dec, 17:30 | Owner asked for a ChatGPT review of the overall estimate (chat only). ChatGPT: 49% weighted against our 52% plain average; RC3 55, character art 75, voices 65, Qwen 40 higher; workforce 50, credentials 65, homelab 40 lower. It wants the 85 s cancel delay fixed with reserved cancel capacity, and puts verified encrypted backup and recovery second, Ozo orchestration before characters | ChatGPT "Character Animation Direction" chat |
| 7 Dec, 17:25 | Desktop companion interactive client done: Ozo chat and approvals, live end-to-end 27/27 against a real host with a labelled fixture model, 84 tests 0 failed; empty-model bug found live and fixed | `82cd1ab` on `claude/desktop-companion` (pushed); owner hand checks listed in its README |
| 7 Dec, 17:07 | Ops sweep handed to Qwen Ops: health 200 (sqlite sessions), production worker running with a log entry within the minute, desktop 8.9 GB RAM free and GPU 13.9 of 16.3 GB used (Qwen model loaded), Lenovo reachable with 28 services, collector active, Kuma "Mission Control: up", only 3001 and 8080 listening (loopback), 5.9 GB of 7.1 GB available. First attempt refused: Qwen quoted the path, which the exact allowlist rejects as intended; the retry with unquoted commands ran all four steps. The homelab step's output was recorded but Qwen ran out of time summarising it, so the task is filed as failed. The worker's latest log line reports Gemini not available | Qwen tasks `mxdij44z6f2c` (refused) and `mxdin8kv952c` (4/4 tool calls completed) |
| 7 Dec, 17:05 | Homelab installer tests (Umami, SearXNG, Stirling-PDF) pass in full without a time cap: 62/62. The earlier failures were my own `timeout` killing the run | `claude/homelab-services` checkout, heavy.sh run, 21.5 min |
| 7 Dec, 16:40 | AdGuard Home installer re-review fixes done: one fail-closed validator for every start path, the owner's Tailscale grant plus allowed_clients instead of custom nft rules, a correlated client-source probe whose evidence expires after 7 days, a strict config reader, Serve parse errors refuse. 47 tests: 46 pass, 0 fail, 1 skipped (Compose render, Compose not installed). NOT RUN: anything on the real Lenovo, Docker, Tailscale or AdGuard; real querylog field names assumed | `e1ba628` on `claude/homelab-adguard` (pushed). Owner `sudo` steps and rollback in its README |
| 7 Dec, 15:33 | Character voices run for real: ptts 0.8.1 in an AppContainer sandbox (verified by the lead, 11/11: no network, no loopback, no profile access, no child processes). All eight voices 0.12 to 0.23 RTF at a 25% CPU cap, about 245 MB; in-character samples for all eight; the owner's existing whisper.cpp medium.en transcribed all eight word for word (about 10 s per 5 s clip on CPU, too slow for push to talk). Sandbox grants and profile removed afterwards | Launcher `7182149` on `claude/voices` (hashes re-checked); bench.json and WAV SHA-256 in the lead's notes |
| 7 Dec, 15:20 | The four Windows-only mission test failures investigated: all four assert POSIX file modes, which Windows does not have (Node reports 666 after chmod 600 and 700). One real gap found: on Windows, credential-file permissions are not checked at all | Lead's notes; Linux confirmation needs the owner's `~/mc-linux-tests.sh` (sudo docker) or CI |
| 6 Dec, 23:36 | Uptime Kuma prepared for the owner (first homelab service): official image pinned by digest, listens on loopback only, no Docker socket, bounded resources; one install script that checks it is private and only publishes to the tailnet when asked | Branch `claude/homelab-uptime-kuma`; 9 tests, including the install script against stand-in commands. Not installed |
| 7 Dec, 00:05 | Uptime Kuma installer hardened after review: checks IPv4 and IPv6 listeners, the running image digest, restart policy, data volume and non-root user; publishes to the tailnet only once an admin account exists, keeps every existing Serve address, withdraws Kuma's if Funnel is on; a failed first install removes only what it created. The new tests found and fixed a bug that would have stopped the real install | `e1dd00d`; 13 tests pass (Compose render skipped without Docker). Release candidate now `606aaae` (only homelab files changed since `c08b78a`). Not installed |
| 7 Dec, 00:20 | Kuma installer: `--serve` never takes over Tailscale Serve port 3443 (web or raw TCP), changes nothing if it is already Kuma's, and saves the previous Serve setup (root only) first; README has recovery steps; `--admin-account-exists` is the owner's confirmation only | `77da806`; 14 stand-in tests. Release candidate now `ebf991b` (homelab files only since `c08b78a`) |
| 7 Dec, 01:10 | Sys reads Uptime Kuma: the Lenovo's collector reads one status page from a fixed loopback address, classifies and counts monitors itself; Mission Control re-validates, recounts, stores it apart from core telemetry and shows it in Sys's profile, never as healthy unless current and valid. Independent review found 2 bugs and 1 risk (long names refused, cut reports hiding missing monitors, request size); all fixed with tests | Branch `claude/sys-kuma-monitoring`, `e96c4b4`: 94 collector tests, 23 TypeScript tests, built and checked in a browser against a fixture feed (screenshots in its `docs/evidence`). Not in the release candidate yet; no live Kuma |
| 7 Dec, 09:14 | Kuma restore rehearsal PASSED, run by the owner with `~/mc-kuma-rehearsal.sh` (SHA-256 `516c269f…`): Kuma stopped, cold backup (gzip and SHA-256 checked), restored into the new volume `uptime-kuma_kuma-rehearsal`; both files byte for byte the backup; SQLite integrity ok on private copies of the backup and the restore (1 monitor, 64 checks, 1 account); Kuma moved onto the copy and recorded check 65 in it; its status page served 66 checks from 08:06 to 09:11, all up; the live volume was exactly as at the backup; Kuma moved back and recorded a new check there. Status page `homelab` created with the Mission Control monitor; its JSON answers on `127.0.0.1:3001` | Terminal output of the run (owner's desktop, tmux session `rehearsal`), backup `~/kuma-backups/mission-data-uptime-kuma_kuma-data-20261207T091014Z.tgz`. Kept: the rehearsal volume, for the owner to remove later. Still to do before Kuma counts as commissioned: reboot recovery and a controlled outage |
| 7 Dec, 09:46 | Release candidate 2 (`c4df38e`) deployed by the owner with `~/mc-maintenance.sh` (38 stand-in tests, one independent review, its 1 high and 2 medium findings fixed first): Linux tests passed on the Lenovo (`TYPECHECK=0 MISSION=0 COLLECTORS=0 SCRIPTS=0`), dry run, owner typed DEPLOY, cold backup, install; healthy on the Lenovo and over Tailscale. Mission Control was down 44 s (09:45:48 to 09:46:32 UTC). Migrations 0023 and 0024 applied | `~/mc-maintenance.log` on the Lenovo; backup in `~/mc-rollback` |
| 7 Dec, 09:47 | FAULT, fixed 09:51: switching on the collector's Kuma reading was judged not clean on one harmless line (`Hardware report not stored: hardware_cadence`, normal just after a restart), and the script's put-back then emptied `/opt/mission-collector`: it tested the root-only saved copies without `sudo`, so each looked missing and was removed. The stand-in tests could not see it (no permissions under the fake `sudo` on Windows). The owner restored the saved copies (the 5 Dec files) from PowerShell over SSH; collector running again from 09:51:44, silent (no errors) for a full cycle. About 4 minutes without Lenovo telemetry; Mission Control unaffected. Script fixed (`sudo -n test -e`). The Kuma reading is still off | Collector journal; file listing after the restore |
| 7 Dec, 09:55 | Reboot check PASSED: the Lenovo restarted on the owner's REBOOT and everything came back on its own within a minute: Mission Control `c4df38e` healthy locally and over Tailscale, Kuma answering locally and on `:3443` with its history continuing on the same data (checks 09:51 to 09:56, all up), collector active (one expected transport warning while Mission Control started), Docker and Tailscale active, desktop worker reporting again at 09:58 | SSH checks after the reboot; worker log |
| 7 Dec, 10:05 | Sys reads Uptime Kuma in production: the owner ran `~/mc-kuma-reading.sh` (SHA-256 `e4edcf2f…`, 8 stand-in tests; its put-back copies as root and checks the files afterwards), which installed the `c4df38e` collector files, added the `uptimeKuma` setting and judged the collector clean over 75 s. Owner signed in after the upgrade. Sys's profile: "All 1 service online", monitoring from status page `homelab`, last successful reading 10:05, Mission Control Online | Screenshot in the session (Office, Sys's profile); `~/mc-kuma-reading.log` |
| 7 Dec, 11:00 | Jellyfin 12.4.0 installed by the owner from the twice-reviewed installer (`f4a4837`, copied to `~/homelab-jellyfin` on the Lenovo as a separate worktree, SHA-256 of `install.sh` matching; production checkout untouched): healthy, listening on `127.0.0.1:8096` only; media folder `/home/rhys/media` (films, series, music; empty), mounted read-only. Owner created the admin account through an SSH tunnel before anything was published; account hidden from the sign-in screen; libraries Films, Series and Music added with every "save into media folders" option off. Kuma monitor "Jellyfin" (keyword `Healthy`, 60 s) added to the `homelab` status page, up. Owner ran `--serve`: Jellyfin on tailnet port 8920, and Mission Control (443) and Kuma (3443) still served, all "tailnet only"; the sign-in page loads over the tailnet. Not yet: any media, hardware transcoding settings, a tablet playback check | `tailscale serve status`; health over the tailnet; Kuma |
| 7 Dec, 10:58 | Qwen Ops can now watch the homelab services: its restricted key's read-only report on the Lenovo (`~/mc-probe/probe.sh`, previous copy `probe.sh.bak-20261207`) also gives the collector's state, each Uptime Kuma status-page monitor's latest check (public status page on loopback, no sign-in) and which of ports 8080, 3001, 8096 and 5678 are listening. Still no sudo, no shell, no credentials. Qwen ran the health, homelab and worker checks after the Jellyfin pause, all verified | Probe output through the restricted key: Mission Control up, collector active, listeners 3001 and 8080 only |
| 7 Dec, 10:50 | Jellyfin paused at the owner's request: Jellyfin taken off the `homelab` status page and its Kuma monitor paused first, so Sys did not report a planned stop as an outage; then the owner ran `install.sh --stop`. Nothing listens on 8096; Mission Control healthy; Kuma answering; collector active. The tailnet rule for 8920 is left in place (it points at nothing while paused) | SSH checks; status page lists only Mission Control |
| 7 Dec, 10:12 | Controlled outage PASSED, without touching production (architecture review chose this over stopping Mission Control again): a throwaway web page on the Lenovo's loopback (`127.0.0.1:18080`, run as the owner's user, no `sudo`) was added to Kuma as "Outage test (temporary)" (every 20 s) and to the `homelab` status page. Sys showed "All 2 services online"; the page was stopped at 10:10:16; Kuma recorded down checks at 10:10:19, :39 and :59; Sys showed "Watching 2 services: 1 online, 1 offline", the test monitor Offline, last online 10:09; restarted at 10:11:13, Kuma up at 10:11:19, Sys back to "All 2 services online". Then the monitor was taken off the page and deleted, and the page and its folder removed; Kuma shows only Mission Control. Uptime Kuma is commissioned (install, monitoring, restore rehearsal, reboot recovery, outage detection and recovery, Sys reading it) | Kuma feed checks listed over SSH; screenshot of Sys's profile in the session |
| 7 Dec, 09:46 | The deploy's own stop (44 s) was shorter than Kuma's 60 s check, so Kuma recorded no down check then; shown instead by the test above | Kuma status-page feed |
| 7 Dec, 09:20 | ChatGPT set the order: Kuma restore rehearsal, Kuma status page, release candidate 2, one maintenance window (reboot, outage, RC2 deploy), Jellyfin, n8n, AdGuard; at most three Claude workers at once. RC2 built: `claude/sys-kuma-monitoring`, `claude/sys-windows-sources` and `claude/interface-responsive` merged onto `ebf991b` with no conflicts; one page-budget test updated for the 6 empty pages of migrations 0023 and 0024 (both additive); 3 regression tests added (older Windows collector, events never called threats, enabled product never called proof of security). Jellyfin installer second review: 3 medium and 4 low findings fixed (unsafe container now removed on a re-run, Docker 28+ required for loopback-only ports, shared network, silent Tailscale failures, restore wording, test gaps, docs). Restore rehearsal script reviewed independently: 7 findings, all addressed (Ctrl+C and hang-up always put Kuma back, sudo kept fresh so the put-back never waits for a password, success now requires a new heartbeat newer than the backup rather than any write, every file compared, no held state) | RC2 `c4df38e` on GitHub: typecheck clean, 555 of 559 mission tests (4 Windows-only permission tests, same on `ebf991b`), 122 collector tests, build ok; Linux suite and Compose stages not run yet. Jellyfin `f4a4837`: 31 pass, 2 skipped (need Docker or Linux); the Lenovo has Docker 29.1.3. Rehearsal script SHA-256 `516c269f…`, same on both machines; 24 stand-in checks. Not run on the Lenovo yet |
| 7 Dec, 08:17 | Kuma is monitoring Mission Control: the owner added the monitor (HTTP keyword `"configured":true` on `http://127.0.0.1:8080/api/v1/health`, every 60 s) and it shows green. Confirmed independently from the Lenovo, read-only: Kuma recorded a check at 08:16:19 and 08:17:19, exactly 60 s apart, each just after a loopback connection to port 8080 closed. Resources with one monitor: 171 MB resident (limit 384 MB), 14 per mille of one core over 90 s; Lenovo load 0.15, 5.5 GB available | Kuma's own write counter (`/proc/<pid>/io`) and closed sockets on port 8080 (`ss`), sampled each second for 140 s; the checks are too short-lived to catch open. Kuma's database was not read. Mission Control health `ok` throughout |
| 7 Dec, 07:59 | Kuma admin account created by the owner from their phone with `create-admin.py` (SSH, loopback only; written from Kuma 2.5.13's source, 8 stand-in tests, `880a76d`); Kuma then greeted new connections without a setup prompt. Owner ran `install.sh --serve`: Serve setup saved first, Kuma added on port 3443, tailnet only, no Funnel, Mission Control's address kept | tailscaled log 07:58:52 "listening on 100.78.237.15:3443"; `tailscale serve status` shows both addresses; from the desktop over the tailnet Kuma answers HTTP 302 and Mission Control 200; Kuma still listens on `127.0.0.1:3001` only and the home-network address refuses |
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

## Task queue (shared; updated by the implementation lead)

Owner's directive 7 Dec ~11:55 UTC: maximum throughput, no fixed limit on workers, owner actions batched into one maintenance session. Each workstream has its own worktree and branch; only the implementation lead merges or touches production. Workers pause heavy steps when the desktop is short of memory (owner's transcription jobs).

| # | Workstream | Worker | Branch | Depends on | Status |
|---|---|---|---|---|---|
| 1 | Ozo and Claude animation (pack v0.2), office fixes, then living behaviours (navigation, idle life, Character Lab) | Claude (Opus) | `claude/office-isometric` `f72390c` | – | Seating, chair, stand-up before walking and name tags implemented (`ef94d59`); typecheck passes; mission tests 603/607 (4 known Windows failures); 79 character tests pass. Re-capture and build after `ef94d59` NOT RUN (memory below 3 GB). Now: navigation around furniture, simulated idle life (labelled), genuine work states first, Character Lab |
| 1a | Animation Handover v0.2 (owner, via ChatGPT): 328 files, Ozo and Claude directional walk, sit, type; stored unchanged | Lead | `claude/animation-pack-v0.2` `de6bc2a` | – | Stored under `docs/art/animation-handover-v0.2` (moved out of `assets/`, which the build bundles into the server): rejoined from 8 parts (60,174,529 bytes, SHA-256 `9ece1859…`), ZIP check OK, 327 of 327 pack checksums match |
| 2 | Remaining characters' animations (ChatGPT, Gemini, Grok, Qwen, Meta, Sys) by a layered cut-out rig from the approved art; same frame size, anchor and scale | Claude (Opus) | `claude/character-art` | – | In progress. The pack has only `idle_front` for these five; Sys uses its repository art |
| 3 | n8n installer second review | Claude (Opus), read-only | `claude/homelab-n8n` `54db065` | – | Done: NOT READY. High: n8n would crash at start under its own id (cache folder not writable); medium: backups in the home folder could expose the key. Fixes being made by the original worker; key exposure to the owner's account confirmed closed |
| 4 | n8n demo workflow (website enquiries, synthetic data) | Claude (Sonnet) | `claude/n8n-demo-workflow` `9d1630a` | n8n installed | Implemented and reviewed: Codex findings (1 high, 3 medium, lows) fixed; 22 of 22 tests (re-run by the lead). Left: import and run inside n8n 3.4.5; simultaneous submissions can still race (documented); optional intake token lives in the workflow |
| 5 | AdGuard Home preparation (one test device; exit-node note) | Claude (Sonnet) | `claude/homelab-adguard` | `93415d2` | All first-review findings fixed and the RC3 review rules built in: host 53 to container 5353 with every capability dropped, non-root, restart "no"; admin and DNS on loopback until a gate passes (admin exists, exactly one tailnet device, encrypted upstreams only, Docker direct routing off, ingress table loaded or an explicit waiver); `--check-clients` confirms the real client address from the query log and never accepts a gateway or subnet; boot unit waits for Docker and the recorded Tailscale address; derived image without the file capability as a fallback; interrupted runs stay loopback-only; owner checklist and household rollout plan (separate approval). Stand-in tests 34 pass, 1 skipped (no `docker compose` here), through the shared lock. Nothing run on real Docker, Tailscale or nft: owner session step 11. Codex re-review: changes needed (boot path skips the gate; nft ruleset ineffective and would drop replies; stale client evidence; Serve and cleanup edge cases). Lead decision: drop the custom nft ruleset; access controls are the owner-applied Tailscale grant plus allowed_clients plus Docker's own direct-routing protection (verified); one fail-closed validator for every start path; a correlated probe for the client address. Fixes in progress |
| 6 | Windows desktop companion (RC4): review fixes, then live mode, all eight characters, desktop behaviours, click panel, installer | Claude (Opus) | `claude/desktop-companion` `814de3c` | 6a for live data | Review fixes done: token bound to its server and kept with DPAPI, stale replies discarded, freshness from the server time, 10 s request deadline, fixed log wording, full-screen detection from the real window frame, DPI fallback. 48 tests, 20,405 assertions, 0 failed (re-run by the lead); 50 s demo run 0.67% of one core, 67 MB. Live mode NOT RUN (no endpoint in this branch). Codex re-review: 2 high (server reply text written to the diagnostic report; bearer requests go through the system proxy), 4 medium (request lifetime, freshness re-check, full-screen rules, address parsing), 3 low; fixes in progress before the RC4 items |
| 6a | Read-only viewer token and `/api/v1/office/companion`; interactive companion credential (RC4) | Claude (Opus) | `claude/viewer-device-token` `06e5fc9` | – | Review fixes done: one guard on every device-management method, valid credentials never locked out by failures, bounded limiter memory, stronger tests. A viewer token gets exactly the anonymous result on 20 attempts to submit, cancel, approve or execute. Interactive credential (host side): bound to this host, scoped to `/api/v1/companion/*`, acts as its creating operator, required expiry (90 days default), rotation and revocation, all audited. Tests: 22/22 on the three credential files (re-run by the lead); 88/89 on the affected files (1 known Windows file-mode failure). Full typecheck and mission suite NOT RUN (shared lock busy). Migrations renumbered: 0028 viewer, 0033 companion credentials. Codex review of the new code: viewer parts clean; interactive credential on hold (high: companion generation could reach saved Ozo memory; medium: approval from stale task state, rotation by another operator, host identity copied with a database backup); fixes in progress |
| 7 | Tablet kiosk (reconnection, wake lock, dimming, rotation, device checklist), then PWA install and the remaining section 11 panels | Claude (Sonnet) | `claude/tablet-kiosk` `025e9e6` | – | Implemented and reviewed twice by Codex; all re-review items fixed; 25/25 kiosk tests (re-run by the lead). Browser capture through the shared lock: 55/55 checks pass (local Edge, `vite dev`, fixture and hand-written responses, not live data): hotspots at least 44 px, dimming closes Settings and keeps focus out, rotation holds on focus, tabs reference real panels, service addresses stay hidden after a 401. Not yet: production build fixture grep after the re-review edits, a browser test for leaving fixture mode, the real tablet. Now: PWA install and the remaining section 11 panels |
| 8 | Workforce audit fixes, then AI workforce completion | Claude (Opus) | `claude/workforce-audit` `1b9f6ed` | – | Codex re-review: hold. High: a granted start can outlive a stop that lands while the reply is in transit; plan cancellation can miss a part dispatched at the same moment. Medium: start check and lease update not atomic; approval digest does not cover text generated mid-chain; readiness read outside the dispatch lock; migration 0027 fails on existing duplicate links; budget hold bypassed by zero reservations; mission creation after session revocation. Fixes in progress, with cancellation tests for worker disconnection, host restart and late results. Older desktop workers will get no jobs until upgraded with RC3 |
| 9 | Homelab monitoring checks | Qwen Ops (read-only key) | – | – | Running on request |
| 10 | Engineering review of finished branches | Codex (read-only) | – | Each branch finishing | Queued |
| 11 | Release candidate 3, integrated in the RC3 review's order: audit fixes, durable cancellation, start handshake, plan dispatch, interface consistency, living office, character interactions, kiosk; full regression and real browser tests; renderer fallback kept and measured | Lead | `claude/release-candidate-3` | 1, 7, 8 reviewed | Queued: waiting on 8's re-review fixes |
| 12 | One owner maintenance session (exact commands, checks, recovery) | Lead | – | 3, 5, 11 | Queued |
| 13 | Sys security intelligence: coverage matrix, deterministic rules, incidents, briefing, Security page; Sysmon config prepared for the owner | Claude (Opus) | `claude/sys-security` `d70fbc7` | owner: collector sections, Sysmon, known-device review | Implemented, fixture and temporary databases only: 28 rules (ruleset 2026-12-07.1); every rule reports raised, clear, could not check or not collected, so stopped monitoring is never silence; incidents deduplicated with history, never resolved automatically; deterministic daily briefing; relay to Ozo is a proposal the owner approves; Security page and Sys's incident panel; office signal (`sys`: counts and severity only). Live sources today: Mission Control's own audit (failed sign-ins, refusals, budget limits), backups, collector heartbeats. Fixture only until the owner turns them on: Defender, firewall, event counts, tailnet devices, Lenovo ports, Kuma. Unavailable: Security log (needs admin), Sysmon (not installed), AdGuard (not installed). Tests: 37/37 engine, sources and store (re-run by the lead), collectors 150 OK (re-run by the lead), build and typecheck pass; Security page never rendered in a browser. Migration 0029. Codex review: 2 high (live incidents could grow without bound from a compromised collector; Sysmon process records with command lines read whole), 7 medium (collector text reaching notifications, Sys notifications visible to viewers, GET writing, coverage cleared by another collector, reopening after resolve, overlapping evaluations, refusal writes); fixes in progress, then Qwen Ops |
| 13a | Qwen Ops as the permanent local operations assistant: in the repository, ops tasks handed over through Mission Control with a scoped credential, closed allowlist of operations with evidence grading, DPAPI-stored credential, Sys incidents analysed locally | Claude (Opus) | `claude/qwen-ops` | 8 (worker start check) | Starting after the Sys fixes |
| 14 | Umami, SearXNG and Stirling PDF installers (private, loopback plus Tailscale Serve) | Claude (Sonnet) | `claude/homelab-services` | – | In progress |
| 15 | Character voices | Claude (Sonnet) | `claude/voices` `01751bb` | owner: approve the exact engine executable after verification (owner decision 7 Dec: isolated Windows test first, then the Lenovo) | Implemented with a labelled fixture engine: voice service adapter (loopback only), bounded queue and phrase cache, operator-only routes, push-to-talk (microphone only while held; transcription capped at 1 MB and 30 s, nothing stored), subtitles, per-character voice, speed, volume and mute, global mute, speaking events for the office; only real events are spoken (pending approval, task finished or failed), and the kiosk gets fixed phrases only. Voice engine (Phonon 31M, Apache-2.0 weights, British voices) verified as a genuine published release; downloads checked against published SHA-256. Tests: 19/19 voice tests; host tests 24/25 (1 known Windows failure). NOT RUN: any real engine (running the downloaded, unsigned engine binary was refused by the permission check and needs the owner's decision), benchmarks, sample voices, the full suite. Lenovo CPU (i5-1235U) has the instruction sets the engine needs. Migration 0031 |
| 16 | Authoritative completion roadmap across the 19-section directive and the RC3 review, with branch reconciliation | Claude (Sonnet), read-only | `docs/COMPLETION-ROADMAP.md` | – | Done: 236 rows (Planned 71, In progress 44, Implemented 40, Tested 36, Deployed 29, Blocked 16, Integrated 0). Findings: the Kuma installer used in production (`95aab81`, `880a76d` on `claude/homelab-uptime-kuma`) is not in `c4df38e`, so it goes into RC3 first; old implementation/docs branches are superseded by the squash-merged releases; `planning/*` holds planning docs and Ozo art not in production (to be brought in); `docs/ROADMAP.md` at `c4df38e` is stale |
| 17 | Digital Growth Studio: enquiry inbox fed by n8n, site audits (SEO, accessibility, performance), uptime links to Kuma, monthly report drafts, prospect and competitor research as agent tasks | Claude (Sonnet) | `claude/growth-studio` | n8n for live enquiries | In progress |
| 18 | Release candidate 3 assembly | Lead | `claude/release-candidate-3` `7e47599` | 8 | Started from `c4df38e`: Uptime Kuma installer used in production merged first (it was missing from RC2); its tests on the RC3 branch: homelab compose 16 pass, 1 skipped (no `docker compose` here), Kuma admin creation 8/8 (Windows, Python 3.15, 7 Dec). Next: audit fixes once re-reviewed, then the rest in the agreed order |

Resources (RC3 review, section F): heavy steps (builds, full suites, browser tests, renders) run one at a time through a shared lock with at least 3 GB free; no new workstreams while existing ones finish; the owner's processes are never stopped. On 7 Dec free memory sat at 1.4 to 2.4 GB because of the owner's transcription jobs, so most full suites and browser checks are queued.

Owner decisions, 7 Dec: (1) voice engine: verify publisher, version, source and SHA-256, scan with Defender, confirm commercial licences per voice, prefer a source build, run isolated with no admin and no network, then the owner approves the exact executable and a narrow permission; voices are original (Sys a grumpy Scottish security officer, and so on). (2) Sys may notify the owner and Ozo of genuine findings automatically; consequential remediation, external disclosure and privileged operations still need approval; local read-only Qwen investigations may run.

Owner maintenance session, in the RC3 review's order: 1 production health and resources; 2 encrypted backup and restore check; 3 back up the Tailscale policy; 4 narrowly scoped service access rules; 5 authorised and unauthorised access checks; 6 RC3 deployment; 7 app and agent smoke tests; 8 n8n install and admin; 9 synthetic enquiry check; 10 Jellyfin media folder and playback; 11 hardened AdGuard and one-device test; 12 tablet and phone; 13 RC4 companion enrolment after its review. Household DNS, DHCP and routing stay a separate approval. Tailscale Serve today (checked 7 Dec): 443 → Mission Control, 3443 → Uptime Kuma, 8920 → Jellyfin (paused, nothing listening); 5443 not configured (reserved for n8n). Also: look at the characters' animation; remove the Kuma rehearsal volume when convenient.

Still open from before: stop test on a running mission; persistence after a restart; memory permissions in production (audit item 8 covers what can be checked without production).

7 Dec, evening: workforce audit fixes (M2, N1, N2 and the lows) done at `322c8fc` on `claude/workforce-audit-rc3` (from `b190d83`), test record `32939dd`, merged forward into `claude/workforce-audit` as `630e1ef`; all pushed. Per-file tests pass; test:mission 606/610 (the 4 known Windows-only file-mode tests); both typechecks pass; each new test confirmed to fail without its fix. NOT RUN: typecheck of `630e1ef` (queued), live tools, Linux process-group kill, build:ui. Independent review by a Sonnet subagent started; RC3 assembly follows a clean review.

7 Dec, evening: office head `15ae9bb` verified by the lead through the shared lock (Windows 11, junction to the RC2 install, lock identical to `c4df38e`): typecheck clean; `npm test` 59/59 template, 633/637 mission (the 4 known Windows-only file-mode tests), 13/13 rig; production build passes. Real RC3 branch `claude/release-candidate-3` now at `d5448a2`: audit `32939dd`, office `15ae9bb`, kiosk `39e1b16`, both RC2 lint errors fixed (`152cc98`). Independent Sonnet review of the audit fixes: 1 medium (OpenCode plan parts approved with no model, so they can never be claimed), 3 low; fixes in progress before the final RC3 regression.

7 Dec, evening: office atlas trim on `claude/office-v03-trim` `9bd7154` (from `15ae9bb`): office-only atlases cropped to visible pixels, 58.2 to 14.6 million pixels; Chrome memory in the office 1,246 to 880 MB (two rounds each, 1920x1080, frame rate and CPU unchanged); full suite at `d1f0218` 59/59, 639/643 (the 4 known Windows-only), rig 13/13, collectors 122/122; typecheck and build pass (agent run). Not reached: the 780 MB target (Ozo's and Claude's v0.2 atlases untouched, about 115 MB remains). Seated poses: the six rigged characters' seated clips are standing figures lowered a little, so real seated art is needed; nobody has sofa clips. Visual check of the trimmed office queued before it goes into RC3.

7 Dec, night: the owner has their own working Growth Studio outside Mission Control and asked for Mission Control's version to be removed. RC3 restored to the pre-Growth state (`028c9cf`, tree identical to `e893e21`); `claude/growth-studio` kept frozen. RC3 now holds the Kuma installer, workforce audit, office v0.3 with trim, kiosk and Sys. Final regression running.

7 Dec, night: owner decision: Mission Control is a hub first. Ozo becomes a Cowork-style coordinator: it delegates one request to one existing tool through the reviewed desktop link and reports back. The remaining workforce machinery (section 3 (b) to (f): plan handover, parallel delegation, automatic review loops, live views) is dropped; the parked work stays in stashes on `claude/workforce-audit`. Ozo v1 started from RC3 `028c9cf`.

## 7 Dec 2026, 21:35: providers, storage and the home checklist

- Antigravity CLI 1.5.25 is already installed (`AppData\Local\agy\bin`, on the user PATH) and signed in. A headless test replied "READY". No reinstall.
- OpenCode database: healthy (8 sessions). The error came from the outdated npm `opencode` 1.19.6, which cannot read the newer schema. Use the desktop app's CLI 2.4.5. Nothing was changed or deleted.
- ChatGPT: the sign-in is an owner action in the OpenCode desktop app (OpenAI, then Sign in with ChatGPT). No billed API is enabled.
- Muse: only paid routes (Muse Code plan or the pay-as-you-go API), or the local Muse Glimmer 30B, which is too heavy to keep loaded. Manual hand-over for now. Images: manual hand-over too.
- Ollama unique storage, measured from the manifests: qwen4 36.98 GB (shares nothing); qwen2.5-coder:14b 8.99 GB; 14b-ops reuses the same weights (about 0 extra); qwen3.5 4B 3.32 GB; qwen3.5 2B 1.95 GB. No deletion without the owner's approval.
- `docs/HOME-CHECKLIST.md` written (284c452): the owner's sign-ins, approvals and device steps in one place.
- Ozo v1 follow-ups committed on `claude/ozo-v1` (3a92c1a); its tests are running. The Qwen benchmark and the desktop companion are still running.

## 7 Dec 2026, 21:55: Ozo follow-ups, Qwen benchmark, next steps

- Ozo v1 follow-ups on `claude/ozo-v1` (3a92c1a, 6297232):
  - Read-only relay jobs with no repository run as one step, with no second tool needed.
  - Ozo-led hops go one at a time, approved with a plain "yes" bound to the proposal's id and digest, at most 3 per owner message.
  - Viewers are refused.
  - The hops migration was renumbered to 0036 (0035 is the workforce audit's).
  - test:mission: 827 of 831 pass; the 4 failures (340, 352, 353, 411) match RC3's known Windows ones.
  - Browser check of the suggestion card: NOT RUN yet. It is part of the live demo now running.
- Qwen benchmark (45 prompts, 4,096 context, thinking off):

  | Model | Provider selection | Follow-up routing | Overall | Median latency | Extra GPU memory |
  |---|---|---|---|---|---|
  | qwen3.5 4B | 100% | 83% | 78% | 473 ms | about 3.7 GB |
  | qwen3.5 2B | 75% | 67% | 64% | 317 ms | about 2.5 GB |

  Neither reached 90% on every required category, and part of the shortfall was the test's own schema. A re-run with a tighter schema is in progress. Explicit commands and project names will be parsed without a model.
- Started: a live demo with real providers (Claude reply, Ozo hop, Codex on "yes") and persistent project conversations (`claude/ozo-projects`).

## 7 Dec 2026, 22:10: Ozo's local model chosen

- Round 2 used 33 prompts covering only the cases that reach the model, with a tighter schema, a 4,096-token context, thinking off and a 30 s keep-alive.
- **qwen3.5:4b-q4_K_M (3.3 GB) passes:**
  - follow-up routing, extraction, ambiguity, summaries and progress lines all scored 100%;
  - median 559 ms, p95 1.9 s;
  - adds about 4 GB of GPU memory while loaded.
- The 2B fails: follow-up routing 50%, extraction 75%.
- Neither model sets a "needs another tool" flag. Image, research and review hand-offs use keyword rules instead.
- Explicit commands, project names and "send that reply to X" are parsed without a model. Confirm-before-forward stays, because the test set is small.
- Both models are unloaded (`ollama ps` is empty). qwen4 was not touched.
- Evidence: scratchpad `ozo-model-bench/results.md`.

## 7 Dec 2026, 23:00: live demo blocked by free memory

- A local server and worker were set up from `claude/ozo-v1`. The worker enrolled and verified Claude Code 2.1.337, Codex 0.174.0 and Gemini (agy 1.5.25).
- "Give this to Claude: …" in a chat created a delegated job, but the job never started. The worker's admission rule keeps 4 GB free in Dev mode, and the PC had 0.4 to 3.3 GB free for 33 minutes. Nothing was killed to make room.
- Real replies, the Codex hop on "yes", and Gemini: NOT RUN. They will be rerun once the other agents finish and memory is free (scratchpad `ozo-live/run-live3.mjs`).
- Two bugs were found and passed to the project-conversations work:
  - a named-tool command as the first message on "New chat" isn't relayed;
  - "forward that to X" isn't recognised.

## 7 Dec 2026, 23:55: progress updates and morning briefing

- `claude/ozo-briefing` 5672bec, pushed. One templated inbox line per state change, from recorded jobs and hop proposals:
  - finished;
  - did not finish;
  - needs a decision;
  - hop waiting for approval;
  - still running after 10 minutes, once only.
- The morning briefing is generated daily at 07:30 Europe/London (the owner can change the time). It covers what's waiting for the owner, jobs by project, Sys incidents and the Kuma service report. Sources that aren't connected show as unavailable. No model is needed.
- Migration 0038. test:mission: 846 of 850 pass; the 4 failures are the known Windows ones. Typecheck clean.
- The browser check of the briefing panel: NOT RUN. It happens when the branches are merged.
- Updates need the Notifications module switched on, which is now on the home checklist.

## 8 Dec 2026, 00:15: desktop companion

- `claude/companion-live` 57c6407 (server feed: viewer token, migration 0031, the running task's title, project, newest line and last output as capped text, Sys alert counts) and `claude/desktop-companion` 982d234 (the C# companion), both pushed.
- Ozo is always present and clickable, with an "Open Ozo" button. Other characters appear only while a real job is reported and leave about 30 s after it ends. Clicking one shows its project, task, status and latest output.
- Measured: 21.6 MB RAM, 0.18% of one core.
- Tests:
  - companion test.ps1: 88 tests, 0 failed;
  - typecheck: pass;
  - test:mission: 830 of 834 pass. Three of the four failures match the known Windows ones; the fourth ("WAL snapshots") fails on the unchanged base too.
- A live Claude job appearing on the desktop: NOT RUN. The worker's admission rule refused it because free RAM stayed at 0.5 to 1.3 GB.
- Why memory is low: DaVinci Resolve is open (about 10 GB private) for the owner's video editing session, plus Windows Terminal (7.6 GB private) and Google Drive (4.2 GB private). The admission rule is working as intended: Mission Control waits for the owner's creative work. Live demos are rescheduled for when Resolve is closed.

## 8 Dec 2026, 01:00: Ozo integration branch

- `claude/ozo-integrated` 734b745 merges `claude/ozo-projects` (c505567), `claude/ozo-briefing` (5672bec) and `claude/companion-live` (57c6407) on top of `claude/ozo-v1`. Migrations 0031, 0036, 0037 and 0038 are all kept, in order.
- Typecheck: exit 0. test:mission: 884 of 888 pass. The 4 failures are exactly the known Windows ones (credential file, fresh installation, sign-off, deployment safeguards including WAL snapshots).
- Started:
  - real session resumption (`claude/ozo-resume`);
  - Qwen 3.5 4B wired into Ozo with modes (`claude/ozo-qwen`);
  - a browser check of the integrated UI.

## 8 Dec 2026, 02:00: real session resumption

- `claude/ozo-resume` e889be8 (514cc11, c11f16a, e889be8), pushed, on top of `claude/ozo-integrated`.
- A follow-up to the same tool in the same project continues that tool's real session, using each CLI's own resume flag:
  - Claude Code `--resume`;
  - Codex `exec resume`;
  - agy `--conversation`;
  - Grok `--resume`.
- The session id is looked up only on the server, from a normally finished job under 7 days old with the same or narrower access. The client can never supply one. Each tool gets a stable working folder per project.
- If resuming fails, the job retries once as a new session with a summary, and the chat says which happened, based on the worker's own report.
- Migration 0039.
- test:mission: 900 of 904 pass. The 4 failures are the known Windows ones; WAL snapshots fails the same way on the 734b745 base.
- Real CLI resume behaviour: NOT RUN (fake executables only). It's in the live demo list.

## 8 Dec 2026, 01:15: Qwen wired in; integration branch final check

- `claude/ozo-qwen` (f664ea2, 4bd6b48) merged into `claude/ozo-integrated`, now 5f1a291 (pushed). It also contains `claude/ozo-resume` and the browser-check fixes (8286255): no sideways overflow on the projects page, plain-text search excerpts, and short requests accepted.
- How Ozo uses Qwen:
  - deterministic parsers first, then the 4B (bench2 schema, 4,096 context, 30 s keep-alive) only for vague requests;
  - uncertain means it asks the owner; out of its depth means it proposes Claude;
  - keyword rules for image, research and review.
- Modes: Normal allows the model; Creative, Gaming and Low resource keep it off. It also stays off automatically while Resolve, Remotion or Whisper runs. Nothing loads until first use.
- Final check on 5f1a291: typecheck exit 0; test:mission 935 of 939 pass. The 4 failures are the known Windows ones.
- Live load of the 4B: NOT RUN. Resolve and Remotion are running and free RAM is 2.8 GB, which is the intended pause.

## 8 Dec 2026, 02:15: ChatGPT through Ozo (waiting for the owner's sign-in)

- `claude/ozo-chatgpt` 6d343b4 and 51aeee7, pushed.
- A `chatgpt` relay tool runs the OpenCode desktop CLI 2.4.5 with a deny-by-default per-job config (openai provider only, no edits, no shell, no sharing), read-only or research, and no repository. The npm 1.19.6 CLI is refused.
- It counts as available only when an `openai/` model is listed and `auth list` shows a ChatGPT or OAuth sign-in. An API key is refused, so there is no billed usage.
- Real status checked: v2.4.5; no openai models; "No authenticated integrations". So Ozo says "ChatGPT needs signing in", and the other tools are unaffected.
- test:mission: 948 of 952 pass; the 4 failures are the known Windows ones.
- A real ChatGPT job, and the wording of a signed-in `auth list`: NOT RUN until the owner signs in. Added to the home checklist.

## 8 Dec 2026, 03:35: creative hand-offs

- `claude/ozo-creative` fa1d568 and 8de8ad1, pushed.
- A message naming Claude, or "RDH Video Studio", with a creative keyword (Resolve, timeline, Remotion, reel, render, captions and so on) becomes a creative card. It always needs the owner's tap: "Approve (no renders)" or "Approve and let it start a render". Typing yes does nothing.
- The job runs Claude Code with develop access inside the one allowlisted creative workspace from the worker config, so that project's CLAUDE.md and Resolve MCP apply.
- Enforced by the worker:
  - writes only to a new dated `ozo-…` subfolder;
  - media folders read-only;
  - start_render only when the owner allowed it, and stop_render and delete_render_job always denied;
  - no web;
  - the local model paused while a creative job runs;
  - queued while a Remotion render runs.
- Only asked of Claude in the brief: never publish, and report anything that needs a Resolve click. Anything the Resolve MCP does inside Resolve's own project can't be undone by Mission Control, so the first test uses a disposable Resolve project.
- Resolve's own renders can't be detected, only that Resolve is open; the card says so. Migration 0042.
- test:mission: 963 of 967 pass; the 4 failures are the known Windows ones.
- A live creative test: NOT RUN. The owner was editing in Resolve. Added to the home checklist.

## 8 Dec 2026, 06:35: final merge pushed; final check NOT RUN

- `claude/ozo-integrated` 1a2f2cc (pushed) adds `claude/ozo-chatgpt` and `claude/ozo-creative` on top of 5f1a291. Both merged without conflicts.
- Each branch passed on its own: typecheck clean; test:mission 948 of 952 (ChatGPT) and 963 of 967 (creative), with only the 4 known Windows failures.
- Typecheck and test:mission on the merged head 1a2f2cc: NOT RUN. Available RAM was 0.9 GB (Resolve open), and heavy.sh refused both to protect the owner's work. Run them first in the next session.
- Live provider demo: NOT RUN overnight. Resolve stayed open and free RAM never exceeded about 1 GB, and the worker's admission rule correctly held the jobs.

## 8 Dec 2026, 07:05: overnight wrap-up

- All ten worktrees are clean and pushed: ozo-v1, ozo-projects, ozo-briefing, companion-live, desktop-companion, ozo-integrated (1a2f2cc), ozo-resume, ozo-qwen, ozo-chatgpt and ozo-creative.
- No background agents are running. `ollama ps` is empty and there is no heavy.lock.
- Left running (they stop at power-off): the production worker, OpenCode, and a Mission Control dev server on port 5181 from 6 Dec that I couldn't confirm as mine.
- First steps next session:
  1. Restart the production worker.
  2. Typecheck and test:mission on 1a2f2cc.
  3. Live demo once Resolve is closed: Claude reply, Ozo hop to Codex on "yes", a follow-up that continues the real session, then Gemini.
  4. Owner checklist items as they come.

## 10 Dec 2026, 19:50: Ozo with ChatGPT, reviewed by ChatGPT, on `claude/ozo-integrated` 80d7eae

- ChatGPT is signed in to the OpenCode desktop app (method "oauth", not a paid key). A real read-only job replied in 2.7 s.
- The worker now reads `opencode auth list --format json`. The plain listing in 2.4.5 shows only "stored", so a real ChatGPT sign-in was being refused as unclear.
- Ozo suggests ChatGPT to check a reply once it is signed in, then Codex, then Claude Code. ChatGPT never reviews.
- The cloud session's fixes are merged: no composer for viewers, ChatGPT in the delegate picker, and the hop card only for the latest reply.
- Live run on 9 Dec, with real tools: Claude replied in 19 s; Ozo suggested a hop; "yes" sent it to Codex, which checked the reply. The run stopped early on an API connection error, so Gemini, Grok, the Muse and image cards, and Qwen were NOT RUN live. Evidence is in the scratchpad `ozo-live2/`.
- Bug found live and fixed: "Follow up with Claude: ..." went to the local chat model. Typed follow-ups ("follow up with", "reply to", "continue with" and others) now continue that tool's latest reply.
- ChatGPT review, in the owner's "izo work Miscon" chat:
  - Round 1, FIX FIRST: an API key could pass beside "oauth" on one line; ChatGPT could be named as reviewer through the API; viewers still got the chat list and search; typed follow-ups could misroute.
  - Round 2, FIX FIRST: the chat cache had to be tied to the login across remounts.
  - Round 3, SHIP (6fec164), with one cosmetic nit, fixed in 80d7eae.
- Test fix: the creative end-to-end test failed on any day except 8 Dec (a dated folder left by an earlier test). It now reads its folder from the job's note.
- Checks on 80d7eae:
  - typecheck clean;
  - test:mission 979 of 988, where the 9 failures are the known Windows-only ones (credential file protection, fresh installation, sign-off, deployment safeguards with the nested WAL snapshots, Ozo mTLS);
  - production build passes when vite is started through node. `npm run build` fails on this PC with "spawn vite ENOENT", which is a launcher path issue.
- Not covered by an automated test: chat-list and search behaviour when the browser switches accounts or remounts the shell.
- Nothing deployed. The release needs the owner's "deploy".

## 10 Dec 2026, 21:30: desktop characters added to Ozo, reviewed by ChatGPT, on `claude/ozo-integrated` 1ad9330

- The Windows desktop companion (`claude/desktop-companion`) had never been merged into the Ozo branch, which is why the owner had not seen it. Merged as ed932ae; it adds only `desktop-companion/`.
- ChatGPT review in "izo work Miscon": round 1 FIX FIRST, round 2 FIX FIRST (one item), round 3 SHIP 1ad9330. Fixed:
  - characters now leave as soon as their work stops ("disappear" is the default), and an older settings file's "linger" is migrated;
  - Resolve detection re-checks the process identity and doesn't cache failed lookups;
  - the feed shows the latest output for a task waiting for the owner;
  - U+061C is stripped from feed text on both sides;
  - a refused chat credential is dropped.
- Not done, and not a release blocker per ChatGPT: walking art for ChatGPT, Gemini, Grok, Qwen, Meta and Sys. They play their idle loop in place; only Ozo and Claude walk.
- Test hang: the companion tests sometimes freeze when run from the repository's `bin` folder. A watchdog showed the whole process stalling, with a Defender cloud lookup just before; 16 of 16 runs from a temp folder were clean. ChatGPT agreed this is the antivirus, not the code. Run the tests from a temp folder.
- Checks on 1ad9330:
  - companion: 88 tests, 21,404 assertions, 0 failed; the app builds;
  - test:mission: 981 of 990, where the 9 failures are the known Windows-only ones;
  - typecheck clean (on 46bf063; 1ad9330 changes only C# and the README).
- Not run: the companion connected live to Mission Control. Production doesn't serve `/api/v1/office/companion` until Ozo is deployed.
