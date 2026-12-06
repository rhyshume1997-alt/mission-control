# Character animation assets: what exists and what is missing

Audit of `public/characters/v0.1/` and `docs/art/sys/`, 6 December 2026. Needed before the living office (roadmap
section 7) can show characters genuinely walking rather than stills moving across the floor.

## What exists

| Character | Still (256 × 256, transparent) | Real frame animation | Single key poses |
|---|---|---|---|
| Ozo | Yes | Idle, 9 frames | 9 (celebrate, frustrated, handoff, happy, neutral, run, sleep, think, work). "Walk" reuses the run still |
| Claude | Yes | Idle, 9 frames (alternate test, drifts from the approved art) | 9 (celebrate, frustrated, handoff, happy, neutral, sleep, think, walk, work) |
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
