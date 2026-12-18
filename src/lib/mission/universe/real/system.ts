/**
 * The whole universe for the realistic (beta) view. Pure, so the layout, the whole-universe shot and the change of
 * reference frame can be unit tested without WebGL.
 *
 * Positions come from `layoutUniverse`, the layout the 3D view and the simple map already share, spread out so every world
 * can be drawn as a full planet. A detailed globe has radius 100 (`PLANET`) and sits at the scene origin. The scene keeps
 * whichever world the camera is about at that origin, scaled to radius 100, so the existing close-up, station and courier
 * code never has to know where in the universe it is (a floating origin).
 *
 * Nothing here decides a state or a link. Each world carries its node's own state and backing, and each link its edge's own
 * kind, exactly as the model built them from records.
 */
import { layoutUniverse, type Vec3 } from "../layout.ts";
import type { EdgeKind, UniverseGraph, UniverseNode } from "../model.ts";
import type { IntegrationState } from "../../integrations/status.ts";
import type { OrbitPose } from "./camera.ts";

/** Radius of a detailed globe, in scene units. */
export const PLANET = 100;
/** Scene units per layout unit. */
export const SPREAD = 12;
/** Relative size of each kind of world. An agent is a full globe. */
export const SIZE: Record<UniverseNode["kind"], number> = { station: 1.1, agent: 1, system: 0.88, business: 0.9, project: 0.66, service: 0.62, moon: 0.5 };
/** The smallest clear space between two worlds' surfaces, in scene units. */
export const CLEARANCE = 60;
/** Vertical field of view of the realistic camera, in degrees. */
export const FOV = 42;

export type SystemWorld = {
  id: string;
  label: string;
  kind: UniverseNode["kind"];
  style: string;
  parent: string | null;
  state: IntegrationState;
  stateLabel: string;
  planned: boolean;
  pos: Vec3;
  radius: number;
};
export type SystemLink = { id: string; from: string; to: string; kind: EdgeKind };
export type SystemMap = { worlds: SystemWorld[]; links: SystemLink[]; centre: Vec3; extent: number };

const sub = (a: Vec3, b: Vec3): Vec3 => ({ x: a.x - b.x, y: a.y - b.y, z: a.z - b.z });
const len = (a: Vec3) => Math.hypot(a.x, a.y, a.z);

/** Every world in the graph, each a planet, plus every link whose two ends are drawn. */
export function systemMap(graph: UniverseGraph): SystemMap {
  const placements = layoutUniverse(graph);
  const worlds: SystemWorld[] = [];
  const byId = new Map<string, SystemWorld>();
  // Parents first, so a moon can be set out from its parent's final position.
  const ordered = [...graph.nodes].sort((a, b) => Number(!!a.parent) - Number(!!b.parent));
  for (const n of ordered) {
    const place = placements.get(n.id);
    if (!place) continue;
    const radius = PLANET * SIZE[n.kind];
    let pos = { x: place.pos.x * SPREAD, y: place.pos.y * SPREAD, z: place.pos.z * SPREAD };
    const parent = n.parent ? byId.get(n.parent) : undefined;
    if (parent && place.orbit) {
      const from = placements.get(n.parent!)!.pos;
      const d = sub(place.pos, from);
      const reach = Math.max(len(d) * SPREAD, parent.radius + radius + CLEARANCE * 1.5);
      const k = reach / (len(d) || 1);
      pos = { x: parent.pos.x + d.x * k, y: parent.pos.y + d.y * k, z: parent.pos.z + d.z * k };
    }
    const world: SystemWorld = {
      id: n.id, label: n.label, kind: n.kind, style: n.style, parent: n.parent, state: n.state, stateLabel: n.stateLabel,
      planned: n.backing === "planned", pos, radius,
    };
    worlds.push(world);
    byId.set(n.id, world);
  }
  separate(worlds);
  const links = graph.edges
    .filter((e) => e.from !== e.to && byId.has(e.from) && byId.has(e.to))
    .map((e) => ({ id: e.id, from: e.from, to: e.to, kind: e.kind }));
  // Keep the graph's own order for the worlds, so labels and tests read naturally.
  const order = new Map(graph.nodes.map((n, i) => [n.id, i]));
  worlds.sort((a, b) => order.get(a.id)! - order.get(b.id)!);
  const lo = { x: Infinity, y: Infinity, z: Infinity }, hi = { x: -Infinity, y: -Infinity, z: -Infinity };
  for (const w of worlds) {
    for (const k of ["x", "y", "z"] as const) {
      lo[k] = Math.min(lo[k], w.pos[k] - w.radius);
      hi[k] = Math.max(hi[k], w.pos[k] + w.radius);
    }
  }
  const centre = worlds.length ? { x: (lo.x + hi.x) / 2, y: (lo.y + hi.y) / 2, z: (lo.z + hi.z) / 2 } : { x: 0, y: 0, z: 0 };
  const extent = Math.max(PLANET * 2, ...worlds.map((w) => len(sub(w.pos, centre)) + w.radius));
  return { worlds, links, centre, extent };
}

