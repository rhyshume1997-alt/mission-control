import { z } from "zod";
import { characterIds, isoDirections, stateIds, type Animation, type IsoDirection } from "./manifest.ts";

/**
 * The character asset pipeline: turns a reference sheet (a grid of drawn frames) into runtime frame strips for the
 * character pack, on the pack's shared cell (256 × 256) with every frame standing on the shared ground point
 * (128, 244), and writes the manifest entries for them. `scripts/character-frames.mjs` is the command; this module is
 * the image work, kept pure (plain RGBA arrays, no files, no browser) so every step is unit tested.
 *
 * It follows the method first used by hand for Sys's frames (`scripts/convert-sys-frames.mjs`): cut each frame out,
 * remove the flat background with soft, de-fringed edges, keep the figure and drop stray specks, then place every frame
 * so the lowest solid pixels sit on the ground line and the head stays on one vertical line (so walking does not sway
 * and a mirrored frame does not jump). No frame is stretched; a whole sheet may be scaled by one factor.
 *
 * Nothing here draws or invents frames: it only cuts, cleans and aligns what the artwork already contains.
 */

export type Rgba = { width: number; height: number; data: Uint8ClampedArray };
export const createImage = (width: number, height: number): Rgba => ({ width, height, data: new Uint8ClampedArray(width * height * 4) });

