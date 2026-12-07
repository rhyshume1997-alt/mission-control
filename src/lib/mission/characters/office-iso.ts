import { GRID, ROOM_PER_TILE, cellOf, centreOf, pieceCells, propCells, type Cell } from "./office-sim.ts";
import { pieces, type Piece, type PieceId, type Prop } from "./office-layout.ts";

/**
 * Isometric (2.5D) projection of the office floor, for the isometric renderer prototype.
 *
 * This is a projection layer only. The simulation (`office-sim.ts`) still works in room percentages on its own floor
 * grid, finds its own paths and decides everything; nothing here changes where anyone goes. The renderer turns the
 * simulation's points into screen positions with `toScreen`, and draws furniture on exactly the cells the simulation
 * treats as blocked (`pieceBox`), so what is drawn and what is walkable cannot drift apart.
 *
 * Floor units are tiles, matching `plan.tiles` (16 across, 10 down including the wall): `u` runs along the back wall
 * (0 to 16) and `v` from the back wall towards the viewer (0 to 7, the floor below the wall). Both grow towards the
 * viewer, so a larger `u + v` is nearer. Screen projection is the usual 2:1 isometric: one tile is `tile` pixels wide
 * and `tile / 2` high, and one tile of height lifts a point by `lift` pixels.
 *
 * Pure: no browser code, so it is unit tested directly.
 */
export const FLOOR = { across: 100 / ROOM_PER_TILE.x, deep: (100 - GRID.top) / ROOM_PER_TILE.y } as const;
/** Room percentage per tile, down the room (the floor is 70% of the room's height and 7 tiles deep). */
const ROOM_Y_PER_TILE = ROOM_PER_TILE.y;

export type FloorPoint = { u: number; v: number };
export type ScreenPoint = { x: number; y: number };

export const roomToFloor = (p: { x: number; y: number }): FloorPoint => ({ u: (p.x / 100) * FLOOR.across, v: (p.y - GRID.top) / ROOM_Y_PER_TILE });
export const floorToRoom = (f: FloorPoint): { x: number; y: number } => ({ x: (f.u / FLOOR.across) * 100, y: GRID.top + f.v * ROOM_Y_PER_TILE });

/** Wall height and the free space kept round the room, in tiles. */
export const WALL_TILES = 2.4;
const MARGIN_TILES = 0.35;
/** Screen height of one tile of vertical height, as a share of the tile width. */
const LIFT = 0.55;

export type Projection = {
  /** Width of one floor tile on screen, in pixels. */
  tile: number;
  /** Pixels one tile of height lifts a point. */
  lift: number;
  width: number;
  height: number;
  /** Screen position of a floor point, raised by `z` tiles. */
  toScreen: (f: FloorPoint, z?: number) => ScreenPoint;
  /** The floor point under a screen position (height 0). */
  toFloor: (s: ScreenPoint) => FloorPoint;
};

/** A projection that fits the whole room, walls included, inside `width` × `height` pixels, centred. */
export function projection(width: number, height: number): Projection {
  const span = FLOOR.across + FLOOR.deep;
  const needW = span / 2 + 2 * MARGIN_TILES;
  const needH = span / 4 + WALL_TILES * LIFT + 2 * MARGIN_TILES;
  const tile = Math.max(1, Math.min(width / needW, height / needH));
  const lift = tile * LIFT;
  const usedW = (span / 2) * tile, usedH = (span / 4) * tile + WALL_TILES * lift;
  const originX = (width - usedW) / 2 + (FLOOR.deep / 2) * tile;
  const originY = (height - usedH) / 2 + WALL_TILES * lift;
  return {
    tile, lift, width, height,
    toScreen: (f, z = 0) => ({ x: originX + ((f.u - f.v) * tile) / 2, y: originY + ((f.u + f.v) * tile) / 4 - z * lift }),
    toFloor: (s) => {
      const a = ((s.x - originX) * 2) / tile; // u - v
      const b = ((s.y - originY) * 4) / tile; // u + v
      return { u: (a + b) / 2, v: (b - a) / 2 };
    },
  };
}

