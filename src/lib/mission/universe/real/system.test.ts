import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { visibleGraph } from "../access.ts";
import { sampleFacts } from "../fixtures.ts";
import { buildUniverse, isSolidEdge } from "../model.ts";
import type { Vec3 } from "../layout.ts";
import { poseToPosition, type OrbitPose } from "./camera.ts";
import { CLEARANCE, FOV, frameFor, fromScene, PLANET, reframe, shotFor, systemMap, toScene, wholeShot, type SystemMap } from "./system.ts";

const graph = buildUniverse(sampleFacts());
const map = systemMap(graph);
const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");

/** Where a point lands on screen for an orbit pose, in normalised device coordinates. */
function project(pose: OrbitPose, aspect: number, p: Vec3) {
  const eye = poseToPosition(pose);
  const f = norm(sub(pose.target, eye));
  const r = norm(cross(f, { x: 0, y: 1, z: 0 }));
  const u = cross(r, f);
  const d = sub(p, eye);
  const depth = dot(d, f);
  const t = Math.tan((FOV * Math.PI) / 360);
  return { x: dot(d, r) / (depth * t * aspect), y: dot(d, u) / (depth * t), depth };
}
const sub = (a: Vec3, b: Vec3) => ({ x: a.x - b.x, y: a.y - b.y, z: a.z - b.z });
const dot = (a: Vec3, b: Vec3) => a.x * b.x + a.y * b.y + a.z * b.z;
const cross = (a: Vec3, b: Vec3) => ({ x: a.y * b.z - a.z * b.y, y: a.z * b.x - a.x * b.z, z: a.x * b.y - a.y * b.x });
const norm = (a: Vec3) => { const l = Math.hypot(a.x, a.y, a.z); return { x: a.x / l, y: a.y / l, z: a.z / l }; };
const close = (a: Vec3, b: Vec3, eps = 1e-6) => assert.ok(Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z) < eps, `${JSON.stringify(a)} ${JSON.stringify(b)}`);
const inView = (m: SystemMap, pose: OrbitPose, aspect: number, scene = (p: Vec3) => p) =>
  m.worlds.every((w) => {
    const s = project(pose, aspect, scene(w.pos));
    return s.depth > 0 && Math.abs(s.x) <= 1 && Math.abs(s.y) <= 1;
  });

test("the default shot is the whole universe: every world, its own state and every link it records", () => {
  assert.deepEqual(shotFor(map, null), { kind: "whole" });
  assert.deepEqual(shotFor(map, undefined), { kind: "whole" });
  assert.deepEqual(shotFor(map, "agent:missing"), { kind: "whole" }, "an unknown world is not a place to fly to");
  assert.deepEqual(map.worlds.map((w) => w.id), graph.nodes.map((n) => n.id), "every world, moons included");
  assert.ok(map.worlds.filter((w) => !w.parent).length >= 20);
  for (const w of map.worlds) {
    const n = graph.nodes.find((x) => x.id === w.id)!;
    assert.equal(w.state, n.state, w.id);
    assert.equal(w.stateLabel, n.stateLabel, w.id);
    assert.equal(w.planned, n.backing === "planned", w.id);
  }
  // Links come only from the graph's own edges, with the graph's own kind: nothing is promoted to look real.
  assert.ok(map.links.length > 0);
  for (const l of map.links) {
    const e = graph.edges.find((x) => x.id === l.id)!;
    assert.deepEqual([l.from, l.to, l.kind], [e.from, e.to, e.kind]);
  }
  assert.equal(map.links.length, graph.edges.filter((e) => e.from !== e.to).length);
  // Planets never touch, so each can be drawn and picked as a full globe.
  for (const a of map.worlds) for (const b of map.worlds) {
    if (a.id >= b.id) continue;
    const gap = Math.hypot(a.pos.x - b.pos.x, a.pos.y - b.pos.y, a.pos.z - b.pos.z) - a.radius - b.radius;
    assert.ok(gap >= CLEARANCE - 1, `${a.id} ${b.id} ${gap}`);
  }
  // Every world is on screen at the canvas shapes of 1440x900, 1280x800, a tablet and a phone.
  for (const aspect of [762 / 520, 602 / 462, 1024 / 700, 390 / 500]) assert.ok(inView(map, wholeShot(map, aspect), aspect), String(aspect));
  // The same universe always lays out the same way.
  assert.deepEqual(systemMap(buildUniverse(sampleFacts())), map);
});

