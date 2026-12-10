// Converts Sys's animation reference sheet (docs/art/sys/sys-animation-reference-pack.webp, never modified) into
// runtime frame strips: each frame cut out, background removed, placed on one shared cell with one ground line and one
// horizontal anchor. No frame is stretched or resized: frames keep the sheet's own pixels, and the browser scales the
// whole strip when it is drawn, exactly as it does for every other character.
//
//   BENCH_CHANNEL=chrome node scripts/convert-sys-frames.mjs [--out public/characters/v0.1/sys] [--check docs/evidence/sys-frames.png]
//
// Image work runs in headless Chrome (canvas pixel access), so no image library is needed. Prints a JSON report with
// each frame's measured size and how far its anchor and ground moved, so wobble and flicker can be judged by numbers
// as well as by eye. The result is provisional until the owner has looked at it.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const arg = (name, fallback) => { const i = process.argv.indexOf(`--${name}`); return i > 0 ? process.argv[i + 1] : fallback; };
const OUT = join(ROOT, arg("out", "public/characters/v0.1/sys"));
const CHECK = join(ROOT, arg("check", "docs/evidence/sys-frames-check.png"));
const SHEET = join(ROOT, "docs/art/sys/sys-animation-reference-pack.webp");

/**
 * Where each animation sits on the 1448 × 1086 sheet: the band holding the figures (between the panel's title and its
 * frame labels) and the centre of each frame label. Frame durations follow the sheet's own playback hints.
 * The blink row is not converted: its frames are head close-ups at a different scale, not whole-body frames.
 */
const animations = {
  walk: { band: [428, 535], centres: [381, 505, 629, 753, 872, 997], durationMs: 700, loop: true },
  patrol: { band: [573, 681], centres: [381, 505, 627, 750, 875, 997], durationMs: 900, loop: true },
};
// Not used: the idle row is drawn front-on and about 20% taller than the walk once the caps match, so standing still
// would make Sys grow. Until a consistent idle exists, the still is the most upright walk or patrol frame (below).
// idle: { band: [106, 243], centres: [370, 498, 625, 754, 879, 1003], durationMs: 2400, loop: true },
// Not converted yet: the scanner row is drawn smaller than the walk, so it would need enlarging (which softens it), and
// the blink row is head close-ups. Both stay as reference art.
// scanner: { band: [720, 807], centres: [387, 533, 683, 832, 983], durationMs: 1400, loop: true },
/** The walk cycle sets the size: it is what the office shows most, and the other rows are drawn at least as large. */
const REFERENCE = "walk";

