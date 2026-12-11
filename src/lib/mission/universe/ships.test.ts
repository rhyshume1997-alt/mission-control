import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { SHIP_STYLES } from "./art.ts";
import { visibleGraph } from "./access.ts";
import { buildCloseup, facilitiesFor } from "./closeup.ts";
import { sampleFacts } from "./fixtures.ts";
import { buildUniverse } from "./model.ts";
import { searchUniverse } from "./search.ts";
import { lowResource } from "./fallback.ts";
import { planBeacons, planShips, shipLevel, SHIP_IDS, shipTarget } from "./ships.ts";
import { buildTraffic, NO_JOURNEYS, sinceText } from "./traffic.ts";
import { planTravel } from "./travel.ts";

const real = () => sampleFacts({ simulated: false });
const setup = (facts = real()) => { const g = buildUniverse(facts); const plans = planTravel(g, facts); return { facts, g, plans, ships: planShips(g, facts, plans) }; };
const ship = (s: ReturnType<typeof setup>, id: string) => s.ships.find((x) => x.ship === id)!;

describe("ships: travel only on honest journey records", () => {
  it("docks every ship at its home world when nothing is recorded", () => {
    const s = setup(sampleFacts({ activity: "none" }));
    for (const v of s.ships) { assert.equal(v.status, "docked", v.ship); assert.equal(v.at, v.home); assert.equal(v.recordId, null); assert.equal(v.kind, null); }
  });
  it("sends a ship away only on a running task naming a project, a worker lease or a recorded review", () => {
    const s = setup();
    const claude = ship(s, "claude");
    assert.equal(claude.status, "in_transit");
    assert.equal(claude.at, "project:p1");
    assert.equal(claude.kind, "task");
    assert.equal(claude.recordId, "t-claude");
    const chatgpt = ship(s, "chatgpt");
    assert.equal(chatgpt.kind, "review");
    assert.equal(chatgpt.at, "agent:claude");
    for (const v of s.ships.filter((x) => x.status === "in_transit")) assert.ok(v.recordId, `${v.ship} travels with no record`);
  });
  it("never moves a ship because an agent is connected, available or idle", () => {
    const facts = sampleFacts({ activity: "none" });
    const s = setup(facts);
    assert.equal(s.ships.filter((v) => v.status === "in_transit").length, 0);
    // A task that is merely queued or awaiting approval does not move it either.
    const busy = setup();
    assert.equal(ship(busy, "qwen").status, "docked");
  });
  it("keeps a waiting agent docked and says why", () => {
    const facts = real();
    facts.office!.tasks = facts.office!.tasks.filter((t) => t.id === "t-chatgpt");
    facts.office!.reviews = [];
    const v = ship(setup(facts), "chatgpt");
    assert.equal(v.status, "docked");
    assert.equal(v.recordId, null);
  });
  it("uses a worker lease when the task names no project", () => {
    const facts = real();
    facts.office!.taskProjects = {};
    const v = ship(setup(facts), "claude");
    assert.equal(v.status, "in_transit");
    assert.equal(v.kind, "worker lease");
    assert.equal(v.at, "system:lenovo");
  });
  it("lets the Codex tender carry a Codex journey and keeps ChatGPT's own ship docked", () => {
    const facts = real();
    facts.office!.tasks = facts.office!.tasks.filter((t) => t.id === "t-codex");
    facts.office!.reviews = [];
    facts.office!.approvals = [];
    facts.office!.taskProjects = { "t-codex": "Tolra site" };
    const s = setup(facts);
    assert.equal(ship(s, "codex").status, "in_transit");
    assert.equal(ship(s, "codex").recordId, "t-codex");
    assert.equal(ship(s, "chatgpt").status, "docked");
    assert.equal(ship(s, "chatgpt").recordId, null);
  });
  it("has a Codex ship only when the host records Codex", () => {
    const facts = sampleFacts({ activity: "none" });
    facts.office!.capabilities = facts.office!.capabilities.filter((c) => !/codex/i.test(c.channel));
    facts.office!.workers = [];
    assert.equal(setup(facts).ships.some((v) => v.ship === "codex"), false);
    assert.ok(setup(real()).ships.some((v) => v.ship === "codex"));
  });
  it("marks a ship on a simulated or fixture host as a demonstration", () => {
    const s = setup(sampleFacts({ simulated: true, fixture: true }));
    const moving = s.ships.filter((v) => v.status === "in_transit");
    assert.ok(moving.length > 0);
    assert.ok(moving.every((v) => v.demo));
  });
  it("draws unavailable agents docked, never travelling", () => {
    const facts = real();
    facts.office!.capabilities = facts.office!.capabilities.filter((c) => c.vendor !== "meta");
    const v = ship(setup(facts), "meta");
    assert.equal(v.status, "docked");
  });
  it("gives every ship one style, in step with the Blender palette", () => {
    const py = readFileSync(new URL("../../../../art/universe/blender/art_direction.py", import.meta.url), "utf8").toLowerCase();
    assert.deepEqual(Object.keys(SHIP_STYLES).sort(), [...SHIP_IDS].sort());
    for (const [id, s] of Object.entries(SHIP_STYLES)) {
      for (const k of ["hull", "trim", "accent", "dark", "glow"] as const) assert.ok(py.includes(`0x${s[k].toString(16).padStart(6, "0")}`), `${id}.${k}`);
    }
  });
  it("has no progress figure anywhere on a ship", () => {
    for (const v of setup().ships) assert.ok(!("progress" in v) && !("percent" in v));
    assert.equal(shipTarget(ship(setup(), "claude")), "destination");
    assert.equal(shipTarget(ship(setup(sampleFacts({ activity: "none" })), "claude")), "home");
  });
});

