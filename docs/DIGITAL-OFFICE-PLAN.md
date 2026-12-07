# Digital Office and Character Lab: architecture plan

Status: plan, written 6 December 2026 before implementation. Nothing in this document is deployed.

## 1. What already exists

| Area | What is there | Where |
| --- | --- | --- |
| Ozo's screen | Panel with a single still (`ozo-reference.png`), activity captions (idle, thinking, responding, completed, cancelled, error, offline), the workspace and recommendations | `src/components/mission/ozo.tsx`, `ozo.css`, `ozo-workspace.tsx` |
| Agent records | Agents, tasks (queued, blocked, awaiting approval, running, succeeded, failed, cancelled, timed out), runs with tokens and API cost, approvals, events, budgets, gates, global stop | `agents/state`, `agents-store.ts` |
| Workforce | Display name, avatar colour, schedules, conversations, memory | `agents-workforce-store.ts` |
| Desktop worker | Online state, RAM and graphics memory, executors, current leases | `workers` routes |
| Collaboration | Review chains: author → reviewer from another provider → revision → accepted or the owner decides (v1.7) | `agents/reviews` |
| Capabilities | Evidence-only registry per vendor and capability (v1.7) | `agents/capabilities` |
| Design language | Dark theme, Tailwind tokens (`bg`, `border`, `muted`, `ok`, `warn`, `bad`), `Panel`, compact mode, mobile bottom navigation, tablet page | `bits.tsx`, `shell.tsx` |
| Static files | `public/` is served at the site root by the production server (`.output`). No precache of images | `deploy/Dockerfile` |

There is no event stream (no server-sent events). The office will poll a single read-only endpoint while it is visible.

## 2. The character pack (v0.1.0), checked

- README and `manifest.json` read in full. The pack's own runtime makes no network calls.
- 7 stills, each 256 × 256 RGBA with a ground anchor at (128, 244).
- Idle strips: Ozo and Grok have 9-frame generated loops. Claude, ChatGPT, Gemini, Qwen and Meta have 12-frame procedural breathing. Every strip width equals frames × 256, and every frame has a duration. 0 problems.
- Optional alternate idle tests for Claude, ChatGPT and Gemini. The README says these drift from the approved art, so they stay off by default.
- Single key poses for Ozo (9) and Claude (9). These are illustrations, not animations.
- 22 states, all with procedural CSS fallbacks. None is a finished frame animation. The README says so, and the lab will say so too.
- Grok is a proposed pilot design, not an approved final.
- Sizes: stills 0.45 MB, previews 6.4 MB, motion tests 8.5 MB, references 22 MB.

## 3. What is missing

1. **Dedicated frame animations** beyond idle: walk, work, expressions and hand-offs. Procedural motion stands in, labelled as such.
2. **A live channel for most characters.** Today only Qwen (local) and Ozo can be live. Claude and ChatGPT go live through the desktop worker once Claude Code or Codex is installed and enrolled. Gemini and Meta are blocked until a cost-verified API is set up. Grok has no integration (it is consulted by hand in the browser). Characters with no live channel are shown as **Not connected**, never as idle-and-available.
3. **Event push.** Polling every 5 s while visible is enough at this scale. A stream can replace it later without touching the scene.

## 4. Proposed components

All plain TypeScript and React with CSS. No game engine, canvas library or new dependency.

| Component | Responsibility |
| --- | --- |
| `public/characters/v0.1/` | Served runtime assets: stills, idle strips and WebP previews, poses and the manifest. Reference sheets (22 MB) are not served. The untouched pack is kept outside the repository. |
| `src/lib/mission/characters/manifest.ts` | Typed manifest, validated with zod on load. **Replacing a sprite sheet is a manifest edit**: any state may gain `{ sheet, frames, durationMs, loop }` and the renderer uses it instead of the fallback. |
| `src/lib/mission/characters/state-machine.ts` | Pure function from an authoritative snapshot to each character's state, reason, source (`live`, `disconnected` or `simulated`) and task id. One-shot states (celebrate, frustrated) are keyed by run id, so polling never replays them. Unit tested. |
| `src/lib/mission/characters/binding.ts` | Which character a task belongs to, from its route's provider family: Claude for Claude Code and the Anthropic API, ChatGPT for Codex and the OpenAI API, Gemini for Gemini, Qwen for local Qwen, Meta for Meta and Llama, Ozo for Ozo. Grok has no channel. New agents or characters are added by extending this table. |
| `src/components/mission/characters/sprite.tsx` | One sprite. It plays a frame strip by stepping background position from one shared clock. One `requestAnimationFrame` loop drives all sprites, and it pauses when the tab is hidden or the sprite is off screen. Falls back to WebP preview, then still. Respects reduced motion. |
| `src/components/mission/characters/motion.css` | The pack's procedural motions, scoped and renamed so they cannot clash with existing styles. |
| `/office` route | The miniature office. A CSS and SVG room with floor tiles and walls, and 7 workstations whose monitor glow follows state. Also: a collaboration table for review chains, an approvals desk, a sleeping corner for disconnected characters, and a server rack showing the shared GPU lease. Characters walk between real positions only when a real event moves them, for example a review starting. Walking speed varies per character. Depth order follows the floor position. |
| Character profile drawer | Opens on click or tap. Shows current activity, task history, capabilities from the registry, model availability, resources (desktop worker or Lenovo) and spend (tokens and API cost from runs). It shows no prompts or outputs, so sensitive data never appears in the character UI. |
| `/lab` route | Character laboratory. Every character, all 22 states, size from 48 to 256 px, facing, speed, idle source (default, alternate, still), optional key poses, and a walk test lane. A banner that cannot be hidden reads "Simulated preview: not agent activity". |
| `GET /api/v1/office/state` | Read-only, operator session. A compact composition of tasks, runs, approvals, reviews, workers and Ozo status, with ids, states, times, routes and costs only. |

