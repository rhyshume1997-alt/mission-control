import { z } from "zod";
import { characterIds, type CharacterId } from "./manifest.ts";
import type { PackClip } from "./pack-v02.ts";

/**
 * Pack v0.3: rigged animation for the six characters pack v0.2 left without directional motion (ChatGPT, Gemini, Grok,
 * Qwen, Meta and Sys). Registry data only: the manifest's schema, where each atlas is, and the clip list a Character Lab
 * can show. Nothing here drives the office.
 *
 * The atlases are made by `scripts/character-rig/render.mjs` from the approved art, cut into parts and moved about
 * pivots (docs/CHARACTER-RIG-PIPELINE.md), in the same conventions as v0.2: 256 x 256 frames, ground anchor (128, 244),
 * the PixiJS atlas format with frames named "<clip>/<nn>". They live in `public/characters/v0.3/<id>/`; v0.2 and v0.1 are
 * untouched. Ozo and Claude stay in v0.2 (original frames).
 *
 * Every clip says how it was made (`kind`): "original-frames", "rigged-animation", "procedural-effect" or "missing".
 * Back views (NE, NW) of every character except Sys are `derived`: there is no approved back art, so the back of the head
 * and body is derived from the front art (see the doc). Sys's back view is rigged from his approved back turnaround.
 *
 * `asPackClips` gives a character's clips in pack v0.2's clip shape, so the v0.2 motion rules (`nextMotion`,
 * `chooseClip`, `clipFrame`) apply unchanged once the office owner chooses to load these atlases.
 */
export const PACK_V03_BASE = "/characters/v0.3/";

export const clipKinds = ["original-frames", "rigged-animation", "procedural-effect", "missing"] as const;
export type ClipKind = (typeof clipKinds)[number];

const clip = z.object({
  frameIds: z.array(z.string().regex(/^[A-Za-z_]+\/\d{2}$/)).min(1).max(64),
  durationMs: z.array(z.number().int().min(16).max(10_000)).min(1),
  fps: z.number().positive().max(120),
  loop: z.boolean(),
  kind: z.enum(clipKinds),
  quality: z.string().max(80),
  mirrored: z.boolean(),
  anchor: z.tuple([z.literal(128), z.literal(244)]),
  note: z.string().max(200),
  derived: z.boolean().optional(),
}).refine((c) => c.frameIds.length === c.durationMs.length, "one duration per frame");
const character = z.object({
  displayName: z.string(),
  status: z.string(),
  atlas: z.string().regex(/^[a-z]+\/atlas\.json$/),
  /** The isometric office's own atlas: only the clips it plays, trimmed (scripts/character-rig/office-atlas.mjs). */
  officeAtlas: z.string().regex(/^[a-z]+\/atlas-office\.json$/).optional(),
  officeClips: z.array(z.string()).optional(),
  sourceSheet: z.string().regex(/^[a-z]+\/source-3x8\.png$/),
  rig: z.string().regex(/^scripts\/character-rig\/rigs\/[a-z]+\.json$/),
  frontArt: z.string(),
  backView: z.object({ kind: z.enum(["approved-art", "derived"]), source: z.string().optional(), how: z.string().optional() }),
  clips: z.record(z.string(), clip),
  missing: z.array(z.string()),
});
export const packV03ManifestSchema = z.object({
  schemaVersion: z.literal(1),
  packVersion: z.string().startsWith("0.3"),
  frameSize: z.tuple([z.literal(256), z.literal(256)]),
  groundAnchor: z.tuple([z.literal(128), z.literal(244)]),
  characters: z.partialRecord(z.enum(characterIds), character),
});
export type PackV03Manifest = z.infer<typeof packV03ManifestSchema>;
export type PackV03Clip = z.infer<typeof clip>;

export function parsePackV03Manifest(raw: unknown): PackV03Manifest {
  const r = packV03ManifestSchema.safeParse(raw);
  if (!r.success) throw new Error(`character rig pack v0.3 manifest: ${r.error.issues[0]!.path.join(".")}: ${r.error.issues[0]!.message}`);
  return r.data;
}

/** The characters this pack animates (in the cast's order). */
export const packV03Characters = (m: PackV03Manifest): CharacterId[] => characterIds.filter((id) => !!m.characters[id]);

/** The URL of a character's atlas.json, or null if the pack does not have the character. */
export function atlasUrl(m: PackV03Manifest, id: CharacterId): string | null {
  const c = m.characters[id];
  return c ? `${PACK_V03_BASE}${c.atlas}` : null;
}

/** A character's clips in pack v0.2's shape, for the v0.2 motion rules. */
export function asPackClips(m: PackV03Manifest, id: CharacterId): Record<string, PackClip> {
  const c = m.characters[id];
  if (!c) return {};
  return Object.fromEntries(Object.entries(c.clips).map(([name, k]) => [name, { frameIds: k.frameIds, durationMs: k.durationMs, loop: k.loop, quality: k.quality, mirrored: k.mirrored, anchor: k.anchor }]));
}

/** One row of a Character Lab listing. */
export type LabClip = { character: CharacterId; clip: string; frames: number; fps: number; loop: boolean; kind: ClipKind; derived: boolean; note: string };

/** Every clip of every character, for a Character Lab: grouped by character in cast order, clips in the pack's order. */
export function labClips(m: PackV03Manifest): LabClip[] {
  return packV03Characters(m).flatMap((id) => Object.entries(m.characters[id]!.clips).map(([name, c]) => ({
    character: id, clip: name, frames: c.frameIds.length, fps: c.fps, loop: c.loop, kind: c.kind, derived: c.derived ?? false, note: c.note,
  })));
}
