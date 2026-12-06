import { z } from "zod";

/**
 * The character manifest. The served file (`/characters/v0.1/manifest.json`) is authoritative: it is fetched at run time
 * and validated here, so a sprite sheet can be replaced, or a dedicated animation added for any state, by editing that
 * file and adding images, with no code change.
 *
 * A dedicated animation goes under `characters.<id>.states.<state>` with the same shape as `idle`. When present, it is
 * used instead of the procedural fallback for that state.
 */
export const CHARACTER_BASE = "/characters/v0.1/";
export const characterIds = ["ozo", "claude", "chatgpt", "gemini", "qwen", "meta", "grok", "sys"] as const;
export type CharacterId = (typeof characterIds)[number];
export const stateIds = ["idle", "blink", "walk", "run", "sleep", "wake", "think", "type", "read", "research", "draw", "build", "review", "pass", "receive", "task", "celebrate", "frustrated", "mistake", "confused", "wait", "wave"] as const;
export type CharacterState = (typeof stateIds)[number];
export const motionIds = ["breathe", "blink", "step", "sleep", "wake", "think", "work", "read", "handoff", "celebrate", "shake", "wait", "wave"] as const;
export type Motion = (typeof motionIds)[number];

/** A relative asset path inside the pack: no scheme, no leading slash, no parent references. */
const assetPath = z.string().max(200).regex(/^[a-z0-9][a-z0-9._/-]*\.(png|webp)$/i).refine((p) => !p.includes(".."), "no parent paths");
const animation = z.object({
  frames: z.number().int().min(1).max(64),
  frameSize: z.tuple([z.number().int().min(16).max(1024), z.number().int().min(16).max(1024)]),
  durationMs: z.array(z.number().int().min(16).max(10_000)).min(1).max(64),
  loop: z.boolean(),
  sheet: assetPath,
  preview: assetPath.optional(),
  kind: z.string().max(60).optional(),
}).refine((a) => a.durationMs.length === a.frames, "one duration per frame");
export type Animation = z.infer<typeof animation>;

const character = z.object({
  name: z.string().min(1).max(40),
  colour: z.string().regex(/^#[0-9a-fA-F]{6}$/),
  role: z.string().max(60),
  scale: z.number().min(0.5).max(1.5),
  still: assetPath,
  reference: z.string().max(200).optional(),
  idle: animation,
  alternateIdleTest: animation.nullable().optional(),
  designStatus: z.string().max(120),
  poseOverrides: z.partialRecord(z.enum(stateIds), assetPath).optional(),
  poseOverrideQuality: z.string().max(300).optional(),
  /** Dedicated frame animations per state. Empty in v0.1; this is where future sheets go. */
  states: z.partialRecord(z.enum(stateIds), animation).optional(),
});
export type CharacterSpec = z.infer<typeof character>;

const stateSpec = z.object({ motion: z.enum(motionIds), durationMs: z.number().int().min(50).max(20_000), loop: z.boolean(), meaning: z.string().max(80), quality: z.string().max(120) });
export type StateSpec = z.infer<typeof stateSpec>;

export const manifestSchema = z.object({
  version: z.string().regex(/^\d+\.\d+\.\d+$/),
  frameSize: z.tuple([z.number().int(), z.number().int()]),
  groundAnchor: z.tuple([z.number().int(), z.number().int()]),
  characters: z.record(z.string(), character).refine((c) => characterIds.every((id) => id in c), "all eight characters are required"),
  states: z.record(z.string(), stateSpec).refine((s) => stateIds.every((id) => id in s), "all states are required"),
  notes: z.array(z.string().max(600)).max(20).default([]),
});
export type CharacterManifest = z.infer<typeof manifestSchema>;

export function parseManifest(raw: unknown): CharacterManifest {
  return manifestSchema.parse(raw);
}

/** Server and task words mapped to a visual state. Unknown words fall back to idle. */
const aliases: Record<string, CharacterState> = {
  offline: "sleep", disconnected: "sleep", queued: "wait", awaiting_approval: "wait", blocked: "wait", planning: "think", running: "type", executing: "type",
  working: "type", reviewing: "review", researching: "research", building: "build", reading: "read", drawing: "draw", success: "celebrate", completed: "celebrate",
  succeeded: "celebrate", error: "frustrated", failed: "frustrated", timed_out: "frustrated", moving: "walk", assigned: "task", cancelled: "idle", ready: "idle", inactive: "idle",
};
export const resolveState = (state: string): CharacterState => ((stateIds as readonly string[]).includes(state) ? (state as CharacterState) : aliases[state] ?? "idle");

export type VisualOptions = { reducedMotion: boolean; idleSource?: "default" | "alternate" | "still"; experimentalPoses?: boolean; preferStrip?: boolean };
/**
 * What to draw for a character in a state:
 * - `strip`: a frame animation played from its sheet with its own frame durations;
 * - `image`: a single image (a still, a key pose or an animated WebP preview) with an optional procedural motion.
 * `quality` says honestly which it is, for the lab.
 */
export type Visual =
  | { kind: "strip"; animation: Animation; quality: "dedicated" | "idle-loop" }
  | { kind: "image"; src: string; motion: Motion | null; quality: "dedicated-preview" | "key-pose" | "procedural" | "still" | "frames-missing" };

export function resolveVisual(m: CharacterManifest, id: CharacterId, state: CharacterState, o: VisualOptions): Visual {
  const c = m.characters[id]!;
  const spec = m.states[state]!;
  if (o.reducedMotion) {
    const pose = o.experimentalPoses ? c.poseOverrides?.[state] : undefined;
    return { kind: "image", src: pose ?? c.still, motion: null, quality: pose ? "key-pose" : "still" };
  }
  const dedicated = c.states?.[state];
  if (dedicated) return { kind: "strip", animation: dedicated, quality: "dedicated" };
  // No walk frames: the still is moved along its path as it is. A bouncing or tilting still is not a walk and is never
  // shown as one (owner's rule, 6 December 2026).
  if (state === "walk" || state === "run") return { kind: "image", src: c.still, motion: null, quality: "frames-missing" };
  if (state === "idle" && o.idleSource !== "still") {
    const idle = o.idleSource === "alternate" && c.alternateIdleTest ? c.alternateIdleTest : c.idle;
    if (o.preferStrip) return { kind: "strip", animation: idle, quality: "idle-loop" };
    if (idle.preview) return { kind: "image", src: idle.preview, motion: null, quality: "dedicated-preview" };
    return { kind: "strip", animation: idle, quality: "idle-loop" };
  }
  const pose = o.experimentalPoses ? c.poseOverrides?.[state] : undefined;
  if (state === "idle") return { kind: "image", src: c.still, motion: "breathe", quality: "still" };
  return { kind: "image", src: pose ?? c.still, motion: spec.motion, quality: pose ? "key-pose" : "procedural" };
}

/** The frame showing at `elapsed` ms, using each frame's own duration. A non-looping strip holds its last frame. */
export function frameAt(a: Animation, elapsed: number): number {
  const total = a.durationMs.reduce((s, d) => s + d, 0);
  if (total <= 0) return 0;
  let t = a.loop ? ((elapsed % total) + total) % total : Math.min(Math.max(0, elapsed), total - 1);
  for (let i = 0; i < a.durationMs.length; i++) {
    if (t < a.durationMs[i]!) return i;
    t -= a.durationMs[i]!;
  }
  return a.frames - 1;
}
