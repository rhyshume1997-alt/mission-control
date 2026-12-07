import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { characterIds, type CharacterId } from "./manifest.ts";
import type { CharacterStatus } from "./office-state.ts";
import { drinksSpot, positionFor, props, seats } from "./office-layout.ts";
import { GRID, cellOf, createWorld, findPath, furnitureGrid, homeFor, propCells, seeded, step, visualFor, type Agent, type World } from "./office-sim.ts";
import { patrolRound, personalities, pickIdle, type IdleKind } from "./office-idle.ts";
import { advanceIncident, idlePoses, isInspecting, isoPose, noIncidentCheck, noteIncident, poseLabel, sysIncident } from "./office-behaviour.ts";
import { buildRegistry, clipMethod, coverage, hasClip, isDirectional, parseClipName, registryRows } from "./clip-registry.ts";
import { nextMotion, parsePackManifest, type MotionInput, type PackClip } from "./pack-v02.ts";
import { rendererFor } from "./office-view.ts";
import { projection, roomToFloor } from "./office-iso.ts";

const status = (id: CharacterId, over: Partial<CharacterStatus> = {}): CharacterStatus => ({
  id, presence: "available", state: "idle", reason: "test", place: "station", taskId: null, partner: null, oneShot: null, counts: { running: 0, waiting: 0, queued: 0 }, ...over,
});
const everyone = (over: Partial<Record<CharacterId, Partial<CharacterStatus>>> = {}) => characterIds.map((id) => status(id, over[id]));
const idx = (c: { c: number; r: number }) => c.r * GRID.cols + c.c;
const agentOf = (w: World, id: CharacterId) => w.agents.find((a) => a.id === id)!;
function run(world: World, statuses: CharacterStatus[] | (() => CharacterStatus[]), seconds: number, rng = seeded(1), each?: (w: World) => void) {
  for (let t = 0; t < seconds; t += 0.1) { step(world, typeof statuses === "function" ? statuses() : statuses, 0.1, rng); each?.(world); }
  return world;
}
const sameCell = (w: World): string | null => {
  const seen = new Map<number, CharacterId>();
  for (const a of w.agents) {
    const i = idx(cellOf(a));
    if (seen.has(i)) return `${seen.get(i)} and ${a.id} in cell ${i}`;
    seen.set(i, a.id);
  }
  return null;
};

// ---------------------------------------------------------------------------------------------------------------------
// Navigation.
// ---------------------------------------------------------------------------------------------------------------------
it("the nav grid blocks the plants and the drinks cooler as well as the furniture, and paths go round them", () => {
  const blocked = furnitureGrid();
  for (const p of props) {
    const { from, to } = propCells(p.at, p.half);
    for (let r = from.r; r <= to.r; r++) for (let c = from.c; c <= to.c; c++) assert.equal(blocked[idx({ c, r })], 1, `${p.id} cell ${c},${r}`);
  }
  // Across the back wall, past the cooler: the path never enters a blocked cell.
  const cooler = cellOf(props.find((p) => p.id === "drinks")!.at);
  const from = { c: cooler.c - 4, r: cooler.r }, to = { c: cooler.c + 4, r: cooler.r };
  const path = findPath(blocked, from, to)!;
  assert.ok(path, "a way round the cooler");
  for (const cell of path) assert.equal(blocked[idx(cell)], 0);
  assert.equal(blocked[idx(cellOf(drinksSpot))], 0, "the spot in front of the cooler is walkable");
});

it("every place a status or an idle trip can put a character is in its own cell", () => {
  const cells = new Map<number, string>();
  const add = (name: string, p: { x: number; y: number }) => {
    const i = idx(cellOf(p));
    assert.ok(!cells.has(i), `${name} shares a cell with ${cells.get(i)}`);
    cells.set(i, name);
  };
  for (const id of characterIds) add(`${id}'s desk`, positionFor(status(id), everyone()));
  for (const [place, list] of Object.entries(seats)) list.forEach((p, n) => add(`${place} ${n}`, p));
  add("drinks", drinksSpot);
});

