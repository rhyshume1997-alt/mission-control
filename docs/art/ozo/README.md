# Ozo: directional sprite sheet, draft 1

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