describe("ships: beacons and level of detail", () => {
  it("raises a beacon only for a real pending approval, and marks one on a demonstration host as demo", () => {
    const facts = real();
    const g = buildUniverse(facts);
    const b = planBeacons(g, facts);
    assert.deepEqual(b.map((x) => x.node), ["agent:chatgpt"]);
    assert.equal(b[0]!.count, 1);
    assert.equal(b[0]!.demo, false);
    const demo = sampleFacts({ simulated: true, fixture: true });
    assert.ok(planBeacons(buildUniverse(demo), demo).every((x) => x.demo));
    const quiet = sampleFacts({ activity: "none" });
    assert.deepEqual(planBeacons(buildUniverse(quiet), quiet), []);
  });
  it("puts a beacon at a project when the approval's task names it", () => {
    const facts = real();
    facts.office!.approvals = [{ id: "ap2", taskId: "t-claude", state: "pending" }];
    const nodes = planBeacons(buildUniverse(facts), facts).map((x) => x.node).sort();
    assert.deepEqual(nodes, ["agent:claude", "project:p1"]);
  });
  it("ignores approvals that are not pending", () => {
    const facts = real();
    facts.office!.approvals = [{ id: "ap3", taskId: "t-chatgpt", state: "approved" }];
    assert.deepEqual(planBeacons(buildUniverse(facts), facts), []);
  });
  it("switches level of detail by distance and uses icons in low-resource mode", () => {
    assert.equal(shipLevel(10, 3), 0);
    assert.equal(shipLevel(60, 3), 1);
    assert.equal(shipLevel(400, 3), 2);
    assert.equal(shipLevel(10, 3, { lowResource: true }), 2);
  });
});