// ---------------------------------------------------------------------------------------------------------------------
// The spec: a small JSON file next to the sheet.
// ---------------------------------------------------------------------------------------------------------------------
const hexColour = z.string().regex(/^#[0-9a-fA-F]{6}$/, "a colour like #ff00ff");
const box = z.tuple([z.number().int().min(0), z.number().int().min(0), z.number().int().min(1), z.number().int().min(1)]);
const grid = z.object({
  x: z.number().int().min(0), y: z.number().int().min(0),
  width: z.number().int().min(1), height: z.number().int().min(1),
  count: z.number().int().min(1).max(64),
  /** Frames per row before wrapping to the next row of the grid. Defaults to all in one row. */
  columns: z.number().int().min(1).optional(),
  gapX: z.number().int().min(0).default(0), gapY: z.number().int().min(0).default(0),
});
const frameSource = z.union([z.object({ grid }), z.object({ frames: z.array(box).min(1).max(64) })]);
const background = z.discriminatedUnion("mode", [
  z.object({ mode: z.literal("none") }),
  /** A saturated key colour (magenta, green): transparency from how strongly a pixel shows the key's own channels. */
  z.object({
    mode: z.literal("chroma"), colour: hexColour,
    /** Shares of the background's key strength: below `[0]` is solid figure, above `[1]` is background. */
    threshold: z.tuple([z.number().min(0).max(1), z.number().min(0).max(1)]).default([0.12, 0.85]),
    /** How many pixels in from a transparent pixel the key colour's spill is removed (halo removal). 0 turns it off. */
    defringe: z.number().int().min(0).max(8).default(2),
  }),
  /** A flat light or dark background: transparency from colour distance. `auto` takes the frame's border colour. */
  z.object({
    mode: z.literal("distance"), colour: z.union([hexColour, z.literal("auto")]).default("auto"),
    tolerance: z.number().min(0).max(441).default(24), softness: z.number().min(1).max(441).default(40),
    /** Only remove background reachable from the frame's edge, so light details inside the figure stay (Sys's sheet). */
    connected: z.boolean().default(true),
  }),
]);
const stateSpec = z.object({
  loop: z.boolean(),
  /** One duration for every frame, or one per frame. */
  durationMs: z.union([z.number().int().min(16).max(10_000), z.array(z.number().int().min(16).max(10_000)).min(1).max(64)]),
  /** The two drawn directions only: south-east (three-quarter front) and north-east (three-quarter back), both facing the
   * viewer's right. West-facing views are these mirrored by the renderer, so they are never drawn or listed. */
  directions: z.partialRecord(z.enum(isoDirections), frameSource).refine((d) => Object.keys(d).length > 0, "at least one direction"),
});
export const pipelineSpecSchema = z.object({
  character: z.enum(characterIds),
  /** The reference sheet, relative to the repository. */
  sheet: z.string().min(1),
  /** Where the strips are written, relative to the repository; must be inside the character pack. */
  outDir: z.string().regex(/^public\/characters\/v\d+\.\d+\/[a-z0-9][a-z0-9/_-]*$/, "a folder inside public/characters/<version>/"),
  cell: z.tuple([z.number().int().min(16).max(1024), z.number().int().min(16).max(1024)]).default([256, 256]),
  ground: z.tuple([z.number().int(), z.number().int()]).default([128, 244]),
  background,
  /** What stays on the vertical line through the ground point: the head (default, steady when walking), the box's
   * centre, or the feet. */
  anchor: z.enum(["head", "box", "feet"]).default("head"),
  /** Shrinks (or, rarely, enlarges) every frame by one factor. 1 keeps the sheet's own pixels. */
  scale: z.number().min(0.1).max(2).default(1),
  /** Separate pieces smaller than this many pixels are dropped as specks. */
  minPiece: z.number().int().min(0).default(40),
  /** Written to each manifest entry's `kind`, so the lab can say what the frames are. */
  kind: z.string().min(1).max(60),
  states: z.partialRecord(z.enum(stateIds), stateSpec).refine((s) => Object.keys(s).length > 0, "at least one state"),
}).superRefine((s, ctx) => {
  const [w, h] = s.cell;
  if (s.ground[0] < 0 || s.ground[0] >= w || s.ground[1] < 1 || s.ground[1] > h) ctx.addIssue({ code: "custom", message: "the ground point must lie inside the cell", path: ["ground"] });
  for (const [state, st] of Object.entries(s.states)) {
    for (const [dir, src] of Object.entries(st!.directions)) {
      const n = frameBoxes(src!).length;
      if (Array.isArray(st!.durationMs) && st!.durationMs.length !== n) ctx.addIssue({ code: "custom", message: `${state}.${dir}: ${n} frames but ${st!.durationMs.length} durations`, path: ["states", state, "durationMs"] });
    }
  }
});
export type PipelineSpec = z.infer<typeof pipelineSpecSchema>;
export type FrameSource = z.infer<typeof frameSource>;

/** Parses and checks a spec; the error names the first problem in plain words. */
export function parseSpec(raw: unknown): PipelineSpec {
  const r = pipelineSpecSchema.safeParse(raw);
  if (!r.success) {
    const i = r.error.issues[0]!;
    throw new Error(`frame spec: ${i.path.join(".") || "(top level)"}: ${i.message}`);
  }
  return r.data;
}

/** The frame rectangles of a source, `[x, y, width, height]` on the sheet, in playing order. */
export function frameBoxes(src: FrameSource): [number, number, number, number][] {
  if ("frames" in src) return src.frames;
  const g = src.grid;
  const cols = g.columns ?? g.count;
  return Array.from({ length: g.count }, (_, i) => [g.x + (i % cols) * (g.width + (g.gapX ?? 0)), g.y + Math.floor(i / cols) * (g.height + (g.gapY ?? 0)), g.width, g.height]);
}

// ---------------------------------------------------------------------------------------------------------------------
// Image steps.
// ---------------------------------------------------------------------------------------------------------------------
export const parseHex = (c: string): [number, number, number] => [parseInt(c.slice(1, 3), 16), parseInt(c.slice(3, 5), 16), parseInt(c.slice(5, 7), 16)];

/** Copies a rectangle out of an image. Anything outside the image is an error, so a wrong spec fails loudly. */
export function crop(img: Rgba, [x, y, w, h]: [number, number, number, number]): Rgba {
  if (x + w > img.width || y + h > img.height) throw new Error(`frame box ${x},${y} ${w}×${h} runs off the ${img.width}×${img.height} sheet`);
  const out = createImage(w, h);
  for (let r = 0; r < h; r++) out.data.set(img.data.subarray(((y + r) * img.width + x) * 4, ((y + r) * img.width + x + w) * 4), r * w * 4);
  return out;
}

/**
 * How strongly a colour shows a saturated key colour: the weakest of the key's strong channels minus the strongest of
 * its weak ones. Magenta (strong red and blue, weak green) gives 255 for pure magenta, about 0 for black, grey, white or
 * blue, and something in between where a figure's edge was blended with the background.
 */
export function keyStrength(r: number, g: number, b: number, key: [number, number, number]): number {
  const c = [r, g, b];
  let strong = 255, weak = 0, nStrong = 0, nWeak = 0;
  for (let i = 0; i < 3; i++) {
    if (key[i]! >= 128) { strong = Math.min(strong, c[i]!); nStrong++; } else { weak = Math.max(weak, c[i]!); nWeak++; }
  }
  if (!nStrong || !nWeak) throw new Error("chroma keying needs a saturated key colour (such as #ff00ff or #00ff00); use the distance mode for grey, white or black");
  return strong - weak;
}

const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);

