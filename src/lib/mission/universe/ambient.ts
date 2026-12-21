/**
 * Ambient life for the Universe: worlds turning and drifting on slow orbits, moons going round their planets, each AI's
 * ship idling around its home world (patrols, docking and undocking, an occasional drift to a nearby world and back), and
 * small shuttles wandering along the links. Pure, so every rule can be unit tested without WebGL.
 *
 * Honesty. Ambient motion is decoration. Nothing here reads a task, a lease, a review or an approval, and nothing here can
 * return a working state: every pose carries `working: false` and an idle label. Real work stays on its own records and
 * visuals (the courier, its bright trail and glow, "in transit"). A ship whose record sends it somewhere, or whose agent is
 * unavailable, never idles: the first stays with its real journey, the second stays docked and dimmed.
 *
 * Stillness. Reduced motion and the Static profile mean still: `ambientAllowed` is false, the clock never advances, and at
 * time 0 every pose is exactly the resting layout (worlds where the layout puts them, ships docked, no shuttles).
 *
 * Cost. The clock advances only while the page draws, and the page does not draw while the tab is hidden or the view is off
 * screen. Ambient-only frames are throttled well below the profile's cap (`ambientInterval`).
 */
import type { Vec3 } from "./layout.ts";

/** Frame rates for ambient-only frames: interactive, and after a quiet spell. GPU stays low while Rhys games. */
export const AMBIENT_FPS = 24;
export const AMBIENT_IDLE_FPS = 10;
export const AMBIENT_IDLE_AFTER_MS = 90_000;

/** Whether ambient motion may run at all. Reduced motion or a profile with no frame cap (Static) means still. */
export function ambientAllowed(o: { reducedMotion: boolean; frameCap: number | null }): boolean {
  return !o.reducedMotion && !!o.frameCap && o.frameCap > 0;
}

/** Milliseconds between ambient-only frames, never faster than the profile's own cap. */
export function ambientInterval(frameCap: number | null, quietForMs: number): number {
  if (!frameCap) return Infinity;
  const fps = Math.min(frameCap, quietForMs >= AMBIENT_IDLE_AFTER_MS ? AMBIENT_IDLE_FPS : AMBIENT_FPS);
  return 1000 / fps;
}

/**
 * The ambient clock, in seconds. It moves only while ambient motion is allowed and the page is visible, and a single step is
 * capped, so a tab that was hidden for an hour resumes where it stopped instead of jumping.
 */
export class AmbientClock {
  t = 0;
  step(dtMs: number, o: { allowed: boolean; hidden: boolean }): number {
    if (!o.allowed || o.hidden || !(dtMs > 0)) return this.t;
    this.t += Math.min(dtMs, 100) / 1000;
    return this.t;
  }
  reset() {
    this.t = 0;
  }
}

/** A stable number in [0, 1) from a string, so each world and ship has its own pace without randomness. */
export function hash01(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return ((h >>> 0) % 100000) / 100000;
}

const TAU = Math.PI * 2;
const add = (a: Vec3, b: Vec3): Vec3 => ({ x: a.x + b.x, y: a.y + b.y, z: a.z + b.z });
const sub = (a: Vec3, b: Vec3): Vec3 => ({ x: a.x - b.x, y: a.y - b.y, z: a.z - b.z });
const scale = (a: Vec3, k: number): Vec3 => ({ x: a.x * k, y: a.y * k, z: a.z * k });
const len = (a: Vec3) => Math.hypot(a.x, a.y, a.z);
const lerp = (a: Vec3, b: Vec3, k: number): Vec3 => ({ x: a.x + (b.x - a.x) * k, y: a.y + (b.y - a.y) * k, z: a.z + (b.z - a.z) * k });
const smooth = (k: number) => {
  const c = Math.min(1, Math.max(0, k));
  return c * c * (3 - 2 * c);
};
const unit = (a: Vec3, fallback: Vec3 = { x: 0, y: 0, z: 1 }) => {
  const l = len(a);
  return l > 1e-9 ? scale(a, 1 / l) : fallback;
};

