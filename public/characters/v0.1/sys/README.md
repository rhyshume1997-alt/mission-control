# Sys runtime frames (provisional)

Made on 6 December 2026 by `scripts/convert-sys-frames.mjs` from the owner's animation reference sheet,
`docs/art/sys/sys-animation-reference-pack.webp`, which is kept unchanged so the frames can be regenerated.

| Strip | Frames | Cell | Source row |
|---|---|---|---|
| `sys-idle.png` | 6 | 138 × 138 | Idle (breathing loop), scaled to 0.919 so the cap matches the walk |
| `sys-walk.png` | 6 | 138 × 138 | Walk cycle, original size |
| `sys-patrol.png` | 6 | 138 × 138 | Patrol cycle, original size |

How they were made: each frame cut out of its panel, the background removed only where it is reachable from outside
the figure (eyes and highlights stay), edge pixels given partial transparency with the white removed, title bars
dropped, and every frame placed on one cell with one ground line (y = 132) and the head's centre on the middle. No
frame is stretched; rows are only ever made smaller, as a whole.

Known limits, for the owner to judge before these are used in the office:

- The sheet draws the idle pose (front view) taller than the walk (three-quarter view). With the caps matched, Sys
  stands about 15% taller when he stops walking.
- Faint traces of the sheet's ground shadows remain under some walk frames on dark floors.
- Frames are about 100 px tall at source, so on large screens they are softer than the other characters' 256 px art.
- Not converted: blink (head close-ups at another scale) and the scanner row (drawn smaller than the walk, so it would
  need enlarging). Both stay as reference art.