describe("space traffic control", () => {
  it("lists journeys with agent, from, to, reason record and since, and no percentage", () => {
    const s = setup();
    const t = buildTraffic(s.g, s.facts, s.plans);
    assert.equal(t.visible, true);
    const j = t.journeys.find((x) => x.ship === "claude")!;
    assert.equal(j.agent, "Claude");
    assert.equal(j.fromLabel, "Claude");
    assert.equal(j.toLabel, "Tolra site");
    assert.match(j.record, /Task t-claude/);
    assert.equal(j.label, "in transit");
    assert.equal(typeof j.since, "number");
    assert.ok(!/"(percent|progress)|%/i.test(JSON.stringify(t)));
    const r = t.journeys.find((x) => x.ship === "chatgpt")!;
    assert.equal(r.kind, "review");
    assert.match(r.record, /Review r1/);
  });
  it("says 'No recorded journeys' when nothing is recorded", () => {
    const f = sampleFacts({ activity: "none" });
    const s = setup(f);
    const t = buildTraffic(s.g, f, s.plans);
    assert.equal(t.journeys.length, 0);
    assert.equal(t.emptyText, "No recorded journeys");
    assert.equal(NO_JOURNEYS, "No recorded journeys");
  });
  it("lists availability for every ship and recorded reviews", () => {
    const s = setup();
    const t = buildTraffic(s.g, s.facts, s.plans);
    assert.equal(t.availability.length, s.ships.length);
    assert.equal(t.reviews.length, 1);
    assert.deepEqual([t.reviews[0]!.author, t.reviews[0]!.reviewer], ["Claude", "ChatGPT"]);
    assert.equal(t.availability.find((a) => a.ship === "claude")!.docked, false);
    assert.equal(t.availability.find((a) => a.ship === "chatgpt")!.pendingApprovals, 1);
    assert.equal(t.availability.find((a) => a.ship === "meta")!.docked, true);
  });
  it("words times relatively and never as an arrival", () => {
    assert.equal(sinceText(null, 1000), "no time recorded");
    assert.equal(sinceText(0, 120_000), "2 minutes ago");
    assert.equal(sinceText(0, 5_000), "5 seconds ago");
  });
});

describe("access: nothing private reaches a viewer or an unauthenticated session", () => {
  for (const role of ["viewer", "none"] as const) {
    it(`gives a ${role} session no journeys, projects, businesses, beacons or records even if facts were handed over`, () => {
      // The facts are the FULL operator set with only the role changed, so the model itself must do the filtering.
      const facts = sampleFacts({ viewer: role });
      const s = setup(facts);
      assert.deepEqual(s.g.nodes.map((n) => n.id), ["agent:ozo"]);
      assert.deepEqual(s.ships.map((v) => v.ship), ["ozo"]);
      assert.ok(s.ships.every((v) => v.status === "docked"));
      const t = buildTraffic(s.g, facts, s.plans);
      assert.equal(t.visible, false);
      assert.deepEqual([t.journeys, t.availability, t.reviews, t.beacons], [[], [], [], []]);
      assert.deepEqual(planBeacons(s.g, facts), []);
      for (const q of ["Tolra", "project", "RDH", "Claude", "Rebuild", "business", "lenovo", "service"]) {
        for (const h of searchUniverse(s.g, q)) assert.equal(h.id, "agent:ozo", `${role} found ${h.id} for ${q}`);
      }
      assert.equal(buildCloseup(s.g, facts, "project:p1"), null);
      assert.equal(buildCloseup(s.g, facts, "business:rdh"), null);
      const own = buildCloseup(s.g, facts, "agent:ozo")!;
      assert.ok(own.sections.every((x) => x.items.length === 0));
      assert.ok(!JSON.stringify(own).includes("Tolra"));
    });
  }
  it("lets the operator find agents, projects, services and businesses", () => {
    const g = buildUniverse(real());
    assert.ok(searchUniverse(g, "Tolra site").some((h) => h.id === "project:p1"));
    assert.equal(searchUniverse(g, "claude")[0]!.id, "agent:claude");
    assert.equal(searchUniverse(g, "lenovo")[0]!.id, "system:lenovo");
    assert.ok(searchUniverse(g, "RDH").some((h) => h.id === "business:rdh"));
  });
});

describe("planet close-up", () => {
  it("shows Claude's tasks and outputs from the office state", () => {
    const facts = real();
    facts.office!.runs = [{ id: "run1", taskId: "t-claude", providerId: "worker-claude_code", modelId: "claude-code", locality: "local", finishedAt: 1, outcome: "completed", tokens: 120, apiUsdMicro: null }];
    const c = buildCloseup(buildUniverse(facts), facts, "agent:claude")!;
    assert.equal(c.resident, "claude");
    assert.ok(c.facilities.length >= 3);
    assert.match(c.sections.find((s) => s.title === "Tasks")!.items[0]!.text, /Rebuild the booking form/);
    assert.match(c.sections.find((s) => s.title === "Outputs")!.items[0]!.text, /completed, 120 tokens/);
  });
  it("says so plainly when Claude has no outputs", () => {
    const c = buildCloseup(buildUniverse(real()), real(), "agent:claude")!;
    const out = c.sections.find((s) => s.title === "Outputs")!;
    assert.equal(out.items.length, 0);
    assert.equal(out.empty, "No finished runs recorded.");
  });
  it("lists a system world's services and states from the overview", () => {
    const f = real();
    const c = buildCloseup(buildUniverse(f), f, "system:lenovo")!;
    assert.match(JSON.stringify(c.sections), /Lenovo/);
    assert.ok(c.sections.some((s) => s.title === "Services"));
  });
  it("shows Energy readings or Not configured, never invented", () => {
    const f = real();
    const c = buildCloseup(buildUniverse(f), f, "system:energy")!;
    assert.equal(c.sections.find((s) => s.title === "Readings")?.empty, "Not configured.");
  });
  it("has nothing to enter on a planned world, and names facilities for every world style", () => {
    const f = real();
    const c = buildCloseup(buildUniverse(f), f, "system:jellyfin")!;
    assert.match(c.note, /nothing to enter/);
    for (const id of ["claude", "chatgpt", "gemini", "grok", "qwen", "meta", "sys", "ozo", "energy", "machine"]) assert.ok(facilitiesFor(id).length > 0, id);
    assert.equal(buildCloseup(buildUniverse(f), f, "nope:x"), null);
  });
});

describe("low-resource mode", () => {
  const env = { webgl: true, reducedMotion: false, saveData: false, deviceMemory: 8, cores: 8, smallTouch: false };
  it("shows icons on weak devices and when data saving is on, and not otherwise", () => {
    assert.equal(lowResource(env), false);
    assert.equal(lowResource({ ...env, saveData: true }), true);
    assert.equal(lowResource({ ...env, deviceMemory: 2 }), true);
    assert.equal(lowResource({ ...env, cores: 2 }), true);
    assert.equal(lowResource({ ...env, deviceMemory: null, cores: null }), false);
  });
});

describe("close-up wording and defence in depth", () => {
  it("words the note by provenance", () => {
    const f = real();
    const realNote = buildCloseup(buildUniverse(f), f, "agent:claude")!.note;
    assert.match(realNote, /Records shown below come from the selected data source\./);
    assert.doesNotMatch(realNote, /aren't real work/);
    assert.doesNotMatch(realNote, /Only the records listed here are real/);
    const d = sampleFacts({ simulated: true, fixture: true });
    const demoNote = buildCloseup(buildUniverse(d), d, "agent:claude")!.note;
    assert.match(demoNote, /Demonstration and unverified records aren't real work\./);
    assert.doesNotMatch(demoNote, /Only the records listed here are real/);
  });
  for (const role of ["viewer", "none"] as const) {
    it(`gives a ${role} session no records for any node kind, even from a full operator graph`, () => {
      const g = buildUniverse(real());
      const facts = sampleFacts({ viewer: role });
      const kinds = new Set(g.nodes.map((n) => n.kind));
      for (const k of ["agent", "station", "system", "service", "business", "project", "moon"] as const) assert.ok(kinds.has(k) || k === "service", `fixture has a ${k}`);
      for (const n of g.nodes) {
        const c = buildCloseup(g, facts, n.id);
        if (c === null) continue;
        assert.equal(n.id, "agent:ozo", `${role} got a close-up for ${n.id}`);
        assert.ok(c.sections.every((x) => x.items.length === 0), `${role} got records for ${n.id}`);
        assert.ok(!/Tolra|Rebuild|Lenovo|Stripe/.test(JSON.stringify(c)), `${role} close-up leaks`);
      }
    });
  }
});

describe("availability rules", () => {
  it("docks and dims a disconnected agent that has no running task", () => {
    const facts = real();
    facts.office!.workers = facts.office!.workers.map((w) => ({ ...w, online: false }));
    facts.office!.capabilities = facts.office!.capabilities.filter((c) => c.vendor !== "claude");
    facts.office!.tasks = facts.office!.tasks.filter((t) => t.id !== "t-claude");
    facts.office!.reviews = [];
    const s = setup(facts);
    const v = ship(s, "claude");
    assert.equal(v.available, false);
    assert.equal(v.status, "docked");
    assert.equal(v.recordId, null);
    const board = buildTraffic(s.g, s.facts, s.plans);
    assert.equal(board.journeys.some((j) => j.ship === "claude"), false);
    assert.match(board.availability.find((a) => a.ship === "claude")!.reason, /^Unavailable/);
  });
  it("lets a recorded running task decide: the office treats it as live, so the journey is shown (documented rule)", () => {
    const facts = real();
    facts.office!.workers = facts.office!.workers.map((w) => ({ ...w, online: false }));
    facts.office!.capabilities = facts.office!.capabilities.filter((c) => c.vendor !== "claude");
    assert.equal(facts.office!.tasks.find((t) => t.id === "t-claude")!.state, "running");
    const v = ship(setup(facts), "claude");
    assert.equal(v.available, true);
    assert.equal(v.status, "in_transit");
    assert.equal(v.recordId, "t-claude");
  });
  it("treats Ozo as always available and the Codex tender as following its moon (intentional exceptions)", () => {
    const quiet = setup(sampleFacts({ activity: "none" }));
    assert.equal(ship(quiet, "ozo").available, true);
    const s = setup();
    const moon = s.g.nodes.find((n) => n.id === "moon:codex")!;
    assert.equal(ship(s, "codex").available, moon.state !== "not_configured");
    moon.state = "not_configured";
    assert.equal(planShips(s.g, s.facts, s.plans).find((v) => v.ship === "codex")!.available, false);
  });
});

describe("the page's last gate (visibleGraph)", () => {
  for (const role of ["viewer", "none"] as const) {
    it(`reduces a FULL operator graph to an empty Ozo for a ${role} session, for every node kind`, () => {
      const full = buildUniverse(real());
      const kinds = new Set(full.nodes.map((n) => n.kind));
      for (const k of ["agent", "station", "system", "business", "project", "moon"]) assert.ok(kinds.has(k as never), `full graph has ${k}`);
      const g = visibleGraph(full, role);
      assert.deepEqual(g.nodes.map((n) => n.id), ["agent:ozo"]);
      assert.deepEqual([g.edges, g.statuses, g.projects], [[], [], []]);
      const ozo = g.nodes[0]!;
      assert.deepEqual([ozo.rows, ozo.lists, ozo.links], [[], [], []]);
      // Nothing a panel, search or close-up reads can name a private node, whichever one is chosen.
      for (const n of full.nodes) {
        assert.equal(g.nodes.find((x) => x.id === n.id) === undefined, n.id !== "agent:ozo");
        for (const h of searchUniverse(g, n.label)) assert.equal(h.id, "agent:ozo");
        const c = buildCloseup(g, sampleFacts({ viewer: role }), n.id);
        if (c) assert.ok(c.sections.every((x) => x.items.length === 0));
      }
      const text = JSON.stringify(g);
      for (const secret of ["Tolra", "RDH", "Lenovo", "Rebuild the booking form", "Stripe"]) assert.ok(!text.includes(secret), `${role} graph leaks ${secret}`);
    });
  }
  it("leaves the operator's graph untouched", () => {
    const full = buildUniverse(real());
    assert.equal(visibleGraph(full, "operator"), full);
  });
});
