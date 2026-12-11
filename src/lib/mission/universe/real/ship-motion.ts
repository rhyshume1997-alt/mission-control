/**
 * Ship motion for the realistic view. Pure kinematics: it moves a ship along a curved path with acceleration, braking, a slow
 * final approach and gentle banking. It never decides WHETHER a ship travels: the caller passes `active`, which is true only
 * while a journey record backs the trip (see `shipJourney` in slice.ts). Without a record the ship is docked at home.
 *
 *  - If the record disappears mid-flight the ship brakes and goes home. It never finishes a journey that is no longer backed.
 *  - "Docked at the destination" is only ever reported while `active` and the ship has arrived.
 *  - There is no progress figure and no ETA anywhere: the position along the path is drawing, not a measure of work done.
 *  - Reduced motion and Static (`allowMotion: false`) hold still: a recorded journey is parked mid-route (never shown arrived), an idle ship sits at home.
 */
import type { Vec3 } from "../layout.ts";

export type ShipPath = { a: Vec3; b: Vec3; c: Vec3; length: number; table: number[] };
export type MotionParams = { vMax: number; accel: number; decel: number; dockRange: number; vDock: number; maxBank: number; bankGain: number; bankRate: number };
export const DEFAULT_MOTION: MotionParams = { vMax: 16, accel: 4.5, decel: 5.5, dockRange: 9, vDock: 1.1, maxBank: 0.38, bankGain: 0.9, bankRate: 1.6 };
export type Phase = "docked" | "departing" | "cruise" | "braking" | "docking" | "holding" | "returning";
export type MotionState = {
  /** Distance travelled along the path, 0 at home and `path.length` at the destination. */
  s: number;
  /** Signed speed along the path. */
  v: number;
  bank: number;
  phase: Phase;
  /** True only while accelerating along the direction of travel. Exhaust is drawn only then. */
  thrusting: boolean;
  /** True on the final approach to the destination (lights on), only while a record is active. */
  docking: boolean;
  dockedAt: "home" | "destination" | null;
  /** +1 when the nose points along the path, -1 when it flies back. */
  facing: 1 | -1;
};
export type MotionPose = { pos: Vec3; heading: Vec3; up: Vec3; bank: number };

const sub = (p: Vec3, q: Vec3): Vec3 => ({ x: p.x - q.x, y: p.y - q.y, z: p.z - q.z });
const len = (p: Vec3) => Math.hypot(p.x, p.y, p.z);
const norm = (p: Vec3): Vec3 => { const l = len(p) || 1; return { x: p.x / l, y: p.y / l, z: p.z / l }; };
const bez = (p: ShipPath, t: number): Vec3 => {
  const u = 1 - t;
  return { x: u * u * p.a.x + 2 * u * t * p.c.x + t * t * p.b.x, y: u * u * p.a.y + 2 * u * t * p.c.y + t * t * p.b.y, z: u * u * p.a.z + 2 * u * t * p.c.z + t * t * p.b.z };
};
const bezD = (p: ShipPath, t: number): Vec3 => ({ x: 2 * (1 - t) * (p.c.x - p.a.x) + 2 * t * (p.b.x - p.c.x), y: 2 * (1 - t) * (p.c.y - p.a.y) + 2 * t * (p.b.y - p.c.y), z: 2 * (1 - t) * (p.c.z - p.a.z) + 2 * t * (p.b.z - p.c.z) });
const bezDD = (p: ShipPath): Vec3 => ({ x: 2 * (p.b.x - 2 * p.c.x + p.a.x), y: 2 * (p.b.y - 2 * p.c.y + p.a.y), z: 2 * (p.b.z - 2 * p.c.z + p.a.z) });

/** A shallow arc from `from` to `to`: bowed sideways and lifted, so the ship turns (and banks) rather than flying straight. */
export function makePath(from: Vec3, to: Vec3, bow = 0.2, lift = 0.1): ShipPath {
  const d = sub(to, from);
  const dist = len(d) || 1e-6;
  const side = norm({ x: -d.z, y: 0, z: d.x });
  const mid = { x: (from.x + to.x) / 2, y: (from.y + to.y) / 2, z: (from.z + to.z) / 2 };
  const c = { x: mid.x + side.x * dist * bow, y: mid.y + dist * lift, z: mid.z + side.z * dist * bow };
  const path: ShipPath = { a: from, b: to, c, length: 0, table: [] };
  const N = 64;
  let acc = 0, prev = from;
  path.table.push(0);
  for (let i = 1; i <= N; i++) { const q = bez(path, i / N); acc += len(sub(q, prev)); path.table.push(acc); prev = q; }
  path.length = acc;
  return path;
}
const tAt = (p: ShipPath, s: number): number => {
  const n = p.table.length - 1;
  if (s <= 0) return 0;
  if (s >= p.length) return 1;
  let lo = 0, hi = n;
  while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (p.table[mid]! <= s) lo = mid; else hi = mid; }
  const seg = p.table[hi]! - p.table[lo]!;
  return (lo + (seg > 0 ? (s - p.table[lo]!) / seg : 0)) / n;
};
/** Signed turn rate about the vertical axis per unit length (positive turns left, seen from above). */
export function pathCurvature(p: ShipPath, s: number): number {
  const t = tAt(p, s);
  const d = bezD(p, t), dd = bezDD(p);
  const den = Math.pow(d.x * d.x + d.z * d.z, 1.5) || 1;
  return (d.z * dd.x - d.x * dd.z) / den;
}
export const pathPosition = (p: ShipPath, s: number): Vec3 => bez(p, tAt(p, s));
export const pathTangent = (p: ShipPath, s: number): Vec3 => norm(bezD(p, tAt(p, s)));

