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

## Living office with pack v0.3 (7 December 2026)

The same comparison after the six other characters moved to pack v0.3's rigged atlases (one 4096 × 2560 atlas each,
on top of Ozo's and Claude's pack v0.2 atlases). Method as in "Living office" above (dev server, headless Chrome
158.0.8127.108, 1920 × 1080, scenario "parade" at 4× time, 30 seconds), with a 15-second warm-up so every atlas has
loaded before measuring. The bench now also records which art drew each character and when each frame over 33 ms
happened. Round 1 at commit `1cc9465`, in the order isometric, Canvas 2D, DOM; round 2 at `020988c` in the opposite
order, then the isometric office again after a 45-second warm-up. Raw JSON: `docs/evidence/bench-v03-2026-12-07/`.

| Office, round | Frame rate | Median | p95 | p99 | Worst | Over 33 ms | Chrome CPU, % of a core (page / GPU) | Page main thread | Chrome private memory |
|---|---|---|---|---|---|---|---|---|---|
| Isometric, 1 | 54.7 fps | 16.7 ms | 16.8 ms | 66.8 ms | 333 ms | 44 | 33.1 (19.4 / 12.4) | 14.6% | 1,237 MB |
| Isometric, 2 | 62.0 fps | 16.6 ms | 20.6 ms | 20.7 ms | 484 ms | 4 | 38.7 (23.0 / 14.5) | 17.8% | 1,242 MB |
| Isometric, 2, 45 s warm-up | 56.7 fps | 16.7 ms | 20.6 ms | 20.7 ms | 1,385 ms | 5 | 35.7 (21.1 / 13.7) | 17.4% | 1,214 MB |
| Canvas 2D, 1 | 75.3 fps | 12.7 ms | 20.6 ms | 28.8 ms | 72 ms | 11 | 61.7 (41.1 / 19.4) | 37.2% | 742 MB |
| Canvas 2D, 2 | 60.6 fps | 16.7 ms | 20.4 ms | 20.7 ms | 300 ms | 4 | 51.9 (34.2 / 16.5) | 28.6% | 734 MB |
| DOM (the fallback), 1 | 59.3 fps | 16.7 ms | 18.5 ms | 21.7 ms | 401 ms | 11 | 52.3 (35.8 / 15.2) | 26.8% | 663 MB |
| DOM (the fallback), 2 | 58.3 fps | 16.7 ms | 16.8 ms | 33.4 ms | 117 ms | 18 | 51.6 (33.6 / 14.8) | 27.4% | 700 MB |

In the isometric runs every character was drawn from its pack for most frames (pack v0.2 for Ozo and Claude, pack
v0.3 for the six; v0.1 for 2 to 22% of frames, on the sofa or not connected in the parade). Every character moved in
every run.

### Reading it

- **This machine was busy.** Every renderer had stalls of 100 ms or more in round 2, the Canvas 2D office ran
  unsynchronised at 75 frames a second in round 1, and other work was running on the computer throughout, so the
  worst-frame and over-33 ms columns are not a fair comparison and need a quiet re-run.
- **Typical frames: unchanged.** The median frame is 16.7 ms everywhere. The isometric office's p95 of 20.6 ms in
  round 2 is the occasional 20 ms frame seen before (production comparison above), not new.
- **CPU: the isometric office still used the least**, 33 to 39% of a core against 52 to 62% for the others, as before
  pack v0.3 (36%).
- **Memory: pack v0.3 costs about 450 MB.** Chrome's private memory with the isometric office rose from 780 MB before
  pack v0.3 to 1,214 to 1,242 MB, against about 700 MB for the DOM office. That is the six large atlases held as GPU
  textures. The atlases also carry clips the office does not use (`run_*`, turns), so trimming them, or loading them at
  a lower resolution, would be the first thing to try.
- **Open question: the isometric office's longest stalls** (484 ms and 1,385 ms in round 2, between 6 and 23 seconds in,
  after the atlases had loaded) were longer than the other offices' (at most 401 ms). They may be the same machine
  noise or may come from the larger textures; not established. Not measured: a quiet machine, a production build with
  pack v0.3, the Samsung tablet.

## Office atlases trimmed to the clips the office plays (7 December 2026)

