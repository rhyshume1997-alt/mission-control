import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { it } from "node:test";
import { decodePng, encodeApng, encodePng } from "./png.ts";
import {
  checkFrame, createImage, extractFrame, frameBoxes, frameCount, keepFigure, measure, mergeIntoManifest, mirror, parseSpec, removeBackground, runFrames, runPipeline,
  segmentOverview, segmentSheet, splitStrip, type Rgba,
} from "./frame-pipeline.ts";
import { directionFor, directionSummary, parseManifest, resolveIsoVisual, resolveVisual, type CharacterManifest } from "./manifest.ts";

// ---------------------------------------------------------------------------------------------------------------------
// A SYNTHETIC test sheet, drawn here: flat shapes, not character art. Magenta background that darkens towards the
// bottom (as real generated sheets do), 2 rows × 3 frames of 64 × 64 cells. Each "figure" is a navy block body with a
// light round head, standing at a different height and offset in every frame, with edges half blended into the
// magenta (the halo a real sheet has) and one stray speck.
// ---------------------------------------------------------------------------------------------------------------------
const CELL = 64;
const NAVY: [number, number, number] = [30, 34, 70];
const HEAD: [number, number, number] = [220, 225, 235];
function syntheticSheet(): { sheet: Rgba; feet: number[]; heads: number[] } {
  const sheet = createImage(CELL * 3, CELL * 2);
  const set = (x: number, y: number, c: [number, number, number], k = 1) => {
    const i = (y * sheet.width + x) * 4;
    for (let ch = 0; ch < 3; ch++) sheet.data[i + ch] = Math.round(c[ch]! * k + sheet.data[i + ch]! * (1 - k));
    sheet.data[i + 3] = 255;
  };
  for (let y = 0; y < sheet.height; y++) for (let x = 0; x < sheet.width; x++) set(x, y, [255 - (y % CELL) * 0.6, 0, 255 - (y % CELL) * 0.6]);
  const feet: number[] = [], heads: number[] = [];
  for (let f = 0; f < 6; f++) {
    const ox = (f % 3) * CELL, oy = Math.floor(f / 3) * CELL;
    const foot = 52 + (f % 3) * 2, cx = 30 + f; // feet row and head centre move from frame to frame
    feet.push(foot); heads.push(cx);
    for (let y = foot - 26; y <= foot; y++) for (let x = cx - 8; x <= cx + 8; x++) set(ox + x, oy + y, NAVY);
    for (let y = foot - 26; y <= foot; y++) { set(ox + cx - 9, oy + y, NAVY, 0.5); set(ox + cx + 9, oy + y, NAVY, 0.5); } // soft edges
    for (let y = foot - 40; y < foot - 26; y++) for (let x = cx - 7; x <= cx + 7; x++) if ((x - cx) ** 2 + (y - (foot - 33)) ** 2 <= 49) set(ox + x, oy + y, HEAD);
    set(ox + 4, oy + 6, NAVY); // a speck far from the figure
  }
  return { sheet, feet, heads };
}
const specFor = (over: Record<string, unknown> = {}) => parseSpec({
  character: "ozo", sheet: "test/synthetic.png", outDir: "public/characters/v0.1/test", cell: [96, 96], ground: [48, 90],
  background: { mode: "chroma", colour: "#ff00ff" }, kind: "synthetic test sheet",
  states: {
    walk: { loop: true, durationMs: 100, directions: { se: { grid: { x: 0, y: 0, width: CELL, height: CELL, count: 3 } }, ne: { grid: { x: 0, y: CELL, width: CELL, height: CELL, count: 3 } } } },
    type: { loop: true, durationMs: [100, 120], directions: { ne: { frames: [[0, CELL, CELL, CELL], [CELL, CELL, CELL, CELL]] } } },
  },
  ...over,
});

it("PNG: what is written reads back identically, and an animated PNG still reads as its first frame", () => {
  const { sheet } = syntheticSheet();
  const back = decodePng(encodePng(sheet));
  assert.equal(back.width, sheet.width);
  assert.deepEqual(Buffer.from(back.data), Buffer.from(sheet.data));
  const apng = encodeApng([sheet, mirror(sheet)], [100, 200]);
  assert.ok(apng.includes(Buffer.from("acTL")) && apng.includes(Buffer.from("fdAT")));
  assert.deepEqual(Buffer.from(decodePng(apng).data), Buffer.from(sheet.data));
  assert.throws(() => decodePng(Buffer.from("not a png")), /not a PNG/);
});