/**
 * Removes the background. Returns a new image whose alpha is the figure's coverage, with edge pixels un-blended from the
 * background colour (so no coloured halo) and, for chroma keys, the key's spill taken out of the outer few pixels.
 * The background may vary down the frame (a sheet that darkens towards the bottom): each row's background colour is
 * measured from that row's own left and right edges.
 */
export function removeBackground(img: Rgba, bg: PipelineSpec["background"]): Rgba {
  const out: Rgba = { width: img.width, height: img.height, data: new Uint8ClampedArray(img.data) };
  if (bg.mode === "none") return out;
  const { width: w, height: h, data: d } = img;
  const o = out.data;
  const at = (x: number, y: number) => (y * w + x) * 4;

  if (bg.mode === "chroma") {
    const key = parseHex(bg.colour);
    const K0 = keyStrength(...key, key);
    // Each row's background: the mean of the edge pixels that look like the key, carried from the nearest row if none do.
    const rowBg: ([number, number, number] | null)[] = [];
    for (let y = 0; y < h; y++) {
      let n = 0, r = 0, g = 0, b = 0;
      for (const x of [0, 1, 2, w - 3, w - 2, w - 1]) {
        if (x < 0 || x >= w) continue;
        const i = at(x, y);
        if (keyStrength(d[i]!, d[i + 1]!, d[i + 2]!, key) >= K0 * 0.5) { n++; r += d[i]!; g += d[i + 1]!; b += d[i + 2]!; }
      }
      rowBg.push(n ? [r / n, g / n, b / n] : null);
    }
    for (let y = 0; y < h; y++) if (!rowBg[y]) {
      let k = 1;
      while (k < h && !rowBg[y - k] && !rowBg[y + k]) k++;
      rowBg[y] = rowBg[y - k] ?? rowBg[y + k] ?? key;
    }
    const [lo, hi] = bg.threshold;
    for (let y = 0; y < h; y++) {
      const B = rowBg[y]!;
      const KB = Math.max(1, keyStrength(...B, key));
      for (let x = 0; x < w; x++) {
        const i = at(x, y);
        const k = keyStrength(d[i]!, d[i + 1]!, d[i + 2]!, key);
        const alpha = 1 - clamp01((k / KB - lo) / Math.max(1e-6, hi - lo));
        writeUnblended(o, d, i, alpha, B);
      }
    }
    if (bg.defringe > 0) despill(out, key, bg.defringe);
    return out;
  }

  // Distance from a flat colour.
  const border: number[][] = [];
  for (let x = 0; x < w; x++) border.push([...d.subarray(at(x, 0), at(x, 0) + 3)], [...d.subarray(at(x, h - 1), at(x, h - 1) + 3)]);
  for (let y = 0; y < h; y++) border.push([...d.subarray(at(0, y), at(0, y) + 3)], [...d.subarray(at(w - 1, y), at(w - 1, y) + 3)]);
  const median = (k: number) => border.map((p) => p[k]!).sort((a, b) => a - b)[border.length >> 1]!;
  const B: [number, number, number] = bg.colour === "auto" ? [median(0), median(1), median(2)] : parseHex(bg.colour);
  const alphaOf = (i: number) => clamp01((Math.hypot(d[i]! - B[0], d[i + 1]! - B[1], d[i + 2]! - B[2]) - bg.tolerance) / bg.softness);
  let reach: Uint8Array | null = null;
  if (bg.connected) {
    // Background is only what the frame's edge can reach through background-like pixels (the Sys method).
    reach = new Uint8Array(w * h);
    const stack: number[] = [];
    for (let x = 0; x < w; x++) stack.push(x, (h - 1) * w + x);
    for (let y = 0; y < h; y++) stack.push(y * w, y * w + w - 1);
    while (stack.length) {
      const p = stack.pop()!;
      if (reach[p] || alphaOf(p * 4) >= 1) continue;
      reach[p] = 1;
      const x = p % w, y = (p / w) | 0;
      if (x > 0) stack.push(p - 1);
      if (x < w - 1) stack.push(p + 1);
      if (y > 0) stack.push(p - w);
      if (y < h - 1) stack.push(p + w);
    }
  }
  for (let p = 0; p < w * h; p++) writeUnblended(o, d, p * 4, reach && !reach[p] ? 1 : alphaOf(p * 4), B);
  return out;
}

