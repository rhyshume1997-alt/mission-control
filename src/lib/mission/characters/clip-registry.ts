import { characterIds, type CharacterId } from "./manifest.ts";
import { packDirections, type PackClip, type PackDirection, type PackManifest } from "./pack-v02.ts";

/**
 * The per-character clip registry: what directional clips each character has in the animation pack, read from the
 * pack's manifest alone. The office and the Character lab ask the registry, never a list of names, so a clip the art
 * pipeline adds to a character's atlas and the manifest (for example ChatGPT's `walk_SE`) is used with no code change.
 *
 * Clip names are `<action>_<direction>` (`walk_NE`), or `<action>_front` for the legacy front-facing idle. The
 * catalogue below is what the office can use; anything else in the pack is listed as "other" and left alone.
 *
 * Pure: no browser code, so it is unit tested.
 */

/** Every action the office knows how to use, the directions it wants, and whether it loops. */
export const clipCatalogue = [
  { action: "walk", dirs: packDirections, loop: true, use: "Walking, by the direction of travel." },
  { action: "stand", dirs: packDirections, loop: false, use: "Standing still, facing the way it last walked or what it is about." },
  { action: "sit", dirs: packDirections, loop: false, use: "Sitting down once: north-east or north-west at a desk, south-west on the sofa." },
  { action: "seated", dirs: packDirections, loop: true, use: "Seated and not typing." },
  { action: "type", dirs: ["NE", "NW"], loop: true, use: "Typing, only while a recorded task of its own runs at its desk." },
  { action: "standup", dirs: packDirections, loop: false, use: "Standing up once, before walking off." },
  { action: "sleep", dirs: packDirections, loop: true, use: "Dozing at the desk after a long idle spell (simulated idle life)." },
  { action: "celebrate", dirs: packDirections, loop: false, use: "Once, when a recorded run of its own finishes." },
  { action: "frustrated", dirs: packDirections, loop: false, use: "Once, when a recorded task of its own fails or times out." },
  { action: "drink", dirs: packDirections, loop: false, use: "At the drinks cooler (simulated idle life)." },
  { action: "inspect", dirs: packDirections, loop: true, use: "Sys inspecting a genuine security incident at his desk." },
  { action: "talk", dirs: packDirections, loop: true, use: "The reviewer at the table, during a recorded review." },
  { action: "listen", dirs: packDirections, loop: true, use: "The author at the table, during a recorded review." },
  { action: "run", dirs: packDirections, loop: true, use: "Not used by the office yet." },
  { action: "turn", dirs: packDirections, loop: false, use: "Not used by the office yet (turning shows the new direction's clip)." },
  { action: "blink", dirs: packDirections, loop: false, use: "Not used by the office yet." },
] as const satisfies readonly { action: string; dirs: readonly PackDirection[]; loop: boolean; use: string }[];
export type ClipAction = (typeof clipCatalogue)[number]["action"];

export type ClipInfo = {
  name: string;
  action: string;
  /** Null for a clip without a direction (`idle_front`). */
  direction: PackDirection | null;
  frames: number;
  durationMs: number;
  fps: number;
  anchor: [number, number];
  loop: boolean;
  mirrored: boolean;
  quality: string;
  /** How the frames were made, for the lab's label. */
  method: ClipMethod;
};
/** The lab's label for how a clip's frames were made (or that there are none). */
export type ClipMethod = "original frames" | "rigged animation" | "procedural effect";
export type ClipLabel = ClipMethod | "missing";
/**
 * How a clip was made, from the pack's own words: an explicit `technique` or `method` if the art pipeline wrote one,
 * otherwise its quality and source. Procedural (a still breathing or moved by code) and rigged (layered or skeletal
 * parts) are named; anything else is original frames.
 */