it("spec: only the two drawn directions are accepted, durations must match frames, output stays in the pack", () => {
  assert.equal(frameBoxes({ grid: { x: 0, y: 256, width: 256, height: 256, count: 4, columns: 2, gapX: 0, gapY: 0 } })[3]!.join(","), "256,512,256,256");
  assert.throws(() => specFor({ states: { walk: { loop: true, durationMs: 100, directions: { sw: { grid: { x: 0, y: 0, width: 8, height: 8, count: 1 } } } } } }), /frame spec: states\.walk\.directions/);
  assert.throws(() => specFor({ states: { walk: { loop: true, durationMs: [100], directions: { se: { grid: { x: 0, y: 0, width: 8, height: 8, count: 2 } } } } } }), /2 frames but 1 durations/);
  assert.throws(() => specFor({ outDir: "../elsewhere" }), /outDir/);
  assert.throws(() => specFor({ ground: [200, 90] }), /ground point/);
});

it("chroma key: background removed (even where it darkens), edges soft and un-blended, no magenta halo left", () => {
  const { sheet } = syntheticSheet();
  const frame = { width: CELL, height: CELL, data: new Uint8ClampedArray(CELL * CELL * 4) };
  for (let y = 0; y < CELL; y++) frame.data.set(sheet.data.subarray(y * sheet.width * 4, (y * sheet.width + CELL) * 4), y * CELL * 4);
  const out = removeBackground(frame, specFor().background);
  const px = (x: number, y: number) => [...out.data.subarray((y * CELL + x) * 4, (y * CELL + x) * 4 + 4)];
  assert.equal(px(0, 0)[3], 0, "top corner is background");
  assert.equal(px(0, CELL - 1)[3], 0, "the darker bottom is background too");
  assert.deepEqual(px(30, 40), [...NAVY, 255], "the body is untouched");
  assert.deepEqual(px(30, 52 - 33), [...HEAD, 255], "a light head is not mistaken for background");
  const edge = px(30 - 9, 40);
  assert.ok(edge[3]! > 90 && edge[3]! < 170, `half-blended edge is half transparent (${edge[3]})`);
  assert.ok(Math.abs(edge[0]! - NAVY[0]) < 12 && Math.abs(edge[2]! - NAVY[2]) < 12, `edge colour is the figure's, not pink: ${edge.join(",")}`);
  assert.equal(checkFrame(out, { cell: [CELL, CELL], ground: [30, 53], key: "#ff00ff" }).keyResidue, 0);
});

it("a stray speck is dropped and the figure kept", () => {
  const { sheet } = syntheticSheet();
  const frame = { width: CELL, height: CELL, data: new Uint8ClampedArray(CELL * CELL * 4) };
  for (let y = 0; y < CELL; y++) frame.data.set(sheet.data.subarray(y * sheet.width * 4, (y * sheet.width + CELL) * 4), y * CELL * 4);
  const cleaned = keepFigure(removeBackground(frame, specFor().background), 40);
  assert.equal(cleaned.data[(6 * CELL + 4) * 4 + 3], 0);
  assert.ok(measure(cleaned).box!.x0 >= 20);
});

it("every frame lands on the shared cell with its feet on the ground line and its head on the anchor line", () => {
  const { sheet } = syntheticSheet();
  const spec = specFor();
  const strips = runPipeline(sheet, spec);
  assert.deepEqual(strips.map((s) => `${s.state}.${s.direction}:${s.animation.frames}`), ["walk.se:3", "walk.ne:3", "type.ne:2"]);
  for (const s of strips) {
    assert.equal(s.image.width, 96 * s.animation.frames);
    assert.equal(s.image.height, 96);
    for (const [i, c] of s.checks.entries()) assert.ok(c.ok, `${s.state}.${s.direction} frame ${i + 1}: ${c.problems.join("; ")}`);
    const frames = splitStrip(s.image, 96);
    for (const f of frames) {
      const m = measure(f);
      assert.equal(m.groundRow, 89, "lowest solid row sits on the ground line");
      assert.ok(Math.abs(m.anchorX - 48) <= 1, "head centred on the ground point");
    }
  }
  // The source frames really did differ: the feet were on different rows and the heads at different places.
  assert.deepEqual(new Set(strips[0]!.frames.map((f) => f.groundRow)).size, 3);
  assert.equal(strips[2]!.animation.durationMs.join(","), "100,120");
  assert.equal(strips[0]!.animation.sheet, "test/ozo-walk-se.png");
  // Deterministic: the same sheet and spec give the same bytes.
  assert.deepEqual(encodePng(runPipeline(sheet, spec)[0]!.image), encodePng(strips[0]!.image));
});

