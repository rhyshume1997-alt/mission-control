import assert from "node:assert/strict";
import { it } from "node:test";
import { characterIds, type CharacterId } from "./manifest.ts";
import type { CharacterStatus } from "./office-state.ts";
import { pieces, positionFor, props, seats, type Point } from "./office-layout.ts";
import { GRID, centreOf, createWorld, furnitureGrid, pieceCells, propCells, seeded, step } from "./office-sim.ts";
import { facingPiece, isoPose, sofaPoses } from "./office-behaviour.ts";
import {
  ACTOR_RADIUS, FLOOR, SOFA, actorBox, cellToScreen, depthOrder, drawnBefore, facingFor, floorToRoom, headingToBox, isoHeading, pieceBox, projection, propBox,
  roomToFloor, screenToCell, separateTags, sofaSeat, type Drawable, type FloorBox,
} from "./office-iso.ts";

const near = (a: number, b: number, eps = 1e-6) => Math.abs(a - b) <= eps;

it("room points and floor tiles convert both ways, and the floor is 16 by 7 tiles", () => {
  assert.equal(FLOOR.across, 16);
  assert.equal(FLOOR.deep, 7);
  for (const p of [{ x: 0, y: 30 }, { x: 100, y: 100 }, { x: 37.5, y: 72 }, { x: 91, y: 50 }]) {
    const back = floorToRoom(roomToFloor(p));
    assert.ok(near(back.x, p.x) && near(back.y, p.y), JSON.stringify(p));
  }
  assert.deepEqual(roomToFloor({ x: 50, y: 65 }), { u: 8, v: 3.5 });
});

it("every grid cell projects to the screen and back to the same cell, at desktop and tablet sizes", () => {
  for (const [w, h] of [[1500, 938], [900, 563], [320, 200]] as const) {
    const P = projection(w, h);
    for (let r = 0; r < GRID.rows; r++) for (let c = 0; c < GRID.cols; c++) {
      const s = cellToScreen(P, { c, r });
      assert.ok(s.x >= 0 && s.x <= w && s.y >= 0 && s.y <= h, `cell ${c},${r} off screen at ${w}x${h}`);
      assert.deepEqual(screenToCell(P, s), { c, r });
      const f = P.toFloor(s), want = roomToFloor(centreOf({ c, r }));
      assert.ok(near(f.u, want.u, 1e-9) && near(f.v, want.v, 1e-9));
    }
  }
});

it("the projection is 2:1 isometric, keeps the whole room and its walls in view, and grows nearer points downwards", () => {
  const P = projection(1600, 1000);
  const o = P.toScreen({ u: 0, v: 0 });
  const right = P.toScreen({ u: 1, v: 0 }), left = P.toScreen({ u: 0, v: 1 });
  assert.ok(near(right.x - o.x, P.tile / 2) && near(right.y - o.y, P.tile / 4));
  assert.ok(near(left.x - o.x, -P.tile / 2) && near(left.y - o.y, P.tile / 4));
  assert.ok(near(P.toScreen({ u: 3, v: 2 }, 1).y, P.toScreen({ u: 3, v: 2 }).y - P.lift), "height lifts by `lift`");
  const corners = [P.toScreen({ u: 0, v: 0 }, 2.4), P.toScreen({ u: 16, v: 0 }, 2.4), P.toScreen({ u: 0, v: 7 }), P.toScreen({ u: 16, v: 7 })];
  for (const c of corners) assert.ok(c.x >= 0 && c.x <= 1600 && c.y >= 0 && c.y <= 1000, JSON.stringify(c));
  assert.ok(P.toScreen({ u: 5, v: 5 }).y > P.toScreen({ u: 5, v: 4 }).y);
});

