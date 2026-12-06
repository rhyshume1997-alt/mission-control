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
