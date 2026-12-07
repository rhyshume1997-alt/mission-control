# Mission Control: completion roadmap

Compiled 7 December 2026 from the owner's full-completion directive (19 sections), ChatGPT's RC3 review (sections A to G, supplied by the owner), `docs/PROGRESS.md` on `claude/hq-transformation` at `199c5ba`, and the repository as it stands. This is a read-only compilation; nothing was run, edited or deployed to produce it.

## How to read this

**Production baseline.** `c4df38e` (release candidate 2, "RC2"). `docs/PROGRESS.md` records it deployed by the owner on 7 Dec at 09:46 UTC, a reboot check at 09:55 UTC with `c4df38e` healthy, and later checks (Kuma reading in production at 10:05). I did not re-verify production myself; "production runs c4df38e" is taken from that ledger.

**Status words (exactly one per row).**

- **Planned**: no code, or no evidence that any exists. Rows where I could find nothing say "Unknown" in the blockers column.
- **In progress**: work is under way or partly committed, not yet at a reviewed, tested state.
- **Implemented**: code exists and automated tests pass. Fixture-only evidence stays here. Includes code that is inside `c4df38e` but has never been exercised live.
- **Tested**: shown working in a real run (real providers, real machine, real browser) but not in production, or in `c4df38e` but only exercised on the owner's desktop dev server. The note says "fixture" where the data was a fixture.
- **Integrated**: merged into a named release candidate that is not production. **No row is Integrated: RC3 has not been created (no `claude/release-candidate-3` branch exists).** RC1 and RC2 are already deployed, so what they contain is Deployed or Implemented.
- **Deployed**: in `c4df38e` AND exercised or confirmed healthy in production per the ledger.
- **Blocked**: cannot proceed without an owner action, a physical device or a missing input. The blocker is named.

**Evidence sources (abbreviations).** All paths are in `C:\Users\rhysh\Projects\mission-control` unless stated.
- `PR` = `docs/PROGRESS.md` (`199c5ba`); `IL` = `docs/IMPLEMENTATION-LEDGER.md`, `AW` = `docs/AI-WORKSPACE.md`, `DR` = `docs/DEPLOYMENT-READINESS.md`, `CG` = `docs/CHARACTER-ASSET-GAPS.md`, `SW` = `docs/SYS-WINDOWS-SOURCES.md`, `IA` = `docs/INTERFACE-AUDIT.md`, `RB` = `docs/RENDERER-BENCHMARK.md` (all at `c4df38e`).
- `AU` = `docs/AUDIT-2026-12-07.md` on `claude/workforce-audit`; `TA` = `docs/TABLET-ACCEPTANCE.md` on `claude/tablet-kiosk`.
- Evidence images: `docs/evidence/interface-audit-2026-12-07/`, `docs/evidence/release-candidate-2-2026-12-07/`, `docs/evidence/bench-2026-12-06/` (all in `c4df38e`); `docs/evidence/kiosk-2026-12-07/` (on `claude/tablet-kiosk`).
- `Q` = the Qwen Ops folder on the desktop, `mission-tools/qwen-ops` (outside the repository; README there).

**Testing record.** There is **no `docs/TESTING.md`** at `c4df38e` or on any branch I checked. Test evidence is in PR, IL, AW, AU and commit messages. Every "Tests performed" cell below quotes only those. "Mission suite N of M" always includes the 4 known Windows-only file-mode failures. Nothing tested on a physical tablet, phone or the Samsung device has been run.

**Branch state is moving.** Worker branches were being pushed while this was written. Tips quoted are those on the GitHub remote at compile time. Four worktrees have uncommitted work in progress (`mc-adguard`, `mc-n8n`, `mc-companion`, `mc-viewer`); that work is counted as In progress, not Implemented.

---

## 1. Autonomous execution

| Feature | Status | Responsible | Branch/commit | Tests performed | Evidence | Integration | Deployment | Remaining blockers |
|---|---|---|---|---|---|---|---|---|
| Parallel agents in isolated worktrees | In progress | Lead | 23 `mc-*` worktrees under `C:\Users\rhysh\Projects` | Not applicable (practice, not code) | `git worktree list`; PR task queue | None | No | RC3 build must wait for memory headroom (ChatGPT F) |
| Lead coordinates, validates and integrates | In progress | Lead | `claude/hq-transformation` `199c5ba` | PR records "re-run by the lead" for kiosk 25/25, n8n demo 22/22, audit 60/60, viewer 25/25 | PR task queue | None | No | RC3 not yet built (queued, item 11) |
| Routine decisions made and documented | In progress | Lead | `199c5ba` | n/a | PR | None | No | None |
| Owner blockers recorded and work continues | In progress | Lead | `199c5ba` | n/a | PR "Needs the owner" and the owner action queue | None | No | Section (d) below consolidates them |
| Concurrency adjusted to memory, not a target (ChatGPT F) | In progress | Lead | – | PR notes heavy steps paused at under 3 GB free (office-isometric re-capture NOT RUN 7 Dec) | PR rows 1 and 7 | None | No | A `heavy.sh` lock for sequential heavy steps is named by ChatGPT; I found no such script in the repository, status Unknown |
| Never terminate the owner's processes; close only own stale dev processes (F) | In progress | Lead | – | None recorded | – | None | No | Rule only, no tool enforcing it found |

## 2. RC3 from the healthy RC2 baseline (ChatGPT C: order is fixed)

RC3 contents in order: 1 workforce audit fixes, 2 durable cancellation, 3 worker start-up handshake, 4 reliable plan dispatch, 5 interface consistency, 6 living office, 7 character interactions, 8 tablet kiosk.

