# Character asset pipeline

How a reference sheet of drawn frames becomes runtime frame strips in the character pack, for the isometric office
first (`/office?renderer=iso`). Added 7 December 2026. No new dependencies: PNG is read and written in plain Node
(`node:zlib`), and the image work is plain arrays.

## Command

```bash
node scripts/character-frames.mjs <spec.json> [--write] [--check <png>] [--preview <png>] [--segments <png>] [--manifest <json>] [--allow-problems]
```

- Without `--write`: processes every frame, checks it and prints a JSON report. Nothing in the pack changes.
- `--write`: writes the strips to the spec's `outDir` and adds them to `public/characters/v0.1/manifest.json` (or
  `--manifest`). The whole manifest is validated before anything is written. If any frame fails a check, nothing is
  written unless `--allow-problems` is given.
- `--check <png>`: a check sheet at half size: every frame on a chequerboard, then mirrored (as the office shows
  west-facing headings) on the office floor colour, with the ground line in red.
- `--preview <png>`: a small animated PNG (half size) playing every strip once as drawn and once mirrored.
- `--segments <png>`: for a segmented sheet (below), the sheet at half size with every frame found outlined and
  numbered "row.frame", the numbers a `run` uses. The report also lists how many frames each row has.
- Sheets in PNG are read directly. WebP or JPEG sheets are decoded in headless Chrome through Playwright, as Sys's
  frames were (`BENCH_CHANNEL=chrome` uses the installed Chrome).

Example, Ozo's first draft sheet:

```bash
node scripts/character-frames.mjs docs/art/ozo/ozo-frames-draft-1.json --write \
  --check docs/evidence/ozo-frames-draft-1-check.png --preview docs/evidence/ozo-frames-draft-1-preview.png
```

Running it again with the same sheet and spec gives the same files, byte for byte.

## Spec

A small JSON file kept next to the sheet. Checked by `pipelineSpecSchema` in
`src/lib/mission/characters/frame-pipeline.ts`; a mistake is reported in plain words before any image work.

```json
{
  "character": "ozo",
  "sheet": "docs/art/ozo/ozo-sprite-sheet-draft-1.png",
  "outDir": "public/characters/v0.1/ozo",
  "cell": [256, 256],
  "ground": [128, 244],
  "background": { "mode": "chroma", "colour": "#ff00ff", "threshold": [0.12, 0.85], "defringe": 2 },
  "anchor": "head",
  "scale": 1,
  "minPiece": 40,
  "kind": "draft 1, provisional: awaiting the owner's look",
  "states": {
    "walk": {
      "loop": true,
      "durationMs": 100,
      "directions": {
        "se": { "grid": { "x": 0, "y": 0, "width": 256, "height": 256, "count": 8 } },
        "ne": { "grid": { "x": 0, "y": 256, "width": 256, "height": 256, "count": 8 } }
      }
    },
    "sit": { "loop": false, "durationMs": [130, 130, 130, 160], "directions": { "ne": { "frames": [[0, 512, 256, 256], [256, 512, 256, 256], [512, 512, 256, 256], [768, 512, 256, 256]] } } }
  }
}
```

| Field | Meaning |
|---|---|
| `character` | One of the eight character ids. |
| `sheet` | The reference sheet, relative to the repository. Kept unchanged so the frames can be made again. |
| `outDir` | Where strips go; must be inside `public/characters/<version>/`. Strips are named `<character>-<state>-<direction>.png`. |
| `cell`, `ground` | The output cell and the ground point. Defaults: 256 × 256 and (128, 244), the pack's own values. |
| `background` | `chroma` for a saturated key colour (magenta, green): transparency from how strongly a pixel shows the key's own channels, which keeps dark, blue and light parts of the figure. `threshold` is the share of the background's key strength below which a pixel is solid and above which it is background. `defringe` is how many pixels in from the edge the key's spill is removed. `distance` for a flat light or dark background (`colour` or `auto`, `tolerance`, `softness`, and `connected`: only remove background reachable from the frame's edge, as for Sys). `none` for sheets that are already transparent. |
| `anchor` | What stays on the vertical line through the ground point: `head` (the top 35% of the figure, steady while legs swing; the default), `box` or `feet`. |
| `scale` | One factor for every frame. 1 keeps the sheet's pixels; use it only when a sheet is drawn at another size than the still. |
| `minPiece` | Separate pieces smaller than this many pixels are dropped as specks. |
| `kind` | Written to each manifest entry; the Character lab shows it. Say whether the frames are provisional. |
| `states.<state>` | `loop`, `durationMs` (one number for every frame, or one per frame) and `directions`. |
| `directions` | Only `se` (south-east: three-quarter front, facing the viewer's right) and `ne` (north-east: three-quarter back, facing the viewer's right). South-west and north-west are these mirrored by the renderer, so they are never drawn or listed; the spec refuses them. Each is either a `grid` (`x`, `y`, `width`, `height`, `count`, optional `columns`, `gapX`, `gapY`) or a list of `frames` boxes `[x, y, width, height]`, in playing order. |

## The animation pack's sheet format (3 × 8)

The owner's animation pack v0.2 defines the format for the characters still missing directional art ("Remaining art
queue" in `docs/art/animation-handover-v0.2/pack/README.md`): one 2048 × 768 sheet per character, 8 columns × 3 rows
of 256 px cells on pure magenta. Row 1: eight south-east walking frames. Row 2: eight north-east walking frames.
Row 3: four frames sitting down, then four seated typing, facing north-east. `docs/art/three-by-eight-template.json`
is the spec for exactly that layout, with the pack's timings (walk 110 ms, sit 125 ms, typing 140 ms): copy it next to
the sheet and change `character`, `sheet`, `outDir` and `kind`. A test converts a synthetic sheet in that format with
it. Ozo's draft 1 was already in this format. The pack's own Python script is kept only as a record; this pipeline
needs nothing beyond Node.