**Extensibility.** Characters, bindings, workstations and states are all data. A future autonomous agent is a new binding entry plus a workstation slot. Delegation and supervision appear as hand-off events between workstations, driven by review chains today and task dependencies later.

## 5. Performance

- One animation clock for the whole page. No per-sprite timers. Paused on `visibilitychange` and by IntersectionObserver.
- Sprites are 64 to 128 px in the office. Images use `decoding="async"` and are loaded only for characters on screen.
- Office idle uses the WebP previews (0.3 to 0.7 MB each). Frame strips are fetched only in the lab or when a state has a dedicated sheet.
- Movement uses CSS `transform` transitions only (GPU-composited, no layout).
- Polling stops when the page is hidden, and backs off to 30 s after repeated failures.
- Budget: the office page adds under 4 MB of images on first visit, cached afterwards, and no JavaScript dependency.

## 6. Acceptance criteria

1. The lab shows all 7 characters in all 22 states, with size, facing and speed controls, and a permanent simulated-preview banner.
2. The office shows each character at a workstation. Live, Not connected and Idle are visibly different. Nothing moves or works without a server record behind it.
3. Running → working, awaiting approval → waiting at the approvals desk, failed → frustrated once, succeeded → celebrates once, review chain in progress → author and reviewer at the collaboration table, worker offline → its characters sleep.
4. Clicking or tapping a character opens its profile with activity, history, capabilities, model availability, resources and spend. Every figure comes from records. Missing values show as unknown.
5. Replacing one character's idle sheet, or adding a walk sheet, needs only a manifest edit and new files. A unit test proves the renderer picks it up.
6. Usable at 1440 × 900 desktop, 390 × 844 iPhone and 1920 × 1200 Samsung tablet (landscape), and with reduced motion.
7. Ozo's existing screen and artwork are unchanged. All existing suites pass (same 4 known Windows-only failures). Typecheck and UI build are clean.
8. Not deployed until reviewed and the owner approves.

## 7. Phases, each with its own checks

1. **Assets, manifest, sprite and lab.** Checks: manifest and resolution unit tests, typecheck, UI build, lab opened in a browser at three viewport sizes.
2. **State machine, binding and the office state endpoint.** Checks: unit tests for every mapping, no fabricated activity, disconnected handling and no replay; a host test of the endpoint, including that no prompt or output is returned.
3. **Office scene, movement and profile drawer.** Checks: browser checks at three sizes and with reduced motion, a performance spot check (frame rate and image bytes).
4. **Review and regression.** Checks: full test suites, ledger and testing record, independent review (ChatGPT as architecture reviewer). Deploy only on the owner's go-ahead.

## 8. Risks and decisions

- The artwork contains vendor logos (Claude, OpenAI, Meta, X). That is acceptable on a private Tailnet app, but it must not appear on anything public.
- Grok is shown with a "Proposed design" tag and **Not connected** until it has an authorised channel.
- Five human idles are procedural breathing, not articulated. The lab labels each state's quality from the manifest.

## 9. Progress

| Phase | State | Evidence |
|---|---|---|
| 1. Assets, manifest, sprite, lab | Done (`173a6b5`) | 5 unit tests; browser check at three sizes. |
| 2. State machine and endpoint | Done (`e011b16`) | 7 state-machine tests; host test of `/api/v1/office/state` (no input or output, 404 without a session, 405 on writes, inference flag follows the lease). |
| 3. Office scene and profiles | Done (`e011b16`) | 3 layout tests; browser check at 800 × 600, 375 × 812 and 1280 × 800 with stand-in data from a local test worker. Reduced motion: unit test only. Frame rate not measured on a real tablet. |
| 4. Review and regression | In progress | ChatGPT architecture review taken (see the ledger). Windows suites as recorded. Linux suite and the owner's go-ahead still needed before deployment. |

## 10. Isometric prototype (7 December 2026, branch `claude/office-isometric`)

Approved by the architecture reviewer: isometric 2.5D in PixiJS (not three.js), keeping the simulation engine. Built as
an opt-in prototype; the DOM office stays the default and is unchanged unless `/office?renderer=iso` is asked for.

- Projection layer `src/lib/mission/characters/office-iso.ts` (floor grid to screen and back, furniture on the
  simulation's own blocked cells, depth order, headings). The simulation is not forked.
- Behaviour hooks `src/lib/mission/characters/office-behaviour.ts`: seated at the desk only while a real task runs,
  approvals walk from real pending approvals, Sys checks his screens when a reading's own timestamp changes.
- Renderer `src/components/mission/characters/office-iso.tsx`, loaded lazily. All furniture is placeholder art
  (`public/office/README.md`).
- Benchmark and screenshots: `docs/RENDERER-BENCHMARK.md`, section "Isometric prototype".
- Next: Ozo's directional sheets (`docs/CHARACTER-ASSET-GAPS.md`), then a direction key in the manifest.
