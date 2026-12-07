// Automated quality checks for the rigged atlases (pack v0.3).
//
//   node scripts/character-rig/qc.mjs [id ...] [--dir <runtime dir>] [--out <dir>]
//
// Reads each character's atlas from public/characters/v0.3/<id>/ (or --dir) and checks every frame of every clip:
//   ground     the lowest solid row (alpha >= 128) of every frame is row 243 (anchor y 244); drift within a clip <= 2 px
//   feet       for clips that stay in place, the feet's centre moves <= 2 px within the clip
//   scale      stand_SE's solid height is within +-5% of the v0.2 Ozo and Claude stand frames' mean
//   background the outer two pixels of every frame are fully transparent; no new magenta (key) fringe: edge pixels that
//              read as magenta number no more than the approved art's own (pink hair is not a fringe)
//   attached   the solid pixels stay in one piece: no more pieces of 20+ px than the approved still has, and the largest
//              piece holds >= 98% of the solid pixels
//   identity   stand_SE against the approved still (placed on the same ground point): mean absolute difference over the
//              figure; and every front-facing frame's colour histogram against the still's (see the thresholds below)
// Writes frame-qc.json (one entry per frame, as the v0.2 pack's) and qc-summary.json to docs/art/character-rig-v0.3/
// (or --out), prints a table, and exits 1 if any check fails.
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { decodePng } from "../../src/lib/mission/characters/png.ts";
import { components, footCentre, groundRow, shift, solidBounds, SOLID } from "./lib/raster.mjs";
import { frameFromAtlas } from "./lib/atlas.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const args = process.argv.slice(2);
const opt = (n) => { const i = args.indexOf(`--${n}`); return i >= 0 ? resolve(args[i + 1]) : null; };
const dir = opt("dir") ?? join(ROOT, "public", "characters", "v0.3");
const outDir = opt("out") ?? join(ROOT, "docs", "art", "character-rig-v0.3");
const ids = args.filter((a, i) => !a.startsWith("--") && !["--dir", "--out"].includes(args[i - 1]));
const manifest = JSON.parse(readFileSync(join(dir, "manifest.json"), "utf8"));
const todo = ids.length ? ids : Object.keys(manifest.characters);

// Thresholds, with the reasoning (docs/CHARACTER-RIG-PIPELINE.md, "Quality checks").
export const LIMITS = {
  groundDrift: 2, footDrift: 2, scale: 0.05, borderAlpha: 0, largestShare: 0.98, pieceMin: 20,
  /** stand_SE is the approved still redrawn through the rig at rest: it must match it almost exactly (mean |diff| per
   * channel, 0-255, over the figure). 2.0 allows resampling round-off at part seams and nothing visible. */
  standIdentity: 2.0,
  /** Front-facing frames move parts, so pixels shift; their colours must not. L1 distance between 64-bin colour
   * histograms (0 identical, 2 disjoint). The pack's own approved legacy idle loops measure up to the value printed as
   * "legacy idle" below; 0.20 leaves room for limbs uncovering inpainted cloth while catching any recolouring or
   * another character's palette: the closest two cast members (ChatGPT and Sys, both in dark clothes) measure 0.39
   * against each other, the furthest 0.87. Rigged frames measured 0.03 to 0.08 when this was set. */
  frontHistogram: 0.20,
  magentaKey: 60, magentaSlack: 1.25,
};
const STATIC = /^(stand_|sit_|seated_|standup_|type_|idle_front|blink|talk|listen|sleep|celebrate|inspect)/;