it("furniture is drawn on exactly the cells the simulation blocks", () => {
  const blocked = furnitureGrid();
  const covered = new Uint8Array(blocked.length);
  const P = projection(1600, 1000);
  for (const piece of pieces) {
    const b = pieceBox(piece);
    const { from, to } = pieceCells(piece);
    for (let r = from.r; r <= to.r; r++) for (let c = from.c; c <= to.c; c++) {
      covered[r * GRID.cols + c] = 1;
      const f = P.toFloor(cellToScreen(P, { c, r }));
      assert.ok(f.u > b.u0 && f.u < b.u1 && f.v > b.v0 && f.v < b.v1, `${piece.id}: cell ${c},${r} outside its drawn box`);
    }
  }
  for (const prop of props) {
    const { from, to } = propCells(prop.at, prop.half);
    const b = propBox(prop);
    for (let r = from.r; r <= to.r; r++) for (let c = from.c; c <= to.c; c++) {
      covered[r * GRID.cols + c] = 1;
      const f = P.toFloor(cellToScreen(P, { c, r }));
      assert.ok(f.u > b.u0 && f.u < b.u1 && f.v > b.v0 && f.v < b.v1, `${prop.id}: cell ${c},${r} outside its drawn box`);
    }
  }
  assert.deepEqual([...covered], [...blocked]);
});

const piece = (id: string, u0: number, u1: number, v0: number, v1: number): Drawable => ({ id, kind: "piece", box: { u0, u1, v0, v1 } });
const actor = (id: string, u: number, v: number): Drawable => ({ id, kind: "actor", box: actorBox({ u, v }) });

it("depth order: behind a desk is drawn first, in front is drawn after, a seat on the sofa is drawn over it", () => {
  const desk = piece("desk", 2, 5, 1, 1.8);
  assert.ok(drawnBefore(actor("behind", 3, 0.5), desk));
  assert.ok(drawnBefore(desk, actor("front", 3, 2.5)));
  assert.ok(drawnBefore(desk, actor("right-end", 5.5, 1.4)), "past the desk's far end along u is nearer");
  assert.ok(drawnBefore(actor("left-end", 1.5, 1.4), desk));
  const sofa = piece("sofa", 6, 10, 3.6, 4.2);
  assert.ok(drawnBefore(sofa, actor("seated", 8, 3.9)), "someone sitting on the sofa is drawn over it");
  const order = depthOrder([actor("front", 3, 2.5), desk, actor("behind", 3, 0.5), sofa, actor("seated", 8, 3.9)]);
  assert.ok(order.indexOf("behind") < order.indexOf("desk"));
  assert.ok(order.indexOf("desk") < order.indexOf("front"));
  assert.ok(order.indexOf("sofa") < order.indexOf("seated"));
  assert.equal(order.length, 5);
});

it("depth order is complete and consistent for the real office with characters anywhere on the floor", () => {
  const items: Drawable[] = pieces.map((p) => ({ id: p.id, kind: "piece", box: pieceBox(p) }));
  const blocked = furnitureGrid();
  let n = 0;
  for (let r = 0; r < GRID.rows; r += 3) for (let c = 0; c < GRID.cols; c += 3) {
    if (blocked[r * GRID.cols + c]) continue;
    items.push(actor(`a${n++}`, roomToFloor(centreOf({ c, r })).u, roomToFloor(centreOf({ c, r })).v));
  }
  const order = depthOrder(items);
  assert.equal(new Set(order).size, items.length);
  // Every pair separated on the floor is drawn in the order the separation demands.
  const at = new Map(order.map((id, i) => [id, i]));
  for (const a of items) for (const b of items) {
    if (a === b) continue;
    const aBehind = a.box.u1 <= b.box.u0 || a.box.v1 <= b.box.v0;
    const bBehind = b.box.u1 <= a.box.u0 || b.box.v1 <= a.box.v0;
    if (aBehind && !bBehind) assert.ok(at.get(a.id)! < at.get(b.id)!, `${a.id} should be behind ${b.id}`);
  }
});

it("headings follow screen direction, and left-facing headings mirror the one drawn view", () => {
  // Along the back wall (u grows) is down and to the right on screen; towards the viewer (v grows) is down and left.
  assert.equal(isoHeading({ x: 20, y: 50 }, { x: 30, y: 50 }), "se");
  assert.equal(isoHeading({ x: 30, y: 50 }, { x: 20, y: 50 }), "nw");
  assert.equal(isoHeading({ x: 20, y: 50 }, { x: 20, y: 60 }), "sw");
  assert.equal(isoHeading({ x: 20, y: 60 }, { x: 20, y: 50 }), "ne");
  assert.equal(isoHeading({ x: 20, y: 50 }, { x: 20, y: 50 }), null);
  assert.deepEqual(facingFor("se"), { flip: false, view: "front" });
  assert.deepEqual(facingFor("sw"), { flip: true, view: "front" });
  assert.deepEqual(facingFor("ne"), { flip: false, view: "back" });
  assert.deepEqual(facingFor("nw"), { flip: true, view: "back" });
});

