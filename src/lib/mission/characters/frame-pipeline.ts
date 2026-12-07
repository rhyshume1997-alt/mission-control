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
/** Frames found by segmentation (see `segment`): row `row` of the sheet, frames `from` to `to` counted from 1, left to
 * right. `reverse` plays them right to left; `mirror` flips them, for a run drawn facing the viewer's left. */
const run = z.object({
  row: z.number().int().min(1).max(64),
  from: z.number().int().min(1).max(256), to: z.number().int().min(1).max(256),
  reverse: z.boolean().default(false),
  mirror: z.boolean().default(false),
}).refine((r) => r.to >= r.from && r.to - r.from < 64, "to must be from or later, and a run at most 64 frames");
const frameSource = z.union([z.object({ grid }), z.object({ frames: z.array(box).min(1).max(64) }), z.object({ run })]);
/**
 * Segmentation, for a sheet that is not a regular grid: the whole sheet is keyed, its separate pieces found, the big
 * ones taken as frames, small ones (an "!", a "zzz", a lightbulb) joined to the nearest frame, and the frames grouped into
 * rows (top to bottom) and sorted left to right. States then name frames by `run`.
 */
const segment = z.object({
  /** A pixel belongs to a piece from this alpha up. */
  alpha: z.number().int().min(1).max(255).default(64),
  /** Pieces of at least this many pixels are frames (or parts of one). */
  minFrame: z.number().int().min(20).default(1500),
  /** Smaller pieces (of `minPiece` pixels or more) within this many pixels of a frame's box join that frame. */
  attach: z.number().int().min(0).max(200).default(24),
  /** Two big pieces in one column at most this many pixels apart are one frame (a figure drawn in parts). */
  join: z.number().int().min(0).max(50).default(3),
});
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
  /** This state's own scale, when its frames are drawn at another size than the rest of the sheet. */
  scale: z.number().min(0.1).max(2).optional(),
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
  /** Find frames by segmentation instead of boxes (a sheet that is not a grid); states then use `run`. */
  segment: segment.optional(),
  /** Written to each manifest entry's `kind`, so the lab can say what the frames are. */
  kind: z.string().min(1).max(60),
  states: z.partialRecord(z.enum(stateIds), stateSpec).refine((s) => Object.keys(s).length > 0, "at least one state"),
}).superRefine((s, ctx) => {
  const [w, h] = s.cell;
  if (s.ground[0] < 0 || s.ground[0] >= w || s.ground[1] < 1 || s.ground[1] > h) ctx.addIssue({ code: "custom", message: "the ground point must lie inside the cell", path: ["ground"] });
  for (const [state, st] of Object.entries(s.states)) {
    for (const [dir, src] of Object.entries(st!.directions)) {
      if ("run" in src! && !s.segment) ctx.addIssue({ code: "custom", message: `${state}.${dir}: a run needs "segment" in the spec`, path: ["states", state, "directions", dir] });
      if (!("run" in src!) && s.segment) ctx.addIssue({ code: "custom", message: `${state}.${dir}: a segmented sheet names its frames by run`, path: ["states", state, "directions", dir] });
      const n = frameCount(src!);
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

/** How many frames a source names. */
export function frameCount(src: FrameSource): number {
  return "run" in src ? src.run.to - src.run.from + 1 : frameBoxes(src).length;
}

/** The frame rectangles of a grid or box source, `[x, y, width, height]` on the sheet, in playing order. */
export function frameBoxes(src: FrameSource): [number, number, number, number][] {
  if ("run" in src) throw new Error("a run has no boxes until the sheet is segmented");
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
// Segmentation: frames found on a sheet that is not a grid.
// ---------------------------------------------------------------------------------------------------------------------
type Box = { x0: number; y0: number; x1: number; y1: number };
/** One frame found on a segmented sheet: its pieces, the box round them, and the box of the figure itself (the big
 * pieces, without small attachments such as an "!"). */
export type SegFrame = { row: number; index: number; box: Box; body: Box; pieces: number[]; bodyPieces: number[]; pixels: number };
export type Segmentation = { keyed: Rgba; label: Int32Array; rows: SegFrame[][]; dropped: number };
type SegmentOptions = z.infer<typeof segment>;

const unite = (a: Box, b: Box): Box => ({ x0: Math.min(a.x0, b.x0), y0: Math.min(a.y0, b.y0), x1: Math.max(a.x1, b.x1), y1: Math.max(a.y1, b.y1) });
const boxGap = (a: Box, b: Box) => Math.max(0, a.x0 - b.x1 - 1, b.x0 - a.x1 - 1, a.y0 - b.y1 - 1, b.y0 - a.y1 - 1);

/**
 * Finds the frames on a whole sheet: keys the background, labels the separate pieces, takes pieces of `minFrame` pixels
 * or more as frames (two such pieces stacked in one column, a figure drawn in parts, are one frame), joins each smaller
 * piece of `minPiece` or more to the nearest frame within `attach` pixels, and drops the rest as specks. Frames are then
 * grouped into rows by their vertical overlap and sorted left to right. Faint edge pixels below the `alpha` mask take
 * the label of the piece they border, so soft edges are kept.
 */
export function segmentSheet(sheet: Rgba, spec: Pick<PipelineSpec, "background" | "minPiece"> & { segment: SegmentOptions }): Segmentation {
  const keyed = removeBackground(sheet, spec.background);
  const { width: w, height: h, data: d } = keyed;
  const o = spec.segment;
  const label = new Int32Array(w * h).fill(-1);
  const pieces: (Box & { n: number })[] = [];
  for (let p = 0; p < w * h; p++) {
    if (d[p * 4 + 3]! < o.alpha || label[p]! >= 0) continue;
    const id = pieces.length, q = [p];
    const pc = { n: 0, x0: w, x1: 0, y0: h, y1: 0 };
    label[p] = id;
    while (q.length) {
      const r = q.pop()!;
      pc.n++;
      const x = r % w, y = (r / w) | 0;
      if (x < pc.x0) pc.x0 = x; if (x > pc.x1) pc.x1 = x; if (y < pc.y0) pc.y0 = y; if (y > pc.y1) pc.y1 = y;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const nx = x + dx, ny = y + dy;
        if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
        const t = ny * w + nx;
        if (d[t * 4 + 3]! >= o.alpha && label[t]! < 0) { label[t] = id; q.push(t); }
      }
    }
    pieces.push(pc);
  }
  // Faint edge pixels join the piece they touch (two passes: edges up to two pixels wide).
  for (let pass = 0; pass < 2; pass++) {
    const next = new Int32Array(label);
    for (let p = 0; p < w * h; p++) {
      if (label[p]! >= 0 || d[p * 4 + 3] === 0) continue;
      const x = p % w, y = (p / w) | 0;
      search: for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const nx = x + dx, ny = y + dy;
        if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
        const l = label[ny * w + nx]!;
        if (l >= 0) { next[p] = l; break search; }
      }
    }
    label.set(next);
  }

  // Frames: the big pieces, merged where they share a column and nearly touch (one figure drawn in parts).
  type Group = { box: Box; body: Box; pieces: number[]; bodyPieces: number[]; pixels: number };
  let groups: Group[] = pieces.flatMap((pc, i) => (pc.n >= o.minFrame ? [{ box: { ...pc }, body: { ...pc }, pieces: [i], bodyPieces: [i], pixels: pc.n }] : []));
  for (let merged = true; merged;) {
    merged = false;
    for (let i = 0; i < groups.length && !merged; i++) for (let j = i + 1; j < groups.length && !merged; j++) {
      const a = groups[i]!.body, b = groups[j]!.body;
      const overlapX = Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0) + 1;
      const narrower = Math.min(a.x1 - a.x0, b.x1 - b.x0) + 1;
      if (overlapX >= narrower * 0.5 && boxGap(a, b) <= o.join) {
        const g = groups[i]!, k = groups[j]!;
        groups[i] = { box: unite(g.box, k.box), body: unite(g.body, k.body), pieces: [...g.pieces, ...k.pieces], bodyPieces: [...g.bodyPieces, ...k.bodyPieces], pixels: g.pixels + k.pixels };
        groups.splice(j, 1);
        merged = true;
      }
    }
  }
  // Small pieces: joined to the nearest frame within reach, or dropped.
  let dropped = 0;
  pieces.forEach((pc, i) => {
    if (pc.n >= o.minFrame) return;
    let best: Group | null = null, bestGap = Infinity;
    for (const g of groups) { const gap = boxGap(pc, g.body); if (gap < bestGap) { bestGap = gap; best = g; } }
    if (best && pc.n >= spec.minPiece && bestGap <= o.attach) { best.pieces.push(i); best.box = unite(best.box, pc); best.pixels += pc.n; }
    else dropped++;
  });
  // Rows: a frame joins the row whose vertical span covers at least half of its height; rows top to bottom.
  groups = groups.sort((a, b) => a.body.y0 + a.body.y1 - (b.body.y0 + b.body.y1));
  const rows: { y0: number; y1: number; frames: Group[] }[] = [];
  for (const g of groups) {
    const hgt = g.body.y1 - g.body.y0 + 1;
    const row = rows.find((r) => Math.min(r.y1, g.body.y1) - Math.max(r.y0, g.body.y0) + 1 >= hgt * 0.5);
    if (row) { row.frames.push(g); row.y0 = Math.min(row.y0, g.body.y0); row.y1 = Math.max(row.y1, g.body.y1); }
    else rows.push({ y0: g.body.y0, y1: g.body.y1, frames: [g] });
  }
  rows.sort((a, b) => a.y0 - b.y0);
  return {
    keyed, label, dropped,
    rows: rows.map((r, ri) => r.frames.sort((a, b) => a.body.x0 + a.body.x1 - (b.body.x0 + b.body.x1)).map((g, fi) => ({ row: ri + 1, index: fi + 1, ...g }))),
  };
}

/** The frames a run names, or an error saying what the sheet has instead. */
export function runFrames(seg: Segmentation, r: { row: number; from: number; to: number; reverse?: boolean }): SegFrame[] {
  const row = seg.rows[r.row - 1];
  if (!row) throw new Error(`the sheet has ${seg.rows.length} rows of frames, not ${r.row}`);
  if (r.to > row.length) throw new Error(`row ${r.row} has ${row.length} frames, so frames ${r.from} to ${r.to} do not exist`);
  const list = row.slice(r.from - 1, r.to);
  return r.reverse ? list.reverse() : list;
}

/** Copies one segmented frame out of the keyed sheet: only its own pieces, so a neighbour reaching into its box stays
 * out. Returns the whole frame and the figure alone (for measuring), both on the frame's box plus a small margin. */
export function extractFrame(seg: Segmentation, f: SegFrame, margin = 2): { full: Rgba; body: Rgba } {
  const { keyed, label } = seg;
  const x0 = Math.max(0, f.box.x0 - margin), y0 = Math.max(0, f.box.y0 - margin);
  const x1 = Math.min(keyed.width - 1, f.box.x1 + margin), y1 = Math.min(keyed.height - 1, f.box.y1 + margin);
  const W = x1 - x0 + 1, H = y1 - y0 + 1;
  const full = createImage(W, H), body = createImage(W, H);
  const mine = new Set(f.pieces), core = new Set(f.bodyPieces);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const p = (y + y0) * keyed.width + x + x0, l = label[p]!;
    if (l < 0 || !mine.has(l)) continue;
    const px = keyed.data.subarray(p * 4, p * 4 + 4), t = (y * W + x) * 4;
    full.data.set(px, t);
    if (core.has(l)) body.data.set(px, t);
  }
  return { full, body };
}

/** Digits 0 to 9 and a full stop, 3 × 5 pixels each, for labelling the segmentation overview. */
const DIGITS: Record<string, string> = {
  "0": "111101101101111", "1": "010110010010111", "2": "111001111100111", "3": "111001111001111", "4": "101101111001001",
  "5": "111100111001111", "6": "111100111101111", "7": "111001010010010", "8": "111101111101111", "9": "111101111001111", ".": "000000000000010",
};
function label(img: Rgba, text: string, x: number, y: number, k: number, colour: [number, number, number]) {
  [...text].forEach((ch, n) => {
    const g = DIGITS[ch];
    if (!g) return;
    for (let i = 0; i < 15; i++) if (g[i] === "1") for (let dy = 0; dy < k; dy++) for (let dx = 0; dx < k; dx++) {
      const X = x + (n * 4 + (i % 3)) * k + dx, Y = y + Math.floor(i / 3) * k + dy;
      if (X < 0 || Y < 0 || X >= img.width || Y >= img.height) continue;
      const o = (Y * img.width + X) * 4;
      img.data[o] = colour[0]; img.data[o + 1] = colour[1]; img.data[o + 2] = colour[2]; img.data[o + 3] = 255;
    }
  });
}

/**
 * A picture of what segmentation found, for writing a spec: the keyed sheet on grey, each frame's box outlined and
 * labelled "row.frame" (the numbers a run uses), small attached pieces inside the box, dropped specks left out.
 */
export function segmentOverview(seg: Segmentation): Rgba {
  const { keyed, label: lab } = seg;
  const out = createImage(keyed.width, keyed.height);
  for (let p = 0; p < out.width * out.height; p++) { out.data[p * 4] = 150; out.data[p * 4 + 1] = 154; out.data[p * 4 + 2] = 160; out.data[p * 4 + 3] = 255; }
  const kept = new Set(seg.rows.flat().flatMap((f) => f.pieces));
  const visible = createImage(keyed.width, keyed.height);
  for (let p = 0; p < out.width * out.height; p++) if (lab[p]! >= 0 && kept.has(lab[p]!)) visible.data.set(keyed.data.subarray(p * 4, p * 4 + 4), p * 4);
  over(out, visible, 0, 0);
  for (const f of seg.rows.flat()) {
    const c: [number, number, number] = f.index % 2 ? [230, 30, 30] : [20, 60, 230];
    for (let x = f.box.x0; x <= f.box.x1; x++) for (const y of [f.box.y0, f.box.y1]) out.data.set([...c, 255], (y * out.width + x) * 4);
    for (let y = f.box.y0; y <= f.box.y1; y++) for (const x of [f.box.x0, f.box.x1]) out.data.set([...c, 255], (y * out.width + x) * 4);
    label(out, `${f.row}.${f.index}`, f.box.x0 + 3, f.box.y1 - 23, 4, c);
  }
  return out;
}

// ---------------------------------------------------------------------------------------------------------------------
// One frame, end to end, and the checks every output frame must pass.
// ---------------------------------------------------------------------------------------------------------------------
export type FrameReport = { box: [number, number, number, number]; width: number; height: number; groundRow: number; anchorX: number; clippedPixels: number };

/** Cuts, cleans and places one frame on its cell: lowest solid pixels on the row just above the ground line, anchor on it. */
export function processFrame(sheet: Rgba, frameBox: [number, number, number, number], spec: PipelineSpec, scale = spec.scale): { cell: Rgba; body: Rgba; report: FrameReport } {
  const cleaned = keepFigure(removeBackground(crop(sheet, frameBox), spec.background), spec.minPiece);
  return placeFrame(cleaned, cleaned, frameBox, spec, scale);
}

/**
 * Places a cleaned frame on its cell. The figure alone (`body`) sets the feet and the anchor; everything in `full` (the
 * figure and any small attached piece, such as an "!" over the head) moves with it.
 */
export function placeFrame(full: Rgba, body: Rgba, frameBox: [number, number, number, number], spec: PipelineSpec, scale = spec.scale): { cell: Rgba; body: Rgba; report: FrameReport } {
  const scaled = resample(full, scale), scaledBody = body === full ? scaled : resample(body, scale);
  const m = measure(scaledBody, spec.anchor);
  if (!m.box || m.groundRow < 0) throw new Error(`frame at ${frameBox.join(",")} is empty after the background was removed: check the box and the background setting`);
  const cell = createImage(spec.cell[0], spec.cell[1]);
  const bodyCell = scaledBody === scaled ? cell : createImage(spec.cell[0], spec.cell[1]);
  const dx = Math.round(spec.ground[0] - m.anchorX), dy = spec.ground[1] - 1 - m.groundRow;
  const clippedPixels = blit(cell, scaled, dx, dy);
  if (bodyCell !== cell) blit(bodyCell, scaledBody, dx, dy);
  return { cell, body: bodyCell, report: { box: frameBox, width: m.box.x1 - m.box.x0 + 1, height: m.box.y1 - m.box.y0 + 1, groundRow: m.groundRow, anchorX: +m.anchorX.toFixed(2), clippedPixels } };
}

export type FrameCheck = { ok: boolean; problems: string[]; groundRow: number; anchorX: number; keyResidue: number };
/**
 * Checks one output frame: right size, not empty, nothing touching the cell's top or sides (so nothing was cut off),
 * no solid pixel below the ground line, the lowest solid row exactly on the ground line, the anchor within a pixel of
 * the ground point, and (for a chroma key) no pixel still showing the key colour.
 */
export function checkFrame(cell: Rgba, o: { cell: [number, number]; ground: [number, number]; anchor?: PipelineSpec["anchor"]; key?: string; body?: Rgba }): FrameCheck {
  const problems: string[] = [];
  const [W, H] = o.cell;
  if (cell.width !== W || cell.height !== H) problems.push(`frame is ${cell.width}×${cell.height}, not ${W}×${H}`);
  // The anchor is the figure's own (an "!" over the head does not move it); the feet are whatever is lowest.
  const m = measure(o.body ?? cell, o.anchor ?? "head");
  const g = o.body ? measure(cell, o.anchor ?? "head") : m;
  if (g.solid < 50) problems.push("frame is empty or nearly empty");
  const a = (x: number, y: number) => cell.data[(y * cell.width + x) * 4 + 3]!;
  let edge = 0;
  for (let x = 0; x < cell.width; x++) if (a(x, 0)) edge++;
  for (let y = 0; y < cell.height; y++) { if (a(0, y)) edge++; if (a(cell.width - 1, y)) edge++; }
  if (edge) problems.push(`${edge} visible pixels touch the cell's top or sides: the figure may be cut off`);
  let below = 0;
  for (let y = o.ground[1]; y < cell.height; y++) for (let x = 0; x < cell.width; x++) if (a(x, y) >= SOLID) below++;
  if (below) problems.push(`${below} solid pixels below the ground line`);
  if (g.groundRow !== o.ground[1] - 1) problems.push(`feet are on row ${g.groundRow}, not on the ground line (row ${o.ground[1] - 1})`);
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
  return { ok: problems.length === 0, problems, groundRow: g.groundRow, anchorX: +m.anchorX.toFixed(2), keyResidue };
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

export function runPipeline(sheet: Rgba, spec: PipelineSpec, seg?: Segmentation): StripOut[] {
  const out: StripOut[] = [];
  const key = spec.background.mode === "chroma" ? spec.background.colour : undefined;
  if (spec.segment && !seg) seg = segmentSheet(sheet, { background: spec.background, minPiece: spec.minPiece, segment: spec.segment });
  for (const [state, st] of Object.entries(spec.states) as [StripOut["state"], NonNullable<PipelineSpec["states"][StripOut["state"]]>][]) {
    const scale = st.scale ?? spec.scale;
    for (const [direction, src] of Object.entries(st.directions) as [IsoDirection, FrameSource][]) {
      let done: ReturnType<typeof placeFrame>[];
      if ("run" in src) {
        done = runFrames(seg!, src.run).map((f) => {
          const { full, body } = extractFrame(seg!, f);
          const b: [number, number, number, number] = [f.box.x0, f.box.y0, f.box.x1 - f.box.x0 + 1, f.box.y1 - f.box.y0 + 1];
          return src.run.mirror ? placeFrame(mirror(full), mirror(body), b, spec, scale) : placeFrame(full, body, b, spec, scale);
        });
      } else done = frameBoxes(src).map((b) => processFrame(sheet, b, spec, scale));
      const image = joinStrip(done.map((d) => d.cell));
      const checks = done.map((d) => checkFrame(d.cell, { cell: spec.cell, ground: spec.ground, anchor: spec.anchor, key, body: d.body === d.cell ? undefined : d.body }));
      const durationMs = Array.isArray(st.durationMs) ? st.durationMs : done.map(() => st.durationMs as number);
      const { file, packPath } = stripName(spec, state, direction);
      out.push({
        state, direction, file, image, frames: done.map((d) => d.report), checks,
        animation: { frames: done.length, frameSize: [spec.cell[0], spec.cell[1]], durationMs, loop: st.loop, sheet: packPath, kind: spec.kind },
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
