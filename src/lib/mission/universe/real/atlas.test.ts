import assert from "node:assert/strict";
import { test } from "node:test";
import { buildUniverse } from "../model.ts";
import { visibleGraph } from "../access.ts";
import { sampleFacts } from "../fixtures.ts";
import { planShips } from "../ships.ts";
import { planTravel } from "../travel.ts";
import { designFor } from "../../../../components/mission/universe/real/atlas.ts";
import {
  Flight,
  lifetime,
  orbitalSlice,
} from "../../../../components/mission/universe/real/real-scene.ts";

const facts = sampleFacts(),
  graph = buildUniverse(facts);
const ships = planShips(graph, facts, planTravel(graph, facts));
const claude = "agent:claude";

test("every fixture world and moon has a stable design and idle preview", () => {
  const demo = buildUniverse(sampleFacts({ fixture: true, simulated: true }));
  const seen = new Set<string>();
  for (const node of demo.nodes) {
    const data = orbitalSlice(demo, ships, facts.now, facts.now, node.id);
    assert.equal(data.stationId, node.id);
    assert.equal(data.trip, undefined);
    assert.match(data.note, /demonstration/i);
    const spec = designFor(node.id, node.style);
    assert.equal(spec === null, node.id === claude, node.id);
    assert.deepEqual(spec, designFor(node.id, node.style));
    seen.add(JSON.stringify(spec));
  }
  assert.equal(seen.size, demo.nodes.length);
});

test("switching accounts cannot resolve an operator destination or journey", () => {
  for (const role of ["viewer", "none"] as const) {
    for (const n of graph.nodes) {
      const d = orbitalSlice(visibleGraph(graph, role), ships, facts.now, facts.now, n.id);
      assert.equal(d.stationId, "agent:ozo");
      assert.equal(d.style, "ozo");
      assert.equal(d.displayModel, false);
      assert.equal(d.trip, undefined);
      assert.doesNotMatch(JSON.stringify(d), /claude|tolra|project|worker|business/i);
    }
  }
});

test("changing worlds never transfers a journey, and losing evidence never announces an arrival", () => {
  const d = orbitalSlice(graph, ships, facts.now, facts.now, claude);
  assert.ok(d.trip);
  for (const n of graph.nodes.filter((n) => n.id !== claude)) {
    assert.equal(orbitalSlice(graph, ships, facts.now, facts.now, n.id).trip, undefined);
  }
  for (const gap of [
    orbitalSlice(graph, [], facts.now),
    orbitalSlice(graph, ships, facts.now + lifetime),
    orbitalSlice({ ...graph, statuses: [] }, ships, facts.now),
  ]) {
    const f = new Flight();
    f.update(d.trip, false);
    for (let i = 0; i < 90; i++) assert.ok(f.sample(1 / 30));
    f.update(gap.trip, false);
    assert.equal(f.sample(1), null);
    assert.doesNotMatch(gap.note, /arriv|docked|return/i);
  }
});
