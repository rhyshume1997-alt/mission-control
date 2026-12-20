import assert from "node:assert/strict";
import { test } from "node:test";
import type { AskTraffic } from "./ask.ts";
import { worldCards, type WorldCard } from "./cards.ts";
import { sampleFacts, type SampleOptions } from "./fixtures.ts";
import { buildUniverse, type UniverseFacts } from "./model.ts";
import { planTravel, type TravelPlan } from "./travel.ts";

const WORD = { operational: "Operational", connected: "Connected", unverified: "Unverified", degraded: "Degraded", not_configured: "Not connected" } as const;
const tasksOf = (f: UniverseFacts) => f.office?.tasks.map((t) => ({ id: t.id, title: t.title })) ?? [];
function cardsFor(opts: SampleOptions = {}, asks: AskTraffic[] = []) {
  const facts = sampleFacts(opts);
  const graph = buildUniverse(facts);
  const plans = planTravel(graph, facts);
  return { facts, graph, plans, cards: worldCards(graph, plans, asks, tasksOf(facts)) };
}
const card = (cards: Map<string, WorldCard>, id: string) => {
  const c = cards.get(id);
  assert.ok(c, `no card for ${id}`);
  return c;
};

test("every world, moons included, gets one card with its recorded state word", () => {
  const { graph, cards } = cardsFor();
  assert.equal(cards.size, graph.nodes.length);
  assert.ok(cards.has("moon:codex"));
  for (const n of graph.nodes) {
    const c = card(cards, n.id);
    assert.equal(c.label, n.label);
    if (n.backing === "planned") { assert.equal(c.tone, "planned"); assert.equal(c.word, "Planned"); continue; }
    assert.equal(c.word, WORD[n.state], n.id);
    assert.equal(c.tone, n.state === "not_configured" ? "not_connected" : n.state, n.id);
  }
});

test("worlds nothing backs say Planned", () => {
  const { graph, cards } = cardsFor();
  const planned = graph.nodes.filter((n) => n.backing === "planned");
  assert.ok(planned.length > 0);
  for (const n of planned) assert.deepEqual([card(cards, n.id).tone, card(cards, n.id).word], ["planned", "Planned"]);
});

test("an idle character says Idle and is never working", () => {
  const { cards } = cardsFor({ activity: "none" });
  for (const id of ["agent:ozo", "agent:claude", "agent:qwen", "agent:sys"]) {
    const c = card(cards, id);
    assert.equal(c.doing, "Idle", id);
    assert.equal(c.working, false, id);
    assert.equal(c.demo, false, id);
  }
});

test("a real running task reads Working on <title> and counts as working", () => {
  const { graph, plans, cards } = cardsFor({ simulated: false });
  assert.equal(graph.provenance, "real");
  const plan = plans.find((p) => p.home === "agent:claude");
  assert.ok(plan && plan.recordId === "t-claude" && !plan.demo);
  const c = card(cards, "agent:claude");
  assert.equal(c.doing, "Working on Rebuild the booking form");
  assert.equal(c.working, true);
  assert.equal(c.demo, false);
});

test("long task titles are cut to 40 characters; a working plan with no known task says Working", () => {
  const { graph } = cardsFor();
  const plan: TravelPlan = { character: "claude", home: "agent:claude", destination: null, activity: "working", recordId: "t-long", reason: "", demo: false };
  const long = worldCards(graph, [plan], [], [{ id: "t-long", title: "A".repeat(60) }]).get("agent:claude")!;
  assert.ok(long.doing!.startsWith("Working on "));
  assert.equal(long.doing!.slice("Working on ".length).length, 40);
  assert.ok(long.doing!.endsWith("…"));
  const unknown = worldCards(graph, [plan], [], []).get("agent:claude")!;
  assert.equal(unknown.doing, "Working");
  assert.equal(unknown.working, true);
});

test("fixture and simulated records are marked demo and never working", () => {
  for (const opts of [{ fixture: true }, { simulated: true }] as SampleOptions[]) {
    const { cards } = cardsFor(opts, [{ world: "agent:claude", status: "answering", why: "Claude is answering" }]);
    const claude = card(cards, "agent:claude");
    assert.equal(claude.doing, "Answering an Ask");
    assert.equal(claude.demo, true);
    assert.equal(claude.working, false);
    const { cards: plain } = cardsFor(opts);
    const c = card(plain, "agent:claude");
    assert.equal(c.doing, "Working on Rebuild the booking form");
    assert.equal(c.demo, true, JSON.stringify(opts));
    assert.equal(c.working, false, JSON.stringify(opts));
    for (const x of plain.values()) if (x.demo) assert.equal(x.working, false, x.id);
  }
});

