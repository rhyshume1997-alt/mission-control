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
  (`sysIncident`). A missing `sys` field is no signal and his normal round continues. A new monitoring reading still
  makes him check his screens, as before.

## Clips and the registry

`clip-registry.ts` builds, from the animation pack's manifest alone, each character's clips: name, action, direction,
frames, frame rate, anchor, loop or once, and how it was made (original frames, rigged animation or procedural
effect, from the clip's `technique` or `method` if the art pipeline writes one, otherwise its quality and source). A
character with an atlas and any `walk_*` clip is drawn from the pack; everyone else keeps v0.1. When the art pipeline
adds clips for ChatGPT, Gemini, Grok, Qwen, Meta or Sys to the manifest and their atlas, the office and the lab use
them with no code change (tested with a manifest that gains ChatGPT clips).

Which clip plays (`nextMotion`): `walk_*` while moving; `sit_*` once then `seated_*` at a seat (the desk's rear-facing
view, or south-west on the sofa when the character has `sit_SW` and `seated_SW`; otherwise its v0.1 seated drawing
there); `type_*` only during real work; `sleep_*` when dozing, else `seated_*`; `standup_*` once before walking off;
`celebrate_*` or `frustrated_*` once per real event; `inspect_*`, `drink_*`, `talk_*` and `listen_*` while doing those;
otherwise `stand_*`.

The Character lab (`/lab`) has a **Clip registry** panel: every catalogue clip for every character, with direction,
frame count, frame rate, anchor, loop or once, how it was made and an animated preview, and "not produced yet" for each
empty slot. Its office movement test has situations for reactions, a simulated Sys incident and "everyone walking".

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
least CPU of the three offices, but the most memory (about 115 MB more than the DOM office). Figures, method and
limits: `docs/RENDERER-BENCHMARK.md`, "Living office".

## Limits

- The drinks cooler is drawn only in the isometric office; the standard office shows characters standing by the back
  wall there.
- Only Ozo and Claude have directional clips today; the others walk as their v0.1 drawing until the art pipeline adds
  theirs. No character has sofa, sleep, reaction, inspect, drink, talk or listen clips yet, so those use v0.1 or stand.
- Dozing at a desk uses the seated drawing (`seated_*`, or the v0.1 sleep pose) until `sleep_*` clips exist.
- On the sofa, a character without `sit_SW` and `seated_SW` (everyone today) shows its v0.1 idle picture placed on the
  seat, which for most characters is a standing figure. It is not animated to look seated.