## Sheets that are not a grid: segmentation

Some sheets have frames of different sizes at uneven spacing (the owner's second Ozo sheet). Add `segment` to the spec
and name frames by `run` instead of boxes:

```json
"segment": { "alpha": 64, "minFrame": 1500, "attach": 24, "join": 3 },
"states": {
  "walk": { "loop": true, "durationMs": 90, "directions": {
    "se": { "run": { "row": 1, "from": 8, "to": 16, "mirror": true } },
    "ne": { "run": { "row": 2, "from": 8, "to": 16 } } } }
}
```

1. The whole sheet is keyed as below, then split into separate pieces (pixels with alpha of `alpha` or more; fainter
   edge pixels join the piece they touch).
2. Pieces of `minFrame` pixels or more are frames. Two of them in one column no more than `join` pixels apart are one
   frame (a figure drawn in parts). Smaller pieces of `minPiece` or more within `attach` pixels of a frame join it (an
   "!", a "?", a "zzz", a lightbulb); the rest are dropped as specks.
3. Frames are grouped into rows by vertical overlap, rows top to bottom, frames left to right, both counted from 1.
4. A `run` takes frames `from` to `to` of a `row`; `reverse` plays them right to left, `mirror` flips them (for a run
   drawn facing the viewer's left). Each frame is cut out as its own pieces only, so a neighbour's arm reaching into its
   box is left out. The figure alone sets the feet and the anchor; attached pieces move with it.
5. A state may set its own `scale`. Grid and box specs are unchanged; one spec uses either boxes or runs, not both.

Run it first with `--segments` and no `--write`, and read the row numbers off the picture.

## What it does to each frame

The same method first used by hand for Sys (`scripts/convert-sys-frames.mjs`), made general:

1. **Cut** the frame's box out of the sheet.
2. **Remove the background** with soft edges. Each row's background colour is measured from that row's own left and
   right edges, so a background that darkens towards the bottom is handled. Edge pixels are un-blended from the
   background colour (no coloured halo); for chroma keys the key colour's spill is also taken out of the outer pixels.
3. **Keep the figure**: the largest connected piece and any sizeable piece touching it (a loose scarf end); specks and
   anything far away are dropped.
4. **Align**: the lowest solid pixels (alpha 128 or more) go on the row just above the ground line, and the anchor
   (normally the head's centre) on the ground point's vertical line. Offsets are whole pixels, so nothing is resampled
   unless `scale` asks for it. The report lists each figure's source size, feet row and anchor, so drift in the
   artwork can be judged by numbers.
5. **Check** every output frame: the right size; not empty; nothing touching the cell's top or sides (cut off); no
   solid pixel below the ground line; feet exactly on the ground line; anchor within a pixel of the ground point; and,
   for a chroma key, no pixel still showing the key colour.

Nothing is drawn or invented: the pipeline only cuts, cleans and aligns what the artwork contains.

## In the manifest

Strips go under `characters.<id>.states.<state>.directions.<se|ne>`, each with the usual animation fields (`frames`,
`frameSize`, `durationMs`, `loop`, `sheet`, `kind`). A state may have its own animation as before, directional
strips, or both; every strip of one state must share a frame size. The schema refuses `sw` and `nw`.

- **Isometric office**: `resolveIsoVisual` picks the strip for the heading's direction (mirrored for west-facing
  headings); if only the other direction exists it uses that (real frames, nearest view); otherwise exactly what the
  flat office would show: the still or nearest key pose, and for walking a plain still marked "frames missing". Never
  a bounced or rotated still. Reduced motion always shows the still.
- **Flat office and the lab's cards**: unchanged for a state with directional strips only; they keep their fallback.
- **Character lab**: each card says which isometric directions have frames ("south-east frames missing" and so on),
  and the "Isometric frames" panel plays every directional strip, mirrored views included.

## Tests

`src/lib/mission/characters/frame-pipeline.test.ts` (in `npm test`) builds a clearly synthetic sheet in the test
(flat shapes on a magenta background that darkens downwards, edges half blended, a stray speck, feet at different
heights) and checks: PNG and animated PNG round trips; the spec's refusals; keying, de-fringing and un-blending;
speck removal; ground and anchor alignment; determinism; the checks catching bad frames; merging into the real
manifest; the fallbacks; and that Ozo's committed strips pass every frame check. A second synthetic sheet, irregular
(uneven frames in two rows, an "!" beside a head, a figure in two parts, an arm reaching into the next frame's box, a
speck), checks segmentation, runs, mirroring and the spec's refusals. Both Ozo specs are re-run against their stored
sheets and must reproduce the committed strips byte for byte.

## Adding the next character

1. Put the sheet under `docs/art/<id>/` unchanged, with a README giving its source, date and SHA-256.
2. Write `docs/art/<id>/<id>-frames-<draft>.json`.
3. Run without `--write` and with `--check`; look at the check sheet and the report.
4. Run with `--write`, then `npm test`, and look at it in the Character lab and `/office?renderer=iso`.
5. Mark it provisional in `kind` until the owner has looked at it.

## Characters with only a still: the rig

For a character that has approved art but no drawn motion, `scripts/character-rig/` cuts the art into parts and
animates them (pack v0.3, rigged animation, labelled as such). See [CHARACTER-RIG-PIPELINE.md](CHARACTER-RIG-PIPELINE.md).
Drawn frames, when they exist, still come through this pipeline and replace the rigged clips.
