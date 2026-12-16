import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { readFileSync } from "node:fs";
import { INTEGRATION_STATES } from "../integrations/status.ts";
import { buildUniverse, isSolidEdge, worstState, type UniverseGraph } from "./model.ts";
import { sampleFacts, SAMPLE_NOW } from "./fixtures.ts";
import { layoutUniverse, moonPosition } from "./layout.ts";
import { planTravel, stepWalker, visitPoint, homePoint } from "./travel.ts";
import { searchUniverse } from "./search.ts";
import { chooseRenderer, type Environment } from "./fallback.ts";
import { WORLD_STYLES } from "./art.ts";
import { universeSearch } from "./entry.ts";

const real = () => sampleFacts({ simulated: false });
const node = (g: UniverseGraph, id: string) => g.nodes.find((n) => n.id === id)!;

describe("scene graph: nodes come only from backend data", () => {
  it("draws a system with no backend record as planned, faint and not configured", () => {
    const g = buildUniverse(real());
    for (const id of ["system:jellyfin", "system:private-cloud", "system:network-vpn", "system:knowledge"]) {
      const n = node(g, id);
      assert.equal(n.backing, "planned", id);
      assert.equal(n.state, "not_configured", id);
      assert.match(n.summary, /Planned, not set up/);
    }
    assert.equal(node(g, "system:lenovo").backing, "record");
  });
  it("takes a machine's state from the services overview, not from the scene", () => {
    const g = buildUniverse(real());
    assert.equal(node(g, "system:lenovo").state, "operational");
    // The Workstation worker has gone quiet: it is degraded and says why.
    const ws = node(g, "system:workstation");
    assert.equal(ws.state, "degraded");
    assert.match(ws.stateReason, /Workstation worker/);
  });
  it("shows Energy as Not configured when no Home Assistant entities are named", () => {
    const n = node(buildUniverse(real()), "system:energy");
    assert.equal(n.state, "not_configured");
    assert.match(n.summary, /Not configured/);
    assert.equal(n.lists.find((l) => l.title === "Readings")?.empty, "Not configured.");
  });
  it("creates the Codex moon only when the host records Codex, and keeps it under ChatGPT", () => {
    const g = buildUniverse(real());
    const codex = node(g, "moon:codex");
    assert.equal(codex.parent, "agent:chatgpt");
    const none = sampleFacts({ activity: "none" });
    none.office!.capabilities = none.office!.capabilities.filter((c) => !/codex/i.test(c.channel));
    none.office!.workers = [];
    assert.equal(buildUniverse(none).nodes.some((n) => n.id === "moon:codex"), false);
  });
  it("uses only the five states", () => {
    for (const facts of [real(), sampleFacts({ simulated: true, fixture: true }), sampleFacts({ activity: "none" })]) {
      for (const n of buildUniverse(facts).nodes) assert.ok((INTEGRATION_STATES as readonly string[]).includes(n.state), `${n.id} ${n.state}`);
    }
  });
  it("never reads better than unverified on a simulated or fixture host", () => {
    for (const facts of [sampleFacts({ simulated: true }), sampleFacts({ fixture: true })]) {
      const g = buildUniverse(facts);
      assert.equal(g.simulated, true);
      for (const n of g.nodes) assert.ok(!["connected", "operational"].includes(n.state), `${n.id} reads ${n.state}`);
    }
  });
  it("combines a group's states by the worst one, ignoring parts that are not set up", () => {
    assert.equal(worstState(["operational", "degraded"]), "degraded");
    assert.equal(worstState(["operational", "not_configured"]), "operational");
    assert.equal(worstState(["not_configured"]), "not_configured");
    assert.equal(worstState([]), "not_configured");
  });
});

