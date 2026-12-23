# Ozo Universe (experimental)

An experimental route, `/universe`, that draws Mission Control as a small universe: Ozo's command station at the centre,
the agents as worlds around it, then infrastructure systems, business worlds and projects. It is read only. It never
starts, approves, sends or changes anything. It is not in the sidebar; the sidebar stays when you visit it.

## Entry points

- `/universe` is the page, inside the normal shell.
- `/universe?mode=tablet` is Universe mode for the tablet: full screen, larger panel. Another branch can link to
  `UNIVERSE_TABLET_PATH` from `src/lib/mission/universe/entry.ts`. The tablet page itself was not touched.
- `?renderer=2d|3d|real` forces a view, `?focus=agent:claude` opens on a world, `?stats=1` shows frame timings.
- `?fixture=1` shows a labelled demonstration set, on the dev server only (`import.meta.env.DEV`); builds ignore it. The
  screen says "FIXTURE DATA" in three places. It is never the default.

## Where the data comes from (nothing new is stored)

The browser reads four existing, read only routes and hands the answers to a pure builder (`src/lib/mission/universe/model.ts`):

| Fact | Route | Notes |
| --- | --- | --- |
| Services and their five states | `/api/v1/integrations/overview` | state decided by the existing status model, never by the scene |
| Agents, tasks, approvals, reviews, workers | `/api/v1/office/state` | the office's own state machine (`officeState`) decides each character's presence |
| Which project a task was given | same route, new `taskProjects` field | one small addition to `officeSnapshot` in `router.ts`: the existing `projectsOfOpenTasks()` map |
| Projects | `/api/v1/workspace/projects` | operator only; if the Projects module is off the route is 404 and the page says so |
| Business workspaces | `/api/v1/business/state` | operator only; only names and counts are used |

## Honesty rules (all unit tested)

- A node with a backend record shows that record's state. A system the host knows nothing about (Jellyfin, Private
  cloud, Network and VPN, Knowledge) is drawn as a faint wire outline, labelled "planned", state Not configured.
- A link is solid only when a record supports it: a registered worker or collector that reports, a worker lease on a
  running task, a running task with a project, a recorded review between two agents. Everything else is dashed and says
  why ("Planned: not yet verified"). On a simulation host or fixture set no hub link is solid.
- Fixture and simulated facts can never read better than Configured but unverified.
- Characters sit at home. A character travels only when its own running task names a project, or a worker lease places it
  on a machine, or a recorded review sends the reviewer to the author. When the record ends it walks home. Idle characters
  are dimmed and labelled "decoration, not work".
- Business worlds and projects appear for the operator only; a business shows counts, never its data. A viewer session
  sees Ozo alone, plus a note.
- Codex is ChatGPT's own moon and exists only when the host records a Codex channel, worker or task.
- Energy shows its readings from Home Assistant, or "Not configured".

## Choosing 3D or the simple map

