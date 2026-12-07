// Raster helpers for the cut-out character rig (scripts/character-rig). Plain RGBA images as png.ts reads and writes
// them: { width, height, data: Uint8ClampedArray }, row by row, not premultiplied. CPU only, no image library.
import { createImage } from "../../../src/lib/mission/characters/png.ts";

export { createImage };

/** Pixels with at least this alpha count as solid (the same threshold as frame-pipeline.ts SOLID). */
export const SOLID = 128;

export const clone = (img) => ({ width: img.width, height: img.height, data: new Uint8ClampedArray(img.data) });

// ---------------------------------------------------------------------------------------------------------------------
// Polygons and masks.
// ---------------------------------------------------------------------------------------------------------------------
/** Even-odd point-in-polygon test; `poly` is [[x, y], ...] in pixel-centre coordinates. */
export function pointInPolygon(x, y, poly) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i], [xj, yj] = poly[j];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

/** A 0/1 mask of the pixels whose centres lie inside any of the polygons. */
export function polygonMask(width, height, polys) {
  const m = new Uint8Array(width * height);
  for (const poly of polys ?? []) {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const [x, y] of poly) { x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); }
    for (let y = Math.max(0, Math.floor(y0)); y <= Math.min(height - 1, Math.ceil(y1)); y++)
      for (let x = Math.max(0, Math.floor(x0)); x <= Math.min(width - 1, Math.ceil(x1)); x++)
        if (pointInPolygon(x + 0.5, y + 0.5, poly)) m[y * width + x] = 1;
  }
  return m;
}

/**
 * Fills the `target` pixels of `img` (a 0/1 mask) outwards from the image's own solid pixels: each pass gives every
 * unfilled target pixel next to a filled one the mean colour of its filled neighbours, until none is left. Used to paint
 * what lies under a part (the torso behind an arm, the top of a leg under a coat), so moving the part shows plausible
 * cloth rather than a hole. Filled pixels become opaque. Returns the number of pixels filled.
 */
export function inpaint(img, target, seedAlpha = 200) {
  const { width: w, height: h, data: d } = img;
  const filled = new Uint8Array(w * h);
  let todo = 0;
  for (let i = 0; i < w * h; i++) {
    if (target[i] && d[i * 4 + 3] < seedAlpha) todo++;
    else if (d[i * 4 + 3] >= seedAlpha) filled[i] = 1;
  }
  let total = 0;
  for (let pass = 0; todo > 0 && pass < 512; pass++) {
    const next = [];
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const i = y * w + x;
      if (!target[i] || filled[i]) continue;
      let n = 0, r = 0, g = 0, b = 0;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        if (!dx && !dy) continue;
        const xx = x + dx, yy = y + dy;
        if (xx < 0 || yy < 0 || xx >= w || yy >= h) continue;
        const j = yy * w + xx;
        if (!filled[j]) continue;
        n++; r += d[j * 4]; g += d[j * 4 + 1]; b += d[j * 4 + 2];
      }
      if (n) next.push(i, r / n, g / n, b / n);
    }
    if (!next.length) break;
    for (let k = 0; k < next.length; k += 4) {
      const i = next[k];
      d[i * 4] = next[k + 1]; d[i * 4 + 1] = next[k + 2]; d[i * 4 + 2] = next[k + 3]; d[i * 4 + 3] = 255;
      filled[i] = 1; todo--; total++;
    }
  }
  return total;
}

// ---------------------------------------------------------------------------------------------------------------------
// Affine transforms: [a, b, c, d, e, f] maps (x, y) to (a x + c y + e, b x + d y + f).
// ---------------------------------------------------------------------------------------------------------------------
export const IDENTITY = [1, 0, 0, 1, 0, 0];
export const multiply = (m, n) => [
  m[0] * n[0] + m[2] * n[1], m[1] * n[0] + m[3] * n[1],
  m[0] * n[2] + m[2] * n[3], m[1] * n[2] + m[3] * n[3],
  m[0] * n[4] + m[2] * n[5] + m[4], m[1] * n[4] + m[3] * n[5] + m[5],
];
export const translate = (x, y) => [1, 0, 0, 1, x, y];
export const rotate = (deg) => { const r = (deg * Math.PI) / 180, c = Math.cos(r), s = Math.sin(r); return [c, s, -s, c, 0, 0]; };
export const scale = (sx, sy) => [sx, 0, 0, sy, 0, 0];
export const apply = (m, [x, y]) => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
export function invert(m) {
  const det = m[0] * m[3] - m[1] * m[2];
  if (Math.abs(det) < 1e-12) throw new Error("singular transform");
  const a = m[3] / det, b = -m[1] / det, c = -m[2] / det, d = m[0] / det;
  return [a, b, c, d, -(a * m[4] + c * m[5]), -(b * m[4] + d * m[5])];
}
/**
 * A part's local transform about its pivot: move to the pivot, scale, rotate, offset, move back. Positive degrees turn
 * clockwise on screen (y points down), so a leg hanging from its pivot swings its foot to screen left for a positive
 * angle.
 */