it("reservation: with everyone on simulated idle life for ten minutes, no two characters ever stand in the same cell", () => {
  const statuses = everyone();
  const world = createWorld(statuses, seeded(3));
  for (const a of world.agents) a.restless = 1 + characterIds.indexOf(a.id);
  const kinds = new Set<string>();
  // Seats that lie inside a piece (on the sofa, at the table's far side): standing there, or stepping off one, is allowed.
  const insideOk = new Set(Object.values(seats).flat().filter((p) => p.z !== undefined).map((p) => idx(cellOf(p))));
  run(world, statuses, 600, seeded(3), (w) => {
    const clash = sameCell(w);
    assert.equal(clash, null, `at ${w.time.toFixed(1)} s: ${clash}`);
    for (const a of w.agents) {
      if (a.idle) kinds.add(a.idle.kind);
      // Nobody walks through furniture: a blocked cell is only ever a seat that lies inside a piece (the sofa).
      if (w.blocked[idx(cellOf(a))]) assert.ok(insideOk.has(idx(cellOf(a))) || idx(cellOf(a)) === idx(cellOf(a.goal)) || idx(cellOf(a)) === idx(cellOf(a.home.point)), `${a.id} inside furniture at ${JSON.stringify(cellOf(a))} going to ${JSON.stringify(cellOf(a.goal))} (${a.idle?.kind})`);
    }
  });
  for (const k of ["wander", "visit", "drink", "patrol", "potter"]) assert.ok(kinds.has(k), `no ${k} in ten minutes (${[...kinds].join(", ")})`);
});

it("reservation: two characters walking head-on through each other's cells pass without sharing a cell, and both arrive", () => {
  const statuses = everyone({ grok: { presence: "live", taskId: "t1", place: "approvals", state: "wait" }, meta: { presence: "live", taskId: "t2", place: "approvals", state: "wait" } });
  const world = createWorld(everyone(), seeded(4), { idleLife: false });
  // Grok and Meta start where the other is going, roughly.
  const g = agentOf(world, "grok"), m = agentOf(world, "meta");
  [g.x, g.y] = [80, 60];
  [m.x, m.y] = [20, 60];
  run(world, statuses, 40, seeded(4), (w) => assert.equal(sameCell(w), null, `at ${w.time.toFixed(1)} s`));
  for (const a of [g, m]) assert.equal(a.activity, "waiting", `${a.id} reached the approvals station`);
});

// ---------------------------------------------------------------------------------------------------------------------
// Behaviour selection: genuine states beat simulated idle life.
// ---------------------------------------------------------------------------------------------------------------------
/** Runs until the character is on an idle trip away from its desk. */
function onATrip(world: World, statuses: CharacterStatus[], id: CharacterId): Agent {
  const a = agentOf(world, id);
  a.restless = 0;
  for (let i = 0; i < 300 && !(a.idle && a.idle.kind !== "doze" && a.path.length > 2); i++) step(world, statuses, 0.1, seeded(i));
  assert.ok(a.idle && a.idle.kind !== "doze", `${id} set off on an idle trip`);
  return a;
}

for (const [what, over] of [
  ["a running task", { presence: "live", taskId: "t1", state: "type" }],
  ["an approval wait", { presence: "live", taskId: "t1", state: "wait", place: "approvals" }],
  ["a failed run", { oneShot: { state: "frustrated", key: "fail:t1:1", reason: "A task failed." } }],
] as const) {
  it(`genuine state beats idle life: ${what} ends the idle trip at once and takes the character where the record says`, () => {
    const idle = everyone();
    const world = createWorld(idle, seeded(5));
    const a = onATrip(world, idle, "chatgpt");
    const real = everyone({ chatgpt: over as Partial<CharacterStatus> });
    step(world, real, 0.1, seeded(1));
    assert.equal(a.idle, null, "idle life ended");
    if (what === "a failed run") assert.equal(a.react?.state, "frustrated", "it will react at its desk");
    assert.equal(a.wandering, false);
    run(world, real, 60);
    const target = homeFor(world.blocked, real.find((s) => s.id === "chatgpt")!, real).point;
    assert.ok(Math.abs(a.x - target.x) < 0.01 && Math.abs(a.y - target.y) < 0.01, `${a.id} is where the record puts it`);
    if (what !== "a failed run") {
      const pose = isoPose(a, real.find((s) => s.id === "chatgpt"), { typingFrames: true, checking: false });
      assert.ok(!idlePoses.has(pose), `pose ${pose} is not idle`);
    }
  });
}

