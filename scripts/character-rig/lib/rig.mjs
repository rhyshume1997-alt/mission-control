// The cut-out rig: cuts a character's approved art into layered parts from a hand-authored rig file
// (scripts/character-rig/rigs/<id>.json), and draws a pose by moving each part about its pivot.
// The format and the reasoning are in docs/CHARACTER-RIG-PIPELINE.md.
import { readFileSync } from "node:fs";
import { decodePng } from "../../../src/lib/mission/characters/png.ts";
import {
  IDENTITY, SOLID, aboutPivot, blurInside, clone, createImage, drawTransformed, groundRow, inpaint, multiply, parseHex,
  polygonMask, shift, translate,
} from "./raster.mjs";

/** The runtime cell and its ground point: frames are 256 x 256 and the feet rest on row 243 (anchor y 244). */
export const CELL = 256;
export const ANCHOR = [128, 244];
export const GROUND_ROW = ANCHOR[1] - 1;

const polysOf = (p) => (p.polygons ?? (p.polygon ? [p.polygon] : []));

/**
 * Splits `src` into part layers. Parts claim pixels in the order listed; the part marked `default` takes whatever no
 * other part claimed. Each layer then gets its `underlay` painted (inpaint): the hidden cloth under a neighbouring part,
 * so moving one part never opens a hole in another. Only pixels a higher part covers at rest are painted.
 */
export function cutParts(src, parts) {
  const { width: w, height: h } = src;
  const owner = new Int16Array(w * h).fill(-1);
  const masks = parts.map((p) => (p.default ? null : polygonMask(w, h, polysOf(p))));
  const def = parts.findIndex((p) => p.default);
  if (def < 0) throw new Error("a rig needs one default part");
  for (let i = 0; i < w * h; i++) {
    if (!src.data[i * 4 + 3]) continue;
    let o = def;
    for (let k = 0; k < parts.length; k++) if (masks[k]?.[i]) { o = k; break; }
    owner[i] = o;
  }
  return parts.map((p, k) => {
    const layer = createImage(w, h);
    for (let i = 0; i < w * h; i++) if (owner[i] === k) for (let c = 0; c < 4; c++) layer.data[i * 4 + c] = src.data[i * 4 + c];
    // Only pixels another part covers completely at rest are painted, so the rest pose is the approved art exactly.
    let filled = 0;
    if (p.underlay) {
      const mask = polygonMask(w, h, p.underlay);
      for (let i = 0; i < w * h; i++) if (mask[i] && !(owner[i] >= 0 && src.data[i * 4 + 3] === 255 && (parts[owner[i]].z ?? 0) > (p.z ?? 0))) mask[i] = 0;
      filled = inpaint(layer, mask);
    }
    return { ...p, layer, filled };
  });
}

const loadPng = (root, path) => decodePng(readFileSync(new URL(path, root)));

function sampleColour(img, at) {
  if (typeof at === "string") return parseHex(at);
  const [x, y] = at; let n = 0; const c = [0, 0, 0];
  for (let yy = y - 1; yy <= y + 1; yy++) for (let xx = x - 1; xx <= x + 1; xx++) {
    const i = (yy * img.width + xx) * 4; if (img.data[i + 3] < 200) continue;
    n++; c[0] += img.data[i]; c[1] += img.data[i + 1]; c[2] += img.data[i + 2];
  }
  if (!n) throw new Error(`no solid pixels to sample at ${x},${y}`);
  return c.map((v) => v / n);
}

/**
 * The back of a garment, derived from its front: each region's own dominant colour (the median of its solid pixels, or
 * a colour sampled from the front art), with the blurred front's light and shade kept at reduced strength. Logos, zips,
 * buttons and faces do not survive. `regions` are optional [{ polygon, sample?: [x, y] | "#hex" }]; pixels in none of
 * them form the last region.
 */