export function clipMethod(c: Pick<PackClip, "quality"> & { source?: string; technique?: string; method?: string }): ClipMethod {
  const text = (c.technique ?? c.method ?? `${c.quality} ${c.source ?? ""}`).toLowerCase();
  if (/procedural/.test(text)) return "procedural effect";
  if (/rig|skelet|layer|bone|puppet/.test(text)) return "rigged animation";
  return "original frames";
}
export type CharacterClips = { atlas: string | null; clips: Record<string, ClipInfo> };
export type ClipRegistry = Record<CharacterId, CharacterClips>;

export function parseClipName(name: string): { action: string; direction: PackDirection | null } {
  const m = /^([a-z]+)_(SE|SW|NE|NW|front)$/.exec(name);
  if (!m) return { action: name, direction: null };
  return { action: m[1]!, direction: m[2] === "front" ? null : (m[2] as PackDirection) };
}

function info(name: string, c: PackClip): ClipInfo {
  const durationMs = c.durationMs.reduce((n, d) => n + d, 0);
  const { action, direction } = parseClipName(name);
  return {
    name, action, direction, frames: c.frameIds.length, durationMs,
    fps: Math.round((c.frameIds.length / (durationMs / 1000)) * 10) / 10,
    anchor: c.anchor, loop: c.loop, mirrored: c.mirrored, quality: c.quality, method: clipMethod(c),
  };
}

/** The registry for a pack manifest (or an empty one when the pack could not be read: everyone on v0.1). */
export function buildRegistry(pack: PackManifest | null): ClipRegistry {
  return Object.fromEntries(characterIds.map((id) => {
    const c = pack?.characters[id];
    const clips = Object.fromEntries(Object.entries(c?.atlas ? c.clips : {}).map(([n, clip]) => [n, info(n, clip)]));
    return [id, { atlas: c?.atlas ?? null, clips }];
  })) as ClipRegistry;
}

export const hasClip = (r: ClipRegistry | null, id: CharacterId, name: string) => !!r?.[id]?.clips[name];
/** Whether a character is driven by directional clips at all: it has an atlas and a walk clip in some direction. */
export const isDirectional = (r: ClipRegistry | null, id: CharacterId) => !!r?.[id]?.atlas && packDirections.some((d) => hasClip(r, id, `walk_${d}`));

/** One row of the lab's table: a catalogue slot, produced or not, or another clip the pack has. */
export type RegistryRow =
  | { kind: "produced"; action: string; direction: PackDirection | null; clip: ClipInfo; use: string }
  | { kind: "missing"; action: string; direction: PackDirection; use: string }
  | { kind: "other"; action: string; direction: PackDirection | null; clip: ClipInfo; use: string };

/** Every catalogue slot for a character, in catalogue order, then any other clip the pack has for it. */
export function registryRows(r: ClipRegistry, id: CharacterId): RegistryRow[] {
  const clips = r[id]?.clips ?? {};
  const rows: RegistryRow[] = [];
  for (const entry of clipCatalogue) {
    for (const d of entry.dirs) {
      const clip = clips[`${entry.action}_${d}`];
      rows.push(clip ? { kind: "produced", action: entry.action, direction: d, clip, use: entry.use } : { kind: "missing", action: entry.action, direction: d, use: entry.use });
    }
  }
  const known = new Set(clipCatalogue.flatMap((e) => e.dirs.map((d) => `${e.action}_${d}`)));
  for (const clip of Object.values(clips)) {
    if (!known.has(clip.name)) rows.push({ kind: "other", action: clip.action, direction: clip.direction, clip, use: clip.direction ? "Not used by the office yet." : "Front-facing; the office keeps v0.1 for idle." });
  }
  return rows;
}

/** How many catalogue slots a character has produced, of how many. */
export function coverage(r: ClipRegistry, id: CharacterId): { produced: number; of: number } {
  const rows = registryRows(r, id).filter((x) => x.kind !== "other");
  return { produced: rows.filter((x) => x.kind === "produced").length, of: rows.length };
}