The Universe page opens on **Realistic** on every device that can draw it: desktop, tablet and phone (`chooseUniverseView`,
pure, tested; owner's request, 2026-12-23). Quality adjusts to the device: Low on weak devices and with data saving, Static
(no movement) under reduced motion. Without WebGL, or if the scene fails, it shows the simple map. A view the person has
picked in the View box, or a `?renderer=` link, still wins.

The older shared rule, `chooseRenderer`, is still used by the energy twin. It picks the 2D SVG orbit map when WebGL is missing or fails to start, when reduced motion or
data saving is on, on devices reporting 2 GB or less memory or 2 or fewer cores, and on small touch screens. The person's
own choice (View: Automatic, 3D, Simple map) wins whenever WebGL exists.

## The 3D scene

`src/components/mission/universe/universe-scene.ts`, plain three.js (no react-three-fiber or drei: not needed). Displaced
icosphere planets with height-tinted vertex colours, instanced landmark buildings per world style, fresnel atmosphere
shells, rings, orbiting moons, Ozo's station and Sys's radar station, a soft key and rim light, a starfield and additive
nebula sprites. No real-time shadows, pixel ratio capped at 1.5, `powerPreference: low-power`. The loop runs at 30 fps,
drops to 8 fps after 90 s without interaction, stops when the tab is hidden or the view scrolls away, and under reduced
motion draws only when something changes. Characters are billboards of the existing portraits in
`public/characters/v0.1`.

Art direction (palettes per world) lives in `src/lib/mission/universe/art.ts` and is mirrored for Blender in
`art/universe/blender/art_direction.py`; a test keeps the colours in step.

## Dependencies added

- `three` 0.187.0, MIT. The renderer. Loaded only on `/universe` (lazy chunk).
- `@types/three` 0.187.0, MIT, dev dependency. Types. Its own dependencies are MIT or Apache-2.0
  (`@dimforge/rapier3d-compat` Apache-2.0, `@tweenjs/tween.js`, `fflate`, `meshoptimizer`, `@types/stats.js`, `@types/webxr`: MIT).

This repository has no `licences` script, so none was run; the licences above were read from `package-lock.json`.

## Not done

- No physical tablet test. No test on a real low-power device; the weak-device rule is covered by unit tests only.
- The glTF assets from Blender are built but not used by the scene (see UNIVERSE-ASSETS.md).
- Projects were not visible on the simulation host because the Projects module answers 404 there.

## Measured (2026-12-11, this machine)

Microsoft Edge (Playwright channel `msedge`, headless, hardware WebGL on the RTX 5080), Vite dev server on a disposable
data directory with `MC_PREVIEW_SESSION=1` and `MC_PLATFORM_SIMULATION=1` (so the data is a simulation host, not real).
Dev build, so numbers are pessimistic. Raw numbers: `universe-evidence/report.json` in the session scratchpad.

| Viewport | Draw calls | Triangles | Render CPU per frame (avg) | Frame rate (capped) | JS heap |
| --- | --- | --- | --- | --- | --- |
| 1440x900 | 166 | 33,966 | 1.6 ms | about 27 fps | 48 MB |
| 1340x800 | 166 | 33,966 | 2.0 ms | about 27 fps | 51 MB |
| 390x844 | 141 | 27,870 | 1.8 ms | about 27 fps | 48 MB |

Zoomed onto one world the view draws about 29 calls and 5,000 triangles. GPU, from nvidia-smi: with the machine quiet, the
page held about 2 to 4 percent against a baseline of 1 to 3 percent (fixture run). Other runs overlapped heavy GPU use by
another program (60 to 96 percent, up to 14 GB, before the page opened), so those GPU figures cannot be attributed to the
Universe and are not claimed. The capture was run despite that, which the brief said to avoid when the GPU is busy; it is
light, but it should have waited.

Screenshots in the scratchpad `universe-evidence\`: `*-3d-whole.png` (whole system), `*-3d-claude.png` (zoomed onto Claude
with its panel), `*-2d-*.png` (the simple map), `*-fixture-*.png` (labelled fixture set, where Claude is shown travelling to a
project). Headless Chromium returned stale frames for WebGL canvases, so the 3D screenshots are taken from a frame the page
renders and reads in the same task (`?stats=1` exposes that hook); the page text around it is a normal screenshot.

## Creative pass 2

- Worlds are Blender models (`public/universe/*.glb`) swapped in over the procedural stand-ins; see `UNIVERSE-ASSETS.md`.
  Worlds draw 1.45 times their layout radius so they read as places at system zoom.
- Labels avoid each other: highest priority first (selection, hover, agents, then systems, businesses, services, projects,
  moons); a colliding label tries its first word, then waits until there is room (closer zoom or hover).
- The detail panel shows each sentence once (`src/lib/mission/universe/text.ts`), with the activity plan first, then the
  reason and summary, then readings, lists and connections.
- Default camera is a gentle tilt from the front left; a soft additive halo sprite per world stands in for bloom; ACES tone
  mapping at 0.85 exposure.
- Measured (Edge headless, dev build, simulation host, 27 fps cap): 143 draw calls and about 54.5k triangles at system zoom
  at 1440 x 900 (a little over the 50k target), 110 calls and 43k at 390 x 844; zoomed onto one world 47 calls and 27k.
  Evidence: `universe-evidence/v2/` in the session scratchpad.

## Pass 2 measurements (Edge headless, dev build, simulation host, quiet GPU)

| Viewport | Draw calls | Triangles | Render CPU per frame | Frame rate | JS heap |
| --- | --- | --- | --- | --- | --- |
| 1440x900 | 143 | 54,504 | 1.8 ms | about 27 | 61 MB |
| 1340x800 | 143 | 54,504 | 1.8 ms | about 26 | 59 MB |
| 390x844 | 134 | 50,418 | 1.4 ms | about 26 | 57 MB |

GPU use during capture was 1 to 2 percent (nvidia-smi). The triangle count is slightly over the 50k target at system zoom.
Screenshots: `universe-evidence\v2\` (before: `v2\before\`). The world-select key art is
`art/universe/renders/key-art-world-select.webp`. `public/universe/*.glb` (5.9 MB) is committed; regenerate it with the
commands in `docs/UNIVERSE-ASSETS.md` and copy the GLBs from `art/universe/export/`.

## Review fixes (pass 3)

**Provenance.** The graph carries `provenance`: `real` only when the services overview was read and says the host is not a
simulation; `simulated`, `fixture`, or `unknown` (no overview to say). Anything other than `real` clamps every state to
unverified at best, and the page says so. Activity from a simulation or fixture (running tasks, worker leases, reviews) is
drawn as `demo` links, labelled "Demonstration", never counted as real links and never given a travelling bead. Character
journeys on such hosts carry `demo: true` and a "Demonstration (not real work)" reason. A missing overview never promotes
office activity to real; once the overview returns, the same data becomes real again (tested).

**Link states.** Operational is solid green (a real source, working). Connected is solid blue (real, reachable, not shown
working). Degraded is interrupted amber-red and its text says it is failing, never "ready". Unverified is dashed. Planned
is faint dotted. Only operational, connected, task and handoff count as real links. Codex's state does not come from an online
worker alone: only a channel recorded as ready makes it connected; a worker alone is unverified.

**Authorisation.** `taskProjects` (task id to project reference) is added only on `GET /api/v1/office/state`, the operator
route. The shared office snapshot, which the companion feed is built from, no longer carries it. The only two callers of the
snapshot are that route and `/api/v1/office/companion`. Tested for: operator (yes), ordinary viewer, viewer-device token, a
companion-style credential and no credentials (all 404), and the companion feed (no map). `MC_TABLET_VIEWERS` does not exist
in this tree, so there is nothing to test for it; the tablet page is the operator's own session.

**Project identity.** A task's project reference is matched by stable project id first, then by an exact name only when exactly
one project has it. More than one match keeps the character at home with "Destination not verified". No normalised or fuzzy
matching.

**Render lifecycle.** `dispose()` sets a permanent flag; late model loads and wake-ups check it. A removed world frees its own
geometry, materials and small textures; cached model templates and shared glow textures are freed once, at dispose. The page
drops its camera, snapshot and stats hooks on unmount. A lost WebGL context switches to the simple map. Checked with a
headless Edge script (repeated 3D and 2D switching, switching away mid-load, a sustained run); see TESTING.

**Dependencies added with `three`** (all from `package-lock.json`): `three` and `@types/three` 0.187.0 (MIT), plus transitive
`@dimforge/rapier3d-compat` 0.12.0 (Apache-2.0), `@tweenjs/tween.js` 23.1.3, `@types/stats.js`, `@types/webxr`, `fflate`,
`meshoptimizer` (all MIT). The lock diff is saved with the review evidence.

### Pass 3 measurements and lifecycle run (headless Edge, dev build, simulation host)

At system zoom, 1440x900 and 1340x800: 111 to 112 draw calls, 24,948 triangles (the far worlds now use the LOD2 models), about
28 fps, render CPU about 1.4 ms per frame, JS heap 53 to 75 MB. At 390x844: 112 calls, 24,948 triangles. The frame rates are
headless and capped at 30; they are not a measure of a real desktop session. GPU use during capture was 1 to 4 percent.

Lifecycle run (`ulife.mjs`, not part of the suite): 8 switches between 3D and the simple map, 6 page loads switched away while
the models were still loading, then a 105 s sustained run with the 10 s polling on. WebGL geometries stayed at 106 and
textures at 25 after every remount; JS heap rose and fell between about 49 and 110 MB (garbage collection) with no upward
trend over the sustained run; there were no page errors. This does not cover a real context loss, which is handled by
switching to the simple map but was not provoked here.

## Ships, Space Traffic Control, close-ups and search (W-SHIPS)

**Ships.** One per agent (nine with Codex), docked at its home world; the Codex tender exists only with the Codex moon. A ship
is "in transit" only while `planTravel` says its agent travels and a record backs it (`planShips`, `src/lib/mission/universe/ships.ts`):
a running task naming a project, a worker lease, or a recorded review. Being connected, available, idle, waiting or queued
never moves a ship. A Codex task is carried by the Codex tender and ChatGPT's own ship stays docked. There is no progress or
percentage anywhere; where a ship is drawn between worlds means nothing. Unavailable agents (not connected or disconnected) dock,
dimmed. On a simulation, fixture or unknown host the same journeys are marked `demo` ("Demonstration, not real work").
Level of detail (`shipLevel`): detailed model near, light model middle, a flat icon far away; low-resource mode (data saving,
2 GB or less, 2 or fewer cores) shows icons only and never fetches the ship models. Reduced motion places ships docked or at
their destination with no tween. The 2D map draws a small ship glyph in the same places.

**Beacons.** An amber beacon marks a world with a real pending approval, on the agent's world and on the project its task names
(`planBeacons`). On a non-real host the beacon is dim and labelled "demonstration". Beacons never come from availability.

**Space Traffic Control.** `/universe?view=traffic`, or the "Traffic control" button (it replaces the map, so it needs no WebGL).
Lists active journeys (agent, from, to, the reason record such as task or review id, since when, "in transit"), agent
availability, pending approvals, and recorded reviews and handoffs. Empty state: "No recorded journeys". Times are relative
("started 2 minutes ago"); there is no arrival time and no percentage. `buildTraffic` is in `traffic.ts`.

**Planet close-up.** Choose a world, then "Enter <world>". The camera moves in, other worlds, links and ships are hidden, and the
world's facilities (the Blender landmark concepts, scenery only) are labelled. The panel holds only real records: an agent's
tasks and finished runs ("outputs") from `/api/v1/office/state`, a system's services and states from the integrations overview,
Energy's readings or "Not configured". "Back to system" (or Escape) returns focus to the Enter button. A planned world has nothing
to enter.

**Search.** The box searches agents, projects, services, businesses and systems, picks the first hit on Enter, flies the 3D camera
(or centres the 2D map) and opens the panel. It searches the graph, so a viewer or unauthenticated session can find only Ozo.

**Access.** Everything above is built from the role-filtered graph and checks `viewer.role === "operator"` itself, so handing the
builders the full operator facts with a viewer or unauthenticated role still yields only Ozo and an empty traffic board
(tested for both roles, including search, close-up, beacons and journeys). The task-to-project map is still sent only by the
operator route. While adding this, the model was found to attach Ozo's "Demonstration records" list from the overview even to a
non-operator; it now requires the operator.

**Availability rules (exact).** An agent whose channel is disconnected or not connected docks, and is dimmed (its far icon and 2D glyph
are drawn faint; the Traffic Control list says "Unavailable" with the reason). This holds when it has no running task. A recorded running
task is itself evidence the agent is live (the office state machine makes presence "live" while a task runs), so an agent with a running
task and a project, lease or review still journeys even if its channel looks down. Two intentional exceptions: Ozo is always available
(it is the host's own assistant and has no channel to lose), and the Codex tender follows its moon, so it is unavailable only while the
Codex moon is Not configured. All three are tested in `ships.test.ts`.

**Close-up wording** follows provenance. A real host reads "Records shown below come from the selected data source." Any other host adds
"Demonstration and unverified records aren't real work." `buildCloseup` also refuses every non-operator role itself (it returns only Ozo's
empty close-up), so access does not depend on the graph it is handed.

**Last gate.** The page builds everything it shows (worlds list, search, detail panel, close-up, traffic) from `visibleGraph(graph, role)`
(`access.ts`). For any role but the operator it reduces even a full operator graph to Ozo alone with no rows, lists, links, connections,
statuses or project registry, so no panel can fall back to private data. Tested for viewer and none, for every node kind. This is a
model-level test; there is no browser test of a viewer session over an operator graph because the page never receives one.

## Realistic (beta): the whole universe (2026-12-18)

The realistic view used to show one planet at a time. It now opens on the whole universe: every world in the graph as a
planet with its name, and every link between them, in one shot. Select a planet, its name or a world in the **World** box
and the camera flies in to that world's close-up (globe, station, courier, **Enter station**, all as before). **Back**,
**Wide view**, Home or Escape fly back out.

- **Layout.** `src/lib/mission/universe/real/system.ts` (pure, tested in `system.test.ts`) spreads out `layoutUniverse`, the
  layout the 3D view and the simple map share, so each world is a full planet, and pushes apart any two that would touch.
  `wholeShot` fits every world and the room for its name into the frustum for the canvas's aspect ratio.
- **Floating origin.** The detailed globe stays at the origin with radius 100, so the close-up, station, courier, shadow and
  atmosphere code is unchanged. Selecting a world moves the origin to it (`frameFor`, `reframe`); the camera moves with the
  frame, so nothing jumps, then the existing fly-to runs.
- **Level of detail.** Far away, every world is one instance of a single instanced sphere, shaded from the same terrain,
  weather and relief maps and the same per-world colours (`atlas.ts`) as the close-up. Within 1,400 units of the camera the
  detailed globe, clouds, atmosphere, ring and station replace that world's instance. Far-planet detail follows Quality
  (32, 24 or 20 segments).
- **Honesty.** A world's name, state colour and planned flag come from its node; links take their kind and style from the
  edge (`EDGE_LOOK`), so nothing is drawn more real than its record. Planned worlds are a faint wire outline, as in the 3D
  view. A viewer sees Ozo alone. Worlds without a design use a generic rocky globe on the shared maps.
- **Names.** Buttons over the canvas, so they can be tabbed to and read. Agents and the selection always show; any other name
  that would overlap one already placed tries below its planet, then waits for room (zoom in, or use the World box).
- **Motion.** Reduced motion and the Static profile snap instead of flying. WebGL failure falls back to the simple map as
  before.

Measured (Edge headless, dev build, fixture set of 24 worlds and 7 moons, `scripts/orbit/whole.mjs`):

| Shot | Quality | Draw calls | Triangles |
| --- | --- | --- | --- |
| Whole universe, 1440x900 and 1280x800 | High | 6 | 27,760 |
| Whole universe, 1280x800 | Static (reduced motion) | 6 | 11,560 |
| Close-up on Gemini | High | 20 | 100,144 |
| Close-up on Gemini | Static (reduced motion) | 20 | 41,288 |

The whole-universe shot is well inside the 50k-triangle target. The close-up keeps its existing detailed globe and adds the
neighbouring planets (about 30k triangles on High). Screenshots: `docs/evidence/universe-whole/`.

## Ask the AIs from the Universe (2026-12-18)

Select Ozo's planet, or Claude, Codex, Gemini or Grok, and the details panel shows an **Ask** button (operator only; no other world has it). It opens the same Ask box as the Ozo page: the Universe imports `useAsks`, `AskForm` and `AskAnswer` from `src/components/mission/ozo-ask.tsx`, so it talks to the existing `/api/v1/ozo-ask` routes with the same session and CSRF checks. There is no new route, permission or fetch.

While an Ask runs, the Universe shows it from the Ask records only (`askTraffic` in `src/lib/mission/universe/ask.ts`):

| Ask item | What you see |
|---|---|
| `claimed` (the AI picked it up) | a gold ship flies from Ozo to that AI and waits there; its name says "answering" |
| `done` | that ship flies home (for 20 seconds after the Ask finishes, then it is gone) |
| `queued` or `waiting` | no ship; the name says "waiting" |
| `failed` (for example Grok out of credits) | no ship ever; the name says "unavailable", with the reason in the panel |

Codex flies to its moon, or to ChatGPT's planet when that moon isn't drawn. A viewer sees no Ask. Reduced motion puts ships straight at their stop. The 2D map shows the same: a dashed route and a ship to an AI that is answering, a ship by Ozo once it has answered, and a grey cross on one that is unavailable.

The finished answer appears in the panel with each AI's reply underneath and "Open on the Ozo page".

Checks: `src/lib/mission/universe/ask.test.ts` (the button rule, reuse of the one Ask client, ships only for claimed items of a running Ask) and `scripts/orbit/ask.mjs` (browser, 1440×900 and 1280×800, Realistic and 2D, with scripted Ask records so no AI is asked). Screenshots: `docs/evidence/universe-ask/`.
## Ambient life (2026-12-18)

Every view now moves gently on its own, all day, like a living universe. The rules are pure and tested in
`src/lib/mission/universe/ambient.ts` (`ambient.test.ts`).

- **Worlds.** Each planet turns on its axis (one turn in 4 to 7 minutes) and drifts round a small, slow orbit about its resting
  place (10 to 15 minutes, a fifth of the clearance between worlds, so worlds never touch). Moons swing to and fro along their
  orbit; a moon's swing shrinks, down to none, where a neighbour is close. Ozo stays at the centre. Links follow their ends.
- **Ships.** Each AI's ship idles round its home world: docked, undocking, a patrol, now and then a drift to one of its three
  nearest worlds and back, then docking. Only a ship its records leave docked, available and with no record idles (`mayIdle`).
  A ship on a real journey keeps its record-driven visuals; an unavailable ship stays docked and dimmed.
- **Shuttles.** Small pale shuttles travel along drawn links (never planned ones), pause, and come back. No trail, no glow.
- **Sky.** Stars and nebula turn about once an hour; in the realistic close-up the station turns slowly.
- **Honesty.** Ambient poses always carry `working: false` and an idle label; the module reads no task, lease, review or
  approval. The realistic view says "Ambient: drifting ships and shuttles are idle, not work". Real work keeps its distinct
  courier, trail, glow and "working" label, driven only by records.
- **Still means still.** Reduced motion or the Static quality: the clock never moves, worlds sit at rest, ships dock, no shuttles.
  The 2D map's CSS and SVG animation is switched off by `prefers-reduced-motion`.
- **Cost.** Realistic view: ambient-only frames run at 24 fps, 10 after 90 s without input, never above the Quality cap, and are
  left out of adaptive resolution. Nothing draws while the tab is hidden or the view is off screen, and the clock resumes
  where it stopped. Ships are one instanced draw (64 triangles each), shuttles another (24 each); the stylised 3D view adds one
  instanced shuttle draw (12 triangles each). The 2D map has no JavaScript frame loop.

Measured (Edge headless, dev build, fixture set, `scripts/orbit/alive.mjs`): whole universe at 1440x900 and 1280x800, 8 draw
calls and 28,768 triangles (was 6 and 27,760); about 24 frames a second with no input; no frames while hidden, resuming when
shown; reduced motion drew no frames and the canvas did not change. Screenshots: `docs/evidence/universe-alive/`
(`*-later.png` is the same view about 4 seconds on). The existing `scripts/orbit/whole.mjs` check still passes.

## Roaming, Sims-style (2026-12-20)

The ambient life above was too slow to notice: worlds took 10 to 15 minutes to drift round, and only an AI its records
called available ever left its dock, so on a quiet day nothing seemed to move. In the Realistic view every AI now roams:

- **Who roams.** Every AI whose records leave its ship docked with no journey (`mayRoam`), running or not. An AI that is not
  running roams too, a little dimmer, and its card still says "Not connected". A ship on a real journey keeps its
  record-driven visuals and never roams.
- **How.** `roamShip` in `src/lib/mission/universe/ambient.ts`: 30-second errands. Each errand is a 9-second trip (a gentle
  arc) to the next stop on the AI's own shuffled tour of its five nearest worlds, then circling that world; about one errand
  in four goes home to rest or potter. Every AI is under way within a few seconds of opening the view. Deterministic in time,
  constant cost per frame, and no jumps across errands or hours (tested).
- **Visible.** Ships are at least 16 CSS pixels long, measured against the view's real height, and lit from every side.
- **Cards.** Where the records say an AI is plain "Idle", its card shows what it is up to: "Idle · visiting Jellyfin",
  "Idle · on the way to Ozo", "Idle · resting at home", "Idle · pottering round home", "Idle · heading home". Every line
  starts with "Idle", no roaming card is ever "working", and real records ("Working on…", "Answering an Ask", "Waiting for
  approval") always win over the idle line.
- **Still means still.** Reduced motion and the Static quality: ships stay docked and cards say plain "Idle".

Checks: `ambient.test.ts` (roaming: idle-only labels, never working, moves within the first minute, visits several worlds,
no jumps across errands and hours, deterministic, no repeat visits) and `scripts/orbit/sims.mjs` (1440×900, 1280×800 and
reduced motion: AIs' cards show changing "Idle · …" lines, the picture changes, nothing roaming is working; reduced motion
shows neither). Screenshots: `docs/evidence/universe-sims/` (`-a`, then `-b` once the activity has changed, 12 to 40 seconds later).

## Aboard their own ships (2026-12-21)

Each character now rides its own ship, the Blender models the classic 3D view flies (`public/universe/ship_<id>.glb`):

- **Aboard:** standing on deck (`stand_SE`/`stand_SW`, facing the way it flies on screen) while setting off, travelling
  and heading home; celebrating on deck with the ship parked while visiting; idling on deck at the dock at home. Pottering
  round home it hops off and walks, and the ship waits at its dock facing out. Rules: `crewClip` and `aboard` in
  `character.ts`, tested.
- **Codex** has a ship but no character art, so it flies its ship empty; no AI is a plain pod any more unless its ship
  fails to load.
- **One draw:** `real/ship-fleet.ts` merges every ship (LOD0 in Cinematic, LOD1 otherwise) into one geometry at load;
  each vertex knows its ship and the shader moves it by that ship's matrix. Hull paint and engine glow come from the
  models; an AI that is not running is dimmer. A ship is 1.5 times its character's height.
- **Cost:** one more draw call than before. Close-up: `docs/evidence/universe-characters/ships.png`.

## The AIs' own characters (2026-12-21)

The roaming AIs are now drawn with their own art, the same animation packs as the office and the desktop companion (v0.2
for Ozo and Claude, v0.3 for ChatGPT, Gemini, Grok, Qwen, Meta and Sys), in place of the pod people below:

- **Clips:** `walk_SE`/`walk_SW` while travelling or pottering (facing the way they move on screen), `celebrate` (or the
  idle) while visiting, `idle_front` or `stand_SE` at home. Never a working clip (typing, sitting). Rules: `crewClip`,
  `crewFrame` and `CREW_CLIP_NAMES` in `character.ts`, tested.
- **One draw:** `real/crew-sheet.ts` copies just those frames into one shared texture at load; every character is a
  camera-facing card in a single instanced draw. An AI with no animation art (Codex) keeps a plain pod.
- **Easier to see:** at least 48 CSS pixels tall; errands are 20 s with 13 s of flying (was 30 s and 9 s), visits circle
  further out (2.4 world radii) so a visitor sits beside a card, and trips arc higher.
- **Still means still:** reduced motion and Static show the first resting frame at home, with no bob.
- **Cost:** whole view 9 draw calls and 29,000 triangles (budget 12 and 50,000). Close-up: `docs/evidence/universe-characters/real-art.png`.

## Animated characters (2026-12-20)

The roaming AIs are now little characters instead of arrow-shaped ships: a rounded pod in the AI's own colour with a head and a
dark visor, two arms and a pale-blue thruster. Their animation comes from `characterPose` in
`src/lib/mission/universe/character.ts` (pure, tested in `character.test.ts`):

- **Travelling, setting off, heading home:** leaning into the trip, arms swept back, thruster lit and flickering, banking into turns.
- **Visiting:** a gentle bob, and a wave with one arm every few seconds.
- **Pottering:** an easy float with loose arms and a small flame.
- **Resting:** a slow bob, arms down, thruster off.
- **Honesty:** a pose is never working, and the thruster is pale blue, never the gold of real work or an Ask.
- **Still means still:** reduced motion and the Static quality give the resting pose, the same every frame.

Drawing (`src/components/mission/universe/real/ambient-traffic.ts`): three instanced draws for all the characters (pod with head,
arms, flames) plus the shuttles. The whole-universe shot measured 11 draw calls and 37,552 triangles (budget 12 and 50,000;
`alive.mjs`). Characters are at least 22 CSS pixels tall. Close-ups with the cards hidden: `docs/evidence/universe-characters/`.

## Everything at once (2026-12-20)

The Realistic view now opens in **Everything** mode, and stays there:

- **Every world shows all at once**, each with a compact live card: its name, a state dot and word (Operational, Connected, Unverified, Degraded, Not connected, Planned) and, for the AIs and Ozo, what the records say it is doing now ("Idle", "Answering an Ask", "Working on <task>", "Waiting for approval", "Unavailable for Ask"). The text comes from `worldCards` (`src/lib/mission/universe/cards.ts`), from the same records as before: the integration state, the travel plans, the approval badges and the Ask records. Anything from demonstration, fixture or simulated data says "Demo:", and only a real record makes a card "working" (gold edge and glow). Idle and ambient motion never do.
- **Readable:** each card tries spots around its planet, then rings further out, and keeps clear of the view's buttons and caption. A card that has to move away gets a leader line back to its planet, and far worlds, moons and services get smaller cards. The browser check holds every pair of cards under 25% overlap: the worst was 0% at 1440×900 and 17% at 1280×800.
- **A tap shows details without moving the camera.** The panel shows that world, and **Fly in** (or the World box, or the station button) is the only thing that flies. Wide view, Home, Escape, Back and Clear selection come back out.
- **Show all** lists every world's details (moons included) in one scrollable list.
- **The Ask box is always in the panel** for the operator. It asks every AI at once, as before, through the same `/api/v1/ozo-ask` routes. Choosing which AIs would need the API to accept a list of tools, which it doesn't today, so that is not done.

The cards are page elements, not WebGL, so the draw-call and triangle budgets are unchanged (whole view 28,768 triangles at High).

Checks: `src/lib/mission/universe/cards.test.ts`, `scripts/orbit/everything.mjs` (1440×900, 1280×800 and reduced motion), plus the updated `whole.mjs` and `ask.mjs`. Screenshots: `docs/evidence/universe-everything/`.
