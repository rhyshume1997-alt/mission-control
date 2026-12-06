import { characterIds, type CharacterId } from "./manifest.ts";
import type { CharacterStatus, Place } from "./office-state.ts";
import { cast } from "./cast.ts";

/**
 * The office floor plan, as data. Positions are percentages of the room (x across, y down to the character's feet), with
 * one plan for wide screens and one for tall phone screens. A new agent needs a workstation entry here and nothing else.
 */
export type Point = { x: number; y: number };
export type Orientation = "wide" | "tall";
export type Furniture = { id: string; kind: "desk" | "table" | "approvals" | "sofa" | "rack" | "plant" | "board"; at: Point; owner?: CharacterId; label: string };
export type Plan = { stations: Record<string, Point>; collab: Point; approvals: Point; rest: Point; furniture: Furniture[]; tiles: { across: number; down: number } };

const wide: Plan = {
  tiles: { across: 16, down: 10 },
  stations: { ops: { x: 50, y: 40 }, workshop: { x: 17, y: 50 }, strategy: { x: 83, y: 50 }, library: { x: 14, y: 84 }, compute: { x: 86, y: 84 }, studio: { x: 37, y: 92 }, hangar: { x: 63, y: 92 } },
  collab: { x: 50, y: 70 },
  approvals: { x: 70, y: 34 },
  rest: { x: 24, y: 30 },
  furniture: [],
};
const tall: Plan = {
  tiles: { across: 8, down: 14 },
  stations: { ops: { x: 32, y: 36 }, workshop: { x: 22, y: 50 }, strategy: { x: 78, y: 50 }, library: { x: 22, y: 80 }, compute: { x: 80, y: 80 }, studio: { x: 26, y: 95 }, hangar: { x: 74, y: 95 } },
  collab: { x: 50, y: 66 },
  approvals: { x: 76, y: 35 },
  rest: { x: 50, y: 22 },
  furniture: [],
};
for (const plan of [wide, tall]) {
  plan.furniture = [
    ...characterIds.map((id): Furniture => ({ id: `desk-${id}`, kind: id === "qwen" ? "rack" : "desk", at: plan.stations[cast[id].station]!, owner: id, label: `${cast[id].station} station` })),
    { id: "collab", kind: "table", at: plan.collab, label: "Collaboration table" },
    { id: "approvals", kind: "approvals", at: plan.approvals, label: "Approvals desk" },
    { id: "lounge", kind: "sofa", at: plan.rest, label: "Lounge" },
  ];
}
export const plans: Record<Orientation, Plan> = { wide, tall };

/** Where a character stands. Several characters in one place are spread out so nobody stands on anyone else. */
export function positionFor(status: CharacterStatus, all: CharacterStatus[], orientation: Orientation): Point {
  const plan = plans[orientation];
  const spread = orientation === "wide" ? 8 : 15;
  const at = (place: Place) => all.filter((s) => s.place === place).map((s) => s.id);
  if (status.place === "station") {
    const p = plan.stations[cast[status.id].station]!;
    // A rack is tall: stand beside it, in front, rather than behind it.
    if (status.id === "qwen") return { x: p.x - (orientation === "wide" ? 7 : 15), y: p.y + 1 };
    return { x: p.x, y: p.y - (orientation === "wide" ? 4 : 3) };
  }
  if (status.place === "collab") {
    const group = at("collab");
    const i = group.indexOf(status.id);
    const side = i % 2 === 0 ? -1 : 1;
    const row = Math.floor(i / 2);
    // Later arrivals stand further out as well as further forward, so a second row never hides behind the first.
    return { x: plan.collab.x + side * (spread + 2 + row * 6), y: plan.collab.y + row * 5 };
  }
  const base = status.place === "approvals" ? plan.approvals : plan.rest;
  const group = at(status.place);
  const i = group.indexOf(status.id);
  const perRow = 4;
  const gap = orientation === "wide" ? spread : 21;
  // Keep the whole row inside the room: slide its centre in from the wall if it would overflow.
  const inRow = Math.min(perRow, group.length - Math.floor(i / perRow) * perRow);
  const half = ((inRow - 1) / 2) * gap;
  const centre = Math.min(Math.max(base.x, 6 + half), 94 - half);
  return { x: centre + ((i % perRow) - (inRow - 1) / 2) * gap, y: base.y + Math.floor(i / perRow) * (orientation === "wide" ? 9 : 5) };
}

/** Distance in floor tiles between two points on a plan, for walking time. */
export function tileDistance(a: Point, b: Point, orientation: Orientation): number {
  const t = plans[orientation].tiles;
  return Math.hypot(((a.x - b.x) / 100) * t.across, ((a.y - b.y) / 100) * t.down);
}
