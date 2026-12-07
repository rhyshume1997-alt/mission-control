# Completion status by workstream (7 December 2026, 15:00 UTC)

How to read the percentages: each one is the lead's estimate of the share of the owner's stated scope for that
workstream that is **working and verified**. Code that exists but has never run against genuine data counts for at most half.
Statuses follow section 10 of the sprint directive: Implemented, Tested with fixtures, Tested with genuine data,
Integrated (on the release-candidate branch), Deployed, Owner action required.

| # | Workstream | % | Highest status reached | Evidence | What stops it reaching 100 |
|---|---|---|---|---|---|
| 1 | RC2 production | 100 | Deployed | `c4df38e` live since 7 Dec 09:46; health checks green on each probe | — |
| 2 | RC3 assembly | 40 | Integrated (trial only) | Trial merge of audit `c090404`, office `bc67c82` and kiosk `ea60be9`: no conflicts; test:mission 703/707, and the 4 failures are the known Windows-only ones; typecheck fails with 5 errors, all in two audit test files (run by the lead 7 Dec 15:50, shared RC2 install, identical lockfile) | Audit HIGH findings H1 and H2; full regression; browser tests; owner deploy |
| 3 | Workforce audit, cancellation, dispatch | 55 | Tested with fixtures | 60/60 tests re-run by the lead; Codex re-review hold | H1 (a granted start can outlive the stop), H2 (plan cancel against concurrent dispatch), M1 to M6; migration test on representative data with duplicates |
| 4 | Ozo orchestration (plan, select, delegate, review) | 30 | Implemented (plan dispatch) | Plan dispatch on the audit branch | Automatic agent selection, parallel delegation, review loop, live view: queued after the audit fixes |
| 5 | Living office and character interactions | 70 | Tested with genuine data (browser) | `bc67c82` benchmark: isometric against its fallbacks with all eight moving; genuine states override simulated idle; Sys inspects only on real open incidents | Real-device check on the tablet; art for six characters (row 6) |
| 6 | Character art | 60 | Tested with fixtures (validator) | v0.3 rigged atlases for ChatGPT, Gemini, Grok, Qwen, Meta and Sys at `26dfc35`: 28 to 39 clips each, none missing, Sys patrol and inspect; all six pass the identity, scale and ground-drift validator; rig 13/13 and pack 12/12 re-run by the lead | Not yet in the office or Character Lab (queued); derived back views are flat for five characters; front/back turns are a squeeze, not a true turn |
| 7 | Tablet kiosk | 75 | Tested with fixtures (real browser) | 55/55 capture checks on `260a2da`; six panels, PWA, wake lock, night dimming at `ea60be9` | Physical tablet (owner); deploy with RC3 |
| 8 | Viewer and companion credentials (server side) | 70 | Tested with fixtures | 22/22 re-run by the lead; two Codex reviews, findings fixed at `2d64427` and `69884b9` | Final Codex re-check; RC4 integration |
| 9 | Windows desktop companion (RC4) | 35 | Tested with fixtures | 48 tests, 20,405 assertions re-run by the lead | Re-review H1, H2 and M1 to M4; credential hygiene (crash dumps, logs); eight characters live; per-user installer; enrolment (owner) |
| 10 | Sys security intelligence | 45 | Tested with genuine data (partly) | Genuine Defender, firewall, tailnet-device and listening-port collectors; 37/37 plus 150 collector tests; Kuma reading live | Review H1 and H2; auto-notify; Qwen investigations; Sysmon install (owner); AdGuard feed (after install) |
| 11 | Qwen Ops | 35 | Deployed (outside the repository) | Running locally with auto start at logon and automatic recovery; restricted SSH key for the read-only Lenovo check | Move into the repository, handovers, operations catalogue, persistent queue, proof-of-execution tests |
| 12 | Character voices | 55 | Tested with genuine data (desktop, real engine) | ptts 0.8.1 run in a verified AppContainer sandbox: eight voices at 0.12 to 0.23 RTF, about 245 MB, in-character samples; speech recognition round trip 8/8 word for word with the owner's whisper.cpp; push to talk, subtitles, volume and opt-in spoken replies built (`7182149`) | Speaking animation driven by real audio, faster STT model for push to talk, Lenovo hosting (Docker, owner `sudo`), no Scottish voice in the catalogue |
| 13a | Uptime Kuma | 100 | Deployed | Restore rehearsal, reboot check and controlled outage all passed 7 Dec | — |
| 13b | Jellyfin | 55 | Deployed, then paused | Installed 7 Dec; paused at the owner's request | Media folder, playback, 8920 tailnet rule (owner) |
| 13c | n8n | 40 | Tested with fixtures | Two reviews; findings fixed at `aae863e` | Final fixes; install and admin (owner); synthetic enquiry check |
| 13d | AdGuard Home | 30 | Tested with fixtures | Installer at `93415d2`; simplified design agreed | Simplification finished and reviewed; one-device test (owner); household change only after approval |
| 13e | Umami, SearXNG, Stirling PDF | 15 | Implemented (partly) | Work in progress, not yet committed | Installers, reviews, installs |
| 13f | Exit node and NAS preparation | 5 | Planned | — | Documented steps; exit node approval (owner) |
| 14 | Digital Growth Studio | 35 | Tested with genuine data (one audit) | Enquiries inbox with scoped n8n intake credential; a real Lighthouse run; `08fb25f` | Uptime links, monthly reports, prospect research, n8n live feed |
| 15 | Interface consistency | 35 | Tested with fixtures | Office and kiosk layouts checked in a real browser | Page-by-page audit at desktop, tablet and iPhone sizes |
| 16 | Reliability (backups, restore, updates) | 40 | Implemented | BACKUP-AND-RESTORE notes; Kuma restore rehearsal | Encrypted production backup and restore check (owner passphrase) |