function flattenBody(img, radius, shade, keep = 0.35, regions = [], src = null) {
  const { width: w, height: h } = img;
  const masks = regions.map((r) => polygonMask(w, h, [r.polygon]));
  const regionOf = (i) => { for (let k = 0; k < masks.length; k++) if (masks[k][i]) return k; return masks.length; };
  const groups = Array.from({ length: masks.length + 1 }, () => []);
  for (let i = 0; i < w * h; i++) if (img.data[i * 4 + 3] >= 200) groups[regionOf(i)].push(i * 4);
  const lum = (r, g, b) => 0.299 * r + 0.587 * g + 0.114 * b;
  const colours = groups.map((g, k) => {
    const r = regions[k];
    if (r?.sample) return sampleColour(src ?? img, r.sample);
    return [0, 1, 2].map((ch) => { const v = g.map((i) => img.data[i + ch]).sort((a, b) => a - b); return v[v.length >> 1] ?? 0; });
  });
  const blurred = blurInside(img, radius);
  const o = clone(img);
  for (let i = 0; i < w * h; i++) {
    const p = i * 4;
    if (!o.data[p + 3]) continue;
    const med = colours[regionOf(i)], L0 = Math.max(8, lum(...med));
    const f = Math.min(1.25, Math.max(0.6, 1 + keep * (lum(blurred.data[p], blurred.data[p + 1], blurred.data[p + 2]) / L0 - 1)));
    for (let ch = 0; ch < 3; ch++) o.data[p + ch] = med[ch] * f * shade;
  }
  return o;
}

/** Multiplies a layer's colour by `k` (darkening for the derived back view). */
function tint(img, k) { const o = clone(img); for (let i = 0; i < o.data.length; i += 4) for (let c = 0; c < 3; c++) o.data[i + c] *= k; return o; }

/**
 * A back-of-head layer derived from the front head: inside the authored face region the pixels are replaced by real
 * hair from the head's own hair band, stretched down over the face region (so the texture and colour are the character's own),
 * with a hair colour where the band has none, and a slight shade towards the nape. Nothing of the face survives.
 */
function deriveBackHead(head, back) {
  const o = clone(head);
  const { width: w } = o;
  const face = polygonMask(w, o.height, [back.face]);
  const [b0, b1] = back.hairBand, bh = b1 - b0 + 1;
  const fallback = parseHex(back.hairColour);
  const bandMean = [0, 0, 0]; let bn = 0;
  for (let y = b0; y <= b1; y++) for (let x = 0; x < w; x++) { const j = (y * w + x) * 4; if (head.data[j + 3] < 200) continue; bn++; for (let ch = 0; ch < 3; ch++) bandMean[ch] += head.data[j + ch]; }
  for (let ch = 0; ch < 3; ch++) bandMean[ch] /= Math.max(1, bn);
  let faceTop = Infinity, faceBottom = -Infinity;
  for (let i = 0; i < face.length; i++) if (face[i]) { const y = Math.floor(i / w); faceTop = Math.min(faceTop, y); faceBottom = Math.max(faceBottom, y); }
  for (let i = 0; i < face.length; i++) {
    if (!face[i] || !o.data[i * 4 + 3]) continue;
    const x = i % w, y = (i - x) / w;
    // The band stretched once over the whole face height: strands run downwards, and no motif repeats.
    const sy = Math.round(b0 + ((y - faceTop) / Math.max(1, faceBottom - faceTop)) * (bh - 1));
    const j = (sy * w + x) * 4;
    // The hair colour carries the band's texture at reduced strength, so a highlight in the band cannot become a streak.
    const c = head.data[j + 3] >= 200 ? fallback.map((v, ch) => v + (back.hairTexture ?? 0.35) * (head.data[j + ch] - bandMean[ch])) : fallback;
    const shade = 1 - 0.18 * ((y - faceTop) / Math.max(1, faceBottom - faceTop));
    for (let ch = 0; ch < 3; ch++) o.data[i * 4 + ch] = c[ch] * shade;
  }
  // Blur the replaced region a little (no sharp motif from the band survives), and its seam with the untouched hair more.
  const smooth = blurInside(o, back.hairBlur ?? 2);
  for (let i = 0; i < face.length; i++) if (face[i]) for (let ch = 0; ch < 3; ch++) o.data[i * 4 + ch] = smooth.data[i * 4 + ch];
  const soft = blurInside(o, 1);
  for (let i = 0; i < face.length; i++) {
    const x = i % w, y = (i - x) / w;
    let edge = false;
    for (let dy = -2; dy <= 2 && !edge; dy++) for (let dx = -2; dx <= 2; dx++) { const j = (y + dy) * w + x + dx; if (j >= 0 && j < face.length && face[j] !== face[i]) { edge = true; break; } }
    if (edge) for (let ch = 0; ch < 3; ch++) o.data[i * 4 + ch] = soft.data[i * 4 + ch];
  }
  return o;
}