/** Screen position of a simulation grid cell's centre. */
export const cellToScreen = (p: Projection, cell: Cell): ScreenPoint => p.toScreen(roomToFloor(centreOf(cell)));
/** The simulation grid cell under a screen position. */
export const screenToCell = (p: Projection, s: ScreenPoint): Cell => cellOf(floorToRoom(p.toFloor(s)));

/** A floor rectangle in tiles: `u0 < u1`, `v0 < v1`. */
export type FloorBox = { u0: number; u1: number; v0: number; v1: number };

/** The floor rectangle a piece of furniture stands on: exactly its blocked cells in the simulation's grid. */
export function pieceBox(piece: Piece): FloorBox {
  const { from, to } = pieceCells(piece);
  const cw = 100 / GRID.cols, ch = (100 - GRID.top) / GRID.rows;
  const a = roomToFloor({ x: from.c * cw, y: GRID.top + from.r * ch });
  const b = roomToFloor({ x: (to.c + 1) * cw, y: GRID.top + (to.r + 1) * ch });
  return { u0: a.u, u1: b.u, v0: a.v, v1: b.v };
}
/** The floor rectangle a prop (plant, drinks cooler) stands on: exactly its blocked cells. */
export function propBox(prop: Prop): FloorBox {
  const { from, to } = propCells(prop.at, prop.half);
  const cw = 100 / GRID.cols, ch = (100 - GRID.top) / GRID.rows;
  const a = roomToFloor({ x: from.c * cw, y: GRID.top + from.r * ch });
  const b = roomToFloor({ x: (to.c + 1) * cw, y: GRID.top + (to.r + 1) * ch });
  return { u0: a.u, u1: b.u, v0: a.v, v1: b.v };
}
export const pieceBoxes = (): Record<PieceId, FloorBox> => Object.fromEntries(pieces.map((p) => [p.id, pieceBox(p)])) as Record<PieceId, FloorBox>;

/** Half the width of the floor a standing character takes, in tiles, for depth sorting. */
export const ACTOR_RADIUS = 0.18;
export const actorBox = (f: FloorPoint): FloorBox => ({ u0: f.u - ACTOR_RADIUS, u1: f.u + ACTOR_RADIUS, v0: f.v - ACTOR_RADIUS, v1: f.v + ACTOR_RADIUS });

export type Drawable = { id: string; kind: "piece" | "actor"; box: FloorBox };
const centreDepth = (b: FloorBox) => (b.u0 + b.u1 + b.v0 + b.v1) / 2;
const overlaps = (a: FloorBox, b: FloorBox) => a.u0 < b.u1 && b.u0 < a.u1 && a.v0 < b.v1 && b.v0 < a.v1;

/**
 * How two items must be ordered: -1 when `a` must be drawn before (behind) `b`, 1 for the reverse, 0 when either order
 * looks the same. Two floor rectangles that do not overlap are separated along `u` or `v`; the one on the lower side
 * of that gap is further from the viewer. Rectangles separated along both (one further along `u`, the other along `v`)
 * sit side by side on screen and can never cover each other, so they need no order. A character standing inside a
 * piece's rectangle (a seat on the sofa) is drawn in front of it, as the flat office does.
 */
export function depthRelation(a: Drawable, b: Drawable): -1 | 0 | 1 {
  if (overlaps(a.box, b.box)) {
    if (a.kind !== b.kind) return a.kind === "piece" ? -1 : 1;
    return centreDepth(a.box) <= centreDepth(b.box) ? -1 : 1;
  }
  const aBehind = a.box.u1 <= b.box.u0 || a.box.v1 <= b.box.v0;
  const bBehind = b.box.u1 <= a.box.u0 || b.box.v1 <= a.box.v0;
  return aBehind === bBehind ? 0 : aBehind ? -1 : 1;
}
/** Whether `a` is drawn before `b`; side-by-side items fall back to the nearer centre. */
export function drawnBefore(a: Drawable, b: Drawable): boolean {
  const r = depthRelation(a, b);
  return r === 0 ? centreDepth(a.box) < centreDepth(b.box) : r < 0;
}

/**
 * Draw order, back to front, for furniture and characters together: a topological sort of `depthRelation`, taking the
 * furthest item (by centre) whenever there is a choice. If the rules ever form a loop, the rest are taken by centre
 * depth, so the result is always complete. About twenty items, so a full comparison each frame is cheap.
 */
