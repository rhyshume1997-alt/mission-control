# Universe: Realistic (beta) renderer

Status: experimental vertical slice. It runs beside the existing 3D and Simple map views and replaces nothing. Open it with `?renderer=real` or the "Realistic (beta)" option in the View menu. `?profile=cinematic|high|balanced|low|ambient|static` picks a quality; otherwise it is chosen for you.

## What is in the slice

Ozo's station, Claude's world, one project world, and Claude's engineering ship, all modelled in Blender and rendered live by three.js (nothing is pre-rendered video). Other worlds are not drawn here; the panel and the list still show them, and the page says so. Assets and numbers: `docs/UNIVERSE-ASSETS.md` (ASSET REGISTRY).

## Architecture

- `src/components/mission/universe/real/real-scene.ts`: the renderer (plain three.js 0.187). Same lifecycle as the existing scene: one class, `dispose()` releases geometries, materials, textures, render targets and composer passes, observers are removed.
- `real/shaders.ts`: GLSL for planets, clouds, atmosphere, nebula and engine exhaust.
- `universe-3d-real.tsx`: the host component. It is loaded lazily, so none of this is in the rest of Mission Control's bundle. The page remounts it (by key) when the quality changes.
- `src/lib/mission/universe/real/` holds the pure, unit-tested logic: `profiles.ts` (profile table and selection), `camera.ts` (transition planning and sampling), `ship-motion.ts` (kinematics), `slice.ts` (what to draw, journey rules, lighting factors).
- `fallback.ts` now returns mode `real` for the preference `real`; if WebGL is missing it falls back exactly as before.

### React Three Fiber and Drei: decision

Not adopted. The scene is one imperative render loop with custom shader materials, a selective-bloom pass chain, a frame cap and manual disposal, and the existing renderer already follows that pattern. R3F would add a reconciler and, with Drei, a large dependency tree that must pass the licence rules, for no capability this slice needs. I did not build an R3F prototype or measure one, so this is a judgement, not a measurement. Reconsider if the scene grows many declarative, React-driven parts.

## Honesty rules (kept from the standard views)

- It is built only from `visibleGraph` output. A person with no operator session sees the station and nothing else (checked in the browser, below).
- A ship moves only while a journey record backs it (`shipJourney`: in transit, available, has a record id and a kind, destination differs from home). Camera moves, planet spin, clouds, strobes and engine glow are decoration.
- No percentage, no ETA. Docked means "docked at the destination" only when the motion model has actually arrived. If the record goes away the ship flies home; it never finishes a journey nothing backs. Demonstration journeys are labelled "(demonstration)" and the page keeps its FIXTURE DATA banner.
- Reduced motion and the Static profile hold still. A recorded journey is parked mid-route (never shown as arrived); an idle ship sits at its home dock.
- A world's night lights dim for degraded or missing real state (`facilityGlow`).
- Skip (button) and Escape snap a camera move to its end. The Time Machine and replay are untouched.

## Rendering

- Planet shader: day and night terminator, city lights (dimmed by facility state and cloud cover), normal-mapped terrain (tangent basis built from the sphere), a rotating cloud layer, a cheap cloud shadow (the cloud texture sampled again, shifted along the sun direction), a rim haze and a separate additive atmosphere shell with a sun-facing gradient.
- Lighting: one directional sun, a lens-glow sprite, a warm point light in the station with inverse-square falloff, a small procedural environment map for metal reflections, a planet-shadow approximation (the sun dims while the ship is behind a world).
- Colour: textures are sRGB or linear as appropriate, linear workflow, ACES tone mapping, sRGB output.
- Selective bloom (Cinematic and High only): non-emissive meshes are swapped to black for a bloom pass, then the bloom is added in a final composer that ends in the output pass.
- Procedural star field and a noise nebula (octaves set by profile).
- Camera: orbit controls; a click on a world or its label eases the camera in over at most 2.5 s; ship inspection; station fly-around. Keys: arrows orbit, plus and minus zoom, 1 station, 2 Claude, 3 project, S ship, F fly-around, Home overview, Escape skips.
- Streaming: the 1k texture set is shown first, then the 2k set loads after first paint (profiles with 2k only). Distance LOD for worlds, ship and station.

## Profiles