| Feature | Status | Responsible | Branch/commit | Tests performed | Evidence | Integration | Deployment | Remaining blockers |
|---|---|---|---|---|---|---|---|---|
| RC3 branch and integration build | Planned | Lead | `claude/release-candidate-3` does not exist | None | PR item 11 "Queued" | None | No | Needs items 1, 4, 6, 7, 8 reviewed; memory headroom |
| RC3.1 Workforce security and execution audit fixes | Implemented | Claude (Opus) worker; Codex reviewer | `claude/workforce-audit` `1b9f6ed` (8 commits ahead of c4df38e; worktree `mc-audit`) | 2026-12-07, Windows, Node 22.23.5: typecheck and worker typecheck pass; mission suite 581/585 (4 known Windows); 60/60 on the five changed test files, re-run by the lead. All 7 Codex review findings fixed (1 stop/plan race high, 1 launch-after-cancel high, 1 reservation wording high, 4 medium/low) | AU; PR item 8 | Not in any RC | No | Codex re-review running; the repository's `mc-audit` worktree HEAD matches the remote at `1b9f6ed`. Fixture only, no live run |
| RC3.2 Durable cancellation (stop ends blocked steps and plans in one transaction) | Implemented | Claude (Opus) | `6c4b4d5`, `01b5797` on `claude/workforce-audit` | 2026-12-07: blocked-step test fails on the old code (`expected cancelled, actual blocked`) and passes now; global stop test. ChatGPT C also asks for tests during worker disconnection, server restart and late completion events: not recorded as run | AU | Not in any RC | No | Add disconnection, restart and late-completion tests; production stop test on a running mission still open (PR) |
| RC3.3 Worker start-up handshake (`POST /api/v1/workers/jobs/start`) | Implemented | Claude (Opus) | `02ed2f1` on `claude/workforce-audit` | 2026-12-07: worker end-to-end tests (fixtures; "launches nothing after cancel") | AU | Not in any RC | No | An older desktop worker skips the check; host and worker must be updated together |
| RC3.4 Reliable plan dispatch (one transaction per plan part, migration 0027) | Implemented | Claude (Opus) | `e387f56` on `claude/workforce-audit` | 2026-12-07: "a part starts exactly once" (a fixture trigger forces a failure; fails without the fix); session re-check test | AU | Not in any RC | No | Migrations 0025 to 0027 are additive but unapplied in production |
| RC3.5 Interface consistency: one page frame, titles aligned at 1920 and 1280 px | Deployed | Claude worker | `claude/layout-consistency` `fc94ce0`, in c4df38e | 2026-12-06: measured on the dev server before and after, 1920 and 1280 px | PR 21:46 row; `docs/evidence/interface-audit-2026-12-07/*.png` | RC1 and RC2 | Production (RC1 07:37, RC2 09:46 UTC 7 Dec). Owner signed in and saw the UI at 10:05 | The directive wants every page; see section 5 |
| RC3.5 Interface consistency: 44 px touch targets, narrow sidebar on touch tablets | Implemented | Claude worker | `claude/interface-responsive` `cdd85e5`, in c4df38e | 2026-12-07: screenshots at tablet and phone widths in a browser (fixture data) | `docs/evidence/interface-audit-2026-12-07/after-*`; PR 09:20 row | RC2 | In production code, not seen on a real tablet or phone | Real Samsung tablet and iPhone checks NOT RUN (owner) |
| RC3.6 Isometric living office | Implemented | Claude (Opus) | `claude/office-isometric` `f72390c` (18 ahead; worktree `mc-office-iso`, local branch also `claude/character-art` at the same commit) | 2026-12-07: character tests 79 pass; mission suite 603/607 (4 known Windows); typecheck passes; Ozo and Claude seen walking in 4 directions, sitting and typing on fixture data | PR item 1; `docs/ANIMATION-PACK-V0.2.md`, `docs/ASSET-PIPELINE.md` on that branch | Not in any RC | No | Re-capture and build after `ef94d59` NOT RUN (memory under 3 GB); `src/routeTree.gen.ts` has an uncommitted change in the worktree |
| RC3.6 Chair positions, stand-up before walking off, seated name tags, labels | Implemented | Claude (Opus) | `ef94d59`, `2b58e7f` on `claude/office-isometric` | 2026-12-07: typecheck and unit tests; visual re-capture NOT RUN | PR item 1; `f72390c` message | Not in any RC | No | Visual verification outstanding; owner to look at the animation |
| RC3.6 Standing animations and visual alignment defects | In progress | Claude (Opus) | `claude/office-isometric` | None recorded beyond the above | PR item 1 "Now: navigation around furniture, simulated idle life, genuine work states, Character Lab" | Not in any RC | No | Not finished |
| RC3.7 Character interaction panels (ask, open conversation, watch, stop with confirmation) | Implemented | Claude worker | `claude/living-office` `bc82fee`, in c4df38e | 2026-12-06: sandbox check of the unavailable states | PR 23:03 row | RC1, RC2 | In production code; "live send not yet run" | Live send needs a production check by the owner or the lead |
| RC3.8 Tablet kiosk (`/kiosk`) | Implemented | Claude (Sonnet); Codex reviewed twice | `claude/tablet-kiosk` `260a2da` (3 ahead; worktree `mc-kiosk`) | 2026-12-07: kiosk tests 25/25 (re-run by the lead); mission 580/584; browser checks 48/48 on `37f6cce`; checks on `260a2da` NOT RUN (memory) | `docs/evidence/kiosk-2026-12-07/` on the branch; TA | Not in any RC | No | Browser checks on the final commit; the 22-row tablet checklist NOT RUN (owner) |
| Finish browser tests on the integrated release | Planned | Lead | – | None; blocked by memory | PR rows 1 and 7 | None | No | Needs RC3 build and memory headroom (heavy lock) |
| Full regression suite, working renderer fallback, measured office performance (ChatGPT C) | Planned | Lead | – | RC2 renderer benchmark exists: 2026-12-06 DOM, Canvas 2D and PixiJS all 57 fps on a production build; DOM 10-minute endurance, no memory growth | RB; `docs/evidence/bench-2026-12-06/*.json` | RC2 | DOM office in production code | Repeat on RC3 with the isometric office; keep DOM or Canvas fallback |
| Verify the combined release (Linux tests on the Lenovo) | Planned | Lead | – | RC2 precedent: Linux tests passed on the Lenovo 7 Dec (mission, collectors, scripts) before deploy | PR 09:46 row; `~/mc-maintenance.log` on the Lenovo | None | No | RC3 not built |
| Keep RC2 healthy until RC3 passes acceptance | Deployed | Owner and lead | `c4df38e` | 2026-12-07 09:55 reboot check: healthy locally and over Tailscale; Kuma monitoring; later SSH checks (collector active, listeners 3001 and 8080) | PR 09:55, 10:58 rows | RC2 | Production | One incident: 09:47 collector put-back fault (fixed 09:51, script fixed) |
| Reviewed, pinned RC3 deployment and rollback | Planned | Lead; owner runs it | – | Precedent only: RC2 script `~/mc-maintenance.sh` had 38 stand-in tests and one review; rollback copy in `~/mc-rollback` | PR 09:46 row | None | No | Script for RC3, exact commands, expected output and rollback (ChatGPT D) |
| RC3 must not wait for RC4 (ChatGPT C) | Planned | Lead | – | n/a | `rc3-review.md` | None | No | Policy only |

## 3. AI workforce

| Feature | Status | Responsible | Branch/commit | Tests performed | Evidence | Integration | Deployment | Remaining blockers |
|---|---|---|---|---|---|---|---|---|
| Claude Code through the desktop worker | Deployed | Claude worker; lead | in c4df38e (agents v1.6 `ba8f5ed` lineage) | 2026-12-06 production executions `960a04a7`, `16ae6cd9`, `69e7b8dc` | PR; IL | RC1, RC2 | Production (worker `wk-be1efed0e6be2b1f`) | None |
| Codex through the desktop worker (read-only) | Deployed | Lead | c4df38e | 2026-12-06 production review `69e7b8dc` | PR; IL | RC1, RC2 | Production | Its revision was held by the token budget (before sized reservations) |
| Gemini through Antigravity (`agy`) | Deployed | Lead | c4df38e | 2026-12-06 production review in `16ae6cd9`; deny rules probed live; Gemini attempted the planted canary read in `exec-test`, agy refused it, ended with no answer headless | PR 21:15 row; IL | RC1, RC2 | Production | Gemini not preferred as author on repositories (injection finding) |
| Grok Build | Tested | Lead | c4df38e | 2026-12-06 execution `9473a112` (read and answer), writes refused in a probe | IL; AW | RC1, RC2 | In production code; not used in production | Production run not recorded |
| Muse (Meta), manual hand-off | Tested | Lead | c4df38e | Manual only; no official API and terms forbid automation | IL roadmap row | – | n/a | Meta endpoint unconfirmed; adapter blocked |
| Qwen (local) through OpenCode as a delegated reviewer/author | Tested | Lead | c4df38e | 2026-12-06 execution `c9318577` (Claude Code writes, OpenCode with local Qwen reviews), then fixed | AW | RC1, RC2 | In production code; production run not recorded | None |
| Owner submits an objective; agents collaborate with no middleman | In progress | Claude (Opus), workstream 8 | `claude/workforce-audit`; section 3 work "started" | None for the objective-intake part | PR item 8 | Not in any RC | No | Objective intake not yet built; today the owner starts a chain from the chat or Agents page |
| Delegated collaboration, owner-started (author, different-provider reviewer, up to two revisions) | Deployed | Lead | c4df38e | 2026-12-06 production `16ae6cd9` (research, 1 revision, re-review left 1 finding); `69e7b8dc` (repo review, revision held by budget); dev-server `31e794f9`, `a371b3d9`, `53109a85` | PR; IL | RC1, RC2 | Production | The production code-review revision (`69e7b8dc`) never completed |
| Ozo planning and orchestration (rule-based plan, owner approves exact plan) | Implemented | Claude (Opus) | `e220a85`, `e387f56` on `claude/workforce-audit`, migration 0026 | 2026-12-07: plan tests 6/6, workspace-plans 5/5; fixture, worker played over HTTP | AU | Not in any RC | No | No live run; Ozo's own model choosing or splitting work deliberately not done |
| Automatic agent selection | Implemented | Claude (Opus) | same | 2026-12-07 tests as above; choice cites completed runs | AU | Not in any RC | No | Fixture only; needs live run |
| Parallel independent tasks (max 2, per-agent setting, migration 0025) | Implemented | Claude (Opus) | `6c4b4d5`, `e220a85` | 2026-12-07: agents-store 25/25, two-reservation margin test | AU | Not in any RC | No | Fixture only |
| Delegation and handovers | Deployed | Lead | c4df38e | See delegated collaboration | PR; IL | RC1, RC2 | Production | None |
| Independent reviews and revisions | Deployed | Lead | c4df38e | See above; reviewer always different provider family | AU verdict table | RC1, RC2 | Production | None |
| Shared artefacts | Tested | Lead | c4df38e | 2026-12-06 dev server: artefact read in a new chat with a reference | IL evidence log | RC1, RC2 | In production code; not exercised there | Production use not recorded |
| Persistent conversations | Tested | Lead | c4df38e | 2026-12-06 dev server stopped and started, chat `94c2b2e4` and execution `31e794f9` reloaded intact | IL | RC1, RC2 | In production code | Production restart test NOT RUN (open in PR) |
| Cross-conversation memory, local-only by default | Tested | Lead | c4df38e | 2026-12-06 dev server: recall cited source; project B found nothing of project A | IL | RC1, RC2 | In production code | Production permission check NOT RUN (open in PR) |
| Project memory | Tested | Lead | c4df38e | 2026-12-06 same tests (two sandbox projects) | IL | RC1, RC2 | In production code | As above |
| Project instructions | Planned | – | – | No evidence found | – | None | No | Unknown: not found in the ledgers I read |
| Preserve each individual conversation with every agent | In progress | Lead | c4df38e | Per-chat persistence tested as above | AW | RC1, RC2 | In production code | A standing per-agent conversation for all eight characters is not evidenced |
| Live session visibility (Execution Centre) | Deployed | Lead | c4df38e | 2026-12-06 production executions viewed | AW; AU | RC1, RC2 | Production | OpenCode shows no session id (AU gap 7) |
| Agent permissions (per-agent enable, pause, retire, budget, subscription-tool rule) | Implemented | Lead | c4df38e | Unit tests per AU ("a paused agent is never claimed" etc.) | AU controls table | RC1, RC2 | In production code | Per-agent repository restriction is a gap; repositories host-wide |
| Manual agent choice | Deployed | Lead | c4df38e | Owner-started chains in production | PR | RC1, RC2 | Production | None |
| Intervention during execution (note reaches the next step) | Tested | Lead | c4df38e | 2026-12-06 dev-server execution `a11fd837`; Gemini followed the note | AW | RC1, RC2 | In production code | Cannot reach the running step (headless CLIs take no input) |
| Durable cancellation (as deployed) | Tested | Lead | c4df38e | Whole process tree ended live 2026-12-06 (dev server) | IL; AU | RC1, RC2 | In production code | Overstated in c4df38e: a budget-blocked step survived a stop; fixed only on `claude/workforce-audit`. Production stop test NOT RUN |
| Failure recovery | Tested | Lead | c4df38e | 2026-12-06 mission `2ac02bda` resumed after the server stopped; lease-expiry tests | IL; AU | RC1, RC2 | In production code | Provider fallback deliberately manual |
| Automatic reconnection (worker) | Deployed | Lead | c4df38e | 2026-12-07 production: one failed heartbeat during the 44 s deploy stop, none since; worker reporting again 09:58 after the reboot | PR 07:37, 09:55 rows | RC1, RC2 | Production | None |
| Efficient token reservations (sized by task) | Implemented | Claude worker | `claude/budget-and-security-events` `8ef366e`, in c4df38e | 2026-12-06: 28 tests; stress test 39/39 in affected files (two connections cannot reserve a budget twice; NaN usage fixed) | PR 22:38 and 23:20 rows | RC1, RC2 | In production code; no production run since the deploy recorded | Reservation limits are not a cap on actual subscription-tool use (AU wording fix) |
| Provider availability monitoring | Planned | – | – | None | – | None | No | Only the worker's verified tool list exists |
| Usage and spending safeguards (hard caps, spend-cap refusal, emergency stop) | Deployed | Lead | c4df38e | 2026-12-06 spend-cap refusal tested; global stop tests | IL; AU | RC1, RC2 | Production (budget 1,000,000 tokens set 21:00) | None |
| Develop access switch (off) | Deployed | Lead | c4df38e | Unit test; production repositories limited to `exec-test` | PR 21:00 row | RC1, RC2 | Production | None |
| Resisting instructions hidden in files and pages | Tested | Lead | c4df38e | 2026-12-06 production: Gemini attempted the canary read twice and agy refused; Claude Code and Codex ignored it | PR; IL | RC1, RC2 | Production | None |
| Refused agent actions recorded as security events | Implemented | Claude worker | `96a825f` and `8ef366e` lineage, in c4df38e | 2026-12-06 tests; Claude Code's signal stub-tested only | PR 22:38 row; AU | RC1, RC2 | In production code | No live proof; Sys does not yet consume them |
| Claude and ChatGPT export import | Implemented | Lead | c4df38e | Fixture only | IL | RC1, RC2 | In production code | Not run on a real export |
| All execution information genuine | Tested | Lead | c4df38e | Session ids come only from worker start lines (test); impossible token reports refused | AU | RC1, RC2 | In production code | Token figures are tool-reported and trusted, not verified |

