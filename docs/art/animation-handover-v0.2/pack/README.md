# Mission Control Animation Handover v0.2

## Use this pack immediately, but do not label the cast finished

Two characters have newly generated directional motion art: Ozo and Claude. Seven characters have original standees and legacy idle animation. Sys has existing provisional artwork already in the repository. The complete cast of eight is described by the manifest. The other five characters still need authored directional and seated cycles. This pack does not fake walk animation by moving or bouncing a still image.

All newly extracted frames are 256 × 256 RGBA with a ground anchor at (128, 244). The magenta backing was removed, and each frame was aligned vertically without resizing individual poses. The current art is provisional. Inspect it at the intended display size before replacing production assets. Mirrored directions may reverse asymmetric costume details.

## Files

- `Preview.html`: local, offline viewer; select a character and animation. Extract the ZIP first. No model or network calls are made.
- `manifest.json`: clip lists, explicit quality, frame durations, loop flags, anchors and gaps for all eight characters.
- `characters/<id>/atlas.json` and `atlas.png`: standard PixiJS spritesheet metadata and RGBA atlas; separate strips and individual frames are also provided. The atlas frame names are namespaced by animation, e.g. `walk_SE/00`.
- `characters/<id>/clips/<animation>/preview.gif`: animation previews on a sage background. PNGs have transparency.
- `characters/<id>/approved-reference.png`: original source design. The `meta` ID is Muse.
- `characters/<id>/poses`: legacy still reactions, not animation loops.
- `characters/<id>/directional-source.png`: generated unkeyed 3 × 8 source for Ozo and Claude.
- `frame-qc.json`: measured extraction bounds and alignment shifts.
- `sources/`: original cast stills and Ozo's expanded pose reference; not runtime atlases.
- `Extract Sprite Sheet.py`: reusable extraction utility for subsequent 2048 × 768, 3 × 8 magenta sheets. Python dependencies: Pillow, numpy, scipy.

## Claude Code integration contract

1. Inspect the current PixiJS office branch and current `public/characters/v0.1/` manifest. Preserve existing assets, including Sys. Add the new bundle under a versioned asset directory instead of changing the stable asset version in place. Use the application asset path convention, not machine-specific paths.
2. Use the metadata as the source of frame timing and anchor coordinates. Each atlas is independently loadable; lazy-load characters and do not load source reference artwork at runtime. A strip is a one-row sequence of 256 px frames. Individual PNGs are also included for inspection or a non-Pixi renderer.
3. For a PixiJS spritesheet, load `atlas.json` with `Assets.load()`, and create an `AnimatedSprite` from `sheet.animations[clip]`. Set `anchor.set(0.5, 244/256)`, `loop` from metadata, and `animationSpeed` from the duration (or use per-frame timed textures with `time` in ms). Set `autoUpdate` appropriately for the app's shared ticker. Destroy textures only when no sprites reference them. Ground placement and scale must be separate from the artwork.
4. The isometric path determines the direction. For a screen-space delta, right/down → SE, right/up → NE, left/down → SW, left/up → NW. Use hysteresis near tile boundaries. `walk_*` loops whilst actual position changes. On arrival use `stand_*`. `sit_NE/NW` plays once, then `seated_NE/NW`; `type_NE/NW` loops only for genuine active work; `standup_NE/NW` reverses the sit transition once. For a workstation use the available rear facing orientation. Do not advance a task or fabricate activity based on animation completion. Keep the desk, chair and screens as independent office objects, and handle correct depth occlusion.
5. Use stable task IDs, prevent duplicate one-shot animations on polling, and cancel outdated transitions immediately on stop, disconnect or changed task state. Idle strolls represent simulated movement, not execution. Keep task state, approval and offline indicators independent of animation. Do not expose private task contents on workstation screens by default.
6. For missing directional clips, preserve a static fallback while the pathfinding moves the character. Do not call that a completed walk cycle. Existing procedural idle loops are identified in metadata. Prefer original approved stills when provisional generated art changes character identity.
7. Test actual sprite playback in both office and Windows companion. Verify frame timing, no residual backing, no cropping, left/right symmetry, contact transitions, feet on floor, desk occlusion, interruptions and reduced-motion mode. Benchmark the representative eight-character scene on desktop and tablet before deciding production settings.
8. Existing Sys files are in the repository at commit `c4df38e`: `public/characters/v0.1/sys/sys-still.png`, `sys-walk.png`, `sys-patrol.png`, and `README.md`. Keep their original dimensions and anchors. Do not apply the 256 px convention to those files without conversion and review. The ZIP deliberately does not contain a guessed replacement for Sys.

## Remaining art queue

Create one 2048 × 768 source per missing character with 8 columns, 3 rows, 256 px cells. Pure saturated magenta backdrop; no props, text, labels, separators, background shadows or crossing cells. Match that character's approved reference. Row 1: eight front three-quarter southeast walking frames. Row 2: eight rear three-quarter northeast walking frames. Row 3: four frames sitting down, then four seated typing frames facing northeast. Character feet and ground coordinate consistent. Review the leg and arm gait visually and compare with the approved still. Derive mirrored west-facing clips only where appropriate. Generate independent west-facing art later if asymmetry matters. Next add bespoke idle, blink, thinking, handoff, celebration, frustration, sleep and other interactions. The reference artwork for these actions is not itself a completed animation. Use real motion artwork rather than CSS bounce as a substitute for limb articulation.

## Status and limitations

Ozo and Claude: provisional authored walk and work sequences, plus legacy idle/pose material. Two directions are mirrored, and standing up is the reversed sit. The source sequences were extracted and inspected as contact sheets, not accepted in a running office. Generated frames vary subtly, so an animation quality pass remains necessary.

ChatGPT, Gemini, Grok, Qwen and Muse: legacy approved designs and idle loops only; no new validated directional motion supplied. Sys: existing repository art only. No complete all-character animation library is claimed. The rejected combined roster atlas is intentionally excluded because several identities changed. The user requested completion; the remaining missing artwork cannot be represented as finished by substituting unrelated designs.