describe("scene graph: links", () => {
  it("makes real relationships solid and planned ones dashed, each with a label and evidence", () => {
    const g = buildUniverse(real());
    for (const e of g.edges) { assert.ok(e.label.length > 0); assert.ok(e.evidence.length > 0); }
    const reports = g.edges.find((e) => e.from === "system:lenovo" && e.to === "agent:ozo")!;
    assert.equal(reports.kind, "operational");
    assert.equal(isSolidEdge(reports.kind), true);
    // Jellyfin has no record at all, so its link to Ozo is planned.
    const jelly = g.edges.find((e) => e.from === "system:jellyfin")!;
    assert.equal(jelly.kind, "planned");
    assert.match(jelly.label, /Planned/);
    assert.equal(isSolidEdge(jelly.kind), false);
  });
  it("draws every link dashed on a simulated host, since nothing is verified", () => {
    const g = buildUniverse(sampleFacts({ simulated: true }));
    assert.ok(g.edges.length > 0);
    assert.ok(g.edges.every((e) => e.kind === "planned" || e.kind === "unverified" || e.kind === "degraded" || e.kind === "demo"));
    assert.equal(g.edges.filter((e) => isSolidEdge(e.kind)).length, 0);
  });
  it("draws a task link only from a real running task, and a handoff only from a recorded review", () => {
    const g = buildUniverse(real());
    const task = g.edges.find((e) => e.kind === "task")!;
    assert.equal(task.from, "agent:claude");
    assert.equal(task.to, "project:p1");
    const handoff = g.edges.filter((e) => e.kind === "handoff");
    assert.equal(handoff.length, 1);
    assert.deepEqual([handoff[0]!.from, handoff[0]!.to], ["agent:claude", "agent:chatgpt"]);
    const quiet = buildUniverse(sampleFacts({ activity: "none" }));
    assert.equal(quiet.edges.filter((e) => e.kind === "task" || e.kind === "handoff").length, 0);
  });
  it("draws a lease link from the machine to the agent whose task it runs", () => {
    const g = buildUniverse(real());
    const lease = g.edges.find((e) => e.from === "system:lenovo" && e.to === "agent:claude" && e.kind === "operational");
    assert.ok(lease);
    assert.equal(lease!.kind, "operational");
  });
  it("links Energy to Home Assistant only when both are real", () => {
    const e = buildUniverse(real()).edges.find((x) => x.from === "system:energy")!;
    assert.equal(e.kind, "planned");
  });
});

describe("scene graph: business isolation", () => {
  it("shows business worlds, projects and business services to the operator only", () => {
    const op = buildUniverse(real());
    assert.ok(op.nodes.some((n) => n.kind === "business"));
    const viewer = buildUniverse(sampleFacts({ viewer: "viewer" }));
    assert.equal(viewer.nodes.some((n) => n.kind === "business" || n.kind === "project"), false);
    assert.deepEqual(viewer.nodes.map((n) => n.id), ["agent:ozo"]);
    assert.equal(viewer.statuses.length, 0);
    assert.ok(viewer.notices.some((m) => /operator/i.test(m)));
    const none = buildUniverse(sampleFacts({ viewer: "none" }));
    assert.equal(none.nodes.some((n) => n.kind === "business"), false);
  });
  it("shows only counts for a business, never its data, and keeps its projects inside it", () => {
    const g = buildUniverse(real());
    const rdh = node(g, "business:rdh");
    assert.match(rdh.summary, /stays in its workspace/);
    assert.deepEqual(rdh.rows, [{ label: "Integrations", value: "2" }]);
    // A project that is the same thing as a business is listed inside it, not drawn twice.
    assert.equal(g.nodes.some((n) => n.id === "project:p2"), false);
    assert.ok(rdh.lists[0]!.items.some((i) => i.text === "RDH Coaching"));
    assert.ok(g.nodes.some((n) => n.id === "project:p1"));
  });
  it("keeps demonstration records out of the graph as nodes and lists them apart on Ozo", () => {
    const g = buildUniverse(real());
    assert.equal(g.nodes.some((n) => /demo/i.test(n.id)), false);
    assert.ok(node(g, "agent:ozo").lists.some((l) => /not real/.test(l.title)));
  });
});