## 4. Qwen Ops (local operations assistant, on the desktop, outside the repository)

| Feature | Status | Responsible | Branch/commit | Tests performed | Evidence | Integration | Deployment | Remaining blockers |
|---|---|---|---|---|---|---|---|---|
| OpenCode 2.4.5 with local `qwen2.5-coder:14b`; owner's OpenCode and Ollama config untouched | Tested | Claude worker | None (desktop `Q`) | 2026-12-06 21:52: created, read and ran PowerShell for real | `Q`/README; PR | None | Desktop only | None |
| Deny-by-default permissions (workspace files, exact command list, no web) | Tested | Claude worker | `Q` | 2026-12-06: `whoami`, outside read, `../escape.txt`, chained command all refused | PR; `Q` | None | Desktop only | None |
| Authenticated hand-over: Claude to Qwen | Tested | Claude worker | `Q` | 2026-12-06: health, worker, resources, homelab, configuration checks | PR | None | Desktop only | None |
| Authenticated hand-over: Mission Control and Codex to Qwen | Planned | – | – | None | IL roadmap | None | No | Needs a narrow authenticated interface |
| Authorised PowerShell, system checks | Tested | Claude worker | `Q` | 2026-12-06 operations check 6/6 verified; 2026-12-07 health, homelab and worker checks verified | PR 22:15, 10:58 | None | Desktop only | None |
| Restricted SSH (forced read-only script) to the Lenovo | Tested | Claude worker | Probe at `~/mc-probe/probe.sh` on the Lenovo | 2026-12-06 shell, terminal, forwarding refused; 2026-12-07 probe extended (collector, Kuma monitors, listening ports) | PR 22:15, 22:33, 10:58 | None | On the Lenovo as a read-only script | None |
| File handling inside its workspace | Tested | Claude worker | `Q` | 2026-12-06 write outside folder refused | PR | None | Desktop only | None |
| Approved development scripts | Planned | – | – | None | – | None | No | Unknown: not found |
| Structured results graded against real tool events | Tested | Claude worker | `Q` | 2026-12-06; probe returns counts itself after Qwen miscounted 28 as 25 | PR | None | Desktop only | None |
| Persistent queue; supervisor; start at logon; auto restart | Tested | Claude worker | `Q` | 2026-12-06: kill tests back within 2 s; one copy only; hidden; cold start | PR 22:28 | None | Desktop only | None |
| Credentials isolated by OS mechanisms | Planned | – | – | Own SSH key with forced command exists; no OS credential-store use recorded | PR | None | No | Unknown |
| No unrestricted admin, no personal secrets | Tested | Claude worker | `Q` | Runs without administrator rights; personal SSH key never used | PR | None | Desktop only | None |
| Qwen interrupted tasks never rerun; adapter rejects unexpected arguments | Tested | Claude worker | `Q` | 2026-12-06 queue re-tested after restart | PR 21:58 | None | Desktop only | None |

## 5. Interface

| Feature | Status | Responsible | Branch/commit | Tests performed | Evidence | Integration | Deployment | Remaining blockers |
|---|---|---|---|---|---|---|---|---|
| Audit every page | In progress | Claude worker | c4df38e `IA` | 2026-12-07 audit sampled Home, Office, Settings, Agents, Businesses at desktop, tablet and phone widths | IA; `docs/evidence/interface-audit-2026-12-07/` | RC2 | Partly in production | Full page-by-page audit not recorded as complete |
| Page frame and title alignment | Deployed | Claude worker | `fc94ce0` | Measured 1920 and 1280 px, 2026-12-06 | PR | RC1, RC2 | Production | None |
| `/projects` placeholder replaced | Deployed | Claude worker | `fc94ce0` | 2026-12-06 | PR | RC1, RC2 | Production | Other placeholders unaudited |
| Remove all placeholders | Planned | – | – | None | IL roadmap | None | No | Audit after layout review |
| Needless centred containers and empty space | In progress | Claude worker | `cdd85e5` | Before and after screenshots 2026-12-07 | `docs/evidence/interface-audit-2026-12-07/` | RC2 | In production code | Not every page |
| Navigation and incomplete pages | Planned | – | – | None | – | None | No | Unknown |
| Sage green and cream identity | Planned | – | – | None | IL roadmap "Planned" | None | No | No evidence found |
| Desktop monitors | Implemented | Claude worker | c4df38e | 1920 and 1280 px, browser, fixture data | evidence dir | RC2 | In production code | 4K/ultra-wide not recorded |
| Samsung tablet | Blocked | Owner | `claude/tablet-kiosk` | Emulated 1280x800 and 800x1280 only (fixture); TA has 22 rows all NOT RUN | `docs/evidence/kiosk-2026-12-07/`; TA | None | No | Physical device |
| iPhone | Blocked | Owner | `cdd85e5` | Emulated phone-width screenshots only | evidence dir | None | No | Physical device |
| Every control really works | Planned | – | – | None | – | None | No | Needs a control inventory |

## 6. Characters and the living office

