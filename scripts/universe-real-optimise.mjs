// Optimises the realistic Universe assets with glTF-Transform (MIT, devDependency): webp textures, meshopt geometry.
//   node scripts/universe-real-optimise.mjs
// Reads art/universe/export/real/*.glb (Blender output) and writes public/universe/real/. Planets also get a 1k texture variant
// (`planet_<id>_1k.glb`) that the renderer loads first and replaces with the 2k one after first paint.
// Nothing is downloaded. The CLI is run through node_modules, so no executable is fetched.
import { execFileSync } from "node:child_process";
import { mkdirSync, statSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";

const SRC = "art/universe/export/real";
const OUT = "public/universe/real";
const TMP = "art/universe/export/real/tmp";
const cli = join("node_modules", "@gltf-transform", "cli", "bin", "cli.js");
const run = (...args) => execFileSync(process.execPath, [cli, ...args], { stdio: ["ignore", "inherit", "inherit"] });
mkdirSync(OUT, { recursive: true });
mkdirSync(TMP, { recursive: true });
const kb = (f) => `${(statSync(f).size / 1024).toFixed(0)} KB`;
for (const f of readdirSync(SRC).filter((n) => n.endsWith(".glb"))) {
  const id = f.replace(/\.glb$/, "");
  const planet = id.startsWith("planet_");
  const variants = planet ? [[`${id}.glb`, 2048], [`${id}_1k.glb`, 1024]] : [[`${id}.glb`, 1024]];
  for (const [outName, size] of variants) {
    const a = join(TMP, `a_${outName}`), b = join(TMP, `b_${outName}`);
    // 1. cap texture size (ship and station tiles are 1k already), 2. webp, 3. meshopt.
    run("resize", join(SRC, f), a, "--width", String(size), "--height", String(size));
    run("webp", a, b, "--quality", planet ? "86" : "90");
    run("meshopt", b, join(OUT, outName), "--level", "medium");
    console.log(`${outName}: ${kb(join(SRC, f))} -> ${kb(join(OUT, outName))}`);
  }
}
rmSync(TMP, { recursive: true, force: true });
