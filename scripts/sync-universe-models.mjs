// Universe model files.
//   node scripts/sync-universe-models.mjs            copy art/universe/export/*.glb into public/universe and print sha256 lines
//   node scripts/sync-universe-models.mjs --manifest rewrite art/universe/manifest.sha256 from the committed files
//   node scripts/sync-universe-models.mjs --check    verify the committed files against that manifest (exit 1 on any difference)
// Build the export first:
//   blender -b --factory-startup -t 4 -P art/universe/blender/build_all.py -- --out art/universe/export
// The export is not byte-for-byte reproducible (two identical Blender runs differ by a few hundred float bytes), so
// public/universe is the reference copy and the manifest pins exactly what was reviewed.
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const MANIFEST = "art/universe/manifest.sha256";
/** @param {string} file */
const sha = (file) => createHash("sha256").update(readFileSync(file)).digest("hex");
/**
 * The committed files the manifest covers: the served models, plus the renders and Blender sources.
 * @param {string} root
 */
export function trackedFiles(root = ".") {
  /** @type {(dir: string, ext: string[]) => string[]} */
  const list = (dir, ext) => (existsSync(join(root, dir)) ? readdirSync(join(root, dir)).filter((f) => ext.some((e) => f.endsWith(e))).sort().map((f) => `${dir}/${f}`) : []);
  return [...list("public/universe", [".glb"]), ...list("public/universe/real", [".glb"]), ...list("art/universe/renders", [".webp", ".blend"]), ...list("art/universe/renders/real", [".webp", ".blend"])];
}
/** @param {string} root */
export function buildManifest(root = ".") {
  return trackedFiles(root).map((f) => `${sha(join(root, f))}  ${f}`).join("\n") + "\n";
}
/**
 * Returns a list of problems; empty means every tracked file matches the manifest and none is missing or extra.
 * @param {string} root
 */
export function checkManifest(root = ".") {
  const file = join(root, MANIFEST);
  if (!existsSync(file)) return [`${MANIFEST} is missing`];
  const expected = new Map(readFileSync(file, "utf8").replace(/\r/g, "").split("\n").filter(Boolean).map((l) => { const [h, ...p] = l.split("  "); return [p.join("  "), h]; }));
  /** @type {string[]} */
  const problems = [];
  const actual = trackedFiles(root);
  for (const f of actual) {
    if (!expected.has(f)) problems.push(`${f} is not in the manifest`);
    else if (sha(join(root, f)) !== expected.get(f)) problems.push(`${f} does not match the manifest`);
  }
  for (const f of expected.keys()) if (!actual.includes(f)) problems.push(`${f} is in the manifest but missing`);
  return problems;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const mode = process.argv[2];
  if (mode === "--check") {
    const problems = checkManifest();
    if (problems.length) { console.error(problems.join("\n")); process.exit(1); }
    console.log("Universe asset manifest matches.");
  } else if (mode === "--manifest") {
    writeFileSync(MANIFEST, buildManifest());
    console.log(`Wrote ${MANIFEST}.`);
  } else {
    const from = "art/universe/export", to = "public/universe";
    if (!existsSync(from)) { console.error(`${from} does not exist. Run build_all.py first.`); process.exit(1); }
    mkdirSync(to, { recursive: true });
    for (const f of readdirSync(from).filter((x) => x.endsWith(".glb")).sort()) {
      copyFileSync(join(from, f), join(to, f));
      console.log(`${sha(join(to, f))}  ${join(to, f)}`);
    }
    console.log(`Now run with --manifest to pin the new files.`);
  }
}