export const aboutPivot = ([px, py], { rot = 0, dx = 0, dy = 0, sx = 1, sy = 1 } = {}) =>
  multiply(translate(px + dx, py + dy), multiply(rotate(rot), multiply(scale(sx, sy), translate(-px, -py))));

/**
 * Draws `src` transformed by `m` over `dst` ("source over"), sampling bilinearly in premultiplied alpha so transformed
 * edges stay clean (no dark or coloured fringe). Only the destination box the transformed source can reach is visited.
 */
export function drawTransformed(dst, src, m, opts = {}) {
  const inv = invert(m);
  const { width: sw, height: sh, data: s } = src;
  const corners = [[0, 0], [sw, 0], [0, sh], [sw, sh]].map((p) => apply(m, p));
  const x0 = Math.max(0, Math.floor(Math.min(...corners.map((p) => p[0])))), x1 = Math.min(dst.width - 1, Math.ceil(Math.max(...corners.map((p) => p[0]))));
  const y0 = Math.max(0, Math.floor(Math.min(...corners.map((p) => p[1])))), y1 = Math.min(dst.height - 1, Math.ceil(Math.max(...corners.map((p) => p[1]))));
  const d = dst.data;
  const tint = opts.tint ?? 1;
  for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
    // Pixel centres: (x + 0.5, y + 0.5) in the destination maps to a continuous source point; sample at centres.
    const u = inv[0] * (x + 0.5) + inv[2] * (y + 0.5) + inv[4] - 0.5;
    const v = inv[1] * (x + 0.5) + inv[3] * (y + 0.5) + inv[5] - 0.5;
    if (u < -1 || v < -1 || u > sw || v > sh) continue;
    const ux = Math.floor(u), vy = Math.floor(v), fx = u - ux, fy = v - vy;
    let a = 0, r = 0, g = 0, b = 0;
    for (let k = 0; k < 4; k++) {
      const xx = ux + (k & 1), yy = vy + (k >> 1);
      if (xx < 0 || yy < 0 || xx >= sw || yy >= sh) continue;
      const wgt = (k & 1 ? fx : 1 - fx) * (k >> 1 ? fy : 1 - fy);
      const i = (yy * sw + xx) * 4, al = (s[i + 3] / 255) * wgt;
      a += al; r += s[i] * al; g += s[i + 1] * al; b += s[i + 2] * al;
    }
    if (a <= 1 / 512) continue;
    const j = (y * dst.width + x) * 4, da = d[j + 3] / 255;
    const oa = a + da * (1 - a);
    // r, g, b are premultiplied by a here.
    d[j] = (r * tint + d[j] * da * (1 - a)) / oa;
    d[j + 1] = (g * tint + d[j + 1] * da * (1 - a)) / oa;
    d[j + 2] = (b * tint + d[j + 2] * da * (1 - a)) / oa;
    d[j + 3] = oa * 255;
  }
}

/** A copy shifted by whole pixels (pixels moved outside are dropped). */
export function shift(img, dx, dy) {
  const o = createImage(img.width, img.height);
  for (let y = 0; y < img.height; y++) {
    const sy = y - dy;
    if (sy < 0 || sy >= img.height) continue;
    for (let x = 0; x < img.width; x++) {
      const sx = x - dx;
      if (sx < 0 || sx >= img.width) continue;
      const i = (y * img.width + x) * 4, j = (sy * img.width + sx) * 4;
      o.data[i] = img.data[j]; o.data[i + 1] = img.data[j + 1]; o.data[i + 2] = img.data[j + 2]; o.data[i + 3] = img.data[j + 3];
    }
  }
  return o;
}

export function mirror(img) {
  const o = createImage(img.width, img.height);
  for (let y = 0; y < img.height; y++) for (let x = 0; x < img.width; x++) {
    const i = (y * img.width + x) * 4, j = (y * img.width + (img.width - 1 - x)) * 4;
    for (let k = 0; k < 4; k++) o.data[i + k] = img.data[j + k];
  }
  return o;
}

