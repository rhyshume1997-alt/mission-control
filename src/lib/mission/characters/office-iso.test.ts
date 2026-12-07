import assert from "node:assert/strict";
import { it } from "node:test";
import { pieces } from "./office-layout.ts";
import { GRID, centreOf, furnitureGrid, pieceCells } from "./office-sim.ts";
import {
  FLOOR, actorBox, cellToScreen, depthOrder, drawnBefore, facingFor, floorToRoom, isoHeading, pieceBox, projection, roomToFloor, screenToCell,
  type Drawable,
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
