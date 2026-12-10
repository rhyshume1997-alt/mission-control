# Animation assets still needed

Written 11 December 2026. Every character already has idle, standing, walk-left and walk-right clips that pass
`npm run anim:validate`, so nothing is *missing* for the system to run. What is missing is **drawn quality** for six
characters. Their current walks are provisional cut-out rig animation made from one front-facing still each (see
`docs/ANIMATION-SYSTEM.md`); at desktop size the motion is small. To replace them with real walks, supply, per
character (ChatGPT/Codex, Gemini, Grok, Qwen, Meta, Sys):

| Asset | Frames | Notes |
|---|---|---|
| `walk_SE` (towards the viewer, facing right) | 8 | True three-quarter view; contact, down, passing, up for each leg, arm swing opposite to the legs, small body bob and head counter-turn. Looping. |
| `walk_SW` (facing left) | 8 | Drawn separately for asymmetric designs (Grok's cape and one-sided gear, Sys's badge, Meta's bag, Gemini's satchel strap, ChatGPT's hoodie details). A mirror is acceptable only where the design is symmetric. |
| `stand_SE`, `stand_SW` | 1 each | The standing pose on arrival, matching the first idle frame. |
| `walk_NE`, `walk_NW` (office only) | 8 each | Three-quarter back view. Today these are derived from the front art and are dark silhouettes for most characters (`derived: true` in the v0.3 manifest). |

Format: transparent PNG, 256 x 256 per frame on one atlas (or strips like pack v0.2), ground point at (128, 244), the
same camera and scale as Ozo's and Claude's v0.2 frames, one duration per frame (110 ms is the current walk timing), the
approved character's identity, proportions and lighting. Add them to the pack as a v0.2-style atlas and manifest entry,
register the character, then run `npm run anim:validate`.

Also not supported by any art yet, so not shown: run cycles (rigged only, unused), drawn blink, talk and listen for
the six, and drawn sit and type frames for them (rigged, derived).

Ozo and Claude are complete for the companion. Their left and north-west clips are mirrored copies inside the owner's pack;
if their designs are asymmetric, true left-facing drawings would be a quality improvement.