test("an Ask being answered beats every other record, the Codex moon included", () => {
  const asks: AskTraffic[] = [
    { world: "agent:chatgpt", status: "answering", why: "ChatGPT is answering" },
    { world: "agent:claude", status: "answering", why: "Claude is answering" },
    { world: "moon:codex", status: "answering", why: "Codex is answering" },
  ];
  const { cards } = cardsFor({}, asks);
  // ChatGPT has an approval waiting and a review running, Claude a running task: the Ask still wins.
  for (const id of ["agent:chatgpt", "agent:claude", "moon:codex"]) {
    const c = card(cards, id);
    assert.equal(c.doing, "Answering an Ask", id);
    assert.equal(c.working, true, id);
    assert.equal(c.demo, false, id);
  }
});

test("the Codex moon only speaks for Ask lines", () => {
  assert.equal(card(cardsFor().cards, "moon:codex").doing, null);
  const waiting = card(cardsFor({}, [{ world: "moon:codex", status: "waiting", why: "Codex: waiting for the desktop" }]).cards, "moon:codex");
  assert.equal(waiting.doing, "Ask waiting for the desktop");
  assert.equal(waiting.working, false);
});

test("Grok unavailable for Ask is never working", () => {
  for (const opts of [{}, { activity: "none" }, { simulated: true }] as SampleOptions[]) {
    const c = card(cardsFor(opts, [{ world: "agent:grok", status: "unavailable", why: "Grok unavailable: no reply" }]).cards, "agent:grok");
    assert.equal(c.doing, "Unavailable for Ask");
    assert.equal(c.working, false);
  }
});

test("an Ask still waiting for the desktop only shows when nothing else does", () => {
  const c = card(cardsFor({ activity: "none" }, [{ world: "agent:gemini", status: "waiting", why: "Gemini: waiting for the desktop" }]).cards, "agent:gemini");
  assert.equal(c.doing, "Ask waiting for the desktop");
  assert.equal(c.working, false);
  const busy = card(cardsFor({}, [{ world: "agent:claude", status: "waiting", why: "Claude: waiting for the desktop" }]).cards, "agent:claude");
  assert.equal(busy.doing, "Working on Rebuild the booking form");
});

test("a pending approval reads Waiting for approval", () => {
  const { graph, cards } = cardsFor();
  assert.ok((graph.nodes.find((n) => n.id === "agent:chatgpt")?.badge?.approvals ?? 0) > 0);
  const c = card(cards, "agent:chatgpt");
  assert.equal(c.doing, "Waiting for approval");
  assert.equal(c.working, false);
});

test("a waiting plan reads Waiting", () => {
  const { graph } = cardsFor({ activity: "none" });
  const plan: TravelPlan = { character: "qwen", home: "agent:qwen", destination: null, activity: "waiting", recordId: "t-q", reason: "", demo: false };
  const c = worldCards(graph, [plan], [], []).get("agent:qwen")!;
  assert.equal(c.doing, "Waiting");
  assert.equal(c.working, false);
});

test("no world without a character ever has doing, whatever the records say", () => {
  const asks: AskTraffic[] = ["system:lenovo", "project:p1", "business:rdh", "service:worker:w1"].map((world) => ({ world, status: "answering", why: "" }));
  for (const opts of [{}, { fixture: true }, { simulated: true }, { activity: "none" }] as SampleOptions[]) {
    const { graph, cards } = cardsFor(opts, asks);
    for (const n of graph.nodes) {
      if (n.character || n.id === "moon:codex") continue;
      const c = card(cards, n.id);
      assert.equal(c.doing, null, n.id);
      assert.equal(c.working, false, n.id);
      assert.equal(c.demo, false, n.id);
    }
  }
});

test("ambient, decorative-idle characters never read as working, over every sample", () => {
  const variants: SampleOptions[] = [];
  for (const fixture of [false, true]) for (const simulated of [false, true]) for (const activity of ["none", "busy"] as const) for (const viewer of ["operator", "viewer", "none"] as const) variants.push({ fixture, simulated, activity, viewer });
  for (const opts of variants) {
    const { graph, plans, cards } = cardsFor(opts);
    for (const p of plans) {
      if (p.activity !== "decorative-idle") continue;
      const node = graph.nodes.find((n) => n.id === p.home)!;
      const c = card(cards, p.home);
      assert.equal(c.working, false, `${p.home} ${JSON.stringify(opts)}`);
      if (!(node.badge?.approvals ?? 0)) assert.equal(c.doing, "Idle", `${p.home} ${JSON.stringify(opts)}`);
    }
    for (const c of cards.values()) if (c.working) assert.equal(graph.provenance, "real", c.id);
  }
});