/** Push apart any two worlds closer than CLEARANCE, deterministically. Ozo's station at the centre does not move. */
function separate(worlds: SystemWorld[]) {
  for (let pass = 0; pass < 40; pass++) {
    let moved = false;
    for (let i = 0; i < worlds.length; i++) {
      for (let j = i + 1; j < worlds.length; j++) {
        const a = worlds[i]!, b = worlds[j]!;
        const d = sub(b.pos, a.pos);
        const gap = len(d) - a.radius - b.radius;
        if (gap >= CLEARANCE) continue;
        moved = true;
        const dir = len(d) > 1e-6 ? d : { x: 1, y: 0, z: 0 };
        const push = (CLEARANCE - gap) / (len(dir) || 1);
        const fixedA = a.id === "agent:ozo", fixedB = b.id === "agent:ozo";
        const sa = fixedA ? 0 : fixedB ? 1 : 0.5, sb = fixedB ? 0 : fixedA ? 1 : 0.5;
        a.pos = { x: a.pos.x - dir.x * push * sa, y: a.pos.y - dir.y * push * sa, z: a.pos.z - dir.z * push * sa };
        b.pos = { x: b.pos.x + dir.x * push * sb, y: b.pos.y + dir.y * push * sb, z: b.pos.z + dir.z * push * sb };
      }
    }
    if (!moved) return;
  }
}

/**
 * The reference frame of the scene: the world at the origin, scaled so its globe has radius PLANET.
 * scene = scale * (system - offset).
 */
export type Frame = { id: string | null; scale: number; offset: Vec3 };
export function frameFor(map: SystemMap, id: string | null | undefined): Frame {
  const w = map.worlds.find((x) => x.id === id);
  return w ? { id: w.id, scale: PLANET / w.radius, offset: w.pos } : { id: null, scale: 1, offset: { x: 0, y: 0, z: 0 } };
}
export const toScene = (f: Frame, p: Vec3): Vec3 => ({ x: f.scale * (p.x - f.offset.x), y: f.scale * (p.y - f.offset.y), z: f.scale * (p.z - f.offset.z) });
export const fromScene = (f: Frame, p: Vec3): Vec3 => ({ x: p.x / f.scale + f.offset.x, y: p.y / f.scale + f.offset.y, z: p.z / f.scale + f.offset.z });
/** A scene point after the frame changes. The camera and its target move with it, so the picture does not change. */
export const reframe = (from: Frame, to: Frame, p: Vec3): Vec3 => toScene(to, fromScene(from, p));

/**
 * The whole-universe shot, in system units: every world in view, with room above each for its name. Fits the frustum for
 * this aspect ratio rather than guessing a distance, so it works from a phone to a wide monitor.
 */
export function wholeShot(map: SystemMap, aspect: number, opts: { azimuth?: number; elevation?: number; fov?: number } = {}): OrbitPose {
  const azimuth = opts.azimuth ?? 0.18;
  const elevation = opts.elevation ?? 0.62;
  const tanV = Math.tan(((opts.fov ?? FOV) * Math.PI) / 360);
  const tanH = tanV * Math.max(0.2, aspect);
  const target = map.centre;
  // Camera basis for this azimuth and elevation (Y up), looking at the target.
  const ce = Math.cos(elevation);
  const back = { x: ce * Math.sin(azimuth), y: Math.sin(elevation), z: ce * Math.cos(azimuth) };
  const right = { x: Math.cos(azimuth), y: 0, z: -Math.sin(azimuth) };
  const up = { x: back.y * right.z - back.z * right.y, y: back.z * right.x - back.x * right.z, z: back.x * right.y - back.y * right.x };
  const fits = (distance: number) => map.worlds.every((w) => {
    const d = sub(w.pos, target);
    const x = d.x * right.x + d.y * right.y + d.z * right.z;
    const y = d.x * up.x + d.y * up.y + d.z * up.z;
    const depth = distance - (d.x * back.x + d.y * back.y + d.z * back.z);
    if (depth <= w.radius * 2) return false;
    // Labels sit above each world, so keep more room at the top than at the bottom.
    const nx = (Math.abs(x) + w.radius * 1.1) / (depth * tanH);
    // The view's buttons sit along the top and its caption along the bottom.
    const top = (y + w.radius * 1.1) / (depth * tanV) + 0.1;
    const bottom = (-y + w.radius * 1.1) / (depth * tanV);
    return nx <= 0.94 && top <= 0.74 && bottom <= 0.72;
  });
  let lo = map.extent * 0.5, hi = map.extent * 8;
  while (!fits(hi) && hi < map.extent * 200) hi *= 2;
  for (let i = 0; i < 40; i++) {
    const mid = (lo + hi) / 2;
    if (fits(mid)) hi = mid; else lo = mid;
  }
  return { target, azimuth, elevation, distance: hi };
}

/** What the camera should show for a selection: the whole universe, or one world close up. */
export type Shot = { kind: "whole" } | { kind: "world"; id: string };
export function shotFor(map: SystemMap, selected: string | null | undefined): Shot {
  return selected && map.worlds.some((w) => w.id === selected) ? { kind: "world", id: selected } : { kind: "whole" };
}
