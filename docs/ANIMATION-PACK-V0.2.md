# Animation pack v0.2 in the isometric office

The owner's Mission Control Animation Handover v0.2 is stored unchanged in `docs/art/animation-handover-v0.2/` (see its
`ABOUT.md` and `pack/README.md`, which holds the integration contract). This page says what the office uses from it,
how, and what was checked. Added 7 December 2026. **The art is provisional**; nothing here labels the cast finished.

## Files

- `public/characters/v0.2/manifest.json` and `public/characters/v0.2/characters/<id>/atlas.json` + `atlas.png`
  (Ozo, Claude, ChatGPT, Gemini, Grok, Qwen, Muse): byte-for-byte copies of the pack's runtime files. A unit test
  compares every copy with the stored pack. `.gitattributes` turns off line-ending conversion for the folder.
- `public/characters/v0.1/` is unchanged by this (Sys's files included). Source reference art, the clip strips, the
  single frames and the pack's Python script are not copied and never loaded at runtime.

## What the office does

- **Who:** Ozo and Claude, the two characters with directional clips (`usesPack` in
  `src/lib/mission/characters/pack-v02.ts`). Everyone else keeps v0.1: their idle loop, a still marked "frames
  missing" while walking, and Sys his own frames.
- **Loading:** the isometric office fetches the pack's manifest when it starts, then loads each pack character's
  atlas on its own with PixiJS `Assets.load`. Until an atlas has arrived, or if it cannot be loaded, that character is
  drawn from v0.1 exactly as before. Textures stay in the PixiJS asset cache; closing the office does not destroy them.
- **Placement:** frames are 256 px, anchored at (128, 244) as the pack says; the office scales by the frame height and
  stands the anchor on the character's floor point, so placement and scale are the office's, not the artwork's.
- **Direction:** from the path on screen (right and down south-east, right and up north-east, left and down south-west,
  left and up north-west), measured over 0.15 tiles of travel with hysteresis (`nextHeading`): a path nearly straight
  up or across the screen keeps its previous half, so it does not flick between views.
- **Clips** (`nextMotion`, unit tested):
  - `walk_*` only while the position changes (with a 160 ms grace between simulation steps); `stand_*` on arrival,
    facing what the pose is about (the approvals station, the table).
  - At the character's own desk: `sit_*` once, then `seated_*`; `type_*` loops only while a recorded task of theirs
    runs at the station (the office's "Working" pose, which needs a live status with a task); when the task stops,
    seated at once. Leaving the desk plays `standup_*` once, then stands or walks: when a task ends and the character
    has somewhere to go, the simulation keeps it at the desk for the clip's length first (`World.standUp` in
    `office-sim.ts`, set by the office from `standUpHold`: at most 1.5 s of real time, never more than 30 s of
    simulation time). The task resuming or a disconnection cancels the wait at once.
  - Seated, the character is drawn where its hands reach the desk (`reachSeat` in `office-iso.ts`): the hand point of
    its `type_NE` frames (rightmost solid column, mean height; `PACK_REACH`, re-measured by a unit test) is read as a
    point at desk height, and the seat is moved so that point lands on the desk's near edge, between its ends. It never
    comes closer than the character's own floor radius, so it still sorts in front of the desk; Ozo sits there, so
    his hands fall about 0.03 tiles (a few pixels) short. The character moves to and from that seat over `sit_*` and
    `standup_*`. Its chair is drawn there: the seat under it, and the backrest as a separate object just behind it,
    sorted in front of the rear-facing sitter. The v0.1 chair at the station is drawn instead while the pack is not
    in use.
  - A workstation always uses the rear-facing views: north-east or north-west, whichever is towards the desk.
  - Walking cancels sitting or standing up at once. A disconnection sends the character walking to the sofa, which
    cancels any transition. Settled on the sofa (resting, asleep, not connected) the pack has no clip, so the v0.1
    seated drawing is used.
  - A clip the pack lacks gets a static stand-in (the standing frame for that direction, else another standing
    frame), never a moved still. Each character's button in the office carries `data-art` saying what is shown, for
    example `pack v0.2 walk_NE` or `pack v0.2 stand_SE (still: walk_SW frames missing)`.
  - Reduced motion: only `stand_*` and `seated_*`, no transitions.
- **Nothing is driven by animation:** a finished clip never advances anything; clips only follow the pose the office
  already derives from real statuses. Desk screens show only general wording ("Working on a recorded task"), never a
  task's contents.
- **Character lab:** the "Isometric frames" panel lists, per character, what the pack has and what the office does.

## Verified

**Fixture data only:** every capture is a Character lab situation with made-up statuses, not real records.

- **Unit tests** (`src/lib/mission/characters/pack-v02.test.ts`, in `npm test`): the v0.2 copies equal the stored
  pack byte for byte; the manifest validates and every clip's frames are in its atlas at 256 px on (128, 244);
  directions and hysteresis; walk, stand, sit, seated, type only with recorded work, stand up once; cancelling on
  walking or leaving for the sofa; reduced motion; clip timing; the static stand-in for a missing clip.
- **Running office**, 7 December 2026: `vite dev` with `VITE_AUTH_ENABLED=false` and an empty temporary data
  directory, the lab's office at `/lab?renderer=iso`, real time (1×), headless Chrome 158.0.8127.108 through Playwright,
  1920 × 1080 (and 1280 × 800 for the tablet view). Each character's `data-art` and pose were read every 50 ms
  (`docs/evidence/office-iso-pack-v02-timeline-2026-12-07.json`). What it showed:
  - Both atlases loaded and both characters were drawn from the pack (`stand_SE` while idle).
  - "Ozo on a simulated task": `sit_NW` once (about 0.5 s), then `type_NW`, facing his desk from behind. Back to
    "everyone available": `standup_NW` once (about 0.5 s), then `stand_NW`.
  - "Claude on a simulated task": the same, `sit_NW` then `type_NW`.
  - "Claude waiting for approval": `standup_NW`, then `walk_SE` all the way to the station, then `stand_SE` facing the
    counter on arrival. A stroll afterwards: `walk_NW`.
  - "Everyone disconnected" (second run): Ozo stopped typing at once and walked `walk_NE`, `walk_SE`, `walk_SW` to the
    sofa, then the v0.1 seated drawing there, asleep.
  - Reduced motion: only `stand_SE`, `stand_NW` and `seated_NW`; no walking or typing frames.
  - The walk previews recorded 20 screen grabs each, all different (the clip really plays).
  - No page errors. The console showed HTTP 401 and one 404 from the app's own requests in this test set-up (sign-in
    switched off, empty data), not from the pack's files.