/** Writes a pixel with coverage `alpha`, removing the background colour it was blended with. */
function writeUnblended(o: Uint8ClampedArray, d: Uint8ClampedArray, i: number, alpha: number, B: [number, number, number]) {
  const a = Math.round(alpha * 255);
  if (a <= 0) { o[i] = o[i + 1] = o[i + 2] = o[i + 3] = 0; return; }
  const f = a / 255;
  for (let c = 0; c < 3; c++) o[i + c] = f >= 1 ? d[i + c]! : Math.round((d[i + c]! - (1 - f) * B[c]!) / f);
  o[i + 3] = (d[i + 3]! * a) / 255;
}

/** Takes the key colour's spill out of pixels within `band` pixels of transparency (the edge), never the inside. */
function despill(img: Rgba, key: [number, number, number], band: number) {
  const { width: w, height: h, data: o } = img;
  // Distance (in pixels, chessboard) from the nearest transparent pixel, up to `band`.
  const dist = new Uint8Array(w * h).fill(255);
  let frontier: number[] = [];
  for (let p = 0; p < w * h; p++) if (o[p * 4 + 3] === 0) { dist[p] = 0; frontier.push(p); }
  for (let step = 1; step <= band; step++) {
    const next: number[] = [];
    for (const p of frontier) {
      const x = p % w, y = (p / w) | 0;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const nx = x + dx, ny = y + dy;
        if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
        const q = ny * w + nx;
        if (dist[q]! > step) { dist[q] = step; next.push(q); }
      }
    }
    frontier = next;
  }
  for (let p = 0; p < w * h; p++) {
    if (dist[p] === 0 || dist[p]! > band) continue;
    const i = p * 4;
    const s = keyStrength(o[i]!, o[i + 1]!, o[i + 2]!, key);
    if (s <= 0) continue;
    for (let c = 0; c < 3; c++) if (key[c]! >= 128) o[i + c] = o[i + c]! - s;
  }
}

/**
 * Keeps the figure: the largest connected piece, plus any piece of at least `minPiece` pixels touching its box (a held
 * object, a loose scarf end). Drops specks and anything far away (a neighbouring frame's edge, a label).
 */
