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
import { createHash } from "node:crypto";
import { decodePng } from "../../src/lib/mission/characters/png.ts";

export const CHARACTERS = ["ozo", "claude", "chatgpt", "gemini", "grok", "qwen", "meta", "sys"];
export const REQUIRED_CLIPS = ["idle_front", "stand_SE", "stand_SW", "walk_SE", "walk_SW"];
export const OFFICE_CLIPS = ["stand_NE", "stand_NW", "walk_NE", "walk_NW"];
export const MIN_WALK_FRAMES = 6;
export const FRAME = 256;
export const ANCHOR = [128, 244];
/** Packs that legitimately have no atlas-office.json / .png. Every other pack must ship both. */
export const PACKS_WITHOUT_OFFICE_ATLAS = ["v0.2"];
export const MIN_FRAME_MS = 16;
/** Two walk frames count as different pictures only if at least this many pixels of the 256 x 256 frame differ. */
export const MIN_FRAME_DIFF_PX = 1000;
const isInt = (n) => Number.isInteger(n);
const isDuration = (d) => typeof d === "number" && Number.isFinite(d) && d >= MIN_FRAME_MS;

/** A frame placed on its full 256 x 256 canvas (RGBA bytes; fully transparent pixels are normalised to zero). */
export function reconstruct(img, f) {
  const out = new Uint8Array(FRAME * FRAME * 4);
  const r = f.frame, o = f.spriteSourceSize ?? { x: 0, y: 0 };
  for (let y = 0; y < r.h; y++) for (let x = 0; x < r.w; x++) {
    const dx = o.x + x, dy = o.y + y;
    if (dx < 0 || dy < 0 || dx >= FRAME || dy >= FRAME) continue;
    const si = ((r.y + y) * img.width + r.x + x) * 4, di = (dy * FRAME + dx) * 4;
    if (img.data[si + 3] === 0) continue;
    out[di] = img.data[si]; out[di + 1] = img.data[si + 1]; out[di + 2] = img.data[si + 2]; out[di + 3] = img.data[si + 3];
  }
  return out;
}
export const hashPixels = (px) => createHash("sha256").update(px).digest("hex");
/** How many pixels differ between two reconstructed frames. */
export function diffPixels(a, b) {
  let n = 0;
  for (let i = 0; i < a.length; i += 4) if (a[i] !== b[i] || a[i + 1] !== b[i + 1] || a[i + 2] !== b[i + 2] || a[i + 3] !== b[i + 3]) n++;
  return n;
}
const solidPixels = (px) => { let n = 0; for (let i = 3; i < px.length; i += 4) if (px[i] !== 0) n++; return n; };

/** Frame rectangle checks shared by the full and office atlases: integers, inside the image, offsets inside 256 x 256. */
function checkFrame(f, label, imgW, imgH, report) {
  const r = f?.frame;
  if (!r) { report(`${label} has no frame rectangle`); return false; }
  if (![r.x, r.y, r.w, r.h].every(isInt)) { report(`${label}: frame coordinates must be whole numbers`); return false; }
  if (r.x < 0 || r.y < 0 || r.w <= 0 || r.h <= 0 || r.x + r.w > imgW || r.y + r.h > imgH) { report(`${label} lies outside the ${imgW}x${imgH} image`); return false; }
  const s = f.sourceSize;
  if (!s || s.w !== FRAME || s.h !== FRAME) report(`${label}: source size must be ${FRAME} x ${FRAME}`);
  const o = f.spriteSourceSize;
  if (f.trimmed) {
    if (!o || ![o.x, o.y, o.w, o.h].every(isInt) || o.w !== r.w || o.h !== r.h || o.x < 0 || o.y < 0 || o.x + o.w > FRAME || o.y + o.h > FRAME) { report(`${label}: reconstruction offset (spriteSourceSize) does not fit the ${FRAME} x ${FRAME} frame`); return false; }
  } else if (r.w !== FRAME || r.h !== FRAME) { report(`${label}: untrimmed frame must be ${FRAME} x ${FRAME}`); return false; }
  return true;
}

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

const checkFrameQuiet = (f, img) => { let ok = true; checkFrame(f, "", img.w, img.h, () => { ok = false; }); return ok; };

