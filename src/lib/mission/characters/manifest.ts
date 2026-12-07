import { z } from "zod";

/**
 * The character manifest. The served file (`/characters/v0.1/manifest.json`) is authoritative: it is fetched at run time
 * and validated here, so a sprite sheet can be replaced, or a dedicated animation added for any state, by editing that
 * file and adding images, with no code change.
 *
 * A dedicated animation goes under `characters.<id>.states.<state>` with the same shape as `idle`. When present, it is
 * used instead of the procedural fallback for that state.
 *
 * For the isometric office a state can also hold directional strips, `states.<state>.directions.se` and `.ne`: the two
 * drawn views, south-east (three-quarter front) and north-east (three-quarter back), both facing the viewer's right.
 * South-west and north-west are those mirrored, so they are never listed. A state may have directional strips only;
 * the flat office and the lab's cards then keep their fallback for it. Strips are made by `scripts/character-frames.mjs`
 * (docs/ASSET-PIPELINE.md).
 */
export const CHARACTER_BASE = "/characters/v0.1/";
export const characterIds = ["ozo", "claude", "chatgpt", "gemini", "qwen", "meta", "grok", "sys"] as const;
export type CharacterId = (typeof characterIds)[number];
export const stateIds = ["idle", "blink", "walk", "run", "sit", "sleep", "wake", "think", "type", "read", "research", "draw", "build", "review", "pass", "receive", "task", "celebrate", "frustrated", "mistake", "confused", "wait", "wave"] as const;
export type CharacterState = (typeof stateIds)[number];
export const motionIds = ["breathe", "blink", "step", "sleep", "wake", "think", "work", "read", "handoff", "celebrate", "shake", "wait", "wave"] as const;
export type Motion = (typeof motionIds)[number];

/** A relative asset path inside the pack: no scheme, no leading slash, no parent references. */
const assetPath = z.string().max(200).regex(/^[a-z0-9][a-z0-9._/-]*\.(png|webp)$/i).refine((p) => !p.includes(".."), "no parent paths");
const animationShape = {
  frames: z.number().int().min(1).max(64),
  frameSize: z.tuple([z.number().int().min(16).max(1024), z.number().int().min(16).max(1024)]),
  durationMs: z.array(z.number().int().min(16).max(10_000)).min(1).max(64),
  loop: z.boolean(),
  sheet: assetPath,
  preview: assetPath.optional(),
  kind: z.string().max(60).optional(),
};
const animation = z.object(animationShape).refine((a) => a.durationMs.length === a.frames, "one duration per frame");
export type Animation = z.infer<typeof animation>;

/** The two drawn isometric views. West-facing views are these mirrored. */
export const isoDirections = ["se", "ne"] as const;
export type IsoDirection = (typeof isoDirections)[number];
const directions = z.partialRecord(z.enum(isoDirections), animation);
/**
 * A state's frames: its own animation (as before), directional strips, or both. Only `se` and `ne` are accepted as
 * directions; a south-west or north-west strip is refused, since those views are mirrors.
 */
const stateEntry = z.object({
  frames: animationShape.frames.optional(),
  frameSize: animationShape.frameSize.optional(),
  durationMs: animationShape.durationMs.optional(),
  loop: animationShape.loop.optional(),
  sheet: animationShape.sheet.optional(),
  preview: animationShape.preview,
  kind: animationShape.kind,
  directions: directions.optional(),
}).superRefine((s, ctx) => {
  const own = [s.frames, s.frameSize, s.durationMs, s.loop, s.sheet];
  const some = own.some((v) => v !== undefined), all = own.every((v) => v !== undefined);
  if (some && !all) ctx.addIssue({ code: "custom", message: "a state's own animation needs frames, frameSize, durationMs, loop and sheet" });
  if (all && s.durationMs!.length !== s.frames) ctx.addIssue({ code: "custom", message: "one duration per frame" });
  const dirs = Object.values(s.directions ?? {});
  if (!all && !dirs.length) ctx.addIssue({ code: "custom", message: "a state needs its own animation or at least one direction" });
  const size = (all ? s.frameSize : dirs[0]?.frameSize)?.join("×");
  if (dirs.some((d) => d!.frameSize.join("×") !== size)) ctx.addIssue({ code: "custom", message: "every strip of a state must use the same frame size" });
});
export type StateEntry = z.infer<typeof stateEntry>;
/** A state entry's own (non-directional) animation, or null when it has only directional strips. */
export function ownAnimation(e: StateEntry | undefined): Animation | null {
  return e && e.frames !== undefined && e.frameSize && e.durationMs && e.loop !== undefined && e.sheet
    ? { frames: e.frames, frameSize: e.frameSize, durationMs: e.durationMs, loop: e.loop, sheet: e.sheet, ...(e.preview ? { preview: e.preview } : {}), ...(e.kind ? { kind: e.kind } : {}) }
    : null;
}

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
  /** Dedicated frame animations per state, and directional strips for the isometric office. */
  states: z.partialRecord(z.enum(stateIds), stateEntry).optional(),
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
  const dedicated = ownAnimation(c.states?.[state]);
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

/** Screen heading in the isometric office (see `isoHeading` in office-iso.ts). */
export type Heading = "se" | "sw" | "ne" | "nw";
/** Which drawn view a heading uses, and whether it is mirrored: west-facing headings are the east views mirrored. */
export const directionFor = (h: Heading): { direction: IsoDirection; flip: boolean } => ({ direction: h === "ne" || h === "nw" ? "ne" : "se", flip: h === "sw" || h === "nw" });

export type IsoVisual = { visual: Visual; flip: boolean; direction: IsoDirection | null; exact: boolean };
/**
 * What the isometric office draws for a character in a state, heading one way:
 * 1. the state's strip for that direction, mirrored for west-facing headings;
 * 2. otherwise the state's other drawn direction (real frames, the nearest view);
 * 3. otherwise exactly what `resolveVisual` gives (the state's own animation, the still or the nearest key pose, and
 *    "frames-missing" for a walk), mirrored for west-facing headings as before. Never a faked animation.
 * Reduced motion always gives the still.
 */
export function resolveIsoVisual(m: CharacterManifest, id: CharacterId, state: CharacterState, heading: Heading, o: VisualOptions): IsoVisual {
  const want = directionFor(heading);
  const dirs = o.reducedMotion ? undefined : m.characters[id]!.states?.[state]?.directions;
  const exact = dirs?.[want.direction];
  if (exact) return { visual: { kind: "strip", animation: exact, quality: "dedicated" }, flip: want.flip, direction: want.direction, exact: true };
  const other = dirs?.[want.direction === "se" ? "ne" : "se"];
  if (other) return { visual: { kind: "strip", animation: other, quality: "dedicated" }, flip: want.flip, direction: want.direction === "se" ? "ne" : "se", exact: false };
  return { visual: resolveVisual(m, id, state, o), flip: want.flip, direction: null, exact: false };
}

/** For the lab: which isometric directions have frames for a state, in words. */
export function directionSummary(m: CharacterManifest, id: CharacterId, state: CharacterState): string {
  const dirs = m.characters[id]!.states?.[state]?.directions ?? {};
  const name = { se: "south-east", ne: "north-east" } as const;
  const parts = isoDirections.map((d) => (dirs[d] ? `${name[d]} ${dirs[d]!.frames} frames` : `${name[d]} frames missing`));
  const kinds = [...new Set(isoDirections.map((d) => dirs[d]?.kind).filter(Boolean))];
  return `Isometric: ${parts.join(", ")}${kinds.length ? ` (${kinds.join("; ")})` : ""}. West-facing views are mirrors.`;
}
