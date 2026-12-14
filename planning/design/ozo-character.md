# Ozo character

The approved artwork is [ozo/reference/ozo-approved.png](ozo/reference/ozo-approved.png). That file is the identity lock. Later poses are derived from it. They are not a new character.

## What must stay

- Chibi proportions: large hooded head, short rounded body, short legs
- Dark hood with a peaked crown and a stitched edge
- Black mask. No mouth, no nose, no skin
- Eyes are glowing cyan slits. Closed eyes are dark curves of those same slits, not a new face
- Blue scarf tied at the neck and blowing out to the viewer's right on the front view
- Chest emblem is the same broken ring used as the navigation icon, glowing cyan
- Blue sash tied at the waist, with the knot and tails in front
- Black wraps, gloves, baggy trousers, and boots, with thin cyan lines on the shoulders and wrists

Do not add a jaw, hair, a weapon, or a second costume. Do not restyle him as a realistic ninja or a different mascot.

## Two drawings, one character

| Use | Asset |
| --- | --- |
| Rail, favicon, 16–28 px | [ozo-mark.svg](ozo-mark.svg) |
| Chest of the character | The same broken ring, painted on the gi |
| Assistant panel, empty states, tablet presence | The ninja, at the pose for the current state |

The small mark does not grow a body at 16 px. The body does not replace the mark in the rail.

## Expression

The mask does not emote. The eyes do. The sheet is [ozo/expressions.webp](ozo/expressions.webp): neutral, blink, attentive, thinking, confused, alarmed. Open eyes stay cyan. Alarm is a wider slit, not a red eye.

## Pose library

These are planning stills, not production frames. A few derivatives soften the gap in the chest ring or move the scarf. If a frame disagrees with the approved file, the approved file wins and that frame is corrected before it ships.

![Pose sheet](ozo/pose-sheet.webp)

| # | File | Pose |
| --- | --- | --- |
| 1 | [poses/01-idle.webp](ozo/poses/01-idle.webp) | Approved stance. Breath and blink are the only motion |
| 2 | [poses/02-listening.webp](ozo/poses/02-listening.webp) | Leans in, hand by the hood |
| 3 | [poses/03-thinking.webp](ozo/poses/03-thinking.webp) | Cross-legged, pretending to meditate |
| 4 | [poses/04-speaking.webp](ozo/poses/04-speaking.webp) | One hand up, scarf lifted |
| 5 | [poses/05-typing.webp](ozo/poses/05-typing.webp) | Oversized holographic keyboard |
| 6 | [poses/06-working.webp](ozo/poses/06-working.webp) | Square stance, approved work |
| 7 | [poses/07-celebrating.webp](ozo/poses/07-celebrating.webp) | Small victory hop |
| 8 | [poses/08-thumbs-up.webp](ozo/poses/08-thumbs-up.webp) | Thumbs up, too proud |
| 9 | [poses/09-impatient.webp](ozo/poses/09-impatient.webp) | Arms folded, foot tap |
| 10 | [poses/10-confused.webp](ozo/poses/10-confused.webp) | Head tilt, uneven eyes |
| 11 | [poses/11-error.webp](ozo/poses/11-error.webp) | Trips on his own scarf |
| 12 | [poses/12-sleeping.webp](ozo/poses/12-sleeping.webp) | Sitting, eyes shut |
| 13 | [poses/13-waking.webp](ozo/poses/13-waking.webp) | One eye open |
| 14 | [poses/14-monitoring.webp](ozo/poses/14-monitoring.webp) | Watching status panes |
| 15 | [poses/15-warning.webp](ozo/poses/15-warning.webp) | Holds a blank warning sign |
| 16 | [poses/16-briefing.webp](ozo/poses/16-briefing.webp) | Presents the briefing |
| 17 | [poses/17-solar.webp](ozo/poses/17-solar.webp) | Surplus sun in one palm |
| 18 | [poses/18-approval.webp](ozo/poses/18-approval.webp) | Offers a card, waits |
| 19 | [poses/19-searching.webp](ozo/poses/19-searching.webp) | Tracing floating pages |
| 20 | [poses/20-security.webp](ozo/poses/20-security.webp) | Low, still, watching a shield |

## Transparent cutouts

Keyed from flat magenta so a panel can sit behind him. They are planning cutouts. A fringe means re-export, not a redesign.

- [transparent/idle.png](ozo/transparent/idle.png)
- [transparent/thinking.png](ozo/transparent/thinking.png)
- [transparent/sleeping.png](ozo/transparent/sleeping.png)
- [transparent/warning.png](ozo/transparent/warning.png)

## How he may move

Loops are short and small. Idle is a breath and a rare blink. The scarf may drift. He may trip once on an error, then hold the recover pose. He does not pace across the dashboard, and he does not animate on every tile of the overview.

Reduced motion uses the still for that state and no loop. The caption still names the state, because the pose is not the only signal.

Thinking, approved work, waiting, completed, and failed are different poses. They are not one spinner with different words.

## What not to run

No live 3D on the Lenovo and no live 3D on the Galaxy Tab A8. The character is pre-drawn art.

| Option | Fit | Decision |
| --- | --- | --- |
| Static WebP | Required fallback, including reduced motion | Ship one still per state |
| Animated WebP or a short PNG sprite | A 8–12 frame loop, about 480 px tall, aimed under 150 KB | Only for the assistant panel, one state at a time |
| CSS | The ring icon, and a 2 px breath on a still | Do not try to redraw the ninja in CSS |
| Rive | Light to play, heavy to author | Allowed later only if it traces this model. Not a reason to invent a new Ozo |
| Alpha video | Easy to overuse | One loop at most, never on the tablet kiosk rotation |
| Realtime 3D | Too much for 8 GB and for the tablet battery | Not used |

The tablet loads the still. It does not preload all twenty loops.