describe("agents", () => {
  it("shows availability, tasks and pending approvals from the office records", () => {
    const g = buildUniverse(real());
    const gpt = node(g, "agent:chatgpt");
    assert.equal(gpt.badge!.approvals, 1);
    assert.ok(gpt.lists.find((l) => l.title === "Waiting for your approval")!.items.some((i) => /weekly summary/.test(i.text)));
    assert.ok(node(g, "agent:claude").lists[0]!.items.some((i) => /booking form/.test(i.text)));
    assert.equal(node(g, "agent:gemini").state, "not_configured");
  });
  it("keeps Codex tasks on the Codex moon", () => {
    const codex = node(buildUniverse(real()), "moon:codex");
    assert.ok(codex.lists[0]!.items.some((i) => /checkout test/.test(i.text)));
  });
});

describe("character travel", () => {
  const plan = (facts = real()) => { const g = buildUniverse(facts); return { g, plans: planTravel(g, facts) }; };
  const of = (plans: ReturnType<typeof planTravel>, id: string) => plans.find((p) => p.character === id)!;

  it("moves a character only because a real running task says so", () => {
    const { plans } = plan();
    assert.equal(of(plans, "claude").destination, "project:p1");
    assert.equal(of(plans, "claude").activity, "away");
    assert.equal(of(plans, "claude").recordId, "t-claude");
  });
  it("leaves everyone at home, marked decorative, when there is no record", () => {
    const { plans } = plan(sampleFacts({ activity: "none" }));
    assert.ok(plans.length >= 1);
    for (const p of plans) { assert.equal(p.destination, null, p.character); assert.equal(p.recordId, null, p.character); assert.equal(p.activity, "decorative-idle", p.character); }
  });
  it("sends a character home when the task ends", () => {
    const facts = real();
    assert.equal(of(plan(facts).plans, "claude").destination, "project:p1");
    facts.office!.tasks = facts.office!.tasks.map((t) => (t.id === "t-claude" ? { ...t, state: "succeeded", finishedAt: SAMPLE_NOW } : t));
    facts.office!.reviews = [];
    const after = of(plan(facts).plans, "claude");
    assert.equal(after.destination, null);
    assert.notEqual(after.activity, "away");
  });
  it("walks to the machine holding the lease when the task has no project", () => {
    const facts = real();
    facts.office!.taskProjects = {};
    assert.equal(of(plan(facts).plans, "claude").destination, "system:lenovo");
  });
  it("sends a reviewer to the author only from a recorded review, and the author waits at home", () => {
    const { plans } = plan();
    assert.equal(of(plans, "chatgpt").destination, "agent:claude");
    assert.equal(of(plans, "chatgpt").recordId !== null, true);
    const facts = real();
    facts.office!.reviews = [];
    assert.equal(of(plan(facts).plans, "chatgpt").destination, null);
  });
  it("never moves anyone for a viewer, or for a character with no authorised channel", () => {
    const facts = sampleFacts({ viewer: "viewer" });
    const g = buildUniverse(facts);
    assert.deepEqual(planTravel(g, facts), []);
    assert.equal(of(plan().plans, "meta").destination, null);
  });
  it("steps toward a destination at a fixed speed and walks home when the destination is cleared", () => {
    const g = buildUniverse(real());
    const place = layoutUniverse(g);
    const home = homePoint(place.get("agent:claude")!);
    const dest = visitPoint(home, place.get("project:p1")!);
    let w = { pos: { ...home }, phase: "home" as const } as ReturnType<typeof stepWalker>;
    w = stepWalker(w, home, dest, 0.5);
    assert.equal(w.phase, "outbound");
    const moved = Math.hypot(w.pos.x - home.x, w.pos.y - home.y, w.pos.z - home.z);
    assert.ok(Math.abs(moved - 7) < 1e-6);
    for (let i = 0; i < 200 && w.phase !== "there"; i++) w = stepWalker(w, home, dest, 0.5);
    assert.equal(w.phase, "there");
    for (let i = 0; i < 200 && w.phase !== "home"; i++) w = stepWalker(w, home, null, 0.5);
    assert.equal(w.phase, "home");
    assert.deepEqual(w.pos, home);
  });
  it("a walker with no destination at home does not move", () => {
    const home = { x: 1, y: 2, z: 3 };
    const w = stepWalker({ pos: { ...home }, phase: "home" }, home, null, 1);
    assert.deepEqual(w.pos, home);
    assert.equal(w.phase, "home");
  });
});

