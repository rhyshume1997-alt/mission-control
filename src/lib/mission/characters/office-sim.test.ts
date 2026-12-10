import assert from "node:assert/strict";
import { it } from "node:test";
import { characterIds, type CharacterId } from "./manifest.ts";
import type { CharacterStatus, Place } from "./office-state.ts";
import { positionFor } from "./office-layout.ts";
import { GRID, cellOf, createWorld, findPath, furnitureGrid, seeded, step, visualFor, type World } from "./office-sim.ts";

const status = (id: CharacterId, over: Partial<CharacterStatus> = {}): CharacterStatus => ({
  id, presence: "available", state: "idle", reason: "test", place: "station", taskId: null, partner: null, oneShot: null, counts: { running: 0, waiting: 0, queued: 0 }, ...over,
});
const everyone = (over: Partial<Record<CharacterId, Partial<CharacterStatus>>> = {}) => characterIds.map((id) => status(id, over[id]));
const idx = (c: { c: number; r: number }) => c.r * GRID.cols + c.c;

/** Runs the office for `seconds` in 0.1 s steps, calling `each` after every step. */
function run(world: World, statuses: CharacterStatus[], seconds: number, rng = seeded(1), each?: (w: World) => void) {
  for (let t = 0; t < seconds; t += 0.1) { step(world, statuses, 0.1, rng); each?.(world); }
  return world;
}

it("the floor grid blocks furniture but leaves the floor walkable", () => {
  const blocked = furnitureGrid();
  const share = blocked.reduce((n, b) => n + b, 0) / blocked.length;
  assert.ok(share > 0.05 && share < 0.45, `blocked share ${share}`);
});

it("paths go round furniture, never through it or across a blocked corner", () => {
  const blocked = furnitureGrid();
  const free: number[] = [];
  blocked.forEach((b, i) => { if (!b) free.push(i); });
  const rng = seeded(7);
  let found = 0;
  for (let n = 0; n < 300; n++) {
    const a = free[Math.floor(rng() * free.length)]!, b = free[Math.floor(rng() * free.length)]!;
    const from = { c: a % GRID.cols, r: Math.floor(a / GRID.cols) }, to = { c: b % GRID.cols, r: Math.floor(b / GRID.cols) };
    const path = findPath(blocked, from, to);
    if (!path) continue;
    found++;
    let prev = from;
    for (const cell of path) {
      assert.equal(blocked[idx(cell)], 0, "path enters furniture");
      assert.ok(Math.abs(cell.c - prev.c) <= 1 && Math.abs(cell.r - prev.r) <= 1, "path jumps");
      if (cell.c !== prev.c && cell.r !== prev.r) {
        assert.equal(blocked[idx({ c: cell.c, r: prev.r })], 0, "cuts a corner");
        assert.equal(blocked[idx({ c: prev.c, r: cell.r })], 0, "cuts a corner");
      }
      prev = cell;
    }
    assert.deepEqual(prev, to);
  }
  assert.ok(found > 250, `only ${found} of 300 random walks had a route`);
});

it("every character can walk from its station to every shared place and back", () => {
  const blocked = furnitureGrid();
  const places: Place[] = ["station", "collab", "approvals", "rest"];
  for (const id of characterIds) for (const place of places) {
    const all = everyone({ [id]: { place } });
    const from = cellOf(positionFor(status(id), everyone()));
    const to = cellOf(positionFor(all.find((s) => s.id === id)!, all));
    assert.ok(findPath(blocked, from, to), `${id} cannot reach ${place}`);
  }
});

it("a status change walks the character there over time instead of teleporting", () => {
  const rng = seeded(3);
  const before = everyone();
  const world = createWorld(before, rng);
  const claude = () => world.agents.find((a) => a.id === "claude")!;
  const start = { x: claude().x, y: claude().y };
  const after = everyone({ claude: { place: "collab", state: "review" } });
  const target = positionFor(after.find((s) => s.id === "claude")!, after);
  step(world, after, 0.1, rng);
  assert.equal(claude().activity, "walking");
  assert.ok(Math.hypot(claude().x - start.x, claude().y - start.y) < 2, "moved too far in one step");
  run(world, after, 60, rng);
  assert.ok(Math.hypot(claude().x - target.x, claude().y - target.y) < 0.01, "did not arrive");
  assert.equal(claude().activity, "talking");
  assert.equal(visualFor(claude(), after.find((s) => s.id === "claude")).state, "review");
});

it("work is shown only for a live task at the station", () => {
  const rng = seeded(4);
  const live = everyone({ chatgpt: { presence: "live", taskId: "t-1", state: "type" } });
  const world = run(createWorld(live, rng), live, 1, rng);
  const chatgpt = world.agents.find((a) => a.id === "chatgpt")!;
  assert.equal(chatgpt.activity, "working");
  assert.equal(visualFor(chatgpt, live.find((s) => s.id === "chatgpt")).state, "type");
  for (const a of world.agents.filter((a) => a.id !== "chatgpt")) assert.notEqual(a.activity, "working", `${a.id} shown working with no task`);
});