export function keepFigure(img: Rgba, minPiece: number): Rgba {
  const { width: w, height: h, data: d } = img;
  const label = new Int32Array(w * h).fill(-1);
  const pieces: { n: number; x0: number; x1: number; y0: number; y1: number }[] = [];
  for (let p = 0; p < w * h; p++) {
    if (d[p * 4 + 3] === 0 || label[p]! >= 0) continue;
    const id = pieces.length, q = [p];
    const pc = { n: 0, x0: w, x1: 0, y0: h, y1: 0 };
    label[p] = id;
    while (q.length) {
      const r = q.pop()!;
      pc.n++;
      const x = r % w, y = (r / w) | 0;
      pc.x0 = Math.min(pc.x0, x); pc.x1 = Math.max(pc.x1, x); pc.y0 = Math.min(pc.y0, y); pc.y1 = Math.max(pc.y1, y);
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const nx = x + dx, ny = y + dy;
        if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
        const s = ny * w + nx;
        if (d[s * 4 + 3] !== 0 && label[s]! < 0) { label[s] = id; q.push(s); }
      }
    }
    pieces.push(pc);
  }
  const out: Rgba = { width: w, height: h, data: new Uint8ClampedArray(d) };
  if (!pieces.length) return out;
  const main = pieces.reduce((a, b) => (b.n > a.n ? b : a));
  const keep = pieces.map((pc) => pc === main || (pc.n >= minPiece && pc.x1 >= main.x0 - 2 && pc.x0 <= main.x1 + 2 && pc.y1 >= main.y0 - 2 && pc.y0 <= main.y1 + 2));
  for (let p = 0; p < w * h; p++) if (label[p]! >= 0 && !keep[label[p]!]) out.data.fill(0, p * 4, p * 4 + 4);
  return out;
}

/** A pixel counts as solid figure from this alpha up (faint edges and shadows below it do not set the ground). */
export const SOLID = 128;

export type Measure = {
  /** Box of every visible pixel. */
  box: { x0: number; x1: number; y0: number; y1: number } | null;
  /** The lowest row with solid figure in it (the feet), or -1 when empty. */
  groundRow: number;
  /** Horizontal anchor (see `anchor` in the spec), in pixels, fractional. */
  anchorX: number;
  solid: number;
};
export function measure(img: Rgba, anchor: PipelineSpec["anchor"] = "head"): Measure {
  const { width: w, height: h, data: d } = img;
  let x0 = w, x1 = -1, y0 = h, y1 = -1, groundRow = -1, solid = 0;
  let sy0 = h, sy1 = -1;
  for (let y = 0; y < h; y++) {
    let rowSolid = 0;
    for (let x = 0; x < w; x++) {
      const a = d[(y * w + x) * 4 + 3]!;
      if (a > 0) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
      if (a >= SOLID) rowSolid++;
    }
    solid += rowSolid;
    if (rowSolid >= 1) { groundRow = y; sy0 = Math.min(sy0, y); sy1 = y; }
  }
  if (x1 < 0) return { box: null, groundRow: -1, anchorX: w / 2, solid: 0 };
  let from = sy0, to = sy1;
  if (anchor === "head") to = sy0 + Math.max(1, Math.round((sy1 - sy0) * 0.35));
  if (anchor === "feet") from = sy1 - Math.max(1, Math.round((sy1 - sy0) * 0.1));
  let sum = 0, n = 0;
  if (anchor === "box") { sum = (x0 + x1 + 1) / 2; n = 1; }
  else for (let y = Math.max(0, from); y <= to; y++) for (let x = 0; x < w; x++) { const a = d[(y * w + x) * 4 + 3]!; if (a >= SOLID) { sum += x + 0.5; n++; } }
  return { box: { x0, x1, y0, y1 }, groundRow, anchorX: n ? sum / n : (x0 + x1 + 1) / 2, solid };
}

/** Scales an image by `k` (area-averaged, on premultiplied colour so edges do not darken or halo). */
export function resample(img: Rgba, k: number): Rgba {
  if (k === 1) return img;
  const W = Math.max(1, Math.round(img.width * k)), H = Math.max(1, Math.round(img.height * k));
  const out = createImage(W, H);
  const n = Math.max(1, Math.ceil(1 / k)) + 1; // samples per axis per output pixel
  const { width: w, height: h, data: d } = img;
  const sample = (fx: number, fy: number, acc: number[]) => {
    const x = Math.min(w - 1, Math.max(0, fx - 0.5)), y = Math.min(h - 1, Math.max(0, fy - 0.5));
    const xa = Math.floor(x), ya = Math.floor(y), xb = Math.min(w - 1, xa + 1), yb = Math.min(h - 1, ya + 1), tx = x - xa, ty = y - ya;
    for (const [px, py, wt] of [[xa, ya, (1 - tx) * (1 - ty)], [xb, ya, tx * (1 - ty)], [xa, yb, (1 - tx) * ty], [xb, yb, tx * ty]] as const) {
      const i = (py * w + px) * 4, a = d[i + 3]! / 255;
      acc[0]! += d[i]! * a * wt; acc[1]! += d[i + 1]! * a * wt; acc[2]! += d[i + 2]! * a * wt; acc[3]! += a * wt;
    }
  };
  for (let Y = 0; Y < H; Y++) for (let X = 0; X < W; X++) {
    const acc = [0, 0, 0, 0];
    for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) sample((X + (i + 0.5) / n) / k, (Y + (j + 0.5) / n) / k, acc);
    const a = acc[3]! / (n * n), o = (Y * W + X) * 4;
    if (a <= 0) continue;
    out.data[o] = acc[0]! / (n * n) / a; out.data[o + 1] = acc[1]! / (n * n) / a; out.data[o + 2] = acc[2]! / (n * n) / a; out.data[o + 3] = a * 255;
  }
  return out;
}