it("a failed run plays its reaction at the desk once, then idle life may resume; a finished run celebrates", () => {
  const world = createWorld(everyone(), seeded(6));
  const fail = everyone({ claude: { oneShot: { state: "frustrated", key: "fail:x", reason: "A task failed." } } });
  step(world, fail, 0.1, seeded(1));
  const a = agentOf(world, "claude");
  assert.equal(a.react?.state, "frustrated");
  assert.equal(isoPose(a, fail[1], { typingFrames: false, checking: false }), "frustrated");
  assert.equal(visualFor(a, fail[1]).state, "frustrated");
  run(world, fail, 3);
  assert.equal(a.react, null, "played once");
  run(world, fail, 3);
  assert.equal(a.react, null, "not replayed while the same record stays");
  const done = everyone({ claude: { oneShot: { state: "celebrate", key: "run:y", reason: "Finished a task." } } });
  step(world, done, 0.1, seeded(1));
  assert.equal((a as Agent).react?.state, "celebrate", "narrowing reset after step");
  assert.equal(poseLabel.celebrating, "Finished a task");
});

it("a one-shot already on record when the office opens is not replayed", () => {
  const st = everyone({ gemini: { oneShot: { state: "celebrate", key: "run:old", reason: "Finished a task." } } });
  const world = createWorld(st, seeded(1));
  step(world, st, 0.1, seeded(1));
  assert.equal(agentOf(world, "gemini").react, null);
});

it("real collaboration: the reviewer walks to the author and they face each other; nothing without a recorded partner", () => {
  const st = everyone({
    claude: { presence: "live", place: "collab", state: "wait", partner: "chatgpt", taskId: "root" },
    chatgpt: { presence: "live", place: "collab", state: "review", partner: "claude", taskId: "t2" },
  });
  const blocked = furnitureGrid();
  const author = homeFor(blocked, st.find((s) => s.id === "claude")!, st);
  const reviewer = homeFor(blocked, st.find((s) => s.id === "chatgpt")!, st);
  const authorSeat = positionFor(st.find((s) => s.id === "claude")!, st);
  assert.deepEqual(author.point, authorSeat, "the author stays in its seat");
  const d = Math.max(Math.abs(cellOf(reviewer.point).c - cellOf(authorSeat).c), Math.abs(cellOf(reviewer.point).r - cellOf(authorSeat).r));
  assert.ok(d >= 1 && d <= 3, `the reviewer stands beside the author (${d} cells)`);
  assert.deepEqual(reviewer.face, authorSeat);
  assert.deepEqual(author.face, reviewer.point);
  // Neither hides the other, for every pair: in the isometric office they stand side by side on screen.
  for (const au of characterIds) for (const rv of characterIds) {
    if (au === rv) continue;
    const pair = everyone({
      [au]: { presence: "live", place: "collab", state: "wait", partner: rv, taskId: "root" },
      [rv]: { presence: "live", place: "collab", state: "review", partner: au, taskId: "t2" },
    });
    const at = positionFor(pair.find((s) => s.id === au)!, pair);
    assertSideBySide(at, homeFor(blocked, pair.find((s) => s.id === rv)!, pair).point, `${rv} reviewing ${au}`);
  }
  // A partner the other does not name back is not a collaboration.
  const one = everyone({ chatgpt: { presence: "live", place: "collab", state: "review", partner: "claude", taskId: "t2" } });
  assert.equal(homeFor(blocked, one.find((s) => s.id === "chatgpt")!, one).face, null);
});

/** Two characters facing each other stand side by side on screen in the isometric office, neither hiding the other. */
function assertSideBySide(a0: { x: number; y: number }, b0: { x: number; y: number }, what: string) {
  const p = projection(1920, 1080);
  const a = p.toScreen(roomToFloor(a0)), b = p.toScreen(roomToFloor(b0));
  assert.ok(Math.abs(a.x - b.x) >= 0.55 * p.tile, `${what}: side by side on screen (${Math.round(Math.abs(a.x - b.x))} px apart)`);
  assert.ok(Math.abs(a.y - b.y) <= 0.15 * p.tile, `${what}: not in front of or behind (${Math.round(Math.abs(a.y - b.y))} px)`);
}

