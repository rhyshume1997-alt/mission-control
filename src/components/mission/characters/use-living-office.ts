import { officeWalking } from "@/lib/mission/characters/walking";
import { useCallback, useEffect, useRef, useState } from "react";
import type { CharacterId, CharacterState } from "@/lib/mission/characters/manifest";
import type { CharacterStatus } from "@/lib/mission/characters/office-state";
import { createWorld, seeded, step, visualFor, type Activity, type World } from "@/lib/mission/characters/office-sim";
import { subscribe } from "./clock";

export type ActorVisual = { state: CharacterState; facing: "left" | "right"; dimmed: boolean; activity: Activity };
/**
 * Room size in pixels and character size. `project`, when given, maps a room point (percentages) to its screen position
 * in pixels, for renderers with their own projection (the isometric prototype); without it the room is drawn flat.
 */
type Geometry = { room: { w: number; h: number }; size: number; project?: (p: { x: number; y: number }) => { x: number; y: number } };

const same = (a: ActorVisual | undefined, b: ActorVisual) =>
  !!a && a.state === b.state && a.facing === b.facing && a.dimmed === b.dimmed && a.activity === b.activity;

/**
 * Runs the office simulation (`office-sim.ts`) on the shared animation clock and moves the characters.
 *
 * Positions change every frame, so they are written straight to each character's element rather than through React;
 * React re-renders a character only when what it shows changes (walking, sitting, working, facing). The clock stops when
 * the tab is hidden, so a hidden office costs nothing. With reduced motion there is no walking and no idle life:
 * characters are placed where their real status puts them, at once.
 */
export function useLivingOffice(statuses: CharacterStatus[], geometry: Geometry, reducedMotion: boolean, timeScale = 1, walkingEnabled?: boolean) {
  const walking = officeWalking(reducedMotion, walkingEnabled);
  const rng = useRef(seeded(20261206));
  const world = useRef<World | null>(null);
  const latest = useRef(statuses);
  latest.current = statuses;
  const geo = useRef(geometry);
  geo.current = geometry;
  const nodes = useRef(new Map<CharacterId, HTMLElement>());
  const placed = useRef(new Map<CharacterId, string>());
  const shown = useRef<Partial<Record<CharacterId, ActorVisual>>>({});
  const [visuals, setVisuals] = useState<Partial<Record<CharacterId, ActorVisual>>>({});

  const place = useCallback((id: CharacterId) => {
    const agent = world.current?.agents.find((a) => a.id === id);
    const node = nodes.current.get(id);
    if (!agent || !node) return;
    const { room, size, project } = geo.current;
    const depth = visualFor(agent, latest.current.find((s) => s.id === id)).depth;
    const at = project ? project(agent) : { x: (agent.x / 100) * room.w, y: (agent.y / 100) * room.h };
    const key = `translate3d(${(at.x - size / 2).toFixed(1)}px, ${(at.y - size).toFixed(1)}px, 0)|${Math.round(depth * 10) + 5}`;
    if (placed.current.get(id) === key) return; // unchanged: no style write, no layout work
    placed.current.set(id, key);
    const [transform, z] = key.split("|");
    node.style.transform = transform!;
    node.style.zIndex = z!;
  }, []);

  const paint = useCallback(() => {
    const w = world.current;
    if (!w) return;
    let next: Partial<Record<CharacterId, ActorVisual>> | null = null;
    for (const agent of w.agents) {
      place(agent.id);
      const v = visualFor(agent, latest.current.find((s) => s.id === agent.id));
      const visual: ActorVisual = { state: v.state, facing: agent.facing, dimmed: v.dimmed, activity: agent.activity };
      if (!same(shown.current[agent.id], visual)) {
        next ??= { ...shown.current };
        next[agent.id] = visual;
      }
    }
    if (next) { shown.current = next; setVisuals(next); }
  }, [place]);

  // A new world on first use; with reduced motion, a fresh placement for every status change (nobody walks).
  useEffect(() => {
    // Simulated idle life (office-idle.ts) only with motion; with reduced motion nobody wanders and nothing transitions.
    if (!walking || !world.current?.idleLife) world.current = createWorld(statuses, rng.current, { idleLife: !reducedMotion && walking });
    paint();
  }, [statuses, reducedMotion, walking, paint]);

  useEffect(() => {
    placed.current.clear();
    paint();
  }, [geometry.room.w, geometry.room.h, geometry.size, geometry.project, paint]);

  useEffect(() => {
    if (reducedMotion) return;
    if (!walking) return;
    let last = -1;
    return subscribe((now) => {
      const w = world.current;
      if (!w) return;
      // A long gap (a stalled frame) is capped so nobody jumps through furniture.
      const dt = last < 0 ? 0 : Math.min(0.1, (now - last) / 1000);
      last = now;
      // The lab can run time faster; it does so in normal-sized steps so walking speed and paths are unchanged.
      for (let i = 0; i < timeScale; i++) step(w, latest.current, dt, rng.current);
      paint();
    });
  }, [reducedMotion, walking, paint, timeScale]);

  const register = useCallback((id: CharacterId, el: HTMLElement | null) => {
    if (el) { nodes.current.set(id, el); placed.current.delete(id); place(id); } else nodes.current.delete(id);
  }, [place]);

  return { visuals, register, world, statuses: latest };
}