/** Copies `src` onto `dst` at an integer offset, clipping at the edges. Returns how many visible pixels fell off. */
export function blit(dst: Rgba, src: Rgba, dx: number, dy: number): number {
  let lost = 0;
  for (let y = 0; y < src.height; y++) for (let x = 0; x < src.width; x++) {
    const i = (y * src.width + x) * 4;
    if (src.data[i + 3] === 0) continue;
    const X = x + dx, Y = y + dy;
    if (X < 0 || Y < 0 || X >= dst.width || Y >= dst.height) { lost++; continue; }
    dst.data.set(src.data.subarray(i, i + 4), (Y * dst.width + X) * 4);
  }
  return lost;
}

/** Mirrors an image left to right. */
export function mirror(img: Rgba): Rgba {
  const out = createImage(img.width, img.height);
  for (let y = 0; y < img.height; y++) for (let x = 0; x < img.width; x++) {
    const s = (y * img.width + x) * 4, t = (y * img.width + (img.width - 1 - x)) * 4;
    out.data.set(img.data.subarray(s, s + 4), t);
  }
  return out;
}

// ---------------------------------------------------------------------------------------------------------------------
// One frame, end to end, and the checks every output frame must pass.
// ---------------------------------------------------------------------------------------------------------------------
export type FrameReport = { box: [number, number, number, number]; width: number; height: number; groundRow: number; anchorX: number; clippedPixels: number };

/** Cuts, cleans and places one frame on its cell: lowest solid pixels on the row just above the ground line, anchor on it. */
export function processFrame(sheet: Rgba, frameBox: [number, number, number, number], spec: PipelineSpec): { cell: Rgba; report: FrameReport } {
  const cleaned = keepFigure(removeBackground(crop(sheet, frameBox), spec.background), spec.minPiece);
  const scaled = resample(cleaned, spec.scale);
  const m = measure(scaled, spec.anchor);
  if (!m.box || m.groundRow < 0) throw new Error(`frame at ${frameBox.join(",")} is empty after the background was removed: check the box and the background setting`);
  const cell = createImage(spec.cell[0], spec.cell[1]);
  const dx = Math.round(spec.ground[0] - m.anchorX), dy = spec.ground[1] - 1 - m.groundRow;
  const clippedPixels = blit(cell, scaled, dx, dy);
  return { cell, report: { box: frameBox, width: m.box.x1 - m.box.x0 + 1, height: m.box.y1 - m.box.y0 + 1, groundRow: m.groundRow, anchorX: +m.anchorX.toFixed(2), clippedPixels } };
}

export type FrameCheck = { ok: boolean; problems: string[]; groundRow: number; anchorX: number; keyResidue: number };
/**
 * Checks one output frame: right size, not empty, nothing touching the cell's top or sides (so nothing was cut off),
 * no solid pixel below the ground line, the lowest solid row exactly on the ground line, the anchor within a pixel of
 * the ground point, and (for a chroma key) no pixel still showing the key colour.
 */