const browser = await chromium.launch(process.env.BENCH_CHANNEL ? { channel: process.env.BENCH_CHANNEL } : {});
try {
  const page = await browser.newPage();
  const sheet = `data:image/webp;base64,${readFileSync(SHEET).toString("base64")}`;
  const still = `data:image/png;base64,${readFileSync(join(ROOT, "public/characters/v0.1/characters/claude.png")).toString("base64")}`;
  const result = await page.evaluate(async ({ sheet, still, animations, REFERENCE }) => {
    const load = (src) => new Promise((ok, fail) => { const i = new Image(); i.onload = () => ok(i); i.onerror = fail; i.src = src; });
    const [img, ref] = await Promise.all([load(sheet), load(still)]);
    const W = img.naturalWidth, H = img.naturalHeight;
    const cv = Object.assign(document.createElement("canvas"), { width: W, height: H });
    const cx = cv.getContext("2d", { willReadFrequently: true });
    cx.drawImage(img, 0, 0);
    const px = cx.getImageData(0, 0, W, H).data;

    // How much of its 256 px cell an existing character's figure fills, so Sys stands at the same height in the office.
    const rc = Object.assign(document.createElement("canvas"), { width: ref.naturalWidth, height: ref.naturalHeight }).getContext("2d");
    rc.drawImage(ref, 0, 0);
    const rd = rc.getImageData(0, 0, ref.naturalWidth, ref.naturalHeight).data;
    let top = ref.naturalHeight, bottom = 0;
    for (let y = 0; y < ref.naturalHeight; y++) for (let x = 0; x < ref.naturalWidth; x++) if (rd[(y * ref.naturalWidth + x) * 4 + 3] > 40) { top = Math.min(top, y); bottom = Math.max(bottom, y); }
    const fill = (bottom - top + 1) / ref.naturalHeight;

    // Background: the panels are near-white and nearly grey. Distance from the local background colour gives a soft edge.
    const lum = (i) => 0.299 * px[i] + 0.587 * px[i + 1] + 0.114 * px[i + 2];
    const sat = (i) => Math.max(px[i], px[i + 1], px[i + 2]) - Math.min(px[i], px[i + 1], px[i + 2]);
    // Includes the sheet's pale ground shadows; only pixels reachable from outside the figure are ever removed.
    const bgLike = (i) => lum(i) > 200 && sat(i) < 26;

    const frames = {};
    for (const [name, spec] of Object.entries(animations)) {
      const [y0, y1] = spec.band;
      const c = spec.centres;
      frames[name] = c.map((centre, k) => {
        const x0 = Math.round(k === 0 ? centre - (c[1] - c[0]) / 2 : (c[k - 1] + centre) / 2);
        const x1 = Math.round(k === c.length - 1 ? centre + (c[k] - c[k - 1]) / 2 : (centre + c[k + 1]) / 2);
        const w = x1 - x0, h = y1 - y0;
        const at = (x, y) => ((y0 + y) * W + (x0 + x)) * 4;
        // Outside = background reachable from the slot's border. Light pixels enclosed by the figure (eyes, highlights) stay.
        const outside = new Uint8Array(w * h);
        const stack = [];
        for (let x = 0; x < w; x++) stack.push(x, (h - 1) * w + x);
        for (let y = 0; y < h; y++) stack.push(y * w, y * w + w - 1);
        // A panel's title bar sits just above the figures and can touch a cap: any run longer than 75 px in the top rows
        // is wider than any part of Sys, so it is background.
        for (let y = 0; y < Math.min(16, h); y++) {
          let start = -1;
          for (let x = 0; x <= w; x++) {
            const fg = x < w && !bgLike(at(x, y));
            if (fg && start < 0) start = x;
            if (!fg && start >= 0) { if (x - start > 75) for (let k = start; k < x; k++) outside[y * w + k] = 2; start = -1; }
          }
        }
        while (stack.length) {
          const p = stack.pop();
          if (outside[p]) continue; // already background, including a removed title bar
          const x = p % w, y = (p / w) | 0;
          if (!bgLike(at(x, y))) continue;
          outside[p] = 1;
          if (x > 0) stack.push(p - 1);
          if (x < w - 1) stack.push(p + 1);
          if (y > 0) stack.push(p - w);
          if (y < h - 1) stack.push(p + w);
        }
        // Keep the figure: the largest connected piece, plus any piece touching its box (a held scanner, a raised hand).
        // Drops stray text and borders.
        const label = new Int32Array(w * h).fill(-1);
        const pieces = [];
        for (let p = 0; p < w * h; p++) {
          if (outside[p] || label[p] >= 0) continue;
          const id = pieces.length, q = [p];
          let n = 0, minX = w, maxX = 0, minY = h, maxY = 0;
          label[p] = id;
          while (q.length) {
            const r = q.pop(); n++;
            const x = r % w, y = (r / w) | 0;
            minX = Math.min(minX, x); maxX = Math.max(maxX, x); minY = Math.min(minY, y); maxY = Math.max(maxY, y);
            for (const s of [x > 0 ? r - 1 : -1, x < w - 1 ? r + 1 : -1, y > 0 ? r - w : -1, y < h - 1 ? r + w : -1]) {
              if (s >= 0 && !outside[s] && label[s] < 0) { label[s] = id; q.push(s); }
            }
          }
          pieces.push({ n, minX, maxX, minY, maxY });
        }
        const main = pieces.reduce((a, b) => (b.n > a.n ? b : a));
        // Around the feet the sheet's ground shadow and the gaps between the legs are enclosed by the figure, so the
        // flood fill cannot reach them. In the bottom fifth only (no eyes or highlights there), light, unsaturated
        // pixels are background too.
        const footTop = main.minY + (main.maxY - main.minY) * 0.8;
        for (let y = Math.ceil(footTop); y <= main.maxY; y++) for (let x = main.minX; x <= main.maxX; x++) {
          const p = y * w + x, i = at(x, y);
          if (!outside[p] && lum(i) > 150 && sat(i) < 40) outside[p] = 1;
        }
        // A piece wider than the figure (a panel's title bar) is never part of it.
        const keep = new Set(pieces.map((pc, i) => (pc === main || (pc.n > 40 && pc.maxX - pc.minX < main.maxX - main.minX && pc.maxX >= main.minX - 2 && pc.minX <= main.maxX + 2 && pc.maxY >= main.minY - 2 && pc.minY <= main.maxY + 2) ? i : -1)).filter((i) => i >= 0));
        let minX = w, maxX = 0, minY = h, maxY = 0;
        const alpha = new Uint8ClampedArray(w * h);
        for (let p = 0; p < w * h; p++) {
          if (outside[p] || !keep.has(label[p])) continue;
          const x = p % w, y = (p / w) | 0;
          // Edge pixels next to the background get partial alpha from how far they are from it, so no white halo.
          const edge = (x > 0 && outside[p - 1]) || (x < w - 1 && outside[p + 1]) || (y > 0 && outside[p - w]) || (y < h - 1 && outside[p + w]);
          const i = at(x, y);
          alpha[p] = edge ? Math.max(0, Math.min(255, Math.round(((246 - lum(i)) / 60) * 255))) : 255;
          if (alpha[p] > 0) { minX = Math.min(minX, x); maxX = Math.max(maxX, x); minY = Math.min(minY, y); maxY = Math.max(maxY, y); }
        }
        // Horizontal anchor: the centre of the head and shoulders (the top 40%), which stays put while the legs swing.
        let sum = 0, cnt = 0;
        const headBottom = minY + (maxY - minY) * 0.4;
        for (let y = minY; y <= headBottom; y++) for (let x = minX; x <= maxX; x++) if (alpha[y * w + x] === 255) { sum += x; cnt++; }
        const anchorX = sum / Math.max(1, cnt);
        const out = new ImageData(maxX - minX + 1, maxY - minY + 1);
        for (let y = minY; y <= maxY; y++) for (let x = minX; x <= maxX; x++) {
          const a = alpha[y * w + x], i = at(x, y), o = ((y - minY) * out.width + (x - minX)) * 4;
          if (!a) continue;
          // Remove the white the edge pixel was blended with (un-premultiply against a near-white background).
          const f = a / 255;
          for (let ch = 0; ch < 3; ch++) out.data[o + ch] = Math.max(0, Math.min(255, Math.round((px[i + ch] - (1 - f) * 244) / f)));
          out.data[o + 3] = a;
        }
        // Width of the cap (the widest row in the top 15%): the same in every pose, so it sets each row's scale.
        let capW = 0;
        for (let y = minY; y <= minY + (maxY - minY) * 0.15; y++) {
          let l = -1, r = -1;
          for (let x = minX; x <= maxX; x++) if (alpha[y * w + x] > 128) { if (l < 0) l = x; r = x; }
          if (l >= 0) capW = Math.max(capW, r - l + 1);
        }
        return { image: out, width: out.width, height: out.height, anchorX: anchorX - minX, groundY: out.height, capW };
      });
    }

    // The sheet draws some rows larger than others. Each row is scaled as a whole (never stretched, never enlarged) so
    // the cap is the same width in every animation: the smallest row sets the size.
    const median = (a) => [...a].sort((x, y) => x - y)[a.length >> 1];
    const capOf = Object.fromEntries(Object.entries(frames).map(([n, l]) => [n, median(l.map((f) => f.capW))]));
    const target = capOf[REFERENCE];
    const scaleOf = Object.fromEntries(Object.keys(frames).map((n) => [n, Math.min(1, target / capOf[n])]));
    // One cell for every frame of every animation: tall enough for the tallest frame at the same fill as the other
    // characters, ground line at the pack's 95.3%, horizontal anchor in the middle.
    const all = Object.entries(frames).flatMap(([n, l]) => l.map((f) => ({ ...f, height: f.height * scaleOf[n] })));
    const tallest = Math.ceil(Math.max(...all.map((f) => f.height)));
    const cell = Math.ceil(tallest / fill / 2) * 2;
    const ground = Math.round(cell * 0.953);
    const strips = {}, report = {};
    for (const [name, list] of Object.entries(frames)) {
      const s = Object.assign(document.createElement("canvas"), { width: cell * list.length, height: cell });
      const sx = s.getContext("2d");
      sx.imageSmoothingQuality = "high";
      const k0 = scaleOf[name];
      list.forEach((f, k) => {
        const t = Object.assign(document.createElement("canvas"), { width: f.width, height: f.height });
        t.getContext("2d").putImageData(f.image, 0, 0);
        sx.drawImage(t, k * cell + cell / 2 - f.anchorX * k0, ground - f.groundY * k0, f.width * k0, f.height * k0);
      });
      strips[name] = s.toDataURL("image/png");
      const widths = list.map((f) => f.width), heights = list.map((f) => f.height);
      report[name] = { frames: list.length, scale: +k0.toFixed(3), capWidths: list.map((f) => f.capW), widths, heights, heightRange: Math.max(...heights) - Math.min(...heights), clippedLeftOrRight: list.some((f) => f.anchorX > cell / 2 || f.width - f.anchorX > cell / 2) };
    }
    // The still: the narrowest walk or patrol frame (legs closest together), on its own cell with the same ground and
    // anchor. It stands in for idle, so Sys keeps the same proportions whether he walks or stands.
    const candidates = Object.entries(frames).flatMap(([n, l]) => l.map((f, k) => ({ f, n, k })));
    const pick = candidates.reduce((a, b) => (b.f.width < a.f.width ? b : a));
    const sc = Object.assign(document.createElement("canvas"), { width: cell, height: cell });
    const st = Object.assign(document.createElement("canvas"), { width: pick.f.width, height: pick.f.height });
    st.getContext("2d").putImageData(pick.f.image, 0, 0);
    const k1 = scaleOf[pick.n];
    sc.getContext("2d").drawImage(st, cell / 2 - pick.f.anchorX * k1, ground - pick.f.groundY * k1, pick.f.width * k1, pick.f.height * k1);
    strips.still = sc.toDataURL("image/png");
    report.still = { from: `${pick.n} frame ${pick.k + 1}`, width: pick.f.width, height: pick.f.height };
    // A check sheet: every strip on a chequerboard and on the office floor colour, so edges and alignment can be judged.
    const rows = Object.keys(strips).filter((n) => n !== "still");
    const maxFrames = Math.max(...Object.values(frames).map((l) => l.length));
    const check = Object.assign(document.createElement("canvas"), { width: cell * maxFrames, height: cell * rows.length * 2 });
    const kx = check.getContext("2d");
    for (let r = 0; r < rows.length * 2; r++) {
      for (let y = 0; y < cell; y += 8) for (let x = 0; x < check.width; x += 8) {
        kx.fillStyle = r % 2 ? "#5b4636" : ((x + y) / 8) % 2 ? "#d8d8d8" : "#ffffff";
        kx.fillRect(x, r * cell + y, 8, 8);
      }
      const strip = await load(strips[rows[r >> 1]]);
      kx.drawImage(strip, 0, r * cell);
      kx.strokeStyle = "rgba(220,0,0,0.6)";
      kx.beginPath(); kx.moveTo(0, r * cell + ground + 0.5); kx.lineTo(check.width, r * cell + ground + 0.5); kx.stroke();
    }
    return { cell, ground, fill: +fill.toFixed(3), tallest, strips, check: check.toDataURL("image/png"), report };
  }, { sheet, still, animations, REFERENCE });

  mkdirSync(OUT, { recursive: true });
  mkdirSync(dirname(CHECK), { recursive: true });
  const write = (file, dataUrl) => writeFileSync(file, Buffer.from(dataUrl.split(",")[1], "base64"));
  for (const [name, url] of Object.entries(result.strips)) write(join(OUT, `sys-${name}.png`), url);
  write(CHECK, result.check);
  const manifest = Object.fromEntries(Object.entries(animations).map(([name, spec]) => {
    const n = spec.centres.length;
    return [name, { frames: n, frameSize: [result.cell, result.cell], durationMs: Array(n).fill(Math.round(spec.durationMs / n)), loop: spec.loop, sheet: `sys/sys-${name}.png`, kind: "converted from the reference sheet (provisional)" }];
  }));
  console.log(JSON.stringify({ cell: result.cell, ground: result.ground, fillOfOtherCharacters: result.fill, tallestFrame: result.tallest, report: result.report, manifest }, null, 2));
} finally {
  await browser.close();
}
