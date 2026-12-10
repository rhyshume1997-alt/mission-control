# Character animation assets: what exists and what is missing

Audit of `public/characters/v0.1/` and `docs/art/sys/`, 6 December 2026. Needed before the living office (roadmap
section 7) can show characters genuinely walking rather than stills moving across the floor.

## What exists

| Character | Still (256 × 256, transparent) | Real frame animation | Single key poses |
|---|---|---|---|
| Ozo | Yes | Idle, 9 frames. **Isometric: the owner's animation pack v0.2 (7 December 2026, provisional)**: walk and stand in four directions, sit, seated, typing and stand up facing north-east and north-west (`public/characters/v0.2/`, docs/ANIMATION-PACK-V0.2.md). Earlier v0.1 strips from `docs/art/ozo/` (draft 1 and owner sheet 2) are the fallback until the atlas loads | 9 (celebrate, frustrated, handoff, happy, neutral, run, sleep, think, work). "Walk" reuses the run still |
| Claude | Yes | Idle, 9 frames (alternate test, drifts from the approved art). **Isometric: animation pack v0.2 (provisional)**, the same clips as Ozo | 9 (celebrate, frustrated, handoff, happy, neutral, sleep, think, walk, work) |
| ChatGPT | Yes | Idle, 9 frames (alternate test) | None |
| Gemini | Yes | Idle, 9 frames (alternate test) | None |
| Grok | Yes (proposed design, no approved turnaround) | Idle, 9 frames | None |
| Qwen | Yes | None (procedural breathing only) | None |
| Meta | Yes | None (procedural breathing only) | None |
| Sys | A walk frame serves as his still | **Walk and patrol, 6 frames each, provisional**: converted from the reference sheet on 6 December 2026 ([public/characters/v0.1/sys/README.md](../public/characters/v0.1/sys/README.md)); walk used in the office; the idle row is not used (drawn about 20% taller than the walk); awaiting the owner's look | Reference only |

A "key pose" is one drawing. Swapping between key poses is not a walk cycle.

## Missing, per character (all eight)

These states have **no frames for any character** today:

1. Walk cycle (6 to 8 frames), facing left and right, plus a turn.
2. Sit down, seated idle, stand up (sofa and desk).
3. Blink (3 to 4 frames, played over the idle).
4. Work at a desk (typing or reading), talk, listen.
5. Sleep loop, celebrate, wait for approval (held pose with a speech-bubble anchor).

Also missing: a run cycle (only Ozo has a run still), and investigate (only Sys has reference frames for this).

Sys's walk and patrol frames are converted (cut out, background removed, one 118 px cell, shared ground line; see the
Character lab), and he is in the office as the eighth character, at a security desk between Grok's watch station and
the lounge. He is the only character with a real walk cycle. He shows as not connected until a verified monitoring
source exists, so he never appears to be working. Still needed: a consistent idle, blink and scanner frames.

## Rule

Where frames are missing, the office shows the character's still or nearest key pose and says so in the Character Lab.
It never fakes a walk by bouncing or rotating a still, and the lab's status for each state reads "frames missing"
until real frames are added.

## For the isometric office: what Ozo needs first (proposed, 7 December 2026)

The isometric prototype (`/office?renderer=iso`) draws every character with its one front-on picture, mirrored for
left, legs hidden when seated. To make Ozo the first character complete end to end, these sheets are needed. Two drawn
directions are enough: **south-east** (three-quarter front, facing the viewer's right) and **north-east** (three-quarter
back, facing the viewer's right); south-west and north-west are the same sheets mirrored. Every frame on the existing
256 × 256 cell with the ground point at (128, 244), transparent PNG strips, one duration per frame, as in the manifest
today.

| State | South-east frames | North-east frames | Loop | Used when |
|---|---|---|---|---|
| Idle (standing) | 8 | 1 (held) | yes | Available at his console, lingering on a stroll |
| Walk | 8 | 8 | yes | Any move on the floor (strolls and moves a record causes) |
| Turn (south-east to north-east) | 3 | (same frames reversed) | no | Changing direction on the spot; optional |
| Sit down | 4 | 4 | no | Arriving at his chair; standing up plays it in reverse |
| Seated idle | 6 | 6 | yes | Seated, nothing running |
| Seated typing or working | 6 | 6 | yes | A real task or answer running (north-east when facing his screen) |
| Look at screens (standing) | 4 | 4 | yes | Reading a screen; Sys's check uses the same pattern |
| Wait (held pose) | 6 | 0 | yes | At the approvals station |
| Talk or review | 6 | 6 | yes | At the collaboration table |
| Sleep (seated or on the sofa) | 6 | 0 | yes | Disconnected |
| Celebrate | 8 | 0 | no | Once per real finished run |
| Frustrated | 8 | 0 | no | Once per real failed run |

Total: 73 south-east frames and 35 north-east frames (108 frames in 19 strips). The minimum to look right is walk
(both directions, 16 frames), seated typing (north-east, 6) and sit down (north-east, 4): 26 frames. The manifest will
need a direction key per state (for example `states.walk.directions.se`) before the north-east sheets can be used; that
is a small schema change with its own test.

**Update, 7 December 2026:** the direction key exists (`states.<state>.directions.se|ne`, validated, tested), with a
pipeline that turns a sheet into strips (docs/ASSET-PIPELINE.md). Ozo's first draft sheet covers the minimum set (walk
both ways, sit down and seated typing north-east) and is in the isometric office and the Character lab, provisional.
Still missing for Ozo: idle and every other row of the table above, and a still standing on the pack's ground point
(his current still is about 9 px higher and off-centre, so he shifts slightly when he stops walking).
