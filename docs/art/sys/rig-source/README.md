# Sys rig sources (derived from approved art)

`sys-front.png` and `sys-back.png` are Sys's front and back turnarounds cut out of his approved character reference,
`../sys-character-reference-pack.webp` (unchanged), for the cut-out rig (`scripts/character-rig/rigs/sys.json`). They are
not new artwork: every pixel comes from the sheet, cut out, keyed and scaled down. Nothing was drawn or generated.

Made on 7 December 2026 by `scripts/character-rig/sys-sources.mjs`. Node has no WebP reader, so the sheet was first
decoded to PNG with Windows' own imaging component (WIC, through PowerShell's `PresentationCore` `BitmapDecoder` and
`PngBitmapEncoder`); headless Chrome, as `scripts/character-frames.mjs` uses, would do equally.

| File | Sheet box (x, y, w, h) | Scale | SHA-256 |
|---|---|---|---|
| `sys-front.png` | 420, 172, 220 x 280 | 0.8044 | `166553de080963d65b56223656a3676b26d0a2341844c3d34f464852f5b1e6b7` |
| `sys-back.png` | 850, 172, 205 x 280 | 0.8074 | `d6eaea115fded577ce866b7cab22ace16e7cad20680a1d3df1d7b853cac1d1ef` |

Decoded sheet pixels (RGBA, 1448 x 1086): SHA-256 `9228029dbb5d3cff7c6063b25f1fe031e5d21f43d8e564cf244797a237d916f2`.

Steps: crop the turnaround panel; remove the light background by a flood from the crop's edges (so enclosed light
details, the eyes and the SECURITY patch, stay) with edge pixels un-blended from the background; remove the ground shadow
and the floor showing between the boots (light, unsaturated pixels in the bottom sixth that touch the background);
keep only the largest piece (drops the panel's header line); scale by area averaging so the figure is 218 px tall (the
v0.2 Ozo and Claude standing frames average 217.5 px); place the feet on row 243 and centre the figure on x 128.

The existing v0.1 Sys frames (`public/characters/v0.1/sys/`) are unchanged and still used where they were.
