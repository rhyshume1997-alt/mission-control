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
