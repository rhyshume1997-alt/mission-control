// Cuts each pack v0.3 character's office atlas from its full atlas (no re-render, so the pixels are the same ones).
//
//   node scripts/character-rig/office-atlas.mjs [id ...]
//
// Reads public/characters/v0.3/<id>/atlas.{json,png} and manifest.json; writes <id>/atlas-office.{json,png} with only the
// clips the office plays (office-clips.ts, from `nextMotion`) and records `officeAtlas` and `officeClips` in the manifest.
// Run it after `render.mjs`. The full atlas is untouched: the Character lab still uses it.
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { decodePng, encodePng } from "../../src/lib/mission/characters/png.ts";
import { asPackClips, parsePackV03Manifest } from "../../src/lib/mission/characters/pack-v03.ts";
import { officeClipNames } from "../../src/lib/mission/characters/office-clips.ts";
import { frameFromAtlas } from "./lib/atlas.mjs";
import { packOfficeAtlas } from "./lib/office-atlas.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const DIR = join(ROOT, "public", "characters", "v0.3");
const manifestPath = join(DIR, "manifest.json");
const raw = JSON.parse(readFileSync(manifestPath, "utf8"));
const manifest = parsePackV03Manifest(raw);
const ids = process.argv.slice(2).length ? process.argv.slice(2) : Object.keys(manifest.characters);
for (const id of ids) {
  const entry = raw.characters[id];
  if (!entry) throw new Error(`no ${id} in the v0.3 manifest`);
  const full = JSON.parse(readFileSync(join(DIR, entry.atlas), "utf8"));
  const sheet = decodePng(readFileSync(join(DIR, dirname(entry.atlas), full.meta.image)));
  const names = officeClipNames(asPackClips(manifest, id));
  const clips = names.map((n) => [n, full.animations[n].map((f) => frameFromAtlas(sheet, full, f))]);
  const out = packOfficeAtlas(clips);
  writeFileSync(join(DIR, id, "atlas-office.json"), JSON.stringify(out.json, null, 1) + "\n");
  writeFileSync(join(DIR, id, "atlas-office.png"), encodePng(out.image));
  entry.officeAtlas = `${id}/atlas-office.json`;
  entry.officeClips = names;
  const px = (w, h) => w * h;
  console.log(`${id}: ${names.length} clips, ${out.cells} cells, ${out.image.width}x${out.image.height} (full ${sheet.width}x${sheet.height}: ${(100 * px(out.image.width, out.image.height) / px(sheet.width, sheet.height)).toFixed(0)}% of the pixels)`);
}
writeFileSync(manifestPath, JSON.stringify(raw, null, 1) + "\n");
