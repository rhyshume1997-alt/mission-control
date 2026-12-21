/**
 * The AIs as little animated characters, Sims-style: a pod with a head and two arms, bobbing as it floats, leaning into a
 * trip with its thruster lit, waving at the world it is visiting, bobbing gently while it rests at home. Pure, so every rule
 * can be tested without WebGL. The realistic view's `ambient-traffic.ts` turns a pose into instance matrices.
 *
 * Honesty. This is idle life only. Nothing here reads a record, nothing can make a character "working", and the thruster is a
 * pale blue, never the gold of real work or an Ask.
 *
 * Stillness. `still` (reduced motion, Static quality) gives the resting pose with no bob, no wave and no flame, the same every
 * frame.
 */
import type { RoamPhase } from "./ambient.ts";

export type CharacterPose = {
  /** Up and down float, as a share of the character's size. */
  bob: number;
  /** Forward lean in radians (into a trip). */
  lean: number;
  /** Sideways roll in radians (into a turn). */
  bank: number;
  /** Head turn in radians, left and right, for a view that draws the head on its own (the realistic view rides it on the pod). */
  headYaw: number;
  /** Arm angles in radians from hanging straight down; positive raises the arm out to the side. */
  armLeft: number;
  armRight: number;
  /** Thruster flame length, 0 (off) to 1 (full). */
  flame: number;
  /** Always false. A character's pose is never work. */
  working: false;
};

export const RESTING_POSE: CharacterPose = { bob: 0, lean: 0, bank: 0, headYaw: 0, armLeft: 0.25, armRight: 0.25, flame: 0, working: false };

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/** A stable phase in [0, 2π) per character, so they do not bob in step. */
function phaseOf(id: string): number {
  let h = 2166136261;
  for (let i = 0; i < id.length; i++) {
    h ^= id.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (((h >>> 0) % 100000) / 100000) * Math.PI * 2;
}

/**
 * A character's pose at time `t` (seconds) for what it is doing. `turn` is how fast its heading is swinging, in radians a
 * second (positive to the left), so it can lean into turns.
 */
export function characterPose(id: string, phase: RoamPhase, t: number, turn = 0, still = false): CharacterPose {
  if (still) return RESTING_POSE;
  const p = phaseOf(id);
  const bob = 0.07 * Math.sin(t * 2.1 + p);
  const bank = clamp(-turn * 0.35, -0.45, 0.45);
  switch (phase) {
    case "travelling":
    case "heading home":
    case "setting off": {
      // Leaning in, arms swept back, thruster lit (flickering a little).
      const flame = phase === "setting off" ? 0.6 : 0.85 + 0.15 * Math.sin(t * 23 + p);
      return { bob: bob * 0.5, lean: 0.38, bank, headYaw: 0, armLeft: -0.55, armRight: -0.55, flame, working: false };
    }
    case "visiting": {
      // A wave every few seconds with the right arm, a look about, a gentle bob.
      const cycle = (t + p) % 4.5;
      const waving = cycle < 1.6;
      const wave = waving ? 2.2 + 0.45 * Math.sin(cycle * 11) : 0.35;
      return { bob, lean: 0.05, bank: bank * 0.5, headYaw: 0.5 * Math.sin(t * 0.8 + p), armLeft: 0.3, armRight: wave, flame: 0, working: false };
    }
    case "pottering":
      // Out for a potter: an easy float, arms loose, a little look round.
      return { bob, lean: 0.1, bank: bank * 0.5, headYaw: 0.6 * Math.sin(t * 0.6 + p), armLeft: 0.35 + 0.15 * Math.sin(t * 1.7 + p), armRight: 0.35 + 0.15 * Math.sin(t * 1.7 + p + Math.PI), flame: 0.2, working: false };
    case "resting":
    default:
      // At home: slow breathing bob, arms down, looking left and right now and then.
      return { bob: bob * 0.6, lean: 0, bank: 0, headYaw: 0.7 * Math.sin(t * 0.35 + p) ** 3, armLeft: 0.25, armRight: 0.25, flame: 0, working: false };
  }
}

/**
 * Which of an AI's own animation clips (the office and desktop companion art, packs v0.2 and v0.3) plays for what it is
 * doing: standing on its ship while it flies between worlds, walking while it potters round home, its celebrate (or idle)
 * clip while it visits, and its idle or standing frame at home. Never a working clip (typing, sitting at a desk): roaming is
 * idle life.
 */
export type CrewClip = "walk" | "ride" | "visit" | "rest";
export function crewClip(phase: RoamPhase | null): CrewClip {
  switch (phase) {
    case "travelling":
    case "heading home":
    case "setting off":
      return "ride";
    case "pottering":
      return "walk";
    case "visiting":
      return "visit";
    default:
      return "rest";
  }
}

/** True while the AI is aboard its ship: flying, visiting (parked) and resting at home. Pottering, it is off on foot. */
export function aboard(phase: RoamPhase | null): boolean {
  return phase !== "pottering";
}

/** The frame of an `n`-frame looping clip at `fps`, `t` seconds in; the first frame when still. */
export function crewFrame(t: number, n: number, fps: number, still = false): number {
  if (still || n <= 1 || !(fps > 0) || !Number.isFinite(t)) return 0;
  return ((Math.floor(t * fps) % n) + n) % n;
}

/** The clip names each kind prefers, first match wins; a character with none of them draws nothing for that kind. */
export type CrewSheetKind = CrewClip | "walkLeft" | "rideLeft";
export const CREW_CLIP_NAMES: Record<CrewSheetKind, readonly string[]> = {
  walk: ["walk_SE"],
  walkLeft: ["walk_SW"],
  ride: ["stand_SE", "idle_front"],
  rideLeft: ["stand_SW"],
  visit: ["celebrate", "idle_front", "stand_SE"],
  rest: ["idle_front", "stand_SE"],
};
