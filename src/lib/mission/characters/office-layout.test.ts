import assert from "node:assert/strict";
import { it } from "node:test";
import { characterIds } from "./manifest.ts";
import type { CharacterStatus, Place } from "./office-state.ts";
import { plans, positionFor, tileDistance, type Orientation } from "./office-layout.ts";

const status = (id: (typeof characterIds)[number], place: Place): CharacterStatus => ({
  id, presence: "available", state: "idle", reason: "test", place, taskId: null, partner: null, oneShot: null, counts: { running: 0, waiting: 0, queued: 0 },
});
const orientations: Orientation[] = ["wide", "tall"];
const scenarios: Record<string, Place[]> = {
  "everyone resting": characterIds.map(() => "rest"),
  "everyone at their station": characterIds.map(() => "station"),
  "everyone at approvals": characterIds.map(() => "approvals"),
  "four at the table": characterIds.map((_, i) => (i < 4 ? "collab" : "rest")),
  mixed: ["station", "collab", "collab", "station", "approvals", "rest", "rest"],
};

it("every character stands inside the room in every scenario and orientation", () => {
  for (const o of orientations) {
    for (const [name, places] of Object.entries(scenarios)) {
      const all = characterIds.map((id, i) => status(id, places[i]!));
      for (const s of all) {
        const p = positionFor(s, all, o);
        assert.ok(p.x >= 4 && p.x <= 96, `${o} ${name} ${s.id} x=${p.x}`);
        assert.ok(p.y >= 12 && p.y <= 100, `${o} ${name} ${s.id} y=${p.y}`);
      }
    }
  }
});

it("nobody stands on anyone else", () => {
  for (const o of orientations) {
    for (const [name, places] of Object.entries(scenarios)) {
      const all = characterIds.map((id, i) => status(id, places[i]!));
      const points = all.map((s) => ({ id: s.id, p: positionFor(s, all, o) }));
      for (let i = 0; i < points.length; i++) {
        for (let j = i + 1; j < points.length; j++) {
          const d = tileDistance(points[i]!.p, points[j]!.p, o);
          assert.ok(d >= 0.6, `${o} ${name}: ${points[i]!.id} and ${points[j]!.id} are ${d.toFixed(2)} tiles apart`);
        }
      }
    }
  }
});

it("every character has its own workstation, and all furniture is inside the room", () => {
  for (const o of orientations) {
    const plan = plans[o];
    const desks = plan.furniture.filter((f) => f.owner);
    assert.equal(new Set(desks.map((f) => `${f.at.x},${f.at.y}`)).size, characterIds.length, o);
    for (const f of plan.furniture) assert.ok(f.at.x > 0 && f.at.x < 100 && f.at.y > 0 && f.at.y <= 100, `${o} ${f.id}`);
  }
});
