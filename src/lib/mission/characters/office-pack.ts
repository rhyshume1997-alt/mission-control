import { characterIds, type CharacterId } from "./manifest.ts";
import { PACK_V02_BASE, usesPack, type PackClip, type PackManifest } from "./pack-v02.ts";
import { PACK_V03_BASE, asPackClips, type ClipKind, type PackV03Manifest } from "./pack-v03.ts";

/**
 * Which animation pack draws each character in the isometric office and the Character lab, from the packs' manifests
 * alone. Pack v0.2 (original frames) wins for any character it animates (Ozo and Claude today); pack v0.3 (rigged
 * animation) draws any other character it has with a walk clip (ChatGPT, Gemini, Grok, Qwen, Meta and Sys today);
 * everyone else keeps v0.1. The standard DOM office, which is also the isometric office's fallback, uses neither.
 *
 * Clips keep their pack's names. Pack v0.3 has some clips without a direction (`celebrate`, `talk`, `listen`, `sleep`,
 * `inspect`, `blink`, all front-facing), and Sys's `patrol_*` walk; `nextMotion` (pack-v02.ts) uses the directional
 * name when there is one, and the plain name otherwise.
 *
 * Pure: no browser code, so it is unit tested.
 */
export type PackSource = "v0.2" | "v0.3";
export type OfficeCharacterPack = {
  source: PackSource;
  /**
   * The office draws the character from this pack (it has a walk clip). False for a pack v0.2 atlas with only a
   * front-facing idle, which the Character lab lists but the office leaves on v0.1.
   */
  drives: boolean;
  /** The full atlas.json's URL: every clip, for the Character lab. */
  atlasUrl: string;
  /**
   * What the isometric office loads: a trimmed atlas with only the clips it plays (`officeClips`), a fraction of the
   * memory. Without a separate one (pack v0.2, or a manifest that predates it) it is the full atlas.
   */
  officeAtlasUrl: string;
  /** The clips the office can play from `officeAtlasUrl`. */
  officeClips: Record<string, PackClip>;
  clips: Record<string, PackClip>;
  /** How each clip was made, in the pack's own words where it says (v0.3), otherwise from its provenance (v0.2). */
  kinds: Record<string, ClipKind | null>;
  /** Clips whose view is derived rather than drawn from approved art (v0.3's back views for all but Sys). */
  derived: Record<string, boolean>;
  /** The pack's note on each clip, if any. */
  notes: Record<string, string>;
};
export type OfficePack = Partial<Record<CharacterId, OfficeCharacterPack>>;

/**
 * The office's pack for each character: v0.2 if it animates the character, else v0.3 if it does, else none (v0.1; a v0.2
 * atlas with only a front-facing idle is still listed, with `drives` false).
 */
export function combinePacks(v02: PackManifest | null, v03: PackV03Manifest | null): OfficePack {
  const out: OfficePack = {};
  for (const id of characterIds) {
    const a = v02?.characters[id];
    if (a?.atlas && usesPack(v02, id)) {
      out[id] = v02Entry(a.atlas, a.clips, true);
      continue;
    }
    const b = v03?.characters[id];
    const clips = b ? asPackClips(v03!, id) : {};
    if (!b || !Object.keys(clips).some((n) => /^walk_(SE|SW|NE|NW)$/.test(n))) {
      if (a?.atlas) out[id] = v02Entry(a.atlas, a.clips, false);
      continue;
    }
    out[id] = {
      source: "v0.3",
      drives: true,
      atlasUrl: `${PACK_V03_BASE}${b.atlas}`,
      officeAtlasUrl: `${PACK_V03_BASE}${b.officeAtlas ?? b.atlas}`,
      officeClips: b.officeAtlas && b.officeClips ? Object.fromEntries(b.officeClips.filter((n) => clips[n]).map((n) => [n, clips[n]!])) : clips,
      clips,
      kinds: Object.fromEntries(Object.entries(b.clips).map(([n, c]) => [n, c.kind])),
      derived: Object.fromEntries(Object.entries(b.clips).map(([n, c]) => [n, c.derived ?? false])),
      notes: Object.fromEntries(Object.entries(b.clips).map(([n, c]) => [n, c.note])),
    };
  }
  return out;
}

const v02Entry = (atlas: string, clips: Record<string, PackClip>, drives: boolean): OfficeCharacterPack => ({
  source: "v0.2", drives, atlasUrl: `${PACK_V02_BASE}${atlas}`, officeAtlasUrl: `${PACK_V02_BASE}${atlas}`, officeClips: clips, clips, kinds: Object.fromEntries(Object.keys(clips).map((n) => [n, null])), derived: {}, notes: {},
});
