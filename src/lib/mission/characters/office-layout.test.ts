import assert from "node:assert/strict";
import { it } from "node:test";
import { characterIds } from "./manifest.ts";
import type { CharacterStatus, Place } from "./office-state.ts";
import { footprint, pieces, positionFor, seats, tileDistance, type Point } from "./office-layout.ts";

const status = (id: (typeof characterIds)[number], place: Place): CharacterStatus => ({
  id, presence: "available", state: "idle", reason: "test", place, taskId: null, partner: null, oneShot: null, counts: { running: 0, waiting: 0, queued: 0 },
});
const places: Place[] = ["station", "collab", "approvals", "rest"];

/** Every arrangement of seven characters across four places: 4^7 = 16,384 of them. */
function* arrangements() {
  for (let n = 0; n < 4 ** characterIds.length; n++) {
    let k = n;
    yield characterIds.map((id) => { const p = places[k % 4]!; k = Math.floor(k / 4); return status(id, p); });
  }
}

it("in every possible arrangement, everyone stands inside the room and nobody stands on anyone else", () => {
  for (const all of arrangements()) {
    const points = all.map((s) => positionFor(s, all));
    for (let i = 0; i < points.length; i++) {
      const p = points[i]!;
      assert.ok(p.x >= 4 && p.x <= 96 && p.y >= 34 && p.y <= 96, `${all[i]!.id} at ${p.x},${p.y}`);
      for (let j = i + 1; j < points.length; j++) {
        const d = tileDistance(p, points[j]!);
        assert.ok(d >= 0.6, `${all.map((s) => s.place).join(",")}: ${all[i]!.id} and ${all[j]!.id} are ${d.toFixed(2)} tiles apart`);
      }
    }
  }
});

it("nobody is hidden behind furniture: a character standing inside a drawing is drawn in front of it", () => {
  const reachable: Point[] = [...characterIds.map((id) => positionFor(status(id, "station"), [])), ...Object.values(seats).flat()];
  for (const p of reachable) {
    for (const piece of pieces) {
      const f = footprint(piece);
      const inside = p.x > f.left + 1 && p.x < f.right - 1 && p.y > f.top && p.y <= f.bottom;
      if (inside) assert.ok((p.z ?? p.y) > piece.at.y, `a character at ${p.x},${p.y} would be hidden by ${piece.id}`);
    }
  }
});

it("a character at its station stands beside its own furniture", () => {
  for (const id of characterIds) {
    const piece = pieces.find((p) => p.owner === id)!;
    const p = positionFor(status(id, "station"), []);
    assert.ok(Math.abs(p.x - piece.at.x) >= piece.width / 2, `${id} is clear of its furniture`);
    assert.ok(p.y >= piece.at.y, `${id} stands in front of its furniture`);
  }
});

it("every character has its own workstation, and no two pieces of furniture overlap", () => {
  assert.equal(new Set(pieces.filter((f) => f.owner).map((f) => `${f.at.x},${f.at.y}`)).size, characterIds.length);
  for (let i = 0; i < pieces.length; i++) {
    for (let j = i + 1; j < pieces.length; j++) {
      const a = footprint(pieces[i]!);
      const b = footprint(pieces[j]!);
      const overlap = a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
      assert.ok(!overlap, `${pieces[i]!.id} and ${pieces[j]!.id} overlap`);
    }
  }
});

it("each shared place has a seat for all seven characters", () => {
  for (const [place, list] of Object.entries(seats)) assert.ok(list.length >= characterIds.length, place);
});