Branch `claude/office-v03-trim`, from `15ae9bb`. The six pack v0.3 characters each loaded a full atlas (2048 × 3840,
2048 × 4096 for Grok, 4096 × 2560 for Sys) that also holds clips the office never plays: `run_*`, turns, `blink`,
`idle_front` and the front-facing `sleep`. The office now loads `atlas-office.png` instead: only the clips `nextMotion`
can reach (found by running it, not listed by hand: `src/lib/mission/characters/office-clips.ts`), each frame cut to its
non-transparent pixels and packed tightly. Frame size, scale and ground anchor (128, 244) are unchanged, and a test
checks every office frame is pixel-identical to the full atlas's once placed back in its 256 × 256 frame. The Character
lab still loads the full atlases. If an office atlas cannot be loaded the office tries the full one, then v0.1.

| | Full atlases | Office atlases |
|---|---|---|
| ChatGPT, Gemini, Meta | 2048 × 3840 | 2048 × 908, 832 × 2011, 1792 × 1130 |
| Grok, Qwen | 2048 × 4096, 2048 × 3840 | 1728 × 1776, 1344 × 1781 |
| Sys | 4096 × 2560 | 1472 × 2441 |
| Six together | 58.2 million pixels | 14.6 million pixels (25%) |

### Memory, before and after

Method as in "Living office with pack v0.3" above, except for the order and the build: dev server (`vite dev`,
`VITE_AUTH_ENABLED=false VITE_GROK_EXTENSIONS=0`, empty temporary data directory), headless Chrome 158.0.8127.108,
1920 × 1080, scenario "parade" at 4× time, 15-second warm-up, 30 seconds measured. "Before" is a second worktree at
`15ae9bb`, "after" is this branch; two rounds each, alternating before, after, before, after. Other agents' work was
running on the machine throughout, but the benchmark ran alone in the heavy-step lock. Raw JSON:
`docs/evidence/bench-v03trim-2026-12-07/`.

| Round | Frame rate | p95 | Worst frame | Over 33 ms | Chrome CPU, % of a core | Chrome private memory |
|---|---|---|---|---|---|---|
| Before, 1 | 65.9 fps | 20.6 ms | 23.4 ms | 0 | 34.0 | 1,234 MB |
| After, 1 | 67.5 fps | 20.5 ms | 20.7 ms | 0 | 36.5 | 882 MB |
| Before, 2 | 64.6 fps | 20.6 ms | 22.8 ms | 0 | 37.6 | 1,258 MB |
| After, 2 | 69.7 fps | 20.6 ms | 21.0 ms | 0 | 36.1 | 878 MB |

Memory fell by about 360 MB (1,234 and 1,258 to 882 and 878 MB, 29%) with no change in frame rate or CPU. Every
character was still drawn from its pack for most frames (v0.3 for the six, 1,533 to 1,676 frames of about 2,000 for
ChatGPT in each run).

**Short of the 780 MB target by about 100 MB.** What is left is the cost of the textures that remain: the six office
atlases (14.6 million pixels) and Ozo's and Claude's pack v0.2 atlases (9.7 million pixels, loaded in full). The saving
measured is about 8 bytes for each pixel removed (43.6 million pixels, 352 MB), so the 14.6 million pixels still held
account for roughly 115 MB, which is the gap. Pack v0.2's atlases are the owner's art, stored byte for byte, so they were
not repacked; trimming them the same way would save perhaps another 30 to 40 MB. Going further means fewer frames
(for example one frame rate lower for walking) or half-resolution textures, both visible changes; not done. Not
measured: the Samsung Galaxy Tab A8, a production build, and Chrome's per-tab memory on Android.

### Seated and typing poses

The office already uses `sit_*`, `seated_*`, `type_*` and `standup_*` at every desk for all eight characters, and places
the figure where its hands reach the desk (`reachSeat`). That was not the problem; the art is. The six rigged characters'
seated and typing clips are the standing figure seen from behind, lowered by the rig's sit drop (8 to 16 pixels out of
256) and not bent, so at a desk they still look as if they stand at the chair. Ozo and Claude's come from original frames
and are real seated drawings. Characters lacking a desk clip: none. Characters lacking sofa clips (`sit_SW`,
`seated_SW`): all eight, so on the sofa everyone keeps the v0.1 seated picture. Nothing was faked: no cropping of legs
or extra drop was added to the standing frames, because the chair and desk would then hide a body that is not drawn.
Real seated art for the six would replace those clips. `office-clips.test.ts` checks the desk sequence (sit, then type
or seated, then stand up) for every character and records both lists.
