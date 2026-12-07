import { z } from "zod";
import { characterIds, type CharacterId, type Heading } from "./manifest.ts";

/**
 * The owner's animation pack v0.2 (Mission Control Animation Handover v0.2), as the isometric office uses it.
 *
 * The pack is stored unchanged in `docs/art/animation-handover-v0.2/`; the runtime copies (each character's PixiJS atlas
 * and the pack's manifest) are in `public/characters/v0.2/`, byte for byte. v0.1 is untouched. Ozo and Claude have
 * directional clips (walk, stand, sit, seated, type, stand up); the others have a legacy idle only, and Sys is not in
 * the pack, so everyone but Ozo and Claude keeps the v0.1 path.
 *
 * This module is pure (no PixiJS, no browser): the manifest's schema, the clip a character should show, and the
 * heading from a path with hysteresis. It follows the pack's integration contract (its README, points 3 to 7):
 *
 * - the isometric path sets the direction (right/down SE, right/up NE, left/down SW, left/up NW), with hysteresis so a
 *   path running nearly straight up or across the screen does not flicker between two views;
 * - `walk_*` only while the position actually changes; `stand_*` on arrival;
 * - at a workstation: `sit_*` once, then `seated_*`, `type_*` only while genuine work is recorded, and `standup_*` once
 *   when the character stops being at the desk without walking off; a workstation uses the rear-facing views (NE, NW);
 * - transitions are cancelled at once when the character walks, is disconnected or leaves for the sofa;
 * - a missing clip falls back to a static frame (never a moved still pretending to walk), reported as such;
 * - reduced motion shows the static `stand_*` and `seated_*` frames only.
 *
 * No animation drives anything: a finished clip never advances a task, and the clip only follows the pose the
 * office already derives from real statuses.
 */

export const PACK_V02_BASE = "/characters/v0.2/";

const clip = z.object({
  frameIds: z.array(z.string().regex(/^[A-Za-z_]+\/\d{2}$/)).min(1).max(64),
  durationMs: z.array(z.number().int().min(16).max(10_000)).min(1),
  loop: z.boolean(),
  quality: z.string().max(80),
  mirrored: z.boolean(),
  anchor: z.tuple([z.number(), z.number()]),
  // Optional provenance, as the art pipeline writes it: where the frames came from and how they were made.
  source: z.string().max(200).optional(),
  technique: z.string().max(80).optional(),
  method: z.string().max(80).optional(),
}).refine((c) => c.frameIds.length === c.durationMs.length, "one duration per frame");
const assetPath = z.string().regex(/^characters\/[a-z]+\/[a-z0-9_./-]+$/i).refine((p) => !p.includes(".."), "no parent paths");
const packCharacter = z.object({
  displayName: z.string(),
  status: z.string(),
  atlas: assetPath.optional(),
  clips: z.record(z.string(), clip).default({}),
});
export const packManifestSchema = z.object({
  schemaVersion: z.literal(1),
  packVersion: z.string(),
  frameSize: z.tuple([z.literal(256), z.literal(256)]),
  groundAnchor: z.tuple([z.literal(128), z.literal(244)]),
  characters: z.partialRecord(z.enum(characterIds), packCharacter),
});
export type PackManifest = z.infer<typeof packManifestSchema>;
export type PackClip = z.infer<typeof clip>;

export function parsePackManifest(raw: unknown): PackManifest {
  const r = packManifestSchema.safeParse(raw);
  if (!r.success) throw new Error(`animation pack v0.2 manifest: ${r.error.issues[0]!.path.join(".")}: ${r.error.issues[0]!.message}`);
  return r.data;
}

export const packDirections = ["SE", "SW", "NE", "NW"] as const;
export type PackDirection = (typeof packDirections)[number];
export const toPackDirection = (h: Heading): PackDirection => h.toUpperCase() as PackDirection;

/** Whether the office should drive a character from the pack: it has an atlas and at least one walk clip. */
export function usesPack(m: PackManifest | null, id: CharacterId): boolean {
  const c = m?.characters[id];
  return !!c?.atlas && packDirections.some((d) => c.clips[`walk_${d}`]);
}

/**
 * Where the hands are in each pack character's typing frames (`type_NE`), in frame pixels: the rightmost solid
 * column (alpha 128 or more) and the mean row of its solid pixels, as the median over the clip's frames. Measured from
 * the atlases (pack v0.2 for Ozo and Claude, v0.3 for the others); pack-v02.test.ts measures them again so they cannot
 * drift from the art. The north-west clips are these frames mirrored.
 */