| Profile | Frame cap (floor) | Pixel ratio cap | Textures | Bloom | Shadows | Clouds | Atmosphere | Nebula |
|---|---|---|---|---|---|---|---|---|
| Cinematic | 60 (45) | 2 | 2k | half-res | soft 2048 | layer and cloud shadow | shell | detailed |
| High | 60 (40) | 1.5 | 2k | quarter-res | basic 1024 | layer and cloud shadow | shell | detailed |
| Balanced | 60 (30) | 1.25 | 1k | off | off | layer | shell | simple |
| Low | 30 (24) | 1 | 1k | off | off | layer | haze only | simple |
| Ambient | 12 (8) | 0.85 | 1k | off | off | off | haze only | simple |
| Static | on change only | 1.25 | 1k | off | off | layer | haze only | simple |

Cinematic is never chosen automatically. High is for strong desktops, Balanced is the tablet default, Ambient the lightweight tablet view, Static is used for reduced motion. The "floor" is the frame rate below which adaptive resolution starts lowering the render scale (this is why Cinematic ran at 0.70 in the headless runs below).

The exact table is `PROFILES` in `profiles.ts`. Automatic choice favours responsiveness and takes the person's override over everything. Adaptive resolution lowers the render scale when frames run over budget (after a warm-up). Rendering stops when the tab is hidden or the view is off screen, and Static draws only when something changes.

## Measured results

Machine: RTX 5080, Windows 11, Edge (Playwright, headless) at 1440x900, dev server, labelled fixture data. Evidence: `real-evidence/` in the session scratchpad (`report-profiles.json`, `report-checks.json`, `report-concurrent.json`, screenshots, video). MEASURED means read from the page or `nvidia-smi`; CALCULATED means worked out from sizes.

Each row is a 10 s window with the camera moving between worlds and the demo ship in transit. The GPU was quiet first (4% and no Resolve, Remotion, ffmpeg or Blender processes).

| Profile | fps | frame p95 ms | CPU ms avg (p95) | GPU ms avg (p95, timer query) | draw calls | triangles | texture MB (calc.) | JS heap MB | render scale | nvidia-smi GPU % mean |
|---|---|---|---|---|---|---|---|---|---|---|
| Cinematic | 45.2 | 33.1 | 1.77 (2.4) | 1.79 (2.57) | 220 | 100,211 | 175 | 54 | 0.70 | 2.0 |
| High | 45.4 | 33.1 | 1.66 (2.3) | 1.68 (2.58) | 222 | 100,371 | 175 | 47 | 1.0 | 3.0 |
| Balanced | 44.0 | 33.1 | 1.05 (1.5) | 0.56 (1.29) | 88 | 46,568 | 95 | 50 | 1.0 | 1.6 |
| Low | 25.7 | 48.9 | 1.58 (1.6) | 1.10 (1.68) | 82 | 38,316 | 95 | 54 | 1.0 | 1.7 |
| Ambient | 11.2 | 99.8 | 2.14 (1.8) | 1.66 (2.05) | 100 | 31,960 | 95 | 51 | 1.0 | 1.0 |
| Static | 26.0 while moving; 0 frames in 3 s idle | 49.2 | 1.79 (1.8) | 1.44 (2.1) | 64 | 34,424 | 95 | 50 | 1.0 | 1.3 |

Caveats, stated plainly. The 45 fps for the 60 fps profiles in this first table came from a frame-cap bug (fixed in pass 2, see below); the pass 2 table shows 60 fps. VRAM delta is the whole browser process against the baseline before launch (173 to 376 MB), not the Universe alone. The GPU timer reading is unreliable under heavy contention (it read 0.17 ms with the GPU saturated). Per-frame figures are for this one scene on one machine; a tablet was not measured on real hardware (only an 820x1180 viewport).

Concurrent workload (`report-concurrent.json`): High profile alone 44.9 fps, frame p95 33.8 ms; with 8 busy CPU loops plus a deliberately heavy GPU shader page (nvidia-smi 99% GPU) it fell to 34.3 fps, p95 54.1 ms. CPU time per frame barely changed (1.57 to 1.80 ms); the loss is GPU contention. A local llama.cpp model was not used (nothing was run or installed for this).

Leak test: 30 navigation cycles in one scene: geometries 111 then 147 after first visits to every LOD, then flat at 147; textures 22 then 27, flat; JS heap 47.2, 43.5, 43.7, 43.7 MB after garbage collection. Eight and then sixteen further switches between Realistic and the standard 3D view: heap climbed from about 50 to 57 MB over the first few switches, then stayed between 54 and 57.4 MB through 16 switches, so no unbounded growth was seen.