- Evidence: `docs/evidence/office-iso-pack-v02-ozo-typing-1920-2026-12-07.png` (Ozo at his desk, "Working"),
  `office-iso-pack-v02-claude-approval-1920-2026-12-07.png` (Claude standing at the approvals station),
  `office-iso-pack-v02-mixed-tablet-1280-2026-12-07.png` (tablet, mixed situation),
  `office-iso-pack-v02-closeups-2026-12-07.png` (Ozo sitting down, typing, standing up; Claude walking south-east,
  typing; Ozo seated with reduced motion), and two animated PNGs, `office-iso-pack-v02-claude-walk-2026-12-07.png` and
  `office-iso-pack-v02-ozo-walk-2026-12-07.png` (the Ozo one from the second run, before the room shading changed).
  Animated PNG rather than GIF: it needs no encoder beyond the pipeline's own.

- **Re-captured after the seat, chair, stand-up and name tag changes (ef94d59), on 7 December at 14:20 UTC**, with
  the behaviour layer (`e0d4411`) in place: dev server (`vite dev`, sign-in off, empty temporary data directory),
  headless Chrome 158.0.8127.108 via Playwright, 1920 × 1080 (tablet shot 1280 × 800), the Character lab's simulated
  situations. **Fixture data only, no real records.** Seen, from the recorded timeline:
  - Ozo, given a simulated task: `sit_NW` then `type_NW` about 0.5 s later, seated on a visible chair with his hands
    at the desk. When the task ended: `standup_NW`, then `stand_NW` about 0.5 s later, before any walking.
  - Claude, sent to approvals from a task: `standup_NW` for about 0.5 s, then `walk_SE`, then `stand_SE` at the
    approvals station.
  - Disconnected mid-task: Ozo walks at once (`walk_NE`), with no stand-up, as designed (`office-sim.ts`).
  - The animated captures of each walk have 20 frames, all 20 different.
  - No page errors. One HTTP 401 from the app's own requests (sign-in off), not from the pack.
  - Evidence: `docs/evidence/living-office-fixture-2026-12-07/pack-recapture/` (Ozo working, Claude at approvals,
    the tablet shot, close-ups of sitting, typing, standing up and walking, Ozo seated with reduced motion, the two
    animated walks and `timeline.json`).
  - `npx vite build`: exit 0 on 7 December at 14:19 UTC.

## Not done, or limits

- The chair, desk and screens are the office's own placeholder objects. Reading the frames' hand point as a point at
  desk height is an assumption (the frames carry no depth), so the seat moves along the desk's end as well as towards
  it.
- Name tags: a seated character's tag is placed first and lifted at most 0.3 of the character's height, so it stays
  above that character; if a screen's writing is in the way it may cover it rather than drift onto a neighbour.
- The pack's `idle_front` and the other five characters' idle atlases are copied but not used: the office keeps their
  v0.1 idle, which the pack describes as the same legacy material.
- Mirrored clips reverse asymmetric details (the pack says so); not reviewed against the approved stills here.
- The Windows companion was not tested (not in this branch). The pack was benchmarked with the behaviour layer:
  `docs/RENDERER-BENCHMARK.md`, "Living office".