export const PACK_REACH: Partial<Record<CharacterId, [number, number]>> = {
  ozo: [210, 167], claude: [201, 163],
  // Pack v0.3 (rigged). Grok has none: his rightmost solid pixels are his headset, not a hand, so he sits at his
  // station without being moved towards the desk.
  chatgpt: [201, 164], gemini: [189, 151], qwen: [229, 162], meta: [214, 165], sys: [225, 180],
};
/** The office's desk top, in tiles above the floor (the placeholder desks in office-iso.tsx). */
export const DESK_TOP = 0.78;

// ---------------------------------------------------------------------------------------------------------------------
// Direction with hysteresis.
// ---------------------------------------------------------------------------------------------------------------------
/**
 * The heading for a screen-space movement (`dx` right, `dy` down), keeping the previous heading's east/west half when
 * the movement is nearly vertical on screen, and its north/south half when nearly horizontal, so a path along a tile
 * boundary does not flick between views. `margin` is how far from the boundary (as a share of the other component) a
 * movement must be to change that half.
 */
export function nextHeading(prev: Heading | null, dx: number, dy: number, margin = 0.35): Heading | null {
  const ax = Math.abs(dx), ay = Math.abs(dy);
  if (ax < 1e-6 && ay < 1e-6) return prev;
  const prevEw = prev ? prev[1]! : null, prevNs = prev ? prev[0]! : null;
  const ew = ax > margin * ay || !prevEw ? (dx < 0 ? "w" : "e") : prevEw;
  const ns = ay > margin * ax || !prevNs ? (dy < 0 ? "n" : "s") : prevNs;
  return `${ns}${ew}` as Heading;
}

/** Screen-space movement for a move on the floor (u along the right-hand wall, v along the left; 2:1 projection). */
export const floorDeltaToScreen = (du: number, dv: number) => ({ dx: (du - dv) / 2, dy: (du + dv) / 4 });

/** A workstation uses the rear-facing views: towards the desk, but always north-east or north-west. */
export const rearFacing = (towardsDesk: Heading | null): "NE" | "NW" => (towardsDesk === "sw" || towardsDesk === "nw" ? "NW" : "NE");

// ---------------------------------------------------------------------------------------------------------------------
// The clip to show.
// ---------------------------------------------------------------------------------------------------------------------
export type MotionKind = "walk" | "stand" | "sit" | "seated" | "type" | "standup" | "react" | "act";
/** `played`: the last reaction key already played, so a reaction plays once per real event. */
export type Motion = { kind: MotionKind; clip: string; startedAt: number; played?: string };
export type MotionInput = {
  now: number;
  /** The position changed since the last frame (the simulation moved the character). */
  moving: boolean;
  /** At its own workstation (a seated pose). */
  atDesk: boolean;
  /** Genuine active work is recorded: a live status with a task at the station (the office's "seated-typing" pose). */
  working: boolean;
  /** Heading for walking and standing. */
  heading: Heading;
  /** The view for the seat: rear-facing (north-east or north-west) at a workstation, south-west on the sofa. */
  desk: PackDirection;
  /** Not drawn from the pack at all now (on the sofa without sofa clips, absent, disconnected): any transition is dropped at once. */
  elsewhere: boolean;
  reducedMotion: boolean;
  /**
   * Seated and dozing (simulated idle life): `sleep_*` for the seat's view if the character has it, otherwise
   * `seated_*`. A front-facing `sleep` (pack v0.3) is not used at a rear-facing seat: it would turn its back on the desk.
   */
  dozing?: boolean;
  /** A reaction to a real finished or failed run, once per key: `celebrate_*` or `frustrated_*` if the character has it. */
  react?: { action: "celebrate" | "frustrated"; key: string } | null;
  /** A standing action with its own clip if the character has one (`inspect` for Sys, `drink`); otherwise it stands. */
  action?: string | null;
  /** A walk with its own clips if the character has them (`patrol` for Sys on his round); otherwise `walk_*`. */
  walkAs?: string | null;
};

/** What a clip resolves to: the clip itself, a static stand-in for a missing one, or nothing in the pack. */
export type ClipChoice =
  | { kind: "clip"; clip: string; frame: number; motion: Motion }
  | { kind: "static"; clip: string; frame: number; motion: Motion; missing: string }
  | null;

/** A clip's whole length, ms. */
export const clipMs = (c: PackClip) => c.durationMs.reduce((n, d) => n + d, 0);
const total = clipMs;
/**
 * How long the simulation keeps a character at its desk after its work ends, so `standup_*` plays before it walks off:
 * the clip's length in simulation seconds (`timeScale` simulation seconds pass per real second), at most 1.5 s of
 * real time. None with reduced motion (no transitions) or without the clip.
 */