it("the checks catch a frame that is cut off, off the ground line or still fringed", () => {
  const bad = createImage(96, 96);
  for (let y = 10; y < 70; y++) for (let x = 0; x < 30; x++) bad.data.set([255, 0, 255, 255], (y * 96 + x) * 4);
  const r = checkFrame(bad, { cell: [96, 96], ground: [48, 90], key: "#ff00ff" });
  assert.equal(r.ok, false);
  assert.ok(r.problems.some((p) => p.includes("cut off")));
  assert.ok(r.problems.some((p) => p.includes("ground line")));
  assert.ok(r.problems.some((p) => p.includes("anchor")));
  assert.ok(r.keyResidue > 0);
});

// ---------------------------------------------------------------------------------------------------------------------
// The manifest: directional strips, schema and fallbacks.
// ---------------------------------------------------------------------------------------------------------------------
const PACK = new URL("../../../../public/characters/v0.1/", import.meta.url);
const realManifest = () => JSON.parse(readFileSync(new URL("manifest.json", PACK), "utf8")) as Record<string, unknown>;

it("merging strips into the manifest adds directions, keeps everything else, and the result validates", () => {
  const { sheet } = syntheticSheet();
  const strips = runPipeline(sheet, specFor());
  const raw = realManifest();
  // Sys has his own 118 px walk; 96 px strips beside it are refused, since one state's strips must share a size.
  assert.throws(() => parseManifest(mergeIntoManifest(raw, "sys", strips)), /same frame size/);
  const sysSized = runPipeline(sheet, specFor({ cell: [118, 118], ground: [59, 112] }));
  const m2 = parseManifest(mergeIntoManifest(raw, "sys", sysSized));
  assert.equal(m2.characters.sys!.states!.walk!.sheet, "sys/sys-walk.png", "Sys's own walk animation is kept");
  assert.equal(m2.characters.sys!.states!.walk!.directions!.se!.frames, 3);
  const merged = mergeIntoManifest(raw, "claude", strips);
  const m = parseManifest(merged);
  assert.equal(m.characters.claude!.states!.walk!.directions!.se!.sheet, "test/ozo-walk-se.png");
  assert.equal(m.characters.claude!.states!.type!.directions!.ne!.frames, 2);
  assert.equal(raw === merged, false, "a new object; the input is not changed");
  // A west-facing strip, a half-filled own animation or an empty state are refused.
  const withSw = structuredClone(merged) as { characters: Record<string, { states: Record<string, { directions: Record<string, unknown> }> }> };
  withSw.characters.claude!.states.walk!.directions.sw = withSw.characters.claude!.states.walk!.directions.se;
  assert.throws(() => parseManifest(withSw));
  const empty = structuredClone(merged) as { characters: Record<string, { states: Record<string, unknown> }> };
  empty.characters.ozo!.states = { wave: {} };
  assert.throws(() => parseManifest(empty), /own animation or at least one direction/);
});