it("a visitor stands to one side of the colleague visited, never hiding them", () => {
  const st = everyone();
  let seen = 0;
  for (let n = 0; n < 6; n++) {
    const world = createWorld(st, seeded(40 + n));
    run(world, st, 600, seeded(140 + n), (w) => {
      for (const a of w.agents) {
        if (a.idle?.kind !== "visit" || !a.idle.face) continue;
        seen++;
        assertSideBySide(a.idle.face, a.idle.spot, `${a.id} visiting ${a.idle.visiting}`);
      }
    });
  }
  assert.ok(seen > 0, "no visit in an hour of simulated idle life");
});

it("visits only idle colleagues settled at their own desks, never anyone working; the tag says Idle", () => {
  const st = everyone(Object.fromEntries(characterIds.filter((id) => id !== "chatgpt").map((id) => [id, { presence: "live", taskId: `t-${id}`, state: "type" }])));
  const world = createWorld(st, seeded(8));
  run(world, st, 5);
  const a = agentOf(world, "chatgpt");
  for (let n = 0; n < 40; n++) {
    a.restless = 0;
    run(world, st, 30, seeded(n), (w) => assert.notEqual(agentOf(w, "chatgpt").idle?.kind, "visit", "visited someone who is working"));
  }
  assert.equal(poseLabel["idle-visit"], "Idle (visiting)");
});

it("dozing: after a long idle spell at the desk it dozes there (labelled Idle, drawn asleep), and a real task wakes it at once", () => {
  const st = everyone();
  const world = createWorld(st, seeded(9));
  const a = agentOf(world, "ozo");
  a.idleFor = personalities.ozo.dozeAfter + 1;
  a.restless = 0;
  run(world, st, 0.2);
  assert.equal(a.idle?.kind, "doze");
  assert.equal(isoPose(a, st[0], { typingFrames: true, checking: false }), "idle-doze");
  assert.match(poseLabel["idle-doze"], /^Idle/);
  assert.equal(visualFor(a, st[0]).state, "sleep");
  const work = everyone({ ozo: { presence: "live", taskId: "t", state: "type" } });
  run(world, work, 0.2);
  assert.equal(a.idle, null);
  assert.equal(a.activity, "working");
});

it("reduced motion: with idle life off, nobody leaves their desk in ten minutes", () => {
  const st = everyone();
  const world = createWorld(st, seeded(10), { idleLife: false });
  for (const a of world.agents) a.restless = 0;
  run(world, st, 600, seeded(10), (w) => { for (const a of w.agents) assert.ok(!a.idle && !a.wandering && a.path.length === 0, `${a.id} moved`); });
});

it("personality weights: Grok wanders most, Sys patrols and never sits on the sofa, Qwen stays near his racks", () => {
  const all = new Set<IdleKind>(["wander", "visit", "sofa", "drink", "patrol", "potter"]);
  const tally = (id: CharacterId) => {
    const rng = seeded(42), n: Record<string, number> = {};
    for (let i = 0; i < 2000; i++) { const k = pickIdle(id, all, rng)!; n[k] = (n[k] ?? 0) + 1; }
    return n;
  };
  const grok = tally("grok"), sys = tally("sys"), qwen = tally("qwen");
  assert.equal(Object.entries(grok).sort((a, b) => b[1] - a[1])[0]![0], "wander");
  assert.equal(Object.entries(sys).sort((a, b) => b[1] - a[1])[0]![0], "patrol");
  assert.equal(sys.sofa ?? 0, 0);
  assert.equal(sys.wander ?? 0, 0);
  assert.equal(Object.entries(qwen).sort((a, b) => b[1] - a[1])[0]![0], "potter");
  assert.equal(pickIdle("ozo", new Set(), seeded(1)), null, "nothing possible, nothing chosen");
  assert.ok(patrolRound.length >= 3);
});

