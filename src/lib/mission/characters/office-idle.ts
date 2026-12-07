import type { CharacterId } from "./manifest.ts";

/**
 * SIMULATED IDLE LIFE. Everything in this file is made up, to make the office feel lived in while nobody has real work.
 * None of it is agent activity: a character only does any of this while its real status says it is available at its
 * own desk with nothing recorded to do, every idle pose is labelled "Idle" on screen, and any real state (a running
 * task, an approval wait, a review, a finished or failed run, a disconnection) ends it at once (see `step` in
 * office-sim.ts). Visiting a colleague is never shown as collaboration: only idle colleagues are visited, and the tag
 * says "Idle (visiting)".
 *
 * Pure: no browser code, no clock and no Math.random (the simulation passes its seeded random source).
 */
export type IdleKind = "wander" | "visit" | "sofa" | "drink" | "patrol" | "potter";
/** An idle plan in progress. `doze` is resting at the desk after a long idle spell; the others are trips. */
export type IdlePlan = {
  kind: IdleKind | "doze";
  /** Seconds to stay once there (for a patrol: at each stop). */
  linger: number;
  /** Where it is going or standing. */
  spot: { x: number; y: number };
  /** What it faces once there: a colleague's position, the drinks cooler, its own desk. */
  face?: { x: number; y: number } | null;
  /** The colleague visited. */
  visiting?: CharacterId;
  /** Patrol stops still to visit after this one. */
  rest?: { x: number; y: number }[];
};

export type Personality = {
  /** Relative chance of each idle trip; 0 never. */
  weights: Record<IdleKind, number>;
  /** Multiplier on the time between trips (below 1: restless sooner). */
  restless: number;
  /** Seconds of unbroken idleness at the desk before it dozes there. */
  dozeAfter: number;
  /** What the personality means, for the docs and the lab. */
  note: string;
};

/**
 * Personality weights, one table. `potter` is a short trip to the floor right beside its own furniture (for Qwen, his
 * server racks). `patrol` walks a round of the room's open floor and back.
 */
export const personalities: Record<CharacterId, Personality> = {
  ozo: { weights: { wander: 1, visit: 2, sofa: 1, drink: 2, patrol: 0, potter: 1 }, restless: 1, dozeAfter: 300, note: "Quiet; drops by a colleague or the cooler." },
  claude: { weights: { wander: 0.5, visit: 1, sofa: 0.5, drink: 3, patrol: 0, potter: 2 }, restless: 1.3, dozeAfter: 420, note: "Stays near the workshop; fetches a lot of tea." },
  chatgpt: { weights: { wander: 1, visit: 3, sofa: 1, drink: 1, patrol: 0, potter: 0.5 }, restless: 0.9, dozeAfter: 360, note: "Sociable; visits colleagues most." },
  gemini: { weights: { wander: 0.5, visit: 1, sofa: 2, drink: 1, patrol: 0, potter: 2 }, restless: 1.1, dozeAfter: 360, note: "Reads on the sofa or by the shelves." },
  qwen: { weights: { wander: 0.2, visit: 0.3, sofa: 0.2, drink: 0.5, patrol: 0, potter: 5 }, restless: 1.2, dozeAfter: 480, note: "Stays near his server racks." },
  meta: { weights: { wander: 2, visit: 1, sofa: 2, drink: 1, patrol: 0, potter: 0.5 }, restless: 0.8, dozeAfter: 300, note: "Restless; tries the sofa and the open floor." },
  grok: { weights: { wander: 5, visit: 1, sofa: 0.5, drink: 1, patrol: 0, potter: 0.5 }, restless: 0.6, dozeAfter: 600, note: "Wanders more than anyone." },
  sys: { weights: { wander: 0, visit: 0.5, sofa: 0, drink: 0.5, patrol: 5, potter: 1 }, restless: 0.9, dozeAfter: 900, note: "Walks a round of the room; rarely sits." },
};

/** A patrol: the open floor in a loop, then back to the desk. */
export const patrolRound = [{ x: 20, y: 60 }, { x: 50, y: 60 }, { x: 80, y: 60 }, { x: 70, y: 84 }, { x: 30, y: 84 }];

/**
 * Picks an idle trip by the personality's weights among those possible now (`possible`), or null when none is.
 * `rng` is the simulation's seeded source.
 */
export function pickIdle(id: CharacterId, possible: ReadonlySet<IdleKind>, rng: () => number): IdleKind | null {
  const w = personalities[id].weights;
  const kinds = (Object.keys(w) as IdleKind[]).filter((k) => w[k] > 0 && possible.has(k));
  const total = kinds.reduce((n, k) => n + w[k], 0);
  if (!total) return null;
  let r = rng() * total;
  for (const k of kinds) { r -= w[k]; if (r < 0) return k; }
  return kinds[kinds.length - 1]!;
}

/** Seconds to stay, by kind (before the random spread). */
export const lingerFor: Record<IdleKind | "doze", [number, number]> = {
  wander: [6, 15], visit: [8, 16], sofa: [20, 40], drink: [5, 9], patrol: [1.2, 2.5], potter: [6, 14], doze: [60, 120],
};
