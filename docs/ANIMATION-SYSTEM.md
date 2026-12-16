# Animation system: how characters walk, in the office and on the desktop

**Walking is off by default.** Select **Allow walking** in the desktop tray menu or the Office header to opt in. The companion saves this choice. The Office choice lasts for the current visit. Reduced motion always takes precedence. Animation effects, window edges, roaming and gliding settings alone cannot enable walking.

Written 11 December 2026 (overnight workstream 1). Plain summary: all eight characters have real frame-by-frame idle,
standing, walk-right and walk-left clips, and the office and the Windows desktop companion read the same atlases. The
two original characters' walks are the owner's drawn frames. The other six are **provisional cut-out rig animation** with
small motion; they are real articulated frames, not a moved still, but they are not artist-drawn walks. Read
"Genuine versus provisional" before judging them.

## One shared format

Two packs hold every character, both in the same PixiJS spritesheet format (`frames` with cells, `animations`, `meta`),
256 x 256 frames, ground anchor (128, 244):

| Pack | Characters | Files |
|---|---|---|
| v0.2 (the owner's handover) | Ozo, Claude | `public/characters/v0.2/manifest.json`, `characters/<id>/atlas.json` + `atlas.png` |
| v0.3 (rigged from approved art) | ChatGPT, Gemini, Grok, Qwen, Meta, Sys | `public/characters/v0.3/manifest.json`, `<id>/atlas.json` + `atlas.png` (and a trimmed `atlas-office.*` for the office) |

A character is read from its v0.3 atlas if it has one, otherwise v0.2. The office does this in
`src/lib/mission/characters/office-pack.ts` and `clip-registry.ts`; the companion does it in
`desktop-companion/src/Core/Art.cs` (`ManifestReader.Parse`, then `ApplyAtlas`), with `build.ps1` copying the same files
into `bin\art`. Clip names are `<action>_<direction>`: the companion's idle, standing, walk-right and walk-left are
`idle_front`, `stand_SE`/`stand_SW` and `walk_SE`/`walk_SW`; the office also uses the north-east and north-west views,
sitting, typing and so on.

## What each character has (checked by `npm run anim:validate`)

| Character | Pack | Idle | Stand SE/SW | Walk SE (right) | Walk SW (left) | Walk NE/NW (office) |
|---|---|---|---|---|---|---|
| Ozo | v0.2 | 9 frames | 1/1 | 8 frames, 9 fps | 8 | 8/8 |
| Claude | v0.2 | 12 | 1/1 | 8, 9 fps | 8 | 8/8 |
| ChatGPT, Gemini, Grok, Qwen, Meta, Sys | v0.3 | 12 | 1/1 | 8, 9 fps | 8 | 8/8 |

The validator (`scripts/character-rig/validate-animations.mjs`, tests in `validate-animations.test.mjs`, run by
`npm run test:rig`) fails if any character lacks idle, standing or either walk; if a frame id is not in the atlas or its
cell is outside the image; if a walk has fewer than six frames, does not loop, repeats one cell, or differs in length
between directions; if a clip lacks one duration per frame or its anchor is not (128, 244); or if frame sizes differ.

It also decodes the atlas images and compares pixels, not just cell coordinates: every walk frame must hold a different
picture (neighbouring frames differ by at least 1,000 pixels), no walk frame may be empty, and the left and right walks
must not be the same pictures. Durations must be finite numbers of at least 16 ms (a string such as "110" fails),
frame rectangles must be whole numbers inside the image, and a walk must say `loop: true` explicitly. Where a character
has `atlas-office.json` and `atlas-office.png`, those are checked separately: bounds, reconstruction offsets, the
declared size, and that every office clip reconstructs to exactly the frame the full atlas shows.

## Repository size and what to commit

Measured on 11 December 2026 (lossless PNG, 256 x 256 frames, no WebP). The six rigged characters' full `atlas.png` files
total 34.6 MB; the encoder in `src/lib/mission/characters/png.ts` is already at zlib level 9 with per-row filter choice,
and their invisible pixels already hold zero colour, so re-encoding or zeroing gains nothing. A free external optimiser
(oxipng, zopflipng) was not available and was not installed, so lossless recompression with one is NOT RUN.

The companion only plays idle, standing and walking: 28 distinct cells per character. Packing just those into a
1536 x 1280 `atlas-companion.png` comes to about 8.6 MB for the six (against 34.6 MB), and a character's decoded image
in memory drops from 42 MB to 8 MB. This is not built yet: it needs a render step, a manifest entry and a small
`Art.cs` change. It is the largest saving available.

`source-3x8.png` and `docs/art/character-rig-v0.3/<id>-contact.png` (about 17 MB together) are derived from the rig and
the approved art, and `render.mjs` produces the same bytes every time. Commit them when a rig or its art changes so a
reviewer can look at them, not on every regeneration that changes nothing.

## Genuine versus provisional

- **Ozo and Claude:** the owner's pack v0.2 frames. Legs and arms visibly move through contact, passing and recoil
  poses. The pack ships the left (SW) and north-west clips as mirrored copies of the right ones, baked into the atlas; the
  validator records this. The companion never mirrors at run time.
- **ChatGPT, Gemini, Grok, Qwen, Meta, Sys:** pack v0.3 (`docs/CHARACTER-RIG-PIPELINE.md`). Every pixel comes from the
  approved still; parts (head, torso, arms, legs, Grok's cape) are cut out and moved about pivots over eight frames. This
  is genuine articulation, deterministic and reproducible, but the source art is a single front-facing picture, so the
  result is a front-view cut-out walk (since walk v2: foot lifts, 3 px bob, lean and a yaw squash; see docs/ANIMATION-ASSETS-NEEDED.md), not a convincing three-quarter walk. The left and
  right clips are separate renders, and their difference is mostly in the lean. Frame strip for all eight:
  `walk-cycles-all-eight.png` (see the overnight report for its location). Judge it by eye before calling it finished; the
  exact art that would replace it is listed in `docs/ANIMATION-ASSETS-NEEDED.md`.
- Nothing is ever a bounced, tilted or glided still. A character with no valid walk clips stands in its idle loop and is
  labelled "Not yet animated". `stillsMayGlide` (off by default) is the owner's explicit opt-in.

## The companion's rules (unchanged, now tested)

The rules from `desktop-companion/README.md` still hold: Ozo is always there and clickable; the others appear only while
their real activity is reported, and waiting is distinguished from working; no new network calls, credentials or
permissions. The walking policy lives in `desktop-companion/src/Core/WalkPolicy.cs` so it can be unit tested:

- `CanWalk`: not floating, not reduced motion, and real walk frames (or the glide opt-in).
- `MayAdvance`: a character moves only while shown and the companion is not paused (Resolve, games, full screen, locked,
  hidden by the owner).
- `Range`: the stroll span in physical pixels on a monitor's floor (half a character kept inside the ends) or a window's
  top edge, limited near home without free roam; never inverted. Positions are physical pixels, so per-monitor DPI and
  joined monitors give the same maths.
- `Walker.Step` (`Motion.cs`): walks to a target inside the range, faces the direction of travel, turns at the ends, and
  clamps a target back inside if the surface shrinks (window resized, monitor removed).

Tests: `desktop-companion/tests/AnimationTests.cs` (policy, DPI and monitor ranges, paused or hidden means no movement,
edge turning, and the real art of all eight characters read through the companion's own reader) and the existing motion,
layout, world and pause tests. Run `powershell -ExecutionPolicy Bypass -File desktop-companion\test.ps1`; the runner takes
`--only=<regex>` and `--skip=<regex>` after the repository path.

## Adding a character

1. Add the character to `src/lib/mission/characters/cast.ts` and `manifest.ts`, and to the companion's `Cast`.
2. Put approved art in place, then either supply drawn clips as a pack v0.2-style atlas (`idle_front`, `stand_SE/SW`,
   `walk_SE/SW`, ideally the NE/NW views, 256 x 256 frames, ground point (128, 244), one duration per frame) or add a rig
   in `scripts/character-rig/rigs/<id>.json` and render it (`npm run rig:render`, `rig:qc`, `rig:office`).
3. List it in `public/characters/v0.3/manifest.json` (or v0.2) and add the id to `CHARACTERS` in the validator.
4. Run `npm run anim:validate`, `npm run test:rig`, the companion tests and `build.ps1`. Nothing else in the companion
   needs editing: `build.ps1` copies every `v0.3/<id>/atlas.json` it finds.

## Known intermittent test: worker cancel timing

`workers/desktop/worker.test.ts`, "a cancel lands within a couple of seconds even when the worker has used up its log,
heartbeat and start allowances" (test 1006 in `test:mission`) is a reproducible, load-sensitive intermittent, unrelated to
the animation work. Run on its own on a quiet machine it passed 12 of 12 times. With eight busy-loop processes and six
copies of the test running at once it failed 6 of 18 times in one batch (always at the assertion that the worker said
"Stopping t-demo1 (cancelled)", although the tool had been killed) and, in a heavier batch, failed with "timed out
waiting for the stub to start". The cause is not verified (the log line missing while the process is already dead
points to an ordering race that load exposes). The assertions are unchanged.

## Physical companion acceptance (owner only, NOT RUN)

- Begin with fresh settings and confirm the characters stay put until **Allow walking** is selected.
- With walking enabled, cross between mixed-DPI displays. Check foot placement and that the pointer still selects the character.
- Enter and leave fullscreen, then repeat with Resolve in front. Check the configured pause behaviour and resume without a jump.
- Turn walking off, exit from the tray and confirm all character windows and the companion process have closed. Reopen only when intended and verify the saved choice.
