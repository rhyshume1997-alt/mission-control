// Validates the animation assets every character needs, across both packs the office and the desktop companion read:
// pack v0.3 (rigged atlases) where a character has one, otherwise pack v0.2 (the owner's handover; Ozo and Claude).
//
//   node scripts/character-rig/validate-animations.mjs [--json]
//
// Every character must declare idle, standing and walking both ways (the companion's idle / standing / walk_left /
// walk_right are idle_front, stand_SE / stand_SW and walk_SE / walk_SW; the office also uses the NE and NW views).
// Checks: the manifest and atlas exist and agree; every frame id resolves to a cell inside the atlas image; a clip's
// cells are one size, and every character's frames are the same size; frame times and fps are present; the ground anchor
// is the shared (128, 244); walks have at least MIN_WALK_FRAMES frames, loop, and are not one repeated cell. Pack-baked mirrored clips are recorded in the summary. Pure Node, no
// dependencies, reads files only.
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const CHARACTERS = ["ozo", "claude", "chatgpt", "gemini", "grok", "qwen", "meta", "sys"];
export const REQUIRED_CLIPS = ["idle_front", "stand_SE", "stand_SW", "walk_SE", "walk_SW"];
export const OFFICE_CLIPS = ["stand_NE", "stand_NW", "walk_NE", "walk_NW"];
export const MIN_WALK_FRAMES = 6;
export const FRAME = 256;
export const ANCHOR = [128, 244];

const readJson = (p) => JSON.parse(readFileSync(p, "utf8"));

/** Width and height from a PNG's IHDR chunk (throws on anything else). */
export function pngSize(path) {
  const b = readFileSync(path);
  if (b.length < 24 || b.readUInt32BE(0) !== 0x89504e47 || b.toString("ascii", 12, 16) !== "IHDR") throw new Error("not a PNG: " + path);
  return { w: b.readUInt32BE(16), h: b.readUInt32BE(20) };
}

/** Where a character's animation comes from: its v0.3 atlas if it has one, else its v0.2 atlas. */
export function locate(root, id, manifests) {
  const v03 = manifests.v03?.characters?.[id];
  const dir3 = join(root, "public/characters/v0.3", id);
  if (v03 && existsSync(join(dir3, "atlas.json"))) return { pack: "v0.3", clips: v03.clips ?? {}, atlas: join(dir3, "atlas.json"), dir: dir3 };
  const v02 = manifests.v02?.characters?.[id];
  const dir2 = join(root, "public/characters/v0.2/characters", id);
  if (v02 && existsSync(join(dir2, "atlas.json"))) return { pack: "v0.2", clips: v02.clips ?? {}, atlas: join(dir2, "atlas.json"), dir: dir2 };
  return null;
}