| Feature | Status | Responsible | Branch/commit | Tests performed | Evidence | Integration | Deployment | Remaining blockers |
|---|---|---|---|---|---|---|---|---|
| All eight characters present in the office (stills) | Deployed | Claude worker | `e845995`, c4df38e | 2026-12-06 office renders eight; production office "serves eight characters" 2026-12-07 | PR 23:31, 07:37 rows | RC1, RC2 | Production | Sys provisional |
| Simulation: floor grid, A* paths, speeds, strolls, avoidance, depth | Tested | Claude worker | `claude/living-office` in c4df38e | 2026-12-06: 27 tests; all seven characters walked in a 30 s measured run (dev) | PR 22:00, 22:45 | RC1, RC2 | In production code | Production run not recorded; idle movement is simulated |
| Walk freely and navigate furniture (isometric) | In progress | Claude (Opus) | `claude/office-isometric` | Typecheck; 79 character tests | PR item 1 | None | No | "Now: navigation around furniture" |
| Visit colleagues, sit on sofas, use desks, rest, interact | In progress | Claude (Opus) | `ef94d59` | Seating unit tests; visual re-capture NOT RUN | PR item 1 | None | No | Sofa and colleague visits not evidenced |
| Work states tied to real execution events | Tested | Claude worker | c4df38e | 2026-12-06 dev: office "Live, 1 working" during a mission | IL | RC1, RC2 | In production code | Production not recorded |
| No bouncing stills for walking | Deployed | Claude worker | `6e51ace` in c4df38e | 2026-12-06 | PR 22:45 | RC1, RC2 | Production | None |
| Ozo and Claude: directional walk, sit, type (pack v0.2) | Implemented | Claude (Opus) | `claude/office-isometric` `f742783` onward | 2026-12-07: seen running on fixture data; 74 then 79 character tests | `docs/ANIMATION-PACK-V0.2.md` on branch | None | No | Not in an RC |
| Ozo and Claude: run, turn, blink, talk, listen, sleep, celebrate, personality | Planned | – | – | Pack has only walk, sit, type per PR | PR item 1a | None | No | Art and rigging |
| ChatGPT, Gemini, Grok, Qwen, Meta, Sys: full animation set from approved art, rigged | In progress | Claude (Opus) | `claude/character-art` (local only, `f72390c`) | None recorded | PR item 2 | None | No | Pack has only `idle_front` for five of them |
| Sys walk and patrol frames (provisional) | Deployed | Claude worker | `e845995`, `c8dfb56` | 2026-12-06: 6-frame cycles in headless Chrome; 29 character tests | PR 23:23, 23:31 | RC1, RC2 | Production | Idle drawn ~20% taller; owner to look at Sys |
| Animation pipeline (`scripts/character-frames.mjs`; programmatic assembly and validation) | Implemented | Claude (Opus) | `8973294` on `claude/office-isometric` | 2026-12-07: character tests 74 of 74 | PR item 1; `docs/ASSET-PIPELINE.md` | None | No | Validation of ChatGPT E atlas spec (below) not confirmed |
| Source atlas spec: 2048x768, 8x3, 24 frames, 256 px, ground anchor (128,244), magenta background, transparent runtime PNGs (ChatGPT E) | In progress | Claude (Opus) | pipeline above | Pack validated: 327 of 327 checksums match | PR 1a row | None | No | The pipeline's conformance to every number in E is not recorded |
| Preserve the v0.2 archive and checksums | Implemented | Lead | `claude/animation-pack-v0.2` `de6bc2a` | 2026-12-07: ZIP check OK, 327 of 327 checksums, SHA-256 `9ece1859…` of the 60,174,529-byte archive | `docs/art/animation-handover-v0.2` on branch | None | No | Branch not merged (also in `office-isometric` and `desktop-companion`) |
| Character Lab previews of every animation | In progress | Claude (Opus) | c4df38e (Lab exists); extension on `office-isometric` | Lab shows Sys frames; "frames missing" for the rest | CG | RC1, RC2 | In production code | Labels needed: original, rigged, procedural, missing (ChatGPT E) |
| Walk, run, turn, sit, stand, blink, type, talk, listen, sleep, celebrate for all eight | Planned | – | – | None for run, turn, blink, talk, listen, sleep, celebrate | CG; PR | None | No | Art |
| Character-specific behaviours (Sys patrols and inspects security events) | Planned | – | – | Sys patrol frames only | CG | None | No | Depends on Sys rules (section 8) |
| Reuse of the character assets across office and companion | Implemented | Claude (Opus) | `claude/desktop-companion` `a61bd81` | Companion reads the pack from `docs/art` (32 tests, worker's run) | PR item 6 | None | No | Not merged |

## 7. Windows desktop companion (RC4)

| Feature | Status | Responsible | Branch/commit | Tests performed | Evidence | Integration | Deployment | Remaining blockers |
|---|---|---|---|---|---|---|---|---|
| Prototype (C# built with Windows' own compiler, no downloads) | Tested | Claude (Opus) | `claude/desktop-companion` `814de3c` (8 ahead; PR records `a61bd81`; worktree `mc-companion` has uncommitted changes) | 2026-12-07: run briefly on the owner's desktop; 32 tests, 0 failed (worker's run); 0.58% of one core, 66 MB; both 4K monitors at 150% found | PR item 6; `desktop-companion/README.md` | None | No | "Demo, not connected" mode only; later commits `2e378e2`, `814de3c` (review fixes) not in the ledger |
| Installable app | Planned | – | – | None | – | None | No | No installer found |
| Transparent click-through windows, one strip per monitor | Tested | Claude (Opus) | as above | 2026-12-07 brief run on the desktop | PR | None | No | Strip above the taskbar, not free roaming |
| Free roaming across both monitors, drag, window-edge interactions | Planned | – | – | None | – | None | No | Not built |
| Per-character visibility and sizes; desktop and floating modes | Planned | – | – | None | – | None | No | |
| Focus mode, gaming mode | Planned | – | – | None | – | None | No | |
| Full-screen detection and pause (Resolve, lock screen) | Tested | Claude (Opus) | as above | 2026-12-07 brief run; pause trigger logged | PR; `a61bd81` | None | No | ChatGPT C also asks focus behaviour and request deadlines verified; review fixes `814de3c` untested in ledger |
| Tray menu; hotkey for interact mode | Tested | Claude (Opus) | as above | 2026-12-07 brief run | PR | None | No | A global hide shortcut and auto start are not recorded |
| Auto start at logon; global hide shortcut | Planned | – | – | None | – | None | No | |
| Click a character: activity, progress, prompt, history, controls, approvals, notifications | In progress | Claude (Opus) | `Panels.cs` modified, uncommitted in `mc-companion` | None | `mc-companion` status | None | No | Needs live feed and interactive credential |
| Synchronised with Mission Control (read-only feed) | Implemented | Claude (Opus) | `claude/viewer-device-token` `0e07668` (5 ahead; `mc-viewer` has uncommitted `companion-credentials.ts`, `credential-limiter.ts`) | 2026-12-07: 25/25 new tests (re-run by the lead); mission 566/570 (4 known Windows) | PR item 6a | None | No | Migration 0028; companion not yet wired to the live route |
| Viewer token security review (binding, expiry, revocation) | In progress | Codex; Claude (Opus) | `0e07668`+ uncommitted | Codex: 3 medium (list route guard, lockout by bad attempts, limiter growth), 1 low; fixes in progress | PR item 6a | None | No | Re-review |
| Read-only credentials cannot submit prompts, cancel, approve or execute (ChatGPT C) | Implemented | Claude (Opus) | `0e07668` | Included in the 25 tests (fixed words only in the companion view) | PR; `920acc2` | None | No | Prove again after review fixes |
| Interactive companion credentials; secure local storage | Planned | Claude (Opus) | `claude/viewer-device-token` (follow-on, RC4) | None | PR 6a title | None | No | RC4 not started; independent review required before enrolment (maintenance step 13) |
| Active missions survive companion close | Planned | – | – | Server-side execution is independent by design, not tested with the companion | – | None | No | Test needed |
| RC4 as the release vehicle | Planned | Lead | no `release-candidate-4` branch | None | – | None | No | After RC3; may run in parallel (ChatGPT C) |

## 8. Sys security intelligence

| Feature | Status | Responsible | Branch/commit | Tests performed | Evidence | Integration | Deployment | Remaining blockers |
|---|---|---|---|---|---|---|---|---|
| Uptime Kuma as a source | Deployed | Claude worker | `claude/sys-kuma-monitoring` in c4df38e | 2026-12-07 10:05 in production: "All 1 service online"; outage test 10:10 shown (Offline then back); collector tests 122, TypeScript 23 | PR 10:05, 10:12 rows; `docs/evidence/release-candidate-2-2026-12-07/` | RC2 | Production | None |
| Defender, Windows Firewall, Event Log counts (read-only, no admin) | Implemented | Claude worker | `claude/sys-windows-sources` `aae7eda` in c4df38e | `Get-MpComputerStatus` read in 351 ms on the desktop; 3 RC2 regression tests; reviewed | SW | RC2 | In production code | Not shown through production with the desktop collector posting (`windowsSecurity` setting and reinstall not recorded) |
| Sysmon | Blocked | Owner | – | None | PR "Sysmon and AdGuard Home: not requested yet" | None | No | Owner approval and install; config being prepared by `claude/sys-security` |
| AdGuard Home as a source | Planned | – | – | None | – | None | No | AdGuard not installed |
| Tailscale as a source | Planned | – | – | None | – | None | No | Unknown |
| Mission Control execution audit logs as a source | Implemented | Claude worker | `96a825f` | 2026-12-06 tests (refused actions recorded, secrets redacted) | PR | RC1, RC2 | In production code | No live run |
| Authorised network telemetry | Planned | – | – | v0.4 Network Intelligence exists in production for other purposes | `docs/NETWORK-V0.4.md` | None | No | Not a Sys source yet |
| Backup monitoring | Planned | – | – | None | – | None | No | |
| Service health | Deployed | Claude worker | c4df38e | Kuma reading, Sys says never healthy unless current | PR | RC2 | Production | Covers Kuma monitors only |
| Deterministic rules, incident history, severities, notifications | In progress | Claude (Opus) | `claude/sys-security` at `c4df38e` (no commits yet; worktree `mc-sys-security` clean) | None | PR item 13 "In progress" | None | No | Nothing committed |
| Suspicious processes, malware detections, unusual connections, unfamiliar devices, permission violations, configuration changes | Planned | – | – | None | – | None | No | Where coverage supports |
| Confirmed threat vs unusual activity vs monitoring unavailable | Implemented | Claude worker | `85965ab` in c4df38e | 2026-12-07 regression tests: events never called threats; enabled product never called proof of security | PR 09:20 row | RC2 | In production code | |
| Qwen for sensitive local analysis | Planned | – | – | None | – | None | No | |
| Sys relays to Ozo and delegates approved investigations | Planned | – | – | None | – | None | No | |
| Security dashboard and daily briefing | Planned | Claude (Opus) | `claude/sys-security` | None | PR item 13 | None | No | |
| Click Sys: profile and incidents | Deployed | Claude worker | c4df38e | 2026-12-07 10:05 production screenshot of Sys's profile | PR | RC2 | Production | Incidents list does not exist yet |
| Ask Sys; approve supported responses; explicit approval for remediation | Planned | – | – | None | – | None | No | No remediation code exists |
| No replacement antivirus; no passwords, keystrokes, private messages, encrypted contents | Implemented | Claude worker | `aae7eda` | Collector reads counts and statuses only; reviewed | SW | RC2 | In production code | |

## 9. Homelab

Lenovo state supplied by the coordinator, checked just now: Tailscale Serve 443 to Mission Control (127.0.0.1:8080), 3443 to Uptime Kuma (127.0.0.1:3001), 8920 to Jellyfin (127.0.0.1:8096, paused, nothing listening). 5443 is not configured and is reserved for n8n.

| Feature | Status | Responsible | Branch/commit | Tests performed | Evidence | Integration | Deployment | Remaining blockers |
|---|---|---|---|---|---|---|---|---|
| Mission Control on the Lenovo, Tailscale Serve only | Deployed | Owner | c4df38e | Health ok locally and over Tailscale; no Funnel | PR 09:46, 09:55 | RC2 | Production | None |
| Uptime Kuma commissioned (install, monitor, restore rehearsal, reboot, outage, Sys reading) | Tested | Owner; Claude worker | `claude/homelab-uptime-kuma` `880a76d` (2 ahead of c4df38e: restore and create-admin commits `95aab81`, `880a76d` are NOT in c4df38e) | 2026-12-07: rehearsal 09:14, reboot 09:55, outage 10:10, refused on six other addresses; 171 MB resident, load 0.15 | PR rows 07:48 to 10:12; `~/mc-kuma-install.log` | Only the earlier installer (`77da806`) is in RC1 and RC2 | Running on the Lenovo, but the installer actually used is not in c4df38e | Merge `claude/homelab-uptime-kuma` into RC3; owner to remove the rehearsal volume |
| Jellyfin 12.4.0 | Blocked | Owner | `claude/homelab-jellyfin` `f4a4837` (5 ahead; `mc-jellyfin`) | 2026-12-07 11:00: installed, healthy, loopback only, libraries added, Kuma monitor up, sign-in page loaded over the tailnet; then PAUSED at the owner's request 10:50; 31 pass, 2 skipped | PR | Not in any RC | Paused; nothing listens on 8096 | Media into `~/media`, resume, tailnet rule for 8920, tablet playback; hardware transcoding settings NOT RUN |
| Jellyfin direct play, hardware acceleration, playback verification, approved devices | Planned | Owner | – | None | – | None | No | After media exists |
| n8n installer (private admin, own id 10050, restricted filesystem, persistent volume, protected backups) | In progress | Claude (Sonnet) | `claude/homelab-n8n` `54db065` (8 ahead; `mc-n8n` has uncommitted edits to install.sh, compose.yml, README, `volume-backup.sh`, tests) | 2026-12-07: first review 7 findings fixed; second independent review NOT READY (1 high: crash under its own id; 1 medium: backup key exposure); fixes in progress | PR items 3 and rows | Not in any RC | Not installed | Review again; owner `sudo` install; id with no account entry checked at install; 5443 reserved |
| n8n enquiry workflow with synthetic data | Implemented | Claude (Sonnet) | `claude/n8n-demo-workflow` `9d1630a` (10 ahead) | 2026-12-07: 22 of 22 tests, re-run by the lead; Codex findings fixed | PR item 4 | Not in any RC | No | Import and run inside n8n 3.4.5 NOT RUN; simultaneous submissions can race |
| AdGuard Home: prepared for one test device | In progress | Claude (Sonnet) | `claude/homelab-adguard` `0c37ec6` (9 ahead; `mc-adguard` has uncommitted `compose.dns.yml`, `ingress.nft.in`, `seed-list.awk`, `serve-json.py`) | 2026-12-07: 33 of 34 stand-in tests pass, 1 skipped (no docker compose); Codex review: HOLD (5 high) | PR item 5 | Not in any RC | Not installed | Fixes in progress; never run on real Docker |
| AdGuard A1: fix the executable-capability issue without weakening protections (derived image pinned to a verified upstream digest if needed) | Planned | Claude (Sonnet) | – | None | `rc3-review.md` A | None | No | Not found in any commit; Unknown |
| AdGuard A2: unprivileged internal DNS port (such as 5353) mapped from host 53 over TCP and UDP; non-root user; caps restricted; no-new-privileges; never privileged or Docker socket | In progress | Claude (Sonnet) | uncommitted `compose.dns.yml` in `mc-adguard` | None | `mc-adguard` status | None | No | Verify the real container starts and resolves |
| AdGuard A3: two independent access controls (Tailscale policy and `allowed_clients`) | In progress | Claude (Sonnet) | uncommitted `ingress.nft.in`, `seed-list.awk` | None; Codex found Tailscale ingress not enforced | PR item 5 | None | No | Tailscale policy backup and the narrowly scoped rule are owner steps (D3, D4) |
| AdGuard A4: verify the real client source address; never allow the Docker gateway or broad subnets | Planned | Claude (Sonnet) | – | None | – | None | No | Needs real Docker |
| AdGuard A5: dedicated start-up supervisor waiting for Docker, Tailscale and the expected private IP; no conflict with Docker restart policies | Planned | Claude (Sonnet) | – | None | – | None | No | Not found in the branch |
| AdGuard A6: recovery after a genuine host restart | Blocked | Owner | – | NOT RUN | – | None | No | Owner authorises a reboot |
| AdGuard B: install sequence (loopback first, wizard via SSH tunnel, stop before applying restricted config, verify config and policy before publishing, upstream bootstrap independent of AdGuard, interrupted install stays private) | In progress | Claude (Sonnet) | `0c37ec6` README and `install.sh` | Stand-in tests only; Codex hold included "DNS published before the allowlist" | PR item 5 | None | No | Fixes under way |
| AdGuard B: authorised and unauthorised device tests; TCP and UDP; malicious-domain blocking; original DNS restoration procedure | Planned | Owner | – | NOT RUN | – | None | No | Owner's test device |
| AdGuard household rollout with tested rollback; household DNS, DHCP, routing unchanged until the one-device test passes | Planned | Owner | – | None | PR "separate approval" | None | No | Owner approval |
| Tailscale exit node | Planned | Claude (Sonnet) | `deploy/homelab/adguard/EXIT-NODE.md` on `claude/homelab-adguard` | None | file | None | No | Prepare only |
| Umami, SearXNG, Stirling PDF installers | In progress | Claude (Sonnet) | `claude/homelab-services` at `54db065` (no new commits; `mc-homelab-svc` clean) | None | PR item 14 | None | No | Nothing committed yet |
| Future NAS and encrypted backup destinations (no purchase) | Planned | Owner | – | None | – | None | No | Owner decision |
| Genuine availability indicators for each service in Mission Control | In progress | Claude worker | Kuma monitors via Sys (c4df38e); kiosk service tiles on `claude/tablet-kiosk` | 2026-12-07 Kuma live in production; kiosk fixture | PR; TA | RC2 for Sys | Kuma and Mission Control shown in production | Other services not installed |
| Private via Tailscale, no unnecessary public listeners | Tested | Owner; Claude worker | Kuma installer | 2026-12-07: Kuma refused on six other addresses; Serve ports 443, 3443, 8920 tailnet only, no Funnel | PR 07:48, 11:00 | None | On the Lenovo | Never blanket tailnet access to 3443, 8920, 5443: scoped rules are D4 |
| Measure real memory, CPU, storage, network; do not overload the Lenovo | In progress | Claude worker | – | Kuma 150 to 171 MB, about 0 CPU; Lenovo 5.5 GB available, load 0.15 to 0.3, 82 GB free (2026-12-07) | PR | None | – | Re-measure with Jellyfin, n8n, AdGuard |

## 10. Digital Growth Studio

| Feature | Status | Responsible | Branch/commit | Tests performed | Evidence | Integration | Deployment | Remaining blockers |
|---|---|---|---|---|---|---|---|---|
| Enquiry management and onboarding | Implemented | Claude (Sonnet) | `claude/n8n-demo-workflow` `9d1630a` | 22/22 on a synthetic dataset; not run in n8n | PR item 4 | None | No | n8n not installed; no real customer communication until authorised |
| Prospect research | Implemented | Claude worker | v1.3 workflows in c4df38e (`3d4bca2` lineage) | Fixture and draft-only per IL | IL | RC1, RC2 | In production code | Live integrations need owner tokens |
| SEO audit; accessibility audit; performance audit; website audit | Implemented | Claude worker | v1.3 "website audit" in c4df38e | Fixture only | IL | RC1, RC2 | In production code | Split into three audits not evidenced |
| Website uptime monitoring | Deployed | Owner; Claude worker | Kuma | Kuma monitors Mission Control in production | PR | RC2 | Production | Client websites not added |
| Competitor research | Implemented | Claude worker | v1.3 | Fixture | IL | RC1, RC2 | In production code | |
| Monthly client reporting | Planned | – | – | None | IL roadmap | None | No | |
| Content research | Tested | Lead | c4df38e | 2026-12-06 dev-server `a11fd837` (two providers, ended "needs your decision") | AW | RC1, RC2 | In production code | Draft-only |
| Approved automation | Planned | – | – | None | – | None | No | Needs n8n |
| Website analytics (Umami) | In progress | Claude (Sonnet) | `claude/homelab-services` | None | PR item 14 | None | No | Nothing committed |
| Maintenance workflows | Planned | – | – | None | – | None | No | |
| Client data isolation | Implemented | Claude worker | v0.8 workspaces in c4df38e | Data-separation tests per IL | IL | RC1, RC2 | In production code | |
| Prioritise time saved, subscription savings, business generation | Planned | Lead | – | None | – | None | No | No measurement exists |

## 11. Tablet headquarters

| Feature | Status | Responsible | Branch/commit | Tests performed | Evidence | Integration | Deployment | Remaining blockers |
|---|---|---|---|---|---|---|---|---|
| `/tablet` page, Wake Lock and night dimming (older page) | Implemented | Claude worker | c4df38e | Unit tests | IL roadmap | RC2 | In production code | Real tablet NOT RUN |
| `/kiosk`: office, monitoring, service tiles, tabs | Implemented | Claude (Sonnet) | `claude/tablet-kiosk` `260a2da` | See RC3.8; screenshots at 1280x800 and 800x1280 | `docs/evidence/kiosk-2026-12-07/` | None | No | Not in an RC |
| Reconnection, wake lock single flight, burn-in rotation, night dimming, full screen, touch | Implemented | Claude (Sonnet) | same | 25/25 kiosk tests; two Codex reviews; high finding fixed | PR item 7 | None | No | Physical checks NOT RUN |
| Agent activity, approvals count, completed work | In progress | Claude (Sonnet) | same | Approvals count is in TA row 9 (NOT RUN); missions and completed work not evidenced | TA | None | No | |
| Security (Sys), Kuma, homelab launcher | Implemented | Claude (Sonnet) | same | Fixture | TA rows 6 to 8 | None | No | Service addresses are tailnet names in the bundle |
| Active conversations, hardware health, network status | Planned | – | – | None | – | None | No | Not found in the kiosk files |
| Configurable rotation | Implemented | Claude (Sonnet) | same | Kiosk tests | PR | None | No | |
| PWA install (manifest, icon, no sensitive caching) | Planned | – | – | `kiosk` branch has no manifest of its own; TA step 2 expects Add to Home screen | TA | None | No | Unknown whether installable |
| Useful when the desktop is off | In progress | Claude (Sonnet) | same | Not tested | – | None | No | Depends on Lenovo-hosted data |
| No credentials or private conversations in kiosk mode | Implemented | Claude (Sonnet) | `37f6cce`, `260a2da` | Fixture: addresses hidden after a 401 until a poll succeeds; production build had no fixture text on `37f6cce` | PR item 7 | None | No | |

## 12. Character voices

| Feature | Status | Responsible | Branch/commit | Tests performed | Evidence | Integration | Deployment | Remaining blockers |
|---|---|---|---|---|---|---|---|---|
| Evaluate Kokoro, Piper, Whisper and alternatives; licences and casting | In progress | Claude (Sonnet), research only | – (no commit) | None | PR item 15 | None | No | No downloads yet |
| Local TTS and STT implementation | Planned | – | – | None | No voice files in `c4df38e` | None | No | ChatGPT G: research must lead to implementation and tests |
| Distinct voice, accent and personality per character | Planned | – | – | None | – | None | No | |
| Spoken conversations, audible progress, genuine notifications, speaking animations | Planned | – | – | None | – | None | No | Needs talk frames (section 6) |
| Push to talk, subtitles, per-character volume, global mute | Planned | – | – | None | – | None | No | |
| Local microphone, no continuous recording, low resource | Planned | – | – | None | – | None | No | Memory budget on the desktop |
| Reuse across Windows, tablet, main app | Planned | – | – | None | – | None | No | |

## 13. Long-term reliability

| Feature | Status | Responsible | Branch/commit | Tests performed | Evidence | Integration | Deployment | Remaining blockers |
|---|---|---|---|---|---|---|---|---|
| Health checks | Deployed | Owner | c4df38e | Health endpoint and Kuma monitor in production | PR | RC2 | Production | |
| Local encrypted backup; cold backup before each deploy | Deployed | Owner | `~/mc-maintenance.sh` | 2026-12-07 deploy: cold backup verified, gzip and SHA-256 | PR 09:46 | RC2 | Production | |
| Encrypted off-device backup | Blocked | Owner | – | NOT RUN | PR "Waiting" | None | No | Owner's passphrase on the Backups page and a destination |
| Tested restore | Tested | Owner | Kuma rehearsal script | 2026-12-07 Kuma restore rehearsal passed; Mission Control restore into a separate folder tested on the desktop only | PR 09:14; IL roadmap | None | Not on the Lenovo for Mission Control | Mission Control restore verification (maintenance step 2) NOT RUN |
| Dependency monitoring, provider compatibility checks | Planned | – | – | One manual check of providers' official pages 2026-12-06 | IL | None | No | |
| Supervision and auto recovery | Tested | Owner | – | 2026-12-07 reboot check passed within a minute; Qwen supervisor tests | PR 09:55 | RC2 | Production | |
| Log rotation, storage limits, resource monitoring | Planned | – | – | Fleet telemetry exists | – | None | No | |
| Maintenance reporting | Planned | – | – | None | – | None | No | |
| Data portability, versioned configuration | Planned | – | – | None | IL roadmap "Planned" | None | No | |
| Controlled updates; no automatic unreviewed production updates | Deployed | Lead; owner | `~/mc-maintenance.sh` pins the commit; owner types DEPLOY | 2026-12-07 38 stand-in tests; one real fault found and fixed (put-back) | PR 09:46, 09:47 | RC2 | Production | |
| Ozo and Sys find problems and delegate; agents prepare fixes on branches with tests | Planned | – | – | None | – | None | No | Depends on Sys relaying (section 8) |

## 14. Owner involvement minimal (ChatGPT D: the 13-step maintenance session, in this order)

The sequence is queued as PR item 12. Exact commands, expected results and rollback for each step are not written yet. Household internet must stay up throughout. No credentials through chat.

| Feature | Status | Responsible | Branch/commit | Tests performed | Evidence | Integration | Deployment | Remaining blockers |
|---|---|---|---|---|---|---|---|---|
| D1 Production health and resource measurements | Planned | Lead prepares; owner or Qwen read-only probe | probe `~/mc-probe/probe.sh` | Probe exists and was run 2026-12-07 | PR 10:58 | None | – | Write the step |
| D2 Encrypted backup and restore verification | Blocked | Owner | – | NOT RUN | PR | None | – | Passphrase and destination |
| D3 Back up the existing Tailscale policy | Blocked | Owner | – | NOT RUN | `rc3-review.md` D | None | – | Owner's Tailscale admin; do it before any rule change |
| D4 Narrowly scoped service access rules (3443 Kuma, 8920 Jellyfin, 5443 reserved for n8n; no blanket tailnet access) | Blocked | Owner | – | NOT RUN. Serve state checked 2026-12-07: 443, 3443, 8920 configured; 5443 not configured | coordinator's Lenovo check | None | – | Owner edits policy |
| D5 Authorised and unauthorised access checks | Planned | Owner; lead supplies checklist | – | NOT RUN | – | None | – | After D4 |
| D6 Reviewed RC3 deployment | Planned | Owner approves; lead prepares | – | NOT RUN | PR item 11 | None | – | RC3, Linux tests, rollback |
| D7 Production app and agent smoke tests | Planned | Lead | – | NOT RUN | – | None | – | After D6 |
| D8 Private n8n install and admin | Blocked | Owner | `claude/homelab-n8n` | NOT RUN | PR | None | – | Review fixes; `sudo`; admin account |
| D9 Synthetic enquiry workflow check | Planned | Lead | `claude/n8n-demo-workflow` | NOT RUN | PR | None | – | After D8 |
| D10 Jellyfin media folder and playback | Blocked | Owner | `claude/homelab-jellyfin` | NOT RUN | PR | None | – | Media; resume |
| D11 Hardened AdGuard install and one-device test | Blocked | Owner | `claude/homelab-adguard` | NOT RUN | PR | None | – | Codex hold unresolved; household changes need approval |
| D12 Physical tablet and phone validation | Blocked | Owner | TA | NOT RUN (22 rows) | TA | None | – | Physical devices |
| D13 RC4 companion enrolment once its review passes | Blocked | Owner | – | NOT RUN | – | None | – | RC4 not built or reviewed |
| Authority for routine decisions; never ask for passwords in AI conversation | In progress | Lead | – | n/a | PR | None | – | Policy |

## 15. Reviews

| Feature | Status | Responsible | Branch/commit | Tests performed | Evidence | Integration | Deployment | Remaining blockers |
|---|---|---|---|---|---|---|---|---|
| Concrete review tasks with acceptance criteria and evidence | In progress | Codex (read-only); Claude (Opus) reviewers | per branch | Done: n8n first and second, Jellyfin twice, Kuma installer, restore script, kiosk twice, workforce audit, viewer token, AdGuard (hold), n8n demo | PR | None | – | Companion (running), workforce re-review (running), AdGuard re-review needed |
| Findings fixed and re-verified | In progress | Workers; lead | per branch | e.g. 7 of 7 audit findings fixed, tests re-run by the lead | AU; PR | None | – | AdGuard 5 high, n8n second review items open |
| No endless cosmetic cycles | In progress | Lead | – | n/a | – | None | – | Policy |

## 16. Roadmap and reconciliation

| Feature | Status | Responsible | Branch/commit | Tests performed | Evidence | Integration | Deployment | Remaining blockers |
|---|---|---|---|---|---|---|---|---|
| This document | Implemented | Claude (Sonnet) | not committed (scratchpad) | Compiled from git, no runtime test | this file | None | – | Lead to move into `docs/` on a branch and keep it updated |
| Reconcile all older branches | In progress | Lead | see (b) | `git merge-base`, `git cherry` and tree diffs run 2026-12-07 | (b) below | None | – | Decisions in (b) |
| Per-feature record (status, agent, branch, tests, evidence, integration, deployment, blockers) | In progress | Lead | `docs/PROGRESS.md` | – | PR | None | – | `docs/ROADMAP.md` at `c4df38e` still reflects 6 December (shows `41f3f3c` as production) and uses 11 sections, not 19 |
| A real `docs/TESTING.md` | Planned | Lead | none | None | – | None | – | Absent everywhere; Studio-style rule "mark NOT RUN" is applied ad hoc in PR |

## 17. Resources

| Feature | Status | Responsible | Branch/commit | Tests performed | Evidence | Integration | Deployment | Remaining blockers |
|---|---|---|---|---|---|---|---|---|
| Monitor desktop memory, CPU, GPU, disk, models | In progress | Lead | – | Builds and browser captures were skipped when memory fell under 3 GB (7 Dec) | PR items 1, 7 | None | – | No automatic monitor found |
| Lenovo monitoring | Deployed | Owner | collector in production | Collector active; load 0.15, 5.5 GB available (2026-12-07) | PR | RC2 | Production | |
| Local models and browsers only as needed; close own stale processes; preserve owner's apps (ChatGPT F) | In progress | Lead | – | None | – | None | – | Heavy-step lock |
| No raised spending limits or paid services | Deployed | Lead | – | Production budget stays 1,000,000 tokens; subscription CLIs only, no API keys | PR 21:00; IL | RC2 | Production | |

## 18. Final acceptance (all NOT RUN)

| Feature | Status | Responsible | Branch/commit | Tests performed | Evidence | Integration | Deployment | Remaining blockers |
|---|---|---|---|---|---|---|---|---|
| Open from desktop, tablet and phone | Blocked | Owner | – | Desktop: owner signed in 7 Dec; tablet and phone NOT RUN | PR | None | – | Physical devices |
| Submit a request and agents collaborate | In progress | Lead | – | Owner-started chains work in production; objective intake not built | PR | None | – | Section 3 |
| Existing conversations and approved memories | Tested | Lead | – | Dev server only | IL | None | – | Production restart and memory check NOT RUN |
| Genuine character activity in the office | Tested | Lead | – | Dev server (2026-12-06) | IL | None | – | Production NOT RUN |
| Click roaming desktop characters to talk | Planned | – | – | None | – | None | – | RC4 |
| Meaningful Sys alerts | Planned | – | – | None | – | None | – | Section 8 |
| Homelab services | In progress | – | – | Kuma only | – | None | – | |
| Jellyfin streaming | Blocked | Owner | – | NOT RUN | – | None | – | Media |
| Digital Growth Studio automations | Planned | – | – | None | – | None | – | n8n install |
| Monitor websites and servers | In progress | – | – | Mission Control only | – | None | – | |
| Character voices | Planned | – | – | None | – | None | – | |
| Recover after failures | Tested | Owner | – | Reboot, outage, restore rehearsal for Kuma; worker reconnection in production | PR | None | – | Mission Control restore NOT RUN |
| Maintain and update without rebuilding | Deployed | Lead; owner | – | RC2 upgrade script used 7 Dec | PR | RC2 | Production | |

## 19. Begin immediately; final handover

| Feature | Status | Responsible | Branch/commit | Tests performed | Evidence | Integration | Deployment | Remaining blockers |
|---|---|---|---|---|---|---|---|---|
| Work started immediately, delegated aggressively where safe | In progress | Lead | – | n/a | PR | None | – | |
| Do not stop after RC3 or RC4 | In progress | Lead | – | n/a | – | None | – | |
| Final handover: evidence, demos, screenshots, recordings, deployment, recovery, known limits | Planned | Lead | – | None | – | None | – | Recordings: none found anywhere |

---

## (a) Older requirements the new directive does not mention but are still outstanding

From the 6 December roadmap, `IMPLEMENTATION-LEDGER.md`, `DEPLOYMENT-READINESS.md`, `OWNER-SESSION.md` and `PROGRESS.md`:

1. Encrypted off-box backup of Mission Control, with a passphrase only the owner types (also D2).
2. Restore of a Mission Control snapshot into a separate folder on the Lenovo (done on the desktop only).
3. Production checks the audit lists: stop on a running mission, persistence after a restart, memory permissions.
4. Owner sign-in after the upgrade was marked "not yet checked" at 07:37 and later implied at 10:05; not recorded as an explicit check.
5. Live send from the character profile in production.
6. Per-agent repository restrictions (AU gap 6) and OpenCode session ids on the Execution page (gap 7).
7. A note that reaches the running step (gap 8; needs interactive sessions).
8. Retry a failed step with another tool (gap 5).
9. Real export import (Claude and ChatGPT), as a fixture so far.
10. Live read-only business integrations (GitHub, Vercel, website availability, n8n, Supabase, Google and Microsoft calendars; v1.2) blocked on owner tokens.
11. Meta (Muse) provider endpoint unconfirmed; adapter blocked.
12. Ozo's replies path (`OZO-RELAY.md`, firewall rule for the relay) from the overnight session: status not restated in current ledgers.
13. Remove the Kuma rehearsal volume (owner, when convenient).
14. Jellyfin tailnet rule for 8920 points at nothing while paused.
15. The 6 December roadmap rows on animation frames for all characters, PixiJS in the lab only, and Muse/Meta manual use.
16. Windows desktop collector `windowsSecurity` setting and reinstall to show the Sys desktop security reading end to end.
17. `docs/ROADMAP.md` in production at `c4df38e` says production is `41f3f3c`; it needs bringing up to date.
18. Sysmon configuration for the owner, and Sys network telemetry.
19. A `heavy.sh` lock named in ChatGPT F: not found in the repository.

## (b) Branch reconciliation (as of compile time; remote `github`)

**Method.** `git merge-base --is-ancestor <branch> c4df38e`, `git cherry c4df38e <branch>` and tree diffs. Because the old numbered releases were squash-merged to `main` as pull requests (#1 to #21), every `implementation/*`, `docs/*`, `deploy/*`, `hardening/*` and `audit/*` branch shows as "not merged" by ancestry, and `git cherry` marks most of their commits as absent by patch. The tree diff is the reliable test: **none of them adds a file that is missing from `c4df38e`** (0 added files for each), except the two `planning/*` branches. So nothing on them is lost from production.

### Merged into `c4df38e` (0 commits ahead)

`claude/release-candidate` (`ebf991b`), `claude/release-candidate-2` (`c4df38e`), `claude/budget-and-security-events`, `claude/interface-responsive`, `claude/layout-consistency`, `claude/living-office`, `claude/sys-kuma-monitoring`, `claude/sys-windows-sources`. Local-only `claude/overnight-implementation` (`d4b4cc5`) is also an ancestor. **Recommendation: archive (delete after the RC3 tag).**

### Active branches ahead of `c4df38e` (all needed for RC3 or RC4)

| Branch | Tip | Ahead | Recommendation |
|---|---|---|---|
| `claude/workforce-audit` | `1b9f6ed` | 8 | Merge into RC3 first (RC3.1 to RC3.4) after Codex re-review |
| `claude/homelab-uptime-kuma` | `880a76d` | 2 | **Stranded risk:** the installer actually used in production (`95aab81`, `880a76d`) is not in `c4df38e`. Merge into RC3 first, before the other homelab branches, which are all built on it |
| `claude/interface` follow-ups | – | – | None pending; interface-responsive is merged |
| `claude/office-isometric` (and local `claude/character-art`, same commit) | `f72390c` | 18 | Merge for RC3.6; it already contains the animation pack move and the merged pack. `character-art` has no remote: push or fold into this branch |
| `claude/animation-pack-v0.2` | `de6bc2a` | 2 | Merge (the pack, stored unchanged); both office and companion branches already include it |
| `claude/tablet-kiosk` | `260a2da` | 3 | Merge into RC3.8 |
| `claude/n8n-demo-workflow` | `9d1630a` | 10 (includes the n8n installer, Jellyfin and Kuma commits) | Cherry-pick the 2 demo commits (`6ab4975`, `9d1630a`) into RC3 once the n8n installer is verified |
| `claude/homelab-n8n` (local `claude/homelab-services` at the same commit) | `54db065` | 8 | Merge after the second review passes; uncommitted fixes in `mc-n8n` must be committed first |
| `claude/homelab-jellyfin` | `f4a4837` | 5 | Merge with homelab files (paused service, files needed to resume) |
| `claude/homelab-adguard` | `0c37ec6` | 9 | Hold. Codex says hold (5 high); uncommitted fixes in `mc-adguard` |
| `claude/viewer-device-token` | `0e07668` | 5 | Merge into RC4 (not RC3 per ChatGPT C), after the three medium findings are fixed; `mc-viewer` has uncommitted files |
| `claude/desktop-companion` | `814de3c` | 8 | RC4; `mc-companion` has uncommitted changes |
| `claude/sys-security` (local only, at `c4df38e`) | `c4df38e` | 0 | Work starts here; push when it has commits |
| `claude/hq-transformation` | `199c5ba` | 35 | The ledger branch (docs only). Keep as the owner-facing ledger; do not merge into production code |

### Stranded or old branches (not in `c4df38e` by ancestry)

| Branch | Tip and date | Contents | Not in production? | Recommendation |
|---|---|---|---|---|
| `main` | `3225b02` 2026-11-29 | v1.4.2 final handover; its one commit beyond `c74183f` is a ledger edit to `planning/MASTER-BUILD-STATUS.md` | `c4df38e` descends from `c74183f`; only the ledger edit is missing, which is superseded | Archive. Keep as the 29 Nov baseline, and fast-forward `main` only when the owner approves a release |
| `docs/handover-ledger` | `d4df44e` | Ledger text for v1.4.2 (same as the main ledger commit) | Doc-only | Archive as superseded |
| `docs/final-ledger`, `docs/ledger-v1.4`, `docs/ledger-v1.4.1` | 2026-11-29 | Ledger text | Doc-only; same content in `c4df38e` | Archive as superseded |
| `deploy/final-handover` | `74ee810` | v1.4.2 deployment overlay | Squash-merged as PR #20 | Archive as superseded |
| `hardening/commissioning-readiness` | `f98f257` | v1.4.1 hardening | Squash-merged as PR #18 | Archive as superseded |
| `audit/deployment-readiness` | `3b62db4` | First audit | Squash-merged as PR #1 | Archive as superseded |
| `implementation/v0.2-platform` to `v1.4-commissioning` (16 branches) | 2026-11-28 and 29 | One branch per release | Squash-merged as PRs #3 to #17; 0 files added | Archive as superseded (keep the tags if any) |
| `planning/mission-control-platform` | `6505cda` 2026-11-28 | 53 files absent from `c4df38e`: planning docs 01 to 17, concept art, Ozo pose library and transparent PNGs | **Yes:** `c4df38e` has only the later `planning/*-V0.x.md` files and has no `planning/design/ozo` art | **Cherry-pick the planning documents and the Ozo pose and transparent art onto a branch for review** (the art is the Ozo identity source for the animation pack). Do not discard before this |
| `planning/ozo-local-inference-spec` | `babe965` | `planning/OZO-NEXT-RELEASE-SPEC.md` | Yes, one file, though Ozo v0.3 was implemented | Archive after a quick read; cherry-pick the spec if wanted for the record |

## (c) Top 15 next actions by priority

| # | Action | Unblocks |
|---|---|---|
| 1 | Merge `claude/homelab-uptime-kuma` (`880a76d`) into RC3 so production's Kuma installer exists in the repository | Every other homelab branch (all sit on it); reproducible recovery |
| 2 | Finish Codex re-review of `claude/workforce-audit` and fold RC3.1 to RC3.4 first | The RC3 order set by ChatGPT; objective intake and the workforce completion |
| 3 | Add the missing cancellation tests (worker disconnection, server restart, late completion events) | RC3 acceptance (ChatGPT C) |
| 4 | Create `claude/release-candidate-3` from `c4df38e` in the ChatGPT order and run Linux tests on the Lenovo | Owner maintenance step 6 |
| 5 | Run the browser checks on `260a2da` (kiosk) and re-capture the office after `ef94d59`, sequentially under the memory lock once memory is above 3 GB | RC3.6, RC3.8 verification |
| 6 | Write the 13-step maintenance session with exact commands, expected results and rollback (D1 to D13) | The single owner session; items 8 to 12 below |
| 7 | Fix and re-review AdGuard (capability issue, unprivileged DNS port, source-address check, start-up supervisor), commit the uncommitted work in `mc-adguard` | D11 one-device test |
| 8 | Commit and re-review the n8n installer fixes in `mc-n8n`; then import and run the synthetic workflow | D8, D9; Digital Growth Studio automations |
| 9 | Fix the three medium viewer-token findings, commit `mc-viewer`'s new files, finish the Codex review | RC4 companion live data |
| 10 | Complete the animation set for ChatGPT, Gemini, Grok, Qwen, Meta, Sys with the programmatic pipeline and add the Character Lab labels | Living office, companion, voices' speaking animations |
| 11 | Build the Sys incident, rules and briefing core on `claude/sys-security` and commit it | Sys alerts, Ozo relay, the final acceptance row |
| 12 | Commit Umami, SearXNG and Stirling PDF installers (workstream 14) | Digital Growth Studio analytics; remaining homelab services |
| 13 | Turn the voice research (item 15) into a chosen engine, a licence check and a first local TTS/STT implementation | Character voices; companion speech |
| 14 | Cherry-pick the planning docs and Ozo art from `planning/mission-control-platform`; archive the superseded branches; update `docs/ROADMAP.md` and add `docs/TESTING.md` | Reconciled history; honest records |
| 15 | Build objective intake and automatic collaboration on top of the audit work (workstream 8 section 3) | "Submit an objective, agents collaborate" acceptance row |

## (d) Owner-only actions, consolidated

Nothing here is to be done through chat credentials. Household internet stays up for all of it.

1. **Encrypted backup passphrase and destination** (Backups page, `/storage`); Mission Control restore verification (D2).
2. **Back up the existing Tailscale policy** (D3), then add narrowly scoped rules for 3443 (Kuma), 8920 (Jellyfin) and 5443 (n8n, reserved, not yet configured) and AdGuard; never blanket tailnet access (D4); run the authorised and unauthorised checks (D5).
3. **Approve and run the RC3 deployment** (needs `sudo`; D6), after the lead supplies tested commands and rollback.
4. **n8n install, admin account** (`sudo`, SSH tunnel; D8).
5. **Jellyfin media into `~/media`**, resume the service, tailnet rule for 8920, tablet playback, hardware transcoding choice (D10).
6. **AdGuard one-device test**: install, wizard through the SSH tunnel, test device, original DNS restoration check; authorise a genuine host reboot for recovery; separately approve any household DNS, DHCP or firewall change (D11).
7. **Sysmon**: approve and install (needs approval; not yet requested).
8. **Physical checks**: Samsung tablet (22 rows in `TA`, plus install to the home screen) and iPhone (D12).
9. **Look at Sys and the Ozo and Claude animation**; keep Sys or ask for changes.
10. **RC4 companion enrolment** once its independent review passes (D13).
11. **Tokens for live business integrations** (GitHub read-only and others) when wanted.
12. **Production stop test, restart persistence test and memory permission check**: approve a short window for them.
13. **Remove the Kuma rehearsal volume** when convenient.
14. **Approve any new spending or public exposure** (none requested).
15. **Hardware or NAS purchase decisions**: none requested; no purchase is assumed.
