// Cuts Sys's approved front and back turnarounds out of his character reference sheet into 256 x 256 rig sources.
//
//   node scripts/character-rig/sys-sources.mjs <decoded-sheet.png>
//
// The sheet is docs/art/sys/sys-character-reference-pack.webp (kept unchanged). Node cannot read WebP without a library,
// so the sheet is first decoded to PNG outside this script, by either:
//   - Windows' own imaging (WIC) in PowerShell: BitmapDecoder.Create(...) then PngBitmapEncoder (what was used), or
//   - headless Chrome, as scripts/character-frames.mjs does for WebP.
// The decoded pixels are checked against the expected size; the outputs are recorded with their hashes in
// docs/art/sys/rig-source/README.md. Steps per view: crop the turnaround panel, remove the light background by a flood
// from the crop's edges (so enclosed light details such as the eyes and the SECURITY patch stay), un-blend edge pixels
// from the background, scale by area averaging to the cast's height, and place the feet on row 243, centred on x 128.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";
import { decodePng, encodePng } from "../../src/lib/mission/characters/png.ts";
import { createImage, downscale, solidBounds } from "./lib/raster.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const sheetPath = process.argv[2];
if (!sheetPath) { console.error("usage: node scripts/character-rig/sys-sources.mjs <decoded-sheet.png>"); process.exit(2); }
const sheet = decodePng(readFileSync(sheetPath));
if (sheet.width !== 1448 || sheet.height !== 1086) throw new Error(`expected the 1448 x 1086 reference sheet, got ${sheet.width} x ${sheet.height}`);

/** The turnaround panels (sheet pixels): front and back views, each the whole figure with a margin of background. */
const VIEWS = { front: [420, 172, 220, 280], back: [850, 172, 205, 280] };
/** The cast's standing height in the runtime cell (the v0.2 Ozo and Claude stand frames average 217.5 px). */
export const TARGET_HEIGHT = 218;

/** Background removal by flood from the edges: pixels within `near` of the edge colour are background. */
export function keyLightBackground(img, { near = 28, far = 70 } = {}) {
  const { width: w, height: h, data: d } = img;
  // The background colour: the median of the crop's border pixels.
  const border = [];
  for (let x = 0; x < w; x++) border.push(x, (h - 1) * w + x);
  for (let y = 0; y < h; y++) border.push(y * w, y * w + w - 1);
  const bg = [0, 1, 2].map((c) => { const v = border.map((i) => d[i * 4 + c]).sort((a, b) => a - b); return v[v.length >> 1]; });
  const dist = (i) => Math.hypot(d[i * 4] - bg[0], d[i * 4 + 1] - bg[1], d[i * 4 + 2] - bg[2]);
  const o = createImage(w, h);
  o.data.set(d);
  for (let i = 0; i < w * h; i++) o.data[i * 4 + 3] = 255;
  const seen = new Uint8Array(w * h), stack = [...border.filter((i) => dist(i) < far)];
  for (const i of stack) seen[i] = 1;
  while (stack.length) {
    const i = stack.pop();
    const dd = dist(i);
    const a = Math.min(1, Math.max(0, (dd - near) / (far - near)));
    o.data[i * 4 + 3] = Math.round(a * 255);
    if (a > 0) for (let c = 0; c < 3; c++) o.data[i * 4 + c] = Math.min(255, Math.max(0, (d[i * 4 + c] - (1 - a) * bg[c]) / a));
    if (a >= 1) continue; // an edge pixel: the figure starts here
    const x = i % w, y = (i - x) / w;
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const xx = x + dx, yy = y + dy;
      if (xx < 0 || yy < 0 || xx >= w || yy >= h) continue;
      const j = yy * w + xx;
      if (seen[j] || dist(j) >= far) continue;
      seen[j] = 1; stack.push(j);
    }
  }
  return { image: o, background: bg };
}