it("the isometric office uses a directional strip when present, mirrors west-facing headings, and falls back honestly", () => {
  const m = parseManifest(realManifest()) as CharacterManifest;
  const o = { reducedMotion: false, preferStrip: true };
  assert.deepEqual(directionFor("sw"), { direction: "se", flip: true });
  assert.deepEqual(directionFor("nw"), { direction: "ne", flip: true });
  const se = resolveIsoVisual(m, "ozo", "walk", "se", o), nw = resolveIsoVisual(m, "ozo", "walk", "nw", o);
  assert.equal(se.visual.kind === "strip" && se.visual.animation.sheet, "ozo/owner-2/ozo-walk-se.png");
  assert.equal(se.flip, false);
  assert.equal(nw.visual.kind === "strip" && nw.visual.animation.sheet, "ozo/owner-2/ozo-walk-ne.png");
  assert.equal(nw.flip, true);
  // Only a north-east typing strip exists: a south-east heading uses it (real frames, the nearest view), marked inexact.
  const typeSe = resolveIsoVisual(m, "ozo", "type", "se", o);
  assert.equal(typeSe.direction, "ne");
  assert.equal(typeSe.exact, false);
  // No directional frames: exactly the flat office's answer, so a walk is a plain still marked "frames missing".
  const claude = resolveIsoVisual(m, "claude", "walk", "sw", o);
  assert.deepEqual(claude.visual, resolveVisual(m, "claude", "walk", o));
  assert.equal(claude.visual.kind === "image" && claude.visual.quality, "frames-missing");
  assert.equal(claude.flip, true);
  // Reduced motion: the still, never frames.
  const still = resolveIsoVisual(m, "ozo", "walk", "se", { reducedMotion: true });
  assert.equal(still.visual.kind === "image" && still.visual.quality, "still");
  // The flat office and the lab's cards are unchanged for a state that has directional strips only.
  assert.equal(resolveVisual(m, "ozo", "walk", o).kind === "image" && (resolveVisual(m, "ozo", "walk", o) as { quality: string }).quality, "frames-missing");
  assert.match(directionSummary(m, "ozo", "walk"), /south-east 9 frames, north-east 9 frames \(owner sheet 2, provisional/);
  // Ozo's idle has only a south-east (front) strip: the flat office keeps his own idle loop.
  assert.equal(resolveVisual(m, "ozo", "idle", o).kind, "strip");
  assert.equal((resolveVisual(m, "ozo", "idle", o) as { animation: { sheet: string } }).animation.sheet, m.characters.ozo!.idle.sheet);
  assert.match(directionSummary(m, "ozo", "type"), /south-east frames missing, north-east 4 frames/);
  assert.match(directionSummary(m, "claude", "walk"), /south-east frames missing, north-east frames missing/);
});

it("every Ozo strip in the manifest exists, has the right size and passes the frame checks", () => {
  const m = parseManifest(realManifest());
  const states = m.characters.ozo!.states!;
  let checked = 0;
  for (const [state, entry] of Object.entries(states)) {
    for (const [dir, a] of Object.entries(entry!.directions ?? {})) {
      const file = new URL(a!.sheet, PACK);
      assert.ok(existsSync(file), `${state}.${dir}: ${a!.sheet} is missing`);
      const strip = decodePng(readFileSync(file));
      const [w, h] = a!.frameSize;
      assert.equal(strip.width, w * a!.frames, `${state}.${dir} width`);
      assert.equal(strip.height, h);
      // The pack's ground point, at this cell's size: the middle of the cell, at the same share of its height.
      const ground: [number, number] = [w / 2, Math.round((h * m.groundAnchor[1]) / 256)];
      assert.equal(h === 256 ? ground[1] : (ground[1] * 256) / h, m.groundAnchor[1], `${state}.${dir}: a ${h} px cell has no whole-pixel ground line at the pack's share`);
      for (const [i, f] of splitStrip(strip, w).entries()) {
        // The anchor is checked where the frames are made (an "!" over the head moves a measure taken here, not the figure).
        const c = checkFrame(f, { cell: [w, h], ground, key: "#ff00ff" });
        assert.deepEqual(c.problems.filter((p) => !p.startsWith("anchor")), [], `${state}.${dir} frame ${i + 1}`);
        checked++;
      }
    }
  }
  // Owner sheet 2: walk 9 + 9, idle 9, celebrate 3, four single poses. Draft 1: sitting down 4, typing 4.
  assert.equal(checked, 9 + 9 + 9 + 3 + 4 + 4 + 4);
});

it("Ozo's committed strips are exactly what their specs make from the stored sheets, and every frame passes", () => {
  for (const specFile of ["ozo-frames-owner-2.json", "ozo-frames-draft-1.json"]) {
    const spec = parseSpec(JSON.parse(readFileSync(new URL(`../../../../docs/art/ozo/${specFile}`, import.meta.url), "utf8")));
    const sheet = decodePng(readFileSync(new URL(`../../../../${spec.sheet}`, import.meta.url)));
    for (const s of runPipeline(sheet, spec)) {
      for (const [i, c] of s.checks.entries()) assert.ok(c.ok, `${specFile} ${s.state}.${s.direction} frame ${i + 1}: ${c.problems.join("; ")}`);
      const committed = new URL(`../../../../${spec.outDir}/${s.file}`, import.meta.url);
      assert.ok(existsSync(committed), `${specFile}: ${s.file} is missing`);
      assert.ok(Buffer.from(encodePng(s.image)).equals(readFileSync(committed)), `${specFile}: ${s.file} differs from what the spec makes`);
    }
  }
});

// ---------------------------------------------------------------------------------------------------------------------
// Segmentation. A SYNTHETIC irregular sheet, drawn here (flat shapes, not character art): frames of different sizes at
// uneven spacing in two rows, the second row's frames at different heights; an "!" beside one head; a figure drawn in
// two parts; an arm reaching into the next frame's box without touching it; and a speck.
// ---------------------------------------------------------------------------------------------------------------------
function irregularSheet(): Rgba {
  const sheet = createImage(300, 170);
  const fill = (x0: number, y0: number, x1: number, y1: number, c: [number, number, number]) => {
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) sheet.data.set([...c, 255], (y * sheet.width + x) * 4);
  };
  fill(0, 0, 299, 169, [255, 0, 255]);
  fill(10, 25, 30, 64, NAVY); fill(12, 12, 28, 24, HEAD); fill(36, 4, 40, 14, HEAD); // A, with an "!" to the upper right
  fill(60, 12, 85, 35, NAVY); fill(60, 38, 85, 64, NAVY); // B, in two parts two pixels apart
  fill(120, 25, 140, 64, NAVY); fill(122, 12, 138, 24, HEAD); fill(141, 20, 168, 22, NAVY); // C, with a long arm
  fill(172, 30, 192, 64, NAVY); fill(174, 17, 190, 29, HEAD); // D: C's arm ends inside D's box
  fill(250, 100, 251, 101, NAVY); // a speck
  fill(20, 105, 40, 145, NAVY); fill(22, 92, 38, 104, HEAD); // E
  fill(80, 110, 100, 155, NAVY); fill(82, 97, 98, 109, HEAD); // F, lower
  fill(200, 100, 215, 140, NAVY); fill(201, 90, 214, 99, HEAD); // G, higher
  return sheet;
}
const segSpec = (states: Record<string, unknown>, over: Record<string, unknown> = {}) => parseSpec({
  character: "ozo", sheet: "test/irregular.png", outDir: "public/characters/v0.1/test", cell: [80, 80], ground: [40, 76],
  background: { mode: "chroma", colour: "#ff00ff" }, kind: "synthetic test sheet", segment: { minFrame: 300 }, states, ...over,
});

