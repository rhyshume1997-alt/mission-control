/**
 * The Realistic Universe is experimental. These tests lock the three rules that keep it that way:
 * it stays off unless the person asks, it shows activity only from real records, and it never starts anything.
 */
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { navEntries } from "../../../components/mission/nav.ts";
import { UNIVERSE_SLOT } from "../tablet/modes.ts";
import { visibleGraph } from "./access.ts";
import { universeSearch } from "./entry.ts";
import { chooseProfile } from "./real/profiles.ts";
import { chooseRenderer, chooseUniverseView, type Environment, type RendererPreference } from "./fallback.ts";
import { sampleFacts } from "./fixtures.ts";
import { homeAllowed, homeRequested, pageForNode, TABLET_TABS } from "./home.ts";
import { buildUniverse, isSolidEdge, type UniverseFacts } from "./model.ts";
import { planShips, type ShipView } from "./ships.ts";
import { planTravel } from "./travel.ts";
import { applyGapHold, facilityGlow, gapCopy, gapHold, journeyGap, pickSlice, shipJourney } from "./real/slice.ts";
import { recordedJourneys } from "../../../components/mission/universe/real/real-scene.ts";
import { initialMotion } from "./real/ship-motion.ts";

const root = fileURLToPath(new URL("../../../../", import.meta.url));
const read = (rel: string) => readFileSync(join(root, rel), "utf8");

const strong: Environment = { webgl: true, reducedMotion: false, saveData: false, deviceMemory: 8, cores: 12, smallTouch: false };
const devices: Environment[] = [
  strong,
  { ...strong, webgl: false },
  { ...strong, reducedMotion: true },
  { ...strong, saveData: true },
  { ...strong, deviceMemory: 2, cores: 2 },
  { ...strong, smallTouch: true },
  { ...strong, deviceMemory: null, cores: null },
];

const shown = (facts: UniverseFacts) => {
  const g = buildUniverse(facts);
  const plans = planTravel(g, facts);
  const ships = planShips(g, facts, plans);
  return { g, plans, ships, journeys: ships.map((s) => ({ ship: s.ship, view: s, journey: shipJourney(s) })) };
};

const runningIds = (facts: UniverseFacts) => {
  const ids = new Set<string>();
  for (const t of facts.office?.tasks ?? []) if (t.state === "running") ids.add(t.id);
  for (const r of facts.office?.reviews ?? []) if (r.state === "in_progress") ids.add(r.id);
  return ids;
};

const workEdges = (facts: UniverseFacts) => shown(facts).g.edges.filter((e) => e.kind === "task" || e.kind === "handoff" || e.kind === "demo");