// ---------------------------------------------------------------------------------------------------------------------
// Sys and genuine incidents.
// ---------------------------------------------------------------------------------------------------------------------
it("a Sys incident comes only from the host's Sys signal with open incidents; each change is inspected once", () => {
  const sig = (openIncidents: number, over: object = {}) => ({ sys: { openIncidents, highestSeverity: "high" as const, confirmedThreat: false, monitoringUnavailable: false, ...over } });
  assert.equal(sysIncident(null), null);
  assert.equal(sysIncident({}), null, "no signal (older host): no incident, a normal round");
  assert.equal(sysIncident({ sys: null }), null);
  assert.equal(sysIncident(sig(0)), null, "nothing open, nothing to inspect");
  assert.equal(sysIncident(sig(0, { monitoringUnavailable: true })), null, "monitoring unavailable is not an incident");
  const one = sysIncident(sig(1))!;
  assert.equal(one.text, "1 open security incident, highest high");
  const two = sysIncident(sig(2, { highestSeverity: "critical", confirmedThreat: true }))!;
  assert.notEqual(two.key, one.key);
  assert.match(two.text, /confirmed threat/);
  let c = noIncidentCheck;
  let r = noteIncident(c, one.key, true); c = r.check;
  assert.equal(r.started, true);
  r = noteIncident(c, one.key, true); c = r.check;
  assert.equal(r.started, false, "the same open incidents are not inspected again");
  r = noteIncident(c, two.key, false); c = r.check;
  assert.equal(r.started, false, "not while he cannot act on it");
  r = noteIncident(c, null, true);
  assert.equal(r.check.seen, null);
  // Closed while he is inspecting: he stops at once.
  let d = noteIncident(noIncidentCheck, one.key, true).check;
  d = advanceIncident(d, true, 100);
  assert.equal(isInspecting(d, true, 105), true);
  d = noteIncident(d, null, true).check;
  assert.equal(isInspecting(d, true, 105), false, "no open incidents, no inspection");
});

// ---------------------------------------------------------------------------------------------------------------------
// The clip registry.
// ---------------------------------------------------------------------------------------------------------------------
const packRaw = () => JSON.parse(readFileSync(new URL("../../../../public/characters/v0.2/manifest.json", import.meta.url), "utf8"));

it("registry: built from the pack manifest; Ozo and Claude are directional, the others not yet, and missing slots say so", () => {
  const r = buildRegistry(parsePackManifest(packRaw()));
  assert.ok(isDirectional(r, "ozo") && isDirectional(r, "claude"));
  for (const id of ["chatgpt", "gemini", "grok", "qwen", "meta", "sys"] as const) assert.equal(isDirectional(r, id), false, id);
  const walk = r.ozo.clips.walk_NE!;
  assert.equal(walk.frames, 8);
  assert.ok(walk.fps > 0 && walk.loop);
  assert.deepEqual(walk.anchor, [128, 244]);
  const rows = registryRows(r, "chatgpt");
  assert.ok(rows.some((x) => x.kind === "missing" && x.action === "walk" && x.direction === "SE"));
  assert.ok(rows.some((x) => x.kind === "other" && x.action === "idle"), "idle_front is listed as another clip");
  const cov = coverage(r, "ozo");
  assert.ok(cov.produced >= 16 && cov.produced < cov.of);
  assert.deepEqual(parseClipName("standup_NW"), { action: "standup", direction: "NW" });
  assert.deepEqual(parseClipName("idle_front"), { action: "idle", direction: null });
  assert.equal(buildRegistry(null).ozo.atlas, null, "no pack: everyone on v0.1");
  // Labels: the legacy breathing idle is a procedural effect; the generated directional frames are original frames.
  assert.equal(r.chatgpt.clips.idle_front!.method, "procedural effect");
  assert.equal(walk.method, "original frames");
  assert.equal(clipMethod({ quality: "x", technique: "skeletal rig" }), "rigged animation");
  assert.equal(clipMethod({ quality: "generated-art-provisional", source: "layered parts" }), "rigged animation");
});