it("idle characters stroll and come back; live, disconnected and absent ones never do", () => {
  const rng = seeded(5);
  const statuses = everyone({
    claude: { presence: "live", taskId: "t-1", state: "build" },
    gemini: { presence: "disconnected" },
    grok: { presence: "not_connected" },
  });
  const world = createWorld(statuses, rng);
  const strolled = new Set<CharacterId>();
  run(world, statuses, 600, rng, (w) => { for (const a of w.agents) if (a.wandering) strolled.add(a.id); });
  for (const id of ["claude", "gemini", "grok"] as const) assert.ok(!strolled.has(id), `${id} wandered`);
  assert.ok(["ozo", "chatgpt", "qwen", "meta"].filter((id) => strolled.has(id as CharacterId)).length >= 3, `few strolls: ${[...strolled]}`);
  assert.equal(world.agents.find((a) => a.id === "gemini")!.activity, "sleeping");
  const grok = world.agents.find((a) => a.id === "grok")!;
  assert.equal(grok.activity, "absent");
  assert.ok(visualFor(grok, statuses.find((s) => s.id === "grok")).dimmed);
});

it("a stroll is cut short when real work arrives", () => {
  const rng = seeded(6);
  const idle = everyone();
  const world = createWorld(idle, rng);
  const meta = () => world.agents.find((a) => a.id === "meta")!;
  for (let t = 0; t < 900 && !meta().wandering; t += 0.1) step(world, idle, 0.1, rng);
  assert.ok(meta().wandering, "meta never strolled");
  const busy = everyone({ meta: { presence: "live", taskId: "t-9", state: "draw" } });
  step(world, busy, 0.1, rng);
  assert.equal(meta().wandering, false);
  run(world, busy, 60, rng);
  assert.equal(meta().activity, "working");
});

it("characters do not stand in the same floor cell while walking past each other", () => {
  const rng = seeded(8);
  const home = everyone();
  const world = createWorld(home, rng);
  // Everyone heads for the collaboration table at once, crossing paths.
  const meeting = everyone(Object.fromEntries(characterIds.map((id) => [id, { place: "collab" as Place }])));
  let clashes = 0, samples = 0;
  run(world, meeting, 40, rng, (w) => {
    const walking = w.agents.filter((a) => a.path.length > 1);
    const cells = walking.map((a) => idx(cellOf(a)));
    samples++;
    if (new Set(cells).size < cells.length) clashes++;
  });
  assert.ok(clashes / samples < 0.05, `walkers shared a cell in ${clashes} of ${samples} steps`);
  for (const a of world.agents) assert.equal(a.activity, "talking", `${a.id} did not reach the table`);
});

it("is deterministic for a given seed", () => {
  const statuses = everyone({ qwen: { presence: "live", taskId: "t", state: "build" } });
  const a = run(createWorld(statuses, seeded(11)), statuses, 300, seeded(11));
  const b = run(createWorld(statuses, seeded(11)), statuses, 300, seeded(11));
  assert.deepEqual(a.agents.map((x) => [x.x, x.y, x.activity]), b.agents.map((x) => [x.x, x.y, x.activity]));
});

it("depth puts a character on the sofa in front of the sofa, and otherwise orders by floor position", () => {
  const rng = seeded(9);
  const resting = everyone({ ozo: { place: "rest" } });
  const world = run(createWorld(resting, rng), resting, 60, rng);
  const ozo = world.agents.find((a) => a.id === "ozo")!;
  const point = positionFor(resting.find((s) => s.id === "ozo")!, resting);
  assert.equal(visualFor(ozo, resting[0]).depth, point.z ?? point.y);
});

it("standing up: a character with standing-up frames stays at its desk for them before walking off; bounded, and never when disconnected", () => {
  const live = { claude: { presence: "live" as const, state: "type" as const, taskId: "t1" } };
  const away = { claude: { presence: "live" as const, state: "wait" as const, place: "approvals" as Place, taskId: "t1" } };
  const start = () => { const w = createWorld(everyone(live), seeded(3)); run(w, everyone(live), 0.5); return w; };
  const claude = (w: World) => w.agents.find((a) => a.id === "claude")!;
  const desk = positionFor(status("claude", live.claude), everyone(live));

  // Without frames (the DOM office): leaves at once.
  const plain = start();
  assert.equal(claude(plain).activity, "working");
  run(plain, everyone(away), 0.3);
  assert.ok(claude(plain).x !== desk.x || claude(plain).y !== desk.y, "walks off at once");

  // With 0.5 s of standing-up frames: still at the desk after 0.4 s, gone after 0.7 s.
  const w = start();
  w.standUp = { claude: 0.5 };
  run(w, everyone(away), 0.4);
  assert.deepEqual([claude(w).x, claude(w).y], [desk.x, desk.y], "stands up first");
  assert.equal(claude(w).activity, "walking");
  run(w, everyone(away), 0.3);
  assert.ok(claude(w).x !== desk.x || claude(w).y !== desk.y, "then walks");

  // Bounded.
  const long = start();
  long.standUp = { claude: 1e6 };
  run(long, everyone(away), 0.1);
  assert.ok(claude(long).rising! <= 30);

  // Disconnected: no waiting.
  const gone = start();
  gone.standUp = { claude: 0.5 };
  run(gone, everyone({ claude: { presence: "disconnected", state: "sleep", place: "rest" } }), 0.3);
  assert.ok(claude(gone).x !== desk.x || claude(gone).y !== desk.y, "walks to rest at once");

  // The task resumes while standing up: the wait is cancelled and the character is back at work.
  const back = start();
  back.standUp = { claude: 0.5 };
  run(back, everyone(away), 0.2);
  run(back, everyone(live), 0.3);
  assert.equal(claude(back).rising, 0);
  assert.equal(claude(back).activity, "working");
});