// ---- worlds ----

/** A world as the ambient layer needs it. Units are the caller's (system units in the realistic view). */
export type AmbientBody = { id: string; pos: Vec3; radius: number; parent?: string | null };

/** How far a world's slow orbit carries it from its resting place, as a share of the room between worlds. */
export const DRIFT_SHARE = 0.2;
/** How far either way a moon swings along its orbit, in radians. */
export const MOON_SWING = 0.35;

/** Turning about its own axis: one turn every 4 to 7 minutes. Returns radians to add to the world's resting angle. */
export function spinAngle(id: string, t: number): number {
  const period = 240 + 180 * hash01(id + ":spin");
  return (t / period) * TAU;
}

/**
 * Where every world is at time `t`. A planet drifts round a small slow orbit about its resting place (a period of 10 to 15
 * minutes, `amplitude` across); a moon also swings to and fro along its orbit round its parent (MOON_SWING either way, every 5 to 8 minutes).
 * Ozo's station, the centre of the universe, stays put. At `t = 0` every world is exactly at rest.
 */
/**
 * How far a moon may swing: MOON_SWING, or less (down to none) if any part of that arc would bring it within reach of a
 * world outside its own family, allowing for both drifting. Read from the resting layout, so it is the same every frame.
 */
export function moonRoom(moon: AmbientBody, parent: AmbientBody, bodies: AmbientBody[], amplitude: number): number {
  const arm = sub(moon.pos, parent.pos);
  const others = bodies.filter((o) => o.id !== moon.id && o.id !== parent.id && o.parent !== parent.id);
  for (const k of [1, 0.5, 0.25]) {
    let clear = true;
    for (let i = -8; i <= 8 && clear; i++) {
      const a = (MOON_SWING * k * i) / 8, c = Math.cos(a), s = Math.sin(a);
      const p = add(parent.pos, { x: arm.x * c - arm.z * s, y: arm.y, z: arm.x * s + arm.z * c });
      clear = others.every((o) => len(sub(p, o.pos)) - moon.radius - o.radius > amplitude * 3);
    }
    if (clear) return MOON_SWING * k;
  }
  return 0;
}

export function worldPositions(bodies: AmbientBody[], t: number, amplitude: number): Map<string, Vec3> {
  const rest = new Map(bodies.map((b) => [b.id, b]));
  const out = new Map<string, Vec3>();
  const drift = (b: AmbientBody): Vec3 => {
    if (b.id === "agent:ozo" || t === 0) return { x: 0, y: 0, z: 0 };
    const period = 600 + 300 * hash01(b.id + ":orbit");
    const phase = hash01(b.id + ":phase") * TAU;
    const a = phase + (t / period) * TAU;
    // Offsets measured from the starting phase, so t = 0 is the resting place exactly.
    return {
      x: amplitude * (Math.cos(a) - Math.cos(phase)),
      y: amplitude * 0.25 * (Math.sin(a * 2) - Math.sin(phase * 2)),
      z: amplitude * (Math.sin(a) - Math.sin(phase)),
    };
  };
  const place = (b: AmbientBody): Vec3 => {
    const done = out.get(b.id);
    if (done) return done;
    const parent = b.parent ? rest.get(b.parent) : undefined;
    let p: Vec3;
    if (parent && parent.id !== b.id) {
      const centre = place(parent);
      const arm = sub(b.pos, parent.pos);
      // A moon swings to and fro along its orbit rather than all the way round, so it never sweeps through a neighbour.
      const period = 300 + 180 * hash01(b.id + ":moon");
      const ang = moonRoom(b, parent, bodies, amplitude) * Math.sin((t / period) * TAU);
      const c = Math.cos(ang), s = Math.sin(ang);
      p = t === 0 ? { ...b.pos } : add(centre, { x: arm.x * c - arm.z * s, y: arm.y, z: arm.x * s + arm.z * c });
    } else {
      p = add(b.pos, drift(b));
    }
    out.set(b.id, p);
    return p;
  };
  for (const b of bodies) place(b);
  return out;
}

