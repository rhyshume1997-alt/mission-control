import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import {
  AMBIENT_FPS,
  AMBIENT_IDLE_AFTER_MS,
  AmbientClock,
  ambientAllowed,
  ambientInterval,
  dockPoint,
  ERRAND,
  errandTarget,
  mayRoam,
  ROAM_REACH,
  roamLabel,
  roamPlaces,
  roamShip,
  DRIFT_SHARE,
  IDLE_CYCLE,
  IDLE_WORDS,
  idleShip,
  mayIdle,
  shuttlePose,
  shuttleRoutes,
  shuttlesFor,
  worldPositions,
  type AmbientBody,
} from "./ambient.ts";
import { sampleFacts } from "./fixtures.ts";
import type { Vec3 } from "./layout.ts";
import { buildUniverse } from "./model.ts";
import { PROFILES, PROFILE_IDS } from "./real/profiles.ts";
import { CLEARANCE, systemMap } from "./real/system.ts";
import { planShips } from "./ships.ts";
import { planTravel } from "./travel.ts";

const dist = (a: Vec3, b: Vec3) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
const map = systemMap(buildUniverse(sampleFacts()));
const bodies: AmbientBody[] = map.worlds.map((w) => ({ id: w.id, pos: w.pos, radius: w.radius, parent: w.parent }));
const byId = new Map(bodies.map((b) => [b.id, b]));
const amplitude = CLEARANCE * DRIFT_SHARE;
const setup = (facts = sampleFacts({ simulated: false })) => {
  const g = buildUniverse(facts);
  return planShips(g, facts, planTravel(g, facts));
};

/** A lone home, a home with a close neighbour, and real fixture worlds with their real neighbours. */
const lone: AmbientBody = { id: "agent:lone", pos: { x: 0, y: 0, z: 0 }, radius: 100 };
const homes: { home: AmbientBody; others: AmbientBody[] }[] = [
  { home: lone, others: [] },
  { home: lone, others: [{ id: "agent:near", pos: { x: 400, y: 0, z: 0 }, radius: 80 }] },
  ...["agent:claude", "agent:chatgpt", "agent:gemini", "agent:sys"].map((id) => ({ home: byId.get(id)!, others: bodies })),
];
const shipIds = ["claude", "chatgpt", "gemini", "grok", "qwen", "sys", "codex"];
const times = (end: number, step: number) => Array.from({ length: Math.floor(end / step) + 1 }, (_, i) => i * step);

