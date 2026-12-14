import { test } from "node:test";
import assert from "node:assert/strict";
import { visibleGraph } from "./access.ts";
import { sampleFacts } from "./fixtures.ts";
import { buildUniverse } from "./model.ts";
import { activeCrew, crewMotion, roomRecords, contactFor } from "./habitat.ts";

test("only confirmed live work flies, never a preview, idle host or missing task", () => {
  const graph = buildUniverse(sampleFacts());
  assert.ok(activeCrew(graph).has("claude"));
  for (const opts of [{ fixture: true }, { simulated: true }, { activity: "none" }] as const)
    assert.equal(activeCrew(buildUniverse(sampleFacts(opts))).size, 0);
  assert.equal(activeCrew({ ...graph, provenance: "unknown" }).size, 0);
  assert.equal(activeCrew({ ...graph, statuses: graph.statuses.filter(s => !s.taskId) }).size, 0);
});

test("station rooms use the selected agent's records and keep restricted contacts closed", () => {
  const graph = buildUniverse(sampleFacts({ fixture: true }));
  const world = graph.nodes.find(n => n.character === "claude")!;
  assert.match(roomRecords(world, 0).join(), /booking form/);
  assert.match(roomRecords(world, 1).join(), /claude_code/);
  assert.doesNotMatch(roomRecords(world, 1).join(), /cloud-openai/);
  assert.equal(contactFor("chatgpt"), null);
  assert.equal(contactFor("gemini"), null);
  assert.equal(contactFor("ozo")?.href, "/assistant");
  assert.match(contactFor("claude")!.href, /ask=claude$/);
});

test("a viewer cannot recover task or capability data from a station", () => {
  const graph = visibleGraph(buildUniverse(sampleFacts()), "viewer");
  assert.equal(activeCrew(graph).size, 0);
  assert.deepEqual(graph.nodes.map(n => n.id), ["agent:ozo"]);
  const ozo = graph.nodes[0]!;
  assert.deepEqual(ozo.links, []);
  assert.deepEqual(roomRecords(ozo, 0), []);
  assert.deepEqual(roomRecords(ozo, 1), ["Not shown to this session."]);
  assert.deepEqual(roomRecords(ozo, 2), []);
});

test("flight and hover need evidence, walking consent and uninterrupted motion", () => {
  for (const active of [true, false]) for (const walking of [true, false])
    for (const paused of [true, false]) for (const reduced of [true, false])
      assert.equal(crewMotion(active, walking, paused, reduced), [active, walking, !paused, !reduced].every(Boolean));
});