export const initialMotion = (): MotionState => ({ s: 0, v: 0, bank: 0, phase: "docked", thrusting: false, docking: false, dockedAt: "home", facing: 1 });

export function stepMotion(state: MotionState, path: ShipPath, input: { active: boolean; allowMotion: boolean }, dtSec: number, params: MotionParams = DEFAULT_MOTION): MotionState {
  const L = path.length;
  const target = input.active ? L : 0;
  if (!input.allowMotion) {
    // Still, not moving: a journey in progress is parked mid-route (it has NOT arrived, so it is never shown docked at the
    // destination), and an idle ship sits at its home dock. The mid-route spot is a drawing choice, not progress.
    return { s: input.active ? L / 2 : 0, v: 0, bank: 0, phase: input.active ? "holding" : "docked", thrusting: false, docking: false, dockedAt: input.active ? null : "home", facing: 1 };
  }
  const dt = Math.max(0, Math.min(dtSec, 0.1));
  const remaining = Math.abs(target - state.s);
  const dir = target >= state.s ? 1 : -1;
  // The braking curve: the fastest speed from which the ship can still stop in `remaining` at the braking rate. The last
  // stretch is a slow, controlled approach.
  const aBrake = params.decel * 0.8; // a margin, so the controller can always follow the curve
  const vEnter = params.vDock + 0.12; // the speed on entering the final approach
  let vWant = Math.min(params.vMax, Math.sqrt(vEnter * vEnter + 2 * aBrake * Math.max(0, remaining - params.dockRange)));
  if (remaining < params.dockRange) vWant = Math.min(vEnter * (remaining / params.dockRange) + 0.12, Math.sqrt(2 * aBrake * remaining));
  const vTarget = remaining < 1e-4 ? 0 : dir * vWant;
  const speeding = Math.abs(vTarget) > Math.abs(state.v) && Math.sign(vTarget) === (state.v === 0 ? Math.sign(vTarget) : Math.sign(state.v));
  const rate = speeding ? params.accel : params.decel;
  const dv = Math.max(-rate * dt, Math.min(rate * dt, vTarget - state.v));
  let v = state.v + dv;
  let s = state.s + v * dt;
  // Never overshoot the target, and never leave the path.
  if ((dir > 0 && s >= target) || (dir < 0 && s <= target)) { s = target; v = 0; }
  s = Math.max(0, Math.min(L, s));
  const arrived = Math.abs(target - s) < 1e-3 && Math.abs(v) < 0.02;
  if (arrived) { s = target; v = 0; }
  const thrusting = !arrived && Math.abs(v) > Math.abs(state.v) + 1e-6 && Math.sign(v) === dir;
  const moveDir: 1 | -1 = Math.abs(v) > 0.05 ? (v > 0 ? 1 : -1) : (arrived && input.active ? 1 : arrived ? 1 : state.facing);
  // Banking follows the lateral acceleration in the turn, smoothed and bounded.
  const lateral = pathCurvature(path, s) * v * Math.abs(v);
  const bankTarget = Math.max(-params.maxBank, Math.min(params.maxBank, lateral * params.bankGain * 6));
  const bank = state.bank + Math.max(-params.bankRate * dt, Math.min(params.bankRate * dt, bankTarget - state.bank));
  const remainingNow = Math.abs(L - s);
  let phase: Phase;
  if (arrived) phase = input.active ? "holding" : "docked";
  else if (!input.active) phase = "returning";
  else if (remainingNow < params.dockRange) phase = "docking";
  else if (thrusting) phase = "departing";
  else if (Math.abs(v) >= params.vMax * 0.97) phase = "cruise";
  else phase = "braking";
  const docking = input.active && (phase === "docking" || phase === "holding");
  // The slow final approach uses small reaction jets, which are not drawn as main-engine exhaust.
  return { s, v, bank: arrived ? 0 : bank, phase, thrusting: thrusting && phase !== "docking", docking, dockedAt: arrived ? (input.active ? "destination" : "home") : null, facing: moveDir };
}

/** Position, nose direction and banked up vector for a state. */
export function poseAt(path: ShipPath, st: MotionState): MotionPose {
  const t = pathTangent(path, st.s);
  const heading = st.facing === 1 ? t : { x: -t.x, y: -t.y, z: -t.z };
  // Up banked about the heading: rotate world up by `bank` around the nose axis.
  const c = Math.cos(st.bank), sn = Math.sin(st.bank);
  const up0 = { x: 0, y: 1, z: 0 };
  const dotUH = up0.x * heading.x + up0.y * heading.y + up0.z * heading.z;
  const proj = norm({ x: up0.x - heading.x * dotUH, y: up0.y - heading.y * dotUH, z: up0.z - heading.z * dotUH });
  const right = { x: heading.y * proj.z - heading.z * proj.y, y: heading.z * proj.x - heading.x * proj.z, z: heading.x * proj.y - heading.y * proj.x };
  const up = { x: proj.x * c + right.x * sn, y: proj.y * c + right.y * sn, z: proj.z * c + right.z * sn };
  return { pos: pathPosition(path, st.s), heading, up, bank: st.bank };
}
