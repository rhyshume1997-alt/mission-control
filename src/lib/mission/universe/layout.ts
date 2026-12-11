/**
 * Where everything sits. Deterministic and shared by the 3D scene and the 2D map, so both show the same universe.
 * Ozo is the centre; agents ring it, systems ring them, then business worlds and projects. Moons orbit their parent.
 */
import type { UniverseGraph, UniverseNode } from "./model.ts";

export type Vec3 = { x: number; y: number; z: number };
export type Placement = { id: string; pos: Vec3; radius: number; ring: number; /** For a moon: orbit radius round its parent and a starting phase. */ orbit: { radius: number; phase: number; tilt: number } | null };

export const RADIUS: Record<UniverseNode["kind"], number> = { station: 5, agent: 4.2, system: 3.2, business: 3.4, project: 1.8, service: 1.6, moon: 1 };
const RINGS = { agent: 32, sys: 15, system: 54, service: 66, business: 76, project: 90 };

function hash(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
  return (h >>> 0) / 4294967296;
}
export const seededRandom = (seed: string) => { let a = Math.floor(hash(seed) * 4294967296) || 1; return () => { a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; };

export function layoutUniverse(g: UniverseGraph): Map<string, Placement> {
  const out = new Map<string, Placement>();
  const place = (n: UniverseNode, ringR: number, i: number, count: number, offset: number) => {
    const a = offset + (i / Math.max(1, count)) * Math.PI * 2;
    const jitter = (hash(n.id) - 0.5) * 3;
    out.set(n.id, { id: n.id, pos: { x: Math.cos(a) * (ringR + jitter), y: (hash(`${n.id}y`) - 0.5) * 6, z: Math.sin(a) * (ringR + jitter) }, radius: RADIUS[n.kind], ring: ringR, orbit: null });
  };
  const top = g.nodes.filter((n) => !n.parent);
  const agents = top.filter((n) => n.kind === "agent");
  const systems = top.filter((n) => n.kind === "system");
  const services = top.filter((n) => n.kind === "service" && n.style !== "business");
  const bizServices = top.filter((n) => n.kind === "service" && n.style === "business");
  const business = top.filter((n) => n.kind === "business");
  const projects = top.filter((n) => n.kind === "project");
  for (const n of top) if (n.id === "agent:ozo") out.set(n.id, { id: n.id, pos: { x: 0, y: 0, z: 0 }, radius: RADIUS.station, ring: 0, orbit: null });
  const sys = top.find((n) => n.id === "agent:sys");
  if (sys) place(sys, RINGS.sys, 0, 1, Math.PI * 0.8);
  agents.forEach((n, i) => place(n, RINGS.agent, i, agents.length, -Math.PI / 2));
  systems.forEach((n, i) => place(n, RINGS.system, i, systems.length, Math.PI / systems.length));
  [...services, ...bizServices].forEach((n, i, all) => place(n, RINGS.service, i, all.length, 0.4));
  business.forEach((n, i) => place(n, RINGS.business, i, business.length, 0.9));
  projects.forEach((n, i) => place(n, RINGS.project, i, projects.length, 0.2));
  const moonCount = new Map<string, number>();
  for (const n of g.nodes) {
    if (!n.parent) continue;
    const parent = out.get(n.parent);
    if (!parent) continue;
    const idx = moonCount.get(n.parent) ?? 0;
    moonCount.set(n.parent, idx + 1);
    const orbitRadius = parent.radius * 1.9 + 1.4 + idx * 1.6;
    const phase = hash(n.id) * Math.PI * 2;
    const tilt = (hash(`${n.id}t`) - 0.5) * 0.5;
    out.set(n.id, { id: n.id, pos: moonPosition(parent.pos, { radius: orbitRadius, phase, tilt }, 0), radius: RADIUS.moon, ring: -1, orbit: { radius: orbitRadius, phase, tilt } });
  }
  return out;
}

/** A moon's position `t` radians along its orbit. */
export function moonPosition(centre: Vec3, o: { radius: number; phase: number; tilt: number }, t: number): Vec3 {
  const a = o.phase + t;
  return { x: centre.x + Math.cos(a) * o.radius, y: centre.y + Math.sin(a) * o.radius * o.tilt, z: centre.z + Math.sin(a) * o.radius };
}

/** The camera distance that frames a body of this radius. */
export const framingDistance = (radius: number) => Math.max(8, radius * 4.2);
export const extent = (placements: Map<string, Placement>) => Math.max(40, ...[...placements.values()].map((p) => Math.hypot(p.pos.x, p.pos.z) + p.radius));
