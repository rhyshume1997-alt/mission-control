/**
 * What the realistic vertical slice shows, and the honesty rules that go with it. Pure.
 * The scene builds only from the output of `visibleGraph`, so a viewer or companion session gets Ozo's station and nothing else:
 * no project, no Claude world, no ship, no names.
 */
import type { IntegrationState } from "../../integrations/status.ts";
import type { UniverseGraph, UniverseNode } from "../model.ts";
import type { ShipView } from "../ships.ts";
import type { Vec3 } from "../layout.ts";
import type { MotionState } from "./ship-motion.ts";

export type Slice = { station: UniverseNode | null; claude: UniverseNode | null; project: UniverseNode | null };

/** Picks the three worlds the slice draws. The project world is the one Claude's journey is going to, else the first project. */
export function pickSlice(graph: UniverseGraph, ships: ShipView[] = []): Slice {
  const station = graph.nodes.find((n) => n.id === "agent:ozo") ?? null;
  const claude = graph.nodes.find((n) => n.id === "agent:claude") ?? null;
  const journey = ships.find((s) => s.ship === "claude" && s.status === "in_transit");
  const projects = graph.nodes.filter((n) => n.kind === "project" && !n.parent);
  const project = (journey && projects.find((p) => p.id === journey.at)) ?? projects[0] ?? null;
  return { station, claude, project };
}

export type ShipJourney = { active: boolean; destination: string | null; recordId: string | null; demo: boolean; why: string };
/**
 * A ship may leave home only while a journey record backs it: it must be marked in transit, available, with a record id and a
 * kind, and it must be going somewhere other than home. Anything less is docked. No record, no travel.
 */
export function shipJourney(view: ShipView | undefined): ShipJourney {
  if (!view) return { active: false, destination: null, recordId: null, demo: false, why: "No ship." };
  const ok = view.status === "in_transit" && view.available && !!view.recordId && !!view.kind && view.at !== view.home;
  return ok
    ? { active: true, destination: view.at, recordId: view.recordId, demo: view.demo, why: view.reason }
    : { active: false, destination: null, recordId: null, demo: false, why: view.status === "in_transit" ? "Docked: the journey has no usable record." : view.reason };
}

export type JourneyGap = "stale" | "interrupted" | "unavailable";

/**
 * Why a ship that has left home is no longer backed by a usable journey record.
 * Null when a record still backs the trip, or the ship has not left the home dock, or nothing is drawn.
 * A gap is a hold. It is not a return, an arrival, or a reason to start anything.
 */
export function journeyGap(view: ShipView | undefined, travelled: number, drawn: boolean): JourneyGap | null {
  const backed = shipJourney(view).active;
  if (backed || travelled <= 0.5 || !drawn) return null;
  if (view && view.status === "in_transit") return view.available ? "stale" : "interrupted";
  return "unavailable";
}

/** The only motion a gap allows: stop where the ship already is. Position is left untouched by the caller. */
export function gapHold(): { move: false; returnHome: false; dock: false; phase: "holding"; thrusting: false; docking: false } {
  return { move: false, returnHome: false, dock: false, phase: "holding", thrusting: false, docking: false };
}

/** Applies a gap to a motion state. Distance along the path and any previous dock are left as they were. Nothing is moved. */
export function applyGapHold(state: MotionState): MotionState {
  const hold = gapHold();
  return { ...state, v: 0, bank: 0, thrusting: hold.thrusting, docking: hold.docking, phase: hold.phase };
}

/** Words for a gap. They say the ship is held. They never say it returned, arrived or docked. */
export function gapCopy(kind: JourneyGap, reason: string): { label: string; title: string; caption: string } {
  const why = kind === "stale"
    ? "stale: the journey record is no longer current"
    : kind === "interrupted"
      ? `interrupted: ${reason || "the agent is unavailable"}`
      : "unavailable: the journey record is gone";
  const title = `Claude ship ${why}. The ship is held where it was last shown and is not moving.`;
  return {
    label: `Claude ship: ${kind}`,
    title,
    caption: `${title} Realistic (beta): an absent record never means the ship returned or arrived.`,
  };
}

/** How brightly a world's facilities are lit at night, from its real backing state. Degraded or missing dims; nothing is invented. */
export function facilityGlow(state: IntegrationState, backing: "record" | "planned"): number {
  if (backing === "planned") return 0;
  switch (state) {
    case "operational": return 1;
    case "connected": return 0.85;
    case "unverified": return 0.55;
    case "degraded": return 0.18;
    default: return 0;
  }
}

/** 0 in full sun, 1 inside a planet's shadow, with a thin soft edge. `sunDir` points from the scene towards the sun. */
export function planetShadowFactor(pos: Vec3, sunDir: Vec3, planets: { pos: Vec3; radius: number }[]): number {
  const sl = Math.hypot(sunDir.x, sunDir.y, sunDir.z) || 1;
  const s = { x: sunDir.x / sl, y: sunDir.y / sl, z: sunDir.z / sl };
  let out = 0;
  for (const p of planets) {
    const cx = p.pos.x - pos.x, cy = p.pos.y - pos.y, cz = p.pos.z - pos.z;
    const t = cx * s.x + cy * s.y + cz * s.z;
    if (t <= 0) continue; // the planet is not between the point and the sun
    const d = Math.hypot(cx - s.x * t, cy - s.y * t, cz - s.z * t);
    const edge = p.radius * 1.08;
    if (d < p.radius) out = Math.max(out, 1);
    else if (d < edge) out = Math.max(out, 1 - (d - p.radius) / (edge - p.radius));
  }
  return out;
}

/** A ship's level of detail from camera distance, in multiples of the ship's length. Close and detailed, then light, then a marker. */
export function realShipLod(distance: number, length: number): 0 | 1 | 2 {
  if (distance < length * 9) return 0;
  if (distance < length * 28) return 1;
  return 2;
}
export function realStationLod(distance: number, radius: number): 0 | 1 | 2 {
  if (distance < radius * 7) return 0;
  if (distance < radius * 22) return 1;
  return 2;
}
export function planetLod(distance: number, radius: number): 0 | 1 { return distance < radius * 10 ? 0 : 1; }