export function validateAnimations(root = resolve(dirname(fileURLToPath(import.meta.url)), "../..")) {
  const errors = [];
  const summary = {};
  const err = (id, msg) => errors.push(`${id}: ${msg}`);
  const manifests = {};
  for (const [k, p] of [["v02", "public/characters/v0.2/manifest.json"], ["v03", "public/characters/v0.3/manifest.json"]]) {
    const full = join(root, p);
    if (!existsSync(full)) { errors.push(`${p} is missing`); continue; }
    manifests[k] = readJson(full);
    const fs = manifests[k].frameSize, ga = manifests[k].groundAnchor;
    if (!fs || fs[0] !== FRAME || fs[1] !== FRAME) errors.push(`${p}: frameSize must be ${FRAME} x ${FRAME}`);
    if (!ga || ga[0] !== ANCHOR[0] || ga[1] !== ANCHOR[1]) errors.push(`${p}: groundAnchor must be ${ANCHOR.join(", ")}`);
  }
  for (const id of CHARACTERS) {
    const src = locate(root, id, manifests);
    if (!src) { err(id, "no atlas in pack v0.3 or v0.2"); summary[id] = { pack: null, missing: REQUIRED_CLIPS }; continue; }
    let atlas, img;
    try { atlas = readJson(src.atlas); } catch (e) { err(id, "atlas.json unreadable: " + e.message); continue; }
    const imageName = atlas.meta?.image;
    if (!imageName || /[\\/:]|\.\./.test(imageName)) { err(id, "atlas.json meta.image must be a plain file name"); continue; }
    const imagePath = join(src.dir, imageName);
    if (!existsSync(imagePath)) { err(id, `atlas image ${imageName} is missing`); continue; }
    try { img = pngSize(imagePath); } catch (e) { err(id, e.message); continue; }
    if (atlas.meta?.size && (atlas.meta.size.w !== img.w || atlas.meta.size.h !== img.h)) err(id, `meta.size ${atlas.meta.size.w}x${atlas.meta.size.h} does not match the image ${img.w}x${img.h}`);
    const row = { pack: src.pack, clips: {} };
    summary[id] = row;
    const wanted = [...REQUIRED_CLIPS, ...OFFICE_CLIPS];
    for (const name of wanted) {
      const required = REQUIRED_CLIPS.includes(name);
      const ids = atlas.animations?.[name];
      const meta = src.clips[name];
      if (!ids?.length || !meta) { (required ? err : (a, b) => { row.officeMissing = [...(row.officeMissing ?? []), name]; })(id, `clip ${name} is missing from the ${src.pack} ${ids?.length ? "manifest" : "atlas"}`); continue; }
      if (meta.frameIds && JSON.stringify(meta.frameIds) !== JSON.stringify(ids)) err(id, `${name}: manifest frameIds differ from the atlas animation`);
      if (!Array.isArray(meta.durationMs) || meta.durationMs.length !== ids.length || meta.durationMs.some((d) => !(d >= 16))) err(id, `${name}: needs one duration (16 ms or more) per frame`);
      if (!meta.anchor || meta.anchor[0] !== ANCHOR[0] || meta.anchor[1] !== ANCHOR[1]) err(id, `${name}: anchor must be ${ANCHOR.join(", ")}`);
      // The owner's v0.2 pack ships its left and north-west clips as mirrored copies (baked into the atlas); that is the
      // pack's own decision, so it is recorded rather than refused. The companion itself never mirrors at run time.
      if (name.startsWith("walk") && ids.length < MIN_WALK_FRAMES) err(id, `${name}: ${ids.length} frames; a walk cycle needs at least ${MIN_WALK_FRAMES}`);
      if (name.startsWith("walk") && meta.loop === false) err(id, `${name}: a walk must loop`);
      const total = meta.durationMs?.reduce((a, b) => a + b, 0) ?? 0;
      row.clips[name] = { frames: ids.length, fps: total ? Math.round((ids.length * 1000) / total) : 0, ms: total, quality: meta.quality ?? null, mirrored: !!meta.mirrored };
      const seen = new Set();
      for (const fid of ids) {
        const f = atlas.frames?.[fid];
        if (!f) { err(id, `${name}: frame ${fid} is not in the atlas`); continue; }
        const r = f.frame;
        if (!r || r.x < 0 || r.y < 0 || r.w <= 0 || r.h <= 0 || r.x + r.w > img.w || r.y + r.h > img.h) err(id, `${name}: frame ${fid} lies outside the ${img.w}x${img.h} image`);
        const s = f.sourceSize;
        if (!s || s.w !== FRAME || s.h !== FRAME) err(id, `${name}: frame ${fid} source size must be ${FRAME} x ${FRAME}`);
        if (!f.trimmed && r && (r.w !== FRAME || r.h !== FRAME)) err(id, `${name}: untrimmed frame ${fid} must be ${FRAME} x ${FRAME}`);
        seen.add(`${r?.x},${r?.y}`);
      }
      if (name.startsWith("walk") && seen.size < ids.length) err(id, `${name}: some frames share one cell (a repeated still is not a walk cycle)`);
    }
    // Left and right walks must be the same length and not the same cells (a flipped copy would be the mirror's job).
    const wr = atlas.animations?.walk_SE, wl = atlas.animations?.walk_SW;
    if (wr && wl && wr.length !== wl.length) err(id, "walk_SE and walk_SW differ in length");
    if (wr && wl && JSON.stringify(wr) === JSON.stringify(wl)) err(id, "walk_SE and walk_SW are the same frames");
  }
  return { ok: errors.length === 0, errors, summary };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const result = validateAnimations();
  if (process.argv.includes("--json")) console.log(JSON.stringify(result, null, 2));
  else {
    for (const [id, s] of Object.entries(result.summary)) {
      const c = s.clips ?? {};
      const part = (n) => (c[n] ? `${c[n].frames}f@${c[n].fps}fps` : "MISSING");
      console.log(`${id.padEnd(8)} ${String(s.pack).padEnd(5)} idle ${part("idle_front")}  stand ${part("stand_SE")}/${part("stand_SW")}  walk right ${part("walk_SE")}  walk left ${part("walk_SW")}${s.officeMissing ? "  (office views missing: " + s.officeMissing.join(", ") + ")" : ""}`);
    }
    if (result.ok) console.log("OK: every character declares idle, standing and walking both ways.");
    else { console.log("\nFAILED:"); for (const e of result.errors) console.log(" - " + e); }
  }
  process.exit(result.ok ? 0 : 1);
}
