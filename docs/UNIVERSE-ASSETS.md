# Universe assets (Blender)

Blender 5.3.1 (portable, installed by the owner at `C:\Users\rhysh\Tools\blender-5.3.1-windows-x64`) was run headless.
Everything below that says "ran" was run; anything not listed was not.

## What ran

```
blender -b --factory-startup -t 4 -P art/universe/blender/build_all.py -- --out art/universe/export --render art/universe/renders
```

- 17 planets, the Codex moon and 2 stations (Ozo, Sys) were generated procedurally from `art_direction.py`: displaced
  icosphere, vertex colours, scattered landmark buildings, rings. Eevee, 24 samples, 640 px, transparent background.
- Output: `art/universe/renders/*.webp` (transparent renders), `art/universe/renders/*.blend` (sources, each under 2 MB),
  `art/universe/export/*.glb` (one per world, LOD0 plus decimated LOD1 and LOD2; 15 MB in total, git-ignored, regenerate with
  the command above).
- Wall time for all 20 assets with renders: about 14 s on 4 threads. GPU use stayed at about 2 to 3 percent (nvidia-smi
  before and after); free RAM before the run was about 5 GB. Peak process memory was not measured.
- A contact sheet of the renders: `universe-evidence/blender-contact-sheet.png` in the session scratchpad.

## What did not happen

- **Characters were not rendered.** They are 2D art (sprite atlases); there are no 3D character models to render. The
  scene uses the existing portraits as billboards.
- **The GLBs are not wired into the Universe.** The code-built planets in the scene have atmosphere shells, state pips and
  per-frame moons that the plain GLBs do not, so the GLBs do not beat them yet. The procedural planets remain the
  renderer; the GLBs and WebP renders are ready for a later pass (for example as the 2D map's world icons).
- The two stations look weak (flat, over-exposed emission). Treat them as first drafts.
- No texture bakes, no normal maps, no animation exports.

## Files

`art/universe/blender/`: `art_direction.py` (palette, materials, lighting rig, camera presets, LOD), `common.py`,
`gen_planet.py`, `gen_landmarks.py`, `gen_rings.py`, `gen_station.py`, `render.py`, `build_all.py`.
Use `--only claude ozo` to build a few worlds.