export function depthOrder(items: Drawable[]): string[] {
  const n = items.length;
  const after: number[][] = Array.from({ length: n }, () => []);
  const incoming = new Array<number>(n).fill(0);
  for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) {
    const r = depthRelation(items[i]!, items[j]!);
    if (r < 0) { after[i]!.push(j); incoming[j]!++; } else if (r > 0) { after[j]!.push(i); incoming[i]!++; }
  }
  const depth = items.map((d) => centreDepth(d.box));
  const done = new Array<boolean>(n).fill(false);
  const out: string[] = [];
  while (out.length < n) {
    let pick = -1;
    for (let i = 0; i < n; i++) if (!done[i] && incoming[i] === 0 && (pick < 0 || depth[i]! < depth[pick]!)) pick = i;
    if (pick < 0) for (let i = 0; i < n; i++) if (!done[i] && (pick < 0 || depth[i]! < depth[pick]!)) pick = i; // a loop: nearest-centre rule
    done[pick] = true;
    out.push(items[pick]!.id);
    for (const j of after[pick]!) incoming[j]!--;
  }
  return out;
}

/** Screen-space heading between two room points: north-east, north-west, south-east or south-west on screen. */
export type IsoHeading = "ne" | "nw" | "se" | "sw";
/** Heading of a step from `a` to `b` (room points), or null when the step is too small to show a direction. */
export function isoHeading(a: { x: number; y: number }, b: { x: number; y: number }): IsoHeading | null {
  const fa = roomToFloor(a), fb = roomToFloor(b);
  const du = fb.u - fa.u, dv = fb.v - fa.v;
  const dx = (du - dv) / 2, dy = (du + dv) / 4;
  if (Math.abs(dx) < 1e-4 && Math.abs(dy) < 1e-4) return null;
  return `${dy < 0 ? "n" : "s"}${dx < 0 ? "w" : "e"}` as IsoHeading;
}

/**
 * How to draw a heading: a heading to the left is the right-facing drawing mirrored horizontally. `view` says which
 * drawing is ideal (front for south, back for north); directional strips in the manifest supply it where they exist
 * (`resolveIsoVisual` in manifest.ts), and characters with one drawn view show their front.
 */
export function facingFor(heading: IsoHeading): { flip: boolean; view: "front" | "back" } {
  return { flip: heading === "nw" || heading === "sw", view: heading === "ne" || heading === "nw" ? "back" : "front" };
}

/** Heading from a floor point towards the centre of a floor rectangle (a desk, the approvals station, the table). */
export function headingToBox(f: FloorPoint, b: FloorBox): IsoHeading | null {
  return isoHeading(floorToRoom(f), floorToRoom({ u: (b.u0 + b.u1) / 2, v: (b.v0 + b.v1) / 2 }));
}

/**
 * The sofa's shape in tiles, shared by its drawing and by where people sit on it: seat height, the depth of the backrest
 * (at the back, low `v`) and the width of each arm.
 */
export const SOFA = { seat: 0.32, back: 0.22, arm: 0.22 } as const;
const inside = (f: FloorPoint, b: FloorBox) => f.u > b.u0 && f.u < b.u1 && f.v > b.v0 && f.v < b.v1;

/**
 * Where a character settled on a sofa seat is drawn. The layout's sofa seats lie inside the sofa's floor rectangle (the
 * flat office draws people over the sofa's picture), so drawn as they are, in 2.5D, a standing figure would be inside
 * the backrest. Instead the figure sits: on the middle of the cushions, clear of the arms, at seat height. Returns null
 * for a point that is not on the sofa (the rug, the floor). Only the drawing moves; the simulation is unchanged.
 */
export function sofaSeat(f: FloorPoint, sofa: FloorBox): { floor: FloorPoint; height: number } | null {
  if (!inside(f, sofa)) return null;
  const margin = SOFA.arm + ACTOR_RADIUS + 0.1;
  const u = Math.min(sofa.u1 - margin, Math.max(sofa.u0 + margin, f.u));
  return { floor: { u, v: (sofa.v0 + SOFA.back + sofa.v1) / 2 }, height: SOFA.seat };
}

