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
- **Production build**: these are dev-server numbers (unminified React in development mode), so absolute figures are
  pessimistic; the comparison between renderers holds.

## Known differences in the canvas renderers (lab only)

The canvas layer sits above the furniture and name tags, so a walker passes over the sofa instead of behind it, and
one-shot reactions and procedural poses are not drawn. Making either canvas renderer production-ready would mean
drawing the furniture on the canvas too.
