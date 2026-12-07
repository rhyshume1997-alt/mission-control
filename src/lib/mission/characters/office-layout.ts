import { characterIds, type CharacterId } from "./manifest.ts";
import type { CharacterStatus, Place } from "./office-state.ts";
import { cast } from "./cast.ts";

/**
 * The office floor plan, as data. Positions are percentages of the room (x across, y down to a floor point). The wall
 * takes the top 30%. Furniture is anchored at its front-centre floor point and drawn upwards from it. Characters stand
 * on their own floor point; anyone whose feet fall inside a piece's drawing is drawn in front of it (`z`), so nobody
 * is ever hidden behind furniture.
 *
 * Shared places (the table, approvals, the lounge) have fixed seats rather than a formula, so every arrangement can be
 * checked by the tests. One plan serves every screen: phones pan the room sideways rather than squashing it.
 */
export type Point = { x: number; y: number; z?: number };
export type PieceId = CharacterId | "collab" | "approvals" | "lounge";
export type Piece = { id: PieceId; at: Point; width: number; aspect: number; owner?: CharacterId; label: string };

/** Each piece's width as a share of the room's width, and its artwork's height divided by its width. */
export const pieceWidth: Record<PieceId, number> = { ozo: 13, claude: 16, chatgpt: 17, gemini: 14, qwen: 13.5, meta: 14, grok: 12, sys: 10, collab: 19, approvals: 11, lounge: 30 };
export const pieceAspect: Record<PieceId, number> = { ozo: 150 / 240, claude: 210 / 280, chatgpt: 220 / 300, gemini: 240 / 260, qwen: 240 / 250, meta: 200 / 270, grok: 190 / 230, sys: 200 / 230, collab: 150 / 320, approvals: 160 / 190, lounge: 150 / 420 };
/** The room is 16:10, so a piece's height as a share of the room's height is width × aspect × 1.6. */
export const roomRatio = 1.6;

const stationLabel: Record<CharacterId, string> = {
  ozo: "Ozo's console", claude: "Claude's workshop", chatgpt: "ChatGPT's strategy corner", gemini: "Gemini's library",
  qwen: "Qwen's server room", meta: "Meta's studio", grok: "Grok's watch station", sys: "Sys's security desk",
};

/**
 * Workstations, keyed by the station name in the cast. Back row along the wall, front row nearest the viewer.
 * Grok's watch station is a little narrower and further left than it first was, so that Grok standing at it is clear of
 * Sys's security desk beside it (he used to stand on its corner).
 */
export const stations: Record<string, Point> = {
  library: { x: 9, y: 50 }, workshop: { x: 31, y: 50 }, strategy: { x: 69, y: 50 }, compute: { x: 91, y: 50 },
  hangar: { x: 9, y: 72 }, security: { x: 25, y: 72 }, studio: { x: 14, y: 95 }, ops: { x: 37, y: 95 },
};
export const shared = { lounge: { x: 50, y: 72 }, approvals: { x: 90, y: 72 }, collab: { x: 68, y: 95 } } as const;

export const pieces: Piece[] = [
  ...characterIds.map((id): Piece => ({ id, at: stations[cast[id].station]!, width: pieceWidth[id], aspect: pieceAspect[id], owner: id, label: stationLabel[id] })),
  { id: "lounge", at: shared.lounge, width: pieceWidth.lounge, aspect: pieceAspect.lounge, label: "Lounge" },
  { id: "approvals", at: shared.approvals, width: pieceWidth.approvals, aspect: pieceAspect.approvals, label: "Approvals station" },
  { id: "collab", at: shared.collab, width: pieceWidth.collab, aspect: pieceAspect.collab, label: "Collaboration table" },
];
/** Kept for callers that read the plan as one object. */
export const plan = { tiles: { across: 16, down: 10 }, stations, pieces, ...shared };

/**
 * Seats in each shared place, in the order people arrive. Lounge: four on the sofa (drawn over it), four on the rug.
 * Table: either side, then the far side (drawn over the table, cut-away style). Approvals: a short queue, first in line beside the station.
 */
const z = (piece: Point) => piece.y + 0.5;
export const seats: Record<Exclude<Place, "station">, Point[]> = {
  rest: [
    { x: 43, y: 67, z: z(shared.lounge) }, { x: 50, y: 67, z: z(shared.lounge) }, { x: 57, y: 67, z: z(shared.lounge) }, { x: 36, y: 68, z: z(shared.lounge) },
    { x: 44, y: 78 }, { x: 52, y: 78 }, { x: 60, y: 78 }, { x: 36, y: 78 },
  ],
  collab: [
    { x: 55, y: 96 }, { x: 81, y: 96 }, { x: 62, y: 87, z: z(shared.collab) }, { x: 74, y: 87, z: z(shared.collab) },
    { x: 89, y: 96 }, { x: 68, y: 86, z: z(shared.collab) }, { x: 56, y: 87, z: z(shared.collab) }, { x: 81, y: 88 },
  ],
  // A queue that starts beside the station's left end (where its screen is) and runs back along the floor, so the first
  // in line is at the station, not out in the room.
  approvals: [
    { x: 82, y: 72.5 }, { x: 81, y: 79.5 }, { x: 76, y: 73 }, { x: 87, y: 81 }, { x: 76, y: 80 }, { x: 93, y: 81 }, { x: 85, y: 87 }, { x: 92, y: 87 },
  ],
};

/**
 * Small floor props the walking grid avoids, besides the furniture: two plants by the back corners and the drinks cooler
 * against the back wall. `half` is half the prop's floor size, in room percentages. Characters fetching a drink stand
 * at `drinksSpot`, in front of the cooler.
 */
export type Prop = { id: "plant-left" | "plant-right" | "drinks"; at: Point; half: { x: number; y: number }; label: string };
export const props: Prop[] = [
  { id: "plant-left", at: { x: 19.4, y: 33.5 }, half: { x: 1.4, y: 2.2 }, label: "Plant" },
  { id: "plant-right", at: { x: 96.9, y: 35 }, half: { x: 1.4, y: 2.2 }, label: "Plant" },
  { id: "drinks", at: { x: 50, y: 32.6 }, half: { x: 1.3, y: 2 }, label: "Drinks cooler" },
];
export const drinksSpot: Point = { x: 50, y: 38.2 };

/** Where a character stands. A character at its station stands beside its own furniture, on the side towards the room's middle. */
export function positionFor(status: CharacterStatus, all: CharacterStatus[]): Point {
  if (status.place === "station") {
    const p = stations[cast[status.id].station]!;
    const side = p.x < 50 ? 1 : -1;
    return { x: p.x + side * (pieceWidth[status.id] / 2 + 3.5), y: p.y + 1 };
  }
  const group = all.filter((s) => s.place === status.place).map((s) => s.id);
  const list = seats[status.place];
  return list[Math.max(0, group.indexOf(status.id)) % list.length]!;
}

/** The rectangle a piece's drawing covers, in room percentages. */
export function footprint(piece: Piece) {
  const h = piece.width * piece.aspect * roomRatio;
  return { left: piece.at.x - piece.width / 2, right: piece.at.x + piece.width / 2, top: piece.at.y - h, bottom: piece.at.y };
}

/** Distance in floor tiles between two points, for walking time. */
export function tileDistance(a: Point, b: Point): number {
  return Math.hypot(((a.x - b.x) / 100) * plan.tiles.across, ((a.y - b.y) / 100) * plan.tiles.down);
}