/** Copies `src` onto `dst` at (dx, dy), source over. */
export function over(dst, src, dx, dy) {
  for (let y = 0; y < src.height; y++) for (let x = 0; x < src.width; x++) {
    const X = x + dx, Y = y + dy;
    if (X < 0 || Y < 0 || X >= dst.width || Y >= dst.height) continue;
    const i = (y * src.width + x) * 4, j = (Y * dst.width + X) * 4;
    const a = src.data[i + 3] / 255; if (!a) continue;
    const da = dst.data[j + 3] / 255, oa = a + da * (1 - a);
    for (let k = 0; k < 3; k++) dst.data[j + k] = (src.data[i + k] * a + dst.data[j + k] * da * (1 - a)) / oa;
    dst.data[j + 3] = oa * 255;
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// Measures.
// ---------------------------------------------------------------------------------------------------------------------
/** Bounds of the solid pixels, [x0, y0, x1, y1] inclusive, or null if there are none. */
export function solidBounds(img, min = SOLID) {
  let x0 = Infinity, y0 = Infinity, x1 = -1, y1 = -1;
  for (let y = 0; y < img.height; y++) for (let x = 0; x < img.width; x++)
    if (img.data[(y * img.width + x) * 4 + 3] >= min) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
  return x1 < 0 ? null : [x0, y0, x1, y1];
}

/** The lowest row with a solid pixel (the ground contact), or -1. */
export function groundRow(img, min = SOLID) {
  for (let y = img.height - 1; y >= 0; y--) for (let x = 0; x < img.width; x++) if (img.data[(y * img.width + x) * 4 + 3] >= min) return y;
  return -1;
}

/** Mean x of the solid pixels in the bottom `rows` rows above the ground row: where the feet are. */
export function footCentre(img, rows = 6, min = SOLID) {
  const g = groundRow(img, min);
  let n = 0, sx = 0;
  for (let y = Math.max(0, g - rows + 1); y <= g; y++) for (let x = 0; x < img.width; x++) if (img.data[(y * img.width + x) * 4 + 3] >= min) { n++; sx += x; }
  return n ? sx / n : NaN;
}

/** Sizes of the 8-connected components of solid pixels, largest first. */
export function components(img, min = SOLID) {
  const { width: w, height: h, data: d } = img;
  const seen = new Uint8Array(w * h), sizes = [], stack = [];
  for (let i = 0; i < w * h; i++) {
    if (seen[i] || d[i * 4 + 3] < min) continue;
    let n = 0; stack.push(i); seen[i] = 1;
    while (stack.length) {
      const p = stack.pop(); n++;
      const x = p % w, y = (p - x) / w;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const xx = x + dx, yy = y + dy;
        if (xx < 0 || yy < 0 || xx >= w || yy >= h) continue;
        const q = yy * w + xx;
        if (!seen[q] && d[q * 4 + 3] >= min) { seen[q] = 1; stack.push(q); }
      }
    }
    sizes.push(n);
  }
  return sizes.sort((a, b) => b - a);
}

/** A box blur of colour, weighted by alpha, inside the image's own alpha (alpha itself is unchanged). */
export function blurInside(img, radius) {
  const { width: w, height: h, data: d } = img;
  const o = clone(img);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = (y * w + x) * 4;
    if (!d[i + 3]) continue;
    let n = 0, r = 0, g = 0, b = 0;
    for (let yy = Math.max(0, y - radius); yy <= Math.min(h - 1, y + radius); yy++)
      for (let xx = Math.max(0, x - radius); xx <= Math.min(w - 1, x + radius); xx++) {
        const j = (yy * w + xx) * 4, a = d[j + 3];
        n += a; r += d[j] * a; g += d[j + 1] * a; b += d[j + 2] * a;
      }
    o.data[i] = r / n; o.data[i + 1] = g / n; o.data[i + 2] = b / n;
  }
  return o;
}

export const parseHex = (c) => [parseInt(c.slice(1, 3), 16), parseInt(c.slice(3, 5), 16), parseInt(c.slice(5, 7), 16)];

/**
 * Scales an image down by `k` (0 < k <= 1) by area averaging in premultiplied alpha: each output pixel is the coverage
 * weighted mean of the source pixels under it, so edges stay clean and nothing is sharpened or invented.
 */
export function downscale(img, k) {
  if (!(k > 0 && k <= 1)) throw new Error("downscale needs 0 < k <= 1");
  const W = Math.max(1, Math.round(img.width * k)), H = Math.max(1, Math.round(img.height * k));
  const sx = img.width / W, sy = img.height / H;
  const o = createImage(W, H);
  for (let Y = 0; Y < H; Y++) for (let X = 0; X < W; X++) {
    const x0 = X * sx, x1 = x0 + sx, y0 = Y * sy, y1 = y0 + sy;
    let a = 0, r = 0, g = 0, b = 0, area = 0;
    for (let y = Math.floor(y0); y < Math.ceil(y1); y++) {
      const wy = Math.min(y + 1, y1) - Math.max(y, y0);
      for (let x = Math.floor(x0); x < Math.ceil(x1); x++) {
        const wx = Math.min(x + 1, x1) - Math.max(x, x0), wgt = wx * wy;
        const i = (y * img.width + x) * 4, al = (img.data[i + 3] / 255) * wgt;
        area += wgt; a += al; r += img.data[i] * al; g += img.data[i + 1] * al; b += img.data[i + 2] * al;
      }
    }
    const j = (Y * W + X) * 4;
    if (a > 0) { o.data[j] = r / a; o.data[j + 1] = g / a; o.data[j + 2] = b / a; }
    o.data[j + 3] = (a / area) * 255;
  }
  return o;
}
