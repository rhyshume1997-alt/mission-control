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

Caveats, stated plainly. Headless Edge delivered about 45 fps for the 60 fps profiles (an empty page measured 74 to 78 rAF per second in the same browser), so the 60 fps targets were not demonstrated here; only the 30, 12 and idle behaviours match their targets. VRAM delta is the whole browser process against the baseline before launch (173 to 376 MB), not the Universe alone. The GPU timer reading is unreliable under heavy contention (it read 0.17 ms with the GPU saturated). Per-frame figures are for this one scene on one machine; a tablet was not measured on real hardware (only an 820x1180 viewport).

Concurrent workload (`report-concurrent.json`): High profile alone 44.9 fps, frame p95 33.8 ms; with 8 busy CPU loops plus a deliberately heavy GPU shader page (nvidia-smi 99% GPU) it fell to 34.3 fps, p95 54.1 ms. CPU time per frame barely changed (1.57 to 1.80 ms); the loss is GPU contention. A local llama.cpp model was not used (nothing was run or installed for this).

Leak test: 30 navigation cycles in one scene: geometries 111 then 147 after first visits to every LOD, then flat at 147; textures 22 then 27, flat; JS heap 47.2, 43.5, 43.7, 43.7 MB after garbage collection. Eight and then sixteen further switches between Realistic and the standard 3D view: heap climbed from about 50 to 57 MB over the first few switches, then stayed between 54 and 57.4 MB through 16 switches, so no unbounded growth was seen.

Context loss and restore (WEBGL_lose_context): lost flag and a visible note appeared, the loop stopped; on restore the scene resumed (frames 138 to 268, context counter 2, note cleared). If a context does not return within 4 s the page falls back to the simple map.

Other checks: Skip button and Escape end a camera move at once; reduced motion selects Static, the ship holds mid-route, no camera tween, 0 frames in 3 s idle; a no-session visitor sees only the station (no world names in the page); the Simple map and standard 3D views still load; the tablet viewport auto-selects Balanced and says why.

## Tests

- `src/lib/mission/universe/real/real.test.ts`: 25 subtests (renderer choice, profile selection, camera transition timing and skip, ship acceleration, braking, bounded banking, docking only at the journey destination, no travel without a record, access).
- Universe suites together: 118 pass, 0 fail. `tsc --noEmit` is clean.
- `npm run test:mission` did not finish here: `workers/desktop/worker.test.ts` hangs on this machine while the internet is down, in a clean main checkout as well as on this branch (I stopped waiting after about 25 minutes). By subtest name, the only differences between the two partial runs were three worker tests (refused tool calls, lease hand-back, version check) that failed on this branch and passed on main; those run `claude` executables, nothing in this change touches them, and they hung rather than failed when run alone, so I could not show them passing. The other failures match main (the known Windows baseline).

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
