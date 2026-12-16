/**
 * Camera transitions for the realistic view. Pure and deterministic: the scene feeds in elapsed time and reads back the camera.
 * An approach is an eased dolly and arc about a moving target, never longer than 2.5 seconds. Skip, Escape and reduced motion
 * take precedence: they snap straight to the end (`sampleTransition(plan, Infinity)`), and reduced motion plans zero length.
 */
import type { Vec3 } from "../layout.ts";

export const MAX_TRANSITION_MS = 2500;
/** Where the camera is, as an orbit about a target: azimuth and elevation in radians, distance in scene units. */
export type OrbitPose = { target: Vec3; azimuth: number; elevation: number; distance: number };
export type TransitionPlan = { from: OrbitPose; to: OrbitPose; durationMs: number; /** Extra pull-back at the middle of the move, as a fraction of the larger distance. */ swing: number };
export type TransitionSample = { pose: OrbitPose; done: boolean; progress: number };

export const easeInOutCubic = (t: number): number => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const TAU = Math.PI * 2;
/** The signed shortest angular difference, in (-PI, PI]. */
export function shortestAngle(from: number, to: number): number {
  let d = (to - from) % TAU;
  if (d > Math.PI) d -= TAU;
  if (d <= -Math.PI) d += TAU;
  return d;
}

export function planTransition(from: OrbitPose, to: OrbitPose, opts: { reducedMotion?: boolean } = {}): TransitionPlan {
  if (opts.reducedMotion) return { from, to, durationMs: 0, swing: 0 };
  const travel = Math.hypot(to.target.x - from.target.x, to.target.y - from.target.y, to.target.z - from.target.z);
  const arc = Math.abs(shortestAngle(from.azimuth, to.azimuth)) + Math.abs(to.elevation - from.elevation);
  const dolly = Math.abs(Math.log((to.distance + 1e-6) / (from.distance + 1e-6)));
  // Longer for bigger moves, but always between 0.9 and 2.5 seconds.
  const durationMs = Math.min(MAX_TRANSITION_MS, Math.max(900, 700 + travel * 6 + arc * 260 + dolly * 220));
  return { from, to, durationMs, swing: Math.min(0.35, 0.08 + travel / 800) };
}

export function sampleTransition(plan: TransitionPlan, elapsedMs: number): TransitionSample {
  if (plan.durationMs <= 0 || !(elapsedMs < plan.durationMs)) return { pose: plan.to, done: true, progress: 1 };
  const u = Math.max(0, elapsedMs / plan.durationMs);
  const e = easeInOutCubic(u);
  const { from, to } = plan;
  // Pull back a little in the middle of the move so the camera arcs rather than cutting straight through the scene.
  const bulge = Math.sin(Math.PI * e) * plan.swing * Math.max(from.distance, to.distance);
  return {
    done: false, progress: u,
    pose: {
      target: { x: lerp(from.target.x, to.target.x, e), y: lerp(from.target.y, to.target.y, e), z: lerp(from.target.z, to.target.z, e) },
      azimuth: from.azimuth + shortestAngle(from.azimuth, to.azimuth) * e,
      elevation: lerp(from.elevation, to.elevation, e),
      distance: lerp(from.distance, to.distance, e) + bulge,
    },
  };
}

/** Camera position for an orbit pose (Y up). */
export function poseToPosition(p: OrbitPose): Vec3 {
  const ce = Math.cos(p.elevation);
  return { x: p.target.x + p.distance * ce * Math.sin(p.azimuth), y: p.target.y + p.distance * Math.sin(p.elevation), z: p.target.z + p.distance * ce * Math.cos(p.azimuth) };
}
/** The orbit pose of a camera at `pos` looking at `target`. */
export function positionToPose(pos: Vec3, target: Vec3): OrbitPose {
  const dx = pos.x - target.x, dy = pos.y - target.y, dz = pos.z - target.z;
  const distance = Math.hypot(dx, dy, dz) || 1e-6;
  return { target, azimuth: Math.atan2(dx, dz), elevation: Math.asin(Math.max(-1, Math.min(1, dy / distance))), distance };
}
