import { characterIds, type CharacterId, type CharacterState } from "./manifest.ts";
import { cast } from "./cast.ts";
import { drinksSpot, footprint, pieces, positionFor, props, seats, stations, type Piece, type Point } from "./office-layout.ts";
import type { CharacterStatus, Place } from "./office-state.ts";
import { lingerFor, patrolRound, personalities, pickIdle, type IdleKind, type IdlePlan } from "./office-idle.ts";

/**
 * The living office: where each character is, where it is walking, and what it is doing, advanced in small time steps.
 *
 * Pure and deterministic (no browser, no clock, no Math.random): the page passes the time step, the real statuses from
 * `officeState` and a seeded random source, so every behaviour can be tested.
 *
 * Rules that keep it honest:
 * - Only real statuses decide where a character belongs and whether it is working. "working" is only ever shown when the
 *   status says a real task is live; idle wandering is never drawn as work.
 * - Characters that are not connected stay put and dimmed; disconnected ones sleep at their desk and do not wander.
 * - Walking follows a path around the furniture and props on a floor grid (A*, no corner cutting). Two characters never
 *   stand in the same cell: a walker reserves the next cell before stepping into it, and waits, goes round or gives way.
 * - Idle life (visiting an idle colleague, the sofa, a drink, wandering, a patrol round, pottering by its own desk,
 *   dozing at the desk) is SIMULATED (office-idle.ts), only for a character available at its own desk with nothing
 *   recorded, and labelled idle. Any real state wins at once and sends it to where the record puts it.
 */

/** Floor grid over the room. The wall takes the top 30% of the room, so the floor runs from y = 30 to y = 100. */
export const GRID = { cols: 40, rows: 28, top: 30 } as const;
const CELL_W = 100 / GRID.cols;
const CELL_H = (100 - GRID.top) / GRID.rows;
/** Room percentages per floor tile, matching `plan.tiles` (16 × 10 tiles). */
const TILE_X = 100 / 16;
const TILE_Y = 100 / 10;

export type Cell = { c: number; r: number };
export type Activity = "absent" | "sleeping" | "idle" | "walking" | "working" | "sitting" | "talking" | "waiting" | "lingering";
export type Agent = {
  id: CharacterId;
  x: number;
  y: number;
  /** Cells still to walk through, nearest first. */
  path: Cell[];
  /** Where the character's real status puts it. */
  home: { point: Point; place: Place };
  /** Where it is going now (home, or a wander spot). */
  goal: Point;
  activity: Activity;
  facing: "left" | "right";
  /** Seconds spent unable to move into the next cell. */
  blocked: number;
  /** Seconds until an idle character next wanders; counts down only while idle. */
  restless: number;
  /** Seconds left lingering at a wander spot. */
  linger: number;
  /** On a simulated idle trip (`idle` holds the plan). */
  wandering: boolean;
  /** Seconds left standing up from the desk before walking off (only for characters with standing-up frames). */
  rising?: number;
  /** SIMULATED idle life in progress (a trip, or dozing at the desk); null when none. */
  idle: IdlePlan | null;
  /** The cell (index) reserved to step into next, or -1. */
  claim: number;
  /** Seconds its real status has said "available at its desk, nothing recorded", without a break. */
  idleFor: number;
  /** What it faces once settled: a colleague it visits or works with, the drinks cooler; null for the usual. */
  face: Point | null;
  /** A reaction to a real finished or failed run, played once at its desk; `left` is seconds remaining. */
  react: { state: "celebrate" | "frustrated"; key: string; left: number } | null;
  /** The last real one-shot key seen, so each plays once. */
  seenShot: string | null;
};
/**
 * `standUp`: for characters whose renderer has standing-up frames, the seconds (of simulation time) to stay at the desk
 * when they leave it, so the frames can play before the walk. Set by the renderer; unset means leave at once, as
 * before. Never more than `MAX_STAND_UP` seconds. `idleLife: false` turns simulated idle life off (reduced motion).
 */
export type World = { agents: Agent[]; blocked: Uint8Array; time: number; standUp?: Partial<Record<CharacterId, number>>; idleLife?: boolean };
export const MAX_STAND_UP = 30;
/** Seconds a reaction to a real finished or failed run lasts at the desk. */
export const REACT_SECONDS = 2.4;
export type Random = () => number;