it("segmentation: frames found in rows, left to right; parts joined, an \"!\" attached, a speck dropped", () => {
  const spec = segSpec({ walk: { loop: true, durationMs: 100, directions: { se: { run: { row: 1, from: 1, to: 4 } } } } });
  const seg = segmentSheet(irregularSheet(), { background: spec.background, minPiece: spec.minPiece, segment: spec.segment! });
  assert.deepEqual(seg.rows.map((r) => r.length), [4, 3]);
  assert.deepEqual(seg.rows[0]!.map((f) => f.body.x0), [10, 60, 120, 172], "row 1, left to right");
  assert.deepEqual(seg.rows[1]!.map((f) => f.body.x0), [20, 80, 200], "row 2, though its frames stand at different heights");
  const [a, b, c, d] = seg.rows[0]!;
  assert.deepEqual([a!.pieces.length, a!.bodyPieces.length], [2, 1], "A: the figure and the \"!\"");
  assert.deepEqual([a!.body.y0, a!.box.y0], [12, 4], "the \"!\" is in A's box but not its body");
  assert.equal(b!.bodyPieces.length, 2, "B's two parts are one frame");
  assert.equal(c!.box.x1, 168, "C's arm is part of C");
  assert.equal(seg.dropped, 1, "the speck");
  // D is cut out on its own: C's arm, inside D's box, is not copied.
  const { full } = extractFrame(seg, d!, 0);
  const shifted = { ...d!, box: { ...d!.box, x0: 160 } };
  const wide = extractFrame(seg, shifted, 0).full;
  assert.equal(full.width, 21);
  let arm = 0;
  for (let y = 20; y <= 22; y++) for (let x = 0; x < 9; x++) arm += wide.data[(y * wide.width + x) * 4 + 3]! ? 1 : 0;
  assert.equal(arm, 0, "C's arm stays out of D");
  // The overview labels every frame, and reports runs that do not exist in plain words.
  assert.equal(segmentOverview(seg).width, 300);
  assert.throws(() => runFrames(seg, { row: 3, from: 1, to: 1 }), /has 2 rows of frames, not 3/);
  assert.throws(() => runFrames(seg, { row: 2, from: 2, to: 4 }), /row 2 has 3 frames/);
  assert.deepEqual(runFrames(seg, { row: 2, from: 1, to: 3, reverse: true }).map((f) => f.index), [3, 2, 1]);
});

