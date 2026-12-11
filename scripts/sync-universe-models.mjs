// Copies the Blender GLB export (art/universe/export, git-ignored) into public/universe (committed, served to the app) and
// prints a sha256 line for each file. Run it after build_all.py:
//   blender -b --factory-startup -t 4 -P art/universe/blender/build_all.py -- --out art/universe/export
//   node scripts/sync-universe-models.mjs
// The export is not byte-for-byte reproducible: two identical Blender runs differ in a few hundred bytes of float data in
// about half the files, with identical structure. So the committed copy in public/universe is the reference; the hashes
// printed here are for the copy you just made.
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const from = "art/universe/export", to = "public/universe";
if (!existsSync(from)) { console.error(`${from} does not exist. Run build_all.py first.`); process.exit(1); }
mkdirSync(to, { recursive: true });
for (const f of readdirSync(from).filter((x) => x.endsWith(".glb")).sort()) {
  copyFileSync(join(from, f), join(to, f));
  console.log(`${createHash("sha256").update(readFileSync(join(to, f))).digest("hex")}  ${join(to, f)}`);
}