Context loss and restore (WEBGL_lose_context): lost flag and a visible note appeared, the loop stopped; on restore the scene resumed (frames 138 to 268, context counter 2, note cleared). If a context does not return within 4 s the page falls back to the simple map.

Other checks: Skip button and Escape end a camera move at once; reduced motion selects Static, the ship holds mid-route, no camera tween, 0 frames in 3 s idle; a no-session visitor sees only the station (no world names in the page); the Simple map and standard 3D views still load; the tablet viewport auto-selects Balanced and says why.

## Tests

- `src/lib/mission/universe/real/real.test.ts`: 25 subtests (renderer choice, profile selection, camera transition timing and skip, ship acceleration, braking, bounded banking, docking only at the journey destination, no travel without a record, access).
- `src/lib/mission/universe/realistic-invariants.test.ts`: the experimental view stays off unless the person asks, shows activity only from a real running record, and never starts an action. A click only opens an existing page to read. When a journey record goes away the ship holds: it does not arrive, return or dock. Simulated and fixture activity is labelled as a demonstration and is never counted as a real link. `npm run test:mission` also runs `src/lib/mission/universe/real/*.test.ts`.
- Universe suites together: 118 pass, 0 fail. `tsc --noEmit` is clean.

### Checks recorded on 2026-12-11 (Windows)

Run from `grok/universe-tests` after `npm ci --no-audit`.

| Check | Result |
|---|---|
| `npm run typecheck` | Pass |
| `npm run test:template` | Pass, 59 tests |
| `npm run test:collectors` | Pass, 185 tests |
| `npm run test:mission` | 1895 pass, 4 fail (see below) |
| `npm audit --audit-level=low` | 0 vulnerabilities |
| Production build | Pass. `npm run build` failed on this machine with `spawn vite ENOENT`: the app-env wrapper spawns `vite` without a shell, so Windows does not resolve `vite.cmd`. The same wrapper was then run as `node scripts/with-app-env.mjs node node_modules/vite/bin/vite.js build`, which is the Vite entry that script would have launched. |
| `node scripts/smoke-production.mjs` | Pass (`Production HTTP smoke passed`) |
| Browser smoke (`scripts/smoke-platform-browser.mjs`) | Not run here. CI installs Playwright Chromium on Ubuntu for that job. |
| Homelab script tests | Not run here. That CI job is Linux-only. |

The four `test:mission` failures are in host tests this change does not touch:

- `business-live-host.test.ts`: a world-readable credential file was expected to be refused as `secret_permissions`; the check returned nothing (Windows file modes).
- `commissioning-host.test.ts`: a fresh install reported a step as `failing` where the test expected `verified`, and a sign-off answered 409 where the test expected 400.
- `host.test.ts`: a WAL snapshot restore compared 438 bytes with an expected 384.

The new invariant tests and `real.test.ts` passed, both on their own (41 tests, 0 fail, together with `home.test.ts`) and inside `test:mission`.

Earlier on this branch, `npm run test:mission` did not finish: `workers/desktop/worker.test.ts` hung while the internet was down, in a clean main checkout as well as here (stopped after about 25 minutes). By subtest name, the only differences between those two partial runs were three worker tests (refused tool calls, lease hand-back, version check) that failed on this branch and passed on main; those run `claude` executables, nothing in that change touches them, and they hung rather than failed when run alone. The other failures matched main (the known Windows baseline). The 2026-12-11 run above did finish, including the worker file.

## Pass 2: visuals, checks and Universe home

### Visual changes (Claude's world and Claude's ship only; geometry budgets unchanged)