/** Mirrors a view (layers, pivots, root) about the cell's centre column, for the back view's left-right swap. */
function mirrorView(view) {
  const m = (img) => { const o = createImage(img.width, img.height); for (let y = 0; y < img.height; y++) for (let x = 0; x < img.width; x++) { const i = (y * img.width + x) * 4, j = (y * img.width + img.width - 1 - x) * 4; for (let c = 0; c < 4; c++) o.data[i + c] = img.data[j + c]; } return o; };
  const W = view.width;
  return {
    ...view,
    root: [W - view.root[0], view.root[1]],
    parts: view.parts.map((p) => ({ ...p, layer: m(p.layer), pivot: [W - p.pivot[0], p.pivot[1]] })),
  };
}

/**
 * Builds a character from its rig file: the front view cut from the approved still, and the back view either cut from
 * approved back art (`mode: "art"`) or derived from the front (`mode: "derived"`: back-of-head from the hair, the body's
 * front detail blurred away and shaded, left and right swapped).
 */
export function buildCharacter(rig, repoRoot) {
  const front = buildView(rig.front, repoRoot);
  let back;
  if (rig.back?.mode === "art") back = buildView(rig.back, repoRoot);
  else if (rig.back?.mode === "derived") {
    const b = rig.back;
    const parts = front.parts.map((p) => {
      if (p.role === "head") return { ...p, layer: deriveBackHead(p.layer, b) };
      if (p.default) return { ...p, layer: flattenBody(p.layer, b.blur ?? 5, b.bodyShade ?? 0.9, b.bodyTexture ?? 0.35, b.regions ?? [], front.src) };
      if (b.flattenParts?.includes(p.name)) return { ...p, layer: flattenBody(p.layer, b.blur ?? 5, b.limbShade ?? 0.9, b.bodyTexture ?? 0.35, [], front.src) };
      return { ...p, layer: tint(p.layer, b.limbShade ?? 0.9) };
    });
    back = mirrorView({ ...front, parts, eyes: [], mouth: null, derived: true });
  } else throw new Error(`${rig.id}: back.mode must be "art" or "derived"`);
  return { id: rig.id, rig, front, back };
}

function buildView(v, repoRoot) {
  const src = loadPng(repoRoot, v.source);
  if (src.width !== CELL || src.height !== CELL) throw new Error(`${v.source}: rig sources are ${CELL} x ${CELL} cells`);
  const parts = cutParts(src, v.parts);
  const names = new Set(parts.map((p) => p.name));
  for (const p of parts) if (p.parent && !names.has(p.parent)) throw new Error(`part ${p.name}: unknown parent ${p.parent}`);
  return {
    width: CELL, src, parts, root: v.root,
    eyes: v.eyes ?? [], eyeStyle: v.eyeStyle ?? "lid",
    skin: v.skin ? sampleColour(src, v.skin) : null,
    lash: v.lash ? parseHex(v.lash) : [40, 25, 20],
    mouth: v.mouth ? { ...v.mouth, colour: parseHex(v.mouth.colour ?? "#3a1414") } : null,
    visor: v.visor ? parseHex(v.visor) : null,
  };
}