export function standUpHold(clips: Record<string, PackClip> | undefined, desk: "NE" | "NW", timeScale: number, reducedMotion: boolean): number {
  const c = clips?.[`standup_${desk}`];
  if (!c || reducedMotion) return 0;
  return (Math.min(clipMs(c), 1500) / 1000) * Math.max(1, timeScale);
}
/** The frame of a clip `t` ms after it started: loops wrap, one-shots hold their last frame. */
export function clipFrame(c: PackClip, t: number): number {
  const sum = total(c);
  let rest = c.loop ? ((t % sum) + sum) % sum : Math.max(0, t);
  for (let i = 0; i < c.durationMs.length; i++) { rest -= c.durationMs[i]!; if (rest < 0) return i; }
  return c.durationMs.length - 1;
}

/**
 * The next motion for a pack character, from the previous one and this frame's facts. Pure: the same inputs give the
 * same answer, so the rules are unit tested.
 */
export function nextMotion(prev: Motion | null, i: MotionInput, clips: Record<string, PackClip>): Motion | null {
  const m = motionFor(prev, i, clips);
  return m && prev?.played && !m.played ? { ...m, played: prev.played } : m;
}
function motionFor(prev: Motion | null, i: MotionInput, clips: Record<string, PackClip>): Motion | null {
  if (i.elsewhere) return null;
  const start = (kind: MotionKind, name: string): Motion => (prev && prev.kind === kind && prev.clip === name ? prev : { kind, clip: name, startedAt: i.now });
  const dir = toPackDirection(i.heading);
  // An action's clip for this direction, or its one front-facing clip if that is all the pack has (pack v0.3).
  const named = (action: string): string | null => (clips[`${action}_${dir}`] ? `${action}_${dir}` : clips[action] ? action : null);
  if (i.reducedMotion) {
    // Still frames only, and no transitions.
    return i.atDesk && !i.moving ? start("seated", `seated_${i.desk}`) : start("stand", `stand_${dir}`);
  }
  // Walking cancels everything else at once.
  if (i.moving) return start("walk", i.walkAs && clips[`${i.walkAs}_${dir}`] ? `${i.walkAs}_${dir}` : `walk_${dir}`);
  const done = (m: Motion) => { const c = clips[m.clip]; return !c || i.now - m.startedAt >= total(c); };
  if (i.atDesk) {
    if (prev?.kind === "sit" && !done(prev)) return prev;
    const seatedAlready = prev && (prev.kind === "seated" || prev.kind === "type" || prev.kind === "sit");
    if (!seatedAlready) return start("sit", `sit_${i.desk}`);
    if (i.working) return start("type", `type_${i.desk}`);
    return start("seated", i.dozing && clips[`sleep_${i.desk}`] ? `sleep_${i.desk}` : `seated_${i.desk}`);
  }
  // Not at the seat and not moving: stand up once if just seated there, then stand.
  if (prev && (prev.kind === "seated" || prev.kind === "type" || prev.kind === "sit")) {
    const seat = prev.clip.slice(-2);
    return start("standup", `standup_${(packDirections as readonly string[]).includes(seat) ? seat : i.desk}`);
  }
  if (prev?.kind === "standup" && !done(prev)) return prev;
  // A reaction to a real event: its clip once, then standing; without the clip, nothing from the pack (the office
  // shows the character's existing v0.1 reaction instead).
  if (i.react && prev?.played !== i.react.key) {
    if (prev?.kind === "react" && (prev.clip === `${i.react.action}_${dir}` || prev.clip === i.react.action)) return done(prev) ? { kind: "stand", clip: `stand_${dir}`, startedAt: i.now, played: i.react.key } : prev;
    const name = named(i.react.action);
    return name ? { kind: "react", clip: name, startedAt: i.now, played: prev?.played } : null;
  }
  const act = i.action ? named(i.action) : null;
  if (act) return start("act", act);
  return start("stand", `stand_${dir}`);
}

/**
 * The frame to draw for a motion, or a static stand-in when the clip is missing (reported, never animated): the
 * standing frame for the same direction, then any standing frame.
 */
export function chooseClip(m: Motion | null, now: number, clips: Record<string, PackClip>): ClipChoice {
  if (!m) return null;
  const c = clips[m.clip];
  if (c) return { kind: "clip", clip: m.clip, frame: clipFrame(c, now - m.startedAt), motion: m };
  const dir = m.clip.slice(-2);
  const fallback = [`stand_${dir}`, `seated_${dir}`, ...packDirections.map((d) => `stand_${d}`)].find((n) => clips[n]);
  return fallback ? { kind: "static", clip: fallback, frame: 0, motion: m, missing: m.clip } : null;
}