// ---------------------------------------------------------------------------------------------------------------------
// Where settled characters are drawn (fixes for the first fixture screenshot, 7 December 2026).
// ---------------------------------------------------------------------------------------------------------------------
const status = (id: CharacterId, over: Partial<CharacterStatus> = {}): CharacterStatus => ({
  id, presence: "available", state: "idle", reason: "test", place: "station", taskId: null, partner: null, oneShot: null, counts: { running: 0, waiting: 0, queued: 0 }, ...over,
});
const boxOf = (id: string) => pieceBox(pieces.find((p) => p.id === id)!);
const overlap = (a: FloorBox, b: FloorBox) => a.u0 < b.u1 && b.u0 < a.u1 && a.v0 < b.v1 && b.v0 < a.v1;
/** Gap in tiles between a floor point and a floor rectangle (0 inside it). */
const gapTo = (f: { u: number; v: number }, b: FloorBox) => Math.hypot(Math.max(0, b.u0 - f.u, f.u - b.u1), Math.max(0, b.v0 - f.v, f.v - b.v1));
/** The "mixed" situation of the Character lab: Claude on a task, ChatGPT awaiting approval, Grok not connected. */
const mixed = () => characterIds.map((id) =>
  id === "claude" ? status(id, { presence: "live", state: "type", taskId: "simulated" })
  : id === "chatgpt" ? status(id, { presence: "live", state: "wait", place: "approvals", taskId: "simulated" })
  : id === "grok" ? status(id, { presence: "not_connected", place: "rest" })
  : status(id));

it("every place a character settles is drawn clear of all furniture, or seated on the sofa's cushions", () => {
  const lounge = boxOf("lounge");
  const points: [string, Point][] = [
    ...characterIds.map((id): [string, Point] => [`${id} at its station`, positionFor(status(id), [])]),
    ...Object.entries(seats).flatMap(([place, list]) => list.map((p, i): [string, Point] => [`${place} seat ${i}`, p])),
  ];
  let onSofa = 0;
  for (const [name, p] of points) {
    const f = roomToFloor(p);
    const seat = sofaSeat(f, lounge);
    if (seat) {
      onSofa++;
      // Seated on the cushion: inside the sofa, in front of its backrest, clear of its arms, at seat height.
      assert.equal(seat.height, SOFA.seat);
      assert.ok(seat.floor.v - ACTOR_RADIUS >= lounge.v0 + SOFA.back - 1e-9 && seat.floor.v < lounge.v1, `${name}: not on the cushion`);
      assert.ok(seat.floor.u - ACTOR_RADIUS > lounge.u0 + SOFA.arm && seat.floor.u + ACTOR_RADIUS < lounge.u1 - SOFA.arm, `${name}: in an arm`);
      for (const other of pieces) if (other.id !== "lounge") assert.ok(!overlap(actorBox(seat.floor), pieceBox(other)), `${name} overlaps ${other.id}`);
      continue;
    }
    for (const piece of pieces) assert.ok(!overlap(actorBox(f), pieceBox(piece)), `${name} (${p.x}, ${p.y}) stands inside ${piece.id}`);
  }
  assert.equal(onSofa, seats.rest.filter((p) => p.z !== undefined).length, "every sofa seat, and only those, seats someone on the sofa");
});

it("the chair at each workstation stands clear of every other piece of furniture", () => {
  for (const id of characterIds) {
    const f = roomToFloor(positionFor(status(id), []));
    const chair = { u0: f.u - 0.22, u1: f.u + 0.22, v0: f.v - 0.22, v1: f.v + 0.22 };
    for (const piece of pieces) if (piece.owner !== id) assert.ok(!overlap(chair, pieceBox(piece)), `${id}'s chair overlaps ${piece.id}`);
  }
});