// ---- ships ----

export type IdlePhase = "docked" | "undocking" | "patrol" | "drifting out" | "loitering" | "drifting back" | "docking";
/** The only words an idle ship may carry. None of them says it is doing work. */
export const IDLE_WORDS: Record<IdlePhase, string> = {
  docked: "Docked · idle",
  undocking: "Undocking · idle",
  patrol: "Idle patrol",
  "drifting out": "Idle drift",
  loitering: "Idle drift",
  "drifting back": "Idle drift, heading home",
  docking: "Docking · idle",
};

export type IdlePose = {
  pos: Vec3;
  /** Unit vector the nose points along. */
  heading: Vec3;
  phase: IdlePhase;
  label: string;
  /** The world it is idling near: home, or the neighbour it drifted to. */
  near: string;
  /** Always false. Ambient motion is never work. */
  working: false;
};

/** Seconds in one idle cycle, and the moments each part of it ends. */
export const IDLE_CYCLE = 240;
const SEG = { docked: 40, undocking: 50, patrol1: 120, out: 140, loiter: 165, back: 185, patrol2: 228, docking: 240 } as const;

/** Where a ship rests against its home world. */
export function dockPoint(home: AmbientBody, id: string): Vec3 {
  const a = hash01(id + ":dock") * TAU;
  return add(home.pos, { x: Math.cos(a) * home.radius * 1.22, y: home.radius * 0.18, z: Math.sin(a) * home.radius * 1.22 });
}

/** The neighbour a ship may drift to on a given cycle: one of the three nearest worlds, or none if none is near enough. */
export function driftTarget(id: string, home: AmbientBody, others: AmbientBody[], cycle: number): AmbientBody | null {
  const near = others
    .filter((o) => o.id !== home.id && len(sub(o.pos, home.pos)) < (home.radius + o.radius) * 6)
    .sort((a, b) => len(sub(a.pos, home.pos)) - len(sub(b.pos, home.pos)))
    .slice(0, 3);
  if (!near.length) return null;
  // Roughly one cycle in two stays home and patrols instead.
  const pick = hash01(`${id}:${cycle}`);
  if (pick < 0.45) return null;
  return near[Math.floor(((pick - 0.45) / 0.55) * near.length) % near.length]!;
}

/** Stagger, so the ships do not all leave together. Before it, a ship is docked. */
export const idleStagger = (id: string) => 8 + 50 * hash01(id + ":stagger");

function idlePosition(id: string, t: number, home: AmbientBody, others: AmbientBody[]): { pos: Vec3; phase: IdlePhase; near: string } {
  const dock = dockPoint(home, id);
  const local = t - idleStagger(id);
  if (local <= 0) return { pos: dock, phase: "docked", near: home.id };
  const cycle = Math.floor(local / IDLE_CYCLE);
  const u = local - cycle * IDLE_CYCLE;
  const ring = home.radius * 1.75;
  const dir = hash01(id + ":dir") < 0.5 ? 1 : -1;
  const a0 = hash01(id + ":dock") * TAU;
  const patrol = (s: number): Vec3 => {
    const a = a0 + dir * (s / 150) * TAU;
    return add(home.pos, { x: Math.cos(a) * ring, y: home.radius * (0.18 + 0.12 * Math.sin(s * 0.09)), z: Math.sin(a) * ring });
  };
  const target = driftTarget(id, home, others, cycle);
  const away = (s: number): Vec3 | null => {
    if (!target) return null;
    const toHome = unit(sub(home.pos, target.pos));
    const a = Math.atan2(toHome.z, toHome.x) + dir * (s / 40) * TAU * 0.15;
    const r = target.radius * 1.6;
    return add(target.pos, { x: Math.cos(a) * r, y: target.radius * 0.25, z: Math.sin(a) * r });
  };
  // Patrol time runs on through the cycle, so the ring position is continuous.
  if (u < SEG.docked) return { pos: dock, phase: "docked", near: home.id };
  if (u < SEG.undocking) return { pos: lerp(dock, patrol(0), smooth((u - SEG.docked) / (SEG.undocking - SEG.docked))), phase: "undocking", near: home.id };
  if (u < SEG.patrol1 || !target) {
    if (u < SEG.patrol2) return { pos: patrol(u - SEG.undocking), phase: "patrol", near: home.id };
  } else if (u < SEG.out) {
    return { pos: lerp(patrol(SEG.patrol1 - SEG.undocking), away(0)!, smooth((u - SEG.patrol1) / (SEG.out - SEG.patrol1))), phase: "drifting out", near: target.id };
  } else if (u < SEG.loiter) {
    return { pos: away(u - SEG.out)!, phase: "loitering", near: target.id };
  } else if (u < SEG.back) {
    // Back to where the patrol would be when the drift ends, so it rejoins the ring without a jump.
    return { pos: lerp(away(SEG.loiter - SEG.out)!, patrol(SEG.back - SEG.undocking), smooth((u - SEG.loiter) / (SEG.back - SEG.loiter))), phase: "drifting back", near: home.id };
  } else if (u < SEG.patrol2) {
    return { pos: patrol(u - SEG.undocking), phase: "patrol", near: home.id };
  }
  return { pos: lerp(patrol(SEG.patrol2 - SEG.undocking), dock, smooth((u - SEG.patrol2) / (SEG.docking - SEG.patrol2))), phase: "docking", near: home.id };
}

