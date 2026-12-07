// Unit tests for the character rig: the transform maths, pivots, ground anchoring, part cutting and atlas packing.
//   node --test scripts/character-rig/rig.test.mjs
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { it } from "node:test";
import { encodePng } from "../../src/lib/mission/characters/png.ts";
import { aboutPivot, apply, createImage, drawTransformed, groundRow, IDENTITY, invert, multiply, polygonMask, rotate, solidBounds, translate, components } from "./lib/raster.mjs";
import { buildCharacter, cutParts, renderPose, worldTransforms, GROUND_ROW } from "./lib/rig.mjs";
import { clipsFor, curve, locomotionPose, REQUIRED_CLIPS } from "./lib/clips.mjs";
import { frameFromAtlas, packAtlas, sourceSheet } from "./lib/atlas.mjs";

const close = (a, b, eps = 1e-9) => assert.ok(Math.abs(a - b) < eps, `${a} != ${b}`);
const closeP = (p, q, eps = 1e-9) => { close(p[0], q[0], eps); close(p[1], q[1], eps); };

it("a part's transform keeps its pivot still, and positive degrees swing a hanging foot to screen left", () => {
  const pivot = [100, 50];
  for (const rot of [-30, 7, 90, 180]) closeP(apply(aboutPivot(pivot, { rot }), pivot), pivot);
  // A foot 40 px below the hip, turned 90 degrees clockwise on screen (y down), ends up 40 px to the left of the hip.
  closeP(apply(aboutPivot(pivot, { rot: 90 }), [100, 90]), [60, 50]);
  // Scaling about the pivot shortens the limb towards it.
  closeP(apply(aboutPivot(pivot, { sy: 0.5 }), [100, 90]), [100, 70]);
  // Offsets move the pivot itself.
  closeP(apply(aboutPivot(pivot, { dx: 3, dy: -2 }), pivot), [103, 48]);
});

it("transforms compose and invert", () => {
  const m = multiply(translate(5, -3), multiply(rotate(33), aboutPivot([10, 20], { sx: 1.2, sy: 0.8, rot: -12 })));
  const p = [17, -4];
  closeP(apply(invert(m), apply(m, p)), p, 1e-9);
  closeP(apply(multiply(m, invert(m)), p), p, 1e-9);
  assert.deepEqual(multiply(IDENTITY, m), m);
});

// A tiny synthetic character: a torso block, a head block on top, two legs, two arms. Coloured so parts are traceable.
function syntheticRig() {
  const img = createImage(256, 256);
  const fill = (x0, y0, x1, y1, c) => { for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) img.data.set([...c, 255], (y * 256 + x) * 4); };
  fill(100, 120, 156, 200, [200, 40, 40]); // torso
  fill(104, 60, 152, 119, [240, 200, 160]); // head
  fill(104, 201, 125, 243, [40, 40, 200]); // left leg
  fill(131, 201, 152, 243, [40, 200, 40]); // right leg
  fill(84, 124, 99, 190, [200, 200, 40]); // left arm
  fill(157, 124, 172, 190, [40, 200, 200]); // right arm
  const dir = mkdtempSync(join(tmpdir(), "rig-test-"));
  writeFileSync(join(dir, "still.png"), encodePng(img));
  const rig = {
    id: "test", displayName: "Test",
    front: {
      source: "still.png", root: [128, 243],
      parts: [
        { name: "head", role: "head", parent: "torso", pivot: [128, 120], z: 4, polygon: [[100, 50], [156, 50], [156, 119.5], [100, 119.5]] },
        { name: "armL", role: "arm", parent: "torso", pivot: [99, 126], z: 3, polygon: [[80, 120], [99.5, 120], [99.5, 195], [80, 195]] },
        { name: "armR", role: "arm", parent: "torso", pivot: [157, 126], z: 3, polygon: [[156.5, 120], [176, 120], [176, 195], [156.5, 195]] },
        { name: "legL", role: "leg", parent: null, pivot: [114, 200], z: 1, polygon: [[100, 200.9], [128, 200.9], [128, 250], [100, 250]], underlay: [[[104, 185], [126, 185], [126, 201], [104, 201]]] },
        { name: "legR", role: "leg", parent: null, pivot: [142, 200], z: 1, polygon: [[128, 200.9], [156, 200.9], [156, 250], [128, 250]], underlay: [[[131, 185], [152, 185], [152, 201], [131, 201]]] },
        { name: "torso", role: "torso", default: true, parent: null, pivot: [128, 200], z: 2, underlay: [[[108, 106], [148, 106], [148, 124], [108, 124]]] },
      ],
    },
    back: { mode: "derived", face: [[104, 70], [152, 70], [152, 119], [104, 119]], hairBand: [60, 66], hairColour: "#202020" },
    motion: {},
  };
  return { rig, img, base: pathToFileURL(dir + "/") };
}

