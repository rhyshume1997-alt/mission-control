# Sys runtime frames (provisional)

Made on 6 December 2026 by `scripts/convert-sys-frames.mjs` from the owner's animation reference sheet,
`docs/art/sys/sys-animation-reference-pack.webp`, which is kept unchanged so the frames can be regenerated.

| Strip | Frames | Cell | Source row |
|---|---|---|---|
| `sys-idle.png` | 6 | 136 × 136 | Idle (breathing loop), scaled to 0.919 so the cap matches the walk |
| `sys-walk.png` | 6 | 136 × 136 | Walk cycle, original size |
| `sys-patrol.png` | 6 | 136 × 136 | Patrol cycle, original size |

How they were made: each frame cut out of its panel, the background removed only where it is reachable from outside
the figure (eyes and highlights stay), edge pixels given partial transparency with the white removed, title bars
dropped, and every frame placed on one cell with one ground line (y = 130) and the head's centre on the middle. No
frame is stretched; rows are only ever made smaller, as a whole.

Known limits, for the owner to judge before these are used in the office:

- The sheet draws the idle pose (front view) taller than the walk (three-quarter view). With the caps matched, Sys
  stands about 20% taller (115 against 97 px) when he stops walking.
- The sheet's ground shadows and the gaps between the legs are enclosed by the figure, so the outside fill cannot
  reach them; in the bottom fifth of each frame only, light, unsaturated pixels are removed as well. Checked on the
  office's brown floor: no shadow patches remain. The frames therefore carry no shadow; the office does not draw one for any character yet.
- Frames are about 100 px tall at source, so on large screens they are softer than the other characters' 256 px art.
- Not converted: blink (head close-ups at another scale) and the scanner row (drawn smaller than the walk, so it would
  need enlarging). Both stay as reference art.