/**
 * An idle ship at time `t`: docked at first, then undocking, patrolling round its home, sometimes drifting to a nearby world
 * and back, and docking again. Deterministic in `t`. Never work.
 */
export function idleShip(id: string, t: number, home: AmbientBody, others: AmbientBody[] = []): IdlePose {
  const now = idlePosition(id, t, home, others);
  const ahead = idlePosition(id, t + 0.5, home, others);
  const outward = unit(sub(now.pos, home.pos));
  const heading = unit(sub(ahead.pos, now.pos), outward);
  return { pos: now.pos, heading: now.phase === "docked" ? outward : heading, phase: now.phase, label: IDLE_WORDS[now.phase], near: now.near, working: false };
}

// ---- roaming (Sims-style idle life) ----

export type RoamPhase = "resting" | "setting off" | "travelling" | "visiting" | "heading home" | "pottering";
export type RoamPose = {
  pos: Vec3;
  heading: Vec3;
  phase: RoamPhase;
  /** The world it is at or heading for. */
  near: string;
  /** What the card says, always starting "Idle". */
  label: string;
  /** Always false. Roaming is idle life, never work. */
  working: false;
};

/** Seconds in one errand: a trip, then a short stop at the destination. */
export const ERRAND = 20;
/** Seconds of each errand spent travelling: most of it, so the AIs are usually seen on the move. */
export const TRAVEL = 13;
/** How many of the nearest worlds an AI wanders between. */
export const ROAM_REACH = 5;

/** The worlds an AI may wander to: its nearest few, however far, planned worlds excluded by the caller. */
export function roamPlaces(home: AmbientBody, others: AmbientBody[]): AmbientBody[] {
  return others
    .filter((o) => o.id !== home.id)
    .sort((a, b) => len(sub(a.pos, home.pos)) - len(sub(b.pos, home.pos)))
    .slice(0, ROAM_REACH);
}

/**
 * Where errand `k` goes: home about one time in four, otherwise the next stop on the AI's own tour of its nearby worlds (a
 * fixed shuffle per AI), so it never visits the same world twice in a row. Before errand 0 it is home. Constant time, so it
 * costs the same after hours as after seconds.
 */
export function errandTarget(id: string, k: number, home: AmbientBody, places: AmbientBody[]): AmbientBody {
  const n = places.length;
  if (k < 0 || !n) return home;
  if (hash01(`${id}:errand:${k}`) < 0.25) return home;
  const order = places.map((p, i) => ({ p, key: hash01(`${id}:tour:${p.id}`) + i * 1e-9 })).sort((a, b) => a.key - b.key);
  return order[(k + Math.floor(hash01(id + ":tour") * n)) % n]!.p;
}