- Planet: clouds are now a separate rotating shell whose density is computed (domain-warped formations, broken fine edges, thin wisps, self-shadowing), not a painted band texture. The same density field is projected along the sun direction onto the surface, so cloud shadows sit under the clouds. The atmosphere is a separate shell with single scattering along the view ray (8 samples, Rayleigh and Mie phase functions, optical depth, a reddened sun near the terminator). Ocean has Fresnel reflection and a sun glint (project world; Claude's world has no sea). City lights only on the night side and hidden under cloud. Multi-scale terrain noise on top of the baked maps when close.
- Ship (Blender, no downloads, 20,272 / 3,880 / 1,412 triangles, unchanged): matte painted hull (no metal, no clearcoat), darker brushed-alloy structural frames, dark heat-affected engine housings (a new `Engine_Housing` material), rough steel joints, darker heat tiles, dark reflective canopy. New tileable alloy texture (streaks, bolt heads, rippled welds), weld beads added along plate seams, and per-panel roughness variation. Texture count in the GLB rises from 6 to 9 (1024 WebP).
- Lighting and composition: one sun, stronger (4.2), less ambient and environment reflection, a three-layer star field of varied size, brightness and tint on pure black, no nebula and no lens flare. Bloom stays on real emissives only. Labels are smaller and hide when the camera is close to their own world; the ship's label is "Claude ship (demo)" when the journey is a demonstration. A small "i" control holds the explanatory text; the view controls fade when idle. The FIXTURE badge and banner are always visible. The timing overlay is hidden unless `?stats=overlay`.

### Checks (browser, Edge, 1440x900, evidence in the session scratchpad `real-evidence/`)

- Journey records (`report-regress.json` and the journey run): with the ship departing, making the record stale (no record id), interrupted (agent unavailable) or removed each sent the ship home through `returning` to `docked` at home; it never reached `docking` at the destination. Restoring the record made it depart again. (This also fixed a bug: the ship used to be teleported home when its record went away.)
- Hidden tab: frames while hidden 0 for 3 s (simulated by overriding `document.hidden`; headless has no real tab switching); frames resume when visible.
- Repeated renderer switches (12 cycles Realistic to 3D or Simple map and back): `renderer.info` identical after every cycle (113 geometries, 24 textures), JS heap bounded (46 to 62 MB). nvidia-smi VRAM for the whole machine ranged 3.0 to 3.5 GB with no upward trend (3,513 first, 3,059 last). That figure includes everything else on the machine, so it is a trend check, not a per-scene cost.
- Frame pacing: the 45 fps seen earlier was my own frame-cap code. It waited for "time since last frame is at least 15 ms" on a 77 to 84 Hz refresh, which skipped every other refresh. Pacing now follows a running schedule. Result in the same browser: 60.2 fps (p95 26.8 ms) headless and 60.1 fps (p95 18.9 ms) headed, GPU p95 about 2.5 ms in both. The "GPU 2.6 ms but 33 ms frames" gap was therefore pacing, not GPU load.
- Cinematic softness: Cinematic ran at render scale 0.7 only because adaptive resolution saw 45 fps against its 45 fps floor. After the pacing fix it holds 1.0 (screenshots `cinematic-adaptive.png` and `cinematic-native.png` are identical in render scale). Adaptive resolution was the cause.
- Ship close-up draw calls: 365 at Cinematic and High, 138 at Balanced (overview 256 and 114). That is about 120 per scene pass, and Cinematic and High draw three passes (shadow, bloom, main). Not changed in this pass. Options, in order of value: draw the bloom pass from a coarse occluder LOD of the ship, merge the ship's small parts per material, and skip the shadow pass for the ship when it is far away.
- Representative workload: no llama.cpp or Qwen model was run (nothing was installed). The earlier CPU and GPU busy-loop run stands (High 44.9 to 34.3 fps with the GPU saturated; that run used the old pacing).

### Re-measured profiles after the pacing fix (headless, 1440x900, 10 s of camera moves, fixture ship in transit)

| Profile | fps | frame p95 ms | CPU ms avg | draw calls | triangles | nvidia-smi GPU % mean |
|---|---|---|---|---|---|---|
| Cinematic | 60.5 | 27.1 | 1.54 | 200 | 134,839 | 3.1 |
| High | 52.3 | 20.7 | 1.60 | 204 | 136,087 | 2.9 |
| Balanced | 59.7 | 18.8 | 1.10 | 93 | 61,180 | 2.8 |
| Low | 30.1 | 44.3 | 3.81 | 88 | 40,324 | 1.2 |
| Ambient | 12.0 | 97.7 | 6.18 | 93 | 49,892 | 1.1 |
| Static | 30.1 while moving, 0 frames idle | 46.1 | 3.72 | 93 | 58,388 | 3.6 |

The new shaders cost more CPU time at Low and Ambient (3.8 and 6.2 ms, from shader compile and uniform work in short runs). One High run read 52 fps (a one-off dip; Cinematic with the same work read 60.5). Texture memory is unchanged (175 MB calculated at 2k, 95 MB at 1k) plus the ship's three alloy textures (about 17 MB calculated).

### Against the provisional full-Universe targets (calculated)

| | Balanced target | Cinematic target | Slice, measured (Balanced / Cinematic) | Verdict |
|---|---|---|---|---|
| Visible triangles | 150k | 500k | 61k / 135k (ship close-up 56k / 153k) | within, for the slice; 24 worlds at LOD1 add about 55k |
| Draw calls | 150 | 350 | 93 to 138 / 200 to 365 | Balanced within; Cinematic ship close-up is over (365) |
| Calculated textures | 256 MB | 512 MB | 95 MB / 175 MB (+17) | within; all 24 worlds at 2k would not be (1.3 GB), see the plan above |
| Extra VRAM | under 500 MB | under 1 GB | not separated from the browser (whole-machine delta 170 to 380 MB per run) | not proven |
| Static idle | 0 frames | 0 frames | 0 frames in 3 s | met |

## When journey evidence goes away (ruled by ChatGPT: hold, never return)

An absent record never implies completion, return or arrival. The automatic return-and-dock is removed. The ship's states:

| Evidence | Ship |
|---|---|
| Fresh, active record | Animates towards the recorded destination; confirmed arrival animates the docking. |
| Stale (record exists but is unusable) | Holds position, dims, engine glow and exhaust off, label "Claude ship: stale". |
| Interrupted (agent unavailable) | Holds, dims, label "interrupted" with the recorded reason in the tooltip, caption and live region. |
| Removed (record gone) | Holds about 2.5 s, then fades out over about 2.5 s; label "unavailable". |
| Evidence returns | Resumes from the new state at once. |
| No journey | The existing idle look at home. |
| Reduced motion | Immediate: dims at once, a removed record hides at once; the status text stays in the label, caption and live region. |

Limit: the ship view carries no explicit "arrival confirmed" or "interrupted" field, so these are read from what the view does show (in transit but unusable, or unavailable agent, or docked after being away). Browser evidence: `report-journey.json` (stale, interrupted and removed, normal and reduced motion; position held, never docks or returns, restore resumes).

## Universe home checks (second pass, `report-home2.json`, `report-switching.json`)

- Keyboard: Tab reaches the scene labels, the view buttons, "Dashboard" and "Classic layout". Enter or `T` opens the tablet and moves focus to its Close button; Escape closes it and returns focus to "Dashboard". Universe home fills the window but does not use the browser Fullscreen API, so there is no fullscreen to exit; "Classic layout" leaves it.
- Readability: the glass is 88% opaque dark with a 24 px blur. Worst case (white behind it) the panel is about rgb(35,39,50), which gives white text roughly 15:1 contrast (calculated). Screenshots over the planet: `home-2-tablet-right.png`, `home-3-tablet-left.png`.
- FIXTURE visible: the scene banner and badge are always on screen; with the tablet docked full, the tablet starts below the banner, and its own FIXTURE badge and Demo or Actual badge are visible (the check reported the banner as covered only because it ignores pointer events).
- One renderer: one canvas in the page, none in the tablet frame, one WebGL context. Polling: the only periodic request seen in 20 s was /api/v1/health, 1 with the tablet closed and 2 with it open. The extra one is the tablet's page doing its own health check, a known cost of showing the real pages in a frame.
- Switching Home, classic, standard 3D, 2D and realistic, 10 cycles with garbage collection forced: geometries 114 and textures 40 every cycle; JS heap 16.0 to 21.0 MB, flattening (about 0.1 MB per cycle by the end).
- Viewer (no session): home and realistic show only the station; tablet tabs follow the sidebar rules.
- Off by default: a fresh browser context opens the classic layout, nothing stored. The setting is stored per browser (localStorage), not in the signed-in profile, so a fresh login on another browser also starts with it off.

## Owner approval

On 2026-12-11 the owner reviewed the pass-2 planet, Universe home and glass tablet screenshots and said: "like it". This is preliminary visual approval, not final interactive acceptance. Expanding to other worlds still waits for the technical gate on PR 41 (CI and the journey-honesty ruling).

## Universe home (experimental, off by default)

Mission Control can open on the full-screen realistic Universe, with the dashboard as a glass "virtual tablet" floating over it.

- Turn it on in Settings (a checkbox; this browser only) or open `/?home=universe`. `/?home=classic` always gives the classic layout and the HUD has a "Classic layout" button, so it is one click away. Off unless asked for. Without WebGL, on a weak device (data saver, 2 GB or less memory, 2 or fewer cores) or without the realistic view available, the classic layout is used automatically.
- The tablet shows the real pages (Home, Approvals, Agents, Office, Projects, Systems, Settings, filtered by the same module and role rules as the sidebar). Each page is the existing route loaded in a frame marked `?embed=1`; chrome is hidden by CSS and nothing is forked, so data logic, sessions and roles are exactly the pages' own. The Actual/Demo switch stays visible in the frame, and the tablet header repeats the data mode and the FIXTURE badge.
- Dock left, right or full (remembered). Escape closes it (also from inside the frame), `T` or `Alt+T` opens or closes it. The glass is dark (about 88% opaque with a blur) so text keeps AA contrast over bright planets; the scanline and edge glow are faint.
- Clicking a world, the station or the ship only opens its page to read (`pageForNode`); nothing is sent from the scene. Work still starts only through the existing approval flows in the pages.
- While the tablet is open the scene is held back: a side dock caps it at 30 fps with no bloom and 0.7 render scale, a full dock at 12 fps. Measured 60.5 fps closed, 30.0 side-docked, 12.0 full. A hidden tab renders nothing (0 frames in 2.5 s with the tablet open).
- Evidence: `home-1-fullscreen.png`, `home-2-tablet-right.png`, `home-3-tablet-left.png`, `home-4-tablet-full.png`, `home-5-tablet-820x1180.png`, `home-viewer.png`, `universe-home-demo.webm`, `report-home.json`. Checks run: setting off by default; the setting turns it on; full screen with no sidebar; FIXTURE banner and Demo badge visible on the scene and the tablet; no non-GET request after a scene click; no session shows only the station and the pages' own gating; no-WebGL falls back to the classic layout; tests in `home.test.ts`.
- Not done: a real touch tablet, a per-page deep link for each moon or system world (any non-agent, non-project world opens Home), and keeping the camera state when the profile changes.

## Projected full-Universe budget (CALCULATED from the slice, not measured)

Slice at High: about 222 draw calls, 100k triangles, 175 MB of textures for 2 worlds, 1 station and 1 ship. Per world at 2k textures is about 56 MB (calculated: five 2048x1024 maps with mips). Assumptions: 24 worlds (the fixture count) and 8 ships.

- Textures: all 24 at 2k would be about 1.3 GB, which is too much. Plan: 2k only for the nearest three worlds (about 170 MB), 1k elsewhere (about 14 MB each, so about 300 MB for 21) or shared archetype sets (6 archetypes tinted per world, about 340 MB at 2k, about 84 MB at 1k). Target under 400 MB at High, under 150 MB at Balanced.
- Draw calls: each visible world adds roughly 3 to 4 calls per pass (surface, clouds, shell) and High runs three scene passes (shadow, bloom, main), so about 9 to 12 per world, about 250 more for 24 worlds at High, about 80 more at Balanced (one pass). Ships at far LOD would need merging or instancing; unmerged, 8 ships add several hundred calls.
- Triangles: far worlds use LOD1 (2.2k) so 24 worlds add about 55k plus the clouds; the ship and station LODs keep the total near 200k at High.
- Conclusion: the full Universe is plausible on a strong desktop at Balanced or High only with texture streaming and archetype sharing, instanced far ships and a hard cap on simultaneously loaded 2k sets. It is not yet proven.

## What is NOT done

- Other worlds, facilities, moons, beacons and the traffic view in this renderer (setPlans, setBeacons, setExpanded are no-ops).
- A real 60 fps demonstration (headless limit), a real tablet run, a run with local llama.cpp.
- KTX2 compressed textures (WebP in the GLB decodes to full-size GPU textures; documented memory figures above are for that). Compressing to KTX2 would cut texture memory by about a quarter to a sixth and is the first memory step.
- Stale-record behaviour is covered by the unit tests, not by a browser run.
- The owner's visual approval is a separate gate afterwards.

## Expansion plan

1. Other agent worlds from archetype kits (a shared planet shader with per-world tint, one texture set per archetype), then project worlds and infrastructure worlds (private cloud, energy, security) as facility variants.
2. Facilities as small instanced kits on each world, lit by `facilityGlow`.
3. Characters: 3D rigs later in the full desktop view, and pre-rendered sprites on the tablet.
4. Traffic, approval beacons and moons from the existing logic.
5. KTX2 textures and a streaming budget manager before adding worlds.

## Licences

New dev-only dependencies (exact versions): `@gltf-transform/core`, `functions`, `cli`, `extensions` 4.5.1 and `meshoptimizer` 1.3.0, all MIT (read from their `package.json` files; the repo has no `licences` script). three's GLTFLoader, meshopt decoder and post-processing passes ship inside the existing `three` dependency. No assets were downloaded.