// ---------------------------------------------------------------------------------------------------------------------
// Face overlays (blink, sleep, talk): painted onto a copy of the head layer before it is transformed, so they move with it.
// ---------------------------------------------------------------------------------------------------------------------
function paintFace(view, layer, eyes, mouth) {
  const o = clone(layer);
  const put = (x, y, c, a) => { const i = (y * o.width + x) * 4; if (o.data[i + 3] < 100) return; for (let k = 0; k < 3; k++) o.data[i + k] = o.data[i + k] * (1 - a) + c[k] * a; };
  if (eyes > 0) for (const e of view.eyes) {
    const [cx, cy] = e.c, [rx, ry] = e.r;
    const lid = cy - ry + 2 * ry * eyes; // the lid's lower edge
    for (let y = Math.floor(cy - ry - 1); y <= Math.ceil(cy + ry + 1); y++) for (let x = Math.floor(cx - rx - 1); x <= Math.ceil(cx + rx + 1); x++) {
      const q = ((x + 0.5 - cx) / rx) ** 2 + ((y + 0.5 - cy) / ry) ** 2;
      if (q > 1.15) continue;
      const inA = Math.min(1, Math.max(0, (1.15 - q) / 0.3));
      if (view.eyeStyle === "visor") { put(x, y, view.visor, inA * Math.min(1, eyes * 1.1)); continue; }
      const below = y + 0.5 - lid;
      if (below < -0.5) put(x, y, view.skin, inA);
      else if (below < 1.0) put(x, y, view.lash, inA * (eyes > 0.6 ? 0.9 : 0.75));
    }
  }
  if (mouth > 0 && view.mouth) {
    const { c: [cx, cy], r: [rx, ry], colour } = view.mouth;
    const h = Math.max(0.6, ry * mouth), w = rx * (0.75 + 0.25 * mouth);
    for (let y = Math.floor(cy - 1); y <= Math.ceil(cy + h + 1); y++) for (let x = Math.floor(cx - w - 1); x <= Math.ceil(cx + w + 1); x++) {
      // A lower half-ellipse hanging from the mouth line: an opening jaw.
      const q = ((x + 0.5 - cx) / w) ** 2 + (Math.max(0, y + 0.5 - cy) / h) ** 2;
      if (q > 1.1 || y + 0.5 < cy - 0.5) continue;
      put(x, y, colour, Math.min(1, (1.1 - q) / 0.25) * 0.95);
    }
  }
  return o;
}

// ---------------------------------------------------------------------------------------------------------------------
// Posing.
// ---------------------------------------------------------------------------------------------------------------------
/**
 * Each part's world transform for a pose: the root placement (the rig's root point onto the ground point), then each
 * ancestor's transform about its own pivot, then the part's. `pose.parts[name]` is { rot, dx, dy, sx, sy }.
 */
export function worldTransforms(view, pose) {
  // rootSx squeezes the whole figure about the anchor column (the turn between front and back views).
  const place = translate(ANCHOR[0] - view.root[0] + (pose.rootDx ?? 0), GROUND_ROW - view.root[1] + (pose.rootDy ?? 0));
  const rootM = pose.rootSx && pose.rootSx !== 1 ? multiply(aboutPivot([ANCHOR[0], GROUND_ROW], { sx: pose.rootSx }), place) : multiply(place, IDENTITY);
  const byName = new Map(view.parts.map((p) => [p.name, p]));
  const memo = new Map();
  const world = (name) => {
    if (memo.has(name)) return memo.get(name);
    const p = byName.get(name);
    const parent = p.parent ? world(p.parent) : rootM;
    const m = multiply(parent, aboutPivot(p.pivot, pose.parts?.[name] ?? {}));
    memo.set(name, m);
    return m;
  };
  return new Map(view.parts.map((p) => [p.name, world(p.name)]));
}

/**
 * Draws a pose into a fresh transparent 256 x 256 cell. With `snap` (the default) the frame is then moved by whole
 * pixels so its lowest solid row is the ground row: whichever foot is lowest carries the weight, and the anchor never
 * drifts. Returns { image, ground: the shift applied }.
 */
export function renderPose(character, pose, { snap = true } = {}) {
  const view = pose.view === "back" ? character.back : character.front;
  const world = worldTransforms(view, pose);
  const order = view.parts
    .map((p, i) => ({ p, i, z: pose.parts?.[p.name]?.z ?? p.z ?? 0 }))
    .sort((a, b) => a.z - b.z || a.i - b.i);
  const img = createImage(CELL, CELL);
  const eyes = pose.eyes ?? 0, mouth = pose.mouth ?? 0;
  for (const { p } of order) {
    if (pose.parts?.[p.name]?.hidden) continue;
    const layer = p.role === "head" && (eyes > 0 || mouth > 0) && pose.view !== "back" ? paintFace(view, p.layer, eyes, mouth) : p.layer;
    drawTransformed(img, layer, world.get(p.name), { tint: pose.parts?.[p.name]?.tint ?? 1 });
  }
  if (!snap) return { image: img, ground: 0 };
  const g = groundRow(img, SOLID);
  const dy = g < 0 ? 0 : GROUND_ROW - g;
  return { image: dy ? shift(img, 0, dy) : img, ground: dy };
}