/** A name tag on screen: centred on `x`, its bottom edge at `y`, `w` × `h` pixels. */
export type Tag = {
  id: string; x: number; y: number; w: number; h: number;
  /** How far the tag may move up to keep clear of the screens' writing; beyond that it stays above its character and
   * may cover some writing. Other tags are always kept clear. */
  maxLift?: number;
  /** Placed first, so it keeps its place and others move round it (a working character's tag). */
  priority?: number;
};
/**
 * Moves name tags up just enough that none overlaps another, or any of the `fixed` rectangles (the writing on desk
 * screens), so two characters standing close together never have unreadable, stacked labels and no tag covers a
 * screen's words. Tags with a higher `priority` are placed first; then tags lower on screen (nearer the viewer) keep
 * their place and ones further back move up. A tag that would have to rise more than its `maxLift` to clear the
 * screens ignores them instead, so it never drifts away from its character. Returns each tag's new bottom edge.
 * Deterministic, so the same positions always give the same result.
 */
export function separateTags(tags: Tag[], gap = 2, fixed: Omit<Tag, "id">[] = []): Record<string, number> {
  const order = [...tags].sort((a, b) => (b.priority ?? 0) - (a.priority ?? 0) || b.y - a.y || (a.id < b.id ? -1 : 1));
  const placed: Omit<Tag, "id">[] = [];
  const out: Record<string, number> = {};
  const rise = (t: Tag, obstacles: Omit<Tag, "id">[]) => {
    let y = t.y;
    for (let moved = true; moved;) {
      moved = false;
      for (const p of obstacles) {
        const overlapX = Math.abs(p.x - t.x) < (p.w + t.w) / 2 + gap;
        const overlapY = y - t.h < p.y + gap && p.y - p.h < y + gap;
        if (overlapX && overlapY) { y = p.y - p.h - gap; moved = true; }
      }
    }
    return y;
  };
  for (const t of order) {
    let y = rise(t, [...fixed, ...placed]);
    if (t.y - y > (t.maxLift ?? Infinity)) y = rise(t, placed);
    out[t.id] = y;
    placed.push({ ...t, y });
  }
  return out;
}

/**
 * Where a character sits so that, drawn from rear-facing seated frames, its hands reach the desk. The measured hand
 * point of its typing frames (`hand`, in pixels of a `frame`-px frame whose ground point is `ground`; mirrored for
 * north-west) is read as a point at desk height, which fixes where on the floor it lies relative to the feet. The seat
 * is then placed so that point is on the desk's near edge (north-west: the u1 edge; north-east: the v1 edge), `onto`
 * tiles in, and between the desk's ends with a 0.1-tile margin. The seat never comes closer to the desk than `clear`,
 * so the sitter still sorts in front of it; there the hands may fall a few pixels short. `height` is the frame's
 * drawn height in tiles.
 */
export function reachSeat(o: {
  seat: FloorPoint; desk: FloorBox; facing: "NE" | "NW"; hand: [number, number]; frame: number; ground: [number, number];
  height: number; deskTop: number; onto?: number; clear?: number;
}): FloorPoint {
  const k = o.height / o.frame; // screen tiles per frame pixel
  const onto = o.onto ?? 0.05, clear = o.clear ?? ACTOR_RADIUS, margin = 0.1;
  const reach = (o.hand[0] - o.ground[0]) * k; // to the right in the drawn (north-east) frame
  // Screen offset of the hand from the feet, re-based to a floor point at desk height: x = (du - dv) / 2, y = (du + dv) / 4.
  const x = o.facing === "NW" ? -reach : reach;
  const y = (o.hand[1] - o.ground[1]) * k + o.deskTop * LIFT;
  const du = x + 2 * y, dv = 2 * y - x;
  const within = (c: number, lo: number, hi: number) => Math.min(Math.max(c, lo + margin), hi - margin);
  if (o.facing === "NW") {
    return { u: Math.max(o.desk.u1 - onto - du, o.desk.u1 + clear), v: within(o.seat.v + dv, o.desk.v0, o.desk.v1) - dv };
  }
  return { u: within(o.seat.u + du, o.desk.u0, o.desk.u1) - du, v: Math.max(o.desk.v1 - onto - dv, o.desk.v1 + clear) };
}
