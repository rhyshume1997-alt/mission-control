# Sys runtime frames (provisional)

Made on 6 December 2026 by `scripts/convert-sys-frames.mjs` from the owner's animation reference sheet,
`docs/art/sys/sys-animation-reference-pack.webp`, which is kept unchanged so the frames can be regenerated.

| File | Frames | Cell | Source |
|---|---|---|---|
| `sys-walk.png` | 6 | 118 × 118 | Walk cycle, original size. Used in the office for walking |
| `sys-patrol.png` | 6 | 118 × 118 | Patrol cycle, original size. Converted, not used in the office yet |
| `sys-still.png` | 1 | 118 × 118 | Walk frame 6 (the narrowest stance), used for standing, the profile and reduced motion |

How they were made: each frame cut out of its panel, the background removed where it is reachable from outside the
figure (eyes and highlights stay), edge pixels given partial transparency with the white removed, title bars dropped,
and every frame placed on one cell with one ground line (y = 112) and the head's centre on the middle. The cell is
sized so the tallest walk frame fills the same share of it as the other characters fill theirs. No frame is stretched.

The sheet's ground shadows and the gaps between the legs are enclosed by the figure, so the outside fill cannot reach
them; in the bottom fifth of each frame only, light, unsaturated pixels are removed as well. Checked on the office's
brown floor: no shadow patches remain. The frames carry no shadow; the office draws its own soft shadow under every character.

Known limits, for the owner to judge:

- The idle row is not used. The sheet draws it front-on and about 20% taller than the walk (115 against 97 px once the
  caps match), so Sys would grow every time he stopped. Standing is a single walk frame until a consistent idle exists.
- Frames are about 100 px tall at source, so on large screens Sys is softer than the other characters' 256 px art.
- Not converted: blink (head close-ups at another scale) and the scanner row (drawn smaller than the walk, so it would
  need enlarging). Both stay as reference art.
