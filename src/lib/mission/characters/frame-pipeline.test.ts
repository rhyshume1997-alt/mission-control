import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { it } from "node:test";
import { decodePng, encodeApng, encodePng } from "./png.ts";
import {
  checkFrame, createImage, frameBoxes, keepFigure, measure, mergeIntoManifest, mirror, parseSpec, removeBackground, runPipeline, splitStrip, type Rgba,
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
  assert.equal(se.visual.kind === "strip" && se.visual.animation.sheet, "ozo/ozo-walk-se.png");
  assert.equal(se.flip, false);
  assert.equal(nw.visual.kind === "strip" && nw.visual.animation.sheet, "ozo/ozo-walk-ne.png");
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
  assert.match(directionSummary(m, "ozo", "walk"), /south-east 8 frames, north-east 8 frames \(draft 1, provisional/);
  assert.match(directionSummary(m, "ozo", "type"), /south-east frames missing, north-east 4 frames/);
  assert.match(directionSummary(m, "claude", "walk"), /south-east frames missing, north-east frames missing/);
});

it("Ozo's converted strips exist, match the manifest and pass every frame check", () => {
  const m = parseManifest(realManifest());
  const states = m.characters.ozo!.states!;
  let checked = 0;
  for (const [state, entry] of Object.entries(states)) {
    for (const [dir, a] of Object.entries(entry!.directions ?? {})) {
      const file = new URL(a!.sheet, PACK);
      assert.ok(existsSync(file), `${state}.${dir}: ${a!.sheet} is missing`);
      const strip = decodePng(readFileSync(file));
      assert.equal(strip.width, a!.frameSize[0] * a!.frames, `${state}.${dir} width`);
      assert.equal(strip.height, a!.frameSize[1]);
      for (const [i, f] of splitStrip(strip, a!.frameSize[0]).entries()) {
        const c = checkFrame(f, { cell: [256, 256], ground: [m.groundAnchor[0], m.groundAnchor[1]], key: "#ff00ff" });
        assert.ok(c.ok, `${state}.${dir} frame ${i + 1}: ${c.problems.join("; ")}`);
        checked++;
      }
    }
  }
  assert.equal(checked, 8 + 8 + 4 + 4);
});
