# Living office renderer comparison: DOM, Canvas 2D and PixiJS

Measured 6 December 2026 on branch `claude/living-office`. Decision: **keep the DOM renderer for the office.** PixiJS
(approved for this comparison, installed on this branch only) gave no frame-rate or smoothness gain at the office's
size and cost the most memory.

## What was compared

The same scene in all three: the Character lab's office movement test, the same seeded simulation, the same assets
(each character's idle frame strip and still), the same shared animation clock, the same furniture (SVG, underneath).
Only how the characters are drawn differs:

- **DOM**: one element per character, positioned by the simulation (what the office uses today).
- **Canvas 2D**: one canvas, every character redrawn each frame in depth order.
- **PixiJS 8.23.0 (WebGL)**: one sprite per character, textures cut from the same sheets.

Scenario: everyone available, so idle characters stroll (time 16× faster, so there is plenty of walking).

## Method

`node scripts/office-bench.mjs --renderer <dom|canvas|pixi> --seconds 60` with `BENCH_CHANNEL=chrome`: headless
Chrome 158.0.8127.108 with a fresh temporary profile, 1920 × 1080, against the dev server in a sandbox preview session
(no real data). WebGL ran on the real GPU (ANGLE, NVIDIA GeForce RTX 5080, Direct3D 11), checked separately, so PixiJS
was not penalised by software rendering. CPU is summed over every Chrome process (browser, page, GPU) from Chrome's
own process timers; memory is the private memory of those processes from Windows.

## Results (two 60-second rounds, opposite order)

| Renderer | Frame rate | Frame time p95 | Worst frame | Chrome CPU, % of one core | GPU process CPU | Chrome private memory |
|---|---|---|---|---|---|---|
| DOM | 56.8 / 57.0 fps | 18.2 / 18.1 ms | 21.8 ms | **17.6 / 16.9** | 4.8 / 4.5 | **568 / 566 MB** |
| Canvas 2D | 57.0 / 57.3 fps | 18.1 / 18.1 ms | 24.0 ms | 19.7 / 19.4 | 6.8 / 6.5 | 586 / 579 MB |
| PixiJS | 57.1 / 57.3 fps | 18.1 / 18.1 ms | 23.9 ms | 19.8 / 19.3 | 6.9 / 6.7 | 634 / 680 MB |

No renderer dropped a frame over 33 ms. All seven characters walked in every run (about 1,800 walking frames per
minute). Page main-thread time was 8.3 to 8.9% of a core for all three.

## Production build (same day, one 60-second round each, then 10 minutes of DOM)

The dev numbers above use unminified React in development mode. The same comparison was rerun against a production
build (`vite build`, served by `node .output/server/index.mjs` on 127.0.0.1 in a sandbox preview session, office code as
of `bc82fee`), after a 5-second warm-up of each renderer, same Chrome, same flags. Raw results:
`docs/evidence/bench-2026-12-06/prod-*.json`.

| Renderer | Frame rate | Frame time p95 | Worst frame | Chrome CPU, % of one core | GPU process CPU | Chrome private memory |
|---|---|---|---|---|---|---|
| DOM | 57.1 fps | 18.1 ms | 22.8 ms | **11.8** | 4.9 | **493 MB** |
| Canvas 2D | 57.2 fps | 18.1 ms | 22.2 ms | 14.7 | 7.0 | 587 MB |
| PixiJS | 57.3 fps | 18.1 ms | 29.7 ms | 15.2 | 7.1 | 557 MB |

Page main-thread time fell to 3.2 to 3.9% of a core (from 8.3 to 8.9% in development). The order is unchanged: DOM is
cheapest on CPU and memory. One round each, so treat differences of a few percent as noise.

**Endurance, DOM, 10 minutes at real speed (time 1×):** 57.0 fps, p95 18.1 ms, one frame over 33 ms (39.2 ms) in about
34,000. JavaScript heap 11.0 MB at the start and 9.9 MB at the end; 927 DOM nodes at the end, the same as the 60-second
run, so no growth was seen. Whole-Chrome CPU 8.9% of one core, private memory 429 MB. Every character moved (about 2,000
to 3,400 moving frames each). A few seconds of unit tests ran on the same machine during this run.

## Reading it

- With eight characters the drawing is a small part of the cost; the page itself (React, the polling feed, the idle
  frame strips) dominates, so all three hold the same frame rate.
- The DOM renderer is cheapest: the browser only moves seven already-decoded layers. The canvas renderers redraw
  every character every frame, which shows up as GPU-process time.
- PixiJS adds its WebGL context and library: about 50 to 110 MB more than DOM.
- Where PixiJS would win: many more sprites (hundreds), particles or shader effects. Nothing planned needs that. The
  layer stays in the Character lab so the comparison can be rerun if that changes.

## Not measured (and why)

- **The Samsung tablet**: needs the physical device. The lab's Renderer menu works on it; the owner can compare by eye,
  or `office-bench.mjs` can be pointed at it with remote debugging.
- **Thermals**: needs hardware sensors over a long run on each device; the loads here are light (under a fifth of one
  core in total).
- **Battery behaviour and automatic reconnection on the tablet**: need the device too (see the tablet line above).

## Known differences in the canvas renderers (lab only)

The canvas layer sits above the furniture and name tags, so a walker passes over the sofa instead of behind it, and
one-shot reactions and procedural poses are not drawn. Making either canvas renderer production-ready would mean
drawing the furniture on the canvas too.

## Isometric prototype: DOM office against the isometric PixiJS office (7 December 2026)

Branch `claude/office-isometric`, office code as of `a51f76d` plus the benchmark script changes committed with these
results. This is a different comparison from the one above: the earlier runs changed only how the eight characters were
drawn, over the same SVG furniture. Here the **whole scene** differs: the DOM office (SVG room and furniture, DOM
character sprites) against the isometric prototype (room, furniture, screens, shadows and characters all drawn by
PixiJS 8.23.0 in WebGL, with transparent DOM buttons kept over the characters for clicks and keyboard use). Both are
driven by the same simulation on the same made-up statuses.

### Method

- Production build (`vite build` with `VITE_AUTH_ENABLED=false VITE_GROK_EXTENSIONS=0`, the values the build wrapper
  would set; the wrapper itself cannot start Vite on Windows), served by `node .output/server/index.mjs` on 127.0.0.1
  in a sandbox preview session with an empty temporary data directory. No real data.
- `node scripts/office-bench.mjs --renderer dom|iso --seconds 60 --warmup 5`, with `BENCH_CHANNEL=chrome`: headless
  Chrome 158.0.8127.108, fresh temporary profile. Scenario "everyone available" at 16× time, so there is plenty of
  walking. WebGL reported `ANGLE (NVIDIA GeForce RTX 5080, Direct3D11)`, so nothing fell back to software rendering.
- Desktop: 1920 × 1080. Tablet-sized: 1280 × 800 with Chrome's 4× CPU throttling (`--cpu 4`). Throttling slows only
  the CPU; it does not imitate a tablet's GPU.
- Two rounds of each, the second in the opposite order. Then 10 minutes of the isometric office at real speed.
- CPU is summed over every Chrome process from Chrome's own process timers, as a percentage of one core; memory is
  the private memory of those processes from Windows. Raw JSON: `docs/evidence/bench-iso-2026-12-07/`.

### Results (round 1 / round 2)

| Office | Viewport | Frame rate | Frame time p95 | Worst frame | Frames over 33 ms | Chrome CPU, % of one core | GPU process CPU | Page main thread | Chrome private memory | JS heap at end |
|---|---|---|---|---|---|---|---|---|---|---|
| DOM | 1920 × 1080 | 60.0 / 59.6 fps | **16.8 / 16.8 ms** | 33.2 / 20.8 ms | 0 / 0 | 21.9 / 19.8 | 8.9 / 8.2 | 7.6 / 6.5% | 492 / 498 MB | 9.1 / 9.3 MB |
| Isometric | 1920 × 1080 | 60.0 / 57.4 fps | 16.8 / 20.6 ms | 17.0 / 20.9 ms | 0 / 0 | 19.2 / 19.0 | 9.0 / 8.7 | 6.1 / 6.3% | 512 / 467 MB | 19.1 / 16.9 MB |
| DOM | 1280 × 800, CPU 4× | 60.0 / 59.3 fps | **16.8 / 18.5 ms** | 17.3 / 20.8 ms | 0 / 0 | 118.5 / 117.0 | 8.0 / 7.4 | 26.5 / 25.9% | 402 / 410 MB | 14.5 / 13.4 MB |
| Isometric | 1280 × 800, CPU 4× | 57.7 / 58.4 fps | 20.6 / 20.5 ms | 20.8 / 20.9 ms | 0 / 0 | 117.2 / 116.5 | 8.0 / 7.9 | 26.1 / 26.3% | 411 / 403 MB | 18.8 / 19.0 MB |

All eight characters walked in every run. The DOM office had 982 elements on the page, the isometric one 355 (its
room is one canvas instead of SVG).

**Endurance, isometric, 10 minutes at real speed (time 1×), 1920 × 1080:** 57.3 fps, p95 20.6 ms, worst frame 21.3 ms,
no frame over 33 ms in about 34,000. JavaScript heap 19.5 MB at the start and 19.6 MB at the end; 355 elements at the
end, as at the start, so no growth was seen. Whole-Chrome CPU 14.7% of one core (GPU process 7.0), private memory
503 MB. Every character moved (about 1,600 to 3,000 moving frames each). For comparison, the DOM office's 10-minute run
on 6 December (an older build, above) was 57.0 fps, p95 18.1 ms, 8.9% CPU and 429 MB.

### Reading it

- **Smoothness: the isometric office loses, slightly.** Its frame rate stays within about 4% of the DOM office's and
  it never dropped a frame over 33 ms, but in three of its four runs (and in the endurance run) about one frame in
  twenty took a 20 ms slot instead of 16.7 ms, where the DOM office stayed at 16.8 ms in three of four. On screen that
  is an occasional missed refresh, not a stutter. The cause was not investigated; the likeliest is the WebGL canvas's
  extra presentation step on frames where PixiJS redraws.
- **CPU: a draw.** Whole-Chrome CPU was 1 to 3 points lower for the isometric office on the desktop (19 against 20 to
  22% of a core), and the same under 4× throttling. Differences this small are within run-to-run noise. Under
  throttling both read about 117% because Chrome's throttling itself is counted as renderer CPU; those figures only
  compare with each other, not with the unthrottled ones.
- **Memory: a draw for the whole browser** (467 to 512 MB against 492 to 498 MB on the desktop, about 405 MB each when
  throttled), with about 7 to 10 MB more JavaScript heap for PixiJS and the scene.
- Compared with the flat comparison above, drawing the whole room in WebGL costs no more than drawing it as SVG,
  because the static room and furniture are built once and the canvas is redrawn only when something visible changes.
- Before any decision to adopt it: run the same comparison on the Samsung tablet itself (remote debugging), since
  4× CPU throttling on this desktop says nothing about the tablet's GPU, and look into the 20 ms frames.

### Screenshots (fixture data only)

- `docs/evidence/office-iso-desktop-1920-2026-12-07.png`: the isometric office at 1920 × 1080, Character lab,
  "Mixed" simulated situation. **Fixture data only, no real records**: Claude seated at his desk on a simulated task,
  ChatGPT at the approvals station for a simulated approval (badge 1), Grok not connected on the sofa (dimmed), Sys
  looking at his screens after a simulated monitoring reading, the rest available. All furniture is placeholder art.
- `docs/evidence/office-iso-tablet-1280-2026-12-07.png`: the same at 1280 × 800, fixture data only.

These first two screenshots show three placement faults, fixed the same day:

- **Grok drawn standing inside the sofa.** A character that is not connected (or disconnected, or resting) is placed on
  one of the lounge's sofa seats. Those seat points lie inside the sofa's floor rectangle, in its backrest, because the
  flat office draws people over the sofa's picture. The isometric renderer drew a standing figure there. It now draws a
  settled character on a sofa seat sitting on the cushions, clear of the arms, at seat height (`sofaSeat` in
  `office-iso.ts`); the simulation is unchanged.
- **ChatGPT "awaiting approval" in the middle of the floor.** The first place in the approvals queue was about 1.5
  tiles from the drawn kiosk (a narrow box in the middle of a wide floor rectangle). The queue now starts beside the
  station (`seats.approvals` in `office-layout.ts`, which also brings the flat office's queue closer), the station is
  drawn as a counter across its whole rectangle with the terminal at the queue's end, and whoever waits there faces it.
- **Grok's own station was on the corner of Sys's desk.** Found by the new tests rather than the screenshot: Grok's
  standing spot (and chair) overlapped Sys's security desk. Grok's watch station is now slightly narrower and further
  left (`hangar` and `pieceWidth.grok`).

Labels were also checked. The writing on a desk's screens was on the screen nearest its owner, so the owner standing
beside the desk hid it ("Av…" on Gemini's desk), and name tags could cover screen writing or each other (Sys's tag over
his screens). The state is now written on a screen further along the desk, and name tags move up just enough to clear
each other and any screen's writing (`separateTags`). Tests in `office-iso.test.ts` cover every station point and
every seat, the chairs, Grok's sofa seat, the walk to the approvals station and the tag spacing.

After the fixes, captured with `node scripts/office-bench.mjs --renderer iso --scenario mixed --time 1 --seconds 1
--warmup 4 --shot <file>` (`BENCH_CHANNEL=chrome`, headless Chrome 158.0.8127.108, WebGL on ANGLE Direct3D 11) against
the dev server (`vite dev` with `VITE_AUTH_ENABLED=false`, an empty temporary data directory):

- `docs/evidence/office-iso-desktop-1920-2026-12-07-placement.png` (1920 × 1080) and
  `docs/evidence/office-iso-tablet-1280-2026-12-07-placement.png` (1280 × 800). **Fixture data only, no real records**:
  the Character lab's "Mixed" simulated situation, as above. Grok sits on the sofa, dimmed; ChatGPT stands at the
  approvals counter facing it, with the badge showing 1; Sys is looking at his screens after a simulated reading. All
  furniture is placeholder art.

## Living office: isometric against its fallbacks, all eight moving (7 December 2026)

Branch `claude/office-isometric` at `e0d4411` (the behaviour layer: navigation with reservation, simulated idle life,
reactions, Sys inspection). This asks what the isometric office costs against the offices it falls back to when WebGL
is missing or PixiJS fails: the standard DOM office (the page's fallback) and the lab's Canvas 2D renderer.

### Method

- Dev server (`vite dev` with `VITE_AUTH_ENABLED=false VITE_GROK_EXTENSIONS=0`, an empty temporary data directory, a
  sandbox preview session; no real data). Development mode, so React is unminified: these figures compare the three
  with each other, not with the production figures above.
- `node scripts/office-bench.mjs --renderer iso|canvas|dom --scenario parade --time 4 --seconds 30 --warmup 5` with
  `BENCH_CHANNEL=chrome`: headless Chrome 158.0.8127.108, fresh profile, 1920 × 1080, no CPU throttling, WebGL on
  `ANGLE (NVIDIA GeForce RTX 5080, Direct3D11)`. One round each, in the order isometric, Canvas 2D, DOM.
- Scenario "parade" in the Character lab: every character is sent to a different place every few seconds (simulated
  statuses), at 4× time, so all eight walk for most of the run, path-finding round furniture and each other.
- Measured as above: CPU summed over every Chrome process from Chrome's own timers, as a percentage of one core;
  private memory of those processes from Windows; JavaScript heap from the page. Raw JSON:
  `docs/evidence/bench-life-2026-12-07/`.

### Results (one 30-second round each)

| Office | Frame rate | Median | p95 | p99 | Worst frame | Over 33 ms | Chrome CPU, % of one core | of which page / GPU | Page main thread | Chrome private memory | JS heap start → end |
|---|---|---|---|---|---|---|---|---|---|---|---|
| Isometric (PixiJS) | 60.0 fps | 16.7 ms | 16.8 ms | 16.8 ms | 19.2 ms | 0 | **36.3** | 21.4 / 13.8 | 15.4% | 780 MB | 55.7 → 50.5 MB |
| Canvas 2D | 59.9 fps | 16.7 ms | 16.8 ms | 17.0 ms | 19.6 ms | 0 | 45.9 | 30.4 / 14.3 | 23.0% | 750 MB | 45.3 → 43.4 MB |
| DOM (the fallback) | 59.4 fps | 16.7 ms | 17.3 ms | 20.5 ms | 20.7 ms | 0 | 45.2 | 30.9 / 13.1 | 22.5% | **665 MB** | 49.5 → 39.7 MB |

Every character moved in every run. Frames in which each character moved, isometric run: Ozo 928, Claude 933,
ChatGPT 631, Gemini 1,020, Qwen 684, Meta 663, Grok 570, Sys 717 (of about 1,800 frames); the other two runs were
within 2% of these, as they share the seeded simulation. Character-frames spent walking, summed over the eight: 6,699
(isometric), 6,699 (Canvas 2D), 6,637 (DOM).

### Reading it

- **Smoothness: all three hold the display's 60 Hz.** None dropped a frame over 33 ms. The isometric office had the
  tightest frame times (p99 16.8 ms); the DOM office had the loosest tail (p99 20.5 ms). The occasional 20 ms frames the
  isometric office showed in the production comparison above did not appear here.
- **CPU: the isometric office used the least**, about 9 points of one core fewer than either fallback, all of it in the
  page's own process (main thread 15.4% against 22.5 to 23%). With everyone walking, moving sprites in one WebGL canvas
  costs less than updating eight DOM elements or redrawing a 2D canvas. One round each, so this is a direction, not a
  settled margin; the earlier production rounds varied by 1 to 3 points.
- **Memory: the isometric office used the most**, 115 MB more Chrome private memory than the DOM office and 30 MB more
  than Canvas 2D (GPU textures and the PixiJS scene). JavaScript heap differed by a few megabytes and fell during each
  run, so no growth was seen in 30 seconds.
- The fallback costs nothing in smoothness on this machine, so falling back to the DOM office when WebGL is missing
  loses only the isometric view. Not measured: a production build of this commit, the Samsung tablet, and runs longer
  than 30 seconds with the behaviour layer.