const decode = (p) => decodePng(readFileSync(p));
const height = (img) => { const b = solidBounds(img); return b ? b[3] - b[1] + 1 : 0; };
const keyStrength = (r, g, b) => Math.min(r, b) - g;
function magentaEdge(img) {
  const { width: w, height: h, data: d } = img;
  let n = 0;
  for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
    const i = (y * w + x) * 4;
    if (!d[i + 3]) continue;
    const edge = d[i + 3] < 250 || !d[i - 4 + 3] || !d[i + 4 + 3] || !d[i - w * 4 + 3] || !d[i + w * 4 + 3];
    if (edge && keyStrength(d[i], d[i + 1], d[i + 2]) > LIMITS.magentaKey) n++;
  }
  return n;
}
function histogram(img) {
  const hgm = new Float64Array(64); let n = 0;
  for (let i = 0; i < img.data.length; i += 4) {
    if (img.data[i + 3] < SOLID) continue;
    hgm[((img.data[i] >> 6) << 4) | ((img.data[i + 1] >> 6) << 2) | (img.data[i + 2] >> 6)]++; n++;
  }
  return hgm.map((v) => v / Math.max(1, n));
}
const histDist = (a, b) => a.reduce((s, v, i) => s + Math.abs(v - b[i]), 0);
function meanDiff(a, b) {
  let n = 0, s = 0;
  for (let i = 0; i < a.data.length; i += 4) {
    if (a.data[i + 3] < SOLID && b.data[i + 3] < SOLID) continue;
    n++; for (let c = 0; c < 4; c++) s += Math.abs(a.data[i + c] - b.data[i + c]) / 4;
  }
  return s / Math.max(1, n);
}
const border = (img) => {
  let m = 0; const { width: w, height: h, data: d } = img;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (x < 2 || y < 2 || x >= w - 2 || y >= h - 2) m = Math.max(m, d[(y * w + x) * 4 + 3]);
  return m;
};

// Scale reference: the v0.2 Ozo and Claude standing frames.
const v02 = join(ROOT, "public", "characters", "v0.2", "characters");
const refHeights = ["ozo", "claude"].map((c) => {
  const j = JSON.parse(readFileSync(join(v02, c, "atlas.json"), "utf8"));
  return height(frameFromAtlas(decode(join(v02, c, "atlas.png")), j, "stand_SE/00"));
});
const refHeight = refHeights.reduce((a, b) => a + b, 0) / refHeights.length;