describe("ambient: never a working state", () => {
  const words = new Set(Object.values(IDLE_WORDS));
  it("every idle pose over several cycles says idle and is not working", () => {
    for (const { home, others } of homes) {
      for (const id of shipIds) {
        for (const t of times(3 * IDLE_CYCLE + 60, 0.5)) {
          const p = idleShip(id, t, home, others);
          assert.equal(p.working, false);
          assert.ok(words.has(p.label), p.label);
          assert.match(p.label, /idle/i);
          assert.doesNotMatch(p.label, /work|deliver|task|busy|running|transit/i);
        }
      }
    }
    for (const w of Object.values(IDLE_WORDS)) assert.doesNotMatch(w, /work|deliver|task|busy|running|transit/i);
  });
  it("every shuttle pose is not working", () => {
    const routes = shuttlesFor(shuttleRoutes(map.links));
    assert.ok(routes.length > 0);
    for (const r of routes) for (const t of times(600, 1.5)) assert.equal(shuttlePose(r, byId.get(r.from)!, byId.get(r.to)!, t).working, false);
  });
  it("the ambient source never reads work records or sets a working state", () => {
    const src = readFileSync(new URL("./ambient.ts", import.meta.url), "utf8");
    // Comments may explain what the module refuses to do; check the code only.
    const code = src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
    assert.doesNotMatch(code, /\btasks?\b|\btaskId\b|\bleases?\b|\breviews?\b|\bapprovals?\b/i);
    assert.doesNotMatch(code, /status\s*[:=]\s*["']in_transit["']/);
    assert.doesNotMatch(code, /working\s*:\s*true/);
    assert.doesNotMatch(code, /import\s+(?!type)[^;]*from\s+["']\.\/(ships|travel|traffic|model)/, "no runtime imports of work models");
  });
});

describe("ambient: which ships may idle", () => {
  it("follows status, availability and the record", () => {
    assert.equal(mayIdle({ status: "in_transit", available: true, recordId: null }), false);
    assert.equal(mayIdle({ status: "docked", available: false, recordId: null }), false);
    assert.equal(mayIdle({ status: "docked", available: true, recordId: "t-1" }), false);
    assert.equal(mayIdle({ status: "docked", available: true, recordId: null }), true);
  });
  it("a travelling ship in the busy fixture cannot idle; unavailable ones cannot either", () => {
    const ships = setup();
    const claude = ships.find((s) => s.ship === "claude")!;
    assert.equal(claude.status, "in_transit");
    assert.ok(claude.recordId);
    assert.equal(mayIdle(claude), false);
    for (const s of ships) {
      if (s.status === "in_transit" || !s.available || s.recordId) assert.equal(mayIdle(s), false, s.ship);
      else assert.equal(mayIdle(s), true, s.ship);
    }
    assert.ok(ships.some((s) => !s.available), "the fixture has an unavailable agent");
  });
  it("in the quiet fixture every available ship may idle", () => {
    const ships = setup(sampleFacts({ simulated: false, activity: "none" }));
    for (const s of ships) assert.equal(mayIdle(s), s.available, s.ship);
    assert.equal(mayIdle(ships.find((s) => s.ship === "claude")!), true);
  });
});

describe("ambient: reduced motion and Static stay still", () => {
  it("ambientAllowed follows reduced motion and the profile cap", () => {
    for (const id of PROFILE_IDS) assert.equal(ambientAllowed({ reducedMotion: true, frameCap: PROFILES[id].frameCap }), false, id);
    assert.equal(ambientAllowed({ reducedMotion: false, frameCap: PROFILES.static.frameCap }), false);
    for (const id of ["high", "balanced", "low", "ambient"] as const) assert.equal(ambientAllowed({ reducedMotion: false, frameCap: PROFILES[id].frameCap }), true, id);
  });
  it("the clock never advances when not allowed", () => {
    const c = new AmbientClock();
    for (let i = 0; i < 100; i++) c.step(16, { allowed: false, hidden: false });
    assert.equal(c.t, 0);
  });
  it("at t = 0 everything is the resting layout", () => {
    const pos = worldPositions(bodies, 0, amplitude);
    assert.equal(pos.size, bodies.length);
    for (const b of bodies) assert.deepEqual(pos.get(b.id), b.pos, b.id);
    for (const { home, others } of homes) for (const id of shipIds) {
      const p = idleShip(id, 0, home, others);
      assert.equal(p.phase, "docked");
      assert.deepEqual(p.pos, dockPoint(home, id));
    }
    for (const r of shuttlesFor(shuttleRoutes(map.links))) assert.equal(shuttlePose(r, byId.get(r.from)!, byId.get(r.to)!, 0).visible, false);
  });
  it("no frame cap means no ambient frames", () => {
    assert.equal(ambientInterval(null, 0), Infinity);
    assert.equal(ambientInterval(null, 1e9), Infinity);
  });
});

describe("ambient: a hidden tab pauses", () => {
  it("does not advance while hidden, and does not jump on resume", () => {
    const c = new AmbientClock();
    c.step(50, { allowed: true, hidden: false });
    const before = c.t;
    for (let i = 0; i < 100; i++) c.step(1000, { allowed: true, hidden: true });
    assert.equal(c.t, before);
    c.step(3_600_000, { allowed: true, hidden: false });
    assert.ok(c.t - before <= 0.1 + 1e-12, `${c.t - before}`);
    assert.ok(c.t > before);
  });
  it("ignores bad steps", () => {
    const c = new AmbientClock();
    for (const d of [0, -5, NaN]) c.step(d, { allowed: true, hidden: false });
    assert.equal(c.t, 0);
  });
});

describe("ambient: throttle", () => {
  const near = (a: number, b: number) => assert.ok(Math.abs(a - b) < 1e-9, `${a} vs ${b}`);
  it("ambient frames are slower than the cap, and slower still after a quiet spell", () => {
    near(ambientInterval(60, 0), 1000 / AMBIENT_FPS);
    near(ambientInterval(60, 0), 1000 / 24);
    near(ambientInterval(60, AMBIENT_IDLE_AFTER_MS), 100);
    near(ambientInterval(60, 90_000), 100);
    near(ambientInterval(12, 0), 1000 / 12);
    for (const id of PROFILE_IDS) {
      const cap = PROFILES[id].frameCap;
      if (cap) assert.ok(ambientInterval(cap, 0) >= 1000 / cap - 1e-9, id);
    }
  });
});

describe("ambient: continuity", () => {
  it("idle ships never jump", () => {
    for (const { home, others } of homes) {
      for (const id of shipIds) {
        const limit = home.radius * 0.6;
        let prev = idleShip(id, 0, home, others).pos;
        for (const t of times(3 * IDLE_CYCLE + 60, 0.5).slice(1)) {
          const p = idleShip(id, t, home, others).pos;
          const d = dist(prev, p);
          assert.ok(d <= limit, `${id} at ${home.id} jumped ${d.toFixed(1)} at t=${t}`);
          prev = p;
        }
      }
    }
  });
  it("the lone and neighboured homes do drift somewhere in three cycles", () => {
    const phases = new Set<string>();
    for (const id of shipIds) for (const t of times(3 * IDLE_CYCLE + 60, 2)) phases.add(idleShip(id, t, homes[1]!.home, homes[1]!.others).phase);
    assert.ok(phases.has("patrol") && phases.has("docked"));
    assert.ok(phases.has("loitering"), "a neighbour within reach is visited sometimes");
    const alone = new Set(times(3 * IDLE_CYCLE + 60, 2).map((t) => idleShip("claude", t, lone, []).phase));
    assert.ok(!alone.has("loitering") && !alone.has("drifting out"), "no neighbour, no drift");
  });
  it("worlds stay near their resting place, and moons keep their distance to their parent", () => {
    const rest = new Map(bodies.map((b) => [b.id, b.pos]));
    let prev = worldPositions(bodies, 0, amplitude);
    for (const t of times(2000, 2.5).slice(1)) {
      const now = worldPositions(bodies, t, amplitude);
      for (const b of bodies) {
        const p = now.get(b.id)!;
        if (!b.parent) assert.ok(dist(p, rest.get(b.id)!) <= amplitude * 2.2, `${b.id} at ${t}`);
        else {
          const arm = dist(b.pos, byId.get(b.parent)!.pos);
          assert.ok(Math.abs(dist(p, now.get(b.parent)!) - arm) < 1e-6, `${b.id} at ${t}`);
          // A moon goes round its parent, so it may be up to the arm's diameter from rest, plus the parent's own drift.
          assert.ok(dist(p, rest.get(b.id)!) <= 2 * arm + amplitude * 2.2 + 1e-6, `${b.id} at ${t}`);
        }
        assert.ok(dist(p, prev.get(b.id)!) < amplitude, `${b.id} smooth at ${t}`);
      }
      prev = now;
    }
    assert.deepEqual(worldPositions(bodies, 500, amplitude).get("agent:ozo"), byId.get("agent:ozo")!.pos, "Ozo's station stays put");
  });
});

describe("ambient: no collisions", () => {
  it("no two worlds' surfaces overlap over twenty minutes of drift", () => {
    const fails: string[] = [];
    for (const t of times(1200, 5)) {
      const pos = worldPositions(bodies, t, amplitude);
      for (let i = 0; i < bodies.length; i++) for (let j = i + 1; j < bodies.length; j++) {
        const a = bodies[i]!, b = bodies[j]!;
        const gap = dist(pos.get(a.id)!, pos.get(b.id)!) - a.radius - b.radius;
        if (!(gap > 0)) fails.push(`${a.id} / ${b.id} at t=${t}: gap ${gap.toFixed(1)}`);
      }
    }
    assert.deepEqual(fails.slice(0, 20), [], `${fails.length} overlaps`);
  });
});

describe("ambient: shuttle routes", () => {
  const links = [
    { from: "a", to: "b", kind: "operational" },
    { from: "b", to: "a", kind: "connected" },
    { from: "a", to: "c", kind: "planned" },
    { from: "c", to: "c", kind: "operational" },
    { from: "c", to: "d", kind: "degraded" },
    { from: "d", to: "e", kind: "task" },
  ];
  it("skips planned links and self links, and each pair once", () => {
    assert.deepEqual(shuttleRoutes(links), [{ from: "a", to: "b" }, { from: "c", to: "d" }, { from: "d", to: "e" }]);
  });
  it("honours max", () => {
    assert.equal(shuttleRoutes(links, 2).length, 2);
    assert.equal(shuttleRoutes(links, 1).length, 1);
    assert.ok(shuttleRoutes(map.links).length <= 14);
  });
  it("the fixture's routes never use a planned link", () => {
    const planned = new Set(map.links.filter((l) => l.kind === "planned").map((l) => [l.from, l.to].sort().join("|")));
    const solid = new Set(map.links.filter((l) => l.kind !== "planned").map((l) => [l.from, l.to].sort().join("|")));
    for (const r of shuttleRoutes(map.links)) {
      const key = [r.from, r.to].sort().join("|");
      assert.ok(solid.has(key) && (!planned.has(key) || solid.has(key)), key);
    }
  });
});

// ---- roaming (Sims-style idle life) ----

const roamWorlds = [
  { id: "agent:claude", pos: { x: 0, y: 0, z: 0 }, radius: 10 },
  { id: "svc:jellyfin", pos: { x: 120, y: 0, z: 0 }, radius: 8 },
  { id: "svc:home", pos: { x: -150, y: 0, z: 40 }, radius: 8 },
  { id: "biz:rdh", pos: { x: 0, y: 0, z: 400 }, radius: 12 },
  { id: "agent:ozo", pos: { x: 60, y: 0, z: -90 }, radius: 14 },
];
const roamHome = roamWorlds[0]!;
const roamOthers = roamWorlds.slice(1);
const names: Record<string, string> = { "agent:claude": "Claude", "svc:jellyfin": "Jellyfin", "svc:home": "Home Assistant", "biz:rdh": "RDH Coaching", "agent:ozo": "Ozo" };
const nameOf = (id: string) => names[id] ?? id;

it("roaming is idle life: every label starts with Idle and no pose is ever working", () => {
  for (let t = 0; t < 1800; t += 0.7) {
    const p = roamShip("claude", t, roamHome, roamOthers, nameOf);
    assert.equal(p.working, false);
    assert.match(p.label, /^Idle · /);
    assert.doesNotMatch(p.label, /work|task|busy|running/i);
  }
});

it("roaming visibly moves within seconds and visits other worlds", () => {
  const seen = new Set<string>();
  const phases = new Set<string>();
  let travelled = 0;
  let prev = roamShip("claude", 0, roamHome, roamOthers, nameOf).pos;
  for (let t = 0.25; t < 600; t += 0.25) {
    const p = roamShip("claude", t, roamHome, roamOthers, nameOf);
    travelled += Math.hypot(p.pos.x - prev.x, p.pos.y - prev.y, p.pos.z - prev.z);
    prev = p.pos;
    phases.add(p.phase);
    if (p.phase === "visiting") seen.add(p.near);
  }
  assert.ok(seen.size >= 3, `visited ${[...seen]}`);
  for (const ph of ["resting", "travelling", "visiting"]) assert.ok(phases.has(ph), `phase ${ph}`);
  // In the first minute it has clearly gone somewhere: far more than a slow drift.
  let firstMinute = 0;
  prev = roamShip("claude", 0, roamHome, roamOthers).pos;
  for (let t = 0.25; t <= 60; t += 0.25) {
    const p = roamShip("claude", t, roamHome, roamOthers).pos;
    firstMinute += Math.hypot(p.x - prev.x, p.y - prev.y, p.z - prev.z);
    prev = p;
  }
  assert.ok(firstMinute > 100, `moved ${firstMinute.toFixed(0)} units in the first minute`);
  assert.ok(travelled > 0);
});

it("roaming never jumps: positions are continuous across errands and hours", () => {
  for (const base of [0, 3600, 7 * 3600]) {
    let prev = roamShip("gemini", base, roamHome, roamOthers).pos;
    for (let t = base + 0.05; t < base + 4 * ERRAND; t += 0.05) {
      const p = roamShip("gemini", t, roamHome, roamOthers).pos;
      const step = Math.hypot(p.x - prev.x, p.y - prev.y, p.z - prev.z);
      assert.ok(step < 12, `jump of ${step.toFixed(1)} at t=${t.toFixed(2)}`);
      prev = p;
    }
  }
});

it("roaming is deterministic, starts at rest, and never visits the same world twice in a row", () => {
  assert.deepEqual(roamShip("grok", 123.4, roamHome, roamOthers), roamShip("grok", 123.4, roamHome, roamOthers));
  const start = roamShip("grok", 0, roamHome, roamOthers);
  assert.equal(start.phase, "resting");
  assert.deepEqual(start.pos, dockPoint(roamHome, "grok"));
  const places = roamPlaces(roamHome, roamOthers);
  assert.equal(places.length, Math.min(ROAM_REACH, roamOthers.length));
  for (let k = 1; k < 500; k++) {
    const a = errandTarget("grok", k - 1, roamHome, places), b = errandTarget("grok", k, roamHome, places);
    if (a.id !== roamHome.id) assert.notEqual(a.id, b.id, `errand ${k}`);
  }
});

it("roaming labels name the place", () => {
  assert.equal(roamLabel("visiting", "Jellyfin"), "Idle · visiting Jellyfin");
  assert.equal(roamLabel("travelling", "Ozo"), "Idle · on the way to Ozo");
  assert.equal(roamLabel("resting", "x"), "Idle · resting at home");
  assert.equal(roamLabel("heading home", "x"), "Idle · heading home");
});

it("any docked ship with no journey roams, running or not; a real journey never does", () => {
  assert.equal(mayRoam({ status: "docked", recordId: null }), true);
  assert.equal(mayRoam({ status: "in_transit", recordId: "task-1" }), false);
  assert.equal(mayRoam({ status: "docked", recordId: "task-1" }), false);
});
