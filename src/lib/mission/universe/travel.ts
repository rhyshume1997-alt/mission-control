/**
 * Character travel. A character sits at home and moves only because a real record says so:
 *  - a running task of its own that has a project (the host's own `params.project`) sends it to that project;
 *  - otherwise a running task with a worker lease sends it to the machine holding the lease;
 *  - a recorded review in progress sends the reviewer to the author's world.
 * When the record ends (the task finishes, the lease ends, the review closes) the destination is null and the character
 * goes home. Nothing here invents a journey, and idle characters are marked decorative so they never read as work.
 */
import type { CharacterId } from "../characters/manifest.ts";
import type { UniverseFacts, UniverseGraph } from "./model.ts";
import { resolveProject, routeCharacter } from "./model.ts";
import type { Placement, Vec3 } from "./layout.ts";

export type Activity = "working" | "waiting" | "decorative-idle" | "away";
export type TravelPlan = {
  character: CharacterId;
  home: string;
  /** The node it is travelling to, or null when no real record sends it anywhere. */
  destination: string | null;
  activity: Activity;
  /** The task or review that justifies the journey, or null. */
  recordId: string | null;
  reason: string;
  /** True when the record is simulated or a fixture: the journey is a demonstration, not real work. */
  demo: boolean;
};

export function planTravel(graph: UniverseGraph, facts: Pick<UniverseFacts, "office" | "overview" | "viewer">): TravelPlan[] {
  const office = facts.viewer.role === "operator" ? facts.office : null;
  const nodeIds = new Set(graph.nodes.map((n) => n.id));
  const plans: TravelPlan[] = [];
  const demo = graph.provenance !== "real";
  const tag = (s: string) => (demo ? `Demonstration (not real work): ${s}` : s);
  for (const status of graph.statuses) {
    const home = `agent:${status.id}`;
    if (!nodeIds.has(home)) continue;
    const base: TravelPlan = { character: status.id, home, destination: null, activity: "decorative-idle", recordId: null, reason: "Idle at home. This is decoration, not work.", demo: false };
    if (status.presence === "live" && status.state === "wait") { plans.push({ ...base, activity: "waiting", recordId: status.taskId, reason: tag(status.reason), demo }); continue; }
    if (status.presence !== "live" || !office) { plans.push(base); continue; }

    // A recorded review: the reviewer goes to the author.
    if (status.state === "review" && status.partner && nodeIds.has(`agent:${status.partner}`)) {
      plans.push({ character: status.id, home, destination: `agent:${status.partner}`, activity: "away", recordId: status.taskId, reason: tag(status.reason), demo });
      continue;
    }
    const task = status.taskId ? office.tasks.find((t) => t.id === status.taskId && t.state === "running" && routeCharacter(t) === status.id) : undefined;
    if (!task) { plans.push(status.state === "think" ? { ...base, activity: "working", reason: tag(status.reason), demo } : base); continue; }
    const working: TravelPlan = { ...base, activity: "working", recordId: task.id, reason: tag(status.reason), demo };
    // Project first, then the machine holding the lease.
    const key = office.taskProjects?.[task.id];
    const hit = resolveProject(graph.projects, key);
    if (hit && "ambiguous" in hit) { plans.push({ ...working, reason: tag(`${task.title}. Destination not verified: more than one project matches "${key}".`) }); continue; }
    const project = hit && "node" in hit ? graph.nodes.find((n) => n.id === hit.node) : undefined;
    if (project) { plans.push({ ...working, destination: project.id, activity: "away", reason: tag(`Working on ${project.label}: ${task.title}`) }); continue; }
    const worker = facts.overview?.workerActivity.workers.find((w) => w.leases.some((l) => l.taskId === task.id));
    const machine = worker ? graph.nodes.find((n) => n.serviceIds.includes(`worker:${worker.id}`)) : undefined;
    if (machine) { plans.push({ ...working, destination: machine.id, activity: "away", reason: tag(`Running on ${machine.label}: ${task.title}`) }); continue; }
    plans.push(working);
  }
  return plans;
}

/** Where a character stands to visit a world: just off its surface, on the side facing home. */
export function visitPoint(home: Vec3, target: Placement): Vec3 {
  const dx = home.x - target.pos.x, dz = home.z - target.pos.z;
  const d = Math.hypot(dx, dz) || 1;
  const r = target.radius + 2.2;
  return { x: target.pos.x + (dx / d) * r, y: target.pos.y + target.radius * 0.6, z: target.pos.z + (dz / d) * r };
}
export const homePoint = (p: Placement): Vec3 => ({ x: p.pos.x + p.radius * 0.5, y: p.pos.y + p.radius + 1.6, z: p.pos.z + p.radius * 0.9 });

export type Walker = { pos: Vec3; phase: "home" | "outbound" | "there" | "returning" };
/** Moves a walker toward where its plan says it should be. With no destination it walks home. Speed is units a second. */
export function stepWalker(w: Walker, home: Vec3, destination: Vec3 | null, dtSec: number, speed = 14): Walker {
  const goal = destination ?? home;
  const dx = goal.x - w.pos.x, dy = goal.y - w.pos.y, dz = goal.z - w.pos.z;
  const dist = Math.hypot(dx, dy, dz);
  const step = speed * dtSec;
  if (dist <= step || dist < 0.05) return { pos: { ...goal }, phase: destination ? "there" : "home" };
  const k = step / dist;
  return { pos: { x: w.pos.x + dx * k, y: w.pos.y + dy * k, z: w.pos.z + dz * k }, phase: destination ? "outbound" : "returning" };
}