const frameQc = [], summary = { limits: LIMITS, reference: { ozo: refHeights[0], claude: refHeights[1], mean: refHeight }, characters: {} };
let failed = false;
for (const id of todo) {
  const entry = manifest.characters[id];
  const rig = JSON.parse(readFileSync(join(ROOT, entry.rig), "utf8"));
  const json = JSON.parse(readFileSync(join(dir, id, "atlas.json"), "utf8"));
  const atlas = decode(join(dir, id, "atlas.png"));
  const still0 = decode(join(ROOT, rig.front.source));
  const still = shift(still0, 128 - rig.front.root[0], 243 - groundRow(still0));
  const stillHist = histogram(still), stillMagenta = magentaEdge(still);
  const stillPieces = components(still).filter((n) => n >= LIMITS.pieceMin).length;
  const legacyIdle = (() => {
    const p = join(ROOT, "docs", "art", "animation-handover-v0.2", "pack", "characters", id, "clips", "idle_front");
    if (!existsSync(p)) return null;
    return Math.max(...readdirSync(p).filter((f) => /^\d+\.png$/.test(f)).map((f) => histDist(histogram(decode(join(p, f))), histogram(still0))));
  })();
  const problems = [];
  const clips = {};
  for (const [clip, names] of Object.entries(json.animations)) {
    const frames = names.map((n) => frameFromAtlas(atlas, json, n));
    const grounds = frames.map((f) => groundRow(f)), feet = frames.map((f) => footCentre(f));
    const front = !/N[EW]/.test(clip);
    const c = {
      frames: frames.length,
      groundDrift: Math.max(...grounds) - Math.min(...grounds),
      groundRow: Math.max(...grounds),
      footDrift: +(Math.max(...feet) - Math.min(...feet)).toFixed(2),
      border: Math.max(...frames.map(border)),
      magenta: Math.max(...frames.map(magentaEdge)),
      pieces: Math.max(...frames.map((f) => components(f).filter((n) => n >= LIMITS.pieceMin).length)),
      largestShare: +Math.min(...frames.map((f) => { const s = components(f); return s[0] / s.reduce((a, b) => a + b, 0); })).toFixed(4),
      ...(front ? { histogram: +Math.max(...frames.map((f) => histDist(histogram(f), stillHist))).toFixed(3) } : {}),
    };
    if (c.groundDrift > LIMITS.groundDrift || c.groundRow !== 243) problems.push(`${clip}: ground rows ${Math.min(...grounds)}-${c.groundRow}`);
    if (STATIC.test(clip) && c.footDrift > LIMITS.footDrift) problems.push(`${clip}: feet move ${c.footDrift} px`);
    if (c.border > LIMITS.borderAlpha) problems.push(`${clip}: figure touches the frame edge`);
    if (c.magenta > stillMagenta * LIMITS.magentaSlack + 20) problems.push(`${clip}: ${c.magenta} magenta edge pixels (approved art ${stillMagenta})`);
    if (c.pieces > Math.max(1, stillPieces)) problems.push(`${clip}: ${c.pieces} separate pieces (approved art ${stillPieces})`);
    if (c.largestShare < LIMITS.largestShare) problems.push(`${clip}: largest piece only ${(c.largestShare * 100).toFixed(1)}%`);
    if (front && c.histogram > LIMITS.frontHistogram) problems.push(`${clip}: colour histogram ${c.histogram} from the approved still`);
    clips[clip] = c;
    names.forEach((n, i) => {
      const b = solidBounds(frames[i]);
      frameQc.push({ character: id, clip, frame: i, frameId: n, runtimeBounds: b, groundRow: grounds[i], footCentre: +feet[i].toFixed(2) });
    });
  }
  const stand = frameFromAtlas(atlas, json, "stand_SE/00");
  const standHeight = height(stand);
  const scale = standHeight / refHeight - 1;
  const identity = +meanDiff(stand, still).toFixed(3);
  if (Math.abs(scale) > LIMITS.scale) problems.push(`stand_SE height ${standHeight} is ${(scale * 100).toFixed(1)}% from the reference ${refHeight}`);
  if (identity > LIMITS.standIdentity) problems.push(`stand_SE differs from the approved still by ${identity}`);
  const worst = (k) => Math.max(...Object.values(clips).map((c) => c[k] ?? 0));
  summary.characters[id] = {
    standHeight, scalePercent: +(scale * 100).toFixed(2), standIdentity: identity, legacyIdleHistogram: legacyIdle === null ? null : +legacyIdle.toFixed(3),
    worstGroundDrift: worst("groundDrift"), worstStaticFootDrift: Math.max(...Object.entries(clips).filter(([n]) => STATIC.test(n)).map(([, c]) => c.footDrift)),
    worstFrontHistogram: worst("histogram"), maxMagentaEdge: worst("magenta"), stillMagentaEdge: stillMagenta, maxPieces: worst("pieces"), stillPieces,
    minLargestShare: Math.min(...Object.values(clips).map((c) => c.largestShare)), clips: Object.keys(clips).length, problems, clipDetail: clips,
  };
  failed ||= problems.length > 0;
  const s = summary.characters[id];
  console.log(`${id.padEnd(8)} height ${standHeight} (${s.scalePercent >= 0 ? "+" : ""}${s.scalePercent}%)  identity ${identity}  ground drift ${s.worstGroundDrift}  static feet ${s.worstStaticFootDrift}  front hist ${s.worstFrontHistogram} (legacy idle ${s.legacyIdleHistogram ?? "n/a"})  magenta ${s.maxMagentaEdge}/${stillMagenta}  pieces ${s.maxPieces}/${stillPieces}  largest ${(s.minLargestShare * 100).toFixed(1)}%  ${problems.length ? "FAIL" : "pass"}`);
  for (const p of problems) console.log(`   - ${p}`);
}
mkdirSync(outDir, { recursive: true });
writeFileSync(join(outDir, "frame-qc.json"), JSON.stringify(frameQc, null, 1) + "\n");
writeFileSync(join(outDir, "qc-summary.json"), JSON.stringify(summary, null, 1) + "\n");
console.log(`reference stand height ${refHeight} (Ozo ${refHeights[0]}, Claude ${refHeights[1]}); ${failed ? "FAILED" : "all checks passed"}`);
process.exitCode = failed ? 1 : 0;