it("cutting parts gives every opaque pixel to exactly one part, and underlays fill hidden cloth", () => {
  const { rig, img } = syntheticRig();
  const bare = cutParts(img, rig.front.parts.map(({ underlay, ...p }) => p));
  for (let i = 0; i < 256 * 256; i++) assert.equal(bare.filter((p) => p.layer.data[i * 4 + 3] > 0).length, img.data[i * 4 + 3] ? 1 : 0);
  assert.deepEqual(bare.find((p) => p.name === "head").layer.data.slice((100 * 256 + 128) * 4, (100 * 256 + 128) * 4 + 4), img.data.slice((100 * 256 + 128) * 4, (100 * 256 + 128) * 4 + 4));
  const legL = cutParts(img, rig.front.parts).find((p) => p.name === "legL");
  assert.ok(legL.filled > 0, "the leg's top is painted up under the torso");
  assert.deepEqual([...legL.layer.data.slice((190 * 256 + 110) * 4, (190 * 256 + 110) * 4 + 4)], [40, 40, 200, 255], "with the leg's own colour");
});

it("the rest pose redraws the approved art exactly, on the ground row", () => {
  const { rig, img, base } = syntheticRig();
  const ch = buildCharacter(rig, base);
  const { image } = renderPose(ch, { view: "front", parts: {} });
  assert.equal(groundRow(image), GROUND_ROW);
  let diff = 0;
  for (let i = 0; i < image.data.length; i++) diff = Math.max(diff, Math.abs(image.data[i] - img.data[i]));
  assert.equal(diff, 0);
});

it("children follow their parent: turning the torso carries the head and arms about the hips", () => {
  const { rig, base } = syntheticRig();
  const ch = buildCharacter(rig, base);
  const w = worldTransforms(ch.front, { view: "front", parts: { torso: { rot: 90 } } });
  // The neck (head pivot, 80 px above the hips) swings to the right of the hips when the torso turns 90 degrees clockwise.
  closeP(apply(w.get("head"), [128, 120]), [128 + 80, 200]);
  closeP(apply(w.get("legL"), [114, 200]), [114, 200], 1e-9);
});

it("every walk and sit frame keeps the feet on the ground row: no anchor drift", () => {
  const { rig, base } = syntheticRig();
  const ch = buildCharacter(rig, base);
  const clips = clipsFor(rig);
  for (const name of ["walk_SE", "walk_NE", "run_SW", "sit_NE", "type_NW", "celebrate", "turn_SE_NE"]) {
    for (const pose of clips[name].poses) {
      const { image } = renderPose(ch, pose);
      assert.equal(groundRow(image), GROUND_ROW, name);
      assert.equal(components(image).filter((n) => n >= 20).length, 1, `${name}: the figure stays in one piece`);
    }
  }
  assert.deepEqual(REQUIRED_CLIPS.filter((c) => !clips[c]), []);
});