test("selecting a world flies in to it: that world becomes the detailed globe at the origin, without a jump", () => {
  for (const id of ["agent:gemini", "system:energy", "service:electricity", "agent:ozo", "project:p1"]) {
    assert.deepEqual(shotFor(map, id), { kind: "world", id });
    const w = map.worlds.find((x) => x.id === id)!;
    const f = frameFor(map, id);
    close(toScene(f, w.pos), { x: 0, y: 0, z: 0 });
    assert.ok(Math.abs(w.radius * f.scale - PLANET) < 1e-9, "drawn at the detailed globe's size");
    close(fromScene(f, toScene(f, w.pos)), w.pos);
  }
  // A change of frame moves the camera and its target with the universe, so the picture does not change.
  const from = frameFor(map, "agent:claude"), to = frameFor(map, "agent:gemini");
  const shot = wholeShot(map, 1.47);
  const before: OrbitPose = { ...shot, target: toScene(from, shot.target), distance: shot.distance * from.scale };
  const eye = reframe(from, to, poseToPosition(before));
  const target = reframe(from, to, before.target);
  const after: OrbitPose = { target, azimuth: before.azimuth, elevation: before.elevation, distance: Math.hypot(eye.x - target.x, eye.y - target.y, eye.z - target.z) };
  close(poseToPosition(after), eye, 1e-6);
  for (const w of map.worlds) {
    const a = project(before, 1.47, toScene(from, w.pos)), b = project(after, 1.47, toScene(to, w.pos));
    assert.ok(Math.abs(a.x - b.x) < 1e-9 && Math.abs(a.y - b.y) < 1e-9, w.id);
  }
});

test("back flies out to the whole universe from any world", () => {
  for (const id of ["agent:gemini", "service:electricity", "project:p4"]) {
    const f = frameFor(map, id);
    assert.deepEqual(shotFor(map, null), { kind: "whole" });
    const shot = wholeShot(map, 1.47);
    const scene: OrbitPose = { ...shot, target: toScene(f, shot.target), distance: shot.distance * f.scale };
    assert.ok(inView(map, scene, 1.47, (p) => toScene(f, p)), id);
    // Far enough out that the planets are drawn as the light instanced level of detail, not the close-up.
    assert.ok(Math.hypot(...Object.values(poseToPosition(scene))) > 1400, id);
  }
});

test("a viewer sees Ozo alone, and planned or demonstration data is never drawn as real", () => {
  for (const role of ["viewer", "none"] as const) {
    const m = systemMap(visibleGraph(graph, role));
    assert.deepEqual(m.worlds.map((w) => w.id), ["agent:ozo"]);
    assert.deepEqual(m.links, []);
    assert.doesNotMatch(JSON.stringify(m), /claude|project|business|Tolra/i);
    assert.ok(inView(m, wholeShot(m, 1.47), 1.47));
  }
  for (const facts of [sampleFacts({ fixture: true, simulated: true }), sampleFacts({ simulated: true })]) {
    const m = systemMap(buildUniverse(facts));
    assert.equal(m.links.some((l) => isSolidEdge(l.kind)), false);
    assert.ok(m.worlds.some((w) => w.planned));
    for (const w of m.worlds) assert.notEqual(w.state, "operational", w.id);
  }
});

test("the realistic view opens on the whole universe and every way out returns to it", () => {
  const view = read("../../../../components/mission/universe/real/orbital-view.ts");
  const page = read("../../../../components/mission/universe/universe-3d-real.tsx");
  // The first placement after the worlds are known is the whole-universe shot; "wide" is the whole universe.
  assert.match(view, /if \(!old && !last && !plan && !following\) place\(whole\(\)\)/);
  assert.match(view, /: close\s*\? \{[\s\S]*?\}\s*: whole\(\);/);
  // Escape and Home on the canvas and on a planet's name: deselect and fly out.
  assert.match(view, /if \(e\.key === "Escape"\) \{\s*e\.preventDefault\(\);\s*select\(null\);\s*go\(false\);/);
  assert.match(view, /if \(e\.key === "Home"\) \{\s*select\(null\);\s*go\(false\);/);
  assert.match(view, /if \(e\.key === "Escape" \|\| e\.key === "Home"\) \{\s*e\.preventDefault\(\);\s*select\(null\);\s*go\(false\);/);
  // Wide view and a page-level Back (no selection) both fly out.
  assert.match(page, /onClick=\{\(\) => scene\.current\?\.go\(false\)\}\s*>[\s\S]{0,400}?<span className="orbit-action-label">Wide view<\/span>/);
  assert.match(page, /if \(!selected\) scene\.current\?\.go\(false\);/);
  // Everything mode: a selection never flies. Only an explicit flight does, once the origin has moved to it.
  assert.match(page, /if \(pending\.current && world && world === data\.stationId\) \{\s*pending\.current = false;\s*scene\.current\?\.go\(true\);/);
  assert.doesNotMatch(page, /if \(selected\) setWorld\(selected\)/);
  assert.match(view, /if \(id === data\?\.stationId && near\) go\(true\);/);
  assert.match(page, /<option value="">Whole universe<\/option>/);
});
