# Ozo: directional sprite sheets

Two reference sheets, both stored unchanged. The owner's sheet 2 is used wherever it fits the office; draft 1 remains
for sitting down and typing at the console, and as the fallback for walking.

## Owner sheet 2

| File | What it is |
|---|---|
| `ozo-sprite-sheet-owner-2.png` | Supplied by the owner, 7 December 2026. 1774 × 887. SHA-256 `8c1b7cbdd18ede4d778102f5d90d09bdab9bef8c5495c30dfdc3c95da76e1823`. Magenta background, not a grid: 7 rows of frames about 95 to 115 px tall. |
| `ozo-frames-owner-2.json` | The segmentation spec (docs/ASSET-PIPELINE.md). |

What segmentation found (`docs/evidence/ozo-frames-owner-2-segments.png`, numbered row.frame), checked by eye:

- Row 1, 16 frames: 1 to 7 walking nearly front-on (the head turns during them); 8 to 16 walking three-quarter front
  facing the viewer's **left**. Frames 8 to 16 loop cleanly (16 back to 8 is as close as neighbouring frames).
- Row 2, 16: 1 to 7 front walk; 8 to 16 three-quarter back walk facing the viewer's right.
- Row 3, 16: 1 to 7 back walk; 8 to 16 front idle (breathing, scarf moving).
- Row 4, 14: 1 to 6 turning and sitting down on a drawn office chair; 7 to 14 typing at a drawn desk and laptop,
  facing the viewer.
- Row 5, 12: at a desk (typing at a monitor, a glowing holographic screen, a lightbulb idea, celebrating at the desk),
  then 8 to 10 celebrating standing (jumping, arms up), 11 and 12 standing.
- Row 6, 13: "!" alert, frustrated (scribble), "?" thinking, magnifier, reading a book, reading a tablet, holding a
  slice, two at a small desk, asleep at a desk ("zzz"), a yawn, two standing.
- Row 7, 10: coffee mug (three), snack, laptop, wrench, gear, carrying a box, holographic tablet, thumbs up.

**Used** (into `public/characters/v0.1/ozo/owner-2/`, cell 160 × 128, ground point (80, 122): the pack's ground share
of the cell height, 122/128 = 244/256, with width to spare for an "!" or "?" beside the head):

| State | Direction | Frames |
|---|---|---|
| walk | south-east | row 1, 8 to 16, mirrored (drawn facing left), 90 ms |
| walk | north-east | row 2, 8 to 16, 90 ms |
| idle | south-east | row 3, 8 to 16, 160 ms (the office only; the flat office keeps his own idle) |
| celebrate | south-east | row 5, 8 to 10, 180 ms |
| task (a task arrives) | south-east | row 6, 1 ("!") |
| frustrated | south-east | row 6, 2 |
| think, wait | south-east | row 6, 3 ("?") |

Not used, for later (props and poses): the straight front and back walks (the office walks on diagonals only); sitting
down and typing (row 4) and everything at a desk (rows 5 and 6), because they draw their own chair and desk and face
the viewer, while his console has him facing north-west with the office's own chair; asleep at a desk (he sleeps on
the sofa); magnifier, book, tablet, slice, yawn; all of row 7.

**Crispness:** scale 1, so every pixel is the sheet's own (no resampling). Figures are 93 to 100 px tall against
102.5 px for his still at this cell size, so he is about 4% smaller while walking and standing than in the still.
The office draws a character's cell at about 1.15 floor tiles tall; at 1920 × 1080 that shrinks the frames, which
stays sharp. On a high-density screen, or zoomed in, they are enlarged and look softer than the 256 px draft-1 frames.

Converted 7 December 2026 with
`node scripts/character-frames.mjs docs/art/ozo/ozo-frames-owner-2.json --write --check docs/evidence/ozo-frames-owner-2-check.png --preview docs/evidence/ozo-frames-owner-2-preview.png --segments docs/evidence/ozo-frames-owner-2-segments.png`.
Every frame passed the checks.

## Draft 1