/** A point circling a world at radius `r`, `s` seconds into a visit, one lap every 14 to 20 seconds. */
function circling(id: string, w: AmbientBody, s: number): Vec3 {
  const lap = 14 + 6 * hash01(id + ":lap");
  const dir = hash01(id + ":dir") < 0.5 ? 1 : -1;
  const a = hash01(`${id}:${w.id}:a`) * TAU + dir * (s / lap) * TAU;
  // Out past the world's own card, so a visitor is seen beside it rather than hidden behind the label.
  const r = w.radius * 2.4;
  return add(w.pos, { x: Math.cos(a) * r, y: w.radius * (0.2 + 0.15 * Math.sin(s * 0.7)), z: Math.sin(a) * r });
}

function roamPosition(id: string, t: number, home: AmbientBody, places: AmbientBody[]): { pos: Vec3; phase: RoamPhase; near: AmbientBody } {
  const dock = dockPoint(home, id);
  // Stagger, so the AIs do not all set off together, but every one is under way within a few seconds of opening the view.
  // Starting part-way into an errand's travel means it leaves home almost at once.
  const local = t - 0.5 - 3 * hash01(id + ":roam");
  if (local <= 0) return { pos: dock, phase: "resting", near: home };
  const k = Math.floor(local / ERRAND);
  const u = local - k * ERRAND;
  const from = errandTarget(id, k - 1, home, places);
  const to = errandTarget(id, k, home, places);
  // Where it was when the last errand ended: docked at home, or circling the world it visited.
  const start = from.id === home.id ? dock : circling(id, from, ERRAND - TRAVEL);
  const arrive = to.id === home.id ? dock : circling(id, to, 0);
  if (to.id === home.id && from.id === home.id) {
    // A spell at home: a slow potter round it, then back to rest.
    if (u < TRAVEL) return { pos: dock, phase: "resting", near: home };
    const s = u - TRAVEL;
    const span = ERRAND - TRAVEL;
    const out = Math.sin((s / span) * Math.PI);
    return { pos: lerp(dock, circling(id, home, s), out), phase: out > 0.3 ? "pottering" : "resting", near: home };
  }
  if (u < TRAVEL) {
    const k2 = smooth(u / TRAVEL);
    // A gentle arc above the straight line, so a trip reads as a journey.
    const mid = Math.sin(k2 * Math.PI) * Math.min(len(sub(arrive, start)) * 0.22, Math.max(home.radius, to.radius) * 4);
    const pos = add(lerp(start, arrive, k2), { x: 0, y: mid, z: 0 });
    const phase: RoamPhase = u < 1.2 && from.id === home.id ? "setting off" : to.id === home.id ? "heading home" : "travelling";
    return { pos, phase, near: to };
  }
  if (to.id === home.id) return { pos: dock, phase: "resting", near: home };
  return { pos: circling(id, to, u - TRAVEL), phase: "visiting", near: to };
}

/** The words a roaming AI's card may carry. Every one starts with "Idle", so none can read as work. */
export function roamLabel(phase: RoamPhase, place: string): string {
  switch (phase) {
    case "resting": return "Idle · resting at home";
    case "pottering": return "Idle · pottering round home";
    case "setting off": return `Idle · setting off for ${place}`;
    case "travelling": return `Idle · on the way to ${place}`;
    case "heading home": return "Idle · heading home";
    case "visiting": return `Idle · visiting ${place}`;
  }
}

/**
 * An AI roaming, Sims-style, at time `t`: short trips to its nearest worlds, a while circling each, now and then home to
 * rest. Deterministic in `t`, quick enough to notice within seconds, and never work.
 */
