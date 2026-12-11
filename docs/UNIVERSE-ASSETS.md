# Universe assets (Blender)

Blender 5.3.1 (portable, installed by the owner at `C:\Users\rhysh\Tools\blender-5.3.1-windows-x64`) was run headless.
Everything below that says "ran" was run; anything not listed was not.

## What ran (pass 2)

```
blender -b --factory-startup -t 4 -P art/universe/blender/build_all.py -- --out art/universe/export --render art/universe/renders
blender -b --factory-startup -t 4 -P art/universe/blender/key_art.py -- --render art/universe/renders
```

- 17 planets, the Codex moon and 2 stations (Ozo, Sys), generated from `art_direction.py` and `landmarks.py`: a smooth
  displaced sphere with a palette-ramp surface (seas, land, pale polar caps, or latitude bands for the gas-style worlds),
  hand-built signature landmarks per world (Claude: workshop domes, crane, arched hall; ChatGPT: hex library towers and a
  hex lattice; Codex moon: forge and gantry; Gemini: twin spires and prisms; Grok: masts and dish arrays; Qwen: compute
  grids with glowing seams; Meta: lens ring; Sys: fortified plinth with towers, dishes and shield panels; Ozo: ring
  habitat, spokes, beacon), toy-scale lit houses and roads of lights as an emissive night layer, and rings.