| File | What it is |
|---|---|
| `ozo-sprite-sheet-draft-1.png` | The reference sheet, stored unchanged. 2048 × 768, RGB. SHA-256 `10179166e0ab176f1ace892ab0c89d8f01e099fc3099c0b79626456cc187af9c`. |
| `ozo-frames-draft-1.json` | The pipeline spec that cuts it into frames (docs/ASSET-PIPELINE.md). |

**Source:** generated in the owner's ChatGPT from `ozo.png` (Ozo's approved still), 7 December 2026, draft 1. The owner
approved downloading it. **Awaiting the owner's look**: everything made from it is provisional.

**Layout:** 8 columns × 3 rows of 256 × 256 cells on a flat magenta background (slightly darker towards the bottom),
no labels.

- Row 1: walk, 8 frames, south-east (three-quarter front, facing the viewer's right).
- Row 2: walk, 8 frames, north-east (three-quarter back, facing the viewer's right).
- Row 3: sit down, north-east (frames 1 to 4); seated typing, north-east (frames 5 to 8), drawn without a chair, so the
  office's chair goes under him.

**Converted** on 7 December 2026 with
`node scripts/character-frames.mjs docs/art/ozo/ozo-frames-draft-1.json --write --check docs/evidence/ozo-frames-draft-1-check.png --preview docs/evidence/ozo-frames-draft-1-preview.png`
into `public/characters/v0.1/ozo/` (`ozo-walk-se.png`, `ozo-walk-ne.png`, `ozo-sit-ne.png`, `ozo-type-ne.png`, 256 px
cells, ground point (128, 244)). Every frame passed the pipeline's checks: feet on the ground line, head on the centre
line, nothing cut off, no magenta left.

What the numbers say about the drawing (from the pipeline's report):

- The feet were not on one line in the sheet: walk south-east rows 235 to 236, walk north-east 232 to 236, sit 234 to
  236. Each frame is moved onto the ground line by its own lowest solid pixels.
- Figure heights: walk 205 to 218 px (the raised-knee frames are taller), sit 219 falling to 194, typing 194 in every
  frame. Ozo's still is 205 px tall, so no scaling was needed.
- Head positions drift by up to about 2 px within a strip in the sheet; alignment removes that.

Known limits, for the owner to judge:

- Ozo's existing still and idle loop stand about 9 px higher in their cell than the pack's ground point (feet on row
  234 rather than 243) and its head about 17 px left of the centre line (by the pipeline's own head measure). The new frames follow the pack's ground point exactly, so when
  Ozo stops walking and changes to his still he shifts by that much. Re-centring the still (or a standing frame from
  this sheet) would remove the jump.
- There is no south-east sit or typing view, so if Ozo ever sat facing the viewer the office would use the north-east
  frames. At his console he faces north-west (the north-east frames mirrored), which is the drawn view.
- No idle, turn or stand-up frames: standing up plays the sit-down frames in reverse.

## Evidence (fixture data only, provisional frames)

Captured 7 December 2026 with headless Chrome 158.0.8127.108 through Playwright against the dev server (`vite dev`
with `VITE_AUTH_ENABLED=false` and an empty temporary data directory), in the Character lab. **Simulated situations
only, no real records.**

- `docs/evidence/ozo-frames-draft-1-check.png`: the pipeline's check sheet (half size): every frame, then mirrored on
  the office floor colour, ground line in red.
- `docs/evidence/ozo-frames-draft-1-preview.png`: animated PNG (half size) playing each strip as drawn, then mirrored.
- `docs/evidence/ozo-lab-iso-frames-2026-12-07.png`: the lab's "Isometric frames" panel, all four views.
- `docs/evidence/office-iso-ozo-typing-1920-2026-12-07.png` and `office-iso-ozo-typing-closeup-2026-12-07.png`: the
  isometric office at 1920 × 1080, lab situation "Ozo on a simulated task": Ozo seated at his console, typing frames
  mirrored to face it (north-west), name tag "Working".
- `docs/evidence/office-iso-ozo-walking-sw-2026-12-07.png` and `office-iso-ozo-walking-nw-2026-12-07.png`: Ozo on an
  idle stroll ("everyone available", 8× time), mid-step, walking south-west (south-east frames mirrored) and
  north-west (north-east frames mirrored).
