import { characterIds, type CharacterId, type CharacterState } from "./manifest.ts";
import { cast } from "./cast.ts";
import { footprint, pieces, positionFor, stations, type Piece, type Point } from "./office-layout.ts";
import type { CharacterStatus, Place } from "./office-state.ts";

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
 * - Walking follows a path around the furniture on a floor grid (A*, no corner cutting), and characters avoid stepping
 *   into each other.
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
  wandering: boolean;
  /** Seconds left standing up from the desk before walking off (only for characters with standing-up frames). */
  rising?: number;
};
/**
 * `standUp`: for characters whose renderer has standing-up frames, the seconds (of simulation time) to stay at the desk
 * when they leave it, so the frames can play before the walk. Set by the renderer; unset means leave at once, as
 * before. Never more than `MAX_STAND_UP` seconds.
 */
export type World = { agents: Agent[]; blocked: Uint8Array; time: number; standUp?: Partial<Record<CharacterId, number>> };
export const MAX_STAND_UP = 30;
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
  return blocked;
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

/** Seconds between strolls for a character: quicker characters get restless sooner. */
function restlessness(id: CharacterId, rng: Random): number {
  return (45 + rng() * 75) * cast[id].pace;
}

function arrivalActivity(status: CharacterStatus): Activity {
  if (status.presence === "not_connected") return "absent";
  if (status.presence === "disconnected") return "sleeping";
  if (status.place === "rest") return "sitting";
  if (status.place === "collab") return "talking";
  if (status.place === "approvals") return "waiting";
  return status.presence === "live" && status.taskId ? "working" : "idle";
}

export function createWorld(statuses: CharacterStatus[], rng: Random): World {
  const blocked = furnitureGrid();
  const agents = characterIds.map((id): Agent => {
    const status = statuses.find((s) => s.id === id);
    const point = status ? positionFor(status, statuses) : stations[cast[id].station]!;
    return {
      id, x: point.x, y: point.y, path: [], home: { point, place: status?.place ?? "station" }, goal: point,
      activity: status ? arrivalActivity(status) : "absent", facing: point.x < 50 ? "right" : "left",
      blocked: 0, restless: restlessness(id, rng), linger: 0, wandering: false,
    };
  });
  return { agents, blocked, time: 0 };
}

const samePoint = (a: Point, b: Point) => Math.abs(a.x - b.x) < 0.01 && Math.abs(a.y - b.y) < 0.01;

function routeTo(world: World, agent: Agent, goal: Point, avoidOthers: boolean): boolean {
  const avoid = avoidOthers ? new Set(world.agents.filter((a) => a !== agent).map((a) => idx(cellOf(a)))) : undefined;
  const path = findPath(world.blocked, cellOf(agent), cellOf(goal), avoid);
  if (!path) return false;
  agent.path = path;
  agent.goal = goal;
  return true;
}

/**
 * Advances the office by `dt` seconds. `statuses` are the current real statuses; a changed status sends a character
 * back to where it now belongs, even mid-stroll.
 */
export function step(world: World, statuses: CharacterStatus[], dt: number, rng: Random): World {
  world.time += dt;
  for (const agent of world.agents) {
    const status = statuses.find((s) => s.id === agent.id);
    if (!status) continue;
    const point = positionFor(status, statuses);
    const homeChanged = !samePoint(point, agent.home.point) || status.place !== agent.home.place;
    agent.home = { point, place: status.place };

    if (status.presence === "not_connected") {
      // Not connected: no motion at all; shown dimmed at its station.
      Object.assign(agent, { x: point.x, y: point.y, path: [], goal: point, activity: "absent" as Activity, wandering: false, linger: 0 });
      continue;
    }
    // A disconnection never waits for standing up.
    if (status.presence === "disconnected") agent.rising = 0;
    if (homeChanged || (agent.wandering && (status.presence !== "available" || status.place !== "station"))) {
      // Leaving the desk: stand up first, for as long as the renderer's frames take (bounded), unless disconnected.
      const standUp = Math.min(world.standUp?.[agent.id] ?? 0, MAX_STAND_UP);
      // Any further change while standing up (the task resumes, a new place) cancels the wait.
      agent.rising = agent.activity === "working" && standUp > 0 && status.presence !== "disconnected" ? standUp : 0;
      agent.wandering = false;
      agent.linger = 0;
      if (!routeTo(world, agent, point, false)) Object.assign(agent, { x: point.x, y: point.y, path: [] });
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
    if (agent.wandering) {
      agent.activity = "lingering";
      agent.linger -= dt;
      if (agent.linger <= 0) {
        agent.wandering = false;
        if (!routeTo(world, agent, agent.home.point, false)) Object.assign(agent, { x: agent.home.point.x, y: agent.home.point.y });
      }
      continue;
    }
    agent.activity = arrivalActivity(status);
    agent.facing = agent.x < 50 ? "right" : "left";
    if (agent.activity === "idle" && status.place === "station") {
      agent.restless -= dt;
      if (agent.restless <= 0) {
        agent.restless = restlessness(agent.id, rng);
        const spot = wanderSpots[Math.floor(rng() * wanderSpots.length)]!;
        if (routeTo(world, agent, spot, false)) { agent.wandering = true; agent.linger = 6 + rng() * 9; }
      }
    }
  }
  return world;
}

/**
 * Sends a character that is available at its own station straight back to its desk, ending any stroll, and keeps it
 * there for at least `hold` seconds once it arrives. For renderers reacting to a real record that gives the character a
 * reason to be at its desk (a new monitoring reading for Sys). Returns false, and changes nothing, for anyone whose
 * real status puts it elsewhere, asleep or not connected.
 */
export function callHome(world: World, id: CharacterId, hold: number): boolean {
  const agent = world.agents.find((a) => a.id === id);
  if (!agent || agent.home.place !== "station" || agent.activity === "absent" || agent.activity === "sleeping") return false;
  agent.wandering = false;
  agent.linger = 0;
  agent.restless = Math.max(agent.restless, hold);
  if (samePoint({ x: agent.x, y: agent.y }, agent.home.point)) Object.assign(agent, { path: [], goal: agent.home.point });
  else if (!routeTo(world, agent, agent.home.point, false)) Object.assign(agent, { x: agent.home.point.x, y: agent.home.point.y, path: [], goal: agent.home.point });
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

function moveAlong(world: World, agent: Agent, dt: number) {
  const next = agent.path[0]!;
  const nextIdx = idx(next);
  const mine = idx(cellOf(agent));
  // Someone standing in the next cell (and not this character's own cell): wait, then look for a way round.
  const occupied = nextIdx !== mine && world.agents.some((o) => o !== agent && idx(cellOf(o)) === nextIdx);
  if (occupied && agent.path.length > 1) {
    agent.blocked += dt;
    agent.activity = "walking";
    if (agent.blocked > 1.2) { agent.blocked = 0; routeTo(world, agent, agent.goal, true); }
    return;
  }
  agent.blocked = 0;
  agent.activity = "walking";
  if (approach(agent, centreOf(next), cast[agent.id].walkSpeed, dt)) agent.path.shift();
}

/** What the renderer should draw for a character: its animation state and its depth (larger is in front). */
export function visualFor(agent: Agent, status: CharacterStatus | undefined): { state: CharacterState; depth: number; dimmed: boolean } {
  const z = agent.path.length === 0 && samePoint({ x: agent.x, y: agent.y }, agent.home.point) ? agent.home.point.z : undefined;
  const depth = z ?? agent.y;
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