it("registry: a new character's clips plug in from the manifest alone, with no code change", () => {
  const raw = packRaw();
  const walk = raw.characters.ozo.clips.walk_SE;
  raw.characters.chatgpt.clips.walk_SE = { ...walk, frameIds: walk.frameIds.map((f: string) => f) };
  raw.characters.chatgpt.clips.celebrate_SW = { ...walk, loop: false };
  const r = buildRegistry(parsePackManifest(raw));
  assert.equal(isDirectional(r, "chatgpt"), true);
  assert.equal(hasClip(r, "chatgpt", "celebrate_SW"), true);
  assert.ok(registryRows(r, "chatgpt").some((x) => x.kind === "produced" && x.action === "celebrate" && x.direction === "SW"));
});

it("clips: dozing uses sleep frames if produced, a reaction plays once per real event, a missing reaction falls back to v0.1", () => {
  const c = (loop: boolean, n = 4): PackClip => ({ frameIds: Array.from({ length: n }, (_, i) => `x/0${i}`), durationMs: Array(n).fill(100), loop, quality: "t", mirrored: false, anchor: [128, 244] });
  const clips = { stand_SE: c(false, 1), seated_NW: c(true, 1), sit_NW: c(false), sleep_NW: c(true), celebrate_SE: c(false), inspect_SE: c(true) };
  const base: MotionInput = { now: 0, moving: false, atDesk: true, working: false, heading: "se", desk: "NW", elsewhere: false, reducedMotion: false };
  let m = nextMotion({ kind: "seated", clip: "seated_NW", startedAt: 0 }, { ...base, dozing: true }, clips);
  assert.equal(m!.clip, "sleep_NW");
  m = nextMotion({ kind: "seated", clip: "seated_NW", startedAt: 0 }, { ...base, dozing: true }, { ...clips, sleep_NW: undefined as never });
  assert.equal(m!.clip, "seated_NW", "no sleep frames: seated");
  const react = { action: "celebrate" as const, key: "run:1" };
  const stand = { ...base, atDesk: false, react };
  m = nextMotion({ kind: "stand", clip: "stand_SE", startedAt: 0 }, { ...stand, now: 1000 }, clips);
  assert.equal(m!.kind, "react");
  m = nextMotion(m, { ...stand, now: 1200 }, clips);
  assert.equal(m!.kind, "react", "still playing");
  m = nextMotion(m, { ...stand, now: 1500 }, clips);
  assert.equal(m!.kind, "stand", "played once");
  m = nextMotion(m, { ...stand, now: 1700 }, clips);
  assert.equal(m!.kind, "stand", "not replayed for the same event");
  assert.equal(nextMotion({ kind: "stand", clip: "stand_SE", startedAt: 0 }, { ...stand, react: { action: "frustrated", key: "fail:1" } }, clips), null, "no frustrated frames: the v0.1 reaction");
  assert.equal(nextMotion(null, { ...base, atDesk: false, action: "inspect" }, clips)!.clip, "inspect_SE");
  assert.equal(nextMotion(null, { ...base, atDesk: false, action: "drink" }, clips)!.clip, "stand_SE", "no drink frames: stands");
});

// ---------------------------------------------------------------------------------------------------------------------
// Renderer fallback.
// ---------------------------------------------------------------------------------------------------------------------
it("renderer fallback: without WebGL or when the isometric office fails, the standard office is drawn and the page says why", () => {
  assert.deepEqual(rendererFor("iso", { webgl: true, isoFailed: null }), { renderer: "iso", fallback: null });
  const noGl = rendererFor("iso", { webgl: false, isoFailed: null });
  assert.equal(noGl.renderer, "dom");
  assert.match(noGl.fallback!, /no WebGL/);
  const failed = rendererFor("iso", { webgl: true, isoFailed: "context lost" });
  assert.equal(failed.renderer, "dom");
  assert.match(failed.fallback!, /context lost/);
  assert.equal(rendererFor("pixi", { webgl: false, isoFailed: null }).renderer, "dom");
  assert.deepEqual(rendererFor("canvas", { webgl: false, isoFailed: "x" }), { renderer: "canvas", fallback: null });
  assert.deepEqual(rendererFor("dom", { webgl: false, isoFailed: "x" }), { renderer: "dom", fallback: null });
});
