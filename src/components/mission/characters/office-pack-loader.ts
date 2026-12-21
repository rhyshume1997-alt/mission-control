import { PACK_V02_BASE, parsePackManifest, type PackManifest } from "@/lib/mission/characters/pack-v02";
import { PACK_V03_BASE, parsePackV03Manifest, type PackV03Manifest } from "@/lib/mission/characters/pack-v03";
import { combinePacks, type OfficePack } from "@/lib/mission/characters/office-pack";

export type LoadedPacks = { v02: PackManifest | null; v03: PackV03Manifest | null; office: OfficePack };

async function read<T>(url: string, parse: (raw: unknown) => T): Promise<T | null> {
  try {
    const res = await fetch(url);
    return res.ok ? parse(await res.json()) : null;
  } catch {
    return null;
  }
}

/**
 * Both animation packs' manifests, each on its own: if one cannot be read or does not match its schema, the
 * characters it would draw keep v0.1 and the other pack still applies (`combinePacks`).
 */
export async function loadOfficePacks(): Promise<LoadedPacks> {
  const [v02, v03] = await Promise.all([
    read(`${PACK_V02_BASE}manifest.json`, parsePackManifest),
    read(`${PACK_V03_BASE}manifest.json`, parsePackV03Manifest),
  ]);
  return { v02, v03, office: combinePacks(v02, v03) };
}

/** A pack atlas's JSON (a static art file, read only), or null when it cannot be read. */
export async function loadAtlasJson<T>(url: string): Promise<T | null> {
  return read(url, (raw) => raw as T);
}