describe("layout", () => {
  it("places every node once, Ozo at the centre, and moons around their parent", () => {
    const g = buildUniverse(real());
    const p = layoutUniverse(g);
    assert.equal(p.size, g.nodes.length);
    assert.deepEqual(p.get("agent:ozo")!.pos, { x: 0, y: 0, z: 0 });
    const parent = p.get("agent:chatgpt")!, moon = p.get("moon:codex")!;
    assert.ok(Math.hypot(moon.pos.x - parent.pos.x, moon.pos.z - parent.pos.z) > parent.radius);
    assert.deepEqual(layoutUniverse(g).get("system:lenovo"), p.get("system:lenovo"));
    const later = moonPosition(parent.pos, moon.orbit!, Math.PI);
    assert.notDeepEqual(later, moon.pos);
  });
});

describe("search", () => {
  const g = buildUniverse(real());
  it("finds worlds by name, alias and what is inside them", () => {
    assert.equal(searchUniverse(g, "claude")[0]!.id, "agent:claude");
    assert.ok(["system:energy", "service:solar-battery"].includes(searchUniverse(g, "solar")[0]!.id));
    assert.ok(searchUniverse(g, "electricity").some((h) => h.id === "system:energy"));
    assert.equal(searchUniverse(g, "codex")[0]!.id, "moon:codex");
    assert.ok(searchUniverse(g, "tolra").some((h) => h.id === "business:tolra" || h.id === "project:p1"));
    assert.ok(searchUniverse(g, "booking form").some((h) => h.id === "agent:claude"));
  });
  it("finds nothing for an empty or unknown query, and nothing a viewer may not see", () => {
    assert.deepEqual(searchUniverse(g, ""), []);
    assert.deepEqual(searchUniverse(g, "zzzz"), []);
    const viewer = buildUniverse(sampleFacts({ viewer: "viewer" }));
    assert.deepEqual(searchUniverse(viewer, "rdh"), []);
    assert.deepEqual(searchUniverse(viewer, "claude"), []);
  });
});

describe("renderer choice", () => {
  const strong: Environment = { webgl: true, reducedMotion: false, saveData: false, deviceMemory: 8, cores: 8, smallTouch: false };
  it("uses 3D on a capable device", () => assert.equal(chooseRenderer(strong).mode, "3d"));
  it("uses 2D without WebGL, even if 3D was chosen", () => {
    assert.equal(chooseRenderer({ ...strong, webgl: false }).mode, "2d");
    assert.equal(chooseRenderer({ ...strong, webgl: false }, "3d").mode, "2d");
  });
  it("uses 2D for reduced motion, data saving, little memory, few cores and small touch screens", () => {
    for (const patch of [{ reducedMotion: true }, { saveData: true }, { deviceMemory: 2 }, { cores: 2 }, { smallTouch: true }]) {
      const c = chooseRenderer({ ...strong, ...patch });
      assert.equal(c.mode, "2d", JSON.stringify(patch));
      assert.equal(c.automatic, true);
    }
  });
  it("lets the person's choice win when WebGL exists", () => {
    assert.equal(chooseRenderer({ ...strong, reducedMotion: true }, "3d").mode, "3d");
    assert.equal(chooseRenderer(strong, "2d").mode, "2d");
  });
  it("treats unknown device facts as not weak", () => assert.equal(chooseRenderer({ ...strong, deviceMemory: null, cores: null }).mode, "3d"));
});