/** atlas-office.json / atlas-office.png: bounds, reconstruction offsets, and that each office clip shows what the full atlas shows. */
function validateOffice(src, atlas, fullPixels, id, err, row) {
  // Only a pack that legitimately has no office atlas is exempt: the owner's v0.2 pack (Ozo and Claude) ships none.
  if (PACKS_WITHOUT_OFFICE_ATLAS.includes(src.pack)) return;
  const jsonPath = join(src.dir, "atlas-office.json");
  if (!existsSync(jsonPath)) { err(id, `pack ${src.pack} expects atlas-office.json and it is missing`); if (!existsSync(join(src.dir, "atlas-office.png"))) err(id, `pack ${src.pack} expects atlas-office.png and it is missing`); return; }
  if (!existsSync(join(src.dir, "atlas-office.png"))) err(id, `pack ${src.pack} expects atlas-office.png and it is missing`);
  let office;
  try { office = readJson(jsonPath); } catch (e) { err(id, "atlas-office.json unreadable: " + e.message); return; }
  const imageName = office.meta?.image;
  if (!imageName || /[\\/:]|\.\./.test(imageName)) { err(id, "atlas-office.json meta.image must be a plain file name"); return; }
  const imagePath = join(src.dir, imageName);
  if (!existsSync(imagePath)) { err(id, `office atlas image ${imageName} is missing`); return; }
  let px;
  try { px = decodePng(readFileSync(imagePath)); } catch (e) { err(id, `office atlas ${imageName} could not be decoded: ${e.message}`); return; }
  if (office.meta?.size && (office.meta.size.w !== px.width || office.meta.size.h !== px.height)) err(id, `atlas-office meta.size ${office.meta.size.w}x${office.meta.size.h} does not match the image ${px.width}x${px.height}`);
  row.office = { frames: Object.keys(office.frames ?? {}).length, image: `${px.width}x${px.height}` };
  const good = new Set();
  for (const [fid, f] of Object.entries(office.frames ?? {})) if (checkFrame(f, `atlas-office frame ${fid}`, px.width, px.height, (m) => err(id, m))) good.add(fid);
  for (const clip of [...REQUIRED_CLIPS.filter((c) => c !== "idle_front"), ...OFFICE_CLIPS]) {
    const ids = office.animations?.[clip];
    if (!ids?.length) { err(id, `atlas-office: clip ${clip} is missing`); continue; }
    const fullCount = atlas.animations?.[clip]?.length;
    if (fullCount !== undefined && ids.length !== fullCount) err(id, `atlas-office: ${clip} has ${ids.length} frames but the full atlas has ${fullCount}`);
    ids.forEach((fid, i) => {
      if (!office.frames?.[fid]) { err(id, `atlas-office: ${clip} frame ${fid} is not in the office atlas`); return; }
      const fullId = atlas.animations?.[clip]?.[i];
      if (good.has(fid) && fullPixels && fullId && atlas.frames?.[fullId] && checkFrameQuiet(atlas.frames[fullId], { w: fullPixels.width, h: fullPixels.height })) {
        if (hashPixels(reconstruct(px, office.frames[fid])) !== hashPixels(reconstruct(fullPixels, atlas.frames[fullId]))) err(id, `atlas-office: ${clip} frame ${i} does not reconstruct to the full atlas frame`);
      }
    });
  }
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
    let pixels = null;
    try { pixels = decodePng(readFileSync(imagePath)); } catch (e) { err(id, `atlas image ${imageName} could not be decoded: ${e.message}`); }
    if (pixels && (pixels.width !== img.w || pixels.height !== img.h)) { err(id, "decoded atlas size differs from its header"); pixels = null; }
    const decoded = {};
    const row = { pack: src.pack, clips: {} };
    summary[id] = row;
    const wanted = [...REQUIRED_CLIPS, ...OFFICE_CLIPS];
    for (const name of wanted) {
      const required = REQUIRED_CLIPS.includes(name);
      const ids = atlas.animations?.[name];
      const meta = src.clips[name];
      if (!ids?.length || !meta) { (required ? err : (a, b) => { row.officeMissing = [...(row.officeMissing ?? []), name]; })(id, `clip ${name} is missing from the ${src.pack} ${ids?.length ? "manifest" : "atlas"}`); continue; }
      if (meta.frameIds && JSON.stringify(meta.frameIds) !== JSON.stringify(ids)) err(id, `${name}: manifest frameIds differ from the atlas animation`);
      if (!Array.isArray(meta.durationMs) || meta.durationMs.length !== ids.length || !meta.durationMs.every(isDuration)) err(id, `${name}: needs one finite number duration (${MIN_FRAME_MS} ms or more) per frame`);
      if (!meta.anchor || meta.anchor[0] !== ANCHOR[0] || meta.anchor[1] !== ANCHOR[1]) err(id, `${name}: anchor must be ${ANCHOR.join(", ")}`);
      // The owner's v0.2 pack ships its left and north-west clips as mirrored copies (baked into the atlas); that is the
      // pack's own decision, so it is recorded rather than refused. The companion itself never mirrors at run time.
      if (name.startsWith("walk") && ids.length < MIN_WALK_FRAMES) err(id, `${name}: ${ids.length} frames; a walk cycle needs at least ${MIN_WALK_FRAMES}`);
      if (name.startsWith("walk") && meta.loop !== true) err(id, `${name}: a walk must say loop: true explicitly`);
      const total = meta.durationMs?.reduce((a, b) => a + b, 0) ?? 0;
      row.clips[name] = { frames: ids.length, fps: total ? Math.round((ids.length * 1000) / total) : 0, ms: total, quality: meta.quality ?? null, mirrored: !!meta.mirrored };
      const seen = new Set();
      for (const fid of ids) {
        const f = atlas.frames?.[fid];
        if (!f) { err(id, `${name}: frame ${fid} is not in the atlas`); continue; }
        const r = f.frame;
        checkFrame(f, `${name}: frame ${fid}`, img.w, img.h, (m) => err(id, m));
        seen.add(`${r?.x},${r?.y}`);
      }
      if (name.startsWith("walk") && seen.size < ids.length) err(id, `${name}: some frames share one cell (a repeated still is not a walk cycle)`);
      if (name.startsWith("walk") && pixels && ids.every((fid) => atlas.frames?.[fid]?.frame && checkFrameQuiet(atlas.frames[fid], img))) {
        const px = ids.map((fid) => reconstruct(pixels, atlas.frames[fid]));
        decoded[name] = px;
        px.forEach((p, i) => { if (!solidPixels(p)) err(id, `${name}: frame ${ids[i]} is empty once decoded`); });
        const hashes = px.map(hashPixels);
        if (new Set(hashes).size < ids.length) err(id, `${name}: some frames are the same picture once decoded (${new Set(hashes).size} distinct of ${ids.length})`);
        else {
          let low = Infinity;
          for (let i = 0; i < px.length; i++) low = Math.min(low, diffPixels(px[i], px[(i + 1) % px.length]));
          if (low < MIN_FRAME_DIFF_PX) err(id, `${name}: neighbouring frames differ by only ${low} pixels; a walk needs at least ${MIN_FRAME_DIFF_PX}`);
        }
      }
    }
    // Left and right walks must be the same length and not the same cells (a flipped copy would be the mirror's job).
    if (decoded.walk_SE && decoded.walk_SW) {
      const a = decoded.walk_SE.map(hashPixels), b = decoded.walk_SW.map(hashPixels);
      if (a.length === b.length && a.every((h, i) => h === b[i])) err(id, "walk_SE and walk_SW are identical pictures once decoded");
      else if (a.some((h) => b.includes(h)) && a.every((h) => b.includes(h))) err(id, "walk_SE and walk_SW hold the same pictures once decoded");
      else if (a.some((h, i) => h === b[i])) err(id, "walk_SE and walk_SW share a picture at the same step once decoded");
    }
    validateOffice(src, atlas, pixels, id, err, row);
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
    const names = Object.keys(result.summary);
    if (result.ok) console.log(`OK (${names.length}): ${names.join(", ")} each declare idle, standing and walking both ways, with distinct decoded walk frames.`);
    else { console.log("\nFAILED:"); for (const e of result.errors) console.log(" - " + e); }
  }
  process.exit(result.ok ? 0 : 1);
}