export function roamShip(id: string, t: number, home: AmbientBody, others: AmbientBody[], name: (id: string) => string = (x) => x): RoamPose {
  const places = roamPlaces(home, others);
  const now = roamPosition(id, t, home, places);
  const ahead = roamPosition(id, t + 0.25, home, places);
  const outward = unit(sub(now.pos, home.pos));
  const heading = now.phase === "resting" ? outward : unit(sub(ahead.pos, now.pos), outward);
  return { pos: now.pos, heading, phase: now.phase, near: now.near.id, label: roamLabel(now.phase, name(now.near.id)), working: false };
}

/**
 * Which ships may roam: any ship its records leave docked with no journey, running or not. Roaming is idle life, and the
 * card's status word still says whether the AI is connected. A ship on a real journey keeps its record-driven visuals.
 */
export function mayRoam(v: { status: "docked" | "in_transit"; recordId: string | null }): boolean {
  return v.status === "docked" && v.recordId === null;
}

/** Which ships may idle: docked by their records, available, and not a demonstration journey. */
export function mayIdle(v: { status: "docked" | "in_transit"; available: boolean; recordId: string | null }): boolean {
  return v.status === "docked" && v.available && v.recordId === null;
}

// ---- shuttles ----

export type ShuttleRoute = { from: string; to: string };
export type ShuttlePose = { pos: Vec3; heading: Vec3; visible: boolean; working: false };

/** Links a shuttle may use: every drawn link except planned ones (nothing exists there yet), each pair once. */
export function shuttleRoutes(links: { from: string; to: string; kind: string }[], max = 14): ShuttleRoute[] {
  const seen = new Set<string>();
  const out: ShuttleRoute[] = [];
  for (const l of links) {
    if (l.kind === "planned" || l.from === l.to) continue;
    const key = [l.from, l.to].sort().join("|");
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ from: l.from, to: l.to });
    if (out.length >= max) break;
  }
  return out;
}

/** How many shuttles share a route: one, or two on the first few routes so short lists still look lived in. */
export const shuttlesFor = (routes: ShuttleRoute[]) => routes.flatMap((r, i) => (i < 4 ? [{ ...r, n: 0 }, { ...r, n: 1 }] : [{ ...r, n: 0 }]));

/**
 * A shuttle on its route at time `t`: out along the link, a pause near the far world, back again, a pause at home. Hidden
 * at rest (t = 0) and while paused, so a still view has no shuttles at all. Speed is unhurried; nothing about it reflects work.
 */
export function shuttlePose(route: ShuttleRoute & { n: number }, a: AmbientBody, b: AmbientBody, t: number): ShuttlePose {
  const still: ShuttlePose = { pos: a.pos, heading: { x: 0, y: 0, z: 1 }, visible: false, working: false };
  if (t <= 0) return still;
  const span = sub(b.pos, a.pos);
  const dist = len(span);
  const gap = dist - (a.radius + b.radius) * 1.15;
  if (gap <= 0) return still;
  const d = unit(span);
  const start = add(a.pos, scale(d, a.radius * 1.15));
  const end = sub(b.pos, scale(d, b.radius * 1.15));
  const travel = Math.min(90, Math.max(35, gap / 9));
  const pause = 12;
  const cycle = 2 * (travel + pause);
  const local = t + hash01(`${route.from}|${route.to}|${route.n}`) * cycle;
  const u = local % cycle;
  // Out, pause, back, pause. Paused shuttles have "landed" and are not drawn.
  let k: number;
  let forward = true;
  if (u < travel) k = u / travel;
  else if (u < travel + pause) return still;
  else if (u < 2 * travel + pause) { k = 1 - (u - travel - pause) / travel; forward = false; }
  else return still;
  const e = smooth(k);
  // A slight sideways arc, so it does not ride exactly on the drawn line.
  const side = unit({ x: -d.z, y: 0, z: d.x }, { x: 1, y: 0, z: 0 });
  const lift = Math.sin(e * Math.PI) * Math.min(gap * 0.08, 40) * (route.n ? -1 : 1);
  const pos = add(lerp(start, end, e), add(scale(side, lift), { x: 0, y: lift * 0.4, z: 0 }));
  return { pos, heading: forward ? d : scale(d, -1), visible: true, working: false };
}