export function checkFrame(cell: Rgba, o: { cell: [number, number]; ground: [number, number]; anchor?: PipelineSpec["anchor"]; key?: string }): FrameCheck {
  const problems: string[] = [];
  const [W, H] = o.cell;
  if (cell.width !== W || cell.height !== H) problems.push(`frame is ${cell.width}×${cell.height}, not ${W}×${H}`);
  const m = measure(cell, o.anchor ?? "head");
  if (m.solid < 50) problems.push("frame is empty or nearly empty");
  const a = (x: number, y: number) => cell.data[(y * cell.width + x) * 4 + 3]!;
  let edge = 0;
  for (let x = 0; x < cell.width; x++) if (a(x, 0)) edge++;
  for (let y = 0; y < cell.height; y++) { if (a(0, y)) edge++; if (a(cell.width - 1, y)) edge++; }
  if (edge) problems.push(`${edge} visible pixels touch the cell's top or sides: the figure may be cut off`);
  let below = 0;
  for (let y = o.ground[1]; y < cell.height; y++) for (let x = 0; x < cell.width; x++) if (a(x, y) >= SOLID) below++;
  if (below) problems.push(`${below} solid pixels below the ground line`);
  if (m.groundRow !== o.ground[1] - 1) problems.push(`feet are on row ${m.groundRow}, not on the ground line (row ${o.ground[1] - 1})`);
  if (Math.abs(m.anchorX - o.ground[0]) > 1) problems.push(`anchor is at x ${m.anchorX.toFixed(1)}, not ${o.ground[0]}`);
  let keyResidue = 0;
  if (o.key) {
    const key = parseHex(o.key), K = keyStrength(...key, key);
    for (let p = 0; p < cell.width * cell.height; p++) {
      const i = p * 4;
      if (cell.data[i + 3]! > 0 && keyStrength(cell.data[i]!, cell.data[i + 1]!, cell.data[i + 2]!, key) > K * 0.25) keyResidue++;
    }
    if (keyResidue) problems.push(`${keyResidue} pixels still show the key colour (a halo)`);
  }
  return { ok: problems.length === 0, problems, groundRow: m.groundRow, anchorX: +m.anchorX.toFixed(2), keyResidue };
}

/** Splits a horizontal strip into its frames. */
export function splitStrip(strip: Rgba, frameWidth: number): Rgba[] {
  if (strip.width % frameWidth) throw new Error(`a ${strip.width} px strip does not divide into ${frameWidth} px frames`);
  return Array.from({ length: strip.width / frameWidth }, (_, i) => crop(strip, [i * frameWidth, 0, frameWidth, strip.height]));
}
/** Joins frames left to right into one strip. */
export function joinStrip(frames: Rgba[]): Rgba {
  const out = createImage(frames.reduce((n, f) => n + f.width, 0), frames[0]!.height);
  let x = 0;
  for (const f of frames) { blit(out, f, x, 0); x += f.width; }
  return out;
}

// ---------------------------------------------------------------------------------------------------------------------
// The whole sheet: strips, manifest entries and a report.
// ---------------------------------------------------------------------------------------------------------------------
export type StripOut = { state: (typeof stateIds)[number]; direction: IsoDirection; file: string; image: Rgba; animation: Animation; frames: FrameReport[]; checks: FrameCheck[] };

