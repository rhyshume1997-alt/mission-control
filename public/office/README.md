# Office artwork overrides

The office furniture and room are drawn in code as provisional artwork (`src/components/mission/characters/office-art.tsx`).
To replace any piece with finished artwork, put the file in this folder and list it in `art.json`:

```json
{
  "claude": { "src": "/office/claude-workshop.png" },
  "room": { "src": "/office/room.webp" }
}
```

Keys: `room`, `ozo`, `claude`, `chatgpt`, `gemini`, `qwen`, `meta`, `grok`, `collab`, `approvals`, `lounge`.

Rules for a replacement piece:

- Transparent PNG, WebP or SVG. Draw it front-on with its top surface showing, like the provisional pieces.
- Its floor contact point is the **bottom centre** of the image. Leave no empty space below the feet of the furniture.
- Its width on screen comes from `pieceWidth` in `src/lib/mission/characters/office-layout.ts`; the image's own aspect ratio sets its height.
- The room image covers the whole 16:10 room; the wall should end about 30% of the way down.
- Live effects (lit screens, blinking rack lights, the approvals badge) belong to the built-in pieces. A replacement image is static unless it is a sprite sheet added through the character pack.

## Isometric prototype: placeholder art

The isometric office (`/office?renderer=iso`, or the Character lab's Renderer menu) is a prototype. **Everything in its
room is provisional placeholder art**, drawn procedurally in code as plain isometric boxes in the colours above
(`src/components/mission/characters/office-iso.tsx`, functions `drawShell`, `drawPiece`, `desk`, `monitor`, `chair`,
`books`, `plant`): floor tiles, walls, windows, sign, desks, monitors, chairs, server racks, bookcase, planning board,
easel, sofa, table, approvals kiosk and plants. `art.json` does not apply to it yet.

- Each piece stands on exactly the floor cells the simulation treats as blocked, so finished artwork for a piece must
  fit that footprint (`pieceBox` in `src/lib/mission/characters/office-iso.ts`).
- The projection is 2:1 isometric: one floor tile is twice as wide as it is high on screen.
- Ozo and Claude are drawn from the owner's animation pack v0.2 (`public/characters/v0.2/`, see
  docs/ANIMATION-PACK-V0.2.md): walking and standing in four directions, and at their desks sitting down, seated,
  typing (only while a recorded task of theirs runs) and standing up, facing the desk from behind (north-east or
  north-west). Seated, they sit where their frames' hands reach the desk (`reachSeat`), on the office's own chair
  drawn there: the seat under them and the backrest as a separate object sorted in front of them. Finished chair
  artwork needs the same split (seat and backrest as two pieces). Until a pack atlas has loaded, or if it cannot,
  they fall back to v0.1, with the v0.1 chair at the station.
- Everyone else uses v0.1: directional frame strips where they exist (docs/ASSET-PIPELINE.md), otherwise one view,
  mirrored for left, so one walking away from the viewer still shows its front. Seated characters without sitting
  frames are their picture with the legs hidden at seat height. Someone resting, asleep or not connected on a sofa
  seat is drawn that way, sitting on the cushions (`sofaSeat`), never standing inside the sofa; the pack has no sofa
  clip, so Ozo and Claude use v0.1 there too.
- The approvals station is a counter across its whole footprint, with its terminal at the end where the queue starts,
  so the first in line stands at it. Finished artwork should keep the terminal at that end.
- Live effects come only from real records: lit and labelled desk screens (working on a recorded task, available,
  disconnected, not connected), rack lights while inference really runs, the approvals badge count.