it("segmentation: runs become strips on the ground line, the figure (not an \"!\") sets the anchor, mirror flips a run", () => {
  const spec = segSpec({
    walk: { loop: true, durationMs: 100, directions: { se: { run: { row: 2, from: 1, to: 3 } } } },
    task: { loop: false, durationMs: 400, directions: { se: { run: { row: 1, from: 1, to: 1 } }, ne: { run: { row: 1, from: 1, to: 1, mirror: true } } } },
  });
  assert.equal(frameCount({ run: { row: 2, from: 1, to: 3, reverse: false, mirror: false } }), 3);
  const strips = runPipeline(irregularSheet(), spec);
  for (const s of strips) for (const [i, c] of s.checks.entries()) assert.ok(c.ok, `${s.state}.${s.direction} frame ${i + 1}: ${c.problems.join("; ")}`);
  const walk = strips.find((s) => s.state === "walk")!;
  assert.equal(walk.animation.frames, 3);
  assert.deepEqual(walk.animation.frameSize, [80, 80]);
  for (const f of splitStrip(walk.image, 80)) assert.equal(measure(f).groundRow, 75, "feet on the ground line, whatever height the frame stood at");
  // A's head and body are centred on x 20 and its feet on row 64, so the "!" (36 to 40 across, 4 to 14 down) lands on
  // rows 15 to 25 of the cell and stays to the right of the anchor line, and mirrored to the left.
  const bang = (img: Rgba) => { const xs: number[] = []; for (let x = 0; x < 80; x++) if (img.data[(20 * 80 + x) * 4 + 3]) xs.push(x); return xs; };
  const [se, ne] = strips.filter((s) => s.state === "task").map((s) => s.image);
  assert.equal(measure(se!).box!.x0 < 40 && measure(se!).box!.x1 > 40, true);
  assert.ok(bang(se!).length && bang(se!).every((x) => x > 40), `the "!" is right of the anchor line: ${bang(se!)}`);
  assert.ok(bang(ne!).length && bang(ne!).every((x) => x < 40), `mirrored, it is on the left: ${bang(ne!)}`);
  // Spec refusals.
  assert.throws(() => segSpec({ walk: { loop: true, durationMs: 100, directions: { se: { grid: { x: 0, y: 0, width: 8, height: 8, count: 1 } } } } }), /a segmented sheet names its frames by run/);
  assert.throws(() => specFor({ states: { walk: { loop: true, durationMs: 100, directions: { se: { run: { row: 1, from: 1, to: 2 } } } } } }), /a run needs "segment"/);
  assert.throws(() => segSpec({ walk: { loop: true, durationMs: 100, directions: { se: { run: { row: 1, from: 3, to: 2 } } } } }), /to must be from or later/);
  assert.throws(() => segSpec({ walk: { loop: true, durationMs: [100, 100], directions: { se: { run: { row: 1, from: 1, to: 3 } } } } }), /3 frames but 2 durations/);
});

it("the pack's remaining-art format (2048 × 768, 3 rows × 8 columns of 256 px on magenta) converts with the documented spec", () => {
  // A SYNTHETIC sheet in exactly that format: flat shapes, slightly different feet heights per frame.
  const sheet = createImage(2048, 768);
  for (let p = 0; p < sheet.width * sheet.height; p++) sheet.data.set([255, 0, 255, 255], p * 4);
  for (let r = 0; r < 3; r++) for (let c = 0; c < 8; c++) {
    const ox = c * 256, oy = r * 256, foot = 232 + (c % 3), cx = 120 + c;
    for (let y = foot - 150; y <= foot; y++) for (let x = cx - 40; x <= cx + 40; x++) sheet.data.set([...NAVY, 255], ((oy + y) * 2048 + ox + x) * 4);
    for (let y = foot - 200; y < foot - 150; y++) for (let x = cx - 30; x <= cx + 30; x++) sheet.data.set([...HEAD, 255], ((oy + y) * 2048 + ox + x) * 4);
  }
  const spec = parseSpec(JSON.parse(readFileSync(new URL("../../../../docs/art/three-by-eight-template.json", import.meta.url), "utf8")));
  const strips = runPipeline(sheet, spec);
  assert.deepEqual(strips.map((s) => `${s.state}.${s.direction}:${s.animation.frames}`), ["walk.se:8", "walk.ne:8", "sit.ne:4", "type.ne:4"]);
  for (const s of strips) for (const [i, c] of s.checks.entries()) assert.ok(c.ok, `${s.state}.${s.direction} frame ${i + 1}: ${c.problems.join("; ")}`);
  assert.deepEqual(strips[0]!.animation.frameSize, [256, 256]);
});