/** The file name of a strip, and its path inside the character pack (what the manifest's `sheet` holds). */
export function stripName(spec: PipelineSpec, state: string, direction: IsoDirection) {
  const file = `${spec.character}-${state}-${direction}.png`;
  const packDir = spec.outDir.replace(/^public\/characters\/v\d+\.\d+\//, "");
  return { file, packPath: `${packDir}/${file}` };
}

export function runPipeline(sheet: Rgba, spec: PipelineSpec): StripOut[] {
  const out: StripOut[] = [];
  const key = spec.background.mode === "chroma" ? spec.background.colour : undefined;
  for (const [state, st] of Object.entries(spec.states) as [StripOut["state"], NonNullable<PipelineSpec["states"][StripOut["state"]]>][]) {
    for (const [direction, src] of Object.entries(st.directions) as [IsoDirection, FrameSource][]) {
      const boxes = frameBoxes(src);
      const done = boxes.map((b) => processFrame(sheet, b, spec));
      const image = joinStrip(done.map((d) => d.cell));
      const checks = done.map((d) => checkFrame(d.cell, { cell: spec.cell, ground: spec.ground, anchor: spec.anchor, key }));
      const durationMs = Array.isArray(st.durationMs) ? st.durationMs : boxes.map(() => st.durationMs as number);
      const { file, packPath } = stripName(spec, state, direction);
      out.push({
        state, direction, file, image, frames: done.map((d) => d.report), checks,
        animation: { frames: boxes.length, frameSize: [spec.cell[0], spec.cell[1]], durationMs, loop: st.loop, sheet: packPath, kind: spec.kind },
      });
    }
  }
  return out;
}

/**
 * Puts the strips into a manifest (a plain JSON object, as read from manifest.json), under
 * `characters.<id>.states.<state>.directions.<se|ne>`. A state's own (non-directional) animation, if it has one, is
 * kept as it is, and so are directions this run did not produce. Returns a new object; the caller validates it with
 * `parseManifest` before writing it.
 */
export function mergeIntoManifest(manifest: Record<string, unknown>, character: string, strips: StripOut[]): Record<string, unknown> {
  const next = structuredClone(manifest) as { characters: Record<string, { states?: Record<string, { directions?: Record<string, unknown> }> }> };
  const c = next.characters[character];
  if (!c) throw new Error(`the manifest has no character "${character}"`);
  c.states ??= {};
  for (const s of strips) {
    const entry = (c.states[s.state] ??= {});
    entry.directions = { ...(entry.directions ?? {}), [s.direction]: s.animation };
  }
  return next as unknown as Record<string, unknown>;
}

/**
 * A check sheet for people: each strip's frames on a chequerboard and on the office floor colour, with the ground line
 * marked, and each direction's mirror (what the renderer shows for the west-facing headings) beside it.
 */
export function checkSheet(strips: StripOut[], cell: [number, number], ground: [number, number], floor: [number, number, number] = [0xd9, 0xb9, 0x8f]): Rgba {
  const cols = Math.max(...strips.map((s) => s.animation.frames));
  const [cw, ch] = cell;
  const rows = strips.length * 2;
  const out = createImage(cw * cols, ch * rows);
  strips.forEach((s, k) => {
    const frames = splitStrip(s.image, cw);
    for (const [r, list] of [[k * 2, frames], [k * 2 + 1, frames.map(mirror)]] as const) {
      for (let y = 0; y < ch; y++) for (let x = 0; x < cw * cols; x++) {
        const i = ((r * ch + y) * out.width + x) * 4;
        const c = r % 2 ? floor : ((x >> 3) + (y >> 3)) % 2 ? [216, 216, 216] : [255, 255, 255];
        out.data[i] = c[0]!; out.data[i + 1] = c[1]!; out.data[i + 2] = c[2]!; out.data[i + 3] = 255;
      }
      list.forEach((f, i) => over(out, f, i * cw, r * ch));
      for (let x = 0; x < cw * cols; x++) { const i = ((r * ch + ground[1]) * out.width + x) * 4; out.data[i] = 220; out.data[i + 1] = 0; out.data[i + 2] = 0; }
    }
  });
  return out;
}

/** Draws `src` over `dst` with alpha blending (for previews only). */
export function over(dst: Rgba, src: Rgba, dx: number, dy: number) {
  for (let y = 0; y < src.height; y++) for (let x = 0; x < src.width; x++) {
    const i = (y * src.width + x) * 4, a = src.data[i + 3]! / 255;
    if (!a) continue;
    const X = x + dx, Y = y + dy;
    if (X < 0 || Y < 0 || X >= dst.width || Y >= dst.height) continue;
    const o = (Y * dst.width + X) * 4, b = dst.data[o + 3]! / 255, ao = a + b * (1 - a);
    for (let c = 0; c < 3; c++) dst.data[o + c] = (src.data[i + c]! * a + dst.data[o + c]! * b * (1 - a)) / ao;
    dst.data[o + 3] = ao * 255;
  }
}