it("Grok, not connected and resting, is drawn sitting on the sofa rather than standing inside it", () => {
  const statuses = mixed();
  const world = createWorld(statuses, seeded(1));
  const rng = seeded(1);
  for (let t = 0; t < 5; t += 0.1) step(world, statuses, 0.1, rng);
  const grok = world.agents.find((a) => a.id === "grok")!;
  const pose = isoPose(grok, statuses.find((s) => s.id === "grok"), { typingFrames: false, checking: false });
  assert.equal(pose, "absent");
  assert.ok(sofaPoses.has(pose));
  const lounge = boxOf("lounge");
  const raw = roomToFloor(grok);
  assert.ok(raw.v < lounge.v0 + SOFA.back, "the layout's seat lies in the sofa's backrest, which is why it is not drawn there");
  const seat = sofaSeat(raw, lounge);
  assert.ok(seat, "drawn seated on the sofa");
  // Drawn over the sofa, not behind it, because the seated figure is inside the sofa's rectangle.
  assert.ok(drawnBefore({ id: "lounge", kind: "piece", box: lounge }, { id: "grok", kind: "actor", box: actorBox(seat!.floor) }));
});

it("a character awaiting approval walks to the approvals station and settles beside it, facing it", () => {
  const before = characterIds.map((id) => status(id));
  const after = mixed();
  const world = createWorld(before, seeded(2));
  const rng = seeded(2);
  for (let t = 0; t < 1; t += 0.1) step(world, before, 0.1, rng);
  let settled = false;
  for (let t = 0; t < 60 && !settled; t += 0.1) {
    step(world, after, 0.1, rng);
    const a = world.agents.find((x) => x.id === "chatgpt")!;
    settled = a.activity === "waiting";
  }
  assert.ok(settled, "ChatGPT reached the approvals station");
  const chatgpt = world.agents.find((a) => a.id === "chatgpt")!;
  assert.deepEqual({ x: chatgpt.x, y: chatgpt.y }, positionFor(after.find((s) => s.id === "chatgpt")!, after));
  const pose = isoPose(chatgpt, after.find((s) => s.id === "chatgpt"), { typingFrames: false, checking: false });
  assert.equal(pose, "approvals");
  const station = boxOf("approvals");
  const f = roomToFloor(chatgpt);
  assert.ok(gapTo(f, station) <= 0.6, `first in line is ${gapTo(f, station).toFixed(2)} tiles from the station`);
  assert.equal(facingPiece(pose, "chatgpt"), "approvals");
  assert.equal(facingFor(headingToBox(f, station)!).flip, false, "faces the station (to the viewer's right)");
});

it("the approvals queue stays near the station: everyone in line is within two tiles of it", () => {
  const station = boxOf("approvals");
  for (const [i, p] of seats.approvals.entries()) assert.ok(gapTo(roomToFloor(p), station) <= 2, `place ${i} in line is ${gapTo(roomToFloor(p), station).toFixed(2)} tiles away`);
});

it("heading towards a box points at its centre, mirroring when the box is to the left on screen", () => {
  const desk = { u0: 2, u1: 4, v0: 1, v1: 2 };
  assert.equal(headingToBox({ u: 5, v: 1.5 }, desk), "nw");
  assert.equal(headingToBox({ u: 1, v: 1.5 }, desk), "se");
  assert.equal(headingToBox({ u: 3, v: 1.5 }, desk), null);
});

it("name tags that would overlap are moved up until none do; nearer tags keep their place", () => {
  const tags = [
    { id: "near", x: 100, y: 300, w: 120, h: 20 },
    { id: "behind", x: 130, y: 295, w: 120, h: 20 },
    { id: "further", x: 110, y: 290, w: 100, h: 20 },
    { id: "apart", x: 600, y: 295, w: 100, h: 20 },
  ];
  const ys = separateTags(tags);
  assert.equal(ys.near, 300);
  assert.equal(ys.apart, 295, "a tag with nothing near it does not move");
  const placed = tags.map((t) => ({ ...t, y: ys[t.id]! }));
  for (const a of placed) for (const b of placed) {
    if (a === b) continue;
    const xs = Math.abs(a.x - b.x) < (a.w + b.w) / 2, yy = a.y - a.h < b.y && b.y - b.h < a.y;
    assert.ok(!(xs && yy), `${a.id} and ${b.id} overlap`);
  }
  assert.ok(ys.behind! < 300 - 20 && ys.further! < ys.behind!, "moved up in order");
  assert.deepEqual(separateTags(tags), ys, "deterministic");
  // A fixed rectangle (a desk screen's writing) is never covered either.
  const screen = { x: 600, y: 280, w: 60, h: 30 };
  const moved = separateTags([{ id: "apart", x: 600, y: 295, w: 100, h: 20 }], 2, [screen]);
  assert.ok(moved.apart! <= screen.y - screen.h - 2, "moved above the screen's writing");
});