it("the walk swings the legs in opposition and the arms against them", () => {
  const { rig } = syntheticRig();
  const p0 = locomotionPose(rig, { view: "front", s: 1 }, 0), p4 = locomotionPose(rig, { view: "front", s: 1 }, 0.5);
  assert.ok(p0.parts.legL.rot < 0 && p0.parts.legR.rot > 0, "left foot forward (to screen right) as the right trails");
  close(p0.parts.legL.rot, -p4.parts.legL.rot, 1e-9);
  assert.ok(Math.sign(p0.parts.armL.rot) === -Math.sign(p0.parts.legL.rot), "the arm on the leading leg's side swings back");
  // The west-facing walk mirrors the motion.
  close(locomotionPose(rig, { view: "front", s: -1 }, 0).parts.legL.rot, -p0.parts.legL.rot, 1e-9);
});

it("keyframe curves hit their keys and loop", () => {
  const k = [[0, 0], [0.25, 10], [0.5, 0], [0.75, -10]];
  close(curve(k, 0), 0); close(curve(k, 0.25), 10); close(curve(k, 0.75), -10); close(curve(k, 1.25), 10);
  assert.ok(curve(k, 0.1) > 0 && curve(k, 0.1) < 10);
});

it("rendering is deterministic", () => {
  const { rig, base } = syntheticRig();
  const ch = buildCharacter(rig, base);
  const pose = locomotionPose(rig, { view: "front", s: 1 }, 0.3);
  assert.deepEqual(renderPose(ch, pose).image.data, renderPose(ch, pose).image.data);
});

it("bilinear drawing at identity copies pixels exactly", () => {
  const src = createImage(8, 8);
  for (let i = 0; i < src.data.length; i += 4) src.data.set([i % 255, (i * 3) % 255, 7, i % 3 ? 255 : 128], i);
  const dst = createImage(8, 8);
  drawTransformed(dst, src, IDENTITY);
  assert.deepEqual(dst.data, src.data);
});

it("atlas packing stores identical frames once, names them all, and reads them back", () => {
  const a = createImage(256, 256), b = createImage(256, 256);
  a.data.fill(255, 0, 4); b.data.set([1, 2, 3, 255], 4 * 1000);
  const { image, json, cells, columns } = packAtlas([["walk_SE", [a, b, a]], ["stand_SE", [a]]]);
  assert.equal(cells, 2);
  assert.equal(columns, 8);
  assert.deepEqual([image.width, image.height], [2048, 256]);
  assert.deepEqual(json.animations.walk_SE, ["walk_SE/00", "walk_SE/01", "walk_SE/02"]);
  assert.deepEqual(json.frames["walk_SE/02"].frame, json.frames["stand_SE/00"].frame);
  assert.deepEqual(json.frames["walk_SE/01"].frame, { x: 256, y: 0, w: 256, h: 256 });
  assert.deepEqual(json.frames["walk_SE/00"].anchor, { x: 0.5, y: 244 / 256 });
  assert.deepEqual(frameFromAtlas(image, json, "walk_SE/01").data, b.data);
  assert.deepEqual(json.meta.size, { w: 2048, h: 256 });
});

it("an atlas with more than 128 distinct cells widens to 16 columns to stay within 4096 px", () => {
  const frames = Array.from({ length: 130 }, (_, i) => { const f = createImage(256, 256); f.data[3] = 1 + i; return f; });
  const { image, columns } = packAtlas([["x", frames]], { maxSide: 4096 });
  assert.equal(columns, 16);
  assert.ok(image.width <= 4096 && image.height <= 4096);
});

it("the source sheet is the agreed 2048 x 768, 8 x 3 layout on pure magenta", () => {
  const f = createImage(256, 256);
  const sheet = sourceSheet([Array(8).fill(f), Array(8).fill(f), Array(8).fill(f)]);
  assert.deepEqual([sheet.width, sheet.height], [2048, 768]);
  assert.deepEqual([...sheet.data.slice(0, 4)], [255, 0, 255, 255]);
  assert.throws(() => sourceSheet([Array(7).fill(f), Array(8).fill(f), Array(8).fill(f)]), /8 frames/);
  assert.deepEqual(solidBounds(sheet, 255), [0, 0, 2047, 767]);
});