/** Clears every pixel not 8-connected (through any alpha) to the largest piece: stray lines and specks from the sheet. */
function keepLargest(img) {
  const { width: w, height: h, data: d } = img;
  const label = new Int32Array(w * h).fill(-1); const sizes = [];
  for (let i = 0; i < w * h; i++) {
    if (label[i] >= 0 || d[i * 4 + 3] < 24) continue;
    const id = sizes.length; let n = 0; const st = [i]; label[i] = id;
    while (st.length) { const p = st.pop(); n++; const x = p % w, y = (p - x) / w;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) { const xx = x + dx, yy = y + dy; if (xx < 0 || yy < 0 || xx >= w || yy >= h) continue; const q = yy * w + xx; if (label[q] < 0 && d[q * 4 + 3] >= 24) { label[q] = id; st.push(q); } } }
    sizes.push(n);
  }
  const keep = sizes.indexOf(Math.max(...sizes));
  for (let i = 0; i < w * h; i++) if (label[i] !== keep) d[i * 4 + 3] = 0;
}

const outDir = join(ROOT, "docs", "art", "sys", "rig-source");
mkdirSync(outDir, { recursive: true });
const lines = [];
for (const [name, [x0, y0, cw, ch]] of Object.entries(VIEWS)) {
  const crop = createImage(cw, ch);
  for (let y = 0; y < ch; y++) crop.data.set(sheet.data.subarray(((y0 + y) * sheet.width + x0) * 4, ((y0 + y) * sheet.width + x0 + cw) * 4), y * cw * 4);
  const { image } = keyLightBackground(crop);
  // The ground shadow and the light floor showing between the boots: in the bottom sixth, light unsaturated pixels that
  // touch the removed background, or near-white floor enclosed between the boots, are background too (a second flood), so boot highlights inside the figure stay.
  const lightGrey = (i) => { const r = image.data[i * 4], g = image.data[i * 4 + 1], b = image.data[i * 4 + 2]; return Math.max(r, g, b) > 120 && Math.max(r, g, b) - Math.min(r, g, b) < 45; };
  const yTop = Math.floor(ch * (5 / 6));
  const stack = [];
  for (let y = yTop; y < ch; y++) for (let x = 0; x < cw; x++) { const i = y * cw + x; const [r, g, b] = image.data.subarray(i * 4, i * 4 + 3); const white = Math.min(r, g, b) > 200 && Math.max(r, g, b) - Math.min(r, g, b) < 30; if (white || image.data[i * 4 + 3] === 0 || (image.data[i * 4 + 3] < 255 && lightGrey(i))) stack.push(i); }
  const seen = new Uint8Array(cw * ch); for (const i of stack) seen[i] = 1;
  while (stack.length) {
    const i = stack.pop(); const x = i % cw, y = (i - x) / cw;
    if (lightGrey(i)) image.data[i * 4 + 3] = 0;
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) { const xx = x + dx, yy = y + dy; if (xx < 0 || xx >= cw || yy < yTop || yy >= ch) continue; const j = yy * cw + xx; if (!seen[j] && lightGrey(j)) { seen[j] = 1; stack.push(j); } }
  }
  keepLargest(image);
  const box = solidBounds(image);
  const k = TARGET_HEIGHT / (box[3] - box[1] + 1);
  const small = downscale(image, k);
  const sb = solidBounds(small);
  const cell = createImage(256, 256);
  const dx = Math.round(128 - (sb[0] + sb[2] + 1) / 2), dy = 243 - sb[3];
  for (let y = 0; y < small.height; y++) for (let x = 0; x < small.width; x++) {
    const X = x + dx, Y = y + dy;
    if (X < 0 || Y < 0 || X > 255 || Y > 255) continue;
    for (let c = 0; c < 4; c++) cell.data[(Y * 256 + X) * 4 + c] = small.data[(y * small.width + x) * 4 + c];
  }
  const bytes = encodePng(cell);
  writeFileSync(join(outDir, `sys-${name}.png`), bytes);
  lines.push(`sys-${name}.png: sheet box ${x0},${y0} ${cw}x${ch}, scale ${k.toFixed(4)}, sha256 ${createHash("sha256").update(bytes).digest("hex")}`);
}
console.log(`sheet sha256 (decoded pixels) ${createHash("sha256").update(sheet.data).digest("hex")}`);
console.log(lines.join("\n"));
