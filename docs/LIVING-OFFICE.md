# The living office: behaviour layer

How the office's characters move and what they do, in the isometric office (`/office?renderer=iso`) and the standard
office, which share one simulation. Code: `src/lib/mission/characters/office-sim.ts` (simulation),
`office-idle.ts` (simulated idle life and personalities), `office-behaviour.ts` (poses and labels),
`clip-registry.ts` (which clips each character has), `pack-v02.ts` (which clip plays) and
`src/components/mission/characters/office-iso.tsx` (drawing). Tests: `office-life.test.ts`, `office-sim.test.ts`,
`office-behaviour.test.ts`, `pack-v02.test.ts`.

## Honesty rules

- **Real states win.** A character's place comes only from its real status (`officeState`). A running task, an approval
  wait, a recorded review, a finished or failed run, or a disconnection ends any idle activity at once and sends the
  character where the record says.
- **Idle life is simulated, and says so.** It is labelled SIMULATED in the code. Every idle pose's tag starts with
  "Idle": "Idle", "Idle (visiting)", "Idle (on the sofa)", "Idle (getting a drink)", "Idle (walking a round)" and
  "Idle (dozing)". Idle life never types, never lights a screen as working and never counts as collaboration.
- **Nothing is invented.** Collaboration is shown only when two live statuses name each other as partners. Reactions
  play only for a recorded finished or failed run, once per run. Sys inspects only a genuine incident on record.
- **No faked animation.** A clip a character lacks is never imitated by moving a still. The character either stands
  (with "frames missing" on its `data-art`) or uses its v0.1 drawing.

## Navigation

- **Nav grid.** The floor is a 40 × 28 grid (`GRID`). Cells under furniture are blocked (`furnitureGrid`), and so are
  cells under the small props in `office-layout.ts` `props`: two plants and the drinks cooler. The isometric office
  draws each piece and prop on exactly its blocked cells (tested).
- **Paths.** A* in eight directions, never through a blocked cell and never cutting a blocked corner (`findPath`). Only
  a seat that lies inside a piece (on the sofa, the far side of the table) may be a start or end cell.
- **One character per cell.** A walker reserves its next cell before stepping into it (`Agent.claim`); for a diagonal
  step, the two cells beside the corner must be free as well. If a cell is held, it waits; after 1.2 seconds it looks
  for a way round the others; after 4 seconds simulated idle life gives way: an idle character in the way of anything
  real walks home, and an idle walker gives up its trip. A ten-minute run with everyone on idle life is tested for no
  shared cell at any step.
- **Turning.** The direction on screen comes from the path, measured over 0.15 tiles with hysteresis (`nextHeading`),
  and the clip for that direction plays (`walk_NE` and so on). Settled characters face what they are about: their
  desk, the approvals station, the table, a colleague they visit or work with, the cooler.
- **Standing face to face.** A reviewer or a visitor stands two or three cells from the other character, to one side
  on screen in the isometric view (`faceToFaceCell`), never in the next cell straight in front, where one would hide
  the other. Tested for every review pair and for an hour of simulated visits.

## Simulated idle life

Only for a character available at its own desk with nothing recorded, and never with reduced motion. Every one to two
minutes (scaled by personality) it picks one of these, among those possible at that moment:

| Activity | What happens | Possible when |
| --- | --- | --- |
| Wander | Walks to an open spot and lingers 6 to 15 s | A spot is free |
| Visit | Stands to one side of a colleague at their desk, facing them, 8 to 16 s | The colleague is idle and settled at its own desk (never someone working) |
| Sofa | Sits on a sofa seat for 20 to 40 s | A sofa seat is free |
| Drink | Stands at the drinks cooler, facing it, 5 to 9 s | Nobody is at the cooler |
| Patrol | Walks a round of five points on the open floor, pausing at each | The first point is free |
| Potter | Stands near its own furniture, facing it, 6 to 14 s | A cell 2 to 4 cells from its desk is free |
| Doze | Rests at its desk for one to two minutes | It has been idle at its desk for its `dozeAfter` time |

Personalities are one table, `personalities` in `office-idle.ts`:

| Character | Most likely | Never | Dozes after |
| --- | --- | --- | --- |
| Ozo | visit, drink | patrol | 5 min |
| Claude | drink, potter (the workshop) | patrol | 7 min |
| ChatGPT | visit | patrol | 6 min |
| Gemini | sofa, potter (the library) | patrol | 6 min |
| Qwen | potter (beside his server racks) | patrol | 8 min |
| Meta | wander, sofa | patrol | 5 min |
| Grok | wander (most of anyone) | patrol | 10 min |
| Sys | patrol (his round) | wander, sofa | 15 min |

## Genuine work and events

- **Working, waiting, failing.** A running task takes the character to its desk (sit, then type only while the task
  runs). An approval wait takes it to the approvals queue. A failed or timed-out run takes it to its desk, where it
  plays `frustrated_*` once if it has the clip, otherwise its existing v0.1 frustrated reaction, for 2.4 seconds.
- **Completion.** A finished run plays `celebrate_*` once if the character has it, otherwise its v0.1 celebration.
  A one-shot already on record when the office opens is not replayed.
- **Collaboration.** When two live statuses name each other as review partners at the table, the reviewer walks to
  stand to one side of the author and they face each other; `talk_*` (reviewer) and `listen_*` (author) play when produced.
- **Sys.** His patrol is idle life. The host's Sys signal (`sys` in the office state: open incident count, highest
  severity, whether a threat is confirmed, whether monitoring is unavailable; incidents in the open state only, no
  free text) drives his inspection: only when `openIncidents` is above zero, he goes to his desk and inspects for 10
  seconds, playing `inspect_*` when produced and standing until then, once each time the open incidents change
  (`sysIncident`). If the incidents close while he is inspecting, he stops at once. A missing `sys` field is no signal
  and his normal round continues. A new monitoring reading still
  makes him check his screens, as before.

## Clips and the registry

**Which pack.** `office-pack.ts` picks each character's pack from the manifests alone: pack v0.2 (original frames) for
any character it animates, which is Ozo and Claude; otherwise pack v0.3 (rigged animation, `public/characters/v0.3/`)
for any character it has with a walk clip, which is ChatGPT, Gemini, Grok, Qwen, Meta and Sys; otherwise v0.1. Each
manifest is read on its own, so if one cannot be read its characters keep v0.1 and the other still applies (tested).
The standard DOM office, which is also the isometric office's fallback, keeps v0.1 for everyone.

`clip-registry.ts` builds each character's clips from that: name, action, direction, frames, frame rate, anchor, loop
or once, how it was made (pack v0.3 says so per clip as its `kind`; for v0.2 it comes from the clip's `technique` or
`method` if written, otherwise its quality and source), whether the view is derived, and the pack's note. When the art
pipeline adds clips to a manifest and its atlas, the office and the lab use them with no code change (tested with a
manifest that gains ChatGPT clips).

Which clip plays (`nextMotion`): `walk_*` while moving (`patrol_*` for Sys on his idle round, when he has it); `sit_*`
once then `seated_*` at a seat (the desk's rear-facing view, or south-west on the sofa when the character has `sit_SW`
and `seated_SW`; otherwise its v0.1 seated drawing there); `type_*` only during real work; `sleep_*` for the seat's
view when dozing, else `seated_*`; `standup_*` once before walking off; `celebrate` or `frustrated` once per real event;
`inspect`, `drink`, `talk` and `listen` while doing those; otherwise `stand_*`. For each of those actions the
directional clip (`celebrate_SE`) is used if there is one, else the pack's single front-facing clip (`celebrate`); a
front-facing `sleep` is not used at a desk, where it would face away from the screens. A reaction with no clip shows
the character's v0.1 reaction.

Sys uses `patrol_*` only while walking his round, which is simulated idle life, and `inspect` only while the host's
Sys signal reports open incidents (the rule above, unchanged).