it("tags: a working character's tag keeps its place; a tag never drifts far from its character to clear a screen", () => {
  // Ozo's tag, under the writing of his own desk screen: clearing it would lift the tag 50 px, beyond its limit, so it stays.
  const screen = { x: 500, y: 300, w: 80, h: 40 };
  const ys = separateTags([{ id: "ozo", x: 505, y: 320, w: 110, h: 18, maxLift: 25, priority: 1 }], 2, [screen]);
  assert.equal(ys.ozo, 320);
  // A small lift is still taken.
  const small = separateTags([{ id: "ozo", x: 505, y: 270 + 18 + 2 - 10, w: 110, h: 18, maxLift: 25 }], 2, [{ x: 505, y: 270 + 18, w: 80, h: 10 }]);
  assert.ok(small.ozo! <= 270 + 18 - 10 - 2);
  // Priority: the working tag keeps its place even though it is further back; the neighbour moves.
  const pair = separateTags([{ id: "sys", x: 500, y: 330, w: 110, h: 18 }, { id: "ozo", x: 510, y: 325, w: 110, h: 18, priority: 1 }]);
  assert.equal(pair.ozo, 325);
  assert.ok(pair.sys! <= 325 - 18 - 2, "the other tag moves");
});

it("seated pack characters sit where their measured hands reach the desk edge, in front of the desk", async () => {
  const { reachSeat } = await import("./office-iso.ts");
  const { pieces } = await import("./office-layout.ts");
  const { PACK_REACH, DESK_TOP } = await import("./pack-v02.ts");
  for (const [id, scale] of [["ozo", 0.96], ["claude", 1.02]] as const) {
    const piece = pieces.find((p) => p.owner === id)!;
    const desk = pieceBox(piece);
    const st = { id, place: "station" } as Parameters<typeof import("./office-layout.ts").positionFor>[0];
    const { positionFor } = await import("./office-layout.ts");
    const seat = roomToFloor(positionFor(st, [st]));
    const hand = PACK_REACH[id]!;
    const height = 1.15 * scale;
    const g = reachSeat({ seat, desk, facing: "NW", hand, frame: 256, ground: [128, 244], height, deskTop: DESK_TOP });
    // In front of the desk (higher u), within its length, and not overlapping it.
    assert.ok(g.u - ACTOR_RADIUS >= desk.u1 - 1e-9, `${id} clear of the desk`);
    // On screen, the hand point (mirrored for north-west) lies on the desk's near edge at desk height, over the desk.
    const P = projection(1600, 900);
    const k = (height * P.tile) / 256;
    const feet = P.toScreen(g);
    const handAt = { x: feet.x - (hand[0] - 128) * k, y: feet.y + (hand[1] - 244) * k };
    const a = P.toScreen({ u: desk.u1 - 0.05, v: desk.v0 }, DESK_TOP), b = P.toScreen({ u: desk.u1 - 0.05, v: desk.v1 }, DESK_TOP);
    const len = Math.hypot(b.x - a.x, b.y - a.y);
    const across = ((b.x - a.x) * (handAt.y - a.y) - (b.y - a.y) * (handAt.x - a.x)) / len / P.tile;
    const along = ((b.x - a.x) * (handAt.x - a.x) + (b.y - a.y) * (handAt.y - a.y)) / len / len;
    // Where keeping clear of the desk (so the sitter still sorts in front of it) stops the seat short, the hands may
    // fall a little short of the edge; never more than 0.05 tiles (a few pixels).
    const clamped = Math.abs(g.u - (desk.u1 + ACTOR_RADIUS)) < 1e-9;
    assert.ok(Math.abs(across) < (clamped ? 0.05 : 0.02), `${id}: hands ${across.toFixed(3)} tiles off the desk edge`);
    assert.ok(along > 0 && along < 1, `${id}: hands over the desk, not past its end (${along.toFixed(2)})`);
  }
});