describe("realistic is the Universe page's default, and Universe home stays off", () => {
  it("opens on the realistic view on every device that can draw it", () => {
    for (const env of devices) {
      const choice = chooseUniverseView(env);
      assert.equal(choice.mode, env.webgl ? "real" : "2d", JSON.stringify(env));
      assert.equal(choice.automatic, true);
    }
  });
  it("still honours a saved or linked choice of 3D or the simple map", () => {
    for (const env of devices) for (const pref of ["3d", "2d", "real"] as const) assert.deepEqual(chooseUniverseView(env, pref), chooseRenderer(env, pref));
  });
  it("holds still under reduced motion, whatever the device", () => {
    for (const env of devices) assert.equal(chooseProfile({ ...env, reducedMotion: true }).profile.id, "static");
  });
  it("leaves the shared chooser alone, so the energy twin never becomes realistic by itself", () => {
    const automatic = [undefined, "auto", "3d", "2d"] as const;
    for (const env of devices) {
      for (const pref of automatic) {
        const choice = pref === undefined ? chooseRenderer(env) : chooseRenderer(env, pref);
        assert.notEqual(choice.mode, "real", `${JSON.stringify(env)} ${String(pref)}`);
      }
    }
    const asked = chooseRenderer(strong, "real");
    assert.equal(asked.mode, "real");
    assert.equal(asked.automatic, false);
    assert.notEqual(chooseRenderer({ ...strong, webgl: false }, "real").mode, "real");
    for (const junk of ["Real", "REAL", "beta", ""] as unknown as RendererPreference[]) assert.notEqual(chooseRenderer(strong, junk).mode, "real");
  });

  it("leaves Universe home off unless the stored setting is exactly on, or the address asks for it", () => {
    for (const stored of [null, "", "0", "false", "true", "on", "yes", "1 ", " 1"]) assert.equal(homeRequested(undefined, stored), false, String(stored));
    assert.equal(homeRequested("classic", "1"), false);
    assert.equal(homeRequested("junk", null), false);
    assert.equal(homeRequested(undefined, null) && homeAllowed(strong).ok, false, "a capable device still starts on the classic layout");
    assert.equal(homeRequested("universe", null), true);
    assert.equal(homeRequested(undefined, "1"), true);
    assert.equal(homeRequested("universe", null) && homeAllowed({ ...strong, webgl: false }).ok, false, "asking is not enough when the realistic view cannot run");
  });

  it("puts the realistic view on a fresh /universe visit, but not on the tablet slot or the home page", () => {
    const search = universeSearch({});
    assert.equal(search.renderer, undefined);
    assert.equal(search.fixture, undefined);
    assert.equal(search.mode, undefined);
    assert.equal(chooseUniverseView(strong, search.renderer ?? "auto").mode, "real");
    assert.equal(universeSearch({ renderer: "real" }).renderer, "real");
    assert.equal(universeSearch({ renderer: "auto" }).renderer, undefined);
    assert.equal(universeSearch({ renderer: "REAL" }).renderer, undefined);
    assert.equal(UNIVERSE_SLOT.ready, false, "the tablet shows a placeholder until the slot is switched on");

    const index = read("src/routes/index.tsx");
    assert.match(index, /useState<"classic" \| "home">\("classic"\)/);
    assert.match(index, /homeRequested\(home, stored\) && homeAllowed\(detectEnvironment\(\)\)\.ok \? "home" : "classic"/);
    const route = read("src/routes/universe.tsx");
    assert.match(route, /initialRenderer=\{s\.renderer\}/);
    assert.doesNotMatch(route, /initialRenderer="real"/);
    const page = read("src/components/mission/universe/universe-page.tsx");
    assert.match(page, /useState<RendererPreference>\(initialRenderer \?\? "auto"\)/);
    assert.match(page, /chooseUniverseView\(failed \? \{ \.\.\.env, webgl: false \} : env, pref\)/, "a failed scene falls back to the simple map");
    assert.match(page, /const Universe3DReal = lazy\(/);
    assert.match(page, /choice\.mode === "real" && profileChoice/);
    const settings = read("src/components/mission/settings-page.tsx");
    const setting = settings.slice(settings.indexOf("function UniverseHomeSetting"), settings.indexOf("export function SettingsPage"));
    assert.match(setting, /useState\(false\)/);
    assert.match(setting, /getItem\(HOME_KEY\) === "1"/);
  });
});

describe("realistic universe shows only real recorded activity", () => {
  it("the rendered layer excludes demonstrations, hidden endpoints and unverified journeys", () => {
    const { g, ships } = shown(sampleFacts({ simulated: false, fixture: false }));
    const active = recordedJourneys(g, ships);
    assert.ok(active.length > 0);
    for (const provenance of ["fixture", "unknown", "simulated"] as const) {
      assert.deepEqual(recordedJourneys({ ...g, provenance }, ships), []);
    }
    const trip = active[0]!;
    for (const change of [{ demo: true }, { available: false }, { recordId: null }, { kind: null }, { at: "missing" }, { home: "missing" }]) {
      assert.deepEqual(recordedJourneys(g, [{ ...trip, ...change }]), []);
    }
    assert.deepEqual(recordedJourneys(g, []), []);
  });
  it("moves a ship and draws a work link only for a running record on a real host", () => {
    const facts = sampleFacts({ simulated: false, fixture: false });
    const ids = runningIds(facts);
    assert.ok(ids.size >= 1);
    const view = shown(facts);
    assert.equal(view.g.provenance, "real");
    const active = view.journeys.filter((j) => j.journey.active);
    assert.ok(active.length >= 1, "the sample records at least one real journey");
    for (const j of active) {
      assert.equal(j.journey.demo, false, j.ship);
      assert.ok(j.journey.recordId && ids.has(j.journey.recordId), `${j.ship} ${j.journey.recordId}`);
      assert.equal(j.view.status, "in_transit");
    }
    const idle = view.journeys.filter((j) => !j.journey.active);
    for (const j of idle) {
      assert.equal(j.view.status, "docked", j.ship);
      assert.equal(j.view.at, j.view.home, j.ship);
      assert.equal(j.journey.recordId, null, j.ship);
    }
    const queued = new Set((facts.office?.tasks ?? []).filter((t) => t.state !== "running").map((t) => t.id));
    for (const j of active) assert.equal(queued.has(j.journey.recordId!), false, j.journey.recordId!);
    const edges = workEdges(facts);
    assert.ok(edges.some((e) => e.kind === "task"));
    assert.equal(edges.some((e) => e.kind === "demo"), false);
    for (const e of edges) {
      assert.equal(isSolidEdge(e.kind), true, e.label);
      assert.equal([...ids].some((id) => e.evidence.includes(id)), true, e.evidence);
    }
    const slice = pickSlice(view.g, view.ships);
    for (const n of [slice.station, slice.claude, slice.project]) if (n) assert.ok(view.g.nodes.some((x) => x.id === n.id));
  });

  it("shows nothing travelling when no record is running", () => {
    const facts = sampleFacts({ simulated: false, activity: "none" });
    const view = shown(facts);
    assert.equal(runningIds(facts).size, 0);
    assert.equal(view.journeys.some((j) => j.journey.active), false);
    for (const j of view.journeys) {
      assert.equal(j.view.status, "docked");
      assert.equal(j.journey.destination, null);
      assert.equal(j.journey.demo, false);
    }
    assert.equal(workEdges(facts).length, 0);
    for (const p of view.plans) {
      assert.equal(p.destination, null, p.character);
      assert.equal(p.recordId, null, p.character);
      assert.equal(p.activity, "decorative-idle", p.character);
    }
  });

  it("labels simulated and fixture activity as a demonstration and never as a real link", () => {
    for (const facts of [sampleFacts({ simulated: true }), sampleFacts({ fixture: true, simulated: true })]) {
      const view = shown(facts);
      assert.notEqual(view.g.provenance, "real");
      const active = view.journeys.filter((j) => j.journey.active);
      assert.ok(active.length >= 1, view.g.provenance);
      for (const j of active) {
        assert.equal(j.journey.demo, true, j.ship);
        assert.match(j.view.reason, /Demonstration/, j.ship);
      }
      const edges = workEdges(facts);
      assert.ok(edges.length >= 1, view.g.provenance);
      for (const e of edges) {
        assert.equal(e.kind, "demo", e.label);
        assert.equal(isSolidEdge(e.kind), false, e.label);
        assert.match(e.label, /^Demonstration: /);
      }
      assert.equal(view.g.edges.some((e) => (e.kind === "task" || e.kind === "handoff") && /Running|Working|Review/.test(e.label)), false);
    }
  });

  it("does not promote office activity when the overview could not be read", () => {
    const facts = { ...sampleFacts({ simulated: false }), overview: null };
    const view = shown(facts);
    assert.equal(view.g.provenance, "unknown");
    assert.equal(view.g.edges.filter((e) => isSolidEdge(e.kind)).length, 0);
    assert.equal(workEdges(facts).length, 0);
    for (const j of view.journeys) assert.equal(j.journey.active && !j.journey.demo, false, j.ship);
  });

  it("refuses a journey that is missing any part of its record, and never lights a planned world", () => {
    const claude = shown(sampleFacts({ simulated: false })).journeys.find((j) => j.ship === "claude")!;
    assert.equal(claude.journey.active, true);
    const broken: ShipView[] = [
      { ...claude.view, recordId: null },
      { ...claude.view, kind: null },
      { ...claude.view, available: false },
      { ...claude.view, status: "docked", at: claude.view.home },
      { ...claude.view, at: claude.view.home },
    ];
    for (const view of broken) assert.equal(shipJourney(view).active, false, JSON.stringify(view));
    assert.equal(shipJourney(undefined).active, false);
    for (const state of ["operational", "connected", "degraded", "unverified", "not_configured"] as const) assert.equal(facilityGlow(state, "planned"), 0, state);
  });

  it("holds when the record goes away, and does not arrive, return or dock", () => {
    const claude = shown(sampleFacts({ simulated: false })).journeys.find((j) => j.ship === "claude")!.view;
    const away = { ...initialMotion(), s: 40, v: 12, phase: "cruise" as const, thrusting: true, docking: false, dockedAt: null, facing: 1 as const };
    assert.equal(journeyGap(claude, away.s, true), null, "a backed journey is not a gap");
    assert.equal(journeyGap({ ...claude, recordId: null }, away.s, true), "stale");
    assert.equal(journeyGap({ ...claude, available: false }, away.s, true), "interrupted");
    assert.equal(journeyGap({ ...claude, status: "docked", at: claude.home, recordId: null, kind: null }, away.s, true), "unavailable");
    assert.equal(journeyGap({ ...claude, recordId: null }, 0.5, true), null, "still on the home dock");
    assert.equal(journeyGap({ ...claude, recordId: null }, away.s, false), null, "nothing is drawn");

    const hold = gapHold();
    assert.equal(hold.move, false);
    assert.equal(hold.returnHome, false);
    assert.equal(hold.dock, false);
    const held = applyGapHold(away);
    assert.equal(held.s, away.s, "the ship stays where it was last shown");
    assert.equal(held.dockedAt, null);
    assert.equal(held.phase, "holding");
    assert.equal(held.v, 0);
    assert.equal(held.thrusting, false);
    assert.equal(held.docking, false);
    assert.notEqual(held.phase, "returning");
    assert.notEqual(held.dockedAt, "destination");

    for (const kind of ["stale", "interrupted", "unavailable"] as const) {
      const copy = gapCopy(kind, "the agent stopped answering");
      assert.match(copy.title, /held where it was last shown and is not moving/);
      assert.doesNotMatch(copy.title, /returned|arrived|docked/);
      assert.match(copy.caption, /an absent record never means the ship returned or arrived/);
      assert.match(copy.label, new RegExp(kind));
    }

    const scene = read("src/components/mission/universe/real/real-scene.ts");
    assert.match(scene, /return journeyGap\(this\.shipView \?\? undefined, this\.motion\.s, !!this\.ship\)/);
    assert.match(scene, /this\.motion = applyGapHold\(this\.motion\)/);
    assert.match(scene, /const copy = gapCopy\(gk, v\?\.reason \?\? ""\)/);
    assert.match(scene, /j\.demo \? " \(demonstration\)" : ""/);
    const step = scene.slice(scene.indexOf("private stepShip"), scene.indexOf("private motionAllowed"));
    assert.ok(step.includes("if (gap)") && step.indexOf("applyGapHold") < step.indexOf("stepMotion("), "a gap returns before any travel step");
    assert.match(step, /return; \/\/ the ship stays exactly where it was last drawn/);
  });

  it("gives a viewer or a signed-out session no journeys and no work links", () => {
    for (const role of ["viewer", "none"] as const) {
      const facts = sampleFacts({ simulated: false, viewer: role });
      const g = visibleGraph(buildUniverse(facts), role);
      const ships = planShips(g, facts, planTravel(g, facts));
      for (const s of ships) assert.equal(shipJourney(s).active, false, s.ship);
      const slice = pickSlice(g, ships);
      assert.ok(slice.station);
      assert.equal(slice.claude, null);
      assert.equal(slice.project, null);
      assert.equal(g.edges.some((e) => e.kind === "task" || e.kind === "handoff" || e.kind === "demo"), false);
    }
  });
});

describe("realistic universe never starts any actions", () => {
  it("a click only opens an existing page to read", () => {
    const known = new Set(navEntries.map((e) => e.to));
    for (const id of ["agent:claude", "agent:ozo", "agent:grok", "project:p1", "business:rdh", "system:lenovo", "service:x", "ship:claude", "moon:codex", "", null]) {
      const to = pageForNode(id);
      assert.ok(known.has(to), `${String(id)} -> ${to}`);
      assert.equal(to.includes("/api"), false, to);
      assert.equal(to.includes("?"), false, to);
    }
    assert.equal(pageForNode("agent:claude"), "/agents");
    assert.equal(pageForNode("agent:ozo"), "/assistant");
    assert.equal(pageForNode("project:p1"), "/projects");
    for (const tab of TABLET_TABS) assert.ok(known.has(tab), tab);
    const home = read("src/components/mission/universe/home/universe-home.tsx");
    assert.match(home, /onOpenPage=\{\(id\) => openPage\(pageForNode\(id\)\)\}/);
    assert.match(home, /const openPage = useCallback\(\(to: string\) => \{ setPath\(to\); setOpen\(true\); \}/);
    assert.match(home, /src=\{`\$\{path\}/);
  });

  it("the universe code issues no write: the only request is a read of recorded state", () => {
    const dirs = [join(root, "src/components/mission/universe"), join(root, "src/lib/mission/universe")];
    const files = [...dirs.flatMap(walk), join(root, "src/routes/universe.tsx")];
    const forbidden = [/method\s*:\s*["'](POST|PUT|PATCH|DELETE)["']/, /new\s+WebSocket\s*\(/, /sendBeacon\s*\(/, /XMLHttpRequest/, /agents\/dispatch/, /agents\/tasks/, /\/api\/v1\/workflows/];
    const fetches: string[] = [];
    for (const file of files) {
      const text = readFileSync(file, "utf8");
      for (const rule of forbidden) assert.equal(rule.test(text), false, `${file} matches ${rule}`);
      if (/fetch\s*\(/.test(text)) fetches.push(file);
    }
    assert.deepEqual(fetches.map((f) => f.replaceAll("\\", "/").split("/src/")[1]), ["components/mission/universe/use-universe-data.ts"]);
    const data = read("src/components/mission/universe/use-universe-data.ts");
    assert.match(data, /fetch\(path, \{ credentials: "same-origin", headers: \{ "x-mc-request": "1" \}, signal \}\)/);
    assert.doesNotMatch(data, /method\s*:/);
    assert.deepEqual([...data.matchAll(/get\("([^"]+)"/g)].map((m) => m[1]), [
      "/api/v1/integrations/overview",
      "/api/v1/office/state",
      "/api/v1/workspace/projects",
      "/api/v1/business/state",
    ]);
  });
});

function walk(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    if (name.endsWith(".test.ts")) continue;
    const path = join(dir, name);
    if (statSync(path).isDirectory()) out.push(...walk(path));
    else if (name.endsWith(".ts") || name.endsWith(".tsx")) out.push(path);
  }
  return out;
}

describe("the View box is remembered per browser", () => {
  it("accepts only exact known choices from storage", async () => {
    const { storedRenderer, RENDERER_KEY } = await import("./fallback.ts");
    assert.equal(RENDERER_KEY, "mc.universe.renderer");
    for (const v of ["auto", "3d", "2d", "real"]) assert.equal(storedRenderer(v), v);
    for (const v of [null, undefined, "", "Real", "REAL", "beta", "cinematic", 1, {}]) assert.equal(storedRenderer(v), null);
  });

  it("a remembered realistic choice is still the person's choice and still needs WebGL", async () => {
    const { storedRenderer } = await import("./fallback.ts");
    const pref = storedRenderer("real");
    assert.ok(pref);
    const asked = chooseRenderer(strong, pref);
    assert.equal(asked.mode, "real");
    assert.equal(asked.automatic, false);
    assert.equal(chooseRenderer({ ...strong, webgl: false }, pref).mode, "2d");
  });
});