describe("entry points and art", () => {
  it("parses the route's search safely", () => {
    assert.deepEqual(universeSearch({ mode: "tablet", fixture: "1", renderer: "2d", focus: "agent:claude" }), { mode: "tablet", fixture: "1", renderer: "2d", profile: undefined, focus: "agent:claude", view: undefined });
    assert.equal(universeSearch({ renderer: "real", profile: "balanced" }).renderer, "real");
    assert.equal(universeSearch({ renderer: "real", profile: "balanced" }).profile, "balanced");
    assert.equal(universeSearch({ profile: "ultra" }).profile, undefined);
    assert.equal(universeSearch({ view: "traffic" }).view, "traffic");
    assert.equal(universeSearch({ view: "other" }).view, undefined);
    assert.deepEqual(universeSearch({ mode: "x", renderer: "vr", focus: 4 }), { mode: undefined, fixture: undefined, renderer: undefined, profile: undefined, focus: undefined, view: undefined });
  });
  it("keeps the Blender palette in step with the scene palette", () => {
    const py = readFileSync(new URL("../../../../art/universe/blender/art_direction.py", import.meta.url), "utf8").toLowerCase();
    for (const [id, s] of Object.entries(WORLD_STYLES)) {
      for (const [k, v] of Object.entries({ base: s.base, accent: s.accent, glow: s.glow })) {
        const h = `0x${v.toString(16).padStart(6, "0")}`;
        assert.ok(py.includes(h), `${id}.${k} ${h} missing from art_direction.py`);
      }
    }
  });
});

it("dedupeSentences keeps each sentence once, in order, and keeps the array aligned", async () => {
  const { dedupeSentences } = await import("./text.ts");
  const out = dedupeSentences(["Working: reviewing the page. This host is a simulation.", "This host is a simulation. Nothing is connected.", undefined, "Nothing is connected."]);
  assert.deepEqual(out, ["Working: reviewing the page. This host is a simulation.", "Nothing is connected.", "", ""]);
});

