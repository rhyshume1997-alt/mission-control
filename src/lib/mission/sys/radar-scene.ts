/**
 * The radar's geometry, as plain data the screen draws one-to-one. A blip exists for a contact and for nothing else:
 * `radarScene` takes the contacts and nothing more, so no time, random number or sweep can add, move or light up a blip.
 * The sweep is a separate, decorative object that carries no contact data. Pure.
 */
import { RINGS, angleOf, type Contact, type Ring } from "./radar.ts";

export const RADAR_SIZE = 400;
export const RADAR_CENTRE = RADAR_SIZE / 2;
const INNER = 46;
const OUTER = 182;
/** Ring radii, innermost first. Unknown is the outermost ring. */
export const RING_RADIUS: Record<Ring, number> = Object.fromEntries(RINGS.map((r, i) => [r, INNER + ((OUTER - INNER) * i) / (RINGS.length - 1)])) as Record<Ring, number>;
export const EMPTY_TEXT = "No devices recorded yet";

export type Blip = { id: string; x: number; y: number; angle: number; ring: Ring; state: Contact["state"]; kind: Contact["kind"] };
export type Scene = {
  size: number;
  rings: { ring: Ring; radius: number }[];
  /** One blip per contact, in the contacts' own order. */
  blips: Blip[];
  empty: boolean;
  emptyText: string;
  /** Decorative only: it never reads a contact. */
  sweep: { decorative: true; periodSeconds: number };
};

/** Where a contact sits: its id sets the angle, its ring sets the radius. The same contact is always in the same place. */
export function place(id: string, ring: Ring): { x: number; y: number; angle: number } {
  const angle = angleOf(id);
  const radians = (angle * Math.PI) / 180;
  const r = RING_RADIUS[ring];
  return { x: Math.round((RADAR_CENTRE + r * Math.sin(radians)) * 100) / 100, y: Math.round((RADAR_CENTRE - r * Math.cos(radians)) * 100) / 100, angle };
}

export function radarScene(contacts: readonly Contact[]): Scene {
  const blips = contacts.map((c): Blip => ({ id: c.id, ...place(c.id, c.ring), ring: c.ring, state: c.state, kind: c.kind }));
  return {
    size: RADAR_SIZE, rings: RINGS.map((ring) => ({ ring, radius: RING_RADIUS[ring] })), blips,
    empty: blips.length === 0, emptyText: EMPTY_TEXT, sweep: { decorative: true, periodSeconds: 8 },
  };
}