The Character lab (`/lab`) has a **Clip registry** panel: every catalogue clip for every character, with direction,
frame count, frame rate, anchor, loop or once, how it was made ("original frames", "rigged animation", "procedural
effect", or "missing" with "not produced yet"), "derived view" where it applies, the pack's own note and an animated
preview. Above the table it lists pack v0.3's known weaknesses: derived back views, squeeze turns (not played), sitting
and typing drawn standing, single front-facing reactions and talk, no measurable hand for Grok, no sofa clips. Its office movement test has situations for reactions, a simulated Sys incident and "everyone walking".

## Reduced motion

No idle life at all, no walking (characters are placed where their status puts them), and no transitions: only still
`stand_*` and `seated_*` frames.

## Renderer fallback

`rendererFor` in `office-view.ts`: the isometric office (and the PixiJS layer) need WebGL. Without it, or when the
isometric office reports that it could not start (PixiJS failed to load or initialise, or the isometric component failed to load or render),
the page draws the standard DOM office instead and says why. The DOM and Canvas 2D offices never fall back. Tested in
`office-life.test.ts`.

## Performance

With all eight characters walking, the isometric office held 60 frames a second with no frame over 33 ms and used the
least CPU of the three offices, but the most memory (about 115 MB more than the DOM office). With pack v0.3 it still
used the least CPU, but about 450 MB more memory than before (the six large atlases), and it had some long stalls not
yet explained on a busy machine. Figures, method and limits: `docs/RENDERER-BENCHMARK.md`, "Living office" and
"Living office with pack v0.3".

## Limits

- The drinks cooler is drawn only in the isometric office; the standard office shows characters standing by the back
  wall there.
- Pack v0.3 is provisional rigged art. Back views are derived from the front art for all but Sys; sitting lowers the
  standing figure and seated or typing figures stand, so at a desk they look as if they stand at the chair; reactions,
  talk, listen and inspect face the front whatever the heading. Turn clips exist but are not played.
- Nobody has a frustrated clip, a drink clip or sofa clips, so a failure shows the v0.1 reaction, the cooler visit
  stands, and on the sofa a character shows its v0.1 idle picture placed on the seat (a standing figure for most).
- Dozing at a desk uses the seated view (`seated_*`, or the v0.1 sleep pose) until a `sleep_*` clip for the desk's
  view exists.
- Grok is seated at his station without being moved towards the desk: his typing frames have no measurable hand.

## Evidence (fixture data only, no real records)

Captured on 7 December 2026 from the Character lab's simulated situations, in headless Chrome 158.0.8127.108 at
1920 × 1080 (the fallback at 1280 × 800), against the dev server with sign-in off and an empty data directory. All
furniture is placeholder art. In `docs/evidence/living-office-fixture-2026-12-07/`:

- Before pack v0.3 (commit `e0d4411`): `life-idle-16x-1920.png` and `life-idle-16x-b-1920.png` (idle life at 16×
  time: the sofa and dozing, every tag saying Idle), `life-parade-1920.png` (everyone walking),
  `life-reduced-1920.png` (reduced motion: nobody moves), `lab-clip-registry-ozo.png` and
  `lab-clip-registry-chatgpt.png` (the registry then), `timeline-life.json` (every pose and art change, 100 ms apart).
  These show the fault fixed in `111cb5f`: a reviewer standing in the next cell, hiding the author.
- With pack v0.3 (commit `1cc9465`), in `pack-v03/`: `v03-available-1920.png` (all eight from their packs:
  "pack v0.2" for Ozo and Claude, "pack v0.3" for the six, from each character's `data-art`), `v03-parade-1920.png`
  and `v03-walk-closeup-chatgpt.png` (walking), `v03-sys-inspect-1920.png` and its close-up (a simulated incident: Sys
  inspecting with `inspect`, for about 10 seconds), `v03-sys-patrol-1920.png` and its close-up (Sys on his idle round with
  `patrol_NE`, tagged "Idle (walking a round)"), `life-review-1920.png` and `v03-review-closeup-gemini.png` (Claude
  and Gemini at the table, side by side), `life-visit-1920.png` (ChatGPT visiting, to one side),
  `life-reduced-1920.png` (reduced motion: still `stand_*` frames only, no walking seen in 20 seconds at 16×),
  `life-reactions-1920.png` and `reaction-claude-closeup.png` (commit `020988c`: Ozo's finished run and Claude's
  failed one, 0.4 s in, both shown with their v0.1 reactions as neither pack has those clips; before `ccaeb0e`
  fetched v0.1 pictures up front, Claude was missing for the first moment),
  `lab-clip-registry-notes.png`, `lab-clip-registry-chatgpt.png` and `lab-clip-registry-sys.png` (the lab's labels,
  derived views and notes), `office-no-webgl-fallback-1280.png` (no WebGL: the standard office with its reason and
  without the isometric note) and `timeline.json`.
- The pack v0.2 re-capture after the seating changes: `pack-recapture/` (see `docs/ANIMATION-PACK-V0.2.md`).