describe("provenance and link states", () => {
  const activityKinds = ["operational", "task", "handoff"] as const;
  const activityEdges = (g: UniverseGraph) => g.edges.filter((e) => /^Running "|^Working: |^Review in progress|^Demonstration: /.test(e.label));
  for (const [name, facts] of [["a busy simulation host", sampleFacts({ simulated: true })], ["busy fixtures", sampleFacts({ fixture: true })]] as const) {
    it(`never counts ${name} as real links, and labels its travel as a demonstration`, () => {
      const g = buildUniverse(facts);
      const acts = activityEdges(g);
      assert.ok(acts.length >= 3, "the activity is still drawn");
      for (const e of acts) { assert.equal(e.kind, "demo", e.label); assert.equal(isSolidEdge(e.kind), false); assert.match(e.label, /^Demonstration: /); }
      assert.equal(g.edges.some((e) => (activityKinds as readonly string[]).includes(e.kind) && /^Running|^Working|^Review/.test(e.label)), false);
      for (const p of planTravel(g, facts).filter((x) => x.activity !== "decorative-idle")) { assert.equal(p.demo, true, p.character); assert.match(p.reason, /^Demonstration/, p.character); }
    });
  }
  it("does not promote office activity to real when the overview could not be read", () => {
    const facts = { ...sampleFacts({ simulated: false }), overview: null };
    const g = buildUniverse(facts);
    assert.equal(g.provenance, "unknown");
    assert.equal(g.simulated, true);
    for (const n of g.nodes) { assert.notEqual(n.source, "real", n.id); assert.ok(n.state !== "operational" && n.state !== "connected", `${n.id} ${n.state}`); }
    assert.equal(g.edges.filter((e) => isSolidEdge(e.kind)).length, 0);
    assert.equal(g.edges.some((e) => e.kind === "demo"), false, "no activity link is drawn without an overview");
    for (const p of planTravel(g, facts)) assert.equal(p.destination === null || p.demo, true);
  });
  it("recovers to verified real once the overview is back", () => {
    const g = buildUniverse(real());
    assert.equal(g.provenance, "real");
    assert.equal(g.simulated, false);
    const kinds = new Set(g.edges.map((e) => e.kind));
    for (const k of ["operational", "task", "handoff"] as const) assert.ok(kinds.has(k), k);
    assert.equal(g.edges.some((e) => e.kind === "demo"), false);
    assert.ok(planTravel(g, real()).every((p) => !p.demo));
  });
  it("draws each link the way its own state supports, and does not call a failing link ready", () => {
    const g = buildUniverse(real());
    for (const e of g.edges.filter((x) => x.to === "agent:ozo" && x.from !== "agent:sys")) {
      const n = g.nodes.find((x) => x.id === e.from)!;
      if (n.backing !== "record") assert.equal(e.kind, "planned", n.id);
      else if (n.state === "degraded") { assert.equal(e.kind, "degraded", n.id); assert.doesNotMatch(e.label, /can hand it work|Reports to/); }
      else if (n.state === "operational") assert.equal(e.kind, "operational", n.id);
      else if (n.state === "connected") assert.equal(e.kind, "connected", n.id);
      else if (n.state === "unverified") assert.equal(e.kind, "unverified", n.id);
      else assert.equal(e.kind, "planned", n.id);
    }
    assert.ok(g.edges.some((e) => e.kind === "degraded"), "Gemini's blocked channel shows as an interrupted link or another node is degraded");
  });
  it("does not make Codex connected from an online worker alone", () => {
    const facts = sampleFacts();
    facts.office!.capabilities = facts.office!.capabilities.filter((c) => !/codex/i.test(c.channel));
    facts.office!.tasks = facts.office!.tasks.filter((t) => !/codex/i.test(`${t.providerId} ${t.modelId}`));
    const codex = buildUniverse(facts).nodes.find((n) => n.id === "moon:codex")!;
    assert.equal(codex.state, "unverified");
    assert.match(codex.stateReason, /no channel records it as ready/);
  });
});

describe("project identity", () => {
  const withProject = (projects: { id: string; name: string }[], key: string) => {
    const facts = sampleFacts();
    facts.projects = projects;
    facts.office!.taskProjects = { "t-claude": key };
    const g = buildUniverse(facts);
    return { g, plan: planTravel(g, facts).find((p) => p.character === "claude")! };
  };
  it("matches by stable id first", () => {
    const { plan } = withProject([{ id: "p9", name: "Same" }, { id: "p8", name: "Same" }], "p8");
    assert.equal(plan.destination, "project:p8");
  });
  it("keeps the character at home when an exact name matches more than one project", () => {
    const { plan } = withProject([{ id: "p9", name: "Same" }, { id: "p8", name: "Same" }], "Same");
    assert.equal(plan.destination, null);
    assert.match(plan.reason, /Destination not verified/);
  });
  it("does not fuzzy-match names that only look alike", () => {
    const { plan } = withProject([{ id: "p9", name: "Tolra-site" }], "tolra site");
    assert.equal(plan.destination?.startsWith("project:") ?? false, false);
  });
});

describe("project registry and central provenance", () => {
  const build = (businesses: { id: string; name: string }[], projects: { id: string; name: string }[], key: string) => {
    const facts = sampleFacts();
    facts.businesses = businesses.map((b) => ({ ...b, integrations: 0 }));
    facts.projects = projects;
    facts.office!.taskProjects = { "t-claude": key };
    const g = buildUniverse(facts);
    return { g, plan: planTravel(g, facts).find((p) => p.character === "claude")! };
  };
  it("lets a stable id beat a name match listed before it", () => {
    const { g } = build([{ id: "b1", name: "Alpha" }, { id: "b2", name: "Beta" }], [{ id: "b2", name: "Alpha" }], "b2");
    assert.ok(node(g, "business:b2").lists.some((l) => l.items.some((i) => i.text === "Alpha")), "filed under the id match");
    assert.equal(node(g, "business:b1").lists.length, 0);
    assert.equal(g.projects.find((p) => p.id === "b2" && p.name === "Alpha")?.node, "business:b2");
  });
  it("never files a project under an ambiguous business", () => {
    const { g, plan } = build([{ id: "b1", name: "Same" }, { id: "b2", name: "Same" }], [{ id: "p1", name: "Same" }], "Same");
    assert.ok(g.nodes.some((n) => n.id === "project:p1"), "the project stays separate");
    assert.equal(node(g, "business:b1").lists.length + node(g, "business:b2").lists.length, 0);
    assert.equal(plan.destination?.startsWith("project:") || plan.destination?.startsWith("business:") || false, false, "a duplicate business name is not a destination");
  });
  it("counts projects beyond the display limit when checking for ambiguity", () => {
    const many = Array.from({ length: 40 }, (_, i) => ({ id: `x${i}`, name: `Project ${i}` }));
    many.push({ id: "late", name: "Project 0" });   // far past the limit, same name as the first
    const { g, plan } = build([], many, "Project 0");
    assert.ok(g.projects.some((p) => p.id === "late" && p.node === null), "undrawn projects are in the registry");
    assert.equal(plan.destination?.startsWith("project:") ?? false, false);
    assert.match(plan.reason, /Destination not verified/);
  });
  it("clamps an inconsistent real-looking service on a simulated host, and draws no real link", () => {
    const facts = sampleFacts({ simulated: true });
    facts.overview!.services = facts.overview!.services.map((s) => ({ ...s, state: "operational", source: "real", label: "Operational" }));
    const g = buildUniverse(facts);
    assert.equal(g.provenance, "simulated");
    for (const n of g.nodes) { assert.ok(n.state !== "operational" && n.state !== "connected", `${n.id} ${n.state}`); assert.notEqual(n.source, "real", n.id); }
    assert.equal(g.edges.filter((e) => isSolidEdge(e.kind)).length, 0);
  });
});

describe("business registry, detail provenance and assets", () => {
  it("keeps a business name that repeats beyond the 12th entry ambiguous, so the project is not absorbed", () => {
    const facts = sampleFacts();
    const businesses = Array.from({ length: 12 }, (_, i) => ({ id: `b${i}`, name: `Business ${i}`, integrations: 0 }));
    businesses.push({ id: "late", name: "Business 0", integrations: 0 });   // the 13th: not drawn, but it shares the first one's name
    facts.businesses = businesses;
    facts.projects = [{ id: "p1", name: "Business 0" }];
    const g = buildUniverse(facts);
    assert.equal(g.nodes.filter((n) => n.kind === "business").length, 12, "the visual limit stays at 12");
    assert.ok(g.nodes.some((n) => n.id === "project:p1"), "the project stays separate");
    assert.equal(g.nodes.find((n) => n.id === "business:b0")!.lists.length, 0);
    assert.ok(g.projects.some((p) => p.id === "late" && p.node === null), "the undrawn business is registered");
  });
  it("normalises detail rows, list tones and list text on a simulated host, not only the node state", () => {
    const facts = sampleFacts({ simulated: true });
    facts.overview!.services = facts.overview!.services.map((s) => ({ ...s, state: "operational", source: "real", label: "Operational" }));
    const g = buildUniverse(facts);
    for (const n of g.nodes) {
      for (const r of n.rows) assert.doesNotMatch(`${r.label}=${r.value}`, /^State=(Operational|Connected)$/, n.id);
      for (const l of n.lists) for (const i of l.items) {
        assert.ok(i.tone !== "operational" && i.tone !== "connected", `${n.id} ${l.title} ${i.text}`);
        assert.doesNotMatch(i.text, /: (Operational|Connected)\./, `${n.id} ${i.text}`);
      }
      assert.notEqual(n.source, "real", n.id);
    }
  });
  it("matches the committed Universe model files to their manifest", async () => {
    const { checkManifest } = await import("../../../../scripts/sync-universe-models.mjs");
    assert.deepEqual(checkManifest("."), []);
  });
});