/** A small seeded random source (mulberry32), for tests and for a stable look between reloads. */
export function seeded(seed: number): Random {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export const cellOf = (p: { x: number; y: number }): Cell => ({
  c: Math.min(GRID.cols - 1, Math.max(0, Math.floor(p.x / CELL_W))),
  r: Math.min(GRID.rows - 1, Math.max(0, Math.floor((p.y - GRID.top) / CELL_H))),
});
export const centreOf = (cell: Cell): Point => ({ x: (cell.c + 0.5) * CELL_W, y: GRID.top + (cell.r + 0.5) * CELL_H });
const idx = (cell: Cell) => cell.r * GRID.cols + cell.c;

/**
 * Floor cells covered by furniture. A piece is drawn upwards from its front floor point; only the lower part of the
 * drawing stands on the floor, so that band (about a third of its height, at least one row) blocks walking.
 */
export function furnitureGrid(): Uint8Array {
  const blocked = new Uint8Array(GRID.cols * GRID.rows);
  for (const piece of pieces) {
    const { from, to } = pieceCells(piece);
    for (let r = from.r; r <= to.r; r++) for (let c = from.c; c <= to.c; c++) blocked[idx({ c, r })] = 1;
  }
  for (const prop of props) {
    const { from, to } = propCells(prop.at, prop.half);
    for (let r = from.r; r <= to.r; r++) for (let c = from.c; c <= to.c; c++) blocked[idx({ c, r })] = 1;
  }
  return blocked;
}
/** The floor cells a prop (a plant, the drinks cooler) stands on. */
export function propCells(at: Point, half: { x: number; y: number }): { from: Cell; to: Cell } {
  return { from: cellOf({ x: at.x - half.x, y: at.y - half.y }), to: cellOf({ x: at.x + half.x - 0.01, y: at.y + half.y - 0.01 }) };
}

/** The block of floor cells a piece stands on (first and last cell, inclusive). Renderers draw the piece on exactly these. */
export function pieceCells(piece: Piece): { from: Cell; to: Cell } {
  const f = footprint(piece);
  const depth = Math.max(CELL_H, (f.bottom - f.top) * 0.33);
  return {
    from: cellOf({ x: f.left + 0.5, y: Math.max(GRID.top, f.bottom - depth) }),
    to: cellOf({ x: f.right - 0.5, y: Math.min(99.9, f.bottom - 0.01) }),
  };
}

/**
 * A* over the floor grid with eight directions and no cutting across a blocked corner. The start and goal cells are
 * always allowed (a seat on the sofa sits inside the sofa's footprint). `avoid` adds temporarily blocked cells, such as
 * where other characters stand. Returns the cells after the start, or null when there is no way through.
 */
export function findPath(blocked: Uint8Array, from: Cell, to: Cell, avoid?: Set<number>): Cell[] | null {
  const start = idx(from), goal = idx(to);
  if (start === goal) return [];
  const open = (i: number) => i === goal || i === start || (!blocked[i] && !avoid?.has(i));
  const g = new Float64Array(GRID.cols * GRID.rows).fill(Infinity);
  const came = new Int32Array(GRID.cols * GRID.rows).fill(-1);
  const closed = new Uint8Array(GRID.cols * GRID.rows);
  const h = (i: number) => {
    const dc = Math.abs((i % GRID.cols) - to.c), dr = Math.abs(Math.floor(i / GRID.cols) - to.r);
    return Math.max(dc, dr) + (Math.SQRT2 - 1) * Math.min(dc, dr);
  };
  const heap: [number, number][] = [];
  const push = (f: number, i: number) => {
    heap.push([f, i]);
    let k = heap.length - 1;
    while (k > 0) { const p = (k - 1) >> 1; if (heap[p]![0] <= heap[k]![0]) break; [heap[p], heap[k]] = [heap[k]!, heap[p]!]; k = p; }
  };
  const pop = (): number => {
    const top = heap[0]!; const last = heap.pop()!;
    if (heap.length) {
      heap[0] = last;
      let k = 0;
      for (;;) {
        const l = 2 * k + 1, r = l + 1; let m = k;
        if (l < heap.length && heap[l]![0] < heap[m]![0]) m = l;
        if (r < heap.length && heap[r]![0] < heap[m]![0]) m = r;
        if (m === k) break;
        [heap[m], heap[k]] = [heap[k]!, heap[m]!]; k = m;
      }
    }
    return top[1];
  };
  g[start] = 0;
  push(h(start), start);
  while (heap.length) {
    const cur = pop();
    if (cur === goal) break;
    if (closed[cur]) continue;
    closed[cur] = 1;
    const cc = cur % GRID.cols, cr = Math.floor(cur / GRID.cols);
    for (let dr = -1; dr <= 1; dr++) for (let dc = -1; dc <= 1; dc++) {
      if (!dc && !dr) continue;
      const nc = cc + dc, nr = cr + dr;
      if (nc < 0 || nr < 0 || nc >= GRID.cols || nr >= GRID.rows) continue;
      const n = nr * GRID.cols + nc;
      if (!open(n) || closed[n]) continue;
      if (dc && dr && (!open(cr * GRID.cols + nc) || !open(nr * GRID.cols + cc))) continue; // no corner cutting
      const cost = g[cur]! + (dc && dr ? Math.SQRT2 : 1);
      if (cost < g[n]!) { g[n] = cost; came[n] = cur; push(cost + h(n), n); }
    }
  }
  if (came[goal] === -1) return null;
  const out: Cell[] = [];
  for (let i = goal; i !== start; i = came[i]!) out.push({ c: i % GRID.cols, r: Math.floor(i / GRID.cols) });
  return out.reverse();
}

/** Places an idle character may stroll to: the window, the lounge rug, the table's near end, the noticeboard. */
export const wanderSpots: Point[] = [
  { x: 20, y: 60 }, { x: 50, y: 60 }, { x: 80, y: 60 }, { x: 45, y: 82 }, { x: 58, y: 84 }, { x: 25, y: 84 }, { x: 70, y: 66 },
];

/** Seconds between idle trips for a character: quicker and more restless characters set off sooner. */
function restlessness(id: CharacterId, rng: Random): number {
  return (45 + rng() * 75) * cast[id].pace * personalities[id].restless;
}
const spread = ([lo, hi]: [number, number], rng: Random) => lo + rng() * (hi - lo);

function arrivalActivity(status: CharacterStatus): Activity {
  if (status.presence === "not_connected") return "absent";
  if (status.presence === "disconnected") return "sleeping";
  if (status.place === "rest") return "sitting";
  if (status.place === "collab") return "talking";
  if (status.place === "approvals") return "waiting";
  return status.presence === "live" && status.taskId ? "working" : "idle";
}

/** A free cell beside `cell` (rings 1 to 3, same row first), not blocked and not in `taken`; null if none. */
function besideCell(blocked: Uint8Array, cell: Cell, taken: Set<number>, from = 1, to = 3): Cell | null {
  for (let ring = from; ring <= to; ring++) {
    const ring_: Cell[] = [];
    for (let dr = -ring; dr <= ring; dr++) for (let dc = -ring; dc <= ring; dc++) {
      if (Math.max(Math.abs(dr), Math.abs(dc)) !== ring) continue;
      const c = { c: cell.c + dc, r: cell.r + dr };
      if (c.c < 0 || c.r < 0 || c.c >= GRID.cols || c.r >= GRID.rows) continue;
      if (blocked[idx(c)] || taken.has(idx(c))) continue;
      ring_.push(c);
    }
    ring_.sort((a, b) => Math.abs(a.r - cell.r) - Math.abs(b.r - cell.r) || Math.abs(a.c - cell.c) - Math.abs(b.c - cell.c) || a.c - b.c || a.r - b.r);
    if (ring_[0]) return ring_[0];
  }
  return null;
}

/** Room percentage per isometric floor tile (across, down): the isometric office's own scale (`office-iso.ts`). */
export const ROOM_PER_TILE = { x: 100 / 16, y: 10 } as const;

/**
 * A cell from which to stand and face someone at `cell` (a review partner, a colleague visited) without either hiding
 * the other on screen. A neighbouring cell is too close: a character is nearly a tile wide in the isometric office, and
 * one cell straight towards the viewer puts the visitor squarely in front. So this prefers a cell two or three cells
 * away that sits to one side on screen in the isometric view (most screen-horizontal distance, least depth), which is
 * also to one side in the flat office, and falls back to any free cell beside it.
 */
function faceToFaceCell(blocked: Uint8Array, cell: Cell, taken: Set<number>): Cell | null {
  const u = 100 / GRID.cols / ROOM_PER_TILE.x, v = (100 - GRID.top) / GRID.rows / ROOM_PER_TILE.y; // tiles per cell
  let best: { c: Cell; cost: number } | null = null;
  for (let dr = -3; dr <= 3; dr++) for (let dc = -3; dc <= 3; dc++) {
    const ring = Math.max(Math.abs(dr), Math.abs(dc));
    if (ring < 2) continue;
    const c = { c: cell.c + dc, r: cell.r + dr };
    if (c.c < 0 || c.r < 0 || c.c >= GRID.cols || c.r >= GRID.rows || blocked[idx(c)] || taken.has(idx(c))) continue;
    const side = Math.abs(dc * u - dr * v) / 2, depth = Math.abs(dc * u + dr * v) / 4; // isometric screen tiles
    if (side < 0.55) continue;
    const cost = depth * 4 + Math.abs(side - 0.75) + ring * 0.05;
    if (!best || cost < best.cost) best = { c, cost };
  }
  return best?.c ?? besideCell(blocked, cell, taken);
}

/**
 * Where a status puts a character, and what it then faces. Real collaboration only: when two live statuses name each
 * other as partners at the table, the reviewer walks to stand to one side of the author (`faceToFaceCell`), and each
 * faces the other. Everything else is `positionFor`.
 */
export function homeFor(blocked: Uint8Array, status: CharacterStatus, statuses: CharacterStatus[]): { point: Point; face: Point | null } {
  const base = positionFor(status, statuses);
  const partner = status.place === "collab" && status.partner ? statuses.find((s) => s.id === status.partner) : undefined;
  if (!partner || partner.place !== "collab" || partner.partner !== status.id || status.presence !== "live" || partner.presence !== "live") return { point: base, face: null };
  const reviewer = status.state === "review" ? status : partner.state === "review" ? partner : null;
  if (!reviewer) return { point: base, face: null };
  const author = reviewer === status ? partner : status;
  const authorAt = positionFor(author, statuses);
  const taken = new Set(statuses.filter((s) => s.id !== reviewer.id).map((s) => idx(cellOf(positionFor(s, statuses)))));
  const beside = faceToFaceCell(blocked, cellOf(authorAt), taken);
  const reviewerAt = beside ? centreOf(beside) : positionFor(reviewer, statuses);
  return reviewer === status ? { point: reviewerAt, face: authorAt } : { point: authorAt, face: reviewerAt };
}

export function createWorld(statuses: CharacterStatus[], rng: Random, o: { idleLife?: boolean } = {}): World {
  const blocked = furnitureGrid();
  const agents = characterIds.map((id): Agent => {
    const status = statuses.find((s) => s.id === id);
    const home = status ? homeFor(blocked, status, statuses) : { point: stations[cast[id].station]!, face: null };
    const point = home.point;
    return {
      id, x: point.x, y: point.y, path: [], home: { point, place: status?.place ?? "station" }, goal: point,
      activity: status ? arrivalActivity(status) : "absent", facing: point.x < 50 ? "right" : "left",
      blocked: 0, restless: restlessness(id, rng), linger: 0, wandering: false,
      idle: null, claim: -1, idleFor: 0, face: home.face, react: null,
      // A one-shot already on record when the office opens is not replayed.
      seenShot: status?.oneShot?.key ?? null,
    };
  });
  return { agents, blocked, time: 0, idleLife: o.idleLife ?? true };
}

const samePoint = (a: Point, b: Point) => Math.abs(a.x - b.x) < 0.01 && Math.abs(a.y - b.y) < 0.01;
const atHome = (a: Agent) => a.path.length === 0 && samePoint(a, a.home.point);

/** Cells other characters stand in or have reserved. */
function othersCells(world: World, agent: Agent): Set<number> {
  const out = new Set<number>();
  for (const o of world.agents) {
    if (o === agent) continue;
    out.add(idx(cellOf(o)));
    if (o.claim >= 0) out.add(o.claim);
  }
  return out;
}

function routeTo(world: World, agent: Agent, goal: Point, avoidOthers = false): boolean {
  const path = findPath(world.blocked, cellOf(agent), cellOf(goal), avoidOthers ? othersCells(world, agent) : undefined);
  if (!path) return false;
  agent.path = path;
  agent.goal = goal;
  agent.claim = -1;
  return true;
}
/** Sends a character to its home point (or places it there if no way exists). */
function goHome(world: World, agent: Agent) {
  if (!routeTo(world, agent, agent.home.point)) Object.assign(agent, { x: agent.home.point.x, y: agent.home.point.y, path: [], goal: agent.home.point, claim: -1 });
}
/** Ends any simulated idle life (it then walks home if away). */
function endIdle(agent: Agent) {
  agent.idle = null;
  agent.wandering = false;
  agent.linger = 0;
}

/**
 * SIMULATED idle life: plans one trip (or a doze) for a character idle at its own desk, by its personality, among what
 * is possible right now: only idle colleagues settled at their own desks are visited, a sofa seat or spot only when
 * nobody stands or is headed there.
 */
function planIdle(world: World, agent: Agent, statuses: CharacterStatus[], rng: Random): boolean {
  const p = personalities[agent.id];
  if (agent.idleFor >= p.dozeAfter) {
    agent.idle = { kind: "doze", linger: spread(lingerFor.doze, rng), spot: agent.home.point };
    return true;
  }
  const taken = othersCells(world, agent);
  for (const o of world.agents) {
    if (o === agent) continue;
    taken.add(idx(cellOf(o.home.point)));
    if (o.idle) taken.add(idx(cellOf(o.idle.spot)));
  }
  const free = (pt: Point) => !taken.has(idx(cellOf(pt)));
  const pick = <T>(xs: T[]): T | undefined => xs[Math.floor(rng() * xs.length)];
  const plans: Partial<Record<IdleKind, () => IdlePlan | null>> = {
    wander: () => { const spot = pick(wanderSpots.filter(free)); return spot ? { kind: "wander", linger: spread(lingerFor.wander, rng), spot } : null; },
    visit: () => {
      const idleHere = world.agents.filter((o) => {
        if (o === agent || o.idle || o.activity !== "idle" || !atHome(o)) return false;
        const st = statuses.find((s) => s.id === o.id);
        return !!st && st.presence === "available" && st.place === "station";
      });
      const who = pick(idleHere);
      if (!who) return null;
      const cell = faceToFaceCell(world.blocked, cellOf(who), taken);
      return cell ? { kind: "visit", linger: spread(lingerFor.visit, rng), spot: centreOf(cell), face: { x: who.x, y: who.y }, visiting: who.id } : null;
    },
    sofa: () => { const seat = pick(seats.rest.filter((s) => s.z !== undefined && free(s))); return seat ? { kind: "sofa", linger: spread(lingerFor.sofa, rng), spot: seat } : null; },
    drink: () => (free(drinksSpot) ? { kind: "drink", linger: spread(lingerFor.drink, rng), spot: drinksSpot, face: props.find((x) => x.id === "drinks")!.at } : null),
    patrol: () => {
      const stops = patrolRound.filter(free);
      return stops[0] ? { kind: "patrol", linger: spread(lingerFor.patrol, rng), spot: stops[0], rest: stops.slice(1) } : null;
    },
    potter: () => {
      const desk = stations[cast[agent.id].station]!;
      const cell = besideCell(world.blocked, cellOf(agent.home.point), new Set([...taken, idx(cellOf(agent.home.point))]), 2, 4);
      return cell ? { kind: "potter", linger: spread(lingerFor.potter, rng), spot: centreOf(cell), face: desk } : null;
    },
  };
  const built = Object.fromEntries(Object.entries(plans).map(([k, f]) => [k, f!()])) as Record<IdleKind, IdlePlan | null>;
  const kind = pickIdle(agent.id, new Set((Object.keys(built) as IdleKind[]).filter((k) => built[k])), rng);
  if (!kind) return false;
  const plan = built[kind]!;
  if (!routeTo(world, agent, plan.spot)) return false;
  agent.idle = plan;
  agent.wandering = true;
  agent.linger = plan.linger;
  return true;
}

/**
 * Advances the office by `dt` seconds. `statuses` are the current real statuses; a changed status sends a character
 * back to where it now belongs, even mid-trip. Real states always win over simulated idle life.
 */
export function step(world: World, statuses: CharacterStatus[], dt: number, rng: Random): World {
  world.time += dt;
  const life = world.idleLife !== false;
  for (const agent of world.agents) {
    const status = statuses.find((s) => s.id === agent.id);
    if (!status) continue;
    const home = homeFor(world.blocked, status, statuses);
    const point = home.point;
    const homeChanged = !samePoint(point, agent.home.point) || status.place !== agent.home.place;
    agent.home = { point, place: status.place };

    if (status.presence === "not_connected") {
      // Not connected: no motion at all; shown dimmed at its station.
      Object.assign(agent, { x: point.x, y: point.y, path: [], goal: point, activity: "absent" as Activity, wandering: false, linger: 0, idle: null, claim: -1, face: null, react: null, idleFor: 0 });
      continue;
    }
    const plainIdle = status.presence === "available" && status.place === "station";
    agent.idleFor = plainIdle ? agent.idleFor + dt : 0;
    // A real finished or failed run: any idle life ends and the character goes to its desk, to react there once.
    let callBack = false;
    const shot = status.oneShot;
    if (shot && shot.key !== agent.seenShot) {
      agent.seenShot = shot.key;
      if (life && status.place === "station") {
        agent.react = { state: shot.state === "celebrate" ? "celebrate" : "frustrated", key: shot.key, left: REACT_SECONDS };
        callBack = !!agent.idle;
      }
    }
    // A disconnection never waits for standing up.
    if (status.presence === "disconnected") agent.rising = 0;
    if (homeChanged || callBack || (agent.idle && (!plainIdle || !life))) {
      // Leaving the desk: stand up first, for as long as the renderer's frames take (bounded), unless disconnected.
      const standUp = Math.min(world.standUp?.[agent.id] ?? 0, MAX_STAND_UP);
      // Any further change while standing up (the task resumes, a new place) cancels the wait.
      agent.rising = agent.activity === "working" && standUp > 0 && status.presence !== "disconnected" ? standUp : 0;
      endIdle(agent);
      goHome(world, agent);
    }
    if ((agent.rising ?? 0) > 0) {
      // Standing up at the desk: not moving yet; drawn as standing up, then walking.
      agent.rising = Math.max(0, agent.rising! - dt);
      agent.activity = "walking";
      continue;
    }

    if (agent.path.length) {
      moveAlong(world, agent, dt);
      continue;
    }

    // Arrived somewhere.
    if (!samePoint({ x: agent.x, y: agent.y }, agent.goal)) {
      // Walk the last stretch from the cell centre onto the exact point.
      const done = approach(agent, agent.goal, cast[agent.id].walkSpeed, dt);
      agent.activity = "walking";
      if (!done) continue;
    }
    const plan = agent.idle;
    if (plan && plan.kind !== "doze") {
      // SIMULATED: at an idle spot. A visit ends early if the colleague is no longer idle at its desk.
      if (plan.kind === "visit") {
        const o = world.agents.find((a) => a.id === plan.visiting);
        if (!o || o.idle || o.activity !== "idle" || !atHome(o)) plan.linger = Math.min(plan.linger, 0);
      }
      agent.activity = "lingering";
      agent.face = plan.face ?? null;
      if (agent.face && Math.abs(agent.face.x - agent.x) > 0.05) agent.facing = agent.face.x > agent.x ? "right" : "left";
      plan.linger -= dt;
      agent.linger = plan.linger;
      if (plan.linger <= 0) {
        const next = plan.rest?.shift();
        if (next && routeTo(world, agent, next)) { plan.spot = next; plan.linger = spread(lingerFor.patrol, rng); }
        else { endIdle(agent); agent.face = null; goHome(world, agent); }
      }
      continue;
    }
    agent.face = home.face;
    if (plan?.kind === "doze") {
      // SIMULATED: resting at the desk after a long idle spell, until it wakes (or anything real happens, above).
      agent.activity = "lingering";
      plan.linger -= dt;
      if (plan.linger <= 0) { endIdle(agent); agent.idleFor = 0; agent.restless = restlessness(agent.id, rng); }
      continue;
    }
    agent.activity = arrivalActivity(status);
    agent.facing = home.face ? (home.face.x >= agent.x ? "right" : "left") : agent.x < 50 ? "right" : "left";
    if (agent.react) {
      if (agent.activity === "idle" && status.place === "station") {
        agent.react.left -= dt;
        if (agent.react.left <= 0) agent.react = null;
        continue;
      }
      agent.react = null;
    }
    if (life && agent.activity === "idle" && status.place === "station") {
      agent.restless -= dt;
      if (agent.restless <= 0) {
        agent.restless = restlessness(agent.id, rng);
        planIdle(world, agent, statuses, rng);
      }
    }
  }
  return world;
}

/**
 * Sends a character that is available at its own station straight back to its desk, ending any idle life, and keeps
 * it there for at least `hold` seconds once it arrives. For renderers reacting to a real record that gives the
 * character a reason to be at its desk (a new monitoring reading for Sys). Returns false, and changes nothing, for
 * anyone whose real status puts it elsewhere, asleep or not connected.
 */
export function callHome(world: World, id: CharacterId, hold: number): boolean {
  const agent = world.agents.find((a) => a.id === id);
  if (!agent || agent.home.place !== "station" || agent.activity === "absent" || agent.activity === "sleeping") return false;
  endIdle(agent);
  agent.idleFor = 0;
  agent.restless = Math.max(agent.restless, hold);
  if (samePoint({ x: agent.x, y: agent.y }, agent.home.point)) Object.assign(agent, { path: [], goal: agent.home.point });
  else goHome(world, agent);
  return true;
}

/** Moves towards a point at `speed` tiles per second; true when it got there this step. */
function approach(agent: Agent, to: Point, speed: number, dt: number): boolean {
  const dx = (to.x - agent.x) / TILE_X, dy = (to.y - agent.y) / TILE_Y;
  const dist = Math.hypot(dx, dy);
  const travel = speed * dt;
  if (Math.abs(to.x - agent.x) > 0.05) agent.facing = to.x > agent.x ? "right" : "left";
  if (dist <= travel || dist < 1e-6) { agent.x = to.x; agent.y = to.y; return true; }
  agent.x += (dx / dist) * travel * TILE_X;
  agent.y += (dy / dist) * travel * TILE_Y;
  return false;
}

/** Another character standing in, or reserved into, a cell. */
function holderOf(world: World, agent: Agent, cell: number): Agent | undefined {
  return world.agents.find((o) => o !== agent && (idx(cellOf(o)) === cell || o.claim === cell));
}

/**
 * One step along the path. The next cell is reserved before stepping into it; if another character stands in it or
 * has reserved it (or, for a diagonal step, one of the two cells beside the corner), this one waits. After a moment it
 * looks for a way round; after longer, simulated idle life gives way to anything real (an idle character in the way
 * walks home, or an idle walker gives up its trip).
 */
function moveAlong(world: World, agent: Agent, dt: number) {
  const next = agent.path[0]!;
  const ni = idx(next);
  const here = cellOf(agent);
  agent.activity = "walking";
  if (ni !== idx(here) && agent.claim !== ni) {
    const corners = next.c !== here.c && next.r !== here.r ? [idx({ c: next.c, r: here.r }), idx({ c: here.c, r: next.r })] : [];
    const holder = holderOf(world, agent, ni) ?? corners.map((c) => holderOf(world, agent, c)).find((x) => !!x);
    if (holder) {
      agent.blocked += dt;
      if (agent.blocked > 1.2 && agent.blocked - dt <= 1.2) routeTo(world, agent, agent.goal, true);
      else if (agent.blocked > 4) {
        agent.blocked = 0;
        if (holder.idle && !agent.idle) { endIdle(holder); holder.face = null; goHome(world, holder); }
        else if (agent.idle) { endIdle(agent); agent.face = null; goHome(world, agent); }
        else routeTo(world, agent, agent.goal, true);
      }
      return;
    }
    agent.claim = ni;
  }
  agent.blocked = 0;
  if (approach(agent, centreOf(next), cast[agent.id].walkSpeed, dt)) { agent.path.shift(); agent.claim = -1; }
}

/** What the renderer should draw for a character: its animation state and its depth (larger is in front). */
export function visualFor(agent: Agent, status: CharacterStatus | undefined): { state: CharacterState; depth: number; dimmed: boolean } {
  const z = agent.path.length === 0 && samePoint({ x: agent.x, y: agent.y }, agent.home.point) ? agent.home.point.z : undefined;
  const depth = z ?? agent.y;
  if (agent.react && agent.activity === "idle") return { state: agent.react.state, depth, dimmed: false };
  if (agent.idle?.kind === "doze" && agent.activity === "lingering") return { state: "sleep", depth, dimmed: false };
  switch (agent.activity) {
    case "walking": return { state: "walk", depth, dimmed: false };
    case "absent": return { state: "idle", depth, dimmed: true };
    case "sleeping": return { state: "sleep", depth, dimmed: false };
    case "waiting": return { state: "wait", depth, dimmed: false };
    // Working and talking show the real status's own state (typing, reading, reviewing and so on).
    case "working": case "talking": return { state: status?.state ?? "idle", depth, dimmed: false };
    default: return { state: "idle", depth, dimmed: false };
  }
}