- Not done: cloud or haze layers (the scene's atmosphere shell stands in), roads as geometry (they are lights only).
- Wall time for all 20 assets with renders plus the key art: about 41 s on 4 threads; GPU about 3 percent and free RAM
  about 3.7 GB before the run.
- Output: `art/universe/renders/*.webp`, `*.blend` (each under 2 MB), and `key-art-world-select.webp` (1920 x 1080
  composition of the main worlds). GLBs are copied to `public/universe/` (5.9 MB, LOD0 with landmarks and lights, LOD1
  and LOD2 surfaces) and are loaded by the scene.
- Wired in: the scene draws a procedural world first and swaps in the model when it loads (a missing model leaves the
  procedural world). The atmosphere shell, glow sprite, state pip and ring stay as code overlays. Only the nearest four
  worlds within 16 radii show LOD0 with landmarks; the rest use LOD1.

## What did not happen

- Characters are 2D art, so nothing was rendered for them; the scene uses the portraits as billboards.
- No texture bakes, normal maps or animation exports. The Blender look is lit differently from the scene, so colours
  shift slightly in the app (ACES tone mapping at 0.85 exposure).

## Files

`art/universe/blender/`: `art_direction.py`, `common.py`, `landmarks.py` (landmark builders and per-world recipes),
`gen_planet.py`, `gen_rings.py`, `gen_station.py`, `render.py`, `key_art.py`, `build_all.py`.
Use `--only claude ozo` to build a few worlds. Pass 1 notes (kept for history): 20 assets in about 14 s; random landmark
scatter; the GLBs were not wired in.

## Why the export and the committed GLBs differ (pass 4 finding)

Two reasons. First, `art/universe/export` still held the pass-1 generation (random landmark scatter) because pass 2 built into
a scratch folder and copied from there, so the two sets were different generations. Second, the Blender export is not
byte-for-byte reproducible: two identical runs of `build_all.py` give the same glTF structure but differ in a few hundred bytes
of float data in about half the files, so hashes cannot be compared across runs. Reconciled: the export was rebuilt from the
committed scripts and copied over `public/universe` with `node scripts/sync-universe-models.mjs`, which copies and prints a
sha256 for each file. Treat `public/universe` as the reference copy; the manifest in the review evidence lists its hashes.

## Ships (W-SHIPS)

Nine original spacecraft, one per agent, built by `art/universe/blender/gen_ships.py` (palettes in `art_direction.py` `SHIPS`,
mirrored in `src/lib/mission/universe/art.ts` `SHIP_STYLES`; a test keeps them in step). Each has its own silhouette:
Ozo a delta-wing command shuttle; Claude a blocky engineering craft with two crane arms and a jib; ChatGPT a hexagonal
vessel with three fins and a hex ring; Codex a small H-frame tender with a manipulator (only exists when the Codex moon
does); Gemini a twin-hull research vessel with two sensor dishes; Grok a needle comms ship with four antenna masts and a rear
dish; Qwen a truss transport with six cargo racks and lit compute blocks; Meta two linked rings round a research pod; Sys a
dark green patrol ship with a radar dome and twin barrels.

```
blender -b --factory-startup -t 2 -P art/universe/blender/gen_ships.py -- --out art/universe/export --render art/universe/renders
node scripts/sync-universe-models.mjs && node scripts/sync-universe-models.mjs --manifest
```

- Each GLB holds `Hull_LOD0`, `Glow_LOD0`, `Hull_LOD1`, `Glow_LOD1`. LOD1 is a simpler rebuild, not a decimation. The nose
  points along +Z in glTF. Colour is vertex colour; lamps are an emissive mesh. Budgets are asserted by the script:
  LOD0 under 3,000 triangles, LOD1 under 800. Measured (LOD0 / LOD1): Ozo 360 / 214, Claude 616 / 368, ChatGPT 248 / 208,
  Codex 352 / 240, Gemini 396 / 252, Grok 484 / 342, Qwen 1,112 / 288, Meta 1,196 / 364, Sys 708 / 348.
- Outputs: `public/universe/ship_<id>.glb` (9 files, 40 to 80 KB each), `art/universe/renders/ship_<id>.blend` and `.webp`
  (512 px, three-quarter view, transparent), `ships_contact_sheet.webp` (row 1 three-quarter, row 2 top view, row 3 LOD1;
  columns Ozo, Claude, ChatGPT, Codex, Gemini, Grok, Qwen, Meta, Sys). All are in `manifest.sha256`.
- Rendered with EEVEE at 16 samples, headless, at BelowNormal priority, with the GPU idle. The stills are single frames, not a
  turntable animation. The renders look a little dark next to the planets because the shared lighting rig is used unchanged.
- Not done: no animation clips, no baked textures, no Draco.

## ASSET REGISTRY: realistic slice (W-REAL)

All four assets are made by Blender 5.3.1 (headless, EEVEE only, no Cycles) from the scripts in `art/universe/blender/real/`. Textures are procedural: they are computed with numpy from the same height field that displaces the surface, and written as PNG. "Baked" here means computed, not a Cycles bake. Nothing was downloaded or bought. The `.blend` sources pack their images, which is why the planet files are large. The texture folder `art/universe/export/` is git-ignored; the committed GLBs hold the compressed textures. Optimise step: `node scripts/universe-real-optimise.mjs` (gltf-transform: resize, WebP, meshopt).

| Asset | Source | Export (public/universe/real/) | Triangles | Textures in the GLB | Animation | Budget |
|---|---|---|---|---|---|---|
| Claude's world | `real_planet_claude.py`, `art/universe/renders/real/planet_claude.blend` | `planet_claude.glb` 1,317 KB (2k), `planet_claude_1k.glb` 904 KB | LOD0 16,128, LOD1 2,208, clouds 3,968, 20 crane platforms 9,520 | 2048x1024 albedo, normal, ORM, city lights, clouds (1k variant: 1024x512); platform tiles 512 | none in the file (spin and clouds are done in the shader) | 2k set about 56 MB of GPU memory (calculated), 1k set about 14 MB |
| Project world | `real_planet_project.py`, `planet_project.blend` | `planet_project.glb` 755 KB, `planet_project_1k.glb` 465 KB | LOD0 16,128, LOD1 2,208, clouds 3,968 | same layout as above | none | as above |
| Ozo's station | `real_station_ozo.py`, `station_ozo.blend` | `station_ozo.glb` 1,145 KB | LOD0 24,740, LOD1 6,204, LOD2 1,296 (budgets 30k, 8k, 1.5k, asserted in the script) | six 1024x1024 WebP tiles (plating and tiles, each wear, normal, ORM) | none | about 34 MB shared with the ship's tile set (calculated) |
| Claude's engineering ship | `real_ship_claude.py`, `ship_claude.blend` | `ship_claude.glb` 1,010 KB | LOD0 20,272, LOD1 3,880, LOD2 1,412 (budgets 25k, 6k, 1.5k) | nine 1024x1024 WebP tiles (plate, tiles and alloy, each wear, normal, ORM) | 4 clips, `Crane_P_Shoulder`, `Crane_P_Elbow`, `Crane_S_Shoulder`, `Crane_S_Elbow`, 24 fps, 5 s loop | as above |

Visual identity. Claude's world: terracotta, amber and cream, a canyon belt, industrial light corridors on the night side, thin dust cirrus, a ring of orbital crane platforms. Project world: a neutral temperate world with sparse town lights. Station: royal blue and white spindle, habitat ring, six spokes, four solar wings, six docking ports with lights. Ship: panelled industrial hull in Claude's terracotta, sponsons, three bell nozzles plus four verniers, a heat-tile shield, a cockpit, red and green navigation lights, a forward docking collar, and two crane arms. Material names that the renderer relies on: `Nav_Red`, `Nav_Green`, `Nav_Strobe`, `Window_Glow`, `Engine_Glow`, `Dock_Lights`.

Stills (1024 px, EEVEE) are in `art/universe/renders/real/*.webp`. Hashes of every committed file are in `art/universe/manifest.sha256` (`node scripts/sync-universe-models.mjs --check`).

Known visual weaknesses: the station's white reads slightly grey (the wear texture is a little heavy), the ship's cockpit windows are small, the planet `.blend` files are large.
